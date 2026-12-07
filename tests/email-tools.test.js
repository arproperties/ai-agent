import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { connectedMailbox, EMAIL_READ_TOOLS, EMAIL_WRITE_TOOLS, statusFor, replyRecipients, replyCc } from '../server/email.js';
import { getDraft, listDrafts, decideDraft } from '../server/drafts.js';

test.after(() => closeDb());

async function mailbox(canWrite) {
  const userId = await makeUser('Sara');
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, username, password_enc, smtp_host, can_write)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, 'sara@acme.ae', 'imap.titan.email', 'sara@acme.ae', 'enc', 'smtp.titan.email', canWrite);
  return userId;
}

const names = (defs) => defs.map((t) => t.name).sort();

test('no mailbox, no tools', async () => {
  await reset();
  assert.equal(await connectedMailbox(await makeUser('Sara')), null);
});

test('a read-only mailbox is never shown a tool that could act', async () => {
  await reset();
  const m = await connectedMailbox(await mailbox(false));

  assert.equal(m.canWrite, false);
  assert.deepEqual(names(m.definitions), ['read_attachment', 'read_email', 'search_email']);
  assert.equal(await m.run({ id: 'x', name: 'send_email', input: { draft_id: 1 } }).then((r) => r.is_error), true,
    'and asking for one by name is refused, not improvised');
});

test('opting in adds exactly the six', async () => {
  await reset();
  const m = await connectedMailbox(await mailbox(true));

  assert.equal(m.canWrite, true);
  assert.deepEqual(names(m.definitions),
    ['create_draft', 'mark_read', 'mark_unread', 'move_email', 'read_attachment', 'read_email', 'reply_email', 'search_email', 'send_email']);
});

test('there is no tool that deletes', () => {
  const all = [...EMAIL_READ_TOOLS, ...EMAIL_WRITE_TOOLS].map((t) => t.name);
  assert.ok(!all.some((n) => /delete|remove|purge|expunge/i.test(n)));
});

test('every tool says what it does and takes a schema', () => {
  for (const t of [...EMAIL_READ_TOOLS, ...EMAIL_WRITE_TOOLS]) {
    assert.ok(t.description.length > 40, `${t.name} needs a real description`);
    assert.equal(t.input_schema.type, 'object', `${t.name} needs a schema`);
  }
});

test('the sending tools promise, in the description, that they do not send', () => {
  for (const name of ['create_draft', 'reply_email', 'send_email']) {
    const t = EMAIL_WRITE_TOOLS.find((x) => x.name === name);
    assert.match(t.description, /approv/i, `${name} must tell the model about the approval step`);
  }
});

test('create_draft writes a pending draft and tells the screen about it', async () => {
  await reset();
  const userId = await mailbox(true);
  const seen = [];
  const m = await connectedMailbox(userId, { agentId: null, conversationId: null, onDraft: (d) => seen.push(d) });

  const out = await m.run({ id: 'tu1', name: 'create_draft', input: { to: ['bob@example.com'], subject: 'Hi', body: 'Hello' } });

  assert.equal(out.is_error, undefined);
  assert.match(out.content, /not been sent/i);
  const [d] = await listDrafts(userId, {});
  assert.equal(d.status, 'pending');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].id, d.id);
  assert.deepEqual(seen[0].to, ['bob@example.com']);
});

test("a wrong company address is refused with the real ones, but never named to someone external", async () => {
  await reset();
  const staff = await mailbox(true);
  const out = await (await connectedMailbox(staff)).run({ id: 'a', name: 'create_draft', input: { to: ['account@ainalreempro.com'], body: 'hi' } });
  assert.match(out.content, /Did you mean accounts@ainalreempro\.com/);

  await reset();
  const ext = await mailbox(true);
  await db.prepare('UPDATE users SET external = true WHERE id = ?').run(ext);
  const theirs = await (await connectedMailbox(ext)).run({ id: 'b', name: 'create_draft', input: { to: ['account@ainalreempro.com'], body: 'hi' } });
  assert.doesNotMatch(theirs.content, /accounts@|company mailbox/);
});

