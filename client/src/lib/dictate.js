import { useSyncExternalStore } from 'react';
import { claimMic } from './voice';

// Speaking into a note box (components/TalkBox.jsx). It listens until it is tapped again, and each
// time the speaker pauses, what was said so far is sent and typed, so the words appear while the
// person is still talking. The server turns speech into words: server/dictation.js.

// ---------- where to send it ----------
// Empty until an app that can do it says so: the staff app and the tenant portal have routes of their own,
// and the public pages have none.
let route = null;
const watchers = new Set();
export function dictateTo(path) { route = path; for (const w of watchers) w(); }
const here = () => (typeof window !== 'undefined' && navigator.mediaDevices?.getUserMedia && window.MediaRecorder ? route : null);
export const useDictation = () => useSyncExternalStore((w) => { watchers.add(w); return () => watchers.delete(w); }, here);

const PAUSE = 900;         // quiet this long ends a stretch
const LONG = 15000;        // after this much talking without one,
const SHORT_PAUSE = 300;   // a breath is enough
const MOST = 45000;        // and a stretch is never longer than this
const SPEECH = 250;        // shorter than this is a cough
const FORGOTTEN = 25000;   // nothing said for this long: the microphone was left on

async function words(blob, before) {
  const form = new FormData();
  form.append('before', before);
  form.append('audio', blob, `voice.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`);
  const res = await fetch(`/api${route}`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) window.dispatchEvent(new Event('jarvis:signedout'));
  if (!res.ok) throw new Error(data.error || 'That could not be turned into text. Please try again.');
  return String(data.text || '').trim();
}

/**
 * Listen until told to stop. `before()` gives what the box says now, `onWords` gets each stretch in the
 * order it was said, `onState` is 'on', 'writing' (stopped, the last words are on their way) or 'off'.
 * Returns { stop } (types what was said) and { drop } (the box is gone: types nothing more).
 */
export function dictate({ before, onWords, onState, onLevel, onError }) {
  let stream, ctx, rec, timer, over = false, dropped = false;
  let queue = Promise.resolve(); // one at a time, so the words keep their order
  let release = () => {};

  const type = (blob) => {
    queue = queue.then(async () => {
      if (dropped) return;
      const text = await words(blob, before());
      if (text && !dropped) onWords(text);
    }).catch((e) => { if (!dropped) onError(e.message); });
  };

  const end = () => {
    if (over) return;
    over = true;
    clearInterval(timer);
    if (rec?.state === 'recording') rec.stop();
    stream?.getTracks().forEach((t) => t.stop());
    ctx?.close().catch(() => {});
    release();
    if (!dropped) onState('writing');
    queue = queue.then(() => { if (!dropped) onState('off'); });
  };

  const job = { stop: end, drop: () => { dropped = true; end(); } };

  // Made inside the tap: a phone leaves a sound meter made later switched off.
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  release = claimMic({ abort: end, finish: end });
  onState('on');

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      if (over) return;
      dropped = true; end(); onState('off');
      onError('The microphone is not allowed. Allow it for this site in the browser settings, then tap again.');
      return;
    }
    if (over) { stream.getTracks().forEach((t) => t.stop()); return; }

    ctx.resume?.().catch(() => {});
    const meter = ctx.createAnalyser();
    meter.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(meter);
    const buf = new Float32Array(meter.fftSize);
    const deaf = () => ctx.state !== 'running'; // no meter: send everything, and stop only when told

    const kind = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    let begun, loudFor, quietAt, floor = 0.008, heardAt = Date.now();

    const stretch = () => {
      const parts = [];
      const mine = { spoke: false };
      rec = new MediaRecorder(stream, { ...(kind ? { mimeType: kind } : {}), audioBitsPerSecond: 64000 });
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      rec.onstop = () => {
        const blob = new Blob(parts, { type: kind || 'audio/webm' });
        if ((mine.spoke || deaf()) && blob.size > 1200) type(blob);
      };
      rec.heard = mine;
      rec.start();
      begun = Date.now(); loudFor = 0; quietAt = null;
    };
    stretch();

    let last = Date.now();
    timer = setInterval(() => {
      const t = Date.now(), step = t - last;
      last = t;
      meter.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      const level = Math.sqrt(sum / buf.length);
      onLevel?.(level);
      const loud = level > Math.max(floor * 2.5, 0.01);
      if (!loud) floor = floor * 0.95 + level * 0.05;

      if (loud) {
        loudFor += step; quietAt = null; heardAt = t;
        if (loudFor >= SPEECH) rec.heard.spoke = true;
      } else {
        quietAt ??= t;
        if (!rec.heard.spoke && t - quietAt > PAUSE) loudFor = 0;
      }
      const long = t - begun;
      const pause = quietAt && t - quietAt > (long > LONG ? SHORT_PAUSE : PAUSE);
      if ((rec.heard.spoke && pause) || long > MOST) { rec.stop(); stretch(); }
      else if (!deaf() && t - heardAt > FORGOTTEN) end();
    }, 60);
  })();

  return job;
}
