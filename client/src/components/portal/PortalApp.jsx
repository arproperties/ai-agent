import { useEffect, useState } from 'react';
import { CreditCard, FileText, Home, Loader2, LogOut, MessageSquare, Palette, UserRound, Wrench, X } from 'lucide-react';
import { api } from '../../lib/api';
import { dictateTo } from '../../lib/dictate';
import { accountLook } from '../../lib/theme';
import { usPhone } from '../../lib/usFormat';
import Logo from '../Logo';
import { keepPlace, myPlace, privacyOf, usePlaces } from '../../lib/place';
import { PortalHome, Payments, Repairs, Documents, Messages, Account } from './PortalPages';
import PortalInspection from './PortalInspection';
import { GetApp } from './GetApp';
import PhoneSignIn from './PhoneSignIn';
import ColorPicker from '../ColorPicker';
import LanguagePicker from '../LanguagePicker';
import { accountLang } from '../../lib/say';
import { appOpened, noticesLeave, noticesReturn, useReturn, wearApp } from '../../lib/tenantApp';
import { BOX, CARD, PRIMARY, ErrorLine } from './ui';

// The tenant portal (/portal): a tenant's own account, apart from the staff app. Signing in is
// its own (server/portal.js), with a cookie only /api/portal sees: with a phone number and a code, or an
// email and password. /portal/invite/<key> is where an invited tenant chooses that password. Each section is a path of its own (/portal/payments…),
// so the phone's back button and a bookmark work as people expect.

const SECTIONS = [
  ['home', 'Home', Home],
  ['payments', 'Payments', CreditCard],
  ['repairs', 'Repairs', Wrench],
  ['documents', 'Documents', FileText],
  ['messages', 'Messages', MessageSquare],
  ['account', 'Account', UserRound],
];
const sectionOf = () => {
  const s = window.location.pathname.split('/')[2] || 'home';
  return s === 'inspection' || SECTIONS.some(([k]) => k === s) ? s : 'home'; // the inspection is opened from Home, when there is one
};

// The property's own name over the portal; the app's when nobody knows yet which it is.
const Brand = ({ place, className = '' }) => <p className={`truncate text-p1 ${place ? 'text-sm font-semibold' : 'text-xs font-semibold tracking-[0.2em]'} ${className}`}>{place?.name || 'RILEY'}</p>;

function Frame({ children, place }) {
  return (
    <div className="relative z-[60] h-full overflow-y-auto bg-bg text-txt">
      <div className="mx-auto max-w-md px-4 pb-16 pt-[calc(env(safe-area-inset-top)+3rem)]">
        <Logo size={56} className="mx-auto" />
        <h1 translate="no" className="mt-4 text-center text-2xl font-semibold">Riley</h1>
        <p className="mt-1 truncate text-center text-sm font-semibold text-p1">{place?.name || 'Tenant portal'}</p>
        {children}
        <div className="mt-6"><LanguagePicker small /></div>
        <p className="mt-4 text-center text-xs text-mute"><a href={privacyOf(place)} target="_blank" rel="noreferrer" className="underline">Privacy policy</a></p>
      </div>
    </div>
  );
}

