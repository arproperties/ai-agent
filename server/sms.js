import { Router } from 'express';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { db } from './db.js';
import { requireMaster } from './auth.js';
import { region, todayHere, hourHere, cash, msHere, clockHere } from './leasingRegion.js';
import { holders } from './modules.js';
import { EVENTS } from './smsEvents.js';
import { agreedNumbers, hasAgreed, NOT_AGREED } from './textConsent.js';
import { allLimits, isMine, myBatches, myLimit, myTenants, myTexts, onlyMine, whoseNumber } from './buildingAccess.js';
import { buildingOf, ownPlace, textLines } from './placeTexts.js';
import { keepOwn, mustPlace, placeById } from './placeStore.js';
import { usPhone } from './usFormat.js';
import { aiOn, aiOverview, answerSoon, answerWaiting, NEEDS, resumeAnswers, saveAi, setTalk, takeBack, talkOf, tryAi } from './smsAnswer.js';

// Text messages (SMS), through Telnyx. Staff asked on 2026-12-15 for: texts to one person and to
// many at once, automatic texts (server/smsAuto.js), texts set for later, tenants replying into
// one inbox for the office, each tenant's texts under their profile, sent / delivered / failed,
// STOP handled, and the settings on a page, not in the code.
//
// Every text is a row in sms_messages before it goes; a worker sends what is waiting every half
// minute. Nothing really goes until the master switches sending on (settings.live), and only with
// TELNYX_API_KEY in .env and the company number set: until then each text is written as a test,
// marked so, and nobody receives anything. Automatic and bulk texts wait out the quiet hours
// (9 p.m. to 8 a.m. where the business is, by default); one typed to one person goes at once.
//
// Every property texts from a number of its own (server/placeTexts.js): the number and the name below are the first
// one's, and the rest of the settings are for all.
//
// Simple questions can be answered by AI, which passes the rest to a person: server/smsAnswer.js.
//
// Somebody limited to some properties sees and texts only their own people here (myTexts and
// whoseNumber in server/buildingAccess.js): every list below is cut down to them.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const API = 'https://api.telnyx.com/v2';
const MAX = 1600; // about ten texts' worth; more is split by the phone anyway
const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const nowMs = () => Date.now();

// ---------- settings ----------

const BASE = { live: false, from: '', sender: '', footer: 'Reply STOP to opt out.', quiet: { from: 21, to: 8 } };
const eventDefaults = () => Object.fromEntries(EVENTS.map((e) => [e.key, { on: false, body: e.body, ...(e.days ? { days: e.days } : {}), ...(e.hours ? { hours: e.hours } : {}) }]));

export async function getSmsSettings() {
  const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'sms'").get();
  const saved = row ? JSON.parse(row.value) : {};
  const ev = eventDefaults();
  for (const [k, v] of Object.entries(saved.events || {})) if (ev[k]) ev[k] = { ...ev[k], ...v };
  return { ...BASE, ...saved, quiet: { ...BASE.quiet, ...saved.quiet }, events: ev };
}

const whole = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
};
const list = (v, max, name) => {
  const out = [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,\s]+/).filter(Boolean)).map((x) => whole(x, 0, max, name)))].sort((a, b) => b - a);
  if (!out.length || out.length > 6) throw bad(`${name}: give between one and six numbers.`);
  return out;
};

/** What the page shows about the connection: never the key itself. */
export const connection = (s) => ({ key: !!process.env.TELNYX_API_KEY, webhook_key: !!process.env.TELNYX_PUBLIC_KEY, from: s.from, live: sending(s) });
const sending = (s) => !!(s.live && process.env.TELNYX_API_KEY && s.from);

