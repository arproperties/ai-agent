import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking } from '../server/leasing.js';
import { saveSmsSettings, useSender } from '../server/sms.js';
import { inviteTenant, portalRoutes, portalStaffRoutes, portalTenants, setAccess, waiting } from '../server/portal.js';
import { listSignups, makeReset, sayNo, sayYes, signUp } from '../server/portalSignup.js';
import { makeCode } from '../server/portalPhone.js';
import { addSite } from '../server/sites.js';
import { withLimit } from '../server/buildingAccess.js';
import { SKIP_TABLES } from '../server/activityCapture.js';
import { actionFor } from '../server/actions.js';
import { needed } from '../server/modules.js';

// A tenant makes an account with an email and a password (server/portalSignup.js). Everybody here is made up.

test.after(() => closeDb());
let sent = [];
test.beforeEach(() => { sent = []; process.env.TELNYX_API_KEY = 'made-up'; useSender(async (m) => { sent.push(m); return `id${sent.length}`; }); });
test.afterEach(() => { delete process.env.TELNYX_API_KEY; useSender(null); });
const codeIn = (m) => /(\d{6}) is your code/.exec(m.body)[1];
const arrived = async (n) => { for (let i = 0; i < 150 && sent.length < n; i++) await new Promise((ok) => setTimeout(ok, 20)); return sent[n - 1]; };
const quiet = () => new Promise((ok) => setTimeout(ok, 250));
const WORD = 'garden-gate-7';
let ip = 0;
const from = () => `10.0.0.${++ip}`;

async function place({ texts = true } = {}) {
  await reset();
  await saveSmsSettings(texts ? { live: true, from: '+1 409 555 9999' } : { live: false });
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC' });
  const b = await create('building', { name: 'The Gates', city: 'Sour Lake', signs_as: 'The Gates at Sour Lake' }, c.id);
  const lease = async (no, name, phone, email, extra = {}) => createBooking({ unit_id: (await create('unit', { unit_no: no }, b.id)).id, start_date: '2027-01-01', end_date: '2099-12-31', rent_amount: 900,
    status: 'confirmed', tenant: { full_name: name, phone, email }, ...extra }, staff);
  return { staff, b, lease, ann: await lease('101', 'Ann Lee', '(409) 555-0101', 'ann@example.com'), bob: await lease('102', 'Bob Ray', '409-555-0102', '') };
}
const ANN = { name: 'Ann Lee', unit: 'Apt 101', phone: '409-555-0101', email: 'Ann.New@example.com', password: WORD };

