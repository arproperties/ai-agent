// Agreeing to texts: the optional box on the application, and the public page that explains it.
// What phone companies' reviewers look for is tested here, so a later edit cannot drop it unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GIVEN } from '../server/placeGiven.js';
import { CONSENTS, TEXT_CONSENT, OFFER_CONSENT, agreedToTexts, agreedToOffers } from '../server/applicationForm.js';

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

test('offers are a yes of their own, apart from the other one', () => {
  assert.deepEqual([{ texts: TEXT_CONSENT }, { offers: OFFER_CONSENT }].map((a) => [agreedToTexts(a), agreedToOffers(a)]), [[true, false], [false, true]]);
  assert.doesNotMatch(TEXT_CONSENT, /marketing|discount|price/i);
  for (const said of [/marketing text messages/, /The Gates at Sour Lake/, /Houston Commercial Investments LLC/, /discounts/, /Message frequency varies/, /Message and data rates may apply/, /Reply STOP/, /HELP/, /not a condition of renting or buying/]) assert.match(OFFER_CONSENT, said);
  for (const page of ['ApplyPage', 'InterestPage']) {
    const form = read(`src/components/${page}.jsx`);
    assert.ok(form.includes('OFFER_CONSENT') && form.includes('TEXT_CONSENT'), page);
    assert.ok(form.includes('wordsFor(') && form.includes('href={termsOf(place)}') && form.includes('href={privacyOf(place)}'), page);
  }
  assert.match(read('src/components/InterestPage.jsx'), /texts: false, offers: false/, 'both start empty');
});

test('the pages say what is really sent: marketing too, to who agreed to it', () => {
  for (const said of [words, plain(terms)]) { assert.match(said, /marketing texts/i); assert.doesNotMatch(said, /do not send marketing/i); }
  assert.match(page, /href="\/interest"/);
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
  for (const box of [TEXT_CONSENT, OFFER_CONSENT]) assert.ok(terms.includes(`<blockquote>${box}</blockquote>`), 'the words of each box, as they are');
  assert.match(terms, /href="\/privacy\.html"/);
  assert.match(page, /href="\/terms\.html"/);
});

test('both pages are linked beside the box, and from the page the site opens on, which says whose it is', () => {
  const apply = read('src/components/ApplyPage.jsx');
  const beside = apply.slice(apply.indexOf('{wordsFor(TEXT_CONSENT, place)}'), apply.indexOf('Sign by typing'));
  const front = read('src/components/Auth.jsx');
  const place = read('src/lib/place.js');
  for (const link of ['termsOf(place)', 'privacyOf(place)']) assert.ok(beside.includes(`href={${link}}`), link);
  // The sign-in page shows the property it is for (client/src/lib/place.js): this one, until the server says which there are.
  for (const said of ['usePlaces()', 'href={privacyOf(shown[0])}', 'href="/terms.html"', 'href="/apply"', '{p.name}', '{p.about}', '{p.address}', '{p.phone}']) assert.ok(front.includes(said), said);
  assert.ok(place.includes("'/privacy.html'") && place.includes("'/terms.html'") && place.includes('[GIVEN]'));
  assert.deepEqual([GIVEN.name, GIVEN.about, GIVEN.address, GIVEN.phone, GIVEN.texts],
    ['The Gates at Sour Lake', 'Apartments in Sour Lake, Texas, operated by Houston Commercial Investments LLC', '2440 Highway 326 South, Sour Lake, Texas 77659', '409-287-0000', true]);
  for (const said of [GIVEN.name, GIVEN.address, GIVEN.phone]) assert.ok(words.includes(said) && plain(terms).includes(said), said);
});
