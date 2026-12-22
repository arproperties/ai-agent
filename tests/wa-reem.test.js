import '../tests/helpers/db.js';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waWebhookRoutes, waInboxRoutes, reemReply, useWaSender } from '../server/waInbox.js';
import { useReemChat, forWhatsApp, isReemTalk } from '../server/waReem.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

let who = { id: 0, role: 'master' };
const app = express();
app.use('/hook', waWebhookRoutes);
app.use(express.json());
app.use((req, res, next) => { req.user = who; next(); });
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971507778888';
let sent; let asked; let userId; let n = 0;

test.after(async () => { useWaSender(null); useReemChat(null); server.close(); await db.prepare("DELETE FROM users WHERE email = 'sam.wa@example.com'").run(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_auto_off; DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_reem_people; DELETE FROM wa_reem_sessions');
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

const post = (from, text) => {
  const m = { id: `wamid.W${++n}`, from, type: 'text', text: { body: text }, timestamp: String(Math.floor(Date.now() / 1000)) };
  const body = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [m] } }] }] }));
  return fetch(`http://127.0.0.1:${server.address().port}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'shh').update(body).digest('hex')}` } });
};
const settle = () => new Promise((r) => setTimeout(r, 500));

test('while Reem is still working, its question is not in the inbox and other guests are answered', async () => {
  await call('PUT', '/settings', { autoReplyOn: true, autoReplyText: 'We will reply shortly.' });
  await type('reem'); await type('sam.wa@example.com');
  let release;
  const slow = new Promise((r) => { release = r; });
  useReemChat(async (req, res) => { await slow; res.end(); });
  await post(G, 'first secret'); await settle();
  await post(G, 'second secret'); await settle(); // waits behind the first
  await post('971500000002', 'hello'); await settle();
  assert.ok(sent.includes('We will reply shortly.'));
  const mine = await db.prepare("SELECT body FROM wa_messages WHERE phone = ? AND direction = 'in'").all(G);
  assert.ok(!mine.some((r) => r.body.includes('secret')));
  release(); await settle();
});

test('when Reem fails the person is told, and the chat is closed properly', async () => {
  const { askReem } = await import('../server/waReem.js');
  let closed = false;
  useReemChat(async (req, res) => { res.on('close', () => { closed = true; }); throw new Error('boom'); });
  const r = await askReem({ id: userId }, 'hello', null);
  assert.match(r.answer, /could not answer/);
  assert.equal(closed, true);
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

test('"reem" opens the login at once, so an email that follows straight away is Reem\'s and never kept', async () => {
  assert.equal(await isReemTalk(G, 'reem'), true);
  assert.equal(await isReemTalk(G, 'sam.wa@example.com'), true); // before Reem has answered the first message
  assert.equal(await isReemTalk(G, 'hello there'), true); // a session is open, so anything is Reem's
  assert.equal(await isReemTalk('971500000009', 'reem'), false); // an unlisted number is not
  assert.equal((await type('reem')).valueOf(), 1);
  assert.match(sent.at(-1), /type your Reem email/);
});

test('a message marked as Reem\'s but not taken by Reem shows its words again, so the guest bot never answers unseen', async () => {
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES ('wamid.H1', 'in', ?, '', 'text', '[Reem chat]', ?)").run(G, Math.floor(Date.now() / 1000));
  await call('PUT', '/reem', { on: true, people: [] }); // no longer listed by the time Reem looks at it
  assert.equal((await reemReply([{ from: G, type: 'text', body: 'is unit 204 free?', id: 'wamid.H1' }])).size, 0);
  assert.equal((await db.prepare("SELECT body FROM wa_messages WHERE wa_id = 'wamid.H1'").get()).body, 'is unit 204 free?');
  await db.prepare("UPDATE wa_messages SET body = '[Reem chat]' WHERE wa_id = 'wamid.H1'").run();
  await db.prepare("DELETE FROM wa_settings WHERE name = 'access_token'").run(); // Reem cannot send at all
  await reemReply([{ from: G, type: 'text', body: 'is unit 204 free?', id: 'wamid.H1' }]);
  assert.equal((await db.prepare("SELECT body FROM wa_messages WHERE wa_id = 'wamid.H1'").get()).body, 'is unit 204 free?');
});

test('a booking waiting for YES is dropped by any other message, and a YES with no booking makes nothing', async () => {
  await type('reem'); await type('sam.wa@example.com');
  const waiting = async () => (await db.prepare("SELECT COUNT(*)::int AS n FROM ars_booking_requests WHERE user_id = ? AND status = 'pending'").get(userId)).n;
  const card = () => db.prepare("INSERT INTO ars_booking_requests (user_id, conversation_id, input, quote) VALUES (?, NULL, '{}', '{}')").run(userId);
  await card();
  await type('actually, what is due?');
  assert.equal(await waiting(), 0);
  await type('YES 99999');
  assert.match(sent.at(-1), /no booking waiting/);
  assert.equal(asked.length, 1); // the YES never went to the AI
  await db.prepare('DELETE FROM ars_booking_requests WHERE user_id = ?').run(userId);
});
