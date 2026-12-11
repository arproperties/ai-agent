import { useCallback, useEffect, useRef, useState } from 'react';
import { History, Plus, Save, ImageDown, FileDown, Trash2, Loader2, PenLine, Check } from 'lucide-react';
import { api } from '../lib/api';
import Page from './Page';
import Sheet from './Sheet';
import DiaryPad, { makeThumb, PAPER } from './DiaryPad';
import { downloadPng, downloadPdf } from '../lib/sketchFiles';

// Drawing: a plain pad across the whole screen. Save asks for a name and puts the drawing
// in the person's history, where it opens again to carry on; Picture and PDF download it.
// Nothing more on purpose. Private to them - see server/sketches.js.

const when = (s) => new Date(s * 1000).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function DrawingsPage({ onBack }) {
  const [view, setView] = useState('pad'); // pad | history
  const [current, setCurrent] = useState(null); // { id, title } once saved or opened
  const [initial, setInitial] = useState(null); // the strokes the pad opens with
  const [padKey, setPadKey] = useState(0); // a new key gives the pad a fresh start
  const drawing = useRef(null); // what is on the pad now
  const [hasInk, setHasInk] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [naming, setNaming] = useState(false);
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(false);

  const loadList = useCallback(() => api.get('/sketches').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { if (view === 'history') loadList(); }, [view, loadList]);

  const onDraw = (d) => {
    drawing.current = d;
    setHasInk(d.strokes.length > 0);
    setDirty(true);
    setSaved(false);
  };

  const leaveOk = () => !dirty || !hasInk || window.confirm('This drawing is not saved. Leave it anyway?');

  const start = (d = null, meta = null) => {
    drawing.current = d;
    setInitial(d);
    setCurrent(meta);
    setHasInk(!!d?.strokes?.length);
    setDirty(false);
    setSaved(false);
    setPadKey((k) => k + 1);
    setView('pad');
  };

  const fresh = () => { if (leaveOk()) start(); };

  const open = async (id) => {
    if (!leaveOk()) return;
    setBusy(`open-${id}`); setError('');
    try {
      const s = await api.get(`/sketches/${id}`);
      start(JSON.parse(s.drawing), { id: s.id, title: s.title });
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  const save = async (title) => {
    const d = drawing.current;
    const body = { title, drawing: JSON.stringify(d), thumb: makeThumb(d) };
    const s = current?.id ? await api.put(`/sketches/${current.id}`, body) : await api.post('/sketches', body);
    setCurrent({ id: s.id, title: s.title });
    setDirty(false);
    setSaved(true);
    setNaming(false);
  };

  const remove = async (s) => {
    if (!window.confirm(`Delete "${s.title}"?`)) return;
    try {
      await api.del(`/sketches/${s.id}`);
      setList((l) => l.filter((x) => x.id !== s.id));
      if (current?.id === s.id) setCurrent(null);
    } catch (e) { setError(e.message); }
  };

  const download = async (kind) => {
    setBusy(kind); setError('');
    try { await (kind === 'pdf' ? downloadPdf : downloadPng)(drawing.current, current?.title); }
    catch (e) { setError(e.message || 'The file could not be made'); }
    setBusy('');
  };

  const btn = 'flex items-center gap-1.5 rounded-full px-3 py-2 text-sm transition disabled:opacity-35';
  const plain = `${btn} text-mute hover:bg-white/10 hover:text-txt`;

  return (
    <Page onBack={() => leaveOk() && onBack()}
      title={<span className="flex items-center gap-2 truncate">{view === 'history' ? 'My drawings' : (current?.title || 'Drawing')}
        {saved && view === 'pad' && <span className="flex items-center gap-1 text-xs text-mute"><Check size={13} className="text-ok" /> Saved</span>}</span>}
      action={(
        <div className="flex flex-wrap items-center justify-end gap-0.5">
          {view === 'pad' ? (
            <>
              <button onClick={() => setView('history')} className={plain} title="Your saved drawings"><History size={17} /><span className="hidden sm:inline">History</span></button>
              <button onClick={fresh} className={plain} title="Start a new drawing"><Plus size={17} /><span className="hidden sm:inline">New</span></button>
              <button onClick={() => download('png')} disabled={!hasInk || !!busy} className={plain} title="Download as a picture (PNG)">
                {busy === 'png' ? <Loader2 size={17} className="animate-spin" /> : <ImageDown size={17} />}<span className="hidden sm:inline">Picture</span>
              </button>
              <button onClick={() => download('pdf')} disabled={!hasInk || !!busy} className={plain} title="Download as a PDF">
                {busy === 'pdf' ? <Loader2 size={17} className="animate-spin" /> : <FileDown size={17} />}<span className="hidden sm:inline">PDF</span>
              </button>
              <button onClick={() => setNaming(true)} disabled={!hasInk} className={`${btn} ml-1 bg-p1 px-4 text-white shadow-md shadow-p1/30 hover:brightness-110`}>
                <Save size={16} /> Save
              </button>
            </>
          ) : (
            <button onClick={() => setView('pad')} className={`${btn} bg-p1 px-4 text-white shadow-md shadow-p1/30 hover:brightness-110`}><PenLine size={16} /> Back to the pad</button>
          )}
        </div>
      )}>
      {error && <p className="mx-auto mb-3 max-w-6xl text-sm text-bad">{error}</p>}

      {/* The pad stays mounted while the history is open, so nothing drawn is lost. */}
      <div className={`mx-auto w-full max-w-6xl ${view === 'pad' ? '' : 'hidden'}`}>
        <DiaryPad key={padKey} initial={initial} onChange={onDraw} />
      </div>

      {view === 'history' && (
        <div className="mx-auto w-full max-w-6xl">
          {!list ? <Loader2 size={20} className="mx-auto my-16 animate-spin text-mute" /> : !list.length ? (
            <p className="my-16 text-center text-sm text-mute">Nothing saved yet. Draw something and tap Save.</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {list.map((s) => (
                <div key={s.id} className={`group relative overflow-hidden rounded-2xl border bg-white/[0.04] transition hover:bg-white/[0.07] ${current?.id === s.id ? 'border-p1' : 'border-stroke'}`}>
                  <button onClick={() => open(s.id)} className="block w-full text-left">
                    <div className="grid aspect-[4/3] place-items-center overflow-hidden" style={{ background: PAPER }}>
                      {busy === `open-${s.id}` ? <Loader2 size={20} className="animate-spin text-stone-500" />
                        : s.thumb ? <img src={s.thumb} alt="" className="h-full w-full object-contain" loading="lazy" /> : <PenLine size={22} className="text-stone-400" />}
                    </div>
                    <div className="px-3 py-2.5">
                      <p className="truncate text-sm font-medium" dir="auto">{s.title}</p>
                      <p className="text-xs text-mute">{when(s.updated_at)}</p>
                    </div>
                  </button>
                  <button onClick={() => remove(s)} aria-label={`Delete ${s.title}`} title="Delete"
                    className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-black/45 text-white opacity-100 transition hover:bg-bad md:opacity-0 md:group-hover:opacity-100">
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {naming && <NameSheet start={current?.title || ''} again={!!current?.id} onSave={save} onClose={() => setNaming(false)} />}
    </Page>
  );
}

/** Save asks for the drawing's name each time; an opened drawing offers the name it has. */
function NameSheet({ start, again, onSave, onClose }) {
  const [title, setTitle] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim()) return setError('Give the drawing a name');
    setBusy(true); setError('');
    try { await onSave(title.trim()); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Sheet title="Save drawing" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 px-5 pb-6">
        <label className="block">
          <span className="mb-1 block text-xs text-mute">Name</span>
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} dir="auto" placeholder="e.g. Kitchen layout, unit 204"
            className="w-full rounded-xl border border-stroke bg-white/[0.04] px-3 py-2.5 outline-none focus:border-p1" />
        </label>
        {again && <p className="text-xs text-mute">Saves over this drawing in your history.</p>}
        {error && <p className="text-sm text-bad">{error}</p>}
        <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-full bg-p1 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save
        </button>
      </form>
    </Sheet>
  );
}
