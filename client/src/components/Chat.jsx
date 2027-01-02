import { useEffect, useMemo, useRef, useState } from 'react';
import { ListTodo, Lightbulb, X, Bell, Scale, Newspaper, MonitorPlay, Sparkles } from 'lucide-react';
import { api, streamChat } from '../lib/api';
import { speakPieces, stopSpeaking, togglePause } from '../lib/voice';
import { cutSelection } from '../lib/cut';
import Icon from './Icon';
import Orb from './Orb';
import Avatar from './Avatar';
import Message from './Message';
import DraftCard from './DraftCard';
import TeamReminderCard from './TeamReminderCard';
import ResponsibilityCard from './ResponsibilityCard';
import AddressCard from './AddressCard';
import MyAgentCard from './MyAgentCard';
import LessonCard from './LessonCard';
import PlanCard from './PlanCard';
import InventoryCard from './InventoryCard';
import ProjectCard from './ProjectCard';
import MoneyCard from './MoneyCard';
import CaseCard from './CaseCard';
import BookingCard from './BookingCard';
import WhatsAppCard from './WhatsAppCard';import NoticeCard from './NoticeCard';
import BrowserCard from './BrowserCard';
import { usePush } from './Notifications';
import { permission } from '../lib/push';
import Composer from './Composer';
import LiveVoice from './LiveVoice';
import Sheet from './Sheet';
import SidePanel from './SidePanel';
import ShareSheet from './ShareSheet';
import CarrySheet from './CarrySheet';
import PdfSheet from './PdfSheet';
import { lastDrawing, exportAsked } from '../lib/drawing';
import { Welcome, InstallHint } from './FirstRun';
import BriefingCard from './BriefingCard';
import { FileCard, FileViewer, FileDetail, expiry } from './Knowledge';
import TalkingFace from './TalkingFace';
import { useCaseTimer, useCaseFiles, useCaseDeadlines, CaseFiles, CaseTimer, CaseDeadlines, shortClock } from './CaseRails';

// Which reply can be shared: one the server has written down. A reply still streaming
// has only a made-up id here, and the share is sent by id so the team gets the words
// Reem actually said, not whatever the browser is holding.
const savedIdOf = (m) => (m.error ? null : m.saved ?? (typeof m.id === 'number' ? m.id : null));
const shareIdOf = (m) => (m.role === 'assistant' ? savedIdOf(m) : null);
// The latest saved drawing at or before message i: what "convert into pdf" hands over.
function drawingUpTo(messages, i) {
  for (let j = i; j >= 0; j--) {
    const drawing = shareIdOf(messages[j]) && lastDrawing(messages[j].content);
    if (drawing) return { drawing, messageId: shareIdOf(messages[j]) };
  }
  return undefined;
}

const IconBtn = ({ icon, label, onClick, className = '' }) => (
  <button onClick={onClick} aria-label={label} title={label}
    className={`grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt ${className}`}>
    <Icon name={icon} />
  </button>
);

const DONE_MAIL = ['sent', 'rejected', 'failed'];

