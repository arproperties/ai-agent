import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { reset, closeDb, db, makeUser, giveModules, giveActions } from './helpers/db.js';
import { withActor } from '../server/db.js';
import { actorContext, attachActivityTriggers } from '../server/activityCapture.js';
import { allLimits, buildingContext, buildingGate, isMine, routeFor, limitOf, listBuildingAccess, setBuildingAccess, withLimit, WHOLE_MODULES } from '../server/buildingAccess.js';
import { moduleGate, userModules, listModuleAccess, holders } from '../server/modules.js';
import { actionGate, userActions } from '../server/actions.js';
import { createUser } from '../server/admin.js';
import { encrypt } from '../server/secrets.js';
import { LABELS } from '../server/activity.js';
import { leasingRoutes, createBooking, addTenant, addService, snapshot, REQUIRED_DOCS } from '../server/leasing.js';
import { historyRoutes } from '../server/leasingHistory.js';
import { inspectionRoutes } from '../server/inspections.js';
import { workOrderRoutes, createWorkOrder } from '../server/workOrders.js';
import { archiveRoutes } from '../server/leaseArchive.js';
import { prospectRoutes, addProspect } from '../server/prospects.js';
import { waitlistRoutes } from '../server/waitlist.js';
import { calendarRoutes } from '../server/calendar.js';
import { bonusRoutes } from '../server/bonuses.js';
import { airbnbRoutes } from '../server/airbnb.js';
import { rentPriceRoutes } from '../server/rentPrices.js';
import { applicationRoutes } from '../server/applications.js';
import { signingRoutes } from '../server/leaseSigning.js';
import { receiptRoutes } from '../server/leasingReceipt.js';
import { portalStaffRoutes, home } from '../server/portal.js';
import { reportRoutes } from '../server/leasingReports.js';
import { propertyRoutes, create } from '../server/properties.js';
import { siteRoutes } from '../server/sites.js';
import { planRoutes } from '../server/floorPlans.js';
import { renewalRoutes } from '../server/renewals.js';
import { expenseRoutes, createExpense, createRepeat } from '../server/expenses.js';
import { moneyInRoutes } from '../server/moneyIn.js';
import { activityRoutes } from '../server/activity.js';
import { activityKit } from '../server/activityKit.js';
import { zegoRoutes } from '../server/zego.js';
import { zegoMailRoutes } from '../server/zegoMail.js';
import { tenantImportRoutes } from '../server/tenantImport.js';
import { leaseImportRoutes } from '../server/leaseImport.js';
import { alertRoutes } from '../server/leasingAlerts.js';
import { regionRoutes, todayHere } from '../server/leasingRegion.js';
import { smsRoutes, takeEvent } from '../server/sms.js';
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

