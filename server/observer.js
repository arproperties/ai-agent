import { Router, json } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { extname } from 'node:path';
import { db, tx } from './db.js';
import { DATA_DIR } from './config.js';

// The door the WhatsApp observer comes in by. The observer is a separate program that watches
// WhatsApp and posts each message (and its files) here; Reem only keeps them, in
// observer_messages and observer_attachments. No AI, nothing sent back to anyone.
//
// Locked with a shared key: OBSERVER_KEY in .env here, sent by the observer in the
// X-Observer-Key header. Empty or missing = the door answers 503 and lets nobody in.
//
// POST /api/from-observer/messages
// { "messages": [ { "id", "chat", "from_name", "from_number", "sent_at", "text",
//                   "attachments": [ { "name", "mime", "data_base64" } ] } ] }
// The same "id" sent twice is kept once, so the observer can safely send again after a failure.

const KEY = () => String(process.env.OBSERVER_KEY || '').trim();
const FILE_DIR = `${DATA_DIR}/uploads/observer`;
const MAX_FILE_MB = 25;
const MAX_MESSAGES = 100;

function sameKey(given, key) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Mount in front of the router: checks the key. */
export function fromObserver(req, res, next) {
  if (!KEY()) return res.status(503).json({ error: 'The observer door is not switched on yet: OBSERVER_KEY is missing from .env.' });
  if (!sameKey(req.get('X-Observer-Key'), KEY())) return res.status(401).json({ error: 'Not authorised' });
  next();
}

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

// Unix seconds from an ISO date, unix seconds or unix milliseconds; now when missing or unreadable.
function seconds(v) {
  if (v == null || v === '') return Math.floor(Date.now() / 1000);
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const n = Number(v);
    return Math.floor(n > 1e12 ? n / 1000 : n);
  }
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.floor(t / 1000) : Math.floor(Date.now() / 1000);
}

// Only the safe letters of a file name; what the observer calls it is kept in the table as is.
const safeExt = (name) => extname(name).toLowerCase().replace(/[^.\w]/g, '').slice(0, 12);

/** Checks one message and its files before anything is saved, so a bad one stops the whole post. */
export function readMessage(m, i) {
  if (!m || typeof m !== 'object') throw bad(`Message ${i + 1} is not an object.`);
  const id = text(m.id, 200);
  if (!id) throw bad(`Message ${i + 1} has no "id".`);
  const files = (Array.isArray(m.attachments) ? m.attachments : []).map((a, j) => {
    const data = String(a?.data_base64 || '').replace(/^data:[^,]*,/, '');
    if (!data) throw bad(`Message ${i + 1}, attachment ${j + 1} has no "data_base64".`);
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length) throw bad(`Message ${i + 1}, attachment ${j + 1} is empty.`);
    if (bytes.length > MAX_FILE_MB * 1024 * 1024) throw Object.assign(new Error(`Message ${i + 1}, attachment ${j + 1} is over ${MAX_FILE_MB} MB.`), { status: 413 });
    return { name: text(a.name, 255) || `file-${j + 1}`, mime: text(a.mime, 120) || 'application/octet-stream', bytes };
  });
  return {
    id,
    chat: text(m.chat, 255),
    fromName: text(m.from_name, 255),
    fromNumber: String(m.from_number ?? '').replace(/\D/g, '').slice(0, 20),
    sentAt: seconds(m.sent_at),
    body: text(m.text, 20000),
    files,
  };
}

/** Keeps one message; false when that id was already kept. */
export async function keepMessage(m) {
  const written = [];
  try {
    return await tx(async () => {
      const row = await db.prepare(
        `INSERT INTO observer_messages (msg_id, chat, from_name, from_number, sent_at, body)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (msg_id) DO NOTHING RETURNING id`,
      ).run(m.id, m.chat, m.fromName, m.fromNumber, m.sentAt, m.body);
      if (!row.changes) return false;
      if (m.files.length) mkdirSync(`${FILE_DIR}/${row.id}`, { recursive: true });
      for (const [n, f] of m.files.entries()) {
        const path = `${FILE_DIR}/${row.id}/${n + 1}${safeExt(f.name)}`;
        writeFileSync(path, f.bytes);
        written.push(path);
        await db.prepare('INSERT INTO observer_attachments (message_id, name, mime, size, path) VALUES (?, ?, ?, ?, ?)')
          .run(row.id, f.name, f.mime, f.bytes.length, path);
      }
      return true;
    });
  } catch (err) {
    for (const p of written) rmSync(p, { force: true }); // the row was rolled back, so its files go too
    throw err;
  }
}

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export const observerRoutes = Router();
// Files come as base64, a third bigger than the file, so the body may be well over 1 MB.
observerRoutes.use(json({ limit: '40mb' }));

