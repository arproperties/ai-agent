// The cleaner comes once the guest is out (server/airbnb.js askAndSend): asked at checkout, sent at noon, and never while the
// guest stays longer, whether Airbnb says so late, a second booking does, or the office knows it first.
import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createUser } from '../server/admin.js';
import { addUnit, board, cleaned, feed, needsCleaning, startCleaning, staysLonger, stillInside, turnovers } from '../server/airbnb.js';
import { addLink, addStay, parseIcs, syncAll, useGet } from '../server/stays.js';
import { msHere } from '../server/leasingRegion.js';
import { saveSubscription } from '../server/push.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const posted = []; // nothing reaches Apple or Google: what would have been sent is written down
webpush.sendNotification = async (sub, payload) => { posted.push({ to: sub.endpoint.split('/').pop(), ...JSON.parse(payload) }); return { statusCode: 201 }; };
const heard = () => posted.splice(0);

const [T, NEXT] = ['2026-12-17', '2026-12-18'];
const URL1 = 'https://www.airbnb.com/calendar/ical/1234.ics?s=made-up';
const about = (code, phone) => `DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/${code}\\nPhone Number (Last 4 Digits): ${phone}\r\n`;
const event = (uid, from, to, more = '') => `BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${from.replace(/-/g, '')}\r\nDTEND;VALUE=DATE:${to.replace(/-/g, '')}\r\nSUMMARY:Reserved\r\nUID:${uid}\r\n${more}END:VEVENT\r\n`;
const ics = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`;

async function place({ account = true } = {}) {
  await reset();
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const master = { id: boss, role: 'master' };
  const c = await create('company', { name: 'Example Homes LLC' });
  const b = await create('building', { name: 'Oak - 1' }, c.id);
  const u1 = (await create('unit', { unit_no: '101' }, b.id)).id;
  const rosa = account ? (await createUser(master, { name: 'Rosa Diaz', email: 'rosa@example.com', password: 'a good password', works: 'cleaner', building_ids: [b.id] })).id : null;
  for (const [id, n] of [[boss, 'boss'], [rosa, 'rosa']]) if (id) await saveSubscription(id, { endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p-${n}`, auth: `a-${n}` } }, 'phone');
  await addUnit({ unit_id: u1, name: 'The Blue Door' }, boss, '2026-12-01');
  heard();
  return { master, by: boss, u1, rosa };
}
const tick = (d, t) => turnovers(d, msHere(d, t));
const see = async (p, d, t) => (await board(p.master, d, msHere(d, t))).units[0];
const jobs = () => db.prepare("SELECT status, cancel_reason, assigned_to, to_char(scheduled_on, 'YYYY-MM-DD') AS day FROM lease_work_orders ORDER BY id").all();
const stale = () => db.prepare('UPDATE stay_links SET last_ok_at = 1').run(); // read a while ago
const nights = async (p, site, d, t) => parseIcs(await feed((await db.prepare('SELECT share_token FROM airbnb_units').get()).share_token, `${site}.ics`, d, msHere(d, t))).map((e) => [e.start, e.end]);

test('the cleaner is not told in the morning: the office is asked at checkout, and it goes by itself at noon', async () => {
  const p = await place();
  await addStay({ unit_id: p.u1, start: '2026-12-14', end: T, guest: 'Sam Doe', site: 'Airbnb' }, p.by);
  assert.equal(await tick(T, '00:05'), 1);
  assert.deepEqual([await jobs(), heard()], [[], []], 'nobody is sent, and nobody is woken');
  let u = await see(p, T, '09:00');
  assert.deepEqual([u.state, u.leaves_today, u.asks, u.cleaning.work_order], ['guest', true, { by: msHere(T, '12:00') }, null]);
  await tick(T, '10:55');
  assert.deepEqual(heard(), []);
  await tick(T, '11:00');
  assert.deepEqual(heard().map((x) => [x.to, x.title, x.url]), [['boss', 'Did the guest leave? · Unit 101', '/?leasing=airbnb']]);
  await tick(T, '11:55');
  assert.deepEqual([heard(), await jobs()], [[], []], 'asked once');
  u = await see(p, T, '11:55');
  assert.deepEqual([u.state, u.stay.guest, u.waits], ['leaving', 'Sam Doe', 'tonight']);
  assert.equal(await tick(T, '12:00'), 0);
  assert.deepEqual(await jobs(), [{ status: 'assigned', cancel_reason: null, assigned_to: 'Rosa Diaz', day: T }]);
  assert.equal((await see(p, T, '12:05')).state, 'dirty');
  await tick(T, '12:10');
  assert.equal((await jobs()).length, 1, 'once');
});

