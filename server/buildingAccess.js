import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { db, tx } from './db.js';
import { isMaster } from './access.js';

// Whose properties a person works with. Modules say which screens they have and actions what
// they may change there; this says whose records those screens show. A person with a row in
// building_limits sees their own buildings and nothing of any other: leases, tenants, work
// orders, money, reports, and what Riley can look up for them. No row, no limit. The master
// is never limited. A building added later is nobody's until it is ticked for them.
//
// It is held in three places, so that a screen nobody thought of is closed, not open:
//   1. buildingContext puts the person's limit beside the request. The functions that make a
//      list read it with myLimit(), so Riley's tools, which call the same functions, obey it too.
//   2. buildingGate looks at every request that names a record (its address, or an id sent
//      with it) and answers "not found" when the record is another property's.
//   3. A route with no line in ROUTES is refused to a limited person. A new one under
//      /leasing, /properties, /accounts or /activity needs its line there (tests/building-access.test.js).
//
// `whole`: a record with no property chosen (a bill for the whole place, a prospect wanting
// any unit) is nobody's in particular. They see it when they added it, or when this is on and
// the app holds no property but theirs: from the day there is another, it may be about that one.
//
// A new account is limited to what is picked when it is made, and to nothing when nothing is.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// ---------- who is limited, and to what ----------

/** The accounts that do the work orders (users.job): each sees only the ones given to it. */
export const CREW_JOBS = ['maintenance', 'cleaner'];

// Whether there is no property but theirs: every building is theirs, or part of a property they work at.
const ALONE = `NOT EXISTS (SELECT 1 FROM prop_buildings o WHERE NOT (o.id = ANY(l.building_ids))
  AND NOT EXISTS (SELECT 1 FROM prop_buildings h WHERE h.id = ANY(l.building_ids) AND h.place_id = o.place_id))`;

/**
 * { user_id, ids, whole } for a limited person; null for the master and everyone with no limit. A maintenance or a
 * cleaner's account (users.job) is limited whatever is ticked, and `crew` besides: it sees only the work orders given to it.
 */
export async function limitOf(user) {
  if (!user || isMaster(user)) return null;
  const r = await db.prepare(`SELECT u.job, l.building_ids, l.whole AND ${ALONE} AS whole FROM users u LEFT JOIN building_limits l ON l.user_id = u.id WHERE u.id = ?`).get(user.id);
  if (CREW_JOBS.includes(r?.job)) {
    const ids = r.building_ids || (await db.prepare('SELECT id FROM prop_buildings ORDER BY id').all()).map((b) => b.id);
    return { user_id: user.id, ids, whole: false, crew: true, job: r.job };
  }
  return r?.building_ids ? { user_id: user.id, ids: r.building_ids, whole: r.whole } : null;
}

/** The limits of everyone who has one, by user id: for a notice that goes to several people. */
export async function allLimits() {
  const rows = await db.prepare(`SELECT l.user_id, l.building_ids, l.whole AND ${ALONE} AS whole FROM building_limits l JOIN users u ON u.id = l.user_id WHERE u.role IS DISTINCT FROM 'master'`).all();
  return new Map(rows.map((r) => [r.user_id, { user_id: r.user_id, ids: r.building_ids, whole: r.whole }]));
}

const limits = new AsyncLocalStorage();
export const withLimit = (limit, fn) => limits.run(limit, fn);
/** The limit of the person whose request this is; undefined or null when there is none. */
export const myLimit = () => limits.getStore();

/** Whose own records with no building count as theirs: nobody's when only what is at one property was asked for. */
const ownBy = (limit) => (limit.only ? null : limit.user_id);

/**
 * Whether a record of this building is theirs to see. `by`: who added it, which counts only when it has no building. `of`:
 * the buildings of the property it is about, when it is about a whole one (an expense, a note on the calendar).
 */
export function sees(limit, buildingId, by = null, of = null) {
  if (!limit) return true;
  if (buildingId == null && of?.length) return of.some((b) => limit.ids.includes(Number(b)));
  return buildingId == null ? limit.whole || (by != null && by === ownBy(limit)) : limit.ids.includes(Number(buildingId));
}

/**
 * The same as a condition for a list: { sql, args }, or null when there is no limit.
 * `building` is the column with the building; `by` the one with who added it, for a list
 * whose records may have no building.
 */
