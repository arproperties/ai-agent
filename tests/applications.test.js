import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
const keys = []; // the key each request came with
checkr.use((req, res, next) => {
  const key = (req.get('Authorization') || '').replace('Bearer ', '');
  keys.push(key);
  if (key.includes('wrong')) return res.status(401).json({ error: { message: 'no' } });
  if (req.path === '/orders/key-check') return key.includes('busy') ? res.status(503).json({}) : res.status(404).json({});
  next();
});
checkr.post('/orders', (req, res) => {
  asked.push({ key: req.get('Idempotency-Key'), order: req.body.order });
  if (failNext) { failNext = false; return res.status(422).json({ error: { message: 'bad address' } }); }
  res.status(201).json({ id: `ord_${asked.length}`, status: orderStatus, live_mode: keys.at(-1).startsWith('ckr_sk_live_') });
});
checkr.get('/orders/:id', (req, res) => res.json({ id: req.params.id, status: orderStatus }));
checkr.get('/orders/:id/report', (req, res) => (report ? res.json(report) : res.status(404).json({})));
const listen = (app) => new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
const fake = await listen(checkr);
process.env.CHECKR_TENANT_URL = `http://127.0.0.1:${fake.address().port}`;

const { moduleGate } = await import('../server/modules.js');
const { actionGate, setAppActions } = await import('../server/actions.js');
const { create } = await import('../server/properties.js');
const { saveDefaults, getDefaults } = await import('../server/leaseTerms.js');
const { listProspects } = await import('../server/prospects.js');
const { applyRoutes, applicationRoutes, saveSettings, getApplication, listApplications, decide, startScreening, refreshScreening, saveAmrent, removeAmrent, checkrPackage, saveCheckrPackage, removeApplication, limit, fileKind } = await import('../server/applications.js');
const { TEXT_CONSENT, OFFER_CONSENT } = await import('../server/applicationForm.js');
const { checkrMode, saveCheckrKey, removeCheckrKey, getOrder } = await import('../server/checkr.js');
const { DATA_DIR } = await import('../server/config.js');
const { saveSmsSettings, audienceOf } = await import('../server/sms.js');
const { onApplication, onDecision } = await import('../server/smsAuto.js');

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
  jail: 'no', prison: 'no', probation: 'no', parole: 'no',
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

test('the box about texts is optional: ticked, its words are kept; not ticked, nobody is texted by itself or in bulk', async () => {
  const b = await ready();
  await saveSmsSettings({ sender: 'The Gates', events: Object.fromEntries(['application_received', 'application_denied'].map((k) => [k, { on: true }])) });
  const texts = async () => (await db.prepare('SELECT application_id, event FROM sms_messages ORDER BY id').all()).map((m) => [m.application_id, m.event]);
  const no = await one(b);
  assert.equal((await getApplication(no)).agreed.texts, null);
  const r = await send({ answers: { ...good(b), phone: '409-555-0199' }, consents: { ...ALL, texts: true, offers: true } });
  assert.equal(r.status, 200, r.body.error);
  const yes = (await listApplications())[0].id;
  const { agreed } = await getApplication(yes);
  const own = (words) => words.replace('The Gates at Sour Lake (Houston Commercial Investments LLC)', 'Tower (A)'); // the property's own name is in them
  assert.deepEqual([agreed.texts, agreed.offers], [own(TEXT_CONSENT), own(OFFER_CONSENT)]);
  await onApplication('APP-00001');
  await onApplication('APP-00002');
  assert.deepEqual(await texts(), [[yes, 'application_received']], 'only the one who ticked it');
  assert.deepEqual((await audienceOf({ type: 'applicants' })).map((p) => [p.application_id, p.skip]), [[yes, null], [no, 'Has not agreed to texts']]);
  // One sent in before the box was there was never asked, so it counts as no.
  await db.prepare("UPDATE lease_applications SET agreed = '{\"owner\":\"GSL Homes LLC\"}' WHERE id = ?").run(yes);
  assert.equal((await audienceOf({ type: 'applicants' }))[0].skip, 'Has not agreed to texts');
  await onDecision({ ...(await getApplication(no)), status: 'denied' });
  assert.equal((await texts()).length, 1);
});

