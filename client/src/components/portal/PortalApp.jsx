import { useEffect, useState } from 'react';
import { CreditCard, FileText, Home, Loader2, LogOut, MessageSquare, UserRound, Wrench } from 'lucide-react';
import { api } from '../../lib/api';
import { PortalHome, Payments, Repairs, Documents, Messages, Account } from './PortalPages';
import { BOX, CARD, PRIMARY, ErrorLine } from './ui';

// The tenant portal (/portal): a tenant's own account, apart from the staff app. Signing in is
// its own (server/portal.js), with a cookie only /api/portal sees. /portal/invite/<key> is where an
// invited tenant chooses their password. Each section is a path of its own (/portal/payments…),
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
  return SECTIONS.some(([k]) => k === s) ? s : 'home';
};

function Frame({ children }) {
  return (
    <div className="relative z-[60] h-full overflow-y-auto bg-bg text-txt">
      <div className="mx-auto max-w-md px-4 pb-16 pt-12">
        <p className="text-center text-sm font-semibold tracking-[0.2em] text-p1">JNRPRO</p>
        <h1 className="mt-1 text-center text-2xl font-semibold">Tenant portal</h1>
        {children}
        <p className="mt-6 text-center text-xs text-mute"><a href="/privacy.html" target="_blank" rel="noreferrer" className="underline">Privacy policy</a></p>
      </div>
    </div>
  );
}

function Login({ onIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.post('/portal/auth/login', { email, password }); onIn(); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <Frame>
      <form onSubmit={go} className={`${CARD} mt-8 space-y-4`}>
        <label className="block"><span className="mb-1.5 block text-sm">Email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required className={BOX} /></label>
        <label className="block"><span className="mb-1.5 block text-sm">Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className={BOX} /></label>
        <ErrorLine error={error} />
        <button disabled={busy} className={`${PRIMARY} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Sign in'}</button>
        <button type="button" onClick={() => setForgot(!forgot)} className="w-full text-center text-sm text-p3 hover:underline">Forgot your password, or never set one?</button>
        {forgot && <p className="rounded-xl border border-stroke p-3 text-sm text-mute">Please call or text the leasing office. They will send you a private link to choose a new password.</p>}
      </form>
    </Frame>
  );
}

function Invite({ token, onIn }) {
  const [who, setWho] = useState(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get(`/portal/auth/invite/${encodeURIComponent(token)}`).then(setWho).catch((e) => setWho({ error: e.message })); }, [token]);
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
    <Frame>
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

function Shell({ me, onOut }) {
  const [section, setSection] = useState(sectionOf);
  const [unread, setUnread] = useState(0);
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
  const out = async () => { await api.post('/portal/auth/logout').catch(() => {}); onOut(); };
  const page = { home: <PortalHome go={go} onUnread={setUnread} />, payments: <Payments go={go} />, repairs: <Repairs />, documents: <Documents />, messages: <Messages />, account: <Account onOut={out} /> }[section];

  return (
    <div className="relative z-[60] flex h-full flex-col bg-bg text-txt md:flex-row">
      {/* Beside the page on a computer; along the bottom on a phone. */}
      <nav className="hidden w-60 shrink-0 flex-col border-r border-stroke bg-surface p-4 md:flex print:hidden">
        <p className="text-xs font-semibold tracking-[0.2em] text-p1">JNRPRO</p>
        <p className="text-lg font-semibold">Tenant portal</p>
        <div className="mt-6 space-y-1">
          {SECTIONS.map(([k, l, Ico]) => (
            <button key={k} onClick={() => go(k)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm ${section === k ? 'bg-p1/12 font-medium text-p1' : 'text-txt/80 hover:bg-black/5'}`}>
              <Ico size={18} /> {l}
              {k === 'messages' && unread > 0 && <span className="ml-auto rounded-full bg-p1 px-1.5 text-[11px] text-white">{unread}</span>}
            </button>
          ))}
        </div>
        <div className="mt-auto border-t border-stroke pt-3 text-sm">
          <p className="truncate font-medium">{me.name}</p>
          <p className="truncate text-xs text-mute">{me.email}</p>
          <button onClick={out} className="mt-2 flex items-center gap-1.5 text-mute hover:text-txt"><LogOut size={15} /> Sign out</button>
        </div>
      </nav>
      <header className="flex items-center gap-2 border-b border-stroke bg-surface px-4 py-3 md:hidden print:hidden">
        <span className="text-xs font-semibold tracking-[0.2em] text-p1">JNRPRO</span>
        <span className="flex-1 truncate text-sm text-mute">{SECTIONS.find(([k]) => k === section)[1]}</span>
        <button onClick={() => go('account')} aria-label="Account" className="grid size-9 place-items-center rounded-full bg-p1/12 text-p1"><UserRound size={18} /></button>
      </header>
      <main id="portal-main" className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 pb-28 pt-5 sm:px-6 md:pb-12 md:pt-8">{page}</div>
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-stroke bg-surface pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
        {SECTIONS.filter(([k]) => k !== 'account').map(([k, l, Ico]) => (
          <button key={k} onClick={() => go(k)} className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${section === k ? 'text-p1' : 'text-mute'}`}>
            <Ico size={20} /> {l}
            {k === 'messages' && unread > 0 && <span className="absolute right-[22%] top-1 size-2 rounded-full bg-p1" />}
          </button>
        ))}
      </nav>
    </div>
  );
}

export default function PortalApp() {
  const invite = /^\/portal\/invite\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1];
  const [me, setMe] = useState(undefined);
  const check = () => api.get('/portal/auth/me').then((r) => setMe(r.account)).catch(() => setMe(null));
  useEffect(() => {
    Object.assign(document.documentElement.dataset, { theme: 'light', mode: 'light' });
    document.title = 'Tenant portal';
    if (!invite) check();
  }, []);
  // A tenant's session ending (signed out elsewhere, or access turned off) brings back the sign-in.
  useEffect(() => {
    const gone = () => setMe(null);
    window.addEventListener('jarvis:signedout', gone);
    return () => window.removeEventListener('jarvis:signedout', gone);
  }, []);

  if (invite && me === undefined) return <Invite token={invite} onIn={check} />;
  if (me === undefined) return <div className="grid h-full place-items-center bg-bg"><Loader2 className="animate-spin text-mute" /></div>;
  if (!me) return <Login onIn={check} />;
  return <Shell me={me} onOut={() => { window.history.replaceState(null, '', '/portal'); setMe(null); }} />;
}
