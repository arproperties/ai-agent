import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BedDouble, CalendarPlus, Check, Copy, DoorOpen, KeyRound, Link2, Loader2, Lock, Plus, Settings2, Sparkles, Trash2, Undo2, UserCheck, Wrench } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { can } from '../lib/modules';
import { today } from '../lib/region';
import { usDate as fmt } from '../lib/usFormat';
import DateField from './DateField';
import DateRange from './DateRange';
import Select from './Select';
import Sheet from './Sheet';
import TalkBox from './TalkBox';

// The units let by the night (server/airbnb.js): which has a guest, which is dirty, which is clean and empty, and who
// cleaned what. Everything about one unit (its name on Airbnb, closed nights, calendar links) is in its own sheet.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const QUIET = 'flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-stroke px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50';
const BOX = 'rounded-2xl border border-stroke p-3.5';
const STATE = {
  leaving: ['Did they leave?', 'bg-warn/15 text-warn', 'bg-orange-500'],
  dirty: ['Dirty', 'bg-bad/15 text-bad', 'bg-bad'], cleaning: ['Being cleaned', 'bg-warn/15 text-warn', 'bg-warn'], making: ['Being made ready', 'bg-warn/15 text-warn', 'bg-amber-500'], ready: ['Clean and empty', 'bg-ok/15 text-ok', 'bg-ok'],
  guest: ['Guest in', 'bg-p1/15 text-p1', 'bg-p1'], rented: ['Weekly or monthly', 'bg-p3/15 text-p3', 'bg-p3'], leased: ['On a lease', 'bg-p2/15 text-p2', 'bg-p2'], closed: ['Blocked', 'bg-white/10 text-mute', 'bg-slate-400'], unknown: ['Not checked yet', 'bg-white/10 text-mute', 'bg-white/30'],
};
const HOW_OUT = { Airbnb: 'On Airbnb: Calendar → pick the listing → Availability → Connect to another website. Paste this link there.', Vrbo: 'On Vrbo: Calendar → Availability → Connect calendars → Import. Paste this link there.' };
const L = ({ text, children }) => <label className="block text-xs text-txt/80">{text}{children}</label>;
const Busy = ({ on, icon: Ico }) => (on ? <Loader2 size={15} className="animate-spin" /> : <Ico size={15} />);
const nameOf = (u) => u.name || `Unit ${u.unit_no}`;
const KINDS = [['guest', 'Guest, a few days'], ['weekly', 'Pays weekly'], ['monthly', 'Pays monthly'], ['other', 'Something else']];
const labelOf = (u) => (u.state === 'rented' ? { weekly: 'Pays weekly', monthly: 'Pays monthly' }[u.held.kind] || 'Taken' : STATE[u.state][0]);
const ago = (ms) => {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 60) return m < 2 ? 'just now' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? '' : 's'} ago`;
};
const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** One line saying how it is now. */
function say(u) {
  if (u.state === 'leaving') return u.asks.by ? 'Checkout was at 11 AM. Is the guest out?' : 'The guest was still in it. Are they out now?';
  if (u.state === 'dirty') return `${u.cleaning.why}${u.cleaning.assigned_to ? ` · ${u.cleaning.assigned_to} cleans it` : ' · nobody is on it yet'}`;
  if (u.state === 'making') return u.turn?.started ? 'They moved out · being made ready' : 'They moved out · not made ready yet';
  if (u.state === 'cleaning') return `Started ${ago(u.cleaning.started_at)}${u.cleaning.assigned_to ? ` · ${u.cleaning.assigned_to}` : ''}`;
  if (u.held && (u.state === 'rented' || !u.stay)) return [u.held.who || u.lease?.tenant || (u.state === 'guest' ? 'A guest' : 'A tenant'), u.held.note, 'until you mark it back'].filter(Boolean).join(' · ');
  if (u.state === 'guest') return `${u.stay.guest}, ${u.leaves_today ? 'leaves today' : `until ${fmt(u.stay.end)}`}`;
  if (u.state === 'leased') return `${u.lease.tenant}, until ${fmt(u.lease.end)}`;
  if (u.state === 'closed') return u.off ? 'Blocked on the building page' : `Until ${fmt(u.closed[0].end)}${u.closed[0].note ? ` · ${u.closed[0].note}` : ''}`;
  if (u.state === 'ready') return u.cleaned ? `Cleaned ${ago(u.cleaned.at)}${u.cleaned.cleaner ? ` by ${u.cleaned.cleaner}` : ''}` : 'Ready for a guest';
  return 'Is it clean? Tap to say.';
}

/** When Airbnb and Vrbo last read our calendar for this unit, and whether they stopped (server/airbnb.js readsOf). */
function Reads({ u }) {
  return (u.reads || []).map((r) => {
    const bad = ['never', 'stopped'].includes(r.state);
    return (
      <span key={r.site} className={`mt-1.5 flex items-start gap-1.5 text-xs ${bad ? 'text-bad' : 'text-mute'}`}>
        {bad ? <AlertTriangle size={13} className="mt-0.5 shrink-0" /> : r.state === 'ok' ? <Check size={13} className="mt-0.5 shrink-0 text-ok" /> : <Link2 size={13} className="mt-0.5 shrink-0" />}
        {r.state === 'never' ? `${r.site} has never read our calendar` : r.state === 'stopped' ? `${r.site} stopped reading our calendar: last ${ago(r.last)}` : r.state === 'ok' ? `${r.site} read our calendar ${ago(r.last)}` : `${r.site} has not read our calendar yet. Look again tomorrow`}
      </span>
    );
  });
}

/** The guest should be out: the cleaner is not sent before that is known. */
function Asks({ u, busy, onLeft, onLonger }) {
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onLeft} className={`${GO} flex-1`}><Busy on={busy} icon={DoorOpen} /> They left</button>
        <button type="button" disabled={busy} onClick={onLonger} className={`${QUIET} flex-1`}><CalendarPlus size={15} /> Staying longer</button>
      </div>
      <p className="mt-2 text-xs text-mute">{u.asks.by ? 'The cleaner goes when you tap “They left”. If nobody answers, at 12 PM.' : 'The cleaner goes only when you tap “They left”.'}</p>
    </>
  );
}

/** The guest stays on, and the office knows it before Airbnb or Vrbo say so: until which day. */
function Longer({ u, onClose, onSaved }) {
  const base = u.stay && u.stay.end > today() ? u.stay.end : today();
  const [until, setUntil] = useState(plus(base, 1));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const go = async (what, fn) => { setBusy(what); setError(''); try { await fn(); await onSaved(); onClose(); } catch (e) { setError(e.message); setBusy(''); } };
  return (
    <Sheet title={`${nameOf(u)}: staying longer`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); go('save', () => api.post(`/leasing/airbnb/units/${u.unit_id}/longer`, { until })); }} className="space-y-4">
        <p className="text-sm text-mute">Nobody comes to clean before the day they leave. A cleaner who was already sent is told not to come.</p>
        <div className="grid grid-cols-3 gap-2">{[1, 2, 3].map((n) => <button key={n} type="button" onClick={() => setUntil(plus(base, n))} aria-pressed={until === plus(base, n)} className={`rounded-xl border px-3 py-2 text-sm ${until === plus(base, n) ? 'border-p1 bg-p1/10' : 'border-stroke hover:bg-white/5'}`}>{n === 1 ? '1 more night' : `${n} more nights`}</button>)}</div>
        <L text="The day they leave"><DateField value={until} min={plus(base, 1)} onChange={(e) => setUntil(e.target.value)} className={FIELD} wrap="mt-1 block" /></L>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <button disabled={!!busy || !until} className={`${GO} w-full`}><Busy on={busy === 'save'} icon={Check} /> Save</button>
        {u.cleaning?.guest && (u.asks ? u.asks.by : true) && <button type="button" disabled={!!busy} onClick={() => go('still', () => api.post(`/leasing/airbnb/cleanings/${u.cleaning.id}/still`))} className={`${QUIET} w-full`}><Busy on={busy === 'still'} icon={UserCheck} /> Still in it, I do not know until when</button>}
        <p className="text-xs text-mute">Make it longer on Airbnb or Vrbo too, so it is paid. When their calendar says another day, that day counts.</p>
      </form>
    </Sheet>
  );
}

function Card({ u, busy, onAct, onClean, onBack, onStill, onLonger, onOpen }) {
  const tone = STATE[u.state][1];
  const wait = busy === u.unit_id;
  return (
    <article className="flex flex-col rounded-2xl border border-stroke bg-white/[0.02]">
      <button onClick={onOpen} className="flex flex-1 flex-col justify-start rounded-2xl px-4 pb-3 pt-3.5 text-left hover:bg-white/[0.03]">
        <span className="flex w-full items-start gap-2">
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{nameOf(u)}</span><span className="block truncate text-xs text-mute">Unit {u.unit_no} · {u.building}</span></span>
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs ${tone}`}>{labelOf(u)}</span>
        </span>
        <span className="mt-2.5 block text-sm">{say(u)}</span>
        {u.held && <span className="mt-0.5 block text-xs text-mute">Off Airbnb until then{u.held.since ? ` · since ${fmt(u.held.since)}` : ''}</span>}
        {u.waits && <span className="mt-0.5 flex items-center gap-1.5 text-xs text-warn"><Lock size={12} className="shrink-0" /> {u.waits === 'all' ? 'Closed on Airbnb and Vrbo until it is marked clean' : 'Tonight is closed until it is marked clean'}</span>}
        {u.nobody && <span className="mt-1.5 flex items-start gap-1.5 text-xs text-bad"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> Marked taken, but no guest or lease is in it</span>}
        <Reads u={u} />
        {u.next && <span className="mt-0.5 block text-xs text-mute">Next guest {u.next.start === today() ? 'today' : fmt(u.next.start)}</span>}
        {u.arrives_today && ['leaving', 'dirty', 'cleaning', 'making'].includes(u.state) && <span className="mt-1.5 flex items-center gap-1.5 text-xs text-bad"><AlertTriangle size={13} /> A guest arrives today</span>}
        {(u.stay?.clash || u.next?.clash) && <span className="mt-1.5 flex items-center gap-1.5 text-xs text-bad"><AlertTriangle size={13} className="shrink-0" /> {u.stay?.clash || u.next.clash}</span>}
        {u.links.some((l) => !l.ok) && <span className="mt-1.5 flex items-center gap-1.5 text-xs text-warn"><Link2 size={13} /> Its calendar link is not working</span>}
      </button>
      {canDo('add') && u.asks && <div className="px-4 pb-3.5"><Asks u={u} busy={wait} onLeft={() => onAct(u, `/units/${u.unit_id}/dirty`)} onLonger={() => onLonger(u)} /></div>}
      {canDo('add') && u.held && ['guest', 'rented'].includes(u.state) && (
        <div className="flex flex-wrap gap-2 px-4 pb-3.5">
          <button disabled={wait} onClick={() => onBack(u)} className={`${u.nobody ? GO : QUIET} flex-1`}><Busy on={wait} icon={Undo2} /> {u.nobody ? 'Clear the mark' : 'Mark back to Airbnb'}</button>
          {u.nobody && <button disabled={wait} onClick={() => onStill(u)} className={`${QUIET} flex-1`}>Still taken</button>}
        </div>
      )}
      {canDo('add') && ['dirty', 'cleaning', 'making', 'ready', 'unknown'].includes(u.state) && (
        <div className="flex flex-wrap gap-2 px-4 pb-3.5">
          {u.state === 'dirty' && <button disabled={wait} onClick={() => onAct(u, `/cleanings/${u.cleaning.id}/start`)} className={`${QUIET} flex-1`}><Busy on={wait} icon={Sparkles} /> Start</button>}
          {u.state !== 'ready' && <button disabled={wait} onClick={() => onClean(u)} className={`${GO} flex-1`}><Check size={15} /> Mark it clean</button>}
          {['ready', 'unknown'].includes(u.state) && <button disabled={wait} onClick={() => onAct(u, `/units/${u.unit_id}/dirty`)} className={`${QUIET} flex-1`}><Busy on={wait} icon={Sparkles} /> Needs cleaning</button>}
        </div>
      )}
    </article>
  );
}