const PHONE = { Gates: { tenant: '(409) 555-0100', prospect: '409-555-0101', applicant: '4095550109' }, ZZ: { tenant: '4095550200', prospect: '4095550201', applicant: '4095550209' } };
const e164 = (p) => `+1${p.replace(/\D/g, '')}`;
const textRow = (direction, phone, body, ids = {}) => one(`INSERT INTO sms_messages (direction, phone, body, status, kind, name, ${['tenant_id', 'booking_id', 'prospect_id', 'application_id', 'batch_id', 'created_by'].join(', ')})
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, direction, e164(phone), body, direction === 'in' ? 'received' : 'queued', direction === 'in' ? 'reply' : 'manual', body.split(' ')[0],
  ids.tenant_id ?? null, ids.booking_id ?? null, ids.prospect_id ?? null, ids.application_id ?? null, ids.batch_id ?? null, ids.created_by ?? null);

async function property(company, name, by) {
  const building = (await create('building', { name }, company)).id;
  const unit = (await create('unit', { unit_no: `${name}-1` }, building)).id;
  const spare = (await create('unit', { unit_no: `${name}-2` }, building)).id;
  const tenant = (await addTenant({ full_name: `${name} Tenant`, phone: PHONE[name].tenant }, by)).id;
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
  const prospect = (await addProspect({ full_name: `${name} Prospect`, phone: PHONE[name].prospect, building_id: building, follow_up: today }, by)).id;
  const application = await one('INSERT INTO lease_applications (submit_key, full_name, phone, building_id, answers_enc, agreed, signature) VALUES (?, ?, ?, ?, ?, ?, ?)', randomUUID(), `${name} Applicant`, PHONE[name].applicant, building, encrypt('{}'), '{}', 'x');
  const appfile = await one('INSERT INTO lease_application_files (application_id, kind, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)', application, 'id', FILE, 'a.png', 'image/png');
  const service = (await addService({ name: `${name} parking`, amount: 20, building_id: building }, by)).id;
  const bill = (extra) => ({ paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo: `${name} bill`, lines: [{ account_list_id: 'E1', amount: 40 }], ...extra });
  const expense = (await createExpense(bill({ building_id: building }), null, by)).id;
  await db.prepare('UPDATE expenses SET file_path = ?, file_name = ?, file_mime = ? WHERE id = ?').run(FILE, 'a.png', 'image/png', expense);
  const repeat = (await createRepeat({ vendor_name: 'Plumber', pay_from: 'B1', account_list_id: 'E1', amount: 5, day: 5, memo: `${name} monthly`, building_id: building }, by)).id;
  const policy = await one('INSERT INTO prop_documents (building_id, title, expiry_date, file_path, file_name, file_mime) VALUES (?, ?, ?::date, ?, ?, ?)', building, `${name} insurance`, `${year - 1}-01-01`, FILE, 'a.png', 'image/png');
  const unitpaper = await one('INSERT INTO prop_documents (unit_id, title) VALUES (?, ?)', unit, `${name} unit paper`);
  // texts: from the tenant's lease, to the tenant with no lease on it, to a prospect and an applicant, and an old one with nobody on it
  const reply = await textRow('in', PHONE[name].tenant, `${name} reply`, { tenant_id: tenant, booking_id: booking });
  const texts = [reply, await textRow('out', PHONE[name].tenant, `${name} hello`, { tenant_id: tenant }), await textRow('out', PHONE[name].prospect, `${name} tour`, { prospect_id: prospect }),
    await textRow('in', PHONE[name].applicant, `${name} applied`, { application_id: application }), await textRow('in', PHONE[name].prospect, `${name} unlinked`)];
  const batch = await one('INSERT INTO sms_batches (body, audience, label, count, created_by) VALUES (?, ?, ?, 1, ?)', `${name} news`, '{}', `${name} bulk`, by);
  texts.push(await textRow('out', PHONE[name].tenant, `${name} news`, { tenant_id: tenant, booking_id: booking, batch_id: batch, created_by: by }));
  await db.prepare("INSERT INTO sms_optouts (phone, source, note) VALUES (?, 'stop', ?)").run(e164(PHONE[name].applicant), `${name} stopped`);
  // the tenant portal: the account, the insurance, a request with its message, and a notice to the building
  await db.prepare("INSERT INTO portal_accounts (tenant_id, email, status) VALUES (?, ?, 'active')").run(tenant, `${name.toLowerCase()}@example.com`);
  await db.prepare('INSERT INTO portal_insurance (tenant_id, provider, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)').run(tenant, `${name} Mutual`, FILE, 'a.png', 'image/png');
  const request = await one("INSERT INTO portal_requests (tenant_id, booking_id, kind, subject, staff_unread) VALUES (?, ?, 'question', ?, true)", tenant, booking, `${name} question`);
  const loose = await one("INSERT INTO portal_requests (tenant_id, kind, subject, staff_unread) VALUES (?, 'question', ?, true)", tenant, `${name} other question`);
  await db.prepare('INSERT INTO portal_request_messages (request_id, from_tenant, body) VALUES (?, true, ?)').run(request, `${name} asks`);
  const notice = await one('INSERT INTO portal_announcements (title, body, building_id, created_by) VALUES (?, ?, ?, ?)', `${name} water off`, 'Tuesday', building, by);
  return { number: e164(PHONE[name].tenant), policy, unitpaper, reply, texts, batch, request, loose, notice, building, unit, spare, tenant, booking, installment, payment, doc, work, workfile, inspection, photo, unitphoto, archive, oldpay, oldwork, oldfile, log, logfile, prospect, application, appfile, service, expense, repeat };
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
  const companypaper = await one('INSERT INTO prop_documents (company_id, title) VALUES (?, ?)', company, 'Company tax letter');
  const toall = await one('INSERT INTO portal_announcements (title, body, created_by) VALUES (?, ?, ?)', 'Office closed', 'Friday', master.id);
  const manager = { id: await makeUser('Manager'), role: 'user' };
  await giveModules(manager.id, 'overview', 'leasing', 'tenants', 'prospects', 'applications', 'workorders', 'reports', 'alerts', 'properties', 'sources', 'accounts', 'sms', 'smsbulk', 'portal', 'documents', 'activity');
  await giveActions(manager.id, ...actions);
  await setBuildingAccess(manager.id, { limited: true, building_ids: [mine.building], whole });
  return { master, manager, mine, other, general, anyone, company, otherCompany, companypaper, toall };
}

// ---------- the app as index.js puts it together ----------

const MOUNTS = [['/properties/renewals', renewalRoutes], ['/properties', siteRoutes], ['/properties', planRoutes], ['/properties', propertyRoutes], ['/leasing/reports', reportRoutes],
  ['/leasing/alerts', alertRoutes], ['/leasing/region', regionRoutes], ['/leasing/payments', receiptRoutes], ['/leasing', inspectionRoutes], ['/leasing', historyRoutes],
  ['/leasing', workOrderRoutes], ['/leasing', archiveRoutes], ['/leasing', calendarRoutes], ['/leasing', bonusRoutes], ['/leasing', airbnbRoutes], ['/leasing', rentPriceRoutes], ['/leasing', waitlistRoutes], ['/leasing', prospectRoutes], ['/leasing', portalStaffRoutes], ['/leasing', signingRoutes], ['/leasing', smsRoutes],
  ['/leasing', applicationRoutes], ['/leasing/tenants/import', tenantImportRoutes], ['/leasing/bookings/import', leaseImportRoutes], ['/leasing', leasingRoutes],
  ['/accounts/zego', zegoRoutes], ['/accounts/zego', zegoMailRoutes], ['/accounts', moneyInRoutes], ['/accounts', expenseRoutes], ['/activity', activityRoutes]];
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
  `/properties/buildings/${p.building}`, `/properties/unit-photos/${p.unitphoto}`,
  `/leasing/sms/tenant/${p.tenant}`, `/leasing/sms/thread?phone=${encodeURIComponent(p === undefined ? '' : p.number)}`, `/leasing/portal/accounts/${p.tenant}`, `/leasing/portal/accounts/${p.tenant}/insurance`,
  `/leasing/portal/requests/${p.request}`, `/leasing/portal/requests/${p.loose}`, `/properties/documents/${p.policy}/history`, `/properties/docs/${p.policy}/file`, `/properties/documents/${p.unitpaper}/history`, `/accounts/expenses/${p.expense}`, `/accounts/expenses/${p.expense}/file`];
const LISTS_OF = ['/leasing/bookings', '/leasing/tenants', '/leasing/services', '/leasing/overview', '/leasing/alerts', '/leasing/work-orders', '/leasing/work-orders/units', '/leasing/prospects',
  '/leasing/applications', '/leasing/reports/daily', '/leasing/reports/rent-roll', '/leasing/reports/delinquency', '/leasing/reports/aging', '/leasing/reports/expenses?from=2020-01-01', '/leasing/reports/work-orders', '/leasing/reports/former', '/leasing/reports/collections',
  '/leasing/reports/expiring', '/leasing/reports/vacancy', '/properties/places', '/properties/companies', '/properties/plans', '/accounts/choices', '/accounts/expenses', '/accounts/repeats', '/accounts/payments', '/accounts/deposits',
  '/leasing/sms/threads', '/leasing/sms/sent', '/leasing/sms/people', '/leasing/sms/bulk', '/leasing/sms/optouts', '/leasing/portal/accounts', '/leasing/portal/requests', '/leasing/portal/places',
  '/leasing/portal/announcements', '/properties/documents', '/properties/docs', '/activity'];

test('every list of a limited person has their own property in it and nothing of the other', async () => {
  const { manager } = await seed();
  caller = manager;
  for (const path of LISTS_OF) {
    const r = await call('GET', path);
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`);
    assert.ok(!/ZZ/.test(r.text), `${path} shows the other property: ${r.text.match(/.{60}ZZ.{60}/)?.[0]}`);
    if (!/plans|former|expiring|vacancy|activity/.test(path)) assert.match(r.text, /Gates/, `${path} still shows their own`);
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
    ['POST', `/leasing/applications/${o.application}/amrent`, {}], ['DELETE', `/leasing/applications/${o.application}/amrent`],
    ['PUT', `/leasing/services/${o.service}`, { name: 'x' }], ['DELETE', `/leasing/services/${o.service}`], ['POST', '/leasing/services', { name: 'x', building_id: o.building }],
    ['POST', `/leasing/units/${o.unit}/inspections`, { kind: 'make_ready' }], ['PUT', `/leasing/inspections/${o.inspection}`, { notes: 'x' }], ['DELETE', `/leasing/inspections/${o.inspection}`],
    ['DELETE', `/leasing/inspection-photos/${o.photo}`], ['PUT', `/leasing/archive/${o.archive}`, {}], ['DELETE', `/leasing/archive/${o.archive}`], ['POST', '/leasing/archive', { unit_id: o.unit }],
    ['DELETE', `/leasing/archive/payments/${o.oldpay}`], ['DELETE', `/leasing/archive/work-orders/${o.oldwork}`], ['DELETE', `/leasing/archive/files/${o.oldfile}`],
    ['POST', '/leasing/sms/send', { tenant_id: o.tenant, body: 'x' }], ['GET', `/leasing/sms/tenant/${o.tenant}`],
    ['POST', '/leasing/sms/thread/ai', { phone: o.number, ai: true }],
    ['POST', '/leasing/sms/send', { phone: o.number, body: 'x' }], ['POST', '/leasing/sms/send', { phone: o.number, tenant_id: mine.tenant, body: 'x' }], // nor under the name of one of theirs
    ['POST', `/leasing/sms/messages/${o.texts[1]}/cancel`], ['POST', `/leasing/sms/bulk/${o.batch}/cancel`], ['POST', '/leasing/sms/optouts', { phone: o.number }], ['DELETE', '/leasing/sms/optouts/+14095550209'],
    ['POST', `/leasing/portal/accounts/${o.tenant}/invite`, { email: 'x@example.com' }], ['POST', `/leasing/portal/accounts/${o.tenant}/invite/text`, {}], ['POST', `/leasing/portal/accounts/${o.tenant}/access`, { on: false }],
    ['POST', `/leasing/portal/requests/${o.request}/reply`, { message: 'x' }], ['POST', `/leasing/portal/requests/${o.request}/status`, { status: 'closed' }], ['POST', `/leasing/portal/requests/${o.loose}/reply`, { message: 'x' }],
    ['POST', '/leasing/portal/announcements', { title: 'x', body: 'x', building_id: o.building }], ['POST', '/leasing/portal/announcements', { title: 'x', body: 'x', booking_id: o.booking }],
    ['DELETE', `/leasing/portal/announcements/${o.notice}`], ['DELETE', `/properties/docs/${o.policy}`], ['PUT', `/properties/docs/${o.policy}`, { title: 'x' }],
    ['POST', '/properties/documents', { title: 'x', building_id: o.building }], ['POST', '/properties/documents', { title: 'x', unit_id: o.unit }],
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
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM sms_messages WHERE body = 'x'").get()).n, 0);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM sms_messages WHERE status = 'cancelled'").get()).n, 0);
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
  const soon = await call('POST', '/leasing/bookings', lease({ unit_id: mine.spare, tenant_id: mine.tenant }));
  assert.deepEqual([soon.status, /has not been inspected/.test(soon.text)], [409, true], 'the unit is inspected first');
  assert.equal((await call('POST', `/leasing/units/${other.spare}/inspections`, { kind: 'move_in' })).status, 404, 'and not the other property’s');
  assert.equal((await call('POST', `/leasing/units/${mine.spare}/inspections`, { kind: 'move_in', items: [{ area: 'Kitchen', condition: 'good' }] })).status, 200);
  const fine = await call('POST', '/leasing/bookings', lease({ unit_id: mine.spare, tenant_id: mine.tenant }));
  assert.equal(fine.status, 200, fine.text);
});

