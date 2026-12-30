import { Router } from 'express';
import { db } from './db.js';
import { snapshot, bookingRef, dayNo, total, todayHere, isDate, bad, dueName, isRent, monthlyRent, METHODS, AGING } from './leasing.js';
import { region, dayOf, cash } from './leasingRegion.js';
import { usDate, usPhone } from './usFormat.js';
import { mustBeMine, myLimit } from './buildingAccess.js';
import { userModules } from './modules.js';
import { isMaster } from './access.js';
import { listExpenses } from './expenses.js';
import { listWorkOrders, STATUS as WORK } from './workOrders.js';
import { meanings } from './ownWords.js';

// Leasing reports. Each one is the same shape, so the screen draws, exports and prints any
// of them the same way: { title, subtitle, columns, rows, total, summary }.
//   columns: { key, label, kind, off } where kind is text | money | int | date. The screen lets a person choose
//            which to show; `off` ones are there to be ticked and start hidden.
//   total:   the figures for the bottom row, by column key.
//   summary: a few headline figures shown above the table.
//   currency: what the amounts are in.
//   details: optional { label, columns }: every row then has `lines`, the figures behind it, shown under it.
// All of them read snapshot() in leasing.js, so a report and the overview never disagree.

/** What a unit is, in a word: an empty one somebody paid a deposit for is reserved. */
const stateOf = (u) => (u.status === 'vacant' && u.reserved ? 'Reserved' : STATUS[u.status]);
const FREQ = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Every 3 months', every_6_months: 'Every 6 months', yearly: 'Yearly', upfront: 'All upfront' };
const STATUS = { occupied: 'Occupied', ending: 'Ending soon', overdue: 'Overdue', vacant: 'Vacant', blocked: 'Blocked', airbnb: 'Airbnb' };
const METHOD = Object.fromEntries(METHODS);
const col = (key, label, kind = 'text') => ({ key, label, kind });
/** A column that starts hidden: always, or when `off` says so (nobody has anything in it). */
const more = (key, label, kind = 'text', off = true) => ({ ...col(key, label, kind), ...(off ? { off: true } : {}) });

// ---------- dates ----------

/** The dates asked for (`from` and `to`, either alone), checked. */
function span({ from, to } = {}) {
  const r = { from: isDate(from || '') ? from : '', to: isDate(to || '') ? to : '' };
  if (r.from && r.to && r.to < r.from) throw bad('The end date is before the start date.');
  return { ...r, any: !!(r.from || r.to), has: (d) => (!r.from || d >= r.from) && (!r.to || d <= r.to) };
}
const says = (d) => (d.from && d.to ? (d.from === d.to ? usDate(d.from) : `${usDate(d.from)} to ${usDate(d.to)}`) : d.from ? `from ${usDate(d.from)}` : `until ${usDate(d.to)}`);

/** What each lease owes on payments whose day has passed (and, with dates, that fell due in them): booking id -> its unpaid charges. */
function unpaid(s, q) {
  const d = span(q);
  const by = new Map();
  for (const p of s.dues) {
    if (p.kind === 'credit' || !p.left || p.due >= s.today || !d.has(p.due)) continue;
    by.set(p.booking_id, [...(by.get(p.booking_id) || []), p]);
  }
  return { by, period: d.any ? `due ${says(d)}` : '' };
}
const left = (list) => total(list, (p) => p.left);
const PLACE = [col('company', 'Company'), col('building', 'Building'), col('unit_no', 'Unit')];
const fig = (label, value, kind = 'money') => ({ label, value, kind });

