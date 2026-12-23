import { Router } from 'express';
import { db } from './db.js';
import { addInspectionRow, getInspection, leaseOf } from './inspections.js';
import { bad, getBooking, todayHere } from './leasing.js';
import { mustBeMine, onlyMine, withLimit } from './buildingAccess.js';
import { usDate } from './usFormat.js';
import { createWorkOrder, isCleaning, LIVE, tellManagers, workOrderRef } from './workOrders.js';

// A unit between two tenants. Once its move-out inspection is done it waits for the office, which sends the cleaner
// with one tap; the rest goes by itself, each step a work order that starts when the one before it is finished:
//
//   move-out inspection  →  pre-clean (the cleaner)  →  repairs (maintenance)  →  final clean (the cleaner)  →  ready
//
// What has to be fixed is written down when the cleaner is sent (what the inspection found damaged is there already) and
// goes to maintenance when the pre-clean is done. More can be added until the unit is ready, and what the cleaner or
// anybody else reports in it meanwhile is one of its repairs too (createWorkOrder in server/workOrders.js). A step can be
// left out, and one that is cancelled is passed over. When it is ready the managers are told, and it is written in the
// unit's history as its make-ready (server/inspections.js), so its next move-in inspection can be done.

const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max) || null;
const nowSec = () => Math.floor(Date.now() / 1000);
const day = (c) => `to_char(${c}, 'YYYY-MM-DD')`;
const quietly = (p) => p.catch((e) => console.error('[make-ready] push:', e.message));
const AT = { url: '/?leasing=crew' }; // the manager's screen over the cleaner and maintenance (server/crew.js)

const SELECT = `SELECT t.id, t.unit_id, t.booking_id, t.inspection_id, t.pre, t.final, t.repairs, t.started_at::float8 AS started_at, t.pre_at::float8 AS pre_at, t.final_at::float8 AS final_at,
    t.ready_at::float8 AS ready_at, t.make_ready_id, t.created_at::float8 AS created_at, u.unit_no, u.type, bl.id AS building_id, bl.company_id, bl.name AS building,
    ${day('i.inspected_on')} AS inspected_on, coalesce(i.tenant, lt.full_name) AS tenant, s.name AS started_by, t.started_by AS sender
  FROM unit_turns t JOIN prop_units u ON u.id = t.unit_id JOIN prop_buildings bl ON bl.id = u.building_id
  LEFT JOIN prop_inspections i ON i.id = t.inspection_id LEFT JOIN users s ON s.id = t.started_by
  LEFT JOIN lease_bookings b ON b.id = t.booking_id LEFT JOIN lease_tenants lt ON lt.id = b.tenant_id`;
const ordersOf = (ids) => db.prepare(`SELECT w.id, w.turn_id, w.turn_step, w.status, w.category, w.detail, w.assigned_to, w.accepted_at::float8 AS accepted_at, w.coming_at::float8 AS coming_at, ${day('w.reported_on')} AS reported_on, ${day('w.done_on')} AS done_on, w.resolution,
    (SELECT count(*)::int FROM lease_work_order_files f WHERE f.work_order_id = w.id AND f.moment = 'before') AS before_photos,
    (SELECT count(*)::int FROM lease_work_order_files f WHERE f.work_order_id = w.id AND f.moment = 'after') AS after_photos
  FROM lease_work_orders w WHERE w.turn_id = ANY(?::int[]) ORDER BY w.id`).all(ids);
const turnOf = async (id) => {
  const t = await db.prepare(`${SELECT} WHERE t.id = ?`).get(Number(id) || 0);
  if (!t) throw bad('That is not there any more. Open this again.', 404);
  return t;
};

/** What the move-out inspection found damaged, a line each: what the repairs start with. */
async function damagedIn(inspectionId) {
  const i = inspectionId ? await getInspection(inspectionId).catch(() => null) : null;
  return (i?.items || []).filter((it) => it.condition === 'damaged').map((it) => `${it.area}${it.note ? `: ${it.note}` : ''}`).join('\n').slice(0, 2000);
}

