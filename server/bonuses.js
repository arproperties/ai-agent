import { Router } from 'express';
import { db, tx } from './db.js';
import { requireMaster } from './auth.js';
import { bad, isDate, isRent, dayNo, iso, money, snapshot, todayHere, listBookings } from './leasing.js';
import { mustPlace, placesToPick } from './placeStore.js';
import { usDate } from './usFormat.js';

// Bonuses: what a property manager earned in a month. One sheet a property a month.
//
// Nobody types anything: whatever is done in the app that the bonus rules pay for is on the sheet by itself, worked out
// from the books every time it is opened. The leases that start that month, the renewals, the full inspections of Housing
// tenants' units (server/inspections.js), and at the month's end whether every unit is let and nobody owes. Every line is
// checked (is the lease signed, was anything damaged), and only a line that passes counts; the admin may decide otherwise.
//
// open: the month goes on · sent: with the admin, by the manager or by the app when the month is over · back: the admin
// sent it back · approved, then paid: kept as it was then.

export const KINDS = { new: 'New lease', renewal: 'Lease renewal', hud: 'Passed housing inspection', vacant: 'No vacant units', debt: 'No delinquencies' };
const RATES = { new: 50, renewal: 50, hud: 25, vacant: 500, debt: 500 };
const DONE = ['approved', 'paid'];
const FIRST = '2026-12'; // the first month the app sends by itself
const NEAR = 120; // days before a term begins in which its lease paper is signed
const LONG = 6; // months: anything shorter is a short stay, which the admin looks at
const SINCE = '2026-12-17'; // papers kept before this came over from Rent Manager together, so the day they were kept says nothing
const AGAIN = 90; // days in which one unit's inspections pay once
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
/** A date moved by whole years, for a lease of one year: 11/30/2027 is a year that began on 12/01/2026. */
const yearBegan = (end) => { const d = new Date(`${iso(dayNo(end) + 1)}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() - 1); return d.toISOString().slice(0, 10); };

function monthOf(v, today = todayHere()) {
  const m = String(v || today.slice(0, 7));
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Choose a month.');
  if (m > today.slice(0, 7)) throw bad('That month has not started yet.');
  return m;
}

// ---------- the amounts ----------

export async function getRates() {
  const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'bonus'").get();
  return { ...RATES, ...(row ? JSON.parse(row.value) : {}) };
}
export async function saveRates(body = {}) {
  const next = await getRates();
  for (const k of Object.keys(RATES)) {
    if (!(k in body)) continue;
    const n = Number(body[k]);
    if (body[k] === '' || !Number.isFinite(n) || n < 0 || n > 100000) throw bad(`${KINDS[k]} must be an amount.`);
    next[k] = money(n);
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('bonus', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(next));
  return next;
}

// ---------- what the app finds ----------

const SIGNED = { signed: [true, 'Signed'], sent: [false, 'Sent to sign online, not signed yet'], check: [false, 'A lease paper is there, but nothing says it is signed'], none: [false, 'No signed lease in the app'] };

// What a lease paper says about itself in its title: the term it is for ("Lease 12/01/2026 - 11/30/2027"), or the day it
// was filed ("Lease (uploaded in RM 11/02/2026)").
const DAY = String.raw`(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})`;
const dayIn = (m, d, y) => { const v = `${y.length === 2 ? '20' : ''}${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; return isDate(v) ? v : null; };
export function readTitle(title) {
  const t = String(title);
  const r = new RegExp(`${DAY}\\s*(?:-|–|to|through)\\s*${DAY}`, 'i').exec(t);
  const one = new RegExp(`uploaded in RM ${DAY}`, 'i').exec(t) || new RegExp(DAY).exec(t);
  const from = r && dayIn(r[1], r[2], r[3]), to = r && dayIn(r[4], r[5], r[6]);
  return { from: from && to && from < to ? from : null, to: from && to && from < to ? to : null, on: one ? dayIn(one[1], one[2], one[3]) : null,
    signed: /\b(signed|executed)\b/i.test(t) && !/\b(not|never|partly|partially|to be)( yet)* (signed|executed)\b/i.test(t) };
}

/** The books of that month, once for every property asked about. */
async function books(month, today) {
  const end = lastDay(month);
  const over = end <= today;
  const at = over ? end : today;
  const s = await snapshot({ ...(at < today ? { as_of: at } : {}) }, today);
  const leases = (await listBookings({}, today)).filter((b) => b.status === 'confirmed');
  const events = await db.prepare(`SELECT e.booking_id, e.detail, coalesce(w.name, '') AS who FROM lease_events e LEFT JOIN users w ON w.id = e.user_id WHERE e.kind = 'changed' AND e.detail LIKE 'Stay extended: end date %' ORDER BY e.id`).all();
  const extended = new Map();
  for (const e of events) {
    const m = /end date (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(e.detail);
    if (m && dayNo(m[2]) - dayNo(m[1]) >= 80) extended.set(e.booking_id, [...(extended.get(e.booking_id) || []), iso(dayNo(m[1]) + 1)]);
  }
  const inspections = (await db.prepare(`SELECT i.id, i.unit_id, u.unit_no AS unit, u.building_id, bl.name AS building, to_char(i.inspected_on, 'YYYY-MM-DD') AS on, i.items, coalesce(t.full_name, i.tenant) AS tenant, t.housing, t.housing_authority, w.name AS who
    FROM prop_inspections i JOIN prop_units u ON u.id = i.unit_id JOIN prop_buildings bl ON bl.id = u.building_id LEFT JOIN lease_bookings b ON b.id = i.booking_id LEFT JOIN lease_tenants t ON t.id = b.tenant_id LEFT JOIN users w ON w.id = i.created_by
    WHERE i.kind = 'full' AND i.complete AND i.inspected_on BETWEEN ?::date - ?::int AND ?::date ORDER BY i.inspected_on, i.id`).all(`${month}-01`, AGAIN, at))
    .map(({ items, ...i }) => ({ ...i, damaged: JSON.parse(items || '[]').filter((x) => x.condition === 'damaged').length }));
  const makers = new Map((await db.prepare('SELECT b.id, w.name FROM lease_bookings b JOIN users w ON w.id = b.created_by WHERE b.import_batch IS NULL').all()).map((r) => [r.id, r.name]));
  const housing = new Set((await db.prepare('SELECT id FROM lease_tenants WHERE housing').all()).map((t) => t.id));
  const papers = new Map();
  for (const d of await db.prepare(`SELECT id, booking_id, title, created_at FROM lease_documents WHERE NOT generated AND coalesce(category, 'lease') = 'lease'
    AND title ~* '(lease|contract|renewal)' AND title !~* '(offer|notice|violation|addendum|application|original|first lease)' ORDER BY id`).all()) {
    const p = { id: d.id, ...readTitle(d.title) };
    const kept = todayHere(new Date(Number(d.created_at) * 1000));
    if (!p.on && kept >= SINCE) p.on = kept;
    papers.set(d.booking_id, [...(papers.get(d.booking_id) || []), p]);
  }
  return { s, leases, papers, extended, housing, inspections, makers, over, at, today, month };
}

/**
 * A renewal of this lease that began in the month, with the paper that shows it, or null. The end day alone proves nothing:
 * many leases from Rent Manager run to a day nobody signed for. So there is a paper for the new term, or somebody moved the
 * end on in the app. An older signed lease does not make a renewal signed.
 */
function renewal(b, month, bk) {
  const all = (bk.papers.get(b.id) || []);
  const apart = (a, c) => dayNo(a) - dayNo(c);
  const signedFirst = (list) => list.find((p) => p.signed) || list.at(-1);
  const later = (day) => day.startsWith(month) && apart(day, b.start_date) >= 60;
  // A paper for a term that begins this month, unless the next one took its place within two months.
  const termed = all.filter((p) => p.from && later(p.from) && !all.some((x) => x.from && apart(x.from, p.from) > 0 && apart(x.from, p.from) <= 60));
  if (termed.length) {
    const p = signedFirst(termed);
    return { on: p.from, to: p.to, paper: p.id, check: p.signed ? [true, `Signed lease ${usDate(p.from)} to ${usDate(p.to)}`] : [false, `The lease ${usDate(p.from)} to ${usDate(p.to)} is there, but nothing says it is signed`] };
  }
  const moved = (bk.extended.get(b.id) || []).find(later);
  const began = moved || (b.import_batch && later(yearBegan(b.end_date)) ? yearBegan(b.end_date) : null);
  if (!began) return null;
  const near = all.filter((p) => !p.from && p.on && apart(began, p.on) <= NEAR && p.on <= bk.at);
  const sig = b.signature?.state === 'signed' && b.signature.on && apart(began, b.signature.on) <= NEAR ? b.signature.on : null;
  if (!moved && !sig && (!near.length || all.some((p) => p.from && p.from < began && apart(p.to, began) > 5))) return null; // no paper of it, or one that says the old term goes on
  const p = near.length ? signedFirst(near) : null;
  const check = sig ? [true, `Signed on ${usDate(sig)}`] : p?.signed ? [true, `Signed lease from ${usDate(p.on)}`] : p ? [false, `A lease from ${usDate(p.on)} is there, but nothing says it is signed`] : [false, 'No signed lease for the new term'];
  return { on: began, to: b.end_date, paper: p?.id || null, check };
}

const rentIn = (b, month, bk) => money(bk.s.dues.filter((p) => p.booking_id === b.id && isRent(p) && p.due.startsWith(month)).reduce((t, p) => t + p.amount, 0)) || Number(b.rent_amount) || null;
/** How long a term is, as people say it. */
const monthsIn = (from, to) => Math.round((dayNo(to) + 1 - dayNo(from)) / 30.4375);
const termOf = (from, to) => { const n = monthsIn(from, to); return !n ? `${dayNo(to) + 1 - dayNo(from)} days` : n % 12 === 0 ? `${n / 12} yr` : `${n} mo`; };

/** What was done at one property that month that the rules pay for: its leases, renewals and inspections, then the two for the whole property. */
function found(placeBuildings, bk) {
  const { s, leases, month, over, at } = bk;
  const mine = leases.filter((b) => placeBuildings.has(b.building_id));
  const out = [];
  const line = (kind, b, { on, to, paper = null, check }) => out.push({ key: `${kind}:${b.id}:${month}`, kind, unit_id: b.unit_id, unit: b.unit_no, building: b.building, booking_id: b.id, on, tenant: b.tenant,
    term: termOf(on, to), paper, rent: rentIn(b, month, bk), who: b.leasing_agent || bk.makers.get(b.id) || null, checks: [check, ...(monthsIn(on, to) < LONG ? [[false, `Short stay, ${termOf(on, to)}`]] : [])] });
  for (const b of mine) {
    const before = mine.filter((x) => x.id !== b.id && x.tenant_id === b.tenant_id && x.start_date < b.start_date);
    const follows = b.renewed_from || before.some((x) => dayNo(b.start_date) - dayNo(x.end_date) <= 60);
    if (b.start_date.startsWith(month)) { line(follows ? 'renewal' : 'new', b, { on: b.start_date, to: b.end_date, check: SIGNED[b.signature?.state || 'none'] }); continue; }
    const r = renewal(b, month, bk);
    if (r && !mine.some((x) => x.id !== b.id && x.unit_id === b.unit_id && x.tenant_id === b.tenant_id && Math.abs(dayNo(x.start_date) - dayNo(r.on)) <= 31)) line('renewal', b, r); // renewed in the app: that lease is the line
  }
  const looked = bk.inspections.filter((i) => placeBuildings.has(i.building_id) && i.housing);
  for (const i of looked.filter((x) => x.on.startsWith(month))) {
    if (looked.some((x) => x.unit_id === i.unit_id && x.on.startsWith(month) && looked.indexOf(x) > looked.indexOf(i))) continue; // gone over again that month: the last one is the one
    const before = looked.findLast((x) => x.unit_id === i.unit_id && x.on < `${month}-01` && !x.damaged && dayNo(i.on) - dayNo(x.on) < AGAIN);
    out.push({ key: `hud:${i.id}:${month}`, kind: 'hud', unit_id: i.unit_id, unit: i.unit, building: i.building, on: i.on, tenant: i.tenant, who: i.who, checks: [
      [true, `Housing tenant (${i.housing_authority || 'housing'})`], i.damaged ? [false, `${i.damaged} thing${i.damaged === 1 ? '' : 's'} damaged`] : [true, 'Passed, nothing damaged'],
      ...(before ? [[false, `Also inspected on ${usDate(before.on)}`]] : [])] });
  }
  out.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : String(a.unit).localeCompare(String(b.unit), 'en', { numeric: true })));
  const units = s.rows.filter((u) => placeBuildings.has(u.building_id));
  const empty = units.filter((u) => u.status === 'vacant');
  const owing = s.overdue.filter((o) => o.current && placeBuildings.has(o.building_id));
  const said = (n, some, none, list) => [n === 0 && units.length > 0, n === 0 ? none : `${some}: ${list}`];
  const names = (list, f, most = 6) => `${list.slice(0, most).map(f).join(', ')}${list.length > most ? ` and ${list.length - most} more` : ''}`;
  const day = over ? `on ${usDate(at)}` : 'so far';
  const whole = (kind, check) => out.push({ key: kind, kind, on: at, checks: [check, ...(over ? [] : [[false, 'The month is not over yet']])], whole: true });
  whole('vacant', said(empty.length, `${empty.length} empty ${day}`, `Every unit let ${day}`, names(empty, (u) => u.unit_no)));
  const rented = mine.some((b) => b.start_date <= at && b.end_date >= at) || owing.length > 0;
  whole('debt', !rented ? [false, 'Nobody rents there yet'] : said(owing.length, `${owing.length} owe ${usd(money(owing.reduce((t, o) => t + o.owed, 0)))} ${day}`, `Nobody owes ${day}`, names(owing, (o) => o.unit_no)));
  return out;
}