/** Every unit: who is in it, on what terms, and what they owe. */
function rentRoll(s) {
  const rows = s.rows.map((u) => {
    const b = s.bookingOf.get(u.booking_id);
    return { company: u.company, building: u.building, unit_no: u.unit_no, type: u.type, status: stateOf(u), tenant: u.tenant, phone: usPhone(b?.tenant_phone),
      rent: u.rent ?? null, frequency: b && FREQ[b.payment_frequency], start_date: b?.start_date, end_date: b?.end_date, contract_no: b?.contract_no, owed: u.owed ?? null, booking_id: u.booking_id,
      ref: b && bookingRef(b), email: b?.tenant_email, floor: u.floor, days_left: u.days_left ?? null, renewal: u.renewal, deposit: b?.security_deposit == null ? null : Number(b.security_deposit) };
  });
  const open = rows.filter((r) => r.status !== 'Blocked').length;
  const taken = rows.filter((r) => r.tenant).length;
  // The rows are the units as they stand, so what a tenant who has left still owes is on none of them.
  const gone = total([total(s.overdue, (o) => o.owed), -total(rows, (r) => r.owed || 0)], (x) => x);
  return {
    title: 'Rent roll',
    columns: [...PLACE, col('type', 'Type'), col('status', 'Status'), col('tenant', 'Tenant'), col('phone', 'Phone'), col('rent', 'Rent / month', 'money'),
      col('frequency', 'Paid'), col('start_date', 'From', 'date'), col('end_date', 'To', 'date'), col('contract_no', 'Contract no.'), col('owed', 'Overdue', 'money'),
      more('email', 'Email'), more('floor', 'Floor'), more('ref', 'Lease'), more('days_left', 'Days left', 'int'), more('renewal', 'Renewal'), more('deposit', 'Deposit', 'money')],
    rows,
    total: { rent: total(rows, (r) => r.rent || 0), owed: total(rows, (r) => r.owed || 0) },
    summary: [fig('Units', rows.length, 'int'), fig('Let', taken, 'int'), fig('Vacant', s.rows.filter((u) => u.status === 'vacant').length, 'int'),
      ...(rows.some((r) => r.status === 'Reserved') ? [fig('Of those, reserved', rows.filter((r) => r.status === 'Reserved').length, 'int')] : []),
      fig('Occupancy', open ? `${Math.round((taken / open) * 100)}%` : '0%', 'text'), fig('Rent roll / month', total(rows, (r) => r.rent || 0)),
      ...(gone > 0 ? [fig('Owed by tenants who left', gone)] : [])],
  };
}

/** What each tenant owes, by how long each unpaid amount has been waiting. */
function aging(s, q) {
  const by = new Map();
  const owing = unpaid(s, q);
  for (const p of [...owing.by.values()].flat()) {
    if (!s.isCurrent(p.booking_id)) continue; // former tenants: the 'former' report
    const age = s.T - dayNo(p.due);
    const b = s.bookingOf.get(p.booking_id);
    const r = by.get(p.booking_id) || by.set(p.booking_id, { tenant: p.tenant, tenant_id: b.tenant_id, phone: usPhone(b.tenant_phone), email: b.tenant_email, company: p.company, building: p.building, unit_no: p.unit_no,
      b0: 0, b1: 0, b2: 0, b3: 0, owed: 0, days: 0, booking_id: p.booking_id }).get(p.booking_id);
    const band = `b${AGING.findIndex(([, from, to]) => age >= from && age <= to)}`;
    r[band] = total([r[band], p.left], (x) => x);
    r.owed = total([r.owed, p.left], (x) => x);
    r.days = Math.max(r.days, age);
  }
  const rows = [...by.values()].sort((a, b) => b.owed - a.owed);
  const sums = Object.fromEntries(['b0', 'b1', 'b2', 'b3', 'owed'].map((k) => [k, total(rows, (r) => r[k])]));
  return {
    title: 'Overdue by age', period: owing.period,
    columns: [col('tenant', 'Tenant'), col('phone', 'Phone'), ...PLACE, ...AGING.map(([label], i) => col(`b${i}`, label, 'money')), col('owed', 'Total owed', 'money'), col('days', 'Days late', 'int'), more('email', 'Email')],
    rows, total: sums,
    summary: [fig('Total overdue', sums.owed), fig('Tenants behind', new Set(rows.map((r) => r.tenant_id)).size, 'int'), ...AGING.map(([label], i) => fig(label, sums[`b${i}`]))],
  };
}

const AGENCY = dueName({ kind: 'rent', label: 'HUD/Agency' });
/**
 * What an unpaid charge is, for the columns of the delinquency list. Charges brought over from Rent Manager, or added by
 * hand, only have their name to go by ("Rent - HUD portion", "Late Charge", "Court Cost - …"), so the name decides.
 */
const SORTS = [['late', /^late\b/i], ['utilities', /^(water|trash|electric|gas|sewer|energy|utilit)/i], ['court', /^(court|eviction)\b/i]];
function sortOf(p) {
  if (p.name === AGENCY || (isRent(p) && /\b(hud|agency)\b/i.test(p.name))) return 'agency';
  if (isRent(p)) return 'rent_due';
  if (p.kind === 'late') return 'late';
  return SORTS.find(([, is]) => is.test(String(p.name).trim()))?.[0] || 'other';
}
/** The names of these charges, each once, without what was written after them: "Pet Rent, Washer/Dryer". */
const named = (list) => [...new Map(list.map((p) => String(p.name).split(' - ')[0].trim()).map((n) => [n.toLowerCase(), n])).values()].join(', ');
const WHO = { current: 'current tenants', former: 'moved out', all: 'current and moved out' };

