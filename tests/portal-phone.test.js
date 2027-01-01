import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking } from '../server/leasing.js';
import { addOptout, saveSmsSettings, useSender } from '../server/sms.js';
import { inviteTenant, portalRoutes, portalTenants, setAccess } from '../server/portal.js';
import { makeCode } from '../server/portalPhone.js';
import { addSite } from '../server/sites.js';
import { SKIP_TABLES } from '../server/activityCapture.js';

// A tenant gets into their app with the phone number on their lease and a code by text (server/portalPhone.js).
// Everybody here is made up.

test.after(() => closeDb());
const TODAY = '2027-03-10';
const ANN = '4095550101';
const TWO = '4095550102';
let sent = [];
test.beforeEach(() => { sent = []; process.env.TELNYX_API_KEY = 'made-up'; useSender(async (m) => { sent.push(m); return `id${sent.length}`; }); });
test.afterEach(() => { delete process.env.TELNYX_API_KEY; useSender(null); });
const codeIn = (m) => /(\d{6}) is your code/.exec(m.body)[1];
/** As if the half minute between two codes were over. */
const later = () => db.prepare('UPDATE portal_codes SET sent_at = sent_at - 60').run();

async function place() {
  await reset();
  await saveSmsSettings({ live: true, from: '+1 409 555 9999' });
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC' });
  const b = await create('building', { name: 'The Gates', city: 'Sour Lake', signs_as: 'The Gates at Sour Lake' }, c.id);
  const lease = async (no, name, phone, extra = {}) => createBooking({ unit_id: (await create('unit', { unit_no: no }, b.id)).id, start_date: '2027-01-01', end_date: '2099-12-31', rent_amount: 900,
    status: 'confirmed', tenant: { full_name: name, phone }, ...extra }, staff);
  return { staff, lease, ann: await lease('101', 'Ann Lee', '(409) 555-0101') };
}

