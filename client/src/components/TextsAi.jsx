import { useEffect, useState } from 'react';
import { Bot, ChevronDown, CircleAlert, Hand, Loader2, RotateCcw, Send } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import Select from './Select';
import TalkBox from './TalkBox';

// Texts answered by AI (server/smsAnswer.js): the switch for each property with what the AI may say and a box to
// try it out, for the master; and, on a conversation, who answers it.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const SMALL = 'shrink-0 rounded-full border border-stroke px-3 py-1 text-xs hover:bg-white/5 disabled:opacity-60';
const day = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Above a conversation: who answers it, and the button to change that. */
export function WhoAnswers({ t, onChanged }) {
  const [busy, setBusy] = useState(false);
  const { on, person, needs, why, note, until } = t.ai || {};
  if (t.opted_out || (!on && !needs)) return null;
  const set = async (ai) => {
    setBusy(true);
    await api.post('/leasing/sms/thread/ai', { phone: t.phone, ai }).then(onChanged).catch(() => {});
    setBusy(false);
  };
  const button = canDo('add') && (person || needs
    ? <button disabled={busy} onClick={() => set(true)} className={SMALL}>{on ? 'Let the AI answer' : 'Done'}</button>
    : <button disabled={busy} onClick={() => set(false)} className={SMALL}>Take over</button>);
  return (
    <div className={`mt-3 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs ${needs ? 'bg-warn/15 text-warn' : 'bg-white/[0.04] text-mute'}`}>
      {needs ? <CircleAlert size={14} className="shrink-0" /> : person ? <Hand size={14} className="shrink-0" /> : <Bot size={14} className="shrink-0" />}
      <span className="min-w-0 flex-1">{needs ? <><b className="font-medium">Needs a person.</b> {why}.{note ? ` ${note}` : ''}</>
        : person ? `The office answers here. The AI stays out until ${day(until)}.` : 'The AI answers here and calls you when it needs a person.'}</span>
      {button}
    </div>
  );
}

/** Typing as if one were a tenant or somebody looking for an apartment: what the AI would send. Nothing goes out. */
function TryIt({ place, notes }) {
  const [list, setList] = useState([]);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ask = async (e) => {
    e.preventDefault();
    const next = [...list, { them: true, body: body.trim() }];
    setList(next); setBody(''); setBusy(true); setError('');
    try {
      const r = await api.post('/leasing/sms/ai/try', { place_id: place, notes, messages: next.filter((m) => m.body) });
      setList([...next, { them: false, body: r.text, tag: r.do === 'person' ? `Goes to a person: ${r.why}${r.note ? `. ${r.note}` : ''}` : r.do === 'nothing' ? 'No answer needed' : '' }]);
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-2 rounded-xl border border-stroke/70 p-3">
      <div className="flex items-center gap-2"><p className="flex-1 text-sm font-medium">Try it here</p>
        {list.length > 0 && <button onClick={() => { setList([]); setError(''); }} className={`${SMALL} flex items-center gap-1`}><RotateCcw size={11} /> Start over</button>}</div>
      <p className="text-xs text-mute">Write what somebody would text. You see the answer here, and nothing is sent.</p>
      {list.length > 0 && <div className="max-h-80 space-y-2 overflow-y-auto">
        {list.map((m, i) => (
          <div key={i} className={`flex ${m.them ? 'justify-start' : 'justify-end'}`}>
            <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${m.them ? 'bg-white/[0.06]' : 'bg-p1/20'}`}>
              {m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
              {m.tag && <p className={`text-xs ${m.body ? 'mt-1 ' : ''}text-warn`}>{m.tag}</p>}
            </div>
          </div>
        ))}
        {busy && <Loader2 size={16} className="ml-auto animate-spin text-mute" />}
      </div>}
      {error && <p className="text-sm text-bad">{error}</p>}
      <form onSubmit={ask} className="flex items-center gap-2">
        <input value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} placeholder="Do you have a 2 bedroom?" aria-label="Text to try" className={`${FIELD} min-w-0 flex-1 text-sm`} />
        <button disabled={busy || !body.trim()} className={PRIMARY}><Send size={14} /> Ask</button>
      </form>
    </div>
  );
}

/** Text messages > Automatic: the switch and what the AI knows, property by property. */
export default function AiAnswers() {
  const [o, setO] = useState(null);
  const [at, setAt] = useState(null);
  const [notes, setNotes] = useState(null); // null: as saved
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get('/leasing/sms/ai').then(setO).catch((e) => setError(e.message)); }, []);
  if (!o) return error ? <p className="text-sm text-bad">{error}</p> : null;
  const p = o.places.find((x) => x.id === at) || o.places[0];
  if (!p) return null;
  const save = async (body) => {
    setBusy(true); setError('');
    try { setO(await api.put('/leasing/sms/ai', { place_id: p.id, ...body })); if ('notes' in body) setNotes(null); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const said = notes ?? p.notes;
  return (
    <div className="space-y-3 rounded-2xl border border-stroke p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Bot size={18} className="shrink-0 text-p1" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">AI answers {p.on ? 'are on' : 'are off'}{o.places.length > 1 ? ` for ${p.name}` : ''}</p>
          <p className="text-xs text-mute">It answers simple questions at once, day and night. Anything else goes to a person: you get a notification, and the conversation says Needs a person.</p>
        </div>
        <button disabled={busy || (!p.on && !!p.why)} onClick={() => (p.on || confirm(`Switch AI answers on for ${p.name}? From now on it answers the people who text its number.`)) && save({ on: !p.on })} className={p.on ? PLAIN : PRIMARY}>{p.on ? 'Switch off' : 'Switch on'}</button>
      </div>
      {o.places.length > 1 && <Select value={String(p.id)} onChange={(e) => { setAt(Number(e.target.value)); setNotes(null); }} options={o.places.map((x) => [String(x.id), x.name])} className={`${FIELD} py-2 text-sm sm:w-80`} />}
      {p.why && <p className="text-xs text-warn">{p.why}</p>}
      {o.trouble && <p className="flex items-start gap-2 rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn"><CircleAlert size={15} className="mt-0.5 shrink-0" /> {o.trouble}</p>}
      {p.answered + p.handed + p.failed > 0 && <p className="text-xs text-mute">Last 30 days: {p.answered} answered by the AI, {p.handed} passed to a person{p.failed ? `, ${p.failed} it could not take` : ''}.</p>}
      {p.missing.length > 0 && <p className="text-xs text-warn">It does not know yet: {p.missing.join(', ')}. When somebody asks about that, the office gets the text.</p>}
      <div className="space-y-2">
        <label htmlFor="ai-notes" className="block text-xs text-txt/80">What else may it tell people? Office hours, pets, utilities, parking, specials</label>
        <TalkBox id="ai-notes" value={said} onChange={(e) => setNotes(e.target.value)} rows={5} maxLength={4000} placeholder={'Office hours: Monday to Friday, 9 to 5\nPets: up to two, with a pet fee\nWater is included, electricity is not'} className={`${FIELD} resize-y text-sm`} />
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy || said === p.notes} onClick={() => save({ notes: said })} className={PLAIN}>Save this</button>
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 text-xs text-mute hover:text-txt"><ChevronDown size={13} className={`transition ${open ? 'rotate-180' : ''}`} /> Everything it knows</button>
        </div>
        {open && <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-white/[0.03] p-3 font-sans text-xs text-txt/80">{p.facts}</pre>}
      </div>
      <TryIt key={p.id} place={p.id} notes={said} />
      {error && <p className="text-sm text-bad">{error}</p>}
    </div>
  );
}
