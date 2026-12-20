import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Loader2, AlertTriangle, Plus, Check, ChevronRight, ChevronDown, ChevronUp, Mail, Paperclip, Trash2, Sparkles, Hourglass, CalendarDays, Flag, Send, X, RotateCcw, Lock, Copy, MessagesSquare, SquarePen, Pencil, FileText,
} from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import Sheet from './Sheet';
import PasswordField from './PasswordField';
import Composer from './Composer';
import WorkflowChat from './WorkflowChat';

// Workflows: a person's own goals, each with steps, followed until it is finished
// (server/workflows.js). The list shows how far each one is; tapping one opens its steps, which
// can be ticked in any order. Like a project in Claude, each holds as many chats as they like
// (WorkflowChat), which share its steps, memory and files. Only they see it.

const when = (secs) => new Date(secs * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const dubaiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const daysLeft = (d) => Math.round((Date.parse(d) - Date.parse(dubaiToday())) / 86400_000);
const leftText = (d) => {
  const n = daysLeft(d);
  return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `${n} days left` : `${-n} day${n === -1 ? '' : 's'} late`;
};
const tone = (d) => (daysLeft(d) < 0 ? 'text-bad' : daysLeft(d) <= 3 ? 'text-warn' : 'text-mute');

const FIELD = 'w-full rounded-2xl border border-stroke bg-white/5 px-3.5 py-2.5 text-sm outline-none focus:border-p1/60';
const MAIN = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-60';
const QUIET = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt disabled:opacity-60';
const Spin = ({ size = 15 }) => <Loader2 size={size} className="animate-spin" />;
const Wrong = ({ text }) => (text ? <p role="alert" className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {text}</p> : null);
const Label = ({ text, children }) => <label className="block"><span className="mb-1 block text-xs text-mute">{text}</span>{children}</label>;

const Bar = ({ done, steps }) => (
  <div className="h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={steps}>
    <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${steps ? (done / steps) * 100 : 0}%` }} />
  </div>
);

export default function WorkflowsPage({ focus = null, voiceEnabled, onBack }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(focus);
  const [making, setMaking] = useState(false);
  const [warning, setWarning] = useState('');
  const [starting, setStarting] = useState(false);
  const [again, setAgain] = useState(null); // a goal that did not go through, put back into the box

  const load = useCallback(() => api.get('/workflows').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const made = (w) => { setMaking(false); setWarning(w.warning || ''); setOpen(w.id); };
  const start = async (goal) => {
    setStarting(true); setError('');
    try { made(await api.post('/workflows', { goal, suggest: true })); } catch (e) { setError(e.message); setAgain({ text: goal }); }
    setStarting(false);
  };
  const setAccounts = (accounts) => setData((d) => ({ ...d, accounts }));

  if (open) {
    return <Workflow id={open} accounts={data?.accounts || []} onAccounts={setAccounts} warning={warning} voiceEnabled={voiceEnabled}
      onBack={() => { setOpen(null); setWarning(''); load(); }} />;
  }
  const going = data?.workflows.filter((w) => w.status === 'open') || [];
  const finished = data?.workflows.filter((w) => w.status === 'done') || [];

  return (
    <Page title="Workflows" onBack={onBack} footer={data && (
      <div>
        {starting && <p role="status" className="flex items-center gap-2 px-3 text-sm text-mute md:px-6"><Spin /> Thinking of the steps…</p>}
        <Composer busy={starting} voiceEnabled={voiceEnabled} attach={false} edit={again} placeholder="What do you want to finish?"
          onSend={start} onVoiceState={() => {}} onError={setError} />
      </div>
    )} action={data && <button onClick={() => setMaking(true)} className={MAIN}><Plus size={15} /> New</button>}>
      <Wrong text={error} />
      {!data ? (!error && <div className="grid place-items-center pt-16 text-mute"><Spin size={22} /></div>) : (
        <div className="space-y-5">
          {data.workflows.length === 0 && (
            <div className="glass rounded-2xl p-5 text-sm">
              <p className="text-base font-medium">Follow one thing until it is finished</p>
              <p className="mt-2 text-mute">Say what you want to finish. Reem makes the steps. Then just tell it what happened, and it keeps them up to date and reminds you when something is due.</p>
              <button onClick={() => setMaking(true)} className={`${MAIN} mt-4`}><Plus size={15} /> Start your first one</button>
            </div>
          )}
          <Cards list={going} onOpen={setOpen} />
          {finished.length > 0 && <section><h2 className="mb-2 text-xs text-mute">Finished</h2><Cards list={finished} onOpen={setOpen} /></section>}
          <p className="flex items-center gap-1.5 text-xs text-mute"><Lock size={12} /> Only you can see your workflows. AI this month: ${data.ai.spent.toFixed(2)} of ${data.ai.limit}.</p>
        </div>
      )}
      {making && <NewSheet onClose={() => setMaking(false)}
        onMade={made} />}
    </Page>
  );
}

const Cards = ({ list, onOpen }) => (
  <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
    {list.map((w) => (
      <li key={w.id}>
        <button onClick={() => onOpen(w.id)} className="flex h-full w-full flex-col gap-2.5 rounded-2xl border border-stroke bg-white/[0.04] p-4 text-left transition hover:bg-white/[0.07]">
          <span className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{w.title}</span><ChevronRight size={16} className="text-mute" />
          </span>
          <Bar done={w.done} steps={w.steps} />
          <span className="flex w-full flex-wrap justify-between gap-2 text-xs text-mute">
            <span>{w.done} of {w.steps} done{w.waiting ? ` · ${w.waiting} waiting` : ''}</span>
            {w.status === 'open' && w.due_date && <span className={tone(w.due_date)}>{leftText(w.due_date)}</span>}
          </span>
          {w.status === 'open' && w.next_due && <span className={`text-xs ${tone(w.next_due)}`}>Next step: {leftText(w.next_due)}</span>}
        </button>
      </li>
    ))}
  </ul>
);

// ---------- From: the mailbox under Email, or one connected here ----------

// 'main' stands for the mailbox under Email, whose id is null.
const keyOf = (id) => (id == null ? 'main' : String(id));

function FromPicker({ value, accounts, onChange, onAccounts }) {
  const [adding, setAdding] = useState(false);
  const picked = accounts.find((a) => keyOf(a.id) === keyOf(value));
  return (
    <div>
      <span className="mb-1 block text-xs text-mute">Send from</span>
      <div className="flex gap-2">
        <select value={picked ? keyOf(value) : ''} onChange={(e) => onChange(e.target.value === 'main' ? null : Number(e.target.value))} aria-label="Send from" className={`${FIELD} min-w-0 flex-1 [&>option]:bg-surface`}>
          {!picked && <option value="" disabled>No email connected yet</option>}
          {accounts.map((a) => <option key={keyOf(a.id)} value={keyOf(a.id)}>{a.email}{a.main ? ' (your Reem email)' : ''}</option>)}
        </select>
        <button type="button" onClick={() => setAdding(true)} className={QUIET}><Plus size={13} /> Add email</button>
      </div>
      {picked && !picked.can_send && <p className="mt-1.5 text-xs text-warn">Sending is off for this mailbox. Turn it on under Settings → Email, or choose another.</p>}
      {adding && <AccountSheet accounts={accounts} onAccounts={onAccounts} onClose={() => setAdding(false)}
        onAdded={(a) => { setAdding(false); onChange(a.id); }} />}
    </div>
  );
}

function AccountSheet({ accounts, onAccounts, onAdded, onClose }) {
  const [f, setF] = useState({ email: '', password: '', host: '', smtpHost: '' });
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const gmail = /@(gmail|googlemail)\.com$/i.test(f.email.trim());
  const extra = accounts.filter((a) => !a.main);

  const add = async (e) => {
    e.preventDefault();
    e.stopPropagation(); // it can open over another form
    setBusy('add'); setError('');
    try {
      const r = await api.post('/workflows/accounts', f);
      onAccounts(r.accounts);
      onAdded(r.accounts.find((a) => !a.main && a.email === f.email.trim().toLowerCase()));
    } catch (err) {
      setError(err.message);
      if (/server/i.test(err.message)) setMore(true);
      setBusy(null);
    }
  };
  const remove = async (a) => {
    if (!window.confirm(`Remove ${a.email} from Workflows?`)) return;
    setBusy(a.id); setError('');
    try { onAccounts((await api.del(`/workflows/accounts/${a.id}`)).accounts); } catch (err) { setError(err.message); }
    setBusy(null);
  };

  return (
    <Sheet title="Add an email" icon={<Mail size={18} className="text-p1" />} onClose={onClose}>
      <form onSubmit={add} className="space-y-3">
        <p className="text-sm text-mute">Used only inside Workflows. Your email in the rest of Reem stays as it is.</p>
        <Label text="Email"><input type="email" required autoComplete="off" value={f.email} onChange={set('email')} placeholder="you@gmail.com" className={FIELD} /></Label>
        <Label text={gmail ? 'Google app password' : 'Password'}><PasswordField required autoComplete="new-password" value={f.password} onChange={set('password')} className={FIELD} /></Label>
        {gmail && (
          <p className="rounded-2xl bg-white/[0.05] px-3.5 py-2.5 text-xs leading-relaxed text-mute">
            Gmail does not take your normal password here. Make a 16-letter app password at{' '}
            <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="text-p1 underline">myaccount.google.com/apppasswords</a> (2-Step Verification must be on) and paste it above.
          </p>
        )}
        <p className="text-xs text-mute">The password is kept encrypted on the company's Reem server.</p>
        {more ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Label text="Incoming server (IMAP)"><input value={f.host} onChange={set('host')} placeholder="found by itself" className={FIELD} /></Label>
            <Label text="Sending server (SMTP)"><input value={f.smtpHost} onChange={set('smtpHost')} placeholder="found by itself" className={FIELD} /></Label>
          </div>
        ) : <button type="button" onClick={() => setMore(true)} className="text-xs text-mute underline">Advanced</button>}
        <Wrong text={error} />
        <button disabled={!!busy} className={`${MAIN} w-full`}>{busy === 'add' ? <><Spin /> Checking the login…</> : 'Connect'}</button>
      </form>
      {extra.length > 0 && (
        <ul className="mt-5 divide-y divide-stroke border-t border-stroke">
          {extra.map((a) => (
            <li key={a.id} className="flex items-center gap-2 py-2 text-sm"><span className="min-w-0 flex-1 truncate">{a.email}</span>
              <button onClick={() => remove(a)} disabled={!!busy} aria-label={`Remove ${a.email}`} className="grid size-8 place-items-center rounded-full text-mute hover:text-bad">{busy === a.id ? <Spin /> : <Trash2 size={14} />}</button></li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

// ---------- a new one ----------

function NewSheet({ onMade, onClose }) {
  const [goal, setGoal] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const make = async (suggest) => {
    setBusy(suggest ? 'ai' : 'own'); setError('');
    try { onMade(await api.post('/workflows', { goal, due_date: due || null, suggest })); } catch (e) { setError(e.message); setBusy(null); }
  };
  const ready = goal.trim().length >= 3 && !busy;
  return (
    <Sheet title="New workflow" onClose={onClose}>
      <div className="space-y-4">
        <Label text="What do you want to finish?">
          <textarea autoFocus rows={4} maxLength={3000} value={goal} onChange={(e) => setGoal(e.target.value)} className={`${FIELD} resize-y`}
            placeholder="I am not renewing my flat. I emailed the notice today. I still need the municipality NOC and to clear the SEWA bill." />
        </Label>
        <Label text="Finish by (if you know)"><input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={FIELD} /></Label>
        <Wrong text={error} />
        <div className="flex flex-wrap gap-2">
          <button onClick={() => make(true)} disabled={!ready} className={`${MAIN} flex-1`}>{busy === 'ai' ? <><Spin /> Thinking of the steps…</> : <><Sparkles size={15} /> Suggest the steps</>}</button>
          <button onClick={() => make(false)} disabled={!ready} className="rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt disabled:opacity-60">I'll add my own</button>
        </div>
      </div>
    </Sheet>
  );
}

// ---------- one workflow ----------

function Workflow({ id, accounts, onAccounts, warning, voiceEnabled, onBack }) {
  const [w, setW] = useState(null);
  const [chatId, setChatId] = useState(undefined); // undefined until loaded; null: a new chat not started yet
  const [talk, setTalk] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [openStep, setOpenStep] = useState(null);
  const [adding, setAdding] = useState(null); // null: not typing one by hand
  const [mailFor, setMailFor] = useState(null); // { step, draft }
  const [tab, setTab] = useState('chat'); // on a phone one at a time; on a wide screen the chat is always there
  const [side, setSide] = useState('steps');
  const [chats, setChats] = useState(false); // the list of chats, where there is no room for it beside the chat

  const base = `/workflows/${id}`;
  // A reading of the workflow brings the words of one chat with it: they are shown only when it is the one open.
  const showChat = (r) => { setW(r); setChatId(r.chat_id); setTalk(r.talk); };
  const openChat = (c) => {
    setChats(false); setTab('chat');
    if (c === 'new') { setChatId(null); setTalk([]); return; }
    api.get(`${base}?chat=${c}`).then(showChat).catch((e) => setError(e.message));
  };
  useEffect(() => { api.get(base).then(showChat).catch((e) => setError(e.message)); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  // A file is read on the server after it is added; its state comes in when it is done.
  const reading = w?.files.some((f) => f.state === 'reading');
  useEffect(() => {
    if (!reading) return undefined;
    const t = setInterval(() => api.get(base).then((r) => setW(r)).catch(() => {}), 4000);
    return () => clearInterval(t);
  }, [reading, base]);

  // Every change answers with the whole workflow, so the screen always shows what was saved.
  const act = async (what, fn) => {
    setBusy(what); setError('');
    try { const r = await fn(); if (r?.steps) setW(r); return r || true; } catch (e) { setError(e.message); return false; } finally { setBusy(null); }
  };
  const patch = (body) => act('patch', () => api.patch(base, body));
  const step = (s, body) => act(`step${s.id}`, () => api.patch(`${base}/steps/${s.id}`, body));
  const move = (i, by) => {
    const ids = w.steps.map((s) => s.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    act('order', () => api.put(`${base}/order`, { ids }));
  };
  const add = async (e) => {
    e.preventDefault();
    if (adding?.trim() && await act('add', () => api.post(`${base}/steps`, { title: adding }))) setAdding('');
  };
  const remove = () => {
    if (!window.confirm(`Delete "${w.title}", its chats, steps, memory and files? This cannot be undone.`)) return;
    act('delete', async () => { await api.del(base); onBack(); });
  };
  const renameChat = async (c) => {
    const title = window.prompt('Name of this chat', c.title);
    if (title?.trim() && title !== c.title) await act('chat', () => api.patch(`${base}/chats/${c.id}`, { title }));
  };
  const deleteChat = async (c) => {
    if (!window.confirm(`Delete the chat "${c.title}"? What it saved in the steps, memory and files stays.`)) return;
    const r = await act('chat', () => api.del(`${base}/chats/${c.id}`));
    if (r && c.id === chatId) showChat(r);
  };

  if (!w) return <Page title="Workflow" onBack={onBack}>{error ? <Wrong text={error} /> : <div className="grid place-items-center pt-16 text-mute"><Spin size={22} /></div>}</Page>;

  const counted = w.steps.filter((s) => s.status !== 'skipped');
  const done = counted.filter((s) => s.status === 'done').length;
  const allDone = counted.length > 0 && done === counted.length;
  const isDone = w.status === 'done';
  const chat = w.chats.find((c) => c.id === chatId);

  const progress = (
    <section className="glass space-y-3 rounded-2xl p-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>{isDone ? `Finished ${when(w.finished_at)}` : `${done} of ${counted.length} done`}</span>
        {!isDone && w.due_date && <span className={tone(w.due_date)}>{day(w.due_date)} · {leftText(w.due_date)}</span>}
      </div>
      <Bar done={done} steps={counted.length} />
    </section>
  );
  const chatList = (
    <ChatList chats={w.chats} chatId={chatId} locked={isDone} busy={busy} onOpen={openChat} onRename={renameChat} onDelete={deleteChat} />
  );
  const steps = (
    <div className="space-y-3">
      <ul className="space-y-2">
        {w.steps.map((s, i) => (
          <Step key={s.id} s={s} base={base} open={openStep === s.id} onOpen={() => setOpenStep(openStep === s.id ? null : s.id)} busy={busy} locked={isDone}
            change={(body) => step(s, body)} act={act} onEmail={() => setMailFor({ step: s })}
            onUp={i > 0 ? () => move(i, -1) : null} onDown={i < w.steps.length - 1 ? () => move(i, 1) : null} />
        ))}
      </ul>
      {!isDone && adding === null && <button onClick={() => setAdding('')} className={QUIET}><Plus size={13} /> Add a step</button>}
      {!isDone && adding !== null && (
        <form onSubmit={add} className="flex gap-2">
          <input autoFocus value={adding} onBlur={() => !adding.trim() && setAdding(null)} onChange={(e) => setAdding(e.target.value)} maxLength={200} placeholder="Add a step" aria-label="Add a step" className={FIELD} />
          <button disabled={!adding.trim() || !!busy} aria-label="Add" className={MAIN}>{busy === 'add' ? <Spin /> : <Plus size={16} />}</button>
        </form>
      )}
      {isDone
        ? <button onClick={() => patch({ status: 'open' })} disabled={!!busy} className={QUIET}><RotateCcw size={13} /> Open it again</button>
        : <button onClick={() => (allDone || window.confirm('Some steps are not done. Finish it anyway?')) && patch({ status: 'done' })} disabled={!!busy}
            className={allDone ? `${MAIN} w-full` : QUIET}><Flag size={14} /> Finish this workflow</button>}
    </div>
  );
  const panes = {
    steps: { label: `Steps ${done}/${counted.length}`, body: steps },
    files: { label: `Files ${w.files.length || ''}`, body: <Files w={w} base={base} busy={busy} act={act} locked={isDone} /> },
    memory: { label: `Memory ${w.memory.length || ''}`, body: <Memory w={w} base={base} busy={busy} act={act} locked={isDone} /> },
    more: {
      label: 'More',
      body: (
        <div className="space-y-4">
          {!isDone && <Settings w={w} patch={patch} />}
          <section className="glass rounded-2xl p-4">
            <h3 className="text-sm font-medium">History</h3>
            <ul className="mt-3 space-y-2">{w.events.map((e) => <Event key={e.id} e={e} />)}</ul>
          </section>
          <button onClick={remove} disabled={!!busy} className="flex items-center gap-1.5 text-sm text-mute hover:text-bad"><Trash2 size={14} /> Delete this workflow</button>
        </div>
      ),
    },
  };
  const tabs = (list, value, onChange) => (
    <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto pb-1">
      {list.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)}
          className={`shrink-0 rounded-full px-3.5 py-1.5 text-sm transition ${value === k ? 'bg-p1/15 text-txt ring-1 ring-p1/40' : 'text-mute hover:text-txt'}`}>{label}</button>
      ))}
    </div>
  );
  const sideTabs = Object.entries(panes).map(([k, p]) => [k, p.label.trim()]);

  return (
    <Page fill title={w.title} onBack={onBack}>
      {warning && <p className="mb-3 rounded-2xl bg-warn/10 px-4 py-2.5 text-sm text-warn">{warning}</p>}
      <Wrong text={error} />
      {/* Phone and tablet: one thing at a time, the chat first. Wide: the chat in the middle, its
          chats on the left where there is room, and the steps, files and memory on the right. */}
      <div className="lg:hidden">{tabs([['chat', 'Chat'], ...sideTabs], tab, setTab)}</div>
      <div className="flex min-h-0 flex-1 gap-5 pt-2 lg:pt-0">
        <aside className="hidden w-60 shrink-0 overflow-y-auto 2xl:block">{chatList}</aside>
        <section className={`min-h-0 min-w-0 flex-1 flex-col ${tab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
          <div className="flex shrink-0 items-center gap-2 border-b border-stroke pb-2">
            <div className="relative min-w-0 flex-1 2xl:hidden">
              <button onClick={() => setChats(!chats)} aria-expanded={chats} className="flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-sm hover:bg-white/10">
                <MessagesSquare size={15} className="shrink-0 text-p1" /><span className="truncate">{chat?.title || 'New chat'}</span>
                <span className="shrink-0 text-xs text-mute">{w.chats.length > 1 ? `· ${w.chats.length} chats` : ''}</span><ChevronDown size={14} className="shrink-0 text-mute" />
              </button>
              {chats && <div className="absolute left-0 top-full z-20 mt-1 max-h-[60dvh] w-72 overflow-y-auto rounded-2xl border border-stroke bg-surface p-2 shadow-2xl">{chatList}</div>}
            </div>
            <span className="hidden min-w-0 flex-1 truncate px-2 text-sm 2xl:block">{chat?.title || 'New chat'}</span>
            {!isDone && chatId !== null && <button onClick={() => openChat('new')} className={QUIET}><SquarePen size={13} /> New chat</button>}
          </div>
          <WorkflowChat w={w} chatId={chatId} talk={talk} voiceEnabled={voiceEnabled} locked={isDone} onTalk={showChat}
            onDraft={(draft) => setMailFor({ step: w.steps.find((s) => s.id === draft.step_id) || null, draft })} />
        </section>
        <aside className={`min-h-0 flex-col gap-3 lg:flex lg:w-[24rem] xl:w-[26rem] ${tab === 'chat' ? 'hidden' : 'flex flex-1 lg:flex-none'}`}>
          {progress}
          <div className="hidden lg:block">{tabs(sideTabs, side, setSide)}</div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">{panes[tab === 'chat' ? side : tab]?.body ?? panes[side].body}</div>
        </aside>
      </div>
      {mailFor && <EmailSheet w={w} step={mailFor.step} draft={mailFor.draft} accounts={accounts} onAccounts={onAccounts} onFrom={(from_account_id) => patch({ from_account_id })} onClose={() => setMailFor(null)} onSent={(r) => { setW(r); setMailFor(null); }} />}
    </Page>
  );
}

function ChatList({ chats, chatId, locked, busy, onOpen, onRename, onDelete }) {
  return (
    <div className="space-y-1">
      <p className="px-2 pb-1 text-xs text-mute">Chats in this workflow</p>
      {!locked && <button onClick={() => onOpen('new')} className={`flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-white/10 ${chatId === null ? 'bg-p1/15' : ''}`}><SquarePen size={14} className="text-p1" /> New chat</button>}
      {chats.map((c) => (
        <div key={c.id} className={`group flex items-center rounded-xl ${c.id === chatId ? 'bg-p1/15' : 'hover:bg-white/10'}`}>
          <button onClick={() => onOpen(c.id)} className="min-w-0 flex-1 px-2 py-2 text-left">
            <span dir="auto" className="block truncate text-sm">{c.title}</span>
            <span className="block text-xs text-mute">{when(c.updated_at)}</span>
          </button>
          <button onClick={() => onRename(c)} disabled={!!busy} aria-label={`Rename ${c.title}`} className="grid size-8 shrink-0 place-items-center rounded-full text-mute hover:text-txt"><Pencil size={13} /></button>
          <button onClick={() => onDelete(c)} disabled={!!busy} aria-label={`Delete ${c.title}`} className="mr-1 grid size-8 shrink-0 place-items-center rounded-full text-mute hover:text-bad"><Trash2 size={13} /></button>
        </div>
      ))}
      {!chats.length && <p className="px-2 text-xs text-mute">No chats yet.</p>}
    </div>
  );
}

const SAYS = { read: 'Read', reading: 'Reading…', unread: "Can't read" };

/** Every file of the workflow. Each is read once, and every chat can use what it says. */
function Files({ w, base, busy, act, locked }) {
  const pick = useRef(null);
  const upload = (e) => {
    const list = [...e.target.files].slice(0, 5);
    e.target.value = '';
    if (!list.length) return;
    const form = new FormData();
    for (const f of list) form.append('files', f);
    act('files', () => api.upload(`${base}/files`, form));
  };
  const stepOf = (f) => w.steps.find((s) => s.id === f.step_id)?.title;
  return (
    <div className="space-y-3">
      <p className="text-xs text-mute">Reem reads each file once, and every chat of this workflow can use what it says.</p>
      {!locked && <>
        <button onClick={() => pick.current.click()} disabled={!!busy} className={QUIET}>{busy === 'files' ? <Spin size={13} /> : <Paperclip size={13} />} Add files</button>
        <input ref={pick} type="file" multiple hidden onChange={upload} />
      </>}
      <ul className="space-y-2">
        {w.files.map((f) => (
          <li key={f.id} className="flex items-start gap-2.5 rounded-2xl border border-stroke bg-white/[0.04] p-3 text-sm">
            <FileText size={16} className="mt-0.5 shrink-0 text-mute" />
            <span className="min-w-0 flex-1">
              <a href={`/api${base}/files/${f.id}`} target="_blank" rel="noreferrer" className="block truncate underline decoration-stroke underline-offset-4">{f.name}</a>
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-mute">
                {stepOf(f) && <span className="truncate">On: {stepOf(f)}</span>}
                <span className={`inline-flex items-center gap-1 ${f.state === 'unread' ? 'text-warn' : ''}`} title={f.read_error || ''}>{f.state === 'reading' && <Spin size={10} />} {f.state === 'unread' ? `${SAYS.unread}: ${f.read_error}` : SAYS[f.state]}</span>
              </span>
            </span>
            {!locked && <button onClick={() => window.confirm(`Remove ${f.name}?`) && act('file', () => api.del(`${base}/files/${f.id}`))} aria-label={`Remove ${f.name}`} className="grid size-7 shrink-0 place-items-center rounded-full text-mute hover:text-bad"><X size={13} /></button>}
          </li>
        ))}
      </ul>
      {!w.files.length && <p className="text-sm text-mute">No files yet. Add the contract, receipts or screenshots, here or in a chat.</p>}
    </div>
  );
}

/** What every chat of the workflow knows. Reem adds to it as they talk; they can change any of it. */
function Memory({ w, base, busy, act, locked }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null); // { id, text }
  const add = async (e) => {
    e.preventDefault();
    if (text.trim() && await act('memory', () => api.post(`${base}/memory`, { text }))) setText('');
  };
  const save = async () => {
    const m = w.memory.find((x) => x.id === editing.id);
    if (editing.text.trim() && editing.text !== m?.text) await act('memory', () => api.patch(`${base}/memory/${editing.id}`, { text: editing.text }));
    setEditing(null);
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-mute">Every chat in this workflow knows these. Reem adds what matters as you talk; tap one to change it.</p>
      <ul className="space-y-2">
        {w.memory.map((m) => (
          <li key={m.id} className="flex items-start gap-2 rounded-2xl border border-stroke bg-white/[0.04] p-3 text-sm">
            {editing?.id === m.id
              ? <input autoFocus value={editing.text} maxLength={500} onChange={(e) => setEditing({ ...editing, text: e.target.value })} onBlur={save}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditing(null); }} className={`${FIELD} py-1.5`} />
              : <button onClick={() => !locked && setEditing({ id: m.id, text: m.text })} dir="auto" className="min-w-0 flex-1 break-words text-left">{m.text}</button>}
            {!locked && editing?.id !== m.id && <button onClick={() => act('memory', () => api.del(`${base}/memory/${m.id}`))} disabled={!!busy} aria-label="Forget this" className="grid size-7 shrink-0 place-items-center rounded-full text-mute hover:text-bad"><X size={13} /></button>}
          </li>
        ))}
      </ul>
      {!w.memory.length && <p className="text-sm text-mute">Nothing yet. Names, numbers and what was agreed are kept here as you talk.</p>}
      {!locked && (
        <form onSubmit={add} className="flex gap-2">
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} placeholder="Add something to remember" aria-label="Add something to remember" className={FIELD} />
          <button disabled={!text.trim() || !!busy} aria-label="Add" className={MAIN}><Plus size={16} /></button>
        </form>
      )}
    </div>
  );
}