const telnyxAsk = async (path) => {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}` }, signal: AbortSignal.timeout(10_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw bad(`Telnyx answered ${r.status}.`, 502);
  return r.json();
};
let ask = telnyxAsk;
/** For the tests: who answers in place of Telnyx. */
export const setAsk = (f) => { ask = f || telnyxAsk; };

// How far a campaign is (Telnyx's own words for it): waiting, approved or refused.
const STAGE = {
  TCR_PENDING: ['waiting', 'Being registered'], TCR_ACCEPTED: ['waiting', 'Waiting for Telnyx to review it'], TELNYX_ACCEPTED: ['waiting', 'Telnyx approved it, waiting for the phone carriers'],
  MNO_PENDING: ['waiting', 'Waiting for the phone carriers'], MNO_ACCEPTED: ['waiting', 'The phone carriers approved it, being set up'], MNO_PROVISIONED: ['approved', 'Approved'],
  TCR_FAILED: ['refused', 'Not accepted'], TELNYX_FAILED: ['refused', 'Telnyx did not approve it'], MNO_REJECTED: ['refused', 'The phone carriers did not approve it'],
  MNO_PROVISIONING_FAILED: ['refused', 'The carriers could not set it up'], TCR_SUSPENDED: ['refused', 'Suspended'], TCR_EXPIRED: ['refused', 'Expired'],
};
/**
 * Whether the carriers have approved the office's texts (10DLC), asked of Telnyx with the server's key, and whether
 * the company number is on an approved campaign. Only what the screen needs is passed on: nothing of the business's papers.
 */
export async function approval() {
  if (!process.env.TELNYX_API_KEY) return { state: 'none', words: 'The Telnyx key is not on the server', campaigns: [] };
  const { from } = await getSmsSettings();
  const campaigns = [];
  for (const b of (await ask('/10dlc/brand?recordsPerPage=50'))?.records || []) {
    for (const c of (await ask(`/10dlc/campaign?recordsPerPage=50&brandId=${encodeURIComponent(b.brandId)}`))?.records || []) {
      const [state, words] = STAGE[c.campaignStatus] || (c.submissionStatus === 'FAILED' ? ['refused', 'Not accepted'] : ['waiting', 'Waiting']);
      campaigns.push({ id: c.tcrCampaignId || c.campaignId, use: c.usecase || '', state, words, numbers: Number(c.assignedPhoneNumbersCount) || 0,
        why: state === 'refused' ? text(typeof c.failureReasons === 'string' ? c.failureReasons : c.failureReasons ? JSON.stringify(c.failureReasons) : '', 600).replace(/\b\d{2}-?\d{7}\b/g, '…') : '' });
    }
  }
  const best = ['approved', 'waiting', 'refused'].map((k) => campaigns.find((c) => c.state === k)).find(Boolean);
  const on = from && best?.state === 'approved' ? await ask(`/10dlc/phone_number_campaigns/${encodeURIComponent(from)}`) : null;
  return { state: best?.state || 'none', words: best?.words || 'No campaign has been sent for approval', why: best?.why || '', campaigns, number: on?.assignmentStatus || null };
}

/** Whether one number may send: it is on a campaign the phone companies approved. Nothing is said to Telnyx, only asked. */
export async function numberApproval(from) {
  if (!process.env.TELNYX_API_KEY) return { state: 'none', words: 'The Telnyx key is not on the server' };
  const on = from && await ask(`/10dlc/phone_number_campaigns/${encodeURIComponent(from)}`);
  const id = on && (on.campaignId || on.telnyxCampaignId || on.tcrCampaignId);
  if (!id) return { state: 'none', words: 'This number is not on an approved campaign yet' };
  const c = await ask(`/10dlc/campaign/${encodeURIComponent(id)}`);
  const [state, words] = STAGE[c?.campaignStatus] || ['waiting', 'Waiting'];
  if (state === 'approved' && on.assignmentStatus !== 'ASSIGNED') return { state: 'waiting', words: 'Approved, and the number is being added to it' };
  return { state, words };
}

/**
 * A property's own line for texts: { ask, from, sender, live }. ask: its public pages have the boxes about texts (the phone
 * companies look at them before they approve). live: texts really go, which takes an approved number that no other property uses.
 */
export async function savePlaceTexts(placeId, body = {}) {
  const p = await mustPlace(placeId);
  const s = await getSmsSettings();
  const lines = await textLines(s);
  if (lines.ofPlace(p.id) === lines.ofPlace(null)) throw bad('This property’s texts are set up in Text messages.', 409);
  const next = { ...p.texts };
  if ('from' in body) {
    const raw = text(body.from, 30);
    const from = raw ? e164(raw) : '';
    if (raw && !from) throw bad('The number is a full phone number, like +1 713 555 1234.');
    const taken = from && (from === s.from ? lines.ofPlace(null) : lines.ofNumber(from));
    if (taken && taken.place_id !== p.id) throw bad(`${taken.place || 'Another property'} texts from that number. Each property needs its own.`, 409);
    if (from !== (next.from || '')) next.live = false; // another number has to be approved too
    next.from = from;
  }
  if ('sender' in body) next.sender = text(body.sender, 40);
  if ('ask' in body) next.ask = !!body.ask;
  if ('live' in body) next.live = !!body.live;
  if (next.live && !p.texts.live) {
    if (!next.from) throw bad('Put in this property’s number first.');
    const a = await numberApproval(next.from);
    if (a.state !== 'approved') throw bad(`Texts for ${p.name} cannot go on yet. ${a.words}.`, 409);
  }
  if (next.live) next.ask = true;
  await keepOwn(p.id, 'texts', next);
  return next;
}

export async function saveSmsSettings(body = {}) {
  const now = await getSmsSettings();
  const next = { ...now, quiet: { ...now.quiet }, events: { ...now.events } };
  if ('from' in body) {
    const raw = text(body.from, 30);
    next.from = raw ? e164(raw) : '';
    if (raw && !next.from) throw bad('The company number is a full phone number, like +1 409 555 1234.');
  }
  if ('sender' in body) next.sender = text(body.sender, 40);
  if ('footer' in body) next.footer = text(body.footer, 120);
  if ('quiet' in body) {
    next.quiet.from = whole(body.quiet?.from ?? now.quiet.from, 0, 23, 'Quiet from');
    next.quiet.to = whole(body.quiet?.to ?? now.quiet.to, 0, 23, 'Quiet until');
  }
  for (const [k, v] of Object.entries(body.events || {})) {
    const def = EVENTS.find((e) => e.key === k);
    if (!def || !v || typeof v !== 'object') continue;
    const e = { ...next.events[k] };
    if ('on' in v) e.on = !!v.on;
    if ('body' in v) {
      e.body = text(v.body, 640);
      if (e.body.length < 10) throw bad(`${def.label}: write the text (at least 10 characters).`);
    }
    if (def.days && 'days' in v) e.days = list(v.days, 365, `${def.label}: days`);
    if (def.hours && 'hours' in v) e.hours = list(v.hours, 168, `${def.label}: hours`);
    next.events[k] = e;
  }
  if ('live' in body) {
    next.live = !!body.live;
    if (next.live && !process.env.TELNYX_API_KEY) throw bad('Sending cannot go on yet: the Telnyx key is not on the server.');
    if (next.live && !next.from) throw bad('Put in the company number before switching sending on.');
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('sms', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(next));
  return next;
}

export const isQuiet = ({ from, to }, hour) => (from === to ? false : from < to ? hour >= from && hour < to : hour >= from || hour < to);

// ---------- phone numbers and people ----------

/** A phone number as texts need it: +15551234567. A local one (409-555-1234) gets the business's country code. Null when it is not a number. */
export function e164(phone) {
  const raw = String(phone ?? '').trim();
  let d = raw.replace(/\D/g, '');
  if (!d) return null;
  const code = region().phone_code || '1';
  if (raw.startsWith('+')) { /* already international */ } else if (d.startsWith('00')) d = d.slice(2);
  else if (code === '1' && d.length === 10) d = `1${d}`;
  else if (code === '1' && d.length === 11 && d.startsWith('1')) { /* has it */ } else if (d.startsWith('0')) d = `${code}${d.slice(1)}`;
  else if (d.length <= 10) d = `${code}${d}`;
  if (d.length < 10 || d.length > 15) return null;
  if (d.startsWith('1') && d.length !== 11) return null;
  return `+${d}`;
}
const last10 = (p) => String(p ?? '').replace(/\D/g, '').slice(-10);
const PHONE_SQL = (col) => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;

/** A condition to add after a WHERE, from what onlyMine and its like give: nothing when there is no limit. */
const also = (c) => (c ? ` AND ${c.sql}` : '');
const argsOf = (c) => c?.args || [];

/** Who a number belongs to: a tenant (with their current lease), else a prospect, else an applicant. Somebody limited is told only of their own. */
export async function whoIs(phone) {
  const k = last10(phone);
  if (k.length < 10) return {};
  const [lease, mt, mp, ma] = [onlyMine('u.building_id'), myTenants('t'), onlyMine('building_id', 'created_by'), onlyMine('building_id', 'NULL::int')];
  const t = await db.prepare(`SELECT t.id, t.full_name, (SELECT b.id FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id WHERE b.tenant_id = t.id AND b.status = 'confirmed'${also(lease)}
      ORDER BY (b.end_date >= current_date) DESC, b.start_date DESC LIMIT 1) AS booking_id
    FROM lease_tenants t WHERE ${PHONE_SQL('t.phone')} = ?${also(mt)} ORDER BY t.id DESC LIMIT 1`).get(...argsOf(lease), k, ...argsOf(mt));
  if (t) return { name: t.full_name, tenant_id: t.id, booking_id: t.booking_id };
  const p = await db.prepare(`SELECT id, full_name FROM lease_prospects WHERE ${PHONE_SQL('phone')} = ?${also(mp)} ORDER BY id DESC LIMIT 1`).get(k, ...argsOf(mp));
  if (p) return { name: p.full_name, prospect_id: p.id };
  const a = await db.prepare(`SELECT id, full_name FROM lease_applications WHERE ${PHONE_SQL('phone')} = ?${also(ma)} ORDER BY id DESC LIMIT 1`).get(k, ...argsOf(ma));
  if (a) return { name: a.full_name, application_id: a.id };
  return {};
}

/** Stops somebody limited from texting, or stopping texts to, a person of another property. A number that is nobody's here is fine. */
async function notAnothers(phone) {
  if (myLimit() && (await whoseNumber(phone)) === 'other') throw bad('That number is not one of your properties’.', 404);
}

export const optedOut = async (phone) => !!(await db.prepare('SELECT 1 FROM sms_optouts WHERE phone = ?').get(phone));

// ---------- putting a text in line ----------

/** Fill {words} in a text; a word with nothing to put in is left out. */
export const fill = (body, words) => String(body).replace(/\{(\w+)\}/g, (all, k) => (words[k] != null && words[k] !== '' ? String(words[k]) : ''))
  .replace(/[ \t]{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
export const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || '';

/** The line the texts to somebody go from (server/placeTexts.js). Somebody with no property, or nobody known here: the sender's own property, else where that number wrote to last. */
async function lineFor(to, s, phone = null) {
  const lines = await textLines(s);
  const building = await buildingOf(to);
  if (building) return lines.ofBuilding(building);
  const own = await ownPlace();
  if (own) return lines.ofPlace(own);
  const wrote = phone && await db.prepare("SELECT place_id FROM sms_messages WHERE phone = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(phone);
  return lines.ofPlace(wrote?.place_id);
}

/** The name texts are signed with: the one set for the property, else the property's own, else the company's. `who`: a lease's id, or the person as queueSms takes them. */
export async function companyName(who) {
  const s = await getSmsSettings();
  const { name } = await lineFor(typeof who === 'object' && who ? who : { booking_id: who }, s);
  if (name) return name;
  const bookingId = typeof who === 'object' ? who?.booking_id : who;
  const r = bookingId && await db.prepare(`SELECT c.name FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id
    JOIN prop_companies c ON c.id = bl.company_id WHERE b.id = ?`).get(bookingId);
  return r?.name || (await db.prepare('SELECT name FROM prop_companies ORDER BY id LIMIT 1').get())?.name || '';
}

/**
 * Whether this number may be texted. Automatic and bulk texts go only to somebody who agreed. One
 * typed by a person may also answer somebody who wrote to us in the last 30 days, or go to a number
 * that is nobody's here (the office's own phone, a plumber).
 */
async function mayText(phone, kind, known, needs, placeId) {
  if (await hasAgreed(phone, needs, placeId)) return true;
  if (kind === 'auto' || kind === 'bulk') return false;
  if (!known.tenant_id && !known.prospect_id && !known.application_id) return true;
  return !!(await db.prepare("SELECT 1 FROM sms_messages WHERE phone = ? AND direction = 'in' AND created_at > ? LIMIT 1").get(phone, nowMs() - 30 * 86400_000));
}

/** When a text that advertises may go next: 9 AM to 9 PM, on Sundays from noon (Texas law). Null: now. */
export function offerTime(now = nowMs()) {
  for (let ms = now, n = 0; n < 4; n += 1) {
    const { date, time } = clockHere(ms);
    const from = new Date(`${date}T12:00:00Z`).getUTCDay() === 0 ? '12:00' : '09:00';
    if (time < from) return msHere(date, from);
    if (time < '21:00') return ms === now ? null : ms;
    ms = msHere(date, '21:00') + 4 * 3600_000; // past nine: look again from the next day's start
  }
  return null;
}

/**
 * Put one text in line. `to`: { phone, name?, tenant_id?, booking_id?, prospect_id?, application_id? }.
 * kind: manual | reply | bulk | auto. event_key: an automatic text is written once only; a second
 * try with the same key does nothing and returns null. send_at: unix ms to wait for (scheduled).
 * line: the number to go from, when it is not the one of their property (an answer to HELP goes from the number they wrote to).
 * needs: the yes it takes, 'texts' or 'offers' (server/textConsent.js); an offer also waits for the hours offers may go.
 * Throws for a bad number, an opted-out one or somebody who never agreed, so a person sees why; the automatic texts skip those.
 */
export async function queueSms(to, body, { kind = 'manual', event = null, event_key = null, batch_id = null, send_at = null, by = null, needs = 'texts', line: given = null } = {}) {
  const phone = e164(to.phone);
  if (!phone) throw bad(`${to.name ? `${to.name}: ` : ''}there is no phone number to text, or it is not a full number.`);
  const words = text(body, MAX);
  if (!words) throw bad('Write the text.');
  await notAnothers(phone);
  if (await optedOut(phone)) throw bad(`${to.name || phone} has opted out of texts (replied STOP).`, 409);
  const ids = ['tenant_id', 'prospect_id', 'application_id'].filter((k) => to[k]);
  let known = to;
  if (!ids.length || !to.name) { // a reply typed in the inbox comes without the name
    const who = await whoIs(phone);
    if (!ids.length) known = { ...who, ...to, name: to.name || who.name };
    else if (ids.some((k) => Number(to[k]) === who[k])) known = { ...to, name: who.name };
  }
  const s = await getSmsSettings();
  const line = given || await lineFor(known, s, phone);
  if (!(await mayText(phone, kind, known, needs, line.place_id))) throw bad(`${known.name || phone} has not agreed to ${needs === 'offers' ? 'offers by text' : 'texts'} yet. When they say yes in writing, tick it on their page.`, 409);
  if (line.why) throw bad(line.why, 409);
  if (needs === 'offers') send_at = offerTime(Math.max(nowMs(), Number(send_at) || 0)) ?? send_at;
  const footer = (kind === 'auto' || kind === 'bulk') && s.footer && !words.includes(s.footer) ? `\n${s.footer}` : '';
  const later = send_at && Number(send_at) > nowMs() + 30_000;
  const r = await db.prepare(`INSERT INTO sms_messages (direction, phone, body, status, kind, event, event_key, batch_id, name, tenant_id, booking_id, prospect_id, application_id, send_at, created_by, place_id)
    VALUES ('out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_key) DO NOTHING RETURNING id`)
    .run(phone, `${words}${footer}`, later ? 'scheduled' : 'queued', kind, event, event_key, batch_id, known.name || null, known.tenant_id || null, known.booking_id || null,
      known.prospect_id || null, known.application_id || null, later ? Number(send_at) : null, by, line.place_id);
  if (!r.id) return null;
  kick();
  return getMessage(r.id);
}

