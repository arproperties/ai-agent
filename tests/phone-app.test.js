import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { authRoutes, requireUser } from '../server/auth.js';
import { createUser } from '../server/admin.js';
import { create } from '../server/properties.js';
import { buildingContext, buildingGate } from '../server/buildingAccess.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { crewRoutes } from '../server/crew.js';
import { createWorkOrder } from '../server/workOrders.js';
import { sendPush } from '../server/push.js';
import { canRing, notesFor, noteFor } from '../server/phones.js';
import { getAppRoutes, myPhoneRoutes, phoneRoutes } from '../server/phoneApp.js';
import { myLocationRoutes, onDuty, whereRoutes } from '../server/whereabouts.js';

// The installed app (server/phones.js, server/phoneApp.js): a phone's own key, what it may do and when it ends, what is
// kept of a closed app and when, and the notices it picks up. Over HTTP, in the order index.js has it.

webpush.sendNotification = async () => ({ statusCode: 201 });
const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
app.use('/api/phone', phoneRoutes);
app.use('/api/get', getAppRoutes);
app.use('/api', requireUser);
app.use('/api/my-location', myPhoneRoutes, myLocationRoutes);
app.use('/api', buildingContext, moduleGate, actionGate, buildingGate);
for (const r of [whereRoutes, crewRoutes]) app.use('/api/leasing', r);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
test.after(async () => { await new Promise((ok) => server.close(ok)); await closeDb(); });

const PASS = 'a good password';
const PINE = { latitude: 30.08, longitude: -94.1, accuracy: 12 };
const call = async (method, path, { body, cookie, key } = {}) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'x-phone-key': key } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], body: await r.json().catch(() => null) };
};
const signIn = async (email) => { const r = await call('POST', '/auth/login', { body: { email, password: PASS } }); assert.equal(r.status, 200, r.body?.error); return r.cookie; };
const keyFor = async (cookie, key) => (await call('POST', '/my-location/phone', { cookie, body: { kind: 'android', key } })).body.key;
const points = async (id) => (await db.prepare('SELECT count(*)::int AS n FROM staff_points WHERE user_id = ?').get(id)).n;
const hours = (from, to, on = true) => db.prepare("INSERT INTO lease_settings (key, value) VALUES ('whereabouts', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify({ on, from, to }));
const hourHere = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));

async function place() {
  await reset();
  await db.exec("DELETE FROM lease_settings WHERE key = 'whereabouts'");
  const co = await create('company', { name: 'Pine LLC' });
  const pine = await create('building', { name: 'Pine Hill' }, co.id);
  const unit = await create('unit', { unit_no: '101' }, pine.id);
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const make = async (name, works) => (await createUser({ id: boss, role: 'master' }, { name, email: `${name.toLowerCase()}@example.com`, password: PASS, works, building_ids: [pine.id] })).id;
  return { pine, unit, boss, rosa: await make('Rosa', 'cleaner'), mia: await make('Mia', 'manager') };
}

test('a phone gets a key by its sign-in, keeps it, and sends its place with it', async () => {
  const { rosa } = await place();
  await hours(0, 0);
  assert.equal((await call('POST', '/my-location/phone', { body: { kind: 'android' } })).status, 401, 'not without signing in');
  const cookie = await signIn('rosa@example.com');
  const key = await keyFor(cookie);
  assert.match(key, /^[\w-]{40,}$/);
  assert.equal(await keyFor(cookie, key), key, 'the same phone keeps its key');
  assert.deepEqual((await call('POST', '/phone/where', { key, body: PINE })).body, { ok: true, kept: true, every: 30 }, 'and when to say it again');
  assert.equal(await points(rosa), 1);
  assert.equal((await call('POST', '/phone/where', { key, body: { ...PINE, accuracy: null } })).status, 200, 'a phone that does not say how sure it is');
  assert.equal((await call('POST', '/phone/where', { key, body: { latitude: 200, longitude: 1, accuracy: 1 } })).status, 400);
  assert.equal((await call('POST', '/phone/where', { key: `${key}x`, body: PINE })).status, 401);
  assert.equal((await call('POST', '/phone/where', { cookie, body: PINE })).status, 401, 'the page signing in is not the key');
  assert.equal((await call('GET', '/leasing/crew/where', { key })).status, 401, 'the key opens nothing else');
  const stored = await db.prepare('SELECT key_hash FROM staff_phones').get();
  assert.notEqual(stored.key_hash, key, 'only its hash is kept');
});

