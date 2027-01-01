import TalkBox from '../TalkBox';
import { useEffect, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, Bell, CalendarClock, CheckCircle2, ChevronRight, CreditCard, Download, FileSignature, FileText, Home, KeyRound, Loader2, LogOut,
  ClipboardList, Megaphone, MessageSquare, Palette, Paperclip, Phone, Plus, Printer, Receipt, RotateCcw, Send, ShieldCheck, Smartphone, Trash2, Wrench, Languages,
} from 'lucide-react';
import { api } from '../../lib/api';
import { myPlace, privacyOf } from '../../lib/place';
import { usPhone } from '../../lib/usFormat';
import DateField from '../DateField';
import ColorPicker from '../ColorPicker';
import LanguagePicker from '../LanguagePicker';
import { GetApp, Notices } from './GetApp';
import { useReturn } from '../../lib/tenantApp';
import { BOX, CARD, PRIMARY, PLAIN, LINK, FileLink, money, date, when, ErrorLine, Title, DueBadge, setCurrency } from './ui';

// The sections of the tenant portal. Every call goes to /api/portal (server/portal.js), which
// answers only about the signed-in tenant.

/** `again`: looked up again when they come back to it, for a page with nothing half typed in it. */
const useLoad = (path, deps = [], again = false) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get(path).then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, deps);
  useReturn(() => { if (again) load(); });
  return [data, error, load, setData];
};
const Spinner = () => <Loader2 className="mx-auto my-12 animate-spin text-mute" />;
const MAX_MB = 25;

// ---------- paying ----------

/** Online payment waits for Zego; until then the tenant is told how to pay and who to call. Nothing here says "coming soon":
 *  a store takes no app with a button that does nothing yet. */
function PayInfo({ office, onClose }) {
  return (
    <div className="fixed inset-0 z-[70] grid place-items-end bg-black/40 sm:place-items-center" onClick={onClose}>
      <div className={`${CARD} w-full max-w-md rounded-b-none sm:rounded-2xl`} onClick={(e) => e.stopPropagation()}>
        <p className="flex items-center gap-2 text-lg font-medium"><CreditCard size={20} className="text-p1" /> How to pay</p>
        <p className="mt-2 text-sm">Please pay the way you do now. The payment shows here as soon as the office records it.</p>
        {office?.phone && (
          <div className="mt-4 flex flex-wrap gap-2">
            <a href={`tel:${office.phone}`} className={PLAIN}><Phone size={15} /> Call the office</a>
            <a href={`sms:${office.phone}`} className={PLAIN}><Smartphone size={15} /> Text the office</a>
          </div>
        )}
        <button onClick={onClose} className={`${PRIMARY} mt-5 w-full`}>OK</button>
      </div>
    </div>
  );
}

// ---------- home ----------

