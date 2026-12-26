import { Router } from 'express';
import multer from 'multer';
import { mkdirSync } from 'node:fs';
import { writeFile, readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { simpleParser } from 'mailparser';
import { db } from './db.js';
import { fileName } from './files.js';
import { DATA_DIR } from './config.js';
import { isMaster, listedAgents } from './access.js';
import { decrypt } from './secrets.js';
import { compose, sendRaw, friendlySmtp } from './smtp.js';
import { withMailbox, replySubject } from './imap.js';
import { mailText } from './mailText.js';
import { sendPush } from './push.js';
import { createTodo } from './todos.js';
import { renderPdf } from './replyDoc.js';
import { quoteOf } from './emailQuote.js';
import { needsModule, userModules } from './modules.js';
import { inbox, fileInSent, ownWords, claimTenantMail, checkTenantMail } from './tenantCare.js';
import { askSaifsys, actSaifsys, fileFromSaifsys, saifsysConfigured, saifsysActionsConfigured, dubaiDate } from './saifsys/client.js';
import { readReply, readDocs, advise, nextAsk, caseSummary, rewriteReply, teamEmail, replyIdeas, noticeEmail } from './leaseRenewalAi.js';
import { caseMailbox } from './caseMail.js';
import { leaseFile, leaseText } from './leases.js';
import { cleanAddresses, createDraft, decideDraft, logAction, MAX_RECIPIENTS } from './drafts.js';
import { kick as outboxKick } from './outbox.js';
import { cardExtras, markSeen } from './myAgentRenewals.js';
import { loadAddresses, isKnown, PEOPLE, SHARED, listAddresses } from './addressBook.js';

// Lease renewals: whoever has the module renews each lease with its tenant by email, from
// Reem, instead of the staff in saifsys. The list is saifsys's leases ending within 150 days.
//
//   Start      a person types the rent (any rent: our choice) and the cheques; Reem writes the
//              offer and its letter, they read it and tap Send. saifsys's own renewal workflow
//              is made then, at that rent, and marked notice_sent.
//   Replies    come back to the Tenant care inbox and are taken here. Reem reads each one, in
//              any language: what the tenant wants in one line, whether they are disputing it
//              (RERA, RDC, "not legal"), and a reply a person could send. The renewal then
//              waits for a person.
//   Answers    Accept, Counter (another rent), RERA index rent (when the tenant pushes back,
//              the rent the Rental Index allows), Not renewing, or a free reply. Each is an
//              email the person sees first; each moves saifsys's workflow along with it.
//   Papers     once agreed, the signed agreement and cheque photos the tenant sends are read
//              and checked against saifsys's own cheque schedule; what is wrong is listed and
//              the person sends it back with a tap, or marks the papers OK.
//   Convert    saifsys makes the new lease and its cheques with its own code, once; the
//              tenant is not emailed, and the person gets a to-do for the cheques and the Ejari.
//   Silence    Reem reminds a silent tenant by itself, ten days apart, twice; then the renewal
//              says No answer and waits for a person.
//
//   Advisors   the agents the master picks (Lawyer, Property Manager, RDC...) each read the
//              emails and the lease and give a short view and a reply a person could send,
//              when asked and by themselves on a tenant's dispute. They never file a case or
//              say whether an increase is legal. The RDC case pack is one PDF of the story and
//              its papers, for a person to upload to RDC.
//
// Automatic (the renewal's auto, on when the person gives the RERA index at Start): the
// person's one step is Start, with the increase the RERA index allows (rera_pct). Reem then
// sends the offer 120 days before the end (a renewal started earlier waits, 'scheduled'),
// and answers by itself: an acceptance gets the contract; a dispute, a counter or a request
// for less gets the RERA index rent (never a counter-offer of its own); papers that match
// are marked OK and renewed in saifsys; papers that do not are sent back, up to three times.
// Everything else (not renewing, a question, a second push-back after the index rent, no
// answer) waits for a person, with a push. Every step is on the renewal's timeline.
//
// Staff can step in at any time: Take over turns a renewal's auto off and they do it by
// hand, as before. When something breaks (saifsys, an email it cannot read, papers still
// wrong after three tries) Reem takes its own auto off and tells them. The master's Pause
// (settings.paused) stops Reem on every renewal at once.
//
// Later, the RERA check itself can be Reem's: the rent from the DLD Rental Index API is one
// more rent source (RENT_SOURCES), filling the slot the person's % fills now.

const DAYS_AHEAD = 120;   // the list: nothing further off than the day the offer goes (the user, 2026-11-02)
const SEND_AT = 120;      // days before the end the offer goes
const AUTO_FIXES = 3;
const DEFAULT_ADMIN = 1500; // the admin fee a renewal starts with     // papers sent back by Reem before a person looks
const REMIND_AFTER = 10;  // days of silence before each reminder
const REMINDERS = 2;
const DISPUTE_REMIND_AFTER = 25; // days of silence after our last email before a disputing tenant's reminder is ready (the user, 2026-11-14)
const DISPUTE_REMINDERS = 2;     // then No answer: more would read as pressure, and a dispute can turn on it
const EVERY = 3 * 60_000;
const DIR = `${DATA_DIR}/lease-renewals`;
const MAX_FILE = 10 * 1024 * 1024;
const FILE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const OPEN = ['offer_sent', 'negotiating', 'agreed', 'papers_ok'];
const NOW = 'extract(epoch from now())::bigint';
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

/**
 * Where the rent on offer comes from. A person types it today: 'manual' is our own choice
 * of rent, 'rera_index' the rent the RERA Rental Index allows, read off DLD's calculator
 * when a tenant pushes back. 'dld_api' is the same index read by Reem from DLD's API once
 * it is bought: indexRent() then answers instead of a person, and nothing else changes.
 */
export const RENT_SOURCES = {
  manual: 'Our offer',
  rera_index: 'RERA index rent',
  dld_api: 'RERA index rent (DLD API)',
};
/** The index rent from DLD's Rental Index API. Not connected: a person enters it. */
async function indexRent() { return null; }

// Everything that reaches outside, swappable for the tests.
const D = {
  ask: askSaifsys, act: actSaifsys, saifsysFile: fileFromSaifsys, readReply, readDocs, indexRent, advise, nextAsk, caseSummary, rewriteReply, replyIdeas, checkMail: checkTenantMail,
  send: sendRaw, file: fileInSent, fetch: fetchMessage, push: sendPush, todo: createTodo, actor: async () => (await inbox())?.email,
  mirror: (action, body) => saifsys(action, body),
  teamEmail, noticeEmail, mailbox: caseMailbox, kick: outboxKick,
  now: () => Date.now(),
};
export const useForTests = (over) => Object.assign(D, over);

// ---------- money and dates ----------

export const aed = (n) => `AED ${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const down100 = (n) => Math.floor(Number(n) / 100) * 100;
const today = () => dubaiDate(D.now());
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const secs = () => Math.floor(D.now() / 1000);

/** The index rent from the allowed increase: the current rent up by pct, rounded down to the hundred. */
export const indexRentFrom = (current, pct) => Math.max(Number(current), down100(Number(current) * (1 + Number(pct) / 100)));

// ---------- settings ----------

const DEFAULTS = { payee: null, actor_id: null, reminders: true, auto: {}, advisors: [], paused: false, bcc: ['accounts@ainalreempro.com'], rule_book: null };

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
/** The addresses copied silently on a renewal's emails: valid ones only, never the tenant's own. */
const bccFor = (s, r) => [...new Set((s.bcc || []).map((x) => String(x).trim().toLowerCase()))]
  .filter((x) => EMAIL.test(x) && x !== String(r.lease.email || '').toLowerCase());

export async function settings() {
  const s = await db.prepare('SELECT * FROM lease_renewal_settings WHERE id = 1').get();
  const out = s ? { ...DEFAULTS, ...s } : { ...DEFAULTS };
  // Never saved: the master's starting rules (the user, 2026-12-08). Saved empty stays empty.
  if (out.rule_book === null || out.rule_book === undefined) out.rule_book = DEFAULT_RULE_BOOK;
  return out;
}

// The rule book is a reference for the team on every renewal: the fees we charge by unit type,
// as ranges, and any other rule the master types. The page works the 5% VAT out. No AI reads
// it: replies and suggestions stay as they were (the user, 2026-12-08).
const FEES = (chiller) => `Room rent as per rera
Chiller fee (${chiller}) + vat
parking (3000 to 3500) + vat
admin (1500) + vat
Small storeroom (1200 to 1500) + vat
Big storeroom (1700 to 2000) + vat`;
export const DEFAULT_RULE_BOOK = `1br
${FEES('5000 to 7000')}
If the rent is under 50,000, try to adjust the price from the other charges.

2br
${FEES('6000 to 8000')}
If the rent is under 70,000, try to adjust the price from the other charges.`;

// ---------- the papers ----------

/**
 * The papers the tenant has sent so far against what saifsys will make: the signed agreement
 * and, for a lease paid by cheque, one cheque per payment in the schedule, the right amount,
 * dated within three days, payable to the landlord. Returns what is still missing and what
 * is wrong; both empty means it is complete.
 */
export function checkPapers(r, received, payee) {
  const missing = [];
  const wrong = [];
  if (received.agreement !== 'signed') missing.push(received.agreement === 'unsigned' ? 'your signature on the tenancy contract (the copy you sent is not signed)' : 'the signed tenancy contract');
  if (r.lease.payment_method === 'cheque' && r.quote) {
    const got = [...(received.cheques || [])];
    for (const want of r.quote.cheques) {
      const i = got.findIndex((g) => g.amount !== null && Math.abs(g.amount - want.amount) < 1 && g.date && Math.abs(daysBetween(want.date, g.date)) <= 3);
      if (i < 0) { missing.push(`a cheque of ${aed(want.amount)} dated ${longDate(want.date)}`); continue; }
      const [g] = got.splice(i, 1);
      if (payee && g.payee && !samePayee(g.payee, payee)) wrong.push(`The cheque of ${aed(g.amount)} dated ${longDate(g.date)} is payable to "${g.payee}". It must be payable to ${payee}.`);
      if (g.signed === false) wrong.push(`The cheque of ${aed(g.amount)} dated ${longDate(g.date)} is not signed.`);
    }
    for (const g of got) wrong.push(`A cheque of ${g.amount !== null ? aed(g.amount) : 'an amount we could not read'}${g.date ? ` dated ${longDate(g.date)}` : ''} does not match any payment in the schedule.`);
  }
  return { missing, wrong, complete: !missing.length && !wrong.length };
}

const letters = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const samePayee = (a, b) => { const x = letters(a); const y = letters(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

/**
 * Papers from one email added to what came before: a signed agreement stays signed, and a
 * cheque dated the same day as one sent before replaces it (a corrected cheque), whatever
 * its amount. A cheque with no readable date replaces one of the same amount and no date.
 */
export function addPapers(before, read) {
  const agreement = before.agreement === 'signed' || read.agreement === 'signed' ? 'signed'
    : before.agreement === 'unsigned' || read.agreement === 'unsigned' ? 'unsigned' : 'none';
  const cheques = [...(before.cheques || [])];
  for (const ch of read.cheques || []) {
    const i = cheques.findIndex((k) => (ch.date ? k.date === ch.date : !k.date && k.amount === ch.amount));
    if (i >= 0) cheques[i] = ch; else cheques.push(ch);
  }
  return { agreement, cheques };
}

// ---------- the renewals ----------

const N = (v) => (v === null || v === undefined ? null : Number(v));
const ROW = (r) => r && {
  ...r, offer: N(r.offer), agreed: N(r.agreed), tenant_offer: N(r.tenant_offer), rera_pct: N(r.rera_pct),
  last_out_at: N(r.last_out_at), last_in_at: N(r.last_in_at), created_at: N(r.created_at), updated_at: N(r.updated_at),
};
export const getRenewal = async (id) => {
  const r = ROW(await db.prepare('SELECT * FROM lease_renewals WHERE id = ?').get(Number(id) || 0));
  // A dispute reminder waiting for a person's Send, shown on the renewal.
  if (r) r.dispute_reminder = (await db.prepare(`SELECT n, created_at FROM lease_renewal_dispute_reminders WHERE renewal_id = ? AND status = 'ready'`).get(r.id)) || null;
  return r;
};

const JSON_COLS = ['lease', 'rent_source', 'quote', 'received', 'papers', 'plan'];
async function update(id, fields) {
  const keys = Object.keys(fields);
  await db.prepare(`UPDATE lease_renewals SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ${NOW} WHERE id = ?`)
    .run(...keys.map((k) => (JSON_COLS.includes(k) && fields[k] !== null ? JSON.stringify(fields[k]) : fields[k])), id);
  return getRenewal(id);
}

/** A line on the timeline that is not an email. */
async function step(r, title, { user = null, data = null } = {}) {
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, data, user_id, at) VALUES (?, 'step', ?, ?, ?, ?)`)
    .run(r.id, title, data ? JSON.stringify(data) : null, user?.id || null, secs());
  await mirror(r, `${title}${user?.name ? ` (${user.name})` : ''}`);
}

/** Who hears about renewals: the masters and everyone ticked for the module. */
async function holders() {
  const rows = await db.prepare(`SELECT id FROM users WHERE NOT disabled AND (role = 'master'
    OR (NOT external AND id IN (SELECT user_id FROM module_access WHERE module = 'renewals')))`).all();
  return rows.map((r) => r.id);
}

async function tell(r, body) {
  D.push(await holders(), { title: `${r.lease.building} ${r.lease.unit}`, body, url: `/?renewals=${r.id}`, tag: `renewal-${r.id}` })?.catch?.(() => {});
}

/** Something broke on an automatic renewal: Reem stops on it, says why, and staff take it from here. */
async function stopAuto(r, reason) {
  if (r.auto) {
    await update(r.id, { auto: false });
    await step(r, `Reem stopped: ${reason}`);
  }
  await tell(r, `Reem stopped on this lease: ${reason}. Please take it from here.`);
}

/** saifsys's leases ending within 150 days, as they are now. */
async function dueLeases() {
  const { leases = [] } = await D.ask('realestate', 'renewals_due', { days: DAYS_AHEAD });
  return leases;
}

/** saifsys's leases that ended and were not renewed, all of them or those ending between from and to. */
async function expiredLeases(from, to) {
  const ok = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : undefined);
  const { leases = [] } = await D.ask('realestate', 'renewals_expired', { from: ok(from), to: ok(to) });
  return leases;
}

/**
 * The unit of each expired lease as saifsys has it today. Staff rarely type a move-out
 * date, but they do mark the unit vacant or let it to someone new: either way the old
 * tenant has gone and the lease needs nothing more (the user, 2026-12-05).
 * Answers 'lease_id' → true for the leases that are dealt with.
 */
async function dealtWith(leases) {
  const { buildings = [] } = await D.ask('realestate', 'buildings_3d', {});
  const ids = new Map(buildings.map((b) => [b.name, b.id]));
  const units = new Map();
  for (const name of new Set(leases.map((l) => l.building))) {
    if (!ids.has(name)) continue;
    const { units: list = [] } = await D.ask('realestate', 'building_3d', { id: ids.get(name) }).catch(() => ({}));
    for (const u of list) units.set(`${name}|${String(u.unit).toUpperCase()}`, u);
  }
  const done = new Set();
  for (const l of leases) {
    const u = units.get(`${l.building}|${String(l.unit).toUpperCase()}`);
    if (!u) continue;
    if (u.status === 'vacant' || (u.lease && u.lease.start_date > l.start_date)) done.add(l.lease_id);
  }
  return done;
}

// ---------- the emails ----------

const subjectOf = (r) => `Lease renewal: ${r.lease.building}, Unit ${r.lease.unit}`;
const SIGN = ['', 'Kind regards,', 'Tenant Care Team'];
const dear = (r) => `Dear ${r.lease.tenant || 'Tenant'},`;

const schedule = (q) => q.cheques.map((ch, i) => `  ${i + 1}. ${longDate(ch.date)}: ${aed(ch.amount)}${ch.type !== 'rent' ? ' (renewal charges)' : ''}`);

/**
 * The offer, charge by charge: each with its VAT, the Ejari fee, the total, and the cheques.
 * When saifsys laid the cheques out Reem's way (fees, VAT and Ejari in the first; rent and
 * chiller split in whole dirhams) each cheque says what it is made of.
 */
function offerLines(q, rent) {
  const c = chargesOf(q);
  const rera = Number(q.rera) || 0;
  const total = q.grand_total != null ? round2(q.grand_total) : round2(c.total + rera);
  const parts = chequeParts(q, rent, c);
  return [
    `- Period: ${longDate(q.start_date)} to ${longDate(q.end_date)}`,
    `- Annual rent: ${aed(rent)}`,
    ...c.items.map((x) => `- ${x.label}: ${aed(x.amount)}${x.vat ? ` + ${c.onCharges ? '5% ' : ''}VAT ${aed(x.vat)} = ${aed(x.amount + x.vat)}` : ''}`),
    // The VAT total only adds something with two or more charges carrying VAT: with one, its
    // own line already shows it ("Chiller fee: AED 6,000 + 5% VAT AED 300 = AED 6,300").
    ...(c.vat && !(c.onCharges && c.items.filter((x) => x.vat).length === 1) ? [`- ${c.onCharges ? 'Total VAT' : 'VAT'}: ${aed(c.vat)}`] : []),
    ...(rera ? [`- Ejari fee: ${aed(rera)}`] : []),
    `- Total: ${aed(total)}`,
    `- Payment by ${q.cheques.length} cheque${q.cheques.length > 1 ? 's' : ''}:`,
    ...(parts || schedule(q)),
  ];
}

/**
 * Each cheque and what it is made of, when the cheques are laid out Reem's way: the first
 * carries the rent and chiller left over from whole dirhams, every fee with its VAT and the
 * Ejari fee; the others the rent and chiller alone. null when saifsys's cheques are not
 * laid out so (a renewal started before), and the plain list is shown instead.
 */
export function chequeParts(q, rent, c = chargesOf(q)) {
  const ch = q.cheques || [];
  const n = ch.length;
  if (!n || ch.some((x) => x.type !== 'rent')) return null;
  const chiller = c.items.find((x) => x.key === 'chiller');
  const chAmount = chiller?.amount || 0;
  const rentPer = Math.floor(rent / n);
  const chPer = Math.floor(chAmount / n);
  const per = rentPer + chPer;
  const rera = Number(q.rera) || 0;
  const firstRent = round2(rent - rentPer * (n - 1));
  const firstCh = round2(chAmount - chPer * (n - 1));
  const fees = c.items.filter((x) => x.key !== 'chiller');
  const first = round2(firstRent + firstCh + (chiller?.vat || 0) + fees.reduce((t, x) => t + x.amount + x.vat, 0) + rera);
  if (Math.abs(ch[0].amount - first) > 0.05 || ch.slice(1).some((x) => Math.abs(x.amount - per) > 0.01)) return null;
  const firstBits = [
    `rent ${aed(firstRent)}`,
    ...(chiller ? [`chiller ${aed(firstCh)}`, ...(chiller.vat ? [`chiller VAT ${aed(chiller.vat)}`] : [])] : []),
    ...fees.map((x) => `${x.label.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}${x.vat ? ' with VAT' : ''} ${aed(x.amount + x.vat)}`),
    ...(rera ? [`Ejari fee ${aed(rera)}`] : []),
  ];
  const restBits = chiller ? ` (rent ${aed(rentPer)} + chiller ${aed(chPer)})` : '';
  return ch.map((x, i) => (i === 0
    ? `  1. ${longDate(x.date)}: ${aed(x.amount)} (${firstBits.join(' + ')})`
    : `  ${i + 1}. ${longDate(x.date)}: ${aed(x.amount)}${restBits}`));
}

/** The renewal's charges one by one, as saifsys charges them. */
const CHARGES = [['chiller', 'Chiller fee'], ['admin', 'Admin fee'], ['parking', 'Additional parking slot'], ['small_store', 'Small storeroom'], ['big_store', 'Big storeroom'], ['ev', 'EV charger'], ['pest', 'Pest control & cleaning']];
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/**
 * The charges, their VAT and the total, from saifsys's own quote. The VAT is what saifsys
 * added (its grand total less the rent, the charges and the Ejari fee), never worked out
 * here, so it is always what the tenant will be asked to pay. Each charge carries its share
 * of it, the last taking what rounding leaves, so the shares add up to saifsys's VAT.
 */
export function chargesOf(q) {
  const f = q?.fees || {};
  const items = CHARGES.filter(([k]) => Number(f[k]) > 0).map(([k, label]) => ({ key: k, label, amount: round2(f[k]), vat: 0 }));
  const base = round2(items.reduce((t, c) => t + c.amount, 0));
  const rent = Number(q?.proposed_rent) || 0;
  const vat = q?.grand_total != null ? Math.max(0, round2(Number(q.grand_total) - rent - base - (Number(q.rera) || 0))) : 0;
  // 5% of the charges alone: say so, so nobody thinks the rent carries VAT.
  const onCharges = base > 0 && Math.abs(vat - round2(base * 0.05)) < 0.02;
  if (onCharges) {
    let left = vat;
    items.forEach((x, i) => { x.vat = i === items.length - 1 ? round2(left) : round2(x.amount * 0.05); left -= x.vat; });
  }
  return { items, base, vat, onCharges, total: round2(rent + base + vat) };
}

const offerText = (r, q, rent) => [dear(r), '',
  `Your tenancy of ${r.lease.building}, Unit ${r.lease.unit} ends on ${longDate(r.lease.end_date)}, and we would be glad to renew it.`, '',
  'Our renewal offer:', ...offerLines(q, rent), '',
  `Please reply to this email by ${replyBy()}:`,
  '- to accept, simply reply "I accept";',
  '- or tell us what you would like to propose.', ...SIGN].join('\n');

const counterText = (r, q, rent) => [dear(r), '',
  'Thank you for your reply.', '',
  `We have looked at it carefully and can offer the renewal at ${aed(rent)} a year:`,
  ...offerLines(q, rent), '',
  'Please reply to this email to accept, or let us know your thoughts.', ...SIGN].join('\n');

const indexText = (r, q, rent) => [dear(r), '',
  'Thank you for your reply.', '',
  `We have reviewed the rent against the RERA Rental Index for your unit, and we offer the renewal at ${aed(rent)} a year, as the index allows:`,
  ...offerLines(q, rent), '',
  'Please reply to this email to accept.', ...SIGN].join('\n');

const agreedText = (r, q, rent, payee) => [dear(r), '',
  `Thank you. We are pleased to confirm the renewal of ${r.lease.building}, Unit ${r.lease.unit} at ${aed(rent)} a year.`, '',
  'To complete it, please reply to this email with:',
  '1. The attached tenancy contract, signed (a scan or a clear photo of each page is fine).',
  ...(r.lease.payment_method === 'cheque' ? [`2. Clear photos of the cheques below${payee ? `, payable to ${payee}` : ''}:`, ...schedule(q)] : []),
  ...(q.required_documents_text ? ['', 'And, if they have changed or expired since your last contract:', ...q.required_documents_text.split('\n').filter(Boolean).map((d) => `- ${d}`)] : []), '',
  ...(r.lease.payment_method === 'cheque' ? ['Please keep the original cheques ready: we will collect them before the new term starts.', ''] : []),
  ...SIGN.slice(1)].join('\n');

const fixText = (r, check) => [dear(r), '',
  'Thank you for sending these. To complete your renewal:', '',
  ...(check.wrong.length ? ['Please correct:', ...check.wrong.map((w) => `- ${w}`), ''] : []),
  ...(check.missing.length ? ['Still missing:', ...check.missing.map((m) => `- ${m[0].toUpperCase()}${m.slice(1)}`), ''] : []),
  'Please reply to this email with them.', ...SIGN].join('\n');

const doneText = (r) => [dear(r), '',
  `Your renewal of ${r.lease.building}, Unit ${r.lease.unit} is complete: ${aed(r.agreed)} a year from ${longDate(r.quote.start_date)} to ${longDate(r.quote.end_date)}.`, '',
  r.lease.payment_method === 'cheque' ? 'We will be in touch to collect the original cheques, and we will register the new tenancy contract with Ejari.' : 'We will register the new tenancy contract with Ejari.', '',
  'Thank you for staying with us.', ...SIGN].join('\n');

