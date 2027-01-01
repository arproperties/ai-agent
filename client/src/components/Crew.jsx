import { lazy, Suspense, useEffect, useState } from 'react';
import { fetched } from '../lib/update';
import { BellOff, BellRing, Check, CheckCheck, ClipboardCheck, HardHat, Loader2, MapPin, Navigation, Paperclip, Sparkles, TriangleAlert, Undo2, UserRound, Wrench } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { written } from '../lib/say';
import { usDate as fmt } from '../lib/usFormat';
import MakeReady from './MakeReady';
import Meaning from './Meaning';
import Page from './Page';
import { DayBar, WasThere, WhereLine } from './WhereLine';
import { clock, CrewPick, fileUrl, Moment, Pill, WorkOrderForm, WorkOrderView } from './WorkOrders';

// The property manager's screen over the cleaner and maintenance, both on one page: what each of them is doing right now,
// what nobody has taken, the units being made ready, and what they finished, with the photos, to look through. From here
// a job is given to somebody else, a phone is rung again, and work that is not right goes back. It reads itself again
// every half a minute, so it can stay open. Cut to the manager's own property by the server (server/crew.js).

const Where = lazy(() => fetched(() => import('./Where'), '/?leasing=crew')); // the map comes only when it is opened

const CARD = 'rounded-2xl border border-stroke bg-surface p-4';
const GO = 'flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const OUTLINE = 'flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5';
const SMALL = 'flex items-center gap-1.5 rounded-full border border-stroke/70 px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt';
const CHIP = (on) => `flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs sm:px-3.5 sm:text-sm ${on ? 'border-p1 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:text-txt'}`;
const TABS = [['now', 'Right now', HardHat], ['where', 'Where', MapPin], ['ready', 'Make ready', Sparkles], ['check', 'To check', ClipboardCheck]];
const KIND = { cleaner: ['Cleaner', Sparkles, 'from-fuchsia-400 to-pink-500'], maintenance: ['Maintenance', Wrench, 'from-sky-400 to-blue-500'] };
const title = (w) => [w.category || 'Repair', w.unit_no ? `Unit ${w.unit_no}` : w.area].join(' · ');
const took = (w) => (w.started_at && w.finished_at ? Math.max(1, Math.round((w.finished_at - w.started_at) / 60)) : 0);

/** One job, with what can be done about it from here. */
function Job({ w, onOpen, act, place }) {
  const [giving, setGiving] = useState(null);
  const say = w.stage === 'in_progress' ? (w.started_at ? `at work since ${clock(w.started_at)}` : 'at work') : w.stage === 'coming' ? `on the way since ${clock(w.coming_at)}, about ${w.coming_minutes} min`
    : w.stage === 'assigned' && w.assigned_user_id ? 'not accepted yet' : '';
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <button onClick={() => onOpen(w.id)} className="block w-full text-left">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-sm font-medium">{title(w)}</span><Pill w={w} /></span>
        <span className="mt-0.5 block text-xs text-mute">{[place && w.building, !w.assigned_user_id && w.assigned_to, say, w.scheduled_on && `for ${fmt(w.scheduled_on)}`, w.cleaning && w.before_photos + w.after_photos > 0 && `${w.before_photos} before, ${w.after_photos} after`].filter(Boolean).join(' · ')}</span>
        <span className="mt-1 block truncate text-sm text-txt/80" translate="no">{written(w.detail)}</span>
        <Meaning text={w.said?.detail} one className="!mt-0.5" />
      </button>
      {canDo('add') && (giving ? (
        <form onSubmit={(e) => { e.preventDefault(); act(() => api.post(`/leasing/work-orders/${w.id}/give`, giving)).then((ok) => ok && setGiving(null)); }} className="mt-2 space-y-2">
          <CrewPick buildingId={w.building_id} cleaning={w.cleaning} except={w.assigned_user_id} value={giving} onChange={setGiving} />
          <div className="flex gap-2"><button disabled={!String(giving.assigned_to || '').trim()} className={GO}><Check size={15} /> Give it to them</button><button type="button" onClick={() => setGiving(null)} className="rounded-full px-3 py-2 text-sm text-mute hover:bg-white/10">Cancel</button></div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {w.assigned_user_id && w.stage !== 'in_progress' && <button onClick={() => act(() => api.post(`/leasing/work-orders/${w.id}/remind`), (r) => (r.rang ? `${w.assigned_to}’s phone is ringing.` : { bad: `${w.assigned_to} has notifications off, so nothing rang. Call them, and ask them to turn notifications on in Riley.` }))} className={SMALL}><BellRing size={13} /> Ring again</button>}
          <button onClick={() => setGiving({})} className={SMALL}><UserRound size={13} /> {w.assigned_to ? 'Give to somebody else' : 'Give it to somebody'}</button>
        </div>
      ))}
    </li>
  );
}

