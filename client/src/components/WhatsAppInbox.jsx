import { useEffect, useState } from 'react';
import { Loader2, Search, Send } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import { Agents } from './WaAgents';

// What guests wrote to the ARS WhatsApp number (server/waInbox.js). Meta's webhook fills it;
// the master reads them here and can reply. The master's, because it holds guests' private messages.

const shown = (phone) => {
  const m = /^971(\d{2})(\d{3})(\d{4})$/.exec(phone);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : `+${phone}`;
};
const when = (at) => new Date(Number(at) * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const FIELD = 'glass w-full rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70';

// What Meta's webhook needs, typed once here instead of in the server's .env. The phone number ID and the access token
// are what replying needs. The app secret and the access token are kept encrypted and never shown again; leave them empty to keep them.
function Setup() {
  const [s, setS] = useState(null);
  const [verifyToken, setVerifyToken] = useState('');
  const [phoneId, setPhoneId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api.get('/wa-inbox/settings').then((d) => { setS(d); setVerifyToken(d.verifyToken); setPhoneId(d.phoneId); }).catch((e) => setMsg(e.message));
  }, []);
  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    try {
      await api.put('/wa-inbox/settings', { verifyToken, phoneId, appSecret, accessToken });
      setAppSecret('');
      setAccessToken('');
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
      <input value={phoneId} onChange={(e) => setPhoneId(e.target.value)} placeholder="Phone number ID (Meta → WhatsApp → API Setup)" aria-label="Phone number ID" className={FIELD} />
      <input value={accessToken} onChange={(e) => setAccessToken(e.target.value)} type="password" autoComplete="off"
        placeholder={s.accessTokenSet ? 'Access token is set - type a new one to replace it' : 'Access token (permanent, from the Meta system user) - to reply'} aria-label="Access token" className={FIELD} />
      <div className="flex items-center gap-3">
        <button disabled={!verifyToken.trim()} className="rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium disabled:opacity-40">Save</button>
        {msg && <span className="text-sm text-mute">{msg}</span>}
        <span className={`ml-auto text-xs ${s.appSecretSet && s.verifyToken ? 'text-emerald-300' : 'text-amber-300'}`}>{s.appSecretSet && s.verifyToken ? 'Ready for Meta' : 'Not ready yet'}{s.accessTokenSet && s.phoneId ? ' · can reply' : ''}</span>
      </div>
    </form>
  );
}

// The way in to saifsys for the agents: its address and the two keys from its includes/config.php. Kept encrypted and never shown again;
// leave a key empty to keep the one set. The server's .env is used for anything left empty.
function SaifsysSetup() {
  const [s, setS] = useState(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [actionKey, setActionKey] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api.get('/wa-inbox/settings').then((d) => { setS(d); setUrl(d.saifsysUrl || ''); }).catch((e) => setMsg(e.message));
  }, []);
  const save = async (e) => {
    e.preventDefault();
    setMsg('');
    try {
      await api.put('/wa-inbox/settings', { saifsysUrl: url, saifsysKey: key, saifsysActionKey: actionKey });
      setKey('');
      setActionKey('');
      setS(await api.get('/wa-inbox/settings'));
      setMsg('Saved.');
    } catch (err) { setMsg(err.message); }
  };
  if (!s) return null;
  return (
    <form onSubmit={save} className="mt-4 max-w-xl space-y-3 rounded-2xl bg-white/5 p-4">
      <div className="text-sm text-mute">
        <b>saifsys</b> - for the agents' saifsys door: the address of saifsys and the two keys from its <b>includes/config.php</b> (<b>JARVIS_API_KEY</b> reads,
        <b> JARVIS_ACTION_KEY</b> writes). Kept encrypted and never shown again; leave empty to keep them. The server's .env is used for any left empty.
      </div>
      <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="saifsys address, e.g. https://sys.saifholdinggroup.com" aria-label="saifsys address" className={FIELD} />
      <input value={key} onChange={(e) => setKey(e.target.value)} type="password" autoComplete="off"
        placeholder={s.saifsysKeySet ? 'Read key is set - type a new one to replace it' : 'saifsys read key (JARVIS_API_KEY)'} aria-label="saifsys read key" className={FIELD} />
      <input value={actionKey} onChange={(e) => setActionKey(e.target.value)} type="password" autoComplete="off"
        placeholder={s.saifsysActionKeySet ? 'Write key is set - type a new one to replace it' : 'saifsys write key (JARVIS_ACTION_KEY)'} aria-label="saifsys write key" className={FIELD} />
      <div className="flex items-center gap-3">
        <button className="rounded-xl bg-p1/80 px-4 py-2 text-sm font-medium">Save</button>
        {msg && <span className="text-sm text-mute">{msg}</span>}
        <span className={`ml-auto text-xs ${s.saifsysKeySet ? 'text-emerald-300' : 'text-amber-300'}`}>{s.saifsysKeySet ? 'Can look up' : 'Not connected'}{s.saifsysActionKeySet ? ' · can act' : ''}</span>
      </div>
    </form>
  );
}

