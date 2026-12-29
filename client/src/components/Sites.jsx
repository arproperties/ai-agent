import { useEffect, useState } from 'react';
import { Building2, Check, ChevronRight, CircleCheck, Loader2, MapPin, Plus, Trash2, X } from 'lucide-react';
import { canDo } from '../lib/actions';
import { api } from '../lib/api';
import { byCity } from '../lib/place';
import { STATES } from '../lib/states';
import { emailProblem, typeZip, usPhone, zipProblem } from '../lib/usFormat';
import { MOST_UNITS, unitList } from '../../../server/unitList.js';
import ApplicationRules from './ApplicationRules';
import LeaseAmounts from './LeaseAmounts';
import LeasePaper from './LeasePaper';
import PhoneField from './PhoneField';
import Select from './Select';

// The properties (server/sites.js), as people call them: The Gates at Sour Lake, Oak Court. First the city, then the
// property, then everything that is its own on one page. And the one form that adds a whole property.

const FIELD = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60';
const PLAIN = 'flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5 disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke p-4';
const CHIP = (on) => `shrink-0 rounded-full border px-3.5 py-1.5 text-sm transition ${on ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke/70 text-mute hover:bg-white/5 hover:text-txt'}`;
const TYPES = ['Studio', '1BR', '2BR', '3BR', '4BR', 'Villa', 'Shop', 'Office', 'Warehouse', 'Parking'];
const SHORT = 8; // with more properties than this, only the cities show until one is picked
const unitsOf = (n) => `${n.toLocaleString()} unit${n === 1 ? '' : 's'}`;
const TEXTS = { on: ['Texts on', 'bg-ok/15 text-ok'], waiting: ['Texts waiting', 'bg-warn/15 text-warn'], off: ['Texts off', 'bg-white/10 text-mute'] };
const Tag = ({ tone, children }) => <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${tone}`}>{children}</span>;
const Field = ({ label, need, help, wide = '', children }) => (
  <label className={`block ${wide}`}><span className="mb-1 block text-xs text-txt/80">{label}{need && <span className="text-p2"> *</span>}</span>{children}{help && <span className="mt-1 block text-xs text-mute">{help}</span>}</label>
);

function Row({ s, onOpen }) {
  return (
    <button onClick={() => onOpen(s)} className="flex w-full items-center gap-3 rounded-2xl border border-stroke px-4 py-3 text-left transition hover:border-p1/50 hover:bg-white/5">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-p1/15 text-p1"><Building2 size={18} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{s.name}</span>
        <span className="block truncate text-xs text-mute">{`${s.buildings.toLocaleString()} building${s.buildings === 1 ? '' : 's'}`} · {unitsOf(s.units)} · {s.let.toLocaleString()} rented</span>
      </span>
      <span className="hidden gap-1.5 sm:flex">
        <Tag tone={s.open ? 'bg-ok/15 text-ok' : 'bg-white/10 text-mute'}>{s.open ? 'Taking applications' : 'Applications closed'}</Tag>
        {TEXTS[s.texts] && <Tag tone={TEXTS[s.texts][1]}>{TEXTS[s.texts][0]}</Tag>}
      </span>
      <ChevronRight size={16} className="shrink-0 text-mute" />
    </button>
  );
}

/** Every property by city. With many of them, the city is picked first and only its properties are listed. */
export function SitesHome({ data, city, onCity, onOpen, onBuilding }) {
  const cities = byCity(data.sites.map((s) => ({ ...s, slug: s.id })));
  const many = data.sites.length > SHORT && cities.length > 1;
  const open = cities.find((c) => c.city === city);
  return (
    <div className="space-y-5">
      {cities.length > 1 && (
        <div>
          <p className="mb-2 text-sm text-mute">{many && !open ? 'Pick a city to see its properties.' : 'City'}</p>
          <div className="flex flex-wrap gap-2">
            {!many && <button onClick={() => onCity(null)} aria-pressed={!open} className={CHIP(!open)}>All</button>}
            {cities.map((c) => <button key={c.city} onClick={() => onCity(open === c && many ? null : c.city)} aria-pressed={open === c} className={CHIP(open === c)}>{c.city} <span className="text-xs opacity-70">{c.places.length}</span></button>)}
          </div>
        </div>
      )}
      {(open ? [open] : many ? [] : cities).map((c) => (
        <section key={c.city}>
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-medium"><MapPin size={14} className="text-p1" /> {c.city}</h2>
          <div className="grid gap-2.5 lg:grid-cols-2">{c.places.map((s) => <Row key={s.id} s={s} onOpen={onOpen} />)}</div>
        </section>
      ))}
      {!data.sites.length && <p className="py-3 text-sm text-mute">No property yet.</p>}
      {data.loose.length > 0 && (
        <section>
          <h2 className="text-sm font-medium">Buildings that are part of no property</h2>
          <p className="mb-2 text-xs text-mute">Edit one under its company and type its property’s name, so people can find it.</p>
          <div className="flex flex-wrap gap-2">{data.loose.map((b) => <button key={b.id} onClick={() => onBuilding(b)} className={PLAIN}>{b.name}</button>)}</div>
        </section>
      )}
    </div>
  );
}

// ---------- buildings and their units, typed the short way ----------

const EMPTY = { name: '', units: '', type: '' };
/** "101-112, 201" as it will be added. */
function Count({ typed }) {
  const list = unitList(typed);
  if (!list.length) return <span className="text-xs text-mute">Type a range like 101-112, with commas between them. You can add units later too.</span>;
  if (list.length > MOST_UNITS) return <span className="text-xs text-bad">At most {MOST_UNITS} units at a time.</span>;
  return <span className="min-w-0 break-words text-xs text-ok">{unitsOf(list.length)}: {list.length > 6 ? `${list.slice(0, 3).join(', ')} … ${list.at(-1)}` : list.join(', ')}</span>;
}
function BuildingRows({ rows, onChange, first }) {
  const set = (i, k) => (e) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)));
  return (
    <div className="space-y-3">
      {rows.map((r, i) => (
        <div key={i} className="rounded-xl bg-white/[0.03] p-3">
          <div className="grid gap-3 sm:grid-cols-6">
            <Field label="Building name or number" need wide="sm:col-span-2"><input value={r.name} onChange={set(i, 'name')} maxLength={120} placeholder={(rows.length === 1 && first) || 'e.g. Building 1'} className={FIELD} /></Field>
            <Field label="Units" wide="sm:col-span-3"><input value={r.units} onChange={set(i, 'units')} placeholder="101-112, 201-212" className={FIELD} /></Field>
            <Field label="Type" wide="sm:col-span-1"><Select value={r.type} onChange={set(i, 'type')} placeholder="Mixed" options={[['', 'Mixed'], ...TYPES]} className={FIELD} /></Field>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3"><Count typed={r.units} />
            {rows.length > 1 && <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove building ${i + 1}`} className="grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><X size={15} /></button>}</div>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, EMPTY])} className={PLAIN}><Plus size={15} /> Another building</button>
    </div>
  );
}
const YesNo = ({ label, value, onChange }) => (
  <div className="flex flex-wrap items-center gap-2 text-sm"><span className="min-w-0 flex-1 basis-56">{label}<span className="text-p2"> *</span></span>
    {[[true, 'Yes'], [false, 'No']].map(([v, l]) => <button key={l} type="button" onClick={() => onChange(v)} aria-pressed={value === v} className={CHIP(value === v)}>{l}</button>)}</div>
);
const Part = ({ no, title, about, children }) => (
  <section className={CARD}>
    <h2 className="flex items-center gap-2 font-medium"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-p1/15 text-xs text-p1">{no}</span>{title}</h2>
    {about && <p className="mt-1 text-xs text-mute">{about}</p>}
    <div className="mt-4">{children}</div>
  </section>
);