function Login({ onIn, gone }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [withEmail, setWithEmail] = useState(false);
  const { mine, all } = usePlaces();
  const here = mine || (all.length === 1 ? all[0] : null);
  const go = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.post('/portal/auth/login', { email, password }); onIn(); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Frame place={here}>
      {gone && <p role="status" className={`${CARD} mt-8 text-center text-sm`}>Your account is deleted. If you need one again, ask the leasing office.</p>}
      {!withEmail ? <PhoneSignIn onIn={onIn} onEmail={() => setWithEmail(true)} offices={(here ? [here] : all).filter((p) => p.phone)} /> : <form onSubmit={go} className={`${CARD} mt-8 space-y-4`}>
        <label className="block"><span className="mb-1.5 block text-sm">Email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required className={BOX} /></label>
        <label className="block"><span className="mb-1.5 block text-sm">Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className={BOX} /></label>
        <ErrorLine error={error} />
        <button disabled={busy} className={`${PRIMARY} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Sign in'}</button>
        <button type="button" onClick={() => setWithEmail(false)} className="w-full text-center text-sm text-p3 hover:underline">No password, or forgot it? Use your phone number</button>
      </form>}
      <div className="mt-4"><GetApp /></div>
    </Frame>
  );
}

function Invite({ token, onIn }) {
  const [who, setWho] = useState(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get(`/portal/auth/invite/${encodeURIComponent(token)}`).then((w) => { setWho(w); wearApp(w.place); }).catch((e) => setWho({ error: e.message })); }, [token]);
  const go = async (e) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) return setError('Choose a password of at least 8 characters.');
    if (password !== again) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      await api.post(`/portal/auth/invite/${encodeURIComponent(token)}`, { password });
      window.history.replaceState(null, '', '/portal');
      onIn();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Frame place={who?.place}>
      {!who ? <Loader2 className="mx-auto mt-12 animate-spin text-mute" /> : who.error ? <div className={`${CARD} mt-8 text-sm`}>{who.error}</div> : (
        <form onSubmit={go} className={`${CARD} mt-8 space-y-4`}>
          <div>
            <p className="text-lg font-medium">Welcome, {who.name.split(' ')[0]}</p>
            <p className="mt-1 text-sm text-mute">{who.again ? 'Choose a new password for your tenant portal.' : 'Choose a password for your tenant portal. After this, you sign in with your email and this password.'}</p>
          </div>
          <label className="block"><span className="mb-1.5 block text-sm">Email</span><input value={who.email} readOnly autoComplete="username" className={`${BOX} text-mute`} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">New password (at least 8 characters)</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Type it again</span>
            <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={BOX} /></label>
          <ErrorLine error={error} />
          <button disabled={busy} className={`${PRIMARY} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Save password and sign in'}</button>
        </form>
      )}
    </Frame>
  );
}

/** Their own colors, over the page they are on, so they see it change as they pick (the same picker is in Account). */
function Colors({ onClose }) {
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="fixed inset-0 z-[70] grid place-items-end bg-black/25 md:place-items-center" onClick={onClose}>
      <div role="dialog" aria-label="Your colors" className={`${CARD} max-h-[80%] w-full max-w-md overflow-y-auto rounded-b-none pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl md:rounded-2xl`} onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center gap-2">
          <Palette size={18} className="text-p1" /><p className="flex-1 text-lg font-medium">Your colors</p>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 place-items-center rounded-full text-mute hover:bg-mute/10"><X size={18} /></button>
        </div>
        <ColorPicker />
      </div>
    </div>
  );
}

