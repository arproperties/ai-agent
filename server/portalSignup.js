import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { db, tx } from './db.js';
import { hashPassword, verifyPassword } from './auth.js';
import { bad, logEvent, todayHere } from './leasing.js';
import { myLimit, sees } from './buildingAccess.js';
import { mailReady, sendPlain } from './mailer.js';
import { places } from './places.js';
import { digitsOf, limiter, slow, wrongCode } from './portalPhone.js';
import { textCode } from './sms.js';
import { dropDevices } from './tenantApp.js';

// A tenant makes their own account with an email and a password (the "Email" side of /portal). They type their name, unit,
// phone, email and a password. Knowing those proves nothing, so the account opens in one of two ways:
//
//   1. The phone or the email is the one on a lease that has not ended: six digits go to it, by text where that property's
//      texts are on, else by email when the office's mail is connected. Typed in, they are in at once.
//   2. Otherwise somebody in the office says yes (Tenant portal → Accounts), after seeing what matches the lease and what
//      does not: what somebody typed proves nothing, so the page has them call the number on the lease first. The phone they signed up on then opens by itself; on any other they sign in with the email and password.
//
// A forgotten password: six digits to the phone on the lease and to the email, and a new one is chosen with them.
//
// The page says the same thing either way, so nobody can find out from it who lives here. `key` is known only to the
// browser that signed up; its hash is kept, like the code's and the password's.

const MINUTES = 10;
const TRIES = 5;
const AGAIN = 30; // seconds before another code
const KEEP_DAYS = 30;
const now = () => Math.floor(Date.now() / 1000);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const ten = (phone) => String(phone ?? '').replace(/\D/g, '').slice(-10);
// An apartment building's wifi is one address for many tenants.
const madeFromHere = limiter(20, 60);
const madeForEmail = limiter(5, 60);
const sentToPhone = limiter(5, 60);
const forgotFromHere = limiter(40, 60);
const forgotForEmail = limiter(5, 60);
const looksFromHere = limiter(600, 15);
const triesFromHere = limiter(60, 15);

const unitOf = (s) => String(s ?? '').toUpperCase().replace(/^\s*(UNIT|APT|APARTMENT|NO|NUMBER)\b/, '').replace(/[^A-Z0-9]/g, '');
const wordsOf = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length > 2);

/** Everybody with a lease that has not ended, once each. */
async function living(today) {
  return db.prepare(`SELECT DISTINCT ON (t.id) t.id, t.full_name AS name, t.phone, t.email, b.id AS booking_id, u.unit_no AS unit, bl.id AS building_id, bl.name AS building, a.status AS access, a.email AS login
    FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id LEFT JOIN portal_accounts a ON a.tenant_id = t.id
    WHERE b.status = 'confirmed' AND b.end_date >= ?::date ORDER BY t.id, b.start_date DESC`).all(today);
}

/** Who they may be: those something they typed fits, the best first, with what fits. */
function whoFits(s, people) {
  const said = wordsOf(s.name);
  return people.map((p) => {
    const same = {
      phone: !!p.phone && ten(p.phone) === s.phone, email: !!p.email && p.email.trim().toLowerCase() === s.email,
      unit: unitOf(p.unit) === unitOf(s.unit_no) && (!s.building_ids || s.building_ids.includes(p.building_id)),
      name: wordsOf(p.name).some((w) => said.includes(w)),
    };
    return { ...p, same, points: 4 * same.phone + 4 * same.email + 3 * same.unit + 2 * same.name };
  }).filter((p) => p.points > 1).sort((a, b) => b.points - a.points || a.id - b.id).slice(0, 4);
}

/** Sends six digits to the phone or the email on the lease. Resolves to whether anything went. */
async function prove(s, today) {
  const fits = whoFits(s, await living(today)).filter((p) => p.same.phone || p.same.email);
  const [who, next] = fits;
  if (!who || who.access === 'disabled' || next?.points === who.points) return false; // two it could be: the office says which
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const t = now();
  const { changes } = await db.prepare(`UPDATE portal_signups SET tenant_id = ?, code_hash = ?, code_expires = ?, code_sent = ?, tries = 0
    WHERE id = ? AND status = 'waiting' AND coalesce(code_sent, 0) <= ?`).run(who.id, sha(`${s.id}:${code}`), t + MINUTES * 60, t, s.id, t - AGAIN);
  if (!changes) return true; // the one on its way is enough
  if (who.same.phone && sentToPhone(s.phone) && await textCode({ phone: s.phone, name: who.name, tenant_id: who.id, booking_id: who.booking_id }, code, MINUTES)) return true;
  if (who.same.email && await mailReady()) {
    await sendPlain(s.email, `${code} is your code for the Riley tenant app`, `${code} is your code to open your account in the Riley tenant app.\n\nIt works for ${MINUTES} minutes. Do not share it.\nIf you did not ask for it, you can ignore this email.`, who.building_id);
    return true;
  }
  await db.prepare('UPDATE portal_signups SET code_hash = NULL WHERE id = ?').run(s.id);
  return false;
}

