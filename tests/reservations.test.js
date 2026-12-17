import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveActions, giveModules } from './helpers/db.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';
import { create, listUnits } from '../server/properties.js';
import { leasingRoutes, createBooking, reserveUnit, confirmBooking, cancelBooking, removeBooking, updateBooking, changeEnd, availability, bookingPayments, recordPayment, depositState, settleDeposit, getBooking, listBookings, overview } from '../server/leasing.js';
import { report } from '../server/leasingReports.js';
import { listAlerts, runAlerts, saveSettings } from '../server/leasingAlerts.js';
import { addProspect, getProspect } from '../server/prospects.js';
import { unitStates } from '../server/waitlist.js';
import { leasingKit } from '../server/leasingKit.js';

const T = '2026-12-17';
let user = { id: 0, role: 'master' };
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext, moduleGate, actionGate, buildingGate);
app.use('/api/leasing', leasingRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/leasing`;
const call = async (method, path, body) => {
  const form = path === '/reservations' && new FormData();
  if (form) form.append('booking', JSON.stringify(body));
  const res = await fetch(`${base}${path}`, { method, headers: form ? {} : { 'content-type': 'application/json' }, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: res.status, body: await res.json() };
};
test.after(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await closeDb();
  await new Promise((ok) => setTimeout(ok, 300));
});

async function tower() {
  await reset();
  const master = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  user = { id: master, role: 'master' };
  const c = await create('company', { name: 'ACE' });
  const b = await create('building', { name: 'Tower' }, c.id);
  const [u1, u2] = [await create('unit', { unit_no: '101' }, b.id), await create('unit', { unit_no: '102' }, b.id)];
  return { master, c, b, u1, u2 };
}
const sara = (unit, more = {}) => ({ unit_id: unit.id, tenant: { full_name: 'Sara', phone: '(409) 555-0101', email: 'sara@example.com' }, start_date: '2027-02-01', end_date: '2028-01-31', rent_amount: 900, payment_frequency: 'monthly',
  security_deposit: 500, paid_amount: 500, method: 'cash', received_on: '2026-12-15', reference: 'R-9', ...more });

test('a unit reserved on a deposit is kept for that person, and only the deposit is on it', async () => {
  const { master, b, u1 } = await tower();
  const r = await reserveUnit(sara(u1), master, null, T);
  assert.deepEqual([r.status, r.stage, r.reserved_on, r.deposit_paid, r.security_deposit], ['draft', 'reserved', T, 500, 500]);
  const rows = await bookingPayments(r.id, T);
  assert.deepEqual(rows.map((x) => [x.kind, x.amount, x.paid, x.status, x.due_date]), [['deposit', 500, 500, 'paid', '2026-12-15']], 'no rent before it is a lease');
  assert.equal(rows[0].payments[0].reference, 'R-9');
  assert.deepEqual((await depositState(r.id)).status, 'held');

  // Nobody else can have it: not leased, not reserved, not taken by a longer stay; before and after those dates it is free.
  const omar = { full_name: 'Omar', phone: '(409) 555-0102' };
  const other = { unit_id: u1.id, tenant: omar, start_date: '2027-01-01', end_date: '2027-06-30', rent_amount: 800, status: 'confirmed' };
  await assert.rejects(createBooking(other, master), /Unit 101 is reserved for Sara from 02\/01\/2027 to 01\/31\/2028/);
  await assert.rejects(reserveUnit(sara(u1, { tenant: omar, start_date: '2027-03-01' }), master, null, T), /reserved for Sara/);
  const before = await createBooking({ ...other, end_date: '2027-01-20', start_date: '2026-12-17' }, master);
  await assert.rejects(changeEnd(before.id, '2027-02-15', master), /reserved for Sara/);
  const [free] = await availability(b.id, '2027-03-01', '2027-04-01');
  assert.deepEqual([free.free, free.taken_by.tenant, free.taken_by.reserved], [false, 'Sara', true]);
  await assert.rejects(confirmBooking((await createBooking({ ...other, start_date: '2027-02-10', status: 'draft' }, master)).id, master), /reserved for Sara/);
  assert.equal((await listBookings({ stage: 'reserved' }, T)).length, 1);
});

test('what it takes to reserve, and a draft already there is reserved the same way', async () => {
  const { master, u1, u2 } = await tower();
  const no = (more, say) => assert.rejects(reserveUnit(sara(u1, more), master, null, T), say);
  await no({ security_deposit: '' }, /Enter the security deposit/);
  await no({ paid_amount: '' }, /Enter the deposit received/);
  await no({ paid_amount: 600 }, /The deposit is USD 500/);
  await no({ method: '' }, /how it was paid/);
  await no({ received_on: '2026-12-18' }, /future/);
  await no({ received_on: 'soon' }, /not a date/);
  await no({ start_date: '2026-12-01' }, /move-in date has passed/);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_bookings').get()).n, 0, 'a refusal leaves nothing behind');
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_tenants').get()).n, 0);

  const draft = await createBooking({ ...sara(u2), security_deposit: 400, status: 'draft' }, master);
  const r = await reserveUnit({ booking_id: draft.id, security_deposit: 600, paid_amount: 200, method: 'card' }, master, null, T);
  assert.deepEqual([r.id, r.stage, r.deposit_paid, r.security_deposit], [draft.id, 'reserved', 200, 600]);
  await assert.rejects(reserveUnit({ booking_id: draft.id, security_deposit: 600, paid_amount: 200, method: 'card' }, master, null, T), /already reserved/);
  // Part paid: the rest is due the day they move in, and can be taken before.
  let [row] = await bookingPayments(r.id, T);
  assert.deepEqual([row.amount, row.left, row.due_date, row.status], [600, 400, '2027-02-01', 'partly_paid']);
  await recordPayment(row.id, { amount: 400, method: 'cash', received_on: T }, master, T);
  [row] = await bookingPayments(r.id, T);
  assert.deepEqual([row.left, row.status], [0, 'paid']);
});

test('a reservation can be changed, and becomes the normal lease with its deposit', async () => {
  const { master, u1, u2 } = await tower();
  const r = await reserveUnit(sara(u1), master, null, T);
  await createBooking({ unit_id: u2.id, tenant: { full_name: 'Omar', phone: '(409) 555-0102' }, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 800, status: 'confirmed' }, master);
  // They come a month later, at another rent: fine, the deposit is all that was paid. A taken unit, another tenant or less deposit: no.
  const moved = await updateBooking(r.id, { start_date: '2027-03-01', end_date: '2028-02-29', rent_amount: 950, security_deposit: 700 }, master, T);
  assert.deepEqual([moved.start_date, Number(moved.rent_amount), moved.stage], ['2027-03-01', 950, 'reserved']);
  assert.deepEqual((await bookingPayments(r.id, T)).map((x) => [x.kind, x.amount, x.left]), [['deposit', 700, 200]]);
  await assert.rejects(updateBooking(r.id, { unit_id: u2.id }, master, T), /already leased by Omar/);
  await assert.rejects(updateBooking(r.id, { security_deposit: 300 }, master, T), /USD 500 of the deposit is already paid/);
  const omar = (await listBookings({ unit_id: u2.id }, T))[0].tenant_id;
  await assert.rejects(updateBooking(r.id, { tenant_id: omar }, master, T), /Sara's/);
  await assert.rejects(removeBooking(r.id), /cannot be deleted/);
  await assert.rejects(settleDeposit(r.id, { refunded: 500 }, master, T), /Cancel the reservation/);

  const now = await confirmBooking(r.id, master);
  assert.deepEqual([now.status, now.reserved_on], ['confirmed', T]);
  const rows = await bookingPayments(r.id, T);
  const deposit = rows.filter((x) => x.kind === 'deposit');
  assert.deepEqual(deposit.map((x) => [x.amount, x.paid, x.left]), [[700, 500, 200]], 'one deposit, with what was paid');
  assert.deepEqual([rows.filter((x) => x.kind === 'rent').length, rows.find((x) => x.kind === 'rent').due_date], [12, '2027-03-01']);
});

test('cancelled: the unit is free again, nothing is owed, and the deposit goes back or is kept', async () => {
  const { master, b, u1 } = await tower();
  const r = await reserveUnit(sara(u1, { security_deposit: 600 }), master, null, T);
  await assert.rejects(cancelBooking(r.id, 'Changed their mind', master, '2027-02-03', { refunded: 300 }), /what was deducted/);
  assert.equal((await getBooking(r.id)).stage, 'reserved', 'refused as a whole');
  await cancelBooking(r.id, 'Changed their mind', master, '2027-02-03', { refunded: 300, note: 'Held the unit a month' });
  assert.deepEqual((await bookingPayments(r.id, '2027-02-03')).map((x) => [x.amount, x.paid, x.left]), [[500, 500, 0]]);
  const d = await depositState(r.id);
  assert.deepEqual([d.status, d.held, d.refunded, d.note], ['partly_refunded', 500, 300, 'Held the unit a month']);
  assert.equal((await availability(b.id, '2027-03-01', '2027-04-01'))[0].free, true);
  assert.equal((await report('former', {}, '2027-02-10')).rows.length, 0);

  // Left for later, the deposit stays held and can be given back from its payments.
  const again = await reserveUnit(sara(u1), master, null, T);
  await cancelBooking(again.id, 'No show', master, T);
  assert.equal((await depositState(again.id)).status, 'held');
  assert.equal((await settleDeposit(again.id, { refunded: 500 }, master, T)).status, 'refunded');
});

test('it shows as reserved everywhere: units, overview, reports, alerts, the waitlist and the assistant', async () => {
  const { master, b, u1, u2 } = await tower();
  const p = await addProspect({ full_name: 'Sara', phone: '(409) 555-0101', building_id: b.id, unit_id: u1.id }, master);
  const r = await reserveUnit(sara(u1, { prospect_id: p.id, security_deposit: 600, start_date: '2026-12-22', end_date: '2027-12-21' }), master, null, T);
  assert.deepEqual([(await getProspect(p.id)).leased, (await getProspect(p.id)).reserved], [true, true]);
  const [unit] = await listUnits(b.id, T);
  assert.deepEqual([unit.current_tenant, unit.reserved_for, unit.reserved_from], [null, 'Sara', '2026-12-22']);
  assert.deepEqual((await unitStates(T)).map((u) => [u.unit_no, u.state]), [['101', 'let'], ['102', 'free']]);

  const o = await overview({}, T);
  assert.deepEqual([o.units.vacant, o.units.reserved], [2, 1]);
  const cell = o.buildings[0].floors.flat().find((u) => u.unit_no === '101');
  assert.deepEqual([cell.status, cell.reserved], ['vacant', { booking_id: r.id, tenant: 'Sara', start_date: '2026-12-22' }]);
  assert.ok(o.activity.some((a) => a.kind === 'reserved'));

  const empty = await report('vacancy', {}, T);
  assert.deepEqual(empty.rows.map((x) => [x.unit_no, x.next_is, x.next_from, x.next_tenant]).sort(), [['101', 'Reserved', '2026-12-22', 'Sara'], ['102', undefined, undefined, undefined]]);
  assert.deepEqual((await report('rent-roll', {}, T)).rows.map((x) => x.status), ['Reserved', 'Vacant']);
  const day = await report('daily', { day: '2026-12-15' }, T);
  assert.deepEqual(day.rows.filter((x) => x.what === 'Payment received').map((x) => [x.tenant, x.amount]), [['Sara', 500]]);

  const mine = async (on) => (await listAlerts({}, on)).filter((a) => a.rule === 'reserved').map((a) => [a.level, a.title]);
  assert.deepEqual(await mine('2026-12-14'), [], 'not reserved yet');
  assert.deepEqual(await mine(T), [['warn', 'Sara’s move-in is in 5 days: the lease is not confirmed yet']]);
  assert.deepEqual(await mine('2026-12-24'), [['bad', 'Sara was to move in on 12/22/2026 and the lease is not confirmed']]);
  // The rest of the deposit is past its day, and is still no debt: there is no lease yet.
  assert.equal((await report('delinquency', { who: 'all' }, '2026-12-24')).rows.length, 0);
  assert.equal((await listAlerts({}, '2026-12-24')).filter((a) => a.rule === 'overdue').length, 0);

  // The app does not email them about the rest of the deposit, as it does a tenant about rent: the office has its alert.
  await createBooking({ unit_id: u2.id, tenant: { full_name: 'Omar', phone: '(409) 555-0102', email: 'omar@example.com' }, start_date: '2026-12-22', end_date: '2027-12-21', rent_amount: 800, status: 'confirmed' }, master);
  await saveSettings({ tenant: { on: true, before: 3 } }, T);
  const mails = [];
  const mail = async (...a) => { mails.push(a); };
  await runAlerts('2026-12-19', 12, { mail });
  await runAlerts('2026-12-22', 12, { mail });
  assert.deepEqual(mails.map(([to]) => to), ['omar@example.com', 'omar@example.com']);

  const kit = leasingKit({ id: master, role: 'master' });
  const said = (await kit.run({ id: 'x', name: 'leasing_free_units', input: { building: 'Tower', start_date: '2027-01-01', end_date: '2027-02-01' } })).content;
  assert.match(said, /Unit 101: reserved for Sara/);
  await confirmBooking(r.id, master);
  assert.deepEqual(await mine(T), []);
});

test('who may reserve: Add is enough, cancelling needs Edit, and only units of their own', async () => {
  const { b, c, u1, u2 } = await tower();
  const far = await create('building', { name: 'Annex' }, c.id);
  const theirs = await create('unit', { unit_no: '900' }, far.id);
  const id = await makeUser('Manager');
  user = { id, role: 'user' };
  const day = new Date(Date.now() + 40 * 86400_000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 400 * 86400_000).toISOString().slice(0, 10);
  const ask = (unit) => sara(unit, { start_date: day, end_date: end, received_on: '' });
  assert.equal((await call('POST', '/reservations', ask(u1))).status, 403, 'without Leasing');
  await giveModules(id, 'leasing');
  assert.equal((await call('POST', '/reservations', ask(u1))).status, 403, 'without Add');
  await giveActions(id, 'add');
  await setBuildingAccess(id, { limited: true, whole: false, building_ids: [b.id] });
  assert.equal((await call('POST', '/reservations', ask(theirs))).status, 404);
  const made = await call('POST', '/reservations', ask(u1));
  assert.deepEqual([made.status, made.body.stage], [200, 'reserved']);
  assert.equal((await call('PUT', `/bookings/${made.body.id}`, { notes: 'Comes with a dog' })).status, 200, 'a reservation is still being made into a lease');
  assert.equal((await call('POST', `/bookings/${made.body.id}/cancel`, { reason: 'x' })).status, 403);
  assert.equal((await call('POST', '/reservations', { booking_id: made.body.id })).status, 409);
  await giveActions(id, 'add', 'edit');
  const gone = await call('POST', `/bookings/${made.body.id}/cancel`, { reason: 'Changed their mind', refunded: 500 });
  assert.deepEqual([gone.status, gone.body.stage], [200, 'cancelled']);
  assert.ok(u2.id);
});
