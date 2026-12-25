import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, makeAgent, closeDb, db } from './helpers/db.js';
import { saveProject } from '../server/projects.js';
import { proposeContract, proposeBill, proposePayment, proposeMilestones, saveMoneyCard, projectBook } from '../server/projectMoney.js';
import { boardView, changeBoard, boardKit, cleanPanel, resolvePanel, DEFAULT_BOARD } from '../server/projectBoard.js';

test.after(() => closeDb());

// A project with one contract, two bills (one paid, one not), two payments in two months and a milestone.
async function setup() {
  await reset();
  const boss = { id: await makeUser('Boss'), role: 'master', name: 'Boss' };
  const francis = { id: await makeUser('Francis'), role: 'user', name: 'Francis' };
  const other = { id: await makeUser('Other'), role: 'user', name: 'Other' };
  await db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?)').run(francis.id, 'project_money');
  const p = await saveProject(boss, null, { name: 'Test School', agent_id: await makeAgent(boss.id, 'Director'), members: [] });
  const conv = (await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(boss.id, 'x')).id;
  const ctx = { conversationId: conv };
  const save = async (c) => saveMoneyCard(boss, c.id);
  const c = await save(await proposeContract(boss, { contractor: 'Builder Co LLC', value: 1_000_000, retention_pct: 10, advance_pct: 0 }, ctx));
  await save(await proposeMilestones(boss, { contract_id: c.saved_id, items: [{ title: 'Raft', amount: 400_000, target_date: '2026-01-31' }] }, ctx));
  await save(await proposeBill(boss, { contract_id: c.saved_id, number: 'B1', bill_date: '2026-01-31', work: 100_000, retention: 10_000, taxable: 90_000, vat: 4_500, total: 94_500, parts: [{ milestone: 'Raft', amount: 100_000 }] }, ctx));
  await save(await proposeBill(boss, { contract_id: c.saved_id, number: 'B2', bill_date: '2026-02-28', work: 50_000, retention: 5_000, taxable: 45_000, vat: 2_250, total: 47_250 }, ctx));
  await save(await proposePayment(boss, { contract_id: c.saved_id, paid_on: '2026-02-05', amount: 50_000 }, ctx));
  await save(await proposePayment(boss, { contract_id: c.saved_id, paid_on: '2026-03-05', amount: 44_500 }, ctx));
  return { boss, francis, other, projectId: p.project.id };
}

test('everyone starts from the page as built, and each person changes only their own board', async () => {
  const s = await setup();
  const first = await boardView(s.francis, s.projectId);
  assert.deepEqual(first.panels.map((p) => p.id), DEFAULT_BOARD.map((p) => p.id));
  assert.equal(first.custom, false);
  await changeBoard(s.francis, 'Test School', [{ op: 'add', at: 'top', panel: { view: 'line', source: 'payments_by_month', title: 'Paid per month' } }, { op: 'remove', id: 'lpos' }]);
  const mine = await boardView(s.francis, s.projectId);
  assert.equal(mine.panels[0].title, 'Paid per month');
  assert.ok(!mine.panels.some((p) => p.id === 'lpos'));
  // The boss's page is untouched.
  assert.deepEqual((await boardView(s.boss, s.projectId)).panels.map((p) => p.id), DEFAULT_BOARD.map((p) => p.id));
  // Someone without the module has no board and cannot change one.
  assert.equal(await boardView(s.other, s.projectId), null);
  await assert.rejects(changeBoard(s.other, 'Test School', [{ op: 'reset' }]), /Not available/);
});

