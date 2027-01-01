import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, PhoneOff } from 'lucide-react';
import Orb from './Orb';
import { startCall } from '../lib/call';

// The screen of a call to Riley (lib/call.js): who is talking, what was said, mute and hang up. It lies over everything,
// and what was asked and answered is in the chat behind it when the call ends.

const SAYS = { connecting: 'Calling…', listening: 'Listening', looking: 'Looking it up…', speaking: 'Riley is speaking', ended: 'Call ended' };
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export default function RileyCall({ user, conversationId, onAsk, onClose }) {
  const [state, setState] = useState('connecting');
  const [lines, setLines] = useState([]);
  const [level, setLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [why, setWhy] = useState(''); // what ended it, when it was not them
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(0);
  const call = useRef(null);
  const words = useRef(null);
  const ask = useRef(onAsk); // the chat gets its number on the first question, so each one is asked of the chat as it is then
  ask.current = onAsk;
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let here = true;
    const mine = (f) => (...a) => { if (here) f(...a); };
    call.current = startCall({
      conversationId, me: user.name, ask: (q, heard) => ask.current(q, heard),
      on: { state: mine(setState), lines: mine(setLines), level: mine(setLevel), started: mine((at) => { setSince(at); setNow(at); }), ended: mine((w) => (w ? setWhy(w) : close.current())) },
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { here = false; clearInterval(tick); call.current.end(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (words.current) words.current.scrollTop = words.current.scrollHeight; }, [lines]);

  const mute = () => { call.current.mute(!muted); setMuted(!muted); };
  const ring = state === 'listening' && !muted ? level : 0;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Call with Riley" className="sky sky-full fixed inset-0 z-[80] flex flex-col text-txt pt-safe pb-safe">
      <header className="pt-6 text-center">
        <p className="text-xl font-semibold">Riley</p>
        <p className="mt-0.5 text-sm tabular-nums text-mute">{since ? clock(Math.max(0, Math.floor((now - since) / 1000))) : ' '}</p>
      </header>

      <div className="flex min-h-0 flex-1 flex-col items-center gap-5 px-6 pt-6">
        <div className="relative grid size-[190px] shrink-0 place-items-center">
          {/* grows with their voice, so they can see they are heard */}
          <span className="absolute rounded-full border border-p1/40 transition-all duration-100" style={{ width: 170 + ring * 60, height: 170 + ring * 60, opacity: 0.25 + ring * 0.75 }} />
          <Orb state={state === 'looking' || state === 'connecting' ? 'thinking' : state === 'speaking' ? 'speaking' : state === 'ended' ? 'idle' : 'listening'} className="w-[150px]" />
        </div>
        <p className="text-base font-medium" aria-live="polite">{state === 'listening' && muted ? 'You are muted' : SAYS[state]}</p>
        {why ? <p className="max-w-sm text-center text-sm text-mute">{why}</p> : (
          <div ref={words} className="w-full max-w-md flex-1 space-y-2 overflow-y-auto pb-2">
            {lines.slice(-30).map((l, i) => (
              <p key={i} dir="auto" className={`w-fit max-w-[88%] rounded-2xl px-3.5 py-2 text-[15px] leading-snug ${l.who === 'me' ? 'ml-auto bg-p1 text-white' : 'border border-stroke bg-surface'}`}>{l.text}</p>
            ))}
            {since > 0 && lines.length === 0 && <p className="text-center text-sm text-mute">Just talk. You can interrupt at any time.</p>}
          </div>
        )}
      </div>

      <div className="flex items-start justify-center gap-10 px-6 pb-8 pt-4">
        {state !== 'ended' && (
          <button onClick={mute} aria-pressed={muted} className="flex w-20 flex-col items-center gap-2 text-xs text-mute">
            <span className={`grid size-16 place-items-center rounded-full border border-stroke transition active:scale-95 ${muted ? 'bg-txt text-bg' : 'bg-surface text-txt'}`}>{muted ? <MicOff size={24} /> : <Mic size={24} />}</span>
            {muted ? 'Unmute' : 'Mute'}
          </button>
        )}
        <button onClick={() => (state === 'ended' ? onClose() : call.current.end())} className="flex w-20 flex-col items-center gap-2 text-xs text-mute">
          <span className={`grid size-16 place-items-center rounded-full transition active:scale-95 ${state === 'ended' ? 'border border-stroke bg-surface text-txt' : 'bg-bad text-white'}`}><PhoneOff size={24} /></span>
          {state === 'ended' ? 'Close' : 'End call'}
        </button>
      </div>
    </div>, document.body);
}
