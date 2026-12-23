import { useEffect, useState } from 'react';
import { ArrowRight, CalendarCheck, Check, ClipboardCheck, ClipboardList, Loader2, LogIn, LogOut, Plus, Search, Smartphone, Sparkles } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { can } from '../lib/modules';
import { usDate as fmt } from '../lib/usFormat';
import Inspections, { KIND, notInspected, runsOn } from './Inspections';
import TakenMark from './TakenMark';
import { mayMakeReady, SendCleaner } from './MakeReady';
import Page from './Page';
import Select from './Select';

// Every inspection there is to do or to read, in one place: the empty units before their leases are made,
// the tenants' own from their phones, a full one of a unit somebody lives in (on any day, nothing here is
// ever due), and the move-outs. A unit opens its own page (Inspections.jsx). The list is cut to the
// person's own buildings by the server (inspectionBoard in server/inspections.js).

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-3.5 py-2 text-xs font-medium text-white';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-xs hover:bg-white/5';
const CHIP = (on) => `flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm ${on ? 'border-p1 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:text-txt'}`;
const Mark = ({ tone, children }) => <span className={`rounded-full px-2 py-0.5 text-[11px] ${tone}`}>{children}</span>;
const WARN = 'bg-warn/15 text-warn', OK = 'bg-ok/15 text-ok', BAD = 'bg-bad/15 text-bad', CALM = 'bg-white/10 text-mute';

const TABS = [['before', 'Before a lease', LogIn], ['residents', 'From tenants', Smartphone], ['living', 'Full inspection', ClipboardList], ['move_out', 'Move-outs', LogOut], ['recent', 'Done', ClipboardCheck]];
const ago = (days) => (days < 1 ? 'today' : days < 45 ? `${days} day${days === 1 ? '' : 's'} ago` : `${Math.round(days / 30)} months ago`);

function Row({ r, title, marks, note, children }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-52">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><span className="font-medium">Unit {r.unit_no}</span>{title && <span className="truncate">{title}</span>}{marks}</p>
        <p className="truncate text-xs text-mute">{[r.building, note].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </li>
  );
}

