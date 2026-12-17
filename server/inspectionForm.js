// The checklist of an inspection: the lease's own Inventory and Condition Form (the last two pages of
// server/templates/lease-package-2027.pdf), room by room and line by line, so what is written down
// walking through the unit fills that form by itself (server/inspectionPdf.js).
//
// Each line is one area of the inspection, named "Kitchen · Sink, faucet, disposal". Rooms the form does
// not print (a fourth bedroom) and lines typed by hand are kept too; they are on the pages after the form.

export const SEP = ' · ';
const BED = ['Walls and ceiling', 'Floor or carpet', 'Doors and locks', 'Windows, screens, blinds', 'Closet', 'Lights, outlets, fan', 'Water stains or mold'];
const BATH = ['Walls and ceiling', 'Floor and tile', 'Toilet', 'Tub/shower, door or rod', 'Sink, faucet, vanity', 'Mirror, cabinet', 'Exhaust fan', 'Towel bar, paper holder', 'Leaks, water stains, mold'];

// The form's two columns, each from top to bottom.
const LEFT = [
  ['Living and Dining', ['Walls and paint', 'Ceiling', 'Floor or carpet', 'Doors, stops, locks', 'Windows, latches, screens', 'Blinds or coverings', 'Light fixtures, bulbs', 'Outlets, switches, vents', 'Closets, shelves', 'Ceiling fan']],
  ['Kitchen', ['Walls and ceiling', 'Floor', 'Cabinets, drawers, handles', 'Countertops', 'Sink, faucet, disposal', 'Stove/oven, burners, pans', 'Vent hood and fan', 'Refrigerator, shelves', 'Dishwasher', 'Microwave', 'Leaks, water stains, mold']],
  ['Bedroom 1', BED], ['Bedroom 2', BED], ['Bedroom 3', BED],
];
const RIGHT = [
  ['Bathroom 1', BATH], ['Bathroom 2', BATH.filter((l) => l !== 'Towel bar, paper holder')],
  ['Entry, Halls and Exterior', ['Front door, lock, viewer', 'Hall walls and floor', 'Baseboards and trim', 'Patio/balcony and door', 'Patio light', 'Exterior storage', 'Garage, carport, opener', 'Fireplace',
    'Water heater closet', 'A/C closet and filter', 'Thermostat', 'Cable/internet outlets', 'Washer/dryer connections']],
  ['Safety and Pests', ['Smoke alarms (tested)', 'Other detectors, alarm system', 'Fire extinguisher (gauge)', 'Door knob locks', 'Keyed deadbolt', 'Keyless bolting device', 'Door viewer', 'Window latches',
    'Sliding door pin lock, bar', 'Gate card or remote', 'Pests (bed bugs, roaches, rodents)']],
];
// In the order somebody walks through the unit.
const WALK = ['Entry, Halls and Exterior', 'Living and Dining', 'Kitchen', 'Bedroom 1', 'Bedroom 2', 'Bedroom 3', 'Bathroom 1', 'Bathroom 2', 'Safety and Pests'];
const LINES = new Map([...LEFT, ...RIGHT]);

/** The room of an area, or null for one that is not a line of a room (a make-ready's job, an area typed by hand, an inspection from before the rooms). */
export const roomOf = (area) => { const at = String(area).indexOf(SEP); return at > 0 ? area.slice(0, at) : null; };
/** An area without its room. */
export const lineOf = (area) => (roomOf(area) ? area.slice(area.indexOf(SEP) + SEP.length) : area);

/** The rooms a unit of this type has: "2BR", "1 Bed 1 Bath", "2x1.5", "Studio". A bath not said is one, and two from two bedrooms on. */
export function roomsFor(type) {
  const t = String(type ?? '').toLowerCase();
  const beds = /studio|efficiency/.test(t) ? 0 : Number(/(\d+)\s*(?:x|\/|br|bd|bed|bhk)/.exec(t)?.[1] ?? 1);
  const baths = Math.ceil(Number(/(\d+(?:\.\d+)?)\s*(?:ba|bth|bath)/.exec(t)?.[1] ?? /\d\s*[x/]\s*(\d+(?:\.\d+)?)/.exec(t)?.[1] ?? (beds >= 2 ? 2 : 1)));
  return WALK.filter((r) => { const [, kind, n] = /^(Bedroom|Bathroom) (\d)$/.exec(r) || []; return !kind || Number(n) <= (kind === 'Bedroom' ? beds : baths); });
}

/** Every room of the form with its lines, and whether a unit of this type starts with it. */
export function formOf(type) {
  const usual = new Set(roomsFor(type));
  return WALK.map((room) => ({ room, lines: LINES.get(room), usual: usual.has(room) }));
}

/** The areas a new inspection of this unit starts with. */
export const areasFor = (type) => roomsFor(type).flatMap((room) => LINES.get(room).map((l) => `${room}${SEP}${l}`));

// ---------- where each line is on the printed form ----------

// The bottom of each row, in points from the top, read off the template: the headings are rows too, and
// both columns have the same rows. The second page goes on where the first one ends.
const steps = (from, n) => Array.from({ length: n }, (_, k) => from + 17 * k);
const ROWS = [...[...steps(263.9, 14), 513.9, ...steps(530.9, 11), 729.9, 746.9].map((y) => [0, y]), ...[...steps(70.6, 7), 201.6, ...steps(218.6, 8), 366.6, 383.6, 400.6].map((y) => [1, y])];
const COLUMNS = [[LEFT, 135.9, 220.9, 306.1], [RIGHT, 398.6, 483.9, 568.9]];

/** Area → its place on the form: { page (0 or 1), bottom, height, in: [x, x2], out: [x, x2] }. */
export const CELLS = new Map(COLUMNS.flatMap(([rooms, a, b, c]) => rooms.flatMap(([room, lines]) => [null, ...lines.map((l) => `${room}${SEP}${l}`)])
  .map((area, n) => { const [page, bottom] = ROWS[n]; const top = n && ROWS[n - 1][0] === page ? ROWS[n - 1][1] : bottom - 17; return area && [area, { page, bottom, height: bottom - top, in: [a, b], out: [b, c] }]; })
  .filter(Boolean)));
