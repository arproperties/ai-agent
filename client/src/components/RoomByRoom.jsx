import TalkBox from './TalkBox';
import { useRef, useState } from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, Loader2, MessageSquarePlus, Plus, X } from 'lucide-react';
import { RATES, SEP, byRoom, lineOf, roomOf, smaller } from '../lib/inspection';

// An inspection filled in walking through the unit with a phone: one room on the screen at a time, each
// line marked with one tap, "everything here is good" for the rest of a room, and the camera beside each
// line. The office's (Inspections.jsx) and the tenant's (portal/PortalInspection.jsx) are this same form;
// each brings its own last step (`finish`) and its own way to save.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3 py-2 text-sm outline-none focus:border-p1/70';
const GHOST = 'flex items-center gap-1.5 rounded-full border border-stroke/70 px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt';
// A choice in its own colour: [waiting to be pressed, pressed].
const TINT = { good: ['border-ok/40 text-ok', 'border-ok bg-ok text-ink'], fair: ['border-warn/40 text-warn', 'border-warn bg-warn text-ink'], damaged: ['border-bad/40 text-bad', 'border-bad bg-bad text-ink'],
  none: ['border-stroke text-mute', 'border-mute bg-mute text-bg'], done: ['border-ok/40 text-ok', 'border-ok bg-ok text-ink'], pending: ['border-warn/40 text-warn', 'border-warn bg-warn text-ink'] };

export const Pill = ({ rate }) => (rate ? <span className={`rounded-full px-2 py-0.5 text-[11px] ${RATES[rate][1]}`}>{RATES[rate][0]}</span> : <span className="text-xs text-mute/60">Not marked</span>);
export const Thumbs = ({ photos, url, onDrop, small }) => photos.length > 0 && (
  <div className="mt-2 flex flex-wrap gap-2">
    {photos.map((p) => (
      <span key={p.id} className="relative">
        <a href={url(p)} target="_blank" rel="noreferrer"><img src={url(p)} alt={lineOf(p.area)} loading="lazy" className={`${small ? 'size-12' : 'size-16'} rounded-lg border border-stroke object-cover`} /></a>
        {onDrop && <button type="button" onClick={() => onDrop(p)} aria-label="Remove picture" className="absolute -right-2 -top-2 grid size-6 place-items-center rounded-full bg-bad text-white"><X size={13} /></button>}
      </span>
    ))}
  </div>
);

/** The camera, or pictures from the phone. They are made smaller, and sent at once. */
function Snap({ area, count, label, busy, onFiles }) {
  return (
    <label className={`flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border px-3 py-1.5 text-xs ${count ? 'border-p1/50 text-p1' : 'border-stroke/70 text-mute hover:text-txt'} ${busy ? 'pointer-events-none opacity-60' : ''}`} title="Take or add pictures">
      {busy ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />} {label}{count > 0 && <span>{count}</span>}
      <input type="file" multiple accept="image/*" className="sr-only" aria-label={`Pictures of ${area}`} onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) onFiles(area, files); }} />
    </label>
  );
}

/**
 * `items` [{ area, condition, note }] and `onItems(next)`; `photos` [{ id, area }] and `url(photo)`;
 * `onPhotos(area, files)` sends pictures and `onDrop(photo)` takes one off, both promises. `choices`: what a
 * line can be marked. `other`: the inspection it is set beside, { name, items, photos, url }. `form`: the
 * rooms there can be ([{ room, lines }]), when rooms and lines can be added and taken off. `finish`: the last
 * step, drawn by the caller. `state`: how the saving goes (lib/autosave.js), or undefined when it is not automatic.
 */
