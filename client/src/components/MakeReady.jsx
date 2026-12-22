import { useEffect, useState } from 'react';
import { ArrowRight, Check, CheckCheck, Loader2, Minus, Plus, Sparkles, Wrench } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { can } from '../lib/modules';
import { usDate as fmt } from '../lib/usFormat';
import Select from './Select';
import TalkBox from './TalkBox';

// A unit between two tenants: move-out inspection → pre-clean → repairs → final clean → ready. The property manager does
// the inspection and sends the cleaner with one tap; each step after that starts by itself when the one before it is
// done, and is a work order of the cleaner's or of maintenance's (server/makeReady.js). Shown in Crew, and its button
// also where the inspection is (Inspections.jsx, InspectionsBoard.jsx).

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-xs hover:bg-white/5';
const CARD = 'rounded-2xl border border-stroke bg-surface p-4';
/** Who may run this: the server asks for the same (server/modules.js, server/actions.js). */
export const mayMakeReady = () => canDo('add') && (can('leasing') || can('properties'));

const Tick = ({ on, onClick, title, note }) => (
  <button type="button" role="switch" aria-checked={on} onClick={onClick} className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left ${on ? 'border-p1/60 bg-p1/10' : 'border-stroke'}`}>
    <span className={`grid size-6 shrink-0 place-items-center rounded-full ${on ? 'bg-p1 text-white' : 'border border-stroke'}`}>{on && <Check size={14} />}</span>
    <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-mute">{note}</span></span>
  </button>
);

/** Send the cleaner to an empty unit: what is to be done in it, and off it goes. `damaged`: what the inspection found, a line each. */
export function SendCleaner({ unit, damaged = '', next, onDone, onCancel }) {
  const [v, setV] = useState({ pre: true, repairs: damaged || '', final: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { onDone(await api.post(`/leasing/units/${unit.unit_id}/turn`, v)); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={send} className={`${CARD} space-y-3 border-p1/50`}>
      <div>
        <p className="text-sm font-medium">Make unit {unit.unit_no} ready</p>
        <p className="text-xs text-mute">{next ? `${next.tenant} moves in ${fmt(next.start)}. ` : ''}Each step starts by itself when the one before it is done.</p>
      </div>
      <Tick on={v.pre} onClick={() => setV({ ...v, pre: !v.pre })} title="1. Pre-clean" note="The cleaner goes first, with photos before and after" />
      <div className="rounded-2xl border border-stroke p-3">
        <p className="text-sm font-medium">2. Repairs</p>
        <p className="text-xs text-mute">{damaged ? 'What the inspection found damaged. Change it or add to it. Leave it empty for no repairs.' : 'What maintenance has to fix, one thing on a line. Leave it empty for no repairs.'}</p>
        <TalkBox value={v.repairs} onChange={(e) => setV({ ...v, repairs: e.target.value })} rows={Math.min(8, Math.max(3, v.repairs.split('\n').length + 1))} maxLength={2000} placeholder="Kitchen faucet drips, touch up the paint in the hall…" aria-label="Repairs" className={`${FIELD} mt-2 resize-none`} />
      </div>
      <Tick on={v.final} onClick={() => setV({ ...v, final: !v.final })} title="3. Final clean" note="The cleaner comes back after the repairs, with photos again" />
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button disabled={busy || (!v.pre && !v.final && !v.repairs.trim())} className={GO}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} {v.pre ? 'Send the cleaner' : v.repairs.trim() ? 'Send maintenance' : 'Send the cleaner'}</button>
        <button type="button" onClick={onCancel} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
      </div>
    </form>
  );
}

const STEP = { pre: 'Pre-clean', repairs: 'Repairs', final: 'Final clean' };
const LOOK = { done: 'bg-ok/10 text-ok', going: 'bg-p1/20 font-medium text-p1', todo: 'border border-stroke/70 text-mute', off: 'border border-dashed border-stroke/60 text-mute/60 line-through' };
/** What is happening in a step that is going, in a few words. */
const doing = (w) => ({ open: 'nobody has it', assigned: 'not accepted yet', accepted: 'accepted', coming: 'on the way', in_progress: 'at work' }[w.stage]);

export function Steps({ t, onOpen }) {
  return (
    <ol className="flex flex-wrap items-center gap-1.5 text-xs">
      {t.inspected_on && <li className="flex items-center gap-1.5"><span className={`flex items-center gap-1 rounded-full px-2.5 py-1 ${LOOK.done}`}><Check size={12} /> Inspected</span></li>}
      {t.steps.map((step, n) => {
        const s = t.started_at || t.ready_at ? step : { ...step, state: 'todo' }; // nothing is left out before it is decided
        const w = s.orders.find((o) => !['done', 'closed', 'cancelled'].includes(o.stage)) || s.orders[s.orders.length - 1];
        const words = <>{s.state === 'done' ? <Check size={12} /> : s.state === 'off' ? <Minus size={12} /> : s.key === 'repairs' ? <Wrench size={12} /> : <Sparkles size={12} />} {STEP[s.key]}{s.orders.length > 1 && ` (${s.orders.length})`}</>;
        return (
          <li key={s.key} className="flex items-center gap-1.5">
            {(n > 0 || t.inspected_on) && <ArrowRight size={12} className="text-mute/60 rtl:-scale-x-100" />}
            {w && onOpen ? <button type="button" onClick={() => onOpen(w.id)} className={`flex items-center gap-1 rounded-full px-2.5 py-1 hover:brightness-110 ${LOOK[s.state]}`}>{words}</button>
              : <span className={`flex items-center gap-1 rounded-full px-2.5 py-1 ${LOOK[s.state]}`}>{words}</span>}
          </li>
        );
      })}
      <li className="flex items-center gap-1.5"><ArrowRight size={12} className="text-mute/60 rtl:-scale-x-100" /><span className={`flex items-center gap-1 rounded-full px-2.5 py-1 ${t.ready_at ? LOOK.done : LOOK.todo}`}>{t.ready_at && <CheckCheck size={12} />} Ready</span></li>
    </ol>
  );
}

function Turn({ t, onOpen, onChange }) {
  const [sending, setSending] = useState(false);
  const [more, setMore] = useState(null); // more repairs, being written
  const [error, setError] = useState('');
  const act = async (fn) => { setError(''); try { await fn(); setMore(null); await onChange(); } catch (e) { setError(e.message); } };
  if (sending) return <li><SendCleaner unit={t} damaged={t.damaged || ''} next={t.next} onCancel={() => setSending(false)} onDone={() => { setSending(false); onChange(); }} /></li>;
  const going = t.steps.flatMap((s) => s.orders).filter((o) => !['done', 'closed', 'cancelled'].includes(o.stage));
  const may = mayMakeReady() && !t.ready_at;
  return (
    <li className={`${CARD} space-y-3 ${t.started_at ? '' : 'border-warn/50'}`}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm"><span className="font-medium">Unit {t.unit_no}</span> <span className="text-mute">{[t.building, t.tenant && `${t.tenant} moved out`].filter(Boolean).join(' · ')}</span></p>
        {t.ready_at ? <span className="text-xs text-ok">Ready since {fmt(new Date(t.ready_at * 1000).toLocaleDateString('en-CA'))}</span>
          : t.next && <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">{t.next.tenant} moves in {fmt(t.next.start)}</span>}
      </div>
      <Steps t={t} onOpen={onOpen} />
      {going.map((o) => <p key={o.id} className="text-xs text-mute">{o.assigned_to || 'Nobody yet'}: {doing(o)}</p>)}
      {more !== null && (
        <form onSubmit={(e) => { e.preventDefault(); act(() => api.post(`/leasing/turns/${t.id}/repairs`, { repairs: more })); }} className="space-y-2">
          <TalkBox autoFocus value={more} onChange={(e) => setMore(e.target.value)} rows={2} maxLength={2000} placeholder="What maintenance has to fix as well" aria-label="Repairs" className={`${FIELD} resize-none`} />
          <div className="flex gap-2"><button disabled={!more.trim()} className={GO}><Wrench size={15} /> Send to maintenance</button><button type="button" onClick={() => setMore(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button></div>
        </form>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
      {may && more === null && (
        <div className="flex flex-wrap gap-2">
          {!t.started_at && <button onClick={() => setSending(true)} className={GO}><Sparkles size={15} /> Send the cleaner</button>}
          {t.started_at && <button onClick={() => setMore('')} className={QUIET}><Plus size={13} /> Add a repair</button>}
          {going.length === 0 && <button onClick={() => confirm(`Unit ${t.unit_no} is ready as it is? What is not done yet is left out.`) && act(() => api.post(`/leasing/turns/${t.id}/ready`))} className={QUIET}><CheckCheck size={13} /> Ready as it is</button>}
        </div>
      )}
    </li>
  );
}

/** Every unit being made ready: what waits for the manager first, then what is going, then the last ones finished. */
export default function MakeReady({ turns, onOpen, onChange }) {
  const [units, setUnits] = useState(null); // another empty unit, being picked
  const [pick, setPick] = useState(null);
  const [all, setAll] = useState(false);
  const choosing = units !== null;
  useEffect(() => { if (choosing && !units.length) api.get('/leasing/work-orders/units').then(setUnits).catch(() => {}); }, [choosing]);
  const busy = new Set(turns.filter((t) => !t.ready_at).map((t) => t.unit_id));
  const [live, ready] = [turns.filter((t) => !t.ready_at), turns.filter((t) => t.ready_at)];
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">After you finish a move-out inspection, the unit comes here. You send the cleaner once; the repairs, the final clean and the notice that it is ready go by themselves.</p>
      {live.length > 0 ? <ul className="space-y-3">{live.map((t) => <Turn key={t.id} t={t} onOpen={onOpen} onChange={onChange} />)}</ul>
        : <p className="rounded-2xl border border-dashed border-stroke px-4 py-6 text-center text-sm text-mute">No unit is being made ready now.</p>}
      {mayMakeReady() && (pick ? <SendCleaner unit={pick} onCancel={() => { setPick(null); setUnits(null); }} onDone={() => { setPick(null); setUnits(null); onChange(); }} />
        : choosing ? <Select value="" onChange={(e) => { const u = units.find((x) => String(x.id) === String(e.target.value)); if (u) setPick({ unit_id: u.id, unit_no: u.unit_no }); }} placeholder="Which empty unit?" aria-label="Unit" className={FIELD}
          options={units.filter((u) => !busy.has(u.id)).map((u) => ({ value: u.id, label: `Unit ${u.unit_no} · ${u.building}` }))} />
        : <button onClick={() => setUnits([])} className={QUIET}><Plus size={13} /> Another empty unit</button>)}
      {ready.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-medium">Ready in the last month</p>
          <ul className="space-y-3">{(all ? ready : ready.slice(0, 5)).map((t) => <Turn key={t.id} t={t} onOpen={onOpen} onChange={onChange} />)}</ul>
          {ready.length > 5 && !all && <button onClick={() => setAll(true)} className={QUIET}>Show all {ready.length}</button>}
        </div>
      )}
    </div>
  );
}
