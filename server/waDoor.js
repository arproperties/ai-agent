import { askSaifsys, actSaifsys, saifsysConfigured, saifsysActionsConfigured } from './saifsys/client.js';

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
    'A refusal comes back as { error, code }: tell the person what saifsys said, never pretend it worked.',
  input_schema: { type: 'object', required: ['module', 'action', 'act_as', 'body'], properties: {
    module: { type: 'string', enum: WRITE_MODULES }, action: { type: 'string' }, act_as: { type: 'string' }, body: { type: 'object' } } },
};

/** The tools an agent at this level carries. */
export function doorTools(level) {
  if (level === 'read') return saifsysConfigured() ? [READ_TOOL] : [];
  if (level === 'write') return [...(saifsysConfigured() ? [READ_TOOL] : []), ...(saifsysActionsConfigured() ? [WRITE_TOOL] : [])];
  return [];
}

/** Runs one tool call; always returns text for the model, never throws. */
export async function runDoor(level, name, input = {}) {
  try {
    if (name === 'saifsys_read' && level !== 'none') {
      if (!READ_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      return JSON.stringify(await askSaifsys(input.module, String(input.action || ''), input.params || {}));
    }
    if (name === 'saifsys_act' && level === 'write') {
      if (!WRITE_MODULES.includes(input.module)) return JSON.stringify({ error: 'That module is not open.' });
      const email = String(input.act_as || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return JSON.stringify({ error: 'act_as must be a company email.', code: 'no_act_as' });
      return JSON.stringify(await actSaifsys(input.module, String(input.action || ''), { ...(input.body || {}), email }));
    }
    return JSON.stringify({ error: 'This agent may not do that.' });
  } catch (e) {
    return JSON.stringify({ error: e.message, code: e.code || 'refused', ...(e.quote ? { quote: e.quote } : {}) });
  }
}
