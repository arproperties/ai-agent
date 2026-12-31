import { db } from './db.js';
import { getSmsSettings, queueSms, fill, firstName, companyName, receiptLink } from './sms.js';
import { dayNo, iso, todayHere } from './leasing.js';
import { region, cash } from './leasingRegion.js';
import { usDate } from './usFormat.js';
import { EVENTS } from './smsEvents.js';
import { agreedToTexts } from './applicationForm.js';

// The automatic texts (staff's list of 2026-12-15; what each says is in server/smsEvents.js).
//
// Two kinds. Some follow something a person did: a lease sent to sign, an application decided, a
// payment recorded, a work order raised or moved. The route that did it calls the matching
// function below after it has worked; a text that cannot go (no number, opted out, switched
// off) never stops what the person did. The rest are about dates: rent coming up, a lease
// ending, a move-in, a viewing. runSmsAuto() looks for those every few minutes.
//
// Each text is written once: its event_key names the thing and the day (rent:812:2027-02-01:5
// is the 5-days-before text for that rent), and sms_messages keeps the key unique, so a restart
// or a second look never sends it twice. All of them start switched off (the settings page).

const ON = async (key) => {
  const s = await getSmsSettings();
  const e = s.events[key];
  return e?.on ? e : null;
};
const LINK = (path) => `${(process.env.APP_URL || '').replace(/\/$/, '')}${path}`;
// A moment, where the business is: "Tue, Dec 16 at 2:30 PM".
export const whenText = (ms) => {
  const d = new Date(Number(ms));
  const tz = region().timezone;
  const day = d.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return `${day} at ${time}`;
};

/** Never throws: an automatic text must not undo what a person just did. */
const quietly = (what, fn) => fn().catch((e) => { if (e.status !== 409 && e.status !== 400) console.error(`[sms-auto] ${what}:`, e.message); return null; });

/** The same news to the tenant's own app, where they turned notifications on (server/tenantApp.js). Not waited for, and it returns nothing. */
const app = (tell) => { import('./tenantApp.js').then(tell).catch((e) => console.error('[tenant app]', e.message)); };

/** Queue one automatic text from its event's words. */
async function autoText(key, e, to, words, eventKey, { send_at } = {}) {
  const company = await companyName(to);
  const body = fill(e.body, { company, name: to.name, first: firstName(to.name), ...words });
  return queueSms(to, body, { kind: 'auto', event: key, event_key: eventKey, send_at });
}

const LEASE = `SELECT b.id AS booking_id, b.tenant_id, t.full_name AS name, t.phone, u.unit_no, bl.name AS building,
    to_char(b.start_date, 'YYYY-MM-DD') AS start_date, to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
    to_char(b.move_in_date, 'YYYY-MM-DD') AS move_in_date, to_char(b.expected_move_out, 'YYYY-MM-DD') AS expected_move_out
  FROM lease_bookings b JOIN lease_tenants t ON t.id = b.tenant_id JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id`;
const leaseOf = (id) => db.prepare(`${LEASE} WHERE b.id = ?`).get(Number(id) || 0);

// ---------- after something a person did ----------

/** A lease sent to sign: the link, by text. `manual`: a person pressed Send by text (sent whether or not the automatic one is on).
 *  `signer`: another resident who signs it (lease_signers), by their own link; else the tenant. */
export async function textSigningLink(bookingId, { manual = false, by = null, signer = null } = {}) {
  const e = manual ? (await getSmsSettings()).events.signing_link : await ON('signing_link');
  if (!e) return null;
  const s = await db.prepare("SELECT id, token FROM lease_signings WHERE booking_id = ? AND status = 'sent' ORDER BY id DESC LIMIT 1").get(Number(bookingId) || 0);
  if (!s) throw Object.assign(new Error('Send the lease for signing first.'), { status: 409 });
  const l = await leaseOf(bookingId);
  const other = signer ? await db.prepare('SELECT name, phone, token FROM lease_signers WHERE id = ? AND signing_id = ?').get(Number(signer) || 0, s.id) : null;
  if (signer && !other) throw Object.assign(new Error('This person is not on the lease that was sent. Please open the lease again.'), { status: 409 });
  // Texted as themselves: the tenant's yes to texts is not theirs.
  const to = other ? { name: other.name, phone: other.phone, booking_id: l.booking_id } : l;
  const body = fill(e.body, { company: await companyName(l.booking_id), name: to.name, first: firstName(to.name), link: LINK(`/sign/${other?.token || s.token}`), unit: l.unit_no, building: l.building });
  return queueSms(to, body, manual ? { kind: 'manual', by } : { kind: 'auto', event: 'signing_link', event_key: `signing_link:${s.id}` });
}
export const onSigningSent = (bookingId) => { app((m) => m.tellSigning(bookingId)); return quietly('signing link', () => textSigningLink(bookingId)); };

