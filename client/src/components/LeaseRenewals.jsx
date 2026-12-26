import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExternalLink, Loader2, AlertTriangle, Send, Check, X, Mail, Inbox, FileText, ShieldCheck, ShieldAlert, Scale,
  CircleDot, Clock, ChevronLeft, Paperclip, Reply, HandCoins, Ban, Repeat, FolderDown, ArrowRight, MoreHorizontal, RefreshCw, Copy, Search, Sparkles, Trash2, Eye, EyeOff, Settings as Gear, History, BellRing, CirclePause, StickyNote, Pencil, BookOpen, ChevronDown, Bot, Flag,
} from 'lucide-react';
import { api } from '../lib/api';
import { parseRuleBook, unitKey, underAmount, withVat } from '../lib/ruleBook';
import Page from './Page';
import Sheet from './Sheet';
import Picker from './Picker';
import Avatar from './Avatar';
import Chat from './Chat';
import { pastePlain } from '../lib/pastePlain.js';
import { mailTopic, TOPICS } from '../lib/mailTopic.js';

// Lease renewals (server/leaseRenewals.js): saifsys's leases ending within 150 days, and each
// renewal run with its tenant by email from here. The person's step is Start, with the
// increase the RERA index allows; Reem then sends the offer 120 days before the end and
// answers by itself. Staff can Take over a lease and do it by hand; Reem stops by itself
// when something breaks; the master can Pause it on every lease. What it cannot answer
// comes back to a person. The renewal's timeline has the newest at the top.

const DLD_RENTAL_INDEX = 'https://dubailand.gov.ae/en/eservices/rental-index/rental-index/#/';
const aed = (n) => (n === null || n === undefined ? '' : `AED ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) : '');
// Date and time in Dubai, e.g. "30 Nov 2026, 10:06", for a mark someone must be able to trust later.
const dubaiStamp = (secs) => new Date(secs * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const when = (secs) => {
  const d = new Date(secs * 1000);
  const same = d.toDateString() === new Date().toDateString();
  return same ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const STATUS = {
  draft: ['Draft', 'warn'], scheduled: ['Offer ready', 'p1'], offer_sent: ['Offer sent', 'p1'], negotiating: ['Negotiating', 'p1'], agreed: ['Waiting for papers', 'p1'], papers_ok: ['Ready to convert', 'ok'],
  converted: ['Renewed', 'ok'], not_renewing: ['Not renewing', 'mute'], closed: ['Closed', 'mute'], notice: ['Notice sent · vacating', 'warn'],
};
const WAITING = { reply: ['Tenant replied', 'warn'], papers: ['Papers to check', 'warn'], no_answer: ['No answer', 'bad'], error: ['Problem', 'bad'] };
const CHIP = { warn: 'bg-warn/15 text-warn', p1: 'bg-p1/20 text-txt', bad: 'bg-bad/15 text-bad', ok: 'bg-ok/15 text-ok', mute: 'bg-white/10 text-mute' };
const DONE = ['converted', 'not_renewing', 'closed'];

/** What a lease's card says: its renewal's state, or how near the end is. */
function chipOf(l) {
  const r = l.renewal;
  if (r?.status === 'notice' && !r.waiting && !r.dispute) return STATUS.notice;
  if (l.hold && !r) return ['On hold', 'warn'];
  if (r?.dispute && !DONE.includes(r.status)) return ['Dispute', 'bad'];
  // Closed wins over a late email: a tenant's "we left, keys on Monday" after the end date is not work.
  if (leftAsAgreed(l)) return [`Closed · left ${day(l.end_date)}`, 'mute'];
  if (r?.waiting) return WAITING[r.waiting];
  if (r?.status === 'scheduled') return [`Sends ${day(r.sendOn)}`, 'p1'];
  if (movingOut(l)) return [l.days_left === 0 ? 'Leaves today' : `Leaves in ${l.days_left} day${l.days_left === 1 ? '' : 's'}`, l.days_left <= 30 ? 'bad' : 'warn'];
  if (r) return STATUS[r.status];
  if (l.expired) return [l.move_out_date ? `Moved out ${day(l.move_out_date)}` : `Ended ${-l.days_left} day${l.days_left === -1 ? '' : 's'} ago`, 'bad'];
  if (l.saifsys_renewal) return [`saifsys: ${l.saifsys_renewal.replace(/_/g, ' ')}`, 'mute'];
  if (l.saifsys_rejected) return ['Rejected in saifsys', 'mute'];
  return [l.days_left < 0 ? 'Ended' : l.days_left === 0 ? 'Ends today' : `${l.days_left} days`, l.days_left <= 30 ? 'bad' : l.days_left <= 90 ? 'warn' : 'mute'];
}
// Moving out: the tenant said no in Reem and the lease is still running; they leave on its end
// date. Once it ends saifsys drops it from this list and it shows under Expired.
// Legal's notice of non-renewal ('notice') is here too: everyone sees the unit is going vacant.
function movingOut(l) { return !l.expired && ['not_renewing', 'notice'].includes(l.renewal?.status) && l.days_left >= 0; }
// Closed: the end date passed and the tenant left as agreed. Shown under Done, not Expired.
function leftAsAgreed(l) { return l.renewal?.status === 'not_renewing' && l.days_left < 0; }
// Rejected: the staff rejected the renewal in saifsys, and Reem has none.
const rejected = (l) => !l.renewal && l.saifsys_rejected;
// A renewal the staff ran in saifsys, with no renewal of Reem's: tapping it shows what they did there.
const inSaifsys = (l) => !l.renewal && !!(l.saifsys_renewal || l.saifsys_rejected || l.saifsys_last);
// A finished renewal never needs anyone: renewed, closed, or the tenant left as agreed, even if
// their last email (a move-out or key-handover note) is still marked as unanswered.
const finished = (l) => leftAsAgreed(l) || ['converted', 'closed'].includes(l.renewal?.status);
// A saved offer draft is not here: it has its own Drafts tab (the user, 2026-12-23).
const needsYou = (l) => !finished(l) && !!(l.renewal?.waiting || (l.renewal?.dispute && !DONE.includes(l.renewal.status)) || l.renewal?.status === 'papers_ok');

// Needs you, most urgent first (the user, 2026-12-10): something broken, then a tenant waiting on
// us (longest wait first), then papers or a renewal only needing a tap, then a quiet tenant to
// chase, then an unsent draft. Within each, the lease ending soonest first.
function urgency(l) {
  const r = l.renewal;
  if (r.waiting === 'error') return 0;
  if (r.waiting === 'reply' || r.dispute) return 1;
  if (r.waiting === 'papers' || r.status === 'papers_ok') return 2;
  if (r.waiting === 'no_answer') return 3;
  return 4;
}
const byUrgency = (a, b) => urgency(a) - urgency(b)
  || (urgency(a) === 1 ? (a.renewal.lastInAt || a.renewal.updatedAt || 0) - (b.renewal.lastInAt || b.renewal.updatedAt || 0) : 0)
  || String(a.end_date).localeCompare(String(b.end_date));
// How long the tenant has waited for us, or how long they have been quiet: on the card, so the
// oldest stands out without opening anything.
function waitLine(l) {
  const r = l.renewal;
  if (!r || !needsYou(l)) return null;
  // A dispute we already answered is not a tenant waiting on us.
  const tenantWaits = r.waiting === 'reply' || (r.dispute && !(r.lastOutAt > (r.lastInAt || 0)));
  const since = tenantWaits ? (r.lastInAt || r.updatedAt) : r.waiting === 'no_answer' ? r.lastOutAt : null;
  // We answered the tenant's last email (a dispute stays here after it): say so on the card, so
  // nobody has to open it to know the reply went (the user, 2026-12-23).
  if (!since && r.lastInAt && r.lastOutAt > r.lastInAt) {
    const d = Math.floor((Date.now() / 1000 - r.lastOutAt) / 86400);
    return [`You replied ${d < 1 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`} · waiting for the tenant`, 'text-ok'];
  }
  if (!since) return null;
  const days = Math.floor((Date.now() / 1000 - since) / 86400);
  const span = days < 1 ? 'today' : `${days} day${days === 1 ? '' : 's'}`;
  return tenantWaits
    ? [days < 1 ? 'Tenant wrote today' : `Tenant waiting ${span}`, days >= 3 ? 'text-bad' : 'text-warn']
    : [days < 1 ? 'Offer sent today' : `No reply for ${span}`, 'text-mute'];
}

const Chip = ({ c: [label, tone] }) => <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${CHIP[tone]}`}>{label}</span>;

const Btn = ({ primary, busy, children, className = '', ...p }) => (
  <button {...p} disabled={busy || p.disabled}
    className={`${primary
      ? 'bg-gradient-to-br from-p1 to-p2 font-medium text-white shadow-lg shadow-p1/25'
      : 'border border-stroke text-mute hover:text-txt'} flex items-center gap-1.5 rounded-full px-4 py-2 text-sm transition active:scale-[0.98] disabled:opacity-40 ${className}`}>
    {busy && <Loader2 size={14} className="animate-spin" />} {children}
  </button>
);

const Problem = ({ text }) => (text ? <p className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {text}</p> : null);

const Money = ({ value, onChange, placeholder = 'AED a year', autoFocus }) => (
  <input inputMode="numeric" value={value} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))} placeholder={placeholder}
    className="w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />
);

/** A number to copy with one tap, e.g. the premises or Ejari number. */
function CopyChip({ label, value }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(String(value)).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {});
  };
  return (
    <button onClick={copy} title="Copy"
      className="flex items-center gap-1.5 rounded-full bg-white/5 px-3 py-1.5 text-xs text-mute transition hover:text-txt">
      {label} <span className="text-txt">{value}</span> {done ? <Check size={12} className="text-p1" /> : <Copy size={12} />}
    </button>
  );
}

// ---------- the list ----------

export default function LeaseRenewalsPage({ onBack, open: openFirst, chat = null }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');
  const [building, setBuilding] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(openFirst || null); // a renewal's id
  const [starting, setStarting] = useState(null); // a lease to start
  const [history, setHistory] = useState(null); // a lease whose renewal the staff ran in saifsys
  const [ended, setEnded] = useState(null); // an expired lease: its emails with the tenant
  const [holding, setHolding] = useState(null); // a lease to put on hold, or one on hold to see why
  const [notice, setNotice] = useState(null); // { lease, mode: 'write' | 'sent' }: Legal's notice of non-renewal
  const [quick, setQuick] = useState(null); // an email opened straight from a card (Reply, Send offer, …)
  const [settingsOpen, setSettingsOpen] = useState(false); // the master's settings, in a sheet so they don't sit under the list
  // The Expired tab: every lease that ended unrenewed, or only those ending between two dates.
  const [expired, setExpired] = useState(null);
  const [expiredError, setExpiredError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const load = useCallback(() => api.get('/lease-renewals').then(setData).catch((e) => setError(e.message)), []);
  // The flag turns at once on screen; if saving fails the list is reloaded so it shows the truth.
  const setUrgent = (l, on) => {
    const same = (x) => x.lease_id === l.lease_id && x.end_date === l.end_date;
    setData((d) => d && { ...d, leases: d.leases.map((x) => (same(x) ? { ...x, urgent: on ? { by: null, at: Date.now() / 1000 } : null } : x)) });
    api.post('/lease-renewals/urgent', { lease_id: l.lease_id, end_date: l.end_date, on }).catch((e) => { load(); window.alert(e.message); });
  };
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const qs = new URLSearchParams({ ...(from && { from }), ...(to && { to }) }).toString();
    setExpiredError('');
    api.get(`/lease-renewals/expired${qs ? `?${qs}` : ''}`)
      .then((r) => setExpired(r.leases.map((l) => ({ ...l, expired: true }))))
      .catch((e) => { setExpired([]); setExpiredError(e.message); });
  }, [from, to]);

  if (open) return <Renewal id={open} chat={chat} onBack={() => { setOpen(null); load(); }} />;

  // Nothing further off than 120 days before its end, when the offer is due (the user, 2026-11-02).
  const all = (data?.leases || []).filter((l) => l.days_left <= data.sendAt);
  const buildings = [...new Set(all.map((l) => l.building).filter(Boolean))].sort().map((b) => ({ value: b, label: b }));
  const want = q.trim().toLowerCase();
  // The building and the search narrow the list first, so the tab counts follow them.
  const narrow = (l) => (!building || l.building === building)
    && (!want || [l.building, l.unit, l.tenant, l.premises_number, l.ejari].join(' ').toLowerCase().includes(want));
  const leases = all.filter(narrow);
  const closed = new Set(leases.filter(leftAsAgreed).map((l) => `${l.lease_id}:${l.end_date}`));
  const tabs = [
    // A month after they left, a closed one is only under Done.
    ['all', 'All', leases.filter((l) => !leftAsAgreed(l) || l.days_left >= -30)],
    // Flagged by staff, soonest end first; a finished one drops off (the user, 2026-12-26).
    ['urgent', 'Urgent', leases.filter((l) => l.urgent && !finished(l))],
    ['you', 'Needs you', leases.filter(needsYou).sort(byUrgency)],
    // Offers saved as drafts and replies someone started but did not send, in one place (the user, 2026-12-23).
    ['drafts', 'Drafts', leases.filter((l) => !finished(l) && (l.renewal?.status === 'draft' || !!l.ready_reply?.mine))],
    // Something happened on it since this person last opened it (the plan, 2026-12-17).
    ['changed', 'Changed', leases.filter((l) => l.changed && l.renewal && !DONE.includes(l.renewal.status)).sort(byUrgency)],
    ['going', 'In progress', leases.filter((l) => l.renewal && !DONE.includes(l.renewal.status) && l.renewal.status !== 'notice')],
    ['new', 'Not started', leases.filter((l) => !l.renewal && !l.saifsys_renewal && !l.saifsys_rejected && !l.hold)],
    // Staff stopped these from starting, with the reason (the user, 2026-11-28).
    ['hold', 'On hold', leases.filter((l) => l.hold && l.renewal?.status !== 'notice')],
    ['done', 'Done', leases.filter((l) => l.renewal && DONE.includes(l.renewal.status) && !movingOut(l))],
    // Soonest move-out first: the inspection and the keys to arrange.
    ['moving', 'Moving out', leases.filter(movingOut).sort((a, b) => a.days_left - b.days_left)],
    ['rejected', 'Rejected', leases.filter(rejected)],
    // Staff started these in saifsys themselves; Reem only shows where they are.
    ['saifsys', 'Initiated in saifsys', leases.filter((l) => !l.renewal && l.saifsys_renewal)],
    // Only leases nobody has dealt with: once staff record the move-out in saifsys the tenant
    // has left as planned, so it leaves this list (the user, 2026-12-05).
    ['expired', 'Expired', (expired || []).filter((l) => narrow(l) && !l.move_out_date && !closed.has(`${l.lease_id}:${l.end_date}`))],
  ];
  const shown = (tabs.find((t) => t[0] === tab) || tabs[0])[2];
  const dld = (
    <a href={DLD_RENTAL_INDEX} target="_blank" rel="noopener noreferrer"
      className="flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute transition hover:text-txt">
      Rental Index <ExternalLink size={14} />
    </a>
  );
  const head = (
    <div className="flex items-center gap-2">
      {dld}
      {data?.master && (
        <button onClick={() => setSettingsOpen(true)} aria-label="Settings" title="Settings"
          className="grid size-9 shrink-0 place-items-center rounded-full border border-stroke text-mute transition hover:text-txt">
          <Gear size={16} />
        </button>
      )}
    </div>
  );

  return (
    <Page title="Lease renewals" onBack={onBack} action={head}>
      {error ? <div className="pt-6"><Problem text={error} /></div> : !data ? (
        <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div>
      ) : (
        <div className="space-y-4 pb-8">
          {!data.inbox && <Problem text="The Tenant care inbox is not connected, so no email can go to a tenant. Connect it under Tenant care." />}
          {!data.saifsys && <Problem text="saifsys is not connected for actions, so renewals cannot be priced or saved." />}
          {data.settings?.paused && <Problem text="Reem is paused on every lease: staff do each step by hand. The master can turn it back on in Settings (the gear at the top)." />}
          <RuleBook text={data.ruleBook || ''} canEdit={!!data.master} onSaved={load} />
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="glass flex flex-1 items-center gap-2 rounded-xl px-3.5 py-2">
              <Search size={15} className="shrink-0 text-mute" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search unit, tenant, premises, Ejari…" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-mute/70" />
              {q && <button onClick={() => setQ('')} aria-label="Clear" className="text-mute hover:text-txt"><X size={14} /></button>}
            </div>
            <Picker value={building} onChange={setBuilding} options={buildings} none="All buildings" placeholder="All buildings" searchPlaceholder="Search buildings" className="sm:w-64" />
          </div>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {tabs.map(([k, label, list]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm transition ${tab === k ? 'bg-white/15 text-txt' : 'text-mute hover:text-txt'}`}>
                {label}
                <span className={`rounded-full px-1.5 text-xs ${k === 'urgent' && list.length ? 'bg-bad/20 text-bad' : k === 'you' && list.length ? 'bg-warn/20 text-warn' : 'bg-white/10'}`}>{list.length}</span>
              </button>
            ))}
          </div>
          {tab === 'expired' && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-mute">
              <span>Ended between</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="rounded-xl border border-stroke bg-black/20 px-3 py-1.5 text-txt outline-none focus:border-p1/60" />
              <span>and</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="rounded-xl border border-stroke bg-black/20 px-3 py-1.5 text-txt outline-none focus:border-p1/60" />
              {(from || to) && <button onClick={() => { setFrom(''); setTo(''); }} className="flex items-center gap-1 hover:text-txt"><X size={14} /> All dates</button>}
              {expired === null && <Loader2 size={14} className="animate-spin" />}
            </div>
          )}
          {tab === 'expired' && <Problem text={expiredError} />}
          {shown.length === 0 ? <p className="pt-12 text-center text-sm text-mute">Nothing here.</p> : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((l) => <LeaseCard key={`${l.lease_id}:${l.end_date}`} l={l} onUrgent={l.expired ? null : (on) => setUrgent(l, on)} onHold={() => setHolding(l)} onQuick={setQuick} onOpen={() => (l.renewal ? setOpen(l.renewal.id) : l.hold ? setHolding(l) : l.expired ? setEnded(l) : inSaifsys(l) ? setHistory(l) : setStarting(l))} />)}
            </ul>
          )}
        </div>
      )}
      {settingsOpen && data?.master && (
        <Sheet title="Settings" icon={<Gear size={18} className="text-mute" />} wide="text" onClose={() => setSettingsOpen(false)}>
          <Settings s={data.settings} agents={data.agents} inbox={data.inbox} onSaved={() => { load(); setSettingsOpen(false); }} />
        </Sheet>
      )}
      {quick && <Compose ask={quick} onClose={() => setQuick(null)} onSent={() => { setQuick(null); load(); }} />}
      {ended && <ExpiredSheet lease={ended} onClose={() => setEnded(null)} onSaifsys={() => { setHistory(ended); setEnded(null); }} />}
      {history && <SaifsysSheet lease={history} onClose={() => setHistory(null)} onTaken={(r) => { setHistory(null); load(); if (r?.id) setOpen(r.id); }} />}
      {starting && <StartSheet lease={starting} onClose={() => setStarting(null)} onDone={(r) => { setStarting(null); load(); if (r?.id) setOpen(r.id); }}
        onChecked={load} onHold={() => { setHolding(starting); setStarting(null); }} />}
      {holding && <HoldSheet lease={holding} onClose={() => setHolding(null)} onDone={() => { setHolding(null); load(); }}
        onNotice={(mode) => { setNotice({ lease: holding, mode }); setHolding(null); }} />}
      {notice && <NoticeSheet lease={notice.lease} mode={notice.mode} onClose={() => setNotice(null)} onDone={(r) => { setNotice(null); load(); if (r?.id) setOpen(r.id); }} />}
    </Page>
  );
}

