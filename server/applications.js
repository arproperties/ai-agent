import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { db, tx } from './db.js';
import { DATA_DIR } from './config.js';
import { encrypt, decrypt } from './secrets.js';
import { AMRENT_CHECKS, INCOME_TIMES, incomeResult } from './screeningResult.js';
import { bad, isDate } from './leasing.js';
import { saveFile, sendDoc } from './properties.js';
import { addProspect } from './prospects.js';
import { getDefaults, placeDefaults, saveDefaults } from './leaseTerms.js';
import { allPlaces, apart, keepOwn, mustPlace, over, placeOfBuilding } from './placeStore.js';
import { usPhone } from './usFormat.js';
import { SECTIONS, FILE_KINDS, MOST_FILES, FILE_MB, TOTAL_MB, CONSENTS, TEXT_CONSENT, OFFER_CONSENT, RECORD_KEYS, wordsFor, readSection } from './applicationForm.js';
import { PACKAGES, checksOf, checkrMode, checkrPasted, saveCheckrKey, removeCheckrKey, placeOrder, getOrder, getReport, reportPdf } from './checkr.js';
import { requireMaster } from './auth.js';
import { isMaster } from './access.js';
import { myLimit, sees } from './buildingAccess.js';
import { cardOfBuilding, mayText } from './places.js';

// Rental applications: filled in by the applicant on a public page (/apply), read and decided by
// staff. Three rules run through it:
//   - a person decides. A check's status is shown and nothing here approves or denies;
//   - nobody is written to unless staff press Send background check (Checkr then emails them);
//   - the answers are private: kept encrypted (answers_enc, which the activity log hides too),
//     and no Social Security number is asked for or kept.
// Approving one makes it a prospect, so the lease is made from it the way it always is.

const text = (v, max = 300) => String(v ?? '').trim().slice(0, max) || null;
const day = (col) => `to_char(${col}, 'YYYY-MM-DD')`;
const refOf = (id) => `APP-${String(id).padStart(5, '0')}`;
const DIR = `${DATA_DIR}/applications`;

// ---------- what the public page says ----------

// A first draft from the topics staff gave (2026-12-14); they change it in Application settings.
const CRITERIA = `To be approved, we look at each of these:

- Income: you can show enough steady income to pay the rent.
- Employment: your job or other income can be verified.
- Credit: a credit score of at least 600.
- Rental history: satisfactory history with current and past landlords.
- Eviction history: past or open eviction cases.
- Outstanding rental debt: money owed to a current or past landlord.
- Criminal history: reviewed for each applicant.
- Occupancy: the number of people who will live in the apartment.
- Pets: animals must be approved in writing first.
- Application accuracy: every answer is true and complete.

An application may be denied if any of these is not met, or if information is false or missing. A person reviews every application.`;

const SETTINGS = { open: false, application_fee: null, application_fee_couple: null, application_deposit: null, returned_fee: null, criteria: CRITERIA, income_times: INCOME_TIMES };

