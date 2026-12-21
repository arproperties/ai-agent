import { useEffect, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';

// The WhatsApp inbox's other screens (server/waAssistant.js): the apartments the rent assistant offers, the words it
// says, and the people who left their details. Everything is kept in Reem.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';
const BTN = 'rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40';
const LABEL = 'mb-1 block text-xs text-mute';

function Note({ msg }) {
  return msg ? <span className="text-sm text-mute">{msg}</span> : null;
}

// ---- apartments -------------------------------------------------------------------------------------------------
const BLANK = { label: '', building: '', size_sqft: '', monthly_rent: '', nightly_rate: '', active: true };

export function Apartments() {
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api.get('/wa-inbox/rent/apartments').then((d) => setRows(d.apartments)).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);

  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    try {
      if (editing) await api.put(`/wa-inbox/rent/apartments/${editing}`, form);
      else await api.post('/wa-inbox/rent/apartments', form);
      setForm(BLANK);
      setEditing(null);
      load();
    } catch (err) { setMsg(err.message); }
  };
  const toggle = async (a) => {
    try { await api.put(`/wa-inbox/rent/apartments/${a.id}`, { ...a, active: !a.active }); load(); } catch (err) { setMsg(err.message); }
  };
  const remove = async (a) => {
    if (!window.confirm(`Remove "${a.label}"?`)) return;
    await api.del(`/wa-inbox/rent/apartments/${a.id}`);
    load();
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-mute">The apartments the assistant offers. Tick the ones that are open now; an apartment that is full stays here, unticked. The opening rent is for a 12-month contract; the assistant comes down from it as set under Scripts.</p>
      <form onSubmit={save} className="grid gap-3 rounded-2xl bg-white/5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><label className={LABEL}>Name the guest sees</label><input value={form.label} onChange={set('label')} placeholder="1 bedroom with balcony" className={FIELD} /></div>
        <div><label className={LABEL}>Building (optional)</label><input value={form.building} onChange={set('building')} className={FIELD} /></div>
        <div><label className={LABEL}>Size in sq ft (optional)</label><input value={form.size_sqft} onChange={set('size_sqft')} inputMode="numeric" className={FIELD} /></div>
        <div><label className={LABEL}>Opening rent per month, 12 months (AED)</label><input value={form.monthly_rent} onChange={set('monthly_rent')} inputMode="numeric" className={FIELD} /></div>
        <div><label className={LABEL}>Rent per night (AED, 0 = reception confirms)</label><input value={form.nightly_rate} onChange={set('nightly_rate')} inputMode="numeric" className={FIELD} /></div>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button className={BTN}>{editing ? 'Save changes' : 'Add apartment'}</button>
          {editing && <button type="button" onClick={() => { setEditing(null); setForm(BLANK); }} className="text-sm text-mute">Cancel</button>}
          <Note msg={msg} />
        </div>
      </form>
      {!rows ? <Loader2 className="animate-spin text-mute" /> : (
        <div className="space-y-2">
          {!rows.length && <p className="text-sm text-mute">No apartments yet. The assistant says nothing is available until you add one.</p>}
          {rows.map((a) => (
            <div key={a.id} className="flex items-center gap-3 rounded-2xl bg-white/5 px-4 py-3">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={a.active} onChange={() => toggle(a)} aria-label={`${a.label} is open`} />Open</label>
              <button type="button" onClick={() => { setEditing(a.id); setForm({ ...a }); }} className="min-w-0 flex-1 text-left">
                <div className="truncate font-medium">{a.label}</div>
                <div className="truncate text-sm text-mute">{[a.building, a.size_sqft ? `${a.size_sqft} sq ft` : '', `AED ${a.monthly_rent.toLocaleString()} / month`, a.nightly_rate ? `AED ${a.nightly_rate} / night` : 'no nightly rate'].filter(Boolean).join(' · ')}</div>
              </button>
              <button type="button" onClick={() => remove(a)} aria-label={`Remove ${a.label}`} className="grid size-9 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={16} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- scripts -----------------------------------------------------------------------------------------------------
export function Scripts() {
  const [s, setS] = useState(null);
  const [auto, setAuto] = useState(null);
  const [scripts, setScripts] = useState(null);
  const [edited, setEdited] = useState({});
  const [msg, setMsg] = useState('');
  const load = async () => {
    try {
      const [rent, wa, sc] = await Promise.all([api.get('/wa-inbox/rent/settings'), api.get('/wa-inbox/settings'), api.get('/wa-inbox/rent/scripts')]);
      setS(rent); setAuto({ on: wa.autoReplyOn, text: wa.autoReplyText || '' }); setScripts(sc.scripts); setEdited({});
    } catch (e) { setMsg(e.message); }
  };
  useEffect(() => { load(); }, []);
  if (!s || !auto || !scripts) return msg ? <p className="text-sm text-red-300">{msg}</p> : <Loader2 className="animate-spin text-mute" />;

  const saveAll = async (e) => {
    e.preventDefault();
    setMsg('');
    try {
      await api.put('/wa-inbox/settings', { autoReplyOn: auto.on, autoReplyText: auto.text });
      await api.put('/wa-inbox/rent/settings', s);
      if (Object.keys(edited).length) await api.put('/wa-inbox/rent/scripts', { texts: edited });
      await load();
      setMsg('Saved.');
    } catch (err) { setMsg(err.message); }
  };
  const setRent = (k) => (e) => setS((v) => ({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  return (
    <form onSubmit={saveAll} className="max-w-3xl space-y-5">
      <section className="space-y-3 rounded-2xl bg-white/5 p-4">
        <h3 className="font-medium">Greeting (automatic reply)</h3>
        <p className="text-sm text-mute">Sent when a guest writes and nobody has written to them for 12 hours. A reply you type yourself counts. The rent assistant, when it is on, answers its own guests instead.</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={auto.on} onChange={(e) => setAuto({ ...auto, on: e.target.checked })} />Send the greeting automatically</label>
        <textarea value={auto.text} onChange={(e) => setAuto({ ...auto, text: e.target.value })} rows={3} maxLength={1000} aria-label="Greeting"
          placeholder="Thank you for your message. Our team will reply shortly." className={FIELD} />
      </section>

      <section className="space-y-3 rounded-2xl bg-white/5 p-4">
        <h3 className="font-medium">Rent assistant</h3>
        <p className="text-sm text-mute">A guest who writes "rent", "studio", "apartment" and the like is answered by the assistant: it offers your apartments, quotes a price by the month or the night, negotiates a little, and takes their name and Emirates ID. It needs the access token and phone number ID in Setup.</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.on} onChange={setRent('on')} />Rent assistant is on</label>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className={LABEL}>Its name</label><input value={s.assistant} onChange={setRent('assistant')} className={FIELD} /></div>
          <div><label className={LABEL}>Reception phone it gives when it cannot help</label><input value={s.receptionPhone} onChange={setRent('receptionPhone')} className={FIELD} /></div>
          <div><label className={LABEL}>Extra for a contract of 1 to 11 months (%)</label><input value={s.extraPercent} onChange={setRent('extraPercent')} inputMode="decimal" className={FIELD} /></div>
          <div><label className={LABEL}>Monthly: first, then second drop (AED)</label><input value={s.monthSteps} onChange={setRent('monthSteps')} placeholder="100,50" className={FIELD} /></div>
          <div><label className={LABEL}>By the night: first, then second drop (AED)</label><input value={s.nightSteps} onChange={setRent('nightSteps')} placeholder="50,20" className={FIELD} /></div>
        </div>
        <p className="text-xs text-mute">Example: an opening rent of 8,000 with drops of 100 and 50 gives 8,000, then 7,900, then a final 7,850. The final price is never told to the guest before they get there.</p>
      </section>

      <section className="space-y-3 rounded-2xl bg-white/5 p-4">
        <h3 className="font-medium">What the assistant says</h3>
        <p className="text-sm text-mute">Change any text. Words in {'{braces}'} are filled in by the assistant, so keep them. Empty a text to put the original back.</p>
        {scripts.map((t) => (
          <div key={t.key}>
            <label className={LABEL}>{t.label}{t.changed ? ' (changed)' : ''}{t.vars ? <span className="ml-2 text-mute/70">{t.vars}</span> : null}</label>
            <textarea value={edited[t.key] ?? t.text} onChange={(e) => setEdited((v) => ({ ...v, [t.key]: e.target.value }))} rows={2} maxLength={1000} className={FIELD} />
          </div>
        ))}
      </section>

      <div className="sticky bottom-2 flex items-center gap-3 rounded-2xl bg-black/40 p-3 backdrop-blur">
        <button className={BTN}>Save</button>
        <Note msg={msg} />
      </div>
    </form>
  );
}

// ---- leads -------------------------------------------------------------------------------------------------------
const when = (at) => new Date(Number(at) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Leads() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.get('/wa-inbox/rent/leads').then((d) => setRows(d.leads)).catch((e) => setErr(e.message)); }, []);
  if (err) return <p className="text-sm text-red-300">{err}</p>;
  if (!rows) return <Loader2 className="animate-spin text-mute" />;
  return (
    <div className="max-w-3xl space-y-2">
      <p className="text-sm text-mute">People who agreed a price with the assistant and left their name and Emirates ID.</p>
      {!rows.length && <p className="text-sm text-mute">No one yet.</p>}
      {rows.map((l) => (
        <div key={l.id} className="rounded-2xl bg-white/5 px-4 py-3">
          <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{l.name}</span><span className="text-xs text-mute">{when(l.created_at)}</span></div>
          <div className="text-sm text-mute">+{l.phone} · {l.emirates_id}</div>
          <div className="text-sm">{l.apartment} · {l.mode === 'night' ? `${l.nights} night(s) from ${l.move_in}, AED ${l.agreed} / night` : `${l.months} months, AED ${l.agreed} / month (asked ${l.asking})`}</div>
        </div>
      ))}
    </div>
  );
}
