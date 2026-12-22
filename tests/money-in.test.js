import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, renewBooking, cancelBooking, bookingPayments, recordPayment, reserveUnit, settleDeposit, passDeposit, takeBackDeposit, depositState, ledger } from '../server/leasing.js';
import { moneyIn, deposits } from '../server/moneyIn.js';
import { listExpenses } from '../server/expenses.js';
import { report } from '../server/leasingReports.js';
import { withLimit } from '../server/buildingAccess.js';

test.after(() => closeDb());

const AT = '2026-10-10';

// Two properties. In the first: Ann's lease that has ended with its deposit still held, Ben's that goes on, and an empty unit.
async function town() {
  await reset();
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Owner' });
  const [oak, elm] = [await create('building', { name: 'Oak' }, c.id), await create('building', { name: 'Elm' }, c.id)];
  const unit = async (b, unit_no) => (await create('unit', { unit_no }, b.id)).id;
  const [u1, u2, u3, e1] = [await unit(oak, '101'), await unit(oak, '102'), await unit(oak, '103'), await unit(elm, '1')];
  const lease = (unit_id, full_name, more) => createBooking({ unit_id, start_date: '2026-09-01', end_date: '2027-08-31', rent_amount: 900, security_deposit: 500, status: 'confirmed', tenant: { full_name }, ...more }, staff);
  const pay = async (id, what, amount, on, more = {}) => recordPayment((await bookingPayments(id, AT)).find((r) => r.kind === what).id, { amount, method: 'cash', received_on: on, ...more }, staff, AT);
  return { staff, oak, elm, u1, u2, u3, e1, lease, pay, limit: { user_id: staff, ids: [oak.id], whole: false } };
}

test('payments: every lease in one list, newest first, between the dates asked for, with deposits told apart', async () => {
  const t = await town();
  const ann = await t.lease(t.u1, 'Ann', { end_date: '2026-10-01', start_date: '2026-08-02' });
  const ben = await t.lease(t.u2, 'Ben');
  await t.pay(ann.id, 'deposit', 500, '2026-08-01');
  await t.pay(ben.id, 'rent', 900, '2026-09-05', { reference: 'CK 11' });
  await t.pay(ben.id, 'deposit', 300, '2026-09-20');
  await settleDeposit(ann.id, { refunded: 400, note: 'Cleaning' }, t.staff, '2026-10-05');

  const { rows } = await moneyIn();
  assert.deepEqual(rows.map((r) => [r.date, r.tenant, r.kind, r.amount, r.deposit]), [
    ['2026-10-05', 'Ann', 'back', -400, -400], ['2026-09-20', 'Ben', 'payment', 300, 300], ['2026-09-05', 'Ben', 'payment', 900, 0], ['2026-08-01', 'Ann', 'payment', 500, 500]]);
  assert.deepEqual([rows[2].what.length, rows[2].method, rows[2].reference, rows[2].recorded_by, rows[2].unit_no, rows[2].building, rows[2].ref], [1, 'Cash', 'CK 11', 'Staff', '102', 'Oak', ben.ref]);
  assert.deepEqual(rows[1].what, ['Security deposit']);

  assert.deepEqual((await moneyIn({ from: '2026-09-01', to: '2026-09-30' })).rows.map((r) => r.date), ['2026-09-20', '2026-09-05']);
  assert.deepEqual((await moneyIn({ from: '2026-09-06' })).rows.map((r) => r.date), ['2026-10-05', '2026-09-20']);
  assert.deepEqual((await moneyIn({ to: '2026-08-31' })).rows.map((r) => r.date), ['2026-08-01']);
  await assert.rejects(moneyIn({ from: 'yesterday' }), /not a day/);
  await assert.rejects(moneyIn({ from: '2026-09-02', to: '2026-09-01' }), /before the start/);

  // The same dates in the Collections report come to the same money.
  const c = await report('collections', { from: '2026-08-01', to: '2026-10-10' });
  assert.equal(c.total.amount, rows.reduce((s, r) => s + r.amount, 0));
});

test('payments: one amount spread over several charges is one line, with the part of it that is deposit', async () => {
  const t = await town();
  const ben = await t.lease(t.u2, 'Ben');
  const due = await bookingPayments(ben.id, AT);
  const row = (k) => due.find((r) => r.kind === k).id;
  await t.pay(ben.id, 'deposit', 500, '2026-09-01');
  await t.pay(ben.id, 'rent', 900, '2026-09-01');
  await db.prepare("UPDATE lease_payments SET batch = 'one' WHERE installment_id IN (?, ?)").run(row('deposit'), row('rent'));
  const { rows } = await moneyIn();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].amount, rows[0].deposit, rows[0].what.length, rows[0].what[0]], [1400, 500, 2, 'Security deposit']);
  assert.equal((await ledger(ben.id, AT)).rows.filter((r) => r.kind === 'payment').length, 1, 'as on the lease');
});

