// Finds the words of a screen: what the app says in a .jsx or .js file, and where. Two things read it: the build, which
// has those words looked up in the reader's language (plugin.js), and collect.js, which lists them for translating.
//
// A sentence with something in the middle is one message, "Due in {0} days", so a language can put it in its own order.
// A piece that is one of two words ({n === 1 ? '' : 's'}) is written out both ways, so each can be said properly.
import { parseSync } from 'vite';

const ATTRS = new Set(['placeholder', 'title', 'aria-label', 'alt', 'label', 'aria-description']);
const ASK = new Set(['confirm', 'alert', 'prompt']);
const LETTER = /\p{L}/u;
const isLit = (n) => n?.type === 'Literal' && typeof n.value === 'string';
const plain = (n) => (isLit(n) ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null);
const isHost = (el) => el.type === 'JSXFragment' || (el.openingElement.name.type === 'JSXIdentifier' && /^[a-z]/.test(el.openingElement.name.name));
const stringy = (n) => isLit(n) || n.type === 'TemplateLiteral' || (n.type === 'ParenthesizedExpression' && stringy(n.expression)) || (n.type === 'BinaryExpression' && n.operator === '+' && (stringy(n.left) || stringy(n.right)));
const attr = (el, name) => (el.openingElement?.attributes || []).find((a) => a.type === 'JSXAttribute' && a.name.name === name);
const asIs = (el) => attr(el, 'translate')?.value?.value === 'no'; // what somebody typed: shown as they typed it
// Text that keeps its line breaks is what somebody wrote: a note, a message. It is shown as it was written.
const written = (el) => /whitespace-pre-wrap/.test(attr(el, 'className')?.value?.value || '');

