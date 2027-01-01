import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ChevronLeft, ChevronRight, Clock, Loader2, MapPin, MapPinPlus, Smartphone, Sparkles, UserRound, Wrench, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { usDate } from '../lib/usFormat';
import GetStaffApp from './GetStaffApp';
import { DayBar, DayKey, DOT, long, WasThere, WhereLine, whereWords } from './WhereLine';
import { clock } from './WorkOrders';

// Where the staff are, on a map: everybody now, or one person's day, with the line they moved along, how long they
// stayed at each place, and whether they were at the property for each job (server/whereabouts.js). It reads itself again
// every quarter of a minute. The map's pictures come from OpenStreetMap.

const CARD = 'rounded-2xl border border-stroke bg-surface p-4';
const FIELD = 'w-full rounded-xl border border-stroke bg-transparent px-3 py-2 text-sm';
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hour = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const ROLE = { cleaner: ['Cleaner', Sparkles], maintenance: ['Maintenance', Wrench] };
const COLOR = { property: '#10b981', else: '#f59e0b', closed: '#94a3b8', none: '#94a3b8', off: '#ef4444' };
const plusDay = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
/** Something drawn on the map, as an element: a name is never put in as HTML. */
const el = (css, words) => { const d = document.createElement('div'); d.style.cssText = css; d.textContent = words; return d; };
const pin = (color, words, size) => L.divIcon({ className: '', iconSize: [size, size], iconAnchor: [size / 2, size / 2],
  html: el(`width:${size}px;height:${size}px;border-radius:999px;background:${color};color:#fff;display:grid;place-items:center;font:600 ${size > 30 ? 13 : 11}px system-ui;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.45);box-sizing:border-box`, words) });

function Map({ people, spots, day, picking, onPick, onPerson, now }) {
  const box = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const framed = useRef(''); // what it was last moved to: a refresh does not move the map under somebody's finger
  const hand = useRef({});
  hand.current = { picking, onPick, onPerson };
  useEffect(() => {
    const m = L.map(box.current, { zoomControl: true, attributionControl: true }).setView([30.14, -94.41], 11);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>' }).addTo(m);
    m.on('click', (e) => { if (hand.current.picking) hand.current.onPick({ lat: e.latlng.lat, lng: e.latlng.lng }); });
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    framed.current = ''; // a new map has not been moved anywhere yet
    const size = new ResizeObserver(() => m.invalidateSize());
    size.observe(box.current);
    return () => { size.disconnect(); m.remove(); };
  }, []);
  useEffect(() => {
    const m = map.current; const g = layer.current;
    g.clearLayers();
    for (const s of spots) L.circle([s.lat, s.lng], { radius: s.radius, color: '#10b981', weight: 2, fillOpacity: 0.1, interactive: false }).bindTooltip(el('', s.name || s.property), { permanent: !s.name, direction: 'top', opacity: 0.9 }).addTo(g);
    let frame = spots.map((s) => [s.lat, s.lng]);
    let what = 'all';
    if (day) {
      what = `${day.id} ${day.day} ${day.points.length > 0}`;
      const line = day.points.map((p) => [p.lat, p.lng]);
      if (line.length > 1) L.polyline(line, { color: '#2563eb', weight: 4, opacity: 0.8 }).addTo(g);
      day.parts.filter((x) => x.kind === 'stay').forEach((x, i) => L.marker([x.lat, x.lng], { icon: pin(x.at_property ? COLOR.property : COLOR.else, String(i + 1), 28) }).bindTooltip(el('', `${clock(x.from)} – ${clock(x.to)}`)).addTo(g));
      if (line.length) frame = line;
    }
    for (const p of people) {
      if (p.lat === null || p.lat === undefined || (day && day.id !== p.id)) continue;
      const [, tone] = whereWords(p, now);
      if (p.live) L.circle([p.lat, p.lng], { radius: Math.max(p.accuracy || 0, 8), color: COLOR[tone], weight: 1, fillOpacity: 0.12, interactive: false }).addTo(g);
      L.marker([p.lat, p.lng], { icon: pin(COLOR[tone], initials(p.name), 38), opacity: p.live ? 1 : 0.65, zIndexOffset: 1000 }).bindTooltip(el('', p.name), { direction: 'top', offset: [0, -16] }).on('click', () => hand.current.onPerson(p.id)).addTo(g);
      if (!day) frame.push([p.lat, p.lng]);
    }
    if (frame.length && framed.current !== what) { framed.current = what; m.fitBounds(L.latLngBounds(frame).pad(0.2), { maxZoom: 17 }); }
  }, [people, spots, day, now]);
  return <div ref={box} className={`relative z-0 h-[46vh] min-h-72 w-full overflow-hidden rounded-2xl border ${picking ? 'cursor-crosshair border-p1 ring-2 ring-p1' : 'border-stroke'}`} />;
}

