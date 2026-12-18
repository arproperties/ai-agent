// The office's Gmail (server/officeMail.js): who may connect it, which address an email leaves from, and the booking
// emails of Airbnb and Vrbo that go on the calendar.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules } from './helpers/db.js';
import { create } from '../server/properties.js';
import { listMailboxes, officeMailRoutes, readBooking, readMailboxes, removeMailbox, saveMailbox, useOfficeMail } from '../server/officeMail.js';
import { mailFrom, mailReady, sendPlain } from '../server/mailer.js';
import { addLink, setStayUnit, staysBetween, useGet } from '../server/stays.js';
import { addUnit } from '../server/airbnb.js';
import { between } from '../server/calendar.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { withLimit, buildingContext, buildingGate } from '../server/buildingAccess.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const NOW = new Date('2026-12-17T18:00:00Z');
const PASS = 'abcd efgh ijkl mnop';
const airbnb = { from: 'automated@airbnb.com', subject: 'Reservation confirmed - Sam Doe arrives Jan 5', date: '2026-12-16T15:00:00Z', text: 'New booking confirmed! Sam arrives Jan 5.\n\nCheck-in      Checkout\n\nTue, Jan 5   Fri, Jan 8\n\n3:00 PM   11:00 AM\n\nGUESTS\n2 adults\n\nCONFIRMATION CODE\nHMABCDEFGH\n' };
const vrbo = { from: 'sender@messages.vrbo.com', subject: 'Instant Booking from Lee Roe: Dec 28, 2026 - Jan 2, 2027 - Vrbo #1234567', date: '2026-12-16T15:00:00Z', text: 'Reservation ID: HA-1B2C3D\nCongratulations.' };

async function place() {
  await reset();
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const c = await create('company', { name: 'Example Homes LLC' });
  const [a, b] = [await create('building', { name: 'Oak - 1' }, c.id), await create('building', { name: 'Elm - 1' }, c.id)];
  const pid = [];
  for (const [x, name] of [[a, 'Oak Court'], [b, 'Elm Court']]) {
    const p = await db.prepare('INSERT INTO prop_places (name) VALUES (?) ON CONFLICT (lower(name)) DO UPDATE SET name = EXCLUDED.name RETURNING id').get(name);
    await db.prepare('UPDATE prop_buildings SET place_id = ? WHERE id = ?').run(p.id, x.id);
    pid.push(p.id);
  }
  return { master: { id: master, role: 'master' }, a, b, oak: pid[0], elm: pid[1], u1: (await create('unit', { unit_no: '101' }, a.id)).id, u2: (await create('unit', { unit_no: '201' }, b.id)).id };
}

test('a booking email is read: who, when, the code; anything else is left alone', () => {
  assert.deepEqual(readBooking(airbnb), { site: 'Airbnb', gone: false, code: 'HMABCDEFGH', guest: 'Sam Doe', start: '2027-01-05', end: '2027-01-08' });
  assert.deepEqual(readBooking(vrbo), { site: 'Vrbo', gone: false, code: 'HA-1B2C3D', guest: 'Lee Roe', start: '2026-12-28', end: '2027-01-02' });
  assert.deepEqual(readBooking({ ...airbnb, subject: 'Canceled: Reservation HMABCDEFGH for Jan 5 – 8' }), { site: 'Airbnb', gone: true, code: 'HMABCDEFGH' });
  assert.equal(readBooking({ ...airbnb, subject: 'Your payout is on its way' }), null);
  assert.equal(readBooking({ ...airbnb, from: 'x@airbnb.com.bad.example' }), null, 'only from the site itself');
  assert.equal(readBooking({ ...airbnb, from: 'friend@gmail.com' }), null);
  assert.deepEqual([readBooking({ ...airbnb, text: 'nothing here' }).start, readBooking({ ...airbnb, text: 'nothing here' }).end], [null, null], 'no guess when the days are not there');
});

