// When somebody moves out, and the Airbnb units: nights stay taken until the unit is clean, old "taken" marks are found,
// the reads of our calendar are kept, and End lease shows what it does to the rent before it is saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addUnit, airbnbWarnings, board, cleaned, feed, heldOf, hold, markBack, saidClean, stayFeedRoutes, stillTaken, turnovers } from '../server/airbnb.js';
import { addLink, addStay, parseIcs, useGet } from '../server/stays.js';
import { addCharge, bookingPayments, changeEnd, createBooking, getBooking, previewEnd, recordPayment, renewBooking, schedule, updateBooking } from '../server/leasing.js';
import { addInspection, inspectionBoard, inspectionReport, movedOut, unitInspections, updateInspection } from '../server/inspections.js';
import { startTurn } from '../server/makeReady.js';
import { getSettings, openAlerts, saveSettings } from '../server/leasingAlerts.js';
import { snapshot } from '../server/leasing.js';
import { msHere, todayHere } from '../server/leasingRegion.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const at = (d, t = '12:00') => msHere(d, t);
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const NOW = todayHere();

async function place() {
  await reset();
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const c = await create('company', { name: 'Example Homes LLC' });
  const a = await create('building', { name: 'Oak' }, c.id);
  const u = async (n) => (await create('unit', { unit_no: n }, a.id)).id;
  return { by: master, master: { id: master, role: 'master' }, a, u1: await u('101'), u2: await u('102') };
}
const lease = (unit_id, name, start_date, end_date, by, more = {}) => createBooking({ unit_id, start_date, end_date, rent_amount: 1000, rent_period: 'month', payment_frequency: 'monthly', status: 'confirmed', tenant: { full_name: name }, ...more }, by);
const see = async (p, day, time) => Object.fromEntries((await board(p.master, day, at(day, time))).units.map((x) => [x.unit_no, x]));
const key = async (unit) => (await db.prepare('SELECT share_token FROM airbnb_units WHERE unit_id = ?').get(unit)).share_token;
const nights = async (unit, day, time) => parseIcs(await feed(await key(unit), 'airbnb.ics', day, at(day, time))).map((e) => [e.start, e.end]);
const ALL = (day) => [[day, plus(day, 730)]];
const money = async (id) => (await bookingPayments(id)).map((r) => [r.due_date, r.amount]);

test('a moved-out unit stays taken on the sites until it is marked clean, and that finishes its make-ready too', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', plus(NOW, -60), NOW, p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  assert.equal((await see(p, NOW))['101'].state, 'leased');
  await movedOut(b.id, { date: NOW }, p.by, NOW);
  let u = (await see(p, NOW))['101'];
  assert.deepEqual([u.state, u.waits, !!u.turn], ['making', 'all', true]);
  assert.deepEqual(await nights(p.u1, NOW), ALL(NOW), 'every night is taken');
  assert.equal(await turnovers(plus(NOW, 1)), 0, 'its make-ready cleans it: no second cleaning');
  assert.deepEqual(await nights(p.u1, plus(NOW, 1)), ALL(plus(NOW, 1)));
  assert.deepEqual(await saidClean(p.u1, { cleaner: 'Ana' }, p.by, NOW, Date.now()), { ok: true });
  u = (await see(p, NOW))['101'];
  assert.deepEqual([u.waits, u.turn, u.cleaned.cleaner], [null, null, 'Ana']);
  assert.deepEqual(await nights(p.u1, plus(NOW, 1)), [], 'open');
  assert.deepEqual(await nights(p.u1, NOW), [], 'tonight too: they are gone, though the lease ends today');
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM unit_turns WHERE unit_id = ? AND ready_at IS NULL').get(p.u1)).n), 0);
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM airbnb_cleanings WHERE unit_id = ?').get(p.u1)).n), 1, 'one cleaning on the books');
  assert.equal(await turnovers(plus(NOW, 1)), 0, 'and none is made after');
});

test('a make-ready somebody is at work on keeps the nights taken, and says so', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', plus(NOW, -60), NOW, p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  await movedOut(b.id, { date: NOW }, p.by, NOW);
  await startTurn(p.u1, {}, p.by, NOW, { push: async () => {} });
  const r = await saidClean(p.u1, {}, p.by, NOW, Date.now());
  assert.match(r.making, /^WO-/);
  assert.deepEqual(await nights(p.u1, NOW), ALL(NOW));
});