test('the phone is optional, and asked for only by somebody who wants texts', async () => {
  const b = await ready();
  const { phone, ...answers } = good(b);
  assert.ok(phone);
  for (const box of ['texts', 'offers']) {
    const refused = await send({ answers, consents: { ...ALL, [box]: true } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /add your cell phone/);
  }
  const r = await send({ answers });
  assert.equal(r.status, 200, r.body.error);
  const a = (await listApplications())[0];
  assert.ok(!a.phone);
  assert.equal((await decide(a.id, { decision: 'approved' }, null)).status, 'approved', 'the prospect it becomes has their email');
});

test('refuses missing answers, agreements, signature or files, and a file that is not what it says', async () => {
  const b = await ready();
  const answers = good(b);
  for (const [what, said] of [
    [{ answers: { ...answers, birth_date: '' } }, /Date of birth/], [{ answers: { ...answers, birth_date: '2020-01-01' } }, /18 or older/], [{ answers: { ...answers, has_co: 'yes' } }, /Co-applicants/],
    [{ answers: { ...answers, jail: '' } }, /county jail\?: please answer/], [{ answers: { ...answers, parole: undefined } }, /on parole\?: please answer/],
    ...['jail', 'prison', 'probation', 'parole'].map((k) => [{ answers: { ...answers, [k]: 'yes', [`${k}_why`]: ' ' } }, /who, why, where and when\?.*please answer/]),
    [{ answers, consents: { criteria: true } }, /agreement/], [{ answers, signature: ' ' }, /sign/], [{ answers, files: [['photo_id', PDF, 'id.pdf']] }, /Proof of income/],
    [{ answers, files: [['photo_id', Buffer.from('<html>'), 'id.pdf'], ['income', PDF, 'p.pdf']] }, /PDF or a photo/],
  ]) { const r = await send(what); assert.equal(r.status, 400); assert.match(r.body.error, said); }
  assert.equal((await listApplications()).length, 0);
  assert.equal(fileKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
});

test('jail, prison, probation and parole are each asked, and a yes says why', async () => {
  const b = await ready();
  const said = { jail: 'yes', jail_why: 'Me. Unpaid tickets, Jefferson County, 2019. Dropped.', probation: 'yes', probation_why: 'Me. Bad check, Beaumont, 2015. Finished in 2016.' };
  let r = await send({ answers: { ...good(b), ...said, prison_why: 'left over from a yes that was changed' } });
  assert.equal(r.status, 200, r.body.error);
  let { answers } = await getApplication((await listApplications())[0].id);
  assert.deepEqual([answers.jail, answers.jail_why, answers.prison, answers.prison_why, answers.probation, answers.probation_why, answers.parole], ['yes', said.jail_why, 'no', undefined, 'yes', said.probation_why, 'no']);
  const { jail, prison, probation, parole, ...before } = good(b); // a page opened before the questions were added
  r = await send({ answers: { ...before, email: 'older@example.com' } });
  assert.equal(r.status, 200, r.body.error);
  ({ answers } = await getApplication((await listApplications()).find((x) => x.email === 'older@example.com').id));
  assert.ok(!('jail' in answers) && !('parole' in answers), 'kept as not asked, never as No');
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

test('a practice check can be replaced by the real one once the real key is in, and the real one is sent once', async () => {
  const b = await ready();
  const id = await one(b);
  await startScreening(id);
  assert.deepEqual([(await getApplication(id)).screening.live, (await getApplication(id)).screening.replace], [false, false]);
  await assert.rejects(startScreening(id), /already sent/, 'nothing to replace it with yet');
  await saveCheckrKey('ckr_sk_live_abcdefgh12345678');
  try {
    assert.equal((await getApplication(id)).screening.replace, true);
    failNext = true;
    await assert.rejects(startScreening(id), /bad address/);
    const s = (await startScreening(id)).screening;
    assert.deepEqual([s.live, s.replace], [true, false]);
    assert.notEqual(asked[1].key, asked[0].key);
    assert.equal(asked[2].key, asked[1].key, 'trying again is the same order, so nobody is asked to pay twice');
    await assert.rejects(startScreening(id), /already sent/);
    assert.equal(asked.length, 3);
  } finally { removeCheckrKey(); }
});

const SAID = { credit_report: 'clear', criminal_history: 'clear', eviction_history: 'consider', identity: 'none' };
test("AmRent: what its report says is typed in, shown like a check, and Checkr is never asked", async () => {
  const b = await ready();
  const id = await one(b);
  const by = await makeUser('Sara');
  assert.equal((await getApplication(id)).amrent, null);
  const a = await saveAmrent(id, { checks: SAID, score: '655', ref: ' 123456 ' }, by);
  assert.deepEqual([a.amrent.score, a.amrent.ref, a.amrent.by_name, a.amrent.live, a.amrent.status, a.screening, a.status], [655, '123456', 'Sara', true, 'completed', null, 'new']);
  assert.deepEqual(a.amrent.checks.map((c) => [c.key, c.status]), [['credit_report', 'clear'], ['criminal_history', 'clear'], ['eviction_history', 'consider'], ['identity', null]]);
  assert.equal((await listApplications())[0].amrent.score, 655, 'the list says it too');
  assert.equal((await saveAmrent(id, { checks: { ...SAID, eviction_history: 'clear', identity: 'clear' }, score: '' }, by)).amrent.score, null, 'typed again, it is replaced');
  assert.equal((await removeAmrent(id)).amrent, null);
  assert.equal(asked.length, 0);
});

test('AmRent: a part left out, a wrong score or a Social Security number is refused, and nothing is kept', async () => {
  const b = await ready();
  const id = await one(b);
  await assert.rejects(saveAmrent(id, {}), /Credit report: choose/);
  await assert.rejects(saveAmrent(id, { checks: { ...SAID, identity: 'fine' } }), /Identity check: choose/);
  await assert.rejects(saveAmrent(id, { checks: Object.fromEntries(Object.keys(SAID).map((k) => [k, 'none'])) }), /at least one/);
  for (const score of ['299', '851', '6x0', '700.5']) await assert.rejects(saveAmrent(id, { checks: SAID, score }), /300 to 850/);
  for (const ref of ['111-22-3333', '111223333', '<b>1</b>']) await assert.rejects(saveAmrent(id, { checks: SAID, ref }), /Social Security/);
  assert.equal((await getApplication(id)).amrent, null);
  await assert.rejects(saveAmrent(999999, { checks: SAID }), /not found/i);
});

test('AmRent beside Checkr: each keeps its own results', async () => {
  const b = await ready();
  const id = await one(b);
  await startScreening(id);
  await saveAmrent(id, { checks: SAID, score: 700 });
  const a = await getApplication(id);
  assert.deepEqual([a.screening.status, a.screening.score, a.amrent.score], ['waiting_for_applicant', null, 700]);
  await removeAmrent(id);
  assert.equal((await getApplication(id)).screening.status, 'waiting_for_applicant');
});

test('the Checkr package: the usual one asks for everything, the smaller one leaves the income check out, and a sent check keeps its own', async () => {
  const b = await ready();
  assert.equal(await checkrPackage(), 'complete');
  await assert.rejects(saveCheckrPackage('starter'), /Choose one/);
  const first = await one(b);
  await startScreening(first);
  await saveCheckrPackage('essential');
  const second = (await send({ answers: good(b) }), (await listApplications()).find((x) => x.id !== first).id);
  const s = (await startScreening(second)).screening;
  assert.deepEqual(asked.map((x) => x.order.package), ['complete', 'essential']);
  assert.ok(asked[1].key.endsWith('-essential') && !asked[0].key.endsWith('-complete'));
  assert.ok(!s.checks.some((c) => c.key === 'income_verification'), 'nothing is said to be missing that was never ordered');
  assert.ok((await getApplication(first)).screening.checks.some((c) => c.key === 'income_verification'));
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
  for (const [m, p, body] of [['POST', `/${id}/decision`, { decision: 'approved' }], ['PUT', `/${id}`, { comments: 'x' }], ['PUT', '/settings', {}], ['DELETE', `/${id}`]]) assert.equal(await call(m, p, body), 403, `${m} ${p}`);
  assert.equal(asked.length, 0);
  // A property manager: Add alone sends the background check, and still changes and deletes nothing (2026-12-16).
  assert.equal(await call('POST', `/${id}/screening`), 200);
  assert.equal(asked.length, 1);
  // AmRent's results: typed in with Add, taken off only with Delete; the package is the master's.
  assert.equal(await call('POST', `/${id}/amrent`, { checks: SAID }), 200);
  assert.equal(await call('DELETE', `/${id}/amrent`), 403);
  assert.equal(await call('PUT', '/settings/package', { package: 'essential' }), 403);
  await giveActions(sara, 'edit');
  assert.equal(await call('PUT', '/settings/package', { package: 'essential' }), 403, 'the master alone');
  await setAppActions(sara, []);
  assert.equal(await call('POST', `/${id}/screening`), 403, 'someone who may only look cannot send one');
  assert.equal(await call('POST', `/${id}/amrent`, { checks: SAID }), 403);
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

test("the Checkr key: only the master, only one Checkr accepts, and never shown", async () => {
  await reset();
  removeCheckrKey();
  const master = { id: await makeUser('Boss'), role: 'master' };
  const staff = { id: await makeUser('Staff'), role: 'user' };
  await giveModules(staff.id, 'applications');
  await giveActions(staff.id, 'add', 'edit', 'delete');
  const url = `${base}/leasing/applications/settings`;
  const ask = async (method, path = '', body) => {
    const res = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const live = 'ckr_sk_live_abcdefgh12345678';
  const file = `${DATA_DIR}/checkr-key`;
  try {
    user = staff;
    assert.equal((await ask('PUT', '/checkr', { key: live })).status, 403);
    assert.equal((await ask('DELETE', '/checkr')).status, 403);
    assert.ok(!('checkr_key' in (await ask('GET')).body)); // staff are not told there is a box
    assert.equal(checkrMode(), 'test');

    user = master;
    for (const key of ['', 'hello', 'ckr_sk_live_', 'ckr_pk_live_abcdefgh12345678', `${live} ${live}`]) assert.equal((await ask('PUT', '/checkr', { key })).status, 400);
    assert.match((await ask('PUT', '/checkr', { key: 'ckr_sk_live_wrong12345678' })).body.error, /does not accept/);
    assert.equal((await ask('PUT', '/checkr', { key: 'ckr_sk_live_busy12345678' })).status, 502);
    assert.ok(!existsSync(file) && checkrMode() === 'test'); // nothing was kept

    const saved = await ask('PUT', '/checkr', { key: `  ${live}\n` });
    assert.deepEqual([saved.status, saved.body.checkr, saved.body.checkr_key], [200, 'live', true]);
    assert.ok(!readFileSync(file, 'utf8').includes('abcdefgh')); // encrypted where it is kept
    assert.ok(![JSON.stringify(saved.body), JSON.stringify((await ask('GET')).body), JSON.stringify(await db.prepare('SELECT * FROM lease_settings').all())].some((x) => x.includes('abcdefgh')));

    // An order placed in practice is still looked up with the practice key; a real one with the live key.
    await getOrder('ord_x', false); assert.equal(keys.at(-1), 'ckr_sk_test_stub');
    await getOrder('ord_x', true); assert.equal(keys.at(-1), live);

    const gone = await ask('DELETE', '/checkr');
    assert.deepEqual([gone.body.checkr, gone.body.checkr_key, existsSync(file)], ['test', false, false]);
  } finally { removeCheckrKey(); user = null; }
});

test('income is kept from the report and compared with the rent staff typed, by the rule in Settings', async () => {
  const b = await ready();
  const id = await one(b);
  await startScreening(id);
  orderStatus = 'completed';
  const clear = { status: 'clear' };
  report = { id: 'rp_2', created_at: '2026-12-16T10:00:00Z', criminal_history: clear, credit_report: clear, eviction_history: clear, sex_offender_registry: clear, global_watchlist: clear,
    income_verification: { status: 'clear', summary: { average_monthly_net_cents: 300000, average_monthly_estimated_gross_cents: 400000 }, accounts: [], income_streams: [], consider_reasons: [] } };
  let a = await refreshScreening(id);
  assert.equal(a.screening.income.label, 'Type the rent to compare');
  assert.equal((await listApplications())[0].screening.income.level, 'warn', 'the list says it too');
  assert.equal((await listApplications())[0].answers_enc, undefined, 'the answers stay out of the list');
  const office = (body) => fetch(`${base}/leasing/applications${body.path || `/${id}`}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
  user = { id: await makeUser('Boss'), role: 'master' };
  assert.equal(await office({ rent: '1000' }), 200);
  a = await refreshScreening(id);
  assert.deepEqual([a.screening.income.level, a.screening.income.notes[1]], ['good', '4 times the rent of $1,000']);
  assert.equal(await office({ path: '/settings', income_times: 5 }), 200);
  assert.equal((await refreshScreening(id)).screening.income.label, 'Under 5 times the rent');
  assert.equal(await office({ path: '/settings', income_times: 0 }), 400);
  assert.equal(await office({ path: '/settings', income_times: '' }), 200);
  assert.equal((await refreshScreening(id)).screening.income.level, 'good', 'left empty, it is 3 again');
});