/** "Make my account". The answer is the same for everybody, and does not wait for the text. */
export async function signUp(body = {}, ip = '', today = todayHere()) {
  const s = { name: clean(body.name, 120), unit_no: clean(body.unit, 20), email: clean(body.email, 200).toLowerCase() };
  if (wordsOf(s.name).length < 1) throw bad('Type your full name, as it is on your lease.');
  if (!unitOf(s.unit_no)) throw bad('Type your unit number.');
  s.phone = digitsOf(body.phone);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)) throw bad('That email is not a full email address.');
  const password = String(body.password ?? '').slice(0, 200);
  if (password.length < 8) throw bad('Choose a password of at least 8 characters.');
  if (!madeFromHere(ip) || !madeForEmail(s.email)) throw slow();
  const all = await places();
  const place = all.find((p) => p.slug === body.place) || (all.length === 1 ? all[0] : null);
  s.building_ids = place ? place.buildings.map((b) => b.id) : null;
  const key = randomBytes(24).toString('base64url');
  await db.prepare('DELETE FROM portal_signups WHERE created_at < ?').run(now() - KEEP_DAYS * 86400);
  s.id = (await db.prepare(`INSERT INTO portal_signups (key_hash, name, unit_no, place, building_ids, phone, email, password_hash) VALUES (?, ?, ?, ?, ?::int[], ?, ?, ?) RETURNING id`)
    .get(sha(key), s.name, s.unit_no, place?.name || null, s.building_ids, s.phone, s.email, await hashPassword(password))).id;
  const told = prove(s, today).catch((e) => { console.error('[tenant signup]', e.message); return false; }).then(async (went) => {
    if (went) return;
    const [best] = whoFits(s, await living(today));
    const { tellOffice } = await import('./portal.js'); // it is loaded after this file
    await tellOffice(best && best.points > 2 ? best.building_id : s.building_ids?.[0], `${s.name} wants an account`, `Unit ${s.unit_no}. Look whether it is them, then say yes or no.`, '/?leasing=portal', 'portal');
  }).catch((e) => console.error('[tenant signup]', e.message));
  return { answer: { ok: true, key, minutes: MINUTES, again: AGAIN }, told };
}

const byKey = (key) => db.prepare('SELECT * FROM portal_signups WHERE key_hash = ?').get(sha(String(key ?? '').slice(0, 100)));

/** Another code. The same answer whether one goes or not. */
export async function codeAgain({ key } = {}, ip = '', today = todayHere()) {
  if (!triesFromHere(ip)) throw slow();
  const s = await byKey(key);
  const told = s?.status === 'waiting' ? prove(s, today).catch((e) => console.error('[tenant signup]', e.message)) : null;
  return { answer: { ok: true, again: AGAIN }, told };
}

/** The account itself: made, or given this email and password when they had one. Signs out everywhere else. */
async function open(tenantId, s, said, by, bookingId) {
  return tx(async () => {
    const had = await db.prepare('SELECT status FROM portal_accounts WHERE tenant_id = ?').get(tenantId);
    if (had?.status === 'disabled') throw bad('Their portal access is turned off. Turn it on first.', 409);
    if (await db.prepare('SELECT 1 FROM portal_accounts WHERE lower(email) = ? AND tenant_id <> ?').get(s.email, tenantId)) throw bad('Another tenant signs in to the portal with that email.', 409);
    const a = await db.prepare(`INSERT INTO portal_accounts (tenant_id, email, password_hash, status, created_by) VALUES (?, ?, ?, 'active', ?)
      ON CONFLICT (tenant_id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, status = 'active', invite_hash = NULL, invite_expires = NULL RETURNING id`).get(tenantId, s.email, s.password_hash, by);
    await db.prepare('DELETE FROM portal_sessions WHERE account_id = ?').run(a.id);
    await dropDevices(a.id);
    await db.prepare('DELETE FROM portal_signups WHERE email = ? AND id <> ?').run(s.email, s.id);
    if (bookingId) await logEvent(bookingId, 'portal_joined', said, by);
    return a.id;
  });
}

