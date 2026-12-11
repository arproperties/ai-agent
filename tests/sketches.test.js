import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, closeDb } from './helpers/db.js';
import { listSketches, getSketch, createSketch, updateSketch, deleteSketch } from '../server/sketches.js';

test.after(() => closeDb());

const drawing = JSON.stringify({ w: 1000, h: 1300, strokes: [{ c: '#111', s: 3, p: [1, 2, 50, 3, 4, 50] }] });

test('a saved drawing keeps its name and strokes, and saving again updates it', async () => {
  await reset();
  const rona = await makeUser('Rona');
  const s = await createSketch(rona, { title: '  Kitchen   layout ', drawing, thumb: 'data:image/jpeg;base64,AAAA' });
  assert.equal(s.title, 'Kitchen layout');
  assert.equal(s.drawing, drawing);

  const more = JSON.stringify({ w: 1000, h: 1300, strokes: [...JSON.parse(drawing).strokes, { c: '#f00', s: 3, p: [5, 5, 50] }] });
  const again = await updateSketch(rona, s.id, { title: 'Kitchen v2', drawing: more }, s.updated_at + 10);
  assert.equal(again.title, 'Kitchen v2');
  assert.equal(JSON.parse(again.drawing).strokes.length, 2);

  const list = await listSketches(rona);
  assert.equal(list.length, 1);
  assert.equal(list[0].drawing, undefined); // the history never carries the strokes
});

test('a drawing needs a name and some lines', async () => {
  await reset();
  const rona = await makeUser('Rona');
  await assert.rejects(createSketch(rona, { title: '  ', drawing }), /name/);
  await assert.rejects(createSketch(rona, { title: 'Empty', drawing: JSON.stringify({ strokes: [] }) }), /nothing drawn/);
});

test('drawings are private to the one who drew them', async () => {
  await reset();
  const rona = await makeUser('Rona');
  const said = await makeUser('Said');
  const s = await createSketch(rona, { title: 'Mine', drawing });
  assert.deepEqual(await listSketches(said), []);
  await assert.rejects(getSketch(said, s.id), /not found/);
  await assert.rejects(updateSketch(said, s.id, { title: 'Taken', drawing }), /not found/);
  await assert.rejects(deleteSketch(said, s.id), /not found/);
  await deleteSketch(rona, s.id);
  assert.deepEqual(await listSketches(rona), []);
});
