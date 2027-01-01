import { Router } from 'express';
import multer from 'multer';
import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { db, tx } from './db.js';
import { DATA_DIR, VAPID_PUBLIC_KEY } from './config.js';
import { hashPassword, verifyPassword } from './auth.js';
import { saveFile, sendDoc } from './properties.js';
import { bad, isDate, bookingRef, listBookings, getBooking, bookingPayments, ledger, logEvent, monthlyRent, netRent, METHODS, todayHere, money } from './leasing.js';
import { createWorkOrder, getWorkOrder, listWorkOrders, updateWorkOrder, addWorkOrderFiles, getWorkOrderFile, STAGE as WO_STATUS, LIVE } from './workOrders.js';
import { holders } from './modules.js';
import { allLimits, myLimit, myPortalTenants, myTenants, onlyMine, sees } from './buildingAccess.js';
import { region } from './leasingRegion.js';
import { hasAgreed } from './textConsent.js';
import { langFor, lookFor, lookOf } from './look.js';
import { cardOfBuilding } from './places.js';
import { dictationRoute } from './dictation.js';
import { dropDevice, dropDevices, hasDevice, makePass, manifestFor, passSession, saveDevice, tellTenant, tenantOf, withPhones } from './tenantApp.js';
import { pushReady } from './push.js';
import { askCode, enterCode } from './portalPhone.js';
import { addPassword, codeAgain, enterSignup, forgot, listSignups, notYet, sayNo, sayYes, setForgotten, signUp, signupState } from './portalSignup.js';
import { addTenantPhotos, dropTenantPhoto, inspectionDue, saveTenantInspection, sendTenantInspection, tenantInspection, tenantPhoto } from './tenantInspection.js';

// The tenant portal: each tenant signs in to an account of their own and sees their lease, what
// they owe and have paid, their repairs, their documents, the office's notices, and can write to
// the office. It is apart from the staff app in every way: its own accounts (portal_accounts), its
// own cookie (sent only to /api/portal), and every query is narrowed to the signed-in tenant.
//
//   1. A tenant signs in by themselves, with the phone number on their lease and a code by text (server/portalPhone.js).
//      Their account is made then; it has no email and no password.
//      Or they make an account with an email and a password, and prove who they are or wait for the office's yes (server/portalSignup.js).
//   2. Or staff invite them (Tenant portal → Accounts). An invite link comes back; staff send it themselves, by
//      WhatsApp or by text from here. Nothing is emailed (no silent email). The tenant opens /portal/invite/<key>
//      and chooses a password, and may sign in with their email and that too. A forgotten one: a new link.
//   3. Online payment is not part of this yet: it waits for Zego's keys. The portal says how to pay.
//
// What a tenant does is written where staff already look: a repair is a work order (from_portal),
// a message on a repair is a line of its history, and a question, a renewal request or a notice to
// vacate is a request on the staff's Tenant portal page.
//
// A tenant may delete their account themselves (Account → Delete my account), and staff may for them: the app
// stores ask for both, and for a page that says how (client/public/delete-account.html). The account goes, with
// its sign-ins and phones; the lease, its money and its repairs are the office's records and stay.
//
// Staff limited to some properties have that page for the tenants of those alone: its lists are cut
// down here, and one account, request or notice is checked by the gate (server/buildingAccess.js).

const COOKIE = 'jnr_portal';
const SESSION_DAYS = 60; // from the last time they opened it: an app on a phone does not ask for a password every month
const INVITE_DAYS = 14;
const REOPEN_DAYS = 30; // how long after a repair is finished the tenant may reopen it
const FILE_DIR = `${DATA_DIR}/leasing`;
const PORTAL_DIR = `${DATA_DIR}/portal`;
const now = () => Math.floor(Date.now() / 1000);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const clean = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const words = (v, max = 4000) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const methodName = (k) => METHODS.find(([m]) => m === k)?.[1] || k;

export const REQUEST_KINDS = { question: 'Question', renewal: 'Lease renewal', move_out: 'Notice to vacate' };
const DELETED = 'deleted'; // written by deleteAccount below, never sent by a tenant
const kindName = (k) => REQUEST_KINDS[k] || (k === DELETED ? 'Account deleted' : undefined);
export const REQUEST_STATUS = { open: 'Open', answered: 'Answered', closed: 'Closed' };

// ---------- accounts (staff) ----------

/** A link's path for the tenant: /portal/invite/<key>. Only its hash is kept, so a new one is made each time. */
const inviteLink = (token) => `/portal/invite/${token}`;

/** Current tenants (a lease that has not ended) and anyone who already has an account, with where they live and how their account stands. */
export async function portalTenants({ q } = {}, today = todayHere()) {
  const [theirs, here] = [myPortalTenants('t', today), onlyMine('u.building_id')];
  const rows = await db.prepare(`SELECT t.id, t.full_name, t.email, t.phone, a.id AS account_id, a.email AS login, a.status, a.invite_expires, a.last_login_at, a.app_at,
      l.id AS booking_id, l.unit_no, l.building, l.start_date, l.end_date, ${day('i.expires_on')} AS insurance_until, i.provider AS insurance
    FROM lease_tenants t
    LEFT JOIN portal_accounts a ON a.tenant_id = t.id
    LEFT JOIN portal_insurance i ON i.tenant_id = t.id
    LEFT JOIN LATERAL (SELECT b.id, u.unit_no, bl.name AS building, ${day('b.start_date')} AS start_date, ${day('b.end_date')} AS end_date
      FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id
      WHERE b.tenant_id = t.id AND b.status = 'confirmed'${here ? ` AND ${here.sql}` : ''} ORDER BY (b.end_date >= ?::date) DESC, b.start_date DESC LIMIT 1) l ON true
    WHERE (a.id IS NOT NULL OR EXISTS (SELECT 1 FROM lease_bookings b WHERE b.tenant_id = t.id AND b.status = 'confirmed' AND b.end_date >= ?::date))${theirs ? ` AND ${theirs.sql}` : ''}
    ORDER BY lower(l.building) NULLS LAST, NULLIF(regexp_replace(l.unit_no, '\\D', '', 'g'), '')::bigint NULLS LAST, l.unit_no, lower(t.full_name)`).all(...(here?.args || []), today, today, ...(theirs?.args || []));
  const term = clean(q).toLowerCase();
  const out = rows.map((r) => ({
    ...r,
    access: !r.account_id ? 'none' : r.status === 'disabled' ? 'disabled' : r.status === 'active' ? 'active' : Number(r.invite_expires) < now() ? 'expired' : 'invited',
  }));
  return term ? out.filter((r) => [r.full_name, r.email, r.phone, r.login, r.unit_no, r.building].join(' ').toLowerCase().includes(term)) : out;
}

/** One tenant's account, for its page: the account, their lease, insurance and requests. */
export async function portalTenant(tenantId, today = todayHere()) {
  const t = await db.prepare('SELECT id, full_name, email, phone FROM lease_tenants WHERE id = ?').get(Number(tenantId) || 0);
  if (!t) throw bad('Tenant not found', 404);
  const account = await db.prepare(`SELECT id, email, status, invite_expires, last_login_at, created_at, app_at,
    EXISTS (SELECT 1 FROM portal_devices d WHERE d.account_id = portal_accounts.id) AS notices FROM portal_accounts WHERE tenant_id = ?`).get(t.id);
  const insurance = await insuranceOf(t.id);
  const mine = theirRequests();
  const requests = await db.prepare(`SELECT r.id, r.kind, r.subject, r.status, r.staff_unread, r.created_at, r.updated_at ${REQUEST_FROM} WHERE r.tenant_id = ?${mine ? ` AND ${mine.sql}` : ''} ORDER BY r.updated_at DESC`).all(t.id, ...(mine?.args || []));
  return { tenant: { ...t, ...(await textsFor(t.phone)) }, account, insurance, requests: requests.map((r) => ({ ...r, kind_name: kindName(r.kind) })), leases: (await leasesOf(t.id, today)).map(leaseCard) };
}

/**
 * Make (or make again) a tenant's invite: a private link good for 14 days. For an account already in
 * use the link sets a new password, which is how a forgotten one is replaced. Returns the link's path.
 */
