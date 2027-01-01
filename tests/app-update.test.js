// A page that stays open moves to a new version of the app by itself, but never over somebody's work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetched, watchForUpdates } from '../client/src/lib/update.js';

function page({ controller = {} } = {}) {
  const seen = { reloads: 0, asked: 0, looks: 0 };
  const win = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const serviceWorker = Object.assign(new EventTarget(), { controller, getRegistration: async () => ({ update: async () => { seen.looks++; } }) });
  let at = 0;
  Object.assign(win, { document, navigator: { serviceWorker }, Event, location: { reload: () => { seen.reloads++; } }, setInterval: () => 1, clearInterval: () => {} });
  const stop = watchForUpdates(() => { seen.asked++; }, win, () => at);
  const say = (what, name) => what.dispatchEvent(new Event(name));
  const show = (state) => { document.visibilityState = state; say(document, 'visibilitychange'); };
  return { seen, win, document, stop, wait: (ms) => { at += ms; }, newVersion: () => say(serviceWorker, 'controllerchange'), does: (name) => say(document, name), leave: () => show('hidden'), comeBack: () => show('visible') };
}

test('just opened and untouched: it moves to the new version by itself', () => {
  const p = page();
  p.wait(5000); p.newVersion();
  assert.deepEqual([p.seen.reloads, p.seen.asked], [1, 0]);
});

test('in the middle of something, it asks and never reloads', () => {
  for (const busy of [(p) => p.does('input'), (p) => p.does('pointerdown'), (p) => p.does('keydown'), (p) => p.wait(60000),
    (p) => p.win.addEventListener('beforeunload', (e) => e.preventDefault())]) {
    const p = page();
    busy(p); p.newVersion();
    assert.deepEqual([p.seen.reloads, p.seen.asked], [0, 1], String(busy));
  }
});

test('come back to after a while: it looks, and moves unless something was typed', async () => {
  const p = page();
  p.does('pointerdown'); p.leave(); p.wait(3600000); p.comeBack();
  await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(p.seen.looks, 1);
  p.newVersion();
  assert.equal(p.seen.reloads, 1);

  const typing = page();
  typing.does('input'); typing.leave(); typing.wait(3600000); typing.comeBack(); typing.newVersion();
  assert.deepEqual([typing.seen.reloads, typing.seen.asked], [0, 1], 'what they typed is still there');
});

test('the first visit is already the newest, and a stopped watch does nothing', () => {
  const p = page({ controller: null });
  p.newVersion();
  assert.deepEqual([p.seen.reloads, p.seen.asked], [0, 0]);
  p.newVersion();
  assert.equal(p.seen.reloads, 1, 'the next one counts');
  const q = page();
  q.stop(); q.newVersion();
  assert.deepEqual([q.seen.reloads, q.seen.asked], [0, 0]);
});

test('a screen the update took off the server: the page gets the new version, then opens it, and never goes round in circles', async () => {
  const did = [];
  const next = Object.assign(new EventTarget(), { state: 'installing' });
  const kept = new Map();
  const win = {
    navigator: { onLine: true, serviceWorker: { getRegistration: async () => ({ update: async () => { did.push('look'); }, installing: next }) } },
    sessionStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) },
    location: { reload: () => did.push(`reload ${next.state}`), assign: (to) => did.push(to) }, setTimeout,
  };
  const gone = async () => { throw new Error('gone'); };
  const soon = () => new Promise((ok) => setTimeout(ok, 5));
  assert.equal(await fetched(async () => 'the map', null, win), 'the map');
  assert.deepEqual(did, [], 'nothing happens while it is there');

  fetched(gone, null, win, () => 100000);
  await soon();
  assert.deepEqual(did, ['look'], 'not before the new version is ready: a reload would bring the old one back');
  next.state = 'activated'; next.dispatchEvent(new Event('statechange'));
  await soon();
  assert.deepEqual(did, ['look', 'reload activated']);

  await assert.rejects(fetched(gone, null, win, () => 130000), /gone/, 'still missing right after: it is said');
  win.navigator.onLine = false;
  await assert.rejects(fetched(gone, null, win, () => 900000), /gone/, 'no internet: a reload does not help');
  assert.equal(did.length, 2);

  // No worker at all, or one that never gets ready: the reload comes all the same.
  win.navigator = { onLine: true };
  fetched(gone, null, win, () => 900000);
  await soon();
  assert.equal(did.length, 3);
  next.state = 'installing';
  win.navigator = { serviceWorker: { getRegistration: async () => ({ update: async () => {}, waiting: next }) } };
  fetched(gone, '/?leasing=crew', win, () => 1900000, 1);
  await new Promise((ok) => setTimeout(ok, 30));
  assert.deepEqual(did.slice(3), ['/?leasing=crew'], 'back to where they were');
});