export function PortalHome({ go, onUnread }) {
  const [h, error] = useLoad('/portal/home', [], true);
  const [paying, setPaying] = useState(false);
  useEffect(() => { if (h) { setCurrency(h.currency); onUnread?.(h.unread); } }, [h]);
  if (!h) return error ? <ErrorLine error={error} /> : <Spinner />;
  const first = h.tenant.name.split(' ')[0];
  const l = h.lease;
  return (
    <div className="space-y-4">
      <Title>Hello, {first}</Title>
      <GetApp first />
      <Notices />

      {h.signing && (
        <a href={h.signing.link} className="flex items-center gap-3 rounded-2xl border border-p1/40 bg-p1/10 p-4">
          <FileSignature size={22} className="shrink-0 text-p1" />
          <span className="flex-1"><b>Your lease is ready to sign.</b> <span className="text-sm text-mute">Read it and sign online.</span></span>
          <ChevronRight size={18} className="text-p1" />
        </a>
      )}

      {h.inspection && (
        <button onClick={() => go('inspection')} className={`flex w-full items-center gap-3 rounded-2xl border p-4 text-left ${h.inspection.status === 'late' || h.inspection.sent_back ? 'border-warn/50 bg-warn/10' : 'border-p1/40 bg-p1/10'}`}>
          <ClipboardList size={22} className="shrink-0 text-p1" />
          <span className="flex-1"><b>{h.inspection.sent_back ? 'The office asks for more on your move-in inspection.' : h.inspection.status === 'open' || h.inspection.status === 'late' ? 'Do your move-in inspection.' : 'Finish your move-in inspection.'}</b>{' '}
            <span className="text-sm text-mute">{h.inspection.sent_back || `Go through your home with your phone, take pictures, and send it ${h.inspection.status === 'late' ? `as soon as you can (it was due ${date(h.inspection.due)})` : `by ${date(h.inspection.due)}`}.`}</span></span>
          <ChevronRight size={18} className="text-p1" />
        </button>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className={`${CARD} flex flex-col`}>
          <p className="text-sm text-mute">Current balance</p>
          <p className={`mt-1 text-4xl font-semibold ${h.balance > 0 ? '' : 'text-ok'}`}>{money(h.balance)}</p>
          {h.balance < 0 && <p className="text-sm text-ok">You have a credit.</p>}
          {h.overdue > 0 && <p className="mt-2 flex items-center gap-1.5 text-sm text-bad"><AlertTriangle size={15} /> {money(h.overdue)} is past due</p>}
          {h.agency_due > 0 && <p className="mt-1 text-xs text-mute">Includes {money(h.agency_due)} the housing authority pays.</p>}
          {h.next && <p className="mt-2 text-sm">Next: <b>{money(h.next.left)}</b> {h.next.name.toLowerCase()} due {date(h.next.due_date)}</p>}
          <div className="mt-auto flex flex-wrap gap-2 pt-4">
            <button onClick={() => setPaying(true)} className={PRIMARY}><CreditCard size={16} /> How to pay</button>
            <button onClick={() => go('payments')} className={PLAIN}>See charges</button>
          </div>
        </div>

        {l ? (
          <div className={CARD}>
            <p className="flex items-center gap-2 text-sm text-mute"><Home size={15} /> Your home</p>
            <p className="mt-1 text-lg font-medium">Unit {l.unit_no}, {l.building}</p>
            {l.address && <p className="text-sm text-mute">{l.address}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-mute">{l.rent_period === 'week' ? 'Weekly rent' : 'Monthly rent'}</dt><dd className="text-right">{money(l.rent)}</dd>
              <dt className="text-mute">Lease</dt><dd className="text-right">{date(l.start_date)} – {date(l.end_date)}</dd>
              {l.expected_move_out && <><dt className="text-mute">Moving out</dt><dd className="text-right">{date(l.expected_move_out)}</dd></>}
            </dl>
          </div>
        ) : <div className={`${CARD} text-sm text-mute`}>There is no lease on your account. Please contact the office.</div>}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['repairs', Wrench, 'Report a repair', h.repairs ? `${h.repairs} open` : ''], ['messages', MessageSquare, 'Message the office', h.unread ? `${h.unread} new` : ''],
          ['documents', FileText, 'Documents', ''], ['payments', Receipt, 'Payment history', '']].map(([k, Ico, l2, note]) => (
          <button key={l2} onClick={() => go(k)} className={`${CARD} flex flex-col items-start gap-2 text-left hover:border-p1/50`}>
            <Ico size={20} className="text-p1" /><span className="text-sm font-medium">{l2}</span>{note && <span className="text-xs text-p1">{note}</span>}
          </button>
        ))}
      </div>

      {h.due.length > 0 && (
        <div className={CARD}>
          <p className="mb-2 flex items-center gap-2 font-medium"><CalendarClock size={17} className="text-p1" /> Coming up and unpaid</p>
          <ul className="divide-y divide-stroke/70 text-sm">
            {h.due.slice(0, 6).map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2">
                <span className="hidden w-24 shrink-0 text-mute sm:block">{date(r.due_date)}</span>
                <span className="min-w-0 flex-1">{r.name}<span className="block text-xs text-mute sm:hidden">{date(r.due_date)}</span></span>
                <DueBadge status={r.status} />
                <span className="shrink-0 text-right font-medium sm:w-24">{money(r.left)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={CARD}>
        <p className="mb-2 flex items-center gap-2 font-medium"><Megaphone size={17} className="text-p1" /> Notices</p>
        {h.announcements.length === 0 ? <p className="text-sm text-mute">No notices right now.</p> : (
          <ul className="space-y-3">
            {h.announcements.map((a) => (
              <li key={a.id} className="rounded-xl border border-stroke/70 p-3">
                <p className="font-medium">{a.title}{a.personal && <span className="ml-2 rounded-full bg-p1/12 px-2 py-0.5 text-[11px] font-normal text-p1">For you</span>}</p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-txt/85">{a.body}</p>
                <p className="mt-1 text-xs text-mute">{when(a.created_at)}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {h.office?.phone && (
        <div className={`${CARD} flex flex-wrap items-center gap-3`}>
          <div className="min-w-0 flex-1"><p className="font-medium">{h.office.company || 'Leasing office'}</p><p className="text-sm text-mute">{usPhone(h.office.phone)}{h.office.email ? ` · ${h.office.email}` : ''}</p></div>
          <a href={`tel:${h.office.phone}`} className={PLAIN}><Phone size={15} /> Call</a>
          <a href={`sms:${h.office.phone}`} className={PLAIN}><Smartphone size={15} /> Text</a>
        </div>
      )}
      {paying && <PayInfo office={h.office} onClose={() => setPaying(false)} />}
    </div>
  );
}

// ---------- payments ----------

export function Payments() {
  const [p, error] = useLoad('/portal/payments');
  const [at, setAt] = useState(0);
  const [view, setView] = useState('charges');
  const [paying, setPaying] = useState(false);
  const [office, setOffice] = useState(null);
  useEffect(() => { if (p) setCurrency(p.currency); }, [p]);
  useEffect(() => { if (paying && !office) api.get('/portal/home').then((h) => setOffice(h.office)).catch(() => {}); }, [paying]);
  if (!p) return error ? <ErrorLine error={error} /> : <Spinner />;
  if (!p.leases.length) return <><Title>Payments</Title><p className="text-sm text-mute">There is nothing here yet.</p></>;
  const l = p.leases[Math.min(at, p.leases.length - 1)];
  const unpaid = l.charges.filter((r) => r.left > 0);
  return (
    <div className="space-y-4">
      <Title action={<button onClick={() => setPaying(true)} className={`${PRIMARY} print:hidden`}><CreditCard size={16} /> How to pay</button>}>Payments</Title>
      {p.leases.length > 1 && (
        <div className="flex flex-wrap gap-1.5 print:hidden">
          {p.leases.map((x, n) => (
            <button key={x.lease.id} onClick={() => setAt(n)} className={`rounded-full px-3 py-1.5 text-sm ${n === at ? 'bg-p1/15 text-p1' : 'border border-stroke text-mute'}`}>
              Unit {x.lease.unit_no} · {date(x.lease.start_date)}{x.lease.stage === 'ended' ? ' (past)' : ''}
            </button>
          ))}
        </div>
      )}
      <div className={`${CARD} flex flex-wrap items-end gap-4`}>
        <div className="flex-1"><p className="text-sm text-mute">Balance on this lease</p><p className="text-3xl font-semibold">{money(l.balance)}</p></div>
        <p className="text-sm text-mute">Unit {l.lease.unit_no}, {l.lease.building} · {l.lease.ref}</p>
      </div>

      <div className="flex gap-4 border-b border-stroke text-sm print:hidden">
        {[['charges', 'Charges'], ['history', 'Payment history'], ['statement', 'Statement']].map(([k, label]) => (
          <button key={k} onClick={() => setView(k)} className={`-mb-px border-b-2 pb-2 ${view === k ? 'border-p1 font-medium text-txt' : 'border-transparent text-mute'}`}>{label}</button>
        ))}
      </div>

      {view === 'charges' && (
        <div className={CARD}>
          <p className="mb-2 text-sm text-mute">Every charge on your lease: rent, deposit, utilities and other fees.{unpaid.length ? ` ${unpaid.length} not fully paid.` : ''}</p>
          <ul className="divide-y divide-stroke/70 text-sm">
            {l.charges.map((r) => (
              <li key={r.id} className="flex items-center gap-x-3 py-2.5">
                <span className="hidden w-24 shrink-0 text-mute sm:block">{date(r.due_date)}</span>
                <span className="min-w-0 flex-1">{r.name}{r.agency && <span className="ml-1 text-xs text-mute">(paid by the housing authority)</span>}<span className="block text-xs text-mute sm:hidden">{date(r.due_date)}</span></span>
                <DueBadge status={r.status} />
                <span className="shrink-0 text-right sm:w-28"><b>{money(r.amount)}</b>{r.left > 0 && r.left < r.amount && <span className="block text-xs text-mute">{money(r.left)} left</span>}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {view === 'history' && (
        <div className={CARD}>
          {l.history.length === 0 ? <p className="text-sm text-mute">No payments yet.</p> : (
            <ul className="divide-y divide-stroke/70 text-sm">
              {l.history.map((x) => (
                <li key={x.id} className="flex items-center gap-x-3 py-2.5">
                  <span className="hidden w-24 shrink-0 text-mute sm:block">{date(x.date)}</span>
                  <span className="min-w-0 flex-1">{x.for}<span className="block text-xs text-mute"><span className="sm:hidden">{date(x.date)} · </span>{x.method}{x.reference ? ` · ${x.reference}` : ''}</span></span>
                  <span className="shrink-0 text-right font-medium sm:w-24">{money(x.amount)}</span>
                  {x.receipt ? <FileLink path={`/receipts/${x.id}`} className={`${LINK} flex shrink-0 items-center justify-end gap-1 text-xs sm:w-24`}><Download size={13} /> Receipt</FileLink> : <span className="hidden w-24 sm:block" />}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {view === 'statement' && (
        <div className={CARD}>
          <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
            <p className="flex-1 basis-60 text-sm text-mute">Charges and payments in date order, with the running balance.</p>
            <button onClick={() => window.print()} className={PLAIN}><Printer size={15} /> Print or save as PDF</button>
          </div>
          <p className="mb-2 hidden text-sm print:block">Statement · Unit {l.lease.unit_no}, {l.lease.building} · {l.lease.ref} · printed {new Date().toLocaleDateString('en-US')}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm sm:min-w-[34rem]">
              <thead className="text-left text-xs text-mute"><tr><th className="hidden py-1.5 font-normal sm:table-cell print:table-cell">Date</th><th className="py-1.5 font-normal">Description</th><th className="pr-3 text-right font-normal">Amount</th><th className="text-right font-normal">Balance</th></tr></thead>
              <tbody className="divide-y divide-stroke/70">
                {l.statement.map((r, n) => (
                  <tr key={n}>
                    <td className="hidden py-2 pr-3 text-mute sm:table-cell print:table-cell">{date(r.date)}</td>
                    <td className="py-2 pr-3">{r.description}<span className="block text-xs text-mute sm:hidden print:hidden">{date(r.date)}</span></td>
                    <td className={`pr-3 text-right ${r.amount < 0 ? 'text-ok' : ''}`}>{money(r.amount)}</td>
                    <td className="text-right font-medium">{money(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className={`${CARD} print:hidden`}>
        <p className="font-medium">Saved payment methods</p>
        <p className="mt-1 text-sm text-mute">You will be able to save a card or bank account, and set up automatic monthly payments, once online payments are switched on.</p>
      </div>
      {paying && <PayInfo office={office} onClose={() => setPaying(false)} />}
    </div>
  );
}

// ---------- repairs ----------

const STATUS_TONE = { open: 'bg-warn/15 text-warn', assigned: 'bg-p3/15 text-p3', in_progress: 'bg-p3/15 text-p3', done: 'bg-ok/15 text-ok', closed: 'bg-mute/10 text-mute', cancelled: 'bg-mute/10 text-mute' };
const StatusPill = ({ r }) => <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${STATUS_TONE[r.status]}`}>{r.status_name}</span>;

function pickFiles(list, setError) {
  const files = [...list];
  const size = files.reduce((t, f) => t + f.size, 0);
  if (files.length > 6) { setError('Up to 6 photos or videos at a time.'); return null; }
  if (size > MAX_MB * 1024 * 1024) { setError(`Those files add up to more than ${MAX_MB} MB. Send fewer, or a shorter video.`); return null; }
  setError('');
  return files;
}

function NewRepair({ kinds, onDone, onCancel }) {
  const [v, setV] = useState({ category: '', detail: '', urgent: false, entry: '', best_time: '' });
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, val) => setV({ ...v, [k]: val });
  const send = async (e) => {
    e.preventDefault();
    if (!v.detail.trim()) return setError('Please say what is wrong.');
    if (!v.entry) return setError('Please say whether staff may enter when you are not home.');
    setBusy(true); setError('');
    const form = new FormData();
    for (const [k, val] of Object.entries(v)) form.append(k, String(val));
    for (const f of files) form.append('files', f);
    try { onDone(await api.upload('/portal/repairs', form)); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={send} className="space-y-4">
      <button type="button" onClick={onCancel} className="flex items-center gap-1.5 text-sm text-mute"><ArrowLeft size={16} /> Repairs</button>
      <Title>Report a repair</Title>
      <div className={`${CARD} space-y-4`}>
        <div>
          <p className="mb-2 text-sm">What kind of problem?</p>
          <div className="flex flex-wrap gap-2">
            {kinds.map((k) => <button type="button" key={k} onClick={() => set('category', v.category === k ? '' : k)} className={`rounded-full px-3 py-1.5 text-sm ${v.category === k ? 'bg-p1 text-white' : 'border border-stroke bg-surface-2'}`}>{k}</button>)}
          </div>
        </div>
        <label className="block"><span className="mb-1.5 block text-sm">Describe the problem</span>
          <TalkBox rows={4} value={v.detail} onChange={(e) => set('detail', e.target.value)} maxLength={1800} placeholder="Where it is, what happens, since when" className={`${BOX} resize-none`} /></label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-stroke bg-surface-2 p-3 text-sm">
          <input type="checkbox" checked={v.urgent} onChange={(e) => set('urgent', e.target.checked)} className="mt-0.5 size-4 accent-p1" />
          <span><b>It is urgent</b>: no water, no heat or AC in extreme weather, a big leak, no power, a door that will not lock.</span>
        </label>
        <p className="rounded-xl bg-bad/10 p-3 text-xs text-bad">For a fire, a gas smell, or anyone in danger, call 911 first.</p>
        <div>
          <p className="mb-2 text-sm">May staff enter if you are not home?</p>
          <div className="flex flex-wrap gap-2">
            {[['yes', 'Yes, they may enter'], ['no', 'No, call me first']].map(([k, l]) => (
              <button type="button" key={k} onClick={() => set('entry', k)} className={`rounded-full px-4 py-2 text-sm ${v.entry === k ? 'bg-p1 text-white' : 'border border-stroke bg-surface-2'}`}>{l}</button>
            ))}
          </div>
        </div>
        <label className="block"><span className="mb-1.5 block text-sm">Best time to come (optional)</span>
          <input value={v.best_time} onChange={(e) => set('best_time', e.target.value)} maxLength={200} placeholder="Weekday mornings" className={BOX} /></label>
        <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stroke bg-surface-2 px-3.5 py-3 text-sm text-mute">
          <Paperclip size={16} /> {files.length ? `${files.length} file${files.length > 1 ? 's' : ''} chosen` : 'Add photos or a video (up to 25 MB)'}
          <input type="file" multiple accept="image/*,video/*" className="hidden" onChange={(e) => { const f = pickFiles(e.target.files, setError); if (f) setFiles(f); e.target.value = ''; }} />
        </label>
        <ErrorLine error={error} />
        <button disabled={busy} className={`${PRIMARY} w-full sm:w-auto`}>{busy ? <><Loader2 size={16} className="animate-spin" /> Sending…</> : <><Send size={16} /> Send request</>}</button>
      </div>
    </form>
  );
}

function RepairView({ id, onBack }) {
  const [r, error, , setR] = useLoad(`/portal/repairs/${id}`, [id]);
  const [msg, setMsg] = useState('');
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn) => { setBusy(true); setErr(''); try { setR(await fn()); } catch (e) { setErr(e.message); } setBusy(false); };
  if (!r) return error ? <ErrorLine error={error} /> : <Spinner />;
  const send = (e) => {
    e.preventDefault();
    act(async () => {
      const form = new FormData();
      form.append('message', msg);
      for (const f of files) form.append('files', f);
      const out = await api.upload(`/portal/repairs/${id}/messages`, form);
      setMsg(''); setFiles([]);
      return out;
    });
  };
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-mute"><ArrowLeft size={16} /> Repairs</button>
      <div className={CARD}>
        <div className="flex flex-wrap items-center gap-2"><p className="flex-1 text-lg font-medium">{r.category || 'Repair'} · {r.ref}</p><StatusPill r={r} /></div>
        <p className="mt-1 text-xs text-mute">Reported {date(r.reported_on)} · Unit {r.unit_no}{r.priority === 'urgent' ? ' · urgent' : ''}</p>
        <p className="mt-3 whitespace-pre-wrap text-sm">{r.detail}</p>
        {r.scheduled_on && !['done', 'closed', 'cancelled'].includes(r.status) && <p className="mt-3 rounded-xl bg-p3/10 p-3 text-sm text-p3">Visit scheduled for {date(r.scheduled_on)}</p>}
        {r.stage === 'coming' && r.coming && (
          <p className="mt-3 rounded-xl bg-p2/10 p-3 text-sm text-p2">{r.technician || 'Maintenance'} is on the way: about {r.coming.minutes} minutes from {new Date(r.coming.at * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.</p>
        )}
        {r.stage === 'accepted' && <p className="mt-3 rounded-xl bg-p3/10 p-3 text-sm text-p3">{r.technician || 'Maintenance'} from maintenance has your request.</p>}
        {r.resolution && ['done', 'closed'].includes(r.status) && <p className="mt-3 rounded-xl bg-ok/10 p-3 text-sm text-ok">Fixed {date(r.done_on)}: {r.resolution}</p>}
        {r.files.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {r.files.map((f) => <FileLink key={f.id} path={`/repairs/files/${f.id}`} className={`${PLAIN} max-w-[14rem] text-xs`}><Paperclip size={13} /> <span className="truncate">{f.name}</span></FileLink>)}
          </div>
        )}
        {r.can_reopen && (
          <button disabled={busy} onClick={() => { const why = prompt('What is still wrong?'); if (why !== null) act(() => api.post(`/portal/repairs/${id}/reopen`, { why })); }} className={`${PLAIN} mt-4`}><RotateCcw size={15} /> Not fixed? Reopen it</button>
        )}
      </div>

      <div className={CARD}>
        <p className="mb-3 font-medium">Updates and messages</p>
        <ol className="space-y-3">
          {r.history.map((e) => (
            e.from === 'update'
              ? <li key={e.id} className="flex items-center gap-2 text-xs text-mute"><CheckCircle2 size={14} className="shrink-0 text-p1" /> {e.text} · {when(e.at)}</li>
              : (
                <li key={e.id} className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${e.from === 'you' ? 'ml-auto bg-p1/12' : 'border border-stroke bg-surface-2'}`}>
                  <p className="whitespace-pre-wrap">{e.text}</p>
                  <p className="mt-1 text-[11px] text-mute">{e.from === 'you' ? 'You' : 'Leasing office'} · {when(e.at)}</p>
                </li>
              )
          ))}
        </ol>
        {r.can_message && (
          <form onSubmit={send} className="mt-4 space-y-2">
            <TalkBox rows={2} value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={1000} placeholder="Write to the office about this repair" className={`${BOX} resize-none`} />
            <div className="flex flex-wrap items-center gap-2">
              {r.status !== 'closed' && (
                <label className={`${PLAIN} cursor-pointer`}><Paperclip size={14} /> {files.length ? `${files.length} file${files.length > 1 ? 's' : ''}` : 'Photo or video'}
                  <input type="file" multiple accept="image/*,video/*" className="hidden" onChange={(e) => { const f = pickFiles(e.target.files, setErr); if (f) setFiles(f); e.target.value = ''; }} />
                </label>
              )}
              <button disabled={busy || (!msg.trim() && !files.length)} className={`${PRIMARY} ml-auto`}><Send size={15} /> Send</button>
            </div>
          </form>
        )}
        <div className="mt-2"><ErrorLine error={err} /></div>
      </div>
    </div>
  );
}

export function Repairs() {
  const [d, error, load] = useLoad('/portal/repairs');
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  if (adding) return <NewRepair kinds={d?.kinds || []} onCancel={() => setAdding(false)} onDone={(r) => { setAdding(false); setOpen(r.id); load(); }} />;
  if (open) return <RepairView id={open} onBack={() => { setOpen(null); load(); }} />;
  if (!d) return error ? <ErrorLine error={error} /> : <Spinner />;
  const live = d.repairs.filter((r) => ['open', 'assigned', 'in_progress'].includes(r.status));
  const past = d.repairs.filter((r) => !live.includes(r));
  const Row = ({ r }) => (
    <button onClick={() => setOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-mute/5">
      <Wrench size={17} className="shrink-0 text-p1" />
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.category || 'Repair'} · {r.detail.split('\n')[0]}</span><span className="text-xs text-mute">{r.ref} · {date(r.reported_on)}</span></span>
      <StatusPill r={r} />
    </button>
  );
  return (
    <div className="space-y-4">
      <Title action={<button onClick={() => setAdding(true)} className={PRIMARY}><Plus size={16} /> Report a repair</button>}>Repairs</Title>
      <div className={`${CARD} p-0 sm:p-0`}>
        <p className="border-b border-stroke px-4 py-2.5 text-sm font-medium">Open</p>
        {live.length === 0 ? <p className="px-4 py-4 text-sm text-mute">Nothing open.</p> : <div className="divide-y divide-stroke/70">{live.map((r) => <Row key={r.id} r={r} />)}</div>}
      </div>
      {past.length > 0 && (
        <div className={`${CARD} p-0 sm:p-0`}>
          <p className="border-b border-stroke px-4 py-2.5 text-sm font-medium">Earlier</p>
          <div className="divide-y divide-stroke/70">{past.map((r) => <Row key={r.id} r={r} />)}</div>
        </div>
      )}
    </div>
  );
}

// ---------- documents ----------

export function Documents() {
  const [d, error] = useLoad('/portal/documents');
  if (!d) return error ? <ErrorLine error={error} /> : <Spinner />;
  return (
    <div className="space-y-4">
      <Title>Documents</Title>
      {d.signing && (
        <a href={d.signing.link} className="flex items-center gap-3 rounded-2xl border border-p1/40 bg-p1/10 p-4">
          <FileSignature size={22} className="shrink-0 text-p1" /><span className="flex-1"><b>A lease is waiting for your signature.</b></span><ChevronRight size={18} className="text-p1" />
        </a>
      )}
      <div className={`${CARD} p-0 sm:p-0`}>
        {d.documents.length === 0 ? <p className="p-4 text-sm text-mute">The office has not shared any documents with you yet. Your signed lease appears here once it is signed.</p> : (
          <ul className="divide-y divide-stroke/70">
            {d.documents.map((x) => (
              <li key={x.id} className="flex items-center gap-3 px-4 py-3">
                <FileText size={18} className="shrink-0 text-p1" />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{x.title}</span><span className="text-xs text-mute">{x.lease} · {when(x.created_at)}</span></span>
                <FileLink path={`/documents/${x.id}`} className={`${LINK} text-sm`}>View</FileLink>
                <FileLink path={`/documents/${x.id}?download=1`} here aria-label={`Download ${x.title}`} className="grid size-9 place-items-center rounded-full text-mute hover:bg-mute/10"><Download size={16} /></FileLink>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- messages (requests to the office) ----------

const KIND = { question: 'Question', renewal: 'Lease renewal', move_out: 'Notice to vacate' };
const REQ_TONE = { open: 'bg-warn/15 text-warn', answered: 'bg-ok/15 text-ok', closed: 'bg-mute/10 text-mute' };

function NewRequest({ onDone, onCancel }) {
  const [kind, setKind] = useState('question');
  const [v, setV] = useState({ subject: '', message: '', move_out_date: '', confirm: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { onDone(await api.post('/portal/requests', { kind, ...v })); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={send} className="space-y-4">
      <button type="button" onClick={onCancel} className="flex items-center gap-1.5 text-sm text-mute"><ArrowLeft size={16} /> Messages</button>
      <Title>New message</Title>
      <div className={`${CARD} space-y-4`}>
        <div className="grid gap-2 sm:grid-cols-3">
          {[['question', 'A question', 'Anything for the office'], ['renewal', 'Renew my lease', 'Ask about staying longer'], ['move_out', 'Notice to vacate', 'Tell us you are moving out']].map(([k, l, hint]) => (
            <button type="button" key={k} onClick={() => setKind(k)} className={`rounded-xl border p-3 text-left ${kind === k ? 'border-p1 bg-p1/10' : 'border-stroke bg-surface-2'}`}>
              <span className="block text-sm font-medium">{l}</span><span className="text-xs text-mute">{hint}</span>
            </button>
          ))}
        </div>
        {kind === 'question' && <label className="block"><span className="mb-1.5 block text-sm">Subject</span><input value={v.subject} onChange={set('subject')} maxLength={150} className={BOX} /></label>}
        {kind === 'move_out' && (
          <>
            <label className="block max-w-xs"><span className="mb-1.5 block text-sm">The day you will move out</span><DateField value={v.move_out_date} onChange={set('move_out_date')} className={BOX} /></label>
            <p className="rounded-xl bg-warn/10 p-3 text-sm">Your lease says how much notice is needed. The office will confirm your move-out date and the move-out inspection.</p>
          </>
        )}
        <label className="block"><span className="mb-1.5 block text-sm">{kind === 'question' ? 'Message' : 'Anything to add (optional)'}</span>
          <TalkBox rows={5} value={v.message} onChange={set('message')} maxLength={4000} className={`${BOX} resize-none`} /></label>
        {kind === 'move_out' && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-stroke bg-surface-2 p-3 text-sm">
            <input type="checkbox" checked={v.confirm} onChange={set('confirm')} className="mt-0.5 size-4 accent-p1" />
            <span>I am giving notice that I will move out on the date above.</span>
          </label>
        )}
        <ErrorLine error={error} />
        <button disabled={busy} className={PRIMARY}>{busy ? <Loader2 size={16} className="animate-spin" /> : <><Send size={16} /> Send</>}</button>
      </div>
    </form>
  );
}

function RequestView({ id, onBack }) {
  const [r, error, , setR] = useLoad(`/portal/requests/${id}`, [id]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!r) return error ? <ErrorLine error={error} /> : <Spinner />;
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { setR(await api.post(`/portal/requests/${id}/messages`, { message: msg })); setMsg(''); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-mute"><ArrowLeft size={16} /> Messages</button>
      <div className={CARD}>
        <div className="flex flex-wrap items-center gap-2"><p dir="auto" className="flex-1 text-lg font-medium">{r.subject}</p><span className={`rounded-full px-2 py-0.5 text-[11px] ${REQ_TONE[r.status]}`}>{r.status_name}</span></div>
        <p className="text-xs text-mute">{r.kind_name}{r.move_out_date ? ` · moving out ${date(r.move_out_date)}` : ''}</p>
      </div>
      <div className="space-y-2">
        {r.messages.map((m) => (
          <div key={m.id} className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${m.from_tenant ? 'ml-auto bg-p1/12' : 'border border-stroke bg-surface-2'}`}>
            <p className="whitespace-pre-wrap">{m.body}</p>
            <p className="mt-1 text-[11px] text-mute">{m.from_tenant ? 'You' : m.by} · {when(m.created_at)}</p>
          </div>
        ))}
      </div>
      <form onSubmit={send} className="space-y-2">
        <TalkBox rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={4000} placeholder="Write a reply" className={`${BOX} resize-none`} />
        <ErrorLine error={err} />
        <div className="flex justify-end"><button disabled={busy || !msg.trim()} className={PRIMARY}><Send size={15} /> Send</button></div>
      </form>
    </div>
  );
}

export function Messages() {
  const [rows, error, load] = useLoad('/portal/requests');
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const [office, setOffice] = useState(null);
  useEffect(() => { api.get('/portal/home').then((h) => setOffice(h.office)).catch(() => {}); }, []);
  if (adding) return <NewRequest onCancel={() => setAdding(false)} onDone={(r) => { setAdding(false); setOpen(r.id); load(); }} />;
  if (open) return <RequestView id={open} onBack={() => { setOpen(null); load(); }} />;
  if (!rows) return error ? <ErrorLine error={error} /> : <Spinner />;
  return (
    <div className="space-y-4">
      <Title action={<button onClick={() => setAdding(true)} className={PRIMARY}><Plus size={16} /> New message</button>}>Messages</Title>
      {office?.phone && (
        <div className={`${CARD} flex flex-wrap items-center gap-2`}>
          <p className="min-w-0 flex-1 text-sm">Need us now? <span className="text-mute">{usPhone(office.phone)}</span></p>
          <a href={`tel:${office.phone}`} className={PLAIN}><Phone size={15} /> Call</a>
          <a href={`sms:${office.phone}`} className={PLAIN}><Smartphone size={15} /> Text</a>
        </div>
      )}
      <p className="text-sm text-mute">Questions, lease renewals and notices to vacate. For something broken, use <b>Repairs</b>.</p>
      <div className={`${CARD} p-0 sm:p-0`}>
        {rows.length === 0 ? <p className="p-4 text-sm text-mute">No messages yet.</p> : (
          <ul className="divide-y divide-stroke/70">
            {rows.map((r) => (
              <li key={r.id}>
                <button onClick={() => setOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-mute/5">
                  {r.tenant_unread ? <Bell size={16} className="shrink-0 text-p1" /> : <MessageSquare size={16} className="shrink-0 text-mute" />}
                  <span className="min-w-0 flex-1"><span dir="auto" className={`block truncate ${r.tenant_unread ? 'font-semibold' : 'font-medium'}`}>{r.subject}</span><span className="text-xs text-mute">{KIND[r.kind]} · {when(r.updated_at)}{r.tenant_unread ? ' · new reply' : ''}</span></span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${REQ_TONE[r.status]}`}>{r.status_name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- account ----------

/** Their account deleted by themselves, with their password if they have one (server/portal.js, deleteAccount). The app stores ask for it to be here. */
function DeleteAccount({ onGone, hasPassword }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.post('/portal/auth/delete', hasPassword ? { password } : { sure: true }); onGone(); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={go} className={`${CARD} space-y-3`}>
      <p className="flex items-center gap-2 font-medium"><Trash2 size={17} className="text-bad" /> Delete my account</p>
      <p className="text-sm">This deletes your sign-in, your settings and the notifications on your phone, at once and for good. It does not end your lease, and rent is still due.</p>
      <p className="text-sm text-mute">The office keeps your lease, payments and repairs as its records, for as long as it needs them or the law says so. It is told to delete the rest.</p>
      <p className="text-sm"><a href="/delete-account.html" target="_blank" rel="noreferrer" className="text-p3 underline">What is deleted and what is kept</a></p>
      {!open ? <button type="button" onClick={() => setOpen(true)} className={`${PLAIN} text-bad`}>Delete my account</button> : (
        <>
          {hasPassword && <label className="block max-w-md"><span className="mb-1.5 block text-sm">Type your password to delete it</span>
            <input type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} className={BOX} /></label>}
          <ErrorLine error={error} />
          <div className="flex flex-wrap gap-2">
            <button disabled={busy || (hasPassword && !password)} className="inline-flex items-center justify-center gap-1.5 rounded-full border border-bad bg-bad px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60">{busy ? <Loader2 size={16} className="animate-spin" /> : 'Yes, delete my account'}</button>
            <button type="button" onClick={() => { setOpen(false); setPassword(''); setError(''); }} className={PLAIN}>Keep my account</button>
          </div>
        </>
      )}
    </form>
  );
}

export function Account({ onOut, onGone }) {
  const [p, error, , setP] = useLoad('/portal/profile');
  const [v, setV] = useState(null);
  const [ins, setIns] = useState(null);
  const [file, setFile] = useState(null);
  const [pw, setPw] = useState({ current: '', password: '' });
  const [note, setNote] = useState({});
  const [busy, setBusy] = useState('');
  useEffect(() => {
    if (!p) return;
    setV({ phone: p.phone || '', email: p.email || '', texts_ok: p.texts_ok });
    setIns({ provider: p.insurance?.provider || '', policy_no: p.insurance?.policy_no || '', liability: p.insurance?.liability ?? '', expires_on: p.insurance?.expires_on || '' });
  }, [p]);
  if (!p || !v || !ins) return error ? <ErrorLine error={error} /> : <Spinner />;
  const run = async (key, fn, ok) => {
    setBusy(key); setNote({});
    try { await fn(); setNote({ [key]: ['ok', ok] }); } catch (e) { setNote({ [key]: ['bad', e.message] }); }
    setBusy('');
  };
  const Note = ({ k }) => (note[k] ? <p className={`text-sm ${note[k][0] === 'ok' ? 'text-ok' : 'text-bad'}`}>{note[k][1]}</p> : null);
  const lease = p.leases[0];
  return (
    <div className="space-y-4">
      <Title>Account</Title>
      <div className={CARD}>
        <p className="text-lg font-medium">{p.name}</p>
        <p className="text-sm text-mute">{p.has_password && p.login ? `You sign in with ${p.login}, or with your phone number and a code` : 'You sign in with your phone number and a code we text you'}</p>
        {lease && (
          <dl className="mt-3 grid gap-y-1.5 text-sm sm:grid-cols-2">
            <dt className="text-mute">Unit</dt><dd>Unit {lease.unit_no}, {lease.building}</dd>
            <dt className="text-mute">Lease</dt><dd>{date(lease.start_date)} to {date(lease.end_date)} ({lease.ref})</dd>
            <dt className="text-mute">{lease.rent_period === 'week' ? 'Weekly rent' : 'Monthly rent'}</dt><dd>{money(lease.rent)}</dd>
            {lease.deposit != null && <><dt className="text-mute">Security deposit</dt><dd>{money(lease.deposit)}</dd></>}
          </dl>
        )}
      </div>

      <GetApp always />
      <Notices always />

      <div className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><Palette size={17} className="text-p1" /> Your colors</p>
        <div className="max-w-md"><ColorPicker /></div>
      </div>
      <div className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><Languages size={17} className="text-p1" /> Language</p>
        <div className="max-w-md"><LanguagePicker signedIn /></div>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); run('profile', async () => setP(await api.put('/portal/profile', v)), 'Saved.'); }} className={`${CARD} space-y-3`}>
        <p className="font-medium">Contact details</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm">Mobile phone</span><input type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} maxLength={40} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Email for the office</span><input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} maxLength={200} className={BOX} /></label>
        </div>
        <p className="text-sm text-mute">Your sign-in code goes to this phone, so keep the number right.</p>
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input type="checkbox" checked={v.texts_ok} onChange={(e) => setV({ ...v, texts_ok: e.target.checked })} className="mt-0.5 size-4 accent-p1" />
          <span>Send me text messages: payment reminders, repair updates and notices. Message and data rates may apply. You can also reply STOP to any text.</span>
        </label>
        {p.texts_stopped && <p className="text-sm text-mute">Texts to your number are stopped. Reply START to one of our texts, or ask the office, to get them again.</p>}
        <p className="text-sm"><a href={`${privacyOf(myPlace())}#texts`} target="_blank" rel="noreferrer" className="text-p3 underline">Privacy policy and text message terms</a></p>
        <Note k="profile" />
        <button disabled={busy === 'profile'} className={PRIMARY}>Save</button>
      </form>

      <form onSubmit={(e) => {
        e.preventDefault();
        run('insurance', async () => {
          const form = new FormData();
          for (const [k, val] of Object.entries(ins)) form.append(k, String(val ?? ''));
          if (file) form.append('file', file);
          const i = await api.upload('/portal/insurance', form);
          setP({ ...p, insurance: i }); setFile(null);
        }, 'Saved. The office can see it.');
      }} className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><ShieldCheck size={17} className="text-p1" /> Renters insurance</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm">Insurance company</span><input value={ins.provider} onChange={(e) => setIns({ ...ins, provider: e.target.value })} maxLength={120} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Policy number</span><input value={ins.policy_no} onChange={(e) => setIns({ ...ins, policy_no: e.target.value })} maxLength={80} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Liability coverage ($)</span><input inputMode="decimal" value={ins.liability} onChange={(e) => setIns({ ...ins, liability: e.target.value })} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">Policy ends</span><DateField value={ins.expires_on} onChange={(e) => setIns({ ...ins, expires_on: e.target.value })} className={BOX} /></label>
        </div>
        <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stroke bg-surface-2 px-3.5 py-2.5 text-sm text-mute">
          <Paperclip size={15} /> {file ? file.name : p.insurance?.has_file ? `Replace ${p.insurance.file_name}` : 'Attach the policy (PDF or photo)'}
          <input type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </label>
        {p.insurance?.has_file && <FileLink path="/insurance/file" className={`${LINK} text-sm`}>Open the policy on file</FileLink>}
        <Note k="insurance" />
        <button disabled={busy === 'insurance'} className={PRIMARY}>Save insurance</button>
      </form>

      {p.has_password && <form onSubmit={(e) => { e.preventDefault(); run('password', async () => { await api.post('/portal/auth/password', pw); setPw({ current: '', password: '' }); }, 'Password changed.'); }} className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><KeyRound size={17} className="text-p1" /> Change password</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm">Current password</span><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">New password (8 or more characters)</span><input type="password" autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} className={BOX} /></label>
        </div>
        <Note k="password" />
        <button disabled={busy === 'password'} className={PLAIN}>Change password</button>
      </form>}

      {!p.has_password && <form onSubmit={(e) => { e.preventDefault(); run('password', async () => { await api.post('/portal/auth/email', { email: pw.email ?? p.email, password: pw.password }); setP({ ...p, has_password: true, login: pw.email ?? p.email }); setPw({ current: '', password: '' }); }, 'Saved. You can sign in with them now.'); }} className={`${CARD} space-y-3`}>
        <p className="flex items-center gap-2 font-medium"><KeyRound size={17} className="text-p1" /> Sign in with an email and a password too</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-sm">Email</span><input type="email" autoComplete="username" value={pw.email ?? p.email ?? ''} onChange={(e) => setPw({ ...pw, email: e.target.value })} required maxLength={200} className={BOX} /></label>
          <label className="block"><span className="mb-1.5 block text-sm">New password (8 or more characters)</span><input type="password" autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} required className={BOX} /></label>
        </div>
        <Note k="password" />
        <button disabled={busy === 'password'} className={PLAIN}>Save</button>
      </form>}

      <button onClick={onOut} className={`${PLAIN} w-full sm:w-auto`}><LogOut size={15} /> Sign out</button>

      <DeleteAccount onGone={onGone} hasPassword={p.has_password} />
    </div>
  );
}
