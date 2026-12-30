import { Router } from 'express';
import multer from 'multer';
import { rmSync } from 'node:fs';
import { db, tx } from './db.js';
import { DATA_DIR } from './config.js';
import { saveFile, sendDoc } from './properties.js';
import { bad, isDate, bookingRef, todayHere } from './leasing.js';
import { holders } from './modules.js';
import { canRing } from './phones.js';
import { usDate } from './usFormat.js';
import { allLimits, CREW_JOBS, myLimit, onlyMine, mustBeMine, sees } from './buildingAccess.js';
import { listWithWords, meanings, readsIn, translate, withMeaning, withWords } from './ownWords.js';

// Work orders: a repair to a unit, from the report to the fix. It belongs to the unit, and
// carries the lease and tenant the unit had on the day it was reported, which the server
// works out, so one is never tied to the wrong tenant; an empty unit's has neither.
//
// Who fixes it is a maintenance account of the property (users.job), or a name typed in (a
// vendor). A new one goes by itself to the property's maintenance person with the fewest
// open jobs. They are told on their phone, accept it, say they are on the way, start it,
// add photos and notes, and mark it done; the tenant and the office are told as it goes
// (here, server/tenantApp.js and server/smsAuto.js). A maintenance account sees only the
// work orders given to it.
//
// Cleaning is the same thing for a cleaner's account: a work order of a cleaning type goes to
// the property's cleaner, who takes photos before starting and after finishing, and cannot
// start or finish without them. It can be for a unit or for a place of the property that is
// no unit (its office, the laundry room: `area`). An Airbnb unit's is made when the guest
// leaves (server/airbnb.js), a moved-out unit's when the office sends the cleaner
// (server/makeReady.js). Nothing is charged. Every change is written to its history
// (lease_work_order_events), and a row of that history is never changed afterwards.

export const STATUS = { open: 'Open', assigned: 'Assigned', in_progress: 'In progress', done: 'Done', closed: 'Closed', cancelled: 'Cancelled' };
/** Where one given to a maintenance person stands before the work starts: taken, or on the way. */
export const STAGE = { ...STATUS, accepted: 'Accepted', coming: 'On the way' };
const stageOf = (w) => (w.status !== 'assigned' ? w.status : w.coming_at ? 'coming' : w.accepted_at ? 'accepted' : 'assigned');
/** In how many minutes they can say they will be there. */
export const COMING = [10, 15, 20, 30, 45, 60];
const nowSec = () => Math.floor(Date.now() / 1000);
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'Maintenance';
/** Whether it is the cleaner's kind of work: "Cleaning", "Pre-clean", "Final clean". */
export const isCleaning = (category) => /clean/i.test(String(category || ''));
/** Where it is, to begin a line with ("Unit 101", "Laundry room") and inside one ("unit 101", "the laundry room"). */
export const placeOf = (w) => (w.unit_no ? `Unit ${w.unit_no}` : w.area || 'The property');
const inPlace = (w) => (w.unit_no ? `unit ${w.unit_no}` : `the ${String(w.area || 'property').replace(/^the\s+/i, '').replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`);
const what = (w) => (w.category || 'repair').toLowerCase();
export const PRIORITIES = ['low', 'normal', 'urgent'];
export const LIVE = ['open', 'assigned', 'in_progress']; // not done yet
const STEPS = ['open', 'assigned', 'in_progress', 'done']; // forward only; closed and cancelled have rules of their own
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max) || null;
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;

/** WO-2026-0014. The number alone identifies it: the year is the year it was reported. */
export const workOrderRef = (w) => `WO-${w.reported_on.slice(0, 4)}-${String(w.id).padStart(4, '0')}`;

const SELECT = `SELECT w.id, w.unit_id, w.area, w.turn_id, w.turn_step, w.booking_id, w.tenant_id, w.tenant, w.category, w.priority, w.detail, w.reported_by, w.status, w.assigned_to,
    w.assigned_user_id, w.accepted_at::float8 AS accepted_at, w.coming_at::float8 AS coming_at, w.coming_minutes, w.rings, w.resolution, w.cancel_reason, w.from_portal, w.created_by, w.created_at, ${day('w.reported_on')} AS reported_on, ${day('w.scheduled_on')} AS scheduled_on, ${day('w.done_on')} AS done_on,
    (SELECT count(*)::int FROM lease_work_order_materials m WHERE m.work_order_id = w.id AND m.status = 'asked') AS materials_asked,
    (SELECT count(*)::int FROM lease_work_order_files f WHERE f.work_order_id = w.id AND f.moment = 'before') AS before_photos,
    (SELECT count(*)::int FROM lease_work_order_files f WHERE f.work_order_id = w.id AND f.moment = 'after') AS after_photos,
    u.unit_no, bl.id AS building_id, bl.name AS building, r.name AS raised_by, c.job AS assigned_job, ${day('b.start_date')} AS lease_start
  FROM lease_work_orders w
  LEFT JOIN prop_units u ON u.id = w.unit_id
  JOIN prop_buildings bl ON bl.id = coalesce(u.building_id, w.building_id)
  LEFT JOIN users r ON r.id = w.created_by
  LEFT JOIN users c ON c.id = w.assigned_user_id
  LEFT JOIN lease_bookings b ON b.id = w.booking_id`;
const shape = ({ lease_start, ...w }, today) => ({ ...w, place: placeOf(w), cleaning: isCleaning(w.category), ref: workOrderRef(w), lease_ref: w.booking_id ? bookingRef({ id: w.booking_id, start_date: lease_start }) : null,
  stage: stageOf(w), overdue: LIVE.includes(w.status) && !!w.scheduled_on && w.scheduled_on < today });
/** A maintenance or a cleaner's account: they see the work orders given to them, and what they reported themselves, and no other. */
const notTheirs = (w, limit = myLimit()) => !!limit?.crew && w.assigned_user_id !== limit.user_id && w.created_by !== limit.user_id;

const log = (id, kind, detail, by) => db.prepare('INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id) VALUES (?, ?, ?, ?)').run(id, kind, detail || null, by ?? null);

/** The confirmed lease a unit had on a day, with its tenant; null when it was empty. */
export async function leaseOn(unitId, on) {
  return (await db.prepare(`SELECT b.id AS booking_id, b.tenant_id, t.full_name AS tenant, ${day('b.start_date')} AS start_date
    FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id
    WHERE b.unit_id = ? AND b.status = 'confirmed' AND ?::date BETWEEN b.start_date AND b.end_date
    ORDER BY b.start_date DESC LIMIT 1`).get(Number(unitId) || 0, on)) || null;
}
const linkOf = (lease) => ({ booking_id: lease?.booking_id ?? null, tenant_id: lease?.tenant_id ?? null, tenant: lease?.tenant ?? null });

export async function getWorkOrder(id, today = todayHere()) {
  const w = await db.prepare(`${SELECT} WHERE w.id = ?`).get(Number(id) || 0);
  if (!w || !sees(myLimit(), w.building_id) || notTheirs(w)) throw bad('That work order was not found.', 404);
  const files = await db.prepare('SELECT id, file_name, file_mime, moment, uploaded_by FROM lease_work_order_files WHERE work_order_id = ? ORDER BY id').all(w.id);
  const events = await db.prepare(`SELECT e.id, e.kind, e.detail, e.created_at, p.name AS who
    FROM lease_work_order_events e LEFT JOIN users p ON p.id = e.user_id WHERE e.work_order_id = ? ORDER BY e.id`).all(w.id);
  const materials = await db.prepare(`${MATERIALS} WHERE m.work_order_id = ? ORDER BY m.id`).all(w.id);
  return { ...shape(w, today), files, events, materials };
}

