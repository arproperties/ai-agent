import { api } from './api';
import { inApp } from './phoneApp';

// An iPhone with JNRPro in Safari says nothing once it is closed. Another app on it, Traccar Client, goes on and sends the
// place (components/GetStaffApp.jsx, server/phoneApp.js). This is the key it sends it with. It stays on this phone when they
// sign out, and with the next sign-in here it is theirs again, so the app is connected once.

const KEY = 'jnrpro:iphone-key';
const get = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

/** This iPhone's key, good for who is signed in now; null when it was never connected. `make`: they want to connect it. */
export async function iphoneKey(make = false) {
  const had = get();
  if (inApp() || (!had && !make)) return null;
  const { key } = await api.post('/my-location/phone', { kind: 'ios', key: had });
  try { localStorage.setItem(KEY, key); } catch { /* connected again next time */ }
  return key;
}
