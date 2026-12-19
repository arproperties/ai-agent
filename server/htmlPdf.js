// A document in any language as a PDF (2026-11-30). replyDoc.js draws English and Arabic
// itself, with the fonts it carries; anything else (Hindi, Bengali, Tamil, Chinese, Russian…,
// or Urdu and Hindi on one notice for the technicians) was refused with "PDFs can only be made
// from English or Arabic text for now". Here the same document is laid out as a web page and
// printed by the browser the server already has for the Browser feature (Playwright's
// Chromium), which shapes every script; the server's Noto fonts give it the letters.
//
// The same reading of the markdown as replyDoc.js (parseBlocks), and the same look: the title
// with its accent bar and date, headings, lists, tables with their colour marks, and a footer
// with the title and the page number. Each paragraph finds its own direction, so Urdu reads
// from the right and Hindi from the left on the same page.
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { parseBlocks, pageSize, clean, MARK_RE, isRtl, takeOwnDate } from './replyDoc.js';

const COLOURS = { // as replyDoc.js MARKS: the row shading and the dot
  '🟢': ['#d4f0d9', '#29a654'], '🟡': ['#fff2b3', '#f5bf0d'], '🟠': ['#ffe0bf', '#f2801a'], '🔴': ['#fcd4d4', '#db3333'],
  '🩷': ['#fcdbed', '#ed5ca3'], '🔵': ['#d4e6fc', '#3373e6'], '🟣': ['#e8dbfc', '#8c4dd9'], '⚪': ['#ebebed', '#999ba3'],
};
const markOf = (s) => String(s || '').match(MARK_RE)?.[0]?.replace('️', '');

// Each block's direction from its first letter, as replyDoc.js decides it: the browser's own guess
// (dir=auto) put an Urdu numbered list left to right, and its numbers fell off the page.
const dirOf = (text) => (isRtl(clean(String(text || '')).replace(MARK_RE, '')) ? 'rtl' : 'ltr');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Inline markdown as HTML: bold, italic, code, links as their words, colour marks as dots. */
export function inlineHtml(text) {
  let s = esc(String(text).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<br\s*\/?>/gi, '\n'));
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*/g, '<b>$1</b>')
    .replace(/__(?=\S)([\s\S]+?)(?<=\S)__/g, '<b>$1</b>')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*/g, '$1<i>$2</i>')
    .replace(MARK_RE, (m) => { const c = COLOURS[m.replace('️', '')]; return c ? `<span class="dot" style="background:${c[1]}"></span>` : ''; });
  return s.replace(/\n/g, '<br>');
}

