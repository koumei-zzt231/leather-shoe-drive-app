// 画面の上部に出す知らせ（警告・確認）。台帳の画面と、失敗の画面の両方で使う
import { el, button } from './dom.js';

export function createBanner() {
  const node = el('div', { className: 'banner', attrs: { role: 'alert' } });
  node.hidden = true;
  return {
    node,
    // actions: [{ label, onClick, className }]
    show({ text, actions = [] }) {
      const row = el('div', { className: 'banner-actions' });
      for (const action of actions) row.append(button(action.label, action.onClick, { className: action.className ?? '' }));
      node.replaceChildren(el('p', { text, className: 'banner-text' }), row);
      node.hidden = false;
    },
    clear() {
      node.replaceChildren();
      node.hidden = true;
    },
  };
}
