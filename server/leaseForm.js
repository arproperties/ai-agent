import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { DATA_DIR } from './config.js';
import { PET_FIELDS } from './leaseTerms.js';
import { SEP } from './inspectionForm.js';
import { usDate, usPhone } from './usFormat.js';

// The staff's lease paper, "Lease Form V13" (2026-12-31): legal size, 27 pages. This file knows where each
// blank of it is and what goes there. The paper itself is not in this repository, which anybody can read: a
// master puts it on the server once (POST /api/leasing/lease-form) and it stays with the app's own files.
// Until it is there, leases are made on the package before it (server/leaseContract.js).
//
// Its pages, 0-based: 0–8 the Apartment Lease Contract (0 = Lease Details, 7 = Par. 32's owner and Special Provisions,
// 8 = the signatures), 9 Bed Bug Addendum, 10 Mold Addendum, 11–12 Inventory and Condition Form, 13–21 Rules and
// Regulations (15 = the office's contacts, 20 = deposit deductions, 21 = violation charges and signatures), 22 Animal
// Addendum, 23 Resident Information and Vehicles, 24 Floodplain and Flood Notice, 25–26 the e-signature certificate,
// which only a lease signed online gets.
//
// It is the form as the staff wrote it. Only what is one property's own is left open on it, so it serves every
// property: the property's name, address, owner and office contacts, the amounts of its Lease Details, the animal's fee
// and rent, and the ticks. An amount the staff printed there is typed again unless the property's settings say another.
// Places are x from the left and y from the top to the foot of the letters, in points. A new revision of the
// paper means reading the places again, so the server takes only the file these places were read from.

