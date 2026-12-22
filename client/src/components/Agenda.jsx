import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Link2, List, Loader2, Maximize2, Minimize2, Phone, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { today } from '../lib/region';
import { usDate as fmt, usPhone } from '../lib/usFormat';
import DateField from './DateField';
import Select from './Select';
import Sheet from './Sheet';
import TalkBox from './TalkBox';

// The office's calendar (server/calendar.js): tours, notes, stays from Airbnb, Vrbo and the like, move-ins, leases
// ending and repairs, on one page. Nearly all of it is there by itself; a note is written here, and a listing's
// calendar link is pasted once.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm hover:bg-white/5 disabled:opacity-50';
const CHIP = (on) => `flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs ${on ? 'border-stroke bg-white/[0.06] text-txt' : 'border-stroke/50 text-mute opacity-60'}`;
const DOT = { tour: 'bg-violet-400', asked: 'bg-warn', stay: 'bg-rose-400', note: 'bg-sky-400', movein: 'bg-ok', moveout: 'bg-orange-400', repair: 'bg-slate-400' };
// A note has the color picked for it, any color at all. These are the ones a tap away; the first is a note's usual one.
const COLORS = [['#38bdf8', 'Blue'], ['#4f6ef7', 'Dark blue'], ['#a855f7', 'Purple'], ['#f472b6', 'Pink'], ['#ef4444', 'Red'], ['#fb923c', 'Orange'], ['#facc15', 'Yellow'], ['#22c55e', 'Green'], ['#b07d52', 'Brown'], ['#94a3b8', 'Gray']];
const colorOf = (i) => (i.kind === 'note' ? i.color || COLORS[0][0] : null);
/** Black or white, whichever is read on this color. */
const inkOn = (c) => { const [r, g, b] = [1, 3, 5].map((n) => parseInt(c.slice(n, n + 2), 16)); return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? '#000' : '#fff'; };
const WORD = { tour: 'Tour', asked: 'Asked for a tour', stay: 'Online stay', note: 'Note', movein: 'Move-in', moveout: 'Lease ends', repair: 'Repair' };
const GOES = { tour: ['prospects', 'Open Prospects'], asked: ['prospects', 'Open Prospects'], movein: ['bookings', 'Open Leasing'], moveout: ['bookings', 'Open Leasing'], repair: ['workorders', 'Open Work orders'] };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (s) => new Date(`${s}T12:00:00`);
const plus = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
const time12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const long = (s) => day(s).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
/** The days an item is on: a stay is on the day they leave too. */
const on = (i, d) => i.date <= d && (i.until || i.date) >= d;
const part = (i, d) => (i.kind !== 'stay' || i.blocked ? '' : d === i.date ? 'Arrives' : d === i.until ? 'Leaves' : 'Staying');

function Units({ value, onChange, options }) {
  return <Select value={value} onChange={onChange} options={options || []} placeholder={options ? 'Choose the unit' : 'Loading…'} className={FIELD} wrap="mt-1 block" />;
}
const Dot = ({ i, className }) => <span className={`shrink-0 rounded-full ${colorOf(i) ? '' : DOT[i.kind]} ${className}`} style={colorOf(i) ? { background: colorOf(i) } : undefined} />;
const L = ({ text, children }) => <label className="block text-xs text-txt/80">{text}{children}</label>;

function Colors({ value, onChange }) {
  const own = !COLORS.some(([c]) => c === value);
  const round = 'relative grid size-9 place-items-center sm:size-8 rounded-full ring-offset-2 ring-offset-surface disabled:opacity-60';
  return (
    <div>
      <p className="mb-2 text-xs text-txt/80">Color: {own ? 'your own' : COLORS.find(([c]) => c === value)[1].toLowerCase()}</p>
      <div role="radiogroup" aria-label="Color of the note" className="flex flex-wrap gap-2.5 sm:gap-2">
        {COLORS.map(([c, name]) => <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={name} title={name} onClick={() => onChange(c)} style={{ background: c, color: inkOn(c) }} className={`${round} ${value === c ? 'ring-2 ring-txt' : ''}`}>{value === c && <Check size={18} />}</button>)}
        <label title="Any color" style={own ? { background: value, color: inkOn(value) } : { background: 'conic-gradient(#ef4444, #facc15, #22c55e, #38bdf8, #a855f7, #ef4444)', color: '#000' }} className={`${round} cursor-pointer ${own ? 'ring-2 ring-txt' : ''}`}>
          {own ? <Check size={18} /> : <Plus size={18} />}
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Any color" className="absolute inset-0 size-full cursor-pointer opacity-0" />
        </label>
      </div>
    </div>
  );
}

