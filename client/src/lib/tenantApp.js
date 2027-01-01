import { useEffect, useState } from 'react';
import { api } from './api';
import { canPush, keyBytes, permission } from './push';
import { addWay } from './addWay';

// The tenants' app on a phone: the portal, put on the home screen from the page itself (server/tenantApp.js).
//
// Android offers a button for it, which index.html keeps until it is pressed. An iPhone has no button: the
// person does it from the Share menu, so the page shows them how. Notifications are asked for only once it is
// on the home screen, because an iPhone has them nowhere else.

const ua = navigator.userAgent;
export const onIphone = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
export const onAndroid = /Android/i.test(ua);
/** In the app from a store (tenant-iphone/): the portal in a window of its own, without a browser around it. */
export const fromStore = () => !!window.Capacitor?.isNativePlatform?.();
/** Opened from the home screen, and not in a browser. */
export const inApp = () => fromStore() || navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

const kept = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const keep = (key, value) => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* a private window */ } };

/** The name and picture the phone gives it, and the property's name on the tab, as soon as it is known. index.html starts it. */
export function wearApp(place) {
  const set = (find, attr, value) => { const el = document.querySelector(find); if (el && el.getAttribute(attr) !== value) el.setAttribute(attr, value); };
  set('link[rel="manifest"]', 'href', `/api/portal/app.webmanifest${place?.slug ? `?place=${encodeURIComponent(place.slug)}` : ''}`);
  set('meta[name="apple-mobile-web-app-title"]', 'content', 'Riley');
  document.title = place ? `Riley, ${place.name}` : 'Riley';
}

/** { how, install }: 'in' (it is the app), 'done' (just put there), 'button' (one press), 'iphone' or 'android' (they do it from a menu), or null on a computer. */
export function useInstall() {
  const [offer, setOffer] = useState(() => window.tenantInstall || null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const came = () => setOffer(window.tenantInstall || null);
    const put = () => { window.tenantInstall = null; setOffer(null); setDone(true); };
    window.addEventListener('tenant-install', came);
    window.addEventListener('appinstalled', put);
    return () => { window.removeEventListener('tenant-install', came); window.removeEventListener('appinstalled', put); };
  }, []);
  const how = inApp() ? 'in' : done ? 'done' : onIphone ? 'iphone' : !onAndroid ? null : offer ? 'button' : 'android';
  // The offer works once: whatever they answer, the browser makes a new one when it is ready to ask again.
  const install = async () => { offer.prompt(); await offer.userChoice.catch(() => {}); window.tenantInstall = null; setOffer(null); };
  return { how, install };
}

/** Where to point, on this phone and in this browser. */
export const wayHere = () => addWay(ua, { ipad: onIphone && !/iPhone|iPod/.test(ua), wide: window.innerWidth > window.innerHeight });

const SHOWN = 'portal:app-shown';
/** True once: the guide opens by itself the first time they are signed in on this phone. */
export const firstTime = () => { if (kept(SHOWN)) return false; keep(SHOWN, '1'); return true; };

const LATER = 'portal:app-later';
export const putOff = () => !!kept(LATER);
export const later = () => keep(LATER, '1');

// ---------- notifications on this phone ----------

const WANTED = 'portal:notices';
/** Whether this phone or browser can have them at all: an iPhone only once the app is on its home screen. */
export const canNotify = () => canPush() && (!onIphone || inApp());
const ready = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => { setTimeout(() => no(new Error('This browser is not ready for notifications. Close the page and open it again.')), 8000); })]);
const mine = async () => (await ready()).pushManager.getSubscription();

// The browser has one address for notifications on this site, which somebody of the office may be using for
// the staff app too. So it is shared and never given up here: what is on for the tenant is what the server has.
async function address(key) {
  const reg = await ready();
  const has = await reg.pushManager.getSubscription();
  const bytes = keyBytes(key);
  const same = has && new Uint8Array(has.options.applicationServerKey || []).join() === bytes.join();
  if (same) return has;
  await has?.unsubscribe();
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
}
const turnOn = async () => {
  const { enabled, key } = await api.get('/portal/push/key');
  if (!enabled) throw new Error('Notifications are not ready yet. Please try again later.');
  await api.post('/portal/push/on', { subscription: (await address(key)).toJSON(), device: ua });
  keep(WANTED, '1');
};

export async function noticesOn() {
  if (!canNotify() || permission() !== 'granted') return false;
  const sub = await mine();
  return !!sub && (await api.post('/portal/push/mine', { endpoint: sub.endpoint })).on;
}
/** From a tap: the phone asks them, and only then. */
export async function noticesStart() {
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') throw new Error(answer === 'denied' ? 'Notifications are blocked for this app. You can allow them in your phone’s settings.' : 'Nothing changed. Tap again when you are ready.');
  await turnOn();
  await api.post('/portal/push/test');
}
export async function noticesStop() {
  const sub = await mine();
  if (sub) await api.post('/portal/push/off', { endpoint: sub.endpoint });
  keep(WANTED, null);
}
/** Signing out: this phone stops hearing about this tenant, and starts again when they are back. */
export async function noticesLeave() {
  const sub = canNotify() && permission() === 'granted' && await mine().catch(() => null);
  if (sub) await api.post('/portal/push/off', { endpoint: sub.endpoint }).catch(() => {});
}
export const noticesReturn = async () => { if (kept(WANTED) && canNotify() && permission() === 'granted') await turnOn().catch(() => {}); };

// ---------- opened, and opened again ----------

let pass = null;
/** Tell the server the app is open, and get the pass its files need on an iPhone. */
export const appOpened = () => (inApp() ? api.post('/portal/app').then((r) => { pass = r.pass; }).catch(() => {}) : Promise.resolve());
/** The address of a file of the tenant's own. An iPhone opens it outside the app, so there it carries the pass. */
export const fileUrl = (path) => `/api/portal${path}${pass && onIphone && inApp() ? `${path.includes('?') ? '&' : '?'}pass=${pass}` : ''}`;

/** Runs `fn` when they come back to the page after a while away: an app stays open for days. */
export function useReturn(fn, after = 60000) {
  useEffect(() => {
    let left = Date.now();
    const seen = () => { if (document.visibilityState !== 'visible') left = Date.now(); else if (Date.now() - left > after) { left = Date.now(); fn(); } };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  });
}
