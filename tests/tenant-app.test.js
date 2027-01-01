import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { addBookingDoc, bookingPayments, createBooking, recordPayment } from '../server/leasing.js';
import { getWorkOrder, updateWorkOrder } from '../server/workOrders.js';
import { onPayment, onWorkOrder } from '../server/smsAuto.js';
import { addAnnouncement, inviteTenant, officeMessage, officeReply, portalRoutes, portalTenant, portalTenants, reportRepair, sendRequest, setAccess, shareDocument } from '../server/portal.js';
import { makePass, manifestFor, passSession } from '../server/tenantApp.js';
import { shortName } from '../server/appName.js';
import { addWay } from '../client/src/lib/addWay.js';

test.after(() => closeDb());

// Nothing here reaches Apple or Google: what would have been sent is written down.
const posted = [];
let answer = async () => ({ statusCode: 201 });
webpush.sendNotification = async (sub, payload) => { posted.push({ to: sub.endpoint.split('/').pop(), ...JSON.parse(payload) }); return answer(sub); };
const phone = (n) => ({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });
const heard = async () => { await new Promise((r) => setTimeout(r, 250)); return posted.splice(0); }; // not waited for by what sets it off

const TODAY = '2027-03-10';
async function setUp() {
  await reset();
  posted.length = 0;
  answer = async () => ({ statusCode: 201 });
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC', phone: '409-555-0100' });
  const b1 = await create('building', { name: 'The Gates at Pine Hill', address: '1001 Gates Rd', city: 'Pine Hill', emirate: 'TX', zip: '77659' }, c.id);
  const b2 = await create('building', { name: 'Oak Court Apartments' }, c.id);
  const lease = async (b, unit_no, name, email) => createBooking({ unit_id: (await create('unit', { unit_no, floor: '1' }, b.id)).id, start_date: '2026-01-01', end_date: '2029-12-31', rent_amount: 1000, status: 'confirmed',
    tenant: { full_name: name, email, phone: '409-555-0101' } }, staff);
  const ann = await lease(b1, '101', 'Ann Lee', 'ann@example.com');
  const cal = await lease(b2, '5', 'Cal Moe', 'cal@example.com');
  return { staff, ann, cal, b1, b2 };
}
const accountOf = (tenantId) => db.prepare('SELECT a.id, a.tenant_id, a.email, a.status, t.full_name, t.phone FROM portal_accounts a JOIN lease_tenants t ON t.id = a.tenant_id WHERE a.tenant_id = ?').get(tenantId);

async function server() {
  const app = express();
  app.use(express.json());
  app.use('/api/portal', portalRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const url = `http://127.0.0.1:${s.address().port}/api/portal`;
  const browser = () => {
    let cookie = '';
    const call = async (method, path, body, bare) => {
      const r = await fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(bare ? {} : { cookie }) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: r.status, set, headers: r.headers, body: await r.json().catch(() => null) };
    };
    return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), bare: (p, m = 'GET') => call(m, p, undefined, true) };
  };
  return { browser, close: () => new Promise((ok) => s.close(ok)) };
}
/** Invited, a password chosen, and notifications turned on for one phone. */
async function signedIn(srv, tenantId, staff, name) {
  const me = srv.browser();
  await me.post(`/auth/invite/${(await inviteTenant(tenantId, {}, staff)).link.split('/').pop()}`, { password: 'a good password' });
  if (name) assert.equal((await me.post('/push/on', { subscription: phone(name), device: 'iPhone' })).status, 200);
  return me;
}

test('the name under the icon is short, whatever the property is called', () => {
  const names = { 'The Gates at Pine Hill': 'Pine Hill', 'The Palms of Irving': 'Irving', 'Amber Creek Apartments': 'Amber Creek', 'Port Arthur Town Homes': 'Port Arthur', 'Amberlyn Homes': 'Amberlyn', Riverside: 'Riverside', 'The Lofts': 'Lofts', '': '' };
  for (const [name, short] of Object.entries(names)) assert.equal(shortName(name), short);
});

