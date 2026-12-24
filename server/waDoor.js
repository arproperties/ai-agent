import { askSaifsys, actSaifsys, fileFromSaifsys, saifsysConfigured, saifsysActionsConfigured } from './saifsys/client.js';

// The door between a WhatsApp agent and saifsys. Nothing here knows what a booking or a payment is:
// the agent's own prompt decides what to ask and when, and saifsys decides what it accepts. This file only
// carries the call, and keeps the door to the modules listed below. Each agent on the Setup screen is Off, Look up
// (read and send photos) or Look up and act.
//
// The agent acts with no saifsys user: every change goes in as "Reem WhatsApp Agent" (as_agent below), never under
// a person the model names, and with the sender's number as Meta reported it, so saifsys books for that guest only.
// For now it may only make a booking; payments (waiting for an admin's check) and date changes come next.

export const DOOR_LEVELS = ['none', 'read', 'write'];
const READ_MODULES = ['ars'];
const WRITE_MODULES = ['ars_booking'];

const READ_TOOL = {
  name: 'saifsys_read',
  description: `Look something up in saifsys (read only). module is one of: ${READ_MODULES.join(', ')}. action is the saifsys action name, params its query values. ` +
    'The answer is saifsys\'s own JSON: use its figures exactly, never guess one.',
  input_schema: { type: 'object', required: ['module', 'action'], properties: {
    module: { type: 'string', enum: READ_MODULES }, action: { type: 'string' }, params: { type: 'object', additionalProperties: { type: ['string', 'number'] } } } },
};
const WRITE_TOOL = {
  name: 'saifsys_act',
  description: `Make a booking in saifsys for the person you are chatting with. module is ${WRITE_MODULES.join(', ')}; action "quote" checks the unit, dates and price and saves nothing, then "create" ` +
    'with expected_total = the quote\'s total makes it, only after the person said YES to the unit, dates and price. body: unit_id, check_in, check_out (YYYY-MM-DD, the day they leave), num_guests, ' +
    'new_guest {first_name, last_name, email, nationality}. saifsys sets the price and finds the guest by their WhatsApp number itself. ' +
    'A refusal comes back as { error, code }: tell the person what saifsys said, never pretend it worked. After a booking, give the booking number.',
  input_schema: { type: 'object', required: ['module', 'action', 'body'], properties: {
    module: { type: 'string', enum: WRITE_MODULES }, action: { type: 'string', enum: ['quote', 'create'] }, body: { type: 'object' } } },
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
  const look = saifsysConfigured() ? [READ_TOOL, PHOTOS_TOOL] : [];
  return level === 'write' && saifsysActionsConfigured() ? [...look, WRITE_TOOL] : look;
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
    if (name === 'saifsys_read') {
      if (!READ_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      return JSON.stringify(await askSaifsys(input.module, String(input.action || ''), input.params || {}));
    }
    if (name === 'saifsys_act' && level === 'write') {
      if (!WRITE_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      const action = String(input.action || '');
      if (!['quote', 'create'].includes(action)) return JSON.stringify({ error: 'Only quote and create are open.' });
      if (!ctx.phone) return JSON.stringify({ error: 'The sender\'s number is missing.' });
      // who it is recorded under and whose booking it is come from here, never from the model
      const { email, act_as, as_agent, wa_phone, guest_id, ...body } = input.body || {};
      const answer = await actSaifsys(input.module, action, { ...body, as_agent: 'whatsapp', wa_phone: ctx.phone });
      if (action === 'create' && answer.booking) ctx.done?.push({ booking_number: answer.booking.booking_number });
      return JSON.stringify(answer);
    }
    return JSON.stringify({ error: 'This agent may not do that.' });
  } catch (e) {
    return JSON.stringify({ error: e.message, code: e.code || 'refused', ...(e.quote ? { quote: e.quote } : {}) });
  }
}