export default function RoomByRoom({ items, onItems, photos, url, onPhotos, onDrop, choices, other, form, finish, state }) {
  const [at, setAt] = useState(() => { const n = byRoom(items).findIndex(([, l]) => l.some((it) => !it.condition)); return Math.max(0, items.some((it) => it.condition) && n < 0 ? byRoom(items).length : n); });
  const [open, setOpen] = useState({}); // lines whose note is open
  const [busy, setBusy] = useState(null); // the area whose pictures are on their way
  const [error, setError] = useState('');
  const [extra, setExtra] = useState('');
  const [newRoom, setNewRoom] = useState('');
  const top = useRef(null);
  const [good, ok] = [choices[0], (it) => (good === 'done' ? it.condition === 'done' : !!it.condition)];

  const rooms = byRoom(items);
  const here = Math.min(at, rooms.length);
  const [room, lines] = rooms[here] || [null, []];
  const left = items.filter((it) => !ok(it)).length;
  const go = (n) => { setAt(n); setExtra(''); setError(''); requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })); };
  const set = (area, patch) => onItems(items.map((it) => (it.area === area ? { ...it, ...patch } : it)));
  const fill = (r) => onItems(items.map((it) => ((r === null || roomOf(it.area) === r) && (!it.condition || it.condition === 'pending') ? { ...it, condition: good } : it)));
  const send = async (area, files) => {
    setBusy(area); setError('');
    try { await onPhotos(area, await Promise.all(files.map((f) => smaller(f)))); } catch (e) { setError(e.message); }
    setBusy(null);
  };
  const drop = async (p) => { if (!confirm('Remove this picture?')) return; setError(''); try { await onDrop(p); } catch (e) { setError(e.message); } };
  const shots = (area) => photos.filter((p) => p.area === area);
  const addLine = () => {
    const area = room ? `${room}${SEP}${extra.trim()}` : extra.trim();
    if (!extra.trim()) return;
    if (items.some((it) => it.area.toLowerCase() === area.toLowerCase())) return setError(`${extra.trim()} is already on the list.`);
    const last = items.findLastIndex((it) => roomOf(it.area) === room);
    onItems([...items.slice(0, last + 1), { area, condition: '', note: '' }, ...items.slice(last + 1)]);
    setExtra(''); setError('');
  };
  const addRoom = (name, its) => {
    const r = name.trim().replace(/·/g, '-');
    if (!r || rooms.some(([x]) => x.toLowerCase() === r.toLowerCase())) return setNewRoom('');
    onItems([...items, ...(its || ['Walls and ceiling', 'Floor', 'Doors and windows', 'Lights, outlets']).map((l) => ({ area: `${r}${SEP}${l}`, condition: '', note: '' }))]);
    setNewRoom(''); go(rooms.length);
  };
  const more = (form || []).filter((f) => !rooms.some(([r]) => r === f.room));

  const tab = (n, name, done, total) => (
    <button key={n} type="button" onClick={() => go(n)} aria-current={here === n ? 'step' : undefined}
      className={`flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-left text-xs lg:w-full lg:rounded-xl lg:px-3 lg:py-2 lg:text-sm ${here === n ? 'border-p1 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:text-txt'}`}>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {total !== undefined && (done === total ? <Check size={14} className="shrink-0 text-ok" /> : <span className="shrink-0 text-[11px] text-mute">{done}/{total}</span>)}
    </button>
  );

  return (
    <div ref={top} className="scroll-mt-4 gap-5 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div className="lg:sticky lg:top-2 lg:self-start">
        <div className="mb-3">
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <p className="font-medium">{items.length - left} of {items.length} {good === 'done' ? 'done' : 'marked'}</p>
            {state && <p className={`text-xs ${['saving', 'saved'].includes(state) ? 'text-mute' : 'text-bad'}`}>{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : `Not saved yet: ${state}`}</p>}
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-stroke/60"><div className="h-full rounded-full bg-gradient-to-r from-p1 to-p2 transition-[width]" style={{ width: `${items.length ? ((items.length - left) / items.length) * 100 : 0}%` }} /></div>
        </div>
        <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1 lg:flex-col lg:overflow-visible">
          {rooms.map(([r, l], n) => tab(n, r || 'The unit', l.filter(ok).length, l.length))}
          {tab(rooms.length, 'Finish')}
        </div>
      </div>

      <div className="min-w-0 space-y-3">
        {room === null ? (
          <>
            {left > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
                <p className="min-w-0 flex-1 basis-full sm:basis-0">{left === 1 ? '1 line is not marked yet.' : `${left} lines are not marked yet.`}</p>
                <button type="button" onClick={() => go(rooms.findIndex(([, l]) => l.some((it) => !ok(it))))} className={GHOST}>Show me</button>
                <button type="button" onClick={() => fill(null)} className={GHOST}><Check size={13} /> Everything else is {good}</button>
              </div>
            )}
            {finish(left)}
            {form?.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-dashed border-stroke p-3.5">
                <p className="text-xs text-mute">A room that is not on the list</p>
                <div className="flex flex-wrap gap-1.5">{more.map((f) => <button key={f.room} type="button" onClick={() => addRoom(f.room, f.lines)} className={GHOST}><Plus size={13} /> {f.room}</button>)}</div>
                <div className="flex gap-2">
                  <input value={newRoom} onChange={(e) => setNewRoom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRoom(newRoom); } }} maxLength={30} placeholder="Another room, e.g. Office" aria-label="Another room" className={FIELD} />
                  <button type="button" onClick={() => addRoom(newRoom)} className={`${GHOST} shrink-0`}>Add</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 flex-1 text-lg font-medium">{room || 'The unit'}</h2>
              {room && <Snap area={room} count={shots(room).length} label="Room pictures" busy={busy === room} onFiles={send} />}
            </div>
            {room && <Thumbs photos={shots(room)} url={url} onDrop={drop} />}
            {room && other && <Thumbs photos={other.photos.filter((p) => p.area === room)} url={other.url} small />}
            {lines.some((it) => !ok(it)) && (
              <button type="button" onClick={() => fill(room)} className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm font-medium text-ok">
                <Check size={16} /> {lines.some(ok) ? `The rest here is ${good}` : good === 'done' ? 'All of it is done' : 'Everything here is good'}
              </button>
            )}
            <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke bg-surface">
              {lines.map((it) => {
                const was = other?.items.find((o) => o.area === it.area);
                const noted = open[it.area] || it.note || ['fair', 'damaged'].includes(it.condition);
                return (
                  <li key={it.area} className="px-3.5 py-3">
                    <div className="flex items-center gap-2">
                      <p className="min-w-0 flex-1 text-sm font-medium">{lineOf(it.area)}</p>
                      {!noted && <button type="button" onClick={() => setOpen({ ...open, [it.area]: true })} aria-label={`Write a note on ${lineOf(it.area)}`} title="Write a note" className="grid size-8 shrink-0 place-items-center rounded-full text-mute hover:text-txt"><MessageSquarePlus size={15} /></button>}
                      <Snap area={it.area} count={shots(it.area).length} busy={busy === it.area} onFiles={send} />
                      {form !== undefined && <button type="button" onClick={() => onItems(items.filter((x) => x.area !== it.area))} aria-label={`Take ${lineOf(it.area)} off the list`} title="Take off the list" className="hidden size-7 shrink-0 place-items-center rounded-full text-mute/60 hover:text-bad sm:grid"><X size={14} /></button>}
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      {choices.map((c) => (
                        <button key={c} type="button" onClick={() => set(it.area, { condition: c })} aria-pressed={it.condition === c}
                          className={`flex-1 rounded-full border px-1 py-2 text-xs font-medium transition active:scale-95 ${TINT[c][it.condition === c ? 1 : 0]} ${it.condition && it.condition !== c ? 'opacity-50' : ''}`}>{RATES[c][0]}</button>
                      ))}
                    </div>
                    {was && <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-mute">{other.name}: <Pill rate={was.condition} />{was.note && <span>{was.note}</span>}</p>}
                    {was && <Thumbs photos={other.photos.filter((p) => p.area === it.area)} url={other.url} small />}
                    {noted && <TalkBox rows={Math.min(5, Math.ceil((it.note || '').length / 34) || 1)} value={it.note || ''} onChange={(e) => set(it.area, { note: e.target.value.replace(/\s*\n\s*/g, ' ') })} maxLength={500} autoFocus={!!open[it.area] && !it.note} placeholder={good === 'done' ? 'What was done' : 'What you see'} aria-label={`Note on ${lineOf(it.area)}`} className={`${FIELD} mt-2`} />}
                    <Thumbs photos={shots(it.area)} url={url} onDrop={drop} />
                  </li>
                );
              })}
            </ul>
            {form !== undefined && (
              <div className="flex gap-2">
                <input value={extra} onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLine(); } }} maxLength={50} placeholder="Something else to look at" aria-label="Something else to look at" className={FIELD} />
                <button type="button" onClick={addLine} className={`${GHOST} shrink-0`}><Plus size={13} /> Add</button>
                {room && rooms.length > 1 && <button type="button" onClick={() => { if (confirm(`Take ${room} off this inspection?`)) onItems(items.filter((x) => roomOf(x.area) !== room)); }} className={`${GHOST} shrink-0 hover:text-bad`}><X size={13} /> Room</button>}
              </div>
            )}
          </>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        {(here > 0 || room !== null) && (
          <div className="flex items-center justify-between gap-3 pt-1">
            {here > 0 ? <button type="button" onClick={() => go(here - 1)} className="flex items-center gap-1 rounded-full border border-stroke px-4 py-2.5 text-sm hover:bg-white/5"><ChevronLeft size={16} /> Back</button> : <span />}
            {room !== null && <button type="button" onClick={() => go(here + 1)} className="flex items-center gap-1 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white">{here + 1 < rooms.length ? `Next: ${rooms[here + 1][0] || 'The unit'}` : 'Finish'} <ChevronRight size={16} /></button>}
          </div>
        )}
      </div>
    </div>
  );
}