test('marked taken, and they moved out on the last day: cleared, cleaned, and open the same night', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', plus(NOW, -60), NOW, p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  await hold(p.u1, { kind: 'monthly', who: 'Lee Roe' }, plus(NOW, -5));
  assert.equal((await markBack(p.u1, p.by, NOW, Date.now(), { clean: true })).lease, NOW, 'still in it');
  await hold(p.u1, { kind: 'monthly', who: 'Lee Roe' }, plus(NOW, -5));
  await movedOut(b.id, { date: NOW }, p.by, NOW);
  assert.equal((await see(p, NOW))['101'].nobody, true, 'asked about at once');
  assert.deepEqual(await markBack(p.u1, p.by, NOW, Date.now(), { clean: false }), { ok: true, lease: null });
  assert.deepEqual(await nights(p.u1, NOW), ALL(NOW), 'until it is clean');
  await saidClean(p.u1, {}, p.by, NOW, Date.now());
  assert.deepEqual(await nights(p.u1, NOW), []);
});

test('a lease that ran out with nobody saying it is clean, and a guest who left', async () => {
  const p = await place();
  await lease(p.u1, 'Lee Roe', '2026-10-01', '2026-12-16', p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  await addUnit({ unit_id: p.u2 }, p.by, '2026-06-01');
  assert.deepEqual(await nights(p.u1, '2026-12-17'), ALL('2026-12-17'), 'before its cleaning is made too');
  assert.equal(await turnovers('2026-12-17'), 1);
  assert.deepEqual(await nights(p.u1, '2026-12-17'), ALL('2026-12-17'));
  await cleaned((await see(p, '2026-12-17'))['101'].open_cleaning, { cleaner: 'Ana' }, p.by, at('2026-12-17', '15:00'));
  assert.deepEqual(await nights(p.u1, '2026-12-17', '16:00'), []);
  // A guest: tonight only, on the day they leave; every night once it is a day late.
  await addStay({ unit_id: p.u2, start: '2026-12-14', end: '2026-12-17', site: 'Vrbo' }, p.by);
  await addStay({ unit_id: p.u2, start: '2026-12-22', end: '2026-12-24', site: 'Vrbo' }, p.by);
  await turnovers('2026-12-17');
  assert.deepEqual(await nights(p.u2, '2026-12-17', '09:00'), [['2026-12-22', '2026-12-24']], 'not before checkout');
  assert.deepEqual(await nights(p.u2, '2026-12-17', '12:00'), [['2026-12-17', '2026-12-18'], ['2026-12-22', '2026-12-24']]);
  assert.deepEqual(await nights(p.u2, '2026-12-18'), ALL('2026-12-18'));
  // The next guest came in without anybody saying it was clean: it was, and the calendar goes on.
  assert.deepEqual(await nights(p.u2, '2026-12-23'), [['2026-12-22', '2026-12-24']]);
});

test('a mark left behind: asked about, cleared as clean, or said to be still taken', async () => {
  const p = await place();
  await lease(p.u1, 'Lee Roe', '2026-10-01', '2026-12-19', p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  await addUnit({ unit_id: p.u2 }, p.by, '2026-06-01');
  await hold(p.u1, { kind: 'weekly', who: 'Lee Roe' }, '2026-12-18');
  await hold(p.u2, { kind: 'weekly', who: 'Pat Poe' }, '2026-12-18');
  assert.equal((await see(p, '2026-12-19'))['101'].nobody, false, 'on a lease');
  let b = await see(p, '2026-12-20');
  assert.deepEqual([b['101'].nobody, b['102'].nobody], [true, false], 'the lease ended after the mark; nothing says the other one left');
  assert.deepEqual((await airbnbWarnings('2026-12-20', at('2026-12-20'))).filter((w) => w.kind === 'taken').map((w) => [w.unit_no, w.since]), [['101', '2026-12-18']]);
  assert.equal((await heldOf(p.u1)).who, 'Lee Roe');
  // Cleaned with the mark still on: it is asked about, and a word with it clears it.
  await saidClean(p.u2, { cleaner: 'Ana' }, p.by, '2026-12-20', at('2026-12-20'));
  assert.equal((await see(p, '2026-12-20', '13:00'))['102'].nobody, true, 'cleaned after the mark was put on');
  await stillTaken(p.u2, '2026-12-21');
  assert.equal((await see(p, '2026-12-22'))['102'].nobody, false);
  assert.equal((await see(p, plus('2026-12-21', 14)))['102'].nobody, true, 'asked again in two weeks');
  assert.deepEqual(await nights(p.u2, '2026-12-22'), ALL('2026-12-22'), 'and taken until then');
  await saidClean(p.u2, { held: 'clear' }, p.by, '2026-12-22', at('2026-12-22'));
  assert.deepEqual([(await see(p, '2026-12-22'))['102'].held, await nights(p.u2, '2026-12-22')], [null, []]);
  // Nobody in it and it is clean: open now, with no cleaning made.
  assert.deepEqual(await markBack(p.u1, p.by, '2026-12-22', at('2026-12-22'), { clean: true }), { ok: true, lease: null });
  assert.deepEqual([(await see(p, '2026-12-22'))['101'].state, await nights(p.u1, '2026-12-22'), await heldOf(p.u1)], ['ready', [], null]);
});

test('when Airbnb and Vrbo last read our calendar: never, stopped, or fine; a person opening it is not a read', async () => {
  const p = await place();
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  useGet(async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
  await addLink({ unit_id: p.u1, url: 'https://www.vrbo.com/icalendar/made-up.ics' }, p.by);
  const reads = async (hours = 0) => Object.fromEntries((await board(p.master, NOW, Date.now() + hours * 3600_000)).units[0].reads.map((r) => [r.site, r.state]));
  assert.deepEqual(await reads(), { Airbnb: 'waiting', Vrbo: 'waiting' });
  assert.deepEqual(await reads(25), { Airbnb: 'never', Vrbo: 'never' });
  const app = express().use('/api/stays', stayFeedRoutes);
  const server = app.listen(0);
  const share = await key(p.u1);
  // As a server asks for it, with only the headers given.
  const get = (f, headers) => new Promise((ok, no) => http.get({ port: server.address().port, path: `/api/stays/${share}/${f}`, headers }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no));
  const seen = () => db.prepare('SELECT site, times, agent FROM stay_reads').all();
  try {
    assert.equal(await get('vrbo.ics', { 'user-agent': 'curl/8.1' }), 200);
    assert.equal(await get('airbnb.ics', { 'user-agent': 'Mozilla/5.0', 'sec-fetch-mode': 'navigate' }), 200);
    assert.deepEqual(await seen(), []);
    for (let i = 0; i < 2; i++) assert.equal(await get('airbnb.ics', { 'user-agent': 'Airbnb calendar' }), 200);
    assert.deepEqual(await seen(), [{ site: 'Airbnb', times: 2, agent: 'Airbnb calendar' }]);
  } finally { server.close(); }
  await db.prepare('DELETE FROM stay_reads').run();
  await db.prepare("INSERT INTO stay_reads (unit_id, site, first_at, last_at) VALUES (?, 'Airbnb', ?, ?)").run(p.u1, Date.now(), Date.now());
  assert.deepEqual(await reads(3), { Airbnb: 'ok', Vrbo: 'waiting' });
  assert.deepEqual(await reads(30), { Airbnb: 'stopped', Vrbo: 'never' });
  const warned = (await airbnbWarnings(NOW, Date.now() + 30 * 3600_000)).filter((w) => w.kind === 'read').map((w) => [w.site, w.since]);
  assert.deepEqual(warned, [['Airbnb', NOW], ['Vrbo', null]]);
});

test('the Alerts have the Airbnb warnings, and they can be switched off', async () => {
  const p = await place();
  await lease(p.u1, 'Lee Roe', plus(NOW, -60), plus(NOW, -3), p.by);
  await addUnit({ unit_id: p.u1 }, p.by, '2026-06-01');
  await hold(p.u1, { kind: 'monthly' }, plus(NOW, -5));
  const list = async () => (await openAlerts(await snapshot({}, NOW), await getSettings())).filter((a) => a.rule === 'airbnb');
  const [a, ...rest] = await list();
  assert.match(a.title, /Unit 101 is marked taken, but nobody is in it/);
  assert.deepEqual([a.open, a.level, rest.map((r) => r.title)], ['airbnb', 'bad', ['Unit 101 is waiting to be marked clean']]);
  await saveSettings({ airbnb: { on: false } });
  assert.deepEqual(await list(), []);
});

test('End lease shows the new amounts first, and the last month is charged in full or by the days', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', '2026-10-15', '2027-10-14', p.by, { prorate: 'first' });
  const before = await money(b.id);
  const days = await previewEnd(b.id, '2026-12-10', p.by);
  assert.deepEqual([days.last, days.part], ['days', { due: '2026-12-01', full: 1000, days: 322.58 }]);
  assert.deepEqual(days.rows.slice(0, 2).map((r) => [r.due, r.was, r.now]), [['2026-12-01', 1000, 322.58], ['2027-01-01', 1000, null]]);
  const full = await previewEnd(b.id, '2026-12-10', p.by, { last: 'full' });
  assert.ok(!full.rows.some((r) => r.due === '2026-12-01'), 'December stays as it is');
  assert.deepEqual(await money(b.id), before, 'nothing is saved by looking');
  assert.equal((await getBooking(b.id)).end_date, '2027-10-14');
  await changeEnd(b.id, '2026-12-10', p.by, { last: 'full' });
  assert.deepEqual((await money(b.id)).slice(-2), [['2026-11-01', 1000], ['2026-12-01', 1000]]);
  // Changed afterwards, with the same end date.
  await changeEnd(b.id, '2026-12-10', p.by, { last: 'days' });
  assert.deepEqual((await money(b.id)).at(-1), ['2026-12-01', 322.58]);
  await assert.rejects(changeEnd(b.id, '2026-12-10', p.by, { last: 'days' }), /already has/);
  await assert.rejects(changeEnd(b.id, '2026-12-10', p.by, { last: 'half' }), /in full, or by the days/);
  // One that is billed from its own day: full by itself, by the day when asked.
  const c = await lease(p.u2, 'Pat Poe', '2026-10-15', '2027-10-14', p.by);
  assert.equal((await previewEnd(c.id, '2026-12-24', p.by)).last, 'full');
  await changeEnd(c.id, '2026-12-24', p.by, { last: 'days' });
  assert.deepEqual((await money(c.id)).at(-1), ['2026-12-15', 322.58]);
  const same = await previewEnd(c.id, '2026-12-24', p.by);
  assert.deepEqual([same.last, same.rows], ['days', []]);
});

test('End lease takes off the unpaid rent put on by hand after the end; other charges only when ticked', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', '2026-12-01', '2026-12-31', p.by, { rent_amount: 495 });
  const add = (label, due_date, amount = 495) => addCharge(b.id, { label, due_date, amount }, p.by);
  for (const d of ['2026-12-11', '2026-12-18', '2026-12-25', '2027-01-01', '2027-01-08']) await add('Weekly rent', d);
  await add('Broken window', '2026-12-28', 80);
  const rows = (await bookingPayments(b.id));
  const early = rows.find((r) => r.due_date === '2026-12-25');
  await recordPayment(early.id, { amount: 100, method: 'cash', received_on: '2026-12-11' }, p.by);
  const look = await previewEnd(b.id, '2026-12-19', p.by);
  assert.deepEqual(look.later.map((c) => [c.name, c.due, c.left, c.rent]), [['Weekly rent', '2026-12-25', 395, true], ['Broken window', '2026-12-28', 80, false], ['Weekly rent', '2027-01-01', 495, true], ['Weekly rent', '2027-01-08', 495, true]]);
  assert.equal(look.owed_before - look.owed_after, 395 + 495 + 495);
  const now = await changeEnd(b.id, '2026-12-19', p.by);
  assert.equal(now.overpaid, 100, 'what was paid for a week after the end');
  assert.deepEqual((await money(b.id)).filter(([d]) => d > '2026-12-19'), [['2026-12-25', 100], ['2026-12-28', 80]]);
  // Rent left behind by an end saved before this: the same date again takes it off.
  await add('Week 9', '2027-02-05');
  await changeEnd(b.id, '2026-12-19', p.by);
  assert.ok(!(await money(b.id)).some(([d]) => d === '2027-02-05'));
  const window = (await previewEnd(b.id, '2026-12-19', p.by)).later.find((c) => c.name === 'Broken window');
  await changeEnd(b.id, '2026-12-18', p.by, { drop: [window.id] });
  assert.ok(!(await money(b.id)).some(([, a]) => a === 80));
});

test('rent by the week: due every seven days, renewed for as many days, and a month of it is 52 weeks over 12', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', '2026-12-04', '2026-12-31', p.by, { rent_amount: 495, payment_frequency: 'weekly', prorate: 'first', fees: [{ label: 'Water', amount: 40, repeats: true }] });
  assert.deepEqual([b.payment_frequency, b.rent_period, b.prorate], ['weekly', 'week', null]);
  assert.deepEqual((await bookingPayments(b.id)).map((r) => [r.kind, r.due_date, r.amount]).sort((x, y) => x[1].localeCompare(y[1]) || y[0].localeCompare(x[0])),
    [['rent', '2026-12-04', 495], ['fee', '2026-12-04', 40], ['rent', '2026-12-11', 495], ['rent', '2026-12-18', 495], ['rent', '2026-12-25', 495]]);
  await changeEnd(b.id, '2026-12-19', p.by);
  assert.deepEqual((await money(b.id)).filter(([, a]) => a !== 40), [['2026-12-04', 495], ['2026-12-11', 495], ['2026-12-18', 495]]);
  await changeEnd(b.id, '2026-12-19', p.by, { last: 'days' });
  assert.deepEqual((await money(b.id)).at(-1), ['2026-12-18', 141.43]);
  const next = await renewBooking(b.id, p.by);
  assert.deepEqual([next.start_date, next.end_date, next.payment_frequency, next.last_part], ['2026-12-20', '2027-01-04', 'weekly', null]);
  assert.equal(schedule({ ...b, rent_period: 'week', end_date: '2026-12-10', fees: [] }).length, 1);
  // Changed on the form to weekly and back.
  const d = await createBooking({ unit_id: p.u2, start_date: '2027-01-05', end_date: '2027-03-31', rent_amount: 1000, rent_period: 'month', payment_frequency: 'monthly', prorate: 'first', tenant: { full_name: 'Pat Poe' } }, p.by);
  const w = await updateBooking(d.id, { payment_frequency: 'weekly', rent_amount: 300 }, p.by);
  assert.deepEqual([w.rent_period, w.prorate], ['week', null]);
  assert.equal((await updateBooking(d.id, { payment_frequency: 'monthly' }, p.by)).rent_period, 'month');
});

