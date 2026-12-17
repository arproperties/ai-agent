import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, Download, FileText, Loader2, RefreshCw, Search } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';

// What the WhatsApp observer sent in (server/observer.js): chats on the left, one chat's
// messages and files on the right. Read only, no AI: the master and whoever he ticks in People.

const shown = (n) => {
  if (!n) return '';
  const m = /^971(\d{2})(\d{3})(\d{4})$/.exec(n);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : `+${n}`;
};
const when = (at) => new Date(Number(at) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fileUrl = (f, download) => `/api/observer/files/${f.id}${download ? '?download=1' : ''}`;

// A picture shows itself, a voice note plays, a video plays; anything else is a row to open or download.
function File({ f }) {
  if (f.inline && f.mime.startsWith('image/')) {
    return <a href={fileUrl(f)} target="_blank" rel="noopener noreferrer"><img src={fileUrl(f)} alt={f.name} loading="lazy" className="mt-1.5 max-h-72 rounded-xl" /></a>;
  }
  if (f.inline && f.mime.startsWith('audio/')) return <audio controls preload="none" src={fileUrl(f)} className="mt-1.5 w-full max-w-xs" />;
  if (f.inline && f.mime.startsWith('video/')) return <video controls preload="metadata" src={fileUrl(f)} className="mt-1.5 max-h-72 rounded-xl" />;
  return (
    <div className="mt-1.5 flex items-center gap-2 rounded-xl bg-black/20 px-3 py-2 text-sm">
      <FileText size={16} className="shrink-0 text-mute" />
      {f.inline
        ? <a href={fileUrl(f)} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate hover:underline">{f.name}</a>
        : <span className="min-w-0 flex-1 truncate">{f.name}</span>}
      <span className="shrink-0 text-xs text-mute">{size(f.size)}</span>
      <a href={fileUrl(f, true)} aria-label={`Download ${f.name}`} className="grid size-7 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><Download size={15} /></a>
    </div>
  );
}

export default function WhatsAppObserver({ onBack }) {
  const [q, setQ] = useState('');
  const [chats, setChats] = useState(null);
  const [sel, setSel] = useState(null);
  const [messages, setMessages] = useState(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const end = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api.get(`/observer/chats?q=${encodeURIComponent(q)}`)
        .then((d) => { setChats(d.chats); setErr(''); })
        .catch((e) => setErr(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, tick]);

  useEffect(() => {
    if (sel == null) { setMessages(null); return; }
    api.get(`/observer/messages?chat=${encodeURIComponent(sel)}`).then((d) => setMessages(d.messages)).catch((e) => setErr(e.message));
  }, [sel, tick]);

  // Open a chat at its newest message, like WhatsApp does.
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages]);

  const refresh = (
    <button onClick={() => setTick((n) => n + 1)} aria-label="Refresh" className="grid size-10 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><RefreshCw size={18} /></button>
  );

  return (
    <Page title="WhatsApp observer" onBack={onBack} action={refresh}>
      {err && <p className="mb-3 text-sm text-red-300">{err}</p>}
      {!chats ? <Loader2 className="animate-spin text-mute" /> : (
        <div className="grid gap-4 md:grid-cols-[340px_1fr]">
          {/* On a phone only one side shows at a time: the list, or the chat that was picked. */}
          <div className={`space-y-1.5 ${sel != null ? 'hidden md:block' : ''}`}>
            <div className="relative mb-2">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chat, name, number or words" aria-label="Search"
                className="glass w-full rounded-xl py-2.5 pl-9 pr-3.5 outline-none focus:border-p1/70" />
            </div>
            {!chats.length && <p className="text-sm text-mute">{q ? 'Nothing matches.' : 'Nothing from the observer yet.'}</p>}
            {chats.map((c) => (
              <button key={c.chat} onClick={() => setSel(c.chat)}
                className={`block w-full rounded-2xl px-4 py-3 text-left hover:bg-white/10 ${sel === c.chat ? 'bg-white/10' : 'bg-white/5'}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium">{c.chat || '(no chat name)'}</span>
                  <span className="shrink-0 text-xs text-mute">{c.count}</span>
                </div>
                <div className="truncate text-sm text-mute">{c.last_from ? `${c.last_from}: ` : ''}{c.last_body}</div>
                <div className="text-xs text-mute/70">{when(c.last_at)}</div>
              </button>
            ))}
          </div>
          <div className={`min-w-0 space-y-2 ${sel == null ? 'hidden md:block' : ''}`}>
            {sel == null && <p className="text-sm text-mute">Pick a chat.</p>}
            {sel != null && (
              <div className="flex items-center gap-1 md:hidden">
                <button onClick={() => setSel(null)} className="-ml-2 flex items-center gap-1 rounded-full px-2 py-1 text-sm text-mute hover:bg-white/10"><ChevronLeft size={16} /> Chats</button>
              </div>
            )}
            {sel != null && <h2 className="font-medium">{sel || '(no chat name)'}</h2>}
            {sel != null && !messages && <Loader2 className="animate-spin text-mute" />}
            {messages?.length === 500 && <p className="text-xs text-mute">Showing the last 500 messages.</p>}
            {messages?.map((m) => (
              <div key={m.id} className="max-w-[85%] break-words rounded-2xl bg-white/10 px-4 py-2.5">
                <div className="text-xs font-medium text-p1">{m.from_name || shown(m.from_number) || 'Unknown'}{m.from_name && m.from_number ? <span className="font-normal text-mute"> · {shown(m.from_number)}</span> : null}</div>
                {m.body && <div className="whitespace-pre-line">{m.body}</div>}
                {m.files.map((f) => <File key={f.id} f={f} />)}
                <div className="mt-1 text-xs text-mute">{when(m.sent_at)}</div>
              </div>
            ))}
            <div ref={end} />
          </div>
        </div>
      )}
    </Page>
  );
}
