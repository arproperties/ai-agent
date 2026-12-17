import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, closeDb, db, makeUser, giveModules } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addTenant, createBooking, confirmBooking, renewBooking, bookingPayments, recordPayment, schedule, total, overview } from '../server/leasing.js';
import { report, REPORTS } from '../server/leasingReports.js';
import { createExpense } from '../server/expenses.js';
import { createWorkOrder } from '../server/workOrders.js';
import { leasingKit } from '../server/leasingKit.js';
import { listAlerts, runAlerts, saveSettings, getSettings, isQuiet } from '../server/leasingAlerts.js';

test.after(() => closeDb());

const AT = '2026-10-10';

// Sara: a two-month stay in 101, September part paid. Omar: a year's lease of 102 starting
// today, paid quarterly, Emirates ID expiring in 26 days. 103 has never been let.
async function books() {
  await reset();
  const master = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const staff = await makeUser('Staff');
  await giveModules(staff, 'alerts');
  const c = await create('company', { name: 'ACE' });
  const b = await create('building', { name: 'Tower' }, c.id);
  const [u1, u2] = [await create('unit', { unit_no: '101', type: '1BR' }, b.id), await create('unit', { unit_no: '102' }, b.id)];
  await create('unit', { unit_no: '103' }, b.id);
  const sara = await createBooking({ unit_id: u1.id, start_date: '2026-09-15', end_date: '2026-11-14', rent_amount: 4500, status: 'confirmed', tenant: { full_name: 'Sara', phone: '050' } }, staff);
  const omar = await addTenant({ full_name: 'Omar', emirates_id_expiry: '2026-11-05' });
  const lease = await createBooking({ unit_id: u2.id, tenant_id: omar.id, start_date: AT, end_date: '2027-10-09', rent_amount: 60000, rent_period: 'year',
    payment_frequency: 'quarterly', contract_no: 'EJ-1', status: 'confirmed' }, staff);
  // Sara's booking was confirmed three days ago (UAE), with no contract since.
  await db.prepare('UPDATE lease_bookings SET created_at = ? WHERE id = ?').run(Date.UTC(2026, 9, 7, 6) / 1000, sara.id);
  const [sep] = await bookingPayments(sara.id, AT);
  await recordPayment(sep.id, { amount: 2000, method: 'transfer', received_on: '2026-10-05', reference: 'TT-1' }, staff, AT);
  return { master, staff, c, b, sara, omar, lease };
}

