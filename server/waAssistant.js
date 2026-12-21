import { Router } from 'express';
import { db } from './db.js';
import { loadRules, saveRules, ruleReply } from './waRules.js';

// The WhatsApp rent assistant. A guest writes "rent" (or "studio", "apartment" ...) to the ARS number and the
// assistant shows the apartments, quotes a price by the month or by the night, negotiates a little and takes
// their name and asks the person's own questions (the Emirates ID to begin with). Everything it needs is kept in Reem: the apartments (wa_apartments), the words it
// says (wa_scripts, edited on the WhatsApp inbox's Scripts screen) and the people it takes details from
// (wa_rent_leads). It is off until the person switches it on.
//
// One guest message in -> { handled, out }. out is a list of messages for Meta: { text } or { body, buttons }.
// server/waInbox.js sends them. The lowest price never leaves this file: the guest is only ever told the price
// the assistant is quoting at that moment.

const SESSION_SECONDS = 6 * 60 * 60;
const TRIGGER = /\b(rent|rental|rents|1\s?-?\s?br|1\s?bed(room)?s?|one\s+bedroom|studio|studios|apartment|flat|monthly|ayla)\b/i;
const WANTS_A_PERSON = /\b(reception|receptionist|human|real person|speak to|talk to|someone|call me|agent)\b/i;

// ---- the words ----------------------------------------------------------------------------------------------------
// {name} is replaced when the assistant speaks. The person edits these on the Scripts screen; an empty text puts
// the one below back.
export const SCRIPT = [
  { key: 'hello', label: 'First message, with the apartments listed below it', text: "Hello! I'm {assistant}, the virtual assistant of ARS. Here are the apartments available. Which one would you like to hear about?", vars: '{assistant}' },
  { key: 'hello_none', label: 'First message when no apartment is on offer', text: "Hello! I'm {assistant}, the virtual assistant of ARS. We have no apartment open right now. Please message us again soon. {reception}", vars: '{assistant} {reception}' },
  { key: 'picked', label: 'After they choose an apartment', text: 'Good choice: the {label}. Would you like to stay by the night, or rent by the month?', vars: '{label}' },
  { key: 'ask_months', label: 'Asking for how many months', text: 'For how many months would you like to rent it? Choose from 1 to 12.', vars: '' },
  { key: 'quote_month', label: 'Quoting the monthly price', text: 'For {months} months, the {label} is {price} per month.{best} Would you like to take it, or make me an offer?', vars: '{months} {label} {price} {best}' },
  { key: 'best_12', label: 'Added to the quote for a 12-month contract', text: ' A 12-month contract gives you the best price.', vars: '' },
  { key: 'bad_offer', label: 'When the offer is not a number', text: 'Please type the monthly rent you have in mind, in AED, as a number.', vars: '' },
  { key: 'deal_month', label: 'Offer accepted (monthly)', text: 'Deal! {price} per month for {months} months.', vars: '{price} {months}' },
  { key: 'counter_month', label: 'First counter-offer (monthly)', text: 'Thank you for your offer. I can come down to {price} per month for {months} months. What do you think?', vars: '{price} {months}' },
  { key: 'final_month', label: 'Final price (monthly)', text: 'I understand. The best I can do is {price} per month for {months} months. That is my final price.', vars: '{price} {months}' },
  { key: 'accepted_month', label: 'Price agreed, asking for their name (monthly)', text: 'Wonderful! The {label} for {price} per month, {months} months. To reserve it, please type your name. Our team will contact you to arrange a viewing and the contract.', vars: '{label} {price} {months}' },
  { key: 'ask_checkin', label: 'Asking for the check-in date (by the night)', text: 'Lovely! What is your check-in date? Please type it like 25/12/2026.', vars: '' },
  { key: 'bad_checkin', label: 'When the check-in date is not understood', text: 'What is your check-in date? Please type it like 25/12/2026, from today on.', vars: '' },
  { key: 'ask_checkout', label: 'Asking for the check-out date', text: 'Check-in {checkin}. And your check-out date? (for example 28/12/2026)', vars: '{checkin}' },
  { key: 'bad_checkout', label: 'When the check-out date is not understood', text: 'Please type a check-out date after your check-in, like 28/12/2026 (up to 90 nights).', vars: '' },
  { key: 'ask_guests', label: 'Asking for the number of guests', text: 'Check-out {checkout}. How many guests?', vars: '{checkout}' },
  { key: 'bad_guests', label: 'When the number of guests is not understood', text: 'Please type the number of guests, for example 2.', vars: '' },
  { key: 'quote_night', label: 'Quoting the nightly price', text: 'For {nights} night(s), the {label} is {price} per night, {total} in total. Would you like to take it, or make me an offer?', vars: '{nights} {label} {price} {total}' },
  { key: 'night_tbc', label: 'No nightly price on this apartment', text: 'Thank you. Our reception team will confirm the price for your dates. To note your request, please type your name.', vars: '' },
  { key: 'bad_night_offer', label: 'When the nightly offer is not a number', text: 'Please type the price per night you have in mind, in AED, as a number.', vars: '' },
  { key: 'deal_night', label: 'Offer accepted (by the night)', text: 'Deal! {price} per night, {total} in total for {nights} night(s).', vars: '{price} {total} {nights}' },
  { key: 'counter_night', label: 'First counter-offer (by the night)', text: 'Thank you for your offer. I can come down to {price} per night, {total} in total. What do you think?', vars: '{price} {total}' },
  { key: 'final_night', label: 'Final price (by the night)', text: 'I understand. The best I can do is {price} per night, {total} in total. That is my final price.', vars: '{price} {total}' },
  { key: 'accepted_night', label: 'Price agreed, asking for their name (by the night)', text: 'Wonderful! The {label} for {price} per night, {total} in total for {nights} night(s). To reserve it, please type your name. Our reception team will contact you to confirm your booking.', vars: '{label} {price} {total} {nights}' },
  { key: 'bad_name', label: 'When the name is not understood', text: 'Please type your name.', vars: '' },
  { key: 'ask_eid', label: 'Asking for the Emirates ID', text: 'Thank you, {first}. Now please type your Emirates ID number (15 digits, starting with 784).', vars: '{first}' },
  { key: 'bad_eid', label: 'When the Emirates ID is not understood', text: 'Please type your Emirates ID number: 15 digits, starting with 784 (for example 784-1990-1234567-1).', vars: '' },
  { key: 'bad_number', label: 'When a number was asked and something else came', text: 'Please type a number.', vars: '' },
  { key: 'bad_date', label: 'When a date was asked and is not understood', text: 'Please type the date like 25/12/2026.', vars: '' },
  { key: 'bad_text', label: 'When the answer is empty or too long', text: 'Please type a short answer.', vars: '' },
  { key: 'thanks', label: 'After the details are taken', text: 'Thank you, {first}! Our team will contact you very soon.', vars: '{first}' },
  { key: 'decline', label: 'When they say no thank you', text: 'No problem, thank you for your time. If you change your mind, I am here.', vars: '' },
  { key: 'ended', label: 'When they end the chat (stop, cancel)', text: 'Okay, I have ended our chat. Message "rent" any time to start again.', vars: '' },
  { key: 'reception', label: 'The sentence about reception', text: 'If anything is unclear, please get in touch with our reception team{phone}.', vars: '{phone}' },
  { key: 'choose_option', label: 'When they type something it cannot match', text: 'Please choose one of the options.', vars: '' },
  { key: 'lost', label: 'When the chat lost its place', text: 'Let us start again.', vars: '' },
];
const DEFAULT = Object.fromEntries(SCRIPT.map((s) => [s.key, s.text]));

