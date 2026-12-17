// The property managers' bonus sheets (server/bonuses.js): the lines the app finds, what is checked, and who may
// send, approve and pay. Nothing on a sheet is typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { create } from '../server/properties.js';
import { bonusReport, bonusRoutes, decideSheet, getRates, getSheet, listSheets, markPaid, saveRates, sendMonth, sendSheet, setLine, waitingSheets } from '../server/bonuses.js';
import { addInspection } from '../server/inspections.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';

test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const END = '2026-12-31';
const MID = '2026-12-17';
const M = '2026-12';
const line = (s, f) => s.lines.find(f);

async function place() {
  await reset();
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const manager = await makeUser('Manager');
  const c = await create('company', { name: 'Example Homes LLC' });
  const b = await create('building', { name: 'Oak - 1', signs_as: 'Oak Court' }, c.id);
  const other = await create('building', { name: 'Elm - 1', signs_as: 'Elm Court' }, c.id);
  const units = {};
  for (const [no, at] of [['101', b], ['102', b], ['103', b], ['201', other]]) units[no] = (await create('unit', { unit_no: no }, at.id)).id;
  for (const [id, name] of [[b.id, 'Oak Court'], [other.id, 'Elm Court']]) {
    const p = await db.prepare('INSERT INTO prop_places (name, city) VALUES (?, ?) ON CONFLICT (lower(name)) DO UPDATE SET city = EXCLUDED.city RETURNING id').get(name, 'Houston');
    await db.prepare('UPDATE prop_buildings SET place_id = ? WHERE id = ?').run(p.id, id);
  }
  const oak = (await db.prepare("SELECT id FROM prop_places WHERE name = 'Oak Court'").get()).id;
  const elm = (await db.prepare("SELECT id FROM prop_places WHERE name = 'Elm Court'").get()).id;
  const lease = async (unit, name, start, end, { rent = 1000, signed = true, tenant_id } = {}) => {
    const { id } = await db.prepare(`INSERT INTO lease_bookings (unit_id, tenant_id, type, start_date, end_date, rent_amount, rent_period, payment_frequency, status, created_by)
      VALUES (?, ?, 'lease', ?, ?, ?, 'month', 'monthly', 'confirmed', ?) RETURNING id`)
      .run(units[unit], tenant_id || (await db.prepare('INSERT INTO lease_tenants (full_name, phone) VALUES (?, ?) RETURNING id').get(name, '4095550100')).id, start, end, rent, master);
    if (signed) await db.prepare("INSERT INTO lease_documents (booking_id, title, file_path, file_name, created_at) VALUES (?, 'Signed lease', 'x', 'lease.pdf', ?)").run(id, Math.floor(Date.now() / 1000));
    return id;
  };
  return { master: { id: master, role: 'master' }, manager: { id: manager, role: 'user' }, units, oak, elm, b, lease };
}

test('the amounts are the office’s own until the master changes them', async () => {
  await place();
  assert.deepEqual(await getRates(), { new: 50, renewal: 50, hud: 25, vacant: 500, debt: 500 });
  assert.equal((await saveRates({ hud: '30' })).hud, 30);
  await assert.rejects(() => saveRates({ new: -1 }), (e) => e.status === 400);
  await assert.rejects(() => saveRates({ new: '' }), (e) => e.status === 400);
});

test('leases of the month are found by themselves, and only a signed one counts', async () => {
  const p = await place();
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30', { rent: 1100 });
  await p.lease('102', 'Bob', '2026-12-10', '2027-12-09', { signed: false });
  await p.lease('201', 'Cy', '2026-12-05', '2027-12-04');
  const s = await getSheet(p.oak, M, MID);
  assert.deepEqual(s.lines.filter((l) => !l.whole).map((l) => [l.unit, l.kind, l.on, l.term, l.rent, l.counts, l.amount]),
    [['101', 'new', '2026-12-01', '1 yr', 1100, true, 50], ['102', 'new', '2026-12-10', '1 yr', 1000, false, 0]], 'only this property’s');
  assert.equal(line(s, (l) => l.unit === '101').who, 'Master', 'whoever made it in the app');
  assert.equal(s.total, 50);
  assert.equal(s.look, 50, 'the one not signed waits for a look');
  assert.match(line(s, (l) => l.unit === '102').checks[0][1], /No signed lease/);
});

