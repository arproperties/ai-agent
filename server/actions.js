import { db, tx } from './db.js';
import { isMaster } from './access.js';

// What a person may change: Add, Edit, Delete, ticked once on their People profile and
// good for every module they hold. Modules decide what they see (server/modules.js);
// these decide what they may change in it. The master may do all three.
//
// A new feature joins without anyone remembering a list: every route under COVERED is
// checked by its method. Only three things need a thought, and a test fails until each is
// done (tests/actions.test.js): a POST that changes something already there goes in
// OVERRIDES; a new Riley tool that changes something goes in TOOL_ACTIONS
// (server/leasingKit.js); a new button that adds, edits or deletes is shown with canDo
// (client/src/lib/actions.js).

export const ACTIONS = [
  { key: 'add', label: 'Add' },
  { key: 'edit', label: 'Edit' },
  { key: 'delete', label: 'Delete' },
];
const KEYS = ACTIONS.map((a) => a.key);
const bad = (message, status) => Object.assign(new Error(message), { status });

// ---------- who may do what ----------

/** The actions this user holds, in the tab's order. */
export async function userActions(user) {
  if (isMaster(user)) return KEYS;
  const rows = await db.prepare('SELECT action FROM action_access WHERE user_id = ?').all(user.id);
  const have = new Set(rows.map((r) => r.action));
  return KEYS.filter((k) => have.has(k));
}

/** All three, and whether this person has each: for their People profile. */
export async function listAppActions(userId) {
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(Number(userId) || 0);
  if (!target) throw bad('User not found', 404);
  const have = new Set(await userActions(target));
  return { master: isMaster(target), actions: ACTIONS.map((a) => ({ ...a, on: have.has(a.key) })) };
}

/** Replaces the person's whole set, so the caller sends the end state. Returns how many are kept. */
export async function setAppActions(userId, wanted) {
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(Number(userId) || 0);
  if (!target) throw bad('User not found', 404);
  const keys = [...new Set(Array.isArray(wanted) ? wanted : [])];
  const unknown = keys.find((k) => !KEYS.includes(k));
  if (unknown) throw bad(`Unknown action: ${unknown}`, 400);
  if (isMaster(target)) return 0; // has them all already
  await tx(async () => {
    await db.prepare('DELETE FROM action_access WHERE user_id = ?').run(target.id);
    const ins = db.prepare('INSERT INTO action_access (user_id, action) VALUES (?, ?)');
    for (const k of keys) await ins.run(target.id, k);
  });
  return keys.length;
}

// ---------- which action each request is ----------

