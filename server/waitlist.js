import { Router } from 'express';
import { db } from './db.js';
import { bad, dayNo, iso } from './leasing.js';
import { todayHere } from './leasingRegion.js';
import { usDate } from './usFormat.js';
import { HELD } from './properties.js';
import { agreedToTexts } from './applicationForm.js';
import { userActions } from './actions.js';
import { mustBeMine, onlyMine } from './buildingAccess.js';
import { getProspect, updateProspect } from './prospects.js';
import { queueSms, getSmsSettings, connection, e164, fill, firstName, companyName } from './sms.js';

// The waitlist: prospects (server/prospects.js) waiting for a unit that is taken, or for any
// unit in a building, in the order they joined. When the unit opens, staff pick who to tell and
// press Send: a text to whoever agreed to texts, an email to whoever gave one. Nothing is sent by
// itself; an alert says that a unit somebody waits for is open (server/leasingAlerts.js).
// Someone leased or lost is off the list without anybody taking them off.

const SOON = 60; // days before its lease ends that a unit can be offered
const TOLD_FOR = 30; // days that having been told about a unit counts; after that it is a new opening
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;

/**
 * Every unit and whether it can be offered: free (empty now), soon (its lease ends within
 * 60 days and nobody follows; `from` is the day after), held (the lease ended and the tenant is
 * not inspected out), let (`until`), or blocked. `since`: when its last lease ended. `draft`:
 * a lease for it has been started but not confirmed.
 */
export async function unitStates(today = todayHere()) {
  const mine = onlyMine('u.building_id');
  const units = await db.prepare(`SELECT u.id, u.unit_no, u.type, u.blocked, u.building_id, bl.name AS building, bl.company_id FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id
    ${mine ? `WHERE ${mine.sql}` : ''} ORDER BY bl.name, NULLIF(regexp_replace(u.unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, u.unit_no`).all(...(mine?.args || []));
  const leases = await db.prepare(`SELECT b.unit_id, ${day('b.start_date')} AS s, ${day('b.end_date')} AS e, b.status, (${HELD}) AS held FROM lease_bookings b WHERE b.status IN ('confirmed', 'draft') ORDER BY b.start_date`).all();
  const of = new Map();
  for (const l of leases) of.set(l.unit_id, [...(of.get(l.unit_id) || []), l]);
  return units.map(({ blocked, ...u }) => {
    const all = (of.get(u.id) || []).filter((l) => l.status === 'confirmed');
    const draft = (of.get(u.id) || []).some((l) => l.status === 'draft');
    const since = all.filter((l) => l.e < today).map((l) => l.e).sort().pop() || null;
    const to = (state, more = {}) => ({ ...u, state, since, draft, ...more });
    if (blocked) return to('blocked');
    const open = all.filter((l) => l.e >= today);
    if (open.length) {
      const until = open.map((l) => l.e).sort().pop();
      const now = open.length === 1 && open[0].s <= today;
      return now && dayNo(until) - dayNo(today) <= SOON ? to('soon', { from: iso(dayNo(until) + 1) }) : to('let', { until });
    }
    return all.some((l) => l.held) ? to('held') : to('free');
  });
}

const WAITING = `p.waitlist_at IS NOT NULL AND p.status <> 'lost' AND (p.booking_id IS NULL OR b.status = 'cancelled' OR b.id IS NULL)`;
const PEOPLE = `SELECT p.id, p.full_name, p.phone, p.email, p.building_id, p.unit_id, ${day('p.move_in_date')} AS move_in_date, p.source, p.status, p.notes, p.waitlist_at, p.texts_ok,
    p.told_at, p.told_unit_id, p.told_how, p.created_by, bl.name AS building, bl.company_id, u.unit_no, tu.unit_no AS told_unit_no,
    (SELECT a.agreed FROM lease_applications a WHERE a.prospect_id = p.id ORDER BY a.id DESC LIMIT 1) AS agreed
  FROM lease_prospects p LEFT JOIN lease_bookings b ON b.id = p.booking_id LEFT JOIN prop_buildings bl ON bl.id = p.building_id
  LEFT JOIN prop_units u ON u.id = p.unit_id LEFT JOIN prop_units tu ON tu.id = p.told_unit_id WHERE ${WAITING}`;