test('a reply copying in a wrong company address never names the real ones to someone external', async () => {
  await reset();
  const staff = await mailbox(true);
  const out = await (await connectedMailbox(staff)).run({ id: 'a', name: 'reply_email', input: { message_id: 'x', cc: ['account@ainalreempro.com'], body: 'hi' } });
  assert.match(out.content, /Did you mean accounts@ainalreempro\.com/);

  await reset();
  const ext = await mailbox(true);
  await db.prepare('UPDATE users SET external = true WHERE id = ?').run(ext);
  const theirs = await (await connectedMailbox(ext)).run({ id: 'b', name: 'reply_email', input: { message_id: 'x', cc: ['account@ainalreempro.com'], body: 'hi' } });
  assert.doesNotMatch(theirs.content, /accounts@|company mailbox/);
});

test('writing a draft is recorded in the action log', async () => {
  await reset();
  const userId = await mailbox(true);
  const m = await connectedMailbox(userId, { agentId: null, conversationId: null });

  await m.run({ id: 'tu1', name: 'create_draft', input: { to: ['bob@example.com'], subject: 'Hi', body: 'Hello' } });

  const [d] = await listDrafts(userId, {});
  const rows = await db.prepare('SELECT * FROM email_action_log WHERE user_id = ?').all(userId);
  const row = rows.find((r) => r.action === 'draft');
  assert.ok(row, 'the spec asks for a row per action, and writing an email is one');
  assert.equal(row.draft_id, d.id);
  assert.match(row.recipients, /bob@example\.com/);
  assert.equal(row.ok, true);
});

test('a bad recipient comes back as a tool error the model can correct, not a crash', async () => {
  await reset();
  const m = await connectedMailbox(await mailbox(true));
  const out = await m.run({ id: 'tu1', name: 'create_draft', input: { to: ['not-an-address'], body: 'hi' } });

  assert.equal(out.is_error, true);
  assert.match(out.content, /not a valid email address/);
});

test('send_email cannot send a draft the user has not approved', async () => {
  await reset();
  const userId = await mailbox(true);
  const m = await connectedMailbox(userId);
  await m.run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'hi' } });
  const [d] = await listDrafts(userId, {});

  const out = await m.run({ id: 'b', name: 'send_email', input: { draft_id: d.id } });

  assert.match(out.content, /waiting for/i);
  assert.equal((await getDraft(userId, d.id)).status, 'pending', 'still pending: the tool did not move it');
});

test('send_email will not reach into someone else\'s drafts', async () => {
  await reset();
  const sara = await mailbox(true);
  const tom = await mailbox(true);
  const hers = await connectedMailbox(sara);
  await hers.run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'hi' } });
  const [d] = await listDrafts(sara, {});

  const out = await (await connectedMailbox(tom)).run({ id: 'b', name: 'send_email', input: { draft_id: d.id } });

  assert.equal(out.is_error, true);
  assert.match(out.content, /No draft/);
});

test('send_email on an already-rejected draft says so and does nothing', async () => {
  await reset();
  const userId = await mailbox(true);
  const m = await connectedMailbox(userId);
  await m.run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'hi' } });
  const [d] = await listDrafts(userId, {});
  await decideDraft(userId, d.id, false);

  const out = await m.run({ id: 'b', name: 'send_email', input: { draft_id: d.id } });
  assert.match(out.content, /rejected/);
});

test('a corrected draft withdraws the one it replaces, so only one is left to approve', async () => {
  await reset();
  const userId = await mailbox(true);
  const seen = [];
  const m = await connectedMailbox(userId, { onDraft: (d) => seen.push(d) });
  await m.run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'first' } });
  const [first] = await listDrafts(userId, {});

  const out = await m.run({ id: 'b', name: 'create_draft', input: { to: ['bob@example.com'], body: 'second', replaces: first.id } });

  assert.match(out.content, /withdrawn/);
  assert.equal((await getDraft(userId, first.id)).status, 'rejected');
  assert.deepEqual((await listDrafts(userId, { status: 'pending' })).map((d) => d.body), ['second']);
  assert.equal(seen.at(-1).id, first.id); // the old card turns to Rejected on screen
  assert.equal(seen.at(-1).status, 'rejected');
});

