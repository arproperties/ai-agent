import { useEffect, useState } from 'react';
import { Volume2, Square, ChevronRight, ClipboardCheck, MessageSquareReply, Mail, Sparkles } from 'lucide-react';
import HudCore from './HudCore';
import Inbox from './Inbox';
import { CountUp, Typed, ASKS, useClock, ago, speak } from './parts';

const READ_ICONS = { cards: ClipboardCheck, tenants: MessageSquareReply, mail: Mail, team: Sparkles };

/**
 * Command: Reem as a Jarvis-style heads-up display. Always dark (a screen inside the app),
 * electric cyan with amber and red only for what needs him, a 3D particle core in the middle
 * with the day's four numbers wired to it, the priority queue on the left, the AI crew and its
 * live log on the right. Powers on with a short boot sequence, once per session.
 */
const SHOW_DISPLAY = false;

export default function Command({ m, orb, onAsk, onOpenPanel, asks = ASKS, tools = null }) {
  const { b } = m;
  const now = useClock();
  const [booting, setBooting] = useState(() => !sessionStorage.getItem('reem:hud-booted'));
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    if (!booting) return undefined;
    const t = setTimeout(() => { setBooting(false); sessionStorage.setItem('reem:hud-booted', '1'); }, 2300);
    return () => clearTimeout(t);
  }, [booting]);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const say = () => {
    if (speaking) { window.speechSynthesis?.cancel(); setSpeaking(false); return; }
    const top = m.priority.slice(0, 3).map((p) => p.title).join('. ');
    if (speak(`${b.greeting}. ${m.needs ? `${m.needs} things need you.` : 'Nothing is waiting on you.'} ${b.advice} ${top ? `First: ${top}.` : ''}`)) {
      setSpeaking(true);
      const iv = setInterval(() => { if (!window.speechSynthesis.speaking) { setSpeaking(false); clearInterval(iv); } }, 400);
    }
  };

  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dubai' });
  const date = now.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai' }).toUpperCase();
  const max = Math.max(1, ...m.team.map((g) => g.count));
  // "Need you" is the number in the core itself; the four around it break it down.
  const [, n2, n3, n4] = m.stats;
  const n1 = { key: 'cards', n: m.w.cards.total, label: 'Approvals', sub: 'waiting for your OK', tone: 'p2', run: () => onOpenPanel('needsyou') };

  return (
    <div className="hud w-full text-left">
      <i className="hud-c tl" /><i className="hud-c tr" /><i className="hud-c bl" /><i className="hud-c br" />
      <div className="hud-scan" aria-hidden />

      {booting && (
        <div className="hud-boot" aria-hidden>
          <p><Typed text="> INITIALIZING REEM CORE" speed={18} caret="hud-caret" /></p>
          <p style={{ animationDelay: '0.5s' }}>&gt; LINKING SAIFSYS · MAIL · SHELF ........ OK</p>
          <p style={{ animationDelay: '0.9s' }}>&gt; {m.team.length} AI EMPLOYEES ONLINE</p>
          <p style={{ animationDelay: '1.3s' }} className="text-[var(--hud-ok)]">&gt; BRIEFING READY</p>
        </div>
      )}

      {/* top bar */}
      <header className="hud-top">
        <b className="tracking-[0.3em]">REEM <span className="text-[var(--hud-dim)]">//</span> COMMAND</b>
        <span className="hidden sm:inline text-[var(--hud-dim)]">{date}</span>
        <span className="ml-auto tabular-nums">{time} <span className="text-[var(--hud-dim)]">DXB</span></span>
        <span className="hud-online"><i />ALL SYSTEMS ONLINE</span>
        {tools && <span className="hud-tools">{tools}</span>}
      </header>

      {/* The quick questions sit at the top, right under the bar (the boss asked, 2026-12-22). */}
      <footer className="hud-asks">
        {asks.map((q) => <button key={q} onClick={() => onAsk(q)} className="hud-btn">[ {q.toUpperCase()} ]</button>)}
      </footer>

      {/* Hidden for now (2026-12-22): the boss wants the sorted inbox first. Set
          SHOW_DISPLAY back to true to bring the queue, core, numbers and crew back. */}
      {SHOW_DISPLAY && <div className={`hud-body ${booting ? 'hud-dim' : 'hud-on'}`}>
        {/* left: the priority queue */}
        <section className="hud-panel hud-left">
          <h3>PRIORITY QUEUE <span>{String(m.priority.length).padStart(2, '0')}</span></h3>
          {m.priority.length === 0 && <p className="py-6 text-center text-xs text-[var(--hud-dim)]">QUEUE CLEAR</p>}
          {m.priority.map((p, i) => (
            <button key={p.key} onClick={p.run} className={`hud-row hud-${p.tone === 'bad' ? 'alert' : p.tone === 'warn' ? 'warn' : 'info'}`}>
              <span className="hud-idx">{String(i + 1).padStart(2, '0')}</span>
              <span className="min-w-0 flex-1">
                <b className="block truncate">{p.short.toUpperCase()}</b>
                {p.sub && <span className="block truncate text-[11px] text-[var(--hud-dim)]">{p.sub}</span>}
              </span>
              <ChevronRight size={14} className="shrink-0 opacity-60" />
            </button>
          ))}
        </section>

        {/* centre: the core, the greeting and Reem's advice */}
        <section className="hud-center">
          <div className="hud-core">
            <svg className="hud-rings" viewBox="0 0 400 400" aria-hidden>
              <circle cx="200" cy="200" r="190" className="hud-tick" />
              <circle cx="200" cy="200" r="172" className="hud-seg" />
              <circle cx="200" cy="200" r="158" className="hud-thin" />
              <path d="M200 10 A190 190 0 0 1 390 200" className="hud-arc" />
            </svg>
            <HudCore state={orb} speaking={speaking} className="hud-canvas" />
            <div className="hud-pct"><CountUp to={m.needs} /><span>NEED YOU</span></div>
          </div>

          <div className="hud-voice">
            <p className="hud-greet">{b.greeting.toUpperCase()}</p>
            <p className="hud-advice"><span className="text-[var(--hud-dim)]">REEM ›</span> <Typed text={b.advice} speed={20} caret="hud-caret" /></p>
            <div className="mt-3 flex items-center justify-center gap-3">
              <div className={`hud-wave ${speaking ? 'on' : ''}`} aria-hidden>{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ animationDelay: `${(i % 7) * 0.09}s` }} />)}</div>
              <button onClick={say} className="hud-btn">{speaking ? <Square size={13} /> : <Volume2 size={14} />} {speaking ? 'STOP' : 'HEAR BRIEFING'}</button>
            </div>
          </div>
        </section>

        {/* right: the day's four numbers, then the crew and its live log */}
        <div className="hud-side">
            {/* The four numbers, two by two, in the space beside the core (under it on a phone). */}
            <div className="hud-reads">
              {[n1, n2, n3, n4].map((s) => (
                <button key={s.key} onClick={s.run} className={`hud-read hud-t-${s.tone}`}>
                  <i className="hud-read-ic">{(() => { const Ic = READ_ICONS[s.key] || Sparkles; return <Ic size={16} />; })()}</i>
                  <span className="hud-read-tx">
                    <b><CountUp to={s.n} /></b>
                    <span>{s.label}</span>
                    <em>{s.sub}</em>
                  </span>
                </button>
              ))}
            </div>

        <section className="hud-panel hud-right">
          <h3>AI CREW · LIVE <span>{String(m.worked).padStart(3, '0')}</span></h3>
          {m.team.length === 0 && <p className="py-6 text-center text-xs text-[var(--hud-dim)]">STANDING BY</p>}
          {m.team.slice(0, 6).map((g) => (
            <button key={g.key} onClick={() => onOpenPanel('office')} className="hud-crew" title={g.latest?.text}>
              <span className="flex items-center justify-between gap-2">
                <b className="truncate">{g.title.toUpperCase()}</b>
                <span className="tabular-nums">{String(g.count).padStart(2, '0')}</span>
              </span>
              <span className="hud-bar"><i style={{ width: `${(g.count / max) * 100}%` }} /></span>
            </button>
          ))}
          {m.recent.length > 0 && (
            <div className="hud-log">
              {m.recent.slice(0, 5).map((r, i) => (
                <p key={`${r.at}-${i}`} className={i === 0 ? 'text-[var(--hud-cyan)]' : ''}>
                  <span className="text-[var(--hud-dim)]">[{ago(r.at)}]</span> {r.who}: {i === 0 ? <Typed text={r.text} speed={16} caret="hud-caret" /> : r.text}
                </p>
              ))}
            </div>
          )}
        </section>
        </div>
      </div>}

      {/* The boss's inbox, sorted by Reem: full width under the display, Needs you first. */}
      {m.inbox && <div className={`hud-inbox-wrap ${booting ? 'hud-dim' : 'hud-on'}`}><Inbox inbox={m.inbox} onAsk={onAsk} hud /></div>}

      {m.ars && (
        <div className="hud-strip">
          <b>ARS</b> {m.ars.occupancy_percent}% OCCUPIED · {m.ars.arrivals_today?.total || 0} ARRIVING · {m.ars.departures_today?.total || 0} LEAVING · {m.ars.in_house?.total || 0} IN HOUSE
        </div>
      )}

    </div>
  );
}
