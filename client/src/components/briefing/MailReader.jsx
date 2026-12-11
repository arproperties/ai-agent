import { useEffect, useState } from 'react';
import { Mail, Reply, Sparkles, Check, Paperclip, Loader2 } from 'lucide-react';
import { api } from '../../lib/api';
import Sheet from '../Sheet';

export const askAbout = (it) => `Open the email from ${it.from} "${it.subject}" [id: ${it.email_id}] and tell me in short what it says and what I should do.`;
export const askReply = (it) => `Draft a reply to the email from ${it.from} "${it.subject}" [id: ${it.email_id}]. Show me the draft first; do not send it.`;

/**
 * One email from the briefing's inbox, opened on the spot. Tapping an email used to start a
 * chat straight away; now he reads it first, and only "Ask Reem" or "Reply" goes to the chat.
 */
export default function MailReader({ item, onAsk, onDone, onClose }) {
  const [mail, setMail] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api.get(`/briefing/inbox/${item.id}`).then((m) => live && setMail(m)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [item.id]);

  const go = (text) => { onClose(); onAsk(text); };
  const when = mail?.date ? new Date(mail.date).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' }) : '';
  const btn = 'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm';

  return (
    <Sheet title={item.subject} icon={<Mail size={18} className="shrink-0 text-p1" />} wide="text" onClose={onClose}>
      <div className="flex flex-wrap gap-2 pb-3">
        <button onClick={() => go(askReply(item))} className={`${btn} border-p1/50 text-p1`}><Reply size={14} /> Reply</button>
        <button onClick={() => go(askAbout(item))} className={`${btn} border-stroke text-mute hover:text-txt`}><Sparkles size={14} /> Ask Reem</button>
        {onDone && <button onClick={() => { onDone(item); onClose(); }} className={`${btn} border-stroke text-mute hover:text-txt`}><Check size={14} /> Done</button>}
      </div>
      {item.reason && <p className="mb-3 rounded-xl bg-p1/10 px-3 py-2 text-sm"><Sparkles size={13} className="mr-1 inline text-p1" />{item.reason}</p>}
      {error && <p className="text-sm text-bad">{error}</p>}
      {!mail && !error && <p className="flex items-center gap-2 py-6 text-sm text-mute"><Loader2 size={15} className="animate-spin" /> Opening the email…</p>}
      {mail && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-b border-stroke pb-3 text-[13px]">
            <dt className="text-mute">From</dt><dd className="min-w-0 break-words">{mail.from}</dd>
            <dt className="text-mute">To</dt><dd className="min-w-0 break-words">{mail.to}</dd>
            {mail.cc && <><dt className="text-mute">Cc</dt><dd className="min-w-0 break-words">{mail.cc}</dd></>}
            {when && <><dt className="text-mute">Date</dt><dd>{when}</dd></>}
          </dl>
          {mail.files.length > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-mute"><Paperclip size={13} /> {mail.files.join(' · ')}</p>
          )}
          <div className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed" dir="auto">{mail.body || '(no text)'}</div>
        </>
      )}
    </Sheet>
  );
}