test('the key ends with the sign-in, and with the account', async () => {
  const { rosa } = await place();
  await hours(0, 0);
  const [a, b] = [await signIn('rosa@example.com'), await signIn('rosa@example.com')];
  const [one, two] = [await keyFor(a), await keyFor(b)];
  await call('POST', '/auth/logout', { cookie: a });
  assert.equal((await call('POST', '/phone/where', { key: one, body: PINE })).status, 401, 'signed out');
  assert.equal((await call('POST', '/phone/where', { key: two, body: PINE })).status, 200, 'the other phone goes on');
  await db.prepare('UPDATE users SET disabled = TRUE WHERE id = ?').run(rosa).catch(() => db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(rosa));
  assert.equal((await call('POST', '/phone/where', { key: two, body: PINE })).status, 401, 'a closed account');
});

test('a closed app is followed in working hours only, or on a job they started', async () => {
  const { unit, rosa, boss, mia } = await place();
  const key = await keyFor(await signIn('rosa@example.com'));
  const h = hourHere();
  await hours((h + 2) % 24, (h + 4) % 24); // not now
  assert.deepEqual((await call('POST', '/phone/where', { key, body: PINE })).body, { ok: true, kept: false, every: 300 });
  assert.equal(await points(rosa), 0, 'nothing is written down');
  await hours(h, (h + 1) % 24);
  assert.equal(await onDuty(rosa), true, 'now');
  await hours((h + 23) % 24, (h + 1) % 24);
  assert.equal(await onDuty(rosa), true, 'also when the hours go past midnight');
  await hours((h + 2) % 24, (h + 4) % 24);
  const w = await createWorkOrder({ unit_id: unit.id, category: 'Cleaning', detail: 'Kitchen', assigned_user_id: rosa }, mia);
  await db.prepare("UPDATE lease_work_orders SET status = 'in_progress' WHERE id = ?").run(w.id);
  const started = (ago) => db.prepare("INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id, created_at) VALUES (?, 'status', 'Assigned → In progress', ?, ?)").run(w.id, rosa, Math.floor(Date.now() / 1000) - ago);
  await started(9 * 3600);
  assert.equal(await onDuty(rosa), false, 'a job left open since this morning is forgotten, not worked on');
  await started(1800);
  assert.equal((await call('POST', '/phone/where', { key, body: PINE })).body.kept, true, 'on a job in the evening');
  await hours(0, 0, false);
  assert.equal((await call('POST', '/phone/where', { key, body: PINE })).body.kept, false, 'switched off by the admin');
  await hours(0, 0);
  const master = await db.prepare('SELECT * FROM users WHERE id = ?').get(boss);
  assert.equal(master.role, 'master');
});

test('only the admin sets the hours, and the switch leaves them alone', async () => {
  await place();
  const mia = await signIn('mia@example.com');
  assert.equal((await call('POST', '/leasing/crew/where/switch', { cookie: mia, body: { from: 5, to: 22 } })).status, 403);
  await db.prepare("UPDATE users SET role = 'master' WHERE email = 'mia@example.com'").run();
  assert.deepEqual((await call('POST', '/leasing/crew/where/switch', { cookie: mia, body: { from: 6, to: 20 } })).body, { on: true, from: 6, to: 20 });
  assert.deepEqual((await call('POST', '/leasing/crew/where/switch', { cookie: mia, body: { on: false } })).body, { on: false, from: 6, to: 20 });
  assert.equal((await call('POST', '/leasing/crew/where/switch', { cookie: mia, body: { from: 25 } })).status, 400);
  assert.deepEqual((await call('GET', '/leasing/crew/where', { cookie: mia })).body.hours, [6, 20]);
});

