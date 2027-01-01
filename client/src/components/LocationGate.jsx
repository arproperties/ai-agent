import { Loader2, LogOut, MapPin, MapPinOff } from 'lucide-react';
import { useWhereabouts } from '../lib/whereabouts';
import { appKind, canOpenSwitch, inApp } from '../lib/phoneApp';

const hour = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const PHONE = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1) ? 'apple' : /Android/.test(navigator.userAgent) ? 'android' : 'computer';

// What stands on the page Android opens for the second yes, so that it is known before it comes.
const CHOICES = ['Allow all the time', 'Allow only while using the app', 'Ask every time', 'Don’t allow'];

/** What is kept, for how long and who sees it. */
function Kept({ app, hours, small }) {
  return (
    <ul className={`mt-4 space-y-1.5 text-left ${small ? 'px-1 text-xs text-mute' : 'rounded-2xl border border-stroke px-4 py-3 text-sm text-txt/85'}`}>
      <li>Saved: where you are, where you went, how long you stayed, and whether the phone is moving, for 30 days.</li>
      <li>Who sees it: your manager and the office.</li>
      {!app && <li>Only while JNRPro is open. When you close it, it stops.</li>}
      {app && <li>Your phone shows a notice at the top while it is on.</li>}
      {app && hours && (hours[0] === hours[1] ? <li>Day and night, until you sign out.</li> : <li>With JNRPro closed: only from {hour(hours[0])} to {hour(hours[1])}, or while you are on a job. At other times nothing is saved.</li>)}
    </ul>
  );
}

