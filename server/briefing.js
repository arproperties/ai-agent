// The briefing (2026-12-09): the first thing the master sees when Reem opens. Instead of a quiet
// "Hi, ask anything", Reem speaks first: a greeting for the time of day, what its employees did
// while he was away, what is waiting on him, and one line of advice on what to do first.
//
// The boss saw Reem as "an AI assistant with email" because all of its work happens out of
// sight. Nothing here does any work: it only reads what the other jobs already left behind
// (the Office's dayWork, Needs you, renewals, Tenant care, report notes, the shared mailbox,
// ARS) and puts it in one place. Numbers come straight from the data; the AI writes only the
// one line of advice, kept for 30 minutes so opening the app again costs nothing.
//
// Master only for now (the plan: docs/superpowers/specs/2026-12-09-reem-briefing-next-level.md).
// To-dos and expiring documents are not here: the client already has both and adds them itself.
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { db } from './db.js';
import { ask } from './ai.js';
import { billNote } from './billing.js';
import { isMaster } from './access.js';
import { dayWork, staff, dayBounds } from './office.js';
import { needsYou } from './needsYou.js';
import { dubaiDate, dubaiHour, saifsysConfigured } from './saifsys/client.js';
import { lookup as arsLookup } from './saifsys/ars.js';
import { inboxSummary, decide as decideEmail, lookSoon } from './inboxSort.js';
import { emailForReading } from './imap.js';
import { suggestReply } from './inboxReply.js';
import { draftOut } from './drafts.js';

const now = () => Math.floor(Date.now() / 1000);
const VISIT_GAP = 30 * 60; // opening Reem again within half an hour is the same visit
const LONGEST_AWAY = 3 * 86400; // "while you were away" never reaches back more than three days
const ADVICE_FOR = 30 * 60;

/** Good morning / afternoon / evening, by the Dubai clock. Late at night it says so. */
export function greetingFor(hour) {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 22) return 'Good evening';
  return 'Working late';
}

async function prefsOf(userId) {
  await db.prepare('INSERT INTO briefing_prefs (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING').run(userId);
  return db.prepare('SELECT * FROM briefing_prefs WHERE user_id = ?').get(userId);
}

/**
 * Counts this opening as a visit and answers where "while you were away" starts. A visit is
 * every opening less than half an hour apart, so reloading the page does not empty the list:
 * it keeps counting from the end of the visit before.
 */
export async function markVisit(userId, at = now()) {
  const p = await prefsOf(userId);
  const last = p.last_seen ? Number(p.last_seen) : null;
  let prev = p.prev_seen ? Number(p.prev_seen) : null;
  if (!last || at - last > VISIT_GAP) {
    prev = last;
    await db.prepare('UPDATE briefing_prefs SET prev_seen = ?, last_seen = ? WHERE user_id = ?').run(prev, at, userId);
  } else {
    await db.prepare('UPDATE briefing_prefs SET last_seen = ? WHERE user_id = ?').run(at, userId);
  }
  // First visit ever, or a long time away: today from midnight, at most three days back.
  const [midnight] = dayBounds(dubaiDate(at * 1000));
  const since = prev ? Math.max(prev, at - LONGEST_AWAY) : midnight;
  return since;
}

/**
 * The employees' work since `since`: one group per employee (how much, the latest thing) and
 * the latest few things done, newest first, for the screen's live ticker.
 */
export async function awayWork(since, at = now()) {
  const days = [];
  for (let t = since; t <= at; t += 86400) days.push(dubaiDate(t * 1000));
  const today = dubaiDate(at * 1000);
  if (!days.includes(today)) days.push(today);
  const work = [];
  for (const d of [...new Set(days)]) work.push(...(await dayWork(d)));
  const people = Object.fromEntries((await staff()).map((s) => [s.key, s]));
  const by = new Map();
  const done = work.filter((x) => x.at > since && x.at <= at);
  for (const w of done) {
    const key = w.for || w.who; // the guard's night work stays with the job that did it
    const g = by.get(key) || { key, title: people[key]?.title || 'Reem', look: people[key]?.look || 'violet', count: 0, waiting: 0, latest: null };
    g.count += 1;
    if (w.forYou) g.waiting += 1;
    if (!g.latest || w.at >= g.latest.at) g.latest = { at: w.at, text: w.text };
    by.set(key, g);
  }
  const recent = done.slice(-8).reverse().map((w) => ({ at: w.at, who: people[w.for || w.who]?.title || 'Reem', text: w.text }));
  return { groups: [...by.values()].sort((a, b) => b.count - a.count), recent };
}

