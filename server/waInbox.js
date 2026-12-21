import { Router, raw } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { encrypt, decrypt } from './secrets.js';
import { EventEmitter } from 'node:events';
import { rentHandle, waRentRoutes, summaryAlert, dailySummary } from './waAssistant.js';
import { agentHandle, waAgentRoutes } from './waAgents.js';
import { accountHandle } from './waAccounts.js';
import { reemHandle, isReemTalk, waReemRoutes, HIDDEN } from './waReem.js';
import { isMaster } from './access.js';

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

const NAMES = { verify_token: 'WHATSAPP_VERIFY_TOKEN', app_secret: 'WHATSAPP_APP_SECRET', phone_id: 'WHATSAPP_PHONE_ID', access_token: 'WHATSAPP_ACCESS_TOKEN', auto_reply_on: 'WHATSAPP_AUTO_REPLY', auto_reply_text: 'WHATSAPP_AUTO_REPLY_TEXT' };
const fromEnv = (name) => String(process.env[NAMES[name]] || '').trim();

async function setting(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  if (!row?.value) return fromEnv(name);
  return name === 'app_secret' || name === 'access_token' ? decrypt(row.value) : row.value;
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
  const fresh = []; // the ones not seen before: Meta repeats a post, and nobody should be answered twice
  const private_ = new Set(); // numbers talking to Reem in this post: their words are never stored
  for (const m of parsed.incoming) {
    if (m.type === 'text' && m.body && (private_.has(m.from) || await isReemTalk(m.from, m.body))) {
      m.reem = true;
      private_.add(m.from);
    }
    if (!(await db.prepare('SELECT 1 AS x FROM wa_messages WHERE wa_id = ?').get(m.id))) fresh.push(m);
    await db.prepare(
      `INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, at) VALUES (?, 'in', ?, ?, ?, ?, ?)
       ON CONFLICT (wa_id) DO NOTHING`,
    ).run(m.id, m.from, m.name, m.type, m.reem ? HIDDEN : m.body, m.at);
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
  if (fresh.length) { // after the answer: Meta must not wait. The rent assistant first; the automatic reply for the rest.
    const failed = (e) => console.error('[whatsapp reply]', e.message);
    summaryReply(fresh)
      .then((summed) => {
        const asked = fresh.filter((m) => !summed.has(m.id));
        answerGuests(asked.filter((m) => !m.reem)).catch(failed);
        // a Reem answer can take minutes, so nobody else waits for it
        const mine = asked.filter((m) => m.reem);
        reemReply(mine)
          .then((done) => answerGuests(mine.filter((m) => !done.has(m.from))))
          .catch(failed);
      })
      .catch(failed);
  }
});

/** Everyone who is not talking to Reem: accounts, then the rent assistant, the agents and the greeting. */
async function answerGuests(incoming) {
  const account = await accountReply(incoming);
  const others = incoming.filter((m) => !account.has(m.from));
  const rented = await assistantReply(others);
  const rest = others.filter((m) => !rented.has(m.from));
  const answered = await agentReply(rest);
  return autoReply({ incoming: rest.filter((m) => !answered.has(m.from)) });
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
const sendText = (to, text) => sendMeta({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } });

/** A message of the assistant ({ text } or { body, buttons }) as Meta's message body. */
export function metaPayload(to, m) {
  if (Array.isArray(m.buttons) && m.buttons.length) {
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: 'button', body: { text: String(m.body || '') }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: String(b.id), title: String(b.title).slice(0, 20) } })) } },
    };
  }
  return { messaging_product: 'whatsapp', to, type: 'text', text: { body: String(m.text || '') } };
}
const wordsOfOut = (m) => (Array.isArray(m.buttons) && m.buttons.length ? `${m.body} [${m.buttons.map((b) => b.title).join(' | ')}]` : String(m.text || ''));

