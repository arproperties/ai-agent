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
//      /leasing, /properties or /accounts needs its line there (tests/building-access.test.js).
//
// `whole`: a record with no property chosen (a bill for the whole place, a prospect wanting
// any unit) is nobody's in particular. They see it when this is on, or when they added it.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// ---------- who is limited, and to what ----------

/** { user_id, ids, whole } for a limited person; null for the master and everyone with no limit. */
export async function limitOf(user) {
  if (!user || isMaster(user)) return null;
  const r = await db.prepare('SELECT building_ids, whole FROM building_limits WHERE user_id = ?').get(user.id);
  return r ? { user_id: user.id, ids: r.building_ids, whole: r.whole } : null;
}

/** The limits of everyone who has one, by user id: for a notice that goes to several people. */
export async function allLimits() {
  const rows = await db.prepare("SELECT l.* FROM building_limits l JOIN users u ON u.id = l.user_id WHERE u.role IS DISTINCT FROM 'master'").all();
  return new Map(rows.map((r) => [r.user_id, { user_id: r.user_id, ids: r.building_ids, whole: r.whole }]));
}

const limits = new AsyncLocalStorage();
export const withLimit = (limit, fn) => limits.run(limit, fn);
/** The limit of the person whose request this is; undefined or null when there is none. */
export const myLimit = () => limits.getStore();

/** Whether a record of this building is theirs to see. `by`: who added it, which counts only when it has no building. */
export function sees(limit, buildingId, by = null) {
  if (!limit) return true;
  return buildingId == null ? limit.whole || (by != null && by === limit.user_id) : limit.ids.includes(Number(buildingId));
}

/**
 * The same as a condition for a list: { sql, args }, or null when there is no limit.
 * `building` is the column with the building; `by` the one with who added it, for a list
 * whose records may have no building.
 */
