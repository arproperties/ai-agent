import test from 'node:test';
import assert from 'node:assert/strict';
import { closeDb } from './helpers/db.js';
import { chatModel, plainError } from '../server/chat.js';
import { AUTO_MODEL, MASTER_MODEL } from '../server/config.js';

test.after(() => closeDb());

const master = { id: 1, role: 'master' };
const staff = { id: 2, role: 'user' };

test('Auto for staff: the cheap model, with the advisor', () => {
  assert.deepEqual(chatModel(staff, { model: 'auto' }), { model: AUTO_MODEL, auto: true });
});

test('Auto for the master: the stronger model writes the answer, no advisor', () => {
  assert.deepEqual(chatModel(master, { model: 'auto' }), { model: MASTER_MODEL, auto: false });
  assert.notEqual(MASTER_MODEL, AUTO_MODEL);
});

test('a model picked on the agent is used as it is, for everyone', () => {
  for (const user of [master, staff]) {
    assert.deepEqual(chatModel(user, { model: 'claude-opus-5' }), { model: 'claude-opus-5', auto: false });
  }
});

test("the boss's agents still set to the older Sonnet answer with the newer one; nobody else's choice moves", () => {
  const old = { model: 'claude-sonnet-5' };
  assert.equal(chatModel({ role: 'master' }, old).model, MASTER_MODEL);
  assert.equal(chatModel({ role: 'user' }, old).model, 'claude-sonnet-5');
  assert.equal(chatModel({ role: 'master' }, { model: 'claude-opus-5' }).model, 'claude-opus-5');
});

test('an error reads as plain words, never as the raw reply of the AI service', () => {
  const raw = '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}';
  assert.match(plainError({ status: 400, message: raw }), /credit has run out/);
  for (const m of [raw, '529 {"type":"error"}', '400 {"message":"image exceeds 5 MB maximum"}', 'Connection error.', '']) assert.doesNotMatch(plainError({ message: m }), /[{}]|^\d{3} /);
});
