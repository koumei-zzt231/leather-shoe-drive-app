// アイテムの詳細・編集・削除（US5）。外部の値は textContent でだけ画面に出す。
// 保存は saver.record → saver.save。写真のごみ箱への移動は、台帳の保存の成功後に saver が行う（FR-035）。
// ログにトークン・台帳の内容を出さない。blob URL は画面の切り替え・取り外し・保存で解放する。
import { el, button, formatDateTime } from './dom.js';
import {
  CATEGORY_LABELS, COMMON_FIELDS, PHOTO_MESSAGES, specificFields, collectFromControls,
} from './item-form.js';
import {
  CATEGORIES, CATEGORY_FIELDS, validateItem, validateRepairLog, normalizeItem,
} from '../validate.js';
import { sortLogsForDetail } from '../ledger.js';
import { generatePhotoName } from '../ids.js';
import { resizeToJpeg } from '../photo.js';
import {
  createPhotoLoader, createScope, watchRemoval, showPhotoInto,
} from './photo-view.js';

// 後の担当（US3）が、詳細に節を足す口。renderFn({ item, ledger, container, saver, store, drive, now, refresh, setLedger, logs })
// 名前が 'usage'・'maint'・'repair' の節は、読み取り専用の記録の一覧の代わりに、その位置へ置かれる。それ以外は末尾に足される
const sections = new Map();

export function registerDetailSection(name, renderFn) {
  if (typeof name !== 'string' || name === '') throw new TypeError('name は空でない文字列にしてください');
  if (typeof renderFn !== 'function') throw new TypeError('renderFn は関数にしてください');
  sections.set(name, renderFn);
}

const LOG_SECTIONS = [
  { name: 'usage', key: 'usageLogs', title: '使用記録' },
  { name: 'maint', key: 'maintLogs', title: 'メンテナンス記録' },
  { name: 'repair', key: 'repairLogs', title: '修理記録' },
];

const SAVE_FAILED_LINES = [
  '未保存です。変更した内容は端末に保持しています。',
  '原因は画面上部の保存の状態で確かめて、もう一度「保存」を押してください。',
];
const CONFLICT_TEXT = '他の端末で変更されています。保存の状態の画面で選んでください';

function itemTitle(item) {
  return [item.brand, item.model].filter((v) => typeof v === 'string' && v !== '').join(' ');
}

function hasValue(v) {
  return v !== undefined && v !== null && v !== '';
}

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

function editableKeys() {
  const keys = new Set(COMMON_FIELDS.map((f) => f.key));
  for (const fields of Object.values(CATEGORY_FIELDS)) for (const k of Object.keys(fields)) keys.add(k);
  return keys;
}

