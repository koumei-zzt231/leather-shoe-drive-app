// アイテムの登録画面（US2）。外部の値（入力・写真のファイル名）は textContent でだけ画面に出す。
// ログにトークン・台帳の内容を出さない。blob URL は差し替え・リセット・画面の切り替えで解放する。
import { el, button } from './dom.js';
import { registerView } from './shell.js';
import {
  CATEGORIES, CATEGORY_FIELDS, validateItem, parseNumberInput, charCount, isRealDate, normalizeItem,
} from '../validate.js';
import { generateUniqueId, generatePhotoName } from '../ids.js';
import { resizeToJpeg } from '../photo.js';

export const CATEGORY_LABELS = {
  shoe: '靴',
  bag: 'バッグ',
  wallet: '財布',
  cardholder: '名刺入れ',
  pencase: 'ペンケース',
  notebook: '手帳',
  shoehorn: 'シューホーン',
};

export const COMMON_FIELDS = [
  { key: 'brand', label: 'ブランド', kind: 'text', max: 100, hint: 'ブランドか型番のどちらかは必須です' },
  { key: 'model', label: '型番', kind: 'text', max: 100 },
  { key: 'purchaseDate', label: '購入日', kind: 'date', hint: '例: 2026-02-28' },
  { key: 'price', label: '価格', kind: 'integer', hint: '円。0以上の整数' },
  { key: 'place', label: '購入場所', kind: 'text', max: 200 },
  { key: 'color', label: '色', kind: 'text', max: 100 },
  { key: 'memo', label: 'メモ', kind: 'textarea', max: 500 },
  {
    key: 'initialNextCount', label: 'メンテナンスの目安（回数）', kind: 'integer', min: 1, hint: '次のメンテナンスまでの使用回数。1以上の整数（任意）',
  },
  {
    key: 'initialNextDays', label: 'メンテナンスの目安（日数）', kind: 'integer', min: 1, hint: '次のメンテナンスまでの日数。1以上の整数（任意）',
  },
];

// 固有項目の表示名。型と上限は validate.js の CATEGORY_FIELDS を使う（二重に持たない）
export const SPECIFIC_LABELS = {
  size: 'サイズ',
  design: 'デザイン',
  construction: '製法',
  country: '生産国',
  upper: 'アッパー素材',
  handleType: '持ち手の種類',
  hardware: '金具素材',
  walletType: '種類',
  cardCapacity: 'カード収納枚数',
  penCapacity: 'ペン収納数',
  closureType: '留め具の種類',
  length: '長さ（cm）',
  type: '種類',
};
const CATEGORY_LABEL_OVERRIDES = { notebook: { size: '対応サイズ' } };

export function specificFields(category) {
  const rules = CATEGORY_FIELDS[category] ?? {};
  return Object.entries(rules).map(([key, rule]) => {
    const label = CATEGORY_LABEL_OVERRIDES[category]?.[key] ?? SPECIFIC_LABELS[key] ?? key;
    if (rule.type === 'string') return { key, label, kind: 'text', max: rule.max };
    if (rule.type === 'integer') return { key, label, kind: 'integer', hint: '0以上の整数' };
    return { key, label, kind: 'decimal', hint: '0以上の数（小数可）' };
  });
}

export const PHOTO_MESSAGES = {
  too_large: '写真が大きすぎます。別の写真を選んでください',
  decode_failed: '写真を読み込めません',
  camera_failed: '撮影できません。写真を選ぶか、写真なしで登録できます',
};

// 入力欄から値を集める。数値は parseNumberInput で検証し、不正な値は errors に入れる。編集画面（detail.js）も使う
export function collectFromControls(controls, category) {
  const errors = [];
  const item = { category };
  const fields = [...COMMON_FIELDS, ...specificFields(category)];
  for (const field of fields) {
    const control = controls.get(field.key);
    if (!control) continue;
    const raw = trimmed(control);
    if (field.kind === 'integer' || field.kind === 'decimal') {
      if (raw === '') {
        if (field.key.startsWith('initialNext')) item[field.key] = null;
        continue;
      }
      const parsed = parseNumberInput(raw, { allowDecimal: field.kind === 'decimal' });
      if (!parsed.ok) {
        const msg = field.kind === 'decimal' ? `${field.label}は0以上の数で入力してください` : `${field.label}は${field.min === 1 ? '1' : '0'}以上の整数で入力してください`;
        errors.push({ field: field.key, message: msg });
      } else if (field.min !== undefined && parsed.value < field.min) {
        errors.push({ field: field.key, message: `${field.label}は${field.min}以上の整数で入力してください` });
      } else {
        item[field.key] = parsed.value;
      }
      continue;
    }
    if (raw === '') continue;
    if (field.kind === 'date') {
      if (!isRealDate(raw)) {
        errors.push({ field: field.key, message: `${field.label}の形式が正しくありません（例: 2026-02-28）` });
        continue;
      }
      item[field.key] = raw;
      continue;
    }
    if (field.max !== undefined && charCount(raw) > field.max) {
      errors.push({ field: field.key, message: `${field.label}は${field.max}文字以内で入力してください` });
      continue;
    }
    item[field.key] = raw;
  }
  return { item, errors };
}

