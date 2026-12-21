import { db } from './db.js';
import { addressOf, allPlaces, placeById } from './placeStore.js';
import { GIVEN } from './placeGiven.js';
import { settingsOf } from './applications.js';
import { placeDefaults } from './leaseTerms.js';
import { textLines } from './placeTexts.js';
import { unitStates } from './waitlist.js';
import { clockHere, todayHere } from './leasingRegion.js';
import { usDate, usPhone } from './usFormat.js';
import { getSmsSettings, optedOut, queueSms, ringOffice } from './sms.js';
import { rules, SCHEMA } from './smsAnswerRules.js';

// Texts answered by AI, and handed to a person. Asked for on 2026-12-21: simple questions to a property's number are
// answered at once, day and night, and anything else goes to the office.
//
// It is off until the master switches it on for a property (Text messages > Automatic). It says only what is in the
// facts below, which come from this app and from what the master typed for it; a reply with an amount, a link, a phone
// or a unit that is not in them never goes out, the office gets the text instead. It is told nothing about the person:
// a phone number is no proof of who is writing, so balances, leases and applications are always for the office.
//
// A person takes over when the text needs one, when somebody of the office types a reply, or when they press Take over.
// The AI then stays out of that conversation for three days, or until somebody presses Let the AI answer.
//
// sms_messages.ai says how each text that came in went: wait, busy, answered, nothing (a thank you), joined (answered
// with the one after it), handed, failed (the office got it, as before). sms_talks: who answers a number.

const MODEL = 'claude-opus-5-5';
const PAUSE = 7_000; // people send one thought in two or three texts: wait for the rest
const LATE = 3600_000; // a text older than this, after the server was down, is the office's
const QUIET_FOR = 3 * 86400_000;
const HOURLY = 8; // answers to one number: more than this is a machine at the other end, or somebody who needs a person
const DAILY = 20;
const LONGEST = 480; // three texts' worth
const HOME = /studio|loft|apartment|house|villa|\d\s*-?\s*(br|bd|bed)/i;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const site = () => (process.env.APP_URL || '').replace(/\/$/, '');
const nice = (phone) => usPhone(String(phone).replace(/^\+1(?=\d{10}$)/, ''));
const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** Why a text went to a person, as the office reads it. */
export const WHY = {
  asked: 'They asked for a person', tour: 'They want to set up or change a tour', repair: 'Something needs fixing', money: 'About their rent, a payment or a balance',
  lease: 'About their lease or moving out', application: 'About their application', complaint: 'A complaint', legal: 'About a notice, an eviction or the law',
  fair_housing: 'About fair housing, a disability or an assistance animal', emergency: 'EMERGENCY', stop: 'They ask for no more texts', picture: 'They sent a picture',
  rent: 'They ask what the rent is', unknown: 'The AI does not know the answer', limit: 'Many texts in a short time',
};

// ---------- the switch ----------

export async function aiSettings() {
  const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'sms_ai'").get();
  return { places: {}, ...(row ? JSON.parse(row.value) : {}) };
}
const of = (s, placeId) => ({ on: false, notes: '', ...s.places[Number(placeId) || 0] });
export const aiOn = async (placeId) => of(await aiSettings(), placeId).on;

/** The switch and the office's own words for one property. */
export async function saveAi({ place_id, on, notes } = {}) {
  const s = await aiSettings();
  const p = await placeById(place_id);
  if (!p) throw bad('Pick the property.', 404);
  const next = of(s, p.id);
  if (notes !== undefined) next.notes = text(notes, 4000);
  if (on !== undefined) {
    next.on = !!on;
    if (next.on && !process.env.CLAUDE_API_KEY && !process.env.ANTHROPIC_API_KEY && thinker === askClaude) throw bad('The AI key is not on the server.');
    const { why } = (await textLines(await getSmsSettings())).ofPlace(p.id);
    if (next.on && why) throw bad(why, 409);
  }
  s.places[p.id] = next;
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('sms_ai', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(s));
  return next;
}

