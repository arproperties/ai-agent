import { Router } from 'express';
import { db } from './db.js';
import { encrypt } from './secrets.js';
import { client, detectHost, friendly, withMailbox, sentPath, answered } from './imap.js';
import { askSaifsys, dubaiDate } from './saifsys/client.js';
import { ask } from './ai.js';
import { billAs } from './billing.js';
import { MASTER_MODEL } from './config.js';
import { renderHtmlPdf } from './htmlPdf.js';

// Settings → Staff audit, the master's alone (mounted behind requireMaster).
//
// Two sources, nothing else: saifsys (who did what there, what saifsys gave each person to
// do, and what of that is still waiting past its date: the read-only `audit` module on the
// saifsys door) and the staff mailboxes the master typed in here (how many emails came in,
// how many were answered and how fast, which are still waiting). From a mailbox Reem only
// counts and lists subjects; the text of an email is never opened or sent to the AI.
// Attendance is left out on purpose: the audit is about the work, not the clock.
//
// The numbers in the report come straight from the data. The AI only writes the words
// around them: what each person is doing, should be doing, is not doing, and what to watch.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const DAY = 86400000;
const MAX_DAYS = 92; // saifsys answers at most this many days at a time
const WAIT_HOURS = 48; // an email from a person unanswered this long counts as waiting
const CAP = 1500; // emails read per folder, newest first: enough for a busy month

// ---------- mailboxes ----------

const boxOut = (b) => ({ id: b.id, email: b.email, name: b.name, checkedAt: b.checked_at, error: b.error, addedAt: b.created_at });

/** Log in once to prove the password works; the columns to store. Gmail shows app passwords in groups of four. */
async function login(email, password) {
  const host = await detectHost(email);
  const pass = host === 'imap.gmail.com' ? password.replace(/\s+/g, '') : password;
  const c = client({ host, port: 993, username: email, password: pass });
  c.on('error', () => {});
  try {
    await c.connect();
    await c.logout().catch(() => c.close());
  } catch (e) {
    throw bad(friendly(e, host));
  }
  return { host, port: 993, username: email, password_enc: encrypt(pass) };
}

async function testBox(box) {
  try {
    await withMailbox(box, async () => {});
    await db.prepare(`UPDATE staff_audit_mailboxes SET checked_at = extract(epoch from now())::bigint, error = NULL WHERE id = ?`).run(box.id);
  } catch (e) {
    await db.prepare(`UPDATE staff_audit_mailboxes SET checked_at = extract(epoch from now())::bigint, error = ? WHERE id = ?`)
      .run(String(e.message).replace(/^Email: /, '').slice(0, 300), box.id);
  }
  return db.prepare('SELECT * FROM staff_audit_mailboxes WHERE id = ?').get(box.id);
}

// ---------- one mailbox's numbers ----------

const addr = (list) => (list || []).map((a) => String(a.address || '').toLowerCase()).filter(Boolean);
const msgIds = (s) => String(s || '').match(/<[^>]+>/g) || [];
const header = (raw, name) => (String(raw || '').match(new RegExp(`^${name}:\\s*(.+)$`, 'im')) || [])[1]?.trim() || '';

