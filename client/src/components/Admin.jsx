import { useEffect, useState } from 'react';
import { Loader2, UserPlus, Ban, ChevronLeft, ExternalLink, Eye, EyeOff, Check, Pencil, AlertTriangle } from 'lucide-react';
import { api } from '../lib/api';
import Avatar from './Avatar';
import Sheet from './Sheet';
import { byCity } from '../lib/place';
import { ResponsibilitiesEditor } from './Responsibilities';

/**
 * One agent, as a card in a grid. The same shape whether it is being picked as the
 * person's own agent or ticked as a shelf - only the corner mark differs, so the two
 * grids read as one screen rather than two unrelated controls.
 */
function AgentCard({ agent, on, label, onClick }) {
  return (
    <button onClick={onClick} aria-pressed={on} aria-label={label}
      className={`group relative flex items-center gap-3 overflow-hidden rounded-[1.25rem] border p-3 text-left transition-all duration-200 hover:-translate-y-0.5 ${
        on
          ? 'border-p1/50 bg-gradient-to-r from-p1/20 via-p1/[0.07] to-transparent shadow-lg shadow-p1/20'
          : 'border-stroke bg-white/[0.035] hover:border-white/20 hover:bg-white/[0.07]'}`}>
      {/* The chosen card gets the same aurora bloom the background has, so selection
          reads as light rather than as one more outline. */}
      {on && <span aria-hidden className="pointer-events-none absolute -left-6 top-1/2 size-24 -translate-y-1/2 rounded-full bg-p1/30 blur-2xl" />}

      <Avatar icon={agent.icon} color={agent.color} size={42}
        className={`relative transition duration-200 ${on ? 'ring-2 ring-white/25' : 'opacity-65 saturate-50 group-hover:opacity-90 group-hover:saturate-100'}`} />
      <span className={`relative min-w-0 flex-1 truncate text-sm font-medium transition ${on ? 'text-txt' : 'text-mute group-hover:text-txt/80'}`}>
        {agent.name}
      </span>

      <span className={`relative grid size-[18px] shrink-0 place-items-center rounded-full transition ${
        on ? 'bg-gradient-to-br from-p1 to-p2 text-white shadow-md shadow-p1/40' : 'border border-white/15 bg-white/[0.04] group-hover:border-white/30'}`}>
        {on && <Check size={11} strokeWidth={3.5} />}
      </span>
    </button>
  );
}

// Master's people screen. Everything here is also enforced server-side in
// server/admin.js, behind requireMaster - this is the convenient way in, not the guard.
//
// Assignments carry a mode, but this screen only ever writes 'chat'. The other mode,
// 'knowledge', hides the agent while still lending its shelf; nobody wanted the choice,
// and 'chat' is its superset - shelfIds() ignores mode entirely. The column and the
// server still honour both, so the picker can come back without a migration.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';

/** Buildings as the properties they are part of: [{ slug, name, city, buildings }]. One that is part of none is there by its own name. */
function propertiesOf(buildings) {
  const places = new Map();
  for (const b of buildings) {
    const key = b.place || `b${b.id}`;
    if (!places.has(key)) places.set(key, { slug: key, name: b.place || b.name, city: b.city, buildings: [] });
    places.get(key).buildings.push(b);
  }
  return [...places.values()];
}

