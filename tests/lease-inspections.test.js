import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createBooking, createInspected, reserveUnit, cancelBooking, updateBooking, getBooking, bookingDocs, waitingInspection, availability } from '../server/leasing.js';
import { addInspection, updateInspection, removeInspection, confirmInspected, addInspectionPhotos, inspectionBoard, inspectionReport, getInspection, getInspectionPhoto } from '../server/inspections.js';
import { areasFor, formOf, roomOf, CELLS } from '../server/inspectionForm.js';
import { keepContract, renderContract, contractRow, packagePages } from '../server/leaseContract.js';
import { sendForSigning, signingPage } from '../server/leaseSigning.js';
import { tenantInspection, inspectionDue, saveTenantInspection, addTenantPhotos, dropTenantPhoto, tenantPhoto, sendTenantInspection, reviewTenantInspection } from '../server/tenantInspection.js';
import { documents, home } from '../server/portal.js';
import { withLimit } from '../server/buildingAccess.js';

test.after(() => closeDb());

const DAY = '2027-03-01';
// The smallest PNG there is: one pixel.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const picture = (name = 'a.png') => ({ originalname: name, mimetype: 'image/png', buffer: PNG });
const pagesOf = async (bytes) => (await (await import('pdf-lib')).PDFDocument.load(bytes)).getPageCount();

async function place() {
  await reset();
  const staff = await makeUser('Staff');
  const c = await create('company', { name: 'Gates Holdings LLC' });
  const b = await create('building', { name: 'The Gates', address: '1001 Gates Rd', city: 'Sour Lake', emirate: 'TX', zip: '77659' }, c.id);
  const b2 = await create('building', { name: 'Oak Court' }, c.id);
  const u1 = await create('unit', { unit_no: '101', type: '1BR' }, b.id);
  const u2 = await create('unit', { unit_no: '102', type: '2BR' }, b.id);
  const far = await create('unit', { unit_no: '5' }, b2.id);
  const lease = (u, name, extra = {}) => ({ unit_id: u.id, start_date: DAY, end_date: '2028-02-29', rent_amount: 900, tenant: { full_name: name, phone: '409-555-0101' }, ...extra });
  const inspect = (u, extra = {}, today = DAY) => addInspection(u.id, { kind: 'move_in', items: areasFor(u.type).map((area) => ({ area, condition: 'good' })), ...extra }, staff, today);
  return { staff, b, b2, u1, u2, far, lease, inspect };
}
const portal = async (b) => {
  const { id } = await db.prepare("INSERT INTO portal_accounts (tenant_id, email, status) VALUES (?, ?, 'active') RETURNING id").get(b.tenant_id, `t${b.tenant_id}@example.com`);
  return { id, tenant_id: b.tenant_id, full_name: b.tenant, status: 'active' };
};

test('the lines are those of the lease form, as many rooms as the unit has, and each has its box on the form', () => {
  assert.deepEqual(['1BR', '2BR', '3BR'].map((t) => areasFor(t).length), [61, 76, 83]);
  assert.deepEqual(formOf('2BR').filter((r) => r.usual && /Bed|Bath/.test(r.room)).map((r) => r.room).sort(), ['Bathroom 1', 'Bathroom 2', 'Bedroom 1', 'Bedroom 2']);
  assert.ok(areasFor('3BR').every((a) => CELLS.has(a) && roomOf(a) && a.length <= 60));
});

