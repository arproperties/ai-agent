import { useEffect, useState } from 'react';
import { Plus, Pencil, X } from 'lucide-react';
import { api } from '../lib/api';
import { currency } from '../lib/region';
import LeaseAmounts from './LeaseAmounts';
import PhoneField from './PhoneField';

// What the lease's contract (the staff's lease package, server/leaseContract.js) says of this lease
// besides its rent and dates: its late fees, the admin fee, and any animal. The late fees and the
// animals are kept on the lease (contract_terms); the admin fee and the animal's fee, rent and deposit
// are its charge lines, so they are billed as the contract says. A new lease starts from the usual
// amounts ("Lease defaults"), which staff can change for everyone here (Francis, 2026-12-12).

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const GHOST = 'flex items-center gap-1.5 rounded-full border border-stroke/70 px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt';
const PET_FIELDS = [
  ['type', 'Type (dog, cat…) and sex'], ['breed', 'Breed'], ['color', 'Color and markings'], ['weight', 'Weight now / full grown'],
  ['age', 'Age'], ['name', 'Name'], ['fixed', 'Spayed or neutered (Y/N)'], ['license', 'City license or tag no.'],
  ['rabies', 'Rabies vaccination / expires'], ['vet', 'Veterinarian name and phone'],
];

const pet = (f) => /\b(pet|animal)/i.test(f.label);
// Each of the lease's own charges the contract fills in, found among its charge lines by name.
const LINES = {
  admin: [(f) => !f.repeats && /admin/i.test(f.label), { label: 'Administration Fee' }],
  security: [(f) => !f.repeats && /^security deposit$/i.test(f.label), { label: 'Security deposit' }],
  fee: [(f) => !f.repeats && pet(f) && !/deposit/i.test(f.label), { label: 'Pet Fee' }],
  rent: [(f) => f.repeats && pet(f), { label: 'Pet Rent', repeats: true }],
  deposit: [(f) => !f.repeats && pet(f) && /deposit/i.test(f.label), { label: 'Pet Deposit' }],
};
const lineOf = (fees, k) => fees.find(LINES[k][0]);
const num = (x) => Number(x) || 0;
const cents = (x) => String(Math.round(x * 100) / 100);

/** The charge line for `k` set to `amount`: added, changed, or taken off at 0 (a line a confirmed lease already has stays). */
function putLine(fees, k, amount, from) {
  const i = fees.findIndex(LINES[k][0]);
  if (!(amount > 0)) return i < 0 || fees[i].was ? fees : fees.filter((_, j) => j !== i);
  if (i < 0) return [...fees, { ...LINES[k][1], amount: cents(amount), ...(LINES[k][1].repeats ? { from: from || '' } : {}) }];
  return fees.map((f, j) => (j === i ? { ...f, amount: cents(amount) } : f));
}

