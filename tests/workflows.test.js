import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, db, closeDb } from './helpers/db.js';
import {
  createWorkflow, getWorkflow, listWorkflows, updateWorkflow, deleteWorkflow, addStep, updateStep, deleteStep, orderSteps,
  addFile, removeFile, addAccount, removeAccount, listAccounts, sendEmail, sentByHand, talk, answerTalk, undoTalk, writeEmail, readFile, passages, renameChat, deleteChat, saveMemory, removeMemory, dueFor, nudge, AI_LIMIT_USD,
} from '../server/workflows.js';
import { encrypt } from '../server/secrets.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.beforeEach(() => reset());
test.after(() => closeDb());

const person = async (name, { module = true, role = 'user' } = {}) => {
  const id = await makeUser(name);
  await db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  if (module) await db.prepare(`INSERT INTO module_access (user_id, module) VALUES (?, 'workflows')`).run(id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
};
const model = (reply) => {
  const seen = [];
  return { seen, messages: { create: async (req) => { seen.push(req); return { content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }] }; } } };
};
const noLogin = { login: async () => {} };
const mainMailbox = (userId, canWrite = true) => db.prepare(`INSERT INTO imap_accounts (user_id, email, host, port, username, password_enc, smtp_host, smtp_port, smtp_secure, can_write)
  VALUES (?, 'me@company.example', 'imap.company.example', 993, 'me', ?, 'smtp.company.example', 465, true, ?)`).run(userId, encrypt('company-pass'), canWrite);
const notFound = { status: 404 };

test('a goal becomes steps, with what is already done ticked', async () => {
  const u = await person('Ann');
  const ai = model({ title: 'Leaving my flat', steps: [{ title: 'Send the notice', note: '', done: true }, { title: 'Clear the water bill', note: 'Check the final amount' }] });
  const w = await createWorkflow(u.id, { goal: 'I am not renewing my flat', due_date: '2027-01-31', suggest: true }, { ai });
  assert.equal(w.title, 'Leaving my flat');
  assert.deepEqual(w.steps.map((s) => [s.title, s.status]), [['Send the notice', 'done'], ['Clear the water bill', 'todo']]);
  assert.equal(w.warning, null);
});

test('no AI call unless asked, and a failing or used-up AI never loses the goal', async () => {
  const u = await person('Ann');
  const ai = model({});
  assert.equal((await createWorkflow(u.id, { goal: 'Renew my car' }, { ai })).title, 'Renew my car');
  assert.equal(ai.seen.length, 0);

  const broken = await createWorkflow(u.id, { goal: 'Renew my car', suggest: true }, { ai: model('sorry, no') });
  assert.equal(broken.steps.length, 0);
  assert.match(broken.warning, /Add your own/);

  await db.prepare(`INSERT INTO ai_costs (user_id, job, provider, model, usd, at) VALUES (?, 'workflows', 'anthropic', 'x', ?, extract(epoch from now())::bigint)`).run(u.id, AI_LIMIT_USD);
  const over = await createWorkflow(u.id, { goal: 'Renew my car', suggest: true }, { ai });
  assert.equal(ai.seen.length, 0, 'the limit stops the call itself');
  assert.match(over.warning, /limit/);
  await assert.rejects(talk(u, over.id, 'what next?', [], { ai }), { status: 429 });
  assert.equal((await addStep(u.id, over.id, { title: 'Book the test' })).steps.length, 1, 'the rest still works');
});