test('a Gmail is tried before it is kept, and its password is never shown', async () => {
  const p = await place();
  const back = useOfficeMail({ check: async (m) => { if (m.email === 'no@example.com') throw new Error('Email: wrong email or password'); } });
  try {
    assert.equal(await mailReady(), false);
    await assert.rejects(() => saveMailbox({ email: 'no@example.com', app_password: PASS }, p.master.id), /app password, not the normal/);
    await assert.rejects(() => saveMailbox({ email: 'office@example.com' }, p.master.id), /16 letters/);
    await assert.rejects(() => saveMailbox({ email: 'nothing', app_password: PASS }, p.master.id), /Gmail address/);
    const list = await saveMailbox({ email: ' Office@Example.com ', app_password: PASS }, p.master.id);
    assert.deepEqual([list.length, list[0].email, list[0].sends, list[0].reads, 'password_enc' in list[0]], [1, 'office@example.com', true, true, false]);
    const { password_enc } = await db.prepare('SELECT password_enc FROM office_mailboxes').get();
    assert.ok(!password_enc.includes('abcd'));
    assert.equal((await saveMailbox({ reads: false }, p.master.id))[0].reads, false, 'switched without the password again');
    assert.equal((await db.prepare('SELECT password_enc FROM office_mailboxes').get()).password_enc, password_enc);
    await assert.rejects(() => saveMailbox({ email: 'other@example.com' }, p.master.id), /app password/, 'another address needs its own');
  } finally { back(); }
});

test('an email leaves from its property’s own Gmail, else from the office’s', async () => {
  const p = await place();
  const out = [];
  const back = useOfficeMail({ check: async () => true, send: async (m, to) => out.push([m.email, m.name, to]) });
  try {
    await assert.rejects(() => sendPlain('t@example.com', 's', 'x'), /No email is connected/);
    await saveMailbox({ email: 'office@example.com', app_password: PASS }, p.master.id);
    await saveMailbox({ email: 'elm@example.com', app_password: PASS, place_id: p.elm }, p.master.id);
    for (const b of [p.a.id, p.b.id, null]) await sendPlain('t@example.com', 's', 'x', b);
    assert.deepEqual(out, [['office@example.com', null, 't@example.com'], ['elm@example.com', 'Elm Court', 't@example.com'], ['office@example.com', null, 't@example.com']]);
    assert.deepEqual([await mailFrom(p.b.id), await mailFrom(), await mailReady()], ['elm@example.com', 'office@example.com', true]);
    const [office] = await listMailboxes();
    await saveMailbox({ sends: false }, p.master.id);
    assert.equal(await mailFrom(p.a.id), null, 'Elm’s Gmail is never used for Oak');
    await assert.rejects(() => sendPlain('t@example.com', 's', 'x', p.a.id), /No email is connected/);
    await removeMailbox(office.id);
    assert.equal((await listMailboxes()).length, 1);
  } finally { back(); }
});