function AddPerson({ onAdded, onCancel }) {
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [works, setWorks] = useState('manager');
  const [places, setPlaces] = useState(null);
  const [at, setAt] = useState([]); // the properties they work at
  useEffect(() => { api.get('/admin/buildings').then((r) => { const all = propertiesOf(r.buildings); setPlaces(all); if (all.length === 1) setAt([all[0].slug]); }).catch((e) => setError(e.message)); }, []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setError(''); };

  const submit = async (e) => {
    e.preventDefault();
    if (!['higher', 'tester'].includes(works) && !at.length) return setError('Choose the property they work at.');
    setBusy(true);
    try {
      const building_ids = (places || []).filter((p) => at.includes(p.slug)).flatMap((p) => p.buildings.map((b) => b.id));
      const created = await api.post('/admin/users', { ...f, works, building_ids });
      onAdded(created.id);
    } catch (err) { setError(err.message); }
    setBusy(false);
  };

  const field = FIELD;
  const pickPlaces = (
    <div className="space-y-1.5 border-l border-stroke pl-3">
      {!places ? <Loader2 size={16} className="animate-spin text-mute" /> : places.length === 0 ? <p className="text-xs text-mute">Add a property first, in Properties.</p>
        : byCity(places).flatMap((c) => c.places).map((p) => <TickCard key={p.slug} on={at.includes(p.slug)} title={p.name} note={p.city} onClick={() => { setAt(at.includes(p.slug) ? at.filter((x) => x !== p.slug) : [...at, p.slug]); setError(''); }} />)}
    </div>
  );
  return (
    <form onSubmit={submit} className="space-y-2.5 rounded-2xl border border-stroke bg-white/[0.04] p-3.5">
      <input value={f.name} onChange={set('name')} placeholder="Their name" required className={field} />
      <input type="email" value={f.email} onChange={set('email')} placeholder="Their email" required className={field} />
      <input value={f.password} onChange={set('password')} placeholder="A starting password (8+ characters)" minLength={8} required className={field} />
      <p className="text-xs text-mute">You will need to pass this password on to them. They can change it from the sign-in screen.</p>
      <TickCard on={works === 'manager'} title="Property manager" note="Sees only the property you pick" onClick={() => { setWorks('manager'); setError(''); }} />
      {works === 'manager' && pickPlaces}
      <TickCard on={works === 'higher'} title="Higher manager" note="Sees every property, also any added later" onClick={() => { setWorks('higher'); setError(''); }} />
      <TickCard on={works === 'maintenance'} title="Maintenance" note="Gets the work orders of the property you pick, on their phone" onClick={() => { setWorks('maintenance'); setError(''); }} />
      {works === 'maintenance' && pickPlaces}
      <TickCard on={works === 'cleaner'} title="Cleaner" note="Gets the cleanings of the property you pick, on their phone" onClick={() => { setWorks('cleaner'); setError(''); }} />
      {works === 'cleaner' && pickPlaces}
      <TickCard on={works === 'tester'} title="App store tester" note="Opens the whole app with made-up tenants, never ours" onClick={() => { setWorks('tester'); setError(''); }} />
      <p className="text-xs text-mute">{works === 'cleaner'
        ? 'They see only the cleanings given to them: Airbnb units when a guest checks out, units after a move-out, the office, the laundry room. They take photos before and after, and cannot finish without them.'
        : works === 'tester'
        ? 'For the people at Google and Apple who try the app before it goes in the store. They see every screen, but the tenants, the staff and the money in it are made up. They reach nothing of ours, and what they change is gone half an hour after they stop.'
        : works === 'maintenance'
        ? 'They see only the work orders given to them. A new one at their property goes to them by itself: they accept it, say when they are on the way, add photos and notes, and mark it done. The tenant and the manager are told at each step.'
        : `They start with ${works === 'manager' ? 'leasing, tenants, the calendar and the rest a manager needs' : 'every module except Bulk texts'}. They can add, but not edit or delete. You can change all of it on their profile.`}</p>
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
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setError(''); };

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
  // One question, so one piece of state: which agent this person talks to. Every other
  // agent lends its shelf automatically - that is the rule, not a per-person choice, so
  // there is nothing else to ask. The 'knowledge' assignments that carry it are still
  // written on save; they are just derived rather than picked.
  const [chatId, setChatId] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [demoted, setDemoted] = useState(0);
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
        // One chat agent is the rule now, but accounts predating it hold several. Keep
        // the starred one (or the first) and say so before they save - the rest stay
        // reachable as shelves, so nothing anyone filed stops being findable.
        const chat = as.filter((a) => a.mode === 'chat');
        const pick = chat.find((a) => a.is_primary) ?? chat[0] ?? null;
        setChatId(pick?.agent_id ?? null);
        setDemoted(Math.max(0, chat.length - 1));
        setForeign(as.filter((a) => !agents.some((o) => o.id === a.agent_id)).length);
        setLoaded(true);
      })
      .catch((e) => { setError(e.message); setLoaded(true); });
  }, [person.id]);

  const chooseChat = (id) => {
    setChatId((cur) => (cur === id ? null : id));
    setDemoted(0);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.put(`/admin/users/${person.id}/agents`, {
        agents: chatId
          // Their agent, then every other agent as a shelf it may read.
          ? [{ agentId: chatId, mode: 'chat', primary: true },
             ...agents.filter((a) => a.id !== chatId).map((a) => ({ agentId: a.id, mode: 'knowledge', primary: false }))]
          : [],
      });
      setDemoted(0);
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

  const chatAgent = agents.find((a) => a.id === chatId);

  // No Activity tab: reading is still recorded, and each person still sees who looked
  // at their workspace from the eye in their own sidebar - the master just does not get
  // a screen for it here.
  // "AI chats" and "Team chat" sit next to each other, so neither may be called just
  // "Chats": the whole point of the pair is which side of the app a message came from.
  const TABS = [['agents', 'Agents'], ['modules', 'Modules'], ['actions', 'Actions'], ['properties', 'Properties'], ['duties', 'Responsibilities'], ['documents', 'Shelf'], ['conversations', 'AI chats'],
    ['messages', 'Team chat'], ['memory', 'Memory']];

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
          {person.job && <span className="shrink-0 rounded-full bg-p3/20 px-2.5 py-1 text-[11px] text-p3">{person.job === 'cleaner' ? 'cleaner' : 'maintenance'}</span>}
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
        {tab === 'modules' && <AppModules key={person.id} person={person} />}
        {tab === 'actions' && <AppModules key={`a${person.id}`} person={person} kind="actions" />}
        {tab === 'properties' && <PropertyAccess key={`p${person.id}`} person={person} />}
        {(tab === 'documents' || tab === 'conversations' || tab === 'messages') && <Browse person={person} kind={tab} />}

        {tab === 'agents' && (!loaded ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
          <>
            {agents.length === 0 && <p className="py-3 text-sm text-mute">You have no agents to give out yet.</p>}

            {agents.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] font-medium tracking-[0.14em] text-mute">THEIR AGENT</span>
                  <span className="text-[11px] text-mute">pick one</span>
                </div>
                {/* Container queries, not screen ones: this panel sits beside a
                    sidebar and a people list, so on a tablet the window is wide while
                    the panel is not. Asking the window gave two columns there and cut
                    "Operations Manager" down to "Opera…". One card a row until the
                    panel itself has room for two, three once it is properly wide. */}
                <div className="grid grid-cols-1 gap-2.5 @md:grid-cols-2 @3xl:grid-cols-3">
                  {agents.map((a) => (
                    <AgentCard key={a.id} agent={a} on={chatId === a.id} onClick={() => chooseChat(a.id)}
                      label={`Make ${a.name} the agent ${person.name} chats with`} />
                  ))}
                </div>
                <p className="pt-0.5 text-xs leading-relaxed text-mute">
                  {chatAgent ? (
                    <>
                      {person.name} chats with {chatAgent.name} — and only {chatAgent.name}.
                      {agents.length > 1 && ` When they ask something it does not know, it reads every other agent's shelf, so nothing you have filed is out of reach. The other agents stay hidden; ${person.name} never sees them.`}
                      {' '}Tap {chatAgent.name} again to leave them with no agent.
                    </>
                  ) : `${person.name} has no agent yet, so they cannot start a conversation.`}
                </p>
              </div>
            )}

            {demoted > 0 && (
              <p className="rounded-xl border border-warn/40 bg-warn/10 px-3 py-2.5 text-xs leading-relaxed text-warn">
                {person.name} used to chat with {demoted + 1} agents. A person has one now: {chatAgent?.name || 'none yet'}. The rest leave their
                sidebar when you save. Nothing is lost: their files are still read in the background.
              </p>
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
 * Which places in the left menu this person has. A tap saves straight away: it is
 * one switch per place, with nothing to review first. Chats is
 * everyone's, so it is shown ticked and cannot be tapped. With kind "actions" the same
 * cards are what they may change in those places: Add, Edit, Delete (server/actions.js).
 */
const ACCESS_INTRO = {
  modules: { master: 'The master has every module.',
    other: (name) => `Tick what ${name} sees in the left menu. Anything not ticked is hidden from them, and Riley cannot look it up for them. Everyone has Chats.` },
  actions: { master: 'The master may add, edit and delete everything.',
    other: (name) => `Tick what ${name} may do in the parts of the app they have. Seeing is set in Modules.` },
};
function AppModules({ person, kind = 'modules' }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.get(`/admin/users/${person.id}/${kind}`).then(setData).catch((e) => { setError(e.message); setData({ [kind]: [] }); });
  }, [person.id, kind]);

  // One save at a time: the whole end state is sent, so two in flight could land out of order.
  const toggle = async (key) => {
    if (saving) return;
    const list = data[kind].map((m) => (m.key === key ? { ...m, on: !m.on } : m));
    setData({ ...data, [kind]: list });
    setError('');
    setSaving(true);
    try {
      await api.put(`/admin/users/${person.id}/${kind}`, { [kind]: list.filter((m) => m.on).map((m) => m.key) });
    } catch (e) {
      setError(e.message);
      // read it again, so the cards show what the server holds and not a guess
      await api.get(`/admin/users/${person.id}/${kind}`).then(setData).catch(() => setData(data));
    } finally {
      setSaving(false);
    }
  };

  if (!data) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  return (
    <>
      <p className="text-sm leading-relaxed text-mute">
        {data.master ? ACCESS_INTRO[kind].master : ACCESS_INTRO[kind].other(person.name)}
      </p>
      <div className="grid items-start gap-2 @md:grid-cols-2">
        {data[kind].map((m) => {
          const fixed = data.master || m.locked || m.closed;
          const on = m.on && !m.closed; // closed: it shows every property, and they are limited to some
          return (
            <button key={m.key} onClick={() => toggle(m.key)} disabled={fixed || saving} aria-pressed={on}
              className={`flex w-full items-center gap-3 rounded-[1.25rem] border p-3 text-left transition ${
                on ? 'border-p1/50 bg-gradient-to-r from-p1/20 via-p1/[0.07] to-transparent' : 'border-stroke bg-white/[0.035] hover:bg-white/[0.07]'}`}>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-sm font-medium ${on ? 'text-txt' : 'text-mute'}`}>{m.label}</span>
                {m.locked && <span className="block truncate text-xs text-mute">Everyone has this</span>}
                {m.closed && <span className="block text-xs text-mute">Off: it shows every property</span>}
              </span>
              <span className={`grid size-[18px] shrink-0 place-items-center rounded-full ${
                on ? 'bg-gradient-to-br from-p1 to-p2 text-white' : 'border border-white/15 bg-white/[0.04]'}`}>
                {on && <Check size={11} strokeWidth={3.5} />}
              </span>
            </button>
          );
        })}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </>
  );
}

/** One line to tap, with its tick: the look of the Modules cards. */
function TickCard({ on, title, note, disabled, onClick }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={on}
      className={`flex w-full items-center gap-3 rounded-[1.25rem] border p-3 text-left transition ${
        on ? 'border-p1/50 bg-gradient-to-r from-p1/20 via-p1/[0.07] to-transparent' : 'border-stroke bg-white/[0.035] hover:bg-white/[0.07]'}`}>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-medium ${on ? 'text-txt' : 'text-mute'}`}>{title}</span>
        {note && <span className="block text-xs leading-relaxed text-mute">{note}</span>}
      </span>
      <span className={`grid size-[18px] shrink-0 place-items-center rounded-full ${
        on ? 'bg-gradient-to-br from-p1 to-p2 text-white' : 'border border-white/15 bg-white/[0.04]'}`}>
        {on && <Check size={11} strokeWidth={3.5} />}
      </span>
    </button>
  );
}

/** One property: a tap gives or takes all its buildings, and "Pick buildings" is there for only some of them. */
function PlaceTick({ p, disabled, onTick }) {
  const on = p.buildings.filter((b) => b.on).length;
  const all = on === p.buildings.length;
  const [open, setOpen] = useState(on > 0 && !all);
  const many = p.buildings.length > 1;
  return (
    <div className="space-y-1.5">
      <TickCard on={on > 0} title={p.name} note={many ? (on && !all ? `Only ${on} of its ${p.buildings.length} buildings` : `${p.buildings.length} buildings`) : ''} disabled={disabled}
        onClick={() => onTick(p.buildings.map((b) => b.id), !all)} />
      {many && <button type="button" onClick={() => setOpen(!open)} className="px-1 text-xs text-mute underline hover:text-txt">{open ? 'Hide its buildings' : 'Pick buildings'}</button>}
      {open && many && <div className="space-y-1.5 border-l border-stroke pl-3">{p.buildings.map((b) => <TickCard key={b.id} on={b.on} title={b.name} disabled={disabled} onClick={() => onTick([b.id], !b.on)} />)}</div>}
    </div>
  );
}

/**
 * Which properties someone sees (server/buildingAccess.js): every one, or only the buildings
 * ticked here. It holds in every list, file, report and alert, and for Riley. Each tap saves.
 */
function PropertyAccess({ person }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const path = `/admin/users/${person.id}/buildings`;
  useEffect(() => { api.get(path).then(setData).catch((e) => setError(e.message)); }, [path]);

  const save = async (next) => {
    if (saving) return;
    setError('');
    setSaving(true);
    setData(next);
    try {
      setData(await api.put(path, { limited: next.limited, whole: next.whole, building_ids: next.buildings.filter((b) => b.on).map((b) => b.id) }));
    } catch (e) {
      setError(e.message);
      await api.get(path).then(setData).catch(() => setData(data)); // what the server holds, not a guess
    } finally {
      setSaving(false);
    }
  };

  if (!data) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />;
  if (data.master) return <p className="text-sm leading-relaxed text-mute">The master sees every property.</p>;
  // By city, then by property: a tap is the whole property. A building that is part of none is there by its own name.
  const properties = propertiesOf(data.buildings);
  const several = properties.length > 1; // then none is theirs until it is ticked
  const cities = byCity(properties);
  const tick = (ids, on) => save({ ...data, buildings: data.buildings.map((x) => (ids.includes(x.id) ? { ...x, on } : x)) });
  const none = data.limited && !data.buildings.some((b) => b.on);
  return (
    <>
      <p className="text-sm leading-relaxed text-mute">
        Which properties {person.name} sees. It holds for every screen: leases, tenants, texts, the tenant portal, work orders, accounting, reports, documents and activity, and for what Riley can look up for them.
      </p>
      <div className="grid items-start gap-2 @md:grid-cols-2">
        <TickCard on={!data.limited} title="Every property" note="For a higher manager. Also any property added later" disabled={saving}
          onClick={() => data.limited && save({ ...data, limited: false })} />
        <TickCard on={data.limited} title="Only the ones I choose" note="For a property manager. A property added later stays hidden until you tick it" disabled={saving}
          onClick={() => !data.limited && save({ ...data, limited: true, whole: true, buildings: several ? data.buildings.map((b) => ({ ...b, on: false })) : data.buildings })} />
      </div>
      {data.limited && (
        <>
          {none && <p className="rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">No building is ticked, so {person.name} sees no property at all.</p>}
          {cities.map((c) => (
            <div key={c.city} className="space-y-1.5">
              <span className="text-[11px] font-medium tracking-[0.14em] text-mute">{c.city.toUpperCase()}</span>
              <div className="grid items-start gap-2 @md:grid-cols-2">
                {c.places.map((p) => <PlaceTick key={p.slug} p={p} disabled={saving} onTick={tick} />)}
              </div>
            </div>
          ))}
          {data.alone ? <TickCard on={data.whole} title="Also show records with no property chosen" disabled={saving}
            note="Expenses, prospects and the like where nobody picked a building. It goes off by itself once the app has another property."
            onClick={() => save({ ...data, whole: !data.whole })} />
            : <p className="text-xs leading-relaxed text-mute">Records where nobody picked a property show only to you, to higher managers and to whoever added them, because they may be about another property.</p>}
          <p className="text-xs leading-relaxed text-mute">
            What belongs to every property stays with you: a company’s own papers in Documents, the rules and settings, and Zego in Accounts.
          </p>
        </>
      )}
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
                    ? open.messages.map((m) => (
                      <p key={m.id} className="leading-relaxed">
                        <span className="text-[11px] uppercase tracking-wide text-mute">{m.role === 'user' ? person.name : m.agent_name || 'Assistant'}</span>
                        <span className="mt-0.5 block whitespace-pre-wrap text-txt/85">{m.content}</span>
                      </p>
                    ))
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
  const [broken, setBroken] = useState(0); // faults in the last week
  const load = () => api.get('/admin/users').then(setPeople);
  useEffect(() => { load(); api.get('/admin/errors').then((r) => setBroken(r.week)).catch(() => {}); }, []);

  const person = open && people?.find((p) => p.id === open);

  return (
    <div className="sky absolute inset-0 z-20 flex flex-col">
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
        <button onClick={() => { setAdding(true); setOpen(null); }}
          className="flex items-center gap-2 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 transition active:scale-95">
          <UserPlus size={16} /> Add
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className={`min-h-0 w-full shrink-0 overflow-y-auto border-stroke/60 p-3 md:block md:w-64 md:border-r xl:w-80 ${person || adding ? 'hidden' : 'block'}`}>
          {people === null ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : (
            <ul className="space-y-1.5">
              {people.map((p) => {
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
                          {p.job && <span className="shrink-0 rounded-full bg-p3/20 px-2 py-0.5 text-[10px] text-p3">{p.job === 'cleaner' ? 'cleaner' : 'maintenance'}</span>}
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
            <PersonDetail key={person.id} person={person} agents={agents} me={me} onBack={() => setOpen(null)} onChanged={load} />
          ) : (
            <div className="hidden flex-1 flex-col items-center justify-center gap-2 px-8 text-center md:flex">
              <span className="grid size-16 place-items-center rounded-3xl bg-gradient-to-br from-emerald-400/25 to-p1/10 text-emerald-300"><UserPlus size={28} strokeWidth={1.4} /></span>
              <p className="text-sm text-mute">Pick someone to see what they have and what they can use.</p>
            </div>
          )}
        </section>
      </div>
      {problems && <ProblemsSheet onClose={() => setProblems(false)} />}
    </div>
  );
}
