import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Clock, Gauge, History, Loader2, MapPin, MapPinPlus, Smartphone, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { usDate } from '../lib/usFormat';
import GetStaffApp from './GetStaffApp';
import StaffMap from './StaffMap';
import { ago, DayBar, DayKey, DOT, feet, long, lineOf, WasThere, WhereLine, whereWords } from './WhereLine';
import { clock } from './WorkOrders';

// Where the staff are, on a map: everybody now, or one person's day, with the line they moved along, how long they
// stayed at each place and its address, and whether they were at the property for each job (server/whereabouts.js). Where
// everybody is now is asked every four seconds while the map is looked at; what the day came to, every twenty.

const CARD = 'rounded-2xl border border-stroke bg-surface p-4';
const FIELD = 'w-full rounded-xl border border-stroke bg-transparent px-3 py-2 text-sm';
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hour = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const ROLE = { cleaner: 'Cleaner', maintenance: 'Maintenance' };
const RING = { property: 'border-ok text-ok', else: 'border-warn text-warn', move: 'border-p1 text-p1', closed: 'border-mute/50 text-mute', none: 'border-mute/50 text-mute', off: 'border-bad text-bad' };
const plusDay = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();

/** Where they were at a time: between two places, as far along as the time is. */
function whereAt(points, t) {
  const i = points.findIndex((p) => p.until >= t);
  if (i < 0) return points.at(-1);
  const [b, a] = [points[i], points[i - 1]];
  if (!a || t >= b.at || b.at - a.until > 300) return t >= b.at || !a ? b : a;
  const k = (t - a.until) / Math.max(1, b.at - a.until);
  return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k };
}

