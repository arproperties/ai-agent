import { db } from './db.js';
import { GIVEN } from './placeGiven.js';
import { usPhone, emailProblem, zipProblem } from './usFormat.js';

// The properties (prop_places): what people call the place they live in, like "The Gates at Sour Lake".
// A property has one or more buildings (prop_buildings.place_id) and what is its own: its name, address,
// phone and email, and where it differs from the usual settings of the office, its own lease amounts
// (server/leaseTerms.js), application fees and rules (server/applications.js) and texts (server/sms.js).
//
// The usual settings stay what they were, for every property. `lease`, `application` and `texts` keep only
// what is different here, as JSON: a value, or null for "nothing" where the usual one has something. So a
// change to the usual late fee reaches every property that has not set one of its own.
//
// prop_buildings.signs_as is the property's name, kept the same as here for what prints it.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const own = (r) => r && { ...r, lease: JSON.parse(r.lease), application: JSON.parse(r.application), texts: JSON.parse(r.texts) };

export const placeById = async (id) => own(await db.prepare('SELECT * FROM prop_places WHERE id = ?').get(Number(id) || 0)) || null;
export const placeOfBuilding = async (buildingId) => (buildingId
  ? own(await db.prepare('SELECT p.* FROM prop_places p JOIN prop_buildings b ON b.place_id = p.id WHERE b.id = ?').get(Number(buildingId) || 0)) : null) || null;
export const allPlaces = async () => (await db.prepare('SELECT * FROM prop_places ORDER BY lower(name)').all()).map(own);
export async function mustPlace(id) {
  const p = await placeById(id);
  if (!p) throw bad('Property not found', 404);
  return p;
}

/** The property the office's own settings were written for: the one whose texts were approved, else the first. Null when there is none. */
export const firstPlaceId = async () => (await db.prepare('SELECT id FROM prop_places ORDER BY (lower(name) = lower(?)) DESC, id LIMIT 1').get(GIVEN.name))?.id ?? null;

/** The usual settings with a property's own over them. */
export function over(usual, mine = {}) {
  const out = { ...usual };
  for (const [k, v] of Object.entries(mine)) if (v === null) delete out[k]; else out[k] = v;
  return out;
}
/**
 * What to keep of `next` for a property: only what is not the usual. What it already has of its own stays its
 * own, even where it is the same today. `keys`: the settings there are.
 */
export function apart(usual, next, was, keys) {
  const out = {};
  for (const k of keys) {
    const v = next[k] ?? null;
    if (k in was || v !== (usual[k] ?? null)) out[k] = v;
  }
  return out;
}
/** Keep one of a property's three lists of its own settings. */
export async function keepOwn(id, which, value) {
  if (!['lease', 'application', 'texts'].includes(which)) throw new Error(which);
  await db.prepare(`UPDATE prop_places SET ${which} = ? WHERE id = ?`).run(JSON.stringify(value), Number(id));
}

const FIELDS = { name: 120, phone: 40, email: 200, address: 300, city: 80, state: 2, zip: 10 };
/** The details of a property, as kept, from what was sent. Only the fields sent are in it. */
export function readPlace(body = {}) {
  const out = {};
  for (const [k, max] of Object.entries(FIELDS)) if (k in body) out[k] = text(body[k], max);
  if ('name' in out && !out.name) throw bad('Give the property a name.');
  if (out.phone) {
    if (out.phone.replace(/\D/g, '').length < 10) throw bad('Type the whole phone number, with the area code.');
    out.phone = usPhone(out.phone);
  }
  if (out.state) out.state = out.state.toUpperCase();
  if (out.state && !/^[A-Z]{2}$/.test(out.state)) throw bad('State is two letters, like TX.');
  for (const [k, problem] of [['email', emailProblem], ['zip', zipProblem]]) if (out[k] && problem(out[k])) throw bad(problem(out[k]));
  return out;
}

const named = (name, id = 0) => db.prepare('SELECT * FROM prop_places WHERE lower(name) = lower(?) AND id <> ?').get(name, Number(id) || 0);