const saved = async () => { const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'application'").get(); return row ? JSON.parse(row.value) : {}; };

/** The fees and rules of a property (server/placeStore.js): the usual ones, with its own over them. No property: the usual ones. */
export async function settingsOf(place) {
  const d = place ? await placeDefaults(place) : await getDefaults();
  const out = over({ ...SETTINGS, returned_fee: d.returned_fee ?? null, ...(await saved()) }, place?.application);
  for (const k of Object.keys(SETTINGS)) out[k] ??= k === 'income_times' ? INCOME_TIMES : null;
  return { ...out, criteria: out.criteria ?? '', owner: d.owner_name || d.manager || '' };
}
/** The same, for an application to this building. */
export const getSettings = async (buildingId = null) => settingsOf(await placeOfBuilding(buildingId));
const anyOpen = async () => {
  if ((await getSettings()).open) return true;
  for (const p of await allPlaces()) if (p.application.open) return true;
  return false;
};

/** `placeId`: the fees and rules of that property alone, where they differ from the usual ones. */
export async function saveSettings(body = {}, placeId = null) {
  const place = placeId ? await mustPlace(placeId) : null;
  const { owner: was, ...next } = await settingsOf(place);
  const owner = 'owner' in body ? text(body.owner, 200) || '' : was;
  for (const [k, name] of [['application_fee', 'The application fee'], ['application_fee_couple', 'The application fee for a couple'], ['application_deposit', 'The application deposit'], ['returned_fee', 'The returned payment charge']]) {
    if (!(k in body)) continue;
    const n = body[k] === '' || body[k] == null ? null : Number(body[k]);
    if (n != null && (!Number.isFinite(n) || n < 0)) throw bad(`${name} must be a number.`);
    next[k] = n;
  }
  // How many times the rent an income must be to show green. Only staff see it; it decides nothing.
  if ('income_times' in body) {
    const n = body.income_times === '' || body.income_times == null ? INCOME_TIMES : Number(body.income_times);
    if (!Number.isFinite(n) || n < 1 || n > 10) throw bad('The income compared with the rent must be from 1 to 10 times.');
    next.income_times = n;
  }
  if ('criteria' in body) next.criteria = text(body.criteria, 8000) || '';
  if ('open' in body) next.open = !!body.open;
  // The form has the applicant agree to these, so they must be there to be seen.
  if (next.open) {
    if (!next.criteria) throw bad('Write the approval rules first: applicants confirm they have read them.');
    if (next.application_fee == null || next.application_deposit == null || next.returned_fee == null) throw bad('Fill in the three fees first (0 if there is none): applicants agree to them.');
    if (!owner) throw bad('Type the owner name first: applicants authorize them by name.');
  }
  // The one owner name of the app: new lease contracts print it too (leaseTerms.js).
  if (owner !== was) await saveDefaults({ ...(place ? await placeDefaults(place) : await getDefaults()), owner_name: owner }, place?.id);
  if (place) {
    const { owner: _, ...usual } = await settingsOf(null);
    await keepOwn(place.id, 'application', apart(usual, next, place.application, Object.keys(SETTINGS)));
    return settingsOf(await mustPlace(place.id));
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('application', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(next));
  return getSettings();
}

/** Everything the public page needs, and nothing else about the business. `buildingId`: one of the property's they apply to. */
export async function publicForm(buildingId = null) {
  const s = await getSettings(buildingId);
  if (!s.open) return { open: false };
  const buildings = await db.prepare('SELECT id, name FROM prop_buildings ORDER BY lower(name)').all();
  return { open: true, owner: s.owner, criteria: s.criteria, buildings,
    fees: { application_fee: s.application_fee, ...(s.application_fee_couple == null ? {} : { application_fee_couple: s.application_fee_couple }), application_deposit: s.application_deposit, returned_fee: s.returned_fee } };
}

// ---------- an application sent in ----------

// What the first bytes say a file is. The name and type a browser sends are only claims.
const KINDS = [['application/pdf', /^%PDF-/], ['image/jpeg', /^\xff\xd8\xff/], ['image/png', /^\x89PNG\r\n\x1a\n/], ['image/webp', /^RIFF[\s\S]{4}WEBP/]];
export const fileKind = (buffer) => KINDS.find(([, re]) => re.test(buffer.subarray(0, 16).toString('latin1')))?.[0] || null;

const SHUT = 'Applications are closed right now. Please contact the office.';

/** Save an application sent from the public page. `key` is the page's own id for it, so sending twice keeps one. */
export async function submit({ key, answers: sent = {}, consents = {}, signature } = {}, files = [], { ip } = {}) {
  if (!(await anyOpen())) throw bad(SHUT, 403);
  if (!/^[0-9a-f-]{36}$/i.test(String(key))) throw bad('Please reload the page and try again.');
  const already = async () => db.prepare('SELECT id FROM lease_applications WHERE submit_key = ?').get(key);
  const before = await already();
  if (before) return { reference: refOf(before.id) };

  const answers = {};
  const errors = [];
  const given = sent && typeof sent === 'object' ? sent : {};
  // A page opened before 2026-12-22 has no questions about jail, prison, probation and parole: it is taken without them, and staff see that they were not asked.
  const older = !RECORD_KEYS.some((k) => k in given);
  for (const section of SECTIONS) {
    const r = readSection(older ? { ...section, fields: section.fields.filter((f) => !RECORD_KEYS.includes(f.key)) } : section, given);
    Object.assign(answers, r.answers);
    errors.push(...r.errors);
  }
  if (errors.length) throw bad(errors.slice(0, 5).join(' '));
  const building = await db.prepare('SELECT id FROM prop_buildings WHERE id = ?').get(Number(answers.building_id) || 0);
  if (!building) throw bad('Please pick the property.');
  const s = await getSettings(building.id);
  if (!s.open) throw bad(SHUT, 403);
  if (!(await mayText(building.id))) consents = { ...consents, texts: false, offers: false }; // another property's page has no boxes about texts
  if (CONSENTS.some(([k]) => consents?.[k] !== true)) throw bad('Please tick each agreement before signing.');
  if ((consents?.texts === true || consents?.offers === true) && !answers.phone) throw bad('To get text messages, add your cell phone. Or untick the boxes about texts.');
  const signed = text(signature, 150);
  if (!signed) throw bad('Please sign with your full name.');

  if (files.length > MOST_FILES) throw bad(`At most ${MOST_FILES} files.`);
  if (files.reduce((n, f) => n + f.buffer.length, 0) > TOTAL_MB * 1024 * 1024) throw bad(`The files are too big together: the most is ${TOTAL_MB} MB in all.`);
  for (const f of files) {
    f.mimetype = fileKind(f.buffer);
    if (!f.mimetype) throw bad(`${f.originalname}: send a PDF or a photo (JPG, PNG).`);
  }
  for (const [k, label] of FILE_KINDS) if (!files.some((f) => f.fieldname === k)) throw bad(`Please attach: ${label}.`);

  // The fees and rules as they were when it was signed are kept with it, and the words about texts if they agreed to them.
  const place = await cardOfBuilding(building.id);
  const agreed = { owner: s.owner, criteria: s.criteria, application_fee: s.application_fee, ...(s.application_fee_couple == null ? {} : { application_fee_couple: s.application_fee_couple }), application_deposit: s.application_deposit, returned_fee: s.returned_fee,
    texts: consents.texts === true ? wordsFor(TEXT_CONSENT, place) : null, offers: consents.offers === true ? wordsFor(OFFER_CONSENT, place) : null };
  const saved = [];
  try {
    return await tx(async () => {
      const { id } = await db.prepare(`INSERT INTO lease_applications (submit_key, full_name, phone, email, building_id, move_in_date, answers_enc, agreed, signature, signed_ip)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .run(key, [answers.first_name, answers.middle_name, answers.last_name].filter(Boolean).join(' '), usPhone(answers.phone), answers.email, building.id, answers.move_in_date,
          encrypt(JSON.stringify(answers)), JSON.stringify(agreed), signed, text(ip, 60));
      for (const f of files) {
        const kept = saveFile(f, DIR);
        saved.push(kept.file_path);
        await db.prepare('INSERT INTO lease_application_files (application_id, kind, file_path, file_name, file_mime) VALUES (?, ?, ?, ?, ?)').run(id, f.fieldname, kept.file_path, kept.file_name, kept.file_mime);
      }
      return { reference: refOf(id) };
    });
  } catch (e) {
    for (const p of saved) rmSync(p, { force: true });
    const twin = e.code === '23505' && await already(); // the same one, sent twice at once
    if (twin) return { reference: refOf(twin.id) };
    throw e;
  }
}

// ---------- what staff see and do ----------

export const DECISIONS = ['approved', 'conditions', 'denied'];
const SELECT = `SELECT a.id, a.full_name, a.phone, a.email, a.building_id, bl.name AS building, bl.place_id, ${day('a.move_in_date')} AS move_in_date, a.status, a.office, a.agreed, a.signature, a.signed_ip, a.created_at,
    a.prospect_id, a.decided_at, d.name AS decided_by_name, a.screening_order, a.screening_report, a.screening_status, a.screening_live, a.screening_checks, a.screening_at, a.screening_package, a.amrent, a.answers_enc,
    p.booking_id, b.status AS lease_status
  FROM lease_applications a LEFT JOIN prop_buildings bl ON bl.id = a.building_id LEFT JOIN users d ON d.id = a.decided_by
  LEFT JOIN lease_prospects p ON p.id = a.prospect_id LEFT JOIN lease_bookings b ON b.id = p.booking_id`;

// The answers the income is compared with: the rent staff typed, else the one the applicant was quoted.
const compared = (office, answers, times) => ({ rent: office.rent || Number(answers.rent_quoted) || null, times, voucher: answers.voucher === 'yes', together: answers.has_co === 'yes' });

function shape({ office, agreed, answers_enc, screening_order, screening_report, screening_status, screening_live, screening_checks, screening_at, screening_package, amrent, booking_id, lease_status, place_id, ...a }, times) {
  const r = screening_checks ? JSON.parse(screening_checks) : { checks: {}, score: null };
  const income = r.income && incomeResult(r.income, compared(office ? JSON.parse(office) : {}, JSON.parse(decrypt(answers_enc)), times));
  return { ...a, reference: refOf(a.id), office: office ? JSON.parse(office) : {}, agreed: agreed ? JSON.parse(agreed) : {},
    leased: !!booking_id && lease_status !== 'cancelled',
    amrent: amrent ? readAmrent(JSON.parse(amrent)) : null,
    screening: screening_order ? { status: screening_status, live: screening_live, replace: practiceOnly({ screening_order, screening_live }), at: screening_at, report: !!screening_report, score: r.score, income: income || null,
      checks: checksOf(screening_package, r.checks).map(([key, label]) => ({ key, label, status: r.checks[key] ?? null })) } : null };
}
// The same shape as a finished Checkr check, so the screens read both the same way.
const readAmrent = ({ checks, ...m }) => ({ ...m, status: 'completed', live: true, checks: AMRENT_CHECKS.map(([key, label]) => ({ key, label, status: checks[key] ?? null })) });

export async function listApplications() {
  const usual = (await getSettings()).income_times;
  const own = new Map((await allPlaces()).map((p) => [p.id, p.application.income_times ?? usual]));
  return (await db.prepare(`${SELECT} ORDER BY a.id DESC`).all()).filter((a) => sees(myLimit(), a.building_id)).map((row) => { const { agreed, signed_ip, ...a } = shape(row, own.get(row.place_id) ?? usual); return a; });
}

export async function getApplication(id) {
  const row = await db.prepare(`${SELECT} WHERE a.id = ?`).get(Number(id) || 0);
  if (!row) throw bad('Application not found', 404);
  const { income_times } = await getSettings(row.building_id);
  return { ...shape(row, income_times), answers: JSON.parse(decrypt(row.answers_enc)),
    files: await db.prepare('SELECT id, kind, file_name, file_mime FROM lease_application_files WHERE application_id = ? ORDER BY id').all(row.id) };
}

// The form's "For office use only" box. Money here is a note of what was taken; it is not a payment in the accounts.
const OFFICE = { rent: 'money', fee_received: 'money', deposit_received: 'money', payment_method: 'text', move_in_money: 'money', conditions: 'text', sign_by: 'date',
  notified_on: 'date', notified_by: 'text', adverse_sent_on: 'date', income_vs_rent: 'text', comments: 'text',
  got_id: 'tick', got_income: 'tick', got_landlord: 'tick', got_employer: 'tick', got_guarantor: 'tick' };

function readOffice(body = {}, was = {}) {
  const out = { ...was };
  for (const [k, kind] of Object.entries(OFFICE)) {
    if (!(k in body)) continue;
    const v = String(body[k] ?? '').trim();
    if (kind === 'tick') out[k] = body[k] === true;
    else if (!v) delete out[k];
    else if (kind === 'date') { if (!isDate(v)) throw bad('One of the dates is not a date.'); out[k] = v; }
    else if (kind === 'money') { if (!Number.isFinite(Number(v)) || Number(v) < 0) throw bad('Amounts must be numbers.'); out[k] = Number(v); }
    else out[k] = v.slice(0, 2000);
  }
  return out;
}

const COLS = `id, full_name, phone, email, building_id, ${day('move_in_date')} AS move_in_date, answers_enc, office, prospect_id, screening_key, screening_order, screening_status, screening_live, screening_report`;
async function rowOf(id, lock = '') {
  const a = await db.prepare(`SELECT ${COLS} FROM lease_applications WHERE id = ? ${lock}`).get(Number(id) || 0);
  if (!a) throw bad('Application not found', 404);
  return a;
}
const officeOf = (a) => (a.office ? JSON.parse(a.office) : {});

export async function saveOffice(id, body) {
  await tx(async () => {
    const a = await rowOf(id, 'FOR UPDATE');
    await db.prepare('UPDATE lease_applications SET office = ? WHERE id = ?').run(JSON.stringify(readOffice(body, officeOf(a))), a.id);
  });
  return getApplication(id);
}

/** A person's decision ('new' takes it back). Approving makes the applicant a prospect, once, so a lease can be made from them. */
export async function decide(id, { decision, ...office } = {}, by) {
  if (decision !== 'new' && !DECISIONS.includes(decision)) throw bad('Choose approved, approved with conditions, or denied.');
  await tx(async () => {
    const a = await rowOf(id, 'FOR UPDATE');
    const next = readOffice(office, officeOf(a));
    if (decision === 'conditions' && !next.conditions) throw bad('Write what the conditions are.');
    let prospect = a.prospect_id;
    if ((decision === 'approved' || decision === 'conditions') && !prospect) {
      prospect = (await addProspect({ full_name: a.full_name, phone: a.phone, email: a.email, building_id: a.building_id, move_in_date: a.move_in_date,
        source: 'Online application', status: 'applied', notes: `From application ${refOf(a.id)}` }, by)).id;
    }
    const open = decision === 'new';
    await db.prepare('UPDATE lease_applications SET status = ?, office = ?, prospect_id = ?, decided_by = ?, decided_at = ? WHERE id = ?')
      .run(decision, JSON.stringify(next), prospect, open ? null : by ?? null, open ? null : Date.now(), a.id);
  });
  return getApplication(id);
}

/** Ask Checkr to screen the applicant: only ever from a person's press, since Checkr then emails them. */
// A practice check was never a check: once the real key is in, the real one may be sent in its place.
const practiceOnly = (a) => !!a.screening_order && a.screening_live === false && checkrMode() === 'live';
export async function startScreening(id) {
  const a = await rowOf(id);
  const again = practiceOnly(a);
  if (a.screening_order && a.screening_status !== 'canceled' && !again) throw bad('The background check was already sent.');
  const b = await db.prepare('SELECT name, address, city, emirate AS state, zip FROM prop_buildings WHERE id = ?').get(a.building_id || 0);
  const missing = [['address', 'street address'], ['city', 'city'], ['state', 'state'], ['zip', 'ZIP code']].filter(([k]) => !b?.[k]).map(([, n]) => n);
  if (missing.length) throw bad(`Checkr needs the building's ${missing.join(', ')}. Add it in Properties first.`);
  const answers = JSON.parse(decrypt(a.answers_enc));
  // The key is kept before Checkr is asked, and only one is ever kept: two presses, or a lost answer, are the same order.
  // So screening_live is emptied with the order: a second press finds no practice check, and keeps the new key.
  const old = again ? "(screening_status = 'canceled' OR (screening_order IS NOT NULL AND screening_live = FALSE))" : "screening_status = 'canceled'";
  await db.prepare(`UPDATE lease_applications SET screening_key = CASE WHEN ${old} THEN ? ELSE coalesce(screening_key, ?) END, screening_status = NULL, screening_order = NULL, screening_live = NULL, screening_checks = NULL, screening_report = NULL
    WHERE id = ? AND (screening_order IS NULL OR ${old})`)
    .run(...Array(2).fill(randomUUID()), a.id);
  const { screening_key } = await rowOf(a.id);
  const live = checkrMode() === 'live'; // which key places it decides whether it is real, not what the answer says
  const pkg = await checkrPackage();
  const order = await placeOrder({ first_name: answers.first_name, last_name: answers.last_name, email: a.email, phone: a.phone,
    property: { name: b.name, street: b.address, city: b.city, state: b.state, zipcode: b.zip } }, screening_key, pkg);
  await db.prepare('UPDATE lease_applications SET screening_order = ?, screening_status = ?, screening_live = ?, screening_at = ?, screening_package = ?, screening_checks = NULL, screening_report = NULL WHERE id = ?')
    .run(order.id, order.status, live, Date.now(), pkg, a.id);
  // It is sent now, whatever happens to this first look at the results.
  return refreshScreening(a.id).catch(() => getApplication(a.id));
}

/** Bring the check's statuses up to date from Checkr. */
export async function refreshScreening(id) {
  const a = await rowOf(id);
  if (a.screening_order) {
    const order = await getOrder(a.screening_order, a.screening_live);
    const report = await getReport(a.screening_order, a.screening_live);
    await db.prepare('UPDATE lease_applications SET screening_status = ?, screening_report = ?, screening_checks = ? WHERE id = ? AND screening_order = ?')
      .run(order.status, report?.id ?? null, report ? JSON.stringify({ checks: report.checks, score: report.score, income: report.income }) : null, a.id, a.screening_order);
  }
  return getApplication(a.id);
}

// Which Checkr package is ordered, the master's choice. The applicant pays it, so a smaller one costs them less.
export const checkrPackage = async () => {
  const kept = (await db.prepare("SELECT value FROM lease_settings WHERE key = 'checkr_package'").get())?.value;
  return PACKAGES.includes(kept) ? kept : 'complete';
};
export async function saveCheckrPackage(value) {
  if (!PACKAGES.includes(value)) throw bad('Choose one of the packages.');
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('checkr_package', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(value);
}

/**
 * AmRent, the other screening company. It has given no key to connect with, so staff order on
 * AmRent's own site and type here what the report says. The report stays at AmRent: only its
 * number, each part's result and the score are kept, and never a Social Security number.
 */
export async function saveAmrent(id, { checks = {}, score, ref } = {}, by) {
  const a = await rowOf(id);
  const out = {};
  for (const [k, label] of AMRENT_CHECKS) {
    if (!['clear', 'consider', 'none'].includes(checks?.[k])) throw bad(`${label}: choose Clear, Look closer or Not in the report.`);
    if (checks[k] !== 'none') out[k] = checks[k];
  }
  if (!Object.keys(out).length) throw bad('Say what at least one part of the report says.');
  const n = score === '' || score == null ? null : Number(score);
  if (n != null && (!Number.isInteger(n) || n < 300 || n > 850)) throw bad('A credit score is from 300 to 850. Leave it empty if the report has none.');
  const number = text(ref, 40);
  if (number && (!/^[\w-]+$/.test(number) || /^\d{3}-?\d{2}-?\d{4}$/.test(number))) throw bad('That is not AmRent’s reference number. Never type a Social Security number here.');
  const who = by ? (await db.prepare('SELECT name FROM users WHERE id = ?').get(by))?.name : null;
  await db.prepare('UPDATE lease_applications SET amrent = ? WHERE id = ?').run(JSON.stringify({ checks: out, score: n, ref: number, by_name: who ?? null, at: Date.now() }), a.id);
  return getApplication(a.id);
}
/** Taken off again: typed on the wrong person. */
export async function removeAmrent(id) {
  const a = await rowOf(id);
  await db.prepare('UPDATE lease_applications SET amrent = NULL WHERE id = ?').run(a.id);
  return getApplication(a.id);
}

/** The application goes, with its files; a prospect or lease made from it stays. */
export async function removeApplication(id) {
  const a = await rowOf(id);
  const files = await db.prepare('SELECT file_path FROM lease_application_files WHERE application_id = ?').all(a.id);
  await db.prepare('DELETE FROM lease_applications WHERE id = ?').run(a.id);
  for (const f of files) rmSync(f.file_path, { force: true });
  return { ok: true };
}

// ---------- routes ----------

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// The public door (/api/apply): no sign-in, so it can only read the blank form and send one in.
// A few from one place in an hour is a family applying together; more is not. The count for
// everyone together is there because the files are held in memory while they arrive.
const HOUR = 3600000;
const applied = new Map();
export function limit(ip, now = Date.now(), { each = 12, all = 60, from: tries = applied } = {}) {
  for (const [k, times] of tries) { const left = times.filter((t) => now - t < HOUR); if (left.length) tries.set(k, left); else tries.delete(k); }
  const mine = tries.get(ip) || [];
  if (mine.length >= each || [...tries.values()].reduce((n, t) => n + t.length, 0) >= all) return false;
  tries.set(ip, [...mine, now]);
  return true;
}
const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: FILE_MB * 1024 * 1024, files: MOST_FILES, fields: 5, fieldSize: 200 * 1024 } })
  .fields(FILE_KINDS.map(([name]) => ({ name, maxCount: MOST_FILES })));

export const applyRoutes = Router();
applyRoutes.get('/', wrap(async (req, res) => res.json(await publicForm(req.query.building))));
applyRoutes.post('/', wrap(async (req, res, next) => {
  if (!(await anyOpen())) throw bad(SHUT, 403);
  if (!limit(req.ip)) throw bad('Too many applications were sent from here. Please try again in an hour, or contact the office.', 429);
  next();
}), (req, res, next) => receive(req, res, (e) => {
  if (!e) return next();
  next(bad(e.code === 'LIMIT_FILE_SIZE' ? `One of the files is too big: the most is ${FILE_MB} MB each.`
    : String(e.code).startsWith('LIMIT_') ? `Please attach at most ${MOST_FILES} files.` : 'The files could not be read. Please try again.'));
}), wrap(async (req, res) => {
  let body;
  try { body = JSON.parse(req.body?.application); } catch { throw bad('Please reload the page and try again.'); }
  const done = await submit(body || {}, Object.values(req.files || {}).flat(), { ip: req.ip });
  await import('./smsAuto.js').then((m) => m.onApplication(done.reference)); // "we received it", when that text is switched on
  res.json(done);
}));

// Who turned real checks on or off, and when, for the activity log: what happened, never the key.
const noteKey = (what) => db.prepare(`INSERT INTO lease_settings (key, value) VALUES ('checkr', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
  .run(JSON.stringify({ key: what, checks: checkrMode() || 'not set up', at: new Date().toISOString() }));

export const applicationRoutes = Router();
const r = applicationRoutes;
// `checkr`: live, test or null. `checkr_key`: only for the master, whether one was pasted here; never the key itself.
const settings = async (s, user) => ({ ...(await s), checkr: checkrMode(), ...(isMaster(user) ? { checkr_key: checkrPasted(), checkr_package: await checkrPackage() } : {}) });
r.get('/applications', wrap(async (req, res) => res.json(await listApplications())));
r.get('/applications/settings', wrap(async (req, res) => res.json(await settings(getSettings(), req.user))));
r.put('/applications/settings', wrap(async (req, res) => res.json(await settings(saveSettings(req.body), req.user))));
r.put('/applications/settings/checkr', requireMaster, wrap(async (req, res) => { await saveCheckrKey(req.body?.key); await noteKey('set'); res.json(await settings(getSettings(), req.user)); }));
r.delete('/applications/settings/checkr', requireMaster, wrap(async (req, res) => { removeCheckrKey(); await noteKey('removed'); res.json(await settings(getSettings(), req.user)); }));
r.put('/applications/settings/package', requireMaster, wrap(async (req, res) => { await saveCheckrPackage(req.body?.package); res.json(await settings(getSettings(), req.user)); }));
r.get('/applications/files/:id', wrap(async (req, res) => {
  const f = await db.prepare('SELECT file_path, file_name, file_mime FROM lease_application_files WHERE id = ?').get(Number(req.params.id) || 0);
  if (!f) throw bad('Not found', 404);
  sendDoc(req, res, f);
}));
r.get('/applications/:id', wrap(async (req, res) => res.json(await getApplication(req.params.id))));
r.get('/applications/:id/report', wrap(async (req, res) => {
  const a = await rowOf(req.params.id);
  if (!a.screening_report) throw bad('The report is not ready yet.', 404);
  const pdf = await reportPdf(a.screening_report, a.screening_live);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `inline; filename="background-check-${refOf(a.id)}.pdf"`);
  res.type('application/pdf').send(pdf);
}));
r.put('/applications/:id', wrap(async (req, res) => res.json(await saveOffice(req.params.id, req.body))));
r.post('/applications/:id/decision', wrap(async (req, res) => {
  const a = await decide(req.params.id, req.body, req.user.id);
  await import('./smsAuto.js').then((m) => m.onDecision(a)); // approved or denied, when that text is switched on
  res.json(a);
}));
r.post('/applications/:id/screening', wrap(async (req, res) => res.json(await startScreening(req.params.id))));
r.post('/applications/:id/screening/refresh', wrap(async (req, res) => res.json(await refreshScreening(req.params.id))));
r.post('/applications/:id/amrent', wrap(async (req, res) => res.json(await saveAmrent(req.params.id, req.body, req.user.id))));
r.delete('/applications/:id/amrent', wrap(async (req, res) => res.json(await removeAmrent(req.params.id))));
r.delete('/applications/:id', wrap(async (req, res) => res.json(await removeApplication(req.params.id))));
