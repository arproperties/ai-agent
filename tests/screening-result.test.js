// What a background check is called, and who may apply: plain rules, tested without a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { screeningResult, missingResults } from '../server/screeningResult.js';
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
