import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Globe } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeMarkRows, markdownComponents } from '../lib/markRows';
import { rehypeWhatsApp } from '../lib/whatsapp';
import { YouTubeCards } from './YouTube';
import YouTubeRow, { splitYouTube, withoutYouTube } from './YouTubeRow';
import Icon from './Icon';
import Avatar from './Avatar';
import { hideMarkers, documentPart } from '../lib/replyDoc';
import { api } from '../lib/api';
import { splitDrawings, withoutDrawings, exportAsked } from '../lib/drawing';
import { DrawingCard, DrawingPending, DrawingFile } from './Drawing';
import { splitDashboards, withoutDashboards } from '../../../server/dashboardCore.js';
import { DashboardCard, DashboardPending } from './Dashboard';
import { ThinkingPlane } from './PaperPlane';
import { onSpeechProgress } from '../lib/voice';
import { makeHighlighter, readingPlan, pointAt } from '../lib/highlight';

const isImg = (f) => f.kind === 'image' || /\.(png|jpe?g|gif|webp|heic)$/i.test(f.name);
const isVid = (f) => f.kind === 'video' || /\.(mp4|mov|webm|m4v|3gp)$/i.test(f.name);
const isAud = (f) => f.kind === 'audio' || /\.(opus|ogg|oga|m4a|aac|amr|caf|mp3|wav|flac|weba)$/i.test(f.name);

// A voice note has no file to open; tapping it shows what was said instead.
function VoiceNote({ f }) {
  const [open, setOpen] = useState(false);
  const ready = f.transcript !== undefined;
  return (
    <div className="glass max-w-[320px] rounded-2xl py-2 pl-2 pr-3.5">
      <button onClick={() => ready && setOpen((o) => !o)} className="flex w-full items-center gap-2.5 text-left">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-p1/20 text-p1"><Icon name="mic" size={17} /></span>
        <span className="min-w-0">
          <span className="block truncate text-[13px]">{f.name}</span>
          <span className="text-[11px] text-mute">{!ready ? 'Listening…' : open ? 'Tap to hide' : 'Voice note · tap to read'}</span>
        </span>
      </button>
      {open && <p dir="auto" className="mt-2 whitespace-pre-wrap px-1 text-[13px] leading-relaxed">{f.transcript || 'No speech was heard.'}</p>}
    </div>
  );
}

const isIfcName = (n) => /\.ifc$/i.test(n || '');

// A file attached to an email, read from the person's own mailbox when tapped (show_attachment).
const emailUrl = (f) => `/api/email/attachment?id=${encodeURIComponent(f.email.id)}&name=${encodeURIComponent(f.email.name)}`;

// The files sent with a message, or - under a reply - the saved files and email attachments Reem showed.
function Attachments({ files, onOpenFile, reply = false }) {
  if (!files?.length) return null;
  const open = (f) => {
    if (f.email) window.open(`${emailUrl(f)}${/\.docx$/i.test(f.name) ? '&preview=1' : ''}`, '_blank', 'noopener');
    else if (f.docId) onOpenFile(f.docId, { three: isIfcName(f.name) });
  };
  return (
    <div className={`flex flex-wrap gap-1.5 ${reply ? 'mt-3' : 'mb-1.5 justify-end'}`}>
      {files.map((f, i) => (isAud(f) && !f.docId && !f.email ? <VoiceNote key={i} f={f} /> : isImg(f) && (f.preview || f.docId || f.email) ? (
        <button key={i} onClick={() => open(f)} aria-label={`View ${f.name}`}
          className="overflow-hidden rounded-2xl border border-stroke transition hover:border-white/30 active:scale-[0.98]">
          <img src={f.preview || (f.email ? emailUrl(f) : `/api/documents/${f.docId}/file`)} alt={f.name} className="h-36 max-w-[240px] object-cover" />
        </button>
      ) : (
        <button key={i} onClick={() => open(f)}
          className="glass flex max-w-[260px] items-center gap-2.5 rounded-2xl py-2 pl-2 pr-3.5 text-left transition hover:bg-white/10">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-p1/20 text-p1"><Icon name={isImg(f) ? 'image' : isVid(f) ? 'play' : 'file'} size={17} /></span>
          <span className="min-w-0">
            <span className="block truncate text-[13px]">{(reply && f.title) || f.name}</span>
            <span className="text-[11px] text-mute">{f.email ? 'From email · tap to open' : !f.docId ? 'Uploading…' : isIfcName(f.name) ? 'View in 3D' : 'Tap to view'}</span>
          </span>
        </button>
      )))}
    </div>
  );
}

