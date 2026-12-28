import { claude } from './ai.js';
import { ADVISOR_MODEL } from './config.js';
import { claudeCost } from './billing.js';
import { looseJson } from './files.js';

// Reading a floor plan for what is on it: the rooms with their sizes, the doors and windows
// by their tags, the toilets and basins, stairs, lifts and parking.
//
// A plan's labels are tiny and usually drawn as lines, not text, so the PDF's text layer has
// almost none of them, and a picture of the whole sheet is too small to read them. So each
// page is cut into zoomed-in pieces that overlap a little, and each piece is read on its own.
// Every piece says where in it each thing sits; a thing is kept only from the piece whose
// middle part (its "core", without the overlap) holds it, so nothing is counted twice.
// Plain code then adds everything up: the model never does the sums.

const MODEL = ADVISOR_MODEL; // small labels on a busy sheet need a good eye
const TILE_PX = 1072; // ~1.15 megapixels: the largest a picture goes to the model without being shrunk
const CORE_PT = 440; // the part of a piece that counts, in PDF points; the rest is overlap
const OVERLAP_PT = 48;
const OVERVIEW_PX = 1500;
const MIN_INK = 0.004; // a piece with less ink than this is empty paper: not sent
const PARALLEL = 4;
export const MAX_PAGES = 8;
export const KINDS = ['room', 'door', 'window', 'wc', 'basin', 'urinal', 'shower', 'sink', 'stair', 'lift', 'parking'];
const KIND_NAME = { wc: 'WCs', basin: 'Basins', urinal: 'Urinals', shower: 'Showers', sink: 'Sinks', stair: 'Stairs', lift: 'Lifts', parking: 'Car parking spaces' };

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 && n < 500 ? Math.round(n * 100) / 100 : null;
};
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

let mupdfLib = null;
const mupdf = async () => (mupdfLib ??= await import('mupdf'));

/** Number of pages, and the open document. */
export async function openDrawing(buffer, mime = 'application/pdf') {
  const m = await mupdf();
  const doc = m.Document.openDocument(buffer, mime); // a photo or scan of a plan opens as a one-page document
  return { m, doc, pages: doc.countPages() };
}

const inkOf = (pix) => {
  const s = pix.getPixels(); const n = pix.getNumberOfComponents();
  let dark = 0; let total = 0;
  for (let i = 0; i < s.length; i += n * 7) { total++; if (s[i] < 200 || s[i + 1] < 200 || s[i + 2] < 200) dark++; }
  return total ? dark / total : 0;
};

function render(m, page, box, px) {
  const [x0, y0, x1, y1] = box;
  const k = px / Math.max(x1 - x0, y1 - y0);
  const w = Math.max(1, Math.round((x1 - x0) * k)); const h = Math.max(1, Math.round((y1 - y0) * k));
  const pix = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  pix.clear(255);
  const dev = new m.DrawDevice(m.Matrix.concat(m.Matrix.translate(-x0, -y0), m.Matrix.scale(k, k)), pix);
  page.run(dev, m.Matrix.identity);
  dev.close();
  return pix;
}

/** The pieces of one page: each with its picture, its box and its core, in PDF points. */
export function piecesOf(m, page) {
  const [bx0, by0, bx1, by1] = page.getBounds();
  const cols = Math.max(1, Math.ceil((bx1 - bx0) / CORE_PT));
  const rows = Math.max(1, Math.ceil((by1 - by0) / CORE_PT));
  const cw = (bx1 - bx0) / cols; const ch = (by1 - by0) / rows;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const core = [bx0 + c * cw, by0 + r * ch, bx0 + (c + 1) * cw, by0 + (r + 1) * ch];
      const box = [Math.max(bx0, core[0] - OVERLAP_PT), Math.max(by0, core[1] - OVERLAP_PT), Math.min(bx1, core[2] + OVERLAP_PT), Math.min(by1, core[3] + OVERLAP_PT)];
      const pix = render(m, page, box, TILE_PX);
      if (inkOf(pix) < MIN_INK) continue;
      out.push({ r, c, core, box, png: Buffer.from(pix.asPNG()) });
    }
  }
  return { pieces: out, cols, rows };
}

const OVERVIEW = 'You look at one sheet of a building drawing set. Reply with only JSON: ' +
  '{"plan": true if this sheet is a floor plan (a basement, ground, typical, upper floor or roof plan of the building) else false, ' +
  '"title": "the drawing title as written", "floor": "which floor, short (Basement, Ground floor, First floor, Roof…)", "scale": "as written, or null", ' +
  '"notes": ["only numbers worth knowing that are written as text on the sheet: total parking, areas, number of students, levels; each one short, exactly as written"]}';

