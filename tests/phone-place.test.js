// The installed app asking for the location (client/src/lib/phoneApp.js): one press leads through both of the phone's own
// questions, and nobody is sent to the settings for something that is not wrong there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakePhone } from './helpers/fake-phone.js';
import { askNotices, askPlace, canOpenSwitch, follow, keepSignIn, placeNow, unfollow } from '../client/src/lib/phoneApp.js';

const kept = new Map();
globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
const on = (options) => { kept.clear(); const phone = fakePhone(options); globalThis.window = { Capacitor: phone.Capacitor, location: { origin: 'https://example.com' } }; return phone; };
const words = { following: 'on' };
const start = async () => { const failed = []; const heard = []; await follow({ giveKey: async () => 'key', heard: (p) => heard.push(p), failed: (c) => failed.push(c), words }); return { failed, heard }; };

test('one press: the phone asks for the location, and then at once for all the time', async () => {
  const phone = on({});
  const now = await askPlace();
  assert.deepEqual(phone.asked, ['location', 'backgroundLocation']);
  assert.deepEqual([now.place, now.always], ['granted', true]);
  assert.ok(!phone.did.includes('settings'));
});

test('allowed already, only all the time is missing: only that is asked', async () => {
  const phone = on({ may: { location: true } });
  assert.equal((await placeNow()).always, false);
  await askPlace();
  assert.deepEqual(phone.asked, ['backgroundLocation']);
});

test('a no is a no: the second question does not come, and no settings open', async () => {
  const phone = on({ yes: () => false });
  const now = await askPlace();
  assert.deepEqual([phone.asked, now.place, phone.did], [['location'], 'prompt', []]);
});

test('a phone that asks nothing any more opens its settings, for either question', async () => {
  const first = on({ never: ['location'] });
  await askPlace();
  assert.deepEqual([first.asked, first.did], [[], ['settings']]);
  const second = on({ may: { location: true }, never: ['backgroundLocation'] });
  await askPlace();
  assert.deepEqual([second.asked, second.did], [[], ['settings']]);
});

test('the location of the whole phone is off: it is told apart from not allowed, also by an older build', async () => {
  const phone = on({ may: { location: true, backgroundLocation: true }, off: true });
  assert.deepEqual(await placeNow(), { place: 'granted', always: true, off: true });
  assert.equal(canOpenSwitch(), true);
  assert.deepEqual((await start()).failed, ['SWITCHED_OFF']);
  await unfollow();
  const older = on({ may: { location: true, backgroundLocation: true }, off: true, build: 13 });
  assert.equal((await placeNow()).off, false);
  assert.equal(canOpenSwitch(), false);
  assert.deepEqual((await start()).failed, ['SWITCHED_OFF']);
  older.off = false; phone.off = false;
  assert.deepEqual((await start()).failed, []);
  await unfollow();
});

test('notices are asked about once, and not of somebody who has them', async () => {
  const phone = on({});
  await askNotices(); await askNotices();
  assert.deepEqual(phone.asked, ['notification']);
  const has = on({ may: { notification: true } });
  await askNotices();
  assert.deepEqual(has.asked, []);
});

test('a sign-in is written down at once, and a browser is left alone', async () => {
  const phone = on({});
  keepSignIn(); await new Promise((r) => { setTimeout(r, 5); });
  assert.deepEqual(phone.did, ['cookie app']);
  globalThis.window = {};
  keepSignIn();
});
