// A whole property is one choice, not building by building: ?place_id= on every list and report (server/buildingAccess.js),
// and what is about a whole one: an expense, a monthly bill, a note on the calendar, a notice to the tenants.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { actorContext } from '../server/activityCapture.js';
import { buildingContext, buildingGate, placeScope, setBuildingAccess } from '../server/buildingAccess.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { create } from '../server/properties.js';
import { addSite } from '../server/sites.js';
import { createBooking, leasingRoutes } from '../server/leasing.js';
import { calendarRoutes } from '../server/calendar.js';
import { workOrderRoutes, createWorkOrder } from '../server/workOrders.js';
import { prospectRoutes, addProspect } from '../server/prospects.js';
import { portalStaffRoutes } from '../server/portal.js';
import { reportRoutes } from '../server/leasingReports.js';
import { expenseRoutes, runRepeats } from '../server/expenses.js';
import { todayHere } from '../server/leasingRegion.js';
import { tagsOf } from '../client/src/lib/placeTags.js';
import { askFor, askText, isPicked, pickedOf } from '../client/src/lib/picked.js';

let caller = null;
const app = express();
app.use(express.json());
app.use('/api', (req, res, next) => { req.user = caller; next(); });
for (const step of [actorContext, buildingContext, moduleGate, actionGate, buildingGate, placeScope]) app.use('/api', step);
app.use('/api/leasing/reports', reportRoutes);
for (const r of [workOrderRoutes, calendarRoutes, prospectRoutes, portalStaffRoutes, leasingRoutes]) app.use('/api/leasing', r);
app.use('/api/accounts', expenseRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
test.after(async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); await closeDb(); });