test('reports: rent roll, aging, collections, expiring, vacancy and a tenant statement', async () => {
  const { b, sara, omar } = await books();

  const day = await report('daily', {}, AT);
  assert.deepEqual(day.rows.map((r) => [r.what, r.tenant, r.unit_no, r.amount]), [['Due, not paid', 'Omar', '102', 15000], ['Move-in', 'Omar', '102', undefined]]);
  assert.deepEqual(day.summary.slice(0, 5).map((x) => x.value), [0, 0, 15000, 15000, 1]);
  const fifth = await report('daily', { day: '2026-10-05' }, AT);
  assert.deepEqual(fifth.rows.map((r) => [r.what, r.tenant, r.detail, r.amount, r.by]), [['Payment received', 'Sara', 'Rent · Bank transfer · TT-1', 2000, 'Staff']]);
  assert.equal(fifth.subtitle, 'All companies · 10/05/2026');
  await assert.rejects(report('daily', { day: '2026-10-11' }, AT), /has not happened yet/);

  const roll = await report('rent-roll', {}, AT);
  assert.deepEqual(roll.rows.map((r) => [r.unit_no, r.status, r.tenant, r.rent, r.owed]),
    [['101', 'Overdue', 'Sara', 4500, 2500], ['102', 'Occupied', 'Omar', 5000, null], ['103', 'Vacant', undefined, null, null]]);
  assert.deepEqual(roll.total, { rent: 9500, owed: 2500 });
  assert.equal(roll.subtitle, 'All companies');
  assert.equal((await report('rent-roll', { building_id: b.id }, AT)).subtitle, 'Tower, ACE');
  assert.equal((await report('rent-roll', { building_id: b.id + 1 }, AT)).rows.length, 0);

  const aging = await report('aging', {}, AT);
  assert.deepEqual(aging.rows.map((r) => [r.tenant, r.b0, r.b1, r.owed, r.days]), [['Sara', 2500, 0, 2500, 25]]);
  assert.equal(aging.total.owed, 2500);

  const got = await report('collections', {}, AT);
  assert.deepEqual(got.rows.map((r) => [r.received_on, r.tenant, r.method, r.reference, r.amount, r.recorded_by]), [['2026-10-05', 'Sara', 'Bank transfer', 'TT-1', 2000, 'Staff']]);
  assert.deepEqual([got.from, got.to, got.total.amount], ['2026-10-01', AT, 2000]);
  assert.equal((await report('collections', { from: '2026-09-01', to: '2026-09-30' }, AT)).rows.length, 0);
  await assert.rejects(report('collections', { from: '2026-10-02', to: '2026-10-01' }, AT), /before the start/);

  assert.deepEqual((await report('expiring', { days: 60 }, AT)).rows.map((r) => [r.tenant, r.days_left, r.renewal, r.kind]), [['Sara', 35, 'Not renewed', 'Short stay']]);
  assert.equal((await report('expiring', { days: 30 }, AT)).rows.length, 0);

  const empty = await report('vacancy', {}, AT);
  assert.deepEqual(empty.rows.map((r) => [r.unit_no, r.days_vacant]), [['103', null]]);

  const st = await report('statement', { tenant_id: sara.tenant_id }, AT);
  assert.deepEqual(st.rows.map((r) => [r.date, r.charge, r.payment, r.balance]), [['2026-09-15', 4500, null, 4500], ['2026-10-05', null, 2000, 2500]]);
  assert.equal(st.summary.at(-1).label, 'Next due 2026-10-15');
  assert.deepEqual((await report('statement', { tenant_id: omar.id }, AT)).rows.map((r) => [r.date, r.charge, r.balance]), [[AT, 15000, 15000]]);
  await assert.rejects(report('statement', {}, AT), /Choose a tenant/);
  await assert.rejects(report('nope', {}, AT), /No such report/);
});