test('no lease before the unit is inspected; the next lease takes the inspection, and gives it back if it never begins', async () => {
  const { staff, u1, u2, lease, inspect, b } = await place();
  await assert.rejects(createInspected(lease(u1, 'Ann'), staff), /Unit 101 has not been inspected\. Do its move-in inspection first/);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM lease_tenants").get()).n, 0, 'nothing of it is kept');

  const i = await inspect(u1);
  assert.equal(await waitingInspection(u1.id, DAY), i.id);
  const free = await availability(b.id, DAY, '2028-02-29', DAY);
  assert.deepEqual(free.map((u) => [u.unit_no, u.inspected, u.living]), [['101', true, null], ['102', false, null]]);
  const ann = await createInspected(lease(u1, 'Ann'), staff);
  assert.deepEqual([ann.status, ann.moved_in, (await getInspection(i.id)).tenant, await waitingInspection(u1.id, DAY)], ['draft', true, 'Ann', null]);
  await assert.rejects(createInspected(lease(u1, 'Bob'), staff), /has not been inspected/, 'one inspection, one lease');

  // Moved to another unit, she needs that one's; the first unit has its own back.
  const moved = await updateBooking(ann.id, { unit_id: u2.id }, staff);
  assert.deepEqual([moved.moved_in, await waitingInspection(u1.id, DAY)], [false, i.id]);
  await assert.rejects(confirmInspected(ann.id, staff), /inspection first/);
  await inspect(u2);
  assert.equal((await confirmInspected(ann.id, staff)).status, 'confirmed', 'the inspection of 102 went to the draft that waited for it');

  // Cancelled before it began: the unit is still as it was inspected.
  const bob = await createInspected(lease(u1, 'Bob'), staff);
  await cancelBooking(bob.id, 'Changed his mind', staff, DAY);
  assert.equal(await waitingInspection(u1.id, DAY), i.id);
});

test('a unit can be reserved before it is inspected; while somebody lives there the lease waits, and an old inspection does not count', async () => {
  const { staff, u1, lease, inspect } = await place();
  await inspect(u1);
  const ann = await confirmInspected((await createInspected(lease(u1, 'Ann', { end_date: '2027-06-30' }), staff)).id, staff);
  const next = { start_date: '2027-07-15', end_date: '2028-07-14' };
  // Told why, and what to do instead. (livesIn looks at today: Ann's lease is read as of a day she lives there.)
  const { mustBeInspected } = await import('../server/leasing.js');
  const cal = await createBooking(lease(u1, 'Cal', next), staff);
  await assert.rejects(mustBeInspected(cal, staff, '2027-05-01'), /Ann is still in unit 101 \(lease to 06\/30\/2027\).*Reserve it for Cal now/);
  await db.prepare('DELETE FROM lease_bookings WHERE id = ?').run(cal.id);

  const held = await reserveUnit({ ...lease(u1, 'Dee', next), security_deposit: 500, paid_amount: 500, received_on: '2027-05-01', method: 'cash' }, staff, null, '2027-05-01').catch((e) => e);
  assert.equal(held.stage, 'reserved', held.message);
  await addInspection(u1.id, { kind: 'move_out', booking_id: ann.id, date: '2027-07-01', items: [{ area: 'Kitchen · Sink, faucet, disposal', condition: 'good' }] }, staff, '2027-07-01');
  await assert.rejects(confirmInspected(held.id, staff), /inspection first/);
  await inspect(u1, { date: '2027-07-02' }, '2027-07-02');
  const dee = await getBooking(held.id);
  assert.equal(dee.moved_in, true, 'done on the empty unit, it is the reservation’s at once');
});

test('the move-in inspection fills the form in the lease, and its notes and pictures come after it; the pages to initial count them', async () => {
  const { staff, u1, lease, inspect } = await place();
  const items = areasFor('1BR').map((area) => ({ area, condition: area === 'Kitchen · Countertops' ? 'damaged' : 'good', note: area === 'Kitchen · Countertops' ? 'Burn mark by the stove “left” side' : '' }));
  const i = await inspect(u1, { items, notes: 'Two keys handed over' });
  for (let k = 0; k < 5; k += 1) await addInspectionPhotos(i.id, k ? 'Kitchen' : 'Kitchen · Countertops', [picture(`${k}.png`)]);
  const plain = await renderContract({ ...(await contractRow((await createBooking(lease(u1, 'Zed', { start_date: '2029-01-01', end_date: '2029-12-31' }), staff)).id)) });
  const ann = await createInspected(lease(u1, 'Ann'), staff);
  const row = await contractRow(ann.id);
  const made = await renderContract(row);
  assert.deepEqual([plain.pages.length, await pagesOf(plain.bytes)], [packagePages(row).length, packagePages(row).length]);
  assert.ok(made.pages.length > plain.pages.length, 'pages for the notes and pictures');
  assert.equal(await pagesOf(made.bytes), made.pages.length);
  assert.ok(made.bytes.length > plain.bytes.length);

  await keepContract(ann.id, staff);
  await sendForSigning(ann.id);
  const { token } = await db.prepare('SELECT token FROM lease_signings WHERE booking_id = ?').get(ann.id);
  assert.equal((await signingPage(token)).pages, made.pages.length);
});

