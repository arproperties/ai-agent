import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { buildingContext, buildingGate } from '../server/buildingAccess.js';
import { holders, moduleGate, userModules } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { createUser, listUsers } from '../server/admin.js';
import { create } from '../server/properties.js';
import { createBooking } from '../server/leasing.js';
import { createWorkOrder, getWorkOrder, ringCrew, RINGS, workOrderRoutes } from '../server/workOrders.js';
import { saveSubscription } from '../server/push.js';
import { saveDevice } from '../server/tenantApp.js';
import { repair, reportRepair } from '../server/portal.js';

// A maintenance account (users.job): the work orders of its property go to it by itself, it sees only those, and as it
// takes one, says it is on the way, starts and finishes it, the tenant and the office are told on their phones. Over
// HTTP, behind the same gates as index.js: whose properties, which modules, which actions.

const posted = []; // nothing reaches Apple or Google: what would have been sent is written down
webpush.sendNotification = async (sub, payload) => { posted.push({ to: sub.endpoint.split('/').pop(), ...JSON.parse(payload) }); return { statusCode: 201 }; };
const phone = (n) => ({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });
const heard = async () => { await new Promise((r) => setTimeout(r, 250)); return posted.splice(0); }; // the tenant's is not waited for
const to = (got) => got.map((x) => x.to).sort();

let user = null;
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext);
app.use('/api', moduleGate);
app.use('/api', actionGate);
app.use('/api', buildingGate);
app.use('/api/leasing', workOrderRoutes);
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
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const photo = () => { const f = new FormData(); f.append('files', new Blob([PNG], { type: 'image/png' }), 'ac.png'); return f; };

// Pine Hill has Ann in 101 and an empty 102, its manager Mia and its maintenance man Victor. Oak Court has Pat.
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
  await createBooking({ unit_id: u1.id, start_date: '2026-01-01', end_date: '2029-12-31', rent_amount: 1000, status: 'confirmed',
    tenant: { full_name: 'Ann Lee', email: 'ann@example.com', phone: '409-555-0101' } }, boss);
  const person = async (name, works, b) => (await createUser(master, { name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, password: 'a good password', works, building_ids: [b.id] })).id;
  const manager = await person('Mia Manager', 'manager', lake);
  const vic = await person('Victor Ruiz', 'maintenance', lake);
  const pat = await person('Pat Fixer', 'maintenance', oak);
  for (const [id, n] of [[boss, 'boss'], [manager, 'mia'], [vic, 'vic'], [pat, 'pat']]) await saveSubscription(id, phone(n), 'phone');
  const tenantId = (await db.prepare("SELECT id FROM lease_tenants WHERE full_name = 'Ann Lee'").get()).id;
  const account = await db.prepare("INSERT INTO portal_accounts (tenant_id, email, status) VALUES (?, 'ann@example.com', 'active') RETURNING id").run(tenantId);
  await saveDevice(account.id, phone('ann'), 'iPhone');
  return { boss, master, manager, vic, pat, lake, oak, u1, u2, u9, account: { id: account.id, tenant_id: tenantId, full_name: 'Ann Lee' } };
}