const notRenewingText = (r) => [dear(r), '',
  `Thank you for letting us know that you will not renew your tenancy of ${r.lease.building}, Unit ${r.lease.unit}.`, '',
  `Your tenancy ends on ${longDate(r.lease.end_date)}. Our team will contact you about the move-out inspection and the handover of the keys.`,
  ...SIGN].join('\n');

/**
 * The words of a reply between our own greeting and sign-off. The AI sometimes starts its
 * words with its own "Dear Hoda," or ends with "Kind regards", which doubled them in the
 * email, so any it put in are taken off first.
 */
export function replyWords(words) {
  let w = String(words || '').trim();
  w = w.replace(/^(?:dear|hello|hi)\b[^,\n]{0,80},\s*/i, '');
  w = w.replace(/(?:^|\n)[ \t]*(?:(?:kind|best|warm) regards|regards|sincerely|yours sincerely),?[ \t]*(?:\n[^\n]{0,60}){0,2}\s*$/i, '').trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
}
const replyText = (r, words) => [dear(r), '', replyWords(words), ...SIGN].join('\n');

const reminderText = (r, payee) => (['agreed', 'papers_ok'].includes(r.status)
  ? [dear(r), '', `A reminder that your renewal of ${r.lease.building}, Unit ${r.lease.unit} at ${aed(r.agreed)} a year is waiting for:`,
    ...checkPapers(r, r.received || {}, payee).missing.map((m) => `- ${m}`), '', 'Please reply to this email with them.', ...SIGN].join('\n')
  : [dear(r), '', `A reminder about the renewal of your tenancy of ${r.lease.building}, Unit ${r.lease.unit}, which ends on ${longDate(r.lease.end_date)}.`, '',
    `Our offer is ${aed(r.offer)} a year. Please reply to this email to accept, or tell us what you would like to propose.`, ...SIGN].join('\n'));

/** To a disputing tenant gone quiet: only that we wrote and wait for an answer. No offer, no argument, nothing new. */
const disputeReminderText = (r) => [dear(r), '',
  `We wrote to you${r.last_out_at ? ` on ${longDate(dubaiDate(r.last_out_at * 1000))}` : ''} about the renewal of your tenancy of ${r.lease.building}, Unit ${r.lease.unit}, and we have not heard back from you.`, '',
  'Please reply to our email below.', ...SIGN].join('\n');

const keep = async (renewalId, eventId, { name, mime, buffer }) => {
  mkdirSync(DIR, { recursive: true });
  const path = `${DIR}/${randomUUID()}.${FILE_TYPES[mime]}`;
  await writeFile(path, buffer);
  const { id } = await db.prepare('INSERT INTO lease_renewal_files (renewal_id, event_id, name, mime, path) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .run(renewalId, eventId, String(name || 'file').slice(0, 200), mime, path);
  return id;
};

/**
 * One email to the tenant, on the renewal's thread, and its line on the timeline. Saved with
 * its exact bytes first, so a failure is retried with the same Message-ID by the next tick.
 */
async function mail(r, { title, text, attachments = [], user = null, data = null }) {
  const acc = await inbox();
  const thread = await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND message_id IS NOT NULL ORDER BY id`).all(r.id);
  const ids = thread.map((t) => t.message_id);
  const subject = ids.length ? replySubject(subjectOf(r)) : subjectOf(r);
  const bcc = bccFor(await settings(), r);
  const { quote, cc } = await onThread(r, acc, bcc);
  const m = await compose({
    from: { name: 'Tenant Care', address: acc ? acc.email : 'tenant-care@invalid' }, to: [r.lease.email], cc, bcc, subject, text, attachments, quote,
    ...(ids.length ? { inReplyTo: ids[ids.length - 1], references: ids.join(' ') } : {}),
  });
  const { id } = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, raw, status, error, data, user_id, at)
    VALUES (?, 'out', ?, ?, ?, ?, ?, 'failed', ?, ?, ?, ?) RETURNING id`)
    .run(r.id, title, text, subject, m.messageId, m.raw, acc ? 'Not sent yet' : 'The Tenant care inbox is not connected.',
      data ? JSON.stringify(data) : null, user?.id || null, secs());
  for (const a of attachments) await keep(r.id, id, { name: a.filename, mime: a.contentType, buffer: Buffer.from(a.content, 'base64') });
  await update(r.id, { last_out_at: secs() });
  if (acc) await deliver(acc, id, m);
  // A tenant who was answering in the portal reads our email there too.
  await mirror(r, `Email to the tenant: ${title}`, { text, toTenant: r.portal_seen !== null && r.portal_seen !== undefined });
  return id;
}

/** The last email on the renewal's thread, parsed: its saved bytes, or the tenant's from the inbox. */
async function lastOnThread(renewalId) {
  const e = await db.prepare(`SELECT kind, ref, raw FROM lease_renewal_events WHERE renewal_id = ? AND message_id IS NOT NULL AND kind IN ('in', 'out')
    ORDER BY id DESC LIMIT 1`).get(renewalId);
  if (!e) return null;
  // An email brought in from before a takeover keeps its own bytes, whoever wrote it.
  if (e.raw) return simpleParser(e.raw);
  return e.kind === 'in' && e.ref ? D.fetch(e.ref) : null;
}

/**
 * What a reply carries from the thread, like Reply All in Outlook: the last email quoted
 * underneath, and everyone else who was on it kept on Cc (someone the tenant copied in, a
 * colleague we copied before). Never the tenant twice, never our own inbox, never a Bcc.
 * Without these a renewal reply arrived as a few lines with no history, to the tenant only.
 * A thread that cannot be read sends the email as it is, rather than not at all.
 */
async function onThread(r, acc, bcc = []) {
  let last = null;
  try { last = await lastOnThread(r.id); } catch (e) { console.warn('[lease renewals] could not read the thread:', e.message); }
  if (!last) return { quote: null, cc: [] };
  const skip = new Set([String(r.lease.email || '').toLowerCase(), String(acc?.email || '').toLowerCase(), ...bcc]);
  const cc = [...new Set([last.from, last.to, last.cc].flatMap((f) => (f?.value || []).map((a) => String(a.address || '').trim().toLowerCase())))]
    .filter((x) => EMAIL.test(x) && !skip.has(x)).slice(0, 10);
  return { quote: quoteOf(last), cc };
}

// Emails being handed to the mail server right now. Staff tapping Send and the clock's retry
// can reach the same email together; without this the tenant got it twice.
const delivering = new Set();
const MAX_TRIES = 12; // about a day and a half of retries, further apart each time

async function deliver(acc, id, m) {
  if (delivering.has(id)) return;
  delivering.add(id);
  try {
    await D.send(acc, decrypt(acc.password_enc), m);
    await db.prepare(`UPDATE lease_renewal_events SET status = 'sent', error = NULL WHERE id = ?`).run(id);
    await D.file(acc, m.raw).catch((e) => console.warn('[lease renewals] could not file in Sent:', e.message));
  } catch (e) {
    const row = await db.prepare(`UPDATE lease_renewal_events SET status = 'failed', error = ?, tries = tries + 1, tried_at = ? WHERE id = ? RETURNING tries`)
      .get(String(friendlySmtp(e, acc.smtp_host)).slice(0, 500), secs(), id);
    if (row?.tries >= MAX_TRIES) {
      await db.prepare(`UPDATE lease_renewal_events SET error = error || ' Reem has stopped trying: check the address and email the tenant by hand.' WHERE id = ?`).run(id);
    }
  } finally { delivering.delete(id); }
}

/** Emails that could not go out, tried again with the same bytes: 3 minutes after the first
 *  failure, then twice as long each time (at most 6 hours apart), and never for a renewal that
 *  has ended, so a reconnected inbox does not send old offers to a tenant who already said no. */
export async function resend() {
  const acc = await inbox();
  if (!acc) return 0;
  const rows = await db.prepare(`SELECT e.id, e.raw, r.lease FROM lease_renewal_events e JOIN lease_renewals r ON r.id = e.renewal_id
    WHERE e.kind = 'out' AND e.status = 'failed' AND e.tries < ?
      AND r.status NOT IN ('converted', 'not_renewing', 'closed', 'notice')
      AND (e.tried_at IS NULL OR e.tried_at <= ? - LEAST(180 * power(2, e.tries - 1), 21600))
    ORDER BY e.id LIMIT 20`).all(MAX_TRIES, secs());
  const s = await settings();
  for (const x of rows) {
    // Whoever the email was copied to is in its own Cc line; the retry reaches them too.
    const cc = await simpleParser(x.raw).then((p) => (p.cc?.value || []).map((a) => a.address).filter(Boolean)).catch(() => []);
    await deliver(acc, x.id, { raw: x.raw, envelope: { from: acc.email, to: [x.lease.email, ...cc, ...bccFor(s, x)] } });
  }
  return rows.length;
}

// ---------- saifsys ----------

/**
 * saifsys records each step under one of its users, found by email. Renewals are Tenant
 * care's, so they are recorded as the saifsys user with the Tenant care inbox's email,
 * never as the person who tapped.
 */
async function actingEmail() {
  const email = String((await D.actor()) || '').trim().toLowerCase();
  if (!email) throw bad('The Tenant care inbox is not connected, so saifsys cannot record the renewal. Connect it under Tenant care.', 409);
  return email;
}

const saifsys = async (action, body) => D.act('realestate_renewal', action, { email: await actingEmail(), ...body });

/**
 * The story kept in saifsys too, so anyone opening the renewal there sees it: a line on its
 * log for each email and step (the email itself in its notes), and the tenant's papers with
 * its tenant uploads. Never in the way: a copy that fails is only noted in the server log.
 */
async function mirror(r, message, { text = null, files = [], toTenant = false } = {}) {
  if (!r.workflow_id) return;
  try {
    // toTenant: on a renewal taken over from the staff, saifsys also shows the text to the tenant in the portal.
    await D.mirror('note', { workflow_id: r.workflow_id, message: message.slice(0, 500), ...(text ? { text } : {}), ...(toTenant && text ? { to_tenant: true } : {}) });
    for (const f of files) await D.mirror('file', { workflow_id: r.workflow_id, name: f.name, mime: f.mime, data: f.data });
  } catch (e) {
    console.warn(`[lease renewals] could not copy to saifsys renewal #${r.workflow_id}:`, e.message);
  }
}

/** saifsys's own cheques and charges for a renewal at this rent. Nothing is saved. */
/** The charges to ask saifsys for: null keeps the old lease's, 0 is none. */
const feesOf = (f = {}) => ({
  admin_fees: f.admin ?? null, chiller_charges: f.chiller ?? null,
  additional_parking_fee: f.parking ?? null, small_store_fee: f.small_store ?? null, big_store_fee: f.big_store ?? null,
  ev_fee: f.ev ?? null, pest_fee: f.pest ?? null,
});

async function quoteFor(lease, rent, cheques, fees) {
  const { quote } = await saifsys('quote', { lease_id: lease.lease_id, end_date: lease.end_date, rent, cheques, ...feesOf(fees) });
  return quote;
}

/** The fees a new renewal of this lease starts with (the old lease's), for the Start box. */
export async function startFees(leaseId) {
  const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId));
  if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
  const q = await quoteFor(lease, Math.round(Number(lease.annual_rent)) || 1, lease.cheques || 4);
  // saifsys's VAT on the extra charges for this building: 5%, or none where it is switched off.
  const c = chargesOf(q);
  const vatRate = c.base > 0 && c.vat === 0 ? 0 : 5;
  // The admin fee starts at 1,500 for every renewal (the user's rule); the person can change it.
  return { ...(q.fees || { admin: 0, chiller: 0, chiller_shown: false }), admin: DEFAULT_ADMIN, vat_rate: vatRate, rera: Number(q.rera) || 0 };
}

// ---------- what a person does: a draft first, then Send ----------

/**
 * Each answer to a tenant. draft() writes the email for the person to read (and change);
 * send() sends what they approved and moves the renewal, and saifsys, along. start opens
 * a renewal; the rest act on one.
 */
const ACTIONS = {
  start: { from: null, title: (rent) => `Offer sent · ${aed(rent)}` },
  counter: { from: ['offer_sent', 'negotiating'], title: (rent) => `Counter-offer · ${aed(rent)}` },
  index: { from: ['offer_sent', 'negotiating'], title: (rent) => `RERA index rent offered · ${aed(rent)}` },
  accept: { from: ['offer_sent', 'negotiating'], title: (rent) => `Agreed · ${aed(rent)}` },
  not_renewing: { from: ['offer_sent', 'negotiating', 'agreed', 'papers_ok'], title: () => 'Not renewing: leaves when the lease ends' },
  // Renewed too: staff still write to the tenant after (the signed contract, the Ejari).
  reply: { from: [...OPEN, 'converted'], title: () => 'Reply sent' },
  remind: { from: ['offer_sent', 'negotiating', 'agreed'], title: () => 'Dispute reminder sent' },
  fix: { from: ['agreed'], title: () => 'Asked to fix the papers' },
  convert: { from: ['agreed', 'papers_ok'], title: (rent) => `Renewed in saifsys · ${aed(rent)}` },
};

// The steps whose email may carry new admin and chiller fees.
const CHARGE_STEPS = ['counter', 'accept'];

const rentOf = (v) => {
  const n = Math.round(Number(v));
  if (!(n > 0)) throw bad('Type the yearly rent in AED.');
  return n;
};

/** The renewal (or, for start, the lease) a draft or a send is about, and the figures it needs. */
async function prepare({ id, lease_id: leaseId, action, rent, cheques, pct, rera_pct: rawPct, words, admin_fees: adminFee, chiller_charges: chillerFee,
  additional_parking_fee: parkingFee, small_store_fee: smallFee, big_store_fee: bigFee, ev_fee: evFee, pest_fee: pestFee }) {
  const a = ACTIONS[action];
  if (!a) throw bad('Unknown step.');
  const s = await settings();
  let r;
  if (action === 'start') {
    const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId));
    if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
    if (lease.saifsys_renewal) throw bad(`The staff already have a renewal for this lease in saifsys (${lease.saifsys_renewal}).`, 409);
    if (lease.saifsys_rejected) throw bad('The staff rejected this renewal in saifsys. Open it and tap Take over to carry it on here.', 409);
    if (!String(lease.email || '').includes('@')) throw bad('saifsys has no email for this tenant. Add it in saifsys first.', 409);
    const h = await holdOf(lease.lease_id, lease.end_date);
    if (h) throw heldError(h);
    // A saved draft of the offer is no start: it is finished from here.
    if (await db.prepare(`SELECT 1 FROM lease_renewals WHERE lease_id = ? AND end_date = ? AND status <> 'draft'`).get(lease.lease_id, lease.end_date)) throw bad('This renewal has already started.', 409);
    r = { id: null, lease, status: null };
  } else {
    r = await getRenewal(id);
    if (!r) throw bad('Renewal not found', 404);
    if (!a.from.includes(r.status)) throw bad(`This renewal is ${r.status.replace('_', ' ')}: that step is not open.`, 409);
  }
  const n = Math.min(12, Math.max(1, Math.round(Number(cheques) || r.cheques || r.lease.cheques || 4)));
  let amount = null;
  let source = null;
  if (action === 'start' || action === 'counter') { amount = rentOf(rent); source = { kind: 'manual' }; }
  if (action === 'index') {
    const api = await D.indexRent(r.lease);
    if (api) { amount = api.rent; source = { kind: 'dld_api', ...api }; }
    else if (pct !== undefined && pct !== null && pct !== '') {
      const p = Number(pct);
      if (!(p >= 0 && p <= 20)) throw bad('The increase the index allows is 0 to 20%.');
      amount = indexRentFrom(r.lease.annual_rent, p); source = { kind: 'rera_index', pct: p };
    } else { amount = rentOf(rent); source = { kind: 'rera_index' }; }
  }
  if (action === 'accept') amount = rent ? rentOf(rent) : (r.tenant_offer ?? r.offer);
  if (action === 'convert') amount = r.agreed;
  // Start takes the fees the person typed; later steps keep the renewal's.
  const fee = (v) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.round(Number(v) * 100) / 100));
  let fees = action === 'start' ? { admin: fee(adminFee), chiller: fee(chillerFee), parking: fee(parkingFee), small_store: fee(smallFee), big_store: fee(bigFee), ev: fee(evFee), pest: fee(pestFee) }
    // A renewal started before pest control came in has none: left out, saifsys would add the old lease's.
    : r.quote?.fees && { pest: 0, ...r.quote.fees };
  // A counter-offer or the agreement may change the admin and chiller fees (the tenant agreed
  // to other charges than offered). Only these two; the rest stay as the renewal has them.
  let feesChanged = false;
  if (CHARGE_STEPS.includes(action) && fees) {
    const admin = fee(adminFee);
    const chiller = fees.chiller_shown ? fee(chillerFee) : null;
    if (admin !== null && admin !== round2(fees.admin)) { fees = { ...fees, admin }; feesChanged = true; }
    if (chiller !== null && chiller !== round2(fees.chiller)) { fees = { ...fees, chiller }; feesChanged = true; }
  }
  const quote = amount && action !== 'convert'
    ? (action !== 'accept' || amount !== r.offer || !r.quote || feesChanged ? await quoteFor(r.lease, amount, n, fees) : r.quote)
    : r.quote;
  // saifsys must price the fees asked for. An older saifsys reads an admin fee of 0 as "keep
  // the old one": stopped here, so no email ever shows the tenant figures saifsys will not use.
  if (feesChanged && quote && (round2(quote.fees?.admin) !== round2(fees.admin) || round2(quote.fees?.chiller) !== round2(fees.chiller))) {
    throw bad(`saifsys priced the admin fee at ${aed(quote.fees?.admin || 0)} and the chiller at ${aed(quote.fees?.chiller || 0)}, not what you typed, so nothing was sent. saifsys needs its update for changing fees.`, 409);
  }

  let text;
  if (action === 'start') text = offerText(r, quote, amount);
  if (action === 'counter') text = counterText(r, quote, amount);
  if (action === 'index') text = indexText(r, quote, amount);
  // The agreement is saifsys's own tenancy contract for the new lease, made when it is sent.
  if (action === 'accept') text = agreedText(r, quote, amount, s.payee);
  if (action === 'not_renewing') text = notRenewingText(r);
  if (action === 'reply') text = replyText(r, words || '');
  if (action === 'remind') text = disputeReminderText(r);
  if (action === 'fix') text = fixText(r, r.papers || checkPapers(r, r.received || {}, s.payee));
  if (action === 'convert') text = doneText(r);
  // Start: the increase the RERA index allows, as the person read it off DLD's calculator.
  let rera = null;
  if (action === 'start' && rawPct !== undefined && rawPct !== null && rawPct !== '') {
    rera = Number(rawPct);
    if (!(rera >= 0 && rera <= 20)) throw bad('The increase the RERA index allows is 0 to 20%.');
  }
  const sendOn = action === 'start' ? sendDate(r.lease) : null;
  return { r, a, s, amount, cheques: n, source, quote, fees, feesChanged, text, rera, sendOn: sendOn > today() ? sendOn : null };
}

/** The day the offer goes: 120 days before the lease ends. */
const sendDate = (lease) => addDays(lease.end_date, -SEND_AT);
const replyBy = () => longDate(addDays(today(), 14));

const contractName = (r) => `Tenancy contract - ${r.lease.building} ${r.lease.unit}.pdf`.replace(/[\\/:*?"<>|]+/g, '-');

// ---------- a renewal the staff ran in saifsys, taken over ----------
//
// The staff started it in saifsys and stopped: rejected it, or left it unfinished. A person
// taps Take over and it is Reem's from there: the same saifsys renewal (opened again if it
// was rejected, locked for the staff), not a new offer, so the tenant is not asked twice.
// What happened in saifsys comes along as the first lines of the timeline. The tenant keeps
// the tenant portal: what they do there comes in like an email (checkPortal), and what Reem
// emails them is shown there too (mirror's toTenant). Reem never takes one over by itself.

// saifsys's names for a step, said plainly, for the timeline.
const SAIFSYS_STEP = {
  admin_send_renewal_notice: 'sent the renewal notice', notice_opened: 'opened the notice', acknowledged: 'acknowledged the notice',
  decision_accept: 'accepted the offer', decision_negotiate: 'asked to discuss', decision_reject: 'said no to the renewal',
  negotiation_message_tenant: 'wrote', negotiation_finalize_accept: 'accepted the offer', negotiation_finalize_reject: 'said no to the renewal',
  admin_reject: 'rejected the renewal', admin_negotiation_reply: 'replied to the tenant', document_uploaded: 'uploaded a paper',
  contract_opened: 'opened the contract', electronic_sign: 'signed the contract',
};
// What a tenant does in the portal that is an answer to us, and what each means said out loud.
const PORTAL_ANSWER = {
  decision_accept: 'I accept the renewal offer.', negotiation_finalize_accept: 'I accept the renewal offer.',
  decision_reject: 'I do not want to renew.', negotiation_finalize_reject: 'I do not want to renew.',
  decision_negotiate: '', negotiation_message_tenant: '',
};
const STAFF_ANSWER = ['admin_negotiation_reply', 'reem_email'];
const isAnswer = (e) => e.tenant && e.type in PORTAL_ANSWER;
// The portal fills "Decision: accept" when the tenant typed nothing: not their words.
const typed = (e) => (/^Decision: /.test(e.text || '') ? '' : String(e.text || '').trim());
const portalWords = (e) => [PORTAL_ANSWER[e.type], typed(e)].filter(Boolean).join(' ') || 'I would like to discuss the offer.';

/** What the tenant did in the portal, kept as an email from them is: read by Reem on the next pass. */
const portalIn = (r, e) => db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, status, data, at)
  VALUES (?, 'in', 'Tenant wrote in the portal', ?, 'new', ?, ?)`).run(r.id, portalWords(e), JSON.stringify({ via: 'portal', saifsys_event: e.id }), e.ts || secs());

/** A line of saifsys's log on the timeline, under the moment it happened. Not copied back to saifsys. */
const portalStep = (r, e) => {
  const did = SAIFSYS_STEP[e.type] || String(e.type).replace(/_/g, ' ');
  const said = e.tenant && typed(e) && e.type !== 'document_uploaded' ? `: “${typed(e).slice(0, 300)}”` : '';
  return db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, data, at) VALUES (?, 'step', ?, ?, ?)`)
    .run(r.id, `${e.tenant ? 'Tenant, in the portal' : `${e.by || 'Staff'}, in saifsys`}: ${did}${said}`, JSON.stringify({ via: e.tenant ? 'portal' : 'saifsys', saifsys_event: e.id }), e.ts || secs());
};

/**
 * A saifsys line on the timeline, opened: what saifsys holds about it. For "sent the renewal
 * notice", the email (to whom, the subject, sent or failed) and whether the notice PDF can be
 * opened, with the offer it made and when the tenant first opened it. saifsys keeps no wording
 * of the notice email, so the PDF is the notice itself. Read when tapped, never kept.
 */
