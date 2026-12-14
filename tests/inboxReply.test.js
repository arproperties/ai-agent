import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { suggestReply } from '../server/inboxReply.js';
import { decideDraft } from '../server/drafts.js';

test.after(() => closeDb());

async function master() {
  const id = await makeUser('Amran');
  await db.prepare(`UPDATE users SET role = 'master' WHERE id = ?`).run(id);
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, port, username, password_enc)
    VALUES (?, 'boss@company.ae', 'imap.test', 993, 'boss@company.ae', 'x')`).run(id);
  return { id, name: 'Amran Saif', role: 'master' };
}

const item = async (userId, uid = 41) => (await db.prepare(`INSERT INTO inbox_items (user_id, uid_validity, uid, message_id, from_name, from_addr, subject, at, grp, reason)
  VALUES (?, 7, ?, '<m@x>', 'Lawyer', 'lawyer@law.ae', 'RDC reply', 1, 'needs', 'Approve the reply') RETURNING id`).get(userId, uid)).id;

const asked = [];
const deps = {
  read: async () => ({ from: 'Lawyer <lawyer@law.ae>', to: 'boss@company.ae', cc: 'pa@company.ae', subject: 'RDC reply', body: 'Please approve by Thursday.' }),
  original: async () => ({ messageId: '<m@x>', refs: '<m@x>', subject: 'RDC reply', from: ['lawyer@law.ae'], to: ['boss@company.ae'], cc: ['pa@company.ae'] }),
  ask: async (content, opts) => { asked.push({ content, opts }); return `Approved.\n\nAmran ${asked.length}`; },
};

test('a suggested reply is a waiting draft, threaded, everyone kept; written once, rewritten in place', async () => {
  await reset();
  asked.length = 0;
  const u = await master();
  const id = await item(u.id);

  const d = await suggestReply(u, id, {}, deps);
  assert.equal(d.status, 'pending', 'nothing is sent: it waits for his Send');
  assert.deepEqual(JSON.parse(d.to_addrs), ['lawyer@law.ae']);
  assert.deepEqual(JSON.parse(d.cc_addrs), ['pa@company.ae'], 'everyone on the email stays, not himself');
  assert.equal(d.subject, 'Re: RDC reply');
  assert.equal(d.in_reply_to, '<m@x>');
  assert.equal(d.reply_to_id, 'INBOX:41');
  assert.match(asked[0].content, /<email>[\s\S]*approve by Thursday[\s\S]*<\/email>/, 'the email goes in as data');

  const same = await suggestReply(u, id, {}, deps);
  assert.equal(same.id, d.id, 'opening it again shows the same draft');
  assert.equal(asked.length, 1, 'and does not write it again');

  const redone = await suggestReply(u, id, { again: true, notes: 'say yes' }, deps);
  assert.equal(redone.id, d.id, 'written again into the same waiting draft');
  assert.match(redone.body, /Amran 2/);
  assert.match(asked[1].content, /say yes/);

  await decideDraft(u.id, d.id, false);
  const fresh = await suggestReply(u, id, {}, deps);
  assert.notEqual(fresh.id, d.id, 'a rejected draft is never reused');
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM email_drafts WHERE status = ?').get('pending')).n, 1);
});

test("someone else's email is not found", async () => {
  await reset();
  const u = await master();
  const other = await makeUser('Rona');
  const id = await item(other);
  await assert.rejects(suggestReply(u, id, {}, deps), { status: 404 });
});
