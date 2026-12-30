// What a list on a screen is shown for (PlacePick.jsx): '' for everything, "p:3" for a whole property, "17" for one building.
/** It, as the server is asked for it. */
export const askFor = (v) => (!v ? {} : String(v).startsWith('p:') ? { place_id: String(v).slice(2) } : { building_id: String(v) });
/** The same at the end of an address: "&place_id=3", or nothing. */
export const askText = (v) => Object.entries(askFor(v)).map(([k, id]) => `&${k}=${id}`).join('');
/** The buildings picked: a list of { id, name, company_id }, or null for all of them. */
export function pickedOf(v, spots) {
  if (!v || !spots) return null;
  const { place_id } = askFor(v);
  if (place_id) return spots.places.find((p) => String(p.id) === place_id)?.buildings || [];
  return [...spots.places.flatMap((p) => p.buildings), ...spots.loose].filter((b) => String(b.id) === String(v));
}
/** Whether something in this building is part of what is picked. */
export function isPicked(v, spots) {
  const ids = pickedOf(v, spots)?.map((b) => b.id);
  return (buildingId) => !ids || ids.includes(Number(buildingId));
}