export const onLeaseSigned = (token) => quietly('lease signed', async () => {
  const e = await ON('lease_signed');
  if (!e) return;
  // Once everyone has signed, whoever was last: the news is for the tenant, with their own link.
  const s = await db.prepare("SELECT id, booking_id, token FROM lease_signings WHERE status = 'signed' AND (token = ? OR id = (SELECT signing_id FROM lease_signers WHERE token = ?))").get(token, token);
  const l = s && await leaseOf(s.booking_id);
  if (!l) return;
  await autoText('lease_signed', e, l, { link: LINK(`/sign/${s.token}`), unit: l.unit_no, building: l.building }, `lease_signed:${s.id}`);
});

// Applicants are texted by themselves only when they ticked the box about texts.
const APP = `SELECT a.id, a.full_name AS name, a.phone, a.status, a.agreed, bl.name AS building FROM lease_applications a LEFT JOIN prop_buildings bl ON bl.id = a.building_id WHERE a.id = ?`;

export const onApplication = (reference) => quietly('application received', async () => {
  const e = await ON('application_received');
  const id = Number(String(reference).replace(/\D/g, ''));
  const a = e && id && await db.prepare(APP).get(id);
  if (!a || !agreedToTexts(a.agreed)) return;
  await autoText('application_received', e, { phone: a.phone, name: a.name, application_id: a.id }, { reference, building: a.building || 'our property' }, `application_received:${a.id}`);
});

export const onDecision = (app) => quietly('application decision', async () => {
  const key = { approved: 'application_approved', conditions: 'application_approved', denied: 'application_denied' }[app?.status];
  const e = key && agreedToTexts(app.agreed) && await ON(key);
  if (!e) return;
  await autoText(key, e, { phone: app.phone, name: app.full_name, application_id: app.id }, { reference: app.reference, building: app.building || 'our property' },
    `${key}:${app.id}:${app.decided_at || Date.now()}`);
});

export const onPayment = (payments) => app((m) => m.tellPayment(payments)) || quietly('payment received', async () => {
  const list = (Array.isArray(payments) ? payments : [payments]).filter((p) => p?.id);
  const e = list.length && await ON('payment_received');
  if (!e) return;
  const first = await db.prepare(`SELECT p.id, p.method, to_char(p.received_on, 'YYYY-MM-DD') AS received_on, i.booking_id FROM lease_payments p
    JOIN lease_installments i ON i.id = p.installment_id WHERE p.id = ?`).get(list[0].id);
  if (!first || first.method === 'rent_manager') return;
  const l = await leaseOf(first.booking_id);
  const amount = list.reduce((t, p) => t + Number(p.amount), 0);
  await autoText('payment_received', e, l, { amount: cash(amount, { exact: true }), date: usDate(first.received_on), unit: l.unit_no, receipt: await receiptLink(first.id) },
    `payment_received:${first.id}`);
});

