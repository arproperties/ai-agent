import { Router } from 'express';
import { db, tx } from './db.js';
import { bad, isDate, todayHere } from './leasing.js';
import { region } from './leasingRegion.js';
import { CREW_JOBS, myLimit, sees } from './buildingAccess.js';
import { nameAt, startPlaceNames } from './placeNames.js';
import { PRACTICE } from './config.js';

// Where the staff are while they work: live, where they moved, how long they stayed at each place, and whether they were
// at the property while they did a job there. It is staff only: a tenant is never asked and has nothing here.
//
// The admin decides whether it is on (lease_settings, key 'whereabouts'). While it is, everybody on the staff but the
// admins has to have their location on to use the app (client/src/lib/whereabouts.js), and the app tells them what is
// kept and who sees it. The phone asks them itself, once. A web page is only told where it is while it is open: with the
// page closed or the phone locked nothing comes in, and that time is shown as not seen, never as something else. The
// installed app (phone/, server/phoneApp.js) goes on when it is closed. What it says then is kept only in working hours,
// which the admin sets, or while they have started a job: nobody is followed home.
//
// The phone's motion sensors say whether it is moving (somebody walking about with it) or lying still: seconds of each are
// kept with the place. A phone left on a table is still while its owner works, so it is a hint, and is shown as the phone's.
//
// staff_locations is where each is now. staff_points is where they were: one row for as long as they stay put (`at` to
// `until`), kept for KEEP_DAYS. prop_spots says where a property is, looked up once from its address, or set by hand on
// the map; a named one is a place in it, like its office.
//
// Who sees whom: an admin everybody; the property manager the cleaner and maintenance of their property; somebody in the
// office who works with every property, the people who work with some. The cleaner and maintenance see nobody.

await db.exec(`
  CREATE TABLE IF NOT EXISTS staff_locations (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state TEXT NOT NULL, -- on; off: they or their phone said no; lost: allowed, but nothing comes; none: the device has no location
    lat DOUBLE PRECISION, lng DOUBLE PRECISION, accuracy INTEGER, at BIGINT,
    said_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_points (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, accuracy INTEGER NOT NULL,
    at BIGINT NOT NULL, until BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS staff_points_when ON staff_points (user_id, at);
  CREATE TABLE IF NOT EXISTS prop_spots (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES prop_buildings(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '', -- empty: the property itself
    lat DOUBLE PRECISION, lng DOUBLE PRECISION, radius INTEGER NOT NULL DEFAULT 200, -- meters
    how TEXT NOT NULL, -- map: set by hand; address: looked up; none: the address was not found
    looked_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS prop_spots_one ON prop_spots (building_id, lower(name));
  ALTER TABLE staff_points ADD COLUMN IF NOT EXISTS moved INTEGER NOT NULL DEFAULT 0; -- seconds the phone was moving
  ALTER TABLE staff_points ADD COLUMN IF NOT EXISTS felt INTEGER NOT NULL DEFAULT 0; -- seconds its motion was read at all
  ALTER TABLE staff_locations ADD COLUMN IF NOT EXISTS moved_at BIGINT; -- when it last moved; empty: it does not say
  ALTER TABLE staff_locations ADD COLUMN IF NOT EXISTS felt_at BIGINT; -- when its motion was last read: the closed app does not read it
  ALTER TABLE staff_locations ADD COLUMN IF NOT EXISTS speed REAL; -- meters a second, now; only the last one is kept
  ALTER TABLE staff_locations ADD COLUMN IF NOT EXISTS heading REAL; -- degrees from north
`);

const nowSec = () => Math.floor(Date.now() / 1000);
export const KEEP_DAYS = 30;
export const GAP = 5 * 60; // longer than this without a word: the app was closed
const FEELS = 3 * 60; // no motion read for this long: nobody knows whether the phone moved
const NEAR = 80; // meters: still the same place
const STAY = 3 * 60; // shorter than this somewhere is passing by
const ROUGH = 300; // meters: too rough to say where somebody was
const FAST = 70; // meters a second: nobody drives faster, so a reading that says so is wrong
const DRIVES = 4; // meters a second: faster than anybody walks
const WALKS = 0.7; // and slower than this nobody walks

