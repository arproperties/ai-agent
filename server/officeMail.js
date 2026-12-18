import { Router } from 'express';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { db } from './db.js';
import { requireMaster } from './auth.js';
import { decrypt, encrypt } from './secrets.js';
import { withMailbox } from './imap.js';
import { todayHere } from './leasingRegion.js';
import { mustPlace } from './placeStore.js';
import { unitNamed } from './airbnb.js';

// The office's own Gmail, one for every property or one of a property's own. Two things are done with it, each
// switched on or off: the emails the app sends come from it (server/mailer.js), and the booking emails of Airbnb and
// Vrbo in it are read for the calendar (server/stays.js). Only emails from those sites are opened. It is connected by
// the master with a Google app password, which is tried first, kept encrypted, and never shown again.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const DAY = 86_400_000;
const MOST = 60; // emails in one go

// ---------- Gmail itself (tests put their own in place) ----------

const inbox = (m) => ({ host: 'imap.gmail.com', port: 993, username: m.email, password_enc: m.password_enc });
let mail = {
  check: (m) => withMailbox(inbox(m), async () => true),
  /** Emails from the booking sites since a day, oldest first. */
  bookings: (m, since) => withMailbox(inbox(m), async (c) => {
    const box = (await c.list()).find((b) => b.specialUse === '\\All')?.path || 'INBOX';
    const lock = await c.getMailboxLock(box, { readOnly: true });
    try {
      const uids = new Set();
      for (const from of ['airbnb.com', 'vrbo.com', 'homeaway.com']) for (const u of (await c.search({ since, from }, { uid: true })) || []) uids.add(u);
      const out = [];
      for (const uid of [...uids].sort((a, b) => a - b).slice(-MOST)) {
        const p = await simpleParser((await c.fetchOne(String(uid), { source: true }, { uid: true })).source);
        out.push({ from: p.from?.value?.[0]?.address || '', subject: p.subject || '', text: p.text || '', date: (p.date || new Date()).toISOString() });
      }
      return out;
    } finally { lock.release(); }
  }),
  send: (m, to, subject, text) => nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: m.email, pass: decrypt(m.password_enc) }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 })
    .sendMail({ from: m.name ? { name: m.name, address: m.email } : m.email, to, subject, text }),
};
export const useOfficeMail = (m) => { const was = mail; mail = { ...mail, ...m }; return () => { mail = was; }; };

// ---------- which one sends ----------

/** The mailbox the emails about a building come from: its property's own, else the one for every property; null when none is connected to send. */
export async function senderFor(buildingId = null) {
  return (await db.prepare(`SELECT m.id, m.email, m.password_enc, p.name FROM office_mailboxes m LEFT JOIN prop_places p ON p.id = m.place_id
    WHERE m.sends AND (m.place_id IS NULL OR m.place_id = (SELECT place_id FROM prop_buildings WHERE id = ?)) ORDER BY m.place_id NULLS LAST LIMIT 1`).get(Number(buildingId) || 0)) || null;
}
export const anySender = async () => !!(await db.prepare('SELECT 1 FROM office_mailboxes WHERE sends LIMIT 1').get());
export const sendFrom = (m, to, subject, text) => mail.send(m, to, subject, text);

// ---------- connecting one ----------

const shown = `SELECT m.id, m.place_id, p.name AS place, m.email, m.sends, m.reads, m.last_run_at, m.last_ok_at, m.last_error, m.found FROM office_mailboxes m LEFT JOIN prop_places p ON p.id = m.place_id`;
export const listMailboxes = () => db.prepare(`${shown} ORDER BY m.place_id NULLS FIRST`).all();

