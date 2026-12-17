import { useState } from 'react';
import { Loader2, Check, X, Bot, Trash2, Clock } from 'lucide-react';
import { api } from '../lib/api';

// A new agent of their own, or a change to one, got ready in chat (server/myAgentKit.js).
// Every box can be edited here; nothing is made or changed until Save. Then the chat carries on.

const STATE = {
  pending: { label: 'Ready — check and tap Save', tone: 'border-warn/40 bg-warn/[0.06]', dot: 'text-warn' },
  saved: { label: 'Saved', tone: 'border-ok/40 bg-ok/[0.06]', dot: 'text-ok' },
  cancelled: { label: 'Cancelled', tone: 'border-stroke bg-white/[0.03]', dot: 'text-mute' },
};

const box = 'w-full rounded-xl border border-stroke bg-black/20 px-3 py-2 text-sm outline-none focus:border-p1/60 disabled:opacity-70';

export const ModeSwitch = ({ value, onChange, disabled, inherit }) => (
  <div className="flex shrink-0 gap-1 rounded-full bg-white/[0.06] p-0.5 text-xs">
    {[['ask', 'For my OK'], ['auto', 'By itself'], ...(inherit ? [[null, 'As the agent']] : [])].map(([k, label]) => (
      <button key={String(k)} type="button" disabled={disabled} onClick={() => onChange(k)}
        className={`rounded-full px-2.5 py-1 transition ${value === k ? 'bg-white/15 text-txt' : 'text-mute hover:text-txt'}`}>{label}</button>
    ))}
  </div>
);

function RuleRow({ r, open, onChange, onRemove, tone = '' }) {
  return (
    <li className={`rounded-xl border border-stroke/70 bg-white/[0.03] p-2.5 ${tone}`}>
      <div className="flex items-start gap-2">
        <Clock size={13} className="mt-1 shrink-0 text-p1" />
        <p className="flex-1 text-xs font-medium text-p1">{r.when_text}</p>
        {open && onRemove && <button onClick={onRemove} aria-label="Remove rule" className="text-mute hover:text-bad"><Trash2 size={13} /></button>}
      </div>
      {open && onChange ? (
        <textarea value={r.what} onChange={(e) => onChange({ ...r, what: e.target.value })} rows={2} className={`${box} mt-1.5 resize-y`} />
      ) : <p className="mt-1 text-sm">{r.what}</p>}
      {open && onChange && (
        <div className="mt-1.5 flex justify-end"><ModeSwitch value={r.mode ?? null} inherit onChange={(m) => onChange({ ...r, mode: m })} /></div>
      )}
    </li>
  );
}

