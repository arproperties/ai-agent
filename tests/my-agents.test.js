import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, db, closeDb } from './helpers/db.js';
import { cleanWhen, nextAt, describeWhen, dubaiSecs, inDuty } from '../server/myAgentRules.js';
import {
  createAgent, getAgent, listAgents, updateAgent, updateRule, tick, runAgent, setEnabled, costNote, desk, RENEWAL_OFFICER, RENEWAL_OFFICER_RULES,
} from '../server/myAgents.js';
import { myAgentKit, saveProposal, cancelProposal } from '../server/myAgentKit.js';
import { writeSummary, cardExtras, markSeen, listRenewals } from '../server/myAgentRenewals.js';

test.after(() => closeDb());

const at = (local) => dubaiSecs(local); // Dubai "YYYY-MM-DDTHH:MM" → unix seconds
const iso = (secs) => new Date(secs * 1000 + 4 * 3600_000).toISOString().slice(0, 16); // back to Dubai local

async function person(name, modules = ['my_agents']) {
  const id = await makeUser(name);
  for (const m of modules) await db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?)').run(id, m);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
const daily = (time = '07:00', what = 'Check the renewals') => ({ when: { type: 'repeat', every: 'day', time }, what });

// A model that calls the given tools in its first round, then answers.
function fakeClient(calls, final) {
  const seen = [];
  return {
    seen,
    messages: {
      create: async (req) => {
        seen.push(req);
        if (seen.length === 1 && calls.length) return { content: calls.map((c, i) => ({ type: 'tool_use', id: `t${i}`, name: c.name, input: c.input })) };
        return { content: [{ type: 'text', text: JSON.stringify(final) }] };
      },
    },
  };
}
const pushes = () => { const sent = []; const pusher = async (to, m) => { sent.push({ to, ...m }); }; return { sent, pusher }; };

// ---------- WHEN ----------

test('WHEN: daily, weekly, monthly, every few hours, once, a range, duty hours', () => {
  const thu10 = at('2026-12-17T10:00'); // a Thursday
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'day', time: '07:00' }), thu10)), '2026-12-18T07:00');
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'day', time: '18:00' }), thu10)), '2026-12-17T18:00');
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'week', weekdays: [0], time: '09:00' }), thu10)), '2026-12-20T09:00');
  // The 31st in a 30-day month is its last day.
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'month', day: 31, time: '08:00' }), at('2026-11-02T00:00'))), '2026-11-30T08:00');
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'hours', hours: 3 }), thu10)), '2026-12-17T12:00');
  assert.equal(iso(nextAt(cleanWhen({ type: 'once', at: '2026-12-20T09:00' }), thu10)), '2026-12-20T09:00');
  assert.equal(nextAt(cleanWhen({ type: 'once', at: '2026-12-01T09:00' }), thu10), null, 'a past one-off never runs');
  // A range: daily 18:00 from 1 Jan to 3 Jan.
  const range = cleanWhen({ type: 'repeat', every: 'day', time: '18:00', from: '2027-01-01', until: '2027-01-03' });
  assert.equal(iso(nextAt(range, thu10)), '2027-01-01T18:00');
  assert.equal(nextAt(range, at('2027-01-03T19:00')), null, 'after the range it stops');
  // Sunday is off duty: a Sunday 09:00 duty rule moves to Monday 08:00.
  assert.equal(iso(nextAt(cleanWhen({ type: 'repeat', every: 'week', weekdays: [0], time: '09:00', duty: true }), thu10)), '2026-12-21T08:00');
  assert.equal(inDuty(at('2026-12-17T10:00')), true);
  assert.equal(inDuty(at('2026-12-17T19:00')), false);
  assert.equal(describeWhen(cleanWhen({ type: 'repeat', every: 'week', weekdays: [0, 3], time: '09:00' })), 'Every Sunday, Wednesday at 09:00');
  assert.throws(() => cleanWhen({ type: 'repeat', every: 'day' }), /needs a time/);
  assert.throws(() => cleanWhen({ type: 'event', event: 'rain' }), /event rule needs/);
  assert.throws(() => cleanWhen({ type: 'repeat', every: 'day', time: '09:00', from: '2027-02-01', until: '2027-01-01' }), /before the start/);
});

// ---------- agents are their maker's alone ----------

