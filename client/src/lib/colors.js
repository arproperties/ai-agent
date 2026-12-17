// A person's own colours: they pick the background and the two colours of the buttons, any at all, and
// every other colour of the app is worked out from those here, so that what is written can always be read.
// The result is the tokens of index.css, by name; lib/theme.js puts them on the page.

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c) => `#${c.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`;
/** `t` of the way from one colour to another. */
export const mix = (a, b, t) => { const [x, y] = [rgb(a), rgb(b)]; return hex(x.map((n, i) => n + (y[i] - n) * t)); };
const lum = (h) => { const [r, g, b] = rgb(h).map((n) => { const c = n / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** How well one can be read on the other, 1 to 21 (WCAG); text wants 4.5. */
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const worst = (c, grounds) => Math.min(...grounds.map((g) => contrast(c, g)));
/** The colour as picked, or moved only as far toward `to` as it takes to be seen on every ground. */
function seen(c, grounds, least, to) {
  for (let t = 0; t <= 1; t += 0.05) { const m = mix(c, to, t); if (worst(m, grounds) >= least) return m; }
  return to;
}
const better = (grounds, a = '#ffffff', b = '#12101f') => (worst(a, grounds) >= worst(b, grounds) ? a : b);

export const isColors = (c) => !!c && ['ground', 'main', 'second'].every((k) => /^#[0-9a-f]{6}$/i.test(c[k] || ''));

/** { light, ground, vars } for { ground, main, second }. */
export function tokensOf({ ground, main, second }) {
  const light = contrast('#000000', ground) >= contrast('#ffffff', ground);
  const [pure, other] = light ? ['#000000', '#ffffff'] : ['#ffffff', '#000000'];
  // Cards, bars and menus climb from the ground in small steps. A ground of middling brightness steps
  // away from its text instead of toward it, or the cards would be where the words are hardest to read.
  const up = !light && lum(ground) > 0.06 ? ['#000000', [0.06, 0.1, 0.16, 0.22, 0.3]] : light ? ['#ffffff', [0.2, 0.3, 0.45, 0.6, 0.75]] : ['#ffffff', [0.025, 0.045, 0.065, 0.095, 0.15]];
  const [rail, bar, surface, surface2, bubble] = up[1].map((t) => mix(ground, up[0], t));
  const grounds = [ground, rail, surface, surface2, bubble];
  const soft = mix(pure, ground, 0.08);
  const txt = worst(soft, grounds) >= 7 ? soft : pure;
  const mute = seen(mix(txt, ground, 0.38), grounds, 4.5, txt);
  const p1 = seen(main, grounds, 3, pure);
  // One colour of writing has to read on the whole of a button, from its first colour to its second: if none
  // does (black fading to white), the second comes as near to the first as that takes.
  const picked = seen(second, grounds, 2.2, pure);
  const on = worst(better([p1, picked]), [p1, picked]) >= 3 ? better([p1, picked]) : better([p1]);
  const p2 = seen(picked, [on], 3, p1);
  const word = (c) => seen(c, grounds, 4.5, pure);
  const [ok, warn, bad] = (light ? ['#15803d', '#b45309', '#e11d48'] : ['#4ade80', '#fbbf24', '#fb7185']).map(word);
  return {
    light, ground,
    vars: {
      '--color-bg': ground, '--color-rail': rail, '--color-bar': bar, '--color-surface': surface, '--color-surface-2': surface2, '--color-bubble': bubble,
      '--color-txt': txt, '--color-mute': mute, '--color-hi': pure, '--color-white': light ? mix(pure, ground, 0.1) : pure,
      '--color-stroke': `rgb(${rgb(pure).join(' ')} / ${light ? 0.14 : 0.13})`, '--color-glass': `rgb(${rgb(light ? other : pure).join(' ')} / ${light ? 0.5 : 0.055})`,
      '--color-p1': p1, '--color-p2': p2, '--color-p3': word(light ? '#0369a1' : '#38bdf8'), '--color-chart': p1,
      '--color-ok': ok, '--color-warn': warn, '--color-bad': bad, '--color-ink': better([ok, warn, p1]),
      '--on-p1': on, '--glow': rgb(p1).join(' '), '--menu-ground': `rgb(${rgb(surface).join(' ')} / 0.97)`,
    },
  };
}

// Some to begin with, beside the app's own two.
export const PRESETS = [
  ['Ocean', '#071a2b', '#38bdf8', '#2dd4bf'], ['Forest', '#0c1a12', '#34d399', '#a3e635'], ['Sunset', '#210f16', '#fb923c', '#f472b6'], ['Wine', '#2a0a18', '#fb7185', '#f59e0b'],
  ['Black', '#000000', '#60a5fa', '#a78bfa'], ['Navy', '#0f1e3d', '#facc15', '#fb923c'], ['Slate', '#1e293b', '#38bdf8', '#818cf8'], ['Coffee', '#1f1611', '#f59e0b', '#ef4444'],
  ['White', '#ffffff', '#2563eb', '#4f46e5'], ['Sky', '#e3f1fc', '#0369a1', '#0e7490'], ['Mint', '#e3f5eb', '#047857', '#0f766e'], ['Rose', '#fdeaf0', '#be185d', '#9333ea'],
  ['Sand', '#f5eee1', '#b45309', '#b91c1c'], ['Lemon', '#fdf8d3', '#a16207', '#c2410c'], ['Lavender', '#ece7fb', '#6d28d9', '#be185d'], ['Gray', '#dde0e5', '#334155', '#475569'],
].map(([name, ground, main, second]) => ({ name, ground, main, second }));
