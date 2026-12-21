import { db } from './db.js';
import { bad, bookingRef, logEvent, todayHere } from './leasing.js';
import { addInspectionRow, fileReport, getInspection, savePhotos, dropPhoto, sheetOf, KINDS } from './inspections.js';
import { areasFor, roomOf } from './inspectionForm.js';
import { leasesOf, tellOffice } from './portal.js';
import { tellTenant, tenantOf } from './tenantApp.js';

// The resident's own move-in inspection. The lease gives them 48 hours after moving in to write down
// every defect on the Inventory and Condition Form and return it; here they do it on their phone, in
// the tenant portal: room by room, with pictures, beside what the office wrote, and their typed name at
// the end. What they send is filed with the lease as that form, with both sides on it.
//
// It opens on the move-in day for a lease made here. A renewal has none, nor has somebody who already
// lived in the unit when they were brought over from Rent Manager. It can be saved part done. One sent
// after the 48 hours is taken all the same, and says the day it was sent.
// The office goes through it (Inspections): it accepts it, or sends it back with what is missing.

const OPEN_DAYS = 14; // after the move-in day, for one not begun yet
const MOST_PHOTOS = 120;
const now = () => Math.floor(Date.now() / 1000);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const text = (v, max) => String(v ?? '').trim().slice(0, max) || null;

const moveDay = (b) => b.move_in_date || b.start_date;
export const dueOn = (b) => addDays(moveDay(b), 2); // the 48 hours of the lease
const asked = (b, today) => b.status === 'confirmed' && b.stage === 'active' && !b.renewed_from && !b.import_batch && moveDay(b) <= today;
const open = (b, has, today) => asked(b, today) && (has || today <= addDays(moveDay(b), OPEN_DAYS));

const theirs = async (bookingId) => {
  const row = await db.prepare("SELECT id FROM prop_inspections WHERE booking_id = ? AND kind = 'tenant' ORDER BY id DESC LIMIT 1").get(bookingId);
  return row ? getInspection(row.id) : null;
};
/** The lease it is about, or null when there is none to do. */
async function leaseFor(account, today) {
  for (const b of await leasesOf(account.tenant_id, today)) if (asked(b, today) && open(b, !!(await theirs(b.id)), today)) return b;
  return null;
}
/** The lines they go through: those of the office's inspection, less what the unit does not have; else the form's. */
async function linesFor(b, office) {
  const items = (office?.items || []).filter((it) => roomOf(it.area));
  return items.length ? items.filter((it) => it.condition !== 'none').map((it) => it.area) : areasFor(b.unit_type);
}
const status = (i, b, today) => (i?.complete ? (i.reviewed_at ? 'accepted' : 'sent') : today > dueOn(b) ? 'late' : i ? 'begun' : 'open');
const photo = (p) => ({ id: p.id, area: p.area });

/** What the portal shows: the lines with what they marked, and beside each what the office wrote. Null when there is none to do. */
export async function tenantInspection(account, today = todayHere()) {
  const b = await leaseFor(account, today);
  if (!b) return null;
  const [i, office] = [await theirs(b.id), await sheetOf(b.id, 'move_in')];
  const items = i ? i.items : (await linesFor(b, office)).map((area) => ({ area, condition: null, note: null }));
  return {
    unit_no: b.unit_no, building: b.building, ref: bookingRef(b), move_in: moveDay(b), due: dueOn(b), status: status(i, b, today),
    items, notes: i?.notes || '', photos: (i?.photos || []).map(photo), signed_name: i?.signed_name || null, sent_on: i?.complete ? i.date : null, sent_back: i?.complete ? null : i?.sent_back || null, doc_id: i?.complete ? i.doc_id : null,
    office: office && { date: office.date, items: office.items, photos: office.photos.map(photo) },
  };
}

/** For the home page: whether there is one to do, and by when. */
export async function inspectionDue(account, today = todayHere()) {
  const b = await leaseFor(account, today);
  if (!b) return null;
  const i = await theirs(b.id);
  return i?.complete ? null : { due: dueOn(b), status: status(i, b, today), sent_back: i?.sent_back || null };
}