export async function saifsysStep(renewalId, eventId) {
  const r = await getRenewal(renewalId);
  if (!r) throw bad('Not found', 404);
  const ev = await db.prepare(`SELECT id, at, data FROM lease_renewal_events WHERE id = ? AND renewal_id = ? AND data->>'saifsys_event' IS NOT NULL`).get(Number(eventId) || 0, r.id);
  if (!ev) throw bad('That line did not come from saifsys.', 404);
  const { renewals = [] } = await D.ask('realestate', 'renewal_history', { lease_id: r.lease_id });
  const w = renewals.find((x) => x.workflow_id === r.workflow_id);
  const e = w?.events?.find((x) => x.id === Number(ev.data.saifsys_event));
  if (!w || !e) throw bad('saifsys no longer has this line.', 404);
  const isNotice = e.type === 'admin_send_renewal_notice';
  // The notice email this line is about: the one sent nearest to it (a notice sent twice has two).
  const emails = w.notice?.emails || [];
  const email = isNotice && emails.length ? emails.reduce((a, b) => (Math.abs(b.ts - e.ts) < Math.abs(a.ts - e.ts) ? b : a)) : null;
  return {
    type: e.type, text: e.text || null, by: e.by || null, at: e.ts || Number(ev.at), tenant: !!e.tenant,
    renewal: {
      workflow_id: w.workflow_id, status: w.status, current_rent: w.current_rent, proposed_rent: w.proposed_rent, cheques: w.cheques,
      notice_sent_by: w.notice_sent_by, tenant_opened_at: w.tenant_opened_at, tenant_decision: w.tenant_decision,
    },
    // saifsys's door before 2026-12-21 sends no notice details at all: said so, not "no email".
    notice: isNotice ? { pdf: !!w.notice?.pdf, email, sent_times: emails.length, known: !!w.notice } : null,
  };
}

/** The notice PDF saifsys made for this renewal (the latest, as attached to its last email). */
export async function saifsysNoticeFile(renewalId) {
  const r = await getRenewal(renewalId);
  if (!r?.workflow_id) throw bad('Not found', 404);
  const res = await D.saifsysFile('realestate', 'renewal_notice_file', { workflow_id: r.workflow_id });
  return { buffer: Buffer.from(await res.arrayBuffer()), name: `Renewal notice ${r.lease?.building || ''} ${r.lease?.unit || ''}`.replace(/\s+/g, ' ').trim() + '.pdf' };
}

/** saifsys's log for the renewal Reem has: every line, oldest first. */
async function saifsysLog(leaseId, workflowId) {
  const { renewals = [] } = await D.ask('realestate', 'renewal_history', { lease_id: leaseId });
  return (renewals.find((x) => x.workflow_id === workflowId)?.events || []).filter((e) => e.id);
}

/** A person takes over the renewal the staff ran in saifsys. Nothing is sent to the tenant. */
export async function takeover(user, leaseId) {
  const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId));
  if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
  if (!lease.saifsys_renewal && !lease.saifsys_rejected) throw bad('The staff have no renewal for this lease in saifsys. Start it here instead.', 409);
  if (!String(lease.email || '').includes('@')) throw bad('saifsys has no email for this tenant. Add it in saifsys first.', 409);
  if (await db.prepare('SELECT 1 FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(lease.lease_id, lease.end_date)) throw bad('This renewal is already in Reem.', 409);

  // saifsys first: safe to ask again, so a failure further down is put right by tapping again.
  const { renewal: w } = await saifsys('takeover', { lease_id: lease.lease_id, end_date: lease.end_date });
  const rent = Number(w.proposed_rent);
  // Priced with the charges the staff set, so the cheques are the ones the tenant was shown.
  const quote = await quoteFor(lease, rent, w.cheques, w.fees);
  const log = await saifsysLog(lease.lease_id, w.workflow_id);

  const made = await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, offer, cheques, rent_source, quote, started_by, auto, workflow_id, portal_seen)
    VALUES (?, ?, ?, 'negotiating', ?, ?, ?, ?, ?, false, ?, ?) ON CONFLICT (lease_id, end_date) DO NOTHING RETURNING id`)
    .get(lease.lease_id, lease.end_date, JSON.stringify(lease), rent, w.cheques, JSON.stringify({ kind: 'saifsys' }), JSON.stringify(quote),
      user?.id || null, w.workflow_id, Math.max(0, ...log.map((e) => e.id)));
  if (!made) throw bad('This renewal is already in Reem.', 409);
  const r = await getRenewal(made.id);

  // The tenant's last word, if nobody answered it: Reem reads it like an email, so it waits for a person.
  const talk = log.filter((e) => isAnswer(e) || STAFF_ANSWER.includes(e.type));
  const open = talk.length && isAnswer(talk[talk.length - 1]) ? talk[talk.length - 1] : null;
  for (const e of log) {
    if (e.type === 'reem_takeover') continue; // said below, with the person's name
    if (e === open) await portalIn(r, e);
    else await portalStep(r, e);
  }
  const was = String(w.was || '').replace(/_/g, ' ');
  await step(r, `Taken over from saifsys${was ? ` (it was ${was} there)` : ''}: Reem runs it from here`, { user });
  // The emails the staff and the tenant wrote meanwhile. An inbox that cannot be read leaves
  // the takeover done: "Bring in past emails" on the renewal tries again.
  await importPast(r).catch((e) => console.warn('[lease renewals] bringing in the past emails failed:', e.message));
  await readInbound().catch((e) => console.warn('[lease renewals] reading the tenant\'s last word failed:', e.message));
  return getRenewal(r.id);
}

/**
 * What tenants did in the portal on the renewals Reem took over, since the last look. An
 * answer (accept, discuss, not renewing, a message) comes in like an email and is read the
 * same way; a paper or a signature is a line on the timeline and a buzz, for a person to
 * open in saifsys (papers through the portal are not read by Reem yet).
 */
export async function checkPortal() {
  const rows = (await db.prepare(`SELECT * FROM lease_renewals WHERE portal_seen IS NOT NULL AND status IN ('offer_sent', 'negotiating', 'agreed', 'papers_ok')`).all()).map(ROW);
  let n = 0;
  for (const r of rows) {
    try {
      const fresh = (await saifsysLog(r.lease_id, r.workflow_id)).filter((e) => e.id > r.portal_seen);
      if (!fresh.length) continue;
      for (const e of fresh.filter((x) => x.tenant)) {
        if (isAnswer(e)) { await portalIn(r, e); n += 1; continue; }
        await portalStep(r, e);
        if (['document_uploaded', 'electronic_sign'].includes(e.type)) await tell(r, `The tenant ${SAIFSYS_STEP[e.type]} in the tenant portal. Open the renewal in saifsys to see it.`);
      }
      await db.prepare('UPDATE lease_renewals SET portal_seen = ? WHERE id = ?').run(Math.max(...fresh.map((e) => e.id)), r.id);
    } catch (e) {
      console.warn(`[lease renewals] could not read the portal for renewal #${r.id}:`, e.message);
    }
  }
  return n;
}

// ---------- the emails the staff and the tenant wrote before it was taken over ----------
//
// The staff mostly argue a renewal out by email from the Tenant care inbox, not in saifsys,
// so saifsys's log alone gives an old picture: a "discuss" from September that the staff
// answered five times since. These bring that conversation onto the timeline, as it was:
// every email to or from the tenant since the notice, from every folder of the inbox but the
// bin, spam and drafts. Nothing is sent, and none of it is read by Reem or copied to saifsys,
// except a last email from the tenant that nobody answered: that one waits for a person, as
// any reply does. Their Message-IDs are kept, so the tenant answering one of the staff's old
// emails lands on this renewal.

const PAST_MAX = 100;               // emails brought in at most, the newest
const PAST_RAW = 5 * 1024 * 1024;   // an email kept whole (to quote it in our reply) up to this size
const SKIP_BOX = /trash|bin|deleted|spam|junk|draft/i;
const addrs = (a) => [].concat(a || []).flatMap((o) => o?.value || []).map((x) => String(x.address || '').trim().toLowerCase()).filter(Boolean);

/** Whether the tenant is on an email: its sender, or in To, Cc or Bcc. */
const onMail = (m, email) => [m.from, ...(m.to || []), ...(m.cc || []), ...(m.bcc || [])].map((x) => String(x || '').toLowerCase()).includes(email);

/**
 * Every email in the inbox to, from or copied to the tenant since `since` (seconds), oldest first.
 * The addresses are checked here, on each email's envelope, never left to the mail server's
 * search: Titan answered a FROM/TO/CC search with every recent email in the folder, and the
 * first takeover brought in 58 emails about other units (2026-11-18).
 */
async function readPastMail(acc, email, since) {
  return withMailbox(acc, async (c) => {
    const boxes = (await c.list()).filter((f) => !['\\Trash', '\\Junk', '\\Drafts', '\\All'].includes(f.specialUse)
      && !SKIP_BOX.test(f.path) && !f.flags?.has?.('\\Noselect'));
    const seen = new Set();
    const mail = [];
    for (const f of boxes) {
      const lock = await c.getMailboxLock(f.path, { readOnly: true });
      try {
        const uids = (await c.search({ since: new Date(since * 1000) }, { uid: true })) || [];
        if (!uids.length) continue;
        // The envelopes first (small), and only the tenant's emails fetched whole.
        const hits = [];
        for await (const m of c.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
          const e = m.envelope || {};
          const at = e.date ? new Date(e.date).getTime() / 1000 : Infinity;
          const list = (k) => (e[k] || []).map((x) => x.address);
          if (at >= since && onMail({ from: list('from')[0], to: list('to'), cc: list('cc'), bcc: list('bcc') }, email)) hits.push(m.uid);
        }
        if (!hits.length) continue;
        for await (const m of c.fetch(hits.slice(-PAST_MAX), { uid: true, internalDate: true, source: true }, { uid: true })) {
          const p = await simpleParser(m.source).catch(() => null);
          if (!p) continue;
          const key = p.messageId || `${f.path}:${m.uid}`;
          if (seen.has(key)) continue; // the same email in two folders
          seen.add(key);
          mail.push({
            messageId: p.messageId || null, from: addrs(p.from)[0] || '', name: p.from?.value?.[0]?.name || '',
            to: addrs(p.to), cc: addrs(p.cc), bcc: addrs(p.bcc), subject: p.subject || '', text: mailText(p),
            at: Math.floor(new Date(p.date || m.internalDate || Date.now()).getTime() / 1000),
            raw: m.source.length <= PAST_RAW ? m.source : null, attachments: p.attachments || [],
          });
        }
      } finally { lock.release(); }
    }
    return mail.sort((a, b) => a.at - b.at).slice(-PAST_MAX);
  });
}
D.past = readPastMail;

/**
 * From when to look: the lease's start (a year back at least), so the whole exchange with the tenant over this lease
 * shows (parking, maintenance and the rest go under their own timeline tabs; 401 Ayla's
 * parking emails were missing, 2026-12-23). Earlier still if saifsys's notice came before it.
 */
async function pastSince(r) {
  const first = await db.prepare(`SELECT min(at) AS at FROM lease_renewal_events WHERE renewal_id = ? AND data->>'saifsys_event' IS NOT NULL`).get(r.id);
  // A short lease (401 Ayla: six months from 1 Aug) began after the talk did, so at least a year back.
  const start = Date.parse(`${r.lease.start_date}T00:00:00Z`);
  const year = Math.floor(Date.parse(`${addDays(r.lease.end_date, -365)}T00:00:00Z`) / 1000);
  const from = Number.isFinite(start) ? Math.min(Math.floor(start / 1000), year) : year;
  return first?.at ? Math.min(from, Number(first.at) - 86400) : from;
}

/** The past emails onto the renewal's timeline. Safe to run again: an email already there is skipped. Returns how many came in and went. */
async function importPast(r) {
  const acc = await inbox();
  if (!acc) throw bad('The Tenant care inbox is not connected.', 409);
  const tenant = String(r.lease.email || '').trim().toLowerCase();
  const ours = String(acc.email || '').toLowerCase();
  const domain = ours.split('@')[1];
  // Only emails the tenant is on, checked again here whatever the mailbox answered; one
  // email twice (the Sent copy and the copy to ourselves, with different IDs) kept once.
  const twice = new Set();
  const mails = (await D.past(acc, tenant, await pastSince(r))).filter((m) => {
    const key = `${String(m.from || '').toLowerCase()}|${m.subject || ''}|${Math.floor((m.at || 0) / 60)}`;
    if (!onMail(m, tenant) || twice.has(key)) return false;
    twice.add(key);
    return true;
  });
  // Looked through: done by itself only the first time the renewal is opened; the button looks again.
  await db.prepare('UPDATE lease_renewals SET past_at = ? WHERE id = ?').run(secs(), r.id);

  // Brought in earlier but not one of the tenant's emails (the first takeover took in other
  // units' emails, 2026-11-18): taken off the timeline, with their files.
  const keepIds = mails.map((m) => m.messageId).filter(Boolean);
  const stale = await db.prepare(`SELECT id FROM lease_renewal_events WHERE renewal_id = ? AND data->>'past' = 'true'
    AND (message_id IS NULL OR NOT (message_id = ANY(?::text[])))`).all(r.id, keepIds);
  let removed = 0;
  if (stale.length) {
    const ids = stale.map((x) => x.id);
    const files = await db.prepare('SELECT path FROM lease_renewal_files WHERE event_id = ANY(?::int[])').all(ids);
    removed = (await db.prepare('DELETE FROM lease_renewal_events WHERE id = ANY(?::int[])').run(ids)).changes;
    for (const f of files) await unlink(f.path).catch(() => {});
  }

  const have = new Set((await db.prepare('SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND message_id IS NOT NULL').all(r.id)).map((x) => x.message_id));
  const added = [];
  for (const m of mails) {
    if (m.messageId && have.has(m.messageId)) continue;
    const from = String(m.from || '').toLowerCase();
    const fromTenant = from === tenant;
    // Ours: the inbox itself or a colleague who copied it in. Anyone else (the tenant's agent, a bank) is left out.
    if (!fromTenant && !(from === ours || (domain && from.endsWith(`@${domain}`)))) continue;
    const subject = String(m.subject || '').slice(0, 300);
    const title = `${fromTenant ? 'Tenant emailed' : 'Emailed the tenant'}${subject ? `: ${subject}` : ''}`.slice(0, 300);
    const { id } = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, raw, status, data, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .run(r.id, fromTenant ? 'in' : 'out', title, tenantWords(m.text).slice(0, 20000), subject, m.messageId, m.raw,
        fromTenant ? 'read' : 'sent', JSON.stringify({ past: true, from, name: m.name || null, cc: m.cc.filter((x) => x !== tenant && x !== ours) }), m.at || secs());
    for (const a of m.attachments || []) {
      const mime = String(a.contentType || '').toLowerCase();
      if (!FILE_TYPES[mime] || !a.content?.length || a.content.length > MAX_FILE) continue;
      await keep(r.id, id, { name: a.filename || `file.${FILE_TYPES[mime]}`, mime, buffer: a.content });
    }
    if (m.messageId) have.add(m.messageId);
    added.push(id);
  }
  if (!added.length && !removed) return { added: 0, removed: 0 };

  // Who spoke last, now that the whole conversation is here. The tenant, in an email just
  // brought in: Reem reads it and it waits for a person. Anyone else: the tenant's older words
  // were answered, so nothing waits on them. last_out_at is left alone on purpose: set from
  // an old email, the silence reminders would email the tenant by themselves.
  const last = await db.prepare(`SELECT id, kind FROM lease_renewal_events WHERE renewal_id = ? AND kind IN ('in', 'out') ORDER BY at DESC, id DESC LIMIT 1`).get(r.id);
  if (!last) return { added: added.length, removed };
  await db.prepare(`UPDATE lease_renewal_events SET status = 'read' WHERE renewal_id = ? AND kind = 'in' AND status = 'new' AND id <> ?`).run(r.id, last.id);
  // Before the offer goes, the tenant's last email is about something else (parking, a repair):
  // it is there to read, not a reply to the renewal, so nothing waits on it.
  if (['draft', 'scheduled'].includes(r.status)) return { added: added.length, removed };
  if (last.kind === 'in' && added.includes(last.id)) {
    await db.prepare(`UPDATE lease_renewal_events SET status = 'new', title = 'Tenant replied' WHERE id = ?`).run(last.id);
  } else if (last.kind === 'out' && r.waiting === 'reply') {
    await update(r.id, { waiting: null });
  }
  return { added: added.length, removed };
}

/** "Bring in past emails": every email with the tenant in the Tenant care inbox since the lease began, on any renewal. */
export async function bringInPast(user, id) {
  const r = await getRenewal(id);
  if (!r) throw bad('Not found', 404);
  const { added, removed } = await importPast(r);
  if (added) await readInbound();
  return { n: added, removed, renewal: await getRenewal(r.id) };
}

/** The email a step would send, for the person to read. Nothing is sent or saved. */
export async function draft(user, body) {
  const p = await prepare(body);
  // A first offer saved as a draft: its words again, if saifsys's figures are still the same
  // (the reply-by date moves to two weeks from today). If they changed, the email is written
  // afresh with the new figures and the person is told: old figures are never sent.
  let draftKept = false;
  let draftChanged = false;
  if (body.action === 'start') {
    const dr = await db.prepare(`SELECT plan FROM lease_renewals WHERE lease_id = ? AND end_date = ? AND status = 'draft'`).get(p.r.lease.lease_id, p.r.lease.end_date);
    if (dr?.plan?.text) {
      const now = (t) => String(t || '').split(dr.plan.by || '\u0000').join(replyBy());
      if (now(dr.plan.base) === p.text) { p.text = now(dr.plan.text); draftKept = true; } else draftChanged = true;
    }
  }
  // A reply: the person's own draft when they started one, else Reem's suggestion.
  let saved = false;
  if (body.action === 'reply' && !body.words) {
    const kept = await db.prepare('SELECT text FROM lease_renewal_drafts WHERE renewal_id = ?').get(p.r.id || 0);
    const last = kept ? null : await db.prepare(`SELECT reading FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'in' ORDER BY id DESC LIMIT 1`).get(p.r.id || 0);
    if (kept) { p.text = kept.text; saved = true; } else if (last?.reading?.suggestedReply) p.text = replyText(p.r, noFigures(last.reading.suggestedReply));
  }
  const cc = p.r.id ? (await onThread(p.r, await inbox(), bccFor(p.s, p.r))).cc : [];
  return {
    to: p.r.lease.email, cc, subject: subjectOf(p.r), text: p.text, rent: p.amount, cheques: p.cheques, source: p.source,
    schedule: p.quote?.cheques || null, total: p.quote?.cheques_total ?? null,
    fees: p.quote?.fees || null, charges: p.quote ? chargesOf(p.quote) : null,
    attachments: body.action === 'accept' ? [contractName(p.r)] : [],
    sendOn: p.sendOn, saved, draftKept, draftChanged,
  };
}

/** The reply as it is being typed, kept so closing the window loses nothing. Empty text forgets it. */
export async function keepDraft(user, id, text) {
  const r = await getRenewal(id);
  if (!r) throw bad('Renewal not found', 404);
  const t = String(text ?? '').slice(0, 20000);
  if (!t.trim()) await db.prepare('DELETE FROM lease_renewal_drafts WHERE renewal_id = ?').run(r.id);
  else {
    await db.prepare(`INSERT INTO lease_renewal_drafts (renewal_id, text, user_id, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (renewal_id) DO UPDATE SET text = EXCLUDED.text, user_id = EXCLUDED.user_id, updated_at = EXCLUDED.updated_at`).run(r.id, t, user?.id || null, secs());
  }
  return { saved: !!t.trim() };
}

// The ideas for a reply, made once per tenant email: reopening the window asks the AI nothing.
const ideasMade = new Map();

/** "Tell Reem what to say", ready to tap: the likely answers to the tenant's last email. */
export async function ideas(id) {
  const r = await getRenewal(id);
  if (!r) throw bad('Renewal not found', 404);
  const last = await db.prepare(`SELECT id FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'in' ORDER BY id DESC LIMIT 1`).get(r.id);
  if (!last) return { ideas: [] };
  const key = `${r.id}:${last.id}`;
  if (!ideasMade.has(key)) ideasMade.set(key, await D.replyIdeas({ facts: factsOf(r, await settings()), thread: await thread(r.id) }));
  return { ideas: ideasMade.get(key) };
}

/**
 * The offer itself, for a renewal not yet sent: saifsys makes its renewal at this rent, and
 * the email goes out on its own. saifsys's renewal notice PDF is left off on purpose: the
 * office did not want it attached. A person's Send, or Reem on the day.
 */
async function sendOffer(r, { text, fees, user = null, attachments = [] }) {
  const { renewal } = await saifsys('start', { lease_id: r.lease.lease_id, end_date: r.lease.end_date, rent: r.offer, cheques: r.cheques, ...feesOf(fees) });
  r = await update(r.id, { status: 'offer_sent', workflow_id: renewal.workflow_id, plan: null, waiting: null, error: null });
  await mail(r, { title: ACTIONS.start.title(r.offer), text, attachments, user, data: { rent: r.offer, source: r.rent_source } });
  return getRenewal(r.id);
}

/** A scheduled offer sent now: on its day by Reem, or when a person taps Send now. */
async function sendPlanned(r, user = null) {
  const lease = (await dueLeases()).find((l) => l.lease_id === r.lease_id && l.end_date === r.end_date);
  if (!lease) throw bad('saifsys no longer lists this lease as ending, so nothing was sent.', 409);
  if (lease.saifsys_renewal) throw bad(`The staff started a renewal for this lease in saifsys (${lease.saifsys_renewal}), so nothing was sent.`, 409);
  const h = await holdOf(r.lease_id, r.end_date);
  if (h) throw heldError(h);
  // The reply-by date in the words moves to two weeks from the day it goes.
  const text = String(r.plan?.text || '').split(r.plan?.by || '\u0000').join(replyBy());
  return sendOffer(r, { text, fees: r.plan?.fees, user });
}

/**
 * The new admin and chiller fees, with the rent, set on saifsys's renewal before anything is
 * emailed. saifsys's total afterwards must be the one the email shows: if it is not, the email
 * stays unsent, so the tenant is never told one figure while the contract says another.
 */
async function setCharges(r, p, note) {
  const { renewal } = await saifsys('charges', {
    workflow_id: r.workflow_id, rent: p.amount, cheques: p.cheques,
    admin_fees: p.fees.admin, chiller_charges: p.fees.chiller_shown ? p.fees.chiller : null, note,
  });
  const want = round2(p.quote?.grand_total);
  if (!renewal || Math.abs(round2(renewal.grand_total) - want) > 0.05) {
    throw bad(`saifsys now has the renewal at ${aed(renewal?.grand_total || 0)} in all, not the ${aed(want)} Reem worked out, so nothing was sent. Check the renewal in saifsys.`, 409);
  }
}

/**
 * Renew in saifsys: saifsys makes the new lease and its cheques. Nothing is emailed: the
 * tenant hears from staff (Reply) when they choose, so activating a lease never writes to
 * them by itself. The Ejari to-do goes to the person who did it.
 */
async function activate(r, user) {
  const { renewal } = await saifsys('convert', { workflow_id: r.workflow_id, expected_total: r.quote.cheques_total });
  r = await update(r.id, { status: 'converted', waiting: null, error: null });
  await step(r, `Renewed in saifsys · ${aed(r.agreed)} (no email to the tenant)`, { user, data: { saifsys: renewal } });
  await D.todo(user?.id || r.started_by || (await holders())[0], {
    text: `${r.lease.payment_method === 'cheque' ? 'Collect the original cheques and register' : 'Register'} the Ejari for ${r.lease.building} ${r.lease.unit}`,
    notes: `Renewed at ${aed(r.agreed)} a year, ${longDate(r.quote.start_date)} to ${longDate(r.quote.end_date)}. saifsys renewal #${r.workflow_id}.`,
  }).catch((e) => console.warn('[lease renewals] to-do:', e.message));
  return getRenewal(r.id);
}

/**
 * The tenant already agreed outside Reem (the contract went from saifsys or by hand): the
 * renewal is marked agreed at the offer and saifsys told, with no email and no contract.
 * The office's flow is cheques in, acknowledged, agreed, then the lease made: the cheques are
 * already in, so it is ready to renew in saifsys straight away (no "waiting for papers").
 */
async function agreeQuietly(r, user) {
  const p = await prepare({ id: r.id, action: 'accept' });
  if (p.amount !== r.offer || p.cheques !== r.cheques) await saifsys('rent', { workflow_id: r.workflow_id, rent: p.amount, cheques: p.cheques, note: 'Agreed with the tenant' });
  await saifsys('status', { workflow_id: r.workflow_id, status: 'accepted', note: `Agreed at ${aed(p.amount)} a year (marked in Reem, no email sent)` });
  r = await update(r.id, { status: 'papers_ok', agreed: p.amount, offer: p.amount, cheques: p.cheques, quote: p.quote, received: {}, papers: null, waiting: null, reminders: 0 });
  await step(r, `Agreed · ${aed(p.amount)} (no email sent, the tenant already had it)`, { user });
  return getRenewal(r.id);
}

