import { useEffect, useState } from 'react';
import { Loader2, Search, Settings2 } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';

// What guests wrote to the ARS WhatsApp number (server/waInbox.js). Meta's webhook fills it;
// this screen only reads. The master's, because it holds guests' private messages.

const shown = (phone) => {
  const m = /^971(\d{2})(\d{3})(\d{4})$/.exec(phone);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : `+${phone}`;
};
const when = (at) => new Date(Number(at) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';

// The three things Meta's webhook needs, typed once here instead of in the server's .env.
// The app secret is kept encrypted and is never shown again; leave it empty to keep it.
function Setup() {
  const [s, setS] = useState(null);
  const [verifyToken, setVerifyToken] = useState('');
  const [phoneId, setPhoneId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api.get('/wa-inbox/settings').then((d) => { setS(d); setVerifyToken(d.verifyToken); setPhoneId(d.phoneId); }).catch((e) => setMsg(e.message));
  }, []);
  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    try {
      await api.put('/wa-inbox/settings', { verifyToken, phoneId, appSecret });
      setAppSecret('');
      setS(await api.get('/wa-inbox/settings'));
      setMsg('Saved.');
    } catch (err) { setMsg(err.message); }
  };
  if (!s) return null;
  const url = `${window.location.origin}${s.webhookPath}`;
  return (
    <form onSubmit={save} className="mb-4 max-w-xl space-y-3 rounded-2xl bg-white/5 p-4">
      <div className="text-sm text-mute">
        In Meta (your app → WhatsApp → Configuration) set the <b>Callback URL</b> to
        <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Callback URL" className={`${FIELD} mt-1 text-txt`} />
        and the <b>Verify token</b> to the same words as below, then subscribe to <b>messages</b>.
      </div>
      <input value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} placeholder="Verify token (any words you choose)" aria-label="Verify token" className={FIELD} />
      <input value={appSecret} onChange={(e) => setAppSecret(e.target.value)} type="password" autoComplete="off"
        placeholder={s.appSecretSet ? 'App secret is set - type a new one to replace it' : 'App secret (Meta app → Settings → Basic)'} aria-label="App secret" className={FIELD} />
      <input value={phoneId} onChange={(e) => setPhoneId(e.target.value)} placeholder="Phone number ID (optional)" aria-label="Phone number ID" className={FIELD} />
      <div className="flex items-center gap-3">
        <button disabled={!verifyToken.trim()} className="rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40">Save</button>
        {msg && <span className="text-sm text-mute">{msg}</span>}
        <span className={`ml-auto text-xs ${s.appSecretSet && s.verifyToken ? 'text-emerald-300' : 'text-amber-300'}`}>{s.appSecretSet && s.verifyToken ? 'Ready for Meta' : 'Not ready yet'}</span>
      </div>
    </form>
  );
}

export default function WhatsAppInbox({ onBack }) {
  const [setupOpen, setSetupOpen] = useState(false);
  const [q, setQ] = useState('');
  const [chats, setChats] = useState(null);
  const [sel, setSel] = useState(null);
  const [thread, setThread] = useState([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      api.get(`/wa-inbox/chats?q=${encodeURIComponent(q)}`)
        .then((d) => { setChats(d.chats); setErr(''); })
        .catch((e) => setErr(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!sel) { setThread([]); return; }
    api.get(`/wa-inbox/chats/${sel}`).then((d) => setThread(d.messages)).catch((e) => setErr(e.message));
  }, [sel]);

  return (
    <Page title="WhatsApp inbox" onBack={onBack}
      action={<button onClick={() => setSetupOpen((v) => !v)} aria-label="Setup" className="grid size-10 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-txt"><Settings2 size={19} /></button>}>
      {setupOpen && <Setup />}
      <div className="relative mb-3 max-w-md">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search number, name or words" aria-label="Search"
          className="glass w-full rounded-xl py-2.5 pl-9 pr-3.5 outline-none focus:border-p1/70" />
      </div>
      {err && <p className="mb-3 text-sm text-red-300">{err}</p>}
      {!chats ? <Loader2 className="animate-spin text-mute" /> : (
        <div className="grid gap-4 md:grid-cols-[320px_1fr]">
          <div className="space-y-1.5">
            {!chats.length && <p className="text-sm text-mute">No messages yet.</p>}
            {chats.map((c) => (
              <button key={c.phone} onClick={() => setSel(c.phone)}
                className={`block w-full rounded-2xl px-4 py-3 text-left hover:bg-white/10 ${sel === c.phone ? 'bg-white/10' : 'bg-white/5'}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium">{c.name || shown(c.phone)}</span>
                  <span className="shrink-0 text-xs text-mute">{c.count}</span>
                </div>
                <div className="truncate text-sm text-mute">{c.name ? `${shown(c.phone)} · ` : ''}{c.last_body}</div>
                <div className="text-xs text-mute/70">{when(c.last_at)}</div>
              </button>
            ))}
          </div>
          <div className="space-y-2">
            {!sel && <p className="text-sm text-mute">Pick a number.</p>}
            {thread.map((m) => (
              <div key={m.id} className={`max-w-[80%] whitespace-pre-line break-words rounded-2xl px-4 py-2.5 ${m.direction === 'out' ? 'ml-auto bg-p1/20' : 'bg-white/10'}`}>
                {m.body}
                <div className="mt-1 text-xs text-mute">{when(m.at)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Page>
  );
}
