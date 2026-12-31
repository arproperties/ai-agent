import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, PenLine, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../lib/api';
import LanguagePicker from './LanguagePicker';

// A tenant signing their lease (/sign/<key>): no sign-in, the key in the link staff sent is the way in.
// Every page is drawn below (pdf.js: a phone cannot show a PDF inside a page), then the signing box.
// Signing is only possible once the last page has been reached. The server is server/leaseSigning.js.

const BOX = 'w-full rounded-xl border border-stroke bg-white/[0.03] px-3.5 py-2.5 outline-none focus:border-p1/70';
const CARD = 'rounded-2xl border border-stroke bg-surface p-4 sm:p-6';
const SCRIPT = { fontFamily: 'LeaseSignature, cursive' };
const day = (iso) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '');

function Pages({ url, total, onRead }) {
  const box = useRef(null);
  const [state, setState] = useState('loading');
  const [drawn, setDrawn] = useState(0); // pages shown so far
  const [here, setHere] = useState(1); // the page in the middle of the screen
  const [big, setBig] = useState(false); // twice the width, read by moving sideways: a letter page is small print on a phone
  useEffect(() => {
    let stop = false;
    // Whichever page crosses the middle of the screen is the one being read.
    const middle = new IntersectionObserver((seen) => seen.forEach((e) => e.isIntersecting && setHere(Number(e.target.dataset.page))), { rootMargin: '-50% 0px -50% 0px' });
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        const doc = await pdfjs.getDocument(url).promise;
        const width = Math.min(box.current.clientWidth, 900);
        // On a phone, sharp enough to stay readable when made bigger.
        const ratio = Math.max(window.devicePixelRatio || 1, width < 600 ? 2.5 : 1);
        for (let n = 1; n <= doc.numPages && !stop; n++) {
          const page = await doc.getPage(n);
          const view = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * ratio });
          const canvas = document.createElement('canvas');
          Object.assign(canvas, { width: view.width, height: view.height });
          canvas.style.width = '100%';
          canvas.className = 'rounded-lg bg-white shadow';
          canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
          canvas.dataset.page = n;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: view }).promise;
          if (!stop) { box.current.appendChild(canvas); middle.observe(canvas); setDrawn(n); }
        }
        if (!stop) setState('ready');
      } catch {
        if (!stop) setState('failed');
      }
    })();
    return () => { stop = true; middle.disconnect(); };
  }, [url]);

  // Reaching the end of the last page is what lets them sign.
  const end = useRef(null);
  useEffect(() => {
    if (state !== 'ready') return undefined;
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { onRead(); setHere(total); } });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [state]);

  // Bigger or smaller, they stay on the line they were reading: the same part of the same page, in the middle.
  const keep = useRef(null);
  const resize = () => {
    const page = box.current.querySelector(`[data-page="${here}"]`);
    if (page) { const r = page.getBoundingClientRect(); keep.current = { page, part: (window.innerHeight / 2 - r.top) / r.height }; }
    setBig(!big);
  };
  useLayoutEffect(() => {
    const k = keep.current;
    if (!k) return;
    keep.current = null;
    const r = k.page.getBoundingClientRect();
    k.page.closest('[data-scroller]')?.scrollBy({ top: r.top + r.height * k.part - window.innerHeight / 2, behavior: 'instant' });
  }, [big]);

  return (
    <div>
      {drawn > 0 && (
        <div className="sticky top-2 z-10 mb-3 rounded-2xl border border-stroke bg-surface px-4 py-2 shadow-lg">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="tabular-nums">Page {here} of {total}</span>
            <button type="button" onClick={resize} className="flex items-center gap-1.5 rounded-full border border-stroke px-3 py-1.5 text-xs">{big ? <ZoomOut size={14} /> : <ZoomIn size={14} />} {big ? 'Smaller text' : 'Bigger text'}</button>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-stroke"><div className="h-full rounded-full bg-p1 transition-[width]" style={{ width: `${Math.min(100, (here / total) * 100)}%` }} /></div>
        </div>
      )}
      <div className="overflow-x-auto"><div ref={box} className="space-y-3" style={{ width: big ? '200%' : '100%' }} /></div>
      {state === 'loading' && <div className="flex items-center justify-center gap-2 py-10 text-sm text-mute"><Loader2 size={16} className="animate-spin" /> {drawn ? `Getting page ${Math.min(drawn + 1, total)} of ${total}…` : 'Loading the lease…'}</div>}
      {state === 'failed' && (
        <p className={`${CARD} text-sm`}>The pages could not be shown here. <a href={url} target="_blank" rel="noreferrer" className="text-p1 underline" onClick={onRead}>Open the lease as a PDF</a> and read it there, then come back to sign.</p>
      )}
      <div ref={end} className="h-1" />
    </div>
  );
}

