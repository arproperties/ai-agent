// The units let by the night (server/airbnb.js): their names, clean or dirty, closed nights, and the calendar the sites read.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addUnit, airbnbRoutes, board, cleaned, closeNights, feed, history, hold, markBack, needsCleaning, openNights, saidClean, setCleaner, startCleaning, stayFeedRoutes, toLongTerm, turnovers, unitNamed, updateUnit } from '../server/airbnb.js';
import { addLink, addStay, parseIcs, useGet } from '../server/stays.js';
import { availability, overview } from '../server/leasing.js';
import { unitStates } from '../server/waitlist.js';
import { getWorkOrder, updateWorkOrder } from '../server/workOrders.js';
import { msHere } from '../server/leasingRegion.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';
import { attachActivityTriggers } from '../server/activityCapture.js';

await attachActivityTriggers();
process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const T = '2026-12-17';
const at = (d, t) => msHere(d, t);

async function place() {
  await reset();
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const c = await create('company', { name: 'Example Homes LLC' });
  const [a, b] = [await create('building', { name: 'Oak - 1' }, c.id), await create('building', { name: 'Elm - 1' }, c.id)];
  const u = async (n, x) => (await create('unit', { unit_no: n }, x.id)).id;
  return { master: { id: master, role: 'master' }, a, b, u1: await u('101', a), u2: await u('102', a), e1: await u('201', b) };
}
const lease = async (unit, name, start, end, by) => db.prepare(`INSERT INTO lease_bookings (unit_id, tenant_id, type, start_date, end_date, rent_amount, rent_period, payment_frequency, status, created_by)
  VALUES (?, ?, 'lease', ?, ?, 1000, 'month', 'monthly', 'confirmed', ?) RETURNING id`).run(unit, (await db.prepare('INSERT INTO lease_tenants (full_name) VALUES (?) RETURNING id').get(name)).id, start, end, by);
const see = async (p, today, time) => Object.fromEntries((await board(p.master, today, at(today, time))).units.map((x) => [x.unit_no, x]));

test('an Airbnb unit has its own name there, and is not offered for a lease until it is changed back', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1, name: ' The  Blue Door 1101 ', cleaner: 'Ana' }, p.master.id, T);
  await assert.rejects(() => addUnit({ unit_id: p.u1 }, p.master.id, T), /already an Airbnb unit/);
  await assert.rejects(() => addUnit({ unit_id: p.u2, name: 'the blue door 1101' }, p.master.id, T), /already has this name/);
  assert.equal((await see(p, T, '12:00'))['101'].name, 'The Blue Door 1101');
  const free = async () => (await availability(p.a.id, '2027-01-01', '2027-12-31', T)).map((u) => [u.unit_no, u.free, u.airbnb]);
  assert.deepEqual(await free(), [['101', false, true], ['102', true, false]]);
  assert.deepEqual((await unitStates(T)).map((u) => [u.unit_no, u.state]), [['201', 'free'], ['101', 'blocked'], ['102', 'free']]);
  const o = (await overview({}, T)).units;
  assert.deepEqual([o.total, o.vacant, o.airbnb], [3, 2, 1]);
  await addStay({ unit_id: p.u1, start: '2027-01-02', end: '2027-01-05', site: 'Airbnb' }, p.master.id);
  await assert.rejects(() => toLongTerm(p.u1, {}, T), /1 guest stay is still booked in The Blue Door 1101, the last one until 01\/05\/2027/);
  await toLongTerm(p.u1, { sure: true }, T);
  assert.deepEqual((await free())[0], ['101', true, false]);
  const b = await board(p.master, T, at(T, '12:00'));
  assert.deepEqual([b.units.length, b.long_term.map((u) => u.name)], [0, ['The Blue Door 1101']]);
  await addUnit({ unit_id: p.u1 }, p.master.id, T);
  const back = (await see(p, T, '12:00'))['101'];
  assert.deepEqual([back.name, back.cleaner], ['The Blue Door 1101', 'Ana'], 'it comes back as it was');
  await updateUnit(p.u1, { name: 'The Red Door', cleaner: '' });
  assert.deepEqual([(await see(p, T, '12:00'))['101'].name, await unitNamed('Reservation at THE RED  DOOR for 3 nights'), await unitNamed('another place')], ['The Red Door', p.u1, null]);
});

