import TalkBox from './TalkBox';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ban, CalendarClock, Check, CircleAlert, Clock, Inbox, Loader2, MessageSquareText, Pencil, Plus, Search, Send, Settings2, Trash2, Users, X, Zap } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { can } from '../lib/modules';
import { usDate, usPhone } from '../lib/usFormat';
import Select from './Select';
import DateField from './DateField';
import PhoneField from './PhoneField';
import AiAnswers, { WhoAnswers } from './TextsAi';

// Text messages (server/sms.js, smsAuto.js): the office's inbox of replies, a text to one person,
// one text to many (its own tick, Bulk texts), texts set for later, everything sent with whether it
// was delivered, the wording staff keep, the numbers that said STOP, and, for the master, the
// automatic texts and the connection. While sending is off, every text is a test: kept, never sent.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke p-4';
const CHIP = (on) => `rounded-full border px-3 py-1.5 text-xs transition ${on ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:bg-white/5 hover:text-txt'}`;
const TOOL = 'grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt';
const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const phoneOf = (p) => usPhone(String(p || '').replace(/^\+1(?=\d{10}$)/, ''));
const STATUS = {
  queued: ['Waiting', 'bg-white/5 text-mute', Clock], scheduled: ['Scheduled', 'bg-p3/15 text-p3', CalendarClock], sending: ['Sending', 'bg-white/5 text-mute', Clock],
  sent: ['Sent', 'bg-p1/15 text-p1', Check], delivered: ['Delivered', 'bg-ok/15 text-ok', Check], failed: ['Failed', 'bg-bad/15 text-bad', CircleAlert],
  cancelled: ['Cancelled', 'bg-white/5 text-mute', Ban], received: ['Received', 'bg-p1/15 text-p1', Inbox],
};
const KIND = { manual: 'Typed', reply: 'Reply', bulk: 'Bulk', auto: 'Automatic' };
const kindOf = (m) => (m.event === 'ai' ? 'AI' : KIND[m.event === 'help' ? 'auto' : m.kind]); // HELP is answered by the app itself

export function StatusBadge({ m }) {
  if (m.test && m.status === 'sent') return <span className="shrink-0 rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn" title="Texts are not switched on yet: nobody received this.">Test, not sent</span>;
  const [label, tone, Ico] = STATUS[m.status] || [m.status, 'bg-white/5 text-mute', Clock];
  return <span className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${tone}`} title={m.error || ''}><Ico size={11} />{label}</span>;
}

/** Choosing a saved wording, then changing it as needed. */
function TemplatePick({ onPick }) {
  const [list, setList] = useState([]);
  useEffect(() => { api.get('/leasing/sms/templates').then(setList).catch(() => {}); }, []);
  if (!list.length) return null;
  return <Select value="" onChange={(e) => { const t = list.find((x) => String(x.id) === e.target.value); if (t) onPick(t.body); }} placeholder="Use a template" className={`${FIELD} py-2 text-sm`}
    options={list.map((t) => [String(t.id), t.name])} />;
}

/** Now, or later: a date and a time where the business is. */
function Later({ v, setV }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" checked={!!v.later} onChange={(e) => setV({ ...v, later: e.target.checked })} className="size-4 accent-p1" /> Send later</label>
      {v.later && <>
        <DateField value={v.send_date || ''} onChange={(e) => setV({ ...v, send_date: e.target.value })} className={`${FIELD} w-40 py-2`} />
        <input type="time" value={v.send_time || '09:00'} onChange={(e) => setV({ ...v, send_time: e.target.value })} className={`${FIELD} w-32 py-2`} />
      </>}
    </div>
  );
}
const laterOf = (v) => (v.later ? { send_date: v.send_date, send_time: v.send_time || '09:00' } : {});
const Counter = ({ text }) => { const n = text.length; return <span className="text-xs tabular-nums text-mute">{n} characters{n > 160 ? ` · ${Math.ceil(n / 153)} texts` : ''}</span>; };

// ---------- one conversation ----------

function Thread({ phone, onBack, onChanged }) {
  const [t, setT] = useState(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const end = useRef(null);
  const load = () => api.get(`/leasing/sms/thread?phone=${encodeURIComponent(phone)}`).then((x) => { setT(x); onChanged?.(); }).catch((e) => setError(e.message));
  useEffect(() => { load(); const i = setInterval(load, 15000); return () => clearInterval(i); }, [phone]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [t?.messages.length]);
  const send = async (e) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true); setError('');
    try { await api.post('/leasing/sms/send', { phone, body, reply: true, tenant_id: t?.tenant_id, prospect_id: t?.prospect_id, application_id: t?.application_id }); setBody(''); load(); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <div className={`${CARD} flex min-h-[60vh] flex-col`}>
      <div className="flex items-center gap-2 border-b border-stroke pb-3">
        <button onClick={onBack} className={`${TOOL} md:hidden`} aria-label="Back"><ArrowLeft size={16} /></button>
        <div className="min-w-0 flex-1"><p className="truncate font-medium">{t?.name || phoneOf(phone)}</p><p className="text-xs text-mute">{t?.name ? phoneOf(phone) : 'Not matched to a tenant or prospect'}</p></div>
        {t?.opted_out && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad">Opted out</span>}
      </div>
      {t && <WhoAnswers t={t} onChanged={load} />}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto py-3">
        {!t ? <Loader2 size={18} className="mx-auto animate-spin text-mute" /> : t.messages.map((m) => (
          <div key={m.id} className={`flex ${m.direction === 'in' ? 'justify-start' : 'justify-end'}`}>
            <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm ${m.direction === 'in' ? 'bg-white/[0.06]' : 'bg-p1/20'}`}>
              <p className="whitespace-pre-wrap break-words">{m.body}</p>
              <p className="mt-1 flex flex-wrap items-center justify-end gap-1.5 text-[11px] text-mute">
                {m.direction === 'out' && <>{kindOf(m)}{m.sent_by ? ` · ${m.sent_by}` : ''} · </>}{when(m.send_at && m.status === 'scheduled' ? m.send_at : m.created_at)}
                {m.direction === 'out' && <StatusBadge m={m} />}
              </p>
              {m.status === 'failed' && m.error && <p className="text-[11px] text-bad">{m.error}</p>}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      {canDo('add') && !t?.opted_out && (
        <form onSubmit={send} className="space-y-2 border-t border-stroke pt-3">
          <TemplatePick onPick={setBody} />
          <TalkBox value={body} onChange={(e) => setBody(e.target.value)} rows={3} placeholder="Write a reply" className={`${FIELD} resize-none`} />
          <div className="flex items-center justify-between gap-2"><Counter text={body} /><button disabled={busy || !body.trim()} className={PRIMARY}><Send size={15} /> Send</button></div>
        </form>
      )}
      {t?.opted_out && <p className="border-t border-stroke pt-3 text-sm text-mute">This number replied STOP. It can be texted again only after they reply START.</p>}
      {error && <p className="text-sm text-bad">{error}</p>}
    </div>
  );
}