test('a maintenance account sees only Work orders, and of them only its own; a new one goes to it by itself', async () => {
  const p = await place();
  assert.deepEqual(await userModules({ id: p.vic, role: 'user' }), ['chats', 'workorders']);
  assert.equal((await listUsers()).find((u) => u.id === p.vic).job, 'maintenance');
  assert.equal((await holders('workorders')).has(p.vic), false, 'not told of every repair of the property');

  await as(p.manager);
  const a = (await call('POST', '/work-orders', { unit_id: p.u1.id, category: 'Plumbing', detail: 'The kitchen tap leaks' })).body;
  assert.deepEqual([a.assigned_user_id, a.assigned_to, a.status, a.stage], [p.vic, 'Victor Ruiz', 'assigned', 'assigned']);
  const got = await heard();
  assert.deepEqual(to(got), ['vic']);
  assert.match(got[0].title, /^New job: Plumbing · Unit 101$/);
  const vendor = (await call('POST', '/work-orders', { unit_id: p.u2.id, detail: 'Paint the hall', assigned_to: 'ABC Painters' })).body;
  assert.equal(vendor.assigned_user_id, null, 'a name typed in is nobody’s account');
  const cleaning = await createWorkOrder({ unit_id: p.u2.id, category: 'Cleaning', detail: 'Airbnb guest left', auto_assign: false }, null);
  assert.equal(cleaning.assigned_user_id, null, 'an Airbnb cleaning is the cleaner’s');
  await as(p.boss);
  const oak = (await call('POST', '/work-orders', { unit_id: p.u9.id, detail: 'The door sticks' })).body;
  assert.equal(oak.assigned_user_id, p.pat, 'each property’s own maintenance');
  await heard();

  await as(p.vic);
  assert.deepEqual((await call('GET', '/work-orders?status=active')).body.work_orders.map((w) => w.id), [a.id]);
  for (const w of [vendor, cleaning, oak]) assert.equal((await call('GET', `/work-orders/${w.id}`)).status, 404);
  assert.equal((await call('GET', '/tenants')).status, 403, 'no other screen');
  const found = (await call('POST', '/work-orders', { unit_id: p.u2.id, category: 'Electrical', detail: 'Hall light flickers, found on a visit' })).body;
  assert.deepEqual([found.assigned_user_id, found.stage], [p.vic, 'accepted'], 'what they find themselves is theirs, and taken');
  assert.equal((await call('POST', '/work-orders', { unit_id: p.u9.id, detail: 'Not my property' })).status, 404);

  await as(p.boss);
  const fresh = (await call('POST', '/work-orders', { unit_id: p.u1.id, detail: 'Raised by mistake' })).body;
  assert.equal(fresh.assigned_user_id, p.vic);
  assert.equal((await call('DELETE', `/work-orders/${fresh.id}`)).status, 200, 'nobody took it yet, so it can still be deleted');
});

