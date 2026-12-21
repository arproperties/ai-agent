// Several properties, each with what is its own (server/placeStore.js, sites.js, placeTexts.js): its fees and rules,
// its lease amounts, its texts and its pages, and nothing of one shows on another.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create, update } from '../server/properties.js';
import { addSite, addSiteBuildings, addUnits, getSite, listSites } from '../server/sites.js';
import { allPlaces, placeNamed, removePlace, updatePlace } from '../server/placeStore.js';
import { getDefaults, saveDefaults } from '../server/leaseTerms.js';
import { getSettings, publicForm, saveSettings, submit } from '../server/applications.js';
import { audienceOf, companyName, queueSms, saveSmsSettings, savePlaceTexts, sendBulk, sendWaiting, setAsk, takeEvent, threads, useSender } from '../server/sms.js';
import { cardOfBuilding, places, privacyFor, termsFor } from '../server/places.js';
import { placeScope, withLimit } from '../server/buildingAccess.js';
import { createBooking, leasingRoutes } from '../server/leasing.js';
import { contractRow } from '../server/leaseContract.js';
import { saveInterest } from '../server/interest.js';
import { unitList } from '../server/unitList.js';

test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

const OAK = { name: 'Oak Court', phone: '7135550142', email: 'office@oak.example', address: '77 Oak Rd', city: 'Houston', state: 'tx', zip: '77002', company: 'Oak Holdings LLC',
  flood_zone: false, flooded_recently: false, open: true, buildings: [{ name: 'Oak Court - A', units: '101-104, 201', type: '2BR' }, { name: 'Oak Court - B', units: '1-3' }] };

async function place() {
  await reset();
  useSender(null);
  const master = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master);
  const c = await create('company', { name: 'Houston Commercial Investments LLC', phone: '7135550100' });
  const gates = await create('building', { name: 'The Gates Sour Lake - 1', signs_as: 'The Gates at Sour Lake' }, c.id);
  const g1 = await create('unit', { unit_no: '101' }, gates.id);
  await saveDefaults({ owner_name: 'Houston Commercial Investments LLC', admin_fee: 100, late_initial: 75, office_phone: '409-287-0000' });
  await saveSettings({ open: true, application_fee: 0, application_deposit: 0, returned_fee: 35, criteria: 'The usual rules' });
  const oakId = await addSite(OAK, master);
  const [a, b] = await db.prepare('SELECT id FROM prop_buildings WHERE place_id = ? ORDER BY id').all(oakId);
  const unit = async (building, no) => (await db.prepare('SELECT id FROM prop_units WHERE building_id = ? AND unit_no = ?').get(building, no)).id;
  return { master, c, gates, g1, oakId, a, b, unit, me: { id: master, role: 'master' } };
}

test('unit numbers are typed the short way', () => {
  for (const [typed, n, last] of [['101-112, 201', 13, '201'], ['A1 - A4', 4, 'A4'], ['1A-1D; 5', 5, '5'], ['0101-0103', 3, '0103'], ['PH-2', 1, 'PH-2'], ['101, 101 ,102', 2, '102'], ['101 to 103', 3, '103'], ['', 0, undefined]]) {
    const list = unitList(typed);
    assert.deepEqual([list.length, list.at(-1)], [n, last], typed);
  }
});

test('a whole property is added in one go: company, buildings and units', async () => {
  const { oakId, a, b, me } = await place();
  const site = await getSite(oakId, me);
  assert.deepEqual([site.name, site.city, site.address, site.phone, site.company, site.units, site.open, site.texts], ['Oak Court', 'Houston', '77 Oak Rd, Houston, TX 77002', '713-555-0142', 'Oak Holdings LLC', 8, true, 'off']);
  assert.deepEqual(await db.prepare('SELECT unit_no, floor, type FROM prop_units WHERE building_id = ? ORDER BY id LIMIT 1 OFFSET 4').all(a.id), [{ unit_no: '201', floor: '2', type: '2BR' }]);
  const kept = await db.prepare('SELECT signs_as, emirate, flood_zone FROM prop_buildings WHERE id = ?').get(b.id);
  assert.deepEqual(kept, { signs_as: 'Oak Court', emirate: 'TX', flood_zone: false });
  assert.equal(await addUnits(b.id, '2-5'), 2, 'the ones that are there stay');
  await addSiteBuildings(oakId, { buildings: [{ name: 'Oak Court - C', units: '1' }] });
  assert.deepEqual((await getSite(oakId, me)).buildings_list.map((x) => [x.name, x.units, x.address]), [['Oak Court - A', 5, '77 Oak Rd'], ['Oak Court - B', 5, '77 Oak Rd'], ['Oak Court - C', 1, '77 Oak Rd']]);
  const { sites, companies } = await listSites();
  assert.deepEqual([sites.map((s) => [s.name, s.city]), companies.length], [[['Oak Court', 'Houston'], ['The Gates at Sour Lake', 'Sour Lake']], 2]);
});

