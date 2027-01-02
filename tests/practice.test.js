import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { reset, closeDb, db } from './helpers/db.js';
import { createUser } from '../server/admin.js';
import { authRoutes, requireUser } from '../server/auth.js';
import { setBuildingAccess } from '../server/buildingAccess.js';
import { create } from '../server/properties.js';
import { addTenant, leasingRoutes } from '../server/leasing.js';
import { myPhoneRoutes, phoneRoutes } from '../server/phoneApp.js';
import { isPracticeKey, phoneKey } from '../server/phones.js';
import { handOn, practiceGate, practiceState, startPractice, stopPractice, usePractice } from '../server/practice.js';

// The practice copy for the app stores: a tester has the whole app with made-up people in it, and nothing of it touches ours.

const SERVER = fileURLToPath(new URL('../server/', import.meta.url));
const P = 'made-up-words-1';
let base; let http;
const folders = [];
const folder = (name = 'riley-test-') => { const d = mkdtempSync(join(tmpdir(), name)); folders.push(d); return d; };

const app = express();
app.set('trust proxy', 1);
app.use('/api', practiceGate);
app.use(express.json());
app.use('/api/auth', authRoutes);
app.use('/api/phone', phoneRoutes);
app.use('/api', requireUser);
app.use('/api/my-location', myPhoneRoutes);
app.use('/api/leasing', leasingRoutes);
app.use((err, req, res, next) => { if (res.headersSent) return res.end(); res.status(err.status || 500).json({ error: err.message }); });

/** Somebody's browser: it keeps its cookies, and asks again when it is told to (client/src/lib/api.js). */
function browser() {
  const jar = new Map();
  const ask = async (method, path, body, headers = {}) => {
    for (let n = 0; ; n++) {
      const res = await fetch(`${base}/api${path}`, { method, headers: { ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: body && !(body instanceof FormData) ? JSON.stringify(body) : body });
      const given = res.headers.getSetCookie();
      for (const c of given) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); if (!v || /Expires=Thu, 01 Jan 1970/.test(c)) jar.delete(k); else jar.set(k, v); }
      if (res.status === 503 && res.headers.get('retry-after') && n < 15) { await res.arrayBuffer(); await new Promise((r) => { setTimeout(r, 1000); }); continue; }
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* not that */ }
      return { status: res.status, body: json, text, given, headers: res.headers };
    }
  };
  return { jar, get: (p, h) => ask('GET', p, undefined, h), post: (p, b = {}, h) => ask('POST', p, b, h), put: (p, b = {}) => ask('PUT', p, b), del: (p) => ask('DELETE', p) };
}
const signIn = async (email) => { const b = browser(); const r = await b.post('/auth/login', { email, password: P }); assert.equal(r.status, 200, r.text); return { ...b, user: r.body.user, given: r.given }; };
const run = (args, env = {}) => new Promise((done) => { execFile(process.execPath, args, { timeout: 30_000, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP, ...env } }, (e, out, err) => done({ code: e ? e.code ?? 1 : 0, out: `${out}${err}` })); });

/** Our own side: an admin, a maintenance person, one who lost his property, a tester, and a tenant who must never be seen from there. */
async function ours() {
  await reset();
  const boss = await createUser({ id: null, role: 'master' }, { name: 'Our Boss', email: 'boss@example.com', password: P });
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss.id);
  const c = await create('company', { name: 'Our Company' });
  const b = await create('building', { name: 'Our House' }, c.id);
  await create('unit', { unit_no: '1' }, b.id);
  await addTenant({ full_name: 'Our Tenant', phone: '409-555-0199' }, boss.id);
  const master = { id: boss.id, role: 'master' };
  const worker = await createUser(master, { name: 'Our Worker', email: 'worker@example.com', password: P, works: 'maintenance', building_ids: [b.id] });
  await setBuildingAccess(worker.id, { limited: true, building_ids: [] });
  await createUser(master, { name: 'Store Tester', email: 'tester@example.org', password: P, works: 'tester' });
}
const count = async () => Object.fromEntries(await Promise.all(['users', 'lease_tenants', 'prop_companies', 'prop_units', 'lease_bookings', 'lease_work_orders', 'staff_phones', 'staff_locations', 'sms_messages'].map(async (t) => [t, (await db.prepare(`SELECT count(*)::int AS n FROM ${t}`).get()).n])));