export async function saveMailbox(body = {}, by) {
  const place = Number(body.place_id) ? (await mustPlace(body.place_id)).id : null;
  const was = await db.prepare('SELECT * FROM office_mailboxes WHERE place_id IS NOT DISTINCT FROM ?::int').get(place);
  const email = String(body.email ?? was?.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Type the Gmail address.');
  const password = String(body.app_password ?? '').replace(/\s+/g, '');
  if (!password && (!was || was.email !== email)) throw bad('Type the app password Google made for this Gmail (16 letters).');
  const password_enc = password ? encrypt(password) : was.password_enc;
  if (password) {
    try { await mail.check({ email, password_enc }); } catch (e) {
      throw bad(/wrong email or password|authenticat/i.test(e.message) ? 'Gmail refused it. Check the address, and use the 16-letter app password, not the normal Gmail password.' : e.message.replace(/^Email: /, ''));
    }
  }
  const on = (k) => (k in body ? body[k] === true : was ? was[k] : true);
  const vals = [email, password_enc, on('sends'), on('reads')];
  if (was) await db.prepare('UPDATE office_mailboxes SET email = ?, password_enc = ?, sends = ?, reads = ?, last_error = NULL WHERE id = ?').run(...vals, was.id);
  else await db.prepare('INSERT INTO office_mailboxes (email, password_enc, sends, reads, place_id, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(...vals, place, by ?? null);
  return listMailboxes();
}
export async function removeMailbox(id) {
  const r = await db.prepare('DELETE FROM office_mailboxes WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('That mailbox is not connected.', 404);
  return listMailboxes();
}

// ---------- reading a booking email ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "Jan 5" or "Jan 5, 2027" as a day; with no year, the first one that is not long before the email. */
function dayOf(words, sent) {
  const m = /([a-z]{3})[a-z]*\.? (\d{1,2})(?:,? (\d{4}))?/i.exec(words);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (month < 0 || +m[2] < 1 || +m[2] > 31) return null;
  const at = (y) => `${y}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (m[3]) return at(m[3]);
  const y = Number(sent.slice(0, 4));
  return Date.parse(at(y)) >= Date.parse(sent) - 60 * DAY ? at(y) : at(y + 1);
}
const DATE = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.? \\d{1,2}(?:,? \\d{4})?';

/** What a booking email says: { site, gone, code, guest, start, end }, or null when it is not about a booking. */
export function readBooking({ from = '', subject = '', text = '', date }) {
  const host = from.toLowerCase().split('@')[1] || '';
  const is = (h) => host === h || host.endsWith(`.${h}`);
  const body = text.replace(/[ ​-‍﻿]/g, ' ');
  const site = is('airbnb.com') ? 'Airbnb' : is('vrbo.com') || is('homeaway.com') ? 'Vrbo' : null;
  if (!site) return null;
  const code = (site === 'Airbnb' ? /\bHM[A-Z0-9]{8}\b/ : /\bHA-[A-Z0-9]{5,10}\b/).exec(`${subject}\n${body}`)?.[0] || null;
  if (/\bcancell?(ed|ation)\b/i.test(subject)) return code ? { site, gone: true, code } : null;
  const name = site === 'Airbnb' ? /(?:reservation|booking) confirmed\s*[-–:]\s*(.+?) arrives\b/i.exec(subject) : /booking from (.+?)\s*[:–-]\s/i.exec(subject);
  if (!name && !/(reservation|booking) (is )?confirmed|instant booking/i.test(subject)) return null;
  // Airbnb writes "Check-in" and "Checkout", then the two days; Vrbo has both in the subject.
  const after = site === 'Airbnb' ? body.slice(Math.max(0, body.search(/check[- ]?in\b/i))) : `${subject}\n${body}`;
  const [a, b] = [...after.matchAll(new RegExp(DATE, 'gi'))].map((m) => m[0]);
  const year = /\d{4}/.exec(b || '')?.[0];
  let start = a ? dayOf(a, date) : null;
  const end = b ? dayOf(b, start && !year ? start : date) : null;
  if (start && end && start > end && year) start = dayOf(`${a}, ${Number(year) - 1}`, date);
  return { site, gone: false, code, guest: name ? name[1].replace(/\s+/g, ' ').trim().slice(0, 120) : null, start, end: start && end && end > start ? end : null };
}

/** Put it on the calendar: the guest's name on the stay that is there, or a stay whose unit a person still has to pick. Says what it did. */
async function keep(b, mailbox, words = '') {
  if (b.gone) return (await db.prepare('UPDATE stays SET gone_at = ? WHERE code = ? AND link_id IS NULL AND gone_at IS NULL').run(Date.now(), b.code)).changes ? 'cancelled' : null;
  const there = (b.code && await db.prepare('SELECT id, guest FROM stays WHERE code = ? ORDER BY id LIMIT 1').get(b.code))
    || (b.start && b.end && await db.prepare('SELECT id, guest FROM stays WHERE site = ? AND start_date = ? AND end_date = ? AND NOT blocked AND guest IS NULL AND code IS NULL ORDER BY id LIMIT 1').get(b.site, b.start, b.end));
  const unit = await unitNamed(words); // the listing's name in the email says whose it is
  if (there) {
    if (unit) await db.prepare('UPDATE stays SET unit_id = ? WHERE id = ? AND unit_id IS NULL').run(unit, there.id);
    if (there.guest || !b.guest) return null;
    await db.prepare('UPDATE stays SET guest = ?, code = coalesce(code, ?) WHERE id = ?').run(b.guest, b.code, there.id);
    return 'named';
  }
  if (!b.code || !b.start || !b.end) return null;
  await db.prepare('INSERT INTO stays (site, code, guest, start_date, end_date, place_id, unit_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(b.site, b.code, b.guest, b.start, b.end, mailbox.place_id, unit);
  return 'added';
}

let running = false;
/** Read the booking emails of every connected mailbox since a little before the last good time. */
export async function readMailboxes(now = new Date()) {
  if (running) return null;
  running = true;
  try {
    for (const m of await db.prepare('SELECT * FROM office_mailboxes WHERE reads ORDER BY id').all()) {
      try {
        const emails = await mail.bookings(m, new Date(m.last_ok_at ? Number(m.last_ok_at) - 2 * DAY : now.getTime() - 90 * DAY));
        let found = 0;
        let added = 0;
        for (const e of emails) {
          const b = readBooking(e);
          if (!b || (b.end && b.end < todayHere(now))) continue;
          found++;
          if ((await keep(b, m, `${e.subject}\n${e.text}`)) === 'added') added++;
        }
        await db.prepare('UPDATE office_mailboxes SET last_run_at = ?, last_ok_at = ?, last_error = NULL, found = found + ? WHERE id = ?').run(now.getTime(), now.getTime(), added, m.id);
        console.log(`[office-mail] ${emails.length} booking email(s) looked at, ${found} about a stay, ${added} new`);
      } catch (e) {
        await db.prepare('UPDATE office_mailboxes SET last_run_at = ?, last_error = ? WHERE id = ?').run(now.getTime(), String(e.message).replace(/^Email: /, '').slice(0, 300), m.id);
      }
    }
    return listMailboxes();
  } finally { running = false; }
}

// ---------- routes (under /api/leasing, the master's) ----------

export const officeMailRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const view = async () => {
  const { serverMail } = await import('./mailer.js');
  return { mailboxes: await listMailboxes(), server: serverMail(), places: await db.prepare('SELECT id, name FROM prop_places ORDER BY lower(name)').all() };
};
officeMailRoutes.get('/office-mail', requireMaster, wrap(async (req, res) => res.json(await view())));
officeMailRoutes.put('/office-mail', requireMaster, wrap(async (req, res) => { await saveMailbox(req.body, req.user.id); res.json(await view()); }));
officeMailRoutes.post('/office-mail/read', requireMaster, wrap(async (req, res) => { await readMailboxes(); res.json(await view()); }));
officeMailRoutes.delete('/office-mail/:id', requireMaster, wrap(async (req, res) => { await removeMailbox(req.params.id); res.json(await view()); }));

let timer = null;
export function startOfficeMail() {
  if (timer) return;
  const tick = () => readMailboxes().catch((e) => console.error('[office-mail]', e.message));
  timer = setInterval(tick, 20 * 60_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}
