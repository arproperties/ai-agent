import { Router } from 'express';
import { db } from './db.js';
import { claude } from './ai.js';
import { billAs } from './billing.js';
import { needsModule } from './modules.js';
import { isMaster } from './access.js';
import { askSaifsys, actSaifsys, saifsysConfigured, saifsysActionsConfigured, dubaiDate } from './saifsys/client.js';

// ARS renewals: the ARS Short-Term Tenant Renewal & Move-Out workflow (spec v2, 4 Dec 2026), built
// like Lease renewals. saifsys's ARS stays ending within 30 days (api/jarvis/v1 module ars, action
// renewals: each with its guest, money and own contract clauses) and every stay's case here:
//
//   Ask        Reem writes "renewing or moving out?" from the stay's own contract; a person reads
//              it and sends it. Emails to guests are off until ARS_RENEWALS_EMAIL=on (and, on a PC,
//              LOCAL_SENDING=on): until then the email is kept on the case, marked not sent.
//   Reply      the guest's answer, pasted in (the inbox is read later); Reem reads it: renewing (to
//              which date) or moving out.
//   Renewing   saifsys prices the extension (ars_renewal quote); the guest pays; a person confirms
//              the payment with its reference and saifsys extends the stay and bills it (extend).
//              Then the access code is released, by a person, never before.
//   Moving out saifsys notes the date on the booking (moving_out); the unit goes on Vacancies for
//              the marketing agent; on the day a person marks the guest gone, or an overstay.
//
// Nothing is renewed, extended or closed by itself: every step that changes saifsys is a person's
// tap. Who acts in saifsys is the signed-in person, by their email (one saifsys user must have it).

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const DAYS = 30; // how far ahead the list looks; the workflow starts at 7 days left
const START_AT = 7;
const sendingOn = () => process.env.ARS_RENEWALS_EMAIL === 'on'
  && (process.env.LOCAL_SENDING === 'on' || process.env.NODE_ENV === 'production');

const FINISHED = ['renewed', 'vacated', 'closed']; // a case that has done its job for its end date

// The tables (ars_renewals, ars_renewal_events, ars_vacancies, ars_renewal_settings) are made in server/db.js.

// ---------- settings (the saifsys screen ARS → Settings → Renewal agent) ----------

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEFAULTS = {
  management: [],                        // [{ name, email }]: told about no payment, moving out, overstays, weekly summary
  access_person: { name: '', email: '' }, // gets the to-do to change the access code once a payment is confirmed
  scan_time: '09:00',                    // Dubai time, every day
  start_days: START_AT,                  // days before check-out the stay is asked
  reminders: [2, 2],                     // days between the ask and each reminder; after the last, management
  then_management: true,
  weekly_day: 'Sunday',                  // or 'Off'
  weekly_time: '09:00',
  send_to_guests: false,                 // off = drafts only
  overstay_rate: 300,                    // AED a day for staying past check-out (the guest's own contract decides)
  overstay_compensation: 500,            // AED a day compensation claimed on top
  skip_units: [],                        // unit numbers the agent never asks or reminds
  quiet_days: [],                        // weekdays with no reminders to guests, e.g. ['Friday']
  quiet_dates: [],                       // holidays (YYYY-MM-DD) with no reminders to guests
};
const LABELS = {
  management: 'Management emails', access_person: 'Access-code person', scan_time: 'Daily scan time', start_days: 'Days before check-out',
  reminders: 'Reminder schedule', then_management: 'Then tell management', weekly_day: 'Weekly summary day', weekly_time: 'Weekly summary time',
  send_to_guests: 'Send emails to guests',
  overstay_rate: 'Overstay charge (AED a day)', overstay_compensation: 'Overstay compensation (AED a day)',
  skip_units: 'Units to skip', quiet_days: 'Quiet days', quiet_dates: 'Holidays',
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function settings() {
  const row = await db.prepare('SELECT data FROM ars_renewal_settings WHERE id = 1').get();
  return { ...DEFAULTS, ...(row?.data || {}) };
}

/** Checks what the screen sent and gives back clean settings, or a sentence saying what is wrong. */
export function cleanSettings(input) {
  const i = input && typeof input === 'object' ? input : {};
  const person = (p, what) => {
    const name = String(p?.name ?? '').trim().slice(0, 80);
    const email = String(p?.email ?? '').trim().toLowerCase().slice(0, 160);
    if (email && !EMAIL.test(email)) throw bad(`${what}: "${email}" is not an email address.`);
    if (name && !email) throw bad(`${what}: ${name} needs an email.`);
    return { name, email };
  };
  const management = (Array.isArray(i.management) ? i.management : []).map((p) => person(p, 'Management')).filter((p) => p.email);
  if (management.length > 10) throw bad('Up to 10 management emails.');
  const whole = (v, lo, hi, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${what} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  const reminders = (Array.isArray(i.reminders) ? i.reminders : []).filter((v) => String(v).trim() !== '')
    .map((v, k) => whole(v, 1, 14, `Reminder ${k + 1}`));
  if (reminders.length > 5) throw bad('Up to 5 reminders.');
  const time = (v, what) => {
    const t = String(v ?? '').trim();
    if (!TIME.test(t)) throw bad(`${what} must be a time like 09:00.`);
    return t;
  };
  const weekly = String(i.weekly_day ?? '');
  if (weekly !== 'Off' && !WEEKDAYS.includes(weekly)) throw bad('Choose the weekly summary day.');
  const list = (v) => (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  const skipUnits = [...new Set(list(i.skip_units).map((u) => u.slice(0, 40)))];
  if (skipUnits.length > 200) throw bad('Up to 200 units to skip.');
  const quietDays = list(i.quiet_days);
  const wrongDay = quietDays.find((d) => !WEEKDAYS.includes(d));
  if (wrongDay) throw bad(`"${wrongDay}" is not a weekday.`);
  const quietDates = [...new Set(list(i.quiet_dates))].sort();
  const wrongDate = quietDates.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)));
  if (wrongDate) throw bad(`Holiday "${wrongDate}" is not a date.`);
  if (quietDates.length > 60) throw bad('Up to 60 holidays.');
  return {
    overstay_rate: whole(i.overstay_rate, 0, 100000, 'Overstay charge'),
    overstay_compensation: whole(i.overstay_compensation, 0, 100000, 'Overstay compensation'),
    skip_units: skipUnits,
    quiet_days: WEEKDAYS.filter((d) => quietDays.includes(d)),
    quiet_dates: quietDates,
    management,
    access_person: person(i.access_person, 'Access-code person'),
    scan_time: time(i.scan_time, 'Daily scan time'),
    start_days: whole(i.start_days, 1, 30, 'Days before check-out'),
    reminders,
    then_management: !!i.then_management,
    weekly_day: weekly,
    weekly_time: time(i.weekly_time, 'Weekly summary time'),
    send_to_guests: !!i.send_to_guests,
  };
}