before(async () => {
  http = app.listen(0, '127.0.0.1');
  await new Promise((r) => { http.once('listening', r); });
  base = `http://127.0.0.1:${http.address().port}`;
});
after(async () => {
  await stopPractice();
  http.closeAllConnections(); http.close();
  for (const d of folders) rmSync(d, { recursive: true, force: true });
  await closeDb();
});

// ---------- what it may have, and what not ----------

test('it is given the chats and the voice, and no other key of ours', () => {
  const env = { PATH: '/bin', APP_URL: 'https://example.com', ANTHROPIC_API_KEY: 'a', CLAUDE_API_KEY: 'c', OPENAI_API_KEY: 'o', DATABASE_URL: 'postgres://x', TELNYX_API_KEY: 't', TELNYX_PUBLIC_KEY: 't', VAPID_PRIVATE_KEY: 'v', VAPID_PUBLIC_KEY: 'v',
    EMAIL_KEY: 'e', SMTP_HOST: 's', SMTP_PASS: 's', CHECKR_TENANT_KEY: 'k', MS_CLIENT_SECRET: 'm', HOME: '/home/us', ANYTHING_NEW: 'n' };
  assert.deepEqual(Object.keys(handOn(env)).sort(), ['ANTHROPIC_API_KEY', 'APP_URL', 'CLAUDE_API_KEY', 'OPENAI_API_KEY', 'PATH']);
});

test('it takes no database but its own, and never reads .env', async () => {
  const real = await run([join(SERVER, 'practiceCopy.js')], { PRACTICE_COPY: '1', DATABASE_URL: process.env.DATABASE_URL, DATA_DIR: folder('riley-practice-') });
  assert.notEqual(real.code, 0);
  assert.notEqual((await run([join(SERVER, 'practiceCopy.js')], {})).code, 0, 'and nobody starts it by hand');

  const dir = folder(); // the settings alone, next to an .env of ours
  mkdirSync(join(dir, 'server'));
  copyFileSync(join(SERVER, 'config.js'), join(dir, 'server', 'config.mjs'));
  writeFileSync(join(dir, '.env'), 'DATABASE_URL=postgres://ours@db.example.com/ours\nTELNYX_API_KEY=ours\n');
  const look = (env) => run(['--input-type=module', '-e', `const c = await import(${JSON.stringify(pathToFileURL(join(dir, 'server', 'config.mjs')).href)}); console.log(JSON.stringify([c.DATABASE_URL, c.DATA_DIR, process.env.TELNYX_API_KEY || null]));`], env);
  assert.match((await look({})).out, /postgres:\/\/ours@db\.example\.com/, 'the live server does read it');
  const own = folder('riley-practice-');
  const good = { PRACTICE_COPY: '1', DATABASE_URL: 'postgres://practice@127.0.0.1:5999/practice', DATA_DIR: own };
  assert.deepEqual(JSON.parse((await look(good)).out), [good.DATABASE_URL, own, null]);
  for (const DATABASE_URL of ['', 'postgres://ours@db.example.com/ours', 'postgres://ours:x@127.0.0.1:5432/ours', 'postgres://practice@127.0.0.1:5999/practice?host=db.example.com', 'postgres://practice@127.0.0.1.example.com:5999/practice']) {
    const r = await look({ ...good, DATABASE_URL });
    assert.notEqual(r.code, 0, DATABASE_URL); assert.match(r.out, /takes no database but its own/);
  }
  assert.match((await look({ ...good, DATA_DIR: join(dir, 'data') })).out, /folder of its own/);
});

