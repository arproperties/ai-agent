// The app in the reader's language: the words (client/src/lang), how they are found (client/i18n) and what is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { langFor } from '../server/look.js';
import { WRITTEN } from '../client/src/lib/written.js';

const LANGS = ['es', 'ur', 'fa'];
const words = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(new URL(`../client/src/lang/${l}.json`, import.meta.url), 'utf8'))]));
const holes = (s) => (s.match(/\{\d+\}/g) || []).sort().join('');

test('every translation keeps the places of its sentence', () => {
  for (const l of LANGS) {
    const all = Object.entries(words[l]);
    assert.ok(all.length > 4500, `${l} has its words`);
    for (const [k, v] of all) {
      assert.ok(typeof v === 'string' && v.trim(), `${l}: ${k}`);
      assert.equal(holes(v), holes(k), `${l}: ${k}`);
      assert.doesNotMatch(v, /[\uFFFD⟦⟧]|�/, `${l}: ${k}`);
    }
  }
});

test('what people sign or agree to is not translated: they sign the English', () => {
  for (const l of LANGS) for (const k of Object.keys(words[l])) assert.doesNotMatch(k, /^I have read every page of this lease|^Send me text messages: payment reminders/, l);
});

test('no key, address or style is translated by mistake', () => {
  for (const l of LANGS) for (const k of Object.keys(words[l])) assert.doesNotMatch(k, /^\/|^https?:|\{\d+\}T\d\d:|\.(jpg|csv|ics|webm)$|^tel:/, `${l}: ${k}`);
});

test('a language is one of four', () => {
  for (const l of ['en', ...LANGS]) assert.equal(langFor(l), l);
  for (const l of ['xx', '', null, undefined, 'ES']) assert.throws(() => langFor(l), /Choose a language/);
});

// The build step reads the screens with Vite's own parser, which is there wherever the screens can be built.
const tools = await import('../client/i18n/messages.js').then(async (m) => ({ ...m, ...(await import('../client/i18n/plugin.js')) })).catch(() => null);
const skip = !tools && 'the client’s packages are not installed here';
const turn = (code, ...known) => tools.translate(code, 'src/x.jsx', new Set(known)) || code;

test('the words of a screen are found, and what is not said is left alone', { skip }, () => {
  const out = turn('export const A = ({ n, busy, note }) => <div className="flex gap-2"><b title="Close">Save it</b><i>{busy ? <Wheel /> : "Sign in"}</i><p className="whitespace-pre-wrap">{note}</p><u translate="no">{note}</u><a href="/apply">{n} units</a></div>;');
  assert.match(out, /title=\{__t\("Close"\)\}/);
  assert.match(out, /__t\("Save it"\)/);
  assert.match(out, /__v\(busy \? <Wheel \/> : "Sign in"\)/, 'a wheel while it works, a word when it does not');
  assert.match(out, /whitespace-pre-wrap">\{note\}/, 'what somebody typed is shown as typed');
  assert.match(out, /translate="no">\{note\}/);
  assert.match(out, /__m\("\{0\} units", \(n\)\)/, 'a sentence with a number in it is one sentence');
  assert.match(out, /className="flex gap-2"/);
  assert.match(out, /href="\/apply"/);
});

test('one of two endings is written out both ways, so each can be said properly', { skip }, () => {
  const out = turn('const f = (n) => `${n} night${n === 1 ? "" : "s"}`;', '{0} night', '{0} nights');
  assert.match(out, /"\{0\} night"/); assert.match(out, /"\{0\} nights"/);
  assert.equal(turn('const f = (n) => `row-${n}`;'), 'const f = (n) => `row-${n}`;', 'a key put together in code is not a sentence');
});

test('left and right turn around with the words', { skip }, () => {
  const css = tools.mirror('.a{margin-left:4px;padding-right:2px;text-align:left;left:0}');
  assert.match(css, /margin-inline-start:\s*4px/); assert.match(css, /padding-inline-end:\s*2px/); assert.match(css, /text-align:\s*start/); assert.match(css, /inset-inline-start:\s*0/);
});

test('what the server wrote on a job is shown in the reader’s language, what a person typed is not touched', () => {
  const src = readFileSync(new URL('../client/src/lib/say.js', import.meta.url), 'utf8');
  const part = src.slice(src.indexOf('const HAS_RTL'), src.indexOf('/** Whatever a screen')).replace('export function', 'function');
  const [es] = ['es'].map((l) => { const ctx = { words: words[l], WRITTEN, rtl: false }; vm.runInNewContext(`${part};this.written = written`, ctx); return ctx.written; });
  // As server/airbnb.js, makeReady.js and workOrders.js write them.
  assert.equal(es('Airbnb cleaning: Unit 202. Guest out 12/22/2026 by 11 AM. The next guest arrives the same day.'), 'Limpieza de Airbnb: Unidad 202. El huésped sale el 12/22/2026 antes de las 11 AM. El próximo huésped llega el mismo día.');
  assert.match(es('First clean after the move-out: take out what was left behind and clean, so the repairs can be done. The next tenant moves in 12/29/2026.'), /^Primera limpieza .* El próximo inquilino entra el 12\/29\/2026\.$/);
  assert.equal(es('Assigned → In progress'), 'Asignada → En proceso');
  assert.equal(es('In progress → Done: Left the key in the office'), 'En proceso → Hecho: Left the key in the office');
  for (const typed of ['The gate does not close. Fix it.', 'Guest out today by 11 AM. The next guest comes at 4 PM.', 'Kitchen · Sink: drips']) assert.equal(es(typed), typed);
  for (const l of LANGS) assert.deepEqual(WRITTEN.filter((k) => !words[l][k] && !/^\{0\} → /.test(k)), [], `${l} has all of them`);
});
