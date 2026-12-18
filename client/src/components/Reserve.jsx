import TalkBox from './TalkBox';
import { useEffect, useState } from 'react';
import { Banknote, CalendarCheck, Loader2, Paperclip, X } from 'lucide-react';
import { api } from '../lib/api';
import { currency, money, region, today } from '../lib/region';
import { usDate as fmt, usPhone } from '../lib/usFormat';
import Select from './Select';
import DateField from './DateField';
import PhoneField from './PhoneField';
import { METHODS, REF } from './BookingPayments';

// Reserving a unit: somebody paid the security deposit and moves in later, and the lease is not
// signed yet. The unit is kept for them from then on. It is a draft lease with its deposit paid
// (reserveUnit in server/leasing.js), so signing, the move-in inspection and confirming go on as usual.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60';
const CARD = 'space-y-4 rounded-3xl border border-stroke p-5 md:p-6';
const CHIP = (on) => `rounded-full border px-3 py-1.5 text-xs ${on ? 'border-transparent bg-p1/20 text-p1' : 'border-stroke/70 text-mute hover:text-txt'}`;

/** The last day of a year that starts on this one. */
const yearFrom = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y + 1, m - 1, d - 1)).toISOString().slice(0, 10); };

const Label = ({ text, need, wide, children }) => (
  <label className={`block ${wide ? 'sm:col-span-2' : ''}`}>
    <span className="mb-1 block text-xs text-txt/80">{text}{need && <span className="text-p2"> *</span>}</span>
    {children}
  </label>
);
const Head = ({ children }) => <h2 className="text-sm font-medium">{children}</h2>;

/**
 * The form. With `booking` it reserves the draft lease that is there, and asks only about the deposit;
 * without, it is for someone new to the unit, begun from `preset` (a vacant unit, a prospect) when there is one.
 */
