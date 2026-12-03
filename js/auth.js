// 認可（Google Identity Services のトークンモデル）。
// アクセストークンはこのモジュールの変数（メモリ）にだけ持つ。端末内の保存先・ログ・URL には書かない。
// OAuth のスコープの文字列を持つのは、コード全体でこのファイルだけ（CODING_RULES.md）。

export const REQUESTED_SCOPES = Object.freeze(['https://www.googleapis.com/auth/drive.file']);

const ERROR_CALLBACK_TYPES = ['popup_failed_to_open', 'popup_closed', 'unknown'];
const REASON_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

export class AuthError extends Error {
  constructor(reason) {
    super(`auth error reason=${reason}`);
    this.name = 'AuthError';
    this.kind = 'auth';
    this.reason = reason;
  }
}

export function createAuth({ clientId, gis, now = () => Date.now() }) {
  if (typeof clientId !== 'string' || clientId === '') throw new TypeError('clientId is required');
  if (!gis || typeof gis.initTokenClient !== 'function') throw new TypeError('gis.initTokenClient is required');

  let token = null;
  let expiresAt = 0;
  let tokenClient = null;
  let pending = null;

  function discard() {
    token = null;
    expiresAt = 0;
  }

  function settle(fn) {
    const current = pending;
    pending = null;
    if (current) fn(current);
  }

  function onResponse(response) {
    if (response?.error) {
      const reason = REASON_PATTERN.test(String(response.error)) ? String(response.error) : 'unknown';
      settle((p) => p.reject(new AuthError(reason)));
      return;
    }
    const expiresIn = Number(response?.expires_in);
    if (typeof response?.access_token !== 'string' || response.access_token === '') {
      settle((p) => p.reject(new AuthError('noToken')));
      return;
    }
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
      settle((p) => p.reject(new AuthError('badResponse')));
      return;
    }
    token = response.access_token;
    expiresAt = now() + expiresIn * 1000;
    settle((p) => p.resolve());
  }

  function onError(error) {
    const type = ERROR_CALLBACK_TYPES.includes(error?.type) ? error.type : 'unknown';
    settle((p) => p.reject(new AuthError(type)));
  }

  function ensureClient() {
    if (tokenClient) return tokenClient;
    tokenClient = gis.initTokenClient({
      client_id: clientId,
      scope: REQUESTED_SCOPES.join(' '),
      // 既定の true だと、過去に許可した別のスコープが応答に含まれ得る（research.md R-13）。
      // このアプリが要求するスコープだけを扱うため、false にする
      include_granted_scopes: false,
      callback: onResponse,
      error_callback: onError,
    });
    return tokenClient;
  }

  return {
    signIn() {
      if (pending) return Promise.reject(new AuthError('busy'));
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        try {
          ensureClient().requestAccessToken();
        } catch {
          settle((p) => p.reject(new AuthError('unknown')));
        }
      });
    },

    getToken() {
      if (token === null) throw new AuthError('notSignedIn');
      if (now() >= expiresAt) {
        discard();
        throw new AuthError('expired');
      }
      return token;
    },

    signOut() {
      discard();
    },

    isSignedIn() {
      return token !== null && now() < expiresAt;
    },
  };
}
