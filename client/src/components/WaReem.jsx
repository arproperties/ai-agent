import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { WordRules } from './WaRules';

// Agent 4 on the Agents screen (server/waReem.js): each person's own Reem on WhatsApp.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2 text-sm outline-none focus:border-p1/70';
const BTN = 'rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40';

export function ReemAgent() {
  const [d, setD] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api.get('/wa-inbox/reem').then(setD).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return msg ? <p className="text-sm text-red-300">{msg}</p> : null;

  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    try { await api.put('/wa-inbox/reem', d); await load(); setMsg('Saved.'); } catch (err) { setMsg(err.message); }
  };
  const person = (i, patch) => setD({ ...d, people: d.people.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  return (
    <form onSubmit={save} className="space-y-2 rounded-2xl bg-white/5 p-4">
      <div className="flex items-center gap-2">
        <div className="flex-1 font-medium">4. Reem agent <span className="text-sm font-normal text-mute">reem · built in</span></div>
        {d.master && <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={d.on} onChange={(e) => setD({ ...d, on: e.target.checked })} />Automatic reply</label>}
      </div>
      <p className="text-sm text-mute">A listed person types reem, then their Reem email, and Reem answers them as it does in the app, for 12 hours. Sending mail and other actions still wait for their OK in the app. Each answer is charged.</p>
      {!d.master ? <p className="text-sm text-mute">Only the master can set this up.</p> : (
        <>
          <div className="text-xs text-mute">Who may use it: their WhatsApp number with country code, and their Reem account</div>
          {d.people.map((p, i) => (
            <div key={i} className="flex items-center gap-2">
              <input value={p.phone} onChange={(e) => person(i, { phone: e.target.value })} inputMode="tel" aria-label={`Number ${i + 1}`} placeholder="971501234567" className={`${FIELD} !w-44`} />
              <select value={p.userId || ''} onChange={(e) => person(i, { userId: Number(e.target.value) })} aria-label={`Reem account ${i + 1}`} className={`${FIELD} flex-1`}>
                <option value="">Choose the account</option>
                {d.users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
              </select>
              <button type="button" onClick={() => setD({ ...d, people: d.people.filter((_, j) => j !== i) })} aria-label={`Remove number ${i + 1}`} className="grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={15} /></button>
            </div>
          ))}
          <button type="button" onClick={() => setD({ ...d, people: [...d.people, { phone: '', userId: 0 }] })} className="flex items-center gap-1 text-sm text-mute"><Plus size={15} />Add person</button>
          <WordRules list={d.rules} onChange={(rules) => setD({ ...d, rules })} />
          <div className="flex items-center gap-3">
            <button className={BTN}>Save</button>
            {msg && <span className="text-sm text-mute">{msg}</span>}
          </div>
        </>
      )}
    </form>
  );
}
