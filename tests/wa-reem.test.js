import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, reemReply, useWaSender } from '../server/waInbox.js';
import { useReemChat, forWhatsApp } from '../server/waReem.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

let who = { id: 0, role: 'master' };
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = who; next(); });
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971507778888';
let sent; let asked; let userId; let n = 0;

test.after(async () => { useWaSender(null); useReemChat(null); server.close(); await db.prepare("DELETE FROM users WHERE email = 'sam.wa@example.com'").run(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_reem_people; DELETE FROM wa_reem_sessions');
  await db.prepare("DELETE FROM users WHERE email = 'sam.wa@example.com'").run();
  ({ id: userId } = await db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('sam.wa@example.com', 'Sam Example', 'x') RETURNING id").run());
  who = { id: userId, role: 'master' };
  sent = []; asked = [];
  useWaSender(async (p) => { sent.push(p.text.body); return `wamid.R${++n}`; });
  useReemChat(async (req, res) => {
    asked.push(req);
    res.writeHead(200);
    res.write(`event: meta\ndata: ${JSON.stringify({ conversationId: 42 })}\n\n`);
    res.write(`event: delta\ndata: ${JSON.stringify({ text: '**Two** things due.' })}\n\n`);
    res.write(`event: draft\ndata: {}\n\n`);
    res.end();
  });
  await call('PUT', '/settings', { verifyToken: 'v', appSecret: 'shh', phoneId: '555', accessToken: 'tok' });
  assert.equal((await call('PUT', '/reem', { on: true, people: [{ phone: `+${G}`, userId }] })).status, 200);
});
const type = async (body, from = G) => {
  const id = `in${++n}`;
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES (?, 'in', ?, '', 'text', ?, ?)").run(id, from, body, Math.floor(Date.now() / 1000));
  return (await reemReply([{ from, type: 'text', body, id }])).size;
};

test('a number that is not listed is not answered at all', async () => {
  assert.equal(await type('reem', '971500000001'), 0);
  assert.equal(sent.length, 0);
});

test('the listed number types its Reem email, then Reem answers, and the inbox keeps none of it', async () => {
  assert.equal(await type('what is due?'), 0); // not opened yet
  assert.equal(await type('reem'), 1);
  await type('someone@else.com');
  assert.match(sent.at(-1), /could not match/);
  await type('SAM.WA@example.com');
  assert.match(sent.at(-1), /Hello Sam/);
  await type('what is due today?');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].user.id, userId);
  assert.equal(asked[0].fromWhatsApp, true);
  assert.match(sent.at(-1), /^\*Two\* things due\.[\s\S]*waiting for your OK/);
  await type('and tomorrow?');
  assert.equal(asked[1].body.conversationId, 42);
  const bodies = (await db.prepare("SELECT DISTINCT body FROM wa_messages WHERE phone = ? ORDER BY body").all(G)).map((r) => r.body);
  assert.deepEqual(bodies, ['[Reem chat]', 'what is due?']);
  await type('stop');
  assert.equal(await type('what is due?'), 0);
});

test('three wrong emails lock it for an hour', async () => {
  await type('reem');
  for (let i = 0; i < 3; i++) await type('no@example.com');
  await type('sam.wa@example.com');
  assert.match(sent.at(-1), /Too many tries/);
  assert.equal(asked.length, 0);
});

test('taking someone off the list closes their chat, and only the master may change it or the Meta keys', async () => {
  await type('reem'); await type('sam.wa@example.com');
  await call('PUT', '/reem', { on: true, people: [] });
  assert.equal(await type('what is due?'), 0);
  who = { id: userId, role: 'member' };
  assert.equal((await call('PUT', '/reem', { on: true, people: [{ phone: G, userId }] })).status, 403);
  assert.equal((await call('PUT', '/settings', { appSecret: 'mine' })).status, 403);
  assert.equal((await call('PUT', '/settings', { autoReplyOn: true, autoReplyText: 'hi' })).status, 200);
  assert.deepEqual((await (await call('GET', '/reem')).json()), { master: false, on: true });
});

test('long answers are cut into messages WhatsApp takes', () => {
  const parts = forWhatsApp(`# Title\n${'word '.repeat(1500)}`);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3500));
  assert.match(parts[0], /^\*Title\*/);
});

test('the app\'s own chat runs behind it, and with no AI key says so in plain words', async () => {
  const { askReem } = await import('../server/waReem.js');
  useReemChat(null);
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const agent = await db.prepare("INSERT INTO agents (user_id, name, persona) VALUES (?, 'Reem', 'Helpful.') RETURNING id").run(userId);
  await db.prepare('INSERT INTO agent_assignments (agent_id, user_id) VALUES (?, ?)').run(agent.id, userId);
  const r = await askReem({ ...user, role: 'member' }, 'what is due today?', null);
  assert.ok(r.conversationId > 0, r.answer);
  assert.match(r.answer, /API key|went wrong/i);
  assert.equal((await db.prepare('SELECT user_id FROM conversations WHERE id = ?').get(r.conversationId)).user_id, userId);
});
