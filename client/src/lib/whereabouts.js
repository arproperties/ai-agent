import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import * as words from './say';
import { iphoneKey } from './iphonePlace';
import { follow, inApp, openPhoneSettings, placeAllowed, unfollow } from './phoneApp';

// Where this phone is, for a staff member (server/whereabouts.js). While the admin has it on, the app opens only with the
// location on. The phone's own question comes once; the app cannot answer it for anybody, and says plainly what is kept.
//
// While the app is on the screen the phone is followed: a place is sent when it moved, and once a minute when it did not,
// so how long somebody stays is known. With a web page in the background the phone says nothing, and nothing is sent.
//
// In the installed app (lib/phoneApp.js) the phone says it itself, page or no page. This page then only listens: what it
// hears while somebody looks at it, it sends too, so the place is there at once when they open it, whatever the hour.

const SAID_YES = 'jnrpro:location'; // this device was allowed before: go straight to the phone's own question
const EVERY = 60_000;
const MOVED = 15; // meters
const SETTLE = 15_000; // the first readings are rough: give it this long to find itself
const far = (a, b) => Math.hypot((a.lat - b.lat) * 111_320, (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180));
const kept = { get: () => { try { return localStorage.getItem(SAID_YES) === '1'; } catch { return false; } }, set: (on) => { try { if (on) localStorage.setItem(SAID_YES, '1'); else localStorage.removeItem(SAID_YES); } catch { /* asked again next time */ } } };

// Whether the phone is moving, from its motion sensors: a second counts as moving when it is shaken or turned enough, as it
// is in the hand or the pocket of somebody walking about, and not when it lies on a table. Not every device has them, and an
// iPhone asks for them on a tap: without them the place is still sent, and nothing is said about motion.
const motion = { on: false, moved: 0, felt: 0, sum: 0, n: 0, turn: 0, second: 0 };
function feel(e) {
  const a = e.acceleration; const g = e.accelerationIncludingGravity; const r = e.rotationRate;
  const size = (v) => Math.hypot(v.x || 0, v.y || 0, v.z || 0);
  const push = a && a.x !== null ? size(a) : g && g.x !== null ? Math.abs(size(g) - 9.81) : null;
  if (push === null) return;
  const s = Math.floor(Date.now() / 1000);
  if (s !== motion.second) {
    if (motion.n) { motion.felt += 1; if (Math.sqrt(motion.sum / motion.n) > 0.45 || motion.turn / motion.n > 14) motion.moved += 1; }
    Object.assign(motion, { second: s, sum: 0, n: 0, turn: 0 });
  }
  motion.sum += push * push; motion.n += 1;
  if (r) motion.turn += Math.hypot(r.alpha || 0, r.beta || 0, r.gamma || 0);
}
function listen() { if (!motion.on && 'DeviceMotionEvent' in window) { motion.on = true; window.addEventListener('devicemotion', feel); } }
function deaf() { if (motion.on) window.removeEventListener('devicemotion', feel); Object.assign(motion, { on: false, moved: 0, felt: 0, sum: 0, n: 0, turn: 0 }); }
/** An iPhone gives its motion only when asked from a tap. */
const needsTap = () => typeof window.DeviceMotionEvent?.requestPermission === 'function';
const askMotion = () => { if (needsTap()) window.DeviceMotionEvent.requestPermission().then((r) => { if (r === 'granted') listen(); }).catch(() => {}); else listen(); };

let sharing = false;
const ears = new Set();
const share = (on) => { if (on !== sharing) { sharing = on; ears.forEach((f) => f()); } };
/** Whether this phone is saying where it is right now, for the line in the settings menu. */
export const useSharing = () => useSyncExternalStore((f) => { ears.add(f); return () => ears.delete(f); }, () => sharing);

