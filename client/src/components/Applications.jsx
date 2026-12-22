import { useEffect, useState } from 'react';
import { ArrowLeft, Check, CircleCheck, CircleAlert, Clock, Copy, ExternalLink, FileText, Loader2, RefreshCw, Search, Settings2, ShieldCheck, Trash2 } from 'lucide-react';
import { SECTIONS, FILE_KINDS, RECORD_KEYS, shown } from '../../../server/applicationForm.js';
import { AMRENT_CHECKS, screeningResult, missingResults } from '../../../server/screeningResult.js';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { usDate, usPhone } from '../lib/usFormat';
import ApplicationRules from './ApplicationRules';
import DateField from './DateField';
import Pager, { usePaged } from './Pager';

// Rental applications (server/applications.js): what applicants sent from /apply, the status of
// each background check, and the decision, which a person always makes.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke p-4';
const STATUS = { new: ['To review', 'bg-p3/15 text-p3'], approved: ['Approved', 'bg-ok/15 text-ok'], conditions: ['Approved with conditions', 'bg-warn/15 text-warn'], denied: ['Denied', 'bg-bad/15 text-bad'] };
const ORDER = { waiting_for_applicant: 'Waiting for the applicant to pay and fill in their part', pending: 'Checkr is working on it', completed: 'Finished', canceled: 'Canceled' };
const CHECK = { clear: ['Clear', CircleCheck, 'text-ok'], consider: ['Consider', CircleAlert, 'text-bad'], null: ['Waiting', Clock, 'text-mute'], missing: ['No result', CircleAlert, 'text-warn'] };
const RESULT = { canceled: 'canceled', waiting: 'waiting', review: 'consider', missing: 'results missing', income: 'clear, look at the income', clear: 'all clear' };
const INCOME = { good: [CircleCheck, 'bg-ok/15 text-ok'], warn: [CircleAlert, 'bg-warn/15 text-warn'], bad: [CircleAlert, 'bg-bad/15 text-bad'] }; // server/screeningResult.js incomeResult
const TONE = { review: 'font-medium text-bad', income: 'font-medium text-warn' };
// Takes milliseconds. An application's created_at is kept in seconds, so it is given here times 1000.
const when = (ms) => new Date(Number(ms)).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

const Badge = ({ status }) => <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;
const Field = ({ label, wide, children }) => <label className={`block ${wide ? 'sm:col-span-2' : ''}`}><span className="mb-1 block text-xs text-txt/80">{label}</span>{children}</label>;

// The master pastes Checkr's key here themselves, so it never goes through a chat (server/checkr.js).
function CheckrKey({ v, onSaved }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true); setError('');
    try { onSaved(await fn()); setKey(''); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const save = (e) => {
    e.preventDefault();
    const live = key.trim().startsWith('ckr_sk_live_');
    if (live && !confirm('Turn on real background checks?\n\nFrom now on, Send background check contacts the real person. They pay Checkr, and a real report comes back.')) return;
    run(() => api.put('/leasing/applications/settings/checkr', { key }));
  };
  const remove = () => confirm('Remove the key from JNRPro?\n\nNew background checks go back to how the server is set up. The key keeps working at Checkr until you turn it off there.')
    && run(() => api.del('/leasing/applications/settings/checkr'));
  return (
    <form onSubmit={save} className={`${CARD} space-y-3`}>
      <h3 className="font-medium">Checkr key</h3>
      <p className="text-sm text-mute">Create a live key on Checkr&rsquo;s website and paste it here yourself. Do not send it in a chat. It is kept encrypted and is never shown again.</p>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" aria-label="Checkr key" placeholder={v.checkr_key ? 'A key is saved. Paste a new one to replace it.' : 'ckr_sk_live_…'} maxLength={240} className={`${FIELD} min-w-0 flex-1 basis-64`} />
        <button disabled={busy || !key.trim()} className={PRIMARY}>{busy ? 'Checking…' : 'Save key'}</button>
        {v.checkr_key && <button type="button" disabled={busy} onClick={remove} className={PLAIN}>Remove</button>}
      </div>
    </form>
  );
}