/** One person's day in words. */
function Day({ p, d, day, today, onDay, onClose, now }) {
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
          <ol className="mt-2 space-y-3">{d.parts.map((x, i) => (x.kind === 'stay' ? (n += 1, (
            <li key={i} className="flex gap-3 text-sm">
              <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white ${x.at_property ? 'bg-ok' : 'bg-warn'}`}>{n}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap justify-between gap-x-3"><span className="font-medium">{x.place || 'Another place'}</span><span className="font-medium">{long(x.to - x.from)}</span></span>
                <span className="block text-xs text-mute">{clock(x.from)} to {clock(x.to)}{x.unseen > 0 && ` · JNRPro was closed for ${long(x.unseen)} of it`}</span>
                {x.felt > 300 && <span className="block text-xs text-mute">Phone moving {long(x.moved)}, still {long(Math.max(60, x.felt - x.moved))}</span>}
                {!x.at_property && <a href={`https://www.google.com/maps?q=${x.lat.toFixed(6)},${x.lng.toFixed(6)}`} target="_blank" rel="noreferrer" className="text-xs text-p3 hover:underline">See what is there</a>}
              </span>
            </li>)) : (
            <li key={i} className="flex gap-3 text-xs text-mute"><span className="grid w-6 shrink-0 place-items-center"><span className="h-full min-h-4 border-l-2 border-dotted border-p2" /></span>
              <span>{x.miles > 0 ? `On the way, ${long(x.to - x.from)}, ${x.miles} miles` : `On the way, ${long(x.to - x.from)}`}{x.unseen > 0 && ', JNRPro was closed'}</span></li>)))}</ol>
        </div>}
      </>}
    </section>
  );
}

