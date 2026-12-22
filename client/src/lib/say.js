// The words of the app in the reader's language: English, Spanish, Urdu or Persian.
//
// The screens are written in English. While the app is built, every place that says something is made to look it up here
// (client/i18n/plugin.js): __t for words as they stand, __m for a sentence with something in the middle, __f for one put
// together in code, __v for whatever a screen was given to show. What has no translation is shown in English, and what
// people typed is shown as they typed it. The words themselves are in src/lang, one file for each language.
//
// The language is kept on the device, for the office, the tenants and the open pages apart (two people may share a
// browser), and with the account, so it follows the person. Another one is another start of the page.
import { Fragment, createElement } from 'react';
import { WRITTEN } from './written.js';

export const LANGS = [['en', 'English'], ['es', 'Español'], ['ur', 'اردو'], ['fa', 'فارسی']];
const FILES = { es: () => import('../lang/es.json'), ur: () => import('../lang/ur.json'), fa: () => import('../lang/fa.json') };
// Dates in words, with the days and numbers of the lease: the same calendar, and 1 2 3.
const DATES = { es: 'es-US', ur: 'ur-PK-u-ca-gregory-nu-latn', fa: 'fa-IR-u-ca-gregory-nu-latn' };

const path = window.location.pathname;
export const side = /^\/portal(\/|$)/.test(path) ? 'portal' : /^\/(apply|interest|tour|sign)(\/|$)/i.test(path) ? 'open' : 'jarvis';
const KEY = `${side}:lang`;
const known = (id) => LANGS.some(([k]) => k === id);
const read = () => {
  const asked = new URLSearchParams(window.location.search).get('lang'); // a link can say it: /apply?lang=es
  if (known(asked)) { try { localStorage.setItem(KEY, asked); } catch { /* this visit only */ } return asked; }
  try { const id = localStorage.getItem(KEY); return known(id) ? id : 'en'; } catch { return 'en'; }
};

let lang = read();
let words = null;
if (lang !== 'en') { try { words = (await FILES[lang]()).default; } catch { lang = 'en'; } } // no connection: English
export const language = () => lang;
export const rtl = lang === 'ur' || lang === 'fa';

/** Another language: kept here, and the page starts again in it. */
export function setLang(id, signedIn) {
  if (!known(id) || id === lang) return;
  try { localStorage.setItem(KEY, id); if (!signedIn) localStorage.setItem(`${KEY}:new`, '1'); } catch { /* private mode */ }
  const here = new URL(window.location.href); here.searchParams.delete('lang');
  window.location.replace(here);
}
/** Signed in: the language this account chose, on whatever device it was. One just picked on the sign-in page is kept with the account instead (`keep`). */
export function accountLang(id, keep) {
  let fresh = false;
  try { fresh = !!localStorage.getItem(`${KEY}:new`); localStorage.removeItem(`${KEY}:new`); } catch { /* private mode */ }
  if (fresh) { if (id !== lang) keep(lang); } else if (id && id !== lang) setLang(id, true);
}

const html = document.documentElement;
html.lang = lang; html.dir = rtl ? 'rtl' : 'ltr';

if (words) {
  // A date written in words is written in theirs; 12/22/2026 stays as it is on the lease.
  for (const name of ['toLocaleDateString', 'toLocaleTimeString', 'toLocaleString']) {
    const usual = Date.prototype[name];
    Date.prototype[name] = function said(where, how) {
      const inWords = how && (['short', 'long', 'narrow'].includes(how.month) || how.weekday || how.dateStyle);
      return usual.call(this, inWords ? DATES[lang] : where, how);
    };
  }
}

