import { readFileSync, writeFileSync } from 'node:fs';
import { db } from './db.js';
import { DATA_DIR } from './config.js';
import { saveFile } from './properties.js';
import { bad, bookingRef, dayNo, getBooking, iso, monthlyRent, netRent, money, schedule } from './leasing.js';
import { cleanTerms, getDefaults, termsOf, PET_FIELDS } from './leaseTerms.js';
import { usDate, usPhone } from './usFormat.js';
import { addRecord, fillForm } from './inspectionPdf.js';
import { placeOfBuilding } from './placeStore.js';
import { FORM, fillForm as fillPaper, formPages, onThisPaper, paper } from './leaseForm.js';
import { applicationOf, householdOf, peopleOf } from './leasePeople.js';

// The lease contract for one lease, as a PDF: the staff's own lease paper, filled in from the lease, its
// building and company, the rental application it was made from (server/leasePeople.js), and the lease
// defaults (server/leaseTerms.js). Whatever none of them knows is left blank to fill in by hand.
//
// The paper is "Lease Form V13" (server/leaseForm.js) once a master has put it on this server, and the package
// before it (below) until then.
//
// A new lease gets one by itself, kept with its documents as a generated "Lease Contract",
// and that copy is made again when the lease is changed. The signed copy is added beside it.

const DOC_DIR = `${DATA_DIR}/leasing`;
const NOTE = 'Made by the system from the lease. Print it, have it signed, and add the signed copy.';