/** Who moves into a unit next, and when: what the work on it has to be done for. */
const nextIn = (unitId, today) => db.prepare(`SELECT t.full_name AS tenant, ${day('b.start_date')} AS start FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id
  WHERE b.unit_id = ? AND b.renewed_from IS NULL AND ((b.status = 'confirmed' AND b.start_date >= ?::date) OR (b.status = 'draft' AND b.reserved_on IS NOT NULL AND b.end_date >= ?::date)) ORDER BY b.start_date, b.id LIMIT 1`).get(unitId, today, today);

/** The move-out inspection of a unit is finished: it waits here for the office, who is told. Not twice for one inspection. */
export async function afterMoveOut(i, by, { push } = {}) {
  if (await db.prepare('SELECT 1 FROM unit_turns WHERE inspection_id = ?').get(i.id)) return null;
  const made = await db.prepare(`INSERT INTO unit_turns (unit_id, booking_id, inspection_id) VALUES (?, ?, ?) ON CONFLICT (unit_id) WHERE ready_at IS NULL
    DO UPDATE SET booking_id = excluded.booking_id, inspection_id = excluded.inspection_id RETURNING id, started_at`).get(i.unit_id, i.booking_id ?? null, i.id);
  const t = await turnOf(made.id);
  if (!made.started_at) await quietly(tellManagers(t, `Moved out · Unit ${t.unit_no}`, `The move-out inspection of unit ${t.unit_no}, ${t.building}, is done. Send the cleaner now, from Crew.`, by, push, { ...AT, tag: `turn-${t.id}` }));
  return t.id;
}

/**
 * The office sends the cleaner. `pre` and `final`: whether it is cleaned before and after the repairs (both, unless said
 * otherwise); `repairs`: what maintenance has to fix, in words. For any empty unit, inspected or not.
 */
export async function startTurn(unitId, body = {}, by, today = todayHere(), { push } = {}) {
  await mustBeMine('unit', Number(unitId) || 0, 'Choose the unit.');
  const unit = await db.prepare('SELECT id, unit_no FROM prop_units WHERE id = ?').get(Number(unitId) || 0);
  if (!unit) throw bad('Choose the unit.', 404);
  const leaseId = await leaseOf(unit.id, today);
  const lease = leaseId ? await getBooking(leaseId) : null;
  if (lease?.status === 'confirmed' && lease.start_date <= today && lease.end_date >= today && !lease.moved_out) throw bad(`${lease.tenant} still has unit ${unit.unit_no}. Do the move-out inspection first.`, 409);
  const [pre, final, repairs] = [body.pre !== false, body.final !== false, text(body.repairs, 2000)];
  if (!pre && !final && !repairs) throw bad('Choose at least one thing to do.');
  const old = lease && (lease.moved_out || lease.end_date < today) ? lease.id : null;
  const t = await db.prepare(`INSERT INTO unit_turns (unit_id, booking_id, pre, final, repairs, started_at, started_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (unit_id) WHERE ready_at IS NULL DO UPDATE SET pre = excluded.pre, final = excluded.final, repairs = excluded.repairs, started_at = excluded.started_at, started_by = excluded.started_by
    WHERE unit_turns.started_at IS NULL RETURNING id`).get(unit.id, old, pre, final, repairs, nowSec(), by ?? null);
  if (!t) throw bad(`Unit ${unit.unit_no} is being made ready already.`, 409);
  await moveTurn(t.id, by, today, { push });
  return oneTurn(t.id, today);
}

/**
 * Send what comes next, if what came before it is done. Each step is marked as sent before its work order is made, so two
 * people finishing at the same moment do not send the cleaner twice. It is the office's doing, whoever finished the step
 * before: the cleaner and maintenance, who see only their own jobs, raise nothing here.
 */
