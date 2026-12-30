import { Router } from 'express';
import { db } from './db.js';
import { bad, isDate, livesIn } from './leasing.js';
import { clockHere, msHere, todayHere } from './leasingRegion.js';
import { LIVE } from './workOrders.js';
import { userModules } from './modules.js';
import { mustBeMine, onlyMine } from './buildingAccess.js';
import { mustPlace } from './placeStore.js';
import { getProspect, updateProspect } from './prospects.js';
import { lookOf } from './look.js';
import { addLink, addStay, listLinks, removeLink, removeStay, setStayUnit, staysBetween, syncAll } from './stays.js';

// The office's calendar: one place for what happens on which day. Most of it is there by itself: tours booked with a
// prospect and tours asked for on the website, stays from Airbnb, Vrbo and the like (server/stays.js), move-ins,
// move-outs, leases ending and repairs with a day. Notes are written here: what a tenant said, a visit, a reminder. So are
// the days of pest control, HUD inspections, courts, writs and our own general inspections; a pest control job with a day
// and a general inspection that was done come by themselves.
// Somebody sees the kinds whose module they hold, and only their own properties.

export const KINDS = {
  tour: 'Tours', asked: 'Tour requests', stay: 'Online stays', note: 'Notes', pest: 'Pest control', hud: 'HUD inspections', court: 'Court dates', writ: 'Writ dates', inspect: 'General inspections',
  movein: 'Move-ins', moveout: 'Lease ends', repair: 'Repairs',
};
/** The dates written here that are more than a note, and what one is called. */
export const DATES = { pest: 'Pest control', hud: 'HUD inspection', court: 'Court date', writ: 'Writ date', inspect: 'General inspection' };
const NEEDS = { tour: 'prospects', asked: 'prospects', movein: 'leasing', moveout: 'leasing', repair: 'workorders' }; // the module each kind belongs to; the rest is the calendar's own
const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max) || null;
const day = (c) => `to_char(${c}, 'YYYY-MM-DD')`;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const NOTE = `SELECT n.id, n.kind, n.title, n.note, ${day('n.on_date')} AS date, ${day('n.until')} AS until, n.at_time AS time, n.building_id, n.place_id AS whole_place, coalesce(b.place_id, n.place_id) AS place_id, n.unit_id, n.tenant_id, n.done_at, n.created_by, n.color, n.look, coalesce(b.name, pl.name) AS building, u.unit_no, t.full_name AS tenant, w.name AS by
  FROM calendar_notes n LEFT JOIN prop_buildings b ON b.id = n.building_id LEFT JOIN prop_places pl ON pl.id = n.place_id LEFT JOIN prop_units u ON u.id = n.unit_id LEFT JOIN lease_tenants t ON t.id = n.tenant_id LEFT JOIN users w ON w.id = n.created_by`;

