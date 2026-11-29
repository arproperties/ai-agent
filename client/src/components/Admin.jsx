import { useEffect, useState } from 'react';
import { Loader2, UserPlus, Ban, ChevronLeft, ExternalLink, Eye, EyeOff, Check, Pencil, AlertTriangle, Star, Search, X, LayoutGrid } from 'lucide-react';
import { api } from '../lib/api';
import { cleanEmail } from '../lib/email';
import Avatar from './Avatar';
import Sheet from './Sheet';
import { ResponsibilitiesEditor } from './Responsibilities';
import HrLink from './HrLink';
import FileAccess from './FileAccess';
import { PersonAiKeys } from './AiKeys';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeMarkRows, markdownComponents } from '../lib/markRows';
import { hideMarkers } from '../lib/replyDoc';

/**
 * One agent, as a card in a grid. The same shape whether it is being picked as the
 * person's own agent or ticked as a shelf - only the corner mark differs, so the two
 * grids read as one screen rather than two unrelated controls.
 */
function AgentCard({ agent, on, label, onClick, main, mainLabel, onMain }) {
  return (
    // A div holding two buttons, not one button: the star is its own control, and a
    // button may not sit inside another.
    <div
      className={`group relative flex items-center overflow-hidden rounded-[1.25rem] border transition-all duration-200 hover:-translate-y-0.5 ${
        on
          ? 'border-p1/50 bg-gradient-to-r from-p1/20 via-p1/[0.07] to-transparent shadow-lg shadow-p1/20'
          : 'border-stroke bg-white/[0.035] hover:border-white/20 hover:bg-white/[0.07]'}`}>
      {/* The chosen card gets the same aurora bloom the background has, so selection
          reads as light rather than as one more outline. */}
      {on && <span aria-hidden className="pointer-events-none absolute -left-6 top-1/2 size-24 -translate-y-1/2 rounded-full bg-p1/30 blur-2xl" />}

      <button onClick={onClick} aria-pressed={on} aria-label={label}
        className="relative flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
        <Avatar icon={agent.icon} color={agent.color} size={42}
          className={`relative transition duration-200 ${on ? 'ring-2 ring-white/25' : 'opacity-65 saturate-50 group-hover:opacity-90 group-hover:saturate-100'}`} />
        <span className={`relative min-w-0 flex-1 truncate text-sm font-medium transition ${on ? 'text-txt' : 'text-mute group-hover:text-txt/80'}`}>
          {agent.name}
          {agent.private && <span className="ml-1.5 text-[11px] font-normal text-mute">private</span>}
        </span>

        <span className={`relative grid size-[18px] shrink-0 place-items-center rounded-full transition ${
          on ? 'bg-gradient-to-br from-p1 to-p2 text-white shadow-md shadow-p1/40' : 'border border-white/15 bg-white/[0.04] group-hover:border-white/30'}`}>
          {on && <Check size={11} strokeWidth={3.5} />}
        </span>
      </button>

      {on && onMain && (
        <button onClick={onMain} aria-pressed={main} aria-label={mainLabel} title={main ? 'Their main agent' : 'Make this their main agent'}
          className={`relative mr-2 grid size-9 shrink-0 place-items-center rounded-full transition hover:bg-white/10 ${main ? 'text-warn' : 'text-mute hover:text-txt'}`}>
          <Star size={16} fill={main ? 'currentColor' : 'none'} />
        </button>
      )}
    </div>
  );
}

// Master's people screen. Everything here is also enforced server-side in
// server/admin.js, behind requireMaster - this is the convenient way in, not the guard.
//
// Assignments carry a mode. The agents the master ticks for a person are written as
// 'chat' - they show in that person's sidebar - and every agent left unticked is
// written as 'knowledge', which hides it while still lending its shelf.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';

function AddPerson({ onAdded, onCancel }) {
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: k === 'email' ? cleanEmail(e.target.value) : e.target.value }); setError(''); };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await api.post('/admin/users', f);
      onAdded(created.id);
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  const field = FIELD;
  return (
    <form onSubmit={submit} className="space-y-2.5 rounded-2xl border border-stroke bg-white/[0.04] p-3.5">
      <input value={f.name} onChange={set('name')} placeholder="Their name" required className={field} />
      <input type="email" value={f.email} onChange={set('email')} placeholder="Their email" required className={field} />
      <input value={f.password} onChange={set('password')} placeholder="A starting password (8+ characters)" minLength={8} required className={field} />
      <p className="text-xs text-mute">You will need to pass this password on to them. They can change it from the sign-in screen.</p>
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} className="flex-1 rounded-full bg-gradient-to-br from-p1 to-p2 py-2 text-sm font-medium text-white disabled:opacity-60">
          {busy ? 'Adding…' : 'Add person'}
        </button>
        <button type="button" onClick={onCancel} className="glass rounded-full px-4 py-2 text-sm text-mute">Cancel</button>
      </div>
    </form>
  );
}

/**
 * The three things about an account that can go wrong after it was made: a misspelt
 * name, the wrong email, a password nobody remembers. Whatever is typed here replaces
 * what is there - except the password, which is left alone when the box stays empty,
 * so saving a name change never quietly locks somebody out.
 */
