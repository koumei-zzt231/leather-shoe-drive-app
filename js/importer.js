// leather_shoe の書き出し JSON の取り込み（FR-044）。変換と検証だけを行う純粋関数。
// DOM・通信・時計・乱数を直接呼ばない。写真の変換は applyPhotos に関数で渡し、時刻と名前の生成は引数で差し替える。
// leather_shoe の書き出し形式の根拠は tests/fixtures/README-leather-shoe-export.md を参照する。
import {
  CATEGORIES, CATEGORY_FIELDS,
  validateItem, validateUsageLog, validateMaintLog, validateRepairLog, parseNumberInput,
} from './validate.js';
import { generatePhotoName } from './ids.js';

const ID_PATTERN = /^[a-zA-Z0-9]{1,40}$/;
// leather_shoe の sanitize.js 9・28 行目と同じ（jpeg・png・webp の dataURL、2,000,000 文字以下）
const DATA_URL_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL_MAX_LENGTH = 2000000;
const ID_REPORT_MAX = 100;
const COMMON_FIELDS = ['brand', 'model', 'purchaseDate', 'price', 'place', 'color', 'memo'];
const TYPES = ['item', 'usageLog', 'maintLog', 'repairLog'];
const LEDGER_KEYS = ['items', 'usageLogs', 'maintLogs', 'repairLogs'];
const PHOTO_WARNING = '写真を取り込めませんでした';
const NO_NEXT_REASON = '次回の目安がありません（回数も日数も未設定です）';

// leather_shoe では次回の目安の 0 は「未設定」を意味する（maintStatus.js 12・22・23 行目）。利用者の決定（2026-12-03）で、
// 0 は null に直して取り込む。直した項目名は zeroed に積む（警告にする）。数値の 0 だけが対象で、文字列の "0" は直さない
function zeroToNull(out, key, zeroed) {
  if (out[key] === 0) {
    out[key] = null;
    zeroed.push(key);
  }
}

function zeroWarning(key) {
  return `次回の目安の 0 は未設定として取り込みました（${key}）`;
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function has(obj, key) {
  return Object.hasOwn(obj, key) && obj[key] !== undefined && obj[key] !== null;
}

function emptyCounts() {
  return { read: 0, import: 0, excluded: 0, overwrite: 0 };
}

// 配列でない値（null・未定義は「無い」として扱う。leather_shoe の `data.maintLogs || []` と同じ）
function arrayProblem(data, key) {
  if (!Object.hasOwn(data, key) || data[key] === null || data[key] === undefined) return null;
  return Array.isArray(data[key]) ? null : `${key} が配列ではありません`;
}

export function parseExport(jsonText) {
  if (typeof jsonText !== 'string') throw new TypeError('jsonText は文字列にしてください');
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: 'ファイルの形式が正しくありません（JSON として読み取れませんでした）' };
  }
  if (!isObject(parsed)) {
    return { ok: false, reason: 'ファイルの内容がオブジェクトではありません' };
  }
  // 既知のキーだけを取り出す（未知のキー・__proto__ は持ち込まない）
  const keys = ['items', 'shoes', 'usageLogs', 'wearLogs', 'maintLogs', 'repairLogs'];
  const data = {};
  let found = 0;
  for (const key of keys) {
    const problem = arrayProblem(parsed, key);
    if (problem) return { ok: false, reason: problem };
    if (Array.isArray(parsed[key]) && Object.hasOwn(parsed, key)) {
      data[key] = parsed[key];
      found += 1;
    }
  }
  if (found === 0) {
    return { ok: false, reason: 'このツールで書き出したデータではないようです' };
  }
  if (Object.hasOwn(parsed, 'appVersion')) data.appVersion = parsed.appVersion;
  if (Object.hasOwn(parsed, 'exportedAt')) data.exportedAt = parsed.exportedAt;
  return { ok: true, data };
}

function reportId(raw) {
  return isObject(raw) && typeof raw.id === 'string' ? raw.id.slice(0, ID_REPORT_MAX) : '';
}

function readPhoto(raw) {
  if (!has(raw, 'photo') || raw.photo === '') return { dataUrl: null, bad: false };
  if (typeof raw.photo === 'string' && raw.photo.length <= DATA_URL_MAX_LENGTH && DATA_URL_PATTERN.test(raw.photo)) {
    return { dataUrl: raw.photo, bad: false };
  }
  return { dataUrl: null, bad: true };
}

