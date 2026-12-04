import test from 'node:test';
import assert from 'node:assert/strict';
import { sortRows } from '../client/src/lib/reportSort.js';

// The boss, 2026-12-04: "for reports there is no way to sort it up based on date and unit number".
const rows = [
  { unit_no: 'GSL 210', received_on: '2026-11-03', amount: 50, tenant: 'b' },
  { unit_no: 'GSL 101', received_on: '2026-12-01', amount: 1000, tenant: null },
  { unit_no: 'GSL 21', received_on: '2026-10-15', amount: 9.5, tenant: 'A' },
];
const pick = (list, k) => list.map((r) => r[k]);

test('no sort keeps the server order', () => {
  assert.equal(sortRows(rows, null), rows);
});
test('unit numbers sort as numbers, not letter by letter', () => {
  assert.deepEqual(pick(sortRows(rows, { key: 'unit_no', kind: 'text', dir: 1 }), 'unit_no'), ['GSL 21', 'GSL 101', 'GSL 210']);
  assert.deepEqual(pick(sortRows(rows, { key: 'unit_no', kind: 'text', dir: -1 }), 'unit_no'), ['GSL 210', 'GSL 101', 'GSL 21']);
});
test('dates sort oldest first, then newest first', () => {
  assert.deepEqual(pick(sortRows(rows, { key: 'received_on', kind: 'date', dir: 1 }), 'received_on'), ['2026-10-15', '2026-11-03', '2026-12-01']);
  assert.deepEqual(pick(sortRows(rows, { key: 'received_on', kind: 'date', dir: -1 }), 'received_on'), ['2026-12-01', '2026-11-03', '2026-10-15']);
});
test('money sorts by value', () => {
  assert.deepEqual(pick(sortRows(rows, { key: 'amount', kind: 'money', dir: 1 }), 'amount'), [9.5, 50, 1000]);
});
test('empty cells go last either way, and case does not matter', () => {
  assert.deepEqual(pick(sortRows(rows, { key: 'tenant', kind: 'text', dir: 1 }), 'tenant'), ['A', 'b', null]);
  assert.deepEqual(pick(sortRows(rows, { key: 'tenant', kind: 'text', dir: -1 }), 'tenant'), ['b', 'A', null]);
});
test('the rows given are not changed', () => {
  const before = pick(rows, 'unit_no');
  sortRows(rows, { key: 'unit_no', kind: 'text', dir: 1 });
  assert.deepEqual(pick(rows, 'unit_no'), before);
});