function Event({ e }) {
  const [open, setOpen] = useState(false);
  const m = e.kind === 'email' ? e.data : null;
  return (
    <li className="flex gap-3 text-sm">
      <span className="w-24 shrink-0 text-xs leading-5 text-mute">{when(e.at)}</span>
      <div className="min-w-0 flex-1">
        {m ? <button onClick={() => setOpen(!open)} aria-expanded={open} className="text-left underline decoration-stroke underline-offset-4">{e.text}</button> : e.text}
        {m && open && (
          <div className="mt-2 rounded-xl bg-white/[0.05] p-3 text-xs">
            <p className="break-words text-mute">{m.by_hand ? 'Sent by you from your own email' : `From ${m.from}`}{m.to.length ? <><br />To {m.to.join(', ')}</> : null}{m.cc?.length ? <><br />Cc {m.cc.join(', ')}</> : null}{m.files?.length ? <><br />Files: {m.files.join(', ')}</> : null}</p>
            <p dir="auto" className="mt-2 whitespace-pre-wrap break-words">{m.body}</p>
          </div>
        )}
      </div>
    </li>
  );
}

/** Name and date. Saved when a field is left, so there is no Save to forget. */
function Settings({ w, patch }) {
  const [title, setTitle] = useState(w.title);
  useEffect(() => setTitle(w.title), [w.title]);
  return (
    <section className="glass grid gap-3 rounded-2xl p-4 sm:grid-cols-2 lg:grid-cols-1">
      <Label text="Name"><input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} onBlur={() => (title.trim() ? title !== w.title && patch({ title }) : setTitle(w.title))} className={FIELD} /></Label>
      <Label text="Finish by"><DateField value={w.due_date} onSave={(due_date) => patch({ due_date })} /></Label>
    </section>
  );
}