observerRoutes.post('/messages', wrap(async (req, res) => {
  const list = Array.isArray(req.body?.messages) ? req.body.messages : null;
  if (!list?.length) throw bad('Send { "messages": [ ... ] } with at least one message.');
  if (list.length > MAX_MESSAGES) throw bad(`At most ${MAX_MESSAGES} messages in one post.`);
  const messages = list.map(readMessage);
  let saved = 0;
  for (const m of messages) if (await keepMessage(m)) saved += 1;
  res.json({ ok: true, saved, skipped: messages.length - saved });
}));

observerRoutes.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'That post is too big: 40 MB at most. Send fewer files in one post.' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The body is not valid JSON.' });
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  next(err);
});

// ---- The master's screen (Settings → WhatsApp observer): read only. ----

// Shown in the page (pictures, PDFs, voice notes, videos); anything else is downloaded,
// so a file someone sent on WhatsApp never runs as a page on Reem's own address.
const INLINE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|audio\/[\w.+-]+|video\/(mp4|webm|quicktime))$/;

/** The chats the observer has sent, newest first, each with its last message. */
export async function observedChats(q = '') {
  const like = `%${q}%`;
  return db.prepare(
    `SELECT chat, MAX(sent_at) AS last_at, COUNT(*)::int AS count,
            (ARRAY_AGG(CASE WHEN body = '' THEN '[file]' ELSE body END ORDER BY sent_at DESC, id DESC))[1] AS last_body,
            (ARRAY_AGG(from_name ORDER BY sent_at DESC, id DESC))[1] AS last_from
       FROM observer_messages
      WHERE (? = '' OR chat ILIKE ? OR from_name ILIKE ? OR from_number LIKE ? OR body ILIKE ?)
      GROUP BY chat ORDER BY MAX(sent_at) DESC LIMIT 300`,
  ).all(q, like, like, like, like);
}

/** One chat's last 500 messages, oldest first, each with its files (never their path on disk). */
export async function observedMessages(chat) {
  const rows = await db.prepare(
    `SELECT * FROM (SELECT id, from_name, from_number, sent_at, body FROM observer_messages
                     WHERE chat = ? ORDER BY sent_at DESC, id DESC LIMIT 500) m ORDER BY sent_at, id`,
  ).all(chat);
  if (!rows.length) return [];
  const files = await db.prepare(
    `SELECT id, message_id, name, mime, size FROM observer_attachments WHERE message_id = ANY(?::int[]) ORDER BY id`,
  ).all(rows.map((r) => r.id));
  for (const r of rows) r.files = files.filter((f) => f.message_id === r.id).map(({ message_id, ...f }) => ({ ...f, inline: INLINE.test(f.mime) }));
  return rows;
}

export const observerViewRoutes = Router();
observerViewRoutes.get('/chats', wrap(async (req, res) => {
  res.json({ chats: await observedChats(String(req.query.q || '').trim()) });
}));
observerViewRoutes.get('/messages', wrap(async (req, res) => {
  res.json({ messages: await observedMessages(String(req.query.chat ?? '')) });
}));
observerViewRoutes.get('/files/:id', wrap(async (req, res) => {
  const f = await db.prepare('SELECT name, mime, path FROM observer_attachments WHERE id = ?').get(Number(req.params.id) || 0);
  if (!f) return res.status(404).json({ error: 'Not found' });
  const inline = !req.query.download && INLINE.test(f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.type(inline ? f.mime : 'application/octet-stream').sendFile(f.path, { dotfiles: 'allow' }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'That file is no longer on the server.' });
  });
}));