export default function WhatsAppInbox({ onBack }) {
  const [tab, setTab] = useState('messages');
  const [q, setQ] = useState('');
  const [chats, setChats] = useState(null);
  const [sel, setSel] = useState(null);
  const [thread, setThread] = useState([]);
  const [autoOff, setAutoOff] = useState(false);
  const [autoFor, setAutoFor] = useState(null); // the chat the checkbox's setting was loaded for
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [tick, setTick] = useState(0);

  // New messages show up the moment they arrive: the server tells this screen (a live stream), and a slow refresh is the safety net.
  useEffect(() => {
    if (tab !== 'messages') return undefined;
    const source = new EventSource('/api/wa-inbox/stream');
    source.addEventListener('changed', () => setTick((n) => n + 1));
    const i = setInterval(() => setTick((n) => n + 1), 60000);
    return () => { source.close(); clearInterval(i); };
  }, [tab]);

  useEffect(() => {
    const t = setTimeout(() => {
      api.get(`/wa-inbox/chats?q=${encodeURIComponent(q)}`)
        .then((d) => { setChats(d.chats); setErr(''); })
        .catch((e) => setErr(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, tick]);

  useEffect(() => {
    if (!sel) { setThread([]); return undefined; }
    let stale = false; // an answer for the chat just left must not land on this one
    api.get(`/wa-inbox/chats/${sel}`).then((d) => { if (stale) return; setThread(d.messages); setAutoOff(!!d.autoOff); setAutoFor(sel); }).catch((e) => { if (!stale) setErr(e.message); });
    return () => { stale = true; };
  }, [sel, tick]);

  const toggleAuto = async () => {
    setErr('');
    try { const d = await api.put(`/wa-inbox/chats/${sel}/auto`, { on: autoOff }); setAutoOff(d.autoOff); setTick((n) => n + 1); } catch (x) { setErr(x.message); }
  };
  const lastIn = [...thread].reverse().find((m) => m.direction === 'in');
  const open = !!lastIn && Date.now() / 1000 - Number(lastIn.at) < 24 * 3600;
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    setErr('');
    try {
      const d = await api.post(`/wa-inbox/chats/${sel}/reply`, { text: text.trim() });
      setThread((t) => [...t, d.message]);
      setText('');
    } catch (x) { setErr(x.message); }
    setSending(false);
  };

  return (
    <Page title="WhatsApp inbox" onBack={onBack}>
      <div className="mb-4 flex flex-wrap gap-1.5" role="tablist">
        {[['messages', 'Messages'], ['setup', 'Setup']].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`rounded-full px-4 py-1.5 text-sm ${tab === k ? 'bg-p1/80' : 'bg-white/5 text-mute hover:bg-white/10'}`}>{label}</button>
        ))}
      </div>
      {tab === 'setup' && <><Setup /><div className="mt-4"><Agents /></div><SaifsysSetup /></>}
      {tab === 'messages' && <>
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
                <div className="text-xs text-mute/70">{when(c.last_at)}{c.auto_off ? ' · Automatic replies off' : ''}</div>
              </button>
            ))}
          </div>
          <div className="space-y-2">
            {!sel && <p className="text-sm text-mute">Pick a number.</p>}
            {sel && (
              <label className="flex items-center gap-2 rounded-xl bg-white/5 px-3.5 py-2 text-sm">
                <input type="checkbox" checked={!autoOff} onChange={toggleAuto} disabled={autoFor !== sel} />
                Automatic replies for this number <span className="text-mute">{autoOff ? '· off: only you answer' : '· on'}</span>
              </label>
            )}
            {thread.map((m) => (
              <div key={m.id} className={`max-w-[80%] whitespace-pre-line break-words rounded-2xl px-4 py-2.5 ${m.direction === 'out' ? 'ml-auto bg-p1/20' : 'bg-white/10'}`}>
                {m.body}
                {m.direction === 'out' && ['kept', 'failed'].includes(m.status) && <div className="pt-1 text-xs text-mute">Not sent on WhatsApp</div>}
                <div className="mt-1 text-xs text-mute">{when(m.at)}</div>
              </div>
            ))}
            {sel && (open ? (
              <form onSubmit={send} className="sticky bottom-2 flex items-end gap-2 pt-2">
                <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={4096} placeholder="Reply on WhatsApp"
                  aria-label="Reply" className="glass w-full resize-none rounded-xl px-3.5 py-2.5 outline-none focus:border-p1/70"
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(e); }} />
                <button disabled={!text.trim() || sending} aria-label="Send" className="grid size-11 shrink-0 place-items-center rounded-full bg-p1/80 disabled:opacity-40">
                  {sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
                </button>
              </form>
            ) : (
              <p className="pt-2 text-sm text-mute">WhatsApp only allows a free reply within 24 hours of their last message. They need to write first.</p>
            ))}
          </div>
        </div>
      )}
      </>}
    </Page>
  );
}
