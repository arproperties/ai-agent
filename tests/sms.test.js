import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, recordPayment, bookingPayments } from '../server/leasing.js';
import {
  e164, queueSms, sendWaiting, useSender, saveSmsSettings, getSmsSettings, takeEvent, signedByTelnyx, thread, threads, tenantTexts,
  audienceOf, sendBulk, sendOne, cancelMessage, addOptout, removeOptout, addTemplate, listTemplates, fill, isQuiet, whoIs, approval, setAsk,
} from '../server/sms.js';
import { runSmsAuto, onWorkOrder, onViewing, onPayment, whenText } from '../server/smsAuto.js';
import { needed } from '../server/modules.js';
import { msHere, clockHere } from '../server/leasingRegion.js';
import { actionFor } from '../server/actions.js';

test.after(() => closeDb());

const NOON = 12;
const all = () => db.prepare('SELECT * FROM sms_messages ORDER BY id').all();

// Two tenants in one building, one in another; Ann's rent is due on the 1st.
async function place() {
  await reset();
  useSender(null);
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC' });
  const b1 = await create('building', { name: 'The Gates' }, c.id);
  const b2 = await create('building', { name: 'Oak Court' }, c.id);
  const u1 = await create('unit', { unit_no: '101', floor: '1' }, b1.id);
  const u2 = await create('unit', { unit_no: '201', floor: '2' }, b1.id);
  const u3 = await create('unit', { unit_no: '5' }, b2.id);
  const lease = (u, name, phone, extra = {}) => createBooking({ unit_id: u.id, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 1000, status: 'confirmed',
    tenant: { full_name: name, phone }, ...extra }, staff);
  const ann = await lease(u1, 'Ann Lee', '409-555-0101');
  const bob = await lease(u2, 'Bob Ray', '(409) 555-0102');
  const cal = await lease(u3, 'Cal Moe', '');
  await db.prepare('UPDATE lease_tenants SET texts_ok = true').run(); // they all agreed to texts
  await saveSmsSettings({ sender: 'JNR Properties' });
  return { staff, ann, bob, cal, b1, b2, u1, u2, u3 };
}
const on = (...keys) => saveSmsSettings({ events: Object.fromEntries(keys.map((k) => [k, { on: true }])) });

test('phone numbers are written the one way texts need', () => {
  assert.equal(e164('409-555-0101'), '+14095550101');
  assert.equal(e164('(409) 555 0101'), '+14095550101');
  assert.equal(e164('1 409 555 0101'), '+14095550101');
  assert.equal(e164('+971 50 123 4567'), '+971501234567');
  assert.equal(e164('555-0101'), null, 'seven digits is not a whole number');
  assert.equal(e164(''), null);
  assert.equal(fill('{company}: Hi {first}, {missing} unit {unit}.', { company: 'JNR', first: 'Ann', unit: '101' }), 'JNR: Hi Ann, unit 101.');
  for (const [d, t] of [['2027-01-15', '14:30'], ['2027-07-04', '09:05'], ['2027-03-14', '03:30']]) assert.deepEqual(clockHere(msHere(d, t)), { date: d, time: t }, `${d} ${t} on the business's clock`);
  assert.equal(msHere('2027-01-15', '25:00'), null);
  assert.ok(isQuiet({ from: 21, to: 8 }, 22) && isQuiet({ from: 21, to: 8 }, 7) && !isQuiet({ from: 21, to: 8 }, NOON));
});

test('while sending is off a text is only a test: written, marked, nobody receives it', async () => {
  const { ann, staff } = await place();
  let calls = 0;
  useSender(async () => { calls++; return 'x'; });
  const m = await sendOne({ tenant_id: ann.tenant_id, body: 'Hello Ann' }, staff);
  assert.deepEqual([m.phone, m.name, m.status, m.kind, m.tenant_id], ['+14095550101', 'Ann Lee', 'queued', 'manual', ann.tenant_id]);
  assert.equal(await sendWaiting({ hour: NOON }), 1);
  const [row] = await all();
  assert.deepEqual([row.status, row.test], ['sent', true]);
  assert.equal(calls, 0, 'Telnyx was never called');
  await assert.rejects(saveSmsSettings({ live: true }), /Telnyx key is not on the server/);
});

