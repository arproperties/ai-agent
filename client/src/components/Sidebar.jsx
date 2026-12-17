import { useEffect, useRef, useState } from 'react';
import { Search, X, Users, Eye, ChevronRight, MoreHorizontal, Pencil, Pin, PinOff, Copy, Box, Building2 } from 'lucide-react';
import { api } from '../lib/api';
import { groupChats } from '../lib/chatGroups';
import Icon from './Icon';
import Avatar from './Avatar';
import { NotifyBell } from './Notifications';
import { Row } from './NavRow';
import SettingsMenu from './SettingsMenu';
import UpdateButton from './UpdateButton';
import AccountSwitcher from './AccountSwitcher';

// The sidebar is deliberately monochrome. Every destination is the same quiet row, so
// the eye lands on the chat you are looking for rather than on the furniture. Colour is
// spent only where it carries information: an agent's avatar (which is how you tell one
// agent from another) and a count that wants attention.

// wrap each occurrence of q in <mark>
function Highlight({ text, q }) {
  if (!q) return text;
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'));
  return parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded bg-p1/35 px-0.5 text-txt">{p}</mark> : p));
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  return <span>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>;
}

function when(ts) {
  const d = new Date(ts * 1000);
  const days = Math.floor((Date.now() - d) / 86400000);
  if (days < 1 && d.getDate() === new Date().getDate()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

// Sentence case and no letter-spacing: a heading here is a whisper, not a banner.
const Label = ({ children, action }) => (
  <div className="flex items-center justify-between px-2.5 pb-1 pt-4 text-[11px] font-medium text-mute/80">
    <span>{children}</span>{action}
  </div>
);

export default function Sidebar({ user, agents, convs, activeConvId, filesOpen, expiring = 0, dueTodos = 0, todosOpen, onTodos, translateOpen, onTranslate, meetingsOpen, onMeetings, transcribeOpen, onTranscribe, tenantCare, tenantCareOpen, onTenantCare, mailRoutingOpen, onMailRouting, addressBookOpen, onAddressBook, whatsappOpen, onWhatsApp, waInboxOpen, onWaInbox, observerOpen, onObserver, needsOpen, onNeeds, feedsOpen, onFeeds, billingOpen, onBilling, teamActivityOpen, onTeamActivity, staffAuditOpen, onStaffAudit, healthOpen, onHealth, backupsOpen, onBackups, aiKeysOpen, onAiKeys, appsOpen, onApps, trackerOpen, onTracker, browserOpen, onBrowser, docRenewalsOpen, onDocRenewals, sharedInbox, sharedInboxOpen, onSharedInbox, myInboxOpen, onMyInbox, dutiesOpen, onDuties, checklistsOpen, onChecklists, diaryOpen, onDiary, drawingOpen, onDrawing, attendanceOpen, onAttendance, reportChecksOpen, onReportChecks, myAgentsOpen, onMyAgents, hasBuildings, buildingsOpen, onBuildings, inventoryOpen, onInventory, buildings3dOpen, onBuildings3d, renewalsOpen, onRenewals, modules, petOn, onPet, faceOn, onFace, messagesOpen, unreadMessages = 0, onMessages, onNewChat, onOpenConv, onDeleteConv, onRenameConv, onPinConv, onEditAgent, onTeam3d, onOffice, onFiles, onMemory, onEmail, claudeMailOpen, onClaudeMail, onPeople, onActivity, onLogout, onSwitchAccount, onAddAccount, onClose, onCollapse }) {
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState(null);
  const searchRef = useRef(null);
  const [menuFor, setMenuFor] = useState(null); // chat whose ⋯ menu is open
  const [renaming, setRenaming] = useState(null); // { id, title } while a name is being typed
  // The person's other accounts signed in on this browser, for "Copy to …" in a chat's menu:
  // a chat worked out in the private account can be moved to the business one (chatCopy.js).
  // Asked each time a menu opens, since an account can be signed out elsewhere.
  const [others, setOthers] = useState([]);
  const [copyNote, setCopyNote] = useState('');
  useEffect(() => {
    if (menuFor == null) return;
    api.get('/auth/accounts').then((r) => setOthers(r.accounts || [])).catch(() => setOthers([]));
  }, [menuFor]);
  const copyTo = async (convId, account) => {
    setMenuFor(null);
    try {
      await api.post(`/conversations/${convId}/copy`, { to: account.id });
      setCopyNote(`Copied to ${account.name}. Switch to that account to see it under Today.`);
    } catch (e) {
      setCopyNote(e.message || 'Could not copy the chat');
    }
    setTimeout(() => setCopyNote(''), 5000);
  };
  const cancelRename = useRef(false);
  const [teamOpen, setTeamOpen] = useState(() => { try { return localStorage.getItem('teamOpen') === '1'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('teamOpen', teamOpen ? '1' : '0'); } catch { /* private window */ } }, [teamOpen]);
  // Only shown once somebody has actually looked at this account, so it is silent for
  // anyone nobody inspects - and impossible to miss for anyone who is.
  const [watched, setWatched] = useState(0);
  useEffect(() => { api.get('/access').then((r) => setWatched(r.length)).catch(() => {}); }, []);

  useEffect(() => {
    const term = q.trim();
    if (!term) { setResults(null); return; }
    const t = setTimeout(() => api.get(`/conversations/search?q=${encodeURIComponent(term)}`).then(setResults).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q, convs]);

  const closeSearch = () => { setQ(''); setResults(null); setSearching(false); };
  const showTeam = user.role === 'master' || agents.length > 1;
  // Pinned chats get their own heading at the top and leave the date headings, so a chat
  // you keep coming back to is never buried under this week's ones.
  const pinned = convs.filter((c) => c.pinned_at);
  const groups = [
    ...(pinned.length ? [{ label: 'Pinned', items: pinned }] : []),
    ...groupChats(convs.filter((c) => !c.pinned_at)),
  ];

  // One chat row, used by both the grouped list and the search results. Search is the
  // only place the snippet appears: in the idle list it doubles the height of every row
  // to repeat what the title already says, but while searching it is the whole point --
  // it shows you which chat the match is in.
  const chatRow = (c, { snippet }) => {
    const a = byId[c.agent_id];
    if (renaming?.id === c.id) {
      // Enter or tapping away keeps the new name; Escape (or an empty name) leaves it as it was.
      const save = () => {
        if (cancelRename.current) { cancelRename.current = false; return; }
        const t = renaming.title.trim();
        setRenaming(null);
        if (t && t !== c.title) onRenameConv(c.id, t);
      };
      return (
        <li key={c.id} className="flex items-center rounded-lg bg-white/10 px-2.5">
          <input autoFocus value={renaming.title} maxLength={120} aria-label="Chat name"
            onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
            onFocus={(e) => e.target.select()} onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { cancelRename.current = true; setRenaming(null); } }}
            className="w-full bg-transparent py-[7px] text-sm outline-none" />
        </li>
      );
    }
    const open = menuFor === c.id;
    return (
      <li key={c.id} className={`group relative flex items-center rounded-lg transition ${c.id === activeConvId ? 'bg-white/10' : 'hover:bg-white/[0.06]'}`}>
        <button onClick={() => onOpenConv(c.id)} className="flex min-w-0 flex-1 items-center gap-2.5 py-[7px] pl-2.5 text-left">
          {snippet && (a
            ? <Avatar icon={a.icon} color={a.color} size={22} className="shadow-none" />
            : <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-white/10 text-mute"><Icon name="sparkles" size={12} /></span>)}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm"><Highlight text={c.title || 'Untitled'} q={results && q.trim()} /></span>
              {snippet && <span className="shrink-0 text-[11px] text-mute">{when(c.updated_at)}</span>}
            </span>
            {snippet && c.snippet && <span className="mt-0.5 line-clamp-2 text-xs leading-snug text-mute"><Highlight text={c.snippet} q={q.trim()} /></span>}
          </span>
        </button>
        {/* Hidden until hover only where there is a mouse: a tablet or phone has no
            hover, so there it is always shown or the chat could never be renamed or deleted. */}
        <button onClick={() => setMenuFor(open ? null : c.id)} aria-label="Chat options" aria-expanded={open}
          className={`mr-1 grid size-8 shrink-0 place-items-center rounded-md text-mute hover:bg-white/10 hover:text-txt ${open ? 'bg-white/10 text-txt' : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100'}`}>
          <MoreHorizontal size={16} />
        </button>
        {open && (<>
          <div className="fixed inset-0 z-40" onClick={() => setMenuFor(null)} />
          <div className="absolute right-1 top-full z-50 mt-1 w-56 overflow-hidden rounded-lg border border-stroke bg-surface py-1 text-sm shadow-xl">
            <button onClick={() => { setMenuFor(null); onPinConv(c.id, !c.pinned_at); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/10">
              {c.pinned_at ? <><PinOff size={14} /> Unpin</> : <><Pin size={14} /> Pin</>}
            </button>
            <button onClick={() => { setMenuFor(null); setRenaming({ id: c.id, title: c.title || '' }); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/10">
              <Pencil size={14} /> Rename
            </button>
            {others.map((a) => (
              <button key={a.id} onClick={() => copyTo(c.id, a)}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/10">
                <Copy size={14} className="shrink-0" /> <span className="truncate">Copy to {a.name}</span>
              </button>
            ))}
            <button onClick={() => { setMenuFor(null); onDeleteConv(c.id); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-bad hover:bg-white/10">
              <Icon name="trash" size={14} /> Delete
            </button>
          </div>
        </>)}
      </li>
    );
  };

  return (
    <div className="flex h-full flex-col pt-safe">
      <UpdateButton />
      <header className="flex items-center justify-between px-4 pb-2 pt-2 text-xs tracking-[0.14em] text-mute">
        <span>REEM</span>
        <span className="flex items-center gap-3"><Clock />
          <button onClick={onClose} aria-label="Close menu" className="-mr-2 grid size-8 place-items-center rounded-full hover:bg-white/10 md:hidden"><Icon name="x" size={18} /></button>
          {/* On a computer the menu can be folded away to give the chat the whole width. */}
          <button onClick={onCollapse} aria-label="Hide menu" title="Hide menu" className="-mr-2 hidden size-8 place-items-center rounded-full hover:bg-white/10 hover:text-txt md:grid"><Icon name="railClose" size={18} /></button>
        </span>
      </header>

      {/* New chat and Team chat sit side by side as buttons; search is a row below. */}
      <div className="flex gap-2 px-4 pb-2">
        <button onClick={onNewChat}
          className="flex flex-1 items-center justify-center gap-2 rounded-full bg-gradient-to-br from-p1 to-p2 py-2.5 text-sm font-medium text-white shadow-lg shadow-p1/25 transition active:scale-[0.98]">
          <Icon name="edit" size={17} /> New chat
        </button>
        {/* Team chat: messages between people - separate from the AI chats below. Not for
            someone external, who has no team here. */}
        {!user.external && <button onClick={onMessages} aria-label={unreadMessages ? `Team chat, ${unreadMessages} unread` : 'Team chat'}
          className={`relative flex flex-1 items-center justify-center gap-2 rounded-full border py-2.5 text-sm font-medium transition active:scale-[0.98] ${messagesOpen ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-200' : 'border-stroke bg-white/[0.05] hover:bg-white/10'}`}>
          <Users size={17} className="text-emerald-300" /> Team chat
          {unreadMessages > 0 && (
            <span className="absolute -right-1 -top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-semibold text-white ring-2 ring-rail">
              {unreadMessages > 99 ? '99+' : unreadMessages}
            </span>
          )}
        </button>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        {/* With a single agent the grid is just one avatar saying what the whole app
            already says, so only show it to the master (who adds agents here) or to
            anyone who really does have a team. */}
        {showTeam && (<>
          {/* Folded by default: a big team would otherwise push the chats off the screen. */}
          <div className="flex items-center">
            <button onClick={() => setTeamOpen(!teamOpen)} aria-expanded={teamOpen}
              className="flex flex-1 items-center justify-between px-2.5 pb-1 pt-4 text-[11px] font-medium text-mute/80 hover:text-txt">
              <span className="flex items-center gap-1">Your team <ChevronRight size={13} className={`transition ${teamOpen ? 'rotate-90' : ''}`} /></span>
              <span>{agents.length}</span>
            </button>
            {/* The team as a place to walk round (TeamView3D.jsx): the master's. */}
            {onTeam3d && user.role === 'master' && (
              <button onClick={onTeam3d} title="See your team in 3D" aria-label="See your team in 3D"
                className="mr-1 mt-3 flex items-center gap-1 rounded-full border border-p1/40 bg-p1/15 px-2 py-0.5 text-[10px] font-semibold text-p1 transition hover:bg-p1/25">
                <Box size={11} /> 3D
              </button>
            )}
            {/* The Office (OfficeView.jsx): Reem's background jobs as employees keeping office hours. */}
            {onOffice && user.role === 'master' && (
              <button onClick={onOffice} title="Watch your virtual employees at work" aria-label="Open the Office"
                className="mr-1 mt-3 flex items-center gap-1 rounded-full border border-p1/40 bg-p1/15 px-2 py-0.5 text-[10px] font-semibold text-p1 transition hover:bg-p1/25">
                <Building2 size={11} /> Office
              </button>
            )}
          </div>
          {teamOpen && <div className="grid grid-cols-4 gap-y-3 px-1.5 pt-1">
            {agents.map((a) => (
              <button key={a.id} onClick={() => onEditAgent(a)} title={`Edit ${a.name}`} className="group flex flex-col items-center gap-1">
                <Avatar icon={a.icon} color={a.color} size={36} className="transition group-hover:scale-105 group-active:scale-95" />
                <span className="w-full truncate px-0.5 text-center text-[11px] text-mute group-hover:text-txt">{a.name.split(' ')[0]}</span>
              </button>
            ))}
            {/* Only the master creates agents; the server refuses anyone else, so do not
                offer a form that can only end in "Not allowed". */}
            {user.role === 'master' && (
              <button onClick={() => onEditAgent({})} className="group flex flex-col items-center gap-1" aria-label="New agent">
                <span className="grid size-9 place-items-center rounded-full border border-dashed border-white/25 text-mute transition group-hover:border-p1 group-hover:text-p1">
                  <Icon name="plus" size={16} />
                </span>
                <span className="text-[11px] text-mute">Add</span>
              </button>
            )}
          </div>}
        </>)}

        {/* Search sits under the team, just above the chats it searches. */}
        <div className="mt-3">
          {searching ? (
            <div className="flex items-center gap-2.5 rounded-lg bg-white/[0.06] px-2.5">
              <Search size={17} className="shrink-0 text-mute" />
              <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats"
                onKeyDown={(e) => e.key === 'Escape' && closeSearch()}
                className="w-full bg-transparent py-[7px] text-sm outline-none placeholder:text-mute/70" />
              <button onClick={closeSearch} aria-label="Clear search" className="shrink-0 text-mute hover:text-txt"><X size={15} /></button>
            </div>
          ) : (
            <Row icon={<Search size={17} />} label="Search chats"
              onClick={() => { setSearching(true); requestAnimationFrame(() => searchRef.current?.focus()); }} />
          )}
        </div>

        {/* Searching replaces the date headings with one flat list of matches: the
            groupings are about recency, which is not what you are scanning for. */}
        {results ? (
          <>
            <Label>{results.length ? `Results for “${q.trim()}”` : 'Results'}</Label>
            <ul className="space-y-0.5">
              {results.length === 0 && <li className="px-2.5 py-3 text-sm text-mute">No chats match “{q.trim()}”</li>}
              {results.map((c) => chatRow(c, { snippet: true }))}
            </ul>
          </>
        ) : convs.length === 0 ? (
          <>
            <Label>Chats</Label>
            <p className="px-2.5 py-3 text-sm text-mute">Your chats will appear here</p>
          </>
        ) : (
          groups.map((g) => (
            <div key={g.label}>
              <Label>{g.label}</Label>
              <ul className="space-y-0.5">{g.items.map((c) => chatRow(c, { snippet: false }))}</ul>
            </div>
          ))
        )}
      </div>

      {copyNote && <p role="status" className="mx-3 mb-2 rounded-lg bg-white/10 px-3 py-2 text-xs leading-snug">{copyNote}</p>}
      {/* relative: the settings menu opens against this, so it spans the sidebar. */}
      <div className="relative border-t border-stroke/60 p-2 pb-safe">
        <div className="flex items-center gap-1 rounded-lg px-1.5 py-2">
          <AccountSwitcher user={user} onSwitch={onSwitchAccount} onAdd={onAddAccount} />
          {false && watched > 0 && ( /* hidden for everyone for now */
            <button onClick={onActivity} aria-label="Who has looked at your workspace" title="Who has looked at your workspace"
              className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
              <Eye size={16} />
            </button>
          )}
          <SettingsMenu user={user} expiring={expiring} dueTodos={dueTodos} tenantCare={tenantCare} mailRoutingOpen={mailRoutingOpen} onMailRouting={onMailRouting} addressBookOpen={addressBookOpen} onAddressBook={onAddressBook} whatsappOpen={whatsappOpen} onWhatsApp={onWhatsApp} waInboxOpen={waInboxOpen} onWaInbox={onWaInbox} observerOpen={observerOpen} onObserver={onObserver} needsOpen={needsOpen} onNeeds={onNeeds} feedsOpen={feedsOpen} onFeeds={onFeeds} billingOpen={billingOpen} onBilling={onBilling} teamActivityOpen={teamActivityOpen} onTeamActivity={onTeamActivity} staffAuditOpen={staffAuditOpen} onStaffAudit={onStaffAudit} healthOpen={healthOpen} onHealth={onHealth} backupsOpen={backupsOpen} onBackups={onBackups} aiKeysOpen={aiKeysOpen} onAiKeys={onAiKeys} appsOpen={appsOpen} onApps={onApps} claudeMailOpen={claudeMailOpen} onClaudeMail={onClaudeMail} trackerOpen={trackerOpen} onTracker={onTracker} browserOpen={browserOpen} onBrowser={onBrowser} docRenewalsOpen={docRenewalsOpen} onDocRenewals={onDocRenewals} sharedInbox={sharedInbox} sharedInboxOpen={sharedInboxOpen} onSharedInbox={onSharedInbox} myInboxOpen={myInboxOpen} onMyInbox={onMyInbox}
            filesOpen={filesOpen} todosOpen={todosOpen} translateOpen={translateOpen} meetingsOpen={meetingsOpen} transcribeOpen={transcribeOpen} tenantCareOpen={tenantCareOpen} dutiesOpen={dutiesOpen} checklistsOpen={checklistsOpen} diaryOpen={diaryOpen} onDiary={onDiary} drawingOpen={drawingOpen} onDrawing={onDrawing} attendanceOpen={attendanceOpen} onAttendance={onAttendance} reportChecksOpen={reportChecksOpen} onReportChecks={onReportChecks} myAgentsOpen={myAgentsOpen} onMyAgents={onMyAgents} hasBuildings={hasBuildings} buildingsOpen={buildingsOpen} inventoryOpen={inventoryOpen} buildings3dOpen={buildings3dOpen} onBuildings3d={onBuildings3d} renewalsOpen={renewalsOpen} onRenewals={onRenewals} modules={modules} petOn={petOn} onPet={onPet} faceOn={faceOn} onFace={onFace}
            onFiles={onFiles} onTodos={onTodos} onTranslate={onTranslate} onMeetings={onMeetings} onTranscribe={onTranscribe} onTenantCare={onTenantCare} onDuties={onDuties} onChecklists={onChecklists} onBuildings={onBuildings} onInventory={onInventory}
            onMemory={onMemory} onEmail={onEmail} onPeople={onPeople} />
          <NotifyBell />
          <button onClick={onLogout} aria-label="Sign out" title="Sign out" className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
            <Icon name="logout" size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}