function InboxTab({ start, onRead }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(start || null);
  const load = () => api.get(`/leasing/sms/threads?q=${encodeURIComponent(q)}`).then(setRows).catch(() => {});
  useEffect(() => { const t = setTimeout(load, 200); const i = setInterval(load, 20000); return () => { clearTimeout(t); clearInterval(i); }; }, [q]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className={`space-y-2 ${open ? 'hidden md:block' : ''}`}>
        <label className="relative block"><Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, number or words" className={`${FIELD} pl-10 text-sm`} /></label>
        {!rows ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : rows.length === 0 ? <p className="py-3 text-sm text-mute">No texts yet.</p> : (
          <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
            {rows.map((r) => (
              <li key={r.phone}>
                <button onClick={() => setOpen(r.phone)} className={`flex w-full gap-3 px-3.5 py-3 text-left hover:bg-white/5 ${open === r.phone ? 'bg-p1/10' : ''}`}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2"><span className={`truncate text-sm ${r.unread ? 'font-semibold' : ''}`}>{r.name || phoneOf(r.phone)}</span>{r.opted_out && <Ban size={12} className="shrink-0 text-bad" />}</span>
                    <span className="block truncate text-xs text-mute">{r.direction === 'out' ? (r.event === 'ai' ? 'AI: ' : 'You: ') : ''}<bdi>{r.body}</bdi></span>
                    {r.needs && <span className="mt-1 inline-block rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">Needs a person</span>}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1"><span className="text-[11px] text-mute">{when(r.created_at)}</span>
                    {r.unread > 0 && <span className="rounded-full bg-p1 px-1.5 text-[11px] font-medium text-white">{r.unread}</span>}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {open ? <Thread key={open} phone={open} onBack={() => setOpen(null)} onChanged={() => { load(); onRead?.(); }} />
        : <div className={`${CARD} hidden place-items-center text-sm text-mute md:grid`}>Choose a conversation.</div>}
    </div>
  );
}

// ---------- a text to one person ----------

function NewText({ people, onSent }) {
  const [v, setV] = useState({ who: '', phone: '', body: '', later: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const tenant = people.tenants.find((t) => String(t.id) === v.who);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError(''); setDone('');
    try {
      const m = await api.post('/leasing/sms/send', { ...(tenant ? { tenant_id: tenant.id } : { phone: v.phone }), body: v.body, ...laterOf(v) });
      setDone(m.status === 'scheduled' ? `Scheduled for ${when(m.send_at)}.` : `Sent to ${m.name || phoneOf(m.phone)}.`);
      setV({ who: '', phone: '', body: '', later: false });
      onSent?.();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={send} className={`${CARD} max-w-2xl space-y-3`}>
      <label className="block"><span className="mb-1 block text-xs text-txt/80">To a tenant</span>
        <Select value={v.who} onChange={(e) => setV({ ...v, who: e.target.value })} placeholder="Pick a tenant, or type a number below" className={FIELD}
          options={[['', 'Someone else (type the number)'], ...people.tenants.map((t) => [String(t.id), `${t.name} · Unit ${t.unit_no}, ${t.building}${t.phone ? '' : ' · no number'}${t.current ? '' : ' · past'}`])]} /></label>
      {!tenant && <label className="block"><span className="mb-1 block text-xs text-txt/80">Phone number</span><PhoneField value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} className={FIELD} /></label>}
      {tenant && <p className="text-xs text-mute">{tenant.phone ? `Goes to ${usPhone(tenant.phone)}.` : 'This tenant has no phone number. Add one on the tenant first.'}</p>}
      <TemplatePick onPick={(b) => setV({ ...v, body: b })} />
      <TalkBox value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} rows={4} required placeholder="Write the text" className={`${FIELD} resize-none`} />
      <div className="flex items-center justify-between"><Counter text={v.body} /></div>
      <Later v={v} setV={setV} />
      {error && <p className="text-sm text-bad">{error}</p>}
      {done && <p className="text-sm text-ok">{done}</p>}
      <button disabled={busy || !v.body.trim()} className={PRIMARY}><Send size={15} /> {v.later ? 'Schedule' : 'Send'}</button>
    </form>
  );
}

// ---------- one text to many ----------

const AUDIENCES = [['all', 'All current tenants'], ['buildings', 'Properties'], ['floors', 'Floors'], ['units', 'Units'], ['owing', 'Tenants who owe'], ['tenants', 'Chosen tenants'], ['applicants', 'Applicants'], ['prospects', 'Prospects']];
const Ticks = ({ items, picked, onChange }) => (
  <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto">
    {items.map(([id, label]) => { const on = picked.includes(id); return (
      <button type="button" key={id} onClick={() => onChange(on ? picked.filter((x) => x !== id) : [...picked, id])} className={CHIP(on)}>{on && <Check size={11} className="mr-1 inline" />}{label}</button>
    ); })}
  </div>
);

function Bulk({ people, onSent }) {
  const [type, setType] = useState('buildings');
  const [ids, setIds] = useState([]);
  const [building, setBuilding] = useState('');
  const [floors, setFloors] = useState([]);
  const [v, setV] = useState({ body: '', later: false });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [past, setPast] = useState([]);
  const loadPast = () => api.get('/leasing/sms/bulk').then(setPast).catch(() => {});
  useEffect(() => { loadPast(); }, []);
  const spots = useSpots();
  // A whole property is all of its buildings at once: one tap for it, and one of them can still be taken out.
  const wholes = (spots?.places || []).filter((p) => p.buildings.length > 1).map((p) => ({ ...p, all: p.buildings.map((b) => String(b.id)) }));
  const audience = useMemo(() => ({ type, ids: ids.map(Number), building_id: Number(building) || undefined, floors }), [type, ids, building, floors]);
  useEffect(() => { setPreview(null); }, [audience]);
  const pick = (t) => { setType(t); setIds([]); setFloors([]); };
  const unitsOf = people.units.filter((u) => String(u.building_id) === building);
  const floorList = [...new Set(unitsOf.map((u) => u.floor))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const look = async () => { setError(''); try { setPreview(await api.post('/leasing/sms/bulk/preview', { audience })); } catch (e) { setError(e.message); } };
  const going = preview?.filter((p) => !p.skip) || [];
  const send = async () => {
    if (!confirm(`${v.later ? 'Schedule' : 'Send'} this text to ${going.length} ${going.length === 1 ? 'person' : 'people'}?`)) return;
    setBusy(true); setError(''); setDone('');
    try {
      const r = await api.post('/leasing/sms/bulk', { audience, body: v.body, label: AUDIENCES.find(([k]) => k === type)[1], ...laterOf(v) });
      setDone(`${v.later ? 'Scheduled' : 'Sending'} to ${r.count} ${r.count === 1 ? 'person' : 'people'}.`);
      setV({ body: '', later: false }); setPreview(null); loadPast(); onSent?.();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const cancel = async (b) => { if (!confirm('Stop the texts of this send that have not gone yet?')) return; await api.post(`/leasing/sms/bulk/${b.id}/cancel`).catch((e) => setError(e.message)); loadPast(); };
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <div className="space-y-4">
        <div className={`${CARD} space-y-3`}>
          <p className="text-sm font-medium">1. Who gets it</p>
          <div className="flex flex-wrap gap-2">{AUDIENCES.map(([k, l]) => <button type="button" key={k} onClick={() => pick(k)} className={CHIP(type === k)}>{l}</button>)}</div>
          {type === 'buildings' && wholes.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {wholes.map((p) => { const on = p.all.every((id) => ids.includes(id)); return (
                <button type="button" key={p.id} aria-pressed={on} onClick={() => setIds(on ? ids.filter((id) => !p.all.includes(id)) : [...new Set([...ids, ...p.all])])} className={CHIP(on)}>{on && <Check size={11} className="mr-1 inline" />}{p.name} <span className="opacity-70">· Whole property</span></button>
              ); })}
            </div>
          )}
          {type === 'buildings' && <Ticks items={people.buildings.map((b) => [String(b.id), b.name])} picked={ids} onChange={setIds} />}
          {(type === 'floors' || type === 'units') && (
            <Select value={building} onChange={(e) => { setBuilding(e.target.value); setIds([]); setFloors([]); }} placeholder="Pick the building" className={FIELD} options={people.buildings.map((b) => [String(b.id), b.name])} />
          )}
          {type === 'floors' && building && (floorList.length ? <Ticks items={floorList.map((f) => [f, f ? `Floor ${f}` : 'No floor given'])} picked={floors} onChange={setFloors} /> : <p className="text-xs text-mute">This building has no units.</p>)}
          {type === 'units' && building && <Ticks items={unitsOf.map((u) => [String(u.id), `Unit ${u.unit_no}`])} picked={ids} onChange={setIds} />}
          {type === 'tenants' && <Ticks items={people.tenants.filter((t) => t.current).map((t) => [String(t.id), `${t.name} · ${t.unit_no}`])} picked={ids} onChange={setIds} />}
          {type === 'applicants' && <p className="text-xs text-mute">Applications still open or approved, from people who ticked the box about texts. Denied ones are left out.</p>}
          {type === 'prospects' && <p className="text-xs text-mute">Prospects not leased and not lost, who agreed to texts about open units and discounts.</p>}
          {type === 'owing' && <p className="text-xs text-mute">Current tenants with rent or charges past due. Use {'{balance}'} in the text for what each one owes.</p>}
          <button type="button" onClick={look} className={PLAIN}><Users size={15} /> See who gets it</button>
          {preview && (
            <div className="space-y-1">
              <p className="text-sm">{going.length} will get it{preview.length > going.length ? `, ${preview.length - going.length} cannot be texted` : ''}.</p>
              <ul className="max-h-60 divide-y divide-stroke/60 overflow-y-auto rounded-xl border border-stroke text-sm">
                {preview.map((p, i) => (
                  <li key={i} className={`flex gap-2 px-3 py-1.5 ${p.skip ? 'text-mute' : ''}`}>
                    <span className="min-w-0 flex-1 truncate">{p.name}{p.unit_no ? ` · Unit ${p.unit_no}` : ''}{p.building ? `, ${p.building}` : ''}</span>
                    <span className="shrink-0 text-xs">{p.skip || phoneOf(p.phone)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className={`${CARD} space-y-3`}>
          <p className="text-sm font-medium">2. The text</p>
          <TemplatePick onPick={(b) => setV({ ...v, body: b })} />
          <TalkBox value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} rows={5} placeholder="Hi {first}, the water in {building} will be off tomorrow from 9 to 11 am." className={`${FIELD} resize-none`} />
          <p className="text-xs text-mute">Each person&apos;s own: {'{first}'} {'{name}'} {'{unit}'} {'{building}'} {'{balance}'} {'{company}'}. &ldquo;Reply STOP to opt out.&rdquo; is added at the end.</p>
          <Counter text={v.body} />
          <Later v={v} setV={setV} />
          {error && <p className="text-sm text-bad">{error}</p>}
          {done && <p className="text-sm text-ok">{done}</p>}
          <button disabled={busy || !preview || !going.length || v.body.trim().length < 5} onClick={send} className={PRIMARY}><Send size={15} /> {v.later ? 'Schedule' : 'Send'} to {going.length || '…'}</button>
          {!preview && <p className="text-xs text-mute">Press &ldquo;See who gets it&rdquo; first.</p>}
        </div>
      </div>
      <div className={`${CARD} h-fit space-y-2`}>
        <p className="text-sm font-medium">Sent before</p>
        {past.length === 0 ? <p className="text-sm text-mute">Nothing yet.</p> : (
          <ul className="divide-y divide-stroke/60 text-sm">
            {past.map((b) => (
              <li key={b.id} className="space-y-1 py-2">
                <div className="flex items-center gap-2"><span className="flex-1 font-medium">{b.label}</span><span className="text-xs text-mute">{when(b.send_at || Number(b.created_at) * 1000)}</span></div>
                <p dir="auto" className="line-clamp-2 text-xs text-txt/80">{b.body}</p>
                <p className="text-xs text-mute">{b.count} people · {b.delivered} delivered{b.failed ? ` · ${b.failed} failed` : ''}{b.waiting ? ` · ${b.waiting} waiting` : ''}{b.test ? ` · ${b.test} test` : ''}{b.sent_by ? ` · by ${b.sent_by}` : ''}</p>
                {b.waiting > 0 && canDo('edit') && <button onClick={() => cancel(b)} className="text-xs text-bad hover:underline">Stop the ones waiting</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- lists: scheduled, and everything sent ----------

function SentList({ scheduled }) {
  const [rows, setRows] = useState(null);
  const [status, setStatus] = useState(scheduled ? 'scheduled' : '');
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get(`/leasing/sms/sent?status=${status}&kind=${kind}&q=${encodeURIComponent(q)}`).then(setRows).catch((e) => setError(e.message));
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [status, kind, q]);
  const cancel = async (m) => { if (!confirm('Cancel this text? It will not be sent.')) return; try { await api.post(`/leasing/sms/messages/${m.id}/cancel`); load(); } catch (e) { setError(e.message); } };
  return (
    <div className="space-y-3">
      {!scheduled && (
        <div className="flex flex-wrap items-center gap-2">
          {[['', 'All'], ['delivered', 'Delivered'], ['sent', 'Sent'], ['failed', 'Failed'], ['cancelled', 'Cancelled']].map(([k, l]) => <button key={k} onClick={() => setStatus(k)} className={CHIP(status === k)}>{l}</button>)}
          <span className="mx-1 h-5 w-px bg-stroke" />
          {[['', 'Any kind'], ['manual', 'Typed'], ['reply', 'Replies'], ['bulk', 'Bulk'], ['auto', 'Automatic']].map(([k, l]) => <button key={k} onClick={() => setKind(k)} className={CHIP(kind === k)}>{l}</button>)}
          <label className="relative ml-auto block w-full sm:w-64"><Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className={`${FIELD} py-2 pl-9 text-sm`} /></label>
        </div>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" /> : rows.length === 0 ? <p className="py-3 text-sm text-mute">{scheduled ? 'Nothing is set to go later.' : 'No texts yet.'}</p> : (
        <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {rows.map((m) => (
            <li key={m.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{m.name || phoneOf(m.phone)}</span><span className="text-xs text-mute">{m.name ? phoneOf(m.phone) : ''}</span></p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-txt/80">{m.body}</p>
                <p className="mt-1 text-xs text-mute">{kindOf(m)}{m.sent_by ? ` · ${m.sent_by}` : ''} · {m.status === 'scheduled' || (scheduled && m.send_at) ? `goes ${when(m.send_at)}` : when(m.sent_at || m.created_at)}{m.error ? ` · ${m.error}` : ''}</p>
              </div>
              <div className="flex items-center gap-1"><StatusBadge m={m} />
                {['queued', 'scheduled'].includes(m.status) && canDo('edit') && <button onClick={() => cancel(m)} className={`${TOOL} hover:text-bad`} title="Cancel" aria-label="Cancel"><X size={15} /></button>}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- templates and opt-outs ----------

function Templates() {
  const [rows, setRows] = useState(null);
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get('/leasing/sms/templates').then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const save = async (e) => {
    e.preventDefault(); setError('');
    try { await (edit.id ? api.put(`/leasing/sms/templates/${edit.id}`, edit) : api.post('/leasing/sms/templates', edit)); setEdit(null); load(); } catch (err) { setError(err.message); }
  };
  const remove = async (t) => { if (!confirm(`Delete the template "${t.name}"?`)) return; await api.del(`/leasing/sms/templates/${t.id}`).catch((e) => setError(e.message)); load(); };
  return (
    <div className="max-w-3xl space-y-3">
      <div className="flex items-center gap-2"><p className="flex-1 text-sm text-mute">Wording kept for texts typed by hand. The automatic texts have their own, under Automatic.</p>
        {canDo('add') && !edit && <button onClick={() => setEdit({ name: '', body: '' })} className={PRIMARY}><Plus size={15} /> Add template</button>}</div>
      {edit && (
        <form onSubmit={save} className={`${CARD} space-y-3 border-p1/40`}>
          <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Name, like Water shut-off" required className={FIELD} />
          <TalkBox value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} rows={4} required placeholder="Hi {first}, …" className={`${FIELD} resize-none`} />
          <p className="text-xs text-mute">In bulk texts, {'{first}'} {'{name}'} {'{unit}'} {'{building}'} {'{balance}'} become each person&apos;s own.</p>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setEdit(null)} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button><button className={PRIMARY}>Save</button></div>
        </form>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? <Loader2 size={18} className="animate-spin text-mute" /> : rows.length === 0 ? <p className="text-sm text-mute">No templates yet.</p> : (
        <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {rows.map((t) => (
            <li key={t.id} className="flex items-start gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{t.name}</p><p className="whitespace-pre-wrap text-txt/80">{t.body}</p></div>
              {!t.shared && canDo('edit') && <button onClick={() => setEdit(t)} className={TOOL} aria-label="Edit"><Pencil size={15} /></button>}
              {!t.shared && canDo('delete') && <button onClick={() => remove(t)} className={`${TOOL} hover:text-bad`} aria-label="Delete"><Trash2 size={15} /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OptOuts() {
  const [rows, setRows] = useState(null);
  const [v, setV] = useState({ phone: '', note: '' });
  const [error, setError] = useState('');
  const load = () => api.get('/leasing/sms/optouts').then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const add = async (e) => { e.preventDefault(); setError(''); try { await api.post('/leasing/sms/optouts', v); setV({ phone: '', note: '' }); load(); } catch (err) { setError(err.message); } };
  const remove = async (r) => {
    if (!confirm(`Allow texts to ${r.name || phoneOf(r.phone)} again?${r.source === 'stop' ? '\n\nThey replied STOP. Only do this if they asked to get texts again.' : ''}`)) return;
    await api.del(`/leasing/sms/optouts/${encodeURIComponent(r.phone)}`).catch((err) => setError(err.message)); load();
  };
  return (
    <div className="max-w-3xl space-y-3">
      <p className="text-sm text-mute">Numbers that get no texts. Anyone who replies STOP is added here at once, and taken off again if they reply START. Staff can add a number when someone asks by phone or in person.</p>
      {canDo('add') && (
        <form onSubmit={add} className={`${CARD} flex flex-wrap items-end gap-2`}>
          <label className="min-w-40 flex-1"><span className="mb-1 block text-xs text-txt/80">Phone number</span><PhoneField value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} className={FIELD} /></label>
          <label className="min-w-40 flex-[2]"><span className="mb-1 block text-xs text-txt/80">Why (optional)</span><TalkBox as="input" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} className={FIELD} /></label>
          <button className={PRIMARY}><Ban size={15} /> Stop texts</button>
        </form>
      )}
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? <Loader2 size={18} className="animate-spin text-mute" /> : rows.length === 0 ? <p className="text-sm text-mute">Nobody has opted out.</p> : (
        <ul className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {rows.map((r) => (
            <li key={r.phone} className="flex items-center gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{r.name || phoneOf(r.phone)}</p>
                <p className="text-xs text-mute">{r.name ? `${phoneOf(r.phone)} · ` : ''}{r.source === 'stop' ? 'Replied STOP' : `Added by ${r.added_by || 'staff'}`}{r.note && r.source !== 'stop' ? ` · ${r.note}` : ''} · {usDate(new Date(Number(r.created_at) * 1000).toISOString().slice(0, 10))}</p></div>
              {canDo('delete') && <button onClick={() => remove(r)} className={PLAIN}>Allow again</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- automatic texts and the connection: the master's ----------

/** How far the carriers' approval is, as Telnyx says right now. Nothing really goes before it is there. */
function Approval({ tag: Tag = 'li', plain }) {
  const [a, setA] = useState(null);
  useEffect(() => { api.get('/leasing/sms/approval').then(setA).catch(() => setA({ state: 'unknown', words: 'Telnyx could not be asked just now' })); }, []);
  if (!a) return <Tag className="text-mute">Checking the approval with Telnyx…</Tag>;
  const ok = a.state === 'approved';
  return (
    <Tag className={plain ? '' : ok ? 'text-ok' : a.state === 'refused' ? 'text-bad' : 'text-warn'}>
      {ok ? '✓' : '•'} Approval to text (10DLC): {a.words}{a.why ? `. ${a.why}` : ''}{ok && a.number && a.number !== 'ASSIGNED' ? '. The company number is still being added to it' : ok && !a.number ? '. The company number is not on it yet' : ''}
    </Tag>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => [String(h), `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`]);

function Automatic() {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { api.get('/leasing/sms/settings').then(setS).catch((e) => setError(e.message)); }, []);
  if (!s) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="animate-spin text-mute" />;
  const ev = (k, patch) => setS({ ...s, events: { ...s.events, [k]: { ...s.events[k], ...patch } } });
  const save = async (extra = {}) => {
    setBusy(true); setError(''); setSaved(false);
    const events = Object.fromEntries(Object.entries(s.events).map(([k, e]) => [k, { on: e.on, body: e.body, ...(e.days ? { days: String(e.days) } : {}), ...(e.hours ? { hours: String(e.hours) } : {}) }]));
    try { setS(await api.put('/leasing/sms/settings', { from: s.from, sender: s.sender, footer: s.footer, quiet: s.quiet, events, ...extra })); setSaved(true); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const c = s.connection;
  const groups = [...new Set(s.events_list.map((e) => e.group))];
  return (
    <div className="max-w-4xl space-y-4">
      <div className={`${CARD} space-y-3`}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium">Texts are {c.live ? 'switched on' : 'not switched on yet'}</p>
            <p className="text-xs text-mute">{c.live ? `Texts really go out, from ${phoneOf(c.from)}.` : 'Every text is kept as a test and nobody receives it. Switch on once the number is approved for texting (10DLC).'}</p>
          </div>
          <button disabled={busy} onClick={() => (s.live || confirm('Switch texts on? From now on texts really go to people\'s phones, the automatic ones too.')) && save({ live: !s.live })} className={s.live ? PLAIN : PRIMARY}>{s.live ? 'Switch off' : 'Switch on'}</button>
        </div>
        <ul className="space-y-1 text-xs">
          <li className={c.key ? 'text-ok' : 'text-warn'}>{c.key ? '✓ Telnyx key is on the server' : '• Telnyx key is not on the server yet'}</li>
          <Approval />
          <li className={c.from ? 'text-ok' : 'text-warn'}>{c.from ? `✓ Company number ${phoneOf(c.from)}` : '• No company number yet'}</li>
          <li className={c.webhook_key ? 'text-ok' : 'text-warn'}>{c.webhook_key ? '✓ Replies and delivery reports are checked with Telnyx\'s key' : '• Telnyx\'s public key is not on the server: replies and delivery reports cannot come in yet'}</li>
        </ul>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Company number (from Telnyx)</span><input value={s.from || ''} onChange={(e) => setS({ ...s, from: e.target.value })} placeholder="+1 409 555 1234" className={FIELD} /></label>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Name the texts start with ({'{company}'})</span><input value={s.sender || ''} onChange={(e) => setS({ ...s, sender: e.target.value })} placeholder="The company of each property" className={FIELD} /></label>
          <label className="block sm:col-span-2"><span className="mb-1 block text-xs text-txt/80">Added at the end of automatic and bulk texts</span><input value={s.footer || ''} onChange={(e) => setS({ ...s, footer: e.target.value })} className={FIELD} /></label>
          <div className="sm:col-span-2"><span className="mb-1 block text-xs text-txt/80">Quiet hours: automatic and bulk texts wait until they end</span>
            <div className="flex items-center gap-2 text-sm"><Select value={String(s.quiet.from)} onChange={(e) => setS({ ...s, quiet: { ...s.quiet, from: Number(e.target.value) } })} options={HOURS} className={`${FIELD} w-32 py-2`} />
              to <Select value={String(s.quiet.to)} onChange={(e) => setS({ ...s, quiet: { ...s.quiet, to: Number(e.target.value) } })} options={HOURS} className={`${FIELD} w-32 py-2`} /></div></div>
          <p className="text-xs text-mute sm:col-span-2">Somebody who texts only HELP is answered at once with the property’s name, phone and email, from Properties. STOP and START work by themselves too.</p>
        </div>
      </div>

      <AiAnswers />

      {groups.map((g) => (
        <div key={g} className={`${CARD} space-y-3`}>
          <p className="font-medium">{g}</p>
          {s.events_list.filter((e) => e.group === g).map((d) => { const e = s.events[d.key]; return (
            <div key={d.key} className={`space-y-2 rounded-xl border p-3 ${e.on ? 'border-p1/40 bg-p1/[0.04]' : 'border-stroke/70'}`}>
              <label className="flex items-start gap-3">
                <input type="checkbox" checked={!!e.on} onChange={(x) => ev(d.key, { on: x.target.checked })} className="mt-0.5 size-4 accent-p1" />
                <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{d.label}</span><span className="block text-xs text-mute">{d.when}</span></span>
              </label>
              {d.days && <label className="flex items-center gap-2 text-xs"><span className="text-mute">Days before</span><input value={String(e.days)} onChange={(x) => ev(d.key, { days: x.target.value })} className={`${FIELD} w-40 py-1.5 text-sm`} /></label>}
              {d.hours && <label className="flex items-center gap-2 text-xs"><span className="text-mute">Hours before</span><input value={String(e.hours)} onChange={(x) => ev(d.key, { hours: x.target.value })} className={`${FIELD} w-40 py-1.5 text-sm`} /></label>}
              <TalkBox value={e.body} onChange={(x) => ev(d.key, { body: x.target.value })} rows={2} className={`${FIELD} resize-y text-sm`} />
              <p className="text-[11px] text-mute">Words: {['company', 'first', 'name', ...d.words].map((w) => `{${w}}`).join(' ')}</p>
            </div>
          ); })}
        </div>
      ))}
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="sticky bottom-0 flex items-center gap-3 bg-gradient-to-t from-bg via-bg/90 to-transparent py-3">
        <button disabled={busy} onClick={() => save()} className={PRIMARY}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Save</button>
        {saved && <span className="text-sm text-ok">Saved.</span>}
      </div>
    </div>
  );
}

// ---------- the page ----------

export default function Texts({ start }) {
  const [o, setO] = useState(null);
  const [tab, setTab] = useState(can('sms') ? 'inbox' : 'bulk');
  const [people, setPeople] = useState({ buildings: [], units: [], tenants: [] });
  const [n, setN] = useState(0);
  const head = () => api.get('/leasing/sms/overview').then(setO).catch(() => {});
  useEffect(() => { head(); api.get('/leasing/sms/people').then(setPeople).catch(() => {}); }, []);
  const tabs = [
    can('sms') && ['inbox', 'Inbox', Inbox, o?.unread], can('sms') && ['new', 'New text', MessageSquareText], o?.bulk && ['bulk', 'Bulk', Users],
    can('sms') && ['scheduled', 'Scheduled', CalendarClock], can('sms') && ['history', 'History', Clock], can('sms') && ['templates', 'Templates', Pencil],
    can('sms') && ['optouts', 'Opt-outs', Ban], o?.master && ['automatic', 'Automatic', Zap],
  ].filter(Boolean);
  return (
    <div className="space-y-4">
      {o && !o.connection.live && (
        <p className="flex items-start gap-2 rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn"><Settings2 size={16} className="mt-0.5 shrink-0" />
          <span>Texts are not switched on yet. Everything here works, but each text is kept as a test and nobody receives it.{o.master ? ' Switch on under Automatic once the number is approved.' : ''}
            {o.master && <Approval tag="span" plain />}</span></p>
      )}
      <div className="flex flex-wrap gap-2">
        {tabs.map(([k, l, Ico, badge]) => (
          <button key={k} onClick={() => setTab(k)} className={`${CHIP(tab === k)} flex items-center gap-1.5 text-sm`}><Ico size={14} /> {l}{badge > 0 && <span className="rounded-full bg-p1 px-1.5 text-[11px] text-white">{badge}</span>}</button>
        ))}
      </div>
      {tab === 'inbox' && <InboxTab start={start} onRead={head} />}
      {tab === 'new' && <NewText people={people} onSent={() => setN(n + 1)} />}
      {tab === 'bulk' && <Bulk people={people} />}
      {tab === 'scheduled' && <SentList key={`s${n}`} scheduled />}
      {tab === 'history' && <SentList key={`h${n}`} />}
      {tab === 'templates' && <Templates />}
      {tab === 'optouts' && <OptOuts />}
      {tab === 'automatic' && <Automatic />}
    </div>
  );
}

// ---------- on a tenant's profile ----------

/** A tenant's texts, newest first, and a box to text them. */
export function TenantTexts({ tenant }) {
  const [t, setT] = useState(null);
  const [body, setBody] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => api.get(`/leasing/sms/tenant/${tenant.id}`).then(setT).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [tenant.id]);
  const send = async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await api.post('/leasing/sms/send', { tenant_id: tenant.id, body }); setBody(''); load(); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const list = t?.messages || [];
  return (
    <div className="rounded-2xl border border-stroke bg-surface p-4">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 text-left">
        <MessageSquareText size={16} className="text-p1" /><span className="flex-1 text-sm font-medium">Text messages <span className="text-mute">{list.length}</span></span>
        {t?.opted_out && <span className="rounded-full bg-bad/15 px-2 py-0.5 text-[11px] text-bad">Opted out</span>}
        <span className="text-xs text-mute">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {canDo('add') && t?.phone && !t.opted_out && (
            <form onSubmit={send} className="space-y-2">
              <TemplatePick onPick={setBody} />
              <TalkBox value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder={`Text ${tenant.full_name}`} className={`${FIELD} resize-none text-sm`} />
              <div className="flex items-center justify-between"><Counter text={body} /><button disabled={busy || !body.trim()} className={PRIMARY}><Send size={14} /> Send</button></div>
            </form>
          )}
          {t && !t.phone && <p className="text-xs text-mute">No phone number on this tenant.</p>}
          {error && <p className="text-sm text-bad">{error}</p>}
          {list.length === 0 ? <p className="text-sm text-mute">No texts yet.</p> : (
            <ul className="max-h-96 divide-y divide-stroke/60 overflow-y-auto">
              {list.map((m) => (
                <li key={m.id} className="flex items-start gap-2 py-2 text-sm">
                  <span className={`mt-0.5 shrink-0 text-[11px] ${m.direction === 'in' ? 'text-p1' : 'text-mute'}`}>{m.direction === 'in' ? 'From them' : kindOf(m)}</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{m.body}<span className="block text-[11px] text-mute">{when(m.created_at)}{m.sent_by ? ` · ${m.sent_by}` : ''}</span></span>
                  {m.direction === 'out' && <StatusBadge m={m} />}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