export const moveTurn = (id, by, today = todayHere(), { push } = {}) => withLimit(null, () => move(id, by, today, push));
async function move(id, by, today, push) {
  const t = await db.prepare(`${SELECT} WHERE t.id = ?`).get(Number(id) || 0);
  if (!t || !t.started_at || t.ready_at) return;
  const orders = await ordersOf([t.id]);
  const going = (step) => orders.some((w) => w.turn_step === step && LIVE.includes(w.status));
  const next = await nextIn(t.unit_id, today);
  const by_when = next ? ` The next tenant moves in ${usDate(next.start)}.` : '';
  const send = async (step, category, detail, priority = 'normal') => {
    const w = await createWorkOrder({ unit_id: t.unit_id, category, detail, priority, reported_by: 'Move-out', ...(isCleaning(category) ? { scheduled_on: today } : {}) }, t.sender ?? null, today, { push, turn: { id: t.id, step } });
    if (!w.assigned_to) await quietly(tellManagers(w, `Needs somebody · ${w.ref}`, `Nobody is there to take the ${category.toLowerCase()} in unit ${t.unit_no}, ${t.building}. Give it to somebody.`, null, push));
  };
  const claim = (col) => db.prepare(`UPDATE unit_turns SET ${col} = ? WHERE id = ? AND ${col} IS NULL RETURNING id`).get(nowSec(), t.id);
  const undo = (col) => db.prepare(`UPDATE unit_turns SET ${col} = NULL WHERE id = ?`).run(t.id);

  if (t.pre && !t.pre_at) {
    if (!(await claim('pre_at'))) return;
    try { await send('pre', 'Pre-clean', `First clean after the move-out: take out what was left behind and clean, so the repairs can be done.${by_when}`); } catch (e) { await undo('pre_at'); throw e; }
    return;
  }
  if (going('pre')) return;
  if (t.repairs) {
    const mine = await db.prepare('UPDATE unit_turns SET repairs = NULL WHERE id = ? AND repairs = ? RETURNING id').get(t.id, t.repairs);
    if (!mine) return;
    try { await send('repair', 'Make ready', `${t.repairs}${by_when ? `\n${by_when.trim()}` : ''}`); } catch (e) { await db.prepare('UPDATE unit_turns SET repairs = coalesce(repairs, ?) WHERE id = ?').run(t.repairs, t.id); throw e; }
    return;
  }
  if (going('repair')) return;
  if (t.final && !t.final_at) {
    if (!(await claim('final_at'))) return;
    try { await send('final', 'Final clean', `Final clean: the unit has to be ready to move in.${by_when}`, next && next.start <= today ? 'urgent' : 'normal'); } catch (e) { await undo('final_at'); throw e; }
    return;
  }
  if (going('final')) return;
  await ready(t, orders, by, today, push);
}

/** Everything is done: the managers are told, and it is the unit's make-ready in its history. */
async function ready(t, orders, by, today, push) {
  const mine = await db.prepare('UPDATE unit_turns SET ready_at = ?, ready_by = ? WHERE id = ? AND ready_at IS NULL RETURNING id').get(nowSec(), by ?? null, t.id);
  if (!mine) return;
  const did = orders.filter((w) => ['done', 'closed'].includes(w.status));
  const by_whom = (w) => [w.assigned_to && `by ${w.assigned_to}`, w.done_on && usDate(w.done_on), isCleaning(w.category) && (w.before_photos || w.after_photos) ? `${w.before_photos} photos before, ${w.after_photos} after` : w.resolution, workOrderRef(w)].filter(Boolean).join(', ').slice(0, 500);
  const items = [];
  for (const w of did) {
    const name = { pre: 'Pre-clean', final: 'Final clean' }[w.turn_step] || 'Repairs';
    const n = items.filter((i) => i.area.replace(/ \d+$/, '') === name).length;
    items.push({ area: n ? `${name} ${n + 1}` : name, condition: 'done', note: by_whom(w) });
  }
  if (!items.length) items.push({ area: 'Cleaning', condition: 'done', note: 'Nothing had to be done' });
  // A make-ready somebody began by hand since the last tenant left has its cleaning and repairs done with this; what else is on it is still theirs to do.
  const begun = t.make_ready_id ? null : await db.prepare("SELECT id, items FROM prop_inspections WHERE unit_id = ? AND kind = 'make_ready' AND NOT complete ORDER BY inspected_on DESC, id DESC LIMIT 1").get(t.unit_id);
  let kept = t.make_ready_id;
  if (begun) {
    const was = JSON.parse(begun.items || '[]').map((i) => (/^(cleaning|repairs)$/i.test(i.area) ? { ...i, condition: 'done' } : i));
    const all = [...was, ...items.filter((i) => !was.some((x) => x.area.toLowerCase() === i.area.toLowerCase()))];
    await db.prepare('UPDATE prop_inspections SET items = ?, complete = ? WHERE id = ?').run(JSON.stringify(all), all.every((i) => i.condition === 'done'), begun.id);
    kept = begun.id;
  } else if (kept) await db.prepare('UPDATE prop_inspections SET items = ?, inspected_on = ? WHERE id = ?').run(JSON.stringify(items), today, kept);
  else kept = (await addInspectionRow({ unit_id: t.unit_id, kind: 'make_ready', inspected_on: today, items: JSON.stringify(items), complete: true, created_by: by ?? null })).id;
  await db.prepare('UPDATE unit_turns SET make_ready_id = ? WHERE id = ?').run(kept, t.id);
  const last = did.filter((w) => isCleaning(w.category)).pop();
  const { madeReady } = await import('./airbnb.js');
  await madeReady(t.unit_id, { cleaner: last?.assigned_to || null, by }); // one let by the night is clean with it, and open on the sites again
  await quietly(tellManagers(t, `Ready · Unit ${t.unit_no}`, `Unit ${t.unit_no}, ${t.building}, is clean and ready. The move-in inspection can be done.`, by, push, { ...AT, tag: `turn-${t.id}` }));
}

