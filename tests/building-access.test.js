import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { actorContext } from '../server/activityCapture.js';
import { buildingContext, buildingGate, routeFor, limitOf, listBuildingAccess, setBuildingAccess, withLimit, WHOLE_MODULES } from '../server/buildingAccess.js';
import { moduleGate, userModules, listModuleAccess, holders } from '../server/modules.js';
import { actionGate } from '../server/actions.js';
import { encrypt } from '../server/secrets.js';
import { LABELS } from '../server/activity.js';
import { leasingRoutes, createBooking, addTenant, addService, snapshot, REQUIRED_DOCS } from '../server/leasing.js';
import { historyRoutes } from '../server/leasingHistory.js';
import { inspectionRoutes } from '../server/inspections.js';
import { workOrderRoutes, createWorkOrder } from '../server/workOrders.js';
import { archiveRoutes } from '../server/leaseArchive.js';
import { prospectRoutes, addProspect } from '../server/prospects.js';
import { waitlistRoutes } from '../server/waitlist.js';
import { applicationRoutes } from '../server/applications.js';
import { signingRoutes } from '../server/leaseSigning.js';
import { receiptRoutes } from '../server/leasingReceipt.js';
import { portalStaffRoutes } from '../server/portal.js';
import { reportRoutes } from '../server/leasingReports.js';
import { propertyRoutes, create } from '../server/properties.js';
import { planRoutes } from '../server/floorPlans.js';
import { renewalRoutes } from '../server/renewals.js';
import { expenseRoutes, createExpense, createRepeat } from '../server/expenses.js';
import { zegoRoutes } from '../server/zego.js';
import { zegoMailRoutes } from '../server/zegoMail.js';
import { tenantImportRoutes } from '../server/tenantImport.js';
import { leaseImportRoutes } from '../server/leaseImport.js';
import { alertRoutes } from '../server/leasingAlerts.js';
import { regionRoutes, todayHere } from '../server/leasingRegion.js';
import { smsRoutes } from '../server/sms.js';
import { leasingKit } from '../server/leasingKit.js';

process.env.EMAIL_KEY ||= randomBytes(32).toString('base64');
test.after(() => closeDb());

