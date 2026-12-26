import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { db } from '../server/db.js';
import { waInboxRoutes, agentReply, autoReply, useWaSender, useWaMedia, readWebhook } from '../server/waInbox.js';
import http from 'node:http';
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

test.after(() => { useWaSender(null); useAgentModel(null); useDoorModel(null); useWaMedia(null); server.close(); });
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

test('an agent with the saifsys door: tools by level, booking only, the sender number as a fact, refusals handed back', async () => {
  process.env.SAIFSYS_API_KEY = 'k'; process.env.SAIFSYS_ACTION_KEY = 'a'; process.env.SAIFSYS_URL = 'http://127.0.0.1:9';
  const { doorTools, runDoor } = await import('../server/waDoor.js');
  assert.deepEqual(doorTools('none'), []);
  assert.deepEqual(doorTools('read').map((t) => t.name), ['free_units', 'send_unit_photos', 'my_bookings']);
  assert.deepEqual(doorTools('write').map((t) => t.name), ['free_units', 'send_unit_photos', 'my_bookings', 'make_booking', 'send_payment_for_check', 'change_booking_dates']);
  for (const t of doorTools('write')) assert.equal(t.input_schema.properties?.act_as, undefined); // the model cannot name who acts
  // no tool takes a module, an action name of saifsys's or a phone: nothing reaches other guests or other modules
  for (const t of doorTools('write')) for (const k of ['module', 'wa_phone', 'phone', 'guest_id']) assert.equal(t.input_schema.properties?.[k], undefined);
  const ctx = { phone: G };
  assert.match(await runDoor('none', 'free_units', { from: '2027-01-01', to: '2027-01-02' }, ctx), /may not do that/);
  assert.match(await runDoor('read', 'make_booking', { action: 'quote', body: {} }, ctx), /may not do that/);
  assert.match(await runDoor('read', 'send_payment_for_check', { booking_number: 'X', amount: 1, receipt_message_id: 1 }, ctx), /may not do that/);
  assert.match(await runDoor('write', 'saifsys_read', { module: 'ars', action: 'guest' }, ctx), /may not do that/); // the old open read is gone
  assert.match(await runDoor('write', 'make_booking', { action: 'cancel', body: {} }, ctx), /Only quote and create/);
  // saifsys not answering comes back as text for the agent, never as a crash
  assert.match(await runDoor('write', 'make_booking', { action: 'quote', body: {} }, ctx), /saifsys did not answer/);

  for (const door of ['read', 'write', 'none']) {
    await save({ agents: [{ name: 'Desk', instructions: 'x', door }] });
    assert.equal((await (await call('GET', '/agents')).json()).agents[0].door, door);
  }
  assert.equal((await save({ agents: [{ name: 'X', instructions: 'x', door: 'root' }] })).status, 200); // an unknown level becomes none
  assert.equal((await (await call('GET', '/agents')).json()).agents[0].door, 'none');
  await save({ agents: [{ name: 'Booking Desk', instructions: 'You take bookings.', door: 'write' }] });

  useAgentModel(async () => ({ agent: 1, in_scope: true, reply: '' })); // the router only picks the agent
  const seen = [];
  useDoorModel(async ({ system, messages, tools }) => {
    seen.push({ system, tools: tools.map((t) => t.name) });
    return messages.at(-1).content?.[0]?.type === 'tool_result'
      ? { content: [{ type: 'text', text: 'Saifsys said: ' + messages.at(-1).content[0].content.slice(0, 40) }] }
      : { content: [{ type: 'tool_use', id: 't1', name: 'make_booking', input: { action: 'quote', body: {} } }] };
  });
  assert.equal((await incoming('Book unit 303 from 5 to 10 Jan')).size, 1);
  assert.match(seen[0].system, new RegExp(`\\+${G}`));
  assert.deepEqual(seen[0].tools, ['free_units', 'send_unit_photos', 'my_bookings', 'make_booking', 'send_payment_for_check', 'change_booking_dates']);
  assert.match(sent[0], /^Saifsys said: /);
  assert.match(sent[0], /saifsys did not answer/);
});