test('nobody else reaches a workflow, the master included', async () => {
  const u = await person('Ann');
  const boss = await person('Boss', { role: 'master' });
  let w = await createWorkflow(u.id, { goal: 'Private thing' });
  w = await addStep(u.id, w.id, { title: 'One' });
  const step = w.steps[0].id;
  w = await addFile(u.id, w.id, step, { name: 'a.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  assert.deepEqual(await listWorkflows(boss.id), []);
  for (const go of [
    () => getWorkflow(boss.id, w.id), () => updateWorkflow(boss.id, w.id, { title: 'x' }), () => deleteWorkflow(boss.id, w.id),
    () => addStep(boss.id, w.id, { title: 'x' }), () => updateStep(boss.id, w.id, step, { status: 'done' }), () => deleteStep(boss.id, w.id, step),
    () => orderSteps(boss.id, w.id, [step]), () => removeFile(boss.id, w.id, w.steps[0].files[0].id),
    () => writeEmail(boss, w.id, step, '', { ai: model({}) }), () => sendEmail(boss, w.id, { to: 'a@b.ae', subject: 's', body: 'b', from_account_id: null }),
  ]) await assert.rejects(go, notFound);
  // Nor one person's step through another's workflow.
  const mine = await createWorkflow(boss.id, { goal: 'Boss thing' });
  await assert.rejects(updateStep(boss.id, mine.id, step, { status: 'done' }), notFound);
  await deleteWorkflow(u.id, w.id);
});

test('steps in any order: done, skipped, waiting, back again, moved', async () => {
  const u = await person('Ann');
  let w = await createWorkflow(u.id, { goal: 'Move out' });
  for (const t of ['A', 'B', 'C']) w = await addStep(u.id, w.id, { title: t });
  const [a, b, c] = w.steps.map((s) => s.id);
  await updateStep(u.id, w.id, c, { status: 'done' });
  await updateStep(u.id, w.id, b, { status: 'skipped' });
  w = await updateStep(u.id, w.id, a, { status: 'waiting' });
  assert.ok(w.steps[0].waiting_since);
  w = await updateStep(u.id, w.id, a, { status: 'todo', notes: 'called them' });
  assert.equal(w.steps[0].waiting_since, null);
  assert.deepEqual((await orderSteps(u.id, w.id, [c, a])).steps.map((s) => s.id), [c, a, b]);
  const [l] = await listWorkflows(u.id);
  assert.deepEqual([l.steps, l.done], [2, 1], 'a skipped step is not counted');
  assert.equal((await updateWorkflow(u.id, w.id, { status: 'done' })).status, 'done');
  assert.equal((await updateWorkflow(u.id, w.id, { status: 'open' })).finished_at, null);
  await assert.rejects(updateStep(u.id, w.id, a, { due_date: '2026-02-31' }), { status: 400 });
});

test('a mailbox added here is its own: Email is untouched, and one in use cannot be removed', async () => {
  const u = await person('Ann');
  const other = await person('Bob');
  await mainMailbox(u.id);
  const before = await db.prepare('SELECT * FROM imap_accounts WHERE user_id = ?').get(u.id);
  let used;
  const accounts = await addAccount(u.id, { email: 'Ann@gmail.com', password: 'abcd efgh ijkl mnop', host: 'imap.gmail.com' }, { login: async (acc, p) => { used = [acc.smtp_host, p]; } });
  assert.deepEqual(used, ['smtp.gmail.com', 'abcdefghijklmnop']);
  assert.deepEqual(accounts.map((a) => [a.email, a.main]), [['me@company.example', true], ['ann@gmail.com', false]]);
  assert.ok(!JSON.stringify(accounts).includes('password'));
  assert.deepEqual(await db.prepare('SELECT * FROM imap_accounts WHERE user_id = ?').get(u.id), before);

  const gmail = accounts[1].id;
  await assert.rejects(createWorkflow(other.id, { goal: 'Use hers', from_account_id: gmail }), notFound);
  const w = await createWorkflow(u.id, { goal: 'Leave the flat', from_account_id: gmail });
  await assert.rejects(removeAccount(u.id, gmail), { status: 409 });
  await assert.rejects(removeAccount(other.id, gmail), notFound);
  await updateWorkflow(u.id, w.id, { status: 'done' });
  assert.equal((await removeAccount(u.id, gmail)).length, 1);
});

test('a wrong password keeps nothing', async () => {
  const u = await person('Ann');
  await assert.rejects(addAccount(u.id, { email: 'a@gmail.com', password: 'x', host: 'imap.gmail.com' }, { login: async () => { throw new Error('Wrong'); } }), /Wrong/);
  assert.deepEqual(await listAccounts(u.id), []);
});

test('an email goes from the chosen mailbox, and the step then waits', async () => {
  const u = await person('Ann');
  await mainMailbox(u.id, false);
  const gmail = (await addAccount(u.id, { email: 'ann@gmail.com', password: 'secret', host: 'imap.gmail.com' }, noLogin))[1].id;
  let w = await createWorkflow(u.id, { goal: 'Leave the flat', from_account_id: gmail });
  w = await addStep(u.id, w.id, { title: 'Send the notice' });
  const step = w.steps[0].id;
  w = await addFile(u.id, w.id, step, { name: 'notice.pdf', mime: 'application/pdf', buffer: Buffer.from('PDFDATA') });
  const sent = [];
  const opts = { send: async (acc, password, m) => sent.push({ acc: acc.email, password, raw: m.raw.toString(), to: m.envelope.to }), file: async () => {} };
  const mail = { step_id: step, to: 'office@lease.example; b@lease.example', subject: 'Not renewing', body: 'Hello', file_ids: [w.steps[0].files[0].id] };

  await assert.rejects(sendEmail(u, w.id, mail, opts), /which email/);
  await assert.rejects(sendEmail(u, w.id, { ...mail, from_account_id: null }, opts), /Sending is off/);
  await assert.rejects(sendEmail(u, w.id, { ...mail, from_account_id: gmail, to: 'nonsense' }, opts), /not an email/);
  assert.equal(sent.length, 0);

  w = await sendEmail(u, w.id, { ...mail, from_account_id: gmail }, opts);
  assert.deepEqual([sent[0].acc, sent[0].password, sent[0].to], ['ann@gmail.com', 'secret', ['office@lease.example', 'b@lease.example']]);
  assert.match(sent[0].raw, /From: .*ann@gmail\.com/);
  assert.match(sent[0].raw, /notice\.pdf/);
  assert.ok(sent[0].raw.includes(Buffer.from('PDFDATA').toString('base64')));
  assert.equal(w.steps[0].status, 'waiting');
  assert.equal(w.events.find((e) => e.kind === 'email').data.from, 'ann@gmail.com');

  // One that did not go is said, and changes nothing.
  await updateStep(u.id, w.id, step, { status: 'todo' });
  await assert.rejects(sendEmail(u, w.id, { ...mail, from_account_id: gmail }, { send: async () => { throw Object.assign(new Error('no'), { code: 'EAUTH' }); } }), { status: 502 });
  w = await getWorkflow(u.id, w.id);
  assert.equal(w.steps[0].status, 'todo');
  assert.equal(w.events.filter((e) => e.kind === 'email').length, 1);
});

test('an email copied and sent by hand is kept, and the step waits', async () => {
  const u = await person('Ann');
  const other = await person('Bob');
  let w = await addStep(u.id, (await createWorkflow(u.id, { goal: 'Leave the flat' })).id, { title: 'Send the notice' });
  const mail = { step_id: w.steps[0].id, subject: 'Not renewing', body: 'Hello' };
  await assert.rejects(sentByHand(other.id, w.id, mail), notFound);
  await assert.rejects(sentByHand(u.id, w.id, { ...mail, body: ' ' }), { status: 400 });
  w = await sentByHand(u.id, w.id, mail); // no mailbox connected, and no To needed
  assert.equal(w.steps[0].status, 'waiting');
  const e = w.events.find((x) => x.kind === 'email');
  assert.deepEqual([e.data.by_hand, e.data.body, e.data.to], [true, 'Hello', []]);
});

const said = (...actions) => model({ reply: 'Done.', actions });
const flat = async (u, ...titles) => {
  let w = await createWorkflow(u.id, { goal: 'Leave the flat' });
  for (const title of titles) w = await addStep(u.id, w.id, { title });
  return w;
};

test('talking: what happened updates the steps, and Undo puts all of it back', async () => {
  const u = await person('Ann');
  const first = await flat(u, 'Send the notice', 'Clear the water bill', 'Return the keys');
  const ai = said({ do: 'change', step: 1, status: 'waiting', add_note: 'Sent 20 Dec, 6:34 PM' },
    { do: 'add', title: 'Book the movers', due_date: '2027-01-20', after: 1 }, { do: 'move', step: 3, after: 0 }, { do: 'workflow', due_date: '2027-01-25' }, { do: 'file', step: 1 });
  const w = await talk(u, first.id, 'I sent the notice', [{ name: 'proof.png', mime: 'image/png', buffer: Buffer.from('png') }], { ai, read: async () => {} });
  assert.deepEqual(w.steps.map((s) => [s.title, s.status, s.notes, s.due_date]), [
    ['Return the keys', 'todo', '', null], ['Send the notice', 'waiting', 'Sent 20 Dec, 6:34 PM', null], ['Book the movers', 'todo', '', '2027-01-20'], ['Clear the water bill', 'todo', '', null]]);
  assert.deepEqual([w.due_date, w.steps[1].files.length, w.files.length], ['2027-01-25', 1, 1]);
  const t = w.talk[0];
  assert.deepEqual(t.changes, ['Waiting for someone: Send the notice', 'Note saved: Send the notice', 'Added: Book the movers, by 20 Jan 2027', 'File added: proof.png, on Send the notice', 'Finish by 25 Jan 2027', 'Order changed']);
  assert.equal(ai.seen[0].messages[0].content[0].type, 'image', 'it looks at the picture');

  const back = await undoTalk(u.id, w.id, t.id);
  assert.deepEqual(back.steps, first.steps);
  assert.equal(back.files.length, 0);
  assert.equal(back.due_date, null);
  assert.deepEqual([back.talk[0].undone, back.talk[0].can_undo], [true, false]);
  await assert.rejects(undoTalk(u.id, w.id, t.id), { status: 409 });
});

test('talking: Undo never wipes out something changed since', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'Send the notice');
  w = await talk(u, w.id, 'sent', [], { ai: said({ do: 'change', step: 1, status: 'waiting' }) });
  await updateStep(u.id, w.id, w.steps[0].id, { notes: 'They called' });
  await assert.rejects(undoTalk(u.id, w.id, w.talk[0].id), { status: 409 });
  assert.equal((await getWorkflow(u.id, w.id)).steps[0].notes, 'They called');
});