test('a guest leaves: dirty from checkout, with a work order, until somebody cleans it', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1, name: 'The Blue Door', cleaner: 'Ana' }, p.master.id, '2026-12-01');
  await addUnit({ unit_id: p.u2, name: 'The Green Door' }, p.master.id, T);
  await addStay({ unit_id: p.u1, start: '2026-12-14', end: T, guest: 'Sam Doe', site: 'Airbnb' }, p.master.id);
  await addStay({ unit_id: p.u1, start: T, end: '2026-12-20', site: 'Airbnb' }, p.master.id);
  await addStay({ unit_id: p.u2, start: '2026-12-10', end: T, site: 'Airbnb' }, p.master.id);
  assert.equal((await see(p, '2026-12-16', '12:00'))['101'].state, 'guest');
  assert.equal((await see(p, '2026-12-16', '12:00'))['102'].state, 'guest');
  assert.equal(await turnovers('2026-12-16'), 0, 'nobody has left yet');
  assert.equal(await turnovers(T), 1, 'the second became an Airbnb unit today: what was before is not asked about');
  assert.equal(await turnovers(T), 0, 'once');
  let u = (await see(p, T, '09:00'))['101'];
  assert.deepEqual([u.state, u.leaves_today, u.arrives_today], ['guest', true, true], 'not dirty before checkout');
  u = (await see(p, T, '11:30'))['101'];
  assert.deepEqual([u.state, u.cleaning.assigned_to], ['dirty', 'Ana']);
  const w = await getWorkOrder(u.cleaning.work_order.id, T);
  assert.deepEqual([w.category, w.status, w.scheduled_on, w.priority], ['Cleaning', 'assigned', T, 'urgent']);
  assert.match(w.detail, /The Blue Door.*next guest arrives the same day/);
  await startCleaning(u.cleaning.id, p.master.id, at(T, '12:00'));
  assert.deepEqual([(await see(p, T, '12:30'))['101'].state, (await getWorkOrder(w.id, T)).status], ['cleaning', 'in_progress']);
  await cleaned(u.cleaning.id, { note: 'New towels needed' }, p.master.id, at(T, '13:00'));
  u = (await see(p, T, '13:30'))['101'];
  assert.deepEqual([u.state, u.cleaned.cleaner, u.cleaned.note, (await getWorkOrder(w.id, T)).status], ['guest', 'Ana', 'New towels needed', 'done']);
  await assert.rejects(() => cleaned(u.open_cleaning ?? 1, {}, p.master.id), /already clean/);
  assert.deepEqual((await history({ from: T, to: T }, T)).rows.map((r) => [r.unit_no, r.name, r.cleaner, r.marked_by]), [['101', 'The Blue Door', 'Ana', 'Master']]);
});

