import Select from './Select';

// Which property something is shown for, or is about: a whole property is one choice, with its buildings under it for
// whoever wants only one of them. `value` is '' for all, "p:3" for a whole property, "17" for one building (lib/at.js:
// askFor turns it into what the server is asked). `spots` comes from useSpots().
//
//   company: only what this company has
//   none: what '' is called in a form, where it means that nothing is picked. Without it this narrows a list, '' is
//         everything, and it is not there for somebody with nothing to choose between.
//   must: something is always picked, so there is no ''

/** A property as a form picks it: the whole of it, or its only building. */
export const placeValue = (p) => (p.buildings.length > 1 ? `p:${p.id}` : String(p.buildings[0]?.id ?? ''));

export function placeOptions(spots, { company, none, must } = {}) {
  if (!spots) return [];
  const has = (list) => list.filter((b) => !company || String(b.company_id) === String(company));
  const places = spots.places.map((p) => ({ ...p, buildings: has(p.buildings) })).filter((p) => p.buildings.length);
  const loose = has(spots.loose);
  const several = places.length + loose.length > 1;
  const list = !none && !must && !several
    ? (places[0]?.buildings || []).map((b) => ({ value: String(b.id), label: b.name })) // one property: all of it is what '' is
    : [...places.flatMap((p) => (p.buildings.length > 1
      ? [{ value: `p:${p.id}`, label: p.name, note: 'Whole property' }, ...p.buildings.map((b) => ({ value: String(b.id), label: b.name, under: true }))]
      : [{ value: none ? placeValue(p) : `p:${p.id}`, label: p.name }])),
    ...loose.map((b) => ({ value: String(b.id), label: b.name }))];
  if (must) return list;
  if (none) return [{ value: '', label: none }, ...list];
  return list.length > 1 ? [{ value: '', label: several ? 'All properties' : 'All buildings' }, ...list] : [];
}

export default function PlacePick({ value, onChange, spots, company, none, must, ...rest }) {
  const options = placeOptions(spots, { company, none, must });
  if (!options.length) return null;
  return <Select value={value} onChange={onChange} options={options} aria-label="Property" placeholder={none} {...rest} />;
}
