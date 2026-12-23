import { Router } from 'express';
import { db, tx } from './db.js';
import { isMaster } from './access.js';
import { userModules } from './modules.js';
import { todayHere, cash } from './leasingRegion.js';
import { mustBeMine, onlyMine } from './buildingAccess.js';
import { AIRBNB } from './stays.js';

// What a person pays a month. Each unit has a usual rent, and each property its written rules: so much more
// or less for a longer or shorter lease, and for the credit score. Together they say the price for somebody,
// the same for everyone asking. Staff may give another price, with the reason written beside it.
//
// - The score is the background check's when it came in (real ones only); a typed one counts only until then.
//   The number is shown to those who may open applications, and it is not kept with the price.
// - A price that credit made higher owes the person an adverse action notice: the app says so until a person
//   writes down the day it was sent. It sends nothing by itself.
// - Every price given is a new row, so what was said before stays. The last one is theirs, and Make lease
//   starts from it (client/src/lib/prospects.js).
// The rules are the master's; the usual rents are set by whoever may edit.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const money = (n) => Math.round(Number(n) * 100) / 100;
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;
const MOST = 100_000;

/** The last price given to prospect `p`, as JSON: for their card and the lease made from it. Never the score. */
export const PRICE = `(SELECT json_build_object('id', o.id, 'unit_id', o.unit_id, 'unit_no', ou.unit_no, 'building_id', ou.building_id, 'company_id', ob.company_id, 'building', ob.name, 'months', o.months,
    'usual', o.usual, 'rent', o.rent, 'reason', o.reason, 'owes_notice', (o.credit_raised AND o.notice_sent_on IS NULL), 'notice_sent_on', ${day('o.notice_sent_on')},
    'lease_end', to_char(p.move_in_date + make_interval(months => o.months) - interval '1 day', 'YYYY-MM-DD'), 'by', ow.name, 'at', o.created_at)
  FROM rent_offers o JOIN prop_units ou ON ou.id = o.unit_id JOIN prop_buildings ob ON ob.id = ou.building_id LEFT JOIN users ow ON ow.id = o.created_by
  WHERE o.prospect_id = p.id ORDER BY o.id DESC LIMIT 1)`;

// ---------- the rules ----------

const KINDS = { lease: ['months', 1, 60, 'The lease length'], credit: ['score', 300, 850, 'The credit score'] };

/** The bands as typed, checked: each from-to and what it adds (or takes off, below zero). None may cover the same number twice. */
function bands(kind, list) {
  const [unit, low, high, name] = KINDS[kind];
  if (!Array.isArray(list)) return [];
  const out = list.slice(0, 20).map((b) => {
    const from = Math.round(Number(b?.from)), to = b?.to === '' || b?.to == null ? null : Math.round(Number(b.to)), change = money(b?.change);
    if (b?.from === '' || b?.from == null || !Number.isFinite(from) || from < low || from > high) throw bad(`${name} goes from ${low} to ${high}.`);
    if (to !== null && (!Number.isFinite(to) || to < from || to > high)) throw bad(`${name}: the second number has to be from ${from} to ${high}, or empty for "and up".`);
    if (b?.change === '' || b?.change == null || !Number.isFinite(change) || Math.abs(change) > 5000) throw bad('Type how much to add or take off each month.');
    return { from, to, change };
  }).sort((a, b) => a.from - b.from);
  out.forEach((b, i) => { if (i && (out[i - 1].to === null || out[i - 1].to >= b.from)) throw bad(`Two lines cover the same ${unit}: ${b.from}.`); });
  return out;
}
const changeFor = (list, n) => (n == null ? 0 : list.find((b) => n >= b.from && (b.to === null || n <= b.to))?.change || 0);
const read = (r) => ({ lease: JSON.parse(r?.lease || '[]'), credit: JSON.parse(r?.credit || '[]') });
const rulesOf = async (placeId) => read(placeId && await db.prepare('SELECT lease, credit FROM rent_rules WHERE place_id = ?').get(placeId));