/** What a person types on a work order, checked. `partial`: only what was sent. */
function fields(body = {}, today, { partial = false } = {}) {
  const out = {};
  if ('category' in body) out.category = text(body.category, 60);
  if ('reported_by' in body) out.reported_by = text(body.reported_by, 120);
  if ('assigned_to' in body) out.assigned_to = text(body.assigned_to, 120);
  if (!partial || 'priority' in body) {
    out.priority = body.priority == null || body.priority === '' ? 'normal' : body.priority;
    if (!PRIORITIES.includes(out.priority)) throw bad('The priority is low, normal or urgent.');
  }
  if (!partial || 'detail' in body) {
    out.detail = text(body.detail, 2000);
    if (!out.detail) throw bad('Say what is wrong.');
  }
  if (!partial || 'reported_on' in body) {
    const v = String(body.reported_on ?? '').trim() || (partial ? '' : today);
    if (!isDate(v)) throw bad('The date is not a date.');
    if (v > today) throw bad('The reported date cannot be in the future.');
    out.reported_on = v;
  }
  if ('scheduled_on' in body) {
    const v = String(body.scheduled_on ?? '').trim();
    if (v && !isDate(v)) throw bad('The scheduled date is not a date.');
    out.scheduled_on = v || null;
  }
  return out;
}

/**
 * A new urgent work order buzzes the building's staff and the master at once, whatever the
 * hour: it is urgent. Not the person who raised it, who knows. The master's "work orders"
 * alert rule switches it off (loaded when needed: leasingAlerts.js reads this file too).
 */
async function tellUrgent(w, by, push) {
  const { getSettings } = await import('./leasingAlerts.js');
  if (!(await getSettings()).workorder.on) return;
  await tellManagers(w, `Urgent: ${w.category || 'work order'} · ${placeOf(w)}, ${w.building}`, `${w.ref}: ${(await withMeaning(w.detail)).slice(0, 220)}`, by, push);
}

/**
 * A push to the people who look after the building's work orders: its staff and the masters who hold Work orders.
 * Not its maintenance people or cleaners (holders leaves them out), not somebody of another property, not who did it.
 * `at`: the screen it opens, and who may have that one, when it is about something else than the work order itself.
 */
export async function tellManagers(w, title, body, by, push, at = {}) {
  const people = await db.prepare(`SELECT user_id AS id FROM prop_building_staff WHERE building_id = ?
    UNION SELECT user_id FROM building_limits WHERE ?::int = ANY(building_ids)
    UNION SELECT id FROM users WHERE role = 'master'`).all(w.building_id, w.building_id);
  const may = await holders(at.module || 'workorders'); // it opens Work orders, so it goes only to people who have it
  const limits = await allLimits(); // and never to somebody who works with other properties
  const to = people.map((p) => p.id).filter((id) => id !== by && may.has(id) && sees(limits.get(id), w.building_id));
  if (!to.length) return;
  const send = push || (await import('./push.js')).sendPush;
  await send(to, { title, body, url: at.url || '/?leasing=workorders', tag: at.tag || `work-order-${w.id}` });
}
/** The language a person keeps the app in, to say to them what others wrote. */
const theirLang = async (id) => (await db.prepare('SELECT lang FROM users WHERE id = ?').get(id))?.lang || 'en';
const quietly = (p) => p.catch((e) => console.error('[work-orders] push:', e.message)); // the work order is what matters, not the buzz after it

/** The maintenance person or the cleaner a work order was just given to, told on their phone. A cleaning made at night is told in the morning (ringCrew). */
async function tellCrew(w, push, again = false, title = null) {
  if (!w.assigned_user_id) return;
  if (!again && w.cleaning && nightAt(nowSec())) { await db.prepare('UPDATE lease_work_orders SET rung_at = ?, rings = 0 WHERE id = ?').run(nowSec(), w.id); return; }
  if (!again) await db.prepare('UPDATE lease_work_orders SET rung_at = ?, rings = 1 WHERE id = ?').run(nowSec(), w.id); // and it keeps ringing: ringCrew
  const send = push || (await import('./push.js')).sendPush;
  const waits = again && w.rings > 0; // rung before, and not taken
  await send([w.assigned_user_id], { title: `${waits ? 'Waiting for you · ' : ''}${title || (w.priority === 'urgent' ? 'Urgent job' : 'New job')}: ${w.category || 'repair'} · ${placeOf(w)}`,
    body: `${waits ? 'Not accepted yet. ' : ''}${w.building} · ${w.ref}: ${(await withMeaning(w.detail, await theirLang(w.assigned_user_id))).slice(0, 220)}`, url: '/?leasing=workorders', tag: `work-order-${w.id}`, loud: true });
}

/** A notice about one of their jobs to one person, on their phone. */
async function tellPerson(userId, title, body, w, push, loud = false) {
  const send = push || (await import('./push.js')).sendPush;
  await send([userId], { title, body: String(body).slice(0, 200), url: '/?leasing=workorders', tag: `work-order-${w.id}`, ...(loud ? { loud: true } : {}) });
}

// A job given to a maintenance person rings their phone again and again until they accept it (or give it back):
// every 5 minutes, an urgent one every 2. A normal one does not ring at night, from 9 PM to 7 AM Central; an urgent one does,
// unless it is a cleaning: those wait for the morning, all of them.
// After 12 rings the office is told once, to call them or give it to somebody else.
export const RING_EVERY = { normal: 5 * 60, urgent: 2 * 60 };
export const RINGS = 12;
const nightAt = (at) => { const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(at * 1000)); return h < 7 || h >= 21; };
export async function ringCrew(at = nowSec(), push) {
  const due = await db.prepare(`SELECT id FROM lease_work_orders WHERE assigned_user_id IS NOT NULL AND accepted_at IS NULL
      AND status IN ('open', 'assigned') AND rung_at IS NOT NULL AND rings <= ?::int
      AND rung_at <= ?::bigint - CASE WHEN priority = 'urgent' THEN ?::int ELSE ?::int END ${nightAt(at) ? "AND priority = 'urgent' AND coalesce(category, '') !~* 'clean'" : ''} ORDER BY id`)
    .all(RINGS, at, RING_EVERY.urgent, RING_EVERY.normal);
  let rang = 0;
  for (const { id } of due) {
    const w = await getWorkOrder(id).catch(() => null);
    if (!w) continue;
    // Written down first, then sent: a process that dies in between costs one ring, not a ring every minute.
    await db.prepare('UPDATE lease_work_orders SET rung_at = ?, rings = rings + 1 WHERE id = ?').run(at, id);
    if (w.rings < RINGS) await quietly(tellCrew(w, push, true));
    else await quietly(tellManagers(w, `Not accepted · ${w.ref}`, `${w.assigned_to} has not accepted the ${what(w)} job in ${inPlace(w)}, ${w.building}, yet. Call them or give it to somebody else.`, null, push));
    rang++;
  }
  return rang;
}
let ringer = null;
export function startCrewRinger() {
  if (ringer) return;
  ringer = setInterval(() => ringCrew().catch((e) => console.error('[work-orders] ring:', e.message)), 60_000);
  ringer.unref();
}
export const stopCrewRinger = () => { clearInterval(ringer); ringer = null; };

