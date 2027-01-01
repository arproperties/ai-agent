import { useState } from 'react';
import { Check, Moon, Sun } from 'lucide-react';
import { PRESETS, isColors } from '../lib/colors';
import { THEMES, currentLook, setLook } from '../lib/theme';

// Everyone's own colours, the office's (from the gear, in the sidebar) and a tenant's (Account, in the
// portal). It is worn as it is picked, so the app itself is the preview.

const THEME_OF = { office: { ground: '#ffffff', main: '#1d4ed8', second: '#1d4ed8' }, aurora: { ground: '#06050f', main: '#a78bfa', second: '#f472b6' }, light: { ground: '#e9e7f3', main: '#7c3aed', second: '#db2777' } };
const same = (a, b) => ['ground', 'main', 'second'].every((k) => a?.[k]?.toLowerCase() === b?.[k]?.toLowerCase());

function Dot({ name, c, on, onClick, Ico }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} title={name} className="group flex min-w-0 flex-col items-center gap-1">
      <span style={{ background: `linear-gradient(135deg, ${c.ground} 50%, ${c.main} 50%)` }} className={`grid size-10 place-items-center rounded-full border border-stroke transition group-active:scale-95 ${on ? 'outline outline-2 outline-offset-2 outline-p1' : ''}`}>
        {on ? <span className="grid size-5 place-items-center rounded-full bg-black/60 text-[#fff]"><Check size={13} /></span> : Ico && <Ico size={14} className="-translate-x-1.5 -translate-y-1.5" style={{ color: c.main }} />}
      </span>
      <span className={`w-full truncate text-center text-[11px] ${on ? 'text-txt' : 'text-mute'}`}>{name}</span>
    </button>
  );
}

export default function ColorPicker() {
  const [look, setWorn] = useState(currentLook);
  const [error, setError] = useState('');
  const pick = (next) => setWorn(setLook(next, setError));
  const own = isColors(look);
  const c = own ? look : THEME_OF[look.theme];
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-6 gap-x-1 gap-y-3">
        {THEMES.map((t) => <Dot key={t.id} name={t.name} c={THEME_OF[t.id]} on={look.theme === t.id} onClick={() => pick({ theme: t.id })} Ico={t.light ? Sun : Moon} />)}
        {PRESETS.map((p) => <Dot key={p.name} name={p.name} c={p} on={own && same(look, p)} onClick={() => pick({ ground: p.ground, main: p.main, second: p.second })} />)}
      </div>
      <div>
        <p className="mb-2 text-xs text-mute">Or any colors you want:</p>
        <div className="grid grid-cols-3 gap-2">
          {[['ground', 'Background'], ['main', 'Main color'], ['second', 'Second color']].map(([k, name]) => (
            <label key={k} className="relative flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-stroke p-2.5 text-center text-xs hover:border-p1/60">
              <span style={{ background: c[k] }} className="h-9 w-full rounded-lg border border-stroke" />
              {name}
              <input type="color" value={c[k]} onChange={(e) => pick({ ...c, [k]: e.target.value })} aria-label={name} className="absolute inset-0 size-full cursor-pointer opacity-0" />
            </label>
          ))}
        </div>
      </div>
      <p className="text-xs text-mute">Buttons go from the main color to the second. The writing is made light or dark by itself, so it can be read on any background. Only you see your colors, on every device you sign in on.</p>
      {error && <p className="text-xs text-bad">Not saved to your account: {error}</p>}
    </div>
  );
}