const PIECE = 'This picture is one zoomed-in piece of a floor plan sheet; the pieces around it are read separately. ' +
  'List every one of these you can see in it, including ones cut off at the edges:\n' +
  '- room: one per indoor room NAME written on the plan (label = the name as written, e.g. "CLASSROOM 30 STUDENTS", "BOYS REST ROOMS"; ' +
  'w and l = that room\'s own two dimensions in metres when they are written inside it, else null; never a corridor width or a dimension of the room next door). ' +
  'Not outdoor areas (play ground, paved area, parking area, road, landscape).\n' +
  '- door: one per door drawn: each door leaf shows as a quarter-circle swing arc; a double door (two arcs meeting) is ONE door, a sliding or rolling door counts too. ' +
  'label = its tag (e.g. "D01") only when you can read it, else null. Look carefully: doors are small and there are many.\n' +
  '- window: one per window tag you can read (label = the tag, e.g. "W03").\n' +
  '- wc: one per toilet bowl drawn; basin: one per wash basin; urinal, shower, sink: one per fixture drawn.\n' +
  '- stair: one per staircase (a whole staircase once, not each flight; label = as written, e.g. "STAIR-3").\n' +
  '- lift: one per lift car (the box with a cross inside), not a lift lobby label.\n' +
  '- parking: one per drawn car or bus parking space.\n' +
  'x and y: where the item\'s middle is in this picture, 0 to 1 from the left and from the top.\n' +
  'Never guess a name, tag or number you cannot read; ignore the title block, stamps and general notes. ' +
  'Reply with only JSON: {"items": [{"kind": "room|door|window|wc|basin|urinal|shower|sink|stair|lift|parking", "label": "...", "w": null, "l": null, "x": 0.5, "y": 0.5}]}';

const pngBlock = (png) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } });

/**
 * Reads one page. spend(cost) is told what each call cost and may throw to stop (a limit).
 * Returns { page, plan, title, floor, scale, notes, items, pieces } or { page, plan: false, title }.
 */
export async function readPage(doc, m, index, { ai = claude, spend = () => {}, onPiece = () => {} } = {}) {
  const page = doc.loadPage(index);
  const call = async (system, content, maxTokens) => {
    const res = await ai.messages.create({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }, { timeout: 120_000, maxRetries: 2 });
    await spend(claudeCost(res.model || MODEL, res.usage || {}));
    const out = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    try { return looseJson(out); } catch { return null; }
  };
  const overview = (await call(OVERVIEW, [pngBlock(Buffer.from(render(m, page, page.getBounds(), OVERVIEW_PX).asPNG())), { type: 'text', text: 'What is this sheet?' }], 1500)) || {};
  const head = { page: index + 1, title: clean(overview.title, 120), floor: clean(overview.floor, 60), scale: clean(overview.scale, 30) || null };
  if (overview.plan === false) return { ...head, plan: false };
  const { pieces } = piecesOf(m, page);
  const items = [];
  let done = 0;
  const queue = [...pieces];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const got = await call(PIECE, [pngBlock(p.png), { type: 'text', text: `Piece ${p.r + 1}-${p.c + 1}.` }], 6000);
      items.push(...keptFrom(got?.items, p).map((i) => ({ ...i, piece: `${p.r}-${p.c}` })));
      onPiece(++done, pieces.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, pieces.length) }, worker));
  return { ...head, plan: true, items: mergeAcross(items), notes: (Array.isArray(overview.notes) ? overview.notes : []).map((n) => clean(n, 160)).filter(Boolean).slice(0, 20), pieces: pieces.length };
}

/** The items of one piece that sit in its core, cleaned, with their place on the page. */
export function keptFrom(raw, piece) {
  const [x0, y0, x1, y1] = piece.box;
  const [c0, d0, c1, d1] = piece.core;
  const out = [];
  for (const it of Array.isArray(raw) ? raw : []) {
    const kind = String(it?.kind || '').toLowerCase();
    if (!KINDS.includes(kind)) continue;
    const fx = Number(it.x); const fy = Number(it.y);
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue;
    const px = x0 + Math.min(Math.max(fx, 0), 1) * (x1 - x0);
    const py = y0 + Math.min(Math.max(fy, 0), 1) * (y1 - y0);
    // The core's right and bottom edges belong to the next piece, so a thing on the line is kept once.
    if (px < c0 || px >= c1 || py < d0 || py >= d1) continue;
    const item = { kind, label: clean(it.label, 80) || null, x: Math.round(px), y: Math.round(py) };
    if (kind === 'room') { item.w = num(it.w); item.l = num(it.l); }
    out.push(item);
  }
  return out;
}

