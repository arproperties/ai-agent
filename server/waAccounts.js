import { db } from './db.js';
import { loadRules, ruleReply } from './waRules.js';

// The accounting agent: "/accounts" on WhatsApp opens an accounts chat. It sends the reply written on the Agents
// screen, answers by the person's own rules, and leaves everything else for them to answer from the inbox. It looks
// nothing up and uses no AI, so no salary or other record goes out by itself. Off until switched on.

const SESSION_SECONDS = 30 * 60;
export const ACCOUNTS_REPLY = 'Accounts. Tell us what you need and our team will reply to you here.';

const now = () => Math.floor(Date.now() / 1000);
const setting = async (name) => (await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name))?.value ?? '';
export const accountsOn = async () => (await setting('accounts_on')) === 'true';
export const accountsReply = async () => (await setting('accounts_reply')).trim() || ACCOUNTS_REPLY;

const save = (phone) => db.prepare(
  `INSERT INTO wa_account_sessions (phone, updated_at) VALUES (?, ?)
   ON CONFLICT (phone) DO UPDATE SET updated_at = EXCLUDED.updated_at`,
).run(phone, now());
const end = (phone) => db.prepare('DELETE FROM wa_account_sessions WHERE phone = ?').run(phone);

/**
 * One typed message. { handled: false } when it is not part of an accounts chat; otherwise { handled: true, text },
 * with text null when it is left for a person to answer.
 */
export async function accountHandle(phone, message) {
  if (!(await accountsOn())) return { handled: false };
  const t = String(message || '').trim();
  const reply = (text) => ({ handled: true, text });
  if (/^\/accounts?$/i.test(t)) {
    await save(phone);
    return reply(await accountsReply());
  }
  const s = await db.prepare('SELECT updated_at FROM wa_account_sessions WHERE phone = ?').get(phone);
  if (!s || now() - Number(s.updated_at) > SESSION_SECONDS) return { handled: false };
  if (/^(stop|cancel|end|quit)$/i.test(t)) { await end(phone); return reply('Okay, closed.'); }
  await save(phone);
  return reply(await ruleReply('accounts_rules', t));
}