function Note({ note, date, places, onClose, onSaved }) {
  const [v, setV] = useState({ title: note?.title || '', note: note?.note || '', date: note?.date || date || today(), time: note?.time || '', unit_id: note?.raw.unit_id ? String(note.raw.unit_id) : '', building_id: note?.raw.building_id ? String(note.raw.building_id) : '', from_tenant: !!note?.raw.tenant_id, color: note ? colorOf(note) : COLORS[0][0] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const may = note ? canDo('edit') : canDo('add');
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); onSaved(); onClose(); } catch (e) { setError(e.message); setBusy(false); } };
  const save = (e) => { e.preventDefault(); const body = { ...v, from_tenant: v.from_tenant && !!v.unit_id }; run(() => (note ? api.put(`/leasing/calendar/notes/${note.id}`, body) : api.post('/leasing/calendar/notes', body))); };
  return (
    <Sheet title={note ? 'Note' : 'Add a note'} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <fieldset disabled={!may} className="space-y-3">
          <TalkBox as="input" autoFocus={!note} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="What is it about?" maxLength={160} className={FIELD} />
          <Colors value={v.color} onChange={(color) => setV((was) => ({ ...was, color }))} />
          <div className="grid grid-cols-2 gap-3">
            <L text="Day"><DateField value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} className={FIELD} wrap="mt-1 block" /></L>
            <L text="Time (if any)"><input type="time" value={v.time} onChange={(e) => setV({ ...v, time: e.target.value })} className={`mt-1 ${FIELD}`} /></L>
          </div>
          <L text="Building"><Select value={v.building_id} onChange={(e) => setV({ ...v, building_id: e.target.value, unit_id: '', from_tenant: false })} options={[['', 'None'], ...(places?.buildings || []).map((b) => [String(b.id), b.name])]} placeholder="None" className={FIELD} wrap="mt-1 block" /></L>
          {v.building_id && <L text="Unit (if it is about one)"><Select value={v.unit_id} onChange={(e) => setV({ ...v, unit_id: e.target.value, from_tenant: v.from_tenant && !!e.target.value })} options={[['', 'None'], ...(places?.units || []).filter((u) => String(u.building_id) === v.building_id).map((u) => [String(u.id), u.unit_no])]} placeholder="None" className={FIELD} wrap="mt-1 block" /></L>}
          {v.unit_id && <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" checked={v.from_tenant} onChange={(e) => setV({ ...v, from_tenant: e.target.checked })} className="size-4 accent-[var(--color-p1)]" /> The tenant of this unit told us</label>}
          <TalkBox value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} rows={4} placeholder="Write it, or tap the microphone and say it" className={FIELD} />
        </fieldset>
        {note?.sub && <p className="text-xs text-mute">{note.sub}</p>}
        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {may && <button disabled={busy || !v.title.trim() || !v.date} className={`${GO} flex-1`}>{busy && <Loader2 size={16} className="animate-spin" />}Save</button>}
          {note && canDo('add') && <button type="button" disabled={busy} onClick={() => run(() => api.post(`/leasing/calendar/notes/${note.id}/done`, { done: !note.done }))} className={QUIET}><Check size={15} /> {note.done ? 'Not done yet' : 'Done'}</button>}
          {note && canDo('delete') && <button type="button" disabled={busy} onClick={() => window.confirm('Delete this note?') && run(() => api.del(`/leasing/calendar/notes/${note.id}`))} aria-label="Delete the note" className={QUIET}><Trash2 size={15} /></button>}
        </div>
      </form>
    </Sheet>
  );
}

