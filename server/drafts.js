import { existsSync } from 'node:fs';
import { db } from './db.js';

// An email an agent wrote, waiting for its owner. Nothing here sends anything — the whole
// point of this module is that writing an email and sending one are two separate acts with
// a human between them. server/outbox.js is the other half.

export const MAX_RECIPIENTS = Number(process.env.EMAIL_MAX_RECIPIENTS) || 50;

const ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });

/** A list of bare, lowercased, deduped addresses — or a 400 naming the one that is wrong. */
export function cleanAddresses(value, label) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,;]/);
  const list = raw
    .map((a) => String(a).trim().replace(/^.*<|>.*$/g, '').trim().toLowerCase())
    .filter(Boolean);
  for (const a of list) if (!ADDRESS.test(a)) throw fail(400, `${label} is not a valid email address: ${a}`);
  return [...new Set(list)];
}

export async function createDraft(userId, {
  agentId = null, conversationId = null, to, cc = [], subject = '', body = '',
  inReplyTo = null, refs = null, replyToId = null, from = null, attachments = [], sendAt = null,
}) {
  const toList = cleanAddresses(to, 'To');
  const ccList = cleanAddresses(cc, 'Cc');
  if (!toList.length) throw fail(400, 'A draft needs at least one recipient');
  // Together, not each: ten recipients is ten people receiving it, wherever their address sits.
  if (toList.length + ccList.length > MAX_RECIPIENTS) throw fail(400, `Too many recipients (at most ${MAX_RECIPIENTS} across To and Cc)`);

  const { id } = await db.prepare(
    `INSERT INTO email_drafts (user_id, agent_id, conversation_id, to_addrs, cc_addrs, subject, body, in_reply_to, refs, reply_to_id, from_addr, attachments, send_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(
    userId, agentId, conversationId,
    JSON.stringify(toList), JSON.stringify(ccList),
    String(subject || '').slice(0, 200), String(body || '').slice(0, 20000),
    inReplyTo, refs, replyToId, from,
    attachments.length ? JSON.stringify(attachments) : null,
    // Only a suggestion on a waiting draft, so one that has already passed is simply dropped.
    sendAt && Number(sendAt) > nowSec() ? Math.floor(Number(sendAt)) : null,
  );
  return getDraft(userId, id);
}

const nowSec = () => Math.floor(Date.now() / 1000);
const YEAR = 366 * 86400;

/** A "send later" time the person picked, as epoch seconds: in the future and within a year. */
export function cleanSendAt(value) {
  const t = Math.floor(Number(value));
  if (!Number.isFinite(t) || t <= 0) throw fail(400, 'Pick a date and time to send it');
  if (t <= nowSec() + 30) throw fail(400, 'That time has already passed. Pick a later one, or Send now.');
  if (t > nowSec() + YEAR) throw fail(400, 'Pick a time within the next year');
  return t;
}

export const getDraft = (userId, id) =>
  db.prepare('SELECT * FROM email_drafts WHERE id = ? AND user_id = ?').get(Number(id), userId);

export function listDrafts(userId, { conversationId = null, status = null } = {}) {
  return db.prepare(`SELECT * FROM email_drafts
    WHERE user_id = ?
      AND (?::int IS NULL OR conversation_id = ?::int)
      AND (?::text IS NULL OR status = ?::text)
    ORDER BY id DESC LIMIT 100`)
    .all(userId, conversationId, conversationId, status, status);
}

/**
 * The person fixing a word themselves rather than asking the agent to write it again. Only
 * while it is waiting: once approved, what they approved is what goes. The same checks as a
 * new draft, so an edit cannot get past what the agent could not.
 */
export async function editDraft(userId, id, { to, cc, subject, body }) {
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  if (d.status !== 'pending') throw fail(409, `This draft is already ${d.status}`);
  const toList = to === undefined ? JSON.parse(d.to_addrs) : cleanAddresses(to, 'To');
  const ccList = cc === undefined ? JSON.parse(d.cc_addrs) : cleanAddresses(cc, 'Cc');
  if (!toList.length) throw fail(400, 'A draft needs at least one recipient');
  if (toList.length + ccList.length > MAX_RECIPIENTS) throw fail(400, `Too many recipients (at most ${MAX_RECIPIENTS} across To and Cc)`);

  // Guarded on pending in the statement itself: an approve tapped in another tab between the
  // read and this write must not have its email changed underneath it.
  const { changes } = await db.prepare(
    `UPDATE email_drafts SET to_addrs = ?, cc_addrs = ?, subject = ?, body = ? WHERE id = ? AND status = 'pending'`
  ).run(
    JSON.stringify(toList), JSON.stringify(ccList),
    String(subject ?? d.subject ?? '').slice(0, 200), String(body ?? d.body ?? '').slice(0, 20000),
    d.id,
  );
  if (changes !== 1) throw fail(409, 'This draft has already been decided');
  return getDraft(userId, id);
}

/**
 * The user's decision. Made once: a decided draft never goes back to pending, except a
 * booked one the person cancels (unscheduleDraft). sendAt books it for later; without it,
 * approving sends now, whatever Reem suggested (an older app has only a Send button).
 */
export async function decideDraft(userId, id, approved, { sendAt = null } = {}) {
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  if (d.status !== 'pending') throw fail(409, `This draft is already ${d.status}`);
  // The read above is only for the message. The decision itself is this one statement:
  // two tabs tapping at once both pass the check, and only one of them changes a row.
  const { changes } = await db.prepare(
    `UPDATE email_drafts SET status = ?, send_at = ?, decided_at = extract(epoch from now())::bigint WHERE id = ? AND status = 'pending'`
  ).run(approved ? 'approved' : 'rejected', approved && sendAt != null ? cleanSendAt(sendAt) : null, d.id);
  if (changes !== 1) throw fail(409, 'This draft has already been decided');
  return getDraft(userId, id);
}

// A booked email that has not gone yet: approved, with its time still ahead.
const BOOKED = `status = 'approved' AND send_at > extract(epoch from now())::bigint`;

/** Moving a booked email to another time. Only while it is still waiting for its time. */
export async function rescheduleDraft(userId, id, sendAt) {
  const t = cleanSendAt(sendAt);
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  const { changes } = await db.prepare(`UPDATE email_drafts SET send_at = ? WHERE id = ? AND ${BOOKED}`).run(t, d.id);
  if (changes !== 1) throw fail(409, 'This email is no longer waiting for a time: it may already have gone');
  return getDraft(userId, id);
}

/**
 * Cancelling a booked send. The email is not thrown away: it goes back to waiting, so the
 * person can change it, send it now, book another time or reject it. Guarded on the time
 * still being ahead, so it can never pull back one the outbox has already claimed.
 */
export async function unscheduleDraft(userId, id) {
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  const { changes } = await db.prepare(
    `UPDATE email_drafts SET status = 'pending', send_at = NULL, decided_at = NULL WHERE id = ? AND ${BOOKED}`
  ).run(d.id);
  if (changes !== 1) throw fail(409, 'This email is no longer waiting for a time: it may already have gone');
  return getDraft(userId, id);
}

/**
 * An agent taking back its own draft when it has written a corrected one, so the person is
 * not left with two versions to tell apart. Only one still waiting: once they have decided,
 * it is theirs. Returns the withdrawn draft, or null when there was nothing to withdraw.
 */
export async function withdrawDraft(userId, id) {
  const { changes } = await db.prepare(
    `UPDATE email_drafts SET status = 'rejected', decided_at = extract(epoch from now())::bigint
     WHERE id = ? AND user_id = ? AND status = 'pending'`
  ).run(Number(id), userId);
  return changes === 1 ? getDraft(userId, id) : null;
}

// Only a settled draft can be hidden or deleted: one still waiting needs a decision, and
// one approved or sending is in the outbox's hands.
const SETTLED = ['sent', 'failed', 'rejected'];

export async function hideDraft(userId, id, hidden) {
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  if (!SETTLED.includes(d.status)) throw fail(409, 'Approve or reject this email first');
  await db.prepare('UPDATE email_drafts SET hidden = ? WHERE id = ?').run(!!hidden, d.id);
  return getDraft(userId, id);
}

export async function deleteDraft(userId, id) {
  const d = await getDraft(userId, id);
  if (!d) throw fail(404, 'Draft not found');
  if (!SETTLED.includes(d.status)) throw fail(409, 'Approve or reject this email first');
  await db.prepare('DELETE FROM email_drafts WHERE id = ?').run(d.id);
}

export const draftOut = (d) => d && {
  id: d.id,
  agentId: d.agent_id,
  conversationId: d.conversation_id,
  to: JSON.parse(d.to_addrs),
  cc: JSON.parse(d.cc_addrs),
  subject: d.subject,
  body: d.body,
  status: d.status,
  error: d.error,
  messageId: d.message_id,
  isReply: !!d.in_reply_to,
  // Whether the email it answers goes underneath when it is sent (outbox.js).
  quotes: !!d.reply_to_id,
  createdAt: d.created_at,
  sentAt: d.sent_at,
  // Epoch seconds. On an approved draft: when it will go. On a waiting one: Reem's suggestion.
  sendAt: d.send_at ?? null,
  hidden: !!d.hidden,
  from: d.from_addr,
  attachments: d.attachments ? JSON.parse(d.attachments).map((a) => a.filename) : [],
  // The same list with what the card needs to show each one. `here` is whether the file can
  // still be opened: the copy is removed once the email is sent or rejected.
  files: d.attachments ? JSON.parse(d.attachments).map((a) => ({
    name: a.filename,
    size: a.size ?? (a.content ? Math.floor(a.content.length * 0.75) : null),
    here: a.path ? existsSync(a.path) : !!a.content,
    link: !!a.link, // too big for the email: goes as a download link in it (draftFiles.js)
  })) : [],
};

// ---------- the record, and the limit ----------
// Titan caps outbound mail per mailbox per day. Going over does not bounce one message, it
// gets the mailbox throttled, so the limit lives here and is checked before every send.
// Over the limit is not an error: the draft stays approved and the outbox comes back to it.

export const PER_HOUR = Number(process.env.EMAIL_SEND_PER_HOUR) || 20;
export const PER_DAY = Number(process.env.EMAIL_SEND_PER_DAY) || 100;

export async function logAction(userId, { agentId = null, action, draftId = null, recipients = null, target = null, messageId = null, ok = true, error = null }) {
  await db.prepare(
    `INSERT INTO email_action_log (user_id, agent_id, action, draft_id, recipients, target, message_id, ok, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId, agentId, action, draftId,
    recipients == null ? null : typeof recipients === 'string' ? recipients : JSON.stringify(recipients),
    target, messageId, ok, error ? String(error).slice(0, 500) : null,
  );
}

export async function sendQuota(userId) {
  const now = Math.floor(Date.now() / 1000);
  const rows = await db.prepare(
    `SELECT created_at FROM email_action_log
     WHERE user_id = ? AND action = 'send' AND ok AND created_at > ? ORDER BY created_at`
  ).all(userId, now - 86400);

  const hourly = rows.filter((r) => r.created_at > now - 3600);
  const hour = hourly.length;
  const day = rows.length;
  const allowed = hour < PER_HOUR && day < PER_DAY;

  // When the next slot frees: the oldest send still inside whichever window is full.
  let retryInSeconds = 0;
  if (!allowed) {
    const hourWait = hour >= PER_HOUR ? hourly[0].created_at + 3600 - now : 0;
    const dayWait = day >= PER_DAY ? rows[0].created_at + 86400 - now : 0;
    retryInSeconds = Math.max(1, hourWait, dayWait);
  }
  return { hour, day, perHour: PER_HOUR, perDay: PER_DAY, allowed, retryInSeconds };
}

export const actionLog = (userId, limit = 100) =>
  db.prepare('SELECT * FROM email_action_log WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, Math.min(Number(limit) || 100, 500));
