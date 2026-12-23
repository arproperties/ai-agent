import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { clockHere, msHere, todayHere } from './leasingRegion.js';
import { mustBeMine, onlyMine } from './buildingAccess.js';
import { userModules } from './modules.js';
import { usDate } from './usFormat.js';
import { createWorkOrder, LIVE, setWorker, updateWorkOrder, workOrderRef } from './workOrders.js';
import { staysBetween } from './stays.js';

// The units let by the night on Airbnb and the like. Each has the name it goes by there, which is how a booking
// email says whose it is, so the listings of several properties can be on one Airbnb account and every property
// still sees only its own. While a unit is one of these it is not offered for a lease; "Change to long-term" puts it
// back among the units for rent, and its calendar then tells Airbnb that every night is taken.
//
// Somebody can have one for longer, paying by the week or the month, with no day they leave: it is then off Airbnb (its
// calendar tells the sites that every night is taken) until the office marks it back, which is also when it is cleaned.
//
// Cleaning: the day a guest leaves, the unit needs cleaning from OUT on, and a work order for it is there by itself.
// It goes by itself to the property's cleaner (users.job), unless somebody else's name is typed on the unit.
// Finishing that work order, or tapping "Mark it clean" here, is the same thing: who cleaned it and when is kept.
//
// Not open before it is clean: after somebody moved out, every night stays taken on the sites until the unit is marked
// clean (notReady), whether what is left to do is a cleaning here or its make-ready (server/makeReady.js). After a guest,
// tonight stays taken, and every night once a day has gone by. Each time a site reads our calendar it is written down, so
// one that never did, or stopped, is seen (readsOf).

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const day = (c) => `to_char(${c}, 'YYYY-MM-DD')`;
const OUT = '11:00'; // the usual checkout time
const HOUR = 3600_000;
const STOPPED = 24 * HOUR; // the sites look every few hours: not once in a day, and something is wrong
const QUIET = 14; // days that "still taken" is believed for, when no guest or lease says so
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const dayOfMs = (ms) => todayHere(new Date(Number(ms)));
const newKey = () => randomBytes(24).toString('base64url');
export const OFFICE = 'Office'; // the "site" of nights the office closed itself

/**
 * SQL: the day a lease's nights are free from, seen on the day it is compared with: the day after its last night; or that
 * last day itself, once they moved out (a finished move-out, inspected or not: server/inspections.js).
 */
const FREE_DAY = (b) => `(CASE WHEN EXISTS (SELECT 1 FROM prop_inspections mo WHERE mo.booking_id = ${b}.id AND mo.kind = 'move_out' AND mo.complete) THEN ${b}.end_date ELSE ${b}.end_date + 1 END)`;

// ---------- the units ----------

async function unitOf(id, { on = true } = {}) {
  const u = await db.prepare(`SELECT a.unit_id, a.name, a.cleaner, a.off_on, u.unit_no, u.building_id, b.name AS building FROM airbnb_units a JOIN prop_units u ON u.id = a.unit_id JOIN prop_buildings b ON b.id = u.building_id WHERE a.unit_id = ?`).get(Number(id) || 0);
  if (!u || (on && u.off_on)) throw bad('That is not an Airbnb unit.', 404);
  return u;
}
const called = (u) => u.name || `Unit ${u.unit_no}`;

/** Two units of one name could not be told apart in a booking email. */
async function freeName(name, unitId) {
  const same = name && await db.prepare('SELECT u.unit_no FROM airbnb_units a JOIN prop_units u ON u.id = a.unit_id WHERE lower(a.name) = lower(?) AND a.unit_id <> ? AND a.off_on IS NULL').get(name, unitId);
  if (same) throw bad('Another Airbnb unit already has this name. Each listing needs its own.', 409);
}

/** A unit let by the night from now on. One that was changed to long-term comes back with what it had. */
export async function addUnit(body = {}, by, today = todayHere()) {
  const unit = await db.prepare('SELECT id, unit_no FROM prop_units WHERE id = ?').get(Number(body.unit_id) || 0);
  if (!unit) throw bad('Choose the unit.');
  await mustBeMine('unit', unit.id, 'Choose the unit.');
  const was = await db.prepare('SELECT off_on FROM airbnb_units WHERE unit_id = ?').get(unit.id);
  if (was && !was.off_on) throw bad(`Unit ${unit.unit_no} is already an Airbnb unit.`, 409);
  const name = text(body.name, 120);
  await freeName(name, unit.id);
  await db.prepare(`INSERT INTO airbnb_units (unit_id, name, cleaner, on_since, share_token, created_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (unit_id) DO UPDATE SET name = coalesce(excluded.name, airbnb_units.name), cleaner = coalesce(excluded.cleaner, airbnb_units.cleaner), on_since = excluded.on_since, off_on = NULL`)
    .run(unit.id, name, text(body.cleaner, 120), today, newKey(), by ?? null);
  return { ok: true };
}

export async function updateUnit(id, body = {}) {
  const u = await unitOf(id);
  const set = {};
  if ('name' in body) { set.name = text(body.name, 120); await freeName(set.name, u.unit_id); }
  if ('cleaner' in body) set.cleaner = text(body.cleaner, 120);
  const cols = Object.keys(set);
  if (cols.length) await db.prepare(`UPDATE airbnb_units SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE unit_id = ?`).run(...cols.map((c) => set[c]), u.unit_id);
  return { ok: true };
}

/** Guests still to come (or in it now), soonest first. */
const coming = (unitId, today) => db.prepare(`SELECT ${day('start_date')} AS start, ${day('end_date')} AS "end" FROM stays WHERE unit_id = ? AND gone_at IS NULL AND NOT blocked AND end_date > ?::date ORDER BY start_date`).all(unitId, today);