/** Meters between two places. */
export function meters(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const miles = (m) => Math.round((m / 1609.344) * 10) / 10;

// ---------- the switch, and what a phone says ----------

const USUAL = { on: true, from: 8, to: 17 }; // hours of the day, where the properties are; from = to: all day and night
export async function rules() {
  const row = await db.prepare("SELECT value FROM lease_settings WHERE key = 'whereabouts'").get();
  return { ...USUAL, ...(row ? JSON.parse(row.value) : {}) };
}
export const whereaboutsOn = async () => !!(await rules()).on;
/** The admin turns it on or off, or sets the working hours. What is not said stays as it was. */
async function setRules(body = {}) {
  const next = await rules();
  if ('on' in body) next.on = !!body.on;
  for (const k of ['from', 'to']) {
    if (!(k in body)) continue;
    if (!Number.isInteger(body[k]) || body[k] < 0 || body[k] > 23) throw bad('Choose an hour.');
    next[k] = body[k];
  }
  await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('whereabouts', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run(JSON.stringify(next));
  return next;
}
const ON_A_JOB = 6 * 3600; // a job left open longer than this was forgotten, not worked on
/** Whether what a closed app says is kept now: in working hours, or while a job they started is not done. */
export async function onDuty(userId, now = nowSec()) {
  const { from, to } = await rules();
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: region().timezone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(now * 1000)));
  if (from === to || (from < to ? hour >= from && hour < to : hour >= from || hour < to)) return true;
  return !!(await db.prepare(`SELECT 1 FROM lease_work_orders w JOIN lease_work_order_events e ON e.work_order_id = w.id
    WHERE w.assigned_user_id = ? AND w.status = 'in_progress' AND e.detail LIKE '%→ In progress%' AND e.created_at > ? LIMIT 1`).get(userId, now - ON_A_JOB));
}
/**
 * Whether this person has to share where they are: everybody on the staff but the admins, while it is on. In the practice copy
 * (server/practice.js) the admin too: an app store looks at how the app asks for it, and finds itself on the map.
 */
export const mustShare = async (user) => (PRACTICE || user.role !== 'master') && whereaboutsOn();

// A guess next to a place that is known well.
const isVague = (last, p) => p.accuracy > 40 && p.accuracy > last.accuracy * 2;

/**
 * What a new place says next to the one before, `gone` seconds earlier. A phone indoors often has no satellites and guesses
 * from the cell towers, a hundred meters off: that is not somebody moving.
 * 'same': still there. 'moved': somewhere else. 'rough': too vague to say, the better place before stands. 'wrong': it cannot be.
 * With a good signal twelve meters are a move, the next building; and less when the phone itself says that it is walking.
 */
export function reads(last, p, gone) {
  const d = meters(last, p);
  const vague = isVague(last, p);
  const walks = p.speed > WALKS && p.accuracy <= 15 && d > 6;
  const still = Math.max(Math.min(25, Math.max(12, 1.6 * Math.hypot(p.accuracy, last.accuracy))), Math.min(60, p.accuracy, last.accuracy));
  if (!walks && d <= (vague && p.accuracy <= 150 ? p.accuracy + last.accuracy : still)) return 'same';
  if (vague && p.accuracy > 100 && gone <= 120) return 'rough';
  return d - p.accuracy - last.accuracy > FAST * Math.max(gone, 5) ? 'wrong' : 'moved';
}

/**
 * Another reading from the same place: the two together say it better than either, each counting for as much as it is exact.
 * The place before counts for a little less with every second, so a slow step aside is followed too. It never claims to be
 * much more exact than the phone's own best word.
 */
export function together(last, p, gone) {
  if (isVague(last, p)) return { lat: last.lat, lng: last.lng, accuracy: last.accuracy };
  const [a, b] = [last.accuracy ** 2 + 0.05 * Math.min(gone, 3600) + 1, p.accuracy ** 2 + 1];
  const k = a / (a + b);
  return { lat: last.lat + k * (p.lat - last.lat), lng: last.lng + k * (p.lng - last.lng), accuracy: Math.round(Math.min(last.accuracy, Math.max(3, Math.sqrt((a * b) / (a + b)), 0.6 * p.accuracy))) };
}