/** Everything from one day to another: { items, kinds, dates }. Each: kind, date, until (the last day), time, title, sub, unit, building, place (the id of the property), and the id of what it is. */
export async function between(from, to, user) {
  if (!isDate(String(from)) || !isDate(String(to)) || to < from) throw bad('Choose the days to show.');
  if (Date.parse(to) - Date.parse(from) > 400 * 86400_000) throw bad('That is too many days at once.');
  const have = await userModules(user);
  const items = [];
  const planned = new Map(); // the general inspections written here: unit and day, to its item
  const add = (kind, r, x) => items.push({ kind, key: `${kind}:${r.id}`, id: r.id, unit: r.unit_no || null, building: r.building || null, place: r.place_id ?? null, ...x });
  const rows = (sql, col, ...args) => { const mine = onlyMine(col, col === 'p.building_id' ? 'p.created_by' : null); return db.prepare(`${sql}${mine ? ` AND ${mine.sql}` : ''}`).all(...args, ...(mine?.args || [])); };

  if (have.includes('prospects')) {
    const P = 'SELECT p.id, p.full_name, p.phone, p.email, p.viewing_at, p.status, p.source, p.tour_time, ' + day('p.tour_wanted') + ' AS wanted, b.name AS building, b.place_id, u.unit_no FROM lease_prospects p LEFT JOIN prop_buildings b ON b.id = p.building_id LEFT JOIN prop_units u ON u.id = p.unit_id';
    for (const p of await rows(`${P} WHERE p.viewing_at >= ? AND p.viewing_at < ? AND p.status <> 'lost'`, 'p.building_id', msHere(from, '00:00'), msHere(to, '23:59') + 60_000)) {
      const c = clockHere(p.viewing_at);
      add('tour', p, { date: c.date, time: c.time, title: p.full_name, sub: [p.phone, p.source].filter(Boolean).join(' · '), phone: p.phone, email: p.email });
    }
    for (const p of await rows(`${P} WHERE p.tour_wanted BETWEEN ?::date AND ?::date AND p.viewing_at IS NULL AND p.status <> 'lost'`, 'p.building_id', from, to)) {
      add('asked', p, { date: p.wanted, title: p.full_name, sub: [p.tour_time, p.phone || p.email].filter(Boolean).join(' · '), phone: p.phone, email: p.email });
    }
  }
  for (const s of await staysBetween(from, to)) {
    add('stay', s, { date: s.start, until: s.end, title: s.blocked ? 'Closed nights' : s.guest || `${s.sites[0]} guest`, sub: [s.listing, s.sites.join(' + '), s.code, s.phone4 && `phone ends ${s.phone4}`].filter(Boolean).join(' · '), note: s.note, blocked: s.blocked, site: s.sites[0], clash: s.clash, by_hand: s.by_hand, no_unit: !s.unit_id });
  }
  const notes = onlyMine('n.building_id', 'n.created_by', undefined, 'n.place_id');
  for (const n of await db.prepare(`${NOTE} WHERE n.on_date <= ?::date AND coalesce(n.until, n.on_date) >= ?::date${notes ? ` AND ${notes.sql}` : ''}`).all(to, from, ...(notes?.args || []))) {
    const its = DATES[n.kind]; // a pest control, a court date…: called what it is, with what was written about it under it
    add(its ? n.kind : 'note', n, { date: n.date, until: n.until, time: n.time, title: its || n.title, sub: [its && n.title, n.tenant && (its ? n.tenant : `From ${n.tenant}`), n.by && `by ${n.by}`].filter(Boolean).join(' · '), note: n.note, color: its ? null : n.color, look: its ? null : n.look, done: !!n.done_at, mine: n.created_by === user.id, raw: { title: n.title, building_id: n.building_id, place_id: n.whole_place, unit_id: n.unit_id, tenant_id: n.tenant_id } });
    if (n.kind === 'inspect' && n.unit_id) planned.set(`${n.unit_id} ${n.date}`, items.at(-1));
  }
  if (have.some((m) => ['leasing', 'properties'].includes(m))) {
    for (const i of await rows(`SELECT i.id, i.unit_id, i.tenant, ${day('i.inspected_on')} AS date, u.unit_no, b.name AS building, b.place_id, w.name AS by FROM prop_inspections i JOIN prop_units u ON u.id = i.unit_id JOIN prop_buildings b ON b.id = u.building_id LEFT JOIN users w ON w.id = i.created_by
      WHERE i.kind = 'full' AND i.complete AND i.inspected_on BETWEEN ?::date AND ?::date`, 'b.id', from, to)) {
      const was = planned.get(`${i.unit_id} ${i.date}`);
      if (was) was.done = true; // the one that was planned for that day: it is one line, done
      else add('inspect', i, { key: `inspected:${i.id}`, date: i.date, title: DATES.inspect, sub: [i.tenant, i.by && `by ${i.by}`].filter(Boolean).join(' · '), done: true });
    }
  }
  if (have.includes('leasing')) {
    const L = `SELECT b.id, b.status, b.renewed_from, ${day('b.start_date')} AS start, ${day('b.end_date')} AS "end", ${day('b.expected_move_out')} AS leaving, t.full_name AS tenant, u.unit_no, bl.name AS building, bl.place_id,
        EXISTS (SELECT 1 FROM lease_bookings n WHERE n.unit_id = b.unit_id AND n.tenant_id = b.tenant_id AND n.status = 'confirmed' AND n.start_date > b.end_date) AS stays_on
      FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id`;
    for (const b of await rows(`${L} WHERE (b.status = 'confirmed' OR (b.status = 'draft' AND b.reserved_on IS NOT NULL)) AND b.renewed_from IS NULL AND b.start_date BETWEEN ?::date AND ?::date`, 'bl.id', from, to)) {
      add('movein', b, { date: b.start, title: b.tenant, sub: b.status === 'draft' ? 'Reserved: the lease is not confirmed yet' : 'Moves in' });
    }
    for (const b of await rows(`${L} WHERE b.status = 'confirmed' AND coalesce(b.expected_move_out, b.end_date) BETWEEN ?::date AND ?::date`, 'bl.id', from, to)) {
      if (!b.stays_on) add('moveout', b, { date: b.leaving || b.end, title: b.tenant, sub: b.leaving ? 'Moving out' : 'Lease ends' });
    }
  }
  if (have.includes('workorders')) {
    for (const w of await rows(`SELECT w.id, w.category, w.detail, w.priority, w.assigned_to, ${day('w.scheduled_on')} AS date, u.unit_no, w.area, b.name AS building, b.place_id FROM lease_work_orders w LEFT JOIN prop_units u ON u.id = w.unit_id JOIN prop_buildings b ON b.id = coalesce(u.building_id, w.building_id)
      WHERE w.scheduled_on BETWEEN ?::date AND ?::date AND w.status = ANY(?::text[])`, 'b.id', from, to, LIVE)) {
      add(/pest|extermin/i.test(w.category || '') ? 'pest' : 'repair', w, { key: `repair:${w.id}`, job: true, date: w.date, title: [w.area, w.detail].filter(Boolean).join(': ').slice(0, 120), sub: [w.assigned_to, w.priority === 'urgent' && 'Urgent'].filter(Boolean).join(' · ') });
    }
  }
  const first = (i) => (DATES[i.kind] && !i.done ? 0 : 1); // a court date is never under "4 more"
  items.sort((a, b) => a.date.localeCompare(b.date) || first(a) - first(b) || (a.time || '99').localeCompare(b.time || '99') || a.kind.localeCompare(b.kind));
  // The dates are told apart from the kinds there always were: a page still open from before they came stops at a kind it does not know.
  const kinds = Object.entries(KINDS).filter(([k]) => !DATES[k] && (!NEEDS[k] || have.includes(NEEDS[k]))).map(([key, label]) => ({ key, label }));
  const dates = Object.keys(DATES).map((key) => ({ key, label: KINDS[key] }));
  const mine = await db.prepare('SELECT calendar_look FROM users WHERE id = ?').get(user.id);
  return { items, kinds, dates, today: todayHere(), look: lookOf(mine?.calendar_look) };
}

