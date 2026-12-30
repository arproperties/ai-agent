import { Router } from 'express';
import { PRICE } from './rentPrices.js';
import { db } from './db.js';
import { bad, isDate, bookingRef, todayHere } from './leasing.js';
import { usPhone } from './usFormat.js';
import { msHere, clockHere } from './leasingRegion.js';
import { onlyMine } from './buildingAccess.js';
import { agreedNumbers } from './textConsent.js';

// Prospects: people interested in a unit, before they are tenants (Rent Manager's Prospects).
// A prospect is a name and a way to reach them, what they want and when, and how far along
// they are. No tenant is made for one: Make lease opens the lease form filled in from it, and
// the lease saved from it is booking_id (makeBooking and freeProspect in leasing.js). "Leased" is never typed:
// a prospect is leased while that lease is there and not cancelled, so a draft deleted or a
// lease cancelled puts it back where it was.

export const STATUSES = [['new', 'New'], ['viewing', 'Tour booked'], ['applied', 'Applied'], ['lost', 'Lost']];
const KEYS = STATUSES.map(([k]) => k);
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max) || null;
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;

const SELECT = `SELECT p.id, p.full_name, p.phone, p.email, p.building_id, p.unit_id, ${day('p.move_in_date')} AS move_in_date, p.source,
    p.status, p.lost_reason, p.notes, ${day('p.follow_up')} AS follow_up, p.viewing_at, p.waitlist_at, p.texts_ok, p.offers_ok, p.asked_at, p.asked_what, p.asked_how, p.booking_id, ${PRICE} AS price, p.created_by, p.created_at,
    bl.name AS building, bl.company_id, u.unit_no, b.status AS lease_status, b.reserved_on, ${day('b.start_date')} AS lease_start,
    r.body AS reply, r.created_at AS reply_at
  FROM lease_prospects p
  LEFT JOIN prop_buildings bl ON bl.id = p.building_id
  LEFT JOIN prop_units u ON u.id = p.unit_id
  LEFT JOIN lease_bookings b ON b.id = p.booking_id
  LEFT JOIN LATERAL (SELECT m.body, m.created_at FROM sms_messages m WHERE m.prospect_id = p.id AND m.direction = 'in' ORDER BY m.id DESC LIMIT 1) r ON true`;
const agreements = async () => ({ texts: await agreedNumbers('texts'), offers: await agreedNumbers('offers') });
const shape = ({ lease_status, lease_start, reserved_on, ...p }, today, agreed) => {
  const leased = !!p.booking_id && lease_status !== 'cancelled';
  // The viewing as the clock there shows it, for the form and the card.
  if (p.viewing_at) { const c = clockHere(p.viewing_at); p.viewing_date = c.date; p.viewing_time = c.time; }
  const due = !leased && p.status !== 'lost' && !!p.follow_up && p.follow_up <= today;
  // overdue: the follow-up day is past, by the business's day (the browser's may differ).
  // reserved: a unit is held for them on a deposit, and the lease is not confirmed yet.
  // waiting: on the waitlist (server/waitlist.js) until they are leased or lost.
  // texts_agreed, offers_agreed: a yes from this number anywhere, their own application included (server/textConsent.js).
  return { ...p, texts_agreed: agreed.texts.has(p.phone), offers_agreed: agreed.offers.has(p.phone), leased, reserved: leased && lease_status === 'draft' && !!reserved_on, waiting: !!p.waitlist_at && !leased && p.status !== 'lost', lease_ref: leased ? bookingRef({ id: p.booking_id, start_date: lease_start }) : null, due, overdue: due && p.follow_up < today };
};

export async function getProspect(id, today = todayHere()) {
  const p = await db.prepare(`${SELECT} WHERE p.id = ?`).get(Number(id) || 0);
  if (!p) throw bad('Prospect not found', 404);
  return shape(p, today, await agreements());
}