// A picture Reem drew for /explain, /breakdown or /explore (server/pictures.js): shown
// whole, opened full size by a tap, with a way to keep it. The frame holds the picture's
// shape before it loads, so the chat does not jump.
function Pictures({ files }) {
  const pics = (files || []).filter((f) => f.pictureId);
  return pics.map((f) => (
    <div key={f.pictureId} className="mb-3 max-w-2xl">
      <a href={`/api/pictures/${f.pictureId}`} target="_blank" rel="noreferrer" aria-label={`Open ${f.name}`}
        className="block aspect-[3/2] overflow-hidden rounded-2xl border border-stroke bg-white transition hover:border-white/30">
        <img src={`/api/pictures/${f.pictureId}`} alt={f.name} className="size-full object-contain" />
      </a>
      <a href={`/api/pictures/${f.pictureId}?download=1`} download={f.name}
        className="mt-1.5 inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs text-mute hover:bg-white/10 hover:text-txt">
        <Icon name="download" size={14} /> Save picture
      </a>
    </div>
  ));
}

// What the read-aloud button shows in each state. Tapping always does the
// obvious thing: start, pause, resume — or, while it is still being generated,
// give up waiting.
// When a message was sent: just the time today, "Yesterday 14:32", then the date.
function sentAt(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = new Date(); day.setHours(0, 0, 0, 0);
  if (d >= day) return time;
  if (d >= day - 86400000) return `Yesterday ${time}`;
  const date = d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== day.getFullYear() && { year: 'numeric' }) });
  return `${date} ${time}`;
}

const Time = ({ ts }) => (ts ? <span className="px-1 text-[11px] text-mute/70">{sentAt(ts)}</span> : null);

const VOICE = {
  idle: { icon: 'speaker', label: 'Read aloud', hint: 'Read aloud — or select some words and tap Listen to start there' },
  resume: { icon: 'speaker', label: 'Continue', hint: 'Carry on from where it stopped', show: true },
  loading: { icon: 'spinner', label: 'Preparing…', hint: 'Preparing audio — tap to cancel', spin: true },
  speaking: { icon: 'pause', label: 'Playing', hint: 'Pause' },
  paused: { icon: 'play', label: 'Paused', hint: 'Resume' },
};

// Table rows shaded by their colour mark, and every phone number a tap away from WhatsApp.
// One array for the module, so it is not rebuilt on every word that streams in.
const REPLY_REHYPE = [...rehypeMarkRows, rehypeWhatsApp];

// A reply as it reads: its words, with any drawing shown as a picture where it was written.
// A YouTube video it links to plays under it.
function Reply({ content, savedId, onAsk }) {
  // A row of YouTube videos (youtubeChat.js) is drawn as one; the words around it as usual.
  // A dashboard (dashboardCore.js) is drawn as boxes and bars where it was written.
  const parts = splitYouTube(content).flatMap((y) => (y.youtube ? [y] : splitDrawings(y.text)))
    .flatMap((p) => (p.text !== undefined ? splitDashboards(p.text).map((d) => (d.pending ? { dashPending: true } : d)) : [p]));
  return (
    <>
      {parts.map((p, i) => (p.youtube ? <YouTubeRow key={i} data={p.youtube} /> : 'dashboard' in p ? <DashboardCard key={i} dashboard={p.dashboard} onAsk={onAsk} />
        : p.dashPending ? <DashboardPending key={i} /> : p.text !== undefined ? (
        <div key={i} className="md break-words text-[15px]"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={REPLY_REHYPE} components={markdownComponents}>{hideMarkers(p.text)}</Markdown></div>
      ) : p.pending ? <DrawingPending key={i} /> : <DrawingCard key={i} drawing={p.drawing} messageId={savedId} />))}
      <YouTubeCards text={content} className="mt-3 max-w-xl" />
    </>
  );
}

