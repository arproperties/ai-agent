import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, FileText, Loader2, Paperclip, Plus, Trash2 } from 'lucide-react';
import { SECTIONS, FILE_KINDS, FILES_NOTE, MOST_FILES, FILE_MB, TOTAL_MB, CONSENTS, TEXT_CONSENT, OFFER_CONSENT, TERMS, asked, readSection, wordsFor } from '../../../server/applicationForm.js';
import { api } from '../lib/api';
import { privacyOf, termsOf, usePlaces } from '../lib/place';
import PlacePicker from './PlacePicker';
import LanguagePicker from './LanguagePicker';
import Select from './Select';
import DateField from './DateField';
import PhoneField from './PhoneField';

// The public rental application (/apply): no sign-in. The questions come from
// server/applicationForm.js, one section a step, and go to server/applications.js at the end.
// Nothing typed is kept in the browser: this may be a shared computer.

const BOX = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const PRIMARY = 'flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60';
const CARD = 'rounded-2xl border border-stroke bg-surface p-4 sm:p-6';
const cash = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
// randomUUID is only there on https; this id just has to be unlikely to repeat.
const newKey = () => crypto.randomUUID?.() || [8, 4, 4, 4, 12].map((n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 16).toString(16)).join('')).join('-');

function Pills({ field, value, onChange }) {
  const many = field.kind === 'ticks';
  const on = (k) => (many ? (value || []).includes(k) : value === k);
  const press = (k) => onChange(many ? (on(k) ? value.filter((x) => x !== k) : [...(value || []), k]) : on(k) ? '' : k);
  return (
    <div role={many ? 'group' : 'radiogroup'} aria-label={field.label} className={field.stack ? 'grid gap-2 sm:grid-cols-2' : 'flex flex-wrap gap-2'}>
      {field.options.map(([k, label]) => (
        <button key={k} type="button" role={many ? 'checkbox' : 'radio'} aria-checked={on(k)} onClick={() => press(k)}
          className={`border text-left text-sm transition ${field.stack ? 'rounded-xl px-3.5 py-2.5' : 'rounded-full px-4 py-2'} ${on(k) ? 'border-p1 bg-p1/15 font-medium text-txt' : 'border-stroke text-mute hover:bg-white/5 hover:text-txt'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Question({ field, value, onChange, buildings }) {
  const set = (e) => onChange(e.target.value);
  const { kind } = field;
  const common = { value: value || '', onChange: set, className: BOX, 'aria-label': field.label };
  return (
    <div className={field.wide ? 'sm:col-span-2' : ''}>
      <span className="mb-1.5 block text-sm text-txt/85">{field.label}{field.need && <span className="text-bad"> *</span>}</span>
      {kind === 'choice' || kind === 'ticks' ? <Pills field={field} value={value} onChange={onChange} />
        : kind === 'building' ? <Select {...common} placeholder={`Choose the ${field.label.toLowerCase()}`} options={buildings.map((b) => [String(b.id), b.name])} />
          : kind === 'date' ? <DateField {...common} />
            : kind === 'phone' ? <PhoneField {...common} />
              : kind === 'area' ? <textarea {...common} rows={3} maxLength={2000} />
                : <input {...common} type={kind === 'email' ? 'email' : 'text'} inputMode={kind === 'money' ? 'decimal' : kind === 'count' ? 'numeric' : undefined} maxLength={300} />}
    </div>
  );
}

function Rows({ list, rows = [], onChange, buildings }) {
  const set = (i, key, v) => onChange(rows.map((r, n) => (n === i ? { ...r, [key]: v } : r)));
  return (
    <div className="mt-5 space-y-3">
      {list.intro && <p className="text-sm text-mute">{list.intro}</p>}
      {rows.map((row, i) => (
        <div key={i} className="rounded-xl border border-stroke p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium">{list.title} {i + 1}</span>
            <button type="button" onClick={() => onChange(rows.filter((_, n) => n !== i))} aria-label={`Remove ${list.title} ${i + 1}`} className="grid size-8 place-items-center rounded-full text-mute hover:bg-white/10 hover:text-bad"><Trash2 size={15} /></button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">{list.cols.map((c) => <Question key={c.key} field={c} value={row[c.key]} onChange={(v) => set(i, c.key, v)} buildings={buildings} />)}</div>
        </div>
      ))}
      {rows.length < list.most && (
        <button type="button" onClick={() => onChange([...rows, {}])} className="flex items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5"><Plus size={15} /> {list.add}</button>
      )}
    </div>
  );
}

function Fees({ fees }) {
  const two = fees.application_fee_couple != null;
  return (
    <dl className={`grid gap-3 ${two ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
      {[[`Application fee, ${two ? 'one person' : 'per applicant'} (non-refundable)`, fees.application_fee], ...(two ? [['Application fee, a couple together (non-refundable)', fees.application_fee_couple]] : []), ['Application deposit (see Terms T2, T4, T5 and T7)', fees.application_deposit], ['Charge for each returned or rejected payment', fees.returned_fee]].map(([l, n]) => (
        <div key={l} className="rounded-xl border border-stroke p-3"><dt className="text-xs text-mute">{l}</dt><dd className="mt-1 text-lg font-medium tabular-nums">{cash(n)}</dd></div>
      ))}
    </dl>
  );
}

export default function ApplyPage() {
  const [form, setForm] = useState(null);
  const [step, setStep] = useState(0);
  const [given, setA] = useState({});
  const [files, setFiles] = useState([]); // [{ kind, file }]
  const [consents, setConsents] = useState({});
  const [signature, setSignature] = useState('');
  const [errors, setErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const key = useRef(newKey());
  const { ready, here: place, all, many, pick } = usePlaces();
  const top = useRef(null);

  // Each property has its own fees and rules, so the form is read again for the one they pick.
  const at = place?.buildings?.[0]?.id || '';
  useEffect(() => {
    if (!ready || (!place && many)) return undefined;
    let on = true;
    setForm(null);
    api.get(`/apply${at ? `?building=${at}` : ''}`).then((f) => on && setForm(f)).catch((e) => on && setForm({ open: false, error: e.message }));
    return () => { on = false; };
  }, [ready, at, !place && many]);
  useEffect(() => { document.title = ['Rental application', place?.name].filter(Boolean).join(' | '); }, [place?.name]);
  // The building is one of the property's: the only one it has is not asked, and one of a property they changed from does not count.
  const buildings = place?.buildings || form?.buildings || [];
  const building = buildings.length === 1 ? String(buildings[0].id) : buildings.some((b) => String(b.id) === String(given.building_id)) ? given.building_id : '';
  const a = { ...given, building_id: building };
  const texts = !place || place.texts; // another property's texts are not approved yet, so it does not ask
  const started = Object.keys(given).length > 0 && !done;
  useEffect(() => {
    if (!started) return undefined;
    const ask = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [started]);

  const steps = [{ title: 'Before you apply' }, ...SECTIONS, { title: 'Documents' }, { title: 'Terms and signature' }];
  const last = steps.length - 1;
  const section = SECTIONS[step - 1];
  const go = (n) => { setErrors([]); setStep(n); top.current?.scrollTo({ top: 0 }); };
  const refuse = (list) => { setErrors(list); top.current?.scrollTo({ top: 0, behavior: 'smooth' }); };

  const wrong = () => {
    if (section) return readSection(section, a).errors;
    if (step === last - 1) return FILE_KINDS.filter(([k]) => !files.some((f) => f.kind === k)).map(([, l]) => `Please attach: ${l}.`);
    if (step === last) return [...(CONSENTS.some(([k]) => !consents[k]) ? ['Please tick each agreement.'] : []), ...((consents.texts || consents.offers) && !a.phone ? ['To get text messages, add your cell phone. Or untick the boxes about texts.'] : []), ...(signature.trim() ? [] : ['Please type your full name to sign.'])];
    return [];
  };
  const next = async () => {
    const list = wrong();
    if (list.length) return refuse(list);
    if (step < last) return go(step + 1);
    setBusy(true);
    const body = new FormData();
    body.append('application', JSON.stringify({ key: key.current, answers: a, consents: texts ? consents : { ...consents, texts: false, offers: false }, signature }));
    for (const f of files) body.append(f.kind, f.file);
    try { setDone(await api.upload('/apply', body)); setErrors([]); top.current?.scrollTo({ top: 0 }); } catch (e) { refuse([e.message]); }
    setBusy(false);
  };
  const attach = (kind) => (e) => {
    const picked = [...e.target.files];
    e.target.value = '';
    const big = picked.filter((f) => f.size > FILE_MB * 1024 * 1024);
    const fit = picked.filter((f) => !big.includes(f));
    const room = MOST_FILES - files.length;
    const next = [...files, ...fit.slice(0, room).map((file) => ({ kind, file }))];
    if (next.reduce((n, f) => n + f.file.size, 0) > TOTAL_MB * 1024 * 1024) return setErrors([`The files are too big together: the most is ${TOTAL_MB} MB in all. Please use smaller photos or PDFs.`]);
    setFiles(next);
    setErrors([...big.map((f) => `${f.name} is too big: the most is ${FILE_MB} MB.`), ...(fit.length > room ? [`At most ${MOST_FILES} files in all.`] : [])]);
  };

  return (
    <div ref={top} className="relative z-[60] h-full overflow-y-auto bg-bg text-txt">
      <div className="mx-auto max-w-3xl px-4 pb-16 pt-8">
        <div className="-mt-3 mb-4 flex justify-end"><LanguagePicker small /></div>
        <h1 className="text-2xl font-semibold">Rental application</h1>
        {place && <p className="mt-1 text-sm">{place.name}{many && !done && <> · <button type="button" onClick={() => pick(null)} className="text-mute underline">Change</button></>}</p>}
        {place && form?.owner && form.owner !== place.name && <p className="mt-1 text-sm text-mute">{form.owner}</p>}

        {ready && !place && many ? <PlacePicker all={all} onPick={(p) => { pick(p); setConsents({}); go(0); /* another property's rules and fees are read first */ }} className={`${CARD} mt-6`} />
          : !form ? <Loader2 className="mx-auto mt-16 animate-spin text-mute" />
            : !form.open ? <div className={`${CARD} mt-6`}>{form.error || `Online applications are closed right now${place ? ` for ${place.name}` : ''}. Please contact the leasing office${place?.phone ? ` at ${place.phone}` : ''}.`}</div>
            : done ? (
              <div className={`${CARD} mt-6 text-center`}>
                <CheckCircle2 size={44} className="mx-auto text-ok" />
                <h2 className="mt-3 text-xl font-medium">Application received</h2>
                <p className="mt-2">Your reference is <b>{done.reference}</b>. Please write it down.</p>
                <p className="mx-auto mt-3 max-w-md text-sm text-mute">This does not mean you are approved. The leasing office will contact you about the fees. For the background check they may ask for your Social Security number, or have Checkr, a background check company, email you a link to enter it. Never write it in this form, in an email or in a text.</p>
              </div>
            ) : (
              <>
                <div className="mt-5">
                  <div className="flex justify-between text-xs text-mute"><span>{steps[step].title}</span><span>Step {step + 1} of {steps.length}</span></div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-p1 transition-all" style={{ width: `${((step + 1) / steps.length) * 100}%` }} /></div>
                </div>

                <form noValidate onSubmit={(e) => { e.preventDefault(); if (!busy) next(); }} className={`${CARD} mt-4`}>
                  <h2 className="text-lg font-medium">{steps[step].title}</h2>
                  {errors.length > 0 && <ul role="alert" className="mt-3 space-y-1 rounded-xl border border-bad/40 bg-bad/10 p-3 text-sm text-bad">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}

                  {step === 0 && (
                    <div className="mt-3 space-y-5">
                      <p className="text-sm">Every adult (18 or older) who will live in the apartment fills out a separate application, whether or not they will sign the lease. It takes about 15 minutes. Have your photo ID and proof of income ready.</p>
                      <div><h3 className="mb-2 font-medium">What we look at to approve an application</h3><div className="whitespace-pre-line rounded-xl border border-stroke p-4 text-sm">{form.criteria}</div></div>
                      <div><h3 className="mb-2 font-medium">Fees</h3><Fees fees={form.fees} /><p className="mt-2 text-xs text-mute">You do not pay on this page. The office will collect the fees, and the background check company charges its own fee when it contacts you.</p></div>
                    </div>
                  )}

                  {section && (
                    <>
                      {section.intro && <p className="mt-2 text-sm text-mute">{section.intro}</p>}
                      {section.fields.length > 0 && (
                        <div className="mt-4 grid gap-x-4 gap-y-5 sm:grid-cols-2">
                          {section.fields.filter((f) => asked(f, a) && (f.kind !== 'building' || buildings.length > 1)).map((f) => (f.kind === 'building' && place ? { ...f, label: 'Building' } : f)).map((f) => <Question key={f.key} field={f} value={a[f.key]} onChange={(v) => setA((was) => ({ ...was, [f.key]: v }))} buildings={buildings} />)}
                        </div>
                      )}
                      {section.list && asked(section.list, a) && <Rows list={section.list} rows={a[section.list.key]} onChange={(rows) => setA((was) => ({ ...was, [section.list.key]: rows }))} buildings={buildings} />}
                      {section.note && <p className="mt-5 text-xs text-mute">{section.note}</p>}
                    </>
                  )}

                  {step === last - 1 && (
                    <div className="mt-3 space-y-5">
                      <p className="text-sm text-mute">{FILES_NOTE}</p>
                      {FILE_KINDS.map(([k, label]) => (
                        <div key={k}>
                          <span className="mb-1.5 block text-sm">{label}<span className="text-bad"> *</span></span>
                          {files.filter((f) => f.kind === k).map((f) => (
                            <div key={`${f.file.name}${f.file.size}`} className="mb-2 flex items-center gap-2 rounded-xl border border-stroke px-3 py-2 text-sm">
                              <FileText size={15} className="shrink-0 text-mute" /><span className="min-w-0 flex-1 truncate">{f.file.name}</span>
                              <button type="button" onClick={() => setFiles(files.filter((x) => x !== f))} aria-label={`Remove ${f.file.name}`} className="text-mute hover:text-bad"><Trash2 size={15} /></button>
                            </div>
                          ))}
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-stroke px-4 py-2 text-sm hover:bg-white/5">
                            <Paperclip size={15} /> Add file<input type="file" multiple accept="application/pdf,image/jpeg,image/png" onChange={attach(k)} className="sr-only" />
                          </label>
                        </div>
                      ))}
                      <p className="text-xs text-mute">PDF or photo, up to {FILE_MB} MB each, {MOST_FILES} files and {TOTAL_MB} MB in all.</p>
                    </div>
                  )}

                  {step === last && (
                    <div className="mt-3 space-y-5">
                      <Fees fees={form.fees} />
                      <div>
                        <h3 className="mb-2 font-medium">Application Terms</h3>
                        <div tabIndex={0} className="max-h-80 space-y-3 overflow-y-auto rounded-xl border border-stroke p-4 text-sm">{TERMS.map(([n, title, body]) => <p key={n}><b>{n} {title}.</b> {body}</p>)}</div>
                      </div>
                      {CONSENTS.map(([k, short, full]) => (
                        <div key={k} className="rounded-xl border border-stroke p-4">
                          <p className={`text-sm ${k === 'criteria' ? 'font-bold' : 'text-txt/85'}`}>{full.replace('{owner}', form.owner)}</p>
                          <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm">
                            <input type="checkbox" checked={!!consents[k]} onChange={(e) => setConsents({ ...consents, [k]: e.target.checked })} className="mt-0.5 size-4 accent-p1" /><span>{short}</span>
                          </label>
                        </div>
                      ))}
                      {!texts ? <p className="text-sm"><a href={privacyOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Privacy Policy</a></p> : <div className="rounded-xl border border-stroke p-4">
                        <p className="text-sm font-medium">Text messages (optional)</p>
                        <label className="mt-2 flex cursor-pointer items-start gap-2.5 text-sm">
                          <input type="checkbox" checked={!!consents.texts} onChange={(e) => setConsents({ ...consents, texts: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" /><span>{wordsFor(TEXT_CONSENT, place)}</span>
                        </label>
                        <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm">
                          <input type="checkbox" checked={!!consents.offers} onChange={(e) => setConsents({ ...consents, offers: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-p1" /><span>{wordsFor(OFFER_CONSENT, place)}</span>
                        </label>
                        <p className="mt-2 text-sm"><a href={termsOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Terms and Conditions</a> · <a href={privacyOf(place)} target="_blank" rel="noreferrer" className="text-p3 underline">Privacy Policy</a></p>
                      </div>}
                      <label className="block">
                        <span className="mb-1.5 block text-sm">Sign by typing your full legal name<span className="text-bad"> *</span></span>
                        <input value={signature} onChange={(e) => setSignature(e.target.value)} maxLength={150} autoComplete="off" className={`${BOX} text-lg italic`} />
                        <span className="mt-1 block text-xs text-mute">Typing your name here is your electronic signature. The date and time are recorded with it.</span>
                      </label>
                    </div>
                  )}

                  <div className="mt-7 flex items-center justify-between">
                    {step > 0 ? <button type="button" onClick={() => go(step - 1)} disabled={busy} className="flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm text-mute hover:bg-white/10"><ArrowLeft size={16} /> Back</button> : <span />}
                    <button disabled={busy} className={PRIMARY}>
                      {busy ? <><Loader2 size={16} className="animate-spin" /> Sending…</> : step === last ? 'Sign and send' : <>{step === 0 ? 'I have read this, start' : 'Next'} <ArrowRight size={16} /></>}
                    </button>
                  </div>
                </form>
              </>
            )}
        <p className="mt-6 text-center text-xs text-mute"><a href={privacyOf(place)} target="_blank" rel="noreferrer" className="underline">Privacy policy</a>{texts && <> · <a href={termsOf(place)} target="_blank" rel="noreferrer" className="underline">Text message terms</a></>}</p>
      </div>
    </div>
  );
}
