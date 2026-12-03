// 台帳の操作（純粋関数）。DOM・通信・時計・乱数を呼ばない。時刻は引数で受け取る。

const ARRAY_KEYS = ['items', 'usageLogs', 'maintLogs', 'repairLogs'];

function assertLedger(ledger) {
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
    throw new TypeError('ledger はオブジェクトでなければならない');
  }
  for (const key of ARRAY_KEYS) {
    if (!Array.isArray(ledger[key])) {
      throw new TypeError(`ledger.${key} は配列でなければならない`);
    }
  }
}

function assertArray(value, name) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${name} は配列でなければならない`);
  }
}

function assertId(value, name) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`${name} は空でない文字列でなければならない`);
  }
}

// ロケールに依存しない比較（ISO 形式の文字列は、コード単位の比較で時系列になる）
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function field(record, key) {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function sortedBy(list, key, descending) {
  return list.slice().sort((a, b) => {
    const byKey = compareStrings(field(a, key), field(b, key));
    if (byKey !== 0) return descending ? -byKey : byKey;
    return compareStrings(field(a, 'id'), field(b, 'id'));
  });
}

export function emptyLedger(nowIso) {
  if (typeof nowIso !== 'string' || nowIso === '') {
    throw new TypeError('nowIso は空でない文字列でなければならない');
  }
  return {
    schemaVersion: 1,
    exportedAt: nowIso,
    items: [],
    usageLogs: [],
    maintLogs: [],
    repairLogs: [],
  };
}

export function sortLedger(ledger) {
  assertLedger(ledger);
  // 呼び出し元と記録を共有しないよう、複製してから並べ替える
  const result = structuredClone(ledger);
  result.items = sortedBy(result.items, 'createdAt', false);
  result.usageLogs = sortedBy(result.usageLogs, 'date', false);
  result.maintLogs = sortedBy(result.maintLogs, 'date', false);
  result.repairLogs = sortedBy(result.repairLogs, 'date', false);
  return result;
}

export function sortItemsForList(items) {
  assertArray(items, 'items');
  return sortedBy(items, 'createdAt', true);
}

export function sortLogsForDetail(logs) {
  assertArray(logs, 'logs');
  return sortedBy(logs, 'date', true);
}

function photoNameList(ledger) {
  const names = [];
  for (const record of ledger.items) {
    if (typeof record.photo === 'string' && record.photo !== '') names.push(record.photo);
  }
  for (const record of ledger.maintLogs) {
    if (typeof record.photo === 'string' && record.photo !== '') names.push(record.photo);
  }
  return names;
}

export function collectPhotoNames(ledger) {
  assertLedger(ledger);
  return new Set(photoNameList(ledger));
}

export function findOrphanPhotos(beforeLedger, afterLedger) {
  assertLedger(beforeLedger);
  assertLedger(afterLedger);
  const after = new Set(photoNameList(afterLedger));
  const result = [];
  const seen = new Set();
  for (const name of photoNameList(beforeLedger)) {
    if (!after.has(name) && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

export function deleteItem(ledger, itemId) {
  assertLedger(ledger);
  assertId(itemId, 'itemId');
  if (!ledger.items.some((item) => item.id === itemId)) {
    throw new RangeError('削除するアイテムが台帳に無い');
  }
  const next = {
    ...ledger,
    items: ledger.items.filter((item) => item.id !== itemId),
    usageLogs: ledger.usageLogs.filter((log) => log.itemId !== itemId),
    maintLogs: ledger.maintLogs.filter((log) => log.itemId !== itemId),
    repairLogs: ledger.repairLogs.filter((log) => log.itemId !== itemId),
  };
  return { ledger: structuredClone(next), orphanPhotos: findOrphanPhotos(ledger, next) };
}

export function deleteMaintLog(ledger, logId) {
  assertLedger(ledger);
  assertId(logId, 'logId');
  if (!ledger.maintLogs.some((log) => log.id === logId)) {
    throw new RangeError('削除するメンテナンス記録が台帳に無い');
  }
  const next = {
    ...ledger,
    maintLogs: ledger.maintLogs.filter((log) => log.id !== logId),
  };
  return { ledger: structuredClone(next), orphanPhotos: findOrphanPhotos(ledger, next) };
}
