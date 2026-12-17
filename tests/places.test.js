// Each property by its own name on the pages people outside the office see (server/places.js), and the colours
// each account picks for itself (server/look.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb, db } from './helpers/db.js';
import { create, update } from '../server/properties.js';
import { cardOfBuilding, cardOfLimit, mayText, placeRoutes, places, privacyFor } from '../server/places.js';
import { GIVEN } from '../server/placeGiven.js';
import { saveInterest } from '../server/interest.js';
import { lookFor, lookOf } from '../server/look.js';
import { PRESETS, contrast, tokensOf } from '../client/src/lib/colors.js';

test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });

async function place() {
  await reset();
  const c = await create('company', { name: 'Houston Commercial Investments LLC', phone: '7135550100' });
  const d = await create('company', { name: 'Oak Holdings LLC', phone: '7135550142' });
  const gates = [];
  for (const n of [1, 2]) gates.push(await create('building', { name: `The Gates Sour Lake - ${n}`, signs_as: 'The Gates at Sour Lake' }, c.id));
  const oak = await create('building', { name: 'Oak Court - A', address: '77 Oak Rd', city: 'Houston', emirate: 'TX', zip: '77002' }, d.id);
  const oak2 = await create('building', { name: 'Oak Court - B' }, d.id);
  return { c, gates, oak, oak2 };
}

test('buildings with the same property name are one property, with its own address and office phone', async () => {
  const { gates, oak, oak2 } = await place();
  const [first, second, ...more] = await places();
  assert.equal(more.length, 0);
  assert.deepEqual([first.name, first.address, first.phone, first.texts], [GIVEN.name, GIVEN.address, GIVEN.phone, true], 'as it was given to the phone companies');
  assert.deepEqual(first.buildings.map((b) => b.id), gates.map((b) => b.id));
  assert.deepEqual([second.slug, second.name, second.about, second.address, second.phone, second.texts, second.listed],
    ['oak-court', 'Oak Court', 'Apartments in Houston, TX, operated by Oak Holdings LLC', '77 Oak Rd, Houston, TX 77002', '713-555-0142', false, true]);
  assert.deepEqual(second.buildings.map((b) => b.id), [oak.id, oak2.id]);
  assert.deepEqual([first.city, second.city], ['Sour Lake', 'Houston'], 'people pick the city first');
  await update('building', oak.id, { address: '' });
  assert.equal((await places())[1].listed, false, 'not offered to everybody before it has an address');
});

test('an account and a tenant get the one property they belong to', async () => {
  const { gates, oak, oak2 } = await place();
  assert.equal((await cardOfLimit({ ids: gates.map((b) => b.id) })).name, 'The Gates at Sour Lake');
  assert.equal((await cardOfLimit({ ids: [oak.id, oak2.id] })).name, 'Oak Court');
  assert.deepEqual([await cardOfLimit(null), await cardOfLimit({ ids: [] }), await cardOfLimit({ ids: [gates[0].id, oak.id] })], [null, null, null]);
  assert.deepEqual([(await cardOfBuilding(oak2.id)).name, await cardOfBuilding(null)], ['Oak Court', null]);
});

test('only the property whose texts are approved asks about them', async () => {
  const { gates, oak } = await place();
  assert.deepEqual([await mayText(gates[1].id), await mayText(oak.id), await mayText(null)], [true, false, true]);
  const yes = { phone: '4095550101', texts: true, offers: true };
  const at = async (name, building_id) => db.prepare('SELECT agreed, texts_ok FROM lease_prospects WHERE id = ?').get((await saveInterest({ ...yes, full_name: name, building_id, phone: name === 'Ann' ? '4095550101' : '4095550102' })).id);
  assert.ok(JSON.parse((await at('Ann', gates[0].id)).agreed).texts);
  assert.equal((await at('Bob', oak.id)).agreed, null);
});

test('the pages of another property never say Sour Lake', async () => {
  const { oak } = await place();
  const app = express(); app.use('/api/places', placeRoutes);
  const s = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  const at = `http://127.0.0.1:${s.address().port}/api/places`;
  try {
    const { places: list } = await fetch(at).then((r) => r.json());
    assert.deepEqual(list.map((p) => p.name), ['The Gates at Sour Lake', 'Oak Court']);
    assert.deepEqual(Object.keys(list[1]).sort(), ['about', 'address', 'buildings', 'city', 'company', 'listed', 'name', 'phone', 'slug', 'texts'], 'and nothing else about the business');
    const page = await fetch(`${at}/oak-court/privacy`).then((r) => r.text());
    const words = page.replace(/<!--[\s\S]*?-->/g, '');
    assert.doesNotMatch(words, /Sour ?Lake|Highway 326|409-287|message terms|\$[1&]/i);
    for (const said of [/Oak Court, operated by Oak Holdings LLC/, /77 Oak Rd, Houston, TX 77002/, /713-555-0142/, /Checkr/, /We do not sell/, /<title>Privacy Policy \| Oak Court<\/title>/]) assert.match(words, said);
    for (const other of ['the-gates-at-sour-lake', 'nothing-here']) {
      const r = await fetch(`${at}/${other}/privacy`, { redirect: 'manual' });
      assert.deepEqual([r.status, r.headers.get('location')], [302, '/privacy.html']);
    }
  } finally { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
  assert.match(privacyFor({ name: 'A <b>&</b> $& Co', address: null, phone: null, company: 'X' }), /A &#60;b&#62;&#38;&#60;\/b&#62; \$&#38; Co, operated by X/, 'a name is only ever text');
  assert.equal((await cardOfBuilding(oak.id)).texts, false);
});

test('colours are kept as picked, and nothing else is', () => {
  assert.deepEqual(lookOf(lookFor({ ground: '#0C1A12', main: '#34d399', second: '#a3e635', more: '<script>' })), { ground: '#0c1a12', main: '#34d399', second: '#a3e635' });
  assert.deepEqual([lookOf(lookFor({ theme: 'light' })), lookFor(null), lookOf(null), lookOf('{')], [{ theme: 'light' }, null, null, null]);
  for (const wrong of [{}, { theme: 'x' }, { ground: 'red', main: '#000000', second: '#000000' }, { ground: '#000000;x', main: '#000000', second: '#000000' }]) assert.throws(() => lookFor(wrong), /Pick a color/);
});

test('whatever is picked, the writing can be read', () => {
  const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
  const some = [...PRESETS];
  for (let k = 0; k < 400; k += 1) some.push({ ground: hex((k * 7919777) % 0x1000000), main: hex((k * 104729 + 99) % 0x1000000), second: hex((k * 1299709 + 5) % 0x1000000) });
  for (const c of some) {
    const { vars } = tokensOf(c);
    for (const g of ['--color-bg', '--color-surface', '--color-surface-2']) for (const t of ['--color-txt', '--color-mute']) assert.ok(contrast(vars[t], vars[g]) >= 4.4, `${JSON.stringify(c)} ${t} on ${g}`);
    for (const b of ['--color-p1', '--color-p2']) assert.ok(contrast(vars['--on-p1'], vars[b]) >= 2.9, `${JSON.stringify(c)} button ${b}`);
  }
});
