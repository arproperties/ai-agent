// WHEN, for a person's own agents (server/myAgents.js): a rule's time, in plain data.
//
//   { type: 'once',   at: '2026-12-20T09:00' }                         one date and time
//   { type: 'repeat', every: 'day' | 'week' | 'month' | 'hours',
//     time: '09:00', weekdays: [0..6] (week, 0 = Sunday), day: 1..31 (month), hours: N (hours),
//     from: 'YYYY-MM-DD', until: 'YYYY-MM-DD' }                        a repeat, inside a range if given
//   { type: 'event',  event: 'renewal_reply' | 'renewal_change' | 'new_email' | 'new_file' }
//                                                                      something happens
//   duty: true on any of them keeps it to duty hours.
//
// "Nothing happens" (no reply in 5 days) is a timed rule whose WHAT says what to look for: the
// agent checks at that time, with its tools, whether the thing it waits for came.
//
// Everything is Dubai time (UTC+4, no summer time); the server runs on UTC.

const DUBAI = 4 * 3600_000;
export const EVENTS = {
  renewal_reply: 'a tenant replies on a renewal',
  renewal_change: 'anything happens on a renewal',
  new_email: 'a new email comes into my mailbox',
  new_file: 'a file is added to my Shelf',
};
const EVERY = ['day', 'week', 'month', 'hours'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Duty hours: 08:00 to 18:00, Monday to Saturday (the office's week). Sunday is off.
export const DUTY = { from: 8, to: 18, days: [1, 2, 3, 4, 5, 6] };

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const pad = (n) => String(n).padStart(2, '0');
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const cleanTime = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${pad(Number(m[1]))}:${m[2]}`;
};

/** A local Dubai "YYYY-MM-DDTHH:MM" as unix seconds. */
export const dubaiSecs = (local) => Math.floor((Date.parse(`${local}:00Z`) - DUBAI) / 1000);
/** Unix seconds as Dubai parts. */
function parts(secs) {
  const d = new Date(secs * 1000 + DUBAI);
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours(), min: d.getUTCMinutes(), weekday: d.getUTCDay(), date: d.getUTCDate() };
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** The rule's WHEN, checked and tidied, or a 400 saying what is wrong. */
export function cleanWhen(w = {}) {
  const duty = !!w.duty;
  if (w.type === 'once') {
    const at = String(w.at || '').slice(0, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) || !isDay(at.slice(0, 10)) || !cleanTime(at.slice(11))) throw bad('A one-off rule needs a date and time');
    return { type: 'once', at, duty };
  }
  if (w.type === 'event') {
    if (!EVENTS[w.event]) throw bad(`An event rule needs one of: ${Object.keys(EVENTS).join(', ')}`);
    return { type: 'event', event: w.event, duty };
  }
  if (w.type === 'repeat') {
    if (!EVERY.includes(w.every)) throw bad('A repeat is every day, week, month or so many hours');
    const out = { type: 'repeat', every: w.every, duty };
    if (w.every === 'hours') {
      const h = Math.round(Number(w.hours));
      if (!(h >= 1 && h <= 24)) throw bad('Every 1 to 24 hours');
      out.hours = h;
    } else {
      out.time = cleanTime(w.time);
      if (!out.time) throw bad('A repeat needs a time, like 09:00');
    }
    if (w.every === 'week') {
      const days = [...new Set((Array.isArray(w.weekdays) ? w.weekdays : []).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
      if (!days.length) throw bad('A weekly rule needs at least one weekday');
      out.weekdays = days;
    }
    if (w.every === 'month') {
      const d = Math.round(Number(w.day));
      if (!(d >= 1 && d <= 31)) throw bad('A monthly rule needs a day of the month, 1 to 31');
      out.day = d;
    }
    if (w.from) { if (!isDay(w.from)) throw bad('The start date is not a date'); out.from = w.from; }
    if (w.until) { if (!isDay(w.until)) throw bad('The end date is not a date'); out.until = w.until; }
    if (out.from && out.until && out.until < out.from) throw bad('The end date is before the start');
    return out;
  }
  throw bad('A rule runs once, repeats, or waits for something to happen');
}

/** Whether a moment is inside duty hours. */
export function inDuty(secs) {
  const p = parts(secs);
  return DUTY.days.includes(p.weekday) && p.hour >= DUTY.from && p.hour < DUTY.to;
}

/** The first duty-hours moment at or after secs. */
export function nextDuty(secs) {
  if (inDuty(secs)) return secs;
  let { day, hour } = parts(secs);
  if (hour >= DUTY.to) day = addDays(day, 1);
  for (let i = 0; i < 8; i++, day = addDays(day, 1)) {
    if (DUTY.days.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) {
      const start = dubaiSecs(`${day}T${pad(DUTY.from)}:00`);
      if (start >= secs) return start;
    }
  }
  return secs;
}

/**
 * The next time a timed rule is due, strictly after `after` (unix seconds), or null when it will
 * never run again (a one-off that has passed, a range that has ended). Event rules have no time.
 */
export function nextAt(when, after) {
  const w = when || {};
  let t = null;
  if (w.type === 'once') {
    const at = dubaiSecs(w.at);
    t = at > after ? at : null;
  } else if (w.type === 'repeat') {
    t = nextRepeat(w, after);
  }
  if (t != null && w.duty && !inDuty(t)) {
    t = nextDuty(t);
    if (w.until && parts(t).day > w.until) return null;
  }
  return t;
}

function nextRepeat(w, after) {
  const start = w.from ? Math.max(after, dubaiSecs(`${w.from}T00:00`) - 1) : after;
  if (w.every === 'hours') {
    const step = w.hours * 3600;
    // On the hour, counted from midnight Dubai, so "every 3 hours" is 00, 03, 06…
    const p = parts(start);
    const midnight = dubaiSecs(`${p.day}T00:00`);
    const t = midnight + (Math.floor((start - midnight) / step) + 1) * step;
    return w.until && parts(t).day > w.until ? null : t;
  }
  let day = parts(start).day;
  for (let i = 0; i < 400; i++, day = addDays(day, 1)) {
    if (w.until && day > w.until) return null;
    const d = new Date(`${day}T00:00:00Z`);
    if (w.every === 'week' && !w.weekdays.includes(d.getUTCDay())) continue;
    if (w.every === 'month') {
      // The 31st in a 30-day month is the month's last day.
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      if (d.getUTCDate() !== Math.min(w.day, last)) continue;
    }
    const t = dubaiSecs(`${day}T${w.time}`);
    if (t > start) return t;
  }
  return null;
}

/** WHEN in plain words, for cards and the agent's page. */
export function describeWhen(w = {}) {
  const duty = w.duty ? ', in duty hours' : '';
  if (w.type === 'once') {
    const d = new Date(`${w.at}:00Z`);
    return `On ${d.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })} at ${w.at.slice(11)}${duty}`;
  }
  if (w.type === 'event') return `When ${EVENTS[w.event] || w.event}${duty}`;
  if (w.type !== 'repeat') return 'Not set';
  const short = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const range = w.from && w.until ? `, ${short(w.from)} to ${short(w.until)}` : w.from ? `, from ${short(w.from)}` : w.until ? `, until ${short(w.until)}` : '';
  let s;
  if (w.every === 'hours') s = w.hours === 1 ? 'Every hour' : `Every ${w.hours} hours`;
  else if (w.every === 'day') s = `Every day at ${w.time}`;
  else if (w.every === 'week') s = `Every ${w.weekdays.map((d) => DAYS[d]).join(', ')} at ${w.time}`;
  else {
    const n = w.day;
    const th = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
    s = `Every month on the ${n}${th} at ${w.time}`;
  }
  return `${s}${range}${duty}`;
}
