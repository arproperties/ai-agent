import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCw, Scale, ScanEye, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { api } from '../lib/api';
import { createTourScene } from '../lib/teamScene';
import { AGENT_ICONS } from './Avatar';
import { Bot } from 'lucide-react';

// The team as a place (2026-11-30): the boss wanted to see his agents, not a list of them.
// Taken from the lease app's Tour (ai-agent Tour3D.jsx): Reem is the living cloud in the
// middle, every agent a stop on the ring round it, in its own colours. A tap flies to an
// agent and says what it does, how busy it has been this week and on which model; "Chat with"
// opens a new chat already addressed to it (@Name), so all the talking stays in the one chat
// screen. The case lawyers stand as one stop, or twenty agents would crowd the ring.
// Master only. Nothing is kept here; the drawing is lib/teamScene.js.

const PANEL = 'rounded-2xl border border-stroke bg-surface/85 backdrop-blur';
const CHIP = 'rounded-full border px-3 py-1.5 text-xs transition';
const STAY = 7000; // how long the tour stands at each agent, in ms
const VOICE_KEY = 'jarvis:team3d-voice';
const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
const TAG = 'pointer-events-auto absolute left-0 top-0 flex flex-col items-center whitespace-nowrap rounded-xl px-2 py-1 text-center font-mono uppercase will-change-transform';
const keep = (key, v) => { try { localStorage.setItem(key, v); } catch { /* private browsing */ } };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
const typing = (el) => el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);

// The agents' colours (Avatar.jsx AGENT_COLORS) as the two the scene paints a plate with.
const HEX = {
  violet: ['#a78bfa', '#d946ef'], blue: ['#38bdf8', '#6366f1'], teal: ['#34d399', '#06b6d4'],
  amber: ['#fcd34d', '#f97316'], rose: ['#fb7185', '#db2777'], slate: ['#94a3b8', '#475569'],
};
const TW = {
  violet: 'from-violet-400 to-fuchsia-500', blue: 'from-sky-400 to-indigo-500', teal: 'from-emerald-400 to-cyan-500',
  amber: 'from-amber-300 to-orange-500', rose: 'from-rose-400 to-pink-600', slate: 'from-slate-400 to-slate-600',
};
const isCase = (a) => !!a.case_key || /case attorney|expert witness/i.test(a.name);
// "RDC Specialist — Agent System Prompt" is a name written as a heading: the part before the dash.
const shortName = (n) => String(n).split(/\s+[—–-]\s+/)[0].trim().slice(0, 26);
const modelName = (m) => (!m ? '' : m === 'auto' ? 'Auto' : m.replace(/^claude-/, '').replace(/-\d{8}$/, '').split('-')
  .map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(' ').replace(/ (\d+) (\d+)$/, ' $1.$2'));