export default function SignPage() {
  const token = decodeURIComponent(window.location.pathname.split('/')[2] || '');
  const [lease, setLease] = useState(null);
  const [read, setRead] = useState(false);
  const [initials, setInitials] = useState('');
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pdf = `/api/sign/${encodeURIComponent(token)}/pdf`;

  useEffect(() => {
    document.title = 'Sign your lease';
    // The handwriting the signature is drawn in on the lease, so what they see is what is signed.
    const face = document.createElement('style');
    face.textContent = "@font-face { font-family: LeaseSignature; src: url('/fonts/signature.ttf') format('truetype'); font-display: swap; }";
    document.head.appendChild(face);
    api.get(`/sign/${encodeURIComponent(token)}`).then(setLease).catch((e) => setLease({ error: e.message }));
  }, []);

  const sign = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (!read) return setError('Please scroll down and read to the last page first.');
    if (!initials.trim()) return setError('Please type your initials.');
    if (!name.trim()) return setError('Please type your full name.');
    if (!agree) return setError('Please tick that you agree to sign electronically.');
    setBusy(true);
    try { setLease(await api.post(`/sign/${encodeURIComponent(token)}`, { initials, name, agree })); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { setError(err.message); }
    setBusy(false);
  };

  return (
    <div data-scroller className="relative z-[60] h-full overflow-y-auto bg-bg text-txt">
      <div className="mx-auto max-w-3xl px-3 pb-16 pt-8 sm:px-4">
        <div className="-mt-3 mb-4 flex justify-end"><LanguagePicker small /></div>
        <h1 className="text-2xl font-semibold">Your lease</h1>
        {lease && !lease.error && <p className="mt-1 text-sm text-mute">{lease.owner} · Unit {lease.unit_no}, {lease.building} · {day(lease.start_date)} to {day(lease.end_date)}</p>}

        {!lease ? <Loader2 className="mx-auto mt-16 animate-spin text-mute" />
          : lease.error ? <div className={`${CARD} mt-6`}>{lease.error}</div>
            : lease.status === 'signed' ? (
              <div className={`${CARD} mt-6 text-center`}>
                <CheckCircle2 size={44} className="mx-auto text-ok" />
                <h2 className="mt-3 text-xl font-medium">Your lease is signed</h2>
                <p className="mx-auto mt-2 max-w-md text-sm text-mute">Thank you, {lease.tenant}. The leasing office has the signed copy. Please download one for yourself.</p>
                <a href={`${pdf}?download=1`} className="mx-auto mt-5 inline-flex items-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white"><Download size={16} /> Download your signed lease</a>
              </div>
            ) : lease.status === 'waiting' ? (
              <div className={`${CARD} mt-6 text-center`}>
                <CheckCircle2 size={44} className="mx-auto text-ok" />
                <h2 className="mt-3 text-xl font-medium">You have signed</h2>
                <p className="mx-auto mt-2 max-w-md text-sm text-mute">Thank you, {lease.tenant}. Still to sign: {lease.waiting.join(', ')}. Each person signs with their own link from the leasing office. When everyone has signed, you can download the signed lease here, at this same link.</p>
              </div>
            ) : (
              <>
                <div className={`${CARD} mt-6 text-sm`}>
                  {lease.waiting.length > 1 && <p className="mb-2">{lease.waiting.length} people still have to sign this lease: {lease.waiting.join(', ')}. This link is only for {lease.tenant}.</p>}
                  <p>Hello {lease.tenant}. Please read all {lease.pages} pages of your lease below. At the end, type your initials and your name to sign. Your initials and your signature go on the lines for them.</p>
                  <p className="mt-2 text-mute">You may take your time, or ask a lawyer to look at it first. <a href={pdf} target="_blank" rel="noreferrer" className="text-p1 underline">Open it as a PDF</a></p>
                  <p className="mt-2 text-xs text-mute">Signing here is electronic. You can ask the office for a free paper copy, or say no and sign on paper instead. You need a phone or computer that opens PDF files. If your email or phone number changes, tell the office.</p>
                </div>

                <div className="mt-4"><Pages url={pdf} total={lease.pages} onRead={() => setRead(true)} /></div>

                <form noValidate onSubmit={sign} className={`${CARD} mt-6 space-y-5`}>
                  <h2 className="flex items-center gap-2 text-lg font-medium"><PenLine size={18} /> Sign your lease</h2>
                  {!read && <p className="rounded-xl border border-stroke p-3 text-sm text-mute">Scroll to the end of the last page to sign.</p>}
                  <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
                    <label className="block">
                      <span className="mb-1.5 block text-sm">Your initials</span>
                      <input value={initials} onChange={(e) => setInitials(e.target.value.toUpperCase())} maxLength={4} autoComplete="off" autoCapitalize="characters" className={BOX} />
                    </label>
                    <label className="block">
                      <span className="mb-1.5 block text-sm">Your full name, as on the lease: <b>{lease.tenant}</b></span>
                      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={150} autoComplete="off" className={BOX} />
                    </label>
                  </div>
                  {(name.trim() || initials.trim()) && (
                    <div className="rounded-xl border border-dashed border-stroke bg-white px-4 py-3 text-[#0d1f73]">
                      <span className="text-xs text-mute">Your signature will look like this</span>
                      <div className="flex flex-wrap items-end gap-x-8">
                        <span style={SCRIPT} className="text-4xl leading-[1.4]">{name}</span>
                        {initials.trim() && <span style={SCRIPT} className="text-2xl leading-[1.4]">{initials}</span>}
                      </div>
                    </div>
                  )}
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-stroke p-4 text-sm">
                    <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 size-4 accent-p1" />
                    <span>I have read every page of this lease and its addenda. I agree to sign it electronically, and my typed name and initials are my signature and initials, as binding as signing on paper.</span>
                  </label>
                  {error && <p role="alert" className="rounded-xl border border-bad/40 bg-bad/10 p-3 text-sm text-bad">{error}</p>}
                  <button disabled={busy || !read} className="flex w-full items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-3 text-sm font-medium text-white disabled:opacity-60 sm:w-auto">
                    {busy ? <><Loader2 size={16} className="animate-spin" /> Signing…</> : <><PenLine size={16} /> Sign the lease</>}
                  </button>
                  <p className="text-xs text-mute">The date, time, and the address of your internet connection are recorded with your signature.</p>
                </form>
              </>
            )}
      </div>
    </div>
  );
}
