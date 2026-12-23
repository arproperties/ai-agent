import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { makeUsual, usualFor, forNow } from '../server/usualQuestions.js';

test.after(() => closeDb());

async function said(userId, ...texts) {
  const { id: conv } = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(userId, 'x');
  for (const t of texts) await db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)').run(conv, 'user', t);
}

const asks = ['What is new in my email that needs my reply?', 'Any update from Hani advocates?', 'Did wasl reply to us?',
  'Any update from Power Axes on Warsan?', 'Any email requests for material?', 'Did Rona reply?'];

test('reads only this person\'s own questions, and leaves out the noise', async () => {
  await reset();
  const boss = await makeUser('Boss');
  const other = await makeUser('Other');
  await said(boss, ...asks, 'Continue', 'About this part of your answer: > something', '');
  await said(other, 'What is the salary of Said?');
  let prompt = '';
  const ask = async (p) => { prompt = p; return '[{"q":"What is new in my email that needs my reply?","when":"morning"},{"q":"Did wasl reply?","when":"sometime"}]'; };
  const qs = await makeUsual(boss, { ask });
  assert.match(prompt, /Hani advocates/);
  assert.doesNotMatch(prompt, /salary of Said/);
  assert.doesNotMatch(prompt, /Continue|About this part/);
  assert.deepEqual(qs, [{ q: 'What is new in my email that needs my reply?', when: 'morning' }, { q: 'Did wasl reply?', when: 'any' }]);
});

test('too few questions is not a habit: nothing is asked of the AI and the list is empty', async () => {
  await reset();
  const me = await makeUser('New');
  await said(me, 'Hello there Reem');
  let called = false;
  assert.deepEqual(await usualFor(me, { ask: async () => { called = true; return '[]'; } }), []);
  assert.equal(called, false);
});

test('once made today, the stored list is shown without asking again', async () => {
  await reset();
  const me = await makeUser('Boss');
  await said(me, ...asks);
  let calls = 0;
  const ask = async () => { calls++; return JSON.stringify(asks.map((q) => ({ q, when: 'any' }))); };
  assert.equal((await usualFor(me, { ask })).length, 6);
  assert.equal((await usualFor(me, { ask })).length, 6);
  assert.equal(calls, 1);
});

test('the ones asked at this time of day come first', () => {
  const qs = [{ q: 'Evening one', when: 'evening' }, { q: 'Any time', when: 'any' }, { q: 'Morning email', when: 'morning' }];
  assert.deepEqual(forNow(qs, 8), ['Morning email', 'Any time', 'Evening one']);
  assert.deepEqual(forNow(qs, 20), ['Evening one', 'Any time', 'Morning email']);
});