// Two properties, with one of everything in each. Whatever belongs to the other one has ZZ in
// its words, so a single look at an answer says whether anything of it got through.
const DIR = mkdtempSync(join(tmpdir(), 'limit-'));
const FILE = join(DIR, 'a.png');
writeFileSync(FILE, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const LISTS = [['Account', 'B1', 'Operating', 'Bank'], ['Account', 'E1', 'Repairs', 'Expense'], ['Vendor', 'V1', 'Plumber', null]];
const one = async (sql, ...args) => (await db.prepare(`${sql} RETURNING id`).get(...args)).id;
const today = todayHere();
const year = Number(today.slice(0, 4));

async function property(company, name, by) {
  const building = (await create('building', { name }, company)).id;
  const unit = (await create('unit', { unit_no: `${name}-1` }, building)).id;
  const spare = (await create('unit', { unit_no: `${name}-2` }, building)).id;
  const tenant = (await addTenant({ full_name: `${name} Tenant`, phone: '4095550100' }, by)).id;
  const booking = (await createBooking({ unit_id: unit, tenant_id: tenant, start_date: `${year - 1}-02-01`, end_date: `${year + 1}-12-31`, rent_amount: 900, security_deposit: 100, status: 'confirmed', source: `${name} source` }, by)).id;
  const installment = (await db.prepare('SELECT id FROM lease_installments WHERE booking_id = ? ORDER BY due_date, id LIMIT 1').get(booking)).id;
  const payment = await one('INSERT INTO lease_payments (installment_id, amount, method, received_on, reference, file_path, file_name, file_mime) VALUES (?, 50, ?, ?::date, ?, ?, ?, ?)', installment, 'cash', today, `${name} slip`, FILE, 'a.png', 'image/png');
  const doc = await one('INSERT INTO lease_documents (booking_id, title, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)', booking, `${name} paper`, FILE, 'a.png', 'image/png');
  const work = (await createWorkOrder({ unit_id: unit, detail: `${name} leak`, category: 'Plumbing', scheduled_on: `${year - 1}-01-05` }, by)).id;
  const workfile = await one('INSERT INTO lease_work_order_files (work_order_id, file_path, file_name, file_mime) VALUES (?, ?, ?, ?)', work, FILE, 'a.png', 'image/png');
  const inspection = await one('INSERT INTO prop_inspections (unit_id, booking_id, kind, inspected_on, tenant, notes) VALUES (?, ?, ?, ?::date, ?, ?)', unit, booking, 'move_in', `${year - 1}-02-01`, `${name} Tenant`, `${name} walls`);
  const photo = await one('INSERT INTO prop_inspection_photos (inspection_id, area, file_path, file_mime) VALUES (?, ?, ?, ?)', inspection, 'Kitchen', FILE, 'image/png');
  const unitphoto = await one('INSERT INTO prop_unit_photos (unit_id, file_path, file_mime) VALUES (?, ?, ?)', unit, FILE, 'image/png');
  const archive = await one('INSERT INTO lease_archive (unit_id, tenant_id, tenant_name, start_date, end_date, ended_how) VALUES (?, ?, ?, ?::date, ?::date, ?)', unit, tenant, `${name} Tenant`, '2020-01-01', '2020-12-31', 'moved_out');
  const oldpay = await one('INSERT INTO lease_archive_payments (archive_id, received_on, amount, method, file_path, file_name, file_mime) VALUES (?, ?::date, 10, ?, ?, ?, ?)', archive, '2020-02-01', 'cash', FILE, 'a.png', 'image/png');
  const oldwork = await one('INSERT INTO lease_archive_work_orders (archive_id, reported_on, detail) VALUES (?, ?::date, ?)', archive, '2020-02-01', `${name} old leak`);
  const oldfile = await one('INSERT INTO lease_archive_files (archive_id, title, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)', archive, `${name} old paper`, FILE, 'a.png', 'image/png');
  const log = await one('INSERT INTO lease_tenant_log (tenant_id, booking_id, kind, happened_on, detail) VALUES (?, ?, ?, ?::date, ?)', tenant, booking, 'complaint', today, `${name} noise`);
  const logfile = await one('INSERT INTO lease_tenant_log_files (log_id, file_path, file_name, file_mime) VALUES (?, ?, ?, ?)', log, FILE, 'a.png', 'image/png');
  const prospect = (await addProspect({ full_name: `${name} Prospect`, phone: '4095550101', building_id: building, follow_up: today }, by)).id;
  const application = await one('INSERT INTO lease_applications (submit_key, full_name, building_id, answers_enc, agreed, signature) VALUES (?, ?, ?, ?, ?, ?)', randomUUID(), `${name} Applicant`, building, encrypt('{}'), '{}', 'x');
  const appfile = await one('INSERT INTO lease_application_files (application_id, kind, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)', application, 'id', FILE, 'a.png', 'image/png');
  const service = (await addService({ name: `${name} parking`, amount: 20, building_id: building }, by)).id;
  const bill = (extra) => ({ paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo: `${name} bill`, lines: [{ account_list_id: 'E1', amount: 40 }], ...extra });
  const expense = (await createExpense(bill({ building_id: building }), null, by)).id;
  await db.prepare('UPDATE expenses SET file_path = ?, file_name = ?, file_mime = ? WHERE id = ?').run(FILE, 'a.png', 'image/png', expense);
  const repeat = (await createRepeat({ vendor_name: 'Plumber', pay_from: 'B1', account_list_id: 'E1', amount: 5, day: 5, memo: `${name} monthly`, building_id: building }, by)).id;
  await db.prepare('INSERT INTO prop_documents (building_id, title, expiry_date) VALUES (?, ?, ?::date)').run(building, `${name} insurance`, `${year - 1}-01-01`);
  return { building, unit, spare, tenant, booking, installment, payment, doc, work, workfile, inspection, photo, unitphoto, archive, oldpay, oldwork, oldfile, log, logfile, prospect, application, appfile, service, expense, repeat };
}

async function seed({ whole = false, actions = ['add', 'edit', 'delete'] } = {}) {
  await reset();
  const master = { id: await makeUser('Boss'), role: 'master' };
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(master.id);
  for (const [kind, id, name, type] of LISTS) await db.prepare('INSERT INTO qb_lists (kind, list_id, name, full_name, type) VALUES (?, ?, ?, ?, ?)').run(kind, id, name, name, type);
  const company = (await create('company', { name: 'Gates Co' })).id;
  const otherCompany = (await create('company', { name: 'ZZ Co' })).id;
  const mine = await property(company, 'Gates', master.id);
  const other = await property(otherCompany, 'ZZ', master.id);
  const general = (await createExpense({ paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo: 'General bill', lines: [{ account_list_id: 'E1', amount: 7 }] }, null, master.id)).id;
  const anyone = (await addProspect({ full_name: 'Anywhere Prospect', phone: '4095550102' }, master.id)).id;
  const manager = { id: await makeUser('Manager'), role: 'user' };
  await giveModules(manager.id, 'overview', 'leasing', 'tenants', 'prospects', 'applications', 'workorders', 'reports', 'alerts', 'properties', 'sources', 'accounts', ...WHOLE_MODULES);
  await giveActions(manager.id, ...actions);
  await setBuildingAccess(manager.id, { limited: true, building_ids: [mine.building], whole });
  return { master, manager, mine, other, general, anyone, company, otherCompany };
}

// ---------- the app as index.js puts it together ----------

const MOUNTS = [['/properties/renewals', renewalRoutes], ['/properties', planRoutes], ['/properties', propertyRoutes], ['/leasing/reports', reportRoutes],
  ['/leasing/alerts', alertRoutes], ['/leasing/region', regionRoutes], ['/leasing/payments', receiptRoutes], ['/leasing', inspectionRoutes], ['/leasing', historyRoutes],
  ['/leasing', workOrderRoutes], ['/leasing', archiveRoutes], ['/leasing', waitlistRoutes], ['/leasing', prospectRoutes], ['/leasing', portalStaffRoutes], ['/leasing', signingRoutes], ['/leasing', smsRoutes],
  ['/leasing', applicationRoutes], ['/leasing/tenants/import', tenantImportRoutes], ['/leasing/bookings/import', leaseImportRoutes], ['/leasing', leasingRoutes],
  ['/accounts/zego', zegoRoutes], ['/accounts/zego', zegoMailRoutes], ['/accounts', expenseRoutes]];
let caller = { id: 0, role: 'user' };
const app = express();
app.use(express.json());
app.use('/api', (req, res, next) => { req.user = caller; next(); });
for (const step of [actorContext, buildingContext, moduleGate, actionGate, buildingGate]) app.use('/api', step);
for (const [at, router] of MOUNTS) app.use(`/api${at}`, router);
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
test.after(() => new Promise((ok) => server.close(ok)));
const call = async (method, path, body) => {
  const form = body instanceof FormData;
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: form || !body ? {} : { 'content-type': 'application/json' }, body: form ? body : body && JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, text, json };
};

