import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { DATA_DIR } from './config.js';
import { PET_FIELDS } from './leaseTerms.js';
import { SEP } from './inspectionForm.js';
import { usDate, usPhone } from './usFormat.js';

// The staff's lease paper, "Lease Form V6" (2026-12-29): legal size, 25 pages. This file knows where each
// blank of it is and what goes there. The paper itself is not in this repository, which anybody can read: a
// master puts it on the server once (POST /api/leasing/lease-form) and it stays with the app's own files.
// Until it is there, leases are made on the package before it (server/leaseContract.js).
//
// Its pages, 0-based: 0–7 the Apartment Lease Contract (0 = Lease Details, 7 = the signatures), 8 Bed Bug
// Addendum, 9 Mold Addendum, 10–11 Inventory and Condition Form, 12–19 Rules and Regulations (14 = the office's
// contacts, 19 = violation charges and signatures), 20 Animal Addendum, 21 Resident Information and Vehicles,
// 22 Floodplain and Flood Notice, 23–24 the e-signature certificate, which only a lease signed online gets.
//
// It is the form as the staff wrote it. Only what is one property's own is left open on it, so it serves every
// property: the property's name, address, owner and office contacts, the animal's fee and rent, and the ticks.
// Places are x from the left and y from the top to the foot of the letters, in points. A new revision of the
// paper means reading the places again, so the server takes only the file these places were read from.

export const FORM = {
  key: 'lease-form-v6', pages: 25, sha256: '972f0e9d369918b2bf5ba5e12f11a82a614222d4eccaeec5be8716929aa83062',
  // What the paper's own rules say (Rules 1): $50 if the rent is not in by the 3rd, then $5 a day up to 10 days, and a
  // month's late fees are at most $100 or 10% of its rent, whichever is less.
  late_initial: 50, late_daily: 5, late_days: 10, late_cap: 100,
};
const HIGH = 1008;
const FILE = `${DATA_DIR}/leasing/lease-form-v6.pdf`;
const LEASE = [0, 1, 2, 3, 4, 5, 6, 7];
const ANIMAL = 20;
const CERTIFICATE = [23, 24];
// Amounts the rules printed on the paper state, for a property whose lease settings say nothing else.
const PRINTED = { animal_initial: 100, animal_daily: 10, insurance_amount: 100000, device_extra: 5, pet_fee: 300, pet_rent: 10 };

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
  ['animal', /\b(pet|animal)/i, 111, 699.2, 88], ['cable', /cable|satellite|tv\b/i, 294, 699.2, 78], ['internet', /internet|wifi|wi-fi/i, 491, 699.2, 61],
  ['package', /package|locker/i, 111, 712.2, 88], ['pest', /pest/i, 294, 712.2, 78], ['storm', /storm|drainage/i, 491, 712.2, 61],
  ['trash', /^(?!.*(water|sewer)).*(trash|garbage)/i, 111, 725.1, 88], ['washer', /washer|dryer/i, 294, 725.1, 78],
];
const OTHER_CHARGES = [738.1, 751.2, 764.1, 777.1];

