import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import Select from './Select';
import TellPeople from './TellPeople';

// Writing to prospects (server/prospectTexts.js): still interested, reserve a tour, a unit that is
// open or on a discount, a reminder of the tour they booked, or staff's own words, to one of them
// or to many. Their answers land in Text messages and show on their card.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const on = (ms) => new Date(ms).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
const AGAIN = 7 * 86400_000; // asked the same thing within a week: not ticked again

/** ids: the prospects it is for. one: opened from a card, for that person alone. */
export default function ProspectTexts({ ids, one = false, onDone, onCancel }) {
  const [d, setD] = useState(null);
  const [kind, setKind] = useState('interested');
  const [unitId, setUnitId] = useState('');
  const [deal, setDeal] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/leasing/prospects/texts').then((x) => {
      setD(x);
      if (one && x.people.find((p) => p.id === ids[0])?.tour_at) setKind('reminder'); // a tour is booked: that is what they are told about
    }).catch((e) => setError(e.message));
  }, []);
  if (!d) return error ? <p role="alert" className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="mx-auto my-4 animate-spin text-mute" />;

  const k = d.kinds.find((x) => x.key === kind);
  const unit = kind === 'offer' ? d.units.find((u) => String(u.id) === unitId) : null;
  const special = deal.trim().replace(/[.!]+$/, '');
  // What is the same for everybody is put in at once, so staff read it as it goes; each person's own words stay in braces.
  const names = new Set(d.people.filter((p) => ids.includes(p.id)).map((p) => p.company)); // people of two properties: each gets their own's name
  const shared = { ...(names.size === 1 ? { company: [...names][0] } : {}), link: d.link, open: unit ? unit.says : d.any, deal: special ? `Special: ${special}.` : '' };
  const start = k.body.replace(/\{(\w+)\}/g, (all, w) => shared[w] ?? all).replace(/ {2,}/g, ' ');
  const picked = d.people.filter((p) => ids.includes(p.id));
  const people = (kind === 'reminder' ? picked.filter((p) => p.tour_at) : picked).map((p) => ({ ...p, no_text: p.no_text[kind] }));
  const fill = (p, words) => {
    const own = { ...shared, company: p.company, first: p.full_name.trim().split(/\s+/)[0], name: p.full_name, place: p.place[kind], when: p.when, unit: p.unit_no, building: p.building };
    return words.replace(/\{(\w+)\}/g, (all, w) => own[w] ?? '');
  };
  const chips = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="What to send">
      {d.kinds.map((x) => (
        <button key={x.key} type="button" aria-pressed={kind === x.key} onClick={() => setKind(x.key)}
          className={`rounded-full border px-3 py-1.5 text-xs transition ${kind === x.key ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:bg-white/5 hover:text-txt'}`}>{x.label}</button>
      ))}
    </div>
  );
  if (!people.length) return (
    <div className="space-y-3">
      {chips}
      <p className="text-sm text-mute">{kind === 'reminder' ? `${one ? 'They have no tour booked' : 'Nobody here has a tour booked'}. Edit the prospect and put in the tour day and time first.` : 'Nobody here can be written to: they are leased or lost.'}</p>
      <button type="button" onClick={onCancel} className="ml-auto block rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Close</button>
    </div>
  );
  return (
    <TellPeople key={ids.join()} people={people} ways={d} scope={kind} initial={one ? fill(people[0], start) : start} fill={fill} subject={(p) => fill(p, k.subject)} foot={(p) => p.foot}
      told={(p) => (p.asked_what === kind && p.asked_at && Date.now() - p.asked_at < AGAIN ? on(p.asked_at) : null)} tick={() => one} all={!one}
      note={(p) => (kind === 'reminder' ? `Tour ${p.when}` : ['interested', 'tour'].includes(kind) ? p.unit_note : null)}
      post={(to, body) => api.post('/leasing/prospects/texts', { kind, to, body, subject: k.subject, unit_id: unit?.id })}
      hint={`${one ? '' : `{first} becomes their first name${k.body.includes('{place}') ? ', {place} the unit or building they want' : ''}${kind === 'reminder' ? ', {when} the tour day and time' : ''}. `}${k.needs === 'offers' ? d.offer_hours : ''}`}
      onDone={onDone} onCancel={onCancel}>
      {chips}
      {kind === 'offer' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Open unit</span>
            <Select value={unitId} onChange={(e) => setUnitId(e.target.value)} placeholder="No certain unit" className={FIELD} options={[['', 'No certain unit'], ...d.units.map((u) => [String(u.id), u.label])]} />
          </label>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Discount or special (optional)</span>
            <input value={deal} onChange={(e) => setDeal(e.target.value)} maxLength={150} placeholder="For example: $200 off the first month" className={FIELD} />
          </label>
          {unit?.draft && <p className="text-xs text-warn sm:col-span-2">A lease for this unit has already been started.</p>}
        </div>
      )}
    </TellPeople>
  );
}
