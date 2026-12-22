import { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { api } from '../lib/api';
import { inApp } from '../lib/phoneApp';

const ANDROID = /Android/.test(navigator.userAgent);

/** On the jobs page of somebody who works from an Android phone in a browser: the installed app (public/phone.html). */
export default function GetStaffApp() {
  const [has, setHas] = useState(false);
  useEffect(() => { if (ANDROID && !inApp()) api.get('/my-location/phone').then((r) => setHas(r.must && r.android)).catch(() => {}); }, []);
  if (!has) return null;
  return (
    <a href="/phone.html" className="flex items-center gap-3 rounded-2xl border border-p1/40 bg-p1/10 p-4 text-left">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-p1/20 text-p1"><Smartphone size={18} /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Install the JNRPro app</span><span className="block text-xs text-mute">It rings for new jobs, and works with the phone locked.</span></span>
    </a>
  );
}