// What each address of one record is, for a property's own ids.
const READS = (p) => [`/leasing/bookings/${p.booking}`, `/leasing/bookings/${p.booking}/docs`, `/leasing/bookings/${p.booking}/history`, `/leasing/bookings/${p.booking}/deposit`,
  `/leasing/bookings/${p.booking}/payments`, `/leasing/bookings/${p.booking}/ledger`, `/leasing/bookings/${p.booking}/previous`, `/leasing/bookings/${p.booking}/signing`,
  `/leasing/payments/${p.payment}/file`, `/leasing/docs/${p.doc}/file`, `/leasing/alerts/reminder/${p.installment}`,
  `/leasing/units/${p.unit}/inspections`, `/leasing/inspection-photos/${p.photo}`, `/leasing/tenants/${p.tenant}/history`, `/leasing/log/files/${p.logfile}/file`,
  `/leasing/work-orders/${p.work}`, `/leasing/work-orders/files/${p.workfile}/file`, `/leasing/work-orders/link?unit_id=${p.unit}`,
  `/leasing/applications/${p.application}`, `/leasing/applications/files/${p.appfile}`, `/leasing/reports/statement?tenant_id=${p.tenant}`,
  `/leasing/available?building_id=${p.building}&start=${today}&end=${today}`, `/leasing/bookings?unit_id=${p.unit}`,
  `/properties/buildings/${p.building}`, `/properties/unit-photos/${p.unitphoto}`, `/accounts/expenses/${p.expense}`, `/accounts/expenses/${p.expense}/file`];