test('a booking goes in as Reem WhatsApp Agent for the sender, and the last reply carries its reference', async () => {
  const got = [];
  const fake = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      got.push({ path: `${url.searchParams.get('module')}/${url.searchParams.get('action')}`, body: raw ? JSON.parse(raw) : null });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(url.searchParams.get('action') === 'create'
        ? { ok: true, booking: { booking_id: 9, booking_number: 'ARS-26-00500', total: 1050 } }
        : { ok: true, quote: { total: 1050 } }));
    });
  }).listen(0);
  process.env.SAIFSYS_API_KEY = 'k'; process.env.SAIFSYS_ACTION_KEY = 'a';
  process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
  try {
    const { runDoor } = await import('../server/waDoor.js');
    // whatever the model puts in, the name, the number and the guest come from Reem
    const done = [];
    await runDoor('write', 'make_booking', { action: 'create',
      body: { unit_id: 3, check_in: '2027-01-05', check_out: '2027-01-10', expected_total: 1050, email: 'owner@x.co', act_as: 'owner@x.co', guest_id: 77, wa_phone: '971500000000' } }, { phone: G, done });
    const posted = got.at(-1).body;
    assert.equal(posted.as_agent, 'whatsapp');
    assert.equal(posted.wa_phone, G);
    assert.equal(posted.email, undefined);
    assert.equal(posted.act_as, undefined);
    assert.equal(posted.guest_id, undefined);
    assert.equal(posted.unit_id, 3);
    assert.deepEqual(done, [{ booking_number: 'ARS-26-00500' }]);

    // the reply leaves out the reference: it is added
    await save({ agents: [{ name: 'Booking Desk', instructions: 'You take bookings.', door: 'write' }] });
    useAgentModel(async () => ({ agent: 1, in_scope: true, reply: '' }));
    const create = { type: 'tool_use', id: 't1', name: 'make_booking', input: { action: 'create', body: { unit_id: 3, check_in: '2027-01-05', check_out: '2027-01-10', expected_total: 1050 } } };
    useDoorModel(async ({ messages }) => (messages.at(-1).content?.[0]?.type === 'tool_result' ? { content: [{ type: 'text', text: 'You are booked!' }] } : { content: [create] }));
    await incoming('YES');
    assert.equal(sent.at(-1), 'You are booked!\n\nYour booking reference: ARS-26-00500');

    // out of steps after the booking: one last answer with no tools says what was done
    sent.length = 0;
    const calls = [];
    useDoorModel(async (a) => { calls.push(a); return a.tools ? { content: [{ ...create, id: `t${calls.length}` }] } : { content: [{ type: 'text', text: 'Booked unit 303, 5 to 10 Jan.' }] }; });
    await incoming('YES');
    assert.equal(calls.at(-1).tools, undefined);
    assert.match(calls.at(-1).messages.at(-1).content.at(-1).text, /Stop using tools/);
    assert.equal(sent.at(-1), 'Booked unit 303, 5 to 10 Jan.\n\nYour booking reference: ARS-26-00500');
  } finally { fake.close(); }
});

test('unit photos out through the door; a webhook keeps a file\'s id', async () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fake = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const act = url.searchParams.get('action');
    if (act === 'unit_photo_file') { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    const two = url.searchParams.get('q') === 'JVC';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, units: two ? [{ unit: '303', building: 'JVC', photos: [] }, { unit: '304', building: 'JVC', photos: [] }]
      : [{ unit: '303', building: 'JVC', photos: [{ photo_id: 7, primary: true }, { photo_id: 8, primary: false }] }] }));
  }).listen(0);
  process.env.SAIFSYS_API_KEY = 'k'; process.env.SAIFSYS_ACTION_KEY = 'a';
  process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
  try {
    const { runDoor } = await import('../server/waDoor.js');
    const parsed = readWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, messages: [
      { id: 'wamid.IMG1', from: G, type: 'image', timestamp: '1', image: { id: 'MEDIA1', mime_type: 'image/png', caption: 'receipt' } },
      { id: 'wamid.AUD1', from: G, type: 'audio', timestamp: '1', audio: { id: 'MEDIA2' } }] } }] }] }, '555');
    assert.deepEqual(parsed.incoming.map((m) => m.media), [{ id: 'MEDIA1', mime: 'image/png', name: '' }, null]);

    const images = [];
    const ctx = { phone: G, sendImage: async (to, f) => { images.push({ to, mime: f.mime, caption: f.caption }); } };
    // photos: exactly one unit, the first picture carries the caption; Look up may send them too
    assert.deepEqual(JSON.parse(await runDoor('read', 'send_unit_photos', { unit: 'JVC 303' }, ctx)), { sent: 2, unit: '303', building: 'JVC' });
    assert.equal(images.length, 2);
    assert.equal(images[0].caption, 'JVC 303');
    assert.equal(images[1].caption, '');
    assert.equal(JSON.parse(await runDoor('write', 'send_unit_photos', { unit: 'JVC' }, ctx)).sent, 0); // two units match: nothing is sent
    assert.equal(images.length, 2);
    assert.match(await runDoor('none', 'send_unit_photos', { unit: 'JVC 303' }, ctx), /may not do that/);
  } finally { fake.close(); }
});

