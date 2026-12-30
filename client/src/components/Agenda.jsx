import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowRight, BedDouble, Bug, Building2, CalendarDays, Check, ChevronLeft, ChevronRight, CircleHelp, ClipboardCheck, DoorOpen, Footprints, Gavel, KeyRound, Landmark, Link2, List, Loader2, Lock, Maximize2, Minimize2, Palette, Phone, Plus, RefreshCw, ScrollText, StickyNote, Trash2, Wrench } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { atPlace, useSpots } from '../lib/at';
import { askFor, pickedOf } from '../lib/picked';
import { tagsOf } from '../lib/placeTags';
import { today } from '../lib/region';
import { usDate as fmt, usPhone } from '../lib/usFormat';
import DateField from './DateField';
import PlacePick, { placeValue } from './PlacePick';
import Select from './Select';
import Sheet from './Sheet';
import TalkBox from './TalkBox';

// The office's calendar (server/calendar.js): tours, notes, stays from Airbnb, Vrbo and the like, move-ins, leases
// ending and repairs, on one page. Nearly all of it is there by itself; a note is written here, as are the days of pest
// control, HUD inspections, courts, writs and our own inspections, and a listing's calendar link is pasted once.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 text-sm outline-none focus:border-p1/70';
const GO = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm hover:bg-white/5 disabled:opacity-50';
const CHIP = (on) => `flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs ${on ? 'border-stroke bg-white/[0.06] text-txt' : 'border-stroke/50 text-mute opacity-60'}`;
// Every kind of thing has its own color and its own small picture, the same everywhere on the page. Each is a
// line in its full color; who likes it bolder can have the whole box of the day painted, and who likes it quiet, light lines.
const TONE = {
  tour: { c: '#8b5cf6', Icon: Footprints, word: 'Tours' },
  asked: { c: '#eab308', Icon: CircleHelp, word: 'Tour requests' },
  Airbnb: { c: '#e11d48', Icon: BedDouble, word: 'Airbnb' },
  Vrbo: { c: '#2563eb', Icon: BedDouble, word: 'Vrbo' },
  'Booking.com': { c: '#1e3a8a', Icon: BedDouble, word: 'Booking.com' },
  Other: { c: '#a21caf', Icon: BedDouble, word: 'Other stays' },
  closed: { c: '#8a8fa3', Icon: Lock, word: 'Closed nights' },
  note: { c: '#38bdf8', Icon: StickyNote, word: 'Notes' },
  pest: { c: '#a3e635', Icon: Bug, word: 'Pest control' },
  hud: { c: '#f9a8d4', Icon: Landmark, word: 'HUD inspections' },
  court: { c: '#b07d52', Icon: Gavel, word: 'Court dates' },
  writ: { c: '#7f1d1d', Icon: ScrollText, word: 'Writ dates' },
  inspect: { c: '#fde68a', Icon: ClipboardCheck, word: 'General inspections' },
  movein: { c: '#22c55e', Icon: KeyRound, word: 'Move-ins' },
  moveout: { c: '#f97316', Icon: DoorOpen, word: 'Lease ends' },
  repair: { c: '#14b8a6', Icon: Wrench, word: 'Repairs' },
};
const ORDER = Object.keys(TONE);
const STAYS = ['Airbnb', 'Vrbo', 'Booking.com', 'Other', 'closed'];
// A kind that came with a newer version than this page is drawn as a note.
const kindOf = (i) => (i.kind !== 'stay' ? (TONE[i.kind] ? i.kind : 'note') : i.blocked ? 'closed' : TONE[i.site] ? i.site : 'Other');
// A note has the color picked for it, any color at all. These are the ones a tap away; the first is a note's usual one.
const COLORS = [['#38bdf8', 'Blue'], ['#4f6ef7', 'Dark blue'], ['#a855f7', 'Purple'], ['#f472b6', 'Pink'], ['#ef4444', 'Red'], ['#fb923c', 'Orange'], ['#facc15', 'Yellow'], ['#22c55e', 'Green'], ['#b07d52', 'Brown'], ['#94a3b8', 'Gray']];
// What somebody picked for themselves (the Colors button): a color for a kind, and how things are drawn. The page puts
// here what the server kept for them before anything is drawn.
const BARS = ['full', 'soft', 'blocks']; // the first is the usual one
let mine = { colors: {}, bars: BARS[0] };
const toneOf = (k) => mine.colors[k] || TONE[k].c;
const colorOf = (i) => (i.kind === 'note' && i.color) || toneOf(kindOf(i));
/** Drawn in its full color: somebody staying, a note that asks for it, or everything for who likes it so. */
const isFull = (i) => i.kind === 'stay' || !!i.look || mine.bars !== 'soft';
/** Black or white, whichever is read on this color. */
// Black or white writing, whichever can be read on it.
const inkOn = (c) => { const [r, g, b] = [1, 3, 5].map((n) => { const v = parseInt(c.slice(n, n + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.25 ? '#000' : '#fff'; };
// Which property each thing is at, in two or three letters, while more than one property is showing. The page puts them here.
let tags = {};
const Tag = ({ of, className = '' }) => (tags[of] ? <span translate="no" className={`shrink-0 rounded-sm px-px font-bold md:px-[3px] ${className}`} style={{ background: 'color-mix(in srgb, currentColor 24%, transparent)' }}>{tags[of]}</span> : null);
// Its unit on a line: on a phone the # makes room for the property's letters.
const Unit = ({ i }) => (i.unit ? <><span className={tags[i.place] ? 'max-md:hidden' : ''}>#</span>{`${i.unit} `}</> : null);
const WORD = { tour: 'Tour', asked: 'Asked for a tour', stay: 'Online stay', note: 'Note', pest: 'Pest control', hud: 'HUD inspection', court: 'Court date', writ: 'Writ date', inspect: 'General inspection', movein: 'Move-in', moveout: 'Lease ends', repair: 'Repair' };
const GOES = { tour: ['prospects', 'Open Prospects'], asked: ['prospects', 'Open Prospects'], movein: ['bookings', 'Open Leasing'], moveout: ['bookings', 'Open Leasing'], repair: ['workorders', 'Open Work orders'], pest: ['workorders', 'Open Work orders'], inspect: ['inspections', 'Open Inspections'] };
const WRITTEN = ['note', 'pest', 'hud', 'court', 'writ', 'inspect']; // what is put on the calendar here, by hand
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
/** The picture of what it is, on its color. */
function Mark({ i, className = 'size-7' }) {
  const { Icon } = TONE[kindOf(i)];
  return <span className={`grid shrink-0 place-items-center rounded-lg ${className}`} style={{ background: colorOf(i), color: inkOn(colorOf(i)) }}><Icon size={14} /></span>;
}

/**
 * Where each thing of a week goes in its days: { day: [item or nothing, …] }. What lasts several days keeps the same
 * line in all of them, so that it is one bar. Closed nights are not in it: they are one gray line under the rest.
 */
function linesOf(week, items) {
  const lines = Object.fromEntries(week.map((d) => [d, []]));
  const here = items.filter((i) => kindOf(i) !== 'closed' && i.date <= week.at(-1) && (i.until || i.date) >= week[0]);
  const lasts = (i) => i.until && i.until > i.date;
  for (const i of here.filter(lasts)) {
    const its = week.filter((d) => on(i, d));
    let n = 0;
    while (its.some((d) => lines[d][n])) n += 1;
    for (const d of its) lines[d][n] = i;
  }
  for (const i of here.filter((x) => !lasts(x))) {
    let n = 0;
    while (lines[i.date][n]) n += 1;
    lines[i.date][n] = i;
  }
  return lines;
}
const LINE = 'h-4 md:h-5';
/** Somebody leaving is gone by midday: half of the box is theirs, the other half is free. */
const leaves = (i, d) => i.kind === 'stay' && d === i.until && d !== i.date;
/** One thing in the box of a day, in its full color. It grows into the room the day has. */
function Block({ i, d, on: top, alone, named }) {
  const { Icon } = TONE[kindOf(i)];
  const color = colorOf(i);
  const words = named || i.kind !== 'stay' || !i.unit;
  return (
    <span title={[i.unit && `#${i.unit}`, i.title, i.sub].filter(Boolean).join(' · ')} style={{ background: color, color: inkOn(color), flexGrow: i.look === 'day' ? 3 : 1 }}
      className={`flex min-h-4 min-w-0 shrink-0 basis-4 items-start gap-1 overflow-hidden px-1 text-[10px] font-semibold leading-4 md:min-h-5 md:basis-5 md:text-[11px] md:leading-5 @min-[6rem]:px-2 @min-[6rem]:text-xs ${top ? '' : 'mt-px'} ${leaves(i, d) ? 'w-3/5 pr-0 @min-[6rem]:w-1/2' : 'w-full'} ${i.done ? 'line-through opacity-60' : ''}`}>
      {i.clash ? <AlertTriangle size={12} className="mt-1 hidden shrink-0 @min-[6rem]:block" /> : <Icon size={12} className="mt-1 hidden shrink-0 @min-[6rem]:block" />}
      <Tag of={i.place} className="mt-[3px] text-[8px] leading-[11px] md:mt-1 md:text-[9px] md:leading-3" />
      <span dir="auto" className={`min-w-0 ${alone && !leaves(i, d) ? 'line-clamp-3 break-words' : 'truncate max-md:[text-overflow:clip]'}`}>{words && i.time ? `${time12(i.time).replace(':00', '')} ` : ''}<Unit i={i} />{words ? i.title : ''}</span>
    </span>
  );
}
/** One thing in a day of the month. A bar goes on into the next day until its last one. */
function Bar({ i, d, start, end, full, named }) {
  const stay = i.kind === 'stay';
  const solid = isFull(i);
  const begins = d === i.date;
  const ends = d === (i.until || i.date);
  const { Icon } = TONE[kindOf(i)];
  const said = begins || start || named;
  const color = colorOf(i);
  return (
    <span title={[i.unit && `#${i.unit}`, i.title, i.sub].filter(Boolean).join(' · ')}
      style={solid ? { background: color, color: inkOn(color) } : { background: `color-mix(in srgb, ${color} 26%, transparent)`, boxShadow: begins ? `inset calc(5px * var(--way, 1)) 0 ${color}` : undefined }}
      className={`flex min-w-0 shrink-0 items-center gap-1 overflow-hidden font-semibold max-md:text-[9px] ${LINE} ${full ? 'md:text-xs' : 'md:text-[11px]'} pl-1 md:pl-1.5 ${begins ? 'rounded-l' : start ? '' : '-ml-1 md:-ml-1.5'} ${ends ? `rounded-r ${stay && !begins ? 'mr-[45%]' : ''}` : end ? '' : '-mr-1 md:-mr-1.5'} ${i.done ? `line-through ${solid ? 'opacity-60' : 'text-mute'}` : ''}`}>
      {said && (i.clash ? <AlertTriangle size={11} className={`shrink-0 max-md:size-2 ${solid ? '' : 'text-bad'}`} /> : <Icon size={11} className="shrink-0 max-md:hidden" style={solid ? undefined : { color }} />)}
      {said && <Tag of={i.place} className="text-[7px] leading-[10px] md:text-[9px] md:leading-3" />}
      {said && <span dir="auto" className="truncate max-md:[text-overflow:clip]">{i.time ? `${time12(i.time).replace(':00', '')} ` : ''}<Unit i={i} />{i.title}</span>}
    </span>
  );
}
const L = ({ text, children }) => <label className="block text-xs text-txt/80">{text}{children}</label>;

function Colors({ value, onChange, of = 'Color of the note' }) {
  const own = !COLORS.some(([c]) => c === value);
  const round = 'relative grid size-9 place-items-center sm:size-8 rounded-full ring-offset-2 ring-offset-surface disabled:opacity-60';
  return (
    <div>
      <p className="mb-2 text-xs text-txt/80">Color: {own ? 'your own' : COLORS.find(([c]) => c === value)[1].toLowerCase()}</p>
      <div role="radiogroup" aria-label={of} className="flex flex-wrap gap-2.5 sm:gap-2">
        {COLORS.map(([c, name]) => <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={name} title={name} onClick={() => onChange(c)} style={{ background: c, color: inkOn(c) }} className={`${round} ${value === c ? 'ring-2 ring-txt' : ''}`}>{value === c && <Check size={18} />}</button>)}
        <label title="Any color" style={own ? { background: value, color: inkOn(value) } : { background: 'conic-gradient(#ef4444, #facc15, #22c55e, #38bdf8, #a855f7, #ef4444)', color: '#000' }} className={`${round} cursor-pointer ${own ? 'ring-2 ring-txt' : ''}`}>
          {own ? <Check size={18} /> : <Plus size={18} />}
          <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Any color" className="absolute inset-0 size-full cursor-pointer opacity-0" />
        </label>
      </div>
    </div>
  );
}

const PICK = (on) => `flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs ${on ? 'border-p1 bg-p1/10' : 'border-stroke text-mute hover:bg-white/5'}`;
/** A note is a line on its day, or it tints the whole day. */
function NoteLook({ color, value, onChange }) {
  return (
    <div role="radiogroup" aria-label="How the note is painted" className="flex gap-2">
      {[['', 'A line', <span key="a" className="grid h-6 w-full place-items-center"><span className="h-3 w-full rounded" style={{ background: color }} /></span>], ['day', 'Whole day', <span key="b" className="grid h-6 w-10 place-items-center rounded px-1" style={{ background: `color-mix(in srgb, ${color} 35%, transparent)` }}><span className="h-1.5 w-full rounded" style={{ background: color }} /></span>]].map(([k, name, look]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)} className={PICK(value === k)}>{look}{name}</button>
      ))}
    </div>
  );
}

/** Everybody's own colors for the calendar. They are worn as they are picked, and kept with the account. */
function Paint({ kinds, onPick, error, onClose }) {
  const [open, setOpen] = useState(null);
  const changed = Object.keys(mine.colors).length > 0 || mine.bars !== BARS[0];
  const tint = toneOf('tour');
  return (
    <Sheet title="Calendar colors" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div role="radiogroup" aria-label="How things are drawn" className="flex gap-2">
          {[['full', 'Lines', <span key="a" className="h-3 w-full rounded" style={{ background: tint }} />], ['soft', 'Light lines', <span key="c" className="h-3 w-full rounded" style={{ background: `color-mix(in srgb, ${tint} 26%, transparent)`, boxShadow: `inset calc(5px * var(--way, 1)) 0 ${tint}` }} />], ['blocks', 'Whole day', <span key="b" className="h-6 w-10 rounded" style={{ background: tint }} />]].map(([k, name, look]) => (
            <button key={k} type="button" role="radio" aria-checked={mine.bars === k} onClick={() => onPick({ ...mine, bars: k })} className={PICK(mine.bars === k)}><span className="grid h-6 w-full place-items-center">{look}</span>{name}</button>
          ))}
        </div>
        <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
          {kinds.map((k) => { const { Icon, word } = TONE[k]; const c = toneOf(k); return (
            <li key={k} className="px-3.5 py-2.5">
              <button type="button" onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k} className="flex w-full items-center gap-3 text-left">
                <span className="grid size-7 shrink-0 place-items-center rounded-lg" style={{ background: c, color: inkOn(c) }}><Icon size={14} /></span><span className="flex-1">{word}</span><span className="text-xs text-mute">{open === k ? 'Close' : 'Change'}</span>
              </button>
              {open === k && <div className="pt-3"><Colors value={c} of={`Color of ${word}`} onChange={(v) => { const colors = { ...mine.colors, [k]: v }; if (v === TONE[k].c) delete colors[k]; onPick({ ...mine, colors }); }} /></div>}
            </li>
          ); })}
        </ul>
        <p className="text-xs text-mute">Only you see these colors, on every device you sign in on. A note keeps the color that was picked for it.</p>
        {error && <p className="text-sm text-bad">Not saved: {error}</p>}
        {changed && <button type="button" onClick={() => onPick({ colors: {}, bars: BARS[0] })} className={QUIET}><RefreshCw size={14} /> Back to the usual colors</button>}
      </div>
    </Sheet>
  );
}

function Note({ note, date, places, spots, at = '', onClose, onSaved }) {
  const [v, setV] = useState({ kind: note?.kind || 'note', title: note?.raw.title || '', note: note?.note || '', date: note?.date || date || today(), time: note?.time || '', unit_id: note?.raw.unit_id ? String(note.raw.unit_id) : '', where: !note ? at : note.raw.building_id ? String(note.raw.building_id) : note.raw.place_id ? `p:${note.raw.place_id}` : '', from_tenant: !!note?.raw.tenant_id, color: note?.kind === 'note' ? colorOf(note) : toneOf('note'), look: note?.look === 'day' ? 'day' : '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const may = note ? canDo('edit') : canDo('add');
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); onSaved(); onClose(); } catch (e) { setError(e.message); setBusy(false); } };
  // For a whole property, any unit of it can be the one it is about.
  const only = spots?.places.length === 1 && !spots.loose.length ? placeValue(spots.places[0]) : ''; // who has one property never picks it
  const where = v.where || (v.kind === 'note' ? '' : only);
  const homes = new Map((pickedOf(where, spots) || []).map((b) => [b.id, b.name]));
  const units = where ? (places?.units || []).filter((u) => homes.has(u.building_id)).map((u) => [String(u.id), homes.size > 1 ? `${u.unit_no} · ${homes.get(u.building_id)}` : u.unit_no]) : [];
  const save = (e) => { e.preventDefault(); const body = { ...v, where: undefined, building_id: '', place_id: '', ...askFor(where), from_tenant: v.kind === 'note' && v.from_tenant && !!v.unit_id }; run(() => (note ? api.put(`/leasing/calendar/notes/${note.id}`, body) : api.post('/leasing/calendar/notes', body))); };
  return (
    <Sheet title={note ? WORD[note.kind] : 'Add to the calendar'} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <fieldset disabled={!may} className="space-y-3">
          <div role="radiogroup" aria-label="What it is" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {WRITTEN.map((k) => { const { Icon } = TONE[k]; const c = toneOf(k); return (
              <button key={k} type="button" role="radio" aria-checked={v.kind === k} onClick={() => setV((was) => ({ ...was, kind: k }))} className={`flex min-w-0 items-center gap-2 rounded-xl border px-2 py-2 text-left text-xs disabled:opacity-60 ${v.kind === k ? 'border-p1 bg-p1/10' : 'border-stroke text-mute hover:bg-white/5'}`}>
                <span className="grid size-6 shrink-0 place-items-center rounded-lg" style={{ background: c, color: inkOn(c) }}><Icon size={13} /></span>{WORD[k]}
              </button>
            ); })}
          </div>
          <TalkBox as="input" autoFocus={!note && window.innerWidth >= 768} value={v.title} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, title: to.value })); }} placeholder={v.kind === 'note' ? 'What is it about?' : 'A few words, if you like'} aria-label="What is it about?" maxLength={160} className={FIELD} />
          {v.kind === 'note' && <><Colors value={v.color} onChange={(color) => setV((was) => ({ ...was, color }))} />
            <NoteLook color={v.color} value={v.look} onChange={(look) => setV((was) => ({ ...was, look }))} /></>}
          <div className="grid grid-cols-2 gap-3">
            <L text="Day"><DateField value={v.date} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, date: to.value })); }} className={FIELD} wrap="mt-1 block" /></L>
            <L text="Time (if any)"><input type="time" value={v.time} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, time: to.value })); }} className={`mt-1 ${FIELD}`} /></L>
          </div>
          <L text="Property"><PlacePick value={where} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, where: to.value, unit_id: '', from_tenant: false })); }} spots={spots} none={v.kind === 'note' ? 'None' : 'Choose the property'} className={FIELD} wrap="mt-1 block" /></L>
          {where && <L text="Unit (if it is about one)"><Select value={v.unit_id} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, unit_id: to.value, from_tenant: was.from_tenant && !!to.value })); }} options={[['', 'None'], ...units]} placeholder="None" className={FIELD} wrap="mt-1 block" /></L>}
          {v.unit_id && v.kind === 'note' && <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" checked={v.from_tenant} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, from_tenant: to.checked })); }} className="size-4 accent-[var(--color-p1)]" /> The tenant of this unit told us</label>}
          <TalkBox value={v.note} onChange={(e) => { const to = e.target; setV((was) => ({ ...was, note: to.value })); }} rows={4} placeholder="Write it, or tap the microphone and say it" className={FIELD} />
        </fieldset>
        {note?.sub && <p className="text-xs text-mute">{note.sub}</p>}
        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {may && <button disabled={busy || (v.kind === 'note' ? !v.title.trim() : !where) || !v.date} className={`${GO} flex-1`}>{busy && <Loader2 size={16} className="animate-spin" />}Save</button>}
          {note && canDo('add') && <button type="button" disabled={busy} onClick={() => run(() => api.post(`/leasing/calendar/notes/${note.id}/done`, { done: !note.done }))} className={QUIET}><Check size={15} /> {note.done ? 'Not done yet' : 'Done'}</button>}
          {note && canDo('delete') && <button type="button" disabled={busy} onClick={() => window.confirm(note.kind === 'note' ? 'Delete this note?' : 'Take this off the calendar?') && run(() => api.del(`/leasing/calendar/notes/${note.id}`))} aria-label="Delete" className={QUIET}><Trash2 size={15} /></button>}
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
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: toneOf(TONE[l.site] ? l.site : 'Other') }} />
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
    <Sheet title={i.title} icon={<Mark i={i} />} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>{kindOf(i) === 'closed' ? 'Closed' : WORD[i.kind]} · {i.until && i.until !== i.date ? `${fmt(i.date)} to ${fmt(i.until)}` : long(i.date)}{i.time ? ` at ${time12(i.time)}` : ''}</p>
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
    <button onClick={() => onOpen(i)} className="flex w-full items-start gap-3 py-2.5 pl-5 pr-4 text-left hover:brightness-110" style={{ boxShadow: `inset calc(8px * var(--way, 1)) 0 ${colorOf(i)}`, background: `color-mix(in srgb, ${colorOf(i)} 18%, transparent)` }}>
      <Mark i={i} className="mt-0.5 size-7" />
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-medium ${i.done ? 'text-mute line-through' : ''}`}>{i.time && <span className="text-mute">{time12(i.time)} · </span>}{part(i, d) && <span className="text-mute">{part(i, d)} · </span>}<bdi>{i.title}</bdi></span>
        <span className="block truncate text-xs text-mute">{[kindOf(i) !== 'closed' && i.title !== WORD[i.kind] && WORD[i.kind], i.unit && `Unit ${i.unit}`, i.building, i.sub].filter(Boolean).join(' · ')}</span>
        {i.clash && <span className="flex items-center gap-1 text-xs text-bad"><AlertTriangle size={12} /> {i.clash}</span>}
      </span>
      {(i.kind === 'asked' || i.no_unit) && <span className="shrink-0 rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">{i.no_unit ? 'Pick the unit' : 'Pick a time'}</span>}
    </button>
  );
}

/** What there is on a day. With several properties showing, each has its own part, so what goes on at each is seen at once. */
function Rows({ list, d, places, onOpen }) {
  const row = (i) => <Row key={i.key} i={i} d={d} onOpen={onOpen} />;
  if (places.length < 2) return <div className="divide-y divide-stroke">{list.map(row)}</div>;
  const at = (i) => (places.some((p) => p.id === i.place) ? i.place : null);
  const parts = [...places, { id: null, name: 'Not about one property' }].map((p) => [p, list.filter((i) => at(i) === p.id)]).filter(([, its]) => its.length);
  return parts.map(([p, its]) => (
    <section key={p.id} className="border-b border-stroke last:border-b-0">
      <h3 className="flex items-center gap-2 bg-white/[0.05] px-4 py-1.5 text-xs font-medium"><Tag of={p.id} className="text-[10px] leading-4" /><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="text-mute">{its.length}</span></h3>
      <div className="divide-y divide-stroke">{its.map(row)}</div>
    </section>
  ));
}

const MARK = (on) => `flex max-w-full shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs ${on ? 'border-p1/60 bg-p1/20 font-medium text-txt' : 'border-stroke text-mute hover:text-txt'}`;

export default function Agenda({ onGo }) {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [picked, setPicked] = useState(today());
  const [view, setView] = useState(() => (window.innerWidth < 768 ? 'list' : 'month'));
  const [data, setData] = useState(null);
  const [off, setOff] = useState(() => { try { const was = JSON.parse(localStorage.getItem('agenda-off')) || []; return was.includes('stay') ? [...was.filter((k) => k !== 'stay'), ...STAYS] : was; } catch { return []; } });
  const [places, setPlaces] = useState(null);
  const spots = useSpots();
  const [marked, setMarked] = useState(() => { try { return JSON.parse(localStorage.getItem('agenda-at')) || []; } catch { return []; } }); // the properties to show; none marked is all of them
  const [open, setOpen] = useState(null); // 'note', 'links', 'paint', or { item }
  const [look, setLook] = useState(mine);
  const [unsaved, setUnsaved] = useState('');
  const saving = useRef(null);
  mine = look;
  const [error, setError] = useState('');
  const [full, setFull] = useState(false);
  const [room, setRoom] = useState(3); // how many lines fit in a day
  const grid = useRef(null);

  // The whole weeks the month is in, Sunday first.
  const first = `${month}-01`;
  const last = iso(new Date(+month.slice(0, 4), +month.slice(5, 7), 0));
  const from = plus(first, -day(first).getDay());
  const to = plus(last, 6 - day(last).getDay());
  const load = () => api.get(`/leasing/calendar?from=${from}&to=${to}`).then((r) => { if (!saving.current) setLook({ colors: r.look?.colors || {}, bars: BARS.includes(r.look?.bars) ? r.look.bars : BARS[0] }); setData(r); setError(''); }).catch((e) => setError(e.message));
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

  // Worn at once; kept a moment later, once a color is no longer being dragged about.
  const paint = (next) => {
    setLook(next);
    clearTimeout(saving.current);
    saving.current = setTimeout(() => { api.put('/auth/calendar-look', { look: next }).then(() => setUnsaved(''), (e) => setUnsaved(e.message)).finally(() => { saving.current = null; }); }, 500);
  };
  const move = (by) => { const m = iso(new Date(+month.slice(0, 4), +month.slice(5, 7) - 1 + by, 1)).slice(0, 7); setMonth(m); setPicked(m === today().slice(0, 7) ? today() : `${m}-01`); };
  const flip = (k) => { const next = off.includes(k) ? off.filter((x) => x !== k) : [...off, k]; setOff(next); try { localStorage.setItem('agenda-off', JSON.stringify(next)); } catch { /* not kept */ } };
  const homes = spots?.places || [];
  const at = spots ? marked.filter((id) => homes.length > 1 && homes.some((p) => p.id === id)) : marked;
  const here = at.length ? homes.filter((p) => at.includes(p.id)) : homes; // the properties that are showing
  const letters = useMemo(() => tagsOf(homes), [spots]);
  tags = here.length > 1 ? letters : {};
  const mark = (id) => {
    const next = id == null ? [] : at.includes(id) ? at.filter((x) => x !== id) : [...at, id];
    const keep = next.length === homes.length ? [] : next;
    setMarked(keep);
    try { localStorage.setItem('agenda-at', JSON.stringify(keep)); } catch { /* not kept */ }
  };
  const wanted = (data?.items || []).filter((i) => !off.includes(kindOf(i)));
  const inMonth = wanted.filter((i) => i.date <= last && (i.until || i.date) >= first);
  const items = at.length ? wanted.filter((i) => at.includes(i.place)) : wanted;
  // Airbnb and Vrbo can always be tapped; the other sites once somebody booked there.
  const chips = [...(data?.kinds || []), ...(data?.dates || [])].flatMap((k) => (k.key === 'stay' ? STAYS.filter((s) => ['Airbnb', 'Vrbo'].includes(s) || (data.items || []).some((i) => kindOf(i) === s)) : [k.key])).filter((k) => TONE[k]).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const days = []; for (let d = from; d <= to; d = plus(d, 1)) days.push(d);
  const weeks = days.length / 7;
  useEffect(() => {
    if (!full || !grid.current) { setRoom(3); return undefined; }
    const see = new ResizeObserver(([e]) => setRoom(Math.max(1, Math.floor((e.contentRect.height / weeks - 32) / (window.innerWidth < 768 ? 17 : 21)))));
    see.observe(grid.current);
    return () => see.disconnect();
  }, [full, view, !data, weeks]);
  const listed = days.filter((d) => d.startsWith(month) && (month !== today().slice(0, 7) || d >= today()) && items.some((i) => on(i, d) && (i.kind !== 'stay' || d === i.date || d === i.until)));
  const ofDay = (d) => { const its = items.filter((i) => on(i, d)); return [...its.filter((i) => kindOf(i) !== 'closed'), ...its.filter((i) => kindOf(i) === 'closed')]; };
  const lines = useMemo(() => { const all = {}; for (let n = 0; n < days.length; n += 7) Object.assign(all, linesOf(days.slice(n, n + 7), items)); return all; }, [data, off, from, at.join()]);
  // The lines of a day there is room for.
  const seenOn = (d) => {
    const all = mine.bars === 'blocks' ? (lines[d] || []).filter(Boolean).sort((a, b) => (b.look === 'day') - (a.look === 'day') || leaves(a, d) - leaves(b, d)) : lines[d] || [];
    const most = Math.max(1, room - (items.some((i) => kindOf(i) === 'closed' && on(i, d)) ? 1 : 0));
    return all.length > most ? all.slice(0, full ? Math.max(1, most - 1) : most) : all;
  };
  const show = (i) => setOpen(i.raw ? { note: i } : { item: i });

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
        <button onClick={() => setOpen('paint')} aria-label="Colors" className={QUIET}><Palette size={15} /><span className="max-sm:hidden">Colors</span></button>
        <button onClick={() => setOpen('links')} className={QUIET}><Link2 size={15} /><span>Airbnb<span className="max-sm:hidden">, Vrbo</span></span></button>
        {canDo('add') && <button onClick={() => setOpen('note')} className={GO}><Plus size={16} /> Add</button>}
      </div>
      {homes.length > 1 && (
        <div role="group" aria-label="Properties to show" className={`flex shrink-0 gap-1.5 ${homes.length > 4 ? 'max-md:overflow-x-auto max-md:pb-1 md:flex-wrap' : 'flex-wrap'}`}>
          <button onClick={() => mark(null)} aria-pressed={!at.length} className={MARK(!at.length)}><Building2 size={13} />All properties</button>
          {homes.map((p) => (
            <button key={p.id} onClick={() => mark(p.id)} aria-pressed={at.includes(p.id)} className={MARK(at.includes(p.id))}>
              {at.includes(p.id) ? <Check size={13} className="shrink-0 text-p1" /> : <span translate="no" className="shrink-0 rounded bg-white/10 px-1 text-[10px] font-bold leading-4">{letters[p.id]}</span>}
              <span className="truncate">{p.name}</span>{data && <span className="tabular-nums opacity-70">{inMonth.filter((i) => i.place === p.id).length}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="flex shrink-0 gap-1.5 max-md:overflow-x-auto max-md:pb-1 md:flex-wrap">
        {chips.map((k) => { const { Icon, word } = TONE[k]; const c = toneOf(k); return <button key={k} onClick={() => flip(k)} aria-pressed={!off.includes(k)} className={CHIP(!off.includes(k))}><span className="-ml-1.5 grid size-5 place-items-center rounded-full" style={{ background: c, color: inkOn(c) }}><Icon size={11} /></span>{word}</button>; })}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!data && !error && <p className="flex items-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> Loading…</p>}

      {data && view === 'month' && (
        <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] ${full ? 'min-h-0 flex-1 grid-rows-[minmax(0,1fr)_30%] lg:grid-rows-[minmax(0,1fr)]' : ''}`}>
          <div className={`overflow-hidden rounded-2xl border border-stroke ${full ? 'flex min-h-0 flex-col' : ''}`}>
            <div className="grid shrink-0 grid-cols-7 border-b border-stroke bg-white/[0.03] text-center text-[11px] text-mute">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <span key={d} className="py-2">{d}</span>)}</div>
            <div ref={grid} className={`grid grid-cols-7 ${full ? 'min-h-0 flex-1 auto-rows-[minmax(0,1fr)]' : ''}`}>
              {days.map((d, n) => {
                const its = ofDay(d);
                const blocks = mine.bars === 'blocks';
                const wash = !blocks && its.find((i) => i.look === 'day' && !i.done);
                const shut = its.filter((i) => kindOf(i) === 'closed');
                const seen = seenOn(d);
                const more = (lines[d] || []).filter(Boolean).length - seen.filter(Boolean).length;
                const before = n % 7 ? seenOn(days[n - 1]) : [];
                const top = blocks && seen[0];
                return (
                  <button key={d} onClick={() => setPicked(d)} aria-label={`${long(d)}, ${its.length} thing${its.length === 1 ? '' : 's'}`} aria-pressed={picked === d} style={wash ? { '--color-mute': 'var(--color-txt)', background: `color-mix(in srgb, ${colorOf(wash)} 35%, transparent)` } : undefined}
                    className={`@container relative flex min-w-0 flex-col border-stroke/60 text-left align-top ${blocks ? '' : 'gap-0.5 p-1 md:p-1.5'} ${full ? 'min-h-0 overflow-hidden' : 'min-h-20 md:min-h-24'} ${n % 7 ? 'border-l' : ''} ${n > 6 ? 'border-t' : ''} ${d.startsWith(month) ? '' : 'opacity-40'} ${picked === d ? 'bg-p1/10' : 'hover:bg-white/[0.03]'}`}>
                    {picked === d && <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 ring-[3px] ring-inset ring-txt" />}
                    <span style={top ? { background: colorOf(top) } : undefined} className={`flex shrink-0 ${blocks ? `p-0.5 md:p-1 ${top && leaves(top, d) ? 'w-3/5 @min-[6rem]:w-1/2' : 'w-full'}` : ''}`}>
                      <span style={d !== today() && top ? { color: inkOn(colorOf(top)) } : undefined} className={`grid size-6 place-items-center rounded-full text-xs ${d === today() ? 'bg-gradient-to-br from-p1 to-p2 font-semibold text-white ring-2 ring-bg' : top ? 'font-semibold' : 'text-mute'}`}>{day(d).getDate()}</span>
                    </span>
                    {blocks ? seen.map((i, k) => <Block key={i.key} i={i} d={d} on={k === 0} alone={seen.length === 1 && !more} named={n % 7 === 0 || !before.includes(i)} />) : Array.from(seen, (i, k) => (i ? <Bar key={i.key} i={i} d={d} start={n % 7 === 0} end={n % 7 === 6} full={full} named={!before.includes(i)} /> : <span key={k} className={`shrink-0 ${LINE}`} />))}
                    {more > 0 && <span className={`text-[9px] font-medium leading-3 md:text-[11px] md:leading-4 ${blocks ? 'px-1 py-0.5 @min-[6rem]:px-2' : 'text-mute'}`}>+{more}<span className="max-md:hidden"> more</span></span>}
                    {shut.length > 0 && <span style={{ background: toneOf('closed'), color: inkOn(toneOf('closed')) }} className={`mt-auto flex w-full shrink-0 items-center gap-0.5 px-1 text-[9px] font-medium leading-4 md:gap-1 md:text-[11px] ${blocks ? '@min-[6rem]:px-2' : 'rounded md:px-1.5'}`}><Lock size={10} className="shrink-0 max-md:size-2" /><span className="truncate max-md:[text-overflow:clip]">{shut.filter((i) => i.unit).map((i) => [tags[i.place], i.unit].filter(Boolean).join(' ')).join(', ')}<span className="hidden @min-[6rem]:inline"> closed</span></span></span>}
                  </button>
                );
              })}
            </div>
          </div>
          <section className={`rounded-2xl border border-stroke ${full ? 'flex min-h-0 flex-col overflow-hidden' : 'h-fit'}`}>
            <header className="flex items-center gap-2 border-b border-stroke px-4 py-3"><h2 className="flex-1 text-sm font-medium">{long(picked)}</h2>
              {canDo('add') && <button onClick={() => setOpen('note')} aria-label="Add on this day" className="grid size-8 place-items-center rounded-full hover:bg-white/10"><Plus size={16} /></button>}</header>
            {ofDay(picked).length ? <div className={full ? 'min-h-0 overflow-y-auto' : 'overflow-hidden rounded-b-2xl'}><Rows list={ofDay(picked)} d={picked} places={here} onOpen={show} /></div> : <p className="px-4 py-6 text-sm text-mute">Nothing on this day.</p>}
          </section>
        </div>
      )}
      {data && view === 'list' && <div className={full ? 'mx-auto min-h-0 w-full max-w-4xl flex-1 space-y-4 overflow-y-auto' : 'space-y-4'}>{listed.length ? listed.map((d) => (
        <section key={d} className="overflow-hidden rounded-2xl border border-stroke">
          <h2 className="border-b border-stroke bg-white/[0.03] px-4 py-2 text-sm font-medium">{d === today() ? 'Today · ' : ''}{long(d)}</h2>
          <Rows list={ofDay(d).filter((i) => i.kind !== 'stay' || d === i.date || d === i.until)} d={d} places={here} onOpen={show} />
        </section>
      )) : <p className="py-10 text-center text-sm text-mute">Nothing {month === today().slice(0, 7) ? 'for the rest of this month' : 'in this month'} yet.</p>}</div>}
    </div>
  );

  return (
    <>
      {full ? createPortal(<div role="region" aria-label="Calendar, full screen" className="fixed inset-0 z-40 overflow-y-auto bg-bg px-3 pb-safe pt-safe text-txt md:px-5">{page}</div>, document.body) : page}
      {open === 'note' && <Note date={picked} places={places} spots={spots} at={here.length === 1 && (homes.length > 1 || atPlace()) ? placeValue(here[0]) : ''} onClose={() => setOpen(null)} onSaved={load} />}
      {open?.note && <Note note={open.note} places={places} spots={spots} onClose={() => setOpen(null)} onSaved={load} />}
      {open === 'paint' && <Paint kinds={chips} onPick={paint} error={unsaved} onClose={() => setOpen(null)} />}
      {open === 'links' && <Links options={options} onClose={() => setOpen(null)} onSaved={load} />}
      {open?.item && <Item i={open.item} options={options} onClose={() => setOpen(null)} onSaved={load} onGo={onGo} />}
    </>
  );
}
