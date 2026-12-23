import { db } from './db.js';
import { askSaifsys, actSaifsys, fileFromSaifsys, saifsysConfigured, saifsysActionsConfigured } from './saifsys/client.js';

// The door between a WhatsApp agent and saifsys. Nothing here knows what a booking or a payment is:
// the agent's own prompt decides what to ask and when, and saifsys decides what it accepts. This file only
// carries the call, and keeps the door to the modules listed below. Each agent on the Setup screen is set to
// none, read (look things up) or write (look up and act).

export const DOOR_LEVELS = ['none', 'read', 'write'];
const READ_MODULES = ['ars'];
const WRITE_MODULES = ['ars_booking', 'ars_renewal', 'ars_payment', 'ars_block'];

const READ_TOOL = {
  name: 'saifsys_read',
  description: `Look something up in saifsys (read only). module is one of: ${READ_MODULES.join(', ')}. action is the saifsys action name, params its query values. ` +
    'The answer is saifsys\'s own JSON: use its figures exactly, never guess one.',
  input_schema: { type: 'object', required: ['module', 'action'], properties: {
    module: { type: 'string', enum: READ_MODULES }, action: { type: 'string' }, params: { type: 'object', additionalProperties: { type: ['string', 'number'] } } } },
};
const WRITE_TOOL = {
  name: 'saifsys_act',
  description: `Ask saifsys to do something. module is one of: ${WRITE_MODULES.join(', ')}; action is the saifsys action (most modules have a "quote" that saves nothing, then the real one). ` +
    'act_as is the company email of the saifsys user the change is recorded under, as your instructions say. body is the JSON saifsys expects. ' +
    'To attach a photo or file the person sent in this chat (a receipt) to a payment, put the number of its message in body.receipt_message_id; it is filed with the payment. ' +
    'A refusal comes back as { error, code }: tell the person what saifsys said, never pretend it worked.',
  input_schema: { type: 'object', required: ['module', 'action', 'act_as', 'body'], properties: {
    module: { type: 'string', enum: WRITE_MODULES }, action: { type: 'string' }, act_as: { type: 'string' }, body: { type: 'object' } } },
};

const PHOTOS_TOOL = {
  name: 'send_unit_photos',
  description: 'Send the photos of ONE ARS unit to the person you are chatting with, as WhatsApp pictures (the primary photo first). ' +
    'unit is the unit number or building and unit, enough to match exactly one unit; if it matches several, the answer lists them and nothing is sent. max is how many, up to 6.',
  input_schema: { type: 'object', required: ['unit'], properties: { unit: { type: 'string' }, max: { type: 'integer' } } },
};

/** The tools an agent at this level carries. */
export function doorTools(level) {
  if (level === 'read') return saifsysConfigured() ? [READ_TOOL, PHOTOS_TOOL] : [];
  if (level === 'write') return [...(saifsysConfigured() ? [READ_TOOL, PHOTOS_TOOL] : []), ...(saifsysActionsConfigured() ? [WRITE_TOOL] : [])];
  return [];
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** A file this chat's person sent, ready for saifsys: { file_name, data_base64 }. Only from the same chat, only what they sent. */
async function receiptFrom(messageId, ctx) {
  const row = await db.prepare("SELECT id, phone, direction, media_id, media_mime, media_name FROM wa_messages WHERE id = ?").get(Number(messageId) || 0);
  if (!row || row.direction !== 'in' || row.phone !== ctx.phone || !row.media_id) throw new Error('That message has no file from this chat.');
  const { bytes, mime } = await ctx.download(row.media_id);
  const type = mime || row.media_mime || '';
  const name = row.media_name || `receipt-${row.id}.${EXT[type] || 'jpg'}`;
  return { file_name: name, data_base64: bytes.toString('base64') };
}

async function sendPhotos(input, ctx) {
  const found = await askSaifsys('ars', 'unit_photos', { q: String(input.unit || '') });
  const units = found.units || [];
  if (units.length !== 1) {
    return JSON.stringify({ sent: 0, error: units.length ? 'More than one unit matches: say which.' : 'No unit matches.', units: units.map((u) => ({ unit: u.unit, building: u.building })) });
  }
  const u = units[0];
  const photos = (u.photos || []).slice(0, Math.min(Math.max(Number(input.max) || 4, 1), 6));
  if (!photos.length) return JSON.stringify({ sent: 0, error: 'saifsys has no photos for this unit.' });
  let sent = 0;
  for (const p of photos) {
    const res = await fileFromSaifsys('ars', 'unit_photo_file', { photo_id: p.photo_id });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 5 * 1024 * 1024) continue; // WhatsApp's own limit for a picture
    await ctx.sendImage(ctx.phone, { bytes, mime: res.headers.get('content-type') || 'image/jpeg', caption: sent === 0 ? `${u.building ? `${u.building} ` : ''}${u.unit}` : '' });
    sent++;
  }
  return JSON.stringify({ sent, unit: u.unit, building: u.building });
}

/** Runs one tool call; always returns text for the model, never throws. */
export async function runDoor(level, name, input = {}, ctx = {}) {
  try {
    if (name === 'send_unit_photos' && level !== 'none') {
      if (!ctx.sendImage || !ctx.phone) return JSON.stringify({ error: 'Pictures cannot be sent here.' });
      return await sendPhotos(input, ctx);
    }
    if (name === 'saifsys_read' && level !== 'none') {
      if (!READ_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      return JSON.stringify(await askSaifsys(input.module, String(input.action || ''), input.params || {}));
    }
    if (name === 'saifsys_act' && level === 'write') {
      if (!WRITE_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      const email = String(input.act_as || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return JSON.stringify({ error: 'act_as must be a company email.', code: 'no_act_as' });
      const body = { ...(input.body || {}) };
      if (body.receipt_message_id) {
        if (!ctx.download || !ctx.phone) return JSON.stringify({ error: 'A file cannot be taken from the chat here.' });
        body.receipt = await receiptFrom(body.receipt_message_id, ctx);
        delete body.receipt_message_id;
      }
      return JSON.stringify(await actSaifsys(input.module, String(input.action || ''), { ...body, email }));
    }
    return JSON.stringify({ error: 'This agent may not do that.' });
  } catch (e) {
    return JSON.stringify({ error: e.message, code: e.code || 'refused', ...(e.quote ? { quote: e.quote } : {}) });
  }
}
