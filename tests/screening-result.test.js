// What a background check is called, and who may apply: plain rules, tested without a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { incomeResult, screeningResult, missingResults } from '../server/screeningResult.js';
import { readIncome } from '../server/checkr.js';
import { SECTIONS, problem, readSection } from '../server/applicationForm.js';
import { stillUsed } from '../server/stillUsed.js';

const of = (status, ...results) => ({ status, checks: results.map((r, i) => ({ key: `c${i}`, status: r })) });

test('"all clear" needs every result to be there and to say clear', () => {
  assert.equal(screeningResult(of('completed', 'clear', 'clear')), 'clear');
  assert.equal(screeningResult(of('completed', 'clear', null, null)), 'missing', 'the one that was shown as all clear');
  assert.equal(screeningResult(of('completed', null, null)), 'missing');
  assert.equal(screeningResult(of('completed', 'clear', 'something new')), 'missing');
  assert.equal(screeningResult(of('completed')), 'missing');
  assert.equal(screeningResult(of('completed', 'consider', null)), 'review');
  assert.equal(screeningResult(of('pending', 'clear', null)), 'waiting');
  assert.equal(screeningResult(of('waiting_for_applicant', null)), 'waiting');
  assert.equal(screeningResult(of('canceled', null)), 'canceled');
});

test('empty results are counted only once the check has finished', () => {
  assert.equal(missingResults(of('completed', 'consider', null, 'clear', null)).length, 2);
  assert.equal(missingResults(of('completed', 'clear', 'consider')).length, 0);
  assert.equal(missingResults(of('pending', null, null)).length, 0);
});

test('an applicant is 18 or older; the people living with them may be younger', () => {
  const born = SECTIONS.flatMap((s) => s.fields).find((x) => x.key === 'birth_date');
  const day = (years, days = 0) => { const n = new Date(); const d = new Date(n.getFullYear() - years, n.getMonth(), n.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  assert.match(problem(born, day(11)), /18 or older/);
  assert.match(problem(born, day(18, 1)), /18 or older/, 'their birthday is tomorrow');
  assert.match(problem(born, day(-1)), /18 or older/, 'a day still to come');
  assert.equal(problem(born, day(18)), '', '18 today');
  assert.equal(problem(born, day(40)), '');
  assert.match(problem(born, ''), /please answer/);
  assert.match(problem(born, '2020-13-45'), /please check/);
  const people = SECTIONS.find((s) => s.list?.cols.some((c) => c.key === 'birth_date'));
  const child = { name: 'Sam', relationship: 'Son', birth_date: day(5) };
  assert.ok(!readSection(people, { [people.list.key]: [child], ...(people.list.when ? { [people.list.when[0]]: people.list.when[1] } : {}) }).errors.some((e) => /18 or older/.test(e)));
});

test('a row others point at is recognised on old and new PostgreSQL', () => {
  assert.ok(stillUsed({ code: '23503' }) && stillUsed({ code: '23001' }));
  assert.ok(!stillUsed({ code: '23505' }) && !stillUsed(new Error('x')) && !stillUsed(null));
});

// The shapes of Checkr's own practice people (its Testing page): the same "clear" for all four.
const month = (n, net) => ({ month: `2026-${String(n).padStart(2, '0')}`, net_cents: net * 100 });
const paid = (gross, net, months, { bank = 1000, bounced = 0, reasons = [], status = 'clear' } = {}) => ({ created_at: '2026-12-14T10:00:00Z', income_verification: { status,
  summary: { average_monthly_estimated_gross_cents: gross && gross * 100, average_monthly_net_cents: net && net * 100 },
  accounts: [{ current_balance_cents: bank * 100, insufficient_funds_count_last_12_months: bounced, income_streams: [{ net_income_by_month: months }] }],
  income_streams: [{ net_income_by_month: months }], consider_reasons: reasons.map((category) => ({ category })) } });
const steady = paid(6000, 4200, [month(9, 4200), month(10, 4200), month(11, 4200), month(12, 900)]);
const uneven = paid(3284, 2628, [month(8, 2200), month(9, 1800), month(10, 3200), month(11, 3100)]);
const small = paid(250, 250, [month(9, 280), month(10, 200), month(11, 300)], { bank: 150, bounced: 2 });
const look = (report, how) => incomeResult(readIncome(report), how);

test('only the figures are kept from the report, each stream counted once and the month not over left out', () => {
  assert.deepEqual(readIncome(steady), { gross: 6000, net: 4200, low: 4200, bank: 1000, bounced: 0, reasons: [] });
  assert.equal(readIncome({ income_verification: null }), null);
  assert.equal(readIncome({ income_verification: { status: null } }), null, 'not finished yet');
  assert.equal(readIncome(paid(3000, 2500, [month(10, 100), month(11, 2500)])).low, null, 'two months are too few to call it uneven');
});

test('income goes from red to green: not enough, look closer, enough and steady', () => {
  assert.deepEqual([look(steady, { rent: 1500 }).level, look(steady, { rent: 1500 }).label], ['good', 'Good']);
  assert.equal(look(steady, { rent: 1500 }).notes[1], '4 times the rent of $1,500');
  assert.deepEqual([look(steady, { rent: 2500 }).level, look(steady, { rent: 2500 }).label], ['warn', 'Under 3 times the rent']);
  assert.equal(look(steady, { rent: 2500, times: 2 }).level, 'good', 'the office sets how many times');
  assert.deepEqual([look(uneven, { rent: 900 }).level, look(uneven, { rent: 900 }).label], ['warn', 'Up and down']);
  assert.deepEqual([look(small, { rent: 900 }).level, look(small, { rent: 900 }).label], ['bad', 'Less than the rent']);
  assert.ok(look(small, { rent: 900 }).notes.includes('2 bounced payments in 12 months'));
  assert.equal(look(small, { rent: 60 }).label, 'Payments bounced');
  assert.equal(look(steady, {}).level, 'warn', 'never green with no rent to compare with');
});

test('no income, or income Checkr could not confirm, is red and says why', () => {
  assert.equal(look(paid(null, null, []), { rent: 900 }).label, 'No income found');
  const flagged = look(paid(6000, 4200, [], { status: 'consider', reasons: ['some_documents_excluded'] }), { rent: 900 });
  assert.deepEqual([flagged.level, flagged.notes[0]], ['bad', 'Checkr flagged some of their documents as high risk']);
  assert.equal(look(paid(1, 1, [], { status: 'consider', reasons: ['something_new'] }), {}).notes[0], 'The reason is in the report');
  assert.equal(incomeResult(null, { rent: 900 }), null);
});

test('a voucher or a second applicant is not marked red for one income under the whole rent', () => {
  assert.deepEqual([look(small, { rent: 900, voucher: true }).level, look(small, { rent: 900, voucher: true }).label], ['warn', 'Compare with their share of the rent']);
  const two = look(small, { rent: 900, together: true });
  assert.equal(two.level, 'warn');
  assert.ok(two.notes.some((n) => /add both incomes/.test(n)));
});

test('"all clear" is not said of an income that needs a look', () => {
  const all = of('completed', 'clear', 'clear');
  assert.equal(screeningResult({ ...all, income: { level: 'bad' } }), 'income');
  assert.equal(screeningResult({ ...all, income: { level: 'warn' } }), 'income');
  assert.equal(screeningResult({ ...all, income: { level: 'good' } }), 'clear');
  assert.equal(screeningResult({ ...of('completed', 'consider', 'clear'), income: { level: 'bad' } }), 'review');
});