/**
 * What is waiting on the master, across Reem: cards in chats, Tenant care, report notes.
 * Not lease renewals: Francis and Tauqeer handle those on the renewals page, and the boss
 * asked not to see them on his briefing (2026-12-11).
 */
async function waitingOn(user) {
  const cards = await needsYou(user, 5);
  const tenants = (await db.prepare(`SELECT count(*)::int AS n FROM tenant_asks WHERE status = 'pending'`).get()).n;
  const notes = await db.prepare(`SELECT c.id, t.id AS type_id, t.name FROM report_checks c JOIN report_types t ON t.id = c.type_id
    WHERE c.note_state = 'waiting' ORDER BY c.checked_at DESC`).all();
  return {
    cards: { total: cards.total, items: cards.items },
    tenants,
    notes: { total: notes.length, first: notes[0] ? { type_id: notes[0].type_id, name: notes[0].name } : null },
  };
}

/** The shared mailbox today: how much came in and how much Reem passed on. */
async function sharedMailToday(at = now()) {
  const [from] = dayBounds(dubaiDate(at * 1000));
  const r = await db.prepare(`SELECT count(*)::int AS n,
      count(*) FILTER (WHERE status IN ('forwarded', 'direct'))::int AS passed
    FROM mail_log WHERE kind = 'in' AND COALESCE(at, created_at) >= ?`).get(from);
  return { received: r.n, passed: r.passed };
}

/** ARS today, if saifsys answers within a few seconds; never holds the briefing up. */
async function arsToday() {
  if (!saifsysConfigured()) return null;
  const late = new Promise((resolve) => { setTimeout(() => resolve(null), 4000).unref?.(); });
  try {
    return await Promise.race([arsLookup('summary').catch(() => null), late]);
  } catch {
    return null;
  }
}

/** A plain rule for what to do first, used when the AI is unavailable. */
export function plainAdvice(b) {
  const urgent = b.inbox?.needs?.find((i) => i.urgent);
  if (urgent) return `Read the urgent email from ${urgent.from} first: ${urgent.reason}.`;
  if (b.waiting.cards.total) return `Clear the ${b.waiting.cards.total === 1 ? 'one thing' : `${b.waiting.cards.total} things`} waiting for your OK first.`;
  if (b.waiting.notes.total) return 'A report note is ready for you to send.';
  const mail = b.inbox?.needs || [];
  if (mail.length) return `${mail.length === 1 ? 'One email needs' : `${mail.length} emails need`} your answer, starting with ${mail[0].from}.`;
  return 'Nothing is waiting on you. A good moment to ask me anything.';
}

/** Reem's one line of advice: written by the small model, kept while the facts stay the same. */
async function advice(userId, b, at = now()) {
  const facts = {
    waiting_cards: b.waiting.cards.items.map((i) => `${i.label}: ${i.title} (${i.waiting_days} days)`),
    tenant_care_waiting: b.waiting.tenants,
    report_notes_waiting: b.waiting.notes.total,
    employees_away: b.away.slice(0, 6).map((g) => `${g.title}: ${g.count} done, latest "${g.latest?.text}"`),
    emails_need_you: (b.inbox?.needs || []).slice(0, 5).map((i) => `${i.urgent ? 'URGENT ' : ''}${i.from}: ${i.reason}`),
  };
  // Nothing waiting: the plain sentence says it best, and costs nothing.
  if (!facts.waiting_cards.length && !facts.tenant_care_waiting && !facts.report_notes_waiting && !facts.emails_need_you.length) return plainAdvice(b);
  const key = createHash('sha1').update(JSON.stringify(facts)).digest('hex').slice(0, 16);
  const p = await db.prepare('SELECT suggestion, suggestion_key, suggested_at FROM briefing_prefs WHERE user_id = ?').get(userId);
  if (p?.suggestion && p.suggestion_key === key && at - Number(p.suggested_at || 0) < ADVICE_FOR) return p.suggestion;
  let line = '';
  try {
    billNote('Briefing advice');
    line = (await ask(JSON.stringify(facts), {
      maxTokens: 120,
      system: 'You are Reem, the AI chief of staff of a Dubai property company. From these facts, tell the boss in ONE short sentence '
        + '(at most 22 words) what to do first and why. Plain words, no greeting, no lists, no markdown, no invented facts. '
        + 'If nothing is waiting, say so kindly in one sentence.',
    })).replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  } catch {
    line = '';
  }
  if (!line) return plainAdvice(b);
  await db.prepare('UPDATE briefing_prefs SET suggestion = ?, suggestion_key = ?, suggested_at = ? WHERE user_id = ?').run(line, key, at, userId);
  return line;
}

