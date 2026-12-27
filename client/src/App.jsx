import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api } from './lib/api';
import Auth from './components/Auth';
import Sidebar from './components/Sidebar';
import Icon from './components/Icon';
import Chat from './components/Chat';
import AgentSheet from './components/AgentSheet';
import CaseHomePage from './components/CaseHome';
import { FilesPage, MemoryPage } from './components/Knowledge';
import EmailPage from './components/EmailSheet';
import AdminPage, { MyActivitySheet } from './components/Admin';
import MessengerPage from './components/Messenger';
import ListsPage from './components/Lists';
import MeetingsPage from './components/Meetings';
import TranscribePage from './components/Transcribe';
import LeaseRenewalsPage from './components/LeaseRenewals';
import DocumentRenewalsPage from './components/DocumentRenewals';
import TranslatePage from './components/Translate';
import TenantCarePage from './components/TenantCare';
import MailRoutingPage from './components/MailRouting';
import AddressBookPage from './components/AddressBook';
import WhatsAppContactsPage from './components/WhatsAppContacts';
import WhatsAppInboxPage from './components/WhatsAppInbox';
import WhatsAppObserverPage from './components/WhatsAppObserver';
import NeedsYouPage from './components/NeedsYou';
import AiKeysPage from './components/AiKeys';
import AppsPage from './components/Apps';
import ClaudeMailPage from './components/ClaudeMail';
import BrowserSettingsPage from './components/BrowserSettings';
import BackupsPage from './components/Backups';
import BillingPage from './components/Billing';
import TeamActivityPage from './components/TeamActivity';
import StaffAuditPage from './components/StaffAudit';
import ServerHealthPage from './components/ServerHealth';
import FeedsPage from './components/Feeds';
import SharedInboxPage from './components/SharedInbox';
import MyInboxPage from './components/MyInbox';
import ResponsibilitiesPage from './components/Responsibilities';
import DiaryPage from './components/Diary';
import DrawingsPage from './components/Drawings';
import MyAgentsPage from './components/MyAgents';
import WorkflowsPage from './components/Workflows';
import MiniAppsPage from './components/MiniApps';
import ProjectMoneyPage from './components/ProjectMoney';
import BuildingsPage from './components/Buildings';
import InventoryPage from './components/Inventory';
import Buildings3DPage from './components/Buildings3D';
// The team in 3D brings the 3D library with it: fetched only when it is opened.
const TeamView3D = lazy(() => import('./components/TeamView3D'));
const OfficeView = lazy(() => import('./components/OfficeView'));
import { useMessenger } from './lib/useMessenger';
import { claimPush, releasePush } from './lib/push';
import { NotifyPrompt } from './components/Notifications';
import MessageToast from './components/MessageToast';
import Pet from './components/Pet';

// back from the Microsoft sign-in page: /?outlook=connected or /?outlook=error&message=…
const params = new URLSearchParams(window.location.search);
const outlookReturn = params.get('outlook') && { status: params.get('outlook'), message: params.get('message') };
// a notification tapped while Reem was closed: /?chat=12 opens that team chat,
// /?todos=1 opens the list of what is due
const notifiedChat = Number(params.get('chat')) || null;
const notifiedTodos = params.get('todos') === '1' || params.get('reminders') === '1'; // reminders=1: an older notice from someone else
const notifiedTenantCare = params.get('tenantcare') === '1'; // a tenant email is waiting for a reply
const notifiedMailRouting = params.get('mailrouting') === '1'; // an email to the shared mailbox could not be passed on
const notifiedSharedInbox = params.get('sharedinbox') === '1'; // an email to the shared mailbox was passed on to them
const notifiedMyInbox = params.get('inbox') === '1'; // the master's buzz: a new email needs him
const notifiedDuties = params.get('responsibilities') === '1'; // the master gave them a new responsibility
const notifiedRenewal = Number(params.get('renewals')) || null; // a lease renewal needs them: /?renewals=12
// a document runs out: /?docrenewals=E00056 opens that employee in Document Renewals, =1 the list
const notifiedDocRenewal = params.get('docrenewals') || null;
// Old phone alerts still open /?projects=3 (the Projects screen is gone): just clear it away.
const notifiedProject = Number(params.get('projects')) || null;
const notifiedFeeds = params.get('feeds') === '1'; // the morning feed buzz
// one of their own agents buzzed: /?myagents=3 opens its desk
const notifiedMyAgent = params.has('myagents') ? (Number(params.get('myagents')) || 'list') : null;
// one of their workflows has something due: /?workflows=3 opens it
// the morning check found something on a project's money: /?projectmoney=2 opens that project
const notifiedMoney = params.has('projectmoney') ? (Number(params.get('projectmoney')) || null) : undefined;
const notifiedWorkflow = params.has('workflows') ? (Number(params.get('workflows')) || 'list') : null;
// an automation of a mini app buzzed them: /?miniapp=4 opens that app
const notifiedMiniApp = params.has('miniapp') ? (Number(params.get('miniapp')) || 'list') : null;
const notifiedRenewals = params.has('renewals'); // that one, or the list: /?renewals=list
// a staff job in one of their buildings needs them: /?building=2&job=41
const notifiedBuilding = Number(params.get('building')) ? { building: Number(params.get('building')), job: Number(params.get('job')) || null } : null;
if (outlookReturn || notifiedChat || notifiedTodos || notifiedTenantCare || notifiedMailRouting || notifiedSharedInbox || notifiedMyInbox || notifiedDuties || notifiedRenewals || notifiedProject || notifiedBuilding || notifiedFeeds || notifiedMyAgent || notifiedWorkflow || notifiedMiniApp || notifiedMoney !== undefined) window.history.replaceState(null, '', '/');