/** How often the phone is to say where it is, in seconds: it is told with each answer (phone/), and saves its battery when nothing happens. */
let looked = 0; // when somebody last had the map open
export const every = (moving) => (Date.now() - looked < 60_000 ? (moving ? 3 : 5) : moving ? 5 : 30);

/** What a phone says: where it is, or that it cannot or may not say. */
export async function hear(userId, body = {}, now = nowSec()) {
  if (body.state) {
    if (!['off', 'lost', 'none'].includes(body.state)) throw bad('Not a state.');
    // Where they were last stays: only what is so now changes.
    await db.prepare('INSERT INTO staff_locations (user_id, state, said_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state, said_at = EXCLUDED.said_at').run(userId, body.state, now);
    return { ok: true };
  }
  const [lat, lng, acc] = [body.lat, body.lng, body.accuracy].map((v) => (typeof v === 'number' ? v : NaN));
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || !(acc >= 0)) throw bad('That is not a place.');
  const p = { lat, lng, accuracy: Math.min(Math.round(acc), 100000) };
  const felt = Math.max(0, Math.min(180, Math.round(Number(body.felt) || 0)));
  const moved = Math.max(0, Math.min(felt, Math.round(Number(body.moved) || 0)));
  const num = (v, most) => (typeof v === 'number' && v >= 0 && v <= most ? v : null);
  let speed = num(body.speed, FAST); const heading = num(body.heading, 360);
  let moving = false;
  await tx(async () => {
    const last = await db.prepare('SELECT id, lat, lng, accuracy, until::float8 AS until FROM staff_points WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(userId);
    const gone = last ? Math.max(0, now - last.until) : Infinity;
    const says = gone <= GAP ? reads(last, { ...p, speed }, gone) : 'moved';
    moving = says === 'moved' && gone <= GAP;
    if (speed === null && moving && gone > 0 && gone <= 90) speed = Math.min(FAST, meters(last, p) / gone);
    if (says !== 'moved') {
      if (says !== 'same' || !(speed > DRIVES)) speed = 0;
      Object.assign(p, says === 'same' ? together(last, p, gone) : { lat: last.lat, lng: last.lng, accuracy: last.accuracy });
    }
    await db.prepare(`INSERT INTO staff_locations (user_id, state, lat, lng, accuracy, at, said_at, moved_at, felt_at, speed, heading) VALUES (?, 'on', ?, ?, ?, ?, ?, ?::bigint, ?::bigint, ?::real, ?::real)
      ON CONFLICT (user_id) DO UPDATE SET state = 'on', lat = EXCLUDED.lat, lng = EXCLUDED.lng, accuracy = EXCLUDED.accuracy, at = EXCLUDED.at, said_at = EXCLUDED.said_at, speed = EXCLUDED.speed, heading = EXCLUDED.heading, felt_at = coalesce(EXCLUDED.felt_at, staff_locations.felt_at),
        moved_at = CASE WHEN ?::boolean OR (EXCLUDED.felt_at IS NOT NULL AND coalesce(staff_locations.felt_at, 0) < EXCLUDED.at - ${FEELS}) THEN EXCLUDED.at ELSE coalesce(staff_locations.moved_at, EXCLUDED.moved_at) END`).run(userId, p.lat, p.lng, p.accuracy, now, now, felt ? now : null, felt ? now : null, speed > 1 ? speed : 0, speed > 1 ? heading : null, moving || moved >= 3);
    // Too vague, or impossible: it is not written down, so that when it turns out to be so after all the next one is believed.
    if (p.accuracy > ROUGH || says === 'rough' || says === 'wrong') return;
    // Still there: the same row goes on.
    if (says === 'same') {
      await db.prepare('UPDATE staff_points SET until = ?, lat = ?, lng = ?, accuracy = ?, moved = moved + ?, felt = felt + ? WHERE id = ?').run(Math.max(now, last.until), p.lat, p.lng, p.accuracy, moved, felt, last.id);
    } else await db.prepare('INSERT INTO staff_points (user_id, lat, lng, accuracy, at, until, moved, felt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(userId, p.lat, p.lng, p.accuracy, now, now, moved, felt);
  });
  return { ok: true, moving: moving || speed > 1 };
}

// ---------- what it comes to ----------

/** The place these are at: the smallest that has them, so the office before the property it is in. */
export function spotOf(p, spots) {
  return spots.filter((s) => meters(p, s) <= s.radius + Math.min(p.accuracy || 0, s.radius / 2, 60)).sort((a, b) => a.radius - b.radius || meters(p, a) - meters(p, b))[0] || null;
}

/**
 * Points in order, as stays and the ways between: [{ kind: 'stay', spot, lat, lng, from, to, unseen }, { kind: 'move', from,
 * to, miles, unseen }]. `unseen`: the seconds of it with the app closed. Somewhere for less than three minutes is on the way.
 */
export function story(points, spots = []) {
  const stops = [];
  points.forEach((p, i) => {
    const spot = spotOf(p, spots);
    const last = stops.at(-1);
    const gap = i ? Math.max(0, p.at - points[i - 1].until) : 0;
    if (last && (last.spot?.id ?? 0) === (spot?.id ?? 0) && (spot || meters(last, p) <= NEAR)) {
      if (p.accuracy < last.accuracy) Object.assign(last, { lat: p.lat, lng: p.lng, accuracy: p.accuracy }); // the most exact reading is where it was
      last.to = Math.max(last.to, p.until); last.end = i; last.moved += p.moved || 0; last.felt += p.felt || 0;
      if (gap > GAP) last.unseen += gap;
    } else stops.push({ spot, lat: p.lat, lng: p.lng, accuracy: p.accuracy, from: p.at, to: p.until, unseen: 0, moved: p.moved || 0, felt: p.felt || 0, begin: i, end: i });
  });
  const stays = [];
  for (const [i, s] of stops.entries()) {
    if (s.to - s.from < STAY && i < stops.length - 1) continue;
    const was = stays.at(-1);
    // Out and back within ten minutes, or a reading that jumped: it is one stay.
    if (was && (was.spot?.id ?? 0) === (s.spot?.id ?? 0) && (s.spot || meters(was, s) <= NEAR) && s.from - was.to < 2 * GAP) {
      if (s.from - was.to > GAP) was.unseen += s.from - was.to;
      was.to = s.to; was.end = s.end; was.unseen += s.unseen; was.moved += s.moved; was.felt += s.felt;
    } else stays.push({ ...s });
  }
  const out = [];
  const way = (a, b) => {
    let m = 0; let unseen = 0;
    for (let i = a + 1; i <= b; i++) { m += meters(points[i - 1], points[i]); const gap = points[i].at - points[i - 1].until; if (gap > GAP) unseen += gap; }
    return { miles: miles(m), unseen };
  };
  stays.forEach((s, i) => {
    const was = stays[i - 1];
    if (was) out.push({ kind: 'move', from: was.to, to: s.from, ...way(was.end, s.begin) });
    else if (s.begin > 0) out.push({ kind: 'move', from: points[0].at, to: s.from, ...way(0, s.begin) });
    const { begin, end, ...stay } = s;
    out.push({ kind: 'stay', ...stay });
  });
  return out;
}

/** How long they were at a property: the stays there, all of them or only those of some buildings. */
const atProperty = (parts, ids = null) => parts.filter((x) => x.kind === 'stay' && x.spot && (!ids || ids.includes(x.spot.building_id))).reduce((t, x) => t + (x.to - x.from), 0);

/**
 * Whether they were at the property for a job: where the phone was when they pressed Start, and when they pressed Done.
 * `there`: yes, no, or null when the phone had not said where it was within ten minutes of either, or the property has no spot.
 */
export function wasThere(job, points, spots) {
  const its = spots.filter((s) => s.building_ids.includes(job.building_id)); // the property, or its office elsewhere: a phone is not exact enough to say which room
  const look = (t) => {
    if (!t || !its.length) return null;
    const p = points.map((x) => ({ x, off: t < x.at ? x.at - t : t > x.until ? t - x.until : 0 })).filter((o) => o.off <= 2 * GAP).sort((a, b) => a.off - b.off)[0]?.x;
    if (!p) return null;
    const away = Math.min(...its.map((s) => Math.max(0, meters(p, s) - s.radius - Math.min(p.accuracy || 0, 60))));
    return { there: away === 0, miles: miles(Math.min(...its.map((s) => meters(p, s)))) };
  };
  const [start, end] = [look(job.started_at), look(job.finished_at)];
  const known = [start, end].filter(Boolean);
  return { start, end, there: known.length ? known.every((k) => k.there) : null };
}

// ---------- who sees whom ----------

const office = () => { if (myLimit()?.crew) throw bad('Not allowed', 403); };
async function watched(viewer) {
  const mine = myLimit();
  const rows = await db.prepare(`SELECT u.id, u.name, u.role, u.job, l.building_ids, u.last_seen_at::float8 AS seen_at, s.state, s.lat, s.lng, s.accuracy, s.at::float8 AS at, s.said_at::float8 AS said_at, CASE WHEN s.felt_at >= s.at - ${FEELS} THEN s.moved_at END::float8 AS moved_at, s.speed, s.heading,
      (SELECT json_build_object('kind', f.kind, 'at', f.last_at) FROM staff_phones f WHERE f.user_id = u.id AND f.last_at > extract(epoch from now()) - 7 * 86400 ORDER BY f.last_at DESC LIMIT 1) AS app,
      (SELECT array_agg(DISTINCT coalesce(pl.name, b.name)) FROM prop_buildings b LEFT JOIN prop_places pl ON pl.id = b.place_id WHERE b.id = ANY(l.building_ids)) AS properties
    FROM users u LEFT JOIN building_limits l ON l.user_id = u.id LEFT JOIN staff_locations s ON s.user_id = u.id
    WHERE NOT u.disabled AND (u.role <> 'master' OR ?) ORDER BY u.job NULLS LAST, lower(u.name), u.id`).all(PRACTICE);
  return rows.filter((p) => (viewer.role === 'master' ? true
    : mine ? CREW_JOBS.includes(p.job) && (!p.building_ids || p.building_ids.some((b) => mine.ids.includes(b)))
      : (!!p.building_ids || CREW_JOBS.includes(p.job)) && p.id !== viewer.id));
}

/** The properties' places on the map, those this person works with. A property of several buildings is one place. */
async function spotsFor(limit = myLimit()) {
  const rows = await db.prepare(`SELECT s.id, s.building_id, s.name, s.lat, s.lng, s.radius, s.how, coalesce(pl.name, b.name) AS property, b.place_id FROM prop_spots s
    JOIN prop_buildings b ON b.id = s.building_id LEFT JOIN prop_places pl ON pl.id = b.place_id WHERE s.lat IS NOT NULL ORDER BY s.id`).all();
  const all = await db.prepare('SELECT id, place_id FROM prop_buildings').all();
  return rows.filter((s) => sees(limit, s.building_id)).map(({ place_id, ...s }) => ({ ...s, building_ids: place_id ? all.filter((b) => b.place_id === place_id).map((b) => b.id) : [s.building_id] }));
}

/** The properties this person can put on the map, one line each. */
async function propertiesOf(limit = myLimit()) {
  const rows = await db.prepare(`SELECT min(b.id) AS building_id, coalesce(pl.name, b.name) AS name FROM prop_buildings b LEFT JOIN prop_places pl ON pl.id = b.place_id${limit ? ' WHERE b.id = ANY(?::int[])' : ''} GROUP BY 2 ORDER BY 2`).all(...(limit ? [limit.ids] : []));
  return rows;
}

const bounds = async (day) => {
  const r = await db.prepare('SELECT extract(epoch FROM ?::date::timestamp AT TIME ZONE ?)::float8 AS a, extract(epoch FROM (?::date + 1)::timestamp AT TIME ZONE ?)::float8 AS b').get(day, region().timezone, day, region().timezone);
  return [r.a, r.b];
};
const pointsOf = (ids, from, to) => db.prepare(`SELECT user_id, lat, lng, accuracy, moved, felt, greatest(at, ?::bigint)::float8 AS at, least(until, ?::bigint)::float8 AS until FROM staff_points
  WHERE user_id = ANY(?::int[]) AND at < ?::bigint AND until >= ?::bigint ORDER BY at, id`).all(from, to, ids, to, from);
/** The jobs each started or finished between two times, with when. */
const jobsOf = (ids, from, to) => db.prepare(`SELECT * FROM (SELECT e.user_id, w.id, w.category, u.unit_no, w.area, coalesce(u.building_id, w.building_id) AS building_id,
      max(e.created_at) FILTER (WHERE e.detail LIKE '%→ In progress%')::float8 AS started_at, max(e.created_at) FILTER (WHERE e.detail LIKE '%→ Done%')::float8 AS finished_at
    FROM lease_work_order_events e JOIN lease_work_orders w ON w.id = e.work_order_id LEFT JOIN prop_units u ON u.id = w.unit_id
    WHERE e.kind IN ('status', 'reopened') AND e.user_id = ANY(?::int[]) AND e.created_at >= ? AND e.created_at < ? GROUP BY e.user_id, w.id, u.unit_no, u.building_id) j
  WHERE started_at IS NOT NULL OR finished_at IS NOT NULL ORDER BY coalesce(started_at, finished_at)`).all(ids, from, to);
const nameOf = (x) => (x.spot ? { place: x.spot.name || x.spot.property, property: x.spot.property, at_property: true } : { place: null, at_property: false });
const tell = (x) => (x.kind === 'move' ? x : { kind: 'stay', lat: x.lat, lng: x.lng, accuracy: x.accuracy, from: x.from, to: x.to, unseen: x.unseen, moved: x.moved, felt: x.felt, ...nameOf(x) });

const isLive = (p, now) => p.state === 'on' && !!p.at && now - p.at <= GAP;
/** The address of a place that is not one of ours, or the road somebody is driving on. */
const called = async (p, patience) => { const { address, city, shop, road } = await nameAt(p, patience); return { address, city, shop, road }; };

/** Only where everybody is at this moment: what an open map asks for every few seconds. */
export async function whereLive(viewer, now = nowSec()) {
  office();
  looked = Date.now();
  return { now, people: await Promise.all((await watched(viewer)).filter((p) => p.lat !== null).map(async ({ id, state, lat, lng, accuracy, at, speed, heading, moved_at, ...p }) => {
    const live = isLive({ state, at }, now);
    return { id, state, lat, lng, accuracy, at, moved_at, live, speed: live ? speed || 0 : 0, heading, road: live && speed > DRIVES ? (await called({ lat, lng }, 800)).road : null };
  })) };
}

/** Everybody this person may see: where they are now and since when, and what today came to. */
export async function whereBoard(viewer, now = nowSec()) {
  office();
  const [who, spots, { on, from, to }, properties] = [await watched(viewer), await spotsFor(), await rules(), await propertiesOf()];
  const ids = who.map((p) => p.id);
  const [a, b] = await bounds(todayHere());
  const [points, jobs] = ids.length ? [await pointsOf(ids, Math.min(a, now - 86400), b), await jobsOf(ids, a, b)] : [[], []];
  if (viewer.role === 'master' || !myLimit()) findSpots().catch((e) => console.error('[whereabouts]', e.message));
  return {
    now, on, hours: [from, to], may_switch: viewer.role === 'master', properties, spots: spots.map(({ building_ids, ...s }) => s),
    people: await Promise.all(who.map(async ({ building_ids, ...p }) => {
      const mine = points.filter((x) => x.user_id === p.id);
      const today = story(mine.filter((x) => x.until >= a), spots);
      const last = story(mine, spots).at(-1);
      const did = jobs.filter((j) => j.user_id === p.id).map((j) => wasThere(j, mine, spots));
      const live = isLive(p, now);
      // Somewhere for a minute is on the way only when they were seen coming: after a silence nobody knows how long they have been there.
      const before = last && mine.filter((x) => x.at < last.from).at(-1);
      const came = !!before && last.from - before.until <= GAP;
      const here = last && last.kind === 'stay' ? { ...tell(last), moving: live && (p.speed > DRIVES || (last.to - last.from < STAY && came)) } : null;
      if (here && !here.at_property) Object.assign(here, await called(here, 1500));
      return { ...p, properties: p.properties || [], live, speed: live ? p.speed || 0 : 0, here,
        today: { from: a, at_property: atProperty(today), seen: mine.filter((x) => x.until >= a).reduce((t, x) => t + (x.until - Math.max(x.at, a)), 0), places: today.filter((x) => x.kind === 'stay').length,
          moved: mine.filter((x) => x.until >= a).reduce((t, x) => t + x.moved, 0), felt: mine.filter((x) => x.until >= a).reduce((t, x) => t + x.felt, 0),
          strip: today.map((x) => ({ from: x.from, to: x.to, unseen: x.unseen, what: x.kind === 'move' ? 'move' : x.spot ? 'property' : 'else' })),
          jobs: did.length, there: did.filter((d) => d.there === true).length, not_there: did.filter((d) => d.there === false).length } };
    })),
  };
}

/** The points to draw a line along: a vague one is left out where there is a better one within three minutes of it. */
const clean = (points) => points.filter((p, i) => p.accuracy <= 60 || ![points[i - 1], points[i + 1]].some((o) => o && o.accuracy <= 60 && Math.min(Math.abs(o.at - p.until), Math.abs(p.at - o.until)) <= 180));

/** One person's day: the line they moved along, each stay and way, and each job with whether they were at the property. */
export async function whereDay(viewer, id, day = todayHere()) {
  office();
  if (!isDate(day)) throw bad('That is not a day.');
  const p = (await watched(viewer)).find((x) => x.id === Number(id));
  if (!p) throw bad('Not found', 404);
  const [a, b] = await bounds(day);
  const [points, jobs, spots] = [await pointsOf([p.id], a, b), await jobsOf([p.id], a, b), await spotsFor()];
  const parts = story(points, spots);
  // Somebody driving right now has not stopped where they are this second.
  const [end, now] = [parts.at(-1), nowSec()];
  if (parts.length > 1 && end.kind === 'stay' && end.to - end.from < STAY && isLive(p, now) && p.speed > DRIVES && now - end.to <= GAP) parts.pop();
  const told = await Promise.all(parts.map(async (x) => { const t = tell(x); return t.kind === 'stay' && !t.at_property ? { ...t, ...(await called(t, 3000)) } : t; }));
  return { id: p.id, name: p.name, day, from: a, to: b, points: clean(points).map(({ user_id, moved, felt, ...x }) => x), parts: told, at_property: atProperty(parts),
    jobs: jobs.filter((j) => sees(myLimit(), j.building_id)).map(({ user_id, building_id, ...j }) => ({ ...j, ...wasThere({ ...j, building_id }, points, spots) })) };
}

/** For a list of finished jobs: whether the one who did each was at the property for it. { id: { there, start, end } } */
export async function placed(jobs) {
  const its = jobs.filter((w) => w.assigned_user_id && (w.started_at || w.finished_at));
  if (!its.length) return new Map();
  const times = its.flatMap((w) => [w.started_at, w.finished_at]).filter(Boolean);
  const [points, spots] = [await pointsOf([...new Set(its.map((w) => w.assigned_user_id))], Math.min(...times) - 3600, Math.max(...times) + 3600), await spotsFor()];
  return new Map(its.map((w) => [w.id, wasThere(w, points.filter((p) => p.user_id === w.assigned_user_id), spots)]));
}

/** Where a property is, or a place in it, set by hand on the map. */
export async function setSpot({ building_id, name = '', lat, lng, radius } = {}) {
  office();
  const b = await db.prepare('SELECT id, place_id FROM prop_buildings WHERE id = ?').get(Number(building_id) || 0);
  if (!b || !sees(myLimit(), b.id)) throw bad('Choose the property.');
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || typeof lat !== 'number' || typeof lng !== 'number') throw bad('That is not a place.');
  const named = String(name || '').trim().slice(0, 60);
  const size = Number.isInteger(radius) ? Math.max(15, Math.min(1000, radius)) : named ? 30 : 200;
  await db.prepare(`INSERT INTO prop_spots (building_id, name, lat, lng, radius, how, looked_at) VALUES (?, ?, ?, ?, ?, 'map', ?)
    ON CONFLICT (building_id, lower(name)) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, radius = EXCLUDED.radius, how = 'map', looked_at = EXCLUDED.looked_at`).run(b.id, named, lat, lng, size, nowSec());
  return { ok: true };
}