/** The maintenance people and the cleaners of a building, with how many jobs each has open: who a work order on it can be given to. */
export async function crewOf(buildingId) {
  return db.prepare(`SELECT u.id, u.name, u.job, (SELECT count(*)::int FROM lease_work_orders w WHERE w.assigned_user_id = u.id AND w.status IN ('open', 'assigned', 'in_progress')) AS open_jobs
    FROM users u LEFT JOIN building_limits l ON l.user_id = u.id
    WHERE u.job = ANY(?::text[]) AND NOT u.disabled AND (l.user_id IS NULL OR ?::int = ANY(l.building_ids)) ORDER BY u.job DESC, lower(u.name), u.id`).all(CREW_JOBS, Number(buildingId) || 0);
}
/** Who a new one goes to by itself: the one with the fewest open jobs, of those who do that work. */
const freest = (crew, job) => crew.filter((c) => c.job === job).sort((a, b) => a.open_jobs - b.open_jobs || a.id - b.id)[0] || null;
const sameName = (a, b) => { const [x, y] = [a, b].map((v) => String(v || '').trim().toLowerCase()); return !!x && !!y && (x === y || x === y.split(/\s+/)[0] || y === x.split(/\s+/)[0]); };
async function crewMember(id, buildingId) {
  const m = (await crewOf(buildingId)).find((c) => c.id === Number(id));
  if (!m) throw bad('That person does not work at this property.');
  return m;
}

/** For the form: who can be picked, for a unit's building or a building. */
export async function crewFor({ unit_id, building_id } = {}) {
  let b = Number(building_id) || null;
  if (Number(unit_id)) {
    await mustBeMine('unit', Number(unit_id), 'Choose the unit.');
    b = (await db.prepare('SELECT building_id FROM prop_units WHERE id = ?').get(Number(unit_id)))?.building_id ?? null;
  }
  if (!b || !sees(myLimit(), b)) return [];
  return crewOf(b);
}

/** Where a new one is: a unit, or a place of a property that is no unit (its office, the laundry room), in one of its buildings. */
async function whereOf(body) {
  const area = Number(body.unit_id) ? null : text(body.area, 60);
  if (!area) {
    const unit = await db.prepare('SELECT id, building_id FROM prop_units WHERE id = ?').get(Number(body.unit_id) || 0);
    if (!unit) throw bad('Choose the unit.');
    await mustBeMine('unit', unit.id, 'Choose the unit.');
    return { unit_id: unit.id, building_id: unit.building_id, area: null };
  }
  const b = await db.prepare('SELECT id FROM prop_buildings WHERE id = ?').get(Number(body.building_id) || 0);
  if (!b || !sees(myLimit(), b.id)) throw bad('Choose the property.');
  return { unit_id: null, building_id: b.id, area };
}

/**
 * Raise a work order on a unit, or on a place of the property. Its lease and tenant are whoever had the unit on the
 * reported day. `turn`: { id, step }, when it is part of making a moved-out unit ready (server/makeReady.js); a repair
 * found in one while that goes on is part of it by itself. The unit is empty then, whatever its last lease says.
 */
