import { Router } from 'express';
import { db, tx } from './db.js';
import { describeWhen, EVENTS } from './myAgentRules.js';
import {
  USES, cleanRule, insertAgent, getAgent, listAgents, updateAgent, addRule, updateRule, deleteRule, mayHaveAgents, enabled,
} from './myAgents.js';

// My agents in chat: "Create an agent called Renewal Officer", "Renewal Officer, also email
// leasing@… every Sunday", "Pause the Sunday email", "What did the Renewal Officer do today?".
//
// Making or changing an agent is a card: Reem turns the person's words into the agent or the
// change, it shows on a card with every box editable, and nothing is saved until they tap Save
// (my_agent_proposals). Reading what an agent did is open to the chat.

const WHEN_SCHEMA = {
  type: 'object',
  description: 'WHEN, as data. Dubai time. ' +
    'type "once": at "YYYY-MM-DDTHH:MM". ' +
    'type "repeat": every "day" | "week" | "month" | "hours"; time "HH:MM" (not for hours); weekdays [0-6, 0 = Sunday] for week; day 1-31 for month; hours N for hours; optional from / until "YYYY-MM-DD" for a range. ' +
    `type "event": event one of ${Object.entries(EVENTS).map(([k, v]) => `"${k}" (${v})`).join(', ')}. ` +
    'duty: true to keep it to duty hours (08:00-18:00, Monday to Saturday). ' +
    '"When nothing happens" (no reply in 5 days, no update by 18:30) is a repeat at the time to check, whose what says what to look for.',
  properties: {
    type: { type: 'string', enum: ['once', 'repeat', 'event'] },
    at: { type: 'string' }, every: { type: 'string', enum: ['day', 'week', 'month', 'hours'] }, time: { type: 'string' },
    weekdays: { type: 'array', items: { type: 'integer' } }, day: { type: 'integer' }, hours: { type: 'integer' },
    from: { type: 'string' }, until: { type: 'string' }, event: { type: 'string' }, duty: { type: 'boolean' },
  },
  required: ['type'],
};
const RULE_SCHEMA = {
  type: 'object',
  properties: {
    when: WHEN_SCHEMA,
    what: { type: 'string', description: 'What to do, in the person\'s own words, complete enough to do alone: who to email (the address), what to check, what counts.' },
    mode: { type: 'string', enum: ['ask', 'auto'], description: '"auto" = do it by itself (emails are sent), "ask" = prepare it for the owner\'s OK. Leave out to use the agent\'s own setting. An email to a tenant starts as "ask" unless they said otherwise.' },
    writes: { type: 'boolean', description: 'true when it writes an email, a letter or a report (uses the stronger model).' },
  },
  required: ['when', 'what'],
};
const USES_SCHEMA = { type: 'array', items: { type: 'string', enum: Object.keys(USES) }, description: `What it may use: ${Object.entries(USES).map(([k, u]) => `${k} (${u.label})`).join(', ')}.` };

const TOOLS = [
  {
    name: 'my_agents_list',
    description: "The person's own proactive agents (My agents, not the chat agents): each one's job, rules with their next run, what it is doing, cost this month. " +
      'Use it before changing one, and for "what agents do I have".',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'my_agent_activity',
    description: 'What one of their agents did: its runs (when, why, what it found and did), and its notebook page titles. For "what did the Renewal Officer do today?" or "how is it going?".',
    input_schema: { type: 'object', properties: { agent_id: { type: 'integer' }, days: { type: 'integer', description: 'How many days back. Default 1.' } }, required: ['agent_id'] },
  },
  {
    name: 'propose_my_agent',
    description: 'Get a new proactive agent ready on a card for the person to check and Save. Ask first, one short question at a time, only for what is missing: ' +
      'its job, what it may use, what is urgent, its first rules (when + what, with any email address). Nothing is made until they tap Save.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' }, job: { type: 'string' }, uses: USES_SCHEMA,
        urgent: { type: 'string', description: 'What counts as urgent, in plain words.' },
        act_mode: { type: 'string', enum: ['ask', 'auto'], description: 'Default for its rules. "ask" unless they said it may act by itself.' },
        budget_usd: { type: 'number', description: 'Monthly limit in dollars. Default 20.' },
        rules: { type: 'array', items: RULE_SCHEMA },
      },
      required: ['name', 'job', 'uses', 'rules'],
    },
  },
  {
    name: 'propose_my_agent_change',
    description: 'Get a change to one of their agents ready on a card for Save: new fields, rules to add, rules to change or pause (by id from my_agents_list), rules to remove. ' +
      'Pausing the whole agent is set.paused. Nothing changes until they tap Save.',
    input_schema: {
      type: 'object',
      properties: {
        agent_id: { type: 'integer' },
        set: { type: 'object', properties: { name: { type: 'string' }, job: { type: 'string' }, uses: USES_SCHEMA, urgent: { type: 'string' }, act_mode: { type: 'string', enum: ['ask', 'auto'] }, budget_usd: { type: 'number' }, paused: { type: 'boolean' } } },
        add_rules: { type: 'array', items: RULE_SCHEMA },
        change_rules: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, when: WHEN_SCHEMA, what: { type: 'string' }, mode: { type: 'string', enum: ['ask', 'auto'] }, writes: { type: 'boolean' }, paused: { type: 'boolean' } }, required: ['id'] } },
        remove_rules: { type: 'array', items: { type: 'integer' } },
      },
      required: ['agent_id'],
    },
  },
];

