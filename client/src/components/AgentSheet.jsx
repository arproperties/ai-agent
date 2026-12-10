import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Check, ChevronDown, ChevronRight, Lightbulb, MessageSquare, Plus, Scale, Sparkles, Trash2 } from 'lucide-react';
import Page from './Page';
import { CaseBrief, CaseHomeBody } from './CaseHome';
import Picker from './Picker';
import { FilesPanel } from './Knowledge';
import Avatar, { AGENT_ICONS, AGENT_COLORS } from './Avatar';
import TalkingFace, { STYLES as FACE_STYLES, SKINS as FACE_SKINS } from './TalkingFace';
import { pastePlain } from '../lib/pastePlain.js';

const field = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';
const label = 'mb-1.5 block text-xs font-medium tracking-wide text-mute';

/**
 * What an agent looks like to someone who was given it rather than made it: its name, its
 * case, its persona to read, and nothing to press. Every control in the editable version is
 * refused by the server for a non-master, so offering them would only ever produce an error.
 */
/**
 * "Works only on case", for the person an agent was given to: they know which case each of
 * their attorneys is for. The server refuses it for an agent other people use too.
 */
function CaseField({ agent, onSaved }) {
  const [number, setNumber] = useState(agent.case_number || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setMsg('');
    try { onSaved(await api.put(`/agents/${agent.id}/case`, { case_number: number })); } catch (err) { setMsg(err.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={save}>
      <label className={label}>WORKS ONLY ON CASE</label>
      <div className="flex gap-2">
        <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Case number, e.g. E-205791. Empty = any chat" className={field} />
        <button disabled={busy || number.trim() === (agent.case_number || '')}
          className="shrink-0 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 text-sm font-medium text-white disabled:opacity-40">{busy ? 'Saving…' : 'Save'}</button>
      </div>
      <p className="mt-1 text-xs text-mute">Every chat about this case goes to {agent.name}, and it answers nothing else. Tapping it opens the case.</p>
      {msg && <p className="mt-1 text-sm text-bad">{msg}</p>}
    </form>
  );
}

function PersonaReadOnly({ agent, onSaved }) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Avatar icon={agent.icon} color={agent.color} size={48} />
        <div className="min-w-0">
          <p className="truncate text-lg font-light">{agent.name}</p>
          <p className="text-xs text-mute">{agent.case_number ? `Works only on case ${agent.case_number}` : 'One of your agents'}</p>
        </div>
      </div>
      <CaseField agent={agent} onSaved={onSaved} />
      {agent.case_number && (
        <p className="rounded-xl bg-p1/10 px-3 py-2.5 text-sm text-txt/90">
          Every chat about case {agent.case_number} goes to {agent.name}, and {agent.name} answers nothing else.
          A chat you start with it is about this case, even if you do not type the number.
        </p>
      )}
      {agent.persona && (
        <div>
          <span className={label}>WHAT IT DOES · ITS INSTRUCTIONS</span>
          <p className="max-h-[40dvh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-white/5 px-3 py-2.5 text-sm leading-relaxed text-txt/85">{agent.persona}</p>
        </div>
      )}
      {agent.starters?.length > 0 && (
        <div>
          <span className={label}>THINGS TO ASK IT</span>
          <ul className="space-y-1.5">
            {agent.starters.map((q) => (
              <li key={q} className="rounded-xl bg-white/5 px-3 py-2 text-sm text-txt/85">{q}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-mute">Agents are set up for you. Ask whoever runs this workspace if you need a change.</p>
    </div>
  );
}

function Toggle({ on, onClick, title, children }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={onClick}
      className={`flex w-full items-start gap-3 rounded-2xl border p-3 text-left transition ${on ? 'border-p1/50 bg-p1/10' : 'border-stroke bg-white/[0.03] hover:bg-white/[0.06]'}`}>
      <span className={`mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-md transition ${on ? 'bg-gradient-to-br from-p1 to-p2 text-white' : 'border border-white/20'}`}>
        {on && <Check size={12} strokeWidth={3.5} />}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs leading-relaxed text-mute">{children}</span>
      </span>
    </button>
  );
}

const hours = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : `${Math.round(s / 60)}m`);
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const ago = (t) => (t ? new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

/**
 * The cases this person has worked on with the case agent (server/caseFocus.js agentCases):
 * what they open the agent to see. A case opens to its chats; one tap goes back into one.
 */
function CasesTab({ agent, onOpenChat, onOpenCase }) {
  const [cases, setCases] = useState(null);
  const [open, setOpen] = useState(null); // the case key shown with its chats
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/case-focus/agent/${agent.id}/cases`).then(setCases).catch((e) => { setError(e.message); setCases([]); });
  }, [agent.id]);

  if (!cases) return <p className="text-sm text-mute">Loading cases…</p>;
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => onOpenChat(null, `@${agent.name} `)}
        className="flex w-full items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 py-2.5 text-sm font-medium text-white">
        <Plus size={15} /> New case chat
      </button>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!cases.length && !error && (
        <p className="text-sm text-mute">No cases yet. Start a chat and name the case number, or attach its file, and it will appear here.</p>
      )}
      {cases.map((c) => (
        <div key={c.key} className="rounded-2xl border border-stroke bg-white/[0.03]">
          <button type="button" onClick={() => setOpen(open === c.key ? null : c.key)} className="w-full p-3 text-left">
            <div className="flex items-center gap-2">
              <Scale size={15} className="shrink-0 text-p1" />
              <span className="font-medium">{c.number}</span>
              <ChevronDown size={14} className={`ml-auto shrink-0 text-mute transition ${open === c.key ? 'rotate-180' : ''}`} />
            </div>
            {(c.partyA || c.partyB || c.title) && (
              <p className="mt-1 text-sm text-txt/85">{c.partyA || c.partyB ? `${c.partyA || '?'} vs ${c.partyB || '?'}` : c.title}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
              <span>{c.chats.length} {c.chats.length === 1 ? 'chat' : 'chats'}</span>
              <span>{c.files} {c.files === 1 ? 'file' : 'files'}</span>
              {c.seconds > 0 && <span>{hours(c.seconds)} spent</span>}
              {c.next && <span className="text-p1">Next: {c.next.what} · {day(c.next.due)}</span>}
              {c.suggestion && <span className="text-p1">Brief update waiting</span>}
            </div>
          </button>
          {open === c.key && (
            <CaseBrief c={c} onChange={(b) => setCases((all) => all.map((x) => (x.key === c.key ? { ...x, ...b } : x)))} />
          )}
          {open === c.key && (
            <div className="rise space-y-1 border-t border-stroke/60 p-2">
              <button type="button" onClick={() => onOpenCase(c.key)}
                className="flex w-full items-center gap-2 rounded-xl bg-p1/10 px-2.5 py-2 text-left text-sm font-medium text-p1 hover:bg-p1/20">
                <Scale size={14} /> <span className="flex-1">Open case: files, dates, time</span> <ChevronRight size={14} />
              </button>
              {c.chats.map((ch) => (
                <button type="button" key={ch.id} onClick={() => onOpenChat(ch.id)}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-white/5">
                  <MessageSquare size={14} className="shrink-0 text-mute" />
                  <span className="min-w-0 flex-1 truncate">{ch.title}</span>
                  <span className="shrink-0 text-xs text-mute">{ago(ch.updated_at)}</span>
                </button>
              ))}
              <button type="button" onClick={() => onOpenChat(null, `Case ${c.number}: `)}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm text-p1 hover:bg-p1/10">
                <Plus size={14} /> New chat on this case
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * The rules the master taught this agent from chat (server/lessons.js), and the ones every
 * agent follows. Removing one is a No too: Reem will not offer it again. Master only.
 */
function RulesTab({ agent }) {
  const [rules, setRules] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/lessons/agent/${agent.id}`).then(setRules).catch((e) => { setError(e.message); setRules({ own: [], all: [] }); });
  }, [agent.id]);

  const remove = async (l) => {
    if (!confirm(`Remove this rule?\n\n“${l.rule}”\n\nReem will not offer it again.`)) return;
    setError('');
    try {
      await api.del(`/lessons/${l.id}`);
      setRules((r) => ({ own: r.own.filter((x) => x.id !== l.id), all: r.all.filter((x) => x.id !== l.id) }));
    } catch (e) { setError(e.message); }
  };

  if (!rules) return <p className="text-sm text-mute">Loading rules…</p>;
  const row = (l, from) => (
    <div key={l.id} className="flex items-start gap-2 rounded-2xl border border-stroke bg-white/[0.03] p-3 text-sm">
      <Lightbulb size={15} className="mt-0.5 shrink-0 text-p1" />
      <div className="min-w-0 flex-1">
        <p>{l.rule}</p>
        {from && <p className="mt-0.5 text-xs text-mute">From All agents</p>}
      </div>
      <button type="button" onClick={() => remove(l)} aria-label="Remove rule" className="shrink-0 rounded-full p-1 text-mute hover:text-bad">
        <Trash2 size={15} />
      </button>
    </div>
  );
  const total = rules.own.length + rules.all.length;
  return (
    <div className="space-y-2">
      <p className="text-sm text-mute">{agent.name} follows these in every chat, with everyone.</p>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!total && <p className="text-sm text-mute">None yet. When you correct this agent in a chat, Reem offers to learn it as a rule.</p>}
      {rules.own.map((l) => row(l, false))}
      {rules.all.map((l) => row(l, true))}
      {total >= 50 && <p className="text-xs text-mute">Only the newest 50 rules are used in a chat.</p>}
    </div>
  );
}

