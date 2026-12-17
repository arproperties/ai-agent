import { Router } from 'express';
import { db, tx } from './db.js';
import { requireMaster } from './auth.js';
import { create } from './properties.js';
import { todayHere } from './leasingRegion.js';
import { myLimit, sees } from './buildingAccess.js';
import { addPlace, addressOf, allPlaces, keepOwn, mustPlace, removePlace, updatePlace } from './placeStore.js';
import { DEFAULT_FIELDS, placeDefaults, saveDefaults } from './leaseTerms.js';
import { saveSettings, settingsOf } from './applications.js';
import { getSmsSettings, numberApproval, savePlaceTexts } from './sms.js';
import { textLines } from './placeTexts.js';
import { GIVEN } from './placeGiven.js';
import { MOST_UNITS, unitList } from './unitList.js';

// The properties as the office works with them (client Sites.jsx): all of them by city, a page for each one
// with everything that is its own, and one form that adds a whole property: its details, the company that owns
// it, its buildings and every unit in them. What a property is, is in server/placeStore.js.
//
// Everybody who holds Properties reads those they work with; adding one and changing its settings is the master's.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const words = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Each building with how many units it has and how many are let today, for the list and for a property's page.
const BUILDINGS = `SELECT bl.id, bl.name, bl.place_id, bl.address, bl.city, bl.emirate AS state, bl.zip, bl.company_id, c.name AS company,
    count(u.id)::int AS units, count(l.unit_id)::int AS let
  FROM prop_buildings bl JOIN prop_companies c ON c.id = bl.company_id LEFT JOIN prop_units u ON u.building_id = bl.id
  LEFT JOIN (SELECT DISTINCT unit_id FROM lease_bookings WHERE status = 'confirmed' AND start_date <= ?::date AND end_date >= ?::date) l ON l.unit_id = u.id`;
const buildingsOf = async (today, where = '', ...args) => (await db.prepare(`${BUILDINGS} ${where} GROUP BY bl.id, c.name
  ORDER BY NULLIF(regexp_replace(bl.name, '\\D', '', 'g'), '')::numeric NULLS LAST, lower(bl.name), bl.id`).all(today, today, ...args)).filter((b) => sees(myLimit(), b.id));

const given = (p) => p.name.toLowerCase() === GIVEN.name.toLowerCase();
/** What the list and the head of the page say about one property. */
async function line(p, own, lines, usualOpen) {
  const t = lines.ofPlace(p.id);
  const first = own[0];
  return {
    id: p.id, name: p.name, city: p.city || (given(p) ? GIVEN.city : first?.city) || null, state: p.state || first?.state || (given(p) ? 'TX' : null),
    address: addressOf(p) || (given(p) ? GIVEN.address : first?.address ? addressOf(first) : null), phone: p.phone || (given(p) ? GIVEN.phone : null),
    company: first?.company || null, buildings: own.length, units: own.reduce((n, b) => n + b.units, 0), let: own.reduce((n, b) => n + b.let, 0),
    open: p.application.open ?? usualOpen, texts: t.live ? 'on' : t.place_id === lines.ofPlace(null).place_id ? 'office' : p.texts.from ? 'waiting' : 'off',
  };
}

/** Every property this person works with, and the buildings that are part of none. */
export async function listSites(today = todayHere()) {
  const [places, all, lines, usual] = [await allPlaces(), await buildingsOf(today), await textLines(await getSmsSettings()), await settingsOf(null)];
  const limit = myLimit();
  const sites = [];
  for (const p of places) {
    const own = all.filter((b) => b.place_id === p.id);
    if (limit && !own.length) continue;
    sites.push(await line(p, own, lines, usual.open));
  }
  return { sites, loose: all.filter((b) => !b.place_id), companies: limit ? [] : await db.prepare('SELECT id, name FROM prop_companies ORDER BY lower(name)').all() };
}

