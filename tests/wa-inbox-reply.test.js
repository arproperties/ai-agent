import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, waWebhookRoutes, useWaSender, autoReply } from '../server/waInbox.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use('/hook', waWebhookRoutes);
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
const put = (b) => fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const reply = (phone, text) => fetch(`${base()}/inbox/chats/${phone}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
const now = () => Math.floor(Date.now() / 1000);
const guestWrote = (phone, ago) => db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES (?, 'in', ?, 'Sara', 'text', 'hello', ?)").run(`wamid.${phone}.${ago}`, phone, now() - ago);

let sent;
test.after(() => { useWaSender(null); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_auto_off; DELETE FROM wa_messages; DELETE FROM wa_settings');
  sent = [];
  useWaSender(async (payload) => { sent.push(payload); return `wamid.OUT${sent.length}`; });
  await put({ verifyToken: 'v', appSecret: 's', phoneId: '555', accessToken: 'tok-secret' });
});

test('the access token is kept encrypted and never shown again', async () => {
  const row = await db.prepare("SELECT value FROM wa_settings WHERE name = 'access_token'").get();
  assert.ok(row.value && !row.value.includes('tok-secret'));
  const s = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(s.accessTokenSet, true);
  assert.equal(JSON.stringify(s).includes('tok-secret'), false);
  await put({ accessToken: '' }); // empty keeps it
  assert.equal((await (await fetch(`${base()}/inbox/settings`)).json()).accessTokenSet, true);
});

test('a reply inside 24 hours is sent to the guest and kept in the thread', async () => {
  await guestWrote('971501112222', 3600);
  const r = await reply('971501112222', '  Hello, how can we help?  ');
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '971501112222');
  assert.equal(sent[0].type, 'text');
  assert.equal(sent[0].text.body, 'Hello, how can we help?');
  const t = await (await fetch(`${base()}/inbox/chats/971501112222`)).json();
  assert.deepEqual(t.messages.map((m) => [m.direction, m.body]), [['in', 'hello'], ['out', 'Hello, how can we help?']]);
});

test('no reply after 24 hours, or to someone who never wrote', async () => {
  await guestWrote('971501112222', 25 * 3600);
  assert.equal((await reply('971501112222', 'late')).status, 409);
  assert.equal((await reply('971509998888', 'hi')).status, 409);
  assert.equal(sent.length, 0);
});

test('nothing is sent until the token and the phone id are saved, or for an empty text', async () => {
  await guestWrote('971501112222', 60);
  assert.equal((await reply('971501112222', '   ')).status, 400);
  await db.exec('DELETE FROM wa_settings');
  assert.equal((await reply('971501112222', 'hi')).status, 409);
  assert.equal(sent.length, 0);
});

test('when Meta refuses, the reason is shown and nothing is kept as sent', async () => {
  await guestWrote('971501112222', 60);
  useWaSender(async () => { throw new Error('Meta said 401: token expired'); });
  const r = await reply('971501112222', 'hi');
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /token expired/);
  assert.equal((await db.prepare("SELECT * FROM wa_messages WHERE direction = 'out'").all()).length, 0);
});

const incoming = (phone, id = 'wamid.IN') => ({ incoming: [{ id, from: phone, name: 'Sara', type: 'text', body: 'hi', at: now() }], statuses: [] });

test('the automatic reply is off until it is switched on and has a text', async () => {
  assert.equal(await autoReply(incoming('971501112222')), 0);
  await put({ autoReplyText: 'We will reply shortly.' });
  assert.equal(await autoReply(incoming('971501112222')), 0);
  assert.equal(sent.length, 0);
});

test('the automatic reply goes out once, then stays quiet for 12 hours', async () => {
  await put({ autoReplyOn: true, autoReplyText: 'We will reply shortly.' });
  const s = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(s.autoReplyOn, true);
  assert.equal(await autoReply(incoming('971501112222', 'wamid.A')), 1);
  assert.equal(sent[0].text.body, 'We will reply shortly.');
  assert.equal(await autoReply(incoming('971501112222', 'wamid.B')), 0);
  assert.equal(sent.length, 1);
  const out = await db.prepare("SELECT name, body FROM wa_messages WHERE direction = 'out'").all();
  assert.deepEqual(out, [{ name: 'Automatic reply', body: 'We will reply shortly.' }]);
});

test('a reply typed by hand also keeps the automatic one quiet', async () => {
  await put({ autoReplyOn: true, autoReplyText: 'We will reply shortly.' });
  await guestWrote('971501112222', 60);
  assert.equal((await reply('971501112222', 'On my way')).status, 200);
  assert.equal(await autoReply(incoming('971501112222', 'wamid.C')), 0);
  assert.equal(sent.length, 1);
});

test('no automatic reply without the token and phone id, and a failure from Meta does not throw', async () => {
  await put({ autoReplyOn: true, autoReplyText: 'Hi' });
  useWaSender(async () => { throw new Error('Meta said 401'); });
  assert.equal(await autoReply(incoming('971501112222')), 0);
  await db.exec("DELETE FROM wa_settings WHERE name IN ('access_token', 'phone_id')");
  useWaSender(async (p) => { sent.push(p); return 'x'; });
  assert.equal(await autoReply(incoming('971501113333')), 0);
  assert.equal(sent.length, 0);
});

test('the live stream tells an open screen when a message arrives or is sent, so nobody has to reload', async () => {
  const ctl = new AbortController();
  const res = await fetch(`${base()}/inbox/stream`, { signal: ctl.signal });
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let seen = '';
  (async () => { for (;;) { const { value, done } = await reader.read(); if (done) break; seen += value; } })().catch(() => {});
  const heard = async (re) => { for (let i = 0; i < 30 && !re.test(seen); i++) await new Promise((r) => setTimeout(r, 100)); return re.test(seen); };
  assert.ok(await heard(/retry: 3000/), 'the stream is open');

  // a guest writes: Meta's post
  const body = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, contacts: [{ wa_id: '971507776666', profile: { name: 'Lina' } }],
    messages: [{ id: 'wamid.LIVE', from: '971507776666', type: 'text', text: { body: 'hello' }, timestamp: String(now()) }] } }] }] }));
  await fetch(`${base()}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', 's').update(body).digest('hex')}` } });
  assert.ok(await heard(/event: changed\ndata: \{"phone":"971507776666"\}/), 'a new message is announced');

  // staff reply from the screen
  seen = '';
  await guestWrote('971501112222', 60);
  await reply('971501112222', 'On my way');
  assert.ok(await heard(/event: changed\ndata: \{"phone":"971501112222"\}/), 'a reply is announced');
  ctl.abort();
});