// The module (server/modules.js) each screen belongs to. A screen not listed has its own rule.
const PANEL_MODULE = { files: 'shelf', todos: 'todos', translate: 'translate', meetings: 'meetings', transcribe: 'transcribe',
  duties: 'duties', diary: 'diary', drawing: 'drawing', myagents: 'my_agents', workflows: 'workflows', miniapps: 'mini_apps', projectmoney: 'project_money', observer: 'whatsapp_observer', wainbox: 'whatsapp_inbox', memory: 'memory', email: 'email', claudemail: 'claude_mail', renewals: 'renewals', buildings3d: 'buildings_3d', docrenewals: 'document_renewals', case: 'case_focus' };

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = loading, null = signed out
  const [config, setConfig] = useState({ models: [], voices: [], folders: [], voice: false });
  const [agents, setAgents] = useState([]);
  const [convs, setConvs] = useState([]);
  const [convsLoaded, setConvsLoaded] = useState(false); // an empty list means nothing until it has arrived
  const [expiring, setExpiring] = useState([]); // paperwork running out inside a month
  const [due, setDue] = useState({ todos: [], routines: [] }); // reminders that have come round (to-dos others gave them among them), and routines asking to be done
  const [tenantCare, setTenantCare] = useState({ member: false, waiting: 0 }); // the shared tenant inbox, for those who look after it
  const [sharedInbox, setSharedInbox] = useState(false); // whether Mail routing passes emails on to them
  const [chat, setChat] = useState({ key: 0, id: null });
  const [drawer, setDrawer] = useState(false);
  // Desktop only: the person can fold the left menu away; remembered on this device.
  const [railHidden, setRailHidden] = useState(() => { try { return localStorage.getItem('reem:rail-hidden') === '1'; } catch { return false; } });
  const toggleRail = (hide) => {
    setRailHidden(hide);
    try { if (hide) localStorage.setItem('reem:rail-hidden', '1'); else localStorage.removeItem('reem:rail-hidden'); } catch { /* private mode */ }
  };
  // The menu button opens the drawer on a phone and brings the folded menu back on a computer.
  const openMenu = () => { if (window.matchMedia('(min-width: 768px)').matches) toggleRail(false); else setDrawer(true); };
  const [editing, setEditing] = useState(null); // agent being edited, or {} for a new one
  const [caseKey, setCaseKey] = useState(null); // the case Case Home shows
  const [panel, setPanel] = useState(outlookReturn ? 'email' : notifiedChat ? 'messages' : notifiedTodos ? 'todos' : notifiedTenantCare ? 'tenantcare' : notifiedMailRouting ? 'mailrouting' : notifiedSharedInbox ? 'sharedinbox' : notifiedMyInbox ? 'myinbox' : notifiedDuties ? 'duties' : notifiedRenewals ? 'renewals' : notifiedDocRenewal ? 'docrenewals' : notifiedBuilding ? 'buildings' : notifiedFeeds ? 'feeds' : notifiedMyAgent ? 'myagents' : notifiedWorkflow ? 'workflows' : notifiedMiniApp ? 'miniapps' : notifiedMoney !== undefined ? 'projectmoney' : null); // 'files' | 'memory' | 'email' | 'people' | 'messages' | 'todos' | 'meetings' | 'transcribe' | 'translate' | 'tenantcare' | 'duties' | 'checklists' | 'buildings'
  const [feedsView, setFeedsView] = useState(notifiedFeeds ? 'feeds' : null); // which Feeds tab the chat header's icon (or the morning buzz) asked for
  const [jumpToChat, setJumpToChat] = useState(notifiedChat); // a team chat a notification asked for
  const [jumpToRenewal, setJumpToRenewal] = useState(notifiedRenewal); // a lease renewal a notification asked for
  const [moneyFocus, setMoneyFocus] = useState(notifiedMoney || null); // the project a morning-check buzz is about
  const [jumpToDocRenewal, setJumpToDocRenewal] = useState(notifiedDocRenewal); // a document a notification asked for
  const [hasBuildings, setHasBuildings] = useState(false); // the master, or someone who runs a building
  const [modules, setModules] = useState(null); // Reem's own modules the master has given this person; null until they are known
  const [jumpToBuilding, setJumpToBuilding] = useState(notifiedBuilding); // a building (and job) a notification asked for
  // The pet is still being tried out: off until the master switches it on (Tools menu), on this device.
  const [petOn, setPetOn] = useState(() => { try { return localStorage.getItem('jarvis:pet-on') === '1'; } catch { return false; } });
  const togglePet = () => setPetOn((on) => {
    try { if (on) localStorage.removeItem('jarvis:pet-on'); else localStorage.setItem('jarvis:pet-on', '1'); } catch { /* private mode */ }
    return !on;
  });
  // The talking face while a reply is read aloud: on unless switched off (Tools menu), on this device.
  const [faceOn, setFaceOn] = useState(() => { try { return localStorage.getItem('jarvis:face-off') !== '1'; } catch { return true; } });
  const toggleFace = () => setFaceOn((on) => {
    try { if (on) localStorage.setItem('jarvis:face-off', '1'); else localStorage.removeItem('jarvis:face-off'); } catch { /* private mode */ }
    return !on;
  });
  const [adding, setAdding] = useState(false); // signing in to another account beside this one
  const dm = useMessenger(me); // people-to-people chat: live connection, chat list, unread count

  const chatOpened = useCallback(() => setJumpToChat(null), []);

  useEffect(() => {
    api.get('/auth/me').then((r) => setMe(r.user)).catch(() => setMe(null));
    const out = () => setMe(null);
    window.addEventListener('jarvis:signedout', out);
    // Every tab shares the one sign-in, so when the account changes in one tab the others
    // reload too; otherwise they would show one person's screens while acting as another.
    const ch = 'BroadcastChannel' in window ? new BroadcastChannel('reem:account') : null;
    if (ch) ch.onmessage = () => window.location.reload();
    return () => { window.removeEventListener('jarvis:signedout', out); ch?.close(); };
  }, []);

  // This device's notifications follow whoever is signed in (see claimPush).
  useEffect(() => { if (me?.id) claimPush(); }, [me?.id]);

  const loadAgents = useCallback(() => api.get('/agents').then(setAgents), []);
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
  ]).then(([todos, routines]) => setDue({ todos, routines })), []);

  const loadTenantCare = useCallback(() => api.get('/tenant-care/me').then(setTenantCare).catch(() => {}), []);

  // A notification tapped while Reem was already open somewhere: the service worker
  // brings that window forward rather than starting a second one, and says what the
  // notice was about — a team chat, or the list of what has just fallen due.
  // The briefing's inbox panel asks for the full Inbox page.
  useEffect(() => {
    const go = () => { setPanel('myinbox'); setDrawer(false); };
    window.addEventListener('reem:my-inbox', go);
    return () => window.removeEventListener('reem:my-inbox', go);
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const tapped = (e) => {
      if (e.data?.type !== 'notification') return;
      const where = new URL(e.data.url, window.location.origin).searchParams;
      if (where.get('todos') === '1') { setPanel('todos'); loadDue(); return; }
      if (where.get('tenantcare') === '1') { setPanel('tenantcare'); loadTenantCare(); return; }
      if (where.get('mailrouting') === '1') { setPanel('mailrouting'); return; }
      if (where.get('feeds') === '1') { setFeedsView('feeds'); setPanel('feeds'); return; }
      if (where.get('sharedinbox') === '1') { setPanel('sharedinbox'); return; }
      if (where.get('inbox') === '1') { setPanel('myinbox'); return; }
      if (where.get('responsibilities') === '1') { setPanel('duties'); return; }
      if (where.has('renewals')) { setJumpToRenewal(Number(where.get('renewals')) || null); setPanel('renewals'); return; }
      if (where.has('projectmoney')) { setMoneyFocus(Number(where.get('projectmoney')) || null); setPanel('projectmoney'); return; }
      if (where.get('docrenewals')) { setJumpToDocRenewal(where.get('docrenewals')); setPanel('docrenewals'); return; }
      if (Number(where.get('building'))) {
        setJumpToBuilding({ building: Number(where.get('building')), job: Number(where.get('job')) || null });
        setPanel('buildings');
        return;
      }
      // A reminder from someone else, sent before they became to-dos: on the list now too.
      if (where.get('reminders') === '1') { setPanel('todos'); loadDue(); return; }
      const id = Number(where.get('chat')) || null;
      if (!id) return;
      setPanel('messages');
      setJumpToChat(id);
    };
    navigator.serviceWorker.addEventListener('message', tapped);
    return () => navigator.serviceWorker.removeEventListener('message', tapped);
  }, [loadDue, loadTenantCare]);

  useEffect(() => {
    // Signed out, however it happened: nothing of theirs may still be on screen when the
    // next person signs in on the same phone and their own has not arrived yet. Not while
    // it is still loading (undefined): that would also drop the screen a notification's
    // link opened the app on, e.g. /?legal=7.
    if (me === null) {
      setDue({ todos: [], routines: [] }); setExpiring([]); setModules(null); setHasBuildings(false);
      setTenantCare({ member: false, waiting: 0 }); setSharedInbox(false); setPanel(null);
      return;
    }
    if (!me) return;
    api.get('/config').then(setConfig);
    loadAgents();
    loadConvs();
    loadExpiring();
    loadDue();
    // Someone external has none of the company's screens; the server refuses them anyway.
    if (!me.external) {
      loadTenantCare();
      api.get('/shared-inbox/me').then((r) => setSharedInbox(r.member)).catch(() => {});
      api.get('/buildings').then((b) => setHasBuildings(me.role === 'master' || b.length > 0)).catch(() => {});
    }
    api.get('/modules/me').then((r) => setModules(r.modules)).catch(() => {});
  }, [me, loadAgents, loadConvs, loadExpiring, loadDue, loadTenantCare]);

  // A screen can be asked for from outside the menu - a notification, a link on the first
  // screen. If it is a module this person has not been given, they stay where they were.
  useEffect(() => {
    if (modules && PANEL_MODULE[panel] && !modules.includes(PANEL_MODULE[panel])) setPanel(null);
  }, [modules, panel]);

  // draft: what the new chat's box starts with, e.g. the case number from an agent's Cases tab.
  const openChat = (id, draft = '') => { setChat({ key: Date.now(), id, draft }); setDrawer(false); setPanel(null); };
  // Case Home (CaseHome.jsx): one case, by its key, from an agent's Cases tab or a case chat.
  const openCase = (key) => { setCaseKey(key); setPanel('case'); setDrawer(false); };
  const onConversation = (id) => { if (id) setChat((c) => ({ ...c, id })); loadConvs(); };
  const deleteConv = async (id) => {
    if (!confirm('Delete this chat?')) return;
    await api.del(`/conversations/${id}`);
    if (id === chat.id) openChat(null);
    loadConvs();
  };
  const pinConv = async (id, pinned) => {
    await api.patch(`/conversations/${id}`, { pinned });
    loadConvs();
  };
  const renameConv = async (id, title) => {
    await api.patch(`/conversations/${id}`, { title });
    loadConvs();
  };
  // Account switcher: a full reload is the simple way to drop every list, live connection
  // and open screen of the account being left.
  const accountChanged = () => {
    try { const ch = new BroadcastChannel('reem:account'); ch.postMessage('changed'); ch.close(); } catch { /* old browser */ }
    window.location.assign('/');
  };
  const switchAccount = async (id) => {
    try { await api.post('/auth/switch', { id }); } catch (e) { return alert(e.message); }
    accountChanged();
  };
  const logout = async () => {
    await releasePush();
    const r = await api.post('/auth/logout').catch(() => ({}));
    if (r.user) return accountChanged(); // another account signed in here takes over
    setMe(null); setAgents([]); setConvs([]); setChat({ key: Date.now(), id: null }); setDrawer(false);
  };

  if (me === undefined) return null;
  const resetting = new URLSearchParams(window.location.search).has('reset'); // opened a password-reset link
  if (adding && me) return <Auth adding onCancel={() => setAdding(false)} onAuthed={accountChanged} />;
  if (!me || resetting) return <Auth onAuthed={(u) => { setMe(u); setChat({ key: Date.now(), id: null }); }} />;

  return (
    <div className="relative z-10 flex h-dvh">
      {drawer && <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm md:hidden" onClick={() => setDrawer(false)} />}
      {/* Folding slides the width to nothing; the inner box keeps its full width so nothing squashes while it moves. */}
      <aside className={`max-md:liquid-glass rail-wash fixed inset-y-0 left-0 z-40 w-[86%] max-w-[320px] border-r border-stroke transition-[transform,width,border-color] duration-300 ease-out md:static md:z-auto md:shrink-0 md:overflow-hidden md:translate-x-0 ${drawer ? 'translate-x-0' : '-translate-x-full'} ${railHidden ? 'md:w-0 md:border-transparent' : 'md:w-72'}`}>
        <div className="h-full md:w-72">
        <Sidebar user={me} agents={agents} convs={convs} activeConvId={panel && panel !== 'activity' ? null : chat.id} filesOpen={panel === 'files'}
          messagesOpen={panel === 'messages'} unreadMessages={dm.unread} onMessages={() => { setPanel('messages'); setDrawer(false); }}
          onNewChat={() => openChat(null)} onOpenConv={openChat} onDeleteConv={deleteConv} onRenameConv={renameConv} onPinConv={pinConv} petOn={petOn} onPet={togglePet} faceOn={faceOn} onFace={me.external ? undefined : toggleFace}
          expiring={expiring.length} dueTodos={due.todos.length + due.routines.length} todosOpen={panel === 'todos'} onTodos={() => { setPanel('todos'); setDrawer(false); }}
          meetingsOpen={panel === 'meetings'} onMeetings={() => { setPanel('meetings'); setDrawer(false); }}
          translateOpen={panel === 'translate'} onTranslate={() => { setPanel('translate'); setDrawer(false); }}
          transcribeOpen={panel === 'transcribe'} onTranscribe={() => { setPanel('transcribe'); setDrawer(false); }}
          tenantCare={tenantCare} tenantCareOpen={panel === 'tenantcare'} onTenantCare={() => { setPanel('tenantcare'); setDrawer(false); }}
          mailRoutingOpen={panel === 'mailrouting'} onMailRouting={() => { setPanel('mailrouting'); setDrawer(false); }}
          addressBookOpen={panel === 'addressbook'} onAddressBook={() => { setPanel('addressbook'); setDrawer(false); }}
          whatsappOpen={panel === 'whatsapp'} onWhatsApp={() => { setPanel('whatsapp'); setDrawer(false); }}
          waInboxOpen={panel === 'wainbox'} onWaInbox={() => { setPanel('wainbox'); setDrawer(false); }}
          observerOpen={panel === 'observer'} onObserver={() => { setPanel('observer'); setDrawer(false); }}
          needsOpen={panel === 'needsyou'} onNeeds={() => { setPanel('needsyou'); setDrawer(false); }}
          feedsOpen={panel === 'feeds'} onFeeds={() => { setFeedsView(null); setPanel('feeds'); setDrawer(false); }}
          billingOpen={panel === 'billing'} onBilling={() => { setPanel('billing'); setDrawer(false); }}
          teamActivityOpen={panel === 'team'} onTeamActivity={() => { setPanel('team'); setDrawer(false); }}
          staffAuditOpen={panel === 'staff-audit'} onStaffAudit={() => { setPanel('staff-audit'); setDrawer(false); }}
          healthOpen={panel === 'health'} onHealth={() => { setPanel('health'); setDrawer(false); }}
          backupsOpen={panel === 'backups'} onBackups={() => { setPanel('backups'); setDrawer(false); }}
          aiKeysOpen={panel === 'aikeys'} onAiKeys={() => { setPanel('aikeys'); setDrawer(false); }}
          appsOpen={panel === 'apps'} onApps={() => { setPanel('apps'); setDrawer(false); }}
          browserOpen={panel === 'browser'} onBrowser={() => { setPanel('browser'); setDrawer(false); }}
          sharedInbox={sharedInbox} sharedInboxOpen={panel === 'sharedinbox'} onSharedInbox={() => { setPanel('sharedinbox'); setDrawer(false); }}
          myInboxOpen={panel === 'myinbox'} onMyInbox={() => { setPanel('myinbox'); setDrawer(false); }}
          dutiesOpen={panel === 'duties'} onDuties={() => { setPanel('duties'); setDrawer(false); }}
          diaryOpen={panel === 'diary'} onDiary={() => { setPanel('diary'); setDrawer(false); }}
          drawingOpen={panel === 'drawing'} onDrawing={() => { setPanel('drawing'); setDrawer(false); }}
          myAgentsOpen={panel === 'myagents'} onMyAgents={() => { setPanel('myagents'); setDrawer(false); }}
          workflowsOpen={panel === 'workflows'} onWorkflows={() => { setPanel('workflows'); setDrawer(false); }}
          miniAppsOpen={panel === 'miniapps'} onMiniApps={() => { setPanel('miniapps'); setDrawer(false); }}
          moneyOpen={panel === 'projectmoney'} onMoney={() => { setPanel('projectmoney'); setDrawer(false); }}
          hasBuildings={hasBuildings} buildingsOpen={panel === 'buildings'} onBuildings={() => { setJumpToBuilding(null); setPanel('buildings'); setDrawer(false); }}
          inventoryOpen={panel === 'inventory'} onInventory={() => { setPanel('inventory'); setDrawer(false); }}
          buildings3dOpen={panel === 'buildings3d'} onBuildings3d={() => { setPanel('buildings3d'); setDrawer(false); }}
         
          renewalsOpen={panel === 'renewals'} onRenewals={() => { setJumpToRenewal(null); setPanel('renewals'); setDrawer(false); }}
          docRenewalsOpen={panel === 'docrenewals'} onDocRenewals={() => { setJumpToDocRenewal(null); setPanel('docrenewals'); setDrawer(false); }}
          modules={modules || []}
          onEditAgent={(a) => { setEditing(a); setDrawer(false); }} onTeam3d={() => { setPanel('team3d'); setDrawer(false); }} onOffice={() => { setPanel('office'); setDrawer(false); }} onFiles={() => { setPanel('files'); setDrawer(false); }} onMemory={() => { setPanel('memory'); setDrawer(false); }}
          onEmail={() => { setPanel('email'); setDrawer(false); }} claudeMailOpen={panel === 'claudemail'} onClaudeMail={() => { setPanel('claudemail'); setDrawer(false); }} onPeople={() => { setPanel('people'); setDrawer(false); }} onActivity={() => { setPanel('activity'); setDrawer(false); }}
          onLogout={logout} onSwitchAccount={switchAccount} onAddAccount={() => { setAdding(true); setDrawer(false); }} onClose={() => setDrawer(false)} onCollapse={() => toggleRail(true)} />
        </div>
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col">
        {agents.length > 0 ? (
          <Chat key={chat.key} user={me} agents={agents} folders={config.folders} dm={dm} conversationId={chat.id} voiceEnabled={config.voice}
            firstRun={convsLoaded && convs.length === 0} expiring={expiring} onOpenFiles={() => setPanel('files')}
            due={due} onDueChanged={loadDue} onOpenLists={() => setPanel('todos')}
            onConversation={onConversation} onMenu={openMenu} onNewChat={() => openChat(null)} onOpenFeeds={(view) => { setFeedsView(view); setPanel('feeds'); setDrawer(false); }} menuBadge={dm.unread} railHidden={railHidden} draft={chat.draft || ''} onOpenCase={openCase} faceOn={faceOn && !me.external}
            onOpenPanel={me.role === 'master' ? (p, id) => { if (p === 'renewals') setJumpToRenewal(id || null); setPanel(p); setDrawer(false); } : undefined} />
        ) : (
          // No chat here means no chat header, so carry the menu button ourselves —
          // otherwise there is no way back to the sidebar (or to sign out) on mobile.
          <div className="flex h-full flex-col">
            <header className="flex items-center gap-1 border-b border-stroke/60 px-2 pb-2 pt-safe md:px-4">
              <button onClick={openMenu} aria-label={dm.unread ? 'Menu (new messages)' : 'Menu'} title="Menu"
                className={`relative grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt ${railHidden ? '' : 'md:hidden'}`}>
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
        {panel === 'files' && <FilesPage folders={config.folders} me={me} onBack={() => { setPanel(null); loadExpiring(); }} onOpenChat={openChat} />}
        {panel === 'meetings' && <MeetingsPage master={me.role === 'master'} dm={dm} onOpenFiles={() => setPanel('files')} onBack={() => setPanel(null)} />}
        {panel === 'transcribe' && <TranscribePage onBack={() => setPanel(null)} />}
        {panel === 'translate' && <TranslatePage onBack={() => setPanel(null)} />}
        {panel === 'tenantcare' && <TenantCarePage me={me} onBack={() => setPanel(null)} onChanged={loadTenantCare} />}
        {panel === 'mailrouting' && me.role === 'master' && <MailRoutingPage onBack={() => setPanel(null)} />}
        {panel === 'addressbook' && me.role === 'master' && <AddressBookPage onBack={() => setPanel(null)} />}
        {panel === 'whatsapp' && <WhatsAppContactsPage onBack={() => setPanel(null)} />}
        {panel === 'wainbox' && <WhatsAppInboxPage onBack={() => setPanel(null)} />}
        {panel === 'observer' && <WhatsAppObserverPage onBack={() => setPanel(null)} />}
        {panel === 'needsyou' && !me.external && <NeedsYouPage onBack={() => setPanel(null)} onOpenChat={(id) => openChat(id)} />}
        {panel === 'feeds' && me.role === 'master' && <FeedsPage key={feedsView || 'menu'} start={feedsView} onBack={() => { setFeedsView(null); setPanel(null); }} />}
        {panel === 'billing' && me.role === 'master' && <BillingPage onBack={() => setPanel(null)} />}
        {panel === 'team' && me.role === 'master' && <TeamActivityPage onBack={() => setPanel(null)} />}
        {panel === 'staff-audit' && me.role === 'master' && <StaffAuditPage onBack={() => setPanel(null)} />}
        {panel === 'health' && me.role === 'master' && <ServerHealthPage onBack={() => setPanel(null)} />}
        {panel === 'aikeys' && me.role === 'master' && <AiKeysPage onBack={() => setPanel(null)} />}
        {panel === 'apps' && me.role === 'master' && <AppsPage onBack={() => setPanel(null)} />}
        {panel === 'browser' && <BrowserSettingsPage onBack={() => setPanel(null)} />}
        {panel === 'backups' && me.role === 'master' && <BackupsPage onBack={() => setPanel(null)} />}
        {panel === 'sharedinbox' && <SharedInboxPage me={me} onBack={() => setPanel(null)} />}
        {panel === 'myinbox' && me.role === 'master' && <MyInboxPage onBack={() => setPanel(null)} />}
        {panel === 'duties' && <ResponsibilitiesPage onBack={() => setPanel(null)} />}
        {panel === 'diary' && <DiaryPage onBack={() => setPanel(null)} />}
        {panel === 'drawing' && <DrawingsPage onBack={() => setPanel(null)} />}
        {panel === 'myagents' && <MyAgentsPage focus={typeof notifiedMyAgent === 'number' ? notifiedMyAgent : null} onBack={() => setPanel(null)}
          onOpenChat={agents.length ? (draft) => { setPanel(null); openChat(null, draft); } : undefined} />}
        {panel === 'miniapps' && <MiniAppsPage voiceEnabled={config.voice} focus={typeof notifiedMiniApp === 'number' ? notifiedMiniApp : null} onBack={() => setPanel(null)} />}
        {panel === 'workflows' && <WorkflowsPage voiceEnabled={config.voice} focus={typeof notifiedWorkflow === 'number' ? notifiedWorkflow : null} onBack={() => setPanel(null)} />}
        {panel === 'buildings' && <BuildingsPage me={me} start={jumpToBuilding} onBack={() => setPanel(null)} />}
        {panel === 'inventory' && <InventoryPage me={me} onBack={() => setPanel(null)} />}
        {panel === 'buildings3d' && <Buildings3DPage onBack={() => setPanel(null)} />}
        {panel === 'team3d' && me.role === 'master' && <Suspense fallback={null}><TeamView3D agents={agents} onChat={(draft) => openChat(null, draft)} onBack={() => setPanel(null)} /></Suspense>}
        {panel === 'office' && me.role === 'master' && <Suspense fallback={null}><OfficeView onBack={() => setPanel(null)} /></Suspense>}
        {panel === 'docrenewals' && <DocumentRenewalsPage key={jumpToDocRenewal || 'list'} start={jumpToDocRenewal} onBack={() => { setJumpToDocRenewal(null); setPanel(null); }} />}
        {panel === 'projectmoney' && <ProjectMoneyPage key={moneyFocus || 'first'} focus={moneyFocus} onBack={() => setPanel(null)}
          chat={agents.length ? { user: me, agents, folders: config.folders, dm, voiceEnabled: config.voice, onOpenFiles: () => setPanel('files') } : null} />}
        {panel === 'renewals' && <LeaseRenewalsPage key={jumpToRenewal || 'list'} open={jumpToRenewal} onBack={() => setPanel(null)}
          chat={agents.length ? { user: me, agents, folders: config.folders, dm, voiceEnabled: config.voice, onOpenFiles: () => setPanel('files') } : null} />}
        {panel === 'case' && caseKey && (
          <CaseHomePage key={caseKey} caseKey={caseKey} folders={config.folders} me={me} onBack={() => setPanel(null)}
            onOpenChat={openChat} onOpenShelf={() => setPanel('files')} />
        )}
        {panel === 'todos' && <ListsPage onBack={() => setPanel(null)} onChanged={loadDue} />}
        {panel === 'memory' && <MemoryPage onBack={() => setPanel(null)} />}
        {panel === 'email' && <EmailPage returned={outlookReturn} onBack={() => setPanel(null)} />}
        {panel === 'claudemail' && <ClaudeMailPage onBack={() => setPanel(null)} onEmail={() => setPanel('email')} />}
        {panel === 'people' && <AdminPage agents={agents} me={me} onBack={() => setPanel(null)} />}
        {panel === 'messages' && <MessengerPage dm={dm} voiceEnabled={config.voice} openChatId={jumpToChat} onOpened={chatOpened} onBack={() => setPanel(null)} />}
        {/* An agent is a page over whatever is open, last so it is on top. */}
        {editing && (
          <AgentSheet key={editing.id || 'new'} agent={editing} config={config} me={me} modules={modules || []} onClose={() => setEditing(null)}
            onSaved={() => { setEditing(null); loadAgents(); }}
            onOpenChat={(id, draft) => { setEditing(null); openChat(id, draft); }}
            onOpenCase={(key) => { setEditing(null); openCase(key); }}
            onOpenShelf={() => { setEditing(null); setPanel('files'); }} />
        )}
      </main>

      {panel === 'activity' && <MyActivitySheet onClose={() => setPanel(null)} />}
      <NotifyPrompt />
      {me.role === 'master' && petOn && (
        <Pet me={me} due={due} expiring={expiring} unread={dm.unread} canShelf={!modules || modules.includes('shelf')}
          canTalk={agents.length > 0} voiceEnabled={config.voice}
          onOpen={(p) => { setPanel(p); setDrawer(false); }} onOpenChat={openChat}
          onChatSaved={() => { loadConvs(); loadDue(); }} />
      )}
      <MessageToast toast={dm.toast} onClose={dm.dismissToast}
        onOpen={(id) => { dm.dismissToast(); setJumpToChat(id); setPanel('messages'); setDrawer(false); }} />
    </div>
  );
}
