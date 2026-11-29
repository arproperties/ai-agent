import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { createDraft, decideDraft, getDraft, draftOut } from '../server/drafts.js';
import { deliver } from '../server/outbox.js';
import { keepFiles, discard, sweepLinks, fileLinkRoutes, MAX_TOTAL } from '../server/draftFiles.js';
import { encrypt } from '../server/secrets.js';

// A file too big for an email goes out as a download link in it instead of failing the draft.

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
test.after(() => closeDb());

async function mailbox() {
  const userId = await makeUser('Sara');
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, username, password_enc, smtp_host, smtp_port, smtp_secure, can_write)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, 'sara@acme.ae', 'imap.titan.email', 'sara@acme.ae', encrypt('hunter2'), 'smtp.titan.email', 465, true, true);
  return userId;
}

const file = (name, bytes) => ({ name, mimetype: 'application/zip', buffer: Buffer.alloc(bytes, 1) });
const spy = () => {
  const sent = [];
  return { sent, send: async (acc, pw, built) => sent.push(built.raw.toString().replace(/=\r?\n/g, '')), append: async () => {} };
};

/** Call the public download door the way Express would. */
async function download(token, query = { dl: '1' }) {
  const layer = fileLinkRoutes.stack.find((l) => l.route?.path === '/:token');
  const out = { status: 200, headers: {}, sentFile: null, body: null };
  const res = {
    status(n) { out.status = n; return this; },
    type() { return this; },
    setHeader(k, v) { out.headers[k] = v; },
    send(b) { out.body = b; return this; },
    sendFile(p) { out.sentFile = p; return this; },
  };
  await layer.route.stack[0].handle({ params: { token }, query }, res, (e) => { throw e; });
  return out;
}

test('a file over the email limit is kept as a link, and the small ones still attach', async () => {
  await reset();
  const userId = await mailbox();
  const rows = keepFiles(userId, [file('notes.pdf', 1024), file('big.zip', MAX_TOTAL + 10)]);
  assert.equal(rows[0].link, undefined);
  assert.equal(rows[1].link, true);
  assert.ok(rows[1].token.length >= 30);

  const d = await createDraft(userId, { to: ['hani@law.ae'], subject: 'Files', body: 'Please find the files.', attachments: rows });
  assert.deepEqual(draftOut(d).files.map((f) => f.link), [false, true], 'the card says which one goes as a link');

  await decideDraft(userId, d.id, true);
  const s = spy();
  await deliver(await getDraft(userId, d.id), s);

  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /notes\.pdf/, 'the small file is attached');
  assert.ok(s.sent[0].includes(`/api/file-link/${rows[1].token}`), 'the email carries the link');
  assert.ok(s.sent[0].length < MAX_TOTAL, 'the big file is not in the email');

  assert.ok(!existsSync(rows[0].path), 'the attached copy is gone after sending');
  assert.ok(existsSync(rows[1].path), 'the linked file stays for the download');

  const got = await download(rows[1].token);
  assert.equal(got.sentFile, rows[1].path);
  assert.match(got.headers['Content-Disposition'], /big\.zip/);
});

test('a wrong or expired link says so, and the sweep removes the file', async () => {
  await reset();
  const userId = await mailbox();
  const rows = keepFiles(userId, [file('big.zip', MAX_TOTAL + 10)]);
  const d = await createDraft(userId, { to: ['hani@law.ae'], body: 'Files.', attachments: rows });
  await decideDraft(userId, d.id, true);
  await deliver(await getDraft(userId, d.id), spy());

  assert.equal((await download('nope')).status, 404);

  const later = Date.now() + 31 * 86400000;
  assert.equal(await sweepLinks(later), 1);
  assert.ok(!existsSync(rows[0].path));
  assert.equal((await download(rows[0].token)).status, 404);
});

test('rejecting a draft removes its linked file too', async () => {
  await reset();
  const userId = await mailbox();
  const rows = keepFiles(userId, [file('big.zip', MAX_TOTAL + 10)]);
  discard({ attachments: JSON.stringify(rows) });
  assert.ok(!existsSync(rows[0].path));
});