const LISTS_OF = ['/leasing/bookings', '/leasing/tenants', '/leasing/services', '/leasing/overview', '/leasing/alerts', '/leasing/work-orders', '/leasing/work-orders/units', '/leasing/prospects',
  '/leasing/applications', '/leasing/reports/daily', '/leasing/reports/rent-roll', '/leasing/reports/aging', '/leasing/reports/former', '/leasing/reports/collections',
  '/leasing/reports/expiring', '/leasing/reports/vacancy', '/properties/places', '/properties/companies', '/properties/plans', '/accounts/choices', '/accounts/expenses', '/accounts/repeats'];

test('every list of a limited person has their own property in it and nothing of the other', async () => {
  const { manager } = await seed();
  caller = manager;
  for (const path of LISTS_OF) {
    const r = await call('GET', path);
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`);
    assert.ok(!/ZZ/.test(r.text), `${path} shows the other property: ${r.text.match(/.{60}ZZ.{60}/)?.[0]}`);
    if (!/plans|former|expiring|vacancy/.test(path)) assert.match(r.text, /Gates/, `${path} still shows their own`);
  }
  assert.match((await call('GET', '/leasing/reports/vacancy')).text, /Gates-2/);
});

test('one record: their own opens, the other property’s is not found', async () => {
  const { manager, mine, other } = await seed();
  caller = manager;
  for (const path of READS(mine)) {
    const r = await call('GET', path);
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`);
  }
  for (const path of READS(other)) {
    const r = await call('GET', path);
    assert.equal(r.status, 404, `${path} answered ${r.status}`);
    assert.ok(!/ZZ/.test(r.text), path);
  }
});