/**
 * The delinquency list: everyone who is behind, one line per lease, biggest first. How to reach them, what they owe
 * split into rent, the agency's share, late fees, utilities, court costs and the rest (by name), since when, and the last time they paid. Each line
 * carries every unpaid charge behind it (`lines`, drawn by `details`), so the list alone is enough to call a tenant.
 * `who`: 'current' (as it opens), 'former' or 'all'. The amounts are those of 'aging' and 'former'.
 */
function delinquency(s, { who, ...q }) {
  const pick = WHO[who] ? who : 'current';
  const { by: charges, period } = unpaid(s, q);
  const credit = new Map();
  for (const p of s.dues) if (p.kind === 'credit') credit.set(p.booking_id, total([credit.get(p.booking_id) || 0, p.paid], (x) => x));
  const all = s.overdue.filter((o) => charges.has(o.booking_id)).map((o) => ({ ...o, owed: left(charges.get(o.booking_id)) }));
  const rows = all.filter((o) => pick === 'all' || o.current === (pick === 'current')).sort((a, b) => b.owed - a.owed).map((o) => {
    const b = s.bookingOf.get(o.booking_id);
    const mine = charges.get(o.booking_id);
    const sum = (sort) => total(mine.filter((p) => sortOf(p) === sort), (p) => p.left) || null;
    const paid = s.pays.filter((p) => p.booking_id === o.booking_id);
    const last = paid.reduce((d, p) => (p.received_on > d ? p.received_on : d), '');
    return { tenant: o.tenant, tenant_id: o.tenant_id, status: s.isActive(b.id) ? 'Current' : o.current ? 'Current, earlier lease' : 'Moved out', company: o.company, building: o.building, unit_no: o.unit_no,
      phone: usPhone(b.tenant_phone), email: b.tenant_email, end_date: b.end_date, rent_due: sum('rent_due'), agency: sum('agency'), late: sum('late'), utilities: sum('utilities'), court: sum('court'),
      other: sum('other'), other_what: named(mine.filter((p) => sortOf(p) === 'other')) || null, owed: o.owed, since: mine[0].due, days: s.T - dayNo(mine[0].due),
      paid_on: last || null, paid: last ? total(paid.filter((p) => p.received_on === last)) : null, credit: credit.get(b.id) || null, booking_id: b.id,
      method: last ? [...new Set(paid.filter((p) => p.received_on === last).map((p) => METHOD[p.method]))].join(', ') : null, rent: monthlyRent(b), start_date: b.start_date, ref: bookingRef(b),
      deposit: b.security_deposit == null ? null : Number(b.security_deposit),
      lines: mine.map((p) => ({ what: p.name.replace(/\d{4}-\d\d-\d\d/g, usDate), due: p.due, amount: p.amount, paid: p.paid || null, left: p.left, days: s.T - dayNo(p.due) })) };
  });
  const sums = Object.fromEntries(['rent_due', 'agency', 'late', 'utilities', 'court', 'other', 'owed'].map((k) => [k, total(rows, (r) => r[k] || 0)]));
  const some = (key, label) => more(key, label, 'money', !rows.some((r) => r[key])); // a column nobody has anything in starts hidden
  const aged = (from, to) => total(rows.flatMap((r) => r.lines).filter((l) => l.days >= from && l.days <= to), (l) => l.left);
  const gone = total(all.filter((o) => !o.current), (o) => o.owed);
  return {
    title: 'Delinquency list', period: [WHO[pick], period].filter(Boolean).join(', '), who: pick,
    columns: [col('tenant', 'Tenant'), col('status', 'Status'), more('company', 'Company', 'text', new Set(rows.map((r) => r.company)).size < 2), ...PLACE.slice(1), col('phone', 'Phone'), col('email', 'Email'),
      col('rent_due', 'Rent owed', 'money'), some('agency', 'HUD/Agency owed'), some('late', 'Late fees'), some('utilities', 'Water, trash, electric'), some('court', 'Court costs'),
      some('other', 'Other charges'), more('other_what', 'What the other charges are', 'text', !rows.some((r) => r.other)),
      col('owed', 'Total owed', 'money'), some('credit', 'Credit held'), col('since', 'Owes since', 'date'), col('days', 'Days late', 'int'),
      col('paid_on', 'Last payment', 'date'), col('paid', 'Last amount', 'money'), col('end_date', 'Lease ends', 'date'),
      more('method', 'Paid by'), more('rent', 'Rent / month', 'money'), more('deposit', 'Deposit', 'money'), more('start_date', 'Lease began', 'date'), more('ref', 'Lease')],
    details: { label: 'Unpaid charges', columns: [col('what', 'Charge'), col('due', 'Due', 'date'), col('amount', 'Amount', 'money'), col('paid', 'Paid', 'money'), col('left', 'Still owed', 'money'), col('days', 'Days late', 'int')] },
    rows, total: sums,
    summary: [fig('Total owed', sums.owed), fig('Tenants behind', new Set(rows.map((r) => r.tenant_id)).size, 'int'), ...AGING.map(([label, from, to]) => fig(label, aged(from, to))),
      ...(pick === 'current' && gone > 0 ? [fig('Owed by tenants who left', gone)] : [])],
  };
}

