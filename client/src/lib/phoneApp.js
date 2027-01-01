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
// An older build never answers a question it does not know, so it is looked up first.
const knows = (plugin, method) => !!bridge()?.PluginHeaders?.find((p) => p.name === plugin)?.methods?.some((m) => m.name === method);

const KEY = 'jnrpro:phone-key'; // this phone's own key (server/phones.js); it opens nothing but its place and its notices
const AWAKE = 'jnrpro:stay-awake'; // the phone was asked once not to put the app to sleep (up to build 10: the Play Store does not allow it)
const RINGS = 'jnrpro:notices'; // and once whether it may show notices, which is how a new job rings
const kept = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* asked again next time */ } } };

let on = false;
const ears = new Set();
const follows = (v) => { if (v !== on) { on = v; ears.forEach((f) => f()); } };
/** Whether the phone rings by itself: the Android app, once it is following. */
export const appRings = () => on && appKind() === 'android';
export const onFollow = (f) => { ears.add(f); return () => ears.delete(f); };

// What the phone allows. `place`: 'granted', 'denied' or 'prompt', and granted only with the precise place. `always`: also with
// the app closed. `off`: allowed, but the location of the whole phone is switched off (known from build 14 on).
async function allowed(now) {
  const android = appKind() === 'android';
  const more = android && knows('Phone', 'place') ? await ask('Phone', 'place') : {};
  return { place: now.location, always: !android || now.backgroundLocation === 'granted', off: more.on === false };
}
export const placeNow = async () => allowed(await ask('BackgroundGeolocation', 'checkPermissions'));
/**
 * They pressed the button: the phone asks its own question, and right after the yes Android opens its page with "Allow all the
 * time" on it (no app can have that in the question itself). A phone that was told no twice asks nothing any more and answers
 * at once: then its settings open.
 */
export async function askPlace() {
  let now = await placeNow();
  for (const what of appKind() === 'ios' ? ['location'] : ['location', 'backgroundLocation']) {
    const has = () => (what === 'location' ? now.place === 'granted' : now.always);
    if (has()) continue;
    const t = Date.now();
    now = await allowed(await ask('BackgroundGeolocation', 'requestPermissions', { permissions: appKind() === 'ios' ? ['location', 'backgroundLocation'] : [what] }));
    if (has()) continue;
    if (Date.now() - t < 1200) await openPhoneSettings();
    break;
  }
  return now;
}
/** The switch for the whole phone's location: its page in the settings. A build before 14 cannot open it. */
export const canOpenSwitch = () => knows('Phone', 'openPlaceSwitch');
export const openPlaceSwitch = () => ask('Phone', 'openPlaceSwitch').catch(() => {});
/**
 * Writes the sign-in to the phone's memory now. Android's page viewer does that only every half a minute, and a phone may end
 * the app as soon as somebody changes something in its settings: whoever had just signed in was then signed out again.
 * The app's own cookie part does it whenever it sets one, so it sets one that says nothing.
 */
export const keepSignIn = () => { if (inApp() && knows('CapacitorCookies', 'setCookie')) ask('CapacitorCookies', 'setCookie', { url: window.location.origin, key: 'app', value: '1' }).catch(() => {}); };
/** The strips above and under the page, in the page's own colour. An app from before build 11 keeps its dark ones. */
export const phoneStrips = (ground, light) => { if (appKind() === 'android') ask('Phone', 'look', { ground, light }).catch(() => {}); };
export const openPhoneSettings = () => ask('BackgroundGeolocation', 'openSettings').catch(() => {});

/**
 * The phone starts saying where it is, by itself. `giveKey` gets this phone's key from the server. `heard({ lat, lng, accuracy })` is called
 * with each place while this page is there to hear it; `failed(code)` when the phone does not go along: 'SWITCHED_OFF' when its
 * location is off for every app, 'NOT_AUTHORIZED' when this one may not have it.
 */
let given = null; // this page has its key already: a second try does not ask for another
export async function follow({ giveKey, heard, failed, words }) {
  const key = given || await giveKey({ kind: appKind(), key: kept.get(KEY) });
  given = key;
  kept.set(KEY, key);
  const site = window.location.origin;
  if (appKind() === 'android') await ask('Phone', 'begin', { url: `${site}/api/phone/notes`, key, ...words });
  // Every fifteen seconds: after twenty without a satellite it takes a guess from the cell towers instead, a hundred meters off,
  // and asked every thirty it always did. From build 16 on the server says how often, with each answer (server/phoneApp.js).
  const options = {
    url: `${site}/api/phone/where`, headers: { 'X-Phone-Key': key }, minIntervalMs: 15_000, distanceFilter: 0, networkFallback: true,
    requestPermissions: false, backgroundTitle: 'Riley', backgroundMessage: words.following,
  };
  // It may still be going from before this page was loaded: it is stopped first, so that this page hears it too.
  for (let i = 0; ; i++) {
    await ask('BackgroundGeolocation', 'stop').catch(() => {});
    const code = await new Promise((ok) => {
      bridge().nativeCallback('BackgroundGeolocation', 'start', options, (p, e) => {
        if (e) {
          const code = /services disabled/i.test(e.message || '') ? 'SWITCHED_OFF' : e.code || 'failed';
          ok(code); if (code !== 'ALREADY_STARTED') failed(code);
          return;
        }
        ok('');
        if (p) heard({ lat: p.latitude, lng: p.longitude, accuracy: p.accuracy ?? 100, speed: p.speed ?? null, heading: p.bearing ?? null });
      });
      setTimeout(ok, 3000, ''); // no place yet, and no refusal: it is looking
    });
    if (code !== 'ALREADY_STARTED' || i === 3) { if (!code) follows(true); break; }
    await pause(700);
  }
  if (appKind() !== 'android' || !on) return;
  await ask('Phone', 'keep').catch(() => {});
  if (!kept.get(AWAKE)) {
    kept.set(AWAKE, '1');
    const { unlimited } = await ask('Phone', 'info').catch(() => ({}));
    if (unlimited === false) await ask('Phone', 'stayAwake').catch(() => {});
  }
}

/** Once the location is settled, and once only: may it show notices? Two questions of the phone at a time are one too many. */
export async function askNotices() {
  if (appKind() !== 'android' || kept.get(RINGS)) return;
  kept.set(RINGS, '1');
  const now = await ask('BackgroundGeolocation', 'checkPermissions').catch(() => ({}));
  if (now.notification && now.notification !== 'granted') await ask('BackgroundGeolocation', 'requestPermissions', { permissions: ['notification'] }).catch(() => {});
}

/** Signed out, or nobody has to be followed: the phone stops, and forgets its key. */
export async function unfollow() {
  if (!inApp()) return;
  follows(false);
  given = null;
  kept.set(KEY, null);
  await Promise.race([Promise.allSettled([ask('BackgroundGeolocation', 'stop'), ...(appKind() === 'android' ? [ask('Phone', 'end')] : [])]), pause(3000)]);
}
