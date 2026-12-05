// 保存の手順 S（contracts/drive-operations.md 4章）。drive.js・merge.js・store.js・validate.js・ledger.js を組み合わせる。
// ログ・例外のメッセージ・pending の lastError に、トークン・台帳の内容を入れない（操作名・分類・状態だけ）。
import { DriveError } from './drive.js';
import { mergeChanges } from './merge.js';
import { collectPhotoNames, findOrphanPhotos, sortLedger } from './ledger.js';
import {
  validateItem, validateUsageLog, validateMaintLog, validateRepairLog,
} from './validate.js';

const LIST_KEYS = ['items', 'usageLogs', 'maintLogs', 'repairLogs'];
const LOG_KEYS = ['usageLogs', 'maintLogs', 'repairLogs'];
const TYPE_TO_KEY = { item: 'items', usageLog: 'usageLogs', maintLog: 'maintLogs', repairLog: 'repairLogs' };
const MAX_VERSION_RECHECKS = 3;
// 写真のアップロードの同時数（Drive への同時リクエストは 4 まで）
const PHOTO_UPLOAD_CONCURRENCY = 4;
const CHOICES =['take-theirs', 'take-mine', 'recreate', 'discard', 'delete', 'keep'];
// 5xx は一時的な通信側の失敗として、通信失敗と同じ扱いにする（再保存で足りる。R-14）
const KIND_TO_REASON = {
  auth: 'auth', network: 'network', server: 'network', quota: 'quota',
  forbidden: 'forbidden', rate: 'rate', notFound: 'notFound',
};

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

// 台帳として読めるか（FR-034）。必須のキーと schemaVersion だけを見る
export function isReadableLedger(json) {
  return isObject(json) && json.schemaVersion === 1 && LIST_KEYS.every((k) => Array.isArray(json[k]));
}

function reasonOf(err) {
  if (err instanceof DriveError) return KIND_TO_REASON[err.kind] ?? 'unknown';
  return 'unknown';
}

function findById(list, id) {
  return list.find((r) => r.id === id) ?? null;
}

function validateLedger(ledger) {
  const errors = [];
  const add = (recordType, record, result) => {
    for (const e of result.errors) errors.push({ recordType, recordId: record?.id ?? null, field: e.field, message: e.message });
  };
  for (const r of ledger.items) add('item', r, validateItem(r));
  for (const r of ledger.usageLogs) add('usageLog', r, validateUsageLog(r));
  for (const r of ledger.maintLogs) add('maintLog', r, validateMaintLog(r));
  for (const r of ledger.repairLogs) {
    add('repairLog', r, validateRepairLog(r, findById(ledger.items, r.itemId)?.category));
  }
  return errors;
}