/** A work order, as it was and as it is now: received, scheduled, moved, done or cancelled. `before` is null for a new one. */
export const onWorkOrder = (before, after) => app((m) => m.tellWorkOrder(before, after)) || quietly('work order', async () => {
  if (!after?.tenant_id) return; // a repair to an empty unit has nobody to tell
  const t = await db.prepare('SELECT full_name, phone FROM lease_tenants WHERE id = ?').get(after.tenant_id);
  if (!t) return;
  const to = { phone: t.phone, name: t.full_name, tenant_id: after.tenant_id, booking_id: after.booking_id };
  const words = { ref: after.ref, unit: after.unit_no, what: (after.category || 'repair').toLowerCase(), date: after.scheduled_on ? usDate(after.scheduled_on) : '',
    who: String(after.assigned_to || '').trim().split(/\s+/)[0] || 'Somebody', minutes: after.coming_minutes ? String(after.coming_minutes) : '' };
  const go = async (key, suffix) => { const e = await ON(key); if (e) await autoText(key, e, to, words, `${key}:${after.id}${suffix ? `:${suffix}` : ''}`); };
  if (!before) {
    await go('wo_received');
    if (after.scheduled_on) await go('wo_scheduled', after.scheduled_on);
    return;
  }
  if (after.status === 'cancelled' && before.status !== 'cancelled') return go('wo_cancelled');
  if (after.status === 'done' && before.status !== 'done') return go('wo_completed');
  // The maintenance person's steps (server/workOrders.js): on the way says it was taken too.
  if (after.coming_at && after.coming_at !== before.coming_at) return go('wo_on_way', after.coming_at);
  if (after.accepted_at && !before.accepted_at) await go('wo_accepted');
  if (after.scheduled_on && after.scheduled_on !== before.scheduled_on) await go(before.scheduled_on ? 'wo_rescheduled' : 'wo_scheduled', after.scheduled_on);
});

/** A prospect's viewing booked, moved or taken off. */
export const onViewing = (before, after) => quietly('viewing', async () => {
  const was = before?.viewing_at ? Number(before.viewing_at) : null;
  const now = after?.viewing_at ? Number(after.viewing_at) : null;
  if (was === now) return;
  // What was still waiting to go about the old time (the quiet hours hold texts till morning) does not go.
  if (was) await db.prepare("UPDATE sms_messages SET status = 'cancelled', error = 'The tour was moved or taken off' WHERE (event_key = ? OR event_key LIKE ?) AND status IN ('queued', 'scheduled')")
    .run(`viewing_changed:${before.id}:${was}`, `viewing:${before.id}:${was}:%`);
  const p = after || before;
  const to = { phone: p.phone, name: p.full_name, prospect_id: p.id };
  const place = [p.unit_no && `unit ${p.unit_no}`, p.building].filter(Boolean).join(', ') || 'the property';
  if (now && now > Date.now()) {
    const e = await ON('viewing_changed');
    if (e) await autoText('viewing_changed', e, to, { when: whenText(now), place }, `viewing_changed:${p.id}:${now}`);
  } else if (!now && was && was > Date.now()) {
    const e = await ON('viewing_cancelled');
    if (e) await autoText('viewing_cancelled', e, to, { when: whenText(was), place }, `viewing_cancelled:${p.id}:${was}`);
  }
});

// ---------- about dates: looked for every few minutes ----------

/**
 * Everything date-based that is due today. Returns how many texts were put in line.
 * `now`: unix ms, for the viewings (hours before); `today`: the business's date.
 */