test('the arrow points at the right button on each phone', () => {
  const iphone = (rest) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
  const android = (rest, more = '') => `Mozilla/5.0 (Linux; Android 10; K${more}) AppleWebKit/537.36 (KHTML, like Gecko) ${rest}`;
  const at = (...a) => { const w = addWay(...a); return [w.tap, w.at].filter(Boolean).join(' '); };
  assert.equal(at(iphone('Version/18.6 Mobile/15E148 Safari/604.1')), 'share bottom');
  assert.equal(at(iphone('Version/26.0 Mobile/15E148 Safari/604.1')), 'dots bottom-right', 'behind the three dots from iOS 26, whatever number the phone gives for itself');
  assert.equal(at(iphone('Version/26.0 Mobile/15E148 Safari/604.1'), { wide: true }), 'share top-right');
  assert.equal(at(iphone('CriOS/140.0.0.0 Mobile/15E148 Safari/604.1')), 'share top-right');
  assert.equal(at('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15', { ipad: true }), 'share top-right', 'an iPad says it is a Mac');
  for (const inside of ['Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]', 'Mobile/15E148 Instagram 350.0', 'FxiOS/140.0 Mobile/15E148 Safari/605.1.15', 'Mobile/15E148']) assert.equal(at(iphone(inside)), 'safari');
  assert.equal(at(android('Chrome/140.0.0.0 Mobile Safari/537.36')), 'dots top-right');
  assert.equal(at(android('SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36')), 'menu bottom-right');
  assert.equal(at(android('Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36', '; wv')), 'chrome', 'inside another app');
});

test('the phone is told the property’s name and the tenants’ own icon, with no sign-in', async () => {
  await setUp();
  const srv = await server();
  try {
    const r = await srv.browser().get('/app.webmanifest?place=the-gates-at-pine-hill');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /manifest\+json/);
    assert.deepEqual([r.body.name, r.body.short_name, r.body.start_url, r.body.scope, r.body.display], ['The Gates at Pine Hill', 'Pine Hill', '/portal', '/portal', 'standalone']);
    assert.ok(r.body.icons.every((i) => i.src.startsWith('/icons/home-')));
    assert.equal((await manifestFor('no-such-place')).name, 'Tenant portal', 'an unknown property has no name made up for it');
    assert.equal((await manifestFor()).short_name, 'My home');
  } finally { await srv.close(); }
});

