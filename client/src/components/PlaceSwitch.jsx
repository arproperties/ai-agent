import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, MapPin } from 'lucide-react';
import { atPlace, useMyPlaces } from '../lib/at';
import { byCity } from '../lib/place';

// The property everything is shown for, at the top of the menu. Only somebody with more than one has it. The city
// first, then its properties, so the list is short however many there are.

const ROW = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-white/10';

export default function PlaceSwitch({ onPick }) {
  const list = useMyPlaces();
  const [open, setOpen] = useState(false);
  const [city, setCity] = useState(null);
  if (list.length < 2) return null;
  const at = list.find((p) => p.id === atPlace());
  const cities = byCity(list.map((p) => ({ ...p, slug: p.id })));
  const pick = (id) => { setOpen(false); setCity(null); if (id !== (at?.id ?? null)) onPick(id); };
  const Place = ({ p, name }) => (
    <button onClick={() => pick(p.id)} className={ROW}><span className="min-w-0 flex-1 truncate">{name}</span>{at?.id === p.id && <Check size={15} className="shrink-0 text-p1" />}</button>
  );
  return (
    <div className={`mx-0.5 mt-2 rounded-xl border ${at ? 'border-p1/50 bg-p1/15' : 'border-p1/15 bg-p1/[0.08]'}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left">
        <MapPin size={16} className="shrink-0 text-p1" />
        <span className="min-w-0 flex-1"><span className="block truncate text-sm">{at ? at.name : 'All properties'}</span>
          <span className="block truncate text-[11px] text-mute">{at ? [at.city, 'only this one is showing'].filter(Boolean).join(' · ') : 'Tap to work on one'}</span></span>
        <ChevronDown size={16} className={`shrink-0 text-mute transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="max-h-72 overflow-y-auto border-t border-stroke/60 p-1.5">
          <button onClick={() => pick(null)} className={ROW}><span className="flex-1">All properties</span>{!at && <Check size={15} className="shrink-0 text-p1" />}</button>
          {cities.map((c) => (c.places.length === 1 ? (
            <Place key={c.city} p={c.places[0]} name={<>{c.city} <span className="text-mute">· {c.places[0].name}</span></>} />
          ) : (
            <div key={c.city}>
              <button onClick={() => setCity(city === c.city ? null : c.city)} aria-expanded={city === c.city} className={ROW}>
                <span className="min-w-0 flex-1 truncate">{c.city} <span className="text-mute">· {c.places.length} properties</span></span><ChevronRight size={15} className={`shrink-0 text-mute transition ${city === c.city ? 'rotate-90' : ''}`} />
              </button>
              {city === c.city && <div className="ml-3 border-l border-stroke/60 pl-1.5">{c.places.map((p) => <Place key={p.id} p={p} name={p.name} />)}</div>}
            </div>
          )))}
        </div>
      )}
    </div>
  );
}

/** Under a screen while one property is picked, so a short list is never taken for all of it. */
export function OnlyThis({ onPick }) {
  const at = useMyPlaces().find((p) => p.id === atPlace());
  if (!at) return null;
  return (
    <div className="relative z-20 flex items-center gap-2 border-t border-p1/40 bg-surface px-4 py-2 pb-safe text-xs md:px-8">
      <MapPin size={14} className="shrink-0 text-p1" /><span className="min-w-0 truncate">Showing only {at.name}</span>
      <button onClick={() => onPick(null)} className="mr-16 shrink-0 rounded-full border border-stroke px-3 py-1 hover:bg-white/5">Show all</button>
    </div>
  );
}
