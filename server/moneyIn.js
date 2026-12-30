import { Router } from 'express';
import { db } from './db.js';
import { backfillSchedules, bookingRef, dueName, isDate, money, total, todayHere, METHODS } from './leasing.js';
import { myLimit, sees } from './buildingAccess.js';

// Accounts, the money coming in: every payment of every lease by its date, and every security
// deposit with where it stands. What is due, and recording it, is on each lease (leasing.js);
// these two lists only read. A person limited to a property sees that property's alone.

const METHOD = Object.fromEntries(METHODS);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const isDeposit = (i) => i.kind === 'deposit' || !!i.held; // a charge held with the deposit is counted in it, as on the lease

const LEASE = `b.id AS booking_id, b.status AS lease_status, to_char(b.start_date, 'YYYY-MM-DD') AS start_date, to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
  t.full_name AS tenant, u.unit_no, bl.id AS building_id, bl.name AS building`;
const LEASE_FROM = `JOIN lease_tenants t ON t.id = b.tenant_id JOIN prop_units u ON u.id = b.unit_id JOIN prop_buildings bl ON bl.id = u.building_id`;
const lease = (r) => ({ booking_id: r.booking_id, ref: bookingRef({ id: r.booking_id, start_date: r.start_date }), tenant: r.tenant, unit_no: r.unit_no, building_id: r.building_id, building: r.building });
const mine = (rows) => rows.filter((r) => sees(myLimit(), r.building_id));

/**
 * Money received, newest first, between two dates or all of it. An amount spread over several charges is one line, as
 * on the lease; `deposit` is the part of it that is deposit. A deposit given back is a line too, with a minus.
 */
export async function moneyIn({ from = '', to = '' } = {}) {
  for (const d of [from, to]) if (d && !isDate(d)) throw bad('That is not a day.');
  if (from && to && to < from) throw bad('The end date is before the start date.');
  const within = (col) => [from && `${col} >= ?::date`, to && `${col} <= ?::date`].filter(Boolean).map((c) => ` AND ${c}`).join('');
  const dates = [from, to].filter(Boolean);
  const paid = mine(await db.prepare(`SELECT p.id, p.batch, p.amount, p.method, p.reference, to_char(p.received_on, 'YYYY-MM-DD') AS date, (p.file_path IS NOT NULL) AS has_file,
      i.kind, i.label, i.held, w.name AS recorded_by, ${LEASE}
    FROM lease_payments p JOIN lease_installments i ON i.id = p.installment_id JOIN lease_bookings b ON b.id = i.booking_id ${LEASE_FROM} LEFT JOIN users w ON w.id = p.recorded_by
    WHERE TRUE${within('p.received_on')} ORDER BY p.received_on DESC, p.id DESC`).all(...dates));
  const lines = new Map();
  for (const p of paid) {
    const key = p.batch || `p${p.id}`;
    const at = lines.get(key) || lines.set(key, { id: `p${p.id}`, kind: 'payment', date: p.date, ...lease(p), what: [], amount: 0, deposit: 0, method: METHOD[p.method] || p.method, reference: p.reference, recorded_by: p.recorded_by, slip: null }).get(key);
    const amount = Number(p.amount);
    at.amount = money(at.amount + amount);
    if (isDeposit(p)) at.deposit = money(at.deposit + amount);
    const name = dueName(p);
    if (!at.what.includes(name)) at.what.unshift(name); // read newest first, said in the order it was spread
    if (p.has_file) at.slip = p.id;
  }
  const back = mine(await db.prepare(`SELECT b.deposit_refunded, b.deposit_note, to_char(b.deposit_settled_on, 'YYYY-MM-DD') AS date, ${LEASE}
    FROM lease_bookings b ${LEASE_FROM} WHERE b.deposit_refunded > 0 AND b.deposit_settled_on IS NOT NULL${within('b.deposit_settled_on')}`).all(...dates))
    .map((b) => ({ id: `b${b.booking_id}`, kind: 'back', date: b.date, ...lease(b), what: ['Deposit given back'], amount: -Number(b.deposit_refunded), deposit: -Number(b.deposit_refunded), method: null, reference: b.deposit_note, recorded_by: null, slip: null }));
  const rows = [...lines.values(), ...back].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { rows };
}

/**
 * Every security deposit: asked for, held, given back, passed on to a renewal. The figures follow depositState() in
 * leasing.js, worked out for all the leases at once. `date` is the last thing that happened to it and `did` what
 * that was: due, received, passed or back. `ended` with `held`: the tenant's lease is over and it is still here.
 */