export function onlyMine(building, by = null, limit = myLimit(), place = null) {
  if (!limit) return null;
  if (place) {
    return { sql: `(${building} = ANY(?::int[]) OR (${building} IS NULL AND CASE WHEN ${place} IS NULL THEN ?::boolean OR ${by} = ?::int
      ELSE ${place} IN (SELECT pb.place_id FROM prop_buildings pb WHERE pb.id = ANY(?::int[])) END))`, args: [limit.ids, limit.whole, ownBy(limit), limit.ids] };
  }
  if (!by) return { sql: `${building} = ANY(?::int[])`, args: [limit.ids] };
  return { sql: `(${building} = ANY(?::int[]) OR (${building} IS NULL AND (?::boolean OR ${by} = ?::int)))`, args: [limit.ids, limit.whole, ownBy(limit)] };
}

// Every stay of every tenant, the old Rent Manager ones too.
const STAYS = `(SELECT s.tenant_id, su.building_id FROM (SELECT tenant_id, unit_id FROM lease_bookings UNION ALL SELECT tenant_id, unit_id FROM lease_archive) s JOIN prop_units su ON su.id = s.unit_id)`;

/** A tenant has no building of their own: they are whose they have stayed with. One with no lease yet counts as having no building. */
export function myTenants(t, limit = myLimit()) {
  if (!limit) return null;
  return {
    sql: `(EXISTS (SELECT 1 FROM ${STAYS} st WHERE st.tenant_id = ${t}.id AND st.building_id = ANY(?::int[]))
      OR ((?::boolean OR ${t}.created_by = ?::int) AND NOT EXISTS (SELECT 1 FROM ${STAYS} st WHERE st.tenant_id = ${t}.id)))`,
    args: [limit.ids, limit.whole, limit.user_id],
  };
}

/**
 * A tenant's portal account is their landlord's of today: theirs when the tenant lives with them now,
 * or lived with them last and lives nowhere else. `today` as YYYY-MM-DD.
 */
export function myPortalTenants(t, today, limit = myLimit()) {
  if (!limit) return null;
  const mine = myTenants(t, limit);
  const now = (which) => `EXISTS (SELECT 1 FROM lease_bookings nb JOIN prop_units nu ON nu.id = nb.unit_id
    WHERE nb.tenant_id = ${t}.id AND nb.status = 'confirmed' AND nb.end_date >= ?::date AND ${which})`;
  return { sql: `(${now('nu.building_id = ANY(?::int[])')} OR (${mine.sql} AND NOT ${now('true')}))`, args: [today, limit.ids, ...mine.args, today] };
}

// A number's last ten digits: how it is told whose it is, however it was typed.
const TEN = (col) => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;

/** The numbers (last ten digits) of the people this person works with, and those that are only other properties'. */
async function numbers(limit) {
  const [t, p, a] = [myTenants('t', limit), onlyMine('p.building_id', 'p.created_by', limit), onlyMine('a.building_id', 'NULL::int', limit)];
  const rows = await db.prepare(`SELECT ${TEN('t.phone')} AS n, ${t.sql} AS mine FROM lease_tenants t
    UNION ALL SELECT ${TEN('p.phone')}, ${p.sql} FROM lease_prospects p
    UNION ALL SELECT ${TEN('a.phone')}, ${a.sql} FROM lease_applications a`).all(...t.args, ...p.args, ...a.args);
  const known = rows.filter((r) => r.n.length === 10);
  const mine = new Set(known.filter((r) => r.mine).map((r) => r.n));
  return { mine, other: new Set(known.filter((r) => !r.mine && !mine.has(r.n)).map((r) => r.n)) };
}

/** Whose a phone number is, for a limited person: 'mine', 'other' (another property's person), or 'nobody' here. No limit: 'mine'. */
export async function whoseNumber(phone, limit = myLimit()) {
  if (!limit) return 'mine';
  const n = String(phone ?? '').replace(/\D/g, '').slice(-10);
  const { mine, other } = await numbers(limit);
  return mine.has(n) ? 'mine' : other.has(n) ? 'other' : 'nobody';
}

/**
 * A text message is whose its lease, tenant, prospect or applicant is. One with nobody on it is whose its
 * number is now; a number that is nobody's here is the property's whose number it wrote to or was written from, else it is
 * seen as anything without a property is, and by whoever wrote to it.
 */
