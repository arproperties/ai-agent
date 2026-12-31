import { db } from './db.js';
import { decrypt } from './secrets.js';

// Who lives in the apartment besides the tenant, and what else the lease paper asks of the household
// (server/leaseForm.js). It comes from the rental application the lease was made from. The people are kept
// on the lease itself (contract_terms.people), so staff can correct them; the vehicles, the emergency
// contacts and the insurance are read from the application each time the paper is made, and stay encrypted there.

const same = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const text = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const list = (v) => (Array.isArray(v) ? v : []);

/** Somebody born on `born` is under 18 on `day`; null when the date was not given. */
export function isMinor(born, day) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(born || '') || !day) return null;
  return `${Number(born.slice(0, 4)) + 18}${born.slice(4, 10)}` > day;
}

/** What the applicant answered, for a lease made from their application or one that follows it. Null when there is none. */
export async function applicationOf(b) {
  let at = b;
  for (let k = 0; at && k < 12; k += 1) {
    const a = await db.prepare(`SELECT a.answers_enc FROM lease_applications a JOIN lease_prospects p ON p.id = a.prospect_id
      WHERE p.booking_id = ? ORDER BY (lower(a.full_name) = lower(?)) DESC, a.id DESC LIMIT 1`).get(at.id, b.tenant || '');
    if (a) { try { return JSON.parse(decrypt(a.answers_enc)); } catch { return null; } }
    at = at.renewed_from ? await db.prepare('SELECT id, renewed_from FROM lease_bookings WHERE id = ?').get(at.renewed_from) : null;
  }
  return null;
}

/** The people of an application as a lease keeps them: those applying with the tenant, then those who only live there.
 *  The lease form has everyone of 18 or older sign it (Par. 32(a)), so an adult by the birth date they gave signs too. */
export function peopleOf(answers, tenant, day) {
  const out = [];
  const add = (p) => {
    const had = p.name && (same(p.name) === same(tenant) ? tenant : out.find((o) => same(o.name) === same(p.name)));
    if (!p.name || had === tenant) return;
    if (had) { if (p.minor != null) had.minor = p.minor; return; }
    out.push(p);
  };
  if (answers?.has_co === 'yes') for (const c of list(answers.co_applicants)) add({ name: text(c.name), signs: true, ...(text(c.email) ? { email: text(c.email) } : {}) });
  for (const o of list(answers?.occupants)) { const minor = isMinor(o.birth_date, day); add({ name: text(o.name), ...(minor ? { minor } : minor === false ? { signs: true } : {}) }); }
  return out;
}

/** The rest of what the paper asks: only these answers leave the application. */
export function householdOf(answers) {
  const a = answers || {};
  const contact = (k) => ({ name: text(a[`${k}_name`]), relationship: text(a[`${k}_relationship`]), phone: text(a[`${k}_phone`]), address: text(a[`${k}_address`]) });
  return {
    work_phone: a.has_job === 'yes' ? text(a.job_phone) : '',
    vehicles: list(a.vehicles).map((v) => ({ year: text(v.year), model: [text(v.make), text(v.model)].filter(Boolean).join(' '), color: text(v.color), plate: [text(v.plate), text(v.state)].filter(Boolean).join(' ') })),
    emergency: [contact('emergency'), contact('emergency2')].filter((c) => c.name),
    insurer: a.insured === 'yes' ? text(a.insurer) : '',
    policy_no: a.insured === 'yes' ? text(a.policy_no) : '',
  };
}
