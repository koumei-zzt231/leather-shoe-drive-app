// 取り込みの画面（US6・FR-044）。確認画面の段階では何も保存しない。
// ファイル由来の値（ID・理由・ブランド等）は textContent でだけ画面に出す。ログにトークン・台帳の内容を出さない。
import { el, button } from './dom.js';
import { registerView } from './shell.js';
import {
  parseExport, planImport, applyPhotos, createPhotoConverter,
} from '../importer.js';
import { resizeToJpeg, dataUrlToBlob } from '../photo.js';

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const LIST_LIMIT = 50;
const TYPE_LABELS = {
  item: 'アイテム',
  usageLog: '使用記録',
  maintLog: 'メンテナンス記録',
  repairLog: '修理記録',
};
const TYPES = ['item', 'usageLog', 'maintLog', 'repairLog'];

function describe(entry) {
  const id = entry.id === '' ? '（IDなし）' : entry.id;
  return `${TYPE_LABELS[entry.recordType] ?? entry.recordType}　${id}　${entry.reason}`;
}

// 件数が多いときは先頭の LIST_LIMIT 件だけ出して、残りを「ほか n 件」にまとめる
function listOf(entries, format) {
  const ul = el('ul', { className: 'import-list' });
  for (const entry of entries.slice(0, LIST_LIMIT)) ul.append(el('li', { text: format(entry) }));
  if (entries.length > LIST_LIMIT) {
    ul.append(el('li', { text: `ほか ${entries.length - LIST_LIMIT} 件`, className: 'import-more' }));
  }
  return ul;
}

function countsTable(counts) {
  const head = el('tr', {}, ['種類', '読んだ件数', '取り込む件数', '除外する件数', '上書きする件数']
    .map((t) => el('th', { text: t, attrs: { scope: 'col' } })));
  const rows = [...TYPES, 'total'].map((type) => {
    const c = counts[type];
    const label = type === 'total' ? '合計' : TYPE_LABELS[type];
    return el('tr', { attrs: { 'data-type': type } }, [
      el('th', { text: label, attrs: { scope: 'row' } }),
      el('td', { text: c.read, attrs: { 'data-col': 'read' } }),
      el('td', { text: c.import, attrs: { 'data-col': 'import' } }),
      el('td', { text: c.excluded, attrs: { 'data-col': 'excluded' } }),
      el('td', { text: c.overwrite, attrs: { 'data-col': 'overwrite' } }),
    ]);
  });
  const table = el('table', { className: 'import-table' }, [el('thead', {}, [head]), el('tbody', {}, rows)]);
  return el('div', { className: 'import-table-wrap' }, [table]);
}

