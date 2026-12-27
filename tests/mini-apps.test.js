import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, db, closeDb } from './helpers/db.js';
import { materialRequest } from './helpers/miniApps.js';
import {
  createApp, listApps, getApp, setDefinition, undoDefinition, deleteApp, setMembers, listPeople,
  addRow, changeRow, moveRow, deleteRow, sendDraft, dropDraft,
} from '../server/miniApps.js';
import { tick } from '../server/miniAppRules.js';

test.beforeEach(() => reset());
test.after(() => closeDb());

const person = async (name, { module = true, role = 'user', external = false } = {}) => {
  const id = await makeUser(name);
  await db.prepare('UPDATE users SET role = ?, external = ? WHERE id = ?').run(role, external, id);
  if (module) await db.prepare(`INSERT INTO module_access (user_id, module) VALUES (?, 'mini_apps')`).run(id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
};
const fakes = () => {
  const pushes = [];
  const mails = [];
  return { pushes, mails, pusher: async (ids, msg) => { pushes.push({ ids, ...msg }); }, mailer: async (m) => { mails.push(m); } };
};
const notFound = { status: 404 };
const forbidden = { status: 403 };

async function team() {
  const maker = await person('Francis');
  const store = await person('Francisca');
  const admin = await person('Tauqeer');
  const accounts = await person('Ihtisham');
  const boss = await person('Boss', { role: 'master', module: false });
  const stranger = await person('Stranger');
  const id = await createApp(maker, materialRequest());
  await setMembers(maker, id, [{ user_id: store.id, role: 'storekeeper' }, { user_id: admin.id, role: 'admin' }, { user_id: accounts.id, role: 'accountant' }]);
  return { maker, store, admin, accounts, boss, stranger, id };
}

test('who reaches an app: maker, members, the master read only, nobody else', async () => {
  const { maker, store, boss, stranger, id } = await team();
  assert.equal((await getApp(maker, id)).me.maker, true);
  assert.equal((await getApp(store, id)).me.role, 'storekeeper');
  const seen = await getApp(boss, id);
  assert.equal(seen.me.read_only, true);
  assert.equal(seen.dashboard.tiles[0].label, 'Requests');
  await assert.rejects(getApp(stranger, id), notFound);
  assert.deepEqual(await listApps(stranger), []);
  assert.equal((await listApps(boss))[0].read_only, true);
  await assert.rejects(addRow(boss, id, 'requests', { item: 'Cement' }), forbidden);
  await assert.rejects(setDefinition(boss, id, materialRequest()), forbidden);
  await assert.rejects(setDefinition(store, id, materialRequest()), forbidden);
  await assert.rejects(setMembers(store, id, []), forbidden);
  await assert.rejects(deleteApp(store, id), forbidden);
});

test('a person taken off the app loses it at once', async () => {
  const { maker, store, id } = await team();
  await setMembers(maker, id, []);
  await assert.rejects(getApp(store, id), notFound);
  await assert.rejects(addRow(store, id, 'requests', { item: 'Cement' }), notFound);
  assert.deepEqual(await listApps(store), []);
});

test('an app is shared only with staff who hold the module, and with real roles', async () => {
  const { maker, id } = await team();
  const outsider = await person('Out', { external: true });
  const noTick = await person('NoTick', { module: false });
  const names = (await listPeople(maker)).map((p) => p.name);
  assert.ok(!names.includes('Out') && !names.includes('NoTick') && names.includes('Tauqeer'));
  await assert.rejects(setMembers(maker, id, [{ user_id: outsider.id }]), /cannot be given/);
  await assert.rejects(setMembers(maker, id, [{ user_id: noTick.id }]), /cannot be given/);
  const t = (await listPeople(maker)).find((p) => p.name === 'Tauqeer');
  await assert.rejects(setMembers(maker, id, [{ user_id: t.id, role: 'manager' }]), /not one of this app's roles/);
});

test('a step moves only by its role, or by the maker', async () => {
  const { maker, store, admin, accounts, id } = await team();
  const row = await addRow(store, id, 'requests', { item: 'Cement', quantity: '500', amount: 'AED 1,200' });
  assert.equal(row.step, 'asked');
  assert.equal(row.data.quantity, 500);
  assert.equal(row.data.amount, 1200);
  await assert.rejects(moveRow(store, id, row.id, 'approved'), (e) => e.status === 403 && /Only the Admin/.test(e.message));
  await assert.rejects(moveRow(accounts, id, row.id, 'approved'), forbidden);
  assert.equal((await db.prepare('SELECT step FROM mini_app_rows WHERE id = ?').get(row.id)).step, 'asked');
  assert.equal((await moveRow(admin, id, row.id, 'Approved')).step, 'approved');
  assert.equal((await moveRow(accounts, id, row.id, 'paid')).step, 'paid');
  assert.equal((await moveRow(maker, id, row.id, 'received')).step, 'received');
  await assert.rejects(addRow(store, id, 'requests', { item: 'Sand' }, { step: 'paid' }), forbidden);
});

test('values are checked against their fields', async () => {
  const { store, id } = await team();
  await assert.rejects(addRow(store, id, 'requests', { quantity: 5 }), /"Item" is needed/);
  await assert.rejects(addRow(store, id, 'requests', { item: 'x', price: 5 }), /no field "price"/);
  await assert.rejects(addRow(store, id, 'requests', { item: 'x', delivery_date: 'next week' }), /must be a date/);
  await assert.rejects(addRow(store, id, 'requests', { item: 'x', supplier_email: 'nope' }), /email address/);
  const row = await addRow(store, id, 'requests', { item: 'Blocks', 'Delivery date': '2027-01-04' });
  assert.equal((await changeRow(store, id, row.id, { quantity: 2000 })).data.quantity, 2000);
});

test('taking a field out keeps its data; Undo brings it back', async () => {
  const { maker, store, id } = await team();
  const row = await addRow(store, id, 'requests', { item: 'Cement', amount: 900 });
  const d = materialRequest();
  d.tables[0].fields = d.tables[0].fields.filter((f) => f.name !== 'Amount');
  d.numbers = d.numbers.filter((n) => n.name !== 'Total spent');
  d.widgets = d.widgets.filter((w) => w.number !== 'total_spent');
  assert.deepEqual(await setDefinition(maker, id, d), ['Removed field in Requests: Amount', 'Removed number: Total spent', 'Changed the dashboard']);
  assert.equal((await db.prepare('SELECT data FROM mini_app_rows WHERE id = ?').get(row.id)).data.amount, 900);
  await undoDefinition(maker, id);
  assert.equal((await getApp(maker, id)).dashboard.tiles[2].value, '900 AED');
});

test('only the one who added an entry, or the maker, removes it', async () => {
  const { maker, store, admin, id } = await team();
  const row = await addRow(store, id, 'requests', { item: 'Cement' });
  await assert.rejects(deleteRow(admin, id, row.id), forbidden);
  await deleteRow(store, id, row.id);
  const two = await addRow(store, id, 'requests', { item: 'Sand' });
  await deleteRow(maker, id, two.id);
  assert.equal((await getApp(maker, id)).rows.length, 0);
});

test('a new request buzzes the admin once, never the storekeeper who asked', async () => {
  const { maker, store, admin, id } = await team();
  const f = fakes();
  const row = await addRow(store, id, 'requests', { item: 'Cement' }, f);
  assert.deepEqual(f.pushes.map((p) => [p.ids, p.body]), [[[admin.id], 'New material request: Cement']]);
  await moveRow(admin, id, row.id, 'approved', f);
  await moveRow(maker, id, row.id, 'asked', f);
  assert.equal(f.pushes.length, 1, 'once per entry');
});

test('a late delivery fires after its date, once, and the supplier only gets a draft', async () => {
  const { store, admin, maker, id } = await team();
  const quiet = fakes();
  const late = await addRow(store, id, 'requests', { item: 'Blocks', quantity: 2000, delivery_date: '2027-01-04', supplier_email: 'sales@supplier.example' }, quiet);
  const done = await addRow(store, id, 'requests', { item: 'Sand', delivery_date: '2027-01-04', supplier_email: 'sand@supplier.example' }, quiet);
  await moveRow(maker, id, done.id, 'received', quiet);
  const f = fakes();
  assert.equal(await tick({ now: Date.parse('2027-01-04T10:00:00Z'), ...f }), 0, 'not on the day itself');
  assert.equal(await tick({ now: Date.parse('2027-01-05T10:00:00Z'), ...f }), 1);
  assert.equal(await tick({ now: Date.parse('2027-01-06T10:00:00Z'), ...f }), 0, 'once');
  assert.deepEqual(f.pushes.map((p) => [p.ids, p.body]), [[[store.id], 'Blocks has not arrived']]);
  assert.equal(f.mails.length, 0, 'nothing goes to the supplier by itself');
  const app = await getApp(admin, id);
  assert.equal(app.drafts.length, 1);
  assert.equal(app.drafts[0].to_email, 'sales@supplier.example');
  assert.match(app.drafts[0].body, /2000 Blocks due 2027-01-04/);
  assert.equal(app.drafts[0].row_id, late.id);

  const boss = await db.prepare(`SELECT * FROM users WHERE role = 'master'`).get();
  await assert.rejects(sendDraft(boss, id, app.drafts[0].id, {}, f), forbidden);
  await sendDraft(admin, id, app.drafts[0].id, { body: 'Please send the blocks today.' }, f);
  assert.deepEqual(f.mails.map((m) => [m.to, m.text, m.replyTo]), [['sales@supplier.example', 'Please send the blocks today.', admin.email]]);
  await assert.rejects(sendDraft(admin, id, app.drafts[0].id, {}, f), { status: 409 });
  await assert.rejects(dropDraft(admin, id, app.drafts[0].id), { status: 409 });
});

test('a reminder before a date fires on that day, once', async () => {
  const { maker, store, id } = await team();
  const def = (await getApp(maker, id)).definition;
  def.automations = [{ name: 'Due soon', when: { kind: 'date_passed', table: 'requests', field: 'delivery_date', days_after: -2, unless_step: 'received' }, do: [{ kind: 'buzz', to: 'Storekeeper', text: '{item} is due in 2 days' }] }];
  await setDefinition(maker, id, def);
  assert.equal((await getApp(maker, id)).definition.automations[0].when.days_after, -2, 'kept, not turned into 0');
  await addRow(store, id, 'requests', { item: 'Blocks', delivery_date: '2027-01-10' }, fakes());
  const f = fakes();
  assert.equal(await tick({ now: Date.parse('2027-01-07T10:00:00Z'), ...f }), 0, 'not 3 days before');
  assert.equal(await tick({ now: Date.parse('2027-01-08T10:00:00Z'), ...f }), 1, '2 days before');
  assert.equal(await tick({ now: Date.parse('2027-01-09T10:00:00Z'), ...f }), 0, 'once');
  assert.deepEqual(f.pushes.map((p) => [p.ids, p.body]), [[[store.id], 'Blocks is due in 2 days']]);
});

test('a failed send leaves the draft to be tried again', async () => {
  const { store, admin, id } = await team();
  await addRow(store, id, 'requests', { item: 'Blocks', delivery_date: '2027-01-04', supplier_email: 'sales@supplier.example' }, fakes());
  await tick({ now: Date.parse('2027-01-05T10:00:00Z'), ...fakes() });
  const [d] = (await getApp(admin, id)).drafts;
  await assert.rejects(sendDraft(admin, id, d.id, {}, { mailer: async () => { throw new Error('smtp down'); } }), /could not be sent/);
  assert.equal((await getApp(admin, id)).drafts.length, 1);
});

test('inside email and a role nobody holds fall to the maker', async () => {
  const { maker, store, id } = await team();
  const d = materialRequest();
  d.roles.push('Site engineer');
  d.automations.push({ name: 'Tell the engineer', when: { kind: 'field', table: 'requests', field: 'quantity' }, do: [{ kind: 'email', to: 'Site engineer', text: 'Quantity now {quantity}' }] });
  await setDefinition(maker, id, d);
  const f = fakes();
  const row = await addRow(store, id, 'requests', { item: 'Cement' }, f);
  await changeRow(store, id, row.id, { quantity: 40 }, f);
  assert.equal(f.mails.length, 1);
  assert.equal(f.mails[0].to, maker.email);
  assert.match(f.mails[0].text, /Quantity now 40/);
});
