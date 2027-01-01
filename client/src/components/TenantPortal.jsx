import TalkBox from './TalkBox';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Ban, CheckCircle2, CircleAlert, Copy, FileText, Inbox, KeyRound, Loader2, Megaphone, MessageSquareText, Plus, RotateCcw, Search, Send, ShieldCheck, Smartphone, Trash2, Users } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { useSpots } from '../lib/at';
import { askFor } from '../lib/picked';
import { usDate, usDateOf, usPhone } from '../lib/usFormat';
import DateField from './DateField';
import Select from './Select';
import PlacePick from './PlacePick';

// The office's side of the tenant portal (server/portal.js): who has an account and how to invite
// them, what tenants have written (questions, renewal requests, notices to vacate), and the notices
// shown in tenants' portals. Repairs tenants report land in Work orders; documents are shown to a
// tenant from the lease's Documents (the eye button).

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke p-4';
const ACCESS = { none: ['No account', 'bg-white/10 text-mute'], invited: ['Invited', 'bg-p3/15 text-p3'], expired: ['Invite expired', 'bg-warn/15 text-warn'], active: ['Active', 'bg-ok/15 text-ok'], disabled: ['Turned off', 'bg-bad/15 text-bad'] };
const REQ = { open: ['Open', 'bg-warn/15 text-warn'], answered: ['Answered', 'bg-ok/15 text-ok'], closed: ['Closed', 'bg-white/10 text-mute'] };
const when = (secs) => (secs ? new Date(Number(secs) * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const Badge = ({ map, k }) => <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${map[k][1]}`}>{map[k][0]}</span>;

// ---------- accounts ----------

function Account({ id, onBack }) {
  const [a, setA] = useState(null);
  const [email, setEmail] = useState('');
  const [link, setLink] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.get(`/leasing/portal/accounts/${id}`).then((r) => { setA(r); setEmail(r.account?.email || r.tenant.email || ''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [id]);
  const act = async (fn) => {
    setBusy(true); setError(''); setNote('');
    try { await fn(); await load(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const full = (path) => `${window.location.origin}${path}`;
  const invite = () => act(async () => setLink(await api.post(`/leasing/portal/accounts/${id}/invite`, { email })));
  const text = () => confirm(`Text a new portal link to ${a.tenant.full_name} at ${usPhone(a.tenant.phone) || 'their phone'}?`)
    && act(async () => { const r = await api.post(`/leasing/portal/accounts/${id}/invite/text`, { email }); setLink(r); setNote(r.sms?.status === 'queued' ? 'The text is on its way.' : 'The text is written down, but sending texts is switched off, so it was not sent.'); });
  const copy = async () => { await navigator.clipboard.writeText(full(link.link)); setNote('Link copied. Send it to them by WhatsApp or text.'); };

  if (!a) return <div>{error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="animate-spin text-mute" />}</div>;
  const acc = a.account;
  const access = !acc ? 'none' : acc.status === 'disabled' ? 'disabled' : acc.status === 'active' ? 'active' : acc.invite_expires * 1000 < Date.now() ? 'expired' : 'invited';
  const lease = a.leases[0];
  return (
    <div className="max-w-3xl space-y-4">
      <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-mute hover:text-txt"><ArrowLeft size={16} /> Accounts</button>
      <div className={CARD}>
        <div className="flex flex-wrap items-center gap-2"><h2 className="flex-1 text-lg font-medium">{a.tenant.full_name}</h2><Badge map={ACCESS} k={access} /></div>
        <p className="mt-1 text-sm text-mute">{lease ? `Unit ${lease.unit_no}, ${lease.building} · ${usDate(lease.start_date)} to ${usDate(lease.end_date)}` : 'No lease'}{a.tenant.phone ? ` · ${usPhone(a.tenant.phone)}` : ''}</p>
        {acc && <p className="mt-1 text-xs text-mute">Signs in with {acc.email || 'their phone number'}{acc.last_login_at ? ` · last signed in ${when(acc.last_login_at)}` : ' · has not signed in yet'}{acc.app_at ? ` · app opened ${when(acc.app_at)}` : ''}{acc.notices ? ' · notifications on' : ''}{a.tenant.texts_ok ? ' · agreed to texts' : a.tenant.texts_stopped ? ' · stopped texts' : ' · has not agreed to texts'}</p>}
      </div>

      {access !== 'disabled' && canDo('add') && (
        <div className={`${CARD} space-y-3`}>
          <p className="font-medium">{access === 'active' ? 'Password link' : 'Invite to the portal'}</p>
          <p className="text-sm text-mute">{access === 'active'
            ? 'They can sign in with their phone number, and choose a new password by themselves in the app. Or make a link: they choose a new one with it, and the old one stops working.'
            : 'They can sign up by themselves in the app, with their phone number or with an email and a password. Or send a private link to choose a password: it works for 14 days. Nothing is emailed: send it yourself, or text it from here.'}</p>
          <label className="block"><span className="mb-1 block text-xs text-txt/80">Email they sign in with</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} className={FIELD} /></label>
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={invite} className={PRIMARY}><KeyRound size={15} /> Make link</button>
            {a.tenant.phone && <button disabled={busy} onClick={text} className={PLAIN}><MessageSquareText size={15} /> Text them a link</button>}
          </div>
          {link && (
            <div className="rounded-xl border border-stroke bg-white/[0.03] p-3 text-sm">
              <p className="break-all font-mono text-xs">{full(link.link)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2"><button onClick={copy} className={PLAIN}><Copy size={14} /> Copy</button><span className="text-xs text-mute">Works until {when(link.expires_at)}</span></div>
            </div>
          )}
        </div>
      )}
      {note && <p className="text-sm text-ok">{note}</p>}
      {error && <p className="text-sm text-bad">{error}</p>}

      <div className={`${CARD} space-y-2`}>
        <p className="flex items-center gap-2 font-medium"><ShieldCheck size={16} className="text-p1" /> Renters insurance</p>
        {!a.insurance ? <p className="text-sm text-mute">They have not added it in the portal.</p> : (
          <div className="text-sm">
            <p>{a.insurance.provider}{a.insurance.policy_no ? ` · policy ${a.insurance.policy_no}` : ''}</p>
            <p className="text-mute">{a.insurance.liability != null ? `Liability $${a.insurance.liability.toLocaleString('en-US')} · ` : ''}{a.insurance.expires_on ? `ends ${usDate(a.insurance.expires_on)}` : 'no end date given'}</p>
            {a.insurance.has_file && <a href={`/api/leasing/portal/accounts/${id}/insurance`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1.5 text-p3 hover:underline"><FileText size={14} /> {a.insurance.file_name}</a>}
          </div>
        )}
      </div>

      {acc && (canDo('edit') || canDo('delete')) && (
        <div className="flex flex-wrap justify-end gap-2">
          {canDo('delete') && <button disabled={busy} onClick={() => confirm(`Delete ${a.tenant.full_name}'s portal account? They are signed out at once and it cannot be undone. Their lease, payments and repairs stay. You can invite them again.`) && act(async () => { await api.del(`/leasing/portal/accounts/${id}`); setLink(null); setNote('The account is deleted.'); })} className={`${PLAIN} hover:text-bad`}><Trash2 size={15} /> Delete account</button>}
          {!canDo('edit') ? null : access === 'disabled'
            ? <button disabled={busy} onClick={() => act(() => api.post(`/leasing/portal/accounts/${id}/access`, { on: true }))} className={PLAIN}><RotateCcw size={15} /> Turn access back on</button>
            : <button disabled={busy} onClick={() => confirm(`Turn off ${a.tenant.full_name}'s portal access? They are signed out at once.`) && act(() => api.post(`/leasing/portal/accounts/${id}/access`, { on: false }))} className={`${PLAIN} hover:text-bad`}><Ban size={15} /> Turn access off</button>}
        </div>
      )}
    </div>
  );
}

