// 要素を作る小さなヘルパー。外部の値は textContent だけで入れる（CODING_RULES.md）。HTML の文字列は扱わない

export function el(tag, { text, className, attrs, onClick } = {}, children = []) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  }
  if (onClick) node.addEventListener('click', onClick);
  for (const child of children) node.append(child);
  return node;
}

// 押している間は無効にして、二重に押されないようにする
export function button(label, onClick, { className = '', attrs = {} } = {}) {
  const node = el('button', { text: label, className: `btn ${className}`.trim(), attrs: { type: 'button', ...attrs } });
  node.addEventListener('click', async () => {
    if (node.disabled) return;
    node.disabled = true;
    try {
      await onClick(node);
    } finally {
      node.disabled = false;
    }
  });
  return node;
}

export function formatDateTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '不明' : date.toLocaleString('ja-JP');
}
