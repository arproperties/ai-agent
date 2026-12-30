import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { buildingContext, buildingGate } from '../server/buildingAccess.js';
import { holders, moduleGate, userModules } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { createUser } from '../server/admin.js';
import { create } from '../server/properties.js';
import { createBooking, todayHere } from '../server/leasing.js';
import { ringCrew, workOrderRoutes } from '../server/workOrders.js';
import { inspectionRoutes } from '../server/inspections.js';
import { makeReadyRoutes } from '../server/makeReady.js';
import { airbnbRoutes, turnovers } from '../server/airbnb.js';
import { crewRoutes } from '../server/crew.js';
import { saveSubscription } from '../server/push.js';
import { msHere } from '../server/leasingRegion.js';

// A cleaner's account (users.job): the cleanings of its property go to it, with photos before and after. Over HTTP,
// behind the same gates as index.js. The clock of the phones is not touched: what depends on the hour is asked of
// ringCrew with a time of its own.

const posted = []; // nothing reaches Apple or Google: what would have been sent is written down
webpush.sendNotification = async (sub, payload) => { posted.push({ to: sub.endpoint.split('/').pop(), ...JSON.parse(payload) }); return { statusCode: 201 }; };
const phone = (n) => ({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });
const heard = () => posted.splice(0);