const aed = (n) => `AED ${Math.round(Number(n)).toLocaleString('en-US')}`;
const fill = (text, vars = {}) => String(text).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

// ---- settings and scripts -----------------------------------------------------------------------------------------
const RENT_DEFAULTS = { rent_on: 'false', rent_assistant: 'Ayla', rent_extra_percent: '3', rent_month_steps: '100,50', rent_night_steps: '50,20', rent_reception_phone: '', rent_alert_phone: '', rent_alert_near: '500', rent_alert_near_night: '50', rent_alert_template: '', rent_alert_lang: 'en', rent_alert_send: 'false' };

async function setting(name) {
  const row = await db.prepare('SELECT value FROM wa_settings WHERE name = ?').get(name);
  return row ? row.value : RENT_DEFAULTS[name] ?? '';
}
async function saveSetting(name, value) {
  await db.prepare(
    `INSERT INTO wa_settings (name, value) VALUES (?, ?)
     ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = extract(epoch from now())`,
  ).run(name, String(value));
}
const steps = (text, fallback) => {
  const n = String(text).split(',').map((x) => Math.max(0, Math.round(Number(x.trim()) || 0)));
  return n.length === 2 ? n : fallback;
};

async function config() {
  return {
    on: (await setting('rent_on')) === 'true',
    assistant: (await setting('rent_assistant')).trim() || 'Ayla',
    extraPercent: Math.max(0, Number(await setting('rent_extra_percent')) || 0),
    monthSteps: steps(await setting('rent_month_steps'), [100, 50]),
    nightSteps: steps(await setting('rent_night_steps'), [50, 20]),
    receptionPhone: (await setting('rent_reception_phone')).trim(),
    alertPhone: (await setting('rent_alert_phone')).trim(),
    alertNear: Math.max(0, Number(await setting('rent_alert_near')) || 0),
    alertNearNight: Math.max(0, Number(await setting('rent_alert_near_night')) || 0),
    alertTemplate: (await setting('rent_alert_template')).trim(),
    alertLang: (await setting('rent_alert_lang')).trim() || 'en',
    alertSend: (await setting('rent_alert_send')) === 'true', // off: kept in Reem only
  };
}

async function scripts() {
  const mine = Object.fromEntries((await db.prepare('SELECT key, text FROM wa_scripts').all()).map((r) => [r.key, r.text]));
  return (key, vars) => fill(mine[key] ?? DEFAULT[key] ?? '', vars);
}

