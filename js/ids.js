// レコード ID と写真ファイル名の生成。乱数源は引数で差し替えられる（試験で重複を再現するため）。
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 20;
const MAX_ATTEMPTS = 100;

// 0 以上 1 未満に正規化する。Math.random は予測できるため使わない
function defaultRandom() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 4294967296;
}

function pickChar(random) {
  const r = random();
  // 範囲外を黙って丸めると、偏った ID や undefined 文字を作ってしまう
  if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r >= 1) {
    throw new RangeError('乱数源は 0 以上 1 未満の数を返す必要があります');
  }
  return ALPHABET[Math.floor(r * ALPHABET.length)];
}

export function generateId(random = defaultRandom) {
  let id = '';
  for (let i = 0; i < ID_LENGTH; i += 1) {
    id += pickChar(random);
  }
  return id;
}

export function generateUniqueId(existingIds, random = defaultRandom) {
  if (!(existingIds instanceof Set) && !Array.isArray(existingIds)) {
    throw new TypeError('existingIds は Set か配列である必要があります');
  }
  const taken = existingIds instanceof Set ? existingIds : new Set(existingIds);
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    const id = generateId(random);
    if (!taken.has(id)) return id;
  }
  throw new Error('重ならない ID を生成できませんでした');
}

export function generatePhotoName(random = defaultRandom) {
  return `p${generateId(random)}.jpg`;
}
