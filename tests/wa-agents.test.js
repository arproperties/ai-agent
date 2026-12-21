import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, agentReply, useWaSender } from '../server/waInbox.js';
import { useAgentModel } from '../server/waAgents.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971503334444';
let sent; let asked; let n = 0;

test.after(() => { useWaSender(null); useAgentModel(null); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_agents');
  sent = []; asked = [];
  useWaSender(async (p) => { sent.push(p.text.body); return `wamid.A${++n}`; });
  useAgentModel(async (a) => {
    asked.push(a);
    return /check-in/i.test(a.content) ? { agent: 1, in_scope: true, reply: 'Check-in is from 3 PM.' } : { agent: 0, in_scope: false, reply: '' };
  });
  await call('PUT', '/settings', { verifyToken: 'v', appSecret: 'shh', phoneId: '555', accessToken: 'tok' });
});
const RECEPTION = { name: 'Reception', instructions: 'Check-in is from 3 PM.' };
const save = (b = {}) => call('PUT', '/agents', { on: true, fallback: 'Our team will reply.', agents: [RECEPTION], ...b });
const incoming = (body) => agentReply([{ from: G, type: 'text', body, id: `in${++n}` }]);

test('agents are off until switched on, then answer from their notes', async () => {
  await save({ on: false });
  assert.equal((await incoming('check-in time?')).size, 0);
  await save();
  assert.equal((await incoming('check-in time?')).size, 1);
  assert.deepEqual(sent, ['Check-in is from 3 PM.']);
  assert.match(asked[0].system, /name="Reception"/);
  const row = await db.prepare("SELECT name FROM wa_messages WHERE direction = 'out'").get();
  assert.equal(row.name, 'Agent: Reception');
});

test('outside their notes, or when the AI fails, the default reply goes once', async () => {
  await save();
  await incoming('can you lower my rent?');
  await incoming('and a refund?');
  assert.deepEqual(sent, ['Our team will reply.']);
  await db.exec('DELETE FROM wa_messages');
  useAgentModel(async () => { throw new Error('down'); });
  await incoming('hello');
  assert.deepEqual(sent, ['Our team will reply.', 'Our team will reply.']);
});

test('after a reply typed by hand the agents keep out', async () => {
  await save();
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES ('h1', 'out', ?, '', 'text', 'Hi, this is Sam', 'sent', ?)").run(G, Math.floor(Date.now() / 1000));
  assert.equal((await incoming('check-in time?')).size, 1);
  assert.equal(sent.length, 0);
  assert.equal(asked.length, 0);
});

test('agents are added, changed, removed and checked, and can be tried without sending', async () => {
  assert.equal((await save({ agents: [{ name: '', instructions: 'x' }] })).status, 400);
  await save({ agents: [RECEPTION, { name: 'Parking', instructions: 'Free for one car.' }] });
  let got = (await (await call('GET', '/agents')).json()).agents;
  assert.deepEqual(got.map((a) => a.name), ['Reception', 'Parking']);
  await save({ agents: [{ ...got[1], name: 'Car park' }] });
  got = (await (await call('GET', '/agents')).json()).agents;
  assert.deepEqual(got.map((a) => a.name), ['Car park']);
  const tried = await (await call('POST', '/agents/try', { text: 'check-in?' })).json();
  assert.equal(tried.agent, 'Car park');
  assert.equal(sent.length, 0);
});