// ---------- a sheet ----------

const SHEET = `SELECT s.*, to_char(s.paid_on, 'YYYY-MM-DD') AS paid_on, a.name AS sent_name, d.name AS decided_name FROM bonus_sheets s LEFT JOIN users a ON a.id = s.sent_by LEFT JOIN users d ON d.id = s.decided_by`;
const rowOf = (placeId, month) => db.prepare(`${SHEET} WHERE s.place_id = ? AND s.month = ?`).get(placeId, month);
async function makeRow(placeId, month) {
  await db.prepare('INSERT INTO bonus_sheets (place_id, month) VALUES (?, ?) ON CONFLICT (place_id, month) DO NOTHING').run(placeId, month);
  return rowOf(placeId, month);
}

async function build(buildings, row, bk, rates) {
  const said = new Map(row ? (await db.prepare('SELECT key, counted FROM bonus_lines WHERE sheet_id = ?').all(row.id)).map((l) => [l.key, l.counted]) : []);
  const lines = found(new Set(buildings), bk).map((l) => {
    const counted = said.get(l.key) ?? null; // what the admin decided
    const ok = l.checks.every(([good]) => good);
    const counts = counted ?? ok;
    return { ...l, title: KINDS[l.kind], counted, ok, counts, rate: rates[l.kind], amount: counts ? rates[l.kind] : 0 };
  });
  return { lines, total: money(lines.reduce((n, l) => n + l.amount, 0)), look: money(lines.filter((l) => !l.counts && !l.whole && l.counted == null).reduce((n, l) => n + l.rate, 0)) };
}