test('the calendar says late that they stay longer: it is read again before the cleaner is sent', async () => {
  const p = await place();
  let file = ics(event('a', '2026-12-14', T));
  let reads = 0;
  const back = useGet(async () => { reads++; if (file) return file; throw new Error('no answer'); });
  try {
    await addLink({ unit_id: p.u1, url: URL1 }, p.by, '2026-12-14');
    await tick(T, '00:05');
    await tick(T, '11:00');
    file = ics(event('a', '2026-12-14', NEXT)); // one more night, on Airbnb at 11:40
    await stale();
    reads = 0;
    await tick(T, '12:00');
    assert.deepEqual([reads, await jobs()], [1, []], 'nobody came while they are in it');
    let u = await see(p, T, '12:30');
    assert.deepEqual([u.state, u.stay.end, u.leaves_today, u.asks, u.waits], ['guest', NEXT, false, null, null]);
    // The next day it cannot be read: nobody is sent at noon on what is not known, but not never either.
    assert.equal(await tick(NEXT, '00:05'), 1);
    file = null;
    await stale();
    await tick(NEXT, '12:00');
    assert.deepEqual(await jobs(), []);
    await tick(NEXT, '14:00');
    assert.deepEqual((await jobs()).map((w) => [w.status, w.day]), [['assigned', NEXT]]);
  } finally { back(); }
});

test('“They left” sends the cleaner at once; when they stay on after all, the cleaner is told not to go', async () => {
  const p = await place();
  let file = ics(event('a', '2026-12-14', T));
  const back = useGet(async () => file);
  try {
    await addLink({ unit_id: p.u1, url: URL1 }, p.by, '2026-12-14');
    await tick(T, '00:05');
    await needsCleaning(p.u1, {}, p.by, T, msHere(T, '09:30'));
    await needsCleaning(p.u1, {}, p.by, T, msHere(T, '09:31'));
    assert.deepEqual((await jobs()).map((w) => w.status), ['assigned'], 'one, however often it is tapped');
    assert.deepEqual([(await see(p, T, '09:35')).state, (await see(p, T, '09:35')).asks], ['dirty', null]);
    assert.ok(heard().some((x) => x.to === 'rosa' && /^New job: Cleaning/.test(x.title)));
    file = ics(event('a', '2026-12-14', '2026-12-20'));
    await syncAll(T);
    await tick(T, '10:54');
    assert.deepEqual((await jobs()).map((w) => [w.status, w.cancel_reason]), [['cancelled', 'The guest stays longer.']]);
    const [told] = heard().filter((x) => x.to === 'rosa');
    assert.equal(told.title, 'Do not go · Unit 101');
    assert.match(told.body, /^The guest stays until 12\/20\/2026\./);
    // Begun, or even marked clean, before the longer stay was known: cleaned once more when they really leave.
    await tick('2026-12-20', '12:00');
    let u = await see(p, '2026-12-20', '12:10');
    await startCleaning(u.cleaning.id, p.by, msHere('2026-12-20', '12:10'));
    file = ics(event('a', '2026-12-14', '2026-12-21'));
    await syncAll('2026-12-20');
    await tick('2026-12-20', '12:20');
    assert.deepEqual([(await see(p, '2026-12-20', '12:30')).state, (await jobs()).map((w) => w.status)], ['guest', ['cancelled', 'cancelled']]);
    await tick('2026-12-21', '12:00');
    u = await see(p, '2026-12-21', '12:10');
    await cleaned(u.cleaning.id, {}, p.by, msHere('2026-12-21', '13:00'));
    file = ics(event('a', '2026-12-14', '2026-12-22'));
    await syncAll('2026-12-21');
    assert.equal(await tick('2026-12-22', '12:00'), 1);
    assert.deepEqual((await jobs()).map((w) => w.status), ['cancelled', 'cancelled', 'done', 'assigned']);
  } finally { back(); }
});

test('“Staying longer”: the office knows it before the site, which cannot undo it but can say another day', async () => {
  const p = await place();
  let file = ics(event('a', '2026-12-14', T), event('n', '2026-12-22', '2026-12-24'));
  const back = useGet(async () => file);
  const end = async (d) => (await see(p, d, '10:00')).stay?.end;
  try {
    await addLink({ unit_id: p.u1, url: URL1 }, p.by, '2026-12-14');
    await tick(T, '12:00');
    assert.equal((await jobs()).length, 1);
    heard();
    for (const [until, says] of [['', /Choose the day/], [T, /Choose a day after/], ['2026-12-23', /Another guest comes 12\/22\/2026/]]) await assert.rejects(() => staysLonger(p.u1, { until }, T), says);
    await staysLonger(p.u1, { until: '2026-12-19' }, T);
    assert.deepEqual([(await jobs()).map((w) => w.status), heard().map((x) => [x.to, x.title])], [['cancelled'], [['rosa', 'Do not go · Unit 101']]]);
    assert.deepEqual([await end(T), await tick(T, '15:00')], ['2026-12-19', 0]);
    // Its own site does not know: the nights in between are taken there too, and on the others the whole stay is.
    assert.deepEqual(await nights(p, 'airbnb', T, '15:00'), [[T, '2026-12-19']]);
    assert.deepEqual(await nights(p, 'vrbo', T, '15:00'), [['2026-12-14', '2026-12-19'], ['2026-12-22', '2026-12-24']]);
    await syncAll(T); // the site still says the 17th
    assert.equal(await end(T), '2026-12-19');
    file = ics(event('n', '2026-12-22', '2026-12-24')); // over there, so it is not in the calendar any more
    await syncAll(NEXT);
    assert.equal(await end(NEXT), '2026-12-19', 'not a cancelled booking');
    file = ics(event('a', '2026-12-14', '2026-12-20'), event('n', '2026-12-22', '2026-12-24'));
    await syncAll(NEXT);
    assert.equal(await end(NEXT), '2026-12-20', 'what the site says in the end counts');
    // They go a day before what the office gave: cleaned that day, and not again on the other.
    await staysLonger(p.u1, { until: '2026-12-22' }, '2026-12-20');
    await needsCleaning(p.u1, {}, p.by, '2026-12-21', msHere('2026-12-21', '09:00'));
    await cleaned((await see(p, '2026-12-21', '09:10')).cleaning.id, {}, p.by, msHere('2026-12-21', '10:00'));
    assert.deepEqual([(await see(p, '2026-12-21', '10:30')).state, await tick('2026-12-22', '12:00')], ['ready', 0]);
    await assert.rejects(() => staysLonger(p.u1, { until: '2026-12-30' }, '2026-12-28'), /No guest is in/);
  } finally { back(); }
});