// Newsletters, system notices and bounces: nobody is expected to answer those, so they are
// counted as received but never as waiting.
const ROBOT = /(^|[._-])(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|notify|alerts?|newsletter|news|marketing|info-noreply|automated|system|support-noreply)([._+-]|@)/i;
export function isAutomated({ from, headers }) {
  if (!from || ROBOT.test(from)) return true;
  if (header(headers, 'list-unsubscribe') || header(headers, 'list-id')) return true;
  const auto = header(headers, 'auto-submitted').toLowerCase();
  if (auto && auto !== 'no') return true;
  return /^(bulk|list|junk)$/i.test(header(headers, 'precedence'));
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * The email side of the audit, from lists already read off the server. Pure, so it is
 * testable. inbox: [{ key, messageId, subject, from, at, answeredFlag, headers }],
 * sent: [{ inReplyTo, references, subject, to, at }]; from/to are the period (Dates).
 */
export function mailNumbers({ inbox, sent, own, from, to, now = new Date() }) {
  const inPeriod = inbox.filter((m) => m.at >= from && m.at < to && m.from !== own);
  const people = inPeriod.filter((m) => !isAutomated(m));
  const replies = answered(people.map((m) => ({ ...m, from: [m.from] })), sent);
  const hours = [];
  const waiting = [];
  for (const m of people) {
    if (replies.has(m.key)) {
      const when = replies.get(m.key);
      if (when) hours.push(Math.max(0, (when - m.at) / 3600000));
    } else if (now - m.at > WAIT_HOURS * 3600000) {
      waiting.push(m);
    }
  }
  waiting.sort((a, b) => a.at - b.at);
  const sentInPeriod = sent.filter((s) => s.at >= from && s.at < to).length;
  const med = median(hours);
  return {
    received: inPeriod.length,
    fromPeople: people.length,
    answered: replies.size,
    replyRate: people.length ? Math.round((replies.size / people.length) * 100) : null,
    medianReplyHours: med === null ? null : Math.round(med * 10) / 10,
    sent: sentInPeriod,
    waiting: waiting.length,
    waitingList: waiting.slice(0, 10).map((m) => ({
      from: m.from, subject: String(m.subject || '(no subject)').slice(0, 120), date: dubaiDate(m.at.getTime()),
      days: Math.floor((now - m.at) / DAY),
    })),
  };
}

async function readFolder(c, path, since, withFlags) {
  const lock = await c.getMailboxLock(path, { readOnly: true });
  try {
    const uids = ((await c.search({ since }, { uid: true })) || []).slice(-CAP);
    const out = [];
    if (!uids.length) return out;
    const query = { uid: true, envelope: true, internalDate: true, headers: ['references', 'list-unsubscribe', 'list-id', 'auto-submitted', 'precedence'] };
    if (withFlags) query.flags = true;
    for await (const m of c.fetch(uids, query, { uid: true })) {
      out.push({
        key: m.uid,
        messageId: m.envelope?.messageId,
        inReplyTo: msgIds(m.envelope?.inReplyTo)[0],
        references: msgIds(m.headers?.toString()),
        headers: m.headers?.toString() || '',
        subject: m.envelope?.subject,
        from: addr(m.envelope?.from)[0] || '',
        to: [...addr(m.envelope?.to), ...addr(m.envelope?.cc)],
        at: new Date(m.envelope?.date || m.internalDate || 0),
        answeredFlag: !!m.flags?.has?.('\\Answered'),
      });
    }
    return out;
  } finally { lock.release(); }
}

async function mailboxNumbers(box, from, to) {
  // Replies can come after the period ends, so the Sent folder is read up to today.
  const since = new Date(from.getTime() - DAY);
  return withMailbox(box, async (c) => {
    const inbox = await readFolder(c, 'INBOX', since, true);
    const path = await sentPath(c);
    const sent = path ? await readFolder(c, path, since, false) : [];
    return { ...mailNumbers({ inbox, sent, own: box.email.toLowerCase(), from, to }), sentFolder: !!path, capped: inbox.length >= CAP };
  });
}

// ---------- the report ----------

const KIND = {
  renewals: 'renewals', jobs: 'jobs (cleaning, maintenance, operations)', maintenance: 'maintenance requests',
  tasks: 'tasks', legal: 'legal cases', preventive: 'preventive maintenance',
};
const VERDICT = { strong: '🟢 Strong', ok: '🔵 OK', watch: '🟡 Watch', poor: '🔴 Needs attention' };
const n = (x) => Number(x || 0).toLocaleString('en-US');
const count = (x, one, many = `${one}s`) => `${n(x)} ${Number(x) === 1 ? one : many}`;
/** One open item with how late it is: "Park Place 401 (due 2026-11-30, untouched 7 days)". */
const itemLine = (i) => {
  const why = [
    i.days_late && `${i.days_late} days late`,
    i.days_open && `${i.days_open} days open`,
    !i.days_late && i.due && `due ${i.due}`,
    i.deadline && `deadline ${i.deadline}`,
    i.untouched_days && `untouched ${i.untouched_days} days`,
  ].filter(Boolean);
  return `${cell(i.what)}${why.length ? ` (${why.join(', ')})` : ''}`;
};
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/** Who is worth a line: real work in saifsys, late work they own, or a mailbox. */
function pick(people) {
  return people.filter((p) => (p.activity?.total || 0) >= 10
    || Object.values(p.owned || {}).some((o) => o.late > 0)
    || p.mail);
}

/** What the AI gets: the numbers only, small enough to read in one go. */
function brief(people, nobody) {
  return {
    people: people.map((p) => ({
      id: p.key, name: p.name, job_title: p.job_title, roles: p.roles,
      saifsys: p.activity ? {
        actions: p.activity.total, days_active: p.activity.days, sign_ins: p.activity.sign_ins,
        by_module: p.activity.by_module,
        top_actions: p.activity.top.slice(0, 8).map((t) => `${t.label} (${t.module}) ×${t.n}`),
        outside_company_network: p.activity.outside_office, late_night: p.activity.late_night,
        reversals: p.activity.reversals, deletes: p.activity.deletes, overrides: p.activity.overrides,
        devices: p.activity.devices,
        flagged: (p.activity.flagged || []).slice(0, 5).map((f) => `${f.at} ${f.label}: ${f.ref || f.summary || ''}`),
      } : 'no saifsys activity in the period',
      owns_open: Object.fromEntries(Object.entries(p.owned || {}).map(([k, o]) => [k, {
        open: o.open, late: o.late, examples: o.items.slice(0, 3).map((i) => i.what),
      }])),
      email: p.mail ? (p.mail.error ? `mailbox could not be read: ${p.mail.error}` : {
        received: p.mail.received, from_people: p.mail.fromPeople, answered: p.mail.answered, reply_rate_pct: p.mail.replyRate,
        median_reply_hours: p.mail.medianReplyHours, sent: p.mail.sent, waiting_over_48h: p.mail.waiting,
        waiting_examples: p.mail.waitingList.slice(0, 4).map((w) => `${w.subject} (from ${w.from}, ${w.days} days)`),
      }) : 'no mailbox added',
    })),
    work_nobody_owns: nobody,
  };
}

const SYSTEM = `You audit the staff of a UAE property company (Ain Al Reem / Saif Holding) for its owner.
You get numbers from saifsys (the company system: what each login did, what saifsys gave them to do, and what is late) and from their mailboxes (counts and subjects only).
Write for a busy owner: plain, simple English, short sentences, no jargon, no technical words like "audit_log" or "module".
Rules:
- Use only the numbers given. Never invent a number, a name or a reason.
- "should": what this job title and these saifsys roles would normally do, plus the work saifsys gave them. Say it in a few words.
- "doing": what the numbers show they actually do. Mention the biggest kinds of work.
- "missing": the late work they own and emails waiting, with counts and one or two examples. If nothing is missing, say so.
- "flags": only real warning signs: work outside their job, many reversals, deletions or overrides, work from outside the company network at odd hours, a login on many devices (could be shared). Say "check", never accuse. Empty string if none.
- Field staff (cleaners, drivers, guards, technicians) are judged on their jobs only, kindly.
- Sign-ins alone are not work.
- verdict: strong | ok | watch | poor.
Answer with JSON only, no other text:
{"summary": ["5 to 8 short points, most important first"], "people": [{"id": "...", "verdict": "...", "should": "...", "doing": "...", "missing": "...", "flags": "..."}], "next_steps": ["3 to 6 short actions"]}`;

function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

/** The finished report as markdown: numbers from the data, words from the AI (when it answered). */
export function writeReport({ from, to, people, nobody, ai, mailboxes, unmatched }) {
  const say = new Map((ai?.people || []).map((p) => [String(p.id), p]));
  const L = [];
  L.push(`# Staff audit · ${from} to ${to}`);
  L.push(`From saifsys${mailboxes ? ` and ${mailboxes} mailbox${mailboxes === 1 ? '' : 'es'}` : ''}. The numbers are counted straight from the data; attendance is not included.`);

  L.push('## Main findings');
  if (ai?.summary?.length) L.push(ai.summary.map((s) => `- ${s}`).join('\n'));
  else L.push('- The AI comments could not be written this time; the numbers below are complete.');

  L.push('## Everyone at a glance');
  const rows = ['| Person | Job | saifsys actions | Days active | Late work owned | Emails from people | Answered | Waiting > 48 h | Verdict |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|'];
  for (const p of people) {
    const late = Object.values(p.owned || {}).reduce((t, o) => t + o.late, 0);
    const m = p.mail && !p.mail.error ? p.mail : null;
    const v = say.get(String(p.key))?.verdict;
    rows.push(`| ${cell(p.name)} | ${cell(p.job_title || '–')} | ${n(p.activity?.total)} | ${n(p.activity?.days)} | ${late ? n(late) : '–'} | ${m ? n(m.fromPeople) : '–'} | ${m ? (m.replyRate === null ? '–' : `${m.replyRate}%`) : '–'} | ${m ? n(m.waiting) : '–'} | ${VERDICT[v] || '–'} |`);
  }
  L.push(rows.join('\n'));

  const lines = Object.entries(nobody || {}).filter(([, o]) => o.open).map(([k, o]) => {
    if (k === 'overtime_waiting') return `- **${n(o.open)} overtime entries** waiting for approval${o.oldest ? `, the oldest from ${o.oldest}` : ''}.`;
    if (k === 'leave_waiting') return `- **${n(o.open)} leave requests** waiting for a decision${o.oldest ? `, the oldest from ${o.oldest}` : ''}.`;
    return `- **${n(o.open)} open ${KIND[k] || k}** not given to anyone with a saifsys login, ${n(o.late)} of them late.${o.items?.length ? ` For example: ${o.items.slice(0, 3).map(itemLine).join('; ')}.` : ''}`;
  });
  if (lines.length) {
    L.push('## Work nobody owns');
    L.push(lines.join('\n'));
  }

  L.push('## Person by person');
  for (const p of people) {
    const s = say.get(String(p.key)) || {};
    L.push(`### ${p.name}${p.job_title ? ` · ${p.job_title}` : ''}${s.verdict && VERDICT[s.verdict] ? ` · ${VERDICT[s.verdict]}` : ''}`);
    const words = [
      s.should && `**Should be doing:** ${s.should}`,
      s.doing && `**Doing:** ${s.doing}`,
      s.missing && `**Not doing:** ${s.missing}`,
      s.flags && `**Check:** ${s.flags}`,
    ].filter(Boolean);
    if (words.length) L.push(words.join('\n\n'));

    const facts = [];
    const a = p.activity;
    if (a) {
      facts.push(`saifsys: ${n(a.total)} actions on ${n(a.days)} days. Most: ${a.top.slice(0, 5).map((t) => `${cell(t.label)} ×${n(t.n)}`).join(', ')}.`);
      const odd = [
        a.reversals && count(a.reversals, 'reversal'), a.deletes && count(a.deletes, 'deletion'), a.overrides && count(a.overrides, 'override'),
        a.outside_office && `${count(a.outside_office, 'action')} outside the company network`, a.late_night && `${count(a.late_night, 'action')} between 10 pm and 6 am`,
        a.devices > 3 && `used on ${n(a.devices)} different devices`,
      ].filter(Boolean);
      if (odd.length) facts.push(`Worth a look: ${odd.join(', ')}.`);
    } else {
      facts.push('saifsys: nothing done in this period.');
    }
    for (const [k, o] of Object.entries(p.owned || {})) {
      if (!o.late) continue;
      facts.push(`Late ${KIND[k] || k}: ${n(o.late)} of ${n(o.open)} open. ${o.items.slice(0, 4).map(itemLine).join('; ')}.`);
    }
    if (p.mail?.error) facts.push(`Email: the mailbox could not be read (${cell(p.mail.error)}).`);
    else if (p.mail) {
      const m = p.mail;
      facts.push(`Email (${p.mail.email}): ${n(m.received)} received, ${n(m.fromPeople)} from people, ${n(m.answered)} answered${m.medianReplyHours !== null ? ` (usually within ${m.medianReplyHours} h)` : ''}, ${n(m.sent)} sent, ${n(m.waiting)} waiting over 48 h.`);
      if (m.waitingList.length) facts.push(`Waiting longest: ${m.waitingList.slice(0, 4).map((w) => `"${cell(w.subject)}" from ${w.from}, ${w.days} days`).join('; ')}.`);
    }
    L.push(facts.map((f) => `- ${f}`).join('\n'));
  }

  if (ai?.next_steps?.length) {
    L.push('## Next steps');
    L.push(ai.next_steps.map((s, i) => `${i + 1}. ${s}`).join('\n'));
  }

  const blind = ['- Work done by phone, WhatsApp or on site, unless it was entered in saifsys.'];
  if (unmatched?.length) blind.push(`- Mailboxes that match no saifsys login, shown on their own: ${unmatched.join(', ')}.`);
  blind.push('- People whose mailbox was not added: their email is not counted.');
  L.push('## What this report cannot see');
  L.push(blind.join('\n'));
  return L.join('\n\n');
}

// ---------- running one ----------

const setStep = (id, step) => db.prepare('UPDATE staff_audits SET step = ? WHERE id = ?').run(step, id);

async function run(id, from, to) {
  try {
    await setStep(id, 'Reading saifsys…');
    const s = await askSaifsys('audit', 'staff', { from, to });

    const boxes = await db.prepare('SELECT * FROM staff_audit_mailboxes ORDER BY id').all();
    const start = new Date(`${from}T00:00:00+04:00`);
    const end = new Date(new Date(`${to}T00:00:00+04:00`).getTime() + DAY);
    const mail = new Map();
    for (const [i, box] of boxes.entries()) {
      await setStep(id, `Counting emails ${i + 1} of ${boxes.length} (${box.email})…`);
      try {
        mail.set(box.email.toLowerCase(), { email: box.email, name: box.name, ...(await mailboxNumbers(box, start, end)) });
      } catch (e) {
        mail.set(box.email.toLowerCase(), { email: box.email, name: box.name, error: String(e.message).replace(/^Email: /, '').slice(0, 200) });
      }
    }

    // Each mailbox goes to the saifsys login with the same email; one that matches nobody
    // (a shared box like accounts@) gets a line of its own.
    const people = s.people.map((p) => ({ ...p, key: String(p.user_id) }));
    const used = new Set();
    for (const p of people) {
      const hit = (p.emails || []).find((e) => mail.has(e) && !used.has(e));
      if (hit) { p.mail = mail.get(hit); used.add(hit); }
    }
    const unmatched = [];
    for (const [email, m] of mail) {
      if (used.has(email)) continue;
      unmatched.push(email);
      people.push({ key: `mail:${email}`, user_id: null, name: m.name || email, job_title: null, roles: [], activity: null, owned: {}, mail: m });
    }
    const listed = pick(people);

    await setStep(id, 'Writing the comments…');
    let ai = null;
    try {
      const text = await ask(JSON.stringify(brief(listed, s.nobody)), { system: SYSTEM, model: MASTER_MODEL, maxTokens: 12000 });
      ai = parseJson(text);
    } catch (e) {
      console.error('[staff-audit] AI comments failed:', e.message);
    }

    const report = writeReport({ from, to, people: listed, nobody: s.nobody, ai, mailboxes: boxes.length, unmatched });
    const data = { people: listed, nobody: s.nobody, ai, officeIps: s.office_ips };
    await db.prepare(`UPDATE staff_audits SET status = 'done', step = NULL, report = ?, data = ?::jsonb, finished_at = extract(epoch from now())::bigint WHERE id = ?`)
      .run(report, JSON.stringify(data), id);
  } catch (e) {
    await db.prepare(`UPDATE staff_audits SET status = 'failed', step = NULL, error = ?, finished_at = extract(epoch from now())::bigint WHERE id = ?`)
      .run(String(e.message).slice(0, 500), id);
  }
}

// An audit still "running" after half an hour was cut off by a restart.
const tidy = () => db.prepare(`UPDATE staff_audits SET status = 'failed', step = NULL, error = 'Stopped part way (the server restarted). Please run it again.'
  WHERE status = 'running' AND created_at < extract(epoch from now())::bigint - 1800`).run();

const auditOut = (a, full) => ({
  id: a.id, from: a.from_date, to: a.to_date, status: a.status, step: a.step, error: a.error,
  createdAt: a.created_at, finishedAt: a.finished_at, ...(full ? { report: a.report } : {}),
});

// ---------- routes ----------

export const staffAuditRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

staffAuditRoutes.get('/', wrap(async (req, res) => {
  await tidy();
  const boxes = await db.prepare('SELECT * FROM staff_audit_mailboxes ORDER BY lower(coalesce(name, email))').all();
  const audits = await db.prepare('SELECT * FROM staff_audits ORDER BY id DESC LIMIT 30').all();
  res.json({ mailboxes: boxes.map(boxOut), audits: audits.map((a) => auditOut(a, false)) });
}));

staffAuditRoutes.post('/mailboxes', wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const name = String(req.body?.name || '').trim().slice(0, 80) || null;
  if (!validEmail(email)) throw bad('Please type a valid email address.');
  if (!password) throw bad('Please type the password.');
  const acc = await login(email, password);
  const row = await db.prepare(`INSERT INTO staff_audit_mailboxes (email, name, host, port, username, password_enc, checked_at)
    VALUES (?, ?, ?, ?, ?, ?, extract(epoch from now())::bigint)
    ON CONFLICT (email) DO UPDATE SET name = coalesce(EXCLUDED.name, staff_audit_mailboxes.name), host = EXCLUDED.host, port = EXCLUDED.port,
      username = EXCLUDED.username, password_enc = EXCLUDED.password_enc, checked_at = EXCLUDED.checked_at, error = NULL
    RETURNING *`).get(email, name, acc.host, acc.port, acc.username, acc.password_enc);
  res.json({ mailbox: boxOut(row) });
}));