// Select some of a reply and buttons appear by it: Listen (read aloud from the start of the
// selection), Reply (draft an answer to what was selected) and Remove (take it out of the
// reply). Below the selection on a phone, where the phone's own copy menu sits above it.
function SelectionBar({ rootRef, onListen, onReply, onRemove }) {
  const [sel, setSel] = useState(null); // { text, from, x, y }

  useEffect(() => {
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const s = window.getSelection();
        const root = rootRef.current;
        const text = s && !s.isCollapsed ? s.toString().trim() : '';
        if (!text || !root || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return setSel(null);
        const range = s.getRangeAt(0);
        const box = range.getBoundingClientRect();
        // Over the selection's first line, not the middle of a selection spanning many; below
        // it when that would leave the window (or on a phone, as above).
        const line = range.getClientRects()[0] || box;
        const below = window.matchMedia('(pointer: coarse)').matches || line.top - 52 < 8;
        const x = Math.min(Math.max(line.left + line.width / 2, 140), window.innerWidth - 140);
        const y = below ? Math.min(line.bottom + 12, window.innerHeight - 52) : line.top - 52;
        setSel({ text, from: { node: range.startContainer, offset: range.startOffset }, x, y });
      });
    };
    document.addEventListener('selectionchange', read);
    window.addEventListener('scroll', read, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('selectionchange', read); window.removeEventListener('scroll', read, true); };
  }, [rootRef]);

  if (!sel) return null;
  const act = (fn, what = 'text') => () => { fn(sel[what]); window.getSelection()?.removeAllRanges(); setSel(null); };
  const btn = 'flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition hover:bg-white/10';
  // Drawn on the page itself: inside the chat, a panel with a blur or transform turns
  // "fixed" into "relative to that panel", and the bar lands far from the selection.
  return createPortal(
    // mousedown is stopped so tapping a button does not clear the selection first
    <div onMouseDown={(e) => e.preventDefault()} style={{ left: sel.x, top: Math.max(sel.y, 8) }}
      className="fixed z-40 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-stroke bg-surface-2/95 p-1 shadow-xl shadow-black/40 backdrop-blur">
      {onListen && <button type="button" onClick={act(onListen, 'from')} className={btn}><Icon name="speaker" size={14} /> Listen</button>}
      {onReply && <button type="button" onClick={act(onReply)} className={btn}><Icon name="reply" size={14} /> Reply</button>}
      {onRemove && <button type="button" onClick={act(onRemove)} className={`${btn} hover:text-bad`}><Icon name="trash" size={14} /> Remove</button>}
    </div>,
    document.body,
  );
}

// onAsk(text): sends a question about the reply into the chat (a tap on a dashboard).
// savedId: the reply's row, which the PDF and AutoCAD files are made from. drawingFrom: the
// latest drawing up to this reply, for a reply that hands it over as a file.
// readNow: the reply to a spoken question, to read out as soon as it is shown.
// A reply long enough to be a finished document (a packet, a letter, a checklist) with a
// heading of its own. Shorter answers are conversation, and a button on each would be noise.
const KEEP_MIN = 1200;
export const worthKeeping = (content) => {
  const part = documentPart(content);
  return !!part && part.markdown.length >= KEEP_MIN && /^#{1,3}[ \t]+\S/m.test(part.markdown);
};

/**
 * "Save to Shelf" under a long document reply. The boss's AC interview packet was written
 * in a chat and never kept, so two months later nobody could find it. Keeping was possible,
 * but hidden inside Make a PDF; here it is one tap. Saved as the same PDF that sheet makes,
 * named by its heading and filed to a folder like any upload; a second tap finds that copy.
 */