/** Names already used, one tap each. */
function Who({ value, onChange, names }) {
  return (
    <>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Name" maxLength={120} className={`mt-1 ${FIELD}`} />
      {names.length > 0 && <span className="mt-2 flex flex-wrap gap-1.5">{names.map((n) => <button key={n} type="button" onClick={() => onChange(n)} aria-pressed={value === n} className={`rounded-full border px-3 py-1 text-xs ${value === n ? 'border-p1 bg-p1/15 text-txt' : 'border-stroke text-mute hover:text-txt'}`}>{n}</button>)}</span>}
    </>
  );
}

/** Who cleaned it was written wrong, or not at all: put right by somebody who can edit. `c`: the cleaning's id and its cleaner. */
function Fix({ c, names, onSaved, children }) {
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!canDo('edit')) return children;
  if (v === null) return <>{children} <button type="button" onClick={() => { setError(''); setV(c.cleaner || ''); }} className="text-xs text-p1 hover:underline">Change who cleaned it</button></>;
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.put(`/leasing/airbnb/cleanings/${c.id}`, { cleaner: v }); await onSaved(); setV(null); } catch (x) { setError(x.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className={`${BOX} mt-2 w-full space-y-3 text-left`}>
      <L text="Who cleaned it?"><Who value={v} onChange={setV} names={names} /></L>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !v.trim()} className={`${GO} flex-1`}><Busy on={busy} icon={Check} /> Save</button>
        <button type="button" onClick={() => setV(null)} className={`${QUIET} flex-1`}>Cancel</button>
      </div>
    </form>
  );
}