/** One property's page. Its settings are in it for the master alone. */
export async function getSite(id, user, today = todayHere()) {
  const p = await mustPlace(id);
  const buildings = await buildingsOf(today, 'WHERE bl.place_id = ?', p.id);
  if (myLimit() && !buildings.length) throw bad('Property not found', 404);
  const usual = await settingsOf(null);
  const out = { ...(await line(p, buildings, await textLines(await getSmsSettings()), usual.open)), email: p.email, buildings_list: buildings,
    details: { name: p.name, phone: p.phone, email: p.email, address: p.address, city: p.city, state: p.state, zip: p.zip }, fixed: given(p) };
  if (user?.role !== 'master') return out;
  return { ...out, lease: await leaseOf(p), application: await applicationOf(p), texts_set: await textsOf(p) };
}
const NAMED = { application_fee: 'Application fee', application_fee_couple: 'Application fee for a couple', application_deposit: 'Application deposit', returned_fee: 'Returned payment charge', criteria: 'Approval rules', income_times: 'Income compared with rent' };
const leaseOf = async (p) => ({ values: await placeDefaults(p), fields: DEFAULT_FIELDS.map(([key, name, kind]) => ({ key, name, kind })), own: DEFAULT_FIELDS.filter(([k]) => k in p.lease && !ITS_OWN.includes(k)).map(([, name]) => name) });
const applicationOf = async (p) => ({ ...(await settingsOf(p)), own: Object.keys(NAMED).filter((k) => k in p.application).map((k) => NAMED[k]) });
async function textsOf(p) {
  const s = await getSmsSettings();
  const lines = await textLines(s);
  const { ask = false, from = '', sender = '', live = false } = p.texts;
  return { ask, from, sender, live, office: lines.ofPlace(p.id).place_id === lines.ofPlace(null).place_id, why: lines.ofPlace(p.id).why };
}

// ---------- adding ----------

/** A building's floor, from its number: 204 is on 2, 1105 on 11. Nothing for any other kind of number. */
const floorOf = (no) => (/^\d{3,4}$/.test(no) ? String(Math.floor(Number(no) / 100)) : null);

/** Many units at once, typed the short way (server/unitList.js). One that is there already is left as it is. Returns how many are new. */
export async function addUnits(buildingId, typed, type = null) {
  const units = unitList(typed);
  if (!units.length) return 0;
  if (units.length > MOST_UNITS) throw bad(`At most ${MOST_UNITS} units at a time in one building.`);
  const r = await db.prepare(`INSERT INTO prop_units (building_id, unit_no, floor, type) SELECT ?, t.no, t.fl, ? FROM unnest(?::text[], ?::text[]) AS t(no, fl)
    WHERE NOT EXISTS (SELECT 1 FROM prop_units u WHERE u.building_id = ? AND lower(u.unit_no) = lower(t.no)) ON CONFLICT DO NOTHING`)
    .run(buildingId, words(type, 40) || null, units, units.map(floorOf), buildingId);
  return r.changes;
}

async function addBuildings(place, companyId, list, common = {}) {
  let units = 0;
  const ids = [];
  for (const b of list) {
    const row = await create('building', { address: place.address, city: place.city, emirate: place.state, zip: place.zip, ...common, name: words(b.name, 120), signs_as: place.name }, companyId);
    ids.push(row.id);
    units += await addUnits(row.id, b.units, b.type);
  }
  return { ids, units };
}

const flood = (body) => {
  const out = {};
  for (const [k, q] of [['flood_zone', 'Say whether it is in a floodplain.'], ['flooded_recently', 'Say whether it flooded in the last 5 years.']]) {
    if (typeof body[k] !== 'boolean') throw bad(`${q} Every lease has to say it.`);
    out[k] = body[k];
  }
  return out;
};

/**
 * Add a property with everything in it, or nothing when a part of it is wrong.
 * body: the details (server/placeStore.js), company_id or company (a new one's name), flood_zone, flooded_recently,
 * open (people can apply now), buildings: [{ name, units: "101-112, 201", type }].
 */
export async function addSite(body = {}, by = null) {
  const list = (Array.isArray(body.buildings) ? body.buildings : []).filter((b) => b && typeof b === 'object');
  if (!words(body.name)) throw bad('Give the property a name.');
  if (!words(body.city) || !words(body.state) || !words(body.address)) throw bad('Type the address, with its city and state: people find it by its city.');
  if (!list.length || list.length > 100) throw bad('Add at least one building.');
  const names = list.map((b) => words(b.name).toLowerCase());
  if (names.some((n) => !n)) throw bad('Give each building a name or a number.');
  if (new Set(names).size < names.length) throw bad('Two buildings have the same name.');
  const water = flood(body);
  const id = await tx(async () => {
    let company = body.company_id ? await db.prepare('SELECT id, name FROM prop_companies WHERE id = ?').get(Number(body.company_id)) : null;
    if (body.company_id && !company) throw bad('That company is no longer there. Open this again.');
    if (!company) {
      if (!words(body.company)) throw bad('Say which company owns it.');
      company = await create('company', { name: words(body.company) }, null, by);
    }
    const place = await addPlace(body, company.name, by);
    await keepOwn(place.id, 'application', { open: false });
    await addBuildings(place, company.id, list, water);
    return place.id;
  });
  // Opened last: it takes the fees and the rules that applicants will be shown.
  if (body.open === true) await saveSettings({ open: true }, id);
  return id;
}