// ---- the questions ------------------------------------------------------------------------------------------------
// Asked one at a time after the name. The person adds, changes, removes and orders them on the Scripts screen.
// Until they save a list of their own it is the one question: the Emirates ID.
const QUESTION_TYPES = ['text', 'number', 'date', 'eid', 'choice'];
async function questions() {
  const saved = await setting('rent_questions');
  if (saved) {
    try { return JSON.parse(saved); } catch { /* fall back to the first list */ }
  }
  const mine = await db.prepare("SELECT text FROM wa_scripts WHERE key = 'ask_eid'").get();
  return [{ text: mine?.text ?? DEFAULT.ask_eid, type: 'eid', options: [] }];
}
/** A list from the screen, tidied, or what is wrong with it. */
function readQuestions(list) {
  if (!Array.isArray(list) || list.length > 10) return { error: 'Up to 10 questions.' };
  const out = [];
  for (const q of list) {
    const text = String(q?.text ?? '').trim();
    const type = QUESTION_TYPES.includes(q?.type) ? q.type : 'text';
    if (!text || text.length > 500) return { error: 'Every question needs its words, up to 500 characters.' };
    const options = type === 'choice' ? (Array.isArray(q.options) ? q.options : []).map((o) => String(o).trim()).filter(Boolean) : [];
    if (type === 'choice' && (options.length < 2 || options.length > 10 || options.some((o) => o.length > 20)
      || new Set(options.map((o) => o.toLowerCase())).size !== options.length)) {
      return { error: 'A question with choices needs 2 to 10 different choices, each up to 20 characters.' };
    }
    out.push({ text, type, options });
  }
  return { list: out };
}
/** The guest's answer as it is kept, or null when it does not fit the question. */
function readReply(q, value) {
  const t = String(value).replace(/\s+/g, ' ').trim();
  if (q.type === 'eid') {
    const d = t.replace(/\D/g, '');
    return d.length === 15 && d.startsWith('784') ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7, 14)}-${d.slice(14)}` : null;
  }
  if (q.type === 'number') return /^\d[\d,.]*$/.test(t) ? t : null;
  if (q.type === 'date') return readDate(t);
  if (q.type === 'choice') return q.options.find((o) => o.toLowerCase() === t.toLowerCase()) ?? null;
  return t && t.length <= 300 ? t : null;
}
const WRONG = { eid: 'bad_eid', number: 'bad_number', date: 'bad_date', choice: 'choose_option', text: 'bad_text' };

// ---- prices -------------------------------------------------------------------------------------------------------
const round50 = (n) => Math.round(n / 50) * 50;
/** The three prices: what it opens with, the first counter, and the final price. 12 months is the apartment's rent; fewer months cost the extra percent. */
export function monthPrices(monthlyRent, months, cfg) {
  const base = round50(monthlyRent * (months < 12 ? 1 + cfg.extraPercent / 100 : 1));
  return { asking: base, normal: base - cfg.monthSteps[0], floor: base - cfg.monthSteps[0] - cfg.monthSteps[1] };
}
export function nightPrices(nightly, cfg) {
  return { asking: nightly, normal: nightly - cfg.nightSteps[0], floor: nightly - cfg.nightSteps[0] - cfg.nightSteps[1] };
}
/** The guest offers a price. At or above the opening price they pay it; at or above the next quote they pay that; otherwise the assistant counters, and the second counter is final. */
export function answerOffer(prices, offer, round) {
  if (offer >= prices.asking) return { result: 'accepted', price: prices.asking };
  const next = round <= 0 ? prices.normal : prices.floor;
  if (offer >= next) return { result: 'accepted', price: next };
  return { result: 'counter', price: next, final: next <= prices.floor };
}

// ---- small readers ------------------------------------------------------------------------------------------------
const todayDubai = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ymd = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};
/** 25/12/2026, 25-12-2026, 25.12.2026, 2026-12-25 or "25 Dec 2026" as YYYY-MM-DD, or null. */
export function readDate(text) {
  const t = String(text).trim();
  let m;
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) return ymd(+m[3], +m[2], +m[1]);
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) return ymd(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/.exec(t))) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return mi >= 0 ? ymd(+m[3], mi + 1, +m[1]) : null;
  }
  return null;
}
const nightsBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const numberIn = (text) => {
  const raw = String(text).replace(/,/g, '').replace(/[^\d.]/g, '');
  return raw && !Number.isNaN(Number(raw)) ? Number(raw) : 0;
};

// ---- the conversation ---------------------------------------------------------------------------------------------
const NOT_HANDLED = { handled: false, out: [] };
const newState = () => ({ input: null, choices: [], apt: null, mode: null, months: null, round: 0, quote: null, agreed: null, nights: null, name: null });

async function loadSession(phone) {
  const row = await db.prepare('SELECT state, updated_at FROM wa_rent_sessions WHERE phone = ?').get(phone);
  if (!row || Math.floor(Date.now() / 1000) - Number(row.updated_at) > SESSION_SECONDS) return null;
  try { return JSON.parse(row.state); } catch { return null; }
}
const saveSession = (phone, st) => db.prepare(
  `INSERT INTO wa_rent_sessions (phone, state, updated_at) VALUES (?, ?, ?)
   ON CONFLICT (phone) DO UPDATE SET state = EXCLUDED.state, updated_at = EXCLUDED.updated_at`,
).run(phone, JSON.stringify(st), Math.floor(Date.now() / 1000));
const endSession = (phone) => db.prepare('DELETE FROM wa_rent_sessions WHERE phone = ?').run(phone);

/** What goes to WhatsApp: up to three choices become buttons, more become a numbered list. */
function render(text, choices, input) {
  const hint = input === 'offer' ? 'You can also type the monthly rent you have in mind, in AED.'
    : input === 'night_offer' ? 'You can also type the price per night you have in mind, in AED.' : '';
  if (!choices.length) return [{ text }];
  if (choices.length <= 3) {
    return [{ body: hint ? `${text}\n\n${hint}` : text, buttons: choices.map((c, i) => ({ id: `c${i}`, title: String(c.short || c.label).slice(0, 20) })) }];
  }
  const list = choices.map((c, i) => `${i + 1}. ${c.label}`).join('\n');
  return [{ text: `${text}\n${list}\nReply with the number.${hint ? `\n\n${hint}` : ''}` }];
}

const restartChoice = [{ label: 'Start', short: 'Start', action: 'restart' }];

/**
 * One message in. phone: digits of the sender. text: what they typed, or the title of the button they pressed.
 * replyId: the id of the button pressed ('c0'...), or ''.
 */
export async function rentHandle(phone, text, replyId = '') {
  const cfg = await config();
  if (!cfg.on) return NOT_HANDLED;
  text = String(text || '').trim();
  const say = await scripts();
  const phoneNote = cfg.receptionPhone ? ` on ${cfg.receptionPhone}` : '';
  const receptionLine = say('reception', { phone: phoneNote });
  let st = await loadSession(phone);
  const lower = text.toLowerCase();

  if (st && ['stop', 'cancel', 'end', 'quit'].includes(lower)) {
    await endSession(phone);
    await saidNo(phone);
    return { handled: true, out: [{ text: say('ended') }] };
  }
  if (!st && !TRIGGER.test(text)) return NOT_HANDLED;
  if (st && st.input !== 'q' && WANTS_A_PERSON.test(text)) return { handled: true, out: [{ text: receptionLine }] };

  // a chat that was asked for the Emirates ID before the questions could be edited carries on as that one question
  if (st?.input === 'lead_eid') Object.assign(st, { input: 'q', questions: [{ text: say('ask_eid'), type: 'eid', options: [] }], qi: 0, answers: [] });

  // the person's own rules come before the script; the chat stays where it was. Not when the message answers
  // a question: a name, or words that fit ("I need parking"), would be lost to the rule.
  const question = st?.input === 'q' ? st.questions?.[st.qi] : null;
  const answering = st?.input === 'lead_name' || (!!question && readReply(question, text) !== null);
  const own = answering ? null : await ruleReply('booking_rules', text);
  if (own) return { handled: true, out: [{ text: own }] };

  let body;
  if (!st) {
    st = newState();
    body = { action: 'start' };
  } else {
    body = readAnswer(st, text, lower, replyId);
    if (!body) {
      const r = render(say('choose_option'), st.choices, st.input);
      return { handled: true, out: r };
    }
  }

  const reply = await step(st, body, { cfg, say, receptionLine, phone });
  if (body.action === 'decline') await saidNo(phone);
  else if (reply.done && reply.alert) await db.prepare('DELETE FROM wa_rent_talks WHERE phone = ?').run(phone); // now a booking request
  else await noteTalk(phone, st, reply.input);
  if (reply.done) await endSession(phone);
  else {
    st.choices = reply.choices;
    st.input = reply.input;
    await saveSession(phone, st);
  }
  // news for the person's own number (waInbox.js sends it): a client who gave their details, or one stuck near the lowest price
  const alert = reply.alert && cfg.alertPhone
    ? { phone: cfg.alertPhone, text: reply.alert, template: cfg.alertTemplate, lang: cfg.alertLang, send: cfg.alertSend } : undefined;
  return { handled: true, out: render(reply.text, reply.choices, reply.input), alert };
}

/** Turn what the guest typed or pressed into an action for the current step. null = not understood. */
function readAnswer(st, text, lower, replyId) {
  let pick = null;
  let m;
  if (replyId && (m = /^c(\d+)$/.exec(replyId)) && st.choices[+m[1]]) pick = +m[1];
  else if (st.choices.length && !['offer', 'night_offer'].includes(st.input) && /^\d{1,2}$/.test(lower) && st.choices[+lower - 1]) pick = +lower - 1;
  else {
    const i = st.choices.findIndex((c) => lower !== '' && (lower === String(c.label).toLowerCase() || lower === String(c.short || '').toLowerCase()));
    if (i >= 0) pick = i;
  }
  if (pick !== null) return { action: st.choices[pick].action, value: st.choices[pick].value };
  if (st.input) return { action: st.input, value: text };
  return null;
}

async function apartments() {
  return db.prepare('SELECT id, label, building, size_sqft, monthly_rent, nightly_rate FROM wa_apartments WHERE active = TRUE ORDER BY sort, id').all();
}
const reply = (text, choices = [], input = null) => ({ text, choices, input });
const firstName = (name) => String(name || '').split(' ')[0];

/** Ask the question the guest is on; wrong = the script to say first when their answer did not fit. */
function ask(st, say, wrong = '') {
  const q = st.questions[st.qi];
  const words = fill(q.text, { first: firstName(st.name) });
  return reply(wrong ? say(wrong) : words, q.options.map((o) => ({ label: o, short: o, action: 'q', value: o })), 'q');
}
/** Every question answered: keep the lead. */
async function keepLead(st, apt, { cfg, say, phone }) {
  const nt = st.nights;
  const night = st.mode === 'night' && nt;
  const eid = st.questions.findIndex((q) => q.type === 'eid');
  await db.prepare(
    `INSERT INTO wa_rent_leads (phone, name, emirates_id, apartment, mode, months, nights, move_in, asking, agreed, answers)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(phone, st.name, eid >= 0 ? st.answers[eid].answer : '', apt.label,
    night ? 'night' : 'month', night ? 0 : st.months || 0, night ? nt.count : 0, night ? nt.ci : '',
    night ? nt.rate || 0 : monthPrices(apt.monthly_rent, st.months || 12, cfg).asking, night ? nt.agreed || 0 : st.agreed || 0,
    JSON.stringify(st.answers.filter((a, i) => i !== eid)));
  const term = night ? `${nt.count} night(s) from ${nt.ci}, ${nt.agreed ? `${aed(nt.agreed)} per night` : 'price to be confirmed'}` : `${st.months} months at ${aed(st.agreed)} per month`;
  const more = st.answers.filter((a, i) => i !== eid).map((a) => `${a.question} ${a.answer}`);
  const alert = [`New booking request: ${st.name}, +${phone}`, `${apt.label}: ${term}`, ...more, 'Full details are on the Booking agent in the WhatsApp inbox.'].join('\n');
  return { ...reply(say('thanks', { first: firstName(st.name) })), done: true, alert };
}
/** Told once a chat: after the final price, an offer this close below it. */
function stuck(st, { offer, floor, near, phone, what }) {
  if (st.alerted || offer >= floor || floor - offer > near) return undefined;
  st.alerted = true;
  return `Client stuck near the price: +${phone}\n${what}\nThey offer ${aed(offer)}, the final price is ${aed(floor)}. Reply to them from the WhatsApp inbox.`;
}