test('nothing of the other property can be changed, added to, or deleted', async () => {
  const { manager, mine, other: o } = await seed();
  caller = manager;
  const tries = [
    ['PUT', `/leasing/bookings/${o.booking}`, { notes: 'x' }], ['POST', `/leasing/bookings/${o.booking}/end`, { end_date: today }], ['POST', `/leasing/bookings/${o.booking}/cancel`, { reason: 'x' }],
    ['POST', `/leasing/bookings/${o.booking}/charges`, { label: 'x', amount: 5 }], ['POST', `/leasing/bookings/${o.booking}/renew`], ['DELETE', `/leasing/bookings/${o.booking}`],
    ['DELETE', `/leasing/payments/${o.payment}`], ['DELETE', `/leasing/charges/${o.installment}`], ['DELETE', `/leasing/docs/${o.doc}`], ['POST', `/leasing/docs/${o.doc}/share`, { visible: true }],
    ['PUT', `/leasing/tenants/${o.tenant}`, { notes: 'x' }], ['DELETE', `/leasing/tenants/${o.tenant}`], ['POST', `/leasing/tenants/${o.tenant}/log`, { kind: 'complaint', detail: 'x' }],
    ['PUT', `/leasing/log/${o.log}`, { detail: 'x' }], ['DELETE', `/leasing/log/${o.log}`], ['DELETE', `/leasing/log/files/${o.logfile}`],
    ['PUT', `/leasing/work-orders/${o.work}`, { status: 'in_progress' }], ['POST', `/leasing/work-orders/${o.work}/notes`, { note: 'x' }], ['POST', `/leasing/work-orders/${o.work}/tenant-message`, { message: 'x' }],
    ['DELETE', `/leasing/work-orders/${o.work}`], ['DELETE', `/leasing/work-orders/files/${o.workfile}`], ['POST', '/leasing/work-orders', { unit_id: o.unit, detail: 'x' }],
    ['PUT', `/leasing/prospects/${o.prospect}`, { notes: 'x' }], ['DELETE', `/leasing/prospects/${o.prospect}`], ['POST', '/leasing/prospects', { full_name: 'x', phone: '4095550103', building_id: o.building }],
    ['PUT', `/leasing/prospects/${mine.prospect}`, { unit_id: o.unit }],
    ['PUT', `/leasing/applications/${o.application}`, { comments: 'x' }], ['POST', `/leasing/applications/${o.application}/decision`, { decision: 'approved' }], ['DELETE', `/leasing/applications/${o.application}`],
    ['POST', `/leasing/applications/${o.application}/screening`], ['GET', `/leasing/applications/${o.application}/report`],
    ['PUT', `/leasing/services/${o.service}`, { name: 'x' }], ['DELETE', `/leasing/services/${o.service}`], ['POST', '/leasing/services', { name: 'x', building_id: o.building }],
    ['POST', `/leasing/units/${o.unit}/inspections`, { kind: 'make_ready' }], ['PUT', `/leasing/inspections/${o.inspection}`, { notes: 'x' }], ['DELETE', `/leasing/inspections/${o.inspection}`],
    ['DELETE', `/leasing/inspection-photos/${o.photo}`], ['PUT', `/leasing/archive/${o.archive}`, {}], ['DELETE', `/leasing/archive/${o.archive}`], ['POST', '/leasing/archive', { unit_id: o.unit }],
    ['DELETE', `/leasing/archive/payments/${o.oldpay}`], ['DELETE', `/leasing/archive/work-orders/${o.oldwork}`], ['DELETE', `/leasing/archive/files/${o.oldfile}`],
    ['POST', '/leasing/sms/send', { tenant_id: o.tenant, body: 'x' }], ['GET', `/leasing/sms/tenant/${o.tenant}`],
    ['PUT', `/properties/buildings/${o.building}`, { name: 'x' }], ['DELETE', `/properties/buildings/${o.building}`], ['POST', `/properties/buildings/${o.building}/units`, { unit_no: 'x' }],
    ['PUT', `/properties/units/${o.unit}`, { unit_no: 'x' }], ['DELETE', `/properties/units/${o.spare}`], ['DELETE', `/properties/unit-photos/${o.unitphoto}`],
    ['DELETE', `/accounts/expenses/${o.expense}`], ['PUT', `/accounts/repeats/${o.repeat}`, {}], ['DELETE', `/accounts/repeats/${o.repeat}`],
    ['POST', '/accounts/repeats', { vendor_name: 'x', building_id: o.building }], ['GET', `/leasing/payments/${o.payment}/receipt`],
  ];
  for (const [method, path, body] of tries) {
    const r = await call(method, path, body);
    // the old leases are the master's alone, for anyone (RULES in server/modules.js)
    assert.equal(r.status, path.startsWith('/leasing/archive') ? 403 : 404, `${method} ${path} answered ${r.status} ${r.text.slice(0, 150)}`);
  }
  // Written as a list, as text, or in another spelling, an id is still the same id.
  for (const [method, path, body] of [['POST', '/leasing/work-orders', { unit_id: [o.unit], detail: 'x' }], ['POST', '/leasing/work-orders', { unit_id: ` ${o.unit} `, detail: 'x' }],
    ['GET', `/LEASING/Work-Orders/${o.work}`], ['GET', `/leasing/work-orders/${o.work}/`], ['GET', `/leasing/work-orders/%3${String(o.work)[0]}${String(o.work).slice(1)}`], ['GET', `/leasing/work-orders/0x${o.work.toString(16)}`]]) {
    assert.equal((await call(method, path, body)).status, 404, `${method} ${path}`);
  }
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM lease_work_orders WHERE detail = 'x'").get()).n, 0);
});

