import { db } from './db.js';
import { askSaifsys, actSaifsys, fileFromSaifsys, saifsysConfigured, saifsysActionsConfigured } from './saifsys/client.js';

// The door between a WhatsApp agent and saifsys. The person writing is a member of the public, so what the
// agent can reach is fixed here, not left to its prompt: free units and their photos, the sender's OWN bookings
// (found by the number Meta reported, never one the message gives), a new booking at the unit's own price, and a
// payment that waits for an admin's check in saifsys (ARS → WhatsApp payments), and a date change. Each agent on
// the Setup screen is Off, Look up (free units, photos, own bookings) or Look up and act (also book, send a payment
// for check, and change dates).
//
// The agent acts with no saifsys user: every call goes as "Reem WhatsApp Agent" (as_agent below), with the
// sender's number, and saifsys checks both. saifsys also holds the date-change rules (more than 24 h before
// check-in; same nights on an unpaid booking moves at once at the same price; anything else goes to the office).

export const DOOR_LEVELS = ['none', 'read', 'write'];
const READ_ACTIONS = ['availability']; // the other ARS reads show other guests' names, bookings or money
const agentBody = (ctx, body = {}) => ({ ...body, as_agent: 'whatsapp', wa_phone: ctx.phone });

const READ_TOOL = {
  name: 'free_units',
  description: 'The ARS units free for a stay, with unit_id, unit, building, title, nightly rate, max guests and any offer. ' +
    'from = check-in, to = check-out day (YYYY-MM-DD). Use its figures exactly, never guess one.',
  input_schema: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' } } },
};
const MY_BOOKINGS_TOOL = {
  name: 'my_bookings',
  description: 'The bookings of the person you are chatting with (found by their WhatsApp number): booking number, unit, dates, status, total, paid, ' +
    'balance, and payments of theirs still waiting for a check. Nobody else\'s booking can be seen; if none is found, say so and offer a new booking.',
  input_schema: { type: 'object', properties: {} },
};
const BOOK_TOOL = {
  name: 'make_booking',
  description: 'Make a booking in saifsys for the person you are chatting with. action "quote" checks the unit, dates and price and saves nothing; then "create" ' +
    'with expected_total = the quote\'s total makes it, only after the person said YES to the unit, dates and price. body: unit_id (from free_units), check_in, check_out ' +
    '(YYYY-MM-DD, the day they leave), num_guests, new_guest {first_name, last_name, email, nationality}. saifsys sets the price and finds the guest by their WhatsApp number. ' +
    'A refusal comes back as { error, code }: tell the person what saifsys said, never pretend it worked. After a booking, give the booking number.',
  input_schema: { type: 'object', required: ['action', 'body'], properties: { action: { type: 'string', enum: ['quote', 'create'] }, body: { type: 'object' } } },
};
const PAY_TOOL = {
  name: 'send_payment_for_check',
  description: 'The person says they paid on one of their bookings and sent the receipt in this chat. This files it for an admin to check; it is NOT recorded ' +
    'and the balance does not change until the admin confirms it. Tell them exactly that. booking_number must be one of theirs (my_bookings); amount in AED, ' +
    'not more than the balance; payment_method bank_transfer, cash, card, online or cheque; receipt_message_id is the N of the "[file: message N]" they sent. ' +
    'With no receipt in the chat, ask for a photo of it first.',
  input_schema: { type: 'object', required: ['booking_number', 'amount', 'receipt_message_id'], properties: {
    booking_number: { type: 'string' }, amount: { type: 'number' }, payment_method: { type: 'string', enum: ['bank_transfer', 'cash', 'card', 'online', 'cheque'] },
    reference_number: { type: 'string' }, note: { type: 'string' }, receipt_message_id: { type: 'integer' } } },
};

const DATES_TOOL = {
  name: 'change_booking_dates',
  description: 'Move one of the person\'s own bookings to new dates. First step "check": it says what would happen and changes nothing. ' +
    'Tell the person (same nights: moved now, same price; otherwise: sent to the office, who decide and reply) and only after they say YES call step "apply". ' +
    'booking_number from my_bookings; check_in and check_out as YYYY-MM-DD (the day they leave). Only possible more than 24 hours before check-in. ' +
    'A refusal comes back as { error }: tell them what it says, never pretend it worked.',
  input_schema: { type: 'object', required: ['booking_number', 'check_in', 'check_out', 'step'], properties: {
    booking_number: { type: 'string' }, check_in: { type: 'string' }, check_out: { type: 'string' },
    step: { type: 'string', enum: ['check', 'apply'] }, note: { type: 'string' } } },
};

const PHOTOS_TOOL = {
  name: 'send_unit_photos',
  description: 'Send the photos of ONE ARS unit to the person you are chatting with, as WhatsApp pictures (the primary photo first). ' +
    'unit is the unit number or building and unit, enough to match exactly one unit; if it matches several, the answer lists them and nothing is sent. max is how many, up to 6.',
  input_schema: { type: 'object', required: ['unit'], properties: { unit: { type: 'string' }, max: { type: 'integer' } } },
};