export default function Reserve({ booking: b, preset, onDone, onCancel }) {
  const [places, setPlaces] = useState(null); // { buildings, units }
  const [tenants, setTenants] = useState([]);
  const [free, setFree] = useState(null); // the units of the building over those dates, free or not
  const [mode, setMode] = useState('new');
  const [tenantId, setTenantId] = useState('');
  const [tenant, setTenant] = useState({ full_name: '', phone: '', email: '', ...preset?.tenant });
  const [v, setV] = useState({
    building_id: preset?.building_id ? String(preset.building_id) : '', unit_id: preset?.unit_id ? String(preset.unit_id) : '',
    start_date: preset?.start_date || '', end_date: preset?.end_date || (preset?.start_date ? yearFrom(preset.start_date) : ''), rent_amount: preset?.rent_amount ? String(preset.rent_amount) : '', notes: '', // the price given to them
    security_deposit: b?.security_deposit || '', paid_amount: b?.security_deposit || '', method: 'transfer', received_on: today(), reference: '',
  });
  const [file, setFile] = useState(null); // the proof of the payment
  const [slip, setSlip] = useState(null); // null, 'reading', or what was read off it
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (f) => (e) => { const x = e.target.value; setV((now) => ({ ...now, [f]: x })); };

  useEffect(() => {
    if (b) return;
    api.get('/properties/places').then((p) => { setPlaces(p); if (p.buildings.length === 1) setV((now) => ({ ...now, building_id: String(p.buildings[0].id) })); }).catch((e) => setError(e.message));
    api.get('/leasing/tenants').then(setTenants).catch(() => {});
  }, []);
  // The usual security deposit of the property, until another one is typed.
  const [usual, setUsual] = useState('');
  useEffect(() => {
    if (b || !v.building_id) return undefined;
    let on = true;
    api.get(`/leasing/lease-defaults?building_id=${v.building_id}`).then(({ values }) => {
      if (!on) return;
      const next = String(values.security_deposit || '');
      setV((now) => (now.security_deposit === usual ? { ...now, security_deposit: next, paid_amount: now.paid_amount === usual ? next : now.paid_amount } : now));
      setUsual(next);
    }).catch(() => {});
    return () => { on = false; };
  }, [v.building_id]);
  const datesOk = v.start_date && v.end_date && v.end_date >= v.start_date;
  useEffect(() => {
    setFree(null);
    if (b || !v.building_id || !datesOk) return undefined;
    let on = true;
    api.get(`/leasing/available?building_id=${v.building_id}&start=${v.start_date}&end=${v.end_date}`).then((r) => on && setFree(r)).catch((e) => on && setError(e.message));
    return () => { on = false; };
  }, [v.building_id, v.start_date, v.end_date]);

  // A move-in day moved keeps the lease a year long, unless the end was set by hand.
  const setStart = (e) => {
    const x = e.target.value;
    setV((now) => ({ ...now, start_date: x, end_date: x && (!now.end_date || now.end_date === (now.start_date && yearFrom(now.start_date))) ? yearFrom(x) : now.end_date }));
  };
  // What was paid is the whole deposit until it is typed otherwise.
  const setDeposit = (e) => {
    const x = e.target.value;
    setV((now) => ({ ...now, security_deposit: x, paid_amount: now.paid_amount === now.security_deposit ? x : now.paid_amount }));
  };
  const choose = async (f) => {
    setFile(f);
    setSlip(f ? 'reading' : null);
    if (!f) return;
    const form = new FormData();
    form.append('file', f);
    const s = await api.upload('/leasing/slips/read', form).catch(() => ({}));
    setSlip(s);
    setV((x) => ({ ...x, ...(s.method ? { method: s.method } : {}), ...(s.received_on ? { received_on: s.received_on } : {}), paid_amount: s.amount || x.paid_amount, reference: s.reference || x.reference }));
  };

  const picked = free?.find((u) => String(u.id) === v.unit_id);
  const open = (free || []).filter((u) => u.reservable);
  const by = picked?.taken_by;
  const taken = picked && !picked.reservable && (picked.blocked ? 'It is blocked: not being let.'
    : by ? `It is ${by.reserved ? 'reserved for' : 'leased by'} ${by.tenant}, ${fmt(by.start_date)} to ${fmt(by.end_date)}.` : picked.airbnb ? 'It is an Airbnb unit. Change it to long-term on the Airbnb page first.' : 'It is taken.');
  const left = Math.round((Number(v.security_deposit) - Number(v.paid_amount)) * 100) / 100;
  const ready = Number(v.security_deposit) > 0 && Number(v.paid_amount) > 0 && left >= 0 && v.received_on && slip !== 'reading'
    && (b || (picked?.reservable && datesOk && Number(v.rent_amount) > 0 && (mode === 'existing' ? tenantId : tenant.full_name.trim() && tenant.phone)));
  const start = b?.start_date || v.start_date;

  const save = async (e) => {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    const paid = { security_deposit: v.security_deposit, paid_amount: v.paid_amount, method: v.method, received_on: v.received_on, reference: v.reference };
    const body = b ? { booking_id: b.id, ...paid } : {
      ...paid, unit_id: v.unit_id, start_date: v.start_date, end_date: v.end_date, rent_amount: v.rent_amount, notes: v.notes,
      // As the lease form starts a new lease: monthly, billed on the 1st, with the usual tax.
      rent_period: 'month', payment_frequency: 'monthly', prorate: 'first', tax_percent: region().tax_percent || '', fees: [],
      ...(preset?.prospect_id ? { prospect_id: preset.prospect_id } : {}), ...(preset?.source ? { source: preset.source } : {}),
      ...(mode === 'existing' ? { tenant_id: tenantId } : { tenant }),
    };
    const form = new FormData();
    form.append('booking', JSON.stringify(body));
    if (file) form.append('file', file);
    try { onDone(await api.upload('/leasing/reservations', form)); } catch (err) { setError(err.message); setBusy(false); }
  };

  return (
    <form onSubmit={save} className="mx-auto max-w-3xl space-y-4">
      <p className="text-sm text-mute">For someone who paid the security deposit and moves in later. The unit is kept for them, so nobody else can be put in it for those dates. The lease can be signed after.</p>

      {b ? (
        <div className={CARD}>
          <div>
            <p className="font-medium">{b.tenant}</p>
            <p className="text-sm text-mute">Unit {b.unit_no}, {b.building} · {fmt(b.start_date)} → {fmt(b.end_date)} · {money(b.rent_amount)} / {b.rent_period}</p>
            <p className="mt-1 text-xs text-mute">To change the dates, the unit or the rent, go back and press Edit on the lease.</p>
          </div>
        </div>
      ) : (
        <>
          <div className={CARD}>
            <Head>Unit and dates</Head>
            <div className="grid gap-3 sm:grid-cols-2">
              <Label text="Move-in date" need><DateField value={v.start_date} min={today()} onChange={setStart} required aria-label="Move-in date" className={FIELD} /></Label>
              <Label text="Lease ends" need><DateField value={v.end_date} min={v.start_date || undefined} onChange={set('end_date')} required aria-label="Lease ends" className={FIELD} /></Label>
              <Label text="Building" need>
                <Select value={v.building_id} onChange={(e) => { const x = e.target.value; setV((now) => ({ ...now, building_id: x, unit_id: '' })); }}
                  placeholder={places ? 'Choose a building' : 'Loading…'} aria-label="Building" className={FIELD} options={(places?.buildings || []).map((x) => [String(x.id), x.name])} />
              </Label>
              <Label text="Unit" need>
                {/* Those free for the dates; one that was chosen and is not free stays in view, with why under it. */}
                <Select value={v.unit_id} onChange={set('unit_id')} disabled={!free} aria-label="Unit" className={FIELD}
                  placeholder={!v.building_id ? 'Pick the building first' : !datesOk ? 'Pick the move-in date first' : !free ? 'Looking…' : open.length ? 'Choose a unit' : 'No unit is free for these dates'}
                  options={(free || places?.units || []).filter((u) => u.reservable || String(u.id) === v.unit_id).map((u) => [String(u.id), [`Unit ${u.unit_no}`, u.type].filter(Boolean).join(' · ')])} />
              </Label>
            </div>
            {taken ? <p className="text-sm text-bad">Unit {picked.unit_no} is not free for these dates. {taken}</p>
              : picked?.living && !picked.free ? <p className="text-sm text-warn">{picked.living.tenant} is still in unit {picked.unit_no}, lease to {fmt(picked.living.end_date)}. You can reserve it now; the lease comes after they leave and the unit is inspected.</p>
              : free && <p className="text-xs text-mute">{open.length} of {free.length} units can be reserved for these dates.</p>}
          </div>

          <div className={CARD}>
            <div className="flex items-center justify-between gap-2">
              <Head>Who it is for</Head>
              {!preset?.prospect_id && (
                <span className="flex rounded-full border border-stroke p-0.5">
                  {[['new', 'New'], ['existing', 'Existing']].map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setMode(k)} aria-pressed={mode === k}
                      className={`rounded-full px-3 py-1 text-xs ${mode === k ? 'bg-p1/20 text-p1' : 'text-mute hover:text-txt'}`}>{l}</button>
                  ))}
                </span>
              )}
            </div>
            {mode === 'existing' ? (
              <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="Choose a tenant…" aria-label="Tenant" className={FIELD}
                options={tenants.map((t) => [t.id, [t.full_name, usPhone(t.phone)].filter(Boolean).join(' · ')])} />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Label text="Full name, as on the ID" need wide><input value={tenant.full_name} onChange={(e) => setTenant({ ...tenant, full_name: e.target.value })} required className={FIELD} /></Label>
                <Label text="Phone" need><PhoneField value={tenant.phone} onChange={(e) => setTenant({ ...tenant, phone: e.target.value })} className={FIELD} /></Label>
                <Label text="Email"><input type="email" value={tenant.email} onChange={(e) => setTenant({ ...tenant, email: e.target.value })} className={FIELD} /></Label>
              </div>
            )}
          </div>
        </>
      )}

      <div className={CARD}>
        <Head>{b ? 'Security deposit' : 'Rent and security deposit'}</Head>
        <div className="grid gap-3 sm:grid-cols-2">
          {!b && <Label text={`Rent a month (${currency()})`} need wide><input type="number" min="0" step="any" value={v.rent_amount} onChange={set('rent_amount')} required className={FIELD} /></Label>}
          <Label text={`Security deposit (${currency()})`} need><input type="number" min="0" step="any" value={v.security_deposit} onChange={setDeposit} required className={FIELD} /></Label>
          <Label text={`Paid now (${currency()})`} need><input type="number" min="0" step="any" value={v.paid_amount} onChange={set('paid_amount')} required className={FIELD} /></Label>
        </div>
        {left > 0 && Number(v.paid_amount) > 0 && <p className="text-sm text-warn">{money(left)} of the deposit is still to pay{start ? `, due on the move-in day, ${fmt(start)}` : ''}.</p>}
        {left < 0 && <p className="text-sm text-bad">What was paid is more than the deposit.</p>}
        <div>
          <span className="mb-1.5 block text-xs text-txt/80">How it was paid</span>
          <div className="flex flex-wrap gap-1.5">
            {METHODS.filter(([k]) => k !== 'rent_manager').map(([k, l]) => (
              <button key={k} type="button" aria-pressed={v.method === k} onClick={() => setV({ ...v, method: k })} className={CHIP(v.method === k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Label text="Received on" need><DateField value={v.received_on} onChange={set('received_on')} max={today()} required aria-label="Received on" className={FIELD} /></Label>
          <Label text="Reference"><input value={v.reference} onChange={set('reference')} placeholder={REF[v.method]} className={FIELD} /></Label>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stroke px-3.5 py-2.5 text-sm text-mute hover:bg-white/5">
            {slip === 'reading' ? <Loader2 size={15} className="shrink-0 animate-spin" /> : <Paperclip size={15} className="shrink-0" />}
            <span className="min-w-0 flex-1 truncate">{slip === 'reading' ? 'Reading the slip…' : file ? file.name : 'Attach the slip or receipt, if there is one (PDF or photo)'}</span>
            <input type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => { choose(e.target.files?.[0] || null); e.target.value = ''; }} />
          </label>
          {file && slip !== 'reading' && <button type="button" onClick={() => choose(null)} aria-label="Take the slip off" className="grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><X size={15} /></button>}
        </div>
        {slip?.amount > 0 && <p className="text-xs text-mute">The slip shows {money(slip.amount)}{slip.received_on && ` paid ${fmt(slip.received_on)}`}. No more than this can be recorded with it.</p>}
        {!b && <Label text="Notes"><TalkBox value={v.notes} onChange={set('notes')} rows={2} placeholder="Why they come later, what was agreed" className={`${FIELD} resize-none`} /></Label>}
      </div>

      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
        <button disabled={busy || !ready} className={PRIMARY}><CalendarCheck size={16} /> {busy ? 'Saving…' : 'Reserve the unit'}</button>
      </div>
    </form>
  );
}

const SETTLE = [['back', 'Give it all back'], ['part', 'Keep part of it'], ['keep', 'Keep all of it'], ['later', 'Decide later']];

/** Cancel a reservation: the unit is free again, and what happens to the deposit is written down. */
export function CancelReservation({ booking: b, onDone, onCancel }) {
  const paid = Number(b.deposit_paid) || 0;
  const [reason, setReason] = useState('');
  const [how, setHow] = useState('back');
  const [back, setBack] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const kept = paid > 0 && (how === 'part' || how === 'keep');
  const ready = reason.trim() && (!kept || note.trim()) && (!kept || how === 'keep' || (Number(back) > 0 && Number(back) < paid));
  const save = async (e) => {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    const settled = how === 'later' || !paid ? {} : { refunded: { back: paid, part: back, keep: 0 }[how], note: kept ? note : '' };
    try { onDone(await api.post(`/leasing/bookings/${b.id}/cancel`, { reason, ...settled })); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={save} className={`mx-auto max-w-xl ${CARD}`}>
      <p className="text-sm text-mute">Once cancelled, unit {b.unit_no} is free for anyone else.</p>
      <Label text="Why is it cancelled?" need><TalkBox as="input" value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus placeholder="e.g. They found another place" className={FIELD} /></Label>
      {paid > 0 && (
        <div className="space-y-3">
          <span className="block text-xs text-txt/80">The {money(paid)} deposit they paid</span>
          <div className="flex flex-wrap gap-1.5">{SETTLE.map(([k, l]) => <button key={k} type="button" aria-pressed={how === k} onClick={() => setHow(k)} className={CHIP(how === k)}>{l}</button>)}</div>
          {how === 'part' && <Label text={`Given back (${currency()})`} need><input type="number" min="0" max={paid} step="any" value={back} onChange={(e) => setBack(e.target.value)} className={FIELD} /></Label>}
          {kept && <Label text="Why it is kept" need><TalkBox as="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Unit held off the market for a month" className={FIELD} /></Label>}
          <p className="flex items-start gap-1.5 text-xs text-mute"><Banknote size={14} className="mt-px shrink-0" /> {how === 'later' ? 'It stays held for them. Settle it later from Payments on this lease.' : 'This only writes it down. The app does not move the money.'}</p>
        </div>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Go back</button>
        <button disabled={busy || !ready} className={PRIMARY}>{busy ? 'Saving…' : 'Cancel the reservation'}</button>
      </div>
    </form>
  );
}