export async function inviteTenant(tenantId, body = {}, by) {
  const t = await db.prepare('SELECT id, full_name, email FROM lease_tenants WHERE id = ?').get(Number(tenantId) || 0);
  if (!t) throw bad('Tenant not found', 404);
  const had = await db.prepare('SELECT id, email, status FROM portal_accounts WHERE tenant_id = ?').get(t.id);
  if (had?.status === 'disabled') throw bad('Their portal access is turned off. Turn it on first.', 409);
  const email = clean(body.email || had?.email || t.email, 200).toLowerCase();
  if (!email) throw bad(`Type ${t.full_name}'s email: with a password, they sign in with it.`);
  if (!emailOk(email)) throw bad('That email is not a full email address.');
  const token = randomBytes(24).toString('base64url');
  const expires = now() + INVITE_DAYS * 86400;
  try {
    if (had) await db.prepare('UPDATE portal_accounts SET email = ?, invite_hash = ?, invite_expires = ? WHERE id = ?').run(email, sha(token), expires, had.id);
    else await db.prepare('INSERT INTO portal_accounts (tenant_id, email, invite_hash, invite_expires, created_by) VALUES (?, ?, ?, ?, ?)').run(t.id, email, sha(token), expires, by ?? null);
  } catch (e) {
    if (e.code === '23505') throw bad('Another tenant signs in to the portal with that email.', 409);
    throw e;
  }
  return { link: inviteLink(token), expires_at: expires, email, again: !!had };
}

/** The invite by text, from a person's press: a new link, sent to the tenant's phone. */
export async function textInvite(tenantId, body, by, base) {
  const made = await inviteTenant(tenantId, body, by);
  const t = await db.prepare('SELECT id, full_name, phone FROM lease_tenants WHERE id = ?').get(Number(tenantId));
  const { queueSms, companyName, firstName } = await import('./sms.js');
  const here = onlyMine('u.building_id');
  const lease = await db.prepare(`SELECT b.id FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id WHERE b.tenant_id = ? AND b.status = 'confirmed'${here ? ` AND ${here.sql}` : ''}
    ORDER BY b.start_date DESC LIMIT 1`).get(t.id, ...(here?.args || []));
  const from = await companyName(lease?.id);
  const url = `${(process.env.APP_URL || base || '').replace(/\/$/, '')}${made.link}`;
  const text = made.again
    ? `${from}: Hi ${firstName(t.full_name)}, here is your link to set a new password for your tenant portal: ${url} (works for ${INVITE_DAYS} days)`
    : `${from}: Hi ${firstName(t.full_name)}, your tenant portal is ready. See your balance, payments, repairs and documents. Set your password here: ${url} (works for ${INVITE_DAYS} days)`;
  const sms = await queueSms({ phone: t.phone, name: t.full_name, tenant_id: t.id, booking_id: lease?.id }, text, { kind: 'manual', by });
  return { ...made, sms };
}

/** Turn a tenant's access off (they are signed out at once) or back on. */
export async function setAccess(tenantId, on) {
  const a = await db.prepare('SELECT id, password_hash, last_login_at FROM portal_accounts WHERE tenant_id = ?').get(Number(tenantId) || 0);
  if (!a) throw bad('They have no portal account yet.', 404);
  await tx(async () => {
    await db.prepare('UPDATE portal_accounts SET status = ? WHERE id = ?').run(on ? (a.password_hash || a.last_login_at ? 'active' : 'invited') : 'disabled', a.id);
    if (!on) {
      await db.prepare('DELETE FROM portal_sessions WHERE account_id = ?').run(a.id);
      await dropDevices(a.id);
    }
  });
  return portalTenant(tenantId);
}

/** An account gone for good: its email and password, colors, language, sign-ins and phones. What the office keeps of the tenant is not in it. */
async function dropAccount(tenantId, said, by = null, booking = null) {
  const r = await db.prepare('DELETE FROM portal_accounts WHERE tenant_id = ?').run(tenantId);
  if (!r.changes) throw bad('They have no portal account.', 404);
  if (booking) await logEvent(booking.id, 'portal_deleted', said, by);
}

/** Staff delete a tenant's account, when the tenant asks them to. They can be invited again. */
export async function removeAccount(tenantId, by, today = todayHere()) {
  const id = Number(tenantId) || 0;
  const [b] = await leasesOf(id, today);
  await tx(() => dropAccount(id, 'Tenant portal account deleted by the office', by, b));
  return portalTenant(id, today);
}

// ---------- signing in (tenant) ----------

function readCookie(req) {
  const match = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  return match ? decodeURIComponent(match.slice(COOKIE.length + 1)) : null;
}
const giveCookie = (req, res, token) => res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/api/portal', maxAge: SESSION_DAYS * 86400 * 1000 });
async function startSession(req, res, accountId) {
  const token = randomBytes(32).toString('base64url');
  await db.prepare('INSERT INTO portal_sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)').run(sha(token), accountId, now() + SESSION_DAYS * 86400);
  await db.prepare('UPDATE portal_accounts SET last_login_at = ? WHERE id = ?').run(now(), accountId);
  giveCookie(req, res, token);
}
/** Opened again: they stay signed in from today, written down at most once a day. */
async function keepSession(req, res) {
  const token = readCookie(req);
  const until = now() + SESSION_DAYS * 86400;
  const { changes } = await db.prepare('UPDATE portal_sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ? AND expires_at < ?').run(until, sha(token), now(), until - 86400);
  if (changes) giveCookie(req, res, token);
}

const ACCOUNT = `SELECT a.id, a.tenant_id, a.email, a.status, a.look, a.lang, t.full_name, t.phone, t.email AS contact_email
  FROM portal_accounts a JOIN lease_tenants t ON t.id = a.tenant_id`;

export async function currentAccount(req) {
  const token = readCookie(req);
  const session = token ? sha(token) : passSession(req); // a file an iPhone opens outside the app (tenantApp.js)
  if (!session) return null;
  const a = await db.prepare(`${ACCOUNT} JOIN portal_sessions s ON s.account_id = a.id WHERE s.token_hash = ? AND s.expires_at > ?`).get(session, now());
  return a && a.status === 'active' ? a : null;
}

export function requireTenant(req, res, next) {
  currentAccount(req).then((a) => {
    if (!a) return res.status(401).json({ error: 'Please sign in' });
    req.account = a;
    next();
  }, next);
}

// 10 tries per address and email in 15 minutes, as for staff.
const attempts = new Map();
function tooMany(key) {
  const t = Date.now();
  const mine = (attempts.get(key) || []).filter((x) => t - x < 15 * 60000);
  attempts.set(key, mine);
  return mine.length >= 10;
}
const failed = (key) => attempts.set(key, [...(attempts.get(key) || []), Date.now()]);

export async function login(email, password, key) {
  if (tooMany(key)) throw bad('Too many tries. Please wait 15 minutes and try again.', 429);
  const a = await db.prepare('SELECT id, password_hash, status FROM portal_accounts WHERE lower(email) = ?').get(clean(email, 200).toLowerCase());
  if (!a?.password_hash || !(await verifyPassword(String(password ?? ''), a.password_hash))) {
    failed(key);
    const why = await notYet(clean(email, 200).toLowerCase(), String(password ?? ''));
    if (why === 'waiting') throw bad('The office has not said yes to your account yet. Please try again later, or call them.', 403);
    if (why === 'no') throw bad('The office could not find you on a lease. Please call them.', 403);
    throw bad('Wrong email or password.', 401);
  }
  if (a.status === 'disabled') throw bad('Your portal access is turned off. Please contact the office.', 403);
  attempts.delete(key);
  return a.id;
}

async function byInvite(token) {
  const a = await db.prepare(`SELECT a.id, a.tenant_id, a.email, a.status, t.full_name FROM portal_accounts a JOIN lease_tenants t ON t.id = a.tenant_id
    WHERE a.invite_hash = ? AND a.invite_expires > ?`).get(sha(String(token ?? '').slice(0, 100)), now());
  if (!a) throw bad('This link has expired or was replaced by a newer one. Please ask the office for a new link.', 410);
  if (a.status === 'disabled') throw bad('Your portal access is turned off. Please contact the office.', 403);
  return a;
}

/** What the invite page shows before a password is chosen. */
export async function invitePage(token) {
  const a = await byInvite(token);
  return { name: a.full_name, email: a.email, again: a.status === 'active', place: await placeFor(a.tenant_id) };
}

/** The tenant chooses their password from the invite link; the link is then used up. */
export async function acceptInvite(token, password) {
  const a = await byInvite(token);
  const p = String(password ?? '');
  if (p.length < 8) throw bad('Choose a password of at least 8 characters.');
  await tx(async () => {
    await db.prepare("UPDATE portal_accounts SET password_hash = ?, status = 'active', invite_hash = NULL, invite_expires = NULL WHERE id = ?").run(await hashPassword(p), a.id);
    await db.prepare('DELETE FROM portal_sessions WHERE account_id = ?').run(a.id); // a new password signs out everywhere else
    await dropDevices(a.id);
  });
  return a.id;
}

export async function changePassword(account, current, next) {
  const a = await db.prepare('SELECT password_hash FROM portal_accounts WHERE id = ?').get(account.id);
  if (!a.password_hash || !(await verifyPassword(String(current ?? ''), a.password_hash))) throw bad('Your current password is not right.');
  if (String(next ?? '').length < 8) throw bad('Choose a new password of at least 8 characters.');
  await db.prepare('UPDATE portal_accounts SET password_hash = ? WHERE id = ?').run(await hashPassword(String(next)), account.id);
  return { ok: true };
}

