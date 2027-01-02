// The readable text of a parsed email (mailparser result).
// Many phones and webmail apps send HTML only, with no plain-text part. mailparser then
// leaves `text` empty, and the agent saw those mails as blank - Francisca's daily progress
// reports looked like "no body". So when there is no text part, the HTML is turned into text.

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (all, e) => {
      if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16));
      if (/^#\d/.test(e) && e !== '#39') return String.fromCodePoint(Number(e.slice(1)));
      return ENTITIES[e.toLowerCase()] ?? all;
    })
    .replace(/[ \t]*\|[ \t]*\n/g, '\n') // a row's last cell leaves a trailing " | "
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Plain text if the mail has it, otherwise its HTML as text. */
export const mailText = (p) => String(p?.text || '').trim() ? String(p.text) : htmlToText(p?.html);

// When an email was sent, in Dubai time, with the weekday, and what "today" and "tomorrow"
// meant to its sender. Amran's lawyer wrote on 29 Dec "a meeting tomorrow at 4 pm"; Reem read
// it on the 30th, counted "tomorrow" from her own day and told him 31 Dec, and the meeting
// was missed (2026-12-30). The dates are worked out here so the model never has to.
const DAY = 86400e3;
const dubaiDay = (ms) => new Date(ms + 4 * 3600e3);
const dayName = (d) => d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });

export const sentStamp = (when) => {
  if (!when) return 'unknown date';
  const d = dubaiDay(new Date(when).getTime());
  return `${d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toISOString().slice(11, 16)} Dubai time`;
};

export const sentDayNote = (when) => {
  if (!when) return '';
  const ms = new Date(when).getTime();
  if (!Number.isFinite(ms)) return '';
  return `Written on ${dayName(dubaiDay(ms))}: in this email "today" means ${dayName(dubaiDay(ms))}, ` +
    `"tomorrow" means ${dayName(dubaiDay(ms + DAY))}, "yesterday" means ${dayName(dubaiDay(ms - DAY))}.`;
};
