import { Router } from 'express';
import { db } from './db.js';
import { chat } from './chat.js';
import { isMaster } from './access.js';
import { billAs } from './billing.js';
import { loadRules, saveRules, ruleReply } from './waRules.js';
import { confirmByChat } from './saifsys/booking.js';

// The Reem agent: "reem" on WhatsApp opens the person's own Reem, so their questions are answered by the same chat
// as in the app, with their agents, files and mail. It can read and say what they could see there, so who is asking
// is checked twice: the master lists each number against a Reem account, and the person then types that account's
// email. A number not listed is not answered at all. Anything Reem does only from a card (sending mail, acting in
// saifsys) stays waiting in the app. Only the master may change the list or switch it on: whoever writes the list
// can open anyone's Reem. What is said here is not kept in the WhatsApp inbox, only in the person's own Reem chat.

const VERIFIED_SECONDS = 12 * 60 * 60;
const ASKING_SECONDS = 10 * 60;
const TRIES = 3;
export const HIDDEN = '[Reem chat]';

let runChat = chat;
export function useReemChat(fn) { runChat = fn || chat; } // for tests

const now = () => Math.floor(Date.now() / 1000);
const setting = async (name) => (await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name))?.value ?? '';
const reemOn = async () => (await setting('reem_on')) === 'true';

const session = (phone) => db.prepare('SELECT step, tries, conversation_id, updated_at FROM wa_reem_sessions WHERE phone = ?').get(phone);
const save = (phone, step, tries = 0, conversationId = null) => db.prepare(
  `INSERT INTO wa_reem_sessions (phone, step, tries, conversation_id, updated_at) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (phone) DO UPDATE SET step = EXCLUDED.step, tries = EXCLUDED.tries, conversation_id = EXCLUDED.conversation_id, updated_at = EXCLUDED.updated_at`,
).run(phone, step, tries, conversationId, now());
const end = (phone) => db.prepare('DELETE FROM wa_reem_sessions WHERE phone = ?').run(phone);

/** The Reem account listed for this number, unless it is disabled. */
const listed = (phone) => db.prepare('SELECT u.* FROM wa_reem_people p JOIN users u ON u.id = p.user_id WHERE p.phone = ? AND COALESCE(u.disabled, FALSE) = FALSE').get(phone);

const expired = (s) => now() - Number(s.updated_at) > (s.step === 'in' ? VERIFIED_SECONDS : s.step === 'locked' ? 60 * 60 : ASKING_SECONDS);

/** Will this typed message be Reem's? Asked before it is kept, so the inbox never holds its words. */
export async function isReemTalk(phone, message) {
  if (!(await reemOn()) || !(await listed(phone))) return false;
  const s = await session(phone);
  if (s && !expired(s)) return true;
  if (!/^\/?reem$/i.test(String(message || '').trim())) return false;
  // Open the login now, not when the answer is made: the email can follow before that, and it must already be Reem's.
  await save(phone, 'email');
  return true;
}

/** Ask the app's own chat, as this person, and collect what it would have streamed to their screen. */
export async function askReem(user, text, conversationId) {
  let buffer = '';
  const listeners = {};
  const res = {
    locals: {}, destroyed: false, writableEnded: false, failed: null,
    writeHead() {}, on(name, fn) { (listeners[name] ||= []).push(fn); },
    write(chunk) { buffer += chunk; },
    end() { this.writableEnded = true; for (const fn of listeners.close || []) fn(); },
    status(code) { return { json: (j) => { this.failed = j.error || `error ${code}`; } }; },
  };
  const req = { user, body: { text, conversationId }, files: [], fromWhatsApp: true };
  try {
    await billAs({ userId: user.id, job: 'chat', note: null }, () => runChat(req, res));
  } catch (e) {
    console.error('[whatsapp reem]', e.message);
    res.failed = 'Reem could not answer that. Please send it again.';
  } finally {
    if (!res.writableEnded) res.end(); // closing is what stops the chat's "still working" timer
  }

  let answer = ''; let error = res.failed; let conversation = conversationId; let card = false;
  for (const part of buffer.split('\n\n')) {
    const name = /^event: (\w+)$/m.exec(part)?.[1];
    const data = /^data: (.*)$/m.exec(part)?.[1];
    if (!name || !data) continue;
    const d = JSON.parse(data);
    if (name === 'meta') conversation = d.conversationId;
    else if (name === 'delta') answer += d.text;
    else if (name === 'error') error = d.message;
    else if (['draft', 'teamReminder', 'arsBooking', 'myAgent', 'responsibility', 'companyAddress', 'lesson', 'inventoryAdd', 'projectCard', 'projectPlan', 'caseFolder', 'tenantNotice', 'whatsapp'].includes(name)) card = true;
  }
  answer = answer.trim();
  if (card) answer += `${answer ? '\n\n' : ''}Something is waiting for your OK. Open Reem to check it.`;
  return { answer: answer || error || 'Reem had no answer to that.', conversationId: conversation };
}