export async function myTexts(m, limit = myLimit()) {
  if (!limit) return null;
  const { mine, other } = await numbers(limit);
  const [t, p, a] = [myTenants('mt', limit), onlyMine('mp.building_id', 'mp.created_by', limit), onlyMine('ma.building_id', 'NULL::int', limit)];
  return {
    sql: `coalesce(CASE
      WHEN ${m}.booking_id IS NOT NULL THEN EXISTS (SELECT 1 FROM lease_bookings mb JOIN prop_units mu ON mu.id = mb.unit_id WHERE mb.id = ${m}.booking_id AND mu.building_id = ANY(?::int[]))
      WHEN ${m}.tenant_id IS NOT NULL THEN EXISTS (SELECT 1 FROM lease_tenants mt WHERE mt.id = ${m}.tenant_id AND ${t.sql})
      WHEN ${m}.prospect_id IS NOT NULL THEN EXISTS (SELECT 1 FROM lease_prospects mp WHERE mp.id = ${m}.prospect_id AND ${p.sql})
      WHEN ${m}.application_id IS NOT NULL THEN EXISTS (SELECT 1 FROM lease_applications ma WHERE ma.id = ${m}.application_id AND ${a.sql})
      WHEN ${TEN(`${m}.phone`)} = ANY(?::text[]) THEN true
      WHEN ${TEN(`${m}.phone`)} = ANY(?::text[]) THEN false
      WHEN ${m}.place_id IS NOT NULL AND EXISTS (SELECT 1 FROM prop_buildings pb WHERE pb.place_id = ${m}.place_id AND pb.id = ANY(?::int[])) THEN true
      ELSE (${m}.place_id IS NULL AND ?::boolean) OR EXISTS (SELECT 1 FROM sms_messages ms WHERE ms.phone = ${m}.phone AND ms.created_by = ?::int)
    END, false)`,
    args: [limit.ids, ...t.args, ...p.args, ...a.args, [...mine], [...other], limit.ids, limit.whole, limit.user_id],
  };
}

/** A bulk send is theirs when they sent it, or when everyone it went to is theirs. */
export async function myBatches(s, limit = myLimit()) {
  if (!limit) return null;
  const m = await myTexts('bm', limit);
  return { sql: `(${s}.created_by = ?::int OR (EXISTS (SELECT 1 FROM sms_messages bm WHERE bm.batch_id = ${s}.id) AND NOT EXISTS (SELECT 1 FROM sms_messages bm WHERE bm.batch_id = ${s}.id AND NOT ${m.sql})))`,
    args: [limit.user_id, ...m.args] };
}

// ---------- one record ----------

