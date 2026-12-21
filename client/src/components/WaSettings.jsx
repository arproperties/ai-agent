import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { chatScript, example, scriptHtml } from '../lib/waScript';
import { WordRules } from './WaRules';

// The WhatsApp inbox's Script screen (server/waAssistant.js): the rent assistant's chat, read and changed in one
// place, with the apartments it offers and the questions it asks. Below it, the people who left their details.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';
const SMALL = 'glass w-24 rounded-xl px-3 py-2 outline-none focus:border-p1/70';
const BTN = 'rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40';
const ICON = 'grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 disabled:opacity-30';
const ADD = 'flex items-center gap-1 text-sm text-mute disabled:opacity-40';

function Part({ title, note, children }) {
  return (
    <section className="space-y-2 rounded-2xl bg-white/5 p-4">
      <h3 className="font-medium">{title}</h3>
      {note && <p className="text-sm text-mute">{note}</p>}
      {children}
    </section>
  );
}

const Guest = ({ children }) => (
  <div className="flex justify-end"><div className="rounded-2xl bg-p1/30 px-3.5 py-2 text-sm italic">{children}</div></div>
);

/** One thing the assistant says. It reads with example names and prices; the pencil shows the words to change. */
function Bubble({ label, vars, shown, value, onChange }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-[85%]">
      <div className="mb-0.5 text-xs text-mute">{label}</div>
      {open ? (
        <>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <textarea autoFocus value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => setOpen(false)} rows={3} maxLength={1000} aria-label={label} className={FIELD} />
          {vars && <div className="text-xs text-mute">Keep the words in braces: {vars}</div>}
        </>
      ) : (
        <button type="button" onClick={() => setOpen(true)} aria-label={`Change: ${label}`} className="flex w-full items-start gap-2 whitespace-pre-wrap rounded-2xl bg-white/10 px-3.5 py-2 text-left text-sm hover:bg-white/15">
          <span className="min-w-0 flex-1">{shown.trim() || <span className="text-mute">Nothing yet, tap to write it</span>}</span>
          <Pencil size={14} className="mt-1 shrink-0 text-mute" />
        </button>
      )}
    </div>
  );
}

// ---- the apartments, typed where the guest would choose one -------------------------------------------------------
const BLANK = { label: '', building: '', size_sqft: '', monthly_rent: '', nightly_rate: '', active: true };