test('the picture helpers: a guest sees the picture in the chat, and an agent sees the file as a message number', async () => {
  const uploaded = [];
  useWaMedia({ download: async () => ({ bytes: Buffer.from('x'), mime: 'image/png' }), upload: async (bytes, mime) => { uploaded.push(mime); return 'UP1'; } });
  const images = [];
  useWaSender(async (p) => { if (p.type === 'image') images.push(p.image); else sent.push(p.text.body); return `wamid.S${++n}`; });
  await save({ agents: [{ name: 'Staff Desk', instructions: 'You take staff bookings.', door: 'write' }] });
  useAgentModel(async () => ({ agent: 1, in_scope: true, reply: '' }));
  let seenSystemMessages;
  useDoorModel(async ({ messages }) => { seenSystemMessages = messages; return { content: [{ type: 'text', text: 'Got it.' }] }; });
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at, media_id, media_mime) VALUES ('wamid.R1', 'in', ?, '', 'image', '[photo] receipt', ?, 'M1', 'image/png')").run(G, Math.floor(Date.now() / 1000));
  const id = (await db.prepare("SELECT id FROM wa_messages WHERE wa_id = 'wamid.R1'").get()).id;
  assert.equal((await agentReply([{ from: G, type: 'image', body: '[photo] receipt', id: 'wamid.R1', media: { id: 'M1', mime: 'image/png', name: '' } }])).size, 1);
  assert.match(seenSystemMessages.at(-1).content, new RegExp(`\\[file: message ${id}\\]`));
  assert.deepEqual(sent, ['Got it.']);
  useWaMedia(null);
});

test('files in every message sent together are seen, not only the last one', async () => {
  await save({ agents: [{ name: 'Booking Desk', instructions: 'You take bookings.', door: 'read' }] });
  useAgentModel(async () => ({ agent: 1, in_scope: true, reply: '' }));
  let last;
  useDoorModel(async ({ messages }) => { last = messages; return { content: [{ type: 'text', text: 'Thanks.' }] }; });
  const now = Math.floor(Date.now() / 1000);
  const img = await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at, media_id, media_mime) VALUES ('wamid.B1', 'in', ?, '', 'image', '[photo]', ?, 'M1', 'image/png') RETURNING id").get(G, now);
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES ('wamid.B2', 'in', ?, '', 'text', 'here is my receipt', ?)").run(G, now);
  await agentReply([
    { from: G, type: 'image', body: '[photo]', id: 'wamid.B1', media: { id: 'M1', mime: 'image/png', name: '' } },
    { from: G, type: 'text', body: 'here is my receipt', id: 'wamid.B2' },
  ]);
  assert.equal(last.length, 1); // the batch is one question, not repeated from the history
  assert.match(last[0].content, new RegExp(`\\[file: message ${img.id}\\]`));
  assert.deepEqual(sent, ['Thanks.']);
});