export const FORM = {
  key: 'lease-form-v13', pages: 27, sha256: 'cc227d028c68f4f594facb6734a1c38d615ea3412c33f04be14acadb6335e906',
  // What the paper's own rules say (Rules 1): $50 if the rent is not in by the 3rd, then $5 a day up to 10 days, and a
  // month's late fees are at most $100 or 10% of its rent, whichever is less.
  late_initial: 50, late_daily: 5, late_days: 10, late_cap: 100,
};
const HIGH = 1008;
const FILE = `${DATA_DIR}/leasing/${FORM.key}.pdf`;
const LEASE = [0, 1, 2, 3, 4, 5, 6, 7, 8];
const ANIMAL = 22;
const CERTIFICATE = [25, 26];
// Amounts the staff's paper states, for a property whose lease settings say nothing else.
const PRINTED = { returned_fee: 30, animal_initial: 100, animal_daily: 10, insurance_charge: 50, electric_charge: 50, insurance_amount: 100000, device_extra: 5, pet_fee: 300, pet_rent: 10 };

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const plain = (v) => String(v ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?').trim();
const cash = (n) => (n == null || n === '' || !(Number(n) > 0) ? '' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// ---------- the file ----------

let held = null; // { at, bytes }: the paper as last read, and when that file was written
/** The paper, or null while it is not on this server. */
export function paper() {
  if (!existsSync(FILE)) return null;
  const at = statSync(FILE).mtimeMs;
  if (held?.at !== at) { const bytes = readFileSync(FILE); held = { at, bytes: sha(bytes) === FORM.sha256 ? bytes : null }; }
  return held.bytes;
}

/** Put the paper on this server. Only the one the places below were read from. */
export function savePaper(bytes) {
  if (!bytes?.length || sha(bytes) !== FORM.sha256) throw Object.assign(new Error('This is not the lease form the app knows how to fill in.'), { status: 400 });
  mkdirSync(`${DATA_DIR}/leasing`, { recursive: true });
  writeFileSync(FILE, bytes);
  held = null;
  return { in_use: !!paper() };
}

/** How far the late fees of a lease on this paper go, for cleanTerms(): what it has already, else what the paper says. */
export const onThisPaper = (terms) => (terms?.late_days ? terms : { late_days: FORM.late_days, late_cap: FORM.late_cap });

/** The pages a lease gets: a renewal the lease alone; a new one everything, the Animal Addendum only with an animal. */
export const formPages = (p) => (p.renewed_from ? LEASE : [...Array(FORM.pages).keys()].filter((k) => !CERTIFICATE.includes(k) && (k !== ANIMAL || (p.terms.pets || []).length)));

// ---------- filling it in ----------

/** The names for `room` lines: when there are more, the last line takes the rest. */
const onto = (names, room) => (names.length <= room ? names : [...names.slice(0, room - 1), names.slice(room - 1).join(', ')]);

const CHARGES = [ // on Lease Details, box L
  ['animal', /\b(pet|animal)/i, 111, 730.8, 88], ['cable', /cable|satellite|tv\b/i, 294, 730.8, 78], ['internet', /internet|wifi|wi-fi/i, 491, 730.8, 61],
  ['package', /package|locker/i, 111, 743.7, 88], ['pest', /pest/i, 294, 743.7, 78], ['storm', /storm|drainage/i, 491, 743.7, 61],
  ['trash', /^(?!.*(water|sewer)).*(trash|garbage)/i, 111, 756.8, 88], ['washer', /washer|dryer/i, 294, 756.8, 78],
];
const OTHER_CHARGES = [769.8, 782.7, 795.7, 808.8];

/**
 * Fill the paper in. `pages` are all 27; `p` is contractRow() (server/leaseContract.js). `base`: the month's rent;
 * `weekly`: "495.00 a week", for rent paid by the week; `part`: the part month's rent, [amount, 'first' | 'second'].
 */
export function fillForm(pages, p, { font, light, ink, base, weekly, part }) {
  const [t, d] = [p.terms, p.defaults];
  const put = (pg, x, y, value, { w = 200, size = 9, up = 1.2, least = 4.5, face = font } = {}) => {
    const s = plain(value);
    if (!s) return;
    let z = size;
    while (z > least && face.widthOfTextAtSize(s, z) > w) z -= 0.25;
    pages[pg].drawText(s, { x, y: HIGH - y + up, size: z, font: face, color: ink });
  };
  // An X in a printed box: `x` is the box's left edge, `side` how wide it is.
  const tick = (pg, x, y, on = true, side = 6.6) => {
    if (!on) return;
    const [a, b, lo, hi] = [x + 1.1, x + side - 1.1, HIGH - y + 0.4, HIGH - y + side - 1.8];
    pages[pg].drawLine({ start: { x: a, y: lo }, end: { x: b, y: hi }, thickness: 1.1, color: ink });
    pages[pg].drawLine({ start: { x: a, y: hi }, end: { x: b, y: lo }, thickness: 1.1, color: ink });
  };

  const place = p.place || {};
  const property = place.name || p.signs_as || p.building;
  const [street, city, zip] = [p.address || place.address, p.city || place.city, p.zip || place.zip];
  const state = /^\s*texas\s*$/i.test(p.state || place.state || '') ? 'TX' : p.state || place.state; // its blank holds two letters
  const cityLine = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const owner = d.owner_name || p.company;
  // Par. 32(b) says the property's own office is where notices go, so the owner's lines on Lease Details say the same address.
  const officeAt = d.notice_address || [street, cityLine].filter(Boolean).join(', ') || [p.c_address, p.c_city, [p.c_state, p.c_zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const phone = (v) => usPhone(v) || v || '';
  const people = p.people || [];
  const residents = [{ name: p.tenant, phone: p.tenant_phone, email: p.tenant_email }, ...people.filter((o) => o.signs)];
  const occupants = people.filter((o) => !o.signs);
  const home = p.household || { vehicles: [], emergency: [] };
  const pets = t.pets || [];

  // ---- Lease Details ----
  const known = (k) => cash(d[k] ?? PRINTED[k]);
  onto(residents.map((r) => r.name), 12).forEach((n, k) => put(0, k ? 40 : 84, 156 + 14 * k, n, { w: k ? 252 : 208, up: 3 }));
  put(0, 367, 156, owner, { w: 206, up: 3 });
  put(0, 320, 170, d.dba || (property !== owner ? property : ''), { w: 252, up: 3 });
  put(0, 320, 184, officeAt, { w: 252, up: 3, size: 8.5 });
  onto(occupants.map((o) => o.name), 8).forEach((n, k) => put(0, k ? 320 : 367, 212 + 14 * k, n, { w: k ? 252 : 206, up: 3 }));
  put(0, 104, 357.8, street, { w: 430 });
  put(0, 103, 370.7, p.unit_no, { w: 90 });
  put(0, 224, 370.7, city, { w: 172 });
  put(0, 429, 370.7, state, { w: 19 });
  put(0, 473, 370.7, zip, { w: 72 });
  put(0, 156, 390.8, usDate(p.start_date), { w: 138 });
  put(0, 390, 390.8, usDate(p.end_date), { w: 136 });
  put(0, 53, 423.7, weekly || cash(base), { w: 100 });
  put(0, 198, 423.7, cash(p.security_deposit), { w: 100 });
  if (part) put(0, 53, 455.1, cash(part[0]), { w: 100 });
  tick(0, 43.2, 468.7, part?.[1] === 'first');
  tick(0, 43.2, 493.4, part?.[1] !== 'first' && !weekly); // as the staff's form comes
  const inline = { up: 0 }; // where the paper has a gap in its words and no line
  if (!p.no_late_fees && Number(t.late_initial) > 0) {
    tick(0, 43.2, 554.4);
    put(0, 60, 554.4, cash(t.late_initial), { w: 100, ...inline });
    if (Number(t.late_daily) > 0) {
      tick(0, 292.8, 554.4, true, 6.3);
      put(0, 308.5, 554.4, cash(t.late_daily), { w: 20.5, ...inline });
      put(0, 343, 554.4, t.late_days || FORM.late_days, { w: 9, size: 8, ...inline });
    }
    put(0, 187.8, 567.4, '3rd', { w: 12.6, size: 8.5, ...inline });
  }
  put(0, 49, 611.4, known('returned_fee'), { w: 100, ...inline });
  put(0, 127, 642.9, cash(d.reletting), { w: 33, size: 8 }); // left blank, Section 28 of the Rules says how much
  if (Number(d.early_fee) > 0) {
    put(0, 198, 600.4, cash(d.early_fee), { w: 118 });
    put(0, 240, 613.4, d.early_notice_days, { w: 34 });
    put(0, 314, 650.5, d.early_pay_days, { w: 26 });
  }
  put(0, 425.5, 613.5, known('animal_initial'), { w: 26, size: 8.5, ...inline });
  put(0, 429.5, 637.4, known('animal_daily'), { w: 22, size: 8.5, ...inline });
  put(0, 366.8, 674.4, known('insurance_charge'), { w: 22, size: 8.5, ...inline });

  // The charges of the lease, on the form's own lines: what it says is what is billed.
  const monthly = p.fees.filter((f) => f.repeats);
  const once = p.fees.filter((f) => !f.repeats);
  const sum = (list) => list.reduce((s, f) => s + Number(f.amount), 0);
  const named = new Map();
  const others = [];
  for (const f of monthly) {
    const box = CHARGES.find(([, re]) => re.test(f.label));
    if (box) named.set(box[0], (named.get(box[0]) || 0) + Number(f.amount)); else others.push(f);
  }
  for (const [key, , x, y, w] of CHARGES) put(0, x + 4, y, cash(named.get(key)), { w: w - 6 });
  const rows = others.length <= 4 ? others : [...others.slice(0, 3), { label: others.slice(3).map((f) => f.label).join(', '), amount: sum(others.slice(3)) }];
  rows.forEach((f, k) => { put(0, 72, OTHER_CHARGES[k], f.label, { w: 404 }); put(0, 495, OTHER_CHARGES[k], cash(f.amount), { w: 66 }); });
  put(0, 206.8, 852.7, known('electric_charge'), { w: 22, size: 8.5, ...inline });
  put(0, 132, 896.6, cash(d.device_charge), { w: 66 });
  put(0, 379, 896.6, known('device_extra'), { w: 66 });
  put(0, 242, 909.6, known('insurance_amount'), { w: 74, ...inline });

  // ---- 2.1: what they are given to get in ----
  const keys = [[d.apt_keys, 'apartment key'], [d.mailbox_keys, 'mailbox key'], [d.gate_cards, 'gate card/remote']].filter(([n]) => Number(n) > 0).map(([n, what]) => `${n} ${what}${Number(n) > 1 ? 's' : ''}`);
  put(1, 82, 422.7, keys.join(', '), { w: 208 });

  // ---- 32: the two lines left open under the Special Provisions take what this lease has and the form has no box for ----
  const isPet = (f) => /\b(pet|animal)/i.test(f.label);
  const own = once.filter((f) => !isPet(f) && !/security deposit/i.test(f.label) && Number(f.amount) > 0).sort((x, y) => /admin/i.test(y.label) - /admin/i.test(x.label));
  const more = weekly ? [`RENT IS $${cash(parseFloat(weekly.replace(/,/g, '')))} A WEEK, DUE ${usDate(p.start_date)} AND EVERY 7 DAYS AFTER.`] : [];
  if (own.length) more.push(`${own.length > 1 ? 'ONE-TIME CHARGES' : 'ONE-TIME CHARGE'}: ${own.map((f) => `${f.label} $${cash(f.amount)}`).join(', ')}.`.toUpperCase());
  // One that is too long for its line goes on to the next while that is free.
  if (more.length === 1 && font.widthOfTextAtSize(plain(more[0]), 8) > 238) {
    const words = more[0].split(' ');
    let n = 1;
    while (n < words.length && font.widthOfTextAtSize(plain(words.slice(0, n + 1).join(' ')), 8) <= 238) n += 1;
    more.splice(0, 1, words.slice(0, n).join(' '), words.slice(n).join(' '));
  }
  more.forEach((line, k) => put(7, 55, [937.3, 950.8][k], line, { w: 240, up: 3, size: 9.5 }));

  // ---- 32(b): who the owner is and where its office is. The paper's own words, which run on from what is filled in ----
  const dba = d.dba || property;
  const end = (s) => `${plain(s).replace(/\.$/, '')}.`;
  const said = [...(dba && dba !== owner ? [[`${owner},`, true], ['doing business as', false], [end(dba), true]] : [[end(owner), true]]), ['Managed by our on-site office,', false], [`${officeAt},`, true]]
    .flatMap(([s, ours]) => plain(s).split(' ').map((word) => [word, ours]));
  for (let size = 9.25; size >= 5; size -= 0.25) {
    const LINES = [[500.5, 73], [359.4, 214], [359.4, 214], [359.4, 214]]; // from where, and how much room
    const rows = [[]];
    let [x, over] = [0, false];
    for (const [word, ours] of said) {
      const face = ours ? font : light;
      const wide = face.widthOfTextAtSize(word, size);
      if (x && x + wide > LINES[rows.length - 1]?.[1]) { rows.push([]); x = 0; }
      over ||= wide > (LINES[rows.length - 1]?.[1] ?? 0);
      rows.at(-1).push([word, x, face, ours]);
      x += wide + light.widthOfTextAtSize(' ', size);
    }
    if ((over || rows.length > LINES.length) && size > 5) continue;
    rows.slice(0, LINES.length).forEach((row, k) => row.forEach(([word, dx, face, ours]) => pages[7].drawText(word, { x: LINES[k][0] + dx, y: HIGH - (140.2 + 12.3 * k), size, font: face, ...(ours ? { color: ink } : {}) })));
    break;
  }

  // ---- the Bed Bug and Mold Addendums: which apartment ----
  put(9, 84, 166.8, p.unit_no, { w: 78 });
  put(9, 178, 166.8, property, { w: 101 });
  put(9, 165, 226.7, street, { w: 111 });
  put(9, 58, 259, city, { w: 200 });
  put(9, 58, 275.1, state, { w: 124 });
  put(9, 218, 275.1, zip, { w: 44 });
  put(10, 84, 162.9, p.unit_no, { w: 196 });
  put(10, 67, 178.9, property, { w: 216 });
  put(10, 165, 238.8, street, { w: 111 });
  put(10, 58, 303.3, cityLine, { w: 228 });

  // ---- the Inventory and Condition Form ----
  residents.slice(0, 6).forEach((r, k) => {
    const y = 69.4 + 12.5 * k;
    put(11, 104, y, onto(residents.map((o) => o.name), 6)[k], { w: 208, up: 0.6, size: 8.5 });
    put(11, 369, y, phone(r.phone), { w: 85, up: 0.6, size: 8.5 });
    if (!k) put(11, 497, y, phone(home.work_phone), { w: 77, up: 0.6, size: 8.5 });
  });
  put(11, 154, 144.9, property, { w: 418, up: 0.6, size: 8.5 });
  put(11, 189, 160.4, [street, cityLine].filter(Boolean).join(', '), { w: 254, up: 0.6, size: 8.5 });
  put(11, 478, 160.4, p.unit_no, { w: 94, up: 0.6, size: 8.5 }); // "Move-In" is ticked on the paper
  put(12, 439, 759.5, usDate(p.move_in_date || p.start_date), { w: 132, up: 0.6, size: 8.5 });
  if (p.inspection && !p.renewed_from) fillCondition(pages, p.inspection, { font, light, ink });

  // ---- the Rules and Regulations: the property, and how to reach its office ----
  put(13, 269, 75.6, property, { w: 128 });
  put(13, 428, 75.6, p.unit_no, { w: 36 });
  const office = phone(d.office_phone || place.phone || p.c_phone) || '____________';
  const line = { up: 0, size: 9.5 };
  put(15, 153, 874.9, office, { w: 62, ...line });
  put(15, 247.5, 874.9, d.office_email || place.email || '________________________', { w: 140, ...line });
  put(15, 415, 874.9, office, { w: 62, ...line });
  put(15, 74, 888, phone(d.emergency_phone) || office, { w: 64, ...line });
  put(15, 262.5, 888, String(d.office_hours || 'posted at the office').replace(/\.\s*$/, ''), { w: 257, ...line });
  put(21, 427, 893, p.unit_no, { w: 36 });

  // ---- the Animal Addendum ----
  put(22, 155, 75.6, p.unit_no, { w: 38 });
  const ROWS = [120, 139, 158, 177, 195, 214, 233, 252, 270, 289];
  pets.forEach((pet, k) => PET_FIELDS.forEach(([key], r) => put(22, k ? 402 : 218, ROWS[r], pet[key], { w: 175, up: 5 })));
  const each = (n) => (pets.length && n > 0 ? n / pets.length : 0);
  put(22, 177, 313, cash(each(sum(once.filter((f) => isPet(f) && !/deposit/i.test(f.label)))) || (d.pet_fee ?? PRINTED.pet_fee)), { w: 30, up: 0, size: 9.5 });
  put(22, 149, 343.8, cash(each(named.get('animal')) || (d.pet_rent ?? PRINTED.pet_rent)), { w: 26, up: 0, size: 9.5 });
  put(22, 56, 358.5, cash(each(sum(once.filter((f) => isPet(f) && /deposit/i.test(f.label))))), { w: 48 });
  put(22, 40, 429.5, d.banned_breeds, { w: 158 });
  const care = t.caretaker || {};
  put(22, 42, 788, care.name, { w: 202, up: 3 });
  put(22, 258, 788, phone(care.phone), { w: 130, up: 3 });
  put(22, 401, 788, care.address, { w: 176, up: 3 });

  // ---- Resident Information and Vehicles ----
  put(23, 524, 74.6, p.unit_no, { w: 36 });
  const all = [...residents.map((r) => ({ ...r, as: 'Resident', age: r.minor ? 'Minor' : 'Adult' })), ...occupants.map((o) => ({ ...o, as: 'Occupant', age: o.minor ? 'Minor' : 'Adult' }))];
  const six = all.length <= 6 ? all : [...all.slice(0, 5), { name: all.slice(5).map((o) => o.name).join(', '), as: 'Occupants' }];
  six.forEach((o, k) => {
    const y = [148, 167.5, 187.5, 207, 227.5, 246.5][k];
    [[44, o.name, 146], [196, o.as, 75], [277, o.age, 56], [339, phone(o.phone), 90], [435, o.email, 143]].forEach(([x, v, w]) => put(23, x, y, v, { w, up: 6, size: 8.5 }));
  });
  (home.emergency || []).slice(0, 2).forEach((c, k) => [[44, c.name, 146], [196, c.relationship, 90], [292, phone(c.phone), 90], [387, c.address, 190]].forEach(([x, v, w]) => put(23, x, [303.5, 323.5][k], v, { w, up: 6, size: 8.5 })));
  const cars = (home.vehicles || []).filter((v) => v.model || v.plate);
  cars.slice(0, 4).forEach((v, k) => [[43, v.year, 42], [90, v.model, 124], [220, v.color, 62], [288, v.plate, 93]].forEach(([x, s, w]) => put(23, x, [437.5, 456.5, 477, 496.5][k], s, { w, up: 6, size: 8.5 })));
  put(23, 44, 612, home.insurer, { w: 137, up: 6, size: 8.5 });
  put(23, 188, 612, home.policy_no, { w: 95, up: 6, size: 8.5 });
  put(23, 301, 806, p.tenant, { w: 176, up: 3 });

  // ---- Floodplain and Flood Notice ----
  put(24, 37, 118.5, property, { w: 197, size: 11, up: 0 });
  put(24, 246, 118.5, [street, `Apt. ${p.unit_no}`, cityLine].filter(Boolean).join(', '), { w: 330, size: 11, up: 0 });
  put(24, 124, 166.7, owner, { w: 192, size: 10.5, up: 0 });
  tick(24, 380.3, 166.7, !!p.flood_zone, 8.7);
  tick(24, 429.9, 166.7, !p.flood_zone, 8.7);
  put(24, 140, 298.4, owner, { w: 192, size: 10.5, up: 0 });
  tick(24, 396, 298.4, !!p.flooded_recently, 8.7);
  tick(24, 445.6, 298.4, !p.flooded_recently, 8.7);
  residents.slice(0, 3).forEach((r, k) => put(24, 329, [681, 720, 760][k], r.name, { w: 153, up: 3 }));
}

// ---------- the move-in inspection, on the Inventory and Condition Form ----------

// The checklist of an inspection (server/inspectionForm.js) and this form name their lines a little differently.
// Each line of the checklist: where it goes, as [page, x, foot of the letters, width]. Both columns of a page
// have their answers in the same place; a long question has its answer on the line under it.
const [L, R] = [[156, 138], [437, 137]];
const LONG = { left: [39, 254], right: [319, 254] };
const at = (page, [x, w], ...ys) => ys.map((y) => [page, x, y, w]);
const bed = (page, col, long, y) => ({ // y: the foot of its "Walls" line; the rows below it are at even steps
  'Walls and ceiling': at(page, col, y[0], y[4]), 'Floor or carpet': at(page, col, y[6]), 'Doors and locks': at(page, col, y[7]), 'Windows, screens, blinds': at(page, col, y[8], y[9]),
  Closet: at(page, col, y[10]), 'Lights, outlets, fan': at(page, col, y[5], y[2]), 'Water stains or mold': at(page, long, y[12]),
});
const bath = (page, col, long) => ({
  'Walls and ceiling': at(page, col, 258, 303), 'Floor and tile': at(page, col, 336, 469), Toilet: at(page, col, 436), 'Tub/shower, door or rod': at(page, col, 447, 458),
  'Sink, faucet, vanity': at(page, col, 392), 'Mirror, cabinet': at(page, col, 414, 425), 'Exhaust fan': at(page, col, 325), 'Towel bar, paper holder': at(page, col, 502), 'Leaks, water stains, mold': at(page, long, 491),
});
const ROOMS = {
  'Living and Dining': {
    'Walls and paint': at(11, L, 280), Ceiling: at(11, L, 343), 'Floor or carpet': at(11, L, 368), 'Doors, stops, locks': at(11, L, 393), 'Windows, latches, screens': at(11, L, 405), 'Blinds or coverings': at(11, L, 418),
    'Light fixtures, bulbs': at(11, L, 355), 'Outlets, switches, vents': at(11, L, 318), 'Closets, shelves': at(11, L, 430), 'Ceiling fan': at(11, L, 920),
  },
  Kitchen: {
    'Walls and ceiling': at(11, L, 519, 582), Floor: at(11, L, 607), 'Cabinets, drawers, handles': at(11, L, 669), Countertops: at(11, L, 682), 'Sink, faucet, disposal': at(11, L, 757), 'Stove/oven, burners, pans': at(11, L, 694),
    'Vent hood and fan': at(11, L, 707), 'Refrigerator, shelves': at(11, L, 719), Dishwasher: at(11, L, 744), Microwave: at(11, L, 769), 'Leaks, water stains, mold': at(11, LONG.left, 794),
  },
  'Bedroom 1': bed(11, R, LONG.right, [778, 790, 803, 815, 828, 840, 853, 878, 890, 903, 915, 928, 953]),
  'Bedroom 2': bed(12, L, LONG.left, [56, 78, 89, 100, 111, 122, 134, 156, 167, 178, 189, 200, 223]),
  'Bedroom 3': bed(12, R, LONG.right, [56, 78, 89, 100, 111, 122, 134, 156, 167, 178, 189, 200, 223]),
  'Bathroom 1': bath(12, L, LONG.left), 'Bathroom 2': bath(12, R, LONG.right),
  'Entry, Halls and Exterior': {
    'Front door, lock, viewer': at(11, LONG.left, 946), 'Hall walls and floor': at(11, R, 512, 600), 'Baseboards and trim': at(11, R, 562), 'Patio/balcony and door': at(11, R, 701, 739), 'Patio light': at(12, R, 627),
    'Exterior storage': at(11, R, 751), 'Garage, carport, opener': [...at(11, L, 908), ...at(12, R, 693)], Fireplace: at(11, L, 958), 'Water heater closet': at(11, L, 970), 'A/C closet and filter': at(11, L, 883),
    Thermostat: at(11, L, 845), 'Cable/internet outlets': at(11, L, 870), 'Washer/dryer connections': at(11, L, 895),
  },
  'Safety and Pests': {
    'Smoke alarms (tested)': at(12, [508, 66], 638), 'Other detectors, alarm system': at(12, R, 649, 660), 'Fire extinguisher (gauge)': at(12, [508, 66], 682), 'Door knob locks': at(12, R, 527), 'Keyed deadbolt': at(12, R, 538),
    'Keyless bolting device': at(12, R, 549, 561), 'Door viewer': at(12, R, 605), 'Window latches': at(12, R, 616), 'Sliding door pin lock, bar': at(12, R, 583, 594), 'Gate card or remote': at(12, R, 704), 'Pests (bed bugs, roaches, rodents)': at(12, R, 737),
  },
};
// On a line named only "Other", what it is has to be said too.
const SAID = { 'Exterior storage': 'Storage', 'Water heater closet': 'Water heater closet', 'Towel bar, paper holder': 'Towel bar' };
// "Bedroom (describe which one)": the blank of each.
const WHICH = { 'Bedroom 1': [11, 436, 765.5], 'Bedroom 2': [12, 156, 45], 'Bedroom 3': [12, 436, 45], 'Bathroom 1': [12, 139, 247.7], 'Bathroom 2': [12, 419, 247.7] };
const WORD = { good: 'Good', fair: 'Fair', damaged: 'Damaged', none: 'None', done: 'Done', pending: 'Pending' };
/** Every line of the checklist and its places: area → [[page, x, y, width], …]. */
export const PLACES = new Map(Object.entries(ROOMS).flatMap(([room, lines]) => Object.entries(lines).map(([l, spots]) => [`${room}${SEP}${l}`, spots])));

/** What the inspection found, on the form's own lines. A longer note is cut there and is whole on the pages after the package. */
function fillCondition(pages, inspection, { font, light, ink }) {
  const named = new Set();
  for (const it of inspection.items) {
    const spots = PLACES.get(it.area);
    if (!spots || !it.condition) continue;
    const also = SAID[it.area.slice(it.area.indexOf(SEP) + SEP.length)];
    const text = plain(`${also ? `${also}: ` : ''}${WORD[it.condition]}${it.note ? `: ${it.note}` : ''}`);
    const face = it.condition === 'damaged' ? font : light;
    const room = it.area.slice(0, it.area.indexOf(SEP));
    if (WHICH[room] && !named.has(room)) {
      const [page, x, y] = WHICH[room];
      pages[page].drawText(room, { x, y: HIGH - y + 1.2, size: 8.5, font, color: ink });
      named.add(room);
    }
    for (const [page, x, y, w] of spots) {
      let [s, size] = [text, 8];
      while (size > 6.5 && face.widthOfTextAtSize(s, size) > w) size -= 0.25;
      if (face.widthOfTextAtSize(s, size) > w) { while (s && face.widthOfTextAtSize(`${s}...`, size) > w) s = s.slice(0, -1); s += '...'; }
      pages[page].drawText(s, { x: x + 1, y: HIGH - y + 0.6, size, font: face, color: ink });
    }
  }
}

// ---------- signing it online (server/leaseSigning.js) ----------

// Where each resident signs, first to sixth, page by page: [page, the most its letters are, the lines], and each line
// [x, y of the line, its end, x of the date, x of the printed name]. A page with fewer lines than residents has the first ones.
const column = (x, end, date, ys) => ys.map((y) => [x, y, end, date]);
const RESIDENT_SIGNS = [
  [8, 20, column(316, 491, 497, [686, 717, 748, 779, 810, 841])],
  [9, 20, column(36, 211, 216, [745, 776, 807, 838, 869, 900])],
  [10, 20, column(36, 211, 216, [492, 523, 554, 585, 616, 647])],
  [12, 13, [[171, 921, 401, 480]]],
  [21, 16, [[39, 916, 224, 235], [309, 916, 502, 514], [39, 949, 224, 235]]],
  [22, 16, [[39, 821, 224, 235], [309, 821, 502, 514], [39, 854, 224, 235]]],
  [23, 20, [[39, 806, 288, 491]]],
  [24, 20, column(39, 317, 495, [681, 720, 760])],
];
const OWNER_SIGNS = [[8, 20, [[315, 893, 576]]], [9, 20, [[316, 745, 486, 491]]], [10, 20, [[316, 492, 486, 491]]], [12, 13, [[170, 937, 401, 480]]], [21, 16, [[309, 949, 502, 514]]], [22, 16, [[309, 854, 502, 514]]], [23, 20, [[39, 839, 288, 491]]], [24, 20, [[39, 618, 317, 495, 329]]]];
// "Your Initials" and "Initials of Our Representative" are at the foot of the Rules and of every page after them.
const INITIALLED = [13, 24];
const INITIALS = { y: 980.2, resident: 84, owner: 299 };
// The pages of a move-in inspection's notes and pictures follow the package, letter size, with their own foot (server/inspectionPdf.js).
const RECORD_FOOT = { y: 765, resident: 95, owner: 338 };

const NAMES = [[9, 'Bed Bug Addendum'], [10, 'Mold Information and Prevention Addendum'], [11, 'Inventory and Condition Form'], [13, 'Rules and Regulations'], [22, 'Animal Addendum'], [23, 'Resident Information and Vehicles'], [24, 'Floodplain and Flood Notice']];

/** A browser as people call it, from what it says of itself. */
export function browserOf(agent) {
  const a = String(agent || '');
  const [, name, version] = [['Edge', /Edg\w*\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+)[^ ]* .*Safari/]]
    .map(([n, re]) => [re.exec(a), n, re.exec(a)?.[1]]).find(([m]) => m) || [];
  const on = /iPhone|iPad/.exec(a)?.[0] || (/Android/.test(a) ? 'Android' : /Windows/.test(a) ? 'Windows' : /Mac OS X/.test(a) ? 'Mac' : /Linux/.test(a) ? 'Linux' : '');
  return name ? `${name} ${version}${on ? ` on ${on}` : ''}` : a.slice(0, 80) || 'Unknown';
}

/**
 * The signed copy: the residents' and the owner's signatures, dates and initials where the paper has a line for
 * them, and its certificate, filled in, at the end. `s` is the signing (server/leaseSigning.js), with its times as
 * they are read, and `s.signers` who signed as residents, the tenant first: { name, initials, day, when, viewed, ip,
 * device, key }. `s.done_day` and `s.done_when`: when the last of them did, which is when the owner did. `unsigned`
 * is the lease exactly as they were shown it.
 */
export async function stampForm(unsigned, s, { signatureFont, initialsOf }) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  const doc = await PDFDocument.load(unsigned);
  doc.registerFontkit(fontkit);
  const script = await doc.embedFont(signatureFont, { subset: true });
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const light = await doc.embedFont(StandardFonts.Helvetica);
  const ink = rgb(0.05, 0.12, 0.45);
  const order = JSON.parse(s.pages); // which page of the paper each page of this copy is
  const shown = doc.getPages();
  const pageOf = (k) => shown[order.indexOf(k)];
  const write = (page, value, x, y, { w = 200, size = 8.5, face = bold, least = 4.5, up = 1.2 } = {}) => {
    const t = plain(value);
    let z = size;
    while (z > least && face.widthOfTextAtSize(t, z) > w) z -= 0.25;
    page.drawText(t, { x, y: page.getHeight() - y + up, size: z, font: face, color: ink });
  };
  const sign = (k, most, [x, y, end, dateX, nameX], who, day) => {
    const page = pageOf(k);
    if (!page) return;
    write(page, who, x + 4, y, { w: end - x - 8, size: most, face: script, least: 8, up: 3 });
    if (dateX) write(page, usDate(day), dateX, y, { up: 3 });
    if (nameX) write(page, who, nameX, y, { w: 153, up: 3 });
  };
  for (const [k, most, lines] of RESIDENT_SIGNS) s.signers.slice(0, lines.length).forEach((r, n) => sign(k, most, lines[n], r.name, r.day));
  for (const [k, most, [line]] of OWNER_SIGNS) sign(k, most, line, s.owner_name, s.done_day);
  const theirs = s.signers.map((r) => r.initials).join('  ');
  order.forEach((k, n) => {
    const foot = k >= FORM.pages ? RECORD_FOOT : k >= INITIALLED[0] && k <= INITIALLED[1] ? INITIALS : null;
    if (!foot) return;
    write(shown[n], theirs, foot.resident, foot.y, { size: 12, face: script, w: 80 });
    write(shown[n], initialsOf(s.owner_name), foot.owner, foot.y, { size: 12, face: script, w: 60 });
  });
  // For office use: the signed copy is theirs at the signing link the moment it is made, so neither of its boxes is ticked.
  const last = pageOf(8);
  write(last, usDate(s.done_day), 478, 921.8, { w: 78 });
  write(last, 'JNRPro, signing link', 445, 932.8, { w: 98 });

  // ---- the certificate ----
  const [one, two] = await doc.copyPages(await PDFDocument.load(paper()), CERTIFICATE);
  doc.addPage(one); doc.addPage(two);
  const total = doc.getPageCount();
  const cell = (page, y, value, more = {}) => write(page, value, 229, y, { w: 340, ...more });
  const has = (k) => order.includes(k);
  cell(one, 121, s.signers.length > 1 ? `Completed: signed by the ${s.signers.length} residents and the owner` : 'Completed: signed by both parties');
  cell(one, 148, `${s.ref}-${s.fingerprint.slice(0, 16).toUpperCase()}`);
  cell(one, 175, s.done_when);
  cell(one, 202, `${total}, with this certificate`);
  const forms = ['Apartment Lease Contract', ...NAMES.filter(([k]) => has(k)).map(([, n]) => n), ...(order.some((k) => k >= FORM.pages) ? ['Move-In Inspection'] : [])];
  // On as many lines as the box holds, as large as they fit.
  let [rows, size] = [[], 8];
  for (; size > 4.5; size -= 0.25) {
    rows = [''];
    for (const [n, f] of forms.entries()) {
      const [part, last] = [`${f}${n < forms.length - 1 ? ', ' : ''}`, rows.length - 1];
      if (rows[last] && bold.widthOfTextAtSize(rows[last] + part.trim(), size) > 344) rows.push(part); else rows[last] += part;
    }
    if (rows.length * (size + 1.4) <= 38) break;
  }
  rows.forEach((r, n) => cell(one, 233.5 - ((rows.length - 1) * (size + 1.4)) / 2 + n * (size + 1.4) + size * 0.36, r, { size, w: 346, up: 0 }));
  const key = (who) => sha(who).slice(0, 32);
  const [first, ...others] = s.signers;
  [[308.2, first.name], [335.2, key(`${first.key}:resident`)], [362.2, first.ip || 'Unknown'], [389.2, 'Typed name and initials, on the signing page'], [416.2, 'Private link sent to the resident'], [443.2, browserOf(first.device)]].forEach(([y, v]) => cell(one, y, v));
  cell(one, 470.2, first.name, { size: 16, face: script });
  [[510, s.owner_name], [537, key(`${s.token}:owner`)], [564, "Signed on the owner's behalf by JNRPro"], [591, others.length ? "Owner's typed name, as the last resident signed" : "Owner's typed name, as the resident signed"], [618, 'Sent for signing by staff, signed in to JNRPro']].forEach(([y, v]) => cell(one, y, v));
  cell(one, 645, s.owner_name, { size: 16, face: script });

  // Its list of what was done, in the paper's own order. Rows 1–9 are the resident's, 10–17 the owner's.
  const [bug, mold, stock] = [has(9), has(10), has(12)];
  // [page, y of its time, done (null: the sending of it), y of its name where the row has two lines].
  const audit = [[one, 708.5, true], [one, 735.5, bug], [one, 762.5, bug], [one, 789.5, true], [one, 816.5, true], [one, 843.5, stock], [one, 872.2, mold, 866], [two, 49.7, mold, 43.6], [two, 78.4, true],
    [two, 105.4, null], [two, 132.4, bug], [two, 159.4, bug], [two, 186.4, true], [two, 213.4, stock], [two, 242.1, mold, 236.1], [two, 272.6, mold, 266.4], [two, 301.2, true]];
  audit.forEach(([page, y, done, nameY = y], n) => {
    const when = done === null ? s.sent_when : !done ? 'Not part of this lease' : n < 9 ? first.when : s.done_when;
    write(page, when, 83, y, { w: 126, size: 7.5 });
    if (done !== false) write(page, n < 9 ? first.name : s.owner_name, 258, nameY, { w: 106, size: 7.5 });
    if (done === null) write(page, 'sent the documents for signing', 368, y, { w: 200, size: 8.5 });
  });

  // Under it, what makes the record whole: how it was sent, what was agreed to, and what was read.
  let y = 350;
  const say = (label, value) => {
    two.drawText(plain(label), { x: 36, y: HIGH - y, size: 8.5, font: bold, color: ink });
    let row = '';
    for (const word of [...plain(value).split(' '), null]) {
      const next = row ? `${row} ${word}` : word;
      if (word === null || (row && light.widthOfTextAtSize(next, 8.5) > 410)) { two.drawText(row, { x: 160, y: HIGH - y, size: 8.5, font: light, color: ink }); y += 11.5; row = word || ''; } else row = next;
    }
    y += 5;
  };
  say('Lease', `${s.ref}, Apt. ${s.unit_no}, ${s.building}`);
  say('Also signed and dated', NAMES.filter(([k]) => has(k) && ![9, 10, 11].includes(k)).map(([, n]) => n).join(', ') || 'Nothing else');
  say('Link sent', s.sent_when);
  say('First opened', first.viewed || '-');
  say('Signed', first.when);
  say('Device', first.device || 'Unknown');
  // The paper's certificate has room for one resident: the others who signed are here, with the same facts.
  others.forEach((r, n) => {
    write(two, r.name, 36, y + 17, { size: 14, face: script, w: 118, up: 0 });
    say(`Resident ${n + 2}`, `${r.name}, initials ${r.initials}. Signed ${r.when}, on their own private link, first opened ${r.viewed || '-'}. From ${r.ip || 'an unknown address'}, ${browserOf(r.device)}. Signer ${key(`${r.key}:resident`)}.`);
  });
  say('Fingerprint (SHA-256)', `${s.fingerprint} - of the lease exactly as the resident was shown it, before signing`);
  say(others.length ? 'Each resident agreed to' : 'The resident agreed to', s.agreed);
  say('Owner', `${s.owner_name}, signed by the owner's representative through JNRPro on the owner's behalf, at the same time as the ${others.length ? 'last resident' : 'resident'}.`);
  say('Law', 'Signed under the Texas Uniform Electronic Transactions Act (Business and Commerce Code ch. 322) and the federal E-SIGN Act.');
  return Buffer.from(await doc.save());
}
