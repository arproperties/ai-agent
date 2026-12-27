import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, db, closeDb } from './helpers/db.js';
import { materialRequest } from './helpers/miniApps.js';
import { setMembers, getApp } from '../server/miniApps.js';
import { design, talk, keepSaidYears } from '../server/miniAppTalk.js';

test.beforeEach(() => reset());
test.after(() => closeDb());

const person = async (name, role = 'user') => {
  const id = await makeUser(name);
  await db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  await db.prepare(`INSERT INTO module_access (user_id, module) VALUES (?, 'mini_apps')`).run(id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
};
// Answers in turn, the last one again when they run out.
const model = (...replies) => {
  const seen = [];
  return { seen, messages: { create: async (req) => { seen.push(req); const r = replies[Math.min(seen.length - 1, replies.length - 1)]; return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }] }; } } };
};
const quiet = { pusher: async () => {}, mailer: async () => {} };

async function made() {
  const maker = await person('Francis');
  const store = await person('Francisca');
  const admin = await person('Tauqeer');
  const out = await design(maker, null, 'A material request app', [], { ai: model({ reply: 'Made it.', definition: materialRequest() }) });
  await setMembers(maker, out.id, [{ user_id: store.id, role: 'storekeeper' }, { user_id: admin.id, role: 'admin' }]);
  return { maker, store, admin, id: out.id };
}

test('the maker describes an app and it is made', async () => {
  const { maker, id } = await made();
  const app = await getApp(maker, id);
  assert.equal(app.name, 'Material request');
  assert.equal(app.design.length, 1);
  assert.deepEqual(app.design[0].changes, ['Made the app "Material request"']);
});

test('a refused definition is sent back once; refused again, nothing is saved', async () => {
  const maker = await person('Francis');
  const broken = { ...materialRequest(), tables: [] };
  const ai = model({ reply: 'x', definition: broken }, { reply: 'y', definition: broken });
  const out = await design(maker, null, 'An app', [], { ai });
  assert.equal(ai.seen.length, 2);
  assert.match(ai.seen[1].messages[0].content.at(-1).text, /at least one table/);
  assert.equal(out.id, null);
  assert.match(out.reply, /could not build/);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM mini_apps').get()).n, 0);
});

test('a question Reem asks in plain words, not JSON, is shown as its reply', async () => {
  const maker = await person('Francis');
  const ai = model('Do you want the reminder 2 days before the hearing, or 2 days after it?\n\n<invoke name="x">\n</invoke>');
  const out = await design(maker, null, 'A case tracker', [], { ai });
  assert.equal(out.id, null);
  assert.equal(out.reply, 'Do you want the reminder 2 days before the hearing, or 2 days after it?');
});

test('a reply with no words at all is still an error', async () => {
  const maker = await person('Francis');
  await assert.rejects(design(maker, null, 'A case tracker', [], { ai: model('<invoke name="x">\n</invoke>') }), { status: 502 });
});

test('only the maker designs', async () => {
  const { store, id } = await made();
  await assert.rejects(design(store, id, 'add a column', [], { ai: model({ reply: '', definition: materialRequest() }) }), { status: 403 });
});

test('saying what happened adds entries; a step that is not theirs is refused in the reply', async () => {
  const { store, id } = await made();
  let app = await talk(store, id, 'Need 500 bags cement and 2000 hollow blocks', [], { chat: 'new', ai: model({
    reply: 'Added both.', title: 'Cement and blocks',
    actions: [{ do: 'add', table: 'Requests', data: { Item: 'Cement', Quantity: 500 } }, { do: 'add', table: 'Requests', data: { Item: 'Hollow blocks', Quantity: 2000 } }],
  }), ...quiet });
  assert.equal(app.rows.length, 2);
  assert.equal(app.chats[0].title, 'Cement and blocks');
  assert.deepEqual(app.talk[0].changes, ['Added to Requests: Cement, 500', 'Added to Requests: Hollow blocks, 2000']);
  const cement = app.rows.find((r) => r.data.item === 'Cement');
  app = await talk(store, id, 'approve the cement', [], { chat: app.chat_id, ai: model({ reply: 'Approved.', actions: [{ do: 'step', entry: cement.id, step: 'Approved' }] }), ...quiet });
  assert.match(app.talk.at(-1).reply, /Only the Admin/);
  assert.doesNotMatch(app.talk.at(-1).reply, /Approved\./, 'its own cheerful words are not shown');
  assert.equal(app.rows.find((r) => r.id === cement.id).step, 'asked');
  assert.equal(app.talk.length, 2, 'same chat');
});

test('the admin approves by chat; chats are each person\'s own', async () => {
  const { store, admin, id } = await made();
  const a = await talk(store, id, 'cement 500', [], { chat: 'new', ai: model({ reply: 'ok', actions: [{ do: 'add', table: 'requests', data: { item: 'Cement' } }] }), ...quiet });
  const b = await talk(admin, id, 'approve cement', [], { chat: 'new', ai: model({ reply: 'Approved.', actions: [{ do: 'step', entry: a.rows[0].id, step: 'approved' }] }), ...quiet });
  assert.equal(b.rows[0].step, 'approved');
  assert.equal(b.chats.length, 1);
  assert.equal((await getApp(store, id)).chats.length, 1);
  await assert.rejects(talk(admin, id, 'hi', [], { chat: a.chat_id, ai: model({ reply: 'x' }) }), { status: 404 });
});

test('the master may ask, but changes nothing', async () => {
  const { store, id } = await made();
  const boss = await person('Boss', 'master');
  await talk(store, id, 'cement', [], { chat: 'new', ai: model({ reply: 'ok', actions: [{ do: 'add', table: 'requests', data: { item: 'Cement' } }] }), ...quiet });
  const ai = model({ reply: 'One request, waiting for approval.', actions: [{ do: 'add', table: 'requests', data: { item: 'Gold' } }] });
  const app = await talk(boss, id, 'how many requests?', [], { chat: 'new', ai });
  assert.match(ai.seen[0].messages[0].content.at(-1).text, /looking only/);
  assert.equal(app.rows.length, 1);
  assert.match(app.talk[0].reply, /nothing was changed/);
});

test('a date written out in full keeps the year the person wrote', async () => {
  assert.deepEqual(keepSaidYears({ delivery_date: '2025-12-25', item: 'Blocks' }, 'delivery was 2026-12-25'), { delivery_date: '2026-12-25', item: 'Blocks' });
  assert.deepEqual(keepSaidYears({ d: '2025-12-25' }, 'due 25/12/2026'), { d: '2026-12-25' });
  assert.deepEqual(keepSaidYears({ d: '2027-01-04' }, 'next week'), { d: '2027-01-04' }, 'no date written: left as it is');
  const { store, id } = await made();
  const app = await talk(store, id, 'Blocks, delivery was 2026-12-25', [], { chat: 'new', ai: model({ reply: 'ok', actions: [{ do: 'add', table: 'requests', data: { item: 'Blocks', delivery_date: '2025-12-25' } }] }), ...quiet });
  assert.equal(app.rows[0].data.delivery_date, '2026-12-25');
});