test('a corrected reply written as a new draft stays in the same thread', async () => {
  await reset();
  const userId = await mailbox(true);
  const { createDraft } = await import('../server/drafts.js');
  // The first reply, threaded onto Alex's email.
  const first = await createDraft(userId, {
    to: ['alex@snp.ae'], subject: 'Re: Software Related Additional Requirements', body: 'first',
    inReplyTo: '<orig@snp.ae>', refs: '<orig@snp.ae>', replyToId: 'INBOX:7',
  });
  const m = await connectedMailbox(userId);
  // The agent fixes the Cc with create_draft and forgets the "Re:" and the thread.
  await m.run({ id: 'b', name: 'create_draft', input: {
    to: ['alex@snp.ae'], cc: ['peesto@snp.ae'], subject: 'Software Related Additional Requirements', body: 'second', replaces: first.id,
  } });

  const [now] = await listDrafts(userId, { status: 'pending' });
  assert.equal(now.body, 'second');
  assert.equal(now.in_reply_to, '<orig@snp.ae>');
  assert.equal(now.refs, '<orig@snp.ae>');
  assert.equal(now.reply_to_id, 'INBOX:7');
  assert.equal(now.subject, 'Re: Software Related Additional Requirements');
});

test('a corrected draft with a subject of its own is a new email, not the old reply', async () => {
  await reset();
  const userId = await mailbox(true);
  const { createDraft } = await import('../server/drafts.js');
  // The bad draft, threaded onto an unrelated case email.
  const first = await createDraft(userId, {
    to: ['bob@acme.ae'], subject: 'Re: Fw: Fw: an older matter', body: 'first',
    inReplyTo: '<case@acme.ae>', refs: '<case@acme.ae>', replyToId: 'INBOX:1217',
  });
  const m = await connectedMailbox(userId);
  await m.run({ id: 'b', name: 'create_draft', input: {
    to: ['bob@acme.ae'], subject: 'A new letter', body: 'second', replaces: first.id,
  } });

  const [now] = await listDrafts(userId, { status: 'pending' });
  assert.equal(now.subject, 'A new letter');
  assert.equal(now.in_reply_to, null);
  assert.equal(now.reply_to_id, null);
});

test('a draft number passed as an email id is refused, not threaded onto that email', async () => {
  await reset();
  const userId = await mailbox(true);
  const conv = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(userId, 't');
  const m = await connectedMailbox(userId, { conversationId: conv.id });
  await m.run({ id: 'a', name: 'create_draft', input: { to: ['bob@acme.ae'], subject: 'A new letter', body: 'first' } });
  const [d] = await listDrafts(userId, {});

  const out = await m.run({ id: 'b', name: 'reply_email', input: { message_id: `INBOX:${d.id}`, body: 'second' } });
  assert.match(out.content, /is not an email/);
  const out2 = await m.run({ id: 'c', name: 'create_draft', input: { to: ['bob@acme.ae'], body: 'x', in_reply_to: `INBOX:${d.id}` } });
  assert.match(out2.content, /is not an email/);
  assert.equal((await listDrafts(userId, {})).length, 1);
});

test('a draft the user already decided on is not taken back', async () => {
  await reset();
  const userId = await mailbox(true);
  const m = await connectedMailbox(userId);
  await m.run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'first' } });
  const [first] = await listDrafts(userId, {});
  await decideDraft(userId, first.id, true);

  const out = await m.run({ id: 'b', name: 'create_draft', input: { to: ['bob@example.com'], body: 'second', replaces: first.id } });

  assert.match(out.content, /not withdrawn/);
  assert.equal((await getDraft(userId, first.id)).status, 'approved');
});