test('the delinquency list: who is behind, for what, since when, and the last payment', async () => {
  const { b, sara, omar, lease } = await books();
  const list = await report('delinquency', {}, AT);
  assert.deepEqual(list.rows.map((r) => [r.tenant, r.status, r.unit_no, r.phone, r.rent_due, r.late, r.other, r.owed, r.since, r.days, r.paid_on, r.paid, r.end_date]),
    [['Sara', 'Current', '101', '050', 2500, null, null, 2500, '2026-09-15', 25, '2026-10-05', 2000, '2026-11-14']]);
  assert.deepEqual(list.rows[0].lines, [{ what: 'Rent', due: '2026-09-15', amount: 4500, paid: 2000, left: 2500, days: 25 }]);
  assert.equal(list.subtitle, 'All companies · current tenants');
  assert.ok(list.columns.filter((c) => ['late', 'other', 'agency', 'credit', 'company'].includes(c.key)).every((c) => c.off), 'the empty ones start hidden');

  // A late fee, a charge, the agency's share of the rent and a credit, each in its own column; what is due today is not late.
  const add = (kind, label, due, amount) => db.prepare('INSERT INTO lease_installments (booking_id, kind, label, due_date, amount) VALUES (?, ?, ?, ?::date, ?) RETURNING id').get(sara.id, kind, label, due, amount);
  await add('late', '2026-09-15', '2026-09-20', 50);
  await add('charge', 'Broken window', '2026-06-01', 120);
  await add('rent', 'HUD/Agency', '2026-09-15', 700);
  await add('charge', 'Key', AT, 10);
  const credit = await add('credit', 'Credit', '2026-10-05', 0);
  await db.prepare("INSERT INTO lease_payments (installment_id, amount, method, received_on) VALUES (?, 30, 'cash', '2026-10-05')").run(credit.id);
  const full = await report('delinquency', { building_id: b.id }, AT);
  const [r] = full.rows;
  assert.deepEqual([r.rent_due, r.agency, r.late, r.other, r.owed, r.credit, r.since, r.days, r.paid], [2500, 700, 50, 120, 3370, 30, '2026-06-01', 131, 2030]);
  assert.deepEqual(r.lines.map((l) => [l.what, l.left]), [['Broken window', 120], ['Rent', 2500], ['Rent · HUD/Agency', 700], ['Late fee (rent due 09/15/2026)', 50]]);
  assert.deepEqual(full.total, { rent_due: 2500, agency: 700, late: 50, utilities: 0, court: 0, other: 120, owed: 3370 });
  assert.equal(r.other_what, 'Broken window');
  assert.deepEqual(full.summary.map((x) => x.value), [3370, 1, 3250, 0, 0, 120]);
  assert.equal(full.total.owed, (await report('aging', {}, AT)).total.owed, 'the same money as the overdue report');
  assert.ok(full.columns.filter((c) => ['late', 'other', 'agency', 'credit'].includes(c.key)).every((c) => !c.off));

  // What came over from Rent Manager only has its name to go by: it stands with its own kind, and the rest is named.
  const brought = [['Rent - November Rent', 600], ['Prorated rent', 100], ['Rent - HUD (Legacy) portion', 300], ['Late Charge', 35], ['Late Charge adjustment - now $50', 15], ['water and trash', 52], ['Electric Utility - ENTERGY', 34],
    ['Court Cost - COURT 12/21', 204], ['COURT COST', 100], ['Pet Rent', 10], ['pet rent - second pet', 10], ['Washer/dryer rental', 100], ['Reletting fee + October Rent', 1000]];
  const ids = [];
  for (const [i, [label, amount]] of brought.entries()) ids.push((await add('charge', label, `2026-08-${10 + i}`, amount)).id);
  const [m] = (await report('delinquency', { building_id: b.id }, AT)).rows;
  assert.deepEqual([m.rent_due, m.agency, m.late, m.utilities, m.court, m.other, m.owed], [3200, 1000, 100, 86, 304, 1240, 5930]);
  assert.equal(m.other_what.toLowerCase(), 'broken window, pet rent, washer/dryer rental, reletting fee + october rent');
  await db.prepare(`DELETE FROM lease_installments WHERE id IN (${ids.map(() => '?').join(', ')})`).run(...ids);

  // Once Sara has left, the debt is in the moved-out list, and Omar, who never paid, is in today's.
  const later = '2026-12-01';
  const now = await report('delinquency', {}, later);
  assert.deepEqual(now.rows.map((x) => [x.tenant, x.status, x.paid_on, x.paid]), [['Omar', 'Current', null, null]]);
  assert.equal(now.summary.at(-1).label, 'Owed by tenants who left');
  const gone = await report('delinquency', { who: 'former' }, later);
  assert.deepEqual(gone.rows.map((x) => [x.tenant, x.status]), [['Sara', 'Moved out']]);
  assert.equal(now.summary.at(-1).value, gone.total.owed);
  assert.equal(gone.total.owed, (await report('former', {}, later)).total.owed);
  assert.deepEqual((await report('delinquency', { who: 'all' }, later)).rows.map((x) => x.tenant).sort(), ['Omar', 'Sara']);
  assert.equal((await report('delinquency', { who: 'anything' }, later)).who, 'current');
  assert.ok(lease.id && omar.id);

  const said = (await leasingKit({ id: 1, role: 'master' }).run({ id: 'x', name: 'leasing_report', input: { report: 'delinquency', who: 'all' } })).content;
  assert.match(said, /Broken window \| Due: 2026-06-01/);
});