test('talking: removing and finishing wait for a yes, tapped or said', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'One', 'Two', 'Three');
  w = await talk(u, w.id, 'remove two', [], { ai: said({ do: 'remove', step: 2 }) });
  assert.equal(w.steps.length, 3);
  w = await answerTalk(u.id, w.id, w.talk[0].id, false);
  assert.deepEqual([w.steps.length, w.talk[0].ask], [3, null]);
  w = await answerTalk(u.id, w.id, w.talk[0].id, true);
  assert.equal(w.steps.length, 3, 'a question already answered does nothing');

  w = await talk(u, w.id, 'yes', [], { ai: said({ do: 'yes' }) });
  assert.equal(w.steps.length, 3, 'nor does a yes to nothing');
  w = await talk(u, w.id, 'remove two', [], { ai: said({ do: 'remove', step: 2 }) });
  w = await talk(u, w.id, 'yes', [], { ai: said({ do: 'yes' }) });
  assert.deepEqual(w.steps.map((s) => s.title), ['One', 'Three']);
  assert.deepEqual(w.talk.at(-1).changes, ['Removed: Two']);

  // The model answering a yes with the same request again does it, and does not ask twice.
  w = await talk(u, w.id, 'remove three', [], { ai: said({ do: 'remove', step: 2 }) });
  w = await talk(u, w.id, 'yes remove it', [], { ai: said({ do: 'remove', step: 2 }) });
  assert.deepEqual([w.steps.map((s) => s.title), w.talk.at(-1).ask], [['One'], null]);

  w = await talk(u, w.id, 'all finished', [], { ai: said({ do: 'finish' }) });
  assert.equal(w.status, 'open');
  w = await answerTalk(u.id, w.id, w.talk.at(-1).id, true);
  assert.equal(w.status, 'done');
  await assert.rejects(talk(u, w.id, 'hello', [], { ai: said() }), { status: 400 });
});

