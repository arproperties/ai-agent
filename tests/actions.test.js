import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { ensureActionAccess } from '../server/db.js';
import { ACTIONS, userActions, listAppActions, setAppActions, actionFor, actionGate, COVERED } from '../server/actions.js';
import { moduleGate } from '../server/modules.js';
import { LABELS } from '../server/activity.js';
import { leasingRoutes, createBooking } from '../server/leasing.js';
import { historyRoutes } from '../server/leasingHistory.js';
import { inspectionRoutes } from '../server/inspections.js';
import { workOrderRoutes, createWorkOrder } from '../server/workOrders.js';
import { archiveRoutes } from '../server/leaseArchive.js';
import { propertyRoutes } from '../server/properties.js';
import { siteRoutes } from '../server/sites.js';
import { planRoutes } from '../server/floorPlans.js';
import { renewalRoutes } from '../server/renewals.js';
import { expenseRoutes } from '../server/expenses.js';
import { tenantImportRoutes } from '../server/tenantImport.js';
import { leaseImportRoutes } from '../server/leaseImport.js';
import { alertRoutes } from '../server/leasingAlerts.js';
import { regionRoutes } from '../server/leasingRegion.js';
import { adminRoutes } from '../server/admin.js';
import { smsRoutes } from '../server/sms.js';
import { calendarRoutes } from '../server/calendar.js';
import { bonusRoutes } from '../server/bonuses.js';
import { leasingKit, LEASING_WRITES, TOOL_ACTIONS } from '../server/leasingKit.js';
import { create } from '../server/properties.js';

test.after(() => closeDb());

async function people() {
  await reset();
  const master = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const sara = await makeUser('Sara');
  return { master: { id: master, role: 'master' }, sara: { id: sara, role: 'user' } };
}

test('the actions are Add, Edit and Delete', () => {
  assert.deepEqual(ACTIONS, [{ key: 'add', label: 'Add' }, { key: 'edit', label: 'Edit' }, { key: 'delete', label: 'Delete' }]);
  assert.equal(LABELS.action_access.name, 'Action access', 'ticking them shows in the Activity log by name');
});

test('nothing ticked is no actions, and the master has all three', async () => {
  const { master, sara } = await people();
  assert.deepEqual(await userActions(sara), []);
  assert.deepEqual(await userActions(master), ['add', 'edit', 'delete']);
});

test('ticking replaces the whole set, drops duplicates, refuses an unknown key', async () => {
  const { master, sara } = await people();
  assert.equal(await setAppActions(sara.id, ['delete', 'add', 'delete']), 2);
  assert.deepEqual(await userActions(sara), ['add', 'delete'], 'in the tab’s order');
  await assert.rejects(() => setAppActions(sara.id, ['view']), (e) => e.status === 400 && /Unknown action: view/.test(e.message));
  assert.deepEqual(await userActions(sara), ['add', 'delete'], 'a refused save changes nothing');
  await assert.rejects(() => setAppActions(9999, ['add']), (e) => e.status === 404);
  assert.equal(await setAppActions(sara.id, 'not a list'), 0);
  assert.deepEqual(await userActions(sara), []);
  assert.equal(await setAppActions(master.id, ['add']), 0, 'the master is never listed');
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM action_access').get()).n, 0);
});

test('staff already there when the table first appears keep adding and editing', async () => {
  const { master, sara } = await people();
  await db.exec('DROP TABLE action_access');
  await ensureActionAccess();
  assert.deepEqual(await userActions(sara), ['add', 'edit']);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM action_access WHERE user_id = ?').get(master.id)).n, 0);
  const omar = { id: await makeUser('Omar'), role: 'user' };
  await ensureActionAccess();
  assert.deepEqual(await userActions(omar), [], 'only the first time: someone new starts with nothing');
});

test('the People screen is told all three and which are on', async () => {
  const { master, sara } = await people();
  await setAppActions(sara.id, ['edit']);
  const a = await listAppActions(sara.id);
  assert.equal(a.master, false);
  assert.deepEqual(a.actions, [{ key: 'add', label: 'Add', on: false }, { key: 'edit', label: 'Edit', on: true }, { key: 'delete', label: 'Delete', on: false }]);
  const m = await listAppActions(master.id);
  assert.equal(m.master, true);
  assert.ok(m.actions.every((x) => x.on));
  await assert.rejects(() => listAppActions(9999), (e) => e.status === 404);
});

