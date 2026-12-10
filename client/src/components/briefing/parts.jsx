import { useEffect, useRef, useState } from 'react';
import { Scale, FileWarning, ListTodo, Building2, ClipboardCheck, MessageSquareReply, Radio, Mail } from 'lucide-react';

/**
 * What every briefing style shows, worked out once from /api/briefing and the app's own
 * to-dos and documents: the counts, the first things to do, the team. The styles (Command,
 * Aurora, Cinematic) only draw it differently.
 */
export function buildModel(b, { dueNow, expiring = [], expiryOf, onOpenPanel, onOpenLists, onOpenFiles, onAsk }) {
  const w = b.waiting;
  const docs = expiring.length;
  const todos = dueNow?.count || 0;
  const disputes = w.renewals.items.filter((r) => r.dispute).length;
  // The boss's own inbox, sorted by Reem (phase 2): urgent emails lead the queue.
  const inbox = b.inbox?.connected && b.inbox.on ? b.inbox : null;
  const mailNeeds = inbox?.needs || [];
  const urgentMail = mailNeeds.filter((i) => i.urgent);
  const toInbox = () => document.getElementById('reem-inbox')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const openMail = (i) => onAsk?.(`Open the email from ${i.from} "${i.subject}" [id: ${i.email_id}] and tell me in short what it says and what I should do.`);
  const needs = w.cards.total + w.renewals.total + w.tenants + w.notes.total + todos + docs + mailNeeds.length;
  const worked = b.away.reduce((n, g) => n + g.count, 0);
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Dubai' });
  const otherMail = mailNeeds.length - urgentMail.length;
  const priority = [
    ...urgentMail.slice(0, 2).map((i) => ({ key: `m${i.id}`, icon: Mail, tone: 'bad', title: `Urgent email from ${i.from}: ${i.reason}`, short: `Urgent · ${i.from}`, sub: i.reason, run: () => openMail(i) })),
    ...(otherMail > 0 ? [{ key: 'mail', icon: Mail, tone: 'p1', title: otherMail === 1 ? '1 email needs your answer' : `${otherMail} emails need your answer`, short: `${otherMail} ${otherMail === 1 ? 'email needs' : 'emails need'} you`, sub: mailNeeds.filter((i) => !i.urgent).slice(0, 2).map((i) => i.from).join(' · '), run: toInbox }] : []),
    ...w.renewals.items.filter((r) => r.dispute).map((r) => ({ key: `r${r.id}`, icon: Scale, tone: 'bad', title: `${r.title} disputes the offer`, short: `${r.title} · dispute`, sub: r.tenant, run: () => onOpenPanel('renewals', r.id) })),
    ...(w.cards.total ? [{ key: 'cards', icon: ClipboardCheck, tone: 'p1', title: w.cards.total === 1 ? w.cards.items[0].label : `${w.cards.total} things wait for your OK`, short: `${w.cards.total} approvals waiting`, sub: w.cards.items.slice(0, 2).map((i) => i.title || i.label).join(' · '), run: () => onOpenPanel('needsyou') }] : []),
    ...(docs ? [{ key: 'docs', icon: FileWarning, tone: expiring.some((d) => expiryOf(d)?.gone) ? 'bad' : 'warn', title: docs === 1 ? '1 document needs attention' : `${docs} documents need attention`, short: `${docs} documents expiring`, sub: `${expiryOf(expiring[0])?.label || ''} · ${expiring[0].title || expiring[0].name}`, run: onOpenFiles }] : []),
    ...w.renewals.items.filter((r) => !r.dispute).map((r) => ({ key: `r${r.id}`, icon: Building2, tone: 'warn', title: `${r.title}: ${r.why}`, short: `${r.title} · ${r.why}`, sub: r.tenant, run: () => onOpenPanel('renewals', r.id) })),
    ...(w.tenants ? [{ key: 'tc', icon: MessageSquareReply, tone: 'p1', title: w.tenants === 1 ? '1 tenant reply ready to send' : `${w.tenants} tenant replies ready to send`, short: `${w.tenants} tenant replies`, sub: 'Tenant care', run: () => onOpenPanel('tenantcare') }] : []),
    ...(w.notes.total ? [{ key: 'notes', icon: ClipboardCheck, tone: 'p1', title: w.notes.total === 1 ? '1 report note to send' : `${w.notes.total} report notes to send`, short: `${w.notes.total} report notes`, sub: w.notes.first?.name, run: () => onOpenPanel('reportchecks') }] : []),
    ...(todos ? [{ key: 'todos', icon: ListTodo, tone: 'p1', title: dueNow.label, short: dueNow.label, sub: dueNow.first, run: onOpenLists }] : []),
  ].slice(0, 5);
  return {
    b, w, docs, todos, disputes, needs, worked, today, priority, inbox,
    mail: { received: b.mail?.received || 0, passed: b.mail?.passed || 0 },
    team: b.away, recent: b.recent || [], ars: b.ars?.summary || null,
    // The four numbers every style leads with.
    stats: [
      { key: 'needs', n: needs, label: 'Need you', sub: needs ? 'waiting on you' : 'all clear', tone: needs ? 'p2' : 'ok', run: () => onOpenPanel('needsyou') },
      { key: 'renewals', n: w.renewals.total, label: 'Renewals', sub: disputes ? `${disputes} in dispute` : 'no disputes', tone: disputes ? 'bad' : 'warn', run: () => onOpenPanel('renewals') },
      inbox
        ? { key: 'mail', n: mailNeeds.length, label: 'Emails need you', sub: urgentMail.length ? `${urgentMail.length} urgent · ${inbox.today?.total || 0} new today` : `${inbox.today?.total || 0} new today, sorted`, tone: urgentMail.length ? 'bad' : 'p3', run: toInbox }
        : { key: 'mail', n: b.mail?.received || 0, label: 'Emails today', sub: `${b.mail?.passed || 0} routed by Reem`, tone: 'p3', run: () => onOpenPanel('mailrouting') },
      { key: 'team', n: worked, label: 'Done by Reem', sub: `${b.away.length} AI ${b.away.length === 1 ? 'employee' : 'employees'}`, tone: 'ok', run: () => onOpenPanel('office') },
    ],
  };
}

