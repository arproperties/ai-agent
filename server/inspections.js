import { Router } from 'express';
import multer from 'multer';
import { rmSync, writeFileSync } from 'node:fs';
import { db } from './db.js';
import { DATA_DIR } from './config.js';
import { saveFile, HELD } from './properties.js';
import { bad, isDate, bookingRef, dayNo, todayHere, getBooking, confirmBooking, listBookings, logEvent, takeInspection, waitingInspection, WAITING_INSPECTION } from './leasing.js';
import { userActions } from './actions.js';
import { onlyMine } from './buildingAccess.js';
import { AIRBNB } from './stays.js';
import { areasFor, formOf, roomOf } from './inspectionForm.js';

// A unit's condition over time. Each inspection is a list of areas with photos: the make-ready (the work
// done on the empty unit before it is let), the move-in inspection (how it is handed over), the move-out
// inspection (how it was left), a full inspection (the office going through a unit somebody lives in, on
// any day it likes), and the resident's own move-in inspection, which they do on their phone
// (server/tenantInspection.js). Nothing is ever replaced: every lease adds its own, so the unit's page is
// its whole history, and any two of them can be set side by side.
//
// The office inspects the empty unit first and makes the lease after it (the boss, 2026-12-17): a move-in
// inspection with no lease waits for the unit's next one, which takes it as its own (takeInspection in
// server/leasing.js). A lease is made and confirmed only with one; a renewal is not asked, the tenant is
// already in. The unit is not vacant again until the move-out inspection (HELD, server/properties.js).
//
// The areas are the lines of the lease's own Inventory and Condition Form (server/inspectionForm.js), so
// a move-in fills that form in the lease package, pictures and all, and a finished move-out or full
// inspection is filed with the lease's documents (fileReport).
// An inspection can be saved part done and finished later (`complete` says which). While it is being
// filled in it is sent with `draft`, so it is not finished by its last tick but by the Finish button.

const RATED = ['good', 'fair', 'damaged', 'none']; // none: the unit has no such thing
export const KINDS = { make_ready: ['done', 'pending'], move_in: RATED, move_out: RATED, full: RATED, tenant: RATED };
// What a new make-ready starts with, as the inspection screen lists them (client/src/components/Inspections.jsx).
export const USUAL_AREAS = { make_ready: ['Cleaning', 'Painting', 'Repairs', 'AC service', 'Pest control', 'Locks & keys'] };
const NAME = { make_ready: 'make-ready', move_in: 'move-in inspection', move_out: 'move-out inspection', full: 'full inspection', tenant: 'own move-in inspection' };
const PICTURE = /^image\/(png|jpe?g|webp|gif)$/;
const PHOTO_DIR = `${DATA_DIR}/properties/inspections`;
const DOC_DIR = `${DATA_DIR}/leasing`; // where a lease's documents are
const MAX_AREAS = 150;
const text = (v, max) => String(v ?? '').trim().slice(0, max) || null;

const SELECT = `SELECT i.id, i.unit_id, i.booking_id, i.kind, to_char(i.inspected_on, 'YYYY-MM-DD') AS date, i.tenant, i.notes, i.items, i.complete, i.not_inspected,
    i.created_at, i.sent_at, i.signed_name, i.sent_back, i.reviewed_at, i.doc_id, r.name AS reviewed_by, w.name AS done_by, to_char(b.start_date, 'YYYY-MM-DD') AS start_date
  FROM prop_inspections i
  LEFT JOIN users w ON w.id = i.created_by
  LEFT JOIN users r ON r.id = i.reviewed_by
  LEFT JOIN lease_bookings b ON b.id = i.booking_id`;
const shape = ({ start_date, items, ...i }, photos = []) => ({ ...i, ref: i.booking_id ? bookingRef({ id: i.booking_id, start_date }) : null,
  items: JSON.parse(items || '[]'), photos: photos.filter((p) => p.inspection_id === i.id).map(({ inspection_id, ...p }) => p) });

export async function getInspection(id) {
  const i = await db.prepare(`${SELECT} WHERE i.id = ?`).get(Number(id) || 0);
  if (!i) throw bad('That inspection was not found.', 404);
  return shape(i, await db.prepare('SELECT id, inspection_id, area FROM prop_inspection_photos WHERE inspection_id = ? ORDER BY id').all(i.id));
}

