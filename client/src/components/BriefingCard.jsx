import { useEffect, useRef, useState } from 'react';
import { Settings2, X, Palette, Check, ChevronDown, Volume2, Square } from 'lucide-react';
import { api } from '../lib/api';
import Orb from './Orb';
import { buildModel, speak } from './briefing/parts';
import { speakText, stopSpeaking, unlockAudio } from '../lib/voice';
import Command from './briefing/Command';
import Aurora from './briefing/Aurora';
import Cinematic from './briefing/Cinematic';

/**
 * The briefing (server/briefing.js): Reem speaks first. The master is greeted, told what Reem's
 * team did while he was away, what waits on him and what to do first; every line opens the
 * thing itself. The same facts come in three looks, picked from the Style menu on top and
 * remembered on this device: Command (a Jarvis-style display), Aurora (soft glass) and
 * Cinematic (one story at a time). Command is the default. Classic is the home screen as it
 * always was: only the Style menu shows, and the briefing is not even fetched.
 *
 * onShown('loading' | 'on' | 'off') lets the chat keep its plain welcome when this is off.
 */
const STYLES = [
  { key: 'classic', name: 'Classic', about: 'The home screen as it is today' },
  { key: 'command', name: 'Command', about: 'Jarvis-style display: 3D core, live crew log' },
  { key: 'aurora', name: 'Aurora', about: 'Soft glass tiles and floating numbers' },
  { key: 'cinematic', name: 'Cinematic', about: 'Reem presents one thing at a time' },
];
const STYLE_KEY = 'reem:briefing-style';
const VIEWS = { command: Command, aurora: Aurora, cinematic: Cinematic };
const DEFAULT_STYLE = 'command';

/**
 * What Reem says out loud when the master opens Reem (2026-12-14): the greeting, how much
 * email came in today and how much needs him, the top three in one line each, then the one
 * line of advice. Numbers come straight from the briefing.
 */
export function spokenBriefing(b) {
  const out = [`${b.greeting}.`];
  const i = b.inbox;
  if (i?.on && i.connected && i.today) {
    const n = i.today.total;
    out.push(n ? `You have ${n} new email${n === 1 ? '' : 's'} today in your inbox.` : 'No new email today.');
    const needs = i.needs || [];
    const urgent = needs.filter((x) => x.urgent).length;
    if (needs.length) {
      out.push(`${needs.length === 1 ? 'One needs' : `${needs.length} need`} your answer${urgent ? `, ${urgent} urgent` : ''}.`);
      needs.slice(0, 3).forEach((x, k) => out.push(`${['First', 'Second', 'Third'][k]}, ${x.from}: ${String(x.reason || x.subject).replace(/[.\s]+$/, '')}.`));
    } else out.push('Nothing needs your answer.');
  }
  // The advice often names the first email again; then it has already been said.
  const first = i?.needs?.[0]?.from;
  if (b.advice && !(first && b.advice.includes(first))) out.push(b.advice);
  return out.join(' ');
}

/**
 * Reads the briefing out loud once per visit, in Reem's voice (the browser's own voice when
 * that is not set up). Browsers do not let a page make sound before the person has touched
 * it, so when the first try is refused it waits for the first tap or key, anywhere, and
 * speaks then. state: idle | waiting (for that tap) | loading | speaking.
 */
function useSpokenBriefing(b, enabled) {
  const [state, setState] = useState('idle');
  const done = useRef(false);
  useEffect(() => {
    if (!enabled || !b?.on || !b.speak || !b.fresh || done.current) return undefined;
    done.current = true;
    const text = spokenBriefing(b);
    let gone = false;
    const show = (st) => { if (!gone) setState(st === 'speaking' || st === 'loading' ? st : 'idle'); };
    const browserVoice = () => {
      if (!speak(text)) return show('idle');
      show('speaking');
      const iv = setInterval(() => { if (!window.speechSynthesis.speaking) { clearInterval(iv); show('idle'); } }, 400);
    };
    const off = () => { window.removeEventListener('pointerdown', onTap, true); window.removeEventListener('keydown', onTap, true); };
    function onTap() { off(); unlockAudio(); speakText(text, null, show).catch(browserVoice); }
    speakText(text, null, show).catch((e) => {
      if (gone) return;
      if (e?.name === 'NotAllowedError') {
        setState('waiting');
        window.addEventListener('pointerdown', onTap, true);
        window.addEventListener('keydown', onTap, true);
      } else browserVoice();
    });
    return () => { gone = true; off(); };
  }, [b, enabled]);
  const stop = () => { stopSpeaking(); window.speechSynthesis?.cancel(); setState('idle'); };
  return [state, stop];
}