staffAuditRoutes.post('/mailboxes/:id/test', wrap(async (req, res) => {
  const box = await db.prepare('SELECT * FROM staff_audit_mailboxes WHERE id = ?').get(Number(req.params.id));
  if (!box) throw bad('That mailbox is not on the list.', 404);
  res.json({ mailbox: boxOut(await testBox(box)) });
}));

staffAuditRoutes.delete('/mailboxes/:id', wrap(async (req, res) => {
  await db.prepare('DELETE FROM staff_audit_mailboxes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
}));

staffAuditRoutes.post('/audits', wrap(async (req, res) => {
  const today = dubaiDate();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.to || '') ? req.body.to : today;
  const days = Math.min(Math.max(Number(req.body?.days) || 30, 1), MAX_DAYS);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.from || '') ? req.body.from
    : new Date(new Date(`${to}T12:00:00Z`).getTime() - (days - 1) * DAY).toISOString().slice(0, 10);
  if (from > to) throw bad('The start date is after the end date.');
  if ((new Date(to) - new Date(from)) / DAY > MAX_DAYS) throw bad(`At most ${MAX_DAYS} days at a time.`);
  const busy = await db.prepare(`SELECT id FROM staff_audits WHERE status = 'running' AND created_at > extract(epoch from now())::bigint - 1800`).get();
  if (busy) throw bad('An audit is already running. Please wait for it to finish.', 409);
  const row = await db.prepare(`INSERT INTO staff_audits (from_date, to_date, step, created_by) VALUES (?, ?, 'Starting…', ?) RETURNING *`)
    .get(from, to, req.user.id);
  billAs({ userId: req.user.id, job: 'staff-audit' }, () => run(row.id, from, to)).catch(() => {});
  res.json({ audit: auditOut(row, false) });
}));

staffAuditRoutes.get('/audits/:id', wrap(async (req, res) => {
  await tidy();
  const a = await db.prepare('SELECT * FROM staff_audits WHERE id = ?').get(Number(req.params.id));
  if (!a) throw bad('That audit is gone.', 404);
  res.json({ audit: auditOut(a, true) });
}));

staffAuditRoutes.get('/audits/:id/pdf', wrap(async (req, res) => {
  const a = await db.prepare('SELECT * FROM staff_audits WHERE id = ?').get(Number(req.params.id));
  if (!a?.report) throw bad('That audit has no report yet.', 404);
  const title = `Staff audit ${a.from_date} to ${a.to_date}`;
  const pdf = await renderHtmlPdf({ title, markdown: a.report, date: new Date((a.finished_at || a.created_at) * 1000) });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${title}.pdf"`);
  res.end(Buffer.from(pdf));
}));

staffAuditRoutes.delete('/audits/:id', wrap(async (req, res) => {
  await db.prepare(`DELETE FROM staff_audits WHERE id = ? AND status <> 'running'`).run(Number(req.params.id));
  res.json({ ok: true });
}));
