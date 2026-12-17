// Unit numbers typed the short way: "101-112, 201, A1-A4". Read by the screen that adds a property, to count
// them as they are typed, and by the server that adds them (server/sites.js).

const MOST = 600;
const PART = /^([A-Za-z]*)(\d+)([A-Za-z]?)\s*(?:-|–|to|thru)\s*([A-Za-z]*)(\d+)([A-Za-z]?)$/i;

/** One part as the units in it: "101-104" is four, "1A-1D" too, "PH-2" is itself. */
function read(part) {
  const m = part.match(PART);
  if (!m) return [part];
  const [, p1, n1, l1, p2, n2, l2] = m;
  if (l1 && l2 && n1 === n2 && p1 === p2) {
    const [a, b] = [l1.toUpperCase().charCodeAt(0), l2.toUpperCase().charCodeAt(0)];
    return b >= a ? Array.from({ length: b - a + 1 }, (_, i) => `${p1}${n1}${String.fromCharCode(a + i)}`) : [part];
  }
  const [from, to] = [Number(n1), Number(n2)];
  if (l1 || l2 || (p2 && p2.toLowerCase() !== p1.toLowerCase()) || to < from || to - from >= MOST) return [part];
  return Array.from({ length: to - from + 1 }, (_, i) => `${p1}${String(from + i).padStart(n1.startsWith('0') ? n1.length : 0, '0')}`);
}

/** Every unit number in what was typed, each once, in the order typed. */
export function unitList(words) {
  const out = new Map();
  for (const part of String(words ?? '').split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean)) {
    for (const u of read(part)) if (!out.has(u.toLowerCase())) out.set(u.toLowerCase(), u.slice(0, 20));
  }
  return [...out.values()];
}
export const MOST_UNITS = MOST;
