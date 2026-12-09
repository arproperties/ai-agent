import { useCallback, useEffect, useState } from 'react';
import { Loader2, AlertTriangle, Send, Check, X, Mail, Inbox, Sparkles, LogOut, CalendarPlus, KeyRound, BadgeCheck, Ban, StickyNote, Home, CircleDot, MessageCircle } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import Sheet from './Sheet';

// ARS renewals (server/arsRenewals.js): saifsys's ARS short-term stays ending soon, and each one's
// renewal: ask the guest renewing or moving out, price and confirm the renewal, or note the move-out
// and put the unit on Vacancies. Built like Lease renewals. Every step that changes saifsys is a tap.

const aed = (n) => (n === null || n === undefined ? '' : `AED ${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }) : '');
const when = (secs) => new Date(secs * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * The guest's number as WhatsApp wants it (country code, digits only), or '' when saifsys has none usable.
 * UAE numbers written locally (050…, 50…) get 971 in front.
 */
const waNumber = (phone) => {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (/^0[1-9]\d{7,8}$/.test(d)) d = `971${d.slice(1)}`;
  else if (/^5\d{8}$/.test(d)) d = `971${d}`;
  return d.length >= 9 ? d : '';
};
/** Opens WhatsApp (app or web) with the number and the text ready; staff press Send there. */
const openWhatsApp = (phone, text) => window.open(`https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');

const STAGE = {
  asked: ['Asked', 'p1'], renewing: ['Renewing · waiting payment', 'warn'], renewed: ['Renewed', 'ok'],
  moving_out: ['Moving out', 'p1'], vacated: ['Left', 'mute'], overstay: ['Overstay', 'bad'], closed: ['Closed', 'mute'],
};
const CHIP = { warn: 'bg-warn/15 text-warn', p1: 'bg-p1/20 text-txt', bad: 'bg-bad/15 text-bad', ok: 'bg-ok/15 text-ok', mute: 'bg-white/10 text-mute' };
const DONE = ['renewed', 'vacated', 'closed'];
const Chip = ({ c: [label, tone] }) => <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${CHIP[tone]}`}>{label}</span>;

function chipOf(s, startAt) {
  if (s.renewal) return STAGE[s.renewal.stage];
  if (s.days_left < 0) return [`Overstay ${-s.days_left} day${s.days_left === -1 ? '' : 's'}`, 'bad'];
  if (s.days_left <= startAt) return [s.days_left === 0 ? 'Ends today · ask now' : `${s.days_left} day${s.days_left === 1 ? '' : 's'} left · ask now`, 'warn'];
  return [`${s.days_left} days left`, 'mute'];
}

const Btn = ({ primary, busy, children, className = '', ...p }) => (
  <button {...p} disabled={busy || p.disabled}
    className={`${primary ? 'bg-gradient-to-br from-p1 to-p2 font-medium text-white shadow-lg shadow-p1/25' : 'border border-stroke text-mute hover:text-txt'} flex items-center gap-1.5 rounded-full px-4 py-2 text-sm transition active:scale-[0.98] disabled:opacity-40 ${className}`}>
    {busy && <Loader2 size={14} className="animate-spin" />} {children}
  </button>
);
const Problem = ({ text }) => (text ? <p className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {text}</p> : null);
const Field = (p) => <input {...p} className={`w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60 ${p.className || ''}`} />;
const Area = (p) => <textarea {...p} className="w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />;

// ---------- the list ----------

export default function ArsRenewalsPage({ onBack }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('soon');
  const [open, setOpen] = useState(null); // a renewal id
  const [asking, setAsking] = useState(null); // a stay to ask

  const load = useCallback(() => api.get('/ars-renewals').then((d) => { if (d.error) throw new Error(d.error); setData(d); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  if (open) return <Renewal id={open} onBack={() => { setOpen(null); load(); }} />;

  const all = data?.stays || [];
  const startAt = data?.startAt ?? 7;
  const tabs = [
    ['soon', 'Ask now', all.filter((s) => !s.renewal && s.days_left >= 0 && s.days_left <= startAt)],
    ['going', 'In progress', all.filter((s) => s.renewal && ['asked', 'renewing'].includes(s.renewal.stage))],
    ['moving', 'Moving out', all.filter((s) => s.renewal?.stage === 'moving_out')],
    ['over', 'Overstay', all.filter((s) => s.renewal?.stage === 'overstay' || (!s.renewal && s.days_left < 0))],
    ['later', 'Later', all.filter((s) => !s.renewal && s.days_left > startAt)],
    ['done', 'Done', all.filter((s) => s.renewal && DONE.includes(s.renewal.stage))],
    ['vacancies', 'Vacancies', [...(data?.vacantNow || []).map((v) => ({ ...v, empty: true })), ...(data?.vacancies || []).filter((v) => v.status !== 'taken')]],
    ['history', 'History', null],
  ];
  const shown = (tabs.find((t) => t[0] === tab) || tabs[0])[2];

  return (
    <Page title="ARS renewals" onBack={onBack}>
      {error ? <div className="pt-6"><Problem text={error} /></div> : !data ? (
        <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div>
      ) : (
        <div className="space-y-4 pb-8">
          {!data.saifsys && <Problem text="saifsys is not connected, so there are no stays to show." />}
          {data.saifsysDown && <p className="flex items-start gap-1.5 text-sm text-warn"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> saifsys did not answer ({data.saifsysDown}), so this shows what Reem has kept and no new stays. Steps that need saifsys (pricing, payment, moving out) will not work until it is back. Refresh later.</p>}
          {!data.saifsysActions && <Problem text="saifsys is not connected for actions, so renewals cannot be priced or saved." />}
          {!data.sending && <p className="rounded-xl bg-warn/10 px-3.5 py-2 text-sm text-warn">Emails to guests are off on this copy: Reem writes them and keeps them on the stay, marked not sent.</p>}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {tabs.map(([k, label, list]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm transition ${tab === k ? 'bg-white/15 text-txt' : 'text-mute hover:text-txt'}`}>
                {label}
                {list && <span className={`rounded-full px-1.5 text-xs ${['soon', 'over'].includes(k) && list.length ? 'bg-warn/20 text-warn' : 'bg-white/10'}`}>{list.length}</span>}
              </button>
            ))}
          </div>
          {tab === 'history' ? <UnitHistory onOpen={setOpen} /> : tab === 'vacancies' ? <Vacancies list={shown} onChange={load} /> : shown.length === 0 ? <p className="pt-12 text-center text-sm text-mute">Nothing here.</p> : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((s) => (
                <li key={`${s.booking_id}:${s.check_out}`}>
                  <button onClick={() => (s.renewal ? setOpen(s.renewal.id) : setAsking(s))}
                    className={`flex h-full w-full flex-col gap-2 rounded-2xl border bg-white/[0.04] p-4 text-left transition hover:bg-white/[0.07] ${!s.renewal && s.days_left <= startAt ? 'border-warn/50' : 'border-stroke'}`}>
                    <div className="flex w-full items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">Unit {s.unit}</p>
                        <p className="truncate text-sm text-mute">{s.building || 'ARS'}</p>
                      </div>
                      <Chip c={chipOf(s, startAt)} />
                    </div>
                    <p className="truncate text-sm">{s.guest}</p>
                    {s.unit_now && (
                      <p className="rounded-lg bg-warn/10 px-2 py-1 text-xs text-warn">
                        In now: {s.unit_now.guest}{s.unit_now.until ? ` until ${day(s.unit_now.until)}` : ''}
                        {s.days_left < 0 ? ' · this booking was probably never checked out in saifsys' : ''}
                      </p>
                    )}
                    <div className="mt-auto flex w-full items-baseline justify-between gap-2 border-t border-stroke pt-2 text-xs text-mute">
                      <span>{aed(s.nightly_rate)} / night</span>
                      <span>ends {day(s.check_out)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {asking && <AskSheet stay={asking} onClose={() => setAsking(null)} onDone={(id) => { setAsking(null); load(); setOpen(id); }} />}
    </Page>
  );
}

// ---------- history: one unit's stays (saifsys) and what this agent did for it ----------

const BOOKING = { checked_in: ['In now', 'ok'], confirmed: ['Booked', 'p1'], pending: ['Pending', 'warn'], checked_out: ['Left', 'mute'], completed: ['Left', 'mute'] };
const Select = (p) => <select {...p} className="w-full rounded-2xl border border-stroke bg-black/20 px-3 py-2.5 text-sm outline-none focus:border-p1/60" />;

function UnitHistory() {
  const [units, setUnits] = useState(null);
  const [building, setBuilding] = useState('');
  const [unit, setUnit] = useState('');
  const [h, setH] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/ars-renewals/units').then((d) => {
      if (d.error) throw new Error(d.error);
      setUnits(d.units);
      const b = [...new Set(d.units.map((u) => u.building))].sort();
      if (b.length === 1) setBuilding(b[0]);
    }).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!unit) { setH(null); return; }
    setBusy(true); setError('');
    api.get(`/ars-renewals/unit-history?unit=${encodeURIComponent(unit)}&building=${encodeURIComponent(building)}`)
      .then((d) => { if (d.error) throw new Error(d.error); setH(d); })
      .catch((e) => { setH(null); setError(e.message); })
      .finally(() => setBusy(false));
  }, [unit, building]);

  if (!units) return error ? <Problem text={error} /> : <div className="grid place-items-center pt-12 text-mute"><Loader2 className="animate-spin" /></div>;
  const buildings = [...new Set(units.map((u) => u.building))].sort();
  const inBuilding = units.filter((u) => u.building === building).sort((a, b) => a.unit.localeCompare(b.unit, undefined, { numeric: true }));
  const stays = h ? [...(h.next || []).slice().reverse(), ...(h.current ? [h.current] : []), ...(h.past || [])] : [];

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2 sm:max-w-xl">
        <Select value={building} onChange={(e) => { setBuilding(e.target.value); setUnit(''); }}>
          <option value="">Building…</option>
          {buildings.map((b) => <option key={b} value={b}>{b || 'ARS'}</option>)}
        </Select>
        <Select value={unit} onChange={(e) => setUnit(e.target.value)} disabled={!building}>
          <option value="">Unit…</option>
          {inBuilding.map((u) => <option key={u.unit} value={u.unit}>{u.unit}{u.today === 'free' ? ' · empty now' : ''}</option>)}
        </Select>
      </div>
      <Problem text={error} />
      {busy && <div className="grid place-items-center pt-6 text-mute"><Loader2 className="animate-spin" /></div>}
      {!busy && h && (
        <>
          <div>
            <p className="font-medium">Unit {h.unit.unit} · {h.unit.building || 'ARS'}</p>
            <p className="text-sm text-mute">{h.current ? `In now: ${h.current.guest} until ${day(h.current.check_out)}` : 'Empty now'}{h.unit.nightly_rate ? ` · ${aed(h.unit.nightly_rate)} / night` : ''}</p>
          </div>

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-mute">Stays (next, now, and the last 10)</h3>
            {stays.length === 0 ? <p className="text-sm text-mute">No stays on record.</p> : (
              <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
                {stays.map((s) => (
                  <li key={s.booking_number} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{s.guest}</p>
                      <p className="text-sm text-mute">{day(s.check_in)} → {day(s.check_out)} · {s.nights} nights · {s.booking_number}{s.source === 'airbnb' ? ' · Airbnb' : ''}</p>
                    </div>
                    <span className="text-sm">{aed(s.total)}{Number(s.balance_due) > 0.009 ? <span className="text-warn"> · owes {aed(s.balance_due)}</span> : ''}</span>
                    <Chip c={BOOKING[s.status] || [s.status, 'mute']} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          {h.blocked?.length > 0 && (
            <section className="space-y-1">
              <h3 className="text-sm font-medium text-mute">Blocked dates</h3>
              {h.blocked.map((b) => <p key={`${b.start_date}${b.end_date}`} className="text-sm">{day(b.start_date)} → {day(b.end_date)}{b.reason ? ` · ${b.reason}` : ''}</p>)}
            </section>
          )}

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-mute">Renewal agent</h3>
            {h.events.length === 0 && h.vacancies.length === 0 ? <p className="text-sm text-mute">Nothing yet: no renewal was started for this unit.</p> : (
              <ul className="space-y-2">
                {h.vacancies.map((v) => <li key={`v${v.id}`} className="text-sm"><span className="text-mute">Vacancy:</span> free from {day(v.free_from)} · {v.status === 'taken' ? 'taken' : 'open'}</li>)}
                {h.events.map((e) => (
                  <li key={e.id} className="rounded-xl border border-stroke px-3 py-2 text-sm">
                    <div className="flex flex-wrap justify-between gap-2"><span className="font-medium">{e.title}</span><span className="text-xs text-mute">{when(Number(e.created_at))} · {e.by_name || (e.kind === 'in' ? 'Guest' : 'Reem')}</span></div>
                    <p className="text-xs text-mute">{e.guest}</p>
                    {e.body && <details className="mt-1"><summary className="cursor-pointer text-xs text-mute">Details</summary><p className="whitespace-pre-wrap text-xs">{e.body}</p></details>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Vacancies({ list, onChange }) {
  const [busy, setBusy] = useState(null);
  if (!list.length) return <p className="pt-12 text-center text-sm text-mute">No vacancies: every ARS unit has a guest today, and nobody is moving out.</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm text-mute">For the marketing agent: units that are empty today (from saifsys), and units free from the date their guest moves out.</p>
      <ul className="divide-y divide-stroke rounded-2xl border border-stroke">
        {list.map((v) => (
          <li key={v.empty ? `now:${v.building}:${v.unit}` : v.id} className="flex items-center gap-3 px-4 py-3">
            <Home size={16} className="shrink-0 text-mute" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">Unit {v.unit}</p>
              <p className="text-sm text-mute">
                {v.building || 'ARS'} · {v.empty
                  ? <>empty now{v.next_check_in ? ` · next guest arrives ${day(v.next_check_in)}` : ' · no booking ahead'}</>
                  : <>free from {day(v.free_from)}</>}
              </p>
            </div>
            {v.empty ? <Chip c={['Empty now', 'ok']} /> : (
              <>
                <Chip c={['Guest moving out', 'warn']} />
                <Btn busy={busy === v.id} onClick={() => { setBusy(v.id); api.post(`/ars-renewals/vacancies/${v.id}/taken`).then(onChange).finally(() => setBusy(null)); }}>Mark taken</Btn>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- ask: Reem writes, a person sends ----------

function AskSheet({ stay, onClose, onDone }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.post('/ars-renewals/draft', { booking_id: stay.booking_id })
      .then((d) => { if (d.error) throw new Error(d.error); setDraft(d); }).catch((e) => setError(e.message));
  }, [stay.booking_id]);
  const send = (channel = 'email') => {
    // WhatsApp opens first, straight from the tap (a browser blocks it after a wait); then the ask is recorded.
    if (channel === 'whatsapp') openWhatsApp(stay.guest_phone, draft.body);
    setBusy(channel); setError('');
    api.post('/ars-renewals/ask', { booking_id: stay.booking_id, subject: draft.subject, body: draft.body, channel })
      .then((r) => { if (r.error) throw new Error(r.error); onDone(r.id); }).catch((e) => { setError(e.message); setBusy(false); });
  };
  const wa = waNumber(stay.guest_phone);
  return (
    <Sheet title={`Unit ${stay.unit} · ${stay.guest}`} icon={<Mail size={18} className="text-mute" />} wide="text" onClose={onClose}>
      <div className="space-y-3">
        <StayFacts s={stay} />
        {!draft && !error && <p className="flex items-center gap-2 text-sm text-mute"><Loader2 size={14} className="animate-spin" /> Reem is writing from this guest's contract…</p>}
        <Problem text={error} />
        {draft && (
          <>
            {draft.notice && <p className="flex items-start gap-1.5 rounded-xl bg-white/5 px-3 py-2 text-sm"><Sparkles size={14} className="mt-0.5 shrink-0 text-p1" /> {draft.notice}</p>}
            <p className="text-sm text-mute">Email: {draft.to || 'no email in saifsys'} · WhatsApp: {wa ? `+${wa}` : 'no phone in saifsys'}</p>
            <Field value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
            <Area rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            <div className="flex flex-wrap justify-end gap-2">
              <Btn onClick={onClose}>Cancel</Btn>
              <Btn busy={busy === 'whatsapp'} disabled={!wa || !!busy} onClick={() => send('whatsapp')}><MessageCircle size={14} /> Send on WhatsApp</Btn>
              <Btn primary busy={busy === 'email'} disabled={!!busy} onClick={() => send('email')}><Send size={14} /> Ask by email</Btn>
            </div>
            {wa && <p className="text-xs text-mute">Send on WhatsApp opens WhatsApp with the number and this text; press Send there. Reem keeps a record that it was asked on WhatsApp.</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}

function StayFacts({ s }) {
  return (
    <div className="grid gap-1 rounded-2xl border border-stroke p-3 text-sm sm:grid-cols-2">
      <span className="text-mute">Booking <span className="text-txt">{s.booking_number}</span></span>
      <span className="text-mute">Stay <span className="text-txt">{day(s.check_in)} – {day(s.check_out)}</span></span>
      <span className="text-mute">Rate <span className="text-txt">{aed(s.nightly_rate)} / night</span></span>
      <span className="text-mute">Balance due <span className={s.balance_due > 0 ? 'text-warn' : 'text-txt'}>{aed(s.balance_due)}</span></span>
      <span className="text-mute sm:col-span-2">Contract <span className="text-txt">{s.contract ? `#${s.contract.contract_id} (${s.contract.status}), ${s.contract.clauses.length} clauses` : 'none in saifsys'}</span></span>
    </div>
  );
}

// A message to the guest on WhatsApp from a stay: ready-made texts for the step it is at; staff press Send in WhatsApp.
function WhatsAppBox({ s, r, onSent }) {
  const wa = waNumber(s.guest_phone);
  const q = r.quote;
  const texts = {
    reminder: `Dear ${s.guest},\n\nA reminder that your stay in unit ${s.unit} ends on ${day(s.check_out)}. Please let us know whether you will renew or move out.\n\nARS Vacation Homes`,
    ...(q ? { payment: `Dear ${s.guest},\n\nTo renew your stay in unit ${s.unit} to ${day(q.to)} (${q.nights} nights), please pay ${aed(q.amount)} in advance and send us the proof of payment. The new access code is given once the payment is confirmed.\n\nARS Vacation Homes` } : {}),
    left: `Dear ${s.guest},\n\nToday is your check-out from unit ${s.unit}. Please confirm once you have left (a photo of the empty unit or a short message is enough).\n\nARS Vacation Homes`,
  };
  const labels = { reminder: 'Reminder', payment: 'Payment request', left: 'Confirm you have left' };
  const [what, setWhat] = useState(q && r.stage === 'renewing' ? 'payment' : r.stage === 'moving_out' ? 'left' : 'reminder');
  const [text, setText] = useState(texts[what]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (DONE.includes(r.stage)) return null;
  const pick = (k) => { setWhat(k); setText(texts[k]); };
  const go = () => {
    openWhatsApp(s.guest_phone, text);
    setBusy(true); setError('');
    api.post(`/ars-renewals/${r.id}/whatsapp`, { text, what: labels[what].toLowerCase() })
      .then((x) => { if (x.error) throw new Error(x.error); onSent(); })
      .catch((e) => setError(e.message)).finally(() => setBusy(false));
  };
  return (
    <section className="space-y-2 rounded-2xl border border-stroke p-4">
      <h3 className="flex items-center gap-2 font-medium"><MessageCircle size={16} /> WhatsApp {wa ? <span className="text-sm font-normal text-mute">+{wa}</span> : null}</h3>
      {!wa ? <p className="text-sm text-mute">No usable phone number for this guest in saifsys.</p> : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {Object.keys(texts).map((k) => (
              <button key={k} onClick={() => pick(k)} className={`rounded-full px-3 py-1 text-xs ${what === k ? 'bg-white/15 text-txt' : 'text-mute hover:text-txt'}`}>{labels[k]}</button>
            ))}
          </div>
          <Area rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          <Problem text={error} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-mute">Opens WhatsApp with this text; press Send there. Reem keeps a record.</span>
            <Btn busy={busy} disabled={!text.trim()} onClick={go}><MessageCircle size={14} /> Open WhatsApp</Btn>
          </div>
        </>
      )}
    </section>
  );
}

// ---------- one renewal ----------

function Renewal({ id, onBack }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [reply, setReply] = useState('');
  const [read, setRead] = useState(null);
  const [newOut, setNewOut] = useState('');
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(() => api.get(`/ars-renewals/${id}`).then((x) => { if (x.error) throw new Error(x.error); setD(x); }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const step = (path, body, after) => {
    setBusy(path); setError('');
    return api.post(`/ars-renewals/${id}/${path}`, body)
      .then((r) => { if (r.error) throw new Error(r.error); after?.(r); return load(); })
      .catch((e) => setError(e.message)).finally(() => setBusy(''));
  };

  if (!d) return <Page title="ARS renewal" onBack={onBack}>{error ? <div className="pt-6"><Problem text={error} /></div> : <div className="grid place-items-center pt-16 text-mute"><Loader2 className="animate-spin" /></div>}</Page>;
  const r = d.renewal;
  const s = d.stay;
  const q = r.quote;

  return (
    <Page title={`Unit ${s.unit} · ${s.guest}`} onBack={onBack} action={<Chip c={STAGE[r.stage]} />}>
      <div className="mx-auto max-w-3xl space-y-4 pb-10">
        <StayFacts s={s} />
        {!d.live && <p className="text-sm text-mute">saifsys no longer lists this stay as ending soon; shown as it was.</p>}
        <Problem text={error} />

        {['asked', 'overstay'].includes(r.stage) && (
          <section className="space-y-2 rounded-2xl border border-stroke p-4">
            <h3 className="flex items-center gap-2 font-medium"><Inbox size={16} /> The guest's reply</h3>
            <Area rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Paste the guest's answer here; Reem reads it." />
            <div className="flex justify-end"><Btn busy={busy === 'reply'} disabled={!reply.trim()} onClick={() => step('reply', { text: reply }, (x) => { setRead(x); setReply(''); if (x.new_check_out) setNewOut(x.new_check_out); })}><Sparkles size={14} /> Read it</Btn></div>
            {read && <p className="rounded-xl bg-white/5 px-3 py-2 text-sm"><span className="text-p1">Reem:</span> {read.summary} {read.intent === 'renew' ? '→ renewing' : read.intent === 'move_out' ? '→ moving out' : '→ not clear'}</p>}
          </section>
        )}

        {['asked', 'renewing', 'overstay'].includes(r.stage) && (
          <section className="space-y-2 rounded-2xl border border-stroke p-4">
            <h3 className="flex items-center gap-2 font-medium"><CalendarPlus size={16} /> Renewing</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-sm text-mute">New check-out<Field type="date" min={s.check_out} value={newOut || r.new_check_out || ''} onChange={(e) => setNewOut(e.target.value)} /></label>
              <label className="space-y-1 text-sm text-mute">Agreed total (optional)<Field inputMode="decimal" placeholder={`else ${aed(s.nightly_rate)} a night`} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} /></label>
            </div>
            <div className="flex justify-end"><Btn busy={busy === 'renewing'} disabled={!(newOut || r.new_check_out)} onClick={() => step('renewing', { new_check_out: newOut || r.new_check_out, amount: amount || undefined })}>Price in saifsys</Btn></div>
            {q && (
              <div className="space-y-2 rounded-xl bg-white/5 p-3 text-sm">
                <p>{day(q.from)} → {day(q.to)}: <b>{q.nights} nights, {aed(q.amount)}</b> ({aed(q.rate_per_night)} a night, VAT {q.vat_mode})</p>
                <p className="text-mute">Ask the guest to pay this in advance and send the proof. The stay is extended and the access code given only once you confirm the payment.</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Field placeholder="Payment reference from the proof" value={ref} onChange={(e) => setRef(e.target.value)} />
                  <Btn primary busy={busy === 'paid'} disabled={!ref.trim()} className="shrink-0" onClick={() => step('paid', { payment_reference: ref })}><BadgeCheck size={14} /> Payment confirmed: extend</Btn>
                </div>
              </div>
            )}
          </section>
        )}

        {r.stage === 'renewed' && (
          <p className="flex items-start gap-2 rounded-2xl bg-ok/10 p-4 text-sm text-ok"><KeyRound size={16} className="mt-0.5 shrink-0" /> Stay extended to {day(r.new_check_out)} · invoice {r.invoice || '-'} · payment ref {r.payment_ref}. Record the payment on the booking in saifsys, then release the new access code.</p>
        )}

        {['asked', 'renewing'].includes(r.stage) && (
          <section className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-stroke p-4">
            <span className="flex items-center gap-2 text-sm"><LogOut size={16} /> Moving out on {day(s.check_out)}</span>
            <Btn busy={busy === 'moving-out'} onClick={() => step('moving-out', {})}>Guest is moving out</Btn>
          </section>
        )}

        {['moving_out', 'overstay'].includes(r.stage) && (
          <section className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-stroke p-4">
            <span className="text-sm">On {day(r.move_out_date || s.check_out)}: has the guest left (photo or written)?</span>
            <div className="flex gap-2">
              <Btn primary busy={busy === 'vacated'} onClick={() => step('vacated', { how: note })}><Check size={14} /> Guest has left</Btn>
              {r.stage !== 'overstay' && <Btn busy={busy === 'overstay'} onClick={() => step('overstay', { note })}><Ban size={14} /> Still there: overstay</Btn>}
            </div>
          </section>
        )}

        <WhatsAppBox s={s} r={r} onSent={load} />

        <section className="space-y-2 rounded-2xl border border-stroke p-4">
          <h3 className="flex items-center gap-2 font-medium"><StickyNote size={16} /> Note</h3>
          <Area rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="A note on this stay (a call, what the guest said)…" />
          <div className="flex justify-between gap-2">
            {!DONE.includes(r.stage) ? <Btn busy={busy === 'close'} onClick={() => step('close', { why: note })}><X size={14} /> Close</Btn> : <span />}
            <Btn busy={busy === 'note'} disabled={!note.trim()} onClick={() => step('note', { text: note }, () => setNote(''))}>Add note</Btn>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="font-medium">Timeline</h3>
          <ul className="space-y-2">
            {d.events.map((e) => (
              <li key={e.id} className="rounded-2xl border border-stroke p-3 text-sm">
                <div className="flex items-start gap-2">
                  {e.kind === 'out' ? <Send size={14} className="mt-0.5 shrink-0 text-p1" /> : e.kind === 'in' ? <Inbox size={14} className="mt-0.5 shrink-0 text-ok" /> : <CircleDot size={14} className="mt-0.5 shrink-0 text-mute" />}
                  <p className="min-w-0 flex-1">{e.title}</p>
                  <span className="shrink-0 text-xs text-mute">{when(e.created_at)}{e.by_name ? ` · ${e.by_name}` : ''}</span>
                </div>
                {e.body && <p className="mt-2 whitespace-pre-wrap pl-6 text-mute">{e.body}</p>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Page>
  );
}
