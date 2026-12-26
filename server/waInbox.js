import { Router, raw } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { encrypt, decrypt } from './secrets.js';
import { EventEmitter } from 'node:events';
import { waRentRoutes } from './waAssistant.js';
import { agentHandle, waAgentRoutes } from './waAgents.js';
import { isMaster } from './access.js';
import { useSaifsysSettings } from './saifsys/client.js';

// The screens that are open hear about a new message the moment it is kept (GET /stream), so nobody reloads.
export const waEvents = new EventEmitter();
waEvents.setMaxListeners(200);
const changed = (phone) => waEvents.emit('changed', { phone: String(phone || '') });

// The ARS WhatsApp number's inbox. Meta's WhatsApp Cloud API posts every message a guest
// sends to /api/whatsapp-webhook; Reem keeps them in wa_messages and the master reads them
// on the "WhatsApp inbox" screen. Receive only: Reem sends nothing from here.
//
// Settings, typed once by the master in the Setup box on the screen and kept in wa_settings
// (the app secret encrypted); the same names in .env are the fallback:
//   verify_token  WHATSAPP_VERIFY_TOKEN  any words you choose; the same words go in Meta's webhook form
//   app_secret    WHATSAPP_APP_SECRET    the app's secret (Meta app → Settings → Basic): proves a post is Meta's
//   phone_id      WHATSAPP_PHONE_ID      keep only posts about this number ("Phone number ID"); also the number replies are sent from
//   access_token  WHATSAPP_ACCESS_TOKEN  the permanent token of the Meta system user (encrypted): needed only to reply from the inbox
//   auto_reply_on / auto_reply_text      the automatic reply: one fixed text, sent when a guest writes and nobody has written to them for 12 hours

const NAMES = { saifsys_url: 'SAIFSYS_URL', saifsys_key: 'SAIFSYS_API_KEY', saifsys_action_key: 'SAIFSYS_ACTION_KEY', verify_token: 'WHATSAPP_VERIFY_TOKEN', app_secret: 'WHATSAPP_APP_SECRET', phone_id: 'WHATSAPP_PHONE_ID', access_token: 'WHATSAPP_ACCESS_TOKEN', auto_reply_on: 'WHATSAPP_AUTO_REPLY', auto_reply_text: 'WHATSAPP_AUTO_REPLY_TEXT' };
const fromEnv = (name) => String(process.env[NAMES[name]] || '').trim();

async function setting(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  if (!row?.value) return fromEnv(name);
  return ENCRYPTED.includes(name) ? decrypt(row.value) : row.value;
}
const SAIFSYS_ADDRESS = 'https://sys.saifholdinggroup.com';
const ENCRYPTED = ['app_secret', 'access_token', 'saifsys_key', 'saifsys_action_key'];

/** The saifsys address and keys typed in Setup go to the saifsys client (it asks for them with no waiting). Called at start and after a save. */
export async function loadSaifsysSettings() {
  const get = async (name) => { const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name); return row?.value ? (ENCRYPTED.includes(name) ? decrypt(row.value) : row.value) : ''; };
  useSaifsysSettings({ url: await get('saifsys_url'), key: await get('saifsys_key'), actionKey: await get('saifsys_action_key') });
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

// A photo or a file (a receipt) someone sent: Meta's id for it, to fetch later. Voice notes and videos are not kept.
function mediaOf(m) {
  const x = ['image', 'document'].includes(m.type) ? m[m.type] : null;
  return x?.id ? { id: String(x.id), mime: String(x.mime_type || ''), name: String(x.filename || '') } : null;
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
        out.incoming.push({ id: String(m.id), from: String(m.from).replace(/\D/g, ''), name: names.get(String(m.from)) || '', type: String(m.type || ''), body: wordsOf(m), replyId: String(m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || ''), media: mediaOf(m), at: Number(m.timestamp) || Math.floor(Date.now() / 1000) });
      }
      for (const s of v.statuses || []) if (s?.id && s.status) out.statuses.push({ id: String(s.id), status: String(s.status) });
    }
  }
  return out;
}