test('nothing is added when a part of it is wrong', async () => {
  await place();
  const n = async () => [(await allPlaces()).length, (await db.prepare('SELECT count(*)::int AS n FROM prop_buildings').get()).n, (await db.prepare('SELECT count(*)::int AS n FROM prop_companies').get()).n];
  const before = await n();
  const next = { ...OAK, name: 'Elm', company: 'Elm LLC' };
  for (const [body, why] of [[{ ...next, name: ' ' }, /name/], [{ ...next, city: '' }, /city/], [{ ...next, company: '' }, /company/], [{ ...next, flood_zone: undefined }, /floodplain/], [{ ...next, name: 'oak court' }, /already a property/],
    [{ ...next, buildings: [] }, /one building/], [{ ...next, buildings: [{ name: '1' }, { name: '1 ' }] }, /same name/], [{ ...next, zip: '7' }, /ZIP/], [{ ...next, buildings: [{ name: '1', units: '1-500, 1001-1500' }] }, /At most 600/]]) {
    await assert.rejects(addSite(body), why);
  }
  assert.deepEqual(await n(), before);
});

test('a property has its own application fees and rules; the rest are the usual ones', async () => {
  const { gates, oakId, a } = await place();
  assert.deepEqual([(await getSettings(a.id)).owner, (await getSettings(a.id)).criteria], ['Oak Holdings LLC', 'The usual rules'], 'never another owner’s name');
  await saveSettings({ application_fee: 50, criteria: 'Oak rules' }, oakId);
  const [oak, usual] = [await publicForm(a.id), await publicForm(gates.id)];
  assert.deepEqual([oak.owner, oak.fees, oak.criteria], ['Oak Holdings LLC', { application_fee: 50, application_deposit: 0, returned_fee: 35 }, 'Oak rules']);
  assert.deepEqual([usual.owner, usual.fees.application_fee, usual.criteria], ['Houston Commercial Investments LLC', 0, 'The usual rules']);
  await saveSettings({ application_deposit: 20, application_fee: 10, application_fee_couple: 18 });
  assert.deepEqual((await publicForm(a.id)).fees, { application_fee: 50, application_fee_couple: 18, application_deposit: 20, returned_fee: 35 }, 'a change to the usual reaches what is not its own');
  await saveSettings({ open: false }, oakId);
  assert.deepEqual([(await publicForm(a.id)).open, (await publicForm(gates.id)).open, (await places()).map((p) => p.listed)], [false, true, [true, false]]);
  await assert.rejects(submit({ key: '00000000-0000-4000-8000-000000000001', answers: {} }), (e) => e.status === 400, 'another property is still open');
  assert.equal((await getDefaults()).owner_name, 'Houston Commercial Investments LLC');
});

test('a lease is written with its own property’s owner, office and amounts', async () => {
  const { oakId, a, g1, unit, master } = await place();
  await saveDefaults({ ...(await getDefaults(a.id)), late_initial: 50 }, oakId);
  const lease = (unit_id, name) => createBooking({ unit_id, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 1000, tenant: { full_name: name, phone: '7135550177' } }, master);
  const [oak, gates] = [await contractRow((await lease(await unit(a.id, '101'), 'Ann')).id), await contractRow((await lease(g1.id, 'Bob')).id)];
  assert.deepEqual([oak.defaults.owner_name, oak.defaults.office_phone, oak.defaults.notice_address, oak.defaults.admin_fee, oak.terms.late_initial, oak.signs_as],
    ['Oak Holdings LLC', '713-555-0142', '77 Oak Rd, Houston, TX 77002', 100, 50, 'Oak Court']);
  assert.deepEqual([gates.defaults.owner_name, gates.defaults.office_phone, gates.terms.late_initial], ['Houston Commercial Investments LLC', '409-287-0000', 75]);
  await updatePlace(oakId, { phone: '7135550199', name: 'Oak Court Homes' });
  const now = await contractRow(oak.id);
  assert.deepEqual([now.defaults.office_phone, now.signs_as], ['713-555-0199', 'Oak Court Homes'], 'its new phone and name are on them too');
});

const approved = async (path) => (path.includes('phone_number_campaigns') ? (path.includes('7135550100') ? { campaignId: 'c9', assignmentStatus: 'ASSIGNED' } : null) : { campaignStatus: 'MNO_PROVISIONED' });

