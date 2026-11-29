import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, makeAgent, closeDb } from './helpers/db.js';
import { focusTurn, focusOf, claimCase, claimPastChats } from '../server/caseFocus.js';
import { recapOf } from '../server/chatRecap.js';

test.after(() => closeDb());

// The case a chat is about is written once and never changed; whatever else is named is a
// reference. What would go quietly wrong: a later message moving the case, another
// person's case folder being matched, or Legal cases reaching someone without Legal.

const makeConv = async (userId, title = 'Chat') => (await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(userId, title)).id;
const say = (convId, content, files = []) =>
  db.prepare(`INSERT INTO messages (conversation_id, role, content, files) VALUES (?, 'user', ?, ?)`).run(convId, content, JSON.stringify(files));
const folder = async (userId, number, a, b) => (await db.prepare(`INSERT INTO case_folders (user_id, name, case_number, case_key, party_a, party_b)
  VALUES (?, ?, ?, ?, ?, ?) RETURNING id`).run(userId, `Case - ${number}`, number, number.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), a, b)).id;

test('the first message sets the case; a later one adds a reference and leaves it alone', async () => {
  await reset();
  const user = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const conv = await makeConv(user.id);
  const first = await focusTurn(user, conv, { fileNames: ['Case - E-205791 - JEFF AKHTAR ET AL vs JEREMY MITCHELL ET AL.pdf'] });
  assert.equal(first.changed, true);
  assert.equal(first.primary.number, 'E-205791');
  assert.equal(first.primary.partyA, 'JEFF AKHTAR ET AL');
  await say(conv, '', [{ name: 'Case - E-205791 - JEFF AKHTAR ET AL vs JEREMY MITCHELL ET AL.pdf' }]);

  const later = await focusTurn(user, conv, { text: 'how did case 198822 end?' });
  assert.equal(later.primary.number, 'E-205791');
  assert.deepEqual(later.references.map((r) => r.number), ['198822']);
  await say(conv, 'how did case 198822 end?');

  // Only another case, named on its own: still a reference, never the new primary.
  const only = await focusTurn(user, conv, { text: '198822' });
  assert.equal(only.primary.number, 'E-205791');
  assert.equal(only.changed, false, 'a reference already kept is not added twice');
  assert.deepEqual((await focusOf(user.id, conv)).references.map((r) => r.number), ['198822']);
});

test('"hi" first and the case second still sets it, and an old chat gets its first case', async () => {
  await reset();
  const user = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const conv = await makeConv(user.id);
  await say(conv, 'hi');
  assert.equal((await focusTurn(user, conv, { text: 'hello again' })).primary, null);
  assert.equal((await focusTurn(user, conv, { text: 'check case 205791' })).primary.number, '205791');

  // A chat from before this existed: its first case wins, not the one in the newest message.
  const old = await makeConv(user.id);
  await say(old, 'case 111222 hearing');
  await say(old, 'and case 333444?');
  const f = await focusTurn(user, old, { text: 'what next' });
  assert.equal(f.primary.number, '111222');
  assert.deepEqual(f.references.map((r) => r.number), ['333444']);
});

test('a message naming two cases settles nothing', async () => {
  await reset();
  const user = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const conv = await makeConv(user.id);
  assert.equal((await focusTurn(user, conv, { text: 'compare case 205791 with case 198822' })).primary, null);
  await say(conv, 'compare case 205791 with case 198822');
  const next = await focusTurn(user, conv, { text: 'start with case 198822' });
  assert.equal(next.primary.number, '198822');
  assert.deepEqual(next.references.map((r) => r.number), ['205791']);
});

test("tagging a case's agent wins over the words; the other case is a reference", async () => {
  await reset();
  const user = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const conv = await makeConv(user.id);
  // Left to the words this would be CITGO: only "case E-200132" has the word case before it.
  const text = '@Soutex re-open E-205791, with its ties to the CITGO case E-200132';
  const soutex = { case_number: 'E-205791', case_key: 'e205791' };
  assert.equal(await claimCase(user.id, conv, soutex), true);
  const f = await focusTurn(user, conv, { text });
  assert.equal(f.primary.number, 'E-205791');
  assert.deepEqual(f.references.map((r) => r.number), ['E-200132']);
  // A chat that already has its case keeps it.
  assert.equal(await claimCase(user.id, conv, { case_number: '111222', case_key: '111222' }), false);
  assert.equal((await focusOf(user.id, conv)).primary.number, 'E-205791');
  // Never someone else's chat.
  assert.equal(await claimCase(await makeUser('Sara'), await makeConv(user.id), soutex), false);
});

