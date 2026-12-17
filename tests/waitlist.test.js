import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveActions, giveModules } from './helpers/db.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';
import { create, update } from '../server/properties.js';
import { leasingRoutes, createBooking } from '../server/leasing.js';
import { listAlerts, runAlerts, saveSettings } from '../server/leasingAlerts.js';
import { addProspect, updateProspect, prospectRoutes } from '../server/prospects.js';
import { waitlistRoutes, listWaitlist, tellWaitlist, joinWaitlist, unitStates, useMailer } from '../server/waitlist.js';
import { saveSmsSettings, addOptout } from '../server/sms.js';

const TODAY = '2026-12-16';
let user = { id: 0, role: 'master' };
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext, moduleGate, actionGate, buildingGate);
app.use('/api/leasing', waitlistRoutes);
app.use('/api/leasing', prospectRoutes);
app.use('/api/leasing', leasingRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/leasing`;
const call = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
test.after(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await closeDb();
  await new Promise((ok) => setTimeout(ok, 300));
});

const WORDS = 'Hi {first}, unit 101 is available now. Do you still want it?';
let mails = [];
async function tower() {
  await reset();
  mails = [];
  useMailer(async (to, subject, text) => { if (to.startsWith('bad')) throw new Error('refused'); mails.push({ to, subject, text }); });
  const c = await create('company', { name: 'ACE', phone: '4095550000' });
  const b = await create('building', { name: 'Tower' }, c.id);
  const other = await create('building', { name: 'Annex' }, c.id);
  const unit = async (no, at = b.id) => (await create('unit', { unit_no: no }, at)).id;
  return { c, b, other, u1: await unit('101'), u2: await unit('102'), x1: await unit('1', other.id) };
}
const lease = (unit_id, start_date, end_date) => createBooking({ unit_id, start_date, end_date, rent_amount: 900, status: 'confirmed', tenant: { full_name: 'Tenant' } });
/** Someone who joined the list at that time. */
async function wait(name, at, extra) {
  const p = await addProspect({ full_name: name, waitlist: true, ...extra });
  await db.prepare('UPDATE lease_prospects SET waitlist_at = ? WHERE id = ?').run(at, p.id);
  return p;
}

test('joining needs a building; the place in line is the order people joined', async () => {
  const { b, u1 } = await tower();
  await assert.rejects(addProspect({ full_name: 'Sara', phone: '4095550101', waitlist: true }), /Choose the building they are waiting for/);
  await wait('Late', 2000, { phone: '4095550102', unit_id: u1 });
  const first = await wait('Early', 1000, { phone: '4095550101', unit_id: u1 });
  await wait('Any', 1500, { phone: '4095550103', building_id: b.id });
  await addProspect({ full_name: 'Not waiting', phone: '4095550104', unit_id: u1 });
  const list = await listWaitlist(TODAY);
  assert.equal(list.count, 3);
  const one = list.lines.find((l) => l.unit_id === u1);
  assert.deepEqual(one.people.map((p) => [p.place, p.full_name]), [[1, 'Early'], [2, 'Late']]);
  const any = list.lines.find((l) => !l.unit_id);
  assert.deepEqual([any.building, any.people.length, any.units.map((u) => u.unit_no)], ['Tower', 1, ['101', '102']]);
  // Joining twice keeps the place; leaving and joining again does not.
  await joinWaitlist(first.id);
  assert.equal((await listWaitlist(TODAY)).lines.find((l) => l.unit_id === u1).people[0].full_name, 'Early');
  await updateProspect(first.id, { waitlist: false });
  await joinWaitlist(first.id);
  assert.deepEqual((await listWaitlist(TODAY)).lines.find((l) => l.unit_id === u1).people.map((p) => p.full_name), ['Late', 'Early']);
});

test('a unit is let, ending soon, held until the move-out inspection, free, or blocked', async () => {
  const { b, u1, u2 } = await tower();
  const state = async (id, on = TODAY) => { const { state: s, from, until } = (await unitStates(on)).find((u) => u.id === id); return [s, from ?? until ?? null]; };
  assert.deepEqual(await state(u1), ['free', null]);
  await createBooking({ unit_id: u1, start_date: '2026-01-01', end_date: '2026-06-30', rent_amount: 900, tenant: { full_name: 'Draft' } });
  const drafted = (await unitStates(TODAY)).find((u) => u.id === u1);
  assert.deepEqual([drafted.state, drafted.draft], ['free', true], 'a lease only started does not take the unit, but is said');
  const bk = await lease(u1, '2026-01-01', '2026-12-31');
  assert.deepEqual(await state(u1), ['soon', '2027-01-01']);
  assert.deepEqual(await state(u1, '2026-06-01'), ['let', '2026-12-31']);
  assert.deepEqual(await state(u1, '2027-01-05'), ['free', null]);
  await db.prepare("INSERT INTO prop_inspections (unit_id, booking_id, kind, complete, inspected_on) VALUES (?, ?, 'move_in', true, '2026-01-01')").run(u1, bk.id);
  assert.deepEqual(await state(u1, '2027-01-05'), ['held', null], 'the tenant has not been inspected out');
  await lease(u2, '2027-02-01', '2027-12-31');
  assert.deepEqual(await state(u2), ['let', '2027-12-31'], 'let from February: not to be offered');
  const u3 = (await create('unit', { unit_no: '103' }, b.id)).id;
  await update('unit', u3, { blocked: true });
  assert.deepEqual(await state(u3), ['blocked', null]);
});

test('email: sent to who was picked, in their own name, and written down', async () => {
  const { u1, u2 } = await tower();
  const a = await wait('Ann Lee', 1, { email: 'ann@example.com', unit_id: u1 });
  const bad = await wait('Bob', 2, { email: 'bad@example.com', unit_id: u1 });
  const c = await wait('Cy', 3, { phone: '4095550103', unit_id: u1 });
  const d = await wait('Dee', 4, { email: 'dee@example.com', unit_id: u2 });
  const pick = (...p) => p.map((x) => ({ id: x.id, email: true }));
  await assert.rejects(tellWaitlist({ unit_id: u1, to: [], body: WORDS }, null, TODAY), /Choose who to tell/);
  await assert.rejects(tellWaitlist({ unit_id: u1, to: pick(a), body: ' ' }, null, TODAY), /Write the message/);
  const r = await tellWaitlist({ unit_id: u1, to: pick(a, bad, c, d), body: WORDS }, null, TODAY);
  assert.equal(r.told, 1);
  assert.deepEqual(r.people.map((p) => [p.told, p.problems]), [[true, []], [false, ['The email did not go']], [false, ['No email']], [false, ['Not on the waitlist for this unit']]]);
  assert.deepEqual([mails.length, mails[0].to, mails[0].subject], [1, 'ann@example.com', 'Unit 101 at Tower is available']);
  assert.match(mails[0].text, /^Hi Ann, unit 101 is available now\./);
  assert.match(mails[0].text, /come off the waitlist, tell the office at 409-?555-?0000/);
  const told = (await listWaitlist(TODAY)).lines.find((l) => l.unit_id === u1).people;
  assert.deepEqual(told.map((p) => [p.full_name, p.told_unit_id, p.told_how]), [['Ann Lee', u1, 'email'], ['Bob', null, null], ['Cy', null, null]]);
  // A phone call staff made is written down and needs no message; nothing is sent.
  const called = await tellWaitlist({ unit_id: u1, to: [{ id: c.id, call: true }, { id: bad.id, call: true }] }, null, TODAY);
  assert.deepEqual(called.people.map((p) => [p.told, p.how, p.problems]), [[true, ['phone'], []], [false, [], ['No phone number']]]);
  assert.equal(mails.length, 1);
  assert.equal((await listWaitlist(TODAY)).lines.find((l) => l.unit_id === u1).people[2].told_how, 'phone');
  await lease(u1, '2026-12-01', '2027-11-30');
  await assert.rejects(tellWaitlist({ unit_id: u1, to: pick(a), body: WORDS }, null, TODAY), /Unit 101 is not available/);
});

test('texts: only to people who agreed and did not stop them, and only once texting is on', async () => {
  const { u1 } = await tower();
  const yes = await wait('Yes', 1, { phone: '4095550101', unit_id: u1, offers_ok: true });
  const no = await wait('No', 2, { phone: '4095550102', unit_id: u1, texts_ok: true }); // to texts about a home of their own, not to offers
  const stop = await wait('Stop', 3, { phone: '4095550103', unit_id: u1, offers_ok: true });
  await addOptout({ phone: '4095550103' });
  const why = (await listWaitlist(TODAY)).lines[0].people.map((p) => p.no_text);
  assert.deepEqual(why, [null, 'Has not agreed to offers by text', 'Stopped texts']);
  const to = [yes, no, stop].map((p) => ({ id: p.id, text: true }));
  const off = await tellWaitlist({ unit_id: u1, to, body: WORDS }, null, TODAY);
  assert.deepEqual([off.told, off.people[0].problems], [0, ['Texts are not switched on yet']]);
  process.env.TELNYX_API_KEY = 'test-key';
  try {
    await saveSmsSettings({ live: true, from: '+1 409 555 9999' });
    const on = await tellWaitlist({ unit_id: u1, to, body: WORDS }, null, TODAY);
    assert.deepEqual(on.people.map((p) => p.told), [true, false, false]);
    const rows = await db.prepare('SELECT phone, body, kind, prospect_id FROM sms_messages').all();
    assert.deepEqual(rows.map((m) => [m.phone, m.kind, m.prospect_id]), [['+14095550101', 'bulk', yes.id]]);
    assert.match(rows[0].body, /^Hi Yes, unit 101.*\nReply STOP to opt out\.$/s);
  } finally { delete process.env.TELNYX_API_KEY; }
});

test('leased or lost, they are off the list; the lease cancelled, they are back', async () => {
  const { u1, u2 } = await tower();
  const a = await wait('Ann', 1, { phone: '4095550101', unit_id: u1 });
  const b = await wait('Bob', 2, { phone: '4095550102', unit_id: u1 });
  await updateProspect(b.id, { status: 'lost', lost_reason: 'Bought a house' });
  assert.deepEqual((await listWaitlist(TODAY)).lines[0].people.map((p) => p.full_name), ['Ann']);
  const bk = await createBooking({ unit_id: u2, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 900, tenant: { full_name: 'Ann' }, prospect_id: a.id });
  assert.equal((await listWaitlist(TODAY)).count, 0);
  await assert.rejects(joinWaitlist(a.id), /already has a lease/);
  await assert.rejects(joinWaitlist(b.id), /marked lost/);
  await db.prepare("UPDATE lease_bookings SET status = 'cancelled' WHERE id = ?").run(bk.id);
  assert.equal((await listWaitlist(TODAY)).count, 1);
});

test('an open unit somebody waits for is an alert until they are told, and buzzes once', async () => {
  const { b, u1, u2 } = await tower();
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const plain = await makeUser('Plain');
  await giveModules(plain, 'alerts');
  await db.prepare('INSERT INTO prop_building_staff (building_id, user_id) VALUES (?, ?)').run(b.id, plain);
  await lease(u1, '2026-01-01', '2026-12-31');
  await lease(u2, '2026-01-01', '2027-12-31');
  const a = await wait('Ann', 1, { email: 'ann@example.com', unit_id: u1 });
  await wait('Any', 2, { email: 'any@example.com', building_id: b.id });
  const mine = async (day) => (await listAlerts({}, day)).filter((x) => x.rule === 'waitlist');
  assert.equal((await mine(TODAY)).length, 0, 'not open yet');
  const open = await mine('2027-01-05');
  assert.deepEqual(open.map((x) => [x.title, x.open]), [['Unit 101 is open and 1 person is waiting for it', 'waitlist'], ['Tower has a unit open and 1 person is waiting for any', 'waitlist']].sort((x, y) => open.findIndex((o) => o.title === x[0]) - open.findIndex((o) => o.title === y[0])));
  await saveSettings({ ending: { on: false }, contract: { on: false }, overdue: { on: false }, summary: { on: false } });
  assert.deepEqual((await runAlerts('2027-01-05', 12)).map((n) => n.user_id), [boss], 'not to someone without Prospects');
  assert.equal((await runAlerts('2027-01-06', 12)).length, 0, 'once for each opening');
  await tellWaitlist({ unit_id: u1, to: [{ id: a.id, email: true }], body: WORDS }, boss, '2027-01-05');
  assert.equal((await mine('2027-01-05')).length, 1, 'only the one not told is left');
  await saveSettings({ waitlist: { on: false } });
  assert.equal((await mine('2027-01-05')).length, 0);
});

test('a manager with Add only, limited to one property, uses the waitlist of that property', async () => {
  const { b, other, u1, x1 } = await tower();
  const mgr = { id: await makeUser('Mgr'), role: 'user' };
  await giveModules(mgr.id, 'prospects');
  await giveActions(mgr.id, 'add');
  const theirs = await wait('Hidden', 1, { email: 'h@example.com', unit_id: x1 });
  const named = await addProspect({ full_name: 'Placed', email: 'p@example.com', unit_id: u1 });
  await setBuildingAccess(mgr.id, { limited: true, building_ids: [b.id] });
  user = mgr;
  try {
    const made = await call('POST', '/prospects', { full_name: 'Ann', email: 'ann@example.com', unit_id: u1, waitlist: true });
    assert.deepEqual([made.status, made.body.waiting], [200, true], JSON.stringify(made.body));
    assert.equal((await call('POST', `/prospects/${named.id}/waitlist`, { building_id: b.id, unit_id: null })).status, 403, 'moving them to another unit is an edit');
    assert.equal((await call('POST', `/prospects/${named.id}/waitlist`, {})).status, 200);
    assert.equal((await call('POST', `/prospects/${theirs.id}/waitlist`, {})).status, 404);
    const list = await call('GET', '/prospects/waitlist');
    assert.deepEqual(list.body.lines.flatMap((l) => l.people.map((p) => p.full_name)).sort(), ['Ann', 'Placed']);
    assert.ok(!JSON.stringify(list.body).includes('Annex'));
    assert.equal((await call('POST', '/prospects/waitlist/tell', { unit_id: x1, to: [{ id: theirs.id, email: true }], body: WORDS })).status, 404);
    assert.equal((await call('POST', '/prospects/waitlist/tell', { unit_id: u1, to: [{ id: theirs.id, email: true }], body: WORDS })).status, 404);
    const sent = await call('POST', '/prospects/waitlist/tell', { unit_id: u1, to: [{ id: made.body.id, email: true }], body: WORDS });
    assert.deepEqual([sent.status, sent.body.told, mails.map((m) => m.to)], [200, 1, ['ann@example.com']]);
    assert.equal((await call('PUT', `/prospects/${made.body.id}`, { waitlist: false })).status, 403, 'taking off is an edit');
  } finally { user = { id: 0, role: 'master' }; }
  assert.ok(other.id);
});