test('finishing the work order is the same as tapping clean, and opening it again is dirty again', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1 }, p.master.id, '2026-12-01');
  assert.equal((await see(p, T, '12:00'))['101'].state, 'unknown', 'nobody has said yet');
  await saidClean(p.u1, {}, p.master.id, T, at(T, '08:00'));
  assert.equal((await see(p, T, '12:00'))['101'].state, 'ready');
  await needsCleaning(p.u1, { why: 'Paint on the floor' }, p.master.id, T, at(T, '09:00'));
  let u = (await see(p, T, '12:00'))['101'];
  assert.deepEqual([u.state, u.cleaning.why], ['dirty', 'Paint on the floor']);
  const id = u.cleaning.work_order.id;
  await updateWorkOrder(id, { assigned_to: 'Ben' }, p.master.id);
  await updateWorkOrder(id, { status: 'done', resolution: 'Mopped' }, p.master.id);
  u = (await see(p, T, '12:00'))['101'];
  assert.deepEqual([u.state, u.cleaned.cleaner, u.cleaned.note], ['ready', 'Ben', 'Mopped']);
  await updateWorkOrder(id, { reopen: true }, p.master.id);
  assert.notEqual((await see(p, T, '12:00'))['101'].state, 'ready');
  await updateWorkOrder(id, { status: 'cancelled', cancel_reason: 'Twice' }, p.master.id);
  u = (await see(p, T, '12:00'))['101'];
  assert.equal(u.cleaning.work_order, null, 'still dirty, with no work order');
  await db.prepare('DELETE FROM airbnb_cleanings').run();
  await needsCleaning(p.u1, {}, p.master.id, T, at(T, '09:00'));
  await db.prepare('DELETE FROM lease_work_orders').run();
  assert.equal((await see(p, T, '12:00'))['101'].state, 'dirty', 'a work order that was deleted breaks nothing');
});

test('who cleaned it is put right afterwards, on its finished work order too, and nothing else changes', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1, name: 'Oak one' }, p.master.id, T);
  await needsCleaning(p.u1, {}, p.master.id, T, at(T, '09:00'));
  const open = (await see(p, T, '10:00'))['101'];
  await assert.rejects(() => setCleaner(open.cleaning.id, { cleaner: 'Ana' }, p.master.id), /not clean yet/);
  await cleaned(open.cleaning.id, { note: 'All fine' }, p.master.id, at(T, '11:00'));
  const was = (await see(p, T, '12:00'))['101'];
  assert.deepEqual([was.state, was.cleaned.cleaner], ['ready', 'Master'], 'nobody was named: whoever saved it');
  const ana = await makeUser('Ana');
  await db.prepare("UPDATE users SET job = 'cleaner' WHERE id = ?").run(ana);
  await assert.rejects(() => setCleaner(was.cleaned.id, { cleaner: '  ' }, p.master.id), /Write who cleaned it/);
  await setCleaner(was.cleaned.id, { cleaner: ' Ana ' }, p.master.id);
  const now = (await see(p, T, '12:00'))['101'];
  assert.deepEqual([now.state, now.cleaned], ['ready', { ...was.cleaned, cleaner: 'Ana' }], 'the time and the note stay');
  const w = await getWorkOrder(open.cleaning.work_order.id, T);
  assert.deepEqual([w.status, w.assigned_to, w.assigned_user_id], ['done', 'Ana', ana]);
  assert.equal((await history({}, T)).rows.length, 1, 'it is the same cleaning, not one more');
  await setCleaner(was.cleaned.id, { cleaner: 'Bea' }, p.master.id);
  const other = await getWorkOrder(w.id, T);
  assert.deepEqual([other.assigned_to, other.assigned_user_id], ['Bea', null], 'a name with no account');
});

test('a stay made longer, or cancelled, takes its cleaning back', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1 }, p.master.id, '2026-12-01');
  const s = await addStay({ unit_id: p.u1, start: '2026-12-14', end: T, site: 'Airbnb' }, p.master.id);
  await turnovers(T);
  const wo = (await db.prepare('SELECT work_order_id AS id FROM airbnb_cleanings').get()).id;
  await db.prepare("UPDATE stays SET end_date = '2026-12-19' WHERE id = ?").run(s.id);
  assert.equal(await turnovers(T), 0);
  assert.deepEqual([(await see(p, T, '12:00'))['101'].state, (await getWorkOrder(wo, T)).status], ['guest', 'cancelled']);
  assert.equal(await turnovers('2026-12-19'), 1);
  // a lease that ended leaves one to clean too, and not before it is over
  await addUnit({ unit_id: p.u2 }, p.master.id, '2026-12-01');
  await lease(p.u2, 'Lee Roe', '2026-10-01', T, p.master.id);
  assert.deepEqual([(await see(p, T, '12:00'))['102'].state, await turnovers(T)], ['leased', 0]);
  assert.equal(await turnovers('2026-12-18'), 1);
  assert.equal((await see(p, '2026-12-18', '12:00'))['102'].state, 'dirty');
});

