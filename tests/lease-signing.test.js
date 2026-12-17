import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reset, closeDb, db } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, bookingDocs, getBooking, listBookings, signatureOf } from '../server/leasing.js';
import { saveDefaults } from '../server/leaseTerms.js';
import { sendForSigning, signingOf, signingPage, signingPdf, signLease, cancelSigning, initialsOf } from '../server/leaseSigning.js';
import { actionFor } from '../server/actions.js';

test.after(() => closeDb());

async function lease(extra = {}) {
  await reset();
  const c = await create('company', { name: 'Gates Holdings LLC', address: '100 Main St', city: 'Beaumont', state: 'TX', zip: '77701' });
  const b = await create('building', { name: 'The Gates', address: '2440 Hwy 326 S', city: 'Sour Lake', emirate: 'TX', zip: '77659' }, c.id);
  const u = await create('unit', { unit_no: '601' }, b.id);
  await saveDefaults({ owner_name: 'GSL Owner LLC' });
  return createBooking({ unit_id: u.id, start_date: '2027-01-01', end_date: '2027-12-31', rent_amount: 1050, security_deposit: 100, payment_frequency: 'monthly',
    tenant: { full_name: 'Jane Example' }, ...extra });
}
const tokenOf = async (id) => (await db.prepare("SELECT token FROM lease_signings WHERE booking_id = ? AND status = 'sent'").get(id)).token;

test('staff send a lease to sign: a private link, the contract kept as it was sent, nobody written to', async () => {
  const bk = await lease();
  assert.equal(await signingOf(bk.id), null);
  const s = await sendForSigning(bk.id);
  assert.equal(s.status, 'sent');
  assert.match(s.link, /^\/sign\/[\w-]{32}$/);
  assert.equal(s.token, undefined, 'the key is only inside the link');
  assert.equal(s.owner_name, 'GSL Owner LLC');
  const page = await signingPage(await tokenOf(bk.id));
  assert.deepEqual([page.tenant, page.unit_no, page.building, page.pages, page.status], ['Jane Example', '601', 'The Gates', 21, 'sent']);
  assert.ok((await db.prepare('SELECT viewed_at FROM lease_signings WHERE booking_id = ?').get(bk.id)).viewed_at, 'the first look is noted');
  assert.equal(readFileSync((await signingPdf(await tokenOf(bk.id))).path).subarray(0, 5).toString(), '%PDF-');
});

test('the tenant signs: name as on the lease, initials, agreement; the signed copy joins the documents, the owner signs with them', async () => {
  const bk = await lease();
  await sendForSigning(bk.id);
  const token = await tokenOf(bk.id);
  await assert.rejects(signLease(token, { name: 'Jane Example', initials: 'JE' }), /agree/);
  await assert.rejects(signLease(token, { name: 'John Other', initials: 'JE', agree: true }), /as it is on the lease: Jane Example/);
  await assert.rejects(signLease(token, { name: 'Jane Example', initials: '12', agree: true }), /initials/);
  const done = await signLease(token, { name: '  jane  example ', initials: 'je', agree: true }, { ip: '203.0.113.9', device: 'Test phone' });
  assert.equal(done.status, 'signed');
  await assert.rejects(signLease(token, { name: 'Jane Example', initials: 'JE', agree: true }), /already signed/);

  const docs = await bookingDocs(bk.id);
  const signed = docs.find((d) => d.title === 'Signed Lease Contract');
  assert.ok(signed && !signed.generated, 'kept as a signed contract, not a generated one');
  const s = await db.prepare('SELECT * FROM lease_signings WHERE booking_id = ?').get(bk.id);
  assert.deepEqual([s.signed_name, s.initials, s.signed_ip, s.signed_device, s.signed_doc_id], ['jane example', 'JE', '203.0.113.9', 'Test phone', signed.id]);
  assert.equal((await getBooking(bk.id)).lease_sign_date != null, true, 'the lease sign date is set');

  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.load(readFileSync((await signingPdf(token)).path));
  assert.equal(pdf.getPageCount(), 22, 'the 21 pages and the record page');
  const { extractText } = await import('unpdf');
  const { text } = await extractText(new Uint8Array(readFileSync((await signingPdf(token)).path)), { mergePages: false });
  assert.match(text[21], /Electronic Signature Record/);
  assert.match(text[21], /203\.0\.113\.9/);
  assert.match(text[21], new RegExp(s.fingerprint));
  assert.match(text[8], /GSL Owner LLC/, "the owner's name printed on the lease's signature page");
});

test('sending again cancels the last link; cancelling stops it; a cancelled lease cannot be sent', async () => {
  const bk = await lease();
  await sendForSigning(bk.id);
  const first = await tokenOf(bk.id);
  await sendForSigning(bk.id);
  await assert.rejects(signingPage(first), /no longer in use/);
  const second = await tokenOf(bk.id);
  assert.notEqual(first, second);
  assert.equal((await cancelSigning(bk.id)).status, 'cancelled');
  await assert.rejects(signLease(second, { name: 'Jane Example', initials: 'JE', agree: true }), /no longer in use/);
  await db.prepare('UPDATE lease_signings SET status = ?, expires_at = 0 WHERE booking_id = ?').run('sent', bk.id);
  await assert.rejects(signingPage(second), /expired/);
  await db.prepare("UPDATE lease_bookings SET status = 'cancelled' WHERE id = ?").run(bk.id);
  await assert.rejects(sendForSigning(bk.id), /cancelled lease/);
});

