import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, TriangleAlert, CircleAlert, Paperclip, Bell, BellOff, RefreshCw, FileText, Image as ImageIcon, StickyNote, PanelRight, X, Building2, Layers, Plus } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import Chat from './Chat';
import MoneyCard, { aed } from './MoneyCard';

// Projects (server/projectMoney.js): a project's contracts, bills, payments, milestones and LPOs.
// The page is the chat and nothing else: no fixed layout. Say it or send the file, tap Save on the
// card; ask to see anything and Reem draws it in the chat, the way it is asked for. A small side
// panel, opened and closed from the top, holds the context: the totals as small cards, the facts
// on each contract, the cards Reem got ready in the chat (waiting ones first: tap, check, Save),
// what does not add up, the notes and the files. Nothing in it is typed into.

const short = (n) => {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  return a >= 1e6 ? `${(v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M` : a >= 1e3 ? `${(v / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : v.toLocaleString('en-US');
};
const day = (s) => new Date(s * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fileUrl = (id) => `/api/project-money/files/${id}`;
const OPEN_KEY = 'jarvis:projectContext';

function Stat({ label, value, sub, tone = '' }) {
  return (
    <div className="rounded-xl bg-white/5 px-3 py-2">
      <p className="truncate text-[11px] text-mute">{label}</p>
      <p className={`text-base font-light tabular-nums ${tone}`} title={aed(value)}>{short(value)}</p>
      {sub && <p className="truncate text-[10px] text-mute">{sub}</p>}
    </div>
  );
}

function Section({ icon: Icon, title, count, children }) {
  return (
    <section className="border-t border-stroke pt-3">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-mute">
        {Icon && <Icon size={13} />} {title}
        {count ? <span className="rounded-full bg-white/10 px-1.5 text-[10px] normal-case tracking-normal text-txt">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function Stats({ book }) {
  const t = book.totals;
  const live = book.contracts.filter((b) => !b.contract.replaced_by);
  const withVat = live.reduce((s, b) => s + (Number(b.totals.value_with_vat) || 0), 0);
  const openLpos = book.lpos.filter((l) => ['open', 'partly'].includes(l.state || l.status)).length;
  return (
    <div className="grid grid-cols-2 gap-2">
      <Stat label="Contract value" value={t.value} sub="without VAT" />
      <Stat label="With VAT" value={withVat} sub={`VAT ${short(withVat - t.value)}`} />
      <Stat label="Billed" value={t.billed} sub="VAT in" />
      <Stat label="Paid" value={t.paid} />
      <Stat label={t.open >= 0 ? 'Still to pay' : 'Paid ahead'} value={Math.abs(t.open)} tone={t.open > 0 ? 'text-warn' : ''} sub="on the bills" />
      <Stat label="Retention held" value={t.retention_held} />
      <Stat label="Advance left" value={t.advance_left} sub="to take back" />
      {book.lpos.length > 0 && (
        <div className="rounded-xl bg-white/5 px-3 py-2">
          <p className="truncate text-[11px] text-mute">LPOs</p>
          <p className="text-base font-light tabular-nums">{book.lpos.length}</p>
          <p className="truncate text-[10px] text-mute">{openLpos} still open</p>
        </div>
      )}
    </div>
  );
}

// What each contract says, in a few lines: the facts the chat works from.
function Facts({ book }) {
  const live = book.contracts.filter((b) => !b.contract.replaced_by);
  if (!live.length) return <p className="text-xs text-mute">No contract yet. Send the contract in the chat and say “record this contract”.</p>;
  return (
    <ul className="space-y-2.5">
      {live.map((b) => {
        const c = b.contract;
        const t = b.totals;
        const pct = t.work_pct ?? 0;
        return (
          <li key={c.id} className="text-sm">
            <p dir="auto" className="font-medium leading-snug">{c.contractor}</p>
            {c.title && <p dir="auto" className="text-xs text-mute">{c.title}</p>}
            <p className="mt-0.5 text-[11px] leading-relaxed text-mute">
              {aed(c.value)} + VAT {Number(c.vat_pct)}% · retention {Number(c.retention_pct)}% · advance {Number(c.advance_pct)}%
              {c.signed_on ? ` · signed ${c.signed_on}` : ''}{b.milestones.length ? ` · ${b.milestones.length} milestones` : ''}
            </p>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-p1" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>
            <p className="mt-0.5 text-[10px] text-mute">{pct}% of the work billed · {b.bills.length} bills · {b.payments.length} payments</p>
          </li>
        );
      })}
    </ul>
  );
}

function Checks({ list }) {
  const [all, setAll] = useState(false);
  const sorted = [...list].sort((a, b) => (a.level === 'red' ? 0 : 1) - (b.level === 'red' ? 0 : 1));
  const shown = all ? sorted : sorted.slice(0, 4);
  return (
    <>
      <ul className="space-y-1.5 text-xs">
        {shown.map((w) => (
          <li key={w.key} className="flex gap-1.5">
            {w.level === 'red' ? <CircleAlert size={13} className="mt-px shrink-0 text-bad" /> : <TriangleAlert size={13} className="mt-px shrink-0 text-warn" />}
            <span className="text-txt/90">{w.text}</span>
          </li>
        ))}
      </ul>
      {sorted.length > 4 && <button onClick={() => setAll(!all)} className="mt-1.5 text-[11px] text-p1 hover:underline">{all ? 'Show fewer' : `Show all ${sorted.length}`}</button>}
    </>
  );
}

function Files({ files }) {
  if (!files) return <Loader2 size={14} className="animate-spin text-mute" />;
  if (!files.length) return <p className="text-xs text-mute">No files yet. Use the paperclip in the chat to send the contract, a bill or a receipt.</p>;
  return (
    <ul className="space-y-1">
      {files.map((f) => {
        const Icon = /^image\//.test(f.mime || '') ? ImageIcon : FileText;
        return (
          <li key={f.id}>
            <a href={fileUrl(f.id)} target="_blank" rel="noreferrer" className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/5">
              <Icon size={15} className="shrink-0 text-p1" />
              <span className="min-w-0 flex-1">
                <span dir="auto" className="block truncate text-sm">{f.name}</span>
                <span className="block truncate text-[10px] text-mute">{f.what}{f.ref ? ` · ${f.ref}` : ''} · {day(f.at)}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// The chat's cards in two lists: the ones waiting for Save (all shown, newest first), and the ones
// done with (saved, cancelled, undone), folded away until asked for so they never look like work.
function Cards({ cards, onChanged }) {
  const [showDone, setShowDone] = useState(false);
  const newest = (a, b) => b.id - a.id;
  const waiting = cards.filter((c) => c.status === 'pending').sort(newest);
  const done = cards.filter((c) => c.status !== 'pending').sort(newest);
  return (
    <>
      {waiting.length > 0 && (
        <Section icon={Layers} title="Waiting for you" count={waiting.length}>
          <p className="mb-1.5 text-[11px] text-mute">Tap one to check it, then Save or Cancel.</p>
          <div className="space-y-1.5">{waiting.map((c) => <MoneyCard key={c.id} card={c} onChanged={onChanged} />)}</div>
        </Section>
      )}
      {done.length > 0 && (
        <Section icon={Layers} title="Done" count={done.length}>
          {showDone
            ? <div className="space-y-1.5">{done.map((c) => <MoneyCard key={c.id} card={c} onChanged={onChanged} />)}</div>
            : <p className="text-[11px] text-mute">Saved or cancelled already: nothing to do.</p>}
          <button onClick={() => setShowDone(!showDone)} className="mt-1.5 text-[11px] text-p1 hover:underline">{showDone ? 'Hide' : `Show the ${done.length}`}</button>
        </Section>
      )}
    </>
  );
}

function Context({ book, files, cards, onCard, onClose }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-4 pb-2 pt-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">Context</h2>
        <button onClick={onClose} aria-label="Close the context" className="grid size-7 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={15} /></button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        {!book ? <div className="grid place-items-center pt-10 text-mute"><Loader2 className="animate-spin" /></div> : (
          <>
            <Cards cards={cards} onChanged={onCard} />
            <Stats book={book} />
            <Section icon={Building2} title="Facts" count={book.contracts.filter((b) => !b.contract.replaced_by).length}><Facts book={book} /></Section>
            {book.warnings.length > 0 && <Section icon={TriangleAlert} title="To check" count={book.warnings.length}><Checks list={book.warnings} /></Section>}
            {book.notes.length > 0 && (
              <Section icon={StickyNote} title="Notes" count={book.notes.length}>
                <ul className="space-y-1.5 text-xs">
                  {book.notes.slice(0, 8).map((n) => <li key={n.id}><span dir="auto" className="text-txt/90">{n.body}</span> <span className="text-mute">— {n.by_name || 'someone'}, {day(n.created_at)}</span></li>)}
                </ul>
              </Section>
            )}
            <Section icon={Paperclip} title="Files" count={files?.length}><Files files={files} /></Section>
          </>
        )}
      </div>
    </div>
  );
}

// A new project: only its name. It opens on its own empty chat, and starts the same way as any other:
// send the contract, then the bills and the receipts.
function NewProject({ onMade, inline = false }) {
  const [open, setOpen] = useState(inline);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const make = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try { onMade(await api.post('/project-money/projects', { name })); setName(''); if (!inline) setOpen(false); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const box = (
    <form onSubmit={make} className={inline ? 'mx-auto w-full max-w-sm' : 'fixed inset-x-4 top-16 z-[70] rounded-2xl border border-stroke bg-surface p-3 shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-72'}>
      <p className="mb-2 text-sm font-medium">New project</p>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Its name, e.g. Ayla Fit-out"
        className="w-full rounded-xl border border-stroke bg-white/5 px-3 py-2 text-sm outline-none focus:border-p1" />
      {error && <p className="mt-1.5 text-xs text-bad">{error}</p>}
      <div className="mt-2 flex justify-end gap-2">
        {!inline && <button type="button" onClick={() => setOpen(false)} className="rounded-full px-3 py-1.5 text-sm text-mute hover:text-txt">Cancel</button>}
        <button type="submit" disabled={!name.trim() || busy} className="flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Create
        </button>
      </div>
      <p className="mt-2 text-[11px] text-mute">It opens on its own empty chat. Start by sending the contract.</p>
    </form>
  );
  if (inline) return box;
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} title="Start a new project" aria-label="New project"
        className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm transition ${open ? 'bg-white/15 text-txt' : 'text-mute hover:bg-white/10 hover:text-txt'}`}>
        <Plus size={16} /> <span className="hidden md:inline">New project</span>
      </button>
      {open && box}
    </div>
  );
}

