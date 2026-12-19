// A Reem reply, turned into a PDF.
//
// When an agent writes something meant to be kept - an interview packet, a letter, a
// checklist - it wraps the document itself in <!--doc--> ... <!--/doc-->, and the chat
// around it ("Here is your packet", "Want me to add more?") stays outside. Only what is
// inside goes into the PDF. A reply without markers goes in from its first heading on,
// or whole when it has none, minus a closing offer either way.
//
// The PDF is laid out here with pdf-lib: no browser, no outside service, no model call.
// Same reply in, same bytes out (the dates in it are the reply's own), so saving it to
// the Shelf twice is caught by saveUpload's duplicate check. The routes are replyPdf.js.
//
// The built-in PDF fonts only cover Western European letters. Arabic is drawn with Noto
// Sans Arabic (server/fonts), embedded only when a document has Arabic in it: fontkit joins
// the letters, and the lines of an Arabic paragraph run right to left. Anything else is
// swapped for a near equivalent or dropped, and a document that is mostly another script
// (Hindi, say) is refused rather than handed over with its words missing.
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { readDashboard, barShare, barValue, slices, arcPath, linePoints } from './dashboardCore.js';
import { renderHtmlPdf } from './htmlPdf.js';

// <!--doc landscape--> or <!--doc portrait--> turns the page the way the agent chose: a boss
// liked a landscape form and asked for the agreement the same way, and the Lawyer could only
// say "the app decides" (2026-12-19). Without a word the table width decides, as before.
const OPEN = /^[ \t]*<!--\s*doc(?:\s+(landscape|portrait))?\s*-->[ \t]*$/im;
const CLOSE = /^[ \t]*<!--\s*\/doc\s*-->[ \t]*$/im;
// A closing line that talks to the reader rather than belonging to the document.
const OFFER = /^(want me|would you|shall i|should i|do you want|let me know|if you (?:want|need|'d like|would like)|i can also|happy to|need (?:me|any)|tell me)/i;

// Text the person typed: the request for a PDF ("convert into pdf") is not part of it, and
// each line they typed stays its own line rather than running on into a paragraph.
const ASK = /^\s*(?:please\s+)?(?:(?:convert|make|turn|export|save|change|create|put|give)\b.{0,40}\bpdf|pdf(?:\s+please)?)\W*$/i;
function ownText(text) {
  const lines = text.split('\n');
  const edge = (l) => !l.trim() || ASK.test(l);
  while (lines.length && edge(lines[0])) lines.shift();
  while (lines.length && edge(lines.at(-1))) lines.pop();
  return lines.map((l) => (l.trim() && !l.trim().startsWith('|') ? `${l.trimEnd()}  ` : l)).join('\n');
}

// The first line that is not part of a table: a reply that is only a table was titled
// "| Item | Status | Amount (AED) |".
const firstLine = (body) => (body.split('\n').find((l) => l.trim() && !l.trim().startsWith('|')) || 'Table').split(/(?<=[.!?])\s/)[0];

/**
 * The part of a reply that goes in its PDF, or null for an empty reply.
 * Returns { title, markdown, orientation } - orientation is 'landscape', 'portrait' or null. Kept in step with client/src/lib/replyDoc.js.
 */
export function documentPart(content, { own = false } = {}) {
  const text = String(content || '').replace(/\r\n/g, '\n');
  let body;
  const open = !own && OPEN.exec(text);
  const orientation = open?.[1]?.toLowerCase() || null;
  if (own) {
    body = ownText(text);
  } else if (open) {
    const rest = text.slice(open.index + open[0].length);
    const close = CLOSE.exec(rest);
    body = close ? rest.slice(0, close.index) : rest;
  } else {
    // No markers: from the first heading on when there is one, otherwise the whole reply.
    const first = /^#{1,3}[ \t]+\S/m.exec(text);
    body = first ? text.slice(first.index) : text;
    const paras = body.trimEnd().split(/\n{2,}/);
    while (paras.length > 1 && isOffer(paras.at(-1))) paras.pop();
    body = paras.join('\n\n');
  }
  body = body.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!body) return null;
  const h = /^#{1,3}[ \t]+(.+)$/m.exec(body);
  const title = clean(h ? h[1] : firstLine(body)).slice(0, 100) || 'Document';
  return { title, markdown: body, orientation };
}

function isOffer(para) {
  const p = para.trim();
  if (/^(#|\||[-*+] |\d+[.)] |>)/.test(p) || p.length > 300) return false;
  return OFFER.test(p.replace(/^[*_]+/, '')) || /\?\s*[*_]*$/.test(p);
}

// Markdown decoration off, for titles and file names.
export const clean = (s) => String(s).replace(/[*_`#]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

// A letter often carries its own date line ("19 December 2026", "Date: 19/12/2026") near the top,
// under the date already stamped below the title, so the page showed the date twice. That line
// is taken out and its date goes under the title in its place: one date, where it always sits.
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DATE_LINE = new RegExp(`^(?:date[d]?\\s*:?\\s*)?(?:\\w+day,?\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?,?\\s+\\d{4}|(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})\\.?$`, 'i');
export function takeOwnDate(blocks) {
  const i = blocks.slice(0, 3).findIndex((b) => (b.type === 'para' || b.type === 'heading') && DATE_LINE.test(clean(b.text)));
  if (i < 0) return '';
  const [b] = blocks.splice(i, 1);
  return clean(b.text).replace(/^date[d]?\s*:?\s*/i, '').replace(/\.$/, '');
}

// ---------- characters the standard fonts can draw ----------

const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const ARABIC_CHARS = '؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿';
const ARABIC = new RegExp(`[${ARABIC_CHARS}]`, 'u');
const ARABIC_RUN = new RegExp(`([${ARABIC_CHARS}]+)`, 'u');
export const hasArabic = (s) => ARABIC.test(String(s));
/** Right to left when the first letter is Arabic. */
export const isRtl = (s) => hasArabic(String(s).match(/\p{L}/u)?.[0] || '');
const drawable = (c) => {
  const n = c.codePointAt(0);
  return (n >= 0x20 && n <= 0x7e) || (n >= 0xa0 && n <= 0xff) || WIN_ANSI_EXTRA.includes(c) || ARABIC.test(c);
};
const SWAP = {
  '✓': 'v', '✔': 'v', '☑': '[x]', '✅': 'v', '✗': 'x', '✘': 'x', '❌': 'x', // no tick in the standard fonts
  '→': '->', '⇒': '=>', '←': '<-', '↔': '<->', '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~',
  '−': '-', '‐': '-', '‑': '-', '‒': '-', '―': '—', '′': "'", '″': '"',
  '▪': '•', '◦': '•', '●': '•', '○': 'o', '■': '•', '□': '[ ]', '☐': '[ ]', '★': '*', '☆': '*',
  ' ': ' ', ' ': ' ', '​': '', '‎': '', '‏': '', '️': '',
};

// Colour marks: a table row starting with one is shaded that colour, and in text the mark is
// drawn as a coloured dot. Only green existed, so a register asked for in green, yellow and pink
// came out with the yellow and pink rows plain and a "Colour" column spelling them out.
export const MARKS = {
  '🟢': { name: 'green', fill: rgb(0.83, 0.94, 0.85), dot: rgb(0.16, 0.65, 0.33) },
  '🟡': { name: 'yellow', fill: rgb(1, 0.95, 0.7), dot: rgb(0.96, 0.75, 0.05) },
  '🟠': { name: 'orange', fill: rgb(1, 0.88, 0.75), dot: rgb(0.95, 0.5, 0.1) },
  '🔴': { name: 'red', fill: rgb(0.99, 0.83, 0.83), dot: rgb(0.86, 0.2, 0.2) },
  '🩷': { name: 'pink', fill: rgb(0.99, 0.86, 0.93), dot: rgb(0.93, 0.36, 0.64) },
  '🔵': { name: 'blue', fill: rgb(0.83, 0.9, 0.99), dot: rgb(0.2, 0.45, 0.9) },
  '🟣': { name: 'purple', fill: rgb(0.91, 0.86, 0.99), dot: rgb(0.55, 0.3, 0.85) },
  '⚪': { name: 'grey', fill: rgb(0.92, 0.92, 0.93), dot: rgb(0.6, 0.6, 0.64) },
};
export const MARK_RE = new RegExp(`(${Object.keys(MARKS).join('|')})\\uFE0F?`, 'gu');
const markOf = (cells) => cells.map((c) => String(c || '').match(MARK_RE)?.[0]?.replace('\uFE0F', '')).find(Boolean);

/** Text the standard fonts can draw. `keepMarks` leaves colour marks in, for wrap() to draw as dots. */
export function sanitize(s, { keepMarks = false } = {}) {
  let out = '';
  for (const c of String(s).normalize('NFC')) {
    if (MARKS[c]) { out += keepMarks ? c : `(${MARKS[c].name})`; continue; }
    const r = SWAP[c] ?? c;
    for (const d of r) if (drawable(d) || d === '\n') out += d; // \n: a hard break, split out by wrap()
  }
  return out;
}

/** True when too much of the text is in a script the standard fonts cannot draw. */
export function unsupportedScript(markdown) {
  const letters = [...markdown].filter((c) => /\p{L}/u.test(c));
  if (!letters.length) return false;
  const lost = letters.filter((c) => !drawable(c)).length;
  return lost / letters.length > 0.05;
}

// ---------- markdown → blocks ----------

/** Lines of markdown as blocks: heading, para, list item, table, quote, code, rule. */
export function parseBlocks(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  // A line ending in two spaces or a backslash is a hard break; any other joins the next.
  const flush = () => { if (para.length) blocks.push({ type: 'para', text: para.join('').trim() }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    let m;
    if (!t) { flush(); continue; }
    if (/^(```|~~~)/.test(t)) {
      flush();
      const fence = t.slice(0, 3);
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i]);
      // A dashboard (dashboardCore.js) is drawn as its boxes and bars, not printed as JSON.
      const dashboard = /^```dashboard\b/.test(t) && readDashboard(code.join('\n'));
      blocks.push(dashboard ? { type: 'dashboard', dashboard } : { type: 'code', lines: code });
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(t))) {
      flush(); blocks.push({ type: 'heading', level: m[1].length, text: m[2] });
    } else if (/^([-*_])(\s*\1){2,}$/.test(t)) {
      flush(); blocks.push({ type: 'rule' });
    } else if (t.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
      flush();
      const row = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = row(line);
      const rows = [];
      i++;
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) rows.push(row(lines[++i]));
      blocks.push({ type: 'table', head, rows });
    } else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      flush();
      let text = m[3];
      let check = null;
      const c = /^\[([ xX])\]\s+(.*)$/.exec(text);
      if (c) { check = c[1] !== ' '; text = c[2]; }
      const depth = Math.min(3, Math.floor(m[1].replace(/\t/g, '    ').length / 2));
      blocks.push({ type: 'item', depth, marker: /\d/.test(m[2]) ? m[2].replace(')', '.') : '•', check, text });
    } else if (t.startsWith('>')) {
      flush();
      const text = t.replace(/^>\s?/, '');
      const prev = blocks.at(-1);
      if (prev?.type === 'quote' && !para.length && lines[i - 1]?.trim().startsWith('>')) prev.text += ` ${text}`;
      else blocks.push({ type: 'quote', text });
    } else if (para.length === 0 && blocks.at(-1)?.type === 'item' && /^\s{2,}/.test(line) && lines[i - 1]?.trim()) {
      blocks.at(-1).text += ` ${t}`; // a wrapped list item
    } else {
      para.push(/( {2,}|\\)$/.test(line) ? `${t.replace(/\\$/, '')}\n` : `${t} `);
    }
  }
  flush();
  return blocks;
}

const BLANK = '';

/** Inline markdown as styled runs: [{ text, bold, italic, code }]. */
export function parseInline(text) {
  const runs = [];
  const push = (t, s) => { if (t) runs.push({ text: t, ...s }); };
  // Blanks to fill in ("Name: ________") are not emphasis: set aside while the rest is read.
  const src = String(text).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/_{3,}/g, (u) => BLANK.repeat(u.length));
  const re = /(\\[\\`*_{}[\]()#+\-.!|])|(`+)([\s\S]+?)\2|(\*\*\*|___)(?=\S)([\s\S]+?)(?<=\S)\4|(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\6|(\*)(?=\S)([\s\S]+?)(?<=\S)\*|(?<![\p{L}\p{N}])_(?=\S)([\s\S]+?)(?<=\S)_(?![\p{L}\p{N}])/gu;
  const walk = (s, style) => {
    let last = 0;
    for (const m of s.matchAll(re)) {
      push(s.slice(last, m.index), style);
      if (m[1]) push(m[1].slice(1), style);
      else if (m[2]) push(m[3], { ...style, code: true });
      else if (m[4]) walk(m[5], { ...style, bold: true, italic: true });
      else if (m[6]) walk(m[7], { ...style, bold: true });
      else if (m[8]) walk(m[9], { ...style, italic: true });
      else walk(m[10], { ...style, italic: true });
      last = m.index + m[0].length;
    }
    push(s.slice(last), style);
  };
  walk(src, {});
  return runs.map((r) => ({ ...r, text: sanitize(r.text.replaceAll(BLANK, '_'), { keepMarks: true }) })).filter((r) => r.text);
}

// ---------- layout ----------

const ARABIC_FONTS = {};
const arabicFont = (weight) => (ARABIC_FONTS[weight] ??= readFileSync(new URL(`./fonts/NotoSansArabic-${weight}.ttf`, import.meta.url)));

// Brackets face the other way in right-to-left text.
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
const mirror = (t) => [...t].map((c) => MIRROR[c] ?? c).join('');
const kindOf = (seg) => (seg.dot || !seg.text.trim() ? 'n' : hasArabic(seg.text) ? 'r' : /[\p{L}\p{N}]/u.test(seg.text) ? 'l' : 'n');

/**
 * A line's words in the order they are drawn, left to right. A right-to-left line is turned
 * round, keeping English words and numbers inside it the right way; a left-to-right line
 * keeps its order, with a run of Arabic words inside it turned round.
 */
export function visualOrder(line, rtl) {
  const out = rtl ? [...line].reverse() : [...line];
  const flip = rtl ? 'l' : 'r';
  for (let i = 0; i < out.length; i++) {
    if (kindOf(out[i]) !== flip) continue;
    let end = i;
    for (let j = i + 1; j < out.length; j++) {
      const k = kindOf(out[j]);
      if (k === flip) end = j;
      else if (k !== 'n') break;
    }
    out.splice(i, end - i + 1, ...out.slice(i, end + 1).reverse());
    i = end;
  }
  return out;
}

const A4 = [595.28, 841.89];
// A table this wide turns the whole document sideways: eight columns on an upright page left
// each one a word wide, and a case table became a column of broken lines.
export const LANDSCAPE_COLUMNS = 6;
/**
 * The page size for this markdown: the orientation the agent asked for, otherwise A4 upright,
 * or on its side when a table is wide.
 */
export const pageSize = (blocks, orientation = null) => {
  const wide = orientation ? orientation === 'landscape'
    : blocks.some((b) => b.type === 'table' && Math.max(b.head.length, ...b.rows.map((r) => r.length)) >= LANDSCAPE_COLUMNS);
  return wide ? [A4[1], A4[0]] : A4;
};
const MARGIN = { x: 56, top: 60, bottom: 58 };
const INK = rgb(0.11, 0.1, 0.18);
const SOFT = rgb(0.42, 0.41, 0.5);
const ACCENT = rgb(0.36, 0.3, 0.78);
const LINE = rgb(0.84, 0.83, 0.89);
const FILL = rgb(0.95, 0.94, 0.98);

/**
 * The document as PDF bytes. `date` is the reply's time: it goes on the page and into the
 * file's metadata, so the same reply always produces the same file.
 */
export async function renderPdf({ title, markdown, date = new Date(), orientation = null }) {
  // Letters these fonts cannot draw (Hindi, Chinese, Russian…): the browser prints it instead.
  if (unsupportedScript(`${title}\n${markdown}`)) return renderHtmlPdf({ title, markdown, date, orientation });
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(sanitize(title));
  pdf.setCreator('Reem');
  pdf.setProducer('Reem');
  pdf.setCreationDate(date);
  pdf.setModificationDate(date);
  const F = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    italic: await pdf.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await pdf.embedFont(StandardFonts.HelveticaBoldOblique),
    mono: await pdf.embedFont(StandardFonts.Courier),
  };
  // pdf-lib measures a word with kerning (AT, RK… pulled together) but draws it without, so
  // "VAT" came out wider than measured and swallowed the space after it: "VATAED 350",
  // "PARKPLACE" in the RDC case pack (2026-11-07). Measure letter by letter, as it is drawn.
  for (const f of Object.values(F)) {
    const kerned = f.widthOfTextAtSize.bind(f);
    f.widthOfTextAtSize = (text, size) => [...String(text)].reduce((w, c) => w + kerned(c, size), 0);
  }
  const fontOf = (r) => (r.code ? F.mono : r.bold && r.italic ? F.boldItalic : r.bold ? F.bold : r.italic ? F.italic : F.regular);
  // Arabic is only embedded when there is some; the name is fixed so the same reply still makes the same bytes.
  let A = null;
  if (hasArabic(title) || hasArabic(markdown)) {
    pdf.registerFontkit(fontkit);
    A = {
      regular: await pdf.embedFont(arabicFont('Regular'), { subset: true, customName: 'NotoSansArabic' }),
      bold: await pdf.embedFont(arabicFont('Bold'), { subset: true, customName: 'NotoSansArabic-Bold' }),
    };
  }
  // A word as pieces, each in a font that can draw it: Arabic letters in Noto, the rest in the standard font.
  const piecesOf = (text, font) => {
    if (!A || !hasArabic(text) || font === F.mono) return [{ text, font }];
    const ar = font === F.bold || font === F.boldItalic ? A.bold : A.regular;
    return text.split(ARABIC_RUN).filter(Boolean).map((t) => (ARABIC.test(t) ? { text: t, font: ar, arabic: true } : { text: t, font }));
  };
  const widthOf = (pieces, size) => pieces.reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);
  const textWidth = (text, size, font = F.regular) => widthOf(piecesOf(text, font), size);
  // An Arabic document reads from the right: its tables run right to left too.
  const letters = [...markdown].filter((c) => /\p{L}/u.test(c));
  const docRtl = letters.filter((c) => ARABIC.test(c)).length > letters.length / 2;
  const blocks = parseBlocks(markdown);
  const SIZE = pageSize(blocks, orientation);
  const width = SIZE[0] - MARGIN.x * 2;
  let page;
  let y;

  const newPage = () => { page = pdf.addPage(SIZE); y = SIZE[1] - MARGIN.top; };
  const room = (h) => { if (y - h < MARGIN.bottom) newPage(); };

  // Runs → lines no wider than `max`, each line a list of { text, font, w }.
  const wrap = (runs, size, max, base = {}) => {
    const lines = [[]];
    let w = 0;
    const words = [];
    for (const r of runs) {
      const font = fontOf({ ...base, ...r });
      const sz = r.code ? size * 0.92 : size;
      for (const part of r.text.split(MARK_RE).flatMap((t) => (MARKS[t] ? [t] : t.split(/(\n|[^\S\n]+)/)))) {
        if (MARKS[part]) words.push({ text: part, dot: MARKS[part].dot, font, size: sz });
        else if (part) {
          const text = part === '\n' ? '\n' : /^\s+$/.test(part) ? ' ' : part;
          words.push({ text, font, pieces: piecesOf(text, font), size: sz, color: base.color });
        }
      }
    }
    for (const word of words) {
      if (word.text === '\n') {
        while (lines.at(-1).at(-1)?.text === ' ') lines.at(-1).pop();
        lines.push([]); w = 0;
        continue;
      }
      const ww = word.dot ? word.size * 1.05 : widthOf(word.pieces, word.size);
      if (word.text === ' ') {
        if (lines.at(-1).length) { lines.at(-1).push({ ...word, w: ww }); w += ww; }
        continue;
      }
      if (w + ww > max && lines.at(-1).length) {
        while (lines.at(-1).at(-1)?.text === ' ') w -= lines.at(-1).pop().w;
        lines.push([]); w = 0;
      }
      if (ww > max && !word.dot && !hasArabic(word.text)) { // a word longer than the line: break it by letters
        let chunk = '';
        for (const ch of word.text) {
          if (word.font.widthOfTextAtSize(chunk + ch, word.size) > max - w && chunk) {
            lines.at(-1).push({ ...word, text: chunk, pieces: [{ text: chunk, font: word.font }], w: word.font.widthOfTextAtSize(chunk, word.size) });
            lines.push([]); w = 0; chunk = '';
          }
          chunk += ch;
        }
        const cw = word.font.widthOfTextAtSize(chunk, word.size);
        lines.at(-1).push({ ...word, text: chunk, pieces: [{ text: chunk, font: word.font }], w: cw }); w += cw;
        continue;
      }
      lines.at(-1).push({ ...word, w: ww }); w += ww;
    }
    while (lines.at(-1).at(-1)?.text === ' ') lines.at(-1).pop();
    return lines.filter((l, i) => l.length || i === 0);
  };

  const lineWidth = (line) => line.reduce((w, seg) => w + seg.w, 0);
  // A right-to-left line is drawn against the right edge of its `max` wide space.
  const drawLine = (line, x, baseline, color = INK, { rtl = false, max = 0 } = {}) => {
    let cx = rtl ? x + max - lineWidth(line) : x;
    for (const seg of visualOrder(line, rtl)) {
      if (seg.dot) page.drawCircle({ x: cx + seg.size * 0.33, y: baseline + seg.size * 0.33, size: seg.size * 0.33, color: seg.dot });
      else if (seg.text !== ' ') {
        // An English word keeps its brackets; around Arabic they face the other way.
        const flip = rtl && kindOf(seg) !== 'l';
        let px = cx;
        for (const p of flip ? [...seg.pieces].reverse() : seg.pieces) {
          const text = flip && !p.arabic ? mirror(p.text) : p.text;
          page.drawText(text, { x: px, y: baseline, size: seg.size, font: p.font, color: seg.color || color });
          px += p.font.widthOfTextAtSize(text, seg.size);
        }
      }
      cx += seg.w;
    }
  };

  // A wrapped paragraph at x, `lead` apart, moving y down as it goes.
  const flow = (runs, { size = 10.5, x = MARGIN.x, max = width - (x - MARGIN.x), lead = size * 1.45, color = INK, base = {}, before, rtl = false } = {}) => {
    const lines = wrap(runs, size, max, base);
    lines.forEach((line, i) => {
      room(lead);
      if (i === 0 && before) before(y - size);
      drawLine(line, x, y - size, color, { rtl, max });
      y -= lead;
    });
  };
  const rtlOf = (text) => isRtl(clean(String(text || '')).replace(MARK_RE, ''));

  // ---- title block ----
  newPage();
  // The first heading is the title, drawn here.
  if (blocks[0]?.type === 'heading' && clean(blocks[0].text) === clean(title)) blocks.shift();
  const when = takeOwnDate(blocks) || date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' });
  const titleRtl = isRtl(title);
  page.drawRectangle({ x: titleRtl ? MARGIN.x + width - 36 : MARGIN.x, y: y - 3, width: 36, height: 3, color: ACCENT });
  y -= 18;
  flow([{ text: sanitize(title) }], { size: 21, lead: 26, base: { bold: true }, rtl: titleRtl });
  y -= 2;
  flow([{ text: when }], { size: 9.5, color: SOFT, rtl: titleRtl });
  y -= 6;
  page.drawLine({ start: { x: MARGIN.x, y }, end: { x: MARGIN.x + width, y }, thickness: 0.6, color: LINE });
  y -= 18;

  for (const b of blocks) {
    if (b.type === 'heading') {
      const size = b.level === 1 ? 16 : b.level === 2 ? 13.5 : b.level === 3 ? 11.5 : 10.5;
      y -= b.level <= 2 ? 10 : 6;
      room(size * 3.2); // never a heading alone at the foot of a page
      flow(parseInline(b.text), { size, lead: size * 1.35, base: { bold: true }, color: b.level <= 2 ? ACCENT : INK, rtl: rtlOf(b.text) });
      if (b.level <= 2) y -= 2;
      y -= 3;
    } else if (b.type === 'para') {
      flow(parseInline(b.text), { rtl: rtlOf(b.text) });
      y -= 6;
    } else if (b.type === 'item') {
      const indent = MARGIN.x + 6 + b.depth * 16;
      // A line starting with a colour mark (a colour key) has its dot in place of the bullet.
      const dotted = b.check === null && b.marker === '•' && new RegExp(`^\\s*${MARK_RE.source}`, 'u').test(b.text);
      const gap = dotted ? 0 : b.check !== null ? 17 : b.marker === '•' ? 11 : 17;
      // Right to left, the bullet sits at the right edge, indented from there.
      const rtl = rtlOf(b.text);
      const markFont = b.marker === '•' ? F.regular : F.bold;
      const markX = rtl ? MARGIN.x * 2 + width - indent - (b.check !== null ? 9 : markFont.widthOfTextAtSize(b.marker, 10.5)) : indent;
      flow(parseInline(b.text), {
        x: rtl ? MARGIN.x : indent + gap,
        max: width - (indent - MARGIN.x) - gap,
        rtl,
        before: (baseline) => {
          if (dotted) return;
          if (b.check !== null) {
            page.drawRectangle({ x: markX, y: baseline - 1, width: 9, height: 9, borderColor: SOFT, borderWidth: 0.8 });
            if (b.check) page.drawText('x', { x: markX + 2, y: baseline + 0.5, size: 8.5, font: F.bold, color: ACCENT });
          } else {
            page.drawText(b.marker, { x: markX, y: baseline, size: 10.5, font: markFont, color: ACCENT });
          }
        },
      });
      y -= 3;
    } else if (b.type === 'quote') {
      const top = y;
      const startPage = page;
      const rtl = rtlOf(b.text);
      flow(parseInline(b.text), { x: rtl ? MARGIN.x : MARGIN.x + 14, max: width - 14, color: SOFT, base: { italic: true }, rtl });
      if (page === startPage) page.drawRectangle({ x: rtl ? MARGIN.x + width - 4 : MARGIN.x + 2, y: y + 4, width: 2, height: top - y - 4, color: ACCENT });
      y -= 6;
    } else if (b.type === 'code') {
      for (const l of b.lines) {
        room(13);
        page.drawRectangle({ x: MARGIN.x, y: y - 13, width, height: 13, color: FILL });
        const text = sanitize(l.replace(/\t/g, '  ')).replace(new RegExp(ARABIC_RUN.source, 'gu'), '?'); // the code font has no Arabic
        let fit = text;
        while (fit && F.mono.widthOfTextAtSize(fit, 9) > width - 16) fit = fit.slice(0, -1);
        page.drawText(fit, { x: MARGIN.x + 8, y: y - 9.5, size: 9, font: F.mono, color: INK });
        y -= 13;
      }
      y -= 8;
    } else if (b.type === 'rule') {
      y -= 4;
      room(10);
      page.drawLine({ start: { x: MARGIN.x, y }, end: { x: MARGIN.x + width, y }, thickness: 0.6, color: LINE });
      y -= 12;
    } else if (b.type === 'table') {
      drawTable(b);
      y -= 10;
    } else if (b.type === 'dashboard') {
      drawDashboard(b.dashboard);
      y -= 10;
    }
  }

  // The dashboard as in the chat: the colour key, its number boxes in rows of up to four,
  // then each chart in the order the agent wrote them.
  function drawDashboard(d) {
    const mark = (name) => Object.values(MARKS).find((m) => m.name === name) || MARKS['🔵'];
    const line = (text, size, max, base = {}) => wrap([{ text: sanitize(text) }], size, max, base)[0];
    if (d.title) { y -= 4; room(40); flow([{ text: sanitize(d.title) }], { size: 12.5, base: { bold: true }, color: ACCENT, rtl: rtlOf(d.title) }); }
    if (d.subtitle) flow([{ text: sanitize(d.subtitle) }], { size: 9, color: SOFT, rtl: rtlOf(d.subtitle) });
    if (d.title || d.subtitle) y -= 4;
    // The colour key goes under the title, where it is never left alone on a page of its own.
    // Each colour has its own label and a wide gap before the next, so a dot is never read
    // as belonging to the word before it.
    if (d.legend.length) {
      y -= 4;
      const size = 9;
      room(15);
      let x = MARGIN.x;
      for (const l of d.legend) {
        const text = line(l.label, size, width - 14);
        const w = 12 + lineWidth(text);
        if (x > MARGIN.x && x + w > MARGIN.x + width) { y -= 15; room(15); x = MARGIN.x; }
        page.drawCircle({ x: x + 3.5, y: y - size + 3, size: 3.5, color: mark(l.color).dot });
        drawLine(text, x + 12, y - size, SOFT);
        x += w + 18;
      }
      y -= 19;
    }
    const gap = 8;
    for (let r = 0; r < d.tiles.length; r += 4) {
      const row = d.tiles.slice(r, r + 4);
      const cols = Math.min(4, d.tiles.length);
      const w = (width - gap * (cols - 1)) / cols;
      const h = row.some((t) => t.note) ? 54 : 44;
      room(h + gap);
      row.forEach((t, i) => {
        const x = MARGIN.x + i * (w + gap);
        page.drawRectangle({ x, y: y - h, width: w, height: h, color: FILL });
        if (t.color) page.drawRectangle({ x, y: y - h, width: 3, height: h, color: mark(t.color).dot });
        drawLine(line(t.label, 8, w - 16), x + 9, y - 13, SOFT);
        drawLine(line(t.value, 15, w - 16, { bold: true }), x + 9, y - 32, INK);
        if (t.note) drawLine(line(t.note, 7.5, w - 16), x + 9, y - 45, SOFT);
      });
      y -= h + gap;
    }
    for (const c of d.charts) {
      y -= 4;
      if (c.title) { room(60); flow([{ text: sanitize(c.title) }], { size: 10.5, base: { bold: true }, rtl: rtlOf(c.title) }); }
      const size = 8.5;
      if (c.type === 'donut') {
        // The ring on the left, and each slice's colour, name, number and share beside it.
        const parts = slices(c).filter((p) => p.share > 0);
        const r = 34, h = Math.max(2 * r + 18, parts.length * 15 + 6);
        room(h);
        const cx = MARGIN.x + r + 9, cy = y - r - 9;
        for (const p of parts) page.drawSvgPath(arcPath(0, 0, r, p.from + 0.004, p.to - 0.004), { x: cx, y: cy, borderColor: mark(p.color).dot, borderWidth: 13 });
        const total = c.items.reduce((t, i) => t + i.value, 0).toLocaleString('en-US', { maximumFractionDigits: 1 });
        page.drawText(total, { x: cx - F.bold.widthOfTextAtSize(total, 13) / 2, y: cy - 4, size: 13, font: F.bold, color: INK });
        let ly = y - 4;
        for (const p of parts) {
          const x = MARGIN.x + 2 * r + 36;
          page.drawCircle({ x: x + 3.5, y: ly - size + 3, size: 3.5, color: mark(p.color).dot });
          drawLine(line(`${p.label}   ${barValue(c, p)} · ${Math.round(p.share * 100)}%`, size, width - (x - MARGIN.x) - 14), x + 12, ly - size, INK);
          ly -= 15;
        }
        y -= h;
      } else if (c.type === 'line') {
        // The trend as a line over light guide lines, with the first and last labels under it.
        const h = 90;
        room(h + 18);
        const pts = linePoints(c, width - 12, h - 10);
        for (const f of [0, 0.5, 1]) page.drawLine({ start: { x: MARGIN.x, y: y - 5 - (h - 10) * f }, end: { x: MARGIN.x + width, y: y - 5 - (h - 10) * f }, thickness: 0.4, color: LINE });
        page.drawSvgPath(pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '), { x: MARGIN.x + 6, y: y - 5, borderColor: mark(c.color).dot, borderWidth: 1.8 });
        for (const p of pts) page.drawCircle({ x: MARGIN.x + 6 + p.x, y: y - 5 - p.y, size: 2, color: mark(c.color).dot });
        y -= h;
        const first = line(`${pts[0].label}: ${barValue(c, pts[0])}`, size, width / 2 - 6);
        const last = line(`${pts.at(-1).label}: ${barValue(c, pts.at(-1))}`, size, width / 2 - 6);
        drawLine(first, MARGIN.x, y - size, SOFT);
        drawLine(last, MARGIN.x + width - lineWidth(last), y - size, SOFT);
        y -= 16;
      } else if (c.type === 'gauge') {
        // Up to four gauges a row: a three-quarter ring, the share in the middle, the name under it.
        const per = 4, w = width / per, r = 26;
        for (let k = 0; k < c.items.length; k += per) {
          room(2 * r + 34);
          c.items.slice(k, k + per).forEach((g, j) => {
            const cx = MARGIN.x + w * j + w / 2, cy = y - r - 6;
            const share = Math.min(1, g.value / g.max);
            page.drawSvgPath(arcPath(0, 0, r, -0.375, 0.375), { x: cx, y: cy, borderColor: LINE, borderWidth: 7 });
            if (share > 0) page.drawSvgPath(arcPath(0, 0, r, -0.375, -0.375 + 0.75 * share), { x: cx, y: cy, borderColor: mark(g.color).dot, borderWidth: 7 });
            const pct = `${Math.round(share * 100)}%`;
            page.drawText(pct, { x: cx - F.bold.widthOfTextAtSize(pct, 12) / 2, y: cy - 4, size: 12, font: F.bold, color: INK });
            const name = line(g.label, size, w - 8);
            drawLine(name, cx - lineWidth(name) / 2, cy - r - 8, INK);
            const of = line(`${g.value.toLocaleString('en-US')} of ${g.max.toLocaleString('en-US')}`, 7.5, w - 8);
            drawLine(of, cx - lineWidth(of) / 2, cy - r - 19, SOFT);
          });
          y -= 2 * r + 34;
        }
      } else if (c.type === 'timeline') {
        // Down the page in date order: a dot on a line, the date, then what happens.
        for (const t of c.items) {
          const text = wrap([{ text: sanitize(t.label) }], 9.5, width - 110);
          const h = text.length * 13 + (t.note ? 12 : 0) + 8;
          room(h);
          page.drawLine({ start: { x: MARGIN.x + 4, y }, end: { x: MARGIN.x + 4, y: y - h }, thickness: 0.8, color: LINE });
          page.drawCircle({ x: MARGIN.x + 4, y: y - 8, size: 3.5, color: mark(t.color).dot });
          if (t.date) drawLine(line(t.date, size, 80, { bold: true }), MARGIN.x + 14, y - 11, mark(t.color).dot);
          text.forEach((l, i) => drawLine(l, MARGIN.x + 100, y - 11 - i * 13, INK));
          if (t.note) drawLine(line(t.note, 8, width - 110), MARGIN.x + 100, y - 11 - text.length * 13, SOFT);
          y -= h;
        }
      } else {
        const labelW = Math.min(width * 0.38, Math.max(...c.items.map((b) => textWidth(sanitize(b.label), size))) + 10);
        const valueW = Math.max(...c.items.map((b) => textWidth(sanitize(barValue(c, b)), size))) + 10;
        const barMax = width - labelW - valueW;
        for (const b of c.items) {
          room(17);
          drawLine(line(b.label, size, labelW - 10), MARGIN.x, y - 11, INK);
          const bw = Math.max(2, barShare(c, b) * barMax);
          page.drawRectangle({ x: MARGIN.x + labelW, y: y - 13, width: bw, height: 10, color: mark(b.color).dot });
          drawLine(line(barValue(c, b), size, valueW), MARGIN.x + labelW + bw + 5, y - 11, SOFT);
          y -= 17;
        }
      }
    }

  }

  function drawTable(table) {
    const cols = Math.max(table.head.length, ...table.rows.map((r) => r.length));
    // Right to left, the first column is the one on the right.
    const order = (r) => { const full = Array.from({ length: cols }, (_, i) => r[i] ?? ''); return docRtl ? full.reverse() : full; };
    const head = order(table.head);
    const rows = table.rows.map(order);
    const size = cols > 4 ? 8.5 : 9.5;
    const pad = 5;
    // A colour mark shades its row and is not printed in the cell.
    const unmark = (c) => String(c || '').replace(new RegExp(`${MARK_RE.source}\\s*`, 'gu'), '');
    const plain = (c) => sanitize(clean(unmark(c)));
    // Column widths by how much each holds, with a floor so no column collapses.
    const want = Array.from({ length: cols }, (_, i) => Math.max(
      textWidth(plain(head[i]), size, F.bold),
      ...rows.map((r) => Math.min(textWidth(plain(r[i]), size), 220)),
    ) + pad * 2);
    const floor = Math.min(60, width / cols);
    const total = want.reduce((a, b) => a + b, 0);
    let widths = want.map((w) => Math.max(floor, (w / total) * width));
    const sum = widths.reduce((a, b) => a + b, 0);
    widths = widths.map((w) => (w / sum) * width);
    // No column narrower than its longest word, so "204/2024/1667" is never split across
    // lines: the room comes from the columns with the most to spare.
    const longest = Array.from({ length: cols }, (_, i) => Math.max(0, ...[head[i], ...rows.map((r) => r[i])]
      .flatMap((c) => plain(c).split(/\s+/)).map((w) => textWidth(w, size, F.bold))) + pad * 2 + 1);
    const short = widths.map((w, i) => Math.max(0, Math.min(longest[i], width / 3) - w));
    const need = short.reduce((a, b) => a + b, 0);
    const spare = widths.map((w, i) => (short[i] ? 0 : Math.max(0, w - longest[i])));
    const free = spare.reduce((a, b) => a + b, 0);
    if (need > 0 && free >= need) widths = widths.map((w, i) => w + short[i] - (spare[i] / free) * need);
    const lead = size * 1.35;

    const drawRow = (cells, header) => {
      const wrapped = widths.map((w, i) => wrap(parseInline(unmark(cells[i])), size, w - pad * 2, header ? { bold: true } : {}));
      const h = Math.max(...wrapped.map((l) => l.length)) * lead + pad * 2;
      if (y - h < MARGIN.bottom) { newPage(); if (!header) drawRow(head, true); }
      if (header) page.drawRectangle({ x: MARGIN.x, y: y - h, width, height: h, color: FILL });
      else if (markOf(cells)) {
        const m = MARKS[markOf(cells)];
        page.drawRectangle({ x: MARGIN.x, y: y - h, width, height: h, color: m.fill });
        page.drawRectangle({ x: docRtl ? MARGIN.x + width - 3 : MARGIN.x, y: y - h, width: 3, height: h, color: m.dot });
      }
      let x = MARGIN.x;
      wrapped.forEach((lines, i) => {
        const rtl = rtlOf(unmark(cells[i]));
        lines.forEach((line, j) => drawLine(line, x + pad, y - pad - size - j * lead + 1.5, INK, { rtl, max: widths[i] - pad * 2 }));
        x += widths[i];
      });
      page.drawLine({ start: { x: MARGIN.x, y: y - h }, end: { x: MARGIN.x + width, y: y - h }, thickness: header ? 0.8 : 0.5, color: header ? SOFT : LINE });
      y -= h;
    };
    room(size * 5);
    drawRow(head, true);
    for (const r of rows) drawRow(r, false);
  }

  // ---- footer on every page ----
  const pages = pdf.getPages();
  const foot = wrap([{ text: sanitize(title).slice(0, 80) }], 8, width * 0.7)[0];
  pages.forEach((p, i) => {
    page = p;
    p.drawLine({ start: { x: MARGIN.x, y: 44 }, end: { x: MARGIN.x + width, y: 44 }, thickness: 0.5, color: LINE });
    drawLine(foot, MARGIN.x, 30, SOFT, { rtl: titleRtl, max: width });
    const n = `Page ${i + 1} of ${pages.length}`;
    p.drawText(n, { x: titleRtl ? MARGIN.x : MARGIN.x + width - F.regular.widthOfTextAtSize(n, 8), y: 30, size: 8, font: F.regular, color: SOFT });
  });

  return pdf.save();
}

// Letters, digits and a few separators, so the name survives every phone's file system.
export const pdfName = (title) => `${clean(title).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Document'}.pdf`;
