import { db } from './db.js';
import { myLimit } from './buildingAccess.js';
import { allPlaces } from './placeStore.js';
import { GIVEN } from './placeGiven.js';

// Which number and name a text goes out with (server/sms.js). The phone companies approve texts for one
// property at a time: its name, its pages and its number. So the settings on the Text messages screen are those
// of the property they were approved for, The Gates at Sour Lake, and every other property has a number, a name and
// a switch of its own (prop_places.texts). Until those are in place a text to somebody of that property is refused,
// with the reason, and never goes from another one's number. What the texts say and when they go is the same for all.

const key = () => !!process.env.TELNYX_API_KEY;

/**
 * The line of each property: ofPlace(id), ofBuilding(building id) and ofNumber(+1…), each { place_id, place, from, live, name, why }.
 * `why`: why nothing can go from there yet, or null. No property at all: the office's own line. `s`: the settings of server/sms.js.
 */
export async function textLines(s) {
  const places = await allPlaces();
  const first = places.find((p) => p.name.toLowerCase() === GIVEN.name.toLowerCase()) || [...places].sort((a, b) => a.id - b.id)[0] || null;
  const office = { place_id: first?.id ?? null, place: first?.name || null, from: s.from, live: !!(key() && s.live && s.from), name: s.sender || first?.name || '', why: null };
  const byId = new Map(places.map((p) => {
    if (p.id === first.id) return [p.id, office];
    const { from = '', sender = '', live = false } = p.texts;
    const on = !!(key() && live && from);
    return [p.id, { place_id: p.id, place: p.name, from, live: on, name: sender || p.name, why: on ? null : `Texts for ${p.name} are not on yet. It needs its own number, approved by the phone companies.` }];
  }));
  const buildings = new Map((await db.prepare('SELECT id, name, place_id FROM prop_buildings').all()).map((b) => [b.id, b]));
  const ofPlace = (id) => byId.get(Number(id)) || office;
  return {
    ofPlace,
    ofBuilding: (id) => {
      const b = buildings.get(Number(id));
      if (!b || b.place_id || !first) return ofPlace(b?.place_id);
      return { place_id: null, place: null, from: '', live: false, name: b.name, why: `Say which property ${b.name} is part of first, in Properties. Its texts go from that property's number.` };
    },
    ofNumber: (from) => (from && [...byId.values()].find((l) => l.from === from)) || null,
    any: [office, ...byId.values()].some((l) => l.live),
  };
}

/** The building a person's text is about: their lease's, what they asked for or applied to, else where they live or lived last. Null: none. */
export async function buildingOf({ booking_id, prospect_id, application_id, tenant_id, building_id } = {}) {
  const UNIT = 'SELECT u.building_id AS id FROM lease_bookings b JOIN prop_units u ON u.id = b.unit_id WHERE';
  const tries = [
    [booking_id, `${UNIT} b.id = ?`],
    [prospect_id, 'SELECT building_id AS id FROM lease_prospects WHERE id = ?'],
    [application_id, 'SELECT building_id AS id FROM lease_applications WHERE id = ?'],
    [!booking_id && tenant_id, `${UNIT} b.tenant_id = ? ORDER BY (b.status = 'confirmed' AND b.end_date >= current_date) DESC, b.start_date DESC LIMIT 1`],
  ];
  if (building_id) return Number(building_id);
  for (const [id, sql] of tries) {
    const r = id && await db.prepare(sql).get(Number(id));
    if (r?.id) return r.id;
  }
  return null;
}

/** The one property of the person asking, when they work with one only: what they send to a number that is nobody's here goes from it. */
export async function ownPlace() {
  const limit = myLimit();
  if (!limit?.ids?.length) return null;
  const rows = await db.prepare('SELECT DISTINCT place_id FROM prop_buildings WHERE id = ANY(?::int[]) AND place_id IS NOT NULL').all(limit.ids);
  return rows.length === 1 ? rows[0].place_id : null;
}