async function keep(parsed) {
  const fresh = []; // the ones not seen before: Meta repeats a post, and nobody should be answered twice
  for (const m of parsed.incoming) {
    if (!(await db.prepare('SELECT 1 AS x FROM wa_messages WHERE wa_id = ?').get(m.id))) fresh.push(m);
    await db.prepare(
      `INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at, media_id, media_mime, media_name) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (wa_id) DO NOTHING`,
    ).run(m.id, m.from, m.name, m.type, m.body, m.at, m.media?.id || null, m.media?.mime || null, m.media?.name || null);
  }
  for (const s of parsed.statuses) await db.prepare('UPDATE wa_messages SET status = ? WHERE wa_id = ?').run(s.status, s.id);
  if (fresh.length || parsed.statuses.length) changed(fresh[0]?.from);
  return fresh;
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
  let fresh = [];
  try { fresh = await keep(readWebhook(payload, await setting('phone_id'))); } catch (e) { console.error('[whatsapp webhook]', e.message); } // still 200: Meta would resend the same post for days
  res.send('OK');
  if (fresh.length) { // after the answer: Meta must not wait. The agents picked in Setup answer, then the greeting.
    answerGuests(fresh).catch((e) => console.error('[whatsapp reply]', e.message));
  }
});

/** The agents picked in Setup answer, then the greeting. */
async function answerGuests(incoming) {
  // one number at a time, so two messages from it can never both get the greeting
  const byNumber = new Map();
  for (const m of incoming) byNumber.set(m.from, [...(byNumber.get(m.from) || []), m]);
  await Promise.all([...byNumber].map(([phone, msgs]) => inTurn(`guest:${phone}`, async () => {
    const answered = await agentReply(msgs);
    await autoReply({ incoming: msgs.filter((m) => !answered.has(m.from)) });
  })));
}

// Replying. Free text is allowed by WhatsApp only within 24 hours of the guest's last message; after that a template is needed.
let waSender = null;
export function useWaSender(fn) { waSender = fn || null; } // for tests: replaces the call to Meta
const WINDOW_SECONDS = 24 * 60 * 60;

/** One message to Meta's Cloud API. Returns Meta's id for the new message, or throws an Error with Meta's reason. */
async function sendMeta(payload) {
  if (waSender) return waSender(payload);
  const token = await setting('access_token');
  const phoneId = await setting('phone_id');
  const r = await fetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v25.0'}/${phoneId}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Meta said ${r.status}: ${j?.error?.message || 'no reason given'}`);
  return String(j?.messages?.[0]?.id || '');
}
// Pictures, both ways. Tests replace the two calls to Meta with useWaMedia({ download, upload }).
let waMedia = null;
export function useWaMedia(fn) { waMedia = fn || null; }
const MAX_FILE = 10 * 1024 * 1024;
const graph = () => `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v25.0'}`;