test('notices wait for the app, once each, and a phone with it can ring', async () => {
  const { rosa } = await place();
  const mia = await signIn('mia@example.com');
  const cookie = await signIn('rosa@example.com');
  const key = await keyFor(cookie);
  const ringsNow = async () => (await call('GET', '/leasing/crew', { cookie: mia })).body.people?.find((p) => p.id === rosa)?.rings;
  assert.equal(await canRing(rosa), false, 'the app never asked yet');
  assert.equal(await ringsNow(), false);
  assert.deepEqual((await call('GET', '/phone/notes?after=0', { key })).body, { notes: [] });
  assert.equal(await canRing(rosa), true);
  assert.equal(await ringsNow(), true, 'and the manager sees it');
  assert.equal(await sendPush([rosa], { title: 'New job', body: '101', url: '/?leasing=work', tag: 'wo-1', loud: true }), 1);
  await sendPush([rosa], { title: 'New job, still waiting', body: '101', url: '/?leasing=work', tag: 'wo-1', loud: true });
  await sendPush([rosa], { title: 'A message', body: 'Hello', url: 'https://elsewhere.example' });
  const { notes } = (await call('GET', '/phone/notes?after=0', { key })).body;
  assert.deepEqual(notes.map((n) => [n.title, n.url, n.loud]), [['New job, still waiting', '/?leasing=work', true], ['A message', '/', false]]);
  assert.equal((await call('GET', '/phone/notes?after=0', { key })).body.notes.length, 2, 'still there until the phone says it has them');
  assert.deepEqual((await call('GET', `/phone/notes?after=${notes[1].id}`, { key })).body.notes, []);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM phone_notes').get()).n, 0);
  await noteFor([rosa], { title: 'Old', body: 'news' }, Math.floor(Date.now() / 1000) - 7200);
  const { phone } = await db.prepare('SELECT session_hash AS phone FROM staff_phones').get();
  assert.deepEqual(await notesFor(phone), [], 'an hour later it is no news');
  const board = (await call('GET', '/leasing/crew/where', { cookie: mia })).body.people.find((p) => p.id === rosa);
  assert.equal(board.app.kind, 'android', 'the manager sees who has the app');
});