export default function Where({ start = null }) {
  const [d, setD] = useState(null);
  const [who, setWho] = useState(start);
  const [day, setDay] = useState(null); // none: today
  const [one, setOne] = useState(null);
  const [spot, setSpot] = useState(null); // a place being put on the map: { building_id, name, lat, lng }
  const [error, setError] = useState('');
  const today = new Date().toLocaleDateString('en-CA');
  const on = day || today;
  const load = () => api.get('/leasing/crew/where').then((r) => { setD(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    setOne(null);
    if (!who) return undefined;
    let gone = false;
    const look = () => api.get(`/leasing/crew/where/${who}?day=${on}`).then((r) => { if (!gone) setOne(r); }).catch((e) => setError(e.message));
    look();
    const t = on === today ? setInterval(look, 30_000) : null;
    return () => { gone = true; clearInterval(t); };
  }, [who, on]);
  const save = async () => { setError(''); try { await api.post('/leasing/crew/where/spot', spot); setSpot(null); await load(); } catch (e) { setError(e.message); } };
  const flip = async () => {
    if (d.on && !confirm('Turn the location off for everybody? Nothing more is saved until you turn it on again.')) return;
    try { await api.post('/leasing/crew/where/switch', { on: !d.on }); await load(); } catch (e) { setError(e.message); }
  };
  const times = async (k, h) => { setError(''); try { await api.post('/leasing/crew/where/switch', { [k]: Number(h) }); await load(); } catch (e) { setError(e.message); } };
  if (!d) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" />;
  const p = d.people.find((x) => x.id === who);
  const left = d.properties.filter((b) => !d.spots.some((s) => !s.name && s.property === b.name));
  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-bad">{error}</p>}
      {!d.on && <p className="rounded-2xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-sm">The location is switched off by the admin. Nothing is saved.</p>}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-3">
          <Map people={d.people} spots={spot?.lat ? [...d.spots, { ...spot, id: 0, radius: spot.name ? 30 : 200, property: 'Here' }] : d.spots} day={one} now={d.now} picking={!!spot} onPick={(at) => setSpot((s) => ({ ...s, ...at }))} onPerson={(id) => { setWho(id); setDay(null); }} />
          {spot ? (
            <div className={`${CARD} space-y-3`}>
              <p className="text-sm">{spot.lat ? 'Is it right there? Press Save, or tap another place.' : 'Move the map and tap the middle of the property.'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <select value={spot.building_id} onChange={(e) => setSpot({ ...spot, building_id: Number(e.target.value) })} className={FIELD} aria-label="Property">{d.properties.map((b) => <option key={b.building_id} value={b.building_id}>{b.name}</option>)}</select>
                <input value={spot.name} onChange={(e) => setSpot({ ...spot, name: e.target.value })} maxLength={60} placeholder="Office, Laundry room… (empty: the property)" className={FIELD} />
              </div>
              <div className="flex gap-2"><button onClick={save} disabled={!spot.lat} className="rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Save</button><button onClick={() => setSpot(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button></div>
            </div>
          ) : canDo('add') && d.properties.length > 0 && (
            <button onClick={() => setSpot({ building_id: (left[0] || d.properties[0]).building_id, name: '' })} className="flex items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-xs hover:bg-white/5"><MapPinPlus size={14} /> {left.length ? `Put ${left[0].name} on the map` : 'Move a property or add its office'}</button>
          )}
          <p className="text-xs text-mute">A phone knows where it is to about 30 to 60 feet: enough for the property, not for which unit. In a browser a phone says nothing while JNRPro is closed or the screen is locked. With the app installed it goes on. A phone left on a table counts as still, even while they work.</p>
        </div>
        <div className="space-y-3">
          {p ? <Day p={p} d={one} day={on} today={today} onDay={setDay} onClose={() => { setWho(null); setDay(null); }} now={d.now} /> : d.people.length ? d.people.map((x) => {
            const [role, Ico] = ROLE[x.job] || [x.properties.length ? 'Property manager' : 'Office', UserRound];
            const [, tone] = whereWords(x, d.now);
            return (
              <button key={x.id} onClick={() => { setWho(x.id); setDay(null); }} className={`${CARD} block w-full space-y-2 text-left hover:bg-white/5`}>
                <span className="flex items-center gap-3">
                  <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-white/10"><Ico size={18} /><span className={`absolute -bottom-0.5 -right-0.5 size-3.5 rounded-full border-2 border-surface ${DOT[tone]} ${x.live ? 'animate-pulse' : ''}`} /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium" translate="no">{x.name}</span><span className="block truncate text-xs text-mute">{[role, x.properties.join(', ')].filter(Boolean).join(' · ')}</span></span>
                </span>
                <WhereLine p={x} now={d.now} />
                <span className="flex items-center gap-1.5 text-xs text-mute"><Smartphone size={12} className={x.app ? 'text-ok' : ''} /> {x.app ? 'Has the app: seen also when it is closed' : 'No app yet: seen only while JNRPro is open'}</span>
                <DayBar parts={x.today.strip} from={x.today.from} now={d.now} />
                {(x.today.at_property > 0 || x.today.jobs > 0) && <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
                  {x.today.at_property > 0 && <span>{long(x.today.at_property)} at a property today</span>}
                  {x.today.felt > 600 && <span>phone moving {long(x.today.moved)} of {long(x.today.felt)}</span>}
                  {x.today.jobs > 0 && <span>{x.today.jobs === 1 ? '1 job today' : `${x.today.jobs} jobs today`}</span>}
                  {x.today.not_there > 0 && <span className="text-bad">{x.today.not_there === 1 ? '1 job not done at the property' : `${x.today.not_there} jobs not done at the property`}</span>}
                </span>}
              </button>);
          }) : <p className={`${CARD} text-sm text-mute`}>Nobody to show yet.</p>}
          {!p && <DayKey />}
        </div>
      </div>
      {d.may_switch && (
        <button onClick={flip} role="switch" aria-checked={d.on} className={`${CARD} flex w-full items-center gap-3 text-left`}>
          <MapPin size={18} className={d.on ? 'text-ok' : 'text-mute'} />
          <span className="min-w-0 flex-1 text-sm"><span className="block font-medium">Location required for all staff</span><span className="block text-xs text-mute">They cannot use JNRPro until it is on. Admins and tenants are never asked.</span></span>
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
      <GetStaffApp />
      <a href="/phone.html" target="_blank" rel="noreferrer" className={`${CARD} flex items-center gap-3 text-left hover:bg-white/5`}>
        <Smartphone size={18} className="text-p1" />
        <span className="min-w-0 flex-1 text-sm"><span className="block font-medium">The phone app for staff</span><span className="block text-xs text-mute">For Android and iPhone. Send them this page: <span translate="no">jnrpro.co/phone.html</span></span></span>
      </a>
    </div>
  );
}
