// The calendar (server/calendar.js) and the stays from Airbnb, Vrbo and the like (server/stays.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addProspect } from '../server/prospects.js';
import { addNote, between, calendarRoutes, confirmTour, setDone, updateNote } from '../server/calendar.js';
import { calendarLookFor } from '../server/look.js';
import { addLink, addStay, listLinks, parseIcs, removeLink, removeStay, siteOf, staysBetween, syncAll, useGet } from '../server/stays.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const T = '2026-12-17';
const AIRBNB = 'https://www.airbnb.com/calendar/ical/1234.ics?s=made-up';
const VRBO = 'https://www.vrbo.com/icalendar/made-up.ics';
const event = (uid, from, to, summary, more = '') => `BEGIN:VEVENT\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;VALUE=DATE:${from}\r\nDTEND;VALUE=DATE:${to}\r\nSUMMARY:${summary}\r\nUID:${uid}\r\n${more}END:VEVENT\r\n`;
const ics = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`;
const HM = 'DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de\r\n tails/HMABCDEFGH\\nPhone Number (Last 4 Digits): 0199\r\n';

async function place() {
  await reset();
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const c = await create('company', { name: 'Example Homes LLC' });
  const [a, b] = [await create('building', { name: 'Oak - 1' }, c.id), await create('building', { name: 'Elm - 1' }, c.id)];
  const u1 = (await create('unit', { unit_no: '101' }, a.id)).id;
  const u2 = (await create('unit', { unit_no: '201' }, b.id)).id;
  return { master: { id: master, role: 'master' }, a, b, u1, u2 };
}
const lease = async (unit, name, start, end, by) => db.prepare(`INSERT INTO lease_bookings (unit_id, tenant_id, type, start_date, end_date, rent_amount, rent_period, payment_frequency, status, created_by)
  VALUES (?, ?, 'lease', ?, ?, 1000, 'month', 'monthly', 'confirmed', ?) RETURNING id`).run(unit, (await db.prepare('INSERT INTO lease_tenants (full_name) VALUES (?) RETURNING id').get(name)).id, start, end, by);

test('a calendar file is read: folded lines, closed nights, the code and the phone', () => {
  const [one, two] = parseIcs(ics(event('a@airbnb.com', '20261220', '20261223', 'Reserved', HM), event('b@airbnb.com', '20261225', '20261227', 'Airbnb (Not available)')), 'Airbnb');
  assert.deepEqual([one.start, one.end, one.code, one.phone4, one.blocked], ['2026-12-20', '2026-12-23', 'HMABCDEFGH', '0199', false]);
  assert.equal(two.blocked, true);
  assert.equal(parseIcs(ics(event('c', '20261220', '20261223', 'Reserved - Sam Doe')), 'Vrbo')[0].guest, 'Sam Doe');
  assert.equal(parseIcs(ics(event('d', '20261220', '20261223', 'CLOSED - Not available')), 'Booking.com')[0].blocked, false);
  assert.throws(() => parseIcs('<html>', 'Airbnb'), /calendar \(iCal\) link/);
  assert.deepEqual([siteOf(AIRBNB), siteOf(VRBO), siteOf('https://ical.booking.com/v1/x'), siteOf('https://airbnb.com.bad.example/x')], ['Airbnb', 'Vrbo', 'Booking.com', 'Other']);
});

test('a listing’s link brings its stays, follows its changes, and is never shown again', async () => {
  const p = await place();
  let file = ics(event('a', '20261220', '20261223', 'Reserved', HM), event('z', '20261201', '20261203', 'Reserved'));
  const back = useGet(async () => file);
  try {
    const list = await addLink({ unit_id: p.u1, url: AIRBNB }, p.master.id, T);
    assert.deepEqual(list.map((l) => [l.site, l.unit_no, l.coming, 'url_enc' in l]), [['Airbnb', '101', 1, false]]);
    await assert.rejects(() => addLink({ unit_id: p.u2, url: AIRBNB }, p.master.id, T), /another unit/);
    file = ics(event('a', '20261221', '20261224', 'Reserved', HM), event('n', '20270102', '20270105', 'Reserved'));
    const [r] = await syncAll(T);
    assert.equal(r.made.length, 1);
    assert.deepEqual((await staysBetween('2026-12-01', '2027-01-31')).map((s) => [s.start, s.end]), [['2026-12-01', '2026-12-03'], ['2026-12-21', '2026-12-24'], ['2027-01-02', '2027-01-05']], 'moved, added, and the one that is over stays');
    file = ics(event('n', '20270102', '20270105', 'Reserved'));
    await syncAll(T);
    assert.deepEqual((await staysBetween('2026-12-15', '2027-01-31')).map((s) => s.start), ['2027-01-02'], 'cancelled there, gone here');
    file = 'not a calendar';
    assert.match((await syncAll(T))[0].error, /calendar/);
    assert.equal((await staysBetween('2026-12-15', '2027-01-31')).length, 1, 'a bad answer takes nothing off');
    assert.match((await listLinks(T))[0].last_error, /calendar/);
    await removeLink((await listLinks(T))[0].id, T);
    assert.equal((await staysBetween('2026-12-01', '2027-01-31')).length, 1, 'only the one that is over is left');
  } finally { back(); }
});

test('a link to this server or its network is refused', async () => {
  const p = await place();
  for (const url of ['http://www.airbnb.com/x.ics', 'https://127.0.0.1/x.ics', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://10.0.0.5/x', 'https://localhost/x', 'nothing', 'https://www.airbnb.com:8443/x']) {
    await assert.rejects(() => addLink({ unit_id: p.u1, url }, p.master.id, T), (e) => e.status === 400, url);
  }
  assert.equal((await listLinks(T)).length, 0);
});

test('the same nights on two sites are one stay, and a clash is told', async () => {
  const p = await place();
  const back = useGet(async (url) => (url === AIRBNB ? ics(event('a', '20261220', '20261223', 'Reserved', HM)) : ics(event('b', '20261220', '20261223', 'Blocked'))));
  try {
    await addLink({ unit_id: p.u1, url: AIRBNB }, p.master.id, T);
    await addLink({ unit_id: p.u1, url: VRBO }, p.master.id, T);
    const one = await staysBetween('2026-12-20', '2026-12-20');
    assert.deepEqual(one.map((s) => [s.site, s.blocked, s.clash]), [['Airbnb', false, null]]);
    const { id } = await addStay({ unit_id: p.u1, site: 'Vrbo', guest: 'Lee', start: '2026-12-22', end: '2026-12-26' }, p.master.id);
    assert.match((await staysBetween('2026-12-22', '2026-12-22')).find((s) => s.guest === 'Lee').clash, /Also booked on Airbnb/);
    await removeStay(id);
    await lease(p.u1, 'Ann', '2026-12-01', '2027-11-30', p.master.id);
    assert.match((await staysBetween('2026-12-20', '2026-12-20'))[0].clash, /Ann has a lease/);
    await assert.rejects(() => removeStay(one[0].id), (e) => e.status === 409);
  } finally { back(); }
});

test('everybody keeps their own colors for the calendar', async () => {
  const p = await place();
  const kept = calendarLookFor({ colors: { Airbnb: '#00FF00', nothing: '#111111' }, bars: 'soft', extra: 1 });
  assert.deepEqual(JSON.parse(kept), { colors: { Airbnb: '#00ff00' }, bars: 'soft' });
  assert.deepEqual(JSON.parse(calendarLookFor({ bars: 'huge' })), { colors: {}, bars: 'full' });
  assert.equal(calendarLookFor(null), null);
  assert.throws(() => calendarLookFor({ colors: { Vrbo: 'url(x)' } }), /Pick a color/);
  assert.equal((await between('2026-12-01', '2026-12-31', p.master)).look, null, 'the usual ones until somebody picks');
  await db.prepare('UPDATE users SET calendar_look = ? WHERE id = ?').run(kept, p.master.id);
  assert.deepEqual((await between('2026-12-01', '2026-12-31', p.master)).look, { colors: { Airbnb: '#00ff00' }, bars: 'soft' });
});

test('nights one site closes because the other is booked are not told twice', async () => {
  const p = await place();
  // Two stays one after the other on Airbnb; Vrbo closes them as one, and closes a week of its own.
  const back = useGet(async (url) => (url === AIRBNB
    ? ics(event('a', '20261220', '20261223', 'Reserved', HM), event('b', '20261223', '20261226', 'Reserved'))
    : ics(event('c', '20261220', '20261226', 'Blocked'), event('d', '20270110', '20270117', 'Blocked'), event('e', '20270201', '20270203', 'Reserved - Kim'))));
  try {
    await addLink({ unit_id: p.u1, url: AIRBNB }, p.master.id, T);
    await addLink({ unit_id: p.u1, url: VRBO }, p.master.id, T);
    const seen = (await staysBetween('2026-12-01', '2027-02-28')).map((s) => [s.site, s.start, s.end, s.blocked]);
    assert.deepEqual(seen, [['Airbnb', '2026-12-20', '2026-12-23', false], ['Airbnb', '2026-12-23', '2026-12-26', false], ['Vrbo', '2027-01-10', '2027-01-17', true], ['Vrbo', '2027-02-01', '2027-02-03', false]]);
    assert.equal((await staysBetween('2027-01-12', '2027-01-13')).length, 1, 'closed nights on their own are still told');
  } finally { back(); }
});

test('tours, tours asked for, notes, move-ins and lease ends are on one calendar', async () => {
  const p = await place();
  await addProspect({ full_name: 'Tess Tour', phone: '4095550111', building_id: p.a.id, viewing_date: '2026-12-18', viewing_time: '14:30' }, p.master.id, T);
  const asked = await addProspect({ full_name: 'Web Visitor', phone: '4095550112', building_id: p.a.id }, p.master.id, T);
  await db.prepare("UPDATE lease_prospects SET tour_wanted = '2026-12-19', tour_time = 'Morning' WHERE id = ?").run(asked.id);
  await lease(p.u1, 'Ann', '2026-12-20', '2027-11-30', p.master.id);
  await lease(p.u2, 'Bob', '2026-01-01', '2026-12-31', p.master.id);
  const note = await addNote({ title: 'Wants a new key', date: '2026-12-21', time: '09:00', unit_id: p.u2, from_tenant: true }, p.master.id);
  assert.deepEqual([note.tenant, note.building, note.unit_no], ['Bob', 'Elm - 1', '201']);
  const { items } = await between('2026-12-01', '2026-12-31', p.master);
  assert.deepEqual(items.map((i) => [i.kind, i.date, i.time || null, i.title]), [['tour', '2026-12-18', '14:30', 'Tess Tour'], ['asked', '2026-12-19', null, 'Web Visitor'], ['movein', '2026-12-20', null, 'Ann'], ['note', '2026-12-21', '09:00', 'Wants a new key'], ['moveout', '2026-12-31', null, 'Bob']]);
  await confirmTour(asked.id, { date: '2026-12-19', time: '10:00' });
  assert.deepEqual((await between('2026-12-19', '2026-12-19', p.master)).items.map((i) => [i.kind, i.time]), [['tour', '10:00']]);
  assert.ok((await setDone(note.id, true)).done_at);
  assert.equal(note.color, null, 'the usual color until one is picked');
  assert.equal((await updateNote(note.id, { color: '#EF4444' })).color, '#ef4444');
  assert.equal((await updateNote(note.id, { note: 'Front door' })).color, '#ef4444', 'kept when something else changes');
  assert.equal((await between('2026-12-01', '2026-12-31', p.master)).items.find((i) => i.kind === 'note').color, '#ef4444');
  await assert.rejects(updateNote(note.id, { color: 'red;position:fixed' }), /Choose the color again/);
  assert.deepEqual([(await updateNote(note.id, { look: 'day' })).look, (await updateNote(note.id, { look: 'huge' })).look], ['day', null], 'the whole day, or the usual bar');
  assert.equal((await updateNote(note.id, { title: 'Key given', date: '2026-12-22' })).title, 'Key given');
  await assert.rejects(() => addNote({ title: '', date: '2026-12-21' }, p.master.id), /what it is about/);
  await assert.rejects(() => addNote({ title: 'x', date: '2026-12-21', time: '25:00' }, p.master.id), /time/);
  await assert.rejects(() => between('2026-01-01', '2028-01-01', p.master), /too many days/);
});

test('pest control, HUD inspections, courts, writs and our own inspections have their own kinds', async () => {
  const p = await place();
  await lease(p.u1, 'Ann', '2026-01-01', '2027-06-30', p.master.id);
  await lease(p.u2, 'Bob', '2025-01-01', '2026-10-31', p.master.id); // over, and the unit not given back: that is what the court is for
  const court = await addNote({ kind: 'court', date: '2026-12-21', time: '09:30', unit_id: p.u2, color: '#22c55e', look: 'day' }, p.master.id);
  assert.deepEqual([court.kind, court.title, court.tenant], ['court', '', 'Bob'], 'nothing to write, and whose it is comes by itself');
  await addNote({ kind: 'writ', title: 'Constable comes at noon', date: '2026-12-28', unit_id: p.u2 }, p.master.id);
  await addNote({ kind: 'hud', date: '2026-12-22', unit_id: p.u1 }, p.master.id);
  await addNote({ kind: 'pest', title: 'All of it', date: '2026-12-23', building_id: p.a.id }, p.master.id);
  await addNote({ kind: 'inspect', date: '2026-12-24', unit_id: p.u1 }, p.master.id);
  // A pest control job with a day, and inspections that were done, are there by themselves; the planned one becomes done.
  await db.prepare("INSERT INTO lease_work_orders (unit_id, category, detail, reported_on, status, scheduled_on) VALUES (?, 'Pest control', 'Roaches', ?::date, 'open', '2026-12-26'), (?, 'AC', 'Warm', ?::date, 'open', '2026-12-26')").run(p.u1, T, p.u1, T);
  for (const [unit, kind, on] of [[p.u1, 'full', '2026-12-24'], [p.u2, 'full', '2026-12-10'], [p.u2, 'move_in', '2026-12-11']]) await db.prepare('INSERT INTO prop_inspections (unit_id, kind, inspected_on) VALUES (?, ?, ?::date)').run(unit, kind, on);
  const { items, kinds, dates } = await between('2026-12-01', '2026-12-31', p.master);
  assert.deepEqual(items.map((i) => [i.kind, i.date.slice(8), i.title, !!i.done]), [['inspect', '10', 'General inspection', true], ['court', '21', 'Court date', false], ['hud', '22', 'HUD inspection', false], ['pest', '23', 'Pest control', false],
    ['inspect', '24', 'General inspection', true], ['pest', '26', 'Roaches', false], ['repair', '26', 'Warm', false], ['writ', '28', 'Writ date', false]]);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length, 'no two have the same key');
  assert.match(items.find((i) => i.kind === 'writ').sub, /^Constable comes at noon · Bob/);
  assert.equal(items.find((i) => i.kind === 'hud').sub.startsWith('Ann'), true);
  assert.deepEqual([items[1].color, items[1].look], [null, null], 'its color is that of its kind');
  assert.deepEqual(dates.map((k) => k.key), ['pest', 'hud', 'court', 'writ', 'inspect']);
  assert.deepEqual(kinds.map((k) => k.key), ['tour', 'asked', 'stay', 'note', 'movein', 'moveout', 'repair'], 'as they always were: a page open from before knows no others');
  // Moved to another day, made a note, and back.
  assert.equal((await updateNote(court.id, { date: '2026-12-29' })).kind, 'court');
  await assert.rejects(updateNote(court.id, { kind: 'note' }), /what it is about/);
  assert.equal((await updateNote(court.id, { kind: 'note', title: 'Settled' })).kind, null);
  await assert.rejects(addNote({ kind: 'court', date: T }, p.master.id), /Choose the property/);
  await assert.rejects(addNote({ kind: 'party', date: T }, p.master.id), /Choose what it is/);
  assert.deepEqual(JSON.parse(calendarLookFor({ colors: { court: '#112233' } })).colors, { court: '#112233' });
});

test('a property’s own account sees its own buildings, and only the kinds it holds', async () => {
  const p = await place();
  const sam = { id: await makeUser('Sam'), role: 'user' };
  await giveModules(sam.id, 'calendar');
  await giveActions(sam.id, 'add');
  await setBuildingAccess(sam.id, { limited: true, building_ids: [p.a.id], whole: false });
  await addNote({ title: 'Oak note', date: T, building_id: p.a.id }, p.master.id);
  const elm = await addNote({ title: 'Elm note', date: T, building_id: p.b.id }, p.master.id);
  await addNote({ title: 'Office note', date: T }, p.master.id);
  await addStay({ unit_id: p.u2, guest: 'Elm guest', start: T, end: '2026-12-19' }, p.master.id);
  await addProspect({ full_name: 'Tess Tour', phone: '4095550111', building_id: p.a.id, viewing_date: T, viewing_time: '14:30' }, p.master.id, T);
  const app = express();
  app.use(express.json());
  app.use('/api', (req, res, next) => { req.user = sam; next(); });
  for (const step of [buildingContext, moduleGate, actionGate, buildingGate]) app.use('/api', step);
  app.use('/api/leasing', calendarRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/leasing/calendar${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const got = (await call('GET', `?from=${T}&to=${T}`)).body;
  assert.deepEqual([got.items.map((i) => i.title), got.kinds.map((k) => k.key)], [['Oak note'], ['stay', 'note']]);
  assert.equal((await call('POST', '/notes', { title: 'Mine', date: T, building_id: p.a.id })).status, 200);
  assert.equal((await call('POST', '/notes', { title: 'Not mine', date: T, building_id: p.b.id })).status, 404);
  assert.equal((await call('POST', '/stays', { unit_id: p.u2, start: T, end: '2026-12-20' })).status, 404);
  assert.equal((await call('POST', `/notes/${elm.id}/done`, {})).status, 404);
  assert.equal((await call('DELETE', `/notes/${elm.id}`)).status, 403, 'no Delete ticked');
  await new Promise((ok) => server.close(ok));
});

test('the language somebody works in is kept with their account', async () => {
  const { createHash } = await import('node:crypto');
  const { authRoutes } = await import('../server/auth.js');
  await reset();
  const mia = await makeUser('Mia');
  await db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(createHash('sha256').update('t1').digest('hex'), mia, Math.floor(Date.now() / 1000) + 600);
  const app = express(); app.use(express.json()); app.use('/api/auth', authRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const call = (method, path, body, cookie = 'jarvis_sid=t1') => fetch(`http://127.0.0.1:${s.address().port}/api/auth${path}`, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  try {
    assert.equal((await call('PUT', '/lang', { lang: 'fa' }, '')).status, 401);
    assert.deepEqual((await call('PUT', '/lang', { lang: 'fa' })).body, { lang: 'fa' });
    assert.equal((await call('PUT', '/lang', { lang: 'zz' })).status, 400);
    assert.equal((await db.prepare('SELECT lang FROM users WHERE id = ?').get(mia)).lang, 'fa');
  } finally { await new Promise((ok) => s.close(ok)); }
});
