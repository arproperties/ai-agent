import { useEffect, useState } from 'react';
import { BadgeDollarSign, Check, Loader2, Plus, Trash2, Wand2 } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { askFor, isPicked } from '../lib/picked';
import { money } from '../lib/region';
import Select from './Select';
import PlacePick from './PlacePick';
import TalkBox from './TalkBox';

// What a person pays a month (server/rentPrices.js). PriceFor: the price for one prospect, worked out from the
// unit's usual rent, the lease length and their credit score, or another one with the reason. RentPrices: the
// usual rent of every unit, and each property's rules.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const QUIET = 'flex items-center justify-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt disabled:opacity-50';
const L = ({ text, children, wide }) => <label className={`block ${wide ? 'sm:col-span-2' : ''}`}><span className="mb-1 block text-xs text-txt/80">{text}</span>{children}</label>;
const signed = (n) => (n > 0 ? `+ ${money(n)}` : n < 0 ? `− ${money(-n)}` : 'No change');
const LENGTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 18, 24, 36];

/** The line on a prospect's card. */
export const priceLine = (x) => (x ? `${money(x.rent)} · ${x.months} month${x.months === 1 ? '' : 's'}` : '');

export function PriceFor({ p, places, onDone, onCancel }) {
  const [ask, setAsk] = useState({ unit_id: String(p.unit_id || p.price?.unit_id || ''), months: String(p.price?.months || 12), score: '' });
  const [w, setW] = useState(null);
  const [own, setOwn] = useState(''); // another price than the rules say
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      const score = ask.score.length === 3 ? ask.score : '';
      api.get(`/leasing/prospects/${p.id}/price?${new URLSearchParams({ ...ask, score })}`).then((x) => { if (on) { setW(x); setError(''); } }).catch((e) => on && setError(e.message));
    }, 200);
    return () => { on = false; clearTimeout(t); };
  }, [ask.unit_id, ask.months, ask.score]);
  const units = places.units.filter((u) => !p.building_id || u.building_id === p.building_id);
  const rent = own === '' ? w?.suggested : Number(own);
  const differs = !!w?.unit && w.suggested !== null && own !== '' && Number(own) !== w.suggested;
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await api.post(`/leasing/prospects/${p.id}/price`, { ...ask, rent: own, reason: differs ? reason : '' }); onDone(); } catch (err) { setError(err.message); setBusy(false); }
  };
  const row = (k, v, tone = '') => <div className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className={`tabular-nums ${tone}`}>{v}</dd></div>;
  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-p1/40 p-4 md:col-span-2 xl:col-span-3">
      <p className="font-medium">Price for {p.full_name}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <L text="Unit">
          <Select value={ask.unit_id} onChange={(e) => setAsk({ ...ask, unit_id: e.target.value })} disabled={!!p.unit_id} placeholder="Choose the unit" className={FIELD}
            options={units.map((u) => [String(u.id), `Unit ${u.unit_no}${p.building_id ? '' : ` · ${places.buildings.find((b) => b.id === u.building_id)?.name || ''}`}`])} />
        </L>
        <L text="Lease length"><Select value={ask.months} onChange={(e) => setAsk({ ...ask, months: e.target.value })} className={FIELD} options={LENGTHS.map((n) => [String(n), n === 1 ? '1 month' : `${n} months`])} /></L>
        <L text="Credit score">
          {w?.from_report
            ? <p className={`${FIELD} text-mute`}>{w.score ? `${w.score}, from their report` : 'Counted from their report'}</p>
            : <input value={ask.score} onChange={(e) => setAsk({ ...ask, score: e.target.value.replace(/\D/g, '').slice(0, 3) })} inputMode="numeric" placeholder="Not known yet" className={FIELD} />}
        </L>
      </div>
      {!w && !error && <Loader2 size={16} className="animate-spin text-mute" />}
      {w?.unit && (
        <dl className="rounded-xl border border-stroke px-3.5 py-2 text-sm">
          {row('Usual rent', w.usual === null ? 'Not set yet' : money(w.usual))}
          {w.lease_change !== 0 && row(`For ${w.months} months`, signed(w.lease_change))}
          {!!w.credit_change && row('For the credit score', signed(w.credit_change))}
          {w.suggested !== null && <div className="mt-1 flex justify-between gap-3 border-t border-stroke pt-2 font-medium"><dt>By your rules</dt><dd className="tabular-nums">{money(w.suggested)}</dd></div>}
        </dl>
      )}
      {w?.asks_score && <p className="text-xs text-mute">Your rules look at the credit score too. Without one, this is the price before it.</p>}
      {w?.unit && (
        <div className="grid gap-3 sm:grid-cols-3">
          <L text={w.suggested === null ? 'Rent a month' : 'Another price (if needed)'}><input value={own} onChange={(e) => setOwn(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder={w.suggested === null ? '' : String(w.suggested)} className={FIELD} /></L>
          {differs && <L text="Why theirs is different" wide><TalkBox as="input" value={reason} onChange={(e) => setReason(e.target.value)} required className={FIELD} /></L>}
        </div>
      )}
      {differs && <p className="text-xs text-mute">The reason is kept with your name. Give the same deal to anyone else in the same situation.</p>}
      {w?.given?.length > 0 && (
        <div className="text-xs text-mute">
          <p className="mb-1">Given before</p>
          {w.given.slice(0, 4).map((g) => <p key={g.id}>{money(g.rent)} · unit {g.unit_no} · {g.months} months{g.by ? ` · ${g.by}` : ''} · {new Date(g.at).toLocaleDateString('en-US')}{g.reason ? ` · ${g.reason}` : ''}</p>)}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
        <button disabled={busy || !w?.unit || !(rent > 0)} className={GO}><Check size={15} /> {rent > 0 ? `Give ${money(rent)}` : 'Give this price'}</button>
      </div>
    </form>
  );
}

/** Credit made their price higher: the law asks for a notice, and a person sends it. */
export function NoticeOwed({ p, onDone }) {
  const [error, setError] = useState('');
  const sent = async () => {
    if (!confirm(`Was the adverse action notice sent to ${p.full_name} today?`)) return;
    try { await api.post(`/leasing/prospects/${p.id}/price/notice`, {}); onDone(); } catch (e) { setError(e.message); }
  };
  return (
    <div className="mx-4 mt-2 rounded-xl bg-warn/15 px-3 py-2 text-xs text-warn">
      <p>Their credit made this price higher. The law says they must get an adverse action notice.</p>
      {canDo('add') && <button onClick={sent} className="mt-1 underline">It was sent today</button>}
      {error && <p className="text-bad">{error}</p>}
    </div>
  );
}

function Usual({ u, fixed, onError }) {
  const [v, setV] = useState(u.rent ?? '');
  const [kept, setKept] = useState(u.rent ?? '');
  useEffect(() => { setV(u.rent ?? ''); setKept(u.rent ?? ''); }, [u.rent]);
  const save = async (next = v) => {
    if (String(next) === String(kept)) return;
    try { const r = await api.put(`/leasing/prices/units/${u.id}`, { rent: next }); setKept(r.rent ?? ''); setV(r.rent ?? ''); onError(''); } catch (e) { onError(`Unit ${u.unit_no}: ${e.message}`); setV(kept); }
  };
  return (
    <li className="flex items-center gap-3 px-4 py-2 text-sm">
      <span className="min-w-0 flex-1"><span className="block">Unit {u.unit_no}{u.airbnb && <span className="text-mute"> · Airbnb</span>}</span>
        <span className="block truncate text-xs text-mute">{u.last_rent ? `Last lease ${money(u.last_rent)}` : 'No lease yet'}</span></span>
      <input value={v} disabled={fixed} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ''))} onBlur={() => save()} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        inputMode="decimal" aria-label={`Usual rent of unit ${u.unit_no}`} placeholder="Not set" className="w-28 rounded-xl border border-stroke bg-white/[0.03] px-3 py-2 text-right tabular-nums outline-none focus:border-p1/70 disabled:opacity-70" />
    </li>
  );
}