function Details({ v, setV }) {
  const set = (k) => (e) => setV((was) => ({ ...was, [k]: e.target.value }));
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <Field label="Property name" need wide="sm:col-span-6" help="What people call it. It shows on the website, the application, the leases and the tenant portal."><input value={v.name ?? ''} onChange={set('name')} maxLength={120} placeholder="e.g. Oak Court Apartments" className={FIELD} /></Field>
      <Field label="Street address" need wide="sm:col-span-6"><input value={v.address ?? ''} onChange={set('address')} maxLength={300} className={FIELD} /></Field>
      <Field label="City" need wide="sm:col-span-2"><input value={v.city ?? ''} onChange={set('city')} maxLength={80} placeholder="e.g. Houston" className={FIELD} /></Field>
      <Field label="State" need wide="sm:col-span-2"><Select value={v.state ?? ''} onChange={set('state')} placeholder="Choose…" options={STATES} className={FIELD} /></Field>
      <Field label="ZIP code" wide="sm:col-span-2"><input inputMode="numeric" value={v.zip ?? ''} onChange={(e) => setV((was) => ({ ...was, zip: typeZip(e.target.value) }))} className={FIELD} /></Field>
      <Field label="Office phone" wide="sm:col-span-3"><PhoneField value={v.phone ?? ''} onChange={set('phone')} className={FIELD} /></Field>
      <Field label="Office email" wide="sm:col-span-3"><input type="email" value={v.email ?? ''} onChange={set('email')} maxLength={200} className={FIELD} /></Field>
    </div>
  );
}

