import { useCallback, useEffect, useState } from 'react';
import { Loader2, Send, Sparkles, Check, BellOff, Star, RefreshCw, ChevronDown, Paperclip, AlertTriangle, CheckCircle2, PenLine, Clock } from 'lucide-react';
import { api } from '../lib/api';
import { pastePlain } from '../lib/pastePlain.js';
import { ago, sinceLabel } from './briefing/parts';
import Page from './Page';
import MailBody from './MailBody';
import SendLater, { sendWhen } from './SendLater';

// The boss's own inbox, as Reem sorted it (server/inboxSort.js), on a page of its own. Each
// email that needs him opens with a reply already written underneath (server/inboxReply.js):
// read, change a word, Send. The reply is an ordinary waiting draft, so Send is the same
// approve as the chat's draft card, and it goes out from his own mailbox in the same thread
// with everyone kept. A buzz about a new email opens this page.

const primary = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-50';
const quiet = 'flex items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt disabled:opacity-40';

function ReplyBox({ item, onSent }) {
  const [draft, setDraft] = useState(null);
  const [text, setText] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState('write');
  const [error, setError] = useState('');
  const [later, setLater] = useState(false);

  const write = useCallback(async (again = false) => {
    setBusy('write'); setError('');
    try {
      const { draft: d } = await api.post(`/briefing/inbox/${item.id}/reply`, { again, notes: again ? notes : '' });
      setDraft(d); setText(d.body || ''); setNotes('');
    } catch (e) { setError(e.message); }
    setBusy('');
  }, [item.id, notes]);
  useEffect(() => { write(false); }, [item.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // sendAt: book it for that time instead of sending now. A booked reply leaves the list
  // like a sent one; it can be cancelled from its card under Email until it goes.
  const send = async (sendAt = null) => {
    // ___ is where Reem did not know a figure, a date or his decision: never sent as it is.
    if (text.includes('___')) { setError('Fill in the ___ first: Reem left it where it did not know the answer.'); return; }
    setBusy('send'); setError('');
    try {
      if (text !== draft.body) await api.patch(`/email/drafts/${draft.id}`, { body: text });
      await api.post(`/email/drafts/${draft.id}/approve`, { sendAt });
      if (sendAt) {
        await api.post(`/briefing/inbox/${item.id}`, { action: 'done' }).catch(() => {});
        onSent(item, false, sendAt);
        return;
      }
      // Approving starts the send at once; wait a little to say whether it really went.
      let status = 'approved';
      for (let i = 0; i < 15 && !['sent', 'failed'].includes(status); i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const { draft: d } = await api.get(`/email/drafts/${draft.id}`);
        status = d.status;
        if (status === 'failed') throw new Error(`Not sent: ${d.error || 'the mail server refused it'}. Tap Write again to try once more.`);
      }
      await api.post(`/briefing/inbox/${item.id}`, { action: 'done' }).catch(() => {});
      onSent(item, status === 'sent');
    } catch (e) { setError(e.message); setBusy(''); }
  };

  if (!draft && busy === 'write') return <p className="flex items-center gap-2 py-3 text-sm text-mute"><Loader2 size={15} className="animate-spin" /> Reem is writing a reply…</p>;
  const off = !!busy;
  return (
    <div className="space-y-2 border-t border-stroke/60 pt-3">
      {draft && (
        <p className="text-xs text-mute">
          To {draft.to.join(', ')}{draft.cc?.length ? ` · Cc ${draft.cc.join(', ')}` : ''} · {draft.subject}
        </p>
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} onPaste={pastePlain} rows={8} disabled={off} dir="auto"
        className="w-full resize-y rounded-2xl border border-stroke bg-black/20 p-3 text-sm outline-none focus:border-p1/60" />
      <input value={notes} onChange={(e) => setNotes(e.target.value)} disabled={off}
        onKeyDown={(e) => { if (e.key === 'Enter' && notes.trim()) write(true); }}
        placeholder="Tell Reem what to say instead, e.g. “say yes, but from January”"
        className="w-full rounded-full border border-stroke bg-transparent px-4 py-2 text-sm outline-none focus:border-p1/60" />
      {error && <p className="flex items-start gap-1.5 text-sm text-bad"><AlertTriangle size={15} className="mt-0.5 shrink-0" /> {error}</p>}
      <div className="flex flex-wrap gap-2">
        <button onClick={() => write(true)} disabled={off} className={quiet}>
          {busy === 'write' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          {busy === 'write' ? 'Reem is writing…' : 'Write again'}
        </button>
        <span className="flex-1" />
        <button onClick={() => setLater(true)} disabled={off || !draft || !text.trim() || later} className={quiet}>
          <Clock size={14} /> Send later
        </button>
        <button onClick={() => send()} disabled={off || !draft || !text.trim()} className={primary}>
          {busy === 'send' ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send
        </button>
      </div>
      {later && <SendLater busy={busy === 'send'} onPick={(at) => send(at)} onCancel={() => setLater(false)} />}
    </div>
  );
}

function Email({ item, tab, open, onToggle, onAct, onSent, busy }) {
  const [mail, setMail] = useState(null);
  const [error, setError] = useState('');
  const [replying, setReplying] = useState(tab === 'needs');
  useEffect(() => {
    if (!open || mail) return;
    api.get(`/briefing/inbox/${item.id}`).then(setMail).catch((e) => setError(e.message));
  }, [open, item.id, mail]);
  const urgent = item.urgent && tab === 'needs';

  return (
    <div className={`rounded-3xl border p-4 ${urgent ? 'border-bad/40 bg-bad/5' : 'border-stroke bg-white/[0.04]'}`}>
      <button onClick={onToggle} className="flex w-full items-start gap-2 text-left">
        <i className={`mt-2 size-2 shrink-0 rounded-full ${urgent ? 'animate-pulse bg-bad' : tab === 'needs' ? 'bg-p1' : 'bg-stroke'}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p className="min-w-0 truncate font-medium">{item.from}</p>
            {urgent && <span className="shrink-0 rounded-full bg-bad/15 px-2 text-[10px] font-medium text-bad">Urgent</span>}
            <span className="ml-auto shrink-0 text-xs text-mute">{sinceLabel(item.at)}</span>
          </div>
          <p className="text-sm">{item.reason}</p>
          <p className="truncate text-xs text-mute">{item.subject}</p>
        </div>
        <ChevronDown size={18} className={`mt-0.5 shrink-0 text-mute transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {error && <p className="text-sm text-bad">{error}</p>}
          {!mail && !error && <p className="flex items-center gap-2 py-2 text-sm text-mute"><Loader2 size={15} className="animate-spin" /> Opening the email…</p>}
          {mail && (
            <>
              <p className="text-xs text-mute">From {mail.from}{mail.cc ? ` · Cc ${mail.cc}` : ''}</p>
              <MailBody mail={mail} />
              {mail.files.length > 0 && <p className="flex flex-wrap items-center gap-1.5 text-xs text-mute"><Paperclip size={13} /> {mail.files.join(' · ')}</p>}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {!replying && <button onClick={() => setReplying(true)} className={quiet}><PenLine size={14} /> Write a reply</button>}
            {tab === 'needs' ? (
              <>
                <button disabled={busy} onClick={() => onAct(item, 'done')} className={quiet} title="Take it off the list"><Check size={14} /> Done</button>
                <button disabled={busy} onClick={() => onAct(item, 'not_important')} className={quiet} title="Reem remembers this sender"><BellOff size={14} /> Not important</button>
              </>
            ) : (
              <button disabled={busy} onClick={() => onAct(item, 'important')} className={quiet} title="Always show this sender under Needs you"><Star size={14} /> Important</button>
            )}
          </div>
          {replying && <ReplyBox item={item} onSent={onSent} />}
        </div>
      )}
    </div>
  );
}

export default function MyInboxPage({ onBack }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('needs');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(0);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    return api.get('/briefing/inbox').then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (!note) return undefined; const t = setTimeout(() => setNote(''), 5000); return () => clearTimeout(t); }, [note]);

  const drop = (it) => setData((d) => ({ ...d, needs: d.needs.filter((x) => x.id !== it.id), fyi: d.fyi.filter((x) => x.id !== it.id) }));
  const act = async (it, action) => {
    setBusy(it.id);
    try {
      await api.post(`/briefing/inbox/${it.id}`, { action });
      setOpen(null);
      await load();
      setNote(action === 'done' ? 'Taken off the list.' : action === 'not_important' ? `Moved to For your info. Reem will treat ${it.from} the same from now on.` : `Reem will show ${it.from} under Needs you from now on.`);
    } catch (e) { setError(e.message); }
    setBusy(0);
  };
  const sent = (it, done, at) => {
    drop(it); setOpen(null);
    setNote(at ? `Booked: goes to ${it.from} ${sendWhen(at)}. Cancel it under Email if you change your mind.` : done ? `Sent to ${it.from}.` : `Sending to ${it.from}…`);
  };

  const list = data ? (tab === 'needs' ? data.needs || [] : data.fyi || []) : [];
  const t = data?.today;
  return (
    <Page title="My inbox" onBack={onBack}
      action={<button onClick={load} disabled={loading} aria-label="Refresh" className="grid size-10 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><RefreshCw size={18} className={loading ? 'animate-spin' : ''} /></button>}>
      <div className="space-y-3">
        {error && <p className="text-bad">{error}</p>}
        {!data && !error && <div className="grid place-items-center py-10"><Loader2 className="animate-spin text-mute" /></div>}
        {data && !data.connected && <p className="py-6 text-center text-mute">Connect your mailbox under Email and Reem will sort it for you.</p>}
        {data?.connected && !data.on && <p className="py-6 text-center text-mute">Inbox sorting is off. Turn on “Sort my inbox” in the briefing settings.</p>}
        {data?.connected && data.on && (
          <>
            <p className="text-sm text-mute">
              {data.checked_at ? `Sorted ${ago(data.checked_at)}` : 'Reem is reading your inbox for the first time…'}
              {t ? ` · ${t.total} new today · ${t.needs} need you${t.urgent ? ` · ${t.urgent} urgent` : ''}` : ''}
              {data.error && <span className="text-bad"> · last look failed, trying again</span>}
            </p>
            <div className="flex gap-1 rounded-full border border-stroke p-1" role="tablist">
              {[['needs', 'Needs you', data.needs?.length || 0], ['fyi', 'For your info', data.fyi?.length || 0]].map(([k, label, n]) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setOpen(null); }}
                  className={`flex-1 rounded-full px-3 py-2 text-sm ${tab === k ? 'bg-p1/15 text-txt' : 'text-mute hover:text-txt'}`}>
                  {label} <b className="font-medium">{n}</b>
                </button>
              ))}
            </div>
            {note && <p className="flex items-center gap-1.5 text-sm text-emerald-400"><CheckCircle2 size={15} /> {note}</p>}
            {list.length === 0 && <p className="py-6 text-center text-mute">{tab === 'needs' ? 'Nothing in your inbox needs you right now.' : 'Nothing else came in today.'}</p>}
            {list.map((it) => (
              <Email key={`${tab}-${it.id}`} item={it} tab={tab} open={open === it.id} busy={busy === it.id}
                onToggle={() => setOpen(open === it.id ? null : it.id)} onAct={act} onSent={sent} />
            ))}
          </>
        )}
      </div>
    </Page>
  );
}
