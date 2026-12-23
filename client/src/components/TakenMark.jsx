import { useState } from 'react';
import { AlertTriangle, Check, Loader2, Sparkles } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { can } from '../lib/modules';
import { usDate as fmt } from '../lib/usFormat';

// An Airbnb unit still marked taken by hand after its lease ended or its tenant left (server/airbnb.js heldOf). Nobody
// remembers to clear that on another screen, and until then every night stays closed: so it is asked about right here.

const GO = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const QUIET = 'flex items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';

export default function TakenMark({ taken, onDone }) {
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  if (!taken || !can('airbnb') || !canDo('add')) return null;
  const go = async (what, path, body) => {
    setBusy(what); setError('');
    try {
      const r = await api.post(`/leasing/airbnb/units/${taken.unit_id}/${path}`, body);
      setSaid(what === 'keep' ? 'Kept as taken. You will be asked again in two weeks.' : r.lease ? `The mark is cleared. A lease still has the unit until ${fmt(r.lease)}, so its nights stay taken.`
        : what === 'clean' && !r.making ? 'The mark is cleared and its nights are open.' : 'The mark is cleared. Its nights open when the unit is marked clean.');
      onDone?.();
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  if (said) return <p className="flex items-center gap-2 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3 text-sm"><Check size={15} className="shrink-0 text-ok" /> {said}</p>;
  return (
    <div className="space-y-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
      <p className="flex items-start gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" /><span>{taken.since ? `Unit ${taken.unit_no} is still marked taken on the Airbnb page, since ${fmt(taken.since)}. Every night stays closed until the mark is cleared.` : `Unit ${taken.unit_no} is still marked taken on the Airbnb page. Every night stays closed until the mark is cleared.`}</span></p>
      {error && <p className="text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy} onClick={() => go('clean', 'back', { clean: true })} className={GO}>{busy === 'clean' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} It is empty and clean: open it</button>
        <button type="button" disabled={!!busy} onClick={() => go('dirty', 'back', { clean: false })} className={QUIET}>{busy === 'dirty' ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} It is empty: clean it first</button>
        <button type="button" disabled={!!busy} onClick={() => go('keep', 'still')} className={QUIET}>Somebody still has it</button>
      </div>
    </div>
  );
}
