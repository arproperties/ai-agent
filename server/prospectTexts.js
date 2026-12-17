import { Router } from 'express';
import { db } from './db.js';
import { bad } from './leasing.js';
import { usDate } from './usFormat.js';
import { mustBeMine, onlyMine } from './buildingAccess.js';
import { getSmsSettings, fill, firstName, companyName } from './sms.js';
import { ownPlace, textLines } from './placeTexts.js';
import { addressOf, allPlaces } from './placeStore.js';
import { GIVEN } from './placeGiven.js';
import { whenText } from './smsAuto.js';
import { unitStates } from './waitlist.js';
import { NOT_AGREED } from './textConsent.js';
import { reachable, picked, tellOne, ways, OFFER_HOURS } from './tellPeople.js';

// Writing to prospects (server/prospects.js): are they still interested, would they like to reserve
// a tour, a unit that is open or on a discount, a reminder of the tour they booked, or staff's own
// words. A person picks who and presses Send; their answers land in Text messages and show on the
// prospect. The reminders that go by themselves, the day before and two hours before, are the
// automatic texts (server/smsAuto.js).
//
// needs: the yes a text of that kind takes (server/textConsent.js). A reminder is about their own
// tour; the others advertise an apartment, so they go only to somebody who agreed to offers.

export const KINDS = [
  { key: 'interested', label: 'Still interested?', needs: 'offers', subject: 'Are you still looking for an apartment?',
    body: 'Hi {first}, this is {company}. Are you still interested in {place}? Just reply to let us know, and we will help you with the next step.' },
  { key: 'tour', label: 'Reserve a tour', needs: 'offers', subject: 'Reserve your tour',
    body: 'Hi {first}, this is {company}. Would you like to reserve a tour of {place}? Reply with a day and time that works for you, or pick a day here: {link}' },
  { key: 'offer', label: 'Open unit or discount', needs: 'offers', subject: 'An apartment for you at {company}',
    body: 'Hi {first}, this is {company}. {open} {deal} If you are still interested, reply to this message or pick a day for a tour here: {link}' },
  { key: 'reminder', label: 'Tour reminder', needs: 'texts', subject: 'Your tour on {when}',
    body: 'Hi {first}, this is {company}. A reminder that your tour of {place} is on {when}. Reply if you need to change it.' },
  { key: 'own', label: 'Write my own', needs: 'offers', subject: 'A message from {company}', body: 'Hi {first}, this is {company}. ' },
];
const NAMES = Object.fromEntries(KINDS.map((k) => [k.key, k]));

/** The place as each message says it: their unit, else the building, else the apartments in general. */
export function placeFor(kind, p) {
  if (p.unit_no) return `unit ${p.unit_no} at ${p.building}`;
  if (kind === 'interested') return p.building ? `an apartment at ${p.building}` : 'an apartment with us';
  return p.building || (kind === 'reminder' ? 'the property' : 'our apartments');
}

const OPEN = `SELECT p.id, p.full_name, p.phone, p.email, p.building_id, p.unit_id, p.status, p.viewing_at, p.asked_at, p.asked_what, p.asked_how, p.created_by, bl.name AS building, u.unit_no
  FROM lease_prospects p LEFT JOIN prop_buildings bl ON bl.id = p.building_id LEFT JOIN prop_units u ON u.id = p.unit_id LEFT JOIN lease_bookings b ON b.id = p.booking_id
  WHERE p.status <> 'lost' AND (p.booking_id IS NULL OR b.id IS NULL OR b.status = 'cancelled')`;

const site = () => (process.env.APP_URL || '').replace(/\/$/, '');
export const interestLink = () => `${site()}/interest`;
/**
 * Who writes to somebody with this building: { name, plain, invite }, the last two being what goes under every email:
 * whose it is, how to stop them, and for somebody who cannot be texted, where to say yes.
 */
async function writers() {
  const lines = await textLines(await getSmsSettings());
  const own = await ownPlace();
  const office = await companyName();
  const c = await db.prepare('SELECT phone, address, city, state, zip FROM prop_companies ORDER BY id LIMIT 1').get();
  const places = new Map((await allPlaces()).map((p) => [p.id, p]));
  const first = lines.ofPlace(null).place_id;
  return (buildingId) => {
    const line = buildingId ? lines.ofBuilding(buildingId) : lines.ofPlace(own);
    const p = places.get(line.place_id);
    const name = line.name || office;
    const at = p && p.id !== first ? p : p?.address ? p : { ...c, phone: p?.phone || c?.phone };
    return { name, ...foot([name, addressOf(at) || (p?.name === GIVEN.name ? GIVEN.address : null), at.phone || (p?.name === GIVEN.name ? GIVEN.phone : null)].filter(Boolean).join('\n')) };
  };
}
function foot(from) {
  return { plain: `\n\n${from}\n\nNo more emails like this? Reply and tell us.`, invite: `\n\nWant a text when an apartment opens or we have a special? Say yes here: ${interestLink()}` };
}

