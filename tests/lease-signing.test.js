import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reset, closeDb, db } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, bookingDocs, getBooking } from '../server/leasing.js';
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
});