export function createSaver({ drive, store, now, newId, onState }) {
  if (!drive || !store) throw new TypeError('drive と store が必要');
  if (typeof now !== 'function') throw new TypeError('now は関数でなければならない');

  let location = null;
  // 台帳が壊れた可能性があるとき、loadLedger が読めるまで新しい保存を行わない（FR-034）
  let blocked = false;
  let queue = Promise.resolve();
  let state = { state: 'saved', pendingCount: 0 };

  function emit(next) {
    state = next;
    if (typeof onState !== 'function') return;
    try {
      onState({ ...next });
    } catch {
      console.warn('状態の通知に失敗');
    }
  }

  async function countPending() {
    try {
      return (await store.listPending()).length;
    } catch {
      return state.pendingCount;
    }
  }

  async function emitState(overrides = {}) {
    const pendingCount = await countPending();
    const base = pendingCount > 0 ? { state: 'unsaved' } : { state: 'saved' };
    emit({ ...base, ...overrides, pendingCount });
  }

  // 複数の呼び出しを直列にする。2 回目は 1 回目の完了を待つ（台帳を 2 重に更新しない）
  function enqueue(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function recordError(pending, reason) {
    for (const change of pending) {
      try {
        await store.updatePendingError(change.seq, reason);
      } catch {
        console.warn('失敗の原因の記録に失敗');
      }
    }
  }

  async function fail(step, err, pending, extra = {}) {
    const reason = extra.reason ?? reasonOf(err);
    if (err) console.error('保存に失敗', step, err.name, err.kind ?? '', err.status ?? '');
    else console.error('保存に失敗', step, reason);
    await recordError(pending, reason);
    const pendingCount = await countPending();
    emit({ state: 'unsaved', reason, pendingCount });
    return { ok: false, status: 'failed', reason, ...extra.result };
  }

  function resolveLocation(options) {
    return options?.location ?? location;
  }

  async function readRemote(loc) {
    const version = await drive.getVersion(loc.ledgerId);
    const read = await drive.readLedger(loc.ledgerId);
    return { version: version.version, read };
  }

  async function loadLedgerInternal(loc) {
    location = loc;
    let loaded;
    try {
      loaded = await readRemote(loc);
    } catch (err) {
      console.error('台帳の読み込みに失敗', err?.name, err?.kind ?? '', err?.status ?? '');
      return { ok: false, reason: reasonOf(err) };
    }
    if (!isReadableLedger(loaded.read.json)) {
      console.error('台帳が読めない');
      return { ok: false, reason: 'ledger_unreadable' };
    }
    const prev = await store.getSnapshot();
    const snapshot = { ledger: loaded.read.json, version: loaded.version };
    if (prev?.orphans?.length) snapshot.orphans = [...prev.orphans];
    await store.setSnapshot(snapshot);
    blocked = false;
    return { ok: true, ledger: loaded.read.json };
  }

  // ごみ箱への移動。失敗しても保存の結果に影響させず、残った名前を返す（次回の保存で再試行）
  async function trashPhotos(loc, names) {
    const remaining = [];
    for (const name of names) {
      try {
        const found = await drive.findPhotoByName(loc.photosId, name);
        for (const file of found) await drive.trashFile(file.id);
      } catch (err) {
        console.warn('写真のごみ箱への移動に失敗', err?.kind ?? err?.name);
        remaining.push(name);
      }
    }
    return remaining;
  }

  async function finishTrash(loc, ledger, candidates, snapshotBase) {
    const referenced = collectPhotoNames(ledger);
    const names = [...new Set(candidates)].filter((n) => !referenced.has(n));
    const remaining = await trashPhotos(loc, names);
    if (remaining.length !== candidates.length || (snapshotBase.orphans ?? []).length !== remaining.length) {
      try {
        const next = { ledger: snapshotBase.ledger, version: snapshotBase.version };
        if (remaining.length > 0) next.orphans = remaining;
        await store.setSnapshot(next);
      } catch {
        console.warn('ごみ箱の再試行の記録に失敗');
      }
    }
  }

  // 写真の先行アップロード。同時 PHOTO_UPLOAD_CONCURRENCY 件のワーカープール。
  // 同じ photoName は 1 つの作業にまとめ（同じ名前を同時に作らない）、1 枚の中は「探す→作る」の順に行う。
  // 1 件が失敗したら新しい取り出しを止め、実行中の件が終わってから最初の失敗を投げる。
  // onProgress(done, total) は完了ごとに呼ぶ（total は写真つきの変更の数）。コールバックの例外は握りつぶす
  async function uploadPhotos(loc, pending, onProgress) {
    const groups = new Map();
    let total = 0;
    for (const change of pending) {
      if (!(change.photoBlob instanceof Blob) || typeof change.photoName !== 'string') continue;
      total += 1;
      const group = groups.get(change.photoName);
      if (group) group.count += 1;
      else groups.set(change.photoName, { name: change.photoName, blob: change.photoBlob, count: 1 });
    }
    if (total === 0) return;
    const notify = (done) => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress(done, total);
      } catch {
        // 進み具合の通知の失敗で保存を止めない
      }
    };
    notify(0);
    const queue = [...groups.values()];
    let done = 0;
    let failed = false;
    let firstError;
    async function worker() {
      while (!failed) {
        const task = queue.shift();
        if (!task) return;
        try {
          const existing = await drive.findPhotoByName(loc.photosId, task.name);
          // 同名が既にあれば再利用する（再試行で重複して作らない）。複数あれば先頭＝最も古いものが使われる
          if (existing.length === 0) await drive.createPhoto(loc.photosId, task.name, task.blob);
        } catch (err) {
          if (!failed) {
            failed = true;
            firstError = err;
          }
          return;
        }
        done += task.count;
        notify(done);
      }
    }
    await Promise.all(Array.from({ length: Math.min(PHOTO_UPLOAD_CONCURRENCY, queue.length) }, worker));
    if (failed) throw firstError;
  }

  function parentDeletedConflicts(merged, remote) {
    const conflicts = [];
    const itemIds = new Set(merged.items.map((r) => r.id));
    for (const key of LOG_KEYS) {
      for (const record of merged[key]) {
        if (itemIds.has(record.itemId)) continue;
        const before = findById(remote[key], record.id);
        // 他の端末から来た記録ではなく、自分の変更で足した・変えた記録だけを対象にする
        if (before !== null && deepEqual(before, record)) continue;
        const recordType = Object.keys(TYPE_TO_KEY).find((t) => TYPE_TO_KEY[t] === key);
        conflicts.push({ kind: 'parent-deleted', recordType, recordId: record.id, mine: record, theirs: null });
      }
    }
    return conflicts;
  }

  async function doSave(options = {}) {
    const loc = resolveLocation(options) ?? await store.getLocation();
    if (!loc) {
      return fail('location', null, [], { reason: 'unknown' });
    }
    location = loc;
    const overrides = options.overrides ?? new Map();
    if (blocked) {
      const all = await store.listPending();
      return fail('blocked', null, all, { reason: 'ledger_corrupt' });
    }

    const pending = (await store.listPending()).sort((a, b) => a.seq - b.seq);
    emit({ state: 'saving', pendingCount: pending.length });

    let snapshot = await store.getSnapshot();
    if (pending.length === 0) {
      // 保存する変更が無いときは、ごみ箱の再試行だけを行う
      if (snapshot?.orphans?.length) await finishTrash(loc, snapshot.ledger, snapshot.orphans, snapshot);
      await emitState();
      return { ok: true, status: 'saved' };
    }

    // 1・2. 写真の先行アップロードと、版の確認（手順 S の1・2）。互いに独立なので並列に行う。
    // どちらも最後まで待ち（allSettled）、片方の未処理の拒否を残さない。失敗の優先順位は従来どおり写真が先
    async function fetchRemote() {
      if (!snapshot) {
        const loaded = await loadLedgerInternal(loc);
        if (!loaded.ok) return { failed: { step: 'load', reason: loaded.reason } };
        snapshot = await store.getSnapshot();
      }
      const current = await drive.getVersion(loc.ledgerId);
      if (current.version === String(snapshot.version)) {
        return { remote: snapshot.ledger, remoteText: JSON.stringify(snapshot.ledger), remoteVersion: current.version };
      }
      const read = await drive.readLedger(loc.ledgerId);
      if (!isReadableLedger(read.json)) return { failed: { step: 'read', reason: 'ledger_unreadable' } };
      return { remote: read.json, remoteText: read.text, remoteVersion: current.version };
    }

    const [photoResult, remoteResult] = await Promise.allSettled([uploadPhotos(loc, pending, options.onProgress), fetchRemote()]);
    if (photoResult.status === 'rejected') return fail('photo-upload', photoResult.reason, pending);
    if (remoteResult.status === 'rejected') return fail('version', remoteResult.reason, pending);
    if (remoteResult.value.failed) {
      return fail(remoteResult.value.failed.step, null, pending, { reason: remoteResult.value.failed.reason });
    }
    let { remote, remoteText, remoteVersion } = remoteResult.value;

    // 写真をアップロードした保存だけ、統合の直前に版をもう一度確かめる（アップロードの間に別の端末が更新した分を失わないため）。
    // 違っていれば読み直して remote を取り替える。繰り返しは上限つきで、超えたら再試行可能な失敗（pending を保持）
    const uploadedPhoto = pending.some((c) => c.photoBlob instanceof Blob && typeof c.photoName === 'string');
    if (uploadedPhoto) {
      let settled = false;
      for (let attempt = 0; attempt < MAX_VERSION_RECHECKS && !settled; attempt += 1) {
        try {
          const current = await drive.getVersion(loc.ledgerId);
          if (current.version === String(remoteVersion)) {
            settled = true;
          } else {
            const read = await drive.readLedger(loc.ledgerId);
            if (!isReadableLedger(read.json)) return fail('read', null, pending, { reason: 'ledger_unreadable' });
            remote = read.json;
            remoteText = read.text;
            remoteVersion = current.version;
          }
        } catch (err) {
          return fail('version', err, pending);
        }
      }
      if (!settled) return fail('version', null, pending, { reason: 'network' });
    }

    // 3. 統合。保存済みなのに確認に失敗して再送された追加は、重複して加えない
    const alreadySaved = [];
    const effective = [];
    for (const change of pending) {
      const key = TYPE_TO_KEY[change.recordType];
      const same = change.op === 'add' && findById(remote[key], change.recordId);
      if (same && deepEqual(same, change.value)) {
        alreadySaved.push(change);
        continue;
      }
      const { photoBlob, ...rest } = change;
      const o = overrides.get(change.seq);
      const entry = { ...rest, value: change.value === null ? null : structuredClone(change.value) };
      if (o?.op) {
        entry.op = o.op;
        entry.base = null;
      }
      if (o?.forceBase) entry.base = findById(remote[key], change.recordId);
      effective.push(entry);
    }

    let merged;
    let mergeOrphans = [];
    if (effective.length === 0) {
      merged = structuredClone(remote);
    } else {
      let result;
      try {
        result = mergeChanges({ base: snapshot.ledger, remote, changes: effective, newId });
      } catch (err) {
        return fail('merge', err, pending, { reason: 'unknown' });
      }
      const conflicts = [...result.conflicts, ...parentDeletedConflicts(result.merged, remote)];
      if (conflicts.length > 0) {
        await recordError(pending, 'conflict');
        const pendingCount = await countPending();
        emit({ state: 'unsaved', reason: 'conflict', pendingCount });
        return { ok: false, status: 'conflict', reason: 'conflict', conflicts };
      }
      merged = result.merged;
      mergeOrphans = result.orphanPhotos;
    }

    if (effective.length === 0) {
      // 全て保存済みだった。台帳は更新せず、基準だけを Drive の内容にそろえる
      const carried = snapshot.orphans ?? [];
      const refreshed = { ledger: remote, version: remoteVersion };
      if (carried.length > 0) refreshed.orphans = carried;
      try {
        await store.setSnapshot(refreshed);
        for (const change of alreadySaved) await store.removePending(change.seq);
      } catch (err) {
        return fail('cleanup', err, pending);
      }
      // 前回、台帳の更新は成功したが後の手順で止まった場合の、古い写真の後始末
      if (carried.length > 0) await finishTrash(loc, remote, carried, refreshed);
      await emitState();
      return { ok: true, status: 'saved' };
    }

    // 4. 検証
    if (!isReadableLedger(merged)) return fail('validate', null, pending, { reason: 'unknown' });
    const errors = validateLedger(merged);
    if (errors.length > 0) {
      return fail('validate', null, pending, { reason: 'unknown', result: { errors } });
    }
    merged.exportedAt = now();
    const text = JSON.stringify(sortLedger(merged));

    // 台帳の更新は成功したが応答を受け取れなかった場合でも、次回に古い写真を移せるよう、更新の前に記録しておく。
    // ごみ箱へ移すのは、台帳に参照されなくなったことを確かめた後だけ（FR-035）
    const planned = [...new Set([
      ...findOrphanPhotos(remote, merged),
      ...mergeOrphans,
      ...(snapshot.orphans ?? []),
    ])];
    if (planned.length > (snapshot.orphans?.length ?? 0)) {
      try {
        await store.setSnapshot({ ledger: snapshot.ledger, version: snapshot.version, orphans: planned });
      } catch {
        console.warn('ごみ箱の予定の記録に失敗');
      }
    }

    // 5. 更新
    try {
      await drive.updateLedger(loc.ledgerId, text);
    } catch (err) {
      return fail('update', err, pending);
    }

    // 6. 書き込みの確認。版の増え方から他の端末の更新を推定しない
    let verified;
    try {
      // 版の取得と内容の読み取りは独立なので並列にする。内容の検証（読めること）は従来どおり必須
      const [version, read] = await Promise.all([drive.getVersion(loc.ledgerId), drive.readLedger(loc.ledgerId)]);
      verified = { version: version.version, json: read.json };
    } catch (err) {
      return fail('verify', err, pending);
    }
    if (!isReadableLedger(verified.json)) {
      try {
        await drive.updateLedger(loc.ledgerId, remoteText);
      } catch (err) {
        blocked = true;
        return fail('rollback', err, pending, { reason: 'ledger_corrupt' });
      }
      return fail('verify', null, pending, { reason: 'write_unverified' });
    }

    // 7. 後始末
    const candidates = planned;
    const nextSnapshot = { ledger: verified.json, version: verified.version };
    try {
      await store.setSnapshot(candidates.length > 0 ? { ...nextSnapshot, orphans: candidates } : nextSnapshot);
      for (const change of pending) await store.removePending(change.seq);
    } catch (err) {
      return fail('cleanup', err, pending);
    }
    await finishTrash(loc, merged, candidates, { ...nextSnapshot, orphans: candidates });
    await emitState();
    return { ok: true, status: 'saved' };
  }

  return {
    getState: () => ({ ...state }),

    loadLedger(loc) {
      return enqueue(async () => {
        const result = await loadLedgerInternal(loc);
        if (result.ok) await emitState();
        return result;
      });
    },

    async record(change) {
      const seq = await store.addPending(change);
      await emitState({ state: 'unsaved' });
      return seq;
    },

    save(options) {
      return enqueue(() => doSave(options ?? {}));
    },

    resolveAndSave(resolutions, options = {}) {
      if (!Array.isArray(resolutions)) throw new TypeError('resolutions は配列でなければならない');
      for (const r of resolutions) {
        if (!isObject(r) || !Object.hasOwn(TYPE_TO_KEY, r.recordType) || typeof r.recordId !== 'string' || !CHOICES.includes(r.choice)) {
          throw new TypeError('resolutions の要素が不正');
        }
      }
      return enqueue(async () => {
        const pending = await store.listPending();
        const overrides = new Map();
        for (const r of resolutions) {
          const targets = pending.filter((c) => c.recordType === r.recordType && c.recordId === r.recordId);
          for (const change of targets) {
            if (r.choice === 'take-theirs' || r.choice === 'discard' || r.choice === 'keep') {
              await store.removePending(change.seq);
            } else if (r.choice === 'recreate') {
              overrides.set(change.seq, { op: 'add' });
            } else {
              // take-mine・delete: Drive の今の内容を基準にして、自分の変更で上書きする
              overrides.set(change.seq, { forceBase: true });
            }
          }
        }
        return doSave({ ...options, overrides });
      });
    },
  };
}