test('the calendar, Airbnb, inspections, bonuses, prices and properties: their own property’s alone, and all of them for a higher manager', async () => {
  const { master, manager, mine, other } = await seed();
  await giveModules(manager.id, 'calendar', 'airbnb', 'bonuses');
  const higher = { id: await makeUser('Higher'), role: 'user' };
  await giveModules(higher.id, 'leasing', 'prospects', 'calendar', 'airbnb', 'bonuses', 'properties');
  const day = (n) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10);
  for (const [p, name] of [[mine, 'Gates'], [other, 'ZZ']]) {
    const place = await one('INSERT INTO prop_places (name, city) VALUES (?, ?)', `${name} Apartments`, `${name} City`);
    await db.prepare('UPDATE prop_buildings SET place_id = ?, signs_as = ? WHERE id = ?').run(place, `${name} Apartments`, p.building);
    const link = await one('INSERT INTO stay_links (unit_id, site, url_enc) VALUES (?, ?, ?)', p.spare, 'Airbnb', encrypt('https://example.com/x.ics'));
    await one('INSERT INTO stays (link_id, unit_id, place_id, site, uid, guest, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?::date, ?::date)', link, p.spare, place, 'Airbnb', `${name}-1`, `${name} Guest`, today, day(3));
    await one('INSERT INTO stays (place_id, site, uid, guest, start_date, end_date) VALUES (?, ?, ?, ?, ?::date, ?::date)', place, 'Vrbo', `${name}-2`, `${name} ZZ no unit yet`, today, day(2));
    await one('INSERT INTO calendar_notes (title, on_date, building_id, created_by) VALUES (?, ?::date, ?, ?)', `${name} painter`, today, p.building, master.id);
    await db.prepare('INSERT INTO airbnb_units (unit_id, name, cleaner, on_since, share_token) VALUES (?, ?, ?, ?::date, ?)').run(p.spare, `${name} suite`, `${name} cleaner`, day(-30), randomUUID());
    await one('INSERT INTO airbnb_cleanings (unit_id, due_on, dirty_at, cleaned_at, cleaner) VALUES (?, ?::date, ?, ?, ?)', p.spare, day(-5), Date.now() - 5 * 86_400_000, Date.now() - 4 * 86_400_000, `${name} cleaner`);
  }
  const screens = [`/leasing/calendar?from=${day(-2)}&to=${day(10)}`, '/leasing/calendar/links', '/leasing/airbnb', `/leasing/airbnb/cleanings?from=${day(-30)}&to=${today}`, '/leasing/inspections', '/leasing/bonuses', '/leasing/bonuses/report',
    '/leasing/prices', '/properties/sites', '/leasing/places'];
  for (const path of screens) {
    caller = manager;
    const r = await call('GET', path);
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`);
    assert.ok(!/ZZ/.test(r.text), `${path} shows the other property: ${r.text.match(/.{0,60}ZZ.{0,60}/)?.[0]}`);
    assert.match(r.text, /Gates/, `${path} still shows their own`);
    caller = higher;
    const all = await call('GET', path);
    assert.ok(/Gates/.test(all.text) && /ZZ/.test(all.text), `${path}: a higher manager sees both`);
  }
});

test('a new account sees nothing until it is given a property, a property manager only theirs, a higher manager every one', async () => {
  const { master, mine, other } = await seed();
  const make = async (email, more) => { const u = await createUser(master, { name: 'New', email, password: 'made-up-pass-1', ...more }); return { id: u.id, role: 'user' }; };
  const leases = async (who) => { caller = who; return call('GET', '/leasing/bookings'); };

  const bare = await make('a@example.com', {});
  assert.deepEqual([(await limitOf(bare)).ids, (await limitOf(bare)).whole, await userModules(bare)], [[], false, ['chats']]);
  await giveModules(bare.id, 'leasing'); // a screen alone shows no property
  assert.deepEqual((await leases(bare)).json, []);

  const manager = await make('b@example.com', { works: 'manager', building_ids: [mine.building] });
  for (const k of ['calendar', 'airbnb', 'leasing', 'workorders', 'portal', 'sms']) assert.ok((await userModules(manager)).includes(k), k);
  assert.deepEqual(await userActions(manager), ['add'], 'they add, and cannot edit or delete');
  assert.ok(/Gates/.test((await leases(manager)).text) && !/ZZ/.test((await leases(manager)).text));

  const higher = await make('c@example.com', { works: 'higher', building_ids: [mine.building] });
  assert.equal(await limitOf(higher), null);
  assert.ok((await userModules(higher)).includes('calendar') && !(await userModules(higher)).includes('smsbulk'));
  assert.ok(/Gates/.test((await leases(higher)).text) && /ZZ/.test((await leases(higher)).text));

  for (const [more, says] of [[{ works: 'manager' }, /Choose the property/], [{ works: 'manager', building_ids: [99999] }, /no longer there/], [{ works: 'boss' }, /Choose what they are/]]) {
    await assert.rejects(make('d@example.com', more), says);
  }
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM users WHERE email = 'd@example.com'").get()).n, 0, 'nobody half made');
  assert.ok(other.building);
});

test('what has no property: shown while there is no other property and the master says so, or when they added it themselves', async () => {
  const off = await seed({ whole: false });
  caller = off.manager;
  assert.ok(!/General bill/.test((await call('GET', '/accounts/expenses')).text));
  assert.equal((await call('GET', `/accounts/expenses/${off.general}`)).status, 404);
  assert.ok(!/Anywhere/.test((await call('GET', '/leasing/prospects')).text));
  const own = await call('POST', '/accounts/expenses', { paid_on: today, vendor_name: 'Plumber', pay_from: 'B1', memo: 'My own bill', lines: [{ account_list_id: 'E1', amount: 3 }] });
  assert.equal(own.status, 200, own.text);
  assert.match((await call('GET', '/accounts/expenses')).text, /My own bill/);

  // Switched on, and there is another property: it may be about that one, so it stays closed.
  const on = await seed({ whole: true });
  caller = on.manager;
  assert.equal((await listBuildingAccess(on.manager.id)).alone, false);
  assert.ok(!/General bill|ZZ/.test((await call('GET', '/accounts/expenses')).text));
  assert.equal((await call('GET', `/accounts/expenses/${on.general}`)).status, 404);
  assert.ok(!/Anywhere/.test((await call('GET', '/leasing/prospects')).text));
  for (const path of LISTS_OF) assert.ok(!/ZZ/.test((await call('GET', path)).text), path);

  // While theirs is the only one, it is theirs to see; another building of the same property changes nothing.
  await db.prepare('UPDATE prop_buildings SET place_id = ?').run(await one('INSERT INTO prop_places (name) VALUES (?)', 'Gates Apartments'));
  assert.deepEqual([(await limitOf(on.manager)).whole, (await allLimits()).get(on.manager.id).whole, (await listBuildingAccess(on.manager.id)).alone], [true, true, true]);
  assert.match((await call('GET', '/accounts/expenses')).text, /General bill/);
  assert.equal((await call('GET', `/accounts/expenses/${on.general}`)).status, 200);
  assert.match((await call('GET', '/leasing/prospects')).text, /Anywhere/);
});

test('what belongs to every property is closed, and comes back when the limit is taken off', async () => {
  const { manager, mine, company, companypaper, toall } = await seed();
  caller = manager;
  assert.deepEqual(WHOLE_MODULES, [], 'every screen can be cut down to some properties');
  const held = await userModules(manager);
  for (const k of ['sms', 'smsbulk', 'portal', 'documents', 'activity']) assert.ok(held.includes(k), k);
  assert.ok((await listModuleAccess(manager.id)).modules.every((m) => !m.closed));
  assert.ok((await holders('sms')).has(manager.id));
  assert.equal((await call('GET', '/leasing/sms/approval')).status, 403);
  for (const [method, path, body] of [['GET', '/leasing/sms/ai'], ['PUT', '/leasing/sms/ai', { place_id: 1, on: true }], ['POST', '/leasing/sms/ai/try', { place_id: 1, messages: [{ them: true, body: 'Hi' }] }]])
    assert.equal((await call(method, path, body)).status, 403, `${method} ${path}: the AI's settings are the master's`);
  for (const [method, path, body] of [['GET', '/properties/renewals'], ['GET', '/leasing/sms/settings'], ['PUT', '/leasing/sms/settings', { live: true }], ['DELETE', `/leasing/portal/announcements/${toall}`],
    ['POST', '/properties/documents', { title: 'x', company_id: company }], ['POST', `/properties/companies/${company}/docs`, { title: 'x' }], ['GET', `/properties/companies/${company}/docs`],
    ['GET', '/accounts/zego/payouts'], ['PUT', '/leasing/applications/settings', {}], ['POST', '/properties/companies', { name: 'x' }], ['GET', '/leasing/tenants/import/read/1'],
    ['POST', '/leasing/services', { name: 'For all' }], ['PUT', `/properties/companies/${1}`, { name: 'x' }]]) {
    assert.equal((await call(method, path, body)).status, 403, `${method} ${path}`);
  }
  // a company's own papers: not in the list, and one is not found
  assert.ok(!/Company tax letter/.test((await call('GET', '/properties/documents')).text + (await call('GET', '/properties/docs')).text));
  for (const path of [`/properties/documents/${companypaper}/history`, `/properties/docs/${companypaper}/file`]) assert.equal((await call('GET', path)).status, 404, path);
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

test('text messages: each thread, count and bulk send holds only their own people', async () => {
  const { master, manager, mine, other } = await seed();
  caller = manager;
  const get = async (path) => (await call('GET', path)).json;
  // theirs unread: the tenant's reply, the applicant's, and the unlinked one from their prospect's number
  assert.deepEqual([(await get('/leasing/sms/unread')).unread, (await get('/leasing/sms/overview')).unread], [3, 3]);
  assert.deepEqual((await get('/leasing/sms/threads')).map((t) => t.phone).sort(), ['+14095550100', '+14095550101', '+14095550109']);
  assert.deepEqual((await get('/leasing/sms/bulk')).map((b) => b.label), ['Gates bulk']);
  assert.equal((await call('GET', '/leasing/sms/thread?phone=%2B14095550200')).status, 404);

  // reading marks only theirs
  await call('GET', '/leasing/sms/thread?phone=%2B14095550100');
  assert.equal((await get('/leasing/sms/unread')).unread, 2);
  caller = master;
  assert.equal((await get('/leasing/sms/unread')).unread, 5, 'the other property’s are still unread');
  caller = manager;

  // who a bulk text would reach: asked for everyone, or for the other property by its ids, only theirs come back
  await db.prepare('UPDATE lease_tenants SET texts_ok = true').run();
  await db.prepare('UPDATE lease_prospects SET texts_ok = true, offers_ok = true').run();
  for (const audience of [{ type: 'all' }, { type: 'owing' }, { type: 'applicants' }, { type: 'prospects' }, { type: 'buildings', ids: [mine.building, other.building] }, { type: 'tenants', ids: [mine.tenant, other.tenant] }, { type: 'units', ids: [mine.unit, other.unit] }]) {
    const r = await call('POST', '/leasing/sms/bulk/preview', { audience });
    assert.equal(r.status, 200, r.text);
    assert.ok(/Gates/.test(r.text) && !/ZZ/.test(r.text), `${audience.type}: ${r.text.slice(0, 300)}`);
  }
  assert.deepEqual((await call('POST', '/leasing/sms/bulk/preview', { audience: { type: 'tenants', ids: [other.tenant] } })).json, []);
  const sent = await call('POST', '/leasing/sms/bulk', { audience: { type: 'all' }, body: 'Water off on Tuesday' });
  assert.equal(sent.json.count, 1, sent.text);
  assert.deepEqual((await db.prepare("SELECT phone FROM sms_messages WHERE body LIKE 'Water off%'").all()).map((m) => m.phone), ['+14095550100']);

  // a send of the master's that reached both properties is the master's
  caller = master;
  await call('POST', '/leasing/sms/bulk', { audience: { type: 'all' }, body: 'Office closed on Friday' });
  caller = manager;
  assert.ok(!(await get('/leasing/sms/bulk')).some((b) => /Office closed/.test(b.body)));
  assert.match((await call('GET', '/leasing/sms/thread?phone=%2B14095550100')).text, /Office closed/, 'their tenant’s own copy is in the thread');
});

test('a text from a number nobody knows, and a tenant who moved to the other property', async () => {
  const { manager, mine, other } = await seed(); // whole off
  const limit = await limitOf(manager);
  const comes = async (phone, words) => (await takeEvent({ data: { event_type: 'message.received', payload: { id: words, from: { phone_number: phone }, text: words } } })).id;
  caller = manager;
  const plumber = await comes('+14095550999', 'Who is this?');
  assert.equal(await isMine('text', plumber, limit), false);
  assert.ok(!/Who is this/.test((await call('GET', '/leasing/sms/threads')).text));
  const wrote = await call('POST', '/leasing/sms/send', { phone: '409-555-0999', body: 'When can you come?' });
  assert.equal(wrote.status, 200, wrote.text);
  assert.match((await call('GET', '/leasing/sms/thread?phone=%2B14095550999')).text, /Who is this/, 'once they write to it, its replies are theirs');
  await setBuildingAccess(manager.id, { limited: true, building_ids: [mine.building], whole: true });
  assert.equal(await isMine('text', await comes('+14095550998', 'Hello?'), await limitOf(manager)), false, 'it may be for the other property');
  assert.equal(await isMine('text', await comes('+14095550997', 'Hi?'), { ...(await limitOf(manager)), whole: true }), true, 'with nobody’s records shown, a stranger’s text is too');
  // who is told on their phone: the people of that property
  assert.deepEqual([await isMine('text', await comes('+14095550200', 'ZZ again'), limit), await isMine('text', await comes('+14095550100', 'Gates again'), limit)], [false, true]);

  // Their tenant's lease ends and they move to the other property: what they write now goes there.
  await db.prepare("UPDATE lease_bookings SET end_date = current_date - 10 WHERE id = ?").run(mine.booking);
  await createBooking({ unit_id: other.spare, tenant_id: mine.tenant, start_date: today, end_date: `${year + 1}-12-31`, rent_amount: 700, status: 'confirmed' }, null);
  const now = await comes('+14095550100', 'From my new home');
  assert.equal(await isMine('text', now, limit), false);
  const thread = await call('GET', '/leasing/sms/thread?phone=%2B14095550100');
  assert.ok(/Gates reply/.test(thread.text) && !/new home/.test(thread.text), thread.text);
  // and so does their portal account
  assert.equal((await call('POST', `/leasing/portal/accounts/${mine.tenant}/access`, { on: false })).status, 404);
  assert.deepEqual((await call('GET', '/leasing/portal/accounts')).json, []);
});

test('templates and the opt-out list: their own, and what the office keeps for everyone', async () => {
  const { master, manager, other } = await seed();
  const rival = { id: await makeUser('Rival'), role: 'user' };
  await giveModules(rival.id, 'sms');
  await giveActions(rival.id, 'add', 'edit', 'delete');
  await setBuildingAccess(rival.id, { limited: true, building_ids: [other.building], whole: false });
  const add = async (who, name) => { caller = who; return (await call('POST', '/leasing/sms/templates', { name, body: `${name} words` })).json.id; };
  const [office, ours, theirs] = [await add(master, 'Office'), await add(manager, 'Ours'), await add(rival, 'Theirs')];
  caller = manager;
  assert.deepEqual((await call('GET', '/leasing/sms/templates')).json.map((t) => [t.name, t.shared]), [['Office', true], ['Ours', false]]);
  for (const id of [office, theirs]) for (const [method, body] of [['PUT', { name: 'x', body: 'xxxxxx' }], ['DELETE']]) assert.equal((await call(method, `/leasing/sms/templates/${id}`, body)).status, 403);
  assert.equal((await call('PUT', `/leasing/sms/templates/${ours}`, { name: 'Ours', body: 'New words' })).status, 200);
  caller = master;
  assert.equal((await call('GET', '/leasing/sms/templates')).json.length, 3);
  caller = manager;
  assert.deepEqual((await call('GET', '/leasing/sms/optouts')).json.map((o) => o.name), ['Gates Applicant']);
  assert.equal((await call('POST', '/leasing/sms/optouts', { phone: '4095550100' })).status, 200);
  assert.equal((await call('DELETE', '/leasing/sms/optouts/%2B14095550100')).status, 200);
});

test('the tenant portal: the count, and a notice to everyone goes to their own properties', async () => {
  const { manager, mine, other, toall } = await seed();
  caller = manager;
  assert.equal((await call('GET', '/leasing/portal/summary')).json.waiting, 2);
  assert.deepEqual((await call('GET', '/leasing/portal/requests?status=open')).json.map((r) => r.subject).sort(), ['Gates other question', 'Gates question']);
  const made = await call('POST', '/leasing/portal/announcements', { title: 'Pool closed', body: 'Until May' });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual([made.json.places, made.json.shared], ['Gates', false]);
  const seen = async (p) => (await home({ tenant_id: p.tenant, full_name: 'x', email: 'x' })).announcements.map((a) => a.title).sort();
  assert.deepEqual(await seen(mine), ['Gates water off', 'Office closed', 'Pool closed']);
  assert.deepEqual(await seen(other), ['Office closed', 'ZZ water off'], 'the other property’s tenants never see it');
  const list = (await call('GET', '/leasing/portal/announcements')).json;
  assert.deepEqual(list.map((a) => [a.title, a.shared]).sort(), [['Gates water off', false], ['Office closed', true], ['Pool closed', false]]);
  assert.equal((await call('DELETE', `/leasing/portal/announcements/${toall}`)).status, 403);
  assert.equal((await call('DELETE', `/leasing/portal/announcements/${made.json.id}`)).status, 200);
  assert.equal((await call('POST', `/leasing/portal/requests/${mine.request}/reply`, { message: 'Noted' })).status, 200);
  assert.equal((await call('GET', '/leasing/portal/summary')).json.waiting, 1);
  // with no property, there is nobody to write to
  await setBuildingAccess(manager.id, { limited: true, building_ids: [], whole: false });
  assert.equal((await call('POST', '/leasing/portal/announcements', { title: 'x', body: 'x' })).status, 403);
});

test('the activity log: what was done to their property, by anyone, and nothing else', async () => {
  await attachActivityTriggers();
  const { master, manager, mine, other } = await seed();
  await withActor({ userId: master.id, via: 'screen' }, async () => {
    await db.prepare('UPDATE lease_bookings SET notes = ?').run('looked at');
    await db.prepare('UPDATE lease_tenants SET notes = ?').run('called');
    await db.prepare('UPDATE lease_payments SET reference = reference || ?').run('!');
    await db.prepare('UPDATE lease_settings SET value = value').run();
    await db.prepare('INSERT INTO todos (user_id, text) VALUES (?, ?)').run(master.id, 'Private to-do');
    await db.prepare('UPDATE lease_prospects SET building_id = ? WHERE id = ?').run(mine.building, other.prospect); // moved from there to here
  });
  await withActor({ userId: manager.id, via: 'screen' }, () => db.prepare('INSERT INTO todos (user_id, text) VALUES (?, ?)').run(manager.id, 'My own to-do'));
  const limit = await limitOf(manager);
  caller = manager;
  const r = await call('GET', '/activity');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.entries.map((e) => e.kind).sort(), ['Lease', 'Payment', 'Tenant', 'To-do'], r.text.slice(0, 600));
  assert.ok(!/ZZ|Private to-do/.test(r.text));
  assert.match(r.text, /My own to-do/);
  const kit = activityKit();
  const say = await withLimit(limit, () => kit.run({ id: 'x', name: 'activity_search', input: {} }));
  assert.ok(/Gates/.test(say.content) && !/ZZ|Private/.test(say.content), say.content);
  // money collected counts theirs alone
  await db.prepare('UPDATE lease_payments SET recorded_by = ?').run(master.id);
  const mineOnly = await withLimit(limit, () => kit.run({ id: 'x', name: 'activity_search', input: { mode: 'collected', person: 'Boss', from: today, to: today } }));
  assert.match(mineOnly.content, /recorded 1 payment /);
  caller = master;
  assert.match((await call('GET', '/activity')).text, /Private to-do/, 'the master reads it all');
});

test('a report of another screen is for who has that screen too', async () => {
  const { manager } = await seed();
  caller = manager;
  for (const name of ['expenses', 'work-orders']) assert.equal((await call('GET', `/leasing/reports/${name}`)).status, 200, name);
  await db.prepare("DELETE FROM module_access WHERE user_id = ? AND module IN ('accounts', 'workorders')").run(manager.id);
  for (const name of ['expenses', 'work-orders']) assert.equal((await call('GET', `/leasing/reports/${name}`)).status, 403, name);
  assert.equal((await call('GET', '/leasing/reports/delinquency')).status, 200);
});

// A route nobody gave a thought to is closed to a limited person. These are closed on purpose;
// anything else not matched in ROUTES (server/buildingAccess.js) has to be decided here.
const CLOSED = [/^\/properties\/renewals(\/|$)/, /^\/properties\/companies\/1\/docs$/, /^\/properties\/buildings\/1\/staff$/, /^\/leasing\/lease-defaults$/,
  /^\/leasing\/alerts\/(wording|settings)$/, /^\/accounts\/zego(\/|$)/];
test('every route behind the covered paths is decided for a limited person', () => {
  const undecided = [];
  for (const [at, router] of MOUNTS) {
    for (const l of router.stack.filter((x) => x.route)) {
      const path = `${at}${l.route.path}`.replace(/:\w+/g, '1').replace(/\/$/, '');
      for (const m of Object.keys(l.route.methods).map((x) => x.toUpperCase())) {
        if (!routeFor(m, path) && !CLOSED.some((re) => re.test(path)) && !(m !== 'GET' && /^\/properties\/companies(\/1(\/(buildings|photo))?)?$/.test(path))) undecided.push(`${m} ${path}`);
      }
    }
  }
  assert.deepEqual(undecided, [], 'give it a line in ROUTES, or add it to CLOSED here');
});