test('a property’s texts go from its own number, and from nobody else’s before that', async () => {
  const { oakId, a, g1, unit, master } = await place();
  const was = process.env.TELNYX_API_KEY;
  process.env.TELNYX_API_KEY = 'made-up';
  try {
    const lease = async (unit_id, full_name, phone) => createBooking({ unit_id, start_date: '2026-01-01', end_date: '2030-12-31', rent_amount: 1000, status: 'confirmed', tenant: { full_name, phone } }, master);
    const ann = await lease(await unit(a.id, '101'), 'Ann', '7135550177');
    const bob = await lease(g1.id, 'Bob', '4095550188');
    await db.prepare('UPDATE lease_tenants SET texts_ok = true').run();
    await saveSmsSettings({ from: '4092620003', live: true });
    const sent = [];
    useSender(async (m) => { sent.push([m.from, m.to]); return `id${sent.length}`; });
    const text = (b) => queueSms({ phone: b.tenant_phone, tenant_id: b.tenant_id, booking_id: b.id }, 'Hello there');
    await assert.rejects(text(ann), /Texts for Oak Court are not on yet/);
    assert.match((await audienceOf({ type: 'all' })).find((p) => p.name === 'Ann').skip, /Oak Court/);
    await text(bob);
    setAsk(approved);
    await assert.rejects(savePlaceTexts(oakId, { from: '4092620003' }), /texts from that number/);
    await savePlaceTexts(oakId, { from: '7135550111' });
    await assert.rejects(savePlaceTexts(oakId, { live: true }), /not on an approved campaign/);
    await savePlaceTexts(oakId, { from: '7135550100', live: true });
    await text(ann);
    await sendWaiting({ hour: 12 });
    assert.deepEqual(sent, [['+14092620003', '+14095550188'], ['+17135550100', '+17135550177']]);
    assert.deepEqual([await companyName(ann.id), await companyName(bob.id)], ['Oak Court', 'The Gates at Sour Lake']);
    await sendBulk({ audience: { type: 'all' }, body: '{company}: the water is off on Monday.' }, master);
    const bulk = await db.prepare("SELECT body, place_id FROM sms_messages WHERE kind = 'bulk' ORDER BY phone").all();
    assert.deepEqual(bulk.map((m) => m.body.split(':')[0]), ['The Gates at Sour Lake', 'Oak Court']);
    // Somebody nobody knows writes to Oak Court's number: its office sees it, the other one's does not.
    await takeEvent({ data: { event_type: 'message.received', payload: { id: 'in1', text: 'Any 2 bedroom?', from: { phone_number: '+17135550123' }, to: [{ phone_number: '+17135550100' }] } } });
    const sees = (ids) => withLimit({ user_id: 999, ids, whole: true }, async () => (await threads()).some((t) => t.phone === '+17135550123'));
    assert.deepEqual([await sees([a.id]), await sees([(await db.prepare('SELECT building_id FROM prop_units WHERE id = ?').get(g1.id)).building_id])], [true, false]);
    await queueSms({ phone: '+17135550123' }, 'Yes, we do');
    await sendWaiting({ hour: 12 });
    assert.deepEqual(sent.at(-1), ['+17135550100', '+17135550123'], 'and is answered from the number they wrote to');
    // HELP is answered at once by the number they wrote to, with that property's name, whoever they are and at any hour.
    const help = async (id, from, to, words = 'Help') => { await takeEvent({ data: { event_type: 'message.received', payload: { id, text: words, from: { phone_number: from }, to: [{ phone_number: to }] } } }); await sendWaiting({ hour: 3 }); };
    await db.prepare("UPDATE prop_places SET phone = '7135550166', email = 'office@example.com' WHERE id = ?").run(oakId);
    const before = sent.length;
    await help('h1', '+14095550188', '+17135550100', 'HELP.');
    await help('h1', '+14095550188', '+17135550100');
    assert.deepEqual(sent.slice(before), [['+17135550100', '+14095550188']], 'once, though they rent from the other property');
    assert.equal((await db.prepare("SELECT body FROM sms_messages WHERE event = 'help'").get()).body, 'Oak Court: For help, call 713-555-0166 or email office@example.com. Message and data rates may apply. Reply STOP to opt out.');
    await help('h2', '+17135550123', '+17135550100', 'I need help with my sink');
    assert.equal(sent.length, before + 1, 'a question is for the office');
    await savePlaceTexts(oakId, { live: false });
    await assert.rejects(text(ann), /not on yet/);
    await help('h3', '+17135550123', '+17135550100');
    assert.equal(sent.length, before + 1, 'nothing goes from a number that is off');
  } finally { if (was === undefined) delete process.env.TELNYX_API_KEY; else process.env.TELNYX_API_KEY = was; setAsk(null); useSender(null); }
});

