import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, MessageCircle, BellRing, Radar, Users, ListTodo, AudioLines, Captions, Languages, Building2, ClipboardList, ListChecks, CalendarCheck, HardHat, Package, Split, Moon, Sun, FileSignature, Inbox, BookUser, Receipt, KeyRound, UsersRound, Activity, FileClock, ChevronRight, MailCheck, Search, NotebookPen, PencilRuler, PawPrint, Smile, Timer, Plug, DatabaseBackup, Newspaper, Box, Globe, Monitor, Bot, Eye } from 'lucide-react';
import Icon from './Icon';
import { CaseTimeSheet } from './CaseRails';
import { Row, Count } from './NavRow';
import { THEMES, currentTheme, setTheme } from '../lib/theme';

/**
 * The gear in the sidebar footer, and the menu it opens above itself.
 *
 * These are places rather than preferences, but they are places you visit
 * occasionally, so they live behind one button instead of taking a permanent row each
 * away from the chat list.
 *
 * Two of them can be waiting on you -- a licence about to lapse, a to-do that is due --
 * and a number nobody can see is a number that stops working. So the counts stay on the
 * items inside, and a single dot on the gear says "something in here wants you".
 *
 * Theme is the one real preference in here. Its swatches sit at the foot of the menu,
 * and choosing one leaves the menu open, so you can try each against the app behind it
 * before settling.
 */
// One folding group of rows. Closed, it is a single line (with the total of any counts
// inside, so nothing waiting goes unseen); open, it shows its rows. While searching,
// every group opens and keeps only the rows whose name matches. A group with nothing in
// it for this person (no module ticked, or no match) is left out entirely.
function Group({ title, open, onToggle, count = 0, q = '', children }) {
  const term = q.trim().toLowerCase();
  const rows = [].concat(children).filter(Boolean)
    .filter((r) => !term || String(r.props.label).toLowerCase().includes(term));
  if (!rows.length) return null;
  if (term) return <div className="space-y-0.5">{rows}</div>;
  return (
    <div>
      <button onClick={onToggle} aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition hover:bg-white/[0.06]">
        <ChevronRight size={15} className={`text-mute transition ${open ? 'rotate-90' : ''}`} />
        <span className="flex-1">{title}</span>
        {!open && <Count n={count} />}
      </button>
      {open && <div className="space-y-0.5 pb-1 pl-3">{rows}</div>}
    </div>
  );
}