const buildingsOf = async (placeId) => (await db.prepare('SELECT id FROM prop_buildings WHERE place_id = ?').all(placeId)).map((b) => b.id);
const out = (place, month, row, made, bk, rates) => ({
  place: { id: place.id, name: place.name, city: place.city }, month, month_name: monthName(month), month_over: bk.over, status: row?.status || 'open', note: row?.note || null, answer: row?.answer || null,
  sent_at: row?.sent_at || null, sent_by: row?.sent_name || null, decided_at: row?.decided_at || null, decided_by: row?.decided_name || null, paid_on: row?.paid_on || null, rates, ...made });

export async function getSheet(placeId, asked, today = todayHere()) {
  const month = monthOf(asked, today);
  const place = await mustPlace(placeId);
  const row = await rowOf(place.id, month);
  const bk = { over: lastDay(month) <= today };
  if (row && DONE.includes(row.status)) return out(place, month, row, JSON.parse(row.kept), bk, JSON.parse(row.kept).rates);
  const rates = await getRates();
  const full = await books(month, today);
  return out(place, month, row, await build(await buildingsOf(place.id), row, full, rates), full, rates);
}

/** Every property of theirs with where its sheet of the month stands, for somebody with more than one. */
export async function listSheets(asked, today = todayHere()) {
  const month = monthOf(asked, today);
  const places = await placesToPick();
  const rates = await getRates();
  const rows = new Map((await db.prepare(`${SHEET} WHERE s.month = ?`).all(month)).map((r) => [r.place_id, r]));
  const bk = places.length ? await books(month, today) : { over: false };
  const list = [];
  for (const p of places) {
    const row = rows.get(p.id);
    const made = row && DONE.includes(row.status) ? JSON.parse(row.kept) : await build(await buildingsOf(p.id), row, bk, rates);
    list.push({ id: p.id, name: p.name, city: p.city, status: row?.status || 'open', sent_at: row?.sent_at || null, total: made.total, look: made.look, lines: made.lines.filter((l) => !l.whole).length });
  }
  return { month, month_name: monthName(month), month_over: bk.over, this_month: today.slice(0, 7), rates, sheets: list };
}

