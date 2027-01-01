import { useEffect, useState } from 'react';
import { HardHat, BarChart3, BedDouble, BellRing, CalendarDays, ClipboardCheck, HandCoins, Mail, MessageSquareText, ClipboardList, Compass, DoorOpen, Eye, FileClock, Globe, History, Landmark, LayoutDashboard, ListChecks, Megaphone, MessagesSquare, Receipt, Search, UserPlus, Users, Wrench } from 'lucide-react';
import { api } from '../lib/api';
import { isCrew } from '../lib/actions';
import { can } from '../lib/modules';
import Icon from './Icon';
import { AGENT_COLORS } from './Avatar';
import { NotifyBell } from './Notifications';
import SettingsMenu from './SettingsMenu';
import PlaceSwitch from './PlaceSwitch';
import Logo from './Logo';

// The sidebar is the app's main nav: the places you can go. The chats themselves - New
// chat, Team chat and the history - live beside the chat, in ChatHistory.

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  return <span>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>;
}

/**
 * One of the main places: a coloured disc, its name, and a line saying what is in there.
 * The sections inside each (Leasing's tabs, the reports, the kinds of alert) are chosen on
 * the page itself, so the sidebar stays a few rows long. `badge` is a count asking for attention.
 */
function Place({ Ico, color, label, hint, here, onClick, badge = 0 }) {
  return (
    <button onClick={onClick} aria-current={here ? 'page' : undefined}
      className={`group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition ${here ? 'bg-white/10' : 'hover:bg-white/[0.06]'}`}>
      <span className={`grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white shadow-lg transition group-hover:scale-105 group-active:scale-95 ${AGENT_COLORS[color] || color}`}>
        <Ico size={16} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${here ? 'font-medium text-txt' : 'text-txt/90'}`}>{label}</span>
        <span className="block truncate text-[11px] text-mute">{hint}</span>
      </span>
      {badge > 0 && <span className="shrink-0 rounded-full bg-bad px-1.5 text-[11px] font-semibold leading-[18px] text-white">{badge > 99 ? '99+' : badge}</span>}
    </button>
  );
}

export default function Sidebar({ onPlace, user, agents, filesOpen, expiring = 0, dueTodos = 0, todosOpen, onTodos, meetingsOpen, onMeetings, transcribeOpen, onTranscribe, dutiesOpen, onDuties, checklistsOpen, onChecklists, propertiesOpen, onProperties, chatsOpen, unreadMessages = 0, onChats, tourOpen, onTour, leasingOpen, leasingTab, onLeasing, onEditAgent, onFiles, onMemory, onEmail, onPeople, sourcesOpen, onSources, activityLogOpen, onActivityLog, accountsOpen, onAccounts, regionOpen, onRegion, onActivity, onLogout, onClose }) {
  // Only shown once somebody has actually looked at this account, so it is silent for
  // anyone nobody inspects - and impossible to miss for anyone who is.
  const [watched, setWatched] = useState(0);
  useEffect(() => { api.get('/access').then((r) => setWatched(r.length)).catch(() => {}); }, []);
  // How many leasing alerts of each kind are open (overdue, due today, a contract missing…), counted again when Leasing is opened or left.
  const [alerts, setAlerts] = useState({ count: 0, rules: {} });
  useEffect(() => { api.get('/leasing/alerts/count').then(setAlerts).catch(() => {}); }, [leasingOpen, leasingTab]);
  // Text replies not read yet, for the Text messages badge; looked at again every minute.
  const [texts, setTexts] = useState(0);
  useEffect(() => {
    if (!can('sms')) return undefined;
    const look = () => api.get('/leasing/sms/unread').then((r) => setTexts(r.unread)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // What tenants wrote from their portal that nobody in the office has read yet.
  const [portal, setPortal] = useState(0);
  useEffect(() => {
    if (!can('portal')) return undefined;
    const look = () => api.get('/leasing/portal/summary').then((r) => setPortal(r.waiting)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // Repairs tenants sent from their portal that nobody is on yet: each is already a work order.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!can('workorders')) return undefined;
    const look = () => api.get('/leasing/work-orders?status=open&from_tenant=true').then((r) => setAsked(r.work_orders.length)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // What waits for the manager over the cleaner and maintenance: jobs nobody has, units to send the cleaner to, finished work to look through.
  const [crew, setCrew] = useState(0);
  useEffect(() => {
    if (!can('workorders') || isCrew()) return undefined;
    const look = () => api.get('/leasing/crew/count').then((r) => setCrew(r.waiting)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // Inspections tenants did on their phone that nobody has looked through yet.
  const [sent, setSent] = useState(0);
  useEffect(() => {
    if (!can('leasing')) return undefined;
    const look = () => api.get('/leasing/inspections?count=1').then((r) => setSent(r.waiting)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // Airbnb units that need cleaning now.
  const [dirty, setDirty] = useState(0);
  useEffect(() => {
    if (!can('airbnb')) return undefined;
    const look = () => api.get('/leasing/airbnb/count').then((r) => setDirty(r.dirty)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab]);

  // Bonus sheets sent in that the admin has not answered yet.
  const [sheets, setSheets] = useState(0);
  useEffect(() => {
    if (user.role !== 'master') return undefined;
    const look = () => api.get('/leasing/bonuses/count').then((r) => setSheets(r.waiting)).catch(() => {});
    look();
    const t = setInterval(look, 60000);
    return () => clearInterval(t);
  }, [leasingOpen, leasingTab, user.role]);

  // The main places. What is inside each is chosen on its own page.
  const places = [
    { module: 'tour', Ico: Compass, color: 'from-fuchsia-400 to-violet-600 shadow-fuchsia-500/30', label: '3D Navigation', hint: 'Walk the whole app in 3D', here: tourOpen, onClick: onTour },
    { module: 'overview', Ico: LayoutDashboard, color: 'amber', label: 'Overview', hint: 'Occupancy, rent and what needs attention', here: leasingOpen && leasingTab === 'overview', onClick: () => onLeasing('overview') },
    { module: 'chats', Ico: MessagesSquare, color: 'from-cyan-400 to-blue-600 shadow-cyan-500/30', label: 'Chats', hint: 'Riley, and your team chat', here: chatsOpen, onClick: onChats, badge: unreadMessages },
    { module: 'leasing', Ico: ClipboardList, color: 'teal', label: 'Leasing', hint: 'Leases, the 3D view and the calendar',
      here: leasingOpen && ['bookings', 'vacant', '3d', 'calendar', 'archive'].includes(leasingTab), onClick: () => onLeasing(['vacant', '3d', 'calendar', 'archive'].includes(leasingTab) ? leasingTab : 'bookings') },
    { module: 'leasing', Ico: ListChecks, color: 'from-emerald-400 to-teal-600 shadow-emerald-500/30', label: 'Inspections', hint: sent ? `${sent} from tenants to look through` : 'Before a lease, from tenants, any time, move-out',
      here: leasingOpen && leasingTab === 'inspections', onClick: () => onLeasing('inspections'), badge: sent },
    { module: 'tenants', Ico: Users, color: 'rose', label: 'Tenants', hint: 'The people and companies renting', here: leasingOpen && leasingTab === 'tenants', onClick: () => onLeasing('tenants') },
    { module: 'prospects', Ico: UserPlus, color: 'amber', label: 'Prospects', hint: 'People interested in a unit', here: leasingOpen && leasingTab === 'prospects', onClick: () => onLeasing('prospects') },
    { module: 'applications', Ico: ClipboardCheck, color: 'teal', label: 'Applications', hint: 'Rental applications and background checks', here: leasingOpen && leasingTab === 'applications', onClick: () => onLeasing('applications') },
    { module: 'calendar', Ico: CalendarDays, color: 'from-violet-400 to-fuchsia-600 shadow-violet-500/30', label: 'Calendar', hint: 'Tours, notes, Airbnb and Vrbo, move-ins', here: leasingOpen && leasingTab === 'agenda', onClick: () => onLeasing('agenda') },
    { module: 'airbnb', Ico: BedDouble, color: 'from-rose-400 to-red-600 shadow-rose-500/30', label: 'Airbnb', hint: dirty ? `${dirty} to clean` : 'Guests, clean or dirty, blocked nights', here: leasingOpen && leasingTab === 'airbnb', onClick: () => onLeasing('airbnb'), badge: dirty },
    { module: 'workorders', Ico: Wrench, color: 'from-sky-400 to-cyan-600 shadow-sky-500/30', label: isCrew() ? 'My jobs' : 'Work orders', hint: isCrew() ? 'What is given to you' : 'Repairs: what is open, and who has it', badge: asked, here: leasingOpen && leasingTab === 'workorders', onClick: () => onLeasing('workorders') },
    !isCrew() && { module: 'workorders', Ico: HardHat, color: 'from-fuchsia-400 to-pink-600 shadow-pink-500/30', label: 'Crew', hint: crew ? `${crew} waiting for you` : 'Your cleaner and maintenance, who does what', badge: crew, here: leasingOpen && leasingTab === 'crew', onClick: () => onLeasing('crew') },
    { module: can('sms') ? 'sms' : 'smsbulk', Ico: MessageSquareText, color: 'from-green-400 to-emerald-600 shadow-emerald-500/30', label: 'Text messages', hint: texts ? `${texts} new repl${texts === 1 ? 'y' : 'ies'}` : 'Texts to tenants, and their replies',
      here: leasingOpen && leasingTab === 'sms', onClick: () => onLeasing('sms'), badge: texts },
    { module: 'portal', Ico: DoorOpen, color: 'from-sky-400 to-indigo-600 shadow-indigo-500/30', label: 'Tenant portal', hint: portal ? `${portal} new from tenants` : 'Tenant accounts, their requests, notices',
      here: leasingOpen && leasingTab === 'portal', onClick: () => onLeasing('portal'), badge: portal },
    { module: 'bonuses', Ico: HandCoins, color: 'from-yellow-400 to-amber-600 shadow-amber-500/30', label: 'Bonuses', hint: sheets ? `${sheets} to approve` : 'What the property managers earned',
      here: leasingOpen && leasingTab === 'bonuses', onClick: () => onLeasing('bonuses'), badge: sheets },
    { module: 'reports', Ico: BarChart3, color: 'violet', label: 'Reports', hint: 'Daily, rent roll, overdue, collections', here: leasingOpen && leasingTab === 'reports', onClick: () => onLeasing('reports') },
    { module: 'alerts', Ico: BellRing, color: 'from-orange-400 to-red-500 shadow-red-500/30', label: 'Alerts', hint: alerts.count ? `${alerts.count} need${alerts.count === 1 ? 's' : ''} attention` : 'Nothing needs attention',
      here: leasingOpen && leasingTab === 'alerts', onClick: () => onLeasing('alerts'), badge: alerts.count },
    { module: 'documents', Ico: FileClock, color: 'from-lime-400 to-green-600 shadow-green-500/30', label: 'Documents', hint: alerts.rules.document ? `${alerts.rules.document} to renew` : 'Policies, licences and certificates, with their expiry',
      here: leasingOpen && leasingTab === 'documents', onClick: () => onLeasing('documents'), badge: alerts.rules.document },
    { module: 'properties', Ico: Landmark, color: 'slate', label: 'Properties', hint: 'Companies, buildings, units, documents', here: propertiesOpen, onClick: onProperties },
    { module: 'sources', Ico: Megaphone, color: 'from-emerald-400 to-teal-600 shadow-emerald-500/30', label: 'Sources', hint: 'Where tenants come from', here: sourcesOpen, onClick: onSources },
    { module: 'accounts', Ico: Receipt, color: 'from-emerald-400 to-green-700 shadow-emerald-500/30', label: 'Accounts', hint: 'Expenses and bills, sent to QuickBooks', here: accountsOpen, onClick: onAccounts },
    { module: 'activity', Ico: History, color: 'slate', label: 'Activity log', hint: 'Who changed what, and when', here: activityLogOpen, onClick: onActivityLog },
    // The business's currency, time zone and phone country code: the master's to set.
    user.role === 'master' && { Ico: Globe, color: 'from-indigo-400 to-purple-600 shadow-indigo-500/30', label: 'Region', hint: 'Currency, time zone, phone code', here: regionOpen, onClick: onRegion },
    user.role === 'master' && { Ico: Mail, color: 'from-red-400 to-rose-600 shadow-rose-500/30', label: 'Office email', hint: 'The Gmail the app sends from, and reads bookings in', here: leasingOpen && leasingTab === 'officemail', onClick: () => onLeasing('officemail') },
    // A place is shown to whoever holds its module (ticked on their People profile). Region has none: it is the master's.
  ].filter((p) => p && (!p.module || can(p.module)));
  // The box at the top narrows the rows to those whose name or line mentions what is typed.
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = term ? places.filter((p) => `${p.label} ${p.hint}`.toLowerCase().includes(term)) : places;

  return (
    <div className="flex h-full flex-col pt-safe">
      <header className="flex items-center justify-between px-4 pb-2 pt-2 text-xs tracking-[0.14em] text-mute">
        <span translate="no" className="flex items-center gap-2 text-sm font-semibold tracking-normal text-txt"><Logo size={22} />JNRPro</span>
        <span className="flex items-center gap-3"><Clock />
          <button onClick={onClose} aria-label="Close menu" className="-mr-2 grid size-8 place-items-center rounded-full hover:bg-white/10 md:hidden"><Icon name="x" size={18} /></button>
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        <PlaceSwitch onPick={onPlace} />
        <label className="relative mt-2 block px-0.5">
          <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search the menu"
            className="w-full rounded-xl border border-p1/15 bg-p1/[0.08] py-2 pl-9 pr-3 text-sm outline-none placeholder:text-mute focus:border-p1/50" />
        </label>
        <div className="space-y-1 pt-2">
          {shown.map((p) => <Place key={p.label} {...p} />)}
          {shown.length === 0 && <p className="px-2.5 py-2 text-sm text-mute">Nothing matches.</p>}
        </div>
      </div>

      {/* relative: the settings menu opens against this, so it spans the sidebar. */}
      <div className="relative border-t border-stroke/60 p-2 pb-safe">
        <div className="flex items-center gap-2.5 rounded-lg px-2.5 py-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/10 text-sm font-medium">{user.name[0]?.toUpperCase()}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{user.name}</span>
            <span className="block truncate text-xs text-mute">{user.email}</span>
          </span>
          {false && watched > 0 && ( /* hidden for everyone for now */
            <button onClick={onActivity} aria-label="Who has looked at your workspace" title="Who has looked at your workspace"
              className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
              <Eye size={16} />
            </button>
          )}
          <SettingsMenu user={user} agents={agents} onEditAgent={onEditAgent} expiring={expiring} dueTodos={dueTodos}
            filesOpen={filesOpen} todosOpen={todosOpen} meetingsOpen={meetingsOpen} transcribeOpen={transcribeOpen} dutiesOpen={dutiesOpen} checklistsOpen={checklistsOpen} propertiesOpen={propertiesOpen} leasingOpen={leasingOpen}
            onFiles={onFiles} onTodos={onTodos} onMeetings={onMeetings} onTranscribe={onTranscribe} onDuties={onDuties} onChecklists={onChecklists} onProperties={onProperties} onLeasing={onLeasing}
            onMemory={onMemory} onEmail={onEmail} onPeople={onPeople} onRegion={onRegion} />
          <NotifyBell />
          <button onClick={onLogout} aria-label="Sign out" title="Sign out" className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
            <Icon name="logout" size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}