test('switched on, it goes through Telnyx; what Telnyx says after marks it delivered or failed', async () => {
  const { ann, staff } = await place();
  process.env.TELNYX_API_KEY = 'test-key';
  try {
    await assert.rejects(saveSmsSettings({ live: true }), /company number/);
    await saveSmsSettings({ live: true, from: '+1 409 555 9999' });
    const sent = [];
    useSender(async (m) => { sent.push(m); return `tx-${sent.length}`; });
    await sendOne({ tenant_id: ann.tenant_id, body: 'Hi' }, staff);
    await sendOne({ phone: '409-555-0199', body: 'Hi stranger' }, staff);
    await sendWaiting({ hour: NOON });
    assert.deepEqual(sent.map((m) => [m.from, m.to, m.body]), [['+14095559999', '+14095550101', 'Hi'], ['+14095559999', '+14095550199', 'Hi stranger']]);
    await takeEvent({ data: { event_type: 'message.finalized', payload: { id: 'tx-1', to: [{ status: 'delivered' }] } } });
    await takeEvent({ data: { event_type: 'message.finalized', payload: { id: 'tx-2', to: [{ status: 'delivery_failed' }], errors: [{ detail: 'Unreachable' }] } } });
    const [a, b] = await all();
    assert.deepEqual([a.status, a.test, !!a.delivered_at], ['delivered', false, true]);
    assert.deepEqual([b.status, b.error], ['failed', 'Unreachable']);
    // A failure from Telnyx itself is kept on the text.
    useSender(async () => { throw new Error('Invalid number'); });
    await sendOne({ phone: '409-555-0198', body: 'Hi' }, staff);
    await sendWaiting({ hour: NOON });
    assert.deepEqual([(await all())[2].status, (await all())[2].error], ['failed', 'Invalid number']);
  } finally {
    delete process.env.TELNYX_API_KEY;
  }
});

test('a reply lands in the inbox under the tenant; STOP opts them out, START back in', async () => {
  const { ann, staff } = await place();
  await sendOne({ tenant_id: ann.tenant_id, body: 'Your repair is done' }, staff);
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-1', from: { phone_number: '+14095550101' }, text: 'Thank you!' } } });
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-1', from: { phone_number: '+14095550101' }, text: 'Thank you!' } } });
  let [t] = await threads();
  assert.deepEqual([t.phone, t.name, t.unread, t.body], ['+14095550101', 'Ann Lee', 1, 'Thank you!'], 'the same event twice is kept once');
  const th = await thread('409-555-0101');
  assert.deepEqual(th.messages.map((m) => [m.direction, m.body]), [['out', 'Your repair is done'], ['in', 'Thank you!']]);
  [t] = await threads();
  assert.equal(t.unread, 0, 'reading the thread marks it read');
  assert.equal((await tenantTexts(ann.tenant_id)).messages.length, 2, 'both are on her profile');
  // The reply box sends no name: the line keeps it, also over a text kept without one.
  const back = await sendOne({ phone: '+14095550101', body: 'You are welcome', reply: true }, staff);
  assert.deepEqual([back.name, back.tenant_id], ['Ann Lee', ann.tenant_id]);
  await db.prepare('UPDATE sms_messages SET name = NULL WHERE id = ?').run(back.id);
  [t] = await threads();
  assert.deepEqual([t.name, t.body], ['Ann Lee', 'You are welcome']);
  const p = await db.prepare("INSERT INTO lease_prospects (full_name, phone, status) VALUES ('Pat Moss', '409-555-0177', 'new') RETURNING id").get();
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-9', from: { phone_number: '+14095550177' }, text: 'Hi' } } });
  assert.equal((await sendOne({ phone: '+14095550177', body: 'Hello', reply: true, prospect_id: p.id }, staff)).name, 'Pat Moss');

  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-2', from: { phone_number: '+14095550101' }, text: ' Stop ' } } });
  await assert.rejects(sendOne({ tenant_id: ann.tenant_id, body: 'More' }, staff), /opted out/);
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-4', from: { phone_number: '+14095550101' }, text: 'help' } } });
  assert.equal((await all()).filter((m) => m.event === 'help').length, 0, 'nobody who said STOP is texted, not even that');
  await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in-3', from: { phone_number: '+14095550101' }, text: 'START' } } });
  assert.ok(await sendOne({ tenant_id: ann.tenant_id, body: 'Welcome back' }, staff));
  // Staff can put a number on the list too; what was waiting for it does not go.
  await addOptout({ phone: '409 555 0101', note: 'Asked by phone' }, staff);
  assert.equal((await all()).at(-1).status, 'cancelled');
  await removeOptout('+14095550101');
});