export default function BriefingCard({ orb = 'idle', dueNow, expiring = [], expiryOf, onOpenPanel, onOpenLists, onOpenFiles, onAsk, onShown, asks }) {
  const [b, setB] = useState(null);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const [style, setStyle] = useState(() => { const s = localStorage.getItem(STYLE_KEY); return VIEWS[s] || s === 'classic' ? s : DEFAULT_STYLE; });
  const classic = style === 'classic';
  const [voice, stopVoice] = useSpokenBriefing(b, !classic && !error);

  const load = () => api.get('/briefing').then(setB).catch((e) => setError(e.message));
  useEffect(() => { if (!classic && !b) load(); }, [classic]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onShown?.(classic || error || (b && !b.on) ? 'off' : b ? 'on' : 'loading'); }, [classic, b, error, onShown]);
  const pick = (s) => { setStyle(s); localStorage.setItem(STYLE_KEY, s); };

  // Classic: the old welcome stays; only the Style menu sits in the top corner.
  if (classic) return <div className="absolute right-4 top-3 z-20"><StylePicker style={style} onPick={pick} /></div>;
  if (error) return null; // the plain welcome takes over, so a failed briefing costs nothing
  if (!b) return <Loading orb={orb} />;
  if (!b.on) {
    return (
      <button onClick={() => api.put('/briefing/settings', { on: true }).then(() => { setB(null); load(); })}
        className="text-xs text-mute underline-offset-2 hover:text-txt hover:underline">Show my briefing</button>
    );
  }

  const m = buildModel(b, { dueNow, expiring, expiryOf, onOpenPanel, onOpenLists, onOpenFiles, onAsk });
  const View = VIEWS[style];
  const hudTools = style === 'command';
  return (
    <div className="w-full max-w-[1800px]">
      {voice !== 'idle' && (
        <div className="pointer-events-none fixed inset-x-0 top-3 z-40 flex justify-center px-4">
          {voice === 'waiting' ? (
            <p className="flex items-center gap-2 rounded-full border border-p1/40 bg-surface/90 px-4 py-2 text-sm shadow-lg backdrop-blur">
              <Volume2 size={15} className="text-p1" /> Tap anywhere to hear your briefing
            </p>
          ) : (
            <button onClick={stopVoice} className="pointer-events-auto flex items-center gap-2 rounded-full border border-p1/40 bg-surface/90 px-4 py-2 text-sm shadow-lg backdrop-blur">
              <Volume2 size={15} className="animate-pulse text-p1" /> {voice === 'loading' ? 'Reem is about to speak…' : 'Reem is reading your briefing'}
              <span className="flex items-center gap-1 text-mute"><Square size={11} fill="currentColor" /> Stop</span>
            </button>
          )}
        </div>
      )}
      {/* Command carries the Style menu and the settings button in its own top bar; the
          other looks have them under the display. */}
      <View key={style} m={m} orb={orb} onAsk={onAsk} onOpenPanel={onOpenPanel} asks={asks}
        tools={hudTools ? (
          <>
            <StylePicker style={style} onPick={pick} hud />
            <button onClick={() => setSettings((v) => !v)} title="Briefing settings" aria-label="Briefing settings" className="hud-btn hud-icon"><Settings2 size={13} /></button>
          </>
        ) : null} />
      <div className="mt-5 flex flex-wrap items-center justify-center gap-3 pb-2 empty:hidden">
        {!hudTools && <StylePicker style={style} onPick={pick} up />}
        {settings
          ? <BriefingSettings b={b} onClose={() => { setSettings(false); load(); }} onSaved={(s) => { setSettings(false); if (!s.on) setB({ ...b, on: false }); else load(); }} />
          : !hudTools && <button onClick={() => setSettings(true)} className="flex items-center gap-1.5 text-xs text-mute hover:text-txt"><Settings2 size={13} /> Briefing settings</button>}
      </div>
    </div>
  );
}