// Typing a year into a date box passes through 0002 and 0020, so it is saved on leaving the box, not on every key.
function DateField({ value, onSave, className = FIELD, ...rest }) {
  const [v, setV] = useState(value || '');
  useEffect(() => setV(value || ''), [value]);
  return <input type="date" {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== (value || '') && onSave(v || null)} className={className} />;
}

function Step({ s, base, open, onOpen, busy, locked, change, act, onEmail, onUp, onDown }) {
  const [title, setTitle] = useState(s.title);
  const [notes, setNotes] = useState(s.notes);
  const file = useRef(null);
  useEffect(() => { setTitle(s.title); setNotes(s.notes); }, [s.title, s.notes]);
  const working = busy === `step${s.id}`;
  const done = s.status === 'done';
  const skipped = s.status === 'skipped';
  const waited = s.waiting_since ? Math.floor((Date.now() / 1000 - s.waiting_since) / 86400) : 0;

  const upload = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const form = new FormData();
    form.append('file', f);
    act(`file${s.id}`, () => api.upload(`${base}/steps/${s.id}/files`, form));
  };

  return (
    <li className={`@container rounded-2xl border border-stroke bg-white/[0.04] ${skipped ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-3 p-3">
        <button onClick={() => change({ status: done ? 'todo' : 'done' })} disabled={!!busy || locked} role="checkbox" aria-checked={done} aria-label={`Done: ${s.title}`}
          className={`grid size-7 shrink-0 place-items-center rounded-full border-2 transition ${done ? 'border-ok bg-ok text-ink' : 'border-mute/60 hover:border-ok'}`}>
          {working ? <Spin size={13} /> : done ? <Check size={15} strokeWidth={3} /> : null}
        </button>
        <button onClick={onOpen} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className="min-w-0 flex-1">
            <span dir="auto" className={`block text-sm ${done || skipped ? 'text-mute line-through' : ''}`}>{s.title}</span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-mute">
              {s.status === 'waiting' && <span className="flex items-center gap-1 text-warn"><Hourglass size={11} /> Waiting{waited ? `, ${waited} day${waited === 1 ? '' : 's'}` : ''}</span>}
              {skipped && <span>Skipped</span>}
              {s.due_date && !done && !skipped && <span className={`flex items-center gap-1 ${tone(s.due_date)}`}><CalendarDays size={11} /> {day(s.due_date)}, {leftText(s.due_date)}</span>}
              {s.files.length > 0 && <span className="flex items-center gap-1"><Paperclip size={11} /> {s.files.length}</span>}
              {s.notes && !open && <span dir="auto" className="max-w-full truncate">{s.notes}</span>}
            </span>
          </span>
          {open ? <ChevronUp size={16} className="text-mute" /> : <ChevronDown size={16} className="text-mute" />}
        </button>
      </div>

      {open && (
        <div className="space-y-3 border-t border-stroke p-3">
          <fieldset disabled={locked} className="space-y-3">
            <div className="grid gap-3 @md:grid-cols-[1fr_11rem]">
              <Label text="Step"><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} onBlur={() => (title.trim() ? title !== s.title && change({ title }) : setTitle(s.title))} className={FIELD} /></Label>
              <Label text="Do it by"><DateField value={s.due_date} onSave={(due_date) => change({ due_date })} /></Label>
            </div>
            <Label text="Notes"><textarea dir="auto" rows={3} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== s.notes && change({ notes })} className={`${FIELD} resize-y`} /></Label>
          </fieldset>
          {s.files.length > 0 && (
            <ul className="space-y-1">
              {s.files.map((f) => (
                <li key={f.id} className="flex items-center gap-2 text-sm"><Paperclip size={13} className="shrink-0 text-mute" />
                  <a href={`/api${base}/files/${f.id}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate underline decoration-stroke underline-offset-4">{f.name}</a>
                  {!locked && <button onClick={() => window.confirm(`Remove ${f.name}?`) && act('file', () => api.del(`${base}/files/${f.id}`))} aria-label={`Remove ${f.name}`} className="grid size-7 place-items-center rounded-full text-mute hover:text-bad"><X size={13} /></button>}</li>
              ))}
            </ul>
          )}
          {!locked && (
            <div className="flex flex-wrap gap-2">
              <button onClick={onEmail} disabled={!!busy} className={QUIET}><Mail size={13} /> Write an email</button>
              <button onClick={() => file.current.click()} disabled={!!busy} className={QUIET}>{busy === `file${s.id}` ? <Spin size={13} /> : <Paperclip size={13} />} Add a file</button>
              <input ref={file} type="file" hidden onChange={upload} />
              {s.status === 'waiting'
                ? <button onClick={() => change({ status: 'todo' })} disabled={!!busy} className={QUIET}><Hourglass size={13} /> Not waiting any more</button>
                : !done && <button onClick={() => change({ status: 'waiting' })} disabled={!!busy} className={QUIET}><Hourglass size={13} /> Waiting for someone</button>}
              <button onClick={() => change({ status: skipped ? 'todo' : 'skipped' })} disabled={!!busy} className={QUIET}>{skipped ? 'Bring back' : 'Skip'}</button>
              {onUp && <button onClick={onUp} disabled={!!busy} aria-label="Move up" className={QUIET}><ChevronUp size={13} /></button>}
              {onDown && <button onClick={onDown} disabled={!!busy} aria-label="Move down" className={QUIET}><ChevronDown size={13} /></button>}
              <button onClick={() => window.confirm(`Remove "${s.title}"?`) && act('remove', () => api.del(`${base}/steps/${s.id}`))} disabled={!!busy} aria-label="Remove this step" className={`${QUIET} hover:text-bad`}><Trash2 size={13} /></button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// ---------- an email from a step ----------

function CopyButton({ text, label }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid('Copied'); } catch { setSaid('Could not copy: select the text instead'); }
    setTimeout(() => setSaid(''), 2500);
  };
  return <button type="button" onClick={copy} disabled={!text.trim()} className={QUIET}>{said === 'Copied' ? <Check size={13} /> : <Copy size={13} />} <span aria-live="polite">{said || label}</span></button>;
}

