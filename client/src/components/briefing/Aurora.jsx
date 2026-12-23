import { Sparkles, ChevronRight, ClipboardCheck, Building2, Mail, Zap, Bot, MessageSquareReply } from 'lucide-react';
import Orb from '../Orb';
import Inbox from './Inbox';
import { CountUp, Typed, Ticker, Ring, ASKS, sinceLabel } from './parts';

/** Aurora: soft glass and colour clouds, the orb with the day's numbers floating around it. */
export default function Aurora({ m, orb, onAsk, onOpenPanel, asks = ASKS }) {
  const { b, w } = m;
  const satellites = [
    { n: m.needs, label: 'need you', tone: m.needs ? 'p2' : 'ok' },
    { n: m.worked, label: 'done by Reem', tone: 'ok' },
    { n: m.mail.received, label: 'emails today', tone: 'p3' },
    { n: w.tenants, label: 'tenant replies', tone: w.tenants ? 'warn' : 'ok' },
  ];
  return (
    <div className="bf w-full text-left">
      <div className="bf-aurora" aria-hidden />

      <section className="bf-rise relative grid items-center gap-6 md:grid-cols-[minmax(0,300px)_1fr] md:gap-10">
        <div className="bf-orbit mx-auto">
          <Orb state={orb} className="bf-orb" />
          <div className="bf-ring" aria-hidden />
          <div className="bf-sats">
            {satellites.map((s, i) => (
              <div key={s.label} className="bf-sat" style={{ '--i': i }}>
                <div className={`bf-sat-pill bf-tone-${s.tone}`}><b><CountUp to={s.n} /></b><span>{s.label}</span></div>
              </div>
            ))}
          </div>
        </div>
        <div className="min-w-0 text-center md:text-left">
          <div className="flex items-center justify-center gap-2 md:justify-start">
            <span className="bf-live"><i /> LIVE</span>
            <span className="text-xs uppercase tracking-[0.18em] text-mute">{m.today}</span>
          </div>
          <h1 className="bf-title mt-2">{b.greeting}.</h1>
          <p className="mt-1 text-[15px] text-mute">
            {m.needs ? <>Here is your day. <b className="font-medium text-txt">{m.needs} {m.needs === 1 ? 'thing needs' : 'things need'} you.</b></> : 'Everything is under control. Nothing is waiting on you.'}
          </p>
          <div className="bf-say rb-glow mt-5">
            <span className="bf-say-icon"><Sparkles size={15} /></span>
            <p className="min-w-0 flex-1 text-[15px] leading-snug"><Typed text={b.advice} /></p>
          </div>
        </div>
      </section>

      <section className="bf-rise bf-d1 mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile tone="p2" icon={ClipboardCheck} n={w.cards.total} label="Waiting for your OK" sub={w.cards.items[0] ? `Oldest: ${w.cards.items[0].waiting_days} days` : 'All clear'} onClick={() => onOpenPanel('needsyou')} />
        <Tile tone={w.tenants ? 'warn' : 'ok'} icon={MessageSquareReply} n={w.tenants} label="Tenant replies" sub={w.tenants ? 'Ready to send' : 'None waiting'} onClick={() => onOpenPanel('tenantcare')} />
        <Tile tone="p3" icon={Mail} n={m.mail.received} label="Emails today" sub={`${m.mail.passed} routed by Reem`} ring={m.mail.received ? m.mail.passed / m.mail.received : 0} onClick={() => onOpenPanel('mailrouting')} />
        <Tile tone="ok" icon={Zap} n={m.worked} label="Tasks done by Reem" sub={`by ${m.team.length} AI ${m.team.length === 1 ? 'employee' : 'employees'}`} onClick={() => onOpenPanel('office')} />
      </section>

      {m.ars && (
        <button onClick={() => onAsk('Give me the ARS summary for today')} className="bf-rise bf-d1 bf-strip mt-3">
          <Building2 size={15} className="shrink-0 text-p3" />
          <b className="font-medium">ARS today</b>
          <span className="text-mute">{m.ars.occupancy_percent}% occupied · {m.ars.arrivals_today?.total || 0} arriving · {m.ars.departures_today?.total || 0} leaving · {m.ars.in_house?.total || 0} staying</span>
          <ChevronRight size={15} className="ml-auto shrink-0 text-mute" />
        </button>
      )}

      <section className="bf-rise bf-d2 mt-6 grid gap-4 lg:grid-cols-[1.15fr_1fr]">
        <Panel title="Do these first" icon={Zap}>
          {m.priority.length === 0
            ? <p className="px-1 py-6 text-center text-sm text-mute">Nothing is waiting on you. 🎉</p>
            : m.priority.map((p, i) => <Priority key={p.key} icon={p.icon} tone={p.tone} title={p.title} short={p.short} sub={p.sub} run={p.run} n={i + 1} />)}
        </Panel>
        <Panel title="Your AI team" icon={Bot} action={{ label: 'Open the office', run: () => onOpenPanel('office') }}>
          {m.team.length === 0
            ? <p className="px-1 py-6 text-center text-sm text-mute">Quiet since {sinceLabel(b.since)}. Your team is on watch.</p>
            : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {m.team.slice(0, 6).map((g) => (
                    <button key={g.key} onClick={() => onOpenPanel('office')} className="bf-agent" title={g.latest?.text}>
                      <span className={`bf-avatar bf-look-${g.look}`}><Bot size={16} /><i /></span>
                      <span className="min-w-0">
                        <b className="block truncate text-[13px] font-medium">{g.title}</b>
                        <span className="text-xs text-mute"><b className="font-semibold text-txt"><CountUp to={g.count} /></b> done{g.waiting ? ` · ${g.waiting} for you` : ''}</span>
                      </span>
                    </button>
                  ))}
                </div>
                <Ticker items={m.recent} />
              </>
            )}
        </Panel>
      </section>

      {m.inbox && <div className="bf-rise bf-d3 mt-6"><Inbox inbox={m.inbox} onAsk={onAsk} /></div>}

      <section className="bf-rise bf-d3 mt-6 flex flex-wrap justify-center gap-2">
        {asks.map((q) => <button key={q} onClick={() => onAsk(q)} className="bf-ask"><Sparkles size={13} /> {q}</button>)}
      </section>
    </div>
  );
}