function renderImport(content, context) {
  const saver = context?.saver;
  const store = context?.store;
  const now = context?.now;
  if (!saver || !store || typeof now !== 'function') {
    content.replaceChildren(el('p', { text: '取り込みの画面を表示できませんでした。ページを開き直してください。' }));
    return;
  }

  const root = el('section', { className: 'screen import-screen' });
  content.replaceChildren(root);
  let running = false;

  function setControlsDisabled(disabled) {
    for (const node of root.querySelectorAll('button, input')) node.disabled = disabled;
  }

  function show(...nodes) {
    root.replaceChildren(...nodes);
  }

  function showPicker(message = null) {
    const input = el('input', {
      className: 'import-file',
      attrs: { id: 'import-file', type: 'file', accept: '.json,application/json', 'aria-label': 'leather_shoe の書き出し JSON を選ぶ' },
    });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) onFile(file);
    });
    const messageBox = el('div', { attrs: { id: 'import-message', role: 'status', 'aria-live': 'polite' } });
    if (message) messageBox.append(el('p', { text: message, className: 'notice notice-error' }));
    show(
      el('h1', { text: '取り込み' }),
      el('p', { text: 'leather_shoe で書き出した JSON ファイルから、記録を取り込みます。' }),
      el('label', { className: 'field-label', attrs: { for: 'import-file' }, text: 'leather_shoe の書き出し JSON を選ぶ' }),
      input,
      messageBox,
    );
  }

  async function onFile(file) {
    if (file.size > MAX_FILE_BYTES) {
      showPicker('ファイルが大きすぎます（50 MB まで）');
      return;
    }
    let text;
    try {
      text = await file.text();
    } catch (err) {
      console.warn('取り込みファイルを読めない', err?.name ?? '');
      showPicker('ファイルを読み込めませんでした。別のファイルを選んでください。');
      return;
    }
    if (text.trim() === '') {
      showPicker('ファイルが空です');
      return;
    }
    const parsed = parseExport(text);
    if (!parsed.ok) {
      showPicker(parsed.reason);
      return;
    }
    let ledger = context.ledger;
    try {
      const snap = await store.getSnapshot();
      if (snap?.ledger) ledger = snap.ledger;
    } catch (err) {
      console.warn('台帳の基準を読めない', err?.name ?? '');
    }
    let plan;
    try {
      plan = planImport({ data: parsed.data, ledger, nowIso: now() });
    } catch (err) {
      console.error('取り込みの計画に失敗', err?.name ?? '');
      showPicker('このファイルは取り込めません。別のファイルを選んでください。');
      return;
    }
    showConfirm(plan);
  }

  function showConfirm(plan) {
    const { counts } = plan;
    const nodes = [el('h1', { text: '取り込みの確認' }), countsTable(counts)];
    nodes.push(el('p', { text: '「取り込む」を押すまで、台帳は変わりません。', className: 'import-note' }));

    if (plan.excluded.length > 0) {
      nodes.push(
        el('h2', { text: `除外する記録（${plan.excluded.length} 件）` }),
        el('div', { className: 'import-excluded' }, [listOf(plan.excluded, describe)]),
      );
    }
    if (plan.warnings.length > 0) {
      nodes.push(
        el('h2', { text: `警告（${plan.warnings.length} 件）` }),
        el('div', { className: 'import-warnings' }, [listOf(plan.warnings, describe)]),
      );
    }

    let approve = null;
    if (plan.overwrites.length > 0) {
      approve = el('input', { attrs: { id: 'import-overwrite-ok', type: 'checkbox' } });
      nodes.push(
        el('h2', { text: `上書きされる記録（${plan.overwrites.length} 件）` }),
        el('p', {
          text: `同じ ID のレコードが ${plan.overwrites.length} 件あります。取り込むと上書きされます。上書き前の内容には戻せません`,
          className: 'notice notice-error import-overwrite-note',
        }),
        el('div', { className: 'import-overwrites' }, [listOf(plan.overwrites, (o) => `${TYPE_LABELS[o.recordType] ?? o.recordType}　${o.id}`)]),
        el('label', { className: 'import-approve' }, [approve, el('span', { text: '上書きを承認する' })]),
        el('p', { text: '承認しない場合は、上書きになる記録を除いて、新しい記録だけを取り込みます。', className: 'field-hint' }),
      );
    }

    const status = el('div', { attrs: { id: 'import-status', role: 'status', 'aria-live': 'polite' }, className: 'import-status' });
    const cancel = button('キャンセル', () => showPicker(), { className: 'btn-secondary' });
    cancel.id = 'import-cancel';
    const actions = el('div', { className: 'import-actions' });
    if (counts.total.import === 0) {
      nodes.push(el('p', { text: '取り込める記録がありません', className: 'notice notice-error import-empty' }));
    } else {
      const go = button('取り込む', async () => {
        await run(plan, approve?.checked === true, status);
      }, { className: 'btn-primary' });
      go.id = 'import-run';
      actions.append(go);
    }
    actions.append(cancel);
    nodes.push(actions, status);
    show(...nodes);
  }

  async function run(plan, approved, status) {
    if (running) return;
    const changes = plan.changes.filter((c) => approved || c.overwrite !== true);
    const skipped = plan.changes.length - changes.length;
    if (changes.length === 0) {
      status.replaceChildren(el('p', { text: '取り込む記録がありません。上書きを承認していないため、上書きになる記録は取り込みません。', className: 'notice notice-error' }));
      return;
    }
    running = true;
    setControlsDisabled(true);
    try {
      await execute(plan, changes, skipped, status);
    } finally {
      running = false;
      // 結果の画面に切り替わっていなければ（失敗の通知だけのとき）、操作を戻す
      if (root.contains(status)) setControlsDisabled(false);
    }
  }

  function say(status, text, kind = 'info') {
    status.replaceChildren(el('p', { text, className: `notice notice-${kind}` }));
  }

  async function execute(plan, changes, skipped, status) {
    const photoTotal = changes.filter((c) => typeof c.photoDataUrl === 'string').length;
    let photoDone = 0;
    const base = createPhotoConverter({ resizeToJpeg, dataUrlToBlob });
    const convert = async (dataUrl) => {
      photoDone += 1;
      say(status, `写真を変換中 ${photoDone}/${photoTotal}`);
      return base(dataUrl);
    };
    let applied;
    try {
      applied = await applyPhotos({ ...plan, changes }, convert);
    } catch (err) {
      console.error('写真の変換に失敗', err?.name ?? '');
      say(status, '取り込みの準備に失敗しました。もう一度お試しください。', 'error');
      return;
    }

    say(status, '保存しています…');
    try {
      for (const change of applied.changes) {
        const { photoDataUrl, overwrite, ...rest } = change;
        await saver.record(rest);
      }
    } catch (err) {
      console.error('端末内への保持に失敗', err?.name ?? '');
      say(status, '保存できません。端末内に変更を保持できませんでした。', 'error');
      return;
    }

    let result;
    try {
      result = await saver.save(photoTotal > 0
        ? { onProgress: (done, total) => say(status, `写真を保存中 ${done}/${total}`) }
        : undefined);
    } catch (err) {
      console.error('保存の呼び出しに失敗', err?.name ?? '');
      result = { ok: false, reason: 'unknown' };
    }

    if (result?.ok) {
      try {
        const snap = await store.getSnapshot();
        if (snap?.ledger) context.setLedger?.(snap.ledger);
      } catch (err) {
        console.warn('保存後の台帳の更新に失敗', err?.name ?? '');
      }
      showResult(plan, applied, changes, skipped);
      return;
    }
    if (result?.status === 'conflict') {
      say(status, '他の端末の変更と食い違いました。競合の画面で、どちらを残すか選んでください。変更は端末に保持しています。', 'error');
      try {
        context.handleConflicts?.(result.conflicts);
      } catch (err) {
        console.warn('競合の画面を開けませんでした', err?.name ?? '');
      }
      return;
    }
    let pending = changes.length;
    try {
      pending = (await store.listPending()).length;
    } catch (err) {
      console.warn('未保存の件数を確かめられない', err?.name ?? '');
    }
    say(
      status,
      `未保存 ${pending} 件。取り込みの内容は端末に保持しています。原因は画面上部の保存の状態で確かめて、もう一度保存してください。`,
      'error',
    );
  }

  function showResult(plan, applied, changes, skipped) {
    const byType = Object.fromEntries(TYPES.map((t) => [t, 0]));
    for (const c of changes) byType[c.recordType] += 1;
    const importedTotal = changes.length;
    const summary = el('ul', { className: 'import-list import-result-counts' });
    summary.append(el('li', { text: `取り込んだ記録: ${importedTotal} 件`, attrs: { 'data-key': 'imported' } }));
    for (const t of TYPES) summary.append(el('li', { text: `${TYPE_LABELS[t]}: ${byType[t]} 件` }));
    summary.append(el('li', { text: `除外した記録: ${plan.counts.total.excluded} 件`, attrs: { 'data-key': 'excluded' } }));
    if (skipped > 0) {
      summary.append(el('li', { text: `上書きを承認しなかったため、取り込まなかった記録: ${skipped} 件`, attrs: { 'data-key': 'skipped' } }));
    }
    const nodes = [
      el('h1', { text: '取り込みが終わりました' }),
      el('p', { text: '保存済み', className: 'notice notice-info' }),
      summary,
    ];
    if (plan.excluded.length > 0) {
      nodes.push(
        el('h2', { text: '取り込めなかった記録' }),
        el('div', { className: 'import-excluded' }, [listOf(plan.excluded, describe)]),
      );
    }
    if (applied.warnings.length > 0) {
      nodes.push(
        el('h2', { text: '警告' }),
        el('div', { className: 'import-warnings' }, [listOf(applied.warnings, describe)]),
      );
    }
    const toList = button('一覧へ', () => context.showView?.('list'), { className: 'btn-primary' });
    toList.id = 'import-to-list';
    const again = button('続けて取り込む', () => showPicker(), { className: 'btn-secondary' });
    nodes.push(el('div', { className: 'import-actions' }, [toList, again]));
    show(...nodes);
  }

  showPicker();
}

export function registerImportView() {
  registerView('import', renderImport);
}