test('the same guest books again for the next nights: one stay, cleaned at the end of it; another guest is not', async () => {
  const p = await place();
  let file = ics(event('a', '2026-12-14', T, about('HMAAAAAAA1', '0101')), event('b', T, '2026-12-19', about('HMAAAAAAA2', '0101')));
  const back = useGet(async () => file);
  try {
    await addLink({ unit_id: p.u1, url: URL1 }, p.by, '2026-12-14');
    const u = await see(p, '2026-12-16', '12:00');
    assert.deepEqual([u.state, u.stay.end, u.next], ['guest', '2026-12-19', null]);
    assert.equal(await tick(T, '12:00'), 0);
    const now = await see(p, T, '12:00');
    assert.deepEqual([now.state, now.leaves_today, now.arrives_today, now.asks, await jobs()], ['guest', false, false, null, []]);
    assert.equal(await tick('2026-12-19', '12:00'), 1);
    assert.equal((await jobs()).length, 1);
    await db.prepare('DELETE FROM lease_work_orders').run(); await db.prepare('DELETE FROM airbnb_cleanings').run(); await db.prepare('DELETE FROM stays').run();
    file = ics(event('a', '2026-12-14', T, about('HMAAAAAAA1', '0101')), event('b', T, '2026-12-19', about('HMAAAAAAA2', '0102')));
    await syncAll('2026-12-14');
    assert.equal(await tick(T, '12:00'), 1, 'two guests: cleaned in between');
    assert.deepEqual((await see(p, T, '12:05')).arrives_today, true);
  } finally { back(); }
  // With no phone, as on Vrbo, by their name.
  const q = await place();
  await addStay({ unit_id: q.u1, start: '2026-12-14', end: T, guest: 'Sam Doe', site: 'Vrbo' }, q.by);
  await tick(T, '12:00');
  assert.equal((await jobs()).length, 1);
  await addStay({ unit_id: q.u1, start: T, end: '2026-12-19', guest: 'sam doe', site: 'Vrbo' }, q.by);
  await tick(T, '12:30');
  assert.deepEqual((await jobs()).map((w) => w.status), ['cancelled'], 'booked while the cleaner was already sent');
});

test('still in it, nobody knows until when: nobody is sent until it is said that they left, and the office is asked each hour', async () => {
  const p = await place({ account: false });
  await addStay({ unit_id: p.u1, start: '2026-12-14', end: T, guest: 'Sam Doe', site: 'Airbnb' }, p.by);
  await tick(T, '12:00');
  assert.deepEqual(heard().filter((x) => /^Clean now/.test(x.title)).map((x) => x.body), ['Guest out 12/17/2026 by 11 AM. The cleaner has no account here, so call or text them.']);
  await stillInside((await see(p, T, '12:10')).cleaning.id, T, msHere(T, '12:10'));
  assert.deepEqual([(await jobs()).map((w) => w.status), heard().map((x) => x.title)], [['cancelled'], ['Do not clean yet · Unit 101']]);
  const u = await see(p, T, '12:15');
  assert.deepEqual([u.state, u.asks, u.waits], ['leaving', { by: null }, 'tonight']);
  await tick(T, '12:40'); assert.deepEqual(heard(), []);
  await tick(T, '13:10'); assert.deepEqual(heard().map((x) => x.title), ['Did the guest leave? · Unit 101']);
  await tick(T, '23:00'); assert.deepEqual([heard(), (await jobs()).length], [[], 1], 'not at night, and nobody was sent');
  await needsCleaning(p.u1, {}, p.by, NEXT, msHere(NEXT, '09:00'));
  assert.deepEqual((await jobs()).map((w) => [w.status, w.day]), [['cancelled', T], ['open', NEXT]]);
});