function EditPerson({ person, isMe, onSaved, onCancel }) {
  const [f, setF] = useState({ name: person.name, email: person.email, password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: k === 'email' ? cleanEmail(e.target.value) : e.target.value }); setError(''); };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.put(`/admin/users/${person.id}`, f);
      onSaved(f.password
        ? `Saved. ${f.name} signs in with the new password from now on, and is signed out everywhere${isMe ? ' except here' : ''}.`
        : 'Saved.');
    } catch (err) { setError(err.message); setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="mt-3 max-w-md space-y-2.5 rounded-2xl border border-stroke bg-white/[0.04] p-3.5">
      <label className="block space-y-1">
        <span className="text-[11px] font-medium tracking-[0.14em] text-mute">NAME</span>
        <input value={f.name} onChange={set('name')} required className={FIELD} />
      </label>
      <label className="block space-y-1">
        <span className="text-[11px] font-medium tracking-[0.14em] text-mute">EMAIL THEY SIGN IN WITH</span>
        <input type="email" value={f.email} onChange={set('email')} required className={FIELD} />
      </label>
      <label className="block space-y-1">
        <span className="text-[11px] font-medium tracking-[0.14em] text-mute">NEW PASSWORD</span>
        <input value={f.password} onChange={set('password')} placeholder="Leave empty to keep the current one"
          minLength={8} autoComplete="new-password" className={FIELD} />
      </label>
      <p className="text-xs leading-relaxed text-mute">
        {f.password
          ? `You will need to pass this password on to ${f.name}. They can change it again from the sign-in screen.`
          : 'Their password stays as it is unless you type a new one.'}
      </p>
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} className="flex-1 rounded-full bg-gradient-to-br from-p1 to-p2 py-2 text-sm font-medium text-white disabled:opacity-60">
          {busy ? 'Saving…' : 'Save details'}
        </button>
        <button type="button" onClick={onCancel} className="glass rounded-full px-4 py-2 text-sm text-mute">Cancel</button>
      </div>
    </form>
  );
}

/**
 * One person's agents. The PUT replaces the whole set, so this edits a local copy of
 * it and sends the end state - which is also why it has to read the current set first.
 */