// ---------- notes ----------

async function noteFields(body, was = null) {
  const out = {};
  if ('kind' in body) { out.kind = body.kind && body.kind !== 'note' ? String(body.kind) : null; if (out.kind && !Object.hasOwn(DATES, out.kind)) throw bad('Choose what it is.'); }
  const kind = 'kind' in out ? out.kind : was?.kind || null;
  if ('title' in body || 'kind' in body || !was) { out.title = text('title' in body ? body.title : was?.title, 160) || ''; if (!out.title && !kind) throw bad('Write what it is about.'); } // a court date says what it is by itself
  if ('note' in body) out.note = text(body.note, 4000);
  if ('date' in body || !was) { out.on_date = String(body.date || ''); if (!isDate(out.on_date)) throw bad('Choose the day.'); }
  if ('until' in body) { out.until = body.until ? String(body.until) : null; if (out.until && !isDate(out.until)) throw bad('Choose the last day.'); }
  if ('time' in body) { out.at_time = body.time ? String(body.time) : null; if (out.at_time && !TIME.test(out.at_time)) throw bad('The time is not right.'); }
  if ('color' in body) { out.color = body.color ? String(body.color).toLowerCase() : null; if (out.color && !/^#[0-9a-f]{6}$/.test(out.color)) throw bad('Choose the color again.'); }
  if ('look' in body) out.look = ['full', 'day'].includes(body.look) ? body.look : null;
  const start = out.on_date || was?.on_date;
  if (out.until && out.until < start) throw bad('The last day is before the first.');
  if (out.until === start) out.until = null;
  for (const [f, kind] of [['building_id', 'building'], ['place_id', 'site'], ['unit_id', 'unit'], ['tenant_id', 'tenant']]) {
    if (!(f in body)) continue;
    out[f] = Number(body[f]) || null;
    if (out[f]) await mustBeMine(kind, out[f]);
  }
  if (out.unit_id) {
    const u = await db.prepare('SELECT building_id FROM prop_units WHERE id = ?').get(out.unit_id);
    if (!u) throw bad('Unit not found', 404);
    out.building_id = u.building_id;
  }
  if (out.building_id) out.place_id = null; // one building of it, not the whole property
  else if (out.place_id) await mustPlace(out.place_id);
  if (kind && !['building_id', 'place_id'].some((f) => (f in out ? out[f] : was?.[f]))) throw bad('Choose the property.'); // a court date is always about one
  if (kind) { // whose it is: whoever has the unit that day or, for a court or a writ, had it last
    const unit = 'unit_id' in out ? out.unit_id : was?.unit_id;
    out.tenant_id = (unit && kind !== 'pest' && (await livesIn(unit, start)
      || (['court', 'writ'].includes(kind) && await db.prepare("SELECT tenant_id FROM lease_bookings WHERE unit_id = ? AND status = 'confirmed' AND start_date <= ?::date ORDER BY start_date DESC, id DESC LIMIT 1").get(unit, start)))?.tenant_id) || null;
  } else if ('from_tenant' in body) { // "From the tenant": whoever lives in the unit on that day
    const unit = 'unit_id' in out ? out.unit_id : was?.unit_id;
    const there = body.from_tenant === true && unit ? await db.prepare(`SELECT tenant_id FROM lease_bookings WHERE unit_id = ? AND status = 'confirmed' AND end_date >= ?::date ORDER BY start_date LIMIT 1`).get(unit, start > todayHere() ? todayHere() : start) : null;
    if (body.from_tenant === true && !there) throw bad(unit ? 'Nobody has a lease on that unit now.' : 'Choose the unit the tenant lives in.');
    out.tenant_id = there?.tenant_id ?? null;
  }
  return out;
}
const getNote = async (id) => {
  const n = await db.prepare(`${NOTE} WHERE n.id = ?`).get(Number(id) || 0);
  if (!n) throw bad('That note is not there.', 404);
  return n;
};
export async function addNote(body = {}, by) {
  const row = { ...(await noteFields(body)), created_by: by ?? null };
  const cols = Object.keys(row);
  const { id } = await db.prepare(`INSERT INTO calendar_notes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
  return getNote(id);
}
export async function updateNote(id, body = {}) {
  const was = await getNote(id);
  const row = await noteFields(body, { kind: was.kind, title: was.title, on_date: was.date, unit_id: was.unit_id, building_id: was.building_id, place_id: was.whole_place });
  const cols = Object.keys(row);
  if (cols.length) await db.prepare(`UPDATE calendar_notes SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => row[c]), was.id);
  return getNote(id);
}
/** Ticked off, or not done after all. */
export async function setDone(id, done) {
  await db.prepare('UPDATE calendar_notes SET done_at = ? WHERE id = ?').run(done ? Date.now() : null, (await getNote(id)).id);
  return getNote(id);
}
export async function removeNote(id) {
  await db.prepare('DELETE FROM calendar_notes WHERE id = ?').run((await getNote(id)).id);
  return { ok: true };
}

/** A tour somebody asked for, booked for a day and a time: it becomes their tour, as if booked in Prospects. */
export async function confirmTour(prospectId, body = {}) {
  const before = await getProspect(prospectId);
  if (!isDate(String(body.date || '')) || !TIME.test(String(body.time || ''))) throw bad('Choose the day and the time.');
  const p = await updateProspect(before.id, { viewing_date: body.date, viewing_time: body.time });
  await import('./smsAuto.js').then((m) => m.onViewing(before, p)); // their text, when that text is switched on
  return p;
}

// ---------- routes (under /api/leasing) ----------

export const calendarRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
calendarRoutes.get('/calendar', wrap(async (req, res) => res.json(await between(req.query.from, req.query.to, req.user))));
calendarRoutes.post('/calendar/notes', wrap(async (req, res) => res.json(await addNote(req.body, req.user.id))));
calendarRoutes.put('/calendar/notes/:id', wrap(async (req, res) => res.json(await updateNote(req.params.id, req.body))));
calendarRoutes.delete('/calendar/notes/:id', wrap(async (req, res) => res.json(await removeNote(req.params.id))));
calendarRoutes.post('/calendar/notes/:id/done', wrap(async (req, res) => res.json(await setDone(req.params.id, req.body?.done !== false))));
calendarRoutes.post('/calendar/tours/:id/confirm', wrap(async (req, res) => res.json(await confirmTour(req.params.id, req.body))));
calendarRoutes.get('/calendar/links', wrap(async (req, res) => res.json(await listLinks())));
calendarRoutes.post('/calendar/links', wrap(async (req, res) => res.json(await addLink(req.body, req.user.id))));
calendarRoutes.delete('/calendar/links/:id', wrap(async (req, res) => res.json(await removeLink(req.params.id))));
calendarRoutes.post('/calendar/sync', wrap(async (req, res) => { await syncAll(); res.json(await listLinks()); }));
calendarRoutes.post('/calendar/stays', wrap(async (req, res) => res.json(await addStay(req.body, req.user.id))));
calendarRoutes.post('/calendar/stays/:id/unit', wrap(async (req, res) => res.json(await setStayUnit(req.params.id, req.body?.unit_id))));
calendarRoutes.delete('/calendar/stays/:id', wrap(async (req, res) => res.json(await removeStay(req.params.id))));
