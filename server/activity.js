import { Router } from 'express';
import { db } from './db.js';
import { cash, region } from './leasingRegion.js';
import { myLimit, myTenants, onlyMine } from './buildingAccess.js';
import { DATES } from './calendar.js';

// The activity log, read back in words: who changed what, and when, with each changed field
// old → new. What is written down, and how, is in server/activityCapture.js.
//
// LABELS names a table and its fields the way a person says them. A table without a line
// here still shows, its name tidied ("lease_work_orders" → "Work orders"), so a new feature
// is never hidden for want of a label; adding one just reads better.

const MONEY = new Set(['amount', 'rent_amount', 'rent_amount_2','security_deposit', 'deposit', 'late_fee', 'balance', 'credit', 'total', 'price', 'cost']);
const SKIP_FIELDS = new Set(['id', 'created_at', 'updated_at']);
const NOT_SHOWN = new Set(['later_lines']); // the app's own note of the accounts an expense waits with; its lines are logged when the price comes

export const LABELS = {
  lease_payments: { name: 'Payment', about: (r) => [r.amount != null && cash(r.amount), r.received_on && `received ${r.received_on}`, r.method].filter(Boolean).join(', '),
    fields: { received_on: 'Received on', recorded_by: 'Recorded by', installment_id: 'Charge' } },
  lease_installments: { name: 'Charge', about: (r) => [r.label || 'Rent', r.due_date && `due ${r.due_date}`, r.amount != null && cash(r.amount)].filter(Boolean).join(', '),
    fields: { due_date: 'Due on' } },
  lease_bookings: { name: 'Lease', about: (r) => [r.start_date && r.end_date && `${r.start_date} to ${r.end_date}`, r.status].filter(Boolean).join(', '),
    fields: { rent_amount: 'Rent', rent_amount_2: 'Rent (HUD/Agency)', rent_lines: 'Rent lines', shown_rent: 'Rent amount (shown on the lease)', security_deposit: 'Deposit', start_date: 'Starts', end_date: 'Ends', referred_by: 'Referred by (tenant)' } },
  lease_tenants: { name: 'Tenant', about: (r) => r.full_name, fields: { full_name: 'Name', texts_ok: 'Agreed to texts' } },
  lease_events: { name: 'Lease history', about: (r) => r.detail },
  lease_documents: { name: 'Lease document', about: (r) => r.file_name },
  lease_services: { name: 'Building service', about: (r) => r.name },
  lease_sources: { name: 'Tenant source', about: (r) => r.name },
  lease_prospects: { name: 'Prospect', about: (r) => [r.full_name, r.status].filter(Boolean).join(', '),
    fields: { waitlist_at: 'On the waitlist since', texts_ok: 'Agreed to texts', told_at: 'Told a unit is open', told_unit_id: 'Told about unit', told_how: 'Told by', offers_ok: 'Agreed to offers by text', agreed: 'Agreed on the website', asked_at: 'Last message', asked_what: 'Last message about', asked_how: 'Last message by', follow_up: 'Follow up on', move_in_date: 'Move-in wanted', lost_reason: 'Why lost', booking_id: 'Lease' } },
  lease_signings: { name: 'Lease signing', about: (r) => [r.tenant_name, r.status].filter(Boolean).join(', '),
    fields: { signed_name: 'Signed as', signed_at: 'Signed at', signed_ip: 'Signed from', signed_doc_id: 'Signed copy', viewed_at: 'Opened at', expires_at: 'Link works until', completed_at: 'Everyone signed at' } },
  lease_signers: { name: 'Lease signing', about: (r) => [r.name, r.signed_at ? 'signed' : 'to sign'].filter(Boolean).join(', '),
    fields: { signed_name: 'Signed as', signed_at: 'Signed at', signed_ip: 'Signed from', viewed_at: 'Opened at' } },
  lease_applications: { name: 'Rental application', about: (r) => [r.full_name, r.status].filter(Boolean).join(', '),
    fields: { answers_enc: 'Answers', office: 'Office notes', prospect_id: 'Prospect', screening_order: 'Background check', screening_checks: 'Check results', amrent: 'AmRent results' } },
  lease_application_files: { name: 'Application file', about: (r) => r.file_name },
  lease_settings: { name: 'Setting', about: (r) => r.key },
  portal_accounts: { name: 'Tenant portal account', about: (r) => [r.email, r.status].filter(Boolean).join(', '), fields: { texts_ok: 'Texts welcome', invite_expires: 'Invite works until' } },
  portal_announcements: { name: 'Tenant notice', about: (r) => r.title, fields: { until: 'Shown until', booking_id: 'Lease', building_id: 'Building' } },
  portal_requests: { name: 'Tenant request', about: (r) => [r.subject, r.status].filter(Boolean).join(', '), fields: { move_out_date: 'Moving out on', staff_unread: 'New for the office', tenant_unread: 'New for the tenant' } },
  portal_request_messages: { name: 'Tenant request message', about: (r) => (r.from_tenant ? 'From the tenant' : 'From the office') },
  portal_insurance: { name: 'Renters insurance', about: (r) => [r.provider, r.policy_no].filter(Boolean).join(', '), fields: { expires_on: 'Ends on', policy_no: 'Policy no.' } },
  sms_batches: { name: 'Bulk text', about: (r) => [r.label, r.count != null && `${r.count} people`].filter(Boolean).join(', '), fields: { body: 'Text', audience: 'Sent to', send_at: 'Send at' } },
  sms_templates: { name: 'Text template', about: (r) => r.name },
  sms_optouts: { name: 'Text opt-out', about: (r) => [r.phone, r.note].filter(Boolean).join(', ') },
  lease_tenant_log: { name: 'Tenant complaint', about: (r) => r.detail },
  lease_tenant_notices: { name: 'Tenant notice' },
  lease_work_orders: { name: 'Work order', about: (r) => r.title || r.category },
  lease_work_order_events: { name: 'Work order update', about: (r) => r.detail || r.kind },
  lease_work_order_materials: { name: 'Material request', about: (r) => r.name },
  lease_archive: { name: 'Archived lease', about: (r) => [r.tenant_name, r.start_date && r.end_date && `${r.start_date} to ${r.end_date}`].filter(Boolean).join(', '),
    fields: { tenant_name: 'Tenant', ended_how: 'How it ended', unpaid_at_end: 'Unpaid at end' } },
  lease_archive_payments: { name: 'Archived payment', about: (r) => [r.received_on, r.amount].filter(Boolean).join(', '), fields: { received_on: 'Received on' } },
  lease_archive_work_orders: { name: 'Archived work order', about: (r) => r.detail, fields: { reported_on: 'Reported on', done_on: 'Done on' } },
  lease_archive_files: { name: 'Archived file', about: (r) => r.title || r.file_name },
  bonus_sheets: { name: 'Bonus sheet', about: (r) => [r.month, r.status].filter(Boolean).join(', '), fields: { sent_at: 'Sent at', decided_at: 'Answered at', paid_on: 'Paid on', kept: 'As approved', place_id: 'Property' } },
  bonus_lines: { name: 'Bonus line', about: (r) => r.kind, fields: { counted: 'Counted by the admin' } },
  calendar_notes: { name: 'Calendar note', about: (r) => [DATES[r.kind], r.title, r.on_date].filter(Boolean).join(', '), fields: { kind: 'What it is', on_date: 'Day', at_time: 'Time', done_at: 'Done at', place_id: 'Property' } },
  airbnb_units: { name: 'Airbnb unit', about: (r) => r.name, fields: { name: 'Name on Airbnb', cleaner: 'Usual cleaner', on_since: 'Airbnb since', off_on: 'Changed to long-term', held: 'Taken until marked back', held_who: 'Who has it', held_note: 'Note', held_on: 'Taken since', share_token: 'Calendar link' } },
  airbnb_cleanings: { name: 'Airbnb cleaning', about: (r) => r.why, fields: { due_on: 'Guest leaves', dirty_at: 'To clean from', started_at: 'Started at', cleaned_at: 'Cleaned at', cleaner: 'Cleaned by' } },
  unit_rents: { name: 'Usual rent', about: (r) => r.rent, fields: { rent: 'Rent a month', updated_by: 'Set by', updated_at: 'Set at' } },
  rent_rules: { name: 'Price rules', fields: { lease: 'For the lease length', credit: 'For the credit score', place_id: 'Property', updated_by: 'Set by', updated_at: 'Set at' } },
  rent_offers: { name: 'Price for a person', about: (r) => r.rent, fields: { usual: 'Usual rent', lease_change: 'For the lease length', credit_change: 'For the credit score', suggested: 'By the rules', rent: 'Their rent', reason: 'Why', credit_raised: 'Credit made it higher', notice_sent_on: 'Notice sent on' } },
  stay_links: { name: 'Airbnb / Vrbo link', about: (r) => r.site, fields: { last_run_at: 'Read at', last_ok_at: 'Last worked at', last_error: 'Problem' } },
  office_mailboxes: { name: 'Office email', about: (r) => r.email, fields: { sends: 'Emails go out from it', reads: 'Booking emails are read', found: 'Bookings found', last_error: 'Problem', place_id: 'Property' } },
  stays: { name: 'Online stay', about: (r) => [r.site, r.start_date && r.end_date && `${r.start_date} to ${r.end_date}`].filter(Boolean).join(', '), fields: { start_date: 'Arrives', end_date: 'Leaves', gone_at: 'Cancelled at', blocked: 'Closed nights' } },
  prop_companies: { name: 'Company', about: (r) => r.name },
  prop_places: { name: 'Property', about: (r) => r.name },
  prop_buildings: { name: 'Building', about: (r) => r.name },
  prop_units: { name: 'Unit', about: (r) => r.unit_no && `Unit ${r.unit_no}`, fields: { unit_no: 'Unit no.' } },
  prop_inspections: { name: 'Inspection', about: (r) => r.kind },
  prop_documents: { name: 'Property document', about: (r) => r.title || r.file_name },
  users: { name: 'Person', about: (r) => r.name },
  module_access: { name: 'Module access', about: (r) => r.module },
  action_access: { name: 'Action access', about: (r) => r.action },
  building_limits: { name: 'Property access', about: (r) => `${(r.building_ids || []).length} propert${(r.building_ids || []).length === 1 ? 'y' : 'ies'}`, fields: { building_ids: 'Properties', whole: 'Records with no property' } },
  qb_connection: { name: 'QuickBooks connection', about: (r) => (r.enabled ? 'on' : 'off'),
    fields: { enabled: 'On', company_file: 'Company file' } },
  qb_settings: { name: 'QuickBooks setting', about: (r) => r.key },
  expenses: { name: 'Expense', about: (r) => [r.vendor_name, r.paid_on && `paid ${r.paid_on}`, r.ref_no].filter(Boolean).join(', '),
    fields: { paid_on: 'Paid on', vendor_name: 'Vendor', pay_from: 'Paid from', ref_no: 'Check no.', place_id: 'Property' } },
  expense_lines: { name: 'Expense line', about: (r) => r.amount != null && cash(r.amount), fields: { account_list_id: 'Account' } },
  expense_repeats: { name: 'Repeating bill', about: (r) => [r.vendor_name, r.amount != null && cash(r.amount), r.day && `on day ${r.day}`].filter(Boolean).join(', ') },
  zego_payouts: { name: 'Zego payout', about: (r) => [r.paid_on && `paid ${r.paid_on}`, r.total != null && cash(r.total)].filter(Boolean).join(', ') },
  zego_transactions: { name: 'Zego payment', about: (r) => [r.resident, r.amount != null && cash(r.amount), r.trans_no && `Trans # ${r.trans_no}`].filter(Boolean).join(', '),
    fields: { booking_id: 'Lease', init_date: 'Paid on' } },
  zego_names: { name: 'Zego name', about: (r) => r.name_key },
  zego_mailbox: { name: 'Zego Gmail', about: (r) => [r.email, r.auto === false ? 'weekly sync off' : 'weekly sync on'].filter(Boolean).join(', '),
    fields: { email: 'Gmail', sender: 'From', auto: 'Weekly sync' } },
  todos: { name: 'To-do', about: (r) => r.text },
  routines: { name: 'Routine', about: (r) => r.title || r.text },
  conversations: { name: 'Chat', about: (r) => r.title },
  reply_reports: { name: 'Reported answer', about: (r) => r.note || r.reply, fields: { note: 'What is wrong', reply: 'The answer' } },
  messages: { name: 'Chat message', about: (r) => r.content, fields: { content: 'Text' } },
  dm_messages: { name: 'Staff message', about: (r) => r.body, fields: { body: 'Text' } },
  email_drafts: { name: 'Email draft', about: (r) => r.subject },
  agents: { name: 'Agent', about: (r) => r.name },
  documents: { name: 'File', about: (r) => r.name },
  memories: { name: 'Memory', about: (r) => r.content },
  meetings: { name: 'Meeting', about: (r) => r.title },
};