// The smallest picture a phone could send: a JPEG of a few bytes, which is read from disk as a piece of a shared block.
test('a small photo is in the PDF too, not left out', async () => {
  const { u1, inspect } = await place();
  const jpeg = Buffer.from('ffd8ffc0000b080001000101011100ffda0008010100003f00d2ffd9', 'hex');
  const i = await inspect(u1);
  const before = (await inspectionReport(i.id)).bytes.toString('latin1').split('/DCTDecode').length;
  await addInspectionPhotos(i.id, 'Kitchen', [1, 2].map((n) => ({ originalname: `${n}.jpg`, mimetype: 'image/jpeg', buffer: jpeg })));
  assert.equal((await inspectionReport(i.id)).bytes.toString('latin1').split('/DCTDecode').length, before + 2);
});

test('a full inspection on the tenant’s lease on any day, as often as wanted: each is filed with the lease’s documents', async () => {
  const { staff, u1, lease, inspect } = await place();
  await assert.rejects(addInspection(u1.id, { kind: 'tenant' }, staff, DAY), /make-ready, a move-in, a move-out or a full one/);
  await inspect(u1);
  const ann = await confirmInspected((await createInspected(lease(u1, 'Ann'), staff)).id, staff);
  const reports = async () => (await bookingDocs(ann.id)).filter((d) => /^Full Inspection/.test(d.title));

  // Begun without saying which lease: it is that of whoever lives there. Not filed until it is finished.
  const one = await addInspection(u1.id, { kind: 'full', draft: true }, staff, '2027-07-04');
  assert.deepEqual([one.ref, one.tenant, one.complete, one.items.length, (await reports()).length], [ann.ref, 'Ann', false, 61, 0]);
  await addInspectionPhotos(one.id, 'Kitchen', [picture()]);
  await updateInspection(one.id, { items: one.items.map((it) => ({ ...it, condition: it.area === 'Kitchen · Sink, faucet, disposal' ? 'damaged' : 'good', note: it.area === 'Kitchen · Sink, faucet, disposal' ? 'Drips' : '' })) }, '2027-07-04', staff);
  const [doc] = await reports();
  assert.deepEqual([doc.title, doc.has_file, doc.tenant_visible, doc.generated], ['Full Inspection 07/04/2027', true, false, false]);
  const { file_path } = await db.prepare('SELECT file_path FROM lease_documents WHERE id = ?').get(doc.id);
  assert.equal(readFileSync(file_path).subarray(0, 5).toString(), '%PDF-');

  // Put right later, the same document is made again; another one a year later has its own.
  await updateInspection(one.id, { date: '2027-07-03' }, '2027-07-04', staff);
  const two = await addInspection(u1.id, { kind: 'full', booking_id: ann.id, items: [{ area: 'Kitchen · Sink, faucet, disposal', condition: 'good' }] }, staff, '2028-01-15');
  assert.deepEqual((await reports()).map((d) => d.title).sort(), ['Full Inspection 01/15/2028', 'Full Inspection 07/03/2027']);

  // It changes nothing of what comes next for the unit, and its report goes with it.
  const board = await inspectionBoard({}, '2028-01-20');
  assert.deepEqual(board.living.map((r) => [r.unit_no, r.lease.tenant, r.last.kind, r.last.date]), [['101', 'Ann', 'full', '2028-01-15']]);
  await removeInspection(two.id);
  assert.equal((await reports()).length, 1);
  await removeInspection(one.id);
  assert.deepEqual([(await reports()).length, existsSync(file_path)], [0, false]);
});

