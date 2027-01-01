import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, Eye, EyeOff, Loader2, Phone } from 'lucide-react';
import { api } from '../../lib/api';
import { telOf } from '../../lib/place';
import { typePhone, usPhone } from '../../lib/usFormat';
import Select from '../Select';
import { useTextedCode } from './PhoneSignIn';
import { BOX, CARD, PLAIN, PRIMARY, ErrorLine } from './ui';

// The "Email" side of the tenants' sign-in page (server/portalSignup.js): signing in with an email and a password, making
// an account with them, and a forgotten one. After "Make my account" the page is the same for everybody: it asks for the
// six digits that go to the phone or email on a lease, and says that the office lets them in when none come.

const KEY = 'jnr:signup'; // an account this device is waiting for: { key, email }
const kept = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const keep = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* a private window */ } };
export const waitsForOffice = () => !!kept()?.key;

const Wait = () => <Loader2 size={16} className="animate-spin" />;

function Password({ label, value, onChange, auto }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="block"><span className="mb-1.5 block text-sm">{label}</span>
      <span className="relative block">
        <input type={shown ? 'text' : 'password'} dir="ltr" autoComplete={auto} value={value} onChange={(e) => onChange(e.target.value)} required maxLength={200} className={`${BOX} pr-12`} />
        <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide the password' : 'Show the password'} className="absolute inset-y-0 right-0 grid w-12 place-items-center text-mute hover:text-txt">{shown ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </span></label>
  );
}

const Offices = ({ offices }) => offices.map((o) => (
  <a key={o.slug} href={telOf(o.phone)} className="mt-2 flex items-center gap-2 font-medium text-p3"><Phone size={15} className="shrink-0" /><span className="min-w-0 truncate">{offices.length > 1 && `${o.name}, `}<span dir="ltr">{usPhone(o.phone)}</span></span></a>
));

/** Seconds until another code may be asked for. */
function useWait() {
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  return [wait, setWait];
}

const CodeBox = ({ box, code, setCode }) => (
  <input ref={box} inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} maxLength={6} className={`${BOX} text-center text-2xl font-semibold tracking-[0.4em]`} />
);