export async function runSmsAuto(today = todayHere(), now = Date.now()) {
  const s = await getSmsSettings();
  const on = (k) => (s.events[k]?.on ? s.events[k] : null);
  if (!EVENTS.some((e) => !e.when.startsWith('When') && on(e.key))) return 0;
  const T = dayNo(today);
  let n = 0;
  const add = async (key, to, words, eventKey) => { if (await autoText(key, s.events[key], to, words, eventKey).catch(() => null)) n++; };
  const current = await db.prepare(`${LEASE} WHERE b.status = 'confirmed' AND b.end_date >= ?::date`).all(today);
  const leaseById = new Map(current.map((l) => [l.booking_id, l]));

  // Rent coming up: the tenant's own part (not HUD's), on the days set; once paid, nothing goes.
  const rent = on('rent_reminder');
  if (rent) {
    const rows = await db.prepare(`SELECT i.booking_id, to_char(i.due_date, 'YYYY-MM-DD') AS due, i.kind,
        i.amount - (SELECT coalesce(sum(p.amount), 0) FROM lease_payments p WHERE p.installment_id = i.id) AS left
      FROM lease_installments i JOIN lease_bookings b ON b.id = i.booking_id
      WHERE b.status = 'confirmed' AND i.kind NOT IN ('credit', 'late') AND i.label <> 'HUD/Agency' AND i.due_date BETWEEN ?::date AND ?::date`)
      .all(today, iso(T + Math.max(...rent.days)));
    const byDay = new Map();
    for (const r of rows) {
      if (!(Number(r.left) > 0.004) || !leaseById.has(r.booking_id)) continue;
      const k = `${r.booking_id}|${r.due}`;
      const g = byDay.get(k) || byDay.set(k, { booking_id: r.booking_id, due: r.due, left: 0, rent: false }).get(k);
      g.left += Number(r.left);
      g.rent ||= r.kind === 'rent';
    }
    for (const g of byDay.values()) {
      const d = dayNo(g.due) - T;
      if (!rent.days.includes(d)) continue;
      const l = leaseById.get(g.booking_id);
      await add('rent_reminder', l, { amount: cash(g.left, { exact: true }), due_date: d === 0 ? 'today' : d === 1 ? 'tomorrow' : `on ${usDate(g.due)}`,
        unit: l.unit_no, building: l.building, what: g.rent ? 'your rent' : 'a payment' }, `rent:${g.booking_id}:${g.due}:${d}`);
    }
  }

  // Late: the day the late fee goes on (applyLateFees, as the lease says); a lease with no late fee, so many days late.
  const late = on('rent_late');
  if (late) {
    const fees = await db.prepare(`SELECT f.booking_id, f.label AS rent_due, f.amount FROM lease_installments f JOIN lease_bookings b ON b.id = f.booking_id
      WHERE f.kind = 'late' AND b.status = 'confirmed' AND f.due_date = ?::date`).all(today);
    const owedOf = async (bookingId) => (await db.prepare(`SELECT coalesce(sum(i.amount - (SELECT coalesce(sum(p.amount), 0) FROM lease_payments p WHERE p.installment_id = i.id)), 0) AS owed
      FROM lease_installments i WHERE i.booking_id = ? AND i.kind <> 'credit' AND i.label <> 'HUD/Agency' AND i.due_date <= ?::date`).get(bookingId, today)).owed;
    for (const f of fees) {
      const l = leaseById.get(f.booking_id);
      if (!l) continue;
      await add('rent_late', l, { fee: cash(f.amount, { exact: true }), amount: cash(await owedOf(f.booking_id), { exact: true }), due_date: usDate(f.rent_due), unit: l.unit_no, building: l.building },
        `rent_late:${f.booking_id}:${f.rent_due}`);
    }
    const days = late.days[0];
    const noFee = await db.prepare(`SELECT i.booking_id, to_char(i.due_date, 'YYYY-MM-DD') AS due FROM lease_installments i JOIN lease_bookings b ON b.id = i.booking_id
      WHERE b.status = 'confirmed' AND i.kind = 'rent' AND i.label <> 'HUD/Agency' AND i.due_date = ?::date
        AND NOT EXISTS (SELECT 1 FROM lease_installments f WHERE f.booking_id = i.booking_id AND f.kind = 'late' AND f.label = to_char(i.due_date, 'YYYY-MM-DD'))
        AND i.amount > (SELECT coalesce(sum(p.amount), 0) FROM lease_payments p WHERE p.installment_id = i.id) + 0.004`).all(iso(T - days));
    for (const r of noFee) {
      const l = leaseById.get(r.booking_id);
      if (!l) continue;
      await add('rent_late', l, { fee: cash(0), amount: cash(await owedOf(r.booking_id), { exact: true }), due_date: usDate(r.due), unit: l.unit_no, building: l.building },
        `rent_late:${r.booking_id}:${r.due}`);
    }
  }

  // A lease ending that is not renewed (no lease of the same tenant on the unit after it).
  const renewal = on('renewal');
  if (renewal) {
    for (const l of current) {
      const left = dayNo(l.end_date) - T;
      if (!renewal.days.includes(left)) continue;
      const next = await db.prepare(`SELECT 1 FROM lease_bookings n JOIN lease_bookings b ON b.id = ? WHERE n.unit_id = b.unit_id
        AND (n.status = 'confirmed' OR (n.status = 'draft' AND n.reserved_on IS NOT NULL)) AND n.start_date > b.end_date LIMIT 1`).get(l.booking_id); // let again, or reserved
      if (next) continue;
      await add('renewal', l, { unit: l.unit_no, building: l.building, end_date: usDate(l.end_date), days: left }, `renewal:${l.booking_id}:${left}`);
    }
  }

  // Moving in, and the move-out inspection.
  const moveIn = on('move_in');
  const moveOut = on('move_out');
  if (moveIn || moveOut) {
    for (const l of current) {
      const inDay = l.move_in_date || l.start_date;
      const inLeft = dayNo(inDay) - T;
      if (moveIn && inLeft >= 0 && moveIn.days.includes(inLeft)) {
        await add('move_in', l, { unit: l.unit_no, building: l.building, date: inLeft === 0 ? 'today' : usDate(inDay) }, `move_in:${l.booking_id}:${inLeft}`);
      }
      const outDay = l.expected_move_out || l.end_date;
      const outLeft = dayNo(outDay) - T;
      if (moveOut && outLeft >= 0 && moveOut.days.includes(outLeft)) {
        const renewed = await db.prepare(`SELECT 1 FROM lease_bookings n JOIN lease_bookings b ON b.id = ? WHERE n.unit_id = b.unit_id AND n.tenant_id = b.tenant_id AND n.status = 'confirmed' AND n.start_date > b.end_date LIMIT 1`).get(l.booking_id);
        if (!renewed) await add('move_out', l, { unit: l.unit_no, building: l.building, date: outLeft === 0 ? 'today' : usDate(outDay) }, `move_out:${l.booking_id}:${outLeft}`);
      }
    }
  }

  // A viewing booked: so many hours before it (a reminder whose hour has passed is not sent late).
  const viewing = on('viewing_reminder');
  if (viewing) {
    const most = Math.max(...viewing.hours);
    const rows = await db.prepare(`SELECT p.id, p.full_name, p.phone, p.viewing_at, bl.name AS building, u.unit_no FROM lease_prospects p
      LEFT JOIN prop_buildings bl ON bl.id = p.building_id LEFT JOIN prop_units u ON u.id = p.unit_id
      WHERE p.viewing_at > ? AND p.viewing_at <= ? AND p.status <> 'lost'`).all(now, now + most * 3600_000);
    for (const p of rows) {
      const hoursLeft = (Number(p.viewing_at) - now) / 3600_000;
      // The nearest reminder whose time has come: 24 hours before goes between 24 and 2 hours before, and so on.
      const h = [...viewing.hours].sort((a, b) => a - b).find((x) => hoursLeft <= x);
      if (h == null) continue;
      // Told of this tour since that hour came (just booked, or staff sent the reminder themselves): not again.
      const told = await db.prepare(`SELECT 1 FROM sms_messages WHERE status <> 'cancelled' AND created_at >= ?
        AND (event_key = ? OR (prospect_id = ? AND event = 'viewing_reminder' AND event_key IS NULL)) LIMIT 1`).get(Number(p.viewing_at) - h * 3600_000, `viewing_changed:${p.id}:${p.viewing_at}`, p.id);
      if (told) continue;
      const place = [p.unit_no && `unit ${p.unit_no}`, p.building].filter(Boolean).join(', ') || 'the property';
      await add('viewing_reminder', { phone: p.phone, name: p.full_name, prospect_id: p.id }, { when: whenText(p.viewing_at), place }, `viewing:${p.id}:${p.viewing_at}:${h}`);
    }
  }
  return n;
}

let timer = null;
/** Looks every five minutes. The texts it makes wait out the quiet hours in the queue (server/sms.js). */
export function startSmsAuto() {
  if (timer) return;
  const tick = () => runSmsAuto().catch((e) => console.error('[sms-auto]', e.message));
  timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  setTimeout(tick, 20_000).unref();
}

