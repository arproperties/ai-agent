import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { reportReply } from '../server/replyReports.js';
import { deleteMessage } from '../server/chat.js';

test.after(() => closeDb());

const person = (id, name) => ({ id, name });
const reports = () => db.prepare('SELECT message_id, user_id, note, reply FROM reply_reports ORDER BY id').all();
async function chatOf(userId) {
  const { id } = await db.prepare("INSERT INTO conversations (user_id, title) VALUES (?, 'A question') RETURNING id").run(userId);
  const say = (role, text) => db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?) RETURNING id').run(id, role, text).then((r) => r.id);
  return { question: await say('user', 'How late is the rent?'), answer: await say('assistant', 'Something rude.') };
}

test('an answer is reported from the chat: the admins are told once, and its words stay when the chat is deleted', async () => {
  await reset();
  const boss = await makeUser('Head Office'); await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const rosa = await makeUser('Rosa');
  const { answer } = await chatOf(rosa);
  const told = []; const push = async (to, notice) => { told.push({ to, ...notice }); };

  await reportReply(person(rosa, 'Rosa'), answer, '  This is rude  ', push);
  assert.equal(told.length, 1);
  assert.deepEqual(told[0].to, [boss]);
  assert.equal(told[0].title, 'Rosa reported an answer');
  assert.equal(told[0].url, '/?log=1');

  await reportReply(person(rosa, 'Rosa'), answer, 'Rude, and wrong', push);
  assert.equal(told.length, 1, 'not told twice');
  assert.deepEqual(await reports(), [{ message_id: answer, user_id: rosa, note: 'Rude, and wrong', reply: 'Something rude.' }]);

  assert.equal(await deleteMessage(rosa, answer), true);
  assert.deepEqual((await reports()).map((r) => [r.message_id, r.reply]), [[null, 'Something rude.']]);
});

test('only an answer, and only in their own chat', async () => {
  await reset();
  const rosa = await makeUser('Rosa'); const sam = await makeUser('Sam');
  const { question, answer } = await chatOf(rosa);
  const none = async () => assert.fail('nobody is told');
  await assert.rejects(reportReply(person(sam, 'Sam'), answer, '', none), /not there any more/);
  await assert.rejects(reportReply(person(rosa, 'Rosa'), question, '', none), /not there any more/);
  await assert.rejects(reportReply(person(rosa, 'Rosa'), 'x', '', none), /not there any more/);
  assert.equal((await reports()).length, 0);
});

test('a notice that fails does not lose the report', async () => {
  await reset();
  const boss = await makeUser('Head Office'); await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(boss);
  const rosa = await makeUser('Rosa');
  const { answer } = await chatOf(rosa);
  assert.deepEqual(await reportReply(person(rosa, 'Rosa'), answer, '', async () => { throw new Error('no network'); }), { ok: true });
  assert.deepEqual((await reports()).map((r) => r.note), [null]);
});
