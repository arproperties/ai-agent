import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { watchForUpdates } from '../lib/update';

/** Says a new version of the app is ready, when moving to it by itself could lose what somebody is doing (lib/update.js). */
export default function UpdateBar() {
  const [ready, setReady] = useState(false);
  useEffect(() => watchForUpdates(() => setReady(true)), []);
  if (!ready) return null;
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center px-4 pb-safe">
      <div className="rise pointer-events-auto mb-5 flex max-w-md items-center gap-3 rounded-2xl border border-stroke bg-surface px-4 py-3 text-sm text-txt shadow-2xl">
        <span className="flex-1">A new version is ready. Save what you are typing, then update.</span>
        <button type="button" onClick={() => window.location.reload()} className="flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-4 py-2 font-medium text-white"><RefreshCw size={14} /> Update</button>
      </div>
    </div>
  );
}
