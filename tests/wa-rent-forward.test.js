import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { db } from '../server/db.js';
import { waWebhookRoutes, waInboxRoutes, useRentFetch, useWaSender, metaPayload } from '../server/waInbox.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const post = (messages) => ({
  entry: [{ changes: [{ value: { metadata: { phone_number_id: '1' }, contacts: [{ wa_id: '971501112222', profile: { name: 'Sara' } }], messages, statuses: [] } }] }],
});
const sign = (buf) => `sha256=${createHmac('sha256', 'shh').update(buf).digest('hex')}`;
const app = express();
app.use('/hook', waWebhookRoutes);
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); useRentFetch(null); useWaSender(null); });

const settings = (extra = {}) => fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verifyToken: 'v', appSecret: 'shh', phoneId: '', rentUrl: 'http://saifsys.test/assist_rent_wa.php', rentSecret: 'the-secret', accessToken: 'tok-123', ...extra }) });
const hook = async (messages) => {
  const body = Buffer.from(JSON.stringify(post(messages)));
  const r = await fetch(`${base()}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) } });
  await new Promise((res) => setTimeout(res, 300)); // the forward runs after Meta gets its 200
  return r;
};
const text = (id, body) => ({ id, from: '971501112222', type: 'text', text: { body }, timestamp: '1765000000' });

let calls, sent;
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings');
  calls = []; sent = [];
  useRentFetch(async (url, opt) => {
    const b = JSON.parse(opt.body);
    calls.push({ url, secret: opt.headers['x-rent-secret'], b });
    if (/rent/i.test(b.text)) return { ok: true, json: async () => ({ handled: true, out: [{ body: 'Pick one', buttons: [{ id: 'unit:308', title: 'With balcony' }, { id: 'unit:115', title: 'Without balcony' }] }, { text: 'Hello' }] }) };
    return { ok: true, json: async () => ({ handled: false, out: [] }) };
  });
  useWaSender(async (p) => { sent.push(p); return `wamid.out${sent.length}`; });
});

test('a rent message goes to saifsys with the secret and the replies are kept as not sent while sending is paused', async () => {
  await settings({ rentSend: false });
  await hook([text('wamid.1', 'I want to rent')]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].secret, 'the-secret');
  assert.equal(calls[0].b.phone, '971501112222');
  assert.equal(calls[0].b.return_only, true);
  assert.equal(sent.length, 0);
  const out = await db.prepare("SELECT * FROM wa_messages WHERE direction = 'out' ORDER BY wa_id").all();
  assert.equal(out.length, 2);
  assert.ok(out.every((r) => r.status === 'not sent'));
});

test('by default the replies go to Meta as buttons and text and are kept as sent', async () => {
  await settings({ phoneId: '1' });
  await hook([text('wamid.2', 'rent a 1 bedroom')]);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].type, 'interactive');
  assert.equal(sent[0].interactive.action.buttons[0].reply.id, 'unit:308');
  assert.equal(sent[1].type, 'text');
  const out = await db.prepare("SELECT status FROM wa_messages WHERE direction = 'out'").all();
  assert.deepEqual(out.map((r) => r.status), ['sent', 'sent']);
});

test('a message that is not about renting is left alone', async () => {
  await settings();
  await hook([text('wamid.3', 'AC not cooling')]);
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 0);
  assert.equal((await db.prepare("SELECT * FROM wa_messages WHERE direction = 'out'").all()).length, 0);
});

test('a pressed button passes its id on; photos are not passed on', async () => {
  await settings();
  await hook([
    { id: 'wamid.4', from: '971501112222', type: 'interactive', interactive: { button_reply: { id: 'unit:308', title: 'With balcony' } }, timestamp: '1' },
    { id: 'wamid.5', from: '971501112222', type: 'image', image: { caption: 'x' }, timestamp: '2' },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].b.reply_id, 'unit:308');
});

test('a failed send to Meta is kept as failed and does not break the webhook', async () => {
  await settings();
  useWaSender(async () => { throw new Error('Meta said 400: payment'); });
  const r = await hook([text('wamid.6', 'rent')]);
  assert.equal(r.status, 200);
  const out = await db.prepare("SELECT status FROM wa_messages WHERE direction = 'out'").all();
  assert.deepEqual(out.map((r) => r.status), ['failed', 'failed']);
});

test('no saifsys address or secret set: nothing is passed on', async () => {
  await settings({ rentUrl: '', rentSecret: '' });
  await db.exec("DELETE FROM wa_settings WHERE name = 'rent_secret'");
  await hook([text('wamid.7', 'rent')]);
  assert.equal(calls.length, 0);
});

test('the settings never show the secret or the token', async () => {
  await settings();
  const j = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(j.rentSecretSet, true);
  assert.equal(j.accessTokenSet, true);
  assert.ok(!JSON.stringify(j).includes('the-secret') && !JSON.stringify(j).includes('tok-123'));
});

test('metaPayload caps button titles at 20 characters and 3 buttons', () => {
  const p = metaPayload('9715', { body: 'b', buttons: [1, 2, 3, 4].map((i) => ({ id: `i${i}`, title: 'x'.repeat(30) })) });
  assert.equal(p.interactive.action.buttons.length, 3);
  assert.equal(p.interactive.action.buttons[0].reply.title.length, 20);
});