function Tile({ tone, icon: I, n, label, sub, ring, onClick }) {
  return (
    <button onClick={onClick} className={`bf-tile bf-tone-${tone}`}>
      <span className="bf-tile-glow" aria-hidden />
      <span className="flex items-start justify-between">
        <span className="bf-tile-icon"><I size={16} /></span>
        {ring !== undefined && <span className="-mr-1 -mt-1"><Ring value={ring} /></span>}
      </span>
      <b className="bf-num"><CountUp to={n} /></b>
      <span className="block text-[13px] font-medium">{label}</span>
      <span className="block truncate text-xs text-mute">{sub}</span>
    </button>
  );
}

function Panel({ title, icon: I, action, children }) {
  return (
    <div className="bf-panel">
      <div className="mb-3 flex items-center gap-2">
        <I size={14} className="text-p1" />
        <b className="flex-1 text-xs font-semibold uppercase tracking-[0.14em] text-mute">{title}</b>
        {action && <button onClick={action.run} className="flex items-center text-xs text-p1 hover:underline">{action.label}<ChevronRight size={14} /></button>}
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

function Priority({ n, icon: I, tone, title, sub, run }) {
  return (
    <button onClick={run} className={`bf-prio bf-tone-${tone}`}>
      <span className="bf-prio-n">{n}</span>
      <span className="bf-tile-icon"><I size={15} /></span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-sm font-medium">{title}</b>
        {sub && <span className="block truncate text-xs text-mute">{sub}</span>}
      </span>
      <ChevronRight size={16} className="shrink-0 text-mute" />
    </button>
  );
}