/**
 * Fill the paper in. `pages` are all 25; `p` is contractRow() (server/leaseContract.js). `base`: the month's rent;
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
  const ownerAddress = d.notice_address || [p.c_address, p.c_city, [p.c_state, p.c_zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || [street, cityLine].filter(Boolean).join(', ');
  const phone = (v) => usPhone(v) || v || '';
  const people = p.people || [];
  const residents = [{ name: p.tenant, phone: p.tenant_phone, email: p.tenant_email }, ...people.filter((o) => o.signs)];
  const occupants = people.filter((o) => !o.signs);
  const home = p.household || { vehicles: [], emergency: [] };
  const pets = t.pets || [];

  // ---- Lease Details ----
  onto(residents.map((r) => r.name), 12).forEach((n, k) => put(0, k ? 40 : 84, 125 + 14 * k, n, { w: k ? 252 : 208, up: 3 }));
  put(0, 367, 125, owner, { w: 206, up: 3 });
  put(0, 320, 139, d.dba || (property !== owner ? property : ''), { w: 252, up: 3 });
  put(0, 320, 153, ownerAddress, { w: 252, up: 3, size: 8.5 });
  onto(occupants.map((o) => o.name), 8).forEach((n, k) => put(0, k ? 320 : 367, 181 + 14 * k, n, { w: k ? 252 : 206, up: 3 }));
  put(0, 104, 326.7, street, { w: 430 });
  put(0, 103, 339.8, p.unit_no, { w: 90 });
  put(0, 224, 339.8, city, { w: 172 });
  put(0, 428, 339.8, state, { w: 20 });
  put(0, 473, 339.8, zip, { w: 72 });
  put(0, 156, 359.8, usDate(p.start_date), { w: 138 });
  put(0, 390, 359.8, usDate(p.end_date), { w: 136 });
  put(0, 53, 392.7, weekly || cash(base), { w: 100 });
  put(0, 198, 392.7, cash(p.security_deposit), { w: 100 });
  if (part) put(0, 53, 424.1, cash(part[0]), { w: 100 });
  tick(0, 43.2, 437.6, part?.[1] === 'first');
  tick(0, 43.2, 462.4, part?.[1] !== 'first' && !weekly); // as the staff's form comes
  if (!p.no_late_fees && Number(t.late_initial) > 0) {
    tick(0, 43.2, 522.8);
    put(0, 64, 522.8, cash(t.late_initial), { w: 82 });
    if (Number(t.late_daily) > 0) {
      tick(0, 293.2, 522.8);
      put(0, 314, 522.8, cash(t.late_daily), { w: 118 });
      put(0, 456, 522.8, t.late_days || FORM.late_days, { w: 20 });
    }
    put(0, 230, 535.9, '3rd', { w: 60 });
  }
  put(0, 53, 579.8, cash(d.returned_fee), { w: 100 });
  put(0, 126, 611.4, cash(d.reletting), { w: 34, size: 8 });
  if (Number(d.early_fee) > 0) {
    put(0, 198, 568.8, cash(d.early_fee), { w: 118 });
    put(0, 240, 581.7, d.early_notice_days, { w: 34 });
    put(0, 314, 618.8, d.early_pay_days, { w: 26 });
  }
  put(0, 430, 581.8, cash(d.animal_initial ?? PRINTED.animal_initial), { w: 57 });
  put(0, 434, 605.8, cash(d.animal_daily ?? PRINTED.animal_daily), { w: 57 });
  put(0, 371, 653.7, cash(d.insurance_charge), { w: 145 });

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
  put(0, 211, 821, cash(d.electric_charge), { w: 74 });
  put(0, 132, 865.1, cash(d.device_charge), { w: 66 });
  put(0, 379, 865.1, cash(d.device_extra ?? PRINTED.device_extra), { w: 66 });
  put(0, 245, 878, cash(d.insurance_amount ?? PRINTED.insurance_amount), { w: 74 });

  // ---- 2.1: what they are given to get in ----
  const keys = [[d.apt_keys, 'apartment key'], [d.mailbox_keys, 'mailbox key'], [d.gate_cards, 'gate card/remote']].filter(([n]) => Number(n) > 0).map(([n, what]) => `${n} ${what}${Number(n) > 1 ? 's' : ''}`);
  put(1, 82, 422.7, keys.join(', '), { w: 208 });

  // ---- 32: the lines left open under the Special Provisions take what this lease has and the form has no box for ----
  const isPet = (f) => /\b(pet|animal)/i.test(f.label);
  const more = [];
  const admin = sum(once.filter((f) => /admin/i.test(f.label)));
  if (admin > 0) more.push(`ADMINISTRATION FEE: $${cash(admin)}, ONE TIME.`);
  if (weekly) more.push(`RENT IS $${cash(parseFloat(weekly.replace(/,/g, '')))} A WEEK, DUE ${usDate(p.start_date)} AND EVERY 7 DAYS AFTER.`);
  const rest = once.filter((f) => !/admin/i.test(f.label) && !isPet(f) && !/security deposit/i.test(f.label) && Number(f.amount) > 0);
  if (rest.length) more.push(`ONE-TIME CHARGES: ${rest.map((f) => `${f.label} $${cash(f.amount)}`).join(', ')}.`.toUpperCase());
  more.forEach((line, k) => put(7, 337, [233, 246, 260][k], line, { w: 238, up: 3, size: 9.5 }));

  // ---- the Bed Bug and Mold Addendums: which apartment ----
  put(8, 84, 158.9, p.unit_no, { w: 78 });
  put(8, 178, 158.9, property, { w: 101 });
  put(8, 165, 218.8, street, { w: 111 });
  put(8, 58, 250.9, city, { w: 200 });
  put(8, 58, 267, state, { w: 124 });
  put(8, 218, 267, zip, { w: 44 });
  put(9, 84, 158.9, p.unit_no, { w: 196 });
  put(9, 67, 175, property, { w: 216 });
  put(9, 165, 234.9, street, { w: 111 });
  put(9, 58, 299.2, cityLine, { w: 228 });

  // ---- the Inventory and Condition Form ----
  onto(residents, 6).forEach((r, k) => {
    const y = 65.4 + 12.5 * k;
    put(10, 104, y, r.name, { w: 208, up: 0.6, size: 8.5 });
    put(10, 369, y, phone(r.phone), { w: 85, up: 0.6, size: 8.5 });
    if (!k) put(10, 497, y, phone(home.work_phone), { w: 77, up: 0.6, size: 8.5 });
  });
  put(10, 154, 140.9, property, { w: 418, up: 0.6, size: 8.5 });
  put(10, 189, 156.4, [street, cityLine].filter(Boolean).join(', '), { w: 254, up: 0.6, size: 8.5 });
  put(10, 478, 156.4, p.unit_no, { w: 94, up: 0.6, size: 8.5 });
  tick(10, 208.6, 238.7);
  put(11, 439, 759.5, usDate(p.move_in_date || p.start_date), { w: 132, up: 0.6, size: 8.5 });
  if (p.inspection && !p.renewed_from) fillCondition(pages, p.inspection, { font, light, ink });

  // ---- the Rules and Regulations: the property, and how to reach its office ----
  put(12, 270, 75.6, property, { w: 126 });
  put(12, 428, 75.6, p.unit_no, { w: 36 });
  const office = phone(d.office_phone || place.phone || p.c_phone) || '____________';
  const line = { up: 0, size: 9.5 };
  put(14, 153, 475.5, office, { w: 62, ...line });
  put(14, 248, 475.5, d.office_email || place.email || '________________________', { w: 140, ...line });
  put(14, 415.5, 475.5, office, { w: 62, ...line });
  put(14, 75, 488.5, phone(d.emergency_phone) || office, { w: 64, ...line });
  put(14, 92, 501.3, String(d.office_hours || 'posted at the office').replace(/\.\s*$/, ''), { w: 257, ...line });
  put(19, 426, 879.7, p.unit_no, { w: 36 });

  // ---- the Animal Addendum ----
  put(20, 155, 75.6, p.unit_no, { w: 38 });
  const ROWS = [120, 139, 158, 177, 195, 214, 233, 252, 270, 289];
  pets.forEach((pet, k) => PET_FIELDS.forEach(([key], r) => put(20, k ? 402 : 218, ROWS[r], pet[key], { w: 175, up: 5 })));
  const each = (n) => (pets.length && n > 0 ? n / pets.length : 0);
  put(20, 177, 313, cash(each(sum(once.filter((f) => isPet(f) && !/deposit/i.test(f.label)))) || (d.pet_fee ?? PRINTED.pet_fee)), { w: 30, up: 0, size: 9.5 });
  put(20, 149, 343.8, cash(each(named.get('animal')) || (d.pet_rent ?? PRINTED.pet_rent)), { w: 26, up: 0, size: 9.5 });
  put(20, 56, 358.5, cash(each(sum(once.filter((f) => isPet(f) && /deposit/i.test(f.label))))), { w: 48 });
  put(20, 40, 429.5, d.banned_breeds, { w: 158 });
  const care = t.caretaker || {};
  put(20, 42, 788, care.name, { w: 202, up: 3 });
  put(20, 258, 788, phone(care.phone), { w: 130, up: 3 });
  put(20, 401, 788, care.address, { w: 176, up: 3 });

  // ---- Resident Information and Vehicles ----
  put(21, 416, 74.6, p.unit_no, { w: 38 });
  const all = [...residents.map((r) => ({ ...r, as: 'Resident', age: r.minor ? 'Minor' : 'Adult' })), ...occupants.map((o) => ({ ...o, as: 'Occupant', age: o.minor ? 'Minor' : 'Adult' }))];
  const six = all.length <= 6 ? all : [...all.slice(0, 5), { name: all.slice(5).map((o) => o.name).join(', '), as: 'Occupants' }];
  six.forEach((o, k) => {
    const y = [148, 167.5, 187.5, 207, 227.5, 246.5][k];
    [[44, o.name, 146], [196, o.as, 75], [277, o.age, 56], [339, phone(o.phone), 90], [435, o.email, 143]].forEach(([x, v, w]) => put(21, x, y, v, { w, up: 6, size: 8.5 }));
  });
  (home.emergency || []).slice(0, 2).forEach((c, k) => [[44, c.name, 146], [196, c.relationship, 90], [292, phone(c.phone), 90], [387, c.address, 190]].forEach(([x, v, w]) => put(21, x, [303.5, 323.5][k], v, { w, up: 6, size: 8.5 })));
  const cars = (home.vehicles || []).filter((v) => v.model || v.plate);
  cars.slice(0, 4).forEach((v, k) => [[43, v.year, 42], [90, v.model, 124], [220, v.color, 62], [288, v.plate, 93]].forEach(([x, s, w]) => put(21, x, [437.5, 456.5, 477, 496.5][k], s, { w, up: 6, size: 8.5 })));
  put(21, 44, 612, home.insurer, { w: 137, up: 6, size: 8.5 });
  put(21, 188, 612, home.policy_no, { w: 95, up: 6, size: 8.5 });
  put(21, 301, 791, p.tenant, { w: 176, up: 3 });

  // ---- Floodplain and Flood Notice ----
  put(22, 37, 118.5, property, { w: 197, size: 11, up: 0 });
  put(22, 246, 118.5, [street, `Apt. ${p.unit_no}`, cityLine].filter(Boolean).join(', '), { w: 330, size: 11, up: 0 });
  put(22, 124, 166.7, owner, { w: 192, size: 10.5, up: 0 });
  tick(22, 380.3, 166.7, !!p.flood_zone, 8.7);
  tick(22, 429.9, 166.7, !p.flood_zone, 8.7);
  put(22, 140, 298.4, owner, { w: 192, size: 10.5, up: 0 });
  tick(22, 396, 298.4, !!p.flooded_recently, 8.7);
  tick(22, 445.6, 298.4, !p.flooded_recently, 8.7);
  residents.slice(0, 3).forEach((r, k) => put(22, 329, [663, 703, 742][k], r.name, { w: 153, up: 3 }));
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
    'Walls and paint': at(10, L, 276), Ceiling: at(10, L, 339), 'Floor or carpet': at(10, L, 364), 'Doors, stops, locks': at(10, L, 389), 'Windows, latches, screens': at(10, L, 401), 'Blinds or coverings': at(10, L, 414),
    'Light fixtures, bulbs': at(10, L, 351), 'Outlets, switches, vents': at(10, L, 314), 'Closets, shelves': at(10, L, 426), 'Ceiling fan': at(10, L, 916),
  },
  Kitchen: {
    'Walls and ceiling': at(10, L, 515, 578), Floor: at(10, L, 603), 'Cabinets, drawers, handles': at(10, L, 665), Countertops: at(10, L, 678), 'Sink, faucet, disposal': at(10, L, 753), 'Stove/oven, burners, pans': at(10, L, 690),
    'Vent hood and fan': at(10, L, 703), 'Refrigerator, shelves': at(10, L, 715), Dishwasher: at(10, L, 740), Microwave: at(10, L, 765), 'Leaks, water stains, mold': at(10, LONG.left, 790),
  },
  'Bedroom 1': bed(10, R, LONG.right, [774, 786, 799, 811, 824, 836, 849, 874, 886, 899, 911, 924, 949]),
  'Bedroom 2': bed(11, L, LONG.left, [56, 78, 89, 100, 111, 122, 134, 156, 167, 178, 189, 200, 223]),
  'Bedroom 3': bed(11, R, LONG.right, [56, 78, 89, 100, 111, 122, 134, 156, 167, 178, 189, 200, 223]),
  'Bathroom 1': bath(11, L, LONG.left), 'Bathroom 2': bath(11, R, LONG.right),
  'Entry, Halls and Exterior': {
    'Front door, lock, viewer': at(10, LONG.left, 942), 'Hall walls and floor': at(10, R, 508, 596), 'Baseboards and trim': at(10, R, 558), 'Patio/balcony and door': at(10, R, 697, 735), 'Patio light': at(11, R, 627),
    'Exterior storage': at(10, R, 747), 'Garage, carport, opener': [...at(10, L, 904), ...at(11, R, 693)], Fireplace: at(10, L, 954), 'Water heater closet': at(10, L, 966), 'A/C closet and filter': at(10, L, 879),
    Thermostat: at(10, L, 841), 'Cable/internet outlets': at(10, L, 866), 'Washer/dryer connections': at(10, L, 891),
  },
  'Safety and Pests': {
    'Smoke alarms (tested)': at(11, [508, 66], 638), 'Other detectors, alarm system': at(11, R, 649, 660), 'Fire extinguisher (gauge)': at(11, [508, 66], 682), 'Door knob locks': at(11, R, 527), 'Keyed deadbolt': at(11, R, 538),
    'Keyless bolting device': at(11, R, 549, 561), 'Door viewer': at(11, R, 605), 'Window latches': at(11, R, 616), 'Sliding door pin lock, bar': at(11, R, 583, 594), 'Gate card or remote': at(11, R, 704), 'Pests (bed bugs, roaches, rodents)': at(11, R, 737),
  },
};
// On a line named only "Other", what it is has to be said too.
const SAID = { 'Exterior storage': 'Storage', 'Water heater closet': 'Water heater closet', 'Towel bar, paper holder': 'Towel bar' };
// "Bedroom (describe which one)": the blank of each.
const WHICH = { 'Bedroom 1': [10, 436, 761.5], 'Bedroom 2': [11, 156, 45], 'Bedroom 3': [11, 436, 45], 'Bathroom 1': [11, 139, 247.7], 'Bathroom 2': [11, 419, 247.7] };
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

// Each signature line: [page, x, y of the line, its end, x of the date (null: none), x of the printed name, the most its letters are].
const RESIDENT_SIGNS = [[7, 316, 364, 491, 497], [8, 36, 749, 211, 216], [9, 36, 488, 211, 216], [11, 171, 910, 401, 480, null, 13], [19, 39, 902, 224, 235, null, 16], [20, 39, 821, 224, 235], [21, 39, 791, 288, 491], [22, 39, 663, 317, 495]];
const OWNER_SIGNS = [[7, 315, 572, 576, null], [8, 316, 749, 486, 491], [9, 316, 488, 486, 491], [11, 170, 926, 401, 480, null, 13], [19, 309, 935, 502, 514, null, 16], [20, 309, 854, 502, 514], [21, 39, 824, 288, 491], [22, 39, 600, 317, 495, 329]];
// "Your Initials" and "Initials of Our Representative" are at the foot of the Rules and of every page after them.
const INITIALLED = [12, 22];
const INITIALS = { y: 985.8, resident: 100, owner: 299 };
// The pages of a move-in inspection's notes and pictures follow the package, letter size, with their own foot (server/inspectionPdf.js).
const RECORD_FOOT = { y: 765, resident: 95, owner: 338 };

const NAMES = [[8, 'Bed Bug Addendum'], [9, 'Mold Information and Prevention Addendum'], [10, 'Inventory and Condition Form'], [12, 'Rules and Regulations'], [20, 'Animal Addendum'], [21, 'Resident Information and Vehicles'], [22, 'Floodplain and Flood Notice']];

/** A browser as people call it, from what it says of itself. */
export function browserOf(agent) {
  const a = String(agent || '');
  const [, name, version] = [['Edge', /Edg\w*\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+)[^ ]* .*Safari/]]
    .map(([n, re]) => [re.exec(a), n, re.exec(a)?.[1]]).find(([m]) => m) || [];
  const on = /iPhone|iPad/.exec(a)?.[0] || (/Android/.test(a) ? 'Android' : /Windows/.test(a) ? 'Windows' : /Mac OS X/.test(a) ? 'Mac' : /Linux/.test(a) ? 'Linux' : '');
  return name ? `${name} ${version}${on ? ` on ${on}` : ''}` : a.slice(0, 80) || 'Unknown';
}