// The built-in PDF fonts only know Western letters; anything else would stop the page being made.
const plain = (v) => String(v ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

/** Everything the contract says, read from the lease, its unit, building, company and tenant, and the lease defaults. */
export async function contractRow(bookingId) {
  const b = await getBooking(bookingId);
  const place = await db.prepare(`SELECT bl.id AS building_id, bl.address, bl.city, bl.emirate AS state, bl.zip, bl.flood_zone, bl.flooded_recently, bl.signs_as,
      c.address AS c_address, c.city AS c_city, c.state AS c_state, c.zip AS c_zip, c.phone AS c_phone, c.email AS c_email
    FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id JOIN prop_companies c ON c.id = bl.company_id WHERE u.id = ?`).get(b.unit_id);
  const terms = { ...termsOf(b) };
  // A lease with no late fees of its own is charged by the company's rule (server/leasing.js applyLateFees): its contract says that one.
  if (terms.late_initial == null) {
    const alerts = await db.prepare("SELECT value FROM lease_settings WHERE key = 'alerts'").get();
    const late = alerts && JSON.parse(alerts.value).latefee;
    if (late?.on && Number(late.amount) > 0) Object.assign(terms, { late_initial: Number(late.amount), late_daily: Number(late.daily) || null });
  }
  // The new paper's rules print the late fee, for every property: a lease with none said anywhere has that one.
  if (terms.late_initial == null && !b.no_late_fees && paper()) Object.assign(terms, { late_initial: FORM.late_initial, late_daily: FORM.late_daily });
  // The office's move-in inspection fills the Inventory and Condition Form, and its pictures come after it.
  const inspection = b.renewed_from ? null : await import('./inspections.js').then((m) => m.sheetOf(b.id, 'move_in'));
  // Who else is on it: as kept on the lease, else as the application says.
  const answers = await applicationOf(b);
  return { ...b, ...place, terms, inspection, defaults: await getDefaults(place?.building_id), place: await placeOfBuilding(place?.building_id),
    people: terms.people || peopleOf(answers, b.tenant, b.start_date), household: householdOf(answers) };
}

/**
 * What a contract on the new paper says is kept on its lease, from when it is made (a draft) or signed (any lease): the late
 * fees, with that paper's own limits, so they are the ones billed, and who else is on it, so staff can put that right.
 * A lease signed on the paper before keeps what that one says.
 */
export async function keepPaperTerms(bookingId) {
  if (!paper()) return;
  const p = await contractRow(bookingId);
  const own = { ...(p.contract_terms || {}) };
  if (!p.no_late_fees && p.terms.late_initial != null) Object.assign(own, { late_initial: p.terms.late_initial, late_daily: p.terms.late_daily });
  if (p.people.length) own.people = p.people;
  const now = cleanTerms(own, onThisPaper(own));
  if (now !== (p.contract_terms ? JSON.stringify(p.contract_terms) : null)) await db.prepare('UPDATE lease_bookings SET contract_terms = ? WHERE id = ?').run(now, p.id);
}

/** The rent of the part first month, when the lease bills one: [amount, 'first' | 'second'], or null. */
function partMonth(b) {
  if (!b.prorate || b.payment_frequency !== 'monthly' || b.start_date.endsWith('-01')) return null;
  const days = new Date(Date.UTC(+b.start_date.slice(0, 4), +b.start_date.slice(5, 7), 0)).getUTCDate();
  const last = `${b.start_date.slice(0, 8)}${String(days).padStart(2, '0')}`;
  const upTo = b.end_date < last ? b.end_date : last;
  // The schedule's own figure for it, so a discount is taken off as the bills take it.
  const rows = b.billed_from ? [] : schedule(b);
  const row = b.prorate === 'second' && rows.length > 1 ? rows[1] : rows[0];
  const amount = row ? money(row.amount - (row.tax || 0)) : Number(b.part_month_amount) > 0 ? Number(b.part_month_amount) : money((monthlyRent(b) * (dayNo(upTo) - dayNo(b.start_date) + 1)) / days);
  return [amount, b.prorate];
}

// ---------- the package ----------

// The staff's own lease package (Rev. 01/2027, their wording, not TAA's), filled in from the lease.
// Its 22 pages: 1 Floodplain and Flood Notice, 2–9 the Residential Lease Agreement, 10–17 the
// Rules and Regulations, 18 the Pest, Bed Bug and Mold Addendum, 19 the Animal Addendum,
// 20 Resident Information and Vehicles, 21–22 the Inventory and Condition Form.
// A renewal is the lease alone (pages 2–9); a new lease with no animal leaves out page 19.
// Each blank is found by where it sits on the page: x from the left, and B, the bottom of its
// line counted from the top (as read off the template). A new revision of the template means
// checking these places again (tests/lease-contract.test.js reads a few back).
const TEMPLATE = new URL('./templates/lease-package-2027.pdf', import.meta.url);
const LEASE_PAGES = [1, 2, 3, 4, 5, 6, 7, 8]; // 0-based: pages 2 to 9
const ANIMAL_PAGE = 18;
let template;

/** The pages a lease's package has, 0-based. Those of the move-in inspection's notes and pictures come after them, counted on from 22 (renderContract). */
export const packagePages = (p) => (p.renewed_from ? LEASE_PAGES : [...Array(22).keys()].filter((k) => k !== ANIMAL_PAGE || (p.terms.pets || []).length));

const fileName = (p) => `Lease Contract - Unit ${plain(p.unit_no).replace(/[\\/:*?"<>|]/g, '-')} - ${bookingRef(p)}.pdf`;
/** The move-in inspection's notes and pictures, on pages of their own after the package. Gives back how many. */
const inspectionPages = (doc, p, look) => addRecord(doc, { title: 'Move-In Inspection: Notes and Pictures', head: [`Unit ${p.unit_no}, ${p.building}`, p.tenant, bookingRef(p), `Inspected ${usDate(p.inspection.date)}${p.inspection.done_by ? ` by ${p.inspection.done_by}` : ''}`, 'Part of the Inventory and Condition Form'].join('  ·  '),
  sheets: [['Office', p.inspection]], foot: true }, look);

/** One lease on Lease Form V13 (server/leaseForm.js). */
async function renderForm(p) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.load(paper());
  doc.setTitle(`Lease Contract - Unit ${p.unit_no}, ${p.building}`);
  const [font, light] = [await doc.embedFont(StandardFonts.HelveticaBold), await doc.embedFont(StandardFonts.Helvetica)];
  const pages = doc.getPages();
  const cash = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  fillPaper(pages, p, { font, light, ink: rgb(0.05, 0.12, 0.45), part: partMonth(p),
    base: Number(p.shown_rent) > 0 ? Number(p.shown_rent) : monthlyRent(p), weekly: p.payment_frequency === 'weekly' ? `${cash(netRent(p))} a week` : null });
  const keep = formPages(p);
  for (let k = pages.length - 1; k >= 0; k--) if (!keep.includes(k)) doc.removePage(k);
  const more = p.inspection && !p.renewed_from ? await inspectionPages(doc, p, { font: light, bold: font, rgb }) : 0;
  return { bytes: Buffer.from(await doc.save()), pages: [...keep, ...Array.from({ length: more }, (_, k) => FORM.pages + k)], name: fileName(p), form: FORM.key };
}