/**
 * The one email a Needs you card can open straight from the list, so the staff need not open the
 * renewal for the easy ones (the user, 2026-12-16). Each opens the same email window as inside
 * the renewal: the person still reads it and taps Send. Steps with figures (Agree, Counter, the
 * RERA index rent) or that change saifsys stay inside the renewal.
 */
function quickStep(l) {
  const r = l.renewal;
  if (!r || finished(l)) return null;
  if (r.status === 'draft') return r.draft?.ask ? { label: 'Send offer', icon: Send, ask: r.draft.ask } : null;
  if (!needsYou(l)) return null;
  if (r.disputeReminder) return { label: 'Send reminder', icon: BellRing, ask: { id: r.id, action: 'remind' } };
  if (r.waiting === 'reply' || l.ready_reply) return { label: 'Reply', icon: Reply, ask: { id: r.id, action: 'reply' } };
  if (r.waiting === 'no_answer') return { label: 'Write to them', icon: Mail, ask: { id: r.id, action: 'reply' } };
  return null;
}

function LeaseCard({ l, onOpen, onHold, onQuick, onUrgent }) {
  const r = l.renewal;
  const live = r && !DONE.includes(r.status);
  const fresh = !r && !l.expired && !l.saifsys_renewal && !l.saifsys_rejected;
  // Hold sits on the card itself, so staff see it without opening anything (the user, 2026-11-28).
  // Only before the offer goes: not started, a draft, or scheduled.
  const canHold = !l.hold && (fresh || ['draft', 'scheduled'].includes(r?.status));
  const quick = quickStep(l);
  const QuickIcon = quick?.icon;
  return (
    <li className="relative">
      <button onClick={onOpen}
        className={`flex h-full w-full flex-col gap-2 rounded-2xl border bg-white/[0.04] p-4 text-left transition hover:bg-white/[0.07] disabled:cursor-default ${l.urgent ? 'border-bad/60' : needsYou(l) ? 'border-warn/50' : 'border-stroke'}`}>
        <div className={`flex w-full items-start gap-2 ${onUrgent ? 'pr-9' : ''}`}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{l.building}</p>
            <p className="text-sm text-mute">Unit {l.unit} · {l.unit_type || (l.bedrooms ? `${l.bedrooms} bed` : 'unit')}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Chip c={chipOf(l)} />
            {l.urgent && <span className="rounded-full bg-bad/20 px-2 py-0.5 text-[11px] font-medium text-bad">Urgent</span>}
            {l.changed && live && <span className="rounded-full bg-p1/20 px-2 py-0.5 text-[11px] text-txt">Changed</span>}
          </div>
        </div>
        <p className="truncate text-sm">{l.tenant}</p>
        <div className="mt-auto flex w-full items-baseline justify-between gap-2 border-t border-stroke pt-2">
          {live ? (
            <span className="text-sm"><span className="text-mute line-through">{aed(l.annual_rent)}</span> <span className="text-base font-medium">{aed(r.agreed ?? r.offer)}</span></span>
          ) : <span className="text-base font-medium">{aed(l.annual_rent)}</span>}
          <span className="text-xs text-mute">{movingOut(l) ? 'leaves' : leftAsAgreed(l) ? 'left' : l.days_left < 0 ? 'ended' : 'ends'} {day(l.end_date)}</span>
        </div>
        {waitLine(l) && <p className={`flex items-center gap-1.5 text-xs font-medium ${waitLine(l)[1]}`}><Clock size={13} className="shrink-0" /> {waitLine(l)[0]}</p>}
        {r?.dispute && live && <p className="flex items-start gap-1.5 text-xs text-bad"><Scale size={13} className="mt-0.5 shrink-0" /> {r.dispute}</p>}
        {l.agent_note && live && (
          <p className={`line-clamp-4 rounded-xl px-3 py-2 text-xs ${l.agent_note.needs_you ? 'bg-warn/10' : 'bg-white/[0.04]'}`}>
            <Bot size={12} className="mr-1 inline text-p1" /><span className="text-txt/80">{l.agent_note.by}: </span><span className="text-mute">{l.agent_note.text}</span>
          </p>
        )}
        {l.hold && <HoldLine hold={l.hold} />}
        {quick && l.ready_reply && (
          <p className="line-clamp-3 rounded-xl bg-white/[0.04] px-3 py-2 text-xs text-mute">
            <Sparkles size={12} className="mr-1 inline text-p1" />
            <span className="text-txt/80">{l.ready_reply.mine ? 'Your draft: ' : 'Reem\'s reply: '}</span>{l.ready_reply.text}
          </p>
        )}
        {!r && (l.premises_number || l.ejari) && (
          <p className="truncate text-xs text-mute">{[l.premises_number && `Premises ${l.premises_number}`, l.ejari && `Ejari ${l.ejari}`].filter(Boolean).join(' · ')}</p>
        )}
        {/* The bottom row keeps room for the Hold button, which sits over it (a button cannot be inside the card's button). */}
        {(canHold || quick || (fresh && !l.hold)) && (
          <p className={`flex items-center gap-1 text-xs ${quick && canHold ? 'pr-56' : 'pr-36'} ${fresh && l.rera_check ? 'text-ok' : 'text-p1'} ${canHold || quick ? 'min-h-8' : ''}`}>
            {fresh ? (l.rera_check ? <><Check size={13} className="shrink-0" /> RERA checked · {l.rera_check.pct}%</> : l.days_left <= 120 ? 'Check the RERA index to start' : 'Tap to start the renewal') : ''}
          </p>
        )}
        {inSaifsys(l) && <p className="text-xs text-p1">Tap to see what the staff did in saifsys</p>}
      </button>
      {/* The urgent flag sits over the card's top corner (a button cannot be inside the card's button). */}
      {onUrgent && (
        <button onClick={() => onUrgent(!l.urgent)} aria-pressed={!!l.urgent}
          title={l.urgent ? `Urgent${l.urgent.by ? ` (marked by ${l.urgent.by})` : ''}: tap to take the mark off` : 'Mark as urgent'}
          className={`absolute right-3 top-3.5 grid size-8 place-items-center rounded-full transition ${l.urgent ? 'bg-bad/15 text-bad hover:bg-bad/25' : 'text-mute hover:bg-white/10 hover:text-txt'}`}>
          <Flag size={15} fill={l.urgent ? 'currentColor' : 'none'} />
        </button>
      )}
      {(canHold || quick) && (
        <div className="absolute bottom-4 right-4 flex items-center gap-2">
          {canHold && (
            <button onClick={onHold} title="Don't start this renewal, and say why"
              className="flex items-center gap-1.5 rounded-full border border-warn/50 bg-warn/10 px-3 py-1.5 text-xs font-medium text-warn transition hover:bg-warn/20">
              <CirclePause size={13} /> Hold
            </button>
          )}
          {quick && (
            <button onClick={() => onQuick(quick.ask)} title="Opens the email, ready to read and send"
              className="flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg shadow-p1/25 transition active:scale-[0.98]">
              <QuickIcon size={13} /> {quick.label}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

// ---------- on hold ----------

/** Why a lease is on hold, who put it on and when: on its card and on the renewal. */
const HoldLine = ({ hold }) => (
  <p className="flex items-start gap-1.5 text-xs text-warn">
    <CirclePause size={13} className="mt-0.5 shrink-0" />
    <span><b>On hold:</b> {hold.reason} <span className="text-mute">· {[hold.by, day(new Date(hold.at * 1000).toISOString())].filter(Boolean).join(', ')}</span></span>
  </p>
);

/**
 * Put a lease on hold with the reason, or see why it is held and Release it. While held Reem
 * sends nothing: no offer, no scheduled offer, no reminder to start it.
 */
function HoldSheet({ lease, onClose, onDone, onNotice }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // While on hold the reason can be changed; once released it is the record and stays as it was.
  const [editing, setEditing] = useState(false);
  const h = lease.hold;
  const where = { lease_id: lease.lease_id, end_date: lease.end_date };
  const call = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  };
  const run = () => {
    if (h && !confirm('Release the hold? The renewal can be started again, and a scheduled offer goes on its day. The reason can no longer be changed after this.')) return;
    call(() => api.post(h ? '/lease-renewals/hold/release' : '/lease-renewals/hold', { ...where, ...(h ? {} : { reason }) }));
  };
  const save = () => call(() => api.put('/lease-renewals/hold', { ...where, reason }));
  return (
    <Sheet title={`${lease.building} · Unit ${lease.unit}`} icon={<CirclePause size={18} className="text-warn" />} wide="text" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-mute">{lease.tenant} · ends {day(lease.end_date)}</p>
        {h && !editing ? (
          <div className="rounded-2xl border border-warn/40 bg-warn/[0.06] p-4">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-xs font-medium tracking-[0.14em] text-warn">ON HOLD</p>
              <button onClick={() => { setReason(h.reason); setEditing(true); }} className="text-xs text-mute underline-offset-2 transition hover:text-txt hover:underline">Edit reason</button>
            </div>
            <p className="mt-1.5 whitespace-pre-wrap">{h.reason}</p>
            <p className="mt-2 text-xs text-mute">{[h.by, day(new Date(h.at * 1000).toISOString())].filter(Boolean).join(' · ')}</p>
          </div>
        ) : h ? (
          <textarea onPaste={pastePlain} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={500}
            className="block min-h-28 w-full resize-y rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />
        ) : (
          <>
            <p className="text-sm">Reem sends nothing to this tenant while it is on hold. Say why, so everyone knows later.</p>
            <textarea onPaste={pastePlain} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={500} placeholder="e.g. Owner is selling the unit"
              className="block min-h-28 w-full resize-y rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />
          </>
        )}
        {h && !editing && onNotice && (
          <div className="rounded-2xl border border-stroke bg-white/[0.03] p-4">
            <p className="font-medium">Notice of non-renewal</p>
            <p className="mt-1 text-sm text-mute">Legal tells the tenant the lease is not renewed. It goes from {'legal@ainalreempro.com'}, and the whole conversation is kept on the unit, like any renewal.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Btn primary onClick={() => onNotice('write')}><Sparkles size={14} /> Write the notice</Btn>
              <Btn onClick={() => onNotice('sent')}><Mail size={14} /> Legal already sent it</Btn>
            </div>
          </div>
        )}
        <Problem text={error} />
        <div className="flex justify-end gap-2">
          <Btn onClick={editing ? () => { setEditing(false); setError(''); } : onClose}>Cancel</Btn>
          {editing
            ? <Btn primary busy={busy} disabled={!reason.trim() || reason.trim() === h.reason} onClick={save}><Check size={14} /> Save reason</Btn>
            : h
            ? <Btn primary busy={busy} onClick={run}><Check size={14} /> Release the hold</Btn>
            : <Btn primary busy={busy} disabled={!reason.trim()} onClick={run}><CirclePause size={14} /> Put on hold</Btn>}
        </div>
      </div>
    </Sheet>
  );
}

// ---------- Legal's notice of non-renewal ----------

const fieldCls = 'w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60';

/**
 * An email from legal@ to the tenant, written with the AI's help: the person says what they want
 * (or nothing), Reem drafts it, they change it and send. Used for the notice and for replies.
 */
function LegalCompose({ draftBody, sendTo, intro, sendLabel, firstText = '', onSent }) {
  const [note, setNote] = useState(firstText);
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const write = async () => {
    setBusy('ai'); setError('');
    try {
      const d = await api.post('/lease-renewals/notice/draft', { ...draftBody, note: text.trim() || note.trim() || undefined });
      setSubject(d.subject); setText(d.body);
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  const send = async () => {
    if (!confirm('Send this email to the tenant from legal@ainalreempro.com?')) return;
    setBusy('send'); setError('');
    try { onSent(await api.post(sendTo, { ...draftBody, subject, text })); } catch (e) { setError(e.message); setBusy(''); }
  };
  return (
    <div className="space-y-3">
      {intro && <p className="text-sm text-mute">{intro}</p>}
      {!text && (
        <textarea onPaste={pastePlain} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What should it say? (optional) e.g. the owner is selling, keys back on the end date"
          className={`${fieldCls} min-h-20 resize-y`} />
      )}
      <Btn primary={!text} busy={busy === 'ai'} onClick={write}><Sparkles size={14} /> {text ? 'Write again with AI (keeps your changes)' : 'Write it with AI'}</Btn>
      {(text || subject) && (
        <>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" className={fieldCls} />
          <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Email" onPaste={pastePlain} className={`${fieldCls} h-[40dvh] min-h-56 resize-y leading-relaxed`} />
        </>
      )}
      {!text && <button onClick={() => setText(' ')} className="text-xs text-mute underline-offset-2 hover:text-txt hover:underline">Write it myself</button>}
      <Problem text={error} />
      {text.trim() && (
        <div className="flex justify-end">
          <Btn primary busy={busy === 'send'} disabled={!subject.trim()} onClick={send}><Send size={14} /> {sendLabel}</Btn>
        </div>
      )}
    </div>
  );
}

/** Legal's notice: written now and sent from legal@, or the one Legal already sent, picked from legal@'s Sent. */
function NoticeSheet({ lease, mode, onClose, onDone }) {
  const where = { lease_id: lease.lease_id, end_date: lease.end_date };
  const [sent, setSent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [manual, setManual] = useState(false);
  const [m, setM] = useState({ date: '', subject: '', text: '' });
  useEffect(() => {
    if (mode !== 'sent') return;
    api.get(`/lease-renewals/notice/sent?lease_id=${lease.lease_id}&end_date=${lease.end_date}`).then(setSent).catch((e) => { setError(e.message); setSent({ emails: [] }); });
  }, [mode, lease.lease_id, lease.end_date]);
  const record = async (body, key) => {
    setBusy(key); setError('');
    try { onDone(await api.post('/lease-renewals/notice/record', { ...where, ...body })); } catch (e) { setError(e.message); setBusy(''); }
  };
  return (
    <Sheet title={`Notice · ${lease.building} ${lease.unit}`} icon={<Mail size={18} className="text-mute" />} wide="text" onClose={onClose}>
      <p className="mb-4 text-sm text-mute">{lease.tenant} · {lease.email} · lease ends {day(lease.end_date)}</p>
      {mode === 'write' ? (
        <LegalCompose draftBody={where} sendTo="/lease-renewals/notice" sendLabel="Send from legal@"
          intro="Reem writes it from the lease and the hold reason. It goes from legal@ainalreempro.com, with Tenant care copied so the reply comes back here." onSent={onDone} />
      ) : manual ? (
        <div className="space-y-3">
          <p className="text-sm text-mute">Not in legal@'s mailbox? Type in when it went and paste what it said, so it is on the unit's record. Nothing is sent.</p>
          <input type="date" value={m.date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setM({ ...m, date: e.target.value })} className={fieldCls} />
          <input value={m.subject} onChange={(e) => setM({ ...m, subject: e.target.value })} placeholder="Subject" className={fieldCls} />
          <textarea onPaste={pastePlain} value={m.text} onChange={(e) => setM({ ...m, text: e.target.value })} placeholder="The email Legal sent" className={`${fieldCls} min-h-40 resize-y`} />
          <Problem text={error} />
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setManual(false)}>Back</Btn>
            <Btn primary busy={busy === 'manual'} disabled={!m.date || !m.subject.trim() || !m.text.trim()} onClick={() => record(m, 'manual')}><Check size={14} /> Record it</Btn>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-mute">Emails our team sent to {lease.email}, found in legal@'s mailbox (from legal@, or from another of our addresses with legal@ copied). Pick the notice: it goes on the unit's record with its own date. Nothing is sent again.</p>
          {!sent ? <div className="grid place-items-center py-8 text-mute"><Loader2 className="animate-spin" /></div> : sent.emails.length === 0 ? (
            <p className="text-sm">None found in legal@'s mailbox: no email from our team to this tenant there.</p>
          ) : (
            <ul className="space-y-2">
              {sent.emails.map((e) => (
                <li key={e.messageId} className="rounded-2xl border border-stroke bg-white/[0.03] p-3.5">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{e.subject || '(no subject)'}</p>
                      <p className="text-xs text-mute">{when(e.at)}{e.from ? ` · from ${e.from}` : ''}</p>
                      <p className="mt-1 line-clamp-2 text-sm text-mute">{e.preview}</p>
                    </div>
                    <Btn primary busy={busy === e.messageId} disabled={!!busy} onClick={() => record({ messageId: e.messageId }, e.messageId)}>Use this</Btn>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Problem text={error} />
          <button onClick={() => setManual(true)} className="text-xs text-mute underline-offset-2 hover:text-txt hover:underline">Not here? Type it in</button>
        </div>
      )}
    </Sheet>
  );
}

// ---------- a renewal the staff ran in saifsys ----------

// saifsys's own names for a step, said plainly. Anything not here shows as saifsys wrote it.
const STEP = {
  admin_send_renewal_notice: 'Sent the renewal notice', notice_opened: 'Opened the notice', acknowledged: 'Acknowledged the notice',
  decision_accept: 'Accepted the offer', decision_negotiate: 'Asked to discuss', decision_reject: 'Said no to the renewal',
  admin_reject: 'Rejected the renewal', admin_negotiation_reply: 'Replied to the tenant', document_uploaded: 'Uploaded a paper',
  contract_opened: 'Opened the contract', electronic_sign: 'Signed the contract', reem_started: 'Started from Reem',
  negotiation_message_tenant: 'Wrote a message', negotiation_finalize_accept: 'Accepted the offer', negotiation_finalize_reject: 'Said no to the renewal',
  reem_takeover: 'Took it over in Reem',
};
// Steps whose text is a person's own words, worth showing under the step.
const SAID = ['decision_negotiate', 'decision_reject', 'admin_negotiation_reply', 'negotiation_message_tenant'];
const CHOSE = { accept: 'Accept', negotiate: 'Discuss', reject: 'Not renewing' };
// Past the talking in saifsys: the staff finish these there, Reem does not take them over.
const TOO_FAR = ['contract_ready', 'signed', 'completed', 'converted'];
const stamp = (s) => (s ? `${day(s)}${String(s).length > 10 ? `, ${String(s).slice(11, 16)}` : ''}` : '');

const Fact = ({ label, children }) => (children ? (
  <div className="flex gap-3 text-sm"><span className="w-28 shrink-0 text-mute">{label}</span><span className="min-w-0 flex-1">{children}</span></div>
) : null);

/**
 * An expired lease: every email with the tenant in the Tenant care inbox and legal@, newest
 * first, so staff can read the conversation and decide (the user, 2026-12-08). View only.
 */
function ExpiredSheet({ lease, onClose, onSaifsys }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/lease-renewals/expired/${lease.lease_id}/emails`).then(setData).catch((e) => setError(e.message));
  }, [lease.lease_id]);
  return (
    <Sheet title={`${lease.building} · Unit ${lease.unit}`} icon={<Mail size={18} className="text-mute" />} wide="text" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-mute">{lease.tenant} · ended {day(lease.end_date)}{data?.email ? ` · ${data.email}` : ''}</p>
        {inSaifsys(lease) && <Btn onClick={onSaifsys}><History size={15} /> The renewal in saifsys</Btn>}
        <Problem text={error} />
        {!error && !data && <div className="grid place-items-center py-10 text-mute"><Loader2 className="animate-spin" /></div>}
        {data && !data.email && <p className="py-8 text-center text-sm text-mute">saifsys has no email for this tenant.</p>}
        {data?.email && data.emails.length === 0 && <p className="py-8 text-center text-sm text-mute">No emails with this tenant in the Tenant care inbox or legal@.</p>}
        {(data?.emails || []).map((m, i) => (
          <div key={i} className={`rounded-xl p-3 text-sm ${m.fromTenant ? 'bg-white/5' : 'bg-p1/10'}`}>
            <p className="text-xs text-mute">{m.fromTenant ? 'Tenant' : m.name || m.from} · {m.at ? dubaiStamp(m.at) : ''}</p>
            {m.subject && <p className="mt-1 font-medium">{m.subject}</p>}
            <p className="mt-1 whitespace-pre-wrap">{m.text}</p>
            {m.files.length > 0 && <p className="mt-2 flex items-center gap-1 text-xs text-mute"><Paperclip size={12} /> {m.files.join(', ')}</p>}
          </div>
        ))}
      </div>
    </Sheet>
  );
}

/** What saifsys holds on a lease's renewal: who did what, what the tenant said, step by step. */
function SaifsysSheet({ lease, onClose, onTaken }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [taking, setTaking] = useState(false);
  useEffect(() => {
    api.get(`/lease-renewals/saifsys/${lease.lease_id}`).then((r) => setList(r.renewals)).catch((e) => setError(e.message));
  }, [lease.lease_id]);
  // Take over: the newest renewal there becomes Reem's. Not once the lease has ended, and not
  // when the contract is already with the tenant or signed: the staff finish those in saifsys.
  const newest = list?.[0];
  const canTake = newest && !lease.expired && !TOO_FAR.includes(newest.status);
  const take = () => {
    setTaking(true);
    setError('');
    api.post(`/lease-renewals/saifsys/${lease.lease_id}/takeover`, {}).then(onTaken).catch((e) => { setError(e.message); setTaking(false); });
  };
  return (
    <Sheet title={`${lease.building} · Unit ${lease.unit}`} icon={<History size={18} className="text-mute" />} wide="text" onClose={onClose}>
      <div className="space-y-5">
        <p className="text-sm text-mute">{lease.tenant} · ends {day(lease.end_date)} · the renewal as the staff ran it in saifsys</p>
        <Problem text={error} />
        {canTake && (
          <div className="space-y-3 rounded-2xl border border-p1/30 bg-p1/[0.06] p-4">
            <p className="text-sm">
              <span className="font-medium">Carry it on in Reem.</span> The same renewal continues from where the staff stopped{newest.status === 'rejected' ? ', opened again' : ''}:
              no new offer goes to the tenant, and nothing is sent until you tap Send. saifsys locks it for the staff, and the tenant can still answer in the tenant portal or by email.
            </p>
            <Btn primary busy={taking} onClick={take}><ArrowRight size={15} /> Take over in Reem</Btn>
          </div>
        )}
        {!error && !list && <div className="grid place-items-center py-10 text-mute"><Loader2 className="animate-spin" /></div>}
        {list && list.length === 0 && <p className="py-8 text-center text-sm text-mute">saifsys has no renewal on this lease.</p>}
        {(list || []).map((w) => {
          const no = w.status === 'rejected';
          const last = [...w.events].reverse().find((e) => e.type === 'admin_reject');
          return (
            <section key={w.workflow_id} className="space-y-4 rounded-2xl border border-stroke bg-white/[0.04] p-4">
              <div className="flex items-center gap-2">
                <p className="flex-1 font-medium">Renewal #{w.workflow_id}</p>
                <Chip c={[w.status.replace(/_/g, ' '), no ? 'bad' : w.status === 'converted' ? 'ok' : 'p1']} />
              </div>
              {/* The Reject button in saifsys asks for no reason, so the tenant's last word is the nearest thing to one. */}
              {no && (
                <div className="rounded-xl bg-bad/10 p-3 text-sm">
                  <p><span className="font-medium">Rejected by {w.rejected_by || last?.by || 'the staff'}</span>{last ? ` on ${stamp(last.at)}` : ''}.</p>
                  <p className="mt-1 text-mute">saifsys does not ask for a reason when a renewal is rejected, so none was written. {w.tenant_response ? 'The last thing the tenant said is below.' : 'The tenant wrote nothing either.'}</p>
                </div>
              )}
              <div className="space-y-1.5">
                <Fact label="Rent">{w.current_rent !== null && `${aed(w.current_rent)} → ${aed(w.proposed_rent)}${w.cheques ? ` · ${w.cheques} cheques` : ''}`}</Fact>
                <Fact label="Started">{[w.started_by, stamp(w.started_at)].filter(Boolean).join(' · ')}</Fact>
                <Fact label="Handled by">{w.assigned_to}</Fact>
                <Fact label="Notice sent">{[w.notice_sent_by, stamp(w.notice_sent_at)].filter(Boolean).join(' · ')}</Fact>
                <Fact label="Tenant chose">{w.tenant_decision && [CHOSE[w.tenant_decision] || w.tenant_decision, stamp(w.tenant_decision_at)].filter(Boolean).join(' · ')}</Fact>
                <Fact label="Tenant said">{w.tenant_response && <span className="whitespace-pre-wrap">“{w.tenant_response}”</span>}</Fact>
                <Fact label="Staff notes">{w.staff_notes && w.staff_notes !== w.tenant_response && <span className="whitespace-pre-wrap">{w.staff_notes}</span>}</Fact>
              </div>
              {w.messages.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs uppercase tracking-wide text-mute">Messages</p>
                  {w.messages.map((m, i) => (
                    <div key={i} className={`rounded-xl p-3 text-sm ${m.from === 'tenant' ? 'bg-white/5' : 'bg-p1/10'}`}>
                      <p className="text-xs text-mute">{m.from === 'tenant' ? 'Tenant' : m.by || 'Staff'} · {stamp(m.at)}</p>
                      <p className="mt-1 whitespace-pre-wrap">{m.text}</p>
                    </div>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wide text-mute">Every step, newest first</p>
                {w.events.length === 0 && <p className="text-sm text-mute">saifsys logged no steps.</p>}
                {[...w.events].reverse().map((e, i) => (
                  <div key={i} className="flex gap-3 text-sm">
                    <span className="w-28 shrink-0 text-xs text-mute">{stamp(e.at)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{e.by || 'Staff'}</span>: {STEP[e.type] || e.type.replace(/_/g, ' ')}
                      {e.text && !STEP[e.type] && <span className="text-mute"> · {e.text}</span>}
                      {e.text && SAID.includes(e.type) && <span className="block whitespace-pre-wrap text-mute">“{e.text}”</span>}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </Sheet>
  );
}

// ---------- writing and sending ----------

/** The optional extra services saifsys renews with a lease: key, label, the field saifsys takes. */
const EXTRAS = [['parking', 'Additional parking slot', 'additional_parking_fee'], ['small_store', 'Small storeroom', 'small_store_fee'], ['big_store', 'Big storeroom', 'big_store_fee'], ['ev', 'EV charger', 'ev_fee'], ['pest', 'Pest control & cleaning', 'pest_fee']];
const EV_FEE = 700; // a year, with VAT on top, in cheque 1

/** Start: the rent we choose and the cheques, then the offer to read before it goes. */
function StartSheet({ lease, onClose, onDone, onHold, onChecked }) {
  const current = Number(lease.annual_rent);
  const rentAt = (p) => Math.max(current, Math.floor((current * (1 + Number(p) / 100)) / 100) * 100);
  // Marked as checked on the RERA index before: the form opens on that %.
  const [check, setCheck] = useState(lease.rera_check || null);
  const startPct = check ? String(check.pct) : '0';
  const [rent, setRent] = useState(String(Math.round(check ? rentAt(startPct) : current)));
  const [pct, setPct] = useState(check && current ? String(Math.round(((rentAt(startPct) - current) / current) * 1000) / 10) : '0');
  // The person's one step: the increase the RERA index allows. Reem falls back to it by itself.
  const [rera, setRera] = useState(startPct);
  const [touched, setTouched] = useState(false); // the offer typed by hand: the RERA % no longer moves it
  const indexRent = rera === '' ? null : rentAt(rera);
  const [marking, setMarking] = useState(false);
  const [markErr, setMarkErr] = useState('');
  const markChecked = () => {
    setMarking(true); setMarkErr('');
    api.post('/lease-renewals/rera-check', { lease_id: lease.lease_id, end_date: lease.end_date, pct: Number(rera) })
      .then((c) => { setCheck(c); onChecked?.(); }).catch((e) => setMarkErr(e.message)).finally(() => setMarking(false));
  };
  const checkedSame = check && String(check.pct) === String(rera);
  const [cheques, setCheques] = useState(String(lease.cheques || 4));
  const [step, setStep] = useState(null);
  // The fees start as the old lease's (from saifsys); the person can change them.
  const [fees, setFees] = useState(null);
  const [admin, setAdmin] = useState('');
  const [chiller, setChiller] = useState('');
  // The extra services: all start off, a person ticks what the tenant takes. The fee is
  // filled with the old lease's (EV's own price where it had none), ready for the tick.
  const [extras, setExtras] = useState({});
  useEffect(() => {
    api.get(`/lease-renewals/fees/${lease.lease_id}`).then((f) => {
      setFees(f); setAdmin(String(Math.round(f.admin || 0))); setChiller(String(Math.round(f.chiller || 0)));
      setExtras(Object.fromEntries(EXTRAS.map(([k]) => [k, { on: false, fee: Number(f[k]) > 0 ? String(Math.round(f[k])) : k === 'ev' ? String(EV_FEE) : '' }])));
    }).catch(() => setFees({ failed: true }));
  }, [lease.lease_id]);
  // The % and the rent fill each other in, so either can be typed.
  const fromPct = (v) => {
    setTouched(true);
    setPct(v);
    const n = Number(v);
    if (v !== '' && v !== '-' && v !== '.' && Number.isFinite(n)) setRent(String(Math.round(current * (1 + n / 100))));
  };
  const fromRent = (v) => {
    setTouched(true);
    setRent(v);
    setPct(v && current ? String(Math.round(((Number(v) - current) / current) * 1000) / 10) : '');
  };
  // As saifsys works it out: the rate on admin, chiller and the extra services ticked, never on the rent.
  const chargeBase = (Number(admin) || 0) + (fees?.chiller_shown ? Number(chiller) || 0 : 0)
    + EXTRAS.reduce((t, [k]) => t + (extras[k]?.on ? Number(extras[k].fee) || 0 : 0), 0);
  const vat = Math.round(chargeBase * (fees?.vat_rate ?? 5)) / 100;
  // What the offer will add up to, cheque by cheque, as saifsys lays out Reem's renewals:
  // rent and chiller split in whole dirhams, the rest (fees, VAT, Ejari) in cheque 1.
  const n = Number(cheques) || 1;
  const chillerFee = fees?.chiller_shown ? Number(chiller) || 0 : 0;
  const total = (Number(rent) || 0) + chargeBase + vat + (Number(fees?.rera) || 0);
  const others = Math.floor((Number(rent) || 0) / n) + Math.floor(chillerFee / n);
  const first = Math.round((total - others * (n - 1)) * 100) / 100;
  const pickRera = (v) => {
    setRera(v);
    // Until the offer is typed by hand, it starts at the index rent.
    if (!touched) {
      const n = rentAt(v);
      setRent(String(n)); setPct(current ? String(Math.round(((n - current) / current) * 1000) / 10) : '');
    }
  };
  if (step) return <Compose ask={step} onClose={onClose} onSent={onDone} />;
  const extrasOn = EXTRAS.filter(([k]) => extras[k]?.on);
  const missingPrice = extrasOn.some(([k]) => !(Number(extras[k].fee) > 0));
  const ready = !!rent && rera !== '' && !missingPrice;
  const pctShown = pct === '' ? '' : Number(pct) > 0 ? `+${pct}%` : Number(pct) < 0 ? `${pct}%` : 'No increase';
  const write = () => setStep({
    action: 'start', lease_id: lease.lease_id, rent: Number(rent), cheques: Number(cheques), rera_pct: Number(rera),
    ...(fees && !fees.failed ? {
      admin_fees: admin === '' ? null : Number(admin), ...(fees.chiller_shown ? { chiller_charges: chiller === '' ? null : Number(chiller) } : {}),
      ...Object.fromEntries(EXTRAS.map(([k, , field]) => [field, extras[k]?.on ? Number(extras[k].fee) || 0 : 0])),
    } : {}),
  });
  const writeBtn = (
    <Btn primary disabled={!ready} onClick={write} className="w-full justify-center py-2.5">
      <Mail size={14} /> Write the offer
    </Btn>
  );
  return (
    <Sheet title="Start the renewal" wide="form" onClose={onClose} action={(
      <a href={DLD_RENTAL_INDEX} target="_blank" rel="noopener noreferrer"
        className="flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt">
        Rental Index <ExternalLink size={12} />
      </a>
    )}>
      {/* The lease being renewed. */}
      <div className="mb-5 rounded-2xl border border-stroke bg-white/[0.03] p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <p className="font-medium">{lease.building} · Unit {lease.unit}</p>
            <p className="truncate text-sm text-mute">{lease.tenant}</p>
          </div>
          <div className="text-right">
            <p className="font-medium">{aed(lease.annual_rent)}<span className="text-sm font-normal text-mute"> a year</span></p>
            <p className="text-xs text-mute">ends {day(lease.end_date)}</p>
          </div>
        </div>
        {(lease.premises_number || lease.ejari) && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {lease.premises_number && <CopyChip label="Premises" value={lease.premises_number} />}
            {lease.ejari && <CopyChip label="Ejari" value={lease.ejari} />}
          </div>
        )}
      </div>

      <div className="md:grid md:grid-cols-[minmax(0,1fr)_17rem] md:gap-6">
        <div className="space-y-6">
          <Step n={1} title="What the RERA index allows"
            hint={<>Check this unit on the <a href={DLD_RENTAL_INDEX} target="_blank" rel="noopener noreferrer" className="text-p1 underline">Rental Index calculator</a>.</>}>
            <Pills options={[0, 5, 10, 15, 20]} value={rera} onPick={pickRera} label={(p) => `${p}%`} />
            {indexRent !== null && (
              <p className="mt-2 text-xs text-mute">Index rent <span className="font-medium text-txt">{aed(indexRent)}</span> a year. If the tenant pushes back, Reem offers this by itself.</p>
            )}
            {/* Checked on the DLD site: mark it, so nobody has to wonder later (the user, 2026-11-30). */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {check && (
                <p className="flex items-center gap-1.5 text-xs text-ok">
                  <ShieldCheck size={14} className="shrink-0" />
                  <span><b>RERA checked: {check.pct}%</b> <span className="text-mute">· {[dubaiStamp(check.at), check.by].filter(Boolean).join(', ')}</span></span>
                </p>
              )}
              {!checkedSame && rera !== '' && (
                <button onClick={markChecked} disabled={marking}
                  className="flex items-center gap-1.5 rounded-full border border-ok/50 bg-ok/10 px-3 py-1.5 text-xs font-medium text-ok transition hover:bg-ok/20 disabled:opacity-60">
                  {marking ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {check ? `Update: checked ${rera}%` : `Mark as checked: ${rera}%`}
                </button>
              )}
            </div>
            {markErr && <p className="mt-1 text-xs text-bad">{markErr}</p>}
          </Step>

          <Step n={2} title="Our offer" hint="The new yearly rent we ask for.">
            <div className="flex items-stretch gap-2">
              <div className="relative min-w-0 flex-1">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-mute">AED</span>
                <input inputMode="numeric" value={rent} autoFocus onFocus={(e) => e.target.select()}
                  onChange={(e) => fromRent(e.target.value.replace(/[^\d]/g, ''))}
                  className="w-full rounded-2xl border border-stroke bg-black/20 py-3 pl-14 pr-20 text-lg font-medium outline-none focus:border-p1/60" />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-mute">a year</span>
              </div>
              <div className="relative w-24 shrink-0">
                <input inputMode="decimal" value={pct} aria-label="Increase %" onFocus={(e) => e.target.select()}
                  onChange={(e) => fromPct(e.target.value.replace(/[^\d.-]/g, ''))}
                  className="h-full w-full rounded-2xl border border-stroke bg-black/20 pl-3 pr-7 text-sm outline-none focus:border-p1/60" />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">%</span>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <Pills options={[0, 5, 10, 15, 20]} value={pct} onPick={fromPct} label={(p) => `+${p}%`} />
              {pctShown && <span className="text-xs text-mute">{pctShown}</span>}
            </div>
          </Step>

          <Step n={3} title="Fees and extra services" hint="Taken from the current lease in saifsys. Change them if needed.">
            {!fees ? (
              <p className="flex items-center gap-1.5 text-xs text-mute"><Loader2 size={12} className="animate-spin" /> Getting the fees from saifsys…</p>
            ) : fees.failed ? (
              <p className="text-xs text-mute">The fees could not be read from saifsys; the offer goes with the rent only.</p>
            ) : (
              <div className="space-y-3">
                <div className={`grid gap-2 ${fees.chiller_shown ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  <label className="block space-y-1.5 text-sm">
                    <span className="text-mute">Administration fee</span>
                    <Money value={admin} onChange={setAdmin} placeholder="AED" />
                  </label>
                  {fees.chiller_shown && (
                    <label className="block space-y-1.5 text-sm">
                      <span className="text-mute">Chiller fee</span>
                      <Money value={chiller} onChange={setChiller} placeholder="AED" />
                    </label>
                  )}
                </div>
                <div className="divide-y divide-stroke overflow-hidden rounded-2xl border border-stroke">
                  {EXTRAS.map(([k, label]) => {
                    const x = extras[k] || { on: false, fee: '' };
                    const set = (v) => setExtras((e) => ({ ...e, [k]: { ...x, ...v } }));
                    const noPrice = x.on && !(Number(x.fee) > 0);
                    return (
                      <div key={k} className="flex min-h-14 items-center gap-3 px-3.5 py-2">
                        <span className={`flex-1 text-sm ${x.on ? '' : 'text-mute'}`}>{label}</span>
                        {x.on && (
                          <input inputMode="numeric" value={x.fee} placeholder="AED" aria-label={`${label} fee`}
                            onChange={(e) => set({ fee: e.target.value.replace(/[^\d]/g, '') })}
                            className={`w-28 rounded-xl border bg-black/20 px-3 py-1.5 text-right text-sm outline-none focus:border-p1/60 ${noPrice ? 'border-bad/60' : 'border-stroke'}`} />
                        )}
                        <Toggle on={x.on} label={label} onChange={(on) => set({ on })} />
                      </div>
                    );
                  })}
                </div>
                {missingPrice && <p className="text-xs text-bad">Add a price for each service that is on.</p>}
              </div>
            )}
          </Step>

          <Step n={4} title="Cheques">
            <Pills options={[1, 2, 3, 4, 6, 12]} value={cheques} onPick={setCheques} label={(c) => String(c)} />
          </Step>
        </div>

        {/* The sums, always in view on a computer; on a phone they follow the form. */}
        <aside className="mt-6 md:mt-0">
          <div className="space-y-3 md:sticky md:top-0">
            <div className="rounded-2xl border border-p1/30 bg-p1/[0.06] p-4 text-sm">
              <p className="mb-3 text-xs font-medium uppercase tracking-wider text-mute">The offer</p>
              <div className="space-y-1.5">
                <Line label="Rent" value={aed(Number(rent) || 0)} />
                {fees && !fees.failed && (
                  <>
                    {Number(admin) > 0 && <Line label="Administration" value={aed(admin)} />}
                    {chillerFee > 0 && <Line label="Chiller" value={aed(chillerFee)} />}
                    {extrasOn.map(([k, label]) => <Line key={k} label={label} value={aed(Number(extras[k].fee) || 0)} />)}
                    {vat > 0 && <Line label={`VAT ${fees.vat_rate ?? 5}% on fees`} value={aed(vat)} />}
                    {Number(fees.rera) > 0 && <Line label="Ejari fee" value={aed(fees.rera)} />}
                  </>
                )}
              </div>
              <div className="mt-3 flex items-baseline justify-between border-t border-stroke pt-3">
                <span>Total</span>
                <span className="text-lg font-semibold">{aed(total)}</span>
              </div>
              {Number(rent) > 0 && (
                <div className="mt-3 space-y-1.5 rounded-xl bg-black/20 p-3 text-xs">
                  <Line label={n === 1 ? '1 cheque' : 'Cheque 1 · with fees, VAT, Ejari'} value={aed(first)} />
                  {n > 1 && <Line label={n === 2 ? 'Cheque 2' : `Cheques 2–${n}, each`} value={aed(others)} />}
                </div>
              )}
            </div>
            <div className="hidden md:block">{writeBtn}</div>
            {onHold && (
              <button onClick={onHold} className="flex w-full items-center justify-center gap-1.5 rounded-full border border-warn/50 bg-warn/10 py-2 text-sm font-medium text-warn transition hover:bg-warn/20">
                <CirclePause size={14} /> Don't start: put on hold
              </button>
            )}
            <CurrentLease leaseId={lease.lease_id} compact />
          </div>
        </aside>
      </div>

      {/* On a phone the button stays at the bottom of the screen. */}
      <div className="sticky bottom-0 -mx-5 mt-4 border-t border-stroke bg-surface px-5 pb-1 pt-3 md:hidden">
        <div className="mb-2 flex items-baseline justify-between text-sm"><span className="text-mute">Total</span><b>{aed(total)}</b></div>
        {writeBtn}
        {onHold && (
          <button onClick={onHold} className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-full border border-warn/50 bg-warn/10 py-2 text-sm font-medium text-warn transition hover:bg-warn/20">
            <CirclePause size={14} /> Don't start: put on hold
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** One numbered step of the start form. */
function Step({ n, title, hint, children }) {
  return (
    <section>
      <div className="mb-3 flex items-start gap-3">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-p1/20 text-xs font-medium text-p1">{n}</span>
        <div className="min-w-0">
          <p className="text-sm font-medium">{title}</p>
          {hint && <p className="text-xs text-mute">{hint}</p>}
        </div>
      </div>
      <div className="md:pl-9">{children}</div>
    </section>
  );
}

/** Quick picks in one row, the chosen one filled. */
function Pills({ options, value, onPick, label }) {
  return (
    <div className="inline-flex flex-wrap gap-1 rounded-full bg-white/5 p-1">
      {options.map((o) => (
        <button key={o} onClick={() => onPick(String(o))}
          className={`rounded-full px-3.5 py-1.5 text-sm transition ${String(value) === String(o) ? 'bg-p1 font-medium text-white shadow' : 'text-mute hover:text-txt'}`}>{label(o)}</button>
      ))}
    </div>
  );
}

const Toggle = ({ on, label, onChange }) => (
  <button role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
    className={`relative h-6 w-10 shrink-0 rounded-full transition ${on ? 'bg-p1' : 'bg-white/15'}`}>
    <span className={`absolute top-1 size-4 rounded-full bg-white transition-all ${on ? 'left-5' : 'left-1'}`} />
  </button>
);

const Line = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-3"><span className="text-mute">{label}</span><span className="shrink-0 tabular-nums">{value}</span></div>
);

const TITLES = {
  start: 'Renewal offer', counter: 'Counter-offer', index: 'RERA index rent', accept: 'Agree', not_renewing: 'Not renewing',
  reply: 'Reply', fix: 'What to fix', figures: 'Change figures', convert: 'Renew in saifsys', remind: 'Dispute reminder',
};

/**
 * Sums in an email that do not add up, for a warning above Send: a cheque whose amount is not
 * what its own parts make ("AED 16,800 (rent AED 14,850 + chiller AED 1,500 + ...)"), and
 * cheques that do not add up to the Total line. Typed or pasted figures are checked too.
 */
export function figureProblems(text) {
  const n = (x) => Number(String(x).replace(/,/g, ''));
  const out = [];
  const cheques = [];
  for (const line of String(text || '').split('\n')) {
    const ch = line.match(/^\s*(\d{1,2})[.)]\s.*?:\s*AED\s?([\d,]+(?:\.\d+)?)(.*)$/);
    if (!ch) continue;
    const amount = n(ch[2]);
    cheques.push(amount);
    const inside = ch[3].match(/\(([^)]*)\)/);
    const parts = inside ? [...inside[1].matchAll(/AED\s?([\d,]+(?:\.\d+)?)/g)].map((m) => n(m[1])) : [];
    if (parts.length > 1) {
      const sum = Math.round(parts.reduce((t, x) => t + x, 0) * 100) / 100;
      if (Math.abs(sum - amount) > 0.01) out.push(`Cheque ${ch[1]} says ${aed(amount)}, but its parts add up to ${aed(sum)}.`);
    }
  }
  const totals = [...String(text || '').matchAll(/^\s*[-•*]?\s*Total[^:\n]*:\s*AED\s?([\d,]+(?:\.\d+)?)/gim)].map((m) => n(m[1]));
  if (cheques.length > 1 && totals.length) {
    const sum = Math.round(cheques.reduce((t, x) => t + x, 0) * 100) / 100;
    const total = totals[totals.length - 1];
    if (Math.abs(sum - total) > 0.01) out.push(`The cheques add up to ${aed(sum)}, but the total says ${aed(total)}.`);
  }
  return out;
}

// Files a person can attach to one renewal email; the server holds the same limits.
const MAX_FILES = 10;
const MAX_ATTACH_MB = 20;
const fileSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The email a step sends, written by Reem, read (and changed if need be) by the person, then sent. */
function Compose({ ask, onClose, onSent }) {
  const [d, setD] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The text as it came (Reem's or the kept draft), so only the person's own changes are kept.
  const loaded = useRef(null);
  const [fresh, setFresh] = useState(0); // "Start again" loads Reem's suggestion anew
  useEffect(() => {
    api.post('/lease-renewals/draft', ask).then((x) => { setD(x); setText(x.text); loaded.current = x.text; }).catch((e) => setError(e.message));
  }, [ask, fresh]);
  // A reply is kept as it is typed (a second after the last key), so closing the window loses nothing.
  const reply = ask.action === 'reply' && !!ask.id;
  const sending = useRef(false); // once Send is tapped, nothing is kept again (the server forgets the draft)
  useEffect(() => {
    if (!reply || sending.current || loaded.current === null || text === loaded.current) return undefined;
    const t = setTimeout(() => { if (sending.current) return; api.put(`/lease-renewals/${ask.id}/reply-draft`, { text }).then(() => { loaded.current = text; setD((x) => (x ? { ...x, saved: true } : x)); }).catch(() => {}); }, 1000);
    return () => clearTimeout(t);
  }, [text, reply, ask.id]);
  const startAgain = async () => {
    await api.put(`/lease-renewals/${ask.id}/reply-draft`, { text: '' }).catch(() => {});
    loaded.current = null; setD(null); setFresh((n) => n + 1);
  };
  // Ready-made instructions for "Tell Reem what to say", from the tenant's last email.
  const [ideas, setIdeas] = useState([]);
  useEffect(() => {
    if (reply) api.get(`/lease-renewals/${ask.id}/reply-ideas`).then((x) => setIdeas(x.ideas || [])).catch(() => {});
  }, [reply, ask.id]);
  const [rewriting, setRewriting] = useState(false);
  // What the person wants the reply to say ("tell him we agree with his offer"); Reem writes it from the emails.
  const [wish, setWish] = useState('');
  const rewrite = async (idea) => {
    setRewriting(true); setError('');
    if (idea) setWish(idea);
    try { setText((await api.post(`/lease-renewals/${ask.id}/rewrite`, { text, ask: idea || wish })).text); setWish(''); } catch (e) { setError(e.message); }
    setRewriting(false);
  };
  // The first offer, kept to finish later: nothing goes to the tenant or saifsys.
  const [drafting, setDrafting] = useState(false);
  const saveDraft = async () => {
    setDrafting(true); setError('');
    try { onSent(await api.post('/lease-renewals/offer-draft', { ...ask, text })); } catch (e) { setError(e.message); setDrafting(false); }
  };
  // The person's own files (Attach), several at once, sent with the email and the test.
  const [files, setFiles] = useState([]);
  const picker = useRef(null);
  const addFiles = (list) => {
    const all = [...files];
    for (const f of list) if (!all.some((x) => x.name === f.name && x.size === f.size)) all.push(f);
    if (all.length > MAX_FILES) return setError(`Up to ${MAX_FILES} files can go on one email.`);
    if (all.reduce((t, f) => t + f.size, 0) > MAX_ATTACH_MB * 1024 * 1024) return setError(`The files come to more than ${MAX_ATTACH_MB} MB together. Send the rest in a second email.`);
    setError(''); setFiles(all);
  };
  // With files, the email goes as form data (its fields in "data"); without, as before.
  const post = (path, body) => {
    if (!files.length) return api.post(path, body);
    const form = new FormData();
    form.append('data', JSON.stringify(body));
    for (const f of files) form.append('files', f, f.name);
    return api.upload(path, form);
  };
  const send = async () => {
    setBusy(true); setError(''); sending.current = true;
    try { onSent(await post('/lease-renewals/send', { ...ask, text })); } catch (e) { sending.current = false; setError(e.message); setBusy(false); }
  };
  // "Send test": the same email to an address the person types (their own to begin with).
  // Nothing else happens: saifsys, the renewal and the tenant are left as they are.
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState('');
  useEffect(() => { api.get('/auth/me').then((x) => setTestTo((t) => t || x?.user?.email || '')).catch(() => {}); }, []);
  const sendTest = async () => {
    setTesting(true); setError(''); setTested('');
    try { setTested((await post('/lease-renewals/send-test', { ...ask, text, test_to: testTo.trim() })).to); } catch (e) { setError(e.message); }
    setTesting(false);
  };
  const offer = d?.rent && ask.action !== 'convert';
  return (
    <Sheet title={TITLES[ask.action]} onClose={onClose} wide="text">
      {!d ? (error ? <Problem text={error} /> : <div className="grid place-items-center py-10 text-mute"><Loader2 className="animate-spin" /></div>) : (
        <div className="space-y-4">
          {offer && (
            <div className="rounded-2xl border border-p1/30 bg-p1/[0.06] p-4 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-mute">Rent{d.source?.kind === 'rera_index' ? ` · RERA index${d.source.pct !== undefined ? ` (+${d.source.pct}%)` : ''}` : ''}</span>
                <span><b className="text-base">{aed(d.rent)}</b> <span className="text-mute">a year</span></span>
              </div>
              {d.charges && (d.charges.items.length > 0 || d.charges.vat > 0) && (
                <div className="mt-2 space-y-1.5 border-t border-stroke pt-2">
                  {d.charges.items.map((c) => <Line key={c.label} label={c.label} value={aed(c.amount)} />)}
                  {d.charges.vat > 0 && <Line label={`VAT${d.charges.onCharges ? ' 5% on these charges' : ''}`} value={aed(d.charges.vat)} />}
                  <div className="flex items-baseline justify-between border-t border-stroke pt-2">
                    <span>Total with charges, VAT and Ejari</span><b>{aed(d.total ?? d.charges.total)}</b>
                  </div>
                </div>
              )}
              {d.schedule?.length > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {d.schedule.map((c, i) => (
                    <div key={i} className="rounded-xl bg-black/20 px-3 py-2 text-xs">
                      <p className="text-mute">Cheque {i + 1} · {day(c.date)}</p>
                      <p className="mt-0.5 font-medium tabular-nums">{aed(c.amount)}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* The email itself, laid out like one. */}
          <div className="overflow-hidden rounded-2xl border border-stroke bg-surface-2">
            <div className="divide-y divide-stroke text-sm">
              <div className="flex gap-3 px-4 py-2.5"><span className="w-16 shrink-0 text-mute">To</span><span className="min-w-0 break-all">{d.to}</span></div>
              {d.cc?.length > 0 && <div className="flex gap-3 px-4 py-2.5"><span className="w-16 shrink-0 text-mute">Cc</span><span className="min-w-0 break-all">{d.cc.join(', ')}</span></div>}
              <div className="flex gap-3 px-4 py-2.5"><span className="w-16 shrink-0 text-mute">Subject</span><span className="min-w-0 font-medium">{d.subject}</span></div>
            </div>
            <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Email" onPaste={pastePlain}
              className="block h-[45dvh] min-h-60 w-full resize-y border-t border-stroke bg-transparent px-4 py-3.5 text-[15px] leading-relaxed outline-none" />
            {(d.attachments.length > 0 || files.length > 0) && (
              <div className="flex flex-wrap gap-1.5 border-t border-stroke px-4 py-2.5">
                {d.attachments.map((a) => <span key={a} className="flex items-center gap-1 rounded-full bg-white/5 px-2.5 py-1 text-xs text-mute"><Paperclip size={12} /> {a}</span>)}
                {files.map((f, i) => (
                  <span key={`${f.name}-${f.size}`} className="flex max-w-full items-center gap-1 rounded-full bg-p1/10 py-1 pl-2.5 pr-1 text-xs">
                    <Paperclip size={12} className="shrink-0" /> <span className="truncate">{f.name}</span> <span className="shrink-0 text-mute">{fileSize(f.size)}</span>
                    <button type="button" disabled={busy || testing} onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}
                      className="grid size-5 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt disabled:opacity-40"><X size={12} /></button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {ask.action === 'reply' && (
            <form onSubmit={(e) => { e.preventDefault(); if (wish.trim() && !rewriting) rewrite(); }}
              className="flex items-center gap-2 rounded-2xl border border-stroke bg-surface-2 py-1.5 pl-4 pr-1.5">
              <Sparkles size={15} className="shrink-0 text-p1" />
              <input value={wish} onChange={(e) => setWish(e.target.value)} disabled={rewriting} aria-label="Ask Reem to write the reply"
                placeholder="Tell Reem what to say, e.g. we agree with his offer"
                className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-mute" />
              <Btn primary busy={rewriting} disabled={!wish.trim() || busy}>Write</Btn>
            </form>
          )}
          {reply && (ideas.length > 0 || d.saved) && (
            <div className="-mt-2 flex flex-wrap items-center gap-1.5">
              {ideas.map((x) => (
                <button key={x} type="button" disabled={rewriting || busy} onClick={() => rewrite(x)}
                  className="rounded-full border border-p1/30 bg-p1/[0.06] px-3 py-1.5 text-left text-xs transition hover:bg-p1/15 disabled:opacity-40">{x}</button>
              ))}
              {d.saved && (
                <span className="ml-auto flex items-center gap-1.5 text-xs text-mute">Your draft is kept
                  <button type="button" onClick={startAgain} disabled={rewriting || busy} className="underline hover:text-txt">Start again</button>
                </span>
              )}
            </div>
          )}
          <div className="rounded-2xl border border-dashed border-stroke px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Send test to</span>
              <input value={testTo} onChange={(e) => { setTestTo(e.target.value); setTested(''); }} type="email" inputMode="email" aria-label="Send the test to"
                placeholder="you@company.com" className="min-w-0 flex-1 rounded-full border border-stroke bg-black/20 px-3 py-1.5 text-sm outline-none focus:border-p1/60" />
              <Btn busy={testing} disabled={!testTo.trim() || !text.trim() || busy} onClick={sendTest}><Send size={14} /> Send test</Btn>
            </div>
            <p className="mt-1.5 text-xs text-mute">
              {tested ? <span className="text-txt">Test sent to {tested}. Nothing went to the tenant and nothing changed.</span>
                : 'The same email, with the contract and your attached files if there are any, marked [TEST]. The tenant gets nothing and saifsys does not change.'}
            </p>
          </div>

          {d.draftKept && <p className="flex items-start gap-1.5 text-xs text-mute"><FileText size={13} className="mt-px shrink-0" /> Your saved draft. saifsys's figures are the same as when you saved it.</p>}
          {d.draftChanged && <p className="flex items-start gap-1.5 text-xs text-warn"><AlertTriangle size={13} className="mt-px shrink-0" /> saifsys's figures changed since you saved the draft, so Reem wrote the email again with the new figures. Your own changes to the words were not kept: check it before you send.</p>}
          {d.sendOn && <p className="flex items-start gap-1.5 text-xs text-mute"><Clock size={13} className="mt-px shrink-0" /> It is too early for the offer: Reem sends it by itself on {day(d.sendOn)}, 120 days before the lease ends.</p>}
          {ask.action === 'convert' && <p className="text-xs text-mute">saifsys makes the new lease and its cheques now, then this email goes to the tenant.</p>}
          <Problem text={error} />
          {figureProblems(text).length > 0 && (
            <div role="alert" className="rounded-2xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
              <p className="font-medium">The figures in this email do not add up. Check them before you send:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{figureProblems(text).map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          <div className="sticky bottom-0 -mx-5 flex flex-wrap justify-end gap-2 border-t border-stroke bg-surface px-5 pb-1 pt-3">
            {ask.action === 'reply' && <Btn busy={rewriting} disabled={!text.trim() || busy} onClick={() => rewrite()}><Sparkles size={14} /> Rewrite with Reem</Btn>}
            {!d.sendOn && (
              <>
                <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles([...e.target.files]); e.target.value = ''; }} />
                <Btn disabled={busy || rewriting} onClick={() => picker.current?.click()}><Paperclip size={14} /> Attach{files.length ? ` (${files.length})` : ''}</Btn>
              </>
            )}
            <Btn onClick={onClose}>Cancel</Btn>
            {ask.action === 'start' && <Btn busy={drafting} disabled={!text.trim() || busy} onClick={saveDraft}><FileText size={14} /> Save as draft</Btn>}
            <Btn primary busy={busy} disabled={!text.trim() || rewriting || drafting} onClick={send}>{d.sendOn ? <><Clock size={14} /> Send on {day(d.sendOn)}</> : <><Send size={14} /> Send</>}</Btn>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/**
 * "Email someone": an email about this lease to accounts, legal or a colleague, never the
 * tenant. Tap why, and Reem writes it from the lease's figures; the person reads it, changes
 * what they like, and sends it from their own mailbox.
 */
function TeamMail({ id, onClose, onSent }) {
  const [setup, setSetup] = useState(null);
  const [reason, setReason] = useState('');
  const [to, setTo] = useState([]);
  const [cc, setCc] = useState([]);
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(''); // 'write' | 'send'
  const [error, setError] = useState('');
  const [drafted, setDrafted] = useState(false); // Reem has written it once: the button says Write again
  useEffect(() => { api.get(`/lease-renewals/${id}/team-mail`).then(setSetup).catch((e) => setError(e.message)); }, [id]);

  // What is in the email box goes with it: a few words ("ask them to confirm by Thursday"),
  // or the draft with the person's changes, and Reem writes it again from that. There is no
  // separate box for a note (the user, 2026-11-13).
  const write = async (why = reason, list = to, note = text) => {
    setBusy('write'); setError('');
    try {
      const d = await api.post(`/lease-renewals/${id}/team-mail/draft`, { reason: why, note, to: list });
      setSubject(d.subject); setText(d.body); setDrafted(true);
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  // Picking why also picks who (accounts@ for an accounts review), and writes it unless it is "Other",
  // which needs a few words first.
  const pick = (r) => {
    setReason(r.key);
    const list = r.to.length ? r.to : to;
    setTo(list);
    if (r.key !== 'other') write(r.key, list, ''); // a new reason: a fresh draft
  };
  const send = async () => {
    setBusy('send'); setError('');
    try { await api.post(`/lease-renewals/${id}/team-mail`, { reason, to, cc, subject, text }); onSent(); } catch (e) { setError(e.message); setBusy(''); }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
    {/* The form scrolls; Cancel and Send stay at the bottom of the panel. */}
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
      {!setup ? (error ? <Problem text={error} /> : <div className="grid place-items-center py-10 text-mute"><Loader2 className="animate-spin" /></div>) : (
        <div className="space-y-4">
          {setup.problem && <Problem text={setup.problem} />}
          <div>
            <p className="mb-1.5 text-sm">What is it for?</p>
            <div className="flex flex-wrap gap-1.5">
              {setup.reasons.map((r) => (
                <button key={r.key} type="button" onClick={() => pick(r)} disabled={busy === 'write'}
                  className={`rounded-full px-4 py-2 text-sm transition disabled:opacity-60 ${reason === r.key ? 'bg-p1/30 text-txt' : 'bg-white/5 text-mute hover:text-txt'}`}>{r.label}</button>
              ))}
            </div>
          </div>

          {reason && (
            <>
              <div className="overflow-hidden rounded-2xl border border-stroke bg-surface-2">
                <div className="divide-y divide-stroke text-sm">
                  <div className="flex items-center gap-3 px-4 py-2"><span className="w-16 shrink-0 text-mute">From</span><span className="min-w-0 break-all">{setup.from || 'Your mailbox (not connected)'}</span></div>
                  <div className="flex items-center gap-3 px-4 py-2"><span className="w-16 shrink-0 text-mute">To</span>
                    <Picker multi value={to} onChange={setTo} options={setup.addresses} placeholder="Choose who" searchPlaceholder="Search the address book" className="min-w-0 flex-1" /></div>
                  <div className="flex items-center gap-3 px-4 py-2"><span className="w-16 shrink-0 text-mute">Cc</span>
                    <Picker multi value={cc} onChange={setCc} options={setup.addresses} placeholder="No one" searchPlaceholder="Search the address book" className="min-w-0 flex-1" /></div>
                  <div className="flex items-center gap-3 px-4 py-2"><span className="w-16 shrink-0 text-mute">Subject</span>
                    <input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" placeholder={busy === 'write' ? 'Reem is writing…' : ''}
                      className="min-w-0 flex-1 bg-transparent py-1 font-medium outline-none placeholder:text-mute/70" /></div>
                </div>
                {busy === 'write'
                  ? <div className="grid h-[34dvh] min-h-52 place-items-center border-t border-stroke text-sm text-mute"><span className="flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> Reem is writing it from this lease…</span></div>
                  : <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Email" onPaste={pastePlain}
                      placeholder={reason === 'other' ? 'Say in a few words what it is about, then tap Write with Reem. Or write the whole email yourself.' : ''}
                      className="block h-[34dvh] min-h-52 w-full resize-y border-t border-stroke bg-transparent px-4 py-3.5 text-[15px] leading-relaxed outline-none placeholder:text-mute/70" />}
              </div>

            </>
          )}

          <Problem text={error} />
        </div>
      )}
    </div>
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-stroke px-5 pb-safe pt-3">
      {reason && (
        <Btn busy={busy === 'write'} disabled={busy === 'send' || (reason === 'other' && !text.trim())} onClick={() => write()}
          title="Reem writes it again from what is in the email box: your changes, or a few words of what you want">
          <Sparkles size={14} /> {drafted ? 'Write again' : 'Write with Reem'}
        </Btn>
      )}
      <span className="flex-1" />
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn primary busy={busy === 'send'} disabled={!setup?.from || !to.length || !subject.trim() || !text.trim() || busy === 'write'} onClick={send}><Send size={14} /> Send</Btn>
    </div>
    </div>
  );
}

/** A step that needs a figure first: the counter rent, the index increase, or the agreed rent. */
function AskFigure({ r, action, onClose, onNext, onSaved }) {
  // Change figures starts from the figures the renewal has now, and saves with no email.
  const quiet = action === 'figures';
  const [value, setValue] = useState(action === 'accept' ? String(Math.round(r.renewal.tenantOffer ?? r.renewal.offer)) : quiet ? String(Math.round(r.renewal.offer)) : '');
  const [cheques, setCheques] = useState(String(r.renewal.cheques || 4));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState('pct'); // for the index: the % the calculator allows, or the rent it gives
  const current = Number(r.annual_rent);
  const index = action === 'index';
  const preview = index && mode === 'pct' && value !== '' ? Math.max(current, Math.floor((current * (1 + Number(value) / 100)) / 100) * 100) : null;
  // Agree and Counter can change the admin and chiller fees, e.g. the tenant agreed to a lower
  // chiller with the admin fee waived. They start as the renewal has them.
  const f = !index && r.renewal.fees;
  const [admin, setAdmin] = useState(f ? String(f.admin) : '');
  const [chiller, setChiller] = useState(f ? String(f.chiller) : '');
  const feesAsk = f ? { admin_fees: admin === '' ? null : Number(admin), ...(f.chillerShown ? { chiller_charges: chiller === '' ? null : Number(chiller) } : {}) } : {};
  const feesMoved = f && ((admin !== '' && Number(admin) !== f.admin) || (f.chillerShown && chiller !== '' && Number(chiller) !== f.chiller));
  const ask = index
    ? (mode === 'pct' ? { id: r.renewal.id, action, pct: Number(value) } : { id: r.renewal.id, action, rent: Number(value) })
    : { id: r.renewal.id, action, rent: Number(value), ...feesAsk };
  const save = async () => {
    setBusy(true); setError('');
    try {
      await api.post(`/lease-renewals/${r.renewal.id}/figures`, { rent: Number(value), cheques: Number(cheques), ...feesAsk });
      onSaved();
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Sheet title={TITLES[action]} onClose={onClose}>
      <div className="space-y-4">
        {index && (
          <>
            <p className="text-sm text-mute">Check this unit on DLD's Rental Index calculator, then enter what it allows. Current rent {aed(current)}.</p>
            <a href={DLD_RENTAL_INDEX} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-p1 underline">Open the calculator <ExternalLink size={13} /></a>
            <div className="grid grid-cols-2 rounded-full bg-white/5 p-1 text-sm">
              {[['pct', 'Allowed increase %'], ['rent', 'Index rent']].map(([k, l]) => (
                <button key={k} onClick={() => { setMode(k); setValue(''); }} className={`rounded-full py-1.5 ${mode === k ? 'bg-white/15 text-txt' : 'text-mute'}`}>{l}</button>
              ))}
            </div>
          </>
        )}
        {index && mode === 'pct' ? (
          <div className="flex flex-wrap gap-1.5">
            {[0, 5, 10, 15, 20].map((p) => (
              <button key={p} onClick={() => setValue(String(p))} className={`rounded-full px-4 py-2 text-sm ${value === String(p) ? 'bg-p1/30 text-txt' : 'bg-white/5 text-mute'}`}>{p}%</button>
            ))}
          </div>
        ) : (
          <label className="block space-y-1.5 text-sm">
            <span>{action === 'accept' ? 'The rent agreed' : index ? 'The index rent' : quiet ? 'Yearly rent' : 'Your counter-offer'}</span>
            <Money value={value} onChange={setValue} autoFocus />
          </label>
        )}
        {quiet && (
          <div className="space-y-1.5 text-sm">
            <span>Cheques</span>
            <div className="flex flex-wrap gap-1.5">
              {[1, 2, 3, 4, 6, 12].map((n) => (
                <button key={n} onClick={() => setCheques(String(n))} className={`rounded-full px-4 py-2 text-sm ${cheques === String(n) ? 'bg-p1/30 text-txt' : 'bg-white/5 text-mute'}`}>{n}</button>
              ))}
            </div>
          </div>
        )}
        {preview !== null && <p className="text-sm">The offer will be <b>{aed(preview)}</b> a year.</p>}
        {f && (
          <div className="grid grid-cols-2 gap-3">
            {f.chillerShown && (
              <label className="block space-y-1.5 text-sm">
                <span>Chiller fee <span className="text-mute">(before VAT)</span></span>
                <Money value={chiller} onChange={setChiller} />
              </label>
            )}
            <label className="block space-y-1.5 text-sm">
              <span>Admin fee <span className="text-mute">(0 = waived)</span></span>
              <Money value={admin} onChange={setAdmin} />
            </label>
          </div>
        )}
        {feesMoved && !quiet && <p className="text-xs text-mute">saifsys's renewal and the contract change to these fees when you tap Send. The next screen shows the new total and cheques first.</p>}
        {quiet && <p className="text-xs text-mute">Saved in Reem and in saifsys (the renewal and the draft lease). No email goes to the tenant; the next email or contract carries these figures.</p>}
        <Problem text={error} />
        <div className="flex justify-end">
          {quiet
            ? <Btn primary busy={busy} disabled={value === ''} onClick={save}><Check size={14} /> Save figures</Btn>
            : <Btn primary disabled={value === ''} onClick={() => onNext(ask)}><Mail size={14} /> Write the email</Btn>}
        </div>
      </div>
    </Sheet>
  );
}

// ---------- one renewal ----------

function Renewal({ id, onBack, chat = null }) {
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState(null); // { figure: action } | { compose: ask } | { lease: id } | { hold: true }
  // The panel on the right: Ask AI (the chat beside this renewal) or Email someone, one at a time.
  const [side, setSide] = useState(null); // { kind: 'chat', conv } | { kind: 'team' }
  const [leaving, setLeaving] = useState(false); // the panel is sliding out: it goes once the slide ends
  const talk = side?.kind === 'chat' ? side.conv : null;
  const closeSide = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(() => { setSide(null); setLeaving(false); }, 260);
  };
  const openTalk = async () => {
    setBusy('chat'); setError('');
    try { setLeaving(false); setSide({ kind: 'chat', conv: (await api.post(`/lease-renewals/${id}/chat`)).conversationId }); } catch (e) { setError(e.message); }
    setBusy('');
  };
  const openTeam = () => { setLeaving(false); setSide({ kind: 'team' }); };
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api.get(`/lease-renewals/${id}`).then(setR).catch((e) => setError(e.message)), [id]);
  const [checked, setChecked] = useState('');
  const checkNow = async () => {
    setBusy('check'); setError(''); setChecked('');
    try {
      const before = r?.events?.length || 0;
      await api.post('/lease-renewals/check');
      const fresh = await api.get(`/lease-renewals/${id}`);
      setR(fresh);
      setChecked(fresh.events.length > before ? '' : 'Nothing new yet.');
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  // Every email with the tenant in the Tenant care inbox since the lease began, onto the timeline.
  // Legal's notice: the emails with the tenant in legal@ and Tenant care, only when tapped.
  const bringLegal = async () => {
    setBusy('legal'); setError(''); setChecked('');
    try {
      const { n } = await api.post(`/lease-renewals/${id}/notice/bring-in`);
      setChecked(n ? `${n} email${n > 1 ? 's' : ''} brought in.` : 'No new emails with this tenant.');
      await load();
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  const bringPast = async () => {
    setBusy('past'); setError(''); setChecked('');
    try {
      const { n, removed } = await api.post(`/lease-renewals/${id}/past-emails`);
      setR(await api.get(`/lease-renewals/${id}`));
      const said = [n && `${n} email${n > 1 ? 's' : ''} brought in`, removed && `${removed} not with this tenant taken off`].filter(Boolean).join(', ');
      setChecked(said ? `${said}.` : 'No other emails with this tenant in the Tenant care inbox.');
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  // An advisor's box taken off the timeline: only advice, never an email or a step.
  const removeAdvice = async (e) => {
    if (!confirm(`Delete ${e.title}?`)) return;
    setError('');
    try { await api.del(`/lease-renewals/${id}/advice/${e.id}`); await load(); } catch (err) { setError(err.message); }
  };
  // A note of the team's own on the timeline ("Tenant called, wants 4 cheques"): never emailed.
  const [noting, setNoting] = useState(false);
  const addNote = async (text) => {
    setError('');
    try { await api.post(`/lease-renewals/${id}/notes`, { text }); setNoting(false); await load(); } catch (err) { setError(err.message); }
  };
  useEffect(() => { load(); }, [load]);
  // The first time a renewal is opened, the tenant's emails since the lease began come in by
  // themselves (parking, repairs, the renewal), quietly: the button below looks again.
  const lookedPast = useRef(false);
  const neverLooked = r?.renewal && r.renewal.pastAt === null;
  useEffect(() => {
    if (!neverLooked || lookedPast.current) return;
    lookedPast.current = true;
    api.post(`/lease-renewals/${id}/past-emails`).then(({ n }) => n && load()).catch(() => {});
  }, [neverLooked, id, load]);

  const mark = async (what) => {
    if (what === 'not_renewing_quiet' && !confirm(`Mark this tenant as not renewing without emailing them? They leave when the lease ends (${day(r.end_date)}). saifsys is told too, and no more renewal emails go to the tenant.`)) return;
    if (what === 'agreed_quiet' && !confirm(`Mark this renewal as agreed at ${aed(r.renewal.tenantOffer ?? r.renewal.offer)} without emailing the tenant? Use this when they already have the contract and their cheques are in. saifsys is told it is accepted, nothing goes to the tenant, and it is then ready to renew in saifsys.`)) return;
    if (what === 'activate' && !confirm('Renew in saifsys now? saifsys makes the new lease and its cheques. Nothing is emailed to the tenant: tell them yourself with Reply if you want to.')) return;
    if (what === 'close' && !confirm('Take this renewal out of Reem? No more emails or reminders go to the tenant, and you handle it yourself.')) return;
    if (what === 'auto_off' && !confirm('Take over this lease? Reem stops answering the tenant, and you do each step by hand. You can hand it back later.')) return;
    if (what === 'delete_draft' && !confirm('Delete this draft? Nothing has gone to the tenant; the lease goes back to not started.')) return;
    if (what === 'dispute_off' && !confirm('Mark the dispute as settled? The red label goes and no dispute reminders are made. Reem still does not email the tenant by itself until you tap Hand back to Reem.')) return;
    if (what === 'dispute_on' && !confirm('Mark this renewal as a dispute? Reem stops emailing the tenant by itself, and staff answer every step by hand.')) return;
    if (what === 'notice_agrees' && !confirm(`Mark that the tenant agrees to leave when the lease ends (${day(r.end_date)})?`)) return;
    if (what === 'unschedule' && !confirm('Cancel this offer? Nothing has gone to the tenant; you can start it again.')) return;
    setBusy(what);
    try {
      await api.post(`/lease-renewals/${id}/mark`, { what });
      if (what === 'unschedule' || what === 'delete_draft') { onBack(); return; }
      await load();
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  const done = () => { setSheet(null); load(); };
  const readAgain = async (eventId) => {
    setBusy(`read-${eventId}`); setError('');
    try { await api.post(`/lease-renewals/${id}/events/${eventId}/read`); await load(); } catch (e) { setError(e.message); }
    setBusy('');
  };

  if (!r) {
    return (
      <Page title="Lease renewal" onBack={onBack}>
        {error ? <div className="pt-6"><Problem text={error} /></div> : <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div>}
      </Page>
    );
  }
  const rn = r.renewal;
  const s = rn.status;
  const act = {
    accept: { label: `Agree ${aed(rn.tenantOffer ?? rn.offer)}`, icon: Check, run: () => setSheet({ figure: 'accept' }) },
    counter: { label: 'Counter', icon: HandCoins, run: () => setSheet({ figure: 'counter' }) },
    figures: { label: 'Change figures, no email', icon: HandCoins, run: () => setSheet({ figure: 'figures' }) },
    index: { label: 'RERA index rent', icon: Scale, run: () => setSheet({ figure: 'index' }) },
    reply: { label: 'Reply', icon: Reply, run: () => setSheet({ compose: { id, action: 'reply' } }) },
    remind: { label: 'Send the reminder', icon: BellRing, run: () => setSheet({ compose: { id, action: 'remind' } }) },
    seen: { label: 'No reply needed', icon: Check, run: () => mark('seen'), busy: busy === 'seen' },
    fix: { label: 'Ask to fix', icon: Repeat, run: () => setSheet({ compose: { id, action: 'fix' } }) },
    papers_ok: { label: 'Papers OK', icon: ShieldCheck, run: () => mark('papers_ok'), busy: busy === 'papers_ok' },
    // Renewing in saifsys only makes the new lease: no email goes with it.
    convert: { label: 'Renew in saifsys', icon: FileText, run: () => mark('activate'), busy: busy === 'activate' },
    agreed_quiet: { label: 'Agreed already, no email', icon: Check, run: () => mark('agreed_quiet'), busy: busy === 'agreed_quiet' },
    not_renewing: { label: 'Not renewing', icon: Ban, run: () => setSheet({ compose: { id, action: 'not_renewing' } }) },
    not_renewing_quiet: { label: 'Not renewing, no email', icon: Ban, run: () => mark('not_renewing_quiet'), busy: busy === 'not_renewing_quiet' },
    close: { label: 'Handle outside Reem', icon: X, run: () => mark('close'), busy: busy === 'close' },
    send_now: { label: 'Send now', icon: Send, run: () => mark('send_now'), busy: busy === 'send_now' },
    unschedule: { label: 'Cancel the offer', icon: X, run: () => mark('unschedule'), busy: busy === 'unschedule' },
    continue_draft: { label: 'Continue the offer', icon: Mail, run: () => rn.draft?.ask && setSheet({ compose: rn.draft.ask }) },
    delete_draft: { label: 'Delete draft', icon: X, run: () => mark('delete_draft'), busy: busy === 'delete_draft' },
    dispute_off: { label: 'Dispute settled', icon: ShieldCheck, run: () => mark('dispute_off'), busy: busy === 'dispute_off' },
    dispute_on: { label: 'Mark as dispute', icon: Scale, run: () => mark('dispute_on'), busy: busy === 'dispute_on' },
    legal_reply: { label: 'Reply from legal@', icon: Reply, run: () => setSheet({ legalReply: '' }) },
    legal_bring: { label: 'Bring in emails', icon: Inbox, run: () => bringLegal(), busy: busy === 'legal' },
    notice_agrees: { label: 'Tenant agrees to leave', icon: Check, run: () => mark('notice_agrees'), busy: busy === 'notice_agrees' },
  };
  // The Dispute label on or off, by hand, while the renewal is still open: Reem sets it from an
  // email but never takes it off, so a settled dispute would otherwise stay red for good.
  const step = r.legal ? noticeStep(r) : nextStep(r);
  if (['offer_sent', 'negotiating', 'agreed', 'papers_ok'].includes(s)) step.more = [...step.more, rn.dispute ? 'dispute_off' : 'dispute_on'];
  const rise = rn.offer && r.annual_rent ? ((Number(rn.agreed ?? rn.offer) - r.annual_rent) / r.annual_rent) * 100 : null;

  return (
    <Page title={`${r.building} · ${r.unit}`} onBack={onBack}>
      {/* The page keeps its full width when Ask AI opens: the panel lies over it (the user, 2026-12-05). */}
      <div className="space-y-5 pb-10">
        {/* Who, the rent, and the time left: one band across the top */}
        <div className="rounded-3xl border border-stroke bg-white/[0.04] px-5 py-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
            <div className="min-w-0 flex-1 basis-60">
              <div className="flex items-center gap-2">
                <p className="truncate text-lg font-medium">{r.tenant}</p>
                <Chip c={chipOf(r)} />
              </div>
              <p className="truncate text-sm text-mute">{r.building} · Unit {r.unit} · {r.email}</p>
            </div>
            <Stat label="Current" value={aed(r.annual_rent)} muted />
            {rn.offer !== null && rn.offer !== undefined && <ArrowRight size={16} className="hidden shrink-0 text-mute sm:block" />}
            {rn.offer !== null && rn.offer !== undefined && <Stat label={`${rn.agreed ? 'Agreed' : 'Our offer'}${rn.rentSource?.kind === 'rera_index' ? ' · RERA index' : rn.rentSource?.kind === 'dld_api' ? ' · DLD API' : rn.rentSource?.kind === 'saifsys' ? ' · the staff\'s, in saifsys' : ''}`}
              value={aed(rn.agreed ?? rn.offer)} strong
              extra={rise !== null && Math.abs(rise) >= 0.05 ? <span className={rise > 0 ? 'text-ok' : 'text-warn'}>{rise > 0 ? '+' : ''}{rise.toFixed(1)}%</span> : null} />}
            {rn.tenantOffer && !rn.agreed && <Stat label="Tenant asks" value={aed(rn.tenantOffer)} />}
            {s === 'converted' && rn.start
              ? <Stat label="New term" value={`${day(rn.start)} – ${day(rn.end)}`} />
              : DONE.includes(s)
                ? <Stat label="Lease ends" value={day(r.end_date)} />
                : <Stat label="Lease ends" value={day(r.end_date)} extra={<span className={r.days_left <= 30 ? 'text-bad' : 'text-mute'}>{r.days_left} days</span>} />}
            {chat && !side && <Btn primary busy={busy === 'chat'} onClick={openTalk} className="shrink-0 lg:hidden"><Sparkles size={14} /> Ask AI</Btn>}
          </div>
        </div>

        {/* A person's Renewal Officer: where it stands and how the figures were worked out. */}
        {r.agent_note && (
          <div className={`rounded-3xl border px-5 py-4 text-sm ${r.agent_note.needs_you ? 'border-warn/40 bg-warn/[0.06]' : 'border-stroke bg-white/[0.04]'}`}>
            <p className="mb-1 flex items-center gap-1.5 text-xs text-mute"><Bot size={13} className="text-p1" /> {r.agent_note.by}{r.agent_note.owner ? ` (${r.agent_note.owner}'s agent)` : ''} · {new Date(r.agent_note.at * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
            <p className="whitespace-pre-wrap">{r.agent_note.text}</p>
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
          {/* What now, then the story */}
          <div className="min-w-0 space-y-5">
            <div className={`rounded-3xl border p-5 ${NEXT_TONE[step.tone]}`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex items-center gap-2 font-medium"><step.icon size={17} className="shrink-0" /> {step.title}</p>
                  {step.sub && <p className="mt-1 text-sm text-mute">{step.sub}</p>}
                </div>
                {(step.main.length > 0 || step.more.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {step.main.map((k, i) => { const a = act[k]; const I = a.icon; return <Btn key={k} primary={i === 0} busy={a.busy} onClick={a.run}><I size={14} /> {a.label}</Btn>; })}
                    {step.more.length > 0 && <More items={step.more.map((k) => ({ key: k, ...act[k] }))} />}
                  </div>
                )}
              </div>
              {/* On hold, or (before the offer goes) the way to hold it. */}
              {r.hold ? (
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-warn/30 pt-3">
                  <div className="min-w-0 flex-1 basis-56"><HoldLine hold={r.hold} /></div>
                  <Btn onClick={() => setSheet({ hold: true })}><CirclePause size={14} /> Edit or release</Btn>
                </div>
              ) : ['draft', 'scheduled'].includes(s) && (
                <div className="mt-3 border-t border-stroke pt-3">
                  <button onClick={() => setSheet({ hold: true })} className="flex items-center gap-1.5 rounded-full border border-warn/50 bg-warn/10 px-3 py-1.5 text-xs font-medium text-warn transition hover:bg-warn/20">
                    <CirclePause size={13} /> Put on hold
                  </button>
                </div>
              )}
              {rn.dispute && !DONE.includes(s) && (
                <p className="mt-3 flex items-start gap-2 border-t border-bad/30 pt-3 text-sm"><Scale size={15} className="mt-0.5 shrink-0 text-bad" /><span><b className="text-bad">The tenant disputes it:</b> <span className="text-mute">{rn.dispute}</span></span></p>
              )}
              {!DONE.includes(s) && (rn.auto || rn.reraPct !== null) && (
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-stroke pt-3">
                  <p className="min-w-0 flex-1 basis-56 text-sm text-mute">{r.paused
                    ? 'Reem is paused on every lease (Settings): staff do each step by hand.'
                    : rn.dispute && !rn.auto
                    ? 'The tenant disputes it, so Reem never emails them by itself: staff answer every step by hand.'
                    : rn.auto
                    ? 'Reem is running this lease by itself.'
                    : 'Staff are running this lease by hand. Reem only reads the emails and checks the papers.'}</p>
                  {rn.auto
                    ? <Btn busy={busy === 'auto_off'} onClick={() => mark('auto_off')}><HandCoins size={14} /> Take over</Btn>
                    : !rn.dispute && <Btn busy={busy === 'auto_on'} onClick={() => mark('auto_on')}><Sparkles size={14} /> Hand back to Reem</Btn>}
                </div>
              )}
              {rn.error && rn.waiting && <div className="mt-3"><Problem text={rn.error} /></div>}
              {error && <div className="mt-3"><Problem text={error} /></div>}
            </div>

            <div>
              <div className="mb-3 flex items-center gap-3 px-1">
                <p className="flex-1 text-xs font-medium tracking-[0.14em] text-mute">TIMELINE</p>
                {checked && <span className="text-xs text-mute">{checked}</span>}
                {!noting && (
                  <button onClick={() => setNoting(true)} title="A note for the team on this renewal. The tenant never sees it."
                    className="flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt">
                    <StickyNote size={13} /> Add a note
                  </button>
                )}
                <button onClick={bringPast} disabled={busy === 'past'} title="Every email with the tenant in the Tenant care inbox since the lease began"
                  className="flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt disabled:opacity-60">
                  <Mail size={13} className={busy === 'past' ? 'animate-pulse' : ''} /> {busy === 'past' ? 'Bringing in…' : 'Bring in past emails'}
                </button>
                {!DONE.includes(s) && (
                  <button onClick={checkNow} disabled={busy === 'check'}
                    className="flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt disabled:opacity-60">
                    <RefreshCw size={13} className={busy === 'check' ? 'animate-spin' : ''} /> {busy === 'check' ? 'Checking…' : 'Check for replies'}
                  </button>
                )}
              </div>
              {noting && <div className="mb-3"><NoteBox onSave={addNote} onCancel={() => setNoting(false)} /></div>}
              <Timeline r={r} busy={busy} onReadAgain={readAgain} onRemove={removeAdvice} onNotes={load} onReply={r.legal ? (words) => setSheet({ legalReply: words || '' }) : !DONE.includes(s) || s === 'converted' ? (words) => setSheet({ compose: { id, action: 'reply', words } }) : null} />
            </div>
          </div>

          {/* The cheques and the advisors, to the side */}
          <aside className="divide-y divide-stroke rounded-3xl border border-stroke bg-white/[0.04] lg:sticky lg:top-4">
            <section className="p-5"><CurrentLease leaseId={r.lease_id} onOpen={(lid) => setSheet({ lease: lid })} /></section>
            {rn.schedule && (
              <section className="p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="font-medium">Cheques</p>
                  <p className="text-xs text-mute">{day(rn.start)} – {day(rn.end)}</p>
                </div>
                <table className="mt-2 w-full text-sm">
                  <tbody>
                    {rn.schedule.map((c, i) => (
                      <tr key={`${c.date}-${i}`}>
                        <td className="py-1 text-mute">{day(c.date)}</td>
                        <td className="py-1 text-right tabular-nums">{aed(c.amount)}</td>
                      </tr>
                    ))}
                    {rn.total !== null && (
                      <tr className="border-t border-stroke/70"><td className="pt-2 text-mute">Total</td><td className="pt-2 text-right font-medium tabular-nums">{aed(rn.total)}</td></tr>
                    )}
                  </tbody>
                </table>
                {rn.workflowId && <p className="mt-2 text-xs text-mute">saifsys renewal #{rn.workflowId}</p>}
              </section>
            )}
            {r.ruleBook && <RuleCard text={r.ruleBook} unitType={r.unit_type} bedrooms={r.bedrooms} rent={rn.indexRent ?? rn.agreed ?? rn.offer ?? null} />}
            <section className="p-5">
              <p className="font-medium">Email the team</p>
              <p className="mt-1 text-xs text-mute">Accounts review, legal, or a colleague. Reem writes it from this lease; it goes from your own mailbox.</p>
              {side?.kind === 'team'
                ? <Btn onClick={closeSide} className="mt-3 w-full justify-center"><X size={14} /> Close Email someone</Btn>
                : <Btn onClick={openTeam} className="mt-3 w-full justify-center"><Mail size={14} /> Email someone</Btn>}
            </section>
            <section className="p-5">
              <p className="font-medium">Ask AI</p>
              <p className="mt-1 text-xs text-mute">Your AI chat, on the right. It already knows this lease, the old lease from saifsys and every email with the tenant.</p>
              <div className="mt-3 grid gap-2">
                {chat && (talk
                  ? <Btn onClick={closeSide} className="justify-center"><X size={14} /> Close Ask AI</Btn>
                  : <Btn primary busy={busy === 'chat'} onClick={openTalk} className="justify-center"><Sparkles size={14} /> Ask AI</Btn>)}
                <a href={`/api/lease-renewals/${id}/case-pack`} download
                  className="flex items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute transition hover:text-txt">
                  <FolderDown size={14} /> RDC case pack
                </a>
              </div>
            </section>
          </aside>
        </div>
      </div>
      {sheet?.figure && <AskFigure r={r} action={sheet.figure} onClose={() => setSheet(null)} onNext={(ask) => setSheet({ compose: ask })} onSaved={done} />}
      {sheet?.compose && <Compose ask={sheet.compose} onClose={() => setSheet(null)} onSent={done} />}
      {sheet?.lease && <LeaseSheet id={sheet.lease} onClose={() => setSheet(null)} />}
      {sheet?.hold && <HoldSheet lease={r} onClose={() => setSheet(null)} onDone={done} />}
      {sheet && 'legalReply' in sheet && (
        <Sheet title="Reply from legal@" icon={<Reply size={18} className="text-mute" />} wide="text" onClose={() => setSheet(null)}>
          <LegalCompose draftBody={{ id }} sendTo={`/lease-renewals/${id}/notice/reply`} sendLabel="Send from legal@" firstText={sheet.legalReply}
            intro={`To ${r.email}, from legal@ainalreempro.com, on the same thread.`} onSent={done} />
        </Sheet>
      )}
      {/* The chat beside the renewal: the same chat as everywhere, which already knows this lease.
          On a computer it sits on the right, over the page; on a phone it covers the page. */}
      {side?.kind === 'team' && (
        <SidePanel key="team" leaving={leaving} icon={Mail} title="Email someone" subtitle={`About ${r.building} ${r.unit} · from your own mailbox`} onClose={closeSide}>
          <TeamMail id={id} onClose={closeSide} onSent={() => { closeSide(); load(); }} />
        </SidePanel>
      )}
      {talk && chat && (
        <div key={`chat-${talk}`} className={`${leaving ? 'ask-ai-out' : 'ask-ai-in'} fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-stroke bg-[var(--color-bg)] shadow-2xl shadow-black/50 lg:w-[24rem] xl:w-[28rem]`}>
          <Chat key={talk} {...chat} conversationId={talk} embedded title={`Ask AI · ${r.building} ${r.unit}`} subtitle="Knows this lease and every email" onClose={closeSide}
            intro={{
              title: `${r.tenant} · ${r.building} ${r.unit}`,
              text: 'I have this renewal, the old lease from saifsys and every email with the tenant. Ask me anything about it.',
              prompts: [
                'Where does this renewal stand, in short?',
                'Compare the old lease charges with our offer',
                r.renewal.dispute ? 'What exactly is the tenant disputing, and how should we answer?' : 'What did the tenant say so far?',
                'Write a reply to the tenant',
              ],
            }} />
        </div>
      )}
    </Page>
  );
}

/**
 * A panel that slides in from the right of the renewal page, as Ask AI does: on a computer
 * it lies over the page's right side, on a phone it covers the page. Used by Email someone.
 */
function SidePanel({ leaving, icon: I, title, subtitle, onClose, children }) {
  return (
    <div className={`${leaving ? 'ask-ai-out' : 'ask-ai-in'} fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-stroke bg-[var(--color-bg)] shadow-2xl shadow-black/50 lg:w-[24rem] xl:w-[28rem]`}>
      <header className="flex items-center gap-3 border-b border-stroke/60 px-4 pb-2 pt-safe">
        <span className="my-1 grid size-[38px] shrink-0 place-items-center rounded-full bg-gradient-to-br from-p1 via-p2 to-p3 text-white"><I size={17} /></span>
        <span className="min-w-0 flex-1 py-1">
          <span className="block truncate font-medium leading-tight">{title}</span>
          {subtitle && <span className="block truncate text-xs text-mute">{subtitle}</span>}
        </span>
        <button onClick={onClose} aria-label={`Close ${title}`} title="Close"
          className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={20} /></button>
      </header>
      {children}
    </div>
  );
}

// ---------- the lease from saifsys ----------

const STATUS_TONE = { cleared: 'text-ok', bounced: 'text-bad', legal_escalated: 'text-bad', pending: 'text-mute', deposited: 'text-mute' };

/**
 * The lease that is ending, as saifsys has it: rent, every charge, the deposit, what is owed,
 * the cheques and how each went, and the earlier leases on the unit, so nobody has to go back
 * to saifsys to see last year's charges. Read live (server/leases.js); view only.
 */
function CurrentLease({ leaseId, onOpen, compact = false }) {
  const [f, setF] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.get(`/leases/${leaseId}`).then(setF).catch((e) => setError(e.message)); }, [leaseId]);
  if (error) return <p className="text-xs text-mute">Current lease: {error}</p>;
  if (!f) return <p className="flex items-center gap-2 text-xs text-mute"><Loader2 size={13} className="animate-spin" /> Reading the lease from saifsys…</p>;
  return (
    <div className="text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-medium">Current lease</p>
        <p className="text-xs text-mute">{f.lease.number || `#${f.lease.id}`}</p>
      </div>
      <p className="mt-0.5 text-xs text-mute">{day(f.lease.start_date)} – {day(f.lease.end_date)} · {f.lease.status}</p>
      <LeaseFigures f={f} compact={compact} onOpen={onOpen} />
    </div>
  );
}

/** The figures of one lease file: shared by the panel and the sheet for an earlier lease. */
function LeaseFigures({ f, compact = false, onOpen }) {
  const l = f.lease;
  const [showCheques, setShowCheques] = useState(!compact);
  const charges = [
    ['Chiller', l.chiller_fee], ['Admin fee', l.admin_fee], ['Parking', l.parking_fee], ['Storeroom', l.store_fee],
    ['Service charge / month', l.service_charge_monthly], ['Security deposit', l.security_deposit],
  ].filter(([, v]) => Number(v) > 0);
  const owed = Number(f.money?.outstanding) || 0;
  const cheques = f.cheques || [];
  return (
    <>
      <div className="mt-3 space-y-1.5">
        <Line label={`Rent · ${l.installments} cheque${l.installments === 1 ? '' : 's'}`} value={aed(l.annual_rent)} />
        {charges.map(([k, v]) => <Line key={k} label={k} value={aed(v)} />)}
        {!charges.length && <p className="text-xs text-mute">No other charges on the lease.</p>}
        {f.money && (
          <div className="flex items-baseline justify-between border-t border-stroke pt-1.5">
            <span className="text-mute">Owed now</span>
            <b className={owed > 0 ? 'text-bad' : 'text-ok'}>{owed > 0 ? aed(owed) : 'Nothing'}</b>
          </div>
        )}
        {(f.ejari?.number || l.ejari_number) && <Line label="Ejari" value={`${f.ejari?.number || l.ejari_number}${f.ejari?.expiry_date ? ` · ${day(f.ejari.expiry_date)}` : ''}`} />}
      </div>

      {cheques.length > 0 && (
        <div className="mt-3">
          <button onClick={() => setShowCheques(!showCheques)} className="flex items-center gap-1 text-xs text-p1">
            <ChevronLeft size={12} className={`transition ${showCheques ? 'rotate-90' : '-rotate-90'}`} /> {showCheques ? 'Hide' : 'Show'} the {cheques.length} cheques
          </button>
          {showCheques && (
            <table className="mt-1.5 w-full text-xs">
              <tbody>
                {cheques.map((c, i) => (
                  <tr key={`${c.number}-${i}`} title={c.bounced_reason || ''}>
                    <td className="py-0.5 text-mute">{day(c.date)}</td>
                    <td className="py-0.5 text-right tabular-nums">{aed(c.amount)}</td>
                    <td className={`py-0.5 pl-2 text-right ${STATUS_TONE[c.status] || 'text-mute'}`}>{String(c.status || '').replace(/_/g, ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {!compact && l.renewal_terms && <p className="mt-3 text-xs text-mute"><span className="text-txt">Renewal terms:</span> {l.renewal_terms}</p>}
      {!compact && l.notes && <p className="mt-2 whitespace-pre-wrap text-xs text-mute"><span className="text-txt">Notes:</span> {l.notes}</p>}

      <LeaseDocuments leaseId={l.id} open={!compact} />

      {onOpen && f.earlier?.length > 0 && (
        <div className="mt-3 border-t border-stroke pt-2.5">
          <p className="text-xs text-mute">Earlier leases on this unit</p>
          <div className="mt-1 space-y-1">
            {f.earlier.map((e) => (
              <button key={e.lease_id} onClick={() => onOpen(e.lease_id)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition hover:bg-white/10">
                <History size={13} className="shrink-0 text-mute" />
                <span className="min-w-0 flex-1 truncate">{day(e.start_date)} – {day(e.end_date)} · {e.tenant}</span>
                <ArrowRight size={12} className="shrink-0 text-mute" />
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The papers on the lease in saifsys (its Documents tab): signed contract, Ejari, IDs, cheque
 * copies, the tenant's portal scans. Each opens in a new tab, fetched from saifsys there and
 * then; Reem keeps none of them (server/leases.js).
 */
function LeaseDocuments({ leaseId, open: startOpen }) {
  const [docs, setDocs] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(startOpen);
  useEffect(() => { api.get(`/leases/${leaseId}/documents`).then((r) => setDocs(r.documents || [])).catch((e) => setError(e.message)); }, [leaseId]);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="mt-3 border-t border-stroke pt-2.5">
      {error ? <p className="text-xs text-mute">Documents: {error}</p>
        : !docs ? <p className="flex items-center gap-2 text-xs text-mute"><Loader2 size={12} className="animate-spin" /> Documents…</p>
        : !docs.length ? <p className="text-xs text-mute">No documents on this lease in saifsys.</p>
        : (
          <>
            <button onClick={() => setOpen(!open)} className="flex items-center gap-1 text-xs text-p1">
              <ChevronLeft size={12} className={`transition ${open ? 'rotate-90' : '-rotate-90'}`} /> {open ? 'Hide' : 'Show'} the {docs.length} document{docs.length === 1 ? '' : 's'}
            </button>
            {open && (
              <div className="mt-1 space-y-0.5">
                {docs.map((d) => {
                  const expired = d.expires && d.expires < today;
                  const Row = d.open ? 'a' : 'div';
                  return (
                    <Row key={d.id} {...(d.open ? { href: d.open, target: '_blank', rel: 'noreferrer' } : {})}
                      title={[d.file_name, d.uploaded_by && `uploaded by ${d.uploaded_by}`, d.from_lease && `from lease ${d.from_lease}`].filter(Boolean).join(' · ')}
                      className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${d.open ? 'transition hover:bg-white/10' : 'opacity-60'}`}>
                      <FileText size={13} className="shrink-0 text-mute" />
                      <span className="min-w-0 flex-1 truncate">{d.type}{d.from_lease ? <span className="text-mute"> · earlier lease</span> : null}</span>
                      {d.expires && <span className={`shrink-0 ${expired ? 'text-bad' : 'text-mute'}`}>{expired ? 'expired ' : ''}{day(d.expires)}</span>}
                      {d.open ? <ExternalLink size={12} className="shrink-0 text-mute" /> : <span className="shrink-0 text-mute">no file</span>}
                    </Row>
                  );
                })}
              </div>
            )}
          </>
        )}
    </div>
  );
}

/** An earlier lease on the unit, opened from the panel: the same figures, in a sheet. */
function LeaseSheet({ id, onClose }) {
  const [f, setF] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.get(`/leases/${id}`).then(setF).catch((e) => setError(e.message)); }, [id]);
  return (
    <Sheet title={f ? `Lease ${f.lease.number || f.lease.id}` : 'Lease'} onClose={onClose}>
      {!f ? (error ? <Problem text={error} /> : <div className="grid place-items-center py-10 text-mute"><Loader2 className="animate-spin" /></div>) : (
        <div className="text-sm">
          <p className="font-medium">{f.tenant?.name}</p>
          <p className="text-xs text-mute">{f.building} · Unit {f.unit} · {day(f.lease.start_date)} – {day(f.lease.end_date)} · {f.lease.status}</p>
          <LeaseFigures f={f} />
        </div>
      )}
    </Sheet>
  );
}

/** One figure in the top band. */
const Stat = ({ label, value, strong, muted, extra }) => (
  <div className="shrink-0">
    <p className="text-xs text-mute">{label}</p>
    <p className={`whitespace-nowrap ${strong ? 'text-xl font-semibold' : muted ? 'text-base text-mute' : 'text-base'}`}>
      {value}{extra && <span className="ml-1.5 text-xs font-normal">{extra}</span>}
    </p>
  </div>
);

const NEXT_TONE = {
  you: 'border-warn/40 bg-warn/[0.07]', bad: 'border-bad/40 bg-bad/[0.07]', go: 'border-p1/40 bg-p1/[0.08]',
  wait: 'border-stroke bg-white/[0.04]', done: 'border-ok/30 bg-ok/[0.06]',
};

/** Where the renewal stands, in one line, and the one or two steps that fit; the rest under More. */
/** What now on Legal's notice of non-renewal. Reem never emails on it by itself. */
function noticeStep(r) {
  const rn = r.renewal;
  const more = [rn.status === 'notice' ? 'notice_agrees' : null, rn.status === 'notice' ? (rn.dispute ? 'dispute_off' : 'dispute_on') : null].filter(Boolean);
  if (rn.status === 'not_renewing') {
    return { tone: 'done', icon: Ban, title: r.days_left < 0 ? `Closed: the tenant left on ${day(r.end_date)}` : `Tenant agreed to leave on ${day(r.end_date)}`,
      sub: 'After Legal\'s notice. Arrange the move-out inspection and the keys.', main: ['legal_reply', 'legal_bring'], more: [] };
  }
  if (rn.waiting === 'reply') {
    return { tone: rn.dispute ? 'bad' : 'you', icon: Inbox, title: 'The tenant replied to the notice', sub: 'Read their email on the timeline, then answer from legal@.', main: ['legal_reply', 'legal_bring'], more: [...more, 'seen'] };
  }
  return { tone: 'wait', icon: Clock, title: `Notice sent · the unit goes vacant on ${day(r.end_date)}`,
    sub: `${rn.lastOutAt ? `Last email ${when(rn.lastOutAt)}. ` : ''}A reply-all comes here by itself; a reply to legal@ only comes in when you tap Bring in emails.`,
    main: ['legal_reply', 'legal_bring'], more };
}

function nextStep(r) {
  const rn = r.renewal;
  const s = rn.status;
  const end = ['not_renewing', 'not_renewing_quiet', 'close'];
  if (s === 'draft') return { tone: 'you', icon: FileText, title: 'The offer is saved as a draft', sub: 'Nothing has gone to the tenant or saifsys, and Reem will not send it by itself.', main: ['continue_draft'], more: ['delete_draft'] };
  if (s === 'scheduled' && (!rn.auto || r.paused)) return { tone: 'you', icon: Send, title: 'The offer is ready: send it', sub: `Reem will not send it by itself. It was due on ${day(rn.sendOn)}.`, main: ['send_now'], more: ['unschedule'] };
  if (s === 'scheduled') return { tone: 'wait', icon: Clock, title: `Reem sends the offer on ${day(rn.sendOn)}`, sub: '120 days before the lease ends. Nothing has gone to the tenant yet.', main: ['send_now'], more: ['unschedule'] };
  if (s === 'converted') return { tone: 'done', icon: Check, title: 'Renewed', sub: 'saifsys has the new lease. You can still email the tenant with Reply.', main: ['reply'], more: [] };
  if (s === 'not_renewing' && r.days_left < 0) return { tone: 'done', icon: X, title: `Closed: the tenant left on ${day(r.end_date)}`, sub: 'They did not renew, as agreed. Nothing more goes to the tenant.', main: [], more: [] };
  if (s === 'not_renewing') return { tone: 'done', icon: Ban, title: `Not renewing: leaves on ${day(r.end_date)}`, sub: 'The lease runs to its end date as normal, rent and cheques included. No more renewal emails or reminders go to the tenant.', main: [], more: [] };
  if (s === 'closed') return { tone: 'done', icon: X, title: 'Handled outside Reem', sub: 'No more emails or reminders go to the tenant.', main: [], more: [] };
  // A disputing tenant silent for 25 days since our last email: Reem wrote a reminder, a person sends it.
  if (rn.disputeReminder && ['offer_sent', 'negotiating', 'agreed'].includes(s)) {
    return { tone: 'bad', icon: BellRing, title: `No reply to the dispute: reminder ${rn.disputeReminder.n} is ready`,
      sub: `${rn.lastOutAt ? `Our last email went ${when(rn.lastOutAt)}. ` : ''}Nothing goes to the tenant until you tap Send.`,
      main: ['remind', 'reply'], more: end };
  }
  if (s === 'papers_ok') return { tone: 'go', icon: FileText, title: 'Ready to renew in saifsys', sub: 'saifsys makes the new lease and its cheques. Nothing is emailed to the tenant.', main: ['convert'], more: ['reply', ...end] };
  if (s === 'agreed') {
    const p = rn.papers;
    if (p && !p.complete) return { tone: 'you', icon: ShieldAlert, title: `Papers: ${p.missing.length + p.wrong.length} to fix`, sub: 'See what is wrong on the timeline, and ask the tenant to fix it.', main: ['fix', 'papers_ok'], more: ['reply', 'convert', ...end] };
    if (p?.complete) return { tone: 'go', icon: ShieldCheck, title: 'The papers match', sub: 'The signed agreement and every cheque match saifsys. Have a look, then confirm.', main: ['papers_ok'], more: ['fix', 'reply', 'convert', ...end] };
    return { tone: 'wait', icon: Clock, title: 'Waiting for the papers', sub: rn.auto ? 'The signed agreement and the cheque photos. Reem checks them and asks for fixes; when they match, staff tap Renew in saifsys.' : 'The signed agreement and the cheque photos. Reem checks them when they arrive.', main: ['reply'], more: ['papers_ok', 'convert', ...end] };
  }
  // offer_sent / negotiating
  const all = ['accept', 'agreed_quiet', 'counter', 'figures', 'index', 'reply', ...end];
  const rest = (main) => all.filter((k) => !main.includes(k));
  if (rn.dispute && rn.waiting === 'reply') {
    const main = ['index', 'reply'];
    return { tone: 'bad', icon: Scale, title: 'The tenant disputes it: answer them', sub: 'Stay with your offer, or offer the rent the RERA index allows. The advisors can help.', main, more: [...rest(main), 'seen'] };
  }
  if (rn.waiting === 'reply') {
    const main = rn.tenantOffer ? ['accept', 'counter'] : ['accept', 'reply'];
    // The tenant "asking" for the rent we offered is agreeing, often with a condition: say so.
    if (rn.tenantOffer && Number(rn.tenantOffer) === Number(rn.agreed ?? rn.offer)) {
      return { tone: 'you', icon: Inbox, title: `The tenant agrees to ${aed(rn.tenantOffer)}`, sub: 'Read their email on the timeline first: they may ask for something with it.', main, more: [...rest(main), 'seen'] };
    }
    return { tone: 'you', icon: Inbox, title: rn.tenantOffer ? `The tenant asks for ${aed(rn.tenantOffer)}` : 'The tenant replied: answer them', sub: 'Read their email on the timeline.', main, more: [...rest(main), 'seen'] };
  }
  if (rn.waiting === 'no_answer') {
    const main = ['reply'];
    return { tone: 'bad', icon: Clock, title: 'No answer from the tenant',
      sub: rn.dispute ? 'Two dispute reminders went and the tenant has not answered. Decide the next step: legal, or RDC.' : `Reem reminded them ${rn.reminders} times. Write to them, or handle it yourself.`, main, more: rest(main) };
  }
  const main = ['reply'];
  return { tone: 'wait', icon: Clock, title: "Waiting for the tenant's reply",
    sub: `${rn.lastOutAt ? `Last email ${when(rn.lastOutAt)}. ` : ''}${rn.dispute
      ? 'The tenant disputes it: after 25 days of silence Reem gets a reminder ready, and you send it.'
      : `Reem reminds them after ten days of silence${rn.auto ? ' and answers their reply by itself' : ''}.`}`, main, more: rest(main) };
}

/** The steps that do not fit the moment, one tap away. */
function More({ items }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div ref={wrap} className="relative">
      <Btn onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}><MoreHorizontal size={14} /> More</Btn>
      {open && (
        <div role="menu" style={{ background: 'var(--color-surface-2)' }} className="menu-glass absolute right-0 top-full z-50 mt-1.5 min-w-52 overflow-hidden rounded-xl p-1.5 shadow-2xl shadow-black/50">
          {items.map((a) => { const I = a.icon; return (
            <button key={a.key} role="menuitem" onClick={() => { setOpen(false); a.run(); }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-white/10">
              <I size={14} className="shrink-0 text-mute" /> {a.label}
            </button>
          ); })}
        </div>
      )}
    </div>
  );
}

// ---------- the timeline: newest first ----------

const DOT = {
  out: ['bg-p1/20 text-p1', Send], in: ['bg-white/10 text-txt', Inbox], step: ['bg-white/5 text-mute', CircleDot],
  team: ['bg-sky-500/15 text-sky-300', Mail],
};

// The tab picked stays on this phone/computer, so a person who wants to see everything sees it every time.
const TAB_KEY = 'jarvis:renewal-timeline-tab';
const savedTab = () => { try { return localStorage.getItem(TAB_KEY) || 'renewal'; } catch { return 'renewal'; } };

/** The timeline in tabs: the renewal's own emails apart from repair tickets and everything else the tenant wrote. */
function Timeline({ r, busy, onReadAgain, onReply, onRemove, onNotes }) {
  const [tab, setTab] = useState(savedTab);
  const pick = (k) => { setTab(k); try { localStorage.setItem(TAB_KEY, k); } catch { /* storage blocked */ } };
  const topics = r.events.map(mailTopic);
  const count = (k) => (k === 'all' ? r.events.length : topics.filter((t) => t === k).length);
  const shown = r.events.filter((_, i) => tab === 'all' || topics[i] === tab);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1.5 px-1" role="tablist">
        {TOPICS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => pick(t.key)}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition ${tab === t.key ? 'border-p1/50 bg-p1/15 text-txt' : 'border-stroke text-mute hover:text-txt'}`}>
            {t.label} <span className={tab === t.key ? 'text-p1' : 'opacity-70'}>{count(t.key)}</span>
          </button>
        ))}
      </div>
      {!shown.length && <p className="px-1 text-sm text-mute">Nothing here.</p>}
    <ol className="relative space-y-3 pl-11">
      <span className="absolute bottom-3 left-[17px] top-3 w-px bg-gradient-to-b from-p1/50 via-stroke to-transparent" aria-hidden />
      {shown.map((e, i) => (e.kind === 'advice'
        ? <Advice key={e.id} e={e} newest={i === 0} onReply={onReply} onRemove={onRemove} />
        : e.kind === 'note'
          ? <Note key={e.id} e={e} renewalId={r.renewal.id} newest={i === 0} onChanged={onNotes} />
          : <Event key={e.id} e={e} r={r} newest={i === 0} busy={busy === `read-${e.id}`} onReadAgain={onReadAgain} />))}
    </ol>
    </>
  );
}

/** Where a note is typed, new or being changed. */
function NoteBox({ initial = '', onSave, onCancel }) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const save = async () => { if (!text.trim() || saving) return; setSaving(true); await onSave(text.trim()); setSaving(false); };
  return (
    <div className="rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] p-3">
      <textarea onPaste={pastePlain} value={text} onChange={(ev) => setText(ev.target.value)} autoFocus rows={3} maxLength={4000}
        onKeyDown={(ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) save(); if (ev.key === 'Escape') onCancel(); }}
        placeholder="e.g. Tenant called, wants 4 cheques instead of 3"
        className="w-full resize-y rounded-xl border border-stroke bg-black/10 p-2.5 text-sm outline-none focus:border-p1/50" />
      <div className="mt-2 flex items-center gap-2">
        <p className="flex-1 text-xs text-mute">Only the team sees this. Reem reads it when it writes a reply.</p>
        <button onClick={onCancel} className="rounded-full px-3 py-1.5 text-xs text-mute hover:text-txt">Cancel</button>
        <button onClick={save} disabled={!text.trim() || saving}
          className="flex items-center gap-1.5 rounded-full bg-p1 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50">
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Save note
        </button>
      </div>
    </div>
  );
}

/** A note the team wrote: whoever wrote it (or the master) can change or delete it. */
function Note({ e, renewalId, newest, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const save = async (text) => {
    setError('');
    try { await api.put(`/lease-renewals/${renewalId}/notes/${e.id}`, { text }); setEditing(false); await onChanged(); } catch (err) { setError(err.message); }
  };
  const remove = async () => {
    if (!confirm('Delete this note?')) return;
    setError('');
    try { await api.del(`/lease-renewals/${renewalId}/notes/${e.id}`); await onChanged(); } catch (err) { setError(err.message); }
  };
  return (
    <li className="relative">
      <span className="absolute -left-11 top-1 grid size-9 place-items-center rounded-full bg-amber-500/15 text-amber-500 ring-4 ring-[var(--color-surface)]"><StickyNote size={15} /></span>
      {editing ? <NoteBox initial={e.body} onSave={save} onCancel={() => setEditing(false)} /> : (
        <div className={`rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] p-3.5 ${newest ? 'shadow-lg shadow-black/20' : ''}`}>
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 text-xs text-mute">Note by {e.by || 'someone'} · {when(e.at)}{e.data?.edited ? ' · edited' : ''}{newest ? ' · latest' : ''} · only the team sees it</p>
            {e.mine && <>
              <button onClick={() => setEditing(true)} title="Change this note" aria-label="Change this note"
                className="-m-1 shrink-0 rounded-full p-1.5 text-mute transition hover:bg-white/10 hover:text-txt"><Pencil size={14} /></button>
              <button onClick={remove} title="Delete this note" aria-label="Delete this note"
                className="-m-1 shrink-0 rounded-full p-1.5 text-mute transition hover:bg-white/10 hover:text-bad"><Trash2 size={14} /></button>
            </>}
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{e.body}</p>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-bad">{error}</p>}
    </li>
  );
}

// Each advisor's bubble in its own colour, as on the team.
const TINT = {
  violet: 'border-violet-400/40 bg-violet-500/[0.07]', blue: 'border-sky-400/40 bg-sky-500/[0.07]', teal: 'border-emerald-400/40 bg-emerald-500/[0.07]',
  amber: 'border-amber-400/40 bg-amber-500/[0.07]', rose: 'border-rose-400/40 bg-rose-500/[0.07]', slate: 'border-slate-400/40 bg-slate-500/[0.07]',
};

// Advice someone hid stays hidden on this phone/computer after a reload, so a long
// timeline doesn't fill up again with views already read.
const HIDDEN_KEY = 'jarvis:renewal-advice-hidden';
const hiddenAdvice = () => { try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]')); } catch { return new Set(); } };
const saveHidden = (id, hide) => {
  try {
    const s = hiddenAdvice();
    if (hide) s.add(id); else s.delete(id);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...s].slice(-500)));
  } catch { /* storage blocked: hiding still works until reload */ }
};

/** One advisor's view, and the reply it suggests: opened in Compose to change and send. */
function Advice({ e, newest, onReply, onRemove }) {
  const a = e.data?.agent || {};
  const reply = e.data?.reply;
  const [openReply, setOpenReply] = useState(false);
  const [hidden, setHidden] = useState(() => hiddenAdvice().has(e.id));
  const toggle = () => { saveHidden(e.id, !hidden); setHidden(!hidden); };
  return (
    <li className="relative">
      <span className="absolute -left-11 top-1 rounded-full ring-4 ring-[var(--color-surface)]"><Avatar icon={a.icon} color={a.color} size={36} /></span>
      <div className={`rounded-2xl border p-3.5 ${TINT[a.color] || TINT.violet} ${newest ? 'shadow-lg shadow-black/20' : ''}`}>
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 font-medium leading-snug">{e.title}</p>
          <button onClick={toggle} title={hidden ? 'Show this advice' : 'Hide this advice'} aria-label={hidden ? 'Show this advice' : 'Hide this advice'}
            className="-m-1 flex shrink-0 items-center gap-1 rounded-full px-2 py-1.5 text-xs text-mute transition hover:bg-white/10 hover:text-ink">
            {hidden ? <Eye size={14} /> : <EyeOff size={14} />} {hidden ? 'Show' : 'Hide'}
          </button>
          {onRemove && <button onClick={() => onRemove(e)} title="Delete this advice" aria-label="Delete this advice"
            className="-m-1 shrink-0 rounded-full p-1.5 text-mute transition hover:bg-white/10 hover:text-bad"><Trash2 size={14} /></button>}
        </div>
        <p className="text-xs text-mute">{e.data?.asked ? `Asked by ${e.by || 'someone'}` : 'On the dispute, by itself'} · {when(e.at)}{newest ? ' · latest' : ''}</p>
        {!hidden && <>
        {e.data?.ask && <p className="mt-1.5 border-l-2 border-p1/40 pl-2 text-xs italic text-mute">“{e.data.ask}”</p>}
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{e.body}</p>
        {reply && (
          <>
            {openReply && <pre className="mt-2.5 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-xl bg-black/20 p-3 font-sans text-sm leading-relaxed">{reply}</pre>}
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button onClick={() => setOpenReply(!openReply)} className="flex items-center gap-1 text-xs text-p1">
                <ChevronLeft size={12} className={`transition ${openReply ? 'rotate-90' : '-rotate-90'}`} /> {openReply ? 'Hide the reply' : 'Read the suggested reply'}
              </button>
              {onReply && <button onClick={() => onReply(reply)} className="flex items-center gap-1 text-xs text-p1"><Reply size={12} /> Use this reply</button>}
            </div>
          </>
        )}
        </>}
      </div>
    </li>
  );
}

// Emails read before 2026-11-21 still say "Tenant asks for" our own offer; shown as agreeing.
const titleOf = (e, r) => {
  const rn = r.renewal || {};
  const same = e.kind === 'in' && e.reading?.intent === 'counter' && e.title === `Tenant asks for ${aed(e.reading.amount)}`
    && Number(e.reading.amount) === Number(rn.agreed ?? rn.offer);
  return same ? `Tenant agrees to ${aed(e.reading.amount)}, with conditions in the email` : e.title;
};

// A saifsys date and time ("2026-09-03 07:40:32"): saifsys's database keeps UTC, so shown in Dubai time.
const sqlDate = (v) => {
  const d = new Date(`${String(v).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? String(v)
    : d.toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// saifsys's own words for how an email went.
const SENT = { sent: ['Sent', 'text-ok'], failed: ['Not sent', 'text-bad'], pending: ['Not sent (stuck)', 'text-warn'], skipped: ['Skipped', 'text-mute'] };

/**
 * A line from saifsys's log ("in saifsys: sent the renewal notice"): tapped, it shows what
 * saifsys holds about it, read there and then: the notice PDF, the email it went out in, the
 * offer, and whether the tenant opened it.
 */
function SaifsysStep({ e, r, who, tint, Ico }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const toggle = async () => {
    setOpen(!open);
    if (open || info) return;
    setError('');
    try { setInfo(await api.get(`/lease-renewals/${r.renewal.id}/saifsys-step/${e.id}`)); } catch (err) { setError(err.message); }
  };
  const n = info?.notice;
  const rn = info?.renewal || {};
  const [said, tone] = SENT[n?.email?.status] || [n?.email?.status, 'text-mute'];
  const row = (label, value) => value ? <div className="flex gap-3"><dt className="w-28 shrink-0 text-mute">{label}</dt><dd className="min-w-0 flex-1 break-words">{value}</dd></div> : null;
  return (
    <li className="relative">
      <span className={`absolute -left-11 top-0 grid size-9 place-items-center rounded-full ${tint}`}><Ico size={15} /></span>
      <button onClick={toggle} className="flex min-h-9 w-full items-center gap-2 text-left text-sm text-mute">
        <span className="min-w-0 flex-1"><span className="text-txt">{e.title}</span> · {who} · {when(e.at)}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-p1">{open ? 'Hide' : 'Details'} <ChevronDown size={13} className={`transition ${open ? 'rotate-180' : ''}`} /></span>
      </button>
      {open && (
        <div className="mt-1.5 rounded-2xl border border-stroke bg-white/[0.04] p-3.5 text-sm">
          {!info && !error && <p className="flex items-center gap-2 text-mute"><Loader2 size={14} className="animate-spin" /> Reading saifsys…</p>}
          {error && <p className="text-bad">{error}</p>}
          {info && (
            <>
              <dl className="space-y-1.5">
                {n?.email && <>
                  {row('Emailed to', n.email.to)}
                  {row('Subject', n.email.subject)}
                  {row('Email', <span className={tone}>{said}{n.email.error ? `: ${n.email.error}` : ''}</span>)}
                </>}
                {n && !n.email && row('Email', <span className="text-mute">{n.known ? 'saifsys has no record of this email.' : 'Not shown yet: saifsys needs its update for this.'}</span>)}
                {n && n.sent_times > 1 && row('Sent', `${n.sent_times} times in all`)}
                {n && row('Offer', rn.proposed_rent ? `${aed(rn.current_rent)} → ${aed(rn.proposed_rent)} a year${rn.cheques ? `, ${rn.cheques} cheque${rn.cheques > 1 ? 's' : ''}` : ''}` : null)}
                {n && row('Tenant opened it', rn.tenant_opened_at ? sqlDate(rn.tenant_opened_at) : 'Not yet, as far as saifsys knows')}
                {row('saifsys says', info.text)}
              </dl>
              {n?.pdf && (
                <a href={`/api/lease-renewals/${r.renewal.id}/saifsys-notice`} target="_blank" rel="noreferrer"
                  className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white/5 px-3 py-1.5 text-xs text-txt hover:bg-white/10">
                  <FileText size={13} /> Open the renewal notice (PDF)
                </a>
              )}
              {n && n.known && !n.pdf && <p className="mt-2 text-xs text-mute">saifsys has no PDF kept for this notice.</p>}
              {n && <p className="mt-2 text-xs text-mute">saifsys keeps who the email went to and its subject, not its wording: the PDF attached to it is the notice.</p>}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function Event({ e, r, newest, busy, onReadAgain }) {
  const [openBody, setOpenBody] = useState(newest && e.kind === 'in');
  const papers = e.kind === 'papers';
  const ok = papers && e.data?.check?.complete;
  const [tint, Ico] = papers ? [ok ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn', ok ? ShieldCheck : ShieldAlert]
    : e.reading?.dispute ? ['bg-bad/15 text-bad', Scale] : DOT[e.kind];
  // An email from before a takeover: whoever on the staff wrote it, from the Tenant care inbox or their own.
  const who = e.kind === 'in' ? r.tenant : e.kind === 'out' && e.data?.legal && !e.data?.past ? `${e.by || 'Legal'}, from ${e.data.from}` : e.kind === 'out' && e.data?.past ? (e.data.name || e.data.from || 'Tenant care') : e.kind === 'team' ? `${e.by || 'Someone'}, from ${e.data?.from || 'their mailbox'}` : e.by || 'Reem';
  const sending = e.kind === 'team' && ['pending', 'approved', 'sending'].includes(e.status);

  if (e.kind === 'step') {
    if (e.data?.saifsys_event) return <SaifsysStep e={e} r={r} who={who} tint={tint} Ico={Ico} />;
    return (
      <li className="relative flex min-h-9 items-center">
        <span className={`absolute -left-11 grid size-9 place-items-center rounded-full ${tint}`}><Ico size={15} /></span>
        <p className="text-sm text-mute"><span className="text-txt">{e.title}</span> · {who} · {when(e.at)}</p>
      </li>
    );
  }
  return (
    <li className="relative">
      <span className={`absolute -left-11 top-1 grid size-9 place-items-center rounded-full ring-4 ring-[var(--color-surface)] ${tint}`}><Ico size={15} /></span>
      <div className={`rounded-2xl border p-3.5 ${e.kind === 'out' ? 'border-p1/25 bg-p1/[0.06]' : e.kind === 'team' ? 'border-sky-400/25 bg-sky-500/[0.05]' : e.reading?.dispute ? 'border-bad/40 bg-bad/[0.06]' : 'border-stroke bg-white/[0.04]'} ${newest ? 'shadow-lg shadow-black/20' : ''}`}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium leading-snug">{titleOf(e, r)}</p>
            <p className="text-xs text-mute">{who}{e.data?.via === 'portal' ? ' · in the tenant portal' : ''}{e.data?.past ? ' · before the takeover' : ''} · {when(e.at)}{newest ? ' · latest' : ''}</p>
          </div>
          {e.kind === 'out' && e.status === 'failed' && <span className="flex items-center gap-1 text-xs text-bad"><Clock size={12} /> Not sent yet</span>}
          {sending && <span className="flex items-center gap-1 text-xs text-mute"><Clock size={12} /> Sending…</span>}
          {e.kind === 'team' && e.status === 'failed' && <span className="flex items-center gap-1 text-xs text-bad"><AlertTriangle size={12} /> Not sent</span>}
          {e.reading?.dispute && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-xs text-bad">Dispute</span>}
        </div>

        {e.reading?.dispute && e.reading.disputeNote && <p className="mt-2 text-sm text-bad">{e.reading.disputeNote}</p>}
        {e.kind === 'team' && e.data?.cc?.length > 0 && <p className="mt-1 text-xs text-mute">Cc {e.data.cc.join(', ')}</p>}
        {e.kind === 'team' && e.status === 'failed' && e.error && <p className="mt-2 text-xs text-bad">{e.error} Send it again from Email someone.</p>}
        {e.kind === 'out' && e.status === 'failed' && e.error && <p className="mt-2 text-xs text-bad">{e.error}{!/stopped trying/.test(e.error) && ' Reem tries again by itself.'}</p>}
        {e.kind === 'in' && e.status === 'error' && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 flex-1 text-xs text-bad">{e.error || 'Reem could not read this email.'}</p>
            <button onClick={() => onReadAgain(e.id)} disabled={busy}
              className="flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1 text-xs text-mute transition hover:text-txt disabled:opacity-60">
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} /> {busy ? 'Reading…' : 'Read again'}
            </button>
          </div>
        )}

        {papers && (
          <ul className="mt-2 space-y-1 text-sm">
            {(e.data?.check?.wrong || []).map((w) => <li key={w} className="flex gap-1.5"><X size={14} className="mt-0.5 shrink-0 text-bad" /> {w}</li>)}
            {(e.data?.check?.missing || []).map((m) => <li key={m} className="flex gap-1.5"><Clock size={14} className="mt-0.5 shrink-0 text-warn" /> Missing: {m}</li>)}
            {ok && <li className="flex gap-1.5 text-ok"><Check size={14} className="mt-0.5 shrink-0" /> Signed agreement and every cheque match saifsys's schedule.</li>}
          </ul>
        )}

        {e.body && (
          <>
            {openBody && <pre className="mt-2.5 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-xl bg-black/20 p-3 font-sans text-sm leading-relaxed">{e.body}</pre>}
            <button onClick={() => setOpenBody(!openBody)} className="mt-2 flex items-center gap-1 text-xs text-p1">
              <ChevronLeft size={12} className={`transition ${openBody ? 'rotate-90' : '-rotate-90'}`} /> {openBody ? 'Hide the email' : 'Read the email'}
            </button>
          </>
        )}

        {e.files?.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {e.files.map((f) => (
              <a key={f.id} href={`/api/lease-renewals/${r.renewal.id}/files/${f.id}`} target="_blank" rel="noreferrer"
                className="flex items-center gap-1 rounded-full bg-white/5 px-2.5 py-1 text-xs text-mute hover:text-txt">
                {f.mime === 'application/pdf' ? <FileText size={12} /> : <Paperclip size={12} />} {f.name}
              </a>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

// ---------- the rule book ----------

const money = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const range = (a, b) => (a === b ? money(a) : `${money(a)} – ${money(b)}`);

/**
 * One part of the rule book as a table: each fee, its 5% VAT and the total, worked out from
 * what the master typed. rent is the renewal's rent, on a renewal's page only: the RERA row
 * shows it, and a rule like "under 50,000" says whether it applies to this lease.
 */
function RuleTable({ rows, rent = null }) {
  if (!rows.length) return null;
  const fees = rows.filter((x) => x.kind !== 'note');
  const notes = rows.filter((x) => x.kind === 'note');
  return (
    <div className="space-y-2">
      {fees.length > 0 && (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-mute"><th className="py-1 font-normal">Charge</th><th className="py-1 text-right font-normal">Amount</th><th className="py-1 text-right font-normal">+ 5% VAT</th><th className="py-1 text-right font-normal">Total</th></tr></thead>
          <tbody>
            {fees.map((x, i) => (x.kind === 'rent' ? (
              <tr key={i} className="border-t border-stroke/60">
                <td className="py-1.5 pr-2">Rent <span className="text-xs text-mute">as per RERA</span></td>
                <td className="py-1.5 text-right">{rent ? money(rent) : '—'}</td><td className="py-1.5 text-right text-mute">—</td><td className="py-1.5 text-right">{rent ? money(rent) : '—'}</td>
              </tr>
            ) : (
              <tr key={i} className="border-t border-stroke/60">
                <td className="py-1.5 pr-2">{x.label}</td>
                <td className="whitespace-nowrap py-1.5 text-right">{range(x.min, x.max)}</td>
                <td className="whitespace-nowrap py-1.5 text-right text-mute">{x.vat ? range(withVat(x.min, true) - x.min, withVat(x.max, true) - x.max) : '—'}</td>
                <td className="whitespace-nowrap py-1.5 text-right font-medium">{range(withVat(x.min, x.vat), withVat(x.max, x.vat))}</td>
              </tr>
            )))}
          </tbody>
        </table>
      )}
      {notes.map((x, i) => {
        const under = rent ? underAmount(x.text) : null;
        const applies = under !== null && rent < under;
        return (
          <p key={i} className={`rounded-xl px-3 py-2 text-sm ${applies ? 'bg-warn/15 text-warn' : 'bg-white/[0.04] text-mute'}`}>
            {x.text}{applies && <span className="block text-xs">Applies here: the rent is {money(rent)}.</span>}
          </p>
        );
      })}
    </div>
  );
}

/**
 * One box on the Lease renewals page with the master's own rules for renewals (fees by unit
 * type, as ranges, and any other rule). A reference for the team: the page works out the 5%
 * VAT; no AI reads it. Closed by default so it doesn't push the list down.
 */
function RuleBook({ text, canEdit, onSaved }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setDraft(text); }, [text]);
  const changed = draft.trim() !== text.trim();
  const book = parseRuleBook(text);
  const save = async () => {
    setBusy(true); setError('');
    try { await api.put('/lease-renewals/rule-book', { text: draft }); await onSaved(); setEditing(false); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <div className="glass rounded-xl">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-sm">
        <BookOpen size={15} className="shrink-0 text-mute" />
        <span className="flex-1">Rule book</span>
        <span className="text-xs text-mute">{text.trim() ? 'Your reference for every renewal' : 'Empty'}</span>
        <ChevronDown size={15} className={`shrink-0 text-mute transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-3 px-3.5 pb-3.5">
          {editing ? (
            <>
              <textarea onPaste={pastePlain} value={draft} onChange={(e) => setDraft(e.target.value)} rows={16} autoFocus
                className="w-full resize-y rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 font-mono text-sm outline-none focus:border-p1/60" />
              <p className="text-xs text-mute">A line like "1br" or "2br" starts a unit type. "Chiller fee (5000 to 7000) + vat" is a fee: the 5% VAT is worked out for you. Any other line is a rule, shown as you write it.</p>
              <Problem text={error} />
              <div className="flex items-center justify-end gap-2">
                <button onClick={() => { setDraft(text); setEditing(false); }} className="text-sm text-mute hover:text-txt">Cancel</button>
                <Btn primary busy={busy} disabled={!changed} onClick={save}><Check size={14} /> Save</Btn>
              </div>
            </>
          ) : (
            <>
              {!book.sections.length && !book.general.length && <p className="text-sm text-mute">Nothing written yet.</p>}
              <RuleTable rows={book.general} />
              <div className="grid gap-4 md:grid-cols-2">
                {book.sections.map((sec, i) => (
                  <div key={i} className="rounded-2xl border border-stroke p-3">
                    <p className="mb-1 font-medium">{sec.title}</p>
                    <RuleTable rows={sec.rows} />
                  </div>
                ))}
              </div>
              {canEdit && <div className="flex justify-end"><Btn onClick={() => setEditing(true)}><Pencil size={14} /> Edit</Btn></div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** On a renewal's page: the rule book part for this unit's type, with this lease's rent. */
function RuleCard({ text, unitType, bedrooms, rent }) {
  const book = parseRuleBook(text);
  const key = unitKey(unitType, bedrooms);
  const sec = book.sections.find((x) => x.key === key);
  if (!sec && !book.general.length) return null;
  return (
    <section className="p-5">
      <p className="flex items-center gap-2 font-medium"><BookOpen size={15} className="text-mute" /> Rule book{sec ? ` · ${sec.title}` : ''}</p>
      <p className="mt-1 text-xs text-mute">{sec ? 'Your rules for this unit type, with 5% VAT worked out.' : `No part for this unit type (${unitType || 'not known'}).`}</p>
      <div className="mt-3 space-y-3">
        <RuleTable rows={book.general} rent={rent} />
        {sec && <RuleTable rows={sec.rows} rent={rent} />}
      </div>
    </section>
  );
}

// ---------- the master's settings ----------

function Settings({ s, agents, inbox, onSaved }) {
  const [payee, setPayee] = useState(s.payee);
  const [reminders, setReminders] = useState(s.reminders);
  const [running, setRunning] = useState(!s.paused);
  // Silent copies (Bcc) of every renewal email to a tenant, e.g. the accountant.
  const [bcc, setBcc] = useState(s.bcc || []);
  const [typed, setTyped] = useState('');
  const addBcc = () => {
    const add = typed.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (add.length) setBcc((b) => [...new Set([...b, ...add])]);
    setTyped('');
  };
  const [advisors, setAdvisors] = useState(s.advisors || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const all = typed.trim() ? [...new Set([...bcc, ...typed.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)])] : bcc;
    try { await api.put('/lease-renewals/settings', { payee, reminders, advisors, paused: !running, bcc: all }); setBcc(all); setTyped(''); onSaved(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-3 pb-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm">Reem runs renewals by itself</p>
          <p className="text-xs text-mute">{running ? 'On: Reem answers tenants and checks the papers. Staff tap Renew in saifsys.' : 'Off: Reem stops on every lease, and staff do each step by hand.'}</p>
        </div>
        <button role="switch" aria-checked={running} aria-label="Reem runs renewals by itself" onClick={() => setRunning(!running)}
          className={`relative h-7 w-12 shrink-0 rounded-full transition ${running ? 'bg-p1' : 'bg-white/15'}`}>
          <span className={`absolute top-1 size-5 rounded-full bg-white transition-all ${running ? 'left-6' : 'left-1'}`} />
        </button>
      </div>
      <label className="block space-y-1.5 text-sm">
        <span className="text-mute">Cheques are payable to</span>
        <input value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="The landlord company's name"
          className="w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />
      </label>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm">Reminders by Reem</p>
          <p className="text-xs text-mute">{reminders ? 'On: a silent tenant gets a reminder a week apart, twice.' : 'Off: nobody is reminded.'}</p>
        </div>
        <button role="switch" aria-checked={reminders} aria-label="Reminders by Reem" onClick={() => setReminders(!reminders)}
          className={`relative h-7 w-12 shrink-0 rounded-full transition ${reminders ? 'bg-p1' : 'bg-white/15'}`}>
          <span className={`absolute top-1 size-5 rounded-full bg-white transition-all ${reminders ? 'left-6' : 'left-1'}`} />
        </button>
      </div>
      <div className="space-y-1.5 text-sm">
        <span className="text-mute">Copy every renewal email to (Bcc)</span>
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-stroke bg-black/20 p-2">
          {bcc.map((x) => (
            <span key={x} className="flex items-center gap-1 rounded-full bg-white/10 py-1 pl-3 pr-1.5 text-xs">
              {x}
              <button onClick={() => setBcc(bcc.filter((y) => y !== x))} aria-label={`Remove ${x}`} className="text-mute hover:text-txt"><X size={13} /></button>
            </span>
          ))}
          <input value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={addBcc}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addBcc(); } }}
            placeholder={bcc.length ? 'Add another email' : 'e.g. accounts@ainalreempro.com'} inputMode="email"
            className="min-w-48 flex-1 bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-mute/70" />
        </div>
        <p className="text-xs text-mute">They get a silent copy of every email Reem sends to a tenant. The tenant does not see them.</p>
      </div>
      <div className="space-y-1.5 text-sm">
        <span className="text-mute">Advisors</span>
        <Picker multi value={advisors} onChange={setAdvisors} placeholder="Nobody advises yet" searchPlaceholder="Search the team"
          options={agents.map((a) => ({ value: a.id, label: a.name }))} />
        <p className="text-xs text-mute">They are ticked first when someone taps Ask advisors on a renewal. They never file a case or say whether an increase is legal.</p>
      </div>
      <p className="text-xs text-mute">saifsys records the renewals as its user with the Tenant care email{inbox ? ` (${inbox})` : ''}.</p>
      <Problem text={error} />
      <div className="flex justify-end"><Btn primary busy={busy} onClick={save}>Save</Btn></div>
    </div>
  );
}