let disposeCurrent = null;

function trimmed(input) {
  return input.value.trim();
}

function renderRegister(content, context) {
  if (disposeCurrent) disposeCurrent();

  const store = context?.store;
  const saver = context?.saver;
  const now = context?.now;
  if (!store || !saver || typeof now !== 'function') {
    content.replaceChildren(el('p', { text: '登録の画面を表示できませんでした。ページを開き直してください。' }));
    return;
  }

  let ledger = context.ledger ?? null;
  let category = 'shoe';
  const controls = new Map();
  const errorSlots = new Map();
  const draft = new Map();
  let attempt = null;
  let saving = false;
  let disposed = false;

  const photo = { blob: null, url: null, name: null, error: null, token: 0 };

  const statusArea = el('div', { className: 'form-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  const summary = el('p', { className: 'notice notice-error', attrs: { role: 'alert' } });
  summary.hidden = true;
  const specificBox = el('div', { className: 'form-specific' });
  const commonBox = el('div', { className: 'form-common' });
  const photoBox = el('div', { className: 'form-photo' });
  const form = el('form', { className: 'item-form', attrs: { novalidate: 'novalidate' } });

  function setStatus(lines, kind = 'info') {
    const nodes = lines.map((line) => el('p', { text: line, className: kind === 'error' ? 'notice notice-error' : 'notice notice-info' }));
    statusArea.replaceChildren(...nodes);
  }

  function clearStatus() {
    statusArea.replaceChildren();
  }

  function setFieldError(key, message) {
    const slot = errorSlots.get(key);
    const control = controls.get(key);
    if (!slot) return false;
    slot.textContent = message ?? '';
    slot.hidden = !message;
    if (control) {
      if (message) {
        control.setAttribute('aria-invalid', 'true');
        control.setAttribute('aria-describedby', slot.id);
      } else {
        control.removeAttribute('aria-invalid');
        control.removeAttribute('aria-describedby');
      }
    }
    return true;
  }

  function clearAllErrors() {
    for (const key of errorSlots.keys()) setFieldError(key, null);
    summary.textContent = '';
    summary.hidden = true;
  }

  function makeField(field) {
    const id = `f-${field.key}`;
    const errId = `err-${field.key}`;
    const attrs = { id, autocomplete: 'off', name: field.key };
    let control;
    if (field.kind === 'textarea') {
      control = el('textarea', { attrs: { ...attrs, rows: 3, maxlength: field.max } });
    } else {
      control = el('input', { attrs: { ...attrs, type: 'text' } });
      if (field.kind === 'text') control.setAttribute('maxlength', String(field.max));
      if (field.kind === 'date') {
        control.setAttribute('maxlength', '10');
        control.setAttribute('placeholder', 'YYYY-MM-DD');
      }
      if (field.kind === 'integer') control.setAttribute('inputmode', 'numeric');
      if (field.kind === 'decimal') control.setAttribute('inputmode', 'decimal');
    }
    const draftValue = draft.get(field.key);
    if (draftValue !== undefined) control.value = draftValue;
    const slot = el('p', { className: 'field-error', attrs: { id: errId } });
    slot.hidden = true;
    controls.set(field.key, control);
    errorSlots.set(field.key, slot);

    control.addEventListener('input', () => {
      draft.set(field.key, control.value);
      if (control.getAttribute('aria-invalid') === 'true' || !slot.hidden) setFieldError(field.key, null);
    });
    if (field.kind === 'text' || field.kind === 'textarea') {
      // 上限を超える入力は受け付けない。黙って捨てずに、上限であることを知らせる
      control.addEventListener('beforeinput', (ev) => {
        if (typeof ev.data !== 'string' || !String(ev.inputType).startsWith('insert')) return;
        const selected = (control.selectionEnd ?? 0) - (control.selectionStart ?? 0);
        if (control.value.length - selected + ev.data.length > field.max) {
          slot.textContent = `${field.label}は${field.max}文字までです。これ以上は入力できません`;
          slot.hidden = false;
        }
      });
    }

    const children = [el('label', { text: field.label, attrs: { for: id }, className: 'field-label' })];
    if (field.hint) children.push(el('span', { text: field.hint, className: 'field-hint' }));
    children.push(control, slot);
    return el('div', { className: 'form-field' }, children);
  }

  function renderSpecific() {
    for (const key of [...controls.keys()]) {
      if (!COMMON_FIELDS.some((f) => f.key === key)) {
        controls.delete(key);
        errorSlots.delete(key);
      }
    }
    const fields = specificFields(category).map((f) => makeField(f));
    specificBox.replaceChildren(...fields);
  }

  function releasePhotoUrl() {
    if (photo.url) {
      URL.revokeObjectURL(photo.url);
      photo.url = null;
    }
  }

  function clearPhoto() {
    photo.token += 1;
    releasePhotoUrl();
    photo.blob = null;
    photo.name = null;
    photo.error = null;
  }

  const cameraInput = el('input', { attrs: { type: 'file', accept: 'image/*', capture: 'environment', 'aria-label': '撮影した写真' } });
  const pickInput = el('input', { attrs: { type: 'file', accept: 'image/*', 'aria-label': '選んだ写真' } });
  cameraInput.hidden = true;
  pickInput.hidden = true;
  const photoMessage = el('p', { className: 'field-error', attrs: { id: 'err-photo' } });
  photoMessage.hidden = true;
  const previewBox = el('div', { className: 'photo-preview' });

  function renderPhoto() {
    previewBox.replaceChildren();
    if (photo.url) {
      previewBox.append(
        el('img', { attrs: { src: photo.url, alt: '選んだ写真のプレビュー' }, className: 'photo-img' }),
        button('写真を外す', () => { clearPhoto(); renderPhoto(); }, { className: 'btn-secondary' }),
      );
    } else if (photo.error) {
      previewBox.append(button('写真なしにする', () => { clearPhoto(); renderPhoto(); }, { className: 'btn-secondary' }));
    }
    photoMessage.textContent = photo.error ? PHOTO_MESSAGES[photo.error] : '';
    photoMessage.hidden = !photo.error;
  }

  async function handlePhoto(input, source) {
    const file = input.files?.[0];
    if (!file) return;
    clearPhoto();
    const token = photo.token;
    renderPhoto();
    photoMessage.textContent = '写真を処理しています…';
    photoMessage.hidden = false;
    let result;
    try {
      result = await resizeToJpeg(file);
    } catch (err) {
      console.warn('写真の処理に失敗', err?.name ?? '');
      result = { ok: false, reason: source === 'camera' ? 'camera_failed' : 'decode_failed' };
    }
    input.value = '';
    // 処理中に別の写真が選ばれていたら、この結果は捨てる
    if (disposed || token !== photo.token) return;
    if (result.ok) {
      photo.blob = result.blob;
      photo.url = URL.createObjectURL(result.blob);
      photo.error = null;
    } else {
      photo.error = source === 'camera' && result.reason === 'decode_failed' ? 'camera_failed' : result.reason;
    }
    renderPhoto();
  }

  cameraInput.addEventListener('change', () => { handlePhoto(cameraInput, 'camera'); });
  pickInput.addEventListener('change', () => { handlePhoto(pickInput, 'pick'); });

  const photoButtons = el('div', { className: 'photo-buttons' }, [
    button('撮影', () => { cameraInput.click(); }, { className: 'btn-secondary' }),
    button('写真を選ぶ', () => { pickInput.click(); }, { className: 'btn-secondary' }),
  ]);
  photoBox.append(
    el('p', { text: '写真（任意）', className: 'field-label' }),
    photoButtons, cameraInput, pickInput, previewBox, photoMessage,
  );

  // 入力欄から値を集める。数値は parseNumberInput で検証し、不正な値は errors に入れる
  function collect() {
    return collectFromControls(controls, category);
  }

  function showErrors(errors) {
    const seen = new Set();
    const general = [];
    let firstControl = null;
    for (const err of errors) {
      if (seen.has(err.field)) continue;
      seen.add(err.field);
      if (setFieldError(err.field, err.message)) {
        if (!firstControl) firstControl = controls.get(err.field);
      } else {
        general.push(err.message);
      }
    }
    summary.textContent = general.length > 0 ? general.join(' ') : '入力内容を確かめてください。保存していません。';
    summary.hidden = false;
    if (firstControl) firstControl.focus();
  }

  function usedIds() {
    return ledger?.items?.map((i) => i.id) ?? [];
  }

  async function takenIds() {
    const ids = new Set(usedIds());
    const pending = await store.listPending();
    for (const change of pending) {
      if (change.recordType === 'item') ids.add(change.recordId);
    }
    return ids;
  }

  function resetForm() {
    clearPhoto();
    draft.clear();
    attempt = null;
    controls.clear();
    errorSlots.clear();
    commonBox.replaceChildren(...COMMON_FIELDS.map((f) => makeField(f)));
    renderSpecific();
    renderPhoto();
    clearAllErrors();
  }

  async function onSave() {
    if (saving) return;
    saving = true;
    try {
      clearStatus();
      clearAllErrors();
      const { item, errors } = collect();
      // id は検証の後で決める。検証のためだけの仮の値を入れる
      const check = validateItem({ ...item, id: 'a' });
      const all = [...errors];
      for (const e of check.errors) {
        if (e.field !== 'id') all.push(e);
      }
      if (photo.error) all.push({ field: 'photo', message: PHOTO_MESSAGES[photo.error] });
      if (all.length > 0) {
        showErrors(all.filter((e) => e.field !== 'photo'));
        if (photo.error) photoMessage.hidden = false;
        return;
      }

      setStatus(['保存中']);
      let ids;
      try {
        ids = await takenIds();
        if (attempt) ids.delete(attempt.id);
      } catch (err) {
        console.error('端末内の状態を確かめられない', err?.name ?? '');
        setStatus(['保存できません。端末内の保存領域を確かめて、もう一度お試しください。入力した内容は残しています。'], 'error');
        return;
      }
      const id = attempt?.id ?? generateUniqueId(ids);
      const createdAt = attempt?.createdAt ?? now();
      const value = normalizeItem({ ...item, id, createdAt, photo: '' });
      let photoBlob = null;
      let photoName = null;
      if (photo.blob) {
        if (!photo.name) photo.name = generatePhotoName();
        photoBlob = photo.blob;
        photoName = photo.name;
        value.photo = photoName;
      }
      const finalCheck = validateItem(value);
      if (!finalCheck.ok) {
        showErrors(finalCheck.errors);
        clearStatus();
        return;
      }

      try {
        // 前回の保存の失敗で端末内に残した変更は、今の入力で置き換える（二重に残さない）
        if (attempt) await store.removePending(attempt.seq);
        attempt = null;
        const seq = await saver.record({
          op: 'add', recordType: 'item', recordId: id, base: null, value, photoBlob, photoName,
        });
        attempt = { seq, id, createdAt };
      } catch (err) {
        console.error('端末内への保持に失敗', err?.name ?? '');
        setStatus(['保存できません。端末内に変更を保持できませんでした。入力した内容は残しています。'], 'error');
        return;
      }

      let result;
      try {
        result = await saver.save();
      } catch (err) {
        console.error('保存の呼び出しに失敗', err?.name ?? '');
        result = { ok: false, reason: 'unknown' };
      }
      if (disposed) return;
      if (result?.ok) {
        try {
          const snap = await store.getSnapshot();
          if (snap?.ledger) {
            ledger = snap.ledger;
            context.setLedger?.(snap.ledger);
          }
        } catch (err) {
          console.warn('保存後の台帳の更新に失敗', err?.name ?? '');
        }
        const title = [value.brand, value.model].filter((v) => typeof v === 'string' && v !== '').join(' ');
        resetForm();
        setStatus(['保存済み', `『${title}』を登録しました`]);
        return;
      }
      setStatus([
        '未保存です。入力した内容は端末に保持しています。',
        '原因は画面上部の保存の状態で確かめて、もう一度「保存」を押してください。',
      ], 'error');
    } finally {
      saving = false;
    }
  }

  const categorySelect = el('select', { attrs: { id: 'f-category', name: 'category' } });
  for (const value of CATEGORIES) {
    categorySelect.append(el('option', { text: CATEGORY_LABELS[value], attrs: { value } }));
  }
  categorySelect.value = category;
  categorySelect.addEventListener('change', () => {
    category = categorySelect.value;
    renderSpecific();
    clearAllErrors();
  });

  const saveButton = button('保存', onSave, { className: 'btn-primary btn-save' });
  form.addEventListener('submit', (ev) => ev.preventDefault());

  commonBox.replaceChildren(...COMMON_FIELDS.map((f) => makeField(f)));
  renderSpecific();
  form.append(
    el('div', { className: 'form-field' }, [
      el('label', { text: 'カテゴリ', attrs: { for: 'f-category' }, className: 'field-label' }),
      categorySelect,
    ]),
    commonBox, specificBox, photoBox, summary, saveButton,
  );

  content.replaceChildren(el('section', { className: 'screen' }, [
    el('h1', { text: 'アイテムの登録' }),
    statusArea,
    form,
  ]));

  disposeCurrent = () => {
    disposed = true;
    clearPhoto();
    if (disposeCurrent) disposeCurrent = null;
  };
}

export function registerItemForm() {
  registerView('register', renderRegister);
}
