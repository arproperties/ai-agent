import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, whoAmI } from './lib/api';
import Auth from './components/Auth';
import Sidebar from './components/Sidebar';
import Icon from './components/Icon';
import Chat from './components/Chat';
import ChatHistory from './components/ChatHistory';
import AgentSheet from './components/AgentSheet';
import { FilesPage, MemoryPage } from './components/Knowledge';
import EmailPage from './components/EmailSheet';
import AdminPage, { MyActivitySheet } from './components/Admin';
import MessengerPage from './components/Messenger';
import ListsPage from './components/Lists';
import MeetingsPage from './components/Meetings';
import TranscribePage from './components/Transcribe';
import ResponsibilitiesPage from './components/Responsibilities';
import PropertiesPage from './components/Properties';
import LeasingPage from './components/Leasing';
import RegionSettings from './components/RegionSettings';
import SourcesPage from './components/SourcesPage';
import ActivityLogPage from './components/ActivityLogPage';
import AccountsPage from './components/AccountsPage';
import ChecklistsPage from './components/Checklists';
import { useMessenger } from './lib/useMessenger';
import { claimPush, releasePush } from './lib/push';
import { loadRegion, onRegion } from './lib/region';
import { setModules, can, moduleOf } from './lib/modules';
import { CREW, setActions, setCrew } from './lib/actions';
import { NotifyPrompt } from './components/Notifications';
import LocationGate from './components/LocationGate';
import { keepSignIn, unfollow } from './lib/phoneApp';
import MessageToast from './components/MessageToast';
import Orb from './components/Orb';
import { dictateTo } from './lib/dictate';
import { accountLook } from './lib/theme';
import { accountLang } from './lib/say';
import { keepPlace } from './lib/place';
import { setAtPlace } from './lib/at';
import { OnlyThis } from './components/PlaceSwitch';
import VoiceControl from './components/VoiceControl';
import { ChevronLeft } from 'lucide-react';
import { fetched } from './lib/update';

const Tour3D = lazy(() => fetched(() => import('./components/Tour3D'))); // it brings a 3D library with it, fetched only when the Tour is opened
// A screen opened while the Tour is: a window over it, the Tour still moving behind.
const WINDOW = 'tour-window rise absolute inset-2 z-20 isolate flex flex-col overflow-hidden rounded-2xl border border-stroke shadow-2xl shadow-black/40 md:inset-x-8 md:inset-y-6';
// What the window stands on: the Tour, blurred. A layer of its own, so nothing fixed inside a screen is held to the window.
const Frost = () => <div className="pointer-events-none absolute inset-0 -z-10 bg-bg/80 backdrop-blur-xl" />;

// back from the Microsoft sign-in page: /?outlook=connected or /?outlook=error&message=…
const params = new URLSearchParams(window.location.search);
const outlookReturn = params.get('outlook') && { status: params.get('outlook'), message: params.get('message') };
// a notification tapped while Riley was closed: /?chat=12 opens that team chat,
// /?todos=1 opens the list of what is due
const notifiedChat = Number(params.get('chat')) || null;
const notifiedTodos = params.get('todos') === '1';
const notifiedDuties = params.get('responsibilities') === '1'; // the master gave them a new responsibility
const NOTIFIED = ['alerts', 'workorders', 'crew', 'inspections', 'sms', 'portal', 'bookings', 'prospects', 'agenda', 'airbnb', 'bonuses']; // the Leasing screens a notice can open
const notifiedLeasing = NOTIFIED.includes(params.get('leasing')) ? params.get('leasing') : null; // a leasing alert (rent due, overdue, a lease ending), an urgent work order, or a lease just signed
const notifiedLog = params.get('log') === '1'; // somebody reported an answer: it is in the Activity log
const notifiedReminders = params.get('reminders') === '1'; // a reminder from someone else: it waits on the first screen of a new chat
if (outlookReturn || notifiedChat || notifiedTodos || notifiedDuties || notifiedLeasing || notifiedLog) window.history.replaceState(null, '', '/');

