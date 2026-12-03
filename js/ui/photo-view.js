// 一覧・詳細で写真を読み込む仕組み。Drive の写真が無い・読めないときは null を返し、画面を止めない（FR-043）。
import { el } from './dom.js';
// 作った blob URL は dispose で必ず解放する。ログに台帳の内容（写真名を含む）を出さない。

export function createScope() {
  const cleanups = [];
  let disposed = false;
  return {
    add(fn) {
      if (disposed) fn();
      else cleanups.push(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch (err) {
          console.warn('後始末に失敗', err?.name ?? '');
        }
      }
    },
    get disposed() {
      return disposed;
    },
  };
}

// 画面の切り替え（shell が本文を置き換える）で node が外れたら、後始末を呼ぶ
export function watchRemoval(node, onGone) {
  // 画面に付ける前に呼ばれても、付いたことを確かめてから外れを見る
  let attached = node.isConnected;
  const observer = new MutationObserver(() => {
    if (node.isConnected) {
      attached = true;
    } else if (attached) {
      observer.disconnect();
      onGone();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

// 同時に読み込む数を絞る（500 件でも通信を詰まらせない）
export function createPhotoLoader({ drive, store, concurrency = 4 }) {
  const urls = new Set();
  const queue = [];
  let active = 0;
  let photosId = null;
  let disposed = false;

  async function fetchBlob(name) {
    if (photosId === null) {
      const location = await store.getLocation();
      photosId = typeof location?.photosId === 'string' ? location.photosId : '';
    }
    if (photosId === '') return null;
    // 同名が複数あれば、先頭＝最も古いものを使う（contracts/drive-operations.md）
    const files = await drive.findPhotoByName(photosId, name);
    if (!Array.isArray(files) || files.length === 0) return null;
    const blob = await drive.readPhoto(files[0].id);
    return blob instanceof Blob ? blob : null;
  }

  async function run(job) {
    try {
      if (disposed) {
        job.resolve(null);
        return;
      }
      const blob = await fetchBlob(job.name);
      if (blob === null || disposed) {
        job.resolve(null);
        return;
      }
      const url = URL.createObjectURL(blob);
      urls.add(url);
      job.resolve(url);
    } catch (err) {
      console.warn('写真の読み込みに失敗', err?.kind ?? err?.name ?? '');
      job.resolve(null);
    } finally {
      active -= 1;
      pump();
    }
  }

  function pump() {
    while (active < concurrency && queue.length > 0) {
      active += 1;
      run(queue.shift());
    }
  }

  return {
    load(name) {
      if (disposed || typeof name !== 'string' || name === '') return Promise.resolve(null);
      return new Promise((resolve) => {
        queue.push({ name, resolve });
        pump();
      });
    },
    release(url) {
      if (urls.delete(url)) URL.revokeObjectURL(url);
    },
    dispose() {
      disposed = true;
      for (const job of queue.splice(0)) job.resolve(null);
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}

// box に写真を表示する。名前が空なら「写真なし」、読めなければ「写真を表示できません」を出す（エラーで止めない）
export function showPhotoInto(box, loader, name, { alt, imgClass }) {
  const setNote = (text) => {
    box.replaceChildren(el('span', { text, className: 'photo-note' }));
  };
  if (typeof name !== 'string' || name === '') {
    setNote('写真なし');
    return Promise.resolve();
  }
  setNote('読み込み中…');
  return loader.load(name).then((url) => {
    if (url === null) {
      setNote('写真を表示できません');
      return;
    }
    const img = el('img', { className: imgClass, attrs: { src: url, alt } });
    img.addEventListener('error', () => setNote('写真を表示できません'));
    box.replaceChildren(img);
  });
}
