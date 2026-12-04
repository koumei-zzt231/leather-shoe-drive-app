// 開発用の計測表示（SC-002・SC-006 の実機の測定の手段。FR-052）。URL に ?debug=1 があるときだけ使う。
// 出すのは時間と件数と大きさの数字だけ。トークン・メールアドレス・台帳の内容・アイテム名は扱わない。値はどこにも保存しない。
import { el } from './dom.js';

const RECENT_SAVES = 3;

export function createTiming({ now = () => performance.now() } = {}) {
  if (typeof now !== 'function') throw new TypeError('now は関数にしてください');
  let saveStart = null;
  let signedInAt = null;
  const state = {
    saves: [],
    ledgerMs: null,
    ledgerBytes: null,
    items: null,
    usageLogs: null,
    listMs: null,
  };
  const listeners = new Set();

  function changed() {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        console.warn('計測の表示の更新に失敗');
      }
    }
  }

  return {
    // saver の状態の通知から呼ぶ。saving から saved までを測る。二重の saving は最初の時刻を保つ。
    // saving の後に unsaved になったときは、成功した保存ではないため捨てる
    onSaveState(s) {
      const name = s?.state;
      if (name === 'saving') {
        if (saveStart === null) saveStart = now();
      } else if (name === 'saved') {
        if (saveStart === null) return;
        state.saves.push(now() - saveStart);
        if (state.saves.length > RECENT_SAVES) state.saves.shift();
        saveStart = null;
        changed();
      } else if (name === 'unsaved') {
        saveStart = null;
      }
    },

    // サインイン成功（トークン取得）の時刻。台帳・一覧の計測をやり直す
    signedIn() {
      signedInAt = now();
      state.ledgerMs = null;
      state.ledgerBytes = null;
      state.items = null;
      state.usageLogs = null;
      state.listMs = null;
      changed();
    },

    // loadLedger の完了。時刻を先に取り、大きさの計算は後にする
    ledgerLoaded(ledger) {
      const at = now();
      if (signedInAt === null || state.ledgerMs !== null) return;
      state.ledgerMs = at - signedInAt;
      state.items = Array.isArray(ledger?.items) ? ledger.items.length : 0;
      state.usageLogs = Array.isArray(ledger?.usageLogs) ? ledger.usageLogs.length : 0;
      try {
        state.ledgerBytes = new TextEncoder().encode(JSON.stringify(ledger)).length;
      } catch {
        state.ledgerBytes = null;
      }
      changed();
    },

    // 一覧の最初のカードの描画（requestAnimationFrame の後）。最初の 1 回だけ記録する
    firstListPainted() {
      const at = now();
      if (signedInAt === null || state.listMs !== null) return;
      state.listMs = at - signedInAt;
      changed();
    },

    getState() {
      const saves = [...state.saves];
      return {
        saves,
        saveMax: saves.length > 0 ? Math.max(...saves) : null,
        ledgerMs: state.ledgerMs,
        ledgerBytes: state.ledgerBytes,
        items: state.items,
        usageLogs: state.usageLogs,
        listMs: state.listMs,
      };
    },

    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('fn は関数にしてください');
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const seconds = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? (ms / 1000).toFixed(2) : null);

export function formatTiming(s) {
  const saves = s.saves.map(seconds);
  const lines = [];
  lines.push(saves.length === 0
    ? '保存: —'
    : `保存: ${saves[saves.length - 1]} 秒（直近 ${saves.length} 回: ${saves.join(' / ')}、最大 ${seconds(s.saveMax)} 秒）`);
  lines.push(s.ledgerMs === null ? '台帳の読み込み: —' : `台帳の読み込み: ${seconds(s.ledgerMs)} 秒`);
  lines.push(s.ledgerBytes === null ? '台帳のサイズ: —' : `台帳のサイズ: ${(s.ledgerBytes / 1024).toFixed(1)} KB`);
  lines.push(s.items === null ? 'アイテム — 件・使用記録 — 件' : `アイテム ${s.items} 件・使用記録 ${s.usageLogs} 件`);
  lines.push(s.listMs === null ? '一覧の最初の画面: —' : `一覧の最初の画面: ${seconds(s.listMs)} 秒`);
  return lines;
}

export function renderDebugPanel(root, timing) {
  if (!root || typeof root.append !== 'function') throw new TypeError('root が必要');
  if (!timing || typeof timing.getState !== 'function') throw new TypeError('timing が必要');
  const panel = el('section', { className: 'debug-panel', attrs: { id: 'debug-timing', 'aria-label': '開発用の計測' } });
  const update = () => {
    panel.replaceChildren(
      el('h2', { text: '計測（開発用）', className: 'debug-title' }),
      ...formatTiming(timing.getState()).map((line) => el('p', { text: line, className: 'debug-line' })),
    );
  };
  timing.subscribe(update);
  update();
  root.append(panel);
  return panel;
}