/** A file someone sent, by Meta's media id: { bytes, mime }. */
async function downloadMedia(mediaId) {
  if (waMedia) return waMedia.download(mediaId);
  const auth = { authorization: `Bearer ${await setting('access_token')}` };
  const info = await (await fetch(`${graph()}/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(15000) })).json().catch(() => ({}));
  if (!info?.url) throw new Error('Meta has no such file any more.');
  if (Number(info.file_size) > MAX_FILE) throw new Error('That file is over 10 MB.');
  const r = await fetch(info.url, { headers: auth, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Meta said ${r.status} for the file.`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.length > MAX_FILE) throw new Error('That file is over 10 MB.');
  return { bytes, mime: String(info.mime_type || '') };
}

/** One picture to a guest, shown in the chat like any reply. */
async function sendImage(to, { bytes, mime, caption = '' }) {
  let mediaId;
  if (waMedia) mediaId = await waMedia.upload(bytes, mime);
  else {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', mime);
    form.set('file', new Blob([bytes], { type: mime }), 'photo');
    const r = await fetch(`${graph()}/${await setting('phone_id')}/media`, { method: 'POST', headers: { authorization: `Bearer ${await setting('access_token')}` }, body: form, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id) throw new Error(`Meta said ${r.status}: ${j?.error?.message || 'the picture was not accepted'}`);
    mediaId = j.id;
  }
  const waId = (await sendMeta({ messaging_product: 'whatsapp', to, type: 'image', image: { id: mediaId, ...(caption ? { caption } : {}) } })) || `agent:img:${Date.now()}`;
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Agent: photo', 'image', ?, 'sent', ?) ON CONFLICT (wa_id) DO NOTHING")
    .run(waId, to, caption ? `[photo] ${caption}` : '[photo]', Math.floor(Date.now() / 1000));
  changed(to);
}

const sendText = (to, text) => sendMeta({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } });

// one answer at a time for each number, in the order they asked
const turnQueue = new Map();
const inTurn = (phone, fn) => {
  const next = (turnQueue.get(phone) || Promise.resolve()).then(fn).catch((e) => console.error('[whatsapp]', e.message));
  turnQueue.set(phone, next);
  next.finally(() => { if (turnQueue.get(phone) === next) turnQueue.delete(phone); });
  return next;
};

/** The AI agents answer what the rent assistant did not take. Returns the guests they dealt with. Never throws. */
// numbers whose automatic replies are switched off are left to a person
const unmuted = async (incoming) => {
  const phones = [...new Set(incoming.map((m) => m.from))];
  if (!phones.length) return incoming;
  const off = new Set((await db.prepare(`SELECT phone FROM wa_auto_off WHERE phone IN (${phones.map(() => '?').join(',')})`).all(...phones)).map((r) => r.phone));
  return incoming.filter((m) => !off.has(m.from));
};

export async function agentReply(incoming) {
  incoming = await unmuted(incoming);
  const answered = new Set();
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  // several messages at once from one guest are one question
  const asked = new Map();
  for (const m of incoming) {
    if (!m.body || (m.type !== 'text' && !m.media)) continue;
    const had = asked.get(m.from);
    asked.set(m.from, had ? { ...m, body: `${had.body}\n${m.body}`, ids: [...had.ids, m.id] } : { ...m, ids: [m.id] });
  }
  for (const m of asked.values()) {
    try {
      const r = await agentHandle(m.from, m.body, m.ids, { download: downloadMedia, sendImage });
      if (!r.handled) continue;
      answered.add(m.from);
      if (!r.out) continue;
      let waId = `failed:${m.id}:agent`;
      let status = 'failed';
      try { waId = (await sendText(m.from, r.out.text)) || `agent:${m.id}`; status = 'sent'; }
      catch (e) { console.error('[whatsapp agents] sending failed:', e.message); }
      await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, ?, 'text', ?, ?, ?) ON CONFLICT (wa_id) DO NOTHING")
        .run(waId, m.from, r.out.as, r.out.text, status, Math.floor(Date.now() / 1000));
      changed(m.from);
    } catch (e) { console.error('[whatsapp agents]', e.message); }
  }
  return answered;
}

const AUTO_QUIET_SECONDS = 12 * 60 * 60;