// Where each kind of record is: its building, and who added it when it may have none.
const UNIT = 'JOIN prop_units u ON u.id =';
const LEASE = `JOIN lease_bookings b ON b.id =`;
const ARCHIVE = `JOIN lease_archive a ON a.id = x.archive_id ${UNIT} a.unit_id`;
/** The buildings of the property a record is about when it is about a whole one: for sees(). */
export const OF_PLACE = (x) => `(SELECT array_agg(pb.id) FROM prop_buildings pb WHERE pb.place_id = ${x}.place_id) AS of_place`;
const WHERE = {
  building: 'SELECT x.id AS building_id FROM prop_buildings x WHERE x.id = ?',
  unit: 'SELECT x.building_id FROM prop_units x WHERE x.id = ?',
  unitphoto: `SELECT u.building_id FROM prop_unit_photos x ${UNIT} x.unit_id WHERE x.id = ?`,
  booking: `SELECT u.building_id FROM lease_bookings x ${UNIT} x.unit_id WHERE x.id = ?`,
  installment: `SELECT u.building_id FROM lease_installments x ${LEASE} x.booking_id ${UNIT} b.unit_id WHERE x.id = ?`,
  payment: `SELECT u.building_id FROM lease_payments x JOIN lease_installments i ON i.id = x.installment_id ${LEASE} i.booking_id ${UNIT} b.unit_id WHERE x.id = ?`,
  doc: `SELECT u.building_id FROM lease_documents x ${LEASE} x.booking_id ${UNIT} b.unit_id WHERE x.id = ?`,
  inspection: `SELECT u.building_id FROM prop_inspections x ${UNIT} x.unit_id WHERE x.id = ?`,
  inspectionphoto: `SELECT u.building_id FROM prop_inspection_photos x JOIN prop_inspections i ON i.id = x.inspection_id ${UNIT} i.unit_id WHERE x.id = ?`,
  workorder: 'SELECT coalesce(u.building_id, x.building_id) AS building_id FROM lease_work_orders x LEFT JOIN prop_units u ON u.id = x.unit_id WHERE x.id = ?', // its own building when it is about no unit
  workorderfile: 'SELECT coalesce(u.building_id, w.building_id) AS building_id FROM lease_work_order_files x JOIN lease_work_orders w ON w.id = x.work_order_id LEFT JOIN prop_units u ON u.id = w.unit_id WHERE x.id = ?',
  workordermaterial: 'SELECT coalesce(u.building_id, w.building_id) AS building_id FROM lease_work_order_materials x JOIN lease_work_orders w ON w.id = x.work_order_id LEFT JOIN prop_units u ON u.id = w.unit_id WHERE x.id = ?',
  turn: `SELECT u.building_id FROM unit_turns x ${UNIT} x.unit_id WHERE x.id = ?`,
  archive: `SELECT u.building_id FROM lease_archive x ${UNIT} x.unit_id WHERE x.id = ?`,
  archivefile: `SELECT u.building_id FROM lease_archive_files x ${ARCHIVE} WHERE x.id = ?`,
  archivepayment: `SELECT u.building_id FROM lease_archive_payments x ${ARCHIVE} WHERE x.id = ?`,
  archivework: `SELECT u.building_id FROM lease_archive_work_orders x ${ARCHIVE} WHERE x.id = ?`,
  prospect: 'SELECT x.building_id, x.created_by FROM lease_prospects x WHERE x.id = ?',
  application: 'SELECT x.building_id FROM lease_applications x WHERE x.id = ?',
  applicationfile: 'SELECT a.building_id FROM lease_application_files x JOIN lease_applications a ON a.id = x.application_id WHERE x.id = ?',
  service: 'SELECT x.building_id, x.created_by FROM lease_services x WHERE x.id = ?',
  calendarnote: `SELECT x.building_id, x.created_by, ${OF_PLACE('x')} FROM calendar_notes x WHERE x.id = ?`,
  staylink: `SELECT u.building_id FROM stay_links x ${UNIT} x.unit_id WHERE x.id = ?`,
  stay: 'SELECT coalesce(u.building_id, 0) AS building_id FROM stays x LEFT JOIN prop_units u ON u.id = x.unit_id WHERE x.id = ?', // 0: no unit yet, so nobody's who is limited
  cleaning: `SELECT u.building_id FROM airbnb_cleanings x ${UNIT} x.unit_id WHERE x.id = ?`,
  expense: `SELECT x.building_id, x.created_by, ${OF_PLACE('x')} FROM expenses x WHERE x.id = ?`,
  repeat: `SELECT x.building_id, x.created_by, ${OF_PLACE('x')} FROM expense_repeats x WHERE x.id = ?`,
  // a company's own papers are every property's: only a building's or a unit's is anybody's in particular
  document: 'SELECT coalesce(x.building_id, u.building_id) AS building_id FROM prop_documents x LEFT JOIN prop_units u ON u.id = x.unit_id WHERE x.id = ? AND x.company_id IS NULL',
};
// These belong to something else: whose that is, is whose they are.
const OWNER = {
  request: ['tenant', 'SELECT x.tenant_id AS id, u.building_id FROM portal_requests x LEFT JOIN lease_bookings b ON b.id = x.booking_id LEFT JOIN prop_units u ON u.id = b.unit_id WHERE x.id = ?'],
  log: ['tenant', 'SELECT x.tenant_id AS id, u.building_id FROM lease_tenant_log x LEFT JOIN lease_bookings b ON b.id = x.booking_id LEFT JOIN prop_units u ON u.id = b.unit_id WHERE x.id = ?'],
  logfile: ['tenant', `SELECT l.tenant_id AS id, u.building_id FROM lease_tenant_log_files x JOIN lease_tenant_log l ON l.id = x.log_id
    LEFT JOIN lease_bookings b ON b.id = l.booking_id LEFT JOIN prop_units u ON u.id = b.unit_id WHERE x.id = ?`],
};