const HAS_RTL = /[\u0590-\u08FF\uFB1D-\uFEFC]/;
/** Between right-to-left words, a phone number, an amount or an English name keeps its own order. */
const own = (s) => (rtl && /[\d@$#+]|[A-Za-z]/.test(s) && !HAS_RTL.test(s) ? s.replace(/^([\s·:;,–—]*)([^]*?)([\s·:;,–—]*)$/, '$1\u2066$2\u2069$3') : s); // the spaces and dots around it stay outside
const find = (s) => words[s] ?? words[s.replace(/\s+/g, ' ')];
// Lines the server puts together and keeps, with a name or a date in them.
const RECORDS = ['by {0}', 'From {0}', 'Guest out {0} by 11 AM', 'Guest out {0}', 'Ask {0}', 'Added by {0}'];
function record(s) {
  for (const k of RECORDS) { const [a, z] = k.split('{0}'); if (s.length > a.length + z.length && s.startsWith(a) && s.endsWith(z) && words[k]) return words[k].replace('{0}', () => own(s.slice(a.length, z ? -z.length : undefined))); }
  return undefined;
}
function look(s) {
  const t = s.replace(/^[\s·]+|[\s·]+$/g, ''); // a dot before or after it is between it and its neighbor
  if (!t) return s;
  let to = find(t);
  if (to === undefined && t.includes(' · ')) to = t.split(' · ').map((x) => find(x) ?? record(x) ?? own(x)).join(' · ');
  if (to === undefined) to = record(t);
  return to === undefined ? null : s.replace(t, () => to);
}

let sentences;
/**
 * What the server wrote into a record itself, in the reader's language: every sentence of it has to be one of WRITTEN.
 * Anything else was typed by a person, and is given back as they typed it.
 */
export function written(text) {
  if (!words || typeof text !== 'string' || !text) return text;
  const HOLE = '((?:(?!\\. )[^\\n])+?)';
  sentences ??= [...WRITTEN].sort((a, b) => b.replace(/\{\d\}/g, '').length - a.replace(/\{\d\}/g, '').length)
    .map((k) => [new RegExp(`^${k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d\}/g, () => HOLE)}$`), k]);
  const part = (s) => (/^Unit \S+$/.test(s) && words['Unit {0}'] ? words['Unit {0}'].replace('{0}', () => own(s.slice(5))) : look(s) ?? own(s));
  const one = (s) => { for (const [re, k] of sentences) { const m = re.exec(s); if (m) return (words[k] ?? k).replace(/\{(\d)\}/g, (_, n) => part(m[+n + 1])); } return undefined; };
  const line = (l) => { const whole = one(l); if (whole) return whole; const all = l.split(/(?<=\.) /).map(one); return all.every(Boolean) ? all.join(' ') : l; };
  return text.split('\n').map(line).join('\n');
}

/** Whatever a screen was given to show. */
export const __v = (v) => (!words || typeof v !== 'string' ? v : look(v) ?? own(v));
/** Words as they stand. */
export const __t = (s) => (words ? look(s) ?? s : s);
const put = (s, args, one) => {
  const out = [];
  let at = 0;
  for (const m of s.matchAll(/\{(\d+)\}/g)) { if (m.index > at) out.push(s.slice(at, m.index)); out.push(one(args[m[1]])); at = m.index + m[0].length; }
  if (at < s.length) out.push(s.slice(at));
  return out;
};
/** A sentence with something in the middle, on a screen. */
export function __m(s, ...args) {
  const out = put(__t(s), args, __v);
  return out.every((x) => x === null || x === undefined || typeof x !== 'object') ? out.map((x) => (x === null || x === undefined || typeof x === 'boolean' ? '' : x)).join('') : createElement(Fragment, null, ...out);
}
/** A sentence put together in code. */
export const __f = (s, ...args) => (words ? put(look(s) ?? s, args, (x) => __v(typeof x === 'string' ? x : String(x))).join('') : put(s, args, String).join(''));
/** What the server said was wrong: its words, or a sentence of its with a name or a number in it. */
let shapes;
export function __e(s) {
  if (!words || typeof s !== 'string') return s;
  const exact = look(s);
  if (exact !== null) return exact;
  shapes ??= Object.keys(words).filter((k) => /\{\d+\}/.test(k)).map((k) => [new RegExp(`^${k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{(\d+)\\?\}/g, '(.+?)')}$`), k, [...k.matchAll(/\{(\d+)\}/g)].map((m) => +m[1]), k.replace(/\{\d+\}/g, '').length]).filter((x) => x[3] > 7).sort((a, b) => b[3] - a[3]);
  for (const [re, k, order] of shapes) { const m = re.exec(s); if (m) { const args = []; order.forEach((n, i) => { args[n] = m[i + 1]; }); return __f(k, ...args); } }
  return s;
}