/** Everyone waiting, first to join first, each with why they cannot be texted or emailed (null: they can). */
async function waiting() {
  const mine = onlyMine('p.building_id', 'p.created_by');
  const rows = await db.prepare(`${PEOPLE}${mine ? ` AND ${mine.sql}` : ''} ORDER BY p.waitlist_at, p.id`).all(...(mine?.args || []));
  const stopped = new Set((await db.prepare('SELECT phone FROM sms_optouts').all()).map((o) => o.phone));
  return rows.map(({ agreed, ...p }) => {
    const phone = e164(p.phone);
    // What they ticked on their own application counts as well as what staff wrote down.
    const texts_ok = p.texts_ok || agreedToTexts(agreed);
    return { ...p, texts_ok, waitlist_at: Number(p.waitlist_at), told_at: p.told_at == null ? null : Number(p.told_at),
      no_text: !phone ? 'No phone number' : stopped.has(phone) ? 'Stopped texts' : texts_ok ? null : 'Has not agreed to texts',
      no_email: p.email ? null : 'No email' };
  });
}

/** Whether this person has already been told about this opening of the unit. */
export const toldAbout = (p, unitId, now = Date.now()) => p.told_unit_id === unitId && !!p.told_at && now - p.told_at < TOLD_FOR * 86400_000;

const offered = (u) => u.state === 'free' || u.state === 'soon';
const link = () => `${(process.env.APP_URL || '').replace(/\/$/, '')}/apply`;
/** What the message says before staff change it. {first} is each person's own. */
const wording = (u, company) => `Hi {first}, this is ${company || 'the leasing office'}. You are on our waitlist. Unit ${u.unit_no} at ${u.building} ${u.state === 'soon' ? `will be available from ${usDate(u.from)}` : 'is available now'}. `
  + `If you still want it, please tell us soon or apply here: ${link()}`;

/**
 * The waitlist, a line for each unit somebody waits for and one for each building where any unit
 * will do. `units`: the ones of that line that can be offered today, with the message for each.
 */
export async function listWaitlist(today = todayHere()) {
  const [states, people, s, company, mail] = [await unitStates(today), await waiting(), await getSmsSettings(), await companyName(), await mailer()];
  const unitOf = new Map(states.map((u) => [u.id, u]));
  const lines = new Map();
  for (const p of people) {
    const key = p.unit_id ? `u${p.unit_id}` : p.building_id ? `b${p.building_id}` : 'none';
    if (!lines.has(key)) {
      const u = unitOf.get(p.unit_id);
      const units = (u ? [u] : p.building_id ? states.filter((x) => x.building_id === p.building_id) : []).filter(offered);
      lines.set(key, { key, building_id: p.building_id, building: p.building, unit_id: p.unit_id, unit_no: p.unit_no,
        state: u ? u.state : units.some((x) => x.state === 'free') ? 'free' : units.length ? 'soon' : 'let', from: u?.from ?? null, until: u?.until ?? null,
        units: units.map((x) => ({ id: x.id, unit_no: x.unit_no, type: x.type, state: x.state, from: x.from ?? null, since: x.since, draft: x.draft, message: wording(x, company) })), people: [] });
    }
    const l = lines.get(key);
    l.people.push({ ...p, place: l.people.length + 1 });
  }
  const rank = { free: 0, soon: 1, held: 2, let: 3, blocked: 4 };
  const out = [...lines.values()].sort((a, b) => rank[a.state] - rank[b.state] || Number(!a.unit_id) - Number(!b.unit_id) || String(a.building || '').localeCompare(String(b.building || ''))
    || String(a.unit_no || '').localeCompare(String(b.unit_no || ''), undefined, { numeric: true }));
  return { count: people.length, texts_live: connection(s).live, email_ready: !!mail, email_from: mail ? (await import('./mailer.js')).mailFrom() : null, lines: out };
}

/** The openings to tell somebody about: lines with a unit empty now and people not told of one yet. */
export async function openings(today = todayHere()) {
  const { lines } = await listWaitlist(today);
  return lines.map((l) => {
    const free = l.units.filter((u) => u.state === 'free');
    return { ...l, free, left: l.people.filter((p) => !free.some((u) => toldAbout(p, u.id))).length };
  }).filter((l) => l.free.length && l.left);
}

/**
 * Put a prospect on the waitlist. Saying which unit, when the prospect had none, is part of
 * adding them; moving one who already has a building or unit to another is an edit.
 */
export async function joinWaitlist(id, body = {}, { mayEdit = true } = {}, today = todayHere()) {
  const was = await getProspect(id, today);
  if (was.leased) throw bad('This prospect already has a lease.', 409);
  if (was.status === 'lost') throw bad('This prospect is marked lost. Change the status first.', 409);
  const change = { waitlist: true };
  for (const f of ['building_id', 'unit_id']) {
    if (!(f in body)) continue;
    const v = Number(body[f]) || null;
    if (was[f] && v !== was[f] && !mayEdit) throw bad('You are not allowed to change the unit they asked for. Ask the master.', 403);
    change[f] = v;
  }
  if (body.texts_ok) change.texts_ok = true;
  return updateProspect(was.id, change, today);
}

