// 保存の状態の表示（FR-030・FR-061）。色だけでなく、記号と文字でも示す。
// 未保存があるときは、利用者の操作で行う「再保存」を出す（FR-031。自動では保存しない）。
import { el, button } from './dom.js';

// saver の reason（save.js）ごとの原因の文言
export const REASON_TEXTS = {
  auth: 'サインインが必要です',
  network: '通信できません',
  quota: 'Drive の容量が足りません',
  forbidden: 'このファイルに書き込めません',
  rate: 'しばらくしてからやり直してください',
  notFound: '台帳が見つかりません',
  conflict: '他の端末の変更と重なっています。選んでください',
  ledger_unreadable: '台帳を読み込めません。Drive の台帳が壊れているか、新しい形式の可能性があります',
  write_unverified: '台帳の更新を確認できませんでした',
  ledger_corrupt: '台帳が壊れた可能性があります。Drive のバージョン履歴から戻してください',
  unknown: '保存できません（原因を判別できません）',
};

export function describeSaveState(s) {
  if (s?.state === 'saving') return { state: 'saving', text: '… 保存中' };
  if (s?.state === 'unsaved') {
    const label = s.reason ? (REASON_TEXTS[s.reason] ?? REASON_TEXTS.unknown) : null;
    const count = Number.isInteger(s.pendingCount) ? s.pendingCount : 0;
    return { state: 'unsaved', text: `! 未保存 ${count} 件${label ? `（${label}）` : ''}` };
  }
  return { state: 'saved', text: '✓ 保存済み' };
}

export function createSaveStatus({ onResave, onReauth }) {
  const status = el('span', { className: 'save-status', attrs: { id: 'save-status', role: 'status' } });
  const actions = el('div', { className: 'save-actions' });
  actions.hidden = true;
  const node = el('div', { className: 'save-box' }, [status, actions]);

  return {
    node,
    update(s) {
      const { state, text } = describeSaveState(s);
      status.dataset.state = state;
      status.textContent = text;
      const buttons = [];
      const count = Number.isInteger(s?.pendingCount) ? s.pendingCount : 0;
      if (state === 'unsaved') {
        if (s.reason === 'auth') {
          buttons.push(button('サインインしなおす', () => onReauth(), { className: 'btn-primary' }));
        }
        if (count > 0) {
          buttons.push(button('再保存', () => onResave(), { className: 'btn-primary', attrs: { id: 'resave' } }));
        }
      }
      actions.replaceChildren(...buttons);
      actions.hidden = buttons.length === 0;
    },
  };
}
