import { useState } from 'react';
import { Check, Languages } from 'lucide-react';
import { api } from '../lib/api';
import { LANGS, language, setLang, side } from '../lib/say';

// The language of the app: the gear in the office's app, Account in the tenants', and the corner of the pages anybody
// can open. Each language is written in itself, so somebody who cannot read the page can still find theirs.
// `signedIn`: kept with the account too, so it follows them to their other devices.
export default function LanguagePicker({ signedIn = false, small = false }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const now = language();
  const pick = async (id) => {
    if (id === now || busy) return;
    setBusy(id); setError('');
    try { if (signedIn) await api.put(side === 'portal' ? '/portal/lang' : '/auth/lang', { lang: id }); setLang(id, signedIn); } catch (e) { setError(e.message); setBusy(''); }
  };
  return (
    <div>
      <div role="radiogroup" aria-label="Language" translate="no" className={small ? 'flex flex-wrap items-center justify-center gap-1 text-sm' : 'grid grid-cols-2 gap-2 text-sm'}>
        {small && <Languages size={16} className="me-1 text-mute" aria-hidden />}
        {LANGS.map(([id, name]) => (
          <button key={id} type="button" role="radio" aria-checked={id === now} lang={id} disabled={!!busy} onClick={() => pick(id)}
            className={small ? `rounded-full px-2.5 py-1 ${id === now ? 'bg-p1/15 font-medium text-txt' : 'text-mute hover:text-txt'}`
              : `flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 ${id === now ? 'border-p1 bg-p1/10' : 'border-stroke hover:bg-white/5'} ${busy === id ? 'opacity-60' : ''}`}>
            {name}{!small && id === now && <Check size={16} className="text-p1" />}
          </button>
        ))}
      </div>
      {error && <p className="mt-2 text-xs text-bad">{error}</p>}
    </div>
  );
}
