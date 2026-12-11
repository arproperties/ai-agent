import { drawStroke, PAPER, W } from '../components/DiaryPad';

// Downloads for the Drawing page: the drawing as a picture (PNG) or a one-page PDF, made
// here on the phone. Both are cropped to what was drawn, on the pad's paper colour.

const SCALE = 2; // 2 pixels per sheet unit: a full-width drawing comes out 2000 px wide
const PAD = 40;

/** The drawing on a canvas, cropped to its lines with a margin. Null when nothing is drawn. */
function render(drawing) {
  const strokes = drawing?.strokes || [];
  if (!strokes.length) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of strokes) {
    const r = s.s || 4; // a thick line reaches past its centre
    for (let i = 0; i < s.p.length; i += 3) {
      x0 = Math.min(x0, s.p[i] - r); x1 = Math.max(x1, s.p[i] + r);
      y0 = Math.min(y0, s.p[i + 1] - r); y1 = Math.max(y1, s.p[i + 1] + r);
    }
  }
  x0 = Math.max(0, x0 - PAD); y0 = Math.max(0, y0 - PAD);
  x1 = Math.min(W, x1 + PAD); y1 += PAD;
  // Never a sliver: a single line still gets a card-sized sheet around it.
  const bw = Math.max(x1 - x0, 400);
  const bh = Math.max(y1 - y0, 300);
  const c = document.createElement('canvas');
  c.width = Math.round(bw * SCALE);
  c.height = Math.round(bh * SCALE);
  const ctx = c.getContext('2d');
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(-x0 * SCALE, -y0 * SCALE);
  for (const s of strokes) drawStroke(ctx, s, SCALE);
  return c;
}

const fileName = (title, ext) => `${String(title || 'Drawing').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Drawing'}.${ext}`;

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const blobOf = (canvas, type, quality) => new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('The picture could not be made'))), type, quality));

export async function downloadPng(drawing, title) {
  const c = render(drawing);
  if (c) save(await blobOf(c, 'image/png'), fileName(title, 'png'));
}

/**
 * A one-page A4 PDF with the drawing in the middle, written by hand: a PDF that holds one
 * JPEG needs only five small objects, so no PDF library is loaded for it. The page turns
 * sideways when the drawing is wider than tall.
 */
export async function downloadPdf(drawing, title) {
  const c = render(drawing);
  if (!c) return;
  const jpg = new Uint8Array(await (await blobOf(c, 'image/jpeg', 0.92)).arrayBuffer());
  const [iw, ih] = [c.width, c.height];
  const [pw, ph] = iw > ih ? [842, 595] : [595, 842];
  const m = 36;
  const k = Math.min((pw - 2 * m) / iw, (ph - 2 * m) / ih);
  const [w, h] = [iw * k, ih * k];
  const [x, y] = [(pw - w) / 2, (ph - h) / 2];
  const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;

  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const put = (v) => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); length += b.length; };
  const obj = (n, body) => { offsets[n] = length; put(`${n} 0 obj\n${body}\nendobj\n`); };

  put('%PDF-1.4\n');
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = length;
  put(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
  put(jpg);
  put('\nendstream\nendobj\n');
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = length;
  put(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  save(new Blob(parts, { type: 'application/pdf' }), fileName(title, 'pdf'));
}