// The iPhone's way: Traccar Client posts a form, and sends again for ever whatever is not a 2xx.
const form = async (o) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/phone/place`, { method: 'POST', body: new URLSearchParams(o) }); return { status: r.status, body: await r.json() }; };

test('an iPhone sends its place by the other app, at the time it was there', async () => {
  const { rosa } = await place();
  await hours(0, 0);
  const now = Math.floor(Date.now() / 1000);
  const mia = await signIn('mia@example.com');
  const cookie = await signIn('rosa@example.com');
  const { key } = (await call('POST', '/my-location/phone', { cookie, body: { kind: 'ios' } })).body;
  assert.equal((await call('GET', '/my-location/phone', { cookie })).body.heard, null, 'connected to nothing yet');
  const at = (ago, more = {}) => ({ id: key, lat: '30.08', lon: '-94.1', timestamp: String(now - ago), accuracy: '12.5', altitude: '9.1', speed: '0.0', batt: '80', charge: 'false', ...more });
  assert.deepEqual(await form(at(7200)), { status: 200, body: { ok: true, kept: true } }, 'kept on the phone while it had no signal');
  assert.deepEqual((await form(at(60))).body, { ok: true, kept: true });
  assert.deepEqual((await form(at(3600))).body, { ok: true, kept: false }, 'older than what is known');
  assert.deepEqual((await db.prepare('SELECT at::float8 AS at, until::float8 AS until, accuracy::float8 AS accuracy FROM staff_points WHERE user_id = ? ORDER BY at').all(rosa)).map((p) => [p.at, p.until, Math.round(p.accuracy)]), [[now - 7200, now - 7200, 13], [now - 60, now - 60, 13]]);
  for (const odd of [{ id: key, notificationToken: 'abc' }, { id: key, timestamp: String(now) }, at(0, { lat: 'x' }), at(0, { lat: '95' }), at(20 * 3600), { ...at(0), id: 'nobody' }, {}])
    assert.deepEqual(await form(odd), { status: 200, body: { ok: true, kept: false } });
  assert.equal(await points(rosa), 2);
  const mine = (await call('GET', '/my-location/phone', { cookie })).body;
  assert.ok(mine.now - mine.heard < 5, 'the page can say that it works');
  assert.deepEqual(mine.hours, [0, 0]);
  const b = (await call('GET', '/leasing/crew/where', { cookie: mia })).body.people.find((p) => p.id === rosa);
  assert.equal(b.app.kind, 'ios');
  assert.equal(await canRing(rosa), false, 'it does not ring: that is the browser\'s part');
  assert.equal(await sendPush([rosa], { title: 'New job', body: '101', url: '/', loud: true }), 0, 'and nothing waits where nobody picks it up');
});

test('an iPhone is kept to the working hours too, by the time it was there', async () => {
  const { rosa } = await place();
  const h = hourHere();
  const { key } = (await call('POST', '/my-location/phone', { cookie: await signIn('rosa@example.com'), body: { kind: 'ios' } })).body;
  const now = Math.floor(Date.now() / 1000);
  const send = async (ago) => (await form({ id: key, lat: '30.08', lon: '-94.1', timestamp: String(now - ago), accuracy: '10' })).body.kept;
  await hours((h + 1) % 24, (h + 2) % 24);
  assert.equal(await send(0), false);
  await hours((h + 22) % 24, (h + 23) % 24); // it was two hours ago
  assert.equal(await send(0), false);
  assert.equal(await send(2 * 3600), true);
  assert.equal(await points(rosa), 1);
});

test('an iPhone stays connected over a new sign-in, and is then theirs who signed in', async () => {
  const { rosa, mia } = await place();
  await hours(0, 0);
  const send = async (key) => (await form({ id: key, lat: '30.08', lon: '-94.1', accuracy: '10' })).body.kept;
  const give = async (cookie, key) => (await call('POST', '/my-location/phone', { cookie, body: { kind: 'ios', key } })).body.key;
  const a = await signIn('rosa@example.com');
  const key = await give(a);
  await call('POST', '/auth/logout', { cookie: a });
  assert.equal(await send(key), false, 'signed out: nothing is kept');
  const b = await signIn('rosa@example.com');
  assert.equal(await give(b, key), key);
  assert.equal(await send(key), true);
  const c = await signIn('mia@example.com');
  assert.equal(await give(c, key), key, 'somebody else on the same phone, and the first sign-in is still there');
  assert.equal(await send(key), true);
  assert.deepEqual([await points(rosa), await points(mia)], [1, 1]);
  assert.notEqual(await give(c, 'short'), 'short', 'only a key as we make them');
});

test('the Android app is there for anybody, or says it is not', async () => {
  await place();
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/get/jnrpro.apk`);
  assert.ok([200, 404].includes(r.status));
  if (r.status === 200) assert.equal(r.headers.get('content-type'), 'application/vnd.android.package-archive');
  const there = r.status === 200;
  const [rosa, mia] = [await signIn('rosa@example.com'), await signIn('mia@example.com')];
  for (const cookie of [rosa, mia]) assert.partialDeepStrictEqual((await call('GET', '/my-location/phone', { cookie })).body, { must: true, android: there, hours: [8, 17] });
  await db.prepare("UPDATE users SET role = 'master' WHERE email = 'mia@example.com'").run();
  assert.partialDeepStrictEqual((await call('GET', '/my-location/phone', { cookie: mia })).body, { must: false, android: there }, 'an admin needs no app');
  assert.equal((await call('GET', '/my-location/phone')).status, 401);
});