/** The Style menu: a button with the current look, a list of the three. */
function StylePicker({ style, onPick, up = false, hud = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', off);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  const cur = STYLES.find((s) => s.key === style);
  return (
    <div ref={ref} className="relative">
      {hud ? (
        <button onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} className="hud-btn">
          <Palette size={13} /> <span className="max-sm:hidden">STYLE:</span> {cur.name.toUpperCase()} <ChevronDown size={13} className={`transition ${open ? 'rotate-180' : ''}`} />
        </button>
      ) : (
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}
        className="flex items-center gap-2 rounded-full border border-stroke bg-white/[0.06] px-3.5 py-1.5 text-[13px] backdrop-blur hover:border-p1/50">
        <Palette size={14} className="text-p1" /> Style: <b className="font-medium">{cur.name}</b> <ChevronDown size={14} className={`text-mute transition ${open ? 'rotate-180' : ''}`} />
      </button>
      )}
      {open && (
        <div role="listbox" className={`absolute z-30 w-72 font-sans tracking-normal ${up ? 'bottom-full left-1/2 mb-2 -translate-x-1/2' : 'right-0 top-full mt-2'} overflow-hidden rounded-2xl border border-stroke bg-surface p-1.5 text-left shadow-2xl shadow-black/30`}>
          {STYLES.map((s, i) => (
            <button key={s.key} role="option" aria-selected={s.key === style} onClick={() => { onPick(s.key); setOpen(false); }}
              className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-white/[0.07] ${s.key === style ? 'bg-p1/10' : ''}`}>
              <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-gradient-to-br from-p1 to-p3 text-[11px] font-semibold text-white">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <b className="block text-sm font-medium">{s.name}</b>
                <span className="block text-xs text-mute">{s.about}</span>
              </span>
              {s.key === style && <Check size={16} className="mt-1 shrink-0 text-p1" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BriefingSettings({ b, onClose, onSaved }) {
  const [callMe, setCallMe] = useState(b.call_me || '');
  const [busy, setBusy] = useState(false);
  const [inboxOn, setInboxOn] = useState(b.inbox_on !== false);
  const [inboxPush, setInboxPush] = useState(b.inbox_push === true);
  const [speakOn, setSpeakOn] = useState(b.speak !== false);
  const save = (body) => { setBusy(true); api.put('/briefing/settings', body).then(onSaved).finally(() => setBusy(false)); };
  // A switch saves at once and keeps the panel open.
  const keep = (body) => { setBusy(true); api.put('/briefing/settings', body).finally(() => setBusy(false)); };
  return (
    <div className="bf-panel w-full max-w-sm text-left">
      <div className="flex items-center">
        <b className="flex-1 text-sm font-medium">Briefing settings</b>
        <button onClick={onClose} aria-label="Close" className="text-mute hover:text-txt"><X size={16} /></button>
      </div>
      <label className="mt-3 block text-xs text-mute">What should Reem call you?</label>
      <input value={callMe} onChange={(e) => setCallMe(e.target.value)} placeholder="boss" maxLength={40}
        className="mt-1 w-full rounded-xl border border-stroke bg-transparent px-3 py-2 text-sm outline-none focus:border-p1/60" />
      <Toggle on={speakOn} busy={busy} onChange={(v) => { setSpeakOn(v); keep({ speak: v }); }}
        label="Read my briefing aloud" about="When you open Reem, it says how many emails came in and which need you." />
      {/* Phase 2: the inbox sorting and its buzz, each its own switch. */}
      <Toggle on={inboxOn} busy={busy} onChange={(v) => { setInboxOn(v); keep({ inbox_on: v }); }}
        label="Sort my inbox" about="Reem reads your new email and shows what needs you first." />
      {inboxOn && (
        <Toggle on={inboxPush} busy={busy} onChange={(v) => { setInboxPush(v); keep({ inbox_push: v }); }}
          label="Notify me of new emails" about="Each new email that needs you, urgent ones first. Not newsletters or Cc. Never at night." />
      )}
      <div className="mt-3 flex gap-2">
        <button disabled={busy} onClick={() => save({ call_me: callMe })}
          className="flex-1 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">Save</button>
        <button disabled={busy} onClick={() => save({ on: false })}
          className="rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt disabled:opacity-60">Turn off</button>
      </div>
    </div>
  );
}

function Toggle({ on, busy, onChange, label, about }) {
  return (
    <label className="mt-3 flex cursor-pointer items-start gap-3">
      <span className="min-w-0 flex-1">
        <b className="block text-sm font-medium">{label}</b>
        <span className="block text-xs text-mute">{about}</span>
      </span>
      <button type="button" role="switch" aria-checked={on} disabled={busy} onClick={() => onChange(!on)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition disabled:opacity-60 ${on ? 'bg-p1' : 'bg-stroke'}`}>
        <i className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
    </label>
  );
}

function Loading({ orb }) {
  return (
    <div className="flex w-full max-w-6xl flex-col items-center gap-4 py-10">
      <Orb state={orb === 'idle' ? 'thinking' : orb} className="w-[min(40vw,160px)]" />
      <p className="rb-shimmer text-sm">Reem is getting your briefing ready…</p>
    </div>
  );
}