test('nights are closed and opened, never over a guest; the link for the sites tells no names', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1 }, p.master.id, T);
  await addStay({ unit_id: p.u1, start: '2099-01-02', end: '2099-01-05', guest: 'Sam Doe', site: 'Vrbo' }, p.master.id);
  await addStay({ unit_id: p.u1, start: '2099-02-02', end: '2099-02-05', guest: 'Pat Poe', site: 'Airbnb' }, p.master.id);
  await lease(p.u1, 'Lee Roe', '2099-03-01', '2099-03-31', p.master.id);
  await assert.rejects(() => closeNights(p.u1, { start: '2099-01-04', end: '2099-01-08' }, p.master.id), /A guest is booked from 01\/02\/2099/);
  await assert.rejects(() => closeNights(p.u1, { start: '2099-01-08', end: '2099-01-08' }, p.master.id), /after the first night/);
  await closeNights(p.u1, { start: '2099-01-05', end: '2099-01-08', note: 'New floor' }, p.master.id);
  const { share_token: key } = await db.prepare('SELECT share_token FROM airbnb_units').get();
  const file = await feed(key, 'airbnb.ics', T);
  assert.ok(!/Sam|Pat|Lee|floor/i.test(file), 'no names, no notes');
  assert.deepEqual(parseIcs(file, 'Airbnb').map((e) => [e.start, e.end, e.blocked]), [['2099-01-02', '2099-01-05', true], ['2099-01-05', '2099-01-08', true], ['2099-03-01', '2099-04-01', true]], 'Airbnb’s own booking is not told back to Airbnb');
  assert.equal(parseIcs(await feed(key, 'vrbo.ics', T), 'Vrbo').length, 3);
  assert.deepEqual([await feed('x'.repeat(32), 'airbnb.ics', T), await feed(key, 'else.ics', T)], [null, null]);
  const u = (await see(p, '2099-01-06', '12:00'))['101'];
  assert.deepEqual([u.state, u.closed[0].note, u.closed[0].ours], ['closed', 'New floor', true]);
  await openNights(u.closed[0].id);
  assert.equal(parseIcs(await feed(key, 'airbnb.ics', T)).length, 2);
  await toLongTerm(p.u1, { sure: true }, T);
  assert.deepEqual(parseIcs(await feed(key, 'airbnb.ics', T)).map((e) => [e.start, e.end]), [[T, '2028-12-16']], 'long-term: every night is taken');
});

