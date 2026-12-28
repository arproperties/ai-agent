import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { createDraft, decideDraft, getDraft, rescheduleDraft, unscheduleDraft, draftOut } from '../server/drafts.js';
import { drain } from '../server/outbox.js';
import { dubaiSendAt } from '../server/email.js';

test.after(() => closeDb());

const now = () => Math.floor(Date.now() / 1000);

async function setup() {
  await reset();
  const userId = await makeUser('Sara');
  const d = await createDraft(userId, { to: ['bob@example.com'], subject: 'Later', body: 'Hi' });
  return { userId, d };
}

const drainCounting = async () => {
  const went = [];
  await drain({ deliverOne: async (row) => { went.push(row.id); await db.prepare(`UPDATE email_drafts SET status = 'sent' WHERE id = ?`).run(row.id); } });
  return went;
};

test('a booked email waits in the outbox until its time', async () => {
  const { userId, d } = await setup();
  await decideDraft(userId, d.id, true, { sendAt: now() + 3600 });
  assert.deepEqual(await drainCounting(), []);
  assert.equal((await getDraft(userId, d.id)).status, 'approved');

  // Its time comes: the next drain sends it.
  await db.prepare('UPDATE email_drafts SET send_at = ? WHERE id = ?').run(now() - 1, d.id);
  assert.deepEqual(await drainCounting(), [d.id]);
});

test('approving without a time sends now, even when Reem suggested one', async () => {
  await reset();
  const userId = await makeUser('Sara');
  const d = await createDraft(userId, { to: ['bob@example.com'], body: 'Hi', sendAt: now() + 7200 });
  assert.ok(draftOut(d).sendAt, 'the suggestion is shown on the card');
  await decideDraft(userId, d.id, true);
  assert.equal((await getDraft(userId, d.id)).send_at, null);
  assert.deepEqual(await drainCounting(), [d.id]);
});

test('a time in the past or over a year ahead is refused, and the draft keeps waiting', async () => {
  const { userId, d } = await setup();
  await assert.rejects(decideDraft(userId, d.id, true, { sendAt: now() - 60 }), /already passed/);
  await assert.rejects(decideDraft(userId, d.id, true, { sendAt: now() + 400 * 86400 }), /within the next year/);
  assert.equal((await getDraft(userId, d.id)).status, 'pending');
});

test('Change time moves a booked email; Cancel puts it back to waiting', async () => {
  const { userId, d } = await setup();
  await decideDraft(userId, d.id, true, { sendAt: now() + 3600 });
  const later = now() + 7200;
  assert.equal((await rescheduleDraft(userId, d.id, later)).send_at, later);

  const back = await unscheduleDraft(userId, d.id);
  assert.equal(back.status, 'pending');
  assert.equal(back.send_at, null);
  assert.deepEqual(await drainCounting(), [], 'a cancelled booking does not send');
});

test('an email that has already gone cannot be cancelled or moved', async () => {
  const { userId, d } = await setup();
  await decideDraft(userId, d.id, true); // send now
  await assert.rejects(unscheduleDraft(userId, d.id), /no longer waiting/);
  await assert.rejects(rescheduleDraft(userId, d.id, now() + 3600), /no longer waiting/);
});

test('someone else cannot cancel or move your booked email', async () => {
  const { userId, d } = await setup();
  await decideDraft(userId, d.id, true, { sendAt: now() + 3600 });
  const other = await makeUser('Omar');
  await assert.rejects(unscheduleDraft(other, d.id), /not found/);
  await assert.rejects(rescheduleDraft(other, d.id, now() + 7200), /not found/);
});

test('a chat time is read as Dubai time', () => {
  assert.equal(new Date(dubaiSendAt('2026-12-30 09:00') * 1000).toISOString(), '2026-12-30T05:00:00.000Z');
  assert.equal(dubaiSendAt('tomorrow'), null);
});
