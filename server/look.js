// The colours a person picked for the app (client/src/lib/theme.js), kept with their account, the
// office's users and the tenants alike: { theme } for one of the app's own, or { ground, main, second }.

const THEMES = ['office', 'aurora', 'light'];
const COLOR = /^#[0-9a-f]{6}$/i;

/** What to keep of what was sent, as text for the column; null for none. */
export function lookFor(look) {
  if (look == null) return null;
  if (THEMES.includes(look.theme)) return JSON.stringify({ theme: look.theme });
  const colors = ['ground', 'main', 'second'].map((k) => [k, String(look[k] ?? '').toLowerCase()]);
  if (!colors.every(([, c]) => COLOR.test(c))) throw Object.assign(new Error('Pick a color.'), { status: 400 });
  return JSON.stringify(Object.fromEntries(colors));
}
// The calendar: a colour for each kind of thing on it, and how they are drawn. A kind nobody recoloured keeps its usual one.
const KINDS = ['tour', 'asked', 'Airbnb', 'Vrbo', 'Booking.com', 'Other', 'closed', 'note', 'pest', 'hud', 'court', 'writ', 'inspect', 'movein', 'moveout', 'repair'];
export function calendarLookFor(look) {
  if (look == null) return null;
  const colors = {};
  for (const [kind, c] of Object.entries(look.colors || {})) {
    if (!KINDS.includes(kind)) continue;
    if (!COLOR.test(String(c))) throw Object.assign(new Error('Pick a color.'), { status: 400 });
    colors[kind] = c.toLowerCase();
  }
  return JSON.stringify({ colors, bars: ['full', 'soft', 'blocks'].includes(look.bars) ? look.bars : 'full' });
}
/** The language somebody reads the app in (client/src/lib/say.js). */
export function langFor(lang) {
  if (!['en', 'es', 'ur', 'fa'].includes(lang)) throw Object.assign(new Error('Choose a language.'), { status: 400 });
  return lang;
}
/** What was kept, as the app reads it. */
export const lookOf = (kept) => { try { return kept ? JSON.parse(kept) : null; } catch { return null; } };