test('somebody pays by the week or the month: off Airbnb until it is marked back, and cleaned then', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1, name: 'The Blue Door' }, p.master.id, '2026-12-01');
  await addUnit({ unit_id: p.u2 }, p.master.id, '2026-12-01');
  await assert.rejects(() => hold(p.u1, { kind: 'forever' }, T), /by the week, or by the month/);
  await hold(p.u1, { kind: 'weekly', who: 'Lee Roe', note: '$300' }, T);
  await hold(p.u2, { kind: 'guest' }, T);
  let b = await see(p, T, '12:00');
  assert.deepEqual([b['101'].state, b['101'].held.kind, b['101'].held.who, b['102'].state], ['rented', 'weekly', 'Lee Roe', 'guest']);
  const { share_token: key } = await db.prepare('SELECT share_token FROM airbnb_units WHERE unit_id = ?').get(p.u1);
  assert.deepEqual(parseIcs(await feed(key, 'airbnb.ics', T)).map((e) => [e.start, e.end]), [[T, '2028-12-16']], 'every night is taken');
  // a lease that runs out meanwhile changes nothing: they may still be there
  await lease(p.u1, 'Lee Roe', '2026-10-01', '2026-12-18', p.master.id);
  assert.equal(await turnovers('2026-12-19'), 0);
  assert.equal((await see(p, '2026-12-19', '12:00'))['101'].state, 'rented');
  // a guest whose real booking ends is cleaned after, as any other
  await addStay({ unit_id: p.u2, start: '2026-12-15', end: '2026-12-19', site: 'Airbnb' }, p.master.id);
  assert.equal(await turnovers('2026-12-19'), 1);
  assert.deepEqual(await markBack(p.u1, p.master.id, '2026-12-20', at('2026-12-20', '10:00')), { ok: true, lease: null });
  b = await see(p, '2026-12-20', '12:00');
  assert.deepEqual([b['101'].state, b['101'].held, b['101'].cleaning.why, !!b['101'].cleaning.work_order], ['dirty', null, 'They moved out', true]);
  assert.equal(parseIcs(await feed(key, 'airbnb.ics', '2026-12-20', at('2026-12-20', '12:00'))).length, 1, 'taken until it is clean');
  await cleaned(b['101'].cleaning.id, {}, p.master.id, at('2026-12-20', '13:00'));
  assert.equal(parseIcs(await feed(key, 'airbnb.ics', '2026-12-20', at('2026-12-20', '14:00'))).length, 0, 'open again');
  assert.equal(await turnovers('2026-12-20'), 0, 'one cleaning, not two');
  await assert.rejects(() => markBack(p.u1, p.master.id, '2026-12-20'), /already back/);
  await markBack(p.u2, p.master.id, '2026-12-20', at('2026-12-20', '10:00'));
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM airbnb_cleanings WHERE unit_id = ?').get(p.u2)).n), 1);
  await hold(p.u1, { kind: 'monthly' }, '2026-12-21');
  await lease(p.u1, 'Pat Poe', '2026-12-21', '2027-01-31', p.master.id);
  assert.equal((await markBack(p.u1, p.master.id, '2026-12-22')).lease, '2027-01-31', 'a lease that still has it is told');
});