const showValue = (k, v) => {
  if (k === 'management') return v.length ? v.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(', ') : 'none';
  if (k === 'access_person') return v.email ? (v.name ? `${v.name} <${v.email}>` : v.email) : 'none';
  if (k === 'reminders') return v.length ? v.map((d) => `${d}d`).join(', ') : 'none';
  if (Array.isArray(v)) return v.length ? v.join(', ') : 'none';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return String(v);
};

/** "Daily scan time 09:00 → 08:30" for each setting that changed. */
export function settingsChanges(before, after) {
  return Object.keys(LABELS).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => `${LABELS[k]}: ${showValue(k, before[k])} → ${showValue(k, after[k])}`);
}

/** Why an email is only kept on the case, not sent. Sending through the Tenant care inbox comes with going live. */
const notSent = (s, toGuest) => (toGuest && !s.send_to_guests
  ? 'NOT SENT: "Send emails to guests" is off in the settings'
  : 'NOT SENT: email is off on this copy');
const toList = (people) => (people.length ? people.map((p) => p.email).join(', ') : '(no management emails in the settings)');

/** A step for management, kept on the case (renewalId) or on the agent (null). */
async function tellManagement(s, renewalId, title, body, userId) {
  await event(renewalId, 'out', `Management: ${title} (${notSent(s, false)})`, `To: ${toList(s.management)}\n\n${body}`, userId);
}

// ---------- saifsys ----------

/** Every stay ending within DAYS days, and those overstaying, from saifsys: booking id => stay. */
async function stays() {
  const r = await askSaifsys('ars', 'renewals', { days: DAYS });
  return [...(r.ending || []), ...(r.overstaying || [])];
}

async function stayOf(bookingId) {
  const s = (await stays()).find((x) => x.booking_id === Number(bookingId));
  if (!s) throw bad('This stay is not in saifsys\'s list any more (it ended, or the guest checked out).', 404);
  return s;
}

/**
 * saifsys, as the signed-in person. ARS_ACT_AS_EMAIL is for a copy on a PC only, whose Reem login
 * (e.g. admin@local.test) is no saifsys user: the local saifsys user to act as. Never set it on the server.
 */
async function act(req, action, body) {
  const email = String(process.env.ARS_ACT_AS_EMAIL || req.user?.email || '').trim().toLowerCase();
  if (!email) throw bad('Your Reem account has no email, so saifsys cannot tell who is acting.', 409);
  return actSaifsys('ars_renewal', action, { email, ...body });
}

/**
 * ARS units nobody stays in today, read from saifsys (module ars: unit, and bookings for the next arrival):
 * [{ unit, building, next_check_in, next_guest }]. Read only; on any saifsys failure the list is just empty.
 */
async function emptyUnits() {
  return (await unitsToday()).empty;
}

/**
 * Today's picture of the ARS units, from saifsys: empty ones (see emptyUnits) and, for the others, who is in now
 * ("building|unit" → { guest, until }). Read only; on any saifsys failure both are empty.
 */
async function unitsToday() {
  try {
    const [u, b] = await Promise.all([askSaifsys('ars', 'unit', {}), askSaifsys('ars', 'bookings', { source: 'all' })]);
    // Who is in now: a checked-in booking whose dates cover today (the newest if several). A checked-in booking
    // whose check-out has passed is not "in now": it is the one that was never checked out.
    const inNow = new Map();
    const todayIs = dubaiDate();
    for (const x of b.bookings || []) {
      if (x.status !== 'checked_in' || String(x.check_in) > todayIs || String(x.check_out) < todayIs) continue;
      const key = `${x.building}|${x.unit}`;
      if (!inNow.has(key) || String(x.check_in) > inNow.get(key).check_in) {
        inNow.set(key, { guest: x.guest, until: x.check_out, check_in: x.check_in, booking_number: x.booking_number || null });
      }
    }
    const today = dubaiDate();
    const next = new Map();
    for (const x of b.bookings || []) {
      if (x.status !== 'confirmed' || String(x.check_in) <= today) continue;
      const key = `${x.building}|${x.unit}`;
      if (!next.has(key) || String(x.check_in) < next.get(key).check_in) next.set(key, x);
    }
    const empty = (u.units || []).filter((x) => x.today === 'free').map((x) => {
      const n = next.get(`${x.building}|${x.unit}`);
      return { unit: x.unit, building: x.building || null, next_check_in: n?.check_in || null, next_guest: n?.guest || null };
    });
    return { empty, inNow };
  } catch (e) {
    console.error('[ars-renewals] units today:', e.message);
    return { empty: [], inNow: new Map() };
  }
}

// ---------- the cases ----------

const now = () => Math.floor(Date.now() / 1000);

async function caseOf(id) {
  const c = await db.prepare('SELECT * FROM ars_renewals WHERE id = ?').get(Number(id) || 0);
  if (!c) throw bad('Renewal not found', 404);
  return c;
}

async function event(renewalId, kind, title, body, userId) {
  await db.prepare('INSERT INTO ars_renewal_events (renewal_id, kind, title, body, by_user) VALUES (?, ?, ?, ?, ?)')
    .run(renewalId, kind, String(title).slice(0, 300), body ? String(body).slice(0, 20000) : null, userId || null);
}