/** More buildings for a property that is there. */
export async function addSiteBuildings(id, body = {}) {
  const p = await mustPlace(id);
  const was = await db.prepare('SELECT company_id, address, city, emirate, zip, flood_zone, flooded_recently FROM prop_buildings WHERE place_id = ? ORDER BY id LIMIT 1').get(p.id);
  const companyId = was?.company_id || Number(body.company_id);
  if (!companyId) throw bad('Say which company owns it.');
  const list = (Array.isArray(body.buildings) ? body.buildings : []).filter((b) => words(b?.name));
  if (!list.length) throw bad('Give the building a name or a number.');
  const at = p.address ? p : { name: p.name, address: was?.address, city: was?.city, state: was?.emirate, zip: was?.zip };
  const water = was ? { flood_zone: was.flood_zone, flooded_recently: was.flooded_recently } : flood(body);
  return tx(() => addBuildings({ ...at, name: p.name }, companyId, list, water));
}

/** Back to the usual for a property: its own amounts are dropped. Whose it is and how to reach its office stays its own. */
const ITS_OWN = ['owner_name', 'dba', 'manager', 'notice_address', 'office_phone', 'emergency_phone', 'office_email', 'office_hours'];
async function usualAgain(p, which) {
  const keep = which === 'lease' ? Object.fromEntries(ITS_OWN.filter((k) => k in p.lease).map((k) => [k, p.lease[k]])) : 'open' in p.application ? { open: p.application.open } : {};
  await keepOwn(p.id, which, keep);
  return mustPlace(p.id);
}

// ---------- routes ----------

export const siteRoutes = Router();
const r = siteRoutes;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const page = async (req, res) => res.json(await getSite(req.params.id, req.user));

r.get('/sites', wrap(async (req, res) => res.json(await listSites())));
r.get('/sites/:id', wrap(page));
r.post('/sites', requireMaster, wrap(async (req, res) => res.json(await getSite(await addSite(req.body, req.user.id), req.user))));
r.put('/sites/:id', requireMaster, wrap(async (req, res) => {
  const p = await mustPlace(req.params.id);
  if (given(p)) throw bad('This property’s name and address were given to the phone companies with its texts. They stay as they are, or its approval would stop.', 409);
  await updatePlace(p.id, req.body);
  await page(req, res);
}));
r.delete('/sites/:id', requireMaster, wrap(async (req, res) => res.json(await removePlace(req.params.id))));
r.post('/sites/:id/buildings', requireMaster, wrap(async (req, res) => { await addSiteBuildings(req.params.id, req.body); await page(req, res); }));
r.post('/sites/:id/units', requireMaster, wrap(async (req, res) => {
  const b = await db.prepare('SELECT id FROM prop_buildings WHERE id = ? AND place_id = ?').get(Number(req.body?.building_id) || 0, Number(req.params.id) || 0);
  if (!b) throw bad('Building not found', 404);
  const n = await addUnits(b.id, req.body.units, req.body.type);
  if (!n) throw bad('Those units are there already, or none was typed.');
  await page(req, res);
}));
r.put('/sites/:id/lease', requireMaster, wrap(async (req, res) => {
  const p = await mustPlace(req.params.id);
  if (req.body?.usual === true) await usualAgain(p, 'lease'); else await saveDefaults(req.body, p.id);
  res.json(await leaseOf(await mustPlace(p.id)));
}));
r.put('/sites/:id/application', requireMaster, wrap(async (req, res) => {
  const p = await mustPlace(req.params.id);
  if (req.body?.usual === true) await usualAgain(p, 'application'); else await saveSettings(req.body, p.id);
  res.json(await applicationOf(await mustPlace(p.id)));
}));
r.put('/sites/:id/texts', requireMaster, wrap(async (req, res) => { await savePlaceTexts(req.params.id, req.body); res.json(await textsOf(await mustPlace(req.params.id))); }));
r.get('/sites/:id/texts', requireMaster, wrap(async (req, res) => res.json(await numberApproval((await mustPlace(req.params.id)).texts.from))));
