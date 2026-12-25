import { useCallback, useEffect, useState } from 'react';
import { Loader2, TriangleAlert, CircleAlert, ChevronDown, Paperclip, Bell, BellOff, RefreshCw, MessageSquare, LayoutDashboard, FileSignature, ShoppingCart, StickyNote, X, Undo2 } from 'lucide-react';
import { DashboardCard } from './Dashboard';
import { api } from '../lib/api';
import Page from './Page';
import Chat from './Chat';
import { aed } from './MoneyCard';

// Project money (server/projectMoney.js): a building project's contracts, bills, payments,
// milestones and LPOs. The left side is only for looking — nothing on it is typed into.
// Everything is recorded in the chat on the right: say it or send the file, tap Save on the
// card, and the picture updates. On a phone the two are tabs.

const KIND = { advance: 'Advance', progress: 'Progress', supplementary: 'Supplementary', retention: 'Retention back', other: 'Other' };
const BILL_STATE = {
  paid: ['Paid', 'bg-ok/15 text-ok'],
  paid_guess: ['Paid? (Reem\'s guess)', 'bg-warn/15 text-warn'],
  part: ['Part paid', 'bg-warn/15 text-warn'],
  unpaid: ['Not paid', 'bg-bad/15 text-bad'],
};
const HOW = { said: 'said', matched: 'amounts match', oldest: 'Reem\'s guess' };
const LPO_STATE = { open: ['Open', 'bg-white/10 text-mute'], partly: ['Partly delivered', 'bg-warn/15 text-warn'], delivered: ['Delivered', 'bg-ok/15 text-ok'], closed: ['Closed', 'bg-white/10 text-mute'], cancelled: ['Cancelled', 'bg-white/10 text-mute'] };
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const short = (n) => {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  return a >= 1e6 ? `${(v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M` : a >= 1e3 ? `${(v / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })}k` : v.toLocaleString('en-US');
};
const fileUrl = (id) => `/api/project-money/files/${id}`;

function Chip({ state }) {
  const [label, tone] = state;
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{label}</span>;
}