// What an agent does, from its persona: the opening, without "You are X," and cut at a sentence.
function about(a) {
  const text = String(a.persona || '').replace(/\s+/g, ' ').replace(/^#+\s*/, '').trim();
  if (!text) return 'An agent on your team.';
  const cut = text.length > 260 ? `${text.slice(0, 260).replace(/[^.!?]*$/, '') || `${text.slice(0, 257)}…`}` : text;
  return cut;
}
const ago = (s) => {
  if (!s) return 'Never';
  const d = Math.floor((Date.now() / 1000 - s) / 86400);
  return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago`;
};

export default function TeamView3D({ agents = [], onChat, onBack }) {
  // The stops: every agent, the case lawyers as one.
  const stops = useMemo(() => {
    const cases = agents.filter(isCase);
    const out = agents.filter((a) => !cases.includes(a) || cases.length < 2).map((a) => ({
      id: `a${a.id}`, label: shortName(a.name), name: a.name, Ico: AGENT_ICONS[a.icon] || Bot, color: HEX[a.color] || HEX.violet,
      tw: TW[a.color] || TW.violet, agents: [a], about: about(a), model: a.model,
    }));
    if (cases.length >= 2) {
      out.push({ id: 'cases', label: 'Case lawyers', name: 'Case lawyers', Ico: Scale, color: ['#fbbf24', '#b45309'], tw: 'from-amber-400 to-amber-700',
        agents: cases, about: `${cases.length} agents, each working on one court case. Pick one to chat with it about its case.` });
    }
    return out;
  }, [agents]);
  const [busy, setBusy] = useState({}); // agent id → { week, chats, last }
  const [at, setAt] = useState(null);
  const [touring, setTouring] = useState(false);
  const [spin, setSpin] = useState(true);
  const [hover, setHover] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const [voice, setVoice] = useState(() => { try { return canSpeak && localStorage.getItem(VOICE_KEY) === '1'; } catch { return false; } });
  const stage = useRef(null);
  const marks = useRef(null);
  const scene = useRef(null);
  const tags = useRef(new Map());
  const now = useRef({});
  const pin = (id) => (node) => { if (node) tags.current.set(id, node); else tags.current.delete(id); };

  useEffect(() => { api.get('/agents/activity').then(setBusy).catch(() => {}); }, []);
  // A stop's figures: one agent's own, or the case lawyers' together.
  const figs = (s) => {
    const rows = s.agents.map((a) => busy[a.id]).filter(Boolean);
    const week = rows.reduce((n, r) => n + r.chats, 0);
    const last = Math.max(0, ...rows.map((r) => r.last || 0)) || null;
    return { week, last };
  };

  const index = stops.findIndex((s) => s.id === at);
  const stop = stops[index];
  const stand = (id) => { setAt(id); if (id) setSpin(false); };
  const move = (by) => stand(stops[(index + by + stops.length) % stops.length].id);
  // Into a chat: the camera goes in first, then the chat opens addressed to the agent.
  const chat = (agent, through) => {
    if (leaving) return;
    setLeaving(true); setTouring(false);
    const go = () => onChat(agent ? `@${agent.name} ` : '');
    scene.current ? scene.current.enter(through, go) : go();
  };
  const pick = (id) => {
    if (id === 'riley') return chat(null, 'riley');
    if (id && id === at && stop?.agents.length === 1) return chat(stop.agents[0], id);
    setTouring(false);
    return stand(id);
  };

  useEffect(() => {
    const s = createTourScene(stage.current, {
      light: document.documentElement.dataset.mode === 'light',
      colors: Object.fromEntries(['p1', 'p2', 'p3', 'chart', 'warn', 'bad', 'mute', 'txt'].map((k) => [k, css(k)])),
      still: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      onHover: (id, x, y) => setHover(id == null ? null : { id, x, y }),
      onPick: (id) => now.current.pick(id),
      onTurn: () => { setSpin(false); setTouring(false); },
    });
    s.setLabels(tags.current);
    scene.current = s;
    return () => { s.dispose(); scene.current = null; };
  }, []);
  now.current = { pick };
  useEffect(() => {
    const drawn = marks.current.querySelectorAll('svg');
    scene.current?.setStops(stops.map((s, i) => ({ id: s.id, color: s.color, icon: new XMLSerializer().serializeToString(drawn[i]) })));
  }, [stops]);
  useEffect(() => { if (!leaving) scene.current?.setFocus(at); }, [at, leaving]);
  useEffect(() => { scene.current?.setSpin(spin && !at); }, [spin, at]);

  useEffect(() => {
    if (!touring || !at) return undefined;
    const on = () => { if (index === stops.length - 1) { setTouring(false); setAt(null); setSpin(true); } else move(1); };
    let t;
    if (!voice) { t = setTimeout(on, STAY); return () => clearTimeout(t); }
    const say = new SpeechSynthesisUtterance(`${stop.name}. ${stop.about}`);
    say.onend = () => { t = setTimeout(on, 900); };
    say.onerror = () => { t = setTimeout(on, STAY); };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(say);
    return () => { say.onend = null; say.onerror = null; window.speechSynthesis.cancel(); clearTimeout(t); };
  }, [touring, at, voice]); // eslint-disable-line react-hooks/exhaustive-deps
  const speak = () => { const on = !voice; setVoice(on); keep(VOICE_KEY, on ? '1' : '0'); };

  useEffect(() => {
    const key = (e) => {
      if (leaving || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight') { setTouring(false); move(1); } else if (e.key === 'ArrowLeft') { setTouring(false); move(index < 0 ? 0 : -1); }
      else if (e.key === 'Escape') { if (at) { setTouring(false); setAt(null); } else onBack(); } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const tipStop = hover && hover.id !== at && hover.id !== 'riley' && stops.find((s) => s.id === hover.id);
  const toggle = (on) => `${CHIP} flex items-center gap-1.5 ${on ? 'border-p1/60 bg-p1/20 text-p1' : 'border-stroke bg-surface/80 text-mute hover:text-txt'}`;
  const f = stop && figs(stop);
  const one = stop?.agents.length === 1 ? stop.agents[0] : null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-bg">
      <div ref={stage} className="absolute inset-0" />
      <div ref={marks} hidden>{stops.map((s) => <s.Ico key={s.id} size={256} color="#ffffff" strokeWidth={1.6} />)}</div>

      <div className={`pointer-events-none absolute inset-0 isolate overflow-hidden transition-opacity duration-300 ${leaving ? 'opacity-0' : ''}`}>
        <button ref={pin('riley')} onClick={() => pick('riley')} onPointerEnter={() => scene.current?.setOver('riley')} onPointerLeave={() => scene.current?.setOver(null)}
          title="Start a new chat" className={TAG} style={{ opacity: 0 }}>
          <span className="flex items-center gap-1.5 text-xs font-medium tracking-[0.22em]"><Sparkles size={12} className="text-p1" />Reem</span>
          <span className="text-[10px] tracking-[0.12em] text-mute">New chat</span>
        </button>
        {stops.map((s) => {
          const w = figs(s).week;
          return (
            <button key={s.id} ref={pin(s.id)} onClick={() => pick(s.id)} onPointerEnter={() => scene.current?.setOver(s.id)} onPointerLeave={() => scene.current?.setOver(null)}
              className={TAG} style={{ opacity: 0 }}>
              <span className="text-xs font-medium tracking-[0.18em]">{s.label}</span>
              <span className="text-[10px] tracking-[0.12em] text-mute">{w ? `${w} chat${w === 1 ? '' : 's'} this week` : 'Quiet this week'}</span>
            </button>
          );
        })}
      </div>

      <header className={`pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-center gap-2 px-4 pb-3 pt-safe transition-opacity duration-300 md:px-8 ${leaving ? 'invisible opacity-0' : ''}`}>
        <div className="pointer-events-auto flex items-center gap-2 pt-1">
          <button onClick={onBack} aria-label="Back" className="-ml-2 grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><ChevronLeft size={22} /></button>
          <h1 className="text-lg font-light">Your team</h1>
          <span className="text-xs text-mute">{agents.length} agents</span>
        </div>
        <div className="pointer-events-auto ml-auto flex flex-wrap items-center justify-end gap-2 pt-1">
          <button onClick={() => { if (touring) return setTouring(false); setTouring(true); if (!at && stops[0]) stand(stops[0].id); return undefined; }} aria-pressed={touring}
            className={`${CHIP} flex items-center gap-1.5 ${touring ? 'border-p1/60 bg-p1/20 text-p1' : 'border-transparent bg-gradient-to-br from-p1 to-p2 font-medium text-white shadow-lg shadow-p1/25'}`}>
            {touring ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Meet the team</>}
          </button>
          {canSpeak && <button onClick={speak} aria-pressed={voice} title="Read it aloud" className={toggle(voice)}>{voice ? <Volume2 size={14} /> : <VolumeX size={14} />} Voice</button>}
          <button onClick={() => setSpin(!spin)} aria-pressed={spin && !at} disabled={!!at} className={`${toggle(spin && !at)} disabled:opacity-50`}><RotateCw size={14} /> Turn</button>
          <button onClick={() => { setTouring(false); setAt(null); scene.current?.setFocus(null); }} className={toggle(false)}><ScanEye size={14} /> See all</button>
        </div>
      </header>

      {tipStop && (
        <div className="pointer-events-none fixed z-30 -translate-x-1/2 -translate-y-full rounded-xl border border-stroke bg-surface px-3 py-2 text-xs shadow-xl" style={{ left: hover.x, top: hover.y - 14 }}>
          <p className="font-medium">{tipStop.name}</p>
        </div>
      )}

      {stop && !leaving && (
        <div key={stop.id} className={`${PANEL} absolute inset-x-3 bottom-3 max-h-[60%] animate-[rise_0.35s_ease-out] overflow-y-auto p-4 text-sm md:inset-x-auto md:bottom-auto md:right-6 md:top-24 md:w-80`}>
          <div className="flex items-start gap-3">
            <span className={`grid size-11 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white shadow-lg ${stop.tw}`}><stop.Ico size={19} strokeWidth={1.75} /></span>
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium leading-snug">{stop.name}</p>
              <p className="text-xs text-mute">{one ? modelName(one.model) : `${stop.agents.length} agents`} · {index + 1} of {stops.length}</p>
            </div>
            <button onClick={() => { setTouring(false); setAt(null); }} aria-label="Step back" className="-mr-1.5 -mt-1.5 grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={16} /></button>
          </div>
          <p className="mt-3 text-[13px] leading-relaxed text-txt/85">{stop.about}</p>
          <dl className="mt-3 space-y-1.5 border-t border-stroke pt-3 text-xs">
            <div className="flex justify-between gap-3"><dt className="text-mute">Chats this week</dt><dd className="tabular-nums">{f.week || 'None'}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-mute">Last answered</dt><dd>{ago(f.last)}</dd></div>
          </dl>
          {one && one.starters?.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {one.starters.slice(0, 3).map((q) => <button key={q} onClick={() => { setLeaving(true); onChat(`@${one.name} ${q}`); }} className={`${toggle(false)} text-left`}>{q}</button>)}
            </div>
          )}
          {!one && (
            <div className="mt-3 space-y-1.5">
              {stop.agents.map((a) => (
                <button key={a.id} onClick={() => chat(a, stop.id)} className="flex w-full items-center justify-between gap-2 rounded-xl border border-stroke px-3 py-2 text-left text-xs hover:bg-white/[0.06]">
                  <span className="min-w-0 truncate">{shortName(a.name)}</span>
                  <span className="shrink-0 text-mute">{busy[a.id]?.chats ? `${busy[a.id].chats} this week` : ''} <ArrowRight size={12} className="inline" /></span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-4 flex items-center gap-2">
            <button onClick={() => { setTouring(false); move(-1); }} aria-label="The agent before" className="grid size-9 shrink-0 place-items-center rounded-full border border-stroke text-mute hover:text-txt"><ChevronLeft size={16} /></button>
            {one ? (
              <button onClick={() => chat(one, stop.id)} className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 transition active:scale-[0.98]">
                <span className="truncate">Chat with {stop.label}</span> <ArrowRight size={15} className="shrink-0" />
              </button>
            ) : <span className="flex-1" />}
            <button onClick={() => { setTouring(false); move(1); }} aria-label="The next agent" className="grid size-9 shrink-0 place-items-center rounded-full border border-stroke text-mute hover:text-txt"><ChevronRight size={16} /></button>
          </div>
        </div>
      )}

      <div className={`absolute inset-x-0 bottom-3 flex flex-col items-center gap-2 px-3 ${stop ? 'max-md:hidden' : ''} ${leaving ? 'hidden' : ''}`}>
        {!stop && <p className="pointer-events-none text-center text-xs text-mute">Tap an agent to fly to it, drag to look around, or meet the team. Reem, in the middle, starts a new chat.</p>}
        <nav aria-label="Agents" className={`${PANEL} flex max-w-full gap-1 overflow-x-auto p-1.5`}>
          {stops.map((s) => (
            <button key={s.id} onClick={() => { setTouring(false); stand(s.id); }} aria-label={s.name} title={s.name} aria-current={s.id === at ? 'true' : undefined}
              className={`relative grid size-10 shrink-0 place-items-center rounded-full transition ${s.id === at ? 'bg-white/15' : 'hover:bg-white/10'}`}>
              <span className={`grid size-7 place-items-center rounded-full bg-gradient-to-br text-white transition ${s.tw} ${s.id === at ? 'scale-110' : at ? 'opacity-60' : ''}`}><s.Ico size={14} strokeWidth={1.75} /></span>
            </button>
          ))}
        </nav>
      </div>

      <div className={`absolute inset-0 z-40 bg-bg transition-opacity duration-500 ${leaving ? 'opacity-45' : 'pointer-events-none opacity-0'}`} />
    </div>
  );
}