/** Whether a record is theirs. One that is not there is not theirs either. */
export async function isMine(kind, id, limit = myLimit()) {
  if (!limit) return true;
  const n = num(id);
  if (!n) return false;
  if (kind === 'tenant') {
    const mine = myTenants('t', limit);
    return !!(await db.prepare(`SELECT 1 FROM lease_tenants t WHERE t.id = ? AND ${mine.sql}`).get(n, ...mine.args));
  }
  if (kind === 'portaltenant') {
    const { todayHere } = await import('./leasingRegion.js'); // when used: it is loaded after this file
    const mine = myPortalTenants('t', todayHere(), limit);
    return !!(await db.prepare(`SELECT 1 FROM lease_tenants t WHERE t.id = ? AND ${mine.sql}`).get(n, ...mine.args));
  }
  if (kind === 'text') {
    const mine = await myTexts('m', limit);
    return !!(await db.prepare(`SELECT 1 FROM sms_messages m WHERE m.id = ? AND ${mine.sql}`).get(n, ...mine.args));
  }
  if (kind === 'batch') {
    const mine = await myBatches('s', limit);
    return !!(await db.prepare(`SELECT 1 FROM sms_batches s WHERE s.id = ? AND ${mine.sql}`).get(n, ...mine.args));
  }
  if (kind === 'site') return !!(await db.prepare('SELECT 1 FROM prop_buildings WHERE place_id = ? AND id = ANY(?::int[])').get(n, limit.ids));
  if (kind === 'company') return !!(await db.prepare('SELECT 1 FROM prop_buildings WHERE company_id = ? AND id = ANY(?::int[])').get(n, limit.ids));
  if (OWNER[kind]) {
    const [owner, sql] = OWNER[kind];
    const r = await db.prepare(sql).get(n);
    return !!r && (r.building_id == null || sees(limit, r.building_id)) && isMine(owner, r.id, limit);
  }
  const r = await db.prepare(WHERE[kind]).get(n);
  return !!r && sees(limit, r.building_id, r.created_by, r.of_place);
}

/** Stops with "not found" when a record is not theirs. Nothing to check (no id) is fine: whoever needs one says so. */
export async function mustBeMine(kind, id, message = 'Not found') {
  if (myLimit() && num(id) && !(await isMine(kind, id))) throw bad(message, 404);
}

// ---------- requests ----------

/** Puts the person's limit beside everything the request does. Mount at /api, after the person is known. */
export function buildingContext(req, res, next) {
  limitOf(req.user).then((limit) => {
    if (!limit) return next();
    withLimit(limit, () => {
      // A file arriving wakes the request from outside it, where the limit is not known. Its
      // events are tied to this place instead, so what follows an upload is limited as well.
      req.emit = AsyncResource.bind(req.emit.bind(req));
      next();
    });
  }, next);
}

