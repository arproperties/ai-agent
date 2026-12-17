import { db } from './db.js';
import { dubaiDate } from './saifsys/client.js';

// What a person's own agent may do with lease renewals (server/myAgents.js): read them, and write
// its summary on a renewal's card. Nothing here emails a tenant or changes a renewal: those stay
// with the renewals page, where a person taps Send. Given only to an agent whose maker has the
// Lease renewals module, so it never sees more than they do.
//
// The summary is the Renewal Officer's answer to "how did we calculate this?": the story so far,
// the figures, the next step, and whether it needs a person. It shows on the card for everyone
// who works the renewals page.

const OPEN = ['draft', 'scheduled', 'offer_sent', 'negotiating', 'agreed', 'papers_ok', 'notice'];
const money = (n) => (n == null ? null : Number(n));
const when = (secs) => (secs ? `${dubaiDate(Number(secs) * 1000)}` : null);
const daysLeft = (end, now) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${dubaiDate(now)}T00:00:00Z`)) / 86400_000);

/** Every open renewal, short, with when the owner last opened it and the agent's summary. */
export async function listRenewals(ownerId, { now = Date.now(), needsYouOnly = false } = {}) {
  const rows = await db.prepare(`SELECT r.id, r.lease, r.end_date, r.status, r.waiting, r.offer, r.agreed, r.tenant_offer, r.rera_pct, r.dispute,
      r.last_in_at, r.last_out_at, r.reminders, r.error,
      (SELECT max(e.at) FROM lease_renewal_events e WHERE e.renewal_id = r.id) AS last_event_at,
      (SELECT e.title FROM lease_renewal_events e WHERE e.renewal_id = r.id ORDER BY e.id DESC LIMIT 1) AS last_event,
      s.seen_at, n.summary, n.needs_you, n.updated_at AS summary_at
    FROM lease_renewals r
    LEFT JOIN lease_renewal_seen s ON s.renewal_id = r.id AND s.user_id = ?
    LEFT JOIN renewal_agent_notes n ON n.renewal_id = r.id
    WHERE r.status = ANY(?::text[]) ORDER BY r.end_date, r.id`).all(ownerId, OPEN);
  const list = rows.map((r) => ({
    id: r.id, building: r.lease?.building, unit: r.lease?.unit, tenant: r.lease?.tenant,
    end_date: r.end_date, days_left: daysLeft(r.end_date, now), status: r.status, waiting: r.waiting,
    current_rent: money(r.lease?.annual_rent), offer: money(r.offer), agreed: money(r.agreed), tenant_offer: money(r.tenant_offer),
    rera_pct: money(r.rera_pct), dispute: r.dispute || null, error: r.error || null, reminders_sent: r.reminders,
    tenant_last_wrote: when(r.last_in_at), we_last_wrote: when(r.last_out_at),
    last_event: r.last_event ? `${r.last_event} (${when(r.last_event_at)})` : null,
    // Changed since the agent's maker last opened it: the renewals page's "Changed" mark.
    changed_since_owner_looked: !r.seen_at || Number(r.last_event_at || 0) > Number(r.seen_at),
    your_summary: r.summary ? { text: r.summary, needs_you: r.needs_you, written: when(r.summary_at) } : null,
  }));
  return needsYouOnly ? list.filter((r) => r.waiting || r.dispute || r.error) : list;
}

/** One renewal: its figures and its timeline (newest last), for the agent to read. */
export async function readRenewal(id) {
  const r = await db.prepare('SELECT * FROM lease_renewals WHERE id = ?').get(Number(id) || 0);
  if (!r) throw new Error(`There is no renewal #${id}`);
  const events = await db.prepare(`SELECT kind, title, body, subject, status, at FROM lease_renewal_events
    WHERE renewal_id = ? ORDER BY id DESC LIMIT 25`).all(r.id);
  const note = await db.prepare('SELECT summary, needs_you, updated_at FROM renewal_agent_notes WHERE renewal_id = ?').get(r.id);
  return {
    id: r.id, lease: { building: r.lease?.building, unit: r.lease?.unit, tenant: r.lease?.tenant, email: r.lease?.email, start_date: r.lease?.start_date,
      end_date: r.end_date, current_rent: money(r.lease?.annual_rent), cheques: r.lease?.cheques },
    status: r.status, waiting: r.waiting, offer: money(r.offer), cheques: r.cheques, agreed: money(r.agreed), tenant_offer: money(r.tenant_offer),
    rera_pct: money(r.rera_pct), rent_source: r.rent_source, quote: r.quote, dispute: r.dispute, error: r.error,
    timeline: events.reverse().map((e) => ({ kind: e.kind, title: e.title, when: when(e.at), status: e.status,
      text: String(e.body || '').replace(/\s+/g, ' ').trim().slice(0, 1200) || null })),
    your_summary: note ? { text: note.summary, needs_you: note.needs_you, written: when(note.updated_at) } : null,
  };
}

