import { useCallback, useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Loader2, Download, Trash2, ChevronRight, CheckCircle2, AlertTriangle, ArrowLeft } from 'lucide-react';
import { api } from '../lib/api';
import { rehypeMarkRows, markdownComponents } from '../lib/markRows';
import Page from './Page';

// Settings → Staff audit, the master's alone (server/staffAudit.js): who is doing what in
// saifsys, what saifsys gave them to do, what is late, and how they answer their email.
// The mailboxes typed here are for the audit only; Reem counts and lists subjects from them
// and never opens the text of an email.

const field = 'w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60';
const primary = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-50';
const quiet = 'flex items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt disabled:opacity-40';

const PERIODS = [[7, '7 days'], [30, '30 days'], [90, '90 days']];
const when = (s) => (s ? new Date(s * 1000).toLocaleString([], { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

const Card = ({ title, hint, children }) => (
  <section className="space-y-3 rounded-3xl border border-stroke bg-white/[0.03] p-4">
    <div>
      <h2 className="font-medium">{title}</h2>
      {hint && <p className="text-sm text-mute">{hint}</p>}
    </div>
    {children}
  </section>
);

function Mailboxes({ boxes, reload }) {
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState('');

  const act = async (key, fn) => {
    setBusy(key); setErr('');
    try { await fn(); await reload(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };
  const add = (e) => {
    e.preventDefault();
    act('add', async () => {
      await api.post('/staff-audit/mailboxes', form);
      setForm({ name: '', email: '', password: '' });
    });
  };

  return (
    <Card title="Mailboxes" hint="Each person's work email and password. Reem logs in to count emails and replies; it never opens or reads the text.">
      {boxes.length > 0 && (
        <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
          {boxes.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{b.name || b.email}</p>
                <p className="truncate text-xs text-mute">{b.name ? b.email : ''}</p>
              </div>
              {b.error
                ? <span className="flex items-center gap-1 text-xs text-bad" title={b.error}><AlertTriangle size={13} /> Login failed</span>
                : <span className="flex items-center gap-1 text-xs text-ok"><CheckCircle2 size={13} /> Works</span>}
              <button disabled={!!busy} onClick={() => act(`t${b.id}`, () => api.post(`/staff-audit/mailboxes/${b.id}/test`))} className={quiet}>
                {busy === `t${b.id}` && <Loader2 size={13} className="animate-spin" />} Test
              </button>
              <button disabled={!!busy} aria-label={`Remove ${b.email}`} onClick={() => { if (confirm(`Remove ${b.email} from the audit?`)) act(`d${b.id}`, () => api.del(`/staff-audit/mailboxes/${b.id}`)); }}
                className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad">
                <Trash2 size={15} />
              </button>
              {b.error && <p className="w-full text-xs text-bad">{b.error}</p>}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="grid gap-2 md:grid-cols-[1fr_1.3fr_1fr_auto]">
        <input placeholder="Name (e.g. Rona)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} />
        <input type="email" required placeholder="rona@ainalreempro.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value.trim() })} className={field} />
        <input type="password" required placeholder="Mailbox password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={field} />
        <button disabled={!!busy} className={`${primary} justify-center`}>{busy === 'add' && <Loader2 size={14} className="animate-spin" />} Add</button>
      </form>
      {err && <p className="text-sm text-bad">{err}</p>}
    </Card>
  );
}

function Report({ id, onBack, onDeleted }) {
  const [audit, setAudit] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let live = true;
    let timer;
    const load = async () => {
      try {
        const { audit: a } = await api.get(`/staff-audit/audits/${id}`);
        if (!live) return;
        setAudit(a);
        if (a.status === 'running') timer = setTimeout(load, 3000);
      } catch (e) { if (live) setErr(e.message); }
    };
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [id]);

  const remove = async () => {
    if (!confirm('Delete this audit?')) return;
    await api.del(`/staff-audit/audits/${id}`).catch(() => {});
    onDeleted();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={onBack} className={quiet}><ArrowLeft size={14} /> All audits</button>
        <div className="flex-1" />
        {audit?.status === 'done' && <a href={`/api/staff-audit/audits/${id}/pdf`} className={primary}><Download size={14} /> Download PDF</a>}
        {audit && audit.status !== 'running' && <button onClick={remove} className={quiet}><Trash2 size={14} /> Delete</button>}
      </div>
      {err && <p className="text-sm text-bad">{err}</p>}
      {!audit && !err && <Loader2 className="mx-auto animate-spin text-mute" />}
      {audit?.status === 'running' && (
        <Card title={`Audit ${dayName(audit.from)} – ${dayName(audit.to)}`}>
          <p className="flex items-center gap-2 text-sm text-mute"><Loader2 size={15} className="animate-spin" /> {audit.step || 'Working…'}</p>
          <p className="text-xs text-mute">This takes a minute or two. You can leave this page; the audit keeps going.</p>
        </Card>
      )}
      {audit?.status === 'failed' && (
        <Card title="The audit could not finish"><p className="text-sm text-bad">{audit.error}</p></Card>
      )}
      {audit?.status === 'done' && (
        <article className="md break-words rounded-3xl border border-stroke bg-white/[0.03] p-4 text-[15px] md:p-6">
          <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypeMarkRows} components={markdownComponents}>{audit.report}</Markdown>
        </article>
      )}
    </div>
  );
}

export default function StaffAudit({ onBack }) {
  const [state, setState] = useState(null);
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const reload = useCallback(async () => {
    try { setState(await api.get('/staff-audit')); } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const start = async () => {
    setBusy(true); setErr('');
    try {
      const { audit } = await api.post('/staff-audit/audits', { days });
      setOpen(audit.id);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Page title="Staff audit" onBack={open ? () => { setOpen(null); reload(); } : onBack}>
      {open ? (
        <Report id={open} onBack={() => { setOpen(null); reload(); }} onDeleted={() => { setOpen(null); reload(); }} />
      ) : !state ? (
        err ? <p className="text-sm text-bad">{err}</p> : <Loader2 className="mx-auto animate-spin text-mute" />
      ) : (
        <div className="space-y-4">
          <Card title="Run an audit" hint="Reads saifsys (what each person did, what they own, what is late) and the mailboxes below. Attendance is not included.">
            <div className="flex flex-wrap items-center gap-2">
              <div role="radiogroup" aria-label="Period" className="flex rounded-full border border-stroke p-1">
                {PERIODS.map(([d, label]) => (
                  <button key={d} role="radio" aria-checked={days === d} onClick={() => setDays(d)}
                    className={`rounded-full px-4 py-1.5 text-sm ${days === d ? 'bg-white/10 text-txt' : 'text-mute hover:text-txt'}`}>{label}</button>
                ))}
              </div>
              <button disabled={busy} onClick={start} className={primary}>{busy && <Loader2 size={14} className="animate-spin" />} Run audit</button>
            </div>
            {err && <p className="text-sm text-bad">{err}</p>}
          </Card>

          <Mailboxes boxes={state.mailboxes} reload={reload} />

          <Card title="Past audits">
            {state.audits.length === 0 ? <p className="text-sm text-mute">None yet.</p> : (
              <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
                {state.audits.map((a) => (
                  <li key={a.id}>
                    <button onClick={() => setOpen(a.id)} className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-white/[0.04]">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">{dayName(a.from)} – {dayName(a.to)}</p>
                        <p className="text-xs text-mute">Run {when(a.createdAt)}</p>
                      </div>
                      {a.status === 'running' && <span className="flex items-center gap-1 text-xs text-mute"><Loader2 size={12} className="animate-spin" /> Running</span>}
                      {a.status === 'failed' && <span className="text-xs text-bad">Failed</span>}
                      <ChevronRight size={16} className="text-mute" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}