/** The document as a page: what the browser prints. */
export function documentHtml({ title, markdown, date = new Date() }) {
  const blocks = parseBlocks(markdown);
  if (blocks[0]?.type === 'heading' && clean(blocks[0].text) === clean(title)) blocks.shift();
  const when = takeOwnDate(blocks) || date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' });
  const out = [];
  let list = null; // open <ol>/<ul> while items follow one another
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const b of blocks) {
    if (b.type !== 'item') close();
    if (b.type === 'heading') out.push(`<h${Math.min(4, b.level + 1)} dir="${dirOf(b.text)}">${inlineHtml(b.text)}</h${Math.min(4, b.level + 1)}>`);
    else if (b.type === 'para') out.push(`<p dir="${dirOf(b.text)}">${inlineHtml(b.text)}</p>`);
    else if (b.type === 'quote') out.push(`<blockquote dir="${dirOf(b.text)}">${inlineHtml(b.text)}</blockquote>`);
    else if (b.type === 'rule') out.push('<hr>');
    else if (b.type === 'code') out.push(`<pre dir="auto">${esc(b.lines.join('\n'))}</pre>`);
    else if (b.type === 'dashboard') out.push(`<p dir="auto"><b>${esc(b.dashboard?.title || 'Chart')}</b></p>`);
    else if (b.type === 'item') {
      const kind = b.marker === '•' ? 'ul' : 'ol';
      if (list !== kind) { close(); out.push(`<${kind} dir="${dirOf(b.text)}">`); list = kind; }
      const box = b.check == null ? '' : `<span class="box">${b.check ? '✓' : ''}</span>`;
      out.push(`<li dir="${dirOf(b.text)}" style="margin-inline-start:${b.depth * 18}px"${kind === 'ol' ? ` value="${parseInt(b.marker, 10) || ''}"` : ''}>${box}${inlineHtml(b.text)}</li>`);
    } else if (b.type === 'table') {
      const row = (cells, tag) => {
        const c = COLOURS[markOf(cells.find((x) => markOf(x)))];
        return `<tr${c && tag === 'td' ? ` style="background:${c[0]}"` : ''}>${cells.map((x) => `<${tag} dir="auto">${inlineHtml(x) || '&nbsp;'}</${tag}>`).join('')}</tr>`;
      };
      out.push(`<table dir="${dirOf([...b.head, ...b.rows.flat()].join(' '))}"><thead>${row(b.head, 'th')}</thead><tbody>${b.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`);
    }
  }
  close();
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(clean(title))}</title><style>
body { margin: 0; font-family: 'Noto Sans', 'Noto Sans Arabic', 'Noto Sans Devanagari', 'Noto Sans CJK SC', sans-serif; color: #1c1a2e; font-size: 10.5pt; line-height: 1.6; }
.bar { width: 36px; height: 3px; background: #5c4dc7; margin-bottom: 12px; }
h1.title { font-size: 21pt; line-height: 1.25; margin: 0 0 4px; }
.when { color: #6b6980; font-size: 9.5pt; padding-bottom: 8px; border-bottom: 0.6pt solid #d6d4e3; margin-bottom: 16px; }
h2 { font-size: 16pt; margin: 18px 0 6px; } h3 { font-size: 13.5pt; margin: 16px 0 6px; } h4 { font-size: 11.5pt; margin: 12px 0 4px; }
p { margin: 6px 0; } ul, ol { margin: 4px 0; padding-inline-start: 22px; } li { margin: 3px 0; }
blockquote { margin: 8px 0; padding: 4px 10px; border-inline-start: 3px solid #5c4dc7; background: #f3f1fa; }
pre, code { font-family: 'Noto Sans Mono', monospace; font-size: 9.5pt; } pre { background: #f3f1fa; padding: 8px; white-space: pre-wrap; }
hr { border: 0; border-top: 0.6pt solid #d6d4e3; margin: 14px 0; }
table { width: 100%; border-collapse: collapse; margin: 8px 0; page-break-inside: auto; } tr { page-break-inside: avoid; }
th, td { border: 0.6pt solid #d6d4e3; padding: 5px 7px; text-align: start; vertical-align: top; } th { background: #f3f1fa; }
td:empty::after { content: '\\00a0'; } tbody td { height: 1.4em; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-inline-end: 4px; vertical-align: middle; }
.box { display: inline-block; width: 10px; height: 10px; border: 0.8pt solid #6b6980; margin-inline-end: 5px; font-size: 8px; line-height: 10px; text-align: center; }
</style></head><body><div dir="${dirOf(title)}"><div class="bar"></div><h1 class="title" dir="${dirOf(title)}">${inlineHtml(title)}</h1><div class="when">${esc(when)}</div></div>
${out.join('\n')}</body></html>`;
}

// One browser, started on the first PDF and kept for the next: starting it takes a second.
// Closed after a quiet while so it does not sit in memory between documents.
let browser = null;
let idle = null;
async function browserNow() {
  clearTimeout(idle);
  idle = setTimeout(() => { browser?.close().catch(() => {}); browser = null; }, 120000);
  if (!browser || !browser.isConnected()) browser = await chromium.launch({ headless: true });
  return browser;
}

/** The PDF bytes, with the title and date written into the file as replyDoc.js does. */
export async function renderHtmlPdf({ title, markdown, date = new Date(), orientation = null }) {
  const [w, h] = pageSize(parseBlocks(markdown), orientation);
  const page = await (await browserNow()).newPage();
  try {
    await page.setContent(documentHtml({ title, markdown, date }), { waitUntil: 'load' });
    const footTitle = esc(clean(title).slice(0, 80));
    // The browser measures pages in px (96 to the inch), replyDoc.js in points (72 to the inch).
    const px = (pt) => `${((pt * 96) / 72).toFixed(2)}px`;
    const pdf = await page.pdf({
      width: px(w), height: px(h), printBackground: true,
      margin: { top: px(60), bottom: px(58), left: px(56), right: px(56) },
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;margin:0 56pt;font-size:8px;color:#6b6980;display:flex;justify-content:space-between;font-family:'Noto Sans',sans-serif">
        <span dir="auto">${footTitle}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    });
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    doc.setTitle(clean(title)); doc.setCreator('Reem'); doc.setProducer('Reem');
    doc.setCreationDate(date); doc.setModificationDate(date);
    return doc.save();
  } finally {
    await page.close().catch(() => {});
  }
}
