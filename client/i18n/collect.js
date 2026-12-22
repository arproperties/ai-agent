// Lists what the app says, for translating: node i18n/collect.js [out.json]. Run from client/.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { said, serverWords, sites, LETTER } from './messages.js';
import { RECORDS } from './records.js';

const files = readdirSync('src', { recursive: true }).map((f) => join('src', f).replaceAll('\\', '/')).filter((f) => /\.jsx?$/.test(f) && !/src\/(lang|lib\/(lang|say))|sw\.js/.test(f));
const css = /^[a-z0-9:[\]()/.,%#!_*&>=+~'"\s-]+$/;
/** Words somebody reads, not a class name, a key or an address. */
const reads = (t, s) => {
  t = t.trim();
  if (t.length < 2 || !LETTER.test(t) || /^(https?:|\/|#|data:|\.|@|--|M[\d ])/.test(t) || /\.(js|jsx|png|svg|pdf|css|mp4)$/.test(t)) return false;
  if (/<\/|<!|^[<&?]|\bfrom-[a-z]+-\d|\bbg-[a-z]|gradient\(|rgba\(|translate\(|codecs|\[(role|type|rel|name|hidden|contenteditable)|(audio|video|image)\/|[a-z]_[a-z]|\w=\{|="|px\b|^\{\d\}: \{\d\}|^[a-z]+:\{\d\}$/.test(t)) return false; // markup, styles, addresses
  if (s.kind === 'server') return !/^Unknown /.test(t) && (/ /.test(t) || /^[A-Z][a-z]+$/.test(t));
  if (s.kind === 'text' || s.kind === 'mix' || s.kind === 'attr') return true;
  if (/[a-z]:[a-z]|\b(flex|grid|rounded|text-|bg-|px-|py-|size-|border-|absolute|hidden|shrink-0)\b/.test(t) && css.test(t)) return false;
  if (/^[a-z][A-Za-z0-9]*$/.test(t)) return s.said;                // one small word: only where it is shown
  if (/^[a-z0-9_.:/-]+$/i.test(t) && /[_:/.-]/.test(t) && !/ /.test(t) && !/^[A-Z][a-z]+(-[a-z]+)*\.?$/.test(t)) return false;
  if (/^[A-Z0-9_]{2,}$/.test(t)) return s.said;
  return true;
};
export function collect() {
  const all = new Map();
  const server = readdirSync('../server').filter((f) => /\.js$/.test(f)).map((f) => `../server/${f}`);
  for (const f of [...files, ...server]) for (const s of (f.startsWith('..') ? serverWords : sites)(readFileSync(f, 'utf8'), f)) for (const raw of said(s)) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!reads(t, s) || !LETTER.test(t.replace(/\{\d+\}/g, ''))) continue;
    if (!all.has(t)) all.set(t, { kinds: new Set(), files: new Set() });
    all.get(t).kinds.add(s.kind); all.get(t).files.add(f.replace(/^src\/(components\/)?/, ''));
  }
  for (const t of RECORDS) if (!all.has(t)) all.set(t, { kinds: new Set(['record']), files: new Set(['records']) });
  return all;
}
if (process.argv[1]?.endsWith('collect.js')) {
  const all = collect();
  const list = [...all].map(([t, v]) => ({ t, kinds: [...v.kinds], files: [...v.files] }));
  writeFileSync(process.argv[2] || 'messages.json', JSON.stringify(list, null, 0));
  console.log(list.length, 'messages,', list.reduce((n, x) => n + x.t.length, 0), 'letters');
}
