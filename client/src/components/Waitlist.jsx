import { useEffect, useState } from 'react';
import { Check, FileSignature, ListOrdered, Loader2, Mail, MessageSquareText, Pencil, Phone, Plus, Send, UserMinus } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { usDate as fmt, usPhone } from '../lib/usFormat';
import Select from './Select';

// The waitlist (server/waitlist.js): prospects waiting for a unit that is taken, a card for each
// unit in the order they joined. Once the unit opens, Tell them writes the message, staff say who
// gets it by text or email, and press Send. Nothing goes by itself.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const QUIET = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt disabled:opacity-50';
const TOOL = 'grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt';
const on = (ms) => new Date(ms).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
const TOLD_FOR = 30 * 86400_000; // as the server counts it: after that it is a new opening
const told = (p, unitId) => p.told_unit_id === unitId && p.told_at && Date.now() - p.told_at < TOLD_FOR;

const STATE = { free: 'bg-ok/15 text-ok', soon: 'bg-p1/15 text-p1', held: 'bg-warn/15 text-warn', let: 'bg-white/5 text-mute', blocked: 'bg-white/5 text-mute' };
function stateText(l) {
  if (!l.unit_id) {
    const free = l.units.filter((u) => u.state === 'free').length;
    return free ? `${free} available now` : l.units.length ? 'One opens soon' : 'Nothing open';
  }
  return { free: 'Available now', soon: `Opens ${fmt(l.from)}`, held: 'Lease ended, move-out not inspected yet', let: l.until ? `Taken until ${fmt(l.until)}` : 'Taken', blocked: 'Not for rent' }[l.state];
}

