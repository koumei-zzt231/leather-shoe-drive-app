// 台帳の画面の骨組み。保存の状態・ナビゲーション・サインアウト・本文の置き場所。
// 後のタスクが registerView で一覧・登録などの画面を差し込む。
import { el, button } from './dom.js';
import { createBanner } from './banner.js';
import { createSaveStatus } from './save-status.js';

const views = new Map();

export function registerView(name, renderFn) {
  if (typeof name !== 'string' || name === '') throw new TypeError('name は空でない文字列にしてください');
  if (typeof renderFn !== 'function') throw new TypeError('renderFn は関数にしてください');
  views.set(name, renderFn);
}

export function hasView(name) {
  return views.has(name);
}

const NAV = [
  { name: 'list', label: '一覧' },
  { name: 'register', label: '登録' },
  { name: 'import', label: '取り込み' },
];

export function renderShell(root, {
  onNavigate, onSignOut, getContext, onResave = async () => {}, onReauth = async () => {},
}) {
  const saveStatus = createSaveStatus({ onResave, onReauth });
  const signOut = button('サインアウト', () => onSignOut(), { className: 'btn-secondary' });
  const header = el('header', { className: 'shell-header' }, [saveStatus.node, signOut]);
  const nav = el('nav', { className: 'shell-nav', attrs: { 'aria-label': '画面の切り替え' } });
  const banner = createBanner();
  const content = el('div', { className: 'shell-content' });
  const navButtons = new Map();
  let currentView = null;

  function showView(name) {
    currentView = name;
    for (const [key, node] of navButtons) {
      if (key === name) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    const render = views.get(name);
    if (!render) {
      content.replaceChildren(el('p', { text: 'この画面は準備中です。' }));
      return;
    }
    try {
      render(content, getContext ? getContext() : {});
    } catch (err) {
      console.error('画面の描画に失敗', name, err?.name);
      content.replaceChildren(el('p', { text: '画面を表示できませんでした。ページを開き直してください。' }));
    }
  }

  for (const { name, label } of NAV) {
    const node = button(label, () => {
      showView(name);
      if (onNavigate) onNavigate(name);
    }, { className: 'btn-nav' });
    navButtons.set(name, node);
    nav.append(node);
  }

  root.replaceChildren(header, nav, banner.node, content);

  return {
    showView,

    setSaveState(s) {
      saveStatus.update(s);
    },

    // 保存で台帳が変わったあと、一覧の画面だけを描き直す。登録の入力中の画面は描き直さない
    refreshList({ force = false } = {}) {
      if (currentView !== 'list') return;
      if (force || content.querySelector('.list-screen')) showView('list');
    },

    // actions: [{ label, onClick, className }]
    showBanner: (opts) => banner.show(opts),
    clearBanner: () => banner.clear(),
  };
}