export const ASKS = ['What needs me most today?', 'Anything new in my inbox?', 'What did my team do today?'];

/** Reem reads the briefing aloud, with the browser's own voice (free, nothing sent anywhere). */
export function speak(text) {
  const s = window.speechSynthesis;
  if (!s) return false;
  s.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = s.getVoices().find((x) => /en-GB|en-US/.test(x.lang) && /female|zira|aria|jenny|libby|sonia|samantha/i.test(x.name))
    || s.getVoices().find((x) => /^en/.test(x.lang));
  if (v) u.voice = v;
  u.rate = 1.02;
  s.speak(u);
  return true;
}

/** Text that types itself out, as if Reem is saying it now. */
export function Typed({ text = '', speed = 22, caret = 'bf-caret' }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setN(text.length); return undefined; }
    setN(0);
    const t = setInterval(() => setN((x) => { if (x >= text.length) { clearInterval(t); return x; } return x + 1; }), speed);
    return () => clearInterval(t);
  }, [text, speed]);
  return <>{text.slice(0, n)}{n < text.length && <span className={caret} />}</>;
}

/** A number that counts up to its value. */
export function CountUp({ to = 0, ms = 900, pad = 0 }) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      setV(Math.round(a + (to - a) * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(step); else from.current = to;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return <>{pad ? String(v).padStart(pad, '0') : v}</>;
}

/** A progress ring in the current text colour. */
export function Ring({ value, size = 38, stroke = 3.5 }) {
  const r = size / 2 - stroke;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, value)))} transform={`rotate(-90 ${size / 2} ${size / 2})`} className="bf-ring-arc" />
    </svg>
  );
}

/** The team's latest actions, one at a time, typed out as they come. */
export function Ticker({ items, className = 'bf-ticker' }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (items.length < 2) return undefined;
    const t = setInterval(() => setI((x) => (x + 1) % items.length), 4200);
    return () => clearInterval(t);
  }, [items.length]);
  const it = items[i];
  if (!it) return null;
  return (
    <div className={className}>
      <Radio size={13} className="shrink-0 text-ok" />
      <span className="min-w-0 flex-1 truncate text-xs">
        <b className="font-medium">{it.who}</b> <span className="opacity-60">· {ago(it.at)} ·</span> <Typed key={`${i}-${it.at}`} text={it.text} speed={14} />
      </span>
    </div>
  );
}

/** The Dubai clock, ticking. */
export function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return now;
}

/** "2:15 pm" today, "yesterday 6 pm", or "Mon 9 am". */
export function sinceLabel(at) {
  if (!at) return 'this morning';
  const d = new Date(at * 1000);
  const day = (x) => x.toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Dubai' }).replace(':00', '').toLowerCase();
  const now = new Date();
  if (day(d) === day(now)) return time;
  if (day(d) === day(new Date(now.getTime() - 86400000))) return `yesterday ${time}`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'Asia/Dubai' })} ${time}`;
}

export function ago(at) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