test('the same tenant again is a renewal', async () => {
  const p = await place();
  const first = await p.lease('101', 'Ann', '2025-12-01', '2026-11-30');
  const { tenant_id } = await db.prepare('SELECT tenant_id FROM lease_bookings WHERE id = ?').get(first);
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30', { tenant_id });
  assert.equal(line(await getSheet(p.oak, M, MID), (l) => l.unit === '101').kind, 'renewal');
  // one lease brought over from Rent Manager whose end was moved on by a year
  const long = await p.lease('102', 'Dee', '2024-12-01', '2027-11-30');
  await db.prepare("UPDATE lease_bookings SET import_batch = 'rm' WHERE id = ?").run(long);
  const l = line(await getSheet(p.oak, M, MID), (x) => x.unit === '102');
  assert.deepEqual([l.kind, l.on, l.term], ['renewal', '2026-12-01', '1 yr']);
});

test('every unit let and nobody owing pay only when the month is over', async () => {
  const p = await place();
  for (const u of ['101', '102']) await p.lease(u, u, '2026-01-01', '2027-12-31');
  await db.prepare('UPDATE prop_units SET blocked = true WHERE id = ?').run(p.units['103']); // not for rent: not vacant
  await db.prepare('DELETE FROM lease_installments').run();
  await db.prepare('UPDATE lease_bookings SET billed_from = ?').run('2027-01-01');
  const now = await getSheet(p.oak, M, MID);
  assert.deepEqual([line(now, (l) => l.kind === 'vacant').checks[0][0], line(now, (l) => l.kind === 'vacant').counts], [true, false], 'so far so good, and not yet');
  const then = await getSheet(p.oak, M, END);
  assert.equal(line(then, (l) => l.kind === 'vacant').amount, 500);
  await db.prepare('UPDATE prop_units SET blocked = false WHERE id = ?').run(p.units['103']);
  const empty = line(await getSheet(p.oak, M, END), (l) => l.kind === 'vacant');
  assert.equal(empty.counts, false);
  assert.match(empty.checks[0][1], /1 empty on 12\/31\/2026: 103/);
});

test('an inspection done in the app goes on by itself when the tenant is on Housing', async () => {
  const p = await place();
  const ids = {};
  for (const u of ['101', '102', '103']) ids[u] = await p.lease(u, u, '2026-01-01', '2026-12-31');
  for (const u of ['101', '102']) await db.prepare("UPDATE lease_tenants SET housing = true, housing_authority = 'Beaumont' WHERE id = (SELECT tenant_id FROM lease_bookings WHERE id = ?)").run(ids[u]);
  const inspect = (u, date, condition = 'good', more = {}) => addInspection(p.units[u], { kind: 'full', date, items: [{ area: 'Kitchen', condition }, { area: 'Bath', condition: 'good' }], ...more }, p.manager.id, MID);
  await inspect('101', '2026-12-03');
  await inspect('102', '2026-12-04', 'damaged');
  await inspect('103', '2026-12-05'); // not a Housing tenant
  await inspect('101', '2026-12-06', '', { draft: true }); // not finished
  const huds = async () => (await getSheet(p.oak, M, MID)).lines.filter((l) => l.kind === 'hud');
  let s = await huds();
  assert.deepEqual(s.map((l) => [l.unit, l.on, l.who, l.tenant, l.counts, l.amount]), [['101', '2026-12-03', 'Manager', '101', true, 25], ['102', '2026-12-04', 'Manager', '102', false, 0]]);
  assert.match(s[1].checks[1][1], /1 thing damaged/);
  await inspect('102', '2026-12-10');
  s = await huds();
  assert.deepEqual(s.map((l) => [l.unit, l.on, l.counts]), [['101', '2026-12-03', true], ['102', '2026-12-10', true]], 'gone over again the same month: once, as it was the last time');
  await db.prepare("INSERT INTO prop_inspections (unit_id, booking_id, kind, inspected_on, items, complete) VALUES (?, ?, 'full', '2026-11-20', '[]', true)").run(p.units['101'], ids['101']);
  s = await huds();
  assert.deepEqual([s[0].counts, s[0].checks[2][1]], [false, 'Also inspected on 11/20/2026'], 'not paid every few weeks without a look');
});

