import TalkBox from '../TalkBox';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardList, Download, Loader2, Send } from 'lucide-react';
import { api } from '../../lib/api';
import { useAutosave } from '../../lib/autosave';
import { CHOICES, byRoom, lineOf } from '../../lib/inspection';
import RoomByRoom, { Pill, Thumbs } from '../RoomByRoom';
import { BOX, CARD, PRIMARY, PLAIN, ErrorLine, Title, date } from './ui';

// The tenant's own move-in inspection, made for a phone: room by room, each line marked with a tap, with
// pictures, beside what the office wrote before they moved in. It saves itself, and is sent with their
// typed name. The server is server/tenantInspection.js; the office goes through it under Inspections.

const url = (p) => `/api/portal/inspection/photos/${p.id}`;

function Fill({ d, onSent }) {
  const [items, setItems] = useState(() => d.items.map((it) => ({ ...it, condition: it.condition || '', note: it.note || '' })));
  const [notes, setNotes] = useState(d.notes);
  const [photos, setPhotos] = useState(d.photos);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const auto = useAutosave((body) => api.put('/portal/inspection', body));
  const latest = useRef();
  latest.current = { items, notes };
  const was = useRef(JSON.stringify(latest.current));
  useEffect(() => {
    const now = JSON.stringify(latest.current);
    if (now === was.current) return;
    was.current = now;
    auto.later(latest.current);
  }, [items, notes]);

  const add = async (area, files) => {
    for (let n = 0; n < files.length; n += 3) {
      const body = new FormData();
      body.append('area', area);
      files.slice(n, n + 3).forEach((f) => body.append('photos', f));
      setPhotos((await api.upload('/portal/inspection/photos', body)).photos);
    }
  };
  const drop = async (p) => setPhotos((await api.del(`/portal/inspection/photos/${p.id}`)).photos);
  const send = async () => {
    setBusy(true); setError('');
    try {
      auto.later(latest.current);
      await auto.flush();
      onSent((await api.post('/portal/inspection/send', { name })).inspection);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  const finish = (left) => (
    <div className={`${CARD} space-y-4 text-sm`}>
      <label className="block"><span className="mb-1.5 block">Anything else the office should know</span>
        <TalkBox rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} className={`${BOX} resize-none`} /></label>
      {!photos.length && <p className="rounded-xl bg-warn/10 p-3">You added no pictures. Pictures of anything that is not in good condition protect you when you move out.</p>}
      <label className="block"><span className="mb-1.5 block">Type your full name to sign it</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" className={BOX} /></label>
      <p className="text-xs text-mute">By sending it you say this is the condition of your home when you moved in. It is kept with your lease.</p>
      <ErrorLine error={error} />
      <button type="button" onClick={send} disabled={busy || left > 0 || name.trim().length < 3} className={`${PRIMARY} w-full py-3`}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Send it to the office</button>
      {left > 0 && <p className="text-center text-xs text-mute">You can send it once every line is marked.</p>}
    </div>
  );

  return <RoomByRoom items={items} onItems={setItems} photos={photos} url={url} onPhotos={add} onDrop={drop} choices={CHOICES('tenant')} finish={finish} state={auto.state}
    other={d.office && { name: 'The office', items: d.office.items, photos: d.office.photos, url }} />;
}

/** What they sent, to read again. */
function Sent({ d }) {
  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-wrap items-center gap-3`}>
        <CheckCircle2 size={22} className="shrink-0 text-ok" />
        <p className="min-w-0 flex-1 basis-52 text-sm"><b>Sent{d.sent_on ? ` on ${date(d.sent_on)}` : ''}</b>, signed by {d.signed_name}. {d.status === 'accepted' ? 'The office has gone through it.' : 'The office will go through it. If something is missing, they send it back to you here.'}</p>
        {d.doc_id && <a href={`/api/portal/documents/${d.doc_id}`} target="_blank" rel="noreferrer" className={PLAIN}><Download size={15} /> Open the form</a>}
      </div>
      {byRoom(d.items).map(([room, lines]) => (
        <section key={room} className={CARD}>
          <h2 className="mb-1 font-medium">{room || 'Your home'}</h2>
          <Thumbs photos={d.photos.filter((p) => p.area === room)} url={url} />
          <ul className="divide-y divide-stroke/60 text-sm">
            {lines.map((it) => (
              <li key={it.area} className="py-2">
                <p className="flex items-center gap-2"><span className="min-w-0 flex-1">{lineOf(it.area)}</span><Pill rate={it.condition} /></p>
                {it.note && <p className="mt-0.5 whitespace-pre-wrap text-mute">{it.note}</p>}
                <Thumbs photos={d.photos.filter((p) => p.area === it.area)} url={url} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default function PortalInspection({ go }) {
  const [d, setD] = useState(undefined);
  const [error, setError] = useState('');
  useEffect(() => { api.get('/portal/inspection').then((r) => setD(r.inspection)).catch((e) => setError(e.message)); }, []);
  if (error) return <ErrorLine error={error} />;
  if (d === undefined) return <Loader2 className="mx-auto my-12 animate-spin text-mute" />;
  if (!d) return (
    <div className="space-y-4">
      <Title>Move-in inspection</Title>
      <div className={`${CARD} text-sm text-mute`}>There is no inspection to do right now. <button onClick={() => go('home')} className="text-p3 hover:underline">Back to Home</button></div>
    </div>
  );
  const sent = ['sent', 'accepted'].includes(d.status);
  return (
    <div className="space-y-4">
      <Title>Move-in inspection</Title>
      {!sent && (
        <div className={`${CARD} flex gap-3 text-sm`}>
          <ClipboardList size={22} className="shrink-0 text-p1" />
          <div className="space-y-1">
            <p>Go through unit {d.unit_no} room by room. Tap how each thing is, and take a picture of anything that is not in good condition.</p>
            <p className="text-mute">{d.status === 'late' ? `It was due on ${date(d.due)}. Please send it as soon as you can.` : `Please send it by ${date(d.due)}.`} What you do is saved, so you can stop and carry on later.</p>
          </div>
        </div>
      )}
      {d.sent_back && <div className="rounded-2xl border border-warn/40 bg-warn/10 p-4 text-sm"><b>The office asks for something more:</b> <span className="whitespace-pre-wrap">{d.sent_back}</span></div>}
      {sent ? <Sent d={d} /> : <Fill d={d} onSent={(next) => { setD(next); document.getElementById('portal-main')?.scrollTo({ top: 0 }); }} />}
    </div>
  );
}
