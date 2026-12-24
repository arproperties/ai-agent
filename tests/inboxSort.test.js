import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { sortInbox, inboxSummary, decide, pushNew, quietHour, inboxKit, ownWords, sameThread } from '../server/inboxSort.js';
import { briefing } from '../server/briefing.js';

test.after(() => closeDb());

// 12:00 Dubai today, so "today" and the quiet hours are known whatever day the tests run.
const TODAY = new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10);
const NOON = Math.floor(Date.parse(`${TODAY}T08:00:00Z`) / 1000);

async function master() {
  const id = await makeUser('Amran');
  await db.prepare(`UPDATE users SET role = 'master' WHERE id = ?`).run(id);
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, port, username, password_enc)
    VALUES (?, 'boss@company.ae', 'imap.test', 993, 'boss@company.ae', 'x')`).run(id);
  return { id, name: 'Amran Saif', role: 'master' };
}

const mail = (uid, fromAddr, subject, at = NOON - 600) => ({ uid, messageId: `<m${uid}@x>`, at, fromName: fromAddr.split('@')[0], fromAddr, subject, text: `${subject} body` });

/** A mailbox that hands out the given mail once, and reports which keys he answered. */
const mailbox = (mailList, replied = []) => async (acc, { lastUid }) => ({
  mail: lastUid == null ? mailList : [], lastUid: 100, uidValidity: 7, replied: new Set(replied),
});

/** A model that sorts by a word in the subject: "court" needs+urgent, "invoice" needs, "sale" ignore, the rest fyi. */
const model = async (prompt) => {
  const refs = [...prompt.matchAll(/\[ref (\d+)\] From: [^·]+· Subject: ([^\n]+)/g)];
  return JSON.stringify(refs.map(([, ref, subject]) => ({
    ref: Number(ref),
    group: /court|invoice/i.test(subject) ? 'needs' : /sale/i.test(subject) ? 'ignore' : 'fyi',
    urgent: /court/i.test(subject),
    reason: `About ${subject}`,
  })).concat([{ ref: 99, group: 'needs', reason: 'made up' }]));
};

test('sorts new mail into needs, fyi and ignore; skips his own mail and made-up refs', async () => {
  await reset();
  const u = await master();
  const r = await sortInbox(u, {
    at: NOON, ask: model,
    read: mailbox([mail(1, 'lawyer@law.ae', 'Court hearing moved'), mail(2, 'bank@bank.ae', 'Invoice to sign'),
      mail(3, 'shop@promo.com', 'Big sale'), mail(4, 'staff@company.ae', 'Done with the keys'), mail(5, 'boss@company.ae', 'note to self')]),
  });
  assert.equal(r.added, 4, 'his own email to himself is not stored');
  const s = await inboxSummary(u.id, NOON);
  assert.deepEqual(s.needs.map((n) => n.subject), ['Court hearing moved', 'Invoice to sign'], 'urgent first');
  assert.equal(s.needs[0].urgent, true);
  assert.equal(s.needs[0].email_id, 'INBOX:1');
  assert.equal(s.today.ignored, 1);
  assert.equal(s.today.fyi, 1);
  assert.equal(s.needs[0].reason, 'About Court hearing moved');
});

test('only in Cc: the model is told who the email is for, and it is never urgent', async () => {
  await reset();
  const u = await master();
  const prompts = [];
  const cc = { ...mail(1, 'accounts@company.ae', 'Court papers to tenants today'), to: ['jessa@company.ae'], cc: ['boss@company.ae'] };
  const to = { ...mail(2, 'lawyer@law.ae', 'Court hearing moved'), to: ['boss@company.ae'] };
  await sortInbox(u, { at: NOON, ask: async (p) => { prompts.push(p); return model(p); }, read: mailbox([cc, to]) });
  assert.match(prompts[0], /only in Cc; it is written to jessa@company\.ae/);
  assert.match(prompts[0], /Written to him\./);
  const s = await inboxSummary(u.id, NOON);
  const bySubject = Object.fromEntries(s.needs.map((n) => [n.subject, n.urgent]));
  assert.equal(bySubject['Court papers to tenants today'], false, 'cc only: not urgent');
  assert.equal(bySubject['Court hearing moved'], true);
});

test('a reply he already sent takes the email off the list; done does too', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'a@x.ae', 'Invoice one'), mail(2, 'b@x.ae', 'Invoice two')], ['n1']) });
  let s = await inboxSummary(u.id, NOON);
  assert.deepEqual(s.needs.map((n) => n.subject), ['Invoice two']);
  await decide(u.id, s.needs[0].id, 'done');
  s = await inboxSummary(u.id, NOON);
  assert.equal(s.needs.length, 0);
  assert.equal(s.today.handled, 2);
});

test('"not important" teaches the sender: the next email from them is fyi without asking the model', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'agent@broker.ae', 'Invoice for listing')]) });
  let s = await inboxSummary(u.id, NOON);
  await decide(u.id, s.needs[0].id, 'not_important');
  s = await inboxSummary(u.id, NOON);
  assert.equal(s.needs.length, 0);
  assert.equal(s.fyi[0].address, 'agent@broker.ae');

  await db.prepare('UPDATE briefing_prefs SET inbox_uid = NULL WHERE user_id = ?').run(u.id); // a fresh look
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(2, 'agent@broker.ae', 'Another invoice')]) });
  s = await inboxSummary(u.id, NOON);
  assert.equal(s.needs.length, 0, 'what he taught wins over the model');
});

test('a failed model call stores nothing and keeps the last-read mark, so the next look retries', async () => {
  await reset();
  const u = await master();
  await assert.rejects(sortInbox(u, { at: NOON, ask: async () => 'not json', read: mailbox([mail(1, 'a@x.ae', 'Invoice')]) }));
  const p = await db.prepare('SELECT inbox_uid FROM briefing_prefs WHERE user_id = ?').get(u.id);
  assert.equal(p.inbox_uid, null);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM inbox_items').get()).n, 0);
});

test('every new email that needs him buzzes once, urgent first; never at night, fyi, cc or when off', async () => {
  await reset();
  const u = await master();
  const ccd = { ...mail(4, 'pm@x.ae', 'Invoice for the tower'), to: ['pm2@x.ae'], cc: ['boss@company.ae'] };
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'lawyer@law.ae', 'Court deadline'), mail(2, 'b@x.ae', 'Invoice'), mail(3, 'c@x.ae', 'Hello'), ccd]) });
  const sent = [];
  const push = async (ids, msg) => { sent.push(msg); };
  assert.equal(quietHour(0), true);
  assert.equal(quietHour(12), false);
  assert.equal(await pushNew(u.id, { push, at: NOON - 11 * 3600 }), 0, 'quiet hours: 01:00 Dubai');
  assert.equal(await pushNew(u.id, { push, at: NOON }), 2, 'on by default: the court email and the invoice, not fyi or cc');
  assert.match(sent[0].title, /2 new emails need you · 1 urgent/);
  assert.match(sent[0].body, /^lawyer: About Court deadline/, 'urgent first');
  assert.equal(sent[0].url, '/?inbox=1', 'opens his Inbox page');
  assert.equal(await pushNew(u.id, { push, at: NOON + 60 }), 0, 'only once');

  await sortInbox(u, { at: NOON + 120, ask: model, read: async () => ({ mail: [mail(5, 'd@x.ae', 'Invoice 2', NOON + 100)], lastUid: 101, uidValidity: 7, replied: new Set() }) });
  assert.equal(await pushNew(u.id, { push, at: NOON + 180 }), 1);
  assert.match(sent[1].title, /^New email · d$/);

  await db.prepare('UPDATE briefing_prefs SET inbox_notify = false WHERE user_id = ?').run(u.id);
  await db.prepare('UPDATE inbox_items SET pushed_at = NULL').run();
  assert.equal(await pushNew(u.id, { push, at: NOON }), 0, 'switched off');
});

test('the briefing carries the inbox and the chat tool answers from it; staff get no kit', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'lawyer@law.ae', 'Court hearing')]) });
  const b = await briefing(u, { withAdvice: false, lookInbox: false });
  assert.equal(b.inbox.needs[0].subject, 'Court hearing');
  assert.match(b.advice, /urgent email from lawyer/);
  const kit = inboxKit(u);
  const out = await kit.run({ id: 't1', name: 'my_inbox_today', input: {} });
  assert.match(out.content, /NEEDS YOU \(1\)/);
  assert.match(out.content, /\[id: INBOX:1\]/);
  assert.equal(inboxKit({ id: 9, role: 'user' }), null);
});

test('one answer closes the other open emails from that sender it settles, and only those', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([
    mail(1, 'hr@company.ae', 'Invoice: settlement for Ashique', NOON - 3000),
    mail(2, 'hr@company.ae', 'Invoice: flight ticket for Hany', NOON - 2900),
    mail(3, 'hr@company.ae', 'Invoice: reminder, settlements', NOON - 2800),
    mail(4, 'lawyer@law.ae', 'Invoice: court fee', NOON - 2700),
  ]) });
  const items = await db.prepare('SELECT id, uid FROM inbox_items WHERE user_id = ? ORDER BY uid').all(u.id);
  const idOf = (uid) => items.find((i) => i.uid === uid).id;
  const prompts = [];
  // He answers the reminder (uid 3); the model says his answer also settles ref 1.
  const read = async () => ({
    mail: [], lastUid: 100, uidValidity: 7, replied: new Set([`o${idOf(3)}`]),
    answers: new Map([[`o${idOf(3)}`, { at: NOON - 100, text: 'Approved. Please proceed with the settlements.' }]]),
  });
  await sortInbox(u, { at: NOON, read, ask: async (p, o) => { prompts.push(p); return /<his_answer>/.test(p) ? '[1]' : model(p, o); } });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Approved\. Please proceed/);
  assert.match(prompts[0], /settlement for Ashique/);
  assert.match(prompts[0], /flight ticket for Hany/);
  assert.doesNotMatch(prompts[0], /court fee/, 'only the same sender');
  const s = await inboxSummary(u.id, NOON);
  assert.deepEqual(s.needs.map((n) => n.subject).sort(), ['Invoice: court fee', 'Invoice: flight ticket for Hany']);
});

test('a broken answer from the model leaves the other emails open and keeps the look', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'hr@company.ae', 'Invoice one', NOON - 3000), mail(2, 'hr@company.ae', 'Invoice two', NOON - 2000)]) });
  const two = await db.prepare('SELECT id FROM inbox_items WHERE uid = 2').get();
  const read = async () => ({ mail: [], lastUid: 100, uidValidity: 7, replied: new Set([`o${two.id}`]), answers: new Map([[`o${two.id}`, { at: NOON, text: 'ok' }]]) });
  await sortInbox(u, { at: NOON, read, ask: async () => 'no json here' });
  const s = await inboxSummary(u.id, NOON);
  assert.deepEqual(s.needs.map((n) => n.subject), ['Invoice one']);
});

test('"that is resolved" in the chat takes the email off the list', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'hr@company.ae', 'Invoice one'), mail(2, 'hr@company.ae', 'Invoice two')]) });
  const kit = inboxKit(u);
  const out = await kit.run({ id: 't', name: 'inbox_done', input: { email_ids: ['INBOX:1'] } });
  assert.match(out.content, /Off the list: Invoice one/);
  const s = await inboxSummary(u.id, NOON);
  assert.deepEqual(s.needs.map((n) => n.subject), ['Invoice two']);
  assert.match((await kit.run({ id: 't', name: 'inbox_done', input: { email_ids: ['INBOX:1'] } })).content, /None of those/);
});

test('his own words in a reply leave out the quoted email', () => {
  assert.equal(ownWords('Approved. Please proceed.\n\nOn Tue, 23 Dec 2026 at 10:42, HR <hr@x.ae> wrote:\n> Dear Sir'), 'Approved. Please proceed.');
  assert.equal(ownWords('Fine\n-----Original Message-----\nFrom: HR'), 'Fine');
  assert.equal(ownWords('Just this'), 'Just this');
});

test('a later email in the thread from staff that shows it is handled closes the open one', async () => {
  await reset();
  const u = await master();
  const fee = 'Court fee for the rent case against a tenant';
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([
    mail(1, 'accounts@law.ae', `Invoice: ${fee}`, NOON - 7200),
    mail(2, 'bank@bank.ae', 'Invoice to sign', NOON - 7100),
  ]) });
  const prompts = [];
  const rona = { ...mail(3, 'rona@company.ae', `Payment Confirmation - RE: Invoice: ${fee}`, NOON - 600), text: 'Payment done, receipt attached.' };
  const read = async () => ({ mail: [rona], lastUid: 101, uidValidity: 7, replied: new Set(), answers: new Map() });
  await sortInbox(u, { at: NOON, read, ask: async (p, o) => {
    if (/<later>/.test(p)) { prompts.push(p); return '{"settled": true}'; }
    return model(p, o);
  } });
  assert.equal(prompts.length, 1, 'only the email in that thread is checked');
  assert.match(prompts[0], /Payment done, receipt attached/);
  const s = await inboxSummary(u.id, NOON);
  const subjects = s.needs.map((n) => n.subject);
  assert.ok(!subjects.includes(`Invoice: ${fee}`), 'the fee is off the list');
  assert.ok(subjects.includes('Invoice to sign'), 'another thread stays');
});

test('a later email that only chases it leaves it open', async () => {
  await reset();
  const u = await master();
  await sortInbox(u, { at: NOON, ask: model, read: mailbox([mail(1, 'a@law.ae', 'Invoice: status update required', NOON - 7200)]) });
  const read = async () => ({ mail: [mail(2, 'legal@company.ae', 'Re: Invoice: status update required', NOON - 600)], lastUid: 101, uidValidity: 7, replied: new Set(), answers: new Map() });
  await sortInbox(u, { at: NOON, read, ask: async (p, o) => (/<later>/.test(p) ? '{"settled": false}' : model(p, o)) });
  const s = await inboxSummary(u.id, NOON);
  assert.equal(s.needs.filter((n) => n.subject === 'Invoice: status update required').length, 1);
});

test('same thread: a reply to it, or its subject carried inside a new one; short subjects never match', () => {
  const item = { message_id: '<a@x>', subject: 'Court fee for the rent case' };
  assert.equal(sameThread(item, { refs: ['<a@x>'], subject: 'anything' }), true);
  assert.equal(sameThread(item, { refs: [], subject: 'Payment Confirmation - RE: Court fee for the  rent case' }), true);
  assert.equal(sameThread(item, { refs: [], subject: 'Another matter' }), false);
  assert.equal(sameThread({ subject: 'Re: Hi' }, { subject: 'Hi there' }), false);
});
