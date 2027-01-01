import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Bell, BellRing, Check, CheckCircle2, Copy, Ellipsis, Loader2, Menu, Share, Smartphone, SquarePlus, X } from 'lucide-react';
import { permission } from '../../lib/push';
import { canNotify, firstTime, fromStore, inApp, later, noticesOn, noticesStart, noticesStop, onIphone, putOff, useInstall, wayHere } from '../../lib/tenantApp';
import { CARD, PLAIN, PRIMARY, ErrorLine } from './ui';

// Putting the portal on the tenant's phone as an app, and its notifications (lib/tenantApp.js).

// What they will see, drawn small, so they know it when it comes.
const Key = ({ icon: Ico }) => <span className="inline-grid size-7 shrink-0 place-items-center rounded-lg border border-stroke bg-surface-2 align-middle text-p1"><Ico size={16} /></span>;
const Row = ({ icon: Ico, children }) => <span className="mt-1.5 flex items-center justify-between gap-3 rounded-xl border border-stroke bg-surface-2 px-3 py-2 font-medium">{children}{Ico && <Ico size={18} className="text-p1" />}</span>;
const Step = ({ n, children }) => (
  <li className="flex items-start gap-3">
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-p1/12 text-sm font-semibold text-p1">{n}</span>
    <div className="min-w-0 flex-1 pt-0.5">{children}</div>
  </li>
);

const BUTTON = { share: [Share, 'Share'], dots: [Ellipsis, 'the three dots'], menu: [Menu, 'the menu'] };
const SPOT = {
  bottom: { arrow: 'bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] left-1/2 -translate-x-1/2 flex-col', card: 'justify-start pb-28', Ico: ArrowDown },
  'bottom-right': { arrow: 'bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] right-4 flex-col items-end', card: 'justify-start pb-28', Ico: ArrowDown },
  'top-right': { arrow: 'top-[calc(env(safe-area-inset-top)+0.75rem)] right-3 flex-col-reverse items-end', card: 'justify-end pt-28', Ico: ArrowUp },
};

// The browser's own buttons are on the other side of a phone set to one of these languages.
const MIRRORED = /^(ar|fa|he|ur)\b/.test(navigator.language || '');

/** The arrow, moving, at the edge of the page nearest to the browser's own button. */
function Arrow({ way }) {
  const { arrow, Ico } = SPOT[way.at];
  const [Pic, name] = BUTTON[way.tap];
  return (
    <div dir={MIRRORED ? 'rtl' : 'ltr'} className={`pointer-events-none absolute flex items-center gap-1.5 ${arrow}`}>
      <span dir={document.documentElement.dir} className="flex items-center gap-2 whitespace-nowrap rounded-full bg-[#fff] px-3.5 py-1.5 text-sm font-semibold text-[#1b1730] shadow-xl">Tap {name} <Pic size={17} className="text-[#7c3aed]" /></span>
      <span className="grid size-12 animate-bounce place-items-center rounded-full bg-gradient-to-b from-p1 to-p2 text-[#fff] shadow-xl motion-reduce:animate-none"><Ico size={28} strokeWidth={2.75} /></span>
    </div>
  );
}

function Steps({ way }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(`${location.origin}/app`); setCopied(true); } catch { /* they can type it: it is written there */ } };
  if (!way.at) {
    const other = way.tap === 'safari' ? 'Safari' : 'Chrome';
    return (
      <>
        <Step n={1}>This browser cannot do it. Copy this address:
          <button type="button" onClick={copy} className="mt-1.5 flex w-full items-center justify-between gap-3 rounded-xl border border-stroke bg-surface-2 px-3 py-2 text-left font-medium"><span className="truncate">{location.host}/app</span><span className="flex shrink-0 items-center gap-1 text-p1">{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy</>}</span></button>
        </Step>
        <Step n={2}>Open <b>{other}</b> on your phone, paste the address, and sign in. It will show you the rest.</Step>
      </>
    );
  }
  const [Pic, name] = BUTTON[way.tap];
  const behind = onIphone && way.tap === 'dots';
  const first = <Step n={1}>Tap <b>{name}</b> <Key icon={Pic} />, where the arrow points.{behind && <span className="block text-xs text-mute">You see <Share size={12} className="inline" /> there instead? Tap that, and skip step 2.</span>}</Step>;
  if (!onIphone) {
    return (
      <>
        {first}
        <Step n={2}>Tap this line (it may say <b>Install app</b>):<Row icon={SquarePlus}>Add to Home screen</Row></Step>
        <Step n={3}>Tap <b>Install</b> or <b>Add</b>. It is on your phone.</Step>
      </>
    );
  }
  const n = behind ? 3 : 2;
  return (
    <>
      {first}
      {behind && <Step n={2}>Tap this line:<Row icon={Share}>Share</Row></Step>}
      <Step n={n}>Scroll down and tap this line:<Row icon={SquarePlus}>Add to Home Screen</Row></Step>
      <Step n={n + 1}>Tap <b>Add</b> at the top. It is on your phone.</Step>
    </>
  );
}