test('every report takes dates: the days asked for, the charges due in them, or the books as they stood', async () => {
  const { staff, sara, omar, b } = await books();
  const [, oct] = await bookingPayments(sara.id, '2026-10-20');
  await recordPayment(oct.id, { amount: 1000, method: 'cash', received_on: '2026-10-18' }, staff, '2026-10-20');
  const T = '2026-10-20';
  const say = (r) => r.subtitle.split(' · ').slice(1).join(' · ');

  // Several days of the daily report, in order, with a date on each line; "this month" stops at today.
  const days = await report('daily', { from: '2026-10-01', to: '2026-10-31' }, T);
  assert.deepEqual(days.rows.map((r) => [r.date, r.what, r.tenant]), [['2026-10-05', 'Payment received', 'Sara'], ['2026-10-07', 'Lease made', 'Sara'], ['2026-10-10', 'Due, not paid', 'Omar'], ['2026-10-10', 'Move-in', 'Omar'],
    ['2026-10-15', 'Due, not paid', 'Sara'], ['2026-10-18', 'Payment received', 'Sara']]);
  assert.equal(say(days), '10/01/2026 to 10/20/2026');
  assert.ok(!days.columns.find((c) => c.key === 'date').off);
  assert.ok((await report('daily', {}, T)).columns.find((c) => c.key === 'date').off);
  await assert.rejects(report('daily', { from: '2026-10-21' }, T), /has not happened yet/);

  // What fell due in the dates, in the three reports of who owes.
  const oneMonth = { from: '2026-10-01', to: '2026-10-12' };
  const due = await report('delinquency', oneMonth, T);
  assert.deepEqual(due.rows.map((r) => [r.tenant, r.owed, r.days]), [['Omar', 15000, 10]]);
  assert.equal(say(due), 'current tenants, due 10/01/2026 to 10/12/2026');
  assert.deepEqual((await report('aging', oneMonth, T)).rows.map((r) => [r.tenant, r.owed]), [['Omar', 15000]]);
  assert.deepEqual((await report('delinquency', { to: '2026-09-30' }, T)).rows.map((r) => [r.tenant, r.owed, r.lines.length]), [['Sara', 2500, 1]]);
  assert.deepEqual((await report('former', { who: 'former', from: '2026-10-01' }, '2026-12-01')).rows.map((r) => [r.tenant, r.owed]), [['Sara', 3500]]);
  assert.equal((await report('former', { to: '2026-09-30' }, '2026-12-01')).total.owed, 2500);
  await assert.rejects(report('delinquency', { from: '2026-10-02', to: '2026-10-01' }, T), /before the start/);

  // As it stood on an earlier day: before her payment of the 5th, the whole of September was owed.
  const before = await report('delinquency', { as_of: '2026-10-04' }, T);
  assert.deepEqual(before.rows.map((r) => [r.tenant, r.owed, r.paid_on]), [['Sara', 4500, null]]);
  assert.equal(before.generated, '2026-10-04');
  assert.deepEqual((await report('rent-roll', { as_of: '2026-10-04' }, T)).rows.map((r) => [r.unit_no, r.status, r.owed]), [['101', 'Overdue', 4500], ['102', 'Vacant', null], ['103', 'Vacant', null]]);
  assert.deepEqual((await report('vacancy', { as_of: '2026-10-04' }, T)).rows.map((r) => [r.unit_no, r.next_tenant]).sort(), [['102', 'Omar'], ['103', undefined]]);
  await assert.rejects(report('rent-roll', { as_of: '2026-10-21' }, T), /has not happened yet/);
  assert.equal((await report('rent-roll', {}, T)).generated, T);

  // Leases that end in the dates, those already over too.
  const ends = await report('expiring', { from: '2026-11-01', to: '2026-11-30' }, '2026-12-01');
  assert.deepEqual(ends.rows.map((r) => [r.tenant, r.days_left, r.renewal]), [['Sara', -17, 'Not renewed']]);
  assert.equal(say(ends), 'ending 11/01/2026 to 11/30/2026');

  // A statement for some dates opens with the balance before them and ends on the same balance.
  const all = await report('statement', { tenant_id: sara.tenant_id }, T);
  const part = await report('statement', { tenant_id: sara.tenant_id, from: '2026-10-01' }, T);
  assert.deepEqual(part.rows.map((r) => [r.date, r.charge, r.payment, r.balance]), [['2026-10-01', null, null, 4500], ['2026-10-05', null, 2000, 2500], ['2026-10-15', 4500, null, 7000], ['2026-10-18', null, 1000, 6000]]);
  assert.equal(part.total.balance, all.total.balance);
  assert.equal((await report('statement', { tenant_id: sara.tenant_id, to: '2026-09-30' }, T)).total.balance, 4500);

  // Expenses and work orders, by the day they were paid or reported, for a company or a building.
  const other = await create('building', { name: 'Annex' }, (await create('company', { name: 'Second' })).id);
  for (const [kind, id, name] of [['Account', 'B1', 'Bank'], ['Account', 'E1', 'Repairs:Plumbing'], ['Vendor', 'V1', 'Joe Plumbing']]) await db.prepare('INSERT INTO qb_lists (kind, list_id, name, full_name, type) VALUES (?, ?, ?, ?, ?)').run(kind, id, name, name, id === 'B1' ? 'Bank' : 'Expense');
  const spend = (paid_on, building_id, amount) => createExpense({ paid_on, vendor_list_id: 'V1', pay_from: 'B1', memo: 'Sink', building_id, lines: [{ account_list_id: 'E1', amount }] }, null, staff, T);
  await spend('2026-09-30', b.id, 10); await spend('2026-10-02', b.id, 180); await spend('2026-10-03', other.id, 75);
  const spent = await report('expenses', {}, T);
  assert.deepEqual(spent.rows.map((r) => [r.paid_on, r.vendor, r.building, r.account, r.amount]), [['2026-10-02', 'Joe Plumbing', 'Tower', 'Repairs:Plumbing', 180], ['2026-10-03', 'Joe Plumbing', 'Annex', 'Repairs:Plumbing', 75]]);
  assert.equal(spent.total.amount, 255);
  assert.equal((await report('expenses', { building_id: b.id, from: '2026-09-01' }, T)).total.amount, 190);
  assert.equal((await report('expenses', { company_id: (await db.prepare("SELECT id FROM prop_companies WHERE name = 'Second'").get()).id }, T)).total.amount, 75);
  const unit = (await db.prepare("SELECT id FROM prop_units WHERE unit_no = '101'").get()).id;
  await createWorkOrder({ unit_id: unit, detail: 'Leak', reported_on: '2026-09-20' }, staff, T);
  await createWorkOrder({ unit_id: unit, detail: 'No heat', reported_on: '2026-10-11', assigned_to: 'Joe' }, staff, T);
  assert.deepEqual((await report('work-orders', {}, T)).rows.map((r) => [r.detail, r.status, r.days]), [['No heat', 'Assigned', 9], ['Leak', 'Open', 30]]);
  assert.deepEqual((await report('work-orders', { from: '2026-10-01' }, T)).rows.map((r) => r.detail), ['No heat']);
  assert.equal((await report('work-orders', { building_id: other.id }, T)).rows.length, 0);
  assert.ok(omar.id);

  // Whatever is asked, the columns have names of their own and at least one is shown.
  for (const name of Object.keys(REPORTS)) {
    const { columns } = await report(name, { tenant_id: sara.tenant_id }, T);
    assert.equal(new Set(columns.map((c) => c.key)).size, columns.length, name);
    assert.ok(columns.some((c) => !c.off), name);
  }
});

