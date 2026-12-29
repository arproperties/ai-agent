import { db } from './db.js';
import { apart, keepOwn, mustPlace, over, placeOfBuilding } from './placeStore.js';

// What the lease package (server/leasePackage.js) fills in besides the lease's own rent and dates.
//
// The usual amounts and the office's details are "lease defaults": one list for the whole app, which
// staff change whenever they like (Francis, 2026-12-12: "we don't want fixed amounts"). A property can have its
// own where it differs (server/placeStore.js). A new lease
// starts from them; what one lease says of its own is kept on it, in lease_bookings.contract_terms:
// its late fees and its animals. The admin fee and the animal fee, rent and deposit are charge lines
// of the lease (its `fees`), so what is printed is what is billed.

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// [key, name, kind, most]: money is an amount, count a whole number, text words.
export const DEFAULT_FIELDS = [
  ['owner_name', 'Owner (legal name)', 'text'],
  ['dba', 'Doing business as', 'text'],
  ['manager', 'Manager / owner’s representative', 'text'],
  ['notice_address', 'Address for notices and service', 'text'],
  ['office_phone', 'Office phone', 'text'],
  ['emergency_phone', '24-hour emergency line', 'text'],
  ['office_email', 'Office email', 'text'],
  ['portal', 'Resident portal', 'text'],
  ['office_hours', 'Office hours', 'text'],
  ['security_deposit', 'Security deposit', 'money'],
  ['admin_fee', 'Administration fee', 'money'],
  ['late_initial', 'Initial late fee', 'money'],
  ['late_daily', 'Daily late fee', 'money'],
  ['returned_fee', 'Returned or rejected payment fee', 'money'],
  ['reletting', 'Reletting charge', 'money'],
  ['early_fee', 'Early termination fee (empty: no option)', 'money'],
  ['early_notice_days', 'Early termination: days of notice', 'count'],
  ['early_pay_days', 'Early termination: fee due within days', 'count'],
  ['animal_initial', 'Unauthorized animal: initial charge (max 100)', 'money', 100],
  ['animal_daily', 'Unauthorized animal: daily charge (max 10)', 'money', 10],
  ['insurance_amount', 'Required liability insurance', 'money'],
  ['insurance_charge', 'Insurance violation charge a month', 'money'],
  ['electric_charge', 'Electricity not in tenant’s name (max 50)', 'money', 50],
  ['apt_keys', 'Apartment keys given', 'count'],
  ['mailbox_keys', 'Mailbox keys given', 'count'],
  ['gate_cards', 'Gate cards / remotes given', 'count'],
  ['device_charge', 'Access device charge at move-in', 'money'],
  ['device_extra', 'Each extra or replacement device', 'money'],
  ['pet_fee', 'Animal fee, per animal', 'money'],
  ['pet_rent', 'Animal rent a month, per animal', 'money'],
  ['pet_deposit', 'Animal deposit, per animal', 'money'],
  ['banned_breeds', 'Breeds our insurer does not allow', 'text'],
];

