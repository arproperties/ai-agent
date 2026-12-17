import { Router } from 'express';
import { db } from './db.js';
import { bad, isDate, todayHere } from './leasing.js';
import { usDate } from './usFormat.js';
import { TEXT_CONSENT, OFFER_CONSENT, wordsFor } from './applicationForm.js';
import { addProspect, updateProspect } from './prospects.js';
import { limit } from './applications.js';
import { e164 } from './sms.js';
import { cardOfBuilding, mayText } from './places.js';

// Asking about an apartment, on the public page /interest: no sign-in. Somebody leaves their name,
// how to reach them, what they want and a day for a tour, and says yes or no to texts. They become
// a prospect to follow up today; the words they agreed to are kept with it (lease_prospects.agreed).
// The page never says whether somebody is already known here, and it never takes a yes away.

const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPEN = `p.status <> 'lost' AND (p.booking_id IS NULL OR NOT EXISTS (SELECT 1 FROM lease_bookings b WHERE b.id = p.booking_id AND b.status <> 'cancelled'))`;

export async function saveInterest(body = {}, { ip, now = Date.now(), today = todayHere() } = {}) {
  const name = text(body.full_name, 150).replace(/\s+/g, ' ');
  const email = text(body.email, 200).toLowerCase();
  const phone = text(body.phone, 40);
  const number = phone && e164(phone);
  if (!name) throw bad('Please tell us your name.');
  if (!phone && !email) throw bad('Please give us a phone number or an email, so we can answer you.');
  if (phone && !number) throw bad('That phone number is not complete. Please check it.');
  if (email && !EMAIL.test(email)) throw bad('That email does not look right. Please check it.');
  const building = Number(body.building_id) ? await db.prepare('SELECT id FROM prop_buildings WHERE id = ?').get(Number(body.building_id)) : null;
  const asks = await mayText(building?.id); // another property's page has no boxes about texts
  const yes = { texts: asks && body.texts === true, offers: asks && body.offers === true };
  if ((yes.texts || yes.offers) && !number) throw bad('To get text messages, add your cell phone. Or untick the boxes about texts.');
  const dates = {};
  for (const [f, what] of [['move_in_date', 'move-in day'], ['tour_date', 'tour day']]) {
    const v = text(body[f], 10);
    if (v && !isDate(v)) throw bad(`Please check the ${what}.`);
    if (v && v < today) throw bad(`Please pick a ${what} that is not in the past.`);
    dates[f] = v || null;
  }

  const tour = dates.tour_date && `would like a tour on ${usDate(dates.tour_date)}${text(body.tour_time, 40) ? ` (${text(body.tour_time, 40)})` : ''}`;
  const note = `Website ${usDate(today)}: ${[tour, text(body.message, 1000)].filter(Boolean).join('. ') || 'asked about an apartment'}`;
  // The same person again: their number, or their email when no number is kept for them.
  const was = (number && await db.prepare(`SELECT p.* FROM lease_prospects p WHERE ${OPEN} AND right(regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g'), 10) = ? ORDER BY p.id DESC LIMIT 1`).get(number.slice(-10)))
    || (email && await db.prepare(`SELECT p.* FROM lease_prospects p WHERE ${OPEN} AND lower(p.email) = ?${number ? " AND coalesce(p.phone, '') = ''" : ''} ORDER BY p.id DESC LIMIT 1`).get(email)) || null;
  const said = { ...(yes.texts ? { texts_ok: true } : {}), ...(yes.offers ? { offers_ok: true } : {}) };
  const p = was
    ? await updateProspect(was.id, { ...said, follow_up: today, notes: [was.notes, note].filter(Boolean).join('\n').slice(-4000), ...(was.phone || !phone ? {} : { phone }), ...(was.email || !email ? {} : { email }),
      ...(was.building_id || !building ? {} : { building_id: building.id }), ...(dates.move_in_date ? { move_in_date: dates.move_in_date } : {}) }, today)
    : await addProspect({ full_name: name, phone, email, building_id: building?.id || '', move_in_date: dates.move_in_date || '', source: 'Website', follow_up: today, notes: note, ...said }, null, today);
  if (dates.tour_date) await db.prepare('UPDATE lease_prospects SET tour_wanted = ?, tour_time = ? WHERE id = ?').run(dates.tour_date, text(body.tour_time, 40) || null, p.id);
  if (yes.texts || yes.offers) {
    const kept = was?.agreed ? JSON.parse(was.agreed) : {};
    const place = await cardOfBuilding(building?.id);
    const mark = (words) => ({ words: wordsFor(words, place), phone: number, at: new Date(now).toISOString(), ip: text(ip, 60) || null });
    await db.prepare('UPDATE lease_prospects SET agreed = ? WHERE id = ?').run(JSON.stringify({ ...kept, ...(yes.texts ? { texts: mark(TEXT_CONSENT) } : {}), ...(yes.offers ? { offers: mark(OFFER_CONSENT) } : {}) }), p.id);
  }
  return { id: p.id, name, building_id: p.building_id, tour: dates.tour_date };
}

export const interestRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const tries = new Map();

interestRoutes.get('/', wrap(async (req, res) => res.json({ buildings: await db.prepare('SELECT id, name FROM prop_buildings ORDER BY lower(name)').all() })));
interestRoutes.post('/', wrap(async (req, res) => {
  if (req.body?.company) return res.json({ ok: true }); // a box nobody sees: only a robot fills it in
  if (!limit(req.ip, Date.now(), { each: 8, all: 60, from: tries })) throw bad('Too many messages were sent from here. Please try again in an hour, or call the office.', 429);
  const p = await saveInterest(req.body, { ip: req.ip });
  // The office hears of it on their phones: whoever holds Prospects and works with that building.
  await import('./portal.js').then((m) => m.tellOffice(p.building_id, p.tour ? 'Somebody would like a tour' : 'Somebody asked about an apartment', p.name, '/?leasing=prospects', 'prospects'));
  res.json({ ok: true });
}));
