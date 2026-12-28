import { useState } from 'react';
import { Clock, Loader2 } from 'lucide-react';

// "Send later": the person picks a day and a time, always in Dubai time (the company's
// clock, whatever the phone is set to), and the email waits in the outbox until then.

const pad = (n) => String(n).padStart(2, '0');

// Dubai is UTC+4 all year, with no daylight saving, so the sums are plain.
const dubaiParts = (sec) => {
  const d = new Date((sec + 4 * 3600) * 1000);
  return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
};
const fromDubai = (date, time) => {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const t = Date.UTC(y, m - 1, d, h - 4, min) / 1000;
  return Number.isFinite(t) ? t : null;
};

/** "Tue 30 Dec, 9:00 AM" in Dubai time, the way the card says when a booked email will go. */
export const sendWhen = (sec) => new Date(sec * 1000).toLocaleString('en-GB', {
  timeZone: 'Asia/Dubai', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
});

// The usual choices one tap away; any other time is typed in the boxes below them.
function quickPicks() {
  const now = Math.floor(Date.now() / 1000);
  const today = dubaiParts(now).date;
  const day = (n) => dubaiParts(fromDubai(today, '12:00') + n * 86400).date;
  const picks = [];
  if (fromDubai(today, '17:00') > now + 600) picks.push(['This evening, 5 PM', fromDubai(today, '17:00')]);
  picks.push(['Tomorrow, 9 AM', fromDubai(day(1), '09:00')]);
  // The next Monday: the working week here starts on Monday.
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const toMon = ((8 - dow) % 7) || 7;
  if (toMon > 1) picks.push(['Monday, 9 AM', fromDubai(day(toMon), '09:00')]);
  return picks;
}

const box = 'glass rounded-xl px-3 py-2 text-[13px] text-txt outline-none focus:border-p1/70';

export default function SendLater({ initial, busy, label = 'Book it', onPick, onCancel }) {
  const start = initial && initial > Date.now() / 1000 ? initial : quickPicks()[0][1];
  const [date, setDate] = useState(dubaiParts(start).date);
  const [time, setTime] = useState(dubaiParts(start).time);
  const at = fromDubai(date, time);
  const past = !at || at <= Date.now() / 1000 + 30;

  return (
    <div className="mt-3 space-y-2 rounded-2xl border border-p1/30 bg-p1/[0.05] p-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-p1"><Clock size={13} /> Send later (Dubai time)</p>
      <div className="flex flex-wrap gap-1.5">
        {quickPicks().map(([name, t]) => (
          <button key={name} type="button" disabled={busy} onClick={() => { const p = dubaiParts(t); setDate(p.date); setTime(p.time); }}
            className={`rounded-full border px-3 py-1 text-xs ${at === t ? 'border-p1/60 bg-p1/15 text-txt' : 'border-stroke text-mute hover:text-txt'}`}>
            {name}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input type="date" value={date} min={dubaiParts(Date.now() / 1000).date} onChange={(e) => setDate(e.target.value)} disabled={busy} aria-label="Date" className={`${box} min-w-0 flex-1`} />
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={busy} aria-label="Time" className={`${box} w-32`} />
      </div>
      <p className={`text-xs ${past ? 'text-bad' : 'text-mute'}`}>{past ? 'That time has already passed.' : `Goes ${sendWhen(at)}. You can cancel it until then.`}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => onPick(at)} disabled={busy || past}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 py-2 text-sm font-medium text-white shadow-lg shadow-p1/25 active:scale-[0.98] disabled:opacity-60">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Clock size={15} />} {label}
        </button>
        <button type="button" onClick={onCancel} disabled={busy}
          className="rounded-full border border-stroke px-4 py-2 text-sm text-mute hover:text-txt disabled:opacity-60">Back</button>
      </div>
    </div>
  );
}