export default function ProjectMoneyPage({ onBack, focus = null, chat = null }) {
  const [projects, setProjects] = useState(null);
  const [id, setId] = useState(focus);
  const [book, setBook] = useState(null);
  const [files, setFiles] = useState(null);
  const [talk, setTalk] = useState(null);
  const [cards, setCards] = useState([]); // the chat's cards, shown in Context instead of in the chat
  const [error, setError] = useState('');
  const [watch, setWatch] = useState(null);
  const [busy, setBusy] = useState(false);
  // The side panel: open on a wide screen unless closed before; on a phone it slides over the chat.
  const [open, setOpen] = useState(() => {
    const saved = localStorage.getItem(OPEN_KEY);
    return saved ? saved === 'open' : window.matchMedia('(min-width: 1024px)').matches;
  });
  const showContext = (on) => {
    setOpen(on);
    if (window.matchMedia('(min-width: 1024px)').matches) localStorage.setItem(OPEN_KEY, on ? 'open' : 'closed');
  };

  useEffect(() => {
    api.get('/project-money/projects').then((ps) => { setProjects(ps); setId((x) => (x && ps.some((p) => p.id === x) ? x : ps[0]?.id || null)); }).catch((e) => setError(e.message));
    api.get('/project-money/watch').then(setWatch).catch(() => {});
  }, []);

  const load = useCallback(async (pid = id) => {
    if (!pid) return;
    setBusy(true);
    try {
      const [b, f] = await Promise.all([api.get(`/project-money/projects/${pid}`), api.get(`/project-money/projects/${pid}/files`)]);
      setBook(b);
      setFiles(f.files);
      setError('');
    } catch (e) { setError(e.message); }
    setBusy(false);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    setBook(null);
    setFiles(null);
    setTalk(null);
    setCards([]);
    load(id);
    api.post(`/project-money/projects/${id}/chat`).then((r) => setTalk(r.conversationId)).catch((e) => setError(e.message));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new card waiting for Save opens the panel on a wide screen; on a phone the Context button shows the count.
  const waiting = cards.filter((c) => c.status === 'pending').length;
  const before = useRef(0);
  useEffect(() => {
    if (waiting > before.current && window.matchMedia('(min-width: 1024px)').matches) setOpen(true);
    before.current = waiting;
  }, [waiting]);
  const onCard = (u) => { setCards((ps) => ps.map((x) => (x.id === u.id ? u : x))); load(); };

  const toggleWatch = async () => {
    try { setWatch(await api.put('/project-money/watch', { on: !watch?.on })); } catch (e) { setError(e.message); }
  };

  const made = (p) => { setProjects((ps) => [...(ps || []), p].sort((a, b) => a.name.localeCompare(b.name))); setId(p.id); };

  const head = (
    <div className="flex items-center gap-1.5">
      <NewProject onMade={made} />
      {projects?.length > 1 && (
        <select value={id || ''} onChange={(e) => setId(Number(e.target.value))} className="glass max-w-32 truncate rounded-full px-3 py-1.5 text-sm outline-none sm:max-w-none">
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      {watch && (
        <button onClick={toggleWatch} title={watch.on ? 'Morning check is on: one buzz a morning when something new does not add up' : 'Morning check is off'}
          className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition sm:flex ${watch.on ? 'bg-p1/20 text-txt' : 'text-mute hover:text-txt'}`}>
          {watch.on ? <Bell size={15} /> : <BellOff size={15} />} <span className="hidden sm:inline">Morning check {watch.on ? 'on' : 'off'}</span>
        </button>
      )}
      <button onClick={() => load()} aria-label="Refresh" className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
        <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
      </button>
      <button onClick={() => showContext(!open)} aria-pressed={open} aria-label={waiting ? `Context, ${waiting} waiting` : "Context"} title={open ? 'Hide the context' : 'Show the context: totals, facts and files'}
        className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition ${open ? 'bg-white/15 text-txt' : 'text-mute hover:bg-white/10 hover:text-txt'}`}>
        <PanelRight size={16} /> <span className="hidden sm:inline">Context</span>
        {waiting > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-warn px-1 text-[11px] font-medium text-black">{waiting}</span>}
      </button>
    </div>
  );

  const title = book?.project?.name || 'Projects';
  return (
    <Page title={title} onBack={onBack} action={head} fill>
      {error && <p className="mb-3 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}
      {projects && !projects.length ? (
        <div className="pt-12"><NewProject inline onMade={made} /></div>
      ) : (
        <div className="relative flex min-h-0 flex-1 gap-4 pb-safe">
          <div className="glass flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl lg:mb-4">
            {chat && talk ? (
              <Chat key={talk} {...chat} conversationId={talk} embedded title={title} subtitle="Say it or send the file — ask to see anything, any way you like"
                onMoneyChanged={() => load()} moneyCards={[cards, setCards]}
                intro={{
                  title: `Talk about ${title}`,
                  text: 'Send the contract, a bill or a bank receipt, or just say what happened: Reem gets a card ready and you tap Save. Ask to see anything — milestones, payments, what is left — and Reem draws it here, the way you ask. The totals and files are under Context.',
                  prompts: ['How much is left to pay each contractor?', 'Show the milestones as a timeline', 'Payments per month as a line chart'],
                }} />
            ) : <div className="grid flex-1 place-items-center text-mute"><Loader2 className="animate-spin" /></div>}
          </div>
          {open && (
            <>
              <button aria-label="Close the context" onClick={() => showContext(false)} className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm lg:hidden" />
              <aside className="fixed inset-y-0 right-0 z-[61] w-[min(22rem,88vw)] rounded-l-2xl border-l border-stroke bg-surface pt-safe shadow-2xl lg:glass lg:static lg:z-auto lg:mb-4 lg:w-80 lg:rounded-2xl lg:border-0 lg:bg-transparent lg:pt-0 lg:shadow-none xl:w-96">
                <Context book={book} files={files} cards={cards} onCard={onCard} onClose={() => showContext(false)} />
              </aside>
            </>
          )}
        </div>
      )}
    </Page>
  );
}