const tidy = (value, [key, name, kind, most], out) => {
  const v = String(value ?? '').trim();
  if (!v) return;
  if (kind === 'text') { out[key] = v.slice(0, 200); return; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a number.`);
  if (kind === 'count' && !Number.isInteger(n)) throw bad(`${name} is a whole number.`);
  if (most != null && n > most) throw bad(`${name} can be at most ${most}.`);
  out[key] = Math.round(n * 100) / 100;
};

/** The lease defaults as saved; a field never filled in is left out. The usual ones, which a property may differ from. */
async function usual() {
  const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'lease_defaults'").get();
  return row ? JSON.parse(row.value) : {};
}

/** The lease defaults a lease in this building starts from: the usual ones, with its property's own over them. */
export async function getDefaults(buildingId = null) {
  const [base, place] = [await usual(), await placeOfBuilding(buildingId)];
  return place ? over(base, place.lease) : base;
}
/** The same, for a property's own page. */
export const placeDefaults = async (place) => over(await usual(), place.lease);

/** Save the whole list of lease defaults: an empty field clears it. `placeId`: that property's, where they differ from the usual ones. */
export async function saveDefaults(body = {}, placeId = null) {
  const out = {};
  for (const f of DEFAULT_FIELDS) tidy(body[f[0]], f, out);
  if (placeId) {
    const p = await mustPlace(placeId);
    const base = await usual();
    const lease = apart(base, out, p.lease, DEFAULT_FIELDS.map(([k]) => k));
    await keepOwn(p.id, 'lease', lease);
    return over(base, lease);
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('lease_defaults', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(out));
  return out;
}

// One animal on the Animal Addendum, as its table's rows.
export const PET_FIELDS = [
  ['type', 'Type (dog, cat, etc.) and sex'], ['breed', 'Breed'], ['color', 'Color and markings'], ['weight', 'Weight now / when full grown'],
  ['age', 'Age'], ['name', 'Name'], ['fixed', 'Spayed or neutered (Y/N)'], ['license', 'City license or tag no.'],
  ['rabies', 'Rabies vaccination date / expires'], ['vet', 'Veterinarian name and phone'],
];

/**
 * A lease's own contract terms, from the form, as kept (JSON) or null for none:
 * { late_initial, late_daily, pets: [{ type, breed, … }], caretaker: { name, phone, address }, people: [{ name, signs, … }] }.
 * Late fees left empty are none of the lease's own: the company-wide late fee rule applies to it.
 * `limits`: how far its late fees go, by the paper it is made on ({ late_days, late_cap }, server/leaseForm.js). That is
 * the server's to say, so it is never taken from the form. Without it: 7 days, and 10% of the month's rent.
 */
export function cleanTerms(t, limits = null) {
  if (t == null || t === '') return null;
  if (typeof t !== 'object' || Array.isArray(t)) throw bad('The contract details did not arrive.');
  const out = {};
  tidy(t.late_initial, ['late_initial', 'The initial late fee', 'money'], out);
  tidy(t.late_daily, ['late_daily', 'The daily late fee', 'money'], out);
  if ('late_daily' in out && !('late_initial' in out)) throw bad('Enter the initial late fee too.');
  if (limits?.late_days && 'late_initial' in out) Object.assign(out, { late_days: Number(limits.late_days), late_cap: Number(limits.late_cap) });
  const pets = (Array.isArray(t.pets) ? t.pets : []).map((p) => Object.fromEntries(PET_FIELDS.map(([k]) => [k, String(p?.[k] ?? '').trim().slice(0, 120)]).filter(([, v]) => v)))
    .filter((p) => Object.keys(p).length);
  if (pets.length > 2) throw bad('At most 2 animals per apartment.');
  if (pets.length) out.pets = pets;
  const c = t.caretaker || {};
  const caretaker = Object.fromEntries(['name', 'phone', 'address'].map((k) => [k, String(c[k] ?? '').trim().slice(0, 200)]).filter(([, v]) => v));
  if (Object.keys(caretaker).length) out.caretaker = caretaker;
  // Who else is on the lease: those who sign it too, and those who only live there. An empty list is kept: nobody else.
  if (Array.isArray(t.people)) {
    const word = (v, most) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, most);
    out.people = t.people.map((p) => ({ name: word(p?.name, 150), ...(p?.signs ? { signs: true } : {}), ...(p?.minor ? { minor: true } : {}), ...(word(p?.phone, 40) ? { phone: word(p.phone, 40) } : {}), ...(word(p?.email, 200) ? { email: word(p.email, 200) } : {}) }))
      .filter((p) => p.name).slice(0, 14);
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

/** A lease's kept terms, read back: {} when it has none. */
export const termsOf = (b) => {
  const t = b?.contract_terms;
  if (!t) return {};
  return typeof t === 'string' ? JSON.parse(t) : t;
};