// ---------- the gate ----------

test('the method is the action', () => {
  assert.equal(actionFor('POST', '/leasing/bookings'), 'add');
  assert.equal(actionFor('PUT', '/leasing/bookings/5'), 'edit');
  assert.equal(actionFor('PATCH', '/leasing/bookings/5'), 'edit');
  assert.equal(actionFor('DELETE', '/leasing/payments/9'), 'delete');
  assert.equal(actionFor('GET', '/leasing/bookings'), null);
  assert.equal(actionFor('HEAD', '/leasing/bookings'), null);
  assert.equal(actionFor('POST', '/Leasing/Bookings'), 'add', 'whatever the case, as Express matches it');
  for (const p of ['/todos', '/messenger/chats', '/imports', '/admin/users/3/modules', '/meetings', '/leasingx']) assert.equal(actionFor('POST', p), null, p);
});

test('a POST that changes something already there is an edit, and a read by Riley is no change', () => {
  assert.equal(actionFor('POST', '/leasing/payments/3/file'), 'edit');
  assert.equal(actionFor('POST', '/leasing/bookings/3/confirm'), 'edit');
  assert.equal(actionFor('POST', '/leasing/bookings/3/cancel'), 'edit');
  assert.equal(actionFor('POST', '/leasing/alerts/reminder/3'), 'edit');
  assert.equal(actionFor('POST', '/leasing/applications/3/decision'), 'edit');
  assert.equal(actionFor('POST', '/leasing/applications/3/screening'), 'add', 'a property manager sends a background check without Edit');
  assert.equal(actionFor('POST', '/leasing/applications/3/amrent'), 'add', 'and types in what AmRent said');
  assert.equal(actionFor('POST', '/properties/buildings/3/photo'), 'edit');
  assert.equal(actionFor('POST', '/leasing/bookings/3/payments'), 'add');
  assert.equal(actionFor('POST', '/leasing/slips/read'), null);
  assert.equal(actionFor('POST', '/properties/documents/read'), null);
});

// Every router behind a covered path, mounted where index.js mounts it.
const MOUNTS = [['/properties/renewals', renewalRoutes], ['/properties', siteRoutes], ['/properties', planRoutes], ['/properties', propertyRoutes],
  ['/leasing/alerts', alertRoutes], ['/leasing/region', regionRoutes], ['/leasing', inspectionRoutes], ['/leasing', historyRoutes],
  ['/leasing', workOrderRoutes], ['/leasing', archiveRoutes], ['/leasing/tenants/import', tenantImportRoutes], ['/leasing/bookings/import', leaseImportRoutes],
  ['/leasing', leasingRoutes], ['/leasing', smsRoutes], ['/leasing', calendarRoutes], ['/leasing', bonusRoutes], ['/accounts', expenseRoutes]];
// The POSTs that make something new. Any other POST must be in OVERRIDES (server/actions.js).
const CREATES = [
  '/leasing/bookings/1/moved-out', // a move-out nobody inspected: written down like an inspection; one already finished is an edit, checked in the route
  '/leasing/airbnb/units/1/still', // looked at: still taken
  '/leasing/tenants', '/leasing/services', '/leasing/sources', '/leasing/bookings', '/leasing/bookings/1/docs', '/leasing/bookings/1/renew',
  '/leasing/bookings/1/payments', '/leasing/bookings/1/charges', '/leasing/installments/1/payments', '/leasing/tenants/1/log', '/leasing/log/1/files',
  '/leasing/units/1/inspections', '/leasing/inspections/1/photos', '/leasing/inspections/1/review', '/leasing/work-orders', '/leasing/work-orders/1/notes', '/leasing/work-orders/1/files',
  '/leasing/work-orders/1/materials', '/leasing/work-orders/materials/1', // what a job needs, and the office's answer
  '/leasing/work-orders/1/accept', '/leasing/work-orders/1/coming', '/leasing/work-orders/1/decline', '/leasing/work-orders/1/still', // the maintenance person's steps: an add, and only theirs (server/workOrders.js)
  '/leasing/archive', '/leasing/archive/1/payments', '/leasing/archive/1/work-orders', '/leasing/archive/1/files',
  '/properties/companies/1/docs', '/properties/documents', '/properties/units/1/photos', '/properties/companies', '/properties/companies/1/buildings',
  '/properties/buildings/1/units', '/properties/renewals', '/properties/renewals/1/suppliers', '/properties/renewals/1/requests', '/properties/renewals/1/quotes',
  '/leasing/calendar/notes', '/leasing/calendar/notes/1/done', '/leasing/calendar/tours/1/confirm', '/leasing/calendar/links', '/leasing/calendar/stays', '/leasing/calendar/stays/1/unit',
  '/leasing/bonuses/1/1/send',
  '/accounts/expenses', '/accounts/repeats', '/leasing/tenants/import', '/leasing/bookings/import',
  '/leasing/sms/send', '/leasing/sms/thread/ai', '/leasing/sms/bulk', '/leasing/sms/templates', '/leasing/sms/optouts', '/leasing/reservations', '/properties/sites', '/properties/sites/1/buildings', '/properties/sites/1/units'];