test('no text, email, notice or calendar gets out of it', async () => {
  let heard = 0;
  const outside = createServer((req, res) => { heard++; res.end('BEGIN:VCALENDAR'); }).listen(0, '127.0.0.1');
  const inside = createServer((req, res) => { res.end('its own'); }).listen(0, '127.0.0.1');
  await Promise.all([outside, inside].map((s) => new Promise((r) => { if (s.listening) r(); else s.once('listening', r); })));
  const code = `
    import net from 'node:net'; import tls from 'node:tls'; import https from 'node:https'; import nodemailer from ${JSON.stringify(import.meta.resolve('nodemailer'))};
    const { wall } = await import(${JSON.stringify(pathToFileURL(join(SERVER, 'practiceWall.js')).href)});
    wall(${inside.address().port});
    const out = ${outside.address().port};
    const said = async (f) => { try { await f(); return 'went out'; } catch (e) { return String(e.cause?.message || e.message); } };
    const open = (s) => new Promise((ok, no) => { s.once('connect', ok); s.once('secureConnect', ok); s.once('error', no); });
    console.log(JSON.stringify([
      await said(() => fetch('http://127.0.0.1:' + out + '/calendar.ics')), await said(() => fetch('http://localhost:' + out)), await said(() => fetch('https://api.telnyx.com/v2/messages')),
      await said(() => new Promise((ok, no) => { https.get('https://fcm.googleapis.com/fcm/send/x', ok).on('error', no); })),
      await said(() => open(net.connect(out, '127.0.0.1'))), await said(() => open(net.connect({ port: out }))), await said(() => open(net.connect(process.platform === 'win32' ? '\\\\\\\\.\\\\pipe\\\\x' : '/var/run/postgresql/.s.PGSQL.5432'))),
      await said(() => open(tls.connect(993, 'imap.gmail.com'))), await said(() => open(tls.connect({ host: '127.0.0.1', port: 443 }))), await said(() => open(net.connect(80, 'api.openai.com'))),
      await said(() => nodemailer.createTransport({ host: '127.0.0.1', port: out }).sendMail({ from: 'a@example.com', to: 'b@example.com', text: 'x' })),
    ]));
    console.log(await (await fetch('http://127.0.0.1:${inside.address().port}')).text());
    process.exit(0);`;
  const r = await run(['--input-type=module', '-e', code]);
  outside.close(); inside.close();
  assert.equal(r.code, 0, r.out);
  const [answers, own] = r.out.trim().split('\n');
  for (const [n, said] of JSON.parse(answers).entries()) assert.match(said, /nothing leaves it/, `${n}: ${said}`);
  assert.equal(own, 'its own');
  assert.equal(heard, 0);
});

// ---------- the door, with something else behind it that says what it hears ----------