function FileLink({ id, label = 'File' }) {
  if (!id) return null;
  return (
    <a href={fileUrl(id)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-1 text-xs text-p1 hover:underline"><Paperclip size={12} /> {label}</a>
  );
}

function Tile({ label, value, sub, tone = '' }) {
  return (
    <div className="glass rounded-2xl px-4 py-3">
      <p className="text-xs text-mute">{label}</p>
      <p className={`mt-0.5 text-xl font-light tabular-nums ${tone}`} title={aed(value)}>{short(value)}</p>
      {sub && <p className="mt-0.5 truncate text-[11px] text-mute">{sub}</p>}
    </div>
  );
}

function Warnings({ list }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => (a.level === 'red' ? 0 : 1) - (b.level === 'red' ? 0 : 1));
  const shown = all ? sorted : sorted.slice(0, 6);
  return (
    <section className="glass rounded-2xl p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><TriangleAlert size={16} className="text-warn" /> What does not add up <span className="rounded-full bg-white/10 px-1.5 text-xs">{list.length}</span></h2>
      <ul className="space-y-1.5 text-sm">
        {shown.map((w) => (
          <li key={w.key} className="flex gap-2">
            {w.level === 'red' ? <CircleAlert size={15} className="mt-0.5 shrink-0 text-bad" /> : <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warn" />}
            <span className="text-txt/90">{w.text}</span>
          </li>
        ))}
      </ul>
      {sorted.length > 6 && (
        <button onClick={() => setAll(!all)} className="mt-2 text-xs text-p1 hover:underline">{all ? 'Show fewer' : `Show all ${sorted.length}`}</button>
      )}
    </section>
  );
}

function BillRow({ b }) {
  const [open, setOpen] = useState(false);
  const f = b.figures;
  return (
    <li className="rounded-xl border border-stroke bg-white/[0.02]">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{b.number || 'No number'}</span>
          <span className="block truncate text-xs text-mute">{[b.bill_date, KIND[b.kind], b.certificate, b.corrects && `corrects ${b.corrects}`].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="hidden shrink-0 text-right tabular-nums sm:block">
          <span className="block">{aed(b.total)}</span>
          {b.status !== 'paid' && b.paid > 0 && <span className="block text-xs text-mute">{aed(b.open)} open</span>}
        </span>
        <Chip state={BILL_STATE[b.status]} />
        <ChevronDown size={15} className={`shrink-0 text-mute transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-stroke px-3 py-2.5 text-xs">
          <p className="tabular-nums sm:hidden">Total {aed(b.total)}{b.paid > 0 && b.status !== 'paid' ? ` · ${aed(b.open)} open` : ''}</p>
          {f && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-mute sm:grid-cols-4">
              <span>Work this bill <b className="block font-normal text-txt tabular-nums">{aed(f.work_this)}</b></span>
              <span>Work to date <b className="block font-normal text-txt tabular-nums">{aed(f.work_to_date)}</b></span>
              <span>Retention <b className="block font-normal text-txt tabular-nums">{aed(f.retention_this)}</b></span>
              <span>Advance back <b className="block font-normal text-txt tabular-nums">{aed(f.advance_this)}</b></span>
            </div>
          )}
          {b.payments.length ? (
            <div>
              <p className="text-mute">Paid by</p>
              <ul className="mt-0.5 space-y-0.5">
                {b.payments.map((p, i) => (
                  <li key={i} className="flex justify-between gap-3 tabular-nums">
                    <span>{p.paid_on}{p.reference ? ` · ${p.reference}` : ''} <span className={p.how === 'oldest' ? 'text-warn' : 'text-mute'}>({HOW[p.how]})</span></span>
                    <span>{aed(p.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className="text-mute">No payment matched to it.</p>}
          {b.notes && <p className="text-mute">{b.notes}</p>}
          <FileLink id={b.doc_id} label="Open the bill" />
        </div>
      )}
    </li>
  );
}

function PaymentRow({ p, names }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border border-stroke bg-white/[0.02] px-3 py-2.5 text-sm">
      <span className="min-w-0 flex-1">
        <span className="block font-medium tabular-nums">{aed(p.amount)}</span>
        <span className="block truncate text-xs text-mute">{[p.paid_on, p.method, p.reference].filter(Boolean).join(' · ')}</span>
        <span className="mt-1 flex flex-wrap gap-1">
          {p.bills.map((x, i) => (
            <span key={`b${i}`} className={`rounded-full px-2 py-0.5 text-[11px] ${x.how === 'oldest' ? 'bg-warn/15 text-warn' : 'bg-white/10 text-txt/85'}`}>
              {x.number || `bill #${x.bill_id}`} · {short(x.amount)} · {HOW[x.how]}
            </span>
          ))}
          {p.milestones.map((x, i) => <span key={`m${i}`} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-txt/85">{names.get(x.milestone_id) || `milestone #${x.milestone_id}`} · {short(x.amount)}</span>)}
          {p.on_account > 0 && <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">{short(p.on_account)} ahead of the bills</span>}
        </span>
      </span>
      {p.doc_id ? <FileLink id={p.doc_id} label="Receipt" /> : <span className="shrink-0 text-xs text-warn">no receipt</span>}
    </li>
  );
}

function Bar({ pct }) {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  return <span className="block h-1.5 overflow-hidden rounded-full bg-white/10"><span className="block h-full rounded-full bg-gradient-to-r from-p1 to-p2" style={{ width: `${v}%` }} /></span>;
}

function MilestoneRow({ m, sub = false }) {
  return (
    <li className={sub ? 'ml-4 border-l border-stroke pl-3' : ''}>
      <div className="flex items-baseline gap-3 py-1 text-sm">
        <span className={`min-w-0 flex-1 truncate ${sub ? 'text-txt/85' : 'font-medium'}`}>{m.title}</span>
        <span className="shrink-0 text-xs tabular-nums text-mute">{m.done_pct !== null && m.done_pct !== undefined ? `${m.done_pct}%` : ''}</span>
      </div>
      <Bar pct={m.done_pct} />
      <div className="mt-1 grid grid-cols-3 gap-2 pb-1.5 text-[11px] text-mute tabular-nums">
        <span>Worth {short(m.amount)}</span><span>Certified {short(m.certified)}</span><span>Paid {short(m.paid)}</span>
      </div>
      {m.subs?.length > 0 && <ul className="space-y-1">{m.subs.map((s) => <MilestoneRow key={s.id} m={s} sub />)}</ul>}
    </li>
  );
}

function ContractBox({ b }) {
  const c = b.contract;
  const t = b.totals;
  const [tab, setTab] = useState('bills');
  const names = new Map(b.milestones.flatMap((m) => [[m.id, m.title], ...(m.subs || []).map((x) => [x.id, x.title])]));
  const tabs = [['bills', 'Bills', b.bills.length], ['payments', 'Payments', b.payments.length], ['milestones', 'Milestones', b.milestones.length]];
  return (
    <section className={`glass rounded-2xl p-4 ${c.replaced_by ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <FileSignature size={18} className="mt-0.5 shrink-0 text-p1" />
        <div className="min-w-0 flex-1">
          <h2 className="font-medium leading-tight">{c.contractor}{c.title ? <span className="font-normal text-mute"> · {c.title}</span> : null}</h2>
          <p className="text-xs text-mute">{[aed(t.value) + ' + VAT', `retention ${c.retention_pct}%`, `advance ${c.advance_pct}%`, c.reference, c.signed_on].filter(Boolean).join(' · ')}</p>
        </div>
        {c.replaced_by ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-mute">Replaced — not counted</span> : null}
        <FileLink id={c.doc_id} label="Contract" />
      </div>
      {c.terms && <p className="mt-2 text-xs text-mute">{c.terms}</p>}
      <div className="mt-3">
        <div className="mb-1 flex justify-between text-xs text-mute"><span>Work billed {aed(t.work_to_date)}</span><span>{t.work_pct ?? 0}% of the contract</span></div>
        <Bar pct={t.work_pct} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div><p className="text-xs text-mute">Billed</p><p className="tabular-nums" title={aed(t.billed)}>{short(t.billed)}</p></div>
        <div><p className="text-xs text-mute">Paid</p><p className="tabular-nums" title={aed(t.paid)}>{short(t.paid)}</p></div>
        <div><p className="text-xs text-mute">{t.open >= 0 ? 'Still to pay' : 'Paid ahead'}</p><p className={`tabular-nums ${t.open > 0 ? 'text-warn' : ''}`} title={aed(Math.abs(t.open))}>{short(Math.abs(t.open))}</p></div>
        <div><p className="text-xs text-mute">Retention held</p><p className="tabular-nums" title={aed(t.retention_held)}>{short(t.retention_held)}</p></div>
      </div>
      <p className="mt-1 text-[11px] text-mute">Advance billed {aed(t.advance_billed)}, taken back {aed(t.advance_back)}, left {aed(t.advance_left)} · left to bill {aed(t.left_to_bill)}</p>
      <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1">
        {tabs.map(([k, label, n]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-sm transition ${tab === k ? 'bg-white/15 text-txt' : 'text-mute hover:text-txt'}`}>
            {label} <span className="rounded-full bg-white/10 px-1.5 text-xs">{n}</span>
          </button>
        ))}
      </div>
      <div className="mt-2">
        {tab === 'bills' && (b.bills.length ? <ul className="space-y-1.5">{b.bills.map((x) => <BillRow key={x.id} b={x} />)}</ul> : <Empty text="No bills yet. Send a bill in the chat." />)}
        {tab === 'payments' && (b.payments.length ? <ul className="space-y-1.5">{b.payments.map((x) => <PaymentRow key={x.id} p={x} names={names} />)}</ul> : <Empty text="No payments yet. Send a bank receipt in the chat, or say what was paid." />)}
        {tab === 'milestones' && (b.milestones.length ? <ul className="space-y-2">{b.milestones.map((m) => <MilestoneRow key={m.id} m={m} />)}</ul> : <Empty text="No milestones yet. Say them in the chat, or ask Reem to take them from the BOQ." />)}
      </div>
    </section>
  );
}

