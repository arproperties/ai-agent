import { useState } from 'react';
import { ArrowLeft, ChevronRight, MapPin } from 'lucide-react';
import { byCity } from '../lib/place';

// The first question of the public pages when there is more than one property: the city, and then the
// property only where that city has more than one. Never the whole list at once.

const ROW = 'flex w-full items-center gap-3 rounded-xl border border-stroke px-4 py-3.5 text-left transition hover:border-p1/60 hover:bg-white/5';

export default function PlacePicker({ all, onPick, className = '' }) {
  const [city, setCity] = useState(null);
  const cities = byCity(all);
  const open = cities.find((c) => c.city === city);
  return (
    <div className={className}>
      <h2 className="text-lg font-medium">{open ? `Pick an apartment community in ${open.city}` : 'Which city do you want to live in?'}</h2>
      <p className="mt-1 text-sm text-mute">{open ? 'You can change it later.' : 'Pick your city to start.'}</p>
      <div className={`mt-4 grid gap-2.5 ${open ? '' : 'sm:grid-cols-2'}`}>
        {open ? open.places.map((p) => (
          <button key={p.slug} type="button" onClick={() => onPick(p)} className={ROW}>
            <span className="min-w-0 flex-1"><span className="block font-medium">{p.name}</span><span className="block text-xs text-mute">{p.address}</span></span>
            <ChevronRight size={17} className="shrink-0 text-mute" />
          </button>
        )) : cities.map((c) => (
          <button key={c.city} type="button" onClick={() => (c.places.length === 1 ? onPick(c.places[0]) : setCity(c.city))} className={ROW}>
            <MapPin size={18} className="shrink-0 text-p1" />
            <span className="min-w-0 flex-1 font-medium">{c.city}</span>
            <ChevronRight size={17} className="shrink-0 text-mute" />
          </button>
        ))}
      </div>
      {open && cities.length > 1 && <button type="button" onClick={() => setCity(null)} className="mt-4 flex items-center gap-1.5 text-sm text-mute hover:text-txt"><ArrowLeft size={16} /> Another city</button>}
    </div>
  );
}
