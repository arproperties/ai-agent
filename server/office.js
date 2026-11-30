import { Router } from 'express';
import { db } from './db.js';
import { dubaiDate } from './saifsys/client.js';

// The Office (2026-11-30): Reem's background work shown as a floor of virtual employees who
// keep office hours, for the master (Mr. Amran). Nothing here does any work: every job below
// already runs on its own timer. This only reads what those jobs left behind today, and says
// which "employee" did it, so the screen (client OfficeView.jsx) can show them at it.
//
// Each employee is one real job. The Autonomous Agents (report_types) are employees too, one
// each. Work done outside 9–6 or over lunch is shown on the night guard, the one who is on
// duty then. External people's things are left out entirely, as everywhere for the master.

export const STAFF = [
  { key: 'mail', title: 'Mail clerk', does: 'Reads the shared mailbox and passes each email to the right person.', look: 'blue' },
  { key: 'renewals', title: 'Renewals officer', does: 'Works the lease renewals: emails tenants, reads their replies, moves each renewal on.', look: 'teal' },
  { key: 'documents', title: 'Documents officer', does: 'Watches licences, IDs and contracts, and warns before they expire.', look: 'amber' },
  { key: 'secretary', title: 'Secretary', does: 'Prepares email drafts for approval. Nothing goes out until it is approved.', look: 'rose' },
  { key: 'tenants', title: 'Tenant care', does: 'When a tenant writes without saying their building or unit, prepares a reply asking for it.', look: 'violet' },
  { key: 'records', title: 'Records clerk', does: 'Copies new documents from saifsys onto the Shelf.', look: 'slate' },
  { key: 'accounts', title: 'Accounts clerk', does: 'Opens the month\'s recurring payments, so each one is waiting to be collected.', look: 'teal' },
];
export const GUARD = { key: 'guard', title: 'Night guard', does: 'On duty outside office hours and over lunch: whatever comes in then is handled by the guard.', look: 'slate' };

// Office hours, Dubai time, in minutes from midnight. Seven days a week.
export const HOURS = { start: 9 * 60, lunch: 13 * 60, back: 14 * 60, end: 18 * 60 };
const DUBAI = 4 * 3600; // UTC+4, no summer time
const minuteOf = (at) => Math.floor(((at + DUBAI) % 86400) / 60);
export const onDuty = (at) => { const m = minuteOf(at); return m >= HOURS.start && m < HOURS.end && !(m >= HOURS.lunch && m < HOURS.back); };

/** A Dubai day's start and end, as epoch seconds. */
export function dayBounds(date) {
  const [y, m, d] = date.split('-').map(Number);
  const from = Date.UTC(y, m - 1, d) / 1000 - DUBAI;
  return [from, from + 86400];
}
const cut = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * Everything the employees did on one Dubai day, oldest first:
 * { at, who, text, forYou } — forYou when it left something waiting on the master.
 */