// ---------- what it knows ----------

const range = (list, show) => { const [a, b] = [Math.min(...list), Math.max(...list)]; return a === b ? show(a) : `${show(a)} to ${show(b)}`; };

/** The open apartments of a property by type, as the waitlist sees them. A unit with a lease already started is not told. */
async function openHomes(placeId, today) {
  const rows = await db.prepare(`SELECT u.id, u.type, u.size_sqft, r.rent FROM prop_units u JOIN prop_buildings bl ON bl.id = u.building_id LEFT JOIN unit_rents r ON r.unit_id = u.id
    WHERE bl.place_id = ?`).all(placeId);
  const more = new Map(rows.filter((u) => HOME.test(u.type || '')).map((u) => [u.id, u]));
  const types = new Map();
  for (const u of await unitStates(today)) {
    const m = more.get(u.id);
    if (!m || u.state === 'blocked') continue; // not for rent, or an Airbnb: not told at all, not even its size
    const t = types.get(m.type) || { type: m.type, free: 0, soon: [], sizes: [], all: [], rents: [], priceless: false };
    types.set(m.type, t);
    const size = Number(m.size_sqft) > 0 && Number(m.size_sqft);
    if (size) t.all.push(size);
    if (u.draft || (u.state !== 'free' && u.state !== 'soon')) continue;
    if (size) t.sizes.push(size); // the sizes of what is open; of all of that type when none is
    if (u.state === 'free') t.free += 1; else t.soon.push(u.from);
    if (Number(m.rent) > 0) t.rents.push(Number(m.rent)); else t.priceless = true;
  }
  for (const t of types.values()) if (!t.sizes.length) t.sizes = t.all;
  return [...types.values()].sort((a, b) => a.type.localeCompare(b.type, undefined, { numeric: true }));
}

/**
 * One type of apartment, in a line: "2BR: open now; 850 to 900 sq ft; rent $1,100 to $1,250 a month". How many are empty is
 * nobody's business, and one whose lease ends soon may still be renewed.
 */
function homeLine(h) {
  const soon = h.soon.length && `none open now, one may open from ${usDate([...h.soon].sort()[0])}, not sure yet`;
  const open = h.free ? 'open now' : soon;
  const rent = open && (h.priceless ? 'the rent is not known here' : `rent ${range(h.rents, usd)} a month`);
  return `${h.type}: ${[open || 'none open now, there is a waitlist', h.sizes.length && `${range(h.sizes, (n) => String(Math.round(n)))} sq ft`, rent].filter(Boolean).join('; ')}`;
}