test('each property sees and changes only its own units; a cleaner sees no names; the link needs nobody signed in', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1, name: 'Oak one' }, p.master.id, '2026-12-01');
  await addUnit({ unit_id: p.e1, name: 'Elm one' }, p.master.id, '2026-12-01');
  const now = new Date().toISOString().slice(0, 10);
  const far = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
  const was = new Date(Date.now() - 5 * 86400_000).toISOString().slice(0, 10);
  await addStay({ unit_id: p.u1, start: was, end: far, guest: 'Sam Doe', site: 'Airbnb' }, p.master.id);
  const mail = await db.prepare("INSERT INTO stays (site, code, guest, start_date, end_date) VALUES ('Airbnb', 'HMZZZZZZZZ', 'Kim Coe', ?, ?) RETURNING id").run(now, far);
  let caller = { id: await makeUser('Oak office'), role: 'user' };
  await giveModules(caller.id, 'airbnb');
  await giveActions(caller.id, 'add');
  await setBuildingAccess(caller.id, { limited: true, building_ids: [p.a.id] }, p.master.id);
  const app = express();
  app.use(express.json());
  app.use('/api/stays', stayFeedRoutes);
  app.use('/api', (req, res, next) => { req.user = caller; next(); });
  for (const step of [buildingContext, moduleGate, actionGate, buildingGate]) app.use('/api', step);
  app.use('/api/leasing', airbnbRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  try {
    const seen = await (await call('GET', '/leasing/airbnb')).json();
    assert.deepEqual(seen.units.map((u) => [u.name, u.stay.guest, 'share_token' in u]), [['Oak one', 'Guest', false]]);
    assert.ok(!JSON.stringify(seen).includes('Elm') && !JSON.stringify(seen).includes('Kim'));
    assert.equal((await call('POST', `/leasing/airbnb/units/${p.u1}/dirty`)).status, 200);
    assert.equal((await call('GET', '/leasing/airbnb/count')).status, 200);
    const other = await db.prepare('INSERT INTO airbnb_cleanings (unit_id, due_on, dirty_at) VALUES (?, ?, 0) RETURNING id').run(p.e1, now);
    for (const [m, path, body] of [['POST', `/leasing/airbnb/units/${p.e1}/dirty`], ['PUT', `/leasing/airbnb/units/${p.e1}`, { name: 'x' }], ['POST', `/leasing/airbnb/cleanings/${other.id}/done`], ['POST', '/leasing/airbnb/units', { unit_id: p.e1 }], ['POST', `/leasing/airbnb/nights/${mail.id}/open`]]) {
      assert.ok([400, 403, 404].includes((await call(m, path, body)).status), `${m} ${path}`);
    }
    assert.equal((await call('POST', `/leasing/airbnb/units/${p.u1}/longterm`, { sure: true })).status, 403, 'that is an edit');
    const mine = await db.prepare('INSERT INTO airbnb_cleanings (unit_id, due_on, dirty_at, cleaned_at) VALUES (?, ?, 0, 1) RETURNING id').run(p.u1, now);
    assert.equal((await call('PUT', `/leasing/airbnb/cleanings/${mine.id}`, { cleaner: 'Ana' })).status, 403, 'who cleaned it is an edit too');
    await giveActions(caller.id, 'add', 'edit');
    assert.equal((await call('PUT', `/leasing/airbnb/cleanings/${mine.id}`, { cleaner: 'Ana' })).status, 200);
    assert.ok([403, 404].includes((await call('PUT', `/leasing/airbnb/cleanings/${other.id}`, { cleaner: 'Ana' })).status), 'never another property’s');
    const { share_token } = await db.prepare('SELECT share_token FROM airbnb_units WHERE unit_id = ?').get(p.u1);
    caller = { id: await makeUser('Nobody'), role: 'user' };
    assert.equal((await call('GET', '/leasing/airbnb')).status, 403);
    const r = await call('GET', `/stays/${share_token}/airbnb.ics`);
    assert.deepEqual([r.status, r.headers.get('content-type')], [200, 'text/calendar; charset=utf-8']);
    assert.equal((await call('GET', '/stays/nothing/airbnb.ics')).status, 404);
    caller = p.master;
    assert.equal((await (await call('GET', '/leasing/airbnb')).json()).units.length, 2, 'the admin sees every property’s');
    // the key to the calendar is never kept in the activity log
    assert.ok(Number((await db.prepare("SELECT count(*) AS n FROM activity_log WHERE table_name = 'airbnb_units'").get()).n) > 0);
    assert.equal(Number((await db.prepare("SELECT count(*) AS n FROM activity_log WHERE new::text LIKE ?").get(`%${share_token}%`)).n), 0);
  } finally { await new Promise((ok) => server.close(ok)); }
});

test('Airbnb’s closed nights that copy ours are not a second one, and a listing read for a unit shows on the board', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1 }, p.master.id, T);
  await closeNights(p.u1, { start: '2026-12-20', end: '2026-12-22' }, p.master.id);
  const back = useGet(async () => 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261220\r\nDTEND;VALUE=DATE:20261222\r\nSUMMARY:Airbnb (Not available)\r\nUID:z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  try {
    await addLink({ unit_id: p.u1, url: 'https://www.airbnb.com/calendar/ical/9.ics?s=made-up' }, p.master.id, T);
    const u = (await see(p, T, '12:00'))['101'];
    assert.deepEqual([u.closed.length, u.closed[0].ours, u.links.map((l) => [l.site, l.ok])], [1, true, [['Airbnb', true]]]);
  } finally { back(); }
});