export async function dayWork(date) {
  const [from, to] = dayBounds(date);
  const out = [];
  const add = (who, at, text, forYou = false) => { if (at) out.push({ at: Number(at), who, text: cut(text), forYou }); };

  for (const r of await db.prepare(`SELECT COALESCE(at, created_at) AS at, status, subject, from_name, from_addr, route_to FROM mail_log
      WHERE kind = 'in' AND COALESCE(at, created_at) >= ? AND COALESCE(at, created_at) < ?`).all(from, to)) {
    const who = r.from_name || r.from_addr || 'someone';
    add('mail', r.at, r.status === 'forwarded' || r.status === 'direct'
      ? `Passed "${cut(r.subject, 40)}" from ${who} to ${r.route_to || 'its person'}`
      : `Read "${cut(r.subject, 40)}" from ${who}: nothing to pass on`);
  }

  // Only what the renewals job did by itself; a person's own steps are theirs, not the officer's.
  for (const r of await db.prepare(`SELECT at, kind, title FROM lease_renewal_events
      WHERE user_id IS NULL AND at >= ? AND at < ?`).all(from, to)) {
    add('renewals', r.at, r.kind === 'in' ? `Read a tenant's reply: ${r.title}` : r.title);
  }

  for (const r of await db.prepare(`SELECT a.sent_at AS at, a.step, COALESCE(d.title, d.name) AS title FROM document_alerts a
      JOIN documents d ON d.id = a.document_id JOIN users u ON u.id = d.user_id
      WHERE NOT u.external AND a.sent_at >= ? AND a.sent_at < ?`).all(from, to)) {
    const step = r.step === 'expired' ? 'has expired' : r.step === 'confirm' ? 'asked to confirm the renewal'
      : r.step.startsWith('overdue') ? 'is overdue for renewal' : /^d(\d+)$/.test(r.step) ? `expires in ${r.step.slice(1)} days` : r.step;
    add('documents', r.at, `Warned: ${cut(r.title, 45)} ${step}`);
  }

  for (const r of await db.prepare(`SELECT e.created_at AS at, e.subject, e.status FROM email_drafts e JOIN users u ON u.id = e.user_id
      WHERE NOT u.external AND e.agent_id IS NOT NULL AND e.created_at >= ? AND e.created_at < ?`).all(from, to)) {
    add('secretary', r.at, `Drafted "${cut(r.subject, 50)}" for approval`, r.status === 'pending');
  }

  for (const r of await db.prepare(`SELECT created_at AS at, from_name, from_addr, status FROM tenant_asks
      WHERE created_at >= ? AND created_at < ?`).all(from, to)) {
    add('tenants', r.at, `Prepared a reply asking ${r.from_name || r.from_addr} for their building and unit`, r.status === 'pending');
  }

  for (const r of await db.prepare(`SELECT l.synced_at AS at, COALESCE(d.title, d.name) AS title FROM saifsys_doc_links l
      JOIN documents d ON d.id = l.document_id WHERE l.synced_at >= ? AND l.synced_at < ?`).all(from, to)) {
    add('records', r.at, `Filed "${cut(r.title, 50)}" from saifsys onto the Shelf`);
  }

  for (const r of await db.prepare(`SELECT at, title, building, unit, month FROM recurring_activity
      WHERE user_id IS NULL AND action = 'payment_created' AND at >= ? AND at < ?`).all(from, to)) {
    const month = /^\d{4}-\d{2}$/.test(r.month || '') ? new Date(`${r.month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }) : 'the month';
    add('accounts', r.at, `Opened ${month}'s payment: ${[r.title, r.building, r.unit].filter(Boolean).join(', ')}`);
  }

  // The Autonomous Agents: each its own employee.
  for (const r of await db.prepare(`SELECT c.checked_at AS at, c.type_id, c.gaps, c.note_state, t.writer FROM report_checks c
      JOIN report_types t ON t.id = c.type_id WHERE c.checked_at >= ? AND c.checked_at < ?`).all(from, to)) {
    const n = (r.gaps || []).length;
    add(`agent-${r.type_id}`, r.at, `Checked ${r.writer ? `${r.writer}'s` : 'a'} report: ${n ? `${n} things missing` : 'complete'}`, r.note_state === 'waiting');
  }
  for (const r of await db.prepare(`SELECT ran_at AS at, type_id, headline, nothing_new, error, findings FROM report_agent_runs
      WHERE ran_at >= ? AND ran_at < ?`).all(from, to)) {
    add(`agent-${r.type_id}`, r.at, r.error ? 'Tried its round, but it failed' : r.nothing_new ? 'Did its round: nothing new' : r.headline || `Found ${(r.findings || []).length} things`,
      !r.error && !r.nothing_new);
  }

  out.sort((a, b) => a.at - b.at);
  // Outside office hours the guard is the one at work: the job keeps its own name in brackets.
  return out.map((w) => (onDuty(w.at) ? w : { ...w, for: w.who, who: 'guard' }));
}

/** The people on the floor: the fixed staff, one per Autonomous Agent, and the guard. */
export async function staff() {
  const agents = await db.prepare(`SELECT id, name, writer, kind, brief, active FROM report_types ORDER BY id`).all();
  return [
    ...STAFF,
    ...agents.map((t) => ({
      key: `agent-${t.id}`, title: t.name, agent: true, look: 'violet',
      does: t.kind === 'watch' ? t.brief : `Checks ${t.writer ? `${t.writer}'s` : 'the'} daily reports and lists what is missing.`,
      off: !t.active,
    })),
    GUARD,
  ];
}

export const officeRoutes = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

officeRoutes.get('/', wrap(async (req, res) => {
  const today = dubaiDate();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) && req.query.date <= today ? req.query.date : today;
  res.json({ date, today, hours: HOURS, staff: await staff(), work: await dayWork(date) });
}));