test('they accept, are on the way, start, add a photo and a note, and finish; the tenant and the office hear each step', async () => {
  const p = await place();
  await as(p.manager);
  const w = (await call('POST', '/work-orders', { unit_id: p.u1.id, category: 'AC', detail: 'Not cooling' })).body;
  await heard();

  await as(p.vic);
  let r = await call('POST', `/work-orders/${w.id}/accept`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.stage, 'accepted');
  let got = await heard();
  assert.deepEqual(to(got), ['ann', 'boss', 'mia']);
  assert.match(got.find((x) => x.to === 'ann').body, /^Victor from maintenance has your ac request WO-\d{4}-\d{4}\.$/);
  assert.match(got.find((x) => x.to === 'mia').title, /^Accepted · WO-/);

  assert.equal((await call('POST', `/work-orders/${w.id}/coming`, { minutes: 7 })).status, 400);
  r = await call('POST', `/work-orders/${w.id}/coming`, { minutes: 15 });
  assert.deepEqual([r.body.stage, r.body.coming_minutes], ['coming', 15]);
  got = await heard();
  assert.equal(got.find((x) => x.to === 'ann').title, 'Maintenance is on the way');
  assert.match(got.find((x) => x.to === 'ann').body, /^Victor is on the way to your apartment for your ac request WO-\d{4}-\d{4}: about 15 minutes\.$/);
  assert.match(got.find((x) => x.to === 'mia').body, /^Victor is on the way to unit 101, The Gates at Pine Hill: about 15 minutes\.$/);

  const seen = await repair(p.account, w.id); // what Ann's portal shows
  assert.deepEqual([seen.status_name, seen.technician, seen.coming.minutes], ['On the way', 'Victor', 15]);
  assert.ok(seen.history.some((h) => h.text === 'Victor from maintenance accepted your request'));
  assert.ok(seen.history.some((h) => h.text === 'Your technician is on the way, about 15 minutes'));

  r = await call('PUT', `/work-orders/${w.id}`, { status: 'in_progress' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.stage, 'in_progress');
  assert.equal((await call('POST', `/work-orders/${w.id}/files`, photo())).status, 200);
  assert.equal((await call('POST', `/work-orders/${w.id}/notes`, { note: 'The filter was blocked' })).status, 200);
  for (const body of [{ status: 'closed' }, { status: 'cancelled', cancel_reason: 'No' }, { detail: 'Something else' }, { assigned_to: 'Somebody' }, { reopen: true }]) {
    assert.equal((await call('PUT', `/work-orders/${w.id}`, body)).status, 403, JSON.stringify(body));
  }
  await heard();
  r = await call('PUT', `/work-orders/${w.id}`, { status: 'done', resolution: 'Cleaned the filter' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  got = await heard();
  assert.deepEqual(to(got), ['ann', 'boss', 'mia']);
  assert.match(got.find((x) => x.to === 'mia').title, /^Done · WO-/);
  assert.equal(got.find((x) => x.to === 'ann').title, 'Repair done');

  await as(p.manager);
  const done = (await call('GET', `/work-orders/${w.id}`)).body;
  assert.deepEqual(done.files.map((f) => f.file_name), ['ac.png']);
  assert.deepEqual(done.events.map((e) => e.kind), ['created', 'assigned', 'accepted', 'coming', 'status', 'file_added', 'note', 'status']);
  assert.equal((await call('PUT', `/work-orders/${w.id}`, { status: 'closed' })).status, 200, 'the manager checks it and closes it');
});

test('one who cannot take a job gives it back; the office is told and gives it to somebody else', async () => {
  const p = await place();
  const ray = (await createUser(p.master, { name: 'Ray Ortiz', email: 'ray@example.com', password: 'a good password', works: 'maintenance', building_ids: [p.lake.id] })).id;
  await saveSubscription(ray, phone('ray'), 'phone');
  await as(p.manager);
  const w1 = (await call('POST', '/work-orders', { unit_id: p.u1.id, detail: 'Leak under the sink' })).body;
  const w2 = (await call('POST', '/work-orders', { unit_id: p.u2.id, detail: 'Broken blind' })).body;
  assert.deepEqual([w1.assigned_user_id, w2.assigned_user_id], [p.vic, ray], 'to the one with the fewest open jobs');
  await heard();

  await as(ray);
  assert.equal((await call('POST', `/work-orders/${w1.id}/accept`)).status, 404, 'not his: not even seen');
  await as(p.vic);
  assert.equal((await call('POST', `/work-orders/${w1.id}/decline`, { why: 'Off sick today' })).status, 200);
  const got = await heard();
  assert.deepEqual(to(got), ['boss', 'mia']);
  assert.match(got[0].body, /^Victor Ruiz cannot take the repair in unit 101, The Gates at Pine Hill: Off sick today\. Give it to somebody else\.$/);
  assert.equal((await call('GET', `/work-orders/${w1.id}`)).status, 404, 'no longer his');

  await as(p.manager);
  const back = (await call('GET', `/work-orders/${w1.id}`)).body;
  assert.deepEqual([back.status, back.assigned_user_id, back.assigned_to], ['open', null, null]);
  assert.deepEqual((await call('GET', `/work-orders/crew?unit_id=${p.u1.id}`)).body.map((c) => [c.name, c.open_jobs]), [['Ray Ortiz', 1], ['Victor Ruiz', 0]]);
  const r = await call('PUT', `/work-orders/${w1.id}`, { assigned_user_id: ray }); // filling in who, where there is nobody: a manager who may add does it
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.assigned_to, 'Ray Ortiz');
  assert.deepEqual(to(await heard()), ['ray']);

  await as(p.boss);
  assert.equal((await call('PUT', `/work-orders/${w2.id}`, { assigned_user_id: p.pat })).status, 400, 'Pat works at Oak Court');
  await as(ray);
  assert.equal((await call('PUT', `/work-orders/${w2.id}`, { status: 'in_progress' })).status, 200);
  assert.equal((await call('POST', `/work-orders/${w2.id}/decline`, {})).status, 409, 'once started it is not given back');
  assert.equal((await getWorkOrder(w2.id)).stage, 'in_progress');
});

test('a repair the tenant sends from the portal goes to maintenance too, and an urgent one tells them as such', async () => {
  const p = await place();
  const sent = await reportRepair(p.account, { detail: 'Water on the floor', urgent: true, category: 'Plumbing' });
  assert.equal((await getWorkOrder(sent.id)).assigned_user_id, p.vic);
  const got = await heard();
  assert.deepEqual(got.filter((x) => x.to === 'vic').map((x) => x.title), ['Urgent job: Plumbing · Unit 101']);
  assert.ok(got.some((x) => x.to === 'mia'), 'the office hears of it as before');
});

test('a new job keeps ringing their phone until they accept it, and then the office is told', async () => {
  const p = await place();
  await as(p.manager);
  const w = (await call('POST', '/work-orders', { unit_id: p.u1.id, category: 'AC', detail: 'Not cooling' })).body;
  const first = await heard();
  assert.equal(first[0].loud, true, 'stays on the screen and buzzes hard');
  const noon = Date.UTC(2026, 11, 22, 18, 0) / 1000; // 12 noon in Texas
  await db.prepare('UPDATE lease_work_orders SET rung_at = ? WHERE id = ?').run(noon, w.id);

  assert.equal(await ringCrew(noon + 4 * 60), 0, 'not before five minutes');
  assert.equal(await ringCrew(noon + 5 * 60), 1);
  let got = await heard();
  assert.deepEqual(to(got), ['vic']);
  assert.match(got[0].title, /^Waiting for you · New job: AC · Unit 101$/);
  assert.match(got[0].body, /^Not accepted yet\. /);
  assert.equal(await ringCrew(noon + 6 * 60), 0, 'five minutes after the last ring, not the first');

  const night = Date.UTC(2026, 11, 23, 8, 0) / 1000; // 2 in the morning in Texas
  assert.equal(await ringCrew(night), 0, 'a normal job does not ring at night');
  await db.prepare("UPDATE lease_work_orders SET priority = 'urgent' WHERE id = ?").run(w.id);
  assert.equal(await ringCrew(night), 1, 'an urgent one does');
  await heard();

  await db.prepare('UPDATE lease_work_orders SET rings = ?, rung_at = ? WHERE id = ?').run(RINGS, noon, w.id);
  assert.equal(await ringCrew(noon + 2 * 60), 1);
  got = await heard();
  assert.deepEqual(to(got), ['boss', 'mia'], 'after the last ring the office is told, not him again');
  assert.match(got[0].body, /^Victor Ruiz has not accepted the ac job in unit 101, The Gates at Pine Hill, yet\./);
  assert.equal(await ringCrew(noon + 60 * 60), 0, 'once');

  await db.prepare('UPDATE lease_work_orders SET rings = 1, rung_at = ? WHERE id = ?').run(noon, w.id);
  await as(p.vic);
  assert.equal((await call('POST', `/work-orders/${w.id}/accept`)).status, 200);
  await heard();
  assert.equal(await ringCrew(noon + 60 * 60), 0, 'accepted: quiet');
});

const wants = (o, withPhoto = true) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); if (withPhoto) f.append('photo', new Blob([PNG], { type: 'image/png' }), 'part.png'); return f; };

