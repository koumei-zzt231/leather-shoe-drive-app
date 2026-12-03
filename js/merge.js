// 統合の手順 M（contracts/drive-operations.md 5章）。純粋関数。DOM・通信・時計・乱数を呼ばない。
import { findOrphanPhotos, sortLedger } from './ledger.js';

const TYPE_TO_KEY = {
  item: 'items',
  usageLog: 'usageLogs',
  maintLog: 'maintLogs',
  repairLog: 'repairLogs',
};
const LOG_KEYS = ['usageLogs', 'maintLogs', 'repairLogs'];
const ALL_KEYS = ['items', ...LOG_KEYS];
const OPS = new Set(['add', 'edit', 'delete']);
// 乱数が同じ値を返し続ける誤りで無限に回らないための上限
const MAX_ID_ATTEMPTS = 100;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertLedger(ledger, name) {
  if (!isPlainObject(ledger)) throw new TypeError(`${name} はオブジェクトでなければならない`);
  for (const key of ALL_KEYS) {
    if (!Array.isArray(ledger[key])) throw new TypeError(`${name}.${key} は配列でなければならない`);
  }
}

function assertChange(change, index) {
  if (!isPlainObject(change)) throw new TypeError(`changes[${index}] はオブジェクトでなければならない`);
  if (!OPS.has(change.op)) throw new TypeError(`changes[${index}].op が不正`);
  if (!Object.hasOwn(TYPE_TO_KEY, change.recordType)) {
    throw new TypeError(`changes[${index}].recordType が不正`);
  }
  if (typeof change.recordId !== 'string' || change.recordId === '') {
    throw new TypeError(`changes[${index}].recordId が不正`);
  }
  if (change.op !== 'delete') {
    if (!isPlainObject(change.value)) throw new TypeError(`changes[${index}].value が不正`);
    if (change.value.id !== change.recordId) {
      throw new TypeError(`changes[${index}].value.id が recordId と一致しない`);
    }
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

function findById(list, id) {
  return list.find((record) => record.id === id) ?? null;
}

function allIds(ledger) {
  const ids = new Set();
  for (const key of ALL_KEYS) {
    for (const record of ledger[key]) ids.add(record.id);
  }
  return ids;
}

export function mergeChanges({ base, remote, changes, newId }) {
  assertLedger(base, 'base');
  assertLedger(remote, 'remote');
  if (!Array.isArray(changes)) throw new TypeError('changes は配列でなければならない');
  changes.forEach(assertChange);
  if (newId !== undefined && typeof newId !== 'function') {
    throw new TypeError('newId は関数でなければならない');
  }

  // 呼び出し元の入力を変えないため、複製の上で作業する
  const merged = structuredClone(remote);
  const baseCopy = structuredClone(base);
  const ordered = structuredClone(changes).sort((a, b) => a.seq - b.seq);
  const conflicts = [];
  // この呼び出しで自分が書いたレコード。以降の変更は Drive 側ではなく自分の内容を基準にする
  const touched = new Set();
  const conflictByKey = new Map();
  // 追加で ID を振り直したアイテム（以降の変更の itemId を付け替える）
  const itemIdMap = new Map();

  const keyOf = (type, id) => `${type}:${id}`;

  function generateId() {
    if (typeof newId !== 'function') throw new TypeError('ID が重なったため newId が必要');
    const used = allIds(merged);
    for (let i = 0; i < MAX_ID_ATTEMPTS; i += 1) {
      const id = newId(new Set(used));
      if (typeof id === 'string' && id !== '' && !used.has(id)) return id;
    }
    throw new RangeError('重ならない ID を生成できなかった');
  }

  function addConflict(kind, change, mine, theirs) {
    const conflict = {
      kind,
      recordType: change.recordType,
      recordId: change.recordId,
      mine,
      theirs,
    };
    conflicts.push(conflict);
    conflictByKey.set(keyOf(change.recordType, change.recordId), conflict);
  }

  function baseRecord(change, listKey) {
    if (change.base !== null && change.base !== undefined) return change.base;
    return findById(baseCopy[listKey], change.recordId);
  }

  function removeItemCascade(itemId) {
    merged.items = merged.items.filter((r) => r.id !== itemId);
    for (const key of LOG_KEYS) merged[key] = merged[key].filter((r) => r.itemId !== itemId);
  }

  for (const change of ordered) {
    const type = change.recordType;
    const listKey = TYPE_TO_KEY[type];
    // 前の追加で振り直したアイテム ID を、以降の変更に反映する
    if (type === 'item' && itemIdMap.has(change.recordId)) {
      change.recordId = itemIdMap.get(change.recordId);
      if (change.value) change.value.id = change.recordId;
    }
    if (type !== 'item' && change.value && itemIdMap.has(change.value.itemId)) {
      change.value.itemId = itemIdMap.get(change.value.itemId);
    }
    const key = keyOf(type, change.recordId);

    // 競合中のレコードへの後続の変更は、競合の「自分の内容」に反映するだけにする
    if (conflictByKey.has(key)) {
      if (change.op === 'edit') conflictByKey.get(key).mine = change.value;
      continue;
    }

    const list = merged[listKey];
    const current = findById(list, change.recordId);

    if (change.op === 'add') {
      if (current === null) {
        list.push(change.value);
      } else {
        const oldId = change.recordId;
        const id = generateId();
        change.value.id = id;
        list.push(change.value);
        touched.add(keyOf(type, id));
        if (type === 'item') itemIdMap.set(oldId, id);
        continue;
      }
      touched.add(key);
      continue;
    }

    if (change.op === 'edit') {
      if (current === null) {
        addConflict('deleted-remotely', change, change.value, null);
      } else if (touched.has(key) || deepEqual(current, baseRecord(change, listKey))) {
        list[list.indexOf(current)] = change.value;
        touched.add(key);
      } else if (deepEqual(current, change.value)) {
        // 同じ変更が既にあるため何もしない
      } else {
        addConflict('both-edited', change, change.value, current);
      }
      continue;
    }

    // 削除
    if (current === null) continue;
    let deletable;
    if (touched.has(key)) {
      deletable = true;
    } else if (!deepEqual(current, baseRecord(change, listKey))) {
      deletable = false;
    } else if (type === 'item') {
      // 他の端末が足した・変えた記録があるアイテムは消さない（remote の記録は Drive から読んだ元の内容で見る）
      deletable = LOG_KEYS.every((logKey) =>
        remote[logKey]
          .filter((r) => r.itemId === change.recordId)
          .every((r) => deepEqual(r, findById(baseCopy[logKey], r.id))));
    } else {
      deletable = true;
    }
    if (!deletable) {
      addConflict('delete-vs-changed', change, null, current);
    } else if (type === 'item') {
      removeItemCascade(change.recordId);
    } else {
      merged[listKey] = list.filter((r) => r.id !== change.recordId);
    }
  }

  const sorted = sortLedger(merged);
  return { merged: sorted, conflicts, orphanPhotos: findOrphanPhotos(remote, sorted) };
}