/** A lease's inspection of one kind with its pictures' files, as the PDFs need it; null when there is none, or it is not finished. */
export async function sheetOf(bookingId, kind) {
  const i = await db.prepare(`${SELECT} WHERE i.booking_id = ? AND i.kind = ? AND i.complete ORDER BY i.inspected_on DESC, i.id DESC LIMIT 1`).get(Number(bookingId) || 0, kind);
  return i ? withFiles(i) : null;
}
const withFiles = async (i) => ({ ...shape(i, await db.prepare('SELECT id, inspection_id, area, file_path FROM prop_inspection_photos WHERE inspection_id = ? ORDER BY id').all(i.id)),
  reviewed_on: i.reviewed_at ? new Date(Number(i.reviewed_at) * 1000).toISOString().slice(0, 10) : null });

const mustBeUnit = async (id) => {
  const u = await db.prepare(`SELECT u.id, u.unit_no, u.type, u.floor, bl.id AS building_id, bl.company_id, bl.name AS building
    FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id WHERE u.id = ?`).get(Number(id) || 0);
  if (!u) throw bad('Unit not found', 404);
  return u;
};

/** The areas as sent, each with a rating this kind allows. Unrated work in a make-ready is pending; an unrated area of an inspection is still to be looked at. */
function areas(kind, list) {
  if (!Array.isArray(list) || !list.length) throw bad('Add at least one area.');
  if (list.length > MAX_AREAS) throw bad(`An inspection can have ${MAX_AREAS} areas.`);
  const seen = new Set();
  return list.map((it) => {
    const area = text(it?.area, 90);
    if (!area) throw bad('Every area needs a name.');
    if (seen.has(area.toLowerCase())) throw bad(`${area} is on the list twice.`);
    seen.add(area.toLowerCase());
    const condition = KINDS[kind].includes(it.condition) ? it.condition : kind === 'make_ready' ? 'pending' : null;
    return { area, condition, note: text(it.note, 500) };
  });
}

function fields(kind, body, today, finished = false) { // `finished`: it was already, so a save on the way does not open it again
  const date = String(body.date ?? '').trim() || today;
  if (!isDate(date)) throw bad('The date is not a date.');
  if (date > today) throw bad('The date cannot be in the future.');
  const items = areas(kind, body.items);
  return { inspected_on: date, notes: text(body.notes, 2000), items: JSON.stringify(items), complete: (!body.draft || finished) && items.every((it) => it.condition && it.condition !== 'pending') };
}

/**
 * Write down a unit's condition. With `booking_id` it is that lease's inspection (one move-in
 * and one move-out each, and as many full ones as the office likes); a make-ready belongs to the unit
 * alone, and so does a move-in until a lease is made for it.
 */
export async function addInspection(unitId, body = {}, by, today = todayHere()) {
  const unit = await mustBeUnit(unitId);
  const kind = body.kind;
  if (!KINDS[kind] || kind === 'tenant') throw bad('An inspection is a make-ready, a move-in, a move-out or a full one.');
  // Nothing sent: the lines of the lease's form for a unit of this type.
  const usual = () => (kind === 'make_ready' ? USUAL_AREAS.make_ready : areasFor(unit.type)).map((area) => ({ area }));
  const row = { ...fields(kind, { ...body, items: body.items ?? usual() }, today), unit_id: unit.id, kind, created_by: by ?? null };
  if (kind === 'full' && !body.booking_id) { // the lease of whoever lives there
    const id = await leaseOf(unit.id, today);
    const b = id && await getBooking(id);
    if (b?.status === 'confirmed' && b.start_date <= today && !b.moved_out) body = { ...body, booking_id: id };
  }
  if (body.booking_id && kind !== 'make_ready') {
    const b = await getBooking(body.booking_id);
    if (b.unit_id !== unit.id) throw bad('That lease is for another unit.');
    if (kind !== 'full' && await db.prepare('SELECT 1 FROM prop_inspections WHERE booking_id = ? AND kind = ?').get(b.id, kind)) throw bad(`${b.ref} already has its ${NAME[kind]}. Open it to change it.`, 409);
    if (b.status === 'cancelled') throw bad('That lease is cancelled.', 409);
    if (['move_out', 'full'].includes(kind) && b.status !== 'confirmed') throw bad(`A ${NAME[kind]} is for a confirmed lease.`, 409);
    row.booking_id = b.id;
    row.tenant = b.tenant;
  }
  const { id } = await addInspectionRow(row);
  await keepUp(id, by, today);
  return getInspection(id);
}