test('talking: what could not be done is said, and files without a step are not lost', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'One');
  w = await talk(u, w.id, 'nine is done', [], { ai: said({ do: 'change', step: 9, status: 'done' }) });
  assert.match(w.talk[0].reply, /could not tell which step/);
  assert.ok(!w.talk[0].reply.includes('Done.'));
  assert.equal(w.talk[0].can_undo, false);
  w = await talk(u, w.id, '', [{ name: 'a.pdf', mime: 'application/pdf', buffer: Buffer.from('x') }], { ai: model({ reply: 'Which step is it for?', actions: [] }), read: async () => {} });
  assert.deepEqual([w.files.length, w.steps[0].files.length, w.talk[1].said], [1, 0, '(a.pdf)'], 'kept on the workflow, on no step');
  await assert.rejects(talk(u, w.id, 'x', [{ name: 'b.txt', mime: 'text/plain', buffer: Buffer.from('b') }], { ai: model('not json') }), /Nothing was changed/);
  const after = await getWorkflow(u.id, w.id);
  assert.deepEqual([after.talk.length, after.files.length], [2, 1], 'a failure keeps no half: the file goes too');
});

test('talking: an email is only a draft, and nobody else gets in', async () => {
  const u = await person('Ann');
  const boss = await person('Boss', { role: 'master' });
  let w = await flat(u, 'Send the notice');
  const replies = [{ reply: 'Here is a draft.', actions: [{ do: 'email', step: 1, wish: 'a reminder' }] }, { subject: 'Reminder', body: 'Hello' }];
  const ai = { messages: { create: async () => ({ content: [{ type: 'text', text: JSON.stringify(replies.shift()) }] }) } };
  w = await talk(u, w.id, 'write them a reminder', [], { ai });
  assert.deepEqual(w.talk[0].draft, { step_id: w.steps[0].id, subject: 'Reminder', body: 'Hello' });
  assert.equal(w.steps[0].status, 'todo');
  assert.equal(w.events.filter((e) => e.kind === 'email').length, 0);
  await assert.rejects(talk(boss, w.id, 'hi', [], { ai: said() }), notFound);
  await assert.rejects(undoTalk(boss.id, w.id, w.talk[0].id), notFound);
  await assert.rejects(answerTalk(boss.id, w.id, w.talk[0].id, true), notFound);
});

