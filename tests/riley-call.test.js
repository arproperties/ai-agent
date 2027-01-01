// Calling Riley: what the voice is told and how the line is opened (server/call.js), and how what is said becomes a question (client/src/lib/talk.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { callInstructions, callSession, spokenRules, startCall } from '../server/call.js';
import { makeTalk, pieces, sayable } from '../client/src/lib/talk.js';

test.after(() => closeDb());
const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n';
const line = (status = 201, body = { session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'v=0\r\nanswer' } }) => {
  const calls = [];
  return { calls, fetch: async (url, opts) => { calls.push({ url, auth: opts.headers.Authorization, body: JSON.parse(opts.body) }); return { ok: status < 300, status, json: async () => body }; } };
};
async function rosa(name = 'Rosa Vega', job = null) {
  await reset();
  const id = await makeUser(name); await db.prepare('UPDATE users SET job = ? WHERE id = ?').run(job, id);
  return { id, name, role: 'member', job };
}
const agentFor = async (userId) => {
  const { id } = await db.prepare("INSERT INTO agents (user_id, name, model) VALUES (?, 'Property Manager', 'claude-sonnet-5') RETURNING id").run(userId);
  await db.prepare("INSERT INTO agent_assignments (agent_id, user_id, mode) VALUES (?, ?, 'chat')").run(id, userId);
};

test('the voice knows who is calling and only what their own menu has', () => {
  const said = callInstructions({ name: 'Rosa Vega', lang: 'es' }, ['chats', 'workorders', 'calendar']);
  assert.match(said, /on a live phone call with Rosa Vega/);
  assert.match(said, /use Spanish/);
  assert.match(said, /work orders, repairs/);
  assert.doesNotMatch(said, /who is behind|expenses and bills/);
  for (const part of ['Backchannel policy:', 'Interruption policy:', 'Delegation policy:', 'Backend tools:', 'Do not guess the result while waiting']) assert.ok(said.includes(part), part);
});

test('the line is opened with the key kept here, and only the answer goes back', async () => {
  const me = await rosa(); await agentFor(me.id);
  const l = line();
  assert.deepEqual(await startCall(me, { sdp: SDP }, { fetch: l.fetch, key: 'k' }), { sdp: 'v=0\r\nanswer' });
  assert.equal(l.calls[0].auth, 'Bearer k');
  assert.deepEqual(l.calls[0].body.transport, { type: 'webrtc', sdp: SDP });
  assert.deepEqual(l.calls[0].body.session.delegation, { type: 'client' });
  assert.equal(l.calls[0].body.session.input.at(-1).role, 'developer');
  assert.match(l.calls[0].body.session.input.at(-1).content[0].text, /Greet Rosa by name/);
});

test('the call carries on from the chat it is made from, and from nobody else’s', async () => {
  const me = await rosa(); const other = await makeUser('Sam Cole');
  const chat = async (userId, text) => {
    const { id } = await db.prepare("INSERT INTO conversations (user_id, title) VALUES (?, 'A question') RETURNING id").run(userId);
    await db.prepare("INSERT INTO messages (conversation_id, role, content) VALUES (?, 'user', ?), (?, 'assistant', 'Two units.')").run(id, text, id);
    return id;
  };
  const mine = await callSession(me, await chat(me.id, 'Which units are empty?'));
  assert.deepEqual(mine.input.map((m) => m.role), ['user', 'assistant', 'developer']);
  assert.equal(mine.input[0].content[0].text, 'Which units are empty?');
  const theirs = await callSession(me, await chat(other, 'A private question'));
  assert.deepEqual(theirs.input.map((m) => m.role), ['developer']);
});

test('a call that cannot be opened says so, and nobody can call without end', async () => {
  const me = await rosa();
  const l = line();
  await assert.rejects(startCall(me, { sdp: SDP }, { fetch: l.fetch, key: 'k' }), /no agents/);
  await agentFor(me.id);
  await assert.rejects(startCall(me, { sdp: SDP }, { fetch: l.fetch, key: '' }), /not set up/);
  await assert.rejects(startCall(me, { sdp: 'hello' }, { fetch: l.fetch, key: 'k' }), /could not start/);
  assert.equal(l.calls.length, 0);
  await assert.rejects(startCall(me, { sdp: SDP }, { fetch: line(404, { error: { code: 'model_not_found' } }).fetch, key: 'k' }), (e) => e.status === 502 && /could not start/.test(e.message));
  await assert.rejects(startCall(me, { sdp: SDP }, { fetch: line(429, {}).fetch, key: 'k' }), /out of credit/);
  const again = async () => { for (let i = 0; i < 12; i++) await startCall(me, { sdp: SDP }, { fetch: l.fetch, key: 'k' }); };
  await assert.rejects(again(), (e) => e.status === 429 && /a lot of calls/.test(e.message));
});

test('an answer that is heard: short, and nothing changed without a yes', () => {
  const rules = spokenRules({ name: 'Rosa' }, 'Rosa: who is in two ten?');
  assert.match(rules, /one to three short sentences/);
  assert.match(rules, /ask for a yes/);
  assert.match(rules, /Rosa: who is in two ten\?/);
});