function Clean({ u, names, onClose, onSaved }) {
  const [v, setV] = useState({ cleaner: u.cleaning?.assigned_to || u.cleaner || '', note: '', held: '' });
  const ask = u.held && !u.stay && !u.lease; // marked taken, with no guest or lease: is somebody in it?
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    if (ask && !v.held) { setError('Say first if somebody still has it.'); return; }
    setBusy(true);
    try { const r = await api.post(`/leasing/airbnb/${u.open_cleaning ? `cleanings/${u.open_cleaning}/done` : `units/${u.unit_id}/clean`}`, v); onSaved(r); onClose(); } catch (x) { setError(x.message); setBusy(false); }
  };
  return (
    <Sheet title={`Mark ${nameOf(u)} clean`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <L text="Who cleaned it?"><Who value={v.cleaner} onChange={(cleaner) => setV({ ...v, cleaner })} names={names} /></L>
        {ask && (
          <div className="rounded-2xl border border-warn/40 bg-warn/10 p-3.5">
            <p className="text-sm">{u.held.since ? `It has been marked taken since ${fmt(u.held.since)}, with no guest or lease in it.` : 'It is marked taken, with no guest or lease in it.'} Is somebody still in it?</p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">{[['clear', 'No, open its nights'], ['keep', 'Yes, still taken']].map(([k, l]) => <button key={k} type="button" onClick={() => setV({ ...v, held: k })} aria-pressed={v.held === k} className={`rounded-xl border px-3 py-2 text-left text-sm ${v.held === k ? 'border-p1 bg-p1/10' : 'border-stroke hover:bg-white/5'}`}>{l}</button>)}</div>
          </div>
        )}
        <TalkBox value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} rows={3} placeholder="Anything broken or missing? (if needed)" className={FIELD} />
        {u.cleaning?.work_order && <p className="text-xs text-mute">This also finishes its work order, {u.cleaning.work_order.ref}.</p>}
        {error && <p className="text-sm text-bad">{error}</p>}
        <button disabled={busy} className={`${GO} w-full`}><Busy on={busy} icon={Check} /> Mark it clean</button>
      </form>
    </Sheet>
  );
}

