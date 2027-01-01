// The app's files are kept on the device (src/sw.js), so a page that is already open goes on
// running the version it started with. A tablet keeps the app open for days: on 2026-12-16 an
// iPad was still missing a button that had been live for hours. So the app looks for a new version
// itself, and moves to it: at once when nobody is in the middle of anything, else when they press.

const QUIET = 20000; // just opened, or just come back to
const EVERY = 30 * 60000;

/** Watches for a new version. `onReady` is called when there is one and reloading now could lose work. Returns how to stop. */
export function watchForUpdates(onReady, win = window, now = Date.now) {
  const sw = win.navigator.serviceWorker;
  if (!sw) return () => {};
  const { document: doc } = win;
  const stop = new AbortController();
  const on = (what, name, fn) => what.addEventListener(name, fn, { capture: true, signal: stop.signal });
  let had = !!sw.controller; // the very first visit gets a worker too, but its page is already the newest
  let ready = false, typed = false, touched = false, since = now(), looked = now();

  // Screens with something to lose (a recording, an import, a half-filled application) already say
  // so when the page is about to close. They are asked the same question here.
  const nothingToLose = () => win.dispatchEvent(new win.Event('beforeunload', { cancelable: true }));
  const move = () => (!typed && !touched && now() - since < QUIET && nothingToLose() ? win.location.reload() : onReady());
  const look = () => {
    looked = now();
    sw.getRegistration().then((r) => r?.update()).catch(() => {}); // offline: next time
  };

  on(doc, 'input', () => { typed = true; });
  on(doc, 'pointerdown', () => { touched = true; });
  on(doc, 'keydown', () => { touched = true; });
  on(sw, 'controllerchange', () => {
    if (!had) { had = true; return; }
    ready = true;
    move();
  });
  on(sw, 'message', (e) => { if (e.data?.type === 'moves-itself') e.ports[0]?.postMessage(true); }); // src/sw.js reloads the pages that do not answer
  on(doc, 'visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    since = now();
    touched = false;
    if (ready) move(); else if (now() - looked > 60000) look();
  });
  const timer = win.setInterval(() => { if (!ready && doc.visibilityState === 'visible') look(); }, EVERY);
  return () => { stop.abort(); win.clearInterval(timer); };
}

/** The newest version of the app, ready to be opened by the next reload: until then a reload would bring this old one back. */
async function newest(win, wait) {
  const r = await win.navigator.serviceWorker?.getRegistration();
  await r?.update();
  const next = r?.installing || r?.waiting;
  if (!next || next.state === 'activated') return;
  await new Promise((done) => {
    next.addEventListener('statechange', () => next.state === 'activated' && done());
    win.setTimeout(done, wait);
  });
}

const MOVED = 'riley-moved';
/**
 * A screen that is fetched only when it is opened (the map, the 3D view). An update takes the old one off the server, and a
 * page from before it then asks for a file that is gone: it broke the whole app (2027-01-01). Now the page moves to the new
 * version instead, and opens at `back` where it has an address. Once a minute at most, so that a file that is really missing
 * is said, not tried for ever.
 */
export async function fetched(load, back = null, win = window, now = Date.now, wait = 20000) {
  try { return await load(); } catch (gone) {
    const before = Number(win.sessionStorage.getItem(MOVED)) || 0;
    if (win.navigator.onLine === false || now() - before < 60000) throw gone;
    await newest(win, wait).catch(() => {});
    win.sessionStorage.setItem(MOVED, String(now()));
    if (back) win.location.assign(back); else win.location.reload();
    return new Promise(() => {}); // the waiting picture stays until the page is gone
  }
}
