import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, Bot, Mail, Volume2 } from 'lucide-react';
import Orb from '../Orb';
import Inbox from './Inbox';
import { CountUp, Typed, ASKS, speak } from './parts';

/**
 * Cinematic: Reem presents the day like a keynote. A large orb, the greeting in big type, and
 * one story at a time on a stage under it (what to do first, each urgent item, what the team
 * did, the mail), moving on by itself every few seconds. The four numbers sit underneath.
 */
export default function Cinematic({ m, orb, onAsk, onOpenPanel, asks = ASKS }) {
  const { b } = m;
  const slides = useMemo(() => [
    { key: 'advice', kicker: 'Reem suggests', icon: Sparkles, tone: 'p1', title: b.advice, action: { label: 'What needs me most?', run: () => onAsk(ASKS[0]) } },
    ...m.priority.slice(0, 3).map((p, i) => ({ key: p.key, kicker: `Priority ${i + 1}`, icon: p.icon, tone: p.tone, title: p.title, sub: p.sub, action: { label: 'Open', run: p.run } })),
    ...(m.worked ? [{
      key: 'team', kicker: 'While you were away', icon: Bot, tone: 'ok', big: m.worked, title: `things done by your AI team`,
      sub: m.team.slice(0, 3).map((g) => `${g.title} ${g.count}`).join(' · '), action: { label: 'Open the office', run: () => onOpenPanel('office') },
    }] : []),
    ...(m.mail.received ? [{
      key: 'mail', kicker: 'Shared mailbox', icon: Mail, tone: 'p3', big: m.mail.received, title: 'emails came in today',
      sub: `Reem passed ${m.mail.passed} to the right person`, action: { label: 'See them', run: () => onOpenPanel('mailrouting') },
    }] : []),
  ], [b.advice, m, onAsk, onOpenPanel]);

  const [i, setI] = useState(0);
  const [hold, setHold] = useState(false);
  useEffect(() => {
    if (hold || slides.length < 2) return undefined;
    const t = setTimeout(() => setI((x) => (x + 1) % slides.length), 6500);
    return () => clearTimeout(t);
  }, [i, hold, slides.length]);
  const s = slides[i % slides.length];
  const go = (d) => setI((x) => (x + d + slides.length) % slides.length);

  return (
    <div className="cin w-full text-center">
      <div className="cin-glow" aria-hidden />
      <div className="bf-rise mx-auto w-[min(56vw,230px)]"><Orb state={orb} /></div>
      <p className="bf-rise bf-d1 mt-5 text-xs uppercase tracking-[0.3em] text-mute">{m.today}</p>
      <h1 className="bf-rise bf-d1 cin-title mt-2">{b.greeting}.</h1>
      <p className="bf-rise bf-d1 mt-2 text-[15px] text-mute">
        {m.needs ? <>Today, <b className="font-medium text-txt">{m.needs} {m.needs === 1 ? 'thing needs' : 'things need'} you</b>. Here is what matters.</> : 'Nothing is waiting on you.'}
        <button onClick={() => speak(`${b.greeting}. ${b.advice}`)} className="ml-2 inline-flex translate-y-0.5 items-center text-p1 hover:underline" title="Hear it"><Volume2 size={15} /></button>
      </p>

      {/* the stage: one story at a time */}
      <section className="bf-rise bf-d2 cin-stage mx-auto mt-7" onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)}>
        <button onClick={() => go(-1)} aria-label="Previous" className="cin-nav left-2"><ChevronLeft size={18} /></button>
        <div key={s.key} className={`cin-slide bf-tone-${s.tone}`}>
          <span className="cin-kicker"><s.icon size={14} /> {s.kicker}</span>
          {s.big !== undefined && <b className="cin-big"><CountUp to={s.big} /></b>}
          <p className={s.big !== undefined ? 'cin-line' : 'cin-headline'}>{s.key === 'advice' ? <Typed text={s.title} speed={18} /> : s.title}</p>
          {s.sub && <p className="mt-1 truncate text-sm text-mute">{s.sub}</p>}
          {s.action && <button onClick={s.action.run} className="cin-act">{s.action.label} <ChevronRight size={15} /></button>}
        </div>
        <button onClick={() => go(1)} aria-label="Next" className="cin-nav right-2"><ChevronRight size={18} /></button>
        <div className="cin-dots">
          {slides.map((x, k) => <button key={x.key} onClick={() => setI(k)} aria-label={`Show ${k + 1}`} className={k === i % slides.length ? 'on' : ''}>{k === i % slides.length && !hold && <i key={i} />}</button>)}
        </div>
      </section>

      {/* the four numbers */}
      <section className="bf-rise bf-d3 mx-auto mt-6 grid max-w-3xl grid-cols-2 gap-3 sm:grid-cols-4">
        {m.stats.map((x) => (
          <button key={x.key} onClick={x.run} className={`cin-stat bf-tone-${x.tone}`}>
            <b><CountUp to={x.n} /></b>
            <span>{x.label}</span>
          </button>
        ))}
      </section>

      {m.inbox && <div className="bf-rise bf-d3 mt-6"><Inbox inbox={m.inbox} onAsk={onAsk} /></div>}

      <section className="bf-rise bf-d3 mt-6 flex flex-wrap justify-center gap-2">
        {asks.map((q) => <button key={q} onClick={() => onAsk(q)} className="bf-ask"><Sparkles size={13} /> {q}</button>)}
      </section>
    </div>
  );
}
