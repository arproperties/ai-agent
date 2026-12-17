import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * The empty units and whether each is inspected for its next lease, by unit id (Map), or null while that is
 * not known: { state: 'todo' | 'begun' | 'ready', inspection }. No lease is made before it (server/leasing.js).
 */
export function useBeforeLease() {
  const [units, setUnits] = useState(null);
  useEffect(() => { api.get('/leasing/inspections').then((d) => setUnits(new Map(d.before.map((r) => [r.unit_id, r])))).catch(() => {}); }, []);
  return units;
}