function Give({ u }) {
  const [done, setDone] = useState('');
  const url = (site) => `${window.location.origin}/api/stays/${u.share_token}/${site.toLowerCase()}.ics`;
  const copy = async (site) => { try { await navigator.clipboard.writeText(url(site)); setDone(site); } catch { window.prompt('Copy this link', url(site)); } };
  return (
    <div className={BOX}>
      <p className="text-sm font-medium">Link to give to Airbnb or Vrbo</p>
      <p className="mt-1 text-xs text-mute">It tells them which nights are taken by a lease, blocked here, booked on another site, or waiting for the unit to be cleaned, so nobody can book them. It shows no names.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">{['Airbnb', 'Vrbo'].map((s) => <button key={s} type="button" onClick={() => copy(s)} className={QUIET}>{done === s ? <Check size={15} className="text-ok" /> : <Copy size={15} />} {done === s ? 'Copied' : `For ${s}`}</button>)}</div>
      <Reads u={u} />
      {done && <p className="mt-2.5 text-xs text-mute">{HOW_OUT[done]} {done === 'Airbnb' && 'Airbnb looks at it again about every 3 hours.'}</p>}
    </div>
  );
}

/** Somebody has it with no day they leave: off Airbnb until it is marked back. */
function Taken({ u, busy, run, onBack, onStill }) {
  const [v, setV] = useState({ kind: u.held?.kind || '', who: u.held?.who || '', note: u.held?.note || '' });
  const same = u.held && v.kind === u.held.kind && v.who === (u.held.who || '') && v.note === (u.held.note || '');
  return (
    <div className={BOX}>
      <p className="text-sm font-medium">{u.held ? 'Off Airbnb until you mark it back' : 'Take it off Airbnb for now'}</p>
      <p className="mt-1 text-xs text-mute">For somebody who pays by the week or the month, or a guest you do not know the last day of. Every night stays taken until you mark it back.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">{KINDS.map(([k, l]) => <button key={k} type="button" onClick={() => setV({ ...v, kind: k })} aria-pressed={v.kind === k} className={`rounded-xl border px-3 py-2 text-left text-sm ${v.kind === k ? 'border-p1 bg-p1/10' : 'border-stroke hover:bg-white/5'}`}>{l}</button>)}</div>
      {v.kind && (
        <form onSubmit={(e) => { e.preventDefault(); run('hold', () => api.post(`/leasing/airbnb/units/${u.unit_id}/hold`, v)); }} className="mt-3 space-y-3">
          <input value={v.who} onChange={(e) => setV({ ...v, who: e.target.value })} placeholder="Who has it (if you want)" maxLength={120} className={FIELD} />
          <input value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="Note, like the price (if you want)" maxLength={300} className={FIELD} />
          {!same && <button disabled={!!busy} className={`${GO} w-full`}><Busy on={busy === 'hold'} icon={UserCheck} /> {u.held ? 'Save' : 'Take it off Airbnb'}</button>}
        </form>
      )}
      {u.nobody && <p className="mt-3 flex items-start gap-1.5 text-xs text-bad"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> No guest or lease is in it. If nobody has it, clear the mark.</p>}
      {u.held && <div className="mt-3 flex gap-2">
        <button type="button" disabled={!!busy} onClick={() => onBack(u)} className={`${u.nobody ? GO : QUIET} flex-1`}><Undo2 size={15} /> {u.nobody ? 'Clear the mark' : 'Mark back to Airbnb'}</button>
        {u.nobody && <button type="button" disabled={!!busy} onClick={() => onStill(u)} className={`${QUIET} flex-1`}>Still taken</button>}
      </div>}
    </div>
  );
}

/** They are gone: is it clean already, or to be cleaned first? Its nights open once it is clean. */
function Back({ u, onClose, onSaved }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const go = async (clean) => {
    setBusy(clean ? 'clean' : 'dirty'); setError('');
    try { onSaved(await api.post(`/leasing/airbnb/units/${u.unit_id}/back`, { clean })); onClose(); } catch (e) { setError(e.message); setBusy(''); }
  };
  return (
    <Sheet title={`${nameOf(u)}: nobody is in it?`} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-mute">Its “taken” mark comes off. Is the unit clean?</p>
        {error && <p className="text-sm text-bad">{error}</p>}
        <button disabled={!!busy} onClick={() => go(true)} className={`${GO} w-full`}><Busy on={busy === 'clean'} icon={Check} /> It is clean: open its nights now</button>
        <button disabled={!!busy} onClick={() => go(false)} className={`${QUIET} w-full`}><Busy on={busy === 'dirty'} icon={Sparkles} /> Not yet: send it to be cleaned first</button>
        <p className="text-xs text-mute">Until it is marked clean, Airbnb and Vrbo see every night as taken.</p>
      </div>
    </Sheet>
  );
}

