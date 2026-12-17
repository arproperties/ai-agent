import { db } from './db.js';
import { agreedNumbers, NOT_AGREED } from './textConsent.js';
import { queueSms, e164, getSmsSettings } from './sms.js';
import { ownPlace, textLines } from './placeTexts.js';

// Telling prospects something when a person presses Send: a text to whoever agreed to texts, an
// email to whoever gave one. The waitlist (server/waitlist.js) and the texts to prospects
// (server/prospectTexts.js) both send through here, so the same people are left out of both.

let sendMail = null;
/** For the tests: email through something else. */
export const useMailer = (fn) => { sendMail = fn; };
export async function mailer() {
  if (sendMail) return sendMail;
  const m = await import('./mailer.js');
  return (await m.mailReady()) ? m.sendPlain : null;
}

/** What a screen needs to know before anybody presses Send. */
export async function ways(settings) {
  const mail = await mailer();
  const own = await ownPlace();
  const lines = await textLines(settings);
  return { texts_live: own ? lines.ofPlace(own).live : lines.any, email_ready: !!mail, email_from: mail ? await (await import('./mailer.js')).mailFrom(own ? (await db.prepare('SELECT id FROM prop_buildings WHERE place_id = ? ORDER BY id LIMIT 1').get(own))?.id : null) : null };
}

/** When offers may go: Texas keeps advertising texts to these hours, and the quiet hours in Text messages come on top. */
export const OFFER_HOURS = 'Texts about apartments go out from 9 AM to 9 PM, on Sundays from noon.';

/** Each person (with their building_id) with why they cannot be texted or emailed (null: they can). needs: the yes such a text takes (server/textConsent.js). */
export async function reachable(people, needs = 'offers') {
  const agreed = await agreedNumbers(needs);
  const stopped = new Set((await db.prepare('SELECT phone FROM sms_optouts').all()).map((o) => o.phone));
  const lines = await textLines(await getSmsSettings());
  const own = await ownPlace();
  return people.map((p) => {
    const phone = e164(p.phone);
    const line = p.building_id ? lines.ofBuilding(p.building_id) : lines.ofPlace(own);
    return { ...p, no_text: !phone ? 'No phone number' : stopped.has(phone) ? 'Stopped texts' : agreed.has(phone, line.place_id) ? line.why : NOT_AGREED[needs], no_email: p.email ? null : 'No email' };
  });
}

/** Who was picked, and how each is told: [{ id, text, email, self, call }], checked. self: an email staff sent from their own mail; call: a phone call they made. */
export function picked(to, bad) {
  const out = new Map((Array.isArray(to) ? to : []).filter((t) => t && (t.text || t.email || t.self || t.call)).map((t) => [Number(t.id), t]));
  if (!out.size) throw bad('Choose who to tell.');
  if (out.size > 200) throw bad('Tell at most 200 people at a time.');
  return out;
}

/** Tell one person (from reachable()). Says the ways it really went, and what stopped the others. */
export async function tellOne(p, how, { msg, subject, foot = '', settings, by, needs = 'offers', event = null }) {
  const went = [];
  const problems = [];
  if (how.text) {
    if (p.no_text) problems.push(p.no_text);
    else if (!(await textLines(settings)).any) problems.push('Texts are not switched on yet'); // another property's: queueSms says why
    else await queueSms({ phone: p.phone, name: p.full_name, prospect_id: p.id }, msg, { kind: 'bulk', needs, event, by }).then(() => went.push('text'), (e) => problems.push(e.message));
  }
  if (how.email) {
    const mail = await mailer();
    if (p.no_email) problems.push(p.no_email);
    else if (!mail) problems.push('Email is not set up on the server');
    else {
      try { await mail(p.email, subject, `${msg}${foot}`, p.building_id); went.push('email'); } catch (e) {
        console.error('[tell] email:', e.message);
        problems.push('The email did not go');
      }
    }
  }
  if (how.self && !how.email && !p.no_email) went.push('email');
  if (how.call) { if (p.phone) went.push('phone'); else problems.push('No phone number'); }
  return { id: p.id, name: p.full_name, told: went.length > 0, how: went, problems };
}