test('one person cannot withdraw another\'s draft', async () => {
  await reset();
  const sara = await mailbox(true);
  const tom = await mailbox(true);
  await (await connectedMailbox(sara)).run({ id: 'a', name: 'create_draft', input: { to: ['bob@example.com'], body: 'hi' } });
  const [hers] = await listDrafts(sara, {});

  await (await connectedMailbox(tom)).run({ id: 'b', name: 'create_draft', input: { to: ['bob@example.com'], body: 'x', replaces: hers.id } });

  assert.equal((await getDraft(sara, hers.id)).status, 'pending');
});

test('the status line names the tool in the user\'s words', () => {
  assert.match(statusFor('create_draft', {}), /draft/i);
  assert.match(statusFor('reply_email', {}), /repl/i);
  assert.match(statusFor('move_email', { folder: 'Clients' }), /Clients/);
  assert.match(statusFor('mark_read', {}), /read/i);
  assert.match(statusFor('search_email', { query: 'invoice' }), /invoice/);
  assert.equal(typeof statusFor('read_email', {}), 'string');
});

test('a reply drops your own address, whatever case the header used', () => {
  assert.deepEqual(
    replyRecipients({ from: ['Sara@ACME.ae', 'bob@example.com'], to: [] }, 'sara@acme.ae'),
    ['bob@example.com'],
  );
});

test('replying to something you sent goes to the people you sent it to', () => {
  assert.deepEqual(
    replyRecipients({ from: ['sara@acme.ae'], to: ['bob@example.com', 'jo@example.com'] }, 'sara@acme.ae'),
    ['bob@example.com', 'jo@example.com'],
    'never back to yourself',
  );
});

test('a reply with nobody left to write to comes back empty, not addressed to you', () => {
  assert.deepEqual(replyRecipients({ from: ['sara@acme.ae'], to: ['SARA@acme.ae'] }, 'sara@acme.ae'), []);
});

test('a recipient listed twice is written to once', () => {
  assert.deepEqual(
    replyRecipients({ from: ['bob@example.com', 'BOB@example.com'], to: [] }, 'sara@acme.ae'),
    ['bob@example.com'],
  );
});

test('a reply keeps everyone who was copied in, like Reply All', () => {
  // Alex wrote to Francis, Cc Peesto and Taqueer: the reply must not drop the two of them.
  const o = { from: ['alex@snp.ae'], to: ['francis@reem.ae'], cc: ['Peesto@snp.ae', 'taqueer@madar.com'] };
  const to = replyRecipients(o, 'francis@reem.ae');
  assert.deepEqual(to, ['alex@snp.ae']);
  assert.deepEqual(replyCc(o, 'francis@reem.ae', to), ['peesto@snp.ae', 'taqueer@madar.com']);
});

test('reply Cc never repeats yourself or the To, and adds extra people once', () => {
  const o = { from: ['alex@snp.ae'], to: ['francis@reem.ae', 'jo@snp.ae'], cc: ['ALEX@snp.ae', 'jo@snp.ae'] };
  assert.deepEqual(
    replyCc(o, 'Francis@reem.ae', ['alex@snp.ae'], ['rona@reem.ae', 'JO@snp.ae']),
    ['jo@snp.ae', 'rona@reem.ae'],
  );
});

test('a sender-only reply copies in nobody but the extra people', () => {
  const o = { from: ['alex@snp.ae'], to: ['francis@reem.ae'], cc: ['peesto@snp.ae'] };
  assert.deepEqual(replyCc(o, 'francis@reem.ae', ['alex@snp.ae'], ['rona@reem.ae'], { all: false }), ['rona@reem.ae']);
});

test('an Outlook mailbox is never given the write tools', async () => {
  await reset();
  const userId = await makeUser('Sara');
  await db.prepare(`INSERT INTO outlook_accounts (user_id, email, refresh_token) VALUES (?, ?, ?)`)
    .run(userId, 'sara@outlook.com', 'refresh-token');

  const m = await connectedMailbox(userId);

  assert.equal(m.canWrite, false, 'sending through Graph is a separate integration that does not exist');
  assert.deepEqual(m.definitions.map((t) => t.name).sort(), ['read_attachment', 'read_email', 'search_email']);
});