const Empty = ({ text }) => <p className="py-4 text-center text-sm text-mute">{text}</p>;

function Lpos({ list }) {
  if (!list.length) return null;
  return (
    <section className="glass rounded-2xl p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><ShoppingCart size={16} className="text-p1" /> LPOs <span className="rounded-full bg-white/10 px-1.5 text-xs">{list.length}</span></h2>
      <ul className="grid gap-2 md:grid-cols-2">
        {list.map((l) => (
          <li key={l.id} className="rounded-xl border border-stroke bg-white/[0.02] px-3 py-2.5 text-sm">
            <div className="flex items-start gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">LPO {l.number || `#${l.id}`} · {l.supplier || 'no supplier'}</span>
                <span className="block text-xs text-mute">{[l.lpo_date, l.due_date && `due ${l.due_date}`, l.value ? aed(l.value) : null].filter(Boolean).join(' · ')}</span>
              </span>
              <Chip state={LPO_STATE[l.state]} />
            </div>
            <ul className="mt-2 space-y-1.5">
              {l.lines.map((x) => (
                <li key={x.id} className="text-xs">
                  <div className="mb-0.5 flex justify-between gap-2"><span className="truncate">{x.item}</span><span className="shrink-0 tabular-nums text-mute">{num(x.delivered)} / {num(x.quantity)} {x.unit || ''}</span></div>
                  <Bar pct={(x.delivered / x.quantity) * 100} />
                </li>
              ))}
            </ul>
            <FileLink id={l.doc_id} label="LPO" />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Notes({ list }) {
  if (!list.length) return null;
  return (
    <section className="glass rounded-2xl p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><StickyNote size={16} className="text-p1" /> Notes</h2>
      <ul className="space-y-1.5 text-sm">
        {list.map((n) => (
          <li key={n.id}><span className="text-txt/90">{n.body}</span> <span className="text-xs text-mute">— {n.by_name || 'someone'}, {new Date(n.created_at * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span></li>
        ))}
      </ul>
    </section>
  );
}

// The totals as boxes: one of the panels of the page as built.
function Totals({ book }) {
  const t = book.totals;
  const live = book.contracts.filter((b) => !b.contract.replaced_by);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
      <Tile label="Contracts" value={t.value} sub={`${live.length} contractor${live.length === 1 ? '' : 's'}, without VAT`} />
      <Tile label="Billed" value={t.billed} sub="VAT in" />
      <Tile label="Paid" value={t.paid} />
      <Tile label={t.open >= 0 ? 'Still to pay' : 'Paid ahead'} value={Math.abs(t.open)} tone={t.open > 0 ? 'text-warn' : ''} sub="on the bills" />
      <Tile label="Retention held" value={t.retention_held} />
      <Tile label="Advance left" value={t.advance_left} sub="to take back" />
    </div>
  );
}

const DOT = { green: 'bg-ok', yellow: 'bg-warn', orange: 'bg-orange-400', red: 'bg-bad', pink: 'bg-pink-400', blue: 'bg-sky-400', purple: 'bg-p1', grey: 'bg-mute' };

// A panel someone asked for in the chat: drawn like the chat's dashboards, or as a table, list or note.
function BoardPanel({ p, onRemove }) {
  const head = (
    <div className="mb-2 flex items-center gap-2">
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{p.title}</h2>
      <button onClick={onRemove} aria-label={`Remove ${p.title || 'this panel'}`} title="Remove from my page"
        className="grid size-7 shrink-0 place-items-center rounded-full text-mute opacity-60 hover:bg-white/10 hover:text-txt hover:opacity-100"><X size={14} /></button>
    </div>
  );
  if (p.dashboard) {
    return (
      <div>
        <DashboardCard dashboard={{ ...p.dashboard, title: p.title }} />
        <div className="-mt-2 flex justify-end">
          <button onClick={onRemove} className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-mute hover:bg-white/10 hover:text-txt"><X size={12} /> Remove from my page</button>
        </div>
      </div>
    );
  }
  return (
    <section className="glass my-3 rounded-2xl p-4">
      {head}
      {p.empty && <p className="py-3 text-center text-sm text-mute">{p.empty}</p>}
      {p.text && <p dir="auto" className="whitespace-pre-wrap text-sm text-txt/90">{p.text}</p>}
      {p.list && (
        <ul className="space-y-1.5 text-sm">
          {p.list.map((x, i) => (
            <li key={i} className="flex items-baseline gap-2">
              {x.color && <span className={`size-2 shrink-0 translate-y-[-1px] rounded-full ${DOT[x.color] || 'bg-mute'}`} />}
              <span dir="auto" className="min-w-0 flex-1">{x.label}{x.note ? <span className="text-xs text-mute"> · {x.note}</span> : null}</span>
              {x.value && <span className="shrink-0 tabular-nums text-mute">{x.value}</span>}
            </li>
          ))}
        </ul>
      )}
      {p.table && (
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-max text-left text-sm">
            <thead><tr className="text-xs text-mute">{p.table.columns.map((c, i) => <th key={i} className="px-2 py-1.5 font-normal">{c}</th>)}</tr></thead>
            <tbody>
              {p.table.rows.map((r, i) => (
                <tr key={i} className="border-t border-stroke">{r.map((c, j) => <td key={j} dir="auto" className={`px-2 py-1.5 ${/^AED /.test(c) ? 'tabular-nums' : ''}`}>{c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Picture({ board, onRemove }) {
  const { book, panels } = board;
  if (!book.contracts.length && !book.lpos.length && !board.custom) {
    return (
      <div className="glass rounded-2xl p-6 text-sm">
        <p className="text-base font-light">Nothing recorded for {book.project.name} yet.</p>
        <p className="mt-2 text-mute">Start in the chat: send the contract and its BOQ and say “record this contract”. Then send the bills and the bank receipts — a few at a time is fine. Reem gets each one ready on a card; tap Save and it shows here.</p>
        <p className="mt-2 text-mute">This page is yours to arrange: ask the chat to show anything another way — “milestones as a timeline”, “payments per month as a line”, “remove the LPOs”.</p>
      </div>
    );
  }
  const builtin = (p) => {
    if (p.source === 'totals') return <Totals book={book} />;
    if (p.source === 'warnings') return <Warnings list={book.warnings} />;
    if (p.source === 'contracts') {
      return book.contracts.length ? (
        <div className={`grid gap-4 ${book.contracts.length > 1 && p.size !== 'half' ? '2xl:grid-cols-2' : ''}`}>
          {book.contracts.map((b) => <ContractBox key={b.contract.id} b={b} />)}
        </div>
      ) : null;
    }
    if (p.source === 'lpos') return <Lpos list={book.lpos} />;
    if (p.source === 'notes') return <Notes list={book.notes} />;
    return null;
  };
  // Half-width panels sit two to a row on a wide screen; full ones take the row.
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-4 2xl:grid-cols-2">
      {panels.map((p) => {
        const body = p.view === 'builtin' ? builtin(p) : <BoardPanel p={p} onRemove={() => onRemove(p.id)} />;
        return body ? <div key={p.id} className={`min-w-0 ${p.size === 'half' ? '' : '2xl:col-span-2'} [&>*:first-child]:mt-0 [&>*:last-child]:mb-0`}>{body}</div> : null;
      })}
    </div>
  );
}

export default function ProjectMoneyPage({ onBack, focus = null, chat = null }) {
  const [projects, setProjects] = useState(null);
  const [id, setId] = useState(focus);
  const [board, setBoard] = useState(null); // { book, panels, canUndo, custom }: this person's own layout
  const [talk, setTalk] = useState(null);
  const [error, setError] = useState('');
  const [watch, setWatch] = useState(null);
  const [view, setView] = useState('picture'); // on a phone: the picture or the chat
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/project-money/projects').then((ps) => { setProjects(ps); setId((x) => (x && ps.some((p) => p.id === x) ? x : ps[0]?.id || null)); }).catch((e) => setError(e.message));
    api.get('/project-money/watch').then(setWatch).catch(() => {});
  }, []);

  const load = useCallback(async (pid = id) => {
    if (!pid) return;
    setBusy(true);
    try { setBoard(await api.get(`/project-money/board/${pid}`)); setError(''); } catch (e) { setError(e.message); }
    setBusy(false);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    setBoard(null);
    setTalk(null);
    load(id);
    api.post(`/project-money/projects/${id}/chat`).then((r) => setTalk(r.conversationId)).catch((e) => setError(e.message));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleWatch = async () => {
    try { setWatch(await api.put('/project-money/watch', { on: !watch?.on })); } catch (e) { setError(e.message); }
  };

  const head = (
    <div className="flex items-center gap-1.5">
      {projects?.length > 1 && (
        <select value={id || ''} onChange={(e) => setId(Number(e.target.value))} className="glass rounded-full px-3 py-1.5 text-sm outline-none">
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      {watch && (
        <button onClick={toggleWatch} title={watch.on ? 'Morning check is on: one buzz a morning when something new does not add up' : 'Morning check is off'}
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition ${watch.on ? 'bg-p1/20 text-txt' : 'text-mute hover:text-txt'}`}>
          {watch.on ? <Bell size={15} /> : <BellOff size={15} />} <span className="hidden sm:inline">Morning check {watch.on ? 'on' : 'off'}</span>
        </button>
      )}
      {board?.canUndo && (
        <button onClick={() => arrange({ op: 'undo' })} title="Undo the last change to this page" className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-mute hover:bg-white/10 hover:text-txt">
          <Undo2 size={15} /> <span className="hidden sm:inline">Undo</span>
        </button>
      )}
      {board?.custom && (
        <button onClick={() => arrange({ op: 'reset' })} title="Put this page back as it was built (Undo brings yours back)" className="hidden rounded-full px-3 py-1.5 text-sm text-mute hover:bg-white/10 hover:text-txt md:block">Start again</button>
      )}
      <button onClick={() => load()} aria-label="Refresh" className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
        <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
      </button>
    </div>
  );

  const title = board?.project?.name || 'Projects';
  // The ✕ on a panel, Undo and Start again: the same changes the chat makes.
  const arrange = async (body) => {
    try { setBoard(await api.post(`/project-money/board/${id}`, body)); } catch (e) { setError(e.message); }
  };
  return (
    <Page title={title} onBack={onBack} action={head} fill>
      {error && <p className="mb-3 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}
      {projects && !projects.length ? (
        <p className="pt-12 text-center text-sm text-mute">There is no project in Reem yet.</p>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 rounded-full bg-white/5 p-1 text-sm lg:hidden">
            <button onClick={() => setView('picture')} className={`flex items-center justify-center gap-1.5 rounded-full py-1.5 ${view === 'picture' ? 'bg-white/15 text-txt' : 'text-mute'}`}><LayoutDashboard size={15} /> Picture</button>
            <button onClick={() => setView('chat')} className={`flex items-center justify-center gap-1.5 rounded-full py-1.5 ${view === 'chat' ? 'bg-white/15 text-txt' : 'text-mute'}`}><MessageSquare size={15} /> Chat</button>
          </div>
          <div className="grid min-h-0 flex-1 gap-5 pb-safe lg:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_30rem]">
            <div className={`min-h-0 overflow-y-auto pb-6 ${view === 'chat' ? 'max-lg:hidden' : ''}`}>
              {!board ? <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div> : <Picture board={board} onRemove={(pid) => arrange({ op: 'remove', id: pid })} />}
            </div>
            <div className={`glass flex min-h-0 flex-col overflow-hidden rounded-2xl ${view === 'picture' ? 'max-lg:hidden' : ''} max-lg:h-full lg:mb-4`}>
              {chat && talk ? (
                <Chat key={talk} {...chat} conversationId={talk} embedded title="Ask or record" subtitle="Say it or send the file — Reem gets a card ready"
                  onMoneyChanged={() => load()}
                  intro={{
                    title: 'Record by talking',
                    text: 'Send the contract, a bill or a bank receipt, or just say what happened. Reem gets a card ready; tap Save and the picture updates. Ask to see anything another way and the page changes: it is yours to arrange.',
                    prompts: ['How much is left to pay each contractor?', 'Show the milestones as a timeline', 'Payments per month as a line'],
                  }} />
              ) : <div className="grid flex-1 place-items-center text-mute"><Loader2 className="animate-spin" /></div>}
            </div>
          </div>
        </>
      )}
    </Page>
  );
}
