import { Router } from 'express';
import { db, tx } from './db.js';
import { claude } from './ai.js';
import { looseJson } from './files.js';
import { billAs } from './billing.js';
import { sendPush } from './push.js';
import { isMaster, isExternal } from './access.js';
import { userModules } from './modules.js';
import { FAST_MODEL, ADVISOR_MODEL } from './config.js';
import { dubaiDate, dubaiHour } from './saifsys/client.js';
import { kitsFor } from './agentRuns.js';
import { todoKit } from './todos.js';
import { shelfKit } from './shelf.js';
import { imapAccount, recentInbox } from './imap.js';
import { createDraft, decideDraft, getDraft, draftOut } from './drafts.js';
import { kick } from './outbox.js';
import { cleanWhen, nextAt, describeWhen, inDuty } from './myAgentRules.js';
import { renewalAgentKit, renewalEventsSince } from './myAgentRenewals.js';

// My agents: each person's own proactive agents (plan: docs/superpowers/specs/2026-12-17-proactive-agents-design.md).
//
// A person makes one from chat ("Create an agent called Renewal Officer"), or from the My agents
// page. It has a job in plain words, what it may use (renewals, email, saifsys, leases, Shelf,
// to-dos), what counts as urgent, and rules: WHEN (a time, a repeat, or something happening,
// server/myAgentRules.js) + WHAT (plain words). It works on the server whether anyone is logged
// in or not, keeps a notebook so it never starts from scratch, and buzzes its maker when there
// is something.
//
// Kept apart from everything else called an agent: the master's chat agents (agents table) and
// Autonomous Agents (reportChecks.js, agentRuns.js) are not touched, and a person's agents are
// seen only by that person. An agent never sees more than its maker: every tool is built for the
// maker, with the maker's modules.
//
// What it may do on its own is narrow on purpose. It reads; it writes its notebook, its summary on
// a renewal card, its maker's to-dos; it buzzes its maker. An email is a draft in its maker's own
// mailbox, which waits for their OK unless the rule says "do it by itself" - and off production it
// always waits. It never emails a tenant through the renewals page.
//
// Cost: plain code decides whether a rule is due or anything happened; the AI is called only
// then. Routine runs use the fast model, rules that write emails or reports the stronger one. Each
// run is billed to the maker, noted against the agent, and an agent that reaches its monthly
// budget stops until the 1st and tells its maker once.

export const USES = {
  renewals: { label: 'Lease renewals', module: 'renewals' },
  email: { label: 'My email' },
  saifsys: { label: 'saifsys' },
  leases: { label: 'saifsys leases' },
  shelf: { label: 'My Shelf', module: 'shelf' },
  todos: { label: 'My to-dos' },
};
const READ_SOURCES = ['email', 'saifsys', 'leases']; // the reading kits agentRuns.js builds
const MAX_ROUNDS = 10;
const MAX_TOOL_TEXT = 12_000;
const EVENT_EVERY = 5 * 60; // an event rule looks every 5 minutes
const TICK_MS = 60_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const nowSecs = (now = Date.now()) => Math.floor(now / 1000);
const line = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const block = (s, n) => String(s ?? '').trim().slice(0, n);
// Off production nothing goes out by itself, like the other timers (LOCAL_SENDING=on to test sending).
const sendingHere = () => process.env.NODE_ENV === 'production' || process.env.LOCAL_SENDING === 'on';

// ---------- the switch ----------

export async function enabled() {
  const r = await db.prepare('SELECT enabled FROM my_agent_settings WHERE id = 1').get();
  return r ? !!r.enabled : true;
}
export async function setEnabled(on) {
  await db.prepare(`INSERT INTO my_agent_settings (id, enabled) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled`).run(!!on);
  return !!on;
}

/** Whether this person may have agents: the module, and never someone external. */
export async function mayHaveAgents(user) {
  if (!user || user.disabled || isExternal(user)) return false;
  return (await userModules(user)).includes('my_agents');
}

// ---------- agents and rules ----------

function cleanAgent(input = {}, old = {}) {
  const pick = (k) => (input[k] !== undefined ? input[k] : old[k]);
  const name = line(pick('name'), 60);
  if (!name) throw bad('An agent needs a name');
  const uses = [...new Set((Array.isArray(pick('uses')) ? pick('uses') : []).filter((u) => USES[u]))];
  const budget = Number(pick('budget_usd') ?? 20);
  if (!(budget >= 1 && budget <= 500)) throw bad('The monthly budget is 1 to 500 dollars');
  return {
    name,
    job: block(pick('job'), 2000),
    uses,
    urgent: block(pick('urgent'), 1000),
    act_mode: pick('act_mode') === 'auto' ? 'auto' : 'ask',
    budget_usd: Math.round(budget * 100) / 100,
  };
}