const wearLang = (u) => accountLang(u.lang, (lang) => api.put('/auth/lang', { lang }).catch(() => {}));
const START = ['crew', 'workorders', 'bookings', 'agenda', 'tenants', 'applications', 'sms', 'portal'];
export default function App() {
  const [me, setMe] = useState(undefined); // undefined = loading, null = signed out
  const [config, setConfig] = useState({ models: [], voices: [], folders: [], voice: false });
  const [agents, setAgents] = useState([]);
  const [convs, setConvs] = useState([]);
  const [convsLoaded, setConvsLoaded] = useState(false); // an empty list means nothing until it has arrived
  const [expiring, setExpiring] = useState([]); // paperwork running out inside a month
  const [due, setDue] = useState({ todos: [], routines: [], fromOthers: [] }); // reminders that have come round, and routines asking to be done
  const [chat, setChat] = useState({ key: 0, id: null });
  const [drawer, setDrawer] = useState(false);
  const [history, setHistory] = useState(false); // on a phone: the list of chats is showing in place of the chat
  const [editing, setEditing] = useState(null); // agent being edited, or {} for a new one
  const [panel, setPanel] = useState(outlookReturn ? 'email' : notifiedChat ? 'messages' : notifiedTodos ? 'todos' : notifiedDuties ? 'duties' : notifiedLog ? 'activitylog' : notifiedReminders ? null : 'leasing'); // home is Leasing's Overview; null is the chat. 'files' | 'memory' | 'email' | 'people' | 'messages' | 'todos' | 'meetings' | 'transcribe' | 'duties' | 'checklists' | 'chat' (the chat, in a window over the Tour)
  const [tour, setTour] = useState(false); // the Tour is open: it stays, and whatever else is opened is a window over it
  const [ask, setAsk] = useState(null); // a stop the sidebar asked for while the Tour is open, for the Tour to fly to: { stop, sub, n }
  const [leasingTab, setLeasingTab] = useState(notifiedLeasing || 'overview'); // which section of Leasing is open; the sidebar shortcuts set it too
  const [leasingReport, setLeasingReport] = useState('daily'); // which report is open in Leasing's Reports; the sidebar's Reports shortcuts set it
  const [leasingAlert, setLeasingAlert] = useState(''); // which kind of alert Leasing's Alerts is showing ('' is all); the sidebar's Alerts shortcuts set it
  const [jumpToChat, setJumpToChat] = useState(notifiedChat); // a team chat a notification asked for
  const [helper, setHelper] = useState({ open: false, key: 0, id: null }); // Riley floating over whatever screen is open: its own chat, kept while the screens change
  const [dataKey, setDataKey] = useState(0); // goes up when Riley adds something from a chat, so the screen behind is read again
  const signedInBefore = useRef(false); // somebody has been signed in on this page already
  const dm = useMessenger(me); // people-to-people chat: live connection, chat list, unread count

  const chatOpened = useCallback(() => setJumpToChat(null), []);

  // A maintenance or a cleaner's account starts on its jobs (Leasing's Work orders), the rest of the staff on the chat.
  const homeOf = (u) => (CREW.includes(u.job) ? 'leasing' : null);
  const landOnJobs = (u) => { if (CREW.includes(u.job)) setLeasingTab((t) => (t === 'overview' ? 'workorders' : t)); };
  useEffect(() => {
    // Staff start on the chat, the one screen everyone has; the master on the Overview; a notification's screen is
    // kept (the guard below still closes one they do not hold). Set with the person, so nothing is drawn in between.
    whoAmI().then((r) => { if (r.user) { accountLook(r.user.look); wearLang(r.user); keepPlace(r.user.place); } setMe(r.user); if (r.user) signedInBefore.current = true; if (r.user && r.user.role !== 'master') { setPanel((p) => (p === 'leasing' && !notifiedLeasing ? homeOf(r.user) : p)); landOnJobs(r.user); } }).catch(() => setMe(null));
    // One request turned away is not yet somebody signed out: that is asked first.
    const out = () => api.get('/auth/me').then((r) => { if (!r.user) setMe(null); }).catch(() => {});
    window.addEventListener('jarvis:signedout', out);
    return () => window.removeEventListener('jarvis:signedout', out);
  }, []);

  // This device's notifications follow whoever is signed in (see claimPush).
  useEffect(() => { if (me?.id) { claimPush(); keepSignIn(); } }, [me?.id]);
  // The business's currency and time zone: read once signed in, and the screens are drawn again whenever it changes.
  const [, setRegionSeen] = useState(0);
  useEffect(() => { if (me?.id) loadRegion(); return onRegion(() => setRegionSeen((n) => n + 1)); }, [me?.id]);
  // Whatever asked for a screen (a link, a notification, a button, a voice command): one
  // the person does not hold is not opened, and they are left on the chat.
  useEffect(() => {
    if (!me) return;
    const need = moduleOf(panel, leasingTab);
    if (need && !me.modules?.includes(need)) setPanel(null);
    if (tour && !me.modules?.includes('tour')) setTour(false);
  }, [me, panel, leasingTab, tour]);

  // A maintenance or a cleaner's account works from its jobs: that is where it lands, unless something else was asked for.
  useEffect(() => {
    if (!CREW.includes(me?.job)) return;
    setLeasingTab((t) => (t === 'overview' ? 'workorders' : t));
    setPanel((p) => p || 'leasing');
  }, [me?.id]);

  // Somebody with no agent has no chat to start on: they start on the first of their own places instead.
  const loadAgents = useCallback(() => api.get('/agents').then((list) => {
    setAgents(list);
    if (list.length || !me || me.role === 'master') return;
    const first = START.find((tab) => me.modules?.includes(moduleOf('leasing', tab)));
    if (first) setPanel((p) => { if (p === null) setLeasingTab(first); return p || 'leasing'; });
  }), [me?.id]);
  const loadConvs = useCallback(() => api.get('/conversations').then((c) => { setConvs(c); setConvsLoaded(true); }), []);
  // A month ahead, not the Shelf's ninety days: this feeds a badge and one line on the
  // first screen, and both are only worth showing for what has to be acted on now.
  const loadExpiring = useCallback(() => api.get('/documents/expiring?days=30').then(setExpiring).catch(() => {}), []);
  // Only what is actually due: a reminder set for next month is not something to carry a
  // badge about, and a list that is always lit is a list nobody reads. Both lists feed one
  // count, because "what do I have to do" is one question however many tables answer it.
  const loadDue = useCallback(() => Promise.all([
    api.get('/todos/due').catch(() => []),
    api.get('/routines/due').catch(() => []),
    api.get('/team-reminders/inbox').catch(() => []), // what other people have asked of them
  ]).then(([todos, routines, fromOthers]) => setDue({ todos, routines, fromOthers })), []);

  // A notification tapped while Riley was already open somewhere: the service worker
  // brings that window forward rather than starting a second one, and says what the
  // notice was about — a team chat, or the list of what has just fallen due.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const tapped = (e) => {
      if (e.data?.type !== 'notification') return;
      const where = new URL(e.data.url, window.location.origin).searchParams;
      if (where.get('todos') === '1') { setPanel('todos'); loadDue(); return; }
      if (where.get('responsibilities') === '1') { setPanel('duties'); return; }
      if (NOTIFIED.includes(where.get('leasing'))) { setLeasingTab(where.get('leasing')); setPanel('leasing'); return; }
      // A reminder from someone else waits on the first screen of a new chat.
      if (where.get('reminders') === '1') { setChat({ key: Date.now(), id: null }); setPanel(null); loadDue(); return; }
      const id = Number(where.get('chat')) || null;
      if (!id) return;
      setPanel('messages');
      setJumpToChat(id);
    };
    navigator.serviceWorker.addEventListener('message', tapped);
    return () => navigator.serviceWorker.removeEventListener('message', tapped);
  }, [loadDue]);

  useEffect(() => {
    if (!me) return;
    api.get('/config').then((c) => { setConfig(c); dictateTo(c.voice ? '/voice/dictate' : null); });
    loadAgents();
    loadConvs();
    loadExpiring();
    loadDue();
  }, [me, loadAgents, loadConvs, loadExpiring, loadDue]);

  const openChat = (id) => { setChat({ key: Date.now(), id }); setDrawer(false); setHistory(false); setPanel(tour ? 'chat' : null); };
  const onConversation = (id) => { if (id) setChat((c) => ({ ...c, id })); loadConvs(); };
  const deleteConv = async (id) => {
    if (!confirm('Delete this chat?')) return;
    await api.del(`/conversations/${id}`);
    if (id === chat.id) openChat(null);
    loadConvs();
  };
  // The property picked at the top of the menu: every screen and count is read again for it (lib/at.js).
  const [scope, setScope] = useState(0);
  const pickPlace = (id) => { setAtPlace(id); setScope((n) => n + 1); setDataKey((n) => n + 1); };
  // While the Tour is open, a place in the sidebar is flown to first, and then opened over it.
  const visit = (stop, sub) => { setPanel(null); setDrawer(false); setAsk({ stop, sub, n: Date.now() }); };
  const LEASES = ['bookings', 'vacant', '3d', 'calendar', 'archive']; // Leasing's own stop, and its ways in
  const openLeasing = (tab = 'overview', sub) => (tour ? visit(LEASES.includes(tab) ? 'leasing' : tab, LEASES.includes(tab) ? tab : sub) : showLeasing(tab, sub));
  const showLeasing = (tab, sub) => {
    setLeasingTab(tab);
    if (tab === 'reports' && sub) setLeasingReport(sub);
    if (tab === 'alerts') setLeasingAlert(sub || '');
    setPanel('leasing'); setDrawer(false);
  };
  // A stop on the Tour, walked into: the same screens the sidebar opens, in a window over it.
  const fromTour = (stop, sub) => {
    if (stop === 'chats') { setHistory(true); if (agents.length) setPanel('chat'); else { setTour(false); setPanel(null); } return; } // with no agent there is no chat to lift into a window
    if (['properties', 'sources', 'region', 'accounts', 'activitylog'].includes(stop)) { setPanel(stop); return; }
    showLeasing(stop === 'leasing' ? sub || 'bookings' : stop, sub);
  };
  const place = (stop) => () => { if (tour) return visit(stop); setPanel(stop); setDrawer(false); return undefined; };
  const chatIn = tour && panel === 'chat';
  const logout = async () => {
    await unfollow(); // the installed app: the phone stops saying where it is
    await releasePush();
    await api.post('/auth/logout').catch(() => {});
    setAtPlace(null); // the next person on this device starts with all of theirs
    setMe(null); setAgents([]); setConvs([]); setChat({ key: Date.now(), id: null }); setDrawer(false);
  };

  setModules(me?.modules); // before anything below is drawn, so every `can` in this render is today's
  setActions(me?.actions); // and every `canDo`
  setCrew(me?.job); // and whether Work orders is a maintenance person's or a cleaner's own jobs
  if (me === undefined) return null;
  const resetting = new URLSearchParams(window.location.search).has('reset'); // opened a password-reset link
  if (!me || resetting) return <Auth onAuthed={(u) => {
    accountLook(u.look); wearLang(u); keepPlace(u.place);
    setMe(u); setChat({ key: Date.now(), id: null });
    // Nobody inherits the screen the last person left open. The first sign-in on a page has no last person: the
    // screen it loaded with (a tapped notification's) stays, with only the staff default applied.
    if (signedInBefore.current) { setPanel(u.role === 'master' ? 'leasing' : homeOf(u)); setTour(false); setLeasingTab('overview'); }
    else setPanel((p) => (u.role !== 'master' && p === 'leasing' && !notifiedLeasing ? homeOf(u) : p));
    landOnJobs(u);
    signedInBefore.current = true;
  }} />;

  const need = moduleOf(panel, leasingTab);
  const blocked = !!need && !can(need); // the guard effect is about to close it: draw nothing meanwhile
  return (
    <div className="relative z-10 flex h-dvh">
      {drawer && <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm md:hidden" onClick={() => setDrawer(false)} />}
      <aside className={`max-md:liquid-glass rail-wash fixed inset-y-0 left-0 z-40 w-[86%] max-w-[320px] border-r border-stroke transition-transform duration-300 md:static md:z-auto md:w-72 md:translate-x-0 ${drawer ? 'translate-x-0' : '-translate-x-full'}`}>
        <Sidebar key={`s${scope}`} onPlace={pickPlace} user={me} agents={agents} filesOpen={panel === 'files'}
          expiring={expiring.length} dueTodos={due.todos.length + due.routines.length} todosOpen={panel === 'todos'} onTodos={() => { setPanel('todos'); setDrawer(false); }}
          meetingsOpen={panel === 'meetings'} onMeetings={() => { setPanel('meetings'); setDrawer(false); }}
          transcribeOpen={panel === 'transcribe'} onTranscribe={() => { setPanel('transcribe'); setDrawer(false); }}
          dutiesOpen={panel === 'duties'} onDuties={() => { setPanel('duties'); setDrawer(false); }}
          propertiesOpen={panel === 'properties'} onProperties={place('properties')}
          chatsOpen={tour ? panel === 'chat' || panel === 'messages' : panel === null || panel === 'messages'} unreadMessages={dm.unread}
          onChats={() => { if (tour) return visit('chats'); setPanel(null); setHistory(true); setDrawer(false); return undefined; }}
          leasingOpen={panel === 'leasing'} leasingTab={leasingTab}
          onLeasing={openLeasing}
          tourOpen={tour} onTour={() => { setTour(true); setAsk(null); setPanel(null); setDrawer(false); }}
          checklistsOpen={panel === 'checklists'} onChecklists={() => { setPanel('checklists'); setDrawer(false); }}
          onEditAgent={(a) => { setEditing(a); setDrawer(false); }} onFiles={() => { setPanel('files'); setDrawer(false); }} onMemory={() => { setPanel('memory'); setDrawer(false); }}
          onEmail={() => { setPanel('email'); setDrawer(false); }} onPeople={() => { setPanel('people'); setDrawer(false); }} sourcesOpen={panel === 'sources'} onSources={place('sources')} activityLogOpen={panel === 'activitylog'} onActivityLog={place('activitylog')} accountsOpen={panel === 'accounts'} onAccounts={place('accounts')} regionOpen={panel === 'region'} onRegion={place('region')} onActivity={() => { setPanel('activity'); setDrawer(false); }}
          onLogout={logout} onClose={() => setDrawer(false)} />
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col">
        {/* The Tour, under whatever is opened from it: first here, so the windows are drawn over it. */}
        {tour && can('tour') && <Suspense fallback={null}><Tour3D user={me} unread={dm.unread} inside={panel !== null} ask={ask} onGo={fromTour} onBack={() => { setTour(false); setPanel(null); }} /></Suspense>}
        {agents.length > 0 ? (
          // The chats and the chat side by side, as in Team chat; on a phone it is one or the other.
          // Walked into from the Tour, the same chat is lifted into a window over it.
          <div className={chatIn ? WINDOW : 'flex min-h-0 flex-1 flex-col'}>
          {chatIn && (
            <>
              <Frost />
              <header className="flex items-center gap-2 border-b border-stroke/60 px-2 py-1 md:px-4">
                <button onClick={() => setPanel(null)} aria-label="Back to the Tour" className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><ChevronLeft size={22} /></button>
                <h1 className="text-lg font-light">Chats</h1>
              </header>
            </>
          )}
          <div className="flex min-h-0 flex-1">
            <section className={`${history ? 'flex' : 'hidden md:flex'} w-full min-w-0 flex-col list-wash border-stroke md:w-80 md:border-r`}>
              <ChatHistory agents={agents} convs={convs} activeConvId={chat.id}
                messagesOpen={panel === 'messages'} unreadMessages={dm.unread} onMessages={() => { setPanel('messages'); setHistory(false); }}
                onNewChat={() => openChat(null)} onOpenConv={openChat} onDeleteConv={deleteConv} onClose={() => setHistory(false)} />
            </section>
            <section className={`${history ? 'hidden md:flex' : 'flex'} min-w-0 flex-1 flex-col`}>
              <Chat key={chat.key} user={me} agents={agents} folders={config.folders} dm={dm} conversationId={chat.id} voiceEnabled={config.voice} onChanged={() => setDataKey((n) => n + 1)}
                firstRun={convsLoaded && convs.length === 0} expiring={expiring} onOpenFiles={() => setPanel('files')}
                due={due} onDueChanged={loadDue} onOpenLists={() => setPanel('todos')}
                onConversation={onConversation} onMenu={() => setDrawer(true)} onHistory={() => setHistory(true)} onNewChat={() => openChat(null)} menuBadge={dm.unread} />
            </section>
          </div>
          </div>
        ) : (
          // No chat here means no chat header, so carry the menu button ourselves —
          // otherwise there is no way back to the sidebar (or to sign out) on mobile.
          <div className="flex h-full flex-col">
            <header className="flex items-center gap-1 border-b border-stroke/60 px-2 pb-2 pt-safe md:px-4">
              <button onClick={() => setDrawer(true)} aria-label={dm.unread ? 'Menu (new messages)' : 'Menu'} title="Menu"
                className="relative grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt md:hidden">
                <Icon name="menu" />
                {dm.unread > 0 && <span className="absolute right-1.5 top-1.5 size-2.5 rounded-full bg-emerald-400 ring-2 ring-bg" />}
              </button>
            </header>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
              <p className="text-lg font-medium">No agents yet</p>
              {me.role === 'master' ? (
                <>
                  <p className="max-w-sm text-sm text-mute">You need at least one agent before you can start a conversation.</p>
                  <button onClick={() => setEditing({})}
                    className="mt-2 rounded-full bg-gradient-to-br from-p1 to-p2 px-6 py-2.5 font-medium text-white shadow-lg shadow-p1/25 transition active:scale-[0.98]">
                    Create an agent
                  </button>
                </>
              ) : (
                // Only the master creates agents, so do not offer a button that would be refused.
                <p className="max-w-sm text-sm text-mute">No agents have been assigned to you yet. Ask your administrator to give you access to one.</p>
              )}
            </div>
          </div>
        )}
        {(() => {
          const page = (
            <>
              {panel === 'files' && <FilesPage folders={config.folders} me={me} onBack={() => { setPanel(null); loadExpiring(); }} onOpenChat={openChat} />}
              {panel === 'meetings' && <MeetingsPage master={me.role === 'master'} dm={dm} onOpenFiles={() => setPanel('files')} onBack={() => setPanel(null)} />}
              {panel === 'transcribe' && <TranscribePage onBack={() => setPanel(null)} />}
              {panel === 'duties' && <ResponsibilitiesPage onBack={() => setPanel(null)} />}
              {panel === 'properties' && <PropertiesPage key={`p${dataKey}`} me={me} onBack={() => setPanel(null)} />}
              {panel === 'sources' && <SourcesPage key={`o${scope}`} onBack={() => setPanel(null)} />}
              {panel === 'activitylog' && <ActivityLogPage key={`g${scope}`} onBack={() => setPanel(null)} />}
              {panel === 'accounts' && <AccountsPage key={`a${scope}`} me={me} onBack={() => setPanel(null)} />}
              {panel === 'region' && <RegionSettings onBack={() => setPanel(null)} />}
              {panel === 'leasing' && <LeasingPage key={`l${dataKey}`} tab={leasingTab} onTab={setLeasingTab} report={leasingReport} onReport={setLeasingReport} alert={leasingAlert} onAlert={setLeasingAlert} onBack={() => setPanel(null)} />}
              {panel === 'checklists' && <ChecklistsPage me={me} onBack={() => setPanel(null)} />}
              {panel === 'todos' && <ListsPage onBack={() => setPanel(null)} onChanged={loadDue} />}
              {panel === 'memory' && <MemoryPage onBack={() => setPanel(null)} />}
              {panel === 'email' && <EmailPage returned={outlookReturn} onBack={() => setPanel(null)} />}
              {panel === 'people' && <AdminPage agents={agents} me={me} onBack={() => setPanel(null)} />}
              {panel === 'messages' && <MessengerPage dm={dm} voiceEnabled={config.voice} openChatId={jumpToChat} onOpened={chatOpened} onBack={() => setPanel(null)} />}
            </>
          );
          if (blocked) return null;
          return tour && panel && !['chat', 'activity'].includes(panel) ? <div key={panel} className={WINDOW}><Frost />{page}</div> : page;
        })()}
        </div>
        {!tour && ['leasing', 'accounts', 'activitylog'].includes(panel) && <OnlyThis key={scope} onPick={pickPlace} />}
      </main>

      {editing && (
        <AgentSheet agent={editing} config={config} me={me} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); loadAgents(); }} />
      )}
      {panel === 'activity' && <MyActivitySheet onClose={() => setPanel(null)} />}
      {/* Riley, on every screen: a small live orb in the bottom corner that opens a chat over
          whatever is on screen. Not on the chat screens themselves, which are already that. */}
      {agents.length > 0 && panel !== null && panel !== 'messages' && panel !== 'activity' && panel !== 'tour' && !editing && (
        <>
          {helper.open && (
            <div className="sky fixed inset-0 z-50 flex flex-col overflow-hidden md:inset-auto md:bottom-24 md:right-5 md:h-[min(680px,calc(100dvh-7.5rem))] md:w-[420px] md:rounded-3xl md:border md:border-stroke md:shadow-2xl">
              <Chat key={helper.key} user={me} agents={agents} folders={config.folders} dm={dm} conversationId={helper.id} voiceEnabled={false} canCall={config.voice}
                expiring={[]} onOpenFiles={() => { setHelper((h) => ({ ...h, open: false })); setPanel('files'); }} onOpenLists={() => { setHelper((h) => ({ ...h, open: false })); setPanel('todos'); }}
                onDueChanged={loadDue} onConversation={(id) => { if (id) setHelper((h) => ({ ...h, id })); loadConvs(); }}
                onNewChat={() => setHelper({ open: true, key: Date.now(), id: null })} onClose={() => setHelper((h) => ({ ...h, open: false }))}
                onChanged={() => setDataKey((n) => n + 1)} />
            </div>
          )}
          <button onClick={() => setHelper((h) => ({ ...h, open: !h.open }))} aria-label={helper.open ? 'Close Riley' : 'Ask Riley'} title={helper.open ? 'Close' : 'Ask Riley'}
            className={`fixed bottom-5 right-5 z-50 grid size-14 place-items-center rounded-full border border-stroke bg-surface shadow-xl transition hover:scale-105 active:scale-95 ${helper.open ? 'max-md:hidden' : ''}`}>
            <Orb state={helper.open ? 'thinking' : 'idle'} className="pointer-events-none !absolute left-1/2 top-1/2 w-[104px] -translate-x-1/2 -translate-y-1/2 scale-[0.46]" />
          </button>
        </>
      )}
      {/* The app worked by speaking, while the Tour is open: the Tour itself, and every screen opened as a window over it.
          Its own microphone, apart from Riley's. Leaving the Tour switches it off. */}
      {config.voice && tour && <VoiceControl alone={panel === null} onOpenRiley={() => { setDrawer(false); setHistory(false); setPanel(tour ? 'chat' : null); }} />}
      <NotifyPrompt />
      <LocationGate onLogout={logout} />
      <MessageToast toast={dm.toast} onClose={dm.dismissToast}
        onOpen={(id) => { dm.dismissToast(); setJumpToChat(id); setPanel('messages'); setDrawer(false); }} />
    </div>
  );
}
