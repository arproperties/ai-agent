import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { db, tx } from './db.js';
import { encrypt, decrypt } from './secrets.js';
import { todayHere } from './leasingRegion.js';
import { myLimit, onlyMine } from './buildingAccess.js';
import { usDate } from './usFormat.js';

// Stays booked on Airbnb, Vrbo, Booking.com and the like, on the calendar by themselves. Each of those sites gives
// every listing a calendar link (an .ics file); it is kept here once for a unit, and read every twenty minutes. A new
// booking appears, a changed one moves, and one that is no longer in the link is marked cancelled. Nothing is ever
// sent to those sites. The links are private (whoever has one sees the bookings), so they are kept encrypted and are
// never shown again. A stay booked any other way is written in by hand.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const SITES = ['Airbnb', 'Vrbo', 'Booking.com', 'Other'];
/** SQL: whether a unit is let by the night now (server/airbnb.js). `unit` is the unit's column. */
export const AIRBNB = (unit) => `EXISTS (SELECT 1 FROM airbnb_units au WHERE au.unit_id = ${unit} AND au.off_on IS NULL)`;

/** Which site a link is from, by its address. */
export function siteOf(url) {
  const host = new URL(url).hostname.toLowerCase();
  if (/(^|\.)airbnb\.(com|[a-z]{2,3}|com?\.[a-z]{2})$/.test(host)) return 'Airbnb';
  if (/(^|\.)(vrbo|homeaway|abritel|stayz)\.(com|[a-z]{2,3}|com?\.[a-z]{2})$/.test(host)) return 'Vrbo';
  if (/(^|\.)booking\.com$/.test(host)) return 'Booking.com';
  return 'Other';
}

// The same guest again: a stay made longer can come as a booking of its own, that begins the day the first one ends. Told by
// the last digits of their phone when both have them, else by their name; when neither says, they are two guests.
const sameWord = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
export const sameGuest = (a, b) => (a.phone4 && b.phone4 ? a.phone4 === b.phone4 : !!(a.guest && b.guest) && sameWord(a.guest, b.guest));
/** SQL: the guest of stay `s` stays on after it, by another booking. */
export const STAYS_ON = (s) => `EXISTS (SELECT 1 FROM stays n WHERE n.unit_id = ${s}.unit_id AND n.id <> ${s}.id AND n.gone_at IS NULL AND NOT n.blocked
  AND n.start_date > ${s}.start_date AND n.start_date <= ${s}.end_date AND n.end_date > ${s}.end_date
  AND CASE WHEN n.phone4 IS NOT NULL AND ${s}.phone4 IS NOT NULL THEN n.phone4 = ${s}.phone4 ELSE lower(trim(n.guest)) = lower(trim(${s}.guest)) END)`;

// ---------- reading a link ----------

