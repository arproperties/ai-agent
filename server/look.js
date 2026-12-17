// The colours a person picked for the app (client/src/lib/theme.js), kept with their account, the
// office's users and the tenants alike: { theme } for one of the app's own, or { ground, main, second }.

const THEMES = ['aurora', 'light'];
const COLOR = /^#[0-9a-f]{6}$/i;

/** What to keep of what was sent, as text for the column; null for none. */
export function lookFor(look) {
  if (look == null) return null;
  if (THEMES.includes(look.theme)) return JSON.stringify({ theme: look.theme });
  const colors = ['ground', 'main', 'second'].map((k) => [k, String(look[k] ?? '').toLowerCase()]);
  if (!colors.every(([, c]) => COLOR.test(c))) throw Object.assign(new Error('Pick a color.'), { status: 400 });
  return JSON.stringify(Object.fromEntries(colors));
}
/** What was kept, as the app reads it. */
export const lookOf = (kept) => { try { return kept ? JSON.parse(kept) : null; } catch { return null; } };