/** Markdown as WhatsApp shows it, cut into messages it will take. */
export function forWhatsApp(text) {
  const t = String(text).replace(/^#{1,6}\s*(.+)$/gm, '*$1*').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 $2');
  const out = [];
  for (let rest = t; rest && out.length < 4;) {
    if (rest.length <= 3500) { out.push(rest); break; }
    const cut = rest.lastIndexOf('\n', 3500) > 1000 ? rest.lastIndexOf('\n', 3500) : 3500;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return out;
}

/**
 * One typed message. { handled: false } when it is not for Reem. Otherwise { handled: true, answer: async () => the
 * messages to send }: the answer can take a while, so the caller hides the question first.
 */
export async function reemHandle(phone, message) {
  if (!(await reemOn())) return { handled: false };
  const user = await listed(phone);
  if (!user) return { handled: false };
  const t = String(message || '').trim();
  const say = (words) => ({ handled: true, answer: async () => [words] });
  let s = await session(phone);
  if (s && expired(s)) { await end(phone); s = null; }

  if (!s) {
    if (!/^\/?reem$/i.test(t)) return { handled: false };
    await save(phone, 'email');
    return say('Reem. Please type your Reem email.');
  }
  if (s.step === 'locked') return say('Too many tries. Please try again in an hour.');
  if (/^(stop|cancel|end|quit)$/i.test(t)) { await end(phone); return say('Okay, closed. Send "reem" to start again.'); }

  if (s.step === 'email') {
    if (/^\/?reem$/i.test(t)) return say('Please type your Reem email.');
    if (t.toLowerCase() === String(user.email).toLowerCase()) {
      await save(phone, 'in');
      return say(`Hello ${String(user.name).split(' ')[0]}. Ask me anything. Send "stop" to close.`);
    }
    if (s.tries + 1 >= TRIES) { await save(phone, 'locked'); return say('I could not match those details. Please try again in an hour.'); }
    await save(phone, 'email', s.tries + 1);
    return say('I could not match those details. Please type your Reem email.');
  }

  // A booking prepared over WhatsApp is made only by this exact reply; any other message drops it.
  const yes = /^yes\s+#?(\d+)$/i.exec(t);
  if (yes) return { handled: true, answer: async () => forWhatsApp(await confirmByChat(user, Number(yes[1]))) };
  await db.prepare("UPDATE ars_booking_requests SET status = 'cancelled', decided_at = extract(epoch from now())::bigint WHERE user_id = ? AND conversation_id IS NULL AND status = 'pending'").run(user.id);

  const own = await ruleReply('reem_rules', t);
  if (own) return say(own);
  return {
    handled: true,
    answer: async () => {
      // verified time runs from the email, so it is not renewed by talking
      const r = await askReem(user, t.slice(0, 4000), (await session(phone))?.conversation_id || null);
      await db.prepare('UPDATE wa_reem_sessions SET conversation_id = ? WHERE phone = ?').run(r.conversationId, phone);
      return forWhatsApp(r.answer);
    },
  };
}

// ---- the screen's routes: /api/wa-inbox/reem ---------------------------------------------------------------------
export const waReemRoutes = Router();

waReemRoutes.get('/', async (req, res) => {
  if (!isMaster(req.user)) return res.json({ master: false, on: await reemOn() });
  res.json({
    master: true,
    on: await reemOn(),
    rules: await loadRules('reem_rules'),
    people: await db.prepare('SELECT phone, user_id AS "userId" FROM wa_reem_people ORDER BY phone').all(),
    users: await db.prepare('SELECT id, name, email FROM users WHERE COALESCE(disabled, FALSE) = FALSE ORDER BY name').all(),
  });
});

waReemRoutes.put('/', async (req, res) => {
  if (!isMaster(req.user)) return res.status(403).json({ error: 'Only the master can change the Reem agent.' });
  const b = req.body || {};
  const bad = (m) => res.status(400).json({ error: m });
  const people = [];
  for (const p of Array.isArray(b.people) ? b.people : []) {
    const phone = String(p?.phone ?? '').replace(/[\s+()-]/g, '');
    if (!phone && !p?.userId) continue;
    if (!/^[1-9]\d{7,14}$/.test(phone)) return bad('Type each number with its country code, like 971501234567.');
    if (people.some((x) => x.phone === phone)) return bad(`${phone} is listed twice.`);
    if (!await db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(Number(p.userId))) return bad(`Choose the Reem account for ${phone}.`);
    people.push({ phone, userId: Number(p.userId) });
  }
  if (b.rules !== undefined) {
    const error = await saveRules('reem_rules', b.rules);
    if (error) return bad(error);
  }
  // anyone taken off, or moved to another account, has to verify again
  const before = await db.prepare('SELECT phone, user_id AS "userId" FROM wa_reem_people').all();
  for (const old of before) if (!people.some((p) => p.phone === old.phone && p.userId === old.userId)) await end(old.phone);
  await db.prepare('DELETE FROM wa_reem_people').run();
  for (const p of people) await db.prepare('INSERT INTO wa_reem_people (phone, user_id) VALUES (?, ?)').run(p.phone, p.userId);
  await db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES ('reem_on', ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(b.on === true ? 'true' : 'false');
  res.json({ ok: true });
});