/** Everything the AI may say about a property: { name, phone, emergency, words, missing }. `missing`: what people often ask that is not filled in. `typed`: the office's notes while they are being written. */
export async function factsOf(placeId, now = Date.now(), typed = null) {
  const p = await placeById(placeId);
  if (!p) return null;
  const s = await settingsOf(p);
  const d = await placeDefaults(p);
  const line = (await textLines(await getSmsSettings())).ofPlace(p.id);
  const homes = await openHomes(p.id, todayHere());
  const notes = typed ?? of(await aiSettings(), p.id).notes;
  const given = p.name.toLowerCase() === GIVEN.name.toLowerCase() ? GIVEN : {};
  const shown = (v) => (v ? nice(v) || v : null);
  const phone = shown(p.phone || d.office_phone || given.phone);
  const emergency = shown(d.emergency_phone);
  const address = p.address ? addressOf(p) : given.address;
  const { date, time } = clockHere(now);
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const fee = (label, v, more = '') => Number(v) > 0 && `${label}: ${usd(v)}${more}`;
  const words = [
    `Property: ${line.name || p.name}, apartments for rent`,
    address && `Address: ${address}`,
    phone && `Office phone: ${phone}`, p.email && `Office email: ${p.email}`, d.office_hours && `Office hours: ${d.office_hours}`, emergency && `24-hour emergency line: ${emergency}`,
    `Now: ${day} ${usDate(date)}, ${time}`,
    homes.length && `Apartments today:\n${homes.map((h) => `- ${homeLine(h)}`).join('\n')}`,
    fee('Application fee for one person', s.application_fee, ', not refunded'), fee('Application fee for a couple', s.application_fee_couple, ', not refunded'), fee('Application deposit', s.application_deposit),
    fee('Security deposit', d.security_deposit), fee('Administration fee', d.admin_fee),
    fee('Pet fee for each animal', d.pet_fee), fee('Pet rent a month for each animal', d.pet_rent), fee('Pet deposit for each animal', d.pet_deposit), d.banned_breeds && `Breeds the insurer does not allow: ${d.banned_breeds}`,
    fee('Late fee', d.late_initial), fee('Late fee for each day after that', d.late_daily),
    s.open && site() && `To apply online: ${site()}/apply`,
    site() && `To ask for a tour: ${site()}/tour`,
    site() && `To be told when an apartment opens: ${site()}/interest`,
    s.criteria && `What the office looks at in an application, the same for everybody:\n${s.criteria}`,
    notes && `More from the office:\n${notes}`,
  ].filter(Boolean).join('\n');
  const missing = [
    homes.some((h) => h.priceless) && 'the rent of the open apartments',
    !d.office_hours && !/hours|open from|a\.?m\.?\b/i.test(notes) && 'office hours',
    !(Number(d.security_deposit) > 0) && !/deposit/i.test(notes) && 'the security deposit',
    !d.pet_fee && !d.pet_rent && !/\bpets?\b|\bdogs?\b|\banimals?\b/i.test(notes) && 'pets',
    !/water|electric|utilit/i.test(notes) && 'utilities',
    !phone && 'the office phone',
  ].filter(Boolean);
  return { name: line.name || p.name, phone, emergency, words, missing };
}

// ---------- thinking ----------