// ---------- the report, for the managers and the admin ----------

/** What can still go on this month's sheet at a property, and what is in the way. A lease that ends on the last day is renewed from the next month, so it is not this month's. */
function chances(placeBuildings, bk, rates, lines) {
  const here = bk.leases.filter((b) => placeBuildings.has(b.building_id) && b.start_date <= bk.at && b.end_date >= bk.at);
  const ending = here.filter((b) => iso(dayNo(b.end_date) + 1).startsWith(bk.month) && !bk.leases.some((x) => x.id !== b.id && x.unit_id === b.unit_id && x.start_date > b.start_date));
  const empty = bk.s.rows.filter((u) => placeBuildings.has(u.building_id) && u.status === 'vacant').length;
  const passed = new Set(bk.inspections.filter((i) => i.housing && !i.damaged).map((i) => i.unit_id));
  const housing = here.filter((b) => bk.housing.has(b.tenant_id) && !passed.has(b.unit_id));
  const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const out = [
    ending.length && { kind: 'renewal', n: ending.length, each: rates.renewal, say: `${s(ending.length, 'lease ends', 'leases end')} this month. Renew ${ending.length === 1 ? 'it' : 'them'}` },
    empty && { kind: 'new', n: empty, each: rates.new, say: `${s(empty, 'empty unit')} to lease` },
    housing.length && { kind: 'hud', n: housing.length, each: rates.hud, say: `${s(housing.length, 'Housing unit')} to inspect` },
  ].filter(Boolean);
  for (const l of lines.filter((x) => x.whole && !x.counts)) out.push({ kind: l.kind, title: l.title, each: l.rate, say: l.checks[0][0] ? `${l.checks[0][1]}. Keep it until the last day` : l.checks[0][1], close: l.checks[0][0] });
  return out;
}

