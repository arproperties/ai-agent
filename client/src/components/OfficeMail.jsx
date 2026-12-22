import { useEffect, useState } from 'react';
import { Check, ExternalLink, Loader2, Mail, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import Select from './Select';

// The office's Gmail (server/officeMail.js), connected by the master: the emails the app sends come from it, and the
// booking emails of Airbnb and Vrbo in it go on the calendar. One for every property, or a property's own.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm hover:bg-white/5 disabled:opacity-50';
const CARD = 'rounded-2xl border border-stroke bg-white/[0.02] p-4';
const ago = (ms) => { const n = Math.round((Date.now() - Number(ms)) / 60000); return n < 1 ? 'just now' : n < 60 ? `${n} min ago` : n < 1440 ? `${Math.round(n / 60)} h ago` : `${Math.round(n / 1440)} days ago`; };

const STEPS = [
  ['Go to', 'myaccount.google.com/security', 'signed in with the business Gmail, and turn on 2-Step Verification.'],
  ['Then open', 'myaccount.google.com/apppasswords', 'type a name like JNRPro and press Create.'],
  ['Google shows 16 letters. Copy them into the box here and press Connect.'],
];

export default function OfficeMail() {
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api.get('/leasing/office-mail').then((r) => { setD(r); if (!r.mailboxes.length) setForm({ email: '', app_password: '', place_id: '' }); }).catch((e) => setError(e.message)); }, []);
  const run = async (what, fn, after) => { setBusy(what); setError(''); try { setD(await fn()); after?.(); } catch (e) { setError(e.message); } setBusy(''); };
  if (!d) return error ? <p className="text-sm text-bad">{error}</p> : <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Loading…</p>;
  const many = d.places.length > 1;
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-mute">Connect the office’s business Gmail once. The emails the app sends then come from it, and Airbnb and Vrbo booking emails in it go on the calendar. Only emails from those two sites are read.</p>
      {d.mailboxes.map((m) => (
        <section key={m.id} className={CARD}>
          <div className="flex items-center gap-3">
            <Mail size={18} className="shrink-0 text-mute" />
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{m.email}</p><p className="text-xs text-mute">{m.place || (many ? 'Every property without its own' : 'Every property')}</p></div>
            <button onClick={() => window.confirm(`Disconnect ${m.email}? The app stops sending from it and reading bookings in it.`) && run('del', () => api.del(`/leasing/office-mail/${m.id}`))} aria-label="Disconnect" className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={15} /></button>
          </div>
          <div className="mt-3 space-y-2 text-sm">
            {[['sends', 'The app’s emails go out from this address'], ['reads', 'Put Airbnb and Vrbo booking emails on the calendar']].map(([k, l]) => (
              <label key={k} className="flex items-center gap-2.5"><input type="checkbox" checked={m[k]} disabled={!!busy} onChange={(e) => run(k, () => api.put('/leasing/office-mail', { place_id: m.place_id, [k]: e.target.checked }))} className="size-4 accent-[var(--color-p1)]" /> {l}</label>
            ))}
          </div>
          {m.reads && <p className="mt-3 flex items-center gap-2 text-xs">
            <span className={`flex-1 ${m.last_error ? 'text-bad' : 'text-mute'}`}>{m.last_error || (m.last_ok_at ? `Looked ${ago(m.last_ok_at)} · ${m.found} booking${m.found === 1 ? '' : 's'} added so far` : 'Not looked yet')}</span>
            <button disabled={!!busy} onClick={() => run('read', () => api.post('/leasing/office-mail/read'))} className="flex items-center gap-1.5 text-mute hover:text-txt"><RefreshCw size={13} className={busy === 'read' ? 'animate-spin' : ''} /> Look now</button>
          </p>}
        </section>
      ))}
      {form ? (
        <form onSubmit={(e) => { e.preventDefault(); run('save', () => api.put('/leasing/office-mail', form), () => setForm(null)); }} className={`${CARD} space-y-3`}>
          <label className="block text-xs text-txt/80">Gmail address<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" className={`mt-1 ${FIELD}`} /></label>
          {many && <label className="block text-xs text-txt/80">For<Select value={form.place_id} onChange={(e) => setForm({ ...form, place_id: e.target.value })} options={[['', 'Every property'], ...d.places.map((p) => [String(p.id), p.name])]} className={FIELD} wrap="mt-1 block" /></label>}
          <label className="block text-xs text-txt/80">App password (16 letters from Google)<input type="password" value={form.app_password} onChange={(e) => setForm({ ...form, app_password: e.target.value })} autoComplete="new-password" className={`mt-1 ${FIELD}`} /></label>
          <ol className="list-decimal space-y-1 pl-4 text-xs text-mute">
            {STEPS.map(([a, link, b]) => <li key={a}>{a}{link && <> <a href={`https://${link}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-txt underline">{link}<ExternalLink size={11} /></a> {b}</>}</li>)}
          </ol>
          {error && <p className="text-sm text-bad">{error}</p>}
          <div className="flex gap-2"><button disabled={!!busy || !form.email.trim() || !form.app_password.trim()} className={GO}>{busy === 'save' ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Connect</button>
            {d.mailboxes.length > 0 && <button type="button" onClick={() => { setForm(null); setError(''); }} className={QUIET}>Cancel</button>}</div>
        </form>
      ) : <>{error && <p className="text-sm text-bad">{error}</p>}<button onClick={() => setForm({ email: '', app_password: '', place_id: '' })} className={QUIET}><Plus size={15} /> {many ? 'Connect another Gmail' : 'Change the Gmail or its password'}</button></>}
      <p className="text-xs text-mute">{d.mailboxes.some((m) => m.sends) ? '' : d.server ? `Emails come from ${d.server} until a Gmail is connected.` : 'No email goes out from the app until a Gmail is connected.'}</p>
    </div>
  );
}
