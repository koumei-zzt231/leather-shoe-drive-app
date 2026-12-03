// 使用・メンテナンス・修理の記録（US3）。詳細の節として registerDetailSection に登録する。
// 外部の値（記録・入力）は textContent でだけ画面に出す。ログにトークン・台帳の内容を出さない。
// 記録に「編集」は無い（FR-020）。直すときは削除して追加し直す。
import { el, button } from './dom.js';
import { registerDetailSection } from './detail.js';
import { PHOTO_MESSAGES } from './item-form.js';
import { createScope, watchRemoval } from './photo-view.js';
import {
  REPAIR_TYPES, WEATHERS, validateUsageLog, validateMaintLog, validateRepairLog, parseNumberInput,
} from '../validate.js';
import { generateUniqueId, generatePhotoName } from '../ids.js';
import { resizeToJpeg } from '../photo.js';

const NOTE_MAX = 500;
const SAVE_FAILED_LINES = [
  '未保存です。入力した内容は端末に保持しています。',
  '原因は画面上部の保存の状態で確かめて、もう一度「保存」を押してください。',
];
const CONFLICT_TEXT = '他の端末で変更されています。保存の状態の画面で選んでください';
const WEATHER_REQUIRED = '天気を選んでください（晴・曇・雨）';

// 保存の成功で詳細が描き直されるため、「保存しました」の知らせは次の描画に引き継ぐ
let lastNotice = null;

function pad(n, width) {
  return String(n).padStart(width, '0');
}

