import TalkBox from './TalkBox';
import { useEffect, useState, useRef } from 'react';
import { ArrowDown, Ban, BellRing, Bug, Camera, Check, CheckCheck, ChevronLeft, ChevronRight, DoorClosed, Droplets, Ellipsis, Equal, Flag, Flame, Navigation, Refrigerator, Snowflake, Sparkles, Zap, Loader2, MessageSquarePlus, Package, Paperclip, Pencil, Play, Plus, RotateCcw, Search, Trash2, Undo2, UserRound, Wrench, X } from 'lucide-react';
import { canDo, isCleaner, isCrew } from '../lib/actions';
import GetStaffApp from './GetStaffApp';
import { NotifyBanner } from './Notifications';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { askFor } from '../lib/picked';
import { language, written } from '../lib/say';
import Meaning from './Meaning';
import { smaller } from '../lib/inspection';
import { usDate as fmt } from '../lib/usFormat';
import Page from './Page';
import Select from './Select';
import PlacePick from './PlacePick';
import DateField from './DateField';

// Work orders: a repair to a unit, from the report to the fix. Raised on a unit, it links
// itself to the tenant living there (the server works that out: server/workOrders.js), and
// everything done to it is kept in its timeline. The same page is the whole list (from the
// menu), or one unit's, one lease's or one tenant's (`scope`). Repairs are under the AMC, so
// there is no cost anywhere.
//
// Cleaning is a work order too, for the property's cleaner, in a unit or in a place that is no
// unit (the office, the laundry room): photos before, clean, photos after.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const OUTLINE = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5';
const GHOST = 'flex items-center gap-1.5 rounded-full border border-stroke/70 px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt';
const ROUND = 'grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10';
const CHIP = (on) => `rounded-full px-3 py-1.5 text-sm ${on ? 'bg-p1/20 text-p1' : 'text-mute hover:text-txt'}`;
const CARD = 'rounded-2xl border border-stroke bg-surface p-4';

