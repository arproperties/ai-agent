import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { db } from '../server/db.js';
import { waWebhookRoutes, waInboxRoutes, useWaSender, summaryTick } from '../server/waInbox.js';
import { rentHandle, monthPrices, nightPrices, answerOffer, readDate } from '../server/waAssistant.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const app = express();
app.use('/hook', waWebhookRoutes);
app.use(express.json());
app.use('/inbox', waInboxRoutes);
const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
const call = (method, path, body) => fetch(`${base()}/inbox${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const G = '971501112222';
const say = async (text, id = '') => rentHandle(G, text, id);
const words = (r) => r.out.map((m) => m.text ?? m.body).join('\n');
const buttons = (r) => r.out.flatMap((m) => (m.buttons || []).map((b) => b.title));

let sent;
test.after(() => { useWaSender(null); server.close(); });
test.beforeEach(async () => {
  await db.exec('DELETE FROM wa_messages; DELETE FROM wa_settings; DELETE FROM wa_apartments; DELETE FROM wa_scripts; DELETE FROM wa_rent_sessions; DELETE FROM wa_rent_leads; DELETE FROM wa_rent_talks');
  sent = [];
  useWaSender(async (p) => { sent.push(p); return `wamid.OUT${sent.length}`; });
  await call('PUT', '/settings', { verifyToken: 'v', appSecret: 'shh', phoneId: '555', accessToken: 'tok' });
});
const turnOn = () => call('PUT', '/rent/settings', { on: true });
const addApt = (b = {}) => call('POST', '/rent/apartments', { label: '1 bedroom with balcony', building: 'Ayla', size_sqft: 600, monthly_rent: 8000, nightly_rate: 300, ...b });

test('the prices come down by the two steps, and 12 months is the best price', () => {
  const cfg = { extraPercent: 3, monthSteps: [100, 50], nightSteps: [50, 20] };
  assert.deepEqual(monthPrices(8000, 12, cfg), { asking: 8000, normal: 7900, floor: 7850 });
  assert.deepEqual(monthPrices(8000, 6, cfg), { asking: 8250, normal: 8150, floor: 8100 }); // 8240 rounded to 8250
  assert.deepEqual(nightPrices(300, cfg), { asking: 300, normal: 250, floor: 230 });
  const p = monthPrices(8000, 12, cfg);
  assert.deepEqual(answerOffer(p, 8100, 0), { result: 'accepted', price: 8000 });
  assert.deepEqual(answerOffer(p, 7900, 0), { result: 'accepted', price: 7900 });
  assert.deepEqual(answerOffer(p, 7000, 0), { result: 'counter', price: 7900, final: false });
  assert.deepEqual(answerOffer(p, 7000, 1), { result: 'counter', price: 7850, final: true });
});

test('dates are read in the ways people type them', () => {
  assert.equal(readDate('25/12/2026'), '2026-12-25');
  assert.equal(readDate('25-12-2026'), '2026-12-25');
  assert.equal(readDate('2026-12-25'), '2026-12-25');
  assert.equal(readDate('25 Dec 2026'), '2026-12-25');
  assert.equal(readDate('31/02/2026'), null);
  assert.equal(readDate('soon'), null);
});

test('the assistant is off until switched on, and ignores a guest who is not asking about renting', async () => {
  await addApt();
  assert.equal((await say('rent')).handled, false);
  await turnOn();
  assert.equal((await say('where is my parcel')).handled, false);
  assert.equal((await say('rent')).handled, true);
});

test('it lists the open apartments only, and says so when there are none', async () => {
  await turnOn();
  assert.match(words(await say('rent')), /no apartment open/);
  await db.exec('DELETE FROM wa_rent_sessions');
  await addApt();
  await addApt({ label: 'Studio, full', monthly_rent: 5000, active: false });
  const r = await say('rent');
  assert.match(words(r), /1 bedroom with balcony, Ayla, 600 sq ft: AED 8,000 per month/);
  assert.doesNotMatch(words(r), /Studio, full/);
});

test('a monthly negotiation: quote, counter, final price, then the guest leaves their details', async () => {
  await turnOn();
  await addApt();
  await say('rent');
  let r = await say('Choose: 1 bedroom with balcony', 'c0');
  assert.deepEqual(buttons(r), ['By the night', 'By the month', 'Other apartments']);
  r = await say('By the month', 'c1');
  r = await say('12'); // typed number picks "12 months"
  assert.match(words(r), /For 12 months, the 1 bedroom with balcony is AED 8,000 per month\. A 12-month contract gives you the best price/);
  r = await say('7000');
  assert.match(words(r), /come down to AED 7,900/);
  r = await say('7000');
  assert.match(words(r), /AED 7,850 per month for 12 months\. That is my final price/);
  assert.doesNotMatch(words(r), /7,800/);
  r = await say('Accept AED 7,850', 'c0');
  assert.match(words(r), /please type your name/);
  r = await say('x');
  assert.match(words(r), /Please type your name/);
  r = await say('Sara Khan');
  assert.match(words(r), /Emirates ID/);
  assert.match(words(await say('123')), /15 digits, starting with 784/);
  r = await say('784-1990-1234567-1');
  assert.match(words(r), /Thank you, Sara!/);
  const lead = await db.prepare('SELECT * FROM wa_rent_leads').get();
  assert.equal(lead.name, 'Sara Khan');
  assert.equal(lead.agreed, 7850);
  assert.equal(lead.asking, 8000);
  assert.equal(lead.months, 12);
  assert.equal(lead.emirates_id, '784-1990-1234567-1');
  assert.equal((await db.prepare('SELECT * FROM wa_rent_sessions').all()).length, 0, 'the chat is over');
});

test('a guest who offers the opening price or more gets a deal at the opening price', async () => {
  await turnOn();
  await addApt();
  await say('studio');
  await say('x', 'c0'); await say('x', 'c1'); await say('12');
  assert.match(words(await say('9,000')), /Deal! AED 8,000 per month for 12 months/);
});

test('by the night: dates, guests, price, then the details', async () => {
  await turnOn();
  await addApt();
  await say('apartment');
  await say('x', 'c0');
  assert.match(words(await say('By the night', 'c0')), /check-in date/);
  assert.match(words(await say('01/01/2020')), /from today on/);
  const in5 = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const in8 = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
  assert.match(words(await say(in5)), /check-out date/);
  assert.match(words(await say(in5)), /after your check-in/);
  assert.match(words(await say(in8)), /How many guests/);
  assert.match(words(await say('two')), /number of guests/);
  let r = await say('2');
  assert.match(words(r), /For 3 night\(s\), the 1 bedroom with balcony is AED 300 per night, AED 900 in total/);
  r = await say('100');
  assert.match(words(r), /AED 250 per night, AED 750 in total/);
  r = await say('Accept', 'c0');
  assert.match(words(r), /AED 250 per night/);
  await say('Omar Ali');
  await say('784199012345671');
  const lead = await db.prepare('SELECT * FROM wa_rent_leads').get();
  assert.deepEqual([lead.mode, lead.nights, lead.agreed, lead.move_in], ['night', 3, 250, in5]);
});

test('an apartment with no nightly rate leaves the price to reception', async () => {
  await turnOn();
  await addApt({ nightly_rate: 0 });
  await say('rent'); await say('x', 'c0');
  await say('By the night', 'c0');
  await say(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  await say(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
  assert.match(words(await say('2')), /reception team will confirm the price/);
});

test('stop ends the chat, asking for reception gives its number, an unknown reply asks to choose', async () => {
  await turnOn();
  await call('PUT', '/rent/settings', { receptionPhone: '+971 4 000 0000' });
  await addApt();
  await say('rent');
  assert.match(words(await say('can I talk to someone')), /reception team on \+971 4 000 0000/);
  assert.match(words(await say('banana')), /choose one of the options/);
  assert.match(words(await say('stop')), /ended our chat/);
  assert.equal((await say('hello')).handled, false);
});

test('the texts can be edited and put back, and other texts are not touched', async () => {
  await turnOn();
  await addApt();
  const list = (await (await call('GET', '/rent/scripts')).json()).scripts;
  assert.ok(list.length > 20 && list.find((s) => s.key === 'hello').vars === '{assistant}');
  await call('PUT', '/rent/scripts', { texts: { hello: 'Salaam from {assistant}! Pick one:', nope: 'ignored' } });
  assert.match(words(await say('rent')), /^Salaam from Ayla! Pick one:/);
  await call('PUT', '/rent/settings', { assistant: 'Noor' });
  await db.exec('DELETE FROM wa_rent_sessions');
  assert.match(words(await say('rent')), /^Salaam from Noor!/);
  await call('PUT', '/rent/scripts', { texts: { hello: '' } });
  await db.exec('DELETE FROM wa_rent_sessions');
  assert.match(words(await say('rent')), /^Hello! I'm Noor/);
  assert.equal((await db.prepare('SELECT * FROM wa_scripts').all()).length, 0);
});

test('apartments are checked, edited and removed', async () => {
  assert.equal((await addApt({ label: '' })).status, 400);
  assert.equal((await addApt({ monthly_rent: 50 })).status, 400);
  assert.equal((await addApt({ nightly_rate: 5 })).status, 400);
  const { id } = await (await addApt()).json();
  assert.equal((await call('PUT', `/rent/apartments/${id}`, { label: 'Studio', monthly_rent: 5500, nightly_rate: 0, active: false })).status, 200);
  const rows = (await (await call('GET', '/rent/apartments')).json()).apartments;
  assert.deepEqual([rows[0].label, rows[0].monthly_rent, rows[0].active], ['Studio', 5500, false]);
  assert.equal((await call('PUT', '/rent/apartments/999999', { label: 'x', monthly_rent: 5500 })).status, 404);
  await call('DELETE', `/rent/apartments/${id}`);
  assert.equal((await (await call('GET', '/rent/apartments')).json()).apartments.length, 0);
});

test('settings are checked', async () => {
  assert.equal((await call('PUT', '/rent/settings', { monthSteps: '100' })).status, 400);
  assert.equal((await call('PUT', '/rent/settings', { extraPercent: 90 })).status, 400);
  assert.equal((await call('PUT', '/rent/settings', { assistant: '  ' })).status, 400);
  assert.equal((await call('PUT', '/rent/settings', { monthSteps: '120,60', extraPercent: 5 })).status, 200);
  const s = await (await call('GET', '/rent/settings')).json();
  assert.deepEqual([s.monthSteps, s.extraPercent, s.on], ['120,60', 5, false]);
});

const toName = async () => { // up to "please type your name", 12 months at the opening price
  await turnOn(); await addApt();
  await say('rent'); await say('x', 'c0'); await say('x', 'c1'); await say('12'); await say('x', 'c0');
};
const putQuestions = (questions) => call('PUT', '/rent/questions', { questions });

test('the questions start as the Emirates ID alone, and a list of your own replaces it', async () => {
  const first = (await (await call('GET', '/rent/questions')).json()).questions;
  assert.deepEqual(first.map((q) => q.type), ['eid']);
  assert.equal((await putQuestions([
    { text: 'When do you move in, {first}?', type: 'date' },
    { text: 'How many people?', type: 'number' },
    { text: 'Do you need parking?', type: 'choice', options: ['Yes', 'No'] },
    { text: 'Where do you work?', type: 'text' },
  ])).status, 200);
  await toName();
  assert.match(words(await say('Sara Khan')), /^When do you move in, Sara\?/);
  assert.match(words(await say('soon')), /date like/);
  assert.match(words(await say('25/12/2030')), /How many people/);
  assert.match(words(await say('a few')), /type a number/);
  const r = await say('3');
  assert.deepEqual(buttons(r), ['Yes', 'No']);
  assert.match(words(await say('maybe')), /choose one of the options/);
  assert.match(words(await say('No', 'c1')), /Where do you work/);
  assert.match(words(await say('Travel agent')), /Thank you, Sara!/);
  const lead = (await (await call('GET', '/rent/leads')).json()).leads[0];
  assert.equal(lead.emirates_id, '');
  assert.deepEqual(lead.answers.map((a) => a.answer), ['2030-12-25', '3', 'No', 'Travel agent']);
});

test('with every question deleted the name is enough, and a bad list is refused', async () => {
  assert.equal((await putQuestions([{ text: ' ', type: 'text' }])).status, 400);
  assert.equal((await putQuestions([{ text: 'Pick', type: 'choice', options: ['Only'] }])).status, 400);
  assert.equal((await putQuestions([])).status, 200);
  await toName();
  assert.match(words(await say('Omar Ali')), /Thank you, Omar!/);
  assert.equal((await db.prepare('SELECT * FROM wa_rent_leads').all()).length, 1);
});

test('the alert number hears of a client stuck near the price, and of one who leaves their details', async () => {
  await turnOn(); await addApt();
  assert.equal((await (await call('GET', '/rent/settings')).json()).alertPhone, '', 'nobody until a number is typed');
  assert.equal((await call('PUT', '/rent/settings', { alertPhone: '123' })).status, 400);
  await call('PUT', '/rent/settings', { alertPhone: '+971 50 000 0001', alertTemplate: 'booking_alert' });
  await say('rent'); await say('x', 'c0'); await say('x', 'c1'); await say('12');
  assert.equal((await say('7000')).alert, undefined); // first offer: the assistant counters
  assert.equal((await say('5000')).alert, undefined); // too far under the final price
  const near = await say('7750');
  assert.equal(near.alert.phone, '971500000001');
  assert.match(near.alert.text, /stuck near the price[\s\S]*AED 7,750, the final price is AED 7,850/);
  assert.equal((await say('7800')).alert, undefined); // once a chat
  await say('Accept', 'c0'); await say('Sara Khan');
  const done = await say('784199012345671');
  assert.match(done.alert.text, /New booking request: Sara Khan[\s\S]*12 months at AED 7,850 per month/);
  assert.doesNotMatch(done.alert.text, /784/);
});

test('the alert goes as free text inside 24 hours, else as the template', async () => {
  await turnOn(); await addApt();
  await call('PUT', '/rent/settings', { alertPhone: '971500000001', alertTemplate: 'booking_alert', alertSend: true });
  await metaPost('wamid.a1', 'rent'); await settle();
  await metaPost('wamid.a2', 'x', 'c0'); await settle();
  await metaPost('wamid.a3', 'x', 'c1'); await settle();
  await metaPost('wamid.a4', '12'); await settle();
  await metaPost('wamid.a5', '7000'); await settle();
  sent.length = 0;
  await metaPost('wamid.a6', '7800'); await settle();
  const alert = sent.find((p) => p.to === '971500000001');
  assert.equal(alert.type, 'template');
  assert.equal(alert.template.name, 'booking_alert');
  assert.doesNotMatch(alert.template.components[0].parameters[0].text, /\n/);
});

test('the summary holds who is still talking, who said no and who left details', async () => {
  await turnOn(); await addApt();
  const chat = async (phone, ...steps) => { for (const [text, id] of steps) await rentHandle(phone, text, id || ''); };
  const toPrice = [['rent'], ['x', 'c0'], ['x', 'c1'], ['12']];
  await chat('971500000011', ...toPrice, ['7000']); // goes quiet
  await chat('971500000012', ...toPrice, ['5000'], ['5000'], ['x', 'c1']); // says no
  await chat('971500000013', ...toPrice, ['x', 'c0']); // accepts, no name yet
  await chat('971500000014', ...toPrice, ['x', 'c0'], ['Sara Khan'], ['784199012345671']);
  await metaPost('wamid.s1', 'summary'); await settle(); // from a guest: not the manager
  assert.ok(!sent.some((p) => p.text?.body.startsWith('Booking summary')));
  await call('PUT', '/rent/settings', { alertPhone: G, alertSend: true });
  sent.length = 0;
  await metaPost('wamid.s2', 'Summary'); await settle();
  assert.equal(sent.length, 1);
  const text = sent[0].text.body;
  assert.match(text, /New booking requests \(1\):\n- \+971500000014 Sara Khan/);
  assert.match(text, /no details yet \(1\):\n- \+971500000013/);
  assert.match(text, /Still talking \(1\):\n- \+971500000011,[^\n]*offered AED 7,000/);
  assert.match(text, /Said no \(1\):\n- \+971500000012,[^\n]*offered AED 5,000/);
});

test('the summary goes by itself once a day, after 5 pm in Dubai', async () => {
  await turnOn();
  await call('PUT', '/rent/settings', { alertPhone: '971500000001', alertTemplate: 'booking_alert', alertSend: true });
  await summaryTick(new Date('2026-12-21T12:59:00Z')); // 4:59 pm
  assert.equal(sent.length, 0);
  await summaryTick(new Date('2026-12-21T13:00:00Z'));
  await summaryTick(new Date('2026-12-21T15:00:00Z'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].template.name, 'booking_alert');
  await summaryTick(new Date('2026-12-22T13:05:00Z'));
  assert.equal(sent.length, 2);
});

test('while sending to the manager is off, the summary is only kept in Reem', async () => {
  await turnOn();
  await call('PUT', '/rent/settings', { alertPhone: '971500000001', alertTemplate: 'booking_alert' });
  await summaryTick(new Date('2026-12-23T13:00:00Z'));
  assert.equal(sent.length, 0);
  const row = await db.prepare("SELECT status, body FROM wa_messages WHERE phone = '971500000001'").get();
  assert.equal(row.status, 'kept');
  assert.match(row.body, /^Booking summary/);
});

test('a rule word inside an answer does not swallow it, and an older Emirates ID chat carries on', async () => {
  await turnOn(); await addApt();
  await call('PUT', '/rent/rules', { rules: [{ words: 'parking', reply: 'Parking is free.' }] });
  await call('PUT', '/rent/questions', { questions: [{ text: 'Anything you need?', type: 'text' }] });
  await say('rent'); await say('x', 'c0'); await say('x', 'c1'); await say('12'); await say('x', 'c0'); await say('Sara Khan');
  assert.match(words(await say('I need parking')), /Sara/);
  assert.equal((await db.prepare('SELECT answers FROM wa_rent_leads').get()).answers.includes('I need parking'), true);

  await db.prepare('INSERT INTO wa_rent_sessions (phone, state, updated_at) VALUES (?, ?, ?)').run(G, JSON.stringify({
    input: 'lead_eid', choices: [], apt: (await db.prepare('SELECT id FROM wa_apartments').get()).id, mode: 'month', months: 12, agreed: 7900, quote: 7900, name: 'Sara Khan',
  }), Math.floor(Date.now() / 1000));
  await say('784199012345671');
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM wa_rent_leads').get()).n, 2);
});

test('your own rules answer by the words, and the chat stays where it was', async () => {
  await turnOn(); await addApt();
  assert.equal((await call('PUT', '/rent/rules', { rules: [{ words: 'parking', reply: '' }] })).status, 400);
  await call('PUT', '/rent/rules', { rules: [{ words: 'parking, car', reply: 'Parking is free.' }, { words: '', reply: '' }] });
  assert.equal((await say('parking')).handled, false); // not about renting and no chat going
  await say('rent'); await say('x', 'c0'); await say('x', 'c1');
  assert.equal(words(await say('is there Parking?')), 'Parking is free.');
  assert.doesNotMatch(words(await say('the carpet')), /Parking/); // whole words only
  assert.match(words(await say('12')), /per month/);
});

// Meta's post -> the assistant answers with buttons, once even if Meta repeats the post
const metaPost = (id, text, replyId) => {
  const m = replyId
    ? { id, from: G, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: replyId, title: text } }, timestamp: String(Math.floor(Date.now() / 1000)) }
    : { id, from: G, type: 'text', text: { body: text }, timestamp: String(Math.floor(Date.now() / 1000)) };
  const body = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '555' }, contacts: [{ wa_id: G, profile: { name: 'Sara' } }], messages: [m] } }] }] }));
  return fetch(`${base()}/hook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'shh').update(body).digest('hex')}` } });
};
const settle = () => new Promise((r) => setTimeout(r, 400));

test('through the webhook: the assistant answers with buttons, once, and the greeting stays out of its way', async () => {
  await turnOn();
  await addApt();
  await call('PUT', '/settings', { autoReplyOn: true, autoReplyText: 'Thanks, we will reply shortly.' });
  await metaPost('wamid.1', 'rent');
  await metaPost('wamid.1', 'rent'); // repeated by Meta
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'interactive');
  assert.equal(sent[0].interactive.action.buttons[0].reply.id, 'c0');
  await metaPost('wamid.2', 'Choose: 1 bedroom with balcony', 'c0');
  await settle();
  assert.equal(sent.length, 2);
  assert.match(sent[1].interactive.body.text, /Good choice/);
  const out = await db.prepare("SELECT body FROM wa_messages WHERE direction = 'out' ORDER BY id").all();
  assert.equal(out.length, 2);
  assert.ok(sent.every((p) => !JSON.stringify(p).includes('Thanks, we will reply shortly')));
});

test('through the webhook: a message that is not about renting gets the greeting, once', async () => {
  await turnOn();
  await addApt();
  await call('PUT', '/settings', { autoReplyOn: true, autoReplyText: 'Thanks, we will reply shortly.' });
  await metaPost('wamid.5', 'AC not cooling');
  await metaPost('wamid.6', 'hello?');
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text.body, 'Thanks, we will reply shortly.');
});
