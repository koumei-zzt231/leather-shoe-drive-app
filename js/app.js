// 画面の組み立て。依存（auth・drive・store・saver・now）は引数で受け取り、テストで偽物を渡せるようにする。
// ログにトークン・台帳の内容を出さない。出すのは操作名・例外名・分類だけ。
import { emptyLedger } from './ledger.js';
import { el } from './ui/dom.js';
import { renderSignin, renderAuthRequired } from './ui/signin.js';
import {
  renderLoading, renderLedgerSelect, renderLedgerMissing, renderProblem, renderPendingCarryOver,
} from './ui/ledger-select.js';
import { showConflicts } from './ui/conflict.js';
import { renderShell, registerView, hasView } from './ui/shell.js';
import { registerItemForm } from './ui/item-form.js';
import { registerListView } from './ui/list.js';
import { registerImportView } from './ui/import.js';
import { registerLogSections } from './ui/logs.js';

const AUTH_MESSAGES = {
  popup_failed_to_open: 'サインインの画面を開けませんでした。ブラウザのポップアップのブロックを解除して、もう一度「サインイン」を押してください。',
  popup_closed: 'サインインの画面が閉じられました。サインインするには、もう一度「サインイン」を押してください。',
  access_denied: 'Google ドライブへのアクセスが許可されませんでした。サインインするには、アクセスを許可してください。',
  busy: 'サインインの処理中です。画面の案内に従ってください。',
};
const AUTH_DEFAULT_MESSAGE = 'サインインできませんでした。通信を確かめて、もう一度お試しください。';

// Drive の失敗の分類（drive.js の kind）と、保存の失敗の理由（save.js の reason）の両方を受ける
const FAILURE_TEXTS = {
  network: '通信に失敗しました。電波の良い場所で、もう一度お試しください。',
  server: 'Google のサーバーが一時的に応答していません。しばらくしてから、もう一度お試しください。',
  rate: 'アクセスが集中しています。少し待ってから、もう一度お試しください。',
  quota: 'Google ドライブの容量が足りません。容量を空けてから、もう一度お試しください。',
  forbidden: 'この台帳にアクセスできません。アクセスの許可が取り消された可能性があります。サインアウトして、もう一度サインインしてください。',
  notFound: '台帳が見つかりません。',
  ledger_unreadable: '台帳のファイルが壊れているか、このアプリが読めない形式です。新しい変更の保存は行いません。Google ドライブの台帳のファイルを確かめてください。',
  unknown: '問題が起きました。もう一度お試しください。',
};

function failureText(key) {
  return FAILURE_TEXTS[key] ?? FAILURE_TEXTS.unknown;
}

function placeholderRegister(content) {
  content.replaceChildren(el('p', { text: '登録の画面は準備中です。' }));
}