export function showDetail(content, context, itemId, { onBack }) {
  const ctx = { ...context };
  ctx.setLedger = (next) => {
    ctx.ledger = next;
    context.setLedger?.(next);
  };
  let scope = null;

  function newScope(root) {
    if (scope) scope.dispose();
    const mine = createScope();
    scope = mine;
    // 自分の画面が外れたときだけ、自分の後始末をする（次の画面の scope を巻き込まない）
    watchRemoval(root, () => mine.dispose());
    return mine;
  }

  function findItem() {
    return ctx.ledger?.items?.find((i) => i.id === itemId) ?? null;
  }

  function back(opts) {
    if (scope) scope.dispose();
    onBack(opts);
  }

  function reportConflicts(conflicts) {
    try {
      ctx.handleConflicts?.(conflicts);
    } catch (err) {
      console.warn('競合の画面を開けませんでした', err?.name ?? '');
    }
  }

  // 保存の後の台帳を、画面が持つ台帳に反映する
  async function adoptSnapshot() {
    try {
      const snap = await ctx.store.getSnapshot();
      if (snap?.ledger) ctx.setLedger(snap.ledger);
    } catch (err) {
      console.warn('保存後の台帳の更新に失敗', err?.name ?? '');
    }
  }

  async function runSave() {
    try {
      return await ctx.saver.save();
    } catch (err) {
      console.error('保存の呼び出しに失敗', err?.name ?? '');
      return { ok: false, reason: 'unknown' };
    }
  }

  function renderMissing() {
    const root = el('section', { className: 'screen' }, [
      el('h1', { text: 'アイテムが見つかりません' }),
      el('p', { text: 'このアイテムは、台帳にありません。削除されたか、まだ読み込まれていない可能性があります。' }),
      button('一覧へ戻る', () => back(), { className: 'btn-secondary' }),
    ]);
    content.replaceChildren(root);
    newScope(root);
  }

  // ---- 詳細 ----
  function renderDetail({ notice = null } = {}) {
    const item = findItem();
    if (!item) {
      renderMissing();
      return;
    }
    const logsOf = (key) => sortLogsForDetail(ctx.ledger[key].filter((l) => l.itemId === itemId));
    const root = el('section', { className: 'screen detail-screen' });
    const sc = newScope(root);
    const loader = createPhotoLoader({ drive: ctx.drive, store: ctx.store });
    sc.add(() => loader.dispose());

    const status = el('div', { className: 'form-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    if (notice) status.append(el('p', { text: notice, className: 'notice notice-info' }));
    const confirmBox = el('div', { className: 'confirm-box', attrs: { role: 'alertdialog', 'aria-label': '削除の確認' } });
    confirmBox.hidden = true;

    const photoBox = el('div', { className: 'detail-photo' });
    showPhotoInto(photoBox, loader, item.photo, { alt: `${itemTitle(item)}の写真`, imgClass: 'photo-img' });

    const dl = el('dl', { className: 'detail-list' });
    const addRow = (label, value) => {
      dl.append(el('dt', { text: label }), el('dd', { text: value }));
    };
    addRow('カテゴリ', CATEGORY_LABELS[item.category] ?? '');
    for (const field of COMMON_FIELDS) {
      if (hasValue(item[field.key])) addRow(field.label, item[field.key]);
    }
    for (const field of specificFields(item.category)) {
      if (hasValue(item[field.key])) addRow(field.label, item[field.key]);
    }
    if (hasValue(item.createdAt)) addRow('登録日時', formatDateTime(item.createdAt));

    const actions = el('div', { className: 'detail-actions' }, [
      button('編集', () => renderEdit(), { className: 'btn-primary', attrs: { id: 'detail-edit' } }),
      button('削除', () => showDeleteConfirm(), { className: 'btn-danger', attrs: { id: 'detail-delete' } }),
    ]);

    function showDeleteConfirm() {
      const counts = {
        usage: logsOf('usageLogs').length, maint: logsOf('maintLogs').length, repair: logsOf('repairLogs').length,
      };
      confirmBox.replaceChildren(
        el('p', { text: `「${itemTitle(item)}」を削除します。`, className: 'confirm-title' }),
        el('p', {
          text: `使用記録 ${counts.usage} 件・メンテナンス記録 ${counts.maint} 件・修理記録 ${counts.repair} 件も一緒に消えます。この操作は元に戻せません。`,
        }),
        el('div', { className: 'detail-actions' }, [
          button('削除する', () => doDelete(item, status), { className: 'btn-danger', attrs: { id: 'confirm-delete' } }),
          button('やめる', () => { confirmBox.hidden = true; confirmBox.replaceChildren(); }, { className: 'btn-secondary', attrs: { id: 'cancel-delete' } }),
        ]),
      );
      confirmBox.hidden = false;
    }

    root.append(
      button('一覧へ戻る', () => back(), { className: 'btn-secondary', attrs: { id: 'detail-back' } }),
      el('h1', { text: itemTitle(item) }),
      status, photoBox, dl, actions, confirmBox,
    );

    // 記録（読み取り専用）。US3 が節を登録した種類は、その節に置き換える
    const sectionArgs = {
      item, ledger: ctx.ledger, saver: ctx.saver, store: ctx.store, drive: ctx.drive, now: ctx.now,
      setLedger: ctx.setLedger, handleConflicts: (conflicts) => reportConflicts(conflicts),
      refresh: (nextLedger) => {
        if (nextLedger) ctx.setLedger(nextLedger);
        renderDetail();
      },
    };
    for (const sec of LOG_SECTIONS) {
      const logs = logsOf(sec.key);
      const box = el('section', { className: 'detail-section', attrs: { 'data-section': sec.name } });
      root.append(box);
      const custom = sections.get(sec.name);
      if (custom) {
        runSection(custom, sec.name, box, { ...sectionArgs, logs });
      } else {
        box.append(el('h2', { text: `${sec.title}（${logs.length} 件）` }));
        if (logs.length === 0) {
          box.append(el('p', { text: '記録はありません', className: 'empty-note' }));
        } else {
          const ul = el('ul', { className: 'log-list' });
          for (const log of logs) ul.append(el('li', { text: logLine(sec.key, log) }));
          box.append(ul);
        }
      }
    }
    for (const [name, fn] of sections) {
      if (LOG_SECTIONS.some((s) => s.name === name)) continue;
      const box = el('section', { className: 'detail-section', attrs: { 'data-section': name } });
      root.append(box);
      runSection(fn, name, box, sectionArgs);
    }
    content.replaceChildren(root);
  }

  function runSection(fn, name, box, args) {
    try {
      fn({ ...args, container: box });
    } catch (err) {
      console.error('詳細の節の描画に失敗', name, err?.name ?? '');
      box.replaceChildren(el('p', { text: 'この節を表示できませんでした。', className: 'notice notice-error' }));
    }
  }

  // ---- 削除 ----
  let deleteAttempt = null;

  async function doDelete(item, status) {
    const setStatus = (lines, kind = 'info') => {
      status.replaceChildren(...lines.map((line) => el('p', { text: line, className: kind === 'error' ? 'notice notice-error' : 'notice notice-info' })));
    };
    setStatus(['保存中']);
    try {
      // 前回の削除が未保存のまま残っていれば、二重に積まない
      if (deleteAttempt !== null) await ctx.store.removePending(deleteAttempt);
      deleteAttempt = null;
      deleteAttempt = await ctx.saver.record({
        op: 'delete', recordType: 'item', recordId: item.id, base: structuredClone(item),
      });
    } catch (err) {
      console.error('端末内への保持に失敗', err?.name ?? '');
      setStatus(['削除できません。端末内に変更を保持できませんでした。'], 'error');
      return;
    }
    const result = await runSave();
    if (result?.ok) {
      deleteAttempt = null;
      await adoptSnapshot();
      back({ notice: `『${itemTitle(item)}』を削除しました` });
      return;
    }
    if (result?.status === 'conflict') {
      setStatus([CONFLICT_TEXT], 'error');
      reportConflicts(result.conflicts);
      return;
    }
    setStatus(['削除はまだ保存されていません。', ...SAVE_FAILED_LINES], 'error');
  }

  // ---- 編集 ----
  function renderEdit() {
    const base = findItem();
    if (!base) {
      renderMissing();
      return;
    }
    const baseCopy = structuredClone(base);
    const root = el('section', { className: 'screen edit-screen' });
    const sc = newScope(root);
    const loader = createPhotoLoader({ drive: ctx.drive, store: ctx.store });
    sc.add(() => loader.dispose());

    let category = base.category;
    const controls = new Map();
    const errorSlots = new Map();
    const draft = new Map();
    let attempt = null;
    let saving = false;

    // 写真: keep（今のまま）・new（差し替え）・remove（外す）
    const photo = { mode: 'keep', blob: null, url: null, name: null, error: null, token: 0 };

    const status = el('div', { className: 'form-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    const summary = el('p', { className: 'notice notice-error', attrs: { role: 'alert' } });
    summary.hidden = true;
    const confirmBox = el('div', { className: 'confirm-box', attrs: { role: 'alertdialog', 'aria-label': 'カテゴリ変更の確認' } });
    confirmBox.hidden = true;
    const commonBox = el('div', { className: 'form-common' });
    const specificBox = el('div', { className: 'form-specific' });
    const photoBox = el('div', { className: 'form-photo' });
    const previewBox = el('div', { className: 'photo-preview' });
    const photoMessage = el('p', { className: 'field-error', attrs: { id: 'err-photo' } });
    photoMessage.hidden = true;

    function setStatus(lines, kind = 'info') {
      status.replaceChildren(...lines.map((line) => el('p', { text: line, className: kind === 'error' ? 'notice notice-error' : 'notice notice-info' })));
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
      const initial = draft.has(field.key) ? draft.get(field.key) : (hasValue(base[field.key]) ? String(base[field.key]) : '');
      control.value = initial;
      draft.set(field.key, initial);
      const slot = el('p', { className: 'field-error', attrs: { id: errId } });
      slot.hidden = true;
      controls.set(field.key, control);
      errorSlots.set(field.key, slot);
      control.addEventListener('input', () => {
        draft.set(field.key, control.value);
        if (!slot.hidden) setFieldError(field.key, null);
      });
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
      specificBox.replaceChildren(...specificFields(category).map((f) => makeField(f)));
    }

    // ---- 写真 ----
    function releaseNewUrl() {
      if (photo.url) {
        URL.revokeObjectURL(photo.url);
        photo.url = null;
      }
    }
    sc.add(() => { releaseNewUrl(); photo.token += 1; });

    function renderPhoto() {
      const shown = el('div', { className: 'detail-photo' });
      previewBox.replaceChildren();
      if (photo.mode === 'new' && photo.url) {
        previewBox.append(el('img', { attrs: { src: photo.url, alt: '選んだ写真のプレビュー' }, className: 'photo-img' }));
      } else if (photo.mode === 'keep' && hasValue(base.photo)) {
        previewBox.append(shown);
        showPhotoInto(shown, loader, base.photo, { alt: '今の写真', imgClass: 'photo-img' });
      } else if (photo.mode === 'remove') {
        previewBox.append(el('p', { text: '写真を外します（保存すると反映されます）', className: 'field-hint' }));
      } else {
        previewBox.append(el('p', { text: '写真なし', className: 'field-hint' }));
      }
      photoMessage.textContent = photo.error ? PHOTO_MESSAGES[photo.error] : '';
      photoMessage.hidden = !photo.error;
    }

    async function handlePhoto(input, source) {
      const file = input.files?.[0];
      if (!file) return;
      photo.token += 1;
      const token = photo.token;
      photo.error = null;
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
      if (sc.disposed || token !== photo.token) return;
      if (result.ok) {
        releaseNewUrl();
        photo.mode = 'new';
        photo.blob = result.blob;
        photo.url = URL.createObjectURL(result.blob);
        photo.name = null;
        photo.error = null;
      } else {
        photo.error = source === 'camera' && result.reason === 'decode_failed' ? 'camera_failed' : result.reason;
      }
      renderPhoto();
    }

    const cameraInput = el('input', { attrs: { type: 'file', accept: 'image/*', capture: 'environment', 'aria-label': '撮影した写真' } });
    const pickInput = el('input', { attrs: { type: 'file', accept: 'image/*', 'aria-label': '選んだ写真' } });
    cameraInput.hidden = true;
    pickInput.hidden = true;
    cameraInput.addEventListener('change', () => { handlePhoto(cameraInput, 'camera'); });
    pickInput.addEventListener('change', () => { handlePhoto(pickInput, 'pick'); });

    function removePhoto() {
      photo.token += 1;
      releaseNewUrl();
      photo.blob = null;
      photo.name = null;
      photo.error = null;
      photo.mode = hasValue(base.photo) ? 'remove' : 'keep';
      renderPhoto();
    }

    function resetPhoto() {
      photo.token += 1;
      releaseNewUrl();
      photo.blob = null;
      photo.name = null;
      photo.error = null;
      photo.mode = 'keep';
      renderPhoto();
    }

    photoBox.append(
      el('p', { text: '写真', className: 'field-label' }),
      el('div', { className: 'photo-buttons' }, [
        button('撮影', () => { cameraInput.click(); }, { className: 'btn-secondary' }),
        button('写真を選ぶ', () => { pickInput.click(); }, { className: 'btn-secondary' }),
        button('写真を外す', removePhoto, { className: 'btn-secondary', attrs: { id: 'edit-photo-remove' } }),
        button('写真を元に戻す', resetPhoto, { className: 'btn-secondary', attrs: { id: 'edit-photo-reset' } }),
      ]),
      cameraInput, pickInput, previewBox, photoMessage,
    );

    // ---- 検証と保存 ----
    function buildValue(collected) {
      const value = structuredClone(baseCopy);
      for (const key of editableKeys()) delete value[key];
      for (const [key, v] of Object.entries(collected)) {
        // 空欄の「目安」は、元に無ければ足さない（無用な差分を作らない）
        if (v === null && !Object.hasOwn(baseCopy, key)) continue;
        value[key] = v;
      }
      value.category = category;
      value.id = baseCopy.id;
      value.createdAt = baseCopy.createdAt;
      if (photo.mode === 'remove') {
        value.photo = '';
      } else if (photo.mode === 'new') {
        if (!photo.name) photo.name = generatePhotoName();
        value.photo = photo.name;
      }
      return normalizeItem(value);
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

    function repairTypeProblem(newCategory) {
      return ctx.ledger.repairLogs
        .filter((log) => log.itemId === baseCopy.id)
        .some((log) => !validateRepairLog(log, newCategory).ok);
    }

    async function commit(value) {
      if (saving) return;
      saving = true;
      try {
        confirmBox.hidden = true;
        confirmBox.replaceChildren();
        setStatus(['保存中']);
        const photoBlob = photo.mode === 'new' ? photo.blob : null;
        const photoName = photo.mode === 'new' ? photo.name : null;
        try {
          // 前回の保存の失敗で端末内に残した変更は、今の内容で置き換える（二重に残さない）
          if (attempt !== null) await ctx.store.removePending(attempt);
          attempt = null;
          attempt = await ctx.saver.record({
            op: 'edit', recordType: 'item', recordId: baseCopy.id, base: baseCopy, value, photoBlob, photoName,
          });
        } catch (err) {
          console.error('端末内への保持に失敗', err?.name ?? '');
          setStatus(['保存できません。端末内に変更を保持できませんでした。入力した内容は残しています。'], 'error');
          return;
        }
        const result = await runSave();
        if (sc.disposed) return;
        if (result?.ok) {
          attempt = null;
          await adoptSnapshot();
          renderDetail({ notice: '保存済み。変更を保存しました' });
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

    function askCategoryConfirm(value) {
      const fromLabel = CATEGORY_LABELS[baseCopy.category] ?? '';
      const toLabel = CATEGORY_LABELS[category] ?? '';
      const lost = specificFields(baseCopy.category)
        .filter((f) => !Object.hasOwn(CATEGORY_FIELDS[category] ?? {}, f.key))
        .map((f) => f.label);
      confirmBox.replaceChildren(
        el('p', { text: `カテゴリを「${fromLabel}」から「${toLabel}」に変えます。`, className: 'confirm-title' }),
        el('p', { text: `「${fromLabel}」の固有項目（${lost.join('・')}）の内容が消えます。` }),
        el('div', { className: 'detail-actions' }, [
          button('変更する', () => commit(value), { className: 'btn-danger', attrs: { id: 'confirm-category' } }),
          button('やめる', () => {
            confirmBox.hidden = true;
            confirmBox.replaceChildren();
            categorySelect.value = baseCopy.category;
            category = baseCopy.category;
            renderSpecific();
          }, { className: 'btn-secondary', attrs: { id: 'cancel-category' } }),
        ]),
      );
      confirmBox.hidden = false;
    }

    async function onSave() {
      if (saving) return;
      status.replaceChildren();
      clearAllErrors();
      confirmBox.hidden = true;
      confirmBox.replaceChildren();
      const { item: collected, errors } = collectFromControls(controls, category);
      const value = buildValue(collected);
      const all = [...errors];
      for (const e of validateItem(value).errors) all.push(e);
      if (photo.error) {
        photoMessage.hidden = false;
      }
      if (all.length > 0 || photo.error) {
        if (all.length > 0) showErrors(all);
        return;
      }
      if (category !== baseCopy.category) {
        if (repairTypeProblem(category)) {
          setStatus(['このアイテムの修理記録に、新しいカテゴリに無い修理の種別があるため、カテゴリを変えられません。'], 'error');
          return;
        }
        askCategoryConfirm(value);
        return;
      }
      await commit(value);
    }

    async function onCancel() {
      if (attempt !== null) {
        try {
          await ctx.store.removePending(attempt);
          attempt = null;
          await ctx.saver.save();
        } catch (err) {
          console.warn('端末内の変更の取り消しに失敗', err?.name ?? '');
        }
      }
      renderDetail();
    }

    const categorySelect = el('select', { attrs: { id: 'f-category', name: 'category' } });
    for (const value of CATEGORIES) categorySelect.append(el('option', { text: CATEGORY_LABELS[value], attrs: { value } }));
    categorySelect.value = category;
    categorySelect.addEventListener('change', () => {
      category = categorySelect.value;
      renderSpecific();
      clearAllErrors();
      confirmBox.hidden = true;
      confirmBox.replaceChildren();
    });

    commonBox.replaceChildren(...COMMON_FIELDS.map((f) => makeField(f)));
    renderSpecific();
    renderPhoto();

    const form = el('form', { className: 'item-form', attrs: { novalidate: 'novalidate' } }, [
      el('div', { className: 'form-field' }, [
        el('label', { text: 'カテゴリ', attrs: { for: 'f-category' }, className: 'field-label' }),
        categorySelect,
      ]),
      commonBox, specificBox, photoBox, summary, confirmBox,
      el('div', { className: 'detail-actions' }, [
        button('保存', onSave, { className: 'btn-primary btn-save', attrs: { id: 'edit-save' } }),
        button('キャンセル', onCancel, { className: 'btn-secondary', attrs: { id: 'edit-cancel' } }),
      ]),
    ]);
    form.addEventListener('submit', (ev) => ev.preventDefault());

    root.append(el('h1', { text: 'アイテムの編集' }), status, form);
    content.replaceChildren(root);
  }

  renderDetail();
}
