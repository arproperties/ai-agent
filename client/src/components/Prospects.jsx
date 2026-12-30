import TalkBox from './TalkBox';
import { Fragment, useEffect, useState } from 'react';
import { BadgeDollarSign, Loader2, Plus, Pencil, Trash2, Search, FileSignature, BellRing, ListOrdered, MessageSquareText, Reply, CalendarCheck } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { askText } from '../lib/picked';
import { usDate as fmt, usPhone } from '../lib/usFormat';
import { STATUSES } from '../lib/prospects';
import Select from './Select';
import PlacePick from './PlacePick';
import DateField from './DateField';
import PhoneField from './PhoneField';
import Pager, { usePaged } from './Pager';
import Waitlist from './Waitlist';
import ProspectTexts from './ProspectTexts';
import RentPrices, { NoticeOwed, PriceFor, priceLine } from './RentPrices';

// Prospects: people interested in a unit, before they are tenants (server/prospects.js).
// Make lease opens the lease form filled in from one; the lease saved there marks it leased.
// Those waiting for a unit that is taken are on the Waitlist tab too (Waitlist.jsx). Text or email
// asks if they are still interested, offers a tour, an open unit or a discount, or reminds them of their tour (ProspectTexts.jsx).

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const TOOL = 'grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt';
const NAME = Object.fromEntries(STATUSES);
const TONE = { new: 'bg-p3/15 text-p3', viewing: 'bg-p1/15 text-p1', applied: 'bg-warn/15 text-warn', lost: 'bg-white/5 text-mute', leased: 'bg-ok/15 text-ok' };
const FILTERS = [['', 'All'], ...STATUSES.slice(0, 3), ['leased', 'Leased'], ['lost', 'Lost']];
const stage = (p) => (p.leased ? 'leased' : p.status);
// "14:30" as it is said: 2:30 PM.
const time12 = (t) => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : ''; };
const ASKED = { interested: 'Asked if still interested', tour: 'Asked to reserve a tour', reminder: 'Reminded of the tour', offer: 'Told about an open unit or discount', own: 'Written to' };
const said = (p) => (p.texts_agreed && p.offers_agreed ? 'Agreed, offers too' : p.texts_agreed ? 'Agreed, but not to offers' : p.offers_agreed ? 'Agreed to offers only' : 'Not agreed yet');
const when = (ms) => new Date(ms).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
const viewingText = (p) => (p.viewing_date ? `${fmt(p.viewing_date)} at ${time12(p.viewing_time)}` : '');

function Label({ text, need, children, wide }) {
  return (
    <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block text-xs text-txt/80">{text}{need && <span className="text-p2"> *</span>}</span>
      {children}
    </label>
  );
}