async function step(st, body, { cfg, say, receptionLine, phone }) {
  const withAlert = (r, alert) => ({ ...r, alert });
  const apt = st.apt ? await db.prepare('SELECT id, label, monthly_rent, nightly_rate FROM wa_apartments WHERE id = ? AND active = TRUE').get(st.apt) : null;
  const restart = () => { Object.assign(st, newState()); return reply(say('lost'), restartChoice); };

  switch (body.action) {
    case 'start':
    case 'restart': {
      Object.assign(st, newState());
      const list = await apartments();
      if (!list.length) return { ...reply(say('hello_none', { assistant: cfg.assistant, reception: receptionLine })), done: true };
      const lines = list.map((a) => `- ${a.label}${a.building ? `, ${a.building}` : ''}${a.size_sqft > 0 ? `, ${a.size_sqft} sq ft` : ''}: ${aed(monthPrices(a.monthly_rent, 12, cfg).asking)} per month (12 months)`);
      return reply(`${say('hello', { assistant: cfg.assistant })}\n\n${lines.join('\n')}`,
        list.map((a) => ({ label: `Choose: ${a.label}`, short: a.label.slice(0, 20), action: 'pick', value: a.id })));
    }
    case 'pick': {
      const a = await db.prepare('SELECT id, label FROM wa_apartments WHERE id = ? AND active = TRUE').get(Number(body.value));
      if (!a) return reply(say('choose_option'), st.choices, st.input);
      Object.assign(st, newState(), { apt: a.id });
      return reply(say('picked', { label: a.label }), [
        { label: 'By the night', short: 'By the night', action: 'mode', value: 'night' },
        { label: 'By the month', short: 'By the month', action: 'mode', value: 'month' },
        { label: 'See the other apartments', short: 'Other apartments', action: 'restart' },
      ]);
    }
    case 'mode': {
      if (!apt) return restart();
      Object.assign(st, { months: null, round: 0, quote: null, agreed: null, nights: null, offer: null });
      if (body.value === 'night') { st.mode = 'night'; return reply(say('ask_checkin'), [], 'night_ci'); }
      st.mode = 'month';
      return reply(say('ask_months'), Array.from({ length: 12 }, (_, i) => ({ label: `${i + 1} ${i ? 'months' : 'month'}`, action: 'term', value: i + 1 })));
    }
    case 'term': {
      if (!apt) return restart();
      const months = Math.max(1, Math.min(12, Number(body.value) || 12));
      const p = monthPrices(apt.monthly_rent, months, cfg);
      Object.assign(st, { months, round: 0, quote: p.asking, agreed: null, offer: null });
      return reply(say('quote_month', { months, label: apt.label, price: aed(p.asking), best: months === 12 ? say('best_12') : '' }),
        [{ label: `Accept ${aed(p.asking)}`, short: 'Accept', action: 'accept' }, { label: 'Change the length', short: 'Change length', action: 'mode', value: 'month' }], 'offer');
    }
    case 'offer': {
      if (!apt || !st.months) return restart();
      const offer = numberIn(body.value);
      if (offer < 1000 || offer > 100000) return reply(say('bad_offer'), [], 'offer');
      st.offer = offer;
      const p = monthPrices(apt.monthly_rent, st.months, cfg);
      const r = answerOffer(p, offer, st.round);
      if (r.result === 'accepted') {
        Object.assign(st, { agreed: r.price, quote: r.price });
        return reply(say('deal_month', { price: aed(r.price), months: st.months }), [{ label: 'Yes, reserve it', short: 'Yes, reserve it', action: 'accept' }]);
      }
      st.round += 1;
      st.quote = r.price;
      if (r.final) {
        return withAlert(reply(say('final_month', { price: aed(r.price), months: st.months }),
          [{ label: `Accept ${aed(r.price)}`, short: 'Accept', action: 'accept' }, { label: 'No, thank you', short: 'No, thank you', action: 'decline' }], 'offer'),
        stuck(st, { offer, floor: r.price, near: cfg.alertNear, phone, what: `${apt.label}, ${st.months} months, per month` }));
      }
      return reply(say('counter_month', { price: aed(r.price), months: st.months }), [{ label: `Accept ${aed(r.price)}`, short: 'Accept', action: 'accept' }], 'offer');
    }
    case 'accept': {
      if (!apt || !st.months || !st.quote) return restart();
      st.agreed = Number(st.quote);
      return reply(say('accepted_month', { label: apt.label, price: aed(st.agreed), months: st.months }), [], 'lead_name');
    }
    case 'decline':
      Object.assign(st, newState());
      return reply(say('decline'), [{ label: 'Start again', short: 'Start again', action: 'restart' }]);

    // by the night
    case 'night_ci': {
      const d = readDate(body.value);
      if (!d || d < todayDubai()) return reply(say('bad_checkin'), [], 'night_ci');
      st.nights = { ci: d };
      return reply(say('ask_checkout', { checkin: d }), [], 'night_co');
    }
    case 'night_co': {
      const co = readDate(body.value);
      const n = co && st.nights ? nightsBetween(st.nights.ci, co) : 0;
      if (!co || n < 1 || n > 90) return reply(say('bad_checkout'), [], 'night_co');
      st.nights.co = co;
      st.nights.count = n;
      return reply(say('ask_guests', { checkout: co }), [], 'night_guests');
    }
    case 'night_guests': {
      const g = /^\d{1,2}$/.test(String(body.value).trim()) ? Number(body.value) : 0;
      if (g < 1 || g > 20) return reply(say('bad_guests'), [], 'night_guests');
      if (!apt) return restart();
      const rate = Number(apt.nightly_rate) || 0;
      Object.assign(st.nights, { guests: g, rate, round: 0, quote: rate, agreed: 0 });
      if (rate <= 0) return reply(say('night_tbc'), [], 'lead_name');
      return reply(say('quote_night', { nights: st.nights.count, label: apt.label, price: aed(rate), total: aed(rate * st.nights.count) }),
        [{ label: `Accept ${aed(rate)}`, short: 'Accept', action: 'night_accept' }, { label: 'Change the dates', short: 'Change dates', action: 'mode', value: 'night' }], 'night_offer');
    }
    case 'night_offer': {
      const nt = st.nights;
      if (!apt || !nt || !nt.rate) return restart();
      const offer = numberIn(body.value);
      if (offer < 20 || offer > 20000) return reply(say('bad_night_offer'), [], 'night_offer');
      nt.offer = offer;
      const r = answerOffer(nightPrices(nt.rate, cfg), offer, nt.round);
      const total = (p) => aed(p * nt.count);
      if (r.result === 'accepted') {
        nt.agreed = r.price; nt.quote = r.price;
        return reply(say('deal_night', { price: aed(r.price), total: total(r.price), nights: nt.count }), [{ label: 'Yes, reserve it', short: 'Yes, reserve it', action: 'night_accept' }]);
      }
      nt.round += 1;
      nt.quote = r.price;
      if (r.final) {
        return withAlert(reply(say('final_night', { price: aed(r.price), total: total(r.price) }),
          [{ label: `Accept ${aed(r.price)}`, short: 'Accept', action: 'night_accept' }, { label: 'No, thank you', short: 'No, thank you', action: 'decline' }], 'night_offer'),
        stuck(st, { offer, floor: r.price, near: cfg.alertNearNight, phone, what: `${apt.label}, ${nt.count} night(s) from ${nt.ci}, per night` }));
      }
      return reply(say('counter_night', { price: aed(r.price), total: total(r.price) }), [{ label: `Accept ${aed(r.price)}`, short: 'Accept', action: 'night_accept' }], 'night_offer');
    }
    case 'night_accept': {
      const nt = st.nights;
      if (!apt || !nt || !nt.rate || !nt.quote) return restart();
      nt.agreed = Number(nt.quote);
      return reply(say('accepted_night', { label: apt.label, price: aed(nt.agreed), total: aed(nt.agreed * nt.count), nights: nt.count }), [], 'lead_name');
    }

    // the guest's details
    case 'lead_name': {
      const name = String(body.value).replace(/\s+/g, ' ').trim();
      if (name.length < 2 || name.length > 100) return reply(say('bad_name'), [], 'lead_name');
      if (!apt) return restart();
      // the list as it is now stays with this chat, so an edit does not shift it half way
      Object.assign(st, { name, questions: await questions(), qi: 0, answers: [] });
      return st.questions.length ? ask(st, say) : keepLead(st, apt, { cfg, say, phone });
    }
    case 'q': {
      const q = st.questions?.[st.qi];
      if (!apt || !q) return restart();
      const answer = readReply(q, body.value);
      if (answer === null) return ask(st, say, WRONG[q.type]);
      st.answers.push({ question: fill(q.text, { first: firstName(st.name) }), answer });
      st.qi += 1;
      return st.qi < st.questions.length ? ask(st, say) : keepLead(st, apt, { cfg, say, phone });
    }
    default:
      return reply(say('choose_option'), st.choices, st.input);
  }
}