test('an agent is its maker\'s alone; rules get their first time', async () => {
  await reset();
  const francis = await person('Francis');
  const rona = await person('Rona');
  const a = await createAgent(francis.id, { name: 'Renewal Officer', job: 'Watch renewals', uses: ['renewals', 'nonsense'] }, [daily()], Date.parse('2026-12-17T06:00:00Z'));
  assert.deepEqual(a.uses, ['renewals'], 'only real uses are kept');
  assert.equal(a.act_mode, 'ask', 'prepares things for the OK by default');
  assert.equal(a.budget_usd, 20);
  assert.equal(iso(a.rules[0].next_at), '2026-12-18T07:00');
  assert.equal(await getAgent(rona.id, a.id), null, 'nobody reaches another person\'s agent');
  assert.equal((await listAgents(rona.id)).length, 0);
  await assert.rejects(updateAgent(rona.id, a.id, { paused: true }), /not found/);
  await assert.rejects(createAgent(francis.id, { name: 'X' }, [{ when: { type: 'repeat', every: 'day' }, what: 'x y z' }]), /needs a time/);
  // Not the master's chat agents: nothing was added there.
  assert.equal((await db.prepare('SELECT count(*)::int n FROM agents').get()).n, 0);
});

// ---------- the engine ----------

test('a due rule runs once, moves to its next time, and only for people with the module', async () => {
  await reset();
  const francis = await person('Francis');
  const left = await person('Left', []); // the module was taken away
  const a = await createAgent(francis.id, { name: 'A' }, [daily('07:00')], Date.parse('2026-12-17T00:00:00Z'));
  await createAgent(left.id, { name: 'B' }, [daily('07:00')], Date.parse('2026-12-17T00:00:00Z'));
  const ran = [];
  const runOne = async (agent, o) => { ran.push({ agent: agent.name, rule: o.rule.id }); return {}; };
  const seven = Date.parse('2026-12-17T03:01:00Z'); // 07:01 Dubai
  await tick({ now: seven, runOne });
  assert.deepEqual(ran.map((r) => r.agent), ['A']);
  await tick({ now: seven + 1000, runOne });
  assert.equal(ran.length, 1, 'claimed: not run twice');
  assert.equal(iso((await getAgent(francis.id, a.id)).rules[0].next_at), '2026-12-18T07:00');

  // Paused, or everyone's switched off: nothing runs.
  await updateAgent(francis.id, a.id, { paused: true });
  await tick({ now: Date.parse('2026-12-18T03:01:00Z'), runOne });
  assert.equal(ran.length, 1);
  await updateAgent(francis.id, a.id, { paused: false });
  await setEnabled(false);
  await tick({ now: Date.parse('2026-12-18T03:02:00Z'), runOne });
  assert.equal(ran.length, 1);
  await setEnabled(true);
  await tick({ now: Date.parse('2026-12-18T03:03:00Z'), runOne });
  assert.equal(ran.length, 2);
});

test('an event rule wakes on a tenant\'s reply, with what happened', async () => {
  await reset();
  const francis = await person('Francis', ['my_agents', 'renewals']);
  const t0 = Date.parse('2026-12-17T06:00:00Z');
  await createAgent(francis.id, { name: 'Renewal Officer', uses: ['renewals'] }, [{ when: { type: 'event', event: 'renewal_reply' }, what: 'Update the card' }], t0);
  const { id: rid } = await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status) VALUES (1, '2027-02-01', ?::jsonb, 'offer_sent') RETURNING id`)
    .run(JSON.stringify({ building: 'Ayla', unit: '304', tenant: 'Ahmed', annual_rent: 50000 }));
  const ran = [];
  const runOne = async (agent, o) => { ran.push(o.events); return {}; };
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, at) VALUES (?, 'out', 'Offer sent', ?)`).run(rid, t0 / 1000 + 60);
  await tick({ now: t0 + 10 * 60_000, runOne });
  assert.equal(ran.length, 0, 'our own email is not a reply');
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, at) VALUES (?, 'in', 'Tenant asks for 4 cheques', ?)`).run(rid, t0 / 1000 + 11 * 60);
  await tick({ now: t0 + 12 * 60_000, runOne });
  assert.equal(ran.length, 0, 'it looks every 5 minutes');
  await tick({ now: t0 + 16 * 60_000, runOne });
  assert.equal(ran.length, 1);
  assert.match(ran[0][0], /Renewal #\d+ \(Ayla 304, Ahmed\): Tenant asks for 4 cheques/);
  await tick({ now: t0 + 22 * 60_000, runOne });
  assert.equal(ran.length, 1, 'the same reply does not wake it again');
});

// ---------- one run ----------

test('a run keeps its notebook, writes an email that waits for the OK, and buzzes its maker', async () => {
  await reset();
  const francis = await person('Francis');
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, username, password_enc, smtp_host, can_write) VALUES (?, 'f@x.com', 'imap.x', 'f', 'x', 'smtp.x', true)`).run(francis.id);
  const a = await createAgent(francis.id, { name: 'Ledgerly Tracker', job: 'Ask for progress' }, [daily('18:00', 'Email the reviewer')]);
  const row = await db.prepare('SELECT * FROM my_agents WHERE id = ?').get(a.id);
  const rule = await db.prepare('SELECT * FROM my_agent_rules WHERE agent_id = ?').get(a.id);
  const client = fakeClient([
    { name: 'notebook_write', input: { key: 'step-1', title: 'Step 1: chart of accounts', body: 'Accounts list agreed.' } },
    { name: 'send_email', input: { to: ['ihtisham@x.com'], subject: 'Ledgerly today', body: 'Step 1 is done.' } },
  ], { headline: 'Step 1 done; email to Ihtisham waits for you', doing: 'Waiting for your OK', findings: [], nothing_new: false });
  const { sent, pusher } = pushes();
  const r = await runAgent(row, { rule, client, pusher, kits: [], sending: true });
  assert.equal(r.actions.length, 2);
  const draft = await db.prepare('SELECT * FROM email_drafts WHERE id = ?').get(r.actions[1].draft_id);
  assert.equal(draft.status, 'pending', 'the rule did not say "by itself", so it waits');
  assert.equal(draft.user_id, francis.id, 'from the maker\'s own mailbox');
  const page = await db.prepare('SELECT * FROM my_agent_notes WHERE agent_id = ?').get(a.id);
  assert.equal(page.key, 'step-1');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, [francis.id]);
  assert.equal((await getAgent(francis.id, a.id)).state, 'waiting');
  // The prompt carries the job, the rule and the notebook; the second run sees its page.
  assert.match(client.seen[0].system[1].text, /Your job: Ask for progress/);
  const again = fakeClient([], { headline: 'x', findings: [], nothing_new: true });
  await runAgent(row, { rule, client: again, pusher, kits: [], sending: true });
  assert.match(again.seen[0].system[1].text, /step-1: Step 1: chart of accounts/);
  assert.equal(sent.length, 1, 'nothing new is no buzz');
  const d = await desk(francis.id, a.id);
  assert.equal(d.drafts.length, 1, 'the waiting email is on its desk');
  assert.equal(d.runs.length, 2);
});