export async function createWorkOrder(body = {}, by, today = todayHere(), { push, turn = null } = {}) {
  const at = await whereOf(body);
  const f = fields(body, today);
  const cleaning = isCleaning(f.category);
  if (!turn && at.unit_id && !cleaning) {
    const t = await db.prepare('SELECT id FROM unit_turns WHERE unit_id = ? AND ready_at IS NULL').get(at.unit_id);
    if (t) turn = { id: t.id, step: 'repair' };
  }
  const lease = at.unit_id && !turn ? await leaseOn(at.unit_id, f.reported_on) : null;
  // Who does it: the maintenance person raising it (what they found on a visit is theirs, and taken), or the cleaner a
  // cleaning; the one picked; a name typed in; or, when nobody is said, the property's person with the fewest open jobs:
  // its cleaner for a cleaning (its maintenance when it has none), its maintenance for the rest. So what a cleaner finds
  // broken goes to maintenance. `auto_assign: 'cleaner'`: a cleaner or nobody; a name typed in that is a cleaner's is that account.
  const mine = myLimit()?.crew ? myLimit() : null;
  const self = mine && (mine.job === 'cleaner') === cleaning ? mine.user_id : null;
  if (mine) delete f.assigned_to;
  const picked = !mine && Number(body.assigned_user_id) ? await crewMember(body.assigned_user_id, at.building_id) : null;
  let crew = picked;
  if (self) crew = await db.prepare('SELECT id, name FROM users WHERE id = ?').get(self);
  else if (!picked && body.auto_assign !== false) {
    const here = await crewOf(at.building_id);
    if (f.assigned_to) crew = body.auto_assign === 'cleaner' ? here.find((c) => c.job === 'cleaner' && sameName(c.name, f.assigned_to)) || null : null;
    else crew = cleaning ? freest(here, 'cleaner') || (body.auto_assign === 'cleaner' ? null : freest(here, 'maintenance')) : freest(here, 'maintenance');
  }
  if (crew) f.assigned_to = crew.name;
  const row = { ...f, ...linkOf(lease), unit_id: at.unit_id, area: at.area, building_id: at.unit_id ? null : at.building_id, turn_id: turn?.id ?? null, turn_step: turn?.step ?? null, status: f.assigned_to ? 'assigned' : 'open', created_by: by ?? null,
    assigned_user_id: crew?.id ?? null, accepted_at: self ? nowSec() : null };
  const id = await tx(async () => {
    const cols = Object.keys(row);
    const made = await db.prepare(`INSERT INTO lease_work_orders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
    await log(made.id, 'created', lease ? `Raised for ${lease.tenant}` : at.area ? `Raised for ${at.area}` : 'Raised for the vacant unit', by);
    if (row.assigned_to) await log(made.id, 'assigned', `Assigned to ${row.assigned_to}${crew && !self && !picked ? `, the property’s ${crew.job === 'cleaner' ? 'cleaner' : 'maintenance'}` : ''}`, by);
    return made.id;
  });
  const made = await getWorkOrder(id, today);
  // Raised all the same if a buzz fails: the work order is what matters.
  if (made.priority === 'urgent') await quietly(tellUrgent(made, by, push));
  else if (mine && !self) await quietly(tellManagers(made, `Reported · ${placeOf(made)}`, `${firstName((await db.prepare('SELECT name FROM users WHERE id = ?').get(by))?.name)} found this in ${inPlace(made)}, ${made.building}: ${await withMeaning(made.detail)}`.slice(0, 260), by, push));
  if (made.assigned_user_id && made.assigned_user_id !== by) await quietly(tellCrew(made, push));
  return made;
}

/** The list, newest first. `status: 'active'` is everything not closed or cancelled. */
export async function listWorkOrders({ status, building_id, unit_id, booking_id, tenant_id, priority, overdue, from_tenant, q, from, to } = {}, today = todayHere()) {
  const where = [];
  const args = [];
  const add = (sql, ...v) => { where.push(sql); args.push(...v); };
  if (status === 'active') add("w.status NOT IN ('closed', 'cancelled')");
  else if (status === 'todo') add("w.status IN ('open', 'assigned', 'in_progress')"); // a maintenance person's: done is done
  else if (STATUS[status]) add('w.status = ?', status);
  const mine = onlyMine('bl.id');
  if (mine) add(mine.sql, ...mine.args);
  if (myLimit()?.crew) add('w.assigned_user_id = ?', myLimit().user_id); // a maintenance person's own jobs
  if (Number(building_id)) add('bl.id = ?', Number(building_id));
  if (Number(unit_id)) add('w.unit_id = ?', Number(unit_id));
  if (Number(booking_id)) add('w.booking_id = ?', Number(booking_id));
  if (Number(tenant_id)) add('w.tenant_id = ?', Number(tenant_id));
  if (PRIORITIES.includes(priority)) add('w.priority = ?', priority);
  if (from_tenant === true || from_tenant === 'true' || from_tenant === '1') add('w.from_portal'); // sent by the tenant from their portal
  if (isDate(from || '')) add('w.reported_on >= ?::date', from);
  if (isDate(to || '')) add('w.reported_on <= ?::date', to);
  if (overdue === true || overdue === 'true' || overdue === '1') add("w.status IN ('open', 'assigned', 'in_progress') AND w.scheduled_on < ?::date", today);
  const words = String(q ?? '').trim().toLowerCase();
  if (words) {
    add(`lower(concat_ws(' ', 'WO-' || to_char(w.reported_on, 'YYYY') || '-' || lpad(w.id::text, greatest(4, length(w.id::text)), '0'), u.unit_no, w.area, bl.name, w.tenant, w.category, w.detail, w.assigned_to)) LIKE ?`, `%${words}%`);
  }
  const rows = await db.prepare(`${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY w.reported_on DESC, w.id DESC`).all(...args);
  return rows.map((w) => shape(w, today));
}

/** A finished one goes back to work: in progress when somebody is on it, open when nobody is. */
/** A closed or cancelled work order is changed only after it is reopened. */
function mustBeOpen(w) {
  if (['closed', 'cancelled'].includes(w.status)) throw bad(`${w.ref} is ${STATUS[w.status].toLowerCase()}. Reopen it to change it.`, 409);
}

/** An Airbnb unit's cleaning goes with its work order, and so does a unit being made ready (loaded when needed: both read this file too). */
async function followed(id, status, by, push) {
  await (await import('./airbnb.js')).followWorkOrder(id, status, by);
  await (await import('./makeReady.js')).followTurn(id, status, by, { push });
}

async function reopen(now, note, by, today) {
  if (LIVE.includes(now.status)) throw bad(`${now.ref} is not finished.`, 409);
  const status = now.assigned_to ? 'in_progress' : 'open';
  const why = text(note, 500);
  await tx(async () => {
    await db.prepare('UPDATE lease_work_orders SET status = ?, resolution = NULL, done_on = NULL, cancel_reason = NULL WHERE id = ?').run(status, now.id);
    await log(now.id, 'reopened', `${STATUS[now.status]} → ${STATUS[status]}${why ? `: ${why}` : ''}`, by);
  });
  await followed(now.id, status, by);
  return getWorkOrder(now.id, today);
}

/**
 * Change a work order: its words, who is on it, when they come, or its status. Each kind of
 * change is one line of its history. `reopen: true` takes a finished one back to work.
 */
/** What a maintenance person may change on a job of theirs: start it, finish it, and the day they come. */
const CREW_MAY = ['status', 'resolution', 'done_on', 'scheduled_on'];

export async function updateWorkOrder(id, body = {}, by, today = todayHere(), { push } = {}) {
  const now = await getWorkOrder(id, today);
  const isCrew = !!myLimit()?.crew;
  if (isCrew && (body.reopen || Object.keys(body).some((k) => !CREW_MAY.includes(k)) || ['open', 'assigned', 'closed', 'cancelled'].includes(body.status))) {
    throw bad('Ask the office to change that.', 403);
  }
  if (isCrew && now.assigned_user_id !== myLimit().user_id) throw bad(`${now.ref} is not given to you.`, 403); // what they reported and somebody else does
  if (body.reopen) return reopen(now, body.note, by, today);
  mustBeOpen(now);
  const f = fields(body, today, { partial: true });
  const changed = (k) => k in f && f[k] !== now[k];
  const set = {};
  const events = [];

  const words = [['category', 'type'], ['priority', 'priority'], ['detail', 'description'], ['reported_by', 'reported by'], ['reported_on', 'reported date']].filter(([k]) => changed(k));
  for (const [k] of words) set[k] = f[k];
  if (words.length) events.push(['edited', `Changed: ${words.map(([k, name]) => (k === 'detail' ? name : `${name} to ${f[k] ?? 'none'}`)).join(', ')}`]);
  // Reported on another day: the lease and tenant are those of that day.
  if (changed('reported_on')) Object.assign(set, linkOf(await leaseOn(now.unit_id, f.reported_on)));

  let status = now.status;
  // Given to a maintenance person, or to a name typed in (nobody's account). Either way it starts again for them: not taken, not on the way.
  let given; // the maintenance account it now goes to (null: none), when that changes
  if ('assigned_user_id' in body && (Number(body.assigned_user_id) || null) !== (now.assigned_user_id ?? null)) {
    given = Number(body.assigned_user_id) ? await crewMember(body.assigned_user_id, now.building_id) : null;
    f.assigned_to = given ? given.name : ('assigned_to' in f ? f.assigned_to : null);
  } else if (changed('assigned_to')) given = null;
  if (given !== undefined) {
    set.assigned_to = f.assigned_to ?? null;
    Object.assign(set, { assigned_user_id: given?.id ?? null, accepted_at: null, coming_at: null, coming_minutes: null });
    events.push(['assigned', set.assigned_to ? `Assigned to ${set.assigned_to}` : 'Assignee removed']);
    if (set.assigned_to && status === 'open') status = 'assigned';
    if (!set.assigned_to && status === 'assigned') status = 'open';
  }
  if (changed('scheduled_on')) {
    set.scheduled_on = f.scheduled_on;
    events.push(['scheduled', f.scheduled_on ? `Scheduled for ${f.scheduled_on}` : 'Schedule cleared']);
  }

  const to = body.status;
  if (to != null && to !== status) {
    if (!STATUS[to]) throw bad('That is not a status.');
    const from = status;
    let note = '';
    if (to === 'cancelled') {
      if (!LIVE.includes(from)) throw bad('A work order that is done cannot be cancelled.', 409);
      set.cancel_reason = text(body.cancel_reason, 500);
      if (!set.cancel_reason) throw bad('Say why it is cancelled.');
      note = set.cancel_reason;
    } else if (to === 'closed') {
      if (from !== 'done') throw bad('Only a work order that is done can be closed.', 409);
    } else {
      if (STEPS.indexOf(to) < STEPS.indexOf(from)) throw bad(`${now.ref} is already ${STATUS[from].toLowerCase()}.`, 409);
      if (to === 'assigned' && !('assigned_to' in set ? set.assigned_to : now.assigned_to)) throw bad('Say who it is assigned to.');
      // A cleaner's own work shows how it was and how they left it. The office can move it on without photos.
      const shows = now.cleaning && myLimit()?.job === 'cleaner';
      if (shows && ['in_progress', 'done'].includes(to) && !now.before_photos) throw bad('Take the before photos first, then start.');
      if (shows && to === 'done' && !now.after_photos) throw bad('Take the after photos first, then mark it clean.');
      if (to === 'done') {
        set.resolution = text(body.resolution, 2000) || (shows ? 'Cleaned' : null);
        if (!set.resolution) throw bad('Say what was done.');
        const on = String(body.done_on ?? '').trim() || today;
        if (!isDate(on)) throw bad('The date is not a date.');
        if (on > today) throw bad('The finished date cannot be in the future.');
        set.done_on = on;
        note = set.resolution;
      }
    }
    events.push(['status', `${STATUS[from]} → ${STATUS[to]}${note ? `: ${note}` : ''}`]);
    status = to;
  }
  if (status !== now.status) set.status = status;
  // Starting the work is taking it, for the one it is given to who did not say so first.
  if (status === 'in_progress' && !now.accepted_at && now.assigned_user_id && now.assigned_user_id === by && !('assigned_user_id' in set)) set.accepted_at = nowSec();

  const cols = Object.keys(set);
  if (!cols.length) return now;
  await tx(async () => {
    await db.prepare(`UPDATE lease_work_orders SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => set[c]), now.id);
    for (const [kind, detail] of events) await log(now.id, kind, detail, by);
  });
  if (set.status) await followed(now.id, set.status, by, push);
  const after = await getWorkOrder(now.id, today);
  if (set.assigned_user_id && set.assigned_user_id !== by) await quietly(tellCrew(after, push));
  if (isCrew && set.status === 'done') {
    await quietly(tellManagers(after, `Done · ${after.ref}`, `${after.assigned_to} finished the ${what(after)} in ${inPlace(after)}, ${after.building}: ${await withMeaning(after.resolution)}`.slice(0, 260), by, push));
  }
  return after;
}