test('a request is passed on whole, and nothing of ours goes with it or comes back', async (t) => {
  t.after(() => usePractice(null));
  await ours();
  const heard = [];
  const behind = createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d)).on('end', () => {
      heard.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(parts) });
      if (req.url === '/api/auth/login') { res.setHeader('set-cookie', `jarvis_sid=inner${heard.length}; Path=/; HttpOnly`); res.end(JSON.stringify({ user: { id: 1, role: 'master', name: 'Made Up' } })); return; }
      if (req.url === '/api/stream') { res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' }); res.write('data: 1\n\n'); setTimeout(() => res.end('data: 2\n\n'), 400); return; }
      res.setHeader('set-cookie', 'jarvis_sid=other; Path=/'); res.setHeader('content-disposition', 'attachment; filename="a.pdf"');
      res.statusCode = req.url === '/api/none' ? 404 : 200;
      res.end(JSON.stringify({ ok: true }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => { behind.once('listening', r); });
  usePractice({ port: behind.address().port, secret: 'inner-password' });

  const one = await signIn('tester@example.org');
  assert.deepEqual([one.user.role, one.user.name], ['master', 'Made Up'], 'the menu is the copy\'s from the first moment');
  const live = one.jar.get('jarvis_sid');
  assert.ok(live && one.jar.get('jnr_practice') === '1');
  assert.ok(!JSON.stringify(one.given).includes('inner'), 'the copy\'s own sign-in stays here');
  assert.ok(!heard[0].body.toString().includes(P) && heard[0].body.toString().includes('inner-password'));

  one.jar.set('jnr_at', '3'); one.jar.set('other', 'x');
  const form = new FormData(); form.append('file', new Blob([Buffer.alloc(3_000_000, 7)]), 'big.bin');
  const r = await one.post('/leasing/upload?x=1', form, { authorization: 'Bearer ours', 'x-phone-key': 'k'.repeat(43), 'x-forwarded-for': '203.0.113.9' });
  const h = heard.at(-1);
  assert.deepEqual([h.method, h.url, h.body.length > 3_000_000, h.body.includes('big.bin')], ['POST', '/api/leasing/upload?x=1', true, true]);
  assert.equal(h.headers.cookie, 'jarvis_sid=inner1; jnr_at=3');
  for (const k of ['authorization', 'x-phone-key', 'x-forwarded-for', 'x-real-ip']) assert.equal(h.headers[k], undefined, k);
  assert.ok(!JSON.stringify(h.headers).includes(live));
  assert.deepEqual([r.status, r.given, r.headers.get('content-disposition')], [200, [], 'attachment; filename="a.pdf"']);
  assert.equal((await one.get('/none')).status, 404);

  // A chat is read while it is written.
  const s = await fetch(`${base}/api/stream`, { headers: { cookie: [...one.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const began = Date.now(); const reader = s.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: 1\n\n');
  assert.ok(Date.now() - began < 300);
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: 2\n\n');

  // A second sign-in, as on a second phone, is another one there too.
  const t2 = await signIn('tester@example.org');
  await t2.get('/leasing/tenants');
  assert.notEqual(heard.at(-1).headers.cookie, 'jarvis_sid=inner1');

  // Nobody else gets there, whatever cookie they bring; nor does somebody who works at no property any more.
  const before = heard.length;
  const boss = await signIn('boss@example.com'); boss.jar.set('jnr_practice', '1');
  assert.deepEqual((await boss.get('/leasing/tenants')).body.map((x) => x.full_name), ['Our Tenant']);
  const worker = await signIn('worker@example.com'); worker.jar.set('jnr_practice', '1');
  assert.deepEqual([worker.user.role, worker.user.job], ['user', 'maintenance']);
  assert.equal((await worker.get('/auth/me')).body.user.name, 'Our Worker');
  const none = browser(); none.jar.set('jnr_practice', '1');
  assert.equal((await none.get('/leasing/tenants')).status, 401);
  assert.equal(heard.length, before);

  // Signing in as somebody else on the same phone takes the mark away.
  assert.equal((await t2.post('/auth/login', { email: 'boss@example.com', password: P })).body.user.name, 'Our Boss');
  assert.equal(t2.jar.has('jnr_practice'), false);

  // Signing out: here, and there as well.
  assert.equal((await one.post('/auth/logout')).status, 200);
  assert.deepEqual([one.jar.has('jarvis_sid'), one.jar.has('jnr_practice')], [false, false]);
  for (let n = 0; n < 50 && heard.at(-1).url !== '/api/auth/logout'; n++) await new Promise((ok) => { setTimeout(ok, 20); });
  assert.deepEqual([heard.at(-1).url, heard.at(-1).headers.cookie], ['/api/auth/logout', 'jarvis_sid=inner1']);
  assert.equal((await one.get('/leasing/tenants')).status, 401);

  // With the copy gone it says so, and nobody is signed in by half.
  const port = behind.address().port;
  behind.closeAllConnections(); await new Promise((ok) => { behind.close(ok); });
  usePractice({ port, secret: 'x' });
  const sessions = async () => (await db.prepare('SELECT count(*)::int AS n FROM sessions').get()).n;
  const had = await sessions();
  const late = await browser().post('/auth/login', { email: 'tester@example.org', password: P });
  assert.deepEqual([late.status, late.body.error, late.given, await sessions()], [503, 'The practice copy did not answer. Please try again.', [], had]);
});

test('with too little memory it is not started, and says so in plain words', async () => {
  await assert.rejects(startPractice({ free: 100 * 1024 * 1024 }), (e) => e.status === 503 && /short of memory/.test(e.message));
  assert.equal(practiceState(), null);
});

test('a key of a phone belongs to one of the two only', async () => {
  await ours();
  const b = await signIn('worker@example.com');
  const { key } = (await b.post('/my-location/phone', { kind: 'ios', key: `practice${'a'.repeat(35)}` })).body;
  assert.equal(isPracticeKey(key), false, 'a practice key is not taken over here');
  const session = (await db.prepare('SELECT session_hash AS s, user_id AS u FROM staff_phones').get());
  assert.equal(await phoneKey(session.s, session.u, 'ios', key), key);
});

// ---------- the copy itself ----------

test('a tester has the whole app, with made-up people in it, and ours stays as it was', { timeout: 300_000 }, async (t) => {
  await ours();
  const was = await count();
  const began = Date.now();
  const me = await signIn('tester@example.org');
  t.diagnostic(`up in ${((Date.now() - began) / 1000).toFixed(1)} s`);
  const copy = practiceState();
  assert.deepEqual(copy.missing, [], 'everything made up is there');
  assert.ok(existsSync(copy.dir));
  assert.deepEqual([me.user.role, me.user.limited, me.user.modules.includes('accounts')], ['master', false, true]);

  const names = (await me.get('/leasing/tenants')).body.map((x) => x.full_name);
  assert.ok(names.includes('Ann Lee') && names.length >= 11, names.join());
  const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  // Every screen there is, the managers' and the admin's too: it opens, and nothing of ours is in it.
  const screens = ['/auth/me', '/config', '/agents', '/conversations', '/messenger/chats', '/messenger/people', '/todos', '/routines', '/checklists', '/checklists/team', '/responsibilities/mine', '/meetings', '/transcripts', '/documents', '/memories', '/suggestions', '/imap', '/email/activity',
    '/leasing/overview', `/leasing/available?building_id=1&start=${day(40)}&end=${day(400)}`, '/leasing/bookings', '/leasing/tenants', '/leasing/services', '/leasing/places', '/leasing/lease-defaults', '/leasing/sources', '/leasing/prices', '/leasing/region', `/leasing/calendar?from=${day(-7)}&to=${day(20)}`, '/leasing/calendar/links', '/leasing/airbnb', '/leasing/airbnb/cleanings',
    '/leasing/work-orders', '/leasing/work-orders/crew', '/leasing/work-orders/materials', '/leasing/inspections', '/leasing/prospects', '/leasing/prospects/waitlist', '/leasing/applications', '/leasing/alerts', '/leasing/alerts/count', '/leasing/bonuses', '/leasing/bonuses/report', '/leasing/office-mail',
    '/leasing/portal/summary', '/leasing/portal/accounts', '/leasing/portal/requests', '/leasing/portal/announcements', '/leasing/archive', '/leasing/crew/where', '/leasing/crew/where/live', '/my-location', '/my-location/phone',
    '/properties/companies', '/properties/sites', '/properties/documents', '/properties/renewals', '/accounts/payments', '/accounts/deposits', '/accounts/expenses', '/accounts/repeats', '/accounts/choices', '/accounts/zego/payouts', '/quickbooks/status', '/activity', '/admin/users', '/admin/buildings', '/admin/errors'];
  const bad = [];
  for (const [path, r] of await Promise.all(screens.map(async (p) => [p, await me.get(p)]))) { // all at once, as the app opens them
    if (r.status !== 200) bad.push(`${path} ${r.status} ${r.text.slice(0, 80)}`);
    assert.deepEqual(r.given, [], path);
    assert.doesNotMatch(r.text, /Our (Tenant|House|Company|Boss|Worker)|tester@example\.org/, path);
  }
  assert.deepEqual(bad, []);
  const full = async (path, least) => { const b = (await me.get(path)).body; const list = Array.isArray(b) ? b : Object.values(b).filter(Array.isArray).sort((x, y) => y.length - x.length)[0] || []; assert.ok(list.length >= least, `${path}: ${list.length}`); return list; };
  await full('/leasing/bookings', 11); await full('/leasing/work-orders', 9); await full('/leasing/applications', 1); await full('/leasing/prospects', 5); await full('/accounts/payments', 30); await full('/accounts/expenses', 3); await full('/activity', 20); await full('/admin/users', 5); await full('/messenger/chats', 2);

  // The screen about location comes up for them too, and they find themselves on the map.
  assert.equal((await me.get('/my-location')).body.must, true);
  assert.equal((await me.put('/my-location', { lat: 30.08, lng: -94.12, accuracy: 10 })).status, 200);
  const board = (await me.get('/leasing/crew/where')).body;
  assert.ok(board.people.some((p) => p.name === me.user.name && p.lat === 30.08) && board.people.some((p) => p.name === 'Lucia Diaz'), JSON.stringify(board.people.map((p) => p.name)));

  // They add, change and take away: there only.
  const added = await me.post('/leasing/tenants', { full_name: 'Typed By The Tester', phone: '409-555-0198' });
  assert.equal(added.status, 200, added.text);
  assert.equal((await me.put(`/leasing/tenants/${added.body.id}`, { full_name: 'Typed Again', phone: '409-555-0198' })).status, 200);
  assert.equal((await me.del(`/leasing/tenants/${added.body.id}`)).status, 200);
  assert.equal((await me.post('/admin/users', { name: 'Another Tester', email: 'another@example.com', password: P, works: 'tester' })).status, 200);
  const form = new FormData(); form.append('body', 'Hello'); form.append('file', new Blob([Buffer.alloc(900_000, 1)], { type: 'application/octet-stream' }), 'notes.bin');
  const chats = (await me.get('/messenger/chats')).body;
  const sent = await me.post(`/messenger/chats/${chats[0].id}/messages`, form);
  assert.equal(sent.status, 200, sent.text);
  assert.equal(Number((await me.get(`/messenger/files/${sent.body.id}`)).headers.get('content-length')), 900_000);

  // A text is only written down, and a mailbox of theirs is not reached.
  let reached = 0; const mailbox = createTcp((s) => { reached++; s.destroy(); }).listen(0, '127.0.0.1');
  await new Promise((r) => { mailbox.once('listening', r); });
  const box = await me.post('/imap', { email: 'me@example.com', password: 'x', host: '127.0.0.1', port: mailbox.address().port });
  mailbox.close();
  assert.deepEqual([box.status, reached], [400, 0], box.text);

  // Their phone has a key of its own, which comes through the live server without being kept there.
  const { key } = (await me.post('/my-location/phone', { kind: 'android' })).body;
  assert.match(key, /^practice[\w-]{35}$/);
  const phone = (method, path, body, headers = {}) => fetch(`${base}/api/phone${path}`, { method, body, headers }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await me.post('/leasing/crew/where/switch', { from: 0, to: 0 })).status, 200); // at any hour, so the test does not depend on the time
  const said = await phone('POST', '/where', JSON.stringify({ latitude: 30.0802, longitude: -94.12, accuracy: 8 }), { 'content-type': 'application/json', 'x-phone-key': key });
  assert.deepEqual([said.status, said.body.ok, said.body.kept], [200, true, true]);
  assert.deepEqual((await phone('GET', '/notes?after=0', undefined, { 'x-phone-key': key })).body, { notes: [] });
  const other = (await me.post('/my-location/phone', { kind: 'ios', key })).body.key;
  assert.equal(other, key, 'it keeps it');
  await new Promise((r) => { setTimeout(r, 1100); }); // in the same second it would be no news
  const placed = await phone('POST', '/place', new URLSearchParams({ id: key, lat: '30.0803', lon: '-94.12', accuracy: '9', timestamp: String(Math.floor(Date.now() / 1000)) }), {});
  assert.deepEqual(placed.body, { ok: true, kept: true });
  const now = (await me.get('/leasing/crew/where')).body.people.find((p) => p.name === me.user.name).lat;
  assert.ok(now > 30.08 && now < 30.0804, `the map has heard the phone: ${now}`);

  assert.deepEqual(await count(), was, 'ours is as it was');
  const boss = await signIn('boss@example.com');
  assert.deepEqual((await boss.get('/leasing/tenants')).body.map((x) => x.full_name), ['Our Tenant']);

  // It stops, and takes everything with it. A phone that still speaks does not wake it.
  await me.post('/auth/logout');
  assert.equal((await me.get('/auth/me')).body.user, null);
  await stopPractice();
  for (let n = 0; n < 50 && existsSync(copy.dir); n++) await new Promise((r) => { setTimeout(r, 100); });
  assert.equal(existsSync(copy.dir), false);
  assert.throws(() => process.kill(copy.pid, 0));
  assert.deepEqual((await phone('POST', '/where', '{}', { 'content-type': 'application/json', 'x-phone-key': key })).body, { ok: true, kept: false, every: 300, notes: [] });
  assert.equal(practiceState(), null);
});