/** The automatic reply: one fixed text, at most once in 12 hours per guest (a reply typed by hand counts too). Never throws. Returns how many were sent. */
export async function autoReply(parsed) {
  parsed = { ...parsed, incoming: await unmuted(parsed.incoming) };
  if ((await setting('auto_reply_on')).toLowerCase() !== 'true') return 0;
  const text = (await setting('auto_reply_text')).trim();
  if (!text || !(await setting('access_token')) || !(await setting('phone_id'))) return 0;
  let sent = 0;
  const seen = new Set();
  for (const m of parsed.incoming) {
    if (seen.has(m.from)) continue;
    seen.add(m.from);
    try {
      const now = Math.floor(Date.now() / 1000);
      const recent = await db.prepare("SELECT 1 AS x FROM wa_messages WHERE phone = ? AND direction = 'out' AND at > ? LIMIT 1").get(m.from, now - AUTO_QUIET_SECONDS);
      if (recent) continue;
      const waId = (await sendText(m.from, text)) || `auto:${m.id}`;
      await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Automatic reply', 'text', ?, 'sent', ?) ON CONFLICT (wa_id) DO NOTHING").run(waId, m.from, text, now);
      sent++;
      changed(m.from);
    } catch (e) { console.error('[whatsapp auto reply]', e.message); }
  }
  return sent;
}

/** The master's screen: the people who wrote, and one person's messages. */
export const waInboxRoutes = Router();
waInboxRoutes.get('/chats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = await db.prepare(
    `SELECT phone, COALESCE(MAX(name) FILTER (WHERE direction = 'in'), '') AS name, MAX(at) AS last_at, COUNT(*)::int AS count,
            (ARRAY_AGG(body ORDER BY at DESC))[1] AS last_body,
            EXISTS (SELECT 1 FROM wa_auto_off o WHERE o.phone = wa_messages.phone) AS auto_off
       FROM wa_messages
      WHERE (? = '' OR phone LIKE ? OR name ILIKE ? OR body ILIKE ?)
      GROUP BY phone ORDER BY MAX(at) DESC LIMIT 200`,
  ).all(q, like, like, like);
  res.json({ chats: rows });
});
waInboxRoutes.get('/chats/:phone', async (req, res) => {
  const phone = String(req.params.phone).replace(/\D/g, '');
  const rows = await db.prepare('SELECT id, direction, name, kind, body, status, at FROM wa_messages WHERE phone = ? ORDER BY at, id LIMIT 500').all(phone);
  const off = !!(await db.prepare('SELECT 1 AS x FROM wa_auto_off WHERE phone = ?').get(phone));
  res.json({ phone, messages: rows, autoOff: off });
});
/** Automatic replies for one chat: { on: false } stops the picked agents and the greeting answering this number. */
waInboxRoutes.put('/chats/:phone/auto', async (req, res) => {
  const phone = String(req.params.phone).replace(/\D/g, '');
  if (!phone || typeof req.body?.on !== 'boolean') return res.status(400).json({ error: 'Say on or off.' });
  if (req.body.on) await db.prepare('DELETE FROM wa_auto_off WHERE phone = ?').run(phone);
  else await db.prepare('INSERT INTO wa_auto_off (phone) VALUES (?) ON CONFLICT (phone) DO NOTHING').run(phone);
  res.json({ phone, autoOff: !req.body.on });
});

