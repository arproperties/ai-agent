import { Router } from 'express';
import { db } from './db.js';
import { requireMaster } from './auth.js';

// Where the business is: its currency, its time zone, its phone country code and its tax. It began
// in the UAE, which is still the default apart from the currency, now US dollars; the master changes it here and everything in
// properties and leasing follows — what "today" is, when the quiet hours fall, the currency
// on screens, receipts and reminders, how a local phone number is dialled for WhatsApp, and
// the tax a new booking starts with (each booking can still have another rate, or none).
//
// It is one setting for the whole app (lease_settings, key 'region'), kept in memory so
// that "what is today's date" can be answered without a query each time.

const DEFAULT = { currency: 'USD', timezone: 'America/Chicago', phone_code: '1', tax_percent: 0, tax_name: 'Sales tax' };
// What a currency's whole and hundredth are called, for the amount in words on a receipt.
const WORDS = {
  AED: ['Dirhams', 'Fils'], USD: ['Dollars', 'Cents'], CAD: ['Dollars', 'Cents'], EUR: ['Euros', 'Cents'], GBP: ['Pounds', 'Pence'],
  SAR: ['Riyals', 'Halalas'], QAR: ['Riyals', 'Dirhams'], INR: ['Rupees', 'Paise'], PKR: ['Rupees', 'Paisa'],
};
const bad = (message) => Object.assign(new Error(message), { status: 400 });

let now = { ...DEFAULT };
const saved = await db.prepare("SELECT value FROM lease_settings WHERE key = 'region'").get();
if (saved) now = { ...DEFAULT, ...JSON.parse(saved.value) };

export const region = () => now;

export async function saveRegion(body = {}) {
  const next = { ...now };
  if ('currency' in body) {
    next.currency = String(body.currency ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(next.currency)) throw bad('The currency is its three-letter code, like AED or USD.');
  }
  if ('timezone' in body) {
    next.timezone = String(body.timezone ?? '').trim();
    try { new Intl.DateTimeFormat('en', { timeZone: next.timezone }); } catch { throw bad('That time zone is not known. Choose one from the list, like America/New_York.'); }
  }
  if ('phone_code' in body) {
    next.phone_code = String(body.phone_code ?? '').replace(/\D/g, '');
    if (!/^\d{1,4}$/.test(next.phone_code)) throw bad('The phone country code is one to four digits, like 971 or 1.');
  }
  if ('tax_percent' in body) {
    next.tax_percent = Number(body.tax_percent ?? 0);
    if (!(next.tax_percent >= 0 && next.tax_percent <= 100)) throw bad('The tax is a percentage from 0 to 100.');
  }
  if ('tax_name' in body) {
    next.tax_name = String(body.tax_name ?? '').trim().slice(0, 20);
    if (!next.tax_name) throw bad('Say what the tax is called, like VAT or Sales tax.');
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('region', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(next));
  now = next;
  return now;
}

const parts = (date, opts) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: now.timezone, hourCycle: 'h23', ...opts }).formatToParts(date).map((p) => [p.type, p.value]));

/** Today's date where the business is, as YYYY-MM-DD. */
export function todayHere(date = new Date()) {
  const p = parts(date, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}
/** A date and a time on the clock where the business is ("2027-02-03", "14:30") as unix ms. Null when either is not real. */
export function msHere(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^\d{1,2}:\d{2}$/.test(String(time))) return null;
  const [h, m] = time.split(':').map(Number);
  if (h > 23 || m > 59) return null;
  const guess = Date.parse(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  if (!Number.isFinite(guess)) return null;
  // The clock there at that guess, and how far it is from what was asked; twice, for a day the clocks change.
  let at = guess;
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(at), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const shown = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
    at += guess - shown;
  }
  return at;
}
/** A moment as the date and the time on the clock there: { date: "2027-02-03", time: "14:30" }. */
export function clockHere(ms) {
  const p = parts(new Date(Number(ms)), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** The hour of the day there, 0–23. */
export const hourHere = (date = new Date()) => Number(parts(date, { hour: '2-digit' }).hour);
/** The date there of a moment stored as unix seconds. */
export const dayOf = (secs) => todayHere(new Date(Number(secs) * 1000));

/** An amount as it is written: "USD 4,500", with cents only when there are any ("USD 4,500.50"), or always, with `exact`. */
export const cash = (n, { exact = false } = {}) => {
  const digits = exact || Math.round(Number(n) * 100) % 100 ? 2 : 0;
  return `${now.currency} ${Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
/** What the currency's whole and hundredth are called; the code itself for one not listed. */
export const currencyWords = () => WORDS[now.currency] || [now.currency, 'Cents'];

export const regionRoutes = Router();
regionRoutes.get('/', (req, res) => res.json(now));
regionRoutes.put('/', requireMaster, (req, res, next) => saveRegion(req.body).then((r) => res.json(r)).catch(next));
