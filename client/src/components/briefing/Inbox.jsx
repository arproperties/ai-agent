import { useEffect, useState } from 'react';
import { Mail, Reply, Check, BellOff, Star, Undo2, Loader2 } from 'lucide-react';
import { api } from '../../lib/api';
import { ago, sinceLabel } from './parts';
import MailReader, { askReply } from './MailReader';

/**
 * The boss's own inbox, as Reem sorted it in the background (server/inboxSort.js): what needs
 * him first, urgent ones on top, one line each on what is wanted. Tapping an email opens it on
 * the spot to read (MailReader; the priority queue's emails open there too, by the reem:open-mail event); Reply asks Reem for a draft (the usual draft card, so nothing goes out without his
 * OK). "Not important" and "Important" teach Reem the sender; Done takes it off the list.
 *
 * hud: drawn inside the Command display; otherwise as a soft glass panel (Aurora, Cinematic).
 */
export default function Inbox({ inbox, onAsk, hud = false }) {
  const [tab, setTab] = useState('needs');
  const [needs, setNeeds] = useState(inbox?.needs || []);
  const [fyi, setFyi] = useState(inbox?.fyi || []);
  const [busy, setBusy] = useState(0);
  const [undo, setUndo] = useState(null); // the last email taken off, for one tap back
  const [reading, setReading] = useState(null); // the email open on screen
  useEffect(() => {
    const on = (e) => setReading(e.detail);
    window.addEventListener('reem:open-mail', on);
    return () => window.removeEventListener('reem:open-mail', on);
  }, []);
  useEffect(() => { setNeeds(inbox?.needs || []); setFyi(inbox?.fyi || []); }, [inbox]);
  useEffect(() => { if (!undo) return undefined; const t = setTimeout(() => setUndo(null), 6000); return () => clearTimeout(t); }, [undo]);

  if (!inbox || !inbox.on) return null;
  const c = hud ? HUD : SOFT;

  const act = async (it, action) => {
    setBusy(it.id);
    try {
      const out = await api.post(`/briefing/inbox/${it.id}`, { action });
      setNeeds((l) => l.filter((x) => x.id !== it.id));
      setFyi((l) => l.filter((x) => x.id !== it.id));
      if (out.group === 'needs' && out.state === 'open') setNeeds((l) => [out, ...l]);
      else if (out.group === 'fyi') setFyi((l) => [out, ...l]);
      if (action !== 'reopen') setUndo({ it, action });
    } finally { setBusy(0); }
  };
  const open = (it) => setReading(it);
  const reply = (it) => onAsk(askReply(it));

  const head = !inbox.connected ? 'Connect your mailbox under Email and Reem will sort it for you.'
    : !inbox.checked_at ? 'Reem is reading your inbox for the first time…'
      : `Sorted ${ago(inbox.checked_at)} · ${inbox.today?.total || 0} new today · ${inbox.today?.ignored || 0} ignored`;
  const list = tab === 'needs' ? needs : fyi;

  return (
    <section id="reem-inbox" className={c.wrap}>
      <div className={c.top}>
        <span className={c.title}><Mail size={hud ? 14 : 16} /> {hud ? 'INBOX · SORTED BY REEM' : 'Your inbox, sorted by Reem'}</span>
        {inbox.connected && (
          <span className={c.tabs} role="tablist">
            <button role="tab" aria-selected={tab === 'needs'} onClick={() => setTab('needs')} className={c.tab(tab === 'needs')}>
              {hud ? 'NEEDS YOU' : 'Needs you'} <b>{needs.length}</b>
            </button>
            <button role="tab" aria-selected={tab === 'fyi'} onClick={() => setTab('fyi')} className={c.tab(tab === 'fyi')}>
              {hud ? 'FOR YOUR INFO' : 'For your info'} <b>{fyi.length}</b>
            </button>
          </span>
        )}
      </div>
      <p className={c.meta}>
        {!inbox.checked_at && inbox.connected && <Loader2 size={12} className="mr-1 inline animate-spin" />}
        {hud ? head.toUpperCase() : head}
        {inbox.error && <span className={c.err}> · {hud ? 'LAST LOOK FAILED, RETRYING' : 'last look failed, trying again'}</span>}
        {inbox.connected && (
          <>{' · '}<button onClick={() => window.dispatchEvent(new Event('reem:my-inbox'))} className="underline underline-offset-2 hover:opacity-80">
            {hud ? 'OPEN MY INBOX · REPLIES READY' : 'Open my inbox, replies ready'}
          </button></>
        )}
      </p>

      {inbox.connected && inbox.checked_at && list.length === 0 && (
        <p className={c.empty}>{tab === 'needs' ? (hud ? 'NOTHING NEEDS YOU · INBOX CLEAR' : 'Nothing in your inbox needs you right now.') : (hud ? 'NOTHING ELSE TODAY' : 'Nothing else came in today.')}</p>
      )}

      <div className={c.list}>
        {list.slice(0, 12).map((it) => (
          <div key={it.id} className={c.row(it.urgent && tab === 'needs')}>
            <button onClick={() => open(it)} className="flex min-w-0 flex-1 items-start gap-2.5 text-left" title="Open the email">
              <i className={c.dot(it.urgent && tab === 'needs')} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <b className={c.from}>{it.from}</b>
                  {it.urgent && tab === 'needs' && <span className={c.urgent}>{hud ? 'URGENT' : 'Urgent'}</span>}
                  <span className={c.when}>{sinceLabel(it.at)}</span>
                </span>
                <span className={c.reason}>{it.reason}</span>
                <span className={c.subject}>{it.subject}</span>
              </span>
            </button>
            <span className={c.acts}>
              {tab === 'needs' ? (
                <>
                  <button onClick={() => reply(it)} className={c.btn(true)} title="Ask Reem for a draft reply"><Reply size={13} /> {hud ? 'REPLY' : 'Reply'}</button>
                  <button disabled={busy === it.id} onClick={() => act(it, 'not_important')} className={c.btn()} title="Not important: Reem remembers this sender"><BellOff size={13} /><span className="max-sm:hidden"> {hud ? 'NOT IMPORTANT' : 'Not important'}</span></button>
                  <button disabled={busy === it.id} onClick={() => act(it, 'done')} className={c.btn()} title="Done: take it off the list"><Check size={13} /><span className="max-sm:hidden"> {hud ? 'DONE' : 'Done'}</span></button>
                </>
              ) : (
                <button disabled={busy === it.id} onClick={() => act(it, 'important')} className={c.btn()} title="Important: always show this sender under Needs you"><Star size={13} /><span className="max-sm:hidden"> {hud ? 'IMPORTANT' : 'Important'}</span></button>
              )}
            </span>
          </div>
        ))}
      </div>

      {reading && <MailReader item={reading} onAsk={onAsk} onDone={needs.some((x) => x.id === reading.id) ? (it) => act(it, 'done') : null} onClose={() => setReading(null)} />}

      {undo && (
        <p className={c.meta}>
          {undo.action === 'done' ? 'Taken off the list.' : undo.action === 'not_important' ? `Moved to For your info. Reem will treat ${undo.it.from} the same from now on.` : `Reem will show ${undo.it.from} under Needs you from now on.`}
          {' '}<button onClick={() => { act(undo.it, undo.action === 'done' ? 'reopen' : undo.action === 'important' ? 'not_important' : 'important'); setUndo(null); }} className="inline-flex items-center gap-1 underline underline-offset-2"><Undo2 size={12} /> Undo</button>
        </p>
      )}
    </section>
  );
}