/** A year of bonuses, a property at a time: each month, what it was earned for, and what this month still has in it. Only their own properties. */
export async function bonusReport(asked, today = todayHere()) {
  const year = String(asked || today.slice(0, 4));
  if (!/^20\d{2}$/.test(year) || year > today.slice(0, 4) || year < FIRST.slice(0, 4)) throw bad('Choose a year.');
  const now = today.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).filter((m) => m >= FIRST && m <= now);
  const places = await placesToPick();
  const rates = await getRates();
  const rows = new Map((await db.prepare(`${SHEET} WHERE s.month LIKE ?`).all(`${year}-%`)).map((r) => [`${r.place_id} ${r.month}`, r]));
  const list = [];
  for (const p of places) list.push({ id: p.id, name: p.name, city: p.city, total: 0, paid: 0, by: Object.fromEntries(Object.entries(KINDS).map(([k, label]) => [k, { label, n: 0, amount: 0 }])), months: [], can: [], buildings: await buildingsOf(p.id) });
  for (const month of months) {
    const open = list.some((p) => !DONE.includes(rows.get(`${p.id} ${month}`)?.status));
    const bk = open ? await books(month, today) : null;
    for (const p of list) {
      const row = rows.get(`${p.id} ${month}`);
      const made = DONE.includes(row?.status) ? JSON.parse(row.kept) : await build(p.buildings, row, bk, rates);
      for (const l of made.lines.filter((x) => x.counts)) { p.by[l.kind].n++; p.by[l.kind].amount = money(p.by[l.kind].amount + l.amount); }
      p.total = money(p.total + made.total);
      if (row?.status === 'paid') p.paid = money(p.paid + made.total);
      p.months.push({ month, name: monthName(month).split(' ')[0], total: made.total, look: made.look, status: row?.status || 'open' });
      if (month === now && !DONE.includes(row?.status)) p.can = chances(new Set(p.buildings), bk, rates, made.lines);
    }
  }
  for (const p of list) delete p.buildings;
  list.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { year, first: FIRST.slice(0, 4), this_month: now, total: money(list.reduce((n, p) => n + p.total, 0)), properties: list };
}

