import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { db, tx } from './db.js';
import { bad, logEvent, todayHere } from './leasing.js';
import { textCode } from './sms.js';

// Signing in to the tenants' app with a phone number (the first screen of /portal). A tenant types the number on
// their lease, gets six digits by text and is in: their account is made then, by themselves, with no invite and no password.
//
//   - Only a number the office has for somebody with a lease that has not ended, or with an account already, gets a code.
//     The page says the same thing either way, at once, so nobody can find out from it who lives here.
//   - A code works for ten minutes and five tries. Only its hash is kept, and the office's copy of the text leaves it out.
//   - A number two tenants share: whoever has the phone says which of them they are, after the code.
//   - Access the office turned off stays off.
//   - It goes from the property's own number, so only where that property's texts are on (server/placeTexts.js).

const MINUTES = 10;
const TRIES = 5;
const AGAIN = 30; // seconds before the same phone gets another
const now = () => Math.floor(Date.now() / 1000);
const sha = (s) => createHash('sha256').update(s).digest('hex');
export const wrongCode = () => bad('That code is not right, or it ran out. Look at the newest text, or ask for a new code.');

/** The ten digits of a US number, however it was typed. */
export function digitsOf(phone) {
  const d = String(phone ?? '').replace(/\D/g, '').slice(0, 20);
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  if (ten.length !== 10) throw bad('Type your whole phone number, with the area code.');
  return ten;
}

/** How often something may be tried: { key: times }, forgotten after a while. */
export function limiter(max, minutes) {
  const seen = new Map();
  return (key) => {
    const t = Date.now();
    if (seen.size > 5000) seen.clear();
    const mine = (seen.get(key) || []).filter((x) => t - x < minutes * 60000);
    if (mine.length >= max) return false;
    seen.set(key, [...mine, t]);
    return true;
  };
}
// An apartment building's wifi is one address for many tenants, so that one is wide.
const asksFromHere = limiter(40, 60);
const asksForPhone = limiter(5, 60);
const triesFromHere = limiter(60, 15);
export const slow = () => bad('Too many tries. Please wait a while and try again, or call the office.', 429);

/** The tenants a number lets in: [{ id, name, unit, building, booking_id }]. */
async function tenantsWith(digits, today = todayHere()) {
  return db.prepare(`SELECT t.id, t.full_name AS name, l.booking_id, l.unit_no AS unit, l.building
    FROM lease_tenants t LEFT JOIN portal_accounts a ON a.tenant_id = t.id
    LEFT JOIN LATERAL (SELECT b.id AS booking_id, u.unit_no, bl.name AS building FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id
      WHERE b.tenant_id = t.id AND b.status = 'confirmed' ORDER BY (b.end_date >= ?::date) DESC, b.start_date DESC LIMIT 1) l ON true
    WHERE right(regexp_replace(coalesce(t.phone, ''), '\\D', '', 'g'), 10) = ? AND coalesce(a.status, '') <> 'disabled'
      AND (a.status = 'active' OR EXISTS (SELECT 1 FROM lease_bookings b WHERE b.tenant_id = t.id AND b.status = 'confirmed' AND b.end_date >= ?::date))
    ORDER BY lower(t.full_name), t.id`).all(today, digits, today);
}

/** Make a code for a number and text it, when it is a tenant's. Resolves to whether a text went. */
export async function makeCode(digits, today = todayHere()) {
  const [first] = await tenantsWith(digits, today);
  if (!first) return false;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const t = now();
  // Two presses in a row: the one already on its way is enough.
  const { changes } = await db.prepare(`INSERT INTO portal_codes (phone, code_hash, expires_at, tries, sent_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, tries = 0, sent_at = EXCLUDED.sent_at WHERE portal_codes.sent_at <= ?`)
    .run(digits, sha(`${digits}:${code}`), t + MINUTES * 60, t, t - AGAIN);
  if (!changes) return false;
  return textCode({ phone: digits, name: first.name, tenant_id: first.id, booking_id: first.booking_id }, code, MINUTES);
}

/** "Text me a code". The answer is the same for every number, and does not wait for the text. */
export function askCode(phone, ip) {
  const digits = digitsOf(phone);
  if (!asksFromHere(ip) || !asksForPhone(digits)) throw slow();
  makeCode(digits).catch((e) => console.error('[tenant code]', e.message));
  return { ok: true, again: AGAIN, minutes: MINUTES };
}

/**
 * The code typed in. Gives { id } of the account to sign in to, made now if they had none; or { choose: [...] } when
 * the number is more than one tenant's, and the page asks again with the one they picked.
 */
export async function enterCode({ phone, code, tenant_id: picked } = {}, ip = '', today = todayHere()) {
  const digits = digitsOf(phone);
  if (!triesFromHere(ip)) throw slow();
  const typed = String(code ?? '').replace(/\D/g, '');
  // Every look at a code counts, so nobody can go through them all.
  const kept = await db.prepare('UPDATE portal_codes SET tries = tries + 1 WHERE phone = ? AND expires_at > ? AND tries < ? RETURNING code_hash').get(digits, now(), TRIES);
  const right = kept && typed.length === 6 && timingSafeEqual(Buffer.from(kept.code_hash), Buffer.from(sha(`${digits}:${typed}`)));
  if (!right) throw wrongCode();
  const people = await tenantsWith(digits, today);
  const who = people.length === 1 ? people[0] : people.find((p) => p.id === Number(picked));
  if (!who && people.length) return { choose: people.map(({ id, name, unit, building }) => ({ id, name, unit, building })) };
  if (!who) throw wrongCode();
  return tx(async () => {
    const had = await db.prepare('SELECT status FROM portal_accounts WHERE tenant_id = ?').get(who.id);
    const a = await db.prepare(`INSERT INTO portal_accounts (tenant_id, status) VALUES (?, 'active')
      ON CONFLICT (tenant_id) DO UPDATE SET status = 'active' WHERE portal_accounts.status <> 'disabled' RETURNING id`).get(who.id);
    if (!a) throw wrongCode();
    await db.prepare('DELETE FROM portal_codes WHERE phone = ? OR expires_at < ?').run(digits, now());
    if (had?.status !== 'active' && who.booking_id) await logEvent(who.booking_id, 'portal_joined', 'Signed in to the tenant app with their phone number', null);
    return { id: a.id };
  });
}
