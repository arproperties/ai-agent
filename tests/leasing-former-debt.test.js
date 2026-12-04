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

test('the dashboard overdue list is active leases only; past leases owe on a card of their own', async () => {
  await setup();
  const o = await overview({}, TODAY);
  assert.deepEqual(o.overdue.rows.map((r) => r.tenant), ['Ann Current']);
  assert.equal(o.overdue.total, 2000);
  assert.equal(o.overdue.aging.reduce((t, a) => t + a.amount, 0), 2000);
  assert.deepEqual(o.overdue.past.rows.map((r) => r.tenant), ['Bob Former']);
  assert.equal(o.overdue.past.total, 1600);
  assert.equal(o.overdue.past.rows[0].ended, '2026-06-30');
});

// Francis, 2026-12-04: "separate cards for overdue for the active leases, overdue for the past leases."
test('the Overview splits overdue by lease: active leases and past leases', async () => {
  await setup();
  const staff = await makeUser('Rani');
  const o0 = await overview({}, TODAY);
  const bl = o0.buildings[0];
  // Cara is still in 103 on a renewal, but never paid the last month of her old lease.
  const u3 = await create('unit', { unit_no: '103' }, bl.id);
  const cara = await addTenant({ full_name: 'Cara Renewed' });
  const lease = { unit_id: u3.id, tenant_id: cara.id, rent_period: 'month', payment_frequency: 'monthly', status: 'confirmed' };
  await createBooking({ ...lease, start_date: '2026-10-01', end_date: '2026-10-31', rent_amount: 700 }, staff);
  await createBooking({ ...lease, start_date: '2026-11-01', end_date: '2027-10-31', rent_amount: 700 }, staff);
  const o = await overview({}, TODAY);
  assert.deepEqual(o.overdue.active.rows.map((r) => r.tenant).sort(), ['Ann Current', 'Cara Renewed']);
  assert.equal(o.overdue.active.total, 2000 + 1400);
  assert.deepEqual(o.overdue.past.rows.map((r) => [r.tenant, r.owed]).sort(), [['Bob Former', 1600], ['Cara Renewed', 700]]);
  assert.equal(o.overdue.past.total, 2300);
  assert.equal(o.overdue.past.rows.find((r) => r.tenant === 'Bob Former').ended, '2026-06-30');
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
  assert.deepEqual((await report('former', {}, TODAY)).rows, []);
  assert.ok((await report('aging', {}, TODAY)).rows.some((r) => r.tenant === 'Bob Former'));
  // On the Overview the split is by lease: his old lease has ended, so its debt is on the past-leases card.
  const o = await overview({}, TODAY);
  assert.deepEqual(o.overdue.past.rows.filter((r) => r.tenant === 'Bob Former').map((r) => [r.unit_no, r.owed]), [['102', 1600]]);
  assert.deepEqual(o.overdue.active.rows.filter((r) => r.tenant === 'Bob Former').map((r) => r.unit_no), ['103'], 'his new lease is behind on December');
});