/** The six digits typed in. Gives the id of the account to sign in to. */
export async function enterSignup({ key, code } = {}, ip = '', today = todayHere()) {
  if (!triesFromHere(ip)) throw slow();
  const typed = String(code ?? '').replace(/\D/g, '');
  const s = await db.prepare(`UPDATE portal_signups SET tries = tries + 1 WHERE key_hash = ? AND status = 'waiting' AND code_hash IS NOT NULL AND code_expires > ? AND tries < ? RETURNING *`).get(sha(String(key ?? '').slice(0, 100)), now(), TRIES);
  if (!s || typed.length !== 6 || !timingSafeEqual(Buffer.from(s.code_hash), Buffer.from(sha(`${s.id}:${typed}`)))) throw wrongCode();
  const who = (await living(today)).find((p) => p.id === s.tenant_id);
  if (!who || who.access === 'disabled') throw wrongCode();
  const id = await open(who.id, s, 'Made an account in the tenant app with their email', null, who.booking_id);
  await db.prepare('DELETE FROM portal_signups WHERE id = ?').run(s.id);
  return id;
}

/** How it stands, for the phone they signed up on: { state: waiting, no or gone }, or { id } of their account once the office said yes, one time. */
export async function signupState({ key } = {}, ip = '') {
  if (!looksFromHere(ip)) throw slow();
  const s = await byKey(key);
  if (s?.status !== 'yes') return { state: s?.status || 'gone' };
  await db.prepare('DELETE FROM portal_signups WHERE id = ?').run(s.id);
  const a = await db.prepare("SELECT id FROM portal_accounts WHERE tenant_id = ? AND lower(email) = ? AND status = 'active'").get(s.tenant_id, s.email);
  return a ? { id: a.id } : { state: 'gone' };
}

/** For somebody whose email and password open nothing yet: why, only when the password is the one they chose. */
export async function notYet(email, password) {
  const rows = await db.prepare("SELECT status, password_hash FROM portal_signups WHERE email = ? AND status <> 'yes' ORDER BY id DESC LIMIT 3").all(email);
  for (const s of rows) if (await verifyPassword(password, s.password_hash)) return s.status;
  return null;
}

// ---------- a forgotten password ----------

const resetKey = (email) => `reset:${email}`; // beside the sign-in codes, in portal_codes

/** Six digits to the phone on their lease and to their email, whichever can be reached. Resolves to whether any went. */
export async function makeReset(email) {
  const a = await db.prepare(`SELECT a.tenant_id, t.full_name AS name, t.phone, l.booking_id, l.building_id FROM portal_accounts a JOIN lease_tenants t ON t.id = a.tenant_id
    LEFT JOIN LATERAL (SELECT b.id AS booking_id, u.building_id FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id WHERE b.tenant_id = t.id AND b.status = 'confirmed' ORDER BY b.end_date DESC LIMIT 1) l ON true
    WHERE lower(a.email) = ? AND a.status = 'active'`).get(email);
  if (!a) return false;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const t = now();
  const { changes } = await db.prepare(`INSERT INTO portal_codes (phone, code_hash, expires_at, tries, sent_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, tries = 0, sent_at = EXCLUDED.sent_at WHERE portal_codes.sent_at <= ?`)
    .run(resetKey(email), sha(`${resetKey(email)}:${code}`), t + MINUTES * 60, t, t - AGAIN);
  if (!changes) return false;
  const phone = ten(a.phone);
  const texted = phone.length === 10 && sentToPhone(phone) && await textCode({ phone, name: a.name, tenant_id: a.tenant_id, booking_id: a.booking_id }, code, MINUTES).catch(() => false);
  if (!(await mailReady())) return !!texted;
  await sendPlain(email, `${code} is your code for the Riley tenant app`, `${code} is your code to choose a new password in the Riley tenant app.\n\nIt works for ${MINUTES} minutes. Do not share it.\nIf you did not ask for it, you can ignore this email. Your password stays as it is.`, a.building_id);
  return true;
}

