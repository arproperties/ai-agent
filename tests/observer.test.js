import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { userModules } from '../server/modules.js';
import { fromObserver, readMessage, keepMessage, observedChats, observedMessages } from '../server/observer.js';

test.after(() => closeDb());

function knock(key) {
  return new Promise((resolve) => {
    const req = { get: (name) => (name.toLowerCase() === 'x-observer-key' ? key : undefined) };
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(body) { resolve({ status: this.statusCode, body }); } };
    fromObserver(req, res, () => resolve({ status: null }));
  });
}

test('the door is shut until its key is set, and wants the right key', async () => {
  delete process.env.OBSERVER_KEY;
  assert.equal((await knock('anything')).status, 503);
  process.env.OBSERVER_KEY = 'right-key';
  assert.equal((await knock('wrong-key')).status, 401);
  assert.equal((await knock(undefined)).status, 401);
  assert.equal((await knock('right-key')).status, null);
});

test('a message and its file are kept once, however often it is sent', async () => {
  await reset();
  const m = readMessage({
    id: 'wa-1', chat: 'Rentals', from_name: 'Ahmed', from_number: '+971 50 123 4567',
    sent_at: '2026-12-17T10:15:00+04:00', text: 'Cheque attached',
    attachments: [{ name: 'cheque.jpg', mime: 'image/jpeg', data_base64: Buffer.from('jpeg bytes').toString('base64') }],
  }, 0);
  assert.equal(await keepMessage(m), true);
  assert.equal(await keepMessage(m), false);

  const rows = await db.prepare('SELECT * FROM observer_messages').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].from_number, '971501234567');
  assert.equal(rows[0].sent_at, Date.parse('2026-12-17T06:15:00Z') / 1000);

  const files = await db.prepare('SELECT * FROM observer_attachments').all();
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'cheque.jpg');
  assert.ok(existsSync(files[0].path));
  assert.equal(readFileSync(files[0].path, 'utf8'), 'jpeg bytes');
});

test('a message with no id, or a file with no data, is refused', () => {
  assert.throws(() => readMessage({ text: 'hi' }, 0), /no "id"/);
  assert.throws(() => readMessage({ id: 'x', attachments: [{ name: 'a.pdf' }] }, 0), /no "data_base64"/);
});

test("the master's screen lists chats newest first, and a chat's messages with their files", async () => {
  await reset();
  const b64 = (t) => Buffer.from(t).toString('base64');
  await keepMessage(readMessage({ id: 'a1', chat: 'Rentals', from_name: 'Ahmed', sent_at: 100, text: 'first' }, 0));
  await keepMessage(readMessage({ id: 'a2', chat: 'Rentals', from_name: 'Sara', sent_at: 300, text: '',
    attachments: [{ name: 'voice.ogg', mime: 'audio/ogg', data_base64: b64('ogg') }, { name: 'page.html', mime: 'text/html', data_base64: b64('<b>') }] }, 1));
  await keepMessage(readMessage({ id: 'b1', chat: 'Accounting', from_name: 'Ali', sent_at: 200, text: 'invoice' }, 2));

  const chats = await observedChats();
  assert.deepEqual(chats.map((c) => c.chat), ['Rentals', 'Accounting']);
  assert.equal(chats[0].count, 2);
  assert.equal(chats[0].last_body, '[file]');
  assert.equal(chats[0].last_from, 'Sara');
  assert.deepEqual((await observedChats('invoice')).map((c) => c.chat), ['Accounting']);

  const msgs = await observedMessages('Rentals');
  assert.deepEqual(msgs.map((m) => m.body), ['first', '']);
  assert.equal(msgs[0].files.length, 0);
  assert.deepEqual(msgs[1].files.map((f) => [f.name, f.inline]), [['voice.ogg', true], ['page.html', false]]);
  assert.equal(msgs[1].files[0].path, undefined); // where it sits on disk never leaves the server
});

test('the screen is a company module: the master has it, ticked staff get it, external people never do', async () => {
  await reset();
  const rona = await makeUser('Rona');
  const guest = await makeUser('Guest');
  await db.prepare('UPDATE users SET external = true WHERE id = ?').run(guest);
  assert.ok((await userModules({ role: 'master' })).includes('whatsapp_observer'));
  assert.ok(!(await userModules({ id: rona, role: 'user' })).includes('whatsapp_observer'), 'not given until ticked');
  for (const id of [rona, guest]) await db.prepare("INSERT INTO module_access (user_id, module) VALUES (?, 'whatsapp_observer')").run(id);
  assert.ok((await userModules({ id: rona, role: 'user' })).includes('whatsapp_observer'));
  assert.ok(!(await userModules({ id: guest, role: 'user', external: true })).includes('whatsapp_observer'));
});