async function server() {
  const app = express();
  app.use(express.json());
  app.use('/api/portal', portalRoutes);
  app.use((req, res, next) => { req.user = { id: null, role: 'master' }; next(); });
  app.use('/api/leasing', portalStaffRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const browser = (root = '/api/portal') => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${s.address().port}${root}${path}`, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: r.status, body: await r.json().catch(() => null) };
    };
  };
  return { browser, close: () => new Promise((ok) => s.close(ok)) };
}

test('the phone on the lease proves it: a code, and they are in; later the email and password do', async () => {
  const { ann } = await place();
  const srv = await server();
  try {
    const me = srv.browser();
    const made = await me('POST', '/auth/signup', ANN);
    assert.deepEqual([made.status, made.body.ok, made.body.minutes, made.body.again], [200, true, 10, 30]);
    const { key } = made.body;
    assert.match(key, /^[\w-]{32}$/);
    assert.equal((await me('GET', '/home')).status, 401, 'not before the code');
    assert.equal((await me('POST', '/auth/login', ANN)).status, 403, 'nor with the password');
    const code = codeIn(await arrived(1));
    assert.equal(sent[0].to, '+14095550101');
    assert.equal((await me('POST', '/auth/signup/enter', { key, code: code === '111111' ? '222222' : '111111' })).status, 400);
    assert.equal((await me('POST', '/auth/signup/enter', { key: 'x'.repeat(32), code })).status, 400, 'the code is no use on another browser');
    assert.equal((await me('POST', '/auth/signup/enter', { key, code })).status, 200);
    const who = (await me('GET', '/auth/me')).body.account;
    assert.deepEqual([who.name, who.email], ['Ann Lee', 'ann.new@example.com']);
    assert.equal((await me('POST', '/auth/signup/enter', { key, code })).status, 400, 'once');
    assert.equal((await srv.browser()('POST', '/auth/login', { email: 'ANN.new@example.com', password: WORD })).status, 200);
    assert.equal((await srv.browser()('POST', '/auth/login', { email: 'ann.new@example.com', password: 'wrong-word-1' })).status, 401);
    assert.equal((await db.prepare("SELECT count(*)::int AS n FROM lease_events WHERE booking_id = ? AND kind = 'portal_joined'").get(ann.id)).n, 1);
    assert.deepEqual(await listSignups(), [], 'nothing for the office to do');
    assert.ok(SKIP_TABLES.has('portal_signups'));
  } finally { await srv.close(); }
});

test('nobody learns who lives here, and knowing a name, a unit and an email opens nothing', async () => {
  await place();
  const srv = await server();
  try {
    const me = srv.browser();
    const known = await me('POST', '/auth/signup', ANN);
    const thief = await me('POST', '/auth/signup', { ...ANN, phone: '409-555-0177', email: 'thief@example.com' });
    const nobody = await me('POST', '/auth/signup', { name: 'No Body', unit: '999', phone: '409-555-0188', email: 'nobody@example.com', password: WORD });
    const shape = (r) => [r.status, Object.keys(r.body).join(), r.body.minutes, r.body.again];
    assert.deepEqual(shape(thief), shape(known)); assert.deepEqual(shape(nobody), shape(known));
    await arrived(1); await quiet();
    assert.deepEqual(sent.map((m) => m.to), ['+14095550101'], 'only the phone on the lease is texted');
    assert.deepEqual((await listSignups()).map((s) => s.sent), [false, false, true], 'the office sees that a code went out and was not typed in');
    for (const k of [thief, nobody]) assert.equal((await me('POST', '/auth/signup/enter', { key: k.body.key, code: '123456' })).status, 400);
    // Ann's phone number, but the thief's email: the code goes to Ann, not to the thief.
    await me('POST', '/auth/signup', { ...ANN, email: 'thief2@example.com' });
    await quiet();
    assert.ok(sent.every((m) => m.to === '+14095550101'));
    assert.equal(await db.prepare('SELECT 1 FROM portal_accounts').get(), undefined);
    for (const [bad, says] of [[{ name: '' }, /full name/], [{ unit: ' ' }, /unit number/], [{ phone: '555-0101' }, /whole phone/], [{ email: 'ann@' }, /email/], [{ password: 'short' }, /8 characters/]]) {
      const r = await me('POST', '/auth/signup', { ...ANN, ...bad });
      assert.equal(r.status, 400); assert.match(r.body.error, says);
    }
  } finally { await srv.close(); }
});

test('with no text number the office says yes, and the phone they signed up on opens by itself', async () => {
  const { staff, ann, bob } = await place({ texts: false });
  const srv = await server();
  try {
    const me = srv.browser();
    const office = srv.browser('/api/leasing');
    const { key } = (await me('POST', '/auth/signup', { ...ANN, phone: '409-555-0144' })).body;
    await quiet();
    assert.deepEqual((await me('POST', '/auth/signup/state', { key })).body, { state: 'waiting' });
    assert.match((await me('POST', '/auth/login', ANN)).body.error, /has not said yes/);
    assert.equal((await me('POST', '/auth/login', { ...ANN, password: 'another-word-2' })).body.error, 'Wrong email or password.', 'said only to whoever knows the password');
    const [s] = (await office('GET', '/portal/signups')).body;
    assert.deepEqual([s.name, s.unit_no, s.phone, s.email, s.place], ['Ann Lee', 'Apt 101', '4095550144', 'ann.new@example.com', 'The Gates at Sour Lake']);
    assert.ok(!JSON.stringify(s).includes('hash')); assert.equal(s.sent, false);
    assert.deepEqual([s.people[0].name, s.people[0].same], ['Ann Lee', { phone: false, email: false, unit: true, name: true }], 'the office sees that the phone is another one');
    assert.deepEqual(await waiting(), { waiting: 0, signups: 1, all: 1 });
    assert.equal((await office('POST', `/portal/signups/${s.id}/yes`, {})).status, 400, 'who they are has to be picked');
    assert.deepEqual((await office('POST', `/portal/signups/${s.id}/yes`, { tenant_id: ann.tenant_id })).body, []);
    assert.equal((await office('POST', `/portal/signups/${s.id}/yes`, { tenant_id: bob.tenant_id })).status, 404, 'answered once');
    assert.deepEqual((await me('POST', '/auth/signup/state', { key })).body, { state: 'in' });
    assert.equal((await me('GET', '/auth/me')).body.account.name, 'Ann Lee');
    assert.deepEqual((await srv.browser()('POST', '/auth/signup/state', { key })).body, { state: 'gone' }, 'one time');
    assert.equal((await srv.browser()('POST', '/auth/login', ANN)).status, 200);
    // A no.
    const two = (await me('POST', '/auth/signup', { name: 'No Body', unit: '999', phone: '409-555-0188', email: 'nobody@example.com', password: WORD })).body;
    await quiet();
    const [n] = await listSignups();
    assert.deepEqual(n.people, []);
    assert.deepEqual(await sayNo(n.id, staff), []);
    assert.deepEqual((await me('POST', '/auth/signup/state', { key: two.key })).body, { state: 'no' });
    assert.match((await srv.browser()('POST', '/auth/login', { email: 'nobody@example.com', password: WORD })).body.error, /could not find you/);
  } finally { await srv.close(); }
});

test('an account they had gets the new email and password, and everybody else is signed out of it; access turned off stays off', async () => {
  const { staff, ann, bob } = await place();
  const srv = await server();
  try {
    const old = srv.browser();
    await makeCode('4095550101');
    await old('POST', '/auth/code/enter', { phone: '4095550101', code: codeIn(sent[0]) });
    assert.equal((await old('GET', '/home')).status, 200);
    const me = srv.browser();
    const { key } = (await me('POST', '/auth/signup', ANN)).body;
    await me('POST', '/auth/signup/enter', { key, code: codeIn(await arrived(2)) });
    assert.equal((await me('GET', '/home')).status, 200);
    assert.equal((await old('GET', '/home')).status, 401);
    assert.equal((await portalTenants()).find((r) => r.id === ann.tenant_id).login, 'ann.new@example.com');
    // Bob cannot take Ann's email.
    const b = (await signUp({ ...ANN, name: 'Bob Ray', unit: '102', phone: '409-555-0102' }, from()));
    await b.told;
    const r = await srv.browser()('POST', '/auth/signup/enter', { key: b.answer.key, code: codeIn(sent.at(-1)) });
    assert.equal(r.status, 409);
    await setAccess(ann.tenant_id, false);
    const n = sent.length;
    const again = await signUp({ ...ANN, email: 'ann.third@example.com' }, from());
    await again.told;
    assert.equal(sent.length, n, 'no code');
    const s = (await listSignups()).find((x) => x.email === 'ann.third@example.com');
    await assert.rejects(sayYes(s.id, ann.tenant_id, staff), /turned off/);
    assert.ok(bob.tenant_id);
  } finally { await srv.close(); }
});

test('a forgotten password: a code to the phone on the lease, and a new one', async () => {
  const { staff, ann } = await place();
  const srv = await server();
  try {
    const me = srv.browser();
    const { link } = await inviteTenant(ann.tenant_id, { email: 'ann@example.com' }, staff);
    await me('POST', `/auth/invite/${link.split('/').pop()}`, { password: WORD });
    const fresh = srv.browser();
    const known = await fresh('POST', '/auth/forgot', { email: 'Ann@Example.com' });
    assert.deepEqual(await fresh('POST', '/auth/forgot', { email: 'nobody@example.com' }), known, 'the same answer for a stranger');
    const code = codeIn(await arrived(1)); await quiet();
    assert.deepEqual(sent.map((m) => m.to), ['+14095550101']);
    const enter = (c, password) => fresh('POST', '/auth/forgot/enter', { email: 'ann@example.com', code: c, password });
    assert.match((await enter(code, 'short')).body.error, /8 characters/);
    assert.equal((await enter(code === '111111' ? '222222' : '111111', 'new-garden-8')).status, 400);
    assert.equal((await fresh('POST', '/auth/code/enter', { phone: '409-555-0101', code })).status, 400, 'it is for the password only');
    assert.equal((await enter(code, 'new-garden-8')).status, 200);
    assert.equal((await fresh('GET', '/home')).status, 200);
    assert.equal((await me('GET', '/home')).status, 401, 'signed out everywhere else');
    assert.equal((await srv.browser()('POST', '/auth/login', { email: 'ann@example.com', password: WORD })).status, 401);
    assert.equal((await srv.browser()('POST', '/auth/login', { email: 'ann@example.com', password: 'new-garden-8' })).status, 200);
    assert.equal((await enter(code, 'third-garden-9')).status, 400, 'once');
    // Five tries.
    await db.prepare('UPDATE portal_codes SET sent_at = sent_at - 60').run();
    await makeReset('ann@example.com');
    const two = codeIn(sent.at(-1));
    for (let i = 0; i < 5; i++) await enter(two === '111111' ? '222222' : '111111', 'new-garden-8');
    assert.equal((await enter(two, 'new-garden-8')).status, 400);
  } finally { await srv.close(); }
});

test('somebody who came in with their phone adds an email and a password', async () => {
  await place();
  const srv = await server();
  try {
    const me = srv.browser();
    await makeCode('4095550102');
    await me('POST', '/auth/code/enter', { phone: '4095550102', code: codeIn(sent[0]) });
    assert.equal((await me('POST', '/auth/email', { email: 'bob@example.com', password: 'short' })).status, 400);
    assert.equal((await me('POST', '/auth/email', { email: 'bob@example.com', password: WORD })).status, 200);
    assert.equal((await me('POST', '/auth/email', { email: 'bob2@example.com', password: WORD })).status, 409, 'then it is changed with the old one');
    assert.equal((await srv.browser()('POST', '/auth/login', { email: 'bob@example.com', password: WORD })).status, 200);
    assert.equal((await srv.browser()('POST', '/auth/email', { email: 'x@example.com', password: WORD })).status, 401);
  } finally { await srv.close(); }
});

test('a manager sees and answers only those of their own property', async () => {
  const { staff, b, ann } = await place({ texts: false });
  const oak = await addSite({ name: 'Oak Court', city: 'Houston', state: 'tx', address: '77 Oak Rd', zip: '77002', phone: '7135550142', email: 'office@oak.example', company: 'Oak Holdings LLC', open: false, flood_zone: false, flooded_recently: false, buildings: [{ name: 'Oak Court', units: '101' }] }, staff);
  const u = await db.prepare('SELECT u.id, u.building_id FROM prop_units u JOIN prop_buildings b ON b.id = u.building_id WHERE b.id <> ? ORDER BY u.id LIMIT 1').get(b.id);
  const cal = await createBooking({ unit_id: u.id, start_date: '2027-01-01', end_date: '2099-12-31', rent_amount: 900, status: 'confirmed', tenant: { full_name: 'Cal Moe', phone: '409-555-0109' } }, staff);
  for (const [who, slug] of [[{ ...ANN, email: 'ann.four@example.com' }, 'the-gates-at-sour-lake'], [{ name: 'Cal Moe', unit: '101', phone: '409-555-0109', email: 'cal@example.com', password: WORD }, 'oak-court']]) await (await signUp({ ...who, place: slug }, from())).told;
  assert.equal((await listSignups()).length, 2);
  const gates = { ids: [b.id], whole: false };
  await withLimit(gates, async () => {
    const mine = await listSignups();
    assert.deepEqual(mine.map((s) => s.name), ['Ann Lee']);
    const other = await db.prepare("SELECT id FROM portal_signups WHERE email = 'cal@example.com'").get();
    await assert.rejects(sayYes(other.id, cal.tenant_id, staff), /answered this already/);
    await assert.rejects(sayNo(other.id, staff), /answered this already/);
    await assert.rejects(sayYes(mine[0].id, cal.tenant_id, staff), /Pick which tenant/);
    await sayYes(mine[0].id, ann.tenant_id, staff);
  });
  assert.deepEqual((await listSignups()).map((s) => s.name), ['Cal Moe']);
  assert.ok(oak);
  assert.deepEqual([actionFor('POST', '/leasing/portal/signups/3/yes'), actionFor('POST', '/leasing/portal/signups/3/no')], ['add', 'edit']);
  assert.deepEqual(needed('POST', '/leasing/portal/signups/3/yes'), ['portal']);
});