async function setCase(id, fields) {
  const keys = Object.keys(fields);
  await db.prepare(`UPDATE ars_renewals SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => (fields[k] !== null && typeof fields[k] === 'object' ? JSON.stringify(fields[k]) : fields[k])), now(), id);
}

/**
 * The guest renewed after all (paid): an open Vacancies entry from this stay is taken off, so marketing never offers
 * a unit the guest has just paid to keep. Only once the payment is confirmed, never on pricing alone.
 */
export async function closeVacancies(c, userId, why = 'the guest renewed') {
  const closed = await db.prepare(`UPDATE ars_vacancies SET status = 'taken' WHERE (renewal_id = ? OR booking_id = ?) AND status = 'open'
    RETURNING unit, free_from`).all(c.id, c.booking_id);
  for (const v of closed) {
    await event(c.id, 'step', `Unit ${v.unit} taken off Vacancies: ${why}`, `It was listed as free from ${v.free_from}.`, userId);
  }
  return closed.length;
}

/** The stay's contract in words, for Reem: its terms and every clause. */
function contractText(s) {
  const c = s.contract;
  if (!c) return 'No rental contract in saifsys for this stay: go by the booking only, and do not quote any clause.';
  return [
    `Rental contract #${c.contract_id} (${c.status}), ${c.start_date} to ${c.end_date}, rent AED ${c.rent ?? '?'}, terms of payment: ${c.terms_of_payment || '-'}.`,
    `Clauses (${c.clauses_are}):`,
    ...c.clauses.map((x) => `- ${x.title ? `${x.title}: ` : ''}${x.text}`),
  ].join('\n');
}

const stayText = (s) => [
  `Guest: ${s.guest}. Unit ${s.unit}${s.building ? `, ${s.building}` : ''}. Booking ${s.booking_number}.`,
  `Stay: ${s.check_in} to ${s.check_out} (${s.nights} nights), ${s.days_left >= 0 ? `${s.days_left} days left` : `ended ${-s.days_left} days ago`}.`,
  `Nightly rate AED ${s.nightly_rate}. Total AED ${s.total}, paid AED ${s.paid}, balance due AED ${s.balance_due}.`,
].join('\n');

// ---------- Reem's writing ----------

const ASK_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object', additionalProperties: false, required: ['subject', 'body', 'notice'],
    properties: { subject: { type: 'string' }, body: { type: 'string' }, notice: { type: 'string' } },
  },
};
const ASK_PROMPT = 'You write for ARS Vacation Homes (Ain Al Reem). A short-term guest\'s stay ends soon. Write one short, '
  + 'polite, professional email in English asking whether they will renew (stay longer) or move out on the end date. '
  + 'Use the guest\'s own contract below: if it says how many days before the end the guest must give written notice to '
  + 'renew, say so with the date; if it says renewal starts only once the new term is paid in advance and the access code '
  + 'is given only after payment, say that briefly. Never invent terms, amounts or penalties that are not in the contract. '
  + 'Ask them to reply to this email. Sign off "ARS Vacation Homes". No placeholders. '
  + 'notice: one line for the staff with the notice period the contract gives (e.g. "10 days before the end, per Clause Five") '
  + 'or "No notice period in the contract".';

const READ_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object', additionalProperties: false, required: ['intent', 'new_check_out', 'summary'],
    properties: {
      intent: { type: 'string', enum: ['renew', 'move_out', 'unclear'] },
      new_check_out: { type: 'string' },
      summary: { type: 'string' },
    },
  },
};
const READ_PROMPT = 'A short-term guest answered the question "will you renew or move out?". Read their reply (any language). '
  + 'intent: renew, move_out, or unclear. new_check_out: if they renew and say for how long or until when, the new '
  + 'check-out date as YYYY-MM-DD counted from the current check-out (a month = the same day next month); else "". '
  + 'summary: what they want, in one short English line.';

async function write(req, prompt, text, format, note) {
  const msg = await billAs({ userId: req.user?.id, job: 'renewals', note }, () => claude.beta.messages.stream({
    model: 'claude-opus-5-5',
    max_tokens: 3000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format },
    messages: [{ role: 'user', content: `${prompt}\n\n${text}` }],
  }).finalMessage());
  if (msg.stop_reason === 'refusal') throw bad('Reem would not write this one. Write it yourself.', 422);
  try {
    return JSON.parse(msg.content.find((b) => b.type === 'text')?.text || '');
  } catch {
    throw bad('Reem\'s answer could not be read. Try again.', 502);
  }
}

// ---------- routes ----------

export const arsRenewalRoutes = Router();
arsRenewalRoutes.use(needsModule('ars_renewals'));

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.status || 500).json({ error: e.message, code: e.code }));

// The list: saifsys's stays with each one's case, and the vacancies.
arsRenewalRoutes.get('/', wrap(async (req, res) => {
  // saifsys not answering: the page still opens with what Reem keeps (cases, timelines, Vacancies), with a notice.
  let list = [];
  let saifsysDown = null;
  if (saifsysConfigured()) {
    try {
      list = await stays();
    } catch (e) {
      saifsysDown = e.message;
    }
  }
  const cases = await db.prepare('SELECT * FROM ars_renewals ORDER BY id DESC').all();
  const byStay = new Map(cases.map((c) => [`${c.booking_id}:${c.check_out}`, c]));
  const seen = new Set();
  const out = list.map((s) => {
    const c = byStay.get(`${s.booking_id}:${s.check_out}`)
      // Extended while the case is still under way: the stay's check-out moved, its case stays with it. A finished
      // case (renewed, left, closed) stays with the old end date: the stay's new end is a new question for the guest.
      || cases.find((x) => x.booking_id === s.booking_id && x.new_check_out === s.check_out && !FINISHED.includes(x.stage));
    if (c) seen.add(c.id);
    return { ...s, renewal: c ? { id: c.id, stage: c.stage, new_check_out: c.new_check_out, move_out_date: c.move_out_date } : null };
  });
  // Cases whose stay left saifsys's list (renewed further out, or checked out): still shown, from what was kept.
  const gone = cases.filter((c) => !seen.has(c.id)).map((c) => ({ ...c.stay, renewal: { id: c.id, stage: c.stage, new_check_out: c.new_check_out, move_out_date: c.move_out_date }, gone: !saifsysDown }));
  const vacancies = await db.prepare('SELECT * FROM ars_vacancies ORDER BY free_from, id').all();
  const today = saifsysConfigured() && !saifsysDown ? await unitsToday() : { empty: [], inNow: new Map() };
  const vacantNow = today.empty;
  // A stay past its check-out whose unit has a different guest in now was, most likely, never checked out.
  for (const s of out) {
    const now = today.inNow.get(`${s.building}|${s.unit}`);
    if (now && (now.booking_number ? now.booking_number !== s.booking_number
      : String(now.guest).trim().toLowerCase() !== String(s.guest || '').trim().toLowerCase())) {
      s.unit_now = now;
    }
  }
  res.json({
    vacantNow,
    today: dubaiDate(), startAt: (await settings()).start_days, stays: [...out, ...gone], vacancies,
    saifsys: saifsysConfigured(), saifsysActions: saifsysActionsConfigured(), sending: sendingOn(), saifsysDown,
  });
}));

