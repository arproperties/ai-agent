// Which tab of a renewal's timeline an entry goes under: renewal, maintenance or other.
// The tenant's mailbox talks about everything (a leak, a parking card, the renewal), and
// "Bring in past emails" brings all of it, so the renewal tab would drown in repair tickets.
// Tenants and staff misspell often ("maintainance", "renwal", "ejary"), so the words
// below are loose on purpose.

// Each word must start a word ("light" not inside "highlight"); the ends are left open
// so "leak" also finds "leaking" and "leakage".
const words = (list) => new RegExp(`\\b(${list.join('|')})`, 'i');

const MAINTENANCE = words([
  'm[ae]i?n?t[ae]i?n[ae]n[cs]', 'maint', 'mentenance', 'repair', 'leak', 'seepage', 'water ?damage', 'damp\\b', 'mou?ld\\b',
  'plumb', 'drain', 'blocked', 'blockage', 'clog', 'toilet', 'flush', 'sink\\b', 'taps?\\b', 'heater', 'geyser',
  'a/?c\\b', 'air ?con', 'cooling', 'not cool', 'thermostat', 'ducts?\\b',
  'electric(al|ian|ity)', 'power cut', 'no power', 'lights?\\b', 'sockets?\\b', 'short circuit',
  'pest', 'cockroach', 'insect', 'bed ?bugs?', 'rodent', 'rats?\\b', 'termite',
  'lift\\b', 'elevator', 'intercom', 'door lock', 'broken', 'cracks?\\b', 'ceiling',
  'work ?order', 'ticket', 'technician', 'urgent priority', 'maintenance request', 'request #',
]);

const RENEWAL = words([
  're?ne?w', 'renu', 'renwal', 'renewel', 'extend', 'extension',
  'tenancy', 'tenacy', 'lease', 'contract', 'contarct', 'agreement', 'ejar[iy]', 'ijari',
  'cheques?', 'chq', 'post ?dated', 'pdc\\b', 'rent\\b', 'rental', 'rera', 'increase', 'offer', 'counter',
  'vacat', 'move ?out', 'moving out', 'hand ?over', 'key return', 'terminat', 'security deposit', 'deposit refund',
]);

// Building-wide notices and permissions (bulky waste, a scooter NOC, the water tank): neither
// the renewal nor a repair in the flat, even when they say "notice" or "cleaning".
const BUILDING = words([
  'common areas?', 'municipality', 'third.party', 'noc\\b', 'scooter', 'garbage', 'bulky waste', 'water tank',
  'water supply', 'personal belongings', 'parking', 'charging car', 'access card',
]);

// The words that only ever mean the renewal itself, when an email talks about both.
const SURELY_RENEWAL = words(['re?ne?w', 'renu', 'renwal', 'renewel', 'ejar[iy]', 'ijari', 'tenancy contract']);

const isMail = (e) => e.kind === 'in' || e.kind === 'out' || e.kind === 'team';

/** 'renewal' | 'maintenance' | 'other' for one timeline entry. */
export function mailTopic(e) {
  // Reem's steps, the team's notes, the advisors and the papers check are all renewal work.
  if (!isMail(e)) return 'renewal';
  const subject = String(e.subject || e.title || '').replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, '');
  // The subject says it best; the body is only a tie-breaker, since a repair email's
  // signature or a quoted thread can mention "lease" or "contract".
  if (SURELY_RENEWAL.test(subject)) return 'renewal';
  if (BUILDING.test(subject)) return 'other';
  if (RENEWAL.test(subject) && !MAINTENANCE.test(subject)) return 'renewal';
  if (MAINTENANCE.test(subject)) return 'maintenance';
  // What Reem sent or read itself, as part of the renewal, stays under Renewal.
  if (!e.data?.past && e.kind !== 'team' && !/not about the renewal/i.test(e.title || '')) return 'renewal';
  const body = String(e.body || '').slice(0, 3000);
  const r = RENEWAL.test(body), m = MAINTENANCE.test(body);
  if (r && !m) return 'renewal';
  if (m && !r) return 'maintenance';
  if (r && m) return SURELY_RENEWAL.test(body) ? 'renewal' : 'maintenance';
  return 'other';
}

export const TOPICS = [
  { key: 'renewal', label: 'Renewal' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'other', label: 'Other' },
  { key: 'all', label: 'All' },
];