test('a spoken goal: its date and a step already waiting are understood', async () => {
  const u = await person('Ann');
  const ai = model({ title: 'Leave the flat', due_date: '2027-01-25', steps: [{ title: 'Send the notice', waiting: true }] });
  const w = await createWorkflow(u.id, { goal: 'leave by 25 January, notice is sent', suggest: true }, { ai });
  assert.deepEqual([w.due_date, w.steps[0].status, !!w.steps[0].waiting_since], ['2027-01-25', 'waiting', true]);
});

test('chats: many in one workflow, each with its own words, sharing steps, memory and files', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'Send the notice');
  const ai = model({ reply: 'Noted.', title: 'Notice to the office', actions: [{ do: 'remember', text: 'The leasing office is Al Noor, contact Sara.' }] });
  w = await talk(u, w.id, 'The office is Al Noor, Sara is my contact', [], { ai, chat: 'new' });
  const first = w.chat_id;
  assert.deepEqual([w.chats.map((c) => c.title), w.memory.map((m) => m.text)], [['Notice to the office'], ['The leasing office is Al Noor, contact Sara.']]);
  assert.deepEqual(w.talk[0].changes, ['Remembered: The leasing office is Al Noor, contact Sara.']);

  const other = model({ reply: 'Sara at Al Noor.', title: 'Deposit', actions: [] });
  w = await talk(u, w.id, 'who do I ask about the deposit?', [], { ai: other, chat: 'new' });
  assert.notEqual(w.chat_id, first);
  assert.deepEqual(w.talk.map((t) => t.said), ['who do I ask about the deposit?'], 'its own words only');
  const prompt = other.seen[0].messages[0].content.at(-1).text;
  assert.match(prompt, /Al Noor, contact Sara/, 'the memory reaches every chat');
  assert.match(prompt, /Other chats in this workflow: Notice to the office/);
  assert.ok(!prompt.includes('Sara is my contact'), 'but not the other chat itself');
  assert.equal((await getWorkflow(u.id, w.id, { chat: first })).talk.length, 1);
  assert.equal((await getWorkflow(u.id, w.id)).chat_id, w.chat_id, 'the latest chat opens');

  w = await renameChat(u.id, w.id, first, 'Notice');
  w = await deleteChat(u.id, w.id, first);
  assert.deepEqual([w.chats.length, w.memory.length], [1, 1], 'deleting a chat keeps what it saved');
  const boss = await person('Boss', { role: 'master' });
  await assert.rejects(getWorkflow(boss.id, w.id, { chat: w.chat_id }), notFound);
  await assert.rejects(talk(u, w.id, 'x', [], { ai: other, chat: first }), notFound);
  await assert.rejects(deleteChat(boss.id, w.id, w.chat_id), notFound);
  await assert.rejects(saveMemory(boss.id, w.id, null, 'x'), notFound);
});

