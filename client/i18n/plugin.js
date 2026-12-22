// The app in the reader's language. The screens are written in English, plainly; here, while the app is built, each
// place that says something is made to look its words up first (src/lib/say.js). Nothing in a screen has to know.
//
// And right to left, for Urdu and Persian: the stylesheet's "left" and "right" become "start" and "end", which are
// the same thing in English and the mirror of it there.
import { existsSync, readFileSync } from 'node:fs';
import { sites, spell } from './messages.js';

const WORDS = 'src/lang/es.json'; // what has been translated: a text put together in code is only touched when it is in here
const SKIP = /\/(sw\.js|lib\/say\.js|lang\/)/;

export function translate(code, file, known) {
  const list = sites(code, file).filter((s) => s.kind !== 'word' && (s.kind !== 'pattern' || spell(s.pieces).all.some((w) => known.has(w.text.trim().replace(/\s+/g, ' ')))));
  if (!list.length) return null;
  list.sort((a, b) => a.start - b.start || b.end - a.end);
  const str = (s) => JSON.stringify(s).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  const lines = (a, z) => '\n'.repeat(code.slice(a, z).split('\n').length - 1);
  const drawn = (n) => /^JSX/.test(n.type);
  // The code of a stretch, with everything said inside it looked up too.
  const write = (a, z, not) => {
    let out = ''; let at = a;
    for (const s of list) {
      if (s === not || s.start < at || s.end > z || s.start < a) continue;
      if (not && s.start === not.start && s.end === not.end && list.indexOf(s) < list.indexOf(not)) continue;
      out += code.slice(at, s.start) + one(s); at = s.end;
    }
    return out + code.slice(at, z);
  };
  const choose = (s, fn, arg) => {
    const { tests, all } = spell(s.pieces);
    const cond = tests.map((t) => `(${write(t.start, t.end)})`);
    const say = (w) => `${fn}(${[str(w.text), ...w.args.map(arg)].join(', ')})`;
    const pick = (k, bits) => (k === tests.length ? say(all[bits]) : `(${cond[k]} ? ${pick(k + 1, bits)} : ${pick(k + 1, bits | (1 << k))})`);
    return pick(0, 0);
  };
  const one = (s) => {
    if (s.kind === 'text') return `{__t(${str(s.text)})}${lines(s.start, s.end)}`;
    if (s.kind === 'attr') return `{__t(${str(s.text)})}`;
    if (s.kind === 'value') return `__v(${write(s.start, s.end, s)})`;
    if (s.kind === 'mix') return `{${choose(s, '__m', (n) => (drawn(n) ? write(n.start, n.end) : `(${write(n.start, n.end)})`))}}`;
    return choose(s, '__f', (n) => `(${write(n.start, n.end)})`);
  };
  return `${write(0, code.length)}\nimport { __t, __v, __m, __f } from '/src/lib/say.js';\n`;
}

const SIDES = [
  [/(^|[;{\s])(scroll-)?(margin|padding)-left(\s*:)/g, '$1$2$3-inline-start$4'], [/(^|[;{\s])(scroll-)?(margin|padding)-right(\s*:)/g, '$1$2$3-inline-end$4'],
  [/(^|[;{\s])border-left(-width|-style|-color)?(\s*:)/g, '$1border-inline-start$2$3'], [/(^|[;{\s])border-right(-width|-style|-color)?(\s*:)/g, '$1border-inline-end$2$3'],
  [/(^|[;{\s])border-top-left-radius(\s*:)/g, '$1border-start-start-radius$2'], [/(^|[;{\s])border-top-right-radius(\s*:)/g, '$1border-start-end-radius$2'],
  [/(^|[;{\s])border-bottom-left-radius(\s*:)/g, '$1border-end-start-radius$2'], [/(^|[;{\s])border-bottom-right-radius(\s*:)/g, '$1border-end-end-radius$2'],
  [/(^|[;{\s])left(\s*:)/g, '$1inset-inline-start$2'], [/(^|[;{\s])right(\s*:)/g, '$1inset-inline-end$2'],
  [/(text-align\s*:\s*)left\b/g, '$1start'], [/(text-align\s*:\s*)right\b/g, '$1end'],
];
/** The stylesheet for both directions. What moves something sideways moves it the other way round, right to left. */
export function mirror(css) {
  for (const [from, to] of SIDES) css = css.replace(from, to);
  return css.replace(/--tw-translate-x:\s*((?:[^;{}()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))+)(;?)/g, (all, v, end) => (/var\(--way|@property/.test(v) ? all : `--tw-translate-x: calc(${v.trim()} * var(--way, 1))${end}`));
}

export default function languages() {
  let known = new Set();
  const read = () => { known = new Set(existsSync(WORDS) ? Object.keys(JSON.parse(readFileSync(WORDS, 'utf8'))) : []); };
  return [
    { name: 'languages', enforce: 'pre', buildStart: read,
      transform(code, id) {
        const file = id.replace(/\?.*$/, '').replaceAll('\\', '/');
        if (!/\/client\/src\/.+\.jsx?$/.test(file) || SKIP.test(file) || id.includes('?raw')) return null;
        const out = translate(code, file, known);
        return out && { code: out, map: null };
      } },
    { name: 'languages:sides', transform(code, id) { return /\.css($|\?)/.test(id) && !/node_modules/.test(id) ? { code: mirror(code), map: null } : null; } },
  ];
}