// Two ways to send, and the first needs no email connected: copy it and send it from their own mail
// app. Which address Reem sends from is asked only in the second, so nobody meets it before it matters.
function EmailSheet({ w, step, draft, accounts, onAccounts, onFrom, onSent, onClose }) {
  const [way, setWay] = useState('copy');
  const [from, setFrom] = useState(w.from_account_id);
  const pickFrom = (id) => { setFrom(id); onFrom(id); }; // remembered for the next email of this workflow
  const [f, setF] = useState({ to: '', cc: '', subject: draft?.subject || '', body: draft?.body || '' });
  const [wish, setWish] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const all = w.files;
  const sender = accounts.find((a) => keyOf(a.id) === keyOf(from));

  const write = async () => {
    if (f.body.trim() && !window.confirm('Replace what you have written?')) return;
    setBusy('write'); setError('');
    try { const d = await api.post(`/workflows/${w.id}/email/draft`, { step_id: step?.id, wish }); setF((x) => ({ ...x, ...d })); } catch (e) { setError(e.message); }
    setBusy(null);
  };
  const send = async () => {
    if (/\[[^\]]+\]/.test(`${f.subject} ${f.body}`) && !window.confirm('There are still [brackets] to fill in. Send it anyway?')) return;
    setBusy('send'); setError('');
    try { onSent(await api.post(`/workflows/${w.id}/email/send`, { ...f, step_id: step?.id, from_account_id: from, file_ids: files })); } catch (e) { setError(e.message); setBusy(null); }
  };
  const byHand = async () => {
    setBusy('hand'); setError('');
    try { onSent(await api.post(`/workflows/${w.id}/email/by-hand`, { subject: f.subject, body: f.body, step_id: step?.id })); } catch (e) { setError(e.message); setBusy(null); }
  };
  const close = () => (!f.body.trim() || f.body === draft?.body || window.confirm('Close without sending? What you wrote is not kept.')) && onClose();

  return (
    <Sheet title="Write an email" icon={<Mail size={18} className="text-p1" />} wide="text" onClose={close}>
      <div className="space-y-3">
        {step && <p className="text-sm text-mute">For the step: {step.title}</p>}
        <div className="flex gap-2">
          <input value={wish} onChange={(e) => setWish(e.target.value)} maxLength={1000} placeholder="What should it say? (or leave empty)" aria-label="What should it say?" className={FIELD} />
          <button onClick={write} disabled={!!busy} className={`${QUIET} shrink-0`}>{busy === 'write' ? <Spin size={13} /> : <Sparkles size={13} />} Write it for me</button>
        </div>
        <Label text="Subject"><input dir="auto" value={f.subject} maxLength={300} onChange={set('subject')} className={FIELD} /></Label>
        <Label text="Message"><textarea dir="auto" rows={10} value={f.body} onChange={set('body')} className={`${FIELD} resize-y`} /></Label>
        <div role="radiogroup" aria-label="How to send it" className="grid gap-2 sm:grid-cols-2">
          {[['copy', Copy, 'Copy and send it myself', 'From your own email app'], ['reem', Send, 'Send from Reem', 'Reem sends it when you tap Send']].map(([k, I, title, about]) => (
            <button key={k} type="button" role="radio" aria-checked={way === k} onClick={() => { setWay(k); setError(''); }}
              className={`flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition ${way === k ? 'border-p1 bg-p1/15' : 'border-stroke text-mute hover:text-txt'}`}>
              <I size={15} className="mt-0.5 shrink-0" /><span><span className="block text-sm">{title}</span><span className="block text-xs text-mute">{about}</span></span>
            </button>
          ))}
        </div>
        {way === 'copy' ? (
          <>
            <div className="flex flex-wrap gap-2">
              <CopyButton text={f.subject} label="Copy subject" />
              <CopyButton text={f.body} label="Copy message" />
            </div>
            <p className="text-xs text-mute">Paste it into your own email and send it there. Then tap the button below{step ? ', and this step waits for the answer' : ''}.</p>
            <Wrong text={error} />
            <button type="button" onClick={byHand} disabled={!!busy || !f.body.trim()} className={`${MAIN} w-full`}>{busy === 'hand' ? <Spin /> : <Check size={15} />} I sent it</button>
          </>
        ) : (
          <>
            <FromPicker value={from} accounts={accounts} onChange={pickFrom} onAccounts={onAccounts} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Label text="To"><input value={f.to} onChange={set('to')} placeholder="office@example.com" className={FIELD} /></Label>
              <Label text="Cc"><input value={f.cc} onChange={set('cc')} className={FIELD} /></Label>
            </div>
            {all.length > 0 && (
              <fieldset><legend className="mb-1 text-xs text-mute">Attach</legend>
                {all.map((x) => (
                  <label key={x.id} className="flex items-center gap-2 py-1 text-sm">
                    <input type="checkbox" checked={files.includes(x.id)} onChange={() => setFiles((l) => (l.includes(x.id) ? l.filter((i) => i !== x.id) : [...l, x.id]))} className="accent-p1" /> <span className="truncate">{x.name}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <Wrong text={error} />
            <button onClick={send} disabled={!!busy || !sender?.can_send || !f.to.trim() || !f.subject.trim() || !f.body.trim()} className={`${MAIN} w-full`}>
              {busy === 'send' ? <><Spin /> Sending…</> : <><Send size={15} /> Send{sender ? ` from ${sender.email}` : ''}</>}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
