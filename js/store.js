// 端末内の保持（IndexedDB）。data-model.md 4章のストア meta / pending / snapshot を扱う。
// アクセストークンはここに保存しない（FR-052）。

const DB_NAME = 'leather-shoe-drive';
const DB_VERSION = 1;
const OPS = ['add', 'edit', 'delete'];
const RECORD_TYPES = ['item', 'usageLog', 'maintLog', 'repairLog'];

export class StoreError extends Error {
  constructor(kind, message, cause) {
    super(message);
    this.name = 'StoreError';
    this.kind = kind;
    this.cause = cause;
  }
}

// 容量不足は利用者に別の案内を出すため、他の失敗と区別する。
// 古い実装は name でなく code 22 だけを持つことがある。
function toStoreError(err) {
  if (err instanceof StoreError) return err;
  const isQuota = !!err && (err.name === 'QuotaExceededError' || err.code === 22);
  const kind = isQuota ? 'quota' : 'unknown';
  // ログには種類と例外名だけを出す（台帳の内容・トークンは出さない）
  console.error('端末内の保存に失敗', kind, err && err.name);
  return new StoreError(kind, isQuota ? '端末の保存容量が足りません' : '端末内の保存に失敗しました', err);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function requireString(v, name) {
  if (typeof v !== 'string' || v === '') throw new TypeError(name + ' は空でない文字列にしてください');
}

function normalizeChange(change) {
  if (!isPlainObject(change)) throw new TypeError('change はオブジェクトにしてください');
  if (!OPS.includes(change.op)) throw new TypeError('op が不正です');
  if (!RECORD_TYPES.includes(change.recordType)) throw new TypeError('recordType が不正です');
  requireString(change.recordId, 'recordId');
  const photoBlob = change.photoBlob ?? null;
  if (photoBlob !== null && !(photoBlob instanceof Blob)) throw new TypeError('photoBlob は Blob か null にしてください');
  const photoName = change.photoName ?? null;
  if (photoName !== null && typeof photoName !== 'string') throw new TypeError('photoName は文字列か null にしてください');
  const lastError = change.lastError ?? null;
  if (lastError !== null && typeof lastError !== 'string') throw new TypeError('lastError は文字列か null にしてください');
  // seq は呼び出し元の値を使わず、自動採番に任せる
  return {
    op: change.op,
    recordType: change.recordType,
    recordId: change.recordId,
    base: change.base ?? null,
    value: change.value ?? null,
    photoBlob,
    photoName,
    createdAt: change.createdAt ?? new Date().toISOString(),
    lastError,
  };
}

// fn(tx, ctx) が返した IDBRequest の結果を、トランザクションの完了後に返す。
// ctx.fail(err) でトランザクションを中止し、その理由で失敗させる。
function run(db, storeNames, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    let result;
    let failure = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error('トランザクションが中止されました'));
    const ctx = {
      fail(err) {
        failure = err;
        try { tx.abort(); } catch (abortErr) { reject(abortErr); }
      },
      setResult(v) { result = v; },
    };
    const req = fn(tx, ctx);
    if (req) req.onsuccess = () => { result = req.result; };
  }).catch((err) => { throw toStoreError(err); });
}

function makeStore(db) {
  db.onversionchange = () => db.close();
  return {
    getLocation: () => run(db, 'meta', 'readonly', (tx) => tx.objectStore('meta').get('location'))
      .then((v) => v ?? null),

    setLocation(loc) {
      if (!isPlainObject(loc)) throw new TypeError('location はオブジェクトにしてください');
      requireString(loc.folderId, 'folderId');
      requireString(loc.ledgerId, 'ledgerId');
      requireString(loc.photosId, 'photosId');
      const value = { folderId: loc.folderId, ledgerId: loc.ledgerId, photosId: loc.photosId };
      return run(db, 'meta', 'readwrite', (tx) => tx.objectStore('meta').put(value, 'location'))
        .then(() => undefined);
    },

    clearLocation: () => run(db, 'meta', 'readwrite', (tx) => tx.objectStore('meta').delete('location'))
      .then(() => undefined),

    addPending(change) {
      const record = normalizeChange(change);
      return run(db, 'pending', 'readwrite', (tx) => tx.objectStore('pending').add(record));
    },

    listPending: () => run(db, 'pending', 'readonly', (tx) => tx.objectStore('pending').getAll()),

    removePending(seq) {
      if (!Number.isInteger(seq)) throw new TypeError('seq は整数にしてください');
      return run(db, 'pending', 'readwrite', (tx) => tx.objectStore('pending').delete(seq))
        .then(() => undefined);
    },

    // errorText には失敗の分類を表す短い文言だけを渡す。アクセストークン・台帳の内容は入れない（FR-052）
    updatePendingError(seq, errorText) {
      if (!Number.isInteger(seq)) throw new TypeError('seq は整数にしてください');
      if (errorText !== null && typeof errorText !== 'string') throw new TypeError('errorText は文字列か null にしてください');
      return run(db, 'pending', 'readwrite', (tx, ctx) => {
        const os = tx.objectStore('pending');
        const getReq = os.get(seq);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          if (!rec) {
            ctx.fail(new StoreError('unknown', '更新対象の変更が見つかりません'));
            return;
          }
          rec.lastError = errorText;
          os.put(rec);
        };
        return null;
      }).then(() => undefined);
    },

    clearPending: () => run(db, 'pending', 'readwrite', (tx) => tx.objectStore('pending').clear())
      .then(() => undefined),

    getSnapshot: () => run(db, 'snapshot', 'readonly', (tx) => tx.objectStore('snapshot').get('base'))
      .then((v) => v ?? null),

    setSnapshot(snap) {
      if (!isPlainObject(snap)) throw new TypeError('snapshot はオブジェクトにしてください');
      if (!isPlainObject(snap.ledger)) throw new TypeError('ledger はオブジェクトにしてください');
      if (snap.version === undefined || snap.version === null) throw new TypeError('version が必要です');
      const value = { ledger: snap.ledger, version: snap.version };
      // 保存の再試行で使う。orphans が無いときは項目を付けない
      if (snap.orphans !== undefined) {
        if (!Array.isArray(snap.orphans) || !snap.orphans.every((n) => typeof n === 'string')) {
          throw new TypeError('orphans は文字列の配列にしてください');
        }
        value.orphans = [...snap.orphans];
      }
      return run(db, 'snapshot', 'readwrite', (tx) => tx.objectStore('snapshot').put(value, 'base'))
        .then(() => undefined);
    },

    // サインアウトで端末から消すとき用。location は消さない
    clearAll: () => run(db, ['pending', 'snapshot'], 'readwrite', (tx) => {
      tx.objectStore('pending').clear();
      tx.objectStore('snapshot').clear();
      return null;
    }).then(() => undefined),

    close() { db.close(); },
  };
}

export function openStore(idbFactory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idbFactory) throw new Error('IndexedDB が使えません');
    const req = idbFactory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('meta');
      db.createObjectStore('pending', { keyPath: 'seq', autoIncrement: true });
      db.createObjectStore('snapshot');
    };
    req.onsuccess = () => resolve(makeStore(req.result));
    req.onerror = () => reject(req.error);
  }).catch((err) => { throw toStoreError(err); });
}