export async function deposits(today = todayHere()) {
  await backfillSchedules();
  const every = await db.prepare(`SELECT b.security_deposit, b.deposit_refunded, b.deposit_note, to_char(b.deposit_settled_on, 'YYYY-MM-DD') AS settled_on, b.deposit_passed_to,
      to_char(b.deposit_passed_on, 'YYYY-MM-DD') AS passed_on, b.renewed_from, (b.reserved_on IS NOT NULL) AS reserved, ${LEASE} FROM lease_bookings b ${LEASE_FROM} ORDER BY b.id`).all();
  const byId = new Map(every.map((b) => [b.booking_id, { ...b, own: 0, charges: 0, left: 0, due: null, received: null }]));
  for (const i of await db.prepare(`SELECT i.booking_id, i.kind, i.amount, to_char(i.due_date, 'YYYY-MM-DD') AS due, coalesce(sum(p.amount), 0) AS paid, to_char(max(p.received_on), 'YYYY-MM-DD') AS received
    FROM lease_installments i LEFT JOIN lease_payments p ON p.installment_id = i.id WHERE i.kind = 'deposit' OR i.held GROUP BY i.id ORDER BY i.due_date, i.id`).all()) {
    const b = byId.get(i.booking_id);
    if (!b) continue;
    const [amount, paid] = [Number(i.amount), Number(i.paid)];
    b.own = money(b.own + paid);
    if (i.kind !== 'deposit') b.charges = money(b.charges + amount);
    b.left = money(b.left + Math.max(0, amount - paid));
    b.due ||= i.due;
    if (i.received && (!b.received || i.received > b.received)) b.received = i.received;
  }
  const cameTo = new Map(); // lease -> the earlier ones whose deposit it holds now
  const next = new Map(); // lease -> the renewal its deposit could go to
  for (const b of byId.values()) {
    if (b.deposit_passed_to) cameTo.set(b.deposit_passed_to, [...(cameTo.get(b.deposit_passed_to) || []), b]);
    if (b.renewed_from && b.lease_status !== 'cancelled' && b.deposit_refunded == null) next.set(b.renewed_from, b);
  }
  const heldOn = (b) => money(b.own + total(cameTo.get(b.booking_id) || [], heldOn));
  const ref = (b) => lease(b).ref;
  const rows = [];
  for (const b of mine([...byId.values()])) {
    const held = heldOn(b);
    const from = cameTo.get(b.booking_id) || [];
    const amount = money((Number(b.security_deposit) || 0) + b.charges);
    const cancelled = b.lease_status === 'cancelled';
    // A draft asks for nothing until it is confirmed or reserved, and a cancelled lease nothing more.
    if (!held && (!amount || cancelled || (b.lease_status === 'draft' && !b.reserved))) continue;
    const refunded = b.deposit_refunded == null ? null : Number(b.deposit_refunded);
    const to = b.deposit_passed_to && byId.get(b.deposit_passed_to);
    const status = to ? 'passed_on' : refunded == null ? (held > 0 ? 'held' : 'unpaid') : refunded >= held ? 'refunded' : refunded > 0 ? 'partly_refunded' : 'kept';
    const carried = from.map((f) => f.passed_on).filter(Boolean).sort().at(-1) || null;
    const received = [b.received, carried].filter(Boolean).sort().at(-1) || null;
    const [did, date] = to ? ['passed', b.passed_on] : refunded != null ? ['back', b.settled_on] : received ? ['received', received] : ['due', b.due || b.start_date];
    rows.push({
      ...lease(b), status, did, date, amount: Math.max(amount, from.length ? held : 0), held, left: to || refunded != null || cancelled ? 0 : b.left, refunded, kept: refunded == null ? 0 : money(Math.max(0, held - refunded)),
      note: b.deposit_note, received_on: received, ends_on: b.end_date, ended: cancelled || b.end_date < today, reserved: b.lease_status === 'draft', from: from.map(ref), to: to ? ref(to) : null,
      renewal: status === 'held' && next.has(b.booking_id) ? ref(next.get(b.booking_id)) : null,
    });
  }
  rows.sort((a, b) => ((a.date || '') < (b.date || '') ? 1 : (a.date || '') > (b.date || '') ? -1 : b.booking_id - a.booking_id));
  return { rows };
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export const moneyInRoutes = Router(); // under /api/accounts, with the expenses
moneyInRoutes.get('/payments', wrap(async (req, res) => res.json(await moneyIn({ from: String(req.query.from || ''), to: String(req.query.to || '') }))));
moneyInRoutes.get('/deposits', wrap(async (req, res) => res.json(await deposits())));