/** What Checkr is asked for. The applicant pays it, so the smaller one is cheaper for them. */
const PACKAGES = [['complete', 'Complete', '$44.99', 'Criminal, evictions, credit and income'], ['essential', 'Essential', '$34.99', 'The same without the income check']];
function CheckrPackage({ v, onSaved }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pick = async (k) => { setBusy(true); setError(''); try { onSaved(await api.put('/leasing/applications/settings/package', { package: k })); } catch (e) { setError(e.message); } setBusy(false); };
  return (
    <div className={`${CARD} space-y-3`}>
      <h3 className="font-medium">Checkr package</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        {PACKAGES.map(([k, l, price, what]) => (
          <button key={k} disabled={busy} aria-pressed={v.checkr_package === k} onClick={() => pick(k)} className={`rounded-xl border p-3 text-left text-sm ${v.checkr_package === k ? 'border-p1 bg-p1/15' : 'border-stroke hover:bg-white/5'}`}>
            <span className="flex justify-between gap-2"><b className="font-medium">{l}</b><span>{price}</span></span><span className="mt-0.5 block text-xs text-mute">{what}</span>
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <p className="text-xs text-mute">Checkr&rsquo;s own prices in December 2026, paid by the applicant. Court fees can come on top. Checks already sent stay as they are.</p>
    </div>
  );
}

function Settings({ onClose }) {
  const [v, setV] = useState(null);
  const [error, setError] = useState('');
  const [several, setSeveral] = useState(false); // more than one property: each can have its own
  useEffect(() => {
    api.get('/leasing/applications/settings').then(setV).catch((e) => setError(e.message));
    api.get('/leasing/places').then((r) => setSeveral(r.length > 1)).catch(() => {});
  }, []);
  return (
    <div className="max-w-3xl space-y-4">
      <button onClick={onClose} className="flex items-center gap-1.5 text-sm text-mute hover:text-txt"><ArrowLeft size={16} /> Applications</button>
      {error && <p className="text-sm text-bad">{error}</p>}
      {several && <p className="rounded-xl bg-white/5 px-3 py-2 text-sm">These are the usual fees and rules, for every property that has none of its own. To give one property its own, open it in Properties and tap Application.</p>}
      {!v ? <Loader2 size={18} className="animate-spin text-mute" /> : (
        <>
          <ApplicationRules v={v} setV={setV} path="/leasing/applications/settings" />
          {'checkr_key' in v && <CheckrKey v={v} onSaved={(s) => setV({ ...v, checkr: s.checkr, checkr_key: s.checkr_key })} />}
          {'checkr_package' in v && <CheckrPackage v={v} onSaved={(s) => setV({ ...v, checkr_package: s.checkr_package })} />}
          <p className="text-xs text-mute">Background checks: {v.checkr === 'live' ? 'on, with the real Checkr account.' : v.checkr === 'test' ? 'practice mode. Results are made up and no one is contacted.' : 'not set up (the Checkr key is missing).'}</p>
        </>
      )}
    </div>
  );
}

/** The income line of the check: its color, then what it stands on. */
function Income({ name, income }) {
  const [Ico, tone] = INCOME[income.level];
  return (
    <li className="py-2">
      <div className="flex items-center gap-2"><span className="flex-1">{name}</span><span className={`flex items-center gap-1.5 rounded-full px-2.5 py-0.5 ${tone}`}><Ico size={15} /> {income.label}</span></div>
      {income.notes.length > 0 && <p className="mt-1 text-xs text-mute">{income.notes.join(' · ')}</p>}
    </li>
  );
}

// AmRent, whose site has no key to connect with: staff order there, with the applicant's details
// copied from here, and type back what the report says (server/applications.js saveAmrent).
const AMRENT = 'https://www.creditbureaureports.com/iconnect/login.html';
const SAYS = [['clear', 'Clear'], ['consider', 'Look closer'], ['none', 'Not in the report']];
/** The applicant's details in the order AmRent's own form asks for them. */
function forAmrent({ answers: a, phone, email }) {
  const other = (a.other_income || []).reduce((n, x) => n + (Number(x.amount) || 0), 0);
  return [['First name', a.first_name], ['Middle name', a.middle_name], ['Last name', a.last_name], ['Address', a.home_street], ['ZIP', a.home_zip], ['City', a.home_city], ['State', a.home_state],
    ['Date of birth', a.birth_date && usDate(a.birth_date)], ['Phone', phone && usPhone(phone)], ['Email', email],
    ...(a.has_prev === 'yes' ? [['Previous address', a.prev_street], ['Previous ZIP', a.prev_zip], ['Previous city', a.prev_city], ['Previous state', a.prev_state]] : []),
    ['Annual income', Number(a.job_income) > 0 && String(Math.round(a.job_income * 12))], ['Other income (monthly)', other > 0 && String(Math.round(other))]].filter(([, x]) => x);
}

function AmrentForm({ app, act, busy, onClose }) {
  const was = app.amrent;
  const [checks, setChecks] = useState(() => Object.fromEntries((was?.checks || []).map((c) => [c.key, c.status ?? 'none'])));
  const [score, setScore] = useState(was?.score ?? '');
  const [ref, setRef] = useState(was?.ref ?? '');
  const [copied, setCopied] = useState('');
  const copy = async (label, x) => { try { await navigator.clipboard.writeText(x); setCopied(label); } catch { setCopied(''); } };
  const save = (e) => { e.preventDefault(); act(async () => { const r = await api.post(`/leasing/applications/${app.id}/amrent`, { checks, score, ref: ref.trim() }); onClose(); return r; }); };
  return (
    <form onSubmit={save} className="space-y-4">
      <div className="space-y-2">
        <p className="text-sm font-medium">1. Order it at AmRent</p>
        <a href={AMRENT} target="_blank" rel="noreferrer" className={`${PRIMARY} w-full`}><ExternalLink size={15} /> Open AmRent</a>
        <p className="text-xs text-mute">Sign in, tick AmRent Report, TransUnion and AmRent, and copy these in. Ask {app.answers.first_name} for their Social Security number and type it only at AmRent, never here.</p>
        <ul className="divide-y divide-stroke/60 rounded-xl border border-stroke text-sm">
          {forAmrent(app).map(([label, x]) => (
            <li key={label} className="flex items-center gap-2 py-1 pl-3 pr-1">
              <span className="w-24 shrink-0 text-xs text-mute sm:w-32">{label}</span><span className="min-w-0 flex-1 break-words">{x}</span>
              <button type="button" onClick={() => copy(label, x)} aria-label={`Copy ${label}`} title="Copy" className={`grid size-8 shrink-0 place-items-center rounded-full hover:bg-white/10 ${copied === label ? 'text-ok' : 'text-mute'}`}>{copied === label ? <Check size={15} /> : <Copy size={15} />}</button>
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-3">
        <p className="text-sm font-medium">2. Type what the report says</p>
        {AMRENT_CHECKS.map(([k, label]) => (
          <div key={k} role="group" aria-label={label}>
            <p className="mb-1 text-xs text-txt/80">{label}</p>
            <div className="flex flex-wrap gap-1.5">
              {SAYS.map(([x, l]) => <button key={x} type="button" aria-pressed={checks[k] === x} onClick={() => setChecks({ ...checks, [k]: x })} className={`rounded-full border px-3 py-1.5 text-xs ${checks[k] === x ? (x === 'clear' ? 'border-ok/60 bg-ok/15 text-ok' : x === 'consider' ? 'border-bad/60 bg-bad/15 text-bad' : 'border-p1/60 bg-p1/15 text-txt') : 'border-stroke text-mute hover:bg-white/5'}`}>{l}</button>)}
            </div>
          </div>
        ))}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Credit score"><input inputMode="numeric" value={score} onChange={(e) => setScore(e.target.value)} maxLength={3} placeholder="Empty if none" className={FIELD} /></Field>
          <Field label="AmRent reference number"><input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={40} placeholder="Reference #" className={FIELD} /></Field>
        </div>
      </div>
      <div className="flex gap-2">
        <button disabled={busy || AMRENT_CHECKS.some(([k]) => !checks[k])} className={`${PRIMARY} flex-1`}>{busy ? 'Saving…' : 'Save the results'}</button>
        <button type="button" onClick={onClose} className={PLAIN}>Cancel</button>
      </div>
    </form>
  );
}

function AmrentResult({ app, act, busy, may, onEdit }) {
  const m = app.amrent;
  const remove = () => confirm(`Take AmRent's results off ${app.full_name}'s application? The report stays at AmRent.`) && act(() => api.del(`/leasing/applications/${app.id}/amrent`));
  return (
    <div className="space-y-2">
      <p className="text-sm text-mute">AmRent · typed in{m.by_name ? ` by ${m.by_name}` : ''} {when(m.at)}{m.ref ? ` · reference ${m.ref}` : ''}</p>
      <ul className="divide-y divide-stroke/60 text-sm">
        {m.checks.map((c) => { const [label, Ico, tone] = c.status ? CHECK[c.status] : CHECK.missing; return (
          <li key={c.key} className="flex items-center gap-2 py-2"><span className="flex-1">{c.label}{c.key === 'credit_report' && m.score ? <span className="text-mute"> · score {m.score}</span> : null}</span><span className={`flex items-center gap-1.5 ${tone}`}><Ico size={15} /> {c.status === 'consider' ? 'Look closer' : label}</span></li>
        ); })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <a href={AMRENT} target="_blank" rel="noreferrer" className={PLAIN}><ExternalLink size={15} /> The report at AmRent</a>
        {may && <button disabled={busy} onClick={onEdit} className={PLAIN}>Change</button>}
        {canDo('delete') && <button disabled={busy} onClick={remove} className={PLAIN}>Take off</button>}
      </div>
    </div>
  );
}

function Screening({ app, act, busy }) {
  const s = app.screening;
  const [amrent, setAmrent] = useState(false); // AmRent's form, open
  const gone = s ? missingResults(s) : [];
  // Sending one is adding, not editing: a property manager may send it without being able to change anything.
  const may = canDo('add');
  const send = () => confirm(`Send a background check to ${app.full_name}?\n\nCheckr will email ${app.email}. The applicant pays Checkr and enters their Social Security number on Checkr's page.`)
    && act(() => api.post(`/leasing/applications/${app.id}/screening`));
  return (
    <div className={`${CARD} space-y-3`}>
      <div className="flex items-center gap-2"><ShieldCheck size={17} className="text-p1" /><h3 className="flex-1 font-medium">Background check</h3>
        {s && <button disabled={busy} onClick={() => act(() => api.post(`/leasing/applications/${app.id}/screening/refresh`))} className={PLAIN}><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> Refresh</button>}
      </div>
      {amrent ? <AmrentForm app={app} act={act} busy={busy} onClose={() => setAmrent(false)} /> : app.amrent && <AmrentResult app={app} act={act} busy={busy} may={may} onEdit={() => setAmrent(true)} />}
      {s && (app.amrent || amrent) && <p className="border-t border-stroke pt-3 text-sm font-medium">Checkr</p>}
      {s && !s.live && <p className="rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn">Practice check: these results are made up. Do not decide from them.{s.replace && ' Send the real one below.'}</p>}
      {s && <p className="text-sm text-mute">{ORDER[s.status] || s.status} · sent {when(s.at)}</p>}
      {gone.length > 0 && <p className="rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn">{gone.length} of {s.checks.length} results came back empty. This is not an &ldquo;all clear&rdquo;: ask Checkr about the missing ones before you decide.</p>}
      {s && s.status !== 'canceled' && (
        <ul className="divide-y divide-stroke/60 text-sm">
          {s.checks.map((c) => { const [label, Ico, tone] = gone.includes(c) ? CHECK.missing : CHECK[c.status] || CHECK.null; if (c.key === 'income_verification' && s.income) return <Income key={c.key} name={c.label} income={s.income} />; return (
            <li key={c.key} className="flex items-center gap-2 py-2"><span className="flex-1">{c.label}{c.key === 'credit_report' && s.score ? <span className="text-mute"> · score {s.score}</span> : null}</span><span className={`flex items-center gap-1.5 ${tone}`}><Ico size={15} /> {label}</span></li>
          ); })}
        </ul>
      )}
      {s?.report && <a href={`/api/leasing/applications/${app.id}/report`} target="_blank" rel="noreferrer" className={PLAIN}><FileText size={15} /> Open the full report</a>}
      {!amrent && !app.amrent && may && (
        <div className="space-y-1">
          <button disabled={busy} onClick={() => setAmrent(true)} className={`${s?.live && s.status !== 'canceled' ? PLAIN : PRIMARY} w-full`}>Use AmRent</button>
          <p className="text-xs text-mute">You order it on AmRent&rsquo;s site and the office pays. It has no income check: look at their pay stubs.</p>
        </div>
      )}
      {!amrent && !app.amrent && (!s || s.status === 'canceled' || s.replace) && (may ? (
        <div className="space-y-1">
          <button disabled={busy} onClick={send} className={`${PLAIN} w-full`}>{s?.replace ? 'Send the real Checkr check' : 'Send with Checkr'}</button>
          <p className="text-xs text-mute">Checkr emails the applicant, who pays Checkr. The results come back here by themselves.</p>
        </div>
      ) : <p className="text-sm text-mute">Not sent yet. Your account needs Add to send it: ask the master.</p>)}
      {s ? <p className="text-xs text-mute">&ldquo;Consider&rdquo; means read the report. It is not a denial. The color on income only helps you look: green is enough and steady, yellow is look closer, red is not enough or not confirmed. You decide.</p>
        : (amrent || app.amrent) && <p className="text-xs text-mute">&ldquo;Look closer&rdquo; means read the report. It is not a denial. You decide.</p>}
    </div>
  );
}

const TICKS = [['got_id', 'Photo ID'], ['got_income', 'Income documents'], ['got_landlord', 'Landlord references'], ['got_employer', 'Employer verified'], ['got_guarantor', 'Guarantor or voucher paperwork']];
const BOXES = [['rent', 'Monthly rent for this apartment ($)', 'money'], ['fee_received', 'Application fee received ($)', 'money'], ['deposit_received', 'Application deposit received ($)', 'money'], ['payment_method', 'Payment method'], ['move_in_money', 'Security deposit and other move-in money ($)', 'money'],
  ['income_vs_rent', 'Monthly income compared with rent'], ['sign_by', 'Lease must be signed by', 'date'], ['notified_on', 'Applicant notified on', 'date'], ['notified_by', 'Notified how, and by whom'],
  ['adverse_sent_on', 'Adverse action notice sent on', 'date'], ['conditions', 'Conditions (extra deposit, guarantor…)'], ['comments', 'Comments']];

function Office({ app, act, busy, onProspects }) {
  const [v, setV] = useState(app.office);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const may = canDo('edit');
  // A practice check must not decide about anyone: say so once more as the decision is pressed.
  const practice = app.screening && !app.screening.live && app.screening.status !== 'canceled'
    ? `The background check on ${app.full_name} was only practice. Its results are made up, so do not count them.\n\n` : '';
  const decide = (decision, ask) => (!ask || confirm(ask)) && act(() => api.post(`/leasing/applications/${app.id}/decision`, { ...v, decision }));
  const owesNotice = (app.status === 'denied' || app.status === 'conditions') && (app.screening || app.amrent) && !app.office.adverse_sent_on;
  const makers = [app.screening && 'Checkr, Inc., 2261 Market Street, Ste 85488, San Francisco, CA 94114, hello-tenant@checkr.com', app.amrent && 'AmRent Consumer Assistance, PO Box 530091, Atlanta, GA 30353, (888) 898-6196'].filter(Boolean).join('; and ');
  return (
    <div className={`${CARD} space-y-4`}>
      <div className="flex items-center gap-2"><h3 className="flex-1 font-medium">Office use</h3><Badge status={app.status} /></div>
      {app.decided_at && <p className="text-xs text-mute">Decided {when(app.decided_at)}{app.decided_by_name ? ` by ${app.decided_by_name}` : ''}</p>}
      {owesNotice && <p className="rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn">If the background report played any part in this decision, the law requires an adverse action notice to the applicant. Nobody sends it for you. Send it, then fill in the date below. The notice must name the company that made the report: {makers}.</p>}
      <fieldset disabled={!may} className="space-y-4">
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">{TICKS.map(([k, l]) => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={!!v[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} className="size-4 accent-p1" />{l}</label>)}</div>
        <div className="grid gap-3 sm:grid-cols-2">
          {BOXES.map(([k, l, kind]) => <Field key={k} label={l}>{kind === 'date' ? <DateField value={v[k] || ''} onChange={set(k)} className={FIELD} /> : <input inputMode={kind === 'money' ? 'decimal' : undefined} value={v[k] ?? ''} onChange={set(k)} className={FIELD} />}</Field>)}
        </div>
      </fieldset>
      <p className="text-xs text-mute">Amounts here are notes for this application. Record the money in Leasing as you do now.</p>
      {may && (
        <div className="flex flex-wrap gap-2 border-t border-stroke pt-4">
          <button disabled={busy} onClick={() => act(() => api.put(`/leasing/applications/${app.id}`, v))} className={PLAIN}>Save notes</button>
          {app.status === 'new' ? (
            <>
              <button disabled={busy} onClick={() => decide('approved', `${practice}Approve ${app.full_name}? They are added to Prospects so you can make the lease.`)} className={PRIMARY}>Approve</button>
              <button disabled={busy} onClick={() => decide('conditions', practice && `${practice}Approve ${app.full_name} with conditions?`)} className={PLAIN}>Approve with conditions</button>
              <button disabled={busy} onClick={() => decide('denied', `${practice}Deny ${app.full_name}?`)} className={`${PLAIN} text-bad`}>Deny</button>
            </>
          ) : !app.leased && <button disabled={busy} onClick={() => decide('new', 'Take the decision back and review again?')} className={PLAIN}>Change decision</button>}
        </div>
      )}
      <p className="text-xs text-mute">The applicant gets a text only if that automatic text is switched on in Text messages. Otherwise, contact them yourself.</p>
      {app.prospect_id && (app.leased ? <p className="text-sm text-ok">A lease has been made.</p> : onProspects && <button onClick={onProspects} className={PLAIN}>Go to Prospects to make the lease</button>)}
    </div>
  );
}

function Answers({ app }) {
  const line = (f, v) => { const s = f.kind === 'date' ? usDate(v) : f.kind === 'phone' ? usPhone(v) : shown(f, v, [{ id: app.building_id, name: app.building }]); return s && <div key={f.key} className="grid gap-x-4 py-2 sm:grid-cols-[2fr_3fr]"><dt className="text-mute">{f.label}</dt><dd className="whitespace-pre-line break-words">{s}</dd></div>; };
  const a = app.answers;
  return SECTIONS.map((s) => {
    const rows = [...s.fields.map((f) => line(f, a[f.key])).filter(Boolean)];
    const list = s.list && a[s.list.key];
    if (s.key === 'history' && !a.history) rows.unshift(<div key="none" className="py-2">No box checked on the list, which means &ldquo;No&rdquo; to each one.</div>);
    if (s.key === 'history' && !RECORD_KEYS.some((k) => a[k])) rows.push(<div key="record" className="py-2 text-warn">Jail, prison, probation and parole: not asked when this person applied. Ask them.</div>);
    return (
      <section key={s.key} className={CARD}>
        <h3 className="mb-1 font-medium">{s.title}</h3>
        <dl className="divide-y divide-stroke/60 text-sm">{rows}</dl>
        {list?.map((r, i) => <div key={i} className="mt-2 rounded-xl border border-stroke px-3 text-sm"><p className="pt-2 text-xs text-mute">{s.list.title} {i + 1}</p><dl className="divide-y divide-stroke/60">{s.list.cols.map((c) => line(c, r[c.key]))}</dl></div>)}
        {!rows.length && !list && <p className="text-sm text-mute">Nothing listed.</p>}
      </section>
    );
  });
}

function Detail({ id, onClose, onProspects }) {
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (fn) => { setBusy(true); setError(''); try { setApp(await fn()); } catch (e) { setError(e.message); } setBusy(false); };
  useEffect(() => { act(() => api.get(`/leasing/applications/${id}`)); }, [id]);
  const remove = async () => {
    if (!confirm(`Delete ${app.full_name}'s application and its files? This cannot be undone.`)) return;
    try { await api.del(`/leasing/applications/${id}`); onClose(); } catch (e) { setError(e.message); }
  };
  return (
    <div className="space-y-4">
      <button onClick={onClose} className="flex items-center gap-1.5 text-sm text-mute hover:text-txt"><ArrowLeft size={16} /> Applications</button>
      {error && <p role="alert" className="rounded-xl bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}
      {!app ? !error && <Loader2 size={18} className="animate-spin text-mute" /> : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1"><h2 className="text-xl font-light">{app.full_name}</h2><p className="text-sm text-mute">{[app.reference, app.building, usPhone(app.phone), app.email].filter(Boolean).join(' · ')}</p></div>
            {canDo('delete') && <button onClick={remove} aria-label="Delete" title="Delete" className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><Trash2 size={16} /></button>}
          </div>
          <div className="grid items-start gap-4 xl:grid-cols-[3fr_2fr]">
            <div className="min-w-0 space-y-4 xl:order-2">
              <Screening app={app} act={act} busy={busy} />
              <Office key={`${app.status}${app.decided_at}`} app={app} act={act} busy={busy} onProspects={onProspects} />
              <div className={CARD}>
                <h3 className="mb-2 font-medium">Documents</h3>
                {app.files.map((f) => <a key={f.id} href={`/api/leasing/applications/files/${f.id}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 py-1.5 text-sm hover:text-p1"><FileText size={15} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{f.file_name}</span><span className="text-xs text-mute">{FILE_KINDS.find(([k]) => k === f.kind)?.[1]}</span></a>)}
              </div>
              <div className={`${CARD} space-y-1 text-sm`}>
                <h3 className="font-medium">Signature</h3>
                <p className="text-lg italic">{app.signature}</p>
                <p className="text-xs text-mute">Signed online {when(app.created_at * 1000)}{app.signed_ip ? ` from ${app.signed_ip}` : ''}. Agreed to the terms, the screening authorization and the approval rules.</p>
                <p className="text-xs text-mute">{'texts' in app.agreed ? (app.agreed.texts ? `Agreed to get texts${app.agreed.offers ? ', and offers by text' : ''}.` : app.agreed.offers ? 'Agreed to get offers by text only.' : 'Did not agree to get texts.') : 'Was not asked about texts.'}</p>
                <p className="text-xs text-mute">Fees shown: application ${app.agreed.application_fee}{app.agreed.application_fee_couple != null ? ` ($${app.agreed.application_fee_couple} for a couple)` : ''}, deposit ${app.agreed.application_deposit}, returned payment ${app.agreed.returned_fee}.</p>
              </div>
            </div>
            <div className="min-w-0 space-y-4"><Answers app={app} /></div>
          </div>
        </>
      )}
    </div>
  );
}

export default function Applications({ onProspects }) {
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null); // an id, or 'settings'
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (open == null) api.get('/leasing/applications').then(setRows).catch((e) => setError(e.message)); }, [open]);
  const words = q.trim().toLowerCase();
  const list = rows && rows.filter((a) => (!filter || a.status === filter) && (!words || [a.full_name, a.email, a.phone, a.reference, a.building].join(' ').toLowerCase().includes(words)));
  const paged = usePaged(list, [q, filter].join('|'));
  if (open === 'settings') return <Settings onClose={() => setOpen(null)} />;
  if (open) return <Detail id={open} onClose={() => setOpen(null)} onProspects={onProspects} />;
  const link = `${window.location.origin}/apply`; // one for every property: people pick their city there
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setError(`The link is ${link}`); } };
  const check = (s) => (!s ? 'Not sent' : `${s.live ? '' : 'Practice: '}${RESULT[screeningResult(s)]}`);
  const checkOf = (a) => a.amrent || a.screening; // AmRent's, when it was used

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <label className="relative block min-w-60 flex-1"><Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search applications" className={`${FIELD} pl-10`} /></label>
        <button onClick={copy} className={PLAIN}><Copy size={15} /> {copied ? 'Copied' : 'Copy form link'}</button>
        <button onClick={() => setOpen('settings')} className={PLAIN}><Settings2 size={15} /> Settings</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {[['', 'All'], ...Object.entries(STATUS).map(([k, [l]]) => [k, l])].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`rounded-full border px-3 py-1.5 text-xs transition ${filter === k ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:bg-white/5 hover:text-txt'}`}>{l} <span className="tabular-nums text-mute">{(rows || []).filter((a) => !k || a.status === k).length}</span></button>
        ))}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {!list ? !error && <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />
        : !list.length ? <p className="py-3 text-sm text-mute">{rows.length ? 'No applications match.' : 'No applications yet. Open the form in Settings, then send people the link.'}</p>
          : (
            <>
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {paged.rows.map((a) => (
                  <button key={a.id} onClick={() => setOpen(a.id)} className={`${CARD} text-left hover:border-p1/50`}>
                    <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="truncate font-medium">{a.full_name}</p><p className="truncate text-xs text-mute">{[a.reference, a.building].filter(Boolean).join(' · ')}</p></div><Badge status={a.status} /></div>
                    <dl className="mt-3 divide-y divide-stroke/60 border-t border-stroke text-sm">
                      {[['Received', when(a.created_at * 1000)], ['Move-in wanted', usDate(a.move_in_date)], ['Background check', check(checkOf(a)), checkOf(a) ? TONE[screeningResult(checkOf(a))] : '']].map(([l, x, tone = '']) => <div key={l} className="flex gap-4 py-2"><dt className="text-mute">{l}</dt><dd className={`min-w-0 flex-1 truncate text-right ${tone}`}>{x}</dd></div>)}
                    </dl>
                  </button>
                ))}
              </div>
              <Pager {...paged.pager} />
            </>
          )}
    </div>
  );
}
