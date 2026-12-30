import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Paperclip, Search } from 'lucide-react';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { isPicked } from '../lib/picked';
import { money } from '../lib/region';
import { sortRows } from '../lib/reportSort';
import { usDate as fmt } from '../lib/usFormat';
import DateOrder from './DateOrder';
import DateRange from './DateRange';
import Pager, { usePaged } from './Pager';
import PlacePick from './PlacePick';

// Accounts, the money coming in: Payments is every payment of every lease by its date, Deposits every security
// deposit with where it stands. Both come from server/moneyIn.js. A line opens its lease's payments, for whoever has
// Leasing. `v` and `set` are what the person chose (dates, order, search), kept by the page while a lease is open.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const CHIP = (on) => `rounded-full px-3 py-1.5 text-xs ${on ? 'bg-p1/20 text-p1' : 'border border-stroke/70 text-mute hover:text-txt'}`;
const HEAD = 'text-[11px] font-medium uppercase tracking-wider text-mute';
const NEWEST = { key: 'date', kind: 'date', dir: -1 };
export const START = { from: '', to: '', q: '', place: '', only: 'all', by: NEWEST };
const cents = (n) => Math.round(n * 100) / 100;
const sum = (rows, f) => cents(rows.reduce((t, r) => t + f(r), 0));
const signed = (n) => (n < 0 ? `−${money(-n)}` : money(n));
const monthOf = (d) => new Date(`${d.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

/** The rows as asked: by date they keep the server's order within a day, or its reverse. */
const inOrder = (rows, by) => (by.key !== 'date' ? sortRows(rows, by) : by.dir === -1 ? rows : [...rows].reverse());
const finds = (r, q, more) => !q.trim() || [r.tenant, r.unit_no, `Unit ${r.unit_no}`, r.building, r.ref, ...more].filter(Boolean).join(' ').toLowerCase().includes(q.trim().toLowerCase());

const Tile = ({ label, value, tone = '', note }) => (
  <div className="rounded-2xl border border-stroke p-3 md:p-4">
    <p className="text-xs text-mute">{label}</p>
    <p className={`mt-1 text-lg font-light tracking-tight tabular-nums md:text-2xl ${tone}`}>{value}</p>
    {note && <p className="text-[11px] text-mute">{note}</p>}
  </div>
);

/** Search, the dates and the order, one row on a computer. */
function Tools({ v, set, spots, placeholder }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[12rem] flex-1">
        <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
        <input value={v.q} onChange={(e) => set({ q: e.target.value })} placeholder={placeholder} aria-label="Search" className={`${FIELD} pl-10`} />
      </div>
      <PlacePick value={v.place} onChange={(e) => set({ place: e.target.value })} spots={spots} className={`${FIELD} text-sm`} wrap="w-full sm:w-64" />
      <DateRange from={v.from} to={v.to} onChange={(from, to) => set({ from, to })} className="rounded-full border border-stroke px-3.5 py-2 text-sm" />
      <DateOrder newest={!(v.by.key === 'date' && v.by.dir === 1)} onChange={(newest) => set({ by: { ...NEWEST, dir: newest ? -1 : 1 } })} />
    </div>
  );
}

/** A column's name on a computer: a click sorts by it, a second one turns it round. */
function Heading({ label, k, kind = 'text', v, set, right }) {
  const on = v.by.key === k;
  const Arrow = v.by.dir === -1 ? ArrowDown : ArrowUp;
  const next = on ? -v.by.dir : kind === 'text' ? 1 : -1; // names from A, dates and money from the newest and the most
  return (
    <button type="button" onClick={() => set({ by: { key: k, kind, dir: next } })} aria-pressed={on}
      className={`flex items-center gap-1 uppercase tracking-wider hover:text-txt ${on ? 'text-p1' : ''} ${right ? 'flex-row-reverse' : ''}`}>
      {label}{on && <Arrow size={12} />}
    </button>
  );
}

/** Who and where, and the way into the lease: the whole line is pressed, what stands above it keeps its own click. */
function Who({ r, onLease }) {
  const place = <span className="block text-xs text-mute">Unit {r.unit_no} · {r.building}</span>;
  return onLease ? (
    <button type="button" onClick={() => onLease(r.booking_id)} title="Open this lease’s payments" className="min-w-0 text-left after:absolute after:inset-0">
      <span className="block truncate text-sm font-medium" translate="no">{r.tenant}</span>{place}
    </button>
  ) : <span className="min-w-0"><span className="block truncate text-sm font-medium" translate="no">{r.tenant}</span>{place}</span>;
}

const LINE = 'relative grid items-center gap-x-3 gap-y-0.5 px-3 py-2.5 hover:bg-white/[0.04] md:px-4';
const Wait = () => <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;

// ---------- payments ----------

const PAY_COLS = 'grid-cols-[1fr_auto] md:grid-cols-[6.5rem_1.2fr_1.4fr_1fr_8rem]';
const SHOW = { all: () => true, rent: (r) => r.kind === 'payment' && r.amount > r.deposit, deposit: (r) => r.kind === 'payment' && r.deposit > 0, back: (r) => r.kind === 'back' };

export function PaymentsTab({ v, set, onLease }) {
  const spots = useSpots();
  const here = isPicked(v.place, spots);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    setError('');
    api.get(`/accounts/payments?${new URLSearchParams({ from: v.from, to: v.to })}`).then((r) => on && setRows(r.rows)).catch((e) => on && setError(e.message));
    return () => { on = false; };
  }, [v.from, v.to]);

  // With one kind chosen, each line counts only that part of it: the deposit in a payment that was rent as well.
  const part = (r) => (v.only === 'deposit' ? r.deposit : v.only === 'rent' ? cents(r.amount - r.deposit) : r.amount);
  const found = (rows || []).filter((r) => here(r.building_id) && finds(r, v.q, [...r.what, r.method, r.reference, r.recorded_by]));
  const shown = inOrder(found.filter(SHOW[v.only]).map((r) => ({ ...r, part: part(r), for: r.what.join(', ') })), v.by);
  const paged = usePaged(shown, JSON.stringify(v));
  const got = found.filter((r) => r.kind === 'payment');
  const [all, deposits, back] = [sum(got, (r) => r.amount), sum(got, (r) => r.deposit), -sum(found.filter(SHOW.back), (r) => r.amount)];
  const months = v.by.key === 'date' ? shown.reduce((m, r) => m.set(r.date.slice(0, 7), cents((m.get(r.date.slice(0, 7)) || 0) + r.part)), new Map()) : null;
  const h = { v, set };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Received" value={money(all)} tone="text-ok" />
        <Tile label="Rent and charges" value={money(cents(all - deposits))} />
        <Tile label="Deposits received" value={money(deposits)} />
        <Tile label="Deposits given back" value={money(back)} />
      </div>
      <Tools v={v} set={set} spots={spots} placeholder="Search tenant, unit, reference" />
      <div className="flex flex-wrap gap-1.5">
        {[['all', 'All'], ['rent', 'Rent and charges'], ['deposit', 'Deposits'], ['back', 'Deposits given back']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => set({ only: k })} aria-pressed={v.only === k} className={CHIP(v.only === k)}>{l} <span className="tabular-nums opacity-70">{found.filter(SHOW[k]).length}</span></button>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? !error && <Wait /> : shown.length === 0 ? <p className="py-3 text-sm text-mute">{rows.length ? 'Nothing matches.' : v.from || v.to ? 'No payments in these dates.' : 'No payments yet. Each one recorded on a lease shows here.'}</p> : (
        <div className="overflow-hidden rounded-2xl border border-stroke">
          <div className={`hidden gap-x-3 border-b border-stroke px-4 py-2.5 md:grid ${PAY_COLS} ${HEAD}`}>
            <Heading label="Date" k="date" kind="date" {...h} /><Heading label="Tenant" k="tenant" {...h} /><Heading label="For" k="for" {...h} /><Heading label="Method" k="method" {...h} /><Heading label="Amount" k="part" kind="money" right {...h} />
          </div>
          <ul className="divide-y divide-stroke/60">
            {paged.rows.map((r, i) => (
              <li key={r.id}>
                {months && (i === 0 || paged.rows[i - 1].date.slice(0, 7) !== r.date.slice(0, 7)) && (
                  <p className="flex justify-between gap-3 bg-white/[0.04] px-3 py-1.5 text-xs font-medium md:px-4"><span>{monthOf(r.date)}</span><span className="tabular-nums">{signed(months.get(r.date.slice(0, 7)))}</span></p>
                )}
                <div className={`${LINE} ${PAY_COLS}`}>
                  <span className="hidden text-sm tabular-nums md:block">{fmt(r.date)}</span>
                  <Who r={r} onLease={onLease} />
                  <span className={`text-right text-sm font-medium tabular-nums md:order-last ${r.part < 0 ? 'text-warn' : 'text-ok'}`}>{signed(r.part)}
                    {r.part !== r.amount && <span className="block text-[11px] font-normal text-mute">of {money(r.amount)}</span>}
                  </span>
                  <span className="col-span-2 min-w-0 text-xs text-mute md:col-span-1 md:text-sm md:text-txt/80">
                    <span className="tabular-nums md:hidden">{fmt(r.date)} · </span>{r.what.map((w, n) => <span key={w}>{n > 0 && ', '}{w}</span>)}
                  </span>
                  <span className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-mute md:col-span-1">
                    {r.method && <span>{r.method}</span>}
                    {r.reference && <span className="min-w-0 truncate" translate="no">{r.reference}</span>}
                    {r.slip && <a href={`/api/leasing/payments/${r.slip}/file`} target="_blank" rel="noreferrer" className="relative z-10 inline-flex items-center gap-1 text-p1 hover:underline"><Paperclip size={12} /> Slip</a>}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {shown.length > 0 && <Pager {...paged.pager} />}
    </div>
  );
}

// ---------- deposits ----------

const over = (r) => r.status === 'held' && r.ended && !r.renewal; // the lease is over and the money is still here
const STANDS = {
  held: ['Held', 'bg-ok/15 text-ok'], over: ['To give back', 'bg-warn/15 text-warn'], reserved: ['Holds the unit', 'bg-p1/15 text-p1'], unpaid: ['Not received', 'bg-bad/15 text-bad'],
  refunded: ['Given back in full', 'bg-white/10 text-mute'], partly_refunded: ['Partly given back', 'bg-white/10 text-mute'], kept: ['Kept, nothing given back', 'bg-white/10 text-mute'], passed_on: ['Passed on', 'bg-white/10 text-mute'],
};
const DID = { received: 'Received', back: 'Settled', passed: 'Passed on', due: 'Due' };
const VIEW = { all: () => true, held: (r) => r.status === 'held', over, left: (r) => r.left > 0, back: (r) => r.refunded != null };
const DEP_COLS = 'grid-cols-[1fr_auto] md:grid-cols-[6.5rem_1.2fr_1.6fr_10rem_8rem]';

export function DepositsTab({ v, set, onLease }) {
  const spots = useSpots();
  const here = isPicked(v.place, spots);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { let on = true; api.get('/accounts/deposits').then((r) => on && setRows(r.rows)).catch((e) => on && setError(e.message)); return () => { on = false; }; }, []);

  const found = (rows || []).filter((r) => here(r.building_id) && finds(r, v.q, [r.note]) && (!v.from || r.date >= v.from) && (!v.to || r.date <= v.to));
  // The amount on a line is what it is about: what came back, what is held, or what was asked and has not come in.
  const figure = (r) => (r.refunded != null ? r.refunded : r.held || r.amount);
  const shown = inOrder(found.filter(VIEW[v.only]).map((r) => ({ ...r, figure: figure(r), stands: over(r) ? 'over' : r.status === 'held' && r.reserved ? 'reserved' : r.status })), v.by);
  const paged = usePaged(shown, JSON.stringify(v));
  const late = found.filter(over);
  const h = { v, set };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Held now" value={money(sum(found.filter(VIEW.held), (r) => r.held))} tone="text-ok" note="The tenants’ money, not income" />
        <Tile label="To give back" value={money(sum(late, (r) => r.held))} tone={late.length ? 'text-warn' : ''} note="The lease is over, still held" />
        <Tile label="Not received yet" value={money(sum(found, (r) => r.left))} tone={found.some(VIEW.left) ? 'text-bad' : ''} />
        <Tile label="Given back" value={money(sum(found, (r) => r.refunded || 0))} note={found.some((r) => r.kept > 0) && <>{money(sum(found, (r) => r.kept))} kept</>} />
      </div>
      <Tools v={v} set={set} spots={spots} placeholder="Search tenant or unit" />
      <div className="flex flex-wrap gap-1.5">
        {[['all', 'All'], ['held', 'Held'], ['over', 'To give back'], ['left', 'Not received'], ['back', 'Given back or kept']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => set({ only: k })} aria-pressed={v.only === k} className={CHIP(v.only === k)}>{l} <span className="tabular-nums opacity-70">{found.filter(VIEW[k]).length}</span></button>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? !error && <Wait /> : shown.length === 0 ? <p className="py-3 text-sm text-mute">{rows.length ? 'Nothing matches.' : 'No deposits yet. A lease with a security deposit shows here.'}</p> : (
        <div className="overflow-hidden rounded-2xl border border-stroke">
          <div className={`hidden gap-x-3 border-b border-stroke px-4 py-2.5 md:grid ${DEP_COLS} ${HEAD}`}>
            <Heading label="Date" k="date" kind="date" {...h} /><Heading label="Tenant" k="tenant" {...h} /><span>What happened</span><Heading label="Status" k="stands" {...h} /><Heading label="Amount" k="figure" kind="money" right {...h} />
          </div>
          <ul className="divide-y divide-stroke/60">
            {paged.rows.map((r) => {
              const [label, tone] = STANDS[r.stands];
              return (
                <li key={r.booking_id} className={`${LINE} ${DEP_COLS}`}>
                  <span className="hidden text-sm tabular-nums md:block">{fmt(r.date)}</span>
                  <Who r={r} onLease={onLease} />
                  <span className="text-right text-sm font-medium tabular-nums md:order-last">{money(r.figure)}
                    {r.refunded != null && r.refunded !== r.held && <span className="block text-[11px] font-normal text-mute">of {money(r.held)}</span>}
                    {r.status === 'held' && r.left > 0 && <span className="block text-[11px] font-normal text-bad">{money(r.left)} still owed</span>}
                  </span>
                  <span className="col-span-2 min-w-0 text-xs text-mute md:col-span-1">
                    <span className="block"><span>{DID[r.did]}</span> <span className="tabular-nums">{fmt(r.date)}</span>{r.did !== 'received' && r.received_on && <> · <span>Received</span> <span className="tabular-nums">{fmt(r.received_on)}</span></>}</span>
                    {over(r) && <span className="block text-warn">Lease ended {fmt(r.ends_on)}</span>}
                    {r.status === 'held' && r.renewal && <span className="block">Renewed: pass it on to {r.renewal}</span>}
                    {r.to && <span className="block">Now held on {r.to}</span>}
                    {r.from.length > 0 && <span className="block">Carried over from {r.from.join(', ')}</span>}
                    {r.kept > 0 && <span className="block">{money(r.kept)} kept</span>}
                    {r.note && <span className="block truncate" translate="no">{r.note}</span>}
                  </span>
                  <span className="col-span-2 md:col-span-1"><span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs ${tone}`}>{label}</span></span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {shown.length > 0 && <Pager {...paged.pager} />}
    </div>
  );
}
