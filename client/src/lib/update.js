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
