// スパイク用の最小スクリプト（使い捨て。配信しない。CODING_RULES.md の対象外）
// 目的: tasks.md T004〜T008 の実測（サインイン・台帳の作成/探索/更新・版・中断・ごみ箱・IndexedDB・写真の向き）
// 画面にトークンは表示しない。クライアントシークレットは使わない。
import { CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const APP_PROPS = { app: 'leather-shoe-drive', kind: 'ledger' };
const state = { token: null, tokenAt: 0, folderId: null, ledgerId: null, photosId: null };
const out = document.getElementById('out');

function log(msg) {
  const line = new Date().toISOString().slice(11, 23) + ' ' + msg;
  out.textContent = line + '\n' + out.textContent;
}

// ---- 認可（Google Identity Services のトークンモデル）----
let tokenClient = null;
function ensureClient() {
  if (tokenClient) return;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPE,
    callback: (resp) => {
      if (resp.error) { log('認可エラー: ' + resp.error); return; }
      state.token = resp.access_token;
      state.tokenAt = Date.now();
      log('トークン取得 expires_in=' + resp.expires_in + ' scope=' + resp.scope);
    },
    error_callback: (err) => log('error_callback: ' + err.type),
  });
}
function signIn() { ensureClient(); tokenClient.requestAccessToken(); }

// ---- Drive API ----
async function api(path, opts = {}, timeoutMs = 30000) {
  if (!state.token) throw new Error('サインインしてください');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch('https://www.googleapis.com' + path, {
      ...opts,
      headers: { Authorization: 'Bearer ' + state.token, ...(opts.headers || {}) },
      signal: ctl.signal,
    });
    return res;
  } finally { clearTimeout(timer); }
}
async function apiJson(path, opts, timeoutMs) {
  const res = await api(path, opts, timeoutMs);
  const text = await res.text();
  if (!res.ok) { log('HTTP ' + res.status + ' ' + path + ' ' + text.slice(0, 300)); throw new Error('HTTP ' + res.status); }
  return text ? JSON.parse(text) : {};
}
function multipart(meta, blobOrText, mime) {
  const b = 'spikeboundary' + Math.random().toString(36).slice(2);
  const body = new Blob([
    '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n',
    '--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n', blobOrText, '\r\n--' + b + '--',
  ]);
  return { body, type: 'multipart/related; boundary=' + b };
}

const emptyLedger = () => ({ schemaVersion: 1, exportedAt: new Date().toISOString(), items: [], usageLogs: [], maintLogs: [], repairLogs: [] });

async function createAll() {
  const folder = await apiJson('/drive/v3/files', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'レザーグッズ台帳', mimeType: 'application/vnd.google-apps.folder' }) });
  const photos = await apiJson('/drive/v3/files', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'photos', mimeType: 'application/vnd.google-apps.folder', parents: [folder.id], appProperties: { app: 'leather-shoe-drive', kind: 'photos' } }) });
  const mp = multipart({ name: 'ledger.json', parents: [folder.id], appProperties: APP_PROPS }, JSON.stringify(emptyLedger()), 'application/json');
  const ledger = await apiJson('/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body });
  Object.assign(state, { folderId: folder.id, photosId: photos.id, ledgerId: ledger.id });
  log('作成 folder=' + folder.id + ' photos=' + photos.id + ' ledger=' + ledger.id);
}

async function findLedger() {
  const q = "appProperties has { key='kind' and value='ledger' } and appProperties has { key='app' and value='leather-shoe-drive' } and trashed = false";
  const r = await apiJson('/drive/v3/files?q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(id,name,modifiedTime,parents)'));
  log('探索結果 ' + r.files.length + '件: ' + JSON.stringify(r.files));
  if (r.files.length) { state.ledgerId = r.files[0].id; state.folderId = r.files[0].parents[0]; }
  const pq = "appProperties has { key='kind' and value='photos' } and trashed = false";
  const p = await apiJson('/drive/v3/files?q=' + encodeURIComponent(pq) + '&fields=files(id,name)');
  if (p.files.length) { state.photosId = p.files[0].id; log('photos フォルダ ' + state.photosId); }
}

async function showVersion() {
  const f = await apiJson('/drive/v3/files/' + state.ledgerId + '?fields=' + encodeURIComponent('version,headRevisionId,modifiedTime,md5Checksum,size'));
  log('版 ' + JSON.stringify(f));
}

