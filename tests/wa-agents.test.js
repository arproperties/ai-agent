import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, agentReply, autoReply, useWaSender } from '../server/waInbox.js';
import { useAgentModel, useDoorModel } from '../server/waAgents.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use(express.json());
const who = { user: { id: 0, role: 'master' } };
app.use((req, res, next) => { req.user = who.user; next(); });
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971503334444';
let sent; let asked; let n = 0;

test.after(() => { useWaSender(null); useAgentModel(null); useDoorModel(null); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_agents; DELETE FROM wa_auto_off');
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

test('a row picked from the Agents page answers from that agent\'s prompt; only my own agents are offered; a deleted agent leaves no row', async () => {
  const user = (await db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES ('T', 'wa-pick@test.local', 'x', 'master') RETURNING id").get()).id;
  const other = (await db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES ('O', 'wa-other@test.local', 'x', 'master') RETURNING id").get()).id;
  const agent = await db.prepare("INSERT INTO agents (user_id, name, persona) VALUES (?, 'WhatsApp ARS Booking', 'Studio AED 3,000 a month.') RETURNING id").get(user);
  const theirs = await db.prepare("INSERT INTO agents (user_id, name, persona) VALUES (?, 'Someone else', 'x') RETURNING id").get(other);
  const assigned = await db.prepare("INSERT INTO agents (user_id, name, persona) VALUES (?, 'Lawyer', 'private notes') RETURNING id").get(other);
  await db.prepare("INSERT INTO agent_assignments (user_id, agent_id, mode) VALUES (?, ?, 'chat')").run(user, assigned.id);
  who.user = { id: user, role: 'master' };
  try {
    assert.equal((await save({ agents: [{ agent_id: 999999, active: true }] })).status, 400);
    assert.equal((await save({ agents: [{ agent_id: theirs.id, active: true }] })).status, 400);
    assert.equal((await save({ agents: [{ agent_id: assigned.id, active: true }] })).status, 400); // only assigned, not mine
    assert.equal((await save({ agents: [{ agent_id: agent.id, active: true }] })).status, 200);
    const list = await (await call('GET', '/agents')).json();
    assert.equal(list.agents[0].name, 'WhatsApp ARS Booking');
    assert.deepEqual(list.choices.map((c) => c.name), ['WhatsApp ARS Booking']);
    await incoming('how much is a studio?');
    assert.match(asked[0].system, /name="WhatsApp ARS Booking" tools="no">\nStudio AED 3,000 a month\./);

    // someone else's choice still shows its agent on my screen
    who.user = { id: other, role: 'master' };
    const seen = await (await call('GET', '/agents')).json();
    assert.ok(seen.choices.some((c) => c.id === agent.id));
    who.user = { id: user, role: 'master' };

    // deleting the agent takes its row with it, so Setup can still be saved
    await db.prepare('DELETE FROM agents WHERE id = ?').run(agent.id);
    assert.equal((await (await call('GET', '/agents')).json()).agents.length, 0);
    assert.equal((await save({ agents: [] })).status, 200);
  } finally {
    who.user = { id: 0, role: 'master' };
    await db.prepare('DELETE FROM wa_agents').run();
    await db.prepare('DELETE FROM agents WHERE id IN (?, ?, ?, ?)').run(agent.id, theirs.id, assigned.id, 0);
    await db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(user, other);
  }
});

test('automatic replies can be switched off for one chat, and back on', async () => {
  await save();
  await call('PUT', '/settings', { autoReplyOn: true, autoReplyText: 'Thanks, we will reply shortly.' });
  assert.equal((await call('PUT', `/chats/${G}/auto`, { on: 'no' })).status, 400);
  assert.equal((await call('PUT', `/chats/${G}/auto`, { on: false })).status, 200);
  const msg = [{ from: G, type: 'text', body: 'check-in time?', id: `in${++n}` }];
  assert.equal((await agentReply(msg)).size, 0); // the agent stays quiet for this number
  assert.equal(await autoReply({ incoming: msg }), 0); // and so does the greeting
  assert.equal(sent.length, 0);
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES ('wamid.off1', 'in', ?, '', 'text', 'hi', ?)").run(G, Math.floor(Date.now() / 1000));
  assert.equal((await (await call('GET', `/chats/${G}`)).json()).autoOff, true);
  assert.equal((await (await call('GET', '/chats')).json()).chats.find((c) => c.phone === G).auto_off, true);
  assert.equal((await call('PUT', `/chats/${G}/auto`, { on: true })).status, 200);
  assert.equal((await (await call('GET', `/chats/${G}`)).json()).autoOff, false);
  assert.equal((await agentReply(msg)).size, 1); // back on
  assert.deepEqual(sent, ['Check-in is from 3 PM.']);
});

test('an agent with the saifsys door: tools by level, only ARS modules, the sender number as a fact, refusals handed back', async () => {
  process.env.SAIFSYS_API_KEY = 'k'; process.env.SAIFSYS_ACTION_KEY = 'a'; process.env.SAIFSYS_URL = 'http://127.0.0.1:9';
  const { doorTools, runDoor } = await import('../server/waDoor.js');
  assert.deepEqual(doorTools('none'), []);
  assert.deepEqual(doorTools('read').map((t) => t.name), ['saifsys_read']);
  assert.deepEqual(doorTools('write').map((t) => t.name), ['saifsys_read', 'saifsys_act']);
  // a read-only agent cannot act, and no agent reaches a module outside ARS
  assert.match(await runDoor('read', 'saifsys_act', { module: 'ars_payment', action: 'record', act_as: 'a@b.co', body: {} }), /may not do that/);
  assert.match(await runDoor('write', 'saifsys_read', { module: 'hr', action: 'x' }), /not open/);
  assert.match(await runDoor('write', 'saifsys_act', { module: 'realestate_renewal', action: 'x', act_as: 'a@b.co', body: {} }), /not open/);
  assert.match(await runDoor('write', 'saifsys_act', { module: 'ars_block', action: 'quote', act_as: 'not-an-email', body: {} }), /no_act_as/);
  // saifsys not answering comes back as text for the agent, never as a crash
  assert.match(await runDoor('write', 'saifsys_act', { module: 'ars_block', action: 'quote', act_as: 'a@b.co', body: {} }), /saifsys did not answer/);

  await save({ agents: [{ name: 'Staff Desk', instructions: 'You take staff bookings.', door: 'write' }] });
  assert.equal((await (await call('GET', '/agents')).json()).agents[0].door, 'write');
  assert.equal((await save({ agents: [{ name: 'X', instructions: 'x', door: 'root' }] })).status, 200); // an unknown level becomes none
  assert.equal((await (await call('GET', '/agents')).json()).agents[0].door, 'none');
  await save({ agents: [{ name: 'Staff Desk', instructions: 'You take staff bookings.', door: 'write' }] });

  useAgentModel(async () => ({ agent: 1, in_scope: true, reply: '' })); // the router only picks the agent
  const seen = [];
  useDoorModel(async ({ system, messages, tools }) => {
    seen.push({ system, tools: tools.map((t) => t.name) });
    return messages.at(-1).content?.[0]?.type === 'tool_result'
      ? { content: [{ type: 'text', text: 'Saifsys said: ' + messages.at(-1).content[0].content.slice(0, 40) }] }
      : { content: [{ type: 'tool_use', id: 't1', name: 'saifsys_act', input: { module: 'ars_payment', action: 'quote', act_as: 'a@b.co', body: {} } }] };
  });
  assert.equal((await incoming('PAYMENT: booking ARS-26-00294 500 cash')).size, 1);
  assert.match(seen[0].system, new RegExp(`\\+${G}`));
  assert.deepEqual(seen[0].tools, ['saifsys_read', 'saifsys_act']);
  assert.match(sent[0], /^Saifsys said: /);
  assert.match(sent[0], /saifsys did not answer/);
});
