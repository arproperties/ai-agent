import { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Loader2, AlertTriangle, Check, ChevronDown, Eye, Mail, MessagesSquare, SquarePen, Trash2, Undo2, Users, Blocks, Send, X, Zap, LayoutGrid,
} from 'lucide-react';
import { api } from '../lib/api';
import { rehypeMarkRows, markdownComponents } from '../lib/markRows';
import Page from './Page';
import Composer from './Composer';
import { DashboardCard } from './Dashboard';

// Mini apps: small apps people make by talking to Reem (server/miniApps.js). The list shows
// the person's own apps, the ones shared with them and, for the master, every app. An app opens
// like a Workflow: its chats, the chat in the middle, and on the side its live dashboard, its
// data, its people, its design (the maker only) and the emails waiting for Send.

const when = (secs) => new Date(secs * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const MAIN = 'flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-60';
const QUIET = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute transition hover:text-txt disabled:opacity-60';
const CHIP = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs transition hover:bg-white/10 disabled:opacity-60';
const FIELD = 'w-full rounded-2xl border border-stroke bg-white/5 px-3.5 py-2.5 text-sm outline-none focus:border-p1/60';
const Spin = ({ size = 15 }) => <Loader2 size={size} className="animate-spin" />;
const Wrong = ({ text }) => (text ? <p role="alert" className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {text}</p> : null);

// Sentences that fill the box: a start, which the maker changes to fit.
const STARTERS = [
  ['Material request', 'A material request app for the JVC school site. The storekeeper asks for material (item, quantity, amount, supplier email, delivery date), the admin approves, the accountant pays, the storekeeper marks it received. Buzz whoever is next. If the delivery date passes and it is not received, buzz the storekeeper and write an email to the supplier.'],
  ['Construction tracker', 'A construction tracker for the JVC school: materials bought (item, quantity, unit, supplier, amount, date) and materials needed per floor (floor, item, quantity needed). Show blocks needed, blocks bought and blocks still to buy, and money spent.'],
  ['Case tracker', 'A case tracker for our legal cases: case number, tenant, unit, court, next hearing date, lawyer email, status (open, hearing, judgment, closed). Steps: filed, hearing, judgment, closed. Remind me 2 days before a hearing is missed, and show open cases by status.'],
];

function postForm(path, text, files = [], extra = {}) {
  const form = new FormData();
  form.append('text', text || '');
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  for (const f of files) form.append('files', f);
  return api.upload(path, form);
}

export default function MiniAppsPage({ focus = null, voiceEnabled, onBack }) {
  const [apps, setApps] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(focus);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null); // { said, reply }: Reem asked something before making it
  const [box, setBox] = useState(null);

  const load = useCallback(() => api.get('/mini-apps').then((r) => setApps(r.apps)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const make = async (text, files) => {
    setBusy(true); setError('');
    const said = ask ? `${ask.said}\n(Reem asked: ${ask.reply})\n${text}` : text;
    try {
      const r = await postForm('/mini-apps/design', said, files);
      if (r.id) { setAsk(null); setOpen(r.id); } else setAsk({ said, reply: r.reply });
    } catch (e) { setError(e.message); setBox({ text }); }
    setBusy(false);
  };

  if (open) return <MiniApp id={open} voiceEnabled={voiceEnabled} onBack={() => { setOpen(null); load(); }} />;
  const mine = apps?.filter((a) => a.mine) || [];
  const shared = apps?.filter((a) => !a.mine && a.member) || [];
  const others = apps?.filter((a) => a.read_only) || [];

  return (
    <Page title="Mini apps" onBack={onBack} footer={apps && (
      <div>
        {busy && <p role="status" className="flex items-center gap-2 px-3 text-sm text-mute md:px-6"><Spin /> Reem is building your app…</p>}
        {ask && !busy && <div className="mx-3 mb-2 rounded-2xl bg-p1/10 px-4 py-2.5 text-sm md:mx-6"><span dir="auto">{ask.reply}</span> <button onClick={() => setAsk(null)} className="ml-2 text-xs text-mute underline">Start again</button></div>}
        <Composer busy={busy} voiceEnabled={voiceEnabled} edit={box} placeholder={ask ? 'Answer Reem' : 'Describe the app you want'} onSend={make} onVoiceState={() => {}} onError={setError} />
      </div>
    )}>
      <Wrong text={error} />
      {!apps ? (!error && <div className="grid place-items-center pt-16 text-mute"><Spin size={22} /></div>) : (
        <div className="space-y-6">
          {!mine.length && (
            <div className="glass rounded-2xl p-5 text-sm">
              <p className="text-base font-medium">Make your own app by talking</p>
              <p className="mt-2 text-mute">Say what the app is for and who does what. Reem builds it: its data, the steps each person does, a live dashboard and reminders. Then share it with the people who use it, and just tell it what happened.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {STARTERS.map(([label, text]) => <button key={label} onClick={() => setBox({ text, at: Date.now() })} className={CHIP}><Blocks size={13} /> {label}</button>)}
              </div>
            </div>
          )}
          {mine.length > 0 && <AppList title="My apps" apps={mine} onOpen={setOpen} />}
          {mine.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <span className="text-xs text-mute">Start another:</span>
              {STARTERS.map(([label, text]) => <button key={label} onClick={() => setBox({ text, at: Date.now() })} className={CHIP}>{label}</button>)}
            </div>
          )}
          {shared.length > 0 && <AppList title="Shared with me" apps={shared} onOpen={setOpen} />}
          {others.length > 0 && <AppList title="Everyone's apps (you can look)" apps={others} onOpen={setOpen} />}
        </div>
      )}
    </Page>
  );
}

const AppList = ({ title, apps, onOpen }) => (
  <section>
    <h2 className="mb-2 text-sm text-mute">{title}</h2>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {apps.map((a) => (
        <button key={a.id} onClick={() => onOpen(a.id)} className="glass rounded-2xl p-4 text-left transition hover:ring-1 hover:ring-p1/40">
          <span className="flex items-center gap-2 font-medium"><LayoutGrid size={16} className="shrink-0 text-p1" /><span dir="auto" className="truncate">{a.name}</span></span>
          <span className="mt-1 block text-xs text-mute">{a.rows} entr{a.rows === 1 ? 'y' : 'ies'} · {a.mine ? 'yours' : `by ${a.owner}`}{a.role ? ` · you: ${a.role}` : ''} · {when(a.updated_at)}</span>
        </button>
      ))}
    </div>
  </section>
);

// ---------- one app ----------

function MiniApp({ id, voiceEnabled, onBack }) {
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [chatId, setChatId] = useState(null);
  const [tab, setTab] = useState('chat');   // phone: one at a time
  const [side, setSide] = useState('dashboard');
  const [chats, setChats] = useState(false);

  const load = useCallback((chat = chatId) => api.get(`/mini-apps/${id}${chat ? `?chat=${chat}` : ''}`).then((a) => { setApp(a); setChatId(a.chat_id); }).catch((e) => setError(e.message)), [id, chatId]);
  useEffect(() => { load(null); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // What others do shows up without a reload: the dashboard is worked out each time.
  useEffect(() => { const t = setInterval(() => load(), 20_000); return () => clearInterval(t); }, [load]);

  if (!app) return <Page title="Mini app" onBack={onBack}>{error ? <Wrong text={error} /> : <div className="grid place-items-center pt-16 text-mute"><Spin size={22} /></div>}</Page>;
  const show = (a) => { setApp(a); setChatId(a.chat_id); };
  const chat = app.chats.find((c) => c.id === chatId);
  const openChat = (c) => { setChats(false); setTab('chat'); if (c === 'new') { setChatId(null); setApp((a) => ({ ...a, talk: [], chat_id: null })); } else load(c); };
  const panes = [
    ['dashboard', 'Dashboard'],
    ['data', 'Data'],
    ['people', 'People'],
    ...(app.me.maker ? [['design', 'Design']] : []),
    ...(app.drafts.length ? [['emails', `Emails (${app.drafts.length})`]] : []),
    ['history', 'History'],
  ];
  const body = (k) => ({
    dashboard: <DashboardPane app={app} />,
    data: <DataPane app={app} onApp={show} onError={setError} />,
    people: <PeoplePane app={app} onApp={show} onError={setError} />,
    design: <DesignPane app={app} voiceEnabled={voiceEnabled} onApp={show} />,
    emails: <EmailsPane app={app} onApp={show} />,
    history: <HistoryPane app={app} />,
  }[k] ?? null);
  const tabs = (list, value, onChange) => (
    <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto pb-1">
      {list.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)}
          className={`shrink-0 rounded-full px-3.5 py-1.5 text-sm transition ${value === k ? 'bg-p1/15 text-txt ring-1 ring-p1/40' : 'text-mute hover:text-txt'}`}>{label}</button>
      ))}
    </div>
  );
  const chatList = (
    <div className="space-y-1">
      <p className="px-2 pb-1 text-xs text-mute">My chats in this app</p>
      <button onClick={() => openChat('new')} className={`flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-white/10 ${chatId === null ? 'bg-p1/15' : ''}`}><SquarePen size={14} className="text-p1" /> New chat</button>
      {app.chats.map((c) => (
        <button key={c.id} onClick={() => openChat(c.id)} className={`block w-full rounded-xl px-2 py-2 text-left ${c.id === chatId ? 'bg-p1/15' : 'hover:bg-white/10'}`}>
          <span dir="auto" className="block truncate text-sm">{c.title}</span><span className="block text-xs text-mute">{when(c.updated_at)}</span>
        </button>
      ))}
    </div>
  );
  const role = app.me.role && app.definition.roles.find((r) => r.key === app.me.role)?.name;

  return (
    <Page fill title={app.name} onBack={onBack} action={<span className="hidden text-xs text-mute sm:block">{app.me.maker ? 'You made this app' : app.me.read_only ? 'Looking only' : role ? `You: ${role}` : 'Shared with you'}</span>}>
      {app.me.read_only && <p className="mb-2 flex items-center gap-2 rounded-2xl bg-white/5 px-4 py-2 text-sm text-mute"><Eye size={15} /> You can see this app's dashboard and data, and ask about it. Only its people change it.</p>}
      <Wrong text={error} />
      <div className="lg:hidden">{tabs([['chat', 'Chat'], ...panes], tab, setTab)}</div>
      <div className="flex min-h-0 flex-1 gap-5 pt-2 lg:pt-0">
        <aside className="hidden w-60 shrink-0 overflow-y-auto 2xl:block">{chatList}</aside>
        <section className={`min-h-0 min-w-0 flex-1 flex-col ${tab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
          <div className="flex shrink-0 items-center gap-2 border-b border-stroke pb-2">
            <div className="relative min-w-0 flex-1 2xl:hidden">
              <button onClick={() => setChats(!chats)} aria-expanded={chats} className="flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-sm hover:bg-white/10">
                <MessagesSquare size={15} className="shrink-0 text-p1" /><span className="truncate">{chat?.title || 'New chat'}</span><ChevronDown size={14} className="shrink-0 text-mute" />
              </button>
              {chats && <div className="absolute left-0 top-full z-20 mt-1 max-h-[60dvh] w-72 overflow-y-auto rounded-2xl border border-stroke bg-surface p-2 shadow-2xl">{chatList}</div>}
            </div>
            <span className="hidden min-w-0 flex-1 truncate px-2 text-sm 2xl:block">{chat?.title || 'New chat'}</span>
            {chatId !== null && <button onClick={() => openChat('new')} className={QUIET}><SquarePen size={13} /> New chat</button>}
          </div>
          <AppChat app={app} chatId={chatId} voiceEnabled={voiceEnabled} onApp={show} />
        </section>
        <aside className={`min-h-0 flex-col gap-3 lg:flex lg:w-[28rem] xl:w-[34rem] ${tab === 'chat' ? 'hidden' : 'flex flex-1 lg:flex-none'}`}>
          <div className="hidden lg:block">{tabs(panes, side, setSide)}</div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">{body(tab === 'chat' ? side : tab) ?? body(side)}</div>
        </aside>
      </div>
    </Page>
  );
}

const TRY = ['What is waiting for me?', 'Give me a short report', 'What should happen next?'];

function AppChat({ app, chatId, voiceEnabled, onApp }) {
  const [saying, setSaying] = useState(null);
  const [error, setError] = useState('');
  const [back, setBack] = useState(null);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [app.talk.length, saying, error, chatId]);
  const send = async (text, files = []) => {
    setSaying({ text, files: files.map((f) => f.name) }); setError('');
    try { onApp(await postForm(`/mini-apps/${app.id}/talk`, text, files, { chat: chatId ?? 'new' })); } catch (e) { setError(e.message); if (text) setBack({ text }); }
    setSaying(null);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div aria-live="polite" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-1 py-3">
        {!app.talk.length && !saying && (
          <div className="mx-auto max-w-xl pt-6 text-center">
            <p className="text-base font-medium">Talk to {app.name}</p>
            {/* Plain words for any app: an example from one kind of app (blocks bought) read wrong in another (a case tracker). */}
            <p className="mt-1.5 text-sm text-mute">Say what happened in your own words, add a photo or a document, or ask anything. Reem keeps {app.definition?.tables?.length ? (app.definition.tables.map((t) => t.name).join(', ').replace(/, ([^,]*)$/, ' and $1')) : 'the data'} and the dashboard up to date.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">{TRY.map((t) => <button key={t} onClick={() => send(t)} disabled={!!saying} className={CHIP}>{t}</button>)}</div>
          </div>
        )}
        {app.talk.map((t) => (
          <Exchange key={t.id} said={t.said}>
            <div dir="auto" className="md break-words text-[15px]"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypeMarkRows} components={markdownComponents}>{t.reply}</Markdown></div>
            <Changes list={t.changes} />
          </Exchange>
        ))}
        {saying && (
          <Exchange said={[saying.text, saying.files.length && `(${saying.files.join(', ')})`].filter(Boolean).join('\n')}>
            <p className="flex items-center gap-2 text-sm text-mute"><Spin size={14} /> {saying.files.length ? 'Reading your files…' : 'Thinking…'}</p>
          </Exchange>
        )}
        <Wrong text={error} />
        <div ref={end} />
      </div>
      <div className="-mx-3 md:-mx-6"><Composer busy={!!saying} voiceEnabled={voiceEnabled} edit={back} placeholder="Tell Reem what happened, or ask" onSend={send} onVoiceState={() => {}} onError={setError} /></div>
    </div>
  );
}

const Changes = ({ list }) => (list?.length ? (
  <ul className="space-y-0.5 text-xs text-mute">
    {list.map((c, i) => <li key={i} className="flex items-start gap-1.5"><Check size={13} className="mt-0.5 shrink-0 text-ok" /> <span dir="auto" className="min-w-0 break-words">{c}</span></li>)}
  </ul>
) : null);

const Exchange = ({ said, children }) => (
  <div className="space-y-2">
    <p dir="auto" className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-p1/15 px-3.5 py-2 text-[15px]">{said}</p>
    {children}
  </div>
);

// ---------- side panes ----------

const shownValue = (f, v) => (v === null || v === undefined || v === '' ? '' : f?.type === 'yesno' ? (v ? 'Yes' : 'No') : f?.type === 'money' ? `${Number(v).toLocaleString('en-US')} AED` : typeof v === 'number' ? v.toLocaleString('en-US') : String(v));

function DashboardPane({ app }) {
  const { dashboard, lists } = app;
  if (!dashboard && !lists.length) return <p className="text-sm text-mute">This app has no dashboard yet. {app.me.maker ? 'Ask for one in Design.' : ''}</p>;
  return (
    <div className="space-y-4">
      {dashboard && <DashboardCard dashboard={dashboard} />}
      {lists.map((l, i) => {
        const t = app.definition.tables.find((x) => x.key === l.table);
        return (
          <div key={i} className="glass rounded-2xl p-3">
            <p className="mb-2 text-sm font-medium">{l.title}</p>
            {l.rows.length ? <RowsTable table={t} rows={l.rows.map((r) => ({ ...r, step: t.steps.find((s) => s.name === r.step)?.key }))} /> : <p className="text-xs text-mute">Nothing yet.</p>}
          </div>
        );
      })}
    </div>
  );
}

function RowsTable({ table, rows, actions }) {
  const fields = table.fields.slice(0, 6);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead><tr className="text-mute">{fields.map((f) => <th key={f.key} className="px-2 py-1 font-normal">{f.name}</th>)}{table.steps.length > 0 && <th className="px-2 py-1 font-normal">Step</th>}{actions && <th />}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-stroke align-top">
              {fields.map((f) => <td key={f.key} dir="auto" className="px-2 py-1.5">{shownValue(f, r.data?.[f.key])}</td>)}
              {table.steps.length > 0 && <td className="whitespace-nowrap px-2 py-1.5"><span className="rounded-full bg-p1/15 px-2 py-0.5">{table.steps.find((s) => s.key === r.step)?.name || '—'}</span></td>}
              {actions && <td className="px-2 py-1.5">{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DataPane({ app, onApp, onError }) {
  const [busy, setBusy] = useState(null);
  const me = app.me;
  const may = (s) => !me.read_only && (me.maker || !s.role || s.role === me.role);
  const act = async (key, fn) => { setBusy(key); onError(''); try { onApp(await fn()); } catch (e) { onError(e.message); } setBusy(null); };
  return (
    <div className="space-y-5">
      {app.definition.tables.map((t) => {
        const rows = app.rows.filter((r) => r.table === t.key);
        return (
          <div key={t.key}>
            <p className="mb-1 text-sm font-medium">{t.name} <span className="text-xs font-normal text-mute">· {rows.length}</span></p>
            {!rows.length ? <p className="text-xs text-mute">Nothing yet. Tell Reem in the chat.</p> : (
              <RowsTable table={t} rows={rows} actions={me.read_only ? null : (r) => {
                const at = t.steps.findIndex((s) => s.key === r.step);
                const next = t.steps[at + 1];
                return (
                  <div className="flex items-center gap-1">
                    {next && may(next) && <button onClick={() => act(`s${r.id}`, () => api.patch(`/mini-apps/${app.id}/rows/${r.id}`, { step: next.key }))} disabled={!!busy} className={`${CHIP} whitespace-nowrap py-1`}>
                      {busy === `s${r.id}` ? <Spin size={12} /> : <Check size={12} />} {next.name}</button>}
                    {me.maker && <button onClick={() => window.confirm('Remove this entry?') && act(`d${r.id}`, () => api.del(`/mini-apps/${app.id}/rows/${r.id}`))} disabled={!!busy} aria-label="Remove" className="grid size-7 place-items-center rounded-full text-mute hover:text-bad"><Trash2 size={13} /></button>}
                  </div>
                );
              }} />
            )}
          </div>
        );
      })}
      {app.files.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-medium">Files</p>
          <ul className="space-y-1 text-sm">{app.files.map((f) => <li key={f.id}><a href={`/api/mini-apps/${app.id}/files/${f.id}`} target="_blank" rel="noreferrer" className="text-p1 underline">{f.name}</a></li>)}</ul>
        </div>
      )}
    </div>
  );
}

function PeoplePane({ app, onApp, onError }) {
  const [people, setPeople] = useState(null);
  const [picked, setPicked] = useState(() => new Map(app.members.filter((m) => !m.maker).map((m) => [m.id, m.role || ''])));
  const [busy, setBusy] = useState(false);
  const roles = app.definition.roles;
  useEffect(() => { if (app.me.maker) api.get('/mini-apps/people').then((r) => setPeople(r.people)).catch((e) => onError(e.message)); }, [app.me.maker]); // eslint-disable-line react-hooks/exhaustive-deps
  const roleName = (k) => roles.find((r) => r.key === k)?.name;

  if (!app.me.maker) {
    return (
      <ul className="space-y-2 text-sm">
        {app.members.map((m) => <li key={m.id} className="flex items-center gap-2"><Users size={14} className="text-mute" /> {m.name} <span className="text-xs text-mute">{m.maker ? 'made the app' : roleName(m.role) || 'no role'}</span></li>)}
      </ul>
    );
  }
  const save = async () => {
    setBusy(true); onError('');
    try { onApp(await api.put(`/mini-apps/${app.id}/members`, { members: [...picked].map(([user_id, role]) => ({ user_id, role: role || null })) })); } catch (e) { onError(e.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-mute">Share this app with the people who use it, and pick what each one does. Only you change how the app works.</p>
      {!people ? <Spin /> : (
        <ul className="space-y-2">
          {people.map((p) => (
            <li key={p.id} className="flex items-center gap-2 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="checkbox" checked={picked.has(p.id)} onChange={(e) => setPicked((m) => { const n = new Map(m); if (e.target.checked) n.set(p.id, ''); else n.delete(p.id); return n; })} />
                <span className="truncate">{p.name}</span>
              </label>
              {picked.has(p.id) && roles.length > 0 && (
                <select value={picked.get(p.id)} onChange={(e) => setPicked((m) => new Map(m).set(p.id, e.target.value))} aria-label={`Role of ${p.name}`} className="rounded-xl border border-stroke bg-surface px-2 py-1 text-xs">
                  <option value="">No role</option>
                  {roles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
                </select>
              )}
            </li>
          ))}
          {!people.length && <li className="text-xs text-mute">Nobody else has Mini apps yet. The master ticks it for people under People.</li>}
        </ul>
      )}
      <button onClick={save} disabled={busy || !people} className={MAIN}>{busy ? <Spin /> : <Check size={15} />} Save who has it</button>
    </div>
  );
}

const TO = (def, to) => (to === 'maker' ? 'you' : to === 'everyone' ? 'everyone' : to === 'added_by' ? 'whoever added it' : to?.startsWith('role:') ? def.roles.find((r) => r.key === to.slice(5))?.name : to?.startsWith('person:') ? `the person in ${to.slice(7)}` : to);
function autoWords(def, a) {
  const t = def.tables.find((x) => x.key === a.when.table);
  const step = (k) => t?.steps.find((s) => s.key === k)?.name;
  const field = (k) => t?.fields.find((f) => f.key === k)?.name;
  const w = a.when;
  const start = w.kind === 'added' ? `a new ${t?.name} entry` : w.kind === 'step' ? `an entry reaches ${step(w.step)}` : w.kind === 'field' ? `${field(w.field)} ${w.value ? `becomes ${w.value}` : 'changes'}`
    : `${field(w.field)} passed${w.days_after ? ` by ${w.days_after} days` : ''}${w.unless_step ? ` and not ${step(w.unless_step)}` : ''}${w.unless_field ? ` and no ${field(w.unless_field)}` : ''}`;
  const does = a.do.map((d) => (d.kind === 'buzz' ? `buzz ${TO(def, d.to)}` : d.kind === 'email' ? `email ${TO(def, d.to)}` : d.kind === 'draft_email' ? `write an email to ${d.to_field ? field(d.to_field) : d.to} (you tap Send)` : `move it to ${step(d.step)}`));
  return `When ${start}: ${does.join(', ')}`;
}

function DesignPane({ app, voiceEnabled, onApp }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [back, setBack] = useState(null);
  const def = app.definition;
  const say = async (text, files) => {
    setBusy(true); setError('');
    try { const r = await postForm(`/mini-apps/${app.id}/design`, text, files); onApp(r.app); } catch (e) { setError(e.message); setBack({ text }); }
    setBusy(false);
  };
  const undo = async () => { setBusy(true); try { onApp((await api.post(`/mini-apps/${app.id}/undo`)).app); } catch (e) { setError(e.message); } setBusy(false); };
  const remove = async () => {
    if (!window.confirm(`Delete "${app.name}" and all its data? This cannot be undone.`)) return;
    try { await api.del(`/mini-apps/${app.id}`); window.location.reload(); } catch (e) { setError(e.message); }
  };
  return (
    <div className="space-y-4">
      <div className="glass space-y-2 rounded-2xl p-3 text-sm">
        <p dir="auto" className="text-mute">{def.about}</p>
        {def.roles.length > 0 && <p><b>Roles:</b> {def.roles.map((r) => r.name).join(', ')}</p>}
        {def.tables.map((t) => (
          <div key={t.key}>
            <p><b>{t.name}:</b> {t.fields.map((f) => f.name).join(', ')}</p>
            {t.steps.length > 0 && <p className="text-xs text-mute">Steps: {t.steps.map((s) => `${s.name}${s.role ? ` (${def.roles.find((r) => r.key === s.role)?.name})` : ''}`).join(' → ')}</p>}
          </div>
        ))}
        {def.automations.length > 0 && (
          <ul className="space-y-1 pt-1 text-xs">{def.automations.map((a) => <li key={a.key} className="flex items-start gap-1.5"><Zap size={12} className="mt-0.5 shrink-0 text-warn" /> <span><b>{a.name}.</b> {autoWords(def, a)}</span></li>)}</ul>
        )}
      </div>
      <div className="space-y-3">
        {app.design.map((t) => <Exchange key={t.id} said={t.said}><p dir="auto" className="text-sm">{t.reply}</p><Changes list={t.changes} /></Exchange>)}
        {busy && <p className="flex items-center gap-2 text-sm text-mute"><Spin size={14} /> Reem is changing the app…</p>}
        <Wrong text={error} />
      </div>
      <div className="-mx-1 rounded-2xl border border-stroke"><Composer busy={busy} voiceEnabled={voiceEnabled} edit={back} placeholder="Change the app: “add a column for supplier”" onSend={say} onVoiceState={() => {}} onError={setError} /></div>
      <div className="flex flex-wrap gap-2">
        {app.can_undo && <button onClick={undo} disabled={busy} className={QUIET}><Undo2 size={13} /> Undo the last change</button>}
        <button onClick={remove} className={`${QUIET} hover:!text-bad`}><Trash2 size={13} /> Delete this app</button>
      </div>
    </div>
  );
}

function EmailsPane({ app, onApp }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-mute">Emails Reem wrote to outside people. Nothing goes out until someone taps Send.</p>
      {app.drafts.map((d) => <Draft key={d.id} app={app} d={d} onApp={onApp} />)}
    </div>
  );
}

function Draft({ app, d, onApp }) {
  const [to, setTo] = useState(d.to_email);
  const [subject, setSubject] = useState(d.subject);
  const [body, setBody] = useState(d.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (fn) => { setBusy(true); setError(''); try { onApp(await fn()); } catch (e) { setError(e.message); } setBusy(false); };
  return (
    <div className="glass space-y-2 rounded-2xl p-3">
      <input value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" className={FIELD} />
      <input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" className={FIELD} />
      <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} aria-label="Email" dir="auto" className={FIELD} />
      <Wrong text={error} />
      <div className="flex gap-2">
        <button disabled={busy} onClick={() => go(() => api.post(`/mini-apps/${app.id}/drafts/${d.id}/send`, { to, subject, body }))} className={MAIN}>{busy ? <Spin /> : <Send size={14} />} Send</button>
        <button disabled={busy} onClick={() => go(() => api.del(`/mini-apps/${app.id}/drafts/${d.id}`))} className={QUIET}><X size={13} /> Drop</button>
        <Mail size={14} className="ml-auto self-center text-mute" />
      </div>
    </div>
  );
}

const HistoryPane = ({ app }) => (
  <ul className="space-y-2 text-sm">
    {app.events.map((e) => (
      <li key={e.id} className="flex items-start gap-2">
        {e.kind === 'auto' ? <Zap size={13} className="mt-1 shrink-0 text-warn" /> : <Check size={13} className="mt-1 shrink-0 text-mute" />}
        <span className="min-w-0"><span dir="auto" className="break-words">{e.text}</span><span className="block text-xs text-mute">{when(e.at)}</span></span>
      </li>
    ))}
    {!app.events.length && <li className="text-mute">Nothing yet.</li>}
  </ul>
);
