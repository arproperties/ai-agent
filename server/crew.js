import { Router } from 'express';
import { db } from './db.js';
import { bad, todayHere } from './leasing.js';
import { CREW_JOBS, myLimit, onlyMine } from './buildingAccess.js';
import { turnBoard } from './makeReady.js';
import { listWithWords } from './ownWords.js';
import { placed, whereBoard } from './whereabouts.js';
import { getWorkOrder, giveWorkOrder, listWorkOrders, LIVE, remindCrew, sendBack } from './workOrders.js';

// The property manager's screen over both the cleaner and maintenance: what each of them is doing now, what waits for
// them, what nobody has, the units being made ready (server/makeReady.js), and what they finished, with the photos, to
// look through. From here a job is given to somebody else, their phone is rung again, and work that is not right goes
// back to them. It is for the office: the cleaner and maintenance have their own list (server/workOrders.js).

const office = () => { if (myLimit()?.crew) throw bad('Not allowed', 403); };

/** The cleaners and maintenance people of the properties this person works with, and whether their phone can ring. */
async function people() {
  const mine = myLimit();
  const rows = await db.prepare(`SELECT u.id, u.name, u.job, l.building_ids, EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = u.id) AS rings,
      (SELECT array_agg(DISTINCT coalesce(pl.name, b.name)) FROM prop_buildings b LEFT JOIN prop_places pl ON pl.id = b.place_id WHERE b.id = ANY(l.building_ids)) AS properties
    FROM users u LEFT JOIN building_limits l ON l.user_id = u.id WHERE u.job = ANY(?::text[]) AND NOT u.disabled ORDER BY u.job, lower(u.name), u.id`).all(CREW_JOBS);
  return rows.filter((p) => !mine || !p.building_ids || p.building_ids.some((b) => mine.ids.includes(b)))
    .map(({ building_ids, ...p }) => ({ ...p, properties: p.properties || [] }));
}

/** When the work on each was started and finished, from its history: { id: { started_at, finished_at } }. */
async function times(ids) {
  const rows = await db.prepare(`SELECT work_order_id AS id, max(created_at) FILTER (WHERE detail LIKE '%→ In progress%')::float8 AS started_at, max(created_at) FILTER (WHERE detail LIKE '%→ Done%')::float8 AS finished_at
    FROM lease_work_order_events WHERE kind IN ('status', 'reopened') AND work_order_id = ANY(?::int[]) GROUP BY work_order_id`).all(ids);
  return new Map(rows.map((r) => [r.id, r]));
}

/** What the manager still has to look at: finished by the cleaner or maintenance, and not closed. */
const toCheck = (w) => w.status === 'done' && !!w.assigned_user_id;

export async function crewBoard(today = todayHere(), now = Math.floor(Date.now() / 1000)) {
  office();
  const [who, all, turns] = [await people(), await listWorkOrders({ status: 'active' }, today), await turnBoard({}, today)];
  const theirs = all.filter((w) => w.assigned_user_id || LIVE.includes(w.status));
  const at = await times(theirs.map((w) => w.id));
  const shape = (w) => ({ ...w, started_at: at.get(w.id)?.started_at ?? null, finished_at: at.get(w.id)?.finished_at ?? null });
  const live = theirs.filter((w) => LIVE.includes(w.status)).map(shape);
  const check = theirs.filter(toCheck).map(shape);
  const files = check.length ? await db.prepare('SELECT id, work_order_id, file_name, file_mime, moment FROM lease_work_order_files WHERE work_order_id = ANY(?::int[]) ORDER BY id').all(check.map((w) => w.id)) : [];
  // What each finished, today and in the last seven days: the closed ones count as well.
  const mine = onlyMine('coalesce(u.building_id, w.building_id)');
  const ended = await db.prepare(`SELECT w.assigned_user_id AS id, count(*) FILTER (WHERE w.done_on = ?::date)::int AS today, count(*)::int AS week FROM lease_work_orders w LEFT JOIN prop_units u ON u.id = w.unit_id
    WHERE w.assigned_user_id IS NOT NULL AND w.status IN ('done', 'closed') AND w.done_on > ?::date - 7 AND w.done_on <= ?::date${mine ? ` AND ${mine.sql}` : ''} GROUP BY w.assigned_user_id`).all(today, today, today, ...(mine?.args || []));
  // Working on it, on the way, taken, and then what is not taken yet: the order in which it matters.
  const order = { in_progress: 0, coming: 1, accepted: 2, assigned: 3 };
  return {
    now,
    people: who.map((p) => ({ ...p, jobs: live.filter((w) => w.assigned_user_id === p.id).sort((a, b) => (order[a.stage] ?? 9) - (order[b.stage] ?? 9) || (b.priority === 'urgent') - (a.priority === 'urgent') || a.id - b.id),
      done_today: ended.find((e) => e.id === p.id)?.today || 0, done_week: ended.find((e) => e.id === p.id)?.week || 0 })),
    loose: live.filter((w) => !w.assigned_to).sort((a, b) => (b.priority === 'urgent') - (a.priority === 'urgent') || a.id - b.id), // nobody has it
    others: live.filter((w) => w.assigned_to && !w.assigned_user_id), // a vendor, or anybody whose name was typed in
    check: check.sort((a, b) => (b.finished_at || 0) - (a.finished_at || 0) || b.id - a.id).map((w) => ({ ...w, files: files.filter((f) => f.work_order_id === w.id).map(({ work_order_id, ...f }) => f) })),
    turns,
  };
}

