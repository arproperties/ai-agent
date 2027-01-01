import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, recordPayment, bookingPayments, addBookingDoc } from '../server/leasing.js';
import { getWorkOrder, listWorkOrders, updateWorkOrder } from '../server/workOrders.js';
import {
  portalRoutes, inviteTenant, setAccess, portalTenants, portalTenant, home, payments, listRepairs, reportRepair, repair, repairMessage, reopenRepair, officeMessage,
  documents, shareDocument, documentFile, sendRequest, myRequest, officeReply, recordNotice, listRequests, waiting, addAnnouncement, tenantReceipt,
  saveProfile, profile, saveInsurance, leasesOf, removeAccount, setRequestStatus,
} from '../server/portal.js';
import { needed } from '../server/modules.js';
import { actionFor } from '../server/actions.js';

test.after(() => closeDb());

const TODAY = '2027-03-10';

// Ann and Bob live in one building, Cal in another. Ann's rent is $1,000 on the 1st, from January.
async function place() {
  await reset();
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC', phone: '409-555-0100' });
  const b1 = await create('building', { name: 'The Gates', address: '1001 Gates Rd', city: 'Sour Lake', emirate: 'TX', zip: '77659' }, c.id);
  const b2 = await create('building', { name: 'Oak Court' }, c.id);
  const u1 = await create('unit', { unit_no: '101', floor: '1' }, b1.id);
  const u2 = await create('unit', { unit_no: '102', floor: '1' }, b1.id);
  const u3 = await create('unit', { unit_no: '5' }, b2.id);
  const lease = (u, name, email, extra = {}) => createBooking({ unit_id: u.id, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 1000, status: 'confirmed',
    tenant: { full_name: name, email, phone: '409-555-0101' }, ...extra }, staff);
  const ann = await lease(u1, 'Ann Lee', 'ann@example.com');
  const bob = await lease(u2, 'Bob Ray', 'bob@example.com');
  const cal = await lease(u3, 'Cal Moe', '');
  return { staff, ann, bob, cal, b1, b2, u1, u2, u3 };
}
const accountOf = async (tenantId) => db.prepare(`SELECT a.id, a.tenant_id, a.email, a.status, t.full_name, t.phone, t.email AS contact_email
  FROM portal_accounts a JOIN lease_tenants t ON t.id = a.tenant_id WHERE a.tenant_id = ?`).get(tenantId);

// A small server with the portal mounted as in server/index.js, and a browser that keeps its cookie.
async function server() {
  const app = express();
  app.use(express.json());
  app.use('/api/portal', portalRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const url = `http://127.0.0.1:${s.address().port}/api/portal`;
  const browser = () => {
    let cookie = '';
    const call = async (method, path, body) => {
      const r = await fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
    };
    return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), cookie: () => cookie };
  };
  return { browser, close: () => new Promise((ok) => s.close(ok)) };
}