const FACE_NAMES = { ghutra: 'Ghutra', shayla: 'Shayla', short: 'Short hair', long: 'Long hair' };

// The face that talks while this agent's replies are read aloud. Nothing picked = Auto, the
// face Reem chose from the agent's number, which everyone has been seeing so far.
function FaceField({ f, agentId, onPick }) {
  const base = { id: agentId, name: f.name, color: f.color };
  const btn = (on) => `rounded-2xl p-1 transition ${on ? 'ring-2 ring-p1 bg-p1/10' : 'opacity-75 hover:opacity-100'}`;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs font-medium tracking-wide text-mute">FACE · when it reads aloud</span>
        <button type="button" onClick={() => onPick({ face_style: null, face_skin: null })}
          className={`rounded-full px-2.5 py-0.5 text-xs transition ${f.face_style == null && f.face_skin == null ? 'bg-p1/20 text-p1' : 'text-mute hover:text-txt'}`}>
          Auto
        </button>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {FACE_STYLES.map((style) => (
          <button type="button" key={style} onClick={() => onPick({ face_style: style })} aria-pressed={f.face_style === style}
            className={`${btn(f.face_style === style)} flex flex-col items-center gap-1`}>
            <TalkingFace agent={{ ...base, face_style: style, face_skin: f.face_skin }} state="paused" size={64} className="h-auto w-full max-w-16" />
            <span className="text-[11px] text-mute">{FACE_NAMES[style]}</span>
          </button>
        ))}
      </div>
      <div className="mt-2.5 flex items-center gap-2.5">
        <span className="text-xs text-mute">Skin</span>
        {FACE_SKINS.map(([tone], i) => (
          <button type="button" key={tone} onClick={() => onPick({ face_skin: i })} aria-label={`Skin tone ${i + 1}`} aria-pressed={f.face_skin === i}
            style={{ background: tone }}
            className={`size-6 rounded-full transition ${f.face_skin === i ? 'ring-2 ring-white ring-offset-2 ring-offset-surface' : 'opacity-75 hover:opacity-100'}`} />
        ))}
      </div>
    </div>
  );
}