/** The rent assistant answers the guests who are talking to it. Returns the numbers it answered. Never throws. */
export async function assistantReply(incoming) {
  const answered = new Set();
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  for (const m of incoming) {
    if (!['text', 'interactive', 'button'].includes(m.type) || !m.body) continue;
    try {
      const r = await rentHandle(m.from, m.body, m.replyId || '');
      if (!r.handled) continue;
      answered.add(m.from);
      if (r.alert) await sendAlert(r.alert, m.id);
      for (const [i, out] of r.out.entries()) {
        let waId = `failed:${m.id}:${i}`;
        let status = 'failed';
        try { waId = (await sendMeta(metaPayload(m.from, out))) || `out:${m.id}:${i}`; status = 'sent'; }
        catch (e) { console.error('[whatsapp assistant] sending failed:', e.message); }
        await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Assistant', 'text', ?, ?, ?) ON CONFLICT (wa_id) DO NOTHING")
          .run(waId, m.from, wordsOfOut(out), status, Math.floor(Date.now() / 1000));
        changed(m.from);
      }
    } catch (e) { console.error('[whatsapp assistant]', e.message); }
  }
  return answered;
}

// one answer at a time for each guest, in the order they asked
const reemQueue = new Map();
const inTurn = (phone, fn) => {
  const next = (reemQueue.get(phone) || Promise.resolve()).then(fn).catch((e) => console.error('[whatsapp reem]', e.message));
  reemQueue.set(phone, next);
  next.finally(() => { if (reemQueue.get(phone) === next) reemQueue.delete(phone); });
  return next;
};

/** Listed people talking to their own Reem: before everything else, and hidden in the inbox. Returns their numbers. */
export async function reemReply(incoming) {
  const answered = new Set();
  const work = [];
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  for (const m of incoming) {
    if (m.type !== 'text' || !m.body) continue;
    const job = inTurn(m.from, async () => {
      const r = await reemHandle(m.from, m.body);
      if (!r.handled) return;
      answered.add(m.from);
      // what they typed is theirs: the inbox others can open does not keep it
      await db.prepare("UPDATE wa_messages SET body = ? WHERE wa_id = ? AND direction = 'in'").run(HIDDEN, m.id);
      changed(m.from);
      for (const [i, text] of (await r.answer()).entries()) {
        let waId = `failed:${m.id}:reem:${i}`;
        let status = 'failed';
        try { waId = (await sendText(m.from, text)) || `reem:${m.id}:${i}`; status = 'sent'; }
        catch (e) { console.error('[whatsapp reem] sending failed:', e.message); }
        await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Reem', 'text', ?, ?, ?) ON CONFLICT (wa_id) DO NOTHING")
          .run(waId, m.from, HIDDEN, status, Math.floor(Date.now() / 1000));
        changed(m.from);
      }
    });
    work.push(job);
  }
  await Promise.all(work);
  return answered;
}

/** "/accounts" comes first: what is typed in it goes to no one else, the AI included. Returns the guests in it. Never throws. */
export async function accountReply(incoming) {
  const answered = new Set();
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  for (const m of incoming) {
    if (m.type !== 'text' || !m.body) continue;
    try {
      const r = await accountHandle(m.from, m.body);
      if (!r.handled) continue;
      answered.add(m.from);
      if (!r.text) continue; // left for a person to answer
      let waId = `failed:${m.id}:account`;
      let status = 'failed';
      try { waId = (await sendText(m.from, r.text)) || `account:${m.id}`; status = 'sent'; }
      catch (e) { console.error('[whatsapp accounts] sending failed:', e.message); }
      await db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Accounts', 'text', ?, ?, ?) ON CONFLICT (wa_id) DO NOTHING")
        .run(waId, m.from, r.text, status, Math.floor(Date.now() / 1000));
      changed(m.from);
    } catch (e) { console.error('[whatsapp accounts]', e.message); }
  }
  return answered;
}

/**
 * News for the person's own number. WhatsApp takes free text only within 24 hours of that number writing to us;
 * after that it takes an approved template, with the news as its one value. A miss shows in the inbox as failed.
 */