test("Telnyx's signature is checked: a forged event is refused", () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  const body = Buffer.from('{"data":{}}');
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = sign(null, Buffer.concat([Buffer.from(`${ts}|`), body]), privateKey).toString('base64');
  assert.equal(signedByTelnyx(body, { 'telnyx-signature-ed25519': sig, 'telnyx-timestamp': ts }, key), true);
  assert.equal(signedByTelnyx(Buffer.from('{"data":{"x":1}}'), { 'telnyx-signature-ed25519': sig, 'telnyx-timestamp': ts }, key), false, 'changed body');
  assert.equal(signedByTelnyx(body, { 'telnyx-signature-ed25519': sig, 'telnyx-timestamp': String(Number(ts) - 3600) }, key), false, 'too old');
  assert.equal(signedByTelnyx(body, { 'telnyx-signature-ed25519': sig, 'telnyx-timestamp': ts }, ''), false, 'no key set: nothing is believed');
});

test('a text for later waits for its time and can be cancelled; automatic and bulk ones wait out the quiet hours', async () => {
  const { ann, bob, staff } = await place();
  const later = await sendOne({ tenant_id: ann.tenant_id, body: 'Later', send_at: Date.now() + 3600_000 }, staff);
  assert.equal(later.status, 'scheduled');
  assert.equal(await sendWaiting({ hour: NOON }), 0);
  await cancelMessage(later.id);
  await assert.rejects(cancelMessage(later.id), /already gone/);
  await queueSms({ phone: bob.tenant_phone || '409-555-0102', name: 'Bob Ray' }, 'Auto', { kind: 'auto', event: 'x', event_key: 'k1' });
  assert.equal(await queueSms({ phone: '409-555-0102' }, 'Auto', { kind: 'auto', event: 'x', event_key: 'k1' }), null, 'an automatic text goes once only');
  assert.equal(await sendWaiting({ hour: 23 }), 0, 'night: it waits');
  await queueSms({ phone: '409-555-0102' }, 'On the way', { kind: 'auto', event: 'wo_on_way', event_key: 'k2' });
  assert.equal(await sendWaiting({ hour: 23 }), 1, 'but maintenance about to knock is told now');
  assert.match((await all()).at(-1).body, /^On the way/);
  assert.equal(await sendWaiting({ hour: 9 }), 1);
  const auto = (await all()).find((m) => m.event_key === 'k1');
  assert.match(auto.body, /\nReply STOP to opt out\.$/, 'automatic texts say how to stop');
});

