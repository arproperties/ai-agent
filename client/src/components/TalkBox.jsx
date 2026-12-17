import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import { dictate, useDictation } from '../lib/dictate';
import { added } from '../lib/added';

// A box to write in that can be spoken into: the same <textarea> (or <input>, `as="input"`) with a
// microphone in its corner. Tap, talk, and the words are typed at the end of what is there; tap again
// to stop. `wrap` is for the box's place in its row. Without a microphone it is a plain box.

/** Typed the way a person types, so the form around it hears of it whatever way it keeps its values. */
function put(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export default function TalkBox({ as: Box = 'textarea', wrap = 'w-full', className = '', disabled, ...rest }) {
  const can = useDictation();
  const [state, setState] = useState('off');
  const [error, setError] = useState('');
  const around = useRef(null);
  const ring = useRef(null);
  const job = useRef(null);
  useEffect(() => () => job.current?.drop(), []); // the box went away: so does the microphone

  if (!can || disabled || rest.readOnly) return <Box className={className} disabled={disabled} {...rest} />;

  const box = () => around.current?.querySelector('textarea, input');
  const on = state === 'on';
  const tap = () => {
    if (on) return job.current.stop();
    setError('');
    job.current = dictate({
      before: () => box()?.value || '',
      onWords: (said) => {
        const el = box();
        if (el) put(el, added(el.value, said, { line: el.tagName === 'INPUT', most: el.maxLength }));
      },
      onState: setState,
      onLevel: (v) => { if (ring.current) ring.current.style.transform = `scale(${1 + Math.min(0.7, v * 6)})`; },
      onError: setError,
    });
  };
  const line = Box === 'input';

  return (
    <span ref={around} className={`block ${wrap}`}>
      <span className="relative block">
        <Box {...rest} className={`block ${className} pr-12`} />
        <button type="button" onClick={tap} disabled={state === 'writing'} onMouseDown={(e) => e.preventDefault()}
          aria-label={on ? 'Stop the microphone' : 'Speak instead of typing'} aria-pressed={on} title={on ? 'Tap to stop' : 'Speak instead of typing'}
          className={`absolute right-1.5 isolate grid size-9 place-items-center rounded-full transition-colors ${line ? 'top-1/2 -translate-y-1/2' : 'bottom-1'} ${on ? 'bg-bad text-ink' : 'text-mute hover:bg-mute/15 hover:text-txt'}`}>
          {on && <span ref={ring} className="absolute inset-0 -z-10 rounded-full bg-bad/30 transition-transform duration-75" />}
          {on ? <Square size={14} fill="currentColor" /> : state === 'writing' ? <Loader2 size={17} className="animate-spin" /> : <Mic size={17} />}
        </button>
      </span>
      {(on || state === 'writing') && <span role="status" className="mt-1 block text-xs text-mute">{on ? 'Listening. Talk normally; the words come in when you pause. Tap the red button to stop.' : 'Typing the last words…'}</span>}
      {error && <span role="alert" className="mt-1 block text-xs text-bad">{error}</span>}
    </span>
  );
}
