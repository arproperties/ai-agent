import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Loader2, Mail, Paperclip, Undo2 } from 'lucide-react';
import { api } from '../lib/api';
import { rehypeMarkRows, markdownComponents } from '../lib/markRows';
import Composer from './Composer';

// One chat of a workflow, the way a chat in a Claude project works: its own words, while the
// steps, the memory and the files are shared by every chat of the workflow (server/workflows.js).
// Under each answer is what Reem really changed, read back from the server, with an Undo.

const CHIP = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs transition hover:bg-white/10 disabled:opacity-60';
const askText = (a) => (a.kind === 'finish' ? 'Finish this workflow?' : `Remove "${a.title}"?`);
const TRY = ['What should I do next?', 'Where does this stand now?', 'What is still missing?'];

export default function WorkflowChat({ w, chatId, talk, voiceEnabled, locked, onTalk, onDraft }) {
  const [busy, setBusy] = useState(null); // null | 'talk' | 'undo' | 'answer'
  const [saying, setSaying] = useState(null); // { text, files }: shown while Reem works on it
  const [error, setError] = useState('');
  const [held, setHeld] = useState([]); // files that did not go through: they go with the next message
  const [back, setBack] = useState(null); // words that did not go through, put back into the box
  const end = useRef(null);
  const base = `/workflows/${w.id}/talk`;

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [talk.length, saying, error, chatId]);
  useEffect(() => { setError(''); setHeld([]); }, [chatId]);

  const run = async (what, fn) => {
    setBusy(what); setError('');
    try { const r = await fn(); onTalk(r); return r; } catch (e) { setError(e.message); return null; } finally { setBusy(null); }
  };
  const send = async (text, files) => {
    const going = [...held, ...files].slice(0, 5);
    const form = new FormData();
    form.append('text', text);
    form.append('chat_id', chatId ?? 'new');
    for (const f of going) form.append('files', f);
    setSaying({ text, files: going.map((f) => f.name) });
    setHeld([]);
    const r = await run('talk', () => api.upload(base, form));
    setSaying(null);
    if (!r) { if (text) setBack({ text }); setHeld(going); return; }
    const { draft } = r.talk.at(-1) || {};
    if (draft) onDraft(draft);
  };
  const last = talk.at(-1);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div aria-live="polite" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-1 py-3">
        {!talk.length && !saying && (
          <div className="mx-auto max-w-xl pt-6 text-center">
            <p className="text-base font-medium">{chatId ? 'Nothing said here yet' : 'A new chat about this workflow'}</p>
            <p className="mt-1.5 text-sm text-mute">Tell Reem what happened, ask anything about it, or add papers. It knows the steps, the memory and the files of this workflow.</p>
            {!locked && <div className="mt-4 flex flex-wrap justify-center gap-2">{TRY.map((t) => <button key={t} onClick={() => send(t, [])} disabled={!!busy} className={CHIP}>{t}</button>)}</div>}
          </div>
        )}
        {talk.map((t) => (
          <Exchange key={t.id} said={t.said}>
            <div dir="auto" className="md break-words text-[15px]"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypeMarkRows} components={markdownComponents}>{t.reply}</Markdown></div>
            {t.changes.length > 0 && (
              <ul className={`space-y-0.5 text-xs text-mute ${t.undone ? 'line-through opacity-70' : ''}`}>
                {t.changes.map((c, i) => <li key={i} className="flex items-start gap-1.5"><Check size={13} className="mt-0.5 shrink-0 text-ok" /> <span dir="auto" className="min-w-0 break-words">{c}</span></li>)}
              </ul>
            )}
            {t.undone && <p className="text-xs text-mute">Undone</p>}
            {!locked && (
              <div className="flex flex-wrap items-center gap-2 empty:hidden">
                {t === last && t.ask && <>
                  <span className="text-sm">{t.ask.map(askText).join(' ')}</span>
                  <button onClick={() => run('answer', () => api.post(`${base}/${t.id}/answer`, { yes: true }))} disabled={!!busy} className={CHIP}><Check size={13} /> Yes</button>
                  <button onClick={() => run('answer', () => api.post(`${base}/${t.id}/answer`, { yes: false }))} disabled={!!busy} className={CHIP}>No</button>
                </>}
                {t.draft && <button onClick={() => onDraft(t.draft)} className={CHIP}><Mail size={13} /> Open the email</button>}
                {t.can_undo && <button onClick={() => run('undo', () => api.post(`${base}/${t.id}/undo`))} disabled={!!busy} className={CHIP}>{busy === 'undo' ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} Undo</button>}
              </div>
            )}
          </Exchange>
        ))}
        {saying && (
          <Exchange said={[saying.text, saying.files.length && `(${saying.files.join(', ')})`].filter(Boolean).join('\n')}>
            <p className="flex items-center gap-2 text-sm text-mute"><Loader2 size={14} className="animate-spin" /> {saying.files.length ? 'Reading your files…' : 'Thinking…'}</p>
          </Exchange>
        )}
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div ref={end} />
      </div>
      {held.length > 0 && !busy && (
        <p className="flex flex-wrap items-center gap-2 px-3 pb-1 text-xs text-warn"><Paperclip size={12} /> {held.map((f) => f.name).join(', ')} will go with your next message
          <button onClick={() => setHeld([])} className="underline">Leave out</button></p>
      )}
      {locked
        ? <p className="px-3 pb-3 text-center text-xs text-mute">This workflow is finished. Open it again to talk about it.</p>
        : <div className="-mx-3 md:-mx-6"><Composer busy={busy === 'talk'} voiceEnabled={voiceEnabled} edit={back} placeholder="Tell Reem what happened, or ask"
            onSend={send} onVoiceState={() => {}} onError={setError} /></div>}
    </div>
  );
}

const Exchange = ({ said, children }) => (
  <div className="space-y-2">
    <p dir="auto" className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-p1/15 px-3.5 py-2 text-[15px]">{said}</p>
    {children}
  </div>
);