// ---------- what the property manager does about it (server/crew.js) ----------

const officeOnly = () => { if (myLimit()?.crew) throw bad('Ask the office to change that.', 403); };

/** Give a job that is not finished to somebody else: another of the property's people, or a name typed in. It starts again for them. */
export async function giveWorkOrder(id, body = {}, by, today = todayHere(), { push } = {}) {
  officeOnly();
  const now = await getWorkOrder(id, today);
  if (!LIVE.includes(now.status)) throw bad(`${now.ref} is ${STATUS[now.status].toLowerCase()}.`, 409);
  const to = Number(body.assigned_user_id) || null;
  const name = text(body.assigned_to, 120);
  if (!to && !name) throw bad('Choose who does it.');
  if (to && to === now.assigned_user_id) return now;
  if (to) await crewMember(to, now.building_id);
  const was = now.assigned_user_id;
  if (now.status === 'in_progress') await db.prepare("UPDATE lease_work_orders SET status = 'assigned' WHERE id = ?").run(now.id); // begun by one, to be taken by the next
  const after = await updateWorkOrder(now.id, to ? { assigned_user_id: to } : { assigned_user_id: '', assigned_to: name }, by, today, { push });
  if (was && was !== by) await quietly(tellPerson(was, `Not yours any more · ${placeOf(now)}`, `${now.ref}, ${what(now)}, was given to ${after.assigned_to}.`, now, push));
  return after;
}

/** Who did a finished job, put right afterwards (server/airbnb.js setCleaner). Nobody is told: there is nothing left to do. */
export async function setWorker(id, name, by) {
  const now = await getWorkOrder(id);
  if (!['done', 'closed'].includes(now.status) || now.assigned_to === name) return;
  const account = (await crewOf(now.building_id)).find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  await db.prepare('UPDATE lease_work_orders SET assigned_to = ?, assigned_user_id = ? WHERE id = ?').run(name, account?.id ?? null, now.id);
  await log(now.id, 'edited', `Done by ${name}${now.assigned_to ? `, not ${now.assigned_to}` : ''}`, by);
}

/** Finished, but not right: it goes back to whoever did it, with what is to be done again, and their phone rings as for a new one. */
export async function sendBack(id, note, by, today = todayHere(), { push } = {}) {
  officeOnly();
  const now = await getWorkOrder(id, today);
  if (LIVE.includes(now.status)) throw bad(`${now.ref} is not finished.`, 409);
  if (now.status === 'cancelled') throw bad(`${now.ref} is cancelled. Make a new one.`, 409);
  const why = text(note, 500);
  if (!why) throw bad('Write what has to be done again.');
  const status = now.assigned_to ? 'assigned' : 'open';
  await tx(async () => {
    await db.prepare('UPDATE lease_work_orders SET status = ?, resolution = NULL, done_on = NULL, accepted_at = NULL, coming_at = NULL, coming_minutes = NULL WHERE id = ?').run(status, now.id);
    await log(now.id, 'sent_back', why, by);
  });
  await followed(now.id, status, by, push);
  const after = await getWorkOrder(now.id, today);
  if (after.assigned_user_id) await quietly(tellCrew({ ...after, detail: why }, push, false, 'Do it again'));
  return after;
}

/** Their phone, once more, now. One not accepted yet starts ringing from the beginning; one they have is a reminder. */
export async function remindCrew(id, by, { push } = {}) {
  officeOnly();
  const w = await getWorkOrder(id);
  if (!w.assigned_user_id) throw bad(`Nobody with an account has ${w.ref}.`, 409);
  if (!LIVE.includes(w.status)) throw bad(`${w.ref} is ${STATUS[w.status].toLowerCase()}.`, 409);
  if (w.status === 'assigned' && !w.accepted_at) {
    await db.prepare('UPDATE lease_work_orders SET rung_at = ?, rings = 1 WHERE id = ?').run(nowSec(), w.id);
    await quietly(tellCrew(w, push, true));
  } else await quietly(tellPerson(w.assigned_user_id, `Still to do · ${placeOf(w)}`, `${w.category || 'Repair'}, ${w.building} · ${w.ref}${w.scheduled_on ? `, for ${usDate(w.scheduled_on)}` : ''}.`, w, push, true));
  await log(w.id, 'reminded', `Reminded ${w.assigned_to}`, by);
  // whether a phone could ring at all: with notifications off it waits for them inside the app only
  return { ...(await getWorkOrder(w.id)), rang: await canRing(w.assigned_user_id) };
}

// ---------- the maintenance person's own steps ----------

/** A job given to this person and still to be done: only they say they took it, gave it back, or are on the way. */
async function mineToDo(id, by, today) {
  const w = await getWorkOrder(id, today);
  if (!w.assigned_user_id || w.assigned_user_id !== by) throw bad(`${w.ref} is not given to you.`, 403);
  if (!LIVE.includes(w.status)) throw bad(`${w.ref} is ${STATUS[w.status].toLowerCase()}.`, 409);
  return w;
}

/** They take it. The office is told here; the tenant by the route (server/smsAuto.js), which sees the before and after. */
export async function acceptWorkOrder(id, by, today = todayHere(), { push } = {}) {
  const w = await mineToDo(id, by, today);
  if (w.accepted_at) return w;
  await tx(async () => {
    await db.prepare('UPDATE lease_work_orders SET accepted_at = ? WHERE id = ?').run(nowSec(), w.id);
    await log(w.id, 'accepted', `Accepted by ${w.assigned_to}`, by);
  });
  const after = await getWorkOrder(w.id, today);
  await quietly(tellManagers(after, `Accepted · ${after.ref}`, `${after.assigned_to} took the ${what(after)} in ${inPlace(after)}, ${after.building}.`, by, push));
  return after;
}

/** They cannot take it: it goes back to nobody, and the office is told to give it to somebody else. Not once it is started. */
export async function declineWorkOrder(id, by, why, today = todayHere(), { push } = {}) {
  const w = await mineToDo(id, by, today);
  if (w.status === 'in_progress') throw bad(`${w.ref} is started. Mark it done, or ask the office to give it to somebody else.`, 409);
  const reason = text(why, 500);
  await tx(async () => {
    await db.prepare("UPDATE lease_work_orders SET assigned_user_id = NULL, assigned_to = NULL, accepted_at = NULL, coming_at = NULL, coming_minutes = NULL, status = 'open' WHERE id = ?").run(w.id);
    await log(w.id, 'declined', `${w.assigned_to} cannot take it${reason ? `: ${reason}` : ''}`, by);
  });
  await quietly(tellManagers(w, `Needs somebody · ${w.ref}`, `${w.assigned_to} cannot take the ${what(w)} in ${inPlace(w)}, ${w.building}${reason ? `: ${await withMeaning(reason)}` : ''}. Give it to somebody else.`.slice(0, 260), by, push));
  return { ok: true, ref: w.ref };
}

/** A job that is not to be done after all: taken back, and whoever had it is told so on their phone. Gives what it was, or null when it was over. */
export async function callOff(id, reason, words, by, today = todayHere(), { push } = {}) {
  const w = await getWorkOrder(id, today).catch(() => null);
  if (!w || !LIVE.includes(w.status)) return null;
  await updateWorkOrder(w.id, { status: 'cancelled', cancel_reason: reason }, by, today, { push });
  if (w.assigned_user_id && w.assigned_user_id !== by) await quietly(tellPerson(w.assigned_user_id, `Do not go · ${placeOf(w)}`, `${words} ${w.ref} is cancelled. You get a new job when it is time.`, w, push, true));
  return w;
}

