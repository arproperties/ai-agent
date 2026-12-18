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
//   phone_id      WHATSAPP_PHONE_ID      optional: keep only posts about this number ("Phone number ID"); also the number replies are sent from
//   rent_url      WHATSAPP_RENT_URL      optional: saifsys's rent-chat door (…/modules/ars/assist_rent_wa.php). Each text a guest sends
//                                        is passed on to it; saifsys works out the reply from its fixed script.
//   rent_secret   WHATSAPP_RENT_SECRET   the shared secret saifsys expects in X-Rent-Secret (ARS_RENT_WA_SECRET there)
//   access_token  WHATSAPP_ACCESS_TOKEN  the permanent token of the Meta system user: Reem puts the rent chat's replies on WhatsApp with it
//   rent_send     WHATSAPP_RENT_SEND     replies are sent automatically; set it to "false" only to pause sending (they are then kept in the inbox, nothing leaves)

const NAMES = { verify_token: 'WHATSAPP_VERIFY_TOKEN', app_secret: 'WHATSAPP_APP_SECRET', phone_id: 'WHATSAPP_PHONE_ID', rent_url: 'WHATSAPP_RENT_URL', rent_secret: 'WHATSAPP_RENT_SECRET', access_token: 'WHATSAPP_ACCESS_TOKEN', rent_send: 'WHATSAPP_RENT_SEND' };
const fromEnv = (name) => String(process.env[NAMES[name]] || '').trim();

async function setting(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  if (!row?.value) return fromEnv(name);
  return ['app_secret', 'rent_secret', 'access_token'].includes(name) ? decrypt(row.value) : row.value;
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
        out.incoming.push({ id: String(m.id), from: String(m.from).replace(/\D/g, ''), name: names.get(String(m.from)) || '', type: String(m.type || ''), body: wordsOf(m), replyId: String(m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || ''), at: Number(m.timestamp) || Math.floor(Date.now() / 1000) });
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

// The rent chat. Typed words and pressed buttons (not photos or voice notes) go to saifsys, which works out the reply from its
// fixed script; Reem puts that reply on WhatsApp (it holds the access token) and keeps it in the inbox.
let rentFetch = (...a) => fetch(...a);
let waSender = null;
export function useRentFetch(fn) { rentFetch = fn || ((...a) => fetch(...a)); } // for tests
export function useWaSender(fn) { waSender = fn || null; } // for tests: replaces the call to Meta

/** One message to Meta's Cloud API. Returns the new message's id, or throws. */
async function sendToMeta(payload) {
  if (waSender) return waSender(payload);
  const token = await setting('access_token');
  const phoneId = await setting('phone_id');
  if (!token || !phoneId) throw new Error('the access token or the phone id is not set');
  const version = process.env.WHATSAPP_API_VERSION || 'v25.0';
  const r = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Meta said ${r.status}: ${j?.error?.message || ''}`);
  return String(j?.messages?.[0]?.id || '');
}

/** A reply from saifsys ({text} or {body, buttons}) as Meta's message body. */
export function metaPayload(to, m) {
  if (Array.isArray(m.buttons) && m.buttons.length) {
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: 'button', body: { text: String(m.body || '') }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: String(b.id), title: String(b.title).slice(0, 20) } })) } },
    };
  }
  return { messaging_product: 'whatsapp', to, type: 'text', text: { body: String(m.text || '') } };
}

const wordsOfReply = (m) => (Array.isArray(m.buttons) && m.buttons.length ? `${m.body} [${m.buttons.map((b) => b.title).join(' | ')}]` : String(m.text || ''));

/** Pass the guests' words on to saifsys and send back what it answers. Never throws. Returns how many replies were sent. */
export async function forwardToRentChat(parsed) {
  const url = await setting('rent_url');
  const secret = await setting('rent_secret');
  if (!url || !secret) return 0;
  const live = (await setting('rent_send')).toLowerCase() !== 'false'; // automatic: only an explicit "false" pauses it
  let sent = 0;
  for (const m of parsed.incoming) {
    if (!['text', 'interactive', 'button'].includes(m.type) || !m.body) continue;
    try {
      const r = await rentFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-rent-secret': secret },
        body: JSON.stringify({ phone: m.from, name: m.name, text: m.body, reply_id: m.replyId, wa_id: m.id, return_only: true }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) { console.error('[whatsapp rent chat] saifsys said', r.status); continue; }
      const j = await r.json().catch(() => ({}));
      if (!j?.handled || !Array.isArray(j.out)) continue; // not about renting: Reem leaves the chat alone
      for (const [i, reply] of j.out.entries()) {
        let waId = `unsent:${m.id}:${i}`;
        let status = 'not sent';
        if (live) {
          try { waId = (await sendToMeta(metaPayload(m.from, reply))) || `out:${m.id}:${i}`; status = 'sent'; sent++; }
          catch (e) { console.error('[whatsapp rent chat] sending failed:', e.message); status = 'failed'; waId = `failed:${m.id}:${i}`; }
        }
        await db.prepare(
          `INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'ARS assistant', 'text', ?, ?, ?)
           ON CONFLICT (wa_id) DO NOTHING`,
        ).run(waId, m.from, wordsOfReply(reply), status, Math.floor(Date.now() / 1000));
      }
    } catch (e) { console.error('[whatsapp rent chat]', e.message); }
  }
  return sent;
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
  let parsed = null;
  try { parsed = readWebhook(payload, await setting('phone_id')); await keep(parsed); } catch (e) { console.error('[whatsapp webhook]', e.message); } // still 200: Meta would resend the same post for days
  res.send('OK');
  if (parsed?.incoming?.length) forwardToRentChat(parsed).catch((e) => console.error('[whatsapp rent chat]', e.message)); // after the answer: Meta must not wait on saifsys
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
    rentUrl: await setting('rent_url'),
    rentSecretSet: !!(await setting('rent_secret')),
    accessTokenSet: !!(await setting('access_token')),
    rentSend: (await setting('rent_send')).toLowerCase() !== 'false',
    webhookPath: '/api/whatsapp-webhook',
  });
});
waInboxRoutes.put('/settings', async (req, res) => {
  const { verifyToken, appSecret, phoneId, rentUrl, rentSecret, accessToken, rentSend } = req.body || {};
  const save = (name, value) => db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, value);
  if (typeof verifyToken === 'string') await save('verify_token', verifyToken.trim());
  if (typeof phoneId === 'string') await save('phone_id', phoneId.replace(/\D/g, ''));
  if (typeof appSecret === 'string' && appSecret.trim()) await save('app_secret', encrypt(appSecret.trim())); // empty = keep the one set
  if (typeof rentUrl === 'string') await save('rent_url', rentUrl.trim());
  if (typeof rentSecret === 'string' && rentSecret.trim()) await save('rent_secret', encrypt(rentSecret.trim())); // empty = keep the one set
  if (typeof accessToken === 'string' && accessToken.trim()) await save('access_token', encrypt(accessToken.trim())); // empty = keep the one set
  if (typeof rentSend === 'boolean') await save('rent_send', rentSend ? 'true' : 'false');
  res.json({ ok: true });
});
