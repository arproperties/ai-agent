import { db } from './db.js';

// "Report this answer", under every reply of Riley and the other agents: the admins are told, and find the
// answer with the note in the Activity log. The answer is copied, so it is still there when the chat is deleted.
// The Play Store asks for this of any app that answers people.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

/** A reply in their own chat reported to the admins. Reported again: the note is replaced, and nobody is told twice. */
export async function reportReply(user, messageId, note, push) {
  const m = await db.prepare(`SELECT m.id, m.agent_id, m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = ? AND c.user_id = ? AND m.role = 'assistant'`).get(Number(messageId) || 0, user.id);
  if (!m) throw bad('That answer is not there any more.', 404);
  const why = String(note ?? '').trim().slice(0, 500) || null;
  const before = await db.prepare('SELECT id FROM reply_reports WHERE message_id = ? AND user_id = ?').get(m.id, user.id);
  if (before) {
    await db.prepare('UPDATE reply_reports SET note = coalesce(?, note) WHERE id = ?').run(why, before.id);
    return { ok: true };
  }
  await db.prepare('INSERT INTO reply_reports (message_id, user_id, agent_id, note, reply) VALUES (?, ?, ?, ?, ?)').run(m.id, user.id, m.agent_id, why, m.content);
  try {
    const admins = (await db.prepare("SELECT id FROM users WHERE role = 'master' AND NOT disabled AND id <> ?").all(user.id)).map((u) => u.id);
    const send = push || (await import('./push.js')).sendPush;
    if (admins.length) await send(admins, { title: `${user.name} reported an answer`, body: why || m.content.slice(0, 120), url: '/?log=1', tag: `reply-report-${m.id}` });
  } catch (e) { console.error('[reply report] push:', e.message); }
  return { ok: true };
}