export default function SettingsMenu({ user, expiring = 0, dueTodos = 0, tenantCare, mailRoutingOpen, onMailRouting, addressBookOpen, onAddressBook, whatsappOpen, onWhatsApp, waInboxOpen, onWaInbox, observerOpen, onObserver, needsOpen, onNeeds, feedsOpen, onFeeds, billingOpen, onBilling, teamActivityOpen, onTeamActivity, staffAuditOpen, onStaffAudit, healthOpen, onHealth, backupsOpen, onBackups, aiKeysOpen, onAiKeys, appsOpen, onApps, trackerOpen, onTracker, browserOpen, onBrowser, docRenewalsOpen, onDocRenewals, sharedInbox, sharedInboxOpen, onSharedInbox, myInboxOpen, onMyInbox, filesOpen, todosOpen, translateOpen, meetingsOpen, transcribeOpen, tenantCareOpen, dutiesOpen, checklistsOpen, diaryOpen, onDiary, drawingOpen, onDrawing, attendanceOpen, onAttendance, reportChecksOpen, onReportChecks, myAgentsOpen, onMyAgents, hasBuildings, buildingsOpen, inventoryOpen, buildings3dOpen, onBuildings3d, modules = [], petOn, onPet, faceOn, onFace, renewalsOpen, onRenewals, onFiles, onTodos, onTranslate, onMeetings, onTranscribe, onTenantCare, onDuties, onChecklists, onBuildings, onInventory, onMemory, onEmail, claudeMailOpen, onClaudeMail, onPeople }) {
  const [open, setOpen] = useState(false);
  const [theme, setWorn] = useState(currentTheme);
  const wrap = useRef(null);
  // One group open at a time; Work first, since that is where the counts usually are.
  const [group, setGroup] = useState('Work');
  const [q, setQ] = useState('');
  const [timeOpen, setTimeOpen] = useState(false); // Time on cases
  const fold = (name) => ({ q, open: group === name, onToggle: () => setGroup(group === name ? null : name) });

  // Clicking anywhere else, or pressing Escape, puts it away -- the two things everyone
  // tries first when a menu is in the way.
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  // Picking somewhere closes the menu on the way there.
  const go = (fn) => () => { setOpen(false); setQ(''); fn(); };
  const waiting = expiring + dueTodos + (tenantCare?.waiting || 0);
  // Reem's own modules (server/modules.js): a row is there only for the people the master
  // has given it to, and for the master.
  const has = (key) => modules.includes(key);

  return (
    // Not `relative`: the menu is positioned against the footer instead, so it spans
    // the sidebar rather than hanging off the gear. It stays a DOM child here, which is
    // what keeps the outside-click check below working.
    <div ref={wrap}>
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
        aria-label={waiting ? `Settings, ${waiting} need attention` : 'Settings'} title="Settings"
        className={`relative grid size-8 place-items-center rounded-full transition ${open ? 'bg-white/10 text-txt' : 'text-mute hover:bg-white/10 hover:text-txt'}`}>
        <Icon name="gear" size={17} />
        {waiting > 0 && <span className="absolute right-1 top-1 size-[7px] rounded-full bg-warn ring-2 ring-rail" />}
      </button>

      {open && (
        <div role="menu" aria-label="Settings"
          className="menu-glass absolute bottom-full left-2 right-2 z-50 mb-1 max-h-[75vh] overflow-y-auto rounded-xl p-1.5">
          <div className="mb-1 flex items-center gap-2 rounded-lg bg-white/[0.06] px-2.5">
            <Search size={15} className="shrink-0 text-mute" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" autoFocus
              className="w-full bg-transparent py-1.5 text-sm outline-none placeholder:text-mute/70" />
          </div>
          <Group title="Work" {...fold('Work')} count={expiring + dueTodos}>
            {/* Everything Reem has got ready that waits on their tap, across all their chats. */}
            {!user.external && onNeeds && <Row role="menuitem" icon={<BellRing size={17} strokeWidth={1.75} />} label="Needs you" active={needsOpen} onClick={go(onNeeds)} />}
            {/* The morning page: prices, rates, shares, weather and news. The master's alone. */}
            {user.role === 'master' && onFeeds && <Row role="menuitem" icon={<Newspaper size={17} strokeWidth={1.75} />} label="Feeds" active={feedsOpen} onClick={go(onFeeds)} />}
            {has('shelf') && (
              <Row role="menuitem" icon={<Icon name="folder" size={17} />} label="Shelf" active={filesOpen} onClick={go(onFiles)}
                aria-label={expiring ? `Shelf (${expiring} expiring)` : 'Shelf'} badge={<Count n={expiring} />} />
            )}
            {has('todos') && (
              <Row role="menuitem" icon={<ListTodo size={17} strokeWidth={1.75} />} label="To-do" active={todosOpen} onClick={go(onTodos)}
                aria-label={dueTodos ? `To-do (${dueTodos} due)` : 'To-do'} badge={<Count n={dueTodos} />} />
            )}
            {has('duties') && <Row role="menuitem" icon={<ClipboardList size={17} strokeWidth={1.75} />} label="My responsibilities" active={dutiesOpen} onClick={go(onDuties)} />}
            {has('diary') && <Row role="menuitem" icon={<NotebookPen size={17} strokeWidth={1.75} />} label="Diary" active={diaryOpen} onClick={go(onDiary)} />}
            {has('drawing') && <Row role="menuitem" icon={<PencilRuler size={17} strokeWidth={1.75} />} label="Drawing" active={drawingOpen} onClick={go(onDrawing)} />}
            {has('checklists') && <Row role="menuitem" icon={<ListChecks size={17} strokeWidth={1.75} />} label="Checklists" active={checklistsOpen} onClick={go(onChecklists)} />}
            {has('attendance') && <Row role="menuitem" icon={<CalendarCheck size={17} strokeWidth={1.75} />} label="Attendance" active={attendanceOpen} onClick={go(onAttendance)} />}
            {/* Their own proactive agents: never the chat agents or Autonomous Agents. */}
            {has('my_agents') && <Row role="menuitem" icon={<Bot size={17} strokeWidth={1.75} />} label="My agents" active={myAgentsOpen} onClick={go(onMyAgents)} />}
            {has('report_checks') && <Row role="menuitem" icon={<Radar size={17} strokeWidth={1.75} />} label="Autonomous Agents" active={reportChecksOpen} onClick={go(onReportChecks)} />}
            {/* What the case timer in each case chat added up to: their own time only. */}
            {has('case_focus') && <Row role="menuitem" icon={<Timer size={17} strokeWidth={1.75} />} label="Time on cases" onClick={go(() => setTimeOpen(true))} />}
          </Group>
          <Group title="Property" {...fold('Property')} count={tenantCare?.waiting || 0}>
            {has('renewals') && <Row role="menuitem" icon={<FileSignature size={17} strokeWidth={1.75} />} label="Lease renewals" active={renewalsOpen} onClick={go(onRenewals)} />}
            {has('buildings_3d') && <Row role="menuitem" icon={<Box size={17} strokeWidth={1.75} />} label="3D Buildings" active={buildings3dOpen} onClick={go(onBuildings3d)} />}
            {/* Only for the people who look after the tenant inbox (and the master). */}
            {tenantCare?.member && (
              <Row role="menuitem" icon={<Building2 size={17} strokeWidth={1.75} />} label="Tenant care" active={tenantCareOpen} onClick={go(onTenantCare)}
                aria-label={tenantCare.waiting ? `Tenant care (${tenantCare.waiting} waiting)` : 'Tenant care'} badge={<Count n={tenantCare.waiting} />} />
            )}
            {/* Only for the master and for whoever runs a building: the field staff's jobs. */}
            {hasBuildings && <Row role="menuitem" icon={<HardHat size={17} strokeWidth={1.75} />} label="Buildings" active={buildingsOpen} onClick={go(onBuildings)} />}
            {/* The same people keep the inventory of those buildings. */}
            {hasBuildings && <Row role="menuitem" icon={<Package size={17} strokeWidth={1.75} />} label="Inventory" active={inventoryOpen} onClick={go(onInventory)} />}
            {/* A building job: stock on site, deliveries waiting for a manager, manpower. */}
          </Group>
          <Group title="People & mail" {...fold('People & mail')}>
            {has('document_renewals') && <Row role="menuitem" icon={<FileClock size={17} strokeWidth={1.75} />} label="Document renewals" active={docRenewalsOpen} onClick={go(onDocRenewals)} />}
            {/* The master's own inbox, sorted by Reem, with a reply written for each email. */}
            {user.role === 'master' && onMyInbox && <Row role="menuitem" icon={<MailCheck size={17} strokeWidth={1.75} />} label="My inbox" active={myInboxOpen} onClick={go(onMyInbox)} />}
            {has('email') && <Row role="menuitem" icon={<Icon name="mail" size={17} />} label="Email" onClick={go(onEmail)} />}
            {has('claude_mail') && onClaudeMail && <Row role="menuitem" icon={<Plug size={17} strokeWidth={1.75} />} label="Email in Claude.ai" active={claudeMailOpen} onClick={go(onClaudeMail)} />}
            {/* The emails Mail routing passed on to them, answered from the shared address. */}
            {sharedInbox && <Row role="menuitem" icon={<Inbox size={17} strokeWidth={1.75} />} label="Shared inbox" active={sharedInboxOpen} onClick={go(onSharedInbox)} />}
            {/* The shared mailbox: who each email goes to, and who sent what. The master's alone. */}
            {user.role === 'master' && <Row role="menuitem" icon={<Split size={17} strokeWidth={1.75} />} label="Mail routing" active={mailRoutingOpen} onClick={go(onMailRouting)} />}
            {/* The company mailboxes Reem may send to. The master's alone. */}
            {user.role === 'master' && <Row role="menuitem" icon={<BookUser size={17} strokeWidth={1.75} />} label="Address book" active={addressBookOpen} onClick={go(onAddressBook)} />}
            {/* The WhatsApp numbers Reem has for the people they message: their own list, edited by hand. */}
            {onWhatsApp && <Row role="menuitem" icon={<MessageCircle size={17} strokeWidth={1.75} />} label="WhatsApp contacts" active={whatsappOpen} onClick={go(onWhatsApp)} />}
            {user.role === 'master' && onWaInbox && <Row role="menuitem" icon={<MessageCircle size={17} strokeWidth={1.75} />} label="WhatsApp inbox" active={waInboxOpen} onClick={go(onWaInbox)} />}
            {/* What the WhatsApp observer sent in: chats, messages and files, read only. The master and whoever he ticks. */}
            {has('whatsapp_observer') && onObserver && <Row role="menuitem" icon={<Eye size={17} strokeWidth={1.75} />} label="WhatsApp observer" active={observerOpen} onClick={go(onObserver)} />}
            {/* Only the master manages people; the server refuses anyone else. */}
            {user.role === 'master' && <Row role="menuitem" icon={<Users size={17} />} label="People" onClick={go(onPeople)} />}
            {/* How each person is using Reem: questions, emails, files, to-dos. The master's alone. */}
            {user.role === 'master' && onTeamActivity && <Row role="menuitem" icon={<UsersRound size={17} strokeWidth={1.75} />} label="Team activity" active={teamActivityOpen} onClick={go(onTeamActivity)} />}
            {/* Who is doing what in saifsys and how they answer their email. The master's alone. */}
            {user.role === 'master' && onStaffAudit && <Row role="menuitem" icon={<ClipboardCheck size={17} strokeWidth={1.75} />} label="Staff audit" active={staffAuditOpen} onClick={go(onStaffAudit)} />}
          </Group>
          <Group title="Tools" {...fold('Tools')}>
            {has('translate') && <Row role="menuitem" icon={<Languages size={17} strokeWidth={1.75} />} label="Live Translator" active={translateOpen} onClick={go(onTranslate)} />}
            {has('meetings') && <Row role="menuitem" icon={<AudioLines size={17} strokeWidth={1.75} />} label="Meetings" active={meetingsOpen} onClick={go(onMeetings)} />}
            {has('transcribe') && <Row role="menuitem" icon={<Captions size={17} strokeWidth={1.75} />} label="Transcribe" active={transcribeOpen} onClick={go(onTranscribe)} />}
            {has('memory') && <Row role="menuitem" icon={<Icon name="brain" size={17} />} label="Memory" onClick={go(onMemory)} />}
            {/* Reem using websites: the master's on/off and everyone's own logins. */}
            {has('browser') && onBrowser && <Row role="menuitem" icon={<Globe size={17} strokeWidth={1.75} />} label="Browser" active={browserOpen} onClick={go(onBrowser)} />}
            {/* What the AI cost, by person, job and model. The master's alone. */}
            {user.role === 'master' && <Row role="menuitem" icon={<Receipt size={17} strokeWidth={1.75} />} label="Billing" active={billingOpen} onClick={go(onBilling)} />}
            {/* Disk, memory, database and backups, and how fast they grow. The master's alone. */}
            {user.role === 'master' && onHealth && <Row role="menuitem" icon={<Activity size={17} strokeWidth={1.75} />} label="Server health" active={healthOpen} onClick={go(onHealth)} />}
            {/* The database and every uploaded file, to download and keep. The master's alone. */}
            {user.role === 'master' && onBackups && <Row role="menuitem" icon={<DatabaseBackup size={17} strokeWidth={1.75} />} label="Backups" active={backupsOpen} onClick={go(onBackups)} />}
            {/* The Claude and OpenAI keys everyone uses; anyone's own are on their profile in People. */}
            {user.role === 'master' && onAiKeys && <Row role="menuitem" icon={<KeyRound size={17} strokeWidth={1.75} />} label="AI keys" active={aiKeysOpen} onClick={go(onAiKeys)} />}
            {/* Mailboxes connected to Claude.ai as custom connectors. The master's alone. */}
            {user.role === 'master' && onApps && <Row role="menuitem" icon={<Plug size={17} strokeWidth={1.75} />} label="Apps" active={appsOpen} onClick={go(onApps)} />}
            {/* The activity tracker on employee PCs: the days per person for whoever holds the module (HR); the switches and paired PCs for the master. */}
            {has('activity_reports') && onTracker && <Row role="menuitem" icon={<Monitor size={17} strokeWidth={1.75} />} label="Activity reports" active={trackerOpen} onClick={go(onTracker)} />}
            {/* The pet is still being tried out: the master's alone, off until switched on here.
                A switch, not a place, so the menu stays open. */}
            {user.role === 'master' && onPet && (
              <Row role="menuitemcheckbox" aria-checked={!!petOn} icon={<PawPrint size={17} strokeWidth={1.75} />} label="Buddy (pet)" onClick={onPet}
                badge={(
                  <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${petOn ? 'bg-p1' : 'bg-white/15'}`}>
                    <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${petOn ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                )} />
            )}
            {/* The agent's face talking while a reply is read aloud. Everyone but external users;
                on until switched off, on this device. */}
            {onFace && (
              <Row role="menuitemcheckbox" aria-checked={!!faceOn} icon={<Smile size={17} strokeWidth={1.75} />} label="Talking face" onClick={onFace}
                badge={(
                  <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${faceOn ? 'bg-p1' : 'bg-white/15'}`}>
                    <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${faceOn ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                )} />
            )}
          </Group>
          <div className="mt-1 flex items-center gap-3 border-t border-stroke/60 px-3 pb-1.5 pt-2.5">
            <span className="flex-1 text-[11px] font-medium text-mute/80">Theme</span>
            {THEMES.map((t) => {
              const worn = t.id === theme;
              return (
                <button key={t.id} role="menuitemradio" aria-checked={worn} onClick={() => setWorn(setTheme(t.id))} title={t.name} aria-label={`${t.name} theme`}
                  // The theme's own accent, fading toward its background: the dark one comes
                  // out deep, the light one soft, and the moon or sun says which is which.
                  style={{ background: `linear-gradient(135deg, ${t.accent}, color-mix(in srgb, ${t.accent} 55%, ${t.ground}))` }}
                  className={`grid size-8 place-items-center rounded-full text-white shadow-lg transition hover:scale-105 active:scale-95 ${worn ? 'outline outline-2 outline-offset-2 outline-p1' : ''}`}>
                  {t.light ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {timeOpen && <CaseTimeSheet onClose={() => setTimeOpen(false)} />}
    </div>
  );
}