// The parser leaves &rsquo; and the like as they are written.
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', middot: '\u00b7', rarr: '\u2192', larr: '\u2190', times: '\u00d7', copy: '\u00a9', bull: '\u2022' };
const decode = (s, file) => s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (all, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
  if (!NAMED[e]) throw new Error(`${file}: write ${all} as the character itself`);
  return NAMED[e];
});
/** What JSX makes of the text between two tags: lines trimmed and joined with one space. */
function jsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  if (lines.length === 1) return raw;
  return lines.map((l, i) => { let s = l.replace(/\t/g, ' '); if (i) s = s.replace(/^ +/, ''); if (i < lines.length - 1) s = s.replace(/ +$/, ''); return s; }).filter(Boolean).join(' ');
}
/** Does it draw something rather than say something? */
const draws = (n) => {
  if (!n) return false;
  if (n.type === 'JSXElement' || n.type === 'JSXFragment') return true;
  if (n.type === 'LogicalExpression') return draws(n.right);
  if (n.type === 'ConditionalExpression') return draws(n.consequent) || draws(n.alternate);
  if (n.type === 'ParenthesizedExpression') return draws(n.expression);
  return n.type === 'ArrowFunctionExpression' || (n.type === 'CallExpression' && n.callee.property?.name === 'map');
};
/** The two ways a small piece can go: {n === 1 ? '' : 's'}, or {late && ' (late)'}. */
const ways = (n) => {
  if (n?.type === 'ParenthesizedExpression') return ways(n.expression);
  if (n?.type === 'ConditionalExpression' && plain(n.consequent) !== null && plain(n.alternate) !== null) return { test: n.test, yes: plain(n.consequent), no: plain(n.alternate) };
  if (n?.type === 'LogicalExpression' && n.operator === '&&' && plain(n.right) !== null) return { test: n.left, yes: plain(n.right), no: '' };
  return null;
};
/** Every way a sentence can go: [{ tests: [[node, true]…], text, parts }]. parts: strings and nodes, in order. */
function spell(pieces) {
  const choices = pieces.filter((p) => typeof p !== 'string' && ways(p));
  const split = choices.length <= 3 ? choices : [];
  const all = [];
  for (let bits = 0; bits < 2 ** split.length; bits++) {
    const args = []; let text = '';
    for (const p of pieces) {
      const k = split.indexOf(p);
      if (typeof p === 'string') text += p.replace(/\{(?=\d)/g, '');
      else if (k >= 0) text += bits & (1 << k) ? ways(p).no : ways(p).yes;
      else { text += `{${args.length}}`; args.push(p); }
    }
    all.push({ text, args });
  }
  return { tests: split.map((p) => ways(p).test), all };
}

/** The words and the things between them: `Unit ${no}` and 'Unit ' + no. */
const parts = (n) => { // `Unit ${no}` and 'Unit ' + no
  const out = [];
  const walk = (e) => {
    if (e.type === 'ParenthesizedExpression') walk(e.expression);
    else if (e.type === 'TemplateLiteral') e.quasis.forEach((q, i) => { if (q.value.cooked) out.push(q.value.cooked); if (e.expressions[i]) { if (e.expressions[i].type === 'TemplateLiteral') walk(e.expressions[i]); else if (isLit(e.expressions[i])) out.push(e.expressions[i].value); else out.push(e.expressions[i]); } });
    else if (stringy(e) && e.type === 'BinaryExpression') { walk(e.left); walk(e.right); } // 1 + 2 + ' days' adds first
    else if (isLit(e)) out.push(e.value);
    else out.push(e);
  };
  walk(n); return out;
};

/** Drawn one way and written the other: a turning wheel while it works, a word when it does not. */
const partly = (n) => (n.type === 'ParenthesizedExpression' ? partly(n.expression) : n.type === 'ConditionalExpression' ? partly(n.consequent) || partly(n.alternate)
  : n.type === 'LogicalExpression' ? partly(n.right) : !draws(n) && !(n.type === 'Literal' && typeof n.value !== 'string'));

/** The places in a file where something is said. */
export function sites(code, file) {
  const { program, errors } = parseSync(file.replace(/\?.*$/, ''), code, { lang: 'jsx' });
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const found = [];
  const add = (s) => { found.push(s); return s; };
  const visit = (n, ctx) => {
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'JSXElement': case 'JSXFragment': {
        for (const a of n.openingElement?.attributes || []) {
          if (a.type === 'JSXSpreadAttribute') { visit(a.argument, {}); continue; }
          const name = a.name.type === 'JSXIdentifier' ? a.name.name : '';
          const v = a.value;
          if (!v) continue;
          const said = ATTRS.has(name) && !asIs(n);
          if (isLit(v)) { if (said && LETTER.test(v.value)) add({ kind: 'attr', start: v.start, end: v.end, text: decode(v.value, file) }); else if (!isHost(n) && name !== 'className') add({ kind: 'word', text: decode(v.value, file), start: v.start, end: v.end, via: name }); continue; }
          if (v.type !== 'JSXExpressionContainer') { visit(v, {}); continue; }
          const e = v.expression;
          if (said && e.type !== 'JSXEmptyExpression' && !draws(e)) add({ kind: 'value', start: e.start, end: e.end });
          visit(e, { said, skip: /^(className|style|key|href|src|id|name|type|value|d|viewBox|to|wrap)$/.test(name) });
        }
        const kids = [];
        for (const c of n.children) {
          if (c.type === 'JSXText') { const s = jsxText(c.raw); if (s) kids.push({ s, start: c.start, end: c.end, value: decode(s, file) }); }
          else if (c.type === 'JSXExpressionContainer' && c.expression.type === 'JSXEmptyExpression') continue;
          else if (c.type === 'JSXExpressionContainer' && plain(c.expression) !== null) kids.push({ s: plain(c.expression), value: plain(c.expression), start: c.start, end: c.end });
          else kids.push({ node: c.type === 'JSXExpressionContainer' ? c.expression : c, start: c.start, end: c.end, el: c.type !== 'JSXExpressionContainer' });
        }
        // An icon before the words, or something drawn after them, is not part of the sentence.
        const apart = (k) => k.node && (k.el ? !k.node.children?.length || !/[A-Za-z{]/.test(code.slice(k.node.children[0].start, k.node.children.at(-1).end)) : draws(k.node));
        let a = 0, z = kids.length;
        while (a < z && apart(kids[a])) a++;
        while (z > a && apart(kids[z - 1])) z--;
        const run = kids.slice(a, z);
        const worded = !asIs(n) && run.some((k) => k.s && LETTER.test(k.value));
        if (worded && run.length === 1) add({ kind: 'text', start: run[0].start, end: run[0].end, text: run[0].value });
        else if (worded) add({ kind: 'mix', start: run[0].start, end: run.at(-1).end, pieces: run.map((k) => (k.node ? k.node : k.value)) });
        for (const k of kids) {
          if (!k.node) continue;
          const inside = worded && run.includes(k);
          if (!inside && !k.el && !asIs(n) && isHost(n) && !written(n) && (!draws(k.node) || partly(k.node))) add({ kind: 'value', start: k.node.start, end: k.node.end });
          visit(k.node, { said: !asIs(n) });
        }
        return;
      }
      case 'TemplateLiteral': case 'BinaryExpression': {
        if (n.type === 'BinaryExpression' && n.operator !== '+') { visit(n.left, { skip: true }); visit(n.right, { skip: true }); return; }
        const p = parts(n);
        const words = p.filter((x) => typeof x === 'string').join('');
        if (p.some((x) => typeof x !== 'string') && LETTER.test(words)) {
          if (!ctx.skip && !ctx.sent) add({ kind: 'pattern', start: n.start, end: n.end, pieces: p, said: !!ctx.said });
          for (const x of p) if (typeof x !== 'string' && !ways(x)) visit(x, { ...ctx, said: ctx.said });
          return;
        }
        if (n.type === 'TemplateLiteral' && !n.expressions.length) { if (!ctx.skip) add({ kind: 'word', text: n.quasis[0].value.cooked, start: n.start, end: n.end, said: !!ctx.said }); return; }
        break;
      }
      case 'Literal': if (typeof n.value === 'string' && !ctx.skip) add({ kind: 'word', text: n.value, start: n.start, end: n.end, said: !!ctx.said && !ctx.sent, sent: !!ctx.sent }); return;
      case 'CallExpression': {
        const name = n.callee.property?.name || n.callee.name;
        const owner = n.callee.object?.name;
        if (ASK.has(name) && (!owner || owner === 'window') && n.arguments[0]) add({ kind: 'value', start: n.arguments[0].start, end: n.arguments[0].end });
        visit(n.callee, {});
        const quiet = ['querySelector', 'querySelectorAll', 'getItem', 'setItem', 'removeItem', 'addEventListener', 'removeEventListener', 'import', 'includes', 'startsWith', 'endsWith', 'split', 'replace', 'getElementById', 'createElement', 'setAttribute'].includes(name);
        for (const x of n.arguments) visit(x, { ...ctx, said: ctx.said, sent: ctx.sent || owner === 'api' || name === 'fetch', skip: ctx.skip || quiet });
        return;
      }
      case 'ConditionalExpression': visit(n.test, { skip: true }); visit(n.consequent, ctx); visit(n.alternate, ctx); return;
      case 'LogicalExpression': visit(n.left, ctx); visit(n.right, ctx); return;
      case 'MemberExpression': visit(n.object, {}); if (n.computed) visit(n.property, { skip: true }); return;
      case 'Property': if (n.computed) visit(n.key, { skip: true }); visit(n.value, { ...ctx, skip: ctx.skip || /^(className|cls|style|color|key|id|type|href|src)$/.test(n.key.name || '') }); return;
      case 'SwitchCase': n.consequent.forEach((x) => visit(x, ctx)); return;
      default:
    }
    const next = /Function|Statement|Declaration|Program|VariableDeclarator/.test(n.type) ? {} : ctx;
    for (const k of Object.keys(n)) { const v = n[k]; if (k === 'type' || k === 'start' || k === 'end') continue; if (Array.isArray(v)) v.forEach((x) => x && visit(x, next)); else if (v && typeof v === 'object' && v.type) visit(v, next); }
  };
  visit(program, {});
  return found;
}

/** What the server says when something is wrong, or names something: the words given to bad(…), Error(…), and to a label. */
export function serverWords(code, file) {
  const { program } = parseSync(file, code, { lang: 'js' });
  const out = [];
  const take = (n) => {
    if (!n) return;
    if (n.type === 'ConditionalExpression') { take(n.consequent); take(n.alternate); } else if (n.type === 'LogicalExpression') { take(n.left); take(n.right); } else if (n.type === 'ParenthesizedExpression') take(n.expression);
    else if (plain(n) !== null) out.push({ kind: 'server', text: plain(n) });
    else if (stringy(n)) out.push({ kind: 'server', pieces: parts(n) });
  };
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if ((n.type === 'CallExpression' || n.type === 'NewExpression') && /^(bad|fail|oops|refuse|Error)$/.test(n.callee.name || '')) take(n.arguments[0]);
    if (n.type === 'Property' && /^(error|label|title|sub)$/.test(n.key.name || '')) take(n.value);
    for (const k of Object.keys(n)) if (k !== 'type' && n[k] && typeof n[k] === 'object') walk(n[k]);
  };
  walk(program);
  return out;
}

/** What a place says, every way it can go. */
export const said = (s) => (s.pieces ? spell(s.pieces).all.map((w) => w.text) : s.text === undefined ? [] : [s.text]);
export { spell, LETTER };