const COVERED = /^\/(leasing|properties|accounts|activity)(\/|$)/;
const OPEN = 'open'; // a list that shows only theirs, or something with no property in it
const ONE = '([^/]+)'; // an id is whatever sits between the slashes, as Express reads it
const at = (path) => new RegExp(`^${path.replace(/:id/g, ONE)}$`);
// What follows /api, for which methods, and what its :id is. The first line that matches
// decides; a request no line matches is refused.
const ROUTES = [
  ['*', '/accounts/(?:choices|expenses|repeats|receipts/read)', OPEN],
  ['GET', '/accounts/(?:payments|deposits)', OPEN], // cut to their own properties in server/moneyIn.js
  ['*', '/accounts/expenses/:id(?:/file)?', 'expense'],
  ['*', '/accounts/repeats/:id', 'repeat'],

  ['*', '/leasing/(?:region|overview|available|bookings|reservations|tenants|prospects|slips/read|sources|sources/[^/]+)', OPEN],
  ['GET', '/leasing/alerts(?:/count)?', OPEN],
  ['*', '/leasing/alerts/reminder/:id', 'installment'],
  ['GET', '/leasing/reports/[^/]+', OPEN],
  ['*', '/leasing/crew(?:/count|/where(?:/\\d+|/live|/spot|/switch)?)?', OPEN], // cut to their own properties inside
  ['*', '/leasing/work-orders(?:/units|/areas|/link|/crew)?', OPEN],
  ['*', '/leasing/work-orders/files/:id(?:/file)?', 'workorderfile'],
  ['*', '/leasing/work-orders/materials', OPEN],
  ['*', '/leasing/work-orders/materials/:id(?:/file)?', 'workordermaterial'],
  ['*', '/leasing/work-orders/:id(?:/[^/]+)?', 'workorder'],
  ['*', '/leasing/prospects/waitlist(?:/tell)?', OPEN], // who is told is checked one by one in server/waitlist.js
  ['*', '/leasing/prospects/texts', OPEN], // and in server/prospectTexts.js
  ['*', '/leasing/prospects/:id(?:/waitlist|/price(?:/notice)?)?', 'prospect'],
  ['*', '/leasing/prices(?:/units/fill)?', OPEN],
  ['PUT', '/leasing/prices/units/:id', 'unit'],
  ['*', '/leasing/prices/rules/:id', null], // a property's rules are the master's
  ['GET', '/leasing/applications(?:/settings)?', OPEN],
  ['GET', '/leasing/applications/files/:id', 'applicationfile'],
  ['*', '/leasing/applications/settings(?:/[^/]+)?', null], // the rules of every property
  ['*', '/leasing/applications/:id(?:/.+)?', 'application'],
  // Text messages: each list shows theirs (myTexts), and a number of another property's person is refused (server/sms.js).
  ['GET', '/leasing/sms/(?:overview|unread|people|threads|thread|sent|bulk)', OPEN],
  ['POST', '/leasing/sms/(?:send|bulk|bulk/preview|thread/ai)', OPEN],
  ['*', '/leasing/sms/messages/:id/cancel', 'text'],
  ['*', '/leasing/sms/bulk/:id/cancel', 'batch'],
  ['*', '/leasing/sms/(?:templates|optouts)(?:/[^/]+)?', OPEN], // whose each one is, is checked there
  ['GET', '/leasing/sms/tenant/:id', 'tenant'],
  ['*', '/leasing/sms/(?:settings|approval|ai|ai/try)', null], // every property's, and the master's alone
  // The calendar (server/calendar.js) and the bonus sheets (server/bonuses.js): a sheet is a whole property's.
  ['*', '/leasing/calendar(?:/notes|/links|/stays|/sync)?', OPEN],
  ['*', '/leasing/calendar/notes/:id(?:/done)?', 'calendarnote'],
  ['POST', '/leasing/calendar/tours/:id/confirm', 'prospect'],
  ['DELETE', '/leasing/calendar/links/:id', 'staylink'],
  ['*', '/leasing/calendar/stays/:id(?:/unit)?', 'stay'],
  ['*', '/leasing/airbnb(?:/count|/cleanings|/units)?', OPEN],
  ['*', '/leasing/airbnb/units/:id(?:/[^/]+)?', 'unit'],
  ['PUT', '/leasing/airbnb/cleanings/:id', 'cleaning'],
  ['POST', '/leasing/airbnb/cleanings/:id/[^/]+', 'cleaning'],
  ['POST', '/leasing/airbnb/nights/:id/open', 'stay'],
  ['*', '/leasing/office-mail(?:/.*)?', null],
  ['GET', '/leasing/bonuses(?:/count|/report)?', OPEN],
  ['*', '/leasing/bonuses/rates', null], // every property's amounts
  ['*', '/leasing/bonuses/:id/[^/]+(?:/[^/]+)?', 'site'],
  // The tenant portal's office side (server/portal.js).
  ['GET', '/leasing/portal/(?:summary|accounts|signups|requests|places|announcements)', OPEN],
  ['POST', '/leasing/portal/signups/:id/(?:yes|no)', OPEN], // those of their own properties, checked in server/portalSignup.js
  ['POST', '/leasing/portal/announcements', OPEN], // to everyone: to everyone of theirs
  ['DELETE', '/leasing/portal/announcements/:id', OPEN], // checked there: one to every tenant of every property is not theirs to take down
  ['*', '/leasing/portal/accounts/:id(?:/.+)?', 'portaltenant'],
  ['*', '/leasing/portal/requests/:id(?:/[^/]+)?', 'request'],
  ['*', '/leasing/lease-form', null], // every property's paper: a master's
  ['GET', '/leasing/lease-defaults', 'asked'], // their own building's, never the ones for all
  ['*', '/leasing/(?:tenants|bookings)/import(?:/.*)?', null], // lists of every property
  ['*', '/leasing/tenants/:id(?:/[^/]+)?', 'tenant'],
  ['*', '/leasing/log/files/:id(?:/file)?', 'logfile'],
  ['*', '/leasing/log/:id(?:/files)?', 'log'],
  ['GET', '/leasing/services', OPEN],
  ['POST', '/leasing/services', 'inbuilding'], // one with no building would be every property's
  ['*', '/leasing/services/:id', 'ownservice'],
  ['*', '/leasing/units/:id/(?:inspections|turn)', 'unit'],
  ['*', '/leasing/turns/:id/(?:repairs|ready)', 'turn'],
  ['GET', '/leasing/inspections', OPEN],
  ['*', '/leasing/inspections/:id(?:/photos|/report|/review)?', 'inspection'],
  ['*', '/leasing/inspection-photos/:id', 'inspectionphoto'],
  ['*', '/leasing/bookings/:id(?:/.+)?', 'booking'],
  ['*', '/leasing/(?:installments|charges)/:id(?:/payments)?', 'installment'],
  ['*', '/leasing/payments/:id/(?:file|receipt)', 'payment'],
  ['DELETE', '/leasing/payments/:id', 'payment'],
  ['*', '/leasing/docs/:id(?:/file|/share)?', 'doc'],
  ['*', '/leasing/archive(?:/meta)?', OPEN],
  ['*', '/leasing/archive/files/:id(?:/file)?', 'archivefile'],
  ['*', '/leasing/archive/payments/:id(?:/file)?', 'archivepayment'],
  ['*', '/leasing/archive/work-orders/:id', 'archivework'],
  ['*', '/leasing/archive/:id(?:/[^/]+)?', 'archive'],

  // Documents: a building's and a unit's. A company's own papers are every property's, and stay with the master.
  ['*', '/properties/documents(?:/read)?', OPEN],
  ['GET', '/properties/docs', OPEN],
  ['GET', '/properties/documents/:id/history', 'document'],
  ['*', '/properties/docs/:id(?:/file)?', 'document'],
  ['GET', '/activity', OPEN],

  ['GET', '/properties/(?:places|companies|plans|sites)', OPEN],
  ['GET', '/leasing/places(?:/buildings)?', OPEN], // the properties to switch between, and their buildings: theirs
  ['GET', '/properties/sites/:id', 'site'],
  ['*', '/properties/sites(?:/.*)?', null], // adding a property and its settings are the master's
  ['GET', '/properties/companies/:id(?:/photo)?', 'company'], // read only: it is every property's company
  ['GET', '/properties/plan-readings/[^/]+', OPEN], // a drawing they just sent, by its own key
  ['*', '/properties/buildings/:id(?:/(?:photo|units|plan|plan/read))?', 'building'],
  ['*', '/properties/units/:id(?:/photos)?', 'unit'],
  ['*', '/properties/unit-photos/:id', 'unitphoto'],
].map(([method, path, kind]) => [method, at(path), kind]);