function buildItem(raw, fallbackCategory, nowIso, zeroed) {
  const out = {};
  if (has(raw, 'id')) out.id = raw.id;
  const category = has(raw, 'category') && raw.category !== '' ? raw.category : fallbackCategory;
  if (category !== undefined) out.category = category;
  for (const key of COMMON_FIELDS) {
    if (!has(raw, key)) continue;
    if (key === 'price' && typeof raw.price === 'string') {
      // leather_shoe は price を文字列で保存する（categories.js 11 行目）。数値に直せるときだけ直す
      if (raw.price === '') continue;
      const n = parseNumberInput(raw.price);
      out.price = n.ok ? n.value : raw.price;
      continue;
    }
    out[key] = raw[key];
  }
  if (CATEGORIES.includes(category)) {
    for (const key of Object.keys(CATEGORY_FIELDS[category])) {
      if (has(raw, key)) out[key] = raw[key];
    }
  }
  for (const key of ['initialNextCount', 'initialNextDays']) {
    if (Object.hasOwn(raw, key) && raw[key] !== undefined) {
      out[key] = raw[key];
      zeroToNull(out, key, zeroed);
    }
  }
  if (has(raw, 'createdAt') && raw.createdAt !== '') out.createdAt = raw.createdAt;
  else if (typeof nowIso === 'string' && nowIso !== '') out.createdAt = nowIso;
  out.photo = '';
  return out;
}

function itemIdOf(raw) {
  // 旧形式は shoeId（leather_shoe の index.html 2224〜2228 行目）
  if (has(raw, 'itemId')) return raw.itemId;
  if (has(raw, 'shoeId')) return raw.shoeId;
  return undefined;
}

function buildUsage(raw) {
  const out = {};
  if (has(raw, 'id')) out.id = raw.id;
  const itemId = itemIdOf(raw);
  if (itemId !== undefined) out.itemId = itemId;
  for (const key of ['date', 'weather']) if (has(raw, key)) out[key] = raw[key];
  return out;
}

function buildMaint(raw, zeroed) {
  const out = buildUsage({ id: raw.id, itemId: raw.itemId, shoeId: raw.shoeId });
  if (has(raw, 'date')) out.date = raw.date;
  out.nextCount = has(raw, 'nextCount') ? raw.nextCount : null;
  out.nextDays = has(raw, 'nextDays') ? raw.nextDays : null;
  zeroToNull(out, 'nextCount', zeroed);
  zeroToNull(out, 'nextDays', zeroed);
  out.photo = '';
  return out;
}

function buildRepair(raw) {
  const out = buildUsage({ id: raw.id, itemId: raw.itemId, shoeId: raw.shoeId });
  if (has(raw, 'date')) out.date = raw.date;
  if (!has(raw, 'types')) out.types = [];
  else if (Array.isArray(raw.types)) out.types = [...new Set(raw.types)];
  else out.types = raw.types;
  out.note = has(raw, 'note') ? raw.note : '';
  return out;
}

function messages(result) {
  return result.errors.map((e) => e.message).join('、');
}

function assertLedger(ledger) {
  if (!isObject(ledger) || LEDGER_KEYS.some((k) => !Array.isArray(ledger[k]))) {
    throw new TypeError('ledger は items・usageLogs・maintLogs・repairLogs を持つオブジェクトにしてください');
  }
}