function Shell({ me, onOut }) {
  const [section, setSection] = useState(sectionOf);
  const [unread, setUnread] = useState(0);
  const [colors, setColors] = useState(false);
  const [visit, setVisit] = useState(0); // a page looked at again starts fresh
  useEffect(() => {
    const back = () => setSection(sectionOf());
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const go = (s) => {
    if (s !== section) window.history.pushState(null, '', s === 'home' ? '/portal' : `/portal/${s}`);
    setSection(s);
    document.getElementById('portal-main')?.scrollTo({ top: 0 });
  };
  // Their app: open now, and opened again after a while (it stays in the phone's memory for days).
  const opened = () => { appOpened(); navigator.clearAppBadge?.().catch(() => {}); };
  useEffect(() => { opened(); noticesReturn(); }, []);
  useReturn(opened, 20 * 60000);
  // A notification tapped while it is open: src/sw.js says which page it is about.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    const tapped = (e) => {
      if (e.data?.type !== 'notification' || !/^\/portal(\/|$)/.test(e.data.url)) return;
      window.history.pushState(null, '', e.data.url);
      setSection(sectionOf()); setVisit((n) => n + 1);
    };
    sw?.addEventListener('message', tapped);
    return () => sw?.removeEventListener('message', tapped);
  }, []);
  const out = async () => { await noticesLeave(); await api.post('/portal/auth/logout').catch(() => {}); onOut(); };
  const page = { home: <PortalHome go={go} onUnread={setUnread} />, payments: <Payments go={go} />, repairs: <Repairs />, documents: <Documents />, messages: <Messages />, inspection: <PortalInspection go={go} />, account: <Account onOut={out} onGone={() => onOut(true)} /> }[section];

  return (
    <div className="relative z-[60] flex h-full flex-col bg-bg text-txt md:flex-row">
      {/* Beside the page on a computer; along the bottom on a phone. */}
      <nav className="hidden w-60 shrink-0 flex-col border-r border-stroke bg-surface p-4 md:flex print:hidden">
        <Brand place={me.place} />
        <p translate="no" className="text-lg font-semibold">Riley</p>
        <div className="mt-6 space-y-1">
          {SECTIONS.map(([k, l, Ico]) => (
            <button key={k} onClick={() => go(k)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm ${section === k ? 'bg-p1/12 font-medium text-p1' : 'text-txt/80 hover:bg-mute/10'}`}>
              <Ico size={18} /> {l}
              {k === 'messages' && unread > 0 && <span className="ml-auto rounded-full bg-p1 px-1.5 text-[11px] text-white">{unread}</span>}
            </button>
          ))}
        </div>
        <div className="mt-auto border-t border-stroke pt-3 text-sm">
          <p className="truncate font-medium">{me.name}</p>
          <p className="truncate text-xs text-mute"><span dir="ltr">{me.email || usPhone(me.phone)}</span></p>
          <button onClick={() => setColors(true)} className="mt-2 flex items-center gap-1.5 text-mute hover:text-txt"><Palette size={15} /> Colors</button>
          <button onClick={out} className="mt-2 flex items-center gap-1.5 text-mute hover:text-txt"><LogOut size={15} /> Sign out</button>
        </div>
      </nav>
      <header className="flex items-center gap-2 border-b border-stroke bg-surface px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] md:hidden print:hidden">
        <Brand place={me.place} className="min-w-0" />
        <span className="flex-1 shrink-0 text-sm text-mute">{SECTIONS.find(([k]) => k === section)?.[1] || 'Move-in inspection'}</span>
        <button onClick={() => setColors(true)} aria-label="Colors" className="grid size-9 place-items-center rounded-full bg-p1/12 text-p1"><Palette size={18} /></button>
        <button onClick={() => go('account')} aria-label="Account" className="grid size-9 place-items-center rounded-full bg-p1/12 text-p1"><UserRound size={18} /></button>
      </header>
      <main id="portal-main" className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 pb-28 pt-5 sm:px-6 md:pb-12 md:pt-8" key={visit}>{page}</div>
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-stroke bg-surface pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
        {SECTIONS.filter(([k]) => k !== 'account').map(([k, l, Ico]) => (
          <button key={k} onClick={() => go(k)} className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${section === k ? 'text-p1' : 'text-mute'}`}>
            <Ico size={20} /> {l}
            {k === 'messages' && unread > 0 && <span className="absolute right-[22%] top-1 size-2 rounded-full bg-p1" />}
          </button>
        ))}
      </nav>
      {colors && <Colors onClose={() => setColors(false)} />}
    </div>
  );
}

export default function PortalApp() {
  const invite = /^\/portal\/invite\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1];
  const [me, setMe] = useState(undefined);
  const [gone, setGone] = useState(false); // they have just deleted their account
  const check = () => api.get('/portal/auth/me').then((r) => { if (r.account) { accountLook(r.account.look); accountLang(r.account.lang, (lang) => api.put('/portal/lang', { lang }).catch(() => {})); keepPlace(r.account.place); wearApp(r.account.place); } dictateTo(r.account?.voice ? '/portal/dictate' : null); setMe(r.account); }).catch(() => setMe(null));
  useEffect(() => {
    wearApp(myPlace());
    if (!invite) check();
  }, []);
  // A tenant's session ending (signed out elsewhere, or access turned off) brings back the sign-in.
  useEffect(() => {
    const gone = () => api.get('/portal/auth/me').then((r) => { if (!r.account) setMe(null); }).catch(() => {});
    window.addEventListener('jarvis:signedout', gone);
    return () => window.removeEventListener('jarvis:signedout', gone);
  }, []);

  if (invite && me === undefined) return <Invite token={invite} onIn={check} />;
  if (me === undefined) return <div className="grid h-full place-items-center bg-bg"><Loader2 className="animate-spin text-mute" /></div>;
  if (!me) return <Login onIn={check} gone={gone} />;
  return <Shell me={me} onOut={(deleted) => { window.history.replaceState(null, '', '/portal'); setGone(deleted === true); setMe(null); }} />;
}
