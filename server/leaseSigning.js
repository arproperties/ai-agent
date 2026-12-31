import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { db } from './db.js';
import { DATA_DIR } from './config.js';
import { saveFile } from './properties.js';
import { bad, bookingRef, getBooking, logEvent } from './leasing.js';
import { contractRow, keepPaperTerms, renderContract } from './leaseContract.js';
import { FORM, stampForm } from './leaseForm.js';
import { region, todayHere } from './leasingRegion.js';
import { usDate } from './usFormat.js';

// Signing a lease online (staff, 2026-12-15: "they have to read the 21 pages, sign off and put their
// initials; for the owner, Riley can sign on our behalf").
//
//   1. Staff press Send for signing on a lease. The contract is made as it stands and kept exactly as
//      it is (with its SHA-256), and a private link comes back. Nobody is written to: staff send the
//      link themselves, by WhatsApp or text (no silent email).
//   2. The tenant opens the link, reads every page, types their initials and their full name, ticks
//      that they agree to sign electronically, and signs. Everyone else who signs the lease (its people
//      with "Signs the lease too") has a private link of their own to the same pages, and signs the same
//      way; the lease is signed when the last of them has (Par. 32(a) and (c) of the lease form).
//   3. Then their initials go at the foot of every page that has a line for them and their signature and the date on every
//      signature line; the owner's signature goes on the owner's lines at the same moment, as staff
//      asked. It is the name set on the building ("Name that signs its leases"), or the owner's legal
//      name from the lease defaults when the building has none. The paper's own certificate, at the end
//      (on the package before it, a last page), records who signed, when, from where, and the
//      fingerprint of what they read. The signed copy joins the lease's
//      documents as "Signed Lease Contract", and the lease's sign date is set if it had none.
//
// On the package before the lease form the Inventory and Condition Form's own signatures are left for the move-in
// walk-through. The form's certificate counts it among those signed, so there it is signed with the rest.

