// Speaking instead of typing (server/dictation.js): what the model is told, what comes back, and how much one account may send.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { reset, closeDb } from './helpers/db.js';
import { create } from '../server/properties.js';
import { dictate, dictationRoute, hint, tooMuch } from '../server/dictation.js';
import { added } from '../client/src/lib/added.js';

test.after(async () => { await closeDb(); await new Promise((ok) => setTimeout(ok, 300)); });
const file = { buffer: Buffer.from('sound'), mimetype: 'audio/webm' };

test('the model hears the trade’s words, the properties’ names and what the box already says', async () => {
  await reset();
  const c = await create('company', { name: 'X LLC' });
  await create('building', { name: 'The Gates Sour Lake - 1', signs_as: 'The Gates at Sour Lake' }, c.id);
  let asked;
  const model = async (buffer, type, opts) => { asked = { type, ...opts }; return '  Replace the P-trap.  '; };
  assert.equal(await dictate(file, 'Kitchen sink leaks.\nUnder it:', { model }), 'Replace the P-trap.');
  assert.deepEqual([asked.type, asked.model], ['audio/webm', 'gpt-4o-transcribe']);
  for (const said of [/The Gates at Sour Lake/, /P-trap/, /GFCI outlet/, /The note so far: Kitchen sink leaks\. Under it:$/]) assert.match(asked.prompt, said);
  assert.ok(hint('x'.repeat(5000)).length < 1200, 'a long note is not sent whole');
});

test('silence types nothing, and nothing recorded says so', async () => {
  assert.equal(await dictate(file, '', { model: async () => ' ' }), '');
  assert.equal(await dictate(file, 'The tub needs new caulk', { model: async (b, t, o) => o.prompt.slice(0, 80) }), '', 'a model with nothing to hear repeats what it was told');
  assert.equal(await dictate(file, '', { model: async () => 'faucet' }), 'faucet', 'one word of the trade is still a word');
  await assert.rejects(dictate(null, ''), /Nothing was recorded/);
});

test('one account cannot run the bill up', async () => {
  const t = 1_000_000_000_000;
  assert.deepEqual([1, 2, 3].map(() => tooMuch('a', 2, t)), [false, false, true]);
  assert.deepEqual([tooMuch('b', 2, t), tooMuch('a', 2, t + 11 * 60_000)], [false, false], 'each on their own, and only for a while');
  const app = express();
  app.post('/d', ...dictationRoute({ who: () => 'route', most: 0 }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const s = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  try {
    const body = new FormData(); body.append('audio', new Blob(['sound'], { type: 'audio/webm' }), 'a.webm');
    const r = await fetch(`http://127.0.0.1:${s.address().port}/d`, { method: 'POST', body });
    assert.deepEqual([r.status, (await r.json()).error], [429, 'That is a lot of talking at once. Please wait a few minutes.']);
  } finally { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
});

test('the words go after what is there, within what the box may hold', () => {
  assert.equal(added('', 'Hello.'), 'Hello.');
  assert.equal(added('Sink leaks.', 'Call first.'), 'Sink leaks. Call first.');
  assert.equal(added('Sink leaks.\n', 'Call first.'), 'Sink leaks.\nCall first.');
  assert.equal(added('A', 'b\nc', { line: true }), 'A b c');
  assert.equal(added('12345', '67890', { most: 8 }), '12345 67');
});