test('booking emails go on the calendar once, name the stay from the link, and come off when cancelled', async () => {
  const p = await place();
  let emails = [airbnb, vrbo, { ...airbnb, subject: 'Payout sent' }];
  const back = useOfficeMail({ check: async () => true, bookings: async () => emails });
  const net = useGet(async () => 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270105\r\nDTEND;VALUE=DATE:20270108\r\nSUMMARY:Reserved\r\nUID:a@airbnb.com\r\nDESCRIPTION:https://www.airbnb.com/hosting/reservations/details/HMABCDEFGH\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const all = () => staysBetween('2026-12-01', '2027-02-28');
  try {
    await saveMailbox({ email: 'office@example.com', app_password: PASS }, p.master.id);
    assert.equal((await readMailboxes(NOW))[0].found, 2);
    await readMailboxes(NOW);
    assert.deepEqual((await all()).map((s) => [s.site, s.guest, s.start, s.end, s.unit_id]), [['Vrbo', 'Lee Roe', '2026-12-28', '2027-01-02', null], ['Airbnb', 'Sam Doe', '2027-01-05', '2027-01-08', null]], 'read twice, there once');
    // the listing's calendar link knows the unit: the same stay, not a second one
    await addLink({ unit_id: p.u1, url: 'https://www.airbnb.com/calendar/ical/1.ics?s=x' }, p.master.id, '2026-12-17');
    assert.deepEqual((await all()).filter((s) => s.site === 'Airbnb').map((s) => [s.guest, s.unit_no]), [['Sam Doe', '101']]);
    const v = (await all()).find((s) => s.site === 'Vrbo');
    const seen = (await between('2026-12-28', '2026-12-28', p.master)).items;
    assert.deepEqual([seen[0].no_unit, seen[0].title.includes('Lee Roe')], [true, true]);
    await setStayUnit(v.id, p.u2);
    assert.equal((await all()).find((s) => s.site === 'Vrbo').unit_no, '201');
    emails = [vrbo, { ...vrbo, subject: 'Reservation cancelled: HA-1B2C3D' }];
    await readMailboxes(NOW);
    assert.deepEqual((await all()).map((s) => s.site), ['Airbnb']);
    emails = [vrbo];
    await readMailboxes(NOW);
    assert.equal((await all()).length, 1, 'a cancelled one does not come back');
  } finally { back(); net(); }
});

test('one Airbnb account for several properties: the listing’s name says whose a booking is, and one nobody can tell is the admin’s', async () => {
  const p = await place();
  let emails = [{ ...airbnb, text: airbnb.text.replace('Sam arrives Jan 5.', 'Sam arrives Jan 5.\n\nTHE GREEN  DOOR 1201\nEntire home') }];
  const back = useOfficeMail({ check: async () => true, bookings: async () => emails });
  const seen = (ids, whole) => withLimit({ ids, whole }, () => staysBetween('2026-12-20', '2027-01-31'));
  try {
    await addUnit({ unit_id: p.u1, name: 'The Blue Door 1101' }, p.master.id, '2026-12-01');
    await addUnit({ unit_id: p.u2, name: 'The Green Door 1201' }, p.master.id, '2026-12-01');
    await saveMailbox({ email: 'elm@example.com', app_password: PASS, place_id: p.oak }, p.master.id);
    await readMailboxes(NOW);
    assert.deepEqual((await seen([p.b.id], false)).map((s) => [s.unit_no, s.listing, s.guest]), [['201', 'The Green Door 1201', 'Sam Doe']]);
    assert.equal((await seen([p.a.id], true)).length, 0);
    emails = [vrbo];
    await readMailboxes(NOW);
    assert.deepEqual([(await seen([p.b.id], true)).length, (await seen([p.a.id], true)).length, (await staysBetween('2026-12-20', '2027-01-31')).length], [1, 0, 2], 'with no listing in it, only the admin sees it');
  } finally { back(); }
});

test('only the master reaches the office’s Gmail', async () => {
  const p = await place();
  let caller = { id: await makeUser('Sam'), role: 'user' };
  await giveModules(caller.id, 'calendar', 'bonuses', 'texts');
  const app = express();
  app.use(express.json());
  app.use('/api', (req, res, next) => { req.user = caller; next(); });
  for (const step of [buildingContext, moduleGate, actionGate, buildingGate]) app.use('/api', step);
  app.use('/api/leasing', officeMailRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const status = async (method, path = '') => (await fetch(`http://127.0.0.1:${server.address().port}/api/leasing/office-mail${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' })).status;
  for (const [m, path] of [['GET', ''], ['PUT', ''], ['POST', '/read'], ['DELETE', '/1']]) assert.equal(await status(m, path), 403, m);
  caller = p.master;
  assert.equal(await status('GET'), 200);
  await new Promise((ok) => server.close(ok));
});
