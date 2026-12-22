import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { deliver, partsOf, pushReady } from './push.js';
import { places } from './places.js';
import { shortName } from './appName.js';
import { usDate } from './usFormat.js';
import { region } from './leasingRegion.js';

// The tenants' app: their portal (/portal), put on the home screen of an iPhone or an Android phone from the
// page itself, with no store. It goes there under its property's name and with its own icon, opens full
// screen, and buzzes when the office does something for them.
//
//   portal_devices: a phone or computer where a tenant turned notifications on (like push_subscriptions for staff).
//   portal_accounts.app_at: when they last opened it from their home screen, for the office to see.
//
// A notice only ever follows something a person in the office did: an answer, a visit booked, a payment
// recorded. Nothing here is a text or an email, and each phone gets them only after its owner says so there.

const NOW = 'extract(epoch from now())::bigint';
const icon = (name, size, purpose) => ({ src: `/icons/${name}.png`, sizes: `${size}x${size}`, type: 'image/png', ...(purpose ? { purpose } : {}) });

/** What the phone reads to put it on the home screen. With no property known yet, it has no property's name. */
export async function manifestFor(slug) {
  const p = slug ? (await places()).find((x) => x.slug === slug) : null;
  return {
    id: '/portal', start_url: '/portal', scope: '/portal', display: 'standalone', orientation: 'portrait', lang: 'en-US',
    name: p?.name || 'Tenant portal', short_name: p ? shortName(p.name) : 'My home',
    description: 'Your balance, payments, repairs, documents and messages with the office.',
    theme_color: '#e9e7f3', background_color: '#e9e7f3',
    icons: [icon('home-192', 192), icon('home-512', 512), icon('home-maskable-512', 512, 'maskable')],
  };
}

// ---------- their phones ----------

export async function saveDevice(accountId, sub, device) {
  const { endpoint, p256dh, auth } = partsOf(sub);
  await db.prepare(`INSERT INTO portal_devices (account_id, endpoint, p256dh, auth, device) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET account_id = EXCLUDED.account_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device, created_at = ${NOW}`)
    .run(accountId, endpoint, p256dh, auth, String(device || '').slice(0, 200) || null);
}
export const dropDevice = (accountId, endpoint) => db.prepare('DELETE FROM portal_devices WHERE account_id = ? AND endpoint = ?').run(accountId, String(endpoint || ''));
export const hasDevice = async (accountId, endpoint) => !!(await db.prepare('SELECT 1 FROM portal_devices WHERE account_id = ? AND endpoint = ?').get(accountId, String(endpoint || '')));
/** Signed out everywhere (a new password, access turned off): their phones stop hearing too. */
export const dropDevices = (accountId) => db.prepare('DELETE FROM portal_devices WHERE account_id = ?').run(accountId);

/** One notice to every phone these tenants turned notifications on for. Never throws: it follows what was already done. */
export async function tellTenant(tenantIds, { title, body, url = '/portal', tag }) {
  try {
    const ids = [tenantIds].flat().map(Number).filter(Boolean);
    if (!ids.length || !pushReady()) return 0;
    const rows = await db.prepare(`SELECT d.* FROM portal_devices d JOIN portal_accounts a ON a.id = d.account_id WHERE a.status = 'active' AND a.tenant_id = ANY(?::int[])`).all(ids);
    return await deliver(rows, { title, body, url, tag, icon: '/icons/home-192.png', badge: '/icons/home-badge-96.png' }, 'portal_devices');
  } catch (e) { console.error('[tenant app] push:', e.message); return 0; }
}

/** The accounts with a phone to tell: a notice to a building goes through them one by one, asking who sees it. */
export const withPhones = () => db.prepare(`SELECT a.id, a.tenant_id FROM portal_accounts a WHERE a.status = 'active' AND EXISTS (SELECT 1 FROM portal_devices d WHERE d.account_id = a.id)`).all();