/**
 * A sign-in code, which whoever holds the phone asked for a moment ago (server/portalPhone.js): at once, at any hour, with no
 * other yes needed, except after STOP. The last line lets the phone fill the code in by itself. Staff read these texts, so
 * what is kept here has no code in it. Resolves to whether it went.
 */
export async function textCode(to, code, minutes) {
  const phone = e164(to.phone);
  if (!phone || await optedOut(phone)) return false;
  const line = await lineFor(to, await getSmsSettings(), phone);
  if (line.why) return false;
  const site = (process.env.APP_URL || 'https://jnrpro.co').replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  const from = await companyName(to);
  const say = (digits) => `${from ? `${from}: ` : ''}${digits} is your code to sign in to the Riley tenant app. It works for ${minutes} minutes. Do not share it.`;
  let [status, error, id] = ['sent', null, null];
  if (line.live) {
    try { id = await sender({ from: line.from, to: phone, body: `${say(code)}\n\n@${site} #${code}` }); } catch (e) { [status, error] = ['failed', String(e.message).slice(0, 500)]; }
  }
  await db.prepare(`INSERT INTO sms_messages (direction, phone, body, status, test, kind, event, name, tenant_id, booking_id, place_id, provider_id, error, sent_at)
    VALUES ('out', ?, ?, ?, ?, 'auto', 'code', ?, ?, ?, ?, ?, ?, ?)`)
    .run(phone, say('••••••'), status, !line.live, to.name || null, to.tenant_id || null, to.booking_id || null, line.place_id, id || null, error, status === 'sent' ? nowMs() : null);
  return line.live && status === 'sent';
}

