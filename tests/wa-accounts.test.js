import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, accountReply, useWaSender } from '../server/waInbox.js';
process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971505556666';
let sent; let n = 0;

test.after(() => { useWaSender(null); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_account_sessions');
  sent = [];
  useWaSender(async (p) => { sent.push(p.text.body); return `wamid.C${++n}`; });
  await call('PUT', '/settings', { verifyToken: 'v', appSecret: 'shh', phoneId: '555', accessToken: 'tok' });
  await call('PUT', '/agents', { agents: [], fallback: '', accounts: true });
});
const type = async (body) => (await accountReply([{ from: G, type: 'text', body, id: `in${++n}` }])).size;

test('it is off until switched on, and ignores anything else', async () => {
  assert.equal(await type('hello'), 0);
  await call('PUT', '/agents', { agents: [], fallback: '', accounts: false });
  assert.equal(await type('/accounts'), 0);
});

test('/accounts sends your reply, your rules answer, and the rest is left for a person', async () => {
  await call('PUT', '/agents', { agents: [], fallback: '', accountsReply: 'Hello from accounts.', accountingRules: [{ words: 'payslip', reply: 'Please ask HR for payslips.' }] });
  assert.equal(await type('/accounts'), 1);
  assert.equal(await type('I need my payslip'), 1);
  assert.equal(await type('what is my salary?'), 1);
  assert.deepEqual(sent, ['Hello from accounts.', 'Please ask HR for payslips.']);
  assert.equal(await type('stop'), 1);
  assert.equal(await type('payslip'), 0);
});