/** Theirs to change: begun if it was not yet, and not sent. */
async function mine(account, today) {
  const b = await leaseFor(account, today);
  if (!b) throw bad('There is no inspection to do right now.', 404);
  let i = await theirs(b.id);
  if (!i) {
    const items = (await linesFor(b, await sheetOf(b.id, 'move_in'))).map((area) => ({ area, condition: null, note: null }));
    i = await addInspectionRow({ unit_id: b.unit_id, booking_id: b.id, kind: 'tenant', tenant: b.tenant, inspected_on: today, items: JSON.stringify(items), complete: false });
  }
  if (i.complete) throw bad('You already sent your inspection. Call the office if something has to be added.', 409);
  return { b, i };
}

/** Keep what they have so far. Only the lines of the list are taken. */
export async function saveTenantInspection(account, body = {}, today = todayHere()) {
  const { i } = await mine(account, today);
  const sent = new Map((Array.isArray(body.items) ? body.items : []).map((it) => [String(it?.area), it]));
  const items = i.items.map((it) => {
    const s = sent.get(it.area);
    return s ? { area: it.area, condition: KINDS.tenant.includes(s.condition) ? s.condition : null, note: text(s.note, 500) } : it;
  });
  await db.prepare('UPDATE prop_inspections SET items = ?, notes = ? WHERE id = ? AND NOT complete').run(JSON.stringify(items), 'notes' in body ? text(body.notes, 2000) : i.notes, i.id);
  return tenantInspection(account, today);
}

export async function addTenantPhotos(account, area, files, today = todayHere()) {
  const { i } = await mine(account, today);
  if (i.photos.length + (files?.length || 0) > MOST_PHOTOS) throw bad(`That is more than ${MOST_PHOTOS} pictures. Remove some first.`);
  await savePhotos(i, area, files);
  return (await getInspection(i.id)).photos.map(photo);
}
export async function dropTenantPhoto(account, photoId, today = todayHere()) {
  const { i } = await mine(account, today);
  if (!i.photos.some((p) => p.id === Number(photoId))) throw bad('Not found', 404);
  await dropPhoto(photoId);
  return (await getInspection(i.id)).photos.map(photo);
}
/** A picture they may see: on their own inspection, or on the office's move-in inspection of their lease. */
export async function tenantPhoto(account, photoId) {
  const p = await db.prepare(`SELECT p.id, p.file_path, p.file_mime FROM prop_inspection_photos p JOIN prop_inspections i ON i.id = p.inspection_id JOIN lease_bookings b ON b.id = i.booking_id
    WHERE p.id = ? AND b.tenant_id = ? AND b.status = 'confirmed' AND i.kind IN ('tenant', 'move_in')`).get(Number(photoId) || 0, account.tenant_id);
  if (!p) throw bad('Not found', 404);
  return p;
}

/** Signed with their typed name and sent: filed with the lease, and the office is told. */
export async function sendTenantInspection(account, body = {}, today = todayHere()) {
  const { b, i } = await mine(account, today);
  const left = i.items.filter((it) => !it.condition);
  if (left.length) throw bad(`${left.length} line${left.length === 1 ? ' is' : 's are'} not marked yet. Mark ${left.length === 1 ? 'it' : 'them'}, or press "Everything else is good".`);
  const name = text(body.name, 120);
  if (!name || name.length < 3) throw bad('Type your full name to sign it.');
  const { changes } = await db.prepare('UPDATE prop_inspections SET complete = true, sent_at = ?, signed_name = ?, inspected_on = ?, sent_back = NULL, reviewed_by = NULL, reviewed_at = NULL WHERE id = ? AND NOT complete').run(now(), name, today, i.id);
  if (!changes) throw bad('You already sent your inspection.', 409);
  await logEvent(b.id, 'inspected', `${b.tenant} sent their own move-in inspection${today > dueOn(b) ? ', after the 48 hours' : ''}`);
  await fileReport(i.id, null).catch((e) => console.error('[inspections] report:', e.message));
  const found = ['damaged', 'fair'].map((c) => [c, i.items.filter((it) => it.condition === c).length]).filter(([, n]) => n).map(([c, n]) => `${n} ${c}`);
  await tellOffice(b.building_id, `Move-in inspection · Unit ${b.unit_no}`, `${b.tenant}: ${found.join(', ') || 'everything is good'}${i.photos.length ? `, ${i.photos.length} picture${i.photos.length === 1 ? '' : 's'}` : ''}`, '/?leasing=inspections', 'leasing');
  return tenantInspection(account, today);
}

