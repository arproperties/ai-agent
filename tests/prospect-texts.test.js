// Writing to prospects, the yes each kind of text needs, and the public page to ask about an apartment.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { needed } from '../server/modules.js';
import { actionFor } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';
import { create } from '../server/properties.js';
import { createBooking } from '../server/leasing.js';
import { addProspect, updateProspect, getProspect, listProspects, prospectRoutes } from '../server/prospects.js';
import { KINDS, listTexts, tellProspects, placeFor, prospectTextRoutes } from '../server/prospectTexts.js';
import { useMailer } from '../server/tellPeople.js';
import { interestRoutes, saveInterest } from '../server/interest.js';
import { TEXT_CONSENT, OFFER_CONSENT } from '../server/applicationForm.js';
import { agreedNumbers, hasAgreed } from '../server/textConsent.js';
import { saveSmsSettings, addOptout, queueSms, audienceOf, sendBulk, takeEvent, offerTime, sendWaiting, useSender } from '../server/sms.js';
import { onViewing, runSmsAuto, whenText } from '../server/smsAuto.js';
import { msHere, clockHere } from '../server/leasingRegion.js';

process.env.APP_URL = 'https://jnrpro.co';
let user = { id: 0, role: 'master' };
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use('/api/interest', interestRoutes);
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext, buildingGate);
app.use('/api/leasing', prospectTextRoutes);
app.use('/api/leasing', prospectRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const call = async (method, path, body, ip = '10.0.0.1') => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
test.after(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await closeDb();
  await new Promise((ok) => setTimeout(ok, 300));
});

let mails = [];
async function place() {
  await reset();
  useSender(null);
  user = { id: 0, role: 'master' };
  mails = [];
  useMailer(async (to, subject, text) => { mails.push({ to, subject, text }); });
  const c = await create('company', { name: 'Gates Holdings LLC', phone: '4095550000', address: '1 Main St', city: 'Sour Lake', state: 'TX', zip: '77659' });
  const b = await create('building', { name: 'The Gates', signs_as: 'The Gates at Sour Lake' }, c.id);
  const other = await create('building', { name: 'Oak Court' }, c.id);
  const u1 = (await create('unit', { unit_no: '101' }, b.id)).id;
  const u2 = (await create('unit', { unit_no: '102' }, b.id)).id;
  await saveSmsSettings({ sender: 'The Gates' });
  return { c, b, other, u1, u2 };
}
const live = async (fn) => {
  process.env.TELNYX_API_KEY = 'test-key';
  try { await saveSmsSettings({ live: true, from: '+1 409 555 9999' }); return await fn(); } finally { delete process.env.TELNYX_API_KEY; }
};
const texts = () => db.prepare('SELECT phone, body, kind, event, event_key, status, prospect_id, send_at FROM sms_messages ORDER BY id').all();
const pick = (how, ...p) => p.map((x) => ({ id: x.id, [how]: true }));
const body = (kind) => KINDS.find((k) => k.key === kind).body;

