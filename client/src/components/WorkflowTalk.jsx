import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, Mail, Paperclip, Undo2, X } from 'lucide-react';
import { api } from '../lib/api';
import Composer from './Composer';

// Talking to a workflow: the chat's own box under the steps, and what was just said above it.
// The steps stay the main thing on the screen, so only the last exchange shows; the rest opens
// with "Earlier". What Reem changed is listed as the server read it back, with an Undo.

const CHIP = 'flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs transition hover:bg-white/10 disabled:opacity-60';
const askText = (a) => (a.kind === 'finish' ? 'Finish this workflow?' : `Remove "${a.title}"?`);

export default function WorkflowTalk({ w, voiceEnabled, locked, onSaved, onDraft }) {
  const [busy, setBusy] = useState(null); // null | 'talk' | 'undo' | 'answer'
  const [saying, setSaying] = useState(''); // what they just said, shown while Reem works on it
  const [error, setError] = useState('');
  const [held, setHeld] = useState([]); // files Reem could not place yet: they go with the next thing said
  const [back, setBack] = useState(null); // words that did not go through, put back into the box
  const [shown, setShown] = useState(() => !!w.talk.at(-1)?.ask); // a question still open is seen on arrival
  const [all, setAll] = useState(false);
  const end = useRef(null);
  const base = `/workflows/${w.id}/talk`;

  const count = w.talk.length;
  useEffect(() => { if (shown) end.current?.scrollIntoView({ block: 'nearest' }); }, [count, saying, shown, all, error]);

  const run = async (what, fn) => {
    setBusy(what); setError(''); setShown(true);
    try { const r = await fn(); onSaved(r); return r; } catch (e) { setError(e.message); return null; } finally { setBusy(null); }
  };
  const send = async (text, files) => {
    const going = [...held, ...files].slice(0, 5);
    const form = new FormData();
    form.append('text', text);
    for (const f of going) form.append('files', f);
    setSaying(text || going.map((f) => f.name).join(', '));
    const r = await run('talk', () => api.upload(base, form));
    setSaying('');
    if (!r) { if (text) setBack({ text }); setHeld(going); return; }
    setHeld(r.files_waiting ? going : []);
    const { draft } = r.talk.at(-1);
    if (draft) onDraft(draft);
  };

  const list = all ? w.talk : saying ? [] : w.talk.slice(-1);
  return (
    <div>
      {shown ? (
        <div className="px-3 md:px-6">
          <div className="glass rounded-2xl">
            <div className="flex items-center gap-3 px-4 pt-2 text-xs text-mute">
              {count > 1 && <button onClick={() => setAll(!all)} className="py-1 hover:text-txt">{all ? 'Only the last' : `Earlier (${count - 1})`}</button>}
              <button onClick={() => { setShown(false); setAll(false); setError(''); }} aria-label="Close the talk" className="-mr-2 ml-auto grid size-8 place-items-center rounded-full hover:bg-white/10 hover:text-txt"><X size={14} /></button>
            </div>
            <div aria-live="polite" className={`space-y-3 overflow-y-auto px-4 pb-3 ${all ? 'max-h-[50dvh]' : 'max-h-[32dvh]'}`}>
              {list.map((t) => (
                <Exchange key={t.id} said={t.said}>
                  <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{t.reply}</p>
                  {t.changes.length > 0 && (
                    <ul className={`space-y-0.5 text-xs text-mute ${t.undone ? 'line-through opacity-70' : ''}`}>
                      {t.changes.map((c, i) => <li key={i} className="flex items-start gap-1.5"><Check size={13} className="mt-0.5 shrink-0 text-ok" /> <span dir="auto" className="min-w-0 break-words">{c}</span></li>)}
                    </ul>
                  )}
                  {t.undone && <p className="text-xs text-mute">Undone</p>}
                  {!locked && t === w.talk.at(-1) && (
                    <div className="flex flex-wrap items-center gap-2 empty:hidden">
                      {t.ask && <>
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
              {saying && <Exchange said={saying}><p className="flex items-center gap-2 text-sm text-mute"><Loader2 size={14} className="animate-spin" /> Updating your steps…</p></Exchange>}
              {error && <p role="alert" className="text-sm text-bad">{error}</p>}
              <div ref={end} />
            </div>
          </div>
        </div>
      ) : count > 0 && (
        <div className="px-3 md:px-6"><button onClick={() => setShown(true)} className="py-1 text-xs text-mute hover:text-txt">What you said before ({count})</button></div>
      )}
      {held.length > 0 && !busy && (
        <p className="mt-2 flex flex-wrap items-center gap-2 px-3 text-xs text-warn md:px-6"><Paperclip size={12} /> {held.map((f) => f.name).join(', ')}: say which step
          <button onClick={() => setHeld([])} className="underline">Leave out</button></p>
      )}
      {!locked && <Composer busy={busy === 'talk'} voiceEnabled={voiceEnabled} edit={back} placeholder="Tell Reem what happened"
        onSend={send} onVoiceState={() => {}} onError={(m) => { setError(m); setShown(true); }} />}
    </div>
  );
}

const Exchange = ({ said, children }) => (
  <div className="space-y-2">
    <p dir="auto" className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-p1/15 px-3 py-1.5 text-sm">{said}</p>
    {children}
  </div>
);
