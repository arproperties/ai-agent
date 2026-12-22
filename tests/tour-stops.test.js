import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 3D Navigation shows the whole app, so every place in the left menu has its stop on it.
const read = (f) => readFileSync(new URL(`../client/src/components/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (s, from, to) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));
const labels = (s) => [...s.matchAll(/^ +(?:(?:user\.role === 'master'|!isCrew\(\)) && )?\{ .*?label: (?:isCrew\(\) \? '[^']+' : )?'([^']+)'/gm)].map((m) => m[1]);

test('every place in the menu is a stop in 3D Navigation, in the same order', () => {
  const menu = labels(between(read('Sidebar.jsx'), 'const places = [', '].filter(')).filter((l) => l !== '3D Navigation');
  assert.ok(menu.length > 20, 'the menu was read');
  assert.deepEqual(labels(between(read('Tour3D.jsx'), 'const STOPS = [', '\n];')), menu);
});