// ---- the manager's summary -----------------------------------------------------------------------------------------
const nowSeconds = () => Math.floor(Date.now() / 1000);
const saidNo = (phone) => db.prepare("UPDATE wa_rent_talks SET status = 'no', updated_at = ? WHERE phone = ?").run(nowSeconds(), phone);
/** Keep where a chat with a price stands, so the summary has it even if the client goes quiet. */
async function noteTalk(phone, st, input) {
  const nt = st.nights;
  const night = st.mode === 'night';
  const price = night ? nt?.quote && (nt.agreed || nt.quote) : st.months && (st.agreed || st.quote);
  if (!st.apt || !price) return;
  const apt = await db.prepare('SELECT label FROM wa_apartments WHERE id = ?').get(st.apt);
  const what = `${apt?.label || 'Apartment'}, ${night ? `${nt.count} night(s) from ${nt.ci}, per night` : `${st.months} months, per month`}`;
  await db.prepare(
    `INSERT INTO wa_rent_talks (phone, what, offer, price, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (phone) DO UPDATE SET what = EXCLUDED.what, offer = EXCLUDED.offer, price = EXCLUDED.price, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at`,
  ).run(phone, what, Math.round((night ? nt.offer : st.offer) || 0), Math.round(price), ['lead_name', 'q'].includes(input) ? 'accepted' : 'talking', nowSeconds());
}

