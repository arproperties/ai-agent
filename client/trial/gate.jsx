// The staff app's first minutes on a pretend phone (phone/trial/gate.sh): signing in, and the real location screen with the
// phone's own questions. Everything else of the app is left out. Never part of the site.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import LocationGate from '../src/components/LocationGate';
import { api, whoAmI } from '../src/lib/api';
import { keepSignIn, unfollow } from '../src/lib/phoneApp';
import '../src/index.css';

const say = (t) => fetch('/said', { method: 'POST', body: t }).catch(() => {});
window.addEventListener('error', (e) => say(`error ${e.message}`));
window.addEventListener('unhandledrejection', (e) => say(`error ${e.reason?.message || e.reason}`));

function Trial() {
  const [me, setMe] = useState();
  useEffect(() => { whoAmI().then((r) => { say(`gate signed ${r.user ? 'in' : 'out'}`); setMe(r.user); }); }, []);
  useEffect(() => { if (me) keepSignIn(); }, [me]);
  useEffect(() => {
    if (!me) return undefined;
    let last = null;
    const look = setInterval(() => {
      const now = document.querySelector('[role=dialog] p')?.innerText || 'open';
      if (now !== last) { last = now; say(`gate ${now}`); }
    }, 200);
    return () => clearInterval(look);
  }, [me]);
  if (me === undefined) return null;
  if (!me) return <button className="m-16 rounded-xl bg-p1 px-6 py-4 text-white" onClick={() => api.post('/auth/login', {}).then((r) => { say('gate signed in now'); setMe(r.user); })}>Sign me in</button>;
  return <><p className="p-16 text-xl">The work is here</p><LocationGate onLogout={() => unfollow().then(() => api.post('/auth/logout')).then(() => setMe(null))} /></>;
}
createRoot(document.getElementById('root')).render(<Trial />);