export function onlyMine(building, by = null, limit = myLimit()) {
  if (!limit) return null;
  if (!by) return { sql: `${building} = ANY(?::int[])`, args: [limit.ids] };
  return { sql: `(${building} = ANY(?::int[]) OR (${building} IS NULL AND (?::boolean OR ${by} = ?::int)))`, args: [limit.ids, limit.whole, limit.user_id] };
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

// ---------- one record ----------

// Where each kind of record is: its building, and who added it when it may have none.
const UNIT = 'JOIN prop_units u ON u.id =';
const LEASE = `JOIN lease_bookings b ON b.id =`;
const ARCHIVE = `JOIN lease_archive a ON a.id = x.archive_id ${UNIT} a.unit_id`;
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
  workorder: `SELECT u.building_id FROM lease_work_orders x ${UNIT} x.unit_id WHERE x.id = ?`,
  workorderfile: `SELECT u.building_id FROM lease_work_order_files x JOIN lease_work_orders w ON w.id = x.work_order_id ${UNIT} w.unit_id WHERE x.id = ?`,
  archive: `SELECT u.building_id FROM lease_archive x ${UNIT} x.unit_id WHERE x.id = ?`,
  archivefile: `SELECT u.building_id FROM lease_archive_files x ${ARCHIVE} WHERE x.id = ?`,
  archivepayment: `SELECT u.building_id FROM lease_archive_payments x ${ARCHIVE} WHERE x.id = ?`,
  archivework: `SELECT u.building_id FROM lease_archive_work_orders x ${ARCHIVE} WHERE x.id = ?`,
  prospect: 'SELECT x.building_id, x.created_by FROM lease_prospects x WHERE x.id = ?',
  application: 'SELECT x.building_id FROM lease_applications x WHERE x.id = ?',
  applicationfile: 'SELECT a.building_id FROM lease_application_files x JOIN lease_applications a ON a.id = x.application_id WHERE x.id = ?',
  service: 'SELECT x.building_id, x.created_by FROM lease_services x WHERE x.id = ?',
  expense: 'SELECT x.building_id, x.created_by FROM expenses x WHERE x.id = ?',
  repeat: 'SELECT x.building_id, x.created_by FROM expense_repeats x WHERE x.id = ?',
};
// These belong to something else: whose that is, is whose they are.
const OWNER = {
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
  if (kind === 'company') return !!(await db.prepare('SELECT 1 FROM prop_buildings WHERE company_id = ? AND id = ANY(?::int[])').get(n, limit.ids));
  if (OWNER[kind]) {
    const [owner, sql] = OWNER[kind];
    const r = await db.prepare(sql).get(n);
    return !!r && (r.building_id == null || sees(limit, r.building_id)) && isMine(owner, r.id, limit);
  }
  const r = await db.prepare(WHERE[kind]).get(n);
  return !!r && sees(limit, r.building_id, r.created_by);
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

const COVERED = /^\/(leasing|properties|accounts)(\/|$)/;
const OPEN = 'open'; // a list that shows only theirs, or something with no property in it
const ONE = '([^/]+)'; // an id is whatever sits between the slashes, as Express reads it
const at = (path) => new RegExp(`^${path.replace(/:id/g, ONE)}$`);
// What follows /api, for which methods, and what its :id is. The first line that matches
// decides; a request no line matches is refused.
const ROUTES = [
  ['*', '/accounts/(?:choices|expenses|repeats|receipts/read)', OPEN],
  ['*', '/accounts/expenses/:id(?:/file)?', 'expense'],
  ['*', '/accounts/repeats/:id', 'repeat'],

  ['*', '/leasing/(?:region|overview|available|bookings|tenants|prospects|slips/read|sources|sources/[^/]+)', OPEN],
  ['GET', '/leasing/alerts(?:/count)?', OPEN],
  ['*', '/leasing/alerts/reminder/:id', 'installment'],
  ['GET', '/leasing/reports/[^/]+', OPEN],
  ['*', '/leasing/work-orders(?:/units|/link)?', OPEN],
  ['*', '/leasing/work-orders/files/:id(?:/file)?', 'workorderfile'],
  ['*', '/leasing/work-orders/:id(?:/[^/]+)?', 'workorder'],
  ['*', '/leasing/prospects/waitlist(?:/tell)?', OPEN], // who is told is checked one by one in server/waitlist.js
  ['*', '/leasing/prospects/texts', OPEN], // and in server/prospectTexts.js
  ['*', '/leasing/prospects/:id(?:/waitlist)?', 'prospect'],
  ['GET', '/leasing/applications(?:/settings)?', OPEN],
  ['GET', '/leasing/applications/files/:id', 'applicationfile'],
  ['*', '/leasing/applications/settings(?:/[^/]+)?', null], // the rules of every property
  ['*', '/leasing/applications/:id(?:/.+)?', 'application'],
  ['GET', '/leasing/sms/templates', OPEN],
  ['POST', '/leasing/sms/send', 'person'], // to someone of theirs, never to a bare number
  ['GET', '/leasing/sms/tenant/:id', 'tenant'],
  ['*', '/leasing/(?:tenants|bookings)/import(?:/.*)?', null], // lists of every property
  ['*', '/leasing/tenants/:id(?:/[^/]+)?', 'tenant'],
  ['*', '/leasing/log/files/:id(?:/file)?', 'logfile'],
  ['*', '/leasing/log/:id(?:/files)?', 'log'],
  ['GET', '/leasing/services', OPEN],
  ['POST', '/leasing/services', 'inbuilding'], // one with no building would be every property's
  ['*', '/leasing/services/:id', 'ownservice'],
  ['*', '/leasing/units/:id/inspections', 'unit'],
  ['*', '/leasing/inspections/:id(?:/photos)?', 'inspection'],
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

  ['GET', '/properties/(?:places|companies|plans)', OPEN],
  ['GET', '/properties/companies/:id(?:/photo)?', 'company'], // read only: it is every property's company
  ['GET', '/properties/plan-readings/[^/]+', OPEN], // a drawing they just sent, by its own key
  ['*', '/properties/buildings/:id(?:/(?:photo|units|plan|plan/read))?', 'building'],
  ['*', '/properties/units/:id(?:/photos)?', 'unit'],
  ['*', '/properties/unit-photos/:id', 'unitphoto'],
].map(([method, path, kind]) => [method, at(path), kind]);

// Ids sent with a request, in its address or its body: each has to be theirs as well.
const SENT = { building_id: 'building', unit_id: 'unit', booking_id: 'booking', tenant_id: 'tenant', prospect_id: 'prospect', application_id: 'application', work_order_id: 'workorder', company_id: 'company' };
const PEOPLE = ['tenant_id', 'booking_id', 'prospect_id', 'application_id'];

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
    if (to.kind === 'person') return PEOPLE.some((k) => num(req.body?.[k])) ? next() : closed();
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

// ---------- what the master sets ----------

// Screens that show every property at once and cannot be cut down to some of them: they are
// off for a limited person, whatever is ticked (server/modules.js).
export const WHOLE_MODULES = ['sms', 'smsbulk', 'portal', 'documents', 'activity'];

/** Every building, and whether this person is limited to it: for their People profile. */
export async function listBuildingAccess(userId) {
  const target = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(num(userId));
  if (!target) throw bad('User not found', 404);
  const limit = await limitOf(target);
  const rows = await db.prepare('SELECT b.id, b.name, c.name AS company FROM prop_buildings b JOIN prop_companies c ON c.id = b.company_id ORDER BY lower(c.name), lower(b.name), b.id').all();
  return { master: isMaster(target), limited: !!limit, whole: limit ? limit.whole : true, buildings: rows.map((b) => ({ ...b, on: !limit || limit.ids.includes(b.id) })) };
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