// How far apart (PDF points; 1:100 on an A0 sheet is about 28 points a metre) two of the same
// thing read from neighbouring pieces may be and still be one thing. A big thing cut by a piece's
// edge (a staircase, a long parking bay) is seen in both, each guessing its middle from the part it sees.
const SAME_WITHIN = { door: 18, window: 18, wc: 14, basin: 14, urinal: 12, shower: 18, sink: 14, stair: 140, lift: 50, parking: 60, room: 90 };
const sameName = (a, b) => String(a || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === String(b || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** One thing seen from two pieces becomes one: same kind, from a different piece, close enough, names that agree. */
export function mergeAcross(items) {
  const out = [];
  for (const it of items) {
    // A thing at a corner can be seen from up to four pieces, but never twice from the same one.
    const twin = out.find((o) => o.kind === it.kind && !o.pieces.has(it.piece)
      && Math.hypot(o.x - it.x, o.y - it.y) <= (SAME_WITHIN[it.kind] || 0)
      && (it.kind === 'room' ? sameName(o.label, it.label) : (!o.label || !it.label || sameName(o.label, it.label))));
    if (!twin) { out.push({ ...it, pieces: new Set([it.piece]) }); continue; }
    twin.pieces.add(it.piece);
    twin.label ||= it.label;
    if (it.kind === 'room') { twin.w ??= it.w; twin.l ??= it.l; }
  }
  return out.map(({ pieces, piece, ...i }) => i);
}

const tagOrder = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/** One page's reading added up: rooms (with areas), doors and windows by tag, fixture counts. */
export function pageSummary(p) {
  const rooms = p.items.filter((i) => i.kind === 'room').map((i) => ({
    name: i.label || 'Room', w: i.w ?? null, l: i.l ?? null, area: i.w && i.l ? Math.round(i.w * i.l * 100) / 100 : null,
  })).sort((a, b) => a.name.localeCompare(b.name));
  const byTag = (kind) => {
    const m = new Map();
    for (const i of p.items.filter((x) => x.kind === kind)) m.set(i.label || 'no tag', (m.get(i.label || 'no tag') || 0) + 1);
    return [...m.entries()].sort((a, b) => tagOrder(a[0], b[0])).map(([tag, count]) => ({ tag, count }));
  };
  const counts = {};
  for (const k of Object.keys(KIND_NAME)) counts[k] = p.items.filter((i) => i.kind === k).length;
  return {
    page: p.page, floor: p.floor || p.title || `Page ${p.page}`, title: p.title, scale: p.scale, notes: p.notes || [],
    rooms, room_area: Math.round(rooms.reduce((s, r) => s + (r.area || 0), 0) * 100) / 100,
    doors: byTag('door'), door_count: p.items.filter((i) => i.kind === 'door').length,
    windows: byTag('window'), window_count: p.items.filter((i) => i.kind === 'window').length,
    counts,
  };
}

/** A reading as a short markdown report for the chat: per floor, then the whole file. */
export function readingMarkdown(name, floors) {
  if (!floors.length) return `No floor plans were found in ${name}.`;
  const out = [`**${name}**: what Reem read off the drawing. Sizes are as written on it; areas and totals are worked out from them. Check anything important against the drawing.`];
  for (const f of floors) {
    out.push(`\n### ${f.floor}${f.scale ? ` (scale ${f.scale})` : ''}`);
    if (f.rooms.length) {
      // Rooms with the same name are one line: 6 classrooms read as one row, with each size.
      const groups = new Map();
      for (const r of f.rooms) {
        const key = r.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
        const g = groups.get(key) || { name: r.name, count: 0, sizes: [], area: 0 };
        g.count++;
        if (r.w && r.l) { g.sizes.push(`${r.w} × ${r.l}`); g.area += r.area; }
        groups.set(key, g);
      }
      out.push('| Room | How many | Sizes (m) | Area (m²) |', '|---|---|---|---|');
      for (const g of groups.values()) out.push(`| ${g.name} | ${g.count} | ${g.sizes.join(', ') || '—'} | ${g.area ? Math.round(g.area * 100) / 100 : '—'} |`);
      out.push(`Rooms: ${f.rooms.length}${f.room_area ? `; area of the rooms with both sizes written: ${f.room_area} m²` : ''}.`);
    }
    if (f.door_count) out.push(`Doors: ${f.door_count} (${f.doors.map((d) => `${d.tag} × ${d.count}`).join(', ')}).`);
    if (f.window_count) out.push(`Windows: ${f.window_count} (${f.windows.map((d) => `${d.tag} × ${d.count}`).join(', ')}).`);
    const fx = Object.entries(f.counts).filter(([, n]) => n).map(([k, n]) => `${KIND_NAME[k]} ${n}`);
    if (fx.length) out.push(`${fx.join(', ')}.`);
    if (f.notes.length) out.push(`Written on the sheet: ${f.notes.join('; ')}.`);
  }
  if (floors.length > 1) {
    const sum = (fn) => floors.reduce((s, f) => s + fn(f), 0);
    const fx = Object.keys(KIND_NAME).map((k) => [k, sum((f) => f.counts[k])]).filter(([, n]) => n).map(([k, n]) => `${KIND_NAME[k]} ${n}`);
    out.push(`\n### All floors\nRooms ${sum((f) => f.rooms.length)}, doors ${sum((f) => f.door_count)}, windows ${sum((f) => f.window_count)}${fx.length ? `, ${fx.join(', ')}` : ''}.`);
  }
  return out.join('\n');
}