test("an agent given a case later takes in the chats it already had", async () => {
  await reset();
  const jeff = await makeUser('Jeff');
  const frazier = await makeAgent(jeff, 'Frazier');
  const other = await makeAgent(jeff, 'Other');
  const reply = (conv, agentId) => db.prepare(`INSERT INTO messages (conversation_id, agent_id, role, content) VALUES (?, ?, 'assistant', 'ok')`).run(conv, agentId);
  const before = await makeConv(jeff); await say(before, '@Frazier B-0210947 bring the case here'); await reply(before, frazier);
  // Reem's general agent answered some of it too: still the case's, as Frazier answered first.
  await reply(before, other); await reply(before, frazier);
  const mixed = await makeConv(jeff); await reply(mixed, other); await reply(mixed, frazier);
  const elsewhere = await makeConv(jeff); await reply(elsewhere, other);
  const settled = await makeConv(jeff); await reply(settled, frazier);
  await claimCase(jeff, settled, { case_number: '111222', case_key: '111222' });

  await db.prepare("UPDATE agents SET case_number = 'B-0210947', case_key = 'b0210947' WHERE id = ?").run(frazier);
  assert.equal(await claimPastChats(), 1);
  assert.equal((await focusOf(jeff, before)).primary.number, 'B-0210947');
  // A chat another agent started, one it never answered, and one with its case already: untouched.
  assert.equal((await focusOf(jeff, mixed)).primary, null);
  assert.equal((await focusOf(jeff, elsewhere)).primary, null);
  assert.equal((await focusOf(jeff, settled)).primary.number, '111222');
  // Running again links nothing more.
  assert.equal(await claimPastChats(frazier), 0);
});

test("only the person's own case folders are matched", async () => {
  await reset();
  const jeff = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const other = await makeUser('Other');
  await folder(other, 'Soutex E - 205791', 'Theirs A', 'Theirs B');
  const conv = await makeConv(jeff.id);
  // Without a folder of their own, a bare number with no case word is not a case at all...
  assert.equal((await focusTurn(jeff, conv, { text: 'news on 205791?' })).primary, null);
  // ...and with one, it is their typed number, with nothing taken from the other person's folder.
  const f = await focusTurn(jeff, conv, { text: 'news on case 205791?' });
  assert.equal(f.primary.number, '205791');
  assert.equal(f.primary.partyA, undefined);

  const mine = await folder(jeff.id, 'Soutex E - 205791', 'Jeff', 'Mitchell');
  const conv2 = await makeConv(jeff.id);
  const g = await focusTurn(jeff, conv2, { text: 'news on 205791?' });
  assert.equal(g.primary.number, 'Soutex E - 205791');
  assert.equal(g.primary.folderId, mine);
  assert.equal(g.primary.partyB, 'Mitchell');
});

test("someone else's chat is not touched", async () => {
  await reset();
  const owner = await makeUser('Owner');
  const conv = await makeConv(owner);
  const intruder = { id: await makeUser('Intruder'), name: 'Intruder' };
  assert.equal(await focusTurn(intruder, conv, { text: 'case 205791' }), null);
  assert.equal(await focusOf(intruder.id, conv), undefined);
  assert.equal((await db.prepare('SELECT primary_case FROM conversations WHERE id = ?').get(conv)).primary_case, null);
});

test('a carried chat says which case it was about', async () => {
  await reset();
  const user = { id: await makeUser('Jeff'), name: 'Jeff', external: true };
  const conv = await makeConv(user.id, 'Old case');
  await say(conv, 'case 198822 settled');
  await focusTurn(user, conv, { text: '' });
  assert.equal((await recapOf(user, conv)).case.number, '198822');
});

// Live, 2026-11-30: staff chats were made case chats by numbers in emails and file names
// ("Did wasl reply to us?" became Case 1667/2024/204 from a title deed's file name).
test('staff start a case chat only on purpose: their own case folder or a case agent', async () => {
  await reset();
  const staff = { id: await makeUser('Tauqeer'), name: 'Tauqeer' };
  const guessed = await makeConv(staff.id);
  assert.equal((await focusTurn(staff, guessed, { text: 'write an email to rona about case 21554/2026' })).primary, null);
  assert.equal((await focusTurn(staff, guessed, { fileNames: ['Document_C_204_2024_1667_51.pdf'] })).primary, null);

  // A case of their own case folders still counts.
  const mine = await folder(staff.id, '21554/2026', 'Madar Al Wadi', 'Isnaad');
  const own = await makeConv(staff.id);
  const f = await focusTurn(staff, own, { text: 'any news on 21554/2026?' });
  assert.equal(f.primary.number, '21554/2026');
  assert.equal(f.primary.folderId, mine);

  // So does tagging a case's agent, and other cases named then are references.
  const tagged = await makeConv(staff.id);
  assert.equal(await claimCase(staff.id, tagged, { case_number: 'E-205791', case_key: 'e205791' }), true);
  const g = await focusTurn(staff, tagged, { text: 'compare with case 198822' });
  assert.equal(g.primary.number, 'E-205791');
  assert.deepEqual(g.references.map((r) => r.number), ['198822']);
});