/** 'free': nothing to ask. 'ask', 'asking', 'blocked': the app waits behind the question. 'finding': allowed, no place yet. 'on': it is shared. */
export function useWhereabouts() {
  const [state, setState] = useState('free');
  const [hours, setHours] = useState(null);
  const go = useRef(() => {});
  useEffect(() => {
    let gone = false; let watch = null; let last = null; let best = null; let since = 0; let beat = null; let must = false; let allowed = false; let perm = null; let asked = false; let going = false;
    const tell = (body) => api.put('/my-location', body).catch(() => {}); // no signal: the next one says it
    const send = (p) => { last = { ...p, t: Date.now() }; const { moved, felt } = motion; motion.moved = 0; motion.felt = 0; return tell({ lat: p.lat, lng: p.lng, accuracy: p.accuracy, ...(felt ? { moved, felt } : {}) }); };
    const stop = () => { if (watch !== null) navigator.geolocation.clearWatch(watch); watch = null; clearInterval(beat); beat = null; share(false); deaf(); window.removeEventListener('click', tapped); };
    const heard = ({ coords }) => {
      if (gone) return;
      const p = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
      if (!allowed) { allowed = true; kept.set(true); }
      setState('on'); share(true);
      best = p;
      if (p.accuracy > 150 && Date.now() - since < SETTLE) return;
      if (!last || Date.now() - last.t >= EVERY || (far(p, last) >= Math.max(MOVED, Math.min(p.accuracy, 40)) && Date.now() - last.t >= 8000)) send(p);
    };
    const failed = (e) => {
      if (gone) return;
      if (e.code === 1) { stop(); allowed = false; setState('blocked'); tell({ state: 'off' }); return; }
      if (last || best) return; // a moment without a signal
      setState('on'); tell({ state: 'lost' }); // allowed, but the device cannot find itself: nobody is kept out for that
    };
    const tapped = () => { window.removeEventListener('click', tapped); asked = true; askMotion(); };
    const start = () => {
      if (watch !== null || gone) return;
      since = Date.now();
      if (needsTap() && !asked) window.addEventListener('click', tapped); else listen();
      watch = navigator.geolocation.watchPosition(heard, failed, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
      // Standing still, some phones say nothing more: once a minute it is asked again.
      beat = setInterval(() => {
        if (!last && best) { send(best); return; }
        if (!last || Date.now() - last.t < EVERY - 2000) return;
        navigator.geolocation.getCurrentPosition(heard, () => {}, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 25_000 });
      }, 20_000);
    };
    // The installed app: the phone's own permission, and the phone's own watch.
    const lookApp = async (press) => {
      const may = await placeAllowed(press).catch(() => 'denied');
      if (gone) return;
      if (may !== 'granted') { if (may === 'denied' || press) { setState('blocked'); tell({ state: 'off' }); } else setState('ask'); return; }
      setState((s) => (s === 'on' ? s : 'finding'));
      since = Date.now(); listen();
      if (going) return;
      going = true;
      await follow({
        giveKey: (body) => api.post('/my-location/phone', body).then((r) => r.key),
        heard: (p) => { if (document.visibilityState === 'visible') heard({ coords: { latitude: p.lat, longitude: p.lng, accuracy: p.accuracy } }); },
        failed: (code) => { if (gone) return; if (code === 'NOT_AUTHORIZED') { going = false; setState('blocked'); tell({ state: 'off' }); } else { setState('on'); tell({ state: 'lost' }); } },
        words: {
          // Said by the phone itself, in the language of the app (client/i18n/records.js has them for the translators).
          following: words.__t('Your location is on while you work.'), stopped: words.__t('Your work location is off. Tap here to turn it on again.'),
          always: words.__t('JNRPro collects your location even when the app is closed or not in use, so your manager can see which property you are at while you work. On the next page, pick the first choice: “Allow all the time”. After a restart of the phone it then also comes back by itself.'),
          signIn: words.__t('Open JNRPro and sign in again.'), jobs: words.__t('New jobs'), notices: words.__t('Messages and reminders'),
        },
      }).catch(() => { going = false; if (!gone) { setState('on'); tell({ state: 'lost' }); } });
      share(going);
    };
    const look = async () => {
      if (inApp()) { lookApp(false); return; }
      try { perm ??= await navigator.permissions?.query({ name: 'geolocation' }); } catch { perm = null; }
      if (gone) return;
      if (perm) perm.onchange = () => { if (!gone && must) { stop(); look(); } };
      if (perm?.state === 'granted') { setState((s) => (s === 'on' ? s : 'finding')); start(); }
      else if (perm?.state === 'denied') { setState('blocked'); tell({ state: 'off' }); }
      else if (kept.get()) { setState('asking'); start(); }
      else setState('ask');
    };
    go.current = (settings) => {
      if (inApp()) { if (settings) openPhoneSettings(); else { setState('asking'); lookApp(true); } return; }
      stop(); setState('asking'); asked = true; askMotion(); start();
    };
    const seen = () => {
      if (!must) return;
      if (inApp()) { if (document.visibilityState === 'visible' && !going) lookApp(false); return; } // back from the phone's settings
      if (document.visibilityState === 'hidden') stop(); else if (allowed) start();
    };
    const begin = () => api.get('/my-location').then((r) => {
      if (gone) return;
      if (!r.must) { unfollow(); return; }
      must = true;
      setHours(r.hours || null);
      iphoneKey().catch(() => {}); // a new sign-in on an iPhone that was connected before
      if (!inApp() && !navigator.geolocation) { tell({ state: 'none' }); return; }
      look();
    }).catch(() => {});
    begin();
    document.addEventListener('visibilitychange', seen);
    return () => { gone = true; stop(); if (perm) perm.onchange = null; document.removeEventListener('visibilitychange', seen); };
  }, []);
  return { state, hours, turnOn: () => go.current(), openSettings: () => go.current(true) };
}