// The agent's settings. Anyone with the module reads them; only the master changes them.
const getSettings = wrap(async (req, res) => {
  const row = await db.prepare(`SELECT s.updated_at, s.last_scan, s.last_summary, u.name AS updated_by_name
    FROM ars_renewal_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.id = 1`).get();
  res.json({ settings: await settings(), weekdays: WEEKDAYS, saved: row || null, sending: sendingOn(), canEdit: isMaster(req.user) });
});

const putSettings = wrap(async (req, res) => {
  if (!isMaster(req.user)) throw bad('Only the master can change the renewal agent settings.', 403);
  const before = await settings();
  const after = cleanSettings(req.body?.settings);
  const changes = settingsChanges(before, after);
  if (!changes.length) return res.json({ settings: after, changes });
  await db.prepare(`INSERT INTO ars_renewal_settings (id, data, updated_by, updated_at) VALUES (1, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`)
    .run(JSON.stringify(after), req.user.id, now());
  await event(null, 'step', 'Settings changed', changes.join('\n'), req.user.id);
  res.json({ settings: after, changes });
});

// History: everything the agent and the staff did, newest first. Filters: unit, from, to (YYYY-MM-DD, Dubai).
const getHistory = wrap(async (req, res) => {
  const unit = String(req.query.unit || '').trim();
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  const from = day(req.query.from);
  const to = day(req.query.to);
  const where = [];
  const args = [];
  if (unit) { where.push("r.stay->>'unit' = ?"); args.push(unit); }
  if (from) { where.push("to_char(to_timestamp(e.created_at) AT TIME ZONE 'Asia/Dubai', 'YYYY-MM-DD') >= ?"); args.push(from); }
  if (to) { where.push("to_char(to_timestamp(e.created_at) AT TIME ZONE 'Asia/Dubai', 'YYYY-MM-DD') <= ?"); args.push(to); }
  const rows = await db.prepare(`SELECT e.id, e.renewal_id, e.kind, e.title, e.body, e.created_at, u.name AS by_name,
      r.stay->>'unit' AS unit, r.stay->>'guest' AS guest, r.stage
    FROM ars_renewal_events e
    LEFT JOIN ars_renewals r ON r.id = e.renewal_id
    LEFT JOIN users u ON u.id = e.by_user
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY e.id DESC LIMIT 500`).all(...args);
  const units = (await db.prepare("SELECT DISTINCT stay->>'unit' AS unit FROM ars_renewals WHERE stay->>'unit' IS NOT NULL ORDER BY 1").all()).map((r) => r.unit);
  res.json({ events: rows, units });
});

arsRenewalRoutes.get('/settings', getSettings);
arsRenewalRoutes.put('/settings', putSettings);
arsRenewalRoutes.get('/history', getHistory);

// The door saifsys's Renewal Agent screen comes in by (/api/from-saifsys/ars-renewals): settings and history only,
// the same code as above. Nothing else of this page (pricing, extending, moving out, the scan, writing emails) is
// reachable through it.
export const arsRenewalSaifsysRoutes = Router();
arsRenewalSaifsysRoutes.use(needsModule('ars_renewals'));
arsRenewalSaifsysRoutes.get('/settings', getSettings);
arsRenewalSaifsysRoutes.put('/settings', putSettings);
arsRenewalSaifsysRoutes.get('/history', getHistory);
arsRenewalSaifsysRoutes.use((req, res) => res.status(404).json({ error: 'Not found' }));

// History tab: the ARS units to choose from (building → units), from saifsys. Read only.
arsRenewalRoutes.get('/units', wrap(async (req, res) => {
  if (!saifsysConfigured()) throw bad('saifsys is not connected.', 503);
  const u = await askSaifsys('ars', 'unit', {});
  res.json({ units: (u.units || []).map((x) => ({ unit: String(x.unit), building: x.building || '', today: x.today })) });
}));

// History tab: one unit — its stays from saifsys (current, next, the last 10) and everything this agent did for it.
arsRenewalRoutes.get('/unit-history', wrap(async (req, res) => {
  const unit = String(req.query.unit || '').trim();
  const building = String(req.query.building || '').trim();
  if (!unit) throw bad('Choose a unit.');
  if (!saifsysConfigured()) throw bad('saifsys is not connected.', 503);
  const r = await askSaifsys('ars', 'unit', { q: unit });
  // One match comes back as unit; several (same number in two buildings) as units — then take the building asked for.
  let u = r.unit || null;
  if (!u && Array.isArray(r.units)) {
    const m = r.units.find((x) => String(x.unit) === unit && (!building || x.building === building));
    u = m ? (await askSaifsys('ars', 'unit', { q: `${m.unit}` })).unit || m : null;
  }
  if (!u || String(u.unit) !== unit || (building && u.building && u.building !== building)) throw bad(`Unit ${unit}${building ? ` (${building})` : ''} is not an ARS unit in saifsys.`, 404);
  const events = await db.prepare(`SELECT e.id, e.kind, e.title, e.body, e.created_at, r.stay->>'guest' AS guest, r.stage, u.name AS by_name
    FROM ars_renewal_events e JOIN ars_renewals r ON r.id = e.renewal_id LEFT JOIN users u ON u.id = e.by_user
    WHERE r.stay->>'unit' = ? AND COALESCE(r.stay->>'building', '') = ? ORDER BY e.id DESC LIMIT 300`).all(unit, u.building || '');
  const vacancies = await db.prepare('SELECT * FROM ars_vacancies WHERE unit = ? AND COALESCE(building, \'\') = ? ORDER BY free_from DESC').all(unit, u.building || '');
  res.json({
    unit: { unit: String(u.unit), building: u.building || '', title: u.title || '', nightly_rate: u.nightly_rate ?? null },
    current: u.current_stay || null,
    next: u.next_bookings || [],
    past: u.recent_stays || [],
    blocked: u.blocked_dates || [],
    events,
    vacancies,
  });
}));