// Ids sent with a request, in its address or its body: each has to be theirs as well.
const SENT = { building_id: 'building', unit_id: 'unit', booking_id: 'booking', tenant_id: 'tenant', prospect_id: 'prospect', application_id: 'application', work_order_id: 'workorder', company_id: 'company', place_id: 'site' };

/** What a route asks for: { kind, id }, where kind null is refused, 'open' is a list of their own; null when no line matches. */
export function routeFor(method, path) {
  const clean = path.toLowerCase().replace(/\/$/, '');
  const m = method === 'HEAD' ? 'GET' : method;
  for (const [only, re, kind] of ROUTES) {
    if (only !== '*' && only !== m) continue;
    const hit = re.exec(clean);
    if (!hit) continue;
    let id = hit[1];
    try { id = id == null ? null : decodeURIComponent(id); } catch { id = null; }
    return { kind, id };
  }
  return null;
}

const CLOSED = 'Your account is for your own properties only, and this part is shared by every property. Ask the master.';

/** Refuses a limited person what is another property's. Mount at /api, after buildingContext. */
export function buildingGate(req, res, next) {
  const limit = myLimit();
  if (!limit || !COVERED.test(req.path.toLowerCase())) return next();
  (async () => {
    const to = routeFor(req.method, req.path);
    const closed = () => res.status(403).json({ error: CLOSED });
    const missing = () => res.status(404).json({ error: 'Not found' });
    if (!to || to.kind === null) return closed();
    const sent = [req.query, req.body].filter((o) => o && typeof o === 'object');
    for (const o of sent) {
      for (const [key, kind] of Object.entries(SENT)) if (num(o[key]) && !(await isMine(kind, o[key], limit))) return missing();
    }
    if (to.kind === OPEN) return next();
    if (to.kind === 'asked') return num(req.query.building_id) ? next() : closed();
    if (to.kind === 'inbuilding') return num(req.body?.building_id) ? next() : closed();
    if (to.kind === 'ownservice') {
      const s = await db.prepare(WHERE.service).get(num(to.id));
      if (s && s.building_id == null) return closed(); // every property's service
      // moved to no building, it would become every property's too
      if (req.body && 'building_id' in req.body && !num(req.body.building_id)) return closed();
      return s && sees(limit, s.building_id) ? next() : missing();
    }
    return (await isMine(to.kind, to.id, limit)) ? next() : missing();
  })().catch(next);
}