test('the admin decides about a line, and only about one that is there', async () => {
  const p = await place();
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30');
  const { key } = (await getSheet(p.oak, M, MID)).lines[0];
  assert.equal((await setLine(p.oak, M, { key, counted: false }, p.master.id, MID)).total, 0);
  assert.equal((await setLine(p.oak, M, { key, counted: null }, p.master.id, MID)).total, 50);
  assert.equal((await setLine(p.oak, M, { key: 'debt', counted: true }, p.master.id, MID)).total, 550);
  await assert.rejects(() => setLine(p.oak, M, { key: 'new:999999:2026-12', counted: true }, p.master.id, MID), (e) => e.status === 404);
});

test('sent, sent back, sent again, approved as it stood, and paid', async () => {
  const p = await place();
  await assert.rejects(() => sendSheet(p.elm, M, {}, p.manager.id, '2026-12-02'), /nothing on this sheet/);
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30');
  let s = await sendSheet(p.oak, M, { note: 'All done' }, p.manager.id, MID);
  assert.deepEqual([s.status, s.sent_by, s.note, await waitingSheets()], ['sent', 'Manager', 'All done', 1]);
  await assert.rejects(() => sendSheet(p.oak, M, {}, p.manager.id, MID), (e) => e.status === 409);
  await assert.rejects(() => decideSheet(p.oak, M, { ok: false }, p.master.id, MID), /what has to be changed/);
  s = await decideSheet(p.oak, M, { ok: false, answer: 'Which lease?' }, p.master.id, MID);
  assert.deepEqual([s.status, s.answer], ['back', 'Which lease?']);
  await sendSheet(p.oak, M, {}, p.manager.id, MID);
  s = await decideSheet(p.oak, M, { ok: true }, p.master.id, MID);
  assert.deepEqual([s.status, s.total, s.decided_by], ['approved', 50, 'Master']);
  // what happens later does not change an approved sheet
  await p.lease('102', 'Late', '2026-12-15', '2027-12-14');
  await saveRates({ new: 75 });
  assert.equal((await getSheet(p.oak, M, END)).total, 50);
  assert.equal((await listSheets(M, END)).sheets.find((x) => x.id === p.oak).total, 50);
  await assert.rejects(() => setLine(p.oak, M, { key: 'debt', counted: true }, p.master.id, END), (e) => e.status === 409);
  await assert.rejects(() => sendSheet(p.oak, M, {}, p.manager.id, END), (e) => e.status === 409);
  s = await markPaid(p.oak, M, { paid_on: '2026-12-20' }, END);
  assert.deepEqual([s.status, s.paid_on], ['paid', '2026-12-20']);
  assert.equal((await markPaid(p.oak, M, { paid_on: null }, END)).status, 'approved');
});

test('when the month is over the app sends it to the admin by itself, once', async () => {
  const p = await place();
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30');
  assert.deepEqual(await sendMonth(END), [], 'not while the month goes on');
  assert.deepEqual(await sendMonth('2027-01-01'), ['Oak Court'], 'nothing for Elm: nobody rents there');
  assert.deepEqual(await sendMonth('2027-01-01'), []);
  const s = await getSheet(p.oak, M, '2027-01-01');
  assert.deepEqual([s.status, s.sent_by], ['sent', null]);
  await decideSheet(p.oak, M, { ok: false, answer: 'Look again' }, p.master.id, '2027-01-02');
  assert.deepEqual(await sendMonth('2027-01-02'), [], 'one sent back waits for the manager');
});