test('their own property works as before', async () => {
  const { manager, mine } = await seed();
  caller = manager;
  const made = await call('POST', '/leasing/work-orders', { unit_id: mine.unit, detail: 'Dripping tap' });
  assert.equal(made.status, 200, made.text);
  assert.equal((await call('PUT', `/leasing/work-orders/${made.json.id}`, { assigned_to: 'Joe' })).status, 200);
  assert.equal((await call('POST', '/leasing/prospects', { full_name: 'New', phone: '4095550104', building_id: mine.building })).status, 200);
  const mineToo = await call('POST', '/leasing/prospects', { full_name: 'No building yet', phone: '4095550105' });
  assert.equal(mineToo.status, 200, mineToo.text);
  assert.equal((await call('PUT', `/leasing/prospects/${mineToo.json.id}`, { notes: 'x' })).status, 200, 'what they added themselves stays theirs');
  const t = await call('POST', '/leasing/tenants', { full_name: 'New Tenant' });
  assert.equal(t.status, 200, t.text);
  assert.match((await call('GET', '/leasing/tenants')).text, /New Tenant/);
  assert.equal((await call('PUT', `/leasing/bookings/${mine.booking}`, { notes: 'called' })).status, 200);
});

test('a form with a file is limited too', async () => {
  const { manager, mine, other } = await seed();
  caller = manager;
  const bill = (building_id) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', building_id, lines: JSON.stringify([{ account_list_id: 'E1', amount: 12 }]) })) f.append(k, String(v));
    f.append('file', new Blob([Buffer.alloc(200_000, 1)], { type: 'image/png' }), 'receipt.png');
    return f;
  };
  assert.equal((await call('POST', '/accounts/expenses', bill(other.building))).status, 404);
  const ok = await call('POST', '/accounts/expenses', bill(mine.building));
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await call('PUT', `/accounts/expenses/${ok.json.id}`, bill(other.building))).status, 404, 'nor moved to the other property');
  assert.equal((await call('PUT', `/accounts/expenses/${other.expense}`, bill(mine.building))).status, 404, 'nor the other property’s taken over');
  const lease = (ids) => {
    const f = new FormData();
    f.append('booking', JSON.stringify({ start_date: `${year + 3}-01-01`, end_date: `${year + 3}-12-31`, rent_amount: 900, ...ids }));
    for (const [name] of REQUIRED_DOCS) f.append(name, new Blob([Buffer.alloc(90_000, 1)], { type: 'image/png' }), 'a.png');
    return f;
  };
  const before = (await db.prepare('SELECT count(*)::int AS n FROM lease_bookings').get()).n;
  for (const ids of [{ unit_id: other.spare, tenant_id: mine.tenant }, { unit_id: mine.spare, tenant_id: other.tenant }, { unit_id: mine.spare, tenant_id: mine.tenant, prospect_id: other.prospect }]) {
    const r = await call('POST', '/leasing/bookings', lease(ids));
    assert.ok([400, 404].includes(r.status) && !/ZZ/.test(r.text), `${JSON.stringify(ids)} answered ${r.status} ${r.text.slice(0, 120)}`);
  }
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_bookings').get()).n, before);
  const fine = await call('POST', '/leasing/bookings', lease({ unit_id: mine.spare, tenant_id: mine.tenant }));
  assert.equal(fine.status, 200, fine.text);
});

test('what has no property: shown when the master says so, or when they added it themselves', async () => {
  const off = await seed({ whole: false });
  caller = off.manager;
  assert.ok(!/General bill/.test((await call('GET', '/accounts/expenses')).text));
  assert.equal((await call('GET', `/accounts/expenses/${off.general}`)).status, 404);
  assert.ok(!/Anywhere/.test((await call('GET', '/leasing/prospects')).text));
  const own = await call('POST', '/accounts/expenses', { paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo: 'My own bill', lines: [{ account_list_id: 'E1', amount: 3 }] });
  assert.equal(own.status, 200, own.text);
  assert.match((await call('GET', '/accounts/expenses')).text, /My own bill/);

  const on = await seed({ whole: true });
  caller = on.manager;
  const list = await call('GET', '/accounts/expenses');
  assert.match(list.text, /General bill/);
  assert.ok(!/ZZ/.test(list.text));
  assert.equal((await call('GET', `/accounts/expenses/${on.general}`)).status, 200);
  assert.match((await call('GET', '/leasing/prospects')).text, /Anywhere/);
  for (const path of LISTS_OF) assert.ok(!/ZZ/.test((await call('GET', path)).text), path);
});