/** The last 24 hours of the Booking agent, in words. */
export async function rentSummary() {
  const since = nowSeconds() - 24 * 60 * 60;
  const leads = await db.prepare('SELECT phone, name, apartment, mode, months, nights, move_in, agreed FROM wa_rent_leads WHERE created_at > ? ORDER BY id').all(since);
  const talks = await db.prepare('SELECT phone, what, offer, price, status FROM wa_rent_talks WHERE updated_at > ? ORDER BY updated_at').all(since);
  const booked = leads.map((l) => `+${l.phone} ${l.name}, ${l.apartment}: ${l.mode === 'night'
    ? `${l.nights} night(s) from ${l.move_in}, ${l.agreed ? `${aed(l.agreed)} per night` : 'price to be confirmed'}`
    : `${l.months} months at ${aed(l.agreed)} per month`}`);
  const of = (status) => talks.filter((t) => t.status === status).map((t) => `+${t.phone}, ${t.what}: ${t.offer ? `offered ${aed(t.offer)}, ` : ''}our price ${aed(t.price)}`);
  const parts = [['New booking requests', booked], ['Accepted a price, no details yet', of('accepted')], ['Still talking', of('talking')], ['Said no', of('no')]]
    .filter(([, lines]) => lines.length)
    .map(([title, lines]) => [`${title} (${lines.length}):`, ...lines.slice(0, 15).map((l) => `- ${l}`), ...(lines.length > 15 ? [`- and ${lines.length - 15} more`] : [])].join('\n'));
  return ['Booking summary, last 24 hours', ...(parts.length ? parts : ['Nothing new.'])].join('\n');
}
/** The summary addressed to the manager, or null when no number is set. */
export async function summaryAlert() {
  const cfg = await config();
  return cfg.alertPhone ? { phone: cfg.alertPhone, text: await rentSummary(), template: cfg.alertTemplate, lang: cfg.alertLang, send: cfg.alertSend } : null;
}
const SUMMARY_HOUR = 17; // 5 pm in Dubai
/** The day's summary, once: the first time it is asked after 5 pm while the assistant is on. Else null. */
export async function dailySummary(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(now);
  if (hour < SUMMARY_HOUR || (await setting('rent_summary_day')) === day || !(await config()).on) return null;
  const alert = await summaryAlert();
  if (alert) await saveSetting('rent_summary_day', day);
  return alert;
}

