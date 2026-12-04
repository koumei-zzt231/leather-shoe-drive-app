// Drive API v3 の呼び出し（contracts/drive-operations.md 3章の O-1〜O-8）。
// Drive への通信はこのファイルに集める（CODING_RULES.md）。通信先は https://www.googleapis.com/ だけ。
// トークン・台帳の内容は、エラーのメッセージにもログにも出さない。

const API_ORIGIN = 'https://www.googleapis.com';
const APP_NAME = 'leather-shoe-drive';
const LEDGER_FOLDER_NAME = 'レザーグッズ台帳';
const PHOTOS_FOLDER_NAME = 'photos';
const LEDGER_FILE_NAME = 'ledger.json';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// Drive の ID は英数字と - _ だけ。URL の経路に埋め込むため、それ以外は通さない
const ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
// 応答本文から読んだ reason は、メッセージ・ログに載るため、記号を含まない短い語だけを通す
const REASON_PATTERN = /^[A-Za-z0-9_]{1,64}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export class DriveError extends Error {
  constructor(kind, { status = null, reason = null } = {}) {
    // メッセージには分類・状態・reason だけを入れる（トークン・台帳の内容・応答本文は入れない）
    super(`Drive error kind=${kind} status=${status} reason=${reason}`);
    this.name = 'DriveError';
    this.kind = kind;
    this.status = status;
    this.reason = reason;
  }
}

// 分類の根拠: research.md R-14（https://developers.google.com/workspace/drive/api/guides/handle-errors 2026-12-03 確認）
function classify(status, reason) {
  if (status === 401) return 'auth';
  if (status === 404) return 'notFound';
  if (status === 429) return 'rate';
  if ([500, 502, 503, 504].includes(status)) return 'server';
  if (status === 403) {
    if (reason === 'storageQuotaExceeded') return 'quota';
    if (reason === 'userRateLimitExceeded' || reason === 'rateLimitExceeded') return 'rate';
    if (reason === 'insufficientFilePermissions' || reason === 'appNotAuthorizedToFile') return 'forbidden';
  }
  return 'unknown';
}

// 本文の形は公式に未記載（R-14）。読めないときは null にして、状態だけで分類する
function readReason(text) {
  try {
    const reason = JSON.parse(text)?.error?.errors?.[0]?.reason;
    return typeof reason === 'string' && REASON_PATTERN.test(reason) ? reason : null;
  } catch {
    return null;
  }
}

function invalidArgument() {
  return new DriveError('unknown', { reason: 'invalidArgument' });
}

function checkId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw invalidArgument();
  return id;
}

function checkName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255 || CONTROL_CHARS.test(name)) {
    throw invalidArgument();
  }
  return name;
}

// Drive の q の文字列リテラル。バックスラッシュと単一引用符をエスケープする（R-8）
function quote(value) {
  return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function query(params) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
}

function multipart(meta, content, mime) {
  const boundary = 'lsd' + crypto.randomUUID().replace(/-/g, '');
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    content,
    `\r\n--${boundary}--`,
  ]);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