/** "Forgot your password?". The same answer for every email. */
export function forgot({ email: typed } = {}, ip = '') {
  const email = clean(typed, 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('That email is not a full email address.');
  if (!forgotFromHere(ip) || !forgotForEmail(email)) throw slow();
  const told = makeReset(email).catch((e) => console.error('[tenant password]', e.message));
  return { answer: { ok: true, again: AGAIN, minutes: MINUTES }, told };
}

/** The code and a new password. Signs out everywhere else. Gives the id of the account. */
export async function setForgotten({ email: typed, code, password } = {}, ip = '') {
  const email = clean(typed, 200).toLowerCase();
  const word = String(password ?? '').slice(0, 200);
  if (word.length < 8) throw bad('Choose a password of at least 8 characters.');
  if (!triesFromHere(ip)) throw slow();
  const digits = String(code ?? '').replace(/\D/g, '');
  const kept = await db.prepare('UPDATE portal_codes SET tries = tries + 1 WHERE phone = ? AND expires_at > ? AND tries < ? RETURNING code_hash').get(resetKey(email), now(), TRIES);
  if (!kept || digits.length !== 6 || !timingSafeEqual(Buffer.from(kept.code_hash), Buffer.from(sha(`${resetKey(email)}:${digits}`)))) throw wrongCode();
  const hash = await hashPassword(word);
  return tx(async () => {
    const a = await db.prepare("UPDATE portal_accounts SET password_hash = ?, invite_hash = NULL, invite_expires = NULL WHERE lower(email) = ? AND status = 'active' RETURNING id").get(hash, email);
    if (!a) throw wrongCode();
    await db.prepare('DELETE FROM portal_sessions WHERE account_id = ?').run(a.id);
    await dropDevices(a.id);
    await db.prepare('DELETE FROM portal_codes WHERE phone = ?').run(resetKey(email));
    return a.id;
  });
}

/** A tenant who came in with their phone number adds an email and a password. */
export async function addPassword(account, body = {}) {
  const email = clean(body.email, 200).toLowerCase();
  const password = String(body.password ?? '').slice(0, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('That email is not a full email address.');
  if (password.length < 8) throw bad('Choose a password of at least 8 characters.');
  if (await db.prepare('SELECT 1 FROM portal_accounts WHERE lower(email) = ? AND id <> ?').get(email, account.id)) throw bad('Another tenant signs in with that email. Use a different one.', 409);
  const { changes } = await db.prepare('UPDATE portal_accounts SET email = ?, password_hash = ? WHERE id = ? AND password_hash IS NULL').run(email, await hashPassword(password), account.id);
  if (!changes) throw bad('You already have a password. Change it below.', 409);
  return { ok: true };
}

// ---------- the office ----------

/** Those waiting for the office, newest first, each with who they may be. Somebody of one property sees its own. */
export async function listSignups(today = todayHere()) {
  const limit = myLimit();
  const rows = await db.prepare("SELECT id, name, unit_no, place, building_ids, phone, email, created_at, code_hash IS NOT NULL AS sent FROM portal_signups WHERE status = 'waiting' AND created_at > ? ORDER BY id DESC LIMIT 200").all(now() - KEEP_DAYS * 86400);
  if (!rows.length) return [];
  const here = (await living(today)).filter((p) => sees(limit, p.building_id));
  return rows.map((s) => ({ ...s, people: whoFits(s, here) }))
    .filter((s) => !limit || (s.building_ids ? s.building_ids.some((b) => sees(limit, b)) : s.people.some((p) => p.points > 2)))
    .map(({ building_ids, people, ...s }) => ({ ...s, people: people.map(({ points, booking_id, building_id, ...p }) => p) }));
}

const waitingOne = async (id, today) => (await listSignups(today)).find((s) => s.id === Number(id)) || (() => { throw bad('Somebody has answered this already.', 404); })();

/** Yes: it is this tenant. Their account opens with the email and password they chose. */
export async function sayYes(id, tenantId, by, today = todayHere()) {
  const { id: signup } = await waitingOne(id, today);
  const who = (await living(today)).find((p) => p.id === Number(tenantId) && sees(myLimit(), p.building_id));
  if (!who) throw bad('Pick which tenant they are.');
  const s = await db.prepare('SELECT * FROM portal_signups WHERE id = ?').get(signup);
  await open(who.id, s, 'The office said yes to their account in the tenant app', by, who.booking_id);
  await db.prepare("UPDATE portal_signups SET status = 'yes', tenant_id = ?, code_hash = NULL, decided_by = ?, decided_at = ? WHERE id = ?").run(who.id, by, now(), signup);
  if (await mailReady().catch(() => false)) sendPlain(s.email, 'Your Riley account is ready', `Hi ${s.name},\n\nYour account in the Riley tenant app is ready. Sign in with this email and the password you chose.`, who.building_id).catch((e) => console.error('[tenant signup]', e.message));
  return listSignups(today);
}

/** No: it is nobody who lives here. */
export async function sayNo(id, by, today = todayHere()) {
  const s = await waitingOne(id, today);
  await db.prepare("UPDATE portal_signups SET status = 'no', code_hash = NULL, decided_by = ?, decided_at = ? WHERE id = ?").run(by, now(), s.id);
  return listSignups(today);
}
