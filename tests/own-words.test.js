import './helpers/push-env.js'; // before helpers/db.js: push.js reads the keys as it loads
import test from 'node:test';
import assert from 'node:assert/strict';
import webpush from 'web-push';
import { reset, closeDb, db, makeUser } from './helpers/db.js';
import { create } from '../server/properties.js';
import { createUser } from '../server/admin.js';
import { addWorkOrderNote, createWorkOrder, getWorkOrder, listWorkOrders, updateWorkOrder } from '../server/workOrders.js';
import { listWithWords, meanings, plainly, translate, useTranslator, withMeaning, withWords, wordsIn } from '../server/ownWords.js';
import { saveSubscription } from '../server/push.js';

// What a worker writes in Spanish has the English beside it, once translated, and is never changed itself (server/ownWords.js).

const posted = [];
webpush.sendNotification = async (sub, payload) => { posted.push({ to: sub.endpoint.split('/').pop(), ...JSON.parse(payload) }); return { statusCode: 201 }; };
const phone = (n) => ({ endpoint: `https://push.example.com/${n}`, keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` } });
test.after(closeDb);

const BOOK = { en: { 'Cambié el filtro del aire': 'I changed the air filter', 'filtro de aire': 'air filter', 'La puerta está rota': 'The door is broken', 'No puedo, estoy enferma': 'I can’t, I am sick' }, es: { 'Clean the oven again': 'Limpia el horno otra vez' } };
const asked = [];
const book = async (texts, lang) => { if (lang === 'en') asked.push(...texts); return texts.map((t) => BOOK[lang]?.[t] ?? null); };

async function place() {
  await reset(); await db.exec('DELETE FROM own_words');
  posted.length = 0; asked.length = 0; useTranslator(book);
  const company = await create('company', { name: 'Pine LLC' });
  const b = await create('building', { name: 'Pine Hill' }, company.id);
  const unit = await create('unit', { unit_no: '101' }, b.id);
  const boss = await makeUser('Boss');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const rosa = await createUser({ id: boss, role: 'master' }, { name: 'Rosa Diaz', email: 'rosa@example.com', password: 'a good password', works: 'cleaner', building_ids: [b.id] });
  await db.prepare("UPDATE users SET lang = 'es' WHERE id = ?").run(rosa.id);
  await saveSubscription(boss, phone('boss'), 'phone'); await saveSubscription(rosa.id, phone('rosa'), 'phone');
  return { b, unit, boss, rosa };
}

test('what is plain to see is not sent away', () => {
  assert.equal(plainly('The sink is leaking and needs a new filter'), 'en');
  assert.equal(plainly('Cambié el filtro del aire'), 'es');
  assert.equal(plainly('دستشویی خراب است'), 'arabic');
  assert.equal(plainly('Samsung'), null);
  assert.equal(wordsIn({ kind: 'status', detail: 'In progress → Done: Cambié el filtro: todo listo' }), 'Cambié el filtro: todo listo');
  assert.equal(wordsIn({ kind: 'declined', detail: 'Rosa cannot take it: No puedo' }), 'No puedo');
  assert.equal(wordsIn({ kind: 'status', detail: 'Assigned → In progress' }), null);
  assert.equal(wordsIn({ kind: 'assigned', detail: 'Assigned to Rosa' }), null);
});

test('a note in Spanish keeps its words and gets the English beside it; it is asked for once', async () => {
  const { unit, boss, rosa } = await place();
  const w = await createWorkOrder({ unit_id: unit.id, category: 'Cleaning', detail: 'Clean the unit before Friday', assigned_user_id: rosa.id }, boss);
  await addWorkOrderNote(w.id, 'Cambié el filtro del aire', rosa.id);
  const first = await withWords(await getWorkOrder(w.id), 'en');
  await translate(['Cambié el filtro del aire'], 'en');
  const again = await withWords(await getWorkOrder(w.id), 'en');
  const note = again.events.find((e) => e.kind === 'note');
  assert.equal(note.detail, 'Cambié el filtro del aire', 'as it was written');
  assert.equal(again.said.events[note.id], 'I changed the air filter');
  assert.ok(first.said.wait || first.said.events, 'the page knows to look again');
  assert.equal(asked.filter((t) => t === 'Cambié el filtro del aire').length, 1);
  assert.ok(!asked.includes('Clean the unit before Friday'), 'English is not sent for English');
  // Closed with words of their own: the list and the report have them too.
  await updateWorkOrder(w.id, { status: 'done', resolution: 'Cambié el filtro del aire' }, boss);
  const [row] = await listWithWords(await listWorkOrders({}), 'en');
  assert.deepEqual([row.resolution, row.said.resolution], ['Cambié el filtro del aire', 'I changed the air filter']);
  assert.equal((await meanings(['Cambié el filtro del aire'])).get('Cambié el filtro del aire'), 'I changed the air filter');
});

test('on the phone: the manager reads both, the cleaner reads the office in Spanish', async () => {
  const { unit, boss, rosa } = await place();
  assert.equal(await withMeaning('La puerta está rota'), 'La puerta está rota (The door is broken)');
  assert.equal(await withMeaning('The door is broken'), 'The door is broken');
  const w = await createWorkOrder({ unit_id: unit.id, category: 'Repair', detail: 'La puerta está rota', priority: 'urgent', auto_assign: false }, rosa.id);
  assert.match(posted.find((p) => p.to === 'boss').body, /La puerta está rota \(The door is broken\)/);
  await updateWorkOrder(w.id, { assigned_user_id: rosa.id }, boss);
  posted.length = 0;
  await addWorkOrderNote(w.id, 'Clean the oven again', boss);
  assert.match(posted.find((p) => p.to === 'rosa').body, /Clean the oven again \(Limpia el horno otra vez\)/);
});

test('when the translator is away nothing is lost, and the app’s own sentences are never sent', async () => {
  const { unit, boss } = await place();
  let calls = 0;
  useTranslator(async () => { calls += 1; throw new Error('away'); });
  const w = await createWorkOrder({ unit_id: unit.id, detail: 'La puerta está rota' }, boss);
  assert.equal(await withMeaning('La puerta está rota'), 'La puerta está rota');
  const shown = await withWords(await getWorkOrder(w.id), 'en');
  assert.equal(shown.detail, 'La puerta está rota');
  assert.equal(shown.said?.detail, undefined);
  const before = calls;
  await translate(['La puerta está rota'], 'en');
  assert.equal(calls, before, 'not asked again at once');
  await translate(['Final clean: the unit has to be ready to move in.', 'Airbnb cleaning: Rose Room. Guest out 12/22/2026 by 11 AM.', '1234', ''], 'es');
  assert.equal(calls, before);
});
