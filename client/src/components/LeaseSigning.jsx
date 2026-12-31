import { useEffect, useState } from 'react';
import { Check, Copy, Loader2, MessageCircle, MessageSquareText, PenLine, RefreshCw, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';

// On a lease's Documents page: send the lease to its tenant, and to everyone else who signs it, to sign
// on their phone, and where that stands. Each has a link of their own. Staff send the links themselves:
// WhatsApp, copy, or Send by text (a text from the company number, server/smsAuto.js). The tenant's is
// also texted on its own when the master has switched that automatic text on.
// The server is server/leaseSigning.js; the page they sign on is SignPage.jsx.

const PILL = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs hover:bg-white/5 disabled:opacity-60';
const PRIMARY = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60';
const at = (secs) => new Date(Number(secs) * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One person's link: to send, and whether they have signed. `alone`: nobody else signs, so their name is not said again. */
function Signer({ who, alone, booking, onText, busy }) {
  const [copied, setCopied] = useState(false);
  const link = who.link ? `${window.location.origin}${who.link}` : '';
  const message = `Hello ${who.name}, here is your lease for Unit ${booking.unit_no}, ${booking.building}. Please read it and sign it on your phone: ${link}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.prompt('Copy the link', link); }
  };
  return (
    <div className={alone ? 'space-y-2' : 'space-y-2 rounded-xl border border-stroke p-3'}>
      {!alone && (
        <p className="flex flex-wrap items-center justify-between gap-2">
          <b className="font-medium">{who.name}</b>
          {who.signed_at ? <span className="flex items-center gap-1 text-xs text-ok"><Check size={13} /> Signed {at(who.signed_at)}</span>
            : <span className="text-xs text-mute">{who.viewed_at ? `Opened ${at(who.viewed_at)}` : 'Not opened yet'}</span>}
        </p>
      )}
      {link && (
        <>
          <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Signing link" className="glass w-full rounded-xl px-3 py-2 text-xs outline-none" />
          <div className="flex flex-wrap gap-2">
            <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" className={PILL}><MessageCircle size={13} /> Send on WhatsApp</a>
            {canDo('add') && (!who.id || who.phone) && <button type="button" onClick={() => onText(who)} disabled={busy} className={PILL}><MessageSquareText size={13} /> Send by text</button>}
            <button type="button" onClick={copy} className={PILL}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}</button>
          </div>
        </>
      )}
    </div>
  );
}

export default function LeaseSigning({ booking, onSigned }) {
  const [s, setS] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
  const text = async (who) => {
    if (busy || !confirm(`Text the signing link to ${who.name}?`)) return;
    setBusy(true); setError(''); setTexted('');
    try { const m = await api.post(`/leasing/bookings/${booking.id}/signing/text`, { signer: who.id }); setTexted(`Text sent to ${m.phone}. Its delivery shows in Text messages.`); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const signers = s?.signers || [];
  const alone = signers.length < 2;
  const left = signers.filter((w) => !w.signed_at);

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

      {!s && <p className="mt-1 text-mute">Send {booking.tenant} a private link to read the lease on their phone, initial it and sign it. Everyone else who signs this lease gets a link of their own. The owner&apos;s signature is added when all of them have signed.</p>}
      {s?.status === 'cancelled' && <p className="mt-1 text-mute">The last link was cancelled.</p>}
      {s?.status === 'signed' && <p className="mt-1 text-ok">Signed by {alone ? s.signed_name : signers.map((w) => w.name).join(', ')} on {at(s.completed_at || s.signed_at)}. The signed copy is in the list below.</p>}
      {s?.status === 'sent' && (
        <div className="mt-2 space-y-2">
          <p className={s.expired ? 'text-bad' : 'text-mute'}>
            {s.expired ? 'The link has expired. Send a new one.' : alone ? <>Waiting for {s.tenant_name} to sign. {s.viewed_at ? `Opened ${at(s.viewed_at)}.` : 'Not opened yet.'} The link works until {at(s.expires_at)}.</>
                : <>{signers.length - left.length} of {signers.length} have signed. Each person has a link of their own: send each one theirs. The links work until {at(s.expires_at)}.</>}
          </p>
          {!s.expired && (
            <>
              {signers.map((w) => <Signer key={w.id || 0} who={w} alone={alone} booking={booking} onText={text} busy={busy} />)}
              {may && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => run('signing', alone ? 'Make a new link? The one sent before stops working.' : 'Make new links? The ones sent before stop working, and everyone signs again.')} disabled={busy} className={PILL}><RefreshCw size={13} /> {alone ? 'New link' : 'New links'}</button>
                  <button type="button" onClick={() => run('signing/cancel', alone ? 'Cancel the link? It stops working.' : 'Cancel the links? They stop working.')} disabled={busy} className={`${PILL} hover:text-bad`}><X size={13} /> {alone ? 'Cancel link' : 'Cancel links'}</button>
                </div>
              )}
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