/**
 * Change figures: a new rent, cheques, admin or chiller fee while the renewal is still being
 * talked over, set in saifsys (its renewal and the draft lease) and here, with no email to the
 * tenant. For figures settled by phone or in person; the next email or contract carries them.
 * saifsys stays at the same step, and so does Reem.
 */
export async function changeFigures(user, id, body = {}) {
  const r0 = await getRenewal(id);
  if (!r0) throw bad('Renewal not found', 404);
  if (!ACTIONS.counter.from.includes(r0.status)) throw bad('The figures can only be changed while the renewal is still being talked over.', 409);
  const p = await prepare({ ...body, id: r0.id, action: 'counter' });
  const note = 'Figures changed in Reem (no email to the tenant)';
  if (p.feesChanged) await setCharges(p.r, p, note);
  else await saifsys('rent', { workflow_id: p.r.workflow_id, rent: p.amount, cheques: p.cheques, note });
  const r = await update(p.r.id, { offer: p.amount, cheques: p.cheques, rent_source: p.source, quote: p.quote });
  const f = p.quote?.fees || p.fees || {};
  const parts = [`rent ${aed(p.amount)}`, `${p.cheques} cheques`, `admin ${aed(f.admin)}`, ...(f.chiller_shown ? [`chiller ${aed(f.chiller)}`] : []), ...(p.quote?.grand_total ? [`total ${aed(p.quote.grand_total)}`] : [])];
  await step(r, `Figures changed: ${parts.join(', ')} (no email to the tenant)`, { user, data: { rent: p.amount, cheques: p.cheques, fees: f } });
  return getRenewal(r.id);
}

/** Send what the person approved, and move the renewal (and saifsys) along with it. */
export async function send(user, body, files = []) {
  const p = await prepare(body);
  const text = String(body.text || '').trim() || p.text;
  if (body.action === 'reply' && !String(body.text || '').trim()) throw bad('Write the reply first.');
  // The person's own files (Attach), on whatever email this step sends.
  const attachments = [...files];
  const title = p.a.title(p.amount);
  const { s } = p;
  let r = p.r;

  if (body.action === 'start') {
    // Reem runs it from here when the person gave the RERA index; without it, a person does.
    const auto = p.rera !== null && body.auto !== false;
    // A saved draft becomes the renewal itself (same id); if the offer then fails, it is a draft again.
    const draft = await db.prepare(`SELECT id, plan FROM lease_renewals WHERE lease_id = ? AND end_date = ? AND status = 'draft'`).get(r.lease.lease_id, r.lease.end_date);
    const plan = p.sendOn ? JSON.stringify({ text, fees: p.fees, by: replyBy() }) : null;
    const args = [JSON.stringify(r.lease), p.amount, p.cheques, JSON.stringify(p.source), JSON.stringify(p.quote), user?.id || null, p.rera, auto, plan];
    const made = draft
      ? await db.prepare(`UPDATE lease_renewals SET lease = ?, status = 'scheduled', offer = ?, cheques = ?, rent_source = ?, quote = ?, started_by = ?, rera_pct = ?, auto = ?, plan = ?
          WHERE id = ? AND status = 'draft' RETURNING id`).get(...args, draft.id)
      : await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, offer, cheques, rent_source, quote, started_by, rera_pct, auto, plan)
          VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (lease_id, end_date) DO NOTHING RETURNING id`).get(r.lease.lease_id, r.lease.end_date, ...args);
    if (!made) throw bad('This renewal has already started.', 409);
    if (p.sendOn) {
      if (files.length) throw bad('An offer Reem sends later cannot carry attached files. Remove them, or send the offer on its day.');
      // Too early for the offer: kept, with its words, and sent by Reem on the day.
      r = await getRenewal(made.id);
      await step(r, `Offer ready: Reem sends it on ${longDate(p.sendOn)}`, { user });
      return r;
    }
    try {
      return await sendOffer(await getRenewal(made.id), { text, fees: p.fees, user, attachments });
    } catch (e) {
      // Nothing went: the lease is free to start again, or back to the draft it was.
      if (draft) await db.prepare(`UPDATE lease_renewals SET status = 'draft', plan = ? WHERE id = ? AND status = 'scheduled'`).run(JSON.stringify(draft.plan), made.id);
      else await db.prepare(`DELETE FROM lease_renewals WHERE id = ? AND status = 'scheduled'`).run(made.id);
      throw e;
    }
  }

  if (body.action === 'counter' || body.action === 'index') {
    const note = `${RENT_SOURCES[p.source.kind]}${p.source.pct !== undefined ? ` (+${p.source.pct}%)` : ''}`;
    if (p.feesChanged) await setCharges(r, p, note);
    else await saifsys('rent', { workflow_id: r.workflow_id, rent: p.amount, cheques: p.cheques, note });
    await saifsys('status', { workflow_id: r.workflow_id, status: 'negotiation' });
    r = await update(r.id, { status: 'negotiating', offer: p.amount, cheques: p.cheques, rent_source: p.source, quote: p.quote, tenant_offer: null, waiting: null, reminders: 0 });
    await mail(r, { title, text, attachments, user, data: { rent: p.amount, source: p.source } });
    return getRenewal(r.id);
  }

  if (body.action === 'accept') {
    if (p.feesChanged) await setCharges(r, p, 'Agreed with the tenant');
    else if (p.amount !== r.offer || p.cheques !== r.cheques) await saifsys('rent', { workflow_id: r.workflow_id, rent: p.amount, cheques: p.cheques, note: 'Agreed with the tenant' });
    // Made after the rent is set, so the contract carries the agreed figures. Nothing goes without it.
    const { contract } = await saifsys('contract', { workflow_id: r.workflow_id });
    if (!contract?.data) throw bad('saifsys did not send the tenancy contract PDF, so nothing was emailed. Check the contract template in saifsys, then tap Send again.', 502);
    attachments.push({ filename: contractName(r), contentType: 'application/pdf', content: contract.data });
    await saifsys('status', { workflow_id: r.workflow_id, status: 'accepted', note: `Agreed by email at ${aed(p.amount)} a year` });
    r = await update(r.id, { status: 'agreed', agreed: p.amount, offer: p.amount, cheques: p.cheques, quote: p.quote, received: {}, papers: null, waiting: null, reminders: 0 });
    await mail(r, { title, text, attachments, user, data: { rent: p.amount } });
    return getRenewal(r.id);
  }

  if (body.action === 'not_renewing') {
    await saifsys('status', { workflow_id: r.workflow_id, status: 'rejected', note: `The tenant is not renewing: they leave when the lease ends, ${longDate(r.lease.end_date)}` });
    r = await update(r.id, { status: 'not_renewing', waiting: null });
    await mail(r, { title, text, attachments, user });
    return getRenewal(r.id);
  }

  if (body.action === 'convert') return activate(r, user);

  if (body.action === 'remind') {
    // Claimed first, so two taps (or a tap and the clock) never send it twice.
    const d = await db.prepare(`UPDATE lease_renewal_dispute_reminders SET status = 'sent', sent_at = ?, user_id = ? WHERE renewal_id = ? AND status = 'ready' RETURNING id, n`)
      .get(secs(), user?.id || null, r.id);
    if (!d) throw bad('There is no reminder waiting to go: the tenant may have replied, or it was sent already.', 409);
    try {
      const eventId = await mail(r, { title: `Dispute reminder ${d.n} sent`, text, attachments, user });
      await db.prepare('UPDATE lease_renewal_dispute_reminders SET event_id = ? WHERE id = ?').run(eventId, d.id);
    } catch (e) {
      await db.prepare(`UPDATE lease_renewal_dispute_reminders SET status = 'ready', sent_at = NULL, user_id = NULL WHERE id = ?`).run(d.id);
      throw e;
    }
    return getRenewal(r.id);
  }

  // reply / fix: an email, nothing else moves.
  r = await update(r.id, { waiting: null, reminders: 0 });
  await mail(r, { title, text, attachments, user });
  if (body.action === 'reply') await db.prepare('DELETE FROM lease_renewal_drafts WHERE renewal_id = ?').run(r.id);
  return getRenewal(r.id);
}

/**
 * "Send test": the email a step would send, as the tenant would get it (the words, the
 * contract, the thread quoted underneath), to an address the person types instead. Nothing
 * else happens: saifsys keeps its figures, the renewal does not move, no one is copied, and
 * nothing goes on the timeline or the thread. The tenant's own address is refused.
 */
export async function sendTest(user, body, files = []) {
  const to = String(body.test_to || '').trim().toLowerCase();
  if (!EMAIL.test(to)) throw bad('Type the email address the test goes to.');
  const p = await prepare(body);
  if (to === String(p.r.lease.email || '').trim().toLowerCase()) throw bad('That is the tenant\'s own address. A test never goes to the tenant: use Send for the real email.');
  const text = String(body.text || '').trim() || p.text;
  if (!String(text || '').trim()) throw bad('Write the email first.');
  const acc = await inbox();
  if (!acc) throw bad('The Tenant care inbox is not connected, so the test cannot go.', 409);
  const attachments = [...files];
  if (body.action === 'accept') {
    // The contract as the real Send would make it. New figures are previewed in saifsys and
    // undone there; the same figures print the draft lease as it is.
    const changed = p.feesChanged || p.amount !== p.r.offer || p.cheques !== p.r.cheques;
    const got = changed
      ? await saifsys('contract_preview', {
        workflow_id: p.r.workflow_id, rent: p.amount, cheques: p.cheques,
        admin_fees: p.feesChanged ? p.fees.admin : null, chiller_charges: p.feesChanged && p.fees.chiller_shown ? p.fees.chiller : null,
      })
      : await saifsys('contract', { workflow_id: p.r.workflow_id });
    if (!got?.contract?.data) throw bad('saifsys did not send the tenancy contract PDF, so the test was not sent.', 502);
    if (changed && Math.abs(round2(got.grand_total) - round2(p.quote?.grand_total)) > 0.05) {
      throw bad(`saifsys would make the renewal ${aed(got.grand_total || 0)} in all, not the ${aed(p.quote?.grand_total || 0)} in this email. The test was not sent: check the renewal in saifsys.`, 409);
    }
    attachments.push({ filename: contractName(p.r), contentType: 'application/pdf', content: got.contract.data });
  }
  const { quote } = p.r.id ? await onThread(p.r, acc, []) : { quote: null };
  const m = await compose({
    from: { name: 'Tenant Care', address: acc.email }, to: [to], subject: `[TEST] ${subjectOf(p.r)}`,
    text: `Test: this was not sent to the tenant (${p.r.lease.email}).\n\n${text}`, attachments, quote,
  });
  try { await D.send(acc, decrypt(acc.password_enc), m); } catch (e) { throw bad(`The test could not be sent: ${friendlySmtp(e, acc.smtp_host)}`, 502); }
  return { to };
}

/**
 * "Save as draft" on the first offer: its words and what was typed (rent, cheques, fees) kept
 * to finish later. Nothing goes to the tenant or saifsys, and Reem never sends it by itself.
 * Saved again, it is overwritten. Sending it later prices it in saifsys afresh.
 */
export async function saveOfferDraft(user, body) {
  const p = await prepare({ ...body, action: 'start' });
  const text = String(body.text || '').trim() || p.text;
  const { text: _t, test_to: _x, draftText: _d, ...ask } = body;
  const made = await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, offer, cheques, rent_source, quote, started_by, rera_pct, auto, plan)
    VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, false, ?)
    ON CONFLICT (lease_id, end_date) DO UPDATE SET lease = EXCLUDED.lease, offer = EXCLUDED.offer, cheques = EXCLUDED.cheques, rent_source = EXCLUDED.rent_source,
      quote = EXCLUDED.quote, started_by = EXCLUDED.started_by, rera_pct = EXCLUDED.rera_pct, plan = EXCLUDED.plan
      WHERE lease_renewals.status = 'draft' RETURNING id`)
    .get(p.r.lease.lease_id, p.r.lease.end_date, JSON.stringify(p.r.lease), p.amount, p.cheques, JSON.stringify(p.source), JSON.stringify(p.quote),
      user?.id || null, p.rera, JSON.stringify({ text, base: p.text, by: replyBy(), ask: { ...ask, action: 'start' } }));
  if (!made) throw bad('This renewal has already started.', 409);
  return getRenewal(made.id);
}

/** "Read again": a tenant's email Reem could not read goes back to be read, now. */
export async function reread(id, eventId) {
  const { changes } = await db.prepare(`UPDATE lease_renewal_events SET status = 'new', error = NULL WHERE id = ? AND renewal_id = ? AND kind = 'in' AND status = 'error'`)
    .run(Number(eventId) || 0, Number(id) || 0);
  if (!changes) throw bad('That email has already been read.', 409);
  await readInbound();
  return getRenewal(id);
}

/** Steps without an email: the papers are fine, the tenant's email needs no answer, or the person takes it from here. */
// ---------- on hold ----------
//
// Staff stop a lease's renewal from starting and say why (the user, 2026-11-28: "staff said
// don't send renewals for this unit but nobody knew the reason"). While held nothing goes to
// the tenant: Start is refused, a scheduled offer is not sent, and the RERA nudge leaves it
// out. Only before the offer has gone: once the tenant has it, Take over is the way to stop Reem.

/** The hold on a lease and end date now, with who put it on, or null. */
export async function holdOf(leaseId, endDate) {
  return (await db.prepare(`SELECT h.id, h.reason, h.created_at AS at, u.name AS by FROM lease_renewal_holds h LEFT JOIN users u ON u.id = h.user_id
    WHERE h.lease_id = ? AND h.end_date = ? AND h.released_at IS NULL`).get(Number(leaseId) || 0, String(endDate || ''))) || null;
}

async function heldKeys() {
  return new Set((await db.prepare('SELECT lease_id, end_date FROM lease_renewal_holds WHERE released_at IS NULL').all()).map((h) => `${h.lease_id}:${h.end_date}`));
}

const heldError = (h) => bad(`This lease is on hold: ${h.reason}${h.by ? ` (${h.by})` : ''}. Release the hold first.`, 409);

/** Put a lease on hold. Its renewal, if there is one, gets the reason on its timeline. */
export async function hold(user, { lease_id: leaseId, end_date: endDate, reason }) {
  const why = String(reason || '').trim().slice(0, 500);
  if (!why) throw bad('Say why it is on hold.');
  const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId) && l.end_date === endDate);
  if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
  const r = ROW(await db.prepare('SELECT * FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(lease.lease_id, lease.end_date));
  if (r && !['draft', 'scheduled'].includes(r.status)) throw bad('The offer has already gone to the tenant, so it cannot be put on hold. Use Take over to stop Reem on it.', 409);
  const made = await db.prepare(`INSERT INTO lease_renewal_holds (lease_id, end_date, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (lease_id, end_date) WHERE released_at IS NULL DO NOTHING RETURNING id`).get(lease.lease_id, lease.end_date, why, user?.id || null, secs());
  if (!made) throw bad('This lease is already on hold.', 409);
  if (r) await step(r, `Put on hold: ${why}`, { user });
  return holdOf(lease.lease_id, lease.end_date);
}

/**
 * The reason changed while the lease is still on hold. Once released the reason is the record
 * and is never changed (the user, 2026-11-28): only a hold still on can be edited.
 */
export async function editHold(user, { lease_id: leaseId, end_date: endDate, reason }) {
  const why = String(reason || '').trim().slice(0, 500);
  if (!why) throw bad('Say why it is on hold.');
  const h = await db.prepare(`UPDATE lease_renewal_holds SET reason = ? WHERE lease_id = ? AND end_date = ? AND released_at IS NULL RETURNING id`)
    .get(why, Number(leaseId) || 0, String(endDate || ''));
  if (!h) throw bad('This lease is no longer on hold, so its reason cannot be changed.', 409);
  const r = ROW(await db.prepare('SELECT * FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(Number(leaseId), String(endDate)));
  if (r) await step(r, `Hold reason changed: ${why}`, { user });
  return holdOf(leaseId, endDate);
}

/** Take a lease off hold: it can be started again. The hold and its reason are kept. */
export async function release(user, { lease_id: leaseId, end_date: endDate }) {
  const h = await db.prepare(`UPDATE lease_renewal_holds SET released_at = ?, released_by = ? WHERE lease_id = ? AND end_date = ? AND released_at IS NULL RETURNING reason`)
    .get(secs(), user?.id || null, Number(leaseId) || 0, String(endDate || ''));
  if (!h) throw bad('This lease is not on hold.', 409);
  const r = ROW(await db.prepare('SELECT * FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(Number(leaseId), String(endDate)));
  if (r) await step(r, `Hold released (it was: ${h.reason})`, { user });
  return { ok: true };
}

// ---------- RERA index checked ----------
//
// Checking the DLD Rental Index is done in another tab, and it is easy to forget whether a unit
// was looked up (the user, 2026-11-30). Marking it keeps the % with who and when; the Start
// form opens on that %, the card says it is checked, and the RERA nudge leaves it out.

/** Mark the RERA index as checked on a lease, with the % it allows. Again replaces the old one. */
export async function reraChecked(user, { lease_id: leaseId, end_date: endDate, pct }) {
  const p = Number(pct);
  if (pct === '' || pct === null || pct === undefined || !Number.isFinite(p) || p < 0 || p > 100) throw bad('Pick the % the RERA index allows.');
  const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId) && l.end_date === endDate);
  if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
  await db.prepare(`INSERT INTO lease_renewal_rera_checks (lease_id, end_date, pct, user_id, checked_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (lease_id, end_date) DO UPDATE SET pct = EXCLUDED.pct, user_id = EXCLUDED.user_id, checked_at = EXCLUDED.checked_at`)
    .run(lease.lease_id, lease.end_date, p, user?.id || null, secs());
  return reraCheckOf(lease.lease_id, lease.end_date);
}

/** The RERA check on a lease and end date, with who did it, or null. */
export async function reraCheckOf(leaseId, endDate) {
  const c = await db.prepare(`SELECT c.pct, c.checked_at AS at, u.name AS by FROM lease_renewal_rera_checks c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.lease_id = ? AND c.end_date = ?`).get(Number(leaseId) || 0, String(endDate || ''));
  return c ? { pct: Number(c.pct), by: c.by || null, at: Number(c.at) } : null;
}

// ---------- urgent ----------
//
// Staff flag a lease as urgent so it stands out on the list and sits under the Urgent tab (the
// user, 2026-12-26). Only a mark for people: nothing is sent or held because of it.

/** Mark a lease urgent, or take the mark off. Its renewal, if there is one, says so on its timeline. */
export async function markUrgent(user, { lease_id: leaseId, end_date: endDate, on = true }) {
  const id = Number(leaseId);
  const end = String(endDate || '');
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw bad('Which lease?');
  const r = ROW(await db.prepare('SELECT * FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(id, end));
  if (on) {
    const made = await db.prepare(`INSERT INTO lease_renewal_urgent (lease_id, end_date, user_id, marked_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (lease_id, end_date) DO NOTHING RETURNING lease_id`).get(id, end, user?.id || null, secs());
    if (made && r) await step(r, 'Marked urgent', { user });
  } else {
    const gone = await db.prepare('DELETE FROM lease_renewal_urgent WHERE lease_id = ? AND end_date = ? RETURNING lease_id').get(id, end);
    if (gone && r) await step(r, 'No longer urgent', { user });
  }
  return { urgent: await urgentOf(id, end) };
}

/** The urgent mark on a lease and end date, with who put it on, or null. */
export async function urgentOf(leaseId, endDate) {
  const u = await db.prepare(`SELECT x.marked_at AS at, u.name AS by FROM lease_renewal_urgent x LEFT JOIN users u ON u.id = x.user_id
    WHERE x.lease_id = ? AND x.end_date = ?`).get(Number(leaseId) || 0, String(endDate || ''));
  return u ? { by: u.by || null, at: Number(u.at) } : null;
}

// ---------- notice of non-renewal, from Legal ----------
//
// A held lease the company will not renew: Legal tells the tenant by email, from the legal@
// mailbox whoever taps Send (the user, 2026-11-28). It becomes the unit's renewal with status
// 'notice', so it has the same page and timeline as any renewal, and shows under Moving out.
// Reem never sends anything on it by itself: no offer, no reminders, no retries through
// Tenant care. Tenant care is copied so a reply-all comes back here; an email the tenant sends
// to legal@ alone comes in only when a person taps Bring in emails. A notice Legal already
// sent from their own mailbox can be picked from its Sent folder instead of sending another.

export const LEGAL_ADDRESS = 'legal@ainalreempro.com';

/** The legal@ mailbox, connected in Reem with sending on. */
async function legalBox() {
  const acc = await db.prepare(`SELECT * FROM imap_accounts WHERE lower(email) = ? AND can_write AND smtp_host IS NOT NULL ORDER BY user_id LIMIT 1`).get(LEGAL_ADDRESS);
  if (!acc) throw bad(`${LEGAL_ADDRESS} is not connected in Reem with sending on. Connect it under Email first.`, 409);
  return acc;
}

/** Whether a renewal is Legal's notice (or was, before the tenant agreed to leave). */
async function isNotice(r) {
  if (r.status === 'notice') return true;
  return !!(await db.prepare(`SELECT 1 FROM lease_renewal_events WHERE renewal_id = ? AND data->>'legal' = 'true' LIMIT 1`).get(r.id));
}

const noticeFacts = (lease, hold) => [
  `Tenant: ${lease.tenant}. Email: ${lease.email}.`,
  `Unit: ${lease.building}, Unit ${lease.unit}${lease.unit_type ? ` (${lease.unit_type})` : ''}.`,
  `Current lease: ${longDate(lease.start_date)} to ${longDate(lease.end_date)}, ${aed(lease.annual_rent)} a year.`,
  `The lease ends on ${longDate(lease.end_date)} and will not be renewed.`,
  hold?.reason ? `Reason noted by the team: ${hold.reason}` : '',
].filter(Boolean).join('\n');

/** The lease a new notice is for: in saifsys's list, with an email, and with no renewal started. */
async function noticeLease(leaseId, endDate) {
  const lease = (await dueLeases()).find((l) => l.lease_id === Number(leaseId) && l.end_date === endDate);
  if (!lease) throw bad(`That lease is not in saifsys's list of leases ending within ${DAYS_AHEAD} days.`, 404);
  if (!String(lease.email || '').includes('@')) throw bad('saifsys has no email for this tenant. Add it in saifsys first.', 409);
  const had = await db.prepare('SELECT status FROM lease_renewals WHERE lease_id = ? AND end_date = ?').get(lease.lease_id, lease.end_date);
  if (had) throw bad(had.status === 'notice' ? 'Legal\'s notice is already on this lease.' : 'A renewal is already started for this lease: cancel it first.', 409);
  return lease;
}

/** A new renewal row for Legal's notice. */
async function newNotice(user, lease) {
  const made = await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, started_by, auto)
    VALUES (?, ?, ?, 'notice', ?, false) ON CONFLICT (lease_id, end_date) DO NOTHING RETURNING id`)
    .get(lease.lease_id, lease.end_date, JSON.stringify(lease), user?.id || null);
  if (!made) throw bad('A renewal is already started for this lease.', 409);
  return getRenewal(made.id);
}

/** Legal's draft, notice or reply, for the person to read and change. Nothing is sent. */
export async function noticeDraft(user, { id, lease_id: leaseId, end_date: endDate, note } = {}) {
  if (id) {
    const r = await getRenewal(id);
    if (!r || !(await isNotice(r))) throw bad('Not found', 404);
    const first = await db.prepare(`SELECT subject FROM lease_renewal_events WHERE renewal_id = ? AND data->>'legal' = 'true' AND subject IS NOT NULL ORDER BY at, id LIMIT 1`).get(r.id);
    return D.noticeEmail({ facts: noticeFacts(r.lease, await holdOf(r.lease_id, r.end_date)), thread: await thread(r.id), kind: 'reply', note, subject: first?.subject || null });
  }
  const lease = await noticeLease(leaseId, endDate);
  const hold = await holdOf(lease.lease_id, lease.end_date);
  return D.noticeEmail({ facts: noticeFacts(lease, hold), thread: '', kind: 'notice', reason: hold?.reason || '', note });
}

/**
 * One email from legal@ to the tenant, on the renewal's thread, Tenant care copied. Sent now,
 * not queued: if the mail server refuses it nothing is kept and the person is told, so a
 * legal email never sits half-sent or goes later through another mailbox.
 */
async function legalMail(r, { subject, text, title, user }) {
  const acc = await legalBox();
  const care = await inbox();
  const ids = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND message_id IS NOT NULL ORDER BY at, id`).all(r.id)).map((t) => t.message_id);
  const { quote, cc: onIt } = ids.length ? await onThread(r, acc) : { quote: null, cc: [] };
  const cc = [...new Set([...(care?.email ? [care.email.toLowerCase()] : []), ...onIt])].filter((x) => x !== LEGAL_ADDRESS && x !== String(r.lease.email).toLowerCase());
  const m = await compose({
    from: { name: 'Legal Department', address: acc.email }, to: [r.lease.email], cc, subject, text, quote,
    ...(ids.length ? { inReplyTo: ids[ids.length - 1], references: ids.join(' ') } : {}),
  });
  try {
    await D.send(acc, decrypt(acc.password_enc), m);
  } catch (e) {
    throw bad(`The email did not go: ${friendlySmtp(e, acc.smtp_host)}`, 502);
  }
  await D.file(acc, m.raw).catch((e) => console.warn('[lease renewals] could not file the legal email in Sent:', e.message));
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, raw, status, data, user_id, at)
    VALUES (?, 'out', ?, ?, ?, ?, ?, 'sent', ?, ?, ?)`)
    .run(r.id, title, text, subject, m.messageId, m.raw, JSON.stringify({ legal: true, from: acc.email, cc }), user?.id || null, secs());
  await update(r.id, { last_out_at: secs(), waiting: null });
}

const cleanText = (body) => {
  const subject = String(body.subject || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const text = String(body.text || '').trim().slice(0, 20000);
  if (!subject || !text) throw bad('Write the subject and the email first.');
  return { subject, text };
};

/** Send Legal's notice: the lease becomes a 'notice' renewal and everyone with Lease renewals is told. */
export async function sendNotice(user, body = {}) {
  const { subject, text } = cleanText(body);
  const lease = await noticeLease(body.lease_id, body.end_date);
  await legalBox();
  const r = await newNotice(user, lease);
  try {
    await legalMail(r, { subject, text, title: 'Notice of non-renewal sent by Legal', user });
  } catch (e) {
    await db.prepare(`DELETE FROM lease_renewals WHERE id = ? AND status = 'notice'`).run(r.id); // nothing went: the lease is as it was
    throw e;
  }
  await tell(r, `Legal sent the notice of non-renewal. The tenant leaves when the lease ends, ${longDate(r.lease.end_date)}.`);
  return getRenewal(r.id);
}

/** Legal's reply to the tenant on a notice, from legal@. */
export async function noticeReply(user, id, body = {}) {
  const r = await getRenewal(id);
  if (!r || !(await isNotice(r))) throw bad('Not found', 404);
  const { subject, text } = cleanText(body);
  await legalMail(r, { subject, text, title: 'Legal replied', user });
  return getRenewal(r.id);
}

const legalSince = (lease) => Math.floor(Date.parse(`${addDays(lease.end_date, -400)}T00:00:00Z`) / 1000);

/**
 * The emails our team sent this tenant that are in legal@'s mailbox, newest first, to pick the
 * notice already sent. Not only from legal@: Unit 107's notice went from tenantcare@ with
 * legal@ copied (2026-11-27). Nothing is kept.
 */
const fromUs = (m, acc) => {
  const from = String(m.from || '').toLowerCase();
  return from === String(acc.email).toLowerCase() || from.endsWith(`@${String(acc.email).toLowerCase().split('@')[1]}`);
};
export async function legalSent(user, { lease_id: leaseId, end_date: endDate } = {}) {
  const lease = await noticeLease(leaseId, endDate);
  const acc = await legalBox();
  const tenant = String(lease.email).trim().toLowerCase();
  const mails = (await D.past(acc, tenant, legalSince(lease))).filter((m) => fromUs(m, acc) && onMail(m, tenant));
  return {
    to: lease.email,
    emails: mails.reverse().slice(0, 20).map((m) => ({ messageId: m.messageId, from: m.from, subject: m.subject, at: m.at, preview: String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 240) })),
  };
}

/**
 * The notice Legal already sent, recorded instead of sending another: picked from legal@'s
 * Sent folder (messageId), or typed in with its date when it cannot be found there.
 */
export async function recordNotice(user, body = {}) {
  const lease = await noticeLease(body.lease_id, body.end_date);
  let ev;
  if (body.messageId) {
    const acc = await legalBox();
    const tenant = String(lease.email).trim().toLowerCase();
    const m = (await D.past(acc, tenant, legalSince(lease))).find((x) => x.messageId === body.messageId && fromUs(x, acc) && onMail(x, tenant));
    if (!m) throw bad('That email is no longer in legal@\'s mailbox.', 404);
    ev = { subject: String(m.subject || '').slice(0, 300), text: tenantWords(m.text).slice(0, 20000) || String(m.text || '').slice(0, 20000), messageId: m.messageId, raw: m.raw, at: m.at, from: String(m.from || acc.email).toLowerCase(), attachments: m.attachments || [] };
  } else {
    const date = String(body.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today()) throw bad('Pick the date Legal sent it.');
    const { subject, text } = cleanText(body);
    ev = { subject, text, messageId: null, raw: null, at: Math.floor(Date.parse(`${date}T08:00:00Z`) / 1000), from: LEGAL_ADDRESS, attachments: [], manual: true };
  }
  const r = await newNotice(user, lease);
  const { id: eventId } = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, raw, status, data, user_id, at)
    VALUES (?, 'out', ?, ?, ?, ?, ?, 'sent', ?, ?, ?) RETURNING id`)
    .run(r.id, 'Notice of non-renewal sent by Legal', ev.text, ev.subject, ev.messageId, ev.raw,
      JSON.stringify({ legal: true, past: true, from: ev.from, ...(ev.manual ? { manual: true } : {}) }), user?.id || null, ev.at);
  for (const a of ev.attachments) {
    const mime = String(a.contentType || '').toLowerCase();
    if (!FILE_TYPES[mime] || !a.content?.length || a.content.length > MAX_FILE) continue;
    await keep(r.id, eventId, { name: a.filename || `file.${FILE_TYPES[mime]}`, mime, buffer: a.content });
  }
  await update(r.id, { last_out_at: ev.at });
  await step(r, `Legal's notice recorded: it was sent from ${ev.from}${ev.manual ? ' (typed in by hand)' : ''}`, { user });
  await tell(r, `Legal's notice of non-renewal is recorded. The tenant leaves when the lease ends, ${longDate(r.lease.end_date)}.`);
  return getRenewal(r.id);
}

