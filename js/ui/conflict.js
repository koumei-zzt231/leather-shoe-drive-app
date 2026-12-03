// 競合の解決の画面（FR-032）。他の端末の変更と重なった変更を、1件ずつ選んで解決する。
// 外部の値（ブランド・メモ・日付など）は textContent でだけ画面に出す。ログに台帳の内容を出さない。
import { el } from './dom.js';
import { CATEGORY_LABELS, COMMON_FIELDS, SPECIFIC_LABELS } from './item-form.js';

const CHOICES = {
  'both-edited': [
    ['take-theirs', 'Drive の内容に置き換える'],
    ['take-mine', '自分の変更で上書きする'],
  ],
  'deleted-remotely': [
    ['recreate', '再作成する'],
    ['discard', '破棄する'],
  ],
  'delete-vs-changed': [
    ['delete', '削除する'],
    ['keep', '削除をやめる'],
  ],
  'parent-deleted': [
    ['discard', '破棄する'],
  ],
};

const KIND_TEXTS = {
  'both-edited': '他の端末でも変更されています',
  'deleted-remotely': '他の端末で削除されました',
  'delete-vs-changed': '削除しようとしたものが、他の端末で変更されています',
  'parent-deleted': '記録を足そうとしたアイテムが、他の端末で削除されました',
};

const RECORD_TITLES = {
  item: 'アイテム', usageLog: '使用記録', maintLog: 'メンテナンス記録', repairLog: '修理記録',
};

const FIELD_LABELS = {
  category: 'カテゴリ',
  photo: '写真',
  date: '日付',
  weather: '天気',
  nextCount: '次回の目安（回）',
  nextDays: '次回の目安（日）',
  types: '種類',
  note: 'メモ',
  ...Object.fromEntries(COMMON_FIELDS.map((f) => [f.key, f.label])),
  ...SPECIFIC_LABELS,
};

function textOf(v) {
  return typeof v === 'string' && v !== '' ? v : null;
}

// 画面に出すレコードの要約。アイテムは brand と model、記録は種類と日付
export function summarize(conflict) {
  const record = conflict.mine ?? conflict.theirs ?? {};
  const title = RECORD_TITLES[conflict.recordType] ?? 'レコード';
  if (conflict.recordType === 'item') {
    const name = [textOf(record.brand), textOf(record.model)].filter(Boolean).join(' ');
    return `${title}: ${name === '' ? '（名前なし）' : name}`;
  }
  const date = textOf(record.date);
  return `${title}: ${date ?? '（日付なし）'}`;
}

function formatValue(key, v) {
  if (v === undefined || v === null || v === '') return '（なし）';
  if (key === 'category' && CATEGORY_LABELS[v]) return CATEGORY_LABELS[v];
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// 差がある項目だけを、自分の値と Drive の値で並べる
function diffList(conflict) {
  const { mine, theirs } = conflict;
  if (mine === null || theirs === null || typeof mine !== 'object' || typeof theirs !== 'object') return null;
  const keys = [...new Set([...Object.keys(mine), ...Object.keys(theirs)])]
    .filter((k) => k !== 'id' && !sameValue(mine[k], theirs[k]));
  if (keys.length === 0) return null;
  const dl = el('dl', { className: 'conflict-diff' });
  for (const key of keys) {
    dl.append(
      el('dt', { text: FIELD_LABELS[key] ?? key }),
      el('dd', { text: `自分: ${formatValue(key, mine[key])}` }),
      el('dd', { text: `Drive: ${formatValue(key, theirs[key])}` }),
    );
  }
  return dl;
}

// onDecide(resolutions) は保存の結果（{ ok, status, conflicts }）を返す。
// 競合が残ったときは、残りの競合で画面を作り直す。それ以外は閉じる
export function showConflicts(root, { conflicts, onDecide, onLater }) {
  let overlay = null;
  let busy = false;

  function close() {
    overlay?.remove();
    overlay = null;
  }

  function render(list) {
    const next = buildScreen(list);
    if (overlay) overlay.replaceWith(next);
    else root.append(next);
    overlay = next;
    next.querySelector('input')?.focus();
  }

  function buildScreen(list) {
    const choices = new Map();
    const message = el('p', { className: 'notice notice-error', attrs: { id: 'conflict-message', role: 'alert' } });
    message.hidden = true;
    const hint = el('p', { text: '全ての項目で選ぶと、「決定して保存」を押せます。', className: 'field-hint', attrs: { id: 'conflict-hint' } });
    const decide = el('button', {
      text: '決定して保存', className: 'btn btn-primary', attrs: { type: 'button', id: 'conflict-decide' },
    });
    decide.disabled = true;
    const later = el('button', {
      text: 'あとで選ぶ', className: 'btn btn-secondary', attrs: { type: 'button', id: 'conflict-later' },
    });

    function refreshDecide() {
      const complete = list.every((_, i) => choices.has(i));
      decide.disabled = !complete || busy;
      hint.hidden = complete;
    }

    const groups = list.map((conflict, i) => {
      const options = CHOICES[conflict.kind] ?? CHOICES['parent-deleted'];
      const fieldset = el('fieldset', { className: 'choice-group conflict-item', attrs: { 'data-kind': conflict.kind } }, [
        el('legend', { text: summarize(conflict), className: 'conflict-title' }),
        el('p', { text: KIND_TEXTS[conflict.kind] ?? '他の端末の変更と重なっています' }),
      ]);
      const diff = diffList(conflict);
      if (diff) fieldset.append(diff);
      const radios = el('div', { className: 'choice-list' });
      for (const [value, label] of options) {
        const input = el('input', { attrs: { type: 'radio', name: `conflict-${i}`, value } });
        input.addEventListener('change', () => {
          choices.set(i, value);
          refreshDecide();
        });
        radios.append(el('label', { className: 'choice' }, [input, el('span', { text: label })]));
      }
      fieldset.append(radios);
      return fieldset;
    });

    decide.addEventListener('click', async () => {
      if (decide.disabled || busy) return;
      busy = true;
      decide.disabled = true;
      later.disabled = true;
      message.hidden = true;
      let result = null;
      try {
        const resolutions = list.map((c, i) => ({ recordType: c.recordType, recordId: c.recordId, choice: choices.get(i) }));
        result = await onDecide(resolutions);
      } catch (err) {
        console.error('競合の解決に失敗', err?.name ?? '');
        message.textContent = '保存できませんでした。もう一度お試しください。';
        message.hidden = false;
        busy = false;
        later.disabled = false;
        refreshDecide();
        return;
      }
      busy = false;
      if (result?.status === 'conflict' && Array.isArray(result.conflicts) && result.conflicts.length > 0) {
        render(result.conflicts);
        return;
      }
      close();
    });

    later.addEventListener('click', () => {
      if (busy) return;
      close();
      onLater?.();
    });

    const screen = el('section', {
      className: 'conflict-screen',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'conflict-heading' },
    }, [
      el('h1', { text: '他の端末の変更と重なっています', attrs: { id: 'conflict-heading' } }),
      el('p', { text: '保存しようとした変更が、他の端末の変更と重なっています。自動では上書きしません。項目ごとに、どうするか選んでください。' }),
      ...groups,
      message,
      hint,
      el('div', { className: 'detail-actions' }, [decide, later]),
    ]);
    return screen;
  }

  render(conflicts);
  return { close };
}