/** `onLease(unit)` makes the lease of an inspected unit; `onBooking(id)` goes on with the draft that waits for it; `onReserve(unit)` keeps a unit on a deposit. */
export default function InspectionsBoard({ onBack, onLease, onBooking, onReserve }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState(null);
  const [building, setBuilding] = useState('');
  const [q, setQ] = useState('');
  const [unit, setUnit] = useState(null); // { unit, booking, start }: one unit's page is open
  const [clean, setClean] = useState(null); // the empty unit the cleaner is being sent to
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [taken, setTaken] = useState(null); // the Airbnb unit somebody just left, still marked taken
  const load = () => api.get('/leasing/inspections').then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  if (unit) return <Inspections unit={unit.unit} booking={unit.booking} start={unit.start} onLease={onLease} onBack={() => { setUnit(null); load(); }} />;

  const add = canDo('add');
  const leftIt = async (l) => {
    setError(''); setNote(''); setTaken(null);
    try { const r = await notInspected(l); if (r) { setNote(runsOn(r)); setTaken(r.taken); await load(); } } catch (e) { setError(e.message); }
  };
  const turnOf = (id) => (data?.turns || []).find((t) => t.unit_id === id && !t.ready_at);
  const open = (r, start, booking) => setUnit({ unit: { id: r.unit_id, unit_no: r.unit_no, building: r.building }, booking, start });
  const buildings = data ? [...new Map(Object.values(data).flatMap((l) => (Array.isArray(l) ? l : [])).map((r) => [r.building_id, r.building])).entries()].sort((a, b) => a[1].localeCompare(b[1])) : [];
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const keep = (r) => (!building || String(r.building_id) === building) && words.every((w) => [r.unit_no, r.building, r.lease?.tenant, r.tenant, r.lease?.ref, r.ref].join(' ').toLowerCase().includes(w));
  const list = (k) => (data?.[k] || []).filter(keep);
  // The number on a tab is what waits there for the office.
  const waits = { before: (data?.before || []).filter((r) => keep(r) && r.state !== 'ready' && r.lease).length, residents: list('residents').filter((r) => r.status === 'sent').length, living: list('living').filter((r) => r.begun).length, move_out: list('move_out').length };
  const at = tab || (waits.residents ? 'residents' : 'before');
  const rows = list(at);

  const draw = {
    before: (r) => clean === r.unit_id ? (
      <li key={r.unit_id} className="p-3"><SendCleaner unit={r} damaged={turnOf(r.unit_id)?.damaged || ''} next={turnOf(r.unit_id)?.next} onCancel={() => setClean(null)} onDone={() => { setClean(null); load(); }} /></li>
    ) : (
      <Row key={r.unit_id} r={r} title={r.lease && `for ${r.lease.tenant}`}
        note={[r.type, r.lease && `${r.lease.stage === 'reserved' ? 'reserved, ' : ''}moves in ${fmt(r.lease.start_date)}`, r.state === 'ready' ? `inspected ${fmt(r.inspection.date)}${r.inspection.damaged ? `, ${r.inspection.damaged} damaged` : ''}` : r.state === 'begun' && `${r.inspection.left} lines left`].filter(Boolean).join(' · ')}
        marks={<>{r.state === 'ready' ? <Mark tone={OK}>Inspected</Mark> : r.state === 'begun' ? <Mark tone={WARN}>Started</Mark> : <Mark tone={CALM}>Not inspected</Mark>}{turnOf(r.unit_id)?.started_at ? <Mark tone={WARN}>Being made ready</Mark> : r.make_ready === 'todo' && r.state !== 'ready' && <Mark tone={WARN}>Make ready first</Mark>}</>}>
        {r.make_ready === 'todo' && r.state !== 'ready' && !turnOf(r.unit_id)?.started_at && mayMakeReady() && <button onClick={() => setClean(r.unit_id)} className={QUIET}><Sparkles size={13} /> Send the cleaner</button>}
        {r.state === 'ready' ? <>
          <button onClick={() => open(r, { view: r.inspection.id }, r.lease)} className={QUIET}>View</button>
          {can('leasing') && add && (r.lease ? <button onClick={() => onBooking(r.lease.id)} className={GO}>Go to the lease <ArrowRight size={13} /></button> : <button onClick={() => onLease({ id: r.unit_id, unit_no: r.unit_no, building_id: r.building_id, company_id: r.company_id })} className={GO}><Plus size={13} /> Make the lease</button>)}
        </> : <>
          {!r.lease && can('leasing') && add && <button onClick={() => onReserve({ unit_id: r.unit_id, building_id: r.building_id, company_id: r.company_id })} className={QUIET}><CalendarCheck size={13} /> Reserve</button>}
          {add ? <button onClick={() => open(r, 'move_in', r.lease)} className={GO}><LogIn size={13} /> {r.state === 'begun' ? 'Carry on' : 'Inspect'}</button> : <button onClick={() => open(r)} className={QUIET}>View</button>}
        </>}
      </Row>
    ),
    residents: (r) => (
      <Row key={r.lease.id} r={r} title={r.lease.tenant}
        note={r.inspection && ['sent', 'accepted'].includes(r.status) ? `sent ${fmt(r.inspection.date)} · ${[r.inspection.damaged && `${r.inspection.damaged} damaged`, r.inspection.fair && `${r.inspection.fair} fair`].filter(Boolean).join(', ') || 'everything good'}`
          : `${r.status === 'late' ? 'was due' : 'due'} ${fmt(r.due)}${r.inspection ? ` · ${r.inspection.left} lines left` : ''}${r.portal ? '' : ' · has no portal sign-in yet'}`}
        marks={{ sent: <Mark tone={BAD}>To look through</Mark>, accepted: <Mark tone={OK}>Accepted</Mark>, late: <Mark tone={WARN}>Late</Mark>, begun: <Mark tone={WARN}>Started</Mark>, open: <Mark tone={CALM}>Waiting for them</Mark> }[r.status]}>
        {r.inspection && <button onClick={() => open(r, { view: r.inspection.id }, r.lease)} className={r.status === 'sent' ? GO : QUIET}>{r.status === 'sent' ? 'Look through it' : 'Open'}</button>}
      </Row>
    ),
    living: (r) => (
      <Row key={r.unit_id} r={r} title={r.lease.tenant} note={r.last ? `last inspected ${fmt(r.last.date)}, ${ago(r.last.days)}${r.last.damaged ? ` · ${r.last.damaged} damaged` : ''}` : 'never inspected here'}
        marks={<>{r.housing && <Mark tone={CALM}>Housing</Mark>}{r.begun && <Mark tone={WARN}>Started, {r.begun.left} lines left</Mark>}</>}>
        <button onClick={() => open(r, undefined, r.lease)} className={QUIET}>History</button>
        {add && <button onClick={() => open(r, 'full', r.lease)} className={r.begun ? GO : QUIET}><ClipboardList size={13} /> {r.begun ? 'Carry on' : 'Inspect now'}</button>}
      </Row>
    ),
    move_out: (r) => (
      <Row key={r.unit_id} r={r} title={r.lease.tenant} note={r.late ? `lease ended ${fmt(r.day)}` : `leaves ${fmt(r.day)}`} marks={r.late ? <Mark tone={BAD}>Not done yet</Mark> : <Mark tone={CALM}>Coming up</Mark>}>
        {add && r.day <= data.today && <button onClick={() => leftIt(r.lease)} className={QUIET}>Not inspected</button>}
        {add ? <button onClick={() => open(r, 'move_out', r.lease)} className={GO}><LogOut size={13} /> {r.begun ? 'Carry on' : 'Inspect'}</button> : <button onClick={() => open(r, undefined, r.lease)} className={QUIET}>View</button>}
      </Row>
    ),
    recent: (r) => {
      const [name] = KIND[r.kind];
      return (
        <Row key={r.id} r={r} title={r.tenant} note={[name, fmt(r.date), r.done_by && `by ${r.done_by}`].filter(Boolean).join(' · ')} marks={r.not_inspected ? <Mark tone={CALM}>Not inspected</Mark> : <>{r.damaged > 0 && <Mark tone={BAD}>{r.damaged} damaged</Mark>}{r.fair > 0 && <Mark tone={WARN}>{r.fair} fair</Mark>}{!r.damaged && !r.fair && <Check size={14} className="text-ok" />}</>}>
          <button onClick={() => open(r, { view: r.id })} className={QUIET}>View</button>
        </Row>
      );
    },
  }[at];
  const SAY = {
    before: ['The empty units. Inspect a unit first; its lease can be made after that, and the inspection goes in the lease with the pictures.', 'No empty units to inspect.'],
    residents: ['When a lease starts, the tenant does their own inspection in the tenant portal on their phone, with pictures. It comes here, and is kept with the lease’s documents.', 'No tenant has an inspection to do right now. It starts on the day a lease made here begins.'],
    living: ['Go through a unit somebody lives in on any day you want. Each one is kept with that tenant’s lease documents, with the pictures. The ones not inspected for the longest are first. One in a Housing tenant’s unit that finds nothing damaged goes on the bonuses by itself.', 'Nobody lives in a unit yet.'],
    move_out: ['Leases that end within two weeks, or ended. The unit is not vacant until this is done. If they left and nobody inspected it, press Not inspected. After it, you send the cleaner.', 'No move-outs coming up.'],
    recent: ['The last 60 finished.', 'Nothing finished yet.'],
  }[at];

  return (
    <Page title="Inspections" onBack={onBack}>
      {error && <p className="mb-3 text-sm text-bad">{error}</p>}
      {!data ? !error && <Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" /> : (
        <div className="max-w-4xl space-y-4">
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {TABS.map(([k, name, Ico]) => <button key={k} onClick={() => setTab(k)} aria-pressed={at === k} className={CHIP(at === k)}><Ico size={15} /> {name}{waits[k] > 0 && <span className="rounded-full bg-bad px-1.5 text-[11px] font-medium text-white">{waits[k]}</span>}</button>)}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative min-w-0 flex-1">
              <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by unit or tenant" aria-label="Search" className={`${FIELD} pl-10`} />
            </div>
            {buildings.length > 1 && <Select value={building} onChange={(e) => setBuilding(e.target.value)} aria-label="Building" className={FIELD} wrap="sm:w-72" options={[['', 'Every building'], ...buildings.map(([id, name]) => [String(id), name])]} />}
          </div>
          <p className="text-sm text-mute">{SAY[0]}</p>
          {note && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">{note}</p>}
          <TakenMark key={taken?.unit_id} taken={taken} />
          {rows.length ? <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke bg-surface">{rows.map(draw)}</ul>
            : <p className="rounded-2xl border border-dashed border-stroke px-4 py-6 text-center text-sm text-mute">{words.length || building ? 'Nothing matches.' : SAY[1]}</p>}
        </div>
      )}
    </Page>
  );
}