test('the resident does their own in the portal: saved as they go, pictures, signed, sent, sent back, accepted, and filed with both sides', async () => {
  const { staff, u1, lease, inspect } = await place();
  const i = await inspect(u1, { items: areasFor('1BR').map((area) => ({ area, condition: area.startsWith('Kitchen · Microwave') ? 'none' : 'good' })) });
  const [officePic] = (await addInspectionPhotos(i.id, 'Kitchen', [picture()])).photos;
  const ann = await createInspected(lease(u1, 'Ann Lee'), staff);
  const me = await portal(ann);
  assert.equal(await tenantInspection(me, DAY), null, 'not before the lease is confirmed');
  await confirmInspected(ann.id, staff);
  assert.equal(await tenantInspection(me, '2027-02-27'), null, 'nor before they move in');
  assert.deepEqual(await inspectionDue(me, DAY), { due: '2027-03-03', status: 'open', sent_back: null });
  assert.deepEqual((await home(me, DAY)).inspection, { due: '2027-03-03', status: 'open', sent_back: null });

  const first = await tenantInspection(me, DAY);
  assert.ok(first.items.length >= 59 && first.items.every((it) => it.condition === null));
  assert.equal(first.office.items.find((it) => it.area === 'Kitchen · Sink, faucet, disposal').condition, 'good');
  assert.ok(await tenantPhoto(me, officePic.id), 'they see the office’s pictures');

  // Part of it, and a line that is not on the list is not taken.
  const part = await saveTenantInspection(me, { items: [{ area: 'Kitchen · Sink, faucet, disposal', condition: 'damaged', note: 'Leaks' }, { area: 'Made up', condition: 'good' }, { area: 'Kitchen · Countertops', condition: 'perfect' }] }, DAY);
  assert.deepEqual([part.status, part.items.find((it) => it.area === 'Kitchen · Sink, faucet, disposal').note, part.items.some((it) => it.area === 'Made up'), part.items.find((it) => it.area === 'Kitchen · Countertops').condition], ['begun', 'Leaks', false, null]);
  const photos = await addTenantPhotos(me, 'Kitchen · Sink, faucet, disposal', [picture(), picture()], DAY);
  assert.equal((await dropTenantPhoto(me, photos[0].id, DAY)).length, 1);
  await assert.rejects(dropTenantPhoto(me, officePic.id, DAY), /Not found/, 'not the office’s');
  await assert.rejects(sendTenantInspection(me, { name: 'Ann Lee' }, DAY), /not marked yet/);
  await saveTenantInspection(me, { items: part.items.map((it) => ({ ...it, condition: it.condition || 'good' })), notes: 'Thanks' }, DAY);
  await assert.rejects(sendTenantInspection(me, { name: '' }, DAY), /full name/);
  const sent = await sendTenantInspection(me, { name: 'Ann Lee' }, '2027-03-02');
  assert.deepEqual([sent.status, sent.signed_name, sent.sent_on, await inspectionDue(me, DAY)], ['sent', 'Ann Lee', '2027-03-02', null]);
  await assert.rejects(saveTenantInspection(me, { items: [] }, DAY), /already sent/);
  await assert.rejects(addTenantPhotos(me, 'Kitchen', [picture()], DAY), /already sent/);

  // Filed with the lease, and theirs to see too.
  const doc = (await bookingDocs(ann.id)).find((d) => d.title === 'Move-In Inspection (resident and office) 03/02/2027');
  assert.deepEqual([doc.has_file, doc.tenant_visible], [true, true]);
  assert.ok(JSON.stringify(await documents(me, DAY)).includes('Move-In Inspection (resident and office)'));

  // The office reads it: theirs is not changed there, only sent back or accepted.
  const id = (await db.prepare("SELECT id FROM prop_inspections WHERE kind = 'tenant'").get()).id;
  let board = await inspectionBoard({}, '2027-03-02');
  assert.deepEqual(board.residents.map((r) => [r.status, r.lease.tenant, r.inspection.damaged, r.portal]), [['sent', 'Ann Lee', 1, true]]);
  await assert.rejects(updateInspection(id, { notes: 'x' }, DAY, staff), /cannot change it/);
  await assert.rejects(addInspectionPhotos(id, 'Kitchen', [picture()], staff), /theirs/);
  await assert.rejects(reviewTenantInspection(id, { send_back: ' ' }, staff), /Write what is missing/);
  await reviewTenantInspection(id, { send_back: 'A picture of the leak, please' }, staff);
  assert.deepEqual([(await inspectionDue(me, DAY)).sent_back, (await tenantInspection(me, DAY)).photos.length], ['A picture of the leak, please', 1], 'what they wrote is still there');
  await addTenantPhotos(me, 'Kitchen · Sink, faucet, disposal', [picture()], DAY);
  await sendTenantInspection(me, { name: 'Ann Lee' }, '2027-03-04');
  await reviewTenantInspection(id, {}, staff);
  board = await inspectionBoard({}, '2027-03-04');
  assert.deepEqual([board.residents[0].status, (await getInspection(id)).reviewed_by], ['accepted', 'Staff']);
  assert.equal((await bookingDocs(ann.id)).filter((d) => /resident and office/.test(d.title)).length, 1, 'the same document, made again');
  const { bytes, name } = await inspectionReport(id);
  assert.ok(await pagesOf(bytes) >= 3, 'the form’s two pages, then the notes and pictures');
  assert.match(name, /^Inventory and Condition Form - Unit 101, The Gates\.pdf$/);
});

