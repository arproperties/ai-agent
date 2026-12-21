import { Plus, Trash2 } from 'lucide-react';

// The rule lists on the Agents screen.

const FIELD = 'glass w-full rounded-xl px-3.5 py-2 text-sm outline-none focus:border-p1/70';
const ICON = 'grid size-9 shrink-0 place-items-center rounded-full text-mute hover:bg-white/10';
const ADD = 'flex items-center gap-1 text-sm text-mute';

/** An AI agent's rules: one sentence each, kept as the lines of its notes. */
export function TextRules({ value, onChange, name }) {
  const lines = value === '' ? [] : value.split('\n');
  // one empty row is kept as a space, so clearing it to retype does not remove it
  const put = (next) => onChange(next.length === 1 && next[0] === '' ? ' ' : next.join('\n'));
  return (
    <div className="space-y-2">
      <div className="text-xs text-mute">Rules: what it may answer, and how</div>
      {lines.map((line, i) => (
        <div key={i} className="flex items-center gap-2">
          <input value={line} onChange={(e) => put(lines.map((l, j) => (j === i ? e.target.value : l)))} aria-label={`${name}: rule ${i + 1}`} className={FIELD} />
          <button type="button" onClick={() => put(lines.filter((_, j) => j !== i))} aria-label={`Delete rule ${i + 1}`} className={ICON}><Trash2 size={15} /></button>
        </div>
      ))}
      <button type="button" onClick={() => put([...lines, lines.length ? '' : ' '])} className={ADD}><Plus size={15} />Add rule</button>
    </div>
  );
}

/** Rules for an agent with no AI: when they write these words, send this reply. */
export function WordRules({ list, onChange }) {
  const set = (i, patch) => onChange(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      <div className="text-xs text-mute">Rules: when they write these words in this chat, send this reply. Put commas between words.</div>
      {list.map((r, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <input value={r.words} onChange={(e) => set(i, { words: e.target.value })} aria-label={`Rule ${i + 1}: words`} placeholder="parking, car" className={`${FIELD} !w-48`} />
          <input value={r.reply} onChange={(e) => set(i, { reply: e.target.value })} aria-label={`Rule ${i + 1}: reply`} placeholder="Parking is free for one car." className={`${FIELD} min-w-48 !w-auto flex-1`} />
          <button type="button" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label={`Delete rule ${i + 1}`} className={ICON}><Trash2 size={15} /></button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...list, { words: '', reply: '' }])} disabled={list.length >= 30} className={ADD}><Plus size={15} />Add rule</button>
    </div>
  );
}
