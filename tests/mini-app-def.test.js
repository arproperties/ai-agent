import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDefinition, describeChanges, computeNumbers, dashboardOf, slug } from '../server/miniAppDef.js';
import { materialRequest } from './helpers/miniApps.js';

const refused = (fn, re) => assert.throws(fn, (e) => e.status === 400 && re.test(e.message));

test('a material request app passes, with keys made from the names', () => {
  const d = checkDefinition(materialRequest());
  assert.deepEqual(d.roles.map((r) => r.key), ['storekeeper', 'admin', 'accountant']);
  assert.deepEqual(d.tables[0].fields.map((f) => f.key), ['item', 'quantity', 'amount', 'delivery_date', 'supplier_email']);
  assert.deepEqual(d.tables[0].steps.map((s) => [s.key, s.role]), [['asked', 'storekeeper'], ['approved', 'admin'], ['paid', 'accountant'], ['received', 'storekeeper']]);
  assert.equal(d.automations[0].do[0].to, 'role:admin');
  assert.equal(d.automations[1].do[1].to_field, 'supplier_email');
  assert.equal(slug('Hollow blocks (pcs)'), 'hollow_blocks_pcs');
});

test('what is not a block is refused, naming it', () => {
  const m = () => materialRequest();
  refused(() => checkDefinition({ ...m(), tables: [] }), /at least one table/);
  refused(() => { const d = m(); d.tables[0].fields[0].type = 'formula'; return checkDefinition(d); }, /"Item".*formula/);
  refused(() => { const d = m(); d.tables[0].fields.push({ name: 'item', type: 'text' }); return checkDefinition(d); }, /both called/);
  refused(() => { const d = m(); d.tables[0].steps[1].role = 'Manager'; return checkDefinition(d); }, /role "Manager"/);
  refused(() => { const d = m(); d.numbers[2].field = 'price'; return checkDefinition(d); }, /field "price"/);
  refused(() => { const d = m(); d.numbers[2].field = 'item'; return checkDefinition(d); }, /not a number/);
  refused(() => { const d = m(); d.automations[1].when.unless_step = 'delivered'; return checkDefinition(d); }, /step "delivered"/);
  refused(() => { const d = m(); d.automations[0].do[0].to = 'Boss'; return checkDefinition(d); }, /"Boss"/);
  refused(() => { const d = m(); d.automations[1].do[1] = { kind: 'draft_email', text: 'x' }; return checkDefinition(d); }, /to whom/);
  refused(() => { const d = m(); d.automations[1].when.field = 'item'; return checkDefinition(d); }, /not a date/);
});

test('numbers and the dashboard are worked out from the rows', () => {
  const d = checkDefinition({ ...materialRequest(), numbers: [...materialRequest().numbers, { name: 'Left', op: 'minus', of: [10000, 'total_spent'] }] });
  const rows = [
    { id: 1, table: 'requests', step: 'asked', data: { item: 'Cement', amount: 1200 } },
    { id: 2, table: 'requests', step: 'paid', data: { item: 'Blocks', amount: '3,800' } },
    { id: 3, table: 'requests', step: 'asked', data: { item: 'Sand' } },
  ];
  const n = computeNumbers(d, rows);
  assert.equal(n.get('requests'), 3);
  assert.equal(n.get('waiting_approval'), 2);
  assert.equal(n.get('total_spent'), 5000);
  assert.equal(n.get('left'), 5000);
  const { dashboard, lists } = dashboardOf(d, rows);
  assert.deepEqual(dashboard.tiles.map((t) => [t.label, t.value]), [['Requests', '3'], ['Waiting approval', '2'], ['Total spent', '5,000 AED']]);
  assert.deepEqual(dashboard.charts[0].items.map((i) => [i.label, i.value]), [['Asked', 2], ['Approved', 0], ['Paid', 1], ['Received', 0]]);
  assert.equal(lists[0].rows.length, 3);
  assert.equal(lists[0].rows[0].step, 'Asked');
});

test('changes are said in words', () => {
  const a = checkDefinition(materialRequest());
  const m = materialRequest();
  m.tables[0].fields.push({ name: 'Supplier', type: 'text' });
  const b = checkDefinition(m);
  assert.deepEqual(describeChanges(a, b), ['Added field in Requests: Supplier']);
  assert.deepEqual(describeChanges(null, a), ['Made the app "Material request"']);
});
