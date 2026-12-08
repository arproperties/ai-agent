// A PDF's text layer and whether it has to be read as pictures. No database and no Claude, so
// it can run in a worker thread (dropboxCount.js) as well as in the server.

/**
 * Arabic stored as display shapes in visual order, the way Dubai Courts and other court
 * systems write their PDFs. The text layer is there, but read out it comes back with the
 * letters reversed and split apart, and an agent working from it misreads names, figures
 * and orders. Ordinary Arabic text uses the base letters; these use the presentation forms.
 */
export function scrambledArabic(text) {
  const forms = (text.match(/[\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
  return forms >= 100 && forms >= 0.3 * (forms + arabic);
}

/**
 * A PDF's own text and page count, and whether Claude has to read its pages instead: a scan
 * is page images with little or no text layer, and a court PDF carries one that reads out
 * jumbled. Local and free - nothing is sent anywhere to decide.
 */
export async function pdfTextLayer(buffer) {
  const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  const { text } = await pdfText(pdf, { mergePages: true });
  const scanned = text.replace(/\s+/g, '').length < 40 * pdf.numPages;
  const scrambled = !scanned && scrambledArabic(text);
  // A broken comment must never stop the page text being read.
  const markup = await pdfMarkup(pdf).catch(() => '');
  return { text, markup, pages: pdf.numPages, readPages: scanned || scrambled, why: scanned ? 'scanned' : scrambled ? 'court Arabic' : null };
}

// Comments and marks people put on a PDF (Acrobat or Preview notes, strike-outs, highlights)
// are stored apart from the page text, so a plain text read never sees them. A contract sent
// back "with our comments" carried every change that way, and was read as unchanged.
const NOTE_KINDS = { FreeText: 'Note written on the page', Text: 'Comment', Caret: 'Insertion mark' };
const MARK_KINDS = { StrikeOut: 'Struck out', Highlight: 'Highlighted', Underline: 'Underlined', Squiggly: 'Underlined' };
const DRAWN_KINDS = new Set(['Ink', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Stamp']);

const said = (a) => String(a.contentsObj?.str ?? a.contents ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim();

// The words under a strike-out or highlight. Each quad is one marked strip of a line. pdf.js
// gives text as runs, not letters, so a run's words are spread across its width and a word
// counts when most of it sits inside the strip. A word drawn twice at the same spot (some
// PDFs fake bold that way) is taken once.
function markedText(quads, items) {
  const parts = [];
  for (let i = 0; i + 7 < quads.length; i += 8) {
    const xs = [quads[i], quads[i + 2], quads[i + 4], quads[i + 6]];
    const ys = [quads[i + 1], quads[i + 3], quads[i + 5], quads[i + 7]];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const words = new Map();
    let letters = ''; // for a strike over part of a word ("1,000" → "1,500"), when no whole word fits
    for (const it of items) {
      const [, , , , x, y] = it.transform;
      // y is the baseline; the middle of the letters is about a third of their height above it.
      // Strips of a multi-line strike touch each other, so the middle decides the line.
      const mid = y + (it.height || y1 - y0) * 0.3;
      if (!it.str?.trim() || mid < y0 || mid > y1) continue;
      const step = it.width / it.str.length;
      for (let c = 0; c < it.str.length; c++) {
        const at = x + step * (c + 0.5);
        if (at >= x0 && at <= x1) letters += it.str[c];
      }
      for (const m of it.str.matchAll(/\S+/g)) {
        const a = x + step * m.index;
        const b = a + step * m[0].length;
        if (Math.min(b, x1) - Math.max(a, x0) < 0.5 * (b - a)) continue;
        const key = `${Math.round(a / 3)}:${m[0]}`;
        if (!words.has(key)) words.set(key, { a, w: m[0] });
      }
    }
    const line = [...words.values()].sort((p, q) => p.a - q.a).map((v) => v.w).join(' ') || letters.trim();
    if (line) parts.push(line);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Every comment and mark on the PDF as plain lines, page by page, or '' when there are none.
 * Drawn marks (lines, boxes, stamps, pen) have no words, so they are counted, so a reader
 * knows they are there and can open the PDF to see them.
 */
export async function pdfMarkup(pdf) {
  const pages = [];
  let marks = 0;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const found = (await page.getAnnotations()).filter((a) => NOTE_KINDS[a.subtype] || MARK_KINDS[a.subtype] || DRAWN_KINDS.has(a.subtype));
    if (!found.length) continue;
    // Top of the page first, then left to right, so notes sit next to the lines they change.
    found.sort((a, b) => (b.rect?.[3] ?? 0) - (a.rect?.[3] ?? 0) || (a.rect?.[0] ?? 0) - (b.rect?.[0] ?? 0));
    const items = found.some((a) => MARK_KINDS[a.subtype]) ? (await page.getTextContent()).items : [];
    const lines = [];
    let drawn = 0;
    for (const a of found) {
      const who = a.titleObj?.str || a.title || '';
      const by = who && !/^user$/i.test(who) ? ` (by ${who})` : '';
      if (DRAWN_KINDS.has(a.subtype)) { drawn++; continue; }
      if (NOTE_KINDS[a.subtype]) {
        const text = said(a);
        if (text) lines.push(`- ${NOTE_KINDS[a.subtype]}${by}: "${text}"`);
        continue;
      }
      const text = a.quadPoints ? markedText(Array.from(a.quadPoints), items) : '';
      const note = said(a);
      lines.push(`- ${MARK_KINDS[a.subtype]}${by}: ${text ? `"${text}"` : '(the marked words could not be read)'}${note ? ` - comment: "${note}"` : ''}`);
    }
    if (drawn) lines.push(`- ${drawn} drawn mark${drawn > 1 ? 's' : ''} (lines, boxes, pen or stamps) with no words: open the PDF to see ${drawn > 1 ? 'them' : 'it'}`);
    if (lines.length) { marks += lines.length; pages.push(`Page ${p}:\n${lines.join('\n')}`); }
  }
  if (!pages.length) return '';
  return `\n\n--- Comments and markup on this PDF (added on top of the printed text; strike-outs mean the words are deleted) ---\n${pages.join('\n\n')}\n--- End of comments and markup ---`;
}

/** A short line for the top of the text, so the markup is not missed when the text is long. */
export const markupNotice = (markup) => (markup
  ? `[This PDF has comments and markup (notes, strike-outs or highlights) added on top of the printed text. They are listed at the end and are part of what the sender is saying.]\n\n`
  : '');
