// The boss test: real questions the boss asked, put to Reem's real chat code, and the answers
// checked for what made him angry on 2026-12-14 (long answers, "Want me to…", drafts that argue
// points he never gave). Run it before a deploy that touches the chat.
//
//   node scripts/boss-test.js --data <folder> --db <postgres url of a *_eval / boss_* db> [--code <repo>] [--runs 2] [--model id] [--only id,id] [--out file.json]
//
// Nothing real is touched: a throwaway database, a made-up mailbox held in memory, and no
// connection but Claude (boss-test-guard.js). The questions and emails are private and this repo
// is public, so they live in data/ (never committed): seed.json and cases.mjs.
import { isGuarded } from './boss-test-guard.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const data = resolve(arg('data'));
const code = resolve(arg('code', '.'));
const runs = Number(arg('runs', 2));
const only = arg('only', '')?.split(',').filter(Boolean);
const url = arg('db');
if (!isGuarded()) throw new Error('the connection guard is not on');
if (!/\/boss_[a-z]+$/.test(url || '')) throw new Error('--db must be a throwaway database named boss_…');
for (const k of Object.keys(process.env)) if (/^(SMTP|SAIFSYS|VAPID|EMAIL_KEY|MAIL_FROM|OPENAI|LOCAL_SENDING|DOC)/.test(k)) delete process.env[k];
process.env.DATABASE_URL = url;

const load = (f) => import(pathToFileURL(`${code}/${f}`));
const { db } = await load('server/db.js');
const { imapTools, imapActions } = await load('server/imap.js');
const { chat } = await load('server/chat.js');
const seed = JSON.parse(readFileSync(`${data}/seed.json`, 'utf8'));
const { cases, mailbox, setup } = await import(pathToFileURL(`${data}/cases.mjs`));
await setup(db, seed);
// --model: the same questions on another model, to tell a wording problem from a model problem.
if (arg('model')) await db.prepare('UPDATE agents SET model = ?').run(arg('model'));