test('alerts: what is open, who is buzzed, and never twice', async () => {
  const { master, staff } = await books();

  const open = await listAlerts({}, AT);
  assert.deepEqual(open.map((a) => [a.rule, a.tenant, a.level, a.fires]),
    [['overdue', 'Sara', 'bad', false], ['due', 'Omar', 'warn', true], ['contract', 'Sara', 'warn', true], ['eid', 'Omar', 'warn', false]]);
  assert.equal(open[0].title, 'Sara owes USD 2,500');
  assert.equal(open[1].title, 'Omar: USD 15,000 is due today');

  assert.deepEqual(await runAlerts(AT, 23), [], 'nothing goes out in the quiet hours');
  const sent = await runAlerts(AT, 9);
  // Sara is 25 days late, which is not one of the rule's days, but nobody has been told yet: it goes.
  assert.deepEqual(sent.find((n) => n.user_id === staff), { user_id: staff, title: 'Sara owes USD 2,500', body: 'Unit 101, Tower · 25 days late — and 2 more' });
  assert.deepEqual(sent.find((n) => n.user_id === master), { user_id: master, title: 'Leasing today', body: 'Today: 1 due (USD 15,000), 1 overdue (USD 2,500)' });
  assert.deepEqual(await runAlerts(AT, 10), [], 'the same day again sends nothing');

  // The master changes the rules: day 25 is now a day to chase, and due-today is off.
  const cfg = await saveSettings({ overdue: { days: '25, 1' }, due: { on: false }, quiet: { from: 0, to: 0 } });
  assert.deepEqual([cfg.overdue.days, cfg.due.on, cfg.upcoming.days], [[1, 25], false, 3]);
  assert.deepEqual(await getSettings(), cfg);
  assert.deepEqual((await listAlerts({}, AT)).map((a) => [a.rule, a.fires]), [['overdue', true], ['contract', true], ['eid', false]]);
  // The next day Omar is a day late, which is a day to chase. Sara, already told, waits for her next day.
  const next = await runAlerts('2026-10-11', 23);
  assert.deepEqual(next.find((n) => n.user_id === staff), { user_id: staff, title: 'Omar owes USD 15,000', body: 'Unit 102, Tower · 1 day late' });
  assert.deepEqual(next.find((n) => n.user_id === master), { user_id: master, title: 'Leasing today', body: 'Today: 0 due (USD 0), 2 overdue (USD 17,500)' });
  // The day after, nothing new is late: staff hear only that Sara's October rent is three days off, the master gets the morning total.
  assert.deepEqual((await runAlerts('2026-10-12', 23)).map((n) => [n.user_id, n.title]).sort(), [[master, 'Leasing today'], [staff, 'Sara: USD 4,500 is due in 3 days']]);
  await assert.rejects(saveSettings({ upcoming: { days: 99 } }), /whole number from 0 to 60/);
  await assert.rejects(saveSettings({ ending: { lease: '' } }), /between one and eight/);

  assert.deepEqual([isQuiet({ from: 22, to: 8 }, 23), isQuiet({ from: 22, to: 8 }, 7), isQuiet({ from: 22, to: 8 }, 8), isQuiet({ from: 1, to: 5 }, 3), isQuiet({ from: 0, to: 0 }, 3)],
    [true, true, false, true, false]);
});