test('Android is told which app is ours: the one in the store, by its name and its keys', () => {
  // A file of the site, and not an answer of the server: nginx hands out files and sends only /api here.
  // The first key is ours. The Play Store signs what it hands out with its own, and it has several: which one a phone
  // sees depends on how new the phone is. The console's ready-made piece shows one of them only, so they all go in.
  const [link] = JSON.parse(readFileSync(new URL('../client/public/.well-known/assetlinks.json', import.meta.url), 'utf8'));
  assert.deepEqual(link.relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(link.target.package_name, readFileSync(new URL('../tenant/app/build.gradle', import.meta.url), 'utf8').match(/applicationId '(.+)'/)[1]);
  assert.equal(new Set(link.target.sha256_cert_fingerprints).size, 4);
  for (const key of link.target.sha256_cert_fingerprints) assert.match(key, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test('a tenant’s phone hears what the office does for them, and nobody else’s', async () => {
  const { staff, ann, cal, b2 } = await setUp();
  const srv = await server();
  try {
    await signedIn(srv, ann.tenant_id, staff, 'ann-phone');
    await signedIn(srv, cal.tenant_id, staff, 'cal-phone');
    const me = await accountOf(ann.tenant_id);
    const mine = (list) => { assert.ok(list.every((n) => n.to === 'ann-phone'), 'only Ann hears'); return list.map((n) => [n.title, n.url]); };

    const asked = await sendRequest(me, { kind: 'question', subject: 'Parking', message: 'Where do guests park?' }, TODAY);
    assert.deepEqual(await heard(), [], 'their own question tells them nothing');
    await officeReply(asked.id, 'By the gate, on the left.', staff);
    const answered = await heard();
    assert.deepEqual(mine(answered), [['The office answered you', '/portal/messages']]);
    assert.deepEqual([answered[0].body, answered[0].icon], ['By the gate, on the left.', '/icons/home-192.png']);

    const made = await reportRepair(me, { category: 'Plumbing', detail: 'The sink drips' }, [], TODAY);
    assert.deepEqual(await heard(), [], 'a repair they just sent in');
    await officeMessage(made.id, 'We will come by.', staff, TODAY);
    assert.deepEqual(mine(await heard()), [['The office wrote about your repair', '/portal/repairs']]);
    const move = async (change) => { const before = await getWorkOrder(made.id, TODAY); await updateWorkOrder(made.id, change, staff, TODAY); await onWorkOrder(before, await getWorkOrder(made.id, TODAY)); return mine(await heard()).map(([t]) => t); };
    assert.deepEqual(await move({ scheduled_on: '2027-03-12' }), ['Repair visit scheduled']);
    assert.deepEqual(await move({ scheduled_on: '2027-03-15' }), ['Repair visit moved']);
    assert.deepEqual(await move({ priority: 'urgent' }), [], 'nothing they need to know');

    const doc = await addBookingDoc(ann.id, { title: 'House rules' }, { originalname: 'rules.pdf', mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.4 made up') }, staff);
    await shareDocument(doc.id, true, staff);
    await shareDocument(doc.id, true, staff);
    assert.deepEqual(mine(await heard()), [['A new document from the office', '/portal/documents']], 'once, not each time it is pressed');

    const [due] = await bookingPayments(ann.id, TODAY);
    const paid = await recordPayment(due.id, { amount: 400, received_on: '2026-02-03', method: 'cash' }, staff);
    await onPayment(paid);
    const money = await heard();
    assert.deepEqual(mine(money), [['Payment received', '/portal/payments']]);
    assert.match(money[0].body, /^\$400\.00 on 02\/03\/2026/);

    await addAnnouncement({ title: 'Water off', body: 'Tuesday 9 to 11', building_id: b2.id }, staff);
    assert.deepEqual((await heard()).map((n) => [n.to, n.title]), [['cal-phone', 'Water off']], 'a notice goes to its own building');
    await addAnnouncement({ title: 'Happy new year', body: 'From all of us' }, staff);
    assert.deepEqual((await heard()).map((n) => n.to).sort(), ['ann-phone', 'cal-phone']);
  } finally { await srv.close(); }
});

test('a phone stops hearing when it is turned off, signed out everywhere, or gone', async () => {
  const { staff, ann, cal } = await setUp();
  const srv = await server();
  try {
    const me = await signedIn(srv, ann.tenant_id, staff, 'phone');
    assert.equal((await me.post('/push/mine', { endpoint: phone('phone').endpoint })).body.on, true);
    const other = await signedIn(srv, cal.tenant_id, staff);
    await other.post('/push/off', { endpoint: phone('phone').endpoint });
    assert.equal((await me.post('/push/mine', { endpoint: phone('phone').endpoint })).body.on, true, 'nobody turns off another tenant’s phone');
    assert.equal((await me.post('/push/test')).body.sent, 1);
    await me.post('/push/off', { endpoint: phone('phone').endpoint });
    assert.equal((await me.post('/push/test')).body.sent, 0);
    assert.equal((await me.post('/push/on', { subscription: { endpoint: 'http://not-safe', keys: {} } })).status, 400);

    await me.post('/push/on', { subscription: phone('phone') });
    await setAccess(ann.tenant_id, false);
    assert.equal((await db.prepare('SELECT count(*)::int AS n FROM portal_devices').get()).n, 0, 'access turned off');
    await setAccess(ann.tenant_id, true);
    const again = await signedIn(srv, ann.tenant_id, staff, 'phone');
    await signedIn(srv, ann.tenant_id, staff); // a new password
    assert.equal((await db.prepare('SELECT count(*)::int AS n FROM portal_devices').get()).n, 0, 'a new password');
    assert.equal((await again.get('/home')).status, 401);

    const last = await signedIn(srv, ann.tenant_id, staff, 'phone');
    answer = async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); };
    assert.equal((await last.post('/push/test')).body.sent, 0);
    assert.equal((await db.prepare('SELECT count(*)::int AS n FROM portal_devices').get()).n, 0, 'an app that was deleted is forgotten');
  } finally { await srv.close(); }
});

test('an iPhone opens a file outside the app with a pass: files only, their own only, and not for long', async () => {
  const { staff, ann, cal } = await setUp();
  const srv = await server();
  try {
    const me = await signedIn(srv, ann.tenant_id, staff);
    const file = { originalname: 'lease.pdf', mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.4 made up') };
    const [mine, theirs] = [await addBookingDoc(ann.id, { title: 'Lease' }, file, staff), await addBookingDoc(cal.id, { title: 'Lease' }, file, staff)];
    await shareDocument(mine.id, true, staff);
    await shareDocument(theirs.id, true, staff);

    const { pass } = (await me.post('/app')).body;
    assert.ok(pass.length > 30);
    assert.equal((await me.bare(`/documents/${mine.id}`)).status, 401, 'no sign-in and no pass');
    assert.equal((await me.bare(`/documents/${mine.id}?pass=${pass}`)).status, 200);
    assert.equal((await me.bare(`/documents/${theirs.id}?pass=${pass}`)).status, 404, 'not another tenant’s');
    for (const p of ['/home', '/payments', '/documents', '/profile']) assert.equal((await me.bare(`${p}?pass=${pass}`)).status, 401, `${p} needs the sign-in`);
    assert.equal((await me.bare(`/app?pass=${pass}`, 'POST')).status, 401);
    assert.equal((await me.bare(`/documents/${mine.id}?pass=made-up`)).status, 401);

    const old = makePass('somebody', 0);
    const ask = { method: 'GET', path: '/documents/1', query: { pass: old } };
    assert.equal(passSession(ask, 39 * 60000), 'somebody');
    assert.equal(passSession(ask, 41 * 60000), null, 'it runs out');

    await me.post('/auth/logout');
    assert.equal((await me.bare(`/documents/${mine.id}?pass=${pass}`)).status, 401, 'signing out ends it too');
  } finally { await srv.close(); }
});

test('opening the app keeps them signed in, and the office sees who has it', async () => {
  const { staff, ann } = await setUp();
  const srv = await server();
  try {
    const me = await signedIn(srv, ann.tenant_id, staff, 'phone');
    assert.ok(!(await portalTenants()).find((r) => r.id === ann.tenant_id).app_at);
    assert.equal((await me.get('/auth/me')).set, null, 'nothing new to keep on the same day');
    await db.exec("UPDATE portal_sessions SET expires_at = extract(epoch from now())::bigint + 5 * 86400");
    const r = await me.get('/auth/me');
    assert.match(r.set, /jnr_portal=.*HttpOnly/);
    assert.ok((await db.prepare("SELECT expires_at > extract(epoch from now())::bigint + 55 * 86400 AS ok FROM portal_sessions").get()).ok);
    await me.post('/app');
    assert.ok((await portalTenants()).find((x) => x.id === ann.tenant_id).app_at);
    assert.equal((await portalTenant(ann.tenant_id)).account.notices, true);
    await db.exec("UPDATE portal_sessions SET expires_at = 1");
    assert.equal((await me.get('/auth/me')).body.account, null, 'a session that ran out is not brought back');
  } finally { await srv.close(); }
});
