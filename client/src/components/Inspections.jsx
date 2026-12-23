import TalkBox from './TalkBox';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, ClipboardCheck, ClipboardList, FileText, GitCompareArrows, Loader2, LogIn, LogOut, Pencil, Plus, Smartphone, Sparkles, Trash2, Undo2, Wrench } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { useAutosave } from '../lib/autosave';
import { CHOICES, SEP, byRoom, lineOf } from '../lib/inspection';
import { can } from '../lib/modules';
import { usDate as fmt } from '../lib/usFormat';
import Page from './Page';
import Select from './Select';
import DateField from './DateField';
import { mayMakeReady, SendCleaner, Steps } from './MakeReady';
import RoomByRoom, { Pill, Thumbs } from './RoomByRoom';
import TakenMark from './TakenMark';
import WorkOrders from './WorkOrders';

// One unit's condition over time: the make-ready of the empty unit, the move-in inspection done before
// each lease is made, the tenant's own (which they do on their phone), full inspections while somebody
// lives there, on any day, and the move-out. Nothing here is replaced, so the list is the unit's history,
// and any two of them can be set side by side (a year ago beside today).
// The page offers the step that is next. Opened from Inspections (InspectionsBoard.jsx), from the unit
// (Properties), or from a lease. The server is server/inspections.js.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const OUTLINE = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5';
const GHOST = 'flex items-center gap-1.5 rounded-full border border-stroke/70 px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt';

export const KIND = {
  make_ready: ['Make ready', Sparkles, 'from-sky-400 to-blue-500'],
  move_in: ['Move-in inspection', LogIn, 'from-emerald-400 to-teal-600'],
  tenant: ['Tenant’s own inspection', Smartphone, 'from-violet-400 to-indigo-600'],
  full: ['Full inspection', ClipboardList, 'from-fuchsia-400 to-purple-600'],
  move_out: ['Move-out inspection', LogOut, 'from-amber-400 to-orange-500'],
};
const WORK = ['Cleaning', 'Painting', 'Repairs', 'AC service', 'Pest control', 'Locks & keys']; // a make-ready, to start from
const photoUrl = (p) => `/api/leasing/inspection-photos/${p.id}`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const WORSE = { good: 0, fair: 1, damaged: 2 };
const ORDER = ['make_ready', 'move_in', 'lease', 'move_out']; // a unit's steps, in turn

/** "58 good · 1 fair · 1 damaged", or "4 of 6 done" for a make-ready. */
function tally(i) {
  if (i.not_inspected) return 'Moved out, not inspected';
  const n = (c) => i.items.filter((it) => it.condition === c).length;
  if (i.kind === 'make_ready') return `${n('done')} of ${i.items.length} done`;
  return [...['good', 'fair', 'damaged'].filter(n).map((c) => `${n(c)} ${c}`), n(null) && `${n(null)} not marked`].filter(Boolean).join(' · ');
}
const who = (i) => [i.tenant, i.ref].filter(Boolean).join(' · ');

/** The lines a new one starts with: those of the inspection it is set beside, else the unit's own rooms. */
const linesOf = (kind, other, form) => (kind === 'make_ready' ? WORK
  : other ? other.items.filter((it) => it.condition !== 'none').map((it) => it.area)
    : form.filter((r) => r.usual).flatMap((r) => r.lines.map((l) => `${r.room}${SEP}${l}`)));

/**
 * A new inspection (`kind`), or one carried on (`start`). It saves itself as it is filled in, so the phone can be
 * put away half way; Finish is what makes it done. One that was finished is changed with Save.
 * `other` is the inspection it is set beside: the move-in, for a move-out or a full one. `form`: the unit's rooms.
 * `leave` (a ref) is given what keeps the last of it, for the page's back button.
 */
