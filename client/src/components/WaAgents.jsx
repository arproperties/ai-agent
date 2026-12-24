import { Fragment, useEffect, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { TextRules } from './WaRules';
import Picker from './Picker';

// "Who answers" in the WhatsApp inbox's Setup (server/waAgents.js): each row picks an agent made on the Agents page,
// and that agent answers guests from its own prompt. The default reply covers everything no agent answers.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';
const BTN = 'rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40';

// Off answers from its notes only; Look up reads saifsys and sends unit photos; Look up and act can also book.
const DOORS = [['none', 'Off'], ['read', 'Look up'], ['write', 'Look up and act']];

export function Agents() {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const load = () => api.get('/wa-inbox/agents').then(setData).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return msg ? <p className="text-sm text-red-300">{msg}</p> : <Loader2 className="animate-spin text-mute" />;

  const setAgent = (i, patch) => setData((d) => ({ ...d, agents: d.agents.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));
  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    if (data.agents.some((a) => a.pick && !a.agent_id)) return setMsg('Pick an agent in every row, or remove the empty row.');
    setBusy(true);
    try {
      // each agent has its own switch: the AI replies while any of them is on
      await api.put('/wa-inbox/agents', { ...data, on: data.agents.some((a) => a.active) });
      await load();
      setMsg('Saved.');
    } catch (err) { setMsg(err.message); }
    setBusy(false);
  };
  const tryIt = async (e) => {
    e.preventDefault();
    setAnswer(null);
    setBusy(true);
    try { setAnswer(await api.post('/wa-inbox/agents/try', { text: question })); } catch (err) { setAnswer({ error: err.message }); }
    setBusy(false);
  };

  const used = new Set(data.agents.map((a) => a.agent_id).filter(Boolean));

  return (
    <div className="max-w-3xl space-y-4">
            <form onSubmit={save} className="space-y-4">
        {data.agents.map((a, i) => (
          <Fragment key={a.id ?? `new${a.key}`}>
          <section className="space-y-2 rounded-2xl bg-white/5 p-4">
            <div className="flex items-center gap-2">
              {a.agent_id || a.pick ? (
                <div className="min-w-0 flex-1"><Picker value={a.agent_id || ''} onChange={(v) => setAgent(i, { agent_id: Number(v) || null, pick: true })} placeholder="Pick an agent" searchPlaceholder="Search agents"
                  options={data.choices.filter((c) => !used.has(c.id) || c.id === a.agent_id).map((c) => ({ value: c.id, label: c.name }))} /></div>
              ) : (
                <input value={a.name} onChange={(e) => setAgent(i, { name: e.target.value })} maxLength={40} aria-label="Agent name" placeholder="Name, like Reception" className={`${FIELD} flex-1`} />
              )}
              <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={a.active} onChange={(e) => setAgent(i, { active: e.target.checked })} />Automatic reply</label>
              <button type="button" onClick={() => window.confirm(`Remove "${a.name || 'this agent'}" from here?`) && setData({ ...data, agents: data.agents.filter((_, j) => j !== i) })} aria-label={`Remove ${a.name}`} className="grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={16} /></button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-mute">saifsys ARS</span>
              <div role="radiogroup" aria-label="What it may do in saifsys" className="flex rounded-full border border-stroke p-1">
                {DOORS.map(([d, label]) => (
                  <button key={d} type="button" role="radio" aria-checked={(a.door || 'none') === d} onClick={() => setAgent(i, { door: d })}
                    className={`rounded-full px-3 py-1 ${(a.door || 'none') === d ? 'bg-white/10 text-txt' : 'text-mute hover:text-txt'}`}>{label}</button>
                ))}
              </div>
            </div>
            {a.agent_id || a.pick
              ? <p className="text-xs text-mute">It answers guests from the prompt of this agent on the Agents page. Change it there.</p>
              : <>
                  <p className="text-xs text-amber-300">An old agent with its own notes. Make it on the Agents page, pick it here, then remove this one.</p>
                  <TextRules value={a.instructions} name={a.name || 'Agent'} onChange={(instructions) => setAgent(i, { instructions })} />
                </>}
          </section>
          </Fragment>
        ))}
        <button type="button" onClick={() => setData({ ...data, agents: [...data.agents, { key: Date.now(), agent_id: null, pick: true, name: '', instructions: '', active: false }] })} disabled={data.agents.length >= 10} className="flex items-center gap-1 text-sm text-mute disabled:opacity-40"><Plus size={16} />Add an agent</button>

        <label className="block rounded-2xl bg-white/5 p-4 text-sm">Default reply, when a question is outside every agent's prompt
          <textarea value={data.fallback} onChange={(e) => setData({ ...data, fallback: e.target.value })} rows={2} maxLength={1000} className={`${FIELD} mt-1`} />
          <span className="text-xs text-mute">Agents stay quiet for 12 hours after you reply to someone yourself. Each AI reply is charged.</span>
        </label>

        <div className="flex items-center gap-3">
          <button className={BTN} disabled={busy}>Save</button>
          {msg && <span className="text-sm text-mute">{msg}</span>}
        </div>
      </form>

      <form onSubmit={tryIt} className="space-y-2 rounded-2xl bg-white/5 p-4">
        <h3 className="font-medium">Try it</h3>
        <p className="text-sm text-mute">Ask a question as a guest would. Nothing is sent to WhatsApp. It uses what you last saved.</p>
        <div className="flex gap-2">
          <input value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Question to try" placeholder="What time is check-in?" className={FIELD} />
          <button className={BTN} disabled={busy || !question.trim()}>Ask</button>
        </div>
        {answer && (answer.error
          ? <p className="text-sm text-red-300">{answer.error}</p>
          : <div><div className="text-xs text-mute">{answer.agent || 'Default reply'}</div><div className="whitespace-pre-wrap rounded-2xl bg-white/10 px-3.5 py-2 text-sm">{answer.reply}</div></div>)}
      </form>
    </div>
  );
}