test('parts that show every property are closed, and come back when the limit is taken off', async () => {
  const { manager, mine } = await seed();
  caller = manager;
  assert.ok(WHOLE_MODULES.every((k) => !['leasing', 'workorders', 'accounts'].includes(k)));
  assert.deepEqual((await userModules(manager)).filter((k) => WHOLE_MODULES.includes(k)), []);
  const shown = (await listModuleAccess(manager.id)).modules.filter((m) => WHOLE_MODULES.includes(m.key));
  assert.ok(shown.every((m) => m.on && m.closed), 'the ticks are kept, and marked off');
  assert.ok(!(await holders('sms')).has(manager.id));
  assert.ok((await holders('workorders')).has(manager.id));
  for (const [method, path, body] of [['GET', '/leasing/sms/threads'], ['POST', '/leasing/sms/bulk', {}], ['GET', '/leasing/portal/accounts'], ['GET', '/properties/documents'], ['GET', '/properties/renewals'],
    ['GET', '/accounts/zego/payouts'], ['PUT', '/leasing/applications/settings', {}], ['POST', '/properties/companies', { name: 'x' }], ['GET', '/leasing/tenants/import/read/1'],
    ['POST', '/leasing/services', { name: 'For all' }], ['POST', '/leasing/sms/send', { phone: '4095550100', body: 'x' }], ['PUT', `/properties/companies/${1}`, { name: 'x' }]]) {
    assert.equal((await call(method, path, body)).status, 403, `${method} ${path}`);
  }
  await setBuildingAccess(manager.id, { limited: false });
  assert.equal(await limitOf(manager), null);
  assert.ok((await userModules(manager)).includes('sms'));
  assert.match((await call('GET', '/leasing/work-orders')).text, /ZZ leak/);
  assert.ok(mine.building);
});

test('with no building ticked they see none, and the master is never limited', async () => {
  const { master, manager, mine, other } = await seed();
  await setBuildingAccess(manager.id, { limited: true, building_ids: [], whole: false });
  caller = manager;
  assert.deepEqual((await call('GET', '/leasing/work-orders')).json.work_orders, []);
  assert.deepEqual((await call('GET', '/leasing/bookings')).json, []);
  await assert.rejects(() => setBuildingAccess(master.id, { limited: true, building_ids: [] }), (e) => e.status === 409);
  await assert.rejects(() => setBuildingAccess(manager.id, { limited: true, building_ids: [99999] }), (e) => e.status === 400);
  await assert.rejects(() => setBuildingAccess(manager.id, {}), (e) => e.status === 400);
  const a = await setBuildingAccess(manager.id, { limited: true, building_ids: [other.building, mine.building, mine.building], whole: true });
  assert.deepEqual([a.limited, a.whole, a.buildings.map((b) => b.on)], [true, true, [true, true]]);
  assert.equal((await listBuildingAccess(master.id)).master, true);
  assert.equal(LABELS.building_limits.name, 'Property access', 'setting it shows in the Activity log by name');
  // Somebody with a row who becomes the master is not held to it.
  assert.equal(await limitOf({ id: manager.id, role: 'master' }), null);
});

test('a tenant who lived in both: theirs to open, with only their own property’s part of the story', async () => {
  const { master, manager, mine, other } = await seed();
  await createBooking({ unit_id: other.spare, tenant_id: mine.tenant, start_date: `${year - 2}-01-01`, end_date: `${year - 2}-12-31`, rent_amount: 700, status: 'confirmed', notes: 'ZZ stay' }, master.id);
  caller = manager;
  for (const path of [`/leasing/tenants/${mine.tenant}/history`, `/leasing/reports/statement?tenant_id=${mine.tenant}`, `/leasing/bookings?tenant_id=${mine.tenant}`]) {
    const r = await call('GET', path);
    assert.equal(r.status, 200, path);
    assert.ok(!/ZZ/.test(r.text), `${path}: ${r.text.match(/.{60}ZZ.{60}/)?.[0]}`);
  }
});