const tidy = (s) => { const t = String(s).replace(/^(lease|prop)_/, '').replace(/_id$/, '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
export const kindName = (table) => LABELS[table]?.name || tidy(table);
const fieldName = (table, col) => LABELS[table]?.fields?.[col] || tidy(col);

function show(col, v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (MONEY.has(col) && !Number.isNaN(Number(v))) return cash(v);
  if (/_at$/.test(col) && Number(v) > 1e9) return when(new Date(Number(v) * 1000));
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function when(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: region().timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Which unit and tenant a row is about, through its lease where it has one; null when it has none or they are gone. */
async function where(r, seen) {
  const key = `${r.installment_id}|${r.booking_id}|${r.unit_id}|${r.tenant_id}`;
  if (seen.has(key)) return seen.get(key);
  let { booking_id: bookingId, unit_id: unitId, tenant_id: tenantId } = r;
  if (r.installment_id && !bookingId) bookingId = (await db.prepare('SELECT booking_id FROM lease_installments WHERE id = ?').get(r.installment_id))?.booking_id;
  if (bookingId && (!unitId || !tenantId)) {
    const b = await db.prepare('SELECT unit_id, tenant_id FROM lease_bookings WHERE id = ?').get(bookingId);
    unitId ??= b?.unit_id; tenantId ??= b?.tenant_id;
  }
  const unit = unitId && await db.prepare('SELECT u.unit_no, b.name AS building FROM prop_units u JOIN prop_buildings b ON b.id = u.building_id WHERE u.id = ?').get(unitId);
  const tenant = tenantId && await db.prepare('SELECT full_name FROM lease_tenants WHERE id = ?').get(tenantId);
  const out = [unit && `Unit ${unit.unit_no} (${unit.building})`, tenant?.full_name].filter(Boolean).join(' · ') || null;
  seen.set(key, out);
  return out;
}

async function entry(row, seen) {
  const r = row.new || row.old || {};
  const cols = row.action === 'update' ? row.changed || [] : Object.keys(r).filter((c) => !SKIP_FIELDS.has(c));
  const changes = cols.filter((c) => !NOT_SHOWN.has(c)).map((c) => ({ field: fieldName(row.table_name, c), from: show(c, row.old?.[c]), to: show(c, row.new?.[c]) }))
    .filter((c) => c.from !== null || c.to !== null);
  const own = LABELS[row.table_name]?.about?.(r) || null;
  const place = row.table_name === 'prop_units' ? null : await where(r, seen);
  return {
    id: row.id, at: row.at, when: when(new Date(row.at)), who: row.actor_name || (row.actor_user_id ? `Person #${row.actor_user_id}` : 'System'),
    via: row.via, kind: kindName(row.table_name), table: row.table_name, row_id: row.row_id, action: row.action,
    about: [own && String(own).slice(0, 120), place].filter(Boolean).join(' — ') || null, changes,
  };
}

const like = (q) => `%${String(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The tables a kind names: "payment", "Payments", "lease_payments" or part of a label. */
function tablesFor(kind) {
  const k = String(kind).trim().toLowerCase().replace(/s$/, '');
  const hits = Object.entries(LABELS).filter(([t, l]) => t === kind || l.name.toLowerCase() === k || l.name.toLowerCase().includes(k)).map(([t]) => t);
  return hits.length ? hits : [String(kind).trim()];
}

// ---------- whose property an entry is about ----------

// The building of a logged row, from the ids in it: its own, else through what it belongs to.
// A row with none of these (a person, a setting, a chat) is about no property.
const ID = (j, f) => `CASE WHEN ${j} ->> '${f}' ~ '^[0-9]{1,9}$' THEN (${j} ->> '${f}')::int END`;
const OF_UNIT = 'JOIN prop_units u ON u.id =';
const buildingOf = (j) => `coalesce(
  CASE WHEN table_name = 'prop_buildings' THEN ${ID(j, 'id')} END,
  ${ID(j, 'building_id')},
  (SELECT u.building_id FROM prop_units u WHERE u.id = ${ID(j, 'unit_id')}),
  (SELECT u.building_id FROM lease_bookings b ${OF_UNIT} b.unit_id WHERE b.id = ${ID(j, 'booking_id')}),
  (SELECT u.building_id FROM lease_installments i JOIN lease_bookings b ON b.id = i.booking_id ${OF_UNIT} b.unit_id WHERE i.id = ${ID(j, 'installment_id')}),
  (SELECT coalesce(u.building_id, w.building_id) FROM lease_work_orders w LEFT JOIN prop_units u ON u.id = w.unit_id WHERE w.id = ${ID(j, 'work_order_id')}),
  (SELECT u.building_id FROM prop_inspections n ${OF_UNIT} n.unit_id WHERE n.id = ${ID(j, 'inspection_id')}),
  (SELECT u.building_id FROM lease_archive a ${OF_UNIT} a.unit_id WHERE a.id = ${ID(j, 'archive_id')}),
  (SELECT a.building_id FROM lease_applications a WHERE a.id = ${ID(j, 'application_id')}),
  (SELECT p.building_id FROM lease_prospects p WHERE p.id = ${ID(j, 'prospect_id')}),
  (SELECT e.building_id FROM expenses e WHERE e.id = ${ID(j, 'expense_id')}))`;
const tenantOf = (j) => `coalesce(CASE WHEN table_name = 'lease_tenants' THEN ${ID(j, 'id')} END, ${ID(j, 'tenant_id')},
  (SELECT q.tenant_id FROM portal_requests q WHERE q.id = ${ID(j, 'request_id')}), (SELECT g.tenant_id FROM lease_tenant_log g WHERE g.id = ${ID(j, 'log_id')}))`;

/**
 * For somebody limited to some properties: what is about those, before the change and after it, and what
 * they did themselves that is about no property. Nothing else of the app's log is theirs to read.
 */
function theirEntries() {
  const limit = myLimit();
  if (!limit) return null;
  const tenant = myTenants('t', limit);
  const side = (j) => {
    const [b, t] = [buildingOf(j), tenantOf(j)];
    return { sql: `(${j} IS NULL OR CASE WHEN ${b} IS NOT NULL THEN ${b} = ANY(?::int[])
      WHEN ${t} IS NOT NULL THEN EXISTS (SELECT 1 FROM lease_tenants t WHERE t.id = ${t} AND ${tenant.sql})
      ELSE actor_user_id = ?::int END)`, args: [limit.ids, ...tenant.args, limit.user_id] };
  };
  const [was, is] = [side('old'), side('new')];
  return { sql: `(${was.sql} AND ${is.sql})`, args: [...was.args, ...is.args] };
}

/** The log, newest first, in words. Leaves out what the system did unless `system` is set. */
export async function listActivity(f = {}) {
  const where_ = [];
  const args = [];
  const tz = region().timezone;
  if (f.userId) { where_.push('actor_user_id = ?'); args.push(Number(f.userId)); }
  if (f.person) { where_.push('actor_name ILIKE ?'); args.push(like(f.person)); }
  if (f.kind) { const t = tablesFor(f.kind); where_.push(`table_name IN (${t.map(() => '?').join(', ')})`); args.push(...t); }
  if (f.action) { where_.push('action = ?'); args.push({ added: 'insert', changed: 'update', deleted: 'delete' }[f.action] || f.action); }
  if (f.text) { where_.push('(old::text ILIKE ? OR new::text ILIKE ?)'); args.push(like(f.text), like(f.text)); }
  if (f.from) { where_.push('at >= (?::date)::timestamp AT TIME ZONE ?'); args.push(f.from, tz); }
  if (f.to) { where_.push('at < (?::date + 1)::timestamp AT TIME ZONE ?'); args.push(f.to, tz); }
  if (!f.system || f.system === '0' || f.system === 'false') where_.push("via <> 'system'");
  if (f.before) { where_.push('id < ?'); args.push(Number(f.before)); }
  const theirs = theirEntries();
  if (theirs) { where_.push(theirs.sql); args.push(...theirs.args); }
  const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 500);
  const rows = await db.prepare(`SELECT * FROM activity_log ${where_.length ? `WHERE ${where_.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${limit}`).all(...args);
  const seen = new Map();
  const out = [];
  for (const row of rows) out.push(await entry(row, seen));
  return out;
}

/** The kinds of record in the log so far, for the screen's filter. */
export async function activityKinds() {
  const rows = await db.prepare('SELECT DISTINCT table_name FROM activity_log').all();
  return rows.map((r) => ({ key: r.table_name, label: kindName(r.table_name) })).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * How much a person collected: the payments they recorded with the money received in the
 * range (from the payments themselves, so it matches the Leasing screens and reaches back
 * before the log began), and, from the log, any of their payments since deleted or changed.
 */
export async function collected({ person, from, to }) {
  const people = await db.prepare('SELECT id, name FROM users WHERE name ILIKE ? ORDER BY name').all(like(person || ''));
  if (!person || !people.length) throw Object.assign(new Error(`Nobody called "${person || ''}" was found.`), { status: 404 });
  if (people.length > 1 && !people.some((p) => p.name.toLowerCase() === String(person).toLowerCase())) {
    throw Object.assign(new Error(`More than one person matches "${person}": ${people.map((p) => p.name).join(', ')}. Say which.`), { status: 400 });
  }
  const who = people.find((p) => p.name.toLowerCase() === String(person).toLowerCase()) || people[0];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: region().timezone }).format(new Date());
  const start = from || `${today.slice(0, 8)}01`;
  const end = to || today;
  const mine = onlyMine('u.building_id'); // for somebody limited: what was collected at their own properties
  const paid = await db.prepare(`SELECT p.amount, to_char(p.received_on, 'YYYY-MM-DD') AS received_on, p.method, p.installment_id
    FROM lease_payments p${mine ? ' JOIN lease_installments i ON i.id = p.installment_id JOIN lease_bookings b ON b.id = i.booking_id JOIN prop_units u ON u.id = b.unit_id' : ''}
    WHERE p.recorded_by = ? AND p.received_on BETWEEN ?::date AND ?::date${mine ? ` AND ${mine.sql}` : ''} ORDER BY p.received_on, p.id`).all(who.id, start, end, ...(mine?.args || []));
  const total = paid.reduce((s, p) => s + Number(p.amount), 0);
  // their payments that are gone or were changed since: whoever did it
  const ids = await db.prepare(`SELECT DISTINCT row_id FROM activity_log WHERE table_name = 'lease_payments' AND action = 'insert' AND actor_user_id = ?
    UNION SELECT DISTINCT row_id FROM activity_log WHERE table_name = 'lease_payments' AND (old ->> 'recorded_by')::int = ?`).all(who.id, who.id);
  const later = ids.length ? await listActivity({ kind: 'lease_payments', system: true, limit: 500 })
    .then((all) => all.filter((e) => e.action !== 'insert' && ids.some((i) => i.row_id === e.row_id))) : [];
  return { person: who.name, from: start, to: end, currency: region().currency, total, total_text: cash(total), count: paid.length, payments: paid, changed_or_deleted: later };
}

// ---------- routes ----------

export const activityRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Who may read it is the module gate's job (server/modules.js, 'activity'); nobody may change it.
activityRoutes.get('/', wrap(async (req, res) => {
  res.json({ entries: await listActivity(req.query), kinds: await activityKinds() });
}));