function Unit({ u, names, onClose, onSaved, onClean, onBack, onStill, onLonger, onWork }) {
  const [v, setV] = useState({ name: u.name || '', cleaner: u.cleaner || '' });
  const [n, setN] = useState({ start: '', end: '', note: '' });
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const run = async (what, fn, shut) => { setBusy(what); setError(''); try { await fn(); await onSaved(); if (shut) onClose(); setBusy(''); return true; } catch (e) { setError(e.message); setBusy(''); return false; } };
  const links = can('calendar') || can('airbnb');
  const longTerm = async () => {
    if (!window.confirm(`Change ${nameOf(u)} to long-term? It goes back to the units for rent, and Airbnb is told that every night is taken (when its link is there).`)) return;
    const go = (sure) => api.post(`/leasing/airbnb/units/${u.unit_id}/longterm`, { sure });
    setBusy('long'); setError('');
    try {
      try { await go(false); } catch (e) {
        if (!/still booked/.test(e.message)) throw e;
        if (!window.confirm(`${e.message} Move or cancel them on Airbnb yourself. Change it anyway?`)) { setBusy(''); return; }
        await go(true);
      }
      await onSaved(); onClose();
    } catch (e) { setError(e.message); setBusy(''); }
  };
  const changed = v.name.trim() !== (u.name || '') || v.cleaner.trim() !== (u.cleaner || '');
  return (
    <Sheet title={nameOf(u)} icon={<span className={`size-3 rounded-full ${STATE[u.state][2]}`} />} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-sm">
          <p>{labelOf(u)} · {say(u)}</p>
          <p className="text-xs text-mute">Unit {u.unit_no} · {u.building}{u.type ? ` · ${u.type}` : ''}</p>
          {u.cleaned && <Fix c={u.cleaned} names={names} onSaved={onSaved}><p className="mt-1 text-xs text-mute">Last cleaned {when(u.cleaned.at)}{u.cleaned.cleaner ? ` by ${u.cleaned.cleaner}` : ''}{u.cleaned.note ? ` · ${u.cleaned.note}` : ''}</p></Fix>}
          {u.waits && <p className="mt-2 flex items-center gap-1.5 text-xs text-warn"><Lock size={13} className="shrink-0" /> {u.waits === 'all' ? 'Closed on Airbnb and Vrbo until it is marked clean' : 'Tonight is closed until it is marked clean'}</p>}
          {u.forgotten && <p className="mt-2 flex items-center gap-1.5 text-xs text-warn"><AlertTriangle size={13} /> Nobody said it was cleaned before this guest came in.</p>}
        </div>
        {error && <p className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-sm">{error}</p>}
        {canDo('add') && u.asks && <div className={BOX}><Asks u={u} busy={!!busy} onLeft={() => run('left', () => api.post(`/leasing/airbnb/units/${u.unit_id}/dirty`), true)} onLonger={onLonger} /></div>}
        {canDo('add') && !u.asks && (u.stay || u.cleaning?.guest) && <button type="button" disabled={!!busy} onClick={onLonger} className={`${QUIET} w-full`}><CalendarPlus size={15} /> {['dirty', 'cleaning'].includes(u.state) ? 'The guest is still in it' : 'The guest stays longer'}</button>}
        {canDo('add') && !u.asks && (
          <div className="flex flex-wrap gap-2">
            {u.open_cleaning || u.waits || u.turn ? <button onClick={onClean} className={`${GO} flex-1`}><Check size={15} /> Mark it clean</button>
              : <button disabled={!!busy} onClick={() => run('dirty', () => api.post(`/leasing/airbnb/units/${u.unit_id}/dirty`), true)} className={`${QUIET} flex-1`}><Busy on={busy === 'dirty'} icon={Sparkles} /> Needs cleaning</button>}
            {u.cleaning?.work_order && onWork && <button onClick={() => onWork(u.cleaning.work_order.id)} className={`${QUIET} flex-1`}><Wrench size={15} /> {u.cleaning.work_order.ref}</button>}
          </div>
        )}
        {canDo('add') && <Taken key={u.held?.kind || ''} u={u} busy={busy} run={run} onBack={onBack} onStill={onStill} />}
        {canDo('edit') && (
          <form onSubmit={(e) => { e.preventDefault(); run('save', () => api.put(`/leasing/airbnb/units/${u.unit_id}`, v)); }} className={`${BOX} space-y-3`}>
            <L text="Its name on Airbnb (the same words, so a booking email finds it)"><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={120} className={`mt-1 ${FIELD}`} /></L>
            <L text="Who usually cleans it"><Who value={v.cleaner} onChange={(cleaner) => setV({ ...v, cleaner })} names={names} /><span className="mt-1 block text-xs text-mute">Leave it empty and it goes to the property’s cleaner by itself when a guest checks out.</span></L>
            {changed && <button disabled={!!busy} className={`${GO} w-full`}><Busy on={busy === 'save'} icon={Check} /> Save</button>}
          </form>
        )}
        {canDo('add') && (
          <div className={BOX}>
            <p className="text-sm font-medium">Block nights</p>
            {u.closed.map((c) => (
              <p key={c.id} className="mt-2 flex items-center gap-2 text-sm"><Lock size={14} className="shrink-0 text-mute" /><span className="min-w-0 flex-1 truncate">{fmt(c.start)} to {fmt(c.end)}<span className="text-mute"> · {c.ours ? c.note || 'Blocked here' : `Blocked on ${c.site}`}</span></span>
                {c.ours && <button disabled={!!busy} onClick={() => run('open', () => api.post(`/leasing/airbnb/nights/${c.id}/open`))} className="text-xs text-p1 hover:underline">Open again</button>}</p>
            ))}
            <form onSubmit={async (e) => { e.preventDefault(); if (await run('close', () => api.post(`/leasing/airbnb/units/${u.unit_id}/close`, n))) setN({ start: '', end: '', note: '' }); }} className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <L text="First night"><DateField value={n.start} onChange={(e) => setN({ ...n, start: e.target.value })} className={FIELD} wrap="mt-1 block" /></L>
                <L text="Open again on"><DateField value={n.end} min={n.start} onChange={(e) => setN({ ...n, end: e.target.value })} className={FIELD} wrap="mt-1 block" /></L>
              </div>
              <input value={n.note} onChange={(e) => setN({ ...n, note: e.target.value })} placeholder="Why (if needed)" maxLength={200} className={FIELD} />
              <button disabled={!!busy || !n.start || !n.end} className={`${QUIET} w-full`}><Busy on={busy === 'close'} icon={Lock} /> Block these nights</button>
            </form>
          </div>
        )}
        {links && canDo('add') && (
          <div className={BOX}>
            <p className="text-sm font-medium">Link from Airbnb or Vrbo</p>
            <p className="mt-1 text-xs text-mute">Brings its bookings here by itself, about every 20 minutes. On Airbnb: Calendar → pick the listing → Availability → Connect to another website → copy the Airbnb link.</p>
            {u.links.map((l) => (
              <p key={l.id} className="mt-2.5 flex items-center gap-2 text-sm">{l.ok ? <Check size={15} className="text-ok" /> : <AlertTriangle size={15} className="text-warn" />}<span className="min-w-0 flex-1">{l.site} {l.ok ? 'is connected' : <span className="text-warn">{l.last_error || 'is not read yet'}</span>}</span>
                {canDo('delete') && <button disabled={!!busy} aria-label={`Disconnect ${l.site}`} onClick={() => window.confirm('Disconnect this calendar? Its coming stays leave JNRPro. Nothing changes on their site.') && run('unlink', () => api.del(`/leasing/calendar/links/${l.id}`))} className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={14} /></button>}</p>
            ))}
            <form onSubmit={async (e) => { e.preventDefault(); if (await run('link', () => api.post('/leasing/calendar/links', { unit_id: u.unit_id, url }))) setUrl(''); }} className="mt-3 flex gap-2">
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste the link" autoComplete="off" aria-label="Calendar link of this listing" className={FIELD} />
              <button disabled={!!busy || !url.trim()} className={`${GO} shrink-0`}><Busy on={busy === 'link'} icon={Link2} /> Connect</button>
            </form>
          </div>
        )}
        {u.share_token && canDo('add') && <Give u={u} />}
        {canDo('edit') && <button disabled={!!busy} onClick={longTerm} className={`${QUIET} w-full`}><Busy on={busy === 'long'} icon={KeyRound} /> Change to long-term renting</button>}
      </div>
    </Sheet>
  );
}

function Add({ have, onClose, onSaved }) {
  const [places, setPlaces] = useState(null);
  const [v, setV] = useState({ unit_id: '', name: '', cleaner: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get('/properties/places').then(setPlaces).catch((e) => setError(e.message)); }, []);
  const options = useMemo(() => { if (!places) return null; const b = new Map(places.buildings.map((x) => [x.id, x.name])); return places.units.filter((u) => b.has(u.building_id) && !have.has(u.id)).map((u) => [String(u.id), `${u.unit_no} · ${b.get(u.building_id)}`]); }, [places, have]);
  const save = async (e) => { e.preventDefault(); setBusy(true); setError(''); try { await api.post('/leasing/airbnb/units', v); await onSaved(); onClose(); } catch (x) { setError(x.message); setBusy(false); } };
  return (
    <Sheet title="Add an Airbnb unit" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <L text="Unit"><Select value={v.unit_id} onChange={(e) => setV({ ...v, unit_id: e.target.value })} options={options || []} placeholder={options ? 'Choose the unit' : 'Loading…'} className={FIELD} wrap="mt-1 block" /></L>
        <L text="Its name on Airbnb"><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={120} className={`mt-1 ${FIELD}`} /></L>
        <L text="Who usually cleans it (if you know)"><input value={v.cleaner} onChange={(e) => setV({ ...v, cleaner: e.target.value })} maxLength={120} className={`mt-1 ${FIELD}`} /></L>
        <p className="text-xs text-mute">While it is an Airbnb unit it is not offered for a lease. You can change it back any time.</p>
        {error && <p className="text-sm text-bad">{error}</p>}
        <button disabled={busy || !v.unit_id} className={`${GO} w-full`}><Busy on={busy} icon={Plus} /> Add it</button>
      </form>
    </Sheet>
  );
}

function History({ names, onSaved }) {
  const [r, setR] = useState({ from: '', to: '' });
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get(`/leasing/airbnb/cleanings?from=${r.from}&to=${r.to}`).then((x) => { setD(x); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [r]);
  const by = [...(d?.rows || []).reduce((m, c) => m.set(c.cleaner || 'No name', (m.get(c.cleaner || 'No name') || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <DateRange from={d?.from || ''} to={d?.to || ''} onChange={(from, to) => setR({ from, to })} placeholder="Last 30 days" className={FIELD} wrap="w-full sm:w-64" />
        {by.map(([n, c]) => <span key={n} className="rounded-full border border-stroke px-3 py-1.5 text-xs">{n} <span className="text-mute">{c}</span></span>)}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!d ? !error && <Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" /> : d.rows.length === 0 ? <p className="py-8 text-center text-sm text-mute">Nothing was cleaned in these days.</p> : (
        <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
          {d.rows.map((c) => (
            <li key={c.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-0"><span className="block truncate font-medium">{c.name || `Unit ${c.unit_no}`}</span><span className="block truncate text-xs text-mute">Unit {c.unit_no} · {c.building}{c.work_order ? ` · ${c.work_order.ref}` : ''}</span></span>
              <span className="shrink-0 text-right"><span className="block">{c.cleaner || 'No name'}</span><span className="block text-xs text-mute">{when(c.cleaned_at)}</span></span>
              {(c.note || (c.marked_by && c.marked_by !== c.cleaner)) && <span className="w-full text-xs text-mute">{[c.note, c.marked_by && c.marked_by !== c.cleaner && `Saved by ${c.marked_by}`].filter(Boolean).join(' · ')}</span>}
              <Fix c={c} names={names} onSaved={() => Promise.all([load(), onSaved()])} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One listing: paste its Airbnb (or Vrbo) calendar link beside its name, and its bookings come by themselves. */
function ConnectRow({ u, onSaved }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.post('/leasing/calendar/links', { unit_id: u.unit_id, url: url.trim() }); setUrl(''); await onSaved(); } catch (x) { setError(x.message); }
    setBusy(false);
  };
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{nameOf(u)} <span className="font-normal text-mute">· Unit {u.unit_no}</span></span>
        {u.links.length === 0 ? <span className="shrink-0 text-xs text-mute">Not connected</span> : u.links.map((l) => (
          <span key={l.id} className={`flex shrink-0 items-center gap-1 text-xs ${l.ok ? 'text-ok' : 'text-warn'}`}>{l.ok ? <Check size={13} /> : <AlertTriangle size={13} />} {l.site} {l.ok ? 'connected' : 'is not working'}</span>
        ))}
      </div>
      <Reads u={u} />
      <form onSubmit={save} className="mt-2 flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={u.links.length ? 'Paste another link, like Vrbo' : 'Paste its Airbnb link here'} autoComplete="off" aria-label={`Calendar link of ${nameOf(u)}`} className={FIELD} />
        <button disabled={busy || !url.trim()} className={`${GO} shrink-0`}><Busy on={busy} icon={Link2} /> Connect</button>
      </form>
      {error && <p role="alert" className="mt-1.5 text-xs text-bad">{error}</p>}
    </li>
  );
}

/** Every listing on one page, to connect them one after the other. */
function Connect({ units, onSaved }) {
  const on = units.filter((u) => u.links.length > 0).length;
  return (
    <div className="max-w-3xl space-y-4">
      <div className={BOX}>
        <p className="text-sm font-medium">{on} of {units.length} connected</p>
        <p className="mt-1 text-xs text-mute">Each Airbnb listing has its own link, and the link does not say which unit it is. So paste each one beside its unit. After that its bookings come here by themselves, about every 20 minutes.</p>
        <p className="mt-2 text-xs text-mute">On Airbnb: Calendar → pick the listing → Availability → Connect to another website → copy the Airbnb link.</p>
      </div>
      <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke">{units.map((u) => <ConnectRow key={u.unit_id} u={u} onSaved={onSaved} />)}</ul>
    </div>
  );
}

export default function Airbnb({ onWork }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState('units');
  const [only, setOnly] = useState(null);
  const [open, setOpen] = useState(null); // 'add', { unit } or { clean }
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get('/leasing/airbnb').then((r) => { setD(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const act = async (u, path) => { setBusy(u.unit_id); try { await api.post(`/leasing/airbnb${path}`); await load(); } catch (e) { setError(e.message); } setBusy(null); };

  // They are gone (Back asks if it is clean), or it was marked clean: what still keeps its nights taken is said.
  const back = (u) => setOpen({ back: u });
  const after = (u) => async (r) => {
    await load();
    setError(r?.lease ? `${nameOf(u)} still has a lease until ${fmt(r.lease)}, so its nights stay taken. End that lease in Leasing to open it on Airbnb.`
      : r?.making ? `${nameOf(u)} is marked clean, but ${r.making} of its make-ready is not finished, so its nights stay taken until it is.` : '');
  };
  const still = (u) => act(u, `/units/${u.unit_id}/still`);

  const units = d?.units || [];
  const is = (u, k) => (k === 'out' ? u.leaves_today : k === 'in' ? u.arrives_today : u.state === k);
  const chips = [...Object.entries(STATE).map(([k, [l, , dot]]) => [k, l, dot]), ['out', 'Leaving today', 'bg-orange-400'], ['in', 'Arriving today', 'bg-violet-400']].map(([k, l, dot]) => [k, l, dot, units.filter((u) => is(u, k)).length]).filter(([k, , , n]) => n || ['dirty', 'ready', 'guest'].includes(k));
  const shown = only ? units.filter((u) => is(u, only)) : units;
  const order = ['leaving', 'dirty', 'cleaning', 'making', 'unknown', 'ready', 'guest', 'rented', 'leased', 'closed'];
  const groups = [...shown.reduce((m, u) => m.set(u.place || u.building, [...(m.get(u.place || u.building) || []), u]), new Map())].map(([p, list]) => [p, [...list].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))]);
  const current = open?.unit && units.find((u) => u.unit_id === open.unit);
  const have = useMemo(() => new Set(units.map((u) => u.unit_id)), [d]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-full bg-white/5 p-1 text-sm">{[['units', 'Units'], ['history', 'Who cleaned what'], ...(canDo('add') ? [['connect', 'Connect']] : [])].map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k} className={`rounded-full px-4 py-1.5 ${tab === k ? 'bg-white/15 text-txt' : 'text-mute'}`}>{l}</button>)}</div>
        <span className="flex-1" />
        {canDo('add') && <button onClick={() => setOpen('add')} className={GO}><Plus size={16} /> Add a unit</button>}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {tab === 'history' ? <History names={d?.cleaners || []} onSaved={load} /> : tab === 'connect' && d ? <Connect units={units} onSaved={load} /> : !d ? !error && <Loader2 size={18} className="mx-auto my-10 animate-spin text-mute" /> : (
        <>
          {units.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">
              {chips.map(([k, l, dot, n]) => (
                <button key={k} onClick={() => setOnly(only === k ? null : k)} aria-pressed={only === k} className={`flex shrink-0 items-center gap-2 rounded-2xl border px-3.5 py-2 text-sm ${only === k ? 'border-p1 bg-p1/10' : 'border-stroke hover:bg-white/5'}`}>
                  <span className={`size-2.5 rounded-full ${dot}`} />{l}<span className="font-medium tabular-nums">{n}</span>
                </button>
              ))}
            </div>
          )}
          {units.length === 0 && <div className="flex flex-col items-center gap-3 py-14 text-center text-sm text-mute"><BedDouble size={28} /><p>No Airbnb units yet. Add each one with the name it has on Airbnb.</p></div>}
          {groups.map(([p, list]) => (
            <section key={p}>
              {groups.length > 1 && <h2 className="mb-2 text-sm font-medium">{p}</h2>}
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {list.map((u) => <Card key={u.unit_id} u={u} busy={busy} onAct={act} onClean={(x) => setOpen({ clean: x })} onBack={back} onStill={still} onLonger={(x) => setOpen({ longer: x })} onOpen={() => setOpen({ unit: u.unit_id })} />)}
              </div>
            </section>
          ))}
          {only && shown.length === 0 && <p className="py-6 text-center text-sm text-mute">None right now.</p>}
          {d.long_term.length > 0 && (
            <section className={BOX}>
              <h2 className="flex items-center gap-2 text-sm font-medium"><Settings2 size={15} /> Changed to long-term</h2>
              {d.long_term.map((u) => (
                <p key={u.unit_id} className="mt-2 flex items-center gap-3 text-sm"><span className="min-w-0 flex-1 truncate">Unit {u.unit_no}{u.name ? ` · ${u.name}` : ''}<span className="text-mute"> · since {fmt(u.off_on)}</span></span>
                  {canDo('add') && <button disabled={busy === u.unit_id} onClick={async () => { setBusy(u.unit_id); try { await api.post('/leasing/airbnb/units', { unit_id: u.unit_id }); await load(); } catch (e) { setError(e.message); } setBusy(null); }} className="shrink-0 text-xs text-p1 hover:underline">Back to Airbnb</button>}</p>
              ))}
            </section>
          )}
        </>
      )}
      {open === 'add' && <Add have={have} onClose={() => setOpen(null)} onSaved={load} />}
      {current && <Unit key={current.unit_id} u={current} names={d.cleaners} onClose={() => setOpen(null)} onSaved={load} onClean={() => setOpen({ clean: current })} onBack={back} onStill={still} onLonger={() => setOpen({ longer: current })} onWork={onWork} />}
      {open?.longer && <Longer u={open.longer} onClose={() => setOpen(null)} onSaved={load} />}
      {open?.back && <Back u={open.back} onClose={() => setOpen(null)} onSaved={after(open.back)} />}
      {open?.clean && <Clean u={open.clean} names={d.cleaners} onClose={() => setOpen(null)} onSaved={after(open.clean)} />}
    </div>
  );
}