function InspectionForm({ unit, booking, kind, start, other, form, leave, onDone }) {
  const work = kind === 'make_ready';
  const [items, setItems] = useState(() => (start ? start.items : linesOf(kind, other, form).map((area) => ({ area, condition: work ? 'pending' : '' })))
    .map((it) => ({ ...it, condition: it.condition || '', note: it.note || '' })));
  const [date, setDate] = useState(start?.date || today());
  const [notes, setNotes] = useState(start?.notes || '');
  const [photos, setPhotos] = useState(start?.photos || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useRef(start?.id || null);
  const finished = !!start?.complete;
  const latest = useRef();
  latest.current = { date, notes, items };

  const write = async (body) => {
    const saved = await (id.current ? api.put(`/leasing/inspections/${id.current}`, body) : api.post(`/leasing/units/${unit.id}/inspections`, { kind, booking_id: booking?.id, ...body }));
    id.current = saved.id;
    return saved;
  };
  const auto = useAutosave((body) => write({ ...body, draft: true }));
  leave.current = () => (finished ? null : auto.flush());
  const was = useRef(JSON.stringify(latest.current)); // nothing is written down until something is changed
  useEffect(() => {
    const now = JSON.stringify(latest.current);
    if (now === was.current) return;
    was.current = now;
    if (!finished) auto.later(latest.current);
  }, [items, date, notes]);

  // Pictures go to the inspection as it is kept: saved first, so a new one exists and a new line is on it.
  const send = async (area, files) => {
    if (finished) await write(latest.current);
    else { auto.later(latest.current); await auto.flush(); }
    for (let n = 0; n < files.length; n += 5) {
      const body = new FormData();
      body.append('area', area);
      files.slice(n, n + 5).forEach((f) => body.append('photos', f));
      setPhotos((await api.upload(`/leasing/inspections/${id.current}/photos`, body)).photos);
    }
  };
  const drop = async (p) => { await api.del(`/leasing/inspection-photos/${p.id}`); setPhotos((now) => now.filter((x) => x.id !== p.id)); };
  const save = async () => {
    setBusy(true); setError('');
    try { await auto.flush().catch(() => {}); auto.stop(); onDone(await write(latest.current)); } catch (e) { setError(e.message); setBusy(false); }
  };

  const finish = (left) => (
    <div className="space-y-4 rounded-2xl border border-stroke bg-surface p-4 text-sm">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-xs text-txt/80">Date</span>
          <DateField value={date} onChange={(e) => setDate(e.target.value)} max={today()} required className={FIELD} /></label>
        <div><span className="mb-1 block text-xs text-txt/80">Pictures</span><p className="py-2.5">{photos.length || 'None yet'}</p></div>
      </div>
      <label className="block"><span className="mb-1 block text-xs text-txt/80">Notes</span>
        <TalkBox value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000} placeholder="Meter readings, keys handed over, anything else" className={`${FIELD} resize-none`} /></label>
      {error && <p className="text-bad">{error}</p>}
      <button type="button" onClick={save} disabled={busy || !items.length || (!work && left > 0)} className={`${PRIMARY} w-full justify-center py-3`}><Check size={16} /> {busy ? 'Saving…' : finished ? 'Save changes' : work && left ? 'Save' : 'Finish'}</button>
      {left > 0 && !work && <p className="text-center text-xs text-mute">It can be finished once every line is marked. What you did is kept, so you can leave and carry on later.</p>}
    </div>
  );

  return (
    <RoomByRoom items={items} onItems={setItems} photos={photos} url={photoUrl} onPhotos={send} onDrop={drop} choices={CHOICES(kind)} form={work ? [] : form}
      finish={finish} state={finished ? undefined : auto.state} other={other && { name: 'At move-in', items: other.items, photos: other.photos, url: photoUrl }} />
  );
}

/** They moved out and nobody inspected the unit: the lease is closed all the same, with nothing rated (server/inspections.js movedOut). */
export const notInspected = async (lease) => {
  if (!confirm(`${lease.tenant} moved out, and nobody inspected the unit? The lease is closed with nothing rated. It can still be inspected later.`)) return null;
  return api.post(`/leasing/bookings/${lease.id}/moved-out`, {});
};
/** What is said after it, when the lease still runs past the day they left. */
export const runsOn = (r) => (r?.lease_end ? `Saved. The lease still runs to ${fmt(r.lease_end)}, so its rent goes on until then. End it in Leasing: End lease or change date.` : '');