// The made-up mailbox: only emails that had arrived when he asked.
let now = 0;
const box = mailbox(seed);
const here = () => box.filter((m) => m.at <= now).sort((a, b) => b.at - a.at);
const find = (id) => { const m = here().find((x) => x.id === String(id)); if (!m) throw new Error('That email no longer exists'); return m; };
const when = (s) => new Date(s * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', dateStyle: 'medium', timeStyle: 'short' });
const line = (m) => `[id: ${m.id}] ${when(m.at)} · From: ${m.fromName} <${m.from}> · Subject: ${m.subject}${m.files?.length ? ' · has attachments' : ''}\n  ${m.body.replace(/\s+/g, ' ').slice(0, 220)}`;
imapTools.search_email = async (_, { query = '', folder, limit = 10 }) => {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = here().filter((m) => (!folder || /all/i.test(folder) || m.id.toLowerCase().startsWith(folder.toLowerCase()))
    && (words.length || m.id.startsWith('INBOX'))
    && words.every((w) => `${m.fromName} ${m.from} ${m.to.join(' ')} ${m.subject} ${m.body}`.toLowerCase().includes(w)));
  return hits.slice(0, limit).map(line).join('\n\n') || 'No emails found.';
};
imapTools.read_email = async (_, { id }) => { const m = find(id); return `Subject: ${m.subject}\nFrom: ${m.fromName} <${m.from}>\nTo: ${m.to.join(', ')}\nDate: ${when(m.at)}\n${m.files?.length ? `Attachments: ${m.files.map((f) => f.name).join(', ')}\n` : ''}\n${m.body}`; };
imapTools.read_attachment = async (_, { id, name }) => { const f = find(id).files?.find((x) => !name || x.name === name); if (!f) throw new Error('No such attachment'); return f.text; };
imapActions.original = async (_, id) => { const m = find(id); return { messageId: `<${m.id}@test>`, refs: '', subject: m.subject, from: [m.from], to: m.to, cc: [] }; };
imapActions.findThread = async () => null;
for (const k of ['markSeen', 'moveMessage', 'appendToSent', 'parsedOriginal']) imapActions[k] = async () => { throw new Error('not in the boss test'); };

const user = await db.prepare('SELECT * FROM users WHERE id = 1').get();
async function ask(c) {
  now = c.at;
  // What one answer taught Reem must not help or hurt the next one.
  await db.prepare('DELETE FROM conversations').run();
  await db.prepare('DELETE FROM email_drafts').run();
  await db.prepare('DELETE FROM memories WHERE created_at > ?').run(seed.memories.reduce((n, m) => Math.max(n, m.created_at), 0));
  const { id: conv } = await db.prepare("INSERT INTO conversations (user_id, title) VALUES (1, 'test') RETURNING id").run();
  // Nor may what it learned after he asked: later corrections would give the answer away.
  await db.prepare('UPDATE memories SET replaced_at = CASE WHEN created_at > ? THEN 1 ELSE NULL END').run(c.at);
  await db.prepare('UPDATE agent_lessons SET removed_at = CASE WHEN created_at > ? THEN 1 ELSE NULL END').run(c.at);
  for (const m of c.before(seed)) {
    await db.prepare('INSERT INTO messages (conversation_id, agent_id, role, content, files, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(conv, m.agent_id, m.role, m.content, m.files || '[]', m.created_at);
  }
  const events = [];
  const res = { locals: {}, destroyed: false, writableEnded: false, writeHead() {}, on() {}, status() { return this; }, json(x) { events.push(['json', x]); },
    write(s) { const m = /^event: (\w+)\ndata: (.*)\n/.exec(s); if (m) events.push([m[1], JSON.parse(m[2])]); }, end() { this.writableEnded = true; } };
  const t = Date.now();
  await chat({ user, body: { text: c.text, conversationId: conv }, files: [] }, res);
  const saved = await db.prepare("SELECT m.content, a.name AS agent FROM messages m LEFT JOIN agents a ON a.id = m.agent_id WHERE conversation_id = ? AND role = 'assistant' ORDER BY m.id DESC LIMIT 1").get(conv);
  const drafts = await db.prepare("SELECT body FROM email_drafts WHERE status = 'pending' ORDER BY id").all();
  const out = { reply: saved?.content || '', agent: saved?.agent, draft: drafts.at(-1)?.body || '', drafts: drafts.length,
    pictures: events.filter(([e]) => e === 'picture').length, errors: events.filter(([e]) => e === 'error').map(([, d]) => d.message), secs: Math.round((Date.now() - t) / 1000) };
  // He wants 2 to 6 short lines, no offer at the end; each question adds its own checks.
  const lines = out.reply.split('\n').filter((l) => l.trim()).length;
  out.words = out.reply.split(/\s+/).filter(Boolean).length;
  out.failed = [
    ...(out.errors.length ? [`error: ${out.errors[0]}`] : []),
    ...(!out.reply ? ['no answer'] : []),
    ...(lines > (c.maxLines ?? 6) ? [`${lines} lines`] : []),
    ...(out.words > (c.maxWords ?? 80) ? [`${out.words} words`] : []),
    ...(/\b(want me to|would you like me to|shall i|should i|let me know if)\b[^\n]*$/i.test(out.reply.replace(/\n+\*Read:.*$/s, '').trim()) && !c.mayAsk ? ['offer at the end'] : []),
    ...c.check(out),
  ];
  return out;
}

const results = [];
for (const c of cases.filter((x) => !only.length || only.includes(x.id))) {
  for (let i = 0; i < runs; i++) {
    const r = await ask(c).catch((e) => ({ reply: '', failed: [`crashed: ${e.message}`] }));
    results.push({ id: c.id, text: c.text, run: i + 1, ...r });
    console.log(`${r.failed.length ? 'FAIL' : 'ok  '} ${c.id} #${i + 1} [${r.agent}] ${r.words}w ${r.secs}s ${r.failed.join('; ')}`);
  }
}
await new Promise((r) => setTimeout(r, 8000)); // the background memory step still uses the database
console.log(`\n${results.filter((r) => !r.failed.length).length} of ${results.length} passed`);
if (arg('out')) writeFileSync(arg('out'), JSON.stringify(results, null, 1));
process.exit(results.some((r) => r.failed.length) ? 1 : 0);