test('rent that goes unpaid stays in sight across a renewal and after the tenant has left', async () => {
  const { staff, sara } = await books();

  // A year written 16 March to 16 March is twelve payments, and they add up to the rent to the fil.
  const year = schedule({ start_date: '2026-03-16', end_date: '2027-03-16', rent_amount: 62000, rent_period: 'year', payment_frequency: 'monthly' });
  assert.deepEqual([year.length, year.at(-1).due, total(year)], [12, '2027-02-16', 62000]);

  // Sara renews still owing 2,500 of September and all of October, and pays the first month of the renewal.
  const again = await renewBooking(sara.id, staff);
  await confirmBooking(again.id, staff);
  const [nov] = await bookingPayments(again.id, '2026-11-20');
  await recordPayment(nov.id, { amount: 4500, method: 'cash', received_on: '2026-11-15' }, staff, '2026-11-20');
  const roll = await report('rent-roll', {}, '2026-11-20');
  assert.deepEqual(roll.rows.filter((r) => r.unit_no === '101').map((r) => [r.tenant, r.status, r.owed]), [['Sara', 'Overdue', 7000]], 'the old booking is still owed on her unit');
  assert.equal(roll.summary.some((f) => f.label === 'Owed by tenants who left'), false);

  // By February she has gone, owing December as well. The unit is empty; the debt is not forgotten.
  const feb = await report('rent-roll', {}, '2027-02-01');
  assert.deepEqual(feb.rows.filter((r) => r.unit_no === '101').map((r) => [r.status, r.owed]), [['Vacant', null]]);
  assert.deepEqual(feb.summary.at(-1), { label: 'Owed by tenants who left', value: 11500, kind: 'money' });
  // She has left, so she is off the overdue list and on the former tenants' list (the boss, 2026-12-04).
  assert.deepEqual((await report('aging', {}, '2027-02-01')).rows.filter((r) => r.tenant === 'Sara'), []);
  assert.deepEqual((await report('former', {}, '2027-02-01')).rows.filter((r) => r.tenant === 'Sara').map((r) => r.owed), [7000, 4500], 'a line for each of her bookings');
  // Nor is she on the Alerts page: overdue alerts are for people still living here (Francis, 2026-12-11).
  assert.equal((await listAlerts({}, '2027-02-01')).some((a) => a.rule === 'overdue' && a.tenant === 'Sara'), false);

  // The overview's bands and the report's bands are the same figures.
  const o = await overview({}, '2027-02-01');
  const bands = (await report('aging', {}, '2027-02-01')).total;
  assert.deepEqual(o.overdue.aging.map((x) => x.amount), [bands.b0, bands.b1, bands.b2, bands.b3]);
  assert.equal(o.overdue.total, bands.owed);
});

