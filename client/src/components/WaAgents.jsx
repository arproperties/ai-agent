import { Fragment, useEffect, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { Booking } from './WaSettings';
import { TextRules, WordRules } from './WaRules';
import { ReemAgent } from './WaReem';

// The WhatsApp inbox's Agents screen (server/waAgents.js): the AI agents that answer guests, each from its own notes,
// and the default reply for everything they do not cover.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';
const BTN = 'rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40';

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

  const accounting = (
        <section className="space-y-2 rounded-2xl bg-white/5 p-4">
          <div className="flex items-center gap-2">
            <div className="flex-1 font-medium">3. Accounting agent <span className="text-sm font-normal text-mute">/accounts · built in</span></div>
            <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={data.accounts} onChange={(e) => setData({ ...data, accounts: e.target.checked })} />Automatic reply</label>
          </div>
          <label className="block text-xs text-mute">When someone types /accounts, send this. Anything your rules do not cover is left for you to answer in Messages.
            <textarea value={data.accountsReply || ''} onChange={(e) => setData({ ...data, accountsReply: e.target.value })} rows={2} maxLength={1000} className={`${FIELD} mt-1 text-sm text-white`} />
          </label>
      <WordRules list={data.accountingRules || []} onChange={(accountingRules) => setData({ ...data, accountingRules })} />
        </section>
  );

  return (
    <div className="max-w-3xl space-y-4">
      <Booking />
      <form onSubmit={save} className="space-y-4">
        {data.agents.map((a, i) => (
          <Fragment key={a.id ?? `new${a.key}`}>
          <section className="space-y-2 rounded-2xl bg-white/5 p-4">
            <div className="flex items-center gap-2">
              <span className="font-medium">{i ? i + 3 : 2}.</span>
              <input value={a.name} onChange={(e) => setAgent(i, { name: e.target.value })} maxLength={40} aria-label="Agent name" placeholder="Name, like Reception" className={`${FIELD} flex-1`} />
              <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={a.active} onChange={(e) => setAgent(i, { active: e.target.checked })} />Automatic reply</label>
              <button type="button" onClick={() => window.confirm(`Delete "${a.name || 'this agent'}"?`) && setData({ ...data, agents: data.agents.filter((_, j) => j !== i) })} aria-label={`Delete ${a.name}`} className="grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10"><Trash2 size={16} /></button>
            </div>
            <TextRules value={a.instructions} name={a.name || 'Agent'} onChange={(instructions) => setAgent(i, { instructions })} />
          </section>
          {i === 0 && accounting}
          </Fragment>
        ))}
        {!data.agents.length && accounting}
        <button type="button" onClick={() => setData({ ...data, agents: [...data.agents, { key: Date.now(), name: '', instructions: '', active: true }] })} disabled={data.agents.length >= 10} className="flex items-center gap-1 text-sm text-mute disabled:opacity-40"><Plus size={16} />Add agent</button>

        <label className="block rounded-2xl bg-white/5 p-4 text-sm">Default reply, when a question is outside every agent's rules
          <textarea value={data.fallback} onChange={(e) => setData({ ...data, fallback: e.target.value })} rows={2} maxLength={1000} className={`${FIELD} mt-1`} />
          <span className="text-xs text-mute">Agents stay quiet for 12 hours after you reply to someone yourself. Each AI reply is charged.</span>
        </label>

        <div className="flex items-center gap-3">
          <button className={BTN} disabled={busy}>Save</button>
          {msg && <span className="text-sm text-mute">{msg}</span>}
        </div>
      </form>

      <ReemAgent />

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