/** One inspection, read, room by room; what is good is only counted until every line is asked for. With `versus`, the other one beside it. */
function Sheet({ i, list, onEdit, onRemoved, onChanged, onNotInspected }) {
  const others = list.filter((o) => o.id !== i.id);
  // A move-out and the tenant's own open beside the move-in of that lease: that is the question they answer.
  const [versusId, setVersusId] = useState(() => (['move_out', 'tenant'].includes(i.kind) && i.booking_id ? others.find((o) => o.kind === 'move_in' && o.booking_id === i.booking_id)?.id || '' : ''));
  const [every, setEvery] = useState(i.items.length <= 15);
  const [ask, setAsk] = useState(null); // what the tenant is asked, when it is sent back
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const theirs = i.kind === 'tenant';
  const versus = others.find((o) => String(o.id) === String(versusId));
  const of = (x, area) => x?.items.find((it) => it.area === area);
  const shots = (x, area) => (x ? x.photos.filter((p) => p.area === area) : []);
  const plain = (x, area) => { const it = of(x, area); return !it || (['good', 'done', 'none'].includes(it.condition) && !it.note && !shots(x, area).length); };
  const areas = [...new Set([...i.items, ...(versus?.items || [])].map((it) => it.area))];
  const quiet = (area) => plain(i, area) && (!versus || plain(versus, area));
  const cell = (x, area) => {
    const it = of(x, area);
    return (
      <div className="min-w-0">
        {it ? <><Pill rate={it.condition} />{it.note && <p className="mt-1 whitespace-pre-wrap text-sm text-txt/80">{it.note}</p>}</> : <span className="text-xs text-mute/60">Not looked at</span>}
        <Thumbs photos={shots(x, area)} url={photoUrl} />
      </div>
    );
  };
  const remove = async () => {
    if (!confirm(`Delete this ${KIND[i.kind][0].toLowerCase()} and its photos? It cannot be brought back.`)) return;
    try { await api.del(`/leasing/inspections/${i.id}`); onRemoved(); } catch (e) { setError(e.message); }
  };
  const review = async (body) => {
    setBusy(true); setError('');
    try { await api.post(`/leasing/inspections/${i.id}/review`, body); setAsk(null); onChanged(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const head = (x) => <p className="text-xs text-mute">{KIND[x.kind][0]} · {fmt(x.date)}{who(x) && ` · ${who(x)}`}</p>;
  const more = areas.length > 15 && <button onClick={() => setEvery(!every)} className={`${GHOST} ${others.length ? 'ml-auto' : ''}`}>{every ? 'Only what stands out' : 'Show every line'}</button>;

  return (
    <div className="max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-full text-sm text-mute sm:basis-0">{[fmt(i.date), who(i), theirs ? i.signed_name && `Signed by ${i.signed_name}` : i.done_by && `By ${i.done_by}`, tally(i)].filter(Boolean).join(' · ')}</p>
        {i.complete && !i.not_inspected && <a href={`/api/leasing/inspections/${i.id}/report`} target="_blank" rel="noreferrer" className={GHOST}><FileText size={13} /> PDF</a>}
        {!theirs && (canDo('edit') || (canDo('add') && !i.complete)) && <button onClick={onEdit} className={GHOST}><Pencil size={13} /> {i.not_inspected ? 'Inspect it now' : i.complete ? 'Edit' : 'Carry on'}</button>}
        {i.kind === 'move_out' && i.booking_id && !i.not_inspected && (canDo('edit') || (canDo('add') && !i.complete)) && <button onClick={onNotInspected} className={GHOST}><LogOut size={13} /> It was not inspected</button>}
        {canDo('delete') && <button onClick={remove} className={`${GHOST} hover:text-bad`}><Trash2 size={13} /> Delete</button>}
      </div>
      {theirs && i.complete && (
        <div className="space-y-3 rounded-2xl border border-stroke bg-surface px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 basis-60">{i.reviewed_at ? `Accepted${i.reviewed_by ? ` by ${i.reviewed_by}` : ''}. It is kept with the lease’s documents.` : 'The tenant sent this from their phone. Look through it, then accept it, or send it back if something is missing.'}</p>
            {canDo('add') && ask === null && <button onClick={() => setAsk('')} className={GHOST}><Undo2 size={13} /> Send it back</button>}
            {canDo('add') && !i.reviewed_at && ask === null && <button onClick={() => review({})} disabled={busy} className={PRIMARY}><Check size={15} /> Accept</button>}
          </div>
          {ask !== null && (
            <div className="flex flex-wrap gap-2">
              <TalkBox rows={2} value={ask} onChange={(e) => setAsk(e.target.value)} autoFocus maxLength={500} placeholder="What is missing? They read this in their portal." aria-label="What is missing" wrap="min-w-0 flex-1 basis-60" className={`${FIELD} resize-none`} />
              <button onClick={() => review({ send_back: ask })} disabled={busy || !ask.trim()} className={PRIMARY}>Send it back</button>
              <button onClick={() => setAsk(null)} className={GHOST}>Cancel</button>
            </div>
          )}
        </div>
      )}
      {theirs && !i.complete && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">{i.sent_back ? `Sent back to the tenant: ${i.sent_back}` : 'The tenant is filling this in on their phone and has not sent it yet.'}</p>}
      {others.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <GitCompareArrows size={15} className="shrink-0 text-mute" />
          <Select value={versusId} onChange={(e) => setVersusId(e.target.value)} placeholder="Compare with another inspection" aria-label="Compare with" className={`${FIELD} py-2 text-sm`} wrap="w-full sm:w-96"
            options={[['', 'Not compared'], ...others.map((o) => [o.id, `${KIND[o.kind][0]} · ${fmt(o.date)}${who(o) ? ` · ${who(o)}` : ''}`])]} />
          {more}
        </div>
      ) : more}
      {error && <p className="text-sm text-bad">{error}</p>}
      {i.not_inspected && <p className="rounded-2xl border border-stroke bg-surface px-4 py-3 text-sm">They moved out and nobody inspected the unit, so nothing is rated. The lease is closed. If somebody looks at it later, press Inspect it now.</p>}
      {!theirs && i.kind !== 'make_ready' && !i.complete && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">This inspection is not finished. Press Carry on to go on with it.</p>}

      <div className="overflow-hidden rounded-2xl border border-stroke">
        {versus && <div className="grid grid-cols-2 gap-4 border-b border-stroke bg-white/[0.03] px-4 py-2.5">{head(i)}{head(versus)}</div>}
        {byRoom(areas.map((area) => ({ area }))).map(([room, lines]) => {
          const seen = every ? lines : lines.filter((l) => !quiet(l.area));
          const rest = lines.length - seen.length;
          const pics = room ? [shots(i, room), shots(versus, room)] : [[], []];
          return (
            <section key={room} className="border-b border-stroke/60 last:border-0">
              {room && <h3 className="flex items-baseline gap-2 bg-white/[0.03] px-4 py-2 text-sm font-medium">{room}{rest > 0 && <span className="text-xs font-normal text-mute">{seen.length ? `the other ${rest} good` : 'all good'}</span>}</h3>}
              {(pics[0].length > 0 || pics[1].length > 0) && (
                <div className={`px-4 pb-3 pt-1 ${versus ? 'grid grid-cols-2 gap-4' : ''}`}>
                  <div><Thumbs photos={pics[0]} url={photoUrl} /></div>
                  {versus && <div><Thumbs photos={pics[1]} url={photoUrl} /></div>}
                </div>
              )}
              <ul className="divide-y divide-stroke/60">
                {seen.map(({ area }) => {
                  const a = of(i, area)?.condition;
                  const b = of(versus, area)?.condition;
                  // Which way it went, read oldest to newest, whichever side the older one is on.
                  const [old, now] = versus && versus.date > i.date ? [a, b] : [b, a];
                  const sameDay = versus && [i.kind, versus.kind].sort().join() === 'move_in,tenant'; // two people looking at one unit, not a change over time
                  const turn = versus && old in WORSE && now in WORSE && WORSE[now] !== WORSE[old] ? (sameDay ? ['Different', 'text-warn'] : WORSE[now] > WORSE[old] ? ['Worse', 'text-bad'] : ['Better', 'text-ok']) : null;
                  return (
                    <li key={area} className="px-4 py-3">
                      <p className="mb-1.5 text-sm font-medium">{lineOf(area)}{turn && <span className={`ml-2 text-xs font-normal ${turn[1]}`}>{turn[0]}</span>}</p>
                      {versus ? <div className="grid grid-cols-2 gap-4">{cell(i, area)}{cell(versus, area)}</div> : cell(i, area)}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {i.notes && <p className="whitespace-pre-wrap rounded-2xl border border-stroke px-4 py-3 text-sm text-txt/80">{i.notes}</p>}
      {i.kind === 'move_out' && i.items.some((it) => it.condition === 'damaged') && <p className="text-xs text-mute">Damage was found: what is kept from the deposit is set in the lease’s Payments.</p>}
    </div>
  );
}

/**
 * `unit` is { id, unit_no, building }. With `booking`, it is about that lease (else the unit's lease of
 * today). `start` opens a step straight away: a kind ('move_in', 'full', …), or { view: id }. `onLease`
 * makes the lease of a unit that was inspected.
 */
export default function Inspections({ unit, booking, start, onBack, onLease }) {
  const [data, setData] = useState(null);
  const [mode, setMode] = useState(null); // { form: kind, editing? } | { view: id } | null
  const [asked, setAsked] = useState(start);
  const [orders, setOrders] = useState(false); // the unit's work orders are open
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const leave = useRef(null);
  const load = async () => {
    try { setData(await api.get(`/leasing/units/${unit.id}/inspections${booking ? `?booking=${booking.id}` : ''}`)); } catch (e) { setError(e.message); }
  };
  useEffect(() => { load(); }, [unit.id]);

  const place = `Unit ${unit.unit_no}${unit.building ? `, ${unit.building}` : ''}`;
  const list = data?.list || [];
  const lease = data?.lease;
  const next = data?.next;
  const gone = !lease || lease.moved_out || lease.status === 'cancelled'; // the unit is empty, and its next lease not made
  const last = list.find((i) => ['make_ready', 'move_out'].includes(i.kind)); // what the empty unit last had
  const inside = !gone && lease.status === 'confirmed' && lease.start_date <= today();
  // A step is one inspection: begun and not finished, it is carried on, not started twice.
  const begun = (kind) => {
    if (kind === 'make_ready') return last?.kind === kind && !last.complete ? last : null;
    if (kind === 'full') return list.find((i) => i.kind === kind && !i.complete && i.booking_id === lease?.id);
    if (kind === 'move_in' && gone) return list.find((i) => i.kind === kind && !i.booking_id && !i.complete);
    return lease && list.find((i) => i.kind === kind && i.booking_id === lease.id);
  };
  const go = (kind) => { const have = begun(kind); setMode(have ? { form: kind, editing: have } : { form: kind }); };
  useEffect(() => {
    if (!data || !asked) return;
    setAsked(null);
    if (asked.view) setMode({ view: asked.view });
    else if (asked === 'full' ? inside : next?.kind === asked || next?.also === asked) go(asked);
  }, [data]);

  if (mode?.form) {
    const editing = mode.editing;
    const kind = editing?.kind || mode.form;
    const bookingOf = editing ? editing.booking_id : kind === 'make_ready' || (kind === 'move_in' && gone) ? null : lease?.id;
    const back = async () => { // what was filled in is kept, and then read again
      try { await leave.current?.(); } catch (e) { if (!confirm(`The last changes could not be saved (${e.message}). Leave anyway?`)) return; }
      setMode(null); setData(null); load();
    };
    return (
      <Page title={`${KIND[kind][0]} · ${place}`} onBack={back}>
        {bookingOf && lease?.id === bookingOf ? <p className="mb-4 text-sm text-mute">{lease.tenant} · {lease.ref} · {fmt(lease.start_date)} → {fmt(lease.end_date)}</p>
          : kind === 'move_in' && <p className="mb-4 text-sm text-mute">Of the empty unit, before its lease is made. It goes in the lease, with the pictures.</p>}
        {!data ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />
          : <InspectionForm unit={unit} booking={bookingOf ? { id: bookingOf } : null} kind={kind} start={editing} form={data.form} leave={leave}
              other={['move_out', 'full'].includes(kind) ? list.find((i) => i.kind === 'move_in' && i.complete && i.booking_id && i.booking_id === bookingOf) : null}
              onDone={(saved) => { setMode({ view: saved.id }); load(); }} />}
      </Page>
    );
  }

  const leftIt = async (l) => {
    setError('');
    try { const r = await notInspected(l); if (r) { setNote(runsOn(r)); setMode(null); await load(); } } catch (e) { setError(e.message); }
  };

  // The tenant is out: the cleaner is sent from here, and what follows goes by itself (MakeReady.jsx).
  const turn = data?.turn;
  const toClean = mayMakeReady() && data && !turn?.started_at && (turn || next?.kind === 'make_ready');
  if (mode?.clean) return (
    <Page title={`Make ready · ${place}`} onBack={() => setMode(null)}>
      <div className="max-w-3xl"><SendCleaner unit={{ unit_id: unit.id, unit_no: unit.unit_no }} damaged={turn?.damaged || ''} next={turn?.next} onCancel={() => setMode(null)} onDone={() => { setMode(null); load(); }} /></div>
    </Page>
  );
  const sendCleaner = toClean && <button onClick={() => setMode({ clean: true })} className={PRIMARY}><Sparkles size={16} /> Send the cleaner</button>;

  const open = mode?.view && list.find((i) => i.id === mode.view);
  const toLease = next?.kind === 'lease' && onLease && can('leasing') && canDo('add') && <button onClick={() => onLease(data.unit)} className={PRIMARY}><Plus size={16} /> Make the lease</button>;
  if (open) return (
    <Page title={`${KIND[open.kind][0]} · ${place}`} onBack={() => setMode(null)} action={open.id === data.waiting ? toLease : open.kind === 'move_out' && open.complete && sendCleaner}>
      {open.kind === 'move_out' && open.complete && turn && turn.inspection_id === open.id && !turn.started_at && <p className="mb-4 max-w-3xl rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3 text-sm">{open.not_inspected ? 'They moved out.' : 'The inspection is done.'} Next, send the cleaner: pre-clean, then repairs, then the final clean.</p>}
      {error && <p className="mb-3 text-sm text-bad">{error}</p>}
      {open.kind === 'move_out' && open.complete && data.taken && <div className="mb-4 max-w-3xl"><TakenMark taken={data.taken} /></div>}
      <Sheet key={`${open.id}-${open.reviewed_at}-${open.complete}`} i={open} list={list} onEdit={() => setMode({ form: open.kind, editing: open })} onRemoved={() => { setMode(null); load(); }} onChanged={load} onNotInspected={() => leftIt({ id: open.booking_id, tenant: open.tenant })} />
    </Page>
  );

  // The step that is next is the main button. Beside it: the move-in of a unit not made ready yet, the
  // move-out of a lease that began with no move-in, and, while somebody lives there, a full inspection
  // on any day.
  const step = next && !['confirm', 'lease'].includes(next.kind) ? next.kind : null;
  const beside = next?.also || (next?.late && step === 'move_in' ? 'move_out' : null);
  const soon = step === 'move_out' && !next.late; // the move-out is a long way off: the full one is what is done meanwhile
  const confirmLease = async () => {
    setBusy(true); setError('');
    try { await api.post(`/leasing/bookings/${lease.id}/confirm`); onBack(); } catch (e) { setError(e.message); setBusy(false); }
  };
  const button = (kind, look) => {
    const [name, Ico] = KIND[kind];
    return <button key={kind} onClick={() => go(kind)} className={look}><Ico size={16} /> {begun(kind) && !begun(kind).complete ? `Carry on the ${name.toLowerCase()}` : name}</button>;
  };
  const action = data && (
    <div className="flex flex-wrap gap-2">
      {toLease}
      {sendCleaner}
      {canDo('add') && inside && soon && button('full', PRIMARY)}
      {canDo('add') && step && !(step === 'make_ready' && turn?.started_at) && button(step, (inside && soon) || sendCleaner ? OUTLINE : PRIMARY)}
      {canDo('add') && step === 'move_out' && lease.end_date <= today() && <button onClick={() => leftIt(lease)} className={OUTLINE}><LogOut size={16} /> Moved out, not inspected</button>}
      {canDo('add') && beside && button(beside, OUTLINE)}
      {canDo('add') && inside && !soon && button('full', OUTLINE)}
      {can('workorders') && <button onClick={() => setOrders(true)} className={OUTLINE} title="Every repair done in this unit, whoever lived in it"><Wrench size={16} /> Work orders</button>}
    </div>
  );
  const tenant = lease?.tenant;
  const [say, warn] = !data ? []
    : next?.kind === 'make_ready' ? [`${last?.kind === 'move_out' ? 'The tenant has left. Make the unit ready before it is leased again.' : 'First the unit is made ready: cleaning, painting, repairs.'} The move-in inspection can be done as well: no lease is made without it.`, true]
    : next?.kind === 'move_in' && gone ? ['The unit is made ready. Inspect it now: the lease is made after that.']
    : next?.kind === 'move_in' ? [next.late ? `The lease started on ${fmt(lease.start_date)} and the move-in inspection is not done.` : `Next is the inspection of the unit for ${tenant}. The lease is confirmed after it.`, next.late]
    : next?.kind === 'lease' ? [`The unit is inspected and ready. Now its lease can be made${onLease ? '' : ', in Leasing'}.`]
    : next?.kind === 'move_out' && next.late ? [`The lease ended on ${fmt(lease.end_date)} and the move-out inspection is not done. The unit is not vacant until it is.`, true]
    : next?.kind === 'move_out' ? [inside ? `${tenant} lives here. A full inspection can be done on any day, as often as you want. It is kept with the lease’s documents.` : `Ready for ${tenant} on ${fmt(lease.start_date)}.`]
    : [];
  if (orders) return <WorkOrders scope={{ unit_id: unit.id }} title={`Work orders · ${place}`} preset={{ unit_id: unit.id }} onBack={() => setOrders(false)} />;
  return (
    <Page title={`Inspections · ${place}`} onBack={onBack}>
      {error && <p className="mb-3 text-sm text-bad">{error}</p>}
      {!data ? !error && <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
        <div className="max-w-3xl space-y-4">
          {!gone && <p className="text-sm text-mute">{lease.tenant} · {lease.ref} · {fmt(lease.start_date)} → {fmt(lease.end_date)}</p>}
          <ol className="flex flex-wrap items-center gap-1.5 text-xs">
            {ORDER.map((k, n) => {
              const now = next?.kind === 'confirm' ? 2 : ORDER.indexOf(next?.kind);
              return (
                <li key={k} className="flex items-center gap-1.5">
                  {n > 0 && <ChevronRight size={13} className="text-mute/60" />}
                  <span className={`flex items-center gap-1 rounded-full px-2.5 py-1 ${n === now ? 'bg-p1/20 font-medium text-p1' : n < now ? 'bg-ok/10 text-ok' : 'border border-stroke/70 text-mute'}`}>
                    {n < now && <Check size={12} />}{k === 'lease' ? 'Lease' : KIND[k][0]}
                  </span>
                </li>
              );
            })}
          </ol>
          {next?.kind === 'confirm' ? (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3">
              <p className="min-w-0 flex-1 text-sm">{lease.import_batch ? 'Already living here (from Rent Manager): no move-in inspection needed.' : lease.renewed_from ? 'No move-in inspection: this lease follows on from the tenant’s last one, and they are already in the unit.' : 'The unit is inspected.'} The lease can be confirmed now.</p>
              <button onClick={confirmLease} disabled={busy} className={PRIMARY}><Check size={16} /> {busy ? 'Confirming…' : 'Confirm lease'}</button>
            </div>
          ) : say && <p className={`rounded-2xl border px-4 py-3 text-sm ${warn ? 'border-warn/40 bg-warn/10' : 'border-stroke text-txt/80'}`}>{say}</p>}

          {note && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">{note}</p>}
          <TakenMark taken={data.taken} />
          {turn?.started_at && <div className="space-y-2 rounded-2xl border border-stroke bg-surface p-4"><p className="text-sm font-medium">Being made ready now</p><Steps t={turn} /></div>}
          {action}

          {list.length === 0 ? <p className="py-3 text-sm text-mute">Nothing on record for this unit yet.</p> : (
            <ul className="space-y-3">
              {list.map((i) => {
                const [name, Ico, tint] = KIND[i.kind];
                return (
                  <li key={i.id}>
                    <button onClick={() => setMode({ view: i.id })} className="flex w-full items-center gap-3 rounded-2xl border border-stroke bg-surface p-4 text-left hover:border-p1/50">
                      <span className={`grid size-10 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white ${tint}`}><Ico size={18} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2">
                          <span className="text-sm font-medium">{name}</span>
                          {!i.complete && (i.kind === 'make_ready' ? <Pill rate="pending" /> : <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">Not finished</span>)}
                          {i.kind === 'tenant' && i.complete && !i.reviewed_at && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad">To look through</span>}
                          {!gone && i.booking_id === lease.id && <span className="rounded-full bg-p1/15 px-2 py-0.5 text-[11px] text-p1">This lease</span>}
                        </span>
                        <span className="block truncate text-xs text-mute">{[fmt(i.date), who(i), tally(i), i.photos.length && `${i.photos.length} photo${i.photos.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
                      </span>
                      <ClipboardCheck size={16} className="shrink-0 text-mute" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Page>
  );
}
