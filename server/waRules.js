import { db } from './db.js';

// The person's own rules for the two agents that use no AI (booking and accounting): when someone in that chat
// writes one of these words, send this reply. Kept in wa_settings, set on the Agents screen.

export async function loadRules(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  try { return row ? JSON.parse(row.value) : []; } catch { return []; }
}

/** Save the list from the screen; returns what is wrong with it, or ''. An empty row is dropped. */
export async function saveRules(name, list) {
  if (!Array.isArray(list) || list.length > 30) return 'Up to 30 rules.';
  const rules = [];
  for (const r of list) {
    const words = String(r?.words ?? '').trim();
    const reply = String(r?.reply ?? '').trim();
    if (!words && !reply) continue;
    if (!words || !reply) return 'Every rule needs both the words and the reply.';
    if (words.length > 200 || reply.length > 1000) return 'A rule is too long.';
    rules.push({ words, reply });
  }
  await db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, JSON.stringify(rules));
  return '';
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The reply of the first rule whose word or phrase (commas between them) is in the text as whole words, or null. */
export async function ruleReply(name, text) {
  for (const r of await loadRules(name)) {
    const hit = r.words.split(',').map((w) => w.trim()).filter(Boolean)
      .some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(w)}($|[^\\p{L}\\p{N}])`, 'iu').test(text));
    if (hit) return r.reply;
  }
  return null;
}
