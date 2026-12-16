// Agreeing to texts: the optional box on the application, and the public page that explains it.
// What phone companies' reviewers look for is tested here, so a later edit cannot drop it unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONSENTS, TEXT_CONSENT, agreedToTexts } from '../server/applicationForm.js';

const page = readFileSync(new URL('../client/public/privacy.html', import.meta.url), 'utf8');
const words = page.replace(/<!--[\s\S]*?-->|<style>[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('only a ticked box counts as agreeing, as kept or as read', () => {
  assert.equal(agreedToTexts({ texts: TEXT_CONSENT }), true);
  assert.equal(agreedToTexts(JSON.stringify({ owner: 'X', texts: TEXT_CONSENT })), true);
  for (const none of [{ texts: null }, JSON.stringify({ texts: null }), {}, '{}', null, undefined, '', 'not json']) assert.equal(agreedToTexts(none), false);
});

test('texts are not one of the agreements an applicant must tick', () => {
  assert.ok(!CONSENTS.some(([k, ...said]) => k === 'texts' || /text message/i.test(said.join(' '))));
});

test('the box says who texts, about what, the cost, how to stop and that it is optional', () => {
  for (const said of [/The Gates at Sour Lake/, /application/, /Message frequency varies/, /Message and data rates may apply/, /Reply STOP/, /HELP/, /not a condition of renting/]) assert.match(TEXT_CONSENT, said);
});

test('the privacy page can be read without JavaScript and covers texts', () => {
  assert.doesNotMatch(page, /<script/i);
  for (const said of [/Houston Commercial Investments LLC/, /Reply STOP/, /Reply HELP/, /Message frequency varies/, /Message and data rates may apply/, /not a condition of renting/,
    /do not sell or share your mobile number/, /for marketing/, /Checkr/, /Telnyx/, /409-287-0000/, /Effective \w+ \d+, \d{4}/]) assert.match(words, said);
});