test('a tenant is invited, chooses a password and signs in; nothing works before that', async () => {
  const { ann, staff } = await place();
  const { browser, close } = await server();
  try {
    const ann1 = browser();
    assert.equal((await ann1.get('/home')).status, 401, 'nothing without signing in');

    const made = await inviteTenant(ann.tenant_id, {}, staff);
    assert.equal(made.email, 'ann@example.com', 'the email on the tenant is used');
    const token = made.link.split('/').pop();
    assert.ok(!(await db.prepare('SELECT 1 FROM portal_accounts WHERE invite_hash = ?').get(token)), 'only the hash of the link is kept');
    const { place: home1, ...invited } = (await ann1.get(`/auth/invite/${token}`)).body;
    assert.deepEqual(invited, { name: 'Ann Lee', email: 'ann@example.com', again: false });
    assert.equal(home1.name, 'The Gates', 'the page is in their own property’s name');
    assert.equal((await ann1.post('/auth/login', { email: 'ann@example.com', password: 'whatever1' })).status, 401, 'no password chosen yet');
    assert.equal((await ann1.post(`/auth/invite/${token}`, { password: 'short' })).status, 400);
    assert.equal((await ann1.post(`/auth/invite/${token}`, { password: 'garden-gate-7' })).status, 200);
    assert.equal((await ann1.get('/auth/me')).body.account.name, 'Ann Lee', 'signed in by choosing the password');
    assert.equal((await ann1.post(`/auth/invite/${token}`, { password: 'another-one-8' })).status, 410, 'the link is used up');

    const ann2 = browser();
    assert.equal((await ann2.post('/auth/login', { email: 'ANN@example.com', password: 'nope-nope-1' })).status, 401);
    assert.equal((await ann2.post('/auth/login', { email: 'ANN@example.com', password: 'garden-gate-7' })).status, 200, 'any case of the email');
    const h = await ann2.get('/home');
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('cache-control'), 'private, no-store');
    assert.match(ann2.cookie(), /^jnr_portal=/);

    // The language they chose is kept with the account, so it is there on their next phone too.
    assert.equal((await ann2.get('/auth/me')).body.account.lang, null);
    assert.deepEqual((await ann2.put('/lang', { lang: 'es' })).body, { lang: 'es' });
    assert.equal((await ann2.put('/lang', { lang: 'xx' })).status, 400);
    assert.equal((await ann2.get('/auth/me')).body.account.lang, 'es');

    // Turned off: signed out at once, and cannot sign in.
    await setAccess(ann.tenant_id, false);
    assert.equal((await ann2.get('/home')).status, 401);
    assert.equal((await ann2.post('/auth/login', { email: 'ann@example.com', password: 'garden-gate-7' })).status, 403);
    await assert.rejects(inviteTenant(ann.tenant_id, {}, staff), /turned off/);
    await setAccess(ann.tenant_id, true);
    assert.equal((await ann2.post('/auth/login', { email: 'ann@example.com', password: 'garden-gate-7' })).status, 200);

    // A new link for an account in use sets a new password: how a forgotten one is replaced.
    const again = await inviteTenant(ann.tenant_id, {}, staff);
    assert.equal(again.again, true);
    assert.equal((await ann2.post(`/auth/invite/${again.link.split('/').pop()}`, { password: 'new-garden-9' })).status, 200);
    assert.equal((await browser().post('/auth/login', { email: 'ann@example.com', password: 'garden-gate-7' })).status, 401, 'the old password is gone');
  } finally { await close(); }
});

