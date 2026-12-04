// Sorting a report's rows by one of its columns (a click on the heading). Unit numbers sort
// as numbers (GSL 21 before GSL 101), money and counts by value, dates oldest first; empty
// cells always go last. `by` is { key, kind, dir } with dir 1 (up) or -1 (down); null keeps the server's order.
const empty = (v) => v == null || v === '';

export function sortRows(rows, by) {
  if (!by || !rows) return rows;
  const { key, kind, dir } = by;
  const number = kind === 'money' || kind === 'int';
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (empty(x) || empty(y)) return empty(x) - empty(y);
    const c = number ? Number(x) - Number(y) : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
    return c * dir;
  });
}