const STATUS = { my_agents_list: 'Looking at your agents…', my_agent_activity: 'Reading what it did…', propose_my_agent: 'Getting the agent ready…', propose_my_agent_change: 'Getting the change ready…' };

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const withWords = (r) => ({ ...r, when_text: describeWhen(r.when) });

/** A new agent, checked as Save would check it, so a mistake comes back to the chat and not to the card. */
function cleanNew(input) {
  const rules = (Array.isArray(input.rules) ? input.rules : []).slice(0, 30).map((r) => cleanRule(r));
  const uses = [...new Set((input.uses || []).filter((u) => USES[u]))];
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw bad('An agent needs a name');
  return { name, job: String(input.job || '').trim().slice(0, 2000), uses, urgent: String(input.urgent || '').trim().slice(0, 1000),
    act_mode: input.act_mode === 'auto' ? 'auto' : 'ask', budget_usd: Number(input.budget_usd) > 0 ? Number(input.budget_usd) : 20, rules };
}

async function cleanChange(user, input) {
  const a = await getAgent(user.id, input.agent_id);
  if (!a) throw bad(`There is no agent #${input.agent_id} of theirs. Call my_agents_list.`);
  const ids = new Set(a.rules.map((r) => r.id));
  for (const r of [...(input.change_rules || []), ...(input.remove_rules || []).map((id) => ({ id }))]) {
    if (!ids.has(Number(r.id))) throw bad(`Rule #${r.id} is not one of ${a.name}'s. Call my_agents_list for the ids.`);
  }
  const change = (input.change_rules || []).map((c) => {
    const old = a.rules.find((r) => r.id === Number(c.id));
    const r = cleanRule({ when: c.when ?? old.when, what: c.what ?? old.what, mode: c.mode !== undefined ? c.mode : old.mode, writes: c.writes ?? old.writes });
    return { id: old.id, ...r, paused: c.paused !== undefined ? !!c.paused : old.paused, before: withWords(old) };
  });
  const set = Object.fromEntries(Object.entries(input.set || {}).filter(([k, v]) => v !== undefined && ['name', 'job', 'uses', 'urgent', 'act_mode', 'budget_usd', 'paused'].includes(k)));
  if (set.uses) set.uses = [...new Set(set.uses.filter((u) => USES[u]))];
  return {
    agent_id: a.id, agent_name: a.name, set,
    add_rules: (input.add_rules || []).slice(0, 20).map((r) => cleanRule(r)),
    change_rules: change,
    remove_rules: (input.remove_rules || []).map((id) => withWords(a.rules.find((r) => r.id === Number(id)))),
  };
}

/** The card's data with the words for each WHEN, for the screen. */
function proposalOut(p) {
  if (!p) return null;
  const d = p.data || {};
  const words = (rs) => (rs || []).map((r) => ({ ...r, when_text: describeWhen(r.when) }));
  return {
    id: p.id, kind: p.kind, status: p.status, agent_id: p.agent_id, conversation_id: p.conversation_id,
    data: p.kind === 'agent' ? { ...d, rules: words(d.rules) } : { ...d, add_rules: words(d.add_rules), change_rules: words(d.change_rules) },
    uses: Object.entries(USES).map(([key, u]) => ({ key, label: u.label })),
  };
}

async function propose(user, conversationId, kind, data) {
  const { id } = await db.prepare(`INSERT INTO my_agent_proposals (user_id, conversation_id, agent_id, kind, data) VALUES (?, ?, ?, ?, ?::jsonb) RETURNING id`)
    .run(user.id, conversationId || null, kind === 'change' ? data.agent_id : null, kind, JSON.stringify(data));
  return proposalOut(await db.prepare('SELECT * FROM my_agent_proposals WHERE id = ?').get(id));
}

/**
 * Save from the card, with whatever the person edited on it. An edited card is checked again,
 * as the chat's was. Returns the card and the agent.
 */