test('overview: any range of dates, by month, or by quarter past two years (Francis, 2026-12-12)', async () => {
  await books();
  // September: Sara's rent of 4,500, 2,000 of it paid.
  const sep = await overview({ from: '2026-09-01', to: '2026-09-30' }, AT);
  assert.deepEqual(sep.collection, { due: 4500, collected: 2000 });
  assert.deepEqual(sep.monthly.map((m) => [m.month, m.span, m.due, m.collected, m.inPeriod]), [['2026-09', 'month', 4500, 2000, true]]);
  assert.deepEqual(sep.range, { from: '2026-09-01', to: '2026-09-30', span: 'month' });

  // From the 16th of September the 15th is left out; October has Omar's quarter and Sara's month.
  const part = await overview({ from: '2026-09-16', to: '2026-10-31' }, AT);
  assert.deepEqual(part.monthly.map((m) => [m.month, m.due]), [['2026-09', 0], ['2026-10', 19500]]);
  assert.deepEqual(part.collection, { due: 19500, collected: 0 });
  assert.deepEqual(part.methods.find((x) => x.key === 'transfer').amount, 0, 'the September payment is outside the range');

  // Three years: a bar a quarter.
  const long = await overview({ from: '2024-01-01', to: '2026-12-31' }, AT);
  assert.equal(long.monthly.length, 12);
  assert.ok(long.monthly.every((m) => m.span === 'quarter'));
  assert.deepEqual(long.monthly.slice(-2).map((m) => [m.month, m.due, m.collected]), [['2026-07', 4500, 2000], ['2026-10', 19500, 0]]);
  assert.deepEqual(long.collection, { due: 24000, collected: 2000 });

  await assert.rejects(overview({ from: '2026-10-01', to: '2026-09-01' }, AT), /before the start/);
  await assert.rejects(overview({ from: '2026-13-01', to: '2026-12-01' }, AT), /date/i);
  // No range: as before, the last twelve months.
  assert.equal((await overview({ months: 3 }, AT)).monthly.length, 12);
});