/**
 * The tenant deletes their own account, with their password, or by saying they are sure when they have none. It is gone at once. The office finds it among the
 * requests: what else it has of them, and does not have to keep, is its to delete.
 */
export async function deleteAccount(account, { password, sure } = {}, today = todayHere()) {
  const key = `delete|${account.id}`;
  if (tooMany(key)) throw bad('Too many tries. Please wait 15 minutes and try again.', 429);
  const a = await db.prepare('SELECT password_hash FROM portal_accounts WHERE id = ?').get(account.id);
  if (a.password_hash ? !(await verifyPassword(String(password ?? ''), a.password_hash)) : sure !== true) {
    failed(key);
    throw bad(a.password_hash ? 'Your password is not right.' : 'Say that you are sure first.');
  }
  attempts.delete(key);
  const [b] = await leasesOf(account.tenant_id, today);
  await tx(async () => {
    await dropAccount(account.tenant_id, 'Tenant portal account deleted by the tenant', null, b);
    const r = await db.prepare('INSERT INTO portal_requests (tenant_id, booking_id, kind, subject, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
      .run(account.tenant_id, b?.id ?? null, DELETED, `Account deleted${b ? ` · Unit ${b.unit_no}` : ''}`, now());
    await db.prepare('INSERT INTO portal_request_messages (request_id, from_tenant, body) VALUES (?, true, ?)')
      .run(r.id, 'They deleted their account in the tenant app. Please delete anything else about them that we do not have to keep, then close this.');
  });
  await tellOffice(b?.building_id, `Account deleted · ${account.full_name}`, 'They deleted their account in the tenant app.', '/?leasing=portal', 'portal');
  return { ok: true };
}

// ---------- what the tenant sees ----------

/** The tenant's leases that are real (confirmed): the one they are in first, then any to come, then the past. */
export async function leasesOf(tenantId, today = todayHere()) {
  const all = (await listBookings({ tenant_id: tenantId }, today)).filter((b) => b.status === 'confirmed');
  const rank = { active: 0, upcoming: 1, ended: 2 };
  return all.sort((a, b) => rank[a.stage] - rank[b.stage] || (a.stage === 'upcoming' ? a.start_date.localeCompare(b.start_date) : b.start_date.localeCompare(a.start_date)));
}

async function placeOf(bookingId) {
  return db.prepare(`SELECT bl.address, bl.city, bl.emirate AS state, bl.zip, c.name AS company, coalesce(pl.phone, c.phone) AS office_phone, coalesce(pl.email, c.email) AS office_email
    FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id JOIN prop_companies c ON c.id = bl.company_id
    LEFT JOIN prop_places pl ON pl.id = bl.place_id
    WHERE b.id = ?`).get(bookingId);
}

/** The property a tenant lives in, by its own name (server/places.js). */
const placeFor = async (tenantId) => cardOfBuilding((await leasesOf(tenantId))[0]?.building_id);

/** A lease as the tenant sees it: no notes, no office fields. */
const leaseCard = (b) => ({
  id: b.id, ref: b.ref, stage: b.stage, unit_no: b.unit_no, building: b.building, building_id: b.building_id, company: b.company,
  start_date: b.start_date, end_date: b.end_date, rent: money(b.rent_period === 'week' ? netRent(b) : monthlyRent(b)), rent_period: b.rent_period, payment_frequency: b.payment_frequency,
  agency_rent: Number(b.rent_amount_2) || 0, deposit: b.security_deposit == null ? null : Number(b.security_deposit),
  move_in_date: b.move_in_date, notice_date: b.notice_date, expected_move_out: b.expected_move_out,
});

const mine = async (account, bookingId) => {
  const b = (await leasesOf(account.tenant_id)).find((x) => x.id === Number(bookingId));
  if (!b) throw bad('Not found', 404);
  return b;
};

/** The rows of a lease's charges for the tenant: their part and the housing authority's apart. */
const AGENCY = (r) => r.kind === 'rent' && r.label === 'HUD/Agency';
const chargeRow = (r) => ({ id: r.id, name: r.name, kind: r.kind, due_date: r.due_date, amount: r.amount, paid: r.paid, left: r.left, status: r.status, agency: AGENCY(r) });

/** Everything the home page shows, in one go. */
export async function home(account, today = todayHere()) {
  const leases = await leasesOf(account.tenant_id, today);
  const current = leases[0] || null;
  let balance = 0;
  let agencyDue = 0;
  const open = [];
  for (const b of leases) {
    balance = money(balance + (await ledger(b.id, today)).balance);
    for (const r of await bookingPayments(b.id, today)) {
      if (!(r.left > 0)) continue;
      if (AGENCY(r)) { if (r.due_date <= today) agencyDue = money(agencyDue + r.left); continue; }
      if (r.due_date <= addDays(today, 45)) open.push({ ...chargeRow(r), lease: b.ref, unit_no: b.unit_no });
    }
  }
  open.sort((a, b) => a.due_date.localeCompare(b.due_date));
  const place = current && await placeOf(current.id);
  return {
    tenant: { name: account.full_name, email: account.email },
    lease: current && { ...leaseCard(current), address: place && [place.address, place.city, [place.state, place.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') },
    office: place ? { company: place.company, phone: place.office_phone, email: place.office_email } : await officeOf(),
    balance,
    agency_due: agencyDue,
    overdue: money(open.filter((r) => r.status === 'overdue').reduce((t, r) => t + r.left, 0)),
    due: open,
    next: open.find((r) => r.due_date >= today) || null,
    announcements: await announcementsFor(account, today),
    repairs: (await repairsOf(account, today)).filter((w) => LIVE.includes(w.status)).length,
    unread: await unreadOf(account),
    signing: await signingFor(account, today),
    inspection: await inspectionDue(account, today),
    currency: region().currency,
    payments_online: false, // Zego is not connected yet
  };
}

const officeOf = async () => {
  const c = await db.prepare('SELECT name AS company, phone, email FROM prop_companies ORDER BY id LIMIT 1').get();
  return c || { company: '', phone: null, email: null };
};

/** A lease waiting for the tenant to sign it online: the link staff made. */
async function signingFor(account, today) {
  const ids = (await leasesOf(account.tenant_id, today)).map((b) => b.id);
  const all = await db.prepare(`SELECT s.token, s.booking_id, s.expires_at FROM lease_signings s JOIN lease_bookings b ON b.id = s.booking_id
    WHERE b.tenant_id = ? AND s.status = 'sent' AND s.signed_at IS NULL AND s.expires_at > ? ORDER BY s.id DESC`).all(account.tenant_id, now());
  const s = all.find((x) => ids.includes(x.booking_id));
  return s ? { link: `/sign/${s.token}`, booking_id: s.booking_id } : null;
}

/** Each lease's charges, payments and running balance: the Payments page. */
export async function payments(account, today = todayHere()) {
  const out = [];
  for (const b of await leasesOf(account.tenant_id, today)) {
    const rows = await bookingPayments(b.id, today);
    const l = await ledger(b.id, today);
    out.push({
      lease: leaseCard(b),
      balance: l.balance,
      statement: l.rows.map((r) => ({ date: r.date, kind: r.kind, description: r.description, amount: r.amount, balance: r.balance,
        receipts: (r.parts || []).filter(() => r.method !== 'rent_manager').map((p) => ({ id: p.id, receipt_no: p.receipt_no, name: p.name, amount: p.amount })) })),
      charges: rows.filter((r) => r.amount > 0).map(chargeRow),
      history: rows.flatMap((r) => r.payments.map((p) => ({ id: p.id, date: p.received_on, amount: p.amount, method: methodName(p.method), reference: p.reference, for: r.name, receipt_no: p.receipt_no,
        receipt: p.method !== 'rent_manager' }))).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id),
    });
  }
  return { leases: out, currency: region().currency, payments_online: false };
}

/** The receipt PDF of one of the tenant's own payments. */
export async function tenantReceipt(account, paymentId) {
  const p = await db.prepare(`SELECT p.id FROM lease_payments p JOIN lease_installments i ON i.id = p.installment_id JOIN lease_bookings b ON b.id = i.booking_id
    WHERE p.id = ? AND b.tenant_id = ? AND b.status = 'confirmed'`).get(Number(paymentId) || 0, account.tenant_id);
  if (!p) throw bad('Not found', 404);
  const { receiptPdf } = await import('./leasingReceipt.js');
  return receiptPdf(p.id);
}

// ---------- notices from the office ----------

/** The notices for this tenant: to everyone, to their building, or to their lease; the newest first; none past its last day. */
async function announcementsFor(account, today) {
  const leases = (await leasesOf(account.tenant_id, today)).filter((b) => b.stage !== 'ended');
  const buildings = [...new Set(leases.map((b) => b.building_id))];
  const ids = leases.map((b) => b.id);
  const rows = await db.prepare(`SELECT id, title, body, building_id, booking_id, building_ids, ${day('until')} AS until, created_at FROM portal_announcements
    WHERE (until IS NULL OR until >= ?::date) ORDER BY created_at DESC, id DESC LIMIT 100`).all(today);
  const toAll = (a) => !a.building_id && !a.booking_id && !a.building_ids;
  return rows.filter((a) => toAll(a) || (a.building_id && buildings.includes(a.building_id)) || (a.booking_id && ids.includes(a.booking_id)) || a.building_ids?.some((b) => buildings.includes(b)))
    .map(({ building_id, booking_id, building_ids, ...a }) => ({ ...a, personal: !!booking_id }));
}

/** The notices as the office sees them. Somebody limited has those their own tenants see: to their buildings or leases, and to everyone (`shared`, not theirs to take down). */
export async function listAnnouncements(today = todayHere()) {
  const limit = myLimit();
  const rows = await db.prepare(`SELECT a.id, a.title, a.body, a.building_id, a.booking_id, a.building_ids, un.building_id AS lease_building,
      (SELECT string_agg(g.name, ', ' ORDER BY lower(g.name)) FROM ( -- a whole property by its own name, not every building of it
        SELECT CASE WHEN pl.id IS NOT NULL AND count(*) = (SELECT count(*) FROM prop_buildings y WHERE y.place_id = pl.id) THEN pl.name ELSE string_agg(x.name, ', ' ORDER BY lower(x.name)) END AS name
        FROM prop_buildings x LEFT JOIN prop_places pl ON pl.id = x.place_id WHERE x.id = ANY(a.building_ids) GROUP BY pl.id, pl.name) g) AS places, ${day('a.until')} AS until, a.created_at, bl.name AS building, u.name AS by,
      t.full_name AS tenant, un.unit_no, (a.until IS NOT NULL AND a.until < ?::date) AS past
    FROM portal_announcements a LEFT JOIN prop_buildings bl ON bl.id = a.building_id LEFT JOIN users u ON u.id = a.created_by
    LEFT JOIN lease_bookings b ON b.id = a.booking_id LEFT JOIN lease_tenants t ON t.id = b.tenant_id LEFT JOIN prop_units un ON un.id = b.unit_id
    ORDER BY a.created_at DESC, a.id DESC`).all(today);
  const at = (a) => a.building_ids || [a.building_id ?? a.lease_building].filter(Boolean);
  return rows.filter((a) => !limit || !at(a).length || at(a).some((b) => limit.ids.includes(b)))
    .map(({ building_ids, lease_building, ...a }) => {
      if (!limit) return a;
      const on = building_ids || [a.building_id ?? lease_building].filter(Boolean);
      const shared = !on.length || !on.every((b) => limit.ids.includes(b));
      return { ...a, shared, ...(shared && building_ids ? { places: 'several buildings' } : {}) }; // another property is not named
    });
}

/** Who a notice can go to: every building, and every lease that has not ended. */
export async function noticePlaces(today = todayHere()) {
  const mine = onlyMine('id');
  const buildings = await db.prepare(`SELECT id, name FROM prop_buildings${mine ? ` WHERE ${mine.sql}` : ''} ORDER BY lower(name)`).all(...(mine?.args || []));
  const leases = (await listBookings({}, today)).filter((b) => b.status === 'confirmed' && b.stage !== 'ended')
    .map((b) => ({ id: b.id, label: `${b.tenant} · Unit ${b.unit_no}, ${b.building}` })).sort((a, b) => a.label.localeCompare(b.label));
  return { buildings, leases, limited: !!mine };
}

export async function addAnnouncement(body = {}, by) {
  const title = clean(body.title, 150);
  const text = words(body.body, 4000);
  if (!title) throw bad('Give the notice a title.');
  if (!text) throw bad('Write the notice.');
  const building = Number(body.building_id) || null;
  const booking = Number(body.booking_id) || null;
  const place = Number(body.place_id) || null; // a whole property: every building of it
  if ([building, booking, place].filter(Boolean).length > 1) throw bad('Send it to a property, to a building or to one lease, not to more than one of them.');
  if (building && !(await db.prepare('SELECT 1 FROM prop_buildings WHERE id = ?').get(building))) throw bad('That building was not found.');
  if (booking) await getBooking(booking);
  const until = clean(body.until, 10) || null;
  if (until && !isDate(until)) throw bad('The last day is not a date.');
  // "Every tenant" from somebody limited is every tenant of their own properties, as they are now.
  const limit = myLimit();
  const of = place && (await db.prepare('SELECT id FROM prop_buildings WHERE place_id = ? ORDER BY id').all(place)).map((b) => b.id).filter((b) => sees(limit, b));
  if (of && !of.length) throw bad('That property was not found.', 404);
  const several = of || (limit && !building && !booking ? limit.ids : null);
  if (several && !several.length) throw bad('You have no property to send a notice to. Ask the master.', 403);
  const { id } = await db.prepare('INSERT INTO portal_announcements (title, body, building_id, booking_id, building_ids, until, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .run(title, text, building, booking, several, until, by ?? null);
  tellNotice(id, title, text);
  return (await listAnnouncements()).find((a) => a.id === id);
}

/** A notice, to the phones of those who see it. Not waited for. */
async function tellNotice(id, title, body) {
  try {
    const to = [];
    for (const a of await withPhones()) if ((await announcementsFor(a, todayHere())).some((x) => x.id === id)) to.push(a.tenant_id);
    await tellTenant(to, { title, body, tag: `notice-${id}` });
  } catch (e) { console.error('[portal] notice:', e.message); }
}

export async function removeAnnouncement(id) {
  if (myLimit()) {
    const a = (await listAnnouncements()).find((x) => x.id === Number(id));
    if (!a) throw bad('Not found', 404);
    if (a.shared) throw bad('This notice went to other properties too. Ask the master to take it down.', 403);
  }
  const r = await db.prepare('DELETE FROM portal_announcements WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('Not found', 404);
  return { ok: true };
}

// ---------- repairs (work orders) ----------

// What of a work order's history the tenant sees: its progress and the messages, not the office's own notes.
const SHOWN = {
  created: () => 'Request received',
  assigned: () => 'A technician has been assigned',
  accepted: (d) => `${(d || '').replace(/^Accepted by /, '').split(/\s+/)[0] || 'Your technician'} from maintenance accepted your request`,
  coming: (d) => (d || '').replace(/^On the way/, 'Your technician is on the way'),
  scheduled: (d) => (/^Scheduled for /.test(d || '') ? d.replace(/^Scheduled for (\d{4})-(\d{2})-(\d{2})/, 'Visit scheduled for $2/$3/$1') : 'Visit date changed'),
  status: (d) => (d || '').replace(/^.*?→\s*/, 'Status: '),
  reopened: () => 'Reopened',
  sent_back: () => 'Reopened', // why is between the office and whoever does it
  tenant_message: (d) => d,
  office_message: (d) => d,
};

// stage: accepted or on the way, before the work starts; technician: the first name of the maintenance person who took it.
const repairView = (w) => ({ id: w.id, ref: w.ref, category: w.category, priority: w.priority, detail: w.detail, status: w.status, stage: w.stage, status_name: WO_STATUS[w.stage || w.status],
  technician: w.assigned_user_id && w.accepted_at ? String(w.assigned_to || '').trim().split(/\s+/)[0] || null : null,
  coming: w.stage === 'coming' ? { at: w.coming_at, minutes: w.coming_minutes } : null,
  reported_on: w.reported_on, scheduled_on: w.scheduled_on, done_on: w.done_on, resolution: w.resolution, unit_no: w.unit_no, building: w.building });

async function repairsOf(account, today) {
  return (await listWorkOrders({ tenant_id: account.tenant_id }, today)).map(repairView);
}

export const listRepairs = (account, today = todayHere()) => repairsOf(account, today);

async function myRepair(account, id, today) {
  const w = await getWorkOrder(id, today).catch(() => null);
  if (!w || w.tenant_id !== account.tenant_id) throw bad('Not found', 404);
  return w;
}

export async function repair(account, id, today = todayHere()) {
  const w = await myRepair(account, id, today);
  const history = w.events.filter((e) => SHOWN[e.kind]).map((e) => ({ id: e.id, kind: e.kind, at: e.created_at,
    from: e.kind === 'tenant_message' ? 'you' : e.kind === 'office_message' ? 'office' : 'update', text: SHOWN[e.kind](e.detail) }));
  const done = ['done', 'closed'].includes(w.status);
  return { ...repairView(w), files: w.files.map((f) => ({ id: f.id, name: f.file_name, mime: f.file_mime })), history,
    can_reopen: done && (!w.done_on || w.done_on >= addDays(today, -REOPEN_DAYS)), can_message: w.status !== 'cancelled' };
}

export const REPAIR_KINDS = ['Plumbing', 'Electrical', 'Air conditioning / heating', 'Appliance', 'Doors and locks', 'Pest control', 'Leak or water damage', 'Other'];

/** The tenant reports a repair on the unit they live in. Urgent ones buzz the office as staff ones do. */
export async function reportRepair(account, body = {}, files = [], today = todayHere()) {
  const leases = (await leasesOf(account.tenant_id, today)).filter((b) => b.stage === 'active');
  const b = leases.find((x) => x.id === Number(body.booking_id)) || leases[0];
  if (!b) throw bad('There is no lease running today to report a repair on. Please call the office.', 409);
  const detail = words(body.detail, 1800);
  if (!detail) throw bad('Please say what is wrong.');
  const entry = body.entry === 'yes' ? 'Yes, staff may enter if I am not home.' : body.entry === 'no' ? 'No, please call me first to arrange a time.' : '';
  const full = [detail, entry && `Permission to enter: ${entry}`, clean(body.best_time, 200) && `Best time: ${clean(body.best_time, 200)}`].filter(Boolean).join('\n\n');
  const made = await createWorkOrder({ unit_id: b.unit_id, category: clean(body.category, 60) || null, priority: body.urgent === true || body.urgent === 'true' ? 'urgent' : 'normal',
    detail: full, reported_by: `${account.full_name} (tenant portal)`, reported_on: today }, null, today);
  await db.prepare('UPDATE lease_work_orders SET from_portal = true WHERE id = ?').run(made.id);
  if (files?.length) await addWorkOrderFiles(made.id, files, null, today);
  await tellOffice(made.building_id, `New repair request · Unit ${made.unit_no}`, `${account.full_name}: ${detail.slice(0, 140)}`, '/?leasing=workorders', 'workorders', made.priority === 'urgent');
  const { onWorkOrder } = await import('./smsAuto.js');
  await onWorkOrder(null, await getWorkOrder(made.id, today)); // the tenant's "request received" text, when it is switched on
  return repair(account, made.id, today);
}

export async function repairMessage(account, id, text, files = [], today = todayHere()) {
  const w = await myRepair(account, id, today);
  if (w.status === 'cancelled') throw bad('This request was cancelled. Please send a new one.', 409);
  const msg = words(text, 1000);
  if (!msg && !files?.length) throw bad('Write your message.');
  if (files?.length && w.status === 'closed') throw bad('Reopen the request to add photos.', 409);
  if (msg) await db.prepare("INSERT INTO lease_work_order_events (work_order_id, kind, detail) VALUES (?, 'tenant_message', ?)").run(w.id, msg);
  if (files?.length) await addWorkOrderFiles(w.id, files, null, today);
  await tellOffice(w.building_id, `Tenant message · ${w.ref}`, `${account.full_name}: ${(msg || 'sent photos').slice(0, 140)}`, '/?leasing=workorders', 'workorders');
  return repair(account, w.id, today);
}

export async function reopenRepair(account, id, why, today = todayHere()) {
  const r = await repair(account, id, today);
  if (!r.can_reopen) throw bad(`This request can no longer be reopened here. Please send a new one.`, 409);
  await updateWorkOrder(id, { reopen: true, note: `by the tenant${clean(why, 400) ? `: ${clean(why, 400)}` : ''}` }, null, today);
  const w = await getWorkOrder(id, today);
  await tellOffice(w.building_id, `Repair reopened · ${w.ref}`, `${account.full_name}: ${clean(why, 140) || 'not fixed'}`, '/?leasing=workorders', 'workorders');
  return repair(account, id, today);
}

export async function repairFile(account, fileId) {
  const f = await getWorkOrderFile(fileId);
  await myRepair(account, f.work_order_id);
  return f;
}

/** Staff write to the tenant on a work order: it shows in the tenant's portal, beside the repair. */
export async function officeMessage(workOrderId, text, by, today = todayHere()) {
  const w = await getWorkOrder(workOrderId, today);
  const msg = words(text, 1000);
  if (!msg) throw bad('Write the message.');
  if (!w.tenant_id) throw bad('This work order has no tenant to write to.', 409);
  await db.prepare("INSERT INTO lease_work_order_events (work_order_id, kind, detail, user_id) VALUES (?, 'office_message', ?, ?)").run(w.id, msg, by ?? null);
  tellTenant(w.tenant_id, { title: 'The office wrote about your repair', body: msg, url: '/portal/repairs', tag: `repair-${w.id}` });
  return getWorkOrder(w.id, today);
}

/** A push to the building's staff and the masters who hold the module, about something a tenant did. */
export async function tellOffice(buildingId, title, body, url, module, always = true, also = []) {
  if (!always) return;
  try {
    const people = await db.prepare(`SELECT user_id AS id FROM prop_building_staff WHERE building_id = ? UNION SELECT user_id FROM building_limits WHERE ?::int = ANY(building_ids)
      UNION SELECT id FROM users WHERE role = 'master'`).all(buildingId || 0, buildingId || 0); // the property's own account too
    const may = await holders(module);
    const limits = await allLimits(); // somebody who works with other properties is not told
    const to = [...new Set([...people.map((p) => p.id), ...also])].filter((id) => may.has(id) && sees(limits.get(id), buildingId ?? null));
    if (!to.length) return;
    const { sendPush } = await import('./push.js');
    await sendPush(to, { title, body, url, tag: `portal-${module}-${buildingId}` });
  } catch (e) { console.error('[portal] push:', e.message); }
}

// ---------- documents ----------

/** What the office has shared with the tenant, from all their leases. */
export async function documents(account, today = todayHere()) {
  const leases = await leasesOf(account.tenant_id, today);
  const ids = leases.map((b) => b.id);
  const docs = ids.length ? await db.prepare(`SELECT d.id, d.booking_id, d.title, d.category, d.file_name, d.file_mime, d.created_at FROM lease_documents d
    WHERE d.tenant_visible AND d.file_path IS NOT NULL AND d.booking_id = ANY(?::int[]) ORDER BY d.created_at DESC, d.id DESC`).all(ids) : [];
  const ref = Object.fromEntries(leases.map((b) => [b.id, b.ref]));
  return { documents: docs.map((d) => ({ ...d, lease: ref[d.booking_id] })), signing: await signingFor(account, today) };
}

export async function documentFile(account, id) {
  const d = await db.prepare(`SELECT d.id, d.file_path, d.file_name, d.file_mime FROM lease_documents d JOIN lease_bookings b ON b.id = d.booking_id
    WHERE d.id = ? AND d.tenant_visible AND b.tenant_id = ? AND b.status = 'confirmed'`).get(Number(id) || 0, account.tenant_id);
  if (!d) throw bad('Not found', 404);
  return d;
}

/** Staff show a lease document in the tenant's portal, or take it away. */
export async function shareDocument(id, visible, by) {
  const d = await db.prepare('SELECT id, booking_id, title, file_path, tenant_visible FROM lease_documents WHERE id = ?').get(Number(id) || 0);
  if (!d) throw bad('Not found', 404);
  if (visible && !d.file_path) throw bad('Attach the file first: there is nothing for the tenant to open.', 409);
  await db.prepare('UPDATE lease_documents SET tenant_visible = ? WHERE id = ?').run(!!visible, d.id);
  await logEvent(d.booking_id, 'document_shared', `${d.title} ${visible ? 'shown in' : 'taken out of'} the tenant portal`, by);
  if (visible && !d.tenant_visible) tellTenant(await tenantOf(d.booking_id), { title: 'A new document from the office', body: d.title, url: '/portal/documents', tag: `doc-${d.id}` });
  return { id: d.id, tenant_visible: !!visible };
}

// ---------- requests to the office ----------

const REQUEST_FROM = `FROM portal_requests r JOIN lease_tenants t ON t.id = r.tenant_id
  LEFT JOIN lease_bookings b ON b.id = r.booking_id LEFT JOIN prop_units u ON u.id = b.unit_id LEFT JOIN prop_buildings bl ON bl.id = u.building_id`;
const REQUEST = `SELECT r.id, r.tenant_id, r.booking_id, r.kind, r.subject, ${day('r.move_out_date')} AS move_out_date, r.status, r.staff_unread, r.tenant_unread, r.created_at, r.updated_at,
    t.full_name AS tenant, t.phone AS tenant_phone, u.unit_no, bl.name AS building, bl.id AS building_id, ${day('b.start_date')} AS lease_start, ${day('b.notice_date')} AS notice_date ${REQUEST_FROM}`;
/** The requests of somebody limited: about a lease of theirs, or about none from a tenant of theirs. Null when there is no limit. */
function theirRequests() {
  const [here, tenant] = [onlyMine('u.building_id'), myTenants('t')];
  return here && { sql: `(${here.sql} OR (r.booking_id IS NULL AND ${tenant.sql}))`, args: [...here.args, ...tenant.args] };
}
const requestView = ({ lease_start, ...r }) => ({ ...r, kind_name: kindName(r.kind), status_name: REQUEST_STATUS[r.status],
  lease_ref: r.booking_id && lease_start ? bookingRef({ id: r.booking_id, start_date: lease_start }) : null });

async function getRequest(id) {
  const r = await db.prepare(`${REQUEST} WHERE r.id = ?`).get(Number(id) || 0);
  if (!r) throw bad('Not found', 404);
  const messages = await db.prepare(`SELECT m.id, m.from_tenant, m.body, m.created_at, u.name AS by FROM portal_request_messages m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.request_id = ? ORDER BY m.id`).all(r.id);
  const reads = !!(await db.prepare('SELECT 1 FROM portal_accounts WHERE tenant_id = ?').get(r.tenant_id)); // nobody reads an answer with the account gone
  return { ...requestView(r), reads, messages };
}

export async function myRequests(account) {
  const rows = await db.prepare(`${REQUEST} WHERE r.tenant_id = ? ORDER BY r.updated_at DESC, r.id DESC`).all(account.tenant_id);
  return rows.map(requestView).map(({ staff_unread, tenant_phone, ...r }) => r);
}

export async function myRequest(account, id) {
  const r = await getRequest(id);
  if (r.tenant_id !== account.tenant_id) throw bad('Not found', 404);
  if (r.tenant_unread) await db.prepare('UPDATE portal_requests SET tenant_unread = false WHERE id = ?').run(r.id);
  const { staff_unread, tenant_phone, reads, ...out } = r;
  return { ...out, tenant_unread: false, messages: r.messages.map(({ by, ...m }) => ({ ...m, by: m.from_tenant ? null : 'Leasing office' })) };
}

/** The tenant writes to the office: a question, asks to renew, or gives notice to vacate. */
export async function sendRequest(account, body = {}, today = todayHere()) {
  const kind = REQUEST_KINDS[body.kind] ? body.kind : null;
  if (!kind) throw bad('Choose what it is about.');
  const leases = await leasesOf(account.tenant_id, today);
  const b = leases.find((x) => x.id === Number(body.booking_id)) || leases[0] || null;
  const text = words(body.message, 4000);
  let subject = clean(body.subject, 150);
  let moveOut = null;
  if (kind === 'question' && !subject) throw bad('Give your message a subject.');
  if (kind !== 'question' && !b) throw bad('There is no lease to do this for. Please call the office.', 409);
  if (kind === 'renewal') subject = `Renewal request · Unit ${b.unit_no}`;
  if (kind === 'move_out') {
    moveOut = clean(body.move_out_date, 10);
    if (!isDate(moveOut)) throw bad('Choose the day you will move out.');
    if (moveOut < today) throw bad('The move-out day cannot be in the past.');
    if (!body.confirm) throw bad('Please tick that you are giving notice to vacate.');
    subject = `Notice to vacate · Unit ${b.unit_no}`;
  }
  if (!text && kind === 'question') throw bad('Write your message.');
  const id = await tx(async () => {
    const r = await db.prepare(`INSERT INTO portal_requests (tenant_id, booking_id, kind, subject, move_out_date, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
      .run(account.tenant_id, b?.id ?? null, kind, subject, moveOut, now());
    const first = text || (kind === 'renewal' ? 'I would like to renew my lease.' : `I am giving notice that I will move out on ${moveOut.slice(5, 7)}/${moveOut.slice(8)}/${moveOut.slice(0, 4)}.`);
    await db.prepare('INSERT INTO portal_request_messages (request_id, from_tenant, body) VALUES (?, true, ?)').run(r.id, first);
    if (b && kind !== 'question') await logEvent(b.id, `portal_${kind}`, `${REQUEST_KINDS[kind]} sent from the tenant portal${moveOut ? ` (moving out ${moveOut})` : ''}`, null);
    return r.id;
  });
  await tellOffice(b?.building_id, `${REQUEST_KINDS[kind]} · ${account.full_name}`, subject, '/?leasing=portal', 'portal');
  return myRequest(account, id);
}

export async function tenantReply(account, id, text) {
  const r = await myRequest(account, id);
  const msg = words(text, 4000);
  if (!msg) throw bad('Write your message.');
  await db.prepare('INSERT INTO portal_request_messages (request_id, from_tenant, body) VALUES (?, true, ?)').run(r.id, msg);
  await db.prepare("UPDATE portal_requests SET status = 'open', staff_unread = true, updated_at = ? WHERE id = ?").run(now(), r.id);
  await tellOffice(r.building_id, `Tenant reply · ${account.full_name}`, msg.slice(0, 140), '/?leasing=portal', 'portal');
  return myRequest(account, id);
}

// Staff's side of the requests.
export async function listRequests({ status } = {}) {
  const mine = theirRequests();
  const rows = await db.prepare(`${REQUEST} WHERE ${REQUEST_STATUS[status] ? 'r.status = ?' : status === 'active' ? "r.status <> 'closed'" : 'true'}${mine ? ` AND ${mine.sql}` : ''}
    ORDER BY r.staff_unread DESC, r.updated_at DESC, r.id DESC LIMIT 500`).all(...(REQUEST_STATUS[status] ? [status] : []), ...(mine?.args || []));
  return rows.map(requestView);
}

export async function staffRequest(id) {
  const r = await getRequest(id);
  if (r.staff_unread) await db.prepare('UPDATE portal_requests SET staff_unread = false WHERE id = ?').run(r.id);
  return { ...r, staff_unread: false };
}

export async function officeReply(id, text, by) {
  const r = await getRequest(id);
  const msg = words(text, 4000);
  if (!msg) throw bad('Write the reply.');
  if (!r.reads) throw bad('They have no portal account any more, so they would not see it. Call or text them.', 409);
  await db.prepare('INSERT INTO portal_request_messages (request_id, from_tenant, body, user_id) VALUES (?, false, ?, ?)').run(r.id, msg, by ?? null);
  await db.prepare("UPDATE portal_requests SET status = CASE WHEN status = 'closed' THEN 'closed' ELSE 'answered' END, tenant_unread = true, updated_at = ? WHERE id = ?").run(now(), r.id);
  tellTenant(r.tenant_id, { title: 'The office answered you', body: msg, url: '/portal/messages', tag: `request-${r.id}` });
  return staffRequest(r.id);
}

export async function setRequestStatus(id, status) {
  if (!['open', 'closed'].includes(status)) throw bad('Open or closed.');
  const r = await getRequest(id);
  await db.prepare('UPDATE portal_requests SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), r.id);
  return staffRequest(r.id);
}

/** A notice to vacate, written on its lease: the day it was given and the day they leave. */
export async function recordNotice(id, by) {
  const r = await getRequest(id);
  if (r.kind !== 'move_out' || !r.booking_id) throw bad('This is not a notice to vacate.', 409);
  const given = new Date(Number(r.created_at) * 1000);
  const on = todayHere(given);
  await db.prepare('UPDATE lease_bookings SET notice_date = ?, expected_move_out = ? WHERE id = ?').run(on, r.move_out_date, r.booking_id);
  await logEvent(r.booking_id, 'notice', `Notice to vacate recorded from the tenant portal: given ${on}, moving out ${r.move_out_date}`, by);
  return staffRequest(r.id);
}

/** How many requests wait for the office: the sidebar's badge. */
export async function waiting() {
  const mine = theirRequests();
  const r = await db.prepare(`SELECT count(*)::int AS n ${REQUEST_FROM} WHERE r.staff_unread AND r.status <> 'closed'${mine ? ` AND ${mine.sql}` : ''}`).get(...(mine?.args || []));
  const signups = (await listSignups()).length;
  return { waiting: r.n, signups, all: r.n + signups };
}

async function unreadOf(account) {
  const r = await db.prepare('SELECT count(*)::int AS n FROM portal_requests WHERE tenant_id = ? AND tenant_unread').get(account.tenant_id);
  return r.n;
}

// ---------- the tenant's own details ----------

async function insuranceOf(tenantId) {
  const i = await db.prepare(`SELECT provider, policy_no, liability, ${day('expires_on')} AS expires_on, file_name, (file_path IS NOT NULL) AS has_file, updated_at
    FROM portal_insurance WHERE tenant_id = ?`).get(tenantId);
  return i ? { ...i, liability: i.liability == null ? null : Number(i.liability) } : null;
}

/** How texts stand for a number: texts_ok, they agreed and have not stopped them; texts_stopped, they replied STOP or the office put them on the list. */
async function textsFor(phone) {
  const { e164 } = await import('./sms.js');
  const number = e164(phone);
  const out = number && await db.prepare('SELECT source FROM sms_optouts WHERE phone = ?').get(number);
  return { texts_ok: !!number && !out && await hasAgreed(phone), texts_stopped: !!out && out.source !== 'portal' };
}

export async function profile(account, today = todayHere()) {
  const leases = await leasesOf(account.tenant_id, today);
  const { password_hash: word } = await db.prepare('SELECT password_hash FROM portal_accounts WHERE id = ?').get(account.id);
  return {
    name: account.full_name, login: account.email, has_password: !!word, phone: account.phone, email: account.contact_email, ...(await textsFor(account.phone)),
    leases: leases.map(leaseCard), insurance: await insuranceOf(account.tenant_id),
  };
}

/** The tenant's phone, contact email and whether texts from the office are welcome. Their name is the office's to change. */
export async function saveProfile(account, body = {}) {
  const phone = clean(body.phone, 40);
  const email = clean(body.email, 200).toLowerCase();
  if (email && !emailOk(email)) throw bad('That email is not a full email address.');
  if (phone && phone.replace(/\D/g, '').length < 10) throw bad('Type your whole phone number, with the area code.');
  const { texts_ok: was } = await textsFor(account.phone);
  const textsOk = body.texts_ok === undefined ? was : body.texts_ok === true;
  await db.prepare('UPDATE lease_tenants SET phone = ?, email = ?, texts_ok = ? WHERE id = ?').run(phone || null, email || null, textsOk, account.tenant_id);
  // Texts turned off: the number is put on the office's opt-out list, as a STOP reply would; back on takes it off,
  // if it was put there from here. A box that was never ticked is only no yes yet.
  const { e164 } = await import('./sms.js');
  const number = e164(phone);
  if (number) {
    if (!textsOk && (was || await hasAgreed(phone))) await db.prepare("INSERT INTO sms_optouts (phone, source, note) VALUES (?, 'portal', 'Turned off in the tenant portal') ON CONFLICT (phone) DO NOTHING").run(number);
    else if (textsOk) await db.prepare("DELETE FROM sms_optouts WHERE phone = ? AND source = 'portal'").run(number);
  }
  return profile({ ...account, phone: phone || null, contact_email: email || null });
}

export async function saveInsurance(account, body = {}, file = null) {
  const provider = clean(body.provider, 120);
  const policy = clean(body.policy_no, 80);
  const until = clean(body.expires_on, 10);
  if (!provider) throw bad('Type the insurance company.');
  if (until && !isDate(until)) throw bad('The end date is not a date.');
  const liability = String(body.liability ?? '').trim() === '' ? null : Number(String(body.liability).replace(/[$,\s]/g, ''));
  if (liability != null && !(liability >= 0)) throw bad('The liability amount is not a number.');
  const old = await db.prepare('SELECT file_path FROM portal_insurance WHERE tenant_id = ?').get(account.tenant_id);
  const f = file ? saveFile(file, PORTAL_DIR) : null;
  await db.prepare(`INSERT INTO portal_insurance (tenant_id, provider, policy_no, liability, expires_on, file_path, file_name, file_mime, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id) DO UPDATE SET provider = excluded.provider, policy_no = excluded.policy_no, liability = excluded.liability, expires_on = excluded.expires_on,
      file_path = coalesce(excluded.file_path, portal_insurance.file_path), file_name = coalesce(excluded.file_name, portal_insurance.file_name),
      file_mime = coalesce(excluded.file_mime, portal_insurance.file_mime), updated_at = excluded.updated_at`)
    .run(account.tenant_id, provider, policy || null, liability, until || null, f?.file_path ?? null, f?.file_name ?? null, f?.file_mime ?? null, now());
  if (f && old?.file_path) rmSync(old.file_path, { force: true });
  return insuranceOf(account.tenant_id);
}

export async function insuranceFile(tenantId) {
  const i = await db.prepare('SELECT file_path, file_name, file_mime FROM portal_insurance WHERE tenant_id = ?').get(Number(tenantId) || 0);
  if (!i?.file_path) throw bad('Not found', 404);
  return i;
}

// ---------- routes ----------

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_MB = 25; // the live server takes 30 MB in one request
const PICTURES = /^(image\/|video\/|application\/pdf$)/;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 6 },
  fileFilter: (req, file, ok) => ok(PICTURES.test(file.mimetype) ? null : bad('Only photos, videos and PDF files can be attached.'), PICTURES.test(file.mimetype)),
});
const tooBig = (files) => {
  if ((files || []).reduce((t, f) => t + f.size, 0) > MAX_MB * 1024 * 1024) throw bad(`The files add up to more than ${MAX_MB} MB. Send fewer, or shorter videos.`, 413);
  return files || [];
};
const base = (req) => req.get('origin') || `${req.protocol}://${req.get('host')}`;

// The tenant, under /api/portal: mounted before the staff sign-in, with its own.
export const portalRoutes = Router();
portalRoutes.use((req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
portalRoutes.post('/auth/login', wrap(async (req, res) => {
  const id = await login(req.body?.email, req.body?.password, `${req.ip}|${clean(req.body?.email, 200).toLowerCase()}`);
  await startSession(req, res, id);
  res.json({ ok: true });
}));
// With a phone number: a code by text, and it typed in (server/portalPhone.js).
portalRoutes.post('/auth/code', wrap(async (req, res) => res.json(askCode(req.body?.phone, req.ip))));
portalRoutes.post('/auth/code/enter', wrap(async (req, res) => {
  const r = await enterCode(req.body, req.ip);
  if (r.choose) return res.json(r);
  await startSession(req, res, r.id);
  res.json({ ok: true });
}));
// With an email and a password they choose now (server/portalSignup.js).
portalRoutes.post('/auth/signup', wrap(async (req, res) => res.json((await signUp(req.body, req.ip)).answer)));
portalRoutes.post('/auth/signup/again', wrap(async (req, res) => res.json((await codeAgain(req.body, req.ip)).answer)));
portalRoutes.post('/auth/signup/enter', wrap(async (req, res) => {
  await startSession(req, res, await enterSignup(req.body, req.ip));
  res.json({ ok: true });
}));
portalRoutes.post('/auth/forgot', wrap(async (req, res) => res.json(forgot(req.body, req.ip).answer)));
portalRoutes.post('/auth/forgot/enter', wrap(async (req, res) => {
  await startSession(req, res, await setForgotten(req.body, req.ip));
  res.json({ ok: true });
}));
portalRoutes.post('/auth/signup/state', wrap(async (req, res) => {
  const r = await signupState(req.body, req.ip);
  if (!r.id) return res.json(r);
  await startSession(req, res, r.id);
  res.json({ state: 'in' });
}));
portalRoutes.post('/auth/logout', wrap(async (req, res) => {
  const token = readCookie(req);
  if (token) await db.prepare('DELETE FROM portal_sessions WHERE token_hash = ?').run(sha(token));
  res.clearCookie(COOKIE, { path: '/api/portal' });
  res.json({ ok: true });
}));
const inviteTries = new Map();
portalRoutes.use('/auth/invite', (req, res, next) => {
  const t = Date.now();
  const mineTries = (inviteTries.get(req.ip) || []).filter((x) => t - x < 15 * 60000);
  inviteTries.set(req.ip, [...mineTries, t]);
  if (mineTries.length >= 40) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  next();
});
portalRoutes.get('/auth/invite/:token', wrap(async (req, res) => res.json(await invitePage(req.params.token))));
portalRoutes.post('/auth/invite/:token', wrap(async (req, res) => {
  const id = await acceptInvite(req.params.token, req.body?.password);
  await startSession(req, res, id);
  res.json({ ok: true });
}));
// What a phone reads to put the portal on its home screen (tenantApp.js): it asks with no sign-in.
portalRoutes.get('/app.webmanifest', wrap(async (req, res) => res.type('application/manifest+json').send(JSON.stringify(await manifestFor(clean(req.query.place, 100))))));
portalRoutes.get('/auth/me', wrap(async (req, res) => {
  const a = await currentAccount(req);
  if (a) await keepSession(req, res);
  res.json({ account: a && { name: a.full_name, email: a.email, phone: a.phone, look: lookOf(a.look), lang: a.lang || null, place: await placeFor(a.tenant_id), voice: !!process.env.OPENAI_API_KEY } });
}));

portalRoutes.use(requireTenant); // everything below is the signed-in tenant's own
// Their app: opened from the home screen, with a pass for the files an iPhone opens outside it; and this phone's notifications.
portalRoutes.post('/app', wrap(async (req, res) => {
  await keepSession(req, res);
  await db.prepare('UPDATE portal_accounts SET app_at = ? WHERE id = ?').run(now(), req.account.id);
  res.json({ pass: makePass(sha(readCookie(req))) });
}));
portalRoutes.get('/push/key', (req, res) => res.json({ enabled: pushReady(), key: pushReady() ? VAPID_PUBLIC_KEY : null }));
portalRoutes.post('/push/mine', wrap(async (req, res) => res.json({ on: await hasDevice(req.account.id, req.body?.endpoint) })));
portalRoutes.post('/push/on', wrap(async (req, res) => { await saveDevice(req.account.id, req.body?.subscription, req.body?.device); res.json({ on: true }); }));
portalRoutes.post('/push/off', wrap(async (req, res) => { await dropDevice(req.account.id, req.body?.endpoint); res.json({ on: false }); }));
portalRoutes.post('/push/test', wrap(async (req, res) => res.json({ sent: await tellTenant(req.account.tenant_id, { title: 'Notifications are on', body: 'You will hear here when the office does something for you.', tag: 'test' }) })));
portalRoutes.post('/auth/password', wrap(async (req, res) => res.json(await changePassword(req.account, req.body?.current, req.body?.password))));
portalRoutes.post('/auth/email', wrap(async (req, res) => res.json(await addPassword(req.account, req.body))));
portalRoutes.post('/auth/delete', wrap(async (req, res) => {
  const done = await deleteAccount(req.account, req.body);
  res.clearCookie(COOKIE, { path: '/api/portal' });
  res.json(done);
}));
portalRoutes.post('/dictate', ...dictationRoute({ who: (req) => `tenant:${req.account.id}`, most: 80 })); // the microphone on a box
portalRoutes.put('/look', wrap(async (req, res) => {
  const look = lookFor(req.body?.look);
  await db.prepare('UPDATE portal_accounts SET look = ? WHERE id = ?').run(look, req.account.id);
  res.json({ look: lookOf(look) });
}));
portalRoutes.put('/lang', wrap(async (req, res) => {
  const lang = langFor(req.body?.lang);
  await db.prepare('UPDATE portal_accounts SET lang = ? WHERE id = ?').run(lang, req.account.id);
  res.json({ lang });
}));
portalRoutes.get('/home', wrap(async (req, res) => res.json(await home(req.account))));
portalRoutes.get('/payments', wrap(async (req, res) => res.json(await payments(req.account))));
portalRoutes.get('/receipts/:id', wrap(async (req, res) => {
  const { bytes, name } = await tenantReceipt(req.account, req.params.id);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
  res.type('application/pdf').send(bytes);
}));
// Their own move-in inspection (server/tenantInspection.js).
portalRoutes.get('/inspection', wrap(async (req, res) => res.json({ inspection: await tenantInspection(req.account) })));
portalRoutes.put('/inspection', wrap(async (req, res) => res.json({ inspection: await saveTenantInspection(req.account, req.body) })));
portalRoutes.post('/inspection/photos', upload.array('photos', 6), wrap(async (req, res) => res.json({ photos: await addTenantPhotos(req.account, req.body?.area, tooBig(req.files)) })));
portalRoutes.delete('/inspection/photos/:id', wrap(async (req, res) => res.json({ photos: await dropTenantPhoto(req.account, req.params.id) })));
portalRoutes.get('/inspection/photos/:id', wrap(async (req, res) => {
  const p = await tenantPhoto(req.account, req.params.id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(p.file_mime).sendFile(p.file_path);
}));
portalRoutes.post('/inspection/send', wrap(async (req, res) => res.json({ inspection: await sendTenantInspection(req.account, req.body) })));
portalRoutes.get('/repairs', wrap(async (req, res) => res.json({ repairs: await listRepairs(req.account), kinds: REPAIR_KINDS })));
portalRoutes.post('/repairs', upload.array('files', 6), wrap(async (req, res) => res.json(await reportRepair(req.account, req.body, tooBig(req.files)))));
portalRoutes.get('/repairs/files/:id', wrap(async (req, res) => sendDoc(req, res, await repairFile(req.account, req.params.id))));
portalRoutes.get('/repairs/:id', wrap(async (req, res) => res.json(await repair(req.account, req.params.id))));
portalRoutes.post('/repairs/:id/messages', upload.array('files', 6), wrap(async (req, res) => res.json(await repairMessage(req.account, req.params.id, req.body?.message, tooBig(req.files)))));
portalRoutes.post('/repairs/:id/reopen', wrap(async (req, res) => res.json(await reopenRepair(req.account, req.params.id, req.body?.why))));
portalRoutes.get('/documents', wrap(async (req, res) => res.json(await documents(req.account))));
portalRoutes.get('/documents/:id', wrap(async (req, res) => sendDoc(req, res, await documentFile(req.account, req.params.id))));
portalRoutes.get('/requests', wrap(async (req, res) => res.json(await myRequests(req.account))));
portalRoutes.post('/requests', wrap(async (req, res) => res.json(await sendRequest(req.account, req.body))));
portalRoutes.get('/requests/:id', wrap(async (req, res) => res.json(await myRequest(req.account, req.params.id))));
portalRoutes.post('/requests/:id/messages', wrap(async (req, res) => res.json(await tenantReply(req.account, req.params.id, req.body?.message))));
portalRoutes.get('/profile', wrap(async (req, res) => res.json(await profile(req.account))));
portalRoutes.put('/profile', wrap(async (req, res) => res.json(await saveProfile(req.account, req.body))));
portalRoutes.post('/insurance', upload.single('file'), wrap(async (req, res) => res.json(await saveInsurance(req.account, req.body, req.file))));
portalRoutes.get('/insurance/file', wrap(async (req, res) => sendDoc(req, res, await insuranceFile(req.account.tenant_id))));
portalRoutes.use((req, res) => res.status(404).json({ error: 'Not found' }));

// Staff, under /api/leasing (signed in; the Tenant portal module, server/modules.js).
export const portalStaffRoutes = Router();
portalStaffRoutes.get('/portal/summary', wrap(async (req, res) => res.json(await waiting())));
portalStaffRoutes.get('/portal/accounts', wrap(async (req, res) => res.json(await portalTenants(req.query))));
portalStaffRoutes.get('/portal/signups', wrap(async (req, res) => res.json(await listSignups())));
portalStaffRoutes.post('/portal/signups/:id/yes', wrap(async (req, res) => res.json(await sayYes(req.params.id, req.body?.tenant_id, req.user.id))));
portalStaffRoutes.post('/portal/signups/:id/no', wrap(async (req, res) => res.json(await sayNo(req.params.id, req.user.id))));
portalStaffRoutes.get('/portal/accounts/:id', wrap(async (req, res) => res.json(await portalTenant(req.params.id))));
portalStaffRoutes.post('/portal/accounts/:id/invite', wrap(async (req, res) => res.json(await inviteTenant(req.params.id, req.body, req.user.id))));
portalStaffRoutes.post('/portal/accounts/:id/invite/text', wrap(async (req, res) => res.json(await textInvite(req.params.id, req.body, req.user.id, base(req)))));
portalStaffRoutes.post('/portal/accounts/:id/access', wrap(async (req, res) => res.json(await setAccess(req.params.id, req.body?.on === true))));
portalStaffRoutes.delete('/portal/accounts/:id', wrap(async (req, res) => res.json(await removeAccount(req.params.id, req.user.id))));
portalStaffRoutes.get('/portal/accounts/:id/insurance', wrap(async (req, res) => sendDoc(req, res, await insuranceFile(req.params.id))));
portalStaffRoutes.get('/portal/requests', wrap(async (req, res) => res.json(await listRequests(req.query))));
portalStaffRoutes.get('/portal/requests/:id', wrap(async (req, res) => res.json(await staffRequest(req.params.id))));
portalStaffRoutes.post('/portal/requests/:id/reply', wrap(async (req, res) => res.json(await officeReply(req.params.id, req.body?.message, req.user.id))));
portalStaffRoutes.post('/portal/requests/:id/status', wrap(async (req, res) => res.json(await setRequestStatus(req.params.id, req.body?.status))));
portalStaffRoutes.post('/portal/requests/:id/notice', wrap(async (req, res) => res.json(await recordNotice(req.params.id, req.user.id))));
portalStaffRoutes.get('/portal/places', wrap(async (req, res) => res.json(await noticePlaces())));
portalStaffRoutes.get('/portal/announcements', wrap(async (req, res) => res.json(await listAnnouncements())));
portalStaffRoutes.post('/portal/announcements', wrap(async (req, res) => res.json(await addAnnouncement(req.body, req.user.id))));
portalStaffRoutes.delete('/portal/announcements/:id', wrap(async (req, res) => res.json(await removeAnnouncement(req.params.id))));
// A lease document shown to the tenant or not (Leasing → a lease → Documents), and a message on a repair (Work orders).
portalStaffRoutes.post('/docs/:id/share', wrap(async (req, res) => res.json(await shareDocument(req.params.id, req.body?.visible === true, req.user.id))));
portalStaffRoutes.post('/work-orders/:id/tenant-message', wrap(async (req, res) => res.json(await officeMessage(req.params.id, req.body?.message, req.user.id))));