test('bulk: a building, a floor, those who owe, chosen tenants; no number and opted out are left out with why', async () => {
  const { ann, bob, cal, b1, staff } = await place();
  const names = (list) => list.map((p) => [p.name, p.skip]);
  assert.deepEqual(names(await audienceOf({ type: 'all' }, '2027-03-01')), [['Ann Lee', null], ['Bob Ray', null], ['Cal Moe', 'No phone number']]);
  assert.deepEqual(names(await audienceOf({ type: 'buildings', ids: [b1.id] }, '2027-03-01')), [['Ann Lee', null], ['Bob Ray', null]]);
  assert.deepEqual(names(await audienceOf({ type: 'floors', building_id: b1.id, floors: ['2'] }, '2027-03-01')), [['Bob Ray', null]]);
  assert.deepEqual(names(await audienceOf({ type: 'tenants', ids: [cal.tenant_id, bob.tenant_id] }, '2027-03-01')), [['Bob Ray', null], ['Cal Moe', 'No phone number']]);
  // Pay Ann's January and February: only Bob and Cal owe on 1 March.
  for (const r of (await bookingPayments(ann.id, '2027-03-01')).filter((x) => x.due_date < '2027-03-01')) await recordPayment(r.id, { amount: r.amount, method: 'cash', received_on: '2027-01-01' }, staff, '2027-03-01');
  const owing = await audienceOf({ type: 'owing' }, '2027-03-01');
  assert.deepEqual(names(owing), [['Bob Ray', null], ['Cal Moe', 'No phone number']]);
  assert.match(owing[0].balance, /2,000\.00/);
  await addOptout({ phone: '409-555-0102' }, staff);
  assert.deepEqual(names(await audienceOf({ type: 'buildings', ids: [b1.id] }, '2027-03-01')), [['Ann Lee', null], ['Bob Ray', 'Opted out']]);
  await removeOptout('409-555-0102');

  const r = await sendBulk({ audience: { type: 'buildings', ids: [b1.id] }, body: 'Hi {first}, water is off in {building} tomorrow 9–11am.' }, staff);
  assert.equal(r.count, 2);
  const sent = await all();
  assert.deepEqual(sent.map((m) => [m.kind, m.batch_id, m.body.split('\n')[0]]), [
    ['bulk', r.batch_id, 'Hi Ann, water is off in The Gates tomorrow 9–11am.'], ['bulk', r.batch_id, 'Hi Bob, water is off in The Gates tomorrow 9–11am.']]);
  await assert.rejects(sendBulk({ audience: { type: 'tenants', ids: [cal.tenant_id] }, body: 'Hello there' }, staff), /Nobody in that group/);
});

test('rent reminders 5, 1 and 0 days before, once each, the tenant part only, and none once it is paid', async () => {
  const { ann, bob, staff } = await place();
  assert.equal(await runSmsAuto('2027-01-27'), 0, 'switched off: nothing');
  await on('rent_reminder');
  assert.equal(await runSmsAuto('2027-01-27'), 2, 'Feb 1st is 5 days away for Ann and Bob');
  assert.equal(await runSmsAuto('2027-01-27'), 0, 'not twice');
  assert.equal(await runSmsAuto('2027-01-28'), 0, '4 days: not a day to text');
  const feb = (await bookingPayments(ann.id, '2027-01-31')).find((x) => x.due_date === '2027-02-01');
  await recordPayment(feb.id, { amount: feb.amount, method: 'cash', received_on: '2027-01-30' }, staff, '2027-01-31');
  assert.equal(await runSmsAuto('2027-01-31'), 1, 'Ann has paid: only Bob is told it is due tomorrow');
  const last = (await all()).at(-1);
  assert.equal(last.name, 'Bob Ray');
  assert.match(last.body, /^JNR Properties: Hi Bob, a reminder that your rent of USD 1,000\.00 for unit 201 is due tomorrow\./);
  assert.equal(last.event, 'rent_reminder');
});