/** The contract of one lease, as a PDF, from contractRow(): on the paper in use. The PDF library is loaded when the first one is made. */
export async function renderContract(p) {
  if (paper()) return renderForm(p);
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  template ??= readFileSync(TEMPLATE);
  const doc = await PDFDocument.load(template);
  doc.setTitle(`Lease Contract - Unit ${p.unit_no}, ${p.building}`);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.05, 0.12, 0.45); // what is typed in, in blue, apart from the printed form
  const pages = doc.getPages();
  const t = p.terms;
  const d = p.defaults;
  const ref = bookingRef(p);

  // A value on the line whose bottom is B, from x, made smaller to fit `w` if it must.
  const put = (pg, x, B, value, { w = 200, size = 8.5, white = 0 } = {}) => {
    const s = plain(value).trim();
    if (!s) return;
    let z = size;
    while (z > 5 && font.widthOfTextAtSize(s, z) > w) z -= 0.25;
    const page = pages[pg];
    // Over a blank printed as "(___) ___-____", the blank is covered first.
    if (white) page.drawRectangle({ x: x - 1, y: 792 - B - 1, width: white, height: 10, color: rgb(1, 1, 1) });
    page.drawText(s, { x, y: 792 - B + 2.2, size: z, font, color: ink });
  };
  const tick = (pg, x, B, on = true) => on && pages[pg].drawText('X', { x: x + 1.6, y: 792 - B + 1.8, size: 8, font, color: ink });
  const cash = (n) => (n == null || n === '' || !(Number(n) > 0) ? '' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const md = (s) => (s ? `${s.slice(5, 7)}/${s.slice(8, 10)}` : '');

  const street = p.address || '';
  const cityLine = [p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const owner = d.owner_name || p.company;
  const ownerAddress = d.notice_address || [p.c_address, p.c_city, [p.c_state, p.c_zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  // The lease's charges, sorted onto the form's boxes. The admin fee and the animal's fee and deposit are
  // charge lines of the lease, so what the contract says is what is billed.
  const monthly = p.fees.filter((f) => f.repeats);
  const once = p.fees.filter((f) => !f.repeats);
  const pets = t.pets || [];
  const isPet = (f) => /\b(pet|animal)/i.test(f.label);
  const findOnce = (re) => once.filter((f) => re.test(f.label)).reduce((s, f) => s + Number(f.amount), 0);
  const adminFee = findOnce(/admin/i);
  const petFee = once.filter((f) => isPet(f) && !/deposit/i.test(f.label)).reduce((s, f) => s + Number(f.amount), 0);
  const petDeposit = once.filter((f) => isPet(f) && /deposit/i.test(f.label)).reduce((s, f) => s + Number(f.amount), 0);
  const BOXES = [
    ['water', /water|trash|sewer/i, 1, 92, 323], ['animal', /\b(pet|animal)/i, 1, 170, 323], ['pest', /pest/i, 1, 250, 323],
    ['parking', /parking|garage|carport/i, 1, 113, 336], ['washer', /washer|dryer/i, 1, 199, 336], ['internet', /internet|wifi|wi-fi/i, 1, 264, 336],
    ['cable', /cable|satellite|tv\b/i, 1, 100, 349], ['package', /package|locker/i, 1, 197, 349], ['storm', /storm|drainage/i, 1, 124, 362], ['storage', /storage/i, 1, 78, 376],
  ];
  const boxed = new Map();
  const others = [];
  for (const f of monthly) {
    const box = BOXES.find(([, re]) => re.test(f.label));
    if (box) boxed.set(box[0], (boxed.get(box[0]) || 0) + Number(f.amount));
    else others.push(f);
  }
  const base = Number(p.shown_rent) > 0 ? Number(p.shown_rent) : monthlyRent(p);
  const totalMonthly = base + monthly.reduce((s, f) => s + Number(f.amount), 0);
  // Rent by the week is printed as that: "$495 a week", and the monthly charges beside it.
  const weekly = p.payment_frequency === 'weekly' ? `${cash(netRent(p))} a week` : null;
  const besides = money(totalMonthly - base);
  const hud = Number(p.rent_amount_2) > 0 || (p.rent_lines || []).some((l) => l.hud);

  // ---- page 1: Floodplain and Flood Notice ----
  put(0, 48, 102, p.building, { w: 215 });
  put(0, 273, 102, [street, `Apt. ${p.unit_no}`, cityLine].filter(Boolean).join(', '), { w: 290 });
  put(0, 119, 153, owner, { w: 163 });
  tick(0, 341, 153, p.flood_zone);
  tick(0, 387, 153, !p.flood_zone);
  put(0, 134, 245, owner, { w: 163 });
  tick(0, 356, 244, p.flooded_recently);
  tick(0, 402, 244, !p.flooded_recently);
  put(0, 373, 556, p.tenant, { w: 190 });

  // ---- page 2: the Lease Summary ----
  put(1, 50, 122, p.tenant, { w: 195 });
  put(1, 125, 177, owner, { w: 130 });
  // The name the owner signs with is said here beside the legal one, so the signature is a name the lease knows.
  put(1, 120, 191, d.dba || p.signs_as || (d.owner_name && d.owner_name !== p.company ? p.company : ''), { w: 130 });
  put(1, 168, 204, d.manager, { w: 86 });
  put(1, 166, 217, ownerAddress, { w: 140 });
  put(1, 347, 177, p.building, { w: 135 });
  put(1, 521, 177, p.unit_no, { w: 33 });
  put(1, 347, 191, [street, cityLine].filter(Boolean).join(', '), { w: 202 });
  put(1, 398, 204, d.apt_keys, { w: 15 });
  put(1, 477, 204, d.mailbox_keys, { w: 15 });
  put(1, 547, 204, d.gate_cards, { w: 15 });
  put(1, 400, 229, cash(d.device_charge), { w: 24, size: 7.5 });
  put(1, 475, 229, cash(d.device_extra), { w: 24, size: 7.5 });
  put(1, 78, 269, usDate(p.start_date), { w: 74, white: 76 });
  put(1, 132, 282, usDate(p.end_date), { w: 74, white: 76 });
  // By the week: over the blank and its "per month" too.
  if (weekly) put(1, 320, 269, `${weekly}, due ${usDate(p.start_date)} and every 7 days after`, { w: 225, white: 112 });
  else put(1, 320, 269, cash(base), { w: 58 });
  const part = partMonth(p);
  if (part) {
    const last = `${p.start_date.slice(0, 8)}${String(new Date(Date.UTC(+p.start_date.slice(0, 4), +p.start_date.slice(5, 7), 0)).getUTCDate()).padStart(2, '0')}`;
    const next = iso(dayNo(last) + 1);
    put(1, 369, 282, cash(part[0]), { w: 42, size: 7.5 });
    put(1, 426, 282, md(p.start_date), { w: 35, size: 7.5, white: 37 });
    put(1, 495, 282, `${md(last < p.end_date ? last : p.end_date)},`, { w: 39, size: 7.5, white: 40 });
    put(1, 312, 294, usDate(part[1] === 'second' ? next : p.start_date), { w: 73, size: 7.5, white: 75 });
  }
  for (const [key, , pg, x, B] of BOXES) put(pg, x + 6, B, cash(boxed.get(key)), { w: 25, size: 7 }); // after the printed $
  const [o1, ...rest] = others;
  if (o1) { put(1, 184, 362, o1.label, { w: 43, size: 6.5 }); put(1, 235, 362, cash(o1.amount), { w: 25, size: 7 }); }
  if (rest.length) {
    put(1, 138, 376, rest.length > 1 ? rest.map((f) => f.label).join(', ') : rest[0].label, { w: 42, size: 6.5 });
    put(1, 189, 376, cash(rest.reduce((s, f) => s + Number(f.amount), 0)), { w: 25, size: 7 });
  }
  put(1, 154, 389, weekly ? `${weekly}${besides > 0 ? ` + ${cash(besides)} a month` : ''}` : cash(totalMonthly), { w: 58 });
  if (!p.no_late_fees) {
    put(1, 367, 348, cash(t.late_initial), { w: 44, size: 7.5 });
    put(1, 468, 348, cash(t.late_daily), { w: 42, size: 7.5 });
  }
  put(1, 116, 417, cash(p.security_deposit), { w: 60 });
  put(1, 180, 442, cash(adminFee), { w: 42 });
  put(1, 179, 456, cash(d.returned_fee), { w: 41 });
  put(1, 318, 452, cash(d.reletting), { w: 60 });
  if (Number(d.early_fee) > 0) {
    put(1, 71, 484, cash(d.early_fee), { w: 43, size: 7.5 });
    put(1, 178, 484, d.early_notice_days, { w: 24, size: 7.5 });
    put(1, 50, 496, d.early_pay_days, { w: 25, size: 7.5 });
  }
  put(1, 365, 484, cash(d.animal_initial), { w: 42, size: 7.5 });
  put(1, 372, 496, cash(d.animal_daily), { w: 42, size: 7.5 });
  put(1, 187, 536, cash(d.insurance_amount), { w: 60 });
  put(1, 153, 561, cash(d.insurance_charge), { w: 42, size: 7.5 });
  tick(1, 345, 536, !!p.tenant_energy_account);
  put(1, 460, 574, cash(d.electric_charge), { w: 33, size: 7.5 });
  put(1, 99, 614, usPhone(d.office_phone) || d.office_phone, { w: 92, white: 92 });
  put(1, 144, 628, usPhone(d.emergency_phone) || d.emergency_phone, { w: 92, white: 92 });
  put(1, 74, 641, d.office_email, { w: 88, size: 7.5 });
  put(1, 193, 641, d.portal, { w: 70, size: 7.5 });
  put(1, 98, 654, d.office_hours, { w: 132, size: 7.5 });
  // Item 17: the addenda that come with it. A renewal's are those its first lease came with.
  tick(1, 48, 683);
  tick(1, 222, 683);
  tick(1, 366, 683, pets.length > 0);
  tick(1, 447, 683);
  tick(1, 48, 695);
  tick(1, 202, 695, hud);

  // ---- page 9: the lease signatures ----
  put(8, 319, 120, p.tenant, { w: 170 });

  // ---- the addenda's headings: the property and the apartment ----
  put(9, 339, 76, p.building, { w: 148, size: 7.5 });
  put(9, 520, 76, p.unit_no, { w: 33, size: 7.5 });
  put(16, 392, 673, p.unit_no, { w: 31, size: 7.5 });
  put(17, 252, 76, p.building, { w: 140, size: 7.5 });
  put(17, 423, 76, p.unit_no, { w: 33, size: 7.5 });

  // ---- page 19: the Animal Addendum ----
  put(18, 240, 76, p.unit_no, { w: 33, size: 7.5 });
  const ROWS = [112, 128, 143, 159, 174, 190, 205, 221, 236, 252]; // the bottom of each row of the animals' table
  pets.forEach((pet, k) => PET_FIELDS.forEach(([key], r) => put(18, k ? 384 : 194, ROWS[r] - 2.5, pet[key], { w: 182, size: 8 })));
  const each = (n) => (pets.length && n > 0 ? n / pets.length : 0);
  put(18, 168, 281, cash(each(petFee) || d.pet_fee), { w: 44, size: 7.5 });
  put(18, 142, 294, cash(each(boxed.get('animal')) || d.pet_rent), { w: 44, size: 7.5 });
  put(18, 503, 294, cash(each(petDeposit)), { w: 46, size: 7.5 });
  put(18, 301, 360, d.banned_breeds, { w: 150, size: 7.5 });
  const care = t.caretaker || {};
  put(18, 48, 664, care.name, { w: 215 });
  put(18, 275, 664, usPhone(care.phone) || care.phone, { w: 125 });
  put(18, 408, 664, care.address, { w: 160 });

  // ---- page 20: Resident Information and Vehicles ----
  put(19, 376, 76, p.unit_no, { w: 33, size: 7.5 });
  put(19, 48, 137, p.tenant, { w: 140 });
  put(19, 198, 137, 'Resident', { w: 70 });
  put(19, 283, 137, 'Adult', { w: 58 });
  put(19, 348, 137, usPhone(p.tenant_phone) || p.tenant_phone, { w: 85 });
  put(19, 438, 137, p.tenant_email, { w: 128, size: 7.5 });
  put(19, 318, 665, p.tenant, { w: 170 });

  // ---- page 21: the Inventory and Condition Form ----
  put(20, 48, 101, p.tenant, { w: 320 });
  put(20, 373, 101, p.unit_no, { w: 70 });
  put(20, 448, 101, usDate(p.move_in_date || p.start_date), { w: 120 });
  put(20, 143, 147, d.apt_keys, { w: 11, size: 7.5 });
  put(20, 213, 147, d.mailbox_keys, { w: 11, size: 7.5 });
  put(20, 275, 147, d.gate_cards, { w: 11, size: 7.5 });
  const found = p.renewed_from ? null : p.inspection;
  const light = found && await doc.embedFont(StandardFonts.Helvetica);
  if (found) {
    put(20, 424, 136, found.photos.length ? 'Y' : 'N', { w: 20 });
    fillForm([pages[20], pages[21]], { moveIn: [['Office', found]] }, { font: light, bold: font, ink });
  }

  // Each page says which lease it belongs to, small, above its heading.
  const keep = new Set(packagePages(p));
  pages.forEach((page, k) => keep.has(k) && page.drawText(plain(`${ref}  ·  Unit ${p.unit_no}`), { x: 43, y: 772, size: 6.5, font, color: rgb(0.45, 0.45, 0.5) }));
  for (let k = pages.length - 1; k >= 0; k--) if (!keep.has(k)) doc.removePage(k);
  const more = found ? await inspectionPages(doc, p, { font: light, bold: font, rgb }) : 0;

  return { bytes: Buffer.from(await doc.save()), pages: [...packagePages(p), ...Array.from({ length: more }, (_, k) => pages.length + k)], name: fileName(p), form: null };
}

export const contractPdf = async (bookingId) => renderContract(await contractRow(bookingId));

/**
 * Keep the lease's generated contract with its documents: made the first time, made again
 * over the same file after that. Gives back the document's id.
 */
export async function fileContract(bookingId, by) {
  const b = await getBooking(bookingId);
  if (b.status === 'cancelled') throw bad('A cancelled lease gets no new contract.', 409);
  if (b.status === 'draft') await keepPaperTerms(b.id);
  const { bytes, name } = await contractPdf(b.id);
  const had = await db.prepare('SELECT id, file_path FROM lease_documents WHERE booking_id = ? AND generated ORDER BY id LIMIT 1').get(b.id);
  if (had?.file_path) {
    writeFileSync(had.file_path, bytes);
    await db.prepare('UPDATE lease_documents SET file_name = ? WHERE id = ?').run(name, had.id);
    return had.id;
  }
  if (had) await db.prepare('DELETE FROM lease_documents WHERE id = ?').run(had.id);
  const row = { booking_id: b.id, title: 'Lease Contract', category: 'lease', notes: NOTE, generated: true, uploaded_by: by ?? null,
    ...saveFile({ buffer: bytes, originalname: name, mimetype: 'application/pdf' }, DOC_DIR) };
  const cols = Object.keys(row);
  const { id } = await db.prepare(`INSERT INTO lease_documents (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
  return id;
}

/** After a lease is made or changed: its contract made (again). A contract that cannot be made never stops the lease being saved.
    Once the lease is confirmed its contract is never made again by a change (Francis): only a draft's follows the form. */
export async function keepContract(bookingId, by, { onlyIfKept = false } = {}) {
  try {
    if (onlyIfKept && !(await db.prepare("SELECT 1 FROM lease_documents d JOIN lease_bookings b ON b.id = d.booking_id WHERE d.booking_id = ? AND d.generated AND b.status = 'draft'").get(Number(bookingId)))) return;
    await fileContract(bookingId, by);
  } catch (e) {
    console.error(`Lease contract for lease ${bookingId} not made:`, e.message);
  }
}
