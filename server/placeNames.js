import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { db } from './db.js';

// What a place on the map is called: the street address next to it, the road it is on, and a shop or office close by.
//
// The addresses are the State of Texas' own list, made for 911 and open to all (Texas Geographic Information Office). The
// roads and the shops are those of the map itself (OpenStreetMap, as OpenFreeMap's tiles). Neither is ever asked about a
// place: a whole block is fetched at a time, a third of a mile of addresses or a mile and a half of roads, and the nearest is found
// here. So nobody outside learns where somebody was. A block is kept for half a year.

await db.exec(`
  CREATE TABLE IF NOT EXISTS map_blocks (
    kind TEXT NOT NULL, -- address; road: the roads and the shops
    block TEXT NOT NULL,
    data TEXT NOT NULL,
    at BIGINT NOT NULL,
    PRIMARY KEY (kind, block)
  );
`);

const KEEP = 180 * 86400;
const AGAIN = 10 * 60_000; // a source that did not answer is left alone for this long
const CELL = 0.005; // degrees: an address block
const EDGE = 0.0008; // and what is just outside of it
const ZOOM = 14; // the most detailed tile the map has
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------- words ----------

const SHORT = {
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
  STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', DRIVE: 'Dr', LANE: 'Ln', BOULEVARD: 'Blvd', HIGHWAY: 'Hwy', FREEWAY: 'Fwy', COURT: 'Ct', CIRCLE: 'Cir', PARKWAY: 'Pkwy', PLACE: 'Pl',
  TERRACE: 'Ter', TRAIL: 'Trl', EXPRESSWAY: 'Expy', US: 'US', FM: 'FM', IH: 'IH', SH: 'SH', CR: 'CR',
};
/** '625 NORTH MAIN STREET' as '625 N Main St'. */
export const nice = (line) => String(line || '').trim().replace(/\bFARM[ -]TO[ -]MARKET( ROAD)?\b/i, 'FM').split(/\s+/)
  .map((w, i, all) => {
    const up = w.toUpperCase();
    // North Street is called North: the last word is shortened, and a direction only with a name and its street after it.
    const way = /^(NORTH|SOUTH|EAST|WEST)/.test(up);
    if (SHORT[up] && (up.length === 2 || (way ? i < all.length - 2 || (i === all.length - 1 && i > 1) : i > 0 && (i === all.length - 1 || up === 'HIGHWAY')))) return SHORT[up];
    return /\d/.test(w) ? up : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');

// ---------- the two sources ----------

const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r;
};
const TEXAS = 'https://feature.geographic.texas.gov/arcgis/rest/services/Address_Points/stratmap_address_points_48_most_recent/MapServer/0/query';
/** The addresses between two corners: [[lng, lat, '625 N Main St', 'Beaumont']]. */
async function askTexas([w, s, e, n]) {
  const out = [];
  for (let from = 0; from < 10_000; from += 2000) {
    const d = await (await get(`${TEXAS}?${new URLSearchParams({ geometry: [w, s, e, n].map((v) => v.toFixed(5)).join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: 'full_addr,post_comm', returnGeometry: true, orderByFields: 'objectid', resultOffset: from, f: 'json' })}`)).json();
    if (d.error) throw new Error(`the address list said: ${d.error.message}`);
    for (const { attributes: a, geometry: g } of d.features || []) if (a.full_addr && g) out.push([Number(g.x.toFixed(6)), Number(g.y.toFixed(6)), nice(a.full_addr), nice(a.post_comm)]);
    if (!d.exceededTransferLimit) break;
  }
  // The flats of a house are one address: once is enough.
  return [...new Map(out.map((a) => [`${a[2]} ${a[0].toFixed(4)} ${a[1].toFixed(4)}`, a])).values()];
}
let tiles = null; // where this week's tiles are
async function askTile(z, x, y) {
  tiles ??= (await (await get('https://tiles.openfreemap.org/planet')).json()).tiles[0];
  try { return new Uint8Array(await (await get(tiles.replace('{z}', z).replace('{x}', x).replace('{y}', y))).arrayBuffer()); } catch (e) { tiles = null; throw e; }
}
const NOT_A_PLACE = new Set(['bus', 'railway', 'parking', 'information', 'toilets', 'bench', 'gate', 'bollard', 'swimming_pool', 'recycling', 'waste_basket', 'drinking_water', 'bicycle_parking', 'motorcycle_parking', 'picnic_site', 'playground', 'pitch', 'atm', 'post', 'cemetery', 'entrance', 'sports_centre_pitch', 'golf']);
/** The names in a tile: { roads: [[name, [[lng, lat], …]]], shops: [[name, lng, lat]] }. */
export function readTile(bytes, z, x, y) {
  const t = new VectorTile(new PbfReader(bytes));
  const each = (layer, f) => { const l = t.layers[layer]; for (let i = 0; l && i < l.length; i++) f(l.feature(i)); };
  const at = ([lng, lat]) => [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
  const roads = []; const shops = [];
  each('transportation_name', (f) => {
    const p = f.properties;
    const number = p.ref ? ({ 'us-interstate': 'I-', 'us-highway': 'US ' }[p.network] || '') + p.ref : '';
    const name = number || p['name:latin'] || p.name;
    if (!name || p.class === 'path' || p.class === 'rail') return;
    const g = f.toGeoJSON(x, y, z).geometry;
    for (const line of g.type === 'MultiLineString' ? g.coordinates : g.type === 'LineString' ? [g.coordinates] : []) roads.push([number ? name : nice(name), line.map(at)]);
  });
  each('poi', (f) => {
    const p = f.properties; const name = p['name:latin'] || p.name;
    if (!name || NOT_A_PLACE.has(p.class) || NOT_A_PLACE.has(p.subclass)) return;
    const g = f.toGeoJSON(x, y, z).geometry;
    if (g.type === 'Point') shops.push([String(name).slice(0, 80), ...at(g.coordinates)]);
  });
  return { roads, shops };
}

let sources = null; // off until the server starts them: a test asks nobody
/** { addresses([w, s, e, n]), tile(z, x, y) }, or null for none. */
export const useMaps = (s) => { sources = s; memory.clear(); failed.clear(); };
export const startPlaceNames = () => useMaps({ addresses: askTexas, tile: askTile });

// ---------- blocks ----------

const memory = new Map(); // the blocks used last, read out of the database once
const failed = new Map();
const coming = new Map();
function block(kind, key, ask) {
  const id = `${kind} ${key}`;
  if (memory.has(id)) { const d = memory.get(id); memory.delete(id); memory.set(id, d); return Promise.resolve(d); }
  if (coming.has(id)) return coming.get(id);
  const p = (async () => {
    const row = await db.prepare('SELECT data, at::float8 AS at FROM map_blocks WHERE kind = ? AND block = ?').get(kind, key);
    let data = row ? JSON.parse(row.data) : null;
    if ((!row || row.at < nowSec() - KEEP) && sources && !(failed.get(id) > Date.now() - AGAIN)) {
      try {
        data = await ask();
        await db.prepare('INSERT INTO map_blocks (kind, block, data, at) VALUES (?, ?, ?, ?) ON CONFLICT (kind, block) DO UPDATE SET data = EXCLUDED.data, at = EXCLUDED.at').run(kind, key, JSON.stringify(data), nowSec());
      } catch (e) { failed.set(id, Date.now()); console.error('[map]', e.message); }
    }
    if (data) { memory.set(id, data); if (memory.size > 60) memory.delete(memory.keys().next().value); }
    return data;
  })().finally(() => coming.delete(id));
  coming.set(id, p);
  return p;
}
const addressesAt = ({ lat, lng }) => {
  const [a, b] = [Math.floor(lat / CELL), Math.floor(lng / CELL)];
  return block('address', `${a},${b}`, () => sources.addresses([b * CELL - EDGE, a * CELL - EDGE, (b + 1) * CELL + EDGE, (a + 1) * CELL + EDGE]));
};
const tileAt = ({ lat, lng }) => {
  const n = 2 ** ZOOM;
  const [x, y] = [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)];
  return block('road', `${x},${y}`, async () => readTile(await sources.tile(ZOOM, x, y), ZOOM, x, y));
};

// ---------- the nearest ----------

/** Meters east and north of a place. */
const flat = (from) => { const k = 111_320 * Math.cos((from.lat * Math.PI) / 180); return ([lng, lat]) => [(lng - from.lng) * k, (lat - from.lat) * 110_950]; };
function nearest(p, list, where, most) {
  const to = flat(p); let best = null; let d = most;
  for (const it of list) { const [x, y] = to(where(it)); const m = Math.hypot(x, y); if (m <= d) { d = m; best = it; } }
  return best;
}
function road(p, roads, most) {
  const to = flat(p); let best = null; let d = most;
  for (const [name, line] of roads) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [to(line[i - 1]), to(line[i])];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy || 1)));
      const m = Math.hypot(a[0] + t * dx, a[1] + t * dy);
      if (m < d) { d = m; best = name; }
    }
  }
  return best;
}

const late = (ms) => new Promise((ok) => { setTimeout(ok, ms, undefined).unref?.(); });
/**
 * What is at a place: { address: '625 N Main St', city: 'Beaumont', shop: 'Main Hardware', road: 'US 69' }, each null when there is none.
 * It waits `patience` for a block that is not here yet; after that it goes without, and the next look has it.
 */
export async function nameAt(p, patience = 2500) {
  const [list, tile] = await Promise.all([addressesAt(p), tileAt(p)].map((x) => Promise.race([x.catch(() => null), late(patience)])));
  const a = list && nearest(p, list, (x) => x, 70);
  const town = a || (list && nearest(p, list, (x) => x, 2500)); // no house near: still the town
  const s = tile && nearest(p, tile.shops, ([, lng, lat]) => [lng, lat], 60);
  return { address: a?.[2] || null, city: town?.[3] || null, shop: s?.[0] || null, road: (tile && road(p, tile.roads, 40)) || null };
}