test('sending and cancelling are an Edit; the owner initials come from the owner name', () => {
  assert.equal(actionFor('POST', '/leasing/bookings/5/signing'), 'edit');
  assert.equal(actionFor('POST', '/leasing/bookings/5/signing/cancel'), 'edit');
  assert.equal(initialsOf('GSL Owner LLC'), 'GOL');
  assert.equal(initialsOf('The Gates at Sour Lake'), 'GSL');
});

test('a building with a name that signs its leases: that name alone signs, the legal owner stays on the first pages', async () => {
  const bk = await lease();
  await db.prepare("UPDATE prop_buildings SET signs_as = 'The Gates at Sour Lake'").run();
  assert.equal((await sendForSigning(bk.id)).owner_name, 'The Gates at Sour Lake');
  const token = await tokenOf(bk.id);
  assert.equal((await signingPage(token)).owner, 'The Gates at Sour Lake');
  await signLease(token, { name: 'Jane Example', initials: 'JE', agree: true });
  const { extractText } = await import('unpdf');
  const { text } = await extractText(new Uint8Array(readFileSync((await signingPdf(token)).path)), { mergePages: false });
  assert.match(text[1], /GSL Owner LLC[\s\S]*The Gates at Sour Lake|The Gates at Sour Lake[\s\S]*GSL Owner LLC/, 'page 2 says who the owner is and what name it goes by');
  assert.match(text[8], /The Gates at Sour Lake/);
  for (const p of [8, 16, 17, 21]) assert.ok(!/GSL Owner LLC/.test(text[p]), `page ${p + 1} is signed with the one name`);
  assert.match(text[21], /The Gates at Sour Lake, signed by the owner's representative/);
  // another building has its own, or the legal name
  await db.prepare('UPDATE prop_buildings SET signs_as = NULL').run();
  assert.equal((await sendForSigning(bk.id)).owner_name, 'GSL Owner LLC');
});

test('the list says who signed: never sent, sent, opened, run out, signed online', async () => {
  const bk = await lease();
  const now = async () => (await listBookings())[0].signature;
  assert.deepEqual(await now(), { state: 'none' });
  await sendForSigning(bk.id);
  const { on, ...sent } = await now();
  assert.match(on, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(sent, { state: 'sent', opened: false });
  await signingPage(await tokenOf(bk.id));
  assert.equal((await now()).opened, true);
  await db.prepare('UPDATE lease_signings SET expires_at = 1 WHERE booking_id = ?').run(bk.id);
  assert.equal((await now()).state, 'expired');
  await cancelSigning(bk.id);
  assert.deepEqual(await now(), { state: 'none' }, 'a cancelled link is as if never sent');
  await sendForSigning(bk.id);
  await signLease(await tokenOf(bk.id), { name: 'Jane Example', initials: 'JE', agree: true });
  const done = await now();
  assert.deepEqual([done.state, done.online], ['signed', true]);
  assert.equal((await getBooking(bk.id)).signing, undefined, 'the raw rows are not sent to the screen');
});

test('a lease signed on paper counts by the name of its copy, and only its own copy', async () => {
  const bk = await lease();
  const state = async () => (await listBookings()).find((b) => b.id === bk.id).signature.state;
  const file = async (title, { category = 'lease', generated = false } = {}) => { await db.prepare('DELETE FROM lease_documents WHERE booking_id = ?').run(bk.id);
    await db.prepare('INSERT INTO lease_documents (booking_id, title, category, generated) VALUES (?, ?, ?, ?)').run(bk.id, title, category, generated); return state(); };
  assert.equal(await file('Signed lease contract - package pages'), 'signed');
  assert.equal(await file('LEASE RENEWAL (signed)'), 'signed');
  assert.equal(await file('Signed contract', { category: null }), 'signed');
  for (const t of ['Lease renewal 2026', 'Lease, unsigned', 'Lease contract - not signed', 'Lease not yet signed', 'Lease to be signed', 'Lease partly signed']) assert.equal(await file(t), 'check', t);
  assert.equal(await file('Signed notice to end the lease', { category: 'notice' }), 'none');
  assert.equal(await file('Signed pool rules'), 'none');
  assert.equal(await file('Signed lease', { generated: true }), 'none', 'one the app made is not a signed copy');
});

test('sent again to be signed, the paper or the date from before does not count', () => {
  const day = 86400;
  const at = 1797400000;
  const link = { status: 'sent', sent: at, opened: null, until: at + 14 * day };
  const of = (x) => signatureOf({ signing: link, signed_copy_at: null, lease_copy: false, lease_sign_date: null, ...x }, '2026-12-20', at + day);
  assert.equal(of({ signed_copy_at: at - day }).state, 'sent');
  assert.equal(of({ signed_copy_at: at + 60 }).state, 'signed');
  assert.equal(of({ lease_sign_date: '2026-01-01' }).state, 'sent');
  assert.equal(of({ lease_sign_date: '2026-12-19' }).state, 'signed');
  assert.equal(of({ signing: null, lease_sign_date: '2027-05-01' }).state, 'none', 'a day still to come is a plan');
});