/** What tenants who no longer live in any unit still owe, one line per lease, biggest first. */
function former(s, q) {
  const { by, period } = unpaid(s, q);
  const rows = s.overdue.filter((o) => !o.current && by.has(o.booking_id)).map((o) => ({ ...o, owed: left(by.get(o.booking_id)) })).sort((a, b) => b.owed - a.owed).map((o) => {
    const b = s.bookingOf.get(o.booking_id);
    return { tenant: o.tenant, tenant_id: o.tenant_id, phone: usPhone(b.tenant_phone), company: o.company, building: o.building, unit_no: o.unit_no,
      moved_out: o.moved_out, owed: o.owed, days: s.T - dayNo(by.get(o.booking_id)[0].due), booking_id: o.booking_id, email: b.tenant_email, start_date: b.start_date, ref: bookingRef(b) };
  });
  return {
    title: 'Former tenants’ debt', period,
    columns: [col('tenant', 'Tenant'), col('phone', 'Phone'), ...PLACE, col('moved_out', 'Lease ended', 'date'), col('owed', 'Owed', 'money'), col('days', 'Days late', 'int'), more('email', 'Email'), more('start_date', 'Lease began', 'date'), more('ref', 'Lease')],
    rows, total: { owed: total(rows, (r) => r.owed) },
    summary: [fig('Owed by former tenants', total(rows, (r) => r.owed)), fig('Former tenants', new Set(rows.map((r) => r.tenant_id)).size, 'int')],
  };
}

/** Money received between two dates, with how and for which building. */
function collections(s, { from, to }) {
  const start = isDate(from || '') ? from : `${s.today.slice(0, 7)}-01`;
  const end = isDate(to || '') ? to : s.today;
  if (end < start) throw bad('The end date is before the start date.');
  const got = s.pays.filter((p) => p.received_on >= start && p.received_on <= end).map((p) => ({
    received_on: p.received_on, ...s.where(s.bookingOf.get(p.booking_id)), what: dueName(p), method: METHOD[p.method], reference: p.reference, amount: p.amount, tax: p.tax, recorded_by: p.added_by,
    ref: bookingRef(s.bookingOf.get(p.booking_id)), phone: usPhone(s.bookingOf.get(p.booking_id).tenant_phone),
  }));
  // The tax in what came in, shown only where some booking is taxed.
  const tax = total(got, (r) => r.tax);
  const taxName = region().tax_name;
  // A deposit given back in these dates is money out: a line of its own, with a minus.
  const back = s.refunds.filter((r) => r.on >= start && r.on <= end).map(({ on, amount, note, ...who }) => ({ received_on: on, ...who, what: 'Deposit returned', reference: note, amount: -amount }));
  const rows = [...got, ...back].sort((a, b) => (a.received_on < b.received_on ? -1 : a.received_on > b.received_on ? 1 : 0));
  const groups = (key) => [...new Set(got.map((r) => r[key]))].map((k) => fig(k, total(got.filter((r) => r[key] === k))));
  return {
    title: 'Collections', period: `${usDate(start)} to ${usDate(end)}`, from: start, to: end,
    columns: [col('received_on', 'Received', 'date'), col('tenant', 'Tenant'), ...PLACE, col('what', 'For'), col('method', 'Method'), col('reference', 'Reference'), col('amount', 'Amount', 'money'),
      ...(tax ? [col('tax', `Of which ${taxName}`, 'money')] : []), col('recorded_by', 'Recorded by'), more('phone', 'Phone'), more('ref', 'Lease')],
    rows, total: { amount: total(rows), ...(tax ? { tax } : {}) },
    summary: [fig('Collected', total(got)), ...(tax ? [fig(`${taxName} collected`, tax)] : []), fig('Payments', got.length, 'int'),
      ...(back.length ? [fig('Deposits returned', -total(back)), fig('Net', total(rows))] : []), ...groups('method'), ...groups('building')],
  };
}