test('only what can be said is said', () => {
  assert.equal(sayable('**Two** units are empty: [210](https://example.com/u/210) and 314.'), 'Two units are empty: 210 and 314.');
  assert.equal(sayable('It is ready.\n<!--doc-->\n# Notice\nLong text\n<!--/doc-->'), 'It is ready.');
  assert.equal(sayable('| a | b |\n|---|---|\n- One\n- Two'), 'One Two');
  const long = 'A sentence here. '.repeat(200).trim();
  assert.ok(pieces(long).every((p) => p.length <= 1500 && p.endsWith('.')));
  assert.equal(pieces(long).join(' '), long);
  assert.deepEqual(pieces(''), []);
});

// A call with a pretend voice: what it was told, in order.
function talking(ask, opts = {}) {
  const told = []; let lines = [];
  const talk = makeTalk({ ask, tell: (kind, id, text) => told.push([kind, id, text]), onLines: (l) => { lines = l; }, me: 'Rosa', settle: 20, latest: 200, slow: 5000, ...opts });
  return { talk, told, lines: () => lines };
}

test('the question is what was said since the last one, with the last words waited for', async () => {
  const asked = [];
  const { talk, told, lines } = talking(async (q, heard) => { asked.push([q, heard]); return { reply: `**Answer** ${asked.length}.` }; });
  talk.add('riley', 'Hi Rosa.', 0, 500);
  talk.add('me', 'Who is in', 900, 1300);
  const first = talk.lookUp('a');
  talk.add('me', ' two ten?', 1300, 1700);
  await first;
  talk.add('riley', 'Answer one.', 2500, 3000);
  talk.add('me', 'And two eleven?', 3500, 4000);
  await talk.lookUp('b');
  assert.deepEqual(asked.map(([q]) => q), ['Who is in two ten?', 'And two eleven?']);
  assert.equal(asked[1][1], 'You: Hi Rosa.\nRosa: Who is in two ten?\nYou: Answer one.\nRosa: And two eleven?');
  assert.deepEqual(told, [['commentary', 'a', 'Answer 1.'], ['commentary', 'b', 'Answer 2.']]);
  assert.equal(lines().length, 4);
});

test('two questions at once are answered one after the other', async () => {
  const order = [];
  const { talk, told } = talking(async (q) => { order.push(`in ${q}`); await new Promise((r) => { setTimeout(r, 40); }); order.push(`out ${q}`); return { reply: q }; });
  talk.add('me', 'One.'); const a = talk.lookUp('a');
  await new Promise((r) => { setTimeout(r, 90); });
  talk.add('me', ' Two.'); const b = talk.lookUp('b');
  assert.equal(talk.busy(), true);
  await Promise.all([a, b]);
  assert.deepEqual(order, ['in One.', 'out One.', 'in Two.', 'out Two.']);
  assert.deepEqual(told.map((t) => t[2]), ['One.', 'Two.']);
  assert.equal(talk.busy(), false);
});

test('both talking at once keep their own line', () => {
  const { talk, lines } = talking(async () => ({}));
  talk.add('me', 'I would like', 0, 500); talk.add('riley', 'Sure.', 450, 700); talk.add('me', ' to book a tour', 500, 1100);
  assert.deepEqual(lines().map((l) => [l.who, l.text]), [['me', 'I would like to book a tour'], ['riley', 'Sure.']]);
});

test('a space between two sentences, and none inside a number', () => {
  const { talk, lines } = talking(async () => ({}));
  talk.add('riley', 'Let me look.', 0, 100); talk.add('riley', 'It is 2.', 200, 300); talk.add('riley', '5 miles.', 300, 400);
  assert.equal(lines().at(-1).text, 'Let me look. It is 2.5 miles.');
});

test('nothing heard, nothing back, a card in the chat, and a slow answer', async () => {
  let give = {};
  const { talk, told } = talking(async () => { if (give.slow) await new Promise((r) => { setTimeout(r, 60); }); if (give.fail) throw new Error(give.fail); return give; }, { latest: 60, slow: 30 });
  await talk.lookUp('a'); assert.match(told.pop()[2], /say it again/);
  give = { reply: '', acted: true }; talk.add('me', 'Write to Sam.'); await talk.lookUp('b'); assert.match(told.pop()[2], /ready in the chat/);
  give = { fail: 'No signal' }; talk.add('me', 'And now?'); await talk.lookUp('c'); assert.match(told.pop()[2], /did not finish: No signal/);
  told.length = 0; give = { slow: true, reply: 'Done.' }; talk.add('me', 'Again.'); await talk.lookUp('d');
  assert.deepEqual(told.map((t) => t[2]), ['Still looking, one moment.', 'Done.']);
});

test('after the call nothing more is asked or said', async () => {
  let asked = 0;
  const { talk, told } = talking(async () => { asked += 1; await new Promise((r) => { setTimeout(r, 120); }); return { reply: 'Late.' }; });
  talk.add('me', 'One?'); const a = talk.lookUp('a'); const b = talk.lookUp('b');
  await new Promise((r) => { setTimeout(r, 110); }); talk.end();
  await Promise.all([a, b]);
  assert.equal(asked, 1); assert.deepEqual(told, []);
});
