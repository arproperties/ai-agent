import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { reset, closeDb, makeUser, giveActions, giveModules, db } from './helpers/db.js';

process.env.EMAIL_KEY ||= randomBytes(32).toString('base64');
process.env.CHECKR_TENANT_KEY = 'ckr_sk_test_stub';

// Checkr, pretended: what it was sent, and what it says back. Never the real one.
const asked = [];
let failNext = false;
let report = null;
let orderStatus = 'waiting_for_applicant';
const checkr = express();
checkr.use(express.json());
checkr.post('/orders', (req, res) => {
  asked.push({ key: req.get('Idempotency-Key'), order: req.body.order });
  if (failNext) { failNext = false; return res.status(422).json({ error: { message: 'bad address' } }); }
  res.status(201).json({ id: `ord_${asked.length}`, status: orderStatus, live_mode: false });
});
checkr.get('/orders/:id', (req, res) => res.json({ id: req.params.id, status: orderStatus }));
checkr.get('/orders/:id/report', (req, res) => (report ? res.json(report) : res.status(404).json({})));
const listen = (app) => new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const fake = await listen(checkr);
process.env.CHECKR_TENANT_URL = `http://127.0.0.1:${fake.address().port}`;

const { moduleGate } = await import('../server/modules.js');
const { actionGate } = await import('../server/actions.js');
const { create } = await import('../server/properties.js');
const { saveDefaults, getDefaults } = await import('../server/leaseTerms.js');
const { listProspects } = await import('../server/prospects.js');
const { applyRoutes, applicationRoutes, saveSettings, getApplication, listApplications, decide, startScreening, refreshScreening, removeApplication, limit, fileKind } = await import('../server/applications.js');

let user = null;
const app = express();
app.set('trust proxy', 1); // as index.js has it: each send below comes from its own address
app.use(express.json());
app.use('/api/apply', applyRoutes);
app.use((req, res, next) => { req.user = user; next(); });
app.use('/api', moduleGate);
app.use('/api', actionGate);
app.use('/api/leasing', applicationRoutes);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await listen(app);
const base = `http://127.0.0.1:${server.address().port}/api`;

