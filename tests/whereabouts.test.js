import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { buildingContext, buildingGate } from '../server/buildingAccess.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { createUser } from '../server/admin.js';
import { create } from '../server/properties.js';
import { crewRoutes } from '../server/crew.js';
import { createWorkOrder } from '../server/workOrders.js';
import { findSpots, forget, GAP, hear, KEEP_DAYS, meters, myLocationRoutes, story, useLookup, wasThere, whereRoutes } from '../server/whereabouts.js';

// Where the staff are (server/whereabouts.js): who has to share it, who sees whom, how long at each place, and whether
// they were at the property for a job. Over HTTP, behind the same gates as index.js.

let user = null;
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api/my-location', myLocationRoutes);
app.use('/api', buildingContext, moduleGate, actionGate, buildingGate);
for (const r of [whereRoutes, crewRoutes]) app.use('/api/leasing', r);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
test.after(async () => { await new Promise((ok) => server.close(ok)); await closeDb(); });
const as = async (id) => { user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id); };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[1]}: ${r.body?.error}`); return r.body; };

const PINE = { lat: 30.08, lng: -94.1 };
const OAK = { lat: 29.98, lng: -93.95 };
const near = (p, m) => ({ lat: p.lat + m / 111_195, lng: p.lng });
const now = () => Math.floor(Date.now() / 1000);

async function place() {
  await reset();
  await db.exec("DELETE FROM lease_settings WHERE key = 'whereabouts'");
  useLookup(null);
  const co = await create('company', { name: 'Pine LLC' });
  const pine = await create('building', { name: 'Pine Hill' }, co.id);
  const oak = await create('building', { name: 'Oak Court' }, co.id);
  await db.prepare("UPDATE prop_buildings SET address = '1 Pine St', city = 'Beaumont', emirate = 'TX', zip = '77701' WHERE id = ?").run(pine.id);
  await db.prepare("UPDATE prop_buildings SET address = '9 Oak St', city = 'Port Neches', emirate = 'TX', zip = '77651' WHERE id = ?").run(oak.id);
  const unit = await create('unit', { unit_no: '101' }, pine.id);
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const make = async (name, works, b) => (await createUser({ id: boss, role: 'master' }, { name, email: `${name.toLowerCase()}@example.com`, password: 'a good password', works, building_ids: [b.id] })).id;
  const rosa = await make('Rosa', 'cleaner', pine);
  const olga = await make('Olga', 'cleaner', oak);
  const mia = await make('Mia', 'manager', pine);
  return { pine, oak, unit, boss, rosa, olga, mia };
}

test('stays, ways and the time the app was closed', () => {
  const spots = [{ id: 1, name: '', property: 'Pine Hill', building_id: 1, building_ids: [1], ...PINE, radius: 200 }];
  const at = (p, from, to) => ({ ...p, accuracy: 10, at: from * 60, until: to * 60 });
  const parts = story([at(PINE, 0, 20), at(near(PINE, 120), 20, 60), at(near(PINE, 2000), 64, 64), at(near(PINE, 4000), 68, 68), at(OAK, 80, 95), at(OAK, 125, 130)], spots);
  assert.deepEqual(parts.map((x) => [x.kind, x.from / 60, x.to / 60, x.spot?.property]), [['stay', 0, 60, 'Pine Hill'], ['move', 60, 80, undefined], ['stay', 80, 130, undefined]]);
  assert.equal(parts[2].unseen, 30 * 60, 'the app was closed for half an hour of it');
  assert.ok(parts[1].miles > 10);
  // Out for four minutes and back: one stay.
  assert.equal(story([at(PINE, 0, 20), at(near(PINE, 900), 22, 22), at(PINE, 25, 40)], spots).length, 1);
  assert.deepEqual(story([], spots), []);
});

test('at the property for the job, or not, or not known', () => {
  const spots = [{ id: 1, name: '', building_id: 1, building_ids: [1, 2], ...PINE, radius: 200 }, { id: 2, name: 'Office', building_id: 1, building_ids: [1, 2], ...near(PINE, 35), radius: 30 }];
  const pts = [{ ...PINE, accuracy: 10, at: 1000, until: 4000 }, { ...near(PINE, 5000), accuracy: 10, at: 5000, until: 6000 }];
  assert.equal(wasThere({ building_id: 2, started_at: 1200, finished_at: 3000 }, pts, spots).there, true);
  const far = wasThere({ building_id: 1, started_at: 1200, finished_at: 5500 }, pts, spots);
  assert.deepEqual([far.there, far.start.there, far.end.there, far.end.miles], [false, true, false, 3.1]);
  assert.equal(wasThere({ building_id: 1, started_at: 20000, finished_at: null }, pts, spots).there, null, 'the phone said nothing then');
  assert.equal(wasThere({ building_id: 7, started_at: 1200 }, pts, spots).there, null, 'the property is not on the map');
  assert.equal(wasThere({ building_id: 1, area: 'office', started_at: 1200 }, pts, spots).there, true, 'at the property is at the property, wherever in it the office is');
  assert.equal(wasThere({ building_id: 1, area: 'office', started_at: 1200 }, [{ ...near(PINE, 190), accuracy: 5, at: 1000, until: 4000 }], spots).there, true);
});

test('everybody but the admins has to share; switched off, nothing is kept', async () => {
  const { boss, rosa, mia } = await place();
  await as(boss); assert.equal((await ok('GET', '/my-location')).must, false);
  await as(mia); assert.equal((await ok('GET', '/my-location')).must, true);
  assert.equal((await call('POST', '/leasing/crew/where/switch', { on: false })).status, 403, 'only the admin switches it');
  await as(rosa); assert.equal((await ok('GET', '/my-location')).must, true);
  assert.equal((await call('PUT', '/my-location', { lat: 200, lng: 0, accuracy: 1 })).status, 400);
  assert.equal((await call('PUT', '/my-location', { lat: '30', lng: 0, accuracy: 1 })).status, 400);
  await ok('PUT', '/my-location', { ...PINE, accuracy: 12 });
  await as(boss); await ok('POST', '/leasing/crew/where/switch', { on: false });
  await as(rosa); assert.equal((await ok('GET', '/my-location')).must, false);
  await ok('PUT', '/my-location', { ...OAK, accuracy: 12 });
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM staff_points').get()).n, 1);
});

test('standing still is one row that goes on; moving, or coming back after a while, is another; motion is added up', async () => {
  const { rosa } = await place();
  const t = now() - 3600;
  await hear(rosa, { ...PINE, accuracy: 20, moved: 30, felt: 60 }, t);
  await hear(rosa, { ...near(PINE, 12), accuracy: 8, moved: 10, felt: 60 }, t + 60);
  await hear(rosa, { ...near(PINE, 12), accuracy: 30, moved: 900, felt: 60 }, t + 120);
  await hear(rosa, { ...near(PINE, 400), accuracy: 8 }, t + 180);
  await hear(rosa, { ...near(PINE, 400), accuracy: 8 }, t + 180 + GAP + 60);
  await hear(rosa, { ...PINE, accuracy: 3000 }, t + 1000); // too rough to say where
  const rows = await db.prepare('SELECT until - at AS s, accuracy, moved, felt FROM staff_points ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [Number(r.s), r.accuracy, r.moved, r.felt]), [[120, 8, 100, 180], [0, 8, 0, 0], [0, 8, 0, 0]]);
  assert.ok(meters(PINE, OAK) > 15000);
  await hear(rosa, { state: 'off' });
  const l = await db.prepare('SELECT state, lat FROM staff_locations').get();
  assert.deepEqual([l.state, l.lat], ['off', PINE.lat], 'where they were last stays');
  await forget();
  assert.equal((await db.prepare('SELECT lat FROM staff_locations').get()).lat, PINE.lat, 'not old yet');
  const later = now() + KEEP_DAYS * 86400 + 2000;
  await hear(rosa, { state: 'off' }, later - 60); // the phone still says no: the old place goes all the same
  await forget(later);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM staff_points').get()).n, 0);
  assert.deepEqual({ ...(await db.prepare('SELECT state, lat, lng, at FROM staff_locations').get()) }, { state: 'off', lat: null, lng: null, at: null });
  await forget(later + KEEP_DAYS * 86400);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM staff_locations').get()).n, 0, 'nothing is left of somebody not heard since');
});

test('the policy the app stores read says what is really kept, in both languages', () => {
  const page = readFileSync(new URL('../client/public/staff-privacy.html', import.meta.url), 'utf8');
  for (const said of [`${KEEP_DAYS} days`, `${KEEP_DAYS} días`, 'also when the app is closed or not in use', 'también cuando la app está cerrada o no se usa']) assert.ok(page.includes(said), said);
  const guide = readFileSync(new URL('../client/public/phone.html', import.meta.url), 'utf8');
  assert.equal(guide.split('href="/staff-privacy.html').length, 3, 'the guide leads to it, in both');
});

test('who sees whom, and what they see', async () => {
  const { pine, oak, unit, boss, rosa, olga, mia } = await place();
  await as(mia); await ok('POST', '/leasing/crew/where/spot', { building_id: pine.id, ...PINE });
  assert.equal((await call('POST', '/leasing/crew/where/spot', { building_id: oak.id, ...OAK })).status, 404, 'not another property');
  const t = now() - 1500;
  for (let s = 0; s <= 1500; s += 60) await hear(rosa, { ...PINE, accuracy: 10, moved: 5, felt: 60 }, t + s);
  await hear(olga, { ...OAK, accuracy: 10 }); await hear(mia, { ...PINE, accuracy: 10 });
  const w = await createWorkOrder({ unit_id: unit.id, category: 'Cleaning', detail: 'Clean it', assigned_user_id: rosa }, mia);
  for (const [d, s] of [['Assigned → In progress', 100], ['In progress → Done: Cleaned', 1400]]) await db.prepare("INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id, created_at) VALUES (?, 'status', ?, ?, ?)").run(w.id, d, rosa, t + s);
  await db.prepare("UPDATE lease_work_orders SET status = 'done', done_on = current_date WHERE id = ?").run(w.id);

  let d = await ok('GET', '/leasing/crew/where');
  assert.deepEqual([d.people.map((p) => p.name), d.may_switch, d.properties.map((p) => p.name)], [['Rosa'], false, ['Pine Hill']]);
  const [r] = d.people;
  assert.deepEqual([r.live, r.here.place, r.here.at_property], [true, 'Pine Hill', true]);
  assert.ok(r.here.to - r.here.from >= 1500);
  assert.ok(now() - r.moved_at < 120);
  const day = await ok('GET', `/leasing/crew/where/${rosa}`);
  assert.deepEqual([day.jobs.length, day.jobs[0].there, day.parts.at(-1).place], [1, true, 'Pine Hill']);
  assert.equal((await call('GET', `/leasing/crew/where/${olga}`)).status, 404, 'somebody of another property');
  assert.equal((await call('GET', `/leasing/crew/where/${mia}`)).status, 404, 'not themselves');
  assert.equal((await call('GET', `/leasing/crew/where/${rosa}?day=soon`)).status, 400);
  const crew = await ok('GET', '/leasing/crew');
  assert.deepEqual([crew.people[0].where.here.place, crew.check[0].was.there], ['Pine Hill', true]);

  await as(boss);
  d = await ok('GET', '/leasing/crew/where');
  assert.deepEqual([d.people.map((p) => p.name).sort(), d.may_switch], [['Mia', 'Olga', 'Rosa'], true]);
  await as(rosa);
  assert.equal((await call('GET', '/leasing/crew/where')).status, 403);
  assert.equal((await call('GET', `/leasing/crew/where/${olga}`)).status, 403);
});

test('a property is looked up from its address once, and what was set by hand stays', async () => {
  const { pine, oak } = await place();
  const asked = [];
  useLookup(async (line) => { asked.push(line); return /Pine/.test(line) ? PINE : null; });
  await findSpots(); await findSpots();
  assert.deepEqual(asked, ['1 Pine St, Beaumont, TX 77701', '9 Oak St, Port Neches, TX 77651']);
  const spots = await db.prepare('SELECT building_id, how, lat FROM prop_spots ORDER BY building_id').all();
  assert.deepEqual(spots.map((s) => [s.building_id, s.how, s.lat]), [[pine.id, 'address', PINE.lat], [oak.id, 'none', null]]);
  await findSpots(now() + 8 * 86400);
  assert.equal(asked.length, 3, 'the one nobody knew is tried again after a week');
});