function Apartments({ rows, onChange }) {
  const set = (i, patch) => onChange(rows.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const input = (a, i, key, label, cls, numeric) => (
    <label className={`text-xs text-mute ${cls}`}>{label}
      <input value={a[key]} onChange={(e) => set(i, { [key]: e.target.value })} inputMode={numeric ? 'numeric' : undefined} className={`${FIELD} mt-0.5 text-white`} />
    </label>
  );
  return (
    <div className="space-y-2 rounded-xl border border-white/10 p-3">
      <div className="text-sm font-medium">Apartments and studios</div>
      {!rows.length && <p className="text-sm text-mute">None yet. The assistant says nothing is available until you add one.</p>}
      {rows.map((a, i) => (
        <div key={a.id ?? `new${a.key}`} className="flex flex-wrap items-end gap-2 rounded-xl bg-white/5 p-2">
          <label className="flex items-center gap-1.5 pb-2.5 text-sm"><input type="checkbox" checked={a.active} onChange={(e) => set(i, { active: e.target.checked })} />Open</label>
          {input(a, i, 'label', 'Name the guest sees', 'min-w-36 flex-1')}
          {input(a, i, 'monthly_rent', 'Per month (AED)', 'w-24', true)}
          {input(a, i, 'nightly_rate', 'Per night (AED)', 'w-24', true)}
          {input(a, i, 'building', 'Building', 'w-24')}
          {input(a, i, 'size_sqft', 'Sq ft', 'w-16', true)}
          <button type="button" onClick={() => window.confirm(`Remove "${a.label || 'this one'}"?`) && onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${a.label}`} className={ICON}><Trash2 size={16} /></button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, { ...BLANK, key: Date.now() }])} className={ADD}><Plus size={16} />Add apartment or studio</button>
      <p className="text-xs text-mute">Untick Open when one is full. The monthly price is for a 12-month contract. A nightly price of 0 means reception confirms it.</p>
    </div>
  );
}

// ---- the questions ------------------------------------------------------------------------------------------------
const TYPES = [['text', 'Any words'], ['number', 'A number'], ['date', 'A date'], ['eid', 'Emirates ID'], ['choice', 'Pick from choices']];

function Questions({ list, onChange }) {
  const set = (i, patch) => onChange(list.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i, by) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <>
      {!list.length && <p className="text-sm text-mute">No questions: it thanks them as soon as it has their name.</p>}
      {list.map((q, i) => (
        <div key={i} className="space-y-2 rounded-xl bg-white/5 p-3">
          <textarea value={q.text} onChange={(e) => set(i, { text: e.target.value })} rows={2} maxLength={500} aria-label={`Question ${i + 1}`} placeholder="When would you like to move in?" className={FIELD} />
          <div className="flex items-center gap-2">
            <select value={q.type} onChange={(e) => set(i, { type: e.target.value })} aria-label={`Answer type of question ${i + 1}`} className={`${FIELD} flex-1`}>
              {TYPES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
            <button type="button" onClick={() => move(i, -1)} disabled={!i} aria-label={`Move question ${i + 1} up`} className={ICON}><ArrowUp size={16} /></button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} aria-label={`Move question ${i + 1} down`} className={ICON}><ArrowDown size={16} /></button>
            <button type="button" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label={`Delete question ${i + 1}`} className={ICON}><Trash2 size={16} /></button>
          </div>
          {q.type === 'choice' && (
            <input value={(q.options || []).join(',')} onChange={(e) => set(i, { options: e.target.value.split(',') })} aria-label={`Choices of question ${i + 1}`} placeholder="Choices, separated by commas: Yes, No" className={FIELD} />
          )}
        </div>
      ))}
      <button type="button" onClick={() => onChange([...list, { text: '', type: 'text', options: [] }])} disabled={list.length >= 10} className={ADD}><Plus size={16} />Add a question</button>
    </>
  );
}

// ---- the people who left their details ----------------------------------------------------------------------------
const when = (at) => new Date(Number(at) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Leads({ rows }) {
  return (
    <details className="rounded-2xl bg-white/5 p-4">
      <summary className="cursor-pointer font-medium">People who left their details ({rows.length})</summary>
      <div className="mt-2 space-y-2">
        {!rows.length && <p className="text-sm text-mute">No one yet.</p>}
        {rows.map((l) => (
          <div key={l.id} className="rounded-2xl bg-white/5 px-4 py-3">
            <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{l.name}</span><span className="text-xs text-mute">{when(l.created_at)}</span></div>
            <div className="text-sm text-mute">{[`+${l.phone}`, l.emirates_id].filter(Boolean).join(' · ')}</div>
            <div className="text-sm">{l.apartment} · {l.mode === 'night' ? `${l.nights} night(s) from ${l.move_in}, AED ${l.agreed} / night` : `${l.months} months, AED ${l.agreed} / month (asked ${l.asking})`}</div>
            {l.answers.map((a, i) => <div key={i} className="text-sm text-mute">{a.question} <span className="text-white">{a.answer}</span></div>)}
          </div>
        ))}
      </div>
    </details>
  );
}

// ---- the script ---------------------------------------------------------------------------------------------------
const NIGHT = { price: 'AED 300', total: 'AED 900' };
// What the guest does and what the assistant says back, in the order a chat goes. [guest] or [key, example values]
const MONTH_FLOW = ['>By the month', 'ask_months', '>12', 'quote_month', 'best_12', '>7000', ['counter_month', { price: 'AED 7,900' }], '>7000', ['final_month', { price: 'AED 7,850' }], '>8500', 'deal_month', '>Accept', ['accepted_month', { price: 'AED 7,850' }]];
const NIGHT_FLOW = ['>By the night', 'ask_checkin', '>25/12/2026', 'ask_checkout', '>28/12/2026', 'ask_guests', '>2', ['quote_night', NIGHT], '>200', ['counter_night', { price: 'AED 250', total: 'AED 750' }], '>200', ['final_night', { price: 'AED 230', total: 'AED 690' }], '>350', ['deal_night', NIGHT], '>Accept', ['accepted_night', { price: 'AED 230', total: 'AED 690' }], 'night_tbc'];
const END_FLOW = ['thanks', '>No, thank you', 'decline', '>stop', 'ended', '>Can I talk to someone?', 'reception'];
const PLACED = ['hello', 'hello_none', 'picked', ...[...MONTH_FLOW, ...NIGHT_FLOW, ...END_FLOW].map((x) => (Array.isArray(x) ? x[0] : x))];

/** Agent 1. Its switch is always shown; the script, apartments and questions open under it. */
export function Booking() {
  const [s, setS] = useState(null);
  const [auto, setAuto] = useState(null);
  const [scripts, setScripts] = useState(null);
  const [edited, setEdited] = useState({});
  const [questions, setQuestions] = useState(null);
  const [apts, setApts] = useState(null);
  const [kept, setKept] = useState([]); // the apartments as saved, to know which were changed or removed
  const [leads, setLeads] = useState([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState([]);
  const [ruleNote, setRuleNote] = useState('');
  const load = async () => {
    try {
      const [rent, wa, sc, qs, ap, ld] = await Promise.all(['rent/settings', 'settings', 'rent/scripts', 'rent/questions', 'rent/apartments', 'rent/leads'].map((p) => api.get(`/wa-inbox/${p}`)));
      setS(rent); setAuto({ on: wa.autoReplyOn, text: wa.autoReplyText || '' }); setScripts(sc.scripts); setEdited({});
      setQuestions(qs.questions); setApts(ap.apartments); setKept(ap.apartments); setLeads(ld.leads);
    } catch (e) { setMsg(e.message); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { api.get('/wa-inbox/rent/rules').then((d) => setRules(d.rules || [])).catch((e) => setRuleNote(e.message)); }, []);
  const saveRules = async () => {
    try {
      const { alertPhone, alertNear, alertNearNight, alertTemplate, alertLang, alertSend } = s;
      await api.put('/wa-inbox/rent/settings', { alertPhone, alertNear, alertNearNight, alertTemplate, alertLang, alertSend });
      await api.put('/wa-inbox/rent/rules', { rules });
      setRules((await api.get('/wa-inbox/rent/rules')).rules);
      setRuleNote('Saved.');
    } catch (e) { setRuleNote(e.message); }
  };
  if (!s || !auto || !scripts || !questions || !apts) return msg ? <p className="text-sm text-red-300">{msg}</p> : <Loader2 className="animate-spin text-mute" />;

  const texts = Object.fromEntries(scripts.map((t) => [t.key, edited[t.key] ?? t.text]));
  const meta = Object.fromEntries(scripts.map((t) => [t.key, t]));
  const setText = (key) => (v) => setEdited((e) => ({ ...e, [key]: v }));
  const label = apts.find((a) => a.active && a.label)?.label;
  const says = (item, at) => {
    const [key, more] = Array.isArray(item) ? item : [item, {}];
    if (key.startsWith('>')) return <Guest key={`g${at}`}>{key.slice(1)}</Guest>;
    const t = meta[key];
    if (!t) return null;
    return <Bubble key={key} label={t.label} vars={t.vars} value={texts[key]} onChange={setText(key)}
      shown={example(texts, s, texts[key], { ...(label ? { label } : {}), ...more })} />;
  };

  // apartments first: each one saved gets its id at once, so a second Save after a mistake does not add it twice
  const saveApartments = async () => {
    for (const gone of kept.filter((k) => !apts.some((a) => a.id === k.id))) await api.del(`/wa-inbox/rent/apartments/${gone.id}`);
    setKept((k) => k.filter((x) => apts.some((a) => a.id === x.id)));
    for (const a of apts) {
      try {
        if (!a.id) {
          const { id } = await api.post('/wa-inbox/rent/apartments', a);
          setApts((list) => list.map((x) => (x === a ? { ...a, id } : x)));
          setKept((k) => [...k, { ...a, id }]);
        } else if (JSON.stringify(a) !== JSON.stringify(kept.find((k) => k.id === a.id))) {
          await api.put(`/wa-inbox/rent/apartments/${a.id}`, a);
        }
      } catch (err) { throw new Error(`${a.label || 'New apartment'}: ${err.message}`); }
    }
  };
  const saveAll = async (e) => {
    e.preventDefault();
    setMsg('');
    setBusy(true);
    try {
      await saveApartments();
      await api.put('/wa-inbox/settings', { autoReplyOn: auto.on, autoReplyText: auto.text });
      await api.put('/wa-inbox/rent/settings', s);
      await api.put('/wa-inbox/rent/questions', { questions });
      if (Object.keys(edited).length) await api.put('/wa-inbox/rent/scripts', { texts: edited });
      await load();
      setMsg('Saved.');
    } catch (err) { setMsg(err.message); }
    setBusy(false);
  };
  // the switch takes effect at once, open or closed
  const turn = async (on) => {
    setMsg('');
    try { await api.put('/wa-inbox/rent/settings', { on }); setS((v) => ({ ...v, on })); } catch (err) { setMsg(err.message); }
  };
  const setRent = (k) => (e) => setS((v) => ({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const drops = (key, what) => {
    const [first = '', second = ''] = String(s[key]).split(',');
    const set = (a, b) => setS((v) => ({ ...v, [key]: `${a},${b}` }));
    return (
      <div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
        {what} drops AED <input value={first} onChange={(e) => set(e.target.value, second)} inputMode="numeric" aria-label={`${what}: first drop`} className={SMALL} />
        then AED <input value={second} onChange={(e) => set(first, e.target.value)} inputMode="numeric" aria-label={`${what}: second drop`} className={SMALL} />
      </div>
    );
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([scriptHtml(chatScript({ texts, settings: s, greeting: auto, questions, apartments: apts }))], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'whatsapp-script.html';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-2xl bg-white/5 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1 font-medium">1. Booking agent <span className="text-sm font-normal text-mute">rent enquiries</span></div>
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={s.on} onChange={(e) => turn(e.target.checked)} />Automatic reply</label>
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="text-sm underline">{open ? 'Close script' : 'Edit script'}</button>
        </div>
        <p className="text-sm text-mute">Offers your apartments, quotes and negotiates a price, and takes the client's details. It does not create the booking.</p>
        <div className="space-y-2 rounded-xl border border-white/10 p-3 text-sm">
          <label className="flex flex-wrap items-center gap-2">Manager's WhatsApp number<input value={s.alertPhone} onChange={setRent('alertPhone')} inputMode="tel" placeholder="971501234567" className="glass w-48 rounded-xl px-3 py-2 outline-none focus:border-p1/70" /></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!s.alertSend} onChange={setRent('alertSend')} />Send to the manager on WhatsApp</label>
          <p className="text-xs text-mute">New requests, clients stuck just under your final price, and a summary at 5 pm (or when the manager sends the word summary). Unticked, they are only kept here in Reem, under Messages in this number's chat.</p>
          <div className="flex flex-wrap items-center gap-2">Stuck means within AED<input value={s.alertNear} onChange={setRent('alertNear')} inputMode="numeric" aria-label="Near the monthly price" className={SMALL} />a month, or AED<input value={s.alertNearNight} onChange={setRent('alertNearNight')} inputMode="numeric" aria-label="Near the nightly price" className={SMALL} />a night</div>
          <div className="flex flex-wrap items-center gap-2">Meta template<input value={s.alertTemplate} onChange={setRent('alertTemplate')} placeholder="booking_alert" className="glass w-44 rounded-xl px-3 py-2 outline-none focus:border-p1/70" />language<input value={s.alertLang} onChange={setRent('alertLang')} aria-label="Template language" className={SMALL} /></div>
          <p className="text-xs text-mute">Needed to reach the number when it has not written to you in the last 24 hours.</p>
        </div>
        <WordRules list={rules} onChange={(next) => { setRules(next); setRuleNote(''); }} />
        <div className="flex items-center gap-3">
          <button type="button" onClick={saveRules} className={BTN}>Save</button>
          {ruleNote && <span className="text-sm text-mute">{ruleNote}</span>}
        </div>
        {!open && msg && <p className="text-sm text-red-300">{msg}</p>}
      </section>
      {open && (<>
      <form onSubmit={saveAll} className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white/5 p-4">
          <label className="flex items-center gap-2 text-sm">Its name<input value={s.assistant} onChange={setRent('assistant')} className="glass w-32 rounded-xl px-3 py-2 outline-none focus:border-p1/70" /></label>
          <label className="flex items-center gap-2 text-sm">Reception phone<input value={s.receptionPhone} onChange={setRent('receptionPhone')} className="glass w-44 rounded-xl px-3 py-2 outline-none focus:border-p1/70" /></label>
          <button type="button" onClick={download} className="ml-auto text-sm underline">Download HTML</button>
        </div>

        <Part title="Greeting" note="Sent when a guest writes and nobody has written to them for 12 hours.">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={auto.on} onChange={(e) => setAuto({ ...auto, on: e.target.checked })} />Send it automatically</label>
          <Guest>Hi</Guest>
          <Bubble label="Greeting" shown={auto.text} value={auto.text} onChange={(text) => setAuto((a) => ({ ...a, text }))} />
        </Part>

        <Part title="Start">
          <Guest>rent</Guest>
          {says('hello')}
          <Apartments rows={apts} onChange={setApts} />
          <Guest>{label || 'Chooses one'}</Guest>
          {says('picked')}
          {says('hello_none')}
        </Part>

        <Part title="By the month">
          {MONTH_FLOW.map(says)}
          {drops('monthSteps', 'Monthly price')}
          <label className="flex items-center gap-2 text-sm">Extra for 1 to 11 months<input value={s.extraPercent} onChange={setRent('extraPercent')} inputMode="decimal" className={SMALL} />%</label>
        </Part>

        <Part title="By the night">
          {NIGHT_FLOW.map(says)}
          {drops('nightSteps', 'Nightly price')}
        </Part>

        <Part title="Questions after the price" note="Their name is asked in the price agreed message above. Then these, one at a time. {first} becomes their first name.">
          <Questions list={questions} onChange={setQuestions} />
        </Part>

        <Part title="Ending and other replies">{END_FLOW.map(says)}</Part>

        <Part title="When it does not understand">{scripts.map((t) => t.key).filter((k) => !PLACED.includes(k)).map(says)}</Part>

        <div className="sticky bottom-2 flex items-center gap-3 rounded-2xl bg-black/60 p-3 backdrop-blur">
          <button className={BTN} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          {msg && <span className="text-sm text-mute">{msg}</span>}
        </div>
      </form>
      <Leads rows={leads} />
      </>)}
    </div>
  );
}