/** A rule, checked: WHEN, WHAT, and how freely it acts. */
export function cleanRule(input = {}, old = {}) {
  const when = cleanWhen(input.when ?? old.when_spec);
  const what = block(input.what ?? old.what, 1500);
  if (what.length < 3) throw bad('A rule needs to say what to do');
  const mode = input.mode !== undefined ? input.mode : old.mode;
  return { when, what, mode: mode === 'auto' || mode === 'ask' ? mode : null, writes: !!(input.writes ?? old.writes) };
}

async function insertRule(agentId, rule, now = Date.now()) {
  const t = nowSecs(now);
  const { id } = await db.prepare(`INSERT INTO my_agent_rules (agent_id, when_spec, what, mode, writes, next_at, checked_at)
    VALUES (?, ?::jsonb, ?, ?, ?, ?, ?) RETURNING id`)
    .run(agentId, JSON.stringify(rule.when), rule.what, rule.mode, rule.writes,
      rule.when.type === 'event' ? null : nextAt(rule.when, t), rule.when.type === 'event' ? t : null);
  return id;
}

/** The agent and its rules, inside a transaction the caller holds (a card's Save). */
export async function insertAgent(userId, input, rules = [], now = Date.now()) {
  const a = cleanAgent(input);
  const clean = (Array.isArray(rules) ? rules : []).slice(0, 30).map((r) => cleanRule(r));
  const { id } = await db.prepare(`INSERT INTO my_agents (user_id, name, job, uses, urgent, act_mode, budget_usd)
    VALUES (?, ?, ?, ?::jsonb, ?, ?, ?) RETURNING id`).run(userId, a.name, a.job, JSON.stringify(a.uses), a.urgent, a.act_mode, a.budget_usd);
  for (const r of clean) await insertRule(id, r, now);
  return getAgent(userId, id);
}
export const createAgent = (userId, input, rules = [], now = Date.now()) => tx(() => insertAgent(userId, input, rules, now));

const ruleOut = (r) => r && ({
  id: r.id, when: r.when_spec, when_text: describeWhen(r.when_spec), what: r.what, mode: r.mode, writes: r.writes, paused: r.paused,
  next_at: r.next_at == null ? null : Number(r.next_at), last_at: r.last_at == null ? null : Number(r.last_at),
});

const agentOut = (a) => a && ({
  id: a.id, name: a.name, job: a.job, uses: a.uses || [], urgent: a.urgent, act_mode: a.act_mode, budget_usd: Number(a.budget_usd),
  paused: a.paused, over_budget: a.over_budget, state: a.paused ? 'paused' : a.state, doing: a.doing,
  created_at: Number(a.created_at), updated_at: Number(a.updated_at),
});

/** One of this person's agents, or null: nobody reaches another person's agent. */
export async function getAgent(userId, id) {
  const a = await db.prepare('SELECT * FROM my_agents WHERE id = ? AND user_id = ?').get(Number(id) || 0, userId);
  if (!a) return null;
  const rules = await db.prepare('SELECT * FROM my_agent_rules WHERE agent_id = ? ORDER BY id').all(a.id);
  return { ...agentOut(a), rules: rules.map(ruleOut) };
}

