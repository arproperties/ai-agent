import { useEffect, useState } from 'react';
import { Plus, Pencil, X } from 'lucide-react';
import { api } from '../lib/api';
import { currency, money } from '../lib/region';
import LeaseAmounts from './LeaseAmounts';
import PhoneField from './PhoneField';

// What the lease's contract (the staff's lease paper, server/leaseContract.js) says of this lease besides its
// rent and dates: its late fees, the admin fee, who else is on it, and any animal. The late fees, the people and the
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

/** Who is on the lease besides the tenant. `applied`: a new lease made from an application, which says it. */
function People({ people, applied, setPeople }) {
  const set = (i, patch) => setPeople(people.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm">Who else is on this lease</p>
        <p className="text-xs text-mute">{applied ? 'The people on their application are added by themselves when the lease is saved. You can change them after that.' : 'Printed on the lease as residents or occupants, besides the tenant.'}</p>
      </div>
      {people.map((p, i) => (
        <div key={i} className="grid gap-2 rounded-2xl border border-stroke p-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Full name</span>
            <input value={p.name || ''} onChange={(e) => set(i, { name: e.target.value })} className={FIELD} /></label>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">On the lease as</span>
            <select value={p.signs ? 'signs' : p.minor ? 'minor' : 'adult'} onChange={(e) => set(i, { signs: e.target.value === 'signs', minor: e.target.value === 'minor' })} className={FIELD}>
              <option value="signs">Signs the lease too</option>
              <option value="adult">Lives there, 18 or older</option>
              <option value="minor">Lives there, under 18</option>
            </select></label>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Phone</span>
            <PhoneField value={p.phone || ''} onChange={(e) => set(i, { phone: e.target.value })} className={FIELD} /></label>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Email</span>
            <input type="email" value={p.email || ''} onChange={(e) => set(i, { email: e.target.value })} className={FIELD} /></label>
          <button type="button" onClick={() => setPeople(people.filter((_, j) => j !== i))} className={`${GHOST} w-fit sm:col-span-2`}><X size={13} /> Take off this lease</button>
        </div>
      ))}
      {!applied && <button type="button" onClick={() => setPeople([...people, {}])} className={GHOST}><Plus size={13} /> Add a person</button>}
      {people.some((p) => p.signs) && <p className="text-xs text-mute">Each person who signs gets a link of their own when you send the lease to sign.</p>}
      {people.some((p) => p.name && !p.signs && !p.minor) && <p className="text-xs text-warn">The lease says everyone who is 18 or older must sign it. Choose &quot;Signs the lease too&quot; for them, unless you agreed otherwise in writing.</p>}
    </div>
  );
}

export default function LeaseContractTerms({ v, setV, isNew, draft, applied, buildingId, onError }) {
  const [usual, setUsual] = useState(null); // { values, fields, may, place }: the amounts a lease in this building starts from
  const defaults = usual?.values;
  const [open, setOpen] = useState(false); // the usual amounts, being edited
  const terms = v.contract_terms || {};
  const pets = terms.pets || [];
  // How far the late fees go: as this lease's paper says, or the paper in use for one not signed yet; else 7 days and 10%.
  const limits = terms.late_days ? terms : draft && usual?.paper?.in_use ? usual.paper : null;
  const days = limits?.late_days || 7;
  const printed = usual?.paper; // the form's own rules print the late fees, so another amount here would say two things
  const other = limits && printed && !v.no_late_fees && terms.late_initial !== '' && terms.late_initial != null && (num(terms.late_initial) !== printed.late_initial || num(terms.late_daily) !== printed.late_daily);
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
          <span className="mb-1 block text-xs text-txt/80">Daily late fee ({currency()}) · up to {days} days</span>
          <input type="number" min="0" step="any" value={terms.late_daily ?? ''} onChange={(e) => setTerms({ late_daily: e.target.value })} disabled={v.no_late_fees} className={`${FIELD} disabled:opacity-50`} />
        </label>
      </div>
      <p className="text-xs text-mute">{limits ? `Rent is late after the 3rd. Late fees for one month are never more than ${money(limits.late_cap)} or 10% of its rent, whichever is less.` : 'Rent is late after the 3rd. Late fees are never more than 10% of the month’s rent in all.'} {v.no_late_fees ? 'This lease is ticked “Don’t charge late fees”.' : printed && limits && draft ? `Empty: ${money(printed.late_initial)}, then ${money(printed.late_daily)} a day, as the lease form says.` : 'Empty: the company’s late fee rule applies.'}</p>

      {other && <p className="text-xs text-warn">The rules in the lease form say {money(printed.late_initial)}, then {money(printed.late_daily)} a day. Use the same here, so the lease does not say two different things.</p>}

      <People people={terms.people || []} applied={applied} setPeople={(people) => setTerms({ people })} />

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
