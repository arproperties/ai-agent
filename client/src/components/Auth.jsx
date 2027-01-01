import { useState } from 'react';
import { api } from '../lib/api';
import Logo from './Logo';
import PasswordField from './PasswordField';
import LanguagePicker from './LanguagePicker';
import { inApp } from '../lib/phoneApp';
import { byCity, privacyOf, telOf, usePlaces } from '../lib/place';

const field = 'glass w-full rounded-2xl px-4 py-3 outline-none placeholder:text-mute/70 focus:border-p1/70';

// There is no sign-up: accounts are created by the master. Sign in, forgot and reset only.
const COPY = {
  login: ['Sign in to JNRPro', 'For our managers, maintenance and cleaning staff', 'Sign in'],
  forgot: ['Forgot your password?', "Enter your email and we'll send you a reset link", 'Send reset link'],
  reset: ['Set a new password', 'Choose a password with at least 8 characters', 'Save and sign in'],
};

// Who this site belongs to, for anybody who opens it and is not staff: the phone companies that
// approve our texts look here, and so do people looking for an apartment.
// The property this device's account works with, or the one of a city: a city is tapped to see its own, and the links are the same for all.
function Business() {
  const { mine, all, pick } = usePlaces();
  const [city, setCity] = useState(null);
  const cities = byCity(all);
  const shown = mine ? [mine] : (cities.find((c) => c.city === city) || cities[0]).places;
  const link = 'underline hover:text-txt';
  return (
    <footer className="mt-12 w-full max-w-md space-y-4 border-t border-stroke/60 pt-5 text-center text-xs leading-relaxed text-mute">
      {!mine && cities.length > 1 && (
        <div>
          <p className="text-base text-txt">Looking for an apartment?</p>
          <p className="mb-3 text-sm">Pick the city you want to live in:</p>
          <div className="flex flex-wrap justify-center gap-1.5">
          {cities.map((c) => (
            <button key={c.city} type="button" aria-pressed={shown === c.places} onClick={() => { setCity(c.city); pick(c.places.length === 1 ? c.places[0] : null); }}
              className={`rounded-full border px-3.5 py-1.5 text-sm transition ${shown === c.places ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 hover:bg-white/5 hover:text-txt'}`}>{c.city}</button>
          ))}
          </div>
        </div>
      )}
      {shown.map((p) => (
        <div key={p.slug}>
          <p className="text-sm font-medium text-txt/85">{p.name}</p>
          {shown.length === 1 && <p>{p.about}</p>}
          <p>{p.address}{p.address && p.phone && ' · '}{p.phone && <a href={telOf(p.phone)} className={`${link} whitespace-nowrap`}>{p.phone}</a>}</p>
        </div>
      ))}
      <p className="flex flex-wrap justify-center gap-x-4 gap-y-1">
        <a href="/apply" className={link}>Apply for an apartment</a>
        <a href="/interest" className={link}>Ask about an apartment or a tour</a>
        {shown.length === 1 && <a href={privacyOf(shown[0])} className={link}>Privacy policy</a>}
        {shown.some((p) => p.texts) && <a href="/terms.html" className={link}>Text message terms</a>}
      </p>
    </footer>
  );
}

export default function Auth({ onAuthed }) {
  const resetToken = new URLSearchParams(window.location.search).get('reset');
  const [mode, setMode] = useState(resetToken ? 'reset' : 'login');
  const [f, setF] = useState({ email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setError(''); };
  const go = (m) => { setMode(m); setError(''); setSent(false); };
  const [title, subtitle, cta] = COPY[mode];

  const submit = async (e) => {
    e.preventDefault();
    if (mode === 'reset' && f.password !== f.confirm) return setError("Passwords don't match");
    setBusy(true);
    try {
      if (mode === 'forgot') {
        await api.post('/auth/forgot', { email: f.email });
        setSent(true);
      } else if (mode === 'reset') {
        const { user } = await api.post('/auth/reset', { token: resetToken, password: f.password });
        window.history.replaceState(null, '', '/');
        onAuthed(user);
      } else {
        const { user } = await api.post('/auth/login', f);
        onAuthed(user);
      }
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  return (
    <div className="relative z-10 flex h-dvh flex-col items-center overflow-y-auto px-6 pb-safe pt-safe">
      {/* my-auto, not justify-center: on a short screen the top must stay within reach */}
      <div className="my-auto flex w-full flex-col items-center py-8">
      <form onSubmit={submit} className="rise flex w-full max-w-sm flex-col items-center gap-6">
        <Logo />
        <div className="text-center">
          <h1 className="text-[27px] font-light leading-tight">{sent ? 'Check your email' : title}</h1>
          <p className="mt-1 text-sm text-mute">
            {sent ? `If an account exists for ${f.email}, a reset link is on its way. It works for 1 hour.` : subtitle}
          </p>
        </div>

        {!sent && (
          <div className="w-full space-y-3">
            {mode !== 'reset' && <input type="email" value={f.email} onChange={set('email')} placeholder="Email" autoComplete="email" required className={field} />}
            {mode !== 'forgot' && (
              <PasswordField value={f.password} onChange={set('password')}
                placeholder={mode === 'login' ? 'Password' : 'New password (8+ characters)'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'login' ? undefined : 8} required className={field} />
            )}
            {mode === 'reset' && <PasswordField value={f.confirm} onChange={set('confirm')} placeholder="Repeat new password" autoComplete="new-password" required className={field} />}
            {mode === 'login' && (
              <button type="button" onClick={() => go('forgot')} className="block w-full pt-1 text-right text-sm text-mute hover:text-txt">Forgot password?</button>
            )}
          </div>
        )}

        {error && <p className="-my-2 text-center text-sm text-bad">{error}</p>}

        {!sent && (
          <button disabled={busy} className="w-full rounded-full bg-gradient-to-br from-p1 to-p2 py-3 font-medium text-white shadow-lg shadow-p1/25 transition active:scale-[0.98] disabled:opacity-60">
            {busy ? 'Please wait…' : cta}
          </button>
        )}
        {(mode === 'forgot' || mode === 'reset') && (
          <button type="button" onClick={() => { window.history.replaceState(null, '', '/'); go('login'); }} className="-mt-2 text-sm text-mute hover:text-txt">
            ← Back to sign in
          </button>
        )}
      </form>
      <div className="mt-8"><LanguagePicker small /></div>
      {/* The installed app is for staff: nobody looks for an apartment in it. */}
      {inApp() ? <a href="/staff-privacy.html" className="mt-8 text-xs text-mute underline hover:text-txt">Privacy policy</a> : <Business />}
      </div>
    </div>
  );
}