export default function LeaseContractTerms({ v, setV, isNew, buildingId, onError }) {
  const [usual, setUsual] = useState(null); // { values, fields, may, place }: the amounts a lease in this building starts from
  const defaults = usual?.values;
  const [open, setOpen] = useState(false); // the usual amounts, being edited
  const terms = v.contract_terms || {};
  const pets = terms.pets || [];
  const setTerms = (patch) => setV((now) => ({ ...now, contract_terms: { ...(now.contract_terms || {}), ...patch } }));
  const setFees = (fn) => setV((now) => ({ ...now, fees: fn(now.fees) }));

  useEffect(() => {
    if (!buildingId) return undefined;
    let on = true;
    api.get(`/leasing/lease-defaults?building_id=${buildingId}`).then((r) => on && setUsual(r)).catch((e) => on && onError(e.message));
    return () => { on = false; };
  }, [buildingId]);
  // A new lease starts from the usual late fees and admin fee, once. Moved to a unit of another property before anybody
  // changed them, it starts from that one's.
  useEffect(() => {
    if (!isNew || !defaults) return;
    setV((now) => {
      const [t, was, admin, held] = [now.contract_terms, now.started_from, lineOf(now.fees, 'admin'), lineOf(now.fees, 'security')];
      const next = { late_initial: defaults.late_initial ?? '', late_daily: defaults.late_daily ?? '', admin: num(defaults.admin_fee), security: num(defaults.security_deposit) };
      const asGiven = was && t && ['late_initial', 'late_daily'].every((k) => String(t[k] ?? '') === String(was[k]));
      if (t && !asGiven) return now;
      const keep = was ? num(admin?.amount) !== was.admin : !!admin;
      const paid = was ? num(held?.amount) !== was.security : !!held;
      const fees = paid ? now.fees : putLine(now.fees, 'security', next.security);
      return { ...now, started_from: next, contract_terms: { ...t, late_initial: next.late_initial, late_daily: next.late_daily }, fees: keep ? fees : putLine(fees, 'admin', next.admin) };
    });
  }, [defaults]);

  // The animal amounts are per animal on the contract; the charge lines hold them for every animal.
  const per = (k) => { const l = lineOf(v.fees, k); return l && pets.length ? cents(num(l.amount) / pets.length) : ''; };
  const [each, setEach] = useState(null);
  const shown = each || { fee: per('fee'), rent: per('rent'), deposit: per('deposit') };
  const bill = (amounts, count) => setFees((fees) => ['fee', 'rent', 'deposit'].reduce((f, k) => putLine(f, k, num(amounts[k]) * count, v.start_date), fees));
  const setEachOne = (k, value) => { const next = { ...shown, [k]: value }; setEach(next); bill(next, pets.length); };
  const setPets = (list) => {
    setTerms({ pets: list });
    // Ticked for the first time: the usual amounts; after that, as typed, for however many animals there are now.
    const amounts = pets.length ? shown : { fee: defaults?.pet_fee ?? '', rent: defaults?.pet_rent ?? '', deposit: defaults?.pet_deposit ?? '' };
    setEach(list.length ? amounts : null);
    bill(amounts, list.length);
  };
  const setPet = (i, k, value) => setTerms({ pets: pets.map((p, j) => (j === i ? { ...p, [k]: value } : p)) });
  const care = terms.caretaker || {};

  const admin = lineOf(v.fees, 'admin');
  return (
    <div className="sm:col-span-2 space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-xs text-txt/80">Administration fee ({currency()}) · one-time charge</span>
          <input type="number" min="0" step="any" value={admin?.amount ?? ''} onChange={(e) => setFees((fees) => putLine(fees, 'admin', num(e.target.value)))} className={FIELD} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-txt/80">Initial late fee ({currency()})</span>
          <input type="number" min="0" step="any" value={terms.late_initial ?? ''} onChange={(e) => setTerms({ late_initial: e.target.value })} disabled={v.no_late_fees} className={`${FIELD} disabled:opacity-50`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-txt/80">Daily late fee ({currency()}) · up to 7 days</span>
          <input type="number" min="0" step="any" value={terms.late_daily ?? ''} onChange={(e) => setTerms({ late_daily: e.target.value })} disabled={v.no_late_fees} className={`${FIELD} disabled:opacity-50`} />
        </label>
      </div>
      <p className="text-xs text-mute">Rent is late after the 3rd. Late fees are never more than 10% of the month’s rent in all. {v.no_late_fees ? 'This lease is ticked “Don’t charge late fees”.' : 'Empty: the company’s late fee rule applies.'}</p>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={pets.length > 0} onChange={(e) => setPets(e.target.checked ? [{}] : [])} className="size-4 accent-p1" />
        Has a pet · adds the Animal Addendum to the contract
      </label>
      {pets.length > 0 && (
        <div className="space-y-4 rounded-2xl border border-stroke p-3">
          <div className="grid gap-3 sm:grid-cols-3">
            {[['fee', 'Animal fee, per animal · once'], ['rent', 'Animal rent a month, per animal'], ['deposit', 'Animal deposit, per animal']].map(([k, name]) => (
              <label key={k} className="block">
                <span className="mb-1 block text-xs text-txt/80">{name} ({currency()})</span>
                <input type="number" min="0" step="any" value={shown[k]} onChange={(e) => setEachOne(k, e.target.value)} className={FIELD} />
              </label>
            ))}
          </div>
          <p className="text-xs text-mute">Billed as charges of this lease (Pet Fee, Pet Rent, Pet Deposit), for {pets.length === 1 ? 'one animal' : 'both animals'}.</p>
          {pets.map((p, i) => (
            <div key={i}>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-medium uppercase tracking-widest text-mute">Animal {i + 1}</p>
                <button type="button" onClick={() => setPets(pets.filter((_, j) => j !== i))} aria-label={`Remove animal ${i + 1}`}
                  className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><X size={15} /></button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {PET_FIELDS.map(([k, name]) => (
                  <label key={k} className="block">
                    <span className="mb-1 block text-xs text-txt/80">{name}</span>
                    <input value={p[k] || ''} onChange={(e) => setPet(i, k, e.target.value)} className={FIELD} />
                  </label>
                ))}
              </div>
            </div>
          ))}
          {pets.length < 2 && <button type="button" onClick={() => setPets([...pets, {}])} className={GHOST}><Plus size={13} /> Add a second animal</button>}
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block"><span className="mb-1 block text-xs text-txt/80">Caretaker when away</span>
              <input value={care.name || ''} onChange={(e) => setTerms({ caretaker: { ...care, name: e.target.value } })} className={FIELD} /></label>
            <label className="block"><span className="mb-1 block text-xs text-txt/80">Caretaker phone</span>
              <PhoneField value={care.phone || ''} onChange={(e) => setTerms({ caretaker: { ...care, phone: e.target.value } })} className={FIELD} /></label>
            <label className="block"><span className="mb-1 block text-xs text-txt/80">Caretaker address</span>
              <input value={care.address || ''} onChange={(e) => setTerms({ caretaker: { ...care, address: e.target.value } })} className={FIELD} /></label>
          </div>
        </div>
      )}

      {usual?.may && <button type="button" onClick={() => setOpen(!open)} className={GHOST}><Pencil size={13} /> {open ? 'Hide the usual amounts' : `Edit the usual amounts for every lease${usual.place ? ` at ${usual.place.name}` : ''}`}</button>}
      {open && usual?.may && <LeaseAmounts key={usual.place?.id} {...usual} place={usual.place?.name} path={usual.place ? `/properties/sites/${usual.place.id}/lease` : '/leasing/lease-defaults'} onSaved={(r) => setUsual({ ...usual, values: r.values })} />}
    </div>
  );
}