/** The prospects still open, each with what can be said to them and why they cannot be texted (for each kind of message) or emailed. */
async function people(now) {
  const mine = onlyMine('p.building_id', 'p.created_by');
  const rows = await db.prepare(`${OPEN}${mine ? ` AND ${mine.sql}` : ''} ORDER BY lower(p.full_name), p.id`).all(...(mine?.args || []));
  const why = { texts: await reachable(rows, 'texts'), offers: await reachable(rows, 'offers') };
  const from = await writers();
  return rows.map((p, i) => {
    const tour = Number(p.viewing_at) > now ? Number(p.viewing_at) : null;
    const no = why.offers[i].no_text;
    const under = from(p.building_id);
    return { ...p, company: under.name, no_email: why.offers[i].no_email, no_text: Object.fromEntries(KINDS.map((k) => [k.key, why[k.needs][i].no_text])),
      viewing_at: undefined, tour_at: tour, when: tour ? whenText(tour) : null, asked_at: p.asked_at == null ? null : Number(p.asked_at),
      place: Object.fromEntries(KINDS.map((k) => [k.key, placeFor(k.key, p)])), foot: `${no === NOT_AGREED.offers || no === 'No phone number' ? under.invite : ''}${under.plain}` };
  });
}

export async function listTexts(now = Date.now()) {
  const all = await unitStates();
  const states = new Map(all.map((u) => [u.id, u]));
  const taken = (u) => (u && ['let', 'held', 'blocked'].includes(u.state) ? `Unit ${u.unit_no} is ${u.state === 'let' && u.until ? `taken until ${usDate(u.until)}` : 'not open'}` : null);
  const units = all.filter((u) => ['free', 'soon'].includes(u.state)).sort((a, b) => Number(a.state === 'soon') - Number(b.state === 'soon'))
    .map((u) => ({ id: u.id, label: `Unit ${u.unit_no} at ${u.building}`, says: `Unit ${u.unit_no} at ${u.building} ${u.state === 'soon' ? `will be available from ${usDate(u.from)}` : 'is available now'}.`, draft: u.draft }));
  // With no unit named: only what is true today.
  const any = all.some((u) => u.state === 'free') ? 'We have apartments available now.' : units.length ? 'We have an apartment opening soon.' : 'Are you still looking for an apartment?';
  return { ...(await ways(await getSmsSettings())), company: await companyName(), link: interestLink(), offer_hours: OFFER_HOURS, kinds: KINDS, units, any,
    people: (await people(now)).map((p) => ({ ...p, unit_note: taken(states.get(p.unit_id)) })) };
}

/** Send one of the messages to the people picked. Says for each whether it went, and why not; only who was really told is marked so. */
export async function tellProspects({ kind, body, subject, to, unit_id } = {}, by, now = Date.now()) {
  const k = NAMES[kind];
  if (!k) throw bad('Choose what to send.');
  const words = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (words.length > 1000) throw bad('Keep the message under 1,000 characters.');
  const who = picked(to, bad);
  if (words.length < 10 && [...who.values()].some((t) => t.text || t.email)) throw bad('Write the message.');
  for (const id of who.keys()) await mustBeMine('prospect', id, 'Prospect not found');
  if (kind === 'offer' && unit_id) {
    const u = (await unitStates()).find((x) => x.id === Number(unit_id));
    if (!u) throw bad('Unit not found', 404);
    if (!['free', 'soon'].includes(u.state)) throw bad(`Unit ${u.unit_no} is not available anymore. Pick another one.`, 409);
  }
  const settings = await getSmsSettings();
  const open = new Map((await people(now)).map((p) => [p.id, p]));
  const out = [];
  for (const [id, how] of who) {
    const p = open.get(id);
    if (!p) { out.push({ id, name: null, told: false, how: [], problems: ['Already leased, or marked lost'] }); continue; }
    if (kind === 'reminder' && !p.tour_at) { out.push({ id, name: p.full_name, told: false, how: [], problems: ['No tour booked'] }); continue; }
    const own = { first: firstName(p.full_name), name: p.full_name, company: p.company, link: interestLink(), place: p.place[kind], when: p.when, unit: p.unit_no, building: p.building };
    const r = await tellOne({ ...p, no_text: p.no_text[kind] }, how, { msg: fill(words, own), subject: fill(String(subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || k.subject, own), foot: p.foot, settings, by,
      needs: k.needs, event: kind === 'reminder' ? 'viewing_reminder' : null });
    if (r.told) await db.prepare('UPDATE lease_prospects SET asked_at = ?, asked_what = ?, asked_how = ? WHERE id = ?').run(now, kind, r.how.join(', '), id);
    out.push(r);
  }
  return { told: out.filter((r) => r.told).length, people: out };
}

// ---------- routes ----------

export const prospectTextRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

prospectTextRoutes.get('/prospects/texts', wrap(async (req, res) => res.json(await listTexts())));
prospectTextRoutes.post('/prospects/texts', wrap(async (req, res) => res.json(await tellProspects(req.body, req.user.id))));
