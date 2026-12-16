// What a background check says in one word, for the list of applications and the check itself.
// Shared by the screens and the tests; it reads what server/applications.js sends.
//
// Checkr can finish a check with some results empty: there was nothing to look the person up by,
// or a part was never run. An empty result is not a clear one, so "all clear" needs every result
// to be there and to say clear (2026-12-16: five empty ones were shown as all clear).

/** 'canceled' | 'waiting' | 'review' | 'missing' | 'clear' for { status, checks: [{ status }] }. */
export function screeningResult({ status, checks = [] }) {
  if (status === 'canceled') return 'canceled';
  if (status !== 'completed') return 'waiting';
  if (checks.some((c) => c.status === 'consider')) return 'review';
  return checks.length && checks.every((c) => c.status === 'clear') ? 'clear' : 'missing';
}

/** The results a finished check came back without. */
export const missingResults = ({ status, checks = [] }) => (status === 'completed' ? checks.filter((c) => !['clear', 'consider'].includes(c.status)) : []);