function ProspectForm({ start, places, sources, onDone, onCancel }) {
  const [v, setV] = useState({ full_name: '', phone: '', email: '', building_id: '', unit_id: '', move_in_date: '', source: '', status: 'new', lost_reason: '', follow_up: '', notes: '', viewing_date: '', viewing_time: '10:00', waitlist: false, texts_ok: false, offers_ok: false, ...start, ...(start?.waitlist_at ? { waitlist: true } : {}) });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (f) => (e) => setV({ ...v, [f]: e.target.value });
  const units = places.units.filter((u) => String(u.building_id) === String(v.building_id));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { viewing_at, viewing_text, ...rest } = v;
    const body = { ...rest, lost_reason: v.status === 'lost' ? v.lost_reason : '' };
    try { await (start?.id ? api.put(`/leasing/prospects/${start.id}`, body) : api.post('/leasing/prospects', body)); onDone(); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-p1/40 p-4 md:col-span-2 xl:col-span-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Label text="Full name" need wide><input value={v.full_name || ''} onChange={set('full_name')} required className={FIELD} /></Label>
        <Label text="Phone"><PhoneField value={v.phone || ''} onChange={set('phone')} className={FIELD} /></Label>
        <Label text="Email"><input type="email" value={v.email || ''} onChange={set('email')} className={FIELD} /></Label>
        <Label text="Building wanted">
          <Select value={String(v.building_id || '')} onChange={(e) => setV({ ...v, building_id: e.target.value, unit_id: '' })} placeholder="Any building" className={FIELD}
            options={[['', 'Any building'], ...places.buildings.map((b) => [String(b.id), b.name])]} />
        </Label>
        <Label text="Unit wanted">
          <Select value={String(v.unit_id || '')} onChange={set('unit_id')} disabled={!v.building_id} placeholder={v.building_id ? 'Any unit' : 'Pick the building first'} className={FIELD}
            options={[['', 'Any unit'], ...units.map((u) => [String(u.id), `Unit ${u.unit_no}`])]} />
        </Label>
        <Label text="Move-in wanted"><DateField value={v.move_in_date || ''} onChange={set('move_in_date')} className={FIELD} /></Label>
        <Label text="Source">
          <Select value={v.source || ''} onChange={set('source')} placeholder="Where they came from" className={FIELD} options={[['', 'Not known'], ...[...new Set([...sources.map((s) => s.name), ...(v.source ? [v.source] : [])])].map((n) => [n, n])]} />
        </Label>
        <Label text="Status"><Select value={v.status} onChange={set('status')} className={FIELD} options={STATUSES} /></Label>
        <Label text="Follow up on"><DateField value={v.follow_up || ''} onChange={set('follow_up')} className={FIELD} /></Label>
        {/* A tour booked: they get a text when it is booked or moved, and reminders before it, when those texts are on (Text messages → Automatic). */}
        <Label text="Tour on"><DateField value={v.viewing_date || ''} onChange={set('viewing_date')} className={FIELD} /></Label>
        <Label text="Tour time"><input type="time" value={v.viewing_time || ''} onChange={set('viewing_time')} disabled={!v.viewing_date} className={FIELD} /></Label>
        {v.status === 'lost' && <Label text="Why lost" need wide><TalkBox as="input" value={v.lost_reason || ''} onChange={set('lost_reason')} required className={FIELD} /></Label>}
        <div className="space-y-2 rounded-xl border border-stroke px-3.5 py-3 sm:col-span-2">
          {[['waitlist', 'On the waitlist', 'They want this unit and it is taken. They keep their place in line.'], ['texts_ok', 'Agreed to texts about their application and tour', 'Only tick it if they said yes in writing, like an email or a signed form. They can also tick it themselves at jnrpro.co/interest.'],
            ['offers_ok', 'Agreed to texts about open units and discounts', 'This is advertising, so it needs a yes of its own in writing. Without it they can be emailed or called.']].map(([k, label, hint]) => (
            <label key={k} className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input type="checkbox" checked={!!v[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" />
              <span>{label}<span className="block text-xs text-mute">{hint}</span></span>
            </label>
          ))}
        </div>
        <Label text="Notes" wide><TalkBox value={v.notes || ''} onChange={set('notes')} rows={2} className={`${FIELD} resize-none`} /></Label>
      </div>
      <p className="text-xs text-mute">A phone number or an email is needed, so they can be reached.</p>
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
        <button disabled={busy} className={PRIMARY}>Save</button>
      </div>
    </form>
  );
}

/** Putting a prospect already here on the waitlist: the unit they want, when none was given, and whether they may be texted. */
function Join({ p, places, onDone, onCancel }) {
  const [v, setV] = useState({ building_id: p.building_id ? String(p.building_id) : '', unit_id: p.unit_id ? String(p.unit_id) : '', offers_ok: !!p.offers_ok });
  const [error, setError] = useState('');
  const units = places.units.filter((u) => String(u.building_id) === v.building_id);
  const fixed = !canDo('edit'); // with Add alone, only what was left empty is filled in (server/waitlist.js)
  const save = async (e) => {
    e.preventDefault();
    try { await api.post(`/leasing/prospects/${p.id}/waitlist`, v); onDone(); } catch (err) { setError(err.message); }
  };
  return (
    <form onSubmit={save} className="mx-4 mb-4 space-y-2 rounded-xl border border-p1/40 p-3">
      <Select value={v.building_id} onChange={(e) => setV({ ...v, building_id: e.target.value, unit_id: '' })} disabled={fixed && !!p.building_id} placeholder="Which building" aria-label="Building wanted" className={FIELD} options={places.buildings.map((b) => [String(b.id), b.name])} />
      <Select value={v.unit_id} onChange={(e) => setV({ ...v, unit_id: e.target.value })} disabled={!v.building_id || (fixed && !!p.unit_id)} placeholder="Any unit" aria-label="Unit wanted" className={FIELD} options={[['', 'Any unit'], ...units.map((u) => [String(u.id), `Unit ${u.unit_no}`])]} />
      {p.phone && <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={v.offers_ok} onChange={(e) => setV({ ...v, offers_ok: e.target.checked })} className="size-4 accent-p1" /> Agreed in writing to texts about open units</label>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
        <button disabled={!v.building_id} className={PRIMARY}>Add to waitlist</button>
      </div>
    </form>
  );
}

export default function Prospects({ canLease, onLease, onReserve, waitlist = false }) {
  const [tab, setTab] = useState(waitlist ? 'waitlist' : 'all');
  const [joining, setJoining] = useState(null); // the prospect being put on the waitlist
  const [writing, setWriting] = useState(null); // who is being texted or emailed: an id, or 'many' for everyone shown
  const [pricing, setPricing] = useState(null); // whose price is being given
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [place, setPlace] = useState(''); // a whole property, or one building of it
  const spots = useSpots();
  const [editing, setEditing] = useState(null); // an id, or 'new'
  const [places, setPlaces] = useState({ buildings: [], units: [] });
  const [sources, setSources] = useState([]);
  const [error, setError] = useState('');
  const load = () => api.get(`/leasing/prospects?q=${encodeURIComponent(q)}${askText(place)}`).then(setRows).catch((e) => setError(e.message));
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [q, place]);
  useEffect(() => {
    api.get('/properties/places').then(setPlaces).catch(() => {});
    api.get('/leasing/sources').then(setSources).catch(() => {});
  }, []);
  const remove = async (p) => {
    if (!confirm(`Delete ${p.full_name}?`)) return;
    try { await api.del(`/leasing/prospects/${p.id}`); load(); } catch (e) { setError(e.message); }
  };

  const count = (k) => (rows || []).filter((p) => !k || stage(p) === k).length;
  const shown = rows && rows.filter((p) => !filter || stage(p) === filter);
  const paged = usePaged(shown, [q, filter, place].join('|'));
  const done = () => { setEditing(null); setJoining(null); setWriting(null); setPricing(null); load(); };
  const canWrite = (p) => canDo('add') && !p.leased && p.status !== 'lost';
  const write = (ids, one) => <div className="rounded-2xl border border-p1/40 p-4 md:col-span-2 xl:col-span-3"><p className="mb-3 font-medium">{one ? `Text or email ${one.full_name}` : 'Text or email prospects'}</p><ProspectTexts ids={ids} one={!!one} onDone={done} onCancel={() => setWriting(null)} /></div>;
  const form = (start, onDone = done, onCancel = () => setEditing(null)) => <ProspectForm key={start?.id || 'new'} start={start} places={places} sources={sources} onDone={onDone} onCancel={onCancel} />;
  const waiting = (rows || []).filter((p) => p.waiting).length;
  const wanted = (p) => [p.building, p.unit_no && `Unit ${p.unit_no}`].filter(Boolean).join(' · ') || 'Any unit';

  const tabs = (
    <div role="tablist" className="flex gap-5 border-b border-stroke text-sm">
      {[['all', 'Prospects'], ['waitlist', 'Waitlist'], ['prices', 'Rent prices']].map(([k, l]) => (
        <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setEditing(null); if (k === 'waitlist') setQ(''); else load(); }}
          className={`-mb-px border-b-2 pb-2 pt-1 transition ${tab === k ? 'border-p1 text-txt' : 'border-transparent text-mute hover:text-txt'}`}>{l}{k === 'waitlist' && !q && waiting > 0 && <span className="ml-1.5 tabular-nums text-mute">{waiting}</span>}</button>
      ))}
    </div>
  );
  // Someone on the list is edited from their whole record, as on their card.
  const formOf = (start, onDone, onCancel) => (start.id ? (rows || []).some((r) => r.id === start.id) && form(rows.find((r) => r.id === start.id), onDone, onCancel) : form(start, onDone, onCancel));
  if (tab === 'waitlist') return <div className="space-y-4">{tabs}<Waitlist form={formOf} canLease={canLease} onLease={onLease} onCount={load} /></div>;
  if (tab === 'prices') return <div className="space-y-4">{tabs}<RentPrices /></div>;
  return (
    <div className="space-y-4">
      {tabs}
      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="relative block min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search prospects by name, phone, email or notes" className={`${FIELD} pl-10`} />
        </label>
        <PlacePick value={place} onChange={(e) => setPlace(e.target.value)} spots={spots} className={FIELD} wrap="sm:w-64" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map(([k, label]) => (
          <button key={k} onClick={() => setFilter(k)}
            className={`rounded-full border px-3 py-1.5 text-xs transition ${filter === k ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:bg-white/5 hover:text-txt'}`}>
            {label} <span className="tabular-nums text-mute">{count(k)}</span>
          </button>
        ))}
        {canDo('add') && (
          <span className="ml-auto flex flex-wrap gap-2">
            {(shown || []).some(canWrite) && writing !== 'many' && <button onClick={() => { setEditing(null); setWriting('many'); }} className="flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt"><MessageSquareText size={16} /> Text or email</button>}
            <button onClick={() => { setWriting(null); setEditing('new'); }} className={PRIMARY}><Plus size={16} /> Add prospect</button>
          </span>
        )}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {editing === 'new' && <div className="grid">{form(null)}</div>}
      {/* Everyone the search and the filter show. */}
      {writing === 'many' && shown && write(shown.filter(canWrite).map((p) => p.id))}
      {!shown ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />
        : shown.length === 0 ? <p className="py-3 text-sm text-mute">{rows.length ? 'No prospects match.' : 'No prospects yet. Add the people asking about a unit here.'}</p>
          : (
            <>
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {paged.rows.map((p) => (editing === p.id ? form(p) : pricing === p.id ? <PriceFor key={p.id} p={p} places={places} onDone={done} onCancel={() => setPricing(null)} /> : writing === p.id ? <Fragment key={p.id}>{write([p.id], p)}</Fragment> : (
                  <div key={p.id} className={`rounded-2xl border ${p.due ? 'border-warn/50' : 'border-stroke'}`}>
                    <div className="flex items-start gap-3 px-4 pt-4">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{p.full_name}</p>
                        <p className="truncate text-xs text-mute">{wanted(p)}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${TONE[stage(p)]}`}>{p.reserved ? 'Reserved' : p.leased ? 'Leased' : NAME[p.status]}</span>
                      <div className="-mr-1.5 flex shrink-0">
                        {canDo('edit') && <button onClick={() => setEditing(p.id)} aria-label="Edit" title="Edit" className={TOOL}><Pencil size={15} /></button>}
                        {canDo('delete') && <button onClick={() => remove(p)} aria-label="Delete" title="Delete" className={`${TOOL} hover:text-bad`}><Trash2 size={15} /></button>}
                      </div>
                    </div>
                    {p.due && <p className="mx-4 mt-2 flex items-center gap-1.5 text-xs text-warn"><BellRing size={13} /> Follow up {p.overdue ? `overdue (${fmt(p.follow_up)})` : 'today'}</p>}
                    {p.waiting && <p className="mx-4 mt-2 flex items-center gap-1.5 text-xs text-p1"><ListOrdered size={13} /> On the waitlist</p>}
                    {p.asked_at && <p className="mx-4 mt-2 flex items-center gap-1.5 text-xs text-mute"><MessageSquareText size={13} className="shrink-0" /> {ASKED[p.asked_what]} {when(Number(p.asked_at))} by {p.asked_how}</p>}
                    {p.reply && <p className="mx-4 mt-2 flex items-start gap-1.5 text-xs text-ok"><Reply size={13} className="mt-0.5 shrink-0" /> <span className="line-clamp-2">They wrote {when(Number(p.reply_at))}: “{p.reply}”</span></p>}
                    {p.price?.owes_notice && <NoticeOwed p={p} onDone={load} />}
                    <dl className="mx-4 my-3 divide-y divide-stroke/60 border-t border-stroke text-sm">
                      {[['Phone', usPhone(p.phone)], ['Email', p.email], ...(p.viewing_date ? [['Tour', viewingText(p)]] : []), ['Move-in wanted', p.move_in_date && fmt(p.move_in_date)], ['Source', p.source], ...(p.price ? [['Their price', priceLine(p.price)]] : []), ...(p.phone ? [['Texts', said(p)]] : []),
                        ...(p.due || !p.follow_up ? [] : [['Follow up', fmt(p.follow_up)]]), ...(p.leased ? [['Lease', p.lease_ref]] : []),
                        ...(p.status === 'lost' && !p.leased ? [['Why lost', p.lost_reason]] : [])].map(([l, x]) => (
                        <div key={l} className="flex gap-4 py-2"><dt className="shrink-0 text-mute">{l}</dt><dd className={`min-w-0 flex-1 truncate text-right ${x ? '' : 'text-mute/50'}`}>{x || '—'}</dd></div>
                      ))}
                      {p.notes && <div className="py-2"><dt className="text-mute">Notes</dt><dd className="mt-0.5 line-clamp-2 text-xs text-txt/80" title={p.notes}>{p.notes}</dd></div>}
                    </dl>
                    {joining === p.id ? <Join p={p} places={places} onDone={done} onCancel={() => setJoining(null)} /> : canWrite(p) && (
                      <div className="flex flex-wrap gap-2 px-4 pb-4">
                        {/* The lease form asks for the documents, and for a unit that was inspected. */}
                        {canLease && <button onClick={() => onLease(p)} className={`${PRIMARY} flex-1 justify-center`}><FileSignature size={16} /> Make lease</button>}
                        {canLease && <button onClick={() => onReserve(p)} title="They paid the security deposit: keep a unit for them" className="flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt"><CalendarCheck size={16} /> Reserve</button>}
                        <button onClick={() => { setEditing(null); setWriting(null); setPricing(p.id); }} aria-label={`Price for ${p.full_name}`} className="flex flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt"><BadgeDollarSign size={16} /> {p.price ? 'Change price' : 'Give a price'}</button>
                        {!p.waiting && <button onClick={() => setJoining(p.id)} className="flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt"><ListOrdered size={16} /> Waitlist</button>}
                        <button onClick={() => { setEditing(null); setWriting(p.id); }} aria-label={`Text or email ${p.full_name}`} className="flex flex-1 shrink-0 basis-full items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt"><MessageSquareText size={16} /> Text or email</button>
                      </div>
                    )}
                  </div>
                )))}
              </div>
              <Pager {...paged.pager} />
            </>
          )}
    </div>
  );
}