const HOW = [
  ['Airbnb', 'Calendar → pick the listing → Availability → Connect to another website. Copy the Airbnb calendar link it shows.'],
  ['Vrbo', 'Calendar → Availability → Connect calendars → Export your Vrbo calendar → Copy link. On some accounts it is Calendar → Import & Export → Export Calendar.'],
  ['Booking.com', 'Rates & Availability → Sync calendars → Export. Copy the link.'],
];
const FROM = { Airbnb: 'bg-rose-400', Vrbo: 'bg-sky-400', 'Booking.com': 'bg-indigo-400', Other: 'bg-slate-400' };

function Links({ options, onClose, onSaved }) {
  const [list, setList] = useState(null);
  const [v, setV] = useState({ unit_id: '', url: '' });
  const [byHand, setByHand] = useState(false);
  const [s, setS] = useState({ unit_id: '', site: 'Airbnb', guest: '', start: '', end: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get('/leasing/calendar/links').then(setList).catch((e) => setError(e.message)); }, []);
  const run = async (fn, after) => { setBusy(true); setError(''); try { const r = await fn(); if (Array.isArray(r)) setList(r); after?.(); onSaved(); } catch (e) { setError(e.message); } setBusy(false); };
  return (
    <Sheet title="Airbnb, Vrbo, Booking.com" tabs={canDo('add') ? [['links', 'Their calendars'], ['hand', 'Write one in']] : []} tab={byHand ? 'hand' : 'links'} onTab={(t) => { setByHand(t === 'hand'); setError(''); }} onClose={onClose}>
      {byHand ? (
        <form onSubmit={(e) => { e.preventDefault(); run(() => api.post('/leasing/calendar/stays', s), onClose); }} className="space-y-3">
          <p className="text-sm text-mute">For somebody who booked by phone, or on a site without a calendar link.</p>
          <L text="Unit"><Units value={s.unit_id} onChange={(e) => setS({ ...s, unit_id: e.target.value })} options={options} /></L>
          <div className="grid grid-cols-2 gap-3">
            <L text="They come"><DateField value={s.start} onChange={(e) => setS({ ...s, start: e.target.value })} className={FIELD} wrap="mt-1 block" /></L>
            <L text="They leave"><DateField value={s.end} min={s.start} onChange={(e) => setS({ ...s, end: e.target.value })} className={FIELD} wrap="mt-1 block" /></L>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <L text="Guest"><input value={s.guest} onChange={(e) => setS({ ...s, guest: e.target.value })} className={`mt-1 ${FIELD}`} /></L>
            <L text="Booked on"><Select value={s.site} onChange={(e) => setS({ ...s, site: e.target.value })} options={['Airbnb', 'Vrbo', 'Booking.com', 'Other']} className={FIELD} wrap="mt-1 block" /></L>
          </div>
          <TalkBox value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} rows={2} placeholder="Note (if needed)" className={FIELD} />
          {error && <p className="text-sm text-bad">{error}</p>}
          <button disabled={busy || !s.unit_id || !s.start || !s.end} className={`${GO} w-full`}>{busy && <Loader2 size={16} className="animate-spin" />}Put it on the calendar</button>
        </form>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-mute">Paste each listing’s calendar link once. After that every booking, change and cancellation shows here by itself, about every 20 minutes. Nothing is ever changed on their site.</p>
          {canDo('add') && (
            <form onSubmit={(e) => { e.preventDefault(); run(() => api.post('/leasing/calendar/links', v), () => setV({ unit_id: '', url: '' })); }} className="space-y-3">
              <L text="Unit"><Units value={v.unit_id} onChange={(e) => setV({ ...v, unit_id: e.target.value })} options={options} /></L>
              <L text="Calendar link of that listing"><input value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} placeholder="https://www.airbnb.com/calendar/ical/…" autoComplete="off" className={`mt-1 ${FIELD}`} /></L>
              <button disabled={busy || !v.unit_id || !v.url.trim()} className={`${GO} w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />} Connect it</button>
            </form>
          )}
          {error && <p className="text-sm text-bad">{error}</p>}
          {list?.length > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-2"><p className="flex-1 text-sm font-medium">Connected</p><button disabled={busy} onClick={() => run(() => api.post('/leasing/calendar/sync'))} className="flex items-center gap-1.5 text-xs text-mute hover:text-txt"><RefreshCw size={13} className={busy ? 'animate-spin' : ''} /> Look now</button></div>
              <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
                {list.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
                    <span className={`size-2.5 shrink-0 rounded-full ${FROM[l.site] || FROM.Other}`} />
                    <span className="min-w-0 flex-1"><span className="block truncate">{l.site} · Unit {l.unit_no}</span>
                      <span className={`block text-xs ${l.last_error ? 'text-bad' : 'text-mute'}`}>{l.last_error || `${l.coming} coming stay${l.coming === 1 ? '' : 's'} · ${l.building}`}</span></span>
                    {canDo('delete') && <button onClick={() => window.confirm('Disconnect this calendar? Its coming stays leave the calendar here. Nothing changes on their site.') && run(() => api.del(`/leasing/calendar/links/${l.id}`))} aria-label={`Disconnect ${l.site} of unit ${l.unit_no}`} className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={14} /></button>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div><p className="mb-1.5 text-sm font-medium">Where to find the link</p>
            <ul className="space-y-1.5 text-xs text-mute">{HOW.map(([w, t]) => <li key={w}><span className="text-txt">{w}:</span> {t}</li>)}</ul></div>
        </div>
      )}
    </Sheet>
  );
}

/** One thing on the calendar, opened: what it is, and what can be done with it here. */
function Item({ i, options, onClose, onSaved, onGo }) {
  const [v, setV] = useState({ date: i.date, time: '10:00' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); onSaved(); onClose(); } catch (e) { setError(e.message); setBusy(false); } };
  return (
    <Sheet title={i.title} icon={<span className={`size-3 rounded-full ${DOT[i.kind]}`} />} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>{WORD[i.kind]} · {i.until && i.until !== i.date ? `${fmt(i.date)} to ${fmt(i.until)}` : long(i.date)}{i.time ? ` at ${time12(i.time)}` : ''}</p>
        {(i.unit || i.building) && <p className="text-mute">{[i.unit && `Unit ${i.unit}`, i.building].filter(Boolean).join(' · ')}</p>}
        {i.sub && <p className="text-mute">{i.sub}</p>}
        {i.note && <p className="whitespace-pre-wrap">{i.note}</p>}
        {i.clash && <p className="flex items-center gap-2 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2"><AlertTriangle size={15} className="shrink-0 text-bad" /> {i.clash}</p>}
        {i.phone && <a href={`tel:${i.phone}`} className={`${QUIET} w-fit`}><Phone size={14} /> {usPhone(i.phone)}</a>}
        {i.kind === 'asked' && canDo('add') && (
          <div className="rounded-2xl border border-stroke p-3">
            <p className="mb-2">They asked for this day. Pick the time, and it is a booked tour.</p>
            <div className="grid grid-cols-2 gap-3">
              <DateField value={v.date} min={today()} onChange={(e) => setV({ ...v, date: e.target.value })} className={FIELD} aria-label="Day of the tour" />
              <input type="time" value={v.time} onChange={(e) => setV({ ...v, time: e.target.value })} aria-label="Time of the tour" className={FIELD} />
            </div>
            <button disabled={busy || !v.date || !v.time} onClick={() => run(() => api.post(`/leasing/calendar/tours/${i.id}/confirm`, v))} className={`${GO} mt-3 w-full`}><Check size={15} /> Book the tour</button>
          </div>
        )}
        {i.no_unit && canDo('add') && (
          <div className="rounded-2xl border border-stroke p-3">
            <p>This booking came by email. Which unit is it?</p>
            <Units value={v.unit_id || ''} onChange={(e) => setV({ ...v, unit_id: e.target.value })} options={options} />
            <button disabled={busy || !v.unit_id} onClick={() => run(() => api.post(`/leasing/calendar/stays/${i.id}/unit`, { unit_id: v.unit_id }))} className={`${GO} mt-3 w-full`}><Check size={15} /> Save</button>
          </div>
        )}
        {error && <p className="text-bad">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {GOES[i.kind] && <button onClick={() => onGo(GOES[i.kind][0])} className={QUIET}>{GOES[i.kind][1]} <ArrowRight size={14} /></button>}
          {i.kind === 'stay' && i.by_hand && canDo('delete') && <button disabled={busy} onClick={() => window.confirm('Take this stay off the calendar?') && run(() => api.del(`/leasing/calendar/stays/${i.id}`))} className={QUIET}><Trash2 size={14} /> Take it off</button>}
        </div>
      </div>
    </Sheet>
  );
}

function Row({ i, d, onOpen }) {
  return (
    <button onClick={() => onOpen(i)} className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-white/[0.03]" style={colorOf(i) ? { boxShadow: `inset 4px 0 ${colorOf(i)}` } : undefined}>
      <Dot i={i} className="mt-1.5 size-2.5" />
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${i.done ? 'text-mute line-through' : ''}`}>{i.time && <span className="text-mute">{time12(i.time)} · </span>}{part(i, d) && <span className="text-mute">{part(i, d)} · </span>}{i.title}</span>
        <span className="block truncate text-xs text-mute">{[WORD[i.kind], i.unit && `Unit ${i.unit}`, i.building, i.sub].filter(Boolean).join(' · ')}</span>
        {i.clash && <span className="flex items-center gap-1 text-xs text-bad"><AlertTriangle size={12} /> {i.clash}</span>}
      </span>
      {(i.kind === 'asked' || i.no_unit) && <span className="shrink-0 rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">{i.no_unit ? 'Pick the unit' : 'Pick a time'}</span>}
    </button>
  );
}

export default function Agenda({ onGo }) {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [picked, setPicked] = useState(today());
  const [view, setView] = useState(() => (window.innerWidth < 768 ? 'list' : 'month'));
  const [data, setData] = useState(null);
  const [off, setOff] = useState(() => { try { return JSON.parse(localStorage.getItem('agenda-off')) || []; } catch { return []; } });
  const [places, setPlaces] = useState(null);
  const [open, setOpen] = useState(null); // 'note', 'links', or { item }
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const [room, setRoom] = useState(3); // how many lines fit in a day
  const grid = useRef(null);

  // The whole weeks the month is in, Sunday first.
  const first = `${month}-01`;
  const last = iso(new Date(+month.slice(0, 4), +month.slice(5, 7), 0));
  const from = plus(first, -day(first).getDay());
  const to = plus(last, 6 - day(last).getDay());
  const load = () => api.get(`/leasing/calendar?from=${from}&to=${to}`).then((r) => { setData(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [month]);
  useEffect(() => { api.get('/properties/places').then(setPlaces).catch(() => {}); }, []);
  const options = useMemo(() => { if (!places) return null; const n = new Map(places.buildings.map((b) => [b.id, b.name])); return places.units.filter((u) => n.has(u.building_id)).map((u) => ({ value: String(u.id), label: `${u.unit_no} · ${n.get(u.building_id)}` })); }, [places]);

  // Full screen: the calendar over everything else, and on a computer the browser's own full screen too. A tablet stops
  // people from typing in that one, so there it is only over the app.
  useEffect(() => {
    if (!full) return undefined;
    const left = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener('fullscreenchange', left);
    if (window.matchMedia('(pointer: fine)').matches) document.documentElement.requestFullscreen?.().catch(() => {});
    return () => { document.removeEventListener('fullscreenchange', left); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  }, [full]);
  useEffect(() => {
    if (!full || open) return undefined;
    const esc = (e) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [full, !!open]);

  const move = (by) => { const m = iso(new Date(+month.slice(0, 4), +month.slice(5, 7) - 1 + by, 1)).slice(0, 7); setMonth(m); setPicked(m === today().slice(0, 7) ? today() : `${m}-01`); };
  const flip = (k) => { const next = off.includes(k) ? off.filter((x) => x !== k) : [...off, k]; setOff(next); try { localStorage.setItem('agenda-off', JSON.stringify(next)); } catch { /* not kept */ } };
  const items = (data?.items || []).filter((i) => !off.includes(i.kind));
  const days = []; for (let d = from; d <= to; d = plus(d, 1)) days.push(d);
  const weeks = days.length / 7;
  useEffect(() => {
    if (!full || !grid.current) { setRoom(3); return undefined; }
    const see = new ResizeObserver(([e]) => setRoom(Math.max(1, Math.floor((e.contentRect.height / weeks - 40) / 22))));
    see.observe(grid.current);
    return () => see.disconnect();
  }, [full, view, !data, weeks]);
  const listed = days.filter((d) => d.startsWith(month) && (month !== today().slice(0, 7) || d >= today()) && items.some((i) => on(i, d) && (i.kind !== 'stay' || d === i.date || d === i.until)));
  const ofDay = (d) => items.filter((i) => on(i, d));
  const show = (i) => setOpen(i.kind === 'note' ? { note: i } : { item: i });

  const page = (
    <div className={full ? 'mx-auto flex h-full min-h-[34rem] flex-col gap-3' : 'space-y-4'}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-full border border-stroke">
          <button onClick={() => move(-1)} aria-label="Month before" className="grid size-10 place-items-center rounded-full hover:bg-white/5"><ChevronLeft size={18} /></button>
          <span className={`min-w-36 text-center ${full ? 'text-base font-medium' : 'text-sm'}`}>{day(first).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
          <button onClick={() => move(1)} aria-label="Month after" className="grid size-10 place-items-center rounded-full hover:bg-white/5"><ChevronRight size={18} /></button>
        </div>
        {month !== today().slice(0, 7) && <button onClick={() => { setMonth(today().slice(0, 7)); setPicked(today()); }} className={QUIET}>Today</button>}
        <button onClick={() => setView(view === 'month' ? 'list' : 'month')} className={QUIET}>{view === 'month' ? <><List size={15} /> List</> : <><CalendarDays size={15} /> Month</>}</button>
        <button onClick={() => setFull(!full)} aria-label={full ? 'Close full screen' : 'Full screen'} className={QUIET}>{full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}<span className="max-sm:hidden">{full ? 'Close full screen' : 'Full screen'}</span></button>
        <span className="flex-1" />
        <button onClick={() => setOpen('links')} className={QUIET}><Link2 size={15} /> Airbnb, Vrbo</button>
        {canDo('add') && <button onClick={() => setOpen('note')} className={GO}><Plus size={16} /> Add a note</button>}
      </div>
      <div className="flex shrink-0 gap-1.5 overflow-x-auto pb-1">
        {(data?.kinds || []).map((k) => <button key={k.key} onClick={() => flip(k.key)} aria-pressed={!off.includes(k.key)} className={CHIP(!off.includes(k.key))}><span className={`size-2 rounded-full ${DOT[k.key]}`} />{k.label}</button>)}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!data && !error && <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Loading…</p>}

      {data && view === 'month' && (
        <div className={`grid gap-4 lg:grid-cols-[1fr_20rem] ${full ? 'min-h-0 flex-1 grid-rows-[minmax(0,1fr)_30%] lg:grid-rows-[minmax(0,1fr)]' : ''}`}>
          <div className={`overflow-hidden rounded-2xl border border-stroke ${full ? 'flex min-h-0 flex-col' : ''}`}>
            <div className="grid shrink-0 grid-cols-7 border-b border-stroke bg-white/[0.03] text-center text-[11px] text-mute">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <span key={d} className="py-2">{d}</span>)}</div>
            <div ref={grid} className={`grid grid-cols-7 ${full ? 'min-h-0 flex-1 auto-rows-[minmax(0,1fr)]' : ''}`}>
              {days.map((d, n) => {
                const its = ofDay(d);
                const fits = its.length > room ? (full ? room - 1 : 3) : its.length;
                return (
                  <button key={d} onClick={() => setPicked(d)} aria-label={`${long(d)}, ${its.length} thing${its.length === 1 ? '' : 's'}`} aria-pressed={picked === d}
                    className={`flex min-w-0 flex-col gap-0.5 border-stroke/60 p-1 text-left align-top md:p-1.5 ${full ? 'min-h-0 overflow-hidden' : 'min-h-16 md:min-h-24'} ${n % 7 ? 'border-l' : ''} ${n > 6 ? 'border-t' : ''} ${d.startsWith(month) ? '' : 'opacity-40'} ${picked === d ? 'bg-p1/10' : 'hover:bg-white/[0.03]'}`}>
                    <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs ${d === today() ? 'bg-gradient-to-br from-p1 to-p2 font-medium text-white' : 'text-mute'}`}>{day(d).getDate()}</span>
                    <span className="flex flex-wrap gap-0.5 md:hidden">{its.slice(0, 6).map((i) => <Dot key={i.key} i={i} className="size-2" />)}</span>
                    {its.slice(0, fits).map((i) => <span key={i.key} style={colorOf(i) ? { background: `color-mix(in srgb, ${colorOf(i)} 30%, transparent)`, borderLeft: `3px solid ${colorOf(i)}` } : undefined}
                      className={`hidden w-full shrink-0 items-center gap-1 truncate md:flex ${full ? 'text-xs leading-5' : 'text-[11px] leading-4'} ${colorOf(i) ? 'rounded px-1' : ''} ${i.done ? 'text-mute line-through' : ''}`}>{i.clash ? <AlertTriangle size={11} className="shrink-0 text-bad" /> : !colorOf(i) && <Dot i={i} className="size-1.5" />}<span className="truncate">{i.time ? `${time12(i.time).replace(':00', '')} ` : ''}{i.unit && i.kind !== 'tour' ? `#${i.unit} ` : ''}{i.title}</span></span>)}
                    {its.length > fits && <span className="hidden text-[11px] text-mute md:block">+ {its.length - fits} more</span>}
                  </button>
                );
              })}
            </div>
          </div>
          <section className={`rounded-2xl border border-stroke ${full ? 'flex min-h-0 flex-col overflow-hidden' : 'h-fit'}`}>
            <header className="flex items-center gap-2 border-b border-stroke px-4 py-3"><h2 className="flex-1 text-sm font-medium">{long(picked)}</h2>
              {canDo('add') && <button onClick={() => setOpen('note')} aria-label="Add a note on this day" className="grid size-8 place-items-center rounded-full hover:bg-white/10"><Plus size={16} /></button>}</header>
            {ofDay(picked).length ? <div className={`divide-y divide-stroke ${full ? 'min-h-0 overflow-y-auto' : 'overflow-hidden rounded-b-2xl'}`}>{ofDay(picked).map((i) => <Row key={i.key} i={i} d={picked} onOpen={show} />)}</div> : <p className="px-4 py-6 text-sm text-mute">Nothing on this day.</p>}
          </section>
        </div>
      )}
      {data && view === 'list' && <div className={full ? 'mx-auto min-h-0 w-full max-w-4xl flex-1 space-y-4 overflow-y-auto' : 'space-y-4'}>{listed.length ? listed.map((d) => (
        <section key={d} className="overflow-hidden rounded-2xl border border-stroke">
          <h2 className="border-b border-stroke bg-white/[0.03] px-4 py-2 text-sm font-medium">{d === today() ? 'Today · ' : ''}{long(d)}</h2>
          <div className="divide-y divide-stroke">{ofDay(d).filter((i) => i.kind !== 'stay' || d === i.date || d === i.until).map((i) => <Row key={i.key} i={i} d={d} onOpen={show} />)}</div>
        </section>
      )) : <p className="py-10 text-center text-sm text-mute">Nothing {month === today().slice(0, 7) ? 'for the rest of this month' : 'in this month'} yet.</p>}</div>}
    </div>
  );

  return (
    <>
      {full ? createPortal(<div role="region" aria-label="Calendar, full screen" className="fixed inset-0 z-40 overflow-y-auto bg-bg px-3 pb-safe pt-safe text-txt md:px-5">{page}</div>, document.body) : page}
      {open === 'note' && <Note date={picked} places={places} onClose={() => setOpen(null)} onSaved={load} />}
      {open?.note && <Note note={open.note} places={places} onClose={() => setOpen(null)} onSaved={load} />}
      {open === 'links' && <Links options={options} onClose={() => setOpen(null)} onSaved={load} />}
      {open?.item && <Item i={open.item} options={options} onClose={() => setOpen(null)} onSaved={load} onGo={onGo} />}
    </>
  );
}
