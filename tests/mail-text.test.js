import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailText, htmlToText, sentStamp, sentDayNote } from '../server/mailText.js';

test('keeps the plain-text part when there is one', () => {
  assert.equal(mailText({ text: 'Hello', html: '<p>Other</p>' }), 'Hello');
});

test('an HTML-only email (a phone daily report) is read from its HTML', () => {
  const html = '<html><head><style>p{}</style></head><body><div dir="ltr">Daily Progress Report<br>Fine Plaster&nbsp;= 54m&sup2;'
    + '<table><tr><td>Blocks</td><td>120</td></tr></table></div></body></html>';
  const t = mailText({ text: '', html });
  assert.match(t, /Daily Progress Report\nFine Plaster = 54m/);
  assert.match(t, /Blocks \| 120/);
  assert.doesNotMatch(t, /<|p\{\}/);
});

test('no text and no html stays empty', () => {
  assert.equal(mailText({}), '');
  assert.equal(htmlToText('&amp; &#65; &#x42;'), '& A B');
});

// The lawyer's "meeting tomorrow at 4 pm", sent 29 Dec at 16:50 Dubai, meant the 30th.
test('says what "tomorrow" meant on the day an email was sent, in Dubai time', () => {
  const sent = '2026-12-29T12:50:00Z';
  assert.equal(sentStamp(sent), 'Tue, 29 Dec 2026, 16:50 Dubai time');
  assert.match(sentDayNote(sent), /"tomorrow" means Wednesday, 30 Dec 2026/);
});

test('an email sent late at night UTC is already the next day in Dubai', () => {
  assert.match(sentDayNote('2026-12-29T21:30:00Z'), /"today" means Wednesday, 30 Dec 2026/);
  assert.equal(sentDayNote(null), '');
});