test('moved out and nobody inspected: the lease is closed with nothing rated, and it can still be inspected later', async () => {
  const p = await place();
  const b = await lease(p.u1, 'Lee Roe', plus(NOW, -90), plus(NOW, -2), p.by);
  await assert.rejects(movedOut(b.id, { date: plus(NOW, 1) }, p.by, NOW), /future/);
  const i = await movedOut(b.id, { note: 'Keys in the box' }, p.by, NOW);
  assert.deepEqual([i.date, i.complete, i.not_inspected, i.notes, i.items.every((x) => !x.condition), i.taken], [plus(NOW, -2), true, true, 'Keys in the box', true, null]);
  assert.equal((await getBooking(b.id)).moved_out, true);
  assert.equal((await unitInspections(p.u1, null, NOW)).turn?.inspection_id, i.id, 'it can be made ready');
  assert.equal((await inspectionBoard({}, NOW)).move_out.length, 0);
  await assert.rejects(inspectionReport(i.id), /no report/);
  // Inspected after all, in two goes: closed all along.
  const half = await updateInspection(i.id, { items: [{ area: 'Kitchen', condition: 'good' }, { area: 'Bath' }] }, NOW, p.by);
  assert.deepEqual([half.complete, half.not_inspected], [true, true]);
  const done = await updateInspection(i.id, { items: [{ area: 'Kitchen', condition: 'good' }, { area: 'Bath', condition: 'fair' }] }, NOW, p.by);
  assert.deepEqual([done.complete, done.not_inspected], [true, false]);
  // One filled in only to close the lease is changed to this.
  const c = await lease(p.u2, 'Pat Poe', plus(NOW, -90), NOW, p.by);
  const made = await addInspection(p.u2, { kind: 'move_out', booking_id: c.id, items: [{ area: 'Kitchen', condition: 'fair', note: 'as said' }] }, p.by, NOW);
  assert.equal(made.complete, true);
  const now = await movedOut(c.id, {}, p.by, NOW);
  assert.deepEqual([now.id, now.not_inspected, now.items[0].condition, now.items[0].note], [made.id, true, null, 'as said']);
});