/** What the AI makes of a conversation, as SCHEMA. Should the model decline, the API's own fallback reads it in the same call. */
async function askClaude({ system, talk }) {
  const { claude } = await import('./ai.js');
  const m = await claude.beta.messages.create({
    model: MODEL, max_tokens: 4000, system, output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    messages: [{ role: 'user', content: talk }],
  }, { timeout: 60_000 });
  if (m.stop_reason === 'refusal') return { do: 'person', reason: 'unknown' };
  if (m.stop_reason !== 'end_turn') throw new Error(`The AI stopped early (${m.stop_reason}).`);
  return JSON.parse(m.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
}
let thinker = askClaude;
/** For the tests: who thinks in place of the AI. */
export const useThinker = (fn) => { thinker = fn || askClaude; };

const digits = (s) => String(s).replace(/\D/g, '');
/** What a reply says that is not in the facts: amounts, links, phone numbers and unit numbers. */
export function strays(reply, facts) {
  const amounts = (s) => [...s.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|bucks|d[oó]lares)/gi)].map((m) => Number((m[1] || m[2]).replace(/,/g, '')));
  const known = new Set(amounts(facts));
  const links = [...reply.matchAll(/(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|co|net|org|us|info|io)\b\S*/gi)].map((m) => m[0].replace(/[.,!?)]+$/, ''));
  const phones = [...reply.matchAll(/\+?\d[\d\s().-]{8,}\d/g)].map((m) => digits(m[0])).filter((n) => n.length >= 10);
  const units = [...reply.matchAll(/(?:\b(?:unit|apt\.?|apartment|apartamento|unidad)\s*#?|#)\s*(\d{2,4}[a-z]?)\b/gi)].map((m) => m[1]);
  return [
    ...amounts(reply).filter((n) => !known.has(n)).map(usd),
    ...links.filter((l) => !facts.toLowerCase().includes(l.toLowerCase())),
    ...phones.filter((n) => !digits(facts).includes(n.slice(-10))),
    ...units.filter((u) => !new RegExp(`\\b${u}\\b`, 'i').test(facts)),
  ];
}

/** Plain characters, so a text is not cut into short pieces by the phone companies, and no longer than a few texts. */
function plain(s) {
  const t = text(s, 2000).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\*\*|__|`/g, '')
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/ {2,}/g, ' ').trim();
  if (t.length <= LONGEST) return t;
  const cut = t.slice(0, LONGEST);
  const end = Math.max(...['. ', '! ', '? ', '\n'].map((e) => cut.lastIndexOf(e)));
  return end > 100 ? cut.slice(0, end + 1).trim() : `${cut.slice(0, LONGEST - 3).trim()}...`;
}

const PERSON = /^(a |an |the |una )?(real )?(person|human|agent|representative|operator|office|manager|persona|oficina)( please)?$/i;
const CRISIS = /\b(suicid\w*|kill(ing)? myself|end my life|hurt(ing)? myself|want to die|matarme)\b/i;
const DANGER = /\b(on fire|there('?s| is) (a )?fire|house fire|gas leak|smell(s|ing)? (of |like )?gas|carbon monoxide|smell(s|ing)? (of )?smoke|full of smoke|call(ing)? 911|breaking in(to)?|gunshots?|shooting|overdos\w*|not breathing|can'?t breathe|kill me|incendio|fuga de gas)\b/i;

/**
 * What to do with a conversation: { do: 'answer' | 'person' | 'nothing', text, reason, note, language }. `messages`:
 * [{ them, body }], oldest first, ending with theirs. The text of an answer has been checked against the facts.
 */
export async function think(messages, facts) {
  const back = [...messages].reverse().findIndex((m) => !m.them); // how many they wrote since the last one of ours
  const newest = (back < 0 ? messages : messages.slice(messages.length - back)).map((m) => m.body);
  const said = newest.join('\n');
  const language = /[¿¡ñ]|\b(hola|gracias|tiene|cu[aá]nto|departamento|apartamento|renta)\b/i.test(said) ? 'es' : 'en';
  if (CRISIS.test(said)) return { do: 'person', reason: 'emergency', crisis: true, note: text(said, 200), text: '', language };
  if (DANGER.test(said)) return { do: 'person', reason: 'emergency', note: text(said, 200), text: '', language };
  if (newest.some((b) => PERSON.test(b.trim().replace(/[.!?]+$/, '')))) return { do: 'person', reason: 'asked', note: '', text: '', language };
  if (newest.every((b) => b === '[picture]')) return { do: 'person', reason: 'picture', note: '', text: '', language };
  const talk = `<conversation>\n${messages.map((m) => `${m.them ? 'THEM' : 'OFFICE'}: ${text(m.body, 1000)}`).join('\n')}\n</conversation>\n\nTheir newest messages, to be answered now:\n${said}`;
  const r = await thinker({ system: rules(facts), talk, facts });
  const out = { do: r?.do, reason: r?.reason, note: text(r?.note, 200), text: plain(r?.text), language: r?.language === 'es' ? 'es' : 'en' };
  if (out.do === 'nothing') return { ...out, text: '', reason: 'none' };
  if (out.do !== 'answer') { // what they are told: the AI's line saying what a person will answer, checked as an answer is
    const line = out.text && !strays(out.text, facts.words).length && out.text.length <= 220 ? out.text : '';
    return { ...out, do: 'person', text: line, reason: WHY[out.reason] ? out.reason : 'unknown' };
  }
  const odd = strays(out.text, facts.words);
  if (!out.text || odd.length) return { ...out, do: 'person', text: '', reason: 'unknown', note: out.note || text(said, 200), odd };
  return { ...out, reason: 'none' };
}

// ---------- the words that are always the same ----------

const INTRO = { en: 'This is an automated assistant. Text PERSON to reach the office.', es: 'Soy un asistente automático. Escriba PERSONA para hablar con la oficina.' };
/** What goes out: an answer, the first one in a day with who is writing and how to reach a person; or the line that says a person will answer. */
export function wordsFor(r, f, first) {
  const es = r.language === 'es';
  if (r.do === 'answer') return first ? `${r.text.startsWith(f.name) ? '' : `${f.name}: `}${r.text}\n${INTRO[r.language]}` : r.text;
  if (r.do !== 'person' || r.reason === 'stop') return '';
  if (r.crisis) {
    return es ? `${f.name}: No está solo. Llame o escriba al 988 a cualquier hora para hablar con alguien ahora. Si está en peligro, llame al 911. Ya avisamos a la oficina.`
      : `${f.name}: You are not alone. Call or text 988 any time to talk to somebody now. If you are in danger, call 911. We have told the office.`;
  }
  if (r.reason === 'emergency') {
    const call = f.emergency || f.phone;
    return es ? `${f.name}: Si alguien está en peligro, llame al 911 ahora.${call ? ` Llame también a la oficina al ${call}.` : ''} Ya avisamos a la oficina.`
      : `${f.name}: If anyone is in danger, call 911 now.${call ? ` Then call the office at ${call}.` : ''} We have told the office.`;
  }
  const said = r.text && r.reason !== 'limit' ? `${r.text.startsWith(f.name) ? '' : `${f.name}: `}${r.text}` : null; // the AI's own line: what a person will answer
  return es ? `${said || `${f.name}: Gracias por su mensaje. Una persona de la oficina le contestará aquí.`}${f.phone ? ` Si es urgente, llame al ${f.phone}.` : ''}`
    : `${said || `${f.name}: Thanks for your message. A person from our office will answer you here.`}${f.phone ? ` If you need us sooner, call ${f.phone}.` : ''}`;
}

// ---------- who answers a number ----------

const TYPED = "direction = 'out' AND created_by IS NOT NULL AND kind IN ('manual', 'reply') AND status <> 'cancelled'";
/** Who answers this number: { person, needs, why, note, until }. `needs`: it was handed to the office and nobody has typed an answer yet. */
export async function talkOf(phone, now = Date.now()) {
  const row = await db.prepare('SELECT * FROM sms_talks WHERE phone = ?').get(phone);
  const typed = Number((await db.prepare(`SELECT max(created_at) AS at FROM sms_messages WHERE phone = ? AND ${TYPED}`).get(phone))?.at) || 0;
  const at = Number(row?.at) || 0;
  const held = Math.max(row?.mode === 'person' ? at : 0, typed);
  const person = held > (row?.mode === 'ai' ? at : 0) && now - held < QUIET_FOR;
  const needs = row?.mode === 'person' && !!row.why && typed < at;
  return { person, needs, why: needs ? WHY[row.why] || row.why : null, note: needs ? row.note : null, until: person ? held + QUIET_FOR : null };
}
/** The same for the inbox's list: true while the number in this column waits for a person. */
export const NEEDS = (phone) => `EXISTS (SELECT 1 FROM sms_talks k WHERE k.phone = ${phone} AND k.mode = 'person' AND k.why IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM sms_messages WHERE phone = k.phone AND ${TYPED} AND created_at >= k.at))`;

/** Who answers from now on: 'person' or 'ai'. `why` and `note` when the AI hands it over. */
export const setTalk = (phone, mode, { why = null, note = null, by = null, now = Date.now() } = {}) => db.prepare(`INSERT INTO sms_talks (phone, mode, why, note, by_user, at) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (phone) DO UPDATE SET mode = excluded.mode, why = excluded.why, note = excluded.note, by_user = excluded.by_user, at = excluded.at`).run(phone, mode, why, note || null, by, now);

// ---------- answering ----------

const mark = (id, ai, error = null) => db.prepare('UPDATE sms_messages SET ai = ?, error = ? WHERE id = ?').run(ai, error, id);
/** The office has nothing to do for these: they do not count as unread. */
const done = (m) => db.prepare("UPDATE sms_messages SET read_at = ? WHERE phone = ? AND direction = 'in' AND read_at IS NULL AND id <= ? AND ai IN ('answered', 'nothing', 'joined')").run(Date.now(), m.phone, m.id);
const answers = async (phone, since) => (await db.prepare("SELECT count(*)::int AS n FROM sms_messages WHERE phone = ? AND direction = 'out' AND event = 'ai' AND created_at > ?").get(phone, since)).n;
/** Whether a later text of theirs is the AI's too: that one is answered, with this one in it. */
const followed = async (m) => !!(await db.prepare("SELECT 1 FROM sms_messages WHERE phone = ? AND direction = 'in' AND id > ? AND ai IN ('wait', 'busy', 'answered', 'nothing', 'handed') LIMIT 1").get(m.phone, m.id));

async function answerOne(m, now) {
  if (await followed(m)) return mark(m.id, 'joined');
  if (await optedOut(m.phone)) return mark(m.id, null);
  // As if there were no AI: it stays unread and the office hears of it.
  const toOffice = async (error = null) => { await mark(m.id, error ? 'failed' : null, error); await ringOffice(m); };
  if (!(await aiOn(m.place_id)) || (await talkOf(m.phone, now)).person) return toOffice();
  if (now - Number(m.created_at) > LATE) return toOffice('It came in while the app was off.');
  let r;
  try {
    const facts = await factsOf(m.place_id, now);
    if (await answers(m.phone, now - 3600_000) >= HOURLY || await answers(m.phone, now - 86400_000) >= DAILY) r = { do: 'person', reason: 'limit', language: 'en' };
    else {
      const rows = await db.prepare(`SELECT direction, body FROM sms_messages WHERE phone = ? AND status NOT IN ('cancelled', 'failed', 'scheduled') AND created_at > ? AND (direction = 'out' OR id <= ?)
        ORDER BY created_at DESC, id DESC LIMIT 14`).all(m.phone, now - 30 * 86400_000, m.id);
      const list = rows.reverse().map((x) => ({ them: x.direction === 'in', body: x.body }));
      r = await think(list[list.length - 1]?.them ? list : [...list, { them: true, body: m.body }], facts);
    }
    if (await followed(m)) return mark(m.id, 'joined'); // they wrote on meanwhile
    if ((await talkOf(m.phone, now)).person) return toOffice(); // or somebody of the office was quicker
    const words = wordsFor(r, facts, !(await answers(m.phone, now - 86400_000)));
    if (words) await queueSms({ phone: m.phone }, words, { kind: 'reply', event: 'ai', event_key: `ai:${m.id}`, line: (await textLines(await getSmsSettings())).ofPlace(m.place_id) });
  } catch (e) {
    console.error('[sms] ai:', e.message);
    return toOffice(String(e.message).slice(0, 300) || 'The AI did not answer.');
  }
  if (r.do === 'person') {
    await setTalk(m.phone, 'person', { why: r.reason, note: r.note });
    await mark(m.id, 'handed');
    return ringOffice(m, { title: r.reason === 'emergency' ? 'EMERGENCY by text' : 'A text needs a person', body: `${m.name || nice(m.phone)}: ${r.note || m.body}` });
  }
  await mark(m.id, r.do === 'answer' ? 'answered' : 'nothing');
  return done(m);
}

/** Answer what has come in for the AI. Each text is taken by one round only. Returns how many were taken. */
export async function answerWaiting({ now = Date.now(), pause = PAUSE } = {}) {
  const ids = await db.prepare("SELECT id FROM sms_messages WHERE ai = 'wait' AND created_at <= ? ORDER BY id LIMIT 20").all(now - pause);
  let n = 0;
  const each = async ({ id }) => {
    const m = await db.prepare("UPDATE sms_messages SET ai = 'busy' WHERE id = ? AND ai = 'wait' RETURNING *").get(id);
    if (!m) return;
    n += 1;
    await answerOne(m, now).catch(async (e) => { console.error('[sms] ai:', e.message); await mark(m.id, 'failed', String(e.message).slice(0, 300)); });
  };
  for (let i = 0; i < ids.length; i += 5) await Promise.all(ids.slice(i, i + 5).map(each));
  return n;
}
/** Given back to the AI: their last text, if nobody has answered it and it is recent, is answered now. */
export async function takeBack(phone, now = Date.now()) {
  const m = await db.prepare(`SELECT i.id, i.place_id FROM sms_messages i WHERE i.phone = ? AND i.direction = 'in' AND i.ai IS NULL AND i.created_at > ?
    AND NOT EXISTS (SELECT 1 FROM sms_messages o WHERE o.phone = i.phone AND o.direction = 'out' AND o.status <> 'cancelled' AND o.id > i.id)
    ORDER BY i.id DESC LIMIT 1`).get(phone, now - LATE);
  if (!m || !(await aiOn(m.place_id)) || await optedOut(phone)) return false;
  await db.prepare("UPDATE sms_messages SET ai = 'wait' WHERE id = ? AND ai IS NULL").run(m.id);
  answerSoon();
  return true;
}
/** Look again once they have had time to finish what they are writing. */
export function answerSoon() {
  if (process.env.NODE_TEST_CONTEXT) return; // the tests call answerWaiting themselves
  setTimeout(() => answerWaiting().catch((e) => console.error('[sms] ai:', e.message)), PAUSE + 200).unref();
}
/** After a restart: a text it was busy with is taken again (its answer is written once only). */
export const resumeAnswers = () => db.prepare("UPDATE sms_messages SET ai = 'wait' WHERE ai = 'busy'").run();

// ---------- the settings screen ----------

/** Every property with its switch, what the AI knows of it and how it has been going. */
export async function aiOverview(now = Date.now()) {
  const s = await aiSettings();
  const lines = await textLines(await getSmsSettings());
  const count = await db.prepare('SELECT place_id, ai, count(*)::int AS n FROM sms_messages WHERE ai IS NOT NULL AND created_at > ? GROUP BY place_id, ai').all(now - 30 * 86400_000);
  const last = await db.prepare("SELECT ai, error FROM sms_messages WHERE ai IN ('answered', 'nothing', 'handed', 'failed') ORDER BY id DESC LIMIT 1").get();
  const places = [];
  for (const p of await allPlaces()) {
    const f = await factsOf(p.id, now);
    const n = (...k) => count.filter((c) => c.place_id === p.id && k.includes(c.ai)).reduce((a, c) => a + c.n, 0);
    places.push({ id: p.id, name: p.name, ...of(s, p.id), why: lines.ofPlace(p.id).why, facts: f.words, missing: f.missing, answered: n('answered'), handed: n('handed'), failed: n('failed') });
  }
  places.sort((a, b) => Number(!!a.why) - Number(!!b.why));
  return { places, trouble: last?.ai !== 'failed' ? null : /credit balance/i.test(last.error || '') ? 'The AI account is out of credit, so texts go to the office. Add credit and it answers again by itself.' : 'The AI could not answer the last text, so it went to the office.' };
}

/** What the AI would answer, for the box to try it out: nothing is sent and nothing is kept. */
export async function tryAi({ place_id, messages, notes } = {}) {
  const list = (Array.isArray(messages) ? messages : []).slice(-14).map((m) => ({ them: !!m?.them, body: text(m?.body, 1000) })).filter((m) => m.body);
  if (!list.length || !list[list.length - 1].them) throw bad('Write what somebody would text.');
  const facts = await factsOf(place_id, Date.now(), notes === undefined ? null : text(notes, 4000));
  if (!facts) throw bad('Pick the property.', 404);
  let r;
  try { r = await think(list, facts); } catch (e) {
    console.error('[sms] ai:', e.message);
    throw bad(/credit balance/i.test(e.message) ? 'The AI account is out of credit.' : 'The AI did not answer. Try again in a minute.', 502);
  }
  return { do: r.do, why: r.do === 'person' ? WHY[r.reason] : null, note: r.note, text: wordsFor(r, facts, !list.some((m) => !m.them)) };
}