// ---- the screens' routes: /api/wa-inbox/rent/... -------------------------------------------------------------------
export const waRentRoutes = Router();

waRentRoutes.get('/settings', async (req, res) => {
  const cfg = await config();
  res.json({ on: cfg.on, assistant: cfg.assistant, extraPercent: cfg.extraPercent, monthSteps: cfg.monthSteps.join(','), nightSteps: cfg.nightSteps.join(','), receptionPhone: cfg.receptionPhone,
    alertPhone: cfg.alertPhone, alertNear: cfg.alertNear, alertNearNight: cfg.alertNearNight, alertTemplate: cfg.alertTemplate, alertLang: cfg.alertLang, alertSend: cfg.alertSend });
});
waRentRoutes.put('/settings', async (req, res) => {
  const b = req.body || {};
  const bad = (m) => res.status(400).json({ error: m });
  if (typeof b.assistant === 'string') {
    if (!b.assistant.trim() || b.assistant.length > 40) return bad('Give the assistant a name of up to 40 characters.');
    await saveSetting('rent_assistant', b.assistant.trim());
  }
  if (b.extraPercent !== undefined) {
    const n = Number(b.extraPercent);
    if (!(n >= 0 && n <= 50)) return bad('The extra for a short contract must be between 0 and 50 percent.');
    await saveSetting('rent_extra_percent', n);
  }
  for (const [field, name] of [['monthSteps', 'rent_month_steps'], ['nightSteps', 'rent_night_steps']]) {
    if (b[field] === undefined) continue;
    const parts = String(b[field]).split(',').map((x) => Number(x.trim()));
    if (parts.length !== 2 || parts.some((n) => !(n >= 0 && n <= 5000))) return bad('Type the two steps as numbers, like 100,50.');
    await saveSetting(name, parts.join(','));
  }
  if (typeof b.alertPhone === 'string') {
    const n = b.alertPhone.replace(/[\s+()-]/g, '');
    if (n && !/^[1-9]\d{7,14}$/.test(n)) return bad('Type the alert number with its country code, like 971501234567.');
    await saveSetting('rent_alert_phone', n);
  }
  for (const [field, name] of [['alertNear', 'rent_alert_near'], ['alertNearNight', 'rent_alert_near_night']]) {
    if (b[field] === undefined) continue;
    const n = Number(b[field]);
    if (!(n >= 0 && n <= 5000)) return bad('How near the price is a number of AED, from 0 to 5,000.');
    await saveSetting(name, n);
  }
  if (typeof b.alertTemplate === 'string') await saveSetting('rent_alert_template', b.alertTemplate.trim().slice(0, 100));
  if (typeof b.alertLang === 'string') await saveSetting('rent_alert_lang', b.alertLang.trim().slice(0, 10));
  if (typeof b.alertSend === 'boolean') await saveSetting('rent_alert_send', b.alertSend ? 'true' : 'false');
  if (typeof b.receptionPhone === 'string') await saveSetting('rent_reception_phone', b.receptionPhone.trim().slice(0, 40));
  if (typeof b.on === 'boolean') await saveSetting('rent_on', b.on ? 'true' : 'false');
  res.json({ ok: true });
});