// The shared records: what follows /api for every screen of the business. A person's own
// things (chats, to-dos, meetings, mail, their Riley imports) are theirs, whatever is ticked.
export const COVERED = /^\/(leasing|properties|accounts)(\/|$)/;
// The method says the action: POST adds, PUT and PATCH edit, DELETE deletes. A POST that
// does something else is listed here; the first line that matches decides, and null is
// a POST that changes nothing (Riley reading a file before anything is saved). A new
// POST is an add until it is given a line (tests/actions.test.js keeps the list honest).
const OVERRIDES = [
  [/^\/leasing\/bookings\/[^/]+\/(contract|confirm|end|end\/preview|cancel|deposit|deposit\/pass)$/, 'edit'], // the state of a lease that is there
  [/^\/leasing\/bookings\/[^/]+\/signing(\/cancel)?$/, 'edit'],
  [/^\/leasing\/lease-form$/, 'edit'], // the paper every new lease is made on, put in place of the one before
  [/^\/leasing\/bookings\/[^/]+\/signing\/text$/, 'add'], // the signing link sent by text: a text is added
  [/^\/leasing\/sms\/(messages|bulk)\/[^/]+\/cancel$/, 'edit'], // a text not sent yet, or a whole bulk send, stopped
  [/^\/leasing\/sms\/ai\/try$/, null], // what the AI would answer: nothing is sent or kept
  [/^\/leasing\/sms\/thread\/ai$/, 'add'], // taking a conversation over from the AI, or giving it back: whoever may answer it
  [/^\/leasing\/sms\/bulk\/preview$/, null], // who a bulk text would go to: nothing changes // sending a lease to be signed online, or stopping its link
  [/^\/leasing\/applications\/[^/]+\/decision$/, 'edit'],
  [/^\/leasing\/applications\/[^/]+\/screening$/, 'add'], // sending the background check: a property manager does it without being able to change anything (2026-12-16)
  [/^\/leasing\/applications\/[^/]+\/screening\/refresh$/, null], // looking again at what Checkr says
  [/^\/leasing\/applications\/[^/]+\/amrent$/, 'add'], // what AmRent's report said, typed in: the same people who may send a check
  [/^\/leasing\/bonuses\/[^/]+\/[^/]+\/send$/, 'add'], // a property manager sends their own sheet
  [/^\/leasing\/bonuses\/[^/]+\/[^/]+\/(line|decide|paid)$/, 'edit'], // the master's, checked in the router
  [/^\/leasing\/work-orders\/[^/]+\/(accept|decline|coming|still)$/, 'add'], // the maintenance person takes a job, gives it back, is on the way or finds the guest still there: only the one it is given to (server/workOrders.js)
  [/^\/leasing\/work-orders\/[^/]+\/(give|again|remind)$/, 'add'], // handing a job to somebody else, sending it back, ringing again: running the work is the property manager's
  [/^\/leasing\/turns\/[^/]+\/(repairs|ready)$/, 'add'], // a moved-out unit made ready: the same
  [/^\/leasing\/airbnb\/units\/[^/]+\/longterm$/, 'edit'], // an Airbnb unit put back among the units for rent; its cleaning and closed nights are an add
  [/^\/leasing\/calendar\/notes\/[^/]+\/done$/, 'add'], // a note ticked off by whoever may write one
  [/^\/leasing\/calendar\/stays\/[^/]+\/unit$/, 'add'], // the unit of a stay read from an email, which has none yet
  [/^\/leasing\/calendar\/tours\/[^/]+\/confirm$/, 'add'], // a tour somebody asked for, booked
  [/^\/leasing\/(calendar\/sync|office-mail\/read)$/, null], // looking again at Airbnb and Vrbo
  [/^\/leasing\/portal\/accounts\/[^/]+\/access$/, 'edit'], // a tenant's portal access turned off or on
  [/^\/leasing\/portal\/signups\/[^/]+\/no$/, 'edit'], // somebody who asked for an account and does not live here
  [/^\/leasing\/portal\/requests\/[^/]+\/(status|notice)$/, 'edit'], // a tenant's request closed or opened, or their notice written on the lease
  [/^\/leasing\/docs\/[^/]+\/share$/, 'edit'], // a lease document shown in the tenant portal, or not
  [/^\/leasing\/payments\/[^/]+\/file$/, 'edit'], // the slip of a payment already recorded
  [/^\/leasing\/alerts\/reminder\/[^/]+$/, 'edit'], // sending a reminder about a lease
  [/^\/properties\/(companies|buildings|units)\/[^/]+\/photo$/, 'edit'], // the one picture of a place, replaced
  [/^\/properties\/renewals\/[^/]+\/(find|requests\/[^/]+\/sent|check|chase|compare|lookup|decide|close)$/, 'edit'], // a renewal moving along
  [/^\/(leasing\/slips|properties\/documents|accounts\/(receipts|zego)|leasing\/(tenants|bookings)\/import)\/read$/, null], // Riley reads; the save is its own request
  [/^\/properties\/buildings\/[^/]+\/plan\/read$/, null],
];
const BY_METHOD = { POST: 'add', PUT: 'edit', PATCH: 'edit', DELETE: 'delete' };

/** 'add', 'edit' or 'delete' for a request that changes shared records; null for a read, or for the person's own things. */
export function actionFor(method, path) {
  const action = BY_METHOD[method];
  const lower = path.toLowerCase().replace(/\/$/, '');
  if (!action || !COVERED.test(lower)) return null;
  const line = method === 'POST' && OVERRIDES.find(([at]) => at.test(lower));
  return line ? line[1] : action;
}

// The New lease form saves a draft as soon as it can and sends the rest as changes to it; the
// lease is confirmed once its move-in is done. A draft is a lease still being added, so Add is
// enough to change or confirm one, whoever started it. Once confirmed, changing it is an edit.
const DRAFT = /^\/leasing\/bookings\/(\d+)(\/confirm)?$/;
async function finishingDraft(req) {
  const m = DRAFT.exec(req.path.toLowerCase().replace(/\/$/, ''));
  if (!m || req.method !== (m[2] ? 'POST' : 'PUT')) return false;
  const b = await db.prepare('SELECT status FROM lease_bookings WHERE id = ?').get(Number(m[1]));
  return b?.status === 'draft';
}

