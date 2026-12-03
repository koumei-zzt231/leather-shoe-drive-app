// 写真の縮小・JPEG 変換。ブラウザの createImageBitmap と canvas に依存する。

const DATA_URL_JPEG = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function resizeToJpeg(file, { maxEdge = 640, quality = 0.72, maxBytes = 1500000 } = {}) {
  let bitmap;
  try {
    // 向きは撮影時の EXIF に従って補正する（スパイクで確認した方式）
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (err) {
    console.warn('写真のデコードに失敗', err && err.name);
    return { ok: false, reason: 'decode_failed' };
  }
  try {
    // 小さい画像は拡大しない
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    // JPEG は透明を持てず黒になるため、先に白で塗る（PNG 入力対策）
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    if (!blob) return { ok: false, reason: 'decode_failed' };
    if (blob.size > maxBytes) return { ok: false, reason: 'too_large' };
    return { ok: true, blob, width, height };
  } catch (err) {
    console.warn('写真の変換に失敗', err && err.name);
    return { ok: false, reason: 'decode_failed' };
  } finally {
    bitmap.close();
  }
}

export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string') throw new TypeError('dataUrl は文字列にしてください');
  const m = DATA_URL_JPEG.exec(dataUrl);
  if (!m) throw new TypeError('data:image/jpeg;base64,... の形式ではありません');
  let bin;
  try {
    bin = atob(m[1]);
  } catch (err) {
    throw new TypeError('base64 が不正です');
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
}