let user = null;
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext);
app.use('/api', moduleGate);
app.use('/api', actionGate);
app.use('/api', buildingGate);
for (const r of [crewRoutes, workOrderRoutes, makeReadyRoutes, inspectionRoutes, airbnbRoutes]) app.use('/api/leasing', r);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/leasing`;
test.after(async () => { await new Promise((ok) => server.close(ok)); await closeDb(); });

const as = async (id) => { user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id); };
async function call(method, path, body) {
  const init = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(`${base}${path}`, init);
  return { status: res.status, body: await res.json().catch(() => null) };
}
const ok = async (method, path, body) => { const r = await call(method, path, body); assert.equal(r.status, 200, `${method} ${path}: ${r.body?.error}`); return r.body; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const shots = (moment, n = 1, type = 'image/png') => { const f = new FormData(); f.append('moment', moment); for (let i = 0; i < n; i++) f.append('files', new Blob([PNG], { type }), `${moment}${i}.png`); return f; };
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const today = todayHere();

// Pine Hill: Ann just left 101, 102 is empty. Its manager Mia, its maintenance man Victor, its cleaner Rosa. Oak Court has its own cleaner.
async function place() {
  await reset();
  posted.length = 0;
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const master = { id: boss, role: 'master' };
  const c = await create('company', { name: 'Gates Holdings LLC' });
  const lake = await create('building', { name: 'The Gates at Pine Hill' }, c.id);
  const oak = await create('building', { name: 'Oak Court' }, c.id);
  const u1 = await create('unit', { unit_no: '101' }, lake.id);
  const u2 = await create('unit', { unit_no: '102' }, lake.id);
  const u9 = await create('unit', { unit_no: '9' }, oak.id);
  const lease = await createBooking({ unit_id: u1.id, start_date: plus(today, -200), end_date: plus(today, 3), rent_amount: 1000, status: 'confirmed',
    tenant: { full_name: 'Ann Lee', email: 'ann@example.com', phone: '409-555-0101' } }, boss);
  const person = async (name, works, b) => (await createUser(master, { name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, password: 'a good password', works, building_ids: [b.id] })).id;
  const manager = await person('Mia Manager', 'manager', lake);
  const vic = await person('Victor Ruiz', 'maintenance', lake);
  const rosa = await person('Rosa Diaz', 'cleaner', lake);
  const pat = await person('Pat Oak', 'cleaner', oak);
  for (const [id, n] of [[boss, 'boss'], [manager, 'mia'], [vic, 'vic'], [rosa, 'rosa'], [pat, 'pat']]) await saveSubscription(id, phone(n), 'phone');
  return { boss, master, manager, vic, rosa, pat, lake, oak, u1, u2, u9, lease, person };
}
/** The one job they have to do, as their list shows it. */
const jobOf = async (id) => { await as(id); return (await ok('GET', '/work-orders?status=todo')).work_orders; };
async function clean(id, w) {
  await as(id);
  if (w.stage === 'assigned') await ok('POST', `/work-orders/${w.id}/accept`);
  await ok('POST', `/work-orders/${w.id}/files`, shots('before', 2));
  await ok('PUT', `/work-orders/${w.id}`, { status: 'in_progress' });
  await ok('POST', `/work-orders/${w.id}/files`, shots('after', 3));
  return ok('PUT', `/work-orders/${w.id}`, { status: 'done' });
}

test('a cleaner sees only their own cleanings, and needs photos to start and to finish', async () => {
  const p = await place();
  assert.deepEqual(await userModules({ id: p.rosa, role: 'user' }), ['chats', 'workorders']);
  assert.equal((await holders('workorders')).has(p.rosa), false, 'not told of every repair of the property');

  await as(p.manager);
  const crew = await ok('GET', `/work-orders/crew?unit_id=${p.u2.id}`);
  assert.deepEqual(crew.map((c) => [c.name, c.job]), [['Victor Ruiz', 'maintenance'], ['Rosa Diaz', 'cleaner']]);
  const w = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Cleaning', detail: 'Clean it for a visit' });
  assert.deepEqual([w.assigned_user_id, w.assigned_job, w.cleaning, w.place], [p.rosa, 'cleaner', true, 'Unit 102']);
  const tap = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Plumbing', detail: 'The tap leaks' });
  assert.equal(tap.assigned_user_id, p.vic, 'a repair is maintenance’s');

  assert.deepEqual((await jobOf(p.rosa)).map((x) => x.id), [w.id]);
  assert.equal((await call('GET', `/work-orders/${tap.id}`)).status, 404);
  for (const path of ['/inspections', '/airbnb']) assert.equal((await call('GET', path)).status, 403, 'no other screen');
  await ok('POST', `/work-orders/${w.id}/accept`);
  const no = await call('PUT', `/work-orders/${w.id}`, { status: 'in_progress' });
  assert.deepEqual([no.status, no.body.error], [400, 'Take the before photos first, then start.']);
  assert.equal((await call('POST', `/work-orders/${w.id}/files`, shots('before', 1, 'application/pdf'))).status, 400, 'photos only');
  const with2 = await ok('POST', `/work-orders/${w.id}/files`, shots('before', 2));
  assert.deepEqual([with2.before_photos, with2.after_photos, with2.files.map((f) => f.moment)], [2, 0, ['before', 'before']]);
  // One that came out wrong comes off again; somebody else's does not.
  await ok('DELETE', `/work-orders/files/${with2.files[0].id}`);
  await ok('PUT', `/work-orders/${w.id}`, { status: 'in_progress' });
  assert.equal((await call('PUT', `/work-orders/${w.id}`, { status: 'done' })).body.error, 'Take the after photos first, then mark it clean.');
  await ok('POST', `/work-orders/${w.id}/files`, shots('after'));
  heard();
  const done = await ok('PUT', `/work-orders/${w.id}`, { status: 'done' });
  assert.deepEqual([done.status, done.resolution, done.before_photos, done.after_photos], ['done', 'Cleaned', 1, 1]);
  assert.match(heard().find((x) => x.to === 'mia').body, /^Rosa Diaz finished the cleaning in unit 102, The Gates at Pine Hill: Cleaned$/);
  assert.equal((await call('DELETE', `/work-orders/files/${done.files[0].id}`)).status, 403, 'kept once it is done');

  // The office can finish one without photos.
  await as(p.manager);
  const other = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Cleaning', detail: 'Windows' });
  await ok('PUT', `/work-orders/${other.id}`, { status: 'done', resolution: 'Did it myself' });
});

test('the office and the laundry room are cleaned too, and only the property’s own people see it', async () => {
  const p = await place();
  await as(p.manager);
  assert.deepEqual(await ok('GET', '/work-orders/areas'), [{ building_id: p.lake.id, name: 'The Gates at Pine Hill', areas: ['Office', 'Laundry room'] }]);
  heard();
  const w = await ok('POST', '/work-orders', { area: 'Laundry room', building_id: p.lake.id, category: 'Cleaning', detail: 'Floor and machines' });
  assert.deepEqual([w.unit_id, w.unit_no, w.area, w.place, w.building_id, w.tenant, w.assigned_user_id], [null, null, 'Laundry room', 'Laundry room', p.lake.id, null, p.rosa]);
  await ok('POST', '/work-orders', { area: 'Gym', building_id: p.lake.id, category: 'AC', detail: 'It is hot in there' });
  assert.deepEqual((await ok('GET', '/work-orders/areas'))[0].areas, ['Office', 'Laundry room', 'Gym']);
  assert.equal((await call('POST', '/work-orders', { area: 'Office', building_id: p.oak.id, category: 'Cleaning', detail: 'x' })).status, 404, 'not at another property');
  assert.equal((await call('POST', '/work-orders', { area: 'Office', category: 'Cleaning', detail: 'x' })).body.error, 'Choose the property.');
  assert.equal((await call('POST', '/work-orders', { category: 'Cleaning', detail: 'x' })).body.error, 'Choose the unit.');
  assert.deepEqual((await ok('GET', '/work-orders?q=laundry')).work_orders.map((x) => x.id), [w.id]);
  const done = await clean(p.rosa, w);
  assert.equal(done.status, 'done');
  await as(p.pat);
  assert.equal((await call('GET', `/work-orders/${w.id}`)).status, 404);
  assert.equal((await call('GET', `/work-orders/files/${done.files[0].id}/file`)).status, 404);
  assert.equal((await jobOf(p.pat)).length, 0);
});

test('what a cleaner finds broken goes to maintenance, with a photo, and the manager hears of it', async () => {
  const p = await place();
  await as(p.rosa);
  heard();
  const w = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Plumbing', detail: 'The sink leaks', assigned_user_id: p.rosa });
  assert.deepEqual([w.assigned_user_id, w.stage], [p.vic, 'assigned']);
  const got = heard();
  assert.deepEqual(got.map((x) => x.to).sort(), ['boss', 'mia', 'vic']);
  assert.match(got.find((x) => x.to === 'mia').title, /^Reported · Unit 102$/);
  await ok('POST', `/work-orders/${w.id}/files`, shots(''));
  assert.equal((await call('PUT', `/work-orders/${w.id}`, { status: 'in_progress' })).status, 403, 'it is maintenance’s to do');
  assert.equal((await jobOf(p.rosa)).length, 0, 'and not one of theirs');
});

const move = async (p, damaged) => {
  await as(p.manager);
  const i = await ok('POST', `/units/${p.u1.id}/inspections`, { kind: 'move_out', booking_id: p.lease.id, items: [{ area: 'Kitchen · Sink', condition: damaged ? 'damaged' : 'good', note: damaged ? 'leaks' : '' }, { area: 'Bedroom · Walls', condition: 'good' }] });
  assert.equal(i.complete, true);
  return (await ok('GET', '/inspections')).turns;
};

test('a moved-out unit: inspection, pre-clean, repairs, final clean, ready; each step starts when the one before is done', async () => {
  const p = await place();
  await as(p.manager);
  assert.match((await call('POST', `/units/${p.u1.id}/turn`, {})).body.error, /^Ann Lee still has unit 101\./, 'not while somebody lives there');
  heard();
  const [t] = await move(p, true);
  assert.deepEqual([t.unit_no, t.tenant, t.started_at, t.damaged, t.steps.map((s) => s.state)], ['101', 'Ann Lee', null, 'Kitchen · Sink: leaks', ['todo', 'off', 'todo']]);
  assert.equal((await jobOf(p.rosa)).length, 0, 'nobody is sent before the office says so');

  await as(p.manager);
  heard();
  const started = await ok('POST', `/units/${p.u1.id}/turn`, { repairs: 'Kitchen · Sink: leaks\nBathroom: change the bulb' });
  assert.deepEqual(started.steps.map((s) => s.state), ['going', 'todo', 'todo']);
  assert.equal((await call('POST', `/units/${p.u1.id}/turn`, {})).status, 409, 'not twice');
  assert.equal((await jobOf(p.vic)).length, 0, 'maintenance waits for the pre-clean');
  const [pre] = await jobOf(p.rosa);
  assert.deepEqual([pre.category, pre.place, pre.tenant, pre.tenant_id], ['Pre-clean', 'Unit 101', null, null], 'the tenant who left hears nothing');

  // The cleaner finds something more: it is one of the unit's repairs, and goes to maintenance.
  await as(p.rosa);
  const found = await ok('POST', '/work-orders', { unit_id: p.u1.id, category: 'Electrical', detail: 'A socket hangs out of the wall' });
  assert.deepEqual([found.turn_id, found.turn_step], [t.id, 'repair']);
  await clean(p.rosa, pre);
  const fixes = await jobOf(p.vic);
  assert.deepEqual(fixes.map((w) => w.category).sort(), ['Electrical', 'Make ready']);
  assert.match(fixes.find((w) => w.category === 'Make ready').detail, /^Kitchen · Sink: leaks\nBathroom: change the bulb$/);
  assert.equal((await jobOf(p.rosa)).length, 0);

  // More to fix, written down while maintenance is at it, goes at once.
  await as(p.manager);
  await ok('POST', `/turns/${t.id}/repairs`, { repairs: 'Closet door' });
  const all = await jobOf(p.vic);
  assert.equal(all.length, 3);
  for (const [n, w] of all.entries()) {
    assert.equal((await jobOf(p.rosa)).length, 0, `the final clean waits for repair ${n + 1}`);
    await as(p.vic);
    await ok('PUT', `/work-orders/${w.id}`, { status: 'done', resolution: 'Fixed' });
  }
  const [final] = await jobOf(p.rosa);
  assert.equal(final.category, 'Final clean');
  await as(p.manager);
  assert.match((await call('POST', `/turns/${t.id}/ready`)).body.error, /is not finished/);
  heard();
  await clean(p.rosa, final);
  const said = heard().filter((x) => x.to === 'mia').map((x) => x.title);
  assert.ok(said.includes('Ready · Unit 101'), said.join());

  await as(p.manager);
  const board = await ok('GET', '/inspections');
  const now = board.turns.find((x) => x.id === t.id);
  assert.deepEqual([!!now.ready_at, now.steps.map((s) => s.state), now.steps[0].orders[0].before, now.steps[2].orders[0].after], [true, ['done', 'done', 'done'], 2, 3]);
  const history = await ok('GET', `/units/${p.u1.id}/inspections`);
  const last = history.list.find((i) => i.kind === 'make_ready');
  assert.deepEqual([last.complete, last.items.map((i) => i.area), history.needs_make_ready], [true, ['Pre-clean', 'Repairs', 'Repairs 2', 'Repairs 3', 'Final clean'], false]);

  // Not clean after all: reopened, the unit is not ready until it is done again.
  await as(p.boss);
  await ok('PUT', `/work-orders/${final.id}`, { reopen: true, note: 'The oven' });
  assert.equal((await ok('GET', '/inspections')).turns.find((x) => x.id === t.id).ready_at, null);
  await as(p.rosa);
  await ok('PUT', `/work-orders/${final.id}`, { status: 'done' });
  await as(p.manager);
  assert.ok((await ok('GET', '/inspections')).turns.find((x) => x.id === t.id).ready_at);
  assert.equal((await ok('GET', `/units/${p.u1.id}/inspections`)).list.filter((i) => i.kind === 'make_ready').length, 1, 'one make-ready, not two');
});

test('steps can be left out or cancelled, and an empty unit can be sent for cleaning without an inspection', async () => {
  const p = await place();
  await as(p.manager);
  assert.equal((await call('POST', `/units/${p.u2.id}/turn`, { pre: false, final: false })).status, 400);
  const one = await ok('POST', `/units/${p.u2.id}/turn`, { pre: false });
  assert.deepEqual(one.steps.map((s) => s.state), ['off', 'off', 'going'], 'nothing to fix: the final clean goes at once');
  const [w] = await jobOf(p.rosa);
  assert.equal(w.category, 'Final clean');
  await as(p.boss);
  await ok('PUT', `/work-orders/${w.id}`, { status: 'cancelled', cancel_reason: 'Not needed' });
  await as(p.manager);
  assert.ok((await ok('GET', '/inspections')).turns[0].ready_at, 'a cancelled step is passed over');

  const [t] = await move(p, false);
  assert.equal(t.damaged, '');
  await ok('POST', `/turns/${t.id}/ready`);
  assert.ok((await ok('GET', '/inspections')).turns.find((x) => x.id === t.id).ready_at);
  await as(p.pat);
  assert.equal((await call('POST', `/units/${p.u1.id}/turn`, {})).status, 403, 'not a cleaner’s to start');
});

test('the property manager supervises both: who is doing what, handing over, ringing again, and sending back what is not right', async () => {
  const p = await place();
  for (const id of [p.rosa, p.vic]) { await as(id); assert.equal((await call('GET', '/crew')).status, 403, 'not for the cleaner or maintenance'); }
  await as(p.manager);
  const w = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Cleaning', detail: 'Clean it for a visit' });
  const tap = await ok('POST', '/work-orders', { unit_id: p.u2.id, category: 'Plumbing', detail: 'The tap leaks' });
  const loose = await ok('POST', '/work-orders', { area: 'Office', building_id: p.lake.id, category: 'Painting', detail: 'The door', auto_assign: false });
  await as(p.boss);
  await ok('POST', '/work-orders', { unit_id: p.u9.id, category: 'Cleaning', detail: 'Another property' });

  await as(p.manager);
  let b = await ok('GET', '/crew');
  assert.deepEqual(b.people.map((x) => [x.name, x.job, x.rings, x.jobs.map((j) => j.id)]), [['Rosa Diaz', 'cleaner', true, [w.id]], ['Victor Ruiz', 'maintenance', true, [tap.id]]], 'only the people of their own property');
  assert.deepEqual([b.loose.map((x) => x.id), b.check, b.turns], [[loose.id], [], []]);
  assert.deepEqual(await ok('GET', '/crew/count'), { waiting: 1, loose: 1, check: 0, late: 0, turns: 0 });

  // Not taken yet: rung again from the start. Taken: a reminder.
  await db.prepare('UPDATE lease_work_orders SET rings = 13 WHERE id = ?').run(w.id);
  heard();
  assert.equal((await ok('POST', `/work-orders/${w.id}/remind`)).rang, true); // the office is told whether a phone could ring
  assert.deepEqual(heard().map((x) => [x.to, x.title, x.loud]), [['rosa', 'Waiting for you · New job: Cleaning · Unit 102', true]]);
  assert.equal((await db.prepare('SELECT rings FROM lease_work_orders WHERE id = ?').get(w.id)).rings, 1);
  await as(p.rosa);
  await ok('POST', `/work-orders/${w.id}/accept`);
  assert.equal((await call('POST', `/work-orders/${w.id}/give`, { assigned_user_id: p.vic })).status, 403);
  assert.equal((await call('POST', `/work-orders/${w.id}/remind`)).status, 403);
  await as(p.manager);
  heard();
  await ok('POST', `/work-orders/${w.id}/remind`);
  assert.match(heard()[0].title, /^Still to do · Unit 102$/);
  await ok('POST', `/work-orders/${w.id}/notes`, { note: 'The key is in the office' });
  assert.deepEqual(heard().map((x) => [x.to, x.body]), [['rosa', `${w.ref}: The key is in the office`]]);

  // Given to somebody else: it starts again for them, and the one who had it is told.
  await as(p.vic);
  await ok('PUT', `/work-orders/${tap.id}`, { status: 'in_progress' });
  await as(p.manager);
  assert.ok((await ok('GET', '/crew')).people[1].jobs[0].started_at);
  const second = await p.person('Omar Second', 'maintenance', p.lake);
  await saveSubscription(second, phone('omar'), 'phone');
  assert.equal((await call('POST', `/work-orders/${tap.id}/give`, { assigned_user_id: p.pat })).status, 400, 'nobody of another property');
  assert.equal((await ok('GET', `/work-orders/${tap.id}`)).status, 'in_progress', 'and nothing changed');
  heard();
  const given = await ok('POST', `/work-orders/${tap.id}/give`, { assigned_user_id: second });
  assert.deepEqual([given.assigned_to, given.stage], ['Omar Second', 'assigned']);
  assert.deepEqual(heard().map((x) => x.to).sort(), ['omar', 'vic']);
  const vendor = await ok('POST', `/work-orders/${tap.id}/give`, { assigned_to: 'ABC Plumbing' });
  assert.deepEqual([vendor.assigned_to, vendor.assigned_user_id], ['ABC Plumbing', null]);
  b = await ok('GET', '/crew');
  assert.deepEqual(b.others.map((x) => x.id), [tap.id]);

  // Finished: the manager looks at the photos. Not right: back it goes, and it rings. Right: closed.
  const done = await clean(p.rosa, await ok('GET', `/work-orders/${w.id}`));
  await as(p.manager);
  b = await ok('GET', '/crew');
  assert.deepEqual([b.check.map((x) => [x.id, x.files.map((f) => f.moment)]), b.people[0].done_today, b.people[0].done_week], [[[w.id, ['before', 'before', 'after', 'after', 'after']]], 1, 1]);
  assert.ok(b.check[0].finished_at >= b.check[0].started_at);
  assert.equal((await call('POST', `/work-orders/${w.id}/again`, { note: ' ' })).body.error, 'Write what has to be done again.');
  heard();
  const back = await ok('POST', `/work-orders/${w.id}/again`, { note: 'The oven is still dirty' });
  assert.deepEqual([back.stage, back.assigned_user_id, back.resolution, back.done_on], ['assigned', p.rosa, null, null]);
  const rung = heard().find((x) => x.to === 'rosa');
  assert.deepEqual([rung.title, rung.loud], ['Do it again: Cleaning · Unit 102', true]);
  assert.match(rung.body, /The oven is still dirty/);
  assert.equal(done.status, 'done');
  await clean(p.rosa, back);
  await as(p.manager);
  await ok('PUT', `/work-orders/${w.id}`, { status: 'closed' });
  b = await ok('GET', '/crew');
  assert.deepEqual([b.check, b.people[0].done_today], [[], 1], 'looked through, and still counted as theirs');
  await as(p.pat);
  assert.equal((await call('POST', `/work-orders/${w.id}/again`, { note: 'x' })).status, 404, 'nobody of another property');
});

test('an Airbnb guest checks out: the cleaner has it, and is not woken at night; a new account takes over what waits', async () => {
  const p = await place();
  await db.prepare("INSERT INTO airbnb_units (unit_id, on_since, share_token, cleaner) VALUES (?, ?::date, 'k1', NULL), (?, ?::date, 'k2', 'Pat')").run(p.u2.id, plus(today, -60), p.u9.id, plus(today, -60));
  for (const u of [p.u2, p.u9]) await db.prepare("INSERT INTO stays (unit_id, site, start_date, end_date) VALUES (?, 'Airbnb', ?::date, ?::date)").run(u.id, plus(today, -3), today);
  assert.equal(await turnovers(today, msHere(today, '13:00')), 2);
  const [w] = await jobOf(p.rosa);
  assert.deepEqual([w.category, w.place, w.assigned_to], ['Cleaning', 'Unit 102', 'Rosa Diaz']);
  assert.match(w.detail, /Guest out .* by 11 AM\./);
  assert.equal((await jobOf(p.pat)).length, 1, 'a cleaner’s first name typed on the unit is their account');

  // Rung in the morning, not at night, even when the next guest comes the same day.
  const at = (hour) => Math.floor(Date.parse(`${plus(today, 1)}T${String(hour).padStart(2, '0')}:30:00-06:00`) / 1000);
  await db.prepare("UPDATE lease_work_orders SET priority = 'urgent', rung_at = ?, rings = 0").run(at(0));
  heard();
  assert.equal(await ringCrew(at(3)), 0);
  assert.equal(await ringCrew(at(8)), 2);
  assert.match(heard()[0].title, /^Urgent job: Cleaning · Unit/, 'the first ring says it is new');
  await clean(p.rosa, w);
  await as(p.manager);
  assert.equal((await ok('GET', '/airbnb')).units.find((u) => u.unit_id === p.u2.id).state, 'ready', 'and the unit is clean on the Airbnb screen');

  // Before the property has a cleaner's account nobody has it; the account that is made takes it over.
  await db.prepare("UPDATE users SET disabled = true WHERE id = ?").run(p.rosa);
  await db.prepare("INSERT INTO stays (unit_id, site, start_date, end_date) VALUES (?, 'Airbnb', ?::date, ?::date)").run(p.u2.id, today, plus(today, 1));
  await turnovers(plus(today, 1), msHere(plus(today, 1), '13:00'));
  const left = await db.prepare("SELECT id, assigned_to FROM lease_work_orders WHERE status = 'open'").all();
  assert.deepEqual(left.map((x) => x.assigned_to), [null], 'not maintenance’s');
  const lena = await p.person('Lena New', 'cleaner', p.lake);
  assert.deepEqual((await jobOf(lena)).map((x) => x.id), [left[0].id]);
});

test('the cleaner comes and the guest is still there: the job goes back, the office is told, and it comes again when they are out', async () => {
  const p = await place();
  await db.prepare("INSERT INTO airbnb_units (unit_id, on_since, share_token) VALUES (?, ?::date, 'k1')").run(p.u2.id, plus(today, -60));
  await db.prepare("INSERT INTO stays (unit_id, site, start_date, end_date) VALUES (?, 'Airbnb', ?::date, ?::date)").run(p.u2.id, plus(today, -3), today);
  await turnovers(today, msHere(today, '13:00'));
  const [w] = await jobOf(p.rosa);
  await as(p.pat);
  assert.equal((await call('POST', `/work-orders/${w.id}/still`)).status, 404, 'nobody else’s to say');
  await as(p.rosa);
  await ok('POST', `/work-orders/${w.id}/accept`);
  heard();
  await ok('POST', `/work-orders/${w.id}/still`);
  assert.deepEqual([...new Set(heard().map((x) => [x.to, x.title, x.url].join(' | ')))].sort(), ['boss', 'mia'].map((n) => `${n} | The guest is still there · Unit 102 | /?leasing=airbnb`));
  assert.deepEqual(await jobOf(p.rosa), []);
  await turnovers(today, msHere(today, '15:00'));
  assert.deepEqual(await jobOf(p.rosa), [], 'not sent again by itself');
  await as(p.manager);
  const u = (await ok('GET', '/airbnb')).units[0];
  assert.deepEqual([u.asks, (await ok('GET', `/work-orders/${w.id}`)).cancel_reason], [{ by: null }, 'The guest is still in it.']);
  await ok('POST', `/airbnb/units/${p.u2.id}/dirty`);
  assert.equal((await jobOf(p.rosa)).length, 1);
  // One that is no Airbnb cleaning has no guest in it.
  await as(p.manager);
  const plain = await ok('POST', '/work-orders', { area: 'Office', building_id: p.lake.id, category: 'Cleaning', detail: 'Floor' });
  await as(p.rosa);
  assert.equal((await call('POST', `/work-orders/${plain.id}/still`)).status, 409);
  assert.equal((await ok('GET', `/work-orders/${plain.id}`)).status, 'assigned');
});