/** A work order moved on (server/workOrders.js): when it is part of making a unit ready, what comes after it is sent. */
export async function followTurn(workOrderId, status, by, { push } = {}) {
  const w = await db.prepare('SELECT turn_id FROM lease_work_orders WHERE id = ?').get(Number(workOrderId) || 0);
  if (!w?.turn_id) return;
  if (LIVE.includes(status)) { // reopened after the unit was ready: it is not, after all
    await db.prepare(`UPDATE unit_turns t SET ready_at = NULL, ready_by = NULL WHERE t.id = ? AND t.ready_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM unit_turns o WHERE o.unit_id = t.unit_id AND o.ready_at IS NULL)`).run(w.turn_id);
    return;
  }
  await moveTurn(w.turn_id, by, undefined, { push });
}

/** More for maintenance to fix. It goes to them at once, or when the pre-clean is done. */
export async function addRepairs(id, body = {}, by, today = todayHere(), { push } = {}) {
  const t = await turnOf(id);
  const more = text(body.repairs, 2000);
  if (!more) throw bad('Write what has to be fixed.');
  if (t.ready_at) throw bad(`Unit ${t.unit_no} is ready already. Make a work order for it.`, 409);
  await db.prepare("UPDATE unit_turns SET repairs = CASE WHEN repairs IS NULL THEN ? ELSE left(repairs || E'\\n' || ?, 2000) END WHERE id = ?").run(more, more, t.id);
  await moveTurn(t.id, by, today, { push });
  return oneTurn(t.id, today);
}

/** The office says it is ready as it is: the steps not begun are left out. Not while somebody is at work in it. */
export async function readyNow(id, by, today = todayHere(), { push } = {}) {
  const t = await turnOf(id);
  if (t.ready_at) return oneTurn(t.id, today);
  const orders = await ordersOf([t.id]);
  const going = orders.find((w) => LIVE.includes(w.status));
  if (going) throw bad(`${workOrderRef(going)} is not finished. Finish it or cancel it first.`, 409);
  await db.prepare('UPDATE unit_turns SET started_at = coalesce(started_at, ?), repairs = NULL WHERE id = ?').run(nowSec(), t.id);
  await ready(t, orders, by, today, push);
  return oneTurn(t.id, today);
}

/**
 * An Airbnb unit was marked clean on its own screen (server/airbnb.js): its make-ready is finished with it, so nobody has
 * to say it twice. Not while somebody is at work on it: gives that work order's number. `damaged: false`: not either when
 * the move-out inspection found damage and the office has not said yet what is done about it.
 */
export const readyAsIs = (unitId, by, today = todayHere(), { push, damaged = true } = {}) => withLimit(null, async () => {
  let t = await db.prepare('SELECT id, started_at, inspection_id FROM unit_turns WHERE unit_id = ? AND ready_at IS NULL').get(Number(unitId) || 0);
  if (!t) {
    // Moved out (or its make-ready was begun by hand) before this was kept here: it is written down as made ready now.
    const last = await db.prepare("SELECT kind, complete, booking_id FROM prop_inspections WHERE unit_id = ? AND kind NOT IN ('full', 'tenant') ORDER BY inspected_on DESC, id DESC LIMIT 1").get(Number(unitId) || 0);
    if (!last || !(last.kind === 'move_out' ? last.complete : last.kind === 'make_ready' && !last.complete)) return null;
    t = await db.prepare('INSERT INTO unit_turns (unit_id, booking_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING id').get(Number(unitId), last.booking_id ?? null);
    if (!t) return null;
  }
  const going = (await ordersOf([t.id])).find((w) => LIVE.includes(w.status));
  if (going) return workOrderRef(going);
  if (!damaged && !t.started_at && await damagedIn(t.inspection_id)) return null;
  await readyNow(t.id, by, today, { push });
  return null;
});