async function readLedger() {
  const res = await api('/drive/v3/files/' + state.ledgerId + '?alt=media');
  const text = await res.text();
  try {
    const d = JSON.parse(text);
    log('台帳 読込 OK bytes=' + text.length + ' usageLogs=' + d.usageLogs.length + ' exportedAt=' + d.exportedAt);
    return d;
  } catch (e) { log('台帳 JSON 不正 bytes=' + text.length + ' 先頭=' + text.slice(0, 80)); throw e; }
}

async function updateLedger(mode) {
  const d = await readLedger();
  d.exportedAt = new Date().toISOString();
  if (mode === 'grow') d.usageLogs.push({ id: 'u' + Date.now(), itemId: 'x', date: '2026-12-03', weather: '晴' });
  if (mode === 'shrink') d.usageLogs.pop();
  if (mode === 'big') for (let i = 0; i < 30000; i++) d.usageLogs.push({ id: 'b' + i, itemId: 'x', date: '2026-12-03', weather: '晴' });
  if (mode === 'reset') { d.usageLogs = []; }
  log('更新開始 mode=' + mode + ' usageLogs=' + d.usageLogs.length);
  const f = await apiJson('/upload/drive/v3/files/' + state.ledgerId + '?uploadType=media&fields=version', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }, 120000);
  log('更新完了 version=' + f.version);
}

async function makeJpeg(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#c96'; g.fillRect(0, 0, w, h);
  return await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.72));
}
async function uploadPhoto(name) {
  const blob = await makeJpeg(640, 480);
  const mp = multipart({ name, parents: [state.photosId] }, blob, 'image/jpeg');
  const f = await apiJson('/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body }, 60000);
  log('写真作成 ' + name + ' id=' + f.id);
}
async function listPhotos(name) {
  const q = "name = '" + name + "' and '" + state.photosId + "' in parents and trashed = false";
  const r = await apiJson('/drive/v3/files?orderBy=createdTime&q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(id,createdTime)'));
  log('写真 ' + name + ' ' + r.files.length + '件（古い順）: ' + JSON.stringify(r.files));
  return r.files;
}
async function trashPhoto(name) {
  const files = await listPhotos(name);
  if (!files.length) return;
  const f = await apiJson('/drive/v3/files/' + files[0].id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  log('ごみ箱へ移動 ' + JSON.stringify(f));
}

// ---- 端末内の保持（IndexedDB）と写真の向き ----
function idb() {
  return new Promise((ok, ng) => {
    const r = indexedDB.open('spike', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
  });
}
async function idbPut() {
  const db = await idb();
  const blob = new Blob([new Uint8Array(1500000)], { type: 'application/octet-stream' });
  await new Promise((ok, ng) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(blob, 'blob'); t.oncomplete = ok; t.onerror = () => ng(t.error); });
  const persisted = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : 'n/a';
  log('IndexedDB に 1,500,000 バイト保存 persist()=' + persisted);
}
async function idbGet() {
  const db = await idb();
  const v = await new Promise((ok, ng) => { const r = db.transaction('kv').objectStore('kv').get('blob'); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  log('IndexedDB 読出 ' + (v ? 'size=' + v.size : 'なし'));
}
async function orient(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  log('向き補正後 ' + c.width + 'x' + c.height + '（元 ' + bmp.width + 'x' + bmp.height + '）');
  document.getElementById('preview').replaceChildren(c);
}

const run = (fn) => async () => { try { await fn(); } catch (e) { log('失敗: ' + e.message); } };
const bind = (id, fn) => { document.getElementById(id).addEventListener('click', run(fn)); };
bind('signin', async () => signIn());
bind('create', createAll);
bind('find', findLedger);
bind('version', showVersion);
bind('read', async () => { await readLedger(); });
bind('grow', () => updateLedger('grow'));
bind('shrink', () => updateLedger('shrink'));
bind('big', () => updateLedger('big'));
bind('reset', () => updateLedger('reset'));
bind('photo', () => uploadPhoto('spike-a.jpg'));
bind('photo2', async () => { await uploadPhoto('spike-dup.jpg'); await uploadPhoto('spike-dup.jpg'); await listPhotos('spike-dup.jpg'); });
bind('trash', () => trashPhoto('spike-a.jpg'));
bind('idbput', idbPut);
bind('idbget', idbGet);
document.getElementById('file').addEventListener('change', (e) => run(() => orient(e.target.files[0]))());
log('読み込み完了');
