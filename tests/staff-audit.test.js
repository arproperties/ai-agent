import './helpers/db.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers/db.js';
import { reset } from './helpers/db.js';
import { isAutomated, mailNumbers, writeReport } from '../server/staffAudit.js';

const from = new Date('2026-11-01T00:00:00+04:00');
const to = new Date('2026-12-01T00:00:00+04:00');
const now = new Date('2026-12-05T12:00:00+04:00');
const at = (s) => new Date(`${s}+04:00`);

test('newsletters and system notices are not counted as emails waiting for a reply', () => {
  assert.equal(isAutomated({ from: 'noreply@dubailandmail.gov.ae', headers: '' }), true);
  assert.equal(isAutomated({ from: 'news@shop.com', headers: 'List-Unsubscribe: <mailto:x>' }), true);
  assert.equal(isAutomated({ from: 'tenant@gmail.com', headers: 'Auto-Submitted: auto-replied' }), true);
  assert.equal(isAutomated({ from: 'tenant@gmail.com', headers: 'Auto-Submitted: no' }), false);
  assert.equal(isAutomated({ from: 'tenant@gmail.com', headers: '' }), false);
});

test('counts replies, reply time and what is still waiting, only inside the period', () => {
  const inbox = [
    { key: 1, messageId: '<a@x>', subject: 'Leak in 302', from: 'tenant@gmail.com', at: at('2026-11-10T09:00:00'), headers: '' },
    { key: 2, messageId: '<b@x>', subject: 'Cheque question', from: 'other@gmail.com', at: at('2026-11-12T09:00:00'), headers: '' },
    { key: 3, messageId: '<c@x>', subject: 'Offer', from: 'noreply@portal.ae', at: at('2026-11-13T09:00:00'), headers: '' },
    { key: 4, messageId: '<d@x>', subject: 'Old one', from: 'tenant@gmail.com', at: at('2026-10-20T09:00:00'), headers: '' },
    { key: 5, messageId: '<e@x>', subject: 'Note to self', from: 'rona@co.com', at: at('2026-11-14T09:00:00'), headers: '' },
  ];
  const sent = [
    { inReplyTo: '<a@x>', references: [], subject: 'Re: Leak in 302', to: ['tenant@gmail.com'], at: at('2026-11-10T13:00:00') },
    { inReplyTo: null, references: [], subject: 'Hello', to: ['x@y.com'], at: at('2026-11-20T10:00:00') },
    { inReplyTo: null, references: [], subject: 'Later', to: ['x@y.com'], at: at('2026-12-02T10:00:00') },
  ];
  const m = mailNumbers({ inbox, sent, own: 'rona@co.com', from, to, now });
  assert.equal(m.received, 3); // the October one and her own note are left out
  assert.equal(m.fromPeople, 2); // the portal notice is not a person
  assert.equal(m.answered, 1);
  assert.equal(m.replyRate, 50);
  assert.equal(m.medianReplyHours, 4);
  assert.equal(m.sent, 2); // the December email is after the period
  assert.equal(m.waiting, 1);
  assert.equal(m.waitingList[0].subject, 'Cheque question');
  assert.equal(m.waitingList[0].days, 23);
});

test('a reply sent after the period still counts as a reply', () => {
  const inbox = [{ key: 1, messageId: '<a@x>', subject: 'Late month', from: 't@g.com', at: at('2026-11-30T20:00:00'), headers: '' }];
  const sent = [{ inReplyTo: '<a@x>', references: [], subject: 'Re: Late month', to: ['t@g.com'], at: at('2026-12-01T09:00:00') }];
  const m = mailNumbers({ inbox, sent, own: 'me@co.com', from, to, now });
  assert.equal(m.answered, 1);
  assert.equal(m.waiting, 0);
});

test('the report keeps the numbers from the data even when the AI did not answer', () => {
  const people = [{
    key: '61', name: 'Shrin', job_title: 'Administrative Assistant',
    activity: { total: 449, days: 22, top: [{ label: 'Post Journal', module: 'realestate', n: 89 }], reversals: 0, deletes: 0, overrides: 0, outside_office: 0, late_night: 0, devices: 1 },
    owned: { renewals: { open: 18, late: 16, items: [{ what: 'Camp shop 4', days_late: 12 }] } },
    mail: { email: 'shrin@co.com', received: 40, fromPeople: 30, answered: 24, replyRate: 80, medianReplyHours: 3.5, sent: 50, waiting: 2, waitingList: [{ subject: 'Ejari', from: 't@g.com', days: 5 }] },
  }];
  const nobody = { maintenance: { open: 689, late: 669, items: [{ what: 'Park Place 302 · AC' }] }, overtime_waiting: { open: 829, oldest: '2026-01-01' } };
  const md = writeReport({ from: '2026-11-12', to: '2026-12-11', people, nobody, ai: null, mailboxes: 1, unmatched: [] });
  assert.match(md, /\| Verdict \|\n\|---\|/, 'the table rows stay together');
  assert.match(md, /\| Shrin \| Administrative Assistant \| 449 \| 22 \| 16 \| 30 \| 80% \| 2 \|/);
  assert.match(md, /689 open maintenance requests\*\* not given to anyone/);
  assert.match(md, /829 overtime entries/);
  assert.match(md, /Late renewals: 16 of 18 open\. Camp shop 4 \(12 days late\)/);
  assert.match(md, /"Ejari" from t@g\.com, 5 days/);
  assert.match(md, /AI comments could not be written/);
});

test('the AI words go beside the right person', () => {
  const people = [{ key: 'mail:accounts@co.com', name: 'Accounts', job_title: null, activity: null, owned: {}, mail: { email: 'accounts@co.com', error: 'Wrong email or password' } }];
  const ai = { summary: ['Accounts mailbox could not be read.'], people: [{ id: 'mail:accounts@co.com', verdict: 'watch', should: 'Answer suppliers', doing: '', missing: '', flags: '' }], next_steps: ['Fix the password'] };
  const md = writeReport({ from: '2026-11-12', to: '2026-12-11', people, nobody: {}, ai, mailboxes: 1, unmatched: ['accounts@co.com'] });
  assert.match(md, /### Accounts · 🟡 Watch/);
  assert.match(md, /\*\*Should be doing:\*\* Answer suppliers/);
  assert.match(md, /the mailbox could not be read \(Wrong email or password\)/);
  assert.match(md, /1\. Fix the password/);
});

test('the audit tables are there and empty after a reset', async () => {
  await reset();
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM staff_audit_mailboxes').get()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM staff_audits').get()).n, 0);
});
