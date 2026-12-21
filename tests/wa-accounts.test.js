import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, accountReply, useWaSender } from '../server/waInbox.js';
import { useAccountHr } from '../server/waAccounts.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971505556666';
const STAFF = { code: 'E00012', name: 'Sam Example', nickname: 'Sam', position: 'Clerk', company: 'ARS', left: false, email: 'sam@example.com', phone: '050 555 6666', salary: { basic: 4000, allowance: 1000, bonus: null, total: 5000, paid_by: 'WPS (Bank Transfer)' } };
let sent; let n = 0;

test.after(() => { useWaSender(null); useAccountHr(); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_account_sessions; DELETE FROM wa_account_log');
  sent = [];
  useWaSender(async (p) => { sent.push(p.text.body); return `wamid.C${++n}`; });
  useAccountHr(async (m, a, { q }) => ({ employee: q === STAFF.code ? STAFF : null }));
  await call('PUT', '/settings', { verifyToken: 'v', appSecret: 'shh', phoneId: '555', accessToken: 'tok' });
  await call('PUT', '/agents', { agents: [], fallback: '', accounts: true });
});
const type = async (body, phone = G) => { await accountReply([{ from: phone, type: 'text', body, id: `in${++n}` }]); return sent.at(-1); };
const asks = async (name, email, phone = G, code = 'E00012') => { await type('/accounts', phone); await type(code, phone); await type(name, phone); return type(email, phone); };

test('it is off until switched on, and ignores anything else', async () => {
  assert.equal((await accountReply([{ from: G, type: 'text', body: 'hello', id: 'a' }])).size, 0);
  await call('PUT', '/agents', { agents: [], fallback: '', accounts: false });
  assert.equal((await accountReply([{ from: G, type: 'text', body: '/accounts', id: 'b' }])).size, 0);
});

test('code, name and email from their own number give their salary, and the inbox keeps no figures', async () => {
  assert.match(await type('/accounts'), /employee code/);
  assert.match(await type('e00012'), /full name/);
  assert.match(await type('sam  example'), /work email/);
  assert.match(await type('not an email'), /email address/);
  assert.match(await type('SAM@example.com'), /Sam Example \(E00012\)[\s\S]*Total salary: AED 5,000/);
  const kept = (await db.prepare("SELECT body FROM wa_messages WHERE direction = 'out' ORDER BY id DESC LIMIT 1").get()).body;
  assert.equal(kept, '[salary details sent]');
});

test('a colleague who knows the name and email gets nothing from another number', async () => {
  assert.match(await asks('Sam Example', 'sam@example.com', '971500000009'), /could not match/);
  assert.match(await asks('Someone Else', 'sam@example.com'), /could not match/);
  assert.match(await asks('Sam Example', 'other@example.com'), /could not match/);
  assert.match(await asks('Sam Example', 'sam@example.com', G, 'E99999'), /Too many tries|could not match/);
  assert.ok(sent.every((t) => !t.includes('5,000')));
});

test('your own rules answer inside the accounts chat', async () => {
  await call('PUT', '/agents', { agents: [], fallback: '', accountingRules: [{ words: 'payslip', reply: 'Please ask HR for payslips.' }] });
  await type('/accounts');
  assert.equal(await type('I want my payslip'), 'Please ask HR for payslips.');
  assert.match(await type('E00012'), /full name/);
});

test('one phone gets three tries an hour', async () => {
  for (let i = 0; i < 3; i++) await asks('Wrong', 'sam@example.com');
  assert.match(await asks('Sam Example', 'sam@example.com'), /Too many tries/);
});
