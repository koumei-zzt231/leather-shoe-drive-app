// 起動の入口。Google のスクリプトの読み込みを待ち、依存を組み立てて画面を始める。
import { CLIENT_ID } from './config.js';
import { createAuth } from './auth.js';
import { createDriveClient } from './drive.js';
import { openStore } from './store.js';
import { createSaver } from './save.js';
import { generateUniqueId } from './ids.js';
import { createApp } from './app.js';
import { createTiming, renderDebugPanel } from './ui/debug-timing.js';

const GIS_WAIT_MS = 10000;
const GIS_POLL_MS = 50;

// index.html の gsi/client は async で読み込まれるため、使えるようになるまで待つ
function waitForGis() {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const gis = globalThis.google?.accounts?.oauth2;
      if (gis) {
        clearInterval(timer);
        resolve(gis);
      } else if (Date.now() - startedAt > GIS_WAIT_MS) {
        clearInterval(timer);
        resolve(null);
      }
    }, GIS_POLL_MS);
  });
}

async function start() {
  const root = document.getElementById('app');
  if (!root) return;
  root.textContent = '読み込み中…';
  const gis = await waitForGis();
  if (!gis) {
    root.textContent = 'Google のサインイン部品を読み込めませんでした。通信を確かめて、ページを開き直してください。';
    return;
  }
  let store;
  try {
    store = await openStore();
  } catch (err) {
    console.error('端末内の保存領域を開けない', err?.name ?? '');
    root.textContent = 'この端末では、データを保存できません。ブラウザの設定（プライベートモード等）を確かめてください。';
    return;
  }
  const auth = createAuth({ clientId: CLIENT_ID, gis });
  const drive = createDriveClient({ getToken: () => auth.getToken() });
  const now = () => new Date().toISOString();
  let app = null;
  const saver = createSaver({
    drive,
    store,
    now,
    newId: (used) => generateUniqueId(used),
    onState: (state) => app?.handleSaveState(state),
  });
  // 計測の欄は ?debug=1 のときだけ作る（付いていなければ DOM にも出さない）
  const timing = new URLSearchParams(globalThis.location.search).get('debug') === '1' ? createTiming() : null;
  if (timing) renderDebugPanel(document.body, timing);
  app = createApp({ root, auth, drive, store, saver, now, timing });
  app.start();
}

start();