export function createApp({ root, auth, drive, store, saver, now, timing = null }) {
  if (!root || !auth || !drive || !store || !saver) throw new TypeError('root・auth・drive・store・saver が必要');
  if (typeof now !== 'function') throw new TypeError('now は関数でなければならない');

  registerItemForm();
  registerListView();
  registerImportView();
  registerLogSections();
  // 後のタスクが先に差し込んでいたら上書きしない
  if (!hasView('register')) registerView('register', placeholderRegister);

  let shell = null;
  // 画面に読み込んだ台帳。サインアウトで破棄する（FR-006）
  let ledger = null;

  function showSignin(message = null) {
    shell = null;
    ledger = null;
    renderSignin(root, { onSignIn: handleSignIn, message });
  }

  function showProblem(key, onRetry = resolveLedger) {
    renderProblem(root, { title: failureText(key), onRetry, onSignOut: handleSignOut });
  }

  function showAuthRequired(message = null) {
    shell = null;
    renderAuthRequired(root, { onSignIn: () => reauth(), message });
  }

  function authMessage(err) {
    return AUTH_MESSAGES[err?.reason] ?? AUTH_DEFAULT_MESSAGE;
  }

  function handleFailure(err, where) {
    console.error('処理に失敗', where, err?.name ?? '', err?.kind ?? '', err?.status ?? '');
    if (err?.kind === 'auth') {
      showAuthRequired();
      return;
    }
    showProblem(err?.kind ?? 'unknown');
  }

  async function handleSignIn() {
    try {
      await auth.signIn();
    } catch (err) {
      console.warn('サインインに失敗', err?.reason ?? '');
      showSignin(authMessage(err));
      return;
    }
    timing?.signedIn();
    await resolveLedger();
  }

  async function countPending() {
    return (await store.listPending()).length;
  }

  // 認証が切れたあとのサインインしなおし。入力内容・pending は消さず、続きの保存まで行う
  async function reauth() {
    try {
      await auth.signIn();
    } catch (err) {
      console.warn('サインインのしなおしに失敗', err?.reason ?? '');
      if (shell) {
        showAuthBanner(authMessage(err));
      } else {
        showAuthRequired(authMessage(err));
      }
      return;
    }
    if (shell) {
      shell.clearBanner();
      await saveRemaining();
    } else {
      timing?.signedIn();
      await resolveLedger({ resumeSave: true });
    }
  }

  async function saveRemaining() {
    try {
      if ((await countPending()) > 0) await resave();
    } catch (err) {
      handleFailure(err, 'save');
    }
  }

  // 保存の結果を画面に反映する。競合は競合の画面を開く。成功したら、保存後の台帳を画面に反映する
  async function afterSave(result) {
    if (result?.status === 'conflict') {
      openConflicts(result.conflicts);
      return;
    }
    if (result?.ok) await adoptSnapshot();
    shell?.refreshList();
  }

  async function adoptSnapshot() {
    try {
      const snap = await store.getSnapshot();
      if (snap?.ledger) ledger = snap.ledger;
    } catch (err) {
      console.warn('保存後の台帳の更新に失敗', err?.name ?? '');
    }
  }

  // 利用者の操作で行う再保存（FR-031）。失敗の原因は保存の状態に出る
  async function resave() {
    let result;
    try {
      result = await saver.save();
    } catch (err) {
      console.error('再保存の呼び出しに失敗', err?.name ?? '');
      shell?.showBanner({ text: '保存できませんでした。もう一度お試しください。' });
      return;
    }
    await afterSave(result);
  }

  let conflictView = null;

  function openConflicts(conflicts) {
    if (!shell || !Array.isArray(conflicts) || conflicts.length === 0) return;
    conflictView?.close();
    conflictView = showConflicts(root, {
      conflicts,
      onDecide: async (resolutions) => {
        const result = await saver.resolveAndSave(resolutions);
        if (result?.ok) {
          await adoptSnapshot();
          shell?.refreshList({ force: true });
        }
        return result;
      },
      onLater: () => { conflictView = null; },
    });
  }

  // サインインが必要な表示は、保存の状態の「サインインしなおす」から行う。ここは失敗の知らせだけ
  function showAuthBanner(extra = null) {
    if (!shell) return;
    shell.showBanner({ text: extra ? `サインインが必要です。${extra}` : 'サインインが必要です' });
  }

  async function resolveLedger({ resumeSave = false } = {}) {
    renderLoading(root);
    try {
      const location = await store.getLocation();
      if (location) {
        await loadAndEnter(location, { recorded: true, resumeSave });
        return;
      }
      const found = await drive.findLedgers();
      if (found.length === 0) {
        await createLedger({ resumeSave });
      } else if (found.length === 1) {
        await openFound(found[0], { resumeSave });
      } else {
        renderLedgerSelect(root, { ledgers: found, onSelect: (file) => openFound(file, { resumeSave }) });
      }
    } catch (err) {
      handleFailure(err, 'resolve');
    }
  }

  // 台帳が見つかったとき、同じフォルダの photos を探して、この端末の記録にする（FR-004）
  async function openFound(file, { resumeSave }) {
    renderLoading(root);
    try {
      const parentId = file?.parents?.[0];
      const photos = typeof parentId === 'string' ? await drive.findPhotosFolder(parentId) : null;
      if (!photos) {
        renderProblem(root, {
          title: 'photos フォルダが見つかりません',
          text: '台帳と同じフォルダにある photos フォルダが見つかりませんでした。Google ドライブで、レザーグッズ台帳のフォルダを確かめてください。',
          onRetry: () => resolveLedger({ resumeSave }),
          onSignOut: handleSignOut,
        });
        return;
      }
      const location = { folderId: parentId, ledgerId: file.id, photosId: photos.id };
      await store.setLocation(location);
      await loadAndEnter(location, { recorded: false, resumeSave });
    } catch (err) {
      handleFailure(err, 'open');
    }
  }

  // 台帳が無いと確かめたときだけ呼ぶ。空の台帳・フォルダ・photos を作る（FR-003）
  async function createLedger({ resumeSave = false } = {}) {
    renderLoading(root, '台帳を作っています…');
    try {
      const set = await drive.createLedgerSet(JSON.stringify(emptyLedger(now())));
      const location = { folderId: set.folderId, ledgerId: set.ledgerId, photosId: set.photosId };
      await store.setLocation(location);
      await loadAndEnter(location, { recorded: false, resumeSave });
    } catch (err) {
      handleFailure(err, 'create');
    }
  }

  // 古い台帳の未保存の変更が端末に残っているときは、新しい台帳に引き継ぐかを確かめる
  async function confirmCreate() {
    let count = 0;
    try {
      count = await countPending();
    } catch (err) {
      console.error('未保存の件数を確かめられない', err?.name ?? '');
    }
    if (count === 0) {
      await createLedger();
      return;
    }
    renderPendingCarryOver(root, {
      count,
      onKeep: () => createLedger(),
      onDiscard: async () => {
        try {
          await store.clearPending();
        } catch (err) {
          console.error('端末内の消去に失敗', err?.name ?? '');
          renderProblem(root, { title: '端末内の変更を消せませんでした', onRetry: () => confirmCreate(), onSignOut: handleSignOut });
          return;
        }
        await createLedger();
      },
    });
  }

  async function loadAndEnter(location, { recorded, resumeSave }) {
    const result = await saver.loadLedger(location);
    if (result.ok) {
      timing?.ledgerLoaded(result.ledger);
      await enterShell(result.ledger, resumeSave);
      return;
    }
    if (result.reason === 'auth') {
      showAuthRequired();
      return;
    }
    if (result.reason === 'notFound' && recorded) {
      // 記録はあるのに Drive に無い（ごみ箱の中も「無い」）。削除されたとみなし、自動では作らない（FR-005）。
      // ただし、同じ Drive に生きている台帳があれば、それを開く（PC で作り直した場合）。
      // 探す前に記録を消すと、探すのに失敗した後の再試行で自動作成に進むため、探せた後に消す
      const found = await drive.findLedgers();
      await store.clearLocation();
      if (found.length === 1) {
        await openFound(found[0], { resumeSave });
      } else if (found.length > 1) {
        renderLedgerSelect(root, { ledgers: found, onSelect: (file) => openFound(file, { resumeSave }) });
      } else {
        renderLedgerMissing(root, { onCreate: () => confirmCreate() });
      }
      return;
    }
    const key = result.reason === 'ledger_unreadable' ? 'ledger_unreadable' : result.reason;
    renderProblem(root, {
      title: result.reason === 'ledger_unreadable' ? '台帳を読み込めません' : failureText(key),
      text: result.reason === 'ledger_unreadable' ? failureText(key) : null,
      onRetry: () => resolveLedger({ resumeSave }),
      onSignOut: handleSignOut,
    });
  }

  async function enterShell(loaded, resumeSave) {
    ledger = loaded;
    shell = renderShell(root, {
      onSignOut: () => handleSignOut(),
      onResave: () => resave(),
      onReauth: () => reauth(),
      getContext: () => ({
        ledger,
        saver,
        store,
        drive,
        now,
        timing,
        handleConflicts: (conflicts) => api.handleConflicts(conflicts),
        // 保存後の台帳を画面に反映する（一覧の件数・次の登録の ID の重複の確認に使う）
        setLedger: (next) => { ledger = next; },
        showView: (name) => shell?.showView(name),
      }),
    });
    shell.setSaveState(await initialSaveState());
    shell.showView('list');
    if (resumeSave) await saveRemaining();
  }

  // 開き直したとき、端末に残っている未保存を件数つきで示す。直前の保存が競合で止まっていたときは、その原因も示す
  async function initialSaveState() {
    const state = saver.getState();
    if (state.state !== 'unsaved' || state.reason) return state;
    try {
      const pending = await store.listPending();
      if (pending.some((c) => c.lastError === 'conflict')) return { ...state, reason: 'conflict' };
    } catch (err) {
      console.warn('未保存の原因を確かめられない', err?.name ?? '');
    }
    return state;
  }

  // banner を渡すと、失敗の画面の知らせの欄に警告を出す。渡さなければ台帳の画面の欄に出す
  async function handleSignOut(banner = null) {
    const ui = banner
      ? { show: (o) => banner.show(o), clear: () => banner.clear() }
      : shell ? { show: (o) => shell.showBanner(o), clear: () => shell.clearBanner() } : null;
    let count;
    try {
      count = await countPending();
    } catch (err) {
      console.error('未保存の件数を確かめられない', err?.name ?? '');
      ui?.show({ text: '端末内の状態を確かめられませんでした。もう一度お試しください。' });
      return;
    }
    if (count === 0) {
      finishSignOut();
      return;
    }
    ui?.show({
      text: `未保存の変更が${count}件あります。端末から消してサインアウトすると、この変更は失われます。`,
      actions: [
        {
          label: '端末から消して、サインアウトする',
          className: 'btn-danger',
          onClick: async () => {
            try {
              await store.clearAll();
            } catch (err) {
              console.error('端末内の消去に失敗', err?.name ?? '');
              ui?.show({ text: '端末内の変更を消せませんでした。サインアウトしていません。' });
              return;
            }
            finishSignOut();
          },
        },
        { label: 'やめる', className: 'btn-secondary', onClick: () => ui?.clear() },
      ],
    });
  }

  function finishSignOut() {
    // サインアウト時にロケーションを消去する。次のサインインで台帳を再探索させる（削除済みフォルダへの
    // アップロードを防ぐ。store.clearAll は未保存の変更を消すため、ここでは clearLocation だけ呼ぶ）
    store.clearLocation().catch((err) => console.warn('ロケーションの消去に失敗', err?.name ?? ''));
    auth.signOut();
    showSignin();
  }

  const api = {
    start() {
      showSignin();
    },

    // saver の onState から呼ぶ
    handleSaveState(state) {
      timing?.onSaveState(state);
      if (!shell) return;
      shell.setSaveState(state);
    },

    // 保存が競合で止まったとき、詳細・記録の画面と再保存から呼ぶ（FR-032）
    handleConflicts(conflicts) {
      openConflicts(conflicts);
    },
  };
  return api;
}