test.after(async () => {
  for (const s of [server, fake]) { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
  await closeDb();
  await new Promise((ok) => setTimeout(ok, 300));
});

const PDF = Buffer.from('%PDF-1.4 test');
const good = (building) => ({
  building_id: String(building.id), move_in_date: '2027-02-01', adults: '1', has_co: 'no',
  first_name: 'Tim', last_name: 'Watkins', birth_date: '1996-04-27', id_type: 'DL 123', id_issuer: 'TX', phone: '409-555-0101', email: 'tim@example.com',
  us_citizen: 'yes', smokes: 'no', military: 'no', rented_before: 'no', voucher: 'no', needs_guarantor: 'no',
  home_street: '1 Main', home_city: 'Beaumont', home_state: 'TX', home_zip: '77701', home_type: 'rent', home_since: '2015-01-01', home_notice: 'no', home_owes: 'no', has_prev: 'no',
  work_status: 'full', has_job: 'no', has_old_job: 'no', wants_parking: 'no', big_vehicle: 'no', insured: 'no', business: 'no',
  emergency_name: 'Ann', emergency_relationship: 'Sister', emergency_phone: '409-555-0102',
});
let from = 0;
const ALL = { criteria: true, screening: true, declaration: true };
async function send({ answers, consents = ALL, signature = 'Tim Watkins', key = randomUUID(), files = [['photo_id', PDF, 'id.pdf'], ['income', PDF, 'pay.pdf']] }) {
  const body = new FormData();
  body.append('application', JSON.stringify({ key, answers, consents, signature }));
  for (const [k, data, name] of files) body.append(k, new Blob([data], { type: 'application/pdf' }), name);
  const res = await fetch(`${base}/apply`, { method: 'POST', body, headers: { 'x-forwarded-for': `10.0.0.${++from}` } });
  return { status: res.status, body: await res.json() };
}
async function ready(address = { address: '5 Oak St', city: 'Beaumont', emirate: 'TX', zip: '77701' }) {
  await reset();
  asked.length = 0; report = null; orderStatus = 'waiting_for_applicant'; failNext = false;
  const c = await create('company', { name: 'A' });
  const b = await create('building', { name: 'Tower' }, c.id);
  await db.prepare('UPDATE prop_buildings SET address = ?, city = ?, emirate = ?, zip = ? WHERE id = ?').run(address.address ?? null, address.city ?? null, address.emirate ?? null, address.zip ?? null, b.id);
  await saveDefaults({ owner_name: 'GSL Homes LLC' });
  await saveSettings({ open: true, application_fee: 50, application_deposit: 100, returned_fee: 30 });
  return b;
}
const one = async (b) => { const r = await send({ answers: good(b) }); assert.equal(r.status, 200, r.body.error); return (await listApplications())[0].id; };

test('the page is closed until staff open it, and cannot open without the fees', async () => {
  await reset();
  assert.deepEqual(await (await fetch(`${base}/apply`)).json(), { open: false });
  assert.equal((await send({ answers: {} })).status, 403);
  await assert.rejects(saveSettings({ open: true }), /three fees/);
  await assert.rejects(saveSettings({ open: true, application_fee: 0, application_deposit: 0, returned_fee: 0 }), /owner/);
  // Typed here, it is the lease defaults' owner, and the other defaults stay.
  await saveDefaults({ office_phone: '409-555-0100' });
  assert.equal((await saveSettings({ owner: ' Oak Homes LLC ', open: true, application_fee: 0, application_deposit: 0, returned_fee: 0 })).open, true);
  assert.deepEqual(await getDefaults(), { owner_name: 'Oak Homes LLC', office_phone: '409-555-0100' });
});

test('an application is saved with its files; the answers are encrypted and an SSN sent anyway is dropped', async () => {
  const b = await ready();
  const r = await send({ answers: { ...good(b), ssn: '111-22-3333' } });
  assert.deepEqual(r, { status: 200, body: { reference: 'APP-00001' } });
  const row = await db.prepare('SELECT * FROM lease_applications').get();
  assert.ok(!JSON.stringify(row).includes('1996-04-27') && !JSON.stringify(row).includes('DL 123'));
  const a = await getApplication(row.id);
  assert.equal(a.answers.birth_date, '1996-04-27');
  assert.ok(!JSON.stringify(a).includes('111-22-3333'));
  assert.deepEqual([a.full_name, a.status, a.files.length, a.agreed.application_fee, a.agreed.owner], ['Tim Watkins', 'new', 2, 50, 'GSL Homes LLC']);
  await removeApplication(a.id);
});

test('refuses missing answers, agreements, signature or files, and a file that is not what it says', async () => {
  const b = await ready();
  const answers = good(b);
  for (const [what, said] of [
    [{ answers: { ...answers, birth_date: '' } }, /Date of birth/], [{ answers: { ...answers, has_co: 'yes' } }, /Co-applicants/],
    [{ answers, consents: { criteria: true } }, /agreement/], [{ answers, signature: ' ' }, /sign/], [{ answers, files: [['photo_id', PDF, 'id.pdf']] }, /Proof of income/],
    [{ answers, files: [['photo_id', Buffer.from('<html>'), 'id.pdf'], ['income', PDF, 'p.pdf']] }, /PDF or a photo/],
  ]) { const r = await send(what); assert.equal(r.status, 400); assert.match(r.body.error, said); }
  assert.equal((await listApplications()).length, 0);
  assert.equal(fileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
});

test('the same application sent twice is kept once', async () => {
  const b = await ready();
  const key = randomUUID();
  const [x, y] = await Promise.all([send({ answers: good(b), key }), send({ answers: good(b), key })]);
  assert.deepEqual([x.body, y.body], [{ reference: 'APP-00001' }, x.body]);
  assert.equal((await listApplications()).length, 1);
});

test('nothing goes to Checkr until staff press; then each check shows its status and the decision stays open', async () => {
  const b = await ready();
  const id = await one(b);
  assert.equal(asked.length, 0);
  let a = await startScreening(id);
  assert.equal(asked[0].order.package, 'complete');
  assert.deepEqual(asked[0].order.property, { name: 'Tower', street: '5 Oak St', city: 'Beaumont', state: 'TX', zipcode: '77701' });
  assert.ok(a.screening.checks.every((c) => c.status === null));
  assert.equal(a.screening.live, false);
  await assert.rejects(startScreening(id), /already sent/);
  orderStatus = 'completed';
  report = { id: 'rp_1', criminal_history: { status: 'consider' }, credit_report: { status: 'clear', credit_score: 712 }, eviction_history: { status: 'clear' }, income_verification: null, sex_offender_registry: { status: 'clear' }, global_watchlist: { status: 'clear' } };
  a = await refreshScreening(id);
  assert.deepEqual(a.screening.checks.map((c) => c.status), ['consider', 'clear', 'clear', 'clear', 'clear', null]);
  assert.deepEqual([a.screening.score, a.screening.report, a.status], [712, true, 'new']);
});

test('a refused order can be sent again under the same key, a canceled one under a new key', async () => {
  const b = await ready();
  const id = await one(b);
  failNext = true;
  await assert.rejects(startScreening(id), /bad address/);
  orderStatus = 'canceled';
  await startScreening(id);
  assert.equal(asked[0].key, asked[1].key);
  failNext = true;
  await assert.rejects(startScreening(id), /bad address/);
  orderStatus = 'pending';
  await startScreening(id);
  assert.notEqual(asked[2].key, asked[1].key);
  assert.equal(asked[3].key, asked[2].key);
});

test('says what the building is missing before asking Checkr', async () => {
  const b = await ready({ address: '5 Oak St' });
  await assert.rejects(startScreening(await one(b)), /city, state, ZIP code/);
  assert.equal(asked.length, 0);
});

test('approving makes one prospect; denying makes none; conditions must be written', async () => {
  const b = await ready();
  const by = await makeUser();
  const id = await one(b);
  await assert.rejects(decide(id, { decision: 'conditions' }, by), /conditions/);
  await decide(id, { decision: 'denied' }, by);
  assert.equal((await listProspects()).length, 0);
  await decide(id, { decision: 'approved' }, by);
  await decide(id, { decision: 'new' }, by);
  const a = await decide(id, { decision: 'conditions', conditions: 'Guarantor' }, by);
  const [p, ...more] = await listProspects();
  assert.equal(more.length, 0);
  assert.deepEqual([p.id, p.full_name, p.building_id, p.move_in_date, p.status], [a.prospect_id, 'Tim Watkins', b.id, '2027-02-01', 'applied']);
});

test('only holders of Applications read one, and only Edit decides', async () => {
  const b = await ready();
  const id = await one(b);
  const sara = await makeUser('Sara');
  user = { id: sara, role: 'user' };
  const call = async (method, path, body) => (await fetch(`${base}/leasing/applications${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).status;
  await giveModules(sara, 'prospects', 'leasing');
  assert.equal(await call('GET', `/${id}`), 403);
  await giveModules(sara, 'applications');
  assert.equal(await call('GET', `/${id}`), 200);
  assert.equal(await call('GET', `/files/1`), 200);
  await giveActions(sara, 'add');
  for (const [m, p, body] of [['POST', `/${id}/decision`, { decision: 'approved' }], ['POST', `/${id}/screening`], ['PUT', '/settings', {}], ['DELETE', `/${id}`]]) assert.equal(await call(m, p, body), 403, `${m} ${p}`);
  assert.equal(asked.length, 0);
});

test('deleting one removes its files from the disk', async () => {
  const b = await ready();
  const id = await one(b);
  const files = await db.prepare('SELECT file_path FROM lease_application_files').all();
  assert.ok(files.every((f) => existsSync(f.file_path)));
  await removeApplication(id);
  assert.ok(files.every((f) => !existsSync(f.file_path)));
});

test('one address can send only so many in an hour', () => {
  const now = Date.now() + 7200000;
  for (let i = 0; i < 12; i++) assert.ok(limit('9.9.9.9', now));
  assert.ok(!limit('9.9.9.9', now));
  assert.ok(limit('8.8.8.8', now));
  assert.ok(limit('9.9.9.9', now + 3600001));
});