/** One person's day in words. */
function Day({ p, d, day, today, onDay, onClose, now, part, onPart, at, onAt }) {
  const strip = d?.parts.map((x) => ({ ...x, what: x.kind === 'move' ? 'move' : x.at_property ? 'property' : 'else' }));
  let n = 0;
  return (
    <section className={`${CARD} space-y-4`}>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-medium" translate="no">{p.name}</p>
        <button onClick={() => onDay(plusDay(day, -1))} aria-label="The day before" className="grid size-9 place-items-center rounded-full border border-stroke hover:bg-white/5"><ChevronLeft size={16} /></button>
        <span className="min-w-20 text-center text-sm">{day === today ? 'Today' : usDate(day)}</span>
        <button onClick={() => onDay(plusDay(day, 1))} disabled={day >= today} aria-label="The day after" className="grid size-9 place-items-center rounded-full border border-stroke hover:bg-white/5 disabled:opacity-30"><ChevronRight size={16} /></button>
        <button onClick={onClose} aria-label="Everybody" title="Everybody" className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10"><X size={16} /></button>
      </div>
      {!d ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : !d.points.length && !d.jobs.length ? <p className="text-sm text-mute">Nothing was saved on this day.</p> : <>
        {strip.length > 0 && <div className="space-y-2">
          <DayBar parts={strip} from={d.from} now={day === today ? now : 0} tall />
          <DayKey />
          {d.at_property > 0 && <p className="text-sm">At a property: <span className="font-medium">{long(d.at_property)}</span></p>}
        </div>}
        {d.points.length > 1 && <div>
          <p className="flex items-center gap-1.5 text-sm font-medium"><History size={15} className="text-p1" /> Go back in time</p>
          <input type="range" dir="ltr" min={d.points[0].at} max={d.points.at(-1).until} step={15} value={at ?? d.points.at(-1).until} onChange={(e) => onAt(Number(e.target.value))} aria-label="Time of the day" className="mt-2 w-full accent-[var(--color-p1)]" />
          <p className="flex items-center justify-between text-xs text-mute"><span>{at ? <span className="text-sm font-semibold text-txt">{clock(at)}</span> : 'Slide to see where they were at any minute.'}</span>{at && <button onClick={() => onAt(null)} className="rounded-full px-2 py-1 text-p3 hover:underline">{day === today ? 'Back to now' : 'Close'}</button>}</p>
        </div>}
        {d.jobs.length > 0 && <div>
          <p className="text-sm font-medium">Jobs</p>
          <ul className="mt-1 divide-y divide-stroke/60">{d.jobs.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm">
              <span className="min-w-0 flex-1">{[j.category || 'Repair', j.unit_no ? `Unit ${j.unit_no}` : j.area].filter(Boolean).join(' · ')}
                <span className="block text-xs text-mute">{[j.started_at && `started ${clock(j.started_at)}`, j.finished_at && `done ${clock(j.finished_at)}`, j.started_at && j.finished_at && j.finished_at > j.started_at && `took ${long(j.finished_at - j.started_at)}`].filter(Boolean).join(' · ')}</span></span>
              <WasThere was={j} />
            </li>))}</ul>
        </div>}
        {d.parts.length > 0 && <div>
          <p className="text-sm font-medium">Where they were</p>
          <ol className="mt-1">{d.parts.map((x, i) => { const on = part === x; return (x.kind === 'stay' ? (n += 1, (
            <li key={i}><button onClick={() => onPart(on ? null : x)} aria-pressed={on} className={`-mx-2 flex w-[calc(100%+1rem)] gap-3 rounded-xl px-2 py-2 text-left text-sm hover:bg-white/5 ${on ? 'bg-p1/10' : ''}`}>
              <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white ${x.at_property ? 'bg-ok' : 'bg-warn'}`}>{n}</span>
              <span className="min-w-0 flex-1">
                <span className="flex justify-between gap-x-3"><span className="min-w-0 font-medium" translate="no">{x.place || lineOf(x) || 'Another place'}</span><span className="shrink-0 font-medium">{long(x.to - x.from)}</span></span>
                {!x.place && x.shop && <span className="block text-xs text-mute">Next to <span translate="no">{x.shop}</span></span>}
                <span className="block text-xs text-mute">{clock(x.from)} to {clock(x.to)}{x.unseen > 0 && ` · Riley was closed for ${long(x.unseen)} of it`}</span>
                {x.felt > 300 && <span className="block text-xs text-mute">Phone moving {long(x.moved)}, still {long(Math.max(60, x.felt - x.moved))}</span>}
              </span>
            </button></li>)) : (
            <li key={i}><button onClick={() => onPart(on ? null : x)} aria-pressed={on} className={`-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-1.5 text-left text-xs text-mute hover:bg-white/5 ${on ? 'bg-p1/10' : ''}`}><span className="grid w-6 shrink-0 place-items-center"><span className="h-5 border-l-[3px] border-dotted border-p1" /></span>
              <span>{x.miles > 0 ? `On the way, ${long(x.to - x.from)}, ${x.miles} miles` : `On the way, ${long(x.to - x.from)}`}{x.unseen > 0 && ', Riley was closed'}</span></button></li>)); })}</ol>
        </div>}
      </>}
    </section>
  );
}

const LIVE = 3000;
export default function Where({ start = null }) {
  const [d, setD] = useState(null);
  const [live, setLive] = useState(null); // where each is at this moment, newer than d
  const [who, setWho] = useState(start);
  const [day, setDay] = useState(null); // none: today
  const [one, setOne] = useState(null);
  const [part, setPart] = useState(null); // the stay or the way of that day being looked at
  const [at, setAt] = useState(null); // the time gone back to
  const [spot, setSpot] = useState(null); // a place being put on the map: { building_id, name, radius, lat, lng }
  const [error, setError] = useState('');
  const today = new Date().toLocaleDateString('en-CA');
  const on = day || today;
  const load = () => api.get('/leasing/crew/where').then((r) => { setD(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => {
    const seen = () => document.visibilityState === 'visible';
    const now = () => seen() && api.get('/leasing/crew/where/live').then(setLive).catch(() => {}); // no signal: the next one
    load(); now();
    const [a, b] = [setInterval(() => seen() && load(), 20_000), setInterval(now, LIVE)];
    return () => { clearInterval(a); clearInterval(b); };
  }, []);
  useEffect(() => {
    setOne(null); setPart(null); setAt(null);
    if (!who) return undefined;
    let gone = false;
    const look = () => api.get(`/leasing/crew/where/${who}?day=${on}`).then((r) => { if (!gone) setOne({ ...r, live: on === today }); }).catch((e) => setError(e.message));
    look();
    const t = on === today ? setInterval(look, 20_000) : null;
    return () => { gone = true; clearInterval(t); };
  }, [who, on]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { setError(''); try { await api.post('/leasing/crew/where/spot', spot); setSpot(null); await load(); } catch (e) { setError(e.message); } };
  const flip = async () => {
    if (d.on && !confirm('Turn the location off for everybody? Nothing more is saved until you turn it on again.')) return;
    try { await api.post('/leasing/crew/where/switch', { on: !d.on }); await load(); } catch (e) { setError(e.message); }
  };
  const times = async (k, h) => { setError(''); try { await api.post('/leasing/crew/where/switch', { [k]: Number(h) }); await load(); } catch (e) { setError(e.message); } };
  const now = Math.max(d?.now || 0, live?.now || 0);
  const people = useMemo(() => (d?.people || []).map((p) => { const l = live?.people.find((x) => x.id === p.id); const q = l && (l.at || 0) >= (p.at || 0) ? { ...p, ...l } : p; return { ...q, tone: whereWords(q, now)[1] }; }), [d, live]); // eslint-disable-line react-hooks/exhaustive-deps
  const spots = useMemo(() => (spot?.lat ? [...(d?.spots || []).filter((s) => !(s.building_id === spot.building_id && s.name === spot.name.trim())), { ...spot, id: 0, name: '', property: spot.name || 'Here' }] : d?.spots || []), [d?.spots, spot]);
  if (!d) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" />;
  const p = people.find((x) => x.id === who);
  const left = d.properties.filter((b) => !d.spots.some((s) => !s.name && s.property === b.name));
  const pick = (id) => { setWho(id); setDay(null); };
  const SIZE = spot?.name ? [15, 150] : [50, 800];
  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-bad">{error}</p>}
      {!d.on && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-sm">The location is switched off by the admin. Nothing is saved.</p>}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="space-y-3 xl:sticky xl:top-0">
          <StaffMap className="h-[58dvh] min-h-80 w-full xl:h-[calc(100dvh-12.5rem)]" people={people} spots={spots} chosen={who} day={one} part={part} then={at && one?.points.length ? whereAt(one.points, at) : null} picking={!!spot}
            onPick={(x) => setSpot((s) => ({ ...s, ...x }))} onPerson={pick} onPart={(x) => { setAt(null); setPart((was) => (was === x ? null : x)); }} />
          {spot && (
            <div className={`${CARD} space-y-3`}>
              <p className="text-sm">{spot.lat ? 'Is the green circle right? Tap another place to move it, or slide to make it bigger or smaller. Then press Save.' : 'Move the map and tap the middle of the property. Satellite shows the roofs.'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <select value={spot.building_id} onChange={(e) => setSpot({ ...spot, building_id: Number(e.target.value) })} className={FIELD} aria-label="Property">{d.properties.map((b) => <option key={b.building_id} value={b.building_id}>{b.name}</option>)}</select>
                <input value={spot.name} onChange={(e) => setSpot({ ...spot, name: e.target.value, radius: !!e.target.value === !!spot.name ? spot.radius : e.target.value ? 30 : 200 })} maxLength={60} placeholder="Office, Laundry room… (empty: the property)" className={FIELD} />
              </div>
              <label className="flex items-center gap-3 text-sm"><span className="shrink-0">Size</span><input type="range" dir="ltr" min={SIZE[0]} max={SIZE[1]} step={5} value={spot.radius} onChange={(e) => setSpot({ ...spot, radius: Number(e.target.value) })} className="min-w-0 flex-1 accent-[var(--color-p1)]" /><span className="w-20 shrink-0 text-right tabular-nums text-mute">{`${feet(spot.radius * 2)} ft`}</span></label>
              <div className="flex gap-2"><button onClick={save} disabled={!spot.lat} className="rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Save</button><button onClick={() => setSpot(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button></div>
            </div>
          )}
        </div>
        <div className="space-y-3">
          {p ? <>
            <div className={`${CARD} space-y-2`}><Who p={p} now={now} /></div>
            <Day p={p} d={one} day={on} today={today} onDay={setDay} onClose={() => { setWho(null); setDay(null); }} now={now} part={part} onPart={(x) => { setAt(null); setPart(x); }} at={at} onAt={(t) => { setPart(null); setAt(t); }} />
          </> : people.length ? <div className="divide-y divide-stroke overflow-hidden rounded-2xl border border-stroke bg-surface">{people.map((x) => (
            <button key={x.id} onClick={() => pick(x.id)} className="block w-full space-y-2 p-4 text-left hover:bg-white/5">
              <Who p={x} now={now} />
              <DayBar parts={x.today.strip} from={x.today.from} now={now} />
              {(x.today.at_property > 0 || x.today.jobs > 0) && <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
                {x.today.at_property > 0 && <span>{long(x.today.at_property)} at a property today</span>}
                {x.today.felt > 600 && <span>phone moving {long(x.today.moved)} of {long(x.today.felt)}</span>}
                {x.today.jobs > 0 && <span>{x.today.jobs === 1 ? '1 job today' : `${x.today.jobs} jobs today`}</span>}
                {x.today.not_there > 0 && <span className="text-bad">{x.today.not_there === 1 ? '1 job not done at the property' : `${x.today.not_there} jobs not done at the property`}</span>}
              </span>}
            </button>))}</div> : <p className={`${CARD} text-sm text-mute`}>Nobody to show yet.</p>}
          {!p && <DayKey />}
          {!spot && canDo('add') && d.properties.length > 0 && (
            <button onClick={() => { const b = left[0] || d.properties[0]; const was = d.spots.find((s) => !s.name && s.property === b.name); setWho(null); setSpot({ building_id: was?.building_id || b.building_id, name: '', radius: was?.radius || 200, ...(was ? { lat: was.lat, lng: was.lng } : {}) }); }} className="flex items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-xs hover:bg-white/5"><MapPinPlus size={14} /> {left.length ? `Put ${left[0].name} on the map` : 'Move a property or add its office'}</button>
          )}
        </div>
      </div>
      <details className="group" open={!d.on}>
        <summary className={`${CARD} flex cursor-pointer list-none items-center gap-3 text-sm font-medium`}><MapPin size={18} className="text-p1" /> <span className="flex-1">Location settings and the phone app</span> <ChevronDown size={16} className="text-mute transition group-open:rotate-180" /></summary>
        <div className="mt-3 space-y-3">
          {d.may_switch && (
            <button onClick={flip} role="switch" aria-checked={d.on} className={`${CARD} flex w-full items-center gap-3 text-left`}>
              <MapPin size={18} className={d.on ? 'text-ok' : 'text-mute'} />
              <span className="min-w-0 flex-1 text-sm"><span className="block font-medium">Location required for all staff</span><span className="block text-xs text-mute">They cannot use Riley until it is on. Admins and tenants are never asked.</span></span>
              <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${d.on ? 'bg-ok' : 'bg-white/20'}`}><span className={`absolute top-0.5 size-5 rounded-full bg-white transition-all ${d.on ? 'left-[22px]' : 'left-0.5'}`} /></span>
            </button>
          )}
          {d.may_switch && d.on && (
            <div className={`${CARD} space-y-2`}>
              <p className="flex items-center gap-2 text-sm font-medium"><Clock size={16} className="text-p1" /> Working hours</p>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <select value={d.hours[0]} onChange={(e) => times('from', e.target.value)} className={`${FIELD} !w-auto`} aria-label="From">{HOURS.map((h) => <option key={h} value={h}>{hour(h)}</option>)}</select>
                <span>to</span>
                <select value={d.hours[1]} onChange={(e) => times('to', e.target.value)} className={`${FIELD} !w-auto`} aria-label="Until">{HOURS.map((h) => <option key={h} value={h}>{hour(h)}</option>)}</select>
              </div>
              <p className="text-xs text-mute">With the app closed, a phone is followed only in these hours, or while they are on a job they started. The same hour twice means day and night.</p>
            </div>
          )}
          <p className={`${CARD} text-xs text-mute`}>Outside, a phone knows where it is to about 15 to 30 feet; inside a building to about 50 to 150. The pale circle around a person shows how exact it is right now. In a browser a phone says nothing while Riley is closed or the screen is locked. With the app installed it goes on. A phone left on a table counts as still, even while they work.</p>
          <GetStaffApp />
          <a href="/phone.html" target="_blank" rel="noreferrer" className={`${CARD} flex items-center gap-3 text-left hover:bg-white/5`}>
            <Smartphone size={18} className="text-p1" />
            <span className="min-w-0 flex-1 text-sm"><span className="block font-medium">The phone app for staff</span><span className="block text-xs text-mute">For Android and iPhone. Send them this page: <span translate="no">jnrpro.co/phone.html</span></span></span>
          </a>
        </div>
      </details>
    </div>
  );
}

/** A person in the list: who, where now, and how fresh and how exact that is. */
function Who({ p, now }) {
  const role = ROLE[p.job] || (p.properties.length ? 'Property manager' : 'Office');
  return (
    <span className="flex items-start gap-3">
      <span className={`relative grid size-11 shrink-0 place-items-center rounded-full border-2 text-sm font-bold ${RING[p.tone]}`}>{initials(p.name)}<span className={`absolute -bottom-0.5 -right-0.5 size-3.5 rounded-full border-2 border-surface ${DOT[p.tone]} ${p.live ? 'animate-pulse' : ''}`} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2"><span className="truncate text-sm font-semibold" translate="no">{p.name}</span>{p.at && <span className={`shrink-0 text-xs ${p.live ? 'text-ok' : 'text-mute'}`}>{ago(p, now)}</span>}</span>
        <WhereLine p={p} now={now} />
        <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-mute">
          <span>{[role, ...p.properties].join(' · ')}</span>
          {p.live && p.accuracy > 0 && <span className="flex items-center gap-1"><Gauge size={11} /> {`exact to ${feet(p.accuracy)} ft`}</span>}
          {!p.app && p.state && <span className="flex items-center gap-1"><Smartphone size={11} /> No app yet: seen only while Riley is open</span>}
        </span>
      </span>
    </span>
  );
}