export function planImport({ data, ledger, newIdFor, nowIso } = {}) {
  if (!isObject(data)) throw new TypeError('data はオブジェクトにしてください');
  assertLedger(ledger);
  // newIdFor は、ID の不正を除外ではなく付け直しで扱う将来の拡張のために受け取る（現在は使わない）
  if (newIdFor !== undefined && typeof newIdFor !== 'function') throw new TypeError('newIdFor は関数にしてください');
  for (const key of ['items', 'shoes', 'usageLogs', 'wearLogs', 'maintLogs', 'repairLogs']) {
    if (data[key] !== undefined && data[key] !== null && !Array.isArray(data[key])) {
      throw new TypeError(`data.${key} は配列にしてください`);
    }
  }

  const counts = Object.fromEntries(TYPES.map((t) => [t, emptyCounts()]));
  const excluded = [];
  const warnings = [];
  const overwrites = [];
  const changesByType = Object.fromEntries(TYPES.map((t) => [t, []]));
  const LEDGER_KEY_OF = { item: 'items', usageLog: 'usageLogs', maintLog: 'maintLogs', repairLog: 'repairLogs' };
  const existingById = Object.fromEntries(TYPES.map((t) => [
    t, new Map(ledger[LEDGER_KEY_OF[t]].filter(isObject).map((r) => [r.id, r])),
  ]));

  // 取り込み後の台帳のアイテムのカテゴリ（FR-044）。既存の台帳に、今回取り込むアイテムを重ねる
  const categoryById = new Map(ledger.items.filter(isObject).map((i) => [i.id, i.category]));

  function exclude(type, raw, reason) {
    counts[type].excluded += 1;
    excluded.push({ recordType: type, id: reportId(raw), reason });
  }

  function accept(type, value, photoDataUrl) {
    const existing = existingById[type].get(value.id);
    counts[type].import += 1;
    const change = {
      op: existing ? 'edit' : 'add',
      recordType: type,
      recordId: value.id,
      base: existing ? structuredClone(existing) : null,
      value,
      photoBlob: null,
      photoName: null,
      photoDataUrl,
      lastError: null,
    };
    if (existing) {
      change.overwrite = true;
      counts[type].overwrite += 1;
      overwrites.push({ recordType: type, id: value.id });
    }
    changesByType[type].push(change);
  }

  function run(type, list, handler) {
    const seen = new Set();
    for (const raw of list) {
      counts[type].read += 1;
      if (!isObject(raw)) {
        exclude(type, raw, 'レコードの形式が正しくありません');
        continue;
      }
      const verdict = handler(raw);
      if (verdict.reason) {
        exclude(type, raw, verdict.reason);
        continue;
      }
      if (seen.has(verdict.value.id)) {
        exclude(type, raw, '同じ ID のレコードが取り込みファイルに複数あります');
        continue;
      }
      seen.add(verdict.value.id);
      let photoDataUrl = null;
      if (verdict.photo) {
        photoDataUrl = verdict.photo.dataUrl;
        if (verdict.photo.bad) warnings.push({ recordType: type, id: verdict.value.id, reason: PHOTO_WARNING });
      }
      for (const key of verdict.zeroed ?? []) {
        warnings.push({ recordType: type, id: verdict.value.id, reason: zeroWarning(key) });
      }
      accept(type, verdict.value, photoDataUrl);
      if (type === 'item') categoryById.set(verdict.value.id, verdict.value.category);
    }
  }

  function itemHandler(fallbackCategory) {
    return (raw) => {
      const zeroed = [];
      const value = buildItem(raw, fallbackCategory, nowIso, zeroed);
      const errors = validateItem(value).errors.map((e) => e.message);
      if (typeof value.createdAt !== 'string') errors.push('登録日時がありません');
      if (errors.length > 0) return { reason: errors.join('、') };
      return { value, photo: readPhoto(raw), zeroed };
    };
  }

  function logHandler(type, build, validate) {
    return (raw) => {
      const zeroed = [];
      const value = build(raw, zeroed);
      const itemId = value.itemId;
      const itemIdOk = typeof itemId === 'string' && ID_PATTERN.test(itemId);
      const category = itemIdOk ? categoryById.get(itemId) : undefined;
      if (itemIdOk && category === undefined) return { reason: '対応するアイテムがありません' };
      let errors = validate(value, category).errors;
      if (type === 'repairLog' && !itemIdOk) errors = errors.filter((e) => e.field !== 'category');
      // 0 を null に直した結果、回数も日数も無くなった記録は FR-018 を満たさないため除外する
      if (type === 'maintLog' && zeroed.length > 0 && value.nextCount === null && value.nextDays === null) {
        return { reason: NO_NEXT_REASON };
      }
      if (errors.length > 0) return { reason: errors.map((e) => e.message).join('、') };
      return { value, photo: type === 'maintLog' ? readPhoto(raw) : null, zeroed };
    };
  }

  run('item', Array.isArray(data.items) ? data.items : [], itemHandler(undefined));
  // 旧形式 shoes は category が無ければ shoe として扱う（leather_shoe の index.html 2218 行目）
  const legacyList = Array.isArray(data.shoes) ? data.shoes : [];
  // 同じ種類の中の重複検査を新旧またぎで効かせるため、items で受け入れた ID を引き継ぐ
  const itemSeen = new Set(changesByType.item.map((c) => c.recordId));
  const legacyHandler = itemHandler('shoe');
  run('item', legacyList, (raw) => {
    const verdict = legacyHandler(raw);
    if (!verdict.reason && itemSeen.has(verdict.value.id)) {
      return { reason: '同じ ID のレコードが取り込みファイルに複数あります' };
    }
    return verdict;
  });

  const usageList = Array.isArray(data.usageLogs) ? data.usageLogs : (Array.isArray(data.wearLogs) ? data.wearLogs : []);
  run('usageLog', usageList, logHandler('usageLog', buildUsage, validateUsageLog));
  run('maintLog', Array.isArray(data.maintLogs) ? data.maintLogs : [], logHandler('maintLog', buildMaint, validateMaintLog));
  run('repairLog', Array.isArray(data.repairLogs) ? data.repairLogs : [], logHandler('repairLog', buildRepair, validateRepairLog));

  const total = emptyCounts();
  for (const t of TYPES) for (const k of Object.keys(total)) total[k] += counts[t][k];
  counts.total = total;

  return {
    changes: TYPES.flatMap((t) => changesByType[t]),
    excluded,
    overwrites,
    warnings,
    counts,
  };
}