test('renewal 90/60/30 days before the end, move-in the day before, move-out inspection', async () => {
  await place();
  await on('renewal', 'move_in', 'move_out');
  assert.equal(await runSmsAuto('2026-12-31'), 2, 'the day before, the two with a number move in (Cal has none)');
  assert.equal(await runSmsAuto('2027-10-02'), 2, '90 days before the end');
  assert.equal(await runSmsAuto('2027-12-24'), 2, 'a week before move-out');
  const bodies = (await all()).map((m) => m.body.split('\n')[0]);
  assert.ok(bodies.some((b) => /move-in to unit 101, The Gates is on 01\/01\/2027/.test(b)));
  assert.ok(bodies.some((b) => /ends on 12\/31\/2027/.test(b)));
  assert.ok(bodies.some((b) => /move-out inspection for unit 201, The Gates is on 12\/31\/2027/.test(b)));
});

test('work orders: received, scheduled, moved, done; a vacant unit has nobody to tell', async () => {
  const { ann, u1 } = await place();
  await on('wo_received', 'wo_scheduled', 'wo_rescheduled', 'wo_completed');
  const wo = { id: 7, ref: 'WO-2027-0007', tenant_id: ann.tenant_id, booking_id: ann.id, unit_no: '101', category: 'AC', status: 'open', scheduled_on: null };
  await onWorkOrder(null, wo);
  await onWorkOrder(wo, { ...wo, scheduled_on: '2027-02-03' });
  await onWorkOrder({ ...wo, scheduled_on: '2027-02-03' }, { ...wo, scheduled_on: '2027-02-05' });
  await onWorkOrder({ ...wo, scheduled_on: '2027-02-05' }, { ...wo, scheduled_on: '2027-02-05', status: 'done' });
  await onWorkOrder(null, { ...wo, id: 8, tenant_id: null });
  assert.deepEqual((await all()).map((m) => m.event), ['wo_received', 'wo_scheduled', 'wo_rescheduled', 'wo_completed']);
  assert.match((await all())[2].body, /moved to 02\/05\/2027/);
  assert.equal(u1.unit_no, '101');
});

test('viewings: booked, then reminded 24 and 2 hours before, cancelled', async () => {
  const { b1 } = await place();
  await on('viewing_changed', 'viewing_reminder', 'viewing_cancelled');
  const at = Date.now() + 30 * 3600_000;
  const { id } = await db.prepare("INSERT INTO lease_prospects (full_name, phone, building_id, viewing_at, texts_ok) VALUES ('Dee Fox', '409-555-0177', ?, ?, true) RETURNING id").run(b1.id, at);
  const p = { id, full_name: 'Dee Fox', phone: '409-555-0177', building: 'The Gates', viewing_at: at };
  await onViewing(null, p);
  assert.match((await all())[0].body, new RegExp(`tour of The Gates is booked for ${whenText(at)}`));
  assert.equal(await runSmsAuto(undefined, at - 30 * 3600_000), 0, '30 hours before: not yet');
  assert.equal(await runSmsAuto(undefined, at - 23 * 3600_000), 1, 'inside 24 hours');
  assert.equal(await runSmsAuto(undefined, at - 22 * 3600_000), 0);
  assert.equal(await runSmsAuto(undefined, at - 90 * 60_000), 1, 'inside 2 hours');
  await onViewing(p, { ...p, viewing_at: null });
  assert.deepEqual((await all()).map((m) => m.event), ['viewing_changed', 'viewing_reminder', 'viewing_reminder', 'viewing_cancelled']);
  assert.equal((await whoIs('+14095550177')).name, 'Dee Fox');
});

test('payment received: the amount and a private receipt link', async () => {
  const { ann, staff } = await place();
  process.env.APP_URL = 'https://jnrpro.co';
  await on('payment_received');
  const jan = (await bookingPayments(ann.id, '2027-01-02')).find((x) => x.due_date === '2027-01-01');
  const p = await recordPayment(jan.id, { amount: 1000, method: 'cash', received_on: '2027-01-02' }, staff, '2027-01-02');
  await onPayment(p);
  const [m] = await all();
  assert.match(m.body, /payment of USD 1,000\.00 on 01\/02\/2027 for unit 101\. Your receipt: https:\/\/jnrpro\.co\/api\/r\/[\w-]{22}/);
});