/** Back among the units for rent. With guests still booked it is asked twice: they have to be moved or cancelled on Airbnb. */
export async function toLongTerm(id, { sure } = {}, today = todayHere()) {
  const u = await unitOf(id);
  const guests = await coming(u.unit_id, today);
  if (guests.length && sure !== true) throw bad(`${guests.length} guest stay${guests.length === 1 ? ' is' : 's are'} still booked in ${called(u)}, the last one until ${usDate(guests.map((g) => g.end).sort().pop())}.`, 409);
  await db.prepare('UPDATE airbnb_units SET off_on = ?, held = NULL, held_who = NULL, held_note = NULL, held_on = NULL, held_ok_on = NULL WHERE unit_id = ?').run(today, u.unit_id);
  return { ok: true };
}

/** The Airbnb unit a booking email is about: the one whose listing name it carries, the longest name first. */
export async function unitNamed(words) {
  const all = ` ${String(words ?? '').replace(/\s+/g, ' ').toLowerCase()} `;
  const hit = (await db.prepare('SELECT unit_id, name FROM airbnb_units WHERE off_on IS NULL AND length(name) >= 4').all())
    .filter((u) => all.includes(u.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length);
  return hit[0]?.unit_id ?? null;
}

// ---------- somebody has it until it is marked back ----------

export const HOLDS = { guest: 'A guest for a few days', weekly: 'Pays every week', monthly: 'Pays every month', other: 'Something else' };

export async function hold(id, body = {}, today = todayHere()) {
  const u = await unitOf(id);
  if (!(body.kind in HOLDS)) throw bad('Say how they have it: a few days, by the week, or by the month.');
  await db.prepare('UPDATE airbnb_units SET held = ?, held_who = ?, held_note = ?, held_on = coalesce(held_on, ?), held_ok_on = ? WHERE unit_id = ?').run(body.kind, text(body.who, 120), text(body.note, 300), today, today, u.unit_id);
  return { ok: true };
}
const unhold = (unitId) => db.prepare('UPDATE airbnb_units SET held = NULL, held_who = NULL, held_note = NULL, held_on = NULL, held_ok_on = NULL WHERE unit_id = ? AND held IS NOT NULL').run(unitId);
/** Somebody looked, and it is still taken: it is not asked about again for a while. */
export async function stillTaken(id, today = todayHere()) {
  const u = await unitOf(id);
  await db.prepare('UPDATE airbnb_units SET held_ok_on = ? WHERE unit_id = ? AND held IS NOT NULL').run(today, u.unit_id);
  return { ok: true };
}
/** The mark on a unit whose lease just ended, or whose tenant just left, for the screen to ask about it; null when it has none. */
export async function heldOf(unitId) {
  const u = await db.prepare(`SELECT a.unit_id, u.unit_no, a.name, a.held, a.held_who AS who, ${day('a.held_on')} AS since FROM airbnb_units a JOIN prop_units u ON u.id = a.unit_id WHERE a.unit_id = ? AND a.off_on IS NULL AND a.held IS NOT NULL`).get(Number(unitId) || 0);
  return u || null;
}

/**
 * They are gone. It is cleaned first, and open on Airbnb again once it is marked clean; with `clean` it is clean already
 * (the mark was only left behind), so it is open now. `lease`: one that still has it, so its nights stay taken.
 * `making`: a work order of its make-ready that is not finished, which keeps them taken too.
 */
export async function markBack(id, by, today = todayHere(), now = Date.now(), { clean } = {}) {
  const u = await unitOf(id);
  const r = await unhold(u.unit_id);
  if (!r.changes) throw bad(`${called(u)} is already back on Airbnb.`, 409);
  let making = null;
  if (clean === true) ({ making } = await saidClean(u.unit_id, {}, by, today, now));
  else if (!(await openOf(u.unit_id)) && !(await turnOf(u.unit_id))) await makeCleaning(u, { due: today, dirty_at: now, why: 'They moved out' }, by, today);
  const lease = await db.prepare(`SELECT ${day('max(b.end_date)')} AS "end" FROM lease_bookings b WHERE b.unit_id = ? AND b.status = 'confirmed' AND b.start_date <= ?::date AND ${FREE_DAY('b')} > ?::date`).get(u.unit_id, today, today);
  return { ok: true, lease: lease?.end || null, ...(making ? { making } : {}) };
}

// ---------- cleaning ----------

const CLEANING = `SELECT c.id, c.unit_id, c.stay_id, c.booking_id, ${day('c.due_on')} AS due_on, c.dirty_at, c.why, c.started_at, c.cleaned_at, c.cleaner, c.note, c.work_order_id, u.unit_no, u.building_id, b.name AS building, a.name,
    w.status AS wo_status, w.assigned_to, ${day('w.reported_on')} AS wo_on, p.name AS marked_by
  FROM airbnb_cleanings c JOIN prop_units u ON u.id = c.unit_id JOIN prop_buildings b ON b.id = u.building_id LEFT JOIN airbnb_units a ON a.unit_id = c.unit_id
  LEFT JOIN lease_work_orders w ON w.id = c.work_order_id LEFT JOIN users p ON p.id = c.cleaned_by`;
const shape = ({ wo_on, wo_status, ...c }) => ({ ...c, dirty_at: Number(c.dirty_at), started_at: c.started_at == null ? null : Number(c.started_at), cleaned_at: c.cleaned_at == null ? null : Number(c.cleaned_at),
  work_order: c.work_order_id && wo_on ? { id: c.work_order_id, ref: workOrderRef({ id: c.work_order_id, reported_on: wo_on }), status: wo_status } : null });
const cleaningOf = async (id) => {
  const c = await db.prepare(`${CLEANING} WHERE c.id = ?`).get(Number(id) || 0);
  if (!c) throw bad('That cleaning is not there.', 404);
  return c;
};
const openOf = (unitId) => db.prepare('SELECT id FROM airbnb_cleanings WHERE unit_id = ? AND cleaned_at IS NULL ORDER BY id DESC LIMIT 1').get(unitId);

/** The make-ready of a unit after a move-out, not finished yet (server/makeReady.js). */
const turnOf = (unitId) => db.prepare('SELECT id FROM unit_turns WHERE unit_id = ? AND ready_at IS NULL').get(unitId);

/** One more cleaning, with its work order. `due`: the day the guest leaves. */
async function makeCleaning(u, { stay_id = null, booking_id = null, due, dirty_at, why }, by, today) {
  const next = (await coming(u.unit_id, today)).find((g) => g.start >= due);
  const { id } = await db.prepare('INSERT INTO airbnb_cleanings (unit_id, stay_id, booking_id, due_on, dirty_at, why) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').run(u.unit_id, stay_id, booking_id, due, dirty_at, why);
  const w = await createWorkOrder({
    unit_id: u.unit_id, category: 'Cleaning', reported_by: 'Airbnb', scheduled_on: due > today ? due : today, assigned_to: u.cleaner || '', auto_assign: 'cleaner', // a cleaner's, never maintenance's
    priority: next?.start === due ? 'urgent' : 'normal',
    detail: [`Airbnb cleaning: ${called(u)}.`, `${why}.`, next ? `The next guest arrives ${next.start === due ? 'the same day' : usDate(next.start)}.` : ''].filter(Boolean).join(' '),
  }, by ?? null, today);
  await db.prepare('UPDATE airbnb_cleanings SET work_order_id = ? WHERE id = ?').run(w.id, id);
  return id;
}

/** SQL: the unit's make-ready is going on (it is cleaned in that), or was finished since `end`. */
const MADE_READY = (unit, end) => `EXISTS (SELECT 1 FROM unit_turns t WHERE t.unit_id = ${unit} AND (t.ready_at IS NULL OR to_timestamp(t.ready_at)::date >= ${end}))`;

/**
 * Every guest who has left (and every lease that ended) in an Airbnb unit has a cleaning, made the morning they leave.
 * Not one somebody has by the week or the month: that is cleaned when it is marked back.
 * A stay that was made longer, or cancelled, takes back the one nobody has begun. Run every few minutes.
 */
export async function turnovers(today = todayHere()) {
  const moved = await db.prepare(`SELECT c.id, c.work_order_id FROM airbnb_cleanings c JOIN stays s ON s.id = c.stay_id
    WHERE c.cleaned_at IS NULL AND c.started_at IS NULL AND (s.gone_at IS NOT NULL OR s.end_date > c.due_on)`).all();
  for (const c of moved) {
    await db.prepare('DELETE FROM airbnb_cleanings WHERE id = ?').run(c.id);
    const w = c.work_order_id && await db.prepare('SELECT status FROM lease_work_orders WHERE id = ?').get(c.work_order_id);
    if (w && LIVE.includes(w.status)) await updateWorkOrder(c.work_order_id, { status: 'cancelled', cancel_reason: 'The guest’s stay was changed on Airbnb.' }, null, today);
  }
  const left = await db.prepare(`SELECT x.*, a.name, a.cleaner, u.unit_no FROM (
      SELECT s.unit_id, s.id AS stay_id, NULL::int AS booking_id, ${day('s.end_date')} AS due FROM stays s WHERE s.gone_at IS NULL AND NOT s.blocked AND s.end_date <= ?::date
      UNION ALL SELECT b.unit_id, NULL, b.id, ${day('b.end_date')} FROM lease_bookings b WHERE b.status = 'confirmed' AND b.end_date < ?::date
        AND NOT EXISTS (SELECT 1 FROM lease_bookings n WHERE n.unit_id = b.unit_id AND n.tenant_id = b.tenant_id AND n.status = 'confirmed' AND n.start_date > b.start_date)
    ) x JOIN airbnb_units a ON a.unit_id = x.unit_id AND a.off_on IS NULL AND (a.held IS NULL OR (a.held = 'guest' AND x.stay_id IS NOT NULL)) JOIN prop_units u ON u.id = x.unit_id
    WHERE x.due::date > a.on_since AND NOT EXISTS (SELECT 1 FROM airbnb_cleanings c WHERE c.unit_id = x.unit_id AND (c.stay_id = x.stay_id OR c.due_on >= x.due::date))
      AND (x.booking_id IS NULL OR NOT ${MADE_READY('x.unit_id', 'x.due::date')})
    ORDER BY x.due`).all(today, today);
  let made = 0;
  for (const g of left) {
    // The same guest can be there twice (a booking and a lease, or two sites): one cleaning a day.
    if (await db.prepare('SELECT 1 FROM airbnb_cleanings WHERE unit_id = ? AND due_on >= ?::date').get(g.unit_id, g.due)) continue;
    await makeCleaning(g, { stay_id: g.stay_id, booking_id: g.booking_id, due: g.due, dirty_at: msHere(g.due, OUT), why: `Guest out ${usDate(g.due)}${g.stay_id ? ' by 11 AM' : ''}` }, null, today);
    made++;
  }
  return made;
}

/** Somebody saw that a unit has to be cleaned, whatever the calendar says. */
export async function needsCleaning(id, { why } = {}, by, today = todayHere(), now = Date.now()) {
  const u = await unitOf(id);
  const open = await openOf(u.unit_id);
  if (open) {
    await db.prepare('UPDATE airbnb_cleanings SET dirty_at = least(dirty_at, ?) WHERE id = ?').run(now, open.id); // left earlier than 11
    return { ok: true };
  }
  await makeCleaning(u, { due: today, dirty_at: now, why: text(why, 300) || 'It needs cleaning' }, by, today);
  return { ok: true };
}

const nameOf = async (userId) => (userId ? (await db.prepare('SELECT name FROM users WHERE id = ?').get(userId))?.name : null) || null;

export async function startCleaning(id, by, now = Date.now()) {
  const c = await cleaningOf(id);
  if (c.cleaned_at) throw bad('It is already clean.', 409);
  await db.prepare('UPDATE airbnb_cleanings SET started_at = coalesce(started_at, ?), dirty_at = least(dirty_at, ?) WHERE id = ?').run(now, now, c.id);
  if (c.work_order_id && ['open', 'assigned'].includes(c.wo_status)) await updateWorkOrder(c.work_order_id, { status: 'in_progress', ...(c.assigned_to ? {} : { assigned_to: await nameOf(by) }) }, by);
  return { ok: true };
}

/**
 * What goes with a unit being clean. The mark that somebody has it, when it was asked about: `held` is 'clear' or 'keep'.
 * And its make-ready after the move-out is finished with it, unless somebody is still at work on that: `making` is then
 * the work order that keeps its nights taken.
 */
async function settle(unitId, held, by, today) {
  if (held === 'clear') await unhold(unitId);
  else if (held === 'keep') await stillTaken(unitId, today);
  const { readyAsIs } = await import('./makeReady.js');
  const making = await readyAsIs(unitId, by, today);
  return making ? { making } : {};
}

/** The make-ready of a unit is finished (server/makeReady.js): an Airbnb unit is clean with it, and its nights open. */
export async function madeReady(unitId, { cleaner, by } = {}, now = Date.now()) {
  const u = await db.prepare('SELECT unit_id FROM airbnb_units WHERE unit_id = ? AND off_on IS NULL').get(unitId);
  if (!u) return;
  const open = await openOf(unitId);
  if (open) {
    const c = await cleaningOf(open.id);
    if (c.work_order_id && LIVE.includes(c.wo_status)) await updateWorkOrder(c.work_order_id, { status: 'done', resolution: 'Cleaned', ...(cleaner ? { assigned_to: cleaner } : {}) }, by); // which marks it clean (followWorkOrder)
    await db.prepare('UPDATE airbnb_cleanings SET cleaned_at = ?, cleaned_by = ?, cleaner = coalesce(?, cleaner), dirty_at = least(dirty_at, ?) WHERE id = ? AND cleaned_at IS NULL').run(now, by ?? null, cleaner ?? null, now, open.id);
    return;
  }
  // Marked clean here a moment ago, which is what finished it: not twice.
  if (await db.prepare('SELECT 1 FROM airbnb_cleanings WHERE unit_id = ? AND cleaned_at > ?').get(unitId, now - 5 * 60_000)) return;
  await db.prepare('INSERT INTO airbnb_cleanings (unit_id, due_on, dirty_at, why, cleaned_at, cleaned_by, cleaner) VALUES (?, ?, ?, ?, ?, ?, ?)').run(unitId, dayOfMs(now), now, 'Made ready', now, by ?? null, cleaner ?? null);
}

/** It is clean: who cleaned it, and a word about it. Its work order is done with it. */
export async function cleaned(id, { cleaner, note, held } = {}, by, now = Date.now()) {
  const c = await cleaningOf(id);
  if (c.cleaned_at) throw bad('It is already clean.', 409);
  const who = text(cleaner, 120) || c.assigned_to || await nameOf(by);
  const said = text(note, 600);
  if (c.work_order_id && LIVE.includes(c.wo_status)) await updateWorkOrder(c.work_order_id, { status: 'done', resolution: said || 'Cleaned', ...(who ? { assigned_to: who } : {}) }, by);
  await db.prepare('UPDATE airbnb_cleanings SET cleaned_at = ?, cleaned_by = ?, cleaner = ?, note = ?, dirty_at = least(dirty_at, ?) WHERE id = ?').run(now, by ?? null, who, said, now, c.id);
  return { ok: true, ...(await settle(c.unit_id, held, by, dayOfMs(now))) };
}

/** Who cleaned it, put right afterwards: on the cleaning, and on its work order when that is finished. */
export async function setCleaner(id, { cleaner } = {}, by) {
  const c = await cleaningOf(id);
  if (!c.cleaned_at) throw bad('It is not clean yet. Say who cleaned it when you mark it clean.', 409);
  const who = text(cleaner, 120);
  if (!who) throw bad('Write who cleaned it.');
  await db.prepare('UPDATE airbnb_cleanings SET cleaner = ? WHERE id = ?').run(who, c.id);
  if (c.work_order_id) await setWorker(c.work_order_id, who, by);
  return { ok: true };
}

/** Said to be clean with no cleaning waiting: how a unit starts. */
export async function saidClean(id, { cleaner, note, held } = {}, by, today = todayHere(), now = Date.now()) {
  const u = await unitOf(id);
  const open = await openOf(u.unit_id);
  if (open) return cleaned(open.id, { cleaner, note, held }, by, now);
  await db.prepare('INSERT INTO airbnb_cleanings (unit_id, due_on, dirty_at, why, cleaned_at, cleaned_by, cleaner, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(u.unit_id, today, now, 'Checked', now, by ?? null, text(cleaner, 120), text(note, 600));
  return { ok: true, ...(await settle(u.unit_id, held, by, today)) };
}

/** A work order moved on (server/workOrders.js): when it is a cleaning's, the unit's state goes with it. */
export async function followWorkOrder(id, status, by, now = Date.now()) {
  const c = await db.prepare('SELECT id, unit_id, cleaned_at FROM airbnb_cleanings WHERE work_order_id = ?').get(Number(id) || 0);
  if (!c) return;
  if (status === 'done' && !c.cleaned_at) {
    const w = await db.prepare('SELECT assigned_to, resolution FROM lease_work_orders WHERE id = ?').get(id);
    await db.prepare('UPDATE airbnb_cleanings SET cleaned_at = ?, cleaned_by = ?, cleaner = ?, note = ?, dirty_at = least(dirty_at, ?) WHERE id = ?').run(now, by ?? null, w.assigned_to || await nameOf(by), text(w.resolution, 600), now, c.id);
    const { readyAsIs } = await import('./makeReady.js');
    await readyAsIs(c.unit_id, by, dayOfMs(now), { damaged: false }); // what was found damaged is for the office to say
  } else if (LIVE.includes(status) && c.cleaned_at) {
    await db.prepare('UPDATE airbnb_cleanings SET cleaned_at = NULL, cleaned_by = NULL WHERE id = ?').run(c.id); // reopened: not clean after all
  } else if (status === 'in_progress') {
    await db.prepare('UPDATE airbnb_cleanings SET started_at = coalesce(started_at, ?) WHERE id = ?').run(now, c.id);
  } else if (status === 'cancelled' && !c.cleaned_at) {
    await db.prepare('UPDATE airbnb_cleanings SET work_order_id = NULL WHERE id = ?').run(c.id); // still dirty until somebody says it is clean
  }
}

/** Who cleaned what, between two days. */
export async function history({ from, to } = {}, today = todayHere()) {
  const [a, b] = [isDate(String(from || '')) ? from : plus(today, -30), isDate(String(to || '')) ? to : today];
  const mine = onlyMine('u.building_id');
  const rows = await db.prepare(`${CLEANING} WHERE c.cleaned_at >= ? AND c.cleaned_at < ?${mine ? ` AND ${mine.sql}` : ''} ORDER BY c.cleaned_at DESC`).all(msHere(a, '00:00'), msHere(plus(b, 1), '00:00'), ...(mine?.args || []));
  return { from: a, to: b, rows: rows.map(shape) };
}

// ---------- nights the office closes ----------

/** Nobody can book these nights: `start` is the first one closed, `end` the day it opens again. */
export async function closeNights(id, body = {}, by) {
  const u = await unitOf(id);
  const [start, end] = [String(body.start || ''), String(body.end || '')];
  if (!isDate(start) || !isDate(end)) throw bad('Choose the first night to close, and the day it opens again.');
  if (end <= start) throw bad('The day it opens again must be after the first night.');
  const guest = await db.prepare(`SELECT ${day('start_date')} AS s, ${day('end_date')} AS e FROM stays WHERE unit_id = ? AND gone_at IS NULL AND NOT blocked AND start_date < ?::date AND end_date > ?::date ORDER BY start_date LIMIT 1`).get(u.unit_id, end, start);
  if (guest) throw bad(`A guest is booked from ${usDate(guest.s)} to ${usDate(guest.e)}. Change that on Airbnb first.`, 409);
  await db.prepare('INSERT INTO stays (unit_id, site, start_date, end_date, blocked, note, created_by) VALUES (?, ?, ?, ?, true, ?, ?)').run(u.unit_id, OFFICE, start, end, text(body.note, 600), by ?? null);
  return { ok: true };
}
export async function openNights(id) {
  const r = await db.prepare('DELETE FROM stays WHERE id = ? AND blocked AND link_id IS NULL').run(Number(id) || 0);
  if (!r.changes) throw bad('Those nights were closed on Airbnb. Open them there.', 409);
  return { ok: true };
}

// ---------- not open before it is clean ----------

/**
 * The units that are not ready for a guest, and so not open on the sites yet: Map of unit → { why, since, all }.
 * `why`: 'cleaning' (dirty, or being cleaned), 'making' (the make-ready after a move-out), or 'ended' (a lease ran out and
 * nobody has said since that it is clean). `all`: every night stays taken; else tonight only, as when a guest left today.
 * Whoever came in after that settles it: somebody forgot to say it was clean.
 */
export async function notReady(ids, today = todayHere(), now = Date.now()) {
  const [open, turns, ended, came] = [
    await db.prepare(`SELECT unit_id, stay_id, ${day('due_on')} AS since FROM airbnb_cleanings WHERE cleaned_at IS NULL AND dirty_at <= ? AND unit_id = ANY(?::int[])`).all(now, ids),
    await db.prepare('SELECT unit_id, created_at FROM unit_turns WHERE ready_at IS NULL AND unit_id = ANY(?::int[])').all(ids),
    await db.prepare(`SELECT b.unit_id, ${day('max(b.end_date)')} AS since FROM lease_bookings b JOIN airbnb_units a ON a.unit_id = b.unit_id AND a.off_on IS NULL
      WHERE b.status = 'confirmed' AND ${FREE_DAY('b')} <= ?::date AND b.end_date > a.on_since AND b.unit_id = ANY(?::int[])
        AND NOT EXISTS (SELECT 1 FROM lease_bookings n WHERE n.unit_id = b.unit_id AND n.tenant_id = b.tenant_id AND n.status = 'confirmed' AND n.start_date > b.start_date)
        AND NOT EXISTS (SELECT 1 FROM airbnb_cleanings c WHERE c.unit_id = b.unit_id AND (c.due_on >= b.end_date OR (c.cleaned_at IS NOT NULL AND to_timestamp(c.cleaned_at / 1000)::date >= b.end_date)))
        AND NOT EXISTS (SELECT 1 FROM unit_turns t WHERE t.unit_id = b.unit_id AND to_timestamp(t.ready_at)::date >= b.end_date) GROUP BY b.unit_id`).all(today, ids),
    await db.prepare(`SELECT unit_id, ${day('max(start_date)')} AS day FROM (SELECT unit_id, start_date FROM stays WHERE gone_at IS NULL AND NOT blocked AND start_date < ?::date
      UNION ALL SELECT unit_id, start_date FROM lease_bookings WHERE status = 'confirmed' AND start_date < ?::date) x WHERE unit_id = ANY(?::int[]) GROUP BY unit_id`).all(today, today, ids),
  ];
  const last = new Map(came.map((c) => [c.unit_id, c.day]));
  const out = new Map();
  const add = (unit, why, since, all) => {
    if (last.get(unit) > since) return;
    const had = out.get(unit);
    if (!had || (all && !had.all)) out.set(unit, { why, since, all });
  };
  for (const c of open) add(c.unit_id, 'cleaning', c.since, !c.stay_id || c.since < today);
  for (const t of turns) add(t.unit_id, 'making', dayOfMs(Number(t.created_at) * 1000), true);
  for (const b of ended) add(b.unit_id, 'ended', b.since, true);
  return out;
}

// ---------- whether the sites read our calendar ----------

/** A site read a unit's calendar. A person opening the link is not one, nor is a check of our own. */
async function wasRead(unitId, site, agent, now = Date.now()) {
  await db.prepare(`INSERT INTO stay_reads (unit_id, site, first_at, last_at, times, agent) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT (unit_id, site) DO UPDATE SET last_at = excluded.last_at, times = stay_reads.times + 1, agent = excluded.agent`).run(unitId, site, now, now, text(agent, 200));
}
const byPerson = (req) => !!(req.get('sec-fetch-mode') || req.get('sec-fetch-dest')) || /\b(curl|wget|postman)/i.test(req.get('user-agent') || '');

/**
 * When each site last read a unit's calendar: 'ok', 'waiting' (not a day since we began to look), 'never' or 'stopped'.
 * Airbnb is always looked for; Vrbo once its own link is here, or it has read ours.
 */
function readsOf(unit, links, reads, now) {
  const its = reads.filter((r) => r.unit_id === unit.unit_id);
  const sites = ['Airbnb', ...['Vrbo', 'Booking.com'].filter((s) => its.some((r) => r.site === s) || links.some((l) => l.unit_id === unit.unit_id && l.site === s))];
  return sites.map((site) => {
    const last = Number(its.find((r) => r.site === site)?.last_at) || null;
    return { site, last, state: last ? (now - last > STOPPED ? 'stopped' : 'ok') : now - Number(unit.reads_from) > STOPPED ? 'never' : 'waiting' };
  });
}

// ---------- the board ----------

/** Who may read guests' and tenants' names here. A cleaner with this screen alone sees the days only. */
const seesNames = (have) => have.some((m) => ['calendar', 'leasing', 'tenants'].includes(m));

/**
 * Every Airbnb unit that is theirs, and how it is now: guest (somebody is in it), leased (a lease has it), dirty,
 * cleaning (somebody is on it), rented (by the week or the month, until it is marked back), closed (the office or Airbnb closed the nights), ready (clean and empty), or
 * unknown (nobody has said yet whether it is clean). `making`: it is made ready after a move-out (server/makeReady.js).
 * `waits`: the nights that stay taken on the sites until it is marked clean, 'tonight' or 'all'. `nobody`: it is marked
 * taken, and no guest or lease is known that has it.
 */
export async function board(user, today = todayHere(), now = Date.now()) {
  return unitsNow(seesNames(await userModules(user)), today, now);
}
async function unitsNow(names, today, now) {
  const mine = onlyMine('b.id');
  const all = await db.prepare(`SELECT a.unit_id, a.name, a.cleaner, ${day('a.off_on')} AS off_on, a.held, a.held_who, a.held_note, ${day('a.held_on')} AS held_on, ${day('a.held_ok_on')} AS held_ok_on, a.share_token, a.reads_from, u.unit_no, u.type, u.blocked, b.id AS building_id, b.name AS building, p.name AS place
    FROM airbnb_units a JOIN prop_units u ON u.id = a.unit_id JOIN prop_buildings b ON b.id = u.building_id LEFT JOIN prop_places p ON p.id = b.place_id
    ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY p.name NULLS LAST, b.name, NULLIF(regexp_replace(u.unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, u.unit_no`).all(...(mine?.args || []));
  const units = all.filter((u) => !u.off_on);
  const ids = units.map((u) => u.unit_id);
  const stays = (await staysBetween(today, plus(today, 400))).filter((s) => s.unit_id && s.end > today);
  const leaving = (await staysBetween(today, today)).filter((s) => !s.blocked && s.end === today);
  const leases = await db.prepare(`SELECT b.unit_id, t.full_name AS tenant, ${day('b.start_date')} AS start, ${day('b.end_date')} AS "end" FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id
    WHERE b.status = 'confirmed' AND ${FREE_DAY('b')} > ?::date AND b.unit_id = ANY(?::int[]) ORDER BY b.start_date`).all(today, ids);
  const open = (await db.prepare(`${CLEANING} WHERE c.cleaned_at IS NULL AND c.unit_id = ANY(?::int[]) ORDER BY c.id`).all(ids)).map(shape);
  const last = (await db.prepare(`${CLEANING} WHERE c.id IN (SELECT DISTINCT ON (unit_id) id FROM airbnb_cleanings WHERE cleaned_at IS NOT NULL AND unit_id = ANY(?::int[]) ORDER BY unit_id, cleaned_at DESC)`).all(ids)).map(shape);
  const links = await db.prepare('SELECT id, unit_id, site, last_error, last_ok_at FROM stay_links WHERE unit_id = ANY(?::int[]) ORDER BY site').all(ids);
  const reads = await db.prepare('SELECT unit_id, site, last_at FROM stay_reads WHERE unit_id = ANY(?::int[])').all(ids);
  const waiting = await notReady(ids, today, now);
  const turns = await db.prepare('SELECT t.unit_id, t.id, t.started_at, i.id AS inspection_id FROM unit_turns t LEFT JOIN prop_inspections i ON i.id = t.inspection_id WHERE t.ready_at IS NULL AND t.unit_id = ANY(?::int[])').all(ids);
  const over = await db.prepare(`SELECT b.unit_id, ${day(`max(${FREE_DAY('b')})`)} AS free FROM lease_bookings b WHERE b.status = 'confirmed' AND ${FREE_DAY('b')} <= ?::date AND b.unit_id = ANY(?::int[]) GROUP BY b.unit_id`).all(today, ids);
  const who = (n, other) => (names ? n || other : other);

  const list = units.map(({ share_token, blocked, off_on, held, held_who, held_note, held_on, held_ok_on, reads_from, ...u }) => {
    const its = stays.filter((s) => s.unit_id === u.unit_id);
    const guests = its.filter((s) => !s.blocked);
    const out = leaving.find((s) => s.unit_id === u.unit_id);
    const done = last.find((x) => x.unit_id === u.unit_id) || null;
    // Somebody who leaves today is in it until checkout, unless it was cleaned already.
    const inside = guests.find((s) => s.start <= today) || (out && now < msHere(today, OUT) && !(done && done.due_on >= today) ? out : null);
    const next = guests.find((s) => s.start > today) || null;
    const lease = leases.find((l) => l.unit_id === u.unit_id && l.start <= today);
    const closed = its.find((s) => s.blocked && s.start <= today);
    const c = open.filter((x) => x.unit_id === u.unit_id).pop() || null;
    const dirty = !!c && c.dirty_at <= now;
    // A guest who came in after it was dirtied is in it: whoever cleaned it forgot to say so.
    const forgotten = dirty && [inside, lease].some((x) => x && x.start > c.due_on && x.start < today);
    const wait = waiting.get(u.unit_id) || null;
    const turn = wait && turns.find((t) => t.unit_id === u.unit_id);
    const state = dirty && !forgotten ? (c.started_at ? 'cleaning' : 'dirty') : held === 'guest' || (inside && !held) ? 'guest' : held ? 'rented' : lease && lease.end > today ? 'leased' : turn || (wait?.why === 'ended' && !lease) ? 'making' : lease ? 'leased' : blocked || closed ? 'closed' : done || c ? 'ready' : 'unknown';
    // Taken, with nobody known to have it: asked about at once when no name was written, their lease ran out or it was cleaned since; else after a while.
    const sure = held_ok_on || held_on || today;
    const left = over.find((x) => x.unit_id === u.unit_id)?.free;
    const nobody = !!held && !inside && !lease && !!(daysFrom(sure, today) >= QUIET || (sure < today && !held_who) || (left && left > sure) || (done && dayOfMs(done.cleaned_at) > sure));
    return { ...u, state, forgotten, nobody, waits: wait ? (wait.all ? 'all' : 'tonight') : null, waits_since: wait?.since || null,
      turn: turn ? { id: turn.id, started: !!turn.started_at } : null,
      held: held ? { kind: held, says: HOLDS[held], who: names ? held_who : null, note: held_note, since: held_on } : null,
      stay: inside ? { guest: who(inside.guest, 'Guest'), start: inside.start, end: inside.end, site: inside.sites.join(' + '), clash: names ? inside.clash : null } : null,
      lease: lease ? { tenant: who(lease.tenant, 'Tenant'), end: lease.end } : null,
      leaves_today: !!out, arrives_today: guests.some((s) => s.start === today),
      next: next ? { guest: who(next.guest, 'Guest'), start: next.start, end: next.end, clash: names ? next.clash : null } : null,
      closed: its.filter((s) => s.blocked).map((s) => ({ id: s.id, start: s.start, end: s.end, note: s.note, ours: s.by_hand, site: s.site })), off: blocked,
      cleaning: c && !forgotten ? { id: c.id, since: c.dirty_at, due_on: c.due_on, started_at: c.started_at, why: c.why, assigned_to: c.assigned_to, work_order: c.work_order } : null, open_cleaning: c?.id ?? null,
      cleaned: done ? { id: done.id, at: done.cleaned_at, cleaner: done.cleaner || done.marked_by, note: done.note } : null,
      links: links.filter((l) => l.unit_id === u.unit_id).map(({ unit_id, last_ok_at, ...l }) => ({ ...l, ok: !!last_ok_at && !l.last_error })),
      reads: names ? readsOf({ ...u, reads_from }, links, reads, now) : [],
      share_token: names ? share_token : undefined };
  });
  const cleaners = [...new Set([...units.map((u) => u.cleaner), ...(await db.prepare(`SELECT c.cleaner FROM airbnb_cleanings c JOIN prop_units u ON u.id = c.unit_id WHERE c.cleaner IS NOT NULL${mine ? ` AND ${onlyMine('u.building_id').sql}` : ''} ORDER BY c.id DESC LIMIT 200`).all(...(mine?.args || []))).map((r) => r.cleaner)].filter(Boolean))].slice(0, 8);
  return { today, time: clockHere(now).time, units: list, long_term: all.filter((u) => u.off_on).map(({ unit_id, unit_no, name, building, off_on }) => ({ unit_id, unit_no, name, building, off_on })), cleaners, names };
}
/** How many need cleaning now, for the menu. */
export async function dirtyCount(user) {
  return { dirty: (await board(user)).units.filter((u) => ['dirty', 'cleaning', 'making'].includes(u.state)).length };
}

/**
 * What somebody has to look at: a unit marked taken with no guest or lease, one that has been closed for more than a day
 * waiting to be marked clean, and a site that does not read our calendar. For the Alerts (server/leasingAlerts.js).
 */
export async function airbnbWarnings(today = todayHere(), now = Date.now()) {
  const out = [];
  for (const u of (await unitsNow(true, today, now)).units) {
    const add = (kind, since, more = {}) => out.push({ kind, since, unit_id: u.unit_id, unit_no: u.unit_no, building_id: u.building_id, building: u.building, ...more });
    if (u.nobody) add('taken', u.held.since);
    if (u.waits === 'all' && u.waits_since < today) add('clean', u.waits_since);
    for (const r of u.reads) if (['never', 'stopped'].includes(r.state)) add('read', r.last ? dayOfMs(r.last) : null, { site: r.site });
  }
  return out;
}

// ---------- the calendar Airbnb reads ----------

const stamp = (d) => d.replace(/-/g, '');
/**
 * The nights of a unit that are taken, as a calendar file for a site to read, so nobody books them there: leases,
 * nights the office closed, and bookings from the other sites. Never the site's own (it would read its bookings back
 * and keep them after they are cancelled), and no names: "Not available" is all it says. A unit that is not clean yet is
 * taken until somebody says it is (notReady). Null when the key is nobody's. `read`: told whose it was, for the log.
 */
export async function feed(key, file, today = todayHere(), now = Date.now(), read = null) {
  const site = { 'airbnb.ics': 'Airbnb', 'vrbo.ics': 'Vrbo', 'booking.ics': 'Booking.com', 'other.ics': 'Other' }[String(file).toLowerCase()];
  const u = site && /^[\w-]{20,60}$/.test(key) && await db.prepare('SELECT a.unit_id, a.off_on, a.held, u.blocked FROM airbnb_units a JOIN prop_units u ON u.id = a.unit_id WHERE a.share_token = ?').get(key);
  if (!u) return null;
  await read?.(u.unit_id, site);
  const wait = u.off_on ? null : (await notReady([u.unit_id], today, now)).get(u.unit_id);
  const all = u.off_on || u.held || u.blocked || wait?.all;
  const rows = all ? [{ id: `unit-${u.unit_id}`, start: today, end: plus(today, 730) }] : await db.prepare(`SELECT 'lease-' || b.id AS id, ${day('b.start_date')} AS start, ${day(`${FREE_DAY('b')}`)} AS "end" FROM lease_bookings b
      WHERE b.unit_id = ? AND (b.status = 'confirmed' OR (b.status = 'draft' AND b.reserved_on IS NOT NULL)) AND ${FREE_DAY('b')} > ?::date
    UNION ALL SELECT 'stay-' || s.id, ${day('s.start_date')}, ${day('s.end_date')} FROM stays s
      WHERE s.unit_id = ? AND s.gone_at IS NULL AND s.end_date > ?::date AND s.site <> ? AND (s.link_id IS NULL OR NOT s.blocked) ORDER BY 2`).all(u.unit_id, today, u.unit_id, today, site);
  if (!all && wait) rows.unshift({ id: `clean-${u.unit_id}`, start: today, end: plus(today, 1) }); // tonight, until it is marked clean
  const made = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//JNRPro//Unit calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    ...rows.flatMap((r) => ['BEGIN:VEVENT', `UID:${r.id}@jnrpro`, `DTSTAMP:${made}`, `DTSTART;VALUE=DATE:${stamp(r.start)}`, `DTEND;VALUE=DATE:${stamp(r.end)}`, 'SUMMARY:Not available', 'END:VEVENT']),
    'END:VCALENDAR', ''].join('\r\n');
}

// ---------- routes ----------

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
/** Public: the sites read it with nobody signed in. Mount at /api/stays. */
export const stayFeedRoutes = Router();
stayFeedRoutes.get('/:key/:file', wrap(async (req, res) => {
  const out = await feed(req.params.key, req.params.file, undefined, undefined, byPerson(req) ? null : (unit, site) => wasRead(unit, site, req.get('user-agent')).catch((e) => console.error('[airbnb] read:', e.message)));
  if (!out) return res.status(404).type('text/plain').send('Not found');
  res.set({ 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' }).send(out);
}));

export const airbnbRoutes = Router(); // under /api/leasing
airbnbRoutes.get('/airbnb', wrap(async (req, res) => res.json(await board(req.user))));
airbnbRoutes.get('/airbnb/count', wrap(async (req, res) => res.json(await dirtyCount(req.user))));
airbnbRoutes.get('/airbnb/cleanings', wrap(async (req, res) => res.json(await history(req.query))));
airbnbRoutes.post('/airbnb/units', wrap(async (req, res) => res.json(await addUnit(req.body, req.user.id))));
airbnbRoutes.put('/airbnb/units/:id', wrap(async (req, res) => res.json(await updateUnit(req.params.id, req.body))));
airbnbRoutes.post('/airbnb/units/:id/longterm', wrap(async (req, res) => res.json(await toLongTerm(req.params.id, req.body))));
airbnbRoutes.post('/airbnb/units/:id/hold', wrap(async (req, res) => res.json(await hold(req.params.id, req.body))));
airbnbRoutes.post('/airbnb/units/:id/back', wrap(async (req, res) => res.json(await markBack(req.params.id, req.user.id, undefined, undefined, { clean: req.body?.clean === true }))));
airbnbRoutes.post('/airbnb/units/:id/still', wrap(async (req, res) => res.json(await stillTaken(req.params.id))));
airbnbRoutes.post('/airbnb/units/:id/dirty', wrap(async (req, res) => res.json(await needsCleaning(req.params.id, req.body, req.user.id))));
airbnbRoutes.post('/airbnb/units/:id/clean', wrap(async (req, res) => res.json(await saidClean(req.params.id, req.body, req.user.id))));
airbnbRoutes.post('/airbnb/units/:id/close', wrap(async (req, res) => res.json(await closeNights(req.params.id, req.body, req.user.id))));
airbnbRoutes.post('/airbnb/nights/:id/open', wrap(async (req, res) => res.json(await openNights(req.params.id))));
airbnbRoutes.put('/airbnb/cleanings/:id', wrap(async (req, res) => res.json(await setCleaner(req.params.id, req.body, req.user.id))));
airbnbRoutes.post('/airbnb/cleanings/:id/start', wrap(async (req, res) => res.json(await startCleaning(req.params.id, req.user.id))));
airbnbRoutes.post('/airbnb/cleanings/:id/done', wrap(async (req, res) => res.json(await cleaned(req.params.id, req.body, req.user.id))));

let timer = null;
export function startAirbnb() {
  if (timer) return;
  const tick = () => turnovers().catch((e) => console.error('[airbnb]', e.message));
  timer = setInterval(tick, 10 * 60_000);
  timer.unref();
  setTimeout(tick, 45_000).unref();
}