// ---------- one property at a time ----------

// Somebody with several properties can pick one at the top of the menu (client lib/at.js). It is kept in a cookie, so the
// links that open a file or a report carry it too. It only narrows what the lists show: one record is still opened by its
// link, and what is saved is not touched. A list can also be asked for one property on its own, with ?place_id=: that is how
// a report, the overview or the calendar shows a whole property and not one building of it (client PlacePick.jsx).
const PICKED = /(?:^|;\s*)jnr_at=(\d+)/;
const ALWAYS = /^\/(leasing\/places|properties\/(sites|companies|docs))\/?$/i; // where the properties themselves are kept, all of them show
const FIGURES = /^\/leasing\/(reports|overview)(\/|$)/i;
export function placeScope(req, res, next) {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !COVERED.test(req.path.toLowerCase())) return next();
  const asked = num(req.query.place_id);
  const id = asked || PICKED.exec(req.headers.cookie || '')?.[1];
  if (!id || routeFor(req.method, req.path)?.kind !== OPEN || ALWAYS.test(req.path)) return next();
  db.prepare('SELECT b.id, p.name FROM prop_buildings b JOIN prop_places p ON p.id = b.place_id WHERE p.id = ?').all(num(id)).then((rows) => {
    const limit = myLimit();
    const mine = rows.filter((b) => !limit || limit.ids.includes(b.id));
    if (!mine.length && !asked) return next(); // gone, or not theirs: as if none was picked
    // What else holds for them holds here too: a maintenance person still has only their own jobs of that property.
    // `only`: a figure of one property has nothing in it that is about none, not even what they added themselves.
    withLimit({ ...limit, user_id: req.user.id, ids: mine.map((b) => b.id), whole: false, place: mine[0]?.name || null, only: !!asked || FIGURES.test(req.path) }, next);
  }, next);
}

// ---------- what the master sets ----------

// Screens that show every property at once and cannot be cut down to some of them: they are
// off for a limited person, whatever is ticked (server/modules.js). None is like that now;
// a new screen that is goes here until its lists obey myLimit().
export const WHOLE_MODULES = [];

/** Every building, and whether this person is limited to it: for their People profile. */
export async function listBuildingAccess(userId) {
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(num(userId));
  if (!target) throw bad('User not found', 404);
  const limit = await limitOf(target);
  const rows = await db.prepare('SELECT b.id, b.name, c.name AS company, p.name AS place, coalesce(p.city, b.city) AS city FROM prop_buildings b JOIN prop_companies c ON c.id = b.company_id LEFT JOIN prop_places p ON p.id = b.place_id ORDER BY lower(coalesce(p.city, b.city)), lower(p.name), lower(b.name), b.id').all();
  const { alone } = await db.prepare(`SELECT ${ALONE} AS alone FROM (SELECT ?::int[] AS building_ids) l`).get(limit ? limit.ids : []);
  return { master: isMaster(target), limited: !!limit, whole: limit ? limit.whole : true, alone, buildings: rows.map((b) => ({ ...b, on: !limit || limit.ids.includes(b.id) })) };
}

/** Sets the whole of it at once. `limited` false: every property, now and later. */
export async function setBuildingAccess(userId, { limited, building_ids, whole } = {}) {
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(num(userId));
  if (!target) throw bad('User not found', 404);
  if (isMaster(target)) throw bad('The master sees every property.', 409);
  if (typeof limited !== 'boolean') throw bad('Say whether they see every property or only some.');
  const ids = [...new Set((Array.isArray(building_ids) ? building_ids : []).map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
  if (limited) {
    const known = new Set((await db.prepare('SELECT id FROM prop_buildings WHERE id = ANY(?::int[])').all(ids)).map((b) => b.id));
    if (ids.some((id) => !known.has(id))) throw bad('One of those properties is no longer there. Open this again.');
  }
  await tx(async () => {
    if (!limited) return db.prepare('DELETE FROM building_limits WHERE user_id = ?').run(target.id);
    return db.prepare(`INSERT INTO building_limits (user_id, building_ids, whole) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET building_ids = EXCLUDED.building_ids, whole = EXCLUDED.whole`).run(target.id, ids, whole !== false);
  });
  return listBuildingAccess(target.id);
}