test('templates, settings and who may do what', async () => {
  const { staff } = await place();
  await addTemplate({ name: 'Water off', body: 'Hi {first}, water is off tomorrow.' }, staff);
  assert.deepEqual((await listTemplates()).map((t) => t.name), ['Water off']);
  const s = await saveSmsSettings({ events: { rent_reminder: { on: true, days: '7, 3, 0', body: '{company}: rent {amount} due {due_date}' } }, quiet: { from: 20, to: 9 } });
  assert.deepEqual([s.events.rent_reminder.on, s.events.rent_reminder.days, s.quiet], [true, [7, 3, 0], { from: 20, to: 9 }]);
  assert.equal((await getSmsSettings()).events.renewal.on, false, 'every other one starts off');
  await assert.rejects(saveSmsSettings({ events: { renewal: { body: 'x' } } }), /at least 10/);
  assert.deepEqual(needed('POST', '/leasing/sms/bulk'), ['smsbulk'], 'bulk needs its own tick');
  assert.deepEqual(needed('GET', '/leasing/sms/threads'), ['sms']);
  assert.ok(needed('POST', '/leasing/sms/send').includes('leasing'), 'a lease can send its tenant a text');
  assert.equal(actionFor('POST', '/leasing/sms/bulk/preview'), null);
  assert.equal(actionFor('POST', '/leasing/sms/messages/3/cancel'), 'edit');
  assert.equal(actionFor('POST', '/leasing/bookings/3/signing/text'), 'add');
});

test('the approval to text, as Telnyx says: waiting, approved with or without the number, refused and why', async () => {
  await place();
  const key = process.env.TELNYX_API_KEY;
  try {
    delete process.env.TELNYX_API_KEY;
    assert.equal((await approval()).state, 'none');
    process.env.TELNYX_API_KEY = 'test';
    const asked = [];
    let campaigns = [];
    let number = null;
    setAsk(async (path) => {
      asked.push(path);
      if (path.startsWith('/10dlc/brand')) return { records: [{ brandId: 'b 1', companyName: 'Gates Holdings LLC', displayName: 'The Gates' }] };
      return path.startsWith('/10dlc/campaign') ? { records: campaigns } : number;
    });
    assert.deepEqual([(await approval()).state, (await approval()).words], ['none', 'No campaign has been sent for approval']);
    campaigns = [{ campaignId: 'x', tcrCampaignId: 'C1', usecase: 'MIXED', campaignStatus: 'TCR_ACCEPTED' }];
    const waiting = await approval();
    assert.deepEqual([waiting.state, waiting.words, waiting.number], ['waiting', 'Waiting for Telnyx to review it', null]);
    assert.ok(asked.some((p) => p.endsWith('brandId=b%201')) && !asked.some((p) => p.includes('phone_number')));
    assert.ok(!JSON.stringify(waiting).includes('Holdings'), 'nothing of the business is passed on');
    campaigns = [{ campaignId: 'x', campaignStatus: 'TELNYX_FAILED', failureReasons: 'Website unclear, tax ID 12-3456789' }];
    assert.deepEqual([(await approval()).state, (await approval()).why], ['refused', 'Website unclear, tax ID …']);
    campaigns = [...campaigns, { campaignId: 'y', campaignStatus: 'MNO_PROVISIONED', assignedPhoneNumbersCount: 1 }]; // sent again, and approved
    await saveSmsSettings({ from: '+14095551234' });
    assert.deepEqual([(await approval()).state, (await approval()).number], ['approved', null]);
    number = { phoneNumber: '+14095551234', assignmentStatus: 'ASSIGNED' };
    assert.equal((await approval()).number, 'ASSIGNED');
    campaigns = [{ campaignId: 'z', campaignStatus: 'SOMETHING_NEW' }];
    assert.equal((await approval()).state, 'waiting');
  } finally { if (key === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = key; }
});