/**
 * "Bring in emails": the emails with the tenant in legal@ and the Tenant care inbox, onto
 * the notice's timeline. Only when a person taps it, never by itself (the user, 2026-11-28).
 * Safe to tap again: an email already there is skipped. Nothing is removed and nothing is
 * read by the AI; a newest email from the tenant waits for a person.
 */
export async function bringInNotice(user, id) {
  const r = await getRenewal(id);
  if (!r || !(await isNotice(r))) throw bad('Not found', 404);
  const tenant = String(r.lease.email || '').trim().toLowerCase();
  const first = await db.prepare(`SELECT min(at) AS at FROM lease_renewal_events WHERE renewal_id = ? AND kind IN ('in', 'out')`).get(r.id);
  const since = Math.min(Number(first?.at) || secs(), secs()) - 60 * 86400;
  const boxes = [await legalBox(), await inbox()].filter(Boolean);
  const ours = boxes.map((b) => String(b.email).toLowerCase());
  const domain = ours[0].split('@')[1];
  const have = new Set((await db.prepare('SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND message_id IS NOT NULL').all(r.id)).map((x) => x.message_id));
  const twice = new Set();
  const added = [];
  for (const acc of boxes) {
    for (const m of await D.past(acc, tenant, since)) {
      const from = String(m.from || '').toLowerCase();
      const fromTenant = from === tenant;
      if (!onMail(m, tenant) || (!fromTenant && !(ours.includes(from) || from.endsWith(`@${domain}`)))) continue;
      const key = `${from}|${m.subject || ''}|${Math.floor((m.at || 0) / 60)}`;
      if ((m.messageId && have.has(m.messageId)) || twice.has(key)) continue;
      twice.add(key);
      const subject = String(m.subject || '').slice(0, 300);
      const { id: eventId } = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, raw, status, data, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .run(r.id, fromTenant ? 'in' : 'out', `${fromTenant ? 'Tenant emailed' : `Emailed the tenant from ${from}`}${subject ? `: ${subject}` : ''}`.slice(0, 300),
          tenantWords(m.text).slice(0, 20000), subject, m.messageId, m.raw, fromTenant ? 'read' : 'sent',
          JSON.stringify({ past: true, legal: from === LEGAL_ADDRESS, from, name: m.name || null }), m.at || secs());
      for (const a of m.attachments || []) {
        const mime = String(a.contentType || '').toLowerCase();
        if (!FILE_TYPES[mime] || !a.content?.length || a.content.length > MAX_FILE) continue;
        await keep(r.id, eventId, { name: a.filename || `file.${FILE_TYPES[mime]}`, mime, buffer: a.content });
      }
      if (m.messageId) have.add(m.messageId);
      added.push(eventId);
    }
  }
  if (added.length) {
    const last = await db.prepare(`SELECT id, kind FROM lease_renewal_events WHERE renewal_id = ? AND kind IN ('in', 'out') ORDER BY at DESC, id DESC LIMIT 1`).get(r.id);
    if (last?.kind === 'in' && added.includes(last.id)) await update(r.id, { waiting: 'reply', last_in_at: secs() });
    else if (last?.kind === 'out' && r.waiting === 'reply') await update(r.id, { waiting: null });
  }
  return { n: added.length, renewal: await getRenewal(r.id) };
}

export async function mark(user, id, what) {
  const r = await getRenewal(id);
  if (!r) throw bad('Renewal not found', 404);
  if (what === 'papers_ok') {
    if (r.status !== 'agreed') throw bad('Only an agreed renewal has papers to check.', 409);
    await step(r, 'Papers checked and OK', { user });
    return update(r.id, { status: 'papers_ok', waiting: null });
  }
  if (what === 'seen') {
    await step(r, 'Read, no reply needed', { user });
    return update(r.id, { waiting: null });
  }
  if (what === 'send_now') {
    if (r.status !== 'scheduled') throw bad('The offer has already gone.', 409);
    return sendPlanned(r, user);
  }
  if (what === 'delete_draft') {
    if (r.status !== 'draft') throw bad('This is no longer a draft: the offer has gone.', 409);
    await db.prepare(`DELETE FROM lease_renewals WHERE id = ? AND status = 'draft'`).run(r.id);
    return null;
  }
  if (what === 'unschedule') {
    if (r.status !== 'scheduled') throw bad('The offer has already gone: use Handle outside Reem instead.', 409);
    await db.prepare(`DELETE FROM lease_renewals WHERE id = ? AND status = 'scheduled'`).run(r.id);
    return null;
  }
  if (what === 'auto_on' || what === 'auto_off') {
    const on = what === 'auto_on';
    if (on === r.auto) return r;
    if (on && r.dispute) throw bad('The tenant disputes this renewal, so Reem does not email them by itself any more. Staff answer it by hand.', 409);
    await step(r, on ? 'Handed back to Reem' : 'Taken over: staff run it by hand', { user });
    return update(r.id, { auto: on, ...(on ? { error: null } : {}) });
  }
  // The red Dispute label is set by Reem reading an email and never cleared by a calmer one,
  // so staff decide when it is over (or flag one Reem missed). Settling it does not hand the
  // lease back to Reem: that stays the separate "Hand back to Reem" tap (the user, 2026-11-21).
  if (what === 'dispute_off') {
    if (!r.dispute) return r;
    await step(r, 'Dispute settled: marked by staff', { user });
    await db.prepare(`UPDATE lease_renewal_dispute_reminders SET status = 'cancelled' WHERE renewal_id = ? AND status = 'ready'`).run(r.id);
    return update(r.id, { dispute: null, ...(r.waiting === 'no_answer' ? { waiting: null } : {}) });
  }
  if (what === 'dispute_on') {
    if (r.dispute) return r;
    if (!OPEN.includes(r.status) && r.status !== 'notice') throw bad('This renewal is not open.', 409);
    await step(r, 'Marked as a dispute by staff', { user });
    await update(r.id, { dispute: `Marked as a dispute by ${user?.name || 'staff'}.` });
    if (r.auto) await stopAuto(r, 'staff marked it as a dispute, so Reem will not email the tenant by itself');
    return getRenewal(r.id);
  }
  // The tenant already knows (told by phone, or an email sent outside Reem): the same as
  // Not renewing, saifsys too, but nothing is emailed.
  if (what === 'not_renewing_quiet') {
    if (!ACTIONS.not_renewing.from.includes(r.status)) throw bad('This renewal is already finished.', 409);
    await saifsys('status', { workflow_id: r.workflow_id, status: 'rejected', note: `The tenant is not renewing: they leave when the lease ends, ${longDate(r.lease.end_date)}` });
    await step(r, `Not renewing: leaves when the lease ends, ${longDate(r.lease.end_date)} (no email sent, the tenant already knew)`, { user });
    return update(r.id, { status: 'not_renewing', waiting: null });
  }
  // The tenant agreed to leave after Legal's notice: Moving out, as any tenant not renewing.
  // No saifsys renewal was ever started for it, so saifsys is not told.
  if (what === 'notice_agrees') {
    if (r.status !== 'notice') throw bad('Only a lease with a legal notice can be marked like this.', 409);
    await step(r, `Tenant agreed to leave when the lease ends, ${longDate(r.lease.end_date)}`, { user });
    return update(r.id, { status: 'not_renewing', waiting: null });
  }
  if (what === 'agreed_quiet') {
    if (!ACTIONS.accept.from.includes(r.status)) throw bad('This renewal is past agreeing.', 409);
    return agreeQuietly(r, user);
  }
  if (what === 'activate') {
    if (!ACTIONS.convert.from.includes(r.status)) throw bad('Mark the renewal as agreed first.', 409);
    return activate(r, user);
  }
  if (what === 'close') {
    if (!OPEN.includes(r.status) && r.status !== 'scheduled') throw bad('This renewal is already finished.', 409);
    await step(r, 'Closed: handled outside Reem', { user });
    return update(r.id, { status: 'closed', waiting: null });
  }
  throw bad('Unknown step.');
}

// ---------- the tenant's emails ----------

/**
 * Called by Tenant care for every new email in its inbox. An answer on a renewal's thread,
 * or from the tenant of a renewal under way, is kept here to be read and Tenant care leaves
 * it alone. Returns whether it was one.
 */
export async function claim(m, uidValidity) {
  const ids = [m.inReplyTo, ...String(m.refs || '').split(/\s+/)].filter(Boolean);
  let r = ids.length && await db.prepare(`SELECT r.id FROM lease_renewal_events e JOIN lease_renewals r ON r.id = e.renewal_id
    WHERE e.kind = 'out' AND e.message_id = ANY(?::text[]) ORDER BY r.id DESC LIMIT 1`).get(ids);
  const via = r ? 'thread' : 'sender';
  if (!r) {
    r = await db.prepare(`SELECT id FROM lease_renewals WHERE lower(lease->>'email') = ? AND status IN ('offer_sent', 'negotiating', 'agreed', 'papers_ok')
      ORDER BY id DESC LIMIT 1`).get(String(m.from || '').toLowerCase());
  }
  if (!r) return false;
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, message_id, ref, status, data, at)
    VALUES (?, 'in', 'Tenant replied', ?, ?, ?, ?, 'new', ?, ?) ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING`)
    .run(r.id, tenantWords(m.text).slice(0, 20000), String(m.subject || '').slice(0, 300), m.messageId || null,
      `${uidValidity}:${m.uid}`, JSON.stringify({ via }), m.at || secs());
  return true;
}
claimTenantMail(claim);

/**
 * What the tenant wrote: their own words above the quoted thread. When there are none, they
 * typed inside the quote (Gmail shows it behind a bar), so it is the quote's start, up to our
 * own email ("Dear ...").
 */
export function tenantWords(text) {
  const own = ownWords(text).replace(/^\s*On .{0,200}wrote:\s*$/gim, '').trim();
  if (own) return own;
  const plain = String(text || '').split('\n').map((l) => l.replace(/^\s*(>\s?)+/, '')).join('\n');
  const parts = plain.split(/^\s*On .{0,200}wrote:\s*$/im);
  const quoted = parts.length > 1 ? parts.slice(1).join('\n') : plain;
  return quoted.split(/^\s*(?:Dear |On .{0,200}wrote:)/im)[0].trim();
}

/** The whole email again, for its attachments: Tenant care only read the first part of it. */
async function fetchMessage(ref) {
  const acc = await inbox();
  if (!acc) return null;
  const [validity, uid] = String(ref).split(':').map(Number);
  return withMailbox(acc, async (c) => {
    const lock = await c.getMailboxLock('INBOX', { readOnly: true });
    try {
      if (Number(c.mailbox.uidValidity) !== validity) return null;
      const m = await c.fetchOne(String(uid), { source: true }, { uid: true });
      return m?.source ? simpleParser(m.source) : null;
    } finally { lock.release(); }
  });
}

const factsOf = (r, s) => [
  `Premises: ${r.lease.building}, Unit ${r.lease.unit} (${r.lease.unit_type || 'unit'}). Tenant: ${r.lease.tenant}.`,
  `Current contract: ${longDate(r.lease.start_date)} to ${longDate(r.lease.end_date)}, ${aed(r.lease.annual_rent)} a year, ${r.lease.cheques} cheques.`,
  r.quote ? `Renewal on offer: ${aed(r.agreed ?? r.offer)} a year from ${longDate(r.quote.start_date)} to ${longDate(r.quote.end_date)}, ${r.quote.cheques.length} cheques: ${r.quote.cheques.map((ch) => `${longDate(ch.date)} ${aed(ch.amount)}`).join('; ')}.` : '',
  r.quote ? offerCharges(r.quote) : '',
  r.quote?.rera ? `Ejari fee: ${aed(r.quote.rera)}.` : '',
  r.quote ? chequeLayout(r.quote, r.agreed ?? r.offer) : '',
  s.payee ? `Cheques are payable to ${s.payee}.` : '',
  ['agreed', 'papers_ok'].includes(r.status) ? `The rent is agreed at ${aed(r.agreed)}; the tenant still has to send the signed agreement${r.lease.payment_method === 'cheque' ? ' and photos of the cheques' : ''}.` : '',
  r.quote?.terms_text ? `Terms: ${r.quote.terms_text.replace(/\n/g, ' ')}` : '',
  r.quote?.required_documents_text ? `Documents needed: ${r.quote.required_documents_text.replace(/\n/g, '; ')}` : '',
].filter(Boolean).join('\n');

/**
 * How saifsys lays the cheques out, for the AI writing to the tenant: the offer's cheques with
 * what each is made of, and the rule, so a reply with new figures (a lower chiller agreed in
 * the emails) follows it instead of splitting the VAT over every cheque. Only for renewals
 * whose cheques are laid out Reem's way; for others the AI is told not to work them out.
 */
function chequeLayout(q, rent) {
  const parts = rent ? chequeParts(q, rent) : null;
  if (!parts) return 'Cheque layout: not known for this renewal. Never work cheque amounts out: say the exact cheques will be in the renewal contract.';
  return [
    'The cheques on offer, and what each is made of:', ...parts,
    'saifsys always lays the cheques out this way, whatever the figures: cheque 1 is its share of the rent and of the chiller plus ALL the VAT, every other fee and the Ejari fee;'
      + ' each other cheque is only the rent divided by the number of cheques, rounded down to the dirham, plus the chiller divided the same way, with no VAT.'
      + ' Cheque 1 takes what the rounding leaves. VAT is never split over the cheques.',
  ].join('\n');
}

/** The charges in the offer, each with its VAT: what the tenant was asked to pay besides the rent. */
function offerCharges(q) {
  const c = chargesOf(q);
  if (!c.items.length) return '';
  return `Charges in our offer: ${c.items.map((x) => `${x.label} ${aed(x.amount)}${x.vat ? ` + VAT ${aed(x.vat)}` : ''}`).join('; ')}.`;
}

/**
 * The current contract as saifsys holds it (the Legal module's lease file): its charges,
 * Ejari, notes and saifsys's own legal cases, so the advisors check what the tenant says
 * against the lease instead of telling the team to go and pull it (the user, 2026-11-03).
 */
async function contractOf(r) {
  // The same lease file chat and the lease panel read (server/leases.js), through this file's saifsys so the tests can stub it.
  try { return leaseText(await leaseFile(r.lease.lease_id, { ask: D.ask })); } catch (err) {
    console.warn('[lease renewals] lease file:', err.message);
    return 'The lease file could not be read from saifsys just now: say so if it matters, once.';
  }
}

async function history(renewalId, before) {
  const rows = await db.prepare(`SELECT kind, body FROM lease_renewal_events WHERE renewal_id = ? AND id < ? AND kind IN ('out', 'in') ORDER BY id DESC LIMIT 8`).all(renewalId, before);
  return rows.reverse().map((x) => `${x.kind === 'out' ? 'We wrote' : 'Tenant wrote'}: ${String(x.body || '').slice(0, 1500)}`).join('\n\n');
}

async function attachmentsOf(e) {
  const parsed = e.ref ? await D.fetch(e.ref) : null;
  const files = [];
  for (const a of parsed?.attachments || []) {
    const mime = String(a.contentType || '').toLowerCase();
    if (!FILE_TYPES[mime] || !a.content?.length || a.content.length > MAX_FILE) continue;
    const name = a.filename || `file.${FILE_TYPES[mime]}`;
    await keep(e.renewal_id, e.id, { name, mime, buffer: a.content });
    files.push({ name, mime, data: a.content.toString('base64') });
  }
  return files;
}

const SAYS = {
  accept: 'Accepts the offer',
  reject: 'Not renewing',
  question: 'Asks a question',
  documents: 'Sent documents',
};

/** Every new email from a tenant, read: what it says on the timeline, and the renewal waits for a person. */
let reading = null;
export function readInbound() {
  reading ||= readNew().finally(() => { reading = null; });
  return reading;
}
async function readNew() {
  const rows = await db.prepare(`SELECT * FROM lease_renewal_events WHERE kind = 'in' AND status = 'new' ORDER BY id LIMIT 20`).all();
  for (const e of rows) {
    const r = await getRenewal(e.renewal_id);
    try {
      await handle(r, e);
    } catch (err) {
      console.warn('[lease renewals] reading an email failed:', err.message);
      await db.prepare(`UPDATE lease_renewal_events SET status = 'error', error = ? WHERE id = ?`).run(String(err.message).slice(0, 500), e.id);
      await update(r.id, { waiting: 'reply', last_in_at: Number(e.at) || secs() });
      if (r.auto) await stopAuto(r, 'it could not read the tenant\'s email');
      else await tell(r, 'The tenant emailed. Reem could not read it: open the renewal to read it yourself.');
    }
  }
  return rows.length;
}

async function handle(r, e) {
  const s = await settings();
  const files = await attachmentsOf(e);
  if (!e.body && e.ref) { // kept before tenantWords knew to look inside the quote
    e.body = tenantWords((await D.fetch(e.ref))?.text).slice(0, 20000);
    if (e.body) await db.prepare('UPDATE lease_renewal_events SET body = ? WHERE id = ?').run(e.body, e.id);
  }
  const set = (title, reading) => db.prepare(`UPDATE lease_renewal_events SET status = 'read', title = ?, reading = ? WHERE id = ?`).run(title, JSON.stringify(reading), e.id);
  // Handled outside Reem: staff answer from their own mailbox (an offer changed by hand, a
  // final term after a Legal Notice). A reply on Reem's old thread is kept here and staff are
  // told, but Reem does not read it, copy it to saifsys or act on it (the user, 2026-11-10).
  if (r.status === 'closed') {
    await set('Tenant emailed (handled outside Reem)', { note: 'Not read by Reem: staff handle this renewal themselves.' });
    return tell(r, 'The tenant emailed about this renewal. It is handled outside Reem: answer from your mailbox.');
  }
  await update(r.id, { last_in_at: Number(e.at) || secs() });
  // A reply to Legal's notice of non-renewal: there is no offer to read it against, so it is
  // kept, waits for a person and they are told. Reem never answers it.
  if (r.status === 'notice') {
    await set('Tenant replied to the notice', { note: 'A reply to the legal notice: read it and answer from the renewal page.' });
    await update(r.id, { waiting: 'reply' });
    return tell(r, 'The tenant replied to the legal notice. Open it to answer.');
  }

  // Papers for an agreed renewal: read and checked against saifsys's cheque schedule.
  if (['agreed', 'papers_ok'].includes(r.status) && files.length) {
    const docs = await D.readDocs(files);
    const received = addPapers(r.received || {}, docs);
    const check = checkPapers({ ...r, received }, received, s.payee);
    await set(`Tenant sent ${files.length} file${files.length > 1 ? 's' : ''}`, { docs });
    await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, data, at) VALUES (?, 'papers', ?, ?, ?)`)
      .run(r.id, check.complete ? 'Papers complete: everything matches' : `Papers: ${check.missing.length + check.wrong.length} thing${check.missing.length + check.wrong.length > 1 ? 's' : ''} to fix`,
        JSON.stringify({ check, docs }), secs());
    await update(r.id, { received, papers: check, waiting: 'papers', status: 'agreed' });
    await mirror(r, `The tenant emailed ${files.length} file${files.length > 1 ? 's' : ''}. ${check.complete ? 'Papers complete.' : `To fix: ${[...check.wrong, ...check.missing].join('; ')}`}`, { text: e.body, files });
    if (r.auto && !s.paused && !r.dispute) return autoPapers(await getRenewal(r.id), check);
    return tell(r, check.complete ? 'The papers are complete. Check them and convert in saifsys.' : 'The tenant sent papers: some things need fixing.');
  }

  const reading = await D.readReply({ facts: factsOf(r, s), history: await history(r.id, e.id), text: e.body });
  if (e.data?.via === 'sender' && reading.intent === 'unclear' && !reading.dispute && !reading.asksLess) {
    await set('Tenant emailed (not about the renewal, it seems)', { ...reading, note: 'Matched only by who sent it.' });
    return null;
  }
  // "Asks for" the very rent we offered reads like a haggle; it is a yes, usually with a
  // condition in the email (PARK PLACE 702, 2026-11-21). Only the words change, not the intent.
  const same = reading.intent === 'counter' && Number(reading.amount) === Number(r.agreed ?? r.offer);
  const title = same ? `Tenant agrees to ${aed(reading.amount)}, with conditions in the email`
    : reading.intent === 'counter' ? `Tenant asks for ${aed(reading.amount)}` : (reading.summary || SAYS[reading.intent] || 'Tenant replied');
  await set(title, reading);
  await mirror(r, `The tenant replied: ${title}${reading.dispute ? ' (disputes it)' : ''}`, { text: e.body, files });
  await update(r.id, {
    waiting: 'reply',
    ...(reading.intent === 'counter' ? { tenant_offer: reading.amount } : reading.intent === 'accept' ? { tenant_offer: null } : {}),
    ...(reading.dispute ? { dispute: reading.disputeNote || 'The tenant disputes the renewal.' } : {}),
  });
  const auto = s.paused ? null : autoAnswer(r, reading);
  if (auto) {
    try {
      await send(null, { id: r.id, ...auto.ask });
      await tell(r, `${title}. Reem ${auto.did}.`);
    } catch (err) {
      console.warn('[lease renewals] answering by itself failed:', err.message);
      await update(r.id, { waiting: 'reply', error: String(err.message).slice(0, 500) });
      await stopAuto(r, `it could not answer "${title}" (${err.message})`);
    }
  } else if (reading.dispute && r.auto) {
    await stopAuto(r, `the tenant disputes the renewal, so Reem will not email them by itself`);
  } else {
    const ready = reading.intent === 'accept' && !reading.dispute ? '. The contract email is ready: tap Agree, check it, then Send' : '';
    await tell(r, `${reading.dispute ? '⚠️ Dispute: ' : ''}${title}${ready}${r.auto && !s.paused && !ready ? ' (needs you)' : ''}`);
  }
  // Advisors answer only when a person asks them something (the user, 2026-11-03).
  return null;
}