/** The installed app on Android, when one press was not enough: what is missing, and how to do it. It goes on by itself. */
function StillMissing({ state }) {
  if (state === 'switch') {
    return (
      <ol className="mt-4 list-decimal space-y-1.5 rounded-2xl border border-stroke py-3 pl-8 pr-4 text-left text-sm">
        <li>Swipe down from the top of the screen.</li><li>Press Location, so that it lights up.</li><li>JNRPro then opens by itself.</li>
      </ol>
    );
  }
  if (state === 'blocked') {
    return (
      <ol className="mt-4 list-decimal space-y-1.5 rounded-2xl border border-stroke py-3 pl-8 pr-4 text-left text-sm">
        <li>Press the button. If your phone asks, press While using the app.</li><li>If it opens the settings, press Permissions, then Location.</li><li>Pick Allow all the time, and turn on Use precise location.</li><li>Go back. JNRPro then opens by itself.</li>
      </ol>
    );
  }
  return (
    <>
      <ul className="mt-4 space-y-2 rounded-2xl border border-stroke px-4 py-3 text-left text-sm">
        {CHOICES.map((c, i) => (
          <li key={c} className={`flex items-center gap-2.5 ${i ? 'text-mute' : 'font-medium'}`}>
            <span className={`grid size-4 shrink-0 place-items-center rounded-full border-2 ${i ? 'border-stroke' : 'border-p1'}`}>{!i && <span className="size-2 rounded-full bg-p1" />}</span>{c}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm">Pick the first one on the next page and go back. JNRPro then opens by itself.</p>
    </>
  );
}

/**
 * Work in JNRPro is done with the location on (server/whereabouts.js): until it is, this stands in front of the app.
 * It says what is kept and who sees it, before the phone asks its own question. Not for the admins, and not for tenants.
 * In the installed app the first lines and the button are as the Play Store wants them ("location", "when the app is
 * closed", what for, and a clear yes); the way to say no is to sign out.
 */
export default function LocationGate({ onLogout }) {
  const { state, hours, turnOn, openSettings } = useWhereabouts();
  const app = inApp();
  if (!['ask', 'asking', 'blocked', 'always', 'asking-always', 'switch'].includes(state)) return null;
  const android = appKind() === 'android';
  const second = state === 'always' || state === 'asking-always';
  const blocked = state === 'blocked' || state === 'switch';
  const title = state === 'switch' ? 'Your phone’s location is switched off' : blocked ? 'Location is off' : second ? 'One more: Allow all the time' : 'Turn on your location';
  const about = state === 'switch' ? 'JNRPro may use it, but it is off for the whole phone.'
    : blocked ? 'JNRPro opens for work only with the location on.'
      : second ? 'JNRPro collects location data to show your manager which property you are at while you work, even when the app is closed or not in use. Your phone asks for that by itself.'
        : app ? 'JNRPro collects location data to show your manager which property you are at, when you were there for a job and how long you stayed, even when the app is closed or not in use.'
          : 'JNRPro needs it while you work. Your phone asks you next: press Allow.';
  return (
    <div role="dialog" aria-modal="true" aria-label="Location" className="fixed inset-0 z-[80] flex justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md">
      <div className="rise mb-0 mt-auto h-fit w-full max-w-sm sm:my-auto rounded-3xl border border-stroke bg-surface p-6 text-center shadow-2xl">
        <span className={`mx-auto grid size-14 place-items-center rounded-full ${blocked ? 'bg-bad/15 text-bad' : 'bg-p1/15 text-p1'}`}>{blocked ? <MapPinOff size={26} /> : <MapPin size={26} />}</span>
        <p className="mt-4 text-lg font-medium">{title}</p>
        <p className="mt-1.5 text-sm text-mute">{about}</p>
        {android && ['ask', 'asking'].includes(state) && (
          <ol className="mt-4 list-decimal space-y-1.5 rounded-2xl border border-p1/40 bg-p1/5 py-3 pl-8 pr-4 text-left text-sm font-medium">
            <li>Press While using the app.</li><li>Then press Allow all the time, and go back.</li>
          </ol>
        )}
        {android && (blocked || second) ? <StillMissing state={state} /> : blocked ? (
          <ol className="mt-4 list-decimal space-y-1.5 rounded-2xl border border-stroke py-3 pl-8 pr-4 text-left text-sm">
            {app && PHONE === 'apple' && <><li>Press Open settings, then Location.</li><li>Pick Always, and turn on Precise Location.</li><li>Come back here.</li></>}
            {!app && PHONE === 'apple' && <><li>Open Settings, then Privacy & Security, then Location Services, and turn it on.</li><li>In that list open Safari Websites (or JNRPro). Pick While Using the App, and turn on Precise Location.</li><li>Come back here and press Try again.</li></>}
            {!app && PHONE === 'android' && <><li>Swipe down from the top and turn on Location.</li><li>In Chrome press the icon left of the address, then Permissions, then Location, and Allow.</li><li>Come back here and press Try again.</li></>}
            {PHONE === 'computer' && <><li>Press the icon left of the address at the top.</li><li>Set Location to Allow.</li><li>Come back here and press Try again.</li></>}
          </ol>
        ) : (
          !android && <Kept app={app} hours={hours} />
        )}
        <button onClick={(app && blocked && !android) || (state === 'switch' && canOpenSwitch()) ? openSettings : turnOn} disabled={state === 'asking' && !app} className="mt-5 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-br from-p1 to-p2 px-4 py-3 text-base font-medium text-white active:scale-[0.98] disabled:opacity-60">
          {state.startsWith('asking') ? <><Loader2 size={18} className="animate-spin" /> Press Allow on your phone</>
            : state === 'switch' ? (canOpenSwitch() ? 'Turn on location' : 'Try again')
              : blocked && !android ? (app ? 'Open settings' : 'Try again')
                : <><MapPin size={18} /> {second ? 'Allow all the time' : app && !blocked ? 'Agree and turn on location' : 'Turn on location'}</>}
        </button>
        {android && (state === 'blocked' || second) && <button onClick={openSettings} className="mt-2 w-full px-4 py-2 text-sm font-medium text-p1">The page does not open? Open settings</button>}
        {android && ['ask', 'asking'].includes(state) && <Kept app={app} hours={hours} small />}
        <button onClick={onLogout} className="mt-2 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm text-mute hover:text-txt"><LogOut size={14} /> Sign out</button>
      </div>
    </div>
  );
}