test('a yes is for a number and for one kind of text', async () => {
  const { b } = await place();
  await addProspect({ full_name: 'Home', phone: '409-555-0101', texts_ok: true });
  await addProspect({ full_name: 'Offers', phone: '(409) 555 0102', offers_ok: true });
  await db.prepare('INSERT INTO lease_applications (submit_key, full_name, phone, building_id, answers_enc, agreed, signature) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('k1', 'Both', '+1 409 555 0103', b.id, 'x', JSON.stringify({ texts: TEXT_CONSENT, offers: OFFER_CONSENT }), 'Both');
  const t = await agreedNumbers('texts');
  const o = await agreedNumbers('offers');
  const said = ['+14095550101', '+14095550102', '+14095550103', '+14095550104', '555-0101', null].map((n) => [t.has(n), o.has(n)]);
  assert.deepEqual(said, [[true, false], [false, true], [true, true], [false, false], [false, false], [false, false]]);
});

test('no text goes to somebody who did not agree: alone, by itself or in bulk; an answer and a stranger are fine', async () => {
  await place();
  const p = await addProspect({ full_name: 'Dee Fox', phone: '409-555-0177' });
  const to = { phone: p.phone, name: p.full_name, prospect_id: p.id };
  for (const kind of ['manual', 'reply', 'auto', 'bulk']) await assert.rejects(queueSms(to, 'Hello there', { kind }), /Dee Fox has not agreed to texts yet/);
  await assert.rejects(queueSms({ phone: p.phone }, 'Hello there'), /Dee Fox has not agreed/, 'the number is theirs, typed or picked');
  assert.ok(await queueSms({ phone: '409-555-0999' }, 'Can you fix a sink today?'), "a number that is nobody's here");
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in1', from: { phone_number: '+14095550177' }, text: 'Is it still open?' } } });
  assert.ok(await queueSms(to, 'Yes, it is', { kind: 'reply' }), 'they wrote to us');
  await assert.rejects(queueSms(to, 'Hello there', { kind: 'bulk' }), /has not agreed/, 'which is no yes to more');
  assert.deepEqual((await audienceOf({ type: 'prospects' })).map((x) => x.skip), ['Has not agreed to offers by text']);
  await updateProspect(p.id, { texts_ok: true });
  await assert.rejects(sendBulk({ audience: { type: 'prospects' }, body: 'We have a special.' }), /Nobody in that group/, 'a yes to texts about their home is not one to offers');
  await updateProspect(p.id, { offers_ok: true });
  assert.equal((await sendBulk({ audience: { type: 'prospects' }, body: 'We have a special.' })).count, 1);
  assert.equal((await getProspect(p.id)).reply, 'Is it still open?', 'their last answer shows on their card');
});

test('what each message says: the unit, the building, or the apartments in general', async () => {
  const unit = { unit_no: '101', building: 'The Gates' };
  assert.deepEqual(['interested', 'tour', 'reminder'].map((k) => placeFor(k, unit)), Array(3).fill('unit 101 at The Gates'));
  assert.deepEqual(['interested', 'tour', 'reminder'].map((k) => placeFor(k, { building: 'The Gates' })), ['an apartment at The Gates', 'The Gates', 'The Gates']);
  assert.deepEqual(['interested', 'tour', 'reminder'].map((k) => placeFor(k, {})), ['an apartment with us', 'our apartments', 'the property']);
  // A word the phone company itself answers or stops on is never asked for.
  for (const k of KINDS) assert.doesNotMatch(k.body, /\b(reply|text) ["“]?(yes|stop|cancel|end|quit)\b/i, k.key);
  assert.deepEqual(KINDS.filter((k) => k.needs === 'texts').map((k) => k.key), ['reminder'], 'all but the reminder are offers');
});

test('texts: each kind only to who agreed to it, and never after a STOP', async () => {
  const { u1 } = await place();
  const tour = Date.now() + 3 * 86400_000;
  const both = await addProspect({ full_name: 'Ann Lee', phone: '4095550101', unit_id: u1, texts_ok: true, offers_ok: true, viewing_at: tour });
  const home = await addProspect({ full_name: 'Bob Ray', phone: '4095550102', texts_ok: true, viewing_at: tour });
  const none = await addProspect({ full_name: 'Cal Moe', phone: '4095550103' });
  const stop = await addProspect({ full_name: 'Dee Fox', phone: '4095550104', texts_ok: true, offers_ok: true });
  await addOptout({ phone: '4095550104' });
  const list = await listTexts();
  const why = (kind) => Object.fromEntries(list.people.map((p) => [p.full_name, p.no_text[kind]]));
  const NO = 'Has not agreed to offers by text';
  assert.deepEqual(why('interested'), { 'Ann Lee': null, 'Bob Ray': NO, 'Cal Moe': NO, 'Dee Fox': 'Stopped texts' });
  assert.deepEqual(why('reminder'), { 'Ann Lee': null, 'Bob Ray': null, 'Cal Moe': 'Has not agreed to texts', 'Dee Fox': 'Stopped texts' });
  const off = await tellProspects({ kind: 'interested', body: body('interested'), to: pick('text', both) });
  assert.deepEqual([off.told, off.people[0].problems], [0, ['Texts are not switched on yet']]);
  await live(async () => {
    const a = await tellProspects({ kind: 'interested', body: body('interested'), to: pick('text', both, home, none, stop) });
    assert.deepEqual(a.people.map((p) => p.told), [true, false, false, false]);
    const r = await tellProspects({ kind: 'reminder', body: body('reminder'), to: pick('text', both, home, none, stop) });
    assert.deepEqual(r.people.map((p) => [p.told, p.problems[0]]), [[true, undefined], [true, undefined], [false, 'No tour booked'], [false, 'No tour booked']]);
  });
  const sent = await texts();
  assert.deepEqual(sent.map((m) => [m.prospect_id, m.kind, m.event]), [[both.id, 'bulk', null], [both.id, 'bulk', 'viewing_reminder'], [home.id, 'bulk', 'viewing_reminder']]);
  assert.match(sent[0].body, /^Hi Ann, this is The Gates\. Are you still interested in unit 101 at The Gates\? Just reply.*\nReply STOP to opt out\.$/s);
  assert.ok(sent[1].body.includes(`your tour of unit 101 at The Gates is on ${whenText(tour)}.`));
  const card = (await listProspects()).find((p) => p.id === both.id);
  assert.deepEqual([card.asked_what, card.asked_how, card.texts_agreed, card.offers_agreed], ['reminder', 'text', true, true]);
  assert.equal((await getProspect(none.id)).asked_at, null, 'not told, not marked');
});

test('an open unit or a discount: only a unit that is really open, and only what is true is said', async () => {
  const { u1, u2 } = await place();
  const ann = await addProspect({ full_name: 'Ann Lee', email: 'ann@example.com' });
  const lease = (unit_id, end_date) => createBooking({ unit_id, start_date: '2026-01-01', end_date, rent_amount: 900, status: 'confirmed', tenant: { full_name: 'Tenant' } });
  let d = await listTexts();
  assert.deepEqual([d.units.map((u) => u.label), d.any, d.link], [['Unit 101 at The Gates', 'Unit 102 at The Gates'], 'We have apartments available now.', 'https://jnrpro.co/interest']);
  await lease(u1, '2099-12-31');
  const r = await tellProspects({ kind: 'offer', unit_id: u2, subject: 'An apartment for you at {company}', to: pick('email', ann),
    body: 'Hi {first}, this is The Gates. Unit 102 at The Gates is available now. Special: $200 off the first month.' });
  assert.equal(r.told, 1);
  assert.deepEqual([mails[0].to, mails[0].subject], ['ann@example.com', 'An apartment for you at The Gates']);
  assert.match(mails[0].text, /\$200 off the first month\./);
  await assert.rejects(tellProspects({ kind: 'offer', unit_id: u1, to: pick('email', ann), body: 'Unit 101 is available now.' }), /Unit 101 is not available anymore/);
  await lease(u2, '2099-12-31');
  d = await listTexts();
  assert.deepEqual([d.units, d.any], [[], 'Are you still looking for an apartment?']);
});

test('an email says whose it is, how to stop it, and where to say yes to texts', async () => {
  await place();
  const no = await addProspect({ full_name: 'Cal Moe', phone: '4095550103', email: 'cal@example.com' });
  const yes = await addProspect({ full_name: 'Ann Lee', phone: '4095550101', email: 'ann@example.com', offers_ok: true });
  await tellProspects({ kind: 'tour', body: body('tour'), to: pick('email', no, yes) });
  for (const m of mails) { assert.match(m.text, /The Gates\n1 Main St, Sour Lake, TX 77659\n/); assert.match(m.text, /No more emails like this\? Reply and tell us\./); }
  assert.match(mails[0].text, /Would you like to reserve a tour of our apartments\?/);
  assert.match(mails[0].text, /Say yes here: https:\/\/jnrpro\.co\/interest/);
  assert.doesNotMatch(mails[1].text, /Say yes here/, 'somebody who agreed is not asked again');
});

test('offers go from 9 AM to 9 PM, on Sundays from noon', async () => {
  const at = (d, t) => { const ms = offerTime(msHere(d, t)); return ms && Object.values(clockHere(ms)).join(' '); };
  assert.equal(at('2026-12-16', '10:00'), null);
  assert.equal(at('2026-12-16', '08:15'), '2026-12-16 09:00');
  assert.equal(at('2026-12-16', '21:00'), '2026-12-17 09:00');
  assert.equal(at('2026-12-19', '23:30'), '2026-12-20 12:00', 'Saturday night waits for Sunday noon');
  assert.equal(at('2026-12-20', '11:59'), '2026-12-20 12:00');
  assert.equal(at('2026-12-20', '12:00'), null);
  await place();
  await addProspect({ full_name: 'Ann Lee', phone: '4095550101', offers_ok: true, texts_ok: true });
  const sunday = msHere('2099-12-27', '10:00');
  const m = await queueSms({ phone: '4095550101' }, 'We have a special.', { kind: 'bulk', needs: 'offers', send_at: sunday });
  assert.deepEqual([m.status, Number(m.send_at)], ['scheduled', msHere('2099-12-27', '12:00')]);
  const home = await queueSms({ phone: '4095550101' }, 'Your tour is today.', { kind: 'bulk', send_at: sunday });
  assert.equal(Number(home.send_at), sunday, 'their own tour is no offer');
});

test('a tour booked for the same day is not texted twice, and a moved one takes its old texts back', async () => {
  const { b } = await place();
  await saveSmsSettings({ events: Object.fromEntries(['viewing_changed', 'viewing_reminder'].map((k) => [k, { on: true }])) });
  const at = Date.now() + 5 * 3600_000;
  const p = await addProspect({ full_name: 'Dee Fox', phone: '4095550177', building_id: b.id, viewing_at: at, texts_ok: true });
  await onViewing(null, p);
  assert.match((await texts())[0].body, /your tour of The Gates is booked for/);
  assert.equal(await runSmsAuto(undefined, Date.now()), 0, 'just told: no reminder right after');
  assert.equal(await runSmsAuto(undefined, at - 90 * 60_000), 1, 'two hours before, as always');
  const later = at + 86400_000;
  await onViewing(p, await updateProspect(p.id, { viewing_at: later }));
  assert.deepEqual((await texts()).map((m) => [m.event, m.status]), [['viewing_changed', 'cancelled'], ['viewing_reminder', 'cancelled'], ['viewing_changed', 'queued']]);
  // Staff sent the reminder themselves: the automatic one for the same stretch does not follow it.
  const other = await addProspect({ full_name: 'Ann Lee', phone: '4095550101', viewing_at: Date.now() + 20 * 3600_000, texts_ok: true });
  await live(() => tellProspects({ kind: 'reminder', body: body('reminder'), to: pick('text', other) }));
  await runSmsAuto(undefined, Date.now());
  assert.equal((await texts()).filter((m) => m.prospect_id === other.id).length, 1);
});

test('the public page: a new prospect to follow up today, with the words they agreed to', async () => {
  const { b, other } = await place();
  const form = { full_name: ' Ann  Lee ', phone: '(409) 555-0101', email: 'Ann@Example.com', building_id: String(b.id), tour_date: '2099-01-05', tour_time: 'morning', message: '2 bedrooms', offers: true };
  assert.deepEqual((await call('GET', '/interest')).body, { buildings: [{ id: other.id, name: 'Oak Court' }, { id: b.id, name: 'The Gates' }] });
  assert.deepEqual((await call('POST', '/interest', form)).body, { ok: true });
  const [p] = await listProspects();
  assert.deepEqual([p.full_name, p.email, p.source, p.status, p.due, p.building, p.texts_agreed, p.offers_agreed], ['Ann Lee', 'ann@example.com', 'Website', 'new', true, 'The Gates', false, true]);
  assert.match(p.notes, /^Website \d\d\/\d\d\/\d{4}: would like a tour on 01\/05\/2099 \(morning\)\. 2 bedrooms$/);
  assert.equal(p.viewing_at, null, 'the office books the tour');
  const kept = JSON.parse((await db.prepare('SELECT agreed FROM lease_prospects WHERE id = ?').get(p.id)).agreed);
  assert.deepEqual([kept.offers.words, kept.offers.phone, kept.texts], [OFFER_CONSENT, '+14095550101', undefined]);
  assert.ok(!('agreed' in p), 'and where it was sent from stays out of the list');
  // Again, from the link in an email: the same person, the other box; a yes is never taken away here.
  await call('POST', '/interest', { full_name: 'Somebody Else', phone: '409.555.0101', texts: true });
  const now = await listProspects();
  assert.deepEqual([now.length, now[0].full_name, now[0].texts_agreed, now[0].offers_agreed], [1, 'Ann Lee', true, true]);
  // Known by email only: the number they give is theirs now.
  const cal = await addProspect({ full_name: 'Cal Moe', email: 'cal@example.com' });
  await saveInterest({ full_name: 'Cal', email: 'cal@example.com', phone: '4095550103', offers: true });
  assert.deepEqual([(await getProspect(cal.id)).offers_agreed, await hasAgreed('4095550103', 'offers')], [true, true]);
  // The same email with another number is not put on the record: it may be somebody else.
  await saveInterest({ full_name: 'Cal', email: 'cal@example.com', phone: '4095550188' });
  assert.equal((await listProspects()).length, 3);
});

test('the public page refuses what cannot be used, keeps robots out and does not go on forever', async () => {
  await place();
  for (const [what, said] of [[{}, /your name/], [{ full_name: 'A' }, /phone number or an email/], [{ full_name: 'A', phone: '555-0101' }, /not complete/], [{ full_name: 'A', email: 'nope' }, /email does not look right/],
    [{ full_name: 'A', email: 'a@example.com', offers: true }, /add your cell phone/], [{ full_name: 'A', email: 'a@example.com', tour_date: '2001-01-01' }, /in the past/]]) {
    await assert.rejects(saveInterest(what), said);
  }
  assert.deepEqual((await call('POST', '/interest', { full_name: 'Robot', email: 'r@example.com', company: 'Spam Inc' }, '10.0.0.9')).body, { ok: true });
  assert.equal((await listProspects()).length, 0);
  const send = (n) => call('POST', '/interest', { full_name: `P${n}`, email: `p${n}@example.com` }, '10.0.0.7');
  const codes = [];
  for (let n = 0; n < 9; n += 1) codes.push((await send(n)).status);
  assert.deepEqual(codes, [...Array(8).fill(200), 429]);
});

test('who may: the Prospects tick, Add to send, and only the prospects of their own property', async () => {
  const { b, other } = await place();
  assert.deepEqual(needed('GET', '/leasing/prospects/texts'), ['prospects']);
  assert.equal(actionFor('POST', '/leasing/prospects/texts'), 'add');
  const mine = await addProspect({ full_name: 'Mine', email: 'm@example.com', building_id: b.id });
  const theirs = await addProspect({ full_name: 'Theirs', email: 't@example.com', building_id: other.id });
  const id = await makeUser('Manager');
  await setBuildingAccess(id, { limited: true, building_ids: [b.id] });
  user = { id, role: 'user' };
  const list = await call('GET', '/leasing/prospects/texts');
  assert.deepEqual([list.status, list.body.people.map((p) => p.full_name)], [200, ['Mine']]);
  const bad = await call('POST', '/leasing/prospects/texts', { kind: 'interested', body: body('interested'), to: pick('email', mine, theirs) });
  assert.equal(bad.status, 404);
  assert.equal(mails.length, 0, 'nobody is written to when one of them is not theirs');
  assert.equal((await call('POST', '/leasing/prospects/texts', { kind: 'interested', body: body('interested'), to: pick('email', mine) })).body.told, 1);
});