const inside = (ip) => {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  if (isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  return !/^[23]/.test(v); // only public IPv6 addresses begin with 2 or 3
};
/** A web address out on the internet, and nothing of this server or its network. */
async function outside(url) {
  let u;
  try { u = new URL(url); } catch { throw bad('That is not a link. Copy the whole calendar link, starting with https.'); }
  if (u.protocol === 'webcal:') u = new URL(String(url).replace(/^webcal:/i, 'https:'));
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) throw bad('The link must start with https.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw bad('That link does not open. Copy it again.'); });
  if (!found.length || found.some((f) => inside(f.address))) throw bad('That link cannot be used.');
  return u.href;
}

const MOST = 3 * 1024 * 1024;
let get = async (url) => {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    at = await outside(at);
    const r = await fetch(at, { redirect: 'manual', signal: AbortSignal.timeout(20_000), headers: { accept: 'text/calendar, text/plain, */*', 'user-agent': 'Mozilla/5.0 (calendar reader)' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { at = new URL(r.headers.get('location'), at).href; continue; }
    if (!r.ok) throw bad(r.status === 404 || r.status === 410 ? 'The site says this link no longer exists. Copy a new one.' : `The site answered with an error (${r.status}).`);
    let size = 0;
    const parts = [];
    for await (const chunk of r.body) { size += chunk.length; if (size > MOST) throw bad('That link is too big to be a calendar.'); parts.push(chunk); }
    return Buffer.concat(parts).toString('utf8');
  }
  throw bad('That link keeps sending us somewhere else.');
};
/** For the tests: what a link gives. */
export const useGet = (fn) => { const was = get; get = fn || was; return () => { get = was; }; };

const unescape = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
function dayIn(value, line) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value.trim());
  if (!m) return null;
  if (m[7] === 'Z' && !/VALUE=DATE(;|:|$)/.test(line)) return todayHere(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])));
  return `${m[1]}-${m[2]}-${m[3]}`;
}
/** The events of a calendar file: { uid, start, end, guest, code, phone4, blocked }. `end` is the day they leave. */
export function parseIcs(file, site = 'Other') {
  if (!/BEGIN:VCALENDAR/i.test(file)) throw bad('That link does not give a calendar. Copy the calendar (iCal) link, not the page’s address.');
  const out = [];
  for (const block of file.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split(/^BEGIN:VEVENT$/im).slice(1)) {
    const f = {};
    for (const line of block.split(/^END:VEVENT$/im)[0].split('\n')) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/i.exec(line);
      if (m && !(m[1].toUpperCase() in f)) f[m[1].toUpperCase()] = { value: m[3], how: m[2].toUpperCase() };
    }
    const start = f.DTSTART && dayIn(f.DTSTART.value, f.DTSTART.how);
    if (!start || /^CANCELLED$/i.test(f.STATUS?.value || '')) continue;
    let end = (f.DTEND && dayIn(f.DTEND.value, f.DTEND.how)) || start;
    if (end <= start) end = new Date(Date.parse(`${start}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    const title = unescape(f.SUMMARY?.value || '');
    const more = unescape(f.DESCRIPTION?.value || '');
    const code = /\/details\/([A-Z0-9]{6,14})/i.exec(more)?.[1] || null;
    // Booking.com calls every booking "CLOSED - Not available". On the others those words are nights the owner closed.
    const blocked = !code && site !== 'Booking.com' && /not available|unavailable|\bblocked\b|\bclosed\b/i.test(title);
    const guest = blocked ? null : text(/^(?:reserved|booked|reservation)\s*[-–:]\s*(.+)$/i.exec(title)?.[1] || (site === 'Other' && !/^(reserved|booked|busy)$/i.test(title) ? title : ''), 120);
    out.push({ uid: text(f.UID?.value, 300) || `${start}:${end}:${title}`.slice(0, 300), start, end, guest, code, phone4: /last 4 digits\)?\s*:?\s*(\d{4})/i.exec(more)?.[1] || null, blocked });
  }
  return out;
}

// ---------- the links ----------

const LINK = `SELECT l.id, l.unit_id, u.unit_no, b.id AS building_id, b.name AS building, l.site, l.last_run_at, l.last_ok_at, l.last_error, l.created_at,
    (SELECT count(*)::int FROM stays s WHERE s.link_id = l.id AND s.gone_at IS NULL AND NOT s.blocked AND s.end_date >= ?::date) AS coming
  FROM stay_links l JOIN prop_units u ON u.id = l.unit_id JOIN prop_buildings b ON b.id = u.building_id`;
export async function listLinks(today = todayHere()) {
  const mine = onlyMine('b.id');
  return db.prepare(`${LINK}${mine ? ` WHERE ${mine.sql}` : ''} ORDER BY b.name, u.unit_no, l.site`).all(today, ...(mine?.args || []));
}

/** Read one link and put what it says on the calendar. The first reading tells nobody. */
export async function syncLink(id, today = todayHere()) {
  const l = await db.prepare('SELECT l.*, u.unit_no, u.building_id FROM stay_links l JOIN prop_units u ON u.id = l.unit_id WHERE l.id = ?').get(Number(id) || 0);
  if (!l) throw bad('That link is not there.', 404);
  const now = Date.now();
  let events;
  try { events = parseIcs(await get(decrypt(l.url_enc)), l.site); } catch (e) {
    const why = e.status ? e.message : 'The site did not answer.';
    await db.prepare('UPDATE stay_links SET last_run_at = ?, last_error = ? WHERE id = ?').run(now, why, l.id);
    return { id: l.id, error: why, made: [] };
  }
  const first = !l.last_ok_at;
  const made = [];
  const gone = [];
  await tx(async () => {
    const had = new Map((await db.prepare(`SELECT id, uid, to_char(start_date, 'YYYY-MM-DD') AS start, to_char(coalesce(site_end, end_date), 'YYYY-MM-DD') AS "end", site_end IS NOT NULL AS longer, guest, blocked, gone_at FROM stays WHERE link_id = ?`).all(l.id)).map((s) => [s.uid, s]));
    for (const e of events) {
      const was = had.get(e.uid);
      had.delete(e.uid);
      // The booking email came first: the same stay, which now has its unit.
      const mailed = !was && e.code ? await db.prepare('SELECT id FROM stays WHERE code = ? AND link_id IS NULL LIMIT 1').get(e.code) : null;
      if (mailed) {
        await db.prepare('UPDATE stays SET link_id = ?, uid = ?, unit_id = ?, site = ?, start_date = ?, end_date = ?, site_end = NULL, phone4 = ?, gone_at = NULL WHERE id = ?').run(l.id, e.uid, l.unit_id, l.site, e.start, e.end, e.phone4, mailed.id);
      } else if (!was) {
        await db.prepare('INSERT INTO stays (link_id, unit_id, site, uid, code, phone4, guest, start_date, end_date, blocked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (link_id, uid) DO NOTHING')
          .run(l.id, l.unit_id, l.site, e.uid, e.code, e.phone4, e.guest, e.start, e.end, e.blocked);
        if (!e.blocked && e.end >= today) made.push(e);
      } else if (was.start !== e.start || was.end !== e.end || was.blocked !== e.blocked || was.gone_at || (e.guest && e.guest !== was.guest)) {
        await db.prepare('UPDATE stays SET start_date = ?, blocked = ?, guest = coalesce(?, guest), code = coalesce(?, code), gone_at = NULL WHERE id = ?').run(e.start, e.blocked, e.guest, e.code, was.id);
        // A day the office gave, because the site was late with it, stands until the site itself says another one.
        if (was.end !== e.end) await db.prepare('UPDATE stays SET end_date = ?, site_end = NULL WHERE id = ?').run(e.end, was.id);
      }
    }
    // The sites drop a stay once it is over; one still to come that is gone was cancelled. Not one the office knows is still in it.
    for (const s of had.values()) {
      if (s.gone_at || s.longer || s.end <= today) continue;
      await db.prepare('UPDATE stays SET gone_at = ? WHERE id = ?').run(now, s.id);
      if (!s.blocked) gone.push(s);
    }
    await db.prepare('UPDATE stay_links SET last_run_at = ?, last_ok_at = ?, last_error = NULL WHERE id = ?').run(now, now, l.id);
  });
  if (!first && (made.length || gone.length)) {
    const { tellOffice } = await import('./portal.js');
    const when = (s) => `${usDate(s.start)} to ${usDate(s.end)}`;
    for (const s of made.slice(0, 5)) await tellOffice(l.building_id, `New ${l.site} booking · Unit ${l.unit_no}`, [s.guest, when(s)].filter(Boolean).join(', '), '/?leasing=agenda', 'calendar');
    for (const s of gone.slice(0, 5)) await tellOffice(l.building_id, `${l.site} booking cancelled · Unit ${l.unit_no}`, [s.guest, when(s)].filter(Boolean).join(', '), '/?leasing=agenda', 'calendar');
  }
  return { id: l.id, error: null, made, gone, events: events.length };
}

/** Keep a unit's calendar link. It is read before it is kept, so a wrong one is told at once. */
export async function addLink(body = {}, by, today = todayHere()) {
  const unit = await db.prepare('SELECT id FROM prop_units WHERE id = ?').get(Number(body.unit_id) || 0);
  if (!unit) throw bad('Choose the unit.');
  const url = String(body.url || '').trim().replace(/^webcal:/i, 'https:');
  if (!url || url.length > 2000) throw bad('Paste the calendar link.');
  let site;
  try { site = siteOf(url); } catch { throw bad('That is not a link. Copy the whole calendar link, starting with https.'); }
  if (site === 'Other' && SITES.includes(body.site)) site = body.site;
  for (const l of await db.prepare('SELECT url_enc, unit_id FROM stay_links').all()) if (decrypt(l.url_enc) === url) throw bad(l.unit_id === unit.id ? 'This link is already here.' : 'This link is already used for another unit. Each listing has its own.', 409);
  let file;
  try { file = await get(url); } catch (e) { throw e.status ? e : bad('The site did not answer. Check the link and try again.'); }
  parseIcs(file, site);
  const { id } = await db.prepare('INSERT INTO stay_links (unit_id, site, url_enc, created_by) VALUES (?, ?, ?, ?) RETURNING id').run(unit.id, site, encrypt(url), by ?? null);
  await syncLink(id, today);
  return listLinks(today);
}

/** The link goes, and what is still to come from it; the stays that are over stay on the calendar. */
export async function removeLink(id, today = todayHere()) {
  await db.prepare('DELETE FROM stays WHERE link_id = ? AND end_date > ?::date').run(Number(id) || 0, today);
  const r = await db.prepare('DELETE FROM stay_links WHERE id = ?').run(Number(id) || 0);
  if (!r.changes) throw bad('That link is not there.', 404);
  return listLinks(today);
}

// ---------- by hand ----------

export async function addStay(body = {}, by) {
  const unit = await db.prepare('SELECT id FROM prop_units WHERE id = ?').get(Number(body.unit_id) || 0);
  if (!unit) throw bad('Choose the unit.');
  const [start, end] = [String(body.start || ''), String(body.end || '')];
  if (!isDate(start) || !isDate(end)) throw bad('Choose the day they come and the day they leave.');
  if (end <= start) throw bad('The day they leave must be after the day they come.');
  const site = SITES.includes(body.site) ? body.site : text(body.site, 40) || 'Other';
  const { id } = await db.prepare('INSERT INTO stays (unit_id, site, guest, start_date, end_date, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .run(unit.id, site, text(body.guest, 120), start, end, text(body.note, 600), by ?? null);
  return { id };
}
/** The unit of a stay that came by email. */
export async function setStayUnit(id, unitId) {
  const unit = await db.prepare('SELECT id FROM prop_units WHERE id = ?').get(Number(unitId) || 0);
  if (!unit) throw bad('Choose the unit.');
  const r = await db.prepare('UPDATE stays SET unit_id = ? WHERE id = ? AND link_id IS NULL').run(unit.id, Number(id) || 0);
  if (!r.changes) throw bad('That stay is not there.', 404);
  return { ok: true };
}
export async function removeStay(id) {
  const r = await db.prepare('DELETE FROM stays WHERE id = ? AND link_id IS NULL').run(Number(id) || 0);
  if (!r.changes) throw bad('A stay from Airbnb or Vrbo is changed there, and follows here.', 409);
  return { ok: true };
}

/**
 * The stays touching these days. The same nights on two sites (they copy each other's bookings as closed nights) are
 * one. `clash`: somebody else has the unit on one of those nights, by a lease or another stay.
 */
export async function staysBetween(from, to) {
  const limit = myLimit();
  // One with no unit yet could be any property's (several can share one Airbnb account): only who sees them all sees it.
  const mine = limit && { sql: 'b.id = ANY(?::int[])', args: [limit.ids] };
  const rows = await db.prepare(`SELECT s.id, s.unit_id, u.unit_no, b.id AS building_id, b.place_id, b.name AS building, au.name AS listing, s.site, s.guest, s.code, s.phone4, s.note, s.blocked, (s.link_id IS NULL) AS by_hand,
      to_char(s.start_date, 'YYYY-MM-DD') AS start, to_char(s.end_date, 'YYYY-MM-DD') AS "end",
      -- a guest who books on Airbnb and signs a lease for the stay is one person: that lease begins with it
      (SELECT t.full_name FROM lease_bookings l JOIN lease_tenants t ON t.id = l.tenant_id WHERE l.unit_id = s.unit_id AND l.status = 'confirmed' AND l.start_date < s.end_date AND l.end_date > s.start_date
        AND abs(l.start_date - s.start_date) > 3 LIMIT 1) AS lease
    FROM stays s LEFT JOIN prop_units u ON u.id = s.unit_id LEFT JOIN prop_buildings b ON b.id = u.building_id LEFT JOIN airbnb_units au ON au.unit_id = s.unit_id AND au.off_on IS NULL
    WHERE s.gone_at IS NULL AND s.start_date <= ?::date AND s.end_date >= ?::date${mine ? ` AND ${mine.sql}` : ''} ORDER BY s.start_date, s.blocked, (s.code IS NULL), (s.guest IS NULL), s.id`).all(to, from, ...(mine?.args || []));
  const out = [];
  for (const s of rows) {
    const same = out.find((o) => s.unit_id && o.unit_id === s.unit_id && o.start === s.start && o.end === s.end && (o.blocked || s.blocked || o.site !== s.site) && (!o.guest || !s.guest || o.guest === s.guest));
    if (same) { if (!s.blocked && !same.sites.includes(s.site)) same.sites.push(s.site); continue; }
    out.push({ ...s, sites: [s.site] });
  }
  for (const s of out) {
    const other = !s.blocked && s.unit_id && out.find((o) => o !== s && !o.blocked && o.unit_id === s.unit_id && o.start < s.end && o.end > s.start && !sameGuest(o, s));
    s.clash = s.blocked ? null : s.lease ? `${s.lease} has a lease on this unit then` : other ? `Also booked on ${other.site} from ${usDate(other.start)}` : null;
    delete s.lease;
  }
  // A site that copies the other's bookings closes those nights: they are already here as the stay itself.
  const next = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  return out.filter((s) => {
    if (!s.blocked || !s.unit_id) return true;
    let nights = 0;
    for (let d = s.start > from ? s.start : from; d < s.end && d <= to; d = next(d)) {
      nights += 1;
      if (!out.some((o) => !o.blocked && o.unit_id === s.unit_id && o.start <= d && o.end > d)) return true;
    }
    return !nights;
  });
}

// ---------- by itself ----------

let running = false;
export async function syncAll(today = todayHere()) {
  if (running) return null;
  running = true;
  try {
    const out = [];
    for (const l of await db.prepare('SELECT id FROM stay_links ORDER BY last_run_at NULLS FIRST').all()) out.push(await syncLink(l.id, today).catch((e) => ({ id: l.id, error: e.message, made: [] })));
    return out;
  } finally { running = false; }
}
let timer = null;
export function startStays() {
  if (timer) return;
  const tick = () => syncAll().catch((e) => console.error('[stays]', e.message));
  timer = setInterval(tick, 20 * 60_000);
  timer.unref();
  setTimeout(tick, 30_000).unref();
}