// One case with its timeline, and the stay as saifsys has it now (if still listed).
arsRenewalRoutes.get('/:id', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  const events = await db.prepare(`SELECT e.*, u.name AS by_name FROM ars_renewal_events e LEFT JOIN users u ON u.id = e.by_user
    WHERE e.renewal_id = ? ORDER BY e.id DESC`).all(c.id);
  let stay = null;
  try { stay = (await stays()).find((x) => x.booking_id === c.booking_id) || null; } catch { stay = null; }
  res.json({ renewal: c, stay: stay || c.stay, live: !!stay, events, sending: sendingOn() });
}));

// Reem's draft of the first email, for a stay with no case yet (or to write it again).
arsRenewalRoutes.post('/draft', wrap(async (req, res) => {
  const s = await stayOf(req.body?.booking_id);
  const d = await write(req, ASK_PROMPT, `${stayText(s)}\n\n${contractText(s)}`, ASK_FORMAT, `ARS renewal ask · ${s.unit}`);
  res.json({ subject: String(d.subject || '').trim(), body: String(d.body || '').trim(), notice: String(d.notice || '').trim(), to: s.guest_email || null });
}));

// Ask: the case starts with the email the person approved.
arsRenewalRoutes.post('/ask', wrap(async (req, res) => {
  const s = await stayOf(req.body?.booking_id);
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body || '').trim();
  if (!subject || !body) throw bad('The email needs a subject and a text.');
  const existing = await db.prepare('SELECT id FROM ars_renewals WHERE booking_id = ? AND check_out = ?').get(s.booking_id, s.check_out);
  if (existing) throw bad('This stay already has a renewal: open it.', 409);
  const r = await db.prepare('INSERT INTO ars_renewals (booking_id, check_out, stay, stage, started_by) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .run(s.booking_id, s.check_out, JSON.stringify(s), 'asked', req.user.id);
  if (req.body?.channel === 'whatsapp') {
    // Staff send it themselves: the page opened WhatsApp with the number and this text; Reem only keeps the record.
    await event(r.id, 'out', 'Asked on WhatsApp: renewing or moving out? (sent by staff from WhatsApp)',
      `To: ${s.guest_phone || '(no phone in saifsys)'}\n\n${body}`, req.user.id);
    return res.json({ id: r.id, sent: false, whatsapp: true });
  }
  const sent = false; // this version never emails guests: sending through the Tenant care inbox comes with going live
  await event(r.id, 'out', sent ? `Asked ${s.guest_email}: renewing or moving out?` : 'Asked: renewing or moving out? (NOT SENT: email to guests is off on this copy)',
    `Subject: ${subject}\nTo: ${s.guest_email || '(no email in saifsys)'}\n\n${body}`, req.user.id);
  res.json({ id: r.id, sent });
}));

// The guest's reply, pasted in: kept, and read by Reem.
arsRenewalRoutes.post('/:id/reply', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  const text = String(req.body?.text || '').trim();
  if (!text) throw bad('Paste the guest\'s reply.');
  const stay = c.stay;
  const d = await write(req, READ_PROMPT, `Current check-out: ${stay.check_out}.\n\nReply:\n${text}`, READ_FORMAT, `ARS renewal reply · ${stay.unit}`);
  const intent = ['renew', 'move_out'].includes(d.intent) ? d.intent : 'unclear';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.new_check_out)) ? d.new_check_out : '';
  await event(c.id, 'in', `Reply: ${String(d.summary || '').trim() || 'read'}`, text, req.user.id);
  res.json({ intent, new_check_out: date, summary: String(d.summary || '').trim() });
}));

// Renewing: saifsys prices the extension to the new check-out (optionally at an agreed total).
arsRenewalRoutes.post('/:id/renewing', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  if (!['asked', 'renewing', 'overstay'].includes(c.stage)) throw bad('This renewal is past that step.', 409);
  const to = String(req.body?.new_check_out || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) throw bad('Choose the new check-out date.');
  // The agreed total: empty = the nightly rate; anything typed must be a real amount, never quietly dropped.
  const typed = String(req.body?.amount ?? '').trim();
  let amount;
  if (typed !== '') {
    amount = /^\d+(\.\d{1,2})?$/.test(typed) ? Number(typed) : NaN;
    if (!(amount > 0)) {
      throw bad(`The agreed total '${typed.slice(0, 20)}' is not an amount. Type it like 4500 or 4500.50, or leave it empty to use the nightly rate.`);
    }
  }
  const q = (await act(req, 'quote', { booking_id: c.booking_id, new_check_out: to, ...(amount ? { amount } : {}) })).quote;
  if (!q.unit_free) {
    const inTheWay = Array.isArray(q.conflicts) && q.conflicts.length ? `: ${q.conflicts.join(', ')}.` : '. Check the unit\'s bookings in saifsys.';
    throw bad(`The unit is not free until ${to}${inTheWay}`, 409);
  }
  // Saved only if the case is still waiting for payment now: a payment confirmed while saifsys was pricing (another
  // person, another tab) is never overwritten by this new date and price.
  const saved = await db.prepare(`UPDATE ars_renewals SET stage = 'renewing', new_check_out = ?, quote = ?, updated_at = ?
    WHERE id = ? AND stage IN ('asked', 'renewing', 'overstay') RETURNING id`).get(to, JSON.stringify(q), now(), c.id);
  if (!saved) throw bad('Someone has just confirmed the payment for this renewal (or closed it). Refresh the page.', 409);
  await event(c.id, 'step', `Renewing to ${to}: ${q.nights} nights, AED ${q.amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}. Waiting for payment.`,
    'Ask the guest to pay this amount in advance and send the proof. The stay is not extended and the access code is not given until the payment is confirmed here.', req.user.id);
  res.json({ quote: q });
}));