test('the report: the year month by month, what it was for, and what is still to earn', async () => {
  const p = await place();
  await p.lease('101', 'Ann', '2026-12-01', '2027-11-30');
  const going = await p.lease('102', 'Hud', '2026-01-01', '2027-01-15');
  await db.prepare('UPDATE lease_tenants SET housing = true WHERE id = (SELECT tenant_id FROM lease_bookings WHERE id = ?)').run(going);
  let r = await bonusReport(null, MID);
  assert.deepEqual([r.year, r.total, r.properties.map((x) => x.name)], ['2026', 50, ['Oak Court', 'Elm Court']], 'most earned first');
  const oak = r.properties[0];
  assert.deepEqual([oak.months.map((m) => [m.name, m.total, m.status]), oak.by.new], [[['December', 50, 'open']], { label: 'New lease', n: 1, amount: 50 }]);
  assert.deepEqual(oak.can.slice(0, 3).map((c) => [c.kind, c.n, c.each, c.say]), [['renewal', 1, 50, '1 lease ends in the next 60 days. Renew it'], ['new', 1, 50, '1 empty unit to lease'], ['hud', 1, 25, '1 Housing unit to inspect']]);
  assert.deepEqual(oak.can.slice(3).map((c) => [c.kind, c.each]), [['vacant', 500], ['debt', 500]]);
  await sendSheet(p.oak, M, {}, p.manager.id, MID);
  await decideSheet(p.oak, M, { ok: true }, p.master.id, MID);
  r = await bonusReport('2026', '2027-02-03');
  assert.deepEqual([r.properties.find((x) => x.name === 'Oak Court').total, r.properties[0].can], [50, []], 'what was approved stays');
  assert.deepEqual((await bonusReport('2027', '2027-02-03')).properties[0].months.map((m) => m.name), ['January', 'February']);
  await assert.rejects(() => bonusReport('2025', MID), (e) => e.status === 400);
  await assert.rejects(() => bonusReport('2030', MID), (e) => e.status === 400);
});

test('a manager of one property has only its sheet, and cannot approve it', async () => {
  const p = await place();
  await p.lease('101', 'Ann', new Date().toISOString().slice(0, 8) + '01', '2029-11-30');
  await giveModules(p.manager.id, 'bonuses');
  await giveActions(p.manager.id, 'add');
  await setBuildingAccess(p.manager.id, { limited: true, building_ids: [p.b.id], whole: true });
  let caller = p.manager;
  const app = express();
  app.use(express.json());
  app.use('/api', (req, res, next) => { req.user = caller; next(); });
  for (const step of [buildingContext, moduleGate, actionGate, buildingGate]) app.use('/api', step);
  app.use('/api/leasing', bonusRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/leasing${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const now = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 7);
  const list = (await call('GET', '/bonuses')).body;
  assert.deepEqual([list.sheets.map((x) => x.name), list.may], [['Oak Court'], false]);
  assert.equal((await call('GET', `/bonuses/${p.elm}/${now}`)).status, 404);
  assert.equal((await call('POST', `/bonuses/${p.elm}/${now}/send`, {})).status, 404);
  assert.equal((await call('PUT', '/bonuses/rates', { new: 5000 })).status, 403);
  assert.deepEqual((await call('GET', '/bonuses/report')).body.properties.map((x) => x.name), ['Oak Court'], 'the report is of their own property');
  assert.equal((await call('POST', `/bonuses/${p.oak}/${now}/line`, { key: 'debt', counted: true })).status, 403);
  assert.equal((await call('POST', `/bonuses/${p.oak}/${now}/send`, {})).body.status, 'sent');
  assert.equal((await call('POST', `/bonuses/${p.oak}/${now}/decide`, { ok: true })).status, 403);
  assert.deepEqual((await call('GET', '/bonuses/count')).body, { waiting: 0 }, 'the badge is the admin’s');
  caller = p.master;
  assert.deepEqual((await call('GET', '/bonuses/count')).body, { waiting: 1 });
  assert.equal((await call('POST', `/bonuses/${p.oak}/${now}/decide`, { ok: true })).body.status, 'approved');
  await new Promise((ok) => server.close(ok));
});