test('every POST behind a covered path is classified on purpose', () => {
  const posts = MOUNTS.flatMap(([at, router]) => router.stack.filter((l) => l.route?.methods?.post)
    .map((l) => `${at}${l.route.path}`.replace(/:\w+/g, '1').replace(/\/$/, '')));
  assert.ok(posts.length > 50, `found ${posts.length} POST routes`);
  for (const p of posts) assert.ok(COVERED.test(p), `${p} is under a covered path`);
  const unclassified = posts.filter((p) => !CREATES.includes(p) && actionFor('POST', p) === 'add');
  assert.deepEqual(unclassified, [], 'a new POST that is not a plain add needs a line in OVERRIDES, or a place in CREATES here');
  for (const p of CREATES) assert.equal(actionFor('POST', p), 'add', p);
});

// The two gates over real HTTP, in index.js's order, in front of the real routers.
let caller = { id: 0, role: 'user' };
const app = express();
app.use(express.json());
app.use('/api', (req, res, next) => { req.user = caller; next(); });
app.use('/api', moduleGate);
app.use('/api', actionGate);
for (const [at, router] of MOUNTS) app.use(`/api${at}`, router);
app.use('/api/admin', adminRoutes);
app.use('/api', (req, res) => res.json({ ok: true })); // what no router answered: let through
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
test.after(() => new Promise((ok) => server.close(ok)));
const call = async (method, path, body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const hit = async (...a) => (await call(...a)).status;

async function diana(...actions) {
  const { master } = await people();
  const d = { id: await makeUser('Diana'), role: 'user' };
  await giveModules(d.id, 'leasing', 'workorders', 'accounts', 'properties', 'alerts');
  if (actions.length) await giveActions(d.id, ...actions);
  caller = d;
  return { master, d };
}

test('without delete, a payment cannot be deleted; with it, the master lock is gone', async () => {
  await diana('add', 'edit');
  const no = await call('DELETE', '/leasing/payments/999');
  assert.equal(no.status, 403);
  assert.deepEqual(no.body, { error: 'You are not allowed to delete here. Ask the master.' });
  await diana('delete');
  assert.equal(await hit('DELETE', '/leasing/payments/999'), 404, 'reached the route: there is no such payment');
  assert.equal(await hit('DELETE', '/accounts/expenses/999'), 404);
  assert.equal(await hit('DELETE', '/leasing/work-orders/999'), 404);
  assert.equal(await hit('DELETE', '/properties/companies/999'), 404);
});

test('without delete, a lease cannot be deleted, so its payments stay', async () => {
  await diana('add', 'edit');
  assert.equal(await hit('DELETE', '/leasing/bookings/1'), 403);
  assert.equal(await hit('DELETE', '/leasing/tenants/1'), 403);
});

test('with add but no edit, nothing already there can be changed', async () => {
  await diana('add');
  assert.equal(await hit('POST', '/leasing/payments/1/file'), 403, 'a slip on a payment');
  assert.equal(await hit('PUT', '/leasing/bookings/1', {}), 403);
  assert.equal(await hit('POST', '/leasing/bookings/1/confirm'), 403);
  assert.notEqual(await hit('POST', '/leasing/tenants', {}), 403, 'adding is still theirs');
});

// A repair is raised first, and who does it is often known later: that is still adding it.
test('with add but no edit, a work order is assigned later, once, and nothing else in it changes', async () => {
  const { master, d } = await diana('add');
  const c = await create('company', { name: 'ACE' });
  const bl = await create('building', { name: 'Tower' }, c.id);
  const u = await create('unit', { unit_no: '101' }, bl.id);
  const at = async (by = d.id) => `/leasing/work-orders/${(await createWorkOrder({ unit_id: u.id, detail: 'AC is dead' }, by)).id}`;
  const w = await at();
  for (const body of [{}, { detail: 'x' }, { status: 'done', resolution: 'x', detail: 'x' }, { status: 'cancelled', cancel_reason: 'x' }, { assigned_to: '' }, { assigned_to: 'Joe', priority: 'low' }, { assigned_to: 'Joe', status: 'cancelled', cancel_reason: 'x' }, { reopen: true }]) {
    assert.equal(await hit('PUT', w, body), 403, JSON.stringify(body));
  }
  const named = await call('PUT', w, { assigned_to: 'Joe' });
  assert.deepEqual([named.status, named.body.assigned_to, named.body.status], [200, 'Joe', 'assigned']);
  assert.equal(await hit('PUT', w, { assigned_to: 'Sam' }), 403, 'changing who does it is an edit');
  const day = await call('PUT', w, { scheduled_on: '2026-12-20' });
  assert.deepEqual([day.status, day.body.scheduled_on], [200, '2026-12-20']);
  assert.equal(await hit('PUT', w, { scheduled_on: '2026-12-21' }), 403);
  assert.equal(await hit('PUT', await at(master.id), { assigned_to: 'Joe', scheduled_on: '2026-12-20' }), 200, 'whoever raised it');
  assert.equal(await hit('DELETE', w), 403);
  assert.equal(await hit('PUT', '/leasing/work-orders/99999', { assigned_to: 'Joe' }), 403);
});

test('with add but no edit, a work order is started, done and closed, but not cancelled or reopened', async () => {
  const { d } = await diana('add');
  const c = await create('company', { name: 'ACE' });
  const bl = await create('building', { name: 'Tower' }, c.id);
  const u = await create('unit', { unit_no: '101' }, bl.id);
  const w = `/leasing/work-orders/${(await createWorkOrder({ unit_id: u.id, detail: 'AC is dead' }, d.id)).id}`;
  assert.equal((await call('PUT', w, { status: 'in_progress' })).body.status, 'in_progress');
  assert.equal(await hit('PUT', w, { status: 'done' }), 400, 'what was done is still asked');
  const done = await call('PUT', w, { status: 'done', resolution: 'New fuse', done_on: '2026-12-01' });
  assert.deepEqual([done.status, done.body.status, done.body.resolution], [200, 'done', 'New fuse']);
  assert.equal((await call('PUT', w, { status: 'closed' })).body.status, 'closed');
  assert.equal(await hit('PUT', w, { reopen: true }), 403);
  await diana('delete');
  assert.equal(await hit('PUT', w, { status: 'closed' }), 403, 'without add, not at all');
});

test('Riley assigns a work order for somebody with add, and changes nothing else for them', async () => {
  const { d } = await diana('add');
  const c = await create('company', { name: 'ACE' });
  const bl = await create('building', { name: 'Tower' }, c.id);
  const u = await create('unit', { unit_no: '101' }, bl.id);
  const w = await createWorkOrder({ unit_id: u.id, detail: 'AC is dead' }, d.id);
  const ask = (actions, input) => leasingKit(d, { actions }).run({ id: 'x', name: 'leasing_update_work_order', input: { work_order: w.ref, ...input } });
  assert.ok((await ask(['add'], { status: 'cancelled', cancel_reason: 'x' })).is_error);
  const named = await ask(['add'], { assigned_to: 'Joe', status: 'assigned' });
  assert.ok(!named.is_error, named.content);
  assert.ok((await ask(['add'], { assigned_to: 'Sam' })).is_error);
  assert.ok(!(await ask(['add'], { note: 'He comes Friday' })).is_error, 'a note is added');
  assert.ok(!(await ask(['add'], { status: 'done', resolution: 'New fuse' })).is_error, 'and seen through');
  assert.ok((await ask(['add'], { reopen: true })).is_error);
  assert.ok((await ask(['delete'], { scheduled_on: '2026-12-20' })).is_error);
  assert.ok(!(await ask(['edit'], { assigned_to: 'Sam' })).is_error);
});

test('with add but no edit, an expense is saved without a price and priced later, once', async () => {
  await diana('add');
  for (const [kind, id, name, type] of [['Account', 'B1', 'Bank', 'Bank'], ['Account', 'E1', 'Repairs', 'Expense']]) await db.prepare('INSERT INTO qb_lists (kind, list_id, name, full_name, type) VALUES (?, ?, ?, ?, ?)').run(kind, id, name, name, type);
  const bill = { paid_on: '2026-10-09', vendor_name: 'Plumber', pay_from: 'B1' };
  assert.equal(await hit('POST', '/accounts/expenses', bill), 400, 'forgotten is not the same as later');
  const e = await call('POST', '/accounts/expenses', { ...bill, price_later: true, lines: [{ account_list_id: 'E1', memo: 'Sink' }] });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  const path = `/accounts/expenses/${e.body.id}`;
  assert.equal(await hit('PUT', path, { ...bill, memo: 'INV 7', price_later: true, lines: [{ account_list_id: 'E1', memo: 'Sink' }] }), 200, 'still being added');
  const priced = await call('PUT', path, { ...bill, memo: 'INV 7', lines: [{ account_list_id: 'E1', amount: 90, memo: 'Sink' }] });
  assert.deepEqual([priced.status, priced.body.total, priced.body.price_later], [200, 90, false]);
  assert.equal(await hit('PUT', path, { ...bill, lines: [{ account_list_id: 'E1', amount: 95 }] }), 403, 'changing the price is an edit');
  assert.equal(await hit('DELETE', path), 403);
});

// The New lease form saves a draft as soon as it can, then sends the rest as changes to it,
// and the lease is confirmed after its move-in: all part of adding it, whoever started the
// draft. A lease once confirmed is still an edit.
test('with add but no edit, any draft lease can be updated and confirmed, a confirmed one cannot', async () => {
  const { master, d } = await diana('add');
  const c = await create('company', { name: 'ACE' });
  const bl = await create('building', { name: 'Tower' }, c.id);
  const u = await create('unit', { unit_no: '101' }, bl.id);
  const lease = { unit_id: u.id, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 900, tenant: { full_name: 'Test' } };
  const mine = await createBooking(lease, d.id);
  assert.equal(await hit('PUT', `/leasing/bookings/${mine.id}`, { ...lease, rent_amount: 950 }), 200, 'the draft saves again');
  const theirs = await createBooking({ ...lease, start_date: '2028-01-01', end_date: '2028-12-31' }, master.id);
  assert.equal(await hit('PUT', `/leasing/bookings/${theirs.id}`, { ...lease, start_date: '2028-01-01', end_date: '2028-12-31' }), 200, 'someone else’s draft too');
  assert.notEqual(await hit('POST', `/leasing/bookings/${theirs.id}/confirm`), 403);
  assert.equal(await hit('PUT', '/leasing/bookings/999999', lease), 403, 'no such lease: refused, not let through');
  assert.notEqual(await hit('POST', `/leasing/bookings/${mine.id}/confirm`), 403, 'confirming it after the move-in');
  await db.prepare("UPDATE lease_bookings SET status = 'confirmed' WHERE id = ?").run(mine.id);
  assert.equal(await hit('PUT', `/leasing/bookings/${mine.id}`, lease), 403, 'once confirmed, changing it is an edit');
});

test('without add, nothing new; reading is untouched', async () => {
  await diana('edit');
  assert.equal(await hit('POST', '/leasing/tenants', {}), 403);
  assert.equal(await hit('POST', '/properties/companies', {}), 403);
  assert.equal(await hit('GET', '/leasing/bookings'), 200);
});

test('all three ticks still do not reach the master setup', async () => {
  await diana('add', 'edit', 'delete');
  assert.equal(await hit('PUT', '/leasing/region', {}), 403);
  assert.equal(await hit('PUT', '/leasing/alerts/settings', {}), 403);
  assert.equal(await hit('PUT', '/leasing/alerts/wording', {}), 403);
  assert.equal(await hit('PUT', '/properties/buildings/1/staff', {}), 403);
  assert.equal(await hit('POST', '/properties/renewals', {}), 403);
});

test('the module comes first: delete without Accounts reaches nothing there', async () => {
  const { d } = await diana('add', 'edit', 'delete');
  await db.prepare("DELETE FROM module_access WHERE user_id = ? AND module = 'accounts'").run(d.id);
  const r = await call('DELETE', '/accounts/expenses/1');
  assert.deepEqual([r.status, r.body], [403, { error: 'Not allowed' }]);
});

test('a person’s own things are not stopped by the ticks', async () => {
  await diana();
  assert.equal(await hit('POST', '/todos', {}), 200);
  assert.equal(await hit('DELETE', '/messenger/chats/1'), 200);
});

// ---------- Riley ----------

test('without add, Riley does not carry the add tools, and refuses one called anyway', async () => {
  const { d } = await diana();
  const kit = leasingKit(d, { modules: ['leasing', 'properties', 'tenants', 'workorders'], actions: ['edit'] });
  const names = kit.definitions.map((x) => x.name);
  assert.ok(!names.includes('leasing_add_booking'));
  assert.ok(!names.includes('leasing_add_company'));
  assert.ok(names.includes('leasing_change_booking'));
  assert.ok(names.includes('leasing_list'), 'reading needs no tick');
  const r = await kit.run({ id: 't', name: 'leasing_add_booking', input: {} });
  assert.deepEqual([r.is_error, r.content], [true, 'This person is not allowed to add here. Tell them to ask the master.']);
  const e = await leasingKit(d, { modules: ['leasing'], actions: ['add'] }).run({ id: 't', name: 'leasing_change_booking', input: {} });
  assert.match(e.content, /not allowed to edit/);
});

test('every Riley tool that changes something says which action it is', () => {
  const writers = Object.keys(LEASING_WRITES);
  assert.ok(writers.length >= 11);
  for (const n of writers) assert.ok(['add', 'edit', 'delete'].includes(TOOL_ACTIONS[n]), `${n} needs a line in TOOL_ACTIONS`);
});

test('with Properties and Add, Riley adds a company the way the screen now lets them', async () => {
  const { d } = await diana();
  const r = await leasingKit(d, { modules: ['properties'], actions: ['add'] }).run({ id: 't', name: 'leasing_add_company', input: { name: 'ACE' } });
  assert.ok(!r.is_error, r.content);
});

test('with add but no edit, Riley starts an inspection and carries it on, but does not change a finished one', async () => {
  const { d } = await diana();
  const c = await create('company', { name: 'ACE' });
  const b = await create('building', { name: 'Tower' }, c.id);
  await create('unit', { unit_no: '101' }, b.id);
  const kit = leasingKit(d, { modules: ['leasing', 'properties'], actions: ['add'] });
  const record = (input) => kit.run({ id: 't', name: 'leasing_record_inspection', input: { building: 'Tower', unit_no: '101', kind: 'move_in', ...input } });
  const first = await record({ notes: 'Started' });
  assert.ok(!first.is_error, first.content);
  const rest = await record({ everything_else: 'good' });
  assert.ok(!rest.is_error, rest.content);
  const again = await record({ areas: [{ area: 'Kitchen · Sink', condition: 'damaged' }] });
  assert.deepEqual([again.is_error, again.content], [true, 'This person is not allowed to edit here. Tell them to ask the master.']);
  const withEdit = await leasingKit(d, { modules: ['leasing', 'properties'], actions: ['add', 'edit'] })
    .run({ id: 't', name: 'leasing_record_inspection', input: { building: 'Tower', unit_no: '101', kind: 'move_in', notes: 'Carried on' } });
  assert.ok(!withEdit.is_error, withEdit.content);
});

test('the master is never stopped, and unticking works on the next request', async () => {
  const { master, d } = await diana('delete');
  assert.equal(await hit('DELETE', '/leasing/payments/999'), 404);
  await setAppActions(d.id, []);
  assert.equal(await hit('DELETE', '/leasing/payments/999'), 403);
  caller = master;
  assert.equal(await hit('DELETE', '/leasing/payments/999'), 404);
});