async function server() {
  const app = express();
  app.use(express.json());
  app.use('/api/portal', portalRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const browser = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${s.address().port}/api/portal${path}`, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: r.status, body: await r.json().catch(() => null) };
    };
  };
  return { browser, close: () => new Promise((ok) => s.close(ok)) };
}
/** Waits for the text, which goes after the page has its answer. */
const arrived = async (n) => { for (let i = 0; i < 100 && sent.length < n; i++) await new Promise((ok) => setTimeout(ok, 20)); return sent[n - 1]; };

test('a tenant with no account types their number, then the code, and is in', async () => {
  const { ann } = await place();
  const srv = await server();
  try {
    const me = srv.browser();
    assert.equal((await me('GET', '/home')).status, 401);
    assert.deepEqual((await me('POST', '/auth/code', { phone: '+1 (409) 555-0101' })).body, { ok: true, again: 30, minutes: 10 });
    const text = await arrived(1);
    assert.deepEqual([text.from, text.to], ['+14095559999', `+1${ANN}`]);
    assert.match(text.body, /^The Gates at Sour Lake: \d{6} is your code/);
    assert.match(text.body, /\n@[\w.-]+ #\d{6}$/, 'the last line lets the phone fill it in');
    assert.ok(text.body.length <= 160, 'one text');
    const code = codeIn(text);
    assert.equal((await me('POST', '/auth/code/enter', { phone: ANN, code })).status, 200);
    const who = (await me('GET', '/auth/me')).body.account;
    assert.deepEqual([who.name, who.email, who.phone], ['Ann Lee', null, '409-555-0101']);
    assert.equal((await me('GET', '/home')).status, 200);
    assert.equal((await me('GET', '/profile')).body.has_password, false);
    assert.equal((await srv.browser()('POST', '/auth/code/enter', { phone: ANN, code })).status, 400, 'a code works once');
    const [row] = await portalTenants({}, TODAY);
    assert.deepEqual([row.access, row.login], ['active', null], 'the office sees the account');
    assert.equal((await db.prepare("SELECT count(*)::int AS n FROM lease_events WHERE booking_id = ? AND kind = 'portal_joined'").get(ann.id)).n, 1, 'and it is written on the lease');
    // The office reads the texts, so the code is not in them.
    const kept = await db.prepare("SELECT body, event, tenant_id FROM sms_messages WHERE event = 'code'").get();
    assert.ok(!kept.body.includes(code) && kept.body.includes('••••••'));
    assert.equal(kept.tenant_id, ann.tenant_id);
    assert.ok(!JSON.stringify(await db.prepare('SELECT * FROM portal_codes').all()).includes(code));
    assert.ok(SKIP_TABLES.has('portal_codes'), 'nor in the history of changes');
  } finally { await srv.close(); }
});

test('the page answers the same for a stranger’s number, and sends them nothing', async () => {
  const { lease } = await place();
  await lease('102', 'Gone Guy', '409-555-0190', { start_date: '2025-01-01', end_date: '2025-12-31' });
  await lease('103', 'Maybe Moe', '409-555-0191', { status: 'draft' }).catch(() => {});
  const srv = await server();
  try {
    const me = srv.browser();
    const known = await me('POST', '/auth/code', { phone: ANN });
    for (const phone of ['409-555-0177', '409-555-0190', '409-555-0191']) assert.deepEqual(await me('POST', '/auth/code', { phone }), known, phone);
    await arrived(1);
    await new Promise((ok) => setTimeout(ok, 150));
    assert.deepEqual(sent.map((m) => m.to), [`+1${ANN}`], 'only somebody with a lease that has not ended');
    const wrong = await me('POST', '/auth/code/enter', { phone: ANN, code: '00000' });
    assert.deepEqual(await me('POST', '/auth/code/enter', { phone: '409-555-0177', code: '123456' }), wrong, 'nor does a code tell them apart');
    for (const phone of ['', '555-0101', '12345678901234']) assert.equal((await me('POST', '/auth/code', { phone })).status, 400);
  } finally { await srv.close(); }
});

test('five tries, ten minutes, one code at a time, and not a code a minute', async () => {
  await place();
  const srv = await server();
  try {
    const me = srv.browser();
    const enter = (code) => me('POST', '/auth/code/enter', { phone: ANN, code });
    assert.equal(await makeCode(ANN), true);
    assert.equal(await makeCode(ANN), false, 'pressed twice: the first is on its way');
    assert.equal(sent.length, 1);
    const first = codeIn(sent[0]);
    const other = first === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) assert.equal((await enter(other)).status, 400);
    assert.equal((await enter(first)).status, 400, 'after five wrong ones the right one is no use');
    await later();
    await makeCode(ANN);
    const second = codeIn(sent[1]);
    await db.prepare('UPDATE portal_codes SET expires_at = expires_at - 601').run();
    assert.equal((await enter(second)).status, 400, 'ten minutes');
    await later();
    await makeCode(ANN);
    assert.equal((await enter(codeIn(sent[2]))).status, 200);
    // One phone is not rung all night by somebody else.
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await me('POST', '/auth/code', { phone: TWO })).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
  } finally { await srv.close(); }
});

test('two tenants on one number say who they are; a third person’s id is no use', async () => {
  const { lease, ann } = await place();
  const bob = await lease('102', 'Bob Ray', '409-555-0103');
  const amy = await lease('103', 'Amy Ray', '409.555.0103');
  const srv = await server();
  try {
    const me = srv.browser();
    await makeCode('4095550103');
    const code = codeIn(sent[0]);
    const ask = (tenant_id) => me('POST', '/auth/code/enter', { phone: '409-555-0103', code, tenant_id });
    const { choose } = (await ask()).body;
    assert.deepEqual(choose.map((p) => [p.name, p.unit, p.building]), [['Amy Ray', '103', 'The Gates'], ['Bob Ray', '102', 'The Gates']]);
    assert.ok((await ask(ann.tenant_id)).body.choose, 'only one of the two');
    assert.equal((await me('GET', '/auth/me')).body.account, null);
    assert.equal((await ask(bob.tenant_id)).body.ok, true);
    assert.equal((await me('GET', '/auth/me')).body.account.name, 'Bob Ray');
    assert.equal(amy.tenant_id === bob.tenant_id, false);
  } finally { await srv.close(); }
});

test('access turned off stays off; an invited tenant may come in this way too; STOP is respected', async () => {
  const { ann, staff } = await place();
  const srv = await server();
  try {
    const me = srv.browser();
    await inviteTenant(ann.tenant_id, { email: 'ann@example.com' }, staff);
    await makeCode(ANN);
    assert.equal((await me('POST', '/auth/code/enter', { phone: ANN, code: codeIn(sent[0]) })).status, 200);
    assert.equal((await me('GET', '/auth/me')).body.account.email, 'ann@example.com');
    await makeCode(ANN);
    const waiting = codeIn(sent[1]);
    await setAccess(ann.tenant_id, false);
    assert.equal((await me('GET', '/home')).status, 401);
    assert.equal((await me('POST', '/auth/code/enter', { phone: ANN, code: waiting })).status, 400, 'a code already sent lets nobody in');
    await later();
    assert.equal(await makeCode(ANN), false);
    await setAccess(ann.tenant_id, true);
    assert.equal((await db.prepare('SELECT status FROM portal_accounts').get()).status, 'active', 'on again, with no password to wait for');
    await addOptout({ phone: ANN });
    assert.equal(await makeCode(ANN), false);
    assert.equal(sent.length, 2);
  } finally { await srv.close(); }
});

test('with no password they delete their account by saying they are sure', async () => {
  await place();
  const srv = await server();
  try {
    const me = srv.browser();
    await makeCode(ANN);
    await me('POST', '/auth/code/enter', { phone: ANN, code: codeIn(sent[0]) });
    assert.equal((await me('POST', '/auth/password', { current: '', password: 'garden-gate-7' })).status, 400, 'there is no password to change');
    for (const body of [{}, { password: '' }, { sure: 'yes' }]) assert.equal((await me('POST', '/auth/delete', body)).status, 400);
    assert.equal((await me('POST', '/auth/delete', { sure: true })).status, 200);
    assert.equal(await db.prepare('SELECT 1 FROM portal_accounts').get(), undefined);
  } finally { await srv.close(); }
});

test('a property whose texts are not on sends no code from another property’s number', async () => {
  const { staff, ann } = await place();
  const oak = await addSite({ name: 'Oak Court', city: 'Houston', state: 'tx', address: '77 Oak Rd', zip: '77002', phone: '7135550142', email: 'office@oak.example', company: 'Oak Holdings LLC', open: false, flood_zone: false, flooded_recently: false, buildings: [{ name: 'Oak Court - A', units: '101-102' }] }, staff);
  const u = await db.prepare('SELECT u.id FROM prop_units u JOIN prop_buildings b ON b.id = u.building_id WHERE b.place_id = ? ORDER BY u.id LIMIT 1').get(oak);
  await createBooking({ unit_id: u.id, start_date: '2027-01-01', end_date: '2099-12-31', rent_amount: 900, status: 'confirmed', tenant: { full_name: 'Cal Moe', phone: '409-555-0109' } }, staff);
  assert.equal(await makeCode('4095550109'), false);
  assert.deepEqual(sent, []);
  assert.equal(await makeCode(ANN), true);
  assert.match(sent[0].body, /^The Gates at Sour Lake: /);
  assert.ok(sent[0].body.length <= 160, 'still one text with a long name');
  assert.ok(ann.id);
});