test('the resident’s one is only for a lease that began here; it closes after two weeks unless begun, and is nobody else’s', async () => {
  const { staff, u1, u2, lease, inspect } = await place();
  await inspect(u1);
  const ann = await confirmInspected((await createInspected(lease(u1, 'Ann'), staff)).id, staff);
  const old = await createBooking(lease(u2, 'Old Tenant', { from_rent_manager: true, status: 'confirmed' }), staff);
  const [a, o] = [await portal(ann), await portal(old)];
  assert.equal(await tenantInspection(o, DAY), null, 'already living there when brought over');
  assert.equal((await tenantInspection(a, '2027-03-10')).status, 'late');
  assert.equal(await tenantInspection(a, '2027-03-20'), null);
  await saveTenantInspection(a, { items: [] }, '2027-03-10');
  assert.equal((await tenantInspection(a, '2027-03-20')).status, 'late', 'begun, it can be finished');
  const [p] = await addTenantPhotos(a, 'Kitchen', [picture()], '2027-03-10');
  await assert.rejects(tenantPhoto(o, p.id), /Not found/);
  assert.ok((await getInspectionPhoto(p.id)).file_path);
  const ready = await inspectionBoard({}, '2027-03-10');
  assert.deepEqual(ready.residents.map((r) => r.lease.tenant), ['Ann']);
});

test('the Inspections page: what to inspect before a lease, who leaves, and only the person’s own buildings', async () => {
  const { staff, b, u1, u2, far, lease, inspect } = await place();
  const row = (r) => [r.unit_no, r.state, r.lease?.tenant || null];
  assert.deepEqual((await inspectionBoard({}, DAY)).before.map(row), [['5', 'todo', null], ['101', 'todo', null], ['102', 'todo', null]]);
  await inspect(u1, { draft: true });
  await inspect(u2);
  assert.deepEqual((await inspectionBoard({ building_id: b.id }, DAY)).before.map(row), [['101', 'begun', null], ['102', 'ready', null]]);
  const cal = await createInspected(lease(u2, 'Cal', { end_date: '2027-04-30' }), staff);
  assert.deepEqual((await inspectionBoard({ building_id: b.id }, DAY)).before.map(row), [['102', 'ready', 'Cal'], ['101', 'begun', null]], 'one with somebody waiting comes first');
  await confirmInspected(cal.id, staff);
  let board = await inspectionBoard({}, '2027-04-01');
  assert.deepEqual([board.move_out.length, board.living.map((r) => r.unit_no)], [0, ['102']]);
  board = await inspectionBoard({}, '2027-05-02');
  assert.deepEqual(board.move_out.map((r) => [r.unit_no, r.lease.tenant, r.day, r.late]), [['102', 'Cal', '2027-04-30', true]]);

  const limited = await withLimit({ ids: [far.building_id ?? (await db.prepare('SELECT building_id FROM prop_units WHERE id = ?').get(far.id)).building_id], whole: false }, () => inspectionBoard({}, DAY));
  assert.deepEqual(limited.before.map((r) => r.unit_no), ['5']);
  assert.equal(limited.recent.length, 0);
});