/** The cleaner is at the door of an Airbnb unit, and the guest is still there: it is not theirs any more, and comes again once they are out. */
export async function guestStillThere(id, by, today = todayHere(), { push } = {}) {
  const w = await mineToDo(id, by, today);
  const { stillInsideOf } = await import('./airbnb.js');
  await tx(async () => {
    await stillInsideOf(w.id);
    await db.prepare("UPDATE lease_work_orders SET status = 'cancelled', cancel_reason = 'The guest is still in it.' WHERE id = ?").run(w.id);
    await log(w.id, 'status', `${STATUS[w.status]} → ${STATUS.cancelled}: The guest is still in it.`, by);
  });
  await quietly(tellManagers(w, `The guest is still there · ${placeOf(w)}`, `${firstName(w.assigned_to)} came to clean and they are still in it. Tap “Staying longer” or, once they are out, “They left”.`, by, push, { module: 'airbnb', url: '/?leasing=airbnb', tag: `guest-${w.unit_id}` }));
  return { ok: true, ref: w.ref };
}

/** On the way, there in about so many minutes: the tenant is told (by the route), and the office here. Saying it is taking it. */
export async function comingToWorkOrder(id, by, minutes, today = todayHere(), { push } = {}) {
  const w = await mineToDo(id, by, today);
  if (w.status === 'in_progress') throw bad(`${w.ref} is already started.`, 409);
  const m = Number(minutes);
  if (!COMING.includes(m)) throw bad('Say in how many minutes you will be there.');
  await tx(async () => {
    await db.prepare('UPDATE lease_work_orders SET coming_at = ?, coming_minutes = ?, accepted_at = coalesce(accepted_at, ?) WHERE id = ?').run(nowSec(), m, nowSec(), w.id);
    if (!w.accepted_at) await log(w.id, 'accepted', `Accepted by ${w.assigned_to}`, by);
    await log(w.id, 'coming', `On the way, about ${m} minutes`, by);
  });
  const after = await getWorkOrder(w.id, today);
  await quietly(tellManagers(after, `On the way · ${after.ref}`, `${firstName(after.assigned_to)} is on the way to ${inPlace(after)}, ${after.building}: about ${m} minutes.`, by, push));
  return after;
}

/** A line somebody adds to the history: "tenant not home, coming back Thursday". Allowed whatever its status. */
export async function addWorkOrderNote(id, note, by, today = todayHere(), { push } = {}) {
  const now = await getWorkOrder(id, today);
  const words = text(note, 1000);
  if (!words) throw bad('Write the note.');
  await log(now.id, 'note', words, by);
  // What the office writes on a job of the cleaner's or maintenance's, while it is going, is meant for them.
  if (!myLimit()?.crew && now.assigned_user_id && now.assigned_user_id !== by && LIVE.includes(now.status)) await quietly(tellPerson(now.assigned_user_id, `Note from the office · ${placeOf(now)}`, `${now.ref}: ${await withMeaning(words, await theirLang(now.assigned_user_id))}`, now, push));
  return getWorkOrder(now.id, today);
}

/**
 * Delete one raised by mistake. Once somebody is on it, it is cancelled instead, so what happened is kept. One that went
 * by itself to a maintenance person who has not taken it yet is nobody's work so far.
 */
export async function removeWorkOrder(id) {
  const now = await getWorkOrder(id);
  const untouched = now.status === 'open' ? !now.assigned_to : now.status === 'assigned' && !!now.assigned_user_id && !now.accepted_at;
  if (!untouched) throw bad(`${now.ref} has been started. Cancel it instead, so its history is kept.`, 409);
  const files = await db.prepare(`SELECT file_path FROM lease_work_order_files WHERE work_order_id = ?
    UNION ALL SELECT file_path FROM lease_work_order_materials WHERE work_order_id = ? AND file_path IS NOT NULL`).all(now.id, now.id);
  await db.prepare('DELETE FROM lease_work_orders WHERE id = ?').run(now.id);
  for (const f of files) rmSync(f.file_path, { force: true });
  if (now.turn_id) await (await import('./makeReady.js')).moveTurn(now.turn_id, null); // what comes after it goes on
  return { ok: true };
}

// ---------- files ----------

const FILE_DIR = `${DATA_DIR}/leasing`;