const BLANK = { from: '', to: '', change: '' };
function Rules({ place, fixed, onSaved }) {
  const [v, setV] = useState({ lease: place.lease, credit: place.credit });
  const [said, setSaid] = useState('');
  const set = (k, i, f, x) => { setSaid(''); setV({ ...v, [k]: v[k].map((b, n) => (n === i ? { ...b, [f]: x } : b)) }); };
  const save = async () => {
    try { const r = await api.put(`/leasing/prices/rules/${place.id}`, v); setV(r); setSaid('Saved'); onSaved?.(); } catch (e) { setSaid(e.message); }
  };
  const box = 'w-full min-w-0 rounded-lg border border-stroke bg-white/[0.03] px-2.5 py-2 text-sm outline-none focus:border-p1/70 disabled:opacity-70';
  const part = (k, title, unit, hint) => (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <p className="mb-2 text-xs text-mute">{hint}</p>
      {v[k].length > 0 && <div className="mb-1 grid grid-cols-[1fr_1fr_1.2fr_2rem] gap-2 text-xs text-mute"><span>From ({unit})</span><span>To</span><span>Change a month</span><span /></div>}
      {v[k].map((b, i) => (
        <div key={i} className="mb-2 grid grid-cols-[1fr_1fr_1.2fr_2rem] items-center gap-2">
          <input value={b.from ?? ''} disabled={fixed} onChange={(e) => set(k, i, 'from', e.target.value.replace(/\D/g, ''))} inputMode="numeric" aria-label={`From, ${unit}`} className={box} />
          <input value={b.to ?? ''} disabled={fixed} onChange={(e) => set(k, i, 'to', e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="and up" aria-label={`To, ${unit}`} className={box} />
          <input value={b.change ?? ''} disabled={fixed} onChange={(e) => set(k, i, 'change', e.target.value.replace(/[^\d.-]/g, ''))} placeholder="50 or -50" aria-label="Change a month" className={box} />
          {!fixed && <button onClick={() => { setSaid(''); setV({ ...v, [k]: v[k].filter((_, n) => n !== i) }); }} aria-label="Take this line off" className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><Trash2 size={14} /></button>}
        </div>
      ))}
      {!v[k].length && fixed && <p className="text-xs text-mute">No rule yet.</p>}
      {!fixed && <button onClick={() => { setSaid(''); setV({ ...v, [k]: [...v[k], BLANK] }); }} className="flex items-center gap-1 text-xs text-p1 hover:underline"><Plus size={13} /> Add a line</button>}
    </div>
  );
  return (
    <section className="space-y-4 rounded-2xl border border-stroke p-4">
      <p className="font-medium">Price rules · {place.name}</p>
      <div className="grid gap-5 md:grid-cols-2">
        {part('lease', 'Lease length', 'months', 'A short lease can cost more and a long one less. -50 takes $50 off.')}
        {part('credit', 'Credit score', 'score', 'From 300 to 850. Leave it empty to not use credit.')}
      </div>
      <p className="text-xs text-mute">These are used the same way for everybody at this property. If credit makes a price higher, the law says that person must get an adverse action notice; the app reminds you.</p>
      {!fixed && <div className="flex items-center gap-3"><button onClick={save} className={GO}><Check size={15} /> Save rules</button>{said && <span className={`text-sm ${said === 'Saved' ? 'text-ok' : 'text-bad'}`}>{said}</span>}</div>}
    </section>
  );
}

export default function RentPrices() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [place, setPlace] = useState(''); // a whole property, or one building of it
  const spots = useSpots();
  const load = () => api.get('/leasing/prices').then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  const fill = async () => { try { await api.post('/leasing/prices/units/fill', {}); load(); } catch (e) { setError(e.message); } };
  const here = isPicked(place, spots);
  const buildings = [...new Map(data.units.filter((u) => here(u.building_id)).map((u) => [u.building_id, u.building])).entries()];
  // The rules are a property's: with one of its buildings picked, still the property's own.
  const home = place && (askFor(place).place_id || String(spots?.places.find((p) => p.buildings.some((b) => String(b.id) === place))?.id ?? ''));
  const empty = data.units.filter((u) => u.rent === null && u.last_rent && !u.airbnb).length;
  return (
    <div className="space-y-4">
      <PlacePick value={place} onChange={(e) => setPlace(e.target.value)} spots={spots} className="w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70" wrap="sm:w-72" />
      {data.places.filter((pl) => !home || String(pl.id) === home).map((pl) => <Rules key={pl.id} place={pl} fixed={!data.rules} />)}
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex flex-1 items-center gap-2 font-medium"><BadgeDollarSign size={17} className="text-p1" /> Usual rent of each unit</p>
        {canDo('add') && empty > 0 && <button onClick={fill} className={QUIET}><Wand2 size={15} /> Fill {empty} from their last lease</button>}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        {buildings.map(([id, name]) => (
          <section key={id} className="rounded-2xl border border-stroke">
            <p className="border-b border-stroke px-4 py-2.5 text-sm font-medium">{name}</p>
            <ul className="divide-y divide-stroke/60">{data.units.filter((u) => u.building_id === id).map((u) => <Usual key={u.id} u={u} fixed={!canDo('edit')} onError={setError} />)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}