function Person({ p, place, onOpen, act, now: clockNow, onWhere }) {
  const [name, Ico, tint] = KIND[p.job];
  const [all, setAll] = useState(false);
  const now = p.jobs[0];
  const state = now?.stage === 'in_progress' ? ['At work', 'bg-p1/15 text-p1'] : now?.stage === 'coming' ? ['On the way', 'bg-p2/15 text-p2'] : now ? [`${p.jobs.length} to do`, 'bg-warn/15 text-warn'] : ['Free', 'bg-ok/15 text-ok'];
  return (
    <section className={`min-w-0 ${CARD}`}>
      <div className="flex items-center gap-3">
        <span className={`grid size-11 shrink-0 place-items-center rounded-full bg-gradient-to-br text-white ${tint}`}><Ico size={20} /></span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="truncate font-medium" translate="no">{p.name}</span><span className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${state[1]}`}>{now?.stage === 'coming' && <Navigation size={11} />}{state[0]}</span></p>
          <p className="text-xs text-mute">{[name, place && p.properties.join(', ')].filter(Boolean).join(' · ')}</p>
        </div>
        <p className="shrink-0 text-right text-xs text-mute"><span className="block text-txt">{p.done_today} done today</span>{p.done_week} in 7 days</p>
      </div>
      {p.where && <div className="mt-3 space-y-2"><WhereLine p={p.where} now={clockNow} onClick={onWhere} /><DayBar parts={p.where.today.strip} from={p.where.today.from} now={clockNow} /></div>}
      {!p.rings && <p className="mt-3 flex items-start gap-2 rounded-xl bg-warn/10 px-3 py-2 text-xs"><BellOff size={14} className="mt-0.5 shrink-0 text-warn" /> Their phone does not ring yet. Ask them to open Riley on their phone and turn on notifications.</p>}
      {p.jobs.length > 0 ? <ul className="mt-4 divide-y divide-stroke/60 border-t border-stroke/60 pt-3">{(all ? p.jobs : p.jobs.slice(0, 4)).map((w) => <Job key={w.id} w={w} onOpen={onOpen} act={act} place={place} />)}</ul>
        : <p className="mt-3 text-sm text-mute">Nothing to do right now.</p>}
      {p.jobs.length > 4 && !all && <button onClick={() => setAll(true)} className={`${SMALL} mt-3`}>Show all {p.jobs.length}</button>}
    </section>
  );
}

/** Something finished: who did it, how long it took, the photos, and whether it is right. */
function Finished({ w, place, onOpen, act }) {
  const others = w.files.filter((f) => !f.moment);
  const pictures = others.filter((f) => /^image\//.test(f.file_mime || ''));
  const mins = took(w);
  const back = () => { const note = prompt('What has to be done again? They will read this.'); if (note?.trim()) act(() => api.post(`/leasing/work-orders/${w.id}/again`, { note }), `Sent back to ${w.assigned_to}.`); };
  return (
    <li className={`${CARD} space-y-3`}>
      <button onClick={() => onOpen(w.id)} className="block w-full text-left">
        <span className="block text-sm font-medium">{title(w)}</span>
        <span className="block text-xs text-mute">{[place && w.building, w.assigned_to, w.finished_at ? `done ${new Date(w.finished_at * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}` : `done ${fmt(w.done_on)}`, mins > 0 && (mins < 600 ? `took ${mins} min` : '')].filter(Boolean).join(' · ')}</span>
        {w.resolution && w.resolution !== 'Cleaned' && <span className="mt-1 block text-sm text-txt/80">{w.resolution}</span>}
        <Meaning text={w.said?.resolution} />
        {w.was && w.was.there !== null && <span className="mt-1.5 block"><WasThere was={w.was} /></span>}
      </button>
      {(w.before_photos > 0 || w.after_photos > 0) && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Moment files={w.files} moment="before" title="Before" />
          <Moment files={w.files} moment="after" title="After" />
        </div>
      )}
      {pictures.length > 0 && <div className="flex flex-wrap gap-2.5">{pictures.map((f) => <a key={f.id} href={fileUrl(f)} target="_blank" rel="noreferrer"><img src={fileUrl(f)} alt={f.file_name} loading="lazy" className="size-20 rounded-xl border border-stroke object-cover" /></a>)}</div>}
      {!w.files.length && <p className="flex items-center gap-1.5 text-xs text-mute"><Paperclip size={13} /> No photos</p>}
      {canDo('add') && (
        <div className="flex flex-wrap gap-2">
          <button onClick={() => act(() => api.put(`/leasing/work-orders/${w.id}`, { status: 'closed' }))} className={GO}><CheckCheck size={15} /> Looks good</button>
          <button onClick={back} className={OUTLINE}><Undo2 size={15} /> Not right: send back</button>
        </div>
      )}
    </li>
  );
}

export default function Crew({ onBack }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState(null);
  const [who, setWho] = useState(null); // whose day the map opens on
  const [open, setOpen] = useState(null); // a work order being looked at
  const [form, setForm] = useState(null); // { preset } for a new one, or { start } for one being changed
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const load = () => api.get('/leasing/crew').then((r) => { setD(r); setError(''); }).catch((e) => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, []);
  const act = async (fn, words = '') => { setError(''); setSaid(''); try { const r = await fn(); const say = typeof words === 'function' ? words(r) : words; if (say?.bad) setError(say.bad); else setSaid(say); const bad = say?.bad; await load(); if (bad) setError(bad); return true; } catch (e) { setError(e.message); return false; } };

  if (form) {
    const back = () => { setForm(null); load(); };
    return <Page title={form.start ? `Edit ${form.start.ref}` : form.preset ? 'Send the cleaner' : 'New repair'} onBack={back}>
      <WorkOrderForm start={form.start || null} preset={form.preset || null} onCancel={back} onDone={(w) => { setForm(null); setTab('now'); setSaid(w.assigned_to ? `Sent to ${w.assigned_to}.` : 'Saved. Nobody has it yet.'); load(); }} />
    </Page>;
  }
  if (open) return <WorkOrderView id={open} onBack={() => { setOpen(null); load(); }} onEdit={(w) => { setOpen(null); setForm({ start: w }); }} />;

  const place = d ? new Set([...d.people.flatMap((p) => p.properties), ...[...d.turns, ...d.loose, ...d.others, ...d.check].map((x) => x.building)]).size > 1 : false; // more than one property: each says which
  const wait = d ? { now: d.loose.length, ready: d.turns.filter((t) => !t.ready_at && !t.started_at).length, check: d.check.length } : {};
  const at = tab || (d && !wait.now && wait.ready ? 'ready' : 'now');
  const missing = d ? ['cleaner', 'maintenance'].filter((j) => !d.people.some((p) => p.job === j)) : [];
  return (
    <Page title="Crew" onBack={onBack} action={canDo('add') && (
      <div className="flex gap-2 max-sm:gap-1.5">
        <button onClick={() => setForm({ preset: { category: 'Cleaning' } })} className={`${GO} max-sm:px-3 max-sm:text-xs max-[430px]:[&>svg]:hidden`}><Sparkles size={15} /> Send the cleaner</button>
        <button onClick={() => setForm({})} className={`${OUTLINE} max-sm:px-3 max-sm:text-xs max-[430px]:[&>svg]:hidden`}><Wrench size={15} /> New repair</button>
      </div>
    )}>
      {error && <p className="mb-3 text-sm text-bad">{error}</p>}
      {!d ? !error && <Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" /> : (
        <div className={`space-y-4 ${at === 'where' ? '' : 'max-w-5xl'}`}>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {TABS.map(([k, name, Ico]) => <button key={k} onClick={() => { setTab(k); setWho(null); setSaid(''); }} aria-pressed={at === k} className={CHIP(at === k)}><Ico size={15} /> {name}{wait[k] > 0 && <span className="rounded-full bg-bad px-1.5 text-[11px] font-medium text-white">{wait[k]}</span>}</button>)}
          </div>
          {said && <p className="flex items-center gap-2 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-2.5 text-sm"><Check size={16} className="shrink-0 text-ok" /> {said}</p>}

          {at === 'now' && <>
            {d.loose.length > 0 && (
              <section className={`${CARD} border-warn/50`}>
                <p className="flex items-center gap-2 text-sm font-medium"><TriangleAlert size={16} className="text-warn" /> Nobody has these · {d.loose.length}</p>
                <ul className="mt-3 divide-y divide-stroke/60">{d.loose.map((w) => <Job key={w.id} w={w} onOpen={setOpen} act={act} place={place} />)}</ul>
              </section>
            )}
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
              {d.people.map((p) => <Person key={p.id} p={p} place={place} onOpen={setOpen} act={act} now={d.now} onWhere={() => { setWho(p.id); setTab('where'); }} />)}
              {missing.map((j) => (
                <section key={j} className="rounded-2xl border border-dashed border-stroke p-4">
                  <p className="text-sm font-medium">{j === 'cleaner' ? 'No cleaner has an account yet' : 'No maintenance person has an account yet'}</p>
                  <p className="mt-1 text-xs text-mute">{j === 'cleaner' ? 'The admin makes it in People (the gear menu): press Add, then pick Cleaner. After that every cleaning goes to them by itself.' : 'The admin makes it in Admin: press Add, then pick Maintenance. After that every repair goes to them by itself.'}</p>
                </section>
              ))}
            </div>
            {d.others.length > 0 && (
              <section className={CARD}>
                <p className="text-sm font-medium">With somebody else · {d.others.length}</p>
                <p className="text-xs text-mute">Vendors and others whose name was typed in. They have no account here.</p>
                <ul className="mt-3 divide-y divide-stroke/60">{d.others.map((w) => <Job key={w.id} w={w} onOpen={setOpen} act={act} place={place} />)}</ul>
              </section>
            )}
          </>}

          {at === 'where' && <Suspense fallback={<Loader2 size={18} className="mx-auto my-8 animate-spin text-mute" />}><Where key={who || 'all'} start={who} /></Suspense>}

          {at === 'ready' && <MakeReady turns={d.turns} onOpen={setOpen} onChange={load} />}

          {at === 'check' && (d.check.length
            ? <ul className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">{d.check.map((w) => <Finished key={w.id} w={w} place={place} onOpen={setOpen} act={act} />)}</ul>
            : <p className="rounded-2xl border border-dashed border-stroke px-4 py-6 text-center text-sm text-mute">Nothing to check. What they finish comes here, with the photos.</p>)}
        </div>
      )}
    </Page>
  );
}
