// 保存の前の検証。規則は specs/001-drive-register-app/data-model.md 2章を正とする。
export const CATEGORIES = Object.freeze([
  'shoe', 'bag', 'wallet', 'cardholder', 'pencase', 'notebook', 'shoehorn',
]);

export const WEATHERS = Object.freeze(['晴', '曇', '雨']);

// 出典: spec.md の Key Entities の表
export const REPAIR_TYPES = Object.freeze({
  shoe: Object.freeze(['オールソール', 'ヒール交換', '腰裏直し', '小指当て']),
  bag: Object.freeze(['持ち手交換', '金具交換', '裏地張り替え', 'ファスナー交換']),
  wallet: Object.freeze(['ホック交換', 'ファスナー交換', '裏地張り替え']),
  cardholder: Object.freeze(['ホック交換', '縫製直し']),
  pencase: Object.freeze(['ファスナー交換', '縫製直し']),
  notebook: Object.freeze(['留め具交換', 'コバ(ふち)補修', '内側ポケット補修']),
  shoehorn: Object.freeze(['持ち手補修', '先端補修', 'コード交換']),
});

// type: string は文字数の上限つき、integer は 0 以上の整数、decimal は 0 以上の有限の数
export const CATEGORY_FIELDS = Object.freeze({
  shoe: Object.freeze({
    size: { type: 'string', max: 30 },
    design: { type: 'string', max: 100 },
    construction: { type: 'string', max: 100 },
    country: { type: 'string', max: 100 },
    upper: { type: 'string', max: 100 },
  }),
  bag: Object.freeze({
    size: { type: 'string', max: 30 },
    handleType: { type: 'string', max: 100 },
    hardware: { type: 'string', max: 100 },
  }),
  wallet: Object.freeze({
    walletType: { type: 'string', max: 100 },
    cardCapacity: { type: 'integer' },
  }),
  cardholder: Object.freeze({
    cardCapacity: { type: 'integer' },
  }),
  pencase: Object.freeze({
    penCapacity: { type: 'integer' },
  }),
  notebook: Object.freeze({
    size: { type: 'string', max: 30 },
    closureType: { type: 'string', max: 100 },
  }),
  shoehorn: Object.freeze({
    length: { type: 'decimal' },
    type: { type: 'string', max: 100 },
  }),
});

const ID_PATTERN = /^[a-zA-Z0-9]{1,40}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CREATED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const COMMON_STRING_LIMITS = Object.freeze({
  brand: 100, model: 100, place: 200, color: 100, memo: 500,
});
const NOTE_MAX = 500;

export function charCount(s) {
  if (typeof s !== 'string') return 0;
  // サロゲートペア（絵文字など）を 1 文字と数える
  return Array.from(s).length;
}

export function isRealDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_PATTERN.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  // 2026-02-30 のような存在しない日は Date.UTC が翌月に繰り越すため、往復で一致を見る
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function parseNumberInput(s, { allowDecimal = false } = {}) {
  if (typeof s !== 'string') return { ok: false };
  const pattern = allowDecimal ? /^[0-9]+(\.[0-9]+)?$/ : /^[0-9]+$/;
  if (!pattern.test(s)) return { ok: false };
  const value = Number(s);
  if (!Number.isFinite(value)) return { ok: false };
  if (!allowDecimal && !Number.isSafeInteger(value)) return { ok: false };
  return { ok: true, value };
}

function isAbsent(v) {
  return v === undefined || v === null;
}

function checkString(errors, obj, field, label, max) {
  const v = obj[field];
  if (isAbsent(v)) return;
  if (typeof v !== 'string') {
    errors.push({ field, message: `${label}は文字列で入力してください` });
    return;
  }
  if (charCount(v) > max) {
    errors.push({ field, message: `${label}は${max}文字以内で入力してください` });
  }
}

function checkId(errors, obj, field, label) {
  const v = obj[field];
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) {
    errors.push({ field, message: `${label}は英数字1〜40文字にしてください` });
  }
}

function checkDate(errors, obj, field, label, required) {
  const v = obj[field];
  if (isAbsent(v) || v === '') {
    if (required) errors.push({ field, message: `${label}は必須です` });
    return;
  }
  if (!isRealDate(v)) {
    errors.push({ field, message: `${label}は実在する日付をYYYY-MM-DDで入力してください` });
  }
}