/** Who gets it, how, and the words. */
function Tell({ line, list, onDone, onCancel }) {
  const [unitId, setUnitId] = useState(line.units[0].id);
  const unit = line.units.find((u) => u.id === unitId);
  const [body, setBody] = useState(unit.message);
  // A text when texts are on and they agreed, else an email; whoever was already told is left unticked.
  const start = (id) => Object.fromEntries(line.people.map((p) => {
    const text = list.texts_live && !p.no_text;
    return [p.id, told(p, id) ? {} : { text, email: !text && list.email_ready && !p.no_email }];
  }));
  const [how, setHow] = useState(() => start(unitId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const pick = (id) => { setUnitId(id); setBody(line.units.find((u) => u.id === id).message); setHow(start(id)); };
  const flip = (id, k) => setHow({ ...how, [id]: { ...how[id], [k]: !how[id]?.[k] } });
  const to = line.people.filter((p) => how[p.id]?.text || how[p.id]?.email).map((p) => ({ id: p.id, text: !!how[p.id].text, email: !!how[p.id].email }));
  const mine = (p) => body.replace(/\{first\}/g, p.full_name.trim().split(/\s+/)[0]).replace(/\{name\}/g, p.full_name);
  const send = async () => {
    if (!confirm(`Send this to ${to.length} ${to.length === 1 ? 'person' : 'people'}?`)) return;
    setBusy(true); setError('');
    try { setResult(await api.post('/leasing/prospects/waitlist/tell', { unit_id: unitId, to, body })); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  // No email on the server: it opens in their own mail, ready to send, and is written down as told.
  // The same for somebody who can only be called.
  const [noted, setNoted] = useState({}); // told outside the app just now, by unit and person
  const note = (p, way) => api.post('/leasing/prospects/waitlist/tell', { unit_id: unitId, to: [{ id: p.id, [way]: true }], body })
    .then((r) => (r.told ? setNoted((n) => ({ ...n, [`${unitId}:${p.id}`]: true })) : setError(r.people[0].problems.join('. '))))
    .catch((e) => setError(e.message));
  const isTold = (p) => noted[`${unitId}:${p.id}`] || told(p, unitId);

  if (result) return (
    <div className="space-y-2 border-t border-stroke px-4 py-4 text-sm">
      <p className={result.told ? 'text-ok' : 'text-bad'}>{result.told ? `Told ${result.told} ${result.told === 1 ? 'person' : 'people'}.` : 'Nobody was told.'}</p>
      {result.people.filter((p) => p.problems.length).map((p) => <p key={p.id} className="text-xs text-bad">{p.name}: {p.problems.join('. ')}.</p>)}
      <button onClick={onDone} className={QUIET}><Check size={13} /> Done</button>
    </div>
  );
  const way = (p, k, Ico, label, why) => (
    <button type="button" role="checkbox" aria-checked={!!how[p.id]?.[k]} aria-label={`${label} ${p.full_name}`} disabled={!!why} title={why || ''} onClick={() => flip(p.id, k)}
      className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition disabled:opacity-40 ${how[p.id]?.[k] ? 'border-p1/60 bg-p1/20 text-txt' : 'border-stroke text-mute hover:bg-white/5'}`}>
      {how[p.id]?.[k] ? <Check size={13} /> : <Ico size={13} />} {label}
    </button>
  );
  return (
    <div className="space-y-3 border-t border-stroke px-4 py-4">
      {line.units.length > 1 && (
        <label className="block"><span className="mb-1 block text-xs text-txt/80">Which unit</span>
          <Select value={String(unitId)} onChange={(e) => pick(Number(e.target.value))} className={FIELD}
            options={line.units.map((u) => [String(u.id), `Unit ${u.unit_no}${u.type ? ` · ${u.type}` : ''} · ${u.state === 'free' ? 'available now' : `opens ${fmt(u.from)}`}`])} />
        </label>
      )}
      {unit.draft && <p className="text-xs text-warn">A lease for this unit has already been started.</p>}
      {!list.texts_live && <p className="text-xs text-warn">Texts are not switched on yet, so use email for now.</p>}
      <ul className="divide-y divide-stroke/60 rounded-xl border border-stroke">
        {line.people.map((p) => {
          const noText = p.no_text || (list.texts_live ? null : 'Texts are not switched on yet');
          const why = [p.no_text, p.no_email, noText && p.no_email && p.phone && `call ${usPhone(p.phone)}`].filter(Boolean).join(' · ');
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate">{p.place}. {p.full_name}</span>
                <span className="block text-xs text-mute">{isTold(p) ? `Already told ${on(told(p, unitId) ? p.told_at : Date.now())}` : why || 'Not told yet'}</span>
              </span>
              <span className="flex shrink-0 gap-2">
                {noText && p.no_email && p.phone && !isTold(p) && <button type="button" onClick={() => note(p, 'call')} aria-label={`I called ${p.full_name}`} className={QUIET}><Phone size={13} /> I called</button>}
                {way(p, 'text', MessageSquareText, 'Text', noText)}
                {list.email_ready || p.no_email ? way(p, 'email', Mail, 'Email', p.no_email)
                  : <a href={`mailto:${p.email}?subject=${encodeURIComponent(`Unit ${unit.unit_no} at ${line.building} is available`)}&body=${encodeURIComponent(mine(p))}`} onClick={() => note(p, 'self')} className={QUIET}><Mail size={13} /> Open email</a>}
              </span>
            </li>
          );
        })}
      </ul>
      <label className="block"><span className="mb-1 block text-xs text-txt/80">The message</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={1000} className={`${FIELD} resize-none text-sm`} />
      </label>
      <p className="text-xs text-mute">{'{first}'} becomes each person&apos;s first name. Texts wait out the quiet hours at night.{list.email_from && ` Emails come from ${list.email_from}.`}</p>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={Object.keys(noted).length ? onDone : onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">{Object.keys(noted).length ? 'Close' : 'Cancel'}</button>
        <button type="button" onClick={send} disabled={busy || !to.length} className={PRIMARY}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {to.length ? `Send to ${to.length}` : 'Send'}</button>
      </div>
    </div>
  );
}

/** form(start, done, cancel): the prospect form, as Prospects.jsx has it. */
export default function Waitlist({ form, canLease, onLease, onCount }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [telling, setTelling] = useState(null); // the card being told
  const load = () => api.get('/leasing/prospects/waitlist').then((x) => { setD(x); onCount?.(x.count); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const done = () => { setAdding(false); setEditing(null); setTelling(null); load(); };
  const off = async (p) => {
    if (!confirm(`Take ${p.full_name} off the waitlist? They stay in Prospects.`)) return;
    try { await api.put(`/leasing/prospects/${p.id}`, { waitlist: false }); load(); } catch (e) { setError(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-64 text-sm text-mute">People waiting for a unit that is taken, first come first served. When it opens, press Tell them.</p>
        {canDo('add') && !adding && <button onClick={() => setAdding(true)} className={PRIMARY}><Plus size={16} /> Add to waitlist</button>}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {adding && <div className="grid">{form({ waitlist: true }, done, () => setAdding(false))}</div>}
      {!d ? (!error && <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />)
        : !d.lines.length ? (!adding && <p className="py-3 text-sm text-mute">Nobody is waiting yet. Add the people who want a unit that is taken.</p>)
          : (
            <div className="grid items-start gap-4 xl:grid-cols-2">
              {d.lines.map((l) => (
                <div key={l.key} className={`rounded-2xl border ${l.state === 'free' ? 'border-ok/50' : 'border-stroke'}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                    <ListOrdered size={17} className="shrink-0 text-mute" />
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="truncate font-medium">{l.unit_id ? `Unit ${l.unit_no}` : l.building_id ? 'Any unit' : 'No building chosen'}</p>
                      <p className="truncate text-xs text-mute">{[l.building, `${l.people.length} waiting`].filter(Boolean).join(' · ')}</p>
                    </div>
                    {l.building_id && <span className={`rounded-full px-2 py-0.5 text-[11px] ${STATE[l.state]}`}>{stateText(l)}</span>}
                    {canDo('add') && l.units.length > 0 && telling !== l.key && <button onClick={() => setTelling(l.key)} className={PRIMARY}><Send size={15} /> Tell them</button>}
                  </div>
                  {telling === l.key ? <Tell line={l} list={d} onDone={done} onCancel={() => setTelling(null)} /> : (
                    <ol className="divide-y divide-stroke/60 border-t border-stroke">
                      {l.people.map((p) => (editing === p.id ? <li key={p.id} className="grid p-3">{form(p, done, () => setEditing(null))}</li> : (
                        <li key={p.id} className="flex items-start gap-3 px-4 py-3 text-sm">
                          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/5 text-xs tabular-nums text-mute">{p.place}</span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate">{p.full_name}</p>
                            <p className="truncate text-xs text-mute">{[usPhone(p.phone), p.email].filter(Boolean).join(' · ')}</p>
                            <p className="text-xs text-mute">Since {on(p.waitlist_at)}{p.move_in_date ? ` · wants to move ${fmt(p.move_in_date)}` : ''}{p.phone && p.no_text ? ` · ${p.no_text.toLowerCase()}` : ''}</p>
                            {p.told_at && <p className="text-xs text-ok">Told about Unit {p.told_unit_no || ''} {on(p.told_at)} by {p.told_how}</p>}
                          </div>
                          {canLease && canDo('add') && l.units.some((u) => u.state === 'free') && <button onClick={() => onLease({ ...p, unit_id: p.unit_id || '' })} aria-label={`Make a lease for ${p.full_name}`} title="Make lease" className={TOOL}><FileSignature size={15} /></button>}
                          {canDo('edit') && <button onClick={() => setEditing(p.id)} aria-label={`Edit ${p.full_name}`} title="Edit" className={TOOL}><Pencil size={15} /></button>}
                          {canDo('edit') && <button onClick={() => off(p)} aria-label={`Take ${p.full_name} off the waitlist`} title="Take off the waitlist" className={TOOL}><UserMinus size={15} /></button>}
                        </li>
                      )))}
                    </ol>
                  )}
                </div>
              ))}
            </div>
          )}
    </div>
  );
}