export async function addInspectionRow(row) {
  const cols = Object.keys(row);
  const { id } = await db.prepare(`INSERT INTO prop_inspections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
  return getInspection(id);
}

/** Change its date, notes or areas. Photos of an area that is taken off, or renamed, go with it. */
export async function updateInspection(id, body = {}, today = todayHere(), by = null) {
  const now = await getInspection(id);
  if (now.kind === 'tenant') throw bad("This is the resident's own inspection, so the office cannot change it. Send it back to them instead.", 409);
  const row = fields(now.kind, { date: now.date, notes: now.notes, items: now.items, ...body }, today, now.complete);
  // A move-out closed with nobody inspecting it, now inspected after all: the lease stays closed while it is filled in.
  const still = now.not_inspected && !row.complete;
  await db.prepare('UPDATE prop_inspections SET inspected_on = ?, notes = ?, items = ?, complete = ?, not_inspected = ? WHERE id = ?').run(row.inspected_on, row.notes, row.items, row.complete || still, still, now.id);
  const kept = places(JSON.parse(row.items));
  for (const p of now.photos.filter((p) => !kept.has(p.area))) await dropPhoto(p.id);
  await keepUp(now.id, by, today);
  return getInspection(id);
}

/**
 * The tenant has moved out and nobody inspected the unit: the lease is closed as a move-out inspection closes it (the
 * unit can be made ready, and let again), with nothing rated and no report. One that was filled in only to close the lease
 * is changed to this: its ratings go, its notes and pictures stay. It can still be inspected later (updateInspection).
 */
export async function movedOut(bookingId, { date, note } = {}, by, today = todayHere(), { mayEdit = true } = {}) {
  const b = await getBooking(bookingId);
  if (b.status !== 'confirmed') throw bad('Only a confirmed lease can be closed as moved out.', 409);
  const on = String(date ?? '').trim() || (b.end_date < today ? b.end_date : today);
  if (!isDate(on)) throw bad('The date is not a date.');
  if (on > today) throw bad('The date cannot be in the future.');
  if (on < b.start_date) throw bad('That is before the lease started.');
  const had = await db.prepare("SELECT id, items, notes, doc_id, complete FROM prop_inspections WHERE booking_id = ? AND kind = 'move_out' ORDER BY id DESC LIMIT 1").get(b.id);
  if (had?.complete && !mayEdit) throw bad('The move-out inspection is finished. Changing it needs somebody who can edit.', 403);
  const unit = await mustBeUnit(b.unit_id);
  const items = JSON.stringify((had ? JSON.parse(had.items || '[]') : areasFor(unit.type).map((area) => ({ area }))).map((it) => ({ area: it.area, condition: null, note: it.note || null })));
  const notes = text(note, 2000);
  let id = had?.id;
  if (had) {
    await db.prepare('UPDATE prop_inspections SET inspected_on = ?, items = ?, notes = coalesce(?, notes), complete = true, not_inspected = true, doc_id = NULL WHERE id = ?').run(on, items, notes, had.id);
    // The report it had said the unit was rated: it goes from the lease's documents.
    const doc = had.doc_id && await db.prepare('DELETE FROM lease_documents WHERE id = ? RETURNING file_path').get(had.doc_id);
    if (doc?.file_path) rmSync(doc.file_path, { force: true });
  } else ({ id } = await addInspectionRow({ unit_id: unit.id, booking_id: b.id, tenant: b.tenant, kind: 'move_out', inspected_on: on, items, notes, complete: true, not_inspected: true, created_by: by ?? null }));
  await logEvent(b.id, 'moved_out', `Moved out ${on}, not inspected`, by);
  await keepUp(id, by, today);
  // The lease may still run after the day they left, and its rent with it: the office is told to end it then.
  const { heldOf } = await import('./airbnb.js');
  return { ...(await getInspection(id)), lease_end: b.end_date > on ? b.end_date : null, taken: await heldOf(unit.id) };
}

/** Where a picture can be: under a line of the inspection, or under one of its rooms. */
export const places = (items) => new Set(items.flatMap((it) => [it.area, roomOf(it.area)]).filter(Boolean));

/**
 * After an inspection is saved. A finished move-in with no lease goes to the lease that waits for it, if
 * there is one. A draft's contract is made again, with its form filled and its pictures; what is found
 * once the lease is confirmed is filed with the lease's documents. None of this ever stops the save.
 */
async function keepUp(id, by, today = todayHere()) {
  try {
    let i = await getInspection(id);
    if (!i.complete) return;
    if (i.kind === 'move_in' && !i.booking_id) {
      const waiting = await db.prepare(`SELECT b.id FROM lease_bookings b WHERE b.unit_id = ? AND b.status = 'draft' AND b.renewed_from IS NULL AND b.import_batch IS NULL
        AND NOT EXISTS (SELECT 1 FROM prop_inspections m WHERE m.booking_id = b.id AND m.kind = 'move_in') ORDER BY (b.reserved_on IS NULL), b.start_date, b.id`).all(i.unit_id);
      const b = waiting.length && await getBooking(waiting[0].id);
      if (b && (b.reserved_on || waiting.length === 1) && await takeInspection(b, by, today)) i = await getInspection(id);
    }
    if (i.kind === 'move_out') await (await import('./makeReady.js')).afterMoveOut(i, by); // the cleaner can be sent
    if (!i.booking_id) return;
    const b = await getBooking(i.booking_id);
    if (i.kind === 'move_in' && b.status === 'draft') {
      const { keepContract } = await import('./leaseContract.js');
      await keepContract(b.id, by, { onlyIfKept: true });
    } else if (b.status === 'confirmed' && !i.not_inspected) await fileReport(i.id, by);
  } catch (e) { console.error(`[inspections] ${id}:`, e.message); }
}

/**
 * One inspection as a PDF. A move-in, a move-out and the resident's own are the lease's Inventory and
 * Condition Form, with both sides of the move-in on it; the others are a report of their own.
 */
export async function inspectionReport(id) {
  const row = await db.prepare(`${SELECT} WHERE i.id = ?`).get(Number(id) || 0);
  if (!row) throw bad('That inspection was not found.', 404);
  if (row.not_inspected) throw bad('Nobody inspected this one, so it has no report.', 409);
  const i = await withFiles(row);
  const unit = await mustBeUnit(i.unit_id);
  const b = i.booking_id ? await getBooking(i.booking_id) : null;
  const who = { tenant: i.tenant, unit_no: unit.unit_no, building: unit.building, ref: i.ref, move_in: b && (b.move_in_date || b.start_date) };
  const { inspectionPdf } = await import('./inspectionPdf.js');
  if (!['move_in', 'move_out', 'tenant'].includes(i.kind)) return inspectionPdf({ kind: 'report', who, other: i });
  return inspectionPdf({ kind: 'form', who,
    office: i.kind === 'move_in' ? i : b && await sheetOf(b.id, 'move_in'),
    tenant: i.kind === 'tenant' ? i : b && await sheetOf(b.id, 'tenant'),
    out: i.kind === 'move_out' ? i : null });
}

/** Keep the inspection's PDF with its lease's documents; made again over the same file after a change. The resident's own is theirs to see too. */
export async function fileReport(id, by) {
  const i = await getInspection(id);
  if (!i.booking_id || i.kind === 'make_ready') return null;
  const { bytes, name } = await inspectionReport(id);
  const on = `${i.date.slice(5, 7)}/${i.date.slice(8)}/${i.date.slice(0, 4)}`;
  const title = `${{ move_in: 'Move-In Inspection', tenant: 'Move-In Inspection (resident and office)', move_out: 'Move-Out Inspection', full: 'Full Inspection' }[i.kind]} ${on}`;
  const had = i.doc_id && await db.prepare('SELECT id, file_path FROM lease_documents WHERE id = ?').get(i.doc_id);
  if (had?.file_path) {
    writeFileSync(had.file_path, bytes);
    await db.prepare('UPDATE lease_documents SET title = ?, file_name = ? WHERE id = ?').run(title, name, had.id);
    return had.id;
  }
  const row = { booking_id: i.booking_id, title, category: 'lease', uploaded_by: by ?? null, tenant_visible: i.kind === 'tenant',
    ...saveFile({ buffer: bytes, originalname: name, mimetype: 'application/pdf' }, DOC_DIR) };
  const cols = Object.keys(row);
  const made = await db.prepare(`INSERT INTO lease_documents (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
  await db.prepare('UPDATE prop_inspections SET doc_id = ? WHERE id = ?').run(made.id, i.id);
  await logEvent(i.booking_id, 'document_added', title, by);
  return made.id;
}

export async function removeInspection(id) {
  // Its report among the lease's documents goes with it.
  const files = await db.prepare(`SELECT file_path FROM prop_inspection_photos WHERE inspection_id = ?
    UNION ALL SELECT d.file_path FROM lease_documents d JOIN prop_inspections i ON i.doc_id = d.id WHERE i.id = ? AND d.file_path IS NOT NULL`).all(Number(id) || 0, Number(id) || 0);
  await db.prepare('DELETE FROM lease_documents WHERE id = (SELECT doc_id FROM prop_inspections WHERE id = ?)').run(Number(id) || 0);
  const r = await db.prepare('DELETE FROM prop_inspections WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('That inspection was not found.', 404);
  for (const f of files) rmSync(f.file_path, { force: true });
  return { ok: true };
}

/** Add pictures under one of its areas, or under a room: as many as are sent. */
export async function addInspectionPhotos(id, area, files, by = null) {
  const i = await getInspection(id);
  if (i.kind === 'tenant') throw bad("This is the resident's own inspection: the pictures on it are theirs.", 409);
  await savePhotos(i, area, files);
  await keepUp(i.id, by);
  return getInspection(i.id);
}

export async function savePhotos(i, area, files) {
  const at = String(area ?? '').trim();
  if (!places(i.items).has(at)) throw bad('That area is not on this inspection.');
  if (!files?.length) throw bad('Choose a picture.');
  for (const f of files) if (!PICTURE.test(f.mimetype || '')) throw bad(`${f.originalname} is not a picture.`);
  for (const file of files) {
    const f = saveFile(file, PHOTO_DIR);
    await db.prepare('INSERT INTO prop_inspection_photos (inspection_id, area, file_path, file_mime) VALUES (?, ?, ?, ?)').run(i.id, at, f.file_path, f.file_mime);
  }
}

export const getInspectionPhoto = async (id) => {
  const p = await db.prepare('SELECT id, file_path, file_mime FROM prop_inspection_photos WHERE id = ?').get(Number(id) || 0);
  if (!p) throw bad('Not found', 404);
  return p;
};

export async function dropPhoto(id) {
  const p = await getInspectionPhoto(id);
  await db.prepare('DELETE FROM prop_inspection_photos WHERE id = ?').run(p.id);
  rmSync(p.file_path, { force: true });
  return { ok: true };
}
export async function removeInspectionPhoto(id, by = null) {
  const i = await db.prepare('SELECT i.id, i.kind FROM prop_inspections i JOIN prop_inspection_photos p ON p.inspection_id = i.id WHERE p.id = ?').get(Number(id) || 0);
  if (i?.kind === 'tenant') throw bad("This is the resident's own inspection: the pictures on it are theirs.", 409);
  const gone = await dropPhoto(id);
  await keepUp(i.id, by);
  return gone;
}

/**
 * Whether the unit has to be made ready before it is let again: its last tenant has moved
 * out, or a make-ready was begun, and no finished make-ready or move-in has come since.
 */
export const needsMakeReady = (list) => {
  const last = list.find((i) => i.kind !== 'full' && i.kind !== 'tenant'); // newest first
  return !!last && (last.kind === 'move_out' ? last.complete : last.kind === 'make_ready' && !last.complete);
};

/**
 * What comes next for the unit, given the lease it is about. An empty unit is made ready first, then
 * inspected, then its lease is made (`lease`, with `waiting`: the inspection no lease has yet), then the
 * draft is confirmed (`confirm`), then the move-out. `late` once the day it was due has gone by.
 * A unit not made ready: the make-ready is first, and the move-in inspection can be done as well
 * (`also`); once a lease's first day has gone, it is too late for a make-ready.
 * A renewal has no move-in: the tenant is already in.
 */
export function nextStep(list, lease, today = todayHere(), waiting = false) {
  const last = list.find((i) => ['make_ready', 'move_out'].includes(i.kind)); // newest first; a move-in begun since does not undo the make-ready
  const ready = last?.kind === 'make_ready' && last.complete;
  if (!lease || lease.status === 'cancelled' || lease.moved_out) return waiting ? { kind: 'lease' } : ready ? { kind: 'move_in', late: false } : { kind: 'make_ready', also: 'move_in' };
  if (!lease.moved_in && !lease.renewed_from && !(waiting && lease.status === 'draft')) {
    if (!ready && today <= lease.start_date) return { kind: 'make_ready', also: 'move_in' };
    return { kind: 'move_in', late: today > lease.start_date };
  }
  return lease.status === 'draft' ? { kind: 'confirm' } : { kind: 'move_out', late: today > lease.end_date };
}

/**
 * The lease a unit's page is about when it is not opened from one: the tenant who is in; else
 * the confirmed lease to come; else a draft waiting for its move-in; else the one that last ended.
 */
export async function leaseOf(unitId, today) {
  const one = async (where, order) => (await db.prepare(`SELECT id FROM lease_bookings WHERE unit_id = ? AND ${where} ORDER BY ${order} LIMIT 1`).get(unitId, today))?.id;
  const last = await one("status = 'confirmed' AND start_date <= ?", 'start_date DESC, id DESC');
  if (last && !(await getBooking(last)).moved_out) return last;
  return (await one("status = 'confirmed' AND start_date > ?", 'start_date, id')) || (await one("status = 'draft' AND end_date >= ?", '(reserved_on IS NULL), start_date, id')) || last;
}

/**
 * One unit's whole history, newest first, and what comes next. `bookingId` is the lease it was
 * opened from; without one it is the unit's own (leaseOf).
 */
export async function unitInspections(unitId, bookingId, today = todayHere()) {
  const unit = await mustBeUnit(unitId);
  const leaseId = Number(bookingId) || await leaseOf(unit.id, today);
  const lease = leaseId ? await getBooking(leaseId) : null;
  if (lease && lease.unit_id !== unit.id) throw bad('That lease is for another unit.');
  const photos = await db.prepare(`SELECT p.id, p.inspection_id, p.area FROM prop_inspection_photos p
    JOIN prop_inspections i ON i.id = p.inspection_id WHERE i.unit_id = ? ORDER BY p.id`).all(unit.id);
  const list = (await db.prepare(`${SELECT} WHERE i.unit_id = ? ORDER BY i.inspected_on DESC, i.id DESC`).all(unit.id)).map((i) => shape(i, photos));
  const waiting = await waitingInspection(unit.id, today);
  return { unit, lease, next: nextStep(list, lease, today, !!waiting), needs_make_ready: needsMakeReady(list), turn: (await (await import('./makeReady.js')).turnBoard({ unit_id: unit.id }, today)).find((t) => !t.ready_at) || null, waiting, list, form: formOf(unit.type),
    taken: !lease || lease.moved_out || lease.end_date < today ? await (await import('./airbnb.js')).heldOf(unit.id) : null }; // the mark on an Airbnb unit nobody has any more
}

/** A draft is confirmed once its unit was inspected; a renewal is not asked. The form and Riley both confirm through here. */
export async function confirmInspected(id, by) {
  const b = await getBooking(id);
  if (b.status === 'draft' && !b.renewed_from && !b.moved_in && !(await takeInspection(b, by))) throw bad('Do the move-in inspection first, then confirm the lease.', 409);
  return confirmBooking(id, by);
}

// ---------- the Inspections page ----------

const SOON = 14; // days before a lease ends that its move-out inspection is listed

/**
 * What there is to inspect, over the person's own buildings: the empty units, with whether each was inspected
 * for its next lease and who waits for it; the move-outs; the units being cleaned and repaired after one (server/makeReady.js); the units people live in, with the day each was last
 * gone through (no day is ever due: the office does one when it wants to); the residents' own move-in
 * inspections; and the last ones done.
 */
export async function inspectionBoard({ building_id } = {}, today = todayHere()) {
  const mine = onlyMine('bl.id');
  const only = Number(building_id) ? { sql: 'bl.id = ?', args: [Number(building_id)] } : null;
  const cut = [mine, only].filter(Boolean);
  const also = cut.map((c) => ` AND ${c.sql}`).join('');
  const args = cut.flatMap((c) => c.args);
  const units = await db.prepare(`SELECT u.id AS unit_id, u.unit_no, u.type, u.blocked, ${AIRBNB('u.id')} AS airbnb, bl.id AS building_id, bl.company_id, bl.name AS building, ${WAITING_INSPECTION('u.id')} AS waiting
    FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id WHERE NOT u.blocked${also}
    ORDER BY bl.name, NULLIF(regexp_replace(u.unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, u.unit_no`).all(today, ...args);
  const here = new Set(units.map((u) => u.unit_id));
  const leases = (await listBookings({}, today)).filter((b) => here.has(b.unit_id) && b.status !== 'cancelled');
  const all = (await db.prepare(`${SELECT} JOIN prop_units u ON u.id = i.unit_id JOIN prop_buildings bl ON bl.id = u.building_id WHERE true${also} ORDER BY i.inspected_on DESC, i.id DESC`).all(...args)).map((i) => {
    const { items, ...rest } = shape(i);
    const n = (c) => items.filter((it) => it.condition === c).length;
    return { ...rest, lines: items.length, left: items.filter((it) => !it.condition || it.condition === 'pending').length, fair: n('fair'), damaged: n('damaged') };
  });
  const housing = new Set((await db.prepare('SELECT id FROM lease_tenants WHERE housing').all()).map((t) => t.id));
  const held = new Set((await db.prepare(`SELECT b.id FROM lease_bookings b WHERE b.status = 'confirmed' AND b.end_date < ?::date AND ${HELD}`).all(today)).map((b) => b.id));
  const of = (u) => ({ unit_id: u.unit_id, unit_no: u.unit_no, type: u.type, building_id: u.building_id, company_id: u.company_id, building: u.building });
  const lease = (b) => b && { id: b.id, ref: b.ref, tenant: b.tenant, stage: b.stage, start_date: b.start_date, end_date: b.end_date };
  const out = { today, before: [], move_out: [], turns: [], living: [], residents: [], recent: [] };
  for (const u of units) {
    const its = all.filter((i) => i.unit_id === u.unit_id);
    const own = leases.filter((b) => b.unit_id === u.unit_id);
    const inside = own.filter((b) => b.status === 'confirmed' && b.start_date <= today && !b.moved_out && (b.end_date >= today || held.has(b.id))).sort((a, b) => b.start_date.localeCompare(a.start_date))[0];
    const coming = own.filter((b) => b !== inside && (b.status === 'draft' ? b.end_date >= today : b.start_date > today) && !b.renewed_from).sort((a, b) => (a.status === 'draft' && !a.reserved_on) - (b.status === 'draft' && !b.reserved_on) || a.start_date.localeCompare(b.start_date))[0];
    if (inside) {
      const done = (kinds) => its.find((i) => kinds.includes(i.kind) && i.complete && i.date <= today);
      const begun = its.find((i) => i.kind === 'full' && !i.complete);
      const last = done(['full', 'move_in']);
      const leaves = [inside.end_date, inside.expected_move_out].filter(Boolean).sort()[0];
      const stays = own.some((b) => b.renewed_from === inside.id);
      out.living.push({ ...of(u), lease: lease(inside), housing: housing.has(inside.tenant_id), last: last ? { id: last.id, kind: last.kind, date: last.date, damaged: last.damaged, days: dayNo(today) - dayNo(last.date) } : null, begun: begun ? { id: begun.id, left: begun.left } : null });
      if (!stays && dayNo(leaves) - dayNo(today) <= SOON) {
        const i = its.find((x) => x.kind === 'move_out' && x.booking_id === inside.id);
        out.move_out.push({ ...of(u), lease: lease(inside), day: leaves, late: leaves < today, begun: i ? { id: i.id, left: i.left } : null });
      }
    } else {
      const i = coming ? its.find((x) => x.kind === 'move_in' && x.booking_id === coming.id) : null;
      const free = u.waiting ? its.find((x) => x.id === u.waiting) : its.find((x) => x.kind === 'move_in' && !x.booking_id && !x.complete);
      const sheet = i || free;
      if (u.airbnb && !coming && !sheet) continue; // let by the night: not waiting for a lease
      const work = its.find((x) => ['make_ready', 'move_out'].includes(x.kind));
      out.before.push({ ...of(u), lease: lease(coming), state: coming?.status === 'confirmed' && (coming.moved_in || coming.renewed_from) ? 'leased' : sheet?.complete ? 'ready' : sheet ? 'begun' : 'todo',
        inspection: sheet ? { id: sheet.id, date: sheet.date, left: sheet.left, damaged: sheet.damaged } : null, make_ready: work ? (work.kind === 'make_ready' && work.complete ? 'done' : 'todo') : null });
    }
  }
  const place = new Map(units.map((u) => [u.unit_id, u]));
  const rank = { begun: 0, todo: 1, ready: 2 };
  out.before = out.before.filter((r) => r.state !== 'leased').sort((a, b) => !a.lease - !b.lease || (a.lease ? a.lease.start_date.localeCompare(b.lease.start_date) : rank[a.state] - rank[b.state]));
  out.move_out.sort((a, b) => a.day.localeCompare(b.day));
  out.living.sort((a, b) => !a.begun - !b.begun || (a.last?.date || '').localeCompare(b.last?.date || ''));
  out.turns = await (await import('./makeReady.js')).turnBoard({ building_id }, today);
  const { residentsList } = await import('./tenantInspection.js');
  out.residents = (await residentsList(leases, all, today)).map((r) => ({ ...of(place.get(r.unit_id)), ...r }));
  out.recent = all.filter((i) => i.complete && place.has(i.unit_id)).slice(0, 60).map((i) => ({ ...of(place.get(i.unit_id)), id: i.id, kind: i.kind, date: i.date, tenant: i.tenant, ref: i.ref, not_inspected: i.not_inspected, done_by: i.kind === 'tenant' ? i.signed_name : i.done_by, fair: i.fair, damaged: i.damaged }));
  return out;
}

export const inspectionRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_PHOTOS = 10; // in one go; more can be added after
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: MAX_PHOTOS } });