function isNonNegativeInteger(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPositiveInteger(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
}

function checkNextValue(errors, obj, field, label) {
  const v = obj[field];
  if (isAbsent(v)) return;
  if (!isPositiveInteger(v)) {
    errors.push({ field, message: `${label}は1以上の整数で入力してください` });
  }
}

const LABELS = {
  brand: 'ブランド',
  model: '型番',
  place: '購入場所',
  color: '色',
  memo: 'メモ',
  size: 'サイズ',
  design: 'デザイン',
  construction: '製法',
  country: '生産国',
  upper: 'アッパー素材',
  handleType: '持ち手の種類',
  hardware: '金具素材',
  walletType: '財布の種類',
  cardCapacity: 'カード収納数',
  penCapacity: 'ペン収納数',
  closureType: '留め具の種類',
  length: '長さ',
  type: '種類',
};

function labelOf(field) {
  return LABELS[field] ?? field;
}

function result(errors) {
  return { ok: errors.length === 0, errors };
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function validateItem(item) {
  const errors = [];
  if (!isObject(item)) {
    return result([{ field: 'item', message: 'アイテムの内容が正しくありません' }]);
  }
  checkId(errors, item, 'id', 'ID');
  const categoryOk = CATEGORIES.includes(item.category);
  if (!categoryOk) {
    errors.push({ field: 'category', message: 'カテゴリが正しくありません' });
  }
  for (const [field, max] of Object.entries(COMMON_STRING_LIMITS)) {
    checkString(errors, item, field, labelOf(field), max);
  }
  const hasText = (v) => typeof v === 'string' && v.trim().length >= 1;
  if (!hasText(item.brand) && !hasText(item.model)) {
    errors.push({ field: 'brand', message: 'ブランドか型番のどちらかを入力してください' });
  }
  checkDate(errors, item, 'purchaseDate', '購入日', false);
  if (!isAbsent(item.price) && !isNonNegativeInteger(item.price)) {
    errors.push({ field: 'price', message: '価格は0以上の整数で入力してください' });
  }
  if (!isAbsent(item.photo) && typeof item.photo !== 'string') {
    errors.push({ field: 'photo', message: '写真は写真ファイル名か空にしてください' });
  }
  checkNextValue(errors, item, 'initialNextCount', '初回の次回の目安(回数)');
  checkNextValue(errors, item, 'initialNextDays', '初回の次回の目安(日数)');
  // createdAt は登録時に設定されるため、入力の検証の時点で無いことを許す
  if (item.createdAt !== undefined &&
      (typeof item.createdAt !== 'string' || !CREATED_AT_PATTERN.test(item.createdAt))) {
    errors.push({ field: 'createdAt', message: '登録日時の形式が正しくありません' });
  }
  if (categoryOk) {
    for (const [field, rule] of Object.entries(CATEGORY_FIELDS[item.category])) {
      const label = labelOf(field);
      const v = item[field];
      if (isAbsent(v)) continue;
      if (rule.type === 'string') {
        checkString(errors, item, field, label, rule.max);
      } else if (rule.type === 'integer') {
        if (!isNonNegativeInteger(v)) {
          errors.push({ field, message: `${label}は0以上の整数で入力してください` });
        }
      } else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        errors.push({ field, message: `${label}は0以上の数で入力してください` });
      }
    }
  }
  return result(errors);
}

export function normalizeItem(item) {
  const copy = { ...item };
  if (!CATEGORIES.includes(copy.category)) return copy;
  const own = CATEGORY_FIELDS[copy.category];
  for (const fields of Object.values(CATEGORY_FIELDS)) {
    for (const field of Object.keys(fields)) {
      if (!(field in own)) delete copy[field];
    }
  }
  return copy;
}

export function validateUsageLog(log) {
  const errors = [];
  if (!isObject(log)) {
    return result([{ field: 'log', message: '使用記録の内容が正しくありません' }]);
  }
  checkId(errors, log, 'id', 'ID');
  checkId(errors, log, 'itemId', 'アイテムID');
  checkDate(errors, log, 'date', '日付', true);
  if (!WEATHERS.includes(log.weather)) {
    errors.push({ field: 'weather', message: '天気は晴・曇・雨のいずれかを選んでください' });
  }
  return result(errors);
}

export function validateMaintLog(log) {
  const errors = [];
  if (!isObject(log)) {
    return result([{ field: 'log', message: 'メンテナンス記録の内容が正しくありません' }]);
  }
  checkId(errors, log, 'id', 'ID');
  checkId(errors, log, 'itemId', 'アイテムID');
  checkDate(errors, log, 'date', '日付', true);
  checkNextValue(errors, log, 'nextCount', '次回の目安(回数)');
  checkNextValue(errors, log, 'nextDays', '次回の目安(日数)');
  if (isAbsent(log.nextCount) && isAbsent(log.nextDays)) {
    errors.push({ field: 'nextCount', message: '次回の目安(回数か日数)のどちらかを入力してください' });
  }
  if (!isAbsent(log.photo) && typeof log.photo !== 'string') {
    errors.push({ field: 'photo', message: '写真は写真ファイル名か空にしてください' });
  }
  return result(errors);
}

export function validateRepairLog(log, category) {
  const errors = [];
  if (!isObject(log)) {
    return result([{ field: 'log', message: '修理記録の内容が正しくありません' }]);
  }
  checkId(errors, log, 'id', 'ID');
  checkId(errors, log, 'itemId', 'アイテムID');
  checkDate(errors, log, 'date', '日付', true);
  const allowed = REPAIR_TYPES[category];
  if (!allowed) {
    errors.push({ field: 'category', message: 'アイテムのカテゴリが正しくありません' });
  }
  const types = log.types;
  if (!isAbsent(types) && !Array.isArray(types)) {
    errors.push({ field: 'types', message: '修理の種別は配列で指定してください' });
  } else if (allowed && Array.isArray(types)) {
    for (const t of types) {
      if (!allowed.includes(t)) {
        errors.push({ field: 'types', message: 'このカテゴリに無い修理の種別が含まれています' });
        break;
      }
    }
  }
  checkString(errors, log, 'note', 'メモ', NOTE_MAX);
  const hasTypes = Array.isArray(types) && types.length >= 1;
  const hasNote = typeof log.note === 'string' && charCount(log.note) >= 1;
  if (!hasTypes && !hasNote) {
    errors.push({ field: 'types', message: '修理の種別かメモのどちらかを入力してください' });
  }
  return result(errors);
}
