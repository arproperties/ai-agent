import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, HandCoins, Loader2, Send, Trophy, Undo2, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { today } from '../lib/region';
import { usDate as fmt } from '../lib/usFormat';
import DateField from './DateField';
import Sheet from './Sheet';
import TalkBox from './TalkBox';

// The property managers' bonuses (server/bonuses.js), a property a month. Nothing is typed here: the leases, renewals and
// inspections done in the app are on it by themselves, each one checked. The admin approves it or sends it back.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm hover:bg-white/5 disabled:opacity-50';
const SMALL = 'shrink-0 rounded-full border border-stroke px-2.5 py-1 text-xs text-mute hover:bg-white/5 hover:text-txt';
const CARD = 'rounded-2xl border border-stroke bg-white/[0.02]';
const STATUS = { open: ['Not sent yet', 'bg-white/10 text-mute'], back: ['Sent back', 'bg-warn/15 text-warn'], sent: ['With the admin', 'bg-p1/15 text-txt'], approved: ['Approved', 'bg-ok/15 text-ok'], paid: ['Paid', 'bg-ok/15 text-ok'] };
const Mark = ({ status }) => <span className={`rounded-full px-2.5 py-1 text-xs ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;
const usd = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const step = (m, by) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7); };
/** What was checked about a line: a tick for what is right, a warning for what is not. */
function Checks({ list }) {
  return (
    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
      {list.map(([ok, say], i) => <span key={i} className={`flex items-center gap-1 ${ok ? 'text-ok' : 'text-warn'}`}>{ok ? <Check size={12} /> : <AlertTriangle size={12} />}{say}</span>)}
    </p>
  );
}

function Line({ l, decide }) {
  return (
    <li className="flex items-start gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-medium">{l.whole ? l.title : `Unit ${l.unit}`}</span>
          {!l.whole && <span>{l.title}</span>}
          {l.term && <span className="text-mute">· {l.term}</span>}
          {l.rent > 0 && <span className="text-mute">· rent {usd(l.rent)}</span>}
        </p>
        {!l.whole && <p className="text-xs text-mute">{[fmt(l.on), l.tenant, l.building, l.who && `by ${l.who}`].filter(Boolean).join(' · ')}</p>}
        <Checks list={l.checks} />
        {l.paper && <a href={`/api/leasing/docs/${l.paper}/file`} target="_blank" rel="noreferrer" className={`mr-2 mt-2 inline-block ${SMALL}`}>Open the lease</a>}
        {decide && (l.counts
          ? <button onClick={() => decide(l, l.ok ? false : null)} className={`mt-2 ${SMALL}`}>Do not count it</button>
          : <button onClick={() => decide(l, l.ok ? null : true)} className={`mt-2 ${SMALL}`}>Count it anyway</button>)}
      </div>
      <div className="shrink-0 text-right">
        <p className={`text-sm font-medium ${l.counts ? '' : l.going ? 'text-mute' : 'text-mute line-through'}`}>{usd(l.rate)}</p>
        <p className="text-[11px] text-mute">{l.counts ? (l.counted ? 'counted by the admin' : 'counts') : l.whole ? (l.going ? 'not yet' : 'not earned') : l.counted === false || l.closed ? 'not counted' : 'needs a look'}</p>
      </div>
    </li>
  );
}

/** A word with it: for the admin, or the reason it goes back. */
function Ask({ title, say, label, button, onClose, onSave }) {
  const [v, setV] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e) => { e.preventDefault(); setBusy(true); try { await onSave(v); onClose(); } catch (err) { setError(err.message); setBusy(false); } };
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {say && <p className="text-sm text-mute">{say}</p>}
        <TalkBox value={v} onChange={(e) => setV(e.target.value)} rows={3} placeholder={label} className={FIELD} />
        {error && <p className="text-sm text-bad">{error}</p>}
        <button disabled={busy} className={`${GO} w-full`}>{busy && <Loader2 size={16} className="animate-spin" />}{button}</button>
      </form>
    </Sheet>
  );
}

function Rates({ rates, onClose, onSaved }) {
  const [v, setV] = useState(rates);
  const [error, setError] = useState('');
  const save = async (e) => { e.preventDefault(); try { await api.put('/leasing/bonuses/rates', v); onSaved(); onClose(); } catch (err) { setError(err.message); } };
  return (
    <Sheet title="Bonus amounts" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm text-mute">What each thing pays. A sheet already approved stays as it was.</p>
        {[['new', 'New lease'], ['renewal', 'Lease renewal'], ['hud', 'Passed housing inspection'], ['vacant', 'No vacant units at the end of the month'], ['debt', 'Nobody owes at the end of the month']].map(([k, l]) => (
          <label key={k} className="flex items-center gap-3 text-sm"><span className="flex-1">{l}</span>
            <input type="number" min="0" step="any" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} className={`${FIELD} !w-28 text-right`} /></label>
        ))}
        {error && <p className="text-sm text-bad">{error}</p>}
        <button className={`${GO} w-full`}>Save</button>
      </form>
    </Sheet>
  );
}

function One({ place, month, master, onChanged }) {
  const [s, setS] = useState(null);
  const [ask, setAsk] = useState(null);
  const [error, setError] = useState('');
  const [paidOn, setPaidOn] = useState(today());
  const [busy, setBusy] = useState(false);
  const at = `/leasing/bonuses/${place}/${month}`;
  useEffect(() => { setS(null); setError(''); api.get(at).then(setS).catch((e) => setError(e.message)); }, [at]);
  const act = async (fn) => { setBusy(true); setError(''); try { const r = await fn(); if (r?.lines) setS(r); onChanged(); } catch (e) { setError(e.message); } setBusy(false); };
  if (error && !s) return <p className="py-6 text-sm text-bad">{error}</p>;
  if (!s) return <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Checking the leases…</p>;
  const sent = s.status === 'sent';
  const done = ['approved', 'paid'].includes(s.status);
  const decide = master && !done ? (l, counted) => act(() => api.post(`${at}/line`, { key: l.key, counted })) : null;
  const list = (lines) => <ul className="divide-y divide-stroke">{lines.map((l) => <Line key={l.key} l={{ ...l, closed: done, going: l.whole && !s.month_over }} decide={decide} />)}</ul>;
  const own = s.lines.filter((l) => !l.whole);
  return (
    <div className="space-y-4">
      <section className={`${CARD} flex flex-wrap items-center gap-x-6 gap-y-3 p-4`}>
        <div className="min-w-0 flex-1 basis-60">
          <p className="flex flex-wrap items-center gap-2"><span className="text-base font-medium">{s.place.name}</span><Mark status={s.status} /></p>
          <p className="mt-1 text-sm text-mute">{s.status === 'open' ? (s.month_over ? 'The month is over' : `So far in ${s.month_name}`) : sent || done ? `Sent by ${s.sent_by || 'the app at the end of the month'}` : s.month_name}</p>
        </div>
        <div className="text-right"><p className="text-2xl font-light">{usd(s.total)}</p>
          <p className="text-xs text-mute">{s.look > 0 && !done ? `and ${usd(s.look)} that needs a look` : 'checked'}</p></div>
      </section>

      {s.status === 'back' && s.answer && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">The admin sent it back: {s.answer}</p>}
      {done && s.answer && <p className="rounded-2xl border border-stroke px-4 py-3 text-sm">From the admin: {s.answer}</p>}
      {s.note && (sent || done) && <p className="rounded-2xl border border-stroke px-4 py-3 text-sm">From {s.sent_by || 'the manager'}: {s.note}</p>}

      <section className={CARD}>
        <header className="border-b border-stroke px-4 py-3"><h2 className="text-sm font-medium">Leases and inspections</h2></header>
        {own.length ? list(own) : <p className="px-4 py-6 text-sm text-mute">Nothing yet in {s.month_name}. New leases, renewals and inspections come here by themselves.</p>}
      </section>
      <section className={CARD}>
        <header className="border-b border-stroke px-4 py-3"><h2 className="text-sm font-medium">The whole property</h2></header>
        {list(s.lines.filter((l) => l.whole))}
      </section>

      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!sent && !done && (master || canDo('add')) && (s.total > 0 || s.look > 0) && <button disabled={busy} onClick={() => setAsk('send')} className={GO}><Send size={15} /> {s.status === 'back' ? 'Send it again' : 'Send it now'}</button>}
        {sent && !master && <span className="text-sm text-mute">Sent to the admin. You will see the answer here.</span>}
        {sent && master && <>
          <button disabled={busy} onClick={() => act(() => api.post(`${at}/decide`, { ok: true }))} className={GO}><Check size={15} /> Approve {usd(s.total)}</button>
          <button disabled={busy} onClick={() => setAsk('back')} className={QUIET}><Undo2 size={15} /> Send it back</button></>}
        {s.status === 'approved' && master && <span className="flex flex-wrap items-center gap-2 text-sm">Paid on <DateField value={paidOn} max={today()} onChange={(e) => setPaidOn(e.target.value)} className={`${FIELD} !w-40`} aria-label="Paid on" />
          <button disabled={busy || !paidOn} onClick={() => act(() => api.post(`${at}/paid`, { paid_on: paidOn }))} className={QUIET}><Check size={15} /> Mark it paid</button></span>}
        {s.status === 'paid' && <span className="flex items-center gap-2 text-sm text-mute">Paid on {fmt(s.paid_on)}{master && <button onClick={() => act(() => api.post(`${at}/paid`, { paid_on: null }))} className={SMALL}><X size={12} className="inline" /> Not paid</button>}</span>}
      </div>
      {!s.month_over && !done && <p className="text-xs text-mute">This sheet is only for {s.month_name}: what starts or is done in that month. At the end of the month the app checks everything once more and sends it to the admin by itself. Nothing has to be pressed. A renewal comes here when the lease is renewed in the app, or when its signed lease is added to the tenant’s papers.</p>}

      {ask === 'send' && <Ask title="Send to the admin" say={`${s.place.name}, ${s.month_name}: ${usd(s.total)}${s.look ? `, and ${usd(s.look)} the admin will look at` : ''}.`} label="Note for the admin (if needed)" button="Send it" onClose={() => setAsk(null)} onSave={async (note) => { setS(await api.post(`${at}/send`, { note })); onChanged(); }} />}
      {ask === 'back' && <Ask title="Send it back" label="What has to be changed?" button="Send it back" onClose={() => setAsk(null)} onSave={async (answer) => { setS(await api.post(`${at}/decide`, { ok: false, answer })); onChanged(); }} />}
    </div>
  );
}

const WORD = { new: ['new lease', 'new leases'], renewal: ['renewal', 'renewals'], hud: ['inspection', 'inspections'], vacant: ['month fully rented', 'months fully rented'], debt: ['month with nobody owing', 'months with nobody owing'] };

/** One property's year: what was earned, month by month, what for, and what this month still has in it. */
function Year({ p, first, most, onMonth }) {
  return (
    <section className={CARD}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stroke px-4 py-3">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">{first && <Trophy size={16} className="shrink-0 text-warn" aria-label="Most earned" />}{p.name}{p.city && <span className="text-xs font-normal text-mute">{p.city}</span>}</h2>
        <p className="text-2xl font-light">{usd(p.total)}</p>
      </header>
      <div className="grid gap-5 p-4 md:grid-cols-2">
        <div>
          <p className="mb-2 text-xs text-mute">Earned each month</p>
          <ul className="space-y-1">
            {p.months.map((m) => (
              <li key={m.month}><button onClick={() => onMonth(p.id, m.month)} title={`${m.name}: ${usd(m.total)}. Tap to open it`} className="grid w-full grid-cols-[5.5rem_1fr_auto] items-center gap-3 rounded-lg px-1 py-1.5 text-left text-sm hover:bg-white/5">
                <span>{m.name}</span>
                <span className="h-3"><span className="block h-full rounded-r bg-p1" style={{ width: m.total ? `max(3px, ${(m.total / most) * 100}%)` : 0 }} /></span>
                <span className="text-right">{usd(m.total)}<span className="block text-[11px] text-mute">{m.status === 'open' ? (m.look > 0 ? `+ ${usd(m.look)} to check` : 'so far') : STATUS[m.status][0]}</span></span>
              </button></li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-mute">{Object.entries(p.by).filter(([, b]) => b.n).map(([k, b]) => `${b.n} ${WORD[k][b.n === 1 ? 0 : 1]} (${usd(b.amount)})`).join(' · ') || 'Nothing earned yet this year.'}</p>
        </div>
        {p.can.length > 0 && (
          <div>
            <p className="mb-2 text-xs text-mute">Still to earn this month</p>
            <ul className="space-y-2">
              {p.can.map((c) => (
                <li key={c.kind} className="flex items-center gap-3 rounded-xl border border-stroke px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">{c.title && <span className="block">{c.title}</span>}<span className={c.title ? 'block text-xs text-mute' : ''}>{c.say}</span></span>
                  <span className="shrink-0 text-right font-medium">{usd(c.each)}{c.n > 0 && <span className="block text-[11px] font-normal text-mute">each</span>}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function Report({ onMonth }) {
  const [year, setYear] = useState(today().slice(0, 4));
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { setR(null); api.get(`/leasing/bonuses/report?year=${year}`).then(setR).catch((e) => setError(e.message)); }, [year]);
  if (error) return <p className="text-sm text-bad">{error}</p>;
  if (!r) return <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Adding it up…</p>;
  const most = Math.max(1, ...r.properties.flatMap((p) => p.months.map((m) => m.total)));
  const years = []; for (let y = +today().slice(0, 4); y >= +r.first; y--) years.push(String(y));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex-1"><p className="text-xs text-mute">Earned in {r.year}</p><p className="text-4xl font-light">{usd(r.total)}</p></div>
        {years.length > 1 && <div className="flex gap-1.5">{years.map((y) => <button key={y} onClick={() => setYear(y)} aria-pressed={y === year} className={`rounded-full border px-3 py-1.5 text-sm ${y === year ? 'border-p1 bg-p1/15' : 'border-stroke text-mute'}`}>{y}</button>)}</div>}
      </div>
      {r.properties.map((p, i) => <Year key={p.id} p={p} first={i === 0 && r.properties.length > 1 && p.total > 0} most={most} onMonth={onMonth} />)}
      {!r.properties.length && <p className="py-10 text-sm text-mute">No property yet.</p>}
    </div>
  );
}

export default function Bonuses() {
  const [view, setView] = useState('month');
  const [month, setMonth] = useState(today().slice(0, 7));
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null); // the property whose sheet is open, when there are several
  const [rates, setRates] = useState(false);
  const [error, setError] = useState('');
  const load = () => api.get(`/leasing/bonuses?month=${month}`).then((r) => { setData(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [month]);
  const many = data?.sheets.length > 1;
  const at = many ? open : data?.sheets[0]?.id;
  return (
    <div className="space-y-4">
      <div className="flex gap-1.5">{[['month', 'By month'], ['report', 'Report']].map(([k, l]) => <button key={k} onClick={() => { setView(k); if (k === 'month') load(); }} aria-pressed={view === k} className={`rounded-full border px-4 py-2 text-sm ${view === k ? 'border-p1 bg-p1/15' : 'border-stroke text-mute hover:text-txt'}`}>{l}</button>)}</div>
      {view === 'report' ? <Report onMonth={(id, m) => { setOpen(id); setMonth(m); setView('month'); }} /> : <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-full border border-stroke">
          <button onClick={() => setMonth(step(month, -1))} aria-label="Month before" className="grid size-10 place-items-center rounded-full hover:bg-white/5"><ChevronLeft size={18} /></button>
          <span className="min-w-36 text-center text-sm">{new Date(`${month}-15T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
          <button onClick={() => setMonth(step(month, 1))} disabled={month >= today().slice(0, 7)} aria-label="Month after" className="grid size-10 place-items-center rounded-full hover:bg-white/5 disabled:opacity-30"><ChevronRight size={18} /></button>
        </div>
        <span className="flex-1" />
        {many && open && <button onClick={() => { setOpen(null); load(); }} className={QUIET}><ChevronLeft size={15} /> All properties</button>}
        {data?.may && <button onClick={() => setRates(true)} className={QUIET}><HandCoins size={15} /> Bonus amounts</button>}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!data && !error && <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Loading…</p>}
      {data && !data.sheets.length && <p className="py-10 text-sm text-mute">No property yet.</p>}
      {many && !open && (
        <ul className={`${CARD} divide-y divide-stroke`}>
          {data.sheets.map((s) => (
            <li key={s.id}><button onClick={() => setOpen(s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.03]">
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{s.name}</span><span className="block text-xs text-mute">{[s.city, s.lines ? `${s.lines} lease${s.lines === 1 ? '' : 's'} and inspections` : 'nothing yet'].filter(Boolean).join(' · ')}</span></span>
              <span className="shrink-0"><Mark status={s.status} /></span>
              <span className="shrink-0 text-right sm:w-28 text-sm font-medium">{usd(s.total)}{s.look > 0 && <span className="block text-[11px] font-normal text-warn">+ {usd(s.look)} to look at</span>}</span>
              <ChevronRight size={16} className="text-mute" />
            </button></li>
          ))}
        </ul>
      )}
      {at && <One key={`${at}-${month}-${JSON.stringify(data.rates)}`} place={at} month={month} master={data.may} onChanged={() => many && load()} />}
      {rates && <Rates rates={data.rates} onClose={() => setRates(false)} onSaved={load} />}
      </>}
    </div>
  );
}