test('deposits: each lease’s stands as the lease itself says, and what is over but still held is told', async () => {
  const t = await town();
  const ann = await t.lease(t.u1, 'Ann', { start_date: '2026-08-02', end_date: '2026-10-01' });
  await t.pay(ann.id, 'deposit', 500, '2026-08-01');
  const ben = await t.lease(t.u2, 'Ben');
  await t.pay(ben.id, 'deposit', 300, '2026-09-20');
  const cat = await t.lease(t.e1, 'Cat');
  const dan = await reserveUnit({ unit_id: t.u3, start_date: '2026-11-01', end_date: '2027-10-31', rent_amount: 800, security_deposit: 250, paid_amount: 250, method: 'cash', received_on: '2026-10-08', tenant: { full_name: 'Dan' } }, t.staff, null, AT);
  const of = async (id) => (await deposits(AT)).rows.find((r) => r.booking_id === id);
  const agree = async () => { for (const r of (await deposits(AT)).rows) { const d = await depositState(r.booking_id); assert.deepEqual([r.status, r.held, r.refunded], [d.status, d.held, d.refunded], r.tenant); } };

  let all = (await deposits(AT)).rows;
  assert.deepEqual(all.map((r) => [r.tenant, r.status, r.did, r.date, r.held, r.left, r.ended]), [
    ['Dan', 'held', 'received', '2026-10-08', 250, 0, false], ['Ben', 'held', 'received', '2026-09-20', 300, 200, false], ['Cat', 'unpaid', 'due', cat.start_date, 0, 500, false], ['Ann', 'held', 'received', '2026-08-01', 500, 0, true]]);
  assert.equal((await of(dan.id)).reserved, true);
  await agree();

  // Ann's comes back in part; the rest is kept, and why.
  await settleDeposit(ann.id, { refunded: 420, note: 'Cleaning' }, t.staff, '2026-10-09');
  assert.deepEqual((({ status, did, date, refunded, kept, note, left }) => ({ status, did, date, refunded, kept, note, left }))(await of(ann.id)), { status: 'partly_refunded', did: 'back', date: '2026-10-09', refunded: 420, kept: 80, note: 'Cleaning', left: 0 });
  await agree();

  // Ben renews: said while it waits, then the deposit moves on, and back again when that is undone.
  const more = await renewBooking(ben.id, t.staff);
  assert.equal((await of(ben.id)).renewal, more.ref);
  await passDeposit(ben.id, t.staff, AT);
  assert.deepEqual((({ status, did, date, to, left }) => ({ status, did, date, to, left }))(await of(ben.id)), { status: 'passed_on', did: 'passed', date: AT, to: more.ref, left: 0 });
  assert.deepEqual((({ status, held, from, amount }) => ({ status, held, from, amount }))(await of(more.id)), { status: 'held', held: 300, from: [ben.ref], amount: 300 });
  await agree();
  const held = (await deposits(AT)).rows.filter((r) => r.status === 'held').reduce((s, r) => s + r.held, 0);
  assert.equal(held, 550, 'passed on is counted once: Ben 300, Dan 250');
  await takeBackDeposit(ben.id, t.staff);
  assert.equal((await of(ben.id)).status, 'held');

  // A cancelled lease that never paid one asks for nothing; one that did still holds it.
  await cancelBooking(cat.id, { reason: 'Changed their mind' }, t.staff, AT);
  assert.equal(await of(cat.id), undefined);
  all = (await deposits(AT)).rows;
  assert.ok(all.every((r) => r.held || r.left));
});

test('a manager sees the payments and deposits of their own property only', async () => {
  const t = await town();
  const ann = await t.lease(t.u1, 'Ann');
  const eve = await t.lease(t.e1, 'Eve');
  for (const b of [ann, eve]) await t.pay(b.id, 'deposit', 500, '2026-09-01');
  await settleDeposit(eve.id, { refunded: 500 }, t.staff, AT);
  assert.deepEqual((await withLimit(t.limit, () => moneyIn())).rows.map((r) => r.tenant), ['Ann']);
  assert.deepEqual((await withLimit(t.limit, () => deposits(AT))).rows.map((r) => r.tenant), ['Ann']);
  assert.deepEqual((await moneyIn()).rows.map((r) => r.tenant), ['Eve', 'Eve', 'Ann']);
});

test('expenses come newest first, or oldest first when asked for, between two dates', async () => {
  const t = await town();
  for (const [on, name] of [['2026-09-10', 'Second'], ['2026-08-10', 'First'], ['2026-10-01', 'Third']]) {
    await db.prepare("INSERT INTO expenses (paid_on, vendor_name, pay_from, building_id, created_by) VALUES (?, ?, 'B1', ?, ?)").run(on, name, t.oak.id, t.staff);
  }
  const names = async (q) => (await listExpenses(q)).map((e) => e.vendor_name);
  assert.deepEqual(await names({}), ['Third', 'Second', 'First']);
  assert.deepEqual(await names({ order: 'oldest' }), ['First', 'Second', 'Third']);
  assert.deepEqual(await names({ order: 'oldest', from: '2026-09-01' }), ['Second', 'Third']);
});
