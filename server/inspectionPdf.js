import { readFileSync } from 'node:fs';
import { usDate } from './usFormat.js';
import { CELLS, roomOf, lineOf } from './inspectionForm.js';

// An inspection on paper. The lease package ends with the Inventory and Condition Form: what the
// inspections found is written in its boxes (fillForm), and the notes and the pictures follow on pages
// of their own (addRecord). Both are used for the lease package itself (server/leaseContract.js) and for
// the report of an inspection kept with the lease's documents (inspectionPdf below).

const TEMPLATE = new URL('./templates/lease-package-2027.pdf', import.meta.url);
const FORM_PAGES = [20, 21]; // of the package, 0-based
const WORD = { good: 'Good', fair: 'Fair', damaged: 'Damaged', none: 'None', done: 'Done', pending: 'Pending' };
const TITLE = { make_ready: 'Make-Ready', move_in: 'Move-In Inspection', move_out: 'Move-Out Inspection', full: 'Full Inspection', tenant: "Resident's Move-In Inspection" };
// The built-in PDF fonts only know Western letters; anything else would stop the page being made.
export const plain = (v) => String(v ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?').trim();

/** The text in lines no wider than `width`; a word longer than that is cut. */
function wrap(text, font, size, width, most = 99) {
  const out = [];
  let row = '';
  for (let w of plain(text).split(' ')) {
    while (font.widthOfTextAtSize(w, size) > width && w.length > 1) w = w.slice(0, -1);
    const next = row ? `${row} ${w}` : w;
    if (row && font.widthOfTextAtSize(next, size) > width) { out.push(row); row = w; } else row = next;
  }
  if (row) out.push(row);
  if (out.length <= most) return out;
  let last = out[most - 1];
  while (last && font.widthOfTextAtSize(`${last}...`, size) > width) last = last.slice(0, -1);
  return [...out.slice(0, most - 1), `${last}...`];
}

/**
 * Write in the form's boxes. `moveIn` and `moveOut` are who looked and what they found: [[name, inspection], …].
 * With one of them the box says "Fair: scratch by the door"; with two, a line for each ("Office: Good").
 * A box is small: a longer note is cut there, and is whole on the pages after the form.
 */
export function fillForm(pages, { moveIn = [], moveOut = [] }, { font, bold, ink }) {
  for (const [side, sheets] of [['in', moveIn], ['out', moveOut]]) {
    for (const [area, cell] of CELLS) {
      const said = sheets.map(([name, i]) => [name, i?.items.find((it) => it.area === area)]).filter(([, it]) => it?.condition);
      if (!said.length) continue;
      const [x, x2] = cell[side];
      const width = x2 - x - 6;
      const one = said.length === 1;
      const rows = one
        ? wrap(`${sheets.length > 1 ? `${said[0][0]}: ` : ''}${WORD[said[0][1].condition]}${said[0][1].note ? `: ${said[0][1].note}` : ''}`, font, 6.5, width, cell.height > 20 ? 3 : 2)
        : said.flatMap(([name, it]) => wrap(`${name}: ${WORD[it.condition]}${it.note ? `, ${it.note}` : ''}`, font, 6, width, 1));
      const size = one ? (rows.length > 1 ? 6.5 : 7.5) : 6;
      const lead = size + 0.9;
      const worst = said.some(([, it]) => it.condition === 'damaged');
      let y = 792 - cell.bottom + (cell.height - rows.length * lead) / 2 + (rows.length - 1) * lead + 1.4;
      for (const r of rows) { pages[cell.page].drawText(r, { x: x + 3, y, size, font: worst ? bold : font, color: ink }); y -= lead; }
    }
  }
}

/** The lines worth a word after the form: anything noted, not in good order, with a picture, or not printed on the form. */
function worthSaying(sheets, all) {
  const areas = [...new Set(sheets.flatMap(([, i]) => i.items.map((it) => it.area)))];
  return areas.filter((area) => all || sheets.some(([, i]) => {
    const it = i.items.find((x) => x.area === area);
    return (it?.note || ['fair', 'damaged', 'pending'].includes(it?.condition) || (it?.condition && !CELLS.has(area)) || i.photos.some((p) => p.area === area));
  }));
}

/**
 * The pages after the form: what was found in each room, with its pictures. `sheets` is [[name, inspection], …],
 * one or two of them side by side in words ("Office", "Resident"). `foot` prints the lines for the initials, as
 * on every page of the lease. `all`: every line is listed, for an inspection that has no form of its own.
 * Gives back how many pages it made.
 */
export async function addRecord(doc, { title, head, sheets, foot = false, all = false }, { font, bold, rgb }) {
  const shown = sheets.filter(([, i]) => i);
  const areas = worthSaying(shown, all);
  const roomPhotos = (room) => shown.flatMap(([name, i]) => i.photos.filter((p) => p.area === room).map((p) => ({ ...p, name })));
  const rooms = [...new Set([...shown.flatMap(([, i]) => i.items.map((it) => roomOf(it.area) || '')), ...shown.flatMap(([, i]) => i.photos.map((p) => p.area)).filter((a) => !roomOf(a) && shown.some(([, i]) => i.items.some((it) => roomOf(it.area) === a)))])]
    .filter((room) => areas.some((a) => (roomOf(a) || '') === room) || (room && roomPhotos(room).length));
  const notes = shown.filter(([, i]) => i.notes);
  if (!rooms.length && !notes.length) return 0;

  const ink = rgb(0.1, 0.12, 0.18);
  const gray = rgb(0.42, 0.42, 0.48);
  const tone = { good: rgb(0.08, 0.45, 0.22), done: rgb(0.08, 0.45, 0.22), fair: rgb(0.65, 0.42, 0), pending: rgb(0.65, 0.42, 0), damaged: rgb(0.74, 0.08, 0.14), none: gray };
  const L = 44, R = 568, BOTTOM = foot ? 742 : 750;
  let made = 0, page = null, y = 0; // y counts from the top of the page
  const text = (s, x, size, f = font, color = ink) => page.drawText(plain(s), { x, y: 792 - y, size, font: f, color });
  const fresh = () => {
    page = doc.addPage([612, 792]); made += 1;
    y = 52; text(made === 1 ? title : `${title} (continued)`, L, made === 1 ? 17 : 12, bold, rgb(0.12, 0.17, 0.36));
    y += 6; page.drawLine({ start: { x: L, y: 792 - y }, end: { x: R, y: 792 - y }, thickness: 1.2, color: rgb(0.78, 0.06, 0.18) });
    y += 13; text(head, L, 8, font, gray);
    y += 12;
    if (foot) {
      page.drawText('Your Initials: ____________', { x: 43.5, y: 792 - 765 + 2.5, size: 8.5, font });
      page.drawText('Initials of Our Representative: ____________', { x: 221.4, y: 792 - 765 + 2.5, size: 8.5, font });
    }
  };
  const room = (needs) => { if (!page || y + needs > BOTTOM) fresh(); };

  // A picture as the PDF can hold it: JPEG or PNG. Any other kind, or one that cannot be read, is left out and said so.
  const picture = async (p) => {
    // A copy of its own: a small file can come back as a piece of a shared block, and the JPEG reader starts at the block.
    try { const bytes = new Uint8Array(readFileSync(p.file_path)); return bytes[0] === 0xff ? await doc.embedJpg(bytes) : await doc.embedPng(bytes); } catch { return null; }
  };
  const COLS = 3, GAP = 8, W = (R - L - GAP * (COLS - 1)) / COLS, H = 128;
  const gallery = async (photos) => {
    for (let n = 0; n < photos.length; n += COLS) {
      const row = photos.slice(n, n + COLS);
      room(H + 18);
      for (const [k, p] of row.entries()) {
        const x = L + k * (W + GAP);
        const img = await picture(p);
        page.drawRectangle({ x, y: 792 - y - H, width: W, height: H, color: rgb(0.955, 0.955, 0.965) });
        if (img) {
          const s = Math.min(W / img.width, H / img.height);
          page.drawImage(img, { x: x + (W - img.width * s) / 2, y: 792 - y - H + (H - img.height * s) / 2, width: img.width * s, height: img.height * s });
        } else page.drawText('This picture opens in the app only', { x: x + 10, y: 792 - y - H / 2, size: 7, font, color: gray });
        const cap = [shown.length > 1 && p.name, roomOf(p.area) ? lineOf(p.area) : 'The room'].filter(Boolean).join(': ');
        page.drawText(wrap(cap, font, 6.5, W, 1)[0] || '', { x, y: 792 - y - H - 8, size: 6.5, font, color: gray });
      }
      y += H + 18;
    }
  };

  for (const r of rooms) {
    room(34);
    y += 10; text(r || 'Other', L, 11, bold); y += 13;
    for (const area of areas.filter((a) => (roomOf(a) || '') === r)) {
      const said = shown.map(([name, i]) => [name, i.items.find((it) => it.area === area)]).filter(([, it]) => it?.condition || it?.note);
      const rows = said.map(([name, it]) => [name, it, wrap(it.note || '', font, 8, R - 300)]);
      const high = Math.max(11, rows.reduce((t, [, , w]) => t + Math.max(1, w.length) * 10, 0)) + 3;
      room(high);
      const top = y;
      wrap(lineOf(area), font, 8.5, 160, 2).forEach((l, k) => page.drawText(l, { x: L, y: 792 - top - k * 10, size: 8.5, font, color: ink }));
      for (const [name, it, w] of rows) {
        text(`${shown.length > 1 ? `${name}: ` : ''}${WORD[it.condition] || 'Not marked'}`, 212, 8, bold, tone[it.condition] || gray);
        w.forEach((l) => { text(l, 300, 8); y += 10; });
        if (!w.length) y += 10;
      }
      y = Math.max(y, top + 10) + 3;
    }
    await gallery(shown.flatMap(([name, i]) => i.photos.filter((p) => (r ? p.area === r || roomOf(p.area) === r : !roomOf(p.area) && i.items.some((it) => it.area === p.area))).map((p) => ({ ...p, name }))));
  }
  for (const [name, i] of notes) {
    const rows = wrap(i.notes, font, 8.5, R - L);
    room(24 + Math.min(rows.length, 6) * 11);
    y += 10; text(shown.length > 1 ? `Notes (${name})` : 'Notes', L, 10, bold); y += 13;
    for (const l of rows) { room(12); text(l, L, 8.5); y += 11; }
  }
  return made;
}

/**
 * One inspection as a PDF. `kind` 'form': the Inventory and Condition Form with the move-in (the office's and the
 * resident's) and, once there is one, the move-out, signed as each was. Anything else: the inspection's own report.
 * `who` is { tenant, unit_no, building, ref, move_in }; `sheets` the inspections with their photos' files.
 */
export async function inspectionPdf({ kind, who, office, tenant, out, other }) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const form = kind === 'form';
  const doc = form ? await PDFDocument.load(readFileSync(TEMPLATE)) : await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const slant = await doc.embedFont(StandardFonts.HelveticaOblique);
  const ink = rgb(0.05, 0.12, 0.45);
  const look = { font, bold, ink, rgb };
  const place = `Unit ${who.unit_no}, ${who.building}`;
  const head = (i, more = []) => [place, who.tenant || i?.tenant, who.ref, ...more].filter(Boolean).join('  ·  ');
  const title = form ? `Inventory and Condition Form - ${place}` : `${TITLE[other.kind]} - ${place}`;
  doc.setTitle(plain(title));

  if (form) {
    for (let k = doc.getPageCount() - 1; k >= 0; k--) if (!FORM_PAGES.includes(k)) doc.removePage(k);
    const pages = doc.getPages();
    const put = (pg, x, line, value, w, f = bold, size = 8.5) => {
      const s = plain(value); let z = size;
      while (z > 5 && f.widthOfTextAtSize(s, z) > w) z -= 0.25;
      if (s) pages[pg].drawText(s, { x, y: 792 - line + 2.2, size: z, font: f, color: ink });
    };
    put(0, 48, 101, who.tenant, 320); put(0, 373, 101, who.unit_no, 70); put(0, 448, 101, usDate(who.move_in), 120);
    const looked = [office, tenant].filter(Boolean);
    put(0, 424, 136, looked.some((i) => i.photos.length) ? 'Y' : 'N', 30);
    fillForm(pages, { moveIn: [['Office', office], ['Resident', tenant]].filter(([, i]) => i), moveOut: out ? [['Office', out]] : [] }, look);
    if (tenant?.signed_name) {
      put(1, 48, 458, tenant.signed_name, 250, slant, 13); put(1, 317, 458, usDate(tenant.date), 80);
      if (tenant.reviewed_on) put(1, 418, 458, `${tenant.reviewed_by || 'Office'}, ${usDate(tenant.reviewed_on)}`, 148);
    }
    if (out) { put(1, 48, 505, out.done_by, 250); put(1, 317, 505, usDate(out.date), 80); }
    pages.forEach((p) => p.drawText(plain(`${who.ref || ''}  ·  Unit ${who.unit_no}`), { x: 43, y: 772, size: 6.5, font, color: rgb(0.45, 0.45, 0.5) }));
    if (looked.length) await addRecord(doc, { title: 'Move-In: Notes and Pictures', head: head(office || tenant, [office && `Office ${usDate(office.date)}`, tenant && `Resident ${usDate(tenant.date)}`]),
      sheets: [['Office', office], ['Resident', tenant]].filter(([, i]) => i) }, look);
    if (out) await addRecord(doc, { title: 'Move-Out: Notes and Pictures', head: head(out, [usDate(out.date), out.done_by && `By ${out.done_by}`]), sheets: [['Office', out]] }, look);
  } else {
    await addRecord(doc, { title: TITLE[other.kind], head: head(other, [usDate(other.date), other.signed_name ? `Signed by ${other.signed_name}` : other.done_by && `By ${other.done_by}`]), sheets: [['Office', other]], all: true }, look);
  }
  return { bytes: Buffer.from(await doc.save()), name: `${plain(title).replace(/[\\/:*?"<>|]/g, '-')}.pdf` };
}
