import { useEffect, useState } from 'react';
import { Check, Copy, Loader2, MessageCircle, MessageSquareText, PenLine, RefreshCw, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';

// On a lease's Documents page: send the lease to its tenant to sign on their phone, and where that
// stands. Staff send the link themselves: WhatsApp, copy, or Send by text (a text from the company number,
// server/smsAuto.js). It is also texted on its own when the master has switched that automatic text on.
// The server is server/leaseSigning.js; the tenant's page is SignPage.jsx.

const PILL = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-60';
const PRIMARY = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60';
const at = (secs) => new Date(Number(secs) * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function LeaseSigning({ booking, onSigned }) {
  const [s, setS] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [texted, setTexted] = useState('');
  const load = () => api.get(`/leasing/bookings/${booking.id}/signing`).then(setS).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [booking.id]);
  // While it waits, look again now and then, so a signature shows without reloading.
  useEffect(() => {
    if (s?.status !== 'sent') return undefined;
    const t = setInterval(async () => {
      const now = await api.get(`/leasing/bookings/${booking.id}/signing`).catch(() => null);
      if (now) { setS(now); if (now.status === 'signed') onSigned?.(); }
    }, 20000);
    return () => clearInterval(t);
  }, [s?.status, booking.id]);

  const run = async (path, ask) => {
    if (busy || (ask && !confirm(ask))) return;
    setBusy(true);
    setError('');
    try { setS(await api.post(`/leasing/bookings/${booking.id}/${path}`)); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const text = async () => {
    if (busy || !confirm(`Text the signing link to ${booking.tenant}?`)) return;
    setBusy(true); setError(''); setTexted('');
    try { const m = await api.post(`/leasing/bookings/${booking.id}/signing/text`); setTexted(`Text sent to ${m.phone}. Its delivery shows in Text messages.`); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const link = s?.link ? `${window.location.origin}${s.link}` : '';
  const message = `Hello ${booking.tenant}, here is your lease for Unit ${booking.unit_no}, ${booking.building}. Please read it and sign it on your phone: ${link}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setError('Could not copy. Select the link and copy it.'); }
  };

  if (s === undefined || booking.status === 'cancelled') return null;
  const may = canDo('edit');
  return (
    <div className="rounded-2xl border border-stroke px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium"><PenLine size={15} /> Sign online</span>
        {may && (!s || s.status === 'cancelled') && (
          <button type="button" onClick={() => run('signing')} disabled={busy} className={PRIMARY}>{busy ? <Loader2 size={14} className="animate-spin" /> : <PenLine size={14} />} Send for signing</button>
        )}
        {may && s?.status === 'signed' && (
          <button type="button" onClick={() => run('signing', 'Send the lease to be signed again? The signed copy stays with the documents.')} disabled={busy} className={PILL}><RefreshCw size={13} /> Sign again</button>
        )}
      </div>

      {!s && <p className="mt-1 text-mute">Send {booking.tenant} a private link to read the lease on their phone, initial every page and sign it. The owner&apos;s signature is added when they sign.</p>}
      {s?.status === 'cancelled' && <p className="mt-1 text-mute">The last link was cancelled.</p>}
      {s?.status === 'signed' && <p className="mt-1 text-ok">Signed by {s.signed_name} on {at(s.signed_at)}. The signed copy is in the list below.</p>}
      {s?.status === 'sent' && (
        <div className="mt-2 space-y-2">
          <p className={s.expired ? 'text-bad' : 'text-mute'}>
            {s.expired ? 'The link has expired. Send a new one.' : <>Waiting for {s.tenant_name} to sign. {s.viewed_at ? `Opened ${at(s.viewed_at)}.` : 'Not opened yet.'} The link works until {at(s.expires_at)}.</>}
          </p>
          {!s.expired && (
            <>
              <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Signing link" className="glass w-full rounded-xl px-3 py-2 text-xs outline-none" />
              <div className="flex flex-wrap gap-2">
                <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" className={PILL}><MessageCircle size={13} /> Send on WhatsApp</a>
                {canDo('add') && <button type="button" onClick={text} disabled={busy} className={PILL}><MessageSquareText size={13} /> Send by text</button>}
                <button type="button" onClick={copy} className={PILL}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}</button>
                {may && <button type="button" onClick={() => run('signing', 'Make a new link? The one sent before stops working.')} disabled={busy} className={PILL}><RefreshCw size={13} /> New link</button>}
                {may && <button type="button" onClick={() => run('signing/cancel', 'Cancel the link? It stops working.')} disabled={busy} className={`${PILL} hover:text-bad`}><X size={13} /> Cancel link</button>}
              </div>
            </>
          )}
          {s.expired && may && <button type="button" onClick={() => run('signing')} disabled={busy} className={PRIMARY}><PenLine size={14} /> Send a new link</button>}
        </div>
      )}
      {texted && <p className="mt-2 text-ok">{texted}</p>}
      {error && <p role="alert" className="mt-2 text-bad">{error}</p>}
    </div>
  );
}