export default function MyAgentCard({ proposal: p, onChanged, onSaved }) {
  const [data, setData] = useState(p.data);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const s = STATE[p.status] || STATE.pending;
  const open = p.status === 'pending';
  const set = (k, v) => setData((d) => ({ ...d, [k]: v }));

  const act = async (what) => {
    setBusy(what);
    setError(null);
    try {
      if (what === 'save') {
        const r = await api.post(`/my-agents/proposals/${p.id}/save`, { data });
        onChanged(r.proposal);
        onSaved?.(r.agent);
      } else onChanged(await api.post(`/my-agents/proposals/${p.id}/cancel`));
    } catch (e) { setError(e.message); }
    setBusy(null);
  };

  const isNew = p.kind === 'agent';
  const fields = isNew ? data : { ...data.set };
  const setField = (k, v) => (isNew ? set(k, v) : set('set', { ...data.set, [k]: v }));
  const uses = p.uses || [];

  return (
    <div className={`rounded-2xl border p-3.5 text-sm ${s.tone}`}>
      <p className={`mb-2.5 flex items-center gap-1.5 text-xs font-medium ${s.dot}`}>
        <Bot size={13} strokeWidth={2} /> {isNew ? 'New agent' : `Change ${data.agent_name}`} · {s.label}
      </p>

      {(isNew || fields.name !== undefined) && (
        open ? <input value={fields.name || ''} onChange={(e) => setField('name', e.target.value)} className={`${box} text-[15px] font-medium`} />
          : <p className="text-[15px] font-medium">{fields.name}</p>
      )}
      {(isNew || fields.job !== undefined) && (
        <label className="mt-2.5 block"><span className="text-xs text-mute">Job</span>
          {open ? <textarea value={fields.job || ''} onChange={(e) => setField('job', e.target.value)} rows={3} className={`${box} mt-1 resize-y`} />
            : <p className="mt-0.5">{fields.job}</p>}
        </label>
      )}
      {(isNew || fields.urgent !== undefined) && (
        <label className="mt-2.5 block"><span className="text-xs text-mute">Urgent for you</span>
          {open ? <textarea value={fields.urgent || ''} onChange={(e) => setField('urgent', e.target.value)} rows={2} className={`${box} mt-1 resize-y`} placeholder="What should buzz you at once" />
            : <p className="mt-0.5">{fields.urgent || '—'}</p>}
        </label>
      )}
      {(isNew || fields.uses !== undefined) && (
        <div className="mt-2.5"><span className="text-xs text-mute">It may use</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {uses.map((u) => {
              const on = (fields.uses || []).includes(u.key);
              return (
                <button key={u.key} type="button" disabled={!open} onClick={() => setField('uses', on ? fields.uses.filter((x) => x !== u.key) : [...(fields.uses || []), u.key])}
                  className={`rounded-full px-2.5 py-1 text-xs transition ${on ? 'bg-p1/25 text-txt' : 'bg-white/[0.06] text-mute'} ${open ? 'hover:text-txt' : ''}`}>{u.label}</button>
              );
            })}
          </div>
        </div>
      )}
      {(isNew || fields.act_mode !== undefined || fields.budget_usd !== undefined) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          {(isNew || fields.act_mode !== undefined) && <ModeSwitch value={fields.act_mode || 'ask'} disabled={!open} onChange={(m) => setField('act_mode', m)} />}
          {(isNew || fields.budget_usd !== undefined) && (
            <label className="flex items-center gap-1.5 text-xs text-mute">Budget $
              <input type="number" min={1} max={500} disabled={!open} value={fields.budget_usd ?? 20} onChange={(e) => setField('budget_usd', Number(e.target.value))}
                className="w-16 rounded-lg border border-stroke bg-black/20 px-2 py-1 text-center text-txt outline-none" /> a month</label>
          )}
        </div>
      )}
      {!isNew && fields.paused !== undefined && <p className="mt-2.5 font-medium">{fields.paused ? 'Pause the whole agent' : 'Start the agent again'}</p>}

      {isNew && data.rules?.length > 0 && (
        <div className="mt-3"><span className="text-xs text-mute">Rules</span>
          <ul className="mt-1 space-y-1.5">
            {data.rules.map((r, i) => (
              <RuleRow key={i} r={r} open={open} onChange={(n) => set('rules', data.rules.map((x, j) => (j === i ? n : x)))}
                onRemove={() => set('rules', data.rules.filter((_, j) => j !== i))} />
            ))}
          </ul>
        </div>
      )}
      {!isNew && data.add_rules?.length > 0 && (
        <div className="mt-3"><span className="text-xs text-mute">New rules</span>
          <ul className="mt-1 space-y-1.5">
            {data.add_rules.map((r, i) => (
              <RuleRow key={i} r={r} open={open} onChange={(n) => set('add_rules', data.add_rules.map((x, j) => (j === i ? n : x)))}
                onRemove={() => set('add_rules', data.add_rules.filter((_, j) => j !== i))} />
            ))}
          </ul>
        </div>
      )}
      {!isNew && data.change_rules?.length > 0 && (
        <div className="mt-3"><span className="text-xs text-mute">Rules changed</span>
          <ul className="mt-1 space-y-1.5">
            {data.change_rules.map((r, i) => (
              <li key={r.id} className="space-y-1">
                {r.before && (r.before.when_text !== r.when_text || r.before.what !== r.what) && (
                  <p className="text-xs text-mute line-through">{r.before.when_text} → {r.before.what}</p>
                )}
                <RuleRow r={r} open={open} onChange={(n) => set('change_rules', data.change_rules.map((x, j) => (j === i ? n : x)))} />
                {r.paused !== r.before?.paused && <p className="text-xs text-warn">{r.paused ? 'Paused' : 'Running again'}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!isNew && data.remove_rules?.length > 0 && (
        <div className="mt-3"><span className="text-xs text-mute">Rules removed</span>
          <ul className="mt-1 space-y-1.5">{data.remove_rules.map((r) => <RuleRow key={r.id} r={r} open={false} tone="opacity-70 line-through" />)}</ul>
        </div>
      )}

      {error && <p className="mt-2.5 text-xs text-bad">{error}</p>}
      {open && (
        <div className="mt-3 flex gap-2">
          <button onClick={() => act('save')} disabled={!!busy}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-60">
            {busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Save
          </button>
          <button onClick={() => act('cancel')} disabled={!!busy}
            className="flex items-center justify-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:border-bad/60 hover:text-bad disabled:opacity-60">
            {busy === 'cancel' ? <Loader2 size={15} className="animate-spin" /> : <X size={15} />} Cancel
          </button>
        </div>
      )}
    </div>
  );
}
