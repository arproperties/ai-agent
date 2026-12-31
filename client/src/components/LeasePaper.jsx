import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { api } from '../lib/api';

// The lease paper every new lease is made on (server/leaseForm.js), the same for every property. The file is kept
// on the server alone: a master puts it there once. Until then leases are made on the package before it.
export default function LeasePaper() {
  const [paper, setPaper] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.get('/leasing/lease-form').then(setPaper).catch((e) => setError(e.message)); }, []);
  const send = async (file) => {
    if (!file) return;
    setBusy(true); setError('');
    const body = new FormData();
    body.append('file', file);
    try { setPaper(await api.upload('/leasing/lease-form', body)); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-stroke p-4">
      <FileText size={18} className="shrink-0 text-mute" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Lease paper</p>
        <p className="text-xs text-mute">{!paper ? '…' : paper.in_use ? 'New leases at every property are made on Lease Form V13.' : 'New leases are made on the package before Lease Form V13. Upload the form to start using it.'}</p>
        {error && <p role="alert" className="mt-1 text-sm text-bad">{error}</p>}
      </div>
      <label className="cursor-pointer rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5">
        {busy ? 'Uploading…' : 'Upload the form'}
        <input type="file" accept="application/pdf" disabled={busy} onChange={(e) => { send(e.target.files[0]); e.target.value = ''; }} className="sr-only" />
      </label>
    </div>
  );
}