// ---------- where the properties are, and what is too old to keep ----------

/** The place of a street address, from the US Census Bureau's free address lookup. Null when it does not know it. */
async function askCensus(address) {
  const r = await fetch(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'json' })}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`The address lookup answered ${r.status}.`);
  const c = (await r.json()).result?.addressMatches?.[0]?.coordinates;
  return c ? { lat: c.y, lng: c.x } : null;
}
let lookup = null; // off until the server starts it: a test asks nobody
/** For the tests: who knows where an address is. */
export const useLookup = (fn) => { lookup = fn; };
let looking = null;
/** Look up each property that has no place on the map yet, once; an address nobody knew is tried again after a week, or when it changes. */
export function findSpots(now = nowSec()) {
  if (!lookup) return Promise.resolve();
  looking ??= (async () => {
    const rows = await db.prepare(`SELECT DISTINCT ON (coalesce(-b.place_id, b.id)) b.id, coalesce(nullif(trim(p.address), ''), b.address) AS address, coalesce(nullif(trim(p.city), ''), b.city) AS city, coalesce(nullif(trim(p.state), ''), b.emirate, 'TX') AS state, coalesce(nullif(trim(p.zip), ''), b.zip) AS zip
      FROM prop_buildings b LEFT JOIN prop_places p ON p.id = b.place_id
      WHERE NOT EXISTS (SELECT 1 FROM prop_spots s JOIN prop_buildings o ON o.id = s.building_id WHERE s.name = '' AND (o.id = b.id OR o.place_id = b.place_id) AND (s.lat IS NOT NULL OR s.looked_at > ?)) ORDER BY coalesce(-b.place_id, b.id), b.id LIMIT 20`).all(now - 7 * 86400);
    for (const b of rows) {
      const line = [b.address, b.city, [b.state, b.zip].filter(Boolean).join(' ')].filter((x) => String(x || '').trim()).join(', ');
      if (!String(b.address || '').trim() || !(b.city || b.zip)) continue;
      const at = await lookup(line); // away: tried again the next time somebody looks
      await db.prepare(`INSERT INTO prop_spots (building_id, name, lat, lng, radius, how, looked_at) VALUES (?, '', ?, ?, 300, ?, ?)
        ON CONFLICT (building_id, lower(name)) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, radius = 300, how = EXCLUDED.how, looked_at = EXCLUDED.looked_at WHERE prop_spots.how <> 'map'`).run(b.id, at?.lat ?? null, at?.lng ?? null, at ? 'address' : 'none', now);
    }
  })().finally(() => { looking = null; });
  return looking;
}
/** What is too old goes: where they were, and the last place of somebody not heard since. */
export async function forget(now = nowSec()) {
  const old = now - KEEP_DAYS * 86400;
  await db.prepare('DELETE FROM staff_points WHERE until < ?').run(old);
  await db.prepare('DELETE FROM staff_locations WHERE said_at < ?').run(old);
  await db.prepare('UPDATE staff_locations SET lat = NULL, lng = NULL, accuracy = NULL, at = NULL, moved_at = NULL WHERE at < ?').run(old); // their phone goes on saying no
}
export function startWhereabouts() {
  lookup = askCensus;
  startPlaceNames();
  const daily = () => { forget().catch((e) => console.error('[whereabouts]', e.message)); findSpots().catch((e) => console.error('[whereabouts]', e.message)); };
  setTimeout(daily, 30_000).unref();
  setInterval(daily, 24 * 3600_000).unref();
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const heard = async (req) => { const r = await hear(req.user.id, req.body); return { ...r, every: every(r.moving) }; };
export const myLocationRoutes = Router(); // under /api/my-location: a person's own phone, whatever modules they have
myLocationRoutes.get('/', wrap(async (req, res) => { const { from, to } = await rules(); res.json({ must: await mustShare(req.user), hours: [from, to] }); }));
myLocationRoutes.put('/', wrap(async (req, res) => res.json(await mustShare(req.user) ? await heard(req) : { ok: true, off: true }))); // switched off: nothing is kept

export const whereRoutes = Router(); // under /api/leasing
whereRoutes.get('/crew/where', wrap(async (req, res) => res.json(await whereBoard(req.user))));
whereRoutes.get('/crew/where/live', wrap(async (req, res) => res.json(await whereLive(req.user))));
whereRoutes.get('/crew/where/:id', wrap(async (req, res) => res.json(await whereDay(req.user, req.params.id, req.query.day || undefined))));
whereRoutes.post('/crew/where/spot', wrap(async (req, res) => res.json(await setSpot(req.body))));
whereRoutes.post('/crew/where/switch', wrap(async (req, res) => { if (req.user.role !== 'master') throw bad('Not allowed', 403); res.json(await setRules(req.body)); }));