/** Attach files: as many as are sent, added to the ones it has. `moment`: they are photos from 'before' or 'after' the work. */
export async function addWorkOrderFiles(id, files, by, today = todayHere(), moment = null) {
  const at = ['before', 'after'].includes(moment) ? moment : null;
  const now = await getWorkOrder(id, today);
  mustBeOpen(now);
  if (!files?.length) throw bad('Choose a file to attach.');
  if (at && files.some((f) => !/^image\//.test(f.mimetype || ''))) throw bad('Choose photos.');
  const names = [];
  for (const file of files) {
    const f = saveFile(file, FILE_DIR);
    await db.prepare('INSERT INTO lease_work_order_files (work_order_id, file_path, file_name, file_mime, uploaded_by, moment) VALUES (?, ?, ?, ?, ?, ?)').run(now.id, f.file_path, f.file_name, f.file_mime, by ?? null, at);
    names.push(f.file_name);
  }
  await log(now.id, 'file_added', at ? `${names.length} photo${names.length === 1 ? '' : 's'} ${at} the work` : `Added ${names.join(', ')}`, by);
  return getWorkOrder(now.id, today);
}

export const getWorkOrderFile = async (id) => {
  const f = await db.prepare('SELECT id, work_order_id, file_path, file_name, file_mime FROM lease_work_order_files WHERE id = ?').get(Number(id) || 0);
  if (!f) throw bad('Not found', 404);
  if (myLimit()?.crew) await getWorkOrder(f.work_order_id); // a maintenance person opens only what is on their own jobs
  return f;
};

export async function removeWorkOrderFile(id, by) {
  const f = await getWorkOrderFile(id);
  mustBeOpen(await getWorkOrder(f.work_order_id));
  await db.prepare('DELETE FROM lease_work_order_files WHERE id = ?').run(f.id);
  rmSync(f.file_path, { force: true });
  await log(f.work_order_id, 'file_removed', `Removed ${f.file_name}`, by);
  return { ok: true };
}

// ---------- materials ----------

// What a job needs and the maintenance person does not have: its name, how many, the number on the part, a photo.
// They ask on the job, the property's managers are told, and answer: ordered, ready to pick up, or no, with why. Each
// answer is told to the person doing the job. They take back what they no longer need until it is answered.
export const MATERIAL = { asked: 'Asked for', ordered: 'Ordered', ready: 'Ready to pick up', no: 'Not getting it', cancelled: 'No longer needed' };
const MATERIALS = `SELECT m.id, m.work_order_id, m.name, m.qty, m.model_no, m.note, m.status, m.answer, m.file_path IS NOT NULL AS has_photo,
    m.asked_by, a.name AS asked_by_name, m.created_at::float8 AS created_at, b.name AS answered_by_name, m.answered_at::float8 AS answered_at
  FROM lease_work_order_materials m LEFT JOIN users a ON a.id = m.asked_by LEFT JOIN users b ON b.id = m.answered_by`;
const thing = (m) => `${m.qty} × ${m.name}${m.model_no ? `, no. ${m.model_no}` : ''}`;

export async function askMaterial(id, body = {}, photo, by, { push } = {}) {
  const w = await getWorkOrder(id);
  if (!LIVE.includes(w.status)) throw bad(`${w.ref} is ${STATUS[w.status].toLowerCase()}, so nothing more is needed for it.`, 409);
  const name = text(body.name, 120);
  if (!name) throw bad('Write what you need.');
  const qty = body.qty == null || body.qty === '' ? 1 : Number(body.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw bad('How many is a whole number from 1 to 999.');
  if (photo && !/^image\//.test(photo.mimetype || '')) throw bad('Choose a photo.');
  const f = photo ? saveFile(photo, FILE_DIR) : {};
  const m = { name, qty, model_no: text(body.model_no, 80), note: text(body.note, 500) };
  await db.prepare(`INSERT INTO lease_work_order_materials (work_order_id, name, qty, model_no, note, file_path, file_name, file_mime, asked_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(w.id, m.name, m.qty, m.model_no, m.note, f.file_path ?? null, f.file_name ?? null, f.file_mime ?? null, by ?? null);
  await log(w.id, 'material', `Asked for ${thing(m)}${m.note ? `: ${m.note}` : ''}`, by);
  const who = by ? firstName((await db.prepare('SELECT name FROM users WHERE id = ?').get(by))?.name) : null;
  await quietly(tellManagers(w, `Material needed · ${placeOf(w)}`, `${who || 'Maintenance'} needs ${thing({ ...m, name: await withMeaning(m.name) })} for the ${what(w)} job ${w.ref}, ${w.building}.`, by, push));
  return getWorkOrder(w.id);
}

const materialRow = async (id) => {
  const m = await db.prepare('SELECT * FROM lease_work_order_materials WHERE id = ?').get(Number(id) || 0);
  if (!m) throw bad('Not found', 404);
  return { m, w: await getWorkOrder(m.work_order_id) }; // and only on a job they may see
};
export async function answerMaterial(id, { status, answer } = {}, by, { push } = {}) {
  const { m, w } = await materialRow(id);
  const crew = !!myLimit()?.crew;
  if (crew && status !== 'cancelled') throw bad('Ask the office to change that.', 403);
  if (!['ordered', 'ready', 'no', 'cancelled'].includes(status)) throw bad('Choose ordered, ready to pick up, or not getting it.');
  if (m.status === 'cancelled' || (status === 'cancelled' && m.status !== 'asked')) throw bad(`It is already ${MATERIAL[m.status].toLowerCase()}.`, 409);
  const said = text(answer, 300);
  // Only from what was read: two answers at the same moment are not both taken.
  const done = await db.prepare(`UPDATE lease_work_order_materials SET status = ?, answer = ?, answered_by = ?, answered_at = ? WHERE id = ? AND status = ? RETURNING id`)
    .get(status, said, by ?? null, nowSec(), m.id, m.status);
  if (!done) throw bad('Somebody just answered it. Look again.', 409);
  await log(w.id, 'material', `${MATERIAL[status]}: ${thing(m)}${said ? `. ${said}` : ''}`, by);
  if (crew) await quietly(tellManagers(w, `No longer needed · ${placeOf(w)}`, `${thing(m)} for ${w.ref}.`, by, push));
  else {
    const to = w.assigned_user_id || m.asked_by;
    if (to && to !== by) {
      const send = push || (await import('./push.js')).sendPush;
      await quietly(send([to], { title: `${MATERIAL[status]}: ${m.name}`, body: `${thing(m)} · ${placeOf(w)} · ${w.ref}${said ? `. ${said}` : ''}`, url: '/?leasing=workorders', tag: `material-${m.id}` }));
    }
  }
  return getWorkOrder(w.id);
}
export async function getMaterialPhoto(id) {
  const { m } = await materialRow(id);
  if (!m.file_path) throw bad('Not found', 404);
  return m;
}
/** What the jobs still going are waiting for, the oldest first: the office's shopping list. */
export async function openMaterials() {
  const mine = onlyMine('bl.id');
  const limit = myLimit();
  const rows = await db.prepare(`SELECT m.*, ${day('w.reported_on')} AS reported_on, u.unit_no, w.area, bl.name AS building, w.priority
    FROM (${MATERIALS}) m JOIN lease_work_orders w ON w.id = m.work_order_id LEFT JOIN prop_units u ON u.id = w.unit_id JOIN prop_buildings bl ON bl.id = coalesce(u.building_id, w.building_id)
    WHERE m.status IN ('asked', 'ordered') AND w.status IN ('open', 'assigned', 'in_progress')${mine ? ` AND ${mine.sql}` : ''}${limit?.crew ? ' AND w.assigned_user_id = ?' : ''}
    ORDER BY m.status, m.id`).all(...(mine?.args || []), ...(limit?.crew ? [limit.user_id] : []));
  return rows.map(({ reported_on, ...m }) => ({ ...m, ref: workOrderRef({ id: m.work_order_id, reported_on }) }));
}

// ---------- what the form asks ----------

/** Every unit, for the form's picker. */
export const workOrderUnits = async () => {
  const mine = onlyMine('bl.id');
  return db.prepare(`SELECT u.id, u.unit_no, bl.id AS building_id, bl.name AS building
    FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY lower(bl.name), u.unit_no`).all(...(mine?.args || []));
};

export const AREAS = ['Office', 'Laundry room'];
/** The places of each property that are no unit, for the same picker: the usual two, and any named on a work order before. */
export async function workOrderAreas() {
  const mine = onlyMine('b.id');
  const homes = await db.prepare(`SELECT DISTINCT ON (coalesce(b.place_id, -b.id)) b.id AS building_id, coalesce(p.name, b.name) AS name, b.place_id FROM prop_buildings b LEFT JOIN prop_places p ON p.id = b.place_id
    ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY coalesce(b.place_id, -b.id), b.id`).all(...(mine?.args || []));
  const used = await db.prepare('SELECT DISTINCT w.area, w.building_id, b.place_id FROM lease_work_orders w JOIN prop_buildings b ON b.id = w.building_id WHERE w.area IS NOT NULL ORDER BY w.area').all();
  return homes.sort((a, b) => a.name.localeCompare(b.name)).map((h) => {
    const more = used.filter((u) => u.building_id === h.building_id || (h.place_id && u.place_id === h.place_id)).map((u) => u.area);
    return { building_id: h.building_id, name: h.name, areas: [...AREAS, ...more.filter((a, i) => !AREAS.some((x) => x.toLowerCase() === a.toLowerCase()) && more.indexOf(a) === i)] };
  });
}

/**
 * A cleaner's account was just made: the cleanings waiting at their properties that nobody has, or that carry their
 * name typed in, are theirs. Their phone is not rung for these: they see them when they first sign in.
 */
export async function adoptCleanings(userId) {
  const u = await db.prepare("SELECT u.id, u.name, l.building_ids FROM users u LEFT JOIN building_limits l ON l.user_id = u.id WHERE u.id = ? AND u.job = 'cleaner'").get(Number(userId) || 0);
  if (!u) return 0;
  const waiting = (await db.prepare(`${SELECT} WHERE w.assigned_user_id IS NULL AND w.status IN ('open', 'assigned') AND w.category ~* 'clean' AND bl.id = ANY(?::int[]) ORDER BY w.id`).all(u.building_ids || []))
    .filter((w) => !w.assigned_to || sameName(w.assigned_to, u.name));
  for (const w of waiting) {
    await db.prepare("UPDATE lease_work_orders SET assigned_user_id = ?, assigned_to = ?, status = 'assigned' WHERE id = ?").run(u.id, u.name, w.id);
    await log(w.id, 'assigned', `Assigned to ${u.name}, the property’s cleaner`, null);
  }
  return waiting.length;
}

/** Whose a unit is on a day (today when none is given), so the form can say who the work order will be for. */
export async function workOrderLink(unitId, on, today = todayHere()) {
  const d = String(on ?? '').trim() || today;
  const lease = isDate(d) ? await leaseOn(unitId, d) : null;
  return { tenant: lease?.tenant ?? null, ref: lease ? bookingRef({ id: lease.booking_id, start_date: lease.start_date }) : null };
}

// ---------- the notes that came before ----------

/**
 * Maintenance used to be a line in a tenant's history (lease_tenant_log). Each of those
 * becomes a work order on the unit of its lease: open if it was open, closed if it was
 * resolved, with its files. Run at every start; once a note is moved it is gone from the
 * old table, so a second run finds nothing. A note with no lease has no unit, and stays.
 */
export async function moveMaintenanceNotes() {
  const notes = await db.prepare(`SELECT l.id, l.tenant_id, l.booking_id, l.category, l.detail, l.reported_by, l.resolution, l.created_by, l.created_at,
      ${day('l.happened_on')} AS happened_on, ${day('l.resolved_on')} AS resolved_on, b.unit_id, t.full_name AS tenant
    FROM lease_tenant_log l JOIN lease_bookings b ON b.id = l.booking_id JOIN lease_tenants t ON t.id = l.tenant_id
    WHERE l.kind = 'maintenance' ORDER BY l.id`).all();
  let moved = 0;
  for (const first of notes) {
    try {
      moved += await tx(async () => {
        // Read the note again under a lock: another run may have moved it since the list above.
        const n = await db.prepare(`SELECT id, tenant_id, booking_id, category, detail, reported_by, resolution, created_by, created_at,
            ${day('happened_on')} AS happened_on, ${day('resolved_on')} AS resolved_on
          FROM lease_tenant_log WHERE id = ? AND kind = 'maintenance' FOR UPDATE`).get(first.id);
        if (!n) return 0;
        const { id } = await db.prepare(`INSERT INTO lease_work_orders (unit_id, booking_id, tenant_id, tenant, category, detail, reported_by, reported_on, status, resolution, done_on, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).run(first.unit_id, n.booking_id, n.tenant_id, first.tenant, n.category, n.detail, n.reported_by, n.happened_on,
          n.resolved_on ? 'closed' : 'open', n.resolved_on ? n.resolution : null, n.resolved_on, n.created_by, n.created_at);
        await db.prepare('INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, 'created', `Moved from the tenant’s history${n.resolved_on ? `, resolved ${n.resolved_on}` : ''}`, n.created_by, n.created_at);
        // The files stay where they are on disk; only the rows that point at them move.
        await db.prepare(`INSERT INTO lease_work_order_files (work_order_id, file_path, file_name, file_mime, uploaded_by, created_at)
          SELECT ?::int, file_path, file_name, file_mime, uploaded_by, created_at FROM lease_tenant_log_files WHERE log_id = ? ORDER BY id`).run(id, n.id);
        await db.prepare('DELETE FROM lease_tenant_log WHERE id = ?').run(n.id);
        return 1;
      });
    } catch (e) {
      console.error(`[work-orders] note ${first.id} not moved: ${e.message}`);
    }
  }
  return moved;
}

// ---------- routes ----------

export const workOrderRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_FILES = 10; // in one go; more can be added after
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: MAX_FILES } });
const isMaster = (req) => req.user.role === 'master';

