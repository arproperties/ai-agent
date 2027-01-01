import * as say from '../lib/say';
import { MapPin, MapPinOff } from 'lucide-react';
import { clock } from './WorkOrders';

// Where a staff member is, in a line, and their day as a bar. The map itself is Where.jsx, loaded only when it is opened.

/** 72 min as "1 h 12 min". */
export const long = (sec) => { const m = Math.max(1, Math.round(sec / 60)); const h = Math.floor(m / 60); return m < 60 ? say.__f('{0} min', m) : m % 60 ? say.__f('{0} h {1} min', h, m % 60) : say.__f('{0} h', h); };

/** Whether the phone in their hand or pocket moves: "phone moving", or how long it has been lying still. Empty: it does not say. */
export const motionWords = (p, now) => (!p?.live || !p.moved_at ? '' : now - p.moved_at < 180 ? 'phone moving' : `phone still for ${long(now - p.moved_at)}`);
/** An address in a line: "625 N Main St, Beaumont", or the road when there is no house near. */
export const lineOf = (x) => (x?.address ? [x.address, x.city].filter(Boolean).join(', ') : x?.road ? [x.road, x.city].filter(Boolean).join(', ') : x?.shop || '');
/** Meters as feet, no more exact than they are. */
export const feet = (m) => { const f = m * 3.281; return Math.round(f / (f > 200 ? 25 : 5)) * (f > 200 ? 25 : 5); };
/** How long ago the phone last said where it is. */
export const ago = (p, now) => { const s = now - p.at; return s < 50 ? 'Now' : s < 86400 ? say.__f('{0} ago', long(s)) : clock(p.at); };
const DRIVES = 4; // meters a second: faster than anybody walks

/** What to say about where they are: [words, tone]. */
export function whereWords(p, now) {
  if (!p || !p.state) return ['Has not opened Riley with the location yet', 'none'];
  if (p.state === 'off') return ['Location is off. They cannot use Riley until it is on', 'off'];
  if (p.state === 'none') return ['Their device has no location', 'none'];
  if (!p.at) return ['No signal from their device yet', 'none'];
  const h = p.here;
  if (!p.live) { const at = h?.place || lineOf(h); return [at ? `Last seen ${clock(p.at)} at ${at}. Riley is closed` : `Last seen ${clock(p.at)}. Riley is closed`, 'closed']; }
  if (p.speed > DRIVES) { const mph = Math.round(p.speed * 2.23694); return [p.road ? `Driving on ${p.road}, ${mph} mph` : `Driving, ${mph} mph`, 'move']; }
  if (!h || h.moving) return ['On the move', 'move'];
  const time = long(Math.max(h.to, now) - h.from);
  if (h.at_property) return [`At ${h.place} for ${time}`, 'property'];
  const line = lineOf(h);
  return [line ? `At ${line} for ${time}` : `Not at a property, at the same place for ${time}`, 'else'];
}
const TONE = { property: 'text-ok', else: 'text-warn', move: 'text-p1', closed: 'text-mute', none: 'text-mute', off: 'text-bad' };
export const DOT = { property: 'bg-ok', else: 'bg-warn', move: 'bg-p1', closed: 'bg-mute/60', none: 'bg-mute/60', off: 'bg-bad' };

export function WhereLine({ p, now, onClick }) {
  const [words, tone] = whereWords(p, now);
  const Ico = tone === 'off' ? MapPinOff : MapPin;
  const Tag = onClick ? 'button' : 'p';
  return <Tag onClick={onClick} className={`flex items-start gap-1.5 text-left text-xs ${TONE[tone]}`}><Ico size={13} className="mt-0.5 shrink-0" /> <span>{words}{motionWords(p, now) && <span className="text-mute"> · {motionWords(p, now)}</span>}</span></Tag>;
}

const FILL = { property: 'bg-ok', else: 'bg-warn', move: 'bg-p2' };
/** The working day as a bar: green at a property, amber somewhere else, blue on the way; faint where the app was closed most of the time. */
export function DayBar({ parts, from, now, tall = false }) {
  if (!parts?.length) return null;
  const open = Math.min(from + 7 * 3600, parts[0].from);
  const close = Math.max(from + 18 * 3600, parts.at(-1).to);
  const at = (t) => `${(100 * (t - open)) / (close - open)}%`;
  return (
    <div>
      <div className={`relative w-full overflow-hidden rounded-full bg-white/10 ${tall ? 'h-4' : 'h-2'}`} role="img" aria-label="Their day">
        {parts.map((x, i) => <span key={i} title={`${clock(x.from)} – ${clock(x.to)}`} className={`absolute inset-y-0 ${FILL[x.what]} ${x.unseen > (x.to - x.from) / 2 ? 'opacity-40' : ''}`} style={{ left: at(x.from), width: `max(3px, ${(100 * (x.to - x.from)) / (close - open)}%)` }} />)}
        {now > open && now < close && <span className="absolute inset-y-0 w-0.5 bg-txt" style={{ left: at(now) }} />}
      </div>
      {tall && <div dir="ltr" className="mt-1 flex justify-between text-[11px] text-mute"><span>{clock(open)}</span><span>{clock(close)}</span></div>}
    </div>
  );
}
export function DayKey() {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-mute">
      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-ok" /> At a property</span>
      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-warn" /> Somewhere else</span>
      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-p2" /> On the way</span>
      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-ok opacity-40" /> Faint: Riley was closed</span>
    </p>
  );
}

/** Whether they were at the property when they started and finished a job. */
export function WasThere({ was }) {
  if (!was || was.there === null) return <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-mute"><MapPin size={11} /> Location not known</span>;
  if (was.there) return <span className="inline-flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[11px] text-ok"><MapPin size={11} /> At the property</span>;
  const [at, k] = was.start && !was.start.there ? [was.start, 'start'] : [was.end, 'end'];
  return <span className="inline-flex items-center gap-1 rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad"><MapPinOff size={11} /> {k === 'start' ? `Pressed Start ${at.miles} miles away` : `Pressed Done ${at.miles} miles away`}</span>;
}