const DIR = `${DATA_DIR}/leasing/signing`;
const DOC_DIR = `${DATA_DIR}/leasing`;
const DAYS_OPEN = 14;
const FONT = new URL('./templates/signature-font.ttf', import.meta.url);
const now = () => Math.floor(Date.now() / 1000);
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// A name as it is compared: letters and digits only, any case, so "Jane  Example." is Jane Example.
const nameKey = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const plain = (v) => String(v ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
// The small words of a name are left out: The Gates at Sour Lake is GSL.
const SMALL = /^(the|a|an|at|of|on|in|and|for|by)$/i;
export const initialsOf = (name) => String(name ?? '').split(/\s+/).filter((w) => /^[A-Za-z]/.test(w) && !SMALL.test(w)).slice(0, 3).map((w) => w[0].toUpperCase()).join('');

// ---------- where each signature goes ----------

// On the staff's package, by its own page numbers (0-based, as in server/leaseContract.js), the
// bottom of each signature line counted from the top: [page, x, line, end of the line, x of its date, x of the printed name].
const TENANT_LINES = [
  [0, 43, 556, 353, 498], // Floodplain and Flood Notice: tenant 1 (their name is already printed beside it)
  [8, 46, 120, 304, 489], // the lease: Resident 1
  [16, 43, 692, 228, 236], // Rules and Regulations: Resident 1
  [17, 43, 673, 228, 236], // Pest, Bed Bug and Mold Addendum
  [18, 43, 698, 228, 236], // Animal Addendum
  [19, 43, 665, 303, 488], // Resident Information and Vehicles
];
const OWNER_LINES = [
  [0, 43, 490, 353, 498, 373],
  [8, 46, 231, 304, 489, 319],
  [16, 311, 726, 496, 503],
  [17, 311, 707, 496, 503],
  [18, 311, 732, 496, 503],
  [19, 43, 701, 303, 488], // Received by (owner's representative)
];
// The foot of every page: "Your Initials: ____" and "Initials of Our Representative: ____".
const FOOT = 765;
const TENANT_INITIALS_X = 95;
const OWNER_INITIALS_X = 338;

// What they tick on the signing page (client/src/components/SignPage.jsx), as the record says it.
const AGREED = 'I have read every page of this lease and its addenda. I agree to sign it electronically, and my typed name and initials are my signature and initials, as binding as signing on paper.';

/** The signed copy: `unsigned` with the signatures, initials and dates on it, and the record at the end. */
export async function stampContract(unsigned, s) {
  if (s.form) return stampForm(unsigned, { ...s, agreed: AGREED }, { signatureFont: readFileSync(FONT), initialsOf });
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const { default: fontkit } = await import('@pdf-lib/fontkit');
  const doc = await PDFDocument.load(unsigned);
  doc.registerFontkit(fontkit);
  const script = await doc.embedFont(readFileSync(FONT), { subset: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.05, 0.12, 0.45);
  const pages = doc.getPages();
  const at = JSON.parse(s.pages); // the package's page number of each page of this copy
  const pageOf = (k) => pages[at.indexOf(k)];
  const date = usDate(s.signed_day);

  const sign = (page, name, x, line, end) => {
    const text = plain(name);
    let size = 20;
    while (size > 9 && script.widthOfTextAtSize(text, size) > end - x - 4) size -= 0.5;
    page.drawText(text, { x: x + 3, y: 792 - line + 2.5, size, font: script, color: ink });
  };
  const type = (page, text, x, line, size = 8.5) => page.drawText(plain(text), { x, y: 792 - line + 2.2, size, font: bold, color: ink });

  for (const [k, x, line, end, dateX] of TENANT_LINES) {
    const page = pageOf(k);
    if (!page) continue;
    sign(page, s.signed_name, x, line, end);
    type(page, date, dateX + 4, line);
  }
  for (const [k, x, line, end, dateX, nameX] of OWNER_LINES) {
    const page = pageOf(k);
    if (!page) continue;
    sign(page, s.owner_name, x, line, end);
    type(page, date, dateX + 4, line);
    if (nameX) type(page, s.owner_name, nameX, line, 7.5);
  }
  const ownerInitials = initialsOf(s.owner_name);
  for (const page of pages) {
    page.drawText(plain(s.initials), { x: TENANT_INITIALS_X, y: 792 - FOOT + 2, size: 12, font: script, color: ink });
    page.drawText(plain(ownerInitials), { x: OWNER_INITIALS_X, y: 792 - FOOT + 2, size: 12, font: script, color: ink });
  }

  // The record of the signing, as the last page.
  const page = doc.addPage([612, 792]);
  let y = 730;
  const line = (label, value, { size = 9.5 } = {}) => {
    page.drawText(plain(label), { x: 54, y, size, font: bold });
    const words = plain(value).split(' ');
    let row = '';
    for (const w of words) {
      const next = row ? `${row} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) > 360 && row) { page.drawText(row, { x: 200, y, size, font }); y -= 14; row = w; } else row = next;
    }
    page.drawText(row, { x: 200, y, size, font });
    y -= 20;
  };
  page.drawText('Electronic Signature Record', { x: 54, y: 750, size: 16, font: bold });
  y = 715;
  line('Lease', `${s.ref}, Unit ${s.unit_no}, ${s.building}`);
  line('Pages signed', `${pages.length} pages, each initialled at the foot by the resident and the owner's representative`);
  line('Fingerprint (SHA-256)', `${s.fingerprint} - of the lease exactly as the resident was shown it, before signing`);
  y -= 6;
  line('Resident', s.signed_name);
  line('Initials', s.initials);
  line('Link sent', s.sent_when);
  line('First opened', s.viewed_when || '-');
  line('Signed', s.signed_when);
  line('From', `IP address ${s.signed_ip || 'unknown'}`);
  line('Device', s.signed_device || 'unknown');
  line('Agreed to', AGREED);
  y -= 6;
  line('Owner', `${s.owner_name}, signed by the owner's representative through JNRPro on the owner's behalf, at the same time as the resident.`);
  y -= 6;
  line('Law', 'Signed under the Texas Uniform Electronic Transactions Act (Business and Commerce Code ch. 322) and the federal E-SIGN Act.');
  page.drawText(plain(`${s.ref}  ·  Electronic Signature Record`), { x: 54, y: 40, size: 7, font, color: rgb(0.45, 0.45, 0.5) });

  return Buffer.from(await doc.save());
}

// ---------- staff ----------

const when = (secs) => (secs ? new Intl.DateTimeFormat('en-US', { timeZone: region().timezone, dateStyle: 'medium', timeStyle: 'long' }).format(new Date(Number(secs) * 1000)) : null);

const VIEW = 'id, booking_id, token, status, tenant_name, owner_name, expires_at, viewed_at, signed_name, signed_at, signed_ip, signed_doc_id, created_at';
const staffView = (s) => (s ? { ...s, link: s.status === 'sent' ? `/sign/${s.token}` : null, token: undefined, expired: s.status === 'sent' && s.expires_at < now() } : null);

/** Everyone who signs, the tenant first. The tenant is on the signing itself, the others in lease_signers. */
async function signersOf(s) {
  const others = await db.prepare('SELECT * FROM lease_signers WHERE signing_id = ? ORDER BY place').all(s.id);
  const { token, viewed_at, signed_name, initials, signed_at, signed_ip, signed_device } = s;
  return [{ id: null, name: s.tenant_name, token, viewed_at, signed_name, initials, signed_at, signed_ip, signed_device }, ...others];
}

/** The lease's latest signing, for its Documents page: null when it was never sent. `signers`: who signs, and each one's link while it is wanted. */
export async function signingOf(bookingId) {
  const b = await getBooking(bookingId);
  const s = await db.prepare(`SELECT ${VIEW} FROM lease_signings WHERE booking_id = ? ORDER BY id DESC LIMIT 1`).get(b.id);
  if (!s) return null;
  const signers = (await signersOf(s)).map((r) => ({ id: r.id, name: r.name, phone: r.id ? r.phone : undefined, viewed_at: r.viewed_at, signed_at: r.signed_at, link: s.status === 'sent' && !r.signed_at ? `/sign/${r.token}` : null }));
  return { ...staffView(s), signers };
}

/** Make the contract as the lease stands, keep it, and give back the link for the tenant. An open link sent before is cancelled. */
export async function sendForSigning(bookingId, by) {
  const b = await getBooking(bookingId);
  if (b.status === 'cancelled') throw bad('A cancelled lease cannot be signed.', 409);
  if (b.status === 'draft') await keepPaperTerms(b.id);
  const p = await contractRow(b.id);
  const owner = clean(p.signs_as || p.defaults.owner_name || p.company, 200);
  if (!owner) throw bad("Type the owner's legal name first (Applications → Settings), so the owner's signature can be made.");
  const { bytes, pages, form } = await renderContract(p);
  mkdirSync(DIR, { recursive: true });
  const token = randomBytes(24).toString('base64url');
  const file = `${DIR}/${Date.now()}-${randomBytes(6).toString('hex')}.pdf`;
  writeFileSync(file, bytes);
  await db.prepare("UPDATE lease_signings SET status = 'cancelled' WHERE booking_id = ? AND status = 'sent'").run(b.id);
  const { id } = await db.prepare(`INSERT INTO lease_signings (booking_id, token, tenant_name, owner_name, pages, file_path, fingerprint, expires_at, created_by, form)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).run(b.id, token, b.tenant, owner, JSON.stringify(pages), file, sha(bytes), now() + DAYS_OPEN * 86400, by ?? null, form);
  // The package before the lease form has a line for one resident: whoever else signs that one does it on paper.
  const others = form ? p.people.filter((o) => o.signs) : [];
  for (const [k, o] of others.entries()) await db.prepare('INSERT INTO lease_signers (signing_id, place, name, phone, token) VALUES (?, ?, ?, ?, ?)').run(id, k + 2, clean(o.name, 150), o.phone || null, randomBytes(24).toString('base64url'));
  await logEvent(b.id, 'signing_sent', `Lease sent to ${[b.tenant, ...others.map((o) => o.name)].join(' and ')} to sign online`, by);
  return signingOf(b.id);
}

/** Stop the open link working. */
export async function cancelSigning(bookingId, by) {
  const b = await getBooking(bookingId);
  const { changes } = await db.prepare("UPDATE lease_signings SET status = 'cancelled' WHERE booking_id = ? AND status = 'sent'").run(b.id);
  if (changes) await logEvent(b.id, 'signing_cancelled', 'Signing link cancelled', by);
  return signingOf(b.id);
}

// ---------- the tenant ----------

/** The signing a link opens (`s`), whose link it is (`me`), and everyone who signs. */
async function byToken(token) {
  const key = String(token ?? '').slice(0, 100);
  const s = await db.prepare('SELECT * FROM lease_signings WHERE token = ? OR id = (SELECT signing_id FROM lease_signers WHERE token = ?)').get(key, key);
  if (!s || s.status === 'cancelled') throw bad('This link is no longer in use. Please ask the office for a new one.', 404);
  // Each paper has its own places for the signatures: one sent on a form that was replaced since is sent again.
  if (s.status === 'sent' && s.form && s.form !== FORM.key) throw bad('The lease form has changed since this link was sent. Please ask the office for a new link.', 409);
  const signers = await signersOf(s);
  return { s, signers, me: signers.find((r) => r.token === key) };
}

/** What the signing page shows. The first look is noted for the record. */
export async function signingPage(token) {
  const { s, me, signers } = await byToken(token);
  const b = await getBooking(s.booking_id);
  if (s.status === 'sent' && s.expires_at < now()) throw bad('This link has expired. Please ask the office for a new one.', 410);
  if (s.status === 'sent' && !me.viewed_at) await db.prepare(`UPDATE ${me.id ? 'lease_signers' : 'lease_signings'} SET viewed_at = ? WHERE id = ? AND viewed_at IS NULL`).run(now(), me.id || s.id);
  const waiting = s.status === 'sent' ? signers.filter((r) => !r.signed_at).map((r) => r.name) : [];
  // `waiting`: they have signed, and the lease is signed once these have too.
  return { status: s.status === 'sent' && me.signed_at ? 'waiting' : s.status, waiting, tenant: me.name, owner: s.owner_name, ref: bookingRef(b), unit_no: b.unit_no, building: b.building,
    start_date: b.start_date, end_date: b.end_date, pages: JSON.parse(s.pages).length, signed_at: me.signed_at };
}

/** The PDF the tenant reads: the one kept when it was sent, or the signed copy once it is signed. */
export async function signingPdf(token) {
  const { s } = await byToken(token);
  if (s.status === 'signed' && s.signed_doc_id) {
    const d = await db.prepare('SELECT file_path, file_name FROM lease_documents WHERE id = ?').get(s.signed_doc_id);
    if (d?.file_path) return { path: d.file_path, name: d.file_name };
  }
  return { path: s.file_path, name: `Lease ${bookingRef(await getBooking(s.booking_id))}.pdf` };
}

/** One of them signs: their full name as it is on the lease, their initials, and the agreement ticked. The last one's makes the signed copy. */
export async function signLease(token, body = {}, { ip, device } = {}) {
  const { s, me } = await byToken(token);
  if (s.status === 'signed' || me.signed_at) throw bad('This lease is already signed.', 409);
  if (s.expires_at < now()) throw bad('This link has expired. Please ask the office for a new one.', 410);
  if (body.agree !== true) throw bad('Please tick that you agree to sign electronically.');
  const name = clean(body.name, 150);
  if (!name) throw bad('Please type your full name to sign.');
  if (nameKey(name) !== nameKey(me.name)) throw bad(`Please type your name as it is on the lease: ${me.name}.`);
  const initials = clean(body.initials, 6).toUpperCase();
  if (!/^[A-Z][A-Z.\- ]{0,5}$/.test(initials)) throw bad('Please type your initials, like JE.');
  if (sha(readFileSync(s.file_path)) !== s.fingerprint) throw bad('This lease could not be checked. Please ask the office for a new link.', 409);

  // Written down first, so two presses sign once, and the last two to sign at the same moment both see each other's.
  const [table, id] = me.id ? ['lease_signers', me.id] : ['lease_signings', s.id];
  const { changes } = await db.prepare(`UPDATE ${table} SET signed_name = ?, initials = ?, signed_at = ?, signed_ip = ?, signed_device = ? WHERE id = ? AND signed_at IS NULL`)
    .run(name, initials, now(), ip || null, clean(device, 300) || null, id);
  if (!changes) throw bad('This lease is already signed.', 409);
  const b = await getBooking(s.booking_id);
  try {
    const { s: at, signers } = await byToken(token);
    const left = signers.filter((r) => !r.signed_at);
    if (!left.length) await finish(at, signers, b);
    else {
      await logEvent(b.id, 'signed_part', `${name} signed the lease online. Still to sign: ${left.map((r) => r.name).join(', ')}`, null);
      tell(b, s, `Unit ${b.unit_no}: ${me.name} signed`, `Still to sign the lease: ${left.map((r) => r.name).join(', ')}.`);
    }
  } catch (e) {
    // No signed copy came of it, so it is not signed: they can press again.
    await db.prepare(`UPDATE ${table} SET signed_name = NULL, initials = NULL, signed_at = NULL, signed_ip = NULL, signed_device = NULL
      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM lease_signings g WHERE g.id = ? AND g.status = 'signed')`).run(id, s.id);
    throw e;
  }
  return signingPage(token);
}

// The office's phones: the building's staff, the masters, and whoever sent the link. Never waited for, and never a reason to fail.
const tell = (b, s, title, words) => {
  import('./portal.js').then((m) => m.tellOffice(b.building_id, title, words, '/?leasing=bookings', 'leasing', true, [s.created_by]))
    .catch((e) => console.error('[signing] push:', e.message));
};

/** Everyone has signed: the signed copy is made and filed, once. */
async function finish(s, signers, b) {
  const doneAt = Math.max(...signers.map((r) => Number(r.signed_at)));
  const dayOf = (secs) => todayHere(new Date(Number(secs) * 1000));
  const bytes = await stampContract(readFileSync(s.file_path), {
    ...s, signed_day: dayOf(s.signed_at), done_day: dayOf(doneAt), done_when: when(doneAt),
    signers: signers.map((r) => ({ name: r.signed_name, initials: r.initials, day: dayOf(r.signed_at), when: when(r.signed_at), viewed: when(r.viewed_at), ip: r.signed_ip, device: r.signed_device, key: r.token })),
    ref: bookingRef(b), unit_no: b.unit_no, building: b.building,
    sent_when: when(s.created_at), viewed_when: when(s.viewed_at), signed_when: when(s.signed_at),
  });
  // Claimed before anything is filed, so the last two signing together file it once.
  const { changes } = await db.prepare("UPDATE lease_signings SET status = 'signed', completed_at = ?, signed_fingerprint = ? WHERE id = ? AND status = 'sent'").run(doneAt, sha(bytes), s.id);
  if (!changes) {
    const { status } = await db.prepare('SELECT status FROM lease_signings WHERE id = ?').get(s.id);
    if (status === 'signed') return;
    throw bad('This link is no longer in use. Please ask the office for a new one.', 404); // cancelled while they signed
  }
  const names = signers.map((r) => r.signed_name).join(' and ');
  const file = saveFile({ buffer: bytes, originalname: `Signed Lease Contract - Unit ${plain(b.unit_no).replace(/[\\/:*?"<>|]/g, '-')} - ${bookingRef(b)}.pdf`, mimetype: 'application/pdf' }, DOC_DIR);
  const row = { booking_id: b.id, title: 'Signed Lease Contract', category: 'lease', generated: false, tenant_visible: true, // the tenant finds it in their portal
    notes: `Signed online by ${names} on ${usDate(dayOf(doneAt))}; owner's signature added for ${s.owner_name}.`, ...file };
  const cols = Object.keys(row);
  const { id } = await db.prepare(`INSERT INTO lease_documents (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`).run(...cols.map((c) => row[c]));
  await db.prepare('UPDATE lease_signings SET signed_doc_id = ? WHERE id = ?').run(id, s.id);
  await db.prepare('UPDATE lease_bookings SET lease_sign_date = ? WHERE id = ? AND lease_sign_date IS NULL').run(dayOf(doneAt), b.id);
  await logEvent(b.id, 'signed', `Lease signed online by ${names}`, null);
  // Signed on the new paper, its late fees go as far as that paper says, whatever paper it was on before.
  if (s.form === FORM.key) await keepPaperTerms(b.id);
  tell(b, s, `Unit ${b.unit_no}: lease signed`, `${signers.map((r) => r.name).join(' and ')} signed the lease online. The signed copy is in its documents.`);
}

// ---------- routes ----------

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Staff, under /api/leasing (signed in, Leasing module, Edit to send or cancel).
export const signingRoutes = Router();
signingRoutes.get('/bookings/:id/signing', wrap(async (req, res) => res.json(await signingOf(req.params.id))));
// The automatic texts (server/smsAuto.js) follow what was done here; loaded when used, so neither waits on the other.
const smsAuto = () => import('./smsAuto.js');
signingRoutes.post('/bookings/:id/signing', wrap(async (req, res) => {
  const s = await sendForSigning(req.params.id, req.user.id);
  await smsAuto().then((m) => m.onSigningSent(req.params.id));
  res.json(s);
}));
// The link by text, from a person's press (whether or not the automatic one is switched on).
signingRoutes.post('/bookings/:id/signing/text', wrap(async (req, res) => res.json(await (await smsAuto()).textSigningLink(req.params.id, { manual: true, by: req.user.id, signer: req.body?.signer }))));
signingRoutes.post('/bookings/:id/signing/cancel', wrap(async (req, res) => res.json(await cancelSigning(req.params.id, req.user.id))));

// The tenant, under /api/sign: no sign-in, the link's key is the only way in.
const tries = new Map();
const tooMany = (ip) => {
  const t = Date.now();
  const mine = (tries.get(ip) || []).filter((x) => t - x < 15 * 60 * 1000);
  tries.set(ip, [...mine, t]);
  return mine.length >= 30;
};
export const signRoutes = Router();
signRoutes.use((req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
signRoutes.get('/:token', wrap(async (req, res) => res.json(await signingPage(req.params.token))));
signRoutes.get('/:token/pdf', wrap(async (req, res) => {
  const { path, name } = await signingPdf(req.params.token);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.type('application/pdf').sendFile(path);
}));
signRoutes.post('/:token', wrap(async (req, res) => {
  if (tooMany(req.ip)) throw bad('Too many tries from here. Please wait a few minutes and try again.', 429);
  const done = await signLease(req.params.token, req.body, { ip: req.ip, device: req.get('user-agent') });
  await smsAuto().then((m) => m.onLeaseSigned(req.params.token));
  res.json(done);
}));