// A job as it goes to a screen: what was written on it in another language has its meaning beside it (server/ownWords.js).
const inWords = (req, w) => withWords(w, readsIn(req, myLimit()));
workOrderRoutes.get('/work-orders', wrap(async (req, res) => res.json({ work_orders: await listWithWords(await listWorkOrders(req.query), readsIn(req, myLimit())), master: isMaster(req) })));
workOrderRoutes.get('/work-orders/units', wrap(async (req, res) => res.json(await workOrderUnits())));
workOrderRoutes.get('/work-orders/areas', wrap(async (req, res) => res.json(await workOrderAreas()))); // the office, the laundry room
workOrderRoutes.get('/work-orders/link', wrap(async (req, res) => res.json(await workOrderLink(req.query.unit_id, req.query.on))));
workOrderRoutes.get('/work-orders/crew', wrap(async (req, res) => res.json(await crewFor(req.query)))); // the maintenance people and cleaners who can be picked
workOrderRoutes.get('/work-orders/materials', wrap(async (req, res) => {
  const list = await openMaterials();
  const texts = list.flatMap((m) => [m.name, m.note]).filter(Boolean);
  translate(texts, 'en');
  const means = await meanings(texts);
  res.json(list.map((m) => ({ ...m, said: { name: means.get(m.name), note: means.get(m.note) } })));
}));
workOrderRoutes.get('/work-orders/materials/:id/file', wrap(async (req, res) => sendDoc(req, res, await getMaterialPhoto(req.params.id))));
workOrderRoutes.post('/work-orders/materials/:id', wrap(async (req, res) => res.json(await inWords(req, await answerMaterial(req.params.id, req.body, req.user.id)))));
workOrderRoutes.post('/work-orders/:id/materials', upload.single('photo'), wrap(async (req, res) => res.json(await inWords(req, await askMaterial(req.params.id, req.body, req.file, req.user.id)))));
workOrderRoutes.get('/work-orders/files/:id/file', wrap(async (req, res) => sendDoc(req, res, await getWorkOrderFile(req.params.id))));
workOrderRoutes.delete('/work-orders/files/:id', wrap(async (req, res) => res.json(await removeWorkOrderFile(req.params.id, req.user.id))));
const smsAuto = () => import('./smsAuto.js'); // the tenant's texts: received, scheduled, moved, done, cancelled
workOrderRoutes.post('/work-orders', wrap(async (req, res) => {
  const made = await createWorkOrder(req.body, req.user.id);
  await smsAuto().then((m) => m.onWorkOrder(null, made));
  res.json(await inWords(req, made));
}));
workOrderRoutes.get('/work-orders/:id', wrap(async (req, res) => { const w = await inWords(req, await getWorkOrder(req.params.id)); res.json({ ...w, mine: w.assigned_user_id === req.user.id, master: isMaster(req) }); }));
workOrderRoutes.put('/work-orders/:id', wrap(async (req, res) => {
  const before = await getWorkOrder(req.params.id);
  const after = await updateWorkOrder(req.params.id, req.body, req.user.id);
  await smsAuto().then((m) => m.onWorkOrder(before, after));
  res.json(await inWords(req, after));
}));
workOrderRoutes.delete('/work-orders/:id', wrap(async (req, res) => res.json(await removeWorkOrder(req.params.id))));
// The maintenance person's steps; the tenant hears of them as of any change (server/smsAuto.js).
const step = (fn) => wrap(async (req, res) => {
  const before = await getWorkOrder(req.params.id);
  const after = await fn(req);
  await smsAuto().then((m) => m.onWorkOrder(before, after));
  res.json(await inWords(req, after));
});
workOrderRoutes.post('/work-orders/:id/accept', step((req) => acceptWorkOrder(req.params.id, req.user.id)));
workOrderRoutes.post('/work-orders/:id/coming', step((req) => comingToWorkOrder(req.params.id, req.user.id, req.body?.minutes)));
workOrderRoutes.post('/work-orders/:id/decline', wrap(async (req, res) => res.json(await declineWorkOrder(req.params.id, req.user.id, req.body?.why))));
workOrderRoutes.post('/work-orders/:id/still', wrap(async (req, res) => res.json(await guestStillThere(req.params.id, req.user.id))));
workOrderRoutes.post('/work-orders/:id/notes', wrap(async (req, res) => res.json(await inWords(req, await addWorkOrderNote(req.params.id, req.body?.note, req.user.id)))));
workOrderRoutes.post('/work-orders/:id/files', upload.array('files', MAX_FILES), wrap(async (req, res) => res.json(await addWorkOrderFiles(req.params.id, req.files, req.user.id, undefined, req.body?.moment))));