export async function saveRules(placeId, body = {}, by) {
  const place = await db.prepare('SELECT id FROM prop_places WHERE id = ?').get(Number(placeId) || 0);
  if (!place) throw bad('Property not found', 404);
  const next = { lease: bands('lease', body.lease), credit: bands('credit', body.credit) };
  await db.prepare(`INSERT INTO rent_rules (place_id, lease, credit, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (place_id) DO UPDATE SET lease = excluded.lease, credit = excluded.credit, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(place.id, JSON.stringify(next.lease), JSON.stringify(next.credit), by ?? null, Date.now());
  return next;
}

// ---------- the usual rents ----------

// What its last lease paid a month.
const LAST = `(SELECT round(b.rent_amount * CASE b.rent_period WHEN 'year' THEN 1 / 12.0 WHEN 'week' THEN 52 / 12.0 ELSE 1 END, 2) FROM lease_bookings b
  WHERE b.unit_id = u.id AND b.status = 'confirmed' AND b.rent_amount > 0 ORDER BY b.start_date DESC, b.id DESC LIMIT 1)`;

/** Every unit with its usual rent, and each property's rules. */
export async function priceList(user) {
  const mine = onlyMine('u.building_id');
  const units = (await db.prepare(`SELECT u.id, u.unit_no, u.type, u.building_id, bl.name AS building, bl.place_id, pl.name AS place, r.rent, ${LAST} AS last_rent, ${AIRBNB('u.id')} AS airbnb
    FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id LEFT JOIN prop_places pl ON pl.id = bl.place_id LEFT JOIN unit_rents r ON r.unit_id = u.id
    ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY pl.name NULLS LAST, bl.name, NULLIF(regexp_replace(u.unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, u.unit_no`).all(...(mine?.args || [])))
    .map((u) => ({ ...u, rent: u.rent == null ? null : Number(u.rent), last_rent: u.last_rent == null ? null : Number(u.last_rent) }));
  const places = [];
  for (const u of units) {
    if (!u.place_id || places.some((p) => p.id === u.place_id)) continue;
    places.push({ id: u.place_id, name: u.place, ...(await rulesOf(u.place_id)) });
  }
  return { units, places, rules: isMaster(user) };
}

const keepRent = (unitId, rent, by) => db.prepare(`INSERT INTO unit_rents (unit_id, rent, updated_by, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (unit_id) DO UPDATE SET rent = excluded.rent, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(unitId, rent, by ?? null, Date.now());

/** A unit's usual rent; nothing typed takes it off. */
export async function setUsual(unitId, rent, by) {
  const u = await db.prepare('SELECT id FROM prop_units WHERE id = ?').get(Number(unitId) || 0);
  if (!u) throw bad('Unit not found', 404);
  if (rent === '' || rent == null) { await db.prepare('DELETE FROM unit_rents WHERE unit_id = ?').run(u.id); return { rent: null }; }
  const n = money(rent);
  if (!(n > 0 && n <= MOST)) throw bad('Type the rent a month, like 1595.');
  await keepRent(u.id, n, by);
  return { rent: n };
}

/** The units with no usual rent yet get their last lease's. */
export async function fillUsual(user) {
  const { units } = await priceList(user);
  const empty = units.filter((u) => u.rent === null && u.last_rent && !u.airbnb);
  await tx(async () => { for (const u of empty) await keepRent(u.id, u.last_rent, user?.id); });
  return { filled: empty.length };
}

// ---------- the price for somebody ----------

async function personOf(id) {
  const p = await db.prepare('SELECT id, full_name, unit_id, building_id FROM lease_prospects WHERE id = ?').get(Number(id) || 0);
  if (!p) throw bad('Prospect not found', 404);
  return p;
}
/** The score on their real background check, when it is in. */
async function reportScore(prospectId) {
  const rows = await db.prepare('SELECT screening_checks, screening_live, screening_at::float8 AS screening_at, amrent FROM lease_applications WHERE prospect_id = ? AND ((screening_live AND screening_checks IS NOT NULL) OR amrent IS NOT NULL) ORDER BY id DESC').all(prospectId);
  const found = rows.flatMap((r) => { // Checkr's, and what was typed from AmRent's; the newest that has one
    const am = r.amrent && JSON.parse(r.amrent);
    return [...(r.screening_live && r.screening_checks ? [{ at: r.screening_at || 0, n: Number(JSON.parse(r.screening_checks).score) }] : []), ...(am ? [{ at: am.at || 0, n: Number(am.score) }] : [])];
  });
  return found.filter((x) => x.n >= 300 && x.n <= 850).sort((x, y) => y.at - x.at)[0]?.n ?? null;
}
const typedScore = (v) => {
  if (v === '' || v == null) return null;
  const n = Math.round(Number(v));
  if (!(n >= 300 && n <= 850)) throw bad('A credit score is from 300 to 850.');
  return n;
};

/** What the rules make it for this person, this unit and this long a lease. */
async function work(p, { unit_id, months, score } = {}) {
  const unitId = Number(unit_id) || p.unit_id;
  if (!unitId) return { unit: null };
  if (p.unit_id && unitId !== p.unit_id) throw bad('They want another unit. Change the unit on their card first.');
  await mustBeMine('unit', unitId, 'Unit not found');
  const unit = await db.prepare('SELECT u.id, u.unit_no, bl.name AS building, bl.place_id, r.rent FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id LEFT JOIN unit_rents r ON r.unit_id = u.id WHERE u.id = ?').get(unitId);
  if (!unit) throw bad('Unit not found', 404);
  const long = months === '' || months == null ? 12 : Math.round(Number(months));
  if (!(long >= 1 && long <= 60)) throw bad('The lease is from 1 to 60 months.');
  const rules = await rulesOf(unit.place_id);
  const report = await reportScore(p.id);
  const used = report ?? typedScore(score); // the report's counts over anything typed
  const usual = unit.rent == null ? null : Number(unit.rent);
  const lease_change = changeFor(rules.lease, long), credit_change = changeFor(rules.credit, used);
  return { unit, months: long, usual, score: used, from_report: report !== null, lease_change, credit_change, asks_score: rules.credit.length > 0 && used === null,
    suggested: usual === null ? null : Math.max(0, money(usual + lease_change + credit_change)) };
}

const lastOf = async (id) => (await db.prepare(`SELECT ${PRICE} AS price FROM lease_prospects p WHERE p.id = ?`).get(id))?.price || null;

/** For the price form: what the rules say, worked out again for each choice. Saves nothing. */
export async function priceFor(id, ask = {}, user) {
  const p = await personOf(id);
  const last = await lastOf(p.id);
  const w = await work(p, { unit_id: ask.unit_id || last?.unit_id, months: ask.months ?? last?.months, score: ask.score });
  const open = isMaster(user) || (await userModules(user)).includes('applications');
  const given = (await db.prepare(`SELECT o.id, o.rent, o.months, o.reason, o.created_at AS at, u.unit_no, w.name AS by FROM rent_offers o JOIN prop_units u ON u.id = o.unit_id LEFT JOIN users w ON w.id = o.created_by WHERE o.prospect_id = ? ORDER BY o.id DESC LIMIT 10`).all(p.id))
    .map((o) => ({ ...o, rent: Number(o.rent), at: Number(o.at) }));
  if (!w.unit) return { unit: null, last, given };
  const { score, credit_change, ...rest } = w;
  // Who may not open background checks is told that one was counted, and not what it said.
  return { ...rest, last, given, ...(open || !w.from_report ? { score, credit_change } : { score: null, credit_change: null }) };
}

/** Gives them this price. Another one than the rules say needs its reason. */
export async function givePrice(id, body = {}, user) {
  const p = await personOf(id);
  const w = await work(p, body);
  if (!w.unit) throw bad('Choose the unit first.');
  const rent = body.rent === '' || body.rent == null ? w.suggested : money(body.rent);
  if (!(rent > 0 && rent <= MOST)) throw bad('Type the rent a month, like 1595.');
  const reason = String(body.reason ?? '').trim().slice(0, 500) || null;
  const other = w.suggested !== null && rent !== w.suggested;
  if (other && !reason) throw bad(`The rules say ${cash(w.suggested)}. Write why theirs is different.`);
  const before = w.usual === null ? null : money(w.usual + w.lease_change); // what it would be without the credit part
  const credit_raised = (w.credit_change > 0 && rent > before) || (other && rent > w.suggested && /credit|score|background|report/i.test(reason));
  await db.prepare(`INSERT INTO rent_offers (prospect_id, unit_id, months, usual, lease_change, credit_change, suggested, rent, reason, credit_raised, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.id, w.unit.id, w.months, w.usual, w.lease_change, w.credit_change, w.suggested, rent, reason, credit_raised, user?.id ?? null, Date.now());
  return lastOf(p.id);
}

/** A person sent the notice the law asks for: the day they did. */
export async function noticeSent(id, on) {
  const p = await personOf(id);
  const date = String(on ?? '').trim() || todayHere();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date > todayHere()) throw bad('Give the day it was sent.');
  const r = await db.prepare('UPDATE rent_offers SET notice_sent_on = ? WHERE id = (SELECT max(id) FROM rent_offers WHERE prospect_id = ?) AND credit_raised').run(date, p.id);
  if (!r.changes) throw bad('No notice is owed for this price.', 409);
  return lastOf(p.id);
}

// ---------- routes ----------

export const rentPriceRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const masterOnly = (req, res, next) => (isMaster(req.user) ? next() : next(bad('Only the master can change the price rules.', 403)));
rentPriceRoutes.get('/prices', wrap(async (req, res) => res.json(await priceList(req.user))));
rentPriceRoutes.put('/prices/units/:id', wrap(async (req, res) => res.json(await setUsual(req.params.id, req.body?.rent, req.user.id))));
rentPriceRoutes.post('/prices/units/fill', wrap(async (req, res) => res.json(await fillUsual(req.user))));
rentPriceRoutes.put('/prices/rules/:id', masterOnly, wrap(async (req, res) => res.json(await saveRules(req.params.id, req.body, req.user.id))));
rentPriceRoutes.get('/prospects/:id/price', wrap(async (req, res) => res.json(await priceFor(req.params.id, req.query, req.user))));
rentPriceRoutes.post('/prospects/:id/price', wrap(async (req, res) => res.json(await givePrice(req.params.id, req.body, req.user))));
rentPriceRoutes.post('/prospects/:id/price/notice', wrap(async (req, res) => res.json(await noticeSent(req.params.id, req.body?.on))));
