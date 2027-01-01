import { api } from './api';
import { claimMic, stopSpeaking } from './voice';
import { makeTalk } from './talk';

// The line of a call to Riley. The sound goes straight between this browser and the voice service (server/call.js opens
// it), and everything that is not sound comes and goes on the same line: what was said, what has to be looked up, and the
// answers. A line is paid for by the minute, so it ends by itself when nobody has spoken for a while, and after half an hour.

const QUIET = 90_000;
const LONGEST = 30 * 60_000;
const SPEAKING = 0.01; // loudness of the voice, above which it is talking

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** What went wrong with the microphone, in words that say what to do. */
function micTrouble(e) {
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') return 'The microphone is not allowed. Allow it for Riley in the settings, then call again.';
  if (e?.name === 'NotFoundError') return 'No microphone was found.';
  return 'The microphone could not be used. Close other apps that are using it, then call again.';
}

/** The browser's offer, once it knows how it can be reached. */
async function offerOf(pc) {
  await pc.setLocalDescription(await pc.createOffer());
  for (let waited = 0; pc.iceGatheringState !== 'complete' && waited < 4000; waited += 50) await sleep(50);
  return pc.localDescription.sdp;
}

/**
 * Calls Riley. `ask(question, heard)` answers one question (Chat.jsx send). `on` is told about the call as it goes:
 *   state  'connecting' | 'listening' | 'looking' | 'speaking' | 'ended'
 *   lines  what was said, both sides      level  how loud the person is, 0 to 1      ended(why)  once, '' when they hung up
 * Call it straight from a press: a phone lets a page make sound and hear only then.
 */
export function startCall({ conversationId, me, ask, on }) {
  let pc; let mic; let events; let ctx; let wake; let meter; let giveBack = () => {};
  let over = false; let started = 0; let lastSound = Date.now(); let muted = false; let state = '';
  const audio = new Audio();
  audio.autoplay = true;
  audio.playsInline = true;

  const show = (s) => { if (s !== state) { state = s; on.state?.(s); } };
  const out = (event) => { if (events?.readyState === 'open') events.send(JSON.stringify(event)); };
  let n = 0;
  const talk = makeTalk({
    ask, me,
    tell: (kind, lookup, content) => { lastSound = Date.now(); out({ type: `session.${kind}.append`, event_id: `say_${++n}`, delegation_id: lookup, content }); },
    onLines: (l) => on.lines?.(l),
  });

  const release = () => {
    clearInterval(meter);
    document.removeEventListener('visibilitychange', holdScreen);
    mic?.getTracks().forEach((t) => t.stop());
    wake?.release().catch(() => {});
    ctx?.close().catch(() => {});
    audio.srcObject = null;
    giveBack();
  };
  /** Ends it. The line is told first and given a moment to close, so the minutes stop there. */
  const end = (why = '') => {
    if (over) return;
    over = true;
    talk.end(); release(); show('ended');
    const line = pc;
    if (events?.readyState === 'open') { out({ type: 'session.close' }); setTimeout(() => line?.close(), 3000); } else line?.close();
    on.ended?.(why);
  };

  async function holdScreen() {
    try { if (!over && document.visibilityState === 'visible') wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  }

  // How loud each side is, a few times a second: the ring, what the screen says, and whether anybody is still there.
  const listen = () => {
    let analyser; let buf;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      ctx.resume?.();
      analyser = ctx.createAnalyser(); analyser.fftSize = 1024; buf = new Float32Array(analyser.fftSize);
      ctx.createMediaStreamSource(mic).connect(analyser);
    } catch { analyser = null; } // only the ring is lost
    let spoke = 0;
    meter = setInterval(() => {
      const now = Date.now();
      if (analyser) {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        on.level?.(muted ? 0 : Math.min(1, Math.sqrt(sum / buf.length) * 14));
      }
      const loud = pc.getReceivers().some((r) => r.track?.kind === 'audio' && (r.getSynchronizationSources?.() || []).some((s) => s.audioLevel > SPEAKING));
      if (loud || now - heardRiley < 700) { spoke = now; lastSound = now; }
      if (!started) return;
      if (talk.busy()) lastSound = now;
      show(now - spoke < 500 ? 'speaking' : talk.busy() ? 'looking' : 'listening');
      if (now - lastSound > QUIET) end('The call ended because nobody was talking.');
      else if (now - started > LONGEST) end('The call ended after 30 minutes. You can call again.');
    }, 120);
  };
  let heardRiley = 0;

  const got = (e) => {
    if (over) return;
    if (e.type === 'session.started') { started = Date.now(); lastSound = started; on.started?.(started); }
    else if (e.type === 'session.input_transcript.delta') { lastSound = Date.now(); talk.add('me', e.delta, e.start_ms, e.end_ms); }
    else if (e.type === 'session.output_transcript.delta') { heardRiley = Date.now(); talk.add('riley', e.delta, e.start_ms, e.end_ms); }
    else if (e.type === 'session.delegation.created') talk.lookUp(e.delegation.id);
    else if (e.type === 'session.closed') end(e.reason === 'expired' ? 'The call reached its time limit. You can call again.' : 'The call was cut off. Please call again.');
    else if (e.type === 'error') console.error('[call]', e.error?.code || '', e.error?.message || '');
  };

  (async () => {
    show('connecting');
    stopSpeaking();
    audio.play().catch(() => {}); // within the press, so the phone lets it play when the voice arrives
    giveBack = claimMic({ abort: () => end(''), finish: () => end('') });
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { end(micTrouble(e)); return; }
    if (over) { mic.getTracks().forEach((t) => t.stop()); return; }
    try {
      holdScreen();
      document.addEventListener('visibilitychange', holdScreen);
      pc = new RTCPeerConnection();
      pc.addEventListener('track', (e) => { audio.srcObject = new MediaStream([e.track]); audio.play().catch(() => {}); });
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed') end('The call was cut off. Check the internet and call again.');
      });
      mic.getAudioTracks().forEach((t) => pc.addTrack(t, mic));
      events = pc.createDataChannel('oai-events');
      events.addEventListener('message', ({ data }) => { try { got(JSON.parse(data)); } catch (e) { console.error('[call]', e.message); } });
      events.addEventListener('close', () => end('The call was cut off. Please call again.'));
      listen();
      const sdp = await offerOf(pc);
      if (over) return;
      const back = await api.post('/voice/call', { sdp, conversationId });
      if (over) { pc.close(); return; }
      await pc.setRemoteDescription({ type: 'answer', sdp: back.sdp });
      await sleep(15_000);
      if (!started) end('The call could not connect. Check the internet and call again.');
    } catch (e) { end(e.message); }
  })();

  return {
    end: () => end(''),
    mute: (yes) => { muted = yes; mic?.getAudioTracks().forEach((t) => { t.enabled = !yes; }); },
  };
}