function PersonaTab({ agent, config, onSaved }) {
  const [f, setF] = useState({
    name: agent.name || '', icon: agent.icon || 'sparkles', color: agent.color || 'violet', persona: agent.persona || '',
    model: agent.model || config.models[0]?.id, voice: agent.voice || 'alloy',
    starters: (agent.starters || []).join('\n'),
    private: !!agent.private,
    handles_cases: !!agent.handles_cases,
    case_number: agent.case_number || '',
    face_style: agent.face_style || null,
    face_skin: agent.face_skin ?? null,
  });
  const [picker, setPicker] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(''); // '' | 'draft' | 'save'
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const draft = async () => {
    setBusy('draft'); setError('');
    try {
      const d = await api.post('/agents/draft', { name: f.name, persona: f.persona });
      setF({ ...f, ...d, starters: d.starters.join('\n') });
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy('save');
    const body = { ...f, starters: f.starters.split('\n').map((s) => s.trim()).filter(Boolean) };
    try {
      onSaved(agent.id ? await api.put(`/agents/${agent.id}`, body) : await api.post('/agents', body));
    } catch (err) { setError(err.message); setBusy(''); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${agent.name} and its files?`)) return;
    try {
      await api.del(`/agents/${agent.id}`);
      onSaved(null, true);
    } catch (e) { setError(e.message); }
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => setPicker(!picker)} aria-label="Change icon" title="Change icon" className="relative shrink-0">
          <Avatar icon={f.icon} color={f.color} size={48} />
          <span className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full border-2 border-surface bg-hi/90 text-surface">
            <ChevronDown size={12} strokeWidth={2.5} />
          </span>
        </button>
        <input value={f.name} onChange={set('name')} required placeholder="Agent name, e.g. Marketing Pro" className={field} />
      </div>

      {picker && (
        <div className="rise rounded-2xl border border-stroke bg-white/[0.03] p-2">
          <div className="grid grid-cols-8 gap-1">
            {Object.entries(AGENT_ICONS).map(([k, Cmp]) => (
              <button type="button" key={k} onClick={() => setF({ ...f, icon: k })} aria-label={k}
                className={`grid aspect-square place-items-center rounded-xl transition ${f.icon === k ? 'bg-white/15 text-hi ring-1 ring-p1/70' : 'text-mute hover:bg-white/10 hover:text-txt'}`}>
                <Cmp size={17} strokeWidth={1.75} />
              </button>
            ))}
          </div>
          <div className="mt-2 flex justify-center gap-2.5 border-t border-stroke/60 pt-2.5">
            {Object.entries(AGENT_COLORS).map(([k, cls]) => (
              <button type="button" key={k} onClick={() => setF({ ...f, color: k })} aria-label={`${k} colour`}
                className={`size-6 rounded-full bg-gradient-to-br transition ${cls} ${f.color === k ? 'ring-2 ring-white ring-offset-2 ring-offset-surface' : 'opacity-70 hover:opacity-100'}`} />
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs font-medium tracking-wide text-mute">WHAT DOES IT DO?</span>
          <button type="button" onClick={draft} disabled={!!busy}
            className="flex items-center gap-1.5 rounded-full bg-p1/15 px-3 py-1 text-xs text-p1 transition hover:bg-p1/25 disabled:opacity-50">
            <Sparkles size={13} /> {busy === 'draft' ? 'Writing…' : f.persona.length > 150 ? 'Improve' : 'Write it for me'}
          </button>
        </div>
        <textarea onPaste={pastePlain} value={f.persona} onChange={set('persona')} rows={4}
          placeholder="One line is enough, e.g. “Helps me with Instagram marketing for my real estate company”. Then tap Write it for me."
          className={`${field} resize-none leading-relaxed`} />
      </div>

      <Toggle on={f.private} onClick={() => setF({ ...f, private: !f.private })} title="Private agent">
        Only the people you tick it for in People can use it. Nobody else sees it or reads its shelf,
        and your own chats use it only when you type @{f.name || 'its name'}.
      </Toggle>
      <div>
        <label className={label}>WORKS ONLY ON CASE</label>
        <input value={f.case_number} onChange={set('case_number')} placeholder="Case number, e.g. E-205791. Empty = any chat" className={field} />
        <p className="mt-1 text-xs text-mute">
          Every chat about this case goes to {f.name || 'this agent'}, and it answers nothing else. Tapping it opens the case.
        </p>
      </div>
      <Toggle on={f.handles_cases} onClick={() => setF({ ...f, handles_cases: !f.handles_cases })} title="Handles case chats">
        Every chat about a case goes to {f.name || 'this agent'} and stays with it. Only one agent can have this;
        ticking it here takes it off any other.
      </Toggle>

      <FaceField f={f} agentId={agent.id} onPick={(k) => setF({ ...f, ...k })} />

      <button type="button" onClick={() => setMore(!more)} className="flex items-center gap-1 text-xs text-mute hover:text-txt">
        <ChevronDown size={14} className={`transition ${more ? 'rotate-180' : ''}`} /> More options
      </button>
      {more && (
        <div className="rise space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>MODEL</label>
              <Picker value={f.model} onChange={(value) => set('model')({ target: { value } })}
                options={config.models.map((m) => ({ value: m.id, label: m.label }))} searchPlaceholder="Search models" />
            </div>
            <div>
              <label className={label}>VOICE</label>
              <Picker value={f.voice} onChange={(value) => set('voice')({ target: { value } })}
                options={config.voices.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1) }))} searchPlaceholder="Search voices" />
            </div>
          </div>
          <div>
            <label className={label}>QUICK PROMPTS · one per line</label>
            <textarea onPaste={pastePlain} value={f.starters} onChange={set('starters')} rows={3} className={`${field} resize-none`} />
          </div>
        </div>
      )}

      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex gap-3">
        {agent.id && (
          <button type="button" onClick={remove} className="rounded-full border border-bad/40 px-5 py-2.5 text-sm text-bad hover:bg-bad/10">Delete</button>
        )}
        <button disabled={!!busy} className="flex-1 rounded-full bg-gradient-to-br from-p1 to-p2 py-2.5 font-medium text-white disabled:opacity-50">
          {busy === 'save' ? 'Saving…' : agent.id ? 'Save changes' : 'Create agent'}
        </button>
      </div>
    </form>
  );
}

// An agent is a full page, not a popup: a case's brief, chats and files need the whole screen,
// which a dialog does not give on a tablet.
export default function AgentSheet({ agent, config, me, modules = [], onClose, onSaved, onOpenChat, onOpenCase, onOpenShelf }) {
  // An agent opens on its work, not its settings: an agent bound to a case opens on that case
  // (all of it), any other on the cases discussed with it.
  const cases = agent.id && modules.includes('case_focus');
  const first = cases ? (agent.case_key ? [['case', `Case ${agent.case_number}`]] : [['cases', 'Cases']]) : [];
  // A bound agent's own files are listed and uploaded on its case tab: one place for files.
  const tabs = agent.id ? [...first, ['persona', 'About'], ...(me?.role === 'master' ? [['rules', 'Rules']] : []),
    ...(first[0]?.[0] === 'case' ? [] : [['files', 'Agent files']])] : [];
  const [tab, setTab] = useState(first[0]?.[0] || 'persona');
  return (
    <Page onBack={onClose}
      title={<span className="flex min-w-0 items-center gap-2.5">
        {agent.id && <Avatar icon={agent.icon} color={agent.color} size={32} className="shadow-none" />}
        <span className="truncate">{agent.id ? agent.name : 'New agent'}</span>
      </span>}>
      {tabs.length > 0 && (
        <div className="mx-auto mb-4 grid max-w-6xl rounded-full bg-white/5 p-1 text-sm" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
          {tabs.map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`truncate rounded-full px-2 py-2 transition ${tab === k ? 'bg-white/15 text-txt' : 'text-mute'}`}>{l}</button>
          ))}
        </div>
      )}
      <div className={tab === 'case' ? '' : 'mx-auto max-w-2xl'}>
      {tab === 'case' ? (
        <CaseHomeBody caseKey={agent.case_key} number={agent.case_number} folders={config.folders || []} me={me}
          newChat={`@${agent.name} `} agentId={agent.id} onOpenChat={onOpenChat} onOpenShelf={onOpenShelf} />
      ) : tab === 'cases' ? (
        <CasesTab agent={agent} onOpenChat={onOpenChat} onOpenCase={onOpenCase} />
      ) : tab === 'rules' ? (
        <RulesTab agent={agent} />
      ) : tab === 'persona' ? (
        me?.role === 'master'
          ? <PersonaTab agent={agent} config={config} onSaved={onSaved} />
          : <PersonaReadOnly agent={agent} onSaved={onSaved} />
      ) : (
        <FilesPanel agentId={agent.id} folders={config.folders || []} me={me} hint={`Only ${agent.name} uses these files. They also help Reem know when to pick ${agent.name}.`} />
      )}
      </div>
    </Page>
  );
}
