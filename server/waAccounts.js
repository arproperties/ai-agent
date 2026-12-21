import { db } from './db.js';
import { askSaifsys } from './saifsys/client.js';
import { ruleReply } from './waRules.js';

// "/accounts" on WhatsApp: an employee asks for their own salary details. Fixed code, no AI: it asks their employee
// code, name and work email and checks them against HR in saifsys. The message must also come from the mobile number
// HR has for that person: colleagues know those three, so they alone would let one read another's salary.
// The answer never says which part did not match. Off until switched on.

const SESSION_SECONDS = 10 * 60;
const PER_HOUR = 3; // tries from one phone
const KEPT = '[salary details sent]'; // what the inbox keeps instead of the figures

let ask = askSaifsys;
export function useAccountHr(fn) { ask = fn || askSaifsys; } // for tests

const now = () => Math.floor(Date.now() / 1000);
export const accountsOn = async () => (await db.prepare("SELECT value FROM wa_settings WHERE name = 'accounts_on'").get())?.value === 'true';

const say = {
  code: 'Accounts. Please type your employee code (for example E00012). Type "stop" to leave.',
  name: 'Now type your full name.',
  email: 'Now type the work email HR has for you.',
  badEmail: 'Please type your email address, like name@company.com.',
  noMatch: 'I could not match those details. Write from the mobile number HR has for you, or contact HR. Send /accounts to try again.',
  busy: 'Too many tries. Please try again in an hour.',
  stopped: 'Okay, closed.',
  unavailable: 'I cannot read your details right now. Please try again later.',
};

const session = (phone) => db.prepare('SELECT step, employee_code, name, updated_at FROM wa_account_sessions WHERE phone = ?').get(phone);
const save = (phone, step, code = '', name = '') => db.prepare(
  `INSERT INTO wa_account_sessions (phone, step, employee_code, name, updated_at) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (phone) DO UPDATE SET step = EXCLUDED.step, employee_code = EXCLUDED.employee_code, name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`,
).run(phone, step, code, name, now());
const end = (phone) => db.prepare('DELETE FROM wa_account_sessions WHERE phone = ?').run(phone);
const log = (phone, code, event) => db.prepare('INSERT INTO wa_account_log (phone, employee_code, event, at) VALUES (?, ?, ?, ?)').run(phone, code, event, now());
const triesLately = async (phone) => (await db.prepare("SELECT COUNT(*)::int AS n FROM wa_account_log WHERE phone = ? AND event = 'asked' AND at > ?").get(phone, now() - 3600)).n;

const words = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const lastDigits = (s) => String(s || '').replace(/\D/g, '').slice(-9);

/** The HR record that this code, name, email and sending number all belong to, for someone who still works here, or null. */
async function employee(phone, code, name, email) {
  const e = (await ask('hr', 'employee', { q: code })).employee;
  if (!e || e.left || words(e.code) !== words(code) || words(e.email) !== words(email)) return null;
  if (![e.name, e.nickname].some((n) => n && words(n) === words(name))) return null;
  const hrPhone = lastDigits(e.phone);
  return hrPhone.length === 9 && hrPhone === lastDigits(phone) ? e : null;
}

const aed = (n) => (n === null || n === undefined ? null : `AED ${Number(n).toLocaleString('en-US')}`);
function details(e) {
  const s = e.salary || {};
  const lines = [
    `${e.name} (${e.code})`, [e.position, e.company].filter(Boolean).join(', '), '',
    ...[['Basic', s.basic], ['Allowance', s.allowance], ['Bonus', s.bonus], ['Total salary', s.total]].map(([k, v]) => (aed(v) ? `${k}: ${aed(v)}` : null)),
    s.paid_by ? `Paid by: ${s.paid_by}` : null,
  ].filter((l) => l !== null);
  return lines.join('\n');
}

/**
 * One typed message. { handled: false } when it is not part of an accounts request; otherwise { handled: true, text,
 * keep }: what to send, and what the inbox keeps of it when that differs.
 */
export async function accountHandle(phone, text) {
  if (!(await accountsOn())) return { handled: false };
  const t = String(text || '').trim();
  const reply = (message, keep) => ({ handled: true, text: message, keep });
  let s = await session(phone);
  if (s && now() - Number(s.updated_at) > SESSION_SECONDS) { await end(phone); s = null; }
  if (/^\/accounts?$/i.test(t)) {
    await save(phone, 'code');
    return reply(say.code);
  }
  if (!s) return { handled: false };
  if (/^(stop|cancel|end|quit)$/i.test(t)) { await end(phone); return reply(say.stopped); }

  const own = await ruleReply('accounts_rules', t); // the person's own rules; the chat stays where it was
  if (own) return reply(own);

  if (s.step === 'code') {
    await save(phone, 'name', t.toUpperCase().slice(0, 40));
    return reply(say.name);
  }
  if (s.step === 'name') {
    await save(phone, 'email', s.employee_code, t.slice(0, 100));
    return reply(say.email);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return reply(say.badEmail);
  await end(phone);
  if ((await triesLately(phone)) >= PER_HOUR) return reply(say.busy);
  await log(phone, s.employee_code, 'asked');
  try {
    const e = await employee(phone, s.employee_code, s.name, t);
    if (!e) return reply(say.noMatch);
    await log(phone, e.code, 'details sent');
    return reply(details(e), KEPT);
  } catch (err) {
    console.error('[whatsapp accounts]', err.message);
    return reply(say.unavailable);
  }
}