/** The number in the menu: what waits for the manager. A job not taken counts once it has waited for a quarter of an hour. */
export async function crewWaiting(now = Math.floor(Date.now() / 1000)) {
  office();
  const mine = onlyMine('coalesce(u.building_id, w.building_id)');
  const w = await db.prepare(`SELECT count(*) FILTER (WHERE w.status IN ('open', 'assigned', 'in_progress') AND w.assigned_to IS NULL)::int AS loose, count(*) FILTER (WHERE w.status = 'done' AND w.assigned_user_id IS NOT NULL)::int AS "check",
      count(*) FILTER (WHERE w.status = 'assigned' AND w.assigned_user_id IS NOT NULL AND w.accepted_at IS NULL AND w.rings > 3)::int AS late
    FROM lease_work_orders w LEFT JOIN prop_units u ON u.id = w.unit_id${mine ? ` WHERE ${mine.sql}` : ''}`).get(...(mine?.args || []));
  const my = onlyMine('u.building_id');
  const t = await db.prepare(`SELECT count(*)::int AS n FROM unit_turns t JOIN prop_units u ON u.id = t.unit_id WHERE t.started_at IS NULL AND t.ready_at IS NULL${my ? ` AND ${my.sql}` : ''}`).get(...(my?.args || []));
  return { waiting: w.loose + w.check + w.late + t.n, loose: w.loose, check: w.check, late: w.late, turns: t.n };
}

export const crewRoutes = Router(); // under /api/leasing
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
crewRoutes.get('/crew', wrap(async (req, res) => {
  const d = await crewBoard();
  // What they wrote in another language, with the English beside it (server/ownWords.js).
  const [loose, others, check, ...jobs] = await Promise.all([d.loose, d.others, d.check, ...d.people.map((p) => p.jobs)].map((l) => listWithWords(l, 'en')));
  // And where each is, and whether they were at the property for what they finished (server/whereabouts.js).
  const [where, at] = [new Map((await whereBoard(req.user)).people.map((p) => [p.id, p])), await placed(check)];
  res.json({ ...d, loose, others, check: check.map((w) => ({ ...w, was: at.get(w.id) || null })), people: d.people.map((p, n) => ({ ...p, jobs: jobs[n], where: where.get(p.id) || null })) });
}));
crewRoutes.get('/crew/count', wrap(async (req, res) => res.json(await crewWaiting())));
// The tenant of a repair hears of it as of any change to it (server/smsAuto.js).
const told = (fn) => wrap(async (req, res) => {
  const before = await getWorkOrder(req.params.id);
  const after = await fn(req);
  await (await import('./smsAuto.js')).onWorkOrder(before, after);
  res.json(after);
});
crewRoutes.post('/work-orders/:id/give', told((req) => giveWorkOrder(req.params.id, req.body, req.user.id)));
crewRoutes.post('/work-orders/:id/again', told((req) => sendBack(req.params.id, req.body?.note, req.user.id)));
crewRoutes.post('/work-orders/:id/remind', wrap(async (req, res) => res.json(await remindCrew(req.params.id, req.user.id))));
