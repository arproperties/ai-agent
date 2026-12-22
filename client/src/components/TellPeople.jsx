import TalkBox from './TalkBox';
import { useEffect, useState } from 'react';
import { Check, Loader2, Mail, MessageSquareText, Phone, Send } from 'lucide-react';
import { usPhone } from '../lib/usFormat';

// Writing to prospects: who gets it, by text or by email, the words, and Send. The waitlist
// (Waitlist.jsx) and the texts to prospects (ProspectTexts.jsx) share it; the server checks every
// person again (server/tellPeople.js). Nothing goes by itself.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
export const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt disabled:opacity-50';

/**
 * people: from the server, each with no_text and no_email saying why not. ways: texts_live, email_ready, email_from.
 * scope: what is being told (a unit, a kind of message); a new one starts the words and the ticks afresh.
 * initial: the words to start from. fill(p, words): the words as that person gets them. subject(p): an email's.
 * told(p): when they were already told this, as a date, or null. tick(p): ticked to begin with.
 * post(to, body): sends. note(p): a line under the name.
 */
export default function TellPeople({ people, ways, scope = '', initial, fill, subject, foot, told, tick = () => true, note, name = (p) => p.full_name, post, hint, all, onDone, onCancel, children }) {
  // A text when texts are on and they agreed, else an email; whoever was already told is left unticked.
  const best = (p) => { const text = ways.texts_live && !p.no_text; return { text, email: !text && ways.email_ready && !p.no_email }; };
  const start = () => Object.fromEntries(people.map((p) => [p.id, !told(p) && tick(p) ? best(p) : {}]));
  const [body, setBody] = useState(initial);
  const [how, setHow] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [noted, setNoted] = useState({}); // told outside the app just now, by what and whom
  useEffect(() => { setBody(initial); }, [scope, initial]);
  useEffect(() => { setHow(start()); setError(''); }, [scope]);

  const flip = (id, k) => setHow({ ...how, [id]: { ...how[id], [k]: !how[id]?.[k] } });
  const to = people.filter((p) => how[p.id]?.text || how[p.id]?.email).map((p) => ({ id: p.id, text: !!how[p.id].text, email: !!how[p.id].email }));
  const can = people.filter((p) => !told(p) && (best(p).text || best(p).email));
  const send = async () => {
    if (!confirm(`Send this to ${to.length} ${to.length === 1 ? 'person' : 'people'}?`)) return;
    setBusy(true); setError('');
    try { setResult(await post(to, body)); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  // No email on the server: it opens in their own mail, ready to send, and is written down as told.
  // The same for somebody who can only be called.
  const jot = (p, way) => post([{ id: p.id, [way]: true }], body)
    .then((r) => (r.told ? setNoted((n) => ({ ...n, [`${scope}:${p.id}`]: new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) })) : setError(r.people[0].problems.join('. '))))
    .catch((e) => setError(e.message));

  if (result) return (
    <div className="space-y-2 text-sm">
      <p className={result.told ? 'text-ok' : 'text-bad'}>{result.told ? `Sent to ${result.told} ${result.told === 1 ? 'person' : 'people'}.` : 'Nobody was told.'}</p>
      {result.people.filter((p) => p.problems.length).map((p) => <p key={p.id} className="text-xs text-bad">{p.name}: {p.problems.join('. ')}.</p>)}
      <button type="button" onClick={onDone} className={QUIET}><Check size={13} /> Done</button>
    </div>
  );
  const way = (p, k, Ico, label, why) => (
    <button type="button" role="checkbox" aria-checked={!!how[p.id]?.[k]} aria-label={`${label} ${p.full_name}`} disabled={!!why} title={why || ''} onClick={() => flip(p.id, k)}
      className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition disabled:opacity-40 ${how[p.id]?.[k] ? 'border-p1/60 bg-p1/20 text-txt' : 'border-stroke text-mute hover:bg-white/5'}`}>
      {how[p.id]?.[k] ? <Check size={13} /> : <Ico size={13} />} {label}
    </button>
  );
  return (
    <div className="space-y-3">
      {children}
      {!ways.texts_live && <p className="text-xs text-warn">Texts are not switched on yet, so use email for now.</p>}
      {all && can.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setHow(Object.fromEntries(can.map((p) => [p.id, best(p)])))} className={QUIET}><Check size={13} /> Choose all {can.length} who can get it</button>
          {to.length > 0 && <button type="button" onClick={() => setHow({})} className={QUIET}>Clear all</button>}
        </div>
      )}
      <ul className="max-h-96 divide-y divide-stroke/60 overflow-y-auto rounded-xl border border-stroke">
        {people.map((p) => {
          const noText = p.no_text || (ways.texts_live ? null : 'Texts are not switched on yet');
          const why = [p.no_text, p.no_email, noText && p.no_email && p.phone && `call ${usPhone(p.phone)}`].filter(Boolean).join(' · ');
          const done = noted[`${scope}:${p.id}`] || told(p);
          const extra = note?.(p);
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate">{name(p)}</span>
                <span className="block text-xs text-mute">{done ? `Already told ${done}` : why || 'Not told yet'}</span>
                {extra && <span className="block text-xs text-warn">{extra}</span>}
              </span>
              <span className="flex shrink-0 gap-2">
                {noText && p.no_email && p.phone && !done && <button type="button" onClick={() => jot(p, 'call')} aria-label={`I called ${p.full_name}`} className={QUIET}><Phone size={13} /> I called</button>}
                {way(p, 'text', MessageSquareText, 'Text', noText)}
                {ways.email_ready || p.no_email ? way(p, 'email', Mail, 'Email', p.no_email)
                  : <a href={`mailto:${p.email}?subject=${encodeURIComponent(subject(p))}&body=${encodeURIComponent(fill(p, body) + (foot?.(p) || ''))}`} onClick={() => jot(p, 'self')} className={QUIET}><Mail size={13} /> Open email</a>}
              </span>
            </li>
          );
        })}
      </ul>
      <label className="block"><span className="mb-1 block text-xs text-txt/80">The message</span>
        <TalkBox value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={1000} className={`${FIELD} resize-none text-sm`} />
      </label>
      <p className="text-xs text-mute">{hint} Texts wait out the quiet hours at night.{ways.email_from && ` Emails come from ${ways.email_from}.`}</p>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={Object.keys(noted).length ? onDone : onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">{Object.keys(noted).length ? 'Close' : 'Cancel'}</button>
        <button type="button" onClick={send} disabled={busy || !to.length} className={PRIMARY}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {to.length ? `Send to ${to.length}` : 'Send'}</button>
      </div>
    </div>
  );
}