/**
 * What Reem answers by itself, on an automatic renewal: a counter or a request for less gets
 * the RERA index rent, once (never a counter-offer of Reem's own). Anything else is for a
 * person: null. An acceptance too: the contract never goes by itself (the user, 2026-11-20).
 * A person opens Agree, reads the email and the figures Reem has ready, and taps Send.
 * A tenant who disputes it (RDC, a lawyer, "illegal") never gets an email from Reem by
 * itself again, on this renewal: a person answers every step (the user, 2026-11-02).
 */
export function autoAnswer(r, reading) {
  if (!r.auto || !['offer_sent', 'negotiating'].includes(r.status)) return null;
  if (reading.dispute || r.dispute) return null;
  if (reading.intent === 'accept') return null;
  const pushback = reading.intent === 'counter' || reading.asksLess;
  if (pushback && r.rent_source?.kind === 'manual' && r.rera_pct !== null) {
    const index = indexRentFrom(r.lease.annual_rent, r.rera_pct);
    if (index < r.offer) return { ask: { action: 'index', pct: r.rera_pct }, did: `offered the RERA index rent, ${aed(index)}` };
  }
  return null;
}

/** Papers on an automatic renewal: complete ones are renewed in saifsys, others sent back, up to three times. */
async function autoPapers(r, check) {
  try {
    if (check.complete) {
      await mark(null, r.id, 'papers_ok');
      // The last step stays a person's for now (the user, 2026-10-24): Renew in saifsys makes
      // the new lease and its invoices, and that is checked against accounts first.
      return tell(r, 'The papers match. Check them and tap Renew in saifsys.');
    }
    const { n } = await db.prepare(`SELECT count(*)::int AS n FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'out' AND title = ? AND user_id IS NULL`)
      .get(r.id, ACTIONS.fix.title());
    if (n >= AUTO_FIXES) return stopAuto(r, `the papers are still not right after ${AUTO_FIXES} tries`);
    await send(null, { id: r.id, action: 'fix' });
    return tell(r, 'The papers were not right. Reem asked the tenant to fix them.');
  } catch (err) {
    console.warn('[lease renewals] papers by itself failed:', err.message);
    await update(r.id, { waiting: 'papers', error: String(err.message).slice(0, 500) });
    return stopAuto(r, `it could not finish the papers (${err.message})`);
  }
}

/**
 * "Rewrite with Reem": the reply in the box, written again as the building management team.
 * With what the person asked for ("tell him we agree with his offer"), Reem writes the reply
 * that says that, from the emails, and the box's words are only a starting point. Nothing is sent.
 */
export async function rewrite(id, text, ask) {
  const r = await getRenewal(id);
  if (!r) throw bad('Renewal not found', 404);
  // Only the words between the greeting and the sign-off are rewritten; both are put back as they are.
  const lines = String(text || '').split('\n');
  const start = lines[0]?.trim() === dear(r) ? 1 : 0;
  const signAt = lines.findIndex((l) => l.trim() === SIGN[1]);
  const words = lines.slice(start, signAt > start ? signAt : undefined).join('\n').trim();
  const wish = String(ask || '').trim().slice(0, 2000);
  if (!words && !wish) throw bad('Write a few words first, then Reem can write them again.');
  const s = await settings();
  const got = await D.rewriteReply({ facts: factsOf(r, s), thread: await thread(r.id), draft: words, ask: wish });
  const { reply, terms } = typeof got === 'string' ? { reply: got, terms: null } : got;
  if (!terms) return { text: replyText(r, noFigures(reply).replace(FIGURES, '').trim()) };
  return { text: replyText(r, await withFigures(r, reply, terms, s)) };
}

// Where the AI wants the terms in a reply; Reem puts saifsys's figures there.
const FIGURES = /^[ \t]*\{\{FIGURES\}\}[ \t]*$/m;

/**
 * Any figures list the AI wrote anyway: a bullet or a numbered line with an amount in it
 * ("- Total: AED 66,000", "1. 25 February 2027: AED 16,800"). Taken out, because its sums
 * were wrong even with the rule in front of it; saifsys's own block goes in instead.
 */
const noFigures = (text) => String(text).split('\n').filter((l) => !/^\s*(?:[-•*]|\d{1,2}[.)])\s.*\bAED\b/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n');

/**
 * The terms a reply states, as saifsys prices them: the rent, each charge with its VAT, the
 * Ejari fee, the total and every cheque with what it is made of (the offer's own block). A
 * quote saves nothing in saifsys. saifsys must take the fees asked for, or nothing is written.
 */
async function withFigures(r, reply, terms, s) {
  if (!r.quote?.fees) throw bad('This renewal has no figures from saifsys yet, so Reem cannot write them. Write the reply without them.', 409);
  const fee = (v) => (v === null || v === undefined || !(Number(v) >= 0) ? null : Math.round(Number(v) * 100) / 100);
  const rent = terms.rent > 0 ? Math.round(terms.rent) : (r.agreed ?? r.offer);
  const fees = { pest: 0, ...r.quote.fees };
  if (fee(terms.admin) !== null) fees.admin = fee(terms.admin);
  if (fees.chiller_shown && fee(terms.chiller) !== null) fees.chiller = fee(terms.chiller);
  const q = await quoteFor(r.lease, rent, r.cheques || r.lease.cheques || 4, fees);
  if (round2(q.fees?.admin) !== round2(fees.admin) || round2(q.fees?.chiller) !== round2(fees.chiller)) {
    throw bad(`saifsys priced the admin fee at ${aed(q.fees?.admin || 0)} and the chiller at ${aed(q.fees?.chiller || 0)}, not ${aed(fees.admin)} and ${aed(fees.chiller)}, so Reem did not write the figures.`, 409);
  }
  const block = [...offerLines(q, rent), ...(s.payee ? [`- Cheques payable to ${s.payee}`] : [])].join('\n');
  const words = noFigures(reply);
  return FIGURES.test(words) ? words.replace(FIGURES, block) : `${words.trim()}\n\n${block}`;
}

// ---------- the advisors ----------

/** The agents the master picked to advise, as they are now. */
async function advisors(s) {
  const ids = (s.advisors || []).map(Number).filter(Boolean);
  if (!ids.length) return [];
  return db.prepare('SELECT id, name, icon, color, persona FROM agents WHERE id = ANY(?::int[]) ORDER BY id').all(ids);
}

/**
 * Who a person may ask about a renewal: the picked advisors, and the agents in their own
 * sidebar. Picked advisors are ticked first.
 */
async function askable(user, s) {
  const picked = await advisors(s);
  const own = user ? await listedAgents(user) : [];
  const seen = new Set(picked.map((a) => a.id));
  return [...picked.map((a) => ({ ...a, picked: true })),
    ...own.filter((a) => !seen.has(a.id) && seen.add(a.id)).map(({ id, name, icon, color, persona }) => ({ id, name, icon, color, persona, picked: false }))];
}

// Emails are given whole (up to 6,000 characters): a long dispute email cut at 2,000 lost
// what the tenant said about last year's RDC case (2026-11-03, PARK PLACE 203).
async function thread(renewalId) {
  const rows = await db.prepare(`SELECT kind, body, at FROM lease_renewal_events WHERE renewal_id = ? AND kind IN ('out', 'in') ORDER BY at DESC, id DESC LIMIT 12`).all(renewalId);
  const emails = rows.reverse().map((x) => `${x.kind === 'out' ? 'We wrote' : 'Tenant wrote'} (${dubaiDate(Number(x.at) * 1000)}):\n${String(x.body || '').slice(0, 6000)}`).join('\n\n');
  const notes = await teamNotes(renewalId);
  return notes ? `${emails}\n\n${notes}` : emails;
}

/**
 * The notes the team wrote on the timeline ("Tenant called, wants 4 cheques"), so a reply or
 * an advisor's view knows what happened outside the emails. They are private: the tenant
 * never wrote or saw them, so they are never quoted to the tenant.
 */
async function teamNotes(renewalId) {
  const rows = await db.prepare(`SELECT e.body, e.at, u.name AS by FROM lease_renewal_events e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.renewal_id = ? AND e.kind = 'note' ORDER BY e.at DESC, e.id DESC LIMIT 20`).all(renewalId);
  if (!rows.length) return '';
  return `Notes our team wrote on this renewal (private: the tenant has not seen them; use what they say, never quote or mention the notes to the tenant):\n${
    rows.reverse().map((x) => `- ${dubaiDate(Number(x.at) * 1000)}, ${x.by || 'the team'}: ${String(x.body || '').slice(0, 2000)}`).join('\n')}`;
}

const NOTE_MAX = 4000;

/** A note a person adds to the timeline, at the current time. */
export async function addNote(user, id, text) {
  const body = String(text || '').trim().slice(0, NOTE_MAX);
  if (!body) throw bad('Write the note first.');
  const r = await db.prepare('SELECT id FROM lease_renewals WHERE id = ?').get(Number(id) || 0);
  if (!r) throw bad('Not found', 404);
  const { id: eventId } = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, user_id, at) VALUES (?, 'note', 'Note', ?, ?, ?) RETURNING id`)
    .run(r.id, body, user.id, secs());
  return { id: eventId };
}

// Only whoever wrote a note changes or deletes it (the master may too): it is their words.
const ownNote = async (user, id, eventId) => {
  const e = await db.prepare(`SELECT id, user_id FROM lease_renewal_events WHERE id = ? AND renewal_id = ? AND kind = 'note'`).get(Number(eventId) || 0, Number(id) || 0);
  if (!e) throw bad('Not found', 404);
  if (e.user_id !== user.id && !isMaster(user)) throw bad('Only whoever wrote this note can change it.', 403);
  return e;
};

export async function editNote(user, id, eventId, text) {
  const body = String(text || '').trim().slice(0, NOTE_MAX);
  if (!body) throw bad('A note cannot be empty: delete it instead.');
  const e = await ownNote(user, id, eventId);
  await db.prepare(`UPDATE lease_renewal_events SET body = ?, data = jsonb_build_object('edited', ?::bigint) WHERE id = ?`).run(body, secs(), e.id);
  return { ok: true };
}

export async function deleteNote(user, id, eventId) {
  const e = await ownNote(user, id, eventId);
  await db.prepare('DELETE FROM lease_renewal_events WHERE id = ?').run(e.id);
  return { ok: true };
}

/**
 * What the team already asked the advisors on this renewal and what they answered, oldest
 * first, so a follow-up ("you should suggest the chiller fee") builds on it instead of
 * starting again (the user, 2026-11-03).
 */
async function earlierAdvice(renewalId) {
  const rows = await db.prepare(`SELECT e.body, e.data, e.at, u.name AS by FROM lease_renewal_events e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.renewal_id = ? AND e.kind = 'advice' ORDER BY e.at DESC, e.id DESC LIMIT 6`).all(renewalId);
  return rows.reverse().map((x) => [
    `${dubaiDate(Number(x.at) * 1000)}, ${x.data?.agent?.name || 'An advisor'}${x.data?.ask ? `, asked by ${x.by || 'the team'}: "${x.data.ask}"` : ''}`,
    `Answer: ${String(x.body || '').slice(0, 1500)}`,
    // Only a suggestion: what went to the tenant is in the emails, so it is never taken as sent.
    x.data?.reply ? `Reply it suggested (a draft only, NOT sent to the tenant): ${String(x.data.reply).slice(0, 1000)}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
}

/**
 * What a person asked, answered by each agent they picked, side by side on the timeline:
 * an answer, and an email to the tenant only when they asked for one. With no agents
 * named, the picked advisors answer. One that fails is left out and the others still answer.
 */
export async function askAdvisors(r, { user = null, ask = '', agentIds = null } = {}) {
  const s = await settings();
  const reach = await askable(user, s);
  const wanted = Array.isArray(agentIds) ? new Set(agentIds.map(Number).filter(Boolean)) : null;
  const team = wanted ? reach.filter((a) => wanted.has(a.id)) : reach.filter((a) => a.picked);
  if (!team.length) return 0;
  const question = String(ask || '').trim().slice(0, 2000);
  const facts = `${factsOf(r, s)}\n\n${await contractOf(r)}`;
  const emails = await thread(r.id);
  const earlier = await earlierAdvice(r.id);
  const answers = await Promise.allSettled(team.map((agent) => D.advise({ agent, facts, thread: emails, dispute: r.dispute, ask: question, earlier })));
  let n = 0;
  for (const [i, a] of answers.entries()) {
    const agent = team[i];
    if (a.status !== 'fulfilled' || !a.value.view) { console.warn(`[lease renewals] ${agent.name} could not advise:`, a.reason?.message || 'no answer'); continue; }
    await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, data, user_id, at) VALUES (?, 'advice', ?, ?, ?, ?, ?)`)
      .run(r.id, `${agent.name}'s view`, a.value.view,
        JSON.stringify({ agent: { id: agent.id, name: agent.name, icon: agent.icon, color: agent.color }, reply: a.value.reply, asked: !!user, ask: question || null }),
        user?.id || null, secs());
    n += 1;
  }
  if (!n) throw bad('None of the advisors could answer just now. Try again in a minute.', 502);
  return n;
}

// ---------- the RDC case pack ----------

const INTERNAL_STEP = /Reem|Taken over|Read, no reply needed/i;
const KIND = { out: 'Email to the tenant', in: 'Email from the tenant', step: 'Step', papers: 'Papers checked' };

/**
 * One PDF for a person to upload to RDC: the lease, what happened, every step oldest first,
 * and a numbered list of the emails and files. The advisors' views are the landlord's own
 * advice, so they are left out.
 */
export async function casePack(r) {
  const s = await settings();
  const all = await db.prepare(`SELECT id, kind, title, subject, body, status, at FROM lease_renewal_events WHERE renewal_id = ? AND kind NOT IN ('advice', 'team', 'note') ORDER BY at, id`).all(r.id);
  // Reem's own workings ("Reem stopped: it could not read the tenant's email", "Taken over")
  // mean nothing to RDC and read like a fault on our side, so the pack leaves them out.
  const events = all.filter((e) => !(e.kind === 'step' && INTERNAL_STEP.test(e.title || '')));
  const files = await db.prepare('SELECT event_id, name FROM lease_renewal_files WHERE renewal_id = ? ORDER BY id').all(r.id);
  const on = (e) => dubaiDate(Number(e.at) * 1000);
  const facts = `${factsOf(r, s)}${r.dispute ? `\nWhat the tenant disputes: ${r.dispute}` : ''}`;
  // The emails themselves, not just their titles: from "Reply sent" alone the summary could
  // not say what was offered or argued, and guessed (2026-11-07, PARK PLACE 203).
  const story = events.map((e) => {
    const head = `${on(e)}: ${KIND[e.kind] || e.kind}: ${e.title}`;
    const email = e.kind === 'in' || (e.kind === 'out' && e.status === 'sent');
    return email && e.body ? `${head}\n${String(e.body).slice(0, 3000)}` : head;
  }).join('\n\n');
  const summary = await D.caseSummary({ facts, story }).catch((err) => { console.warn('[lease renewals] case summary:', err.message); return null; });
  // Short labelled lines and one table row per email: paragraphs, even true ones, were too
  // hard to follow (the user, 2026-11-07).
  const cell = (x) => String(x || '').replace(/\|/g, '/');
  const dated = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? longDate(d) : d);
  const inShort = summary ? [
    ['The dispute', summary.issue], ['Landlord\'s latest offer', summary.landlord], ['Tenant\'s position', summary.tenant], ['Where it stands', summary.now],
  ].filter(([, v]) => v).map(([k, v]) => `- **${k}:** ${v}`) : [];
  const steps = summary?.steps?.length
    ? ['| Date | From | What they said |', '| --- | --- | --- |', ...summary.steps.map((x) => `| ${cell(dated(x.date))} | ${cell(x.from)} | ${cell(x.said)} |`)]
    : [];

  const papers = [];
  for (const e of events) {
    if (e.kind === 'out' && e.status === 'sent') papers.push(`${on(e)}: email to the tenant, "${e.subject || e.title}"`);
    if (e.kind === 'in') papers.push(`${on(e)}: email from the tenant${e.subject ? `, "${e.subject}"` : ''}`);
    for (const f of files.filter((x) => x.event_id === e.id)) papers.push(`${on(e)}: ${f.name} (${e.kind === 'out' ? 'sent to' : 'from'} the tenant)`);
  }
  const markdown = [
    `**Tenant:** ${r.lease.tenant}  `, `**Email:** ${r.lease.email}  `, `**Premises:** ${r.lease.building}, Unit ${r.lease.unit}${r.lease.premises_number ? ` (premises ${r.lease.premises_number})` : ''}  `,
    ...(r.lease.ejari ? [`**Ejari:** ${r.lease.ejari}  `] : []),
    `**Current contract:** ${longDate(r.lease.start_date)} to ${longDate(r.lease.end_date)}, ${aed(r.lease.annual_rent)} a year  `,
    ...(r.offer ? [`**Renewal rent offered:** ${aed(r.offer)} a year${r.rent_source?.kind === 'rera_index' || r.rent_source?.kind === 'dld_api' ? ' (RERA Rental Index)' : ''}  `] : []),
    ...(r.tenant_offer && r.tenant_offer !== r.offer ? [`**Rent the tenant asked for:** ${aed(r.tenant_offer)} a year  `] : []),
    ...(r.agreed ? [`**Rent agreed:** ${aed(r.agreed)} a year  `] : []),
    ...(r.dispute ? [`**What the tenant disputes:** ${r.dispute}`] : []), '',
    ...(inShort.length ? ['## In short', '', ...inShort, ''] : []),
    // The table says it all; the bare timeline only stands in when there is no table.
    ...(steps.length ? ['## What each side wrote', '', ...steps, '']
      : ['## Timeline', '', ...events.map((e) => `- **${on(e)}** ${KIND[e.kind] || e.kind}: ${e.title}`), '']),
    '## Emails and papers', '', ...(papers.length ? papers.map((p, i) => `${i + 1}. ${p}`) : ['None yet.']),
  ].join('\n');
  return renderPdf({ title: `RDC case pack: ${r.lease.building}, Unit ${r.lease.unit}`, markdown, date: new Date(D.now()) });
}

// ---------- silence ----------

/** Reminders after ten days of silence, twice, by Reem itself; then No answer, for a person. None to a tenant who disputes it. */
export async function chase() {
  const s = await settings();
  if (!s.reminders) return;
  const rows = await db.prepare(`SELECT id FROM lease_renewals WHERE status IN ('offer_sent', 'negotiating', 'agreed') AND waiting IS NULL AND dispute IS NULL`).all();
  const nowS = secs();
  for (const { id } of rows) {
    const r = await getRenewal(id);
    if (!r.last_out_at || (r.last_in_at && r.last_in_at > r.last_out_at)) continue; // the tenant spoke last
    if ((nowS - r.last_out_at) / 86400 < REMIND_AFTER) continue;
    if (r.reminders >= REMINDERS) {
      await update(r.id, { waiting: 'no_answer' });
      await step(r, `No answer after ${REMINDERS} reminders`);
      await tell(r, `No answer from the tenant, ${daysBetween(today(), r.lease.end_date)} days before the lease ends.`);
      continue;
    }
    await mail(r, { title: `Reminder ${r.reminders + 1} sent by Reem`, text: reminderText(r, s.payee) });
    await update(r.id, { reminders: r.reminders + 1 });
  }
}

