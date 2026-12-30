// The two or three letters a property is known by where its name does not fit, as on a line of the calendar: "SL" for
// The Gates at Sour Lake. What several of them are called alike ("The Gates") says nothing, so it is left out.

const SMALL = new Set(['the', 'at', 'of', 'and', 'in', 'on', 'a', 'an']);

/** { id: letters } for these properties, each its own. */
export function tagsOf(places) {
  const words = places.map((p) => [...new Set(String(p.name || '').split(/[^\p{L}\p{N}]+/u).filter((w) => w && !SMALL.has(w.toLowerCase())))]);
  const shared = (w) => words.filter((list) => list.some((x) => x.toLowerCase() === w.toLowerCase())).length > 1;
  const tags = {};
  const taken = new Set();
  places.forEach((p, n) => {
    const own = words[n].filter((w) => !shared(w));
    const from = own.length ? own : words[n];
    const base = (from.length > 1 ? from.slice(0, 3).map((w) => w[0]).join('') : (from[0] || '?').slice(0, 2)).toUpperCase();
    let tag = base;
    for (let k = 2; taken.has(tag); k += 1) tag = `${base}${k}`;
    taken.add(tag);
    tags[p.id] = tag;
  });
  return tags;
}