test('memory: corrected and forgotten by talk, edited by hand, and Undo brings it back', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'One');
  w = await saveMemory(u.id, w.id, null, 'Rent is 50,000');
  w = await saveMemory(u.id, w.id, null, 'Unit 904');
  w = await talk(u, w.id, 'rent is 55,000 and forget the unit', [], { ai: said({ do: 'remember', text: 'Rent is 55,000', replaces: 1 }, { do: 'forget', memory: 2 }) });
  assert.deepEqual(w.memory.map((m) => m.text), ['Rent is 55,000']);
  assert.deepEqual(w.talk.at(-1).changes, ['Remembered: Rent is 55,000', 'Forgotten: Unit 904']);
  w = await undoTalk(u.id, w.id, w.talk.at(-1).id);
  assert.deepEqual(w.memory.map((m) => m.text), ['Rent is 50,000', 'Unit 904']);
  w = await saveMemory(u.id, w.id, w.memory[0].id, 'Rent is 52,000');
  w = await removeMemory(u.id, w.id, w.memory[1].id);
  assert.deepEqual(w.memory.map((m) => m.text), ['Rent is 52,000']);
});

test('files: read once, then any chat answers from their words', async () => {
  const u = await person('Ann');
  let w = await flat(u, 'One');
  const contract = `TENANCY CONTRACT\n${'Ordinary words here. '.repeat(1500)}\nThe deposit is refunded within 30 days of handover.\n${'More words. '.repeat(1500)}`;
  w = await addFile(u.id, w.id, null, { name: 'contract.txt', mime: 'text/plain', buffer: Buffer.from(contract) });
  assert.equal(w.files[0].state, 'reading');
  await readFile(u.id, w.files[0].id);
  w = await getWorkflow(u.id, w.id);
  assert.equal(w.files[0].state, 'read');

  // Too long to show whole: the model asks to read it and is asked again with the part that matters.
  const replies = [{ reply: '', actions: [{ do: 'read', files: [1], looking_for: 'deposit refund' }] }, { reply: '30 days after handover, says contract.txt.', actions: [] }];
  const seen = [];
  const ai = { messages: { create: async (req) => { seen.push(req); return { content: [{ type: 'text', text: JSON.stringify(replies.shift()) }] }; } } };
  w = await talk(u, w.id, 'when do I get the deposit back?', [], { ai });
  assert.equal(seen.length, 2);
  assert.ok(!seen[0].messages[0].content.at(-1).text.includes('refunded within 30 days'));
  assert.match(seen[1].messages[0].content.at(-1).text, /<file number="1" name="contract.txt">[\s\S]*refunded within 30 days/);
  assert.equal(w.talk.at(-1).reply, '30 days after handover, says contract.txt.');

  // A file just attached is read before the answer, and shown whole.
  const ai2 = model({ reply: 'ok', actions: [] });
  w = await talk(u, w.id, 'here is the receipt', [{ name: 'receipt.txt', mime: 'text/plain', buffer: Buffer.from('SEWA receipt 340 AED') }], { ai: ai2 });
  assert.match(ai2.seen[0].messages[0].content.at(-1).text, /SEWA receipt 340 AED/);
  assert.equal(w.files[1].state, 'read');
  assert.equal(passages('abc', 'x', 10), 'abc');
});