// Payment confirmed by a person: saifsys extends the stay and bills it at the approved amount.
arsRenewalRoutes.post('/:id/paid', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  if (c.stage === 'renewed') throw bad('This payment was already confirmed: the stay is extended. Refresh the page.', 409);
  if (c.stage !== 'renewing' || !c.quote) throw bad('Price the renewal first.', 409);
  const ref = String(req.body?.payment_reference || '').trim();
  if (!ref) throw bad('Type the payment reference from the proof.');
  const q = c.quote;
  // Claim the case in one step before saifsys is asked: a second press (a double click, two people on one case)
  // finds it no longer 'renewing' and goes no further. If saifsys refuses or fails, the case goes back to renewing.
  const claimed = await db.prepare(`UPDATE ars_renewals SET stage = 'renewed', updated_at = ? WHERE id = ? AND stage = 'renewing' RETURNING id`)
    .get(now(), c.id);
  if (!claimed) throw bad('This payment is already being confirmed (or was). Refresh the page.', 409);
  let r;
  try {
    r = (await act(req, 'extend', {
      booking_id: c.booking_id, new_check_out: c.new_check_out, amount: q.amount, expected_amount: q.amount, payment_reference: ref,
      // Reem's number for this approval: saifsys never bills the same number twice.
      request_id: `ars-renewal-${c.id}:${c.new_check_out}`,
    })).extended;
  } catch (e) {
    await db.prepare(`UPDATE ars_renewals SET stage = 'renewing', updated_at = ? WHERE id = ? AND stage = 'renewed'`).run(now(), c.id);
    throw e;
  }
  await setCase(c.id, { stage: 'renewed', payment_ref: ref, invoice: r.invoice_number || null });
  // already_done: saifsys had extended and billed it on an earlier try whose answer was lost; nothing was billed again.
  await event(c.id, 'step', r.already_done
    ? `Paid (ref ${ref}): saifsys had already extended the stay to ${r.check_out}, invoice ${r.invoice_number || '-'} (nothing billed again)`
    : `Paid (ref ${ref}): stay extended to ${r.check_out}, invoice ${r.invoice_number || '-'}`,
    `${r.warning ? `${r.warning}\n` : ''}Record the payment on the booking in saifsys, then release the new access code. Only now.`, req.user.id);
  await closeVacancies(c, req.user.id);
  const s = await settings();
  const who = s.access_person.email ? `${s.access_person.name || s.access_person.email} <${s.access_person.email}>` : '(no access-code person in the settings)';
  await event(c.id, 'out', `Access code to-do for ${s.access_person.name || s.access_person.email || 'nobody set'} (${notSent(s, false)})`,
    `To: ${who}\n\nPayment confirmed (ref ${ref}). Unit ${c.stay.unit}, guest ${c.stay.guest}: the stay now ends ${r.check_out}. Please set the new access code and give it to the guest.`, req.user.id);
  res.json({ extended: r });
}));

// Moving out on the stay's check-out: noted on the booking, and the unit goes on Vacancies.
arsRenewalRoutes.post('/:id/moving-out', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  if (!['asked', 'renewing'].includes(c.stage)) throw bad('This renewal is past that step.', 409);
  // The stay as saifsys has it now, not the copy kept when the guest was asked: the end date may have been changed
  // in saifsys since. The move-out, the Vacancies date and the page then all say the same date.
  const live = (await stays()).find((x) => x.booking_id === c.booking_id);
  if (!live) throw bad('saifsys no longer shows this stay as current; check the booking in saifsys.', 409);
  const date = live.check_out;
  if (date !== c.check_out) {
    // The case follows the stay to its new end date (check_out is what the list and the daily scan match it on), so
    // the stay is never shown twice, nor asked again. Another case already on that date: refused, never a duplicate.
    const other = await db.prepare('SELECT id FROM ars_renewals WHERE booking_id = ? AND check_out = ? AND id <> ?').get(c.booking_id, date, c.id);
    if (other) throw bad(`This stay already has another renewal for ${date}: open that one.`, 409);
    await event(c.id, 'step', `End date changed in saifsys: ${c.check_out} → ${date}`, null, req.user.id);
    c.stay = { ...c.stay, ...live };
    await setCase(c.id, { stay: c.stay, check_out: date });
  }
  await act(req, 'moving_out', { booking_id: c.booking_id, date, note: String(req.body?.note || '') });
  await setCase(c.id, { stage: 'moving_out', move_out_date: date });
  await db.prepare(`INSERT INTO ars_vacancies (renewal_id, booking_id, unit, building, free_from) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (booking_id, free_from) DO NOTHING`).run(c.id, c.booking_id, c.stay.unit, c.stay.building || null, date);
  await event(c.id, 'step', `Moving out on ${date}: noted in saifsys; unit ${c.stay.unit} on Vacancies from ${date}`,
    'On the day, ask the guest to confirm they have left (photo or written), then mark them gone.', req.user.id);
  await tellManagement(await settings(), c.id, `unit ${c.stay.unit} moving out ${date}`,
    `Guest ${c.stay.guest} is moving out of unit ${c.stay.unit}${c.stay.building ? ` (${c.stay.building})` : ''} on ${date}. The unit is on the Vacancies list from ${date}.`, req.user.id);
  res.json({ ok: true });
}));

// On the day: gone (closes the case), or still there (overstay, noted in saifsys).
arsRenewalRoutes.post('/:id/vacated', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  if (!['moving_out', 'overstay'].includes(c.stage)) throw bad('Only a guest moving out can be marked gone.', 409);
  await setCase(c.id, { stage: 'vacated' });
  await event(c.id, 'step', 'Guest has left', String(req.body?.how || '').trim() || null, req.user.id);
  // After an overstay the unit was taken off Vacancies; it is empty now, so it goes back on, free from today.
  if (c.stage === 'overstay') {
    const today = dubaiDate();
    const back = await db.prepare(`INSERT INTO ars_vacancies (renewal_id, booking_id, unit, building, free_from) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (booking_id, free_from) DO UPDATE SET status = 'open' RETURNING id`)
      .get(c.id, c.booking_id, c.stay.unit, c.stay.building || null, today);
    if (back) await event(c.id, 'step', `Unit ${c.stay.unit} back on Vacancies, free from ${today}`, null, req.user.id);
  }
  res.json({ ok: true });
}));

