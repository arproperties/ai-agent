import { useEffect, useRef, useState } from 'react';

/**
 * Keeps what is being filled in, a moment after each change, one save at a time.
 * `later(body)` saves soon; `flush()` saves what waits now and resolves once it is kept (it throws when it
 * could not be). `state` is '', 'saving', 'saved' or what went wrong; a failed save is tried again by itself.
 */
export function useAutosave(save) {
  const [state, setState] = useState('');
  const r = useRef({ next: null, timer: null, running: null });
  const fn = useRef(save);
  fn.current = save;
  const run = () => {
    const at = r.current;
    clearTimeout(at.timer);
    if (at.running) return at.running;
    if (!at.next) return Promise.resolve();
    at.running = (async () => {
      setState('saving');
      while (at.next) {
        const body = at.next;
        at.next = null;
        try { await fn.current(body); } catch (e) {
          at.next ||= body;
          setState(e.message || 'Not saved');
          at.timer = setTimeout(() => run().catch(() => {}), 6000);
          throw e;
        }
      }
      setState('saved');
    })().finally(() => { at.running = null; });
    return at.running;
  };
  const later = (body) => {
    const at = r.current;
    at.next = body;
    clearTimeout(at.timer);
    at.timer = setTimeout(() => run().catch(() => {}), 700);
  };
  const flush = async () => { await run(); if (r.current.next) await run(); };
  const stop = () => { clearTimeout(r.current.timer); r.current.next = null; };
  // Put down, or the page is left: what waits is sent at once.
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') run().catch(() => {}); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); run().catch(() => {}); };
  }, []);
  return { state, later, flush, stop };
}
