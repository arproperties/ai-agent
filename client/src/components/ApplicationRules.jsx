import { useState } from 'react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { INCOME_TIMES } from '../../../server/screeningResult.js';

// What applicants see before they sign: whether the form is open, whose it is, the fees and the approval rules.
// The usual ones for every property (Applications, Settings) and a property's own (its page in Properties) are the
// same screen: `path` is where they are saved, `place` the property's name.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke p-4';
const Field = ({ label, children }) => <label className="block"><span className="mb-1 block text-xs text-txt/80">{label}</span>{children}</label>;

export default function ApplicationRules({ v, setV, path, place, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const set = (k) => (e) => { setNote(''); setV({ ...v, [k]: e.target.value }); };
  const send = async (body, said) => {
    setBusy(true); setError(''); setNote('');
    try { setV(await api.put(path, body)); setNote(said); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const save = (open) => send({ owner: v.owner, application_fee: v.application_fee, application_fee_couple: v.application_fee_couple, application_deposit: v.application_deposit, returned_fee: v.returned_fee, income_times: v.income_times, criteria: v.criteria, open }, 'Saved.');
  const may = canDo('edit');
  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-wrap items-center gap-3`}>
        <div className="min-w-0 flex-1 basis-48">
          <p className="font-medium">{place ? `People ${v.open ? 'can' : 'cannot'} apply for ${place} online` : `The application page is ${v.open ? 'open' : 'closed'}`}</p>
          <p className="text-xs text-mute">{v.open ? (place ? 'It shows under its city on the application page.' : 'Anyone with the link can apply.') : 'Check the fees and the approval rules, then open it.'}</p>
        </div>
        {may && <button type="button" disabled={busy} onClick={() => save(!v.open)} className={v.open ? PLAIN : PRIMARY}>{v.open ? 'Close it' : 'Save and open'}</button>}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {children}
      <div className={`${CARD} space-y-3`}>
        <p className="text-xs text-mute">Applicants see these before they sign.</p>
        <Field label="Owner (legal name) · also printed on new leases"><input value={v.owner ?? ''} onChange={set('owner')} maxLength={200} className={FIELD} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {[['application_fee', 'Application fee, one person ($)'], ['application_fee_couple', 'Application fee, a couple together ($) · empty: the same for each'], ['application_deposit', 'Application deposit ($)'], ['returned_fee', 'Returned payment charge ($)']].map(([k, l]) => (
            <Field key={k} label={l}><input inputMode="decimal" value={v[k] ?? ''} onChange={set(k)} className={FIELD} /></Field>
          ))}
        </div>
        <Field label={`Show income in green from how many times the rent (only staff see this; ${INCOME_TIMES} if left empty)`}><input inputMode="decimal" value={v.income_times ?? ''} onChange={set('income_times')} className={FIELD} /></Field>
        <Field label="Approval rules (tenant selection criteria)"><textarea rows={place ? 10 : 16} value={v.criteria ?? ''} onChange={set('criteria')} className={FIELD} /></Field>
        {may && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy} onClick={() => save(v.open)} className={PRIMARY}>Save</button>
            {place && v.own?.length > 0 && <button type="button" disabled={busy} onClick={() => confirm(`Use the usual fees and rules for ${place} again?`) && send({ usual: true }, 'Back to the usual.')} className={PLAIN}>Back to the usual</button>}
            {note && <span className="text-xs text-mute">{note}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
