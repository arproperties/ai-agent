// The colours the app wears: one of its own themes, or colours the person picked (lib/colors.js).
//
// The themes themselves are in index.css, one block per theme keyed on <html data-theme>. Business
// ("office") is what somebody gets who never chose. Aurora has no block of its own: it is what the
// stylesheet says with no attribute at all. Picked colours are worn as
// data-theme="own", with the tokens written on <html> itself.
//
// The choice is kept with the account, so it follows the person to their other devices, and on the
// device too: index.html applies that one before the first paint, long before anyone is signed in, so
// the page never flashes the wrong colours. The tenant portal keeps its own, apart from the office's
// (two people may share a browser), and starts in Light.
import { api } from './api';
import { isColors, tokensOf } from './colors';
import { phoneStrips } from './phoneApp';

const portal = /^\/portal(\/|$)/.test(window.location.pathname);
const open = /^\/(apply|interest|tour|sign)(\/|$)/i.test(window.location.pathname); // pages for people with no account: always Light
const KEY = portal ? 'portal:theme' : 'jarvis:theme'; // index.html reads the same keys
const OWN = portal ? 'portal:own' : 'jarvis:own';
export const DEFAULT_THEME = portal || open ? 'light' : 'office';

// ground and accent are the two colours of the swatch in the picker; ground is also what
// the phone paints its status bar with. `light` themes are drawn in ink on paper.
export const THEMES = [
  { id: 'office', name: 'Business', ground: '#ffffff', accent: '#1d4ed8', light: true },
  { id: 'aurora', name: 'Aurora', ground: '#0b0a1a', accent: '#a78bfa' },
  { id: 'light', name: 'Light', ground: '#e9e7f3', accent: '#7c3aed', light: true },
];
const isTheme = (id) => THEMES.some((t) => t.id === id);

const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const readOwn = () => { try { const own = JSON.parse(read(OWN)); return isColors(own?.colors) ? own.colors : null; } catch { return null; } };

/** What is worn now: { theme } or { ground, main, second }. */
export function currentLook() {
  const id = document.documentElement.dataset.theme;
  return (id === 'own' && readOwn()) || { theme: isTheme(id) ? id : 'aurora' };
}

let worn = []; // the tokens written on <html> for picked colours
/** Wear it: the attributes, the tokens, and the two <meta> tags the browser reads for its own chrome. */
function wear(look) {
  const root = document.documentElement;
  const own = isColors(look) ? tokensOf(look) : null;
  const theme = own || THEMES.find((t) => t.id === look?.theme) || THEMES.find((t) => t.id === DEFAULT_THEME);
  for (const name of [...worn, ...[...root.style].filter((n) => n.startsWith('--'))]) root.style.removeProperty(name);
  worn = own ? Object.keys(own.vars) : [];
  for (const name of worn) root.style.setProperty(name, own.vars[name]);
  if (own) root.dataset.theme = 'own'; else if (theme.id === 'aurora') delete root.dataset.theme; else root.dataset.theme = theme.id;
  if (theme.light) root.dataset.mode = 'light'; else delete root.dataset.mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.ground);
  phoneStrips(theme.ground, !!theme.light);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme.light ? 'light' : 'dark');
  return own ? { look, own } : { look: { theme: theme.id } };
}
/** Wear it, and keep it on this device for the next time the page opens. */
function keep(look) {
  const now = wear(look);
  try {
    localStorage.setItem(KEY, now.own ? 'own' : now.look.theme);
    if (now.own) localStorage.setItem(OWN, JSON.stringify({ colors: look, light: now.own.light, vars: now.own.vars })); else localStorage.removeItem(OWN);
  } catch { /* private mode: it lasts until the tab closes */ }
  return now.look;
}

// index.html has already set the attributes; this catches up the <meta> tags, and drops a
// saved name that no longer exists back to the default.
export function startTheme() {
  if (open) return wear({ theme: 'light' });
  const id = read(KEY);
  return wear(id === 'own' ? readOwn() : { theme: id });
}

/** Signed in: what this account chose, on whatever device it was. One that never chose keeps the device's theme, but not the colours somebody else picked. */
export function accountLook(look) {
  if (look) keep(look); else if (document.documentElement.dataset.theme === 'own') keep(null);
}

let timer;
/** Chosen: worn and kept here at once, and with the account a moment after the last change (a colour is dragged). `failed` hears why, if it could not be. */
export function setLook(look, failed) {
  const now = keep(look);
  clearTimeout(timer);
  timer = setTimeout(() => { api.put(portal ? '/portal/look' : '/auth/look', { look: now }).then(() => failed?.(''), (e) => failed?.(e.message)); }, 500);
  return now;
}