const HUD = {
  wrap: 'hud-panel hud-inbox',
  top: 'hud-inbox-top',
  title: 'hud-inbox-title',
  tabs: 'hud-inbox-tabs',
  tab: (on) => `hud-inbox-tab ${on ? 'on' : ''}`,
  meta: 'hud-inbox-meta',
  err: 'text-[var(--hud-alert)]',
  empty: 'py-5 text-center text-xs text-[var(--hud-ok)]',
  list: 'hud-inbox-list',
  row: (u) => `hud-mail ${u ? 'urgent' : ''}`,
  dot: (u) => `hud-mail-dot ${u ? 'urgent' : ''}`,
  from: 'hud-mail-from',
  urgent: 'hud-mail-urgent',
  when: 'hud-mail-when',
  reason: 'hud-mail-reason',
  subject: 'hud-mail-subject',
  acts: 'hud-mail-acts',
  btn: (main) => `hud-btn hud-mail-btn ${main ? 'main' : ''}`,
};

const SOFT = {
  wrap: 'bf-panel w-full text-left',
  top: 'flex flex-wrap items-center gap-3',
  title: 'flex flex-1 items-center gap-2 text-sm font-medium',
  tabs: 'flex gap-1 rounded-full border border-stroke p-0.5',
  tab: (on) => `rounded-full px-3 py-1 text-xs ${on ? 'bg-p1/15 text-txt' : 'text-mute hover:text-txt'}`,
  meta: 'mt-1 text-xs text-mute',
  err: 'text-bad',
  empty: 'py-4 text-center text-sm text-mute',
  list: 'mt-3 flex flex-col gap-2',
  row: (u) => `flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2.5 ${u ? 'border-bad/40 bg-bad/5' : 'border-stroke'}`,
  dot: (u) => `mt-1.5 size-2 shrink-0 rounded-full ${u ? 'bg-bad animate-pulse' : 'bg-p1'}`,
  from: 'truncate text-sm font-medium',
  urgent: 'rounded-full bg-bad/15 px-2 text-[10px] font-medium text-bad',
  when: 'ml-auto shrink-0 text-[11px] text-mute',
  reason: 'block text-[13px]',
  subject: 'block truncate text-[11px] text-mute',
  acts: 'flex shrink-0 gap-1.5',
  btn: (main) => `inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs disabled:opacity-50 ${main ? 'border-p1/50 text-p1' : 'border-stroke text-mute hover:text-txt'}`,
};