/** The agent's summary on a renewal card. One per renewal: the newest replaces the last. */
export async function writeSummary(agentId, renewalId, summary, needsYou) {
  const text = String(summary || '').trim().slice(0, 1500);
  if (!text) throw new Error('The summary is empty');
  const r = await db.prepare('SELECT id FROM lease_renewals WHERE id = ?').get(Number(renewalId) || 0);
  if (!r) throw new Error(`There is no renewal #${renewalId}`);
  await db.prepare(`INSERT INTO renewal_agent_notes (renewal_id, agent_id, summary, needs_you, updated_at)
    VALUES (?, ?, ?, ?, extract(epoch from now())::bigint)
    ON CONFLICT (renewal_id) DO UPDATE SET agent_id = EXCLUDED.agent_id, summary = EXCLUDED.summary,
      needs_you = EXCLUDED.needs_you, updated_at = EXCLUDED.updated_at`).run(r.id, agentId, text, !!needsYou);
  return r.id;
}

/** A person opened a renewal: what changed before now is no longer new to them. */
export const markSeen = (userId, renewalId, at = Math.floor(Date.now() / 1000)) => db.prepare(`INSERT INTO lease_renewal_seen (user_id, renewal_id, seen_at)
  VALUES (?, ?, ?) ON CONFLICT (user_id, renewal_id) DO UPDATE SET seen_at = EXCLUDED.seen_at`).run(userId, Number(renewalId) || 0, at);

/**
 * For the renewals list: per renewal id, whether it changed since this person last opened it, and
 * the agent's summary. A renewal they never opened counts as changed only if something happened
 * on it in the last 14 days, so the first day does not mark every card.
 */
export async function cardExtras(userId, ids, now = Date.now()) {
  if (!ids.length) return new Map();
  const rows = await db.prepare(`SELECT r.id,
      (SELECT max(e.at) FROM lease_renewal_events e WHERE e.renewal_id = r.id) AS last_event_at,
      s.seen_at, n.summary, n.needs_you, n.updated_at AS summary_at, a.name AS agent_name, u.name AS owner_name
    FROM lease_renewals r
    LEFT JOIN lease_renewal_seen s ON s.renewal_id = r.id AND s.user_id = ?
    LEFT JOIN renewal_agent_notes n ON n.renewal_id = r.id
    LEFT JOIN my_agents a ON a.id = n.agent_id
    LEFT JOIN users u ON u.id = a.user_id
    WHERE r.id = ANY(?::int[])`).all(userId, ids);
  const recent = Math.floor(now / 1000) - 14 * 86400;
  return new Map(rows.map((r) => {
    const last = Number(r.last_event_at || 0);
    const changed = r.seen_at ? last > Number(r.seen_at) : last > recent;
    return [r.id, {
      changed,
      agent_note: r.summary ? { text: r.summary, needs_you: r.needs_you, at: Number(r.summary_at), by: r.agent_name || 'Agent', owner: r.owner_name || null } : null,
    }];
  }));
}

/** What changed on renewals since a moment: for event rules. */
export async function renewalEventsSince(since, { repliesOnly = false } = {}) {
  return db.prepare(`SELECT e.id, e.renewal_id, e.kind, e.title, e.at, r.lease->>'building' AS building, r.lease->>'unit' AS unit, r.lease->>'tenant' AS tenant
    FROM lease_renewal_events e JOIN lease_renewals r ON r.id = e.renewal_id
    WHERE e.at > ? AND (?::boolean IS FALSE OR e.kind = 'in') AND e.kind IN ('in', 'out', 'step', 'papers')
    ORDER BY e.id LIMIT 40`).all(since, repliesOnly);
}

const TOOLS = [
  {
    name: 'list_renewals',
    description: 'Every open lease renewal: unit, tenant, end date and days left, status, what it waits for, the figures, ' +
      'when the tenant and we last wrote, the newest event, whether it changed since your owner last opened it, and the summary you last wrote on it.',
    input_schema: { type: 'object', properties: { needs_you_only: { type: 'boolean', description: 'Only those waiting on a person, disputed or with a problem.' } } },
  },
  {
    name: 'read_renewal',
    description: 'One renewal in full: the lease, the offer and how it was worked out, what was agreed, and the timeline of emails and steps.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
  },
  {
    name: 'write_renewal_summary',
    description: 'Write (or replace) your summary on a renewal card, which the renewals team reads. Short and plain: the story so far in one or two lines, ' +
      'the calculation with the real figures (e.g. "50,000 + RERA 4% = 52,000, 4 cheques"), and the next step. Only figures you read with read_renewal or list_renewals; never invent one. ' +
      'needs_you: true when a person has to act. Write one only when something changed since your last summary on it.',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'integer' }, summary: { type: 'string' }, needs_you: { type: 'boolean' } },
      required: ['id', 'summary', 'needs_you'],
    },
  },
];

/** The renewal tools for one agent. onSummary is told of each summary written, for the run's record. */
export function renewalAgentKit(agent, owner, { onSummary } = {}) {
  return {
    definitions: TOOLS,
    run: async (block) => {
      const input = block.input || {};
      try {
        let content;
        if (block.name === 'list_renewals') {
          const list = await listRenewals(owner.id, { needsYouOnly: !!input.needs_you_only });
          content = list.length ? JSON.stringify(list) : 'There are no open renewals.';
        } else if (block.name === 'read_renewal') {
          content = JSON.stringify(await readRenewal(input.id));
        } else if (block.name === 'write_renewal_summary') {
          const id = await writeSummary(agent.id, input.id, input.summary, input.needs_you);
          onSummary?.({ renewal_id: id, needs_you: !!input.needs_you });
          content = `Written on renewal #${id}'s card.`;
        } else throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}