export const WO_STATUS = {
  open: ['Open', 'bg-warn/15 text-warn'], assigned: ['Assigned', 'bg-p3/15 text-p3'], in_progress: ['In progress', 'bg-p1/15 text-p1'],
  done: ['Done', 'bg-ok/15 text-ok'], closed: ['Closed', 'bg-white/10 text-mute'], cancelled: ['Cancelled', 'bg-white/10 text-mute'],
  accepted: ['Accepted', 'bg-p3/15 text-p3'], coming: ['On the way', 'bg-p2/15 text-p2'], // given to a maintenance person or a cleaner, before the work starts (stage)
};
const COMING = [10, 15, 20, 30, 45, 60]; // "on my way, there in…" (server/workOrders.js)
export const clock = (seconds) => new Date(Number(seconds) * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// A chime, and a buzz on Android, while a job waits for the maintenance person to accept it. A browser plays sound
// only after the page was touched once; the notices on the phone ring regardless (server/workOrders.js ringCrew).
let sound = null;
function chime() {
  if (document.hidden) return;
  navigator.vibrate?.([400, 150, 400]);
  try {
    sound ||= new (window.AudioContext || window.webkitAudioContext)();
    if (sound.state === 'suspended') sound.resume().catch(() => {});
    const t = sound.currentTime;
    [880, 1175, 880, 1175].forEach((f, i) => {
      const o = sound.createOscillator(); const g = sound.createGain();
      o.frequency.value = f; o.connect(g); g.connect(sound.destination);
      const s = t + i * 0.22;
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.5, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.2);
      o.start(s); o.stop(s + 0.21);
    });
  } catch { /* no sound here: the banner is still there */ }
}
const waitingFor = (w) => !!w.assigned_user_id && !w.accepted_at && ['open', 'assigned'].includes(w.status);
// How pressing: [value, label, picture, colour, what it means].
const PRIORITY = [
  ['low', 'Low', ArrowDown, 'from-slate-400 to-slate-600', 'It can wait'], ['normal', 'Normal', Equal, 'from-sky-400 to-blue-500', 'In the usual time'],
  ['urgent', 'Urgent', Flame, 'from-rose-400 to-red-500', 'Needs somebody today'],
];
const FILTERS = [['active', 'Active'], ['open', 'Open'], ['assigned', 'Assigned'], ['in_progress', 'In progress'], ['done', 'Done'], ['closed', 'Closed'], ['cancelled', 'Cancelled'], ['', 'All']];
// The usual kinds of repair, a tap each, with the picture and colour of each. "Other" opens a box to type one.
const CATEGORIES = [
  ['AC', Snowflake, 'from-sky-400 to-blue-500'], ['Plumbing', Droplets, 'from-cyan-400 to-teal-500'], ['Electrical', Zap, 'from-amber-400 to-orange-500'],
  ['Appliance', Refrigerator, 'from-violet-400 to-purple-500'], ['Pest control', Bug, 'from-lime-400 to-green-600'], ['Cleaning', Sparkles, 'from-fuchsia-400 to-pink-500'],
];
const cleans = (category) => /clean/i.test(category || ''); // the cleaner's kind of work (isCleaning in server/workOrders.js)
const TYPE_CHIP = (on) => `flex items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-4 text-sm transition ${on ? 'border-p1 bg-p1/15 font-medium text-txt' : 'border-stroke text-txt/80 hover:border-p1/50 hover:bg-white/5'}`;
const DISC = 'grid size-7 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white';
const LIVE = ['open', 'assigned', 'in_progress'];
const STEPS = ['The problem', 'The work']; // the form, a step at a time: what is wrong first, then who fixes it and when
const BATCH = 10; // files the server takes in one go
export const fileUrl = (f) => `/api/leasing/work-orders/files/${f.id}/file`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const when = (seconds) => new Date(Number(seconds) * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

const Label = ({ text, need, children, wide }) => (
  <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
    <span className="mb-1 block text-xs text-txt/80">{text}{need && <span className="text-p2"> *</span>}</span>
    {children}
  </label>
);

/** A titled part of the form's second step, with its picture; `hint` sits beside the title. */
const Part = ({ icon: Ico, title, hint, children }) => (
  <section className="border-t border-stroke/60 pt-5 first:border-0 first:pt-0">
    <h2 className="mb-3 flex items-center gap-2 text-sm font-medium">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-p1/15 text-p1"><Ico size={14} /></span>
      {title}{hint && <span className="font-normal text-mute">· {hint}</span>}
    </h2>
    {children}
  </section>
);

export const Pill = ({ w }) => (
  <span className="flex flex-wrap items-center gap-1">
    <span className={`rounded-full px-2 py-0.5 text-[11px] ${WO_STATUS[w.stage || w.status][1]}`}>{WO_STATUS[w.stage || w.status][0]}</span>
    {w.priority === 'urgent' && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad">Urgent</span>}
    {w.overdue && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad">Overdue</span>}
    {w.from_portal && <span className="rounded-full bg-p2/15 px-2 py-0.5 text-[11px] text-p2">{w.status === 'open' ? 'New from the tenant' : 'From the tenant'}</span>}
  </span>
);

/** Send picked files a batch at a time; what is left is handed back if one fails, to try again. */
async function sendFiles(id, picked, onLeft) {
  let left = picked;
  while (left.length) {
    const form = new FormData();
    left.slice(0, BATCH).forEach((f) => form.append('files', f));
    await api.upload(`/leasing/work-orders/${id}/files`, form);
    left = left.slice(BATCH);
    onLeft(left);
  }
}

/**
 * Who does it: one of the property's maintenance people or its cleaner, who is told on their phone and takes it from
 * there, or somebody else whose name is typed in (a vendor). Left empty on a new one, it goes by itself: a cleaning to
 * the cleaner, the rest to maintenance. `except`: who has it now.
 */
export function CrewPick({ unitId, buildingId, value, onChange, fresh, cleaning, except }) {
  const [crew, setCrew] = useState([]);
  const [typing, setTyping] = useState(() => !!value.assigned_to && !value.assigned_user_id);
  useEffect(() => {
    const q = unitId ? `unit_id=${unitId}` : buildingId ? `building_id=${buildingId}` : '';
    if (!q) { setCrew([]); return; }
    api.get(`/leasing/work-orders/crew?${q}`).then(setCrew).catch(() => setCrew([]));
  }, [unitId, buildingId]);
  const freest = (job) => crew.filter((c) => c.job === job).sort((a, b) => a.open_jobs - b.open_jobs || a.id - b.id)[0];
  const next = (cleaning && freest('cleaner')) || freest('maintenance'); // who it goes to by itself
  const listed = crew.filter((c) => c.id !== except).sort((a, b) => (b.job === (cleaning ? 'cleaner' : 'maintenance')) - (a.job === (cleaning ? 'cleaner' : 'maintenance'))); // whose work it is first
  const pick = (e) => {
    const k = e.target.value;
    if (k === 'other') { setTyping(true); onChange({ assigned_user_id: '', assigned_to: '' }); return; }
    setTyping(false);
    const c = crew.find((x) => String(x.id) === k);
    onChange({ assigned_user_id: c ? c.id : '', assigned_to: c ? c.name : '' });
  };
  return (
    <div className="space-y-2">
      <Select value={typing ? 'other' : String(value.assigned_user_id || '')} onChange={pick} aria-label={cleaning ? 'Who cleans it' : 'Who fixes it'} className={FIELD}
        placeholder={fresh && next ? `${next.name}, picked for you` : 'Nobody yet'}
        options={[...listed.map((c) => ({ value: String(c.id), label: [c.name, c.job === 'cleaner' ? 'cleaner' : 'maintenance', c.open_jobs > 0 && `${c.open_jobs} open`].filter(Boolean).join(' · ') })), { value: 'other', label: 'Somebody else: type a name' }]} />
      {typing && <input autoFocus value={value.assigned_to || ''} onChange={(e) => onChange({ assigned_user_id: '', assigned_to: e.target.value })} maxLength={120} placeholder="The technician or the vendor" className={FIELD} />}
      {!typing && (value.assigned_user_id || (fresh && next)) && (
        <span className="block text-xs text-mute">{value.assigned_user_id ? 'They' : `Left like this, it goes to ${next.name}, who`} get{value.assigned_user_id ? '' : 's'} a notice on their phone.{!cleaning && ' The tenant hears when it is taken and when maintenance is on the way.'}</span>
      )}
    </div>
  );
}

/** A new work order, or one being changed. The unit, or the place that is no unit, is chosen once: a repair does not move. `preset`: the unit, or the type, it starts with. */
export function WorkOrderForm({ start, preset, onDone, onCancel }) {
  const cleaner = isCleaner(); // they report what they found broken, and maintenance gets it
  const [v, setV] = useState({ unit_id: preset?.unit_id || '', area: '', building_id: '', category: preset?.category || '', priority: 'normal', detail: '', reported_by: '', reported_on: today(), assigned_to: '', assigned_user_id: '', scheduled_on: '', ...start });
  const [units, setUnits] = useState([]);
  const [areas, setAreas] = useState([]); // each property's office, laundry room and other places that are no unit
  const [elsewhere, setElsewhere] = useState(false); // a place typed in
  const [link, setLink] = useState(null); // whose unit it is on the reported day
  const [id, setId] = useState(start?.id || null); // set once a new one is saved, so a failed upload is tried again on the same one
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (f) => (e) => setV({ ...v, [f]: e.target.value });
  const [step, setStep] = useState(0); // which of STEPS is on screen
  const kinds = CATEGORIES.filter(([c]) => !cleaner || !cleans(c));
  const cleaning = cleans(v.category);
  const placed = !!v.unit_id || (!!v.building_id && !!String(v.area || '').trim());
  const [other, setOther] = useState(() => !!start?.category && !CATEGORIES.some(([c]) => c === start.category)); // a type of their own, typed in
  const ready = placed && !!String(v.detail || '').trim(); // the problem is said, so the second step can be opened
  const next = (e) => { e.preventDefault(); if (!placed) { setError('Choose where it is.'); return; } setError(''); setStep(1); };
  useEffect(() => {
    api.get('/leasing/work-orders/units').then(setUnits).catch((e) => setError(e.message));
    api.get('/leasing/work-orders/areas').then(setAreas).catch(() => {});
  }, []);
  // The places that are no unit come first in the list: there are few, and the units can be searched.
  const many = areas.length > 1;
  const places = [
    ...areas.flatMap((h) => h.areas.map((a) => ({ value: `a${h.building_id}:${a}`, label: many ? `${a} · ${h.name}` : a }))),
    ...areas.map((h) => ({ value: `o${h.building_id}`, label: many ? `Another place: type it · ${h.name}` : 'Another place: type it' })),
    ...units.map((u) => ({ value: `u${u.id}`, label: `Unit ${u.unit_no} · ${u.building}` })),
  ];
  const where = v.unit_id ? `u${v.unit_id}` : elsewhere ? `o${v.building_id}` : v.area ? `a${v.building_id}:${v.area}` : '';
  const goTo = (e) => {
    const k = String(e.target.value); const [b, ...a] = k.slice(1).split(':');
    setElsewhere(k[0] === 'o');
    setV({ ...v, assigned_to: '', assigned_user_id: '', ...(k[0] === 'u' ? { unit_id: Number(b), area: '', building_id: '' } : { unit_id: '', building_id: Number(b) || '', area: a.join(':') }) });
  };
  useEffect(() => {
    if (!v.unit_id) { setLink(null); return; }
    api.get(`/leasing/work-orders/link?unit_id=${v.unit_id}&on=${v.reported_on || ''}`).then(setLink).catch(() => setLink(null));
  }, [v.unit_id, v.reported_on]);

  const save = async (e) => {
    e.preventDefault();
    if (!placed) { setError('Choose where it is.'); return; }
    setBusy(true); setError('');
    // A maintenance person picked is sent as their account; a name typed in as a name, which on a change takes the account off.
    const who = v.assigned_user_id ? { assigned_user_id: Number(v.assigned_user_id) } : { assigned_to: v.assigned_to, ...(id ? { assigned_user_id: '' } : {}) };
    const body = { ...(v.unit_id ? { unit_id: v.unit_id } : { area: v.area, building_id: v.building_id }), category: v.category, priority: v.priority, detail: v.detail, reported_by: v.reported_by, reported_on: v.reported_on, ...who, scheduled_on: v.scheduled_on };
    try {
      const saved = await (id ? api.put(`/leasing/work-orders/${id}`, body) : api.post('/leasing/work-orders', body));
      setId(saved.id);
      await sendFiles(saved.id, picked, setPicked);
      onDone(saved);
    } catch (err) { setError(err.message); setBusy(false); }
  };

  return (
    <form onSubmit={step === 0 ? next : save} className="w-full">
      <div className="flex flex-col gap-5 rounded-2xl border border-stroke p-4 md:p-5">
        <ol className="flex items-center gap-2 border-b border-stroke/60 pb-4">
          {(cleaning ? ['The cleaning', 'Who and when'] : STEPS).map((name, i) => (
            <li key={name} className={`flex min-w-0 items-center gap-2 ${i < STEPS.length - 1 ? 'flex-1' : ''}`}>
              <button type="button" disabled={i > 0 && !ready} onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined} title={name}
                className="flex min-w-0 items-center gap-2 rounded-full disabled:cursor-not-allowed disabled:opacity-60">
                <span className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-medium ${step === i ? 'bg-gradient-to-br from-p1 to-p2 text-white' : i < step ? 'bg-p1/15 text-p1' : 'border border-stroke text-mute'}`}>
                  {i < step ? <Check size={14} /> : i + 1}
                </span>
                <span className={`truncate text-sm ${step === i ? 'font-medium' : 'text-mute'}`}>{name}</span>
              </button>
              {i < STEPS.length - 1 && <span className="h-px min-w-3 flex-1 bg-stroke" />}
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Label text="Where" need wide>
              {id && !v.unit_id ? <p className={FIELD}>{v.area}</p> : <Select value={where} onChange={goTo} disabled={!!id} placeholder="A unit, the office, the laundry room…" aria-label="Where" className={FIELD} options={places} />}
              {!id && elsewhere && <input autoFocus value={v.area} onChange={set('area')} maxLength={60} placeholder="Pool, gym, hallway of building 2…" aria-label="The place" className={`${FIELD} mt-2`} />}
              {v.unit_id && link && !cleaning && <span className="mt-1 block text-xs text-mute">{link.tenant ? `For ${link.tenant} (${link.ref}), who has the unit on that day.` : 'The unit is vacant on that day: this work order will have no tenant.'}</span>}
            </Label>
            <div className="sm:col-span-2">
              <span className="mb-1.5 block text-xs text-txt/80">Type</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Type">
                {kinds.map(([c, Ico, tint]) => (
                  <button key={c} type="button" aria-pressed={!other && v.category === c} onClick={() => { setOther(false); setV({ ...v, category: v.category === c ? '' : c }); }} className={TYPE_CHIP(!other && v.category === c)}>
                    <span className={`${DISC} ${tint}`}><Ico size={14} /></span>{c}
                  </button>
                ))}
                <button type="button" aria-pressed={other} onClick={() => { setOther(!other); setV({ ...v, category: '' }); }} className={TYPE_CHIP(other)}>
                  <span className={`${DISC} from-slate-400 to-slate-600`}><Ellipsis size={14} /></span>Other
                </button>
              </div>
              {other && <input autoFocus value={v.category || ''} onChange={set('category')} maxLength={60} placeholder="Say what kind: Door, Window, Paint…" aria-label="Another type" className={`${FIELD} mt-2 max-w-md`} />}
            </div>
            <Label text={cleaning ? 'What has to be cleaned' : 'What is wrong'} need wide>
              <TalkBox value={v.detail || ''} onChange={set('detail')} required rows={4} maxLength={2000} className={`${FIELD} resize-none`} />
            </Label>
            <div className="sm:col-span-2">
              <span className="mb-1 block text-xs text-txt/80">Photos and files</span>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stroke px-3.5 py-2.5 text-sm text-mute hover:bg-white/5">
                <Paperclip size={15} className="shrink-0" /> <span>Add photos, videos or files (as many as you need)</span>
                <input type="file" multiple accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx" className="hidden" onChange={(e) => { setPicked([...picked, ...e.target.files]); e.target.value = ''; }} />
              </label>
              {picked.length > 0 && (
                <ul className="mt-2 divide-y divide-stroke/60 rounded-xl border border-stroke text-sm">
                  {picked.map((f, n) => (
                    <li key={`${f.name}-${n}`} className="flex items-center gap-2 py-1.5 pl-3.5 pr-1.5">
                      <Paperclip size={14} className="shrink-0 text-mute" />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <button type="button" onClick={() => setPicked(picked.filter((_, i) => i !== n))} aria-label={`Take off ${f.name}`} title="Take off" className={`${ROUND} hover:text-txt`}><X size={15} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-5">
            <Part icon={Flag} title="How urgent is it?">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Priority">
                {PRIORITY.map(([k, l, Ico, tint, hint]) => (
                  <button key={k} type="button" aria-pressed={v.priority === k} title={hint} onClick={() => setV({ ...v, priority: k })} className={TYPE_CHIP(v.priority === k)}>
                    <span className={`${DISC} ${tint}`}><Ico size={14} /></span>{l}
                  </button>
                ))}
              </div>
              {v.priority === 'urgent' && <p className="mt-2 text-xs text-mute">The building’s staff and the master are notified at once.</p>}
            </Part>
            {cleaner ? <p className="border-t border-stroke/60 pt-5 text-sm text-mute">It goes to maintenance, and the office gets a notice.</p> : <>
            <Part icon={UserRound} title={cleaning ? 'Who asked for it?' : 'Who reported it?'}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Label text="Reported by"><input value={v.reported_by || ''} onChange={set('reported_by')} maxLength={120} placeholder="The tenant, the watchman…" className={FIELD} /></Label>
                <Label text="Reported on" need><DateField value={v.reported_on || ''} onChange={set('reported_on')} required className={FIELD} /></Label>
              </div>
            </Part>
            <Part icon={cleaning ? Sparkles : Wrench} title={cleaning ? 'Who cleans it, and when?' : 'Who fixes it, and when?'} hint="can be filled in later">
              <div className="grid gap-3 sm:grid-cols-2">
                <div><span className="mb-1 block text-xs text-txt/80">Assigned to</span><CrewPick unitId={v.unit_id} buildingId={v.building_id} value={v} fresh={!id} cleaning={cleaning} onChange={(x) => setV({ ...v, ...x })} /></div>
                <Label text="Scheduled for"><DateField value={v.scheduled_on || ''} onChange={set('scheduled_on')} className={FIELD} /></Label>
              </div>
            </Part>
            </>}
          </div>
        )}

        {error && <p className="text-sm text-bad">{error}</p>}
        <div className="flex items-center justify-between gap-2 border-t border-stroke/60 pt-4">
          {step === 0
            ? <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
            : <button type="button" onClick={() => setStep(0)} className="flex items-center gap-1 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5"><ChevronLeft size={16} /> Back</button>}
          {step === 0
            ? <button className={PRIMARY}>Next <ChevronRight size={16} /></button>
            : <button disabled={busy} className={PRIMARY}>{busy ? 'Saving…' : 'Save'}</button>}
        </div>
      </div>
      {!cleaner && !cleaning && <p className="mt-3 text-xs text-mute">Nothing is charged. The tenant sees the repair and how it goes in their portal.</p>}
    </form>
  );
}

/** Photos taken before the work, or after it. `w` is a job still going when they can be added: from the camera, or several from the phone. */
export function Moment({ w, files, moment, onChange, title }) {
  const [busy, setBusy] = useState(0); // how many are being sent
  const [error, setError] = useState('');
  const its = files.filter((f) => f.moment === moment);
  const add = async (e) => {
    const picked = [...e.target.files]; e.target.value = '';
    if (!picked.length) return;
    setBusy(picked.length); setError('');
    try {
      const form = new FormData();
      form.append('moment', moment);
      for (const f of await Promise.all(picked.slice(0, BATCH).map((x) => smaller(x)))) form.append('files', f);
      await api.upload(`/leasing/work-orders/${w.id}/files`, form);
      await onChange();
    } catch (err) { setError(err.message); }
    setBusy(0);
  };
  const drop = async (f) => { setError(''); try { await api.del(`/leasing/work-orders/files/${f.id}`); await onChange(); } catch (err) { setError(err.message); } };
  return (
    <div>
      {title && <p className="text-sm font-medium">{title}{its.length > 0 && <span className="text-mute"> · {its.length}</span>}</p>}
      {(its.length > 0 || busy > 0) && (
        <div className="mt-2 flex flex-wrap gap-2.5">
          {its.map((f) => (
            <span key={f.id} className="relative">
              <a href={fileUrl(f)} target="_blank" rel="noreferrer"><img src={fileUrl(f)} alt={moment === 'before' ? 'Before' : 'After'} loading="lazy" className="size-20 rounded-xl border border-stroke object-cover" /></a>
              {w && <button type="button" onClick={() => drop(f)} aria-label="Remove picture" className="absolute -right-2 -top-2 grid size-7 place-items-center rounded-full bg-bad text-white"><X size={14} /></button>}
            </span>
          ))}
          {busy > 0 && <span className="grid size-20 place-items-center rounded-xl border border-dashed border-stroke text-mute"><Loader2 size={18} className="animate-spin" /></span>}
        </div>
      )}
      {w && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className={`flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl px-3 py-3 text-sm font-medium ${its.length ? 'border border-stroke' : 'bg-gradient-to-br from-p1 to-p2 text-white'}`}><Camera size={18} /> {its.length ? 'One more photo' : 'Take a photo'}
            <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy > 0} onChange={add} />
          </label>
          <label className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-stroke px-3 py-3 text-sm font-medium"><Paperclip size={17} /> From the phone
            <input type="file" accept="image/*" multiple className="sr-only" disabled={busy > 0} onChange={add} />
          </label>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-bad">{error}</p>}
    </div>
  );
}

/** A cleaner's steps on a job they took: photos before, clean, photos after. One step on the screen at a time. */
function CleanerSteps({ w, put, post, load, onStill }) {
  const [note, setNote] = useState('');
  const going = w.status === 'in_progress';
  const at = going ? (w.after_photos ? 3 : 2) : w.before_photos ? 1 : 0;
  const BIG = 'flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-br from-p1 to-p2 px-4 py-3 text-base font-medium text-white disabled:opacity-40';
  return (
    <div className="mt-4 space-y-4">
      <ol className="flex gap-1.5 text-center text-[11px]">
        {['Before photos', 'Clean', 'After photos', 'Done'].map((s, n) => (
          <li key={s} className="min-w-0 flex-1">
            <span className={`block h-1.5 rounded-full ${n < at ? 'bg-ok' : n === at ? 'bg-p1' : 'bg-white/15'}`} />
            <span className={`mt-1 block truncate ${n === at ? 'font-medium text-txt' : 'text-mute'}`}>{s}</span>
          </li>
        ))}
      </ol>
      {!going ? <>
        <div className="rounded-2xl border border-stroke p-3.5">
          <p className="flex items-center gap-2 text-sm font-medium"><Navigation size={15} className="text-p2" /> {w.coming_at ? `On the way since ${clock(w.coming_at)}. Running late? Tap again:` : 'Not there yet? Tell the office when you will be there:'}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {COMING.map((m) => <button key={m} onClick={() => post('coming', { minutes: m })} aria-pressed={!!w.coming_at && w.coming_minutes === m}
              className={`rounded-full border px-3.5 py-1.5 text-sm ${w.coming_at && w.coming_minutes === m ? 'border-p2 bg-p2/15 text-p2' : 'border-stroke hover:bg-white/5'}`}>{m} min</button>)}
          </div>
        </div>
        <div className="rounded-2xl border border-stroke p-3.5">
          <Moment w={w} files={w.files} moment="before" onChange={load} title="1. Photos before you clean" />
          {!w.before_photos && <p className="mt-2 text-xs text-mute">Take a few: each room, the kitchen and the bathroom, as you find them.</p>}
        </div>
        <button onClick={() => put({ status: 'in_progress' })} disabled={!w.before_photos} className={BIG}><Play size={18} /> Start cleaning</button>
        {onStill && <div>
          <button onClick={onStill} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-stroke px-4 py-3 text-base font-medium hover:bg-white/5"><DoorClosed size={18} /> The guest is still here</button>
          <p className="mt-1.5 text-xs text-mute">Knock first. If they are still in it, tap this and do not go in: the office is told, and you get the job again when they are out.</p>
        </div>}
      </> : <>
        <div className="rounded-2xl border border-stroke p-3.5">
          <Moment w={w} files={w.files} moment="after" onChange={load} title="2. Photos after you cleaned" />
          {!w.after_photos && <p className="mt-2 text-xs text-mute">The same places as before, now clean.</p>}
        </div>
        <TalkBox value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="Anything the office should know? (optional)" className={`${FIELD} resize-none text-sm`} />
        <button onClick={() => put({ status: 'done', resolution: note })} disabled={!w.after_photos} className={BIG}><Check size={18} /> It is clean</button>
      </>}
    </div>
  );
}

/** A maintenance person's own buttons on a job of theirs, big enough for a phone: take it, on the way, start, photos, done. */
function CrewSteps({ w, act, put, onFinish, onGone, attach, load }) {
  const post = (path, body) => act(() => api.post(`/leasing/work-orders/${w.id}/${path}`, body));
  const BIG = 'flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl px-4 py-3 text-base font-medium';
  const MAIN = `${BIG} bg-gradient-to-br from-p1 to-p2 text-white`;
  if (!LIVE.includes(w.status)) return null;
  if (!w.mine) return <p className="mt-4 text-sm text-mute">You reported this. {w.assigned_to ? `${w.assigned_to} has it now.` : 'The office gives it to somebody.'}</p>;
  if (w.status !== 'in_progress' && !w.accepted_at) {
    return (
      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={() => post('accept')} className={MAIN}><Check size={18} /> Accept job</button>
        <button onClick={() => { const why = prompt('Why can you not take it? (optional)'); if (why !== null) act(async () => { await api.post(`/leasing/work-orders/${w.id}/decline`, { why }); onGone(); }); }}
          className={`${BIG} whitespace-nowrap border border-stroke`}><X size={18} /> Can’t take it</button>
      </div>
    );
  }
  // An Airbnb guest who has not left yet: the job goes back, and comes again when they are out.
  const still = w.cleaning && w.reported_by === 'Airbnb' && (() => { if (confirm('Is the guest still there? This job goes away, and comes back when they are out.')) act(async () => { await api.post(`/leasing/work-orders/${w.id}/still`); onGone(); }); });
  if (w.cleaning && isCleaner()) return <CleanerSteps w={w} put={put} post={post} load={load} onStill={still || null} />;
  if (w.status !== 'in_progress') {
    return (
      <div className="mt-4 space-y-3">
        <div className="rounded-2xl border border-stroke p-3">
          <p className="flex items-center gap-2 text-sm font-medium"><Navigation size={15} className="text-p2" />
            {w.coming_at ? `On the way since ${clock(w.coming_at)}. Running late? Tap again:` : 'On my way, there in about:'}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {COMING.map((m) => <button key={m} onClick={() => post('coming', { minutes: m })} aria-pressed={!!w.coming_at && w.coming_minutes === m}
              className={`rounded-full border px-4 py-2 text-sm ${w.coming_at && w.coming_minutes === m ? 'border-p2 bg-p2/15 text-p2' : 'border-stroke hover:bg-white/5'}`}>{m} min</button>)}
          </div>
          <p className="mt-2 text-xs text-mute">{w.tenant ? `The office gets a notice that you are coming, and so does ${w.tenant} if they use the tenant app or get our texts.` : 'The office gets a notice that you are coming.'}</p>
        </div>
        <button onClick={() => put({ status: 'in_progress' })} className={`${MAIN} w-full`}><Play size={18} /> Start work</button>
      </div>
    );
  }
  return (
    <div className="mt-4 grid gap-2 sm:grid-cols-2">
      <label className={`${BIG} cursor-pointer border border-stroke`}><Camera size={18} /> Take a photo
        <input type="file" accept="image/*" capture="environment" className="hidden" onChange={attach} />
      </label>
      <button onClick={onFinish} className={MAIN}><Check size={18} /> Mark done</button>
      <p className="text-xs text-mute sm:col-span-2">More photos under Photos and files, and a note in History: what you found, what you used.</p>
    </div>
  );
}

/** The photo, name, number and count of one thing a job needs. */
const MATERIAL = {
  asked: ['Asked for', 'bg-warn/15 text-warn'], ordered: ['Ordered', 'bg-p3/15 text-p3'], ready: ['Ready to pick up', 'bg-ok/15 text-ok'],
  no: ['Not getting it', 'bg-bad/15 text-bad'], cancelled: ['No longer needed', 'bg-white/10 text-mute'],
};
function MaterialLine({ m, said, lang, children }) {
  const src = `/api/leasing/work-orders/materials/${m.id}/file`;
  return (
    <div className="flex items-start gap-3">
      {m.has_photo
        ? <a href={src} target="_blank" rel="noreferrer" className="shrink-0"><img src={src} alt={m.name} loading="lazy" className="size-14 rounded-xl border border-stroke object-cover" /></a>
        : <span className="grid size-14 shrink-0 place-items-center rounded-xl border border-stroke text-mute"><Package size={20} /></span>}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-medium">{m.qty} × {m.name}</span>
          <span className={`rounded-full px-2 py-0.5 text-[11px] ${MATERIAL[m.status][1]}`}>{MATERIAL[m.status][0]}</span>
        </p>
        <Meaning text={said?.name} lang={lang} className="!mt-0 !text-xs" />
        {m.model_no && <p className="text-xs text-txt/80">Number {m.model_no}</p>}
        {m.note && <p className="text-xs text-txt/80">{m.note}</p>}
        <Meaning text={said?.note} lang={lang} className="!mt-0 !text-xs" />
        <p className="text-xs text-mute">{m.asked_by_name ? `${m.asked_by_name} · ` : ''}{when(m.created_at)}</p>
        {m.answer && <p className="mt-1 text-xs">{m.answered_by_name ? `${m.answered_by_name}: ` : ''}{m.answer}</p>}
        <Meaning text={said?.answer} lang={lang} className="!mt-0 !text-xs" />
        {children}
      </div>
    </div>
  );
}

/** The office's answer to a request: ordered, ready to pick up, or not getting it, with a word about it when wanted. */
function MaterialAnswer({ m, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const say = async (status) => {
    const answer = prompt({ ordered: 'Ordered. When does it come? (optional)', ready: 'Where can they pick it up? (optional)', no: 'Why not? They will read this. (optional)' }[status]);
    if (answer === null) return;
    setBusy(true); setError('');
    try { await onDone(await api.post(`/leasing/work-orders/materials/${m.id}`, { status, answer })); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  if (m.status === 'cancelled' || m.status === 'no') return null;
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {m.status === 'asked' && <button disabled={busy} onClick={() => say('ordered')} className={GHOST}><Check size={13} /> Ordered</button>}
        {m.status !== 'ready' && <button disabled={busy} onClick={() => say('ready')} className={GHOST}><Package size={13} /> Ready to pick up</button>}
        {m.status === 'asked' && <button disabled={busy} onClick={() => say('no')} className={`${GHOST} hover:text-bad`}><X size={13} /> Not getting it</button>}
      </div>
      {error && <p className="mt-1 text-xs text-bad">{error}</p>}
    </>
  );
}

/** What a job needs. The maintenance person asks: a photo, the name, how many and the number on the part; the office answers. */
function Materials({ w, crew, onChange }) {
  const BLANK = { name: '', qty: '1', model_no: '', note: '' };
  const [v, setV] = useState(null); // the form, while it is open
  const [photo, setPhoto] = useState(null);
  const [shown, setShown] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!photo) { setShown(''); return; } const u = URL.createObjectURL(photo); setShown(u); return () => URL.revokeObjectURL(u); }, [photo]);
  const live = LIVE.includes(w.status);
  if (!live && !w.materials?.length) return null;
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const pick = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) setPhoto(f); };
  const close = () => { setV(null); setPhoto(null); setError(''); };
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const form = new FormData();
      Object.entries(v).forEach(([k, x]) => form.append(k, x));
      if (photo) form.append('photo', photo);
      await onChange(await api.upload(`/leasing/work-orders/${w.id}/materials`, form));
      close();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const takeBack = async (m) => {
    if (!confirm(`You no longer need ${m.name}?`)) return;
    try { await onChange(await api.post(`/leasing/work-orders/materials/${m.id}`, { status: 'cancelled' })); } catch (err) { setError(err.message); }
  };
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Materials</p>
        {live && !v && canDo('add') && <button onClick={() => setV(BLANK)} className={crew ? OUTLINE : GHOST}><Plus size={14} /> {crew ? 'Ask for material' : 'Add'}</button>}
      </div>
      {!v && !w.materials?.length && <p className="mt-2 text-sm text-mute">{crew ? 'Missing a part? Ask here and the office gets a notice.' : 'Nothing asked for.'}</p>}
      {v && (
        <form onSubmit={send} className="mt-3 space-y-3">
          <div className="flex items-center gap-3">
            {shown && <img src={shown} alt="The photo you picked" className="size-20 shrink-0 rounded-xl border border-stroke object-cover" />}
            <div className="flex flex-1 flex-wrap gap-2">
              <label className={`${OUTLINE} cursor-pointer`}><Camera size={16} /> {photo ? 'Take again' : 'Take a photo'}
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
              </label>
              <label className={`${OUTLINE} cursor-pointer`}><Paperclip size={15} /> From the phone
                <input type="file" accept="image/*" className="hidden" onChange={pick} />
              </label>
            </div>
          </div>
          <Label text="What do you need?" need><input value={v.name} onChange={set('name')} required maxLength={120} placeholder="AC capacitor, kitchen faucet…" className={FIELD} /></Label>
          <div className="grid grid-cols-[6rem_1fr] gap-3">
            <Label text="How many" need><input type="number" inputMode="numeric" min={1} max={999} value={v.qty} onChange={set('qty')} required className={FIELD} /></Label>
            <Label text="Number on the part"><input value={v.model_no} onChange={set('model_no')} maxLength={80} placeholder="If it has one" className={FIELD} /></Label>
          </div>
          <Label text="Note"><input value={v.note} onChange={set('note')} maxLength={500} placeholder="Size, color, where to buy it…" className={FIELD} /></Label>
          {error && <p className="text-sm text-bad">{error}</p>}
          <div className="flex gap-2">
            <button disabled={busy} className={PRIMARY}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} {busy ? 'Sending…' : 'Send request'}</button>
            <button type="button" onClick={close} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
          </div>
        </form>
      )}
      {w.materials?.length > 0 && (
        <ul className="mt-3 space-y-3">
          {w.materials.map((m) => (
            <li key={m.id}>
              <MaterialLine m={m} said={w.said?.materials?.[m.id]} lang={w.said?.lang}>
                {live && (crew
                  ? m.status === 'asked' && <button onClick={() => takeBack(m)} className="mt-1 text-xs text-mute underline hover:text-txt">I no longer need it</button>
                  : <MaterialAnswer m={m} onDone={onChange} />)}
              </MaterialLine>
            </li>
          ))}
        </ul>
      )}
      {!v && error && <p className="mt-2 text-sm text-bad">{error}</p>}
    </div>
  );
}

/** The office's shopping list: what every job still going has asked for, on top of the work orders. */
function MaterialsWanted({ onOpen, stamp, onChange }) {
  const [rows, setRows] = useState([]);
  const [all, setAll] = useState(false);
  useEffect(() => { api.get('/leasing/work-orders/materials').then(setRows).catch(() => setRows([])); }, [stamp]);
  if (!rows.length) return null;
  const asked = rows.filter((m) => m.status === 'asked').length;
  return (
    <div className={`${CARD} ${asked ? 'border-warn/50' : ''}`}>
      <p className="flex items-center gap-2 text-sm font-medium"><Package size={16} className="text-warn" /> Materials needed{asked ? ` · ${asked} to answer` : ' · all ordered'}</p>
      <ul className="mt-3 space-y-3">
        {(all ? rows : rows.slice(0, 5)).map((m) => (
          <li key={m.id}>
            <MaterialLine m={m} said={m.said}>
              <button onClick={() => onOpen(m.work_order_id)} className="text-left text-xs text-p3 hover:underline">{m.ref} · {m.unit_no ? `Unit ${m.unit_no}` : m.area} · {m.building}</button>
              <MaterialAnswer m={m} onDone={onChange} />
            </MaterialLine>
          </li>
        ))}
      </ul>
      {rows.length > 5 && !all && <button onClick={() => setAll(true)} className={`${GHOST} mt-3`}>Show all {rows.length}</button>}
    </div>
  );
}

/** One work order: what it is, what can be done to it next, its materials, its files and its timeline. */
export function WorkOrderView({ id, onBack, onEdit }) {
  const [w, setW] = useState(null);
  const [error, setError] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [assign, setAssign] = useState(null); // who does it and the day, being filled in
  const [done, setDone] = useState({ resolution: '', done_on: today() });
  const [note, setNote] = useState('');
  const [giving, setGiving] = useState(null); // who it is handed to, being picked
  const [toTenant, setToTenant] = useState(''); // a message the tenant reads in their portal
  const load = () => api.get(`/leasing/work-orders/${id}?lang=${language()}`).then(setW).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [id]);
  // Something on it is being translated: look again shortly, a few times.
  const looks = useRef(0);
  useEffect(() => { if (!w?.said?.wait || looks.current > 5) return undefined; const t = setTimeout(() => { looks.current += 1; load(); }, 3000); return () => clearTimeout(t); }, [w]);
  const act = async (fn) => { setError(''); try { await fn(); setFinishing(false); setAssign(null); setGiving(null); await load(); } catch (e) { setError(e.message); } };
  const put = (body) => act(() => api.put(`/leasing/work-orders/${id}`, body));

  if (!w) return <Page title="Work order" onBack={onBack}>{error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />}</Page>;

  const live = LIVE.includes(w.status);
  const crew = isCrew(); // a maintenance person on a job of theirs: their own buttons
  const frozen = ['closed', 'cancelled'].includes(w.status); // its files are kept as they are
  // Where the maintenance person it was given to is with it, before the work starts.
  const crewState = w.assigned_user_id && ['open', 'assigned'].includes(w.status)
    ? (w.coming_at ? `on the way since ${clock(w.coming_at)}, about ${w.coming_minutes} min` : w.accepted_at ? `accepted ${when(w.accepted_at)}` : 'not accepted yet') : '';
  // Who does it and the day can be filled in by whoever may add one; changing them is an edit (server/actions.js).
  const toFill = live && (canDo('add') || canDo('edit')) && (!w.assigned_to || !w.scheduled_on);
  const mayMove = canDo('add') || canDo('edit'); // starting, finishing and closing one is for whoever may raise it
  const attach = (e) => { const files = [...e.target.files]; e.target.value = ''; act(() => sendFiles(w.id, files, () => {})); };
  const facts = [
    [w.unit_no ? 'Unit' : 'Where', `${w.unit_no ? `Unit ${w.unit_no}` : w.area} · ${w.building}`],
    w.unit_no && (w.tenant || !w.cleaning) && ['Tenant', w.tenant ? `${w.tenant}${w.lease_ref ? ` · ${w.lease_ref}` : ''}` : 'None: the unit was vacant'],
    ['Reported', [fmt(w.reported_on), w.reported_by && `by ${w.reported_by}`].filter(Boolean).join(' ')],
    ['Assigned to', w.assigned_to ? `${w.assigned_to}${w.assigned_job === 'cleaner' ? ' · cleaner' : w.assigned_user_id ? ' · maintenance' : ''}${crewState ? ` · ${crewState}` : ''}` : 'Nobody yet'],
    ['Scheduled for', w.scheduled_on ? fmt(w.scheduled_on) : 'Not scheduled'],
    w.done_on && ['Done', `${fmt(w.done_on)}${w.resolution ? `: ${w.resolution}` : ''}`, w.said?.resolution],
    w.cancel_reason && ['Cancelled', w.cancel_reason, w.said?.cancel_reason],
    ['Raised by', w.from_portal ? 'The tenant, in their portal' : w.raised_by || '—'],
  ].filter(Boolean);
  const plain = w.files.filter((f) => !f.moment); // the before and after photos have their own place
  // Sent back by the office and not finished since: what has to be done again is said on top.
  const again = live && [...w.events].reverse().find((e) => e.kind === 'sent_back' || (e.kind === 'status' && /→ Done/.test(e.detail)));

  return (
    <Page title={`${w.ref}${w.category ? ` · ${w.category}` : ''}`} onBack={onBack}
      action={canDo('edit') && !['closed', 'cancelled'].includes(w.status) && <button onClick={() => onEdit(w)} className={OUTLINE}><Pencil size={15} /> Edit</button>}>
      <div className="max-w-3xl space-y-4">
        <div className={CARD}>
          <Pill w={w} />
          {again?.kind === 'sent_back' && (
            <div className="mt-3 rounded-2xl border border-bad/40 bg-bad/10 px-3.5 py-3 text-sm">
              <p className="flex items-center gap-2 font-medium"><Undo2 size={15} className="text-bad" /> Sent back: do this again</p>
              <p className="mt-1 whitespace-pre-wrap">{again.detail}</p>
              <Meaning text={w.said?.events?.[again.id]} lang={w.said?.lang} />
            </div>
          )}
          <p className="mt-3 whitespace-pre-wrap text-sm" translate="no">{written(w.detail)}</p>
          <Meaning text={w.said?.detail} lang={w.said?.lang} />
          <dl className="mt-4 divide-y divide-stroke/60 border-t border-stroke text-sm">
            {facts.map(([k, val, meaning]) => (
              <div key={k} className="flex justify-between gap-4 py-2"><dt className="shrink-0 text-mute">{k}</dt><dd className="text-right">{val}<Meaning text={meaning} lang={w.said?.lang} className="justify-end" /></dd></div>
            ))}
          </dl>
          {error && <p className="mt-3 text-sm text-bad">{error}</p>}
          {assign ? (
            <form onSubmit={(e) => { e.preventDefault(); put(Object.fromEntries(Object.entries(assign).filter(([, x]) => String(x).trim()))); }} className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {!w.assigned_to && <div><span className="mb-1 block text-xs text-txt/80">{w.cleaning ? 'Who cleans it' : 'Who fixes it'}</span><CrewPick buildingId={w.building_id} cleaning={w.cleaning} value={assign} onChange={(x) => setAssign({ ...assign, ...x })} /></div>}
                {!w.scheduled_on && <Label text="The day they come"><DateField value={assign.scheduled_on || ''} onChange={(e) => setAssign({ ...assign, scheduled_on: e.target.value })} className={FIELD} /></Label>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button disabled={!String(assign.assigned_to || '').trim() && !assign.scheduled_on} className={PRIMARY}><Check size={15} /> Save</button>
                <button type="button" onClick={() => setAssign(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
              </div>
            </form>
          ) : finishing ? (
            <form onSubmit={(e) => { e.preventDefault(); put({ status: 'done', ...done }); }} className="mt-4 space-y-2">
              <TalkBox autoFocus required value={done.resolution} onChange={(e) => setDone({ ...done, resolution: e.target.value })} rows={3} maxLength={2000} placeholder="What was done" className={`${FIELD} resize-none text-sm`} />
              <div className="flex flex-wrap items-center gap-2">
                <DateField value={done.done_on} onChange={(e) => setDone({ ...done, done_on: e.target.value })} required className={`${FIELD} max-w-[12rem] py-2 text-sm`} />
                <button className={PRIMARY}><Check size={15} /> Mark done</button>
                <button type="button" onClick={() => setFinishing(false)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
              </div>
            </form>
          ) : giving ? (
            <form onSubmit={(e) => { e.preventDefault(); act(() => api.post(`/leasing/work-orders/${w.id}/give`, giving)); }} className="mt-4 space-y-3">
              <span className="mb-1 block text-xs text-txt/80">Give it to</span>
              <CrewPick buildingId={w.building_id} cleaning={w.cleaning} except={w.assigned_user_id} value={giving} onChange={setGiving} />
              <div className="flex flex-wrap items-center gap-2">
                <button disabled={!String(giving.assigned_to || '').trim()} className={PRIMARY}><Check size={15} /> Give it to them</button>
                <button type="button" onClick={() => setGiving(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
              </div>
            </form>
          ) : crew ? (
            <CrewSteps w={w} act={act} put={put} load={load} attach={attach} onFinish={() => setFinishing(true)} onGone={onBack} />
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {toFill && <button onClick={() => setAssign({})} className={w.assigned_to ? OUTLINE : PRIMARY}><UserRound size={15} /> {w.assigned_to ? 'Set the day' : 'Assign someone'}</button>}
              {mayMove && ['open', 'assigned'].includes(w.status) && <button onClick={() => put({ status: 'in_progress' })} className={OUTLINE}><Play size={15} /> Start work</button>}
              {mayMove && live && <button onClick={() => setFinishing(true)} className={PRIMARY}><Check size={15} /> Mark done</button>}
              {canDo('add') && live && w.assigned_user_id && <button onClick={() => act(async () => { const r = await api.post(`/leasing/work-orders/${w.id}/remind`); if (!r.rang) throw new Error(`${w.assigned_to} has notifications off, so nothing rang. Call them, and ask them to turn notifications on in JNRPro.`); })} className={OUTLINE} title="Their phone rings again"><BellRing size={15} /> Ring again</button>}
              {canDo('add') && live && w.assigned_to && <button onClick={() => setGiving({})} className={OUTLINE}><UserRound size={15} /> Give to somebody else</button>}
              {mayMove && w.status === 'done' && <button onClick={() => put({ status: 'closed' })} className={PRIMARY}><CheckCheck size={15} /> Close</button>}
              {canDo('add') && ['done', 'closed'].includes(w.status) && w.assigned_user_id && <button onClick={() => { const why = prompt('What has to be done again? They will read this.'); if (why?.trim()) act(() => api.post(`/leasing/work-orders/${w.id}/again`, { note: why })); }} className={OUTLINE}><Undo2 size={15} /> Not right: send back</button>}
              {canDo('edit') && !live && <button onClick={() => { const why = prompt('Why is it reopened? (optional)'); if (why !== null) put({ reopen: true, note: why }); }} className={OUTLINE}><RotateCcw size={15} /> Reopen</button>}
              {canDo('edit') && live && <button onClick={() => { const why = prompt('Why is this work order cancelled?'); if (why) put({ status: 'cancelled', cancel_reason: why }); }} className={`${GHOST} hover:text-bad`}><Ban size={14} /> Cancel work order</button>}
              {canDo('delete') && (w.status === 'open' ? !w.assigned_to : w.status === 'assigned' && !!w.assigned_user_id && !w.accepted_at) && (
                <button onClick={async () => { if (!confirm(`Delete ${w.ref}? It was raised by mistake.`)) return; try { await api.del(`/leasing/work-orders/${w.id}`); onBack(); } catch (e) { setError(e.message); } }} className={`${GHOST} hover:text-bad`}><Trash2 size={14} /> Delete</button>
              )}
            </div>
          )}
        </div>

        {(w.before_photos > 0 || w.after_photos > 0) && !(crew && live) && (
          <div className={`${CARD} grid gap-4 sm:grid-cols-2`}>
            {w.before_photos > 0 && <Moment files={w.files} moment="before" title="Before" />}
            {w.after_photos > 0 && <Moment files={w.files} moment="after" title="After" />}
          </div>
        )}
        {crew && live && w.status === 'in_progress' && w.before_photos > 0 && <div className={CARD}><Moment files={w.files} moment="before" title="Before" /></div>}

        {(plain.length > 0 || !(isCleaner() && w.mine)) && <div className={CARD}>
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Photos and files</p>
            {!frozen && (
              <label className={`${GHOST} cursor-pointer`}><Paperclip size={13} /> Add
                <input type="file" multiple accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx" className="hidden" onChange={attach} />
              </label>
            )}
          </div>
          {plain.length === 0 ? <p className="mt-2 text-sm text-mute">None yet.</p> : (
            <ul className="mt-2 divide-y divide-stroke/60 text-sm">
              {plain.map((f) => (
                <li key={f.id} className="flex items-center gap-2 py-1.5">
                  <Paperclip size={14} className="shrink-0 text-mute" />
                  <a href={fileUrl(f)} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-p3 hover:underline">{f.file_name}</a>
                  {canDo('delete') && !frozen && <button onClick={() => confirm(`Remove ${f.file_name}?`) && act(() => api.del(`/leasing/work-orders/files/${f.id}`))} aria-label={`Remove ${f.file_name}`} title="Remove" className={`${ROUND} hover:text-bad`}><Trash2 size={15} /></button>}
                </li>
              ))}
            </ul>
          )}
        </div>}

        {(!crew || w.mine) && <Materials w={w} crew={crew} onChange={load} />}

        {w.tenant_id && w.status !== 'cancelled' && (
          <div className={CARD}>
            <p className="text-sm font-medium">Message to {w.tenant}</p>
            <p className="text-xs text-mute">They read it in their tenant portal, under this repair. Notes below stay in the office.</p>
            <form onSubmit={(e) => { e.preventDefault(); act(async () => { await api.post(`/leasing/work-orders/${w.id}/tenant-message`, { message: toTenant }); setToTenant(''); }); }} className="mt-2 flex gap-2">
              <input value={toTenant} onChange={(e) => setToTenant(e.target.value)} maxLength={1000} placeholder="The plumber comes Friday morning…" className={`${FIELD} min-w-0 flex-1 py-2 text-sm`} />
              <button disabled={!toTenant.trim()} className={OUTLINE}><MessageSquarePlus size={15} /> Send</button>
            </form>
          </div>
        )}

        <div className={CARD}>
          <p className="text-sm font-medium">History</p>
          <form onSubmit={(e) => { e.preventDefault(); act(async () => { await api.post(`/leasing/work-orders/${w.id}/notes`, { note }); setNote(''); }); }} className="mt-2 flex gap-2">
            <TalkBox as="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder={crew ? 'Add a note: what you found, what you used…' : 'Add a note: tenant not home, coming back Thursday…'} wrap="min-w-0 flex-1" className={`${FIELD} py-2 text-sm`} />
            <button disabled={!note.trim()} className={OUTLINE}><MessageSquarePlus size={15} /> Add</button>
          </form>
          <ol className="mt-3 space-y-3 border-l border-stroke pl-4">
            {w.events.map((e) => (
              <li key={e.id} className="relative">
                <span className={`absolute -left-[21px] top-1.5 size-2 rounded-full ${e.kind === 'tenant_message' ? 'bg-warn' : e.kind === 'office_message' ? 'bg-ok' : e.kind === 'sent_back' ? 'bg-bad' : 'bg-p1'}`} />
                {e.kind === 'sent_back' && <p className="text-[11px] font-medium uppercase tracking-wide text-bad">Sent back</p>}
                {e.kind === 'tenant_message' && <p className="text-[11px] font-medium uppercase tracking-wide text-warn">The tenant wrote</p>}
                {e.kind === 'office_message' && <p className="text-[11px] font-medium uppercase tracking-wide text-ok">Sent to the tenant</p>}
                <p className="whitespace-pre-wrap text-sm" translate="no">{written(e.detail)}</p>
                <Meaning text={w.said?.events?.[e.id]} lang={w.said?.lang} className="!mt-0.5" />
                <p className="text-xs text-mute">{when(e.created_at)}{e.who ? ` · ${e.who}` : e.kind === 'tenant_message' ? ` · ${w.tenant}` : ''}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Page>
  );
}

export default function WorkOrders({ scope, title: named = 'Work orders', preset = null, openId = null, startNew = false, onBack }) {
  const crew = isCrew(); // a maintenance person: the list is their own jobs
  const title = crew && !scope ? 'My jobs' : named;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState(scope ? '' : crew ? 'todo' : 'active'); // one unit's or one tenant's list is its whole record
  const [place, setPlace] = useState(''); // a whole property, or one building of it
  const spots = useSpots();
  const [urgent, setUrgent] = useState(false);
  const [overdue, setOverdue] = useState(false);
  const [fromTenant, setFromTenant] = useState(false);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(openId); // the id being looked at
  const [form, setForm] = useState(startNew ? {} : null); // {} for a new one, or the work order being changed
  const [sent, setSent] = useState(null); // what a cleaner just reported, so they see that it went

  const load = () => {
    const p = new URLSearchParams({ status, ...(scope || askFor(place)), lang: language() });
    if (urgent) p.set('priority', 'urgent');
    if (overdue) p.set('overdue', 'true');
    if (fromTenant) p.set('from_tenant', 'true');
    if (q.trim()) p.set('q', q.trim());
    return api.get(`/leasing/work-orders?${p}`).then(setData).catch((e) => setError(e.message));
  };
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [status, place, urgent, overdue, fromTenant, q]);
  // A maintenance person's list keeps itself fresh, so a new job shows without reloading, and chimes while one waits for them.
  useEffect(() => { if (!crew || scope) return; const t = setInterval(load, 30_000); return () => clearInterval(t); }, [crew, status, place, urgent, q]);
  const waiting = crew ? (data?.work_orders || []).filter(waitingFor).sort((a, b) => (b.priority === 'urgent') - (a.priority === 'urgent') || a.id - b.id) : []; // urgent first, then the oldest
  useEffect(() => { if (!waiting.length) return; chime(); const t = setInterval(chime, 20_000); return () => clearInterval(t); }, [waiting.length]);

  if (form) {
    const back = () => { setForm(null); load(); };
    return (
      <Page title={form.id ? `Edit ${form.ref}` : isCleaner() ? 'Report something broken' : 'New work order'} onBack={back}>
        <WorkOrderForm start={form.id ? form : null} preset={preset} onCancel={back} onDone={(saved) => { setForm(null); if (isCleaner() && !saved.cleaning) setSent(saved); else setOpen(saved.id); load(); }} />
      </Page>
    );
  }
  if (open) return <WorkOrderView id={open} onBack={() => { setOpen(null); load(); }} onEdit={setForm} />;

  const rows = data?.work_orders;
  return (
    <Page title={title} onBack={onBack} action={canDo('add') && <button onClick={() => { setSent(null); setForm({}); }} className={isCleaner() ? OUTLINE : PRIMARY}>{isCleaner() ? <Wrench size={15} /> : <Plus size={16} />} {isCleaner() ? 'Report something broken' : 'New work order'}</button>}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[12rem] flex-1">
            <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search reference, unit, tenant, words" aria-label="Search work orders" className={`${FIELD} pl-10`} />
          </div>
          {!scope && <PlacePick value={place} onChange={(e) => setPlace(e.target.value)} spots={spots} className={FIELD} wrap="w-full sm:w-64" />}
        </div>
        {crew && <NotifyBanner jobs />}
        {crew && <GetStaffApp />}
        {sent && <p className="flex items-center gap-2 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3 text-sm"><Check size={16} className="shrink-0 text-ok" /> {sent.assigned_to ? `Sent to ${sent.assigned_to}, and the office knows.` : 'Sent. The office gives it to somebody.'}</p>}
        {waiting.length > 0 && (
          <button onClick={() => setOpen(waiting[0].id)} className="flex w-full animate-pulse items-center gap-3 rounded-2xl border border-bad/40 bg-bad/15 p-3.5 text-left">
            <BellRing size={22} className="shrink-0 text-bad" />
            <span className="text-sm"><b>{waiting.length === 1 ? 'A new job is waiting for you.' : `${waiting.length} new jobs are waiting for you.`}</b> Tap here, then press Accept. It keeps ringing until you do.</span>
          </button>
        )}
        {!crew && !scope && <MaterialsWanted onOpen={setOpen} stamp={data} onChange={load} />}
        <div className="flex flex-wrap gap-1">
          {(crew ? [['todo', 'To do'], ['done', 'Done'], ['', 'All']] : FILTERS).map(([k, l]) => <button key={k} onClick={() => setStatus(k)} aria-pressed={status === k} className={CHIP(status === k)}>{l}</button>)}
          <span className="mx-1 w-px self-stretch bg-stroke" />
          <button onClick={() => setUrgent(!urgent)} aria-pressed={urgent} className={CHIP(urgent)}>Urgent</button>
          {!crew && <button onClick={() => setOverdue(!overdue)} aria-pressed={overdue} className={CHIP(overdue)}>Overdue</button>}
          {!crew && <button onClick={() => setFromTenant(!fromTenant)} aria-pressed={fromTenant} title="Sent by the tenant from their portal" className={CHIP(fromTenant)}>From tenants</button>}
        </div>
        {error && <p className="text-sm text-bad">{error}</p>}
        {!rows ? !error && <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />
          : rows.length === 0 ? <p className="py-3 text-sm text-mute">{crew ? 'No jobs for you right now. A new one comes to your phone.' : 'No work orders here.'}</p> : (
            <ul className="space-y-3">
              {rows.map((w) => (
                <li key={w.id}>
                  <button onClick={() => setOpen(w.id)} className={`${CARD} flex w-full items-start gap-3 text-left hover:border-p1/50`}>
                    <span className={`grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white ${w.cleaning ? 'from-fuchsia-400 to-pink-500' : 'from-sky-400 to-blue-500'}`}>{w.cleaning ? <Sparkles size={16} /> : <Wrench size={16} />}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-medium">{crew ? [w.category || 'Repair', w.unit_no ? `Unit ${w.unit_no}` : w.area].filter(Boolean).join(' · ') : `${w.ref}${w.category ? ` · ${w.category}` : ''}`}</span>
                        <Pill w={w} />
                        {w.materials_asked > 0 && <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">Needs material</span>}
                      </span>
                      <span className="mt-0.5 block text-xs text-mute">{[crew ? w.ref : w.unit_no ? `Unit ${w.unit_no}` : w.area, w.building, w.tenant || (w.unit_no && !w.cleaning && 'Vacant'), `reported ${fmt(w.reported_on)}`].filter(Boolean).join(' · ')}</span>
                      <span className="mt-1.5 block truncate text-sm text-txt/80" translate="no">{written(w.detail)}</span>
                      <Meaning text={w.said?.detail} lang={w.said?.lang} one className="!mt-0.5" />
                      <span className="mt-1 block text-xs text-mute">{[!crew && (w.assigned_to ? `Assigned to ${w.assigned_to}` : 'Nobody assigned'), w.scheduled_on && `scheduled ${fmt(w.scheduled_on)}`, w.done_on && `done ${fmt(w.done_on)}`].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
    </Page>
  );
}