test('a panel shows today\'s records, worked out in code: a payment saved later is on it', async () => {
  const s = await setup();
  const book = await projectBook(s.boss, s.projectId);
  const line = resolvePanel(cleanPanel({ view: 'line', source: 'payments_by_month' }, 'p1'), book);
  assert.deepEqual(line.dashboard.charts[0].items.map((i) => [i.label, i.value]), [['2026-02', 50_000], ['2026-03', 44_500]]);
  const bars = resolvePanel(cleanPanel({ view: 'bar', source: 'bills', metric: 'open' }, 'p2'), book);
  // B1 is paid by the two payments (oldest first), B2 not at all.
  assert.equal(bars.dashboard.charts[0].items.find((i) => i.label === 'B1').value, 0);
  assert.equal(bars.dashboard.charts[0].items.find((i) => i.label === 'B2').value, 47_250);
  assert.equal(bars.dashboard.charts[0].items.find((i) => i.label === 'B2').color, 'red');
  const unpaid = resolvePanel(cleanPanel({ view: 'table', source: 'bills', filter: { status: 'unpaid' } }, 'p3'), book);
  assert.deepEqual(unpaid.table.rows.map((r) => r[0]), ['B2']);
  const gauge = resolvePanel(cleanPanel({ view: 'gauge', source: 'milestones', metric: 'certified' }, 'p4'), book);
  assert.deepEqual(gauge.dashboard.charts[0].items.map((i) => [i.label, i.value, i.max]), [['Raft', 100_000, 400_000]]);
  const timeline = resolvePanel(cleanPanel({ view: 'timeline', source: 'milestones' }, 'p5'), book);
  assert.equal(timeline.dashboard.charts[0].items[0].date, '2026-01-31');
  // A payment saved after the panel was made shows on it.
  await changeBoard(s.boss, null, [{ op: 'add', panel: { view: 'tiles', source: 'totals', metric: 'paid' } }]);
  const before = (await boardView(s.boss, s.projectId)).panels.at(-1);
  assert.equal(before.dashboard.tiles[0].value, 'AED 94,500.00');
  const conv = (await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(s.boss.id, 'y')).id;
  const contract = (await db.prepare('SELECT id FROM project_contracts').get()).id;
  await saveMoneyCard(s.boss, (await proposePayment(s.boss, { contract_id: contract, paid_on: '2026-03-20', amount: 47_250 }, { conversationId: conv })).id);
  assert.equal((await boardView(s.boss, s.projectId)).panels.at(-1).dashboard.tiles[0].value, 'AED 141,750.00');
});

test('changes can be moved, resized, undone one by one and reset; wrong ones say what is possible', async () => {
  const s = await setup();
  await changeBoard(s.boss, null, [{ op: 'add', panel: { view: 'donut', source: 'contractors', metric: 'paid', title: 'Who got paid' } }]);
  await changeBoard(s.boss, null, [{ op: 'move', id: 'Who got paid', to: 'top' }]);
  await changeBoard(s.boss, null, [{ op: 'update', id: 'warnings', set: { size: 'half' } }]);
  let v = await boardView(s.boss, s.projectId);
  assert.equal(v.panels[0].title, 'Who got paid');
  assert.equal(v.panels.find((p) => p.id === 'warnings').size, 'half');
  await changeBoard(s.boss, null, [{ op: 'undo' }]);
  v = await boardView(s.boss, s.projectId);
  assert.equal(v.panels.find((p) => p.id === 'warnings').size, 'full');
  assert.equal(v.panels[0].title, 'Who got paid');
  await changeBoard(s.boss, null, [{ op: 'reset' }]);
  assert.deepEqual((await boardView(s.boss, s.projectId)).panels.map((p) => p.id), DEFAULT_BOARD.map((p) => p.id));
  await changeBoard(s.boss, null, [{ op: 'undo' }]); // undo the reset brings the chart back
  assert.equal((await boardView(s.boss, s.projectId)).panels[0].title, 'Who got paid');
  await assert.rejects(changeBoard(s.boss, null, [{ op: 'add', panel: { view: 'pie', source: 'bills' } }]), /not one of: tiles, bar/);
  await assert.rejects(changeBoard(s.boss, null, [{ op: 'add', panel: { view: 'bar', source: 'salaries' } }]), /can show: contractors/);
  await assert.rejects(changeBoard(s.boss, null, [{ op: 'add', panel: { view: 'bar', source: 'bills', metric: 'weight' } }]), /bills can show: total, paid, open/);
  await assert.rejects(changeBoard(s.boss, null, [{ op: 'remove', id: 'nothing' }]), /No panel "nothing"/);
  await assert.rejects(changeBoard(s.boss, null, [{ op: 'update', id: 'totals', set: { view: 'bar' } }]), /part of the page as built/);
});

test('the chat tools change the board and tell the page to redraw', async () => {
  const s = await setup();
  const told = [];
  const kit = await boardKit(s.francis, { onBoard: (b) => told.push(b) });
  assert.deepEqual(kit.definitions.map((d) => d.name), ['project_board', 'project_board_change']);
  const r = await kit.run({ id: 't1', name: 'project_board_change', input: { changes: [{ op: 'add', panel: { view: 'timeline', source: 'payments', title: 'Payments' } }] } });
  assert.ok(!r.is_error, r.content);
  assert.match(r.content, /added p1 "Payments"/);
  assert.deepEqual(told, [{ project_id: s.projectId }]);
  const look = await kit.run({ id: 't2', name: 'project_board', input: {} });
  assert.match(look.content, /p1: "Payments" — timeline of payments/);
  assert.deepEqual((await boardKit(s.other)).definitions, []);
});