const SELECT = `SELECT m.*, u.name AS sent_by, pl.name AS place FROM sms_messages m LEFT JOIN users u ON u.id = m.created_by LEFT JOIN prop_places pl ON pl.id = m.place_id`;
export const getMessage = (id) => db.prepare(`${SELECT} WHERE m.id = ?`).get(id);

// ---------- sending ----------

/** Telnyx: send one text. Returns its id there. */
async function telnyxSend({ from, to, body }) {
  const base = (process.env.APP_URL || '').replace(/\/$/, '');
  const res = await fetch(`${API}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, text: body, ...(base ? { webhook_url: `${base}/api/sms/webhook` } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.errors?.map((e) => e.detail || e.title).join('; ') || `Telnyx said ${res.status}`);
  return j.data?.id;
}

let sender = telnyxSend;
/** For the tests: send through something else. */
export const useSender = (fn) => { sender = fn || telnyxSend; };

/**
 * Send what is waiting and due. Automatic and bulk texts wait out the quiet hours, except "maintenance is on the way":
 * somebody is about to knock, and in the morning it would be wrong. Returns how many were tried.
 */
export async function sendWaiting({ hour = hourHere(), limit = 25 } = {}) {
  const s = await getSmsSettings();
  const lines = await textLines(s);
  const quiet = isQuiet(s.quiet, hour);
  const due = await db.prepare(`SELECT id FROM sms_messages WHERE direction = 'out' AND status IN ('queued', 'scheduled') AND coalesce(send_at, 0) <= ?
    ${quiet ? "AND (kind NOT IN ('auto', 'bulk') OR event = 'wo_on_way')" : ''} ORDER BY coalesce(send_at, 0), id LIMIT ?`).all(nowMs(), limit);
  let n = 0;
  for (const { id } of due) {
    // Taken by this round only: a second server, or a second tick, finds it gone.
    const m = await db.prepare("UPDATE sms_messages SET status = 'sending' WHERE id = ? AND status IN ('queued', 'scheduled') RETURNING *").get(id);
    if (!m) continue;
    n++;
    if (await optedOut(m.phone)) {
      await db.prepare("UPDATE sms_messages SET status = 'failed', error = 'Opted out (replied STOP)' WHERE id = ?").run(m.id);
      continue;
    }
    const line = lines.ofPlace(m.place_id);
    if (line.why) { // switched off since it was written
      await db.prepare("UPDATE sms_messages SET status = 'failed', error = ? WHERE id = ?").run(line.why, m.id);
      continue;
    }
    if (!line.live) {
      await db.prepare("UPDATE sms_messages SET status = 'sent', test = true, sent_at = ? WHERE id = ?").run(nowMs(), m.id);
      continue;
    }
    try {
      const pid = await sender({ from: line.from, to: m.phone, body: m.body });
      await db.prepare("UPDATE sms_messages SET status = 'sent', provider_id = ?, sent_at = ? WHERE id = ?").run(pid || null, nowMs(), m.id);
    } catch (e) {
      await db.prepare("UPDATE sms_messages SET status = 'failed', error = ? WHERE id = ?").run(String(e.message).slice(0, 500), m.id);
    }
  }
  return n;
}

let running = false;
let again = false;
/** Send now, without waiting for the next tick; one round at a time. */
export function kick() {
  if (process.env.NODE_TEST_CONTEXT) return; // the tests send by calling sendWaiting themselves
  if (running) { again = true; return; }
  running = true;
  sendWaiting().catch((e) => console.error('[sms]', e.message)).finally(() => {
    running = false;
    if (again) { again = false; kick(); }
  });
}

let timer = null;
export function startSms() {
  if (timer) return;
  timer = setInterval(() => { kick(); answerWaiting().catch((e) => console.error('[sms] ai:', e.message)); }, 30_000);
  timer.unref();
  resumeAnswers().catch(() => {});
  // A text left half sent by a restart goes back in line.
  db.prepare("UPDATE sms_messages SET status = 'queued' WHERE status = 'sending'").run().catch(() => {});
}

// ---------- what Telnyx tells us: delivered, failed, and replies ----------

const STOP = /^(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out|revoke)$/i;
const START = /^(start|unstop|yes|subscribe)$/i;
const HELP = /^help$/i;

/**
 * The answer to a text that says only HELP, day or night, from the number they wrote to: who is texting and how to reach
 * them. The words next to every box about texts promise it, and so does what the phone companies approved.
 */
async function answerHelp(phone, line, id) {
  const p = line.place_id ? await placeById(line.place_id) : null;
  const call = usPhone(p?.phone) || p?.phone;
  const how = [call && `call ${call}`, p?.email && `email ${p.email}`].filter(Boolean).join(' or ') || 'write your question here and the office will answer';
  await queueSms({ phone }, `${line.name}: For help, ${how}. Message and data rates may apply. Reply STOP to opt out.`, { kind: 'reply', event: 'help', event_key: `help:${id}`, line });
}

/** Telnyx signs what it sends with its public key (Portal → Keys & Credentials → Public key). */
export function signedByTelnyx(raw, headers, key = process.env.TELNYX_PUBLIC_KEY, now = nowMs()) {
  if (!key) return false;
  const sig = headers['telnyx-signature-ed25519'];
  const ts = headers['telnyx-timestamp'];
  if (!sig || !ts || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  try {
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')]), format: 'der', type: 'spki' });
    return verify(null, Buffer.concat([Buffer.from(`${ts}|`), raw]), pub, Buffer.from(sig, 'base64'));
  } catch { return false; }
}

/** The office hears of a text on their phones: whoever holds Text messages, and works with that person's property. */
export async function ringOffice(m, { title, body } = {}) {
  const limits = await allLimits();
  const people = [];
  for (const u of await holders('sms')) if (!limits.has(u) || await isMine('text', m.id, limits.get(u))) people.push(u);
  import('./push.js').then((p) => p.sendPush(people, { title: title || `Text from ${m.name || m.phone}`, body: body || m.body, url: '/?leasing=sms', tag: `sms-${m.phone}` }))
    .catch((e) => console.error('[sms] push:', e.message));
}

/** One event from Telnyx: a text's status, or a text that came in. */
export async function takeEvent(event) {
  const type = event?.data?.event_type;
  const p = event?.data?.payload || {};
  if (type === 'message.sent' || type === 'message.finalized') {
    const st = p.to?.[0]?.status;
    const failed = ['delivery_failed', 'sending_failed', 'delivery_unconfirmed'].includes(st);
    const status = st === 'delivered' ? 'delivered' : failed ? 'failed' : 'sent';
    const error = failed ? (p.errors || []).map((e) => e.detail || e.title).join('; ') || st.replace(/_/g, ' ') : null;
    await db.prepare(`UPDATE sms_messages SET status = ?, error = coalesce(?, error), delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END
      WHERE provider_id = ? AND status NOT IN ('delivered')`).run(status, error, status, nowMs(), p.id);
    return { status };
  }
  if (type !== 'message.received') return { ignored: type };
  const phone = e164(p.from?.phone_number);
  if (!phone) return { ignored: 'no number' };
  const body = text(p.text, MAX) || (p.media?.length ? '[picture]' : '');
  if (p.id && await db.prepare('SELECT 1 FROM sms_messages WHERE provider_id = ?').get(p.id)) return { duplicate: true };
  const who = await whoIs(phone);
  const lines = await textLines(await getSmsSettings());
  const at = lines.ofNumber(e164(p.to?.[0]?.phone_number)); // the property whose number they wrote to
  const { id } = await db.prepare(`INSERT INTO sms_messages (direction, phone, body, status, kind, name, tenant_id, booking_id, prospect_id, application_id, provider_id, place_id)
    VALUES ('in', ?, ?, 'received', 'reply', ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .run(phone, body, who.name || null, who.tenant_id || null, who.booking_id || null, who.prospect_id || null, who.application_id || null, p.id || null, at?.place_id ?? null);
  const word = body.trim().replace(/[.!]+$/, '');
  let ask = true; // for the AI, where it is on: anything but the words the phone companies keep for themselves
  if (STOP.test(word)) {
    ask = false;
    await db.prepare("INSERT INTO sms_optouts (phone, source, note) VALUES (?, 'stop', ?) ON CONFLICT (phone) DO NOTHING").run(phone, `Replied "${word}"`);
  } else if (START.test(word)) {
    const { changes } = await db.prepare("DELETE FROM sms_optouts WHERE phone = ? AND source = 'stop'").run(phone);
    ask = !changes && /^yes$/i.test(word); // "yes" may also be the answer to a question
  } else if (HELP.test(word)) {
    ask = false;
    await answerHelp(phone, at || lines.ofPlace(null), id).catch((e) => console.error('[sms] help:', e.message));
  }
  const place = at?.place_id ?? lines.ofPlace(null).place_id;
  if (ask && await aiOn(place) && !(await optedOut(phone)) && !(await talkOf(phone)).person) {
    await db.prepare("UPDATE sms_messages SET ai = 'wait', place_id = ? WHERE id = ?").run(place, id); // the office hears of it when it needs a person
    answerSoon();
  } else await ringOffice({ id, phone, body, name: who.name });
  return { id };
}

// ---------- the inbox and history ----------

/** One line per number: the last text either way, who it is, and how many replies are unread. */
export async function threads({ q } = {}) {
  const [m, r, n] = [await myTexts('m'), await myTexts('r'), await myTexts('n')];
  const rows = await db.prepare(`SELECT DISTINCT ON (m.phone) m.phone, m.body, m.direction, m.status, m.event, m.created_at, ${NEEDS('m.phone')} AS needs, coalesce(m.name, (SELECT n.name FROM sms_messages n WHERE n.phone = m.phone AND n.name IS NOT NULL${also(n)} ORDER BY n.id DESC LIMIT 1)) AS name, (SELECT pl.name FROM prop_places pl WHERE pl.id = m.place_id) AS place, m.tenant_id, m.prospect_id, m.application_id,
      (SELECT count(*)::int FROM sms_messages r WHERE r.phone = m.phone AND r.direction = 'in' AND r.read_at IS NULL${also(r)}) AS unread,
      EXISTS (SELECT 1 FROM sms_optouts o WHERE o.phone = m.phone) AS opted_out
    FROM sms_messages m WHERE m.status <> 'cancelled'${also(m)} ORDER BY m.phone, m.created_at DESC, m.id DESC`).all(...argsOf(n), ...argsOf(r), ...argsOf(m));
  const words = String(q ?? '').trim().toLowerCase();
  return rows.filter((r) => !words || `${r.name || ''} ${r.phone} ${r.body}`.toLowerCase().includes(words))
    .sort((a, b) => b.needs - a.needs || (b.unread > 0) - (a.unread > 0) || Number(b.created_at) - Number(a.created_at));
}

/** Every text with one number, oldest first, and who it is. Reading it marks the replies read. */
export async function thread(phone, { read = true } = {}) {
  const p = e164(phone);
  if (!p) throw bad('Not a phone number');
  const mine = await myTexts('m');
  const messages = await db.prepare(`${SELECT} WHERE m.phone = ?${also(mine)} ORDER BY m.created_at, m.id`).all(p, ...argsOf(mine));
  if (mine && !messages.length && (await whoseNumber(p)) !== 'mine') throw bad('Not found', 404);
  if (read) await db.prepare(`UPDATE sms_messages m SET read_at = ? WHERE m.phone = ? AND m.direction = 'in' AND m.read_at IS NULL${also(mine)}`).run(nowMs(), p, ...argsOf(mine));
  const place = [...messages].reverse().find((m) => m.direction === 'in')?.place_id ?? (await textLines(await getSmsSettings())).ofPlace(null).place_id;
  return { phone: p, ...(await whoIs(p)), opted_out: await optedOut(p), ai: { on: await aiOn(place), ...(await talkOf(p)) }, messages };
}

/** Somebody of the office takes a conversation over from the AI, or gives it back. */
export async function whoAnswers({ phone, ai } = {}, by) {
  const p = e164(phone);
  if (!p) throw bad('Not a phone number');
  await notAnothers(p);
  await setTalk(p, ai ? 'ai' : 'person', { by });
  const answering = !!ai && await takeBack(p); // the text that is still waiting gets its answer too
  return { ...(await talkOf(p)), answering };
}

/** A tenant's texts, for their profile: by their id, or to the number they have now. */
export async function tenantTexts(tenantId) {
  const t = await db.prepare('SELECT id, full_name, phone FROM lease_tenants WHERE id = ?').get(Number(tenantId) || 0);
  if (!t) throw bad('Tenant not found', 404);
  const phone = e164(t.phone);
  const mine = await myTexts('m');
  const messages = await db.prepare(`${SELECT} WHERE (m.tenant_id = ? OR m.phone = ?)${also(mine)} ORDER BY m.created_at DESC, m.id DESC LIMIT 300`).all(t.id, phone || '-', ...argsOf(mine));
  return { phone, opted_out: phone ? await optedOut(phone) : false, messages };
}

/** Every text that went or will go, newest first, for the History and Scheduled lists. */
export async function sentList({ status, kind, q, limit = 200 } = {}) {
  const where = ["m.direction = 'out'"];
  const args = [];
  if (status === 'scheduled') where.push("m.status IN ('scheduled', 'queued') AND m.send_at IS NOT NULL");
  else if (['sent', 'delivered', 'failed', 'cancelled', 'queued'].includes(status)) { where.push('m.status = ?'); args.push(status); }
  if (['manual', 'bulk', 'auto', 'reply'].includes(kind)) { where.push('m.kind = ?'); args.push(kind); }
  const mine = await myTexts('m');
  if (mine) { where.push(mine.sql); args.push(...mine.args); }
  const words = String(q ?? '').trim().toLowerCase();
  if (words) { where.push("lower(concat_ws(' ', m.name, m.phone, m.body)) LIKE ?"); args.push(`%${words}%`); }
  return db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${status === 'scheduled' ? 'm.send_at, m.id' : 'm.created_at DESC, m.id DESC'} LIMIT ?`).all(...args, Math.min(Number(limit) || 200, 1000));
}

export async function cancelMessage(id) {
  const r = await db.prepare("UPDATE sms_messages SET status = 'cancelled' WHERE id = ? AND status IN ('queued', 'scheduled') RETURNING id").get(Number(id) || 0);
  if (!r) throw bad('It has already gone, or was cancelled.', 409);
  return getMessage(r.id);
}

/** Cancel every text of a bulk send that has not gone yet. */
export async function cancelBatch(id) {
  const r = await db.prepare("UPDATE sms_messages SET status = 'cancelled' WHERE batch_id = ? AND status IN ('queued', 'scheduled')").run(Number(id) || 0);
  return { cancelled: r.changes };
}

// ---------- to one person ----------

/** A text typed by staff to one number (and who it is, when that is known). `send_at`: later, unix ms. */
export async function sendOne(body = {}, by) {
  const to = { phone: body.phone, name: text(body.name, 120) || undefined };
  for (const k of ['tenant_id', 'booking_id', 'prospect_id', 'application_id']) if (Number(body[k])) to[k] = Number(body[k]);
  if (to.tenant_id && !to.phone) to.phone = (await db.prepare('SELECT phone FROM lease_tenants WHERE id = ?').get(to.tenant_id))?.phone;
  // The lease it is about, so the text is that property's: their latest one, of this person's own properties.
  if (to.tenant_id && !to.booking_id) {
    const u = onlyMine('u.building_id');
    to.booking_id = (await db.prepare(`SELECT b.id FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id WHERE b.tenant_id = ? AND b.status = 'confirmed'${also(u)}
      ORDER BY (b.end_date >= current_date) DESC, b.start_date DESC LIMIT 1`).get(to.tenant_id, ...argsOf(u)))?.id;
  }
  if (to.tenant_id && !to.name) to.name = (await db.prepare('SELECT full_name FROM lease_tenants WHERE id = ?').get(to.tenant_id))?.full_name;
  const send_at = readWhen(body);
  return queueSms(to, body.body, { kind: body.reply ? 'reply' : 'manual', send_at, by });
}

/** When to send: send_date and send_time on the clock where the business is, or send_at in unix ms. None is now. */
function readWhen({ send_at: v, send_date, send_time } = {}) {
  if (send_date) {
    v = msHere(String(send_date), String(send_time || '09:00'));
    if (!v) throw bad('The time to send is not a time.');
  }
  if (v == null || v === '') return null;
  const ms = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(ms)) throw bad('The time to send is not a time.');
  if (ms < nowMs() - 60_000) throw bad('The time to send has already passed.');
  if (ms > nowMs() + 366 * 86400_000) throw bad('Send within a year.');
  return ms;
}

// ---------- to many: bulk ----------

/**
 * Who a bulk text goes to. audience.type:
 *   all: every current tenant · buildings: { ids } · floors: { building_id, floors } · units: { ids }
 *   owing: current tenants who are behind · tenants: { ids } · applicants: { statuses? } · prospects: open ones
 * Each person once, by number; who cannot be texted (no number, opted out, never agreed) is listed with why.
 * Somebody limited to some properties reaches only the people of those, and {balance} is what is owed there.
 */
export async function audienceOf(a = {}, today = todayHere()) {
  const ids = (v) => (Array.isArray(v) ? v : []).map(Number).filter(Boolean);
  const here = onlyMine('u.building_id'); // theirs, for somebody limited
  const current = `b.status = 'confirmed' AND b.end_date >= ?::date`;
  const TENANTS = `SELECT DISTINCT ON (t.id) t.id AS tenant_id, b.id AS booking_id, t.full_name AS name, t.phone, u.unit_no, u.floor, bl.name AS building, bl.id AS building_id
    FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id`;
  const order = `${also(here)} ORDER BY t.id, b.start_date`;
  const mine = argsOf(here);
  let rows;
  switch (a.type) {
    case 'all': rows = await db.prepare(`${TENANTS} WHERE ${current}${order}`).all(today, ...mine); break;
    case 'buildings': rows = await db.prepare(`${TENANTS} WHERE ${current} AND bl.id = ANY(?::int[])${order}`).all(today, ids(a.ids), ...mine); break;
    case 'floors': rows = await db.prepare(`${TENANTS} WHERE ${current} AND bl.id = ? AND coalesce(u.floor, '') = ANY(?::text[])${order}`)
      .all(today, Number(a.building_id) || 0, (Array.isArray(a.floors) ? a.floors : []).map(String), ...mine); break;
    case 'units': rows = await db.prepare(`${TENANTS} WHERE ${current} AND u.id = ANY(?::int[])${order}`).all(today, ids(a.ids), ...mine); break;
    case 'tenants': rows = await db.prepare(`${TENANTS} WHERE t.id = ANY(?::int[])${also(here)} ORDER BY t.id, (b.end_date >= ?::date) DESC, b.start_date DESC`).all(ids(a.ids), ...mine, today); break;
    case 'owing': {
      const owed = await db.prepare(`SELECT b.tenant_id, sum(i.amount - (SELECT coalesce(sum(p.amount), 0) FROM lease_payments p WHERE p.installment_id = i.id)) AS owed
        FROM lease_installments i JOIN lease_bookings b ON b.id = i.booking_id JOIN prop_units u ON u.id = b.unit_id
        WHERE b.status <> 'draft' AND i.kind <> 'credit' AND i.label <> 'HUD/Agency' AND i.due_date < ?::date${also(here)} GROUP BY b.tenant_id`).all(today, ...mine);
      const behind = owed.filter((o) => Number(o.owed) > 0.004);
      const of = new Map(behind.map((o) => [o.tenant_id, Number(o.owed)]));
      rows = (await db.prepare(`${TENANTS} WHERE ${current} AND t.id = ANY(?::int[])${order}`).all(today, [...of.keys()], ...mine))
        .map((r) => ({ ...r, balance: cash(of.get(r.tenant_id), { exact: true }) }));
      break;
    }
    case 'applicants': {
      const st = (Array.isArray(a.statuses) && a.statuses.length ? a.statuses : ['new', 'approved', 'conditions']).map(String);
      const own = onlyMine('a.building_id', 'NULL::int');
      rows = await db.prepare(`SELECT a.id AS application_id, a.full_name AS name, a.phone, bl.name AS building, a.building_id FROM lease_applications a
        LEFT JOIN prop_buildings bl ON bl.id = a.building_id WHERE a.status = ANY(?::text[])${also(own)} ORDER BY a.id DESC`).all(st, ...argsOf(own));
      break;
    }
    case 'prospects': {
      const own = onlyMine('p.building_id', 'p.created_by');
      rows = await db.prepare(`SELECT p.id AS prospect_id, p.full_name AS name, p.phone, bl.name AS building, u.unit_no, p.building_id FROM lease_prospects p
        LEFT JOIN prop_buildings bl ON bl.id = p.building_id LEFT JOIN prop_units u ON u.id = p.unit_id LEFT JOIN lease_bookings b ON b.id = p.booking_id
        WHERE p.status <> 'lost' AND (p.booking_id IS NULL OR b.status = 'cancelled')${also(own)} ORDER BY p.id DESC`).all(...argsOf(own));
      break;
    }
    default: throw bad('Choose who the text goes to.');
  }
  const out = await db.prepare('SELECT phone FROM sms_optouts').all();
  const stopped = new Set(out.map((o) => o.phone));
  const needs = a.type === 'prospects' ? 'offers' : 'texts'; // what is sent to prospects together is about apartments
  const agreed = await agreedNumbers(needs);
  const lines = await textLines(await getSmsSettings());
  const own = await ownPlace();
  const seen = new Set();
  const people = [];
  for (const r of rows) {
    const phone = e164(r.phone);
    const line = r.building_id ? lines.ofBuilding(r.building_id) : lines.ofPlace(own);
    const skip = !phone ? 'No phone number' : stopped.has(phone) ? 'Opted out' : !agreed.has(phone, line.place_id) ? NOT_AGREED[needs] : line.why || (seen.has(phone) ? 'Same number as someone above' : null);
    if (phone) seen.add(phone);
    people.push({ ...r, phone: phone || r.phone || null, skip, from: line.name });
  }
  return people;
}

const AUDIENCE_NAMES = { all: 'All current tenants', buildings: 'Buildings', floors: 'Floors', units: 'Units', owing: 'Tenants who owe', tenants: 'Chosen tenants', applicants: 'Applicants', prospects: 'Prospects' };

/** Send one text to everyone in an audience, now or at `send_at`. {name}, {first}, {unit}, {building}, {balance} are each person's own. */
export async function sendBulk(body = {}, by) {
  const words = text(body.body, MAX);
  if (words.length < 5) throw bad('Write the text.');
  const people = (await audienceOf(body.audience)).filter((p) => !p.skip);
  if (!people.length) throw bad('Nobody in that group can be texted.');
  const send_at = readWhen(body);
  const label = text(body.label, 120) || AUDIENCE_NAMES[body.audience?.type] || 'Bulk';
  const { id } = await db.prepare('INSERT INTO sms_batches (body, audience, label, count, send_at, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
    .run(words, JSON.stringify(body.audience), label, people.length, send_at, by ?? null);
  const company = await companyName(); // a property with no name of its own
  let n = 0;
  for (const p of people) {
    const msg = fill(words, { name: p.name, first: firstName(p.name), unit: p.unit_no, building: p.building, balance: p.balance, company: p.from || company });
    await queueSms({ phone: p.phone, name: p.name, tenant_id: p.tenant_id, booking_id: p.booking_id, prospect_id: p.prospect_id, application_id: p.application_id },
      msg, { kind: 'bulk', batch_id: id, send_at, by, needs: body.audience?.type === 'prospects' ? 'offers' : 'texts' }).then(() => n++).catch(() => {});
  }
  await db.prepare('UPDATE sms_batches SET count = ? WHERE id = ?').run(n, id);
  return { batch_id: id, count: n };
}

/** For the pickers: the buildings, their units and floors, and the current tenants with their numbers. */
export async function pickList(today = todayHere()) {
  const [b, u, here] = [onlyMine('id'), onlyMine('building_id'), onlyMine('u.building_id')];
  return {
    buildings: await db.prepare(`SELECT id, name FROM prop_buildings${b ? ` WHERE ${b.sql}` : ''} ORDER BY name`).all(...argsOf(b)),
    units: await db.prepare(`SELECT id, unit_no, coalesce(floor, '') AS floor, building_id FROM prop_units${u ? ` WHERE ${u.sql}` : ''}
      ORDER BY NULLIF(regexp_replace(unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, unit_no`).all(...argsOf(u)),
    tenants: await db.prepare(`SELECT DISTINCT ON (t.id) t.id, t.full_name AS name, t.phone, u.unit_no, bl.name AS building, (b.end_date >= ?::date) AS current
      FROM lease_tenants t JOIN lease_bookings b ON b.tenant_id = t.id AND b.status = 'confirmed' JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id${here ? ` WHERE ${here.sql}` : ''}
      ORDER BY t.id, (b.end_date >= ?::date) DESC, b.start_date DESC`).all(today, ...argsOf(here), today),
  };
}

export async function batches() {
  const mine = await myBatches('s');
  return db.prepare(`SELECT s.id, s.body, s.label, s.count, s.send_at, s.created_at, u.name AS sent_by,
      (SELECT count(*)::int FROM sms_messages m WHERE m.batch_id = s.id AND m.status = 'delivered') AS delivered,
      (SELECT count(*)::int FROM sms_messages m WHERE m.batch_id = s.id AND m.status = 'failed') AS failed,
      (SELECT count(*)::int FROM sms_messages m WHERE m.batch_id = s.id AND m.status IN ('queued', 'scheduled', 'sending')) AS waiting,
      (SELECT count(*)::int FROM sms_messages m WHERE m.batch_id = s.id AND m.test) AS test
    FROM sms_batches s LEFT JOIN users u ON u.id = s.created_by${mine ? ` WHERE ${mine.sql}` : ''} ORDER BY s.id DESC LIMIT 100`).all(...argsOf(mine));
}

// ---------- templates and opt-outs ----------

// The wording is every property's. Somebody limited reads what the whole office keeps, adds their own,
// and changes or deletes only those; what a limited person added shows to them and the office alone.
export async function listTemplates() {
  const limit = myLimit();
  if (!limit) return db.prepare('SELECT id, name, body FROM sms_templates ORDER BY lower(name)').all();
  return db.prepare(`SELECT t.id, t.name, t.body, (t.created_by IS DISTINCT FROM ?::int) AS shared FROM sms_templates t
    WHERE t.created_by = ?::int OR NOT EXISTS (SELECT 1 FROM building_limits l WHERE l.user_id = t.created_by) ORDER BY lower(t.name)`).all(limit.user_id, limit.user_id);
}
async function ownTemplate(id) {
  const limit = myLimit();
  if (limit && !(await db.prepare('SELECT 1 FROM sms_templates WHERE id = ? AND created_by = ?').get(Number(id) || 0, limit.user_id))) throw bad('This template is every property’s. Add your own instead.', 403);
}
function readTemplate(body = {}) {
  const name = text(body.name, 80);
  const words = text(body.body, MAX);
  if (!name) throw bad('Give the template a name.');
  if (words.length < 5) throw bad('Write the text of the template.');
  return { name, words };
}
export async function addTemplate(body, by) {
  const { name, words } = readTemplate(body);
  const { id } = await db.prepare('INSERT INTO sms_templates (name, body, created_by) VALUES (?, ?, ?) RETURNING id').run(name, words, by ?? null);
  return { id, name, body: words };
}
export async function updateTemplate(id, body) {
  await ownTemplate(id);
  const { name, words } = readTemplate(body);
  const r = await db.prepare('UPDATE sms_templates SET name = ?, body = ? WHERE id = ?').run(name, words, Number(id) || 0);
  if (!r.changes) throw bad('Template not found', 404);
  return { id: Number(id), name, body: words };
}
export async function removeTemplate(id) {
  await ownTemplate(id);
  const r = await db.prepare('DELETE FROM sms_templates WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('Template not found', 404);
  return { ok: true };
}

/** Whether a number on the opt-out list is theirs to see: their person's, or nobody's that they put there. */
const myOptout = (whose, by) => whose === 'mine' || (whose === 'nobody' && by === myLimit().user_id);
export async function listOptouts() {
  let rows = await db.prepare('SELECT o.phone, o.source, o.note, o.created_at, o.created_by, u.name AS added_by FROM sms_optouts o LEFT JOIN users u ON u.id = o.created_by ORDER BY o.created_at DESC').all();
  if (myLimit()) {
    const kept = [];
    for (const r of rows) if (myOptout(await whoseNumber(r.phone), r.created_by)) kept.push(r);
    rows = kept;
  }
  for (const r of rows) r.name = (await whoIs(r.phone)).name || null;
  return rows.map(({ created_by, ...r }) => r);
}
export async function addOptout(body = {}, by) {
  const phone = e164(body.phone);
  if (!phone) throw bad('Give a full phone number.');
  await notAnothers(phone);
  await db.prepare("INSERT INTO sms_optouts (phone, source, note, created_by) VALUES (?, 'staff', ?, ?) ON CONFLICT (phone) DO UPDATE SET note = EXCLUDED.note")
    .run(phone, text(body.note, 300) || null, by ?? null);
  // What was waiting for them does not go.
  await db.prepare("UPDATE sms_messages SET status = 'cancelled', error = 'Opted out' WHERE phone = ? AND status IN ('queued', 'scheduled')").run(phone);
  return { ok: true, phone };
}
export async function removeOptout(phone) {
  const p = e164(phone);
  if (myLimit()) {
    const o = await db.prepare('SELECT created_by FROM sms_optouts WHERE phone = ?').get(p || '-');
    if (!o || !myOptout(await whoseNumber(p), o.created_by)) throw bad('That number is not on the list.', 404);
  }
  const r = await db.prepare('DELETE FROM sms_optouts WHERE phone = ?').run(p || '-');
  if (!r.changes) throw bad('That number is not on the list.', 404);
  return { ok: true };
}

// ---------- private links a text carries ----------

/** A short private link to a payment's receipt, good for 180 days. */
export async function receiptLink(paymentId) {
  const token = randomBytes(16).toString('base64url');
  await db.prepare("INSERT INTO sms_links (token, kind, ref_id, expires_at) VALUES (?, 'receipt', ?, ?)").run(token, paymentId, nowMs() + 180 * 86400_000);
  return `${(process.env.APP_URL || '').replace(/\/$/, '')}/api/r/${token}`;
}

export const linkRoutes = Router();
linkRoutes.get('/:token', (req, res, next) => (async () => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const l = await db.prepare('SELECT kind, ref_id, expires_at FROM sms_links WHERE token = ?').get(String(req.params.token).slice(0, 60));
  if (!l || Number(l.expires_at) < nowMs()) return res.status(404).type('text').send('This link is no longer in use. Please contact the office.');
  const { receiptPdf } = await import('./leasingReceipt.js');
  const { bytes, name } = await receiptPdf(l.ref_id);
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.type('application/pdf').send(bytes);
})().catch(next));

// ---------- routes ----------

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Telnyx's events: mounted before the JSON parser, with the body as it came, so its signature can be checked. */
export const webhookRoute = wrap(async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!signedByTelnyx(raw, req.headers)) {
    console.warn('[sms] webhook refused: not signed by Telnyx', process.env.TELNYX_PUBLIC_KEY ? '' : '(TELNYX_PUBLIC_KEY is not set)');
    return res.status(403).json({ error: 'Not signed' });
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'Not JSON' }); }
  res.json(await takeEvent(event));
});

export const smsRoutes = Router();
const r = smsRoutes;
const master = (req) => req.user.role === 'master';
/** How many replies nobody has read: of theirs, for somebody limited. */
async function unreadReplies() {
  const mine = await myTexts('m');
  return (await db.prepare(`SELECT count(*)::int AS n FROM sms_messages m WHERE m.direction = 'in' AND m.read_at IS NULL${also(mine)}`).get(...argsOf(mine))).n;
}
r.get('/sms/overview', wrap(async (req, res) => {
  const s = await getSmsSettings();
  const unread = await unreadReplies();
  const has = await (await import('./modules.js')).userModules(req.user);
  const line = (await textLines(s)).ofPlace(await ownPlace()); // somebody of one property: its own number
  res.json({ connection: { ...connection(s), from: line.from, live: line.live, why: line.why }, unread, master: master(req), bulk: has.includes('smsbulk'), sender: s.sender, footer: s.footer, quiet: s.quiet });
}));
r.get('/sms/unread', wrap(async (req, res) => res.json({ unread: await unreadReplies() })));
r.get('/sms/people', wrap(async (req, res) => res.json(await pickList())));
r.get('/sms/threads', wrap(async (req, res) => res.json(await threads(req.query))));
r.get('/sms/thread', wrap(async (req, res) => res.json(await thread(req.query.phone))));
r.post('/sms/thread/ai', wrap(async (req, res) => res.json(await whoAnswers(req.body, req.user.id))));
r.get('/sms/sent', wrap(async (req, res) => res.json(await sentList(req.query))));
r.get('/sms/tenant/:id', wrap(async (req, res) => res.json(await tenantTexts(req.params.id))));
r.post('/sms/send', wrap(async (req, res) => res.json(await sendOne(req.body, req.user.id))));
r.post('/sms/messages/:id/cancel', wrap(async (req, res) => res.json(await cancelMessage(req.params.id))));
r.get('/sms/bulk', wrap(async (req, res) => res.json(await batches())));
r.post('/sms/bulk/preview', wrap(async (req, res) => res.json(await audienceOf(req.body?.audience))));
r.post('/sms/bulk', wrap(async (req, res) => res.json(await sendBulk(req.body, req.user.id))));
r.post('/sms/bulk/:id/cancel', wrap(async (req, res) => res.json(await cancelBatch(req.params.id))));
r.get('/sms/templates', wrap(async (req, res) => res.json(await listTemplates())));
r.post('/sms/templates', wrap(async (req, res) => res.json(await addTemplate(req.body, req.user.id))));
r.put('/sms/templates/:id', wrap(async (req, res) => res.json(await updateTemplate(req.params.id, req.body))));
r.delete('/sms/templates/:id', wrap(async (req, res) => res.json(await removeTemplate(req.params.id))));
r.get('/sms/optouts', wrap(async (req, res) => res.json(await listOptouts())));
r.post('/sms/optouts', wrap(async (req, res) => res.json(await addOptout(req.body, req.user.id))));
r.delete('/sms/optouts/:phone', wrap(async (req, res) => res.json(await removeOptout(req.params.phone))));
// The automatic texts and the connection: the master's.
r.get('/sms/settings', requireMaster, wrap(async (req, res) => {
  const s = await getSmsSettings();
  res.json({ ...s, connection: connection(s), events_list: EVENTS });
}));
r.get('/sms/ai', requireMaster, wrap(async (req, res) => res.json(await aiOverview())));
r.put('/sms/ai', requireMaster, wrap(async (req, res) => { await saveAi(req.body); res.json(await aiOverview()); }));
r.post('/sms/ai/try', requireMaster, wrap(async (req, res) => res.json(await tryAi(req.body))));
r.get('/sms/approval', requireMaster, wrap(async (req, res) => res.json(await approval())));
r.put('/sms/settings', requireMaster, wrap(async (req, res) => {
  const s = await saveSmsSettings(req.body);
  res.json({ ...s, connection: connection(s), events_list: EVENTS });
}));