test('Riley looks up, adds and changes only in their own property', async () => {
  const { manager, mine, other } = await seed();
  const limit = await limitOf(manager);
  const kit = leasingKit(manager, { modules: await userModules(manager), actions: ['add', 'edit', 'delete'] });
  const ask = (name, input = {}) => withLimit(limit, () => kit.run({ id: 'x', name, input }));
  for (const [name, input] of [...['rent_roll', 'overdue', 'former_tenants_debt', 'collections', 'expiring_leases', 'vacant_units'].map((report) => ['leasing_report', { report }]),
    ...['companies', 'buildings', 'tenants', 'sources', 'bookings'].map((what) => ['leasing_list', { what }]), ['leasing_work_orders', { status: 'all' }]]) {
    const r = await ask(name, input);
    assert.ok(!r.is_error, r.content);
    if (input.what !== 'sources') assert.ok(!/ZZ/.test(r.content), `${name} ${JSON.stringify(input)}: ${r.content.slice(0, 300)}`);
  }
  const year2 = (await db.prepare("SELECT to_char(reported_on, 'YYYY') AS y FROM lease_work_orders WHERE id = ?").get(other.work)).y;
  for (const [name, input] of [['leasing_tenant_statement', { tenant: 'ZZ Tenant' }], ['leasing_tenant_history', { tenant: 'ZZ' }], ['leasing_list', { what: 'units', building: 'ZZ' }], ['leasing_report', { report: 'rent_roll', building: 'ZZ' }],
    ['leasing_free_units', { building: 'ZZ', start_date: today, end_date: today }], ['leasing_unit_inspections', { building: 'ZZ', unit_no: 'ZZ-1' }], ['leasing_add_work_order', { building: 'ZZ', unit_no: 'ZZ-1', detail: 'x' }],
    ['leasing_update_work_order', { work_order: `WO-${year2}-${String(other.work).padStart(4, '0')}`, note: 'x' }], ['leasing_change_booking', { booking: `LS-2026-${other.booking}`, notes: 'x' }],
    ['leasing_confirm_booking', { booking: `LS-2026-${other.booking}` }], ['leasing_add_company', { name: 'x' }], ['leasing_add_building', { company: 'Gates', name: 'x' }]]) {
    const r = await ask(name, input);
    assert.ok(r.is_error, `${name} was let through: ${r.content}`);
    assert.ok(!/ZZ (Tenant|leak|Co)\b/.test(r.content.replace(/"[^"]*"/g, '')), r.content);
  }
  assert.ok(!(await ask('leasing_add_work_order', { building: 'Gates', unit_no: 'Gates-1', detail: 'Riley made it' })).is_error);
  assert.ok(mine.unit);
});

test('what the app does by itself is never cut down', async () => {
  const { mine, other } = await seed();
  assert.deepEqual((await snapshot()).list.map((b) => b.id).sort(), [mine.building, other.building].sort());
});

// A route nobody gave a thought to is closed to a limited person. These are closed on purpose;
// anything else not matched in ROUTES (server/buildingAccess.js) has to be decided here.
const CLOSED = [/^\/properties\/(renewals|docs|documents)(\/|$)/, /^\/properties\/companies\/1\/docs$/, /^\/properties\/buildings\/1\/staff$/, /^\/leasing\/(portal|lease-defaults)(\/|$)/,
  /^\/leasing\/sms\/(?!send$|tenant\/)/, /^\/leasing\/alerts\/(wording|settings)$/, /^\/accounts\/zego(\/|$)/];
test('every route behind the covered paths is decided for a limited person', () => {
  const undecided = [];
  for (const [at, router] of MOUNTS) {
    for (const l of router.stack.filter((x) => x.route)) {
      const path = `${at}${l.route.path}`.replace(/:\w+/g, '1').replace(/\/$/, '');
      for (const m of Object.keys(l.route.methods).map((x) => x.toUpperCase())) {
        if (!routeFor(m, path) && !CLOSED.some((re) => re.test(path)) && !(m !== 'GET' && /^\/properties\/companies(\/1(\/(buildings|photo))?)?$/.test(path)) && !(m !== 'GET' && /^\/leasing\/sms\/templates/.test(path))) undecided.push(`${m} ${path}`);
      }
    }
  }
  assert.deepEqual(undecided, [], 'give it a line in ROUTES, or add it to CLOSED here');
});
