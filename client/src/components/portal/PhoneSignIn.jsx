import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Loader2, Phone } from 'lucide-react';
import { api } from '../../lib/api';
import { telOf } from '../../lib/place';
import { typePhone, usPhone } from '../../lib/usFormat';
import { BOX, CARD, PRIMARY, ErrorLine } from './ui';

// The first thing in the tenants' app: their phone number, the six digits that come by text, and they are in
// (server/portalPhone.js). The page never says whether a number is a tenant's, so it says what to do when no text comes.

/** An Android phone hands the code over by itself, after one tap; an iPhone offers it over its keyboard. */
export function useTextedCode(waiting, onCode) {
  useEffect(() => {
    if (!waiting || !('OTPCredential' in window)) return;
    const stop = new AbortController();
    navigator.credentials.get({ otp: { transport: ['sms'] }, signal: stop.signal }).then((got) => got?.code && onCode(got.code)).catch(() => { /* typed by hand then */ });
    return () => stop.abort();
  }, [waiting]);
}

export default function PhoneSignIn({ onIn, offices, onEmail }) {
  const [phone, setPhone] = useState('');
  const [step, setStep] = useState('phone'); // phone, code, who
  const [code, setCode] = useState('');
  const [people, setPeople] = useState([]);
  const [wait, setWait] = useState(0); // seconds until another code may be asked for
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const run = async (fn) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const ask = () => run(async () => {
    const r = await api.post('/portal/auth/code', { phone });
    setCode(''); setStep('code'); setWait(r.again);
    setTimeout(() => box.current?.focus(), 50);
  });
  const enter = (digits, tenantId) => run(async () => {
    try {
      const r = await api.post('/portal/auth/code/enter', { phone, code: digits, tenant_id: tenantId });
      if (r.choose) { setPeople(r.choose); setStep('who'); } else onIn();
    } catch (e) { setStep('code'); setCode(''); throw e; }
  });
  const type = (v) => {
    const digits = v.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (digits.length === 6) enter(digits);
  };
  useTextedCode(step === 'code', type);

  if (step === 'who') {
    return (
      <div className={`${CARD} space-y-3`}>
        <p className="font-medium">Which one are you?</p>
        {people.map((p) => (
          <button key={p.id} type="button" disabled={busy} onClick={() => enter(code, p.id)} className="flex w-full items-center gap-3 rounded-xl border border-stroke bg-surface-2 px-4 py-3 text-left hover:border-p1">
            <span className="min-w-0 flex-1"><span dir="auto" className="block truncate font-medium">{p.name}</span>{p.unit && <span className="block text-sm text-mute">Unit {p.unit}, {p.building}</span>}</span>
            <ChevronRight size={18} className="shrink-0 text-mute" />
          </button>
        ))}
        <ErrorLine error={error} />
      </div>
    );
  }

  if (step === 'code') {
    return (
      <form onSubmit={(e) => { e.preventDefault(); enter(code); }} className={`${CARD} space-y-4`}>
        <label className="block"><span className="mb-1.5 block text-sm">If <b dir="ltr">{usPhone(phone)}</b> is on a lease, a text with 6 digits is on its way. Type them here.</span>
          <input ref={box} inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => type(e.target.value)} maxLength={6} className={`${BOX} text-center text-2xl font-semibold tracking-[0.4em]`} /></label>
        <ErrorLine error={error} />
        <button disabled={busy || code.length !== 6} className={`${PRIMARY} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Sign in'}</button>
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-sm">
          <button type="button" disabled={busy || wait > 0} onClick={ask} className="text-p3 hover:underline disabled:text-mute disabled:no-underline">{wait > 0 ? `New code in ${wait} s` : 'Text me a new code'}</button>
          <button type="button" onClick={() => { setStep('phone'); setError(''); }} className="text-p3 hover:underline">Change the number</button>
        </div>
        <div className="rounded-xl border border-stroke p-3 text-sm text-mute">
          <p>No text after a minute? Then the office does not have this number on your lease. Call them and they will add it, or make an account with your email.</p>
          <button type="button" onClick={onEmail} className="mt-2 font-medium text-p3 hover:underline">Use my email</button>
          {offices.map((o) => <a key={o.slug} href={telOf(o.phone)} className="mt-2 flex items-center gap-2 font-medium text-p3"><Phone size={15} className="shrink-0" /><span className="min-w-0 truncate">{offices.length > 1 && `${o.name}, `}<span dir="ltr">{usPhone(o.phone)}</span></span></a>)}
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); ask(); }} className={`${CARD} space-y-4`}>
      <label className="block"><span className="mb-1.5 block text-sm">Your phone number</span>
        <input type="tel" autoComplete="tel-national" dir="ltr" value={phone} onChange={(e) => setPhone(typePhone(e.target.value))} placeholder="409-555-0100" maxLength={20} required className={`${BOX} text-lg`} /></label>
      <p className="text-sm text-mute">Use the number on your lease. The first time, this makes your account.</p>
      <ErrorLine error={error} />
      <button disabled={busy || phone.replace(/\D/g, '').length < 10} className={`${PRIMARY} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : 'Text me a code'}</button>
      <p className="text-xs text-mute">We send one text with a code. Message and data rates may apply.</p>
    </form>
  );
}