function KeepOnShelf({ messageId, content, onOpenFile }) {
  const [state, setState] = useState(null); // 'busy' | { id, duplicate } | { error }
  if (!worthKeeping(content)) return null;
  const keep = async () => {
    setState('busy');
    try { setState(await api.post(`/replies/${messageId}/pdf/shelf`)); } catch (e) { setState({ error: e.message }); }
  };
  if (state?.id) {
    return (
      <div className="mt-3">
        <button onClick={() => onOpenFile(state.id)}
          className="glass flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs">
          <Icon name="check" size={14} className="text-p2" />
          {state.duplicate ? 'Already on your Shelf · Open' : 'Saved to your Shelf · Open'}
        </button>
        {(state.replaces || []).map((old) => (
          <ReplacesOld key={old.id} newId={state.id} old={old} />
        ))}
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button onClick={keep} disabled={state === 'busy'}
        className="glass flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs text-txt hover:bg-white/10 disabled:opacity-60">
        <Icon name={state === 'busy' ? 'spinner' : 'pdf'} size={14} className={state === 'busy' ? 'animate-spin' : 'text-p1'} />
        {state === 'busy' ? 'Saving to your Shelf…' : 'Save to Shelf'}
      </button>
      {state?.error && <span className="text-xs text-bad">{state.error}</span>}
    </div>
  );
}

/**
 * "Does this replace …?" under a saved reply, for each older copy of the same form on the
 * Shelf. The Ayla AC checklist was saved again and again, every copy current, and staff were
 * handed two forms for one job. Yes marks the old copy OLD; No leaves both as they are.
 */
function ReplacesOld({ newId, old }) {
  const [state, setState] = useState(null); // 'busy' | 'done' | 'kept' | { error }
  if (state === 'kept') return null;
  const yes = async () => {
    setState('busy');
    try { await api.post(`/replies/shelf/${newId}/replaces`, { old: old.id }); setState('done'); } catch (e) { setState({ error: e.message }); }
  };
  if (state === 'done') {
    return <p className="mt-2 text-xs text-mute">Marked "{old.title}" #{old.id} as OLD. This one is now the current copy.</p>;
  }
  return (
    <div className="glass mt-2 rounded-2xl px-3.5 py-2.5 text-xs">
      <p className="text-txt">Does this replace "{old.title}" #{old.id}?</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button onClick={yes} disabled={state === 'busy'}
          className="rounded-full bg-p1 px-3 py-1 font-medium text-white disabled:opacity-60">
          {state === 'busy' ? 'Marking…' : 'Yes, mark old'}
        </button>
        <button onClick={() => setState('kept')} disabled={state === 'busy'}
          className="rounded-full px-3 py-1 text-mute hover:bg-white/10">No, keep both</button>
        {state?.error && <span className="text-bad">{state.error}</span>}
      </div>
    </div>
  );
}

export default function Message({ msg, agent, voice = 'idle', onSpeak, onStopSpeak, voiceEnabled, readNow, onReadStarted, onOpenFile, onShare, onPdf, onDelete, onEdit, onReplyTo, onRemoveText, onContinue, onAsk, onKeep, savedId, drawingFrom, status }) {
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef();
  const reading = voice !== 'idle';
  const [plan, setPlan] = useState(null); // what this reading reads, as pieces cut from the screen
  // Where reading was stopped, so the next tap of the speaker carries on from there
  // instead of starting the whole reply again.
  const resumeRef = useRef(null);
  const [canResume, setCanResume] = useState(false);

  // Read aloud from a spot ({ node, offset }: a tapped word, a selection), or from the top.
  const listen = (from) => {
    if (!bodyRef.current) return;
    const p = readingPlan(bodyRef.current, from);
    if (!p.pieces.length) return;
    setPlan(p);
    onSpeak(p.pieces.map((x) => x.text));
  };

  // While this reply is read aloud, each word lights up as it is said.
  useEffect(() => {
    if (!reading || !plan) return;
    const h = makeHighlighter(plan);
    const off = onSpeechProgress((e) => {
      if (e.finished) { resumeRef.current = null; return; }
      h.at(e);
      // Carrying on starts at the top of the piece that was playing, so the sentence is whole.
      const w = plan.pieces[e.index]?.words[0];
      if (w) resumeRef.current = { node: w.node, offset: w.start };
    });
    return () => { off(); h.stop(); };
  }, [reading, plan]);

  useEffect(() => {
    if (!reading) setCanResume(!!resumeRef.current?.node.isConnected);
  }, [reading]);

  useEffect(() => {
    if (!readNow || msg.streaming || !msg.content) return;
    onReadStarted?.();
    listen(null);
  }, [readNow, msg.streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  // While it is being read, a tap on the text pauses it right there. Once paused, tapping a
  // word reads on from that word (the play button carries on from where it paused).
  const jump = (e) => {
    if (!reading || e.target.closest('a, button') || !window.getSelection()?.isCollapsed) return;
    if (voice === 'speaking') return onSpeak();
    const p = pointAt(e.clientX, e.clientY);
    if (p && bodyRef.current?.contains(p.node)) listen(p);
  };

  if (msg.role === 'user') {
    return (
      <div className="rise ml-auto max-w-[85%]">
        <Attachments files={msg.files} onOpenFile={onOpenFile} />
        {/* Which earlier chats this message brought in, so scrolling back later still says
            where the answer's material came from. */}
        {msg.carried?.length > 0 && (
          <div className="mb-1.5 flex items-center justify-end gap-1.5 pr-1 text-[11px] text-mute">
            <Icon name="history" size={12} className="shrink-0 text-p1" />
            <span className="truncate">Brought in {msg.carried.join(' · ')}</span>
          </div>
        )}
        {msg.content && (
          <div className="whitespace-pre-wrap break-words rounded-3xl rounded-br-lg border border-p1/30 bg-gradient-to-br from-p1/30 to-p2/20 px-4 py-2.5">
            {msg.content}
          </div>
        )}
        {msg.content && <YouTubeCards text={msg.content} className="mt-2 w-[min(28rem,80vw)]" />}
        {(onEdit || onDelete || msg.created_at) && (
          <div className="mt-1 flex min-h-8 items-center justify-end text-mute">
            <Time ts={msg.created_at} />
            {/* Their words back in the box, to change and send again. The first message stays as it was. */}
            {onEdit && (
              <button onClick={onEdit} aria-label="Edit message" title="Edit message"
                className="grid size-8 place-items-center rounded-full hover:bg-white/10 hover:text-txt">
                <Icon name="edit" size={16} />
              </button>
            )}
            {onDelete && (
              <button onClick={onDelete} aria-label="Delete message" title="Delete message"
                className="grid size-8 place-items-center rounded-full hover:bg-white/10 hover:text-bad">
                <Icon name="trash" size={16} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const copy = async () => {
    await navigator.clipboard?.writeText(hideMarkers(withoutDashboards(withoutDrawings(withoutYouTube(msg.content)))).trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="rise max-w-full">
      {agent && (
        <div className="mb-2 flex items-center gap-2 text-xs text-mute">
          <Avatar icon={agent.icon} color={agent.color} size={22} className="shadow-none" />
          <span className="font-medium text-txt/90">{agent.name}</span>
          {msg.why && <span className="truncate">· {msg.why}</span>}
        </div>
      )}
      <Pictures files={msg.files} />
      {msg.error ? (
        <div className="rounded-2xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm">{msg.error}</div>
      ) : msg.content ? (
        <div ref={bodyRef} onClick={jump} className={reading ? 'cursor-pointer' : undefined}
          title={voice === 'speaking' ? 'Tap to pause' : reading ? 'Tap a word to read from there' : undefined}>
          <Reply content={msg.content} savedId={savedId} onAsk={msg.streaming ? undefined : onAsk} />
          {!msg.streaming && (voiceEnabled || onReplyTo || onRemoveText) && (
            <SelectionBar rootRef={bodyRef} onListen={voiceEnabled ? listen : undefined} onReply={onReplyTo} onRemove={onRemoveText} />
          )}
        </div>
      ) : (
        <ThinkingPlane status={status} />
      )}
      <Attachments files={(msg.files || []).filter((f) => f.docId || f.email)} onOpenFile={onOpenFile} reply />
      {!msg.streaming && exportAsked(msg.content) && drawingFrom && (
        <DrawingFile format={exportAsked(msg.content)} drawing={drawingFrom.drawing} messageId={drawingFrom.messageId} />
      )}
      {/* Out of web searches or steps before it finished: one tap carries on in a new message. */}
      {onContinue && (
        <button onClick={onContinue}
          className="mt-3 flex h-9 items-center gap-1.5 rounded-full bg-p1/20 px-4 text-sm font-medium text-txt transition hover:bg-p1/30">
          Continue <Icon name="chevron" size={14} />
        </button>
      )}
      {msg.sources?.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-mute"><Globe size={12} /> SOURCES</p>
          <div className="flex flex-wrap gap-1.5">
            {msg.sources.map((s, i) => (
              <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}
                className="glass flex max-w-[260px] items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-xs text-mute hover:text-txt">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-p1/25 text-[10px] font-semibold text-txt">{i + 1}</span>
                <span className="truncate">{new URL(s.url).hostname.replace(/^www\./, '')}</span>
              </a>
            ))}
          </div>
        </div>
      )}
      {onKeep && !msg.streaming && <KeepOnShelf messageId={onKeep} content={msg.content} onOpenFile={onOpenFile} />}
      {msg.content && !msg.streaming && (
        <div className="mt-2 flex items-center gap-1 text-mute">
          {voiceEnabled && (() => {
            const v = !reading && canResume ? VOICE.resume : VOICE[voice] || VOICE.idle;
            const active = voice !== 'idle';
            return (
              <>
                <button onClick={() => (reading ? onSpeak() : listen(canResume ? resumeRef.current : null))}
                  aria-label={v.hint || v.label} title={v.hint || v.label}
                  className={`flex h-8 items-center gap-1.5 rounded-full px-2 transition hover:bg-white/10 ${active ? 'bg-white/5 text-p2' : ''}`}>
                  <Icon name={v.icon} size={16} className={v.spin ? 'animate-spin' : ''} />
                  {(active || v.show) && <span className="text-xs">{v.label}</span>}
                </button>
                {!reading && canResume && (
                  <button onClick={() => listen(null)} aria-label="Read from the start" title="Read from the start"
                    className="grid size-8 place-items-center rounded-full hover:bg-white/10">
                    <Icon name="restart" size={15} />
                  </button>
                )}
                {active && (
                  <button onClick={onStopSpeak} aria-label="Stop reading" title="Stop"
                    className="grid size-8 place-items-center rounded-full text-p2 hover:bg-white/10">
                    <Icon name="stop" size={13} />
                  </button>
                )}
              </>
            );
          })()}
          <button onClick={copy} aria-label="Copy" className="grid size-8 place-items-center rounded-full hover:bg-white/10">
            <Icon name={copied ? 'check' : 'copy'} size={16} />
          </button>
          {/* Only once the reply is saved: sharing sends its id, not the text on screen. */}
          {onShare && (
            <button onClick={onShare} aria-label="Share with the team" title="Share with the team"
              className="grid size-8 place-items-center rounded-full hover:bg-white/10">
              <Icon name="share" size={16} />
            </button>
          )}
          {/* Only on a saved reply: the PDF is built from the saved words. */}
          {onPdf && (
            <button onClick={onPdf} aria-label="Make a PDF" title="Make a PDF"
              className="grid size-8 place-items-center rounded-full hover:bg-white/10">
              <Icon name="pdf" size={16} />
            </button>
          )}
          {onDelete && (
            <button onClick={onDelete} aria-label="Delete message" title="Delete message"
              className="grid size-8 place-items-center rounded-full hover:bg-white/10 hover:text-bad">
              <Icon name="trash" size={16} />
            </button>
          )}
          <Time ts={msg.created_at} />
        </div>
      )}
    </div>
  );
}