/** The whole briefing for one person. */
export async function briefing(user, { at = now(), withAdvice = true, lookInbox = true } = {}) {
  const p = await prefsOf(user.id);
  const firstName = String(user.name || '').trim().split(/\s+/)[0] || '';
  const name = p.call_me || (isMaster(user) ? 'boss' : firstName);
  const base = {
    on: p.on_open, call_me: p.call_me, inbox_on: p.inbox_on, inbox_push: p.inbox_notify, speak: p.speak_on_open,
    greeting: `${greetingFor(dubaiHour(at * 1000))}, ${name}`,
  };
  if (!p.on_open) return base;
  // A new visit, not a reload within half an hour: the screen reads the briefing out loud
  // only then, so reloading the page does not make Reem say it all again.
  base.fresh = !p.last_seen || at - Number(p.last_seen) > VISIT_GAP;
  const since = await markVisit(user.id, at);
  if (lookInbox) lookSoon(user); // the inbox sorting, if its last look is over five minutes old; never waited for
  const [work, waiting, mail, ars, inbox] = await Promise.all([awayWork(since, at), waitingOn(user), sharedMailToday(at), arsToday(), inboxSummary(user.id, at)]);
  const b = { ...base, since, away: work.groups, recent: work.recent, waiting, mail, ars, inbox };
  b.advice = withAdvice ? await advice(user.id, b, at) : plainAdvice(b);
  return b;
}

// ---------- routes (master only, mounted behind requireMaster) ----------

export const briefingRoutes = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

briefingRoutes.get('/', wrap(async (req, res) => res.json(await briefing(req.user))));

// The switch and the name, from the briefing itself: chat-only, no settings page to find.
briefingRoutes.put('/settings', wrap(async (req, res) => {
  await prefsOf(req.user.id);
  const { on, call_me: callMe, inbox_on: inboxOn, inbox_push: inboxPush, speak } = req.body || {};
  if (typeof on === 'boolean') await db.prepare('UPDATE briefing_prefs SET on_open = ? WHERE user_id = ?').run(on, req.user.id);
  if (typeof inboxOn === 'boolean') await db.prepare('UPDATE briefing_prefs SET inbox_on = ? WHERE user_id = ?').run(inboxOn, req.user.id);
  if (typeof inboxPush === 'boolean') await db.prepare('UPDATE briefing_prefs SET inbox_notify = ? WHERE user_id = ?').run(inboxPush, req.user.id);
  if (typeof speak === 'boolean') await db.prepare('UPDATE briefing_prefs SET speak_on_open = ? WHERE user_id = ?').run(speak, req.user.id);
  if (typeof callMe === 'string') await db.prepare('UPDATE briefing_prefs SET call_me = ? WHERE user_id = ?').run(callMe.trim().slice(0, 40), req.user.id);
  const p = await prefsOf(req.user.id);
  res.json({ on: p.on_open, call_me: p.call_me, inbox_on: p.inbox_on, inbox_push: p.inbox_notify, speak: p.speak_on_open });
}));

// His Inbox page: the same sorted lists as the briefing, without the rest of it. Opening the
// page also asks for a fresh look when the last one is over five minutes old.
briefingRoutes.get('/inbox', wrap(async (req, res) => {
  lookSoon(req.user);
  res.json(await inboxSummary(req.user.id));
}));

// Reem's suggested reply to one email: a waiting draft he checks and sends from the page
// (PATCH /api/email/drafts/:id to change it, POST …/approve to send). again: write it again,
// with notes on what to say if he gave any.
briefingRoutes.post('/inbox/:id/reply', wrap(async (req, res) => {
  const d = await suggestReply(req.user, req.params.id, { again: req.body?.again === true, notes: String(req.body?.notes || '').slice(0, 2000) });
  res.json({ draft: draftOut(d) });
}));

// One sorted email, whole, for him to read on the briefing before deciding anything: tapping
// an email opens it here rather than starting a chat.
briefingRoutes.get('/inbox/:id', wrap(async (req, res) => {
  const it = await db.prepare('SELECT uid FROM inbox_items WHERE id = ? AND user_id = ?').get(Number(req.params.id) || 0, req.user.id);
  if (!it) return res.status(404).json({ error: 'Email not found' });
  res.json(await emailForReading(req.user.id, `INBOX:${it.uid}`));
}));

// His decision on one sorted email: done, not_important, important, ignore or reopen.
briefingRoutes.post('/inbox/:id', wrap(async (req, res) => {
  const it = await decideEmail(req.user.id, req.params.id, String(req.body?.action || ''));
  it ? res.json(it) : res.status(404).json({ error: 'Email not found' });
}));