const ask = async (method, path, body, at) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { ...(body && { 'content-type': 'application/json' }), ...(at && { cookie: `jnr_at=${at}` }) }, body: body && JSON.stringify(body) });
  const json = await r.json();
  return { status: r.status, json };
};
const get = async (path, at) => { const r = await ask('GET', path, null, at); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json).slice(0, 200)}`); return r.json; };
const today = todayHere();
const year = Number(today.slice(0, 4));

/** Two properties: The Gates with two buildings, Oak Court with two. A lease in each building; a manager of The Gates; a repair person of both. */
async function two() {
  await reset();
  const boss = { id: await makeUser('Boss'), role: 'master' };
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss.id);
  for (const [kind, id, name, type] of [['Account', 'B1', 'Operating', 'Bank'], ['Account', 'E1', 'Repairs', 'Expense'], ['Vendor', 'V1', 'Plumber', null]]) await db.prepare('INSERT INTO qb_lists (kind, list_id, name, full_name, type) VALUES (?, ?, ?, ?, ?)').run(kind, id, name, name, type);
  const site = async (name, city) => {
    const id = await addSite({ name, phone: '7135550142', email: 'office@example.com', address: '77 Oak Rd', city, state: 'tx', zip: '77002', company: `${name} LLC`, flood_zone: false, flooded_recently: false, open: false,
      buildings: [{ name: `${name} - 10`, units: '101-102' }, { name: `${name} - 2`, units: '101-102' }] }, boss.id);
    const buildings = (await db.prepare('SELECT id, name FROM prop_buildings WHERE place_id = ? ORDER BY id').all(id)).map((b) => b.id);
    const units = [];
    for (const b of buildings) units.push((await db.prepare("SELECT id FROM prop_units WHERE building_id = ? AND unit_no = '101'").get(b)).id);
    for (const [n, u] of units.entries()) await createBooking({ unit_id: u, start_date: `${year}-01-01`, end_date: `${year}-12-31`, rent_amount: 1000, status: 'confirmed', tenant: { full_name: `${name} Tenant ${n + 1}`, phone: `71355501${u % 90 + 10}` } }, boss.id);
    return { id, name, buildings, units };
  };
  const gates = await site('The Gates', 'Sour Lake');
  const oak = await site('Oak Court', 'Houston');
  const manager = { id: await makeUser('Mia Manager'), role: 'user' };
  await giveModules(manager.id, 'overview', 'leasing', 'tenants', 'prospects', 'workorders', 'reports', 'accounts', 'portal', 'calendar');
  await giveActions(manager.id, 'add', 'edit', 'delete');
  await setBuildingAccess(manager.id, { limited: true, building_ids: gates.buildings, whole: false });
  const fixer = { id: await makeUser('Sam Fixer'), role: 'user' };
  await db.prepare("UPDATE users SET job = 'maintenance' WHERE id = ?").run(fixer.id);
  await giveModules(fixer.id, 'workorders');
  caller = boss;
  return { boss, manager, fixer, gates, oak };
}

test('what there is to pick: every property with its buildings, and only theirs', async () => {
  const { manager, gates, oak } = await two();
  const all = await get('/leasing/places/buildings');
  assert.deepEqual(all.places.map((p) => [p.name, p.buildings.map((b) => b.name)]), [['Oak Court', ['Oak Court - 2', 'Oak Court - 10']], ['The Gates', ['The Gates - 2', 'The Gates - 10']]]);
  assert.deepEqual(all.loose, []);
  caller = manager;
  assert.deepEqual((await get('/leasing/places/buildings')).places.map((p) => p.id), [gates.id]);
  assert.deepEqual((await get('/leasing/places/buildings', oak.id)).places.map((p) => p.id), [gates.id], 'one that is not theirs changes nothing');
});

test('a list, a report and the calendar for a whole property', async () => {
  const { boss, manager, gates, oak } = await two();
  const tenants = (r) => r.map((b) => b.building_id).sort((a, b) => a - b);
  assert.equal((await get('/leasing/bookings')).length, 4);
  assert.deepEqual(tenants(await get(`/leasing/bookings?place_id=${gates.id}`)), gates.buildings);
  assert.deepEqual(tenants(await get(`/leasing/bookings?place_id=${oak.id}`, gates.id)), oak.buildings, 'what is asked goes before the one picked in the menu');
  assert.deepEqual(tenants(await get(`/leasing/bookings?building_id=${gates.buildings[1]}`)), [gates.buildings[1]]);
  assert.deepEqual(await get('/leasing/bookings?place_id=99999'), [], 'one that is gone has nothing');

  const roll = await get(`/leasing/reports/rent-roll?place_id=${gates.id}`);
  assert.equal(roll.rows.length, 4, 'both units of both buildings');
  assert.ok(roll.rows.every((r) => /^The Gates/.test(r.building)));
  assert.match(JSON.stringify(roll), /The Gates(?! -)/, 'the report says which property it is of');
  assert.equal((await get('/leasing/reports/rent-roll')).rows.length, 8);
  assert.equal((await get(`/leasing/reports/rent-roll?building_id=${gates.buildings[0]}`)).rows.length, 2);
  assert.equal((await get(`/leasing/overview?place_id=${gates.id}`)).filters.buildings.length, 2);

  await addProspect({ full_name: 'Gwen Gates', phone: '7135550111', building_id: gates.buildings[0] }, boss.id);
  await addProspect({ full_name: 'Olga Oak', phone: '7135550112', building_id: oak.buildings[0] }, boss.id);
  await addProspect({ full_name: 'Nora Nowhere', phone: '7135550113' }, boss.id);
  const names = async (q) => { const r = await get(`/leasing/prospects${q}`); return (r.rows || r).map((p) => p.full_name).sort(); };
  assert.deepEqual(await names(`?place_id=${gates.id}`), ['Gwen Gates'], 'not the one who asked about no property');
  assert.deepEqual(await names(`?building_id=${oak.buildings[0]}`), ['Olga Oak']);
  assert.equal((await names('')).length, 3);

  const month = `/leasing/calendar?from=${year}-12-01&to=${year}-12-31`;
  const all = (await get(month)).items;
  assert.deepEqual([...new Set(all.map((i) => i.place))].filter(Boolean).sort((a, b) => a - b), [gates.id, oak.id], 'everything on the calendar says which property it is at');
  const here = (await get(`${month}&place_id=${gates.id}`)).items;
  assert.ok(here.length && here.every((i) => i.place === gates.id));

  // Somebody who works at one property gets nothing of another, however it is asked.
  caller = manager;
  assert.deepEqual(tenants(await get('/leasing/bookings')), gates.buildings);
  for (const path of ['/leasing/bookings', '/leasing/reports/rent-roll', '/leasing/overview', month]) {
    const r = await ask('GET', `${path}${path.includes('?') ? '&' : '?'}place_id=${oak.id}`);
    assert.equal(r.status, 404, path);
    assert.ok(!/Oak/.test(JSON.stringify(r.json)), path);
  }
});

test('a repair person sees only their own jobs, with a property picked too', async () => {
  const { boss, fixer, gates } = await two();
  await createWorkOrder({ unit_id: gates.units[0], detail: 'Their leak', assigned_user_id: fixer.id }, boss.id);
  const other = await createWorkOrder({ unit_id: gates.units[1], detail: 'Not their door' }, boss.id);
  await db.prepare('UPDATE lease_work_orders SET assigned_user_id = NULL WHERE id = ?').run(other.id);
  const jobs = async (...a) => { const r = await get(...a); return r.work_orders.map((w) => w.detail).sort(); };
  assert.deepEqual(await jobs(`/leasing/work-orders?place_id=${gates.id}`), ['Not their door', 'Their leak']);
  caller = fixer;
  assert.deepEqual(await jobs('/leasing/work-orders'), ['Their leak']);
  assert.deepEqual(await jobs('/leasing/work-orders', gates.id), ['Their leak']);
  assert.deepEqual(await jobs(`/leasing/work-orders?place_id=${gates.id}`), ['Their leak']);
});

test('an expense and a monthly bill for a whole property', async () => {
  const { manager, gates, oak } = await two();
  const bill = (memo, amount, at) => ({ paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo, lines: [{ account_list_id: 'E1', amount }], ...at });
  const add = async (...a) => { const r = await ask('POST', '/accounts/expenses', bill(...a)); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };
  const whole = await add('Pool of the Gates', 100, { place_id: gates.id });
  assert.deepEqual([whole.place_id, whole.building_id, whole.building], [gates.id, null, 'The Gates']);
  await add('Door of Gates 10', 20, { building_id: gates.buildings[0], place_id: oak.id }); // a building says it all
  await add('Oak roof', 7, { place_id: oak.id });
  await add('Office paper', 3, {});
  const memos = async (path) => { const r = await get(path); return (r.rows || r).map((e) => e.memo).sort(); };
  assert.deepEqual(await memos(`/accounts/expenses?place_id=${gates.id}`), ['Door of Gates 10', 'Pool of the Gates']);
  assert.deepEqual(await memos(`/accounts/expenses?building_id=${gates.buildings[0]}`), ['Door of Gates 10']);
  assert.equal((await memos('/accounts/expenses')).length, 4);
  const spent = async (q) => (await get(`/leasing/reports/expenses?from=${year - 1}-01-01${q}`)).total.amount;
  assert.deepEqual([await spent(''), await spent(`&place_id=${gates.id}`), await spent(`&place_id=${oak.id}`), await spent(`&building_id=${gates.buildings[0]}`)], [130, 120, 7, 20]);

  caller = manager;
  assert.deepEqual(await memos('/accounts/expenses'), ['Door of Gates 10', 'Pool of the Gates'], 'the manager of it sees what is for all of it');
  assert.equal((await ask('GET', `/accounts/expenses/${whole.id}`)).status, 200);
  assert.equal((await ask('POST', '/accounts/expenses', bill('Not theirs', 1, { place_id: oak.id }))).status, 404);

  const monthly = await ask('POST', '/accounts/repeats', { vendor_name: 'Plumber', pay_from: 'B1', account_list_id: 'E1', amount: 45, day: 1, memo: 'Trash', place_id: gates.id });
  assert.equal(monthly.status, 200, JSON.stringify(monthly.json));
  assert.deepEqual((await get('/accounts/repeats')).map((r) => [r.memo, r.building, r.place_id, 'of_place' in r]), [['Trash', 'The Gates', gates.id, false]]);
  await runRepeats(`${year + 1}-02-01`);
  const made = (await get('/accounts/expenses')).filter((e) => e.memo === 'Trash');
  assert.ok(made.length && made.every((e) => e.place_id === gates.id && e.building === 'The Gates'), 'what it makes is for the property too');
});

test('a note on the calendar, and a notice, for a whole property', async () => {
  const { boss, manager, gates, oak } = await two();
  const note = async (title, at) => { const r = await ask('POST', '/leasing/calendar/notes', { title, date: today, ...at }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };
  const pool = await note('Pool is painted', { place_id: gates.id });
  await note('Oak gate is fixed', { place_id: oak.id });
  await note('Call the bank', {});
  const seen = async () => (await get(`/leasing/calendar?from=${today}&to=${today}`)).items.filter((i) => i.kind === 'note').map((i) => [i.title, i.place, i.building]).sort();
  assert.deepEqual(await seen(), [['Call the bank', null, null], ['Oak gate is fixed', oak.id, 'Oak Court'], ['Pool is painted', gates.id, 'The Gates']]);
  caller = manager;
  assert.deepEqual(await seen(), [['Pool is painted', gates.id, 'The Gates']]);
  assert.equal((await ask('POST', '/leasing/calendar/notes', { title: 'x', date: today, place_id: oak.id })).status, 404);
  const moved = await ask('PUT', `/leasing/calendar/notes/${pool.id}`, { title: 'Pool is painted', date: today, building_id: gates.buildings[0], place_id: '' });
  assert.deepEqual([moved.json.building_id, moved.json.whole_place], [gates.buildings[0], null], 'one building of it instead');

  const send = (body) => ask('POST', '/leasing/portal/announcements', { title: 'Water off', body: 'Tuesday', ...body });
  assert.equal((await send({ place_id: oak.id })).status, 404);
  caller = boss;
  assert.equal((await send({ place_id: gates.id, building_id: gates.buildings[0] })).status, 400);
  const sent = await send({ place_id: gates.id });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));
  assert.equal(sent.json.places, 'The Gates', 'said as the property, not as its buildings');
  assert.deepEqual((await db.prepare('SELECT building_ids FROM portal_announcements WHERE id = ?').get(sent.json.id)).building_ids, gates.buildings);
});

test('what is picked, as the screens ask for it', () => {
  assert.deepEqual([askFor(''), askFor('p:3'), askFor('17')], [{}, { place_id: '3' }, { building_id: '17' }]);
  assert.deepEqual([askText(''), askText('p:3'), askText('17')], ['', '&place_id=3', '&building_id=17']);
  const spots = { places: [{ id: 3, name: 'Gates', buildings: [{ id: 17, name: 'A' }, { id: 18, name: 'B' }] }], loose: [{ id: 30, name: 'Shed' }] };
  assert.equal(pickedOf('', spots), null);
  assert.deepEqual(['p:3', '18', '30', 'p:9'].map((v) => pickedOf(v, spots).map((b) => b.id)), [[17, 18], [18], [30], []]);
  assert.deepEqual([isPicked('', spots)(99), isPicked('p:3', spots)(18), isPicked('p:3', spots)('17'), isPicked('p:3', spots)(30), isPicked('p:3', spots)(null)], [true, true, true, false, false]);
});

test('the letters a property is known by on the calendar', () => {
  const of = (...names) => Object.values(tagsOf(names.map((name, id) => ({ id, name }))));
  assert.deepEqual(of('The Gates at Sour Lake', 'The Gates at Port Neches'), ['SL', 'PN'], 'what they share says nothing');
  assert.deepEqual(of('The Gates Sour Lake', 'Oak Court', 'Willow'), ['GSL', 'OC', 'WI']);
  assert.deepEqual(of('Oak Court', 'Oak Circle'), ['CO', 'CI']);
  assert.deepEqual(of('Gates', 'Gates'), ['GA', 'GA2'], 'never two alike');
});
