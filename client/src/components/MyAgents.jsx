import { useCallback, useEffect, useState } from 'react';
import { Loader2, Bot, Play, Pause, Trash2, Clock, ChevronRight, ChevronDown, AlertTriangle, Mail, BellRing, NotebookPen, ListTodo, FileSignature, Pencil, Check, X, MessageSquare } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import DraftCard from './DraftCard';
import { ModeSwitch } from './MyAgentCard';

// My agents: a person's own proactive agents (server/myAgents.js). The list shows each one with
// what it is doing; tapping one opens its desk: what needs you, its job and rules, its notebook,
// what it did, and what it cost this month. Agents are made and changed in chat; the desk can
// edit, pause and run them.

const fmt = (secs) => (secs ? new Date(secs * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const STATE = {
  working: ['bg-ok', 'Working'],
  waiting: ['bg-warn', 'Waiting for you'],
  flagged: ['bg-bad', 'Flagged something'],
  paused: ['bg-white/30', 'Paused'],
  idle: ['bg-white/30', 'Not run yet'],
};
const Dot = ({ state }) => <span className={`inline-block size-2.5 shrink-0 rounded-full ${(STATE[state] || STATE.idle)[0]}`} title={(STATE[state] || STATE.idle)[1]} />;

const Switch = ({ on, onChange, label, busy }) => (
  <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} disabled={busy}
    className="flex w-full items-center gap-3 rounded-2xl border border-stroke px-4 py-2.5 text-left text-sm disabled:opacity-60">
    <span className="flex-1">{label}</span>
    <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-p1' : 'bg-white/15'}`}>
      <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
    </span>
  </button>
);

const Section = ({ title, children, action }) => (
  <section className="glass rounded-2xl p-4">
    <div className="mb-2.5 flex items-center gap-2"><h2 className="flex-1 text-sm font-medium">{title}</h2>{action}</div>
    {children}
  </section>
);

export default function MyAgentsPage({ focus = null, onBack, onOpenChat }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(focus);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get('/my-agents').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  if (open) return <Desk id={open} onBack={() => { setOpen(null); load(); }} />;

  const startOfficer = async () => {
    setBusy(true);
    try { const a = await api.post('/my-agents/renewal-officer'); setOpen(a.id); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const setOn = async (on) => {
    setBusy(true);
    try { await api.put('/my-agents/settings', { enabled: on }); await load(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const hasRenewals = data?.modules?.includes('renewals');
  const hasOfficer = data?.agents?.some((a) => a.name === 'Renewal Officer');

  return (
    <Page title="My agents" onBack={onBack}>
      {error && <p className="mb-3 flex items-center gap-1.5 text-sm text-bad"><AlertTriangle size={15} /> {error}</p>}
      {!data ? <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div> : (
        <div className="space-y-4">
          {data.master && <Switch on={data.enabled} busy={busy} onChange={setOn} label="Everyone's agents are working (off stops them all at once)" />}
          {!data.enabled && !data.master && <p className="text-sm text-warn">Agents are switched off for now by the master.</p>}

          {data.agents.length === 0 ? (
            <div className="glass rounded-2xl p-5 text-sm">
              <p className="text-base font-medium">Agents that work for you, day and night</p>
              <p className="mt-2 text-mute">Give an agent a job and rules: any time, any repeat, or when something happens. It keeps a notebook, does the work, and buzzes you only when something needs you. Emails it writes wait for your OK unless you say it may send.</p>
              <p className="mt-3 text-mute">Make one in chat, in your own words:</p>
              <p className="mt-1 rounded-xl bg-white/[0.05] px-3 py-2 font-mono text-xs">Create an agent called Renewal Officer</p>
            </div>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {data.agents.map((a) => (
                <li key={a.id}>
                  <button onClick={() => setOpen(a.id)} className="flex h-full w-full flex-col gap-2 rounded-2xl border border-stroke bg-white/[0.04] p-4 text-left transition hover:bg-white/[0.07]">
                    <div className="flex w-full items-center gap-2">
                      <Dot state={a.state} />
                      <p className="flex-1 truncate font-medium">{a.name}</p>
                      <ChevronRight size={16} className="text-mute" />
                    </div>
                    <p className="line-clamp-2 text-sm text-mute">{a.doing || a.last_run?.headline || a.job}</p>
                    <div className="mt-auto flex w-full justify-between gap-2 border-t border-stroke pt-2 text-xs text-mute">
                      <span>{a.paused ? 'Paused' : a.next_at ? `Next: ${fmt(a.next_at)}` : a.rules.length ? 'Waits for something to happen' : 'No rules yet'}</span>
                      <span className={a.cost >= a.budget_usd ? 'text-bad' : ''}>${a.cost.toFixed(2)} / ${a.budget_usd}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            {hasRenewals && !hasOfficer && (
              <button onClick={startOfficer} disabled={busy}
                className="flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-60">
                {busy ? <Loader2 size={15} className="animate-spin" /> : <FileSignature size={15} />} Start a Renewal Officer
              </button>
            )}
            {onOpenChat && (
              <button onClick={() => onOpenChat('Create an agent called ')} className="flex items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt">
                <MessageSquare size={15} /> Make one in chat
              </button>
            )}
          </div>
        </div>
      )}
    </Page>
  );
}

const ACTION = {
  email: [Mail, (a) => `Email to ${(a.to || []).join(', ')}: "${a.subject}" (${a.status === 'sent' ? 'sent' : 'waits for your OK'})`],
  buzz: [BellRing, (a) => `Buzzed you: ${a.text}`],
  note: [NotebookPen, (a) => `Notebook: ${a.title || a.key}`],
  todo: [ListTodo, (a) => `To-do: ${a.text}`],
  summary: [FileSignature, (a) => `Summary on renewal #${a.renewal_id}${a.needs_you ? ' (needs you)' : ''}`],
};

function Run({ r }) {
  const [more, setMore] = useState(false);
  const has = (r.findings?.length || 0) + (r.actions?.length || 0) > 0;
  return (
    <li className="border-t border-stroke/60 py-2.5 first:border-0 first:pt-0">
      <button onClick={() => setMore(!more)} disabled={!has} className="flex w-full items-start gap-2 text-left">
        <span className="w-24 shrink-0 text-xs text-mute">{fmt(r.ran_at)}</span>
        <span className="flex-1 text-sm">
          {r.error ? <span className="text-bad">Failed: {r.error}</span> : <span className={r.nothing_new ? 'text-mute' : ''}>{r.headline || 'Nothing new'}</span>}
          <span className="block text-xs text-mute">{r.trigger}</span>
        </span>
        {has && (more ? <ChevronDown size={15} className="text-mute" /> : <ChevronRight size={15} className="text-mute" />)}
      </button>
      {more && (
        <div className="mt-2 space-y-1.5 pl-26 text-sm">
          {r.findings.map((f, i) => (
            <p key={i} className={f.level === 'urgent' ? 'text-bad' : ''}><span className="font-medium">{f.title}</span>{f.detail ? ` — ${f.detail}` : ''}</p>
          ))}
          {r.actions.map((a, i) => {
            const [I, words] = ACTION[a.type] || [Bot, () => a.type];
            return <p key={i} className="flex items-start gap-1.5 text-xs text-mute"><I size={13} className="mt-0.5 shrink-0" /> {words(a)}</p>;
          })}
        </div>
      )}
    </li>
  );
}

function Desk({ id, onBack }) {
  const [a, setA] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [uses, setUses] = useState([]);
  const [openNote, setOpenNote] = useState(null);

  const load = useCallback(() => api.get(`/my-agents/${id}`).then(setA).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
    api.get('/my-agents').then((d) => setUses(d.uses)).catch(() => {});
    const t = setInterval(load, 20_000); // a run started here, or by its rules, shows up by itself
    return () => clearInterval(t);
  }, [load]);

  const act = async (what, fn) => {
    setBusy(what);
    setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); }
    setBusy(null);
  };
  const patch = (body) => act('patch', () => api.patch(`/my-agents/${id}`, body));
  const runNow = (ruleId) => act(`run${ruleId || ''}`, async () => {
    await api.post(`/my-agents/${id}/run`, ruleId ? { rule_id: ruleId } : {});
    setError('');
  });
  const remove = () => {
    if (!window.confirm(`Delete ${a.name}, its rules and its notebook?`)) return;
    act('delete', async () => { await api.del(`/my-agents/${id}`); onBack(); });
  };

  if (!a) return <Page title="Agent" onBack={onBack}>{error ? <p className="text-sm text-bad">{error}</p> : <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div>}</Page>;

  const waiting = a.drafts.filter((d) => d.status === 'pending');
  const lastUrgent = a.runs.find((r) => !r.error)?.findings?.filter((f) => f.level === 'urgent') || [];
  const head = (
    <div className="flex items-center gap-2">
      <button onClick={() => runNow()} disabled={!!busy || a.paused} title="Work now"
        className="flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-3.5 py-1.5 text-sm font-medium text-white shadow-lg shadow-p1/25 disabled:opacity-60">
        {busy === 'run' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Work now
      </button>
    </div>
  );

  return (
    <Page title={a.name} onBack={onBack} action={head}>
      <div className="space-y-4">
        {error && <p className="flex items-center gap-1.5 text-sm text-bad"><AlertTriangle size={15} /> {error}</p>}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="flex items-center gap-2"><Dot state={a.state} /> {(STATE[a.state] || STATE.idle)[1]}</span>
          {a.doing && <span className="text-mute">· {a.doing}</span>}
          <span className={`ml-auto text-xs ${a.cost >= a.budget_usd ? 'text-bad' : 'text-mute'}`}>This month ${a.cost.toFixed(2)} of ${a.budget_usd}</span>
        </div>
        <Switch on={!a.paused} busy={busy === 'patch'} onChange={(on) => patch({ paused: !on })} label={a.paused ? 'Paused: it does nothing until you switch it on' : 'Working: it follows its rules'} />

        {(waiting.length > 0 || lastUrgent.length > 0) && (
          <Section title="Needs you">
            <div className="space-y-3">
              {lastUrgent.map((f, i) => <p key={i} className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> <span><span className="font-medium">{f.title}</span>{f.detail ? ` — ${f.detail}` : ''}</span></p>)}
              {waiting.map((d) => <DraftCard key={d.id} draft={d} from={a.mailbox} onChanged={load} />)}
            </div>
          </Section>
        )}

        <Section title="Job" action={editing ? null : (
          <button onClick={() => setEditing({ name: a.name, job: a.job, urgent: a.urgent, uses: a.uses, act_mode: a.act_mode, budget_usd: a.budget_usd })} className="flex items-center gap-1 text-xs text-mute hover:text-txt"><Pencil size={13} /> Edit</button>
        )}>
          {editing ? (
            <div className="space-y-2.5 text-sm">
              <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className="w-full rounded-xl border border-stroke bg-black/20 px-3 py-2 outline-none focus:border-p1/60" />
              <label className="block"><span className="text-xs text-mute">Job</span>
                <textarea value={editing.job} onChange={(e) => setEditing({ ...editing, job: e.target.value })} rows={4} className="mt-1 w-full resize-y rounded-xl border border-stroke bg-black/20 px-3 py-2 outline-none focus:border-p1/60" /></label>
              <label className="block"><span className="text-xs text-mute">Urgent for you</span>
                <textarea value={editing.urgent} onChange={(e) => setEditing({ ...editing, urgent: e.target.value })} rows={2} className="mt-1 w-full resize-y rounded-xl border border-stroke bg-black/20 px-3 py-2 outline-none focus:border-p1/60" /></label>
              <div className="flex flex-wrap gap-1.5">
                {uses.map((u) => {
                  const on = editing.uses.includes(u.key);
                  return <button key={u.key} onClick={() => setEditing({ ...editing, uses: on ? editing.uses.filter((x) => x !== u.key) : [...editing.uses, u.key] })}
                    className={`rounded-full px-2.5 py-1 text-xs ${on ? 'bg-p1/25 text-txt' : 'bg-white/[0.06] text-mute'}`}>{u.label}</button>;
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <ModeSwitch value={editing.act_mode} onChange={(m) => setEditing({ ...editing, act_mode: m })} />
                <label className="flex items-center gap-1.5 text-xs text-mute">Budget $
                  <input type="number" min={1} max={500} value={editing.budget_usd} onChange={(e) => setEditing({ ...editing, budget_usd: Number(e.target.value) })} className="w-16 rounded-lg border border-stroke bg-black/20 px-2 py-1 text-center text-txt outline-none" /> a month</label>
              </div>
              <div className="flex gap-2">
                <button onClick={async () => { await patch(editing); setEditing(null); }} disabled={!!busy} className="flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-60"><Check size={14} /> Save</button>
                <button onClick={() => setEditing(null)} className="flex items-center gap-1.5 rounded-full border border-stroke px-4 py-1.5 text-sm text-mute"><X size={14} /> Cancel</button>
              </div>
            </div>
          ) : (
            <div className="space-y-2 text-sm">
              <p className="whitespace-pre-wrap">{a.job || <span className="text-mute">No job written yet.</span>}</p>
              {a.urgent && <p><span className="text-xs text-mute">Urgent: </span>{a.urgent}</p>}
              <p className="text-xs text-mute">Uses: {a.uses.map((k) => uses.find((u) => u.key === k)?.label || k).join(', ') || 'nothing yet'} · {a.act_mode === 'auto' ? 'acts by itself' : 'prepares things for your OK'}</p>
            </div>
          )}
        </Section>

        <Section title={`Rules (${a.rules.length})`}>
          {a.rules.length === 0 ? <p className="text-sm text-mute">No rules yet. Ask Reem in chat, e.g. "{a.name}, every Sunday at 9 email me the silent tenants".</p> : (
            <ul className="space-y-2">
              {a.rules.map((r) => (
                <li key={r.id} className={`rounded-xl border border-stroke/70 p-3 ${r.paused ? 'opacity-60' : ''}`}>
                  <div className="flex items-start gap-2">
                    <Clock size={14} className="mt-0.5 shrink-0 text-p1" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-p1">{r.when_text}</p>
                      <p className="mt-0.5 text-sm">{r.what}</p>
                      <p className="mt-1 text-xs text-mute">
                        {(r.mode || a.act_mode) === 'auto' ? 'By itself' : 'For your OK'}
                        {r.paused ? ' · paused' : r.next_at ? ` · next ${fmt(r.next_at)}` : r.when.type === 'event' ? ' · watching' : ' · done'}
                        {r.last_at ? ` · last ${fmt(r.last_at)}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button onClick={() => runNow(r.id)} disabled={!!busy || a.paused} title="Run this rule now" className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt disabled:opacity-50">
                        {busy === `run${r.id}` ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}</button>
                      <button onClick={() => act('rule', () => api.patch(`/my-agents/${id}/rules/${r.id}`, { paused: !r.paused }))} title={r.paused ? 'Start again' : 'Pause'} className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
                        {r.paused ? <Play size={14} /> : <Pause size={14} />}</button>
                      <button onClick={() => window.confirm('Remove this rule?') && act('rule', () => api.del(`/my-agents/${id}/rules/${r.id}`))} title="Remove" className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><Trash2 size={14} /></button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="What it did">
          {a.runs.length === 0 ? <p className="text-sm text-mute">Nothing yet. Tap Work now, or wait for its first rule.</p> : <ul>{a.runs.map((r) => <Run key={r.id} r={r} />)}</ul>}
        </Section>

        <Section title={`Notebook (${a.notes.length})`}>
          {a.notes.length === 0 ? <p className="text-sm text-mute">Empty. It writes a page for each thing it handles.</p> : (
            <ul className="space-y-1">
              {a.notes.map((n) => (
                <li key={n.id} className="rounded-xl hover:bg-white/[0.03]">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <button onClick={() => setOpenNote(openNote === n.id ? null : n.id)} className="flex flex-1 items-center gap-2 text-left text-sm">
                      {openNote === n.id ? <ChevronDown size={14} className="text-mute" /> : <ChevronRight size={14} className="text-mute" />}
                      <span className="flex-1 truncate">{n.title}</span>
                      <span className="text-xs text-mute">{fmt(n.updated_at)}</span>
                    </button>
                    <button onClick={() => window.confirm('Remove this page?') && act('note', () => api.del(`/my-agents/${id}/notes/${n.id}`))} title="Remove" className="text-mute hover:text-bad"><Trash2 size={13} /></button>
                  </div>
                  {openNote === n.id && <p className="whitespace-pre-wrap px-8 pb-2 text-sm text-mute">{n.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {a.drafts.filter((d) => d.status !== 'pending').length > 0 && (
          <Section title="Emails, last two days">
            <div className="space-y-3">{a.drafts.filter((d) => d.status !== 'pending').map((d) => <DraftCard key={d.id} draft={d} from={a.mailbox} onChanged={load} />)}</div>
          </Section>
        )}

        <button onClick={remove} disabled={!!busy} className="flex items-center gap-1.5 text-sm text-mute hover:text-bad"><Trash2 size={14} /> Delete this agent</button>
      </div>
    </Page>
  );
}
