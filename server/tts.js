// Spoken replies: register a snippet, then fetch its audio (and keep it on disk).
//
// Two steps, because <audio> can only load a GET URL and the reply text is too
// long to put in one. The app asks for a reply in short pieces (lib/voice.js), so
// the first is there soon and each next one is made while the one before plays.
// Finished audio is kept by content: reading the same reply again is instant and free.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { DATA_DIR } from './config.js';
import { readAloud } from './readAloud.js';

const DIR = `${DATA_DIR}/tts`;
const MAX_BYTES = 200 * 1024 * 1024; // over an hour of speech; the oldest are dropped
const PENDING_TTL = 10 * 60000; // a registered snippet is playable for 10 minutes

mkdirSync(DIR, { recursive: true });

const file = (key) => `${DIR}/${key}.wav`;
const pending = new Map(); // key -> { userId, text, voice, tone, at }

// Markdown reads badly out loud: drop code blocks, bullets, emphasis and link URLs.
export const spoken = (raw) => String(raw || '')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/```drawing[\s\S]*?(```|$)/g, ' ')
  .replace(/```[\s\S]*?```/g, ' (code omitted) ')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/[*_#>`|]/g, '')
  .trim();

// Same text in the same voice = same key, so a replay hits the cache. The 2: how it is read has changed since.
export function prepare({ userId, text, voice, tone }) {
  const key = createHash('sha256').update(`2|${voice}|${tone || ''}|${text}`).digest('hex').slice(0, 32);
  pending.set(key, { userId, text, voice, tone, at: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.at > PENDING_TTL) pending.delete(k);
  return { key, cached: existsSync(file(key)) };
}

export const cachedPath = (key) => (/^[a-f0-9]{32}$/.test(key) && existsSync(file(key)) ? file(key) : null);

export const claim = (key, userId) => {
  const job = pending.get(key);
  return job && job.userId === userId ? job : null;
};

const making = new Map(); // key -> { done, ctrl, listeners }: two who ask for the same piece wait for one

/** Makes a piece and sends it. Hanging up stops it, unless somebody else waits for the same one. */
export async function streamTo(key, job, res, make = readAloud) {
  let m = making.get(key);
  if (!m) {
    const ctrl = new AbortController();
    m = { ctrl, listeners: 0, done: make(job.text, job.voice, job.tone, ctrl.signal).then((sound) => keep(key, sound)).finally(() => making.delete(key)) };
    making.set(key, m);
  }
  m.listeners++;
  let gone = false;
  res.on('close', () => { gone = true; if (--m.listeners === 0) m.ctrl.abort(); });
  try {
    await m.done;
  } catch (e) {
    if (gone) return; // gave up before the first note
    throw e;
  }
  if (!gone) res.sendFile(file(key));
}

// Written beside its place and then moved there, so half a file is never played.
function keep(key, sound) {
  const tmp = `${file(key)}.${randomUUID()}.part`;
  writeFileSync(tmp, sound);
  renameSync(tmp, file(key));
  prune();
}

function prune() {
  const all = readdirSync(DIR).map((f) => { try { const s = statSync(`${DIR}/${f}`); return { f, at: s.mtimeMs, size: s.size }; } catch { return null; } }).filter(Boolean);
  const drop = (f) => { try { unlinkSync(`${DIR}/${f}`); } catch { /* raced */ } };
  for (const x of all) if (x.f.endsWith('.mp3') || (x.f.endsWith('.part') && Date.now() - x.at > 3600_000)) drop(x.f); // from the voice before, or left by a crash
  let size = 0;
  for (const x of all.filter((y) => y.f.endsWith('.wav')).sort((a, c) => c.at - a.at)) if ((size += x.size) > MAX_BYTES) drop(x.f);
}
