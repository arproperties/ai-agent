// What a background check says in one word, for the list of applications and the check itself.
// Shared by the screens and the tests; it reads what server/applications.js sends.
//
// Checkr can finish a check with some results empty: there was nothing to look the person up by,
// or a part was never run. An empty result is not a clear one, so "all clear" needs every result
// to be there and to say clear (2026-12-16: five empty ones were shown as all clear).

// AmRent's report, in the parts staff read it in and type here (server/applications.js saveAmrent).
export const AMRENT_CHECKS = [['credit_report', 'Credit report'], ['criminal_history', 'Criminal records'], ['eviction_history', 'Evictions (housing court)'], ['identity', 'Identity check']];

/** 'canceled' | 'waiting' | 'review' | 'missing' | 'income' | 'clear' for { status, checks: [{ status }], income }. */
export function screeningResult({ status, checks = [], income = null }) {
  if (status === 'canceled') return 'canceled';
  if (status !== 'completed') return 'waiting';
  if (checks.some((c) => c.status === 'consider')) return 'review';
  if (!checks.length || !checks.every((c) => c.status === 'clear')) return 'missing';
  return income && income.level !== 'good' ? 'income' : 'clear'; // Checkr says clear to any income it could read, however small
}

/** The results a finished check came back without. */
export const missingResults = ({ status, checks = [] }) => (status === 'completed' ? checks.filter((c) => !['clear', 'consider'].includes(c.status)) : []);

// ---------- income, from bad to good ----------

const WHY = {
  applicant_declined: 'They did not let Checkr look at their bank',
  some_documents_excluded: 'Checkr flagged some of their documents as high risk',
  all_documents_excluded: 'Checkr flagged all of their documents as high risk',
  income_not_found: 'Their documents show no income',
};
const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
export const INCOME_TIMES = 3; // how many times the rent is green, until the office sets its own (Application settings)

/**
 * A color for a person to look at; it decides nothing. `i` is what readIncome (server/checkr.js)
 * kept. Returns { level, label, notes } or null when Checkr said nothing about income.
 *
 *   bad   red     not confirmed, none found, or less than the rent itself
 *   warn  yellow  under `times` the rent, up and down, payments that bounced, or no rent to compare with
 *   good  green   `times` the rent or more, and steady
 *
 * With a voucher they pay only a share of the rent, so it is not held against the whole of it. With
 * someone else on the application both incomes count, so one alone under the rent is not red.
 */
export function incomeResult(i, { rent, times = INCOME_TIMES, voucher = false, together = false } = {}) {
  if (!i) return null;
  const amount = i.gross ?? i.net;
  const earns = amount > 0 ? [usd(amount) + ' a month ' + (i.gross == null ? 'after tax' : 'before tax')] : [];
  const bank = i.bank == null ? [] : [usd(i.bank) + ' in the bank'];
  if (i.reasons?.length) return { level: 'bad', label: 'Not confirmed', notes: [...i.reasons.map((r) => WHY[r] || 'The reason is in the report'), ...earns] };
  if (!earns.length) return { level: 'bad', label: 'No income found', notes: bank };

  const notes = earns;
  let level = 'good';
  let label = 'Good';
  // The first thing found names it; a red one after a yellow one takes its place.
  const down = (to, word) => { if (level === 'good' || (level === 'warn' && to === 'bad')) { level = to; label = word; } };
  if (voucher) down('warn', 'Compare with their share of the rent');
  else if (!(rent > 0)) down('warn', 'Type the rent to compare');
  else {
    notes.push((Math.floor((amount / rent) * 10) / 10) + ' times the rent of ' + usd(rent));
    if (amount < rent) down(together ? 'warn' : 'bad', 'Less than the rent');
    else if (amount < rent * times) down('warn', 'Under ' + times + ' times the rent');
  }
  if (i.low != null && i.net > 0 && i.low < i.net * 0.75) { down('warn', 'Up and down'); notes.push('Up and down: ' + usd(i.low) + ' after tax in the lowest month'); }
  if (i.bounced > 0) { down('warn', 'Payments bounced'); notes.push(plural(i.bounced, 'bounced payment') + ' in 12 months'); }
  if (together) notes.push('Applying with someone else: add both incomes');
  return { level, label, notes: [...notes, ...bank] };
}