export async function saveProposal(user, id, edited = null) {
  const p = await db.prepare('SELECT * FROM my_agent_proposals WHERE id = ? AND user_id = ?').get(Number(id) || 0, user.id);
  if (!p) throw bad('Not found', 404);
  if (p.status !== 'pending') throw bad(`This card is already ${p.status}`, 409);
  const data = edited ? { ...p.data, ...edited } : p.data;
  let agent;
  await tx(async () => {
    if (p.kind === 'agent') {
      const a = cleanNew(data);
      agent = await insertAgent(user.id, a, a.rules);
    } else {
      const c = await cleanChange(user, { ...data, remove_rules: (data.remove_rules || []).map((r) => r.id ?? r) });
      if (Object.keys(c.set).length) await updateAgent(user.id, c.agent_id, c.set);
      for (const r of c.change_rules) await updateRule(user.id, c.agent_id, r.id, r);
      for (const r of c.remove_rules) await deleteRule(user.id, c.agent_id, r.id);
      for (const r of c.add_rules) await addRule(user.id, c.agent_id, r);
      agent = await getAgent(user.id, c.agent_id);
    }
    await db.prepare(`UPDATE my_agent_proposals SET status = 'saved', data = ?::jsonb, agent_id = ? WHERE id = ?`).run(JSON.stringify(data), agent.id, p.id);
  });
  return { proposal: proposalOut(await db.prepare('SELECT * FROM my_agent_proposals WHERE id = ?').get(p.id)), agent };
}

export async function cancelProposal(user, id) {
  const { changes } = await db.prepare(`UPDATE my_agent_proposals SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'`).run(Number(id) || 0, user.id);
  if (!changes) throw bad('This card is already decided', 409);
  return proposalOut(await db.prepare('SELECT * FROM my_agent_proposals WHERE id = ?').get(Number(id)));
}

async function activity(user, agentId, days = 1) {
  const a = await getAgent(user.id, agentId);
  if (!a) throw bad(`There is no agent #${agentId} of theirs. Call my_agents_list.`);
  const since = Math.floor(Date.now() / 1000) - Math.min(Math.max(Number(days) || 1, 1), 31) * 86400;
  const runs = await db.prepare(`SELECT ran_at, trigger, headline, findings, actions, nothing_new, error FROM my_agent_runs
    WHERE agent_id = ? AND ran_at >= ? ORDER BY id DESC LIMIT 40`).all(a.id, since);
  const notes = await db.prepare('SELECT key, title, updated_at FROM my_agent_notes WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 40').all(a.id);
  return JSON.stringify({
    agent: { name: a.name, state: a.state, doing: a.doing, paused: a.paused },
    runs: runs.map((r) => ({ at: new Date(Number(r.ran_at) * 1000 + 4 * 3600_000).toISOString().slice(0, 16).replace('T', ' '), why: r.trigger,
      headline: r.headline, findings: r.findings, did: r.actions, nothing_new: r.nothing_new, error: r.error })),
    notebook: notes.map((n) => `${n.key}: ${n.title}`),
  });
}

/** The chat's tools for a person's own agents: only with the My agents module, never for someone external. */
export async function myAgentKit(user, ctx = {}) {
  if (!(await mayHaveAgents(user))) return null;
  return {
    definitions: TOOLS,
    status: (name) => STATUS[name] || null,
    run: async (block) => {
      const input = block.input || {};
      try {
        let content;
        if (block.name === 'my_agents_list') {
          const list = await listAgents(user.id);
          content = list.length ? JSON.stringify({
            on: await enabled(),
            agents: list.map((a) => ({ id: a.id, name: a.name, job: a.job, uses: a.uses, urgent: a.urgent, act_mode: a.act_mode, paused: a.paused, state: a.state, doing: a.doing,
              budget_usd: a.budget_usd, cost_this_month: a.cost, last_run: a.last_run,
              rules: a.rules.map((r) => ({ id: r.id, when: r.when_text, what: r.what, mode: r.mode || a.act_mode, paused: r.paused })) })),
          }) : 'They have no agents yet.';
        } else if (block.name === 'my_agent_activity') {
          content = await activity(user, input.agent_id, input.days);
        } else if (block.name === 'propose_my_agent') {
          const p = await propose(user, ctx.conversationId, 'agent', cleanNew(input));
          ctx.onCard?.(p);
          content = `Ready on card #${p.id}. It is NOT made yet: tell them to check it and tap Save. Never say it is made.`;
        } else if (block.name === 'propose_my_agent_change') {
          const p = await propose(user, ctx.conversationId, 'change', await cleanChange(user, input));
          ctx.onCard?.(p);
          content = `Ready on card #${p.id}. Nothing has changed yet: tell them to tap Save. Never say it is done.`;
        } else throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}

// ---------- the cards' routes (behind the My agents module) ----------

export const myAgentProposalRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
myAgentProposalRoutes.get('/', wrap(async (req, res) => {
  const rows = await db.prepare('SELECT * FROM my_agent_proposals WHERE user_id = ? AND conversation_id = ? ORDER BY id').all(req.user.id, Number(req.query.conversation) || 0);
  res.json(rows.map(proposalOut));
}));
myAgentProposalRoutes.post('/:id/save', wrap(async (req, res) => res.json(await saveProposal(req.user, req.params.id, req.body?.data || null))));
myAgentProposalRoutes.post('/:id/cancel', wrap(async (req, res) => res.json(await cancelProposal(req.user, req.params.id))));
