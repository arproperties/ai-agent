import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser, giveActions, giveModules } from './helpers/db.js';
import { moduleGate } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { buildingContext, buildingGate, setBuildingAccess } from '../server/buildingAccess.js';
import { create } from '../server/properties.js';
import { createBooking } from '../server/leasing.js';
import { addProspect, getProspect, updateProspect, prospectRoutes } from '../server/prospects.js';
import { rentPriceRoutes, priceFor, givePrice, saveRules, setUsual, noticeSent } from '../server/rentPrices.js';

let user = { id: 0, role: 'master' };
const boss = { id: null, role: 'master' };
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', buildingContext, moduleGate, actionGate, buildingGate);
app.use('/api/leasing', rentPriceRoutes);
app.use('/api/leasing', prospectRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const call = async (method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leasing${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
test.after(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await closeDb();
  await new Promise((ok) => setTimeout(ok, 300));
});

const RULES = { lease: [{ from: 1, to: 5, change: 150 }, { from: 12, to: '', change: -50 }], credit: [{ from: 300, to: 599, change: 100 }, { from: 720, to: '', change: -75 }] };
async function place() {
  await reset();
  const c = await create('company', { name: 'ACE', phone: '4095550000' });
  const b = await create('building', { name: 'Tower' }, c.id);
  const other = await create('building', { name: 'Annex' }, c.id);
  const { id } = await db.prepare("INSERT INTO prop_places (name) VALUES ('Oak Court') RETURNING id").get();
  await db.prepare('UPDATE prop_buildings SET place_id = ? WHERE id = ?').run(id, b.id);
  const unit = async (no, at = b.id) => (await create('unit', { unit_no: no }, at)).id;
  return { b, other, place: id, u1: await unit('101'), u2: await unit('102'), x1: await unit('1', other.id) };
}
const person = (extra) => addProspect({ full_name: 'Sara Doe', phone: '4095550101', ...extra });
/** Their background check, with this score. */
const check = (prospectId, score, live = true) => db.prepare(`INSERT INTO lease_applications (submit_key, full_name, phone, email, answers_enc, signature, agreed, status, prospect_id, screening_order, screening_live, screening_status, screening_checks)
  VALUES (gen_random_uuid()::text, 'Sara Doe', '4095550101', 'sara@example.com', 'x', 'Sara Doe', '{}', 'approved', ?, 'ord', ?, 'complete', ?)`).run(prospectId, live, JSON.stringify({ checks: {}, score }));

test('the rules make the price: the usual rent, the lease length and the credit score', async () => {
  const { place: at, u1 } = await place();
  await setUsual(u1, 1500);
  await saveRules(at, RULES);
  const p = await person({ unit_id: u1 });
  const ask = async (q) => (await priceFor(p.id, q, boss)).suggested;
  assert.equal(await ask({ months: 12 }), 1450);
  assert.equal(await ask({ months: 3 }), 1650);
  assert.equal(await ask({ months: 8 }), 1500); // between two lines: the usual rent
  assert.equal(await ask({ months: 12, score: 550 }), 1550);
  assert.equal(await ask({ months: 12, score: 650 }), 1450);
  assert.equal(await ask({ months: 12, score: 800 }), 1375);
  assert.equal((await priceFor(p.id, { months: 12 }, boss)).asks_score, true);
  await assert.rejects(priceFor(p.id, { months: 0 }, boss), /1 to 60 months/);
  await assert.rejects(priceFor(p.id, { score: 900 }, boss), /300 to 850/);
});

test('rules that cover the same number twice, or make no sense, are refused', async () => {
  const { place: at } = await place();
  await assert.rejects(saveRules(at, { lease: [{ from: 1, to: 12, change: 50 }, { from: 12, to: 24, change: 0 }] }), /cover the same months: 12/);
  await assert.rejects(saveRules(at, { credit: [{ from: 600, to: 500, change: 50 }] }), /second number/);
  await assert.rejects(saveRules(at, { credit: [{ from: 200, to: 500, change: 50 }] }), /300 to 850/);
  await assert.rejects(saveRules(at, { lease: [{ from: 1, to: 5, change: '' }] }), /how much to add/);
});

test("the score typed from AmRent's report counts too, and the newest of the two is used", async () => {
  const { place: at, u1 } = await place();
  await setUsual(u1, 1500);
  await saveRules(at, RULES);
  const p = await person({ unit_id: u1 });
  await check(p.id, 560);
  const amrent = (score, when) => db.prepare('UPDATE lease_applications SET amrent = ?, screening_at = 1000 WHERE prospect_id = ?').run(JSON.stringify({ checks: { credit_report: 'clear' }, score, at: when }), p.id);
  const ask = async () => (await priceFor(p.id, { months: 12 }, boss)).suggested;
  await amrent(800, 2000);
  assert.equal(await ask(), 1375);
  await amrent(800, 500);
  assert.equal(await ask(), 1550);
  await amrent(null, 2000);
  assert.equal(await ask(), 1550, 'a report with no score leaves the other one');
});

test("the background check's score counts over a typed one; a practice check does not", async () => {
  const { place: at, u1 } = await place();
  await setUsual(u1, 1500);
  await saveRules(at, RULES);
  const p = await person({ unit_id: u1 });
  await check(p.id, 560, false);
  assert.equal((await priceFor(p.id, { months: 12, score: 800 }, boss)).suggested, 1375);
  await check(p.id, 560);
  const w = await priceFor(p.id, { months: 12, score: 800 }, boss);
  assert.deepEqual([w.suggested, w.score, w.from_report], [1550, 560, true]);
});

test('another price than the rules needs its reason; every one given is kept, and the last is on their card', async () => {
  const { place: at, u1, u2 } = await place();
  await setUsual(u1, 1500);
  await saveRules(at, RULES);
  const p = await person({ unit_id: u1, move_in_date: '2027-01-15' });
  await givePrice(p.id, { months: 12 }, boss);
  await assert.rejects(givePrice(p.id, { months: 12, rent: 1300 }, boss), /Write why/);
  await givePrice(p.id, { months: 12, rent: 1300, reason: 'Worked here before' }, boss);
  const { price } = await getProspect(p.id);
  assert.deepEqual([price.rent, price.months, price.reason, price.owes_notice, price.lease_end, price.unit_id], [1300, 12, 'Worked here before', false, '2028-01-14', u1]);
  assert.deepEqual((await priceFor(p.id, {}, boss)).given.map((g) => g.rent), [1300, 1450]);
  await assert.rejects(givePrice(p.id, { unit_id: u2, rent: 900 }, boss), /another unit/);
  // With no usual rent there is nothing to compare with: the typed price stands.
  await updateProspect(p.id, { unit_id: u2 });
  assert.equal((await givePrice(p.id, { rent: 900 }, boss)).rent, 900);
});

test('a price credit made higher owes a notice, until somebody writes the day it was sent', async () => {
  const { place: at, u1 } = await place();
  await setUsual(u1, 1500);
  await saveRules(at, RULES);
  const p = await person({ unit_id: u1 });
  await check(p.id, 560);
  assert.equal((await givePrice(p.id, { months: 12 }, boss)).owes_notice, true);
  const done = await noticeSent(p.id, '2026-12-01');
  assert.deepEqual([done.owes_notice, done.notice_sent_on], [false, '2026-12-01']);
  // Not when they pay no more than without it, and yes when credit is the reason typed.
  assert.equal((await givePrice(p.id, { months: 12, rent: 1450, reason: 'Paid six months ahead' }, boss)).owes_notice, false);
  await assert.rejects(noticeSent(p.id, ''), /No notice is owed/);
  assert.equal((await givePrice(p.id, { months: 12, rent: 1700, reason: 'Low credit score' }, boss)).owes_notice, true);
});

test("the usual rents: filled from the last lease, and each person sees their own property's", async () => {
  const { b, u1, u2, x1 } = await place();
  for (const [u, rent, period] of [[u1, 900, 'month'], [x1, 12000, 'year']]) await createBooking({ unit_id: u, start_date: '2025-01-01', end_date: '2025-12-31', rent_amount: rent, rent_period: period, status: 'confirmed', tenant: { full_name: `Tenant ${u}` } });
  await setUsual(u1, 1200);
  const staff = { id: await makeUser('Ann'), role: 'user' };
  await giveModules(staff.id, 'prospects');
  await giveActions(staff.id, 'add');
  await setBuildingAccess(staff.id, { limited: true, building_ids: [b.id], whole: true });
  const p = await person({ unit_id: u1 });
  const far = await person({ full_name: 'Far Away', unit_id: x1 });
  await check(p.id, 700);
  user = staff;
  const list = await call('GET', '/prices');
  assert.deepEqual(list.body.units.map((u) => u.unit_no), ['101', '102']);
  assert.equal(list.body.rules, false);
  assert.equal((await call('GET', `/prospects/${far.id}/price`)).status, 404);
  assert.equal((await call('PUT', `/prices/units/${x1}`, { rent: 5 })).status, 403);
  assert.equal((await call('PUT', '/prices/rules/1', RULES)).status, 403);
  // Adding is enough to give a price; the score itself is for who opens applications.
  const mine = await call('GET', `/prospects/${p.id}/price`);
  assert.deepEqual([mine.body.score, mine.body.credit_change, mine.body.from_report, mine.body.suggested], [null, null, true, 1200]);
  assert.equal((await call('POST', `/prospects/${p.id}/price`, { months: 12 })).body.rent, 1200);
  user = { id: 0, role: 'master' };
  assert.equal((await call('GET', `/prospects/${p.id}/price`)).body.score, 700);
  user = boss;
  assert.deepEqual((await call('POST', '/prices/units/fill')).body, { filled: 1 });
  const all = (await call('GET', '/prices')).body.units;
  assert.deepEqual(all.map((u) => [u.unit_no, u.rent]).sort(), [['1', 1000], ['101', 1200], ['102', null]]);
  assert.ok(u2);
});