export async function listAgents(userId, now = Date.now()) {
  const rows = await db.prepare('SELECT * FROM my_agents WHERE user_id = ? ORDER BY id').all(userId);
  const out = [];
  for (const a of rows) {
    const rules = await db.prepare('SELECT * FROM my_agent_rules WHERE agent_id = ? ORDER BY id').all(a.id);
    const next = rules.filter((r) => !r.paused && r.next_at).map((r) => Number(r.next_at)).sort((x, y) => x - y)[0] || null;
    const last = await db.prepare('SELECT ran_at, headline FROM my_agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(a.id);
    out.push({ ...agentOut(a), rules: rules.map(ruleOut), next_at: next, last_run: last ? { at: Number(last.ran_at), headline: last.headline } : null, cost: await costThisMonth(a.id, now) });
  }
  return out;
}

export async function updateAgent(userId, id, input) {
  const old = await db.prepare('SELECT * FROM my_agents WHERE id = ? AND user_id = ?').get(Number(id) || 0, userId);
  if (!old) throw bad('Agent not found', 404);
  const a = cleanAgent(input, old);
  const paused = input.paused !== undefined ? !!input.paused : old.paused;
  // A higher budget lifts this month's pause at once.
  const over = a.budget_usd > Number(old.budget_usd) ? null : old.over_budget;
  await db.prepare(`UPDATE my_agents SET name = ?, job = ?, uses = ?::jsonb, urgent = ?, act_mode = ?, budget_usd = ?, paused = ?, over_budget = ?,
    updated_at = extract(epoch from now())::bigint WHERE id = ?`).run(a.name, a.job, JSON.stringify(a.uses), a.urgent, a.act_mode, a.budget_usd, paused, over, old.id);
  return getAgent(userId, old.id);
}

export async function deleteAgent(userId, id) {
  const { changes } = await db.prepare('DELETE FROM my_agents WHERE id = ? AND user_id = ?').run(Number(id) || 0, userId);
  return changes === 1;
}

async function ownRule(userId, agentId, ruleId) {
  const r = await db.prepare(`SELECT r.* FROM my_agent_rules r JOIN my_agents a ON a.id = r.agent_id
    WHERE r.id = ? AND r.agent_id = ? AND a.user_id = ?`).get(Number(ruleId) || 0, Number(agentId) || 0, userId);
  if (!r) throw bad('Rule not found', 404);
  return r;
}

export async function addRule(userId, agentId, input, now = Date.now()) {
  const a = await getAgent(userId, agentId);
  if (!a) throw bad('Agent not found', 404);
  if (a.rules.length >= 30) throw bad('An agent can have 30 rules');
  return insertRule(a.id, cleanRule(input), now);
}

export async function updateRule(userId, agentId, ruleId, input, now = Date.now()) {
  const old = await ownRule(userId, agentId, ruleId);
  const r = cleanRule(input, old);
  const paused = input.paused !== undefined ? !!input.paused : old.paused;
  const whenChanged = JSON.stringify(r.when) !== JSON.stringify(old.when_spec);
  const t = nowSecs(now);
  // A new time, or a rule woken from a pause, counts from now: what it missed while paused is not made up.
  const fresh = whenChanged || (old.paused && !paused);
  await db.prepare(`UPDATE my_agent_rules SET when_spec = ?::jsonb, what = ?, mode = ?, writes = ?, paused = ?, next_at = ?, checked_at = ? WHERE id = ?`)
    .run(JSON.stringify(r.when), r.what, r.mode, r.writes, paused,
      r.when.type === 'event' ? null : (fresh ? nextAt(r.when, t) : old.next_at),
      r.when.type === 'event' ? (fresh ? t : old.checked_at ?? t) : null, old.id);
  return ruleOut(await db.prepare('SELECT * FROM my_agent_rules WHERE id = ?').get(old.id));
}

export async function deleteRule(userId, agentId, ruleId) {
  const r = await ownRule(userId, agentId, ruleId);
  await db.prepare('DELETE FROM my_agent_rules WHERE id = ?').run(r.id);
  return true;
}

// ---------- notebook ----------

const keyOf = (k) => line(k, 80).toLowerCase().replace(/[^a-z0-9#:_ -]/g, '').replace(/\s+/g, '-') || null;

export async function writeNote(agentId, { key, title, body }) {
  const k = keyOf(key || title);
  if (!k) throw new Error('A notebook page needs a key or a title');
  const t = line(title || key, 120);
  await db.prepare(`INSERT INTO my_agent_notes (agent_id, key, title, body, updated_at) VALUES (?, ?, ?, ?, extract(epoch from now())::bigint)
    ON CONFLICT (agent_id, key) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, updated_at = EXCLUDED.updated_at`)
    .run(agentId, k, t, block(body, 6000));
  return k;
}
export const notesOf = (agentId) => db.prepare('SELECT id, key, title, body, updated_at FROM my_agent_notes WHERE agent_id = ? ORDER BY updated_at DESC, id DESC').all(agentId);

// ---------- cost ----------

export const costNote = (id) => `my agent ${id}`;
export async function costThisMonth(agentId, now = Date.now()) {
  const first = Math.floor(Date.parse(`${dubaiDate(now).slice(0, 7)}-01T00:00:00+04:00`) / 1000);
  const r = await db.prepare('SELECT coalesce(sum(usd), 0) usd FROM ai_costs WHERE note = ? AND at >= ?').get(costNote(Number(agentId) || 0), first);
  return Math.round(Number(r.usd) * 100) / 100;
}

// ---------- one run ----------

const SYSTEM = `You are one of a person's own proactive agents in Reem, the AI assistant of a property and construction company in Dubai.
You work alone on the server: nobody reads as you go. You are given your job, your rules, what counts as urgent, your notebook, and tools.

How to work:
- Do what the rule that woke you says, as your job describes it. Look things up with your tools; never guess a fact, a figure, a name or an address.
- Your notebook is your memory: one page per thing you handle (a renewal, a tenant, a project step). Read the page before you work on a thing,
  and write it back when something changed: the story so far, figures and how they were worked out, what was promised, the next step. Keep pages short.
- Only report what is new or still open since your last run. If nothing changed, say so and stop: do not repeat old news.
- Urgent things (as your job says) are findings with level "urgent"; your owner is buzzed at once.
- Emails: only to addresses your rules or your owner named, or that you read in a real email or record. Never add anyone to To or Cc on your own,
  and never the company's owner or a manager unless a rule says so. Sign as "<your name>, for <your owner's name>". Plain, short, polite.
- Write dates and times in Dubai time, e.g. "18 Dec 16:35". Money as AED with thousands separators.

When you are done, reply with ONLY JSON:
{"headline": "one line for a phone notification, at most 100 characters",
 "doing": "what you are doing or waiting on now, at most 80 characters, e.g. \\"Waiting for Ahmed's reply, unit 304\\"",
 "findings": [{"title": "at most 10 words", "detail": "one or two sentences", "level": "urgent" | "normal"}],
 "nothing_new": true or false}`;

const text = (res) => res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');

// As agentRuns.js: the newest tool answers are marked so the next round reads them from the cache.
function cacheMarked(convo) {
  const last = convo.at(-1);
  if (last?.role !== 'user' || !Array.isArray(last.content) || !last.content.length) return convo;
  const content = [...last.content];
  content[content.length - 1] = { ...content.at(-1), cache_control: { type: 'ephemeral' } };
  return [...convo.slice(0, -1), { ...last, content }];
}

const OWN_TOOLS = [
  {
    name: 'notebook_read',
    description: 'Read one page of your notebook in full, by its key (the index is in your instructions).',
    input_schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  },
  {
    name: 'notebook_write',
    description: 'Write or replace one page of your notebook. key: short and stable, e.g. "renewal-212" or "tenant-ahmed-304". The whole page: it replaces what was there.',
    input_schema: { type: 'object', properties: { key: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' } }, required: ['key', 'title', 'body'] },
  },
  {
    name: 'buzz_owner',
    description: "Buzz your owner's phone now with one short line. Only for something urgent that cannot wait for the end of your run.",
    input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];
const EMAIL_TOOL = {
  name: 'send_email',
  description: "Write an email from your owner's own mailbox. Depending on your rule it is sent, or waits for your owner's OK; the result says which. " +
    'Plain text body; rows with "|" between cells become a table.',
  input_schema: {
    type: 'object',
    properties: {
      to: { type: 'array', items: { type: 'string' } },
      cc: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' },
      body: { type: 'string' },
    },
    required: ['to', 'subject', 'body'],
  },
};

/** What woke the agent, in words for the prompt. */
function triggerText(rule, events) {
  if (!rule) return 'Your owner asked you to work now. Do your job as your rules describe, for whatever is due.';
  const lines = [`The rule that woke you: ${describeWhen(rule.when_spec)} → ${rule.what}`];
  if (events?.length) lines.push(`What happened:\n${events.map((e) => `- ${e}`).join('\n')}`);
  return lines.join('\n');
}

/**
 * One run: the tool loop, what it did kept in my_agent_runs, and a buzz when there is something.
 * `client`, `pusher` and `kits` are swapped in tests. Returns the run, or null when it did not run.
 */
export function runAgent(agent, opts = {}) {
  return billAs({ userId: agent.user_id, job: 'my_agents', note: costNote(agent.id) }, () => run(agent, opts));
}

async function run(agent, { rule = null, events = [], client = claude, pusher = sendPush, now = Date.now(), kits: given, sending = sendingHere() } = {}) {
  const owner = await db.prepare('SELECT * FROM users WHERE id = ?').get(agent.user_id);
  if (!owner || owner.disabled) return null;
  const month = dubaiDate(now).slice(0, 7);
  const cost = await costThisMonth(agent.id, now);
  if (cost >= Number(agent.budget_usd)) {
    if (agent.over_budget !== month) {
      await db.prepare('UPDATE my_agents SET over_budget = ? WHERE id = ?').run(month, agent.id);
      await pusher([owner.id], { title: agent.name, body: `Stopped for this month: it has used its $${Number(agent.budget_usd)} budget. Raise it on its page to carry on.`, url: `/?myagents=${agent.id}`, tag: `myagent-${agent.id}` }).catch(() => {});
    }
    return null;
  }

  const mode = !sending ? 'ask' : (rule?.mode || agent.act_mode);
  const actions = [];
  const modules = await userModules(owner);
  const uses = new Set(agent.uses || []);
  let kits = given;
  let missing = [];
  if (!kits) {
    const read = await kitsFor(READ_SOURCES.filter((s) => uses.has(s)), owner);
    kits = [...read.kits];
    missing = read.missing;
    if (uses.has('renewals')) {
      if (modules.includes('renewals')) kits.push(renewalAgentKit(agent, owner, { onSummary: (s) => actions.push({ type: 'summary', ...s }) }));
      else missing.push('renewals (you do not have the Lease renewals module)');
    }
    if (uses.has('shelf') && modules.includes('shelf')) {
      const s = shelfKit(owner);
      kits.push({ ...s, definitions: s.definitions.filter((d) => d.name !== 'show_files') });
    }
    // To-dos are always theirs to keep: "remind me" is a to-do with a time.
    const todos = todoKit(owner.id);
    kits.push({ ...todos, run: async (b) => { const r = await todos.run(b); if (b.name === 'add_todo' && !r.is_error) actions.push({ type: 'todo', text: line(b.input?.text, 120) }); return r; } });
  }

  // Its own tools: the notebook, a buzz, and an email from the owner's mailbox when one is connected.
  const acc = await imapAccount(owner.id);
  const own = {
    definitions: [...OWN_TOOLS, ...(acc ? [EMAIL_TOOL] : [])],
    run: async (b) => {
      const input = b.input || {};
      try {
        let content;
        if (b.name === 'notebook_read') {
          const n = await db.prepare('SELECT title, body, updated_at FROM my_agent_notes WHERE agent_id = ? AND key = ?').get(agent.id, keyOf(input.key));
          content = n ? `${n.title} (written ${dubaiDate(Number(n.updated_at) * 1000)}):\n${n.body}` : 'There is no page with that key yet.';
        } else if (b.name === 'notebook_write') {
          const k = await writeNote(agent.id, input);
          actions.push({ type: 'note', key: k, title: line(input.title, 120) });
          content = `Saved page "${k}".`;
        } else if (b.name === 'buzz_owner') {
          const t = line(input.text, 160);
          await pusher([owner.id], { title: `⚠ ${agent.name}`, body: t, url: `/?myagents=${agent.id}`, tag: `myagent-${agent.id}-urgent` });
          actions.push({ type: 'buzz', text: t });
          content = 'Buzzed.';
        } else if (b.name === 'send_email') {
          const d = await createDraft(owner.id, { to: input.to, cc: input.cc || [], subject: input.subject, body: input.body });
          const canSend = mode === 'auto' && acc.can_write && acc.smtp_host;
          if (canSend) { await decideDraft(owner.id, d.id, true); kick(); }
          actions.push({ type: 'email', draft_id: d.id, to: JSON.parse(d.to_addrs), subject: d.subject, status: canSend ? 'sent' : 'waiting' });
          content = canSend ? `Sent (draft #${d.id}).` : `Saved as draft #${d.id}: it waits for your owner's OK on your page. Do not say it was sent.`;
        } else throw new Error(`Unknown tool ${b.name}`);
        return { type: 'tool_result', tool_use_id: b.id, content };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: b.id, content: e.message, is_error: true };
      }
    },
  };
  kits = [...kits, own];

  const notes = await notesOf(agent.id);
  const last = await db.prepare(`SELECT ran_at, headline, doing, findings FROM my_agent_runs WHERE agent_id = ? AND error IS NULL ORDER BY id DESC LIMIT 1`).get(agent.id);
  const rules = await db.prepare('SELECT when_spec, what, paused FROM my_agent_rules WHERE agent_id = ? ORDER BY id').all(agent.id);
  const today = dubaiDate(now);
  const about = [
    `Your name: ${agent.name}. Your owner: ${owner.name}${owner.email ? ` <${owner.email}>` : ''}.`,
    `Your job: ${agent.job || '(not written yet: do what your rules say)'}`,
    agent.urgent ? `Urgent for your owner: ${agent.urgent}` : '',
    `Your rules:\n${rules.map((r) => `- ${describeWhen(r.when_spec)} → ${r.what}${r.paused ? ' (paused)' : ''}`).join('\n') || '- none'}`,
    mode === 'auto' ? 'This rule lets you act by yourself: emails you write are sent.' : 'This rule prepares things for your owner\'s OK: emails you write wait for them.',
    `Your notebook (${notes.length} pages, newest first):\n${notes.slice(0, 80).map((n) => `- ${n.key}: ${n.title} — ${line(n.body, 140)}`).join('\n') || '- empty'}`,
    missing.length ? `Not available to you now: ${missing.join(', ')}. Say so if the job needs it.` : '',
  ].filter(Boolean).join('\n\n');
  const prompt = [
    triggerText(rule, events),
    `Now: ${WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()]} ${today}, ${String(dubaiHour(now)).padStart(2, '0')}:${String(new Date(now + 4 * 3600_000).getUTCMinutes()).padStart(2, '0')} Dubai.`,
    last ? `Your last run (${dubaiDate(Number(last.ran_at) * 1000)}): ${JSON.stringify({ headline: last.headline, doing: last.doing, findings: last.findings }).slice(0, 3000)}` : 'This is your first run.',
  ].join('\n\n');

  const tools = kits.flatMap((k) => k.definitions);
  const kitFor = (name) => kits.find((k) => k.definitions.some((d) => d.name === name));
  const convo = [{ role: 'user', content: prompt }];
  const model = rule?.writes ? ADVISOR_MODEL : FAST_MODEL;
  let answer = '';
  let used = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const final = round === MAX_ROUNDS - 1;
    // Same tools every round (see agentRuns.js); the last round is told in words to answer.
    if (final && round > 0) convo.at(-1).content.push({ type: 'text', text: 'This is your last step: use no more tools. Reply with the JSON now, with what you have.' });
    const res = await client.messages.create({
      model, max_tokens: 6000,
      system: [{ type: 'text', text: SYSTEM }, { type: 'text', text: about, cache_control: { type: 'ephemeral' } }],
      ...(tools.length ? { tools } : {}),
      messages: cacheMarked(convo),
    });
    const calls = res.content.filter((b) => b.type === 'tool_use');
    if (!calls.length || final) { answer = text(res); break; }
    used += calls.length;
    convo.push({ role: 'assistant', content: res.content });
    const results = [];
    // One at a time: two notebook writes to the same page must not race.
    for (const b of calls) {
      const r = await (kitFor(b.name)?.run(b) ?? { type: 'tool_result', tool_use_id: b.id, content: 'Unknown tool', is_error: true });
      results.push({ ...r, content: String(r.content ?? '').slice(0, MAX_TOOL_TEXT) });
    }
    convo.push({ role: 'user', content: results });
  }

  let r;
  try { r = looseJson(answer); } catch { r = { headline: line(answer, 100) || 'The agent gave no answer', findings: [], nothing_new: false }; }
  const findings = (Array.isArray(r.findings) ? r.findings : []).slice(0, 30).map((f) => ({
    title: line(f?.title, 120), detail: block(f?.detail, 1200), level: f?.level === 'urgent' || f?.level === 'high' ? 'urgent' : 'normal',
  })).filter((f) => f.title || f.detail);
  const urgent = findings.some((f) => f.level === 'urgent');
  const waiting = actions.some((a) => a.type === 'email' && a.status === 'waiting');
  const nothing = r.nothing_new === true && !urgent && !waiting;
  const headline = line(r.headline, 160);
  const doing = line(r.doing, 120) || null;
  const { id } = await db.prepare(`INSERT INTO my_agent_runs (agent_id, rule_id, ran_at, trigger, headline, doing, findings, actions, nothing_new, tools_used)
    VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?) RETURNING id`)
    .run(agent.id, rule?.id ?? null, nowSecs(now), rule ? describeWhen(rule.when_spec) : 'Asked to work now', headline, doing, JSON.stringify(findings), JSON.stringify(actions), nothing, used);
  const state = urgent ? 'flagged' : waiting ? 'waiting' : 'working';
  await db.prepare('UPDATE my_agents SET state = ?, doing = ?, updated_at = extract(epoch from now())::bigint WHERE id = ?').run(state, doing, agent.id);
  if (!nothing) {
    await pusher([owner.id], {
      title: urgent ? `⚠ ${agent.name}` : agent.name,
      body: headline || (waiting ? 'An email waits for your OK' : `${findings.length} things to look at`),
      url: `/?myagents=${agent.id}`, tag: `myagent-${agent.id}`,
    }).catch(() => {});
  }
  return { id, headline, doing, findings, actions, nothing_new: nothing, tools_used: used };
}

/** A run that keeps its failure on the agent's page instead of throwing. */
export async function runSafely(agent, opts = {}) {
  try { return await runAgent(agent, opts); } catch (e) {
    console.error('[my agents]', agent.name, e.message);
    await db.prepare(`INSERT INTO my_agent_runs (agent_id, rule_id, ran_at, trigger, error) VALUES (?, ?, ?, ?, ?)`)
      .run(agent.id, opts.rule?.id ?? null, nowSecs(opts.now), opts.rule ? describeWhen(opts.rule.when_spec) : 'Asked to work now', line(e.message || e, 500)).catch(() => {});
    return null;
  }
}

// ---------- the engine ----------

/** What happened since an event rule last looked, as lines for the prompt. Plain code, no AI. */
export async function eventsFor(rule, owner, modules) {
  const since = Number(rule.checked_at);
  const ev = rule.when_spec.event;
  if (ev === 'renewal_reply' || ev === 'renewal_change') {
    if (!modules.includes('renewals')) return [];
    const rows = await renewalEventsSince(since, { repliesOnly: ev === 'renewal_reply' });
    return rows.map((e) => `Renewal #${e.renewal_id} (${e.building || ''} ${e.unit || ''}, ${e.tenant || ''}): ${e.title}`);
  }
  if (ev === 'new_email') {
    const mails = await recentInbox(owner.id, { since: new Date(since * 1000), limit: 20 }).catch(() => []);
    return mails.map((m) => `Email ${m.id} from ${m.from}: "${m.subject}" — ${line(m.text, 200)}`);
  }
  if (ev === 'new_file') {
    const docs = await db.prepare('SELECT id, coalesce(title, name) AS t FROM documents WHERE user_id = ? AND created_at > ? ORDER BY id LIMIT 20').all(owner.id, since);
    return docs.map((d) => `File #${d.id}: ${d.t}`);
  }
  return [];
}

/**
 * One pass: every timed rule that is due runs once (claimed by moving next_at on, so two servers
 * or two ticks never run it twice), and every event rule looks for what happened since it last
 * looked. Runs one after another. Returns what ran.
 */
export async function tick({ now = Date.now(), runOne = runSafely } = {}) {
  if (!(await enabled())) return [];
  const t = nowSecs(now);
  const rules = await db.prepare(`SELECT r.*, a.user_id FROM my_agent_rules r JOIN my_agents a ON a.id = r.agent_id JOIN users u ON u.id = a.user_id
    WHERE NOT r.paused AND NOT a.paused AND NOT u.disabled ORDER BY r.id`).all();
  const owners = new Map();
  const ownerOf = async (id) => {
    if (!owners.has(id)) {
      const u = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      owners.set(id, (await mayHaveAgents(u)) ? { user: u, modules: await userModules(u) } : null);
    }
    return owners.get(id);
  };
  const due = [];
  for (const r of rules) {
    const o = await ownerOf(r.user_id);
    if (!o) continue;
    if (r.when_spec.type === 'event') {
      if (r.checked_at == null) { await db.prepare('UPDATE my_agent_rules SET checked_at = ? WHERE id = ?').run(t, r.id); continue; }
      if (t - Number(r.checked_at) < EVENT_EVERY) continue;
      if (r.when_spec.duty && !inDuty(t)) continue; // what happens off duty waits for the morning
      const events = await eventsFor(r, o.user, o.modules);
      const moved = await db.prepare('UPDATE my_agent_rules SET checked_at = ? WHERE id = ? AND checked_at = ? RETURNING id').get(t, r.id, r.checked_at);
      if (moved && events.length) due.push({ rule: r, events });
    } else if (r.next_at != null && Number(r.next_at) <= t) {
      const claimed = await db.prepare('UPDATE my_agent_rules SET next_at = ?, last_at = ? WHERE id = ? AND next_at = ? RETURNING id')
        .get(nextAt(r.when_spec, t), t, r.id, r.next_at);
      if (claimed) due.push({ rule: r, events: [] });
    }
  }
  const done = [];
  for (const { rule, events } of due) {
    const agent = await db.prepare('SELECT * FROM my_agents WHERE id = ?').get(rule.agent_id);
    if (!agent || agent.paused) continue;
    done.push(await runOne(agent, { rule, events, now }));
  }
  return done;
}

let timer = null;
export function startMyAgents() {
  if (timer) return;
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return; // a long run must not stack ticks behind it
    busy = true;
    try { await tick(); } catch (e) { console.error('[my agents]', e.message); } finally { busy = false; }
  }, TICK_MS);
  timer.unref();
}

// ---------- the desk ----------

export async function desk(userId, id, now = Date.now()) {
  const a = await getAgent(userId, id);
  if (!a) return null;
  const runs = await db.prepare(`SELECT id, rule_id, ran_at, trigger, headline, findings, actions, nothing_new, tools_used, error
    FROM my_agent_runs WHERE agent_id = ? ORDER BY ran_at DESC, id DESC LIMIT 40`).all(a.id);
  // The emails it wrote that still wait for the OK, and those decided in the last two days.
  const draftIds = [...new Set(runs.flatMap((r) => (r.actions || []).filter((x) => x.type === 'email').map((x) => x.draft_id)))];
  const drafts = [];
  for (const did of draftIds) {
    const d = await getDraft(userId, did);
    if (d && (d.status === 'pending' || Number(d.decided_at || 0) > nowSecs(now) - 2 * 86400)) drafts.push(draftOut(d));
  }
  const acc = await imapAccount(userId);
  return {
    ...a,
    notes: (await notesOf(a.id)).map((n) => ({ ...n, updated_at: Number(n.updated_at) })),
    runs: runs.map((r) => ({ ...r, ran_at: Number(r.ran_at) })),
    drafts,
    mailbox: acc?.email || null,
    cost: await costThisMonth(a.id, now),
  };
}

// ---------- the Renewal Officer, ready made ----------

export const RENEWAL_OFFICER = {
  name: 'Renewal Officer',
  job: 'Watch every open lease renewal. Keep a short summary on each renewal card: the story so far, the calculation with the real figures ' +
    '(e.g. "50,000 + RERA 4% = 52,000, 4 cheques") and the next step, so nobody has to re-read the emails to know where it stands. ' +
    'Tell me only what changed and what needs me.',
  uses: ['renewals', 'leases', 'email'],
  urgent: 'A lease ending in under 30 days with no answer from the tenant; a tenant who mentions RDC, a lawyer or a court; a renewal with a problem.',
  act_mode: 'ask',
  budget_usd: 20,
};
export const RENEWAL_OFFICER_RULES = [
  { when: { type: 'repeat', every: 'day', time: '07:00' }, what: 'Go through every open renewal. Update the summary on each card that changed since your last summary, and on any that has none. Then tell me in one message only what changed and what needs me.' },
  { when: { type: 'event', event: 'renewal_reply' }, what: 'Read the tenant\'s reply and the renewal, update that card\'s summary and your notebook page on it, and say if it needs me.' },
  { when: { type: 'repeat', every: 'day', time: '11:00' }, what: 'If renewals that need me changed and I have not opened them since, remind me which, in one line each. If there are none, say nothing new.' },
];

// ---------- routes ----------

export const myAgentRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const gone = (res) => res.status(404).json({ error: 'Agent not found' });

myAgentRoutes.get('/', wrap(async (req, res) => {
  res.json({ enabled: await enabled(), master: isMaster(req.user), agents: await listAgents(req.user.id),
    uses: Object.entries(USES).map(([key, u]) => ({ key, label: u.label })), modules: await userModules(req.user) });
}));
// The master's switch for everyone's agents. Before '/:id'.
myAgentRoutes.put('/settings', wrap(async (req, res) => {
  if (!isMaster(req.user)) return res.status(403).json({ error: 'Only the master can switch this' });
  res.json({ enabled: await setEnabled(req.body?.enabled) });
}));
myAgentRoutes.post('/renewal-officer', wrap(async (req, res) => {
  res.json(await createAgent(req.user.id, RENEWAL_OFFICER, RENEWAL_OFFICER_RULES));
}));
myAgentRoutes.get('/:id', wrap(async (req, res) => {
  const d = await desk(req.user.id, req.params.id);
  d ? res.json(d) : gone(res);
}));
myAgentRoutes.patch('/:id', wrap(async (req, res) => res.json(await updateAgent(req.user.id, req.params.id, req.body || {}))));
myAgentRoutes.delete('/:id', wrap(async (req, res) => ((await deleteAgent(req.user.id, req.params.id)) ? res.json({ ok: true }) : gone(res))));
myAgentRoutes.post('/:id/rules', wrap(async (req, res) => {
  const id = await addRule(req.user.id, req.params.id, req.body || {});
  res.json(ruleOut(await db.prepare('SELECT * FROM my_agent_rules WHERE id = ?').get(id)));
}));
myAgentRoutes.patch('/:id/rules/:rule', wrap(async (req, res) => res.json(await updateRule(req.user.id, req.params.id, req.params.rule, req.body || {}))));
myAgentRoutes.delete('/:id/rules/:rule', wrap(async (req, res) => { await deleteRule(req.user.id, req.params.id, req.params.rule); res.json({ ok: true }); }));
myAgentRoutes.delete('/:id/notes/:note', wrap(async (req, res) => {
  const { changes } = await db.prepare(`DELETE FROM my_agent_notes WHERE id = ? AND agent_id = (SELECT id FROM my_agents WHERE id = ? AND user_id = ?)`)
    .run(Number(req.params.note) || 0, Number(req.params.id) || 0, req.user.id);
  changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Not found' });
}));
// Work now: one rule, or the whole job. Answered at once; the page watches the runs for it.
myAgentRoutes.post('/:id/run', wrap(async (req, res) => {
  const a = await db.prepare('SELECT * FROM my_agents WHERE id = ? AND user_id = ?').get(Number(req.params.id) || 0, req.user.id);
  if (!a) return gone(res);
  const rule = req.body?.rule_id ? await ownRule(req.user.id, a.id, req.body.rule_id) : null;
  runSafely(a, { rule });
  res.json({ started: true });
}));
