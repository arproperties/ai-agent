import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { db } from '../server/db.js';
import { waWebhookRoutes, waInboxRoutes, readWebhook, signedByMeta } from '../server/waInbox.js';


process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const post = (messages = [], statuses = []) => ({
  entry: [{ changes: [{ value: { metadata: { phone_number_id: '1' }, contacts: [{ wa_id: '971501112222', profile: { name: 'Sara' } }], messages, statuses } }] }],
});
const sign = (buf) => `sha256=${createHmac('sha256', 'shh').update(buf).digest('hex')}`;

const app = express();
app.use('/hook', waWebhookRoutes);
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_auto_off; DELETE FROM wa_messages; DELETE FROM wa_settings');
  await fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verifyToken: 'verify-me', appSecret: 'shh', phoneId: '' }) });
});

test('Meta\'s one-time check gets the challenge only with the right token', async () => {
  const ok = await fetch(`${base()}/hook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=777`);
  assert.equal(await ok.text(), '777');
  const bad = await fetch(`${base()}/hook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=777`);
  assert.equal(bad.status, 403);
});

test('a signed post is kept once, even when Meta sends it twice', async () => {
  const body = Buffer.from(JSON.stringify(post([{ id: 'wamid.A', from: '971501112222', type: 'text', text: { body: 'AC not cooling' }, timestamp: '1765000000' }])));
  for (let i = 0; i < 2; i++) {
    const r = await fetch(`${base()}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(body) } });
    assert.equal(r.status, 200);
  }
  const rows = await db.prepare('SELECT * FROM wa_messages').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].body, 'AC not cooling');
  assert.equal(rows[0].name, 'Sara');
});

test('a post with a wrong or missing signature is refused and keeps nothing', async () => {
  const body = Buffer.from(JSON.stringify(post([{ id: 'wamid.B', from: '1', type: 'text', text: { body: 'x' }, timestamp: '1' }])));
  for (const headers of [{}, { 'x-hub-signature-256': 'sha256=00' }]) {
    const r = await fetch(`${base()}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
    assert.equal(r.status, 403);
  }
  assert.equal((await db.prepare('SELECT * FROM wa_messages').all()).length, 0);
});

test('photos and voice notes are kept as a word, a status updates its message', async () => {
  const parsed = readWebhook(post([{ id: 'm1', from: '9715', type: 'image', image: { caption: 'leak' }, timestamp: '5' }], [{ id: 'm1', status: 'read' }]));
  assert.equal(parsed.incoming[0].body, '[photo] leak');
  assert.deepEqual(parsed.statuses, [{ id: 'm1', status: 'read' }]);
  assert.equal(await signedByMeta(Buffer.from('a'), sign(Buffer.from('a'))), true);
});

test('the inbox lists a chat per number, newest first, and one number\'s messages', async () => {
  const ins = db.prepare("INSERT INTO wa_messages (wa_id, phone, name, body, at) VALUES (?, ?, ?, ?, ?)");
  await ins.run('a', '971501112222', 'Sara', 'first', 10);
  await ins.run('b', '971501112222', 'Sara', 'second', 20);
  await ins.run('c', '971503334444', '', 'other', 30);
  const chats = await (await fetch(`${base()}/inbox/chats`)).json();
  assert.deepEqual(chats.chats.map((c) => [c.phone, c.count, c.last_body]), [['971503334444', 1, 'other'], ['971501112222', 2, 'second']]);
  const found = await (await fetch(`${base()}/inbox/chats?q=sara`)).json();
  assert.equal(found.chats.length, 1);
  const thread = await (await fetch(`${base()}/inbox/chats/971501112222`)).json();
  assert.deepEqual(thread.messages.map((m) => m.body), ['first', 'second']);
});

test('the Setup box keeps the secret encrypted and never sends it back', async () => {
  const got = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(got.verifyToken, 'verify-me');
  assert.equal(got.appSecretSet, true);
  assert.ok(!JSON.stringify(got).includes('shh'));
  const row = await db.prepare("SELECT value FROM wa_settings WHERE name = 'app_secret'").get();
  assert.notEqual(row.value, 'shh');
  await fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verifyToken: 'new', appSecret: '' }) });
  const after = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(after.verifyToken, 'new');
  assert.equal(after.appSecretSet, true); // an empty secret keeps the old one
});

test('the saifsys address and keys typed in Setup are kept encrypted, never shown, and used by the saifsys client', async () => {
  const { saifsysConfigured, saifsysActionsConfigured } = await import('../server/saifsys/client.js');
  const { loadSaifsysSettings } = await import('../server/waInbox.js');
  delete process.env.SAIFSYS_API_KEY; delete process.env.SAIFSYS_ACTION_KEY;
  assert.equal(saifsysConfigured(), false);
  await fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saifsysUrl: 'https://sys.saifholdinggroup.com/', saifsysKey: 'read-key-1', saifsysActionKey: 'write-key-1' }) });
  assert.equal(saifsysConfigured(), true);
  assert.equal(saifsysActionsConfigured(), true);
  const got = await (await fetch(`${base()}/inbox/settings`)).json();
  assert.equal(got.saifsysUrl, 'https://sys.saifholdinggroup.com');
  assert.equal(got.saifsysKeySet, true);
  assert.ok(!JSON.stringify(got).includes('read-key-1') && !JSON.stringify(got).includes('write-key-1'));
  const row = await db.prepare("SELECT value FROM wa_settings WHERE name = 'saifsys_key'").get();
  assert.ok(row.value && !row.value.includes('read-key-1'));
  // any other address is refused, and nothing is saved with it
  for (const bad of ['https://evil.example.test', 'http://sys.saifholdinggroup.com', 'https://sys.saifholdinggroup.com.evil.test', 'https://sys.saifholdinggroup.com/modules/ars']) {
    const r = await fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saifsysUrl: bad, saifsysKey: 'sneaky-key' }) });
    assert.equal(r.status, 400, bad);
  }
  assert.equal((await (await fetch(`${base()}/inbox/settings`)).json()).saifsysUrl, 'https://sys.saifholdinggroup.com');
  // empty keeps the one set; a restart (loading again from the table) still has them
  await fetch(`${base()}/inbox/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saifsysKey: '' }) });
  await loadSaifsysSettings();
  assert.equal(saifsysConfigured(), true);
});
test.after(async () => { const { useSaifsysSettings } = await import('../server/saifsys/client.js'); useSaifsysSettings({}); });
