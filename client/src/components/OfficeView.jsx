import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Bot, Building2, ChevronLeft, FastForward, FileText, Inbox, Mail, PenLine, Radar, Radio, RefreshCw, ShieldCheck, Wallet, X } from 'lucide-react';
import { api } from '../lib/api';
import { createOfficeScene, minuteOf } from '../lib/officeScene';

// The Office (2026-11-30): the boss wanted virtual employees who keep real office hours, 9 to 6
// with lunch from 1 to 2, seven days a week: up in the morning, at their desks by 9 sharp,
// home at 6. Each one is a job Reem already does in the background (server/office.js says which),
// so what they "do" on screen is the real work of the day, at the real time. The night guard
// covers what runs outside those hours. "Watch today" plays the whole day in about two minutes.
// Master only. The drawing is lib/officeScene.js.

// Like the team view, the deck follows the theme: a neon deck in space in the dark one, the
// app's own pale ground and gradient colours in the light one. The dark screen is `on-dark`
// and wears dark glass, or in the light theme its white text would turn to ink and vanish.
const LOOK = {
  dark: {
    root: 'on-dark bg-[#05040f] text-white', panel: 'rounded-2xl border border-white/10 bg-[#0d0b24]/75 text-white backdrop-blur-md', mute: 'text-white/55',
    tag: 'text-white [text-shadow:0_0_8px_rgba(167,139,250,0.9)] hover:bg-white/10',
    bubble: "border-p1/50 bg-[#0d0b24]/85 text-white shadow-[0_0_24px_rgba(167,139,250,0.45)] data-[hot='1']:border-p2/80 data-[hot='1']:shadow-[0_0_24px_rgba(244,114,182,0.55)]",
  },
  light: {
    root: 'bg-bg text-txt', panel: 'rounded-2xl border border-stroke bg-surface/85 backdrop-blur', mute: 'text-mute',
    tag: 'text-txt hover:bg-p1/10',
    bubble: "border-stroke bg-surface text-txt shadow-lg data-[hot='1']:border-p2/70",
  },
};
// Each employee's icon, drawn on their disc in the scene (the agents' watchers share one).
const ICONS = { mail: Mail, renewals: RefreshCw, documents: FileText, secretary: PenLine, tenants: Building2, records: Archive, accounts: Wallet, guard: ShieldCheck };
const iconOf = (key) => ICONS[key] || (key.startsWith('agent-') ? Radar : Bot);
const CHIP = 'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition';
const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const timeOf = (at) => hhmm(minuteOf(at));
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();