test('"by itself" sends, but never off production', async () => {
  await reset();
  const francis = await person('Francis');
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, username, password_enc, smtp_host, can_write) VALUES (?, 'f@x.com', 'imap.x', 'f', 'x', 'smtp.x', true)`).run(francis.id);
  const a = await createAgent(francis.id, { name: 'A', act_mode: 'auto' }, [daily()]);
  const row = await db.prepare('SELECT * FROM my_agents WHERE id = ?').get(a.id);
  const call = [{ name: 'send_email', input: { to: ['x@y.com'], subject: 's', body: 'b' } }];
  const final = { headline: 'h', findings: [], nothing_new: false };
  const { pusher } = pushes();
  const local = await runAgent(row, { client: fakeClient(call, final), pusher, kits: [], sending: false });
  assert.equal((await db.prepare('SELECT status FROM email_drafts WHERE id = ?').get(local.actions[0].draft_id)).status, 'pending');
  const live = await runAgent(row, { client: fakeClient(call, final), pusher, kits: [], sending: true });
  assert.notEqual((await db.prepare('SELECT status FROM email_drafts WHERE id = ?').get(live.actions[0].draft_id)).status, 'pending');
});

test('an agent stops at its budget and says so once', async () => {
  await reset();
  const francis = await person('Francis');
  const a = await createAgent(francis.id, { name: 'A', budget_usd: 5 }, [daily()]);
  const row = await db.prepare('SELECT * FROM my_agents WHERE id = ?').get(a.id);
  await db.prepare(`INSERT INTO ai_costs (user_id, job, note, provider, model, usd) VALUES (?, 'my_agents', ?, 'anthropic', 'm', 5.2)`).run(francis.id, costNote(a.id));
  const { sent, pusher } = pushes();
  const client = fakeClient([], { headline: 'x', findings: [], nothing_new: false });
  assert.equal(await runAgent(row, { client, pusher, kits: [] }), null);
  assert.equal(await runAgent({ ...row, over_budget: (await db.prepare('SELECT over_budget FROM my_agents WHERE id = ?').get(a.id)).over_budget }, { client, pusher, kits: [] }), null);
  assert.equal(client.seen.length, 0, 'no AI call');
  assert.equal(sent.length, 1, 'told once');
  assert.match(sent[0].body, /\$5 budget/);
  // A higher budget lets it carry on.
  await updateAgent(francis.id, a.id, { budget_usd: 10 });
  const fresh = await db.prepare('SELECT * FROM my_agents WHERE id = ?').get(a.id);
  assert.notEqual(await runAgent(fresh, { client, pusher, kits: [] }), null);
});

// ---------- renewals ----------

test('the Renewal Officer\'s summary shows on the card, and "changed" follows what each person opened', async () => {
  await reset();
  const francis = await person('Francis', ['my_agents', 'renewals']);
  const tauqeer = await person('Tauqeer', ['renewals']);
  const a = await createAgent(francis.id, RENEWAL_OFFICER, RENEWAL_OFFICER_RULES);
  assert.equal(a.rules.length, 3);
  const { id: rid } = await db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, offer) VALUES (1, '2027-02-01', ?::jsonb, 'negotiating', 52000) RETURNING id`)
    .run(JSON.stringify({ building: 'Ayla', unit: '304', tenant: 'Ahmed', annual_rent: 50000 }));
  const now = Date.now();
  await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, at) VALUES (?, 'in', 'Tenant replied', ?)`).run(rid, Math.floor(now / 1000) - 3600);
  await writeSummary(a.id, rid, '50,000 + RERA 4% = 52,000, 4 cheques. Tenant asks for 6. Next: answer him.', true);
  let x = (await cardExtras(tauqeer.id, [rid])).get(rid);
  assert.equal(x.changed, true, 'never opened, and something happened this week');
  assert.equal(x.agent_note.by, 'Renewal Officer');
  assert.equal(x.agent_note.owner, 'Francis');
  assert.equal(x.agent_note.needs_you, true);
  await markSeen(tauqeer.id, rid);
  x = (await cardExtras(tauqeer.id, [rid])).get(rid);
  assert.equal(x.changed, false, 'opened since');
  assert.equal((await cardExtras(francis.id, [rid])).get(rid).changed, true, 'each person has their own');
  const list = await listRenewals(francis.id);
  assert.equal(list[0].your_summary.needs_you, true);
  assert.equal(list[0].current_rent, 50000);
});

// ---------- chat cards ----------

test('chat gets an agent ready on a card; nothing is made until Save, and only by its maker', async () => {
  await reset();
  const francis = await person('Francis');
  const rona = await person('Rona');
  const nobody = await person('Nobody', []);
  assert.equal(await myAgentKit(nobody), null, 'no module, no tools');
  const cards = [];
  const kit = await myAgentKit(francis, { onCard: (c) => cards.push(c) });
  const r = await kit.run({ id: 't', name: 'propose_my_agent', input: { name: 'Renewal Officer', job: 'Watch renewals', uses: ['renewals'], rules: [daily('07:00', 'Summaries on every card')] } });
  assert.equal(r.is_error, undefined);
  assert.match(r.content, /NOT made yet/);
  assert.equal(cards[0].data.rules[0].when_text, 'Every day at 07:00');
  assert.equal((await listAgents(francis.id)).length, 0);
  await assert.rejects(saveProposal(rona, cards[0].id), /Not found/);
  const { agent } = await saveProposal(francis, cards[0].id, { ...cards[0].data, name: 'Renewals Officer' });
  assert.equal(agent.name, 'Renewals Officer', 'the card\'s edit is what is saved');
  await assert.rejects(saveProposal(francis, cards[0].id), /already saved/);

  // A change: pause the 07:00 rule, add a Sunday one.
  const ruleId = agent.rules[0].id;
  const c = await kit.run({ id: 't2', name: 'propose_my_agent_change', input: { agent_id: agent.id, change_rules: [{ id: ruleId, paused: true }],
    add_rules: [{ when: { type: 'repeat', every: 'week', weekdays: [0], time: '09:00' }, what: 'Email leasing@x.com the silent tenants', writes: true }] } });
  assert.match(c.content, /Nothing has changed yet/);
  assert.equal((await getAgent(francis.id, agent.id)).rules.length, 1);
  await saveProposal(francis, cards[1].id);
  const after = await getAgent(francis.id, agent.id);
  assert.equal(after.rules.length, 2);
  assert.equal(after.rules[0].paused, true);
  assert.equal(after.rules[1].writes, true);
  // Another person's agent cannot be changed from their chat.
  const ronaKit = await myAgentKit(rona, { onCard: () => {} });
  const no = await ronaKit.run({ id: 't3', name: 'propose_my_agent_change', input: { agent_id: agent.id, set: { paused: true } } });
  assert.equal(no.is_error, true);
  // Cancel.
  const third = await kit.run({ id: 't4', name: 'propose_my_agent_change', input: { agent_id: agent.id, remove_rules: [ruleId] } });
  assert.equal(third.is_error, undefined);
  const cancelled = await cancelProposal(francis, cards[2].id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await getAgent(francis.id, agent.id)).rules.length, 2);
});

test('waking a paused rule counts from now', async () => {
  await reset();
  const francis = await person('Francis');
  const a = await createAgent(francis.id, { name: 'A' }, [daily('07:00')], Date.parse('2026-12-01T00:00:00Z'));
  await updateRule(francis.id, a.id, a.rules[0].id, { paused: true }, Date.parse('2026-12-01T01:00:00Z'));
  const back = await updateRule(francis.id, a.id, a.rules[0].id, { paused: false }, Date.parse('2026-12-17T10:00:00Z'));
  assert.equal(iso(back.next_at), '2026-12-18T07:00', 'missed days are not made up');
});
