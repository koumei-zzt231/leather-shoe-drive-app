// サインインの画面と、サインインが必要になったときの画面
import { el, button } from './dom.js';

export function renderSignin(root, { onSignIn, message = null }) {
  const children = [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: 'Google ドライブの台帳に、靴・革小物などを登録します。' }),
  ];
  if (message) children.push(el('p', { text: message, className: 'notice notice-error', attrs: { role: 'alert' } }));
  children.push(button('サインイン', onSignIn, { className: 'btn-primary' }));
  root.replaceChildren(el('section', { className: 'screen' }, children));
}

export function renderAuthRequired(root, { onSignIn, message = null }) {
  const children = [
    el('h1', { text: 'レザーグッズ台帳' }),
    el('p', { text: 'サインインが必要です', className: 'notice notice-error', attrs: { role: 'alert' } }),
    el('p', { text: 'Google のアクセスの有効期限が切れたか、取り消されました。入力した内容と未保存の変更は、端末に残っています。' }),
  ];
  if (message) children.push(el('p', { text: message, className: 'notice notice-error', attrs: { role: 'alert' } }));
  children.push(button('サインインしなおす', onSignIn, { className: 'btn-primary' }));
  root.replaceChildren(el('section', { className: 'screen' }, children));
}
