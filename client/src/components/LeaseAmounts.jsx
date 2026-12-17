import { useState } from 'react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { currency } from '../lib/region';

// The usual amounts and the office's details every new lease's contract starts from (server/leaseTerms.js).
// Saving changes leases made after it, not those already made. `path` is where they are saved: one property's,
// or the usual ones for all of them. `own` names the ones a property has of its own.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';

export default function LeaseAmounts({ values, fields, own, path, place, onSaved }) {
  const fill = (from) => Object.fromEntries(fields.map((f) => [f.key, from[f.key] ?? '']));
  const [v, setV] = useState(() => fill(values));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const may = canDo('edit');
  const send = async (body, said) => {
    setBusy(true); setError(''); setNote('');
    try { const r = await api.put(path, body); setV(fill(r.values)); onSaved(r); setNote(said); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const usual = () => confirm(`Use the usual amounts for ${place} again?\n\nIts owner name and office details stay.`) && send({ usual: true }, 'Back to the usual amounts.');
  return (
    <div className="rounded-2xl border border-stroke p-4">
      <p className="mb-3 text-xs text-mute">The amounts and office details printed on every new lease’s contract{place ? ` at ${place}` : ''}. A change here is for leases made after it; each lease can still be changed on its own. Empty: left blank on the contract.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs text-txt/80">{f.name}{f.kind === 'money' ? ` (${currency()})` : ''}</span>
            <input type={f.kind === 'text' ? 'text' : 'number'} min="0" step="any" value={v[f.key]} disabled={!may}
              onChange={(e) => { setNote(''); setV({ ...v, [f.key]: e.target.value }); }} className={`${FIELD} disabled:opacity-60`} />
          </label>
        ))}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {may && <button type="button" onClick={() => send(v, 'Saved. New leases start from these.')} disabled={busy} className="rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>}
        {may && own?.length > 0 && <button type="button" disabled={busy} onClick={usual} className="rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60">Back to the usual amounts</button>}
        {note && <span className="text-xs text-mute">{note}</span>}
      </div>
    </div>
  );
}