test('its pages ask about texts with its own name, and a yes to one property is not a yes to another', async () => {
  const { oakId, a, gates } = await place();
  assert.equal((await cardOfBuilding(a.id)).texts, false);
  await savePlaceTexts(oakId, { ask: true });
  const p = (await places()).find((x) => x.id === oakId);
  assert.equal(p.texts, true);
  for (const page of [termsFor(p), privacyFor(p)]) {
    const said = page.replace(/<!--[\s\S]*?-->/g, '');
    assert.doesNotMatch(said, /Sour ?Lake|Houston Commercial|409-287|Highway 326/i);
    for (const re of [/Oak Court, operated by Oak Holdings LLC/, /77 Oak Rd, Houston, TX 77002/, /713-555-0142/, /office@oak\.example/, /STOP/]) assert.match(said, re);
  }
  assert.match(termsFor(p), /I agree to receive marketing text messages from Oak Court \(Oak Holdings LLC\) about/);
  const { id } = await saveInterest({ full_name: 'Cal', phone: '7135550166', building_id: a.id, texts: true });
  const { agreed } = await db.prepare('SELECT agreed FROM lease_prospects WHERE id = ?').get(id);
  assert.match(JSON.parse(agreed).texts.words, /from Oak Court \(Oak Holdings LLC\)/);
  const { hasAgreed } = await import('../server/textConsent.js');
  const first = (await allPlaces()).find((x) => x.id !== oakId).id;
  assert.deepEqual([await hasAgreed('713-555-0166', 'texts', oakId), await hasAgreed('713-555-0166', 'texts', first), await hasAgreed('713-555-0166')], [true, false, true]);
  assert.ok(gates);
});

test('a building joins its property by name, and a name can change but not be lost', async () => {
  const { c, oakId, gates } = await place();
  const b = await create('building', { name: 'Oak - D', signs_as: 'oak court' }, c.id);
  assert.deepEqual([b.place_id, b.signs_as], [oakId, 'Oak Court']);
  const n = await update('building', b.id, { signs_as: 'Pine Place' });
  assert.notEqual(n.place_id, oakId);
  assert.equal((await update('building', b.id, { signs_as: '' })).place_id, null);
  await removePlace(n.place_id);
  await assert.rejects(removePlace(oakId), /Remove its buildings first/);
  await assert.rejects(updatePlace(gates.place_id, { name: 'Something Else' }), /phone companies/);
  assert.equal((await placeNamed('THE GATES AT SOUR LAKE')).id, gates.place_id);
});

test('one property picked in the menu: lists show only it, and only what is theirs', async () => {
  const { oakId, a, gates, g1, unit, me } = await place();
  for (const u of [g1.id, await unit(a.id, '101'), await unit(a.id, '102')]) await createBooking({ unit_id: u, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 1000, tenant: { full_name: `T${u}`, phone: '7135550177' } }, me.id);
  const { needed } = await import('../server/modules.js');
  assert.equal(needed('GET', '/leasing/places'), '*');
  const app = express();
  let limit = null;
  app.use('/api', (req, res, next) => { req.user = me; if (limit) withLimit(limit, next); else next(); });
  app.use('/api', placeScope);
  app.use('/api/leasing', leasingRoutes);
  const s = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  const get = async (path, at) => (await fetch(`http://127.0.0.1:${s.address().port}/api${path}`, { headers: at ? { cookie: `x=1; jnr_at=${at}` } : {} })).json();
  try {
    const seen = async (at) => (await get('/leasing/bookings', at)).map((b) => b.building_id).sort((x, y) => x - y);
    assert.deepEqual(await seen(), [gates.id, a.id, a.id]);
    assert.deepEqual(await seen(oakId), [a.id, a.id]);
    assert.equal((await seen(99999)).length, 3, 'one that is gone is as if none was picked');
    assert.deepEqual((await get('/leasing/places', oakId)).map((p) => p.name), ['Oak Court', 'The Gates at Sour Lake'], 'the switch always has them all');
    limit = { user_id: 7, ids: [gates.id], whole: true };
    assert.deepEqual(await seen(oakId), [gates.id], 'not theirs: their own stay');
    assert.deepEqual((await get('/leasing/places')).map((p) => p.name), ['The Gates at Sour Lake']);
  } finally { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
});