// ---------- the office's side ----------

/** The residents' inspections there are: to come, late, waiting for the office, and accepted lately. `leases` and `all` as the Inspections page has them. */
export async function residentsList(leases, all, today = todayHere()) {
  const own = new Map(all.filter((i) => i.kind === 'tenant').map((i) => [i.booking_id, i]).reverse());
  const list = leases.filter((b) => b.status === 'confirmed' && (own.get(b.id)?.complete || open(b, own.has(b.id), today)));
  const accounts = new Set(list.length ? (await db.prepare("SELECT tenant_id FROM portal_accounts WHERE status = 'active' AND tenant_id = ANY(?::int[])").all(list.map((b) => b.tenant_id))).map((a) => a.tenant_id) : []);
  const rank = { sent: 0, late: 1, begun: 2, open: 2, accepted: 3 };
  return list.map((b) => {
    const i = own.get(b.id);
    return { unit_id: b.unit_id, lease: { id: b.id, ref: b.ref, tenant: b.tenant, start_date: b.start_date, end_date: b.end_date }, due: dueOn(b), status: status(i, b, today), portal: accounts.has(b.tenant_id),
      inspection: i ? { id: i.id, date: i.date, left: i.left, fair: i.fair, damaged: i.damaged } : null };
  }).sort((a, b) => rank[a.status] - rank[b.status] || b.due.localeCompare(a.due));
}

/** How many wait for the office, for the menu. `cut` narrows it to the person's own buildings. */
export const residentsWaiting = async (cut) => (await db.prepare(`SELECT count(*)::int AS n FROM prop_inspections i JOIN prop_units u ON u.id = i.unit_id
  WHERE i.kind = 'tenant' AND i.complete AND i.reviewed_at IS NULL${cut ? ` AND ${cut.sql}` : ''}`).get(...(cut?.args || []))).n;

/** The office has gone through it, or sends it back with what is missing (`send_back`: what they are asked). */
export async function reviewTenantInspection(id, body = {}, by) {
  const i = await getInspection(id);
  if (i.kind !== 'tenant') throw bad("Only a resident's own inspection is gone through like this.");
  if (!i.complete) throw bad('They have not sent it yet.', 409);
  const ask = text(body.send_back, 500);
  if ('send_back' in body && !ask) throw bad('Write what is missing: they read it in their portal.');
  if (ask) {
    await db.prepare('UPDATE prop_inspections SET complete = false, sent_back = ?, reviewed_by = NULL, reviewed_at = NULL WHERE id = ?').run(ask, i.id);
    if (i.booking_id) await logEvent(i.booking_id, 'inspected', `Their move-in inspection was sent back to ${i.tenant}: ${ask}`, by);
    tellTenant(await tenantOf(i.booking_id), { title: 'Your inspection needs a little more', body: ask, url: '/portal/inspection', tag: `inspection-${i.id}` });
  } else {
    await db.prepare('UPDATE prop_inspections SET reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(by ?? null, now(), i.id);
    if (i.booking_id) await logEvent(i.booking_id, 'inspected', `${i.tenant}'s move-in inspection was accepted`, by);
    await fileReport(i.id, by).catch((e) => console.error('[inspections] report:', e.message));
  }
  return getInspection(i.id);
}