arsRenewalRoutes.post('/:id/overstay', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  // Only a stay still open can become an overstay (saifsys checks the end date has passed); never a paid renewal.
  if (c.stage === 'renewed') throw bad('This stay was renewed and paid: it can\'t be an overstay.', 409);
  if (c.stage === 'overstay') throw bad('Already marked as an overstay.', 409);
  if (!['asked', 'renewing', 'moving_out'].includes(c.stage)) throw bad('This stay is finished.', 409);
  const r = await act(req, 'overstay', { booking_id: c.booking_id, note: String(req.body?.note || '') });
  await setCase(c.id, { stage: 'overstay' });
  await closeVacancies(c, req.user.id, 'the guest is still in (overstay)'); // not free while the guest is in
  await event(c.id, 'step', `Overstay: still in ${r.days_over} day(s) after ${r.check_out}, noted in saifsys`,
    `Charges: ${overstayCharge(await settings(), Number(r.days_over) || 0)}.\nFollow up with the guest. Do not give a new access code without a paid renewal.`, req.user.id);
  res.json({ ok: true });
}));

arsRenewalRoutes.post('/:id/close', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  // Only a case still under way; a finished one (renewed and paid, guest left, closed) keeps its outcome.
  if (FINISHED.includes(c.stage)) throw bad(`This renewal is already finished (${c.stage.replace('_', ' ')}); it can't be closed.`, 409);
  await setCase(c.id, { stage: 'closed' });
  await event(c.id, 'step', 'Closed', String(req.body?.why || '').trim() || null, req.user.id);
  await closeVacancies(c, req.user.id, 'the case was closed');
  res.json({ ok: true });
}));

// A WhatsApp message staff sent from their own WhatsApp (the page opens it with the guest's number and the text):
// kept on the stay with what was sent. Reem does not send WhatsApp itself and does not read the replies.
arsRenewalRoutes.post('/:id/whatsapp', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  const text = String(req.body?.text || '').trim();
  if (!text) throw bad('Type the message.');
  const what = String(req.body?.what || '').trim().slice(0, 80) || 'message';
  await event(c.id, 'out', `WhatsApp ${what} (sent by staff from WhatsApp)`, `To: ${c.stay.guest_phone || '(no phone in saifsys)'}\n\n${text}`, req.user.id);
  res.json({ ok: true });
}));

arsRenewalRoutes.post('/:id/note', wrap(async (req, res) => {
  const c = await caseOf(req.params.id);
  const text = String(req.body?.text || '').trim();
  if (!text) throw bad('Type the note.');
  await event(c.id, 'note', text.split('\n')[0].slice(0, 120), text, req.user.id);
  res.json({ ok: true });
}));

// Vacancies: taken when the unit is let again.
arsRenewalRoutes.post('/vacancies/:id/taken', wrap(async (req, res) => {
  await db.prepare("UPDATE ars_vacancies SET status = 'taken' WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
}));

// ---------- the daily scan, reminders and the weekly summary ----------
//
// Runs once a minute; does its work once a day at the scan time and once a week at the summary time (Dubai).
// It only reads saifsys and writes to the history here: it never changes saifsys, never renews or closes a
// stay, and sends nothing (every email is kept on the case, marked NOT SENT, until sending is built).

const dayNo = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000);
const dubaiClock = (at) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit', weekday: 'long', hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: dubaiDate(at), time: `${p.hour}:${p.minute}`, weekday: p.weekday };
};
// Whether the agent already sent this (a line it sent out, never a staff note with the same words).
const said = (events, start) => events.some((e) => e.kind === 'out' && e.title.startsWith(start));
/** "AED 300 + AED 500 a day = AED 1,600 for 2 days", from the settings. The guest's own contract decides what applies. */
function overstayCharge(s, days) {
  const a = (n) => `AED ${n.toLocaleString('en-US')}`;
  const perDay = s.overstay_rate + s.overstay_compensation;
  return `${a(s.overstay_rate)} + ${a(s.overstay_compensation)} a day = ${a(perDay * days)} for ${days} day${days === 1 ? '' : 's'} (check the guest's own contract)`;
}

