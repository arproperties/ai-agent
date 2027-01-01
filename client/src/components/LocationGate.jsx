import { Loader2, LogOut, MapPin, MapPinOff } from 'lucide-react';
import { useWhereabouts } from '../lib/whereabouts';
import { inApp } from '../lib/phoneApp';

const hour = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const PHONE = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1) ? 'apple' : /Android/.test(navigator.userAgent) ? 'android' : 'computer';

/**
 * Work in JNRPro is done with the location on (server/whereabouts.js): until it is, this stands in front of the app.
 * It says what is kept and who sees it, before the phone asks its own question. Not for the admins, and not for tenants.
 * In the installed app the first lines and the button are as the Play Store wants them ("location", "when the app is
 * closed", what for, and a clear yes); the way to say no is to sign out.
 */
export default function LocationGate({ onLogout }) {
  const { state, hours, turnOn, openSettings } = useWhereabouts();
  const app = inApp();
  if (!['ask', 'asking', 'blocked'].includes(state)) return null;
  const blocked = state === 'blocked';
  return (
    <div role="dialog" aria-modal="true" aria-label="Location" className="fixed inset-0 z-[80] flex items-end justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md sm:items-center">
      <div className="rise w-full max-w-sm rounded-3xl border border-stroke bg-surface p-6 text-center shadow-2xl">
        <span className={`mx-auto grid size-14 place-items-center rounded-full ${blocked ? 'bg-bad/15 text-bad' : 'bg-p1/15 text-p1'}`}>{blocked ? <MapPinOff size={26} /> : <MapPin size={26} />}</span>
        <p className="mt-4 text-lg font-medium">{blocked ? 'Location is off' : 'Turn on your location'}</p>
        <p className="mt-1.5 text-sm text-mute">{blocked ? 'JNRPro opens for work only with the location on.' : app ? 'JNRPro collects location data to show your manager which property you are at, when you were there for a job and how long you stayed, even when the app is closed or not in use.' : 'JNRPro needs it while you work. Your phone asks you next: press Allow.'}</p>
        {blocked ? (
          <ol className="mt-4 list-decimal space-y-1.5 rounded-2xl border border-stroke py-3 pl-8 pr-4 text-left text-sm">
            {app && PHONE === 'apple' && <><li>Press Open settings, then Location.</li><li>Pick Always, and turn on Precise Location.</li><li>Come back here.</li></>}
            {app && PHONE === 'android' && <><li>Press Open settings, then Permissions, then Location.</li><li>Pick Allow only while using the app, and turn on precise location.</li><li>Come back here.</li></>}
            {!app && PHONE === 'apple' && <><li>Open Settings, then Privacy & Security, then Location Services, and turn it on.</li><li>In that list open Safari Websites (or JNRPro). Pick While Using the App, and turn on Precise Location.</li><li>Come back here and press Try again.</li></>}
            {!app && PHONE === 'android' && <><li>Swipe down from the top and turn on Location.</li><li>In Chrome press the icon left of the address, then Permissions, then Location, and Allow.</li><li>Come back here and press Try again.</li></>}
            {PHONE === 'computer' && <><li>Press the icon left of the address at the top.</li><li>Set Location to Allow.</li><li>Come back here and press Try again.</li></>}
          </ol>
        ) : (
          <ul className="mt-4 space-y-1.5 rounded-2xl border border-stroke px-4 py-3 text-left text-sm text-txt/85">
            <li>Saved: where you are, where you went, how long you stayed, and whether the phone is moving, for 30 days.</li>
            <li>Who sees it: your manager and the office.</li>
            {!app && <li>Only while JNRPro is open. When you close it, it stops.</li>}
            {app && <li>Also with JNRPro closed or the phone locked. The top of your phone says so while it is on.</li>}
            {app && hours && (hours[0] === hours[1] ? <li>Day and night, until you sign out.</li> : <li>With JNRPro closed: only from {hour(hours[0])} to {hour(hours[1])}, or while you are on a job. At other times nothing is saved.</li>)}
          </ul>
        )}
        <button onClick={blocked && app ? openSettings : turnOn} disabled={state === 'asking'} className="mt-5 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-br from-p1 to-p2 px-4 py-3 text-base font-medium text-white active:scale-[0.98] disabled:opacity-60">
          {state === 'asking' ? <><Loader2 size={18} className="animate-spin" /> Press Allow on your phone</> : blocked ? (app ? 'Open settings' : 'Try again') : <><MapPin size={18} /> {app ? 'Agree and turn on location' : 'Turn on location'}</>}
        </button>
        <button onClick={onLogout} className="mt-2 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm text-mute hover:text-txt"><LogOut size={14} /> Sign out</button>
      </div>
    </div>
  );
}