// ---------- the board ----------

const SHOWN = 30 * 86400; // how long a ready one stays listed

/** Where each step is: 'todo', 'going', 'done' or 'off' (left out, or cancelled), with its work orders. */
function stepsOf(t, orders) {
  const its = (s) => orders.filter((w) => w.turn_id === t.id && w.turn_step === s).map((w) => ({ id: w.id, ref: workOrderRef(w), assigned_to: w.assigned_to, detail: w.detail, before: w.before_photos, after: w.after_photos, done_on: w.done_on,
    stage: w.status !== 'assigned' ? w.status : w.coming_at ? 'coming' : w.accepted_at ? 'accepted' : 'assigned' }));
  const state = (list, wanted, sent) => (list.some((w) => LIVE.includes(w.stage) || ['coming', 'accepted'].includes(w.stage)) ? 'going' : list.some((w) => ['done', 'closed'].includes(w.stage)) ? 'done' : wanted && !sent && !t.ready_at ? 'todo' : 'off');
  const [pre, repairs, final] = [its('pre'), its('repair'), its('final')];
  return [
    { key: 'pre', state: state(pre, t.pre, t.pre_at), orders: pre },
    { key: 'repairs', state: t.repairs ? (repairs.length && state(repairs) === 'going' ? 'going' : 'todo') : state(repairs, false), orders: repairs, waiting: t.repairs },
    { key: 'final', state: state(final, t.final, t.final_at), orders: final },
  ];
}
async function shaped(rows, today) {
  const orders = await ordersOf(rows.map((t) => t.id));
  return Promise.all(rows.map(async (t) => ({ id: t.id, unit_id: t.unit_id, unit_no: t.unit_no, type: t.type, building_id: t.building_id, company_id: t.company_id, building: t.building, tenant: t.tenant, inspection_id: t.inspection_id, inspected_on: t.inspected_on,
    started_at: t.started_at, started_by: t.started_by, ready_at: t.ready_at, steps: stepsOf(t, orders), next: t.ready_at ? null : (await nextIn(t.unit_id, today)) || null,
    damaged: t.started_at ? null : await damagedIn(t.inspection_id) })));
}
const oneTurn = async (id, today) => (await shaped([await turnOf(id)], today))[0];

/** The units being made ready, those that wait for the office first, and the ones finished in the last month. */
export async function turnBoard({ building_id, unit_id } = {}, today = todayHere()) {
  const cut = [onlyMine('bl.id'), Number(building_id) ? { sql: 'bl.id = ?', args: [Number(building_id)] } : null, Number(unit_id) ? { sql: 't.unit_id = ?', args: [Number(unit_id)] } : null].filter(Boolean);
  const rows = await db.prepare(`${SELECT} WHERE (t.ready_at IS NULL OR t.ready_at > ?)${cut.map((c) => ` AND ${c.sql}`).join('')} ORDER BY (t.ready_at IS NOT NULL), (t.started_at IS NOT NULL), coalesce(t.ready_at, 0) DESC, t.id`).all(nowSec() - SHOWN, ...cut.flatMap((c) => c.args));
  return shaped(rows, today);
}

export const makeReadyRoutes = Router(); // under /api/leasing
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
makeReadyRoutes.post('/units/:id/turn', wrap(async (req, res) => res.json(await startTurn(req.params.id, req.body, req.user.id))));
makeReadyRoutes.post('/turns/:id/repairs', wrap(async (req, res) => res.json(await addRepairs(req.params.id, req.body, req.user.id))));
makeReadyRoutes.post('/turns/:id/ready', wrap(async (req, res) => res.json(await readyNow(req.params.id, req.user.id))));