// What the floor is doing at this minute, in a line.
function phase(m) {
  if (m < 7 * 60 + 40) return 'Night: everyone is asleep, the night guard is on duty';
  if (m < 8 * 60 + 26) return 'Morning: everyone is getting ready';
  if (m < 9 * 60) return 'Everyone is on the way in for 9:00';
  if (m < 13 * 60) return 'Office hours: everyone is at work';
  if (m < 14 * 60) return 'Lunch break: the night guard covers until 2:00';
  if (m < 18 * 60) return 'Office hours: everyone is at work';
  if (m < 18 * 60 + 40) return 'Six o\'clock: everyone is going home';
  return 'Evening: the night guard is on duty';
}
export default function OfficeView({ onBack }) {
  const light = typeof document !== 'undefined' && document.documentElement.dataset.mode === 'light';
  const ui = LOOK[light ? 'light' : 'dark'];
  const PANEL = ui.panel; const MUTE = ui.mute;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [replay, setReplay] = useState(false);
  const [minute, setMinute] = useState(() => minuteOf(Date.now() / 1000));
  const [feed, setFeed] = useState([]); // the latest jobs, newest first
  const [picked, setPicked] = useState(null); // a person's key, or 'tray'
  const stage = useRef(null);
  const scene = useRef(null);
  const nodes = useRef(new Map());
  const marks = useRef(null);

  const load = () => api.get('/office').then((d) => { setData(d); return d; }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  // Live, the day's new work is fetched every minute; the scene plays only what is new.
  useEffect(() => {
    if (replay) return undefined;
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [replay]);

  useEffect(() => {
    const s = createOfficeScene(stage.current, {
      light,
      onPick: (key) => key && setPicked(key),
      onWork: (w) => setFeed((f) => [w, ...f].slice(0, 4)),
      onClock: setMinute,
    });
    scene.current = s;
    return () => { s.dispose(); scene.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const staffKey = data?.staff.map((s) => s.key).join(',');
  useEffect(() => {
    if (!data || !scene.current) return;
    scene.current.setLabels(nodes.current);
    // The icons, drawn white by the browser here and handed over as SVG, as the team view does.
    const drawn = [...(marks.current?.querySelectorAll('svg') || [])];
    scene.current.setStaff(data.staff.map((s, i) => ({ ...s, icon: drawn[i] ? new XMLSerializer().serializeToString(drawn[i]) : null })));
  }, [staffKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data) scene.current?.setWork(data.work); }, [data]);
  const watch = (on) => { setReplay(on); setFeed([]); scene.current?.setClock({ replay: on }); };
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { if (picked) setPicked(null); else onBack(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const pin = (key, part) => (el) => {
    const n = nodes.current.get(key) || {};
    if (el) n[part] = el; else delete n[part];
    nodes.current.set(key, n);
  };
  const byKey = useMemo(() => new Map((data?.staff || []).map((s) => [s.key, s])), [data]);
  const person = picked && picked !== 'tray' ? byKey.get(picked) : null;
  // What the picked one has done so far: on a replay only up to the replay's clock.
  const upTo = (w) => !replay || minuteOf(w.at) <= minute;
  const theirs = person ? (data?.work || []).filter((w) => w.who === person.key && upTo(w)).reverse() : [];
  const forYou = (data?.work || []).filter((w) => w.forYou && upTo(w)).reverse();
  const nameOf = (key) => byKey.get(key)?.title || key;
  const counts = useMemo(() => { const c = {}; for (const w of data?.work || []) c[w.who] = (c[w.who] || 0) + 1; return c; }, [data]);

  return (
    <div className={`fixed inset-0 z-50 overflow-hidden ${ui.root}`}>
      <div ref={stage} className="absolute inset-0" />
      <div ref={marks} hidden>{(data?.staff || []).map((s) => { const I = iconOf(s.key); return <I key={s.key} size={256} color="#ffffff" strokeWidth={1.6} />; })}</div>

      {/* Names under each person (over their house when they are home), bubbles over their heads. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {(data?.staff || []).map((s) => (
          <div key={s.key}>
            <button ref={pin(s.key, 'tag')} onClick={() => setPicked(s.key)} style={{ opacity: 0 }}
              className={`pointer-events-auto absolute left-0 top-0 flex flex-col items-center whitespace-nowrap rounded-xl px-2 py-1 text-center font-mono uppercase will-change-transform ${ui.tag}`}>
              <span className="text-[11px] font-medium tracking-[0.16em]">{s.title}</span>
              <span ref={pin(s.key, 'status')} className={`text-[9px] tracking-[0.12em] ${MUTE}`} />
            </button>
            <div ref={pin(s.key, 'bubble')} style={{ opacity: 0 }}
              className={`absolute left-0 top-0 max-w-[230px] rounded-2xl rounded-bl-sm border px-3 py-1.5 text-[11px] leading-snug backdrop-blur will-change-transform ${ui.bubble}`} />
          </div>
        ))}
        <button ref={pin('tray', 'tag')} onClick={() => setPicked('tray')} style={{ opacity: 0 }}
          className="pointer-events-auto absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap rounded-full bg-gradient-to-br from-p1 to-p2 px-3 py-1 text-xs font-medium text-white shadow-lg will-change-transform">
          <Inbox size={13} /> Your tray <span ref={pin('tray', 'count')} className="rounded-full bg-white/25 px-1.5">0</span>
        </button>
      </div>

      <header className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start gap-2 px-4 pb-3 pt-safe md:px-8">
        <div className={`${PANEL} pointer-events-auto mt-1 flex items-center gap-2 py-1 pl-1 pr-4`}>
          <button onClick={onBack} aria-label="Back" className="grid size-10 shrink-0 place-items-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"><ChevronLeft size={22} /></button>
          <div>
            <h1 className="text-lg font-light leading-tight">Office</h1>
            <p className={`text-xs ${MUTE}`}>{data ? `${data.staff.length} employees · 9:00–18:00, lunch 13:00–14:00, every day` : 'Opening…'}</p>
          </div>
        </div>
        <div className={`${PANEL} pointer-events-auto order-last mx-auto mt-1 w-full md:w-auto px-4 py-2 text-center md:absolute md:left-1/2 md:top-3 md:order-none md:mt-0 md:-translate-x-1/2`}>
          <p className="text-2xl font-light tabular-nums leading-none">{hhmm(minute)} <span className={`text-xs ${MUTE}`}>Dubai</span></p>
          <p className={`mt-1 text-[11px] ${MUTE}`}>{replay ? 'Replaying today · ' : ''}{phase(minute)}</p>
        </div>
        <div className="pointer-events-auto ml-auto flex items-center gap-2 pt-1">
          {replay
            ? <button onClick={() => watch(false)} className={`${CHIP} border-p1/60 bg-p1/20 text-p1`}><Radio size={14} /> Back to live</button>
            : <button onClick={() => watch(true)} className={`${CHIP} border-transparent bg-gradient-to-br from-p1 to-p2 font-medium text-white shadow-lg shadow-p1/25`}><FastForward size={14} /> Watch today</button>}
        </div>
      </header>

      {error && <p className={`${PANEL} absolute left-1/2 top-28 -translate-x-1/2 px-4 py-2 text-sm text-bad`}>{error}</p>}

      {/* The latest jobs, as they happen. */}
      {feed.length > 0 && !picked && (
        <ul className={`${PANEL} absolute bottom-3 left-3 right-3 space-y-1.5 p-3 text-xs md:right-auto md:w-[420px]`}>
          {feed.map((w, i) => (
            <li key={`${w.at}${w.who}${i}`} className={`flex gap-2 ${i ? 'opacity-60' : ''}`}>
              <span className={`shrink-0 tabular-nums ${MUTE}`}>{timeOf(w.at)}</span>
              <span className="shrink-0 font-medium">{nameOf(w.who)}</span>
              <span className="min-w-0 truncate">{w.text}</span>
            </li>
          ))}
        </ul>
      )}
      {!feed.length && !picked && data && (
        <p className={`${PANEL} pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 w-max max-w-[92vw] px-3 py-1.5 text-center text-xs ${MUTE}`}>Tap anyone to see what they did today. Drag to look around.</p>
      )}

      {(person || picked === 'tray') && (
        <div className={`${PANEL} absolute inset-x-3 bottom-3 max-h-[60%] overflow-y-auto p-4 text-sm md:inset-x-auto md:bottom-auto md:right-6 md:top-28 md:max-h-[70%] md:w-96`}>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium">{person ? person.title : 'Your tray'}</p>
              <p className={`text-xs ${MUTE}`}>{person ? `${scene.current?.statusOf(person.key) || ''} · ${counts[person.key] || 0} jobs today` : `${forYou.length} waiting on you today`}</p>
            </div>
            <button onClick={() => setPicked(null)} aria-label="Close" className="-mr-1.5 -mt-1.5 grid size-8 place-items-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"><X size={16} /></button>
          </div>
          <p className="mt-2 text-[13px] text-white/85">{person ? person.does : 'What the employees brought you today: drafts to approve, tenant replies to send, report notes. Open "Needs you" in the menu to act on them.'}</p>
          {person?.off && <p className="mt-2 text-xs text-warn">This agent is paused, so its employee is on leave.</p>}
          <ul className="mt-3 space-y-2 border-t border-white/10 pt-3 text-xs">
            {(person ? theirs : forYou).map((w, i) => (
              <li key={i} className="flex gap-2.5">
                <span className={`shrink-0 tabular-nums ${MUTE}`}>{timeOf(w.at)}</span>
                <span className="min-w-0">
                  {w.text}
                  {w.for && <span className={`block ${MUTE}`}>{person ? `${nameOf(w.for)}'s job, done out of hours` : `by the night guard, for ${nameOf(w.for)}`}</span>}
                  {person && w.forYou && <span className="ml-1 text-warn">· in your tray</span>}
                </span>
              </li>
            ))}
            {!(person ? theirs : forYou).length && <li className={MUTE}>Nothing yet today.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
