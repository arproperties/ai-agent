// Emails go out as plain text, so the reply boxes are plain textareas. When someone copies
// a Reem answer from chat, the browser offers it as HTML, and a textarea keeps only the bare
// words: bullets vanish and paragraphs run together. This paste handler reads the HTML copy
// instead and turns it into text that looks the same: "• " bullets, numbered lists, and a
// blank line between paragraphs.

const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'BLOCKQUOTE', 'PRE',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'HR']);

function walk(node, out, list) {
  if (node.nodeType === 3) {
    // Inside a <pre> the spacing is real; everywhere else HTML squeezes it to one space.
    const inPre = node.parentElement?.closest?.('pre');
    out.push(inPre ? node.nodeValue : node.nodeValue.replace(/\s+/g, ' '));
    return;
  }
  if (node.nodeType !== 1) return;
  const tag = node.tagName;
  if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'HEAD' || tag === 'META') return;
  if (tag === 'BR') { out.push('\n'); return; }

  if (tag === 'LI') {
    const n = list ? ++list.n : 0;
    if (!/\n$/.test(out[out.length - 1] || '')) out.push('\n');
    out.push(list?.ordered ? `${n}. ` : '• ');
    for (const c of node.childNodes) walk(c, out, null);
    out.push('\n');
    return;
  }
  if (tag === 'UL' || tag === 'OL') {
    const own = { ordered: tag === 'OL', n: Number(node.getAttribute('start') || 1) - 1 };
    out.push('\n\n');
    // Only the items themselves: the spaces between them would split the list apart.
    for (const c of node.childNodes) if (c.nodeType === 1) walk(c, out, own);
    out.push('\n\n');
    return;
  }
  if (tag === 'TR') { out.push('\n'); }
  if (tag === 'TD' || tag === 'TH') { out.push('  '); }

  const block = BLOCK.has(tag);
  if (block) out.push('\n\n');
  for (const c of node.childNodes) walk(c, out, list);
  if (block) out.push('\n\n');
}

export function htmlToPlain(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  walk(doc.body, out, null);
  return out.join('')
    .replace(/[ \t]+\n/g, '\n')      // spaces left at line ends
    .replace(/\n[ \t]+/g, '\n')      // spaces left at line starts
    .replace(/\n{3,}/g, '\n\n')      // never more than one blank line
    .trim();
}

// Use as onPaste on a plain-text box. Plain text and pasted files are left to the browser.
export function pastePlain(e) {
  const html = e.clipboardData?.getData('text/html');
  if (!html || e.clipboardData.files?.length) return;
  const text = htmlToPlain(html);
  if (!text) return;
  e.preventDefault();
  // insertText keeps the browser's undo and fires the input event React listens for.
  if (!document.execCommand?.('insertText', false, text)) {
    const el = e.currentTarget;
    const { selectionStart: s, selectionEnd: t, value } = el;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, value.slice(0, s) + text + value.slice(t));
    el.selectionStart = el.selectionEnd = s + text.length;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