inspectionRoutes.get('/units/:id/inspections', wrap(async (req, res) => res.json(await unitInspections(req.params.id, req.query.booking))));
inspectionRoutes.post('/units/:id/inspections', wrap(async (req, res) => res.json(await addInspection(req.params.id, req.body, req.user.id))));
inspectionRoutes.get('/inspections', wrap(async (req, res) => {
  if (!req.query.count) return res.json(await inspectionBoard(req.query));
  const { residentsWaiting } = await import('./tenantInspection.js');
  res.json({ waiting: await residentsWaiting(onlyMine('u.building_id')) }); // for the menu
}));
inspectionRoutes.get('/inspections/:id/report', wrap(async (req, res) => {
  const { bytes, name } = await inspectionReport(req.params.id);
  res.setHeader('Content-Disposition', `inline; filename="${name.replace(/[^\x20-\x7E]/g, '')}"`);
  res.type('application/pdf').send(bytes);
}));
// The resident's own: gone through by the office, or sent back to them with what is missing.
inspectionRoutes.post('/inspections/:id/review', wrap(async (req, res) => {
  const { reviewTenantInspection } = await import('./tenantInspection.js');
  res.json(await reviewTenantInspection(req.params.id, req.body, req.user.id));
}));
inspectionRoutes.put('/inspections/:id', wrap(async (req, res) => res.json(await updateInspection(req.params.id, req.body, undefined, req.user.id))));
inspectionRoutes.delete('/inspections/:id', wrap(async (req, res) => res.json(await removeInspection(req.params.id))));
inspectionRoutes.post('/inspections/:id/photos', upload.array('photos', MAX_PHOTOS), wrap(async (req, res) => res.json(await addInspectionPhotos(req.params.id, req.body?.area, req.files, req.user.id))));
inspectionRoutes.delete('/inspection-photos/:id', wrap(async (req, res) => res.json(await removeInspectionPhoto(req.params.id, req.user.id))));
inspectionRoutes.post('/bookings/:id/moved-out', wrap(async (req, res) => res.json(await movedOut(req.params.id, req.body, req.user.id, undefined, { mayEdit: (await userActions(req.user)).includes('edit') }))));
// Ahead of the plain confirm in leasing.js: the form's Confirm goes through the inspection.
inspectionRoutes.post('/bookings/:id/confirm', wrap(async (req, res) => res.json(await confirmInspected(req.params.id, req.user.id))));
inspectionRoutes.get('/inspection-photos/:id', wrap(async (req, res) => {
  const p = await getInspectionPhoto(req.params.id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); // a photo never changes; a new one has a new address
  res.type(p.file_mime).sendFile(p.file_path);
}));