function PersonDetail({ person, agents, me, onBack, onChanged }) {
  // Which agents this person talks to, in the order they were ticked, and which one of
  // them is their main agent - the one that leads their sidebar. Every other agent
  // lends its shelf automatically - that is the rule, not a per-person choice. The
  // 'knowledge' assignments that carry it are written on save; they are derived
  // rather than picked.
  const [chatIds, setChatIds] = useState([]);
  const [mainId, setMainId] = useState(null);
  const [loaded, setLoaded] = useState(false);
  // Assignments to agents the master does not own - every account still holds its own
  // copy of the starter agents from before agents became master-owned. The grid cannot
  // show them, and saving replaces the whole set, so say so rather than letting one
  // press quietly empty someone's sidebar.
  const [foreign, setForeign] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('agents');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    setLoaded(false);
    api.get(`/admin/users/${person.id}/agents`)
      .then((as) => {
        // Only agents the grid can show: one it cannot show could never be unticked.
        const chat = as.filter((a) => a.mode === 'chat' && agents.some((o) => o.id === a.agent_id));
        setChatIds(chat.map((a) => a.agent_id));
        setMainId((chat.find((a) => a.is_primary) ?? chat[0])?.agent_id ?? null);
        setForeign(as.filter((a) => !agents.some((o) => o.id === a.agent_id)).length);
        setLoaded(true);
      })
      .catch((e) => { setError(e.message); setLoaded(true); });
  }, [person.id]);

  // The main agent is always one of the ticked ones: the first tick becomes it, and
  // unticking it hands the star to whichever was ticked next.
  const toggleChat = (id) => {
    const next = chatIds.includes(id) ? chatIds.filter((x) => x !== id) : [...chatIds, id];
    setChatIds(next);
    setMainId(next.includes(mainId) ? mainId : next[0] ?? null);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.put(`/admin/users/${person.id}/agents`, {
        agents: chatIds.length
          // Their agents, then every other agent as a shelf they may read - except a
          // private one, which is never lent out.
          ? agents.filter((a) => chatIds.includes(a.id) || !a.private).map((a) => (chatIds.includes(a.id)
            ? { agentId: a.id, mode: 'chat', primary: a.id === mainId }
            : { agentId: a.id, mode: 'knowledge', primary: false }))
          : [],
      });
      onChanged();
      setBusy(false);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  const disable = async () => {
    const next = !person.disabled;
    const ask = next
      ? `Disable ${person.name}? They will be signed out everywhere and cannot sign back in. Their files and chats are kept.`
      : `Let ${person.name} sign in again?`;
    if (!confirm(ask)) return;
    try {
      await api.put(`/admin/users/${person.id}/disabled`, { disabled: next });
      onChanged();
    } catch (e) { setError(e.message); }
  };

  // Someone external: none of the company's agents, its team or its screens, only their own
  // things and private agents (server/access.js). Turning it on undoes their company ties
  // at once, so it is asked about first.
  const external = !!person.external;
  const pool = external ? agents.filter((a) => a.private) : agents;
  const setExternal = async () => {
    const ask = external
      ? `Make ${person.name} staff again? You will be able to see their files and chats, as with any staff. Nothing else comes back by itself: tick their agents and modules again afterwards.`
      : `Make ${person.name} external? They will see only their own files, chats and lists, and only private agents. ` +
        'The company agents, company modules, saifsys, team chat and any building they run are taken off now. ' +
        'Their files, chats and memory become private to them: not even you can open them.';
    if (!confirm(ask)) return;
    try {
      await api.put(`/admin/users/${person.id}/external`, { external: !external });
      if (!external) setChatIds((ids) => ids.filter((id) => agents.some((a) => a.id === id && a.private)));
      onChanged();
    } catch (e) { setError(e.message); }
  };

  const chosen = pool.filter((a) => chatIds.includes(a.id));
  const mainAgent = pool.find((a) => a.id === mainId);

  // No Activity tab: reading is still recorded, and each person still sees who looked
  // at their workspace from the eye in their own sidebar - the master just does not get
  // a screen for it here.
  // "AI chats" and "Team chat" sit next to each other, so neither may be called just
  // "Chats": the whole point of the pair is which side of the app a message came from.
  const TABS = [['agents', 'Agents'], ['modules', 'Modules'], ['duties', 'Responsibilities'], ['documents', 'Shelf'], ['conversations', 'AI chats'],
    ['messages', 'Team chat'], ['memory', 'Memory'], ['saifsys', 'saifsys'], ['aikeys', 'AI keys']]
    .filter(([k]) => !external || ['agents', 'modules', 'aikeys'].includes(k)); // the rest is theirs alone, closed to the master too

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Everything on this screen sits in one centred column. On a wide monitor the
          panel is over a thousand pixels across, and a row of controls stretched to
          that width reads as a stripe rather than as a card. */}
      <div className="border-b border-stroke/60 px-4 pb-3 pt-4 md:px-6">
        <div className="mx-auto w-full">
        <div className="flex items-center gap-3">
          <button onClick={onBack} aria-label="Back to everyone" className="-ml-2 grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt md:hidden">
            <ChevronLeft size={20} />
          </button>
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-white/10 text-base font-medium">{person.name[0]?.toUpperCase()}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-light leading-tight">{person.name}</p>
            <p className="truncate text-xs text-mute">{person.email}{person.disabled && ' · disabled'}</p>
            <p className={`truncate text-xs ${activity(person).cold ? 'text-warn' : activity(person).quiet ? 'text-mute' : 'text-ok/80'}`}>
              {[activity(person).label,
                person.asked_7d > 0 ? `${person.asked_7d} asked this week` : 'nothing asked this week',
              ].join(' · ')}
            </p>
          </div>
          {person.role === 'master' && <span className="shrink-0 rounded-full bg-p1/25 px-2.5 py-1 text-[11px] text-p1">master</span>}
          {person.external && <span className="shrink-0 rounded-full bg-warn/20 px-2.5 py-1 text-[11px] text-warn">external</span>}
          {!editing && (
            <button onClick={() => { setEditing(true); setNote(''); }} title="Change their name, email or password"
              aria-label={`Change ${person.name}'s name, email or password`}
              className="grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
              <Pencil size={16} />
            </button>
          )}
        </div>

        {editing ? (
          <EditPerson key={person.id} person={person} isMe={person.id === me.id}
            onSaved={(msg) => { setEditing(false); setNote(msg); onChanged(); }}
            onCancel={() => setEditing(false)} />
        ) : (
          <>
            {note && <p className="mt-2.5 rounded-xl border border-ok/40 bg-ok/10 px-3 py-2 text-xs leading-relaxed text-ok">{note}</p>}
            <div className="-mx-1 mt-3 flex gap-1 overflow-x-auto px-1">
              {TABS.map(([k, l]) => (
                <button key={k} onClick={() => setTab(k)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-sm transition ${tab === k ? 'bg-white/15 text-txt' : 'text-mute hover:bg-white/5'}`}>{l}</button>
              ))}
            </div>
          </>
        )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-safe md:px-6">
        <div className="@container mx-auto w-full space-y-4">

        {tab === 'duties' && <ResponsibilitiesEditor person={person} isMe={person.id === me.id} />}
        {tab === 'memory' && <Memories person={person} />}
        {tab === 'saifsys' && <><HrLink person={person} /><SaifsysModules person={person} /></>}
        {tab === 'modules' && <Modules person={person} />}
        {tab === 'aikeys' && <PersonAiKeys person={person} />}
        {tab === 'documents' && !external && <FileAccess person={person} />}
        {(tab === 'documents' || tab === 'conversations' || tab === 'messages') && <Browse person={person} kind={tab} />}

        {tab === 'agents' && (!loaded ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
          <>
            {person.role !== 'master' && (
              <button onClick={setExternal} aria-pressed={external}
                className={`flex w-full items-center gap-3 rounded-[1.25rem] border p-3 text-left transition ${
                  external ? 'border-warn/50 bg-warn/10' : 'border-stroke bg-white/[0.035] hover:bg-white/[0.07]'}`}>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm font-medium ${external ? 'text-txt' : 'text-mute'}`}>External</span>
                  <span className="block text-xs leading-relaxed text-mute">
                    From outside the company, walled off both ways: they see only their own files, chats and lists, and only private agents. Nobody else sees theirs, not even you.
                  </span>
                </span>
                <span className={`grid size-[18px] shrink-0 place-items-center rounded-full ${
                  external ? 'bg-warn text-white' : 'border border-white/15 bg-white/[0.04]'}`}>
                  {external && <Check size={11} strokeWidth={3.5} />}
                </span>
              </button>
            )}

            {pool.length === 0 && <p className="py-3 text-sm text-mute">
              {external ? 'You have no private agents to give out yet. Tick Private on an agent to give it to someone external.' : 'You have no agents to give out yet.'}
            </p>}

            {pool.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] font-medium tracking-[0.14em] text-mute">THEIR AGENTS</span>
                  <span className="text-[11px] text-mute">tick as many as you like</span>
                </div>
                {/* Container queries, not screen ones: this panel sits beside a
                    sidebar and a people list, so on a tablet the window is wide while
                    the panel is not. Asking the window gave two columns there and cut
                    "Operations Manager" down to "Opera…". One card a row until the
                    panel itself has room for two, three once it is properly wide. */}
                <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @3xl:grid-cols-3">
                  {pool.map((a) => (
                    <AgentCard key={a.id} agent={a} on={chatIds.includes(a.id)} onClick={() => toggleChat(a.id)}
                      label={`Let ${person.name} chat with ${a.name}`}
                      // A star is only a choice when there is more than one to choose from.
                      main={mainId === a.id} onMain={chosen.length > 1 ? () => setMainId(a.id) : undefined}
                      mainLabel={`Make ${a.name} ${person.name}'s main agent`} />
                  ))}
                </div>
                <p className="pt-0.5 text-xs leading-relaxed text-mute">
                  {chosen.length === 0 && `${person.name} has no agent yet, so they cannot start a conversation.`}
                  {chosen.length === 1 && (
                    <>
                      {person.name} chats with {chosen[0].name} — and only {chosen[0].name}.
                      {!external && agents.length > 1 && ` When they ask something it does not know, it reads every other agent's shelf, so nothing you have filed is out of reach. The other agents stay hidden; ${person.name} never sees them.`}
                      {external && ` It reads only ${person.name}'s own files.`}
                      {' '}Tick another to give them more than one.
                    </>
                  )}
                  {chosen.length > 1 && (
                    <>
                      {person.name} chats with {chosen.length} agents, and each question goes to the one that fits it.
                      {mainAgent && ` ${mainAgent.name} is their main agent — it leads their sidebar. Tap a star to change it.`}
                      {!external && chosen.length < agents.length && ` The agents you have not ticked stay hidden, but their shelves are still read in the background.`}
                      {external && ` They read only ${person.name}'s own files.`}
                    </>
                  )}
                </p>
              </div>
            )}

            {foreign > 0 && (
              <p className="rounded-xl border border-warn/40 bg-warn/10 px-3 py-2.5 text-xs leading-relaxed text-warn">
                {person.name} also has {foreign} agent{foreign === 1 ? '' : 's'} that you do not own, left over from before
                agents became yours to hand out. {foreign === 1 ? 'It is' : 'They are'} not listed above, and saving here
                will take {foreign === 1 ? 'it' : 'them'} away — their files stay, moving into their own library.
              </p>
            )}

            {error && <p className="text-sm text-bad">{error}</p>}

            {/* Column-reverse on a phone puts Save under the thumb and the account
                switch below it; from a tablet up they become a footer row, the quiet
                action on the left and the one they came for on the right. */}
            <div className="flex flex-col-reverse gap-2 pt-1 @md:flex-row @md:items-center @md:justify-between">
              {person.id !== me.id ? (
                <button onClick={disable}
                  className="flex w-full items-center justify-center gap-2 rounded-full border border-bad/40 py-2.5 text-sm text-bad hover:bg-bad/10 @md:w-auto @md:px-5">
                  <Ban size={15} /> {person.disabled ? 'Re-enable this account' : 'Disable this account'}
                </button>
              ) : <span className="hidden @md:block" />}

              <button onClick={save} disabled={busy}
                className="w-full rounded-full bg-gradient-to-br from-p1 to-p2 py-2.5 text-sm font-medium text-white shadow-lg shadow-p1/20 transition active:scale-[0.99] disabled:opacity-60 @md:w-auto @md:px-8">
                {busy ? 'Saving…' : 'Save agents'}
              </button>
            </div>
          </>
        ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Reem's own modules: the extra screens this person gets (server/modules.js). A tap saves
 * straight away, and a tick is all a module asks for - nothing else has to be set up
 * for the person first.
 */
function Modules({ person }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/admin/users/${person.id}/modules`).then(setData).catch((e) => { setError(e.message); setData({ modules: [] }); });
  }, [person.id]);

  const toggle = async (key) => {
    const modules = data.modules.map((m) => (m.key === key ? { ...m, on: !m.on } : m));
    setData({ ...data, modules });
    setError('');
    try {
      await api.put(`/admin/users/${person.id}/modules`, { modules: modules.filter((m) => m.on).map((m) => m.key) });
    } catch (e) {
      setError(e.message);
      setData(data); // put the switch back
    }
  };

  if (!data) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  return (
    <>
      <p className="text-sm leading-relaxed text-mute">
        {data.master
          ? 'The master has every module, except any with a switch that can be turned here.'
          : `Tick the modules ${person.name} should have - as many as you like. Each one shows up in their menu the next time they open Reem.`}
      </p>
      {/* One list, settings-style: a thin line between rows and a switch on the right. */}
      <div className="divide-y divide-stroke overflow-hidden rounded-2xl border border-stroke bg-white/[0.02]">
        {data.modules.map((m) => (
          <button key={m.key} onClick={() => (!data.master || m.choosable) && toggle(m.key)} disabled={data.master && !m.choosable}
            role="switch" aria-checked={m.on} title={m.about}
            className="flex w-full items-center gap-4 px-4 py-3 text-left transition hover:bg-white/[0.04] disabled:hover:bg-transparent">
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-sm font-medium ${m.on ? 'text-txt' : 'text-mute'}`}>{m.label}</span>
              <span className="block truncate text-xs text-mute">{m.about}</span>
            </span>
            <span className={`relative h-6 w-10 shrink-0 rounded-full transition ${m.on ? 'bg-p1' : 'bg-white/15'}`}>
              <span className={`absolute top-1 size-4 rounded-full bg-white transition-all ${m.on ? 'left-5' : 'left-1'}`} />
            </span>
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </>
  );
}

