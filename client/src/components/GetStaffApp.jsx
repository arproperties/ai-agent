import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, MapPin, Smartphone, X } from 'lucide-react';
import { api } from '../lib/api';
import { iphoneKey } from '../lib/iphonePlace';
import { inApp } from '../lib/phoneApp';

const AGENT = navigator.userAgent;
const KIND = inApp() ? '' : /Android/.test(AGENT) ? 'android' : /iPad|iPhone|iPod/.test(AGENT) || (/Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1) ? 'ios' : '';
const STORE = 'https://apps.apple.com/us/app/traccar-client/id843156974';
const HEARD = 15 * 60; // it says something every minute while it is on
const hour = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const CARD = 'flex w-full items-center gap-3 rounded-2xl border border-p1/40 bg-p1/10 p-4 text-left';
const BUTTON = 'mt-2 flex min-h-11 w-full items-center justify-center rounded-xl px-4 text-sm font-medium';

/** Opens Traccar Client and tells it where to send this phone's place, and as whom. It asks before it takes it. */
const connect = (key) => `org.traccar.client://connect?${new URLSearchParams({ url: `${window.location.origin}/api/phone/place`, id: key, accuracy: 'high', interval: 60, distance: 100, stop_detection: false, buffer: true })}`;

/**
 * For somebody on the staff who has JNRPro in a phone's browser, which says nothing once it is closed. On Android: the
 * installed app (public/phone.html). On an iPhone: a free app from the App Store next to it (server/phoneApp.js, /place).
 */
export default function GetStaffApp() {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const look = () => api.get('/my-location/phone').then(setD).catch(() => {});
  useEffect(() => { if (KIND) look(); }, []);
  if (!d?.must) return null;
  if (KIND === 'android') return d.android ? (
    <a href="/phone.html" className={CARD}>
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-p1/20 text-p1"><Smartphone size={18} /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Install the JNRPro app</span><span className="block text-xs text-mute">It rings for new jobs, and works with the phone locked.</span></span>
    </a>
  ) : null;
  const on = !!d.heard && d.now - d.heard < HEARD;
  return (
    <>
      {!on && (
        <button onClick={() => setOpen(true)} className={CARD}>
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-p1/20 text-p1"><MapPin size={18} /></span>
          {d.heard
            ? <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Your location app has stopped</span><span className="block text-xs text-mute">Open Traccar Client once, and it goes on.</span></span>
            : <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Keep my location on</span><span className="block text-xs text-mute">Also with JNRPro closed or the phone locked. Three steps, once.</span></span>}
        </button>
      )}
      {open && createPortal(<Steps d={d} on={on} look={look} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Steps({ d, on, look, onClose }) {
  const [key, setKey] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    iphoneKey(true).then(setKey).catch((e) => setErr(e.message));
    const t = setInterval(look, 4000);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label="Keep my location on" className="fixed inset-0 z-[70] flex items-end justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md sm:items-center">
      <div className="rise my-auto w-full max-w-sm rounded-3xl border border-stroke bg-surface p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-lg font-medium">Keep my location on</p>
          <button onClick={onClose} aria-label="Close" className="-mr-2 -mt-1 grid size-10 place-items-center rounded-full hover:bg-white/10"><X size={18} /></button>
        </div>
        <p className="mt-1 text-sm text-mute">An iPhone needs one more free app for this: Traccar Client, made by another company. It sends your location to JNRPro.</p>
        <ol className="mt-4 list-decimal space-y-4 pl-5 text-sm">
          <li>Get Traccar Client in the App Store.<a href={STORE} target="_blank" rel="noreferrer" className={`${BUTTON} border border-stroke`}>Open the App Store</a></li>
          <li>Come back here and press Connect. In Traccar Client press OK.<a href={key ? connect(key) : undefined} aria-disabled={!key} className={`${BUTTON} bg-gradient-to-br from-p1 to-p2 text-white ${key ? '' : 'opacity-50'}`}>Connect</a></li>
          <li>There, turn on Continuous tracking. Pick Allow While Using App. When it asks again later, pick Change to Always Allow.</li>
        </ol>
        {err && <p className="mt-3 text-sm text-bad">{err}</p>}
        <p className={`mt-4 flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm ${on ? 'border-ok/40 bg-ok/10' : 'border-stroke text-mute'}`}>{on ? <><Check size={16} className="shrink-0 text-ok" /> It works. JNRPro hears this phone.</> : 'Nothing heard from this phone yet.'}</p>
        <ul className="mt-4 space-y-1.5 text-xs text-mute">
          <li>Do not swipe Traccar Client away. After the phone was off, open it once.</li>
          <li>Who sees it: your manager and the office.</li>
          {d.hours[0] === d.hours[1] ? <li>Day and night, until you sign out.</li> : <li>With JNRPro closed: only from {hour(d.hours[0])} to {hour(d.hours[1])}, or while you are on a job. At other times nothing is saved.</li>}
          <li>After you sign out nothing is saved. To stop the app itself, turn Continuous tracking off.</li>
        </ul>
      </div>
    </div>
  );
}