/** The fields sent, checked against what the prospect has now (`was`; none for a new one). */
async function fields(body = {}, was = null) {
  const out = {};
  for (const f of ['full_name', 'phone', 'email', 'source', 'lost_reason']) if (f in body) out[f] = text(body[f]);
  if ('notes' in body) out.notes = text(body.notes, 4000);
  if (out.phone) out.phone = usPhone(out.phone);
  for (const [f, name] of [['move_in_date', 'The move-in date'], ['follow_up', 'The follow-up date']]) {
    if (!(f in body)) continue;
    const v = String(body[f] ?? '').trim();
    if (v && !isDate(v)) throw bad(`${name} is not a date.`);
    out[f] = v || null;
  }
  // The viewing booked: its date and its time on the clock where the business is (or unix ms); no date takes it off.
  if ('viewing_at' in body || 'viewing_date' in body) {
    const v = body.viewing_at;
    const date = String(body.viewing_date ?? '').trim();
    if ('viewing_date' in body ? !date : v == null || v === '') out.viewing_at = null;
    else {
      const ms = 'viewing_date' in body ? msHere(date, String(body.viewing_time ?? '').trim()) : Number(v);
      if (!Number.isFinite(ms) || !ms) throw bad('Give the tour a date and a time.');
      out.viewing_at = ms;
      if (!('status' in body) && (!was || was.status === 'new')) out.status = 'viewing';
    }
  }
  if ('status' in body) {
    if (!KEYS.includes(body.status)) throw bad(`Unknown status: ${body.status}`);
    out.status = body.status;
  }
  // On the waitlist from now, keeping the place of one already there; or off it.
  if ('waitlist' in body) {
    if (!body.waitlist) Object.assign(out, { waitlist_at: null, told_at: null, told_unit_id: null, told_how: null });
    else if (!was?.waitlist_at) out.waitlist_at = Date.now();
  }
  for (const f of ['texts_ok', 'offers_ok']) if (f in body) out[f] = !!body[f];
  // The unit says the building; a building alone is fine, and a building changed drops a unit not in it.
  if ('unit_id' in body || 'building_id' in body) {
    const unitId = 'unit_id' in body ? Number(body.unit_id) || null : was?.unit_id ?? null;
    const buildingId = 'building_id' in body ? Number(body.building_id) || null : null;
    if (unitId) {
      const u = await db.prepare('SELECT building_id FROM prop_units WHERE id = ?').get(unitId);
      if (!u) throw bad('Unit not found', 404);
      if (buildingId && buildingId !== u.building_id) {
        if ('unit_id' in body) throw bad('That unit is not in that building.');
        Object.assign(out, { unit_id: null, building_id: buildingId });
      } else Object.assign(out, { unit_id: unitId, building_id: u.building_id });
    } else Object.assign(out, { unit_id: null, building_id: buildingId ?? ('building_id' in body ? null : was?.building_id ?? null) });
    if (out.building_id && !(await db.prepare('SELECT 1 FROM prop_buildings WHERE id = ?').get(out.building_id))) throw bad('Building not found', 404);
  }

  const now = { ...was, ...out };
  if (!now.full_name) throw bad("Give the prospect's name.");
  if (!now.phone && !now.email) throw bad('Give a phone number or an email.');
  if (now.waitlist_at && !now.building_id && ['waitlist', 'building_id', 'unit_id'].some((f) => f in body)) throw bad('Choose the building they are waiting for, and the unit if they want a certain one.');
  if ((now.status || 'new') === 'lost' && !now.lost_reason) throw bad('Say why the prospect was lost.');
  if (now.status && now.status !== 'lost' && now.lost_reason) out.lost_reason = null;
  return out;
}

/** Prospects: the ones to follow up today first, then by follow-up day, then newest. `q` matches name, phone, email, notes. */
export async function listProspects({ q, status, building_id } = {}, today = todayHere()) {
  const where = [];
  const args = [];
  if (KEYS.includes(status)) { where.push('p.status = ?'); args.push(status); }
  if (Number(building_id)) { where.push('p.building_id = ?'); args.push(Number(building_id)); }
  const mine = onlyMine('p.building_id', 'p.created_by');
  if (mine) { where.push(mine.sql); args.push(...mine.args); }
  const words = String(q ?? '').trim().toLowerCase();
  if (words) { where.push(`lower(concat_ws(' ', p.full_name, p.phone, p.email, p.notes)) LIKE ?`); args.push(`%${words}%`); }
  const agreed = await agreements();
  const rows = (await db.prepare(`${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY p.id DESC`).all(...args)).map((p) => shape(p, today, agreed));
  const at = (p) => p.follow_up || '9999-12-31';
  return rows.sort((a, b) => Number(b.due) - Number(a.due) || at(a).localeCompare(at(b)));
}

export async function addProspect(body, by, today = todayHere()) {
  const row = { ...(await fields(body)), created_by: by ?? null };
  const cols = Object.keys(row);
  const { id } = await db.prepare(`INSERT INTO lease_prospects (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`)
    .run(...cols.map((c) => row[c]));
  return getProspect(id, today);
}

export async function updateProspect(id, body, today = todayHere()) {
  const was = await db.prepare('SELECT * FROM lease_prospects WHERE id = ?').get(Number(id) || 0);
  if (!was) throw bad('Prospect not found', 404);
  const row = await fields(body, was);
  const cols = Object.keys(row);
  if (cols.length) await db.prepare(`UPDATE lease_prospects SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => row[c]), was.id);
  return getProspect(was.id, today);
}

/** The prospect goes; a lease made from it stays. */
export async function removeProspect(id) {
  const r = await db.prepare('DELETE FROM lease_prospects WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('Prospect not found', 404);
  return { ok: true };
}

// ---------- routes ----------

export const prospectRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

prospectRoutes.get('/prospects', wrap(async (req, res) => res.json(await listProspects(req.query))));
// A viewing booked, moved or taken off is texted to them, when that text is switched on (server/smsAuto.js).
const smsAuto = () => import('./smsAuto.js');
prospectRoutes.post('/prospects', wrap(async (req, res) => {
  const p = await addProspect(req.body, req.user.id);
  await smsAuto().then((m) => m.onViewing(null, p));
  res.json(p);
}));
prospectRoutes.put('/prospects/:id', wrap(async (req, res) => {
  const before = await getProspect(req.params.id);
  const p = await updateProspect(req.params.id, req.body);
  await smsAuto().then((m) => m.onViewing(before, p));
  res.json(p);
}));
prospectRoutes.delete('/prospects/:id', wrap(async (req, res) => res.json(await removeProspect(req.params.id))));