// ---------- telling them ----------

let sendMail = null;
/** For the tests: email through something else. */
export const useMailer = (fn) => { sendMail = fn; };
async function mailer() {
  if (sendMail) return sendMail;
  const m = await import('./mailer.js');
  return m.mailReady() ? m.sendPlain : null;
}

/**
 * Tell people on the waitlist that a unit is open. A person pressed Send.
 * to: [{ id, text, email, self, call }]: how each one is told; self is an email staff sent from
 * their own mail and call a phone call they made, both written down only. body: the words, {first} and {name} being each person's own.
 * Says for each whether it went, and why not; only who was really told is marked so.
 */
export async function tellWaitlist({ unit_id, to, body, subject } = {}, by, today = todayHere()) {
  const unit = (await unitStates(today)).find((u) => u.id === Number(unit_id));
  if (!unit) throw bad('Unit not found', 404);
  if (!offered(unit)) throw bad(`Unit ${unit.unit_no} is not available, so there is nothing to tell them yet.`, 409);
  const words = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (words.length > 1000) throw bad('Keep the message under 1,000 characters.');
  const picked = new Map((Array.isArray(to) ? to : []).filter((t) => t && (t.text || t.email || t.self || t.call)).map((t) => [Number(t.id), t]));
  if (!picked.size) throw bad('Choose who to tell.');
  if (words.length < 10 && [...picked.values()].some((t) => t.text || t.email)) throw bad('Write the message.');
  if (picked.size > 200) throw bad('Tell at most 200 people at a time.');
  for (const id of picked.keys()) await mustBeMine('prospect', id, 'Prospect not found');
  const s = await getSmsSettings();
  const people = new Map((await waiting()).map((p) => [p.id, p]));
  const mail = await mailer();
  const line = String(subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || `Unit ${unit.unit_no} at ${unit.building} is available`;
  const phone = (await db.prepare('SELECT phone FROM prop_companies WHERE id = ?').get(unit.company_id))?.phone;
  const foot = `\n\nYou asked us to tell you when an apartment opens. To come off the waitlist, tell the office${phone ? ` at ${phone}` : ''}.`;

  const out = [];
  for (const [id, how] of picked) {
    const p = people.get(id);
    if (!p || (p.unit_id ? p.unit_id !== unit.id : p.building_id !== unit.building_id)) { out.push({ id, name: p?.full_name || null, told: false, problems: ['Not on the waitlist for this unit'] }); continue; }
    const msg = fill(words, { first: firstName(p.full_name), name: p.full_name, unit: unit.unit_no, building: unit.building });
    const went = [];
    const problems = [];
    if (how.text) {
      if (p.no_text) problems.push(p.no_text);
      else if (!connection(s).live) problems.push('Texts are not switched on yet');
      else await queueSms({ phone: p.phone, name: p.full_name, prospect_id: p.id }, msg, { kind: 'bulk', by }).then(() => went.push('text'), (e) => problems.push(e.message));
    }
    if (how.email) {
      if (p.no_email) problems.push(p.no_email);
      else if (!mail) problems.push('Email is not set up on the server');
      else {
        try { await mail(p.email, line, `${msg}${foot}`); went.push('email'); } catch (e) {
          console.error('[waitlist] email:', e.message);
          problems.push('The email did not go');
        }
      }
    }
    if (how.self && !how.email && !p.no_email) went.push('email');
    if (how.call) { if (p.phone) went.push('phone'); else problems.push('No phone number'); }
    if (went.length) {
      await db.prepare('UPDATE lease_prospects SET told_at = ?, told_unit_id = ?, told_how = ? WHERE id = ?').run(Date.now(), unit.id, went.join(', '), p.id);
    }
    out.push({ id, name: p.full_name, told: went.length > 0, how: went, problems });
  }
  return { told: out.filter((r) => r.told).length, people: out };
}

// ---------- routes ----------

export const waitlistRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

waitlistRoutes.get('/prospects/waitlist', wrap(async (req, res) => res.json(await listWaitlist())));
waitlistRoutes.post('/prospects/waitlist/tell', wrap(async (req, res) => res.json(await tellWaitlist(req.body, req.user.id))));
waitlistRoutes.post('/prospects/:id/waitlist', wrap(async (req, res) => {
  const mayEdit = req.user.role === 'master' || (await userActions(req.user)).includes('edit');
  res.json(await joinWaitlist(req.params.id, req.body, { mayEdit }));
}));