// 写真の dataURL を写真ファイルに変える。convertPhoto(dataUrl) は {blob} を返すか、失敗で例外を投げる
export async function applyPhotos(plan, convertPhoto, newPhotoName = generatePhotoName) {
  if (!isObject(plan) || !Array.isArray(plan.changes)) throw new TypeError('plan は planImport の結果にしてください');
  if (typeof convertPhoto !== 'function') throw new TypeError('convertPhoto は関数にしてください');
  if (typeof newPhotoName !== 'function') throw new TypeError('newPhotoName は関数にしてください');
  const warnings = Array.isArray(plan.warnings) ? plan.warnings.map((w) => ({ ...w })) : [];
  const used = new Set(plan.changes.map((c) => c.photoName).filter((n) => typeof n === 'string'));
  const changes = [];
  for (const change of plan.changes) {
    const next = { ...change, value: { ...change.value } };
    if (typeof change.photoDataUrl === 'string') {
      try {
        const converted = await convertPhoto(change.photoDataUrl);
        if (!converted || !(converted.blob instanceof Blob)) throw new TypeError('変換結果に blob がありません');
        let name = newPhotoName();
        for (let i = 0; i < 10 && used.has(name); i += 1) name = newPhotoName();
        if (typeof name !== 'string' || name === '' || used.has(name)) throw new RangeError('写真ファイル名を決められません');
        used.add(name);
        next.photoBlob = converted.blob;
        next.photoName = name;
        next.value.photo = name;
      } catch {
        // 写真だけを空にして、レコードは取り込む。内容（dataURL）はログに出さない
        next.photoBlob = null;
        next.photoName = null;
        next.value.photo = '';
        warnings.push({ recordType: change.recordType, id: change.recordId, reason: PHOTO_WARNING });
      }
    }
    changes.push(next);
  }
  return { ...plan, changes, warnings };
}

function localDataUrlToBlob(dataUrl) {
  const m = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) throw new TypeError('対応しない画像の形式です');
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

// photo.js の resizeToJpeg・dataUrlToBlob を渡して、applyPhotos 用の変換関数を作る（FR-013 の規則で縮小・JPEG にする）。
// png・webp は leather_shoe が取り込みを許す形式（sanitize.js 9 行目）のため、dataUrlToBlob の代わりに自前で復号する
export function createPhotoConverter({ resizeToJpeg, dataUrlToBlob }) {
  if (typeof resizeToJpeg !== 'function' || typeof dataUrlToBlob !== 'function') {
    throw new TypeError('resizeToJpeg と dataUrlToBlob は関数にしてください');
  }
  return async function convertPhoto(dataUrl) {
    const source = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/jpeg')
      ? dataUrlToBlob(dataUrl)
      : localDataUrlToBlob(dataUrl);
    const result = await resizeToJpeg(source);
    if (!result || !result.ok) throw new Error('写真の変換に失敗: ' + (result && result.reason));
    return { blob: result.blob };
  };
}