/**
 * The saifsys workspaces this person's agents can look into, in the launcher's order.
 * A tap saves straight away - it is one switch per module, with nothing to review first.
 * Modules with nothing connected yet can still be ticked, so access is ready the day
 * they are. What Reem can do in a module (create a booking…) sits inside that module's
 * card once it is ticked, so it reads as part of the module and not a list of its own.
 */
function SaifsysModules({ person }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get(`/admin/users/${person.id}/saifsys`).then(setData).catch((e) => { setError(e.message); setData({ modules: [] }); });
  }, [person.id]);

  const toggle = async (key) => {
    const modules = data.modules.map((m) => (m.key === key ? { ...m, on: !m.on } : m));
    setData({ ...data, modules });
    setError('');
    try {
      await api.put(`/admin/users/${person.id}/saifsys`, { modules: modules.filter((m) => m.on).map((m) => m.key) });
    } catch (e) {
      setError(e.message);
      setData(data); // put the switch back
    }
  };

  const toggleAction = async (key) => {
    const actions = data.actions.map((a) => (a.key === key ? { ...a, on: !a.on } : a));
    setData({ ...data, actions });
    setError('');
    try {
      await api.put(`/admin/users/${person.id}/saifsys-actions`, { actions: actions.filter((a) => a.on).map((a) => a.key) });
    } catch (e) {
      setError(e.message);
      setData(data);
    }
  };

  if (!data) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  return (
    <>
      <p className="text-sm leading-relaxed text-mute">
        {data.master
          ? 'The master sees every saifsys module.'
          : `Tick the saifsys modules ${person.name} can ask Reem about. Anything not ticked, their agents cannot look up. A ticked module shows what Reem can also do there - that needs their company email connected in Reem.`}
      </p>
      <div className="grid items-start gap-2 @md:grid-cols-2">
        {data.modules.map((m) => {
          // What Reem can do in a module lives inside that module's card, and only once it is ticked.
          const actions = m.on || data.master ? (data.actions || []).filter((a) => a.module === m.key) : [];
          return (
            <div key={m.key}
              className={`rounded-[1.25rem] border transition ${
                m.on ? 'border-p1/50 bg-gradient-to-r from-p1/20 via-p1/[0.07] to-transparent' : 'border-stroke bg-white/[0.035] hover:bg-white/[0.07]'}`}>
              <button onClick={() => !data.master && toggle(m.key)} disabled={data.master} aria-pressed={m.on}
                className="flex w-full items-center gap-3 p-3 text-left">
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-sm font-medium ${m.on ? 'text-txt' : 'text-mute'}`}>{m.label}</span>
                  <span className="block truncate text-xs text-mute">{m.connected ? 'Connected' : 'Nothing connected yet'}</span>
                </span>
                <span className={`grid size-[18px] shrink-0 place-items-center rounded-full ${
                  m.on ? 'bg-gradient-to-br from-p1 to-p2 text-white' : 'border border-white/15 bg-white/[0.04]'}`}>
                  {m.on && <Check size={11} strokeWidth={3.5} />}
                </span>
              </button>
              {actions.length > 0 && (
                <div className="border-t border-white/10 px-3 pb-2 pt-2.5">
                  <span className="block text-[11px] uppercase tracking-wider text-mute">Can also do</span>
                  {actions.map((a) => (
                    <button key={a.key} onClick={() => !data.master && toggleAction(a.key)} disabled={data.master} aria-pressed={a.on}
                      className="flex w-full items-center gap-3 py-1.5 text-left">
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${a.on ? 'text-txt' : 'text-mute'}`}>{a.label}</span>
                        <span className="block truncate text-xs text-mute">Asks for approval before every booking</span>
                      </span>
                      <span className={`grid size-[18px] shrink-0 place-items-center rounded-full ${
                        a.on ? 'bg-gradient-to-br from-p1 to-p2 text-white' : 'border border-white/15 bg-white/[0.04]'}`}>
                        {a.on && <Check size={11} strokeWidth={3.5} />}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </>
  );
}

const when = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const exactly = (ts) => (ts ? new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/**
 * How alive an account is, in the few words a list row has space for. Last seen and last
 * question are both taken because they fail in opposite directions: somebody can keep the
 * app open all week without asking anything, and somebody who only reads their files
 * never adds a message. The later of the two is the honest answer to "are they using it".
 */
const DAY = 86400;
function activity(p) {
  const seen = Math.max(p.last_seen_at || 0, p.last_asked_at || 0);
  if (!seen) return { label: 'Never signed in', quiet: false, cold: true };
  const days = Math.floor((Date.now() / 1000 - seen) / DAY);
  return {
    label: days <= 0 ? 'Active today' : days === 1 ? 'Active yesterday'
      : days < 7 ? `Active ${days} days ago` : `Last here ${when(seen)}`,
    quiet: days >= 7,
    cold: false,
  };
}

/** Someone counts as active if they have used the app at all in the last seven days. */
const activeThisWeek = (p) => Math.max(p.last_seen_at || 0, p.last_asked_at || 0) > Date.now() / 1000 - 7 * DAY;

export const ACCESS_WORDS = {
  document: 'opened a file',
  file: 'opened a file',
  conversation: 'read a chat',
  memory: 'looked at the memory',
};

/**
 * Someone else's workspace, read-only. Master can see all of it (spec §2), but nothing
 * on this screen writes: it is for looking, and the person's own app remains the only
 * place it can be changed.
 */
function Browse({ person, kind }) {
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);   // the expanded document or conversation
  const [error, setError] = useState('');
  const base = `/admin/users/${person.id}`;

  useEffect(() => {
    setRows(null); setOpen(null);
    api.get(`${base}/${kind}`).then(setRows).catch((e) => { setError(e.message); setRows([]); });
  }, [person.id, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const expand = async (id) => {
    if (open?.id === id) return setOpen(null);
    setOpen({ id, loading: true });
    try { setOpen({ id, ...(await api.get(`${base}/${kind}/${id}`)) }); }
    catch (e) { setOpen({ id, error: e.message }); }
  };

  if (error) return <p className="py-4 text-sm text-bad">{error}</p>;
  if (rows === null) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  if (!rows.length) return <p className="py-6 text-center text-sm text-mute">Nothing here.</p>;

  return (
    <>
    {/* Said once, at the top, because it is the thing worth knowing before reading:
        the other side of a team chat is not told, and no tick moves. */}
    {kind === 'messages' && (
      <p className="mb-2 flex items-start gap-1.5 text-xs leading-relaxed text-mute">
        <EyeOff size={13} className="mt-0.5 shrink-0" />
        Messages between people. Reading them here changes nothing on their side — no
        blue tick, no unread count, nothing in their activity.
      </p>
    )}
    <ul className="space-y-1.5">
      {rows.map((r) => {
        const showing = open?.id === r.id;
        return (
          <li key={r.id} className="rounded-2xl border border-stroke bg-white/[0.03]">
            <button onClick={() => expand(r.id)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{r.title || r.name || 'Untitled'}</span>
                <span className="block truncate text-xs text-mute">
                  {kind === 'documents'
                    ? [r.folder, r.kind === 'note' && 'note', when(r.doc_date ? null : r.created_at)].filter(Boolean).join(' · ')
                    : kind === 'messages'
                      // A group needs its size to be placed; a one-to-one is already named
                      // after the other person, so the last line said is the useful half.
                      ? [r.kind === 'group' && `${r.people.length} people`, when(r.updated_at), r.preview].filter(Boolean).join(' · ')
                      : when(r.updated_at)}
                </span>
              </span>
              <ChevronLeft size={15} className={`shrink-0 text-mute transition ${showing ? '-rotate-90' : 'rotate-180'}`} />
            </button>

            {showing && (
              <div className="space-y-2 border-t border-stroke/60 px-3 py-2.5 text-sm">
                {open.loading && <Loader2 size={15} className="animate-spin text-mute" />}
                {open.error && <p className="text-bad">{open.error}</p>}

                {kind === 'documents' && open.summary !== undefined && (
                  <>
                    {open.summary && <p className="leading-relaxed text-txt/85">{open.summary}</p>}
                    <p className="text-xs text-mute">{[open.name, open.mime, open.shared && 'shared'].filter(Boolean).join(' · ')}</p>
                    {open.openable && (
                      <a href={`/api${base}/documents/${open.id}/file`} target="_blank" rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-p1 hover:underline">
                        <ExternalLink size={13} /> Open the file
                      </a>
                    )}
                  </>
                )}

                {kind === 'conversations' && open.messages && (
                  open.messages.length
                    // Drawn as the chat itself draws it: the person's words as a bubble on
                    // the right, the agent's reply formatted (headings, tables) on the left,
                    // so a voucher or a table reads as one rather than as raw # and | marks.
                    ? <div className="space-y-4 py-1">{open.messages.map((m) => (m.role === 'user' ? (
                      <div key={m.id} className="flex flex-col items-end">
                        <span className="mb-1 text-[11px] text-mute">{person.name}</span>
                        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg border border-p1/30 bg-gradient-to-br from-p1/30 to-p2/20 px-4 py-2.5">{m.content}</div>
                      </div>
                    ) : (
                      <div key={m.id}>
                        <span className="mb-1 block text-[11px] text-mute">{m.agent_name || 'Assistant'}</span>
                        <div className="md break-words text-[15px]">
                          <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypeMarkRows} components={markdownComponents}>{hideMarkers(m.content || '')}</Markdown>
                        </div>
                      </div>
                    )))}</div>
                    : <p className="text-mute">No messages.</p>
                )}

                {kind === 'messages' && open.messages && (
                  <>
                    {open.kind === 'group' && <p className="text-xs text-mute">{open.people.join(', ')}</p>}
                    {open.more && <p className="text-xs text-mute">The most recent messages. Older ones are not shown.</p>}
                    {open.messages.map((m) => (
                      // A system line ("Sara added Tom") has no sender, and reads as a
                      // note about the chat rather than as something anybody said.
                      m.userName === null
                        ? <p key={m.id} className="py-0.5 text-center text-xs text-mute">{m.body}</p>
                        : (
                          <p key={m.id} className="leading-relaxed">
                            <span className="text-[11px] uppercase tracking-wide text-mute">{m.userName} · {exactly(m.createdAt)}</span>
                            {m.deleted
                              ? <span className="mt-0.5 block italic text-mute">Deleted — gone for everyone, including here.</span>
                              : <>
                                {m.body && <span className="mt-0.5 block whitespace-pre-wrap text-txt/85">{m.body}</span>}
                                {m.file && (
                                  <a href={m.file.url} target="_blank" rel="noreferrer"
                                    className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-p1 hover:underline">
                                    <ExternalLink size={13} /> {m.file.name}
                                  </a>
                                )}
                              </>}
                          </p>
                        )
                    ))}
                  </>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
    </>
  );
}

function Memories({ person }) {
  const [rows, setRows] = useState(null);
  useEffect(() => { api.get(`/admin/users/${person.id}/memories`).then(setRows).catch(() => setRows([])); }, [person.id]);
  if (rows === null) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  if (!rows.length) return <p className="py-6 text-center text-sm text-mute">Nothing learned yet.</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((m) => <li key={m.id} className="rounded-xl bg-white/5 px-3 py-2 text-sm leading-relaxed">{m.text}</li>)}
    </ul>
  );
}

/**
 * The other side of the ledger: shown to the person who was looked at, not the one
 * looking. This is what makes the record an audit trail rather than a diary.
 */
export function MyActivitySheet({ onClose }) {
  const [rows, setRows] = useState(null);
  useEffect(() => { api.get('/access').then(setRows).catch(() => setRows([])); }, []);
  return (
    <Sheet title="Who has looked at your workspace" onClose={onClose}
      icon={<span className="grid size-8 place-items-center rounded-full bg-white/10 text-mute"><Eye size={17} /></span>}>
      {rows === null ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
        <div className="space-y-3">
          <p className="text-sm text-mute">
            Whoever runs this workspace can open your files, chats and memory. Every time they do, it is listed here.
          </p>
          <ul className="space-y-1.5">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2.5 rounded-xl bg-white/5 px-3 py-2 text-sm">
                <Eye size={14} className="shrink-0 text-mute" />
                <span className="flex-1"><b className="font-medium">{r.actor_name || r.actor_email}</b> {ACCESS_WORDS[r.action] || r.action}</span>
                <span className="shrink-0 text-xs text-mute">{exactly(r.created_at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/**
 * What has broken lately. Client crashes and server faults in one list, newest first,
 * because the question being asked is "is something wrong right now", not "which half of
 * the app was it in". Each row names whoever met it, so a fault that only one person
 * hits - one phone, one file, one mailbox - can be traced to them and asked about.
 */
function ProblemsSheet({ onClose }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  useEffect(() => { api.get('/admin/errors').then(setData).catch(() => setData({ errors: [], week: 0 })); }, []);

  return (
    <Sheet title="What has broken" onClose={onClose}
      icon={<span className="grid size-8 place-items-center rounded-full bg-warn/20 text-warn"><AlertTriangle size={16} /></span>}>
      {data === null ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
        <div className="space-y-3">
          <p className="text-sm text-mute">
            {data.errors.length === 0
              ? 'Nothing has gone wrong. Crashes in anybody’s browser and faults on the server both land here.'
              : `${data.week} in the last seven days. Kept for a month, newest first.`}
          </p>
          <ul className="space-y-1.5">
            {data.errors.map((e) => (
              <li key={e.id} className="rounded-2xl border border-stroke bg-white/[0.03]">
                <button onClick={() => setOpen(open === e.id ? null : e.id)} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left">
                  <span className={`mt-1 size-2 shrink-0 rounded-full ${e.source === 'client' ? 'bg-warn' : 'bg-bad'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{e.message}</span>
                    <span className="block truncate text-xs text-mute">
                      {[e.source === 'client' ? 'in the browser' : 'on the server', e.user_name || 'nobody signed in', e.url, exactly(e.created_at)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
                {open === e.id && e.stack && (
                  <pre className="overflow-x-auto border-t border-stroke/60 px-3 py-2.5 text-[11px] leading-relaxed text-mute">{e.stack}</pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/**
 * One module for everybody at once. "Everybody" is the staff: the master has every module
 * already and an external person is never included, so nothing here can hand a company
 * screen to someone outside the company. Each person's own Modules tab still works after.
 */
function EveryoneModulesSheet({ onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get('/admin/modules').then(setData).catch((e) => { setError(e.message); setData({ staff: 0, modules: [] }); });
  useEffect(() => { load(); }, []);

  const put = async (m, body, label) => {
    if (body.everyone === false && !confirm(`Take ${m.label} from all ${data.staff} people? Their own things in it are kept, and you can give it back.`)) return;
    setBusy(`${m.key}:${label}`);
    setError('');
    try {
      await api.put(`/admin/modules/${m.key}`, body);
      await load();
      onChanged?.();
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  return (
    <Sheet title="Modules for everyone" onClose={onClose}
      icon={<span className="grid size-8 place-items-center rounded-full bg-p1/20 text-p1"><LayoutGrid size={16} /></span>}>
      {data === null ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-mute">
            Give a module to all {data.staff} staff in one tap, or take it from all of them. External people are never included.
            Switch on "New people" and everyone you add from now on starts with it.
          </p>
          <div className="divide-y divide-stroke overflow-hidden rounded-2xl border border-stroke bg-white/[0.02]">
            {data.modules.map((m) => {
              const all = data.staff > 0 && m.have >= data.staff;
              return (
                <div key={m.key} className="space-y-2.5 px-4 py-3">
                  <div className="flex items-start gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{m.label}</span>
                      <span className="block text-xs text-mute">{m.about}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${all ? 'bg-ok/15 text-ok' : m.have ? 'bg-white/10 text-txt' : 'bg-white/[0.06] text-mute'}`}>
                      {all ? 'Everyone' : `${m.have} of ${data.staff}`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button onClick={() => put(m, { everyone: true }, 'give')} disabled={!!busy || all}
                      className="flex items-center gap-1.5 rounded-full bg-p1 px-3.5 py-1.5 text-xs font-medium text-white transition active:scale-95 disabled:opacity-40">
                      {busy === `${m.key}:give` ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Give to all
                    </button>
                    <button onClick={() => put(m, { everyone: false }, 'take')} disabled={!!busy || !m.have}
                      className="flex items-center gap-1.5 rounded-full border border-stroke px-3.5 py-1.5 text-xs text-mute transition hover:text-bad active:scale-95 disabled:opacity-40">
                      {busy === `${m.key}:take` ? <Loader2 size={13} className="animate-spin" /> : <Ban size={13} />} Take from all
                    </button>
                    <span className="flex-1" />
                    <button onClick={() => put(m, { newPeople: !m.newPeople }, 'new')} disabled={!!busy}
                      role="switch" aria-checked={m.newPeople} title="Everyone you add from now on starts with this module"
                      className="flex items-center gap-2 text-xs text-mute disabled:opacity-60">
                      New people
                      <span className={`relative h-6 w-10 shrink-0 rounded-full transition ${m.newPeople ? 'bg-p1' : 'bg-white/15'}`}>
                        <span className={`absolute top-1 size-4 rounded-full bg-white transition-all ${m.newPeople ? 'left-5' : 'left-1'}`} />
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {error && <p className="text-sm text-bad">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

/**
 * Master's people screen. A full-screen panel like the Shelf rather than a dialog: it
 * holds somebody's whole workspace - their files, chats, memory and the record of what
 * has been read - and that is more than a modal should carry. On a wide screen the
 * list stays beside the person so moving between people does not mean closing anything;
 * on a phone the list hands over to the detail and a back arrow returns.
 */
export default function AdminPage({ agents, me, onBack }) {
  const [people, setPeople] = useState(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(null);
  const [problems, setProblems] = useState(false);
  const [everyone, setEveryone] = useState(false);
  const [modulesSeen, setModulesSeen] = useState(0); // remounts an open person so their Modules tab shows the change
  const [broken, setBroken] = useState(0); // faults in the last week
  const [q, setQ] = useState('');
  const load = () => api.get('/admin/users').then(setPeople);
  useEffect(() => { load(); api.get('/admin/errors').then((r) => setBroken(r.week)).catch(() => {}); }, []);

  const person = open && people?.find((p) => p.id === open);
  // By name or email, whichever the master remembers them by.
  const needle = q.trim().toLowerCase();
  const shown = needle ? (people || []).filter((p) => `${p.name} ${p.email || ''}`.toLowerCase().includes(needle)) : people || [];

  return (
    <div className="sky absolute inset-0 z-20 flex flex-col">
      {/* The panel paints solid over the chat, so it carries its own field. */}
      <header className="flex items-center gap-2 border-b border-stroke/60 px-4 py-3 pt-safe md:px-6">
        <button onClick={onBack} aria-label="Back" className="-ml-2 grid size-10 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
          <ChevronLeft size={22} />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-light leading-tight">People</h1>
          <p className="text-xs text-mute">
            {people
              ? `${people.length} with an account · ${people.filter(activeThisWeek).length} here this week`
              : 'Loading…'}
          </p>
        </div>
        {/* Only when there is something to see. A permanent "0 problems" button is a
            thing to learn to ignore, and then it is ignored on the day it says 3. */}
        {broken > 0 && (
          <button onClick={() => setProblems(true)} title="What has broken lately"
            className="flex items-center gap-2 rounded-full border border-warn/40 bg-warn/10 px-3.5 py-2 text-sm text-warn transition active:scale-95">
            <AlertTriangle size={16} /> {broken}
          </button>
        )}
        <button onClick={() => setEveryone(true)} title="Give a module to everyone at once"
          className="flex items-center gap-2 rounded-full border border-stroke px-3.5 py-2 text-sm text-mute transition hover:text-txt active:scale-95">
          <LayoutGrid size={16} /> <span className="hidden sm:inline">Modules</span>
        </button>
        <button onClick={() => { setAdding(true); setOpen(null); }}
          className="flex items-center gap-2 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 transition active:scale-95">
          <UserPlus size={16} /> Add
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className={`min-h-0 w-full shrink-0 overflow-y-auto border-stroke/60 p-3 md:block md:w-64 md:border-r xl:w-80 ${person || adding ? 'hidden' : 'block'}`}>
          {people === null ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
            <ul className="space-y-1.5">
              <li className="mb-2 flex items-center gap-2 rounded-full border border-stroke bg-white/[0.04] px-3 focus-within:border-p1/60">
                <Search size={15} className="shrink-0 text-mute" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people"
                  className="w-full bg-transparent py-2 text-sm outline-none placeholder:text-mute/70" />
                {q && <button onClick={() => setQ('')} aria-label="Clear search" className="text-mute hover:text-txt"><X size={15} /></button>}
              </li>
              {needle && shown.length === 0 && <li className="px-2 py-4 text-sm text-mute">Nobody matches "{q.trim()}".</li>}
              {shown.map((p) => {
                const active = p.id === open;
                return (
                  <li key={p.id}>
                    <button onClick={() => { setOpen(p.id); setAdding(false); }}
                      className={`flex w-full items-center gap-3 rounded-2xl border px-3 py-3 text-left transition ${active ? 'border-p1/60 bg-p1/10' : 'border-stroke bg-white/[0.03] hover:bg-white/[0.07]'}`}>
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/10 text-sm font-medium">{p.name[0]?.toUpperCase()}</span>
                      {/* The name, and under it whether the account is being used. The
                          agent count used to sit there and was taken out because it was
                          the same number for everybody; this line differs per person,
                          and it is the one thing this screen could not tell you before:
                          who was handed an account and never came back. */}
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm">{p.name}</span>
                          {p.role === 'master' && <span className="shrink-0 rounded-full bg-p1/25 px-2 py-0.5 text-[10px] text-p1">master</span>}
                          {p.external && <span className="shrink-0 rounded-full bg-warn/20 px-2 py-0.5 text-[10px] text-warn">external</span>}
                          {p.disabled && <span className="shrink-0 rounded-full bg-bad/20 px-2 py-0.5 text-[10px] text-bad">disabled</span>}
                        </span>
                        <span className={`block truncate text-xs ${activity(p).cold ? 'text-warn' : activity(p).quiet ? 'text-mute' : 'text-ok/80'}`}>
                          {[activity(p).label, p.asked_7d > 0 && `${p.asked_7d} asked this week`].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <ChevronLeft size={15} className="shrink-0 rotate-180 text-mute md:hidden" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className={`min-h-0 min-w-0 flex-1 flex-col ${person || adding ? 'flex' : 'hidden md:flex'}`}>
          {adding ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
              <div className="mx-auto max-w-md space-y-3">
                <h2 className="text-lg font-light">Add a person</h2>
                <AddPerson onAdded={(id) => { setAdding(false); load().then(() => setOpen(id ?? null)); }} onCancel={() => setAdding(false)} />
              </div>
            </div>
          ) : person ? (
            <PersonDetail key={`${person.id}:${modulesSeen}`} person={person} agents={agents} me={me} onBack={() => setOpen(null)} onChanged={load} />
          ) : (
            <div className="hidden flex-1 flex-col items-center justify-center gap-2 px-8 text-center md:flex">
              <span className="grid size-16 place-items-center rounded-3xl bg-gradient-to-br from-emerald-400/25 to-p1/10 text-emerald-300"><UserPlus size={28} strokeWidth={1.4} /></span>
              <p className="text-sm text-mute">Pick someone to see what they have and what they can use.</p>
            </div>
          )}
        </section>
      </div>
      {problems && <ProblemsSheet onClose={() => setProblems(false)} />}
      {everyone && <EveryoneModulesSheet onClose={() => setEveryone(false)} onChanged={() => setModulesSeen((n) => n + 1)} />}
    </div>
  );
}