/** Add a property: one page, and everything is made when it is saved, or nothing. */
export function AddSite({ companies, onDone, onCancel }) {
  const [v, setV] = useState({ name: '', address: '', city: '', state: 'TX', zip: '', phone: '', email: '', company_id: '', company: '', flood_zone: null, flooded_recently: null, open: false });
  const [rows, setRows] = useState([EMPTY]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const other = v.company_id === 'new' || !companies.length;
  const total = rows.reduce((sum, r) => sum + unitList(r.units).length, 0);
  const wrong = () => {
    if (!v.name.trim()) return 'Type the property’s name.';
    if (!v.address.trim() || !v.city.trim()) return 'Type the street address and the city.';
    if (zipProblem(v.zip) || emailProblem(v.email)) return zipProblem(v.zip) || emailProblem(v.email);
    if (!other && !v.company_id) return 'Pick the company that owns it.';
    if (other && !v.company.trim()) return 'Type the name of the company that owns it.';
    if (rows.length > 1 && rows.some((r) => !r.name.trim())) return 'Give each building a name or a number.';
    return v.flood_zone == null || v.flooded_recently == null ? 'Answer the two flood questions.' : '';
  };
  const save = async (e) => {
    e.preventDefault();
    const w = wrong();
    if (w) { setError(w); return; }
    setBusy(true); setError('');
    const { company_id: picked, company, ...rest } = v;
    try {
      // One building and no name for it: it is called what the property is called.
      onDone(await api.post('/properties/sites', { ...rest, ...(other ? { company } : { company_id: picked }), buildings: rows.map((r) => ({ ...r, name: r.name.trim() || v.name.trim() })) }));
    } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <form onSubmit={save} noValidate className="max-w-4xl space-y-4">
      <Part no={1} title="The property"><Details v={v} setV={setV} /></Part>
      <Part no={2} title="Who owns it" about="The legal name. It is the owner on its leases and on the application.">
        <div className="grid gap-3 sm:grid-cols-2">
          {companies.length > 0 && <Field label="Company" need><Select value={v.company_id} onChange={(e) => setV({ ...v, company_id: e.target.value })} placeholder="Choose…" options={[...companies.map((c) => [String(c.id), c.name]), ['new', 'A new company…']]} className={FIELD} /></Field>}
          {other && <Field label="New company’s legal name" need help="Its papers and EIN can be added later, under Companies and papers."><input value={v.company} onChange={(e) => setV({ ...v, company: e.target.value })} maxLength={200} placeholder="e.g. Oak Holdings LLC" className={FIELD} /></Field>}
        </div>
      </Part>
      <Part no={3} title="Buildings and units" about="One line for each building. Type all its units at once."><BuildingRows rows={rows} onChange={setRows} first={v.name.trim()} /></Part>
      <Part no={4} title="Flood notice" about="Texas leases have to say this.">
        <div className="space-y-3">
          <YesNo label="Is it in a 100-year floodplain?" value={v.flood_zone} onChange={(x) => setV((was) => ({ ...was, flood_zone: x }))} />
          <YesNo label="Did it flood in the last 5 years?" value={v.flooded_recently} onChange={(x) => setV((was) => ({ ...was, flooded_recently: x }))} />
        </div>
      </Part>
      <label className={`${CARD} flex cursor-pointer items-start gap-3 text-sm`}>
        <input type="checkbox" checked={v.open} onChange={(e) => setV({ ...v, open: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" />
        <span>People can find it and apply now<span className="block text-xs text-mute">It starts with the usual fees and rules. Leave it off to check those first, and open it later on its page.</span></span>
      </label>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
        <button disabled={busy} className={PRIMARY}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} {busy ? 'Adding…' : total ? `Add the property and ${total.toLocaleString()} unit${total === 1 ? '' : 's'}` : 'Add the property'}</button>
      </div>
    </form>
  );
}

// ---------- one property ----------

const Step = ({ done, children }) => (
  <li className="flex items-start gap-3"><CircleCheck size={18} className={`mt-0.5 shrink-0 ${done ? 'text-ok' : 'text-mute/40'}`} /><div className="min-w-0 flex-1 space-y-2">{children}</div></li>
);
/** A property's own texts, in the order they have to be done: the boxes on its pages, its number, the approval, on. */
function TextLine({ s, onChange }) {
  const t = s.texts_set;
  const [v, setV] = useState({ from: t.from, sender: t.sender });
  const [state, setState] = useState(null); // what Telnyx says of its number
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (t.office || !t.from) return;
    api.get(`/properties/sites/${s.id}/texts`).then(setState).catch(() => setState({ state: 'unknown', words: 'Telnyx could not be asked just now' }));
  }, [t.from]);
  if (t.office) return <p className={`${CARD} text-sm`}>Its texts go from the office’s own number. They are set up in Text messages, under Automatic.</p>;
  const save = async (body) => {
    setBusy(true); setError('');
    try { onChange({ ...s, texts_set: await api.put(`/properties/sites/${s.id}/texts`, body) }); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const ok = state?.state === 'approved';
  return (
    <div className={`${CARD} space-y-4`}>
      <div><h3 className="font-medium">Texts for {s.name} are {t.live ? 'on' : 'off'}</h3>
        <p className="text-xs text-mute">Each property texts from its own number, with its own approval by the phone carriers. Until then nothing is sent for it, and never from another property’s number.</p></div>
      <ol className="space-y-5 text-sm">
        <Step done={t.ask}>
          <label className="flex cursor-pointer items-start gap-2.5"><input type="checkbox" checked={t.ask} disabled={busy || t.live} onChange={(e) => save({ ask: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" />
            <span>Ask people on its pages if they agree to texts<span className="block text-xs text-mute">The carriers look at these pages before they approve, so turn this on first.</span></span></label>
        </Step>
        <Step done={!!t.from}>
          <p>Its number, and the name it signs with</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <PhoneField value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} className={FIELD} />
            <input value={v.sender} onChange={(e) => setV({ ...v, sender: e.target.value })} maxLength={40} aria-label="Name" placeholder={s.name} className={FIELD} />
          </div>
          <button type="button" disabled={busy} onClick={() => save(v)} className={PLAIN}>Save the number</button>
        </Step>
        <Step done={ok}>
          <p>The carriers approve it<span className={`block text-xs ${ok ? 'text-ok' : 'text-mute'}`}>{!t.from ? 'It needs its number first.' : state ? `${state.words}.` : 'Checking with Telnyx…'}</span></p>
        </Step>
        <Step done={t.live}>
          {t.live ? <button type="button" disabled={busy} onClick={() => confirm(`Stop texts for ${s.name}?`) && save({ live: false })} className={PLAIN}>Turn texts off</button>
            : <button type="button" disabled={busy || !ok} onClick={() => confirm(`Turn on texts for ${s.name}?\n\nFrom now on texts really go to the people who agreed to them.`) && save({ live: true })} className={PRIMARY}>Turn texts on</button>}
        </Step>
      </ol>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    </div>
  );
}

function DetailsTab({ s, onChange, onGone }) {
  const [v, setV] = useState(s.details);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null); // { bad, text }
  if (s.fixed) return (
    <div className={`${CARD} space-y-1 text-sm`}><p>{s.name}</p><p className="text-mute">{s.address}</p><p className="text-mute">{usPhone(s.phone)}</p>
      <p className="pt-2 text-xs text-mute">This name and address were given to the phone carriers for its texts, so they stay as they are.</p></div>
  );
  const save = async () => {
    const w = zipProblem(v.zip) || emailProblem(v.email);
    if (w) { setSaid({ bad: true, text: w }); return; }
    setBusy(true); setSaid(null);
    try { onChange(await api.put(`/properties/sites/${s.id}`, v)); setSaid({ text: 'Saved. Its pages and new leases show it.' }); } catch (e) { setSaid({ bad: true, text: e.message }); }
    setBusy(false);
  };
  const remove = async () => {
    if (!confirm(`Delete ${s.name}?`)) return;
    try { await api.del(`/properties/sites/${s.id}`); onGone(); } catch (e) { setSaid({ bad: true, text: e.message }); }
  };
  return (
    <div className={`${CARD} space-y-4`}>
      <Details v={v} setV={setV} />
      <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={busy} onClick={save} className={PRIMARY}>{busy ? 'Saving…' : 'Save'}</button>
        {!s.buildings && canDo('delete') && <button type="button" onClick={remove} className={PLAIN}><Trash2 size={15} /> Delete the property</button>}
        {said && <span className={`text-xs ${said.bad ? 'text-bad' : 'text-mute'}`}>{said.text}</span>}</div>
    </div>
  );
}

function Buildings({ s, master, onChange, onBuilding }) {
  const [rows, setRows] = useState(null); // the buildings being added
  const [more, setMore] = useState(null); // { id, units, type }: units being added to one building
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const post = async (path, body, then) => {
    setBusy(true); setError('');
    try { onChange(await api.post(`/properties/sites/${s.id}/${path}`, body)); then(); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 lg:grid-cols-2">
        {s.buildings_list.map((b) => (
          <div key={b.id} className={CARD}>
            <div className="flex items-center gap-2">
              <button onClick={() => onBuilding(b)} className="min-w-0 flex-1 text-left"><span className="block truncate font-medium hover:text-p1">{b.name}</span>
                <span className="block text-xs text-mute">{unitsOf(b.units)} · {b.let} rented · {b.units - b.let} empty</span></button>
              {master && <button onClick={() => { setError(''); setMore(more?.id === b.id ? null : { id: b.id, units: '', type: '' }); }} className="shrink-0 rounded-full px-3 py-1.5 text-xs text-mute hover:bg-white/5 hover:text-txt">Add units</button>}
              <button onClick={() => onBuilding(b)} aria-label={`Open ${b.name}`} className="grid size-8 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10"><ChevronRight size={16} /></button>
            </div>
            {more?.id === b.id && (
              <div className="mt-3 space-y-2 border-t border-stroke pt-3">
                <div className="grid gap-2 sm:grid-cols-3"><input value={more.units} onChange={(e) => setMore({ ...more, units: e.target.value })} placeholder="301-312" aria-label="Units" className={`${FIELD} sm:col-span-2`} />
                  <Select value={more.type} onChange={(e) => setMore({ ...more, type: e.target.value })} placeholder="Type" options={[['', 'Mixed'], ...TYPES]} className={FIELD} /></div>
                <div className="flex items-center justify-between gap-3"><Count typed={more.units} />
                  <button disabled={busy || !more.units.trim()} onClick={() => post('units', { building_id: b.id, units: more.units, type: more.type }, () => setMore(null))} className={PRIMARY}>Add</button></div>
              </div>
            )}
          </div>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {master && (rows ? (
        <div className={`${CARD} space-y-3`}>
          <BuildingRows rows={rows} onChange={setRows} />
          <div className="flex justify-end gap-2"><button onClick={() => { setRows(null); setError(''); }} className="rounded-full px-4 py-2 text-sm text-mute hover:bg-white/10">Cancel</button>
            <button disabled={busy} onClick={() => post('buildings', { buildings: rows }, () => setRows(null))} className={PRIMARY}>{busy ? 'Adding…' : 'Add'}</button></div>
        </div>
      ) : s.buildings > 0 && <button onClick={() => setRows([EMPTY])} className={PLAIN}><Plus size={15} /> Add a building</button>)}
    </div>
  );
}

const TABS = [['buildings', 'Buildings'], ['details', 'Details'], ['application', 'Application'], ['lease', 'Lease amounts'], ['texts', 'Texts']];

/** One property: its buildings, and for the master everything that is its own. */
export function SitePage({ s, master, fresh, onChange, onBuilding, onGone }) {
  const [tab, setTab] = useState('buildings');
  const counts = [[s.buildings, s.buildings === 1 ? 'building' : 'buildings'], [s.units, s.units === 1 ? 'unit' : 'units'], [s.let, 'rented']];
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">{[s.address, usPhone(s.phone), s.company].filter(Boolean).join(' · ')}</p>
      <div className="grid grid-cols-3 gap-2.5 sm:max-w-md">
        {counts.map(([x, l]) => <div key={l} className="rounded-2xl border border-stroke px-3 py-2.5"><p className="text-xl font-light">{x.toLocaleString()}</p><p className="text-xs text-mute">{l}</p></div>)}
      </div>
      {fresh && (
        <div className="rounded-2xl border border-ok/40 bg-ok/10 p-4 text-sm">
          <p className="font-medium">{s.name} is added.</p>
          <p className="mt-1 text-mute">Next, look through its Application and Lease amounts: they start as the usual ones. Then pick who works with it, on each person’s page in People.</p>
        </div>
      )}
      {master && <div className="flex flex-wrap gap-2">{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k} className={CHIP(tab === k)}>{l}</button>)}</div>}
      {tab === 'buildings' ? <Buildings s={s} master={master} onChange={onChange} onBuilding={onBuilding} /> : (
        <div className="max-w-4xl space-y-3">
          {s[tab]?.own && <p className="text-sm text-mute">{s[tab].own.length ? `Its own here: ${s[tab].own.join(', ')}. The rest are the usual ones.` : 'All of these are the usual ones. What you change here is for this property only.'}</p>}
          {tab === 'details' && <DetailsTab s={s} onChange={onChange} onGone={onGone} />}
          {tab === 'application' && <ApplicationRules v={s.application} setV={(application) => onChange({ ...s, application, open: application.open })} path={`/properties/sites/${s.id}/application`} place={s.name} />}
          {tab === 'lease' && <LeasePaper />}
          {tab === 'lease' && <LeaseAmounts {...s.lease} path={`/properties/sites/${s.id}/lease`} place={s.name} onSaved={(lease) => onChange({ ...s, lease })} />}
          {tab === 'texts' && <TextLine s={s} onChange={onChange} />}
        </div>
      )}
    </div>
  );
}