// ---------- accounts tenants made, waiting for a yes ----------

const Same = ({ ok, children }) => <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${ok ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}`}>{ok ? <CheckCircle2 size={11} /> : <CircleAlert size={11} />} {children}</span>;

function Signup({ s, everybody, onDone }) {
  const [who, setWho] = useState(s.people[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const p = s.people.find((x) => x.id === Number(who)) || everybody.find((x) => x.id === Number(who));
  const same = s.people.find((x) => x.id === Number(who))?.same;
  const say = async (word, body) => { setBusy(true); setError(''); try { onDone(await api.post(`/leasing/portal/signups/${s.id}/${word}`, body)); } catch (e) { setError(e.message); setBusy(false); } };
  const name = (x) => x.name || x.full_name;
  const list = [...s.people.map((x) => [x.id, `${x.name}, unit ${x.unit}`]), ...everybody.filter((x) => x.unit_no && !s.people.some((y) => y.id === x.id)).map((x) => [x.id, `${x.full_name}, unit ${x.unit_no}`])];
  return (
    <div className={`${CARD} space-y-3`}>
      <div>
        <p className="font-medium">{s.name}</p>
        <p className="text-sm text-mute">Unit {s.unit_no}{s.place ? `, ${s.place}` : ''} · {usPhone(s.phone)} · {s.email} · {when(s.created_at)}</p>
      </div>
      <label className="block max-w-md"><span className="mb-1 block text-xs text-txt/80">Who is it?</span>
        <Select value={who} onChange={(e) => setWho(e.target.value)} placeholder="Nobody fits. Pick the tenant" options={list} className={FIELD} /></label>
      {p && same && <p className="flex flex-wrap gap-1.5">
        <Same ok={same.name}>{same.name ? 'Same name' : 'Another name'}</Same><Same ok={same.unit}>{same.unit ? 'Same unit' : 'Another unit'}</Same>
        <Same ok={same.phone}>{same.phone ? 'Same phone' : p.phone ? 'Another phone' : 'No phone on the lease'}</Same><Same ok={same.email}>{same.email ? 'Same email' : p.email ? 'Another email' : 'No email on the lease'}</Same>
      </p>}
      {s.sent && <p className="text-sm text-warn">A code went to the phone or email on their lease, and nobody has typed it in yet.</p>}
      {p && <p className="text-sm text-mute">{p.phone ? 'Anybody can type a name and a number. Call the number on their lease first:' : 'There is no number on their lease. Ask to see their ID first.'}{p.phone && <> <a href={`tel:+1${String(p.phone).replace(/\D/g, '').slice(-10)}`} className="text-p3 hover:underline">{name(p)}, {usPhone(p.phone)}</a></>}</p>}
      {p?.access === 'active' && <p className="text-sm text-warn">They already have an account. Yes gives it this email and password.</p>}
      {error && <p className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {canDo('add') && <button disabled={busy || !who} onClick={() => say('yes', { tenant_id: Number(who) })} className={PRIMARY}><CheckCircle2 size={15} /> Yes, let them in</button>}
        {canDo('edit') && <button disabled={busy} onClick={() => confirm(`Say no to ${s.name}? They cannot sign in, and are asked to call the office.`) && say('no')} className={PLAIN}><Ban size={15} /> No</button>}
      </div>
    </div>
  );
}

function Signups({ everybody, onSeen }) {
  const [rows, setRows] = useState([]);
  useEffect(() => { api.get('/leasing/portal/signups').then(setRows).catch(() => {}); }, []);
  if (!rows.length) return null;
  return (
    <div className="max-w-3xl space-y-3">
      <p className="font-medium">Waiting for your yes</p>
      <p className="text-sm text-mute">They made an account in the tenant app. Once you say yes they see their lease, their balance and their documents, so be sure it is them.</p>
      {rows.map((s) => <Signup key={s.id} s={s} everybody={everybody} onDone={(r) => { setRows(r); onSeen(); }} />)}
    </div>
  );
}

function Accounts({ onSeen }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [only, setOnly] = useState('');
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => { if (!open) api.get('/leasing/portal/accounts').then(setRows).catch((e) => setError(e.message)); }, [open, round]);
  if (open) return <Account id={open} onBack={() => setOpen(null)} />;
  const term = q.trim().toLowerCase();
  const shown = (rows || []).filter((r) => (!only || r.access === only) && (!term || [r.full_name, r.email, r.phone, r.unit_no, r.building].join(' ').toLowerCase().includes(term)));
  const count = (k) => (rows || []).filter((r) => r.access === k).length;
  return (
    <div className="space-y-3">
      <Signups everybody={rows || []} onSeen={() => { setRound(round + 1); onSeen(); }} />
      <p className="text-sm text-mute">Current tenants, and anyone who already has an account. They sign up by themselves in the Riley tenant app, with their phone number or with an email and a password. Open one to send a link instead.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[14rem] flex-1">
          <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, unit, building…" className={`${FIELD} pl-9`} />
        </label>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[['', 'All'], ['none', 'No account'], ['invited', 'Invited'], ['active', 'Active'], ['expired', 'Expired'], ['disabled', 'Off']].map(([k, l]) => (
            <button key={k} onClick={() => setOnly(k)} className={`rounded-full px-3 py-1.5 ${only === k ? 'bg-p1/20 text-p1' : 'border border-stroke/70 text-mute hover:text-txt'}`}>{l}{k && rows ? ` ${count(k)}` : ''}</button>
          ))}
        </div>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? <Loader2 size={18} className="animate-spin text-mute" /> : shown.length === 0 ? <p className="text-sm text-mute">Nobody here.</p> : (
        <div className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {shown.map((r) => (
            <button key={r.id} onClick={() => setOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{r.full_name}</p>
                <p className="truncate text-xs text-mute">{r.unit_no ? `Unit ${r.unit_no}, ${r.building}` : 'No lease'}{r.login ? ` · ${r.login}` : r.phone ? ` · ${usPhone(r.phone)}` : ' · no phone number'}{r.last_login_at ? ` · last in ${usDateOf(Number(r.last_login_at) * 1000)}` : ''}</p>
              </div>
              {r.insurance && <ShieldCheck size={15} className="shrink-0 text-ok" aria-label="Has renters insurance" />}
              {r.app_at && <Smartphone size={15} className="shrink-0 text-ok" aria-label="Has the app on their phone" />}
              <Badge map={ACCESS} k={r.access} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- requests ----------

function Request({ id, onBack }) {
  const [r, setR] = useState(null);
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.get(`/leasing/portal/requests/${id}`).then(setR).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [id]);
  const act = async (fn) => { setBusy(true); setError(''); try { setR(await fn()); } catch (e) { setError(e.message); } setBusy(false); };
  if (!r) return error ? <p className="text-sm text-bad">{error}</p> : <Loader2 size={18} className="animate-spin text-mute" />;
  return (
    <div className="max-w-3xl space-y-4">
      <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-mute hover:text-txt"><ArrowLeft size={16} /> Requests</button>
      <div className={CARD}>
        <div className="flex flex-wrap items-center gap-2"><h2 dir="auto" className="flex-1 text-lg font-medium">{r.subject}</h2><Badge map={REQ} k={r.status} /></div>
        <p className="mt-1 text-sm text-mute">{r.kind_name} · {r.tenant}{r.unit_no ? ` · Unit ${r.unit_no}, ${r.building}` : ''}{r.lease_ref ? ` · ${r.lease_ref}` : ''}</p>
        {r.kind === 'move_out' && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm">
            <span className="flex-1">Moving out on <b>{usDate(r.move_out_date)}</b>. {r.notice_date ? `Written on the lease (notice given ${usDate(r.notice_date)}).` : 'Not written on the lease yet.'}</span>
            {!r.notice_date && canDo('edit') && <button disabled={busy} onClick={() => act(() => api.post(`/leasing/portal/requests/${id}/notice`))} className={PRIMARY}><CheckCircle2 size={15} /> Write it on the lease</button>}
          </div>
        )}
      </div>
      <div className="space-y-2">
        {r.messages.map((m) => (
          <div key={m.id} className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${m.from_tenant ? 'border border-stroke' : 'ml-auto bg-p1/15'}`}>
            <p className="whitespace-pre-wrap">{m.body}</p>
            <p className="mt-1 text-[11px] text-mute">{m.from_tenant ? r.tenant : m.by || 'Office'} · {when(m.created_at)}</p>
          </div>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!r.reads && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-sm text-mute">They have no portal account any more, so they cannot read an answer here. Call or text them.</p>
          {canDo('edit') && <button type="button" disabled={busy} onClick={() => act(() => api.post(`/leasing/portal/requests/${id}/status`, { status: r.status === 'closed' ? 'open' : 'closed' }))} className={PLAIN}>{r.status === 'closed' ? 'Reopen' : 'Close'}</button>}
        </div>
      )}
      {r.reads && canDo('add') && (
        <form onSubmit={(e) => { e.preventDefault(); act(async () => { const x = await api.post(`/leasing/portal/requests/${id}/reply`, { message: reply }); setReply(''); return x; }); }} className="space-y-2">
          <TalkBox value={reply} onChange={(e) => setReply(e.target.value)} rows={3} maxLength={4000} placeholder={`Reply to ${r.tenant}. They read it in their portal.`} className={`${FIELD} resize-none`} />
          <div className="flex flex-wrap justify-end gap-2">
            {canDo('edit') && <button type="button" disabled={busy} onClick={() => act(() => api.post(`/leasing/portal/requests/${id}/status`, { status: r.status === 'closed' ? 'open' : 'closed' }))} className={PLAIN}>{r.status === 'closed' ? 'Reopen' : 'Close'}</button>}
            <button disabled={busy || !reply.trim()} className={PRIMARY}><Send size={15} /> Send reply</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Requests({ onSeen }) {
  const [rows, setRows] = useState(null);
  const [status, setStatus] = useState('active');
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { if (!open) { api.get(`/leasing/portal/requests?status=${status}`).then(setRows).catch((e) => setError(e.message)); onSeen?.(); } }, [open, status]);
  if (open) return <Request id={open} onBack={() => setOpen(null)} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5 text-xs">
        {[['active', 'Not closed'], ['open', 'Open'], ['answered', 'Answered'], ['closed', 'Closed'], ['', 'All']].map(([k, l]) => (
          <button key={k} onClick={() => setStatus(k)} className={`rounded-full px-3 py-1.5 ${status === k ? 'bg-p1/20 text-p1' : 'border border-stroke/70 text-mute hover:text-txt'}`}>{l}</button>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!rows ? <Loader2 size={18} className="animate-spin text-mute" /> : rows.length === 0 ? <p className="text-sm text-mute">Nothing here. Questions, renewal requests and notices to vacate that tenants send from their portal come here. Repairs go to Work orders.</p> : (
        <div className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {rows.map((r) => (
            <button key={r.id} onClick={() => setOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5">
              {r.staff_unread && <span className="size-2 shrink-0 rounded-full bg-p1" aria-label="New" />}
              <div className="min-w-0 flex-1">
                <p dir="auto" className={`truncate ${r.staff_unread ? 'font-semibold' : 'font-medium'}`}>{r.subject}</p>
                <p className="truncate text-xs text-mute">{r.kind_name} · {r.tenant}{r.unit_no ? ` · Unit ${r.unit_no}, ${r.building}` : ''} · {when(r.updated_at)}</p>
              </div>
              <Badge map={REQ} k={r.status} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- notices ----------

function Notices() {
  const [rows, setRows] = useState(null);
  const [places, setPlaces] = useState({ buildings: [], leases: [] });
  const [v, setV] = useState({ title: '', body: '', to: 'all', place: '', booking_id: '', until: '' });
  const spots = useSpots();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api.get('/leasing/portal/announcements').then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); api.get('/leasing/portal/places').then(setPlaces).catch(() => {}); }, []);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const post = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.post('/leasing/portal/announcements', { title: v.title, body: v.body, until: v.until || null,
        ...(v.to === 'building' ? askFor(v.place) : {}), booking_id: v.to === 'lease' ? v.booking_id : null });
      setV({ title: '', body: '', to: 'all', place: '', booking_id: '', until: '' });
      await load();
    } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const remove = async (a) => { if (!confirm(`Take down "${a.title}"?`)) return; try { await api.del(`/leasing/portal/announcements/${a.id}`); load(); } catch (e) { setError(e.message); } };
  return (
    <div className="max-w-3xl space-y-4">
      {canDo('add') && (
        <form onSubmit={post} className={`${CARD} space-y-3`}>
          <p className="font-medium">New notice</p>
          <p className="text-xs text-mute">Shown on the home page of the tenant portal. To text people as well, use Text messages.</p>
          <input value={v.title} onChange={set('title')} maxLength={150} placeholder="Title, e.g. Water off on Tuesday" className={FIELD} />
          <TalkBox value={v.body} onChange={set('body')} rows={4} maxLength={4000} placeholder="What tenants need to know" className={`${FIELD} resize-none`} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Select value={v.to} onChange={set('to')} options={[['all', places.limited ? 'Every tenant of my properties' : 'Every tenant'], ['building', 'One property or building'], ['lease', 'One tenant']]} aria-label="Who sees it" className={FIELD} />
            {v.to === 'building' && <PlacePick value={v.place} onChange={set('place')} spots={spots} must placeholder="Choose the property" className={FIELD} />}
            {v.to === 'lease' && <Select value={v.booking_id} onChange={set('booking_id')} options={places.leases.map((l) => [String(l.id), l.label])} placeholder="Choose the tenant" aria-label="Tenant" className={FIELD} />}
          </div>
          <label className="block max-w-xs"><span className="mb-1 block text-xs text-txt/80">Show until (optional)</span><DateField value={v.until} onChange={set('until')} className={FIELD} /></label>
          {error && <p className="text-sm text-bad">{error}</p>}
          <div className="flex justify-end"><button disabled={busy} className={PRIMARY}><Plus size={15} /> Post notice</button></div>
        </form>
      )}
      {!rows ? <Loader2 size={18} className="animate-spin text-mute" /> : rows.length === 0 ? <p className="text-sm text-mute">No notices yet.</p> : (
        <div className="divide-y divide-stroke/60 rounded-2xl border border-stroke">
          {rows.map((a) => (
            <div key={a.id} className={`flex items-start gap-3 px-4 py-3 ${a.past ? 'opacity-60' : ''}`}>
              <Megaphone size={16} className="mt-0.5 shrink-0 text-p1" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{a.title}</p>
                <p className="whitespace-pre-wrap text-sm text-txt/80">{a.body}</p>
                <p className="mt-1 text-xs text-mute">{a.booking_id ? `To ${a.tenant}, Unit ${a.unit_no}` : a.building_id ? `To ${a.building}` : a.places ? `To ${a.places}` : 'To every tenant'} · {when(a.created_at)}{a.by ? ` · ${a.by}` : ''}{a.until ? ` · until ${usDate(a.until)}` : ''}{a.past ? ' · no longer shown' : ''}</p>
              </div>
              {!a.shared && canDo('delete') && <button onClick={() => remove(a)} aria-label={`Take down ${a.title}`} className="grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><Trash2 size={15} /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function TenantPortal() {
  const [tab, setTab] = useState('requests');
  const [waiting, setWaiting] = useState(0);
  const [signups, setSignups] = useState(0);
  const first = useRef(true);
  const look = () => api.get('/leasing/portal/summary').then((r) => {
    setWaiting(r.waiting); setSignups(r.signups);
    if (first.current && !r.waiting && r.signups) setTab('accounts'); // what they came for
    first.current = false;
  }).catch(() => {});
  useEffect(() => { look(); }, [tab]);
  const tabs = [['requests', 'Requests', Inbox], ['accounts', 'Accounts', Users], ['notices', 'Notices', Megaphone]];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-4 border-b border-stroke text-sm">
          {tabs.map(([k, l, Ico]) => (
            <button key={k} onClick={() => setTab(k)} className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2 pt-1 ${tab === k ? 'border-p1 text-txt' : 'border-transparent text-mute hover:text-txt'}`}>
              <Ico size={15} /> {l}{(k === 'requests' ? waiting : k === 'accounts' ? signups : 0) > 0 && <span className="rounded-full bg-p1 px-1.5 text-[10px] text-white">{k === 'requests' ? waiting : signups}</span>}
            </button>
          ))}
        </div>
        <a href="/portal" target="_blank" rel="noreferrer" className="ml-auto text-xs text-p3 hover:underline">Tenants sign in at {window.location.host}/portal</a>
      </div>
      {tab === 'requests' ? <Requests onSeen={look} /> : tab === 'accounts' ? <Accounts onSeen={look} /> : <Notices />}
    </div>
  );
}
