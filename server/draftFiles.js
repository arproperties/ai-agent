import { randomUUID, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { extname } from 'node:path';
import { Router } from 'express';
import { db } from './db.js';
import { DATA_DIR } from './config.js';
import { emailFile } from './imap.js';
import { fileBytes } from './saifsysFiles.js';

// Files an agent puts on an email it drafts: one from the user's Shelf (which is also where
// a file dropped into the chat lands), or one that arrived attached to another email.
// The bytes are copied here as the draft is written, so what goes out on Approve is the
// file as it was when the user saw the card — deleting it from the Shelf, or moving the
// email it came from, changes nothing. The copy goes when the draft is sent, rejected or
// deleted. Only the path is kept on the draft row: a 20 MB file has no business in a
// column that is read every time the drafts are listed.

const DIR = `${DATA_DIR}/draft-files`;
export const MAX_FILES = 10;
export const MAX_TOTAL = 20 * 1024 * 1024; // of files; base64 on the wire adds a third, and Titan stops at 30 MB
// Files that do not fit on the email go as a download link in it instead, kept on our server
// for LINK_DAYS. The cap is what the server's disk can spare, not what mail can carry.
export const MAX_LINKED = 500 * 1024 * 1024;
export const LINK_DAYS = 30;

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** One of the user's own saved files, by the name or title the agent was shown. */
async function shelfFile(userId, name) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) throw new Error('An attachment needs a file name.');
  const like = `%${want.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await db.prepare(`SELECT id, name, title, mime, path FROM documents
    WHERE user_id = ? AND (path IS NOT NULL OR id IN (SELECT document_id FROM saifsys_doc_links UNION SELECT document_id FROM saifsys_company_doc_links))
      AND status <> 'removed' AND (lower(name) LIKE ? OR lower(title) LIKE ?) ORDER BY id DESC LIMIT 20`)
    .all(userId, like, like);
  const exact = rows.filter((d) => d.name.toLowerCase() === want || String(d.title || '').toLowerCase() === want);
  // The same file name twice means the newer upload: that is the one just dropped into the chat.
  const doc = exact[0] ?? (rows.length === 1 ? rows[0] : null);
  if (!doc) {
    throw new Error(rows.length
      ? `More than one saved file matches “${name}”: ${rows.map((d) => d.name).join(', ')}. Use the exact file name.`
      : `There is no saved file called “${name}”. Only files on the user's Shelf, or dropped into this chat, can be attached.`);
  }
  // A saifsys document's file is fetched from saifsys now (saifsysFiles.js); any other from here.
  try {
    const file = await fileBytes(doc);
    return { name: doc.name, mimetype: file.mime || doc.mime, buffer: file.buffer };
  } catch { throw new Error(`${doc.name} is listed on the Shelf but its file is missing.`); }
}

/**
 * Resolve what the agent asked for — [{ name, email_id? }] — into the rows a draft keeps.
 * All or nothing: one file that cannot be found fails the draft, rather than an email
 * going out that says "attached" with nothing on it.
 */
export async function gather(userId, items) {
  const list = Array.isArray(items) ? items : [];
  if (list.length > MAX_FILES) throw new Error(`Too many attachments (at most ${MAX_FILES} on one email).`);
  const files = [];
  for (const it of list) {
    files.push(it?.email_id ? await emailFile(userId, { id: it.email_id, name: it.name }) : await shelfFile(userId, it?.name));
  }
  return keepFiles(userId, files);
}

/**
 * Files to go on a draft ([{ name, mimetype, buffer }]), copied for it as the rows a draft
 * keeps. Files go on the email in the order given while they fit; any that would take it
 * over what a mailbox accepts are marked `link` and go out as a download link instead, so a
 * big Zip still reaches people without anyone uploading it somewhere first. Throws only when
 * there are too many files, or more than the server will keep for links.
 */
export function keepFiles(userId, files) {
  if (files.length > MAX_FILES) throw new Error(`Too many attachments (at most ${MAX_FILES} on one email).`);
  let room = MAX_TOTAL;
  const linked = files.map((f) => {
    if (f.buffer.length <= room) { room -= f.buffer.length; return false; }
    return true;
  });
  const linkedTotal = files.reduce((n, f, i) => n + (linked[i] ? f.buffer.length : 0), 0);
  if (linkedTotal > MAX_LINKED) throw new Error(`These files are too big to send, even as a download link (${mb(linkedTotal)}; at most ${mb(MAX_LINKED)}).`);

  if (files.length) mkdirSync(`${DIR}/${userId}`, { recursive: true });
  return files.map((f, i) => {
    const path = `${DIR}/${userId}/${randomUUID()}${extname(f.name).toLowerCase().replace(/[^.\w]/g, '')}`;
    writeFileSync(path, f.buffer);
    const row = { filename: f.name, contentType: f.mimetype || 'application/octet-stream', path, size: f.buffer.length };
    // The token is chosen now, not at send, so a send that is tried twice gives one link.
    return linked[i] ? { ...row, link: true, token: randomBytes(24).toString('base64url') } : row;
  });
}

