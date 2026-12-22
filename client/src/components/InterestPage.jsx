import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Send } from 'lucide-react';
import { TEXT_CONSENT, OFFER_CONSENT, wordsFor } from '../../../server/applicationForm.js';
import { api } from '../lib/api';
import Select from './Select';
import LanguagePicker from './LanguagePicker';
import DateField from './DateField';
import PhoneField from './PhoneField';
import PlacePicker from './PlacePicker';
import { privacyOf, telOf, termsOf, usePlaces } from '../lib/place';

// Asking about an apartment or a tour (/interest, /tour): public, no sign-in (server/interest.js).
// The two boxes about texts start empty and are apart from each other, as the phone companies ask.

const BOX = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const CARD = 'rounded-2xl border border-stroke bg-surface p-4 sm:p-6';
const TIMES = [['', 'Any time'], ['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening']];
const EMPTY = { full_name: '', phone: '', email: '', building_id: '', move_in_date: '', tour_date: '', tour_time: '', message: '', texts: false, offers: false, company: '' };

function Field({ text, need, wide, children }) {
  return <label className={`block ${wide ? 'sm:col-span-2' : ''}`}><span className="mb-1.5 block text-sm text-txt/85">{text}{need && <span className="text-bad"> *</span>}</span>{children}</label>;
}

export default function InterestPage() {
  const { ready, here: place, all, many, pick } = usePlaces();
  const [v, setV] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const buildings = place?.buildings || [];
  const texts = !place || place.texts; // another property's texts are not approved yet, so it does not ask
  useEffect(() => { document.title = ['Ask about an apartment', place?.name].filter(Boolean).join(' | '); }, [place?.name]);
  const set = (f) => (e) => setV({ ...v, [f]: e.target.value });
  const send = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await api.post('/interest', { ...v, building_id: buildings.some((b) => String(b.id) === v.building_id) ? v.building_id : (many && buildings[0]?.id) || '', texts: texts && v.texts, offers: texts && v.offers }); setDone(true); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  const box = (k, words) => (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="checkbox" checked={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" /><span>{wordsFor(words, place)}</span>
    </label>
  );
  return (
    <div className="relative z-[60] h-full overflow-y-auto bg-bg text-txt">
      <div className="mx-auto max-w-2xl px-4 pb-16 pt-8">
        <div className="-mt-3 mb-4 flex justify-end"><LanguagePicker small /></div>
        <h1 className="text-2xl font-semibold">Ask about an apartment</h1>
        {place && (
          <p className="mt-1 text-sm text-mute">{[place.name, place.address].filter(Boolean).join(', ')}{place.phone && <> · <a href={telOf(place.phone)} className="whitespace-nowrap underline">{place.phone}</a></>}
            {many && !done && <> · <button type="button" onClick={() => pick(null)} className="underline">Change</button></>}</p>
        )}
        {!place && !ready ? <Loader2 className="mx-auto mt-16 animate-spin text-mute" />
          : !place && many ? <PlacePicker all={all} onPick={pick} className={`${CARD} mt-6`} /> : done ? (
          <div className={`${CARD} mt-6 text-center`}>
            <CheckCircle2 size={44} className="mx-auto text-ok" />
            <h2 className="mt-3 text-xl font-medium">Thank you</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-mute">We got your message and will contact you soon.{v.tour_date ? ' Your tour is booked once we confirm the day and time with you.' : ''}</p>
            <p className="mt-4 text-sm"><a href="/apply" className="text-p3 underline">Apply for an apartment</a></p>
          </div>
        ) : (
          <form onSubmit={send} className={`${CARD} mt-6 space-y-5`}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field text="Your name" need wide><input value={v.full_name} onChange={set('full_name')} required maxLength={150} autoComplete="name" className={BOX} /></Field>
              <Field text="Cell phone"><PhoneField value={v.phone} onChange={set('phone')} className={BOX} /></Field>
              <Field text="Email"><input type="email" value={v.email} onChange={set('email')} maxLength={200} autoComplete="email" className={BOX} /></Field>
              {buildings.length > 1 && <Field text="Building"><Select value={v.building_id} onChange={set('building_id')} placeholder="Any building" className={BOX} options={[['', 'Any building'], ...buildings.map((b) => [String(b.id), b.name])]} /></Field>}
              <Field text="When would you like to move in?"><DateField value={v.move_in_date} onChange={set('move_in_date')} className={BOX} /></Field>
              <Field text="Day for a tour"><DateField value={v.tour_date} onChange={set('tour_date')} className={BOX} /></Field>
              <Field text="Time of day"><Select value={v.tour_time} onChange={set('tour_time')} disabled={!v.tour_date} placeholder="Any time" className={BOX} options={TIMES} /></Field>
              <Field text="What are you looking for?" wide><textarea value={v.message} onChange={set('message')} rows={3} maxLength={1000} placeholder="For example: 2 bedrooms, ground floor" className={`${BOX} resize-none`} /></Field>
            </div>
            <input value={v.company} onChange={set('company')} tabIndex={-1} autoComplete="off" aria-hidden="true" name="company" className="absolute -left-[9999px] size-px opacity-0" />
            {!texts ? <p className="text-sm"><a href={privacyOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Privacy Policy</a></p> : <div className="space-y-4 rounded-xl border border-stroke p-4">
              <p className="text-sm font-medium">Text messages (optional)</p>
              {box('offers', OFFER_CONSENT)}
              {box('texts', TEXT_CONSENT)}
              <p className="text-sm"><a href={termsOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Terms and Conditions</a> · <a href={privacyOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Privacy Policy</a></p>
            </div>}
            <p className="text-xs text-mute">A phone number or an email is needed, so we can answer you.</p>
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}
            <button disabled={busy} className="ml-auto flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60">{busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Send</button>
          </form>
        )}
      </div>
    </div>
  );
}