export default function Chat({ user, agents, folders, dm, conversationId, voiceEnabled, firstRun = false, expiring = [], due = { todos: [], routines: [] }, onDueChanged, onConversation = () => {}, onMenu, onNewChat, onOpenFiles, onOpenLists, menuBadge = 0, railHidden = false, draft = '', onOpenCase, onOpenFeeds, onOpenPanel, faceOn = false, embedded = false, title = '', subtitle = '', onClose, intro = null, onMoneyChanged, moneyCards = null }) {
  // intro: what an embedded chat opens on instead of the general welcome: { title, text, prompts }.
  // embedded: the chat inside another screen's side panel (the renewal page): no menu, Feeds or
  // New chat in its header, its own title, and a close button.
  const [convId, setConvId] = useState(conversationId);
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [orb, setOrb] = useState('idle');
  const [status, setStatus] = useState('');
  const [toast, setToast] = useState('');
  const [voice, setVoice] = useState({ id: null, state: 'idle' }); // reply being read aloud
  const [readNow, setReadNow] = useState(null); // a spoken question's reply, to read once it shows
  const [live, setLive] = useState(false); // hands-free voice mode is open
  const [viewer, setViewer] = useState(null); // file open in the full-screen viewer
  const [details, setDetails] = useState(null); // file open in the details sheet
  const [chatFiles, setChatFiles] = useState(null); // list of this chat's attachments
  const [drafts, setDrafts] = useState([]); // every email written in this chat, whatever became of it
  const [mailTray, setMailTray] = useState(false); // the sheet of this chat's finished emails
  // Emails that are sent, rejected or failed have done their job in the conversation: they
  // wait behind the envelope at the top instead of filling the chat. One still waiting for
  // approval stays in the chat, where it can be approved.
  const doneDrafts = drafts.filter((d) => DONE_MAIL.includes(d.status));
  const [mailbox, setMailbox] = useState(null); // the address a draft would be sent from
  const [reminders, setReminders] = useState([]); // reminders for other people got ready in this chat
  const [duties, setDuties] = useState([]); // responsibility changes got ready in this chat (master only)
  const [myAgents, setMyAgents] = useState([]); // their own agents, or changes to one, waiting for Save
  const [addresses, setAddresses] = useState([]); // company addresses waiting for Add (master only)
  const [lessons, setLessons] = useState([]); // rules Reem offers to learn from a correction (master only)
  const [stock, setStock] = useState([]); // inventory items got ready in this chat, waiting for Add
  const [site, setSite] = useState([]); // a project's deliveries, material out and manpower got ready in this chat
  // A project's contracts, bills, payments and LPOs got ready in this chat (Projects). On a project's
  // page the page holds them ([list, set]) and shows them in its Context panel, not in the chat.
  const [ownMoney, setOwnMoney] = useState([]);
  const [money, setMoney] = moneyCards || [ownMoney, setOwnMoney];
  const [plans, setPlans] = useState([]); // project plans made from a file in this chat (master only)
  const [cases, setCases] = useState([]); // case folders got ready from the inbox, waiting for Save (external only)
  const [bookings, setBookings] = useState([]); // ARS bookings got ready in this chat, waiting for Create
  const [whatsapps, setWhatsapps] = useState([]); // WhatsApp messages got ready in this chat, each waiting for the person to tap Open WhatsApp
  const [notices, setNotices] = useState([]); // tenant notices got ready in this chat, waiting for Send
  const [browsing, setBrowsing] = useState([]); // websites Reem used in this chat, live while it works
  const [suggested, setSuggested] = useState([]); // reminders Reem spotted, waiting for a yes or no
  const [allSpotted, setAllSpotted] = useState(false); // under the briefing: the first few, or all
  const [usual, setUsual] = useState([]); // the questions this person keeps asking, as buttons on the main screen
  // The master's briefing on the first screen (BriefingCard): while it shows, it carries the
  // to-dos and documents itself, so the plain welcome lines step aside.
  const briefs = user.role === 'master' && !embedded && !!onOpenPanel;
  // Classic keeps the plain welcome, so start there without a flash (Command is the default).
  const [briefState, setBriefState] = useState(() => ((localStorage.getItem('reem:briefing-style') || 'command') === 'classic' ? 'off' : 'loading')); // 'loading' | 'on' | 'off'
  const briefShown = briefs && briefState !== 'off';
  const push = usePush();
  const [sharing, setSharing] = useState(null); // id of the reply waiting on a chat to be picked
  const [pdfOf, setPdfOf] = useState(null); // { id, content, own } of the message being made into a PDF
  const [carry, setCarry] = useState([]); // earlier chats picked for the message being written
  const [carrying, setCarrying] = useState([]); // titles of the chats this conversation is already using
  const [picking, setPicking] = useState(false); // the bring-in-a-chat sheet is open
  const [quote, setQuote] = useState(''); // part of a reply picked to answer (select → Reply)
  const [editing, setEditing] = useState(null); // { text, n }: one of their own messages put back in the box to change and send again
  const [focus, setFocus] = useState(null); // { primary, references }: the case this chat is about (server/caseFocus.js)
  const [focusOpen, setFocusOpen] = useState(false); // the case sheet is open, and on which tab
  const [sent, setSent] = useState(0); // messages sent from this screen: what starts the case timer
  const [answered, setAnswered] = useState(0); // replies finished: a new file may belong to the case
  const timer = useCaseTimer(convId, focus?.primary);
  const caseFiles = useCaseFiles(convId, focus?.primary, answered);
  const deadlines = useCaseDeadlines(convId, focus?.primary, answered); // a new file may bring a new date
  // Sending a message starts the timer (or resumes it after Pause); opening an old case
  // chat does not. The case can arrive during the first reply, so this waits for it.
  const timedSend = useRef(0);
  useEffect(() => {
    if (sent > timedSend.current && focus?.primary) { timedSend.current = sent; timer.start(); }
  }, [sent, focus?.primary]); // eslint-disable-line react-hooks/exhaustive-deps
  const abortRef = useRef();
  const convRef = useRef(conversationId); // the chat Stop is for, known before React re-renders
  convRef.current = convId;
  const watchRef = useRef(); // the timer checking on a reply still being written after a return
  const scrollRef = useRef();
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));

  const toBottom = () => requestAnimationFrame(() => scrollRef.current && (scrollRef.current.scrollTop = scrollRef.current.scrollHeight));
  // The briefing is read from the top (the greeting first), not from the bottom like a chat.
  useEffect(() => {
    if (briefState === 'on' && !messages.length) requestAnimationFrame(() => scrollRef.current && (scrollRef.current.scrollTop = 0));
  }, [briefState, messages.length]);

  // The cards a chat put up (drafts, reminders, bookings…): on opening it, and again when a
  // reply that was still being written on return has finished.
  const loadCards = (id) => {
    // Every status, not just the ones still waiting: a sent email that vanishes on
    // reload leaves no answer to "did I send that?". The card says what became of it.
    // Oldest first, because the list arrives newest first and these read as chat.
    api.get(`/email/drafts?conversation=${id}`).then((r) => setDrafts(r.drafts.slice().reverse())).catch(() => {});
    api.get(`/team-reminders?conversation=${id}`).then(setReminders).catch(() => {});
    if (user.role === 'master') api.get(`/responsibilities/proposals?conversation=${id}`).then(setDuties).catch(() => {});
    if (user.role === 'master') api.get(`/address-book/proposals?conversation=${id}`).then(setAddresses).catch(() => {});
    if (user.role === 'master') api.get(`/lessons/proposals?conversation=${id}`).then(setLessons).catch(() => {});
    if (user.role === 'master') api.get(`/plans?conversation=${id}`).then(setPlans).catch(() => {});
    api.get(`/saifsys/ars/bookings?conversation=${id}`).then(setBookings).catch(() => {});
    // Refused without the My agents module: then there are none.
    api.get(`/my-agents/proposals?conversation=${id}`).then(setMyAgents).catch(() => {});
    api.get(`/inventory/proposals?conversation=${id}`).then(setStock).catch(() => {});
    if (!user.external) api.get(`/projects/proposals?conversation=${id}`).then(setSite).catch(() => {});
    // Refused without the Project money module: then there are none.
    if (!user.external) api.get(`/project-money/cards?conversation=${id}`).then(setMoney).catch(() => {});
    if (user.external) api.get(`/cases/proposals?conversation=${id}`).then(setCases).catch(() => {});
    api.get(`/notices/chat?conversation=${id}`).then(setNotices).catch(() => {});
    api.get(`/browser/tasks?conversation=${id}`).then(setBrowsing).catch(() => {}); // refused without the Browser module
    api.get(`/case-focus/${id}`).then(setFocus).catch(() => {}); // refused without the Primary case module
  };

  // Back in a chat whose reply is still being written (they left mid-reply): the bubble shows
  // it is coming, and the saved reply replaces it once the server has finished.
  const watchReply = (id) => {
    setMessages((m) => [...m, { id: 'working', role: 'assistant', content: '', streaming: true, created_at: Math.floor(Date.now() / 1000) }]);
    setBusy(true); setOrb('thinking'); setStatus('Still working on the reply…');
    toBottom();
    const tick = async () => {
      const r = await api.get(`/conversations/${id}/working`).catch(() => ({ working: false }));
      if (r.working) { watchRef.current = setTimeout(tick, 3000); return; }
      const m = await api.get(`/conversations/${id}/messages`).catch(() => null);
      setMessages((x) => m || x.filter((y) => y.id !== 'working'));
      loadCards(id);
      setBusy(false); setOrb('idle'); setStatus('');
      setAnswered((n) => n + 1);
      toBottom();
    };
    watchRef.current = setTimeout(tick, 3000);
  };

  // Stop is the one thing that ends a reply: leaving the chat lets it finish.
  const stopReply = () => {
    if (convRef.current) api.post('/chat/stop', { conversationId: convRef.current }).catch(() => {});
    abortRef.current?.abort();
  };

  useEffect(() => {
    if (conversationId) {
      Promise.all([api.get(`/conversations/${conversationId}/messages`), api.get(`/conversations/${conversationId}/working`).catch(() => ({}))]).then(([m, w]) => {
        setMessages(m);
        setCarrying([...new Set(m.flatMap((x) => x.carried || []))]);
        toBottom();
        if (w.working) watchReply(conversationId);
      });
      loadCards(conversationId);
    }
    api.get('/imap').then((r) => setMailbox(r.account?.email || null)).catch(() => {});
    // Only on the first screen, where they are shown. The server decides whether it is
    // time for a real look; most of the time this just returns what is already waiting.
    if (!conversationId) api.post('/suggestions/scan').then(setSuggested).catch(() => {});
    // The main screen only: not inside a chat, and not in a chat opened beside another page.
    if (!conversationId && !embedded) api.get('/usual-questions').then((r) => setUsual(r.questions || [])).catch(() => {});
    // Leaving only stops listening: the server finishes the reply and saves it.
    return () => { abortRef.current?.abort(); clearTimeout(watchRef.current); stopSpeaking(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const flash = (msg) => { setToast(msg); setTimeout(() => setToast(''), 4000); };

  const docIds = [...new Set(messages.flatMap((m) => (m.files || []).map((f) => f.docId)).filter(Boolean))];
  // An IFC chip opens straight into the 3D view; the viewer behind it is where closing it lands.
  const openFile = (id, { three = false } = {}) => api.get(`/documents/${id}`).then((d) => setViewer(three ? { ...d, open3d: true } : d)).catch((e) => flash(e.message));
  const showChatFiles = () => api.get(`/documents?ids=${docIds.join(',')}`).then(setChatFiles).catch((e) => flash(e.message));

  // Without pieces: the reply already talking pauses or resumes, one still being generated
  // is given up on. With pieces (from the top, from where it stopped, or from a tapped
  // word): reading starts there, even on the reply already talking.
  const say = (id, agentId, pieces) => {
    if (!pieces) {
      if (voice.id !== id) return;
      if (voice.state === 'loading') return stopSpeaking();
      return togglePause();
    }
    speakPieces(pieces, agentId, (s) => {
      if (s === 'error') { flash("Couldn't play that out loud. Please try again."); s = 'idle'; }
      setVoice(s === 'idle' ? { id: null, state: 'idle' } : { id, state: s });
      setOrb(s === 'speaking' ? 'speaking' : s === 'loading' ? 'thinking' : 'idle');
    }).catch((e) => flash(e.message));
  };

  // onDelta: live voice mode starts reading the reply out while it is still arriving
  const send = async (text, files, { voice, onDelta } = {}) => {
    stopSpeaking();
    setSent((n) => n + 1);
    const form = new FormData();
    if (convId) form.append('conversationId', convId);
    form.append('text', text);
    files.forEach((f) => form.append('files', f));
    // The chats picked for this message. They are cleared as it goes: once sent they are the
    // conversation's, not the composer's, and the strip above the composer says so.
    const brought = carry;
    if (brought.length) form.append('carry', JSON.stringify(brought.map((c) => c.id)));
    setCarry([]);

    const aid = `a${Date.now()}`;
    const now = Math.floor(Date.now() / 1000);
    setMessages((m) => [...m,
      { id: `u${aid}`, role: 'user', content: text, created_at: now, carried: brought.map((c) => c.title), files: files.map((f) => ({ name: f.name, kind: f.type.startsWith('image/') ? 'image' : 'doc', preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : null })) },
      { id: aid, role: 'assistant', content: '', streaming: true, created_at: now }]);
    const update = (patch) => setMessages((m) => m.map((x) => (x.id === aid ? { ...x, ...patch } : x)));
    toBottom();

    setBusy(true); setOrb('thinking'); setStatus('Choosing the best agent…');
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let reply = '';
    let agentId = null;
    let savedId = null; // the row id the server gave the reply, sent when sharing it
    let failed = false; // an error is already on the bubble
    let acted = false; // a card was put in the chat, which is an answer in itself
    try {
      await streamChat(form, {
        signal: ctrl.signal,
        onEvent: (event, d) => {
          if (event === 'meta') { convRef.current = d.conversationId; setConvId(d.conversationId); onConversation(d.conversationId); }
          else if (event === 'agent') { agentId = d.id; update({ agent_id: d.id, why: d.why }); }
          else if (event === 'files') { // saved attachments: link them so they can be viewed
            setMessages((m) => m.map((x) => (x.id === `u${aid}` ? { ...x, files: x.files.map((f) => ({ ...f, ...d.find((s) => s.name === f.name) })) } : x)));
          }
          else if (event === 'repeat') {
            // The same question, asked again before it was answered: it stays on screen once,
            // as the server keeps it once, and the reply lands under the first asking.
            setMessages((m) => m.filter((x) => x.id !== `u${aid}`)
              .map((x) => (x.role === 'user' && x.content === text && !x.saved ? { ...x, saved: d.userMessageId } : x)));
          }
          else if (event === 'carried') setCarrying(d.map((c) => c.title));
          else if (event === 'primaryCase') setFocus(d);
          else if (event === 'status') setStatus(d.label);
          else if (event === 'notice') flash(d.message);
          else if (event === 'error') { failed = true; update({ error: d.message }); }
          else if (event === 'sources') update({ sources: d });
          else if (event === 'cutShort') update({ cut_short: true });
          else if (event === 'picture') { update({ files: d }); toBottom(); } // drawn for /explain, /breakdown or /explore
          else if (event === 'done') {
            savedId = d.messageId;
            // their own message gets its saved id too, so it can be made into a PDF
            if (d.userMessageId) setMessages((m) => m.map((x) => (x.id === `u${aid}` ? { ...x, saved: d.userMessageId } : x)));
          }
          else if (event === 'teamReminder') { acted = true; setReminders((rs) => [...rs.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'responsibility') { acted = true; setDuties((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'myAgent') { acted = true; setMyAgents((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'companyAddress') { acted = true; setAddresses((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'lesson') { acted = true; setLessons((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'inventoryAdd') { acted = true; setStock((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'projectCard') { acted = true; setSite((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'moneyCard') { acted = true; setMoney((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'moneyBoard') onMoneyChanged?.(d); // the project page beside it was rearranged
          else if (event === 'projectPlan') { acted = true; setPlans((ps) => [...ps.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'caseFolder') { acted = true; setCases((cs) => [...cs.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'tenantNotice') { acted = true; setNotices((ns) => [...ns.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'browser') { acted = true; setBrowsing((bs) => (bs.some((x) => x.id === d.id) ? bs.map((x) => (x.id === d.id ? { ...x, ...d } : x)) : [...bs, d])); toBottom(); }
          else if (event === 'arsBooking') { acted = true; setBookings((bs) => [...bs.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'whatsapp') {
            // WhatsApp is never opened by itself: the card waits, and its Open WhatsApp button (a
            // wa.me link: the app on a phone, WhatsApp Web on a computer) is the person's tap.
            acted = true;
            setWhatsapps((ws) => [...ws.filter((x) => x.id !== d.id), d]);
            toBottom();
          }
          else if (event === 'draft') { acted = true; setDrafts((ds) => [...ds.filter((x) => x.id !== d.id), d]); toBottom(); }
          else if (event === 'delta') {
            if (!reply) setOrb('speaking');
            setStatus('');
            reply += d.text;
            update({ content: reply });
            onDelta?.(reply, agentId);
          }
        },
      });
    } catch (e) {
      if (e.name !== 'AbortError') { failed = true; update({ error: e.message }); }
    }
    // A turn that ends with no words used to leave the three dots bouncing for good, which
    // reads as "still coming" and gets the question asked again. Say what happened instead.
    if (!reply && !failed && acted) setMessages((m) => m.filter((x) => x.id !== aid));
    else if (!reply && !failed) update({ error: ctrl.signal.aborted ? 'Stopped before a reply came.' : 'No reply came through. Please ask again.' });
    update({ streaming: false, saved: savedId });
    // "…convert into pdf": the reply is the PDF's content, so open it straight away.
    if (!voice && savedId && /\bpdf\b/i.test(text) && /<!--\s*doc(?:\s+(?:landscape|portrait))?\s*-->/i.test(reply)) setPdfOf({ id: savedId, content: reply });
    setBusy(false); setOrb('idle'); setStatus('');
    setAnswered((n) => n + 1);
    onConversation(null);
    if (voice && reply) setReadNow(aid); // the reply reads itself, from what it shows
    return { reply, agentId }; // live voice mode reads the reply out itself
  };

  // Delete, as in WhatsApp: the one message goes, here and on the server, and the agent
  // no longer has it. Only a saved message: one still on its way has no row to remove.
  const removeMessage = async (m) => {
    if (!confirm(m.role === 'user' ? 'Delete this message?' : 'Delete this reply?')) return;
    try {
      await api.del(`/messages/${savedIdOf(m)}`);
      if (voice.id === m.id) stopSpeaking();
      setMessages((list) => list.filter((x) => x.id !== m.id));
    } catch (e) { flash(e.message); }
  };

  // Select → Remove: that text comes out of the reply, saved, with a moment to undo it.
  const setContent = (id, content) => setMessages((list) => list.map((x) => (x.id === id ? { ...x, content } : x)));
  const removeText = async (m, text) => {
    const next = cutSelection(m.content, text);
    if (next === null) return flash("Couldn't find that text in the reply. Try selecting a little less.");
    if (!next) return removeMessage(m); // all of it: that is deleting the reply
    const before = m.content;
    try {
      await api.patch(`/messages/${savedIdOf(m)}`, { content: next });
      setContent(m.id, next);
      const undo = async () => {
        setToast('');
        try { await api.patch(`/messages/${savedIdOf(m)}`, { content: before }); setContent(m.id, before); } catch (e) { flash(e.message); }
      };
      flash(<span className="flex items-center justify-between gap-3">Removed.
        <button onClick={undo} className="rounded-full px-3 py-1 font-medium text-p1 hover:bg-white/10">Undo</button></span>);
    } catch (e) { flash(e.message); }
  };

  const lastAgent = byId[[...messages].reverse().find((m) => m.agent_id)?.agent_id];
  // one random suggestion from each agent, so the whole team is visible. Not from the
  // master's private agents: those are someone else's, and only answer when @named.
  const starters = useMemo(() => agents.filter((a) => a.starters?.length && !(a.private && user.role === 'master'))
    .map((a) => ({ a, s: a.starters[Math.floor(Math.random() * a.starters.length)] })), [agents]);
  const firstName = user.name.split(' ')[0];
  // The two lists are counted apart and named apart — "2 reminders and 1 routine" says
  // where to look, which a bare total would not — but they lead to the same screen.
  // To-dos someone else gave them are named first and by who sent them — "3 to-dos from
  // Admin" — since that is who is waiting. They are on the same list as their own.
  const dueNow = useMemo(() => {
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const given = due.todos.filter((t) => t.from_name);
    const own = due.todos.length - given.length;
    const senders = [...new Set(given.map((t) => t.from_name))];
    const parts = [
      given.length && `${plural(given.length, 'to-do')} from ${senders.length === 1 ? senders[0] : 'others'}`,
      (own || due.routines.length) && `${[own && plural(own, 'reminder'), due.routines.length && plural(due.routines.length, 'routine')].filter(Boolean).join(' and ')} due`,
    ];
    const count = due.todos.length + due.routines.length;
    return { count, label: parts.filter(Boolean).join(' · '), first: (given[0] || due.todos[0] || due.routines[0])?.text };
  }, [due]);

  return (
    <div className="relative flex h-full flex-col">
      {/* header */}
      <header className="flex items-center gap-1 border-b border-stroke/60 px-2 pb-2 pt-safe md:px-4">
        {!embedded && <span className={`relative ${railHidden ? '' : 'md:hidden'}`}>
          <IconBtn icon={railHidden ? 'railOpen' : 'menu'} label={menuBadge ? 'Menu (new messages)' : 'Menu'} onClick={onMenu} />
          {menuBadge > 0 && <span className="pointer-events-none absolute right-1.5 top-1.5 size-2.5 rounded-full bg-emerald-400 ring-2 ring-bg" />}
        </span>}
        <div className="flex min-w-0 flex-1 items-center gap-3 py-1 pl-1">
          {lastAgent ? (
            <Avatar icon={lastAgent.icon} color={lastAgent.color} size={38}
              className={`transition ${orb !== 'idle' ? 'animate-pulse ring-2 ring-white/40 ring-offset-2 ring-offset-bg' : ''}`} />
          ) : (
            <span className={`grid size-[38px] shrink-0 place-items-center rounded-full bg-gradient-to-br from-p1 via-p2 to-p3 text-white ${orb !== 'idle' ? 'animate-pulse' : ''}`}>
              <Icon name="sparkles" size={18} />
            </span>
          )}
          <span className="min-w-0">
            <span className="block truncate font-medium leading-tight">{embedded && title ? title : lastAgent ? lastAgent.name : 'New chat'}</span>
            <span className="block truncate text-xs text-mute">
              {status || (orb === 'listening' ? 'Listening…' : orb === 'speaking' && !busy ? 'Speaking…' : (embedded && subtitle ? subtitle : `Auto-picks from your ${agents.length} agent${agents.length === 1 ? '' : 's'}`))}
            </span>
          </span>
          {/* The case this chat is about. Shown, never changed: another case is a new chat. */}
          {focus?.primary && (
            <button onClick={() => setFocusOpen('case')} title={`This chat is about case ${focus.primary.number}`}
              className="ml-1 flex min-w-0 max-w-[55%] shrink-0 items-center gap-1.5 rounded-full border border-p1/40 bg-p1/[0.09] px-2.5 py-1 text-xs text-p1 hover:bg-p1/[0.15] md:max-w-[45%]">
              <Scale size={13} className="shrink-0" />
              <span className="min-w-0 truncate"><span className="hidden md:inline">Case </span>{focus.primary.number}</span>
              {/* On a wide screen the timer is beside the chat; here it rides on the chip. */}
              {(timer.running || timer.session > 0) && (
                <span className={`shrink-0 tabular-nums lg:hidden ${timer.running ? '' : 'opacity-60'}`}>· {shortClock(timer.session)}</span>
              )}
            </button>
          )}
        </div>
        {/* The master has Feeds and YouTube here instead of live voice and new chat (New chat
            is still at the top of the sidebar). Feeds is the master's alone, so everyone else
            keeps the two they had. */}
        {embedded ? null : user.role === 'master' && onOpenFeeds ? (
          <>
            <button onClick={() => onOpenFeeds('feeds')} aria-label="Feeds" title="Feeds"
              className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
              <Newspaper size={20} strokeWidth={1.75} />
            </button>
            <button onClick={() => onOpenFeeds('youtube')} aria-label="YouTube" title="YouTube"
              className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-red-500">
              <MonitorPlay size={20} strokeWidth={1.75} />
            </button>
          </>
        ) : voiceEnabled && (
          <IconBtn icon="live" label="Live voice — hands free" onClick={() => { stopSpeaking(); setLive(true); }} />
        )}
        {docIds.length > 0 && (
          <button onClick={showChatFiles} aria-label="Files in this chat" title="Files in this chat"
            className="relative grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
            <Icon name="clip" />
            <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-p1 px-1 text-[10px] font-semibold leading-4 text-white">{docIds.length}</span>
          </button>
        )}
        {doneDrafts.length > 0 && (
          <button onClick={() => setMailTray(true)} aria-label="Emails in this chat" title="Emails in this chat"
            className="relative grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
            <Icon name="mail" />
            <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-p1 px-1 text-[10px] font-semibold leading-4 text-white">{doneDrafts.length}</span>
          </button>
        )}
        {!embedded && !(user.role === 'master' && onOpenFeeds) && <IconBtn icon="edit" label="New Reem chat" onClick={onNewChat} />}
        {embedded && onClose && <IconBtn icon="x" label="Close the chat" onClick={onClose} />}
      </header>

      {/* A chat about a case has its files on the left and its timer on the right, where the
          screen is wide enough to leave the chat its room (from 1024, so a tablet held sideways
          has them too, slimmer until 1280); elsewhere they are in the case sheet. */}
      <div className="flex min-h-0 flex-1">
      {focus?.primary && (
        <aside className="hidden w-44 shrink-0 overflow-y-auto border-r border-stroke/60 px-3 py-4 lg:block xl:w-56 2xl:w-64">
          <b className="mb-2 block px-1 text-xs font-medium uppercase tracking-wide text-mute">Case files</b>
          <CaseFiles files={caseFiles} number={focus.primary.number} onOpen={openFile} onOpenShelf={onOpenFiles} />
          {onOpenCase && focus.primary.key && (
            <button onClick={() => onOpenCase(focus.primary.key)} className="mt-3 px-1 text-xs text-p1 hover:underline">Open Case Home</button>
          )}
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
      {/* messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain">
        {messages.length === 0 && intro ? (
          <div className="flex min-h-full flex-col items-center justify-center gap-5 px-5 py-8 text-center">
            <Orb state={orb} className="w-[min(36vw,120px)]" />
            <div>
              <b className="block text-[19px] font-light">{orb === 'thinking' ? 'Thinking…' : intro.title}</b>
              <span className="mt-1 block text-sm text-mute">{intro.text}</span>
            </div>
            <div className="flex w-full max-w-sm flex-col gap-2">
              {intro.prompts.map((q) => (
                <button key={q} onClick={() => send(q, [])}
                  className="glass rounded-2xl px-3.5 py-2.5 text-left text-[13px] transition hover:-translate-y-px hover:bg-white/10">{q}</button>
              ))}
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="relative flex min-h-full flex-col items-center justify-center gap-6 px-5 py-8 text-center">
            {/* Smaller on somebody's very first visit: the orb is the welcome for a
                returning user, but on day one what is under it has to be on the screen. */}
            {!briefShown && <Orb state={orb} className={firstRun ? 'w-[min(32vw,132px)]' : 'w-[min(52vw,220px)]'} />}
            {/* The master's first screen: Reem's command centre (greeting, what its team did,
                what waits on him), with the orb in it. Everyone else keeps the plain welcome. */}
            {briefs && (
              <BriefingCard orb={orb} dueNow={dueNow} expiring={expiring} expiryOf={expiry} onShown={setBriefState}
                onOpenPanel={onOpenPanel} onOpenLists={onOpenLists} onOpenFiles={onOpenFiles} onAsk={(q) => send(q, [])}
                asks={usual.length ? usual : undefined} />
            )}
            {!briefShown && (
              <>
                <div>
                  <b className="block text-[21px] font-light">
                    {orb === 'listening' ? 'Listening…' : orb === 'thinking' ? 'Thinking…' : firstRun ? `Welcome, ${firstName}` : `Hi ${firstName}`}
                  </b>
                  <span className="text-sm text-mute">
                    {firstRun ? 'Start with one of these. The right agent answers.' : 'Ask anything. The right agent will answer.'}
                  </span>
                </div>
                <div className="flex -space-x-2">
                  {agents.slice(0, 7).map((a) => <Avatar key={a.id} icon={a.icon} color={a.color} size={30} className="ring-2 ring-bg" />)}
                </div>
              </>
            )}
            {/* Spotted by Reem in new email and chat. A suggestion, never a reminder until
                "Remind me" is tapped — then it is an ordinary todo on their own list. */}
            {/* Under the briefing they are one more panel in its own look: one short line each,
                the first four, the rest behind "Show all". */}
            {(() => {
              const accept = (sg) => api.post(`/suggestions/${sg.id}/accept`).then(() => { setSuggested((x) => x.filter((y) => y.id !== sg.id)); onDueChanged?.(); flash('Added to your list'); }).catch((e) => flash(e.message));
              const dismiss = (sg) => api.post(`/suggestions/${sg.id}/dismiss`).then(() => setSuggested((x) => x.filter((y) => y.id !== sg.id))).catch((e) => flash(e.message));
              // The boss found "Spotted in your email" no use under the briefing (2026-12-22),
              // so it is not shown there; the plain home screen still offers them.
              if (briefShown) return null;
              if (briefShown && suggested.length) {
                const shown = allSpotted ? suggested : suggested.slice(0, 4);
                return (
                  <section className="hud hud-spot bf-rise bf-d3 w-full max-w-[1800px] text-left">
                    <h3 className="hud-spot-h"><Lightbulb size={13} /> SPOTTED IN YOUR EMAIL <span>{String(suggested.length).padStart(2, '0')}</span></h3>
                    <div className="hud-spot-list">
                      {shown.map((sg) => (
                        <div key={`sg${sg.id}`} className="hud-spot-row">
                          <span className="min-w-0 flex-1">
                            <b className="block truncate">{sg.text}</b>
                            <span className="block truncate">
                              {sg.remind_at ? `${new Date(sg.remind_at * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ` : ''}
                              {sg.why || (sg.source === 'email' ? 'From your email' : 'From your chats')}
                            </span>
                          </span>
                          <button onClick={() => accept(sg)} title="Remind me" className="hud-spot-btn"><Bell size={13} /> <span className="max-sm:hidden">REMIND</span></button>
                          <button onClick={() => dismiss(sg)} title="Not needed" aria-label="Not needed" className="hud-spot-x"><X size={14} /></button>
                        </div>
                      ))}
                    </div>
                    {suggested.length > 4 && (
                      <div className="mt-3 text-center"><button onClick={() => setAllSpotted((v) => !v)} className="hud-btn">{allSpotted ? 'SHOW LESS' : `SHOW ALL ${suggested.length}`}</button></div>
                    )}
                  </section>
                );
              }
              const cards = suggested.map((sg) => (
              <div key={`sg${sg.id}`}
                className={`flex w-full items-center gap-3 rounded-2xl border border-stroke bg-white/[0.04] px-3.5 py-3 text-left ${briefShown ? 'min-w-0' : 'max-w-md'}`}>
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-warn/15 text-warn"><Lightbulb size={16} /></span>
                <span className="min-w-0 flex-1">
                  <b className={`block text-sm font-medium ${briefShown ? 'line-clamp-2' : ''}`}>{sg.text}</b>
                  <span className="block truncate text-xs text-mute">
                    {sg.remind_at ? `${new Date(sg.remind_at * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ` : ''}
                    {sg.why || (sg.source === 'email' ? 'From your email' : 'From your chats')}
                  </span>
                </span>
                <button onClick={() => api.post(`/suggestions/${sg.id}/accept`).then(() => { setSuggested((x) => x.filter((y) => y.id !== sg.id)); onDueChanged?.(); flash('Added to your list'); }).catch((e) => flash(e.message))}
                  className="shrink-0 rounded-full border border-stroke px-3 py-1.5 text-xs hover:border-p1/60 hover:text-p1">
                  Remind me
                </button>
                <button onClick={() => api.post(`/suggestions/${sg.id}/dismiss`).then(() => setSuggested((x) => x.filter((y) => y.id !== sg.id))).catch((e) => flash(e.message))}
                  aria-label="Not needed" title="Not needed" className="-mr-1 shrink-0 text-mute hover:text-txt">
                  <X size={16} />
                </button>
              </div>
              ));
              return cards;
            })()}
            {/* Reminders only reach a phone that has said yes. It cannot be switched on for
                them, so this stays until they tap it — unless they have blocked it outright. */}
            {push.state === 'off' && permission() !== 'denied' && (
              <button onClick={() => push.toggle().then((r) => (r.ok ? flash('Notifications are on') : flash(r.reason)))} disabled={push.busy}
                className="flex w-full max-w-md items-center gap-3 rounded-2xl border border-p1/40 bg-p1/[0.09] px-3.5 py-3 text-left transition hover:bg-white/[0.07] disabled:opacity-60">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-p1/20 text-p1"><Bell size={16} /></span>
                <span className="min-w-0 flex-1">
                  <b className="block text-sm font-medium">Turn on notifications</b>
                  <span className="block truncate text-xs text-mute">So reminders reach your phone</span>
                </span>
                <Icon name="chevron" size={16} className="shrink-0 text-mute" />
              </button>
            )}
            {!briefShown && dueNow.count > 0 && onOpenLists && (
              <button onClick={onOpenLists}
                className="flex w-full max-w-md items-center gap-3 rounded-2xl border border-p1/40 bg-p1/[0.09] px-3.5 py-3 text-left transition hover:bg-white/[0.07]">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-p1/20 text-p1"><ListTodo size={16} /></span>
                <span className="min-w-0 flex-1">
                  <b className="block text-sm font-medium">{dueNow.label}</b>
                  <span className="block truncate text-xs text-mute">{dueNow.first}</span>
                </span>
                <Icon name="chevron" size={16} className="shrink-0 text-mute" />
              </button>
            )}
            {!briefShown && expiring.length > 0 && onOpenFiles && (
              <button onClick={onOpenFiles}
                className={`flex w-full max-w-md items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition hover:bg-white/[0.07] ${
                  expiring.some((d) => expiry(d)?.gone) ? 'border-bad/40 bg-bad/[0.07]' : 'border-warn/40 bg-warn/[0.07]'}`}>
                <span className={`grid size-8 shrink-0 place-items-center rounded-full ${expiring.some((d) => expiry(d)?.gone) ? 'bg-bad/20 text-bad' : 'bg-warn/20 text-warn'}`}>
                  <Icon name="file" size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <b className="block text-sm font-medium">
                    {expiring.length === 1 ? '1 document needs attention' : `${expiring.length} documents need attention`}
                  </b>
                  {/* The date first: this line is one truncation away from being useless,
                      and a title that runs out of room still leaves the warning readable. */}
                  <span className="block truncate text-xs text-mute">
                    {expiry(expiring[0]).label} · {expiring[0].title || expiring[0].name}
                  </span>
                </span>
                <Icon name="chevron" size={16} className="shrink-0 text-mute" />
              </button>
            )}
            {/* Their usual questions take the place of the agents' fixed starters; someone
                new, with too little asked yet, still gets the starters. */}
            {!briefShown && usual.length > 0 && (
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {usual.map((q) => (
                  <button key={q} onClick={() => send(q, [])}
                    className="glass flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[13px] transition hover:-translate-y-px hover:bg-white/10">
                    <Sparkles size={13} className="shrink-0 text-p1" /> {q}
                  </button>
                ))}
              </div>
            )}
            {!briefShown && !usual.length && starters.length > 0 && (
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {starters.map(({ s, a }) => (
                  <button key={a.id + s} onClick={() => send(s, [])}
                    className="glass flex items-center gap-2 rounded-full py-1.5 pl-1.5 pr-3.5 text-[13px] transition hover:-translate-y-px hover:bg-white/10">
                    <Avatar icon={a.icon} color={a.color} size={22} className="shadow-none" /> {s}
                  </button>
                ))}
              </div>
            )}
            {firstRun && <Welcome />}
            <InstallHint />
          </div>
        ) : (
          <div className="w-full space-y-6 px-4 py-6 md:px-8">
            {messages.map((m, i) => (
              <Message key={m.id} msg={m} agent={byId[m.agent_id]} voiceEnabled={voiceEnabled} onOpenFile={openFile}
                status={m.streaming ? status : undefined}
                savedId={shareIdOf(m)} drawingFrom={exportAsked(m.content) ? drawingUpTo(messages, i) : undefined}
                voice={voice.id === m.id ? voice.state : 'idle'} onStopSpeak={stopSpeaking}
                onSpeak={(pieces) => say(m.id, m.agent_id, pieces)}
                readNow={readNow === m.id} onReadStarted={() => setReadNow(null)}
                onShare={dm && shareIdOf(m) ? () => setSharing(shareIdOf(m)) : undefined}
                onDelete={savedIdOf(m) && !m.streaming ? () => removeMessage(m) : undefined}
                onReplyTo={m.role === 'assistant' ? setQuote : undefined}
                onEdit={m.role === 'user' && m.content && !busy ? () => setEditing({ text: m.content, n: Date.now() }) : undefined}
                onContinue={m.cut_short && !m.streaming && !busy && i === messages.length - 1 ? () => send('Continue', []) : undefined}
                onAsk={m.role === 'assistant' && !busy ? (q) => send(q, []) : undefined}
                onRemoveText={m.role === 'assistant' && savedIdOf(m) && !m.streaming ? (t) => removeText(m, t) : undefined}
                onKeep={m.role === 'assistant' && !m.streaming && !lastDrawing(m.content || '') ? savedIdOf(m) : undefined}
                onPdf={savedIdOf(m) && m.content && !(m.role === 'assistant' && lastDrawing(m.content)) ? () => setPdfOf({ id: savedIdOf(m), content: m.content, own: m.role === 'user' }) : undefined} />
            ))}
            {drafts.filter((d) => !DONE_MAIL.includes(d.status)).map((d) => (
              <DraftCard key={d.id} draft={d} from={d.from || mailbox}
                onChanged={(u) => setDrafts((ds) => ds.map((x) => (x.id === u.id ? u : x)))}
                onRemoved={(id) => setDrafts((ds) => ds.filter((x) => x.id !== id))} />
            ))}
            {reminders.map((r) => (
              <TeamReminderCard key={r.id} reminder={r}
                onChanged={(u) => setReminders((rs) => rs.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {duties.map((p) => (
              <ResponsibilityCard key={p.id} proposal={p}
                onChanged={(u) => setDuties((ps) => ps.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {myAgents.map((p) => (
              <MyAgentCard key={p.id} proposal={p}
                onChanged={(u) => setMyAgents((ps) => ps.map((x) => (x.id === u.id ? u : x)))}
                onSaved={(a) => send(`I saved ${a.name}. Carry on.`, [])} />
            ))}
            {addresses.map((p) => (
              <AddressCard key={p.id} proposal={p}
                onChanged={(u) => setAddresses((ps) => ps.map((x) => (x.id === u.id ? u : x)))}
                onAdded={(email) => send(`I added ${email} to the address book. Carry on.`, [])} />
            ))}
            {lessons.map((p) => (
              <LessonCard key={p.id} proposal={p} onChanged={(u) => setLessons((ps) => ps.map((x) => (x.id === u.id ? u : x)))}
                onStale={() => convId && api.get(`/lessons/proposals?conversation=${convId}`).then(setLessons).catch(() => {})} />
            ))}
            {stock.map((p) => (
              <InventoryCard key={p.id} proposal={p}
                onChanged={(u) => setStock((ps) => ps.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {site.map((c) => (
              <ProjectCard key={c.id} card={c} onChanged={(u) => setSite((ps) => ps.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {!moneyCards && money.map((c) => (
              <MoneyCard key={c.id} card={c} onChanged={(u) => { setMoney((ps) => ps.map((x) => (x.id === u.id ? u : x))); onMoneyChanged?.(u); }} />
            ))}
            {plans.map((p) => (
              <PlanCard key={p.id} plan={p} onChanged={(u) => setPlans((ps) => ps.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {cases.map((c) => (
              <CaseCard key={c.id} card={c} onOpenShelf={onOpenFiles}
                onChanged={(u) => setCases((cs) => cs.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {notices.map((n) => (
              <NoticeCard key={n.id} notice={n}
                onChanged={(u) => setNotices((ns) => ns.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {browsing.map((b) => (
              <BrowserCard key={b.id} task={b} onChanged={(u) => setBrowsing((bs) => bs.map((x) => (x.id === u.id ? { ...x, ...u } : x)))} />
            ))}
            {bookings.map((b) => (
              <BookingCard key={b.id} booking={b}
                onChanged={(u) => setBookings((bs) => bs.map((x) => (x.id === u.id ? u : x)))} />
            ))}
            {whatsapps.map((w) => <WhatsAppCard key={w.id} card={w} />)}
          </div>
        )}
      </div>

      <div className="w-full md:px-2">
        {/* What this conversation is working from, once something has been brought in: the
            answer to "does this chat have both of those chats in it". */}
        {carrying.length > 0 && (
          <div className="flex items-center gap-2 px-4 pt-1 text-xs text-mute md:px-7">
            <Icon name="history" size={13} className="shrink-0 text-p1" />
            <span className="truncate">Using {carrying.join(' · ')}</span>
          </div>
        )}
        <Composer busy={busy} voiceEnabled={voiceEnabled} carry={carry} draft={draft} onPickChats={() => setPicking(true)}
          quote={quote} edit={editing} onDropQuote={() => setQuote('')}
          onDropChat={(id) => setCarry((c) => c.filter((x) => x.id !== id))}
          onSend={send} onStop={stopReply}
          onVoiceState={(s) => { stopSpeaking(); setOrb(s); }} onError={flash} />
      </div>
      </div>
      {focus?.primary && (
        <aside className="hidden w-44 shrink-0 overflow-y-auto border-l border-stroke/60 px-3 py-4 lg:block xl:w-52 xl:px-4 2xl:w-60">
          <b className="mb-3 block text-xs font-medium uppercase tracking-wide text-mute">Time on this case</b>
          <CaseTimer timer={timer} />
          <b className="mb-2 mt-6 block text-xs font-medium uppercase tracking-wide text-mute">Legal dates</b>
          <CaseDeadlines deadlines={deadlines} onOpen={openFile} />
        </aside>
      )}
      </div>

      {/* The agent's face, talking, while one of its replies is read aloud. Tap to pause. */}
      {faceOn && voice.id && !live && (() => {
        const agent = byId[messages.find((m) => m.id === voice.id)?.agent_id] || lastAgent;
        return (
          <div className="glass absolute right-3 top-[calc(env(safe-area-inset-top)+64px)] z-30 flex flex-col items-center gap-1.5 rounded-3xl p-2.5 pb-2 shadow-xl">
            <button type="button" onClick={() => say(voice.id)} aria-label={voice.state === 'speaking' ? 'Pause' : 'Carry on'}
              className="rounded-full transition active:scale-95">
              <TalkingFace agent={agent} state={voice.state} size={112} />
            </button>
            <span className="flex items-center gap-1.5 text-xs text-mute">
              <span className="max-w-24 truncate">{voice.state === 'loading' ? 'Getting ready…' : voice.state === 'paused' ? 'Paused' : agent?.name || 'Reem'}</span>
              <button type="button" onClick={stopSpeaking} aria-label="Stop reading" className="grid size-6 place-items-center rounded-full hover:bg-white/10">
                <Icon name="stop" size={11} />
              </button>
            </span>
          </div>
        );
      })()}

      {live && (
        <LiveVoice agents={agents} faceOn={faceOn} onAsk={(text, onDelta) => send(text, [], { onDelta })} onClose={() => setLive(false)} onError={flash} />
      )}

      {mailTray && (
        <SidePanel title="Emails in this chat" onClose={() => setMailTray(false)}
          icon={<span className="grid size-8 place-items-center rounded-full bg-p1/20 text-p1"><Icon name="mail" size={16} /></span>}>
          <div className="space-y-2.5">
            {doneDrafts.length === 0 && <p className="text-sm text-mute">No finished emails in this chat.</p>}
            {doneDrafts.slice().reverse().map((d) => (
              <DraftCard key={d.id} draft={d} from={d.from || mailbox}
                onChanged={(u) => setDrafts((ds) => ds.map((x) => (x.id === u.id ? u : x)))}
                onRemoved={(id) => setDrafts((ds) => ds.filter((x) => x.id !== id))} />
            ))}
          </div>
        </SidePanel>
      )}
      {chatFiles && (
        <Sheet title="Files in this chat" onClose={() => setChatFiles(null)}
          icon={<span className="grid size-8 place-items-center rounded-full bg-p1/20 text-p1"><Icon name="clip" size={16} /></span>}>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {chatFiles.map((d) => <FileCard key={d.id} d={d} onOpen={setViewer} />)}
          </div>
        </Sheet>
      )}
      {focusOpen && focus?.primary && (
        <Sheet title={`Case ${focus.primary.number}`} onClose={() => setFocusOpen(false)}
          tabs={[['case', 'Case'], ['dates', 'Dates'], ['files', 'Files'], ['time', 'Time']]} tab={focusOpen} onTab={setFocusOpen}
          icon={<span className="grid size-8 place-items-center rounded-full bg-p1/20 text-p1"><Scale size={16} /></span>}>
          {focusOpen === 'files' && <CaseFiles files={caseFiles} number={focus.primary.number} onOpen={(id) => { setFocusOpen(false); openFile(id); }} onOpenShelf={onOpenFiles} />}
          {focusOpen === 'time' && <CaseTimer timer={timer} />}
          {focusOpen === 'dates' && <CaseDeadlines deadlines={deadlines} onOpen={(id) => { setFocusOpen(false); openFile(id); }} />}
          {focusOpen === 'case' && <div className="space-y-4 text-sm">
            {onOpenCase && focus.primary.key && (
              <button onClick={() => { setFocusOpen(false); onOpenCase(focus.primary.key); }}
                className="w-full rounded-full bg-gradient-to-br from-p1 to-p2 py-2.5 font-medium text-white">Open Case Home</button>
            )}
            {(focus.primary.partyA || focus.primary.partyB || focus.primary.title) && (
              <p>{focus.primary.partyA || focus.primary.partyB
                ? `${focus.primary.partyA || 'Party A unknown'} vs ${focus.primary.partyB || 'Party B unknown'}` : focus.primary.title}</p>
            )}
            <p className="text-mute">This chat is about this case. Other cases you mention here are kept apart as references.
              To make another case the main one, start a new chat.</p>
            {focus.references?.length > 0 && (
              <div>
                <b className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-mute">Reference cases</b>
                <div className="flex flex-wrap gap-1.5">
                  {focus.references.map((r) => <span key={r.key} className="rounded-full border border-stroke px-2.5 py-1 text-xs">{r.number}</span>)}
                </div>
              </div>
            )}
          </div>}
        </Sheet>
      )}
      {sharing && (
        <ShareSheet dm={dm} messageId={sharing} onClose={() => setSharing(null)} onDone={flash} />
      )}
      {pdfOf && (
        <PdfSheet messageId={pdfOf.id} content={pdfOf.content} own={pdfOf.own} onOpenFile={openFile} onClose={() => setPdfOf(null)} />
      )}
      {picking && (
        <CarrySheet agents={agents} currentId={convId} picked={carry} onClose={() => setPicking(false)} onDone={setCarry} />
      )}
      {viewer && <FileViewer d={viewer} onClose={() => setViewer(null)} onInfo={(d) => { setViewer(null); setDetails(d); }} />}
      {details && <FileDetail d={details} folders={folders} me={user} onClose={() => setDetails(null)} onChanged={() => {}} />}

      {toast && (
        <div className="rise absolute inset-x-4 top-20 z-30 mx-auto max-w-md rounded-2xl border border-warn/30 bg-surface-2/95 px-4 py-3 text-sm shadow-xl">{toast}</div>
      )}
    </div>
  );
}
