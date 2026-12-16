import { Router, raw } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { encrypt, decrypt } from './secrets.js';

// The ARS WhatsApp number's inbox. Meta's WhatsApp Cloud API posts every message a guest
// sends to /api/whatsapp-webhook; Reem keeps them in wa_messages and the master reads them
// on the "WhatsApp inbox" screen. Receive only: Reem sends nothing from here.
//
// Settings, typed once by the master in the Setup box on the screen and kept in wa_settings
// (the app secret encrypted); the same names in .env are the fallback:
//   verify_token  WHATSAPP_VERIFY_TOKEN  any words you choose; the same words go in Meta's webhook form
//   app_secret    WHATSAPP_APP_SECRET    the app's secret (Meta app → Settings → Basic): proves a post is Meta's
//   phone_id      WHATSAPP_PHONE_ID      optional: keep only posts about this number ("Phone number ID")

const NAMES = { verify_token: 'WHATSAPP_VERIFY_TOKEN', app_secret: 'WHATSAPP_APP_SECRET', phone_id: 'WHATSAPP_PHONE_ID' };
const fromEnv = (name) => String(process.env[NAMES[name]] || '').trim();

async function setting(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  if (!row?.value) return fromEnv(name);
  return name === 'app_secret' ? decrypt(row.value) : row.value;
}

const same = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Is this post really Meta's? `body` is the raw bytes as they arrived, `header` is X-Hub-Signature-256. */
export async function signedByMeta(body, header) {
  const secret = await setting('app_secret');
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
export function readWebhook(payload, only = '') {
  const out = { incoming: [], statuses: [] };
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
waWebhookRoutes.get('/', async (req, res) => {
  const token = await setting('verify_token');
  if (token && req.query['hub.mode'] === 'subscribe' && same(token, req.query['hub.verify_token'] || '')) {
    return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
  }
  res.status(403).send('Forbidden');
});
waWebhookRoutes.post('/', raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  if (!(await signedByMeta(req.body, req.get('x-hub-signature-256')))) return res.status(403).send('Forbidden');
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).send('Bad request'); }
  try { await keep(readWebhook(payload, await setting('phone_id'))); } catch (e) { console.error('[whatsapp webhook]', e.message); } // still 200: Meta would resend the same post for days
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

/** The Setup box. The app secret is never sent back: only whether it is set. */
waInboxRoutes.get('/settings', async (req, res) => {
  res.json({
    verifyToken: await setting('verify_token'),
    phoneId: await setting('phone_id'),
    appSecretSet: !!(await setting('app_secret')),
    webhookPath: '/api/whatsapp-webhook',
  });
});
waInboxRoutes.put('/settings', async (req, res) => {
  const { verifyToken, appSecret, phoneId } = req.body || {};
  const save = (name, value) => db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, value);
  if (typeof verifyToken === 'string') await save('verify_token', verifyToken.trim());
  if (typeof phoneId === 'string') await save('phone_id', phoneId.replace(/\D/g, ''));
  if (typeof appSecret === 'string' && appSecret.trim()) await save('app_secret', encrypt(appSecret.trim())); // empty = keep the one set
  res.json({ ok: true });
});
