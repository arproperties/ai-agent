import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, closeDb, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addTenant, createBooking, overview } from '../server/leasing.js';
import { report } from '../server/leasingReports.js';

test.after(() => closeDb());

// The boss, 2026-12-04: "show only current tenants on over due list. The former tenants debt on separate list."
// Ann still lives in 101 and is behind. Bob left 102 in June owing his last two months.
const TODAY = '2026-12-04';
async function setup() {
  await reset();
  const staff = await makeUser('Diana');
  const c = await create('company', { name: 'J&R' });
  const bl = await create('building', { name: 'The Gates' }, c.id);
  const u1 = await create('unit', { unit_no: '101' }, bl.id);
  const u2 = await create('unit', { unit_no: '102' }, bl.id);
  const ann = await addTenant({ full_name: 'Ann Current' });
  const bob = await addTenant({ full_name: 'Bob Former' });
  const lease = { rent_period: 'month', payment_frequency: 'monthly', status: 'confirmed' };
  await createBooking({ ...lease, unit_id: u1.id, tenant_id: ann.id, start_date: '2026-11-01', end_date: '2027-10-31', rent_amount: 1000 }, staff);
  await createBooking({ ...lease, unit_id: u2.id, tenant_id: bob.id, start_date: '2026-05-01', end_date: '2026-06-30', rent_amount: 800 }, staff);
}

test('the dashboard overdue list is current tenants only; former tenants owe on a list of their own', async () => {
  await setup();
  const o = await overview({}, TODAY);
  assert.deepEqual(o.overdue.rows.map((r) => r.tenant), ['Ann Current']);
  assert.equal(o.overdue.total, 2000);
  assert.equal(o.overdue.aging.reduce((t, a) => t + a.amount, 0), 2000);
  assert.deepEqual(o.overdue.former.rows.map((r) => r.tenant), ['Bob Former']);
  assert.equal(o.overdue.former.total, 1600);
  assert.equal(o.overdue.former.rows[0].moved_out, '2026-06-30');
});

test('Overdue by age is current tenants only', async () => {
  await setup();
  const r = await report('aging', {}, TODAY);
  assert.deepEqual(r.rows.map((x) => x.tenant), ['Ann Current']);
  assert.equal(r.total.owed, 2000);
});

test('a Former tenants report lists what people who have left still owe', async () => {
  await setup();
  const r = await report('former', {}, TODAY);
  assert.deepEqual(r.rows.map((x) => x.tenant), ['Bob Former']);
  assert.equal(r.rows[0].owed, 1600);
  assert.equal(r.rows[0].moved_out, '2026-06-30');
  assert.equal(r.total.owed, 1600);
});

test('a tenant who moved to another unit is still current, old debt and all', async () => {
  await setup();
  const staff = await makeUser('Rani');
  const bl = (await overview({}, TODAY)).buildings[0];
  const u3 = await create('unit', { unit_no: '103' }, bl.id);
  const bob = (await report('former', {}, TODAY)).rows[0];
  await createBooking({ unit_id: u3.id, tenant_id: bob.tenant_id, start_date: '2026-12-01', end_date: '2027-11-30', rent_amount: 900,
    rent_period: 'month', payment_frequency: 'monthly', status: 'confirmed' }, staff);
  const o = await overview({}, TODAY);
  assert.ok(o.overdue.rows.some((r) => r.tenant === 'Bob Former'));
  assert.equal(o.overdue.former.rows.length, 0);
});