test('they ask for a material with a photo, its name and its number; the manager is told, answers, and they hear it', async () => {
  const p = await place();
  await as(p.manager);
  const w = (await call('POST', '/work-orders', { unit_id: p.u1.id, category: 'AC', detail: 'Not cooling' })).body;
  await as(p.vic);
  await call('POST', `/work-orders/${w.id}/accept`);
  await heard();

  let r = await call('POST', `/work-orders/${w.id}/materials`, wants({ name: 'Capacitor', qty: '2', model_no: '45/5 MFD', note: 'Round one' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [m] = r.body.materials;
  assert.deepEqual([m.name, m.qty, m.model_no, m.note, m.status, m.has_photo, m.asked_by_name], ['Capacitor', 2, '45/5 MFD', 'Round one', 'asked', true, 'Victor Ruiz']);
  assert.equal('file_path' in m, false);
  let got = await heard();
  assert.deepEqual(to(got), ['boss', 'mia'], 'the office, never the tenant');
  assert.match(got[0].title, /^Material needed · Unit 101$/);
  assert.match(got[0].body, /^Victor needs 2 × Capacitor, no\. 45\/5 MFD for the ac job WO-\d{4}-\d{4}, The Gates at Pine Hill\.$/);
  for (const bad of [{ name: ' ' }, { name: 'Tape', qty: '0' }, { name: 'Tape', qty: '1.5' }, { name: 'Tape', qty: 'two' }]) assert.equal((await call('POST', `/work-orders/${w.id}/materials`, wants(bad, false))).status, 400, JSON.stringify(bad));
  const doc = wants({ name: 'Tape' }, false); doc.append('photo', new Blob(['x'], { type: 'application/pdf' }), 'x.pdf');
  assert.equal((await call('POST', `/work-orders/${w.id}/materials`, doc)).status, 400, 'a photo is a photo');
  assert.equal((await call('POST', `/work-orders/materials/${m.id}`, { status: 'ordered' })).status, 403, 'the office answers, not they themselves');

  await as(p.manager); // who may add, and neither edit nor delete
  assert.deepEqual((await call('GET', '/work-orders/materials')).body.map((x) => [x.name, x.ref, x.unit_no]), [['Capacitor', w.ref, '101']]);
  assert.equal((await call('GET', '/work-orders?status=active')).body.work_orders[0].materials_asked, 1);
  const pic = await fetch(`${base}/work-orders/materials/${m.id}/file`);
  assert.deepEqual([pic.status, pic.headers.get('content-type')], [200, 'image/png']);
  r = await call('POST', `/work-orders/materials/${m.id}`, { status: 'ordered', answer: 'Comes Thursday' });
  assert.deepEqual([r.body.materials[0].status, r.body.materials[0].answer], ['ordered', 'Comes Thursday']);
  got = await heard();
  assert.deepEqual(to(got), ['vic']);
  assert.deepEqual([got[0].title, /^2 × Capacitor, no\. 45\/5 MFD · Unit 101 · WO-\d{4}-\d{4}\. Comes Thursday$/.test(got[0].body)], ['Ordered: Capacitor', true]);
  assert.equal((await call('POST', `/work-orders/materials/${m.id}`, { status: 'ready' })).body.materials[0].status, 'ready');
  assert.deepEqual((await call('GET', '/work-orders/materials')).body, [], 'nothing left to get');
  await heard();

  await as(p.vic);
  const tape = (await call('POST', `/work-orders/${w.id}/materials`, wants({ name: 'Tape' }, false))).body.materials[1];
  assert.deepEqual([tape.qty, tape.has_photo], [1, false], 'one, and no photo needed');
  assert.equal((await call('POST', `/work-orders/materials/${tape.id}`, { status: 'cancelled' })).body.materials[1].status, 'cancelled');
  assert.equal((await call('POST', `/work-orders/materials/${m.id}`, { status: 'cancelled' })).status, 409, 'too late: it was answered');

  await as(p.pat); // another property's maintenance
  assert.deepEqual((await call('GET', '/work-orders/materials')).body, []);
  assert.equal((await call('GET', `/work-orders/materials/${m.id}/file`)).status, 404);
  assert.equal((await call('POST', `/work-orders/materials/${m.id}`, { status: 'cancelled' })).status, 404);
  assert.equal((await call('POST', `/work-orders/${w.id}/materials`, wants({ name: 'Tape' }, false))).status, 404);

  const seen = await repair(p.account, w.id); // the tenant reads nothing of it
  assert.doesNotMatch(JSON.stringify(seen), /Capacitor|Tape/);

  await as(p.vic);
  assert.equal((await call('PUT', `/work-orders/${w.id}`, { status: 'done', resolution: 'New capacitor' })).status, 200);
  assert.deepEqual((await call('GET', '/work-orders?status=todo')).body.work_orders, [], 'done is no longer to do');
  assert.equal((await call('POST', `/work-orders/${w.id}/materials`, wants({ name: 'Tape' }, false))).status, 409);
});