// 端末のタイムゾーンでの今日。UTC へは換算しない（FR-017）
function todayLocal() {
  const d = new Date();
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

function hasValue(v) {
  return v !== undefined && v !== null && v !== '';
}

// 詳細の読み取り専用の一覧（detail.js）と同じ書式にする
function logLine(key, log) {
  const parts = [log.date ?? ''];
  if (key === 'usageLogs') {
    parts.push(log.weather ?? '');
  } else if (key === 'maintLogs') {
    const next = [];
    if (hasValue(log.nextCount)) next.push(`${log.nextCount} 回`);
    if (hasValue(log.nextDays)) next.push(`${log.nextDays} 日`);
    if (next.length > 0) parts.push(`次回の目安: ${next.join(' / ')}`);
    if (hasValue(log.photo)) parts.push('写真あり');
  } else {
    if (Array.isArray(log.types) && log.types.length > 0) parts.push(log.types.join('・'));
    if (hasValue(log.note)) parts.push(log.note);
  }
  return parts.filter((p) => p !== '').join('　');
}

const KINDS = {
  usage: {
    name: 'usage',
    key: 'usageLogs',
    recordType: 'usageLog',
    title: '使用記録',
    addTitle: '使用記録を追加',
    validate: (value) => validateUsageLog(value),
    messageOverrides: { weather: WEATHER_REQUIRED },
  },
  maint: {
    name: 'maint',
    key: 'maintLogs',
    recordType: 'maintLog',
    title: 'メンテナンス記録',
    addTitle: 'メンテナンス記録を追加',
    validate: (value) => validateMaintLog(value),
    hasPhoto: true,
  },
  repair: {
    name: 'repair',
    key: 'repairLogs',
    recordType: 'repairLog',
    title: '修理記録',
    addTitle: '修理記録を追加',
    validate: (value, category) => validateRepairLog(value, category),
  },
};

function mountSection(kind, args) {
  const {
    item, ledger, container, saver, store, refresh, setLedger, logs, handleConflicts,
  } = args;
  const scope = createScope();
  watchRemoval(container, () => scope.dispose());
  const name = kind.name;
  let saving = false;
  let attempt = null;
  const deleteAttempts = new Map();
  const slots = new Map();
  const draftPhoto = {
    blob: null, url: null, name: null, error: null, token: 0,
  };

  const status = el('div', { className: 'log-status', attrs: { id: `${name}-status`, role: 'status', 'aria-live': 'polite' } });
  const summary = el('p', { className: 'notice notice-error', attrs: { id: `${name}-summary`, role: 'alert' } });
  summary.hidden = true;
  const confirmBox = el('div', { className: 'log-confirm', attrs: { id: `${name}-confirm`, role: 'alertdialog', 'aria-label': '削除の確認' } });
  confirmBox.hidden = true;

  // 競合の画面を開く。開けなくても、保存の状態から再保存の操作で開き直せる
  function reportConflicts(conflicts) {
    try {
      handleConflicts?.(conflicts);
    } catch (err) {
      console.warn('競合の画面を開けませんでした', err?.name ?? '');
    }
  }

  function setStatus(lines, level = 'info') {
    status.replaceChildren(...lines.map((line) => el('p', { text: line, className: level === 'error' ? 'notice notice-error' : 'notice notice-info' })));
  }

  // ---- 入力欄の部品 ----
  function errorSlot(key, controls) {
    const slot = el('p', { className: 'field-error', attrs: { id: `${name}-err-${key}` } });
    slot.hidden = true;
    slots.set(key, { slot, controls });
    return slot;
  }

  function setFieldError(key, message) {
    const entry = slots.get(key);
    if (!entry) return false;
    entry.slot.textContent = message ?? '';
    entry.slot.hidden = !message;
    for (const control of entry.controls) {
      if (message) {
        control.setAttribute('aria-invalid', 'true');
        control.setAttribute('aria-describedby', entry.slot.id);
      } else {
        control.removeAttribute('aria-invalid');
        control.removeAttribute('aria-describedby');
      }
    }
    return true;
  }

  function clearErrors() {
    for (const key of slots.keys()) setFieldError(key, null);
    summary.textContent = '';
    summary.hidden = true;
  }

  function textField(key, label, { hint, attrs = {}, value = '' } = {}) {
    const id = `${name}-${key}`;
    const control = el('input', { attrs: { id, name: id, type: 'text', autocomplete: 'off', ...attrs } });
    control.value = value;
    const slot = errorSlot(key, [control]);
    control.addEventListener('input', () => { if (!slot.hidden) setFieldError(key, null); });
    const children = [el('label', { text: label, attrs: { for: id }, className: 'field-label' })];
    if (hint) children.push(el('span', { text: hint, className: 'field-hint' }));
    children.push(control, slot);
    return { control, row: el('div', { className: 'form-field' }, children) };
  }

  function choiceGroup(key, legend, type, values) {
    const controls = values.map((value, i) => el('input', {
      attrs: {
        type, name: `${name}-${key}`, value, id: `${name}-${key}-${i}`,
      },
    }));
    const slot = errorSlot(key, controls);
    for (const control of controls) control.addEventListener('change', () => { if (!slot.hidden) setFieldError(key, null); });
    const list = el('div', { className: 'choice-list' }, controls.map((control, i) => el('label', { className: 'choice' }, [
      control, el('span', { text: values[i] }),
    ])));
    const group = el('fieldset', { className: 'choice-group' }, [el('legend', { text: legend, className: 'field-label' }), list, slot]);
    return { controls, group };
  }

  // ---- 写真（メンテナンス記録だけ） ----
  function releasePhotoUrl() {
    if (draftPhoto.url) {
      URL.revokeObjectURL(draftPhoto.url);
      draftPhoto.url = null;
    }
  }
  function clearPhoto() {
    draftPhoto.token += 1;
    releasePhotoUrl();
    draftPhoto.blob = null;
    draftPhoto.name = null;
    draftPhoto.error = null;
  }
  scope.add(() => { draftPhoto.token += 1; releasePhotoUrl(); });

  function buildPhotoBox() {
    const previewBox = el('div', { className: 'photo-preview' });
    const message = el('p', { className: 'field-error', attrs: { id: `${name}-err-photo` } });
    message.hidden = true;
    slots.set('photo', { slot: message, controls: [] });

    function renderPhoto() {
      previewBox.replaceChildren();
      if (draftPhoto.url) {
        previewBox.append(
          el('img', { attrs: { src: draftPhoto.url, alt: '選んだ写真のプレビュー' }, className: 'photo-img' }),
          button('写真を外す', () => { clearPhoto(); renderPhoto(); }, { className: 'btn-secondary', attrs: { id: `${name}-photo-remove` } }),
        );
      } else if (draftPhoto.error) {
        previewBox.append(button('写真なしにする', () => { clearPhoto(); renderPhoto(); }, { className: 'btn-secondary', attrs: { id: `${name}-photo-clear` } }));
      }
      message.textContent = draftPhoto.error ? PHOTO_MESSAGES[draftPhoto.error] : '';
      message.hidden = !draftPhoto.error;
    }

    async function handlePhoto(input, source) {
      const file = input.files?.[0];
      if (!file) return;
      clearPhoto();
      const mine = draftPhoto.token;
      renderPhoto();
      message.textContent = '写真を処理しています…';
      message.hidden = false;
      let result;
      try {
        result = await resizeToJpeg(file);
      } catch (err) {
        console.warn('写真の処理に失敗', err?.name ?? '');
        result = { ok: false, reason: source === 'camera' ? 'camera_failed' : 'decode_failed' };
      }
      input.value = '';
      // 処理中に別の写真が選ばれた・画面が外れたときは、この結果を捨てる
      if (scope.disposed || mine !== draftPhoto.token) return;
      if (result.ok) {
        draftPhoto.blob = result.blob;
        draftPhoto.url = URL.createObjectURL(result.blob);
        draftPhoto.error = null;
      } else {
        draftPhoto.error = source === 'camera' && result.reason === 'decode_failed' ? 'camera_failed' : result.reason;
      }
      renderPhoto();
    }

    const cameraInput = el('input', { attrs: { id: `${name}-photo-camera`, type: 'file', accept: 'image/*', capture: 'environment', 'aria-label': '撮影した写真' } });
    const pickInput = el('input', { attrs: { id: `${name}-photo-pick`, type: 'file', accept: 'image/*', 'aria-label': '選んだ写真' } });
    cameraInput.hidden = true;
    pickInput.hidden = true;
    cameraInput.addEventListener('change', () => { handlePhoto(cameraInput, 'camera'); });
    pickInput.addEventListener('change', () => { handlePhoto(pickInput, 'pick'); });
    renderPhoto();
    return el('div', { className: 'form-photo' }, [
      el('p', { text: '写真（任意・1枚）', className: 'field-label' }),
      el('div', { className: 'photo-buttons' }, [
        button('撮影', () => { cameraInput.click(); }, { className: 'btn-secondary' }),
        button('写真を選ぶ', () => { pickInput.click(); }, { className: 'btn-secondary' }),
      ]),
      cameraInput, pickInput, previewBox, message,
    ]);
  }

  // ---- 種類ごとの入力欄 ----
  const dateField = textField('date', '日付', {
    hint: '例: 2026-12-02', value: todayLocal(), attrs: { maxlength: '10', placeholder: 'YYYY-MM-DD' },
  });
  const formNodes = [dateField.row];
  let collectExtra;

  if (name === 'usage') {
    const weather = choiceGroup('weather', '天気（必須）', 'radio', WEATHERS);
    formNodes.push(weather.group);
    collectExtra = () => {
      const picked = weather.controls.find((c) => c.checked);
      return { fields: picked ? { weather: picked.value } : {}, errors: [] };
    };
  } else if (name === 'maint') {
    const count = textField('nextCount', '次回の目安（回数）', {
      hint: '1以上の整数。回数か日数のどちらかは必須です', attrs: { inputmode: 'numeric' },
    });
    const days = textField('nextDays', '次回の目安（日数）', {
      hint: '1以上の整数。回数か日数のどちらかは必須です', attrs: { inputmode: 'numeric' },
    });
    formNodes.push(count.row, days.row, buildPhotoBox());
    const parseNext = (control, key, label, errors) => {
      const raw = control.value.trim();
      if (raw === '') return null;
      const parsed = parseNumberInput(raw);
      if (!parsed.ok || parsed.value < 1) {
        errors.push({ field: key, message: `${label}は1以上の整数で入力してください` });
        return null;
      }
      return parsed.value;
    };
    collectExtra = () => {
      const errors = [];
      const nextCount = parseNext(count.control, 'nextCount', '次回の目安(回数)', errors);
      const nextDays = parseNext(days.control, 'nextDays', '次回の目安(日数)', errors);
      return { fields: { nextCount, nextDays }, errors };
    };
  } else {
    const allowed = REPAIR_TYPES[item.category] ?? [];
    const types = choiceGroup('types', '修理の種別', 'checkbox', [...allowed]);
    formNodes.push(types.group);
    const noteId = `${name}-note`;
    const noteControl = el('textarea', { attrs: { id: noteId, name: noteId, rows: 3, maxlength: NOTE_MAX, autocomplete: 'off' } });
    const noteSlot = errorSlot('note', [noteControl]);
    noteControl.addEventListener('input', () => { if (!noteSlot.hidden) setFieldError('note', null); });
    // 上限を超える入力は受け付けない。黙って捨てずに、上限であることを知らせる
    noteControl.addEventListener('beforeinput', (ev) => {
      if (typeof ev.data !== 'string' || !String(ev.inputType).startsWith('insert')) return;
      const selected = (noteControl.selectionEnd ?? 0) - (noteControl.selectionStart ?? 0);
      if (noteControl.value.length - selected + ev.data.length > NOTE_MAX) {
        noteSlot.textContent = `メモは${NOTE_MAX}文字までです。これ以上は入力できません`;
        noteSlot.hidden = false;
      }
    });
    formNodes.push(el('div', { className: 'form-field' }, [
      el('label', { text: 'メモ', attrs: { for: noteId }, className: 'field-label' }),
      el('span', { text: `${NOTE_MAX}文字まで。種別かメモのどちらかは必須です`, className: 'field-hint' }),
      noteControl, noteSlot,
    ]));
    collectExtra = () => ({
      fields: { types: types.controls.filter((c) => c.checked).map((c) => c.value), note: noteControl.value.trim() },
      errors: [],
    });
  }

  function showErrors(errors) {
    const seen = new Set();
    const general = [];
    let first = null;
    for (const err of errors) {
      if (seen.has(err.field)) continue;
      seen.add(err.field);
      const message = kind.messageOverrides?.[err.field] ?? err.message;
      if (setFieldError(err.field, message)) {
        const entry = slots.get(err.field);
        if (!first && entry.controls.length > 0) first = entry.controls[0];
      } else {
        general.push(message);
      }
    }
    summary.textContent = general.length > 0 ? general.join(' ') : '入力内容を確かめてください。保存していません。';
    summary.hidden = false;
    if (first) first.focus();
  }

  async function takenIds() {
    const ids = new Set((ledger?.[kind.key] ?? []).map((r) => r.id));
    for (const change of await store.listPending()) {
      if (change.recordType === kind.recordType) ids.add(change.recordId);
    }
    return ids;
  }

  async function runSave() {
    try {
      return await saver.save();
    } catch (err) {
      console.error('保存の呼び出しに失敗', err?.name ?? '');
      return { ok: false, reason: 'unknown' };
    }
  }

  // 保存の成功後に、画面の台帳を更新して詳細を描き直す
  async function finishSuccess(text) {
    let next = null;
    try {
      const snap = await store.getSnapshot();
      next = snap?.ledger ?? null;
    } catch (err) {
      console.warn('保存後の台帳の更新に失敗', err?.name ?? '');
    }
    if (scope.disposed) {
      if (next) setLedger?.(next);
      return;
    }
    lastNotice = { name, itemId: item.id, text };
    clearPhoto();
    refresh(next ?? undefined);
  }

  async function onSave() {
    if (saving) return;
    saving = true;
    try {
      status.replaceChildren();
      clearErrors();
      confirmBox.hidden = true;
      const date = dateField.control.value.trim();
      const extra = collectExtra();
      const errors = [...extra.errors];
      if (draftPhoto.error) errors.push({ field: 'photo', message: PHOTO_MESSAGES[draftPhoto.error] });

      let id = attempt?.id;
      if (!id) {
        try {
          id = generateUniqueId(await takenIds());
        } catch (err) {
          console.error('端末内の状態を確かめられない', err?.name ?? '');
          setStatus(['保存できません。端末内の保存領域を確かめて、もう一度お試しください。入力した内容は残しています。'], 'error');
          return;
        }
      }
      const value = {
        id, itemId: item.id, date, ...extra.fields,
      };
      let photoBlob = null;
      let photoName = null;
      if (kind.hasPhoto) {
        value.photo = '';
        if (draftPhoto.blob) {
          if (!draftPhoto.name) draftPhoto.name = generatePhotoName();
          photoBlob = draftPhoto.blob;
          photoName = draftPhoto.name;
          value.photo = photoName;
        }
      }
      const all = [...errors, ...kind.validate(value, item.category).errors];
      if (all.length > 0) {
        showErrors(all);
        return;
      }

      setStatus(['保存中']);
      try {
        // 前回の保存の失敗で端末内に残した変更は、今の入力で置き換える（二重に残さない。id・写真名は同じ）
        if (attempt) await store.removePending(attempt.seq);
        attempt = null;
        const seq = await saver.record({
          op: 'add', recordType: kind.recordType, recordId: id, base: null, value, photoBlob, photoName,
        });
        attempt = { seq, id };
      } catch (err) {
        console.error('端末内への保持に失敗', err?.name ?? '');
        setStatus(['保存できません。端末内に変更を保持できませんでした。入力した内容は残しています。'], 'error');
        return;
      }
      const result = await runSave();
      if (scope.disposed && !result?.ok) return;
      if (result?.ok) {
        attempt = null;
        await finishSuccess(`${kind.title}を保存しました`);
        return;
      }
      if (result?.status === 'conflict') {
        setStatus([CONFLICT_TEXT], 'error');
        reportConflicts(result.conflicts);
        return;
      }
      setStatus(SAVE_FAILED_LINES, 'error');
    } finally {
      saving = false;
    }
  }

  // ---- 削除 ----
  let deleting = false;

  async function doDelete(record) {
    if (deleting) return;
    deleting = true;
    try {
      setStatus(['保存中']);
      try {
        const prev = deleteAttempts.get(record.id);
        if (prev !== undefined) await store.removePending(prev);
        deleteAttempts.delete(record.id);
        const seq = await saver.record({
          op: 'delete', recordType: kind.recordType, recordId: record.id, base: structuredClone(record),
        });
        deleteAttempts.set(record.id, seq);
      } catch (err) {
        console.error('端末内への保持に失敗', err?.name ?? '');
        setStatus(['削除できません。端末内に変更を保持できませんでした。'], 'error');
        return;
      }
      const result = await runSave();
      if (result?.ok) {
        deleteAttempts.delete(record.id);
        confirmBox.hidden = true;
        confirmBox.replaceChildren();
        await finishSuccess(`${kind.title}を削除しました`);
        return;
      }
      if (scope.disposed) return;
      if (result?.status === 'conflict') {
        setStatus([CONFLICT_TEXT], 'error');
        reportConflicts(result.conflicts);
        return;
      }
      setStatus(['削除はまだ保存されていません。', ...SAVE_FAILED_LINES], 'error');
    } finally {
      deleting = false;
    }
  }

  function askDelete(record) {
    const line = logLine(kind.key, record);
    const lines = [
      el('p', { text: `この${kind.title}を削除します。`, className: 'confirm-title' }),
      el('p', { text: line }),
    ];
    if (kind.hasPhoto && hasValue(record.photo)) lines.push(el('p', { text: '写真も削除されます（保存に成功した後に Drive のごみ箱へ移ります）。' }));
    lines.push(el('p', { text: 'この操作は元に戻せません。' }));
    lines.push(el('div', { className: 'detail-actions' }, [
      button('削除する', () => doDelete(record), { className: 'btn-danger', attrs: { id: `${name}-confirm-delete` } }),
      button('やめる', () => { confirmBox.hidden = true; confirmBox.replaceChildren(); }, { className: 'btn-secondary', attrs: { id: `${name}-cancel-delete` } }),
    ]));
    confirmBox.replaceChildren(...lines);
    confirmBox.hidden = false;
  }

  // ---- 組み立て ----
  const heading = el('h2', { text: `${kind.title}（${logs.length} 件）` });
  const listNodes = [];
  if (logs.length === 0) {
    listNodes.push(el('p', { text: '記録はありません', className: 'empty-note' }));
  } else {
    // 記録ごとに 1 つの ul にして、削除の操作を li の外に置く（li の文字は記録の内容だけ）
    for (const log of logs) {
      const row = el('div', { className: 'log-row', attrs: { 'data-record-id': log.id } }, [
        el('ul', { className: 'log-list' }, [el('li', { text: logLine(kind.key, log) })]),
        button('削除', () => askDelete(log), {
          className: 'btn-danger btn-small',
          attrs: { 'data-action': 'delete', 'data-record-id': log.id, 'aria-label': `${log.date ?? ''}の${kind.title}を削除` },
        }),
      ]);
      listNodes.push(row);
    }
  }

  const form = el('form', { className: 'log-form', attrs: { novalidate: 'novalidate', 'aria-label': kind.addTitle } }, [
    el('h3', { text: kind.addTitle }),
    ...formNodes,
    summary,
    button('保存', onSave, { className: 'btn-primary btn-save', attrs: { id: `${name}-save` } }),
  ]);
  form.addEventListener('submit', (ev) => ev.preventDefault());

  container.replaceChildren(heading, status, ...listNodes, confirmBox, form);

  if (lastNotice && lastNotice.name === name && lastNotice.itemId === item.id) {
    setStatus(['保存済み', lastNotice.text]);
    lastNotice = null;
  }
}

export function registerLogSections() {
  for (const kind of Object.values(KINDS)) {
    registerDetailSection(kind.name, (args) => mountSection(kind, args));
  }
}