// Two more things are still being added after their first save: who a repair goes to and the
// day they come, and the price of an expense. Filling in what was left empty is part of adding
// it; changing what is already there is an edit. A repair is also seen through by whoever may
// raise one: started, marked done and closed. Cancelling or reopening it is an edit.
const WORK_ORDER = /^\/leasing\/work-orders\/(\d+)$/;
const EXPENSE = /^\/accounts\/expenses\/(\d+)$/;
const LATER = ['assigned_to', 'assigned_user_id', 'scheduled_on'];
const ONWARD = ['in_progress', 'done', 'closed'];
const FINISH = ['status', 'resolution', 'done_on'];

/** Whether these changes to a work order only fill in who does it, or the day, where it had none. */
export async function fillsWorkOrder(id, body) {
  const keys = Object.keys(body || {});
  if (!keys.length || keys.some((k) => !LATER.includes(k) || !String(body[k] ?? '').trim())) return false;
  const w = await db.prepare('SELECT assigned_to, assigned_user_id, scheduled_on FROM lease_work_orders WHERE id = ?').get(Number(id));
  return !!w && keys.every((k) => (k === 'assigned_user_id' ? !w.assigned_to && !w.assigned_user_id : !w[k]));
}

/** Whether these changes to a work order only move it on: work started, done (and what was done), or closed. */
export const movesWorkOrderOn = (body) => ONWARD.includes(body?.status) && Object.keys(body).every((k) => FINISH.includes(k));

// An inspection is written down walking through the unit: until it is finished it is still being added,
// so whoever may add one fills it in, and takes off a picture that came out wrong.
const INSPECTION = /^\/leasing\/inspections\/(\d+)$/;
const PICTURE = /^\/leasing\/inspection-photos\/(\d+)$/;
async function unfinishedInspection(req) {
  const path = req.path.toLowerCase().replace(/\/$/, '');
  const [one, photo] = [req.method === 'PUT' && INSPECTION.exec(path), req.method === 'DELETE' && PICTURE.exec(path)];
  if (one) return (await db.prepare('SELECT complete FROM prop_inspections WHERE id = ?').get(Number(one[1])))?.complete === false;
  if (photo) return (await db.prepare('SELECT i.complete FROM prop_inspections i JOIN prop_inspection_photos p ON p.inspection_id = i.id WHERE p.id = ?').get(Number(photo[1])))?.complete === false;
  return false;
}

// A photo that came out wrong, taken off again by whoever sent it, while the job is still going.
const WORK_FILE = /^\/leasing\/work-orders\/files\/(\d+)$/;
async function ownPhoto(req) {
  const hit = req.method === 'DELETE' && WORK_FILE.exec(req.path.toLowerCase().replace(/\/$/, ''));
  return !!hit && !!(await db.prepare(`SELECT 1 FROM lease_work_order_files f JOIN lease_work_orders w ON w.id = f.work_order_id
    WHERE f.id = ? AND f.uploaded_by = ? AND f.moment IS NOT NULL AND w.status IN ('open', 'assigned', 'in_progress')`).get(Number(hit[1]), req.user.id));
}

async function fillingIn(req) {
  if (req.method !== 'PUT') return false;
  const path = req.path.toLowerCase().replace(/\/$/, '');
  const work = WORK_ORDER.exec(path);
  if (work) return movesWorkOrderOn(req.body) || fillsWorkOrder(work[1], req.body);
  const expense = EXPENSE.exec(path);
  if (!expense) return false;
  return !!(await db.prepare('SELECT e.id FROM expenses e WHERE e.id = ? AND NOT EXISTS (SELECT 1 FROM expense_lines l WHERE l.expense_id = e.id)').get(Number(expense[1])));
}

/** Refuses a change the person has not been ticked for. Mount at /api, after moduleGate. */
export function actionGate(req, res, next) {
  const action = actionFor(req.method, req.path);
  if (!action || isMaster(req.user)) return next();
  (async () => {
    const have = await userActions(req.user);
    if (have.includes(action) || (action === 'edit' && have.includes('add') && (await finishingDraft(req) || await fillingIn(req)))
      || (have.includes('add') && (await unfinishedInspection(req) || await ownPhoto(req)))) return next();
    res.status(403).json({ error: `You are not allowed to ${action} here. Ask the master.` });
  })().catch(next);
}
