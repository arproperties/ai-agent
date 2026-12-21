import { usDate } from '../../lib/usFormat';
import { fileUrl } from '../../lib/tenantApp';

// The tenant portal's few shared pieces: its look, money and dates as a tenant in the US reads them.

export const BOX = 'w-full rounded-xl border border-stroke bg-surface-2 px-3.5 py-2.5 outline-none focus:border-p1/70';
export const CARD = 'rounded-2xl border border-stroke bg-surface p-4 sm:p-5';
export const PRIMARY = 'inline-flex items-center justify-center gap-1.5 rounded-full bg-gradient-to-br from-p1 to-p2 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60';
export const PLAIN = 'inline-flex items-center justify-center gap-1.5 rounded-full border border-stroke bg-surface-2 px-4 py-2 text-sm hover:bg-mute/10 disabled:opacity-60';
export const LINK = 'text-p3 hover:underline';

let currency = 'USD';
export const setCurrency = (c) => { if (c) currency = c; };
export const money = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(n) || 0);
export const date = (iso) => (iso ? usDate(iso) : '');
export const when = (secs) => (secs ? new Date(Number(secs) * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');

/** A file of the tenant's own, in a page beside this one (`here`: a download, which needs none). Its address is made as it is tapped (fileUrl). */
export const FileLink = ({ path, here, children, ...more }) => (
  <a href={fileUrl(path)} onClick={(e) => { e.currentTarget.href = fileUrl(path); }} {...(here ? {} : { target: '_blank', rel: 'noreferrer' })} {...more}>{children}</a>
);

export const ErrorLine = ({ error }) => (error ? <p role="alert" className="rounded-xl border border-bad/40 bg-bad/10 p-3 text-sm text-bad">{error}</p> : null);

export function Title({ children, action }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <h1 className="flex-1 text-2xl font-semibold">{children}</h1>
      {action}
    </div>
  );
}

const TONE = { paid: 'bg-ok/15 text-ok', overdue: 'bg-bad/15 text-bad', due: 'bg-warn/15 text-warn', partly_paid: 'bg-warn/15 text-warn', upcoming: 'bg-mute/10 text-mute' };
const WORD = { paid: 'Paid', overdue: 'Past due', due: 'Due today', partly_paid: 'Part paid', upcoming: 'Upcoming' };
export const DueBadge = ({ status }) => <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${TONE[status] || TONE.upcoming}`}>{WORD[status] || status}</span>;
