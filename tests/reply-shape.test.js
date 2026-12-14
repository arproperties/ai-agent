import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutOffer, offerGate, turnNote } from '../server/replyShape.js';

// Endings from the boss's chat of 2026-12-14.
const OFFERS = [
  ['The offer has no retention clause.\n\nWant me to show you the attached offer file?', 'The offer has no retention clause.'],
  ['There is an earlier one with an offer attached — want me to open that too?', 'There is an earlier one with an offer attached'],
  ["You'd review it before it goes out, as always. Want me to draft it?", "You'd review it before it goes out, as always."],
  ['Those remain unanswered. Want a follow-up chasing those?', 'Those remain unanswered.'],
  ['Confirm it with a UAE advocate.\n\nI can draft the instruction now.', 'Confirm it with a UAE advocate.'],
  ['Not filed yet. Let me know if you want a follow-up.', 'Not filed yet.'],
  ['Want me to draft a reply to them: (1) rejecting it, and (2) asking for a new one?', null], // nothing else in it: kept
];
for (const [said, kept] of OFFERS) test(`offer: ${said.slice(-40)}`, () => assert.equal(withoutOffer(said), kept ?? said));

test('a question the agent needs answered stays, and so does an offer with more after it', () => {
  for (const t of ['Two units match. Which one do you mean?', 'Should I send it to HR or to Legal?',
    'I found nothing in email. Shall I check what I remember?', 'He wrote: "Want me to come?" and then left for the day.',
    'Want me to call? was the subject line. The email itself is empty.']) assert.equal(withoutOffer(t), t);
});

test('streamed in any pieces, the screen gets the same words as the finished reply', () => {
  const texts = [...OFFERS.map(([t]) => t), 'Yes. She accepted it today.', 'Want me to call? was the subject. The email is empty and has no attachment at all, sorry.', ''];
  for (const t of texts) {
    for (const size of [1, 3, 7, 50, 500]) {
      let seen = '';
      const gate = offerGate((x) => { seen += x; });
      for (let i = 0; i < t.length; i += size) gate.push(t.slice(i, i + size));
      gate.end();
      assert.equal(seen, withoutOffer(t), `pieces of ${size}`);
    }
  }
});

test('only someone who can draft is told how to draft', () => {
  assert.match(turnNote('Amran', { canDraft: true }), /only what Amran told you to say/);
  assert.doesNotMatch(turnNote('Sara'), /told you to say/);
});