/** The Setup box. The app secret is never sent back: only whether it is set. */
/** The live stream. Stays open; the screen reconnects by itself if it drops. */
waInboxRoutes.get('/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const send = (e) => res.write(`event: changed\ndata: ${JSON.stringify(e)}\n\n`);
  waEvents.on('changed', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000); // nginx closes a quiet connection after 60s
  req.on('close', () => { clearInterval(ping); waEvents.off('changed', send); });
});
waInboxRoutes.use('/rent', waRentRoutes);
waInboxRoutes.use('/agents', waAgentRoutes);
waInboxRoutes.post('/chats/:phone/reply', async (req, res) => {
  const phone = String(req.params.phone).replace(/\D/g, '');
  const text = String(req.body?.text ?? '').trim();
  if (!phone) return res.status(400).json({ error: 'No number.' });
  if (!text || text.length > 4096) return res.status(400).json({ error: 'Type a message of up to 4096 characters.' });
  if (!(await setting('access_token')) || !(await setting('phone_id'))) {
    return res.status(409).json({ error: 'Sending is not set up yet: save the access token and the phone number ID in Setup.' });
  }
  const last = await db.prepare("SELECT MAX(at) AS at FROM wa_messages WHERE phone = ? AND direction = 'in'").get(phone);
  if (!last?.at || Math.floor(Date.now() / 1000) - Number(last.at) > WINDOW_SECONDS) {
    return res.status(409).json({ error: 'WhatsApp only allows a free reply within 24 hours of their last message. They need to write first, or use an approved template.' });
  }
  let waId;
  try { waId = (await sendText(phone, text)) || `out:${phone}:${Date.now()}`; }
  catch (e) { console.error('[whatsapp reply]', e.message); return res.status(502).json({ error: e.message }); }
  const at = Math.floor(Date.now() / 1000);
  await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, '', 'text', ?, 'sent', ?) ON CONFLICT (wa_id) DO NOTHING").run(waId, phone, text, at);
  const row = await db.prepare('SELECT id, direction, name, kind, body, status, at FROM wa_messages WHERE wa_id = ?').get(waId);
  changed(phone);
  res.json({ message: row });
});
waInboxRoutes.get('/settings', async (req, res) => {
  res.json({
    verifyToken: await setting('verify_token'),
    phoneId: await setting('phone_id'),
    appSecretSet: !!(await setting('app_secret')),
    accessTokenSet: !!(await setting('access_token')),
    saifsysUrl: await setting('saifsys_url'),
    saifsysKeySet: !!(await setting('saifsys_key')),
    saifsysActionKeySet: !!(await setting('saifsys_action_key')),
    autoReplyOn: (await setting('auto_reply_on')).toLowerCase() === 'true',
    autoReplyText: await setting('auto_reply_text'),
    webhookPath: '/api/whatsapp-webhook',
  });
});
waInboxRoutes.put('/settings', async (req, res) => {
  const { verifyToken, appSecret, phoneId, accessToken, autoReplyOn, autoReplyText, saifsysUrl, saifsysKey, saifsysActionKey } = req.body || {};
  const save = (name, value) => db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, value);
  if (req.user && !isMaster(req.user) && [verifyToken, appSecret, phoneId, accessToken, saifsysUrl, saifsysKey, saifsysActionKey].some((v) => v !== undefined)) {
    return res.status(403).json({ error: 'Only the master can change the connection to Meta.' });
  }
  // the saifsys keys are sent to this address, so it can only be the company's own system (empty = back to the server's .env)
  const saifsysAddress = typeof saifsysUrl === 'string' ? saifsysUrl.trim().replace(/\/+$/, '').toLowerCase() : undefined;
  if (saifsysAddress && saifsysAddress !== SAIFSYS_ADDRESS) return res.status(400).json({ error: `The saifsys address can only be ${SAIFSYS_ADDRESS}.` });
  if (typeof verifyToken === 'string') await save('verify_token', verifyToken.trim());
  if (typeof phoneId === 'string') await save('phone_id', phoneId.replace(/\D/g, ''));
  if (typeof appSecret === 'string' && appSecret.trim()) await save('app_secret', encrypt(appSecret.trim())); // empty = keep the one set
  if (typeof accessToken === 'string' && accessToken.trim()) await save('access_token', encrypt(accessToken.trim())); // empty = keep the one set
  if (saifsysAddress !== undefined) await save('saifsys_url', saifsysAddress);
  if (typeof saifsysKey === 'string' && saifsysKey.trim()) await save('saifsys_key', encrypt(saifsysKey.trim())); // empty = keep the one set
  if (typeof saifsysActionKey === 'string' && saifsysActionKey.trim()) await save('saifsys_action_key', encrypt(saifsysActionKey.trim()));
  await loadSaifsysSettings();
  if (typeof autoReplyText === 'string') await save('auto_reply_text', autoReplyText.trim().slice(0, 1000));
  if (typeof autoReplyOn === 'boolean') await save('auto_reply_on', autoReplyOn ? 'true' : 'false');
  res.json({ ok: true });
});
