// Agreeing to texts: the optional box on the application, and the public page that explains it.
// What phone companies' reviewers look for is tested here, so a later edit cannot drop it unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONSENTS, TEXT_CONSENT, agreedToTexts } from '../server/applicationForm.js';

const read = (path) => readFileSync(new URL(`../client/${path}`, import.meta.url), 'utf8');
const page = read('public/privacy.html');
const terms = read('public/terms.html');
const plain = (html) => html.replace(/<!--[\s\S]*?-->|<style>[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const words = plain(page);

test('only a ticked box counts as agreeing, as kept or as read', () => {
  assert.equal(agreedToTexts({ texts: TEXT_CONSENT }), true);
  assert.equal(agreedToTexts(JSON.stringify({ owner: 'X', texts: TEXT_CONSENT })), true);
  for (const none of [{ texts: null }, JSON.stringify({ texts: null }), {}, '{}', null, undefined, '', 'not json']) assert.equal(agreedToTexts(none), false);
});

test('texts are not one of the agreements an applicant must tick', () => {
  assert.ok(!CONSENTS.some(([k, ...said]) => k === 'texts' || /text message/i.test(said.join(' '))));
});

test('the box says who texts, about what, the cost, how to stop and that it is optional', () => {
  for (const said of [/The Gates at Sour Lake/, /Houston Commercial Investments LLC/, /application/, /Message frequency varies/, /Message and data rates may apply/, /Reply STOP/, /HELP/, /not a condition of renting/]) assert.match(TEXT_CONSENT, said);
});

test('the privacy page can be read without JavaScript and covers texts', () => {
  assert.doesNotMatch(page, /<script/i);
  for (const said of [/Houston Commercial Investments LLC/, /Reply STOP/, /Reply HELP/, /Message frequency varies/, /Message and data rates may apply/, /not a condition of renting/,
    /do not sell or share your mobile number/, /for marketing/, /Checkr/, /Telnyx/, /409-287-0000/, /Effective \w+ \d+, \d{4}/]) assert.match(words, said);
});

test('the privacy page leaves the agreement to texts out of everything it shares', () => {
  assert.match(words, /All the above categories exclude text messaging originator opt-in data and consent; this information will not be shared with any third parties/);
});

test('the terms are a page of their own, with all the phone companies ask for', () => {
  assert.doesNotMatch(terms, /<script/i);
  for (const said of [/The Gates at Sour Lake text messages/, /Houston Commercial Investments LLC/, /Message frequency varies/, /Message and data rates may apply/, /Reply STOP/, /Reply HELP/, /409-287-0000/,
    /TheGatesatSourLake@gmail\.com/, /not a condition of renting/, /Effective \w+ \d+, \d{4}/]) assert.match(plain(terms), said);
  assert.ok(terms.includes(`<blockquote>${TEXT_CONSENT}</blockquote>`), 'the words of the box, as they are');
  assert.match(terms, /href="\/privacy\.html"/);
  assert.match(page, /href="\/terms\.html"/);
});

test('both pages are linked beside the box, and from the page the site opens on, which says whose it is', () => {
  const apply = read('src/components/ApplyPage.jsx');
  const beside = apply.slice(apply.indexOf('{TEXT_CONSENT}'), apply.indexOf('Sign by typing'));
  const front = read('src/components/Auth.jsx');
  for (const at of [beside, front]) for (const link of ['/terms.html', '/privacy.html']) assert.ok(at.includes(`href="${link}"`), link);
  for (const said of ['The Gates at Sour Lake', 'Houston Commercial Investments LLC', '409-287-0000', 'href="/apply"']) assert.ok(front.includes(said), said);
});