export function createDriveClient({ getToken, fetchImpl = fetch, timeoutMs = 30000, photoTimeoutMs = 60000 }) {
  if (typeof getToken !== 'function') throw new TypeError('getToken must be a function');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');

  async function obtainToken() {
    let token;
    try {
      token = await getToken();
    } catch {
      // 例外の中身は載せず、認証が必要という分類だけにする
      throw new DriveError('auth', { reason: 'noToken' });
    }
    if (typeof token !== 'string' || token === '') throw new DriveError('auth', { reason: 'noToken' });
    return token;
  }

  // as: 'json' | 'text' | 'blob'。本文の読み取りまでタイムアウトの範囲に含める
  async function send(path, { method = 'GET', headers = {}, body, timeout = timeoutMs, as = 'json' } = {}) {
    const url = API_ORIGIN + path;
    const token = await obtainToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...headers },
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        // 本文が読めなくても、状態だけで分類できる
        const text = await res.text().catch(() => '');
        const reason = readReason(text);
        throw new DriveError(classify(res.status, reason), { status: res.status, reason });
      }
      if (as === 'blob') return await res.blob();
      const text = await res.text();
      if (as === 'text') return text;
      try {
        return JSON.parse(text);
      } catch {
        throw new DriveError('unknown', { status: res.status, reason: 'badResponse' });
      }
    } catch (err) {
      if (err instanceof DriveError) throw err;
      if (controller.signal.aborted) throw new DriveError('network', { reason: 'timeout' });
      if (err instanceof TypeError) throw new DriveError('network');
      throw new DriveError('unknown');
    } finally {
      clearTimeout(timer);
    }
  }

  function jsonInit(method, data, extra = {}) {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), ...extra };
  }

  async function listFiles(q, fields, orderBy) {
    const params = { q, fields };
    if (orderBy) params.orderBy = orderBy;
    const data = await send(`/drive/v3/files?${query(params)}`);
    if (!Array.isArray(data?.files)) throw new DriveError('unknown', { reason: 'badResponse' });
    return data.files;
  }

  function checkResultId(data) {
    if (typeof data?.id !== 'string' || !ID_PATTERN.test(data.id)) {
      throw new DriveError('unknown', { reason: 'badResponse' });
    }
    return data.id;
  }

  return {
    // O-1
    async findLedgers() {
      const q = `appProperties has { key='kind' and value='ledger' } and appProperties has { key='app' and value='${APP_NAME}' } and trashed = false`;
      const files = await listFiles(q, 'files(id,name,modifiedTime,parents)');
      return files.map(({ id, name, modifiedTime, parents }) => ({ id, name, modifiedTime, parents }));
    },

    async findPhotosFolder(parentId) {
      checkId(parentId);
      const q = `appProperties has { key='kind' and value='photos' } and ${quote(parentId)} in parents and trashed = false`;
      const files = await listFiles(q, 'files(id)');
      return files.length > 0 ? { id: files[0].id } : null;
    },

    // O-2。途中で失敗したときは、作成済みのフォルダが Drive に残る（呼び出し側が再実行する前に O-1 で探す）
    async createLedgerSet(emptyLedgerJson) {
      if (typeof emptyLedgerJson !== 'string' || emptyLedgerJson === '') throw invalidArgument();
      const folder = await send(
        `/drive/v3/files?${query({ fields: 'id' })}`,
        jsonInit('POST', { name: LEDGER_FOLDER_NAME, mimeType: FOLDER_MIME }),
      );
      const folderId = checkResultId(folder);
      const photos = await send(
        `/drive/v3/files?${query({ fields: 'id' })}`,
        jsonInit('POST', {
          name: PHOTOS_FOLDER_NAME,
          mimeType: FOLDER_MIME,
          parents: [folderId],
          appProperties: { app: APP_NAME, kind: 'photos' },
        }),
      );
      const photosId = checkResultId(photos);
      const mp = multipart(
        {
          name: LEDGER_FILE_NAME,
          mimeType: 'application/json',
          parents: [folderId],
          appProperties: { app: APP_NAME, kind: 'ledger' },
        },
        emptyLedgerJson,
        'application/json',
      );
      const ledger = await send(`/upload/drive/v3/files?${query({ uploadType: 'multipart', fields: 'id' })}`, {
        method: 'POST',
        headers: { 'Content-Type': mp.contentType },
        body: mp.body,
      });
      return { folderId, photosId, ledgerId: checkResultId(ledger) };
    },

    // O-3。version は Drive では 64 ビット整数（JSON では文字列で返る）。比較しやすいよう文字列にそろえる
    async getVersion(ledgerId) {
      checkId(ledgerId);
      const data = await send(
        `/drive/v3/files/${ledgerId}?${query({ fields: 'version,headRevisionId,modifiedTime,trashed' })}`,
      );
      // ごみ箱の中の台帳は、files.get で読めても「無い」ものとして扱う（読み書きの対象にしない）
      if (data?.trashed === true) throw new DriveError('notFound', { status: 404, reason: 'trashed' });
      if (data?.version === undefined || data.version === null) {
        throw new DriveError('unknown', { reason: 'badResponse' });
      }
      return {
        version: String(data.version),
        headRevisionId: data.headRevisionId ?? null,
        modifiedTime: data.modifiedTime ?? null,
      };
    },

    // O-4
    async readLedger(ledgerId) {
      checkId(ledgerId);
      const text = await send(`/drive/v3/files/${ledgerId}?${query({ alt: 'media' })}`, { as: 'text' });
      try {
        return { text, json: JSON.parse(text) };
      } catch {
        return { text, json: null };
      }
    },

    // O-5
    async updateLedger(ledgerId, jsonString) {
      checkId(ledgerId);
      if (typeof jsonString !== 'string' || jsonString === '') throw invalidArgument();
      const data = await send(
        `/upload/drive/v3/files/${ledgerId}?${query({ uploadType: 'media', fields: 'version' })}`,
        { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: jsonString },
      );
      if (data?.version === undefined || data.version === null) {
        throw new DriveError('unknown', { reason: 'badResponse' });
      }
      return { version: String(data.version) };
    },

    // O-6
    async createPhoto(photosId, name, blob) {
      checkId(photosId);
      checkName(name);
      if (!(blob instanceof Blob)) throw invalidArgument();
      const mp = multipart({ name, parents: [photosId] }, blob, blob.type || 'image/jpeg');
      const data = await send(`/upload/drive/v3/files?${query({ uploadType: 'multipart', fields: 'id' })}`, {
        method: 'POST',
        headers: { 'Content-Type': mp.contentType },
        body: mp.body,
        timeout: photoTimeoutMs,
      });
      return { id: checkResultId(data) };
    },

    // O-7。createdTime の昇順。契約の規則（最も古いものを使う）で先頭を選ぶのは呼び出し側
    async findPhotoByName(photosId, name) {
      checkId(photosId);
      checkName(name);
      const q = `name = ${quote(name)} and ${quote(photosId)} in parents and trashed = false`;
      const files = await listFiles(q, 'files(id,createdTime)', 'createdTime');
      return files.map(({ id, createdTime }) => ({ id, createdTime }));
    },

    async readPhoto(fileId) {
      checkId(fileId);
      return send(`/drive/v3/files/${fileId}?${query({ alt: 'media' })}`, { as: 'blob' });
    },

    // O-8。完全に削除する files.delete は使わない（FR-016・R-8）
    async trashFile(fileId) {
      checkId(fileId);
      const data = await send(
        `/drive/v3/files/${fileId}?${query({ fields: 'id' })}`,
        jsonInit('PATCH', { trashed: true }),
      );
      return { id: checkResultId(data) };
    },
  };
}