/** Sheets waiting for the admin, for the menu. */
export const waitingSheets = async () => (await db.prepare("SELECT count(*)::int AS n FROM bonus_sheets WHERE status = 'sent'").get()).n;

const mustBeOpen = (row) => { if (row && !['open', 'back'].includes(row.status)) throw bad(row.status === 'sent' ? 'This sheet is with the admin. It can be changed again if they send it back.' : 'This sheet is finished.', 409); };

/** The admin decides about one line: it counts, it does not, or (null) what the checks say. */
export async function setLine(placeId, asked, body = {}, by, today = todayHere()) {
  const month = monthOf(asked, today);
  const place = await mustPlace(placeId);
  const line = (await getSheet(place.id, month, today)).lines.find((l) => l.key === body.key);
  if (!line) throw bad('That line is not on the sheet.', 404);
  const row = await makeRow(place.id, month);
  if (DONE.includes(row.status)) throw bad('This sheet is finished.', 409);
  await db.prepare('INSERT INTO bonus_lines (sheet_id, key, kind, counted, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (sheet_id, key) DO UPDATE SET counted = EXCLUDED.counted')
    .run(row.id, line.key, line.kind, body.counted == null ? null : body.counted === true, by ?? null);
  return getSheet(place.id, month, today);
}

const tell = async (ids, note) => {
  try { if (ids.length) await import('./push.js').then((m) => m.sendPush(ids, { url: '/?leasing=bonuses', tag: 'bonuses', ...note })); } catch (e) { console.error('[bonuses] push:', e.message); }
};

/** It goes to the admin: sent by the manager, or by the app (no `by`) when the month is over. */
export async function sendSheet(placeId, asked, body = {}, by = null, today = todayHere()) {
  const month = monthOf(asked, today);
  const place = await mustPlace(placeId);
  const row = await makeRow(place.id, month);
  mustBeOpen(row);
  const now = await getSheet(place.id, month, today);
  if (!now.total && !now.look) throw bad('There is nothing on this sheet to send yet.', 409);
  await db.prepare("UPDATE bonus_sheets SET status = 'sent', sent_by = ?, sent_at = ?, note = ?, answer = NULL WHERE id = ?").run(by, Date.now(), text(body.note, 600), row.id);
  const masters = (await db.prepare("SELECT id FROM users WHERE role = 'master' AND NOT disabled").all()).map((u) => u.id).filter((id) => id !== by);
  await tell(masters, { title: `Bonus · ${place.name}`, body: `${monthName(month)}: ${usd(now.total)}${now.look ? `, and ${usd(now.look)} to look at` : ''}` });
  return getSheet(place.id, month, today);
}

/** When a month is over, whatever was earned in it goes to the admin by itself, a sheet a property. One the admin sent back waits for the manager. */
export async function sendMonth(today = todayHere()) {
  const month = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
  if (month < FIRST) return [];
  const sent = [];
  for (const s of (await listSheets(month, today)).sheets) if (s.status === 'open' && (s.total || s.look)) { await sendSheet(s.id, month, {}, null, today); sent.push(s.name); }
  return sent;
}

