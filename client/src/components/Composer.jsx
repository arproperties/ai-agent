import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { listenUntilSilence, finishListening, stopListening, unlockAudio, TAP_TO_STOP } from '../lib/voice';
import { pastePlain } from '../lib/pastePlain.js';

const ACCEPT = 'image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v,.3gp,audio/*,.opus,.ogg,.oga,.m4a,.aac,.amr,.caf,.mp3,.wav,.pdf,.docx,.dwg,.dxf,.ifc,.rvt,.txt,.md,.csv,.json,.html,.xml,.yaml,.yml,.log,.tsv,.xlsx,.xlsm,.xls,.ods,.pptx,.odp,.odt,.rtf,.eml,.msg,.heic,.heif,.zip';

// quote: part of a reply picked with select → Reply. It rides above the box and goes with
// the next message. Sent on its own it asks for a reply email; with words typed, the words
// are the ask - "give me more detail" on a quoted line had an email drafted instead.
const withQuote = (quote, said) => {
  if (!quote) return said;
  const quoted = quote.split('\n').map((l) => `> ${l}`).join('\n');
  return said ? `About this part of your answer:\n\n${quoted}\n\n${said}` : `Draft a reply email for this:\n\n${quoted}`;
};

export default function Composer({ busy, voiceEnabled, carry = [], quote = '', draft = '', edit = null, placeholder = 'Message', attach = true, onDropQuote, onPickChats, onDropChat, onSend, onStop, onVoiceState, onError }) {
  const [text, setText] = useState(draft); // draft: "New chat on this case" starts with the case number typed
  const [files, setFiles] = useState([]);
  const [rec, setRec] = useState(null); // null | 'recording' | 'transcribing'
  const [queued, setQueued] = useState(null); // { text, files }: sent while a reply was still arriving
  const fileRef = useRef();
  const areaRef = useRef();
  // Read when the words come back, not when the mic was tapped: a reply can start or end
  // while someone is still talking, and a stale answer here would send on top of that reply.
  const busyNow = useRef(busy);
  busyNow.current = busy;

  const grow = (el) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; };

  useEffect(() => { if (quote) areaRef.current?.focus(); }, [quote]);
  // Edit on one of their own messages: its words come back into the box to change and send again.
  useEffect(() => {
    if (!edit) return;
    setText(edit.text);
    requestAnimationFrame(() => { const el = areaRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); grow(el); } });
  }, [edit]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e) => {
    e?.preventDefault();
    if (!text.trim() && !files.length && !quote) return;
    unlockAudio();
    // A reply still on its way: this one waits in line and goes the moment it finishes,
    // so the next question can be typed and sent without watching the dots.
    if (busy) {
      if (queued) return; // one in line at a time: it can be taken back and added to
      setQueued({ text: withQuote(quote, text.trim()), files });
    } else onSend(withQuote(quote, text.trim()), files);
    onDropQuote?.();
    setText('');
    setFiles([]);
    if (areaRef.current) areaRef.current.style.height = 'auto';
  };

  // Typed or spoken while a reply is still streaming: held back rather than sent on top
  // of it, and sent by itself the moment that reply finishes.
  useEffect(() => {
    if (!queued || busy) return;
    onSend(queued.text, queued.files);
    setQueued(null);
  }, [queued, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopListening(), []);

  const toggleMic = async () => {
    unlockAudio();
    if (rec === 'recording') return finishListening(); // tapped to stop: send what was said
    setRec('recording');
    onVoiceState('listening');
    try {
      const said = await listenUntilSilence({
        ...TAP_TO_STOP,
        onCaptured: () => { setRec('transcribing'); onVoiceState('thinking'); },
      });
      if (said) {
        const whole = withQuote(quote, [text, said].filter(Boolean).join(' '));
        onDropQuote?.();
        if (busyNow.current) setQueued({ text: whole, files }); // a reply is still coming; wait for it
        else onSend(whole, files, { voice: true });
        setText('');
        setFiles([]);
      }
    } catch (e) {
      onError(e.message);
    }
    setRec(null);
    onVoiceState('idle');
  };

  // A screenshot pasted with Cmd/Ctrl+V lands as an attachment, the same as picking it with 📎.
  // Browsers call every pasted picture "image.png", so it gets a time in its name to tell them apart.
  const onPaste = (e) => {
    const pasted = [...(e.clipboardData?.files || [])];
    if (!pasted.length || !attach) { pastePlain(e); return; } // text pastes as usual, keeping bullets and paragraphs
    e.preventDefault();
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '.');
    const named = pasted.map((f, i) => (f.name === 'image.png' || !f.name
      ? new File([f], `Screenshot ${stamp}${pasted.length > 1 ? `-${i + 1}` : ''}.${(f.type.split('/')[1] || 'png')}`, { type: f.type })
      : f));
    setFiles([...files, ...named].slice(0, 10));
  };

  const onKey = (e) => {
    // Enter sends on desktop; on phones Enter makes a new line
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) submit(e);
  };

  return (
    <form onSubmit={submit} className="px-3 pb-safe pt-2 md:px-6">
      {/* Chats brought in stay listed until the message is sent, and each one can be taken
          back off — the same chips as an attachment, because it is the same idea. */}
      {carry.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {carry.map((c) => (
            <span key={c.id} className="flex max-w-[260px] items-center gap-1.5 rounded-full border border-p1/40 bg-p1/15 py-1 pl-3 pr-1 text-xs">
              <Icon name="history" size={12} className="shrink-0 text-p1" />
              <span className="truncate">{c.title}</span>
              <button type="button" onClick={() => onDropChat(c.id)} aria-label={`Leave out ${c.title}`}
                className="grid size-6 place-items-center rounded-full hover:bg-white/10"><Icon name="x" size={13} /></button>
            </span>
          ))}
        </div>
      )}
      {quote && (
        <div className="mb-2 flex items-start gap-2 rounded-2xl border border-p1/40 bg-p1/10 py-2 pl-3 pr-1 text-[13px]">
          <Icon name="reply" size={14} className="mt-0.5 shrink-0 text-p1" />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-medium text-p1">Replying to</span>
            <span className="line-clamp-2 text-mute">{quote}</span>
          </span>
          <button type="button" onClick={onDropQuote} aria-label="Don't reply to this"
            className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-white/10"><Icon name="x" size={13} /></button>
        </div>
      )}
      {queued && (
        <div className="mb-2 flex items-start gap-2 rounded-2xl border border-p1/40 bg-p1/10 py-2 pl-3 pr-1 text-[13px]">
          <Icon name="history" size={14} className="mt-0.5 shrink-0 text-p1" />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-medium text-p1">Sends when this reply finishes</span>
            <span className="line-clamp-2 text-mute">{queued.text || queued.files.map((f) => f.name).join(', ')}</span>
          </span>
          {/* Taken back into the box, to change it or send it later */}
          <button type="button" onClick={() => { setText(queued.text); setFiles(queued.files); setQueued(null); }}
            aria-label="Take it back to edit" title="Take it back to edit"
            className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-white/10"><Icon name="x" size={13} /></button>
        </div>
      )}
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <span key={i} className="glass flex max-w-[240px] items-center gap-1.5 rounded-full py-1 pl-3 pr-1 text-xs">
              <span className="truncate">{f.name}</span>
              <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Remove"
                className="grid size-6 place-items-center rounded-full hover:bg-white/10"><Icon name="x" size={13} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="glass flex items-end gap-1 rounded-[26px] p-1.5 shadow-2xl shadow-black/30">
        <input ref={fileRef} type="file" multiple accept={ACCEPT} hidden
          onChange={(e) => { setFiles([...files, ...e.target.files].slice(0, 10)); e.target.value = ''; }} />
        {attach ? (
          <button type="button" onClick={() => fileRef.current.click()} aria-label="Attach files"
            className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt">
            <Icon name="clip" />
          </button>
        ) : <span className="w-2 shrink-0" />}
        {onPickChats && (
          <button type="button" onClick={onPickChats} aria-label="Bring in another chat" title="Bring in another chat"
            className={`grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/10 hover:text-txt ${carry.length ? 'text-p1' : 'text-mute'}`}>
            <Icon name="history" />
          </button>
        )}
        <textarea ref={areaRef} rows={1} value={text} onKeyDown={onKey} onPaste={onPaste}
          onChange={(e) => { setText(e.target.value); grow(e.target); }}
          placeholder={rec === 'recording' ? 'Listening… tap ■ to send'
            : rec ? 'Transcribing…'
            : quote ? 'What should the reply say? (or just send)'
            : placeholder}
          className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-1 py-2 leading-6 outline-none placeholder:text-mute/70" />
        {/* Said the wrong thing: throw the recording away. Nothing is transcribed or sent. */}
        {voiceEnabled && rec === 'recording' && (
          <button type="button" onClick={stopListening} aria-label="Delete this voice note" title="Delete this voice note"
            className="grid size-10 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad">
            <Icon name="trash" size={18} />
          </button>
        )}
        {voiceEnabled && (
          <button type="button" onClick={toggleMic} disabled={rec === 'transcribing'}
            aria-label={rec === 'recording' ? 'Stop and send' : 'Speak'} title={rec === 'recording' ? 'Stop and send' : 'Speak'}
            className={`grid size-12 shrink-0 place-items-center rounded-full transition active:scale-95 disabled:opacity-40 ${
              rec === 'recording'
                ? 'animate-pulse bg-bad text-white shadow-lg shadow-bad/30'
                : 'bg-white/10 text-txt ring-1 ring-white/15 hover:bg-white/20'}`}>
            <Icon name={rec === 'recording' ? 'stop' : 'mic'} size={22} />
          </button>
        )}
        {busy && onStop && (queued || (!text.trim() && !files.length && !quote)) ? (
          <button type="button" onClick={onStop} aria-label="Stop"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-white/15 text-hi"><Icon name="stop" size={18} /></button>
        ) : (
          <button type="submit" disabled={!text.trim() && !files.length && !quote} aria-label="Send"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-gradient-to-br from-p1 to-p2 text-white transition active:scale-95 disabled:opacity-30">
            <Icon name="send" size={18} />
          </button>
        )}
      </div>
    </form>
  );
}