export default function EmailSignIn({ onIn, offices, places, here }) {
  const [step, setStep] = useState(() => (waitsForOffice() ? 'prove' : 'in')); // in, up, prove, forgot, fresh
  const [v, setV] = useState({ place: '', name: '', unit: '', phone: '', email: kept()?.email || '', password: '' });
  const [key, setKey] = useState(() => kept()?.key || null);
  const [code, setCode] = useState('');
  const [no, setNo] = useState(false); // the office did not find them
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useWait();
  const box = useRef(null);
  const set = (k) => (x) => setV((was) => ({ ...was, [k]: x }));
  const go = (to) => { setStep(to); setError(''); setCode(''); setNo(false); };
  const run = async (fn) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const on = (fn) => (e) => { e.preventDefault(); run(fn); };
  const done = () => { keep(null); onIn(); };
  const leave = () => { keep(null); setKey(null); go('in'); };

  // While they wait, and each time they open it again: has the office said yes?
  useEffect(() => {
    if (step !== 'prove' || !key || no) return;
    let gone = false;
    const look = () => document.visibilityState === 'visible' && api.post('/portal/auth/signup/state', { key }).then(({ state }) => {
      if (gone) return;
      if (state === 'in') done();
      else if (state === 'no') { keep(null); setNo(true); }
      else if (state === 'gone') leave();
    }).catch(() => { /* no signal: the next one */ });
    look();
    const t = setInterval(look, 15_000);
    document.addEventListener('visibilitychange', look);
    return () => { gone = true; clearInterval(t); document.removeEventListener('visibilitychange', look); };
  }, [step, key, no]);

  const signIn = async () => { await api.post('/portal/auth/login', { email: v.email, password: v.password }); done(); };
  const make = async () => {
    const r = await api.post('/portal/auth/signup', { ...v, place: v.place || here?.slug });
    keep({ key: r.key, email: v.email }); setKey(r.key);
    go('prove'); setWait(r.again);
    setTimeout(() => box.current?.focus(), 50);
  };
  const prove = async () => { try { await api.post('/portal/auth/signup/enter', { key, code }); } catch (e) { setCode(''); throw e; } done(); };
  const again = async () => setWait((await api.post('/portal/auth/signup/again', { key })).again);
  const forgot = async () => { const r = await api.post('/portal/auth/forgot', { email: v.email }); go('fresh'); set('password')(''); setWait(r.again); setTimeout(() => box.current?.focus(), 50); };
  const fresh = async () => { await api.post('/portal/auth/forgot/enter', { email: v.email, code, password: v.password }); done(); };

  useTextedCode(step === 'prove' && !no, setCode);
  const place = v.place || here?.slug || '';

  const Email = <label className="block"><span className="mb-1.5 block text-sm">Email</span>
    <input type="email" dir="ltr" autoComplete="username" value={v.email} onChange={(e) => set('email')(e.target.value)} required maxLength={200} placeholder="name@gmail.com" className={BOX} /></label>;

  if (step === 'up') {
    return (
      <form onSubmit={on(make)} className={`${CARD} space-y-4`}>
        <p className="text-lg font-medium">Make your account</p>
        {places.length > 1 && <label className="block"><span className="mb-1.5 block text-sm">Property</span>
          <Select value={place} onChange={(e) => set('place')(e.target.value)} placeholder="Pick your property" options={places.map((p) => [p.slug, p.name])} className={BOX} /></label>}
        <label className="block"><span className="mb-1.5 block text-sm">Full name, as on your lease</span>
          <input autoComplete="name" value={v.name} onChange={(e) => set('name')(e.target.value)} required maxLength={120} className={BOX} /></label>
        <div className="grid grid-cols-[7rem_1fr] gap-3">
          <label className="block"><span className="mb-1.5 block text-sm">Unit</span>
            <input dir="ltr" value={v.unit} onChange={(e) => set('unit')(e.target.value)} required maxLength={20} placeholder="101" className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Mobile phone</span>
            <input type="tel" dir="ltr" autoComplete="tel-national" value={v.phone} onChange={(e) => set('phone')(typePhone(e.target.value))} required maxLength={20} placeholder="409-555-0100" className={BOX} /></label>
        </div>
        {Email}
        <Password label="Password (8 or more characters)" value={v.password} onChange={set('password')} auto="new-password" />
        <ErrorLine error={error} />
        <button disabled={busy || (places.length > 1 && !place)} className={`${PRIMARY} w-full`}>{busy ? <Wait /> : 'Make my account'}</button>
        <p className="text-xs text-mute">We may send one text with a code. Message and data rates may apply.</p>
        <button type="button" onClick={() => go('in')} className="w-full text-center text-sm text-p3 hover:underline">I already have an account</button>
      </form>
    );
  }

  if (step === 'prove' && no) {
    return (
      <div className={`${CARD} space-y-3 text-sm`}>
        <p className="text-lg font-medium">The office could not find you on a lease</p>
        <p className="text-mute">Please call them. They will put your name and phone number right, and then you can try again.</p>
        <Offices offices={offices} />
        <button type="button" onClick={leave} className={`${PLAIN} w-full`}>Try again</button>
      </div>
    );
  }

  if (step === 'prove') {
    return (
      <form onSubmit={on(prove)} className={`${CARD} space-y-4`}>
        <p className="flex items-center gap-2 text-lg font-medium"><CheckCircle2 size={20} className="shrink-0 text-ok" /> We have your account</p>
        <label className="block"><span className="mb-1.5 block text-sm">If your phone or email is on your lease, 6 digits are on their way to it. Type them here to get in now.</span>
          <CodeBox box={box} code={code} setCode={setCode} /></label>
        <ErrorLine error={error} />
        <button disabled={busy || code.length !== 6} className={`${PRIMARY} w-full`}>{busy ? <Wait /> : 'Sign in'}</button>
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-sm">
          <button type="button" disabled={busy || wait > 0} onClick={() => run(again)} className="text-p3 hover:underline disabled:text-mute disabled:no-underline">{wait > 0 ? `New code in ${wait} s` : 'Send a new code'}</button>
          <button type="button" onClick={leave} className="text-p3 hover:underline">Start over</button>
        </div>
        <div className="rounded-xl border border-stroke p-3 text-sm text-mute">
          <p className="flex items-start gap-2"><Clock size={16} className="mt-0.5 shrink-0" /> <span>No code? You do not have to do anything. The office checks your name and unit and lets you in. This page then opens by itself, and you can close it until then.</span></p>
          <Offices offices={offices} />
        </div>
      </form>
    );
  }

  if (step === 'forgot') {
    return (
      <form onSubmit={on(forgot)} className={`${CARD} space-y-4`}>
        <p className="text-lg font-medium">Forgot your password?</p>
        <p className="text-sm text-mute">Type the email you sign in with. We send a code to the phone on your lease or to this email, and you choose a new password.</p>
        {Email}
        <ErrorLine error={error} />
        <button disabled={busy} className={`${PRIMARY} w-full`}>{busy ? <Wait /> : 'Send me a code'}</button>
        <button type="button" onClick={() => go('in')} className="w-full text-center text-sm text-p3 hover:underline">Back</button>
      </form>
    );
  }

  if (step === 'fresh') {
    return (
      <form onSubmit={on(fresh)} className={`${CARD} space-y-4`}>
        <p className="text-lg font-medium">Choose a new password</p>
        <label className="block"><span className="mb-1.5 block text-sm">If <b dir="ltr">{v.email}</b> has an account, 6 digits are on their way. Type them here.</span>
          <CodeBox box={box} code={code} setCode={setCode} /></label>
        <Password label="New password (8 or more characters)" value={v.password} onChange={set('password')} auto="new-password" />
        <ErrorLine error={error} />
        <button disabled={busy || code.length !== 6} className={`${PRIMARY} w-full`}>{busy ? <Wait /> : 'Save password and sign in'}</button>
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-sm">
          <button type="button" disabled={busy || wait > 0} onClick={() => run(async () => setWait((await api.post('/portal/auth/forgot', { email: v.email })).again))} className="text-p3 hover:underline disabled:text-mute disabled:no-underline">{wait > 0 ? `New code in ${wait} s` : 'Send a new code'}</button>
          <button type="button" onClick={() => go('in')} className="text-p3 hover:underline">Back</button>
        </div>
        <div className="rounded-xl border border-stroke p-3 text-sm text-mute">
          <p>No code after a minute? Make your account again with a new password, or call the office.</p>
          <Offices offices={offices} />
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={on(signIn)} className={`${CARD} space-y-4`}>
      {Email}
      <Password label="Password" value={v.password} onChange={set('password')} auto="current-password" />
      <ErrorLine error={error} />
      <button disabled={busy} className={`${PRIMARY} w-full`}>{busy ? <Wait /> : 'Sign in'}</button>
      <button type="button" onClick={() => go('forgot')} className="w-full text-center text-sm text-p3 hover:underline">Forgot your password?</button>
      <div className="border-t border-stroke pt-4">
        <p className="mb-2 text-center text-sm text-mute">New here?</p>
        <button type="button" onClick={() => go('up')} className={`${PLAIN} w-full`}>Make an account</button>
      </div>
    </form>
  );
}
