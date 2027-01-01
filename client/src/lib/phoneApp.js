// JNRPro as an installed app on a staff member's phone (phone/): the same pages as jnrpro.co, in a window that can ask the
// phone for what a browser cannot. The phone itself says where it is, straight to the server, so it goes on with the app
// closed or the screen locked; and on Android it picks up this person's notices, because a page inside an app gets no push.
//
// There is no code of the app in this page: its window puts `Capacitor` on it. In a browser that is missing, and nothing
// here does anything.

const bridge = () => (typeof window === 'undefined' ? null : window.Capacitor);
export const inApp = () => !!bridge()?.isNativePlatform?.();
/** 'android', 'ios', or '' in a browser. */
export const appKind = () => (inApp() ? bridge().getPlatform() : '');
const ask = (plugin, method, options = {}) => bridge().nativePromise(plugin, method, options);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

const KEY = 'jnrpro:phone-key'; // this phone's own key (server/phones.js); it opens nothing but its place and its notices
const AWAKE = 'jnrpro:stay-awake'; // the phone was asked once not to put the app to sleep (up to build 10: the Play Store does not allow it)
const ALWAYS = 'jnrpro:all-the-time'; // and once to allow the location "all the time", so that it comes back by itself
const kept = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* asked again next time */ } } };

let on = false;
const ears = new Set();
const follows = (v) => { if (v !== on) { on = v; ears.forEach((f) => f()); } };
/** Whether the phone rings by itself: the Android app, once it is following. */
export const appRings = () => on && appKind() === 'android';
export const onFollow = (f) => { ears.add(f); return () => ears.delete(f); };

/** 'granted', 'denied' or 'prompt'. `press`: they pressed the button, so the phone may ask its own question now. */
export async function placeAllowed(press = false) {
  const now = press
    ? await ask('BackgroundGeolocation', 'requestPermissions', { permissions: appKind() === 'ios' ? ['location', 'backgroundLocation'] : ['location', 'notification'] })
    : await ask('BackgroundGeolocation', 'checkPermissions');
  return now.location;
}
/** The strips above and under the page, in the page's own colour. An app from before build 11 keeps its dark ones. */
export const phoneStrips = (ground, light) => { if (appKind() === 'android') ask('Phone', 'look', { ground, light }).catch(() => {}); };
export const openPhoneSettings = () => ask('BackgroundGeolocation', 'openSettings').catch(() => {});

/**
 * The phone starts saying where it is, by itself. `giveKey` gets this phone's key from the server. `heard({ lat, lng, accuracy })` is called
 * with each place while this page is there to hear it; `failed(code)` when the phone does not go along.
 */
export async function follow({ giveKey, heard, failed, words }) {
  const key = await giveKey({ kind: appKind(), key: kept.get(KEY) });
  kept.set(KEY, key);
  const site = window.location.origin;
  if (appKind() === 'android') await ask('Phone', 'begin', { url: `${site}/api/phone/notes`, key, ...words });
  const options = {
    url: `${site}/api/phone/where`, headers: { 'X-Phone-Key': key }, minIntervalMs: 30_000, distanceFilter: 0, networkFallback: true,
    requestPermissions: false, backgroundTitle: 'JNRPro', backgroundMessage: words.following,
  };
  // It may still be going from before this page was loaded: it is stopped first, so that this page hears it too.
  for (let i = 0; ; i++) {
    await ask('BackgroundGeolocation', 'stop').catch(() => {});
    const code = await new Promise((ok) => {
      bridge().nativeCallback('BackgroundGeolocation', 'start', options, (p, e) => {
        if (e) { ok(e.code || 'failed'); if (e.code !== 'ALREADY_STARTED') failed(e.code); return; }
        ok('');
        if (p) heard({ lat: p.latitude, lng: p.longitude, accuracy: p.accuracy ?? 100 });
      });
      setTimeout(ok, 3000, ''); // no place yet, and no refusal: it is looking
    });
    if (code !== 'ALREADY_STARTED' || i === 3) { if (!code) follows(true); break; }
    await pause(700);
  }
  if (appKind() !== 'android' || !on) return;
  await ask('Phone', 'keep').catch(() => {});
  if (words.always && !kept.get(ALWAYS)) {
    kept.set(ALWAYS, '1');
    const may = await ask('BackgroundGeolocation', 'checkPermissions').catch(() => ({}));
    if (may.backgroundLocation && may.backgroundLocation !== 'granted') {
      window.alert(words.always); // the phone opens its own settings next, and says nothing there about why
      await ask('BackgroundGeolocation', 'requestPermissions', { permissions: ['backgroundLocation'] }).catch(() => {});
    }
  }
  if (!kept.get(AWAKE)) {
    kept.set(AWAKE, '1');
    const { unlimited } = await ask('Phone', 'info').catch(() => ({}));
    if (unlimited === false) await ask('Phone', 'stayAwake').catch(() => {});
  }
}

/** Signed out, or nobody has to be followed: the phone stops, and forgets its key. */
export async function unfollow() {
  if (!inApp()) return;
  follows(false);
  kept.set(KEY, null);
  await Promise.race([Promise.allSettled([ask('BackgroundGeolocation', 'stop'), ...(appKind() === 'android' ? [ask('Phone', 'end')] : [])]), pause(3000)]);
}