/**
 * A tenant who disputes it and has gone quiet: 25 days after our last email (a person's reply
 * to the dispute, or a reminder) Reem gets a short reminder ready and buzzes the renewals
 * people; nothing goes until one of them taps Send. Twice at most since the tenant last wrote,
 * then No answer, for a person to decide (legal, RDC). A reply from the tenant, another email
 * of ours, or the renewal ending drops a reminder still waiting.
 */
export async function disputeChase() {
  const s = await settings();
  const ready = await db.prepare(`SELECT d.id, d.renewal_id, d.created_at, r.status, r.dispute, r.last_in_at, r.last_out_at FROM lease_renewal_dispute_reminders d
    JOIN lease_renewals r ON r.id = d.renewal_id WHERE d.status = 'ready'`).all();
  for (const x of ready) {
    const stale = !ACTIONS.remind.from.includes(x.status) || !x.dispute || !s.reminders
      || Number(x.last_in_at || 0) >= Number(x.created_at) || Number(x.last_out_at || 0) > Number(x.created_at);
    if (stale) await db.prepare(`UPDATE lease_renewal_dispute_reminders SET status = 'cancelled' WHERE id = ? AND status = 'ready'`).run(x.id);
  }
  if (!s.reminders) return;
  const rows = await db.prepare(`SELECT id FROM lease_renewals r WHERE status IN ('offer_sent', 'negotiating', 'agreed') AND waiting IS NULL
    AND dispute IS NOT NULL AND last_out_at IS NOT NULL AND (last_in_at IS NULL OR last_out_at > last_in_at) AND last_out_at <= ?
    AND NOT EXISTS (SELECT 1 FROM lease_renewal_dispute_reminders d WHERE d.renewal_id = r.id AND d.status = 'ready')`)
    .all(secs() - DISPUTE_REMIND_AFTER * 86400);
  for (const { id } of rows) {
    const r = await getRenewal(id);
    const { n } = await db.prepare(`SELECT count(*)::int AS n FROM lease_renewal_dispute_reminders WHERE renewal_id = ? AND status = 'sent' AND sent_at > ?`)
      .get(r.id, r.last_in_at || 0);
    if (n >= DISPUTE_REMINDERS) {
      await update(r.id, { waiting: 'no_answer' });
      await step(r, `No answer to the dispute after ${DISPUTE_REMINDERS} reminders`);
      await tell(r, `No answer from the tenant after ${DISPUTE_REMINDERS} dispute reminders. Decide the next step.`);
      continue;
    }
    const made = await db.prepare(`INSERT INTO lease_renewal_dispute_reminders (renewal_id, n, created_at) VALUES (?, ?, ?)
      ON CONFLICT (renewal_id) WHERE status = 'ready' DO NOTHING RETURNING id`).get(r.id, n + 1, secs());
    if (!made) continue;
    await step(r, `Dispute reminder ${n + 1} ready: no reply for ${DISPUTE_REMIND_AFTER} days. Nothing goes until a person taps Send`);
    await tell(r, `No reply to the dispute for ${DISPUTE_REMIND_AFTER} days. Reminder ${n + 1} is ready: tap Send.`);
  }
}

// ---------- the offers due, and the leases waiting for the RERA check ----------

/** Scheduled offers whose day has come, sent by Reem. One that fails stops, for staff to Send now. */
export async function sendDue() {
  if ((await settings()).paused) return;
  // A lease on hold waits quietly: no error, no push. Released, it goes on the next round.
  const rows = await db.prepare(`SELECT id FROM lease_renewals r WHERE status = 'scheduled' AND auto AND end_date <= ?
    AND NOT EXISTS (SELECT 1 FROM lease_renewal_holds h WHERE h.lease_id = r.lease_id AND h.end_date = r.end_date AND h.released_at IS NULL) ORDER BY end_date, id`)
    .all(addDays(today(), SEND_AT));
  for (const { id } of rows) {
    const r = await getRenewal(id);
    try {
      await sendPlanned(r);
      await tell(r, `Reem sent the renewal offer, ${aed(r.offer)} a year.`);
    } catch (e) {
      console.warn('[lease renewals] a scheduled offer failed:', e.message);
      await update(r.id, { waiting: 'error', error: String(e.message).slice(0, 500) });
      await stopAuto(r, `it could not send the offer (${e.message})`);
    }
  }
}

/**
 * The one step that is a person's: leases 120 days or less from their end that nobody has
 * started, told to the renewals people in one push, each lease once.
 */
let nudgedAt = 0;
export async function nudge() {
  if (D.now() - nudgedAt < 3600_000) return 0;
  nudgedAt = D.now();
  const started = new Set((await db.prepare('SELECT lease_id, end_date FROM lease_renewals').all()).map((x) => `${x.lease_id}:${x.end_date}`));
  const told = new Set((await db.prepare('SELECT lease_id, end_date FROM lease_renewal_nudges').all()).map((x) => `${x.lease_id}:${x.end_date}`));
  const held = await heldKeys();
  // Already checked on the RERA index: the person knows, it only waits for Start.
  const checked = new Set((await db.prepare('SELECT lease_id, end_date FROM lease_renewal_rera_checks').all()).map((x) => `${x.lease_id}:${x.end_date}`));
  const fresh = (await dueLeases()).filter((l) => daysLeft(l.end_date) <= SEND_AT && !l.saifsys_renewal && !l.saifsys_rejected
    && !started.has(`${l.lease_id}:${l.end_date}`) && !told.has(`${l.lease_id}:${l.end_date}`) && !held.has(`${l.lease_id}:${l.end_date}`)
    && !checked.has(`${l.lease_id}:${l.end_date}`));
  if (!fresh.length) return 0;
  for (const l of fresh) await db.prepare('INSERT INTO lease_renewal_nudges (lease_id, end_date) VALUES (?, ?) ON CONFLICT DO NOTHING').run(l.lease_id, l.end_date);
  const one = fresh.length === 1 ? `${fresh[0].building} ${fresh[0].unit}` : `${fresh.length} leases`;
  D.push(await holders(), { title: 'Lease renewals', body: `${one} ${fresh.length === 1 ? 'is' : 'are'} due: check the RERA index so Reem can send the offer${fresh.length === 1 ? '' : 's'}.`, url: '/?renewals=list', tag: 'renewals-due' })?.catch?.(() => {});
  return fresh.length;
}
export const resetNudge = () => { nudgedAt = 0; };

// ---------- the clock ----------

let timer = null;
let busy = false;
export async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (saifsysConfigured()) await checkPortal();
    await readInbound();
    await chase();
    await disputeChase();
    await resend();
    if (saifsysConfigured()) {
      await sendDue();
      await nudge();
    }
  } catch (e) {
    console.warn('[lease renewals]', e.message);
  } finally { busy = false; }
}

export function startLeaseRenewals() {
  if (timer) return;
  timer = setInterval(tick, EVERY);
  timer.unref?.();
  setTimeout(tick, 60_000);
}

// ---------- routes ----------

const out = (r) => r && {
  id: r.id, status: r.status, waiting: r.waiting, dispute: r.dispute, error: r.error, offer: r.offer, agreed: r.agreed,
  tenantOffer: r.tenant_offer, cheques: r.cheques, rentSource: r.rent_source, workflowId: r.workflow_id,
  schedule: r.quote?.cheques || null, total: r.quote?.cheques_total ?? null, start: r.quote?.start_date ?? null, end: r.quote?.end_date ?? null,
  // The admin and chiller fees as the renewal has them now, for the Agree and Counter boxes.
  fees: r.quote?.fees ? { admin: Number(r.quote.fees.admin) || 0, chiller: Number(r.quote.fees.chiller) || 0, chillerShown: !!r.quote.fees.chiller_shown } : null,
  papers: r.papers, reminders: r.reminders,
  // Taken over from the staff: the tenant can answer in the tenant portal as well as by email.
  portal: r.portal_seen !== null && r.portal_seen !== undefined,
  // When the Tenant care inbox was last looked through for this tenant's emails; null = never.
  pastAt: r.past_at ?? null,
  disputeReminder: r.dispute_reminder ? { n: r.dispute_reminder.n, readyAt: Number(r.dispute_reminder.created_at) } : null, lastOutAt: r.last_out_at, lastInAt: r.last_in_at, updatedAt: r.updated_at,
  auto: r.auto, reraPct: r.rera_pct, indexRent: r.rera_pct !== null ? indexRentFrom(r.lease.annual_rent, r.rera_pct) : null,
  sendOn: r.status === 'scheduled' ? sendDate(r.lease) : null,
  // A saved first offer: what was typed and its words, to carry on from.
  draft: r.status === 'draft' ? { ask: r.plan?.ask || null } : null,
};

const daysLeft = (end) => daysBetween(today(), end);
const card = (l, r, hold = null, rera = null, ready = null) => ({
  lease_id: l.lease_id, building: l.building, unit: l.unit, unit_type: l.unit_type, bedrooms: l.bedrooms, tenant: l.tenant, email: l.email || null,
  premises_number: l.premises_number || null, ejari: l.ejari || null, start_date: l.start_date, end_date: l.end_date,
  annual_rent: l.annual_rent, cheques: l.cheques, days_left: daysLeft(l.end_date), saifsys_renewal: l.saifsys_renewal || null,
  saifsys_rejected: !!l.saifsys_rejected,
  // On hold: why, who and when, so nobody wonders later why it never started.
  hold: hold ? { reason: hold.reason, by: hold.by || null, at: Number(hold.at) } : null,
  // RERA index checked: the %, who and when.
  rera_check: rera ? { pct: Number(rera.pct), by: rera.by || null, at: Number(rera.at) } : null,
  renewal: out(r),
  // The answer Reem has ready for the tenant's last email (or the person's own kept draft), so
  // the card shows it and Reply opens it straight from the list (the user, 2026-12-16).
  ready_reply: ready,
});

/**
 * The start of the reply waiting on each renewal whose tenant waits for us: the person's kept
 * draft first, else what Reem suggested for the tenant's last email. Figures are left out, as
 * in the email itself. One query for the whole list.
 */
async function readyReplies(rows) {
  const ids = rows.filter((r) => r.waiting === 'reply' || (r.dispute && r.last_in_at && !(r.last_out_at > r.last_in_at))).map((r) => r.id);
  if (!ids.length) return new Map();
  const got = await db.prepare(`SELECT r.id, d.text AS kept, (SELECT e.reading->>'suggestedReply' FROM lease_renewal_events e
      WHERE e.renewal_id = r.id AND e.kind = 'in' ORDER BY e.id DESC LIMIT 1) AS suggested
    FROM lease_renewals r LEFT JOIN lease_renewal_drafts d ON d.renewal_id = r.id WHERE r.id = ANY(?::int[])`).all(ids);
  const short = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 240);
  return new Map(got.filter((x) => x.kept || x.suggested)
    .map((x) => [x.id, x.kept ? { text: short(x.kept.replace(/^Dear[^\n]*\n+/, '')), mine: true } : { text: short(noFigures(x.suggested)), mine: false }]));
}

// ---------- emailing the team ----------
//
// "Email someone" on a renewal: accounts to review the figures, legal to look at a dispute, or
// any colleague. It goes from the person's own mailbox, never the Tenant care inbox: replies
// to that inbox are read as the tenant's, so accounts answering there could have Reem answer
// the tenant. Only addresses in the company address book, as in chat. The email is kept on
// the timeline (kind 'team') but is never part of the thread with the tenant or the RDC pack.

export const TEAM_REASONS = {
  accounts: { label: 'Accounts review', to: ['accounts@ainalreempro.com'],
    ask: 'Ask accounts to review and confirm the renewal figures before we go ahead: current rent and the new rent, the charges, VAT and Ejari, the cheque schedule and who the cheques are payable to, and whether the tenant has anything outstanding.' },
  legal: { label: 'Legal check', to: ['legal@ainalreempro.com'],
    ask: 'Ask legal to look at this renewal: where it stands, our offer, what the tenant says (in short, and the dispute if there is one), and what we would like their view on.' },
  cheques: { label: 'Cheques / payment', to: ['accounts@ainalreempro.com'],
    ask: 'About the cheques for the renewal: the schedule (dates and amounts), who they are payable to, and what has been received or is still needed.' },
  other: { label: 'Other', to: [], ask: 'Whatever the sender asks for in their note, with the renewal figures the reader would need.' },
};

const STANDING = {
  scheduled: 'The offer is ready but not sent to the tenant yet.', offer_sent: 'The offer was sent; waiting for the tenant.',
  negotiating: 'Negotiating with the tenant.', agreed: 'The rent is agreed; waiting for the signed agreement and the cheques.',
  papers_ok: 'The signed agreement and cheques match; ready to renew in saifsys.', converted: 'Renewed in saifsys.',
  not_renewing: 'The tenant is not renewing.', closed: 'Handled outside Reem.',
};

/** Where the renewal stands, for an email to the team: the facts, then the status in plain words. */
const teamFacts = async (r) => [
  factsOf(r, await settings()),
  STANDING[r.status] ? `Where it stands: ${STANDING[r.status]}` : '',
  r.tenant_offer && !r.agreed ? `The tenant asks for ${aed(r.tenant_offer)} a year.` : '',
  r.dispute ? `The tenant disputes it: ${r.dispute}` : '',
  r.papers && !r.papers.complete ? `Papers still to fix: ${[...(r.papers.missing || []), ...(r.papers.wrong || [])].join('; ')}` : '',
  r.workflow_id ? `saifsys renewal #${r.workflow_id}.` : '',
].filter(Boolean).join('\n');

/** What the sheet opens with: who it would go from, and the addresses it may go to. */
export async function teamMailSetup(user) {
  const box = await D.mailbox(user.id);
  const { added } = await listAddresses();
  return {
    from: box?.canSend ? box.address : null,
    // Why it cannot send, said once on the sheet rather than after the person wrote it all.
    problem: box?.canSend ? null : box
      ? `Your mailbox (${box.address}) is connected for reading only. Turn on sending for it in Settings → Email, then email from here.`
      : 'Connect your mailbox in Settings → Email first: the email goes from your own address, so the reply comes back to you.',
    reasons: Object.entries(TEAM_REASONS).map(([key, x]) => ({ key, label: x.label, to: x.to })),
    addresses: [
      ...SHARED.map((a) => ({ value: a, label: a, group: 'Departments' })),
      ...PEOPLE.map((a) => ({ value: a, label: a, group: 'People' })),
      ...added.map((a) => ({ value: a.email, label: a.email, group: 'Added' })),
    ],
  };
}

/** Reem's draft of the email, for the person to read and change. Nothing is sent. */
export async function teamMailDraft(user, id, { reason, note, to } = {}) {
  const r = await getRenewal(id);
  if (!r) throw bad('Not found', 404);
  const why = TEAM_REASONS[reason] || TEAM_REASONS.other;
  const list = Array.isArray(to) ? to.map(String) : [];
  if (reason === 'other' && !String(note || '').trim()) throw bad('Say in a few words what the email is about, then Reem writes it.');
  return D.teamEmail({
    facts: await teamFacts(r), thread: await thread(r.id), reason: `${why.label}. ${why.ask}`,
    note, to: list, sender: user.name || 'The leasing team',
  });
}

/** The person's email, sent from their own mailbox through the outbox, and kept on the timeline. */
export async function teamMailSend(user, id, body = {}) {
  const r = await getRenewal(id);
  if (!r) throw bad('Not found', 404);
  const to = cleanAddresses(body.to, 'To');
  const cc = cleanAddresses(body.cc, 'Cc');
  if (!to.length) throw bad('Who should it go to?');
  if (to.length + cc.length > MAX_RECIPIENTS) throw bad(`Too many recipients (at most ${MAX_RECIPIENTS})`);
  await loadAddresses();
  const unknown = [...to, ...cc].filter((a) => !isKnown(a));
  if (unknown.length) throw bad(`${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not in the company address book. Only the master can add an address (Settings → Address book).`);
  const subject = String(body.subject || '').trim();
  const text = String(body.text || '').trim();
  if (!subject || !text) throw bad('Write the subject and the email first.');
  const box = await D.mailbox(user.id);
  if (!box?.canSend) throw bad('Your mailbox cannot send yet: connect it with sending on in Settings → Email.', 409);

  const d = await createDraft(user.id, { to, cc, from: box.address, subject, body: text });
  await logAction(user.id, { action: 'draft', draftId: d.id, recipients: d.to_addrs });
  await decideDraft(user.id, d.id, true);
  await logAction(user.id, { action: 'approve', draftId: d.id, recipients: d.to_addrs });
  D.kick();

  const label = (TEAM_REASONS[body.reason] || TEAM_REASONS.other).label;
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, subject, data, user_id, at) VALUES (?, 'team', ?, ?, ?, ?, ?, ?)`)
    .run(r.id, `Emailed ${to.join(', ')} · ${label}`, text, subject, JSON.stringify({ to, cc, from: box.address, reason: body.reason || 'other', draftId: d.id }), user.id, secs());
  return { ok: true };
}

// ---------- the chat beside a renewal ----------

/** This person's chat about this renewal, made the first time they open it. */
export async function renewalChat(user, id) {
  const r = await getRenewal(id);
  if (!r) throw bad('Not found', 404);
  const had = await db.prepare(`SELECT c.conversation_id FROM lease_renewal_chats c JOIN conversations v ON v.id = c.conversation_id
    WHERE c.user_id = ? AND c.renewal_id = ? AND v.user_id = ?`).get(user.id, r.id, user.id);
  if (had) return { conversationId: had.conversation_id };
  const { id: conversationId } = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id')
    .run(user.id, `${r.lease.building} ${r.lease.unit} · lease renewal`.slice(0, 60));
  await db.prepare(`INSERT INTO lease_renewal_chats (user_id, renewal_id, conversation_id) VALUES (?, ?, ?)
    ON CONFLICT (user_id, renewal_id) DO UPDATE SET conversation_id = EXCLUDED.conversation_id`).run(user.id, r.id, conversationId);
  return { conversationId };
}

const STORY_MAX = 120_000; // characters of history a renewal chat is given: a very long one keeps its newest part

/**
 * The renewal's whole story for its chat, oldest first: every email both ways with its
 * attachments, each step, the papers checks, emails to the team and the advisors' views.
 * The person asks "what did he say about the chiller fee in August?", so nothing is cut but
 * the oldest part of a very long story.
 */
async function story(renewalId) {
  const rows = await db.prepare(`SELECT e.id, e.kind, e.title, e.body, e.subject, e.status, e.data, e.at, u.name AS by
    FROM lease_renewal_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.renewal_id = ? ORDER BY e.at, e.id`).all(renewalId);
  const files = await db.prepare('SELECT event_id, name FROM lease_renewal_files WHERE renewal_id = ? ORDER BY id').all(renewalId);
  const on = (x) => dubaiDate(Number(x.at) * 1000);
  const att = (x) => { const f = files.filter((y) => y.event_id === x.id).map((y) => y.name); return f.length ? `\nAttached: ${f.join(', ')}` : ''; };
  const parts = rows.map((x) => {
    if (x.kind === 'out') return `${on(x)} · We wrote to the tenant${x.by ? ` (${x.by})` : ''}: ${x.title}${x.status === 'failed' ? ' (NOT SENT yet)' : ''}\n${String(x.body || '').slice(0, 6000)}${att(x)}`;
    if (x.kind === 'in') return `${on(x)} · The tenant wrote${x.subject ? `, "${x.subject}"` : ''}:\n${String(x.body || '').slice(0, 6000)}${att(x)}`;
    if (x.kind === 'team') return `${on(x)} · ${x.by || 'Someone'} emailed ${(x.data?.to || []).join(', ')} (our team, not the tenant), "${x.subject}":\n${String(x.body || '').slice(0, 3000)}`;
    if (x.kind === 'papers') {
      const c = x.data?.check || {};
      return `${on(x)} · Papers checked: ${c.complete ? 'the signed agreement and every cheque match' : [...(c.wrong || []), ...(c.missing || []).map((m) => `missing ${m}`)].join('; ') || x.title}`;
    }
    if (x.kind === 'note') return `${on(x)} · Note by ${x.by || 'the team'} (private, the tenant has not seen it): ${String(x.body || '').slice(0, 3000)}`;
    if (x.kind === 'advice') return `${on(x)} · ${x.data?.agent?.name || 'An advisor'} advised: ${String(x.body || '').slice(0, 1500)}${x.data?.reply ? `\n(Suggested reply, a draft only, NOT sent: ${String(x.data.reply).slice(0, 1000)})` : ''}`;
    return `${on(x)} · ${x.title}${x.by ? ` (${x.by})` : ''}`;
  });
  let out = parts.join('\n\n');
  if (out.length > STORY_MAX) out = `(the oldest part of the story is left out)\n…${out.slice(-STORY_MAX)}`;
  return out;
}

/** The renewal a chat was opened beside, for someone who still has Lease renewals; null otherwise. */
async function chatRenewal(user, conversationId) {
  const row = await db.prepare(`SELECT c.renewal_id FROM lease_renewal_chats c JOIN conversations v ON v.id = c.conversation_id
    WHERE c.conversation_id = ? AND c.user_id = ? AND v.user_id = ?`).get(Number(conversationId) || 0, user.id, user.id);
  if (!row) return null;
  if (!isMaster(user) && !(await userModules(user)).includes('renewals')) return null;
  return getRenewal(row.renewal_id);
}

const THREAD_MAX = 150_000; // characters of emails handed to the chat at once: a very long history keeps its newest part

/**
 * The renewal chat's tool: every email with the tenant, read live from Tenant care and legal@,
 * so "show me the full email exchange" or "the emails about the maintenance" is answered with
 * the emails themselves, not a summary of the renewal's timeline (the user, 2026-12-23).
 * Null for any other chat.
 */
export async function renewalKit(user, conversationId) {
  const r = await chatRenewal(user, conversationId).catch(() => null);
  if (!r) return null;
  const definitions = [{
    name: 'tenant_emails',
    description: 'Every email between this renewal\'s tenant and us, read now from the Tenant care inbox and legal@, oldest first, with each ' +
      'email\'s full words, who sent it, to whom, the date and attached file names. Not only the renewal: maintenance, leaks, AC, parking, ' +
      'NOCs, payments, notices, complaints, anything. Use it when the person asks for the full or entire email exchange, everything the ' +
      'tenant wrote, or the emails about one matter. Then show the emails themselves, one by one in date order (date, who wrote, subject, ' +
      'what was said, quoting the important lines word for word), not a short summary; for one matter, show only the emails about it ' +
      '(including the replies on the same thread) and say how many there were.',
    input_schema: { type: 'object', properties: {
      since: { type: 'string', description: 'YYYY-MM-DD to look back to. Leave it out for the whole current lease; give an earlier date for older emails.' },
    } },
  }];
  const run = async (block) => {
    const done = (content, is_error) => ({ type: 'tool_result', tool_use_id: block.id, content, ...(is_error ? { is_error } : {}) });
    try {
      const tenant = String(r.lease.email || '').trim().toLowerCase();
      if (!tenant) return done('saifsys has no email address for this tenant, so there are no emails to read.');
      if (!(await inbox())) return done('The Tenant care inbox is not connected in Reem.', true);
      const asked = /^\d{4}-\d{2}-\d{2}$/.test(block.input?.since || '') ? block.input.since : null;
      const from = asked || (r.lease.start_date && r.lease.start_date < r.lease.end_date ? r.lease.start_date : addDays(r.lease.end_date, -400));
      const mails = await tenantMail(tenant, Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000));
      const parts = mails.map((m) => [
        `${m.at ? dubaiDate(m.at * 1000) : '?'} · ${m.fromTenant ? 'The tenant' : (m.name || m.from)} <${m.from}> wrote${m.subject ? `, "${m.subject}"` : ''}`,
        `To: ${m.to.join(', ') || '-'}${m.cc.length ? ` · Cc: ${m.cc.join(', ')}` : ''}`,
        m.text.slice(0, 8000),
        m.files.length ? `Attached: ${m.files.join(', ')}` : '',
      ].filter(Boolean).join('\n'));
      let out = parts.join('\n\n---\n\n');
      if (out.length > THREAD_MAX) out = `(the oldest emails are left out; ask with a later since date to read them)\n…${out.slice(-THREAD_MAX)}`;
      return done(`${mails.length} email(s) with ${tenant} since ${from}, oldest first (at most the newest 100 per inbox).\n\n${out || '(none)'}`);
    } catch (e) {
      return done(`The emails could not be read: ${e.message}`, true);
    }
  };
  return { definitions, status: () => 'Reading every email with the tenant…', run };
}

/**
 * What a renewal chat knows before anything is asked: the renewal, the lease file from
 * saifsys, the emails with the tenant and the advisors' views. Null for any other chat, or
 * for someone who no longer has Lease renewals.
 */
export async function renewalChatBrief(user, conversationId) {
  const r = await chatRenewal(user, conversationId);
  if (!r) return null;
  const all = await story(r.id);
  return [
    `<lease_renewal>\nThis chat is about the renewal of one lease, opened from its page in Lease renewals. ${user.name} may ask anything about it: ` +
      'the tenant, the old lease and its charges, what was offered and said, what to reply. Answer from these facts; for another lease, or an earlier one ' +
      'on this unit, use lease_search and lease_file. When they want a reply to the tenant, write it in full so they can copy it into Reply on ' +
      'the renewal page: the tenant is only emailed from there (from the Tenant care inbox), never from this chat. ' +
      'The story below holds only the emails put on this renewal. When they ask for the full or entire email exchange or conversation, ' +
      'or for the emails about one matter (maintenance, a leak, the AC, parking, a NOC, a payment, anything), call tenant_emails: it reads ' +
      'every email with this tenant live from the Tenant care inbox and legal@. Never say his emails cannot be seen because they are in ' +
      'Tenant care, and never look for them in the person\'s own mailbox.',
    `# The renewal\n${await teamFacts(r)}`,
    `# The lease that is ending, from saifsys\n${await contractOf(r)}`,
    `# Everything that happened on this renewal, oldest first: every email with the tenant, each step, the papers, emails to our team\n${all || '(nothing yet)'}`,
    '</lease_renewal>',
  ].filter(Boolean).join('\n\n');
}