/** The tools an agent at this level carries. */
export function doorTools(level) {
  if (level === 'none' || !DOOR_LEVELS.includes(level)) return [];
  const look = [...(saifsysConfigured() ? [READ_TOOL, PHOTOS_TOOL] : []), ...(saifsysActionsConfigured() ? [MY_BOOKINGS_TOOL] : [])];
  return level === 'write' && saifsysActionsConfigured() ? [...look, BOOK_TOOL, PAY_TOOL, DATES_TOOL] : look;
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/** A file this chat's person sent, ready for saifsys: { file_name, data_base64 }. Only from the same chat, only what they sent. */
async function receiptFrom(messageId, ctx) {
  const row = await db.prepare('SELECT id, phone, direction, media_id, media_mime, media_name FROM wa_messages WHERE id = ?').get(Number(messageId) || 0);
  if (!row || row.direction !== 'in' || row.phone !== ctx.phone || !row.media_id) throw new Error('That message has no file from this chat. Ask for a photo of the receipt.');
  const { bytes, mime } = await ctx.download(row.media_id);
  if (bytes.length > 10 * 1024 * 1024) throw new Error('The receipt is over 10 MB.');
  const type = mime || row.media_mime || '';
  return { file_name: row.media_name || `receipt-${row.id}.${EXT[type] || 'jpg'}`, data_base64: bytes.toString('base64') };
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
    if (!DOOR_LEVELS.includes(level) || level === 'none') return JSON.stringify({ error: 'This agent may not do that.' });
    if (name === 'send_unit_photos') {
      if (!ctx.sendImage || !ctx.phone) return JSON.stringify({ error: 'Pictures cannot be sent here.' });
      return await sendPhotos(input, ctx);
    }
    if (name === 'free_units') {
      return JSON.stringify(await askSaifsys('ars', READ_ACTIONS[0], { from: String(input.from || ''), to: String(input.to || '') }));
    }
    if (!ctx.phone) return JSON.stringify({ error: 'The sender\'s number is missing.' });
    if (name === 'my_bookings') return JSON.stringify(await actSaifsys('ars_wa', 'my_bookings', agentBody(ctx)));
    if (level !== 'write') return JSON.stringify({ error: 'This agent may not do that.' });
    if (name === 'make_booking') {
      const action = String(input.action || '');
      if (!['quote', 'create'].includes(action)) return JSON.stringify({ error: 'Only quote and create are open.' });
      // who it is recorded under and whose booking it is come from here, never from the model
      const { email, act_as, as_agent, wa_phone, guest_id, ...body } = input.body || {};
      const answer = await actSaifsys('ars_booking', action, agentBody(ctx, body));
      if (action === 'create' && answer.booking) ctx.done?.push({ booking_number: answer.booking.booking_number });
      return JSON.stringify(answer);
    }
    if (name === 'send_payment_for_check') {
      if (!ctx.download) return JSON.stringify({ error: 'A file cannot be taken from the chat here.' });
      const receipt = await receiptFrom(input.receipt_message_id, ctx);
      const answer = await actSaifsys('ars_wa', 'submit_payment', agentBody(ctx, {
        booking_number: String(input.booking_number || ''), amount: Number(input.amount) || 0, payment_method: input.payment_method || 'bank_transfer',
        reference_number: String(input.reference_number || ''), note: String(input.note || ''),
        request_id: `wa-receipt-${Number(input.receipt_message_id)}`, // one receipt is filed once, even when asked again
        receipt,
      }));
      if (answer.filed) ctx.done?.push({ payment_waiting: answer.filed.booking_number || String(input.booking_number || '') });
      return JSON.stringify(answer);
    }
    if (name === 'change_booking_dates') {
      const step = input.step === 'apply' ? 'apply' : 'check';
      const [number, checkIn, checkOut] = [input.booking_number, input.check_in, input.check_out].map((v) => String(v || '').trim());
      const answer = await actSaifsys('ars_wa', 'change_dates', agentBody(ctx, {
        booking_number: number, check_in: checkIn, check_out: checkOut, step, note: String(input.note || ''),
        request_id: `wa-dates-${number}-${checkIn}-${checkOut}`, // the same ask is sent to the office once
      }));
      if (step === 'apply' && answer.done) ctx.done?.push(answer.done.changed ? { dates_changed: number } : { dates_request: number });
      return JSON.stringify(answer);
    }
    return JSON.stringify({ error: 'This agent may not do that.' });
  } catch (e) {
    return JSON.stringify({ error: e.message, code: e.code || 'refused', ...(e.quote ? { quote: e.quote } : {}) });
  }
}