const dollars = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: region().currency }).format(n); // as their portal writes it
export const tenantOf = async (bookingId) => (await db.prepare('SELECT tenant_id FROM lease_bookings WHERE id = ?').get(Number(bookingId) || 0))?.tenant_id;

/** A repair, as it was and as it is now. One the tenant just sent in needs no notice. */
export async function tellWorkOrder(before, after) {
  if (!after?.tenant_id) return 0;
  const what = (after.category || 'repair').toLowerCase();
  const say = (title, body) => tellTenant(after.tenant_id, { title, body, url: '/portal/repairs', tag: `repair-${after.id}` });
  if (after.status === 'cancelled') return before && before.status !== 'cancelled' ? say('Repair cancelled', `Your ${what} request ${after.ref} was cancelled.`) : 0;
  if (after.status === 'done') return before && before.status !== 'done' ? say('Repair done', `Your ${what} request ${after.ref} is marked done. Tell us if it is not fixed.`) : 0;
  // The maintenance person's steps (server/workOrders.js): taken, and on the way.
  const who = String(after.assigned_to || '').trim().split(/\s+/)[0] || 'Maintenance';
  if (after.coming_at && after.coming_at !== before?.coming_at) return say('Maintenance is on the way', `${who} is on the way to your apartment for your ${what} request ${after.ref}: about ${after.coming_minutes} minutes.`);
  if (after.accepted_at && !before?.accepted_at) return say('Your repair request was accepted', `${who} from maintenance has your ${what} request ${after.ref}.`);
  if (after.scheduled_on && after.scheduled_on !== before?.scheduled_on) {
    return say(before?.scheduled_on ? 'Repair visit moved' : 'Repair visit scheduled', `For your ${what} request ${after.ref}: ${usDate(after.scheduled_on)}.`);
  }
  return 0;
}

export async function tellSigning(bookingId) {
  return tellTenant(await tenantOf(bookingId), { title: 'Your lease is ready to sign', body: 'Open it to read and sign.', tag: `sign-${bookingId}` });
}

/** Money the office recorded. What was brought over from Rent Manager is old and tells nobody. */
export async function tellPayment(payments) {
  const list = (Array.isArray(payments) ? payments : [payments]).filter((p) => p?.id);
  if (!list.length) return 0;
  const first = await db.prepare(`SELECT p.method, to_char(p.received_on, 'YYYY-MM-DD') AS received_on, i.booking_id FROM lease_payments p
    JOIN lease_installments i ON i.id = p.installment_id WHERE p.id = ?`).get(list[0].id);
  if (!first || first.method === 'rent_manager') return 0;
  const amount = list.reduce((t, p) => t + Number(p.amount), 0);
  return tellTenant(await tenantOf(first.booking_id), { title: 'Payment received', body: `${dollars(amount)} on ${usDate(first.received_on)}. Your receipt is in Payments.`, url: '/portal/payments', tag: `paid-${list[0].id}` });
}

// ---------- opening a file ----------

// An iPhone opens a document outside the app, in a browser that does not have the app's sign-in. So the app
// asks for a pass, good for a while and only for looking at files, and puts it on the file's address.
const PASS_FOR = 40 * 60000;
const FILES = /^\/(documents\/\d+|receipts\/\d+|repairs\/files\/\d+|inspection\/photos\/\d+|insurance\/file)\/?$/;
const passes = new Map(); // pass -> { session, until }
export function makePass(session, t = Date.now()) {
  for (const [k, p] of passes) if (p.until < t) passes.delete(k);
  const pass = randomBytes(24).toString('base64url');
  passes.set(pass, { session, until: t + PASS_FOR });
  return pass;
}
/** The session behind a pass, for looking at a file and nothing else. */
export function passSession(req, t = Date.now()) {
  if (req.method !== 'GET' || !FILES.test(req.path) || typeof req.query?.pass !== 'string') return null;
  const p = passes.get(req.query.pass);
  return p && p.until > t ? p.session : null;
}