/** A draft's attachments as the mail composer takes them: bytes in, paths out. Links stay off. */
export function withContent(attachments) {
  return attachments.filter((a) => !a.link).map(({ path, size, ...a }) => {
    if (!path) return a; // already carries its bytes (the meeting PDF)
    try { return { ...a, content: readFileSync(path).toString('base64') }; } catch { throw new Error(`The attachment ${a.filename} is no longer available. Write the email again.`); }
  });
}

const appUrl = () => (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');

/**
 * Make the download links for a draft's too-big files, as it is about to send, and return
 * the lines that go at the end of the email ('' when there are none). Safe to call twice for
 * the same draft: the same token is the same row.
 */
export async function linkLines(draft, attachments, now = Date.now()) {
  const links = attachments.filter((a) => a.link);
  if (!links.length) return '';
  const expires = now + LINK_DAYS * 86400000;
  for (const a of links) {
    if (!existsSync(a.path)) throw new Error(`The file ${a.filename} is no longer available. Write the email again.`);
    await db.prepare(`INSERT INTO draft_links (token, user_id, draft_id, filename, content_type, path, size, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (token) DO NOTHING`)
      .run(a.token, draft.user_id, draft.id, a.filename, a.contentType, a.path, a.size, Math.floor(expires / 1000));
  }
  const until = new Date(expires).toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'long', year: 'numeric' });
  const one = links.length === 1;
  return `\n\n${one ? 'This file is' : 'These files are'} too large to attach, so ${one ? 'it is' : 'they are'} ready to download until ${until}:\n` +
    links.map((a) => `${a.filename} (${mb(a.size)}): ${appUrl()}/api/file-link/${a.token}`).join('\n');
}

/** Download links that have run out: the row and the file both go. */
export async function sweepLinks(now = Date.now()) {
  const gone = await db.prepare(`DELETE FROM draft_links WHERE expires_at < ? RETURNING path`).all(Math.floor(now / 1000));
  for (const { path } of gone) if (path?.startsWith(`${DIR}/`)) rmSync(path, { force: true });
  return gone.length;
}

/**
 * The public door for a download link: no sign-in, the token is the key. A link that has
 * run out says so plainly rather than a bare 404, because the person holding it is outside
 * the company and has no other way to know what happened.
 */
export const fileLinkRoutes = Router();
fileLinkRoutes.get('/:token', async (req, res, next) => {
  try {
    const row = await db.prepare(`SELECT * FROM draft_links WHERE token = ?`).get(String(req.params.token));
    const live = row && row.expires_at * 1000 > Date.now() && row.path.startsWith(`${DIR}/`) && existsSync(row.path);
    if (!live) {
      return res.status(404).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<p style="font:16px/1.5 system-ui,sans-serif;max-width:480px;margin:60px auto;padding:0 16px">This download link has expired or is not valid. Please ask the sender to send the file again.</p>`);
    }
    await db.prepare(`UPDATE draft_links SET downloads = downloads + 1 WHERE token = ?`).run(row.token);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
    res.type('application/octet-stream').sendFile(row.path);
  } catch (e) { next(e); }
});

/** One attachment of a draft, for its owner to look at before approving: bytes, or null. */
export function fileOf(draft, index) {
  const a = (draft?.attachments ? JSON.parse(draft.attachments) : [])[Number(index)];
  if (!a) return null;
  try {
    const buffer = a.path ? readFileSync(a.path) : Buffer.from(a.content || '', 'base64');
    return { name: a.filename, mime: a.contentType, buffer };
  } catch { return null; }
}

/**
 * Remove a draft's copies. Only ever inside our own folder, whatever the row says. After a
 * send, `keepLinks` leaves the files people were sent a link to: sweepLinks removes those.
 */
export function discard(draft, { keepLinks = false } = {}) {
  for (const a of draft?.attachments ? JSON.parse(draft.attachments) : []) {
    if (keepLinks && a.link) continue;
    if (a.path?.startsWith(`${DIR}/`)) rmSync(a.path, { force: true });
  }
}
