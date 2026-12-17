import multer from 'multer';
import { db } from './db.js';
import { transcribe } from './ai.js';

// Speaking instead of typing: the microphone on every note and comment box (client TalkBox). Each
// stretch of speech comes here as it ends and goes back as words. Nothing is kept: not the sound,
// and not the words until the person saves what is in the box.
//
// Accuracy comes from the larger model and from telling it what is being talked about: the words of
// the trade, the properties' own names, and what the box already says, so a sentence carries on.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

const TRADE = 'apartment, unit, lease, tenant, security deposit, prorated rent, late fee, move-in, move-out, work order, HVAC, A/C, '
  + 'thermostat, water heater, faucet, P-trap, garbage disposal, GFCI outlet, breaker, smoke detector, baseboard, drywall, caulking, grout, '
  + 'backsplash, countertop, weatherstripping, dryer vent, blinds, vinyl plank, mildew, roaches, bed bugs';

/** What the model is told before it listens. `before` is what the box already says. */
export function hint(before = '', names = []) {
  const told = String(before).replace(/\s+/g, ' ').trim().slice(-300);
  return `A note dictated in a property management app, with correct punctuation, in the language it is spoken in. Words that may come up: ${[...names, TRADE].join(', ')}.`
    + (told ? ` The note so far: ${told}` : '');
}

/** The properties' names, so they are spelled the way they are written. */
async function propertyNames() {
  const rows = await db.prepare("SELECT DISTINCT COALESCE(NULLIF(signs_as, ''), name) AS name FROM prop_buildings ORDER BY 1 LIMIT 30").all().catch(() => []); // without them it only spells worse
  return rows.map((r) => r.name);
}

/** A stretch of speech as words. Silence can come back as the hint itself: that is nothing said. */
export async function dictate(file, before, { model = transcribe } = {}) {
  if (!file?.buffer?.length) throw bad('Nothing was recorded. Please try again.');
  const prompt = hint(before, await propertyNames());
  const text = String(await model(file.buffer, file.mimetype, { model: 'gpt-4o-transcribe', prompt })).trim();
  return text.length > 12 && prompt.includes(text) ? '' : text;
}

// A paid call behind a button, so no one account can run it without end.
const WINDOW = 10 * 60_000;
const used = new Map();
export function tooMuch(who, most, now = Date.now()) {
  const lately = (used.get(who) || []).filter((t) => now - t < WINDOW);
  used.set(who, [...lately, now]);
  return lately.length >= most;
}

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2, fieldSize: 20 * 1024 } }).single('audio');

/** The route's handlers. `who` names the account on the request, `most` how many stretches it may send in ten minutes. */
export const dictationRoute = ({ who, most }) => [
  (req, res, next) => receive(req, res, (e) => next(e && bad('That was too long. Please say it in shorter parts.'))),
  async (req, res, next) => {
    try {
      if (tooMuch(who(req), most)) throw bad('That is a lot of talking at once. Please wait a few minutes.', 429);
      res.json({ text: await dictate(req.file, req.body?.before) });
    } catch (e) { next(e); }
  },
];
