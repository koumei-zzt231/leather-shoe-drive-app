// 台帳の探索・選択・作り直しの画面
import { el, button, formatDateTime } from './dom.js';
import { createBanner } from './banner.js';

export function renderLoading(root, text = '読み込み中…') {
  root.replaceChildren(el('section', { className: 'screen' }, [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text, attrs: { role: 'status' } }),
  ]));
}

// 台帳が2つ以上あるとき、自動で選ばず、名前と更新日時を示して選ばせる（FR-004）
export function renderLedgerSelect(root, { ledgers, onSelect }) {
  const list = el('ul', { className: 'ledger-list' });
  for (const ledger of ledgers) {
    const choose = button('', () => onSelect(ledger), { className: 'btn-choice' });
    choose.replaceChildren(
      el('span', { text: ledger.name ?? '（名前なし）', className: 'ledger-name' }),
      el('span', { text: `更新: ${formatDateTime(ledger.modifiedTime)}`, className: 'ledger-date' }),
    );
    list.append(el('li', {}, [choose]));
  }
  root.replaceChildren(el('section', { className: 'screen' }, [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: '台帳が複数見つかりました。使う台帳を選んでください。' }),
    list,
  ]));
}

// 台帳が無いとき。空の台帳を自動では作らず、利用者の操作で作る（FR-005）
export function renderLedgerMissing(root, { onCreate }) {
  root.replaceChildren(el('section', { className: 'screen' }, [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: '台帳が見つかりません', className: 'notice notice-error', attrs: { role: 'alert' } }),
    el('p', { text: 'Google ドライブから台帳が削除された可能性があります。新しい台帳を作る場合は、下のボタンを押してください。' }),
    button('新しく作る', onCreate, { className: 'btn-primary' }),
  ]));
}

// 古い台帳の未保存の変更が端末に残っているとき、新しい台帳に引き継ぐかを確かめる（US1 の宿題）
export function renderPendingCarryOver(root, { count, onKeep, onDiscard }) {
  root.replaceChildren(el('section', { className: 'screen' }, [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: `未保存の変更が${count}件あります。新しい台帳に引き継ぎますか`, className: 'notice notice-error', attrs: { role: 'alert' } }),
    el('p', { text: '引き継ぐと、新しい台帳へ保存しようとします。古い台帳にあった項目を変える変更は、保存のときに競合になることがあります。端末から消すと、この変更は失われます。' }),
    el('div', { className: 'detail-actions' }, [
      button('引き継ぐ', onKeep, { className: 'btn-primary' }),
      button('端末から消す', onDiscard, { className: 'btn-danger' }),
    ]),
  ]));
}

// onSignOut(banner) を渡すと「サインアウト」を出す。未保存の警告は、渡した知らせの欄（banner）に出す
export function renderProblem(root, {
  title, text, onRetry = null, retryLabel = 'もう一度試す', onSignOut = null,
}) {
  const children = [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: title, className: 'notice notice-error', attrs: { role: 'alert' } }),
  ];
  if (text) children.push(el('p', { text }));
  const actions = [];
  if (onRetry) actions.push(button(retryLabel, onRetry, { className: 'btn-primary' }));
  if (onSignOut) {
    const banner = createBanner();
    children.push(banner.node);
    actions.push(button('サインアウト', () => onSignOut(banner), { className: 'btn-secondary' }));
  }
  if (actions.length > 0) children.push(el('div', { className: 'detail-actions' }, actions));
  root.replaceChildren(el('section', { className: 'screen' }, children));
}
