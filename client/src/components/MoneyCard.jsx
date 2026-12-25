import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Check, X, Undo2, FileSignature, ListTree, ReceiptText, Banknote, Link2, TrendingUp, ShoppingCart, PackageCheck, StickyNote, PencilLine, TriangleAlert, Paperclip, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';

// A project's contract, a contractor's bill, a payment, milestones or an LPO that Reem got
// ready from chat (server/projectMoney.js). Nothing is saved until Save is tapped here, and
// Undo takes it back. What does not add up on it is said on the card, before it is saved.
// In the chat it is only a small chip, like a file: tapping it opens the card in a pop-up, so the
// chat stays a chat.

const STATE = {
  pending: { label: 'Ready — check and tap Save', tone: 'border-warn/40 bg-warn/[0.06]', dot: 'text-warn' },
  saved: { label: 'Saved', tone: 'border-ok/40 bg-ok/[0.06]', dot: 'text-ok' },
  cancelled: { label: 'Cancelled', tone: 'border-stroke bg-white/[0.03]', dot: 'text-mute' },
  undone: { label: 'Undone', tone: 'border-stroke bg-white/[0.03]', dot: 'text-mute' },
};
const KIND = {
  contract: ['Contract', FileSignature], milestones: ['Milestones', ListTree], bill: ['Bill', ReceiptText], payment: ['Payment', Banknote],
  link: ['What a payment was for', Link2], progress: ['Milestone progress', TrendingUp], lpo: ['LPO', ShoppingCart], lpo_update: ['LPO update', PackageCheck],
  note: ['Note', StickyNote], correct: ['Correction', PencilLine],
};
const BILL_KIND = { advance: 'Advance', progress: 'Progress', supplementary: 'Supplementary', retention: 'Retention back', other: 'Other charges' };
export const aed = (n) => (n === null || n === undefined || n === '' ? '—' : `AED ${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const MAIN = 'flex flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-50';
const SIDE = 'flex items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:border-bad/60 hover:text-bad disabled:opacity-50';

function Row({ label, value, strong }) {
  if (value === null || value === undefined || value === '' || value === '—') return null;
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-mute">{label}</span>
      <span className={`text-right tabular-nums ${strong ? 'font-medium text-txt' : 'text-txt/85'}`}>{value}</span>
    </div>
  );
}

function Lines({ items }) {
  return (
    <ul className="mt-1 space-y-0.5">
      {items.map((x, i) => (
        <li key={i} className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-txt/85">{x[0]}</span>
          <span className="shrink-0 tabular-nums text-txt/85">{x[1]}</span>
        </li>
      ))}
    </ul>
  );
}

function Body({ kind, d }) {
  if (kind === 'contract') {
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">{d.contractor}{d.title ? ` · ${d.title}` : ''}</p>
        <div className="mt-1.5">
          <Row label="Value (without VAT)" value={aed(d.value)} strong />
          <Row label="VAT" value={`${d.vat_pct}%`} />
          <Row label="Retention" value={`${d.retention_pct}%`} />
          <Row label="Advance" value={`${d.advance_pct}%`} />
          <Row label="Reference" value={d.reference} />
          <Row label="Signed" value={d.signed_on} />
        </div>
        {d.terms && <p className="mt-1.5 whitespace-pre-line text-xs text-mute">{d.terms}</p>}
        {d.replaces && <p className="mt-1.5 text-xs text-mute">Applies instead of {d.replaces.name}{d.replaces.reference ? ` (${d.replaces.reference})` : ''}.</p>}
      </>
    );
  }
  if (kind === 'milestones') {
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">{d.contractor}{d.under ? ` · under “${d.under.title}”` : ''}</p>
        <ul className="mt-1.5 space-y-1">
          {d.items.map((m, i) => (
            <li key={i}>
              <div className="flex items-baseline justify-between gap-3"><span className="min-w-0 truncate">{m.title}</span><span className="shrink-0 tabular-nums">{m.amount ? aed(m.amount) : ''}</span></div>
              {m.subs?.length > 0 && <div className="ml-3 border-l border-stroke pl-2 text-xs"><Lines items={m.subs.map((x) => [x.title, x.amount ? aed(x.amount) : ''])} /></div>}
            </li>
          ))}
        </ul>
      </>
    );
  }
  if (kind === 'bill') {
    const toDate = d.basis === 'to_date';
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">{d.number || 'No number'} · {aed(d.total)}</p>
        <p className="mt-0.5 text-xs text-mute">{[d.contractor, BILL_KIND[d.kind], d.certificate, d.bill_date, d.corrects && `corrects ${d.corrects}`].filter(Boolean).join(' · ')}</p>
        <div className="mt-1.5">
          <Row label={toDate ? 'Work done to date' : 'Work this bill'} value={d.work !== null ? aed(d.work) : null} />
          {toDate && d.figures && <Row label="… of which this bill" value={aed(d.figures.work_this)} />}
          <Row label="Retention" value={d.retention !== null ? `− ${aed(d.retention)}` : null} />
          <Row label="Advance taken back" value={d.advance_back !== null ? `− ${aed(d.advance_back)}` : null} />
          <Row label="Earlier bills" value={toDate && d.prev_certified !== null ? `− ${aed(d.prev_certified)}` : null} />
          <Row label="Before VAT" value={d.taxable !== null ? aed(d.taxable) : null} />
          <Row label="VAT" value={d.vat !== null ? aed(d.vat) : null} />
          <Row label="Total due" value={aed(d.total)} strong />
        </div>
        {d.parts?.length > 0 && (
          <div className="mt-1.5 text-xs">
            <p className="text-mute">Work by milestone, this bill</p>
            <Lines items={d.parts.map((x) => [x.title, aed(x.amount)])} />
          </div>
        )}
      </>
    );
  }
  if (kind === 'payment') {
    const to = [...(d.bills || []).map((x) => [x.number, aed(x.amount)]), ...(d.milestones || []).map((x) => [`“${x.title}”`, aed(x.amount)])];
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">{aed(d.amount)} · {d.paid_on}</p>
        <p className="mt-0.5 text-xs text-mute">{[d.contractor, d.method, d.reference && `ref ${d.reference}`].filter(Boolean).join(' · ')}</p>
        {to.length > 0 && <div className="mt-1.5 text-xs"><p className="text-mute">For</p><Lines items={to} /></div>}
        {!to.length && d.match?.length > 0 && (
          <div className="mt-1.5 text-xs">
            <p className="text-mute">Nobody said what for — Reem matches it to</p>
            <Lines items={d.match.map((x) => [`${x.number}${x.how === 'oldest' ? ' (oldest open bill, a guess)' : ' (amounts add up)'}`, aed(x.amount)])} />
          </div>
        )}
        {d.notes && <p className="mt-1.5 text-xs text-mute">{d.notes}</p>}
      </>
    );
  }
  if (kind === 'link') {
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">Payment {aed(d.amount)} of {d.paid_on}</p>
        <p className="mt-0.5 text-xs text-mute">{d.contractor} · was for</p>
        <div className="text-xs"><Lines items={[...(d.bills || []).map((x) => [x.number, aed(x.amount)]), ...(d.milestones || []).map((x) => [`“${x.title}”`, aed(x.amount)])]} /></div>
      </>
    );
  }
  if (kind === 'progress') {
    return <p className="text-[15px] font-medium leading-snug">{d.title}: {d.done_pct}%{d.was !== null && d.was !== undefined ? <span className="text-sm font-normal text-mute"> (was {d.was}%)</span> : null}</p>;
  }
  if (kind === 'lpo') {
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">LPO {d.number || ''} · {d.supplier || 'no supplier'}</p>
        <p className="mt-0.5 text-xs text-mute">{[d.lpo_date, d.due_date && `due ${d.due_date}`, d.value ? aed(d.value) : null].filter(Boolean).join(' · ')}</p>
        <div className="mt-1.5 text-xs"><Lines items={d.lines.map((x) => [x.item, `${num(x.quantity)} ${x.unit || ''}${x.rate ? ` × ${num(x.rate)}` : ''}`.trim()])} /></div>
      </>
    );
  }
  if (kind === 'lpo_update') {
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">LPO {d.number} · {d.supplier}{d.status ? ` · ${d.status}` : ''}</p>
        {d.delivered.length > 0 && <div className="mt-1.5 text-xs"><Lines items={d.delivered.map((x) => [x.item, `${num(x.delivered)} of ${num(x.quantity)} ${x.unit || ''}`.trim()])} /></div>}
      </>
    );
  }
  if (kind === 'note') return <p className="whitespace-pre-line leading-snug">{d.body}{d.contractor ? <span className="block text-xs text-mute">{d.contractor}</span> : null}</p>;
  if (kind === 'correct') {
    const show = (k, v) => (k === 'doc_id' ? (v ? 'file attached' : 'no file') : ['value', 'amount', 'total', 'work', 'retention', 'advance_back', 'taxable', 'vat', 'prev_certified', 'words_total'].includes(k) ? aed(v) : (v ?? '—'));
    return (
      <>
        <p className="text-[15px] font-medium leading-snug">{d.what} {d.label}</p>
        <div className="mt-1.5 text-xs"><Lines items={Object.keys(d.changes).map((k) => [k === 'doc_id' ? 'file' : k.replace(/_/g, ' '), `${show(k, d.was[k])} → ${show(k, d.changes[k])}`])} /></div>
      </>
    );
  }
  return null;
}

// One line for the chip: what it is about and its main figure.
function headline(kind, d) {
  if (kind === 'contract') return [d.contractor, aed(d.value)];
  if (kind === 'bill') return [d.number || d.contractor, aed(d.total)];
  if (kind === 'payment' || kind === 'link') return [d.contractor, aed(d.amount)];
  if (kind === 'lpo' || kind === 'lpo_update') return [`${d.number || ''} ${d.supplier || ''}`.trim(), d.value ? aed(d.value) : ''];
  if (kind === 'note') return [String(d.body || '').slice(0, 60), ''];
  return [d.contractor || '', ''];
}

export default function MoneyCard({ card: c, onChanged }) {
  const [open, setOpen] = useState(false);
  const s = STATE[c.status] || STATE.pending;
  const [kindLabel, KindIcon] = KIND[c.kind] || ['Projects', ReceiptText];
  const [about, figure] = headline(c.kind, c.data || {});
  useEffect(() => {
    if (!open) return undefined;
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);
  return (
    <>
      <button onClick={() => setOpen(true)} title="Open the card"
        className={`flex w-full max-w-md items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-left text-sm transition hover:bg-white/5 ${s.tone}`}>
        <span className={`grid size-7 shrink-0 place-items-center rounded-lg bg-white/5 ${s.dot}`}><KindIcon size={16} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{kindLabel}{figure ? <span className="tabular-nums"> · {figure}</span> : null}</span>
          <span className="block truncate text-[11px] text-mute"><span className={s.dot}>{c.status === 'pending' ? 'Tap to check and save' : s.label}</span>{about ? <span dir="auto"> · {about}</span> : null}</span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-mute" />
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[80] grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => setOpen(false)} role="dialog" aria-modal="true" aria-label={kindLabel}>
          <div className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setOpen(false)} aria-label="Close" className="absolute right-2.5 top-2.5 z-10 grid size-7 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={15} /></button>
            <Full c={c} onChanged={(u) => { onChanged(u); if (u.status === 'saved' || u.status === 'cancelled') setOpen(false); }} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function Full({ c, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const s = STATE[c.status] || STATE.pending;
  const [kindLabel, KindIcon] = KIND[c.kind] || ['Projects', ReceiptText];
  const d = c.data;

  const act = async (what) => {
    setBusy(what);
    setError(null);
    try { onChanged(await api.post(`/project-money/cards/${c.id}/${what}`)); } catch (e) { setError(e.message); }
    setBusy(null);
  };

  return (
    <div className={`rounded-2xl border p-3.5 text-sm ${s.tone}`}>
      <p className={`mb-2.5 flex items-center gap-1.5 pr-8 text-xs font-medium ${s.dot}`}>
        <KindIcon size={13} strokeWidth={2} /> {c.project.name} · {kindLabel} · {s.label}
      </p>
      <Body kind={c.kind} d={d} />
      {d.file && <p className="mt-1.5 flex items-center gap-1 text-xs text-mute"><Paperclip size={12} /> {d.file}</p>}
      {c.status === 'pending' && d.checks?.length > 0 && (
        <ul className="mt-2.5 space-y-1 rounded-xl border border-warn/30 bg-warn/[0.07] p-2.5 text-xs text-txt/90">
          {d.checks.map((x, i) => <li key={i} className="flex gap-1.5"><TriangleAlert size={13} className="mt-px shrink-0 text-warn" /> <span>{x}</span></li>)}
        </ul>
      )}
      {error && <p className="mt-2 text-xs text-bad">{error}</p>}
      {c.can?.act && (
        <div className="mt-3 flex gap-2">
          <button className={MAIN} disabled={!!busy} onClick={() => act('save')}>
            {busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Save
          </button>
          <button className={SIDE} disabled={!!busy} onClick={() => act('cancel')}>
            {busy === 'cancel' ? <Loader2 size={15} className="animate-spin" /> : <X size={15} />} Cancel
          </button>
        </div>
      )}
      {c.can?.undo && (
        <div className="mt-3 flex justify-end">
          <button className={SIDE} disabled={!!busy} onClick={() => act('undo')}>
            {busy === 'undo' ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />} Undo
          </button>
        </div>
      )}
    </div>
  );
}