waRentRoutes.get('/scripts', async (req, res) => {
  const mine = Object.fromEntries((await db.prepare('SELECT key, text FROM wa_scripts').all()).map((r) => [r.key, r.text]));
  // the Emirates ID question is one of the questions now, edited there
  res.json({ scripts: SCRIPT.filter((s) => s.key !== 'ask_eid').map((s) => ({ key: s.key, label: s.label, vars: s.vars, text: mine[s.key] ?? s.text, changed: s.key in mine })) });
});
waRentRoutes.put('/scripts', async (req, res) => {
  const texts = req.body?.texts;
  if (!texts || typeof texts !== 'object') return res.status(400).json({ error: 'Nothing to save.' });
  for (const [key, value] of Object.entries(texts)) {
    if (!(key in DEFAULT) || typeof value !== 'string') continue;
    const t = value.trim().slice(0, 1000);
    if (!t || t === DEFAULT[key]) await db.prepare('DELETE FROM wa_scripts WHERE key = ?').run(key); // empty or unchanged = back to the original
    else {
      await db.prepare(
        `INSERT INTO wa_scripts (key, text) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET text = EXCLUDED.text, updated_at = extract(epoch from now())`,
      ).run(key, t);
    }
  }
  res.json({ ok: true });
});

waRentRoutes.get('/rules', async (req, res) => {
  res.json({ rules: await loadRules('booking_rules') });
});
waRentRoutes.put('/rules', async (req, res) => {
  const error = await saveRules('booking_rules', req.body?.rules);
  if (error) return res.status(400).json({ error });
  res.json({ ok: true });
});

waRentRoutes.get('/questions', async (req, res) => {
  res.json({ questions: await questions() });
});
waRentRoutes.put('/questions', async (req, res) => {
  const { list, error } = readQuestions(req.body?.questions);
  if (error) return res.status(400).json({ error });
  await saveSetting('rent_questions', JSON.stringify(list));
  res.json({ ok: true });
});

const aptFields = (b) => {
  const label = String(b?.label ?? '').trim();
  const out = {
    label, building: String(b?.building ?? '').trim().slice(0, 100), size_sqft: Math.max(0, Math.round(Number(b?.size_sqft) || 0)),
    monthly_rent: Math.round(Number(b?.monthly_rent) || 0), nightly_rate: Math.round(Number(b?.nightly_rate) || 0), active: b?.active !== false,
  };
  if (!label || label.length > 100) return { error: 'Give the apartment a name, like "1 bedroom with balcony".' };
  if (out.monthly_rent < 1000 || out.monthly_rent > 100000) return { error: 'Type the opening monthly rent (for 12 months), in AED, between 1,000 and 100,000.' };
  if (out.nightly_rate !== 0 && (out.nightly_rate < 20 || out.nightly_rate > 20000)) return { error: 'The nightly rate is 0 (reception confirms it) or between 20 and 20,000.' };
  return { fields: out };
};
waRentRoutes.get('/apartments', async (req, res) => {
  res.json({ apartments: await db.prepare('SELECT id, label, building, size_sqft, monthly_rent, nightly_rate, active, sort FROM wa_apartments ORDER BY sort, id').all() });
});
waRentRoutes.post('/apartments', async (req, res) => {
  const { fields, error } = aptFields(req.body);
  if (error) return res.status(400).json({ error });
  const r = await db.prepare(
    `INSERT INTO wa_apartments (label, building, size_sqft, monthly_rent, nightly_rate, active, sort)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM wa_apartments)) RETURNING id`,
  ).run(fields.label, fields.building, fields.size_sqft, fields.monthly_rent, fields.nightly_rate, fields.active);
  res.json({ id: r.id });
});
waRentRoutes.put('/apartments/:id', async (req, res) => {
  const { fields, error } = aptFields(req.body);
  if (error) return res.status(400).json({ error });
  const r = await db.prepare('UPDATE wa_apartments SET label = ?, building = ?, size_sqft = ?, monthly_rent = ?, nightly_rate = ?, active = ? WHERE id = ?')
    .run(fields.label, fields.building, fields.size_sqft, fields.monthly_rent, fields.nightly_rate, fields.active, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'No such apartment.' });
  res.json({ ok: true });
});
waRentRoutes.delete('/apartments/:id', async (req, res) => {
  await db.prepare('DELETE FROM wa_apartments WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

waRentRoutes.get('/leads', async (req, res) => {
  const rows = await db.prepare('SELECT id, phone, name, emirates_id, apartment, mode, months, nights, move_in, asking, agreed, answers, created_at FROM wa_rent_leads ORDER BY id DESC LIMIT 300').all();
  res.json({ leads: rows.map((l) => ({ ...l, answers: JSON.parse(l.answers || '[]') })) });
});