/** The guide over the whole page. Android's own question comes with one press, whenever the browser offers it. */
function Guide({ how, install, onClose, onDone }) {
  const [way] = useState(wayHere);
  const press = how === 'button';
  const spot = !press && SPOT[way.at];
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className={`fixed inset-0 z-[80] flex flex-col items-center bg-black/70 p-3 ${spot ? spot.card : 'justify-center'}`}>
      <div role="dialog" aria-label="Put this on your phone" className={`${CARD} w-full max-w-md space-y-4 overflow-y-auto shadow-2xl`}>
        <div className="flex items-start gap-3">
          <Picture />
          <div className="min-w-0 flex-1">
            <p className="text-lg font-medium leading-snug">Put this on your phone</p>
            <p className="text-sm text-mute">Then it opens like any other app.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="-m-1 grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-mute/10"><X size={18} /></button>
        </div>
        {press ? (
          <button type="button" onClick={install} className={`${PRIMARY} w-full`}><Smartphone size={16} /> Put it on my phone</button>
        ) : (
          <>
            <ol className="space-y-3 text-sm"><Steps way={way} /></ol>
            {way.at && <p className="text-xs text-mute">Then open it from your home screen. If it asks, sign in again the same way.</p>}
          </>
        )}
        <div className="flex gap-2">
          {!press && way.at && <button type="button" onClick={onDone} className={`${PLAIN} flex-1`}>I did it</button>}
          <button type="button" onClick={onClose} className={`${PLAIN} flex-1`}>Not now</button>
        </div>
      </div>
      {spot && <Arrow way={way} />}
    </div>
  );
}

const Picture = () => <img src="/icons/home-192.png" alt="" className="size-12 shrink-0" />;

/** The offer to put it on the phone. `always`: in Account it stays, whatever they said on Home. `first`: the guide opens by itself, once. */
export function GetApp({ always = false, first = false }) {
  const { how, install } = useInstall();
  const can = !!how && how !== 'in' && how !== 'done';
  const [hidden, setHidden] = useState(() => !always && putOff());
  const [open, setOpen] = useState(() => first && can && !putOff() && firstTime());
  if (!how || how === 'in' || hidden) return null;
  if (how === 'done') {
    return <div className={`${CARD} flex items-center gap-3`}><CheckCircle2 size={22} className="shrink-0 text-ok" /><p className="text-sm">It is on your phone. Open it from your home screen.</p></div>;
  }
  const enough = () => { later(); setOpen(false); if (!always) setHidden(true); };
  return (
    <div className={`${CARD} space-y-4`}>
      <div className="flex items-start gap-3">
        <Picture />
        <div className="min-w-0 flex-1">
          <p className="font-medium">Put this on your phone as an app</p>
          <p className="text-sm text-mute">It opens with one tap and can notify you. It is free, and there is nothing to get from a store.</p>
        </div>
        {!always && <button type="button" onClick={enough} aria-label="Not now" className="-m-1 grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-mute/10"><X size={17} /></button>}
      </div>
      <button type="button" onClick={() => (how === 'button' ? install() : setOpen(true))} className={`${PRIMARY} w-full`}><Smartphone size={16} /> Put it on my phone</button>
      {open && createPortal(<Guide how={how} install={install} onClose={() => setOpen(false)} onDone={enough} />, document.body)}
    </div>
  );
}

/** Notifications on this phone. On Home only while nobody has answered; in Account it is a switch. */
export function Notices({ always = false }) {
  const [on, setOn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(false);
  const can = canNotify();
  useEffect(() => { if (can) noticesOn().then(setOn).catch(() => setOn(false)); }, []);
  const go = async () => {
    setBusy(true); setError('');
    try { if (on) await noticesStop(); else await noticesStart(); setOn(!on); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  if (!always) {
    if (!can || !inApp() || on !== false || hidden || permission() === 'denied') return null;
    return (
      <div className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><BellRing size={18} className="text-p1" /> Get told right away</p>
        <p className="text-sm text-mute">When the office answers you, a repair visit is set, or a payment is recorded.</p>
        <ErrorLine error={error} />
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={go} className={PRIMARY}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Turn on notifications'}</button>
          <button type="button" onClick={() => setHidden(true)} className={PLAIN}>Not now</button>
        </div>
      </div>
    );
  }
  if (fromStore() && !can) return null; // a page inside such an app gets none
  return (
    <div className={`${CARD} space-y-3`}>
      <div className="flex items-center gap-3">
        <p className="flex flex-1 items-center gap-2 font-medium"><Bell size={17} className="text-p1" /> Notifications on this phone</p>
        {can && on !== null && (
          <button type="button" role="switch" aria-checked={on} aria-label="Notifications on this phone" disabled={busy} onClick={go} className={`relative h-7 w-12 shrink-0 rounded-full transition ${on ? 'bg-p1' : 'bg-mute/35'} disabled:opacity-60`}>
            <span className={`absolute top-1 size-5 rounded-full bg-white shadow transition-all ${on ? 'left-6' : 'left-1'}`} />
          </button>
        )}
      </div>
      <p className="text-sm text-mute">{can ? 'When the office answers you, a repair visit is set, a document is shared, or a payment is recorded.'
        : onIphone ? 'Put the app on your phone first, as shown above. Then open it from your home screen and turn them on here.' : 'This browser cannot show notifications.'}</p>
      <ErrorLine error={error} />
    </div>
  );
}