export const leaseRenewalRoutes = Router();
leaseRenewalRoutes.use(needsModule('renewals'));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// Files the person attaches to a renewal email (Attach on the email window). Sent as form data:
// the email's fields in "data", the files in "files". Kept in memory, then on the timeline with
// the email. 20 MB in all, so the email still gets through the mail server once encoded.
const ATTACH_MB = 20;
const attachUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: ATTACH_MB * 1024 * 1024, files: 10 } }).array('files', 10);
const attach = (req, res, next) => {
  req.attached = [];
  if (!req.is('multipart/form-data')) return next();
  attachUpload(req, res, (e) => {
    if (e) {
      const why = e.code === 'LIMIT_FILE_SIZE' ? `Each file can be up to ${ATTACH_MB} MB.` : e.code === 'LIMIT_FILE_COUNT' || e.code === 'LIMIT_UNEXPECTED_FILE' ? 'Up to 10 files can go on one email.' : e.message;
      return res.status(400).json({ error: why });
    }
    try { req.body = JSON.parse(req.body?.data || '{}'); } catch { return res.status(400).json({ error: 'The email could not be read. Try again.' }); }
    const files = req.files || [];
    if (files.reduce((t, f) => t + f.size, 0) > ATTACH_MB * 1024 * 1024) return res.status(400).json({ error: `The attached files come to more than ${ATTACH_MB} MB together. Remove some, or send them in a second email.` });
    req.attached = files.map((f) => ({ filename: fileName(f), contentType: f.mimetype || 'application/octet-stream', content: f.buffer.toString('base64') }));
    next();
  });
};
const masterOnly = (req, res, next) => (isMaster(req.user) ? next() : res.status(403).json({ error: 'Only the master can change this' }));

// The Expired tab: leases whose end passed with no renewal, newest first. View only.
leaseRenewalRoutes.get('/expired', wrap(async (req, res) => {
  if (!saifsysConfigured()) return res.json({ leases: [] });
  const all = await expiredLeases(req.query.from, req.query.to);
  // Leave out the ones whose tenant has gone: a move-out date, an empty unit or a new tenant.
  // Not saifsys's 'expired' status: saifsys sets it by itself on every lease once its end passes.
  const done = await dealtWith(all).catch(() => new Set());
  const leases = all.filter((l) => !l.move_out_date && !done.has(l.lease_id));
  res.json({ leases: leases.map((l) => ({ ...card(l, null), move_out_date: l.move_out_date || null, saifsys_last: l.saifsys_last || null })) });
}));

/**
 * Every email between a tenant and us since `since` (seconds), read live from the Tenant care
 * inbox and legal@, oldest first: the tenant's own and ours (the inbox, or a colleague who
 * copied it in); anyone else on the thread is left out. One email in both boxes shows once.
 * Kept nowhere. The Expired tab and the renewal chat's tenant_emails both read it.
 */
async function tenantMail(tenant, since) {
  const boxes = [await inbox(), await legalBox().catch(() => null)].filter(Boolean);
  const ours = boxes.map((b) => String(b.email).toLowerCase());
  const domain = ours[0]?.split('@')[1];
  const twice = new Set();
  const emails = [];
  for (const acc of boxes) {
    for (const m of await D.past(acc, tenant, since).catch(() => [])) {
      const from = String(m.from || '').toLowerCase();
      const fromTenant = from === tenant;
      if (!onMail(m, tenant) || (!fromTenant && !(ours.includes(from) || (domain && from.endsWith(`@${domain}`))))) continue;
      const key = m.messageId || `${from}|${m.subject || ''}|${Math.floor((m.at || 0) / 60)}`;
      if (twice.has(key)) continue;
      twice.add(key);
      emails.push({
        from, name: m.name || null, fromTenant, to: m.to || [], cc: m.cc || [], subject: String(m.subject || ''), at: m.at || null,
        text: (tenantWords(m.text) || String(m.text || '')).slice(0, 20000),
        files: (m.attachments || []).map((a) => a.filename).filter(Boolean),
      });
    }
  }
  return emails.sort((a, b) => (a.at || 0) - (b.at || 0));
}

// An expired lease's emails with the tenant, from the Tenant care inbox and legal@, newest first,
// so staff can read what was said and decide (the user, 2026-12-08). Read live, kept nowhere, no AI.
leaseRenewalRoutes.get('/expired/:leaseId/emails', wrap(async (req, res) => {
  const leaseId = Number(req.params.leaseId);
  const lease = saifsysConfigured() ? (await expiredLeases()).find((l) => l.lease_id === leaseId) : null;
  if (!lease) return res.status(404).json({ error: 'Not found' });
  const tenant = String(lease.email || '').trim().toLowerCase();
  if (!tenant) return res.json({ email: null, emails: [] });
  const emails = await tenantMail(tenant, legalSince(lease));
  res.json({ email: tenant, emails: emails.reverse() }); // newest first on screen
}));

leaseRenewalRoutes.get('/', wrap(async (req, res) => {
  const leases = saifsysConfigured() ? await dueLeases() : [];
  // Not renewing stays for good: after the end date it shows as Closed (the tenant left as
  // agreed), never under Expired with the leases that ran out with nothing done.
  const rows = (await db.prepare(`SELECT * FROM lease_renewals WHERE status IN ('draft', 'scheduled', 'offer_sent', 'negotiating', 'agreed', 'papers_ok', 'not_renewing', 'notice')
    OR updated_at > ${NOW} - 30 * 86400`).all()).map(ROW);
  const byLease = new Map(rows.map((r) => [`${r.lease_id}:${r.end_date}`, r]));
  const holds = new Map((await db.prepare(`SELECT h.lease_id, h.end_date, h.reason, h.created_at AS at, u.name AS by
    FROM lease_renewal_holds h LEFT JOIN users u ON u.id = h.user_id WHERE h.released_at IS NULL`).all()).map((h) => [`${h.lease_id}:${h.end_date}`, h]));
  const checks = new Map((await db.prepare(`SELECT c.lease_id, c.end_date, c.pct, c.checked_at AS at, u.name AS by
    FROM lease_renewal_rera_checks c LEFT JOIN users u ON u.id = c.user_id`).all()).map((c) => [`${c.lease_id}:${c.end_date}`, c]));
  const ready = await readyReplies(rows);
  const list = leases.map((l) => { const k = `${l.lease_id}:${l.end_date}`; const r = byLease.get(k); byLease.delete(k); return card(l, r, holds.get(k), checks.get(k), r && ready.get(r.id)); });
  for (const r of byLease.values()) { const k = `${r.lease_id}:${r.end_date}`; list.push(card(r.lease, r, holds.get(k), checks.get(k), ready.get(r.id))); } // renewed or ended since: still shown a while
  const urgent = new Map((await db.prepare(`SELECT x.lease_id, x.end_date, x.marked_at AS at, u.name AS by
    FROM lease_renewal_urgent x LEFT JOIN users u ON u.id = x.user_id`).all()).map((x) => [`${x.lease_id}:${x.end_date}`, { by: x.by || null, at: Number(x.at) }]));
  for (const l of list) l.urgent = urgent.get(`${l.lease_id}:${l.end_date}`) || null;
  // A person's Renewal Officer's summary on the card, and whether it changed since this person last opened it.
  const extras = await cardExtras(req.user.id, list.filter((l) => l.renewal).map((l) => l.renewal.id));
  for (const l of list) if (l.renewal) Object.assign(l, extras.get(l.renewal.id) || {});
  const s = await settings();
  const acc = await inbox();
  res.json({
    days: DAYS_AHEAD, sendAt: SEND_AT, leases: list.sort((a, b) => a.end_date.localeCompare(b.end_date) || String(a.building).localeCompare(String(b.building))),
    settings: {
      payee: s.payee || '', reminders: !!s.reminders, paused: !!s.paused, bcc: s.bcc || [],
      advisors: (await advisors(s)).map((a) => a.id),
    },
    ruleBook: s.rule_book,
    // The team the master picks advisors from: their own agents.
    agents: isMaster(req.user) ? (await db.prepare('SELECT id, name, icon, color FROM agents WHERE user_id = ? ORDER BY id').all(req.user.id)) : [],
    hasAdvisors: !!(s.advisors || []).length,
    inbox: acc ? acc.email : null, saifsys: saifsysConfigured() && saifsysActionsConfigured(), master: isMaster(req.user),
  });
}));

// A renewal the staff ran in saifsys themselves: who started it, who rejected it, what the
// tenant answered and every step, so nobody has to open saifsys to learn why it stopped. View only.
leaseRenewalRoutes.get('/saifsys/:leaseId', wrap(async (req, res) => {
  const leaseId = Number(req.params.leaseId);
  if (!Number.isInteger(leaseId) || leaseId <= 0) return res.status(404).json({ error: 'Not found' });
  try {
    const { renewals = [] } = await D.ask('realestate', 'renewal_history', { lease_id: leaseId });
    res.json({ renewals });
  } catch (e) {
    // A saifsys without the renewal_history action yet says "Unknown": say what is missing, not that.
    if (/unknown/i.test(e.message)) throw bad('saifsys cannot show a renewal\'s history yet: its update has not been uploaded.', 502);
    throw e;
  }
}));
// Take over: that renewal is Reem's from here. Anyone with Lease renewals may (the user, 2026-11-17).
leaseRenewalRoutes.post('/saifsys/:leaseId/takeover', wrap(async (req, res) => { res.json(out(await takeover(req.user, req.params.leaseId))); }));
// The emails written before the takeover, brought in again (a renewal taken over before Reem did it by itself).
leaseRenewalRoutes.post('/:id/past-emails', wrap(async (req, res) => { const { n, removed, renewal } = await bringInPast(req.user, req.params.id); res.json({ n, removed, renewal: out(renewal) }); }));

leaseRenewalRoutes.get('/:id', wrap(async (req, res) => {
  const r = await getRenewal(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  // Opened: what happened on it so far is no longer "changed" for this person. The summary is read first.
  const extra = (await cardExtras(req.user.id, [r.id])).get(r.id);
  await markSeen(req.user.id, r.id);
  const events = await db.prepare(`SELECT e.id, e.kind, e.title, e.body, e.subject, e.status, e.error, e.reading, e.data, e.at, e.user_id, u.name AS by
    FROM lease_renewal_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.renewal_id = ? ORDER BY e.at DESC, e.id DESC`).all(r.id);
  const files = await db.prepare('SELECT id, event_id, name, mime FROM lease_renewal_files WHERE renewal_id = ? ORDER BY id').all(r.id);
  // An email to the team goes through the outbox, so whether it went is on its draft.
  const draftIds = events.filter((e) => e.kind === 'team' && e.data?.draftId).map((e) => Number(e.data.draftId));
  const drafts = draftIds.length ? await db.prepare('SELECT id, status, error FROM email_drafts WHERE id = ANY(?::int[])').all(draftIds) : [];
  for (const e of events) {
    if (e.kind !== 'team') continue;
    const d = drafts.find((x) => x.id === Number(e.data?.draftId));
    e.status = d?.status || 'sent';
    e.error = d?.status === 'failed' ? d.error || 'It could not be sent.' : null;
  }
  res.json({
    ...card(r.lease, r, await holdOf(r.lease_id, r.end_date)), agent_note: extra?.agent_note || null, legal: await isNotice(r), legalFrom: LEGAL_ADDRESS, ruleBook: (await settings()).rule_book, advisors: (await advisors(await settings())).length, paused: !!(await settings()).paused,
    // Who "Ask advisors" offers: the picked advisors (ticked), then the person's own agents.
    askable: (await askable(req.user, await settings())).map(({ id, name, icon, color, picked }) => ({ id, name, icon, color, picked })),
    events: events.map(({ user_id: by, ...e }) => ({
      ...e, at: Number(e.at), files: files.filter((f) => f.event_id === e.id),
      ...(e.kind === 'note' ? { mine: by === req.user.id || isMaster(req.user) } : {}),
    })),
  });
}));

// A saifsys line on the timeline, opened; and the renewal notice PDF it sent.
leaseRenewalRoutes.get('/:id/saifsys-step/:event', wrap(async (req, res) => { res.json(await saifsysStep(req.params.id, req.params.event)); }));
leaseRenewalRoutes.get('/:id/saifsys-notice', wrap(async (req, res) => {
  const f = await saifsysNoticeFile(req.params.id);
  res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`).type('application/pdf').send(f.buffer);
}));

leaseRenewalRoutes.get('/:id/files/:file', wrap(async (req, res) => {
  const f = await db.prepare('SELECT mime, path, name FROM lease_renewal_files WHERE id = ? AND renewal_id = ?').get(Number(req.params.file) || 0, Number(req.params.id) || 0);
  if (!f) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'private, max-age=3600').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`).type(f.mime).send(await readFile(f.path));
}));

// On hold: staff stop a lease's renewal from starting, with the reason; Release takes it off.
leaseRenewalRoutes.post('/hold', wrap(async (req, res) => { res.json(await hold(req.user, req.body || {})); }));
// Legal's notice of non-renewal: drafted by AI, sent from legal@, or one Legal already sent recorded.
leaseRenewalRoutes.post('/notice/draft', wrap(async (req, res) => { res.json(await noticeDraft(req.user, req.body || {})); }));
leaseRenewalRoutes.get('/notice/sent', wrap(async (req, res) => { res.json(await legalSent(req.user, { lease_id: req.query.lease_id, end_date: req.query.end_date })); }));
leaseRenewalRoutes.post('/notice/record', wrap(async (req, res) => { res.json(out(await recordNotice(req.user, req.body || {}))); }));
leaseRenewalRoutes.post('/notice', wrap(async (req, res) => { res.json(out(await sendNotice(req.user, req.body || {}))); }));
leaseRenewalRoutes.post('/:id/notice/reply', wrap(async (req, res) => { res.json(out(await noticeReply(req.user, req.params.id, req.body || {}))); }));
leaseRenewalRoutes.post('/:id/notice/bring-in', wrap(async (req, res) => { const { n, renewal } = await bringInNotice(req.user, req.params.id); res.json({ n, renewal: out(renewal) }); }));
leaseRenewalRoutes.put('/hold', wrap(async (req, res) => { res.json(await editHold(req.user, req.body || {})); }));
leaseRenewalRoutes.post('/urgent', wrap(async (req, res) => { res.json(await markUrgent(req.user, req.body || {})); }));
leaseRenewalRoutes.post('/rera-check', wrap(async (req, res) => { res.json(await reraChecked(req.user, req.body || {})); }));
leaseRenewalRoutes.post('/hold/release', wrap(async (req, res) => { res.json(await release(req.user, req.body || {})); }));
leaseRenewalRoutes.get('/fees/:leaseId', wrap(async (req, res) => { res.json(await startFees(req.params.leaseId)); }));
leaseRenewalRoutes.post('/draft', wrap(async (req, res) => { res.json(await draft(req.user, req.body || {})); }));
leaseRenewalRoutes.post('/send', attach, wrap(async (req, res) => { res.json(out(await send(req.user, req.body || {}, req.attached))); }));
leaseRenewalRoutes.post('/offer-draft', wrap(async (req, res) => { res.json(out(await saveOfferDraft(req.user, req.body || {}))); }));
leaseRenewalRoutes.post('/send-test', attach, wrap(async (req, res) => { res.json(await sendTest(req.user, req.body || {}, req.attached)); }));
// "Check for replies": the Tenant care inbox now, then any new email read, instead of waiting for the clock.
leaseRenewalRoutes.post('/check', wrap(async (req, res) => {
  await D.checkMail();
  if (saifsysConfigured()) await checkPortal();
  res.json({ read: await readInbound() });
}));

// "Ask advisors" opened: the question filled in from the latest email and what was asked before,
// so the person only checks it and taps Ask (the user, 2026-11-03). Nothing is asked yet.
leaseRenewalRoutes.post('/:id/advise/suggest', wrap(async (req, res) => {
  const r = await getRenewal(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const ask = await D.nextAsk({ facts: factsOf(r, await settings()), thread: await thread(r.id), earlier: await earlierAdvice(r.id) });
  res.json({ ask });
}));

// An advisor's box taken off the timeline. Only advice: emails and steps stay, as they are the record.
leaseRenewalRoutes.delete('/:id/advice/:event', wrap(async (req, res) => {
  const { changes } = await db.prepare(`DELETE FROM lease_renewal_events WHERE id = ? AND renewal_id = ? AND kind = 'advice'`)
    .run(Number(req.params.event) || 0, Number(req.params.id) || 0);
  if (!changes) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
}));

// The team's own notes on the timeline: never sent to the tenant, read by Reem's drafts.
leaseRenewalRoutes.post('/:id/notes', wrap(async (req, res) => { res.json(await addNote(req.user, req.params.id, req.body?.text)); }));
leaseRenewalRoutes.put('/:id/notes/:event', wrap(async (req, res) => { res.json(await editNote(req.user, req.params.id, req.params.event, req.body?.text)); }));
leaseRenewalRoutes.delete('/:id/notes/:event', wrap(async (req, res) => { res.json(await deleteNote(req.user, req.params.id, req.params.event)); }));

leaseRenewalRoutes.post('/:id/events/:event/read', wrap(async (req, res) => { res.json(out(await reread(req.params.id, req.params.event))); }));

leaseRenewalRoutes.post('/:id/advise', wrap(async (req, res) => {
  const r = await getRenewal(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  const ids = Array.isArray(b.agents) ? b.agents : null;
  if (ids && !ids.length) throw bad('Pick at least one agent to ask.');
  if (!ids && !(await advisors(await settings())).length) throw bad('No advisors are picked yet: pick an agent to ask.', 409);
  const added = await askAdvisors(r, { user: req.user, ask: b.ask, agentIds: ids });
  if (!added) throw bad('None of those agents can be asked here.');
  res.json({ added });
}));

// The chat beside the renewal: its conversation, made the first time.
leaseRenewalRoutes.post('/:id/chat', wrap(async (req, res) => { res.json(await renewalChat(req.user, req.params.id)); }));

// "Email someone": accounts, legal or a colleague, from the person's own mailbox.
leaseRenewalRoutes.get('/:id/team-mail', wrap(async (req, res) => { res.json(await teamMailSetup(req.user)); }));
leaseRenewalRoutes.post('/:id/team-mail/draft', wrap(async (req, res) => { res.json(await teamMailDraft(req.user, req.params.id, req.body || {})); }));
leaseRenewalRoutes.post('/:id/team-mail', wrap(async (req, res) => { res.json(await teamMailSend(req.user, req.params.id, req.body || {})); }));

// "Rewrite with Reem": the reply in the box, written again as the building management team. Nothing is sent.
leaseRenewalRoutes.put('/:id/reply-draft', wrap(async (req, res) => { res.json(await keepDraft(req.user, req.params.id, req.body?.text)); }));
leaseRenewalRoutes.get('/:id/reply-ideas', wrap(async (req, res) => { res.json(await ideas(req.params.id)); }));
leaseRenewalRoutes.post('/:id/rewrite', wrap(async (req, res) => { res.json(await rewrite(req.params.id, req.body?.text, req.body?.ask)); }));

leaseRenewalRoutes.get('/:id/case-pack', wrap(async (req, res) => {
  const r = await getRenewal(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const name = `RDC case pack - ${r.lease.building} ${r.lease.unit}.pdf`.replace(/[\\/:*?"<>|]+/g, '-');
  res.set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
    .type('application/pdf').send(Buffer.from(await casePack(r)));
}));

leaseRenewalRoutes.post('/:id/figures', wrap(async (req, res) => { res.json(out(await changeFigures(req.user, req.params.id, req.body || {}))); }));
leaseRenewalRoutes.post('/:id/mark', wrap(async (req, res) => { res.json(out(await mark(req.user, req.params.id, req.body?.what))); }));

// The rule book box on the Lease renewals page: everyone with the page reads it, the master changes it.
// Saved empty stays empty; only a rule book never saved shows the starting rules.
leaseRenewalRoutes.put('/rule-book', masterOnly, wrap(async (req, res) => {
  const text = String(req.body?.text ?? '').slice(0, 10000);
  await db.prepare(`INSERT INTO lease_renewal_settings (id, rule_book, updated_at) VALUES (1, ?, ${NOW})
    ON CONFLICT (id) DO UPDATE SET rule_book = EXCLUDED.rule_book, updated_at = EXCLUDED.updated_at`).run(text.trim());
  res.json({ ok: true, text: text.trim() });
}));

leaseRenewalRoutes.put('/settings', masterOnly, wrap(async (req, res) => {
  const b = req.body || {};
  // Advisors are the master's own agents: an id that is not one of theirs is dropped.
  const wanted = (Array.isArray(b.advisors) ? b.advisors : []).map(Number).filter(Boolean);
  const own = wanted.length ? (await db.prepare('SELECT id FROM agents WHERE user_id = ? AND id = ANY(?::int[]) ORDER BY id').all(req.user.id, wanted)).map((a) => a.id) : [];
  const bcc = [...new Set((Array.isArray(b.bcc) ? b.bcc : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  const wrong = bcc.find((x) => !EMAIL.test(x));
  if (wrong) throw bad(`"${wrong}" is not an email address.`);
  if (bcc.length > 10) throw bad('Up to 10 addresses can be copied.');
  await db.prepare(`INSERT INTO lease_renewal_settings (id, payee, actor_id, reminders, advisors, paused, bcc, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ${NOW})
    ON CONFLICT (id) DO UPDATE SET payee = EXCLUDED.payee, actor_id = EXCLUDED.actor_id, reminders = EXCLUDED.reminders, advisors = EXCLUDED.advisors,
      paused = EXCLUDED.paused, bcc = EXCLUDED.bcc, updated_at = EXCLUDED.updated_at`)
    .run(String(b.payee || '').trim().slice(0, 200) || null, req.user.id, b.reminders !== false, JSON.stringify(own), b.paused === true, JSON.stringify(bcc));
  res.json({ ok: true });
}));