/** Leases that end within so many days, and whether each is already let again. */
function expiring(s, { days, ...q }) {
  const within = [30, 60, 90].includes(Number(days)) ? Number(days) : 90;
  const d = span(q);
  // With dates: every confirmed lease that ends in them, the past ones too. Without: who is in a unit now and leaves soon.
  const ending = d.any ? s.confirmed.filter((b) => d.has(b.end_date)).map((b) => {
    const next = s.leasesOf(b.unit_id).find((n) => n.start_date > b.end_date);
    const kept = s.reserved.some((n) => n.unit_id === b.unit_id && n.start_date > b.end_date);
    return { ...s.where(b), days_left: dayNo(b.end_date) - s.T, rent: monthlyRent(b), renewal: !next ? (kept ? 'Reserved' : 'Not renewed') : next.tenant_id === b.tenant_id ? 'Renewed' : 'Let again' };
  }) : s.rows.filter((u) => u.days_left <= within);
  const rows = ending.sort((a, b) => a.days_left - b.days_left).map((u) => {
    const b = s.bookingOf.get(u.booking_id);
    return { tenant: u.tenant, phone: usPhone(b.tenant_phone), company: u.company, building: u.building, unit_no: u.unit_no, kind: b.type === 'lease' ? 'Lease' : 'Short stay',
      end_date: b.end_date, days_left: u.days_left, rent: u.rent, renewal: u.renewal, booking_id: u.booking_id, email: b.tenant_email, start_date: b.start_date, ref: bookingRef(b) };
  });
  const open = rows.filter((r) => r.renewal === 'Not renewed');
  return {
    title: 'Expiring leases', period: d.any ? `ending ${says(d)}` : `next ${within} days`, days: within,
    columns: [col('tenant', 'Tenant'), col('phone', 'Phone'), ...PLACE, col('kind', 'Type'), col('end_date', 'Ends', 'date'), col('days_left', 'Days left', 'int'), col('rent', 'Rent / month', 'money'), col('renewal', 'Renewal'),
      more('email', 'Email'), more('start_date', 'Lease began', 'date'), more('ref', 'Lease')],
    rows, total: { rent: total(rows, (r) => r.rent) },
    summary: [fig('Ending', rows.length, 'int'), fig('Not renewed', open.length, 'int'), fig('Rent at risk / month', total(open, (r) => r.rent))],
  };
}

/** Empty units, how long each has stood empty, and the next lease or reservation if there is one. */
function vacancy(s) {
  const rows = s.rows.filter((u) => u.status === 'vacant').map((u) => {
    const next = u.reserved || s.leasesOf(u.unit_id).find((b) => b.start_date > s.today);
    return { company: u.company, building: u.building, unit_no: u.unit_no, type: u.type, floor: u.floor, vacant_since: u.vacant_since, days_vacant: u.days_vacant,
      next_is: u.reserved ? 'Reserved' : next && 'Leased', next_from: next?.start_date, next_tenant: next?.tenant };
  }).sort((a, b) => (b.days_vacant ?? Infinity) - (a.days_vacant ?? Infinity));
  const known = rows.filter((r) => r.days_vacant != null);
  return {
    title: 'Vacant units',
    columns: [...PLACE, col('type', 'Type'), col('floor', 'Floor'), col('vacant_since', 'Empty since', 'date'), col('days_vacant', 'Days empty', 'int'), col('next_is', 'Already taken'), col('next_from', 'Moves in', 'date'), col('next_tenant', 'Next tenant')],
    rows, total: {},
    summary: [fig('Vacant', rows.length, 'int'), fig('Reserved', rows.filter((r) => r.next_is === 'Reserved').length, 'int'), fig('Never let', rows.length - known.length, 'int'), fig('Blocked', s.rows.filter((u) => u.status === 'blocked').length, 'int'),
      fig('Average days empty', known.length ? Math.round(known.reduce((t, r) => t + r.days_vacant, 0) / known.length) : 0, 'int')],
  };
}

