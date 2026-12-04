// アイテムの一覧（US5）。外部の値（brand・model 等）は textContent でだけ画面に出す。
// 写真は、最初の画面を描画した後に、画面に入ったカードから数件ずつ読み込む（SC-006）。
import { el } from './dom.js';
import { registerView } from './shell.js';
import { CATEGORIES } from '../validate.js';
import { sortItemsForList } from '../ledger.js';
import { CATEGORY_LABELS } from './item-form.js';
import { showDetail } from './detail.js';
import {
  createPhotoLoader, createScope, watchRemoval, showPhotoInto,
} from './photo-view.js';

const ALL = 'all';

// 詳細から戻ったとき、絞り込みを保つ
let currentFilter = ALL;
let disposeCurrent = null;

function itemTitle(item) {
  return [item.brand, item.model].filter((v) => typeof v === 'string' && v !== '').join(' ');
}

function renderList(content, context, { notice = null } = {}) {
  if (disposeCurrent) disposeCurrent();
  const scope = createScope();
  disposeCurrent = () => {
    scope.dispose();
    disposeCurrent = null;
  };

  // 保存の後に台帳が変わるため、画面が持つ台帳を差し替えられるようにする
  const ctx = { ...context };
  ctx.setLedger = (next) => {
    ctx.ledger = next;
    context.setLedger?.(next);
  };

  const ledger = ctx.ledger;
  if (!ledger || !Array.isArray(ledger.items)) {
    content.replaceChildren(el('p', { text: '一覧を表示できませんでした。ページを開き直してください。' }));
    return;
  }

  const loader = createPhotoLoader({ drive: ctx.drive, store: ctx.store });
  scope.add(() => loader.dispose());

  const root = el('section', { className: 'screen list-screen' });
  const heading = el('h1', { text: 'アイテムの一覧' });
  const noticeBox = el('div', { attrs: { role: 'status', 'aria-live': 'polite' } });
  if (notice) noticeBox.append(el('p', { text: notice, className: 'notice notice-info' }));
  const listBox = el('div', { className: 'list-box' });

  if (ledger.items.length === 0) {
    root.append(heading, noticeBox, el('p', { text: 'まだ登録がありません', className: 'empty-note' }));
    content.replaceChildren(root);
    watchRemoval(root, () => scope.dispose());
    return;
  }

  const select = el('select', { attrs: { id: 'list-filter', name: 'category' } });
  select.append(el('option', { text: 'すべて', attrs: { value: ALL } }));
  for (const value of CATEGORIES) select.append(el('option', { text: CATEGORY_LABELS[value], attrs: { value } }));
  select.value = currentFilter;
  const filterRow = el('div', { className: 'form-field list-filter' }, [
    el('label', { text: 'カテゴリで絞り込み', attrs: { for: 'list-filter' }, className: 'field-label' }),
    select,
  ]);

  let observer = null;

  function openDetail(itemId) {
    showDetail(content, ctx, itemId, { onBack: (opts) => renderList(content, ctx, opts) });
  }

  function renderCards() {
    if (observer) observer.disconnect();
    const visible = sortItemsForList(ctx.ledger.items)
      .filter((item) => currentFilter === ALL || item.category === currentFilter);
    if (visible.length === 0) {
      listBox.replaceChildren(el('p', { text: 'このカテゴリのアイテムはありません', className: 'empty-note' }));
      return;
    }
    const list = el('ul', { className: 'item-list' });
    const pending = [];
    for (const item of visible) {
      const thumb = el('div', { className: 'card-thumb' });
      const hasPhoto = typeof item.photo === 'string' && item.photo !== '';
      thumb.append(el('span', { text: hasPhoto ? '' : '写真なし', className: 'photo-note' }));
      const body = el('div', { className: 'card-body' }, [
        el('span', { text: item.brand ?? '', className: 'card-brand' }),
        el('span', { text: item.model ?? '', className: 'card-model' }),
        el('span', { text: CATEGORY_LABELS[item.category] ?? '', className: 'card-category' }),
      ]);
      const card = el('button', {
        className: 'item-card',
        attrs: { type: 'button', 'data-item-id': item.id, 'aria-label': `${itemTitle(item)}（${CATEGORY_LABELS[item.category] ?? ''}）の詳細` },
        onClick: () => openDetail(item.id),
      }, [thumb, body]);
      list.append(el('li', {}, [card]));
      if (hasPhoto) pending.push({ thumb, item });
    }
    listBox.replaceChildren(list);

    // 描画の後に、画面に近いカードから読み込む
    const byThumb = new Map(pending.map((p) => [p.thumb, p.item]));
    const start = (thumb) => {
      const item = byThumb.get(thumb);
      byThumb.delete(thumb);
      if (item) showPhotoInto(thumb, loader, item.photo, { alt: `${itemTitle(item)}の写真`, imgClass: 'card-img' });
    };
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          start(entry.target);
        }
      }, { rootMargin: '200px' });
      for (const { thumb } of pending) observer.observe(thumb);
    } else {
      setTimeout(() => { for (const { thumb } of pending.slice(0, 20)) start(thumb); }, 0);
    }
  }
  scope.add(() => observer?.disconnect());

  select.addEventListener('change', () => {
    currentFilter = select.value;
    renderCards();
  });

  // 全体の件数（US1 のテストが、台帳を読み込めたことの確認に使う文言を残す）
  const total = el('p', { text: `アイテム ${ledger.items.length} 件`, className: 'list-count' });
  root.append(heading, noticeBox, total, filterRow, listBox);
  content.replaceChildren(root);
  renderCards();
  // 開発用の計測（?debug=1）。最初のカードが描画された後の時刻を記録する（SC-006）
  if (ctx.timing && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => ctx.timing.firstListPainted());
  }
  watchRemoval(root, () => scope.dispose());
}

export function registerListView() {
  registerView('list', renderList);
}