test('a payment goes to saifsys to wait for a check, with the receipt from this chat only, filed once per receipt', async () => {
  const got = [];
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fake = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      got.push({ path: `${url.searchParams.get('module')}/${url.searchParams.get('action')}`, body: raw ? JSON.parse(raw) : null });
      res.setHeader('content-type', 'application/json');
      const act = url.searchParams.get('action');
      res.end(JSON.stringify(act === 'submit_payment' ? { ok: true, filed: { id: 4, status: 'waiting', booking_number: 'ARS-1', amount: 500 } }
        : act === 'change_dates' ? (JSON.parse(raw).step === 'apply' ? { ok: true, done: { changed: true, booking_number: 'ARS-1' } } : { ok: true, would: { what: 'change_now' } })
        : act === 'availability' ? { ok: true, free: [{ unit_id: 3, unit: '303' }] } : { ok: true, bookings: [] }));
    });
  }).listen(0);
  process.env.SAIFSYS_API_KEY = 'k'; process.env.SAIFSYS_ACTION_KEY = 'a';
  process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
  try {
    const { runDoor } = await import('../server/waDoor.js');
    const now = Math.floor(Date.now() / 1000);
    const mine = await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at, media_id, media_mime) VALUES ('wamid.P1', 'in', ?, '', 'image', '[photo]', ?, 'MEDIA1', 'image/png') RETURNING id").get(G, now);
    const other = await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at, media_id, media_mime) VALUES ('wamid.P2', 'in', '971500000000', '', 'image', '[photo]', ?, 'MEDIA9', 'image/png') RETURNING id").get(now);
    const done = [];
    const ctx = { phone: G, done, download: async () => ({ bytes: PNG, mime: 'image/png' }) };

    // own bookings and free units: the number is Reem's, the read is the one open action
    await runDoor('read', 'my_bookings', {}, ctx);
    assert.deepEqual(got.at(-1), { path: 'ars_wa/my_bookings', body: { as_agent: 'whatsapp', wa_phone: G } });
    await runDoor('read', 'free_units', { from: '2027-01-05', to: '2027-01-10' }, ctx);
    assert.equal(got.at(-1).path, 'ars/availability');

    const ans = JSON.parse(await runDoor('write', 'send_payment_for_check', { booking_number: 'ARS-1', amount: 500, payment_method: 'bank_transfer', receipt_message_id: mine.id }, ctx));
    assert.equal(ans.filed.status, 'waiting');
    const posted = got.at(-1);
    assert.equal(posted.path, 'ars_wa/submit_payment');
    assert.equal(posted.body.as_agent, 'whatsapp');
    assert.equal(posted.body.wa_phone, G);
    assert.equal(posted.body.request_id, `wa-receipt-${mine.id}`);
    assert.equal(posted.body.receipt.data_base64, PNG.toString('base64'));
    assert.deepEqual(done, [{ payment_waiting: 'ARS-1' }]);

    // another chat's file, or none, is refused and nothing goes to saifsys
    const before = got.length;
    assert.match(await runDoor('write', 'send_payment_for_check', { booking_number: 'ARS-1', amount: 5, receipt_message_id: other.id }, ctx), /no file from this chat/);
    assert.match(await runDoor('write', 'send_payment_for_check', { booking_number: 'ARS-1', amount: 5, receipt_message_id: 999999 }, ctx), /no file from this chat/);
    assert.equal(got.length, before);

    // date change: check changes nothing; apply goes once per ask, always as the agent for this number
    assert.match(await runDoor('read', 'change_booking_dates', { booking_number: 'ARS-1', check_in: '2027-02-01', check_out: '2027-02-06', step: 'apply' }, ctx), /may not do that/);
    assert.equal(got.length, before);
    const look = JSON.parse(await runDoor('write', 'change_booking_dates', { booking_number: 'ARS-1', check_in: '2027-02-01', check_out: '2027-02-06', step: 'check' }, ctx));
    assert.equal(look.would.what, 'change_now');
    assert.equal(done.length, 1);
    await runDoor('write', 'change_booking_dates', { booking_number: ' ARS-1 ', check_in: '2027-02-01', check_out: '2027-02-06', step: 'apply', wa_phone: '971500000000' }, ctx);
    assert.deepEqual(got.at(-1), { path: 'ars_wa/change_dates', body: { booking_number: 'ARS-1', check_in: '2027-02-01', check_out: '2027-02-06', step: 'apply', note: '',
      request_id: 'wa-dates-ARS-1-2027-02-01-2027-02-06', as_agent: 'whatsapp', wa_phone: G } });
    assert.deepEqual(done.at(-1), { dates_changed: 'ARS-1' });
  } finally { fake.close(); }
});