/** One tenant's account: every rent, deposit or charge due up to today and every payment, with the running balance. */
async function statement(s, { tenant_id, ...q }) {
  const t = await db.prepare('SELECT id, full_name, phone, email FROM lease_tenants WHERE id = ?').get(Number(tenant_id) || 0);
  if (!t) throw bad('Choose a tenant.');
  await mustBeMine('tenant', t.id, 'Choose a tenant.');
  const mine = (p) => s.bookingOf.get(p.booking_id).tenant_id === t.id;
  const ref = (p) => bookingRef(s.bookingOf.get(p.booking_id));
  const lines = [
    ...s.dues.filter((p) => mine(p) && p.amount > 0 && p.due <= s.today).map((p) => ({ date: p.due, order: 0, description: `${p.name} due · Unit ${p.unit_no}, ${p.building}`, ref: ref(p), charge: p.amount, payment: null })),
    ...s.pays.filter(mine).map((p) => { const w = s.where(s.bookingOf.get(p.booking_id));
      return { date: p.received_on, order: 1, description: `Payment · ${METHOD[p.method]}${p.reference ? ` ${p.reference}` : ''} · Unit ${w.unit_no}, ${w.building}`, ref: ref(p), charge: null, payment: p.amount }; }),
    // The deposit given back: written down so the account tells the whole story; it changes no balance.
    ...s.refunds.filter(mine).map((r) => ({ date: r.on, order: 2, description: `Security deposit returned · ${cash(r.amount)}${r.note ? ` · ${r.note}` : ''} · Unit ${r.unit_no}, ${r.building}`, ref: ref(r), charge: null, payment: null })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
  const d = span(q);
  // With dates: what came before them is one line, so the balance still adds up.
  const before = d.from ? lines.filter((l) => l.date < d.from) : [];
  let balance = total(before, (l) => (l.charge || 0) - (l.payment || 0));
  const opening = d.from ? [{ date: d.from, description: 'Balance brought forward', charge: null, payment: null, balance }] : [];
  const rows = [...opening, ...lines.filter((l) => d.has(l.date)).map(({ order, ...l }) => { balance = total([balance, l.charge || 0, -(l.payment || 0)], (x) => x); return { ...l, balance }; })];
  const next = !d.to && s.dues.find((p) => mine(p) && p.left > 0 && p.due > s.today);
  return {
    title: `Statement · ${t.full_name}`, period: d.any ? says(d) : `to ${usDate(s.today)}`, tenant: [t.full_name, usPhone(t.phone), t.email].filter(Boolean).join(' · '),
    columns: [col('date', 'Date', 'date'), col('description', 'Details'), col('ref', 'Lease'), col('charge', 'Due', 'money'), col('payment', 'Paid', 'money'), col('balance', 'Balance', 'money')],
    rows, total: { charge: total(rows, (r) => r.charge || 0), payment: total(rows, (r) => r.payment || 0), balance },
    summary: [fig(d.any ? 'Due in these dates' : 'Due to date', total(rows, (r) => r.charge || 0)), fig('Paid', total(rows, (r) => r.payment || 0)), fig('Balance owed', balance),
      ...(next ? [fig(`Next due ${next.due}`, next.left)] : [])],
  };
}

/**
 * One day, start to finish: the money that came in, what fell due, who moved in or out,
 * and the bookings made or cancelled. `day` defaults to today; `from` and `to` give several days, day by day.
 */
async function daily(s, { day, ...q }) {
  const d = span(q);
  const from = d.from || d.to || (isDate(day || '') ? day : s.today);
  if (from > s.today) throw bad('That day has not happened yet.');
  const to = d.any ? [d.to || s.today, s.today].sort()[0] : from; // "this month" runs to today
  const on = (x) => !!x && x >= from && x <= to;
  const of = (b) => ({ ...s.where(b), ref: bookingRef(b) });
  const cancelled = (await db.prepare("SELECT booking_id, detail, created_at FROM lease_events WHERE kind = 'cancelled' ORDER BY id").all())
    .filter((e) => s.bookingOf.has(e.booking_id) && on(dayOf(e.created_at)));
  const paid = s.pays.filter((p) => on(p.received_on));
  const due = s.dues.filter((p) => on(p.due));
  const made = s.bookings.filter((b) => on(dayOf(b.created_at)));
  const back = s.refunds.filter((r) => on(r.on));
  const [ins, outs] = [s.confirmed.filter((b) => on(b.start_date)), s.confirmed.filter((b) => on(b.end_date))];
  const rows = [
    ...paid.map((p) => ({ date: p.received_on, what: 'Payment received', ...of(s.bookingOf.get(p.booking_id)), detail: [dueName(p), METHOD[p.method], p.reference].filter(Boolean).join(' · '), amount: p.amount, by: p.added_by })),
    ...due.map((p) => ({ date: p.due, what: p.left ? 'Due, not paid' : 'Due, paid', ...of(s.bookingOf.get(p.booking_id)), detail: p.name, amount: p.amount })),
    ...ins.map((b) => ({ date: b.start_date, what: 'Move-in', ...of(b), detail: `until ${b.end_date}` })),
    ...outs.map((b) => ({ date: b.end_date, what: 'Move-out', ...of(b), detail: `since ${b.start_date}` })),
    ...made.map((b) => ({ date: dayOf(b.created_at), what: b.status === 'draft' ? (b.reserved_on ? 'Unit reserved' : 'Lease drafted') : 'Lease made', ...of(b), detail: `${b.start_date} to ${b.end_date}`, amount: Number(b.rent_amount), by: b.added_by })),
    ...cancelled.map((e) => ({ date: dayOf(e.created_at), what: 'Lease cancelled', ...of(s.bookingOf.get(e.booking_id)), detail: e.detail })),
    ...back.map(({ on: date, amount, note, ...who }) => ({ date, what: 'Deposit returned', ...who, detail: note, amount: -amount })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    title: 'Daily report', period: says({ from, to }), day: to, from, to,
    columns: [more('date', 'Date', 'date', from === to), col('what', 'What'), col('tenant', 'Tenant'), ...PLACE, col('detail', 'Details'), col('amount', 'Amount', 'money'), col('by', 'By'), more('ref', 'Lease')],
    rows, total: {},
    summary: [fig('Collected', total(paid)), fig('Payments', paid.length, 'int'), fig('Fell due', total(due)), fig('Of that, unpaid', total(due, (p) => p.left)),
      fig('Move-ins', ins.length, 'int'), fig('Move-outs', outs.length, 'int'),
      fig('Leases made', made.length, 'int'), fig('Cancelled', cancelled.length, 'int'), ...(back.length ? [fig('Deposits returned', total(back))] : []),
      ...(to === s.today ? [fig('Overdue in all', total(s.overdue, (o) => o.owed)), fig('Vacant units', s.rows.filter((u) => u.status === 'vacant').length, 'int')] : [])],
  };
}

/** Whether a record is of what was asked for, the company or the one building: (building, property when it is about a whole one) → yes or no. */
async function buildingsOf({ company_id, building_id }) {
  if (Number(building_id)) return (b) => b === Number(building_id);
  if (!Number(company_id)) return () => true;
  const theirs = await db.prepare('SELECT id, place_id FROM prop_buildings WHERE company_id = ?').all(Number(company_id));
  return (b, place) => theirs.some((x) => (b ? x.id === b : place && x.place_id === place));
}

/** Money spent between two dates (Accounts), with who it went to and for which building. */
async function expenses(s, q) {
  const d = span(q);
  const from = d.any ? d.from : `${s.today.slice(0, 7)}-01`;
  const to = d.any ? d.to : s.today;
  const only = await buildingsOf(q);
  const rows = (await listExpenses({ from, to }, { all: true })).filter((e) => only(e.building_id, e.place_id)).reverse().map((e) => ({ paid_on: e.paid_on, vendor: e.vendor_name, building: e.building, unit_no: e.unit_no,
    account: [...new Set(e.lines.map((l) => l.account).filter(Boolean))].join(', '), memo: e.memo, pay_from: e.pay_from_name, ref_no: e.ref_no, amount: e.price_later ? null : e.total, receipt: e.has_file ? 'Yes' : 'No', by: e.added_by }));
  const groups = [...new Set(rows.map((r) => r.building || 'No building chosen'))].map((b) => fig(b, total(rows.filter((r) => (r.building || 'No building chosen') === b), (r) => r.amount || 0)));
  return {
    title: 'Expenses', period: says({ from, to }), from, to,
    columns: [col('paid_on', 'Date', 'date'), col('vendor', 'Paid to'), col('building', 'Building'), col('unit_no', 'Unit'), col('account', 'Account'), col('memo', 'Memo'), col('pay_from', 'Paid from'),
      col('ref_no', 'Reference'), col('amount', 'Amount', 'money'), more('receipt', 'Receipt'), more('by', 'Added by')],
    rows, total: { amount: total(rows, (r) => r.amount || 0) },
    summary: [fig('Spent', total(rows, (r) => r.amount || 0)), fig('Expenses', rows.length, 'int'), fig('Waiting for a price', rows.filter((r) => r.amount == null).length, 'int'), ...groups],
  };
}

/** The work orders, all of them or those reported between two dates, and how each stands. */
async function repairs(s, q) {
  const d = span(q);
  const only = await buildingsOf(q);
  const list = (await listWorkOrders({ from: d.from, to: d.to }, s.today)).filter((w) => only(w.building_id));
  const means = await meanings(list.flatMap((w) => [w.detail, w.resolution])); // written in Spanish: the English after it
  const both = (t) => { const m = means.get(String(t ?? '').trim()); return m ? `${t} (${m})` : t; };
  const rows = list.map((w) => ({ ref: w.ref, reported_on: w.reported_on, building: w.building, unit_no: w.unit_no || w.area, tenant: w.tenant, category: w.category, priority: w.priority[0].toUpperCase() + w.priority.slice(1), detail: both(w.detail),
    status: w.overdue ? `${WORK[w.status]}, overdue` : WORK[w.status], assigned_to: w.assigned_to, scheduled_on: w.scheduled_on, done_on: w.done_on, reported_by: w.reported_by, by: w.raised_by, resolution: both(w.resolution),
    days: ['closed', 'cancelled', 'done'].includes(w.status) ? null : s.T - dayNo(w.reported_on) }));
  const count = (...k) => list.filter((w) => k.includes(w.status)).length;
  return {
    title: 'Work orders', period: d.any ? `reported ${says(d)}` : '',
    columns: [col('ref', 'Work order'), col('reported_on', 'Reported', 'date'), col('building', 'Building'), col('unit_no', 'Unit'), col('tenant', 'Tenant'), col('category', 'Category'), col('priority', 'Priority'), col('detail', 'What is wrong'),
      col('status', 'Status'), col('assigned_to', 'Assigned to'), col('scheduled_on', 'Scheduled', 'date'), col('done_on', 'Done', 'date'), col('days', 'Days open', 'int'),
      more('resolution', 'What was done'), more('reported_by', 'Reported by'), more('by', 'Raised by')],
    rows, total: {},
    summary: [fig('Work orders', rows.length, 'int'), fig('Open', count('open'), 'int'), fig('Being worked on', count('assigned', 'in_progress'), 'int'), fig('Done', count('done', 'closed'), 'int'), fig('Overdue', list.filter((w) => w.overdue).length, 'int')],
  };
}

export const REPORTS = { daily, 'rent-roll': rentRoll, delinquency, aging, former, collections, expiring, vacancy, statement, expenses, 'work-orders': repairs };
/** Those that tell of another screen: only for who has that screen too. */
const ALSO = { expenses: 'accounts', 'work-orders': 'workorders' };
/** Those that can be drawn as it all stood on an earlier day. */
const AS_OF = ['rent-roll', 'delinquency', 'aging', 'former', 'vacancy'];

/** One report, for one property (?place_id=, placeScope in buildingAccess.js), one company, one building, or everything (the statement is one tenant, everywhere). */
export async function report(name, q = {}, today = todayHere()) {
  const make = REPORTS[name];
  if (!make) throw bad('No such report', 404);
  const as_of = AS_OF.includes(name) && isDate(q.as_of || '') && q.as_of !== today ? q.as_of : undefined;
  if (as_of > today) throw bad('That day has not happened yet.');
  const s = await snapshot(name === 'statement' ? {} : { company_id: q.company_id, building_id: q.building_id, as_of }, today);
  const out = await make(s, q);
  const scope = name === 'statement' ? out.tenant
    : q.building_id ? s.list.map((b) => `${b.name}, ${b.company}`).join('')
      : [myLimit()?.place, q.company_id && s.list[0]?.company].filter(Boolean).join(', ') || (q.company_id ? '' : 'All companies');
  return { name, generated: s.today, currency: region().currency, subtitle: [scope, out.period].filter(Boolean).join(' · '), ...out };
}

export const reportRoutes = Router();
reportRoutes.get('/:name', async (req, res, next) => {
  try {
    const also = ALSO[req.params.name];
    if (also && !isMaster(req.user) && !(await userModules(req.user)).includes(also)) return res.status(403).json({ error: 'Not allowed' });
    res.json(await report(req.params.name, req.query));
  } catch (e) { next(e); }
});
