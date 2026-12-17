import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { reset, closeDb, db } from './helpers/db.js';
import { fromObserver, readMessage, keepMessage } from '../server/observer.js';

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
