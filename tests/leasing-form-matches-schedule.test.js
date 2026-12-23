import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reset, closeDb, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, bookingPayments, changeEnd } from '../server/leasing.js';
import * as names from '../server/chargeNames.js'; // the form imports these

test.after(() => closeDb());

// The lease form's summary (client plan(), fromLines()) is worked out apart from the server's schedule:
// both read from the same lines here must come to the same money, row for row, as the Payments → Schedule tab shows it.
const src = readFileSync(new URL('../client/src/components/Leasing.jsx', import.meta.url), 'utf8');
const pick = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const client = new Function(...Object.keys(names), `${pick('const STEP =', '/** Two or three choices')}; return { plan, chargeLines, fromLines };`)(...Object.values(names));

// Bethany's lease: 30 Sep 2022 to 30 Sep 2023, Tenant 3 + HUD 828, a water charge and a deposit.
const BASE = [
  { label: 'Rent', amount: '3', repeats: true },
  { label: 'Rent – HUD/Agency', amount: '828', repeats: true },
  { label: 'Water/Trash PKG', amount: '40', repeats: true },
  { label: 'Security deposit', amount: '150', on: '2022-09-28' },
];
const CASES = {
  'HUD split, prorated from the first month': { fees: BASE, prorate: 'first' },
  'HUD split, prorated from the second month': { fees: BASE, prorate: 'second' },
  'HUD changes on 1 March': {
    prorate: 'first',
    fees: [
      { label: 'Rent', amount: '3', repeats: true, until: '2023-02-28' },
      { label: 'Rent – HUD/Agency', amount: '828', repeats: true, until: '2023-02-28' },
      { label: 'Rent', amount: '50', repeats: true, from: '2023-03-01' },
      { label: 'Rent – HUD/Agency', amount: '781', repeats: true, from: '2023-03-01' },
      ...BASE.slice(2),
    ],
  },
  // LS-2022-0200 as the staff entered it: rent lines from 1 Oct, the one day in September typed as 28, put off to 1 Oct.
  'rent lines from the 1st after move-in, prorated from the second month': {
    prorate: 'second', part_month_amount: '28',
    fees: [
      { label: 'Rent', amount: '3', repeats: true, from: '2022-10-01', until: '2023-02-28' },
      { label: 'Rent – HUD/Agency', amount: '828', repeats: true, from: '2022-10-01', until: '2023-02-28' },
      { label: 'Rent', amount: '577', repeats: true, from: '2023-03-01', until: '2023-04-30' },
      { label: 'Rent – HUD/Agency', amount: '254', repeats: true, from: '2023-03-01', until: '2023-04-30' },
      { label: 'Rent', amount: '652', repeats: true, from: '2023-05-01', until: '2023-09-30' },
      { label: 'Rent – HUD/Agency', amount: '179', repeats: true, from: '2023-05-01', until: '2023-09-30' },
      { label: 'Security deposit', amount: '150', on: '2022-09-28' },
    ],
    // Twelve full months (October billed on move-in day) and the 28: none lost to a 0 row.
    expect: { total: 10000, onMoveIn: [['', 3], ['HUD/Agency', 828]] },
  },
  'one rent, starting on the 1st, a one-time charge later': {
    start_date: '2022-10-01', end_date: '2023-09-30', prorate: 'first',
    fees: [{ label: 'Rent', amount: '900', repeats: true }, { label: 'Pet fee', amount: '200', on: '2022-11-15' }],
  },
  // By the week: the rent every seven days, the other charges by the month.
  'rent by the week, with a monthly charge and a deposit': {
    start_date: '2022-10-05', end_date: '2023-01-04', rent_period: 'week', payment_frequency: 'weekly', prorate: null,
    fees: [{ label: 'Rent', amount: '495', repeats: true }, { label: 'Parking', amount: '25', repeats: true }, { label: 'Security deposit', amount: '250', on: '2022-10-05' }],
  },
  'rent by the week, the last one by the days stayed': {
    start_date: '2022-10-05', end_date: '2022-10-28', rent_period: 'week', payment_frequency: 'weekly', prorate: null, last_part: 'days',
    fees: [{ label: 'Rent', amount: '495', repeats: true }],
  },
  // Ended in the middle of a month: in full or by the days, as was said then.
  'on the 1st, the last month in full though it ends inside it': {
    start_date: '2022-10-12', end_date: '2023-03-10', prorate: 'first', last_part: 'full', fees: [{ label: 'Rent', amount: '1050', repeats: true }],
  },
  'from the move-in day, the last month by the days stayed': {
    start_date: '2022-10-12', end_date: '2023-03-20', prorate: null, last_part: 'days', fees: [{ label: 'Rent', amount: '1050', repeats: true }],
  },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`form summary = Schedule tab: ${name}`, async () => {
    await reset();
    const staff = await makeUser('Staff');
    const co = await create('company', { name: 'ACE' });
    const bl = await create('building', { name: 'Gates' }, co.id);
    const u = await create('unit', { unit_no: '304' }, bl.id);
    const { expect, ...given } = c;
    const v = { start_date: '2022-09-30', end_date: '2023-09-30', rent_period: 'month', payment_frequency: 'monthly', discounts: [], tax_percent: '', part_month_amount: '', ...given };
    const lease = client.fromLines(v);
    const sum = client.plan(lease);
    const bk = await createBooking({ ...lease, unit_id: u.id, status: 'confirmed', tenant: { full_name: 'Bethany', phone: '050 123 4567' } }, staff);
    if (v.last_part) await changeEnd(bk.id, v.end_date, staff, { last: v.last_part }); // said when a lease is ended
    const rows = await bookingPayments(bk.id, v.start_date);
    const money = (list) => Math.round(list.reduce((t, r) => t + r.amount, 0) * 100) / 100;
    const r2 = (n) => Math.round(n * 100) / 100;
    const notDeposit = rows.filter((r) => r.kind !== 'deposit');
    assert.equal(money(notDeposit), r2(sum.total), 'whole stay');
    assert.equal(money(rows.filter((r) => r.due_date <= v.start_date)), r2(sum.first), 'to collect on the first day (a deposit charged before it too)');
    assert.equal(money(rows.filter((r) => r.kind === 'deposit')), sum.deposit, 'deposit');
    if (expect) {
      assert.equal(money(notDeposit), expect.total, 'the whole stay, every month billed');
      assert.deepEqual(rows.filter((r) => r.kind === 'rent' && r.due_date === v.start_date).map((r) => [r.label, r.amount]), expect.onMoveIn, 'move-in day: the next month, split as that month');
    }
    if (sum.second) assert.equal(money(rows.filter((r) => r.kind === 'rent' && r.due_date === sum.second.due)), r2(sum.second.amount), 'prorated rent on the next 1st');
    // The form opened again shows the lines it was saved with.
    const back = client.chargeLines(bk).map((f) => [f.label, Number(f.amount), f.from || f.on || '', f.until || '']);
    const typed = c.fees.map((f) => [f.label, Number(f.amount), f.from || f.on || '', f.until || '']);
    assert.deepEqual(back.sort(), typed.sort(), 'reopened');
  });
}
