import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { greetingFor, markVisit, briefing, plainAdvice, awayWork } from '../server/briefing.js';
import { dayBounds } from '../server/office.js';
import { dubaiDate } from '../server/saifsys/client.js';

test.after(() => closeDb());

const master = async () => ({ id: await makeUser('Amran'), name: 'Amran Saif', role: 'master' });
const lease = (building, unit, tenant) => JSON.stringify({ building, unit, tenant });

test('greets by the Dubai hour', () => {
  assert.equal(greetingFor(7), 'Good morning');
  assert.equal(greetingFor(13), 'Good afternoon');
  assert.equal(greetingFor(19), 'Good evening');
  assert.equal(greetingFor(23), 'Working late');
  assert.equal(greetingFor(3), 'Working late');
});

test('"while you were away" counts from the visit before, and a reload stays the same visit', async () => {
  await reset();
  const u = await master();
  const t0 = 1_800_000_000;
  const first = await markVisit(u.id, t0);
  assert.equal(first, dayBounds(dubaiDate(t0 * 1000))[0], 'first visit: from midnight');
  assert.equal(await markVisit(u.id, t0 + 600), first, 'a reload ten minutes later is the same visit');
  assert.equal(await markVisit(u.id, t0 + 7200), t0 + 600, 'two hours later: from the end of the last visit');
  assert.equal(await markVisit(u.id, t0 + 7200 + 10 * 86400), t0 + 7200 + 7 * 86400, 'never more than three days back');
});

test('the master is called boss unless he chose a name; off shows nothing else', async () => {
  await reset();
  const u = await master();
  let b = await briefing(u, { withAdvice: false });
  assert.match(b.greeting, /, boss$/);
  await db.prepare('UPDATE briefing_prefs SET call_me = ? WHERE user_id = ?').run('Mr. Amran', u.id);
  b = await briefing(u, { withAdvice: false });
  assert.match(b.greeting, /, Mr\. Amran$/);
  await db.prepare('UPDATE briefing_prefs SET on_open = false WHERE user_id = ?').run(u.id);
  b = await briefing(u, { withAdvice: false });
  assert.equal(b.on, false);
  assert.equal(b.waiting, undefined);
});

test('renewals that need a person are listed, a dispute first; finished ones are not', async () => {
  await reset();
  const u = await master();
  const add = (id, status, waiting, dispute) => db.prepare(`INSERT INTO lease_renewals (lease_id, end_date, lease, status, waiting, dispute)
    VALUES (?, '2027-01-31', ?::jsonb, ?, ?, ?)`).run(id, lease('PARK PLACE', String(id), `Tenant ${id}`), status, waiting, dispute);
  await add(1, 'offer_sent', 'reply', null);
  await add(2, 'negotiating', null, 'rent increase');
  await add(3, 'converted', null, null);
  await add(4, 'offer_sent', null, null); // waiting for the tenant, nothing for a person to do
  const b = await briefing(u, { withAdvice: false });
  assert.equal(b.waiting.renewals.total, 2);
  assert.equal(b.waiting.renewals.items[0].title, 'PARK PLACE 2');
  assert.equal(b.waiting.renewals.items[0].dispute, true);
  assert.match(b.advice, /PARK PLACE 2/);
});

test('the shared mailbox counts only today\'s emails in', async () => {
  await reset();
  const u = await master();
  const now = Math.floor(Date.now() / 1000);
  const mail = (ref, at, kind, status) => db.prepare(`INSERT INTO mail_log (kind, ref, mailbox, subject, at, status) VALUES (?, ?, 'front', 'Hi', ?, ?)`).run(kind, ref, at, status);
  await mail('a', now - 60, 'in', 'forwarded');
  await mail('b', now - 120, 'in', 'none');
  await mail('c', now - 60, 'out', 'sent');
  await mail('d', now - 3 * 86400, 'in', 'forwarded');
  const b = await briefing(u, { withAdvice: false });
  assert.deepEqual(b.mail, { received: 2, passed: 1 });
});

test('the employees\' work is grouped per employee, only since the last visit', async () => {
  await reset();
  const now = Math.floor(Date.now() / 1000);
  const mail = (ref, at) => db.prepare(`INSERT INTO mail_log (kind, ref, mailbox, subject, from_name, at, status, route_to) VALUES ('in', ?, 'front', 'Quote', 'Ali', ?, 'forwarded', 'Rona')`).run(ref, at);
  await mail('old', now - 7200);
  await mail('new1', now - 120);
  await mail('new2', now - 60);
  const { groups, recent } = await awayWork(now - 3600, now);
  const clerk = groups.find((g) => g.key === 'mail');
  assert.equal(clerk.count, 2);
  assert.equal(clerk.title, 'Mail clerk');
  assert.equal(recent.length, 2, 'the ticker has only what was done since then');
  assert.ok(recent[0].at >= recent[1].at, 'newest first');
});

test('plain advice when nothing waits', () => {
  const empty = { waiting: { renewals: { total: 0, items: [] }, cards: { total: 0, items: [] }, notes: { total: 0 } } };
  assert.match(plainAdvice(empty), /Nothing is waiting/);
});
