import { Router, raw } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';

// The ARS WhatsApp number's inbox. Meta's WhatsApp Cloud API posts every message a guest
// sends to /api/whatsapp-webhook; Reem keeps them in wa_messages and the master reads them
// on the "WhatsApp inbox" screen. Receive only: Reem sends nothing from here.
//
// Settings (.env):
//   WHATSAPP_VERIFY_TOKEN  any words you choose; the same words go in Meta's webhook form
//   WHATSAPP_APP_SECRET    the app's secret (Meta app → Settings → Basic): proves a post is Meta's
//   WHATSAPP_PHONE_ID      optional: keep only posts about this number ("Phone number ID")

const env = (k) => String(process.env[k] || '').trim();

const same = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Is this post really Meta's? `body` is the raw bytes as they arrived, `header` is X-Hub-Signature-256. */
export function signedByMeta(body, header) {
  const secret = env('WHATSAPP_APP_SECRET');
  if (!secret || !Buffer.isBuffer(body)) return false;
  return same(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`, header || '');
}

const KINDS = {
  audio: '[voice note]', voice: '[voice note]', image: '[photo]', video: '[video]', sticker: '[sticker]',
  document: '[file]', location: '[location]', contacts: '[contact card]',
};
function wordsOf(m) {
  if (m.type === 'text') return String(m.text?.body || '').trim();
  if (m.type === 'button') return String(m.button?.text || '').trim();
  if (m.type === 'interactive') return String(m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '').trim();
  const caption = String(m[m.type]?.caption || '').trim();
  const kind = KINDS[m.type] || `[${m.type || 'message'}]`;
  return caption ? `${kind} ${caption}` : kind;
}

/** What one post holds: { incoming: [...], statuses: [{ id, status }] }. Posts about another number are left out. */
export function readWebhook(payload) {
  const out = { incoming: [], statuses: [] };
  const only = env('WHATSAPP_PHONE_ID');
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const v = change?.value || {};
      if (only && v.metadata?.phone_number_id && String(v.metadata.phone_number_id) !== only) continue;
      const names = new Map((v.contacts || []).map((c) => [String(c.wa_id), String(c.profile?.name || '').trim()]));
      for (const m of v.messages || []) {
        if (!m?.id || !m.from) continue;
        out.incoming.push({ id: String(m.id), from: String(m.from).replace(/\D/g, ''), name: names.get(String(m.from)) || '', type: String(m.type || ''), body: wordsOf(m), at: Number(m.timestamp) || Math.floor(Date.now() / 1000) });
      }
      for (const s of v.statuses || []) if (s?.id && s.status) out.statuses.push({ id: String(s.id), status: String(s.status) });
    }
  }
  return out;
}

async function keep(parsed) {
  for (const m of parsed.incoming) {
    await db.prepare(
      `INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES (?, 'in', ?, ?, ?, ?, ?)
       ON CONFLICT (wa_id) DO NOTHING`,
    ).run(m.id, m.from, m.name, m.type, m.body, m.at);
  }
  for (const s of parsed.statuses) await db.prepare('UPDATE wa_messages SET status = ? WHERE wa_id = ?').run(s.status, s.id);
}

/** Meta's door: no sign-in. Mounted before the JSON parser, because the signature is over the raw bytes. */
export const waWebhookRoutes = Router();
waWebhookRoutes.get('/', (req, res) => {
  const token = env('WHATSAPP_VERIFY_TOKEN');
  if (token && req.query['hub.mode'] === 'subscribe' && same(token, req.query['hub.verify_token'] || '')) {
    return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  }
  res.status(403).send('Forbidden');
});
waWebhookRoutes.post('/', raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  if (!signedByMeta(req.body, req.get('x-hub-signature-256'))) return res.status(403).send('Forbidden');
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).send('Bad request'); }
  try { await keep(readWebhook(payload)); } catch (e) { console.error('[whatsapp webhook]', e.message); } // still 200: Meta would resend the same post for days
  res.send('OK');
});

/** The master's screen: the people who wrote, and one person's messages. */
export const waInboxRoutes = Router();
waInboxRoutes.get('/chats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = await db.prepare(
    `SELECT phone, MAX(name) AS name, MAX(at) AS last_at, COUNT(*)::int AS count,
            (ARRAY_AGG(body ORDER BY at DESC))[1] AS last_body
       FROM wa_messages
      WHERE (? = '' OR phone LIKE ? OR name ILIKE ? OR body ILIKE ?)
      GROUP BY phone ORDER BY MAX(at) DESC LIMIT 200`,
  ).all(q, like, like, like);
  res.json({ chats: rows });
});
waInboxRoutes.get('/chats/:phone', async (req, res) => {
  const phone = String(req.params.phone).replace(/\D/g, '');
  const rows = await db.prepare('SELECT id, direction, name, kind, body, status, at FROM wa_messages WHERE phone = ? ORDER BY at, id LIMIT 500').all(phone);
  res.json({ phone, messages: rows });
});
