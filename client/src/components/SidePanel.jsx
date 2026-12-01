import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * A panel that slides in from the right (full screen on a phone), for a day's report and for the
 * settings, and for a chat's finished emails: the boss wanted these beside the page, not as a
 * box over the middle of it. It lies over the page, so the page keeps its full width.
 */
export default function SidePanel({ title, icon, onClose, children }) {
  const [shown, setShown] = useState(false);
  const closing = useRef(false);
  useEffect(() => { const f = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(f); }, []);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setShown(false);
    setTimeout(onClose, 220);
  }, [onClose]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div onClick={close} className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`} />
      <aside className={`absolute inset-y-0 right-0 flex w-full flex-col border-l border-stroke bg-surface shadow-2xl shadow-black/40 transition-transform duration-200 ease-out sm:w-[560px] ${shown ? 'translate-x-0' : 'translate-x-full'}`}>
        <header className="flex items-center gap-2.5 border-b border-stroke px-5 pb-3 pt-safe">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 pt-3">{icon}<h2 className="truncate text-lg font-light">{title}</h2></div>
          <button onClick={close} aria-label="Close" className="mt-3 grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={18} /></button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 pb-safe pt-4"><div className="pb-6">{children}</div></div>
      </aside>
    </div>,
    document.body,
  );
}