test('a new workflow starts with a first chat that says what was made', async () => {
  const u = await person('Ann');
  const w = await createWorkflow(u.id, { goal: 'leave my flat', suggest: true }, { ai: model({ title: 'Leave', steps: [{ title: 'A' }, { title: 'B' }] }) });
  assert.deepEqual([w.chats.length, w.talk[0].said], [1, 'leave my flat']);
  assert.match(w.talk[0].reply, /2 steps/);
});

test('the morning buzz: once a day, after nine, only when something is due', async () => {
  const u = await person('Ann');
  const off = await person('Bob', { module: false });
  const at = (local) => Date.parse(`${local}:00+04:00`);
  const sent = [];
  const pusher = async (to, m) => { sent.push({ to, ...m }); };
  let w = await createWorkflow(u.id, { goal: 'Leave the flat' });
  w = await addStep(u.id, w.id, { title: 'Pay the bill', due_date: '2026-12-22' });
  const theirs = await createWorkflow(off.id, { goal: 'Theirs', due_date: '2026-12-22' });
  assert.ok(theirs.id);

  assert.equal(await nudge({ now: at('2026-12-20T10:00'), pusher }), 0, 'nothing due');
  assert.equal(await nudge({ now: at('2026-12-21T08:00'), pusher }), 0, 'too early');
  assert.equal(await nudge({ now: at('2026-12-21T09:05'), pusher }), 1);
  assert.equal(await nudge({ now: at('2026-12-21T11:00'), pusher }), 0, 'once a day');
  assert.deepEqual(sent.map((s) => [s.to, s.body, s.url]), [[[u.id], 'Tomorrow: Pay the bill', `/?workflows=${w.id}`]]);

  // Waiting on someone: the fifth day, not the fourth.
  await updateStep(u.id, w.id, w.steps[0].id, { status: 'waiting', due_date: null });
  await db.prepare('UPDATE workflow_steps SET waiting_since = ? WHERE id = ?').run(at('2026-12-21T12:00') / 1000, w.steps[0].id);
  assert.deepEqual(await dueFor(u.id, at('2026-12-25T09:00')), []);
  assert.equal((await dueFor(u.id, at('2026-12-26T09:00')))[0].text, 'No news for 5 days: Pay the bill');
  // A finished workflow is quiet.
  await updateWorkflow(u.id, w.id, { status: 'done' });
  assert.deepEqual(await dueFor(u.id, at('2026-12-26T09:00')), []);
});