/**
 * The signed copy: the resident's and the owner's signatures, dates and initials where the paper has a line for
 * them, and its certificate, filled in, at the end. `s` is the signing (server/leaseSigning.js), with its times as
 * they are read; `unsigned` the lease exactly as the resident was shown it.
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
  const date = usDate(s.signed_day);
  for (const [who, lines] of [[s.signed_name, RESIDENT_SIGNS], [s.owner_name, OWNER_SIGNS]]) {
    for (const [k, x, y, end, dateX, nameX, most = 20] of lines) {
      const page = pageOf(k);
      if (!page) continue;
      write(page, who, x + 4, y, { w: end - x - 8, size: most, face: script, least: 8, up: 3 });
      if (dateX) write(page, date, dateX, y, { up: 3 });
      if (nameX) write(page, who, nameX, y, { w: 153, up: 3 });
    }
  }
  order.forEach((k, n) => {
    const foot = k >= FORM.pages ? RECORD_FOOT : k >= INITIALLED[0] && k <= INITIALLED[1] ? INITIALS : null;
    if (!foot) return;
    write(shown[n], s.initials, foot.resident, foot.y, { size: 12, face: script, w: 60 });
    write(shown[n], initialsOf(s.owner_name), foot.owner, foot.y, { size: 12, face: script, w: 60 });
  });

  // ---- the certificate ----
  const [one, two] = await doc.copyPages(await PDFDocument.load(paper()), CERTIFICATE);
  doc.addPage(one); doc.addPage(two);
  const total = doc.getPageCount();
  const cell = (page, y, value, more = {}) => write(page, value, 229, y, { w: 340, ...more });
  const has = (k) => order.includes(k);
  cell(one, 121, 'Completed: signed by both parties');
  cell(one, 148, `${s.ref}-${s.fingerprint.slice(0, 16).toUpperCase()}`);
  cell(one, 175, s.signed_when);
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
    if (rows.length * (size + 1.4) <= 26) break;
  }
  rows.forEach((r, n) => cell(one, 226 - ((rows.length - 1) * (size + 1.4)) / 2 + n * (size + 1.4) + size * 0.36, r, { size, w: 346, up: 0 }));
  const key = (who) => sha(`${s.token}:${who}`).slice(0, 32);
  [[292.5, s.signed_name], [319.5, key('resident')], [346.5, s.signed_ip || 'Unknown'], [373.5, 'Typed name and initials, on the signing page'], [400.5, 'Private link sent to the resident'], [427.5, browserOf(s.signed_device)]].forEach(([y, v]) => cell(one, y, v));
  cell(one, 454.5, s.signed_name, { size: 16, face: script });
  [[494.2, s.owner_name], [521.2, key('owner')], [548.2, "Signed on the owner's behalf by JNRPro"], [575.2, "Owner's typed name, as the resident signed"], [602.2, 'Sent for signing by staff, signed in to JNRPro']].forEach(([y, v]) => cell(one, y, v));
  cell(one, 629.2, s.owner_name, { size: 16, face: script });

  // Its list of what was done, in the paper's own order. Rows 1–9 are the resident's, 10–17 the owner's.
  const [bug, mold, stock] = [has(8), has(9), has(11)];
  // [page, y of its time, done (null: the sending of it), y of its name where the row has two lines].
  const audit = [[one, 692.9, true], [one, 719.9, bug], [one, 746.9, bug], [one, 773.9, true], [one, 800.9, true], [one, 827.9, stock], [one, 856.6, mold, 850.4], [two, 49.7, mold, 43.6], [two, 78.4, true],
    [two, 105.4, null], [two, 132.4, bug], [two, 159.4, bug], [two, 186.4, true], [two, 213.4, stock], [two, 242.1, mold, 236.1], [two, 272.6, mold, 266.4], [two, 301.2, true]];
  audit.forEach(([page, y, done, nameY = y], n) => {
    const when = done === null ? s.sent_when : done ? s.signed_when : 'Not part of this lease';
    write(page, when, 83, y, { w: 126, size: 7.5 });
    if (done !== false) write(page, n < 9 ? s.signed_name : s.owner_name, 258, nameY, { w: 106, size: 7.5 });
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
  say('Also signed and dated', NAMES.filter(([k]) => has(k) && ![8, 9, 10].includes(k)).map(([, n]) => n).join(', ') || 'Nothing else');
  say('Link sent', s.sent_when);
  say('First opened', s.viewed_when || '-');
  say('Signed', s.signed_when);
  say('Device', s.signed_device || 'Unknown');
  say('Fingerprint (SHA-256)', `${s.fingerprint} - of the lease exactly as the resident was shown it, before signing`);
  say('The resident agreed to', s.agreed);
  say('Owner', `${s.owner_name}, signed by the owner's representative through JNRPro on the owner's behalf, at the same time as the resident.`);
  say('Law', 'Signed under the Texas Uniform Electronic Transactions Act (Business and Commerce Code ch. 322) and the federal E-SIGN Act.');
  return Buffer.from(await doc.save());
}