/** The admin approves it, as it stands then, or sends it back with a word why. */
export async function decideSheet(placeId, asked, body = {}, by, today = todayHere()) {
  const month = monthOf(asked, today);
  const place = await mustPlace(placeId);
  const ok = body.ok === true;
  await tx(async () => {
    const row = await db.prepare('SELECT * FROM bonus_sheets WHERE place_id = ? AND month = ? FOR UPDATE').get(place.id, month);
    if (row?.status !== 'sent') throw bad('This sheet is not waiting for an answer.', 409);
    if (!ok && !text(body.answer, 600)) throw bad('Write what has to be changed.');
    const { lines, total, look, rates } = await getSheet(place.id, month, today);
    await db.prepare('UPDATE bonus_sheets SET status = ?, answer = ?, decided_by = ?, decided_at = ?, kept = ? WHERE id = ?')
      .run(ok ? 'approved' : 'back', text(body.answer, 600), by ?? null, Date.now(), ok ? JSON.stringify({ lines, total, look: 0, rates, was_look: look }) : null, row.id);
  });
  const now = await rowOf(place.id, month);
  if (now.sent_by && now.sent_by !== by) await tell([now.sent_by], { title: ok ? `Bonus approved · ${usd(JSON.parse(now.kept).total)}` : 'Your bonus sheet came back', body: ok ? `${place.name}, ${monthName(month)}` : `${monthName(month)}: ${now.answer}` });
  return getSheet(place.id, month, today);
}

/** Written down as paid, on a day; or not paid after all. No money moves here. */
export async function markPaid(placeId, asked, body = {}, today = todayHere()) {
  const month = monthOf(asked, today);
  const row = await rowOf((await mustPlace(placeId)).id, month);
  if (!row || !DONE.includes(row.status)) throw bad('Approve the sheet first.', 409);
  const on = body.paid_on === null ? null : String(body.paid_on || today);
  if (on && (!isDate(on) || on > today)) throw bad('Choose the day it was paid.');
  await db.prepare('UPDATE bonus_sheets SET status = ?, paid_on = ? WHERE id = ?').run(on ? 'paid' : 'approved', on, row.id);
  return getSheet(placeId, month, today);
}

// ---------- routes (under /api/leasing) ----------

export const bonusRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
bonusRoutes.get('/bonuses', wrap(async (req, res) => res.json({ ...(await listSheets(req.query.month)), may: req.user.role === 'master' })));
bonusRoutes.get('/bonuses/count', wrap(async (req, res) => res.json({ waiting: req.user.role === 'master' ? await waitingSheets() : 0 })));
bonusRoutes.get('/bonuses/report', wrap(async (req, res) => res.json(await bonusReport(req.query.year))));
bonusRoutes.put('/bonuses/rates', requireMaster, wrap(async (req, res) => res.json(await saveRates(req.body))));
bonusRoutes.get('/bonuses/:id/:month', wrap(async (req, res) => res.json(await getSheet(req.params.id, req.params.month))));
bonusRoutes.post('/bonuses/:id/:month/line', requireMaster, wrap(async (req, res) => res.json(await setLine(req.params.id, req.params.month, req.body, req.user.id))));
bonusRoutes.post('/bonuses/:id/:month/send', wrap(async (req, res) => res.json(await sendSheet(req.params.id, req.params.month, req.body, req.user.id))));
bonusRoutes.post('/bonuses/:id/:month/decide', requireMaster, wrap(async (req, res) => res.json(await decideSheet(req.params.id, req.params.month, req.body, req.user.id))));
bonusRoutes.post('/bonuses/:id/:month/paid', requireMaster, wrap(async (req, res) => res.json(await markPaid(req.params.id, req.params.month, req.body))));

let timer = null;
export function startBonuses() {
  if (timer) return;
  const tick = () => sendMonth().then((sent) => sent.length && console.log(`[bonuses] sent to the admin: ${sent.join(', ')}`)).catch((e) => console.error('[bonuses]', e.message));
  timer = setInterval(tick, 60 * 60_000);
  timer.unref();
  setTimeout(tick, 90_000).unref();
}