/** The address in one line. */
export const addressOf = ({ address, city, state, zip }) => [address, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null;

/**
 * Add a property. `company`: the name of the one that owns it. What a lease says about the owner and the office
 * is its own from the first day, never another property's; the fees and amounts are the usual ones.
 */
export async function addPlace(body, company, by = null) {
  const p = readPlace({ name: '', ...body });
  if (await named(p.name)) throw bad(`There is already a property called ${p.name}.`, 409);
  const others = !!(await db.prepare('SELECT 1 FROM prop_places LIMIT 1').get());
  const lease = others ? { owner_name: text(company), dba: null, manager: null, notice_address: addressOf(p), office_phone: p.phone ?? null, emergency_phone: null, office_email: p.email ?? null, office_hours: null } : {};
  const cols = Object.keys(p);
  const { id } = await db.prepare(`INSERT INTO prop_places (${cols.join(', ')}, lease, created_by) VALUES (${cols.map(() => '?').join(', ')}, ?, ?) RETURNING id`)
    .run(...cols.map((c) => p[c]), JSON.stringify(lease), by);
  return placeById(id);
}

/** The property of that name, added when there is none: typed on a building's own form. */
export async function placeNamed(name, body, company, by = null) {
  const had = await named(text(name, FIELDS.name));
  return had ? own(had) : addPlace({ ...body, name }, company, by);
}

/** Change a property's details. Its name is on its buildings and its leases, so it changes there too. */
export async function updatePlace(id, body) {
  const was = await mustPlace(id);
  const p = readPlace(body);
  if (p.name && p.name !== was.name && was.name.toLowerCase() === GIVEN.name.toLowerCase()) throw bad('This name was given to the phone companies for the texts, so it stays.', 409);
  if (p.name && await named(p.name, id)) throw bad(`There is already a property called ${p.name}.`, 409);
  const cols = Object.keys(p);
  if (cols.length) await db.prepare(`UPDATE prop_places SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => p[c]), was.id);
  if (p.name && p.name !== was.name) await db.prepare('UPDATE prop_buildings SET signs_as = ? WHERE place_id = ?').run(p.name, was.id);
  // The office's details on its leases follow, unless somebody wrote other ones there.
  const now = await placeById(id);
  const lease = { ...now.lease };
  for (const [k, before, after] of [['notice_address', addressOf(was), addressOf(now)], ['office_phone', was.phone, now.phone], ['office_email', was.email, now.email]]) {
    if (k in lease && (lease[k] ?? null) === (before ?? null)) lease[k] = after ?? null;
  }
  if (JSON.stringify(lease) !== JSON.stringify(now.lease)) await keepOwn(id, 'lease', lease);
  return placeById(id);
}

/** The property whose own settings a change from this building goes to: { id, name }, or null while there is only one property, when they are the usual ones. */
export async function placeToSet(buildingId) {
  const p = await placeOfBuilding(buildingId);
  return p && (await allPlaces()).length > 1 ? { id: p.id, name: p.name } : null;
}

/** The properties somebody works with: { id, name, city }, for the switch in the menu. */
export async function placesToPick() {
  const { myLimit } = await import('./buildingAccess.js');
  const limit = myLimit();
  const rows = await db.prepare(`SELECT p.id, p.name, coalesce(p.city, min(b.city)) AS city FROM prop_places p JOIN prop_buildings b ON b.place_id = p.id
    ${limit ? 'WHERE b.id = ANY(?::int[])' : ''} GROUP BY p.id ORDER BY lower(p.name)`).all(...(limit ? [limit.ids] : []));
  return rows.map((p) => ({ ...p, city: p.city || (p.name.toLowerCase() === GIVEN.name.toLowerCase() ? GIVEN.city : null) }));
}

/**
 * What a list can be shown for (client PlacePick.jsx): { places: [{ id, name, city, buildings }], loose }, only what is
 * theirs. A building is { id, name, company_id }; `loose` are the ones that belong to no property.
 */
export async function spotsToPick() {
  const { onlyMine } = await import('./buildingAccess.js');
  const mine = onlyMine('b.id');
  const rows = await db.prepare(`SELECT b.id, b.name, b.company_id, b.place_id, p.name AS place, coalesce(p.city, b.city) AS city FROM prop_buildings b LEFT JOIN prop_places p ON p.id = b.place_id
    ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY lower(p.name), b.id`).all(...(mine?.args || []));
  const places = new Map();
  const loose = [];
  for (const r of rows) {
    const b = { id: r.id, name: r.name, company_id: r.company_id };
    if (!r.place_id) { loose.push(b); continue; }
    if (!places.has(r.place_id)) places.set(r.place_id, { id: r.place_id, name: r.place, city: r.city, buildings: [] });
    places.get(r.place_id).buildings.push(b);
  }
  const inOrder = (list) => list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })); // 2 before 10
  for (const p of places.values()) inOrder(p.buildings);
  return { places: [...places.values()], loose: inOrder(loose) };
}

/** A property with no building left can be taken off the list. */
export async function removePlace(id) {
  const p = await mustPlace(id);
  if (await db.prepare('SELECT 1 FROM prop_buildings WHERE place_id = ? LIMIT 1').get(p.id)) throw bad('Remove its buildings first.', 409);
  await db.prepare('DELETE FROM prop_places WHERE id = ?').run(p.id);
  return { ok: true };
}
