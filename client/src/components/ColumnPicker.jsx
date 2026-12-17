import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Columns3 } from 'lucide-react';

// Which columns of a table to show: a button that opens the list of them, each with a tick.
// `columns` is every column the table can have ({ key, label, off }: `off` ones start hidden),
// `shown` the keys shown now. onChange gets { key: true | false } for the ones ticked by hand
// (null: back to the usual ones). Fixed to the screen like Select and DateRange, so nothing clips it.

/** What was ticked by hand for each table, kept on this device. */
const at = (name) => `columns:${name}`;
export const readColumns = (name) => { try { return JSON.parse(localStorage.getItem(at(name))) || {}; } catch { return {}; } };
export const keepColumns = (name, picks) => { try { if (picks && Object.keys(picks).length) localStorage.setItem(at(name), JSON.stringify(picks)); else localStorage.removeItem(at(name)); } catch { /* private mode: it lasts until the page closes */ } };
/** The columns to show, by what was ticked; the usual ones where none of those is here. */
export const pickColumns = (columns, picks) => {
  const on = columns.filter((c) => picks?.[c.key] ?? !c.off);
  return on.length ? on : columns.filter((c) => !c.off);
};

export default function ColumnPicker({ columns, shown, picks, onChange, className = '' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const pop = useRef(null);
  const on = new Set(shown.map((c) => c.key));

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const r = btn.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(260, window.innerWidth - 16);
      const below = window.innerHeight - r.bottom - 14;
      const up = below < 260 && r.top > below;
      setPos({ left: Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8), width, maxHeight: Math.min(440, up ? r.top - 14 : below),
        ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) });
    };
    place();
    const away = (e) => { if (!btn.current?.contains(e.target) && !pop.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  // One column always stays, so there is a table to show. A tick that is the usual one is not kept.
  const toggle = (c) => {
    if (on.has(c.key) && on.size === 1) return;
    const next = { ...picks, [c.key]: !on.has(c.key) };
    if (next[c.key] === !c.off) delete next[c.key];
    onChange(next);
  };
  return (
    <>
      <button ref={btn} type="button" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open} className={className}>
        <Columns3 size={14} /> Columns <span className="tabular-nums opacity-70">{on.size}/{columns.length}</span>
      </button>
      {open && pos && createPortal(
        <div ref={pop} role="dialog" aria-label="Choose columns" style={pos} className="fixed z-[100] flex flex-col rounded-xl border border-stroke bg-surface text-sm text-txt shadow-xl shadow-black/30">
          <div className="flex items-center justify-between gap-2 border-b border-stroke px-3 py-2 text-xs">
            <button type="button" onClick={() => onChange(Object.fromEntries(columns.filter((c) => c.off).map((c) => [c.key, true])))} className="rounded-full px-2 py-1 text-mute hover:bg-white/5 hover:text-txt">Show all</button>
            <button type="button" onClick={() => onChange(null)} disabled={!Object.keys(picks || {}).length} className="rounded-full px-2 py-1 text-mute hover:bg-white/5 hover:text-txt disabled:opacity-40">Back to usual</button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {columns.map((c) => (
              <button key={c.key} type="button" role="checkbox" aria-checked={on.has(c.key)} onClick={() => toggle(c)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-white/5">
                <span className={`grid size-4 shrink-0 place-items-center rounded border ${on.has(c.key) ? 'border-p1 bg-p1 text-white' : 'border-stroke'}`}>{on.has(c.key) && <Check size={11} strokeWidth={3} />}</span>
                <span className={on.has(c.key) ? '' : 'text-mute'}>{c.label}</span>
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