/** Who to ask today, reminders that are due, and what management must hear. */
export async function dailyScan(s, today) {
  const list = await stays();
  const cases = await db.prepare('SELECT * FROM ars_renewals').all();
  // A stay is already asked when a case has its end date, or follows it after an extension while still under way.
  // A renewed (or finished) case does not cover the new end date: the guest is asked again before it.
  const known = new Set(cases.flatMap((c) => [`${c.booking_id}:${c.check_out}`,
    ...(FINISHED.includes(c.stage) ? [] : [`${c.booking_id}:${c.new_check_out}`])]));
  const skipped = (unit) => s.skip_units.includes(String(unit ?? '').trim());
  const open = (x) => !known.has(`${x.booking_id}:${x.check_out}`) && !skipped(x.unit);
  const toAsk = list.filter((x) => x.days_left >= 0 && x.days_left <= s.start_days && open(x));
  const over = list.filter((x) => x.days_left < 0 && open(x));
  const quiet = s.quiet_dates.includes(today) || s.quiet_days.includes(WEEKDAYS[(new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7]);
  const line = (x) => `- Unit ${x.unit}, ${x.guest}, ends ${x.check_out} (${x.days_left >= 0 ? `${x.days_left} days left`
    : `${-x.days_left} days over; ${overstayCharge(s, -x.days_left)}`})`;
  await event(null, 'step', `Daily scan: ${toAsk.length} to ask${over.length ? `, ${over.length} overstaying with no renewal` : ''}${quiet ? ' (quiet day: no reminders)' : ''}`,
    [toAsk.length ? `To ask (${s.start_days} days or less left):\n${toAsk.map(line).join('\n')}` : 'Nobody new to ask.',
      over.length ? `Overstaying, nobody asked:\n${over.map(line).join('\n')}` : '',
      s.skip_units.length ? `Skipped units: ${s.skip_units.join(', ')}` : ''].filter(Boolean).join('\n\n'), null);

  for (const c of cases) {
    const st = c.stay;
    if (skipped(st.unit)) continue;
    const events = await db.prepare('SELECT kind, title FROM ars_renewal_events WHERE renewal_id = ? ORDER BY id').all(c.id);
    // A quiet day: no reminder to the guest; it goes on the next day that is not quiet.
    if (c.stage === 'asked' && !events.some((e) => e.kind === 'in') && !quiet) {
      const asked = dayNo(dubaiDate(Number(c.created_at) * 1000));
      // Only the agent's own reminders count ("Reminder 1: ..." sent out); a staff note that starts with
      // "Reminder" is a note, never one of them.
      const done = events.filter((e) => e.kind === 'out' && /^Reminder \d+:/.test(e.title)).length;
      const dueOn = asked + s.reminders.slice(0, done + 1).reduce((a, b) => a + b, 0);
      if (done < s.reminders.length && dayNo(today) >= dueOn) {
        // A unique index (see the tables) keeps "Reminder N" once per case, even if two scans ever overlap.
        try {
          await event(c.id, 'out', `Reminder ${done + 1}: renewing or moving out? (${notSent(s, true)})`,
            `To: ${st.guest_email || '(no email in saifsys)'}\n\nDear ${st.guest},\n\nA reminder that your stay in unit ${st.unit} ends on ${st.check_out}. `
            + 'Please reply to let us know whether you will renew or move out.\n\nARS Vacation Homes', null);
        } catch (e) {
          if (e.code !== '23505') throw e; // already there: the other scan wrote it
        }
      } else if (done >= s.reminders.length && s.then_management && !said(events, 'Management: no reply') && dayNo(today) >= dueOn) {
        await tellManagement(s, c.id, `no reply from unit ${st.unit}`,
          `Guest ${st.guest} (unit ${st.unit}, ends ${st.check_out}) has not answered the renewal question after ${done} reminder(s).`, null);
      }
    }
    if (c.stage === 'renewing' && dayNo(today) >= dayNo(c.check_out) && !said(events, 'Management: no payment')) {
      await tellManagement(s, c.id, `no payment from unit ${st.unit}`,
        `Guest ${st.guest} (unit ${st.unit}) wants to renew to ${c.new_check_out}, but no payment has been confirmed and the stay ends ${c.check_out}. The stay is NOT renewed.`, null);
    }
    if (c.stage === 'moving_out' && c.move_out_date && dayNo(today) > dayNo(c.move_out_date) && !said(events, 'Management: not confirmed gone')) {
      await tellManagement(s, c.id, `not confirmed gone, unit ${st.unit}`,
        `Guest ${st.guest} was to leave unit ${st.unit} on ${c.move_out_date}, but nobody has marked them gone. Check, then mark them gone or mark an overstay.`, null);
    }
  }
  return { toAsk: toAsk.length, over: over.length };
}

/** The weekly summary for management. */
export async function weeklySummary(s, today) {
  const since = now() - 7 * 86400;
  const cases = await db.prepare('SELECT stage, updated_at, stay FROM ars_renewals').all();
  const count = (stage, recent) => cases.filter((c) => c.stage === stage && (!recent || Number(c.updated_at) >= since)).length;
  const ending = saifsysConfigured() ? (await stays()).filter((x) => x.days_left >= 0 && x.days_left <= 7).length : 0;
  await tellManagement(s, null, `weekly summary ${today}`, [
    `ARS renewals, week to ${today}:`,
    `- Ending in the next 7 days: ${ending}`,
    `- Waiting for an answer: ${count('asked')}`,
    `- Renewing, waiting for payment: ${count('renewing')}`,
    `- Renewed this week: ${count('renewed', true)}`,
    `- Moving out: ${count('moving_out')}`,
    `- Left this week: ${count('vacated', true)}`,
    `- Overstaying: ${count('overstay')}`,
  ].join('\n'), null);
}

async function markRun(col, date) {
  await db.prepare(`INSERT INTO ars_renewal_settings (id, data, ${col}) VALUES (1, ?, ?)
    ON CONFLICT (id) DO UPDATE SET ${col} = EXCLUDED.${col}`).run(JSON.stringify(DEFAULTS), date);
}

let busy = false;
export async function tick(at = new Date()) {
  if (busy || !saifsysConfigured()) return;
  busy = true;
  try {
    const s = await settings();
    const c = dubaiClock(at);
    const row = await db.prepare('SELECT last_scan, last_summary FROM ars_renewal_settings WHERE id = 1').get();
    if (c.time >= s.scan_time && row?.last_scan !== c.date) {
      await dailyScan(s, c.date);
      await markRun('last_scan', c.date);
    }
    if (s.weekly_day === c.weekday && c.time >= s.weekly_time && row?.last_summary !== c.date) {
      await weeklySummary(s, c.date);
      await markRun('last_summary', c.date);
    }
  } catch (e) {
    console.error('[ars-renewals] scan:', e.message);
  } finally {
    busy = false;
  }
}

// Run the daily scan now (the master, from the settings screen): same as the morning one, also marks today done.
arsRenewalRoutes.post('/scan-now', wrap(async (req, res) => {
  if (!isMaster(req.user)) throw bad('Only the master can run the scan.', 403);
  if (!saifsysConfigured()) throw bad('saifsys is not connected.', 503);
  // The same guard as the timer's scan: never two scans at once (they would both send the same reminder).
  if (busy) throw bad('The scan is already running; try again in a minute.', 409);
  busy = true;
  try {
    const r = await dailyScan(await settings(), dubaiDate());
    await markRun('last_scan', dubaiDate());
    res.json(r);
  } finally {
    busy = false;
  }
}));

if (process.env.NODE_ENV !== 'test') setInterval(() => { tick(); }, 60 * 1000).unref();