async function sendAlert({ phone, text, template, lang, send }, id) {
  const now = Math.floor(Date.now() / 1000);
  const keepAlert = (waId, status) => db.prepare("INSERT INTO wa_messages (wa_id, direction, phone, name, kind, body, status, at) VALUES (?, 'out', ?, 'Alert', 'text', ?, ?, ?) ON CONFLICT (wa_id) DO NOTHING")
    .run(waId, phone, text, status, now);
  if (!send) { // sending to the manager is paused: it is read in Reem
    await keepAlert(`kept:${id}:alert`, 'kept');
    changed(phone);
    return;
  }
  const open = await db.prepare("SELECT 1 AS x FROM wa_messages WHERE phone = ? AND direction = 'in' AND at > ? LIMIT 1").get(phone, now - WINDOW_SECONDS);
  let waId = `failed:${id}:alert`;
  let status = 'failed';
  try {
    if (open) waId = (await sendText(phone, text)) || `alert:${id}`;
    else if (template) {
      waId = (await sendMeta({
        messaging_product: 'whatsapp', to: phone, type: 'template',
        template: { name: template, language: { code: lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: text.replace(/\s*\n\s*/g, ' | ').slice(0, 900) }] }] },
      })) || `alert:${id}`;
    } else throw new Error('that number has not written in 24 hours and no template is set');
    status = 'sent';
  } catch (e) { console.error('[whatsapp alert]', e.message); }
  await keepAlert(waId, status);
  changed(phone);
}

/** The manager types "summary" and gets it at once. Returns the ids of those messages. Never throws. */
export async function summaryReply(incoming) {
  const answered = new Set();
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  for (const m of incoming) {
    if (m.type !== 'text' || m.body.toLowerCase() !== 'summary') continue;
    try {
      const alert = await summaryAlert();
      if (alert?.phone !== m.from) continue;
      answered.add(m.id);
      await sendAlert(alert, m.id);
    } catch (e) { console.error('[whatsapp summary]', e.message); }
  }
  return answered;
}

/** The 5 pm summary to the manager. */
export async function summaryTick(now = new Date()) {
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return;
  const alert = await dailySummary(now);
  if (alert) await sendAlert(alert, `summary:${now.toISOString().slice(0, 10)}`);
}
export function startWaSummary() {
  const tick = () => summaryTick().catch((e) => console.error('[whatsapp summary]', e.message));
  setInterval(tick, 5 * 60_000).unref();
  tick();
}

/** The AI agents answer what the rent assistant did not take. Returns the guests they dealt with. Never throws. */
export async function agentReply(incoming) {
  const answered = new Set();
  if (!(await setting('access_token')) || !(await setting('phone_id'))) return answered;
  // several messages at once from one guest are one question
  const asked = new Map();
  for (const m of incoming) {
    if (m.type !== 'text' || !m.body) continue;
    const had = asked.get(m.from);
    asked.set(m.from, had ? { ...m, body: `${had.body}\n${m.body}` } : m);
  }
  for (const m of asked.values()) {
    try {
      const r = await agentHandle(m.from, m.body, m.id);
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
waInboxRoutes.use('/reem', waReemRoutes);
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
    autoReplyOn: (await setting('auto_reply_on')).toLowerCase() === 'true',
    autoReplyText: await setting('auto_reply_text'),
    webhookPath: '/api/whatsapp-webhook',
  });
});
waInboxRoutes.put('/settings', async (req, res) => {
  const { verifyToken, appSecret, phoneId, accessToken, autoReplyOn, autoReplyText } = req.body || {};
  const save = (name, value) => db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, value);
  if (req.user && !isMaster(req.user) && [verifyToken, appSecret, phoneId, accessToken].some((v) => v !== undefined)) {
    return res.status(403).json({ error: 'Only the master can change the connection to Meta.' });
  }
  if (typeof verifyToken === 'string') await save('verify_token', verifyToken.trim());
  if (typeof phoneId === 'string') await save('phone_id', phoneId.replace(/\D/g, ''));
  if (typeof appSecret === 'string' && appSecret.trim()) await save('app_secret', encrypt(appSecret.trim())); // empty = keep the one set
  if (typeof accessToken === 'string' && accessToken.trim()) await save('access_token', encrypt(accessToken.trim())); // empty = keep the one set
  if (typeof autoReplyText === 'string') await save('auto_reply_text', autoReplyText.trim().slice(0, 1000));
  if (typeof autoReplyOn === 'boolean') await save('auto_reply_on', autoReplyOn ? 'true' : 'false');
  res.json({ ok: true });
});