test('an email is needed, and two tenants cannot share one', async () => {
  const { ann, cal, staff } = await place();
  await assert.rejects(inviteTenant(cal.tenant_id, {}, staff), /Type Cal Moe's email/);
  await assert.rejects(inviteTenant(cal.tenant_id, { email: 'cal@' }, staff), /not a full email/);
  await inviteTenant(ann.tenant_id, {}, staff);
  await assert.rejects(inviteTenant(cal.tenant_id, { email: 'Ann@Example.com' }, staff), /Another tenant/);
  await inviteTenant(cal.tenant_id, { email: 'cal@example.com' }, staff);
  const list = await portalTenants({}, TODAY);
  assert.deepEqual(list.map((t) => [t.full_name, t.access]).sort(), [['Ann Lee', 'invited'], ['Bob Ray', 'none'], ['Cal Moe', 'invited']]);
  assert.deepEqual(list.filter((t) => t.access !== 'none').map((t) => t.full_name).sort(), ['Ann Lee', 'Cal Moe']);
  assert.deepEqual((await portalTenants({ q: 'oak' }, TODAY)).map((t) => t.full_name), ['Cal Moe'], 'searched by building');
});

test('the home page and Payments: the balance, what is due, and receipts of their own payments only', async () => {
  const { ann, bob, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  const a = await accountOf(ann.tenant_id);
  const rows = await bookingPayments(ann.id, TODAY);
  const jan = rows.find((r) => r.due_date === '2027-01-01' && r.kind === 'rent');
  const feb = rows.find((r) => r.due_date === '2027-02-01' && r.kind === 'rent');
  const paid = await recordPayment(jan.id, { amount: 1000, method: 'cash', received_on: '2027-01-02' }, staff, TODAY);
  await recordPayment(feb.id, { amount: 400, method: 'transfer', received_on: '2027-02-03' }, staff, TODAY);

  const h = await home(a, TODAY);
  assert.equal(h.lease.unit_no, '101');
  assert.equal(h.lease.address, '1001 Gates Rd, Sour Lake, TX 77659');
  assert.equal(h.office.phone, '409-555-0100');
  const owed = (await bookingPayments(ann.id, TODAY)).filter((r) => r.due_date <= TODAY).reduce((t, r) => t + r.left, 0);
  assert.equal(h.balance, owed, 'the balance is what is owed today');
  assert.ok(h.due.some((r) => r.due_date === '2027-02-01' && r.left === 600 && r.status === 'overdue'), 'February is part paid and overdue');
  assert.ok(h.due.some((r) => r.due_date === '2027-04-01'), 'April is coming up');
  assert.ok(!h.due.some((r) => r.due_date > '2027-04-24'), 'not the whole year');
  assert.equal(h.payments_online, false);

  const p = await payments(a, TODAY);
  assert.equal(p.leases.length, 1);
  assert.deepEqual(p.leases[0].history.map((x) => [x.date, x.amount, x.method]), [['2027-02-03', 400, 'Bank transfer'], ['2027-01-02', 1000, 'Cash']]);
  assert.equal(p.leases[0].statement.at(-1).balance, p.leases[0].balance);

  const pdf = await tenantReceipt(a, paid.payments?.[0]?.id ?? (await db.prepare('SELECT min(id) AS id FROM lease_payments').get()).id);
  assert.equal(Buffer.from(pdf.bytes).subarray(0, 4).toString(), '%PDF');
  // Bob's payment is not Ann's to open.
  const bobRent = (await bookingPayments(bob.id, TODAY)).find((r) => r.kind === 'rent');
  await recordPayment(bobRent.id, { amount: 1000, method: 'cash', received_on: '2027-01-05' }, staff, TODAY);
  const bobPay = await db.prepare('SELECT max(id) AS id FROM lease_payments').get();
  await assert.rejects(tenantReceipt(a, bobPay.id), /Not found/);
});

test('a repair: reported with the entry permission, the office writes back, the tenant sees progress but not office notes, and can reopen it', async () => {
  const { ann, bob, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  await inviteTenant(bob.tenant_id, {}, staff);
  const a = await accountOf(ann.tenant_id);
  const b = await accountOf(bob.tenant_id);
  await assert.rejects(reportRepair(a, { detail: '' }, [], TODAY), /say what is wrong/);
  const photo = { buffer: Buffer.from('fake image'), originalname: 'sink.jpg', mimetype: 'image/jpeg', size: 10 };
  const r = await reportRepair(a, { category: 'Plumbing', detail: 'The kitchen sink leaks', entry: 'yes', best_time: 'Mornings', urgent: 'true' }, [photo], TODAY);
  assert.equal(r.status, 'open');
  assert.equal(r.unit_no, '101');
  assert.equal(r.priority, 'urgent');
  assert.match(r.detail, /Permission to enter: Yes/);
  assert.equal(r.files.length, 1);
  const w = await getWorkOrder(r.id, TODAY);
  assert.equal(w.tenant_id, ann.tenant_id);
  assert.equal(w.reported_by, 'Ann Lee (tenant portal)');
  assert.equal((await db.prepare('SELECT from_portal FROM lease_work_orders WHERE id = ?').get(r.id)).from_portal, true);

  // It is on the office's own list at once, marked as the tenant's, with nothing to type again.
  const [mine] = await listWorkOrders({ status: 'open', from_tenant: 'true' }, TODAY);
  assert.deepEqual([mine.id, mine.from_portal, mine.unit_no, mine.tenant], [r.id, true, '101', 'Ann Lee']);

  // The office: an internal note, an assignment, a message to the tenant.
  await updateWorkOrder(r.id, { assigned_to: 'Mike (plumber)', scheduled_on: '2027-03-12' }, staff, TODAY);
  await db.prepare("INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id) VALUES (?, 'note', 'Tenant was rude on the phone', ?)").run(r.id, staff);
  await officeMessage(r.id, 'Mike will come on Friday morning.', staff, TODAY);
  await repairMessage(a, r.id, 'Thank you!', [], TODAY);
  const seen = await repair(a, r.id, TODAY);
  const lines = seen.history.map((e) => e.text);
  assert.ok(lines.includes('Mike will come on Friday morning.'));
  assert.ok(lines.includes('Thank you!'));
  assert.ok(lines.includes('Visit scheduled for 03/12/2027'));
  assert.ok(!lines.some((t) => /rude|Mike \(plumber\)/.test(t)), 'office notes and the technician name stay in the office');
  assert.deepEqual(seen.history.filter((e) => e.kind.endsWith('message')).map((e) => e.from), ['office', 'you']);

  // Bob cannot see or write on Ann's repair.
  await assert.rejects(repair(b, r.id, TODAY), /Not found/);
  await assert.rejects(repairMessage(b, r.id, 'hi', [], TODAY), /Not found/);
  assert.equal((await listRepairs(b, TODAY)).length, 0);

  // Done, then reopened by the tenant.
  assert.equal(seen.can_reopen, false, 'not finished yet');
  await updateWorkOrder(r.id, { status: 'in_progress' }, staff, TODAY);
  await updateWorkOrder(r.id, { status: 'done', resolution: 'Replaced the trap', done_on: TODAY }, staff, TODAY);
  const reopened = await reopenRepair(a, r.id, 'Still dripping', TODAY);
  assert.equal(reopened.status, 'in_progress');
  await updateWorkOrder(r.id, { status: 'done', resolution: 'Tightened', done_on: '2027-01-02' }, staff, TODAY);
  await assert.rejects(reopenRepair(a, r.id, '', TODAY), /no longer be reopened/, 'more than 30 days after');
});

test('documents: only those the office shares, from their own leases', async () => {
  const { ann, bob, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  const a = await accountOf(ann.tenant_id);
  const file = (name) => ({ buffer: Buffer.from('%PDF-1.4'), originalname: name, mimetype: 'application/pdf' });
  const lease = await addBookingDoc(ann.id, { title: 'Signed Lease Contract' }, file('lease.pdf'), staff);
  const id = await addBookingDoc(ann.id, { title: 'Driver License' }, file('dl.pdf'), staff);
  const bobs = await addBookingDoc(bob.id, { title: 'Bob notice' }, file('n.pdf'), staff);
  assert.deepEqual((await documents(a, TODAY)).documents, [], 'nothing shared yet');
  await shareDocument(lease.id, true, staff);
  await shareDocument(bobs.id, true, staff);
  const d = await documents(a, TODAY);
  assert.deepEqual(d.documents.map((x) => x.title), ['Signed Lease Contract']);
  assert.ok(await documentFile(a, lease.id));
  await assert.rejects(documentFile(a, id.id), /Not found/, 'not shared');
  await assert.rejects(documentFile(a, bobs.id), /Not found/, "Bob's");
  const empty = await addBookingDoc(ann.id, { title: 'Note only' }, null, staff);
  await assert.rejects(shareDocument(empty.id, true, staff), /Attach the file first/);
});

test('requests: a question answered, a notice to vacate written on the lease; the office sees what is new', async () => {
  const { ann, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  const a = await accountOf(ann.tenant_id);
  await assert.rejects(sendRequest(a, { kind: 'question', message: 'hi' }, TODAY), /subject/);
  const q = await sendRequest(a, { kind: 'question', subject: 'Parking', message: 'Can I have a second spot?' }, TODAY);
  assert.equal(q.status, 'open');
  assert.equal((await waiting()).waiting, 1);
  await officeReply(q.id, 'Yes, spot 14 is yours.', staff);
  const back = await myRequest(a, q.id);
  assert.equal(back.status, 'answered');
  assert.deepEqual(back.messages.map((m) => [m.from_tenant, m.by]), [[true, null], [false, 'Leasing office']]);
  assert.equal((await waiting()).waiting, 0);

  await assert.rejects(sendRequest(a, { kind: 'move_out', move_out_date: '2027-01-01', confirm: true }, TODAY), /past/);
  await assert.rejects(sendRequest(a, { kind: 'move_out', move_out_date: '2027-05-31' }, TODAY), /tick/);
  const n = await sendRequest(a, { kind: 'move_out', move_out_date: '2027-05-31', confirm: true }, TODAY);
  assert.equal(n.subject, 'Notice to vacate · Unit 101');
  assert.equal(n.move_out_date, '2027-05-31');
  await recordNotice(n.id, staff);
  const l = await db.prepare("SELECT to_char(expected_move_out, 'YYYY-MM-DD') AS d, notice_date FROM lease_bookings WHERE id = ?").get(ann.id);
  assert.equal(l.d, '2027-05-31');
  assert.ok(l.notice_date);
  assert.deepEqual((await listRequests({ status: 'active' })).map((r) => r.kind).sort(), ['move_out', 'question']);
});

test('notices reach everyone, a building, or one lease', async () => {
  const { ann, cal, b1, b2, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  await inviteTenant(cal.tenant_id, { email: 'cal@example.com' }, staff);
  const a = await accountOf(ann.tenant_id);
  const c = await accountOf(cal.tenant_id);
  await addAnnouncement({ title: 'Office closed Friday', body: 'Holiday.' }, staff);
  await addAnnouncement({ title: 'Water off', body: '9 to 11.' }, staff);
  await db.prepare('UPDATE portal_announcements SET building_id = ? WHERE title = ?').run(b1.id, 'Water off');
  await addAnnouncement({ title: 'Your parking', body: 'Spot 14.', booking_id: ann.id }, staff);
  await addAnnouncement({ title: 'Old', body: 'x', until: '2027-01-01' }, staff);
  await assert.rejects(addAnnouncement({ title: 'x', body: 'y', building_id: b2.id, booking_id: ann.id }, staff), /not to more than one/);
  assert.deepEqual((await home(a, TODAY)).announcements.map((x) => x.title).sort(), ['Office closed Friday', 'Water off', 'Your parking']);
  assert.deepEqual((await home(c, TODAY)).announcements.map((x) => x.title), ['Office closed Friday']);
});

test('their details: phone and email, texts on or off, and renters insurance', async () => {
  const { ann, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  let a = await accountOf(ann.tenant_id);
  await assert.rejects(saveProfile(a, { phone: '555-1234' }), /whole phone number/);
  assert.equal((await profile(a, TODAY)).texts_ok, false, 'texts are theirs to say yes to');
  const out = () => db.prepare("SELECT source FROM sms_optouts WHERE phone = '+14095550199'").get();
  const save = async (texts_ok) => { a = await accountOf(ann.tenant_id); return saveProfile(a, { phone: '(409) 555-0199', email: 'ann.lee@example.com', texts_ok }); };
  const p = await save(false);
  assert.equal(p.phone, '(409) 555-0199');
  assert.equal(p.login, 'ann@example.com', 'signing in keeps its own email');
  assert.ok(!(await out()), 'a box never ticked is no yes yet, not a STOP');
  assert.equal((await save(true)).texts_ok, true);
  assert.equal((await portalTenant(ann.tenant_id, TODAY)).tenant.texts_ok, true, 'and the office sees it');
  assert.equal((await save(false)).texts_ok, false);
  assert.equal((await out()).source, 'portal', 'turning texts off is an opt-out');
  assert.equal((await save(true)).texts_ok, true);
  assert.ok(!(await out()));
  // A STOP reply is not undone from here.
  await db.prepare("INSERT INTO sms_optouts (phone, source, note) VALUES ('+14095550199', 'stop', 'Replied STOP')").run();
  const still = await save(true);
  assert.deepEqual([still.texts_ok, still.texts_stopped], [false, true]);
  assert.ok(await out());

  await assert.rejects(saveInsurance(a, {}), /insurance company/);
  const i = await saveInsurance(a, { provider: 'Lemonade', policy_no: 'LM-1', liability: '$100,000', expires_on: '2027-12-31' },
    { buffer: Buffer.from('%PDF'), originalname: 'policy.pdf', mimetype: 'application/pdf' });
  assert.deepEqual([i.provider, i.liability, i.expires_on, i.has_file], ['Lemonade', 100000, '2027-12-31', true]);
  assert.equal((await profile(a, TODAY)).insurance.provider, 'Lemonade');
});

test('a tenant deletes their own account: it is gone at once, the lease and its money stay, and the office is told', async () => {
  const { ann, bob, staff } = await place();
  const { browser, close } = await server();
  try {
    const [here, there, other] = [browser(), browser(), browser()];
    for (const [b, t] of [[here, ann], [other, bob]]) await b.post(`/auth/invite/${(await inviteTenant(t.tenant_id, {}, staff)).link.split('/').pop()}`, { password: 'garden-gate-7' });
    await there.post('/auth/login', { email: 'ann@example.com', password: 'garden-gate-7' });
    await here.post('/requests', { kind: 'question', subject: 'Parking', message: 'Is there a second spot?' });
    const a = await accountOf(ann.tenant_id);
    await db.prepare("INSERT INTO portal_devices (account_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example.com/1', 'k', 'a')").run(a.id);

    assert.equal((await browser().post('/auth/delete', { password: 'garden-gate-7' })).status, 401, 'only somebody signed in');
    for (const password of ['wrong-one-1', '', undefined]) assert.equal((await here.post('/auth/delete', { password })).status, 400, 'their password is asked for');
    assert.ok(await accountOf(ann.tenant_id), 'nothing is deleted by a wrong password');

    const money1 = await payments(a, TODAY);
    assert.equal((await here.post('/auth/delete', { password: 'garden-gate-7' })).status, 200);
    assert.equal(await accountOf(ann.tenant_id), undefined);
    for (const t of ['portal_sessions', 'portal_devices']) assert.equal((await db.prepare(`SELECT count(*)::int AS n FROM ${t} WHERE account_id = ?`).get(a.id)).n, 0, t);
    for (const b of [here, there]) assert.equal((await b.get('/home')).status, 401, 'signed out on every phone');
    assert.equal((await here.post('/auth/login', { email: 'ann@example.com', password: 'garden-gate-7' })).status, 401);
    assert.equal((await other.get('/home')).status, 200, 'nobody else is touched');

    assert.equal((await leasesOf(ann.tenant_id, TODAY))[0].id, ann.id, 'the lease goes on');
    assert.deepEqual(await payments(a, TODAY), money1, 'and what was charged and paid');
    const told = (await listRequests({ status: 'active' })).find((r) => r.kind === 'deleted');
    assert.deepEqual([told.kind_name, told.subject, told.staff_unread, told.booking_id], ['Account deleted', 'Account deleted · Unit 101', true, ann.id]);
    await assert.rejects(() => officeReply(told.id, 'Thank you', staff), /no portal account any more/, 'nobody would read it');
    assert.equal((await setRequestStatus(told.id, 'closed')).status, 'closed');
    assert.ok(await db.prepare("SELECT 1 FROM lease_events WHERE booking_id = ? AND kind = 'portal_deleted'").get(ann.id), 'written on the lease');
    assert.equal((await portalTenants({}, TODAY)).find((t) => t.id === ann.tenant_id).access, 'none');

    // They can be invited again, with the same email, and find what the office kept.
    await here.post(`/auth/invite/${(await inviteTenant(ann.tenant_id, {}, staff)).link.split('/').pop()}`, { password: 'garden-gate-8' });
    assert.equal((await here.get('/home')).status, 200);
    assert.equal((await officeReply(told.id, 'Welcome back', staff)).messages.length, 2);
  } finally { await close(); }
});

test('guessing the password of an account somebody left open is stopped', async () => {
  const { ann, staff } = await place();
  const { browser, close } = await server();
  try {
    const b = browser();
    await b.post(`/auth/invite/${(await inviteTenant(ann.tenant_id, {}, staff)).link.split('/').pop()}`, { password: 'garden-gate-7' });
    for (let i = 0; i < 10; i++) assert.equal((await b.post('/auth/delete', { password: `guess-${i}-xx` })).status, 400);
    assert.equal((await b.post('/auth/delete', { password: 'garden-gate-7' })).status, 429);
  } finally { await close(); }
});

test('the office deletes an account for a tenant who asks, also one that is turned off', async () => {
  const { ann, bob, staff } = await place();
  await inviteTenant(ann.tenant_id, {}, staff);
  await setAccess(ann.tenant_id, false);
  const left = await removeAccount(ann.tenant_id, staff, TODAY);
  assert.equal(left.account, undefined);
  assert.equal(left.leases[0].id, ann.id);
  await assert.rejects(() => removeAccount(bob.tenant_id, staff, TODAY), /no portal account/);
  await assert.rejects(() => sendRequest({ tenant_id: ann.tenant_id }, { kind: 'deleted', message: 'x' }, TODAY), /Choose what it is about/, 'a tenant cannot send that one');
  assert.equal(actionFor('DELETE', '/leasing/portal/accounts/3'), 'delete');
  assert.deepEqual(needed('DELETE', '/leasing/portal/accounts/3'), ['portal']);
});

test('the page the app stores ask for names both apps and the same buttons as the app, in both languages', () => {
  const read = (f) => readFileSync(new URL(`../client/${f}`, import.meta.url), 'utf8');
  const page = read('public/delete-account.html');
  const es = JSON.parse(read('src/lang/es.json'));
  for (const said of ['JNRPro Tenant', 'JNRPro Staff', 'Houston Commercial Investments']) assert.ok(page.split(said).length > 2, said);
  for (const button of ['Delete my account', 'Yes, delete my account']) {
    assert.ok(read('src/components/portal/PortalPages.jsx').includes(button), button);
    for (const said of [button, es[button]]) assert.ok(page.includes(`<b>${said}</b>`), said);
  }
  for (const f of ['public/privacy.html', 'public/staff-privacy.html', 'src/components/portal/PortalPages.jsx']) assert.match(read(f), /href="\/delete-account\.html/, f);
});

test('a lease that is only a draft, or cancelled, is not shown', async () => {
  const { ann, u3, staff } = await place();
  await createBooking({ unit_id: u3.id, start_date: '2028-01-01', end_date: '2028-12-31', rent_amount: 900, tenant_id: ann.tenant_id }, staff);
  const leases = await leasesOf(ann.tenant_id, TODAY);
  assert.deepEqual(leases.map((b) => b.unit_no), ['101']);
});

test('the office side is the Tenant portal module, and its changes are ticked actions', () => {
  assert.deepEqual(needed('GET', '/leasing/portal/accounts'), ['portal']);
  assert.deepEqual(needed('POST', '/leasing/portal/requests/4/reply'), ['portal']);
  assert.deepEqual(needed('POST', '/leasing/docs/4/share'), ['leasing']);
  assert.deepEqual(needed('POST', '/leasing/work-orders/4/tenant-message'), ['workorders']);
  assert.equal(actionFor('POST', '/leasing/portal/accounts/3/invite'), 'add');
  assert.equal(actionFor('POST', '/leasing/portal/accounts/3/access'), 'edit');
  assert.equal(actionFor('POST', '/leasing/portal/requests/3/status'), 'edit');
  assert.equal(actionFor('POST', '/leasing/portal/requests/3/notice'), 'edit');
  assert.equal(actionFor('POST', '/leasing/docs/3/share'), 'edit');
  assert.equal(actionFor('DELETE', '/leasing/portal/announcements/3'), 'delete');
  assert.equal(actionFor('GET', '/portal/home'), null, "the tenant's own requests are not staff actions");
});
