// A row cannot go because others still point at it (a tenant with leases, a building with units).
// PostgreSQL 17 and earlier call that 23503; from 18 a RESTRICT rule has its own code, 23001, and the
// staff saw the database's own words instead of ours (photo of 2026-12-11).
export const stillUsed = (e) => e?.code === '23503' || e?.code === '23001';
