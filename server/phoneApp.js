import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sessionHash } from './auth.js';
import { db } from './db.js';
import { PRACTICE } from './config.js';
import { byKey, isPracticeKey, notesFor, phoneKey } from './phones.js';
import { phoneToPractice } from './practice.js';
import { every, hear, mustShare, onDuty, rules } from './whereabouts.js';

// What the installed app asks the server for (phone/, client/src/lib/phoneApp.js, and server/phones.js for its key).

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const APK = fileURLToPath(new URL('./app/jnrpro.apk', import.meta.url));

/** Under /api/phone, before the sign-in check: the phone says who it is by its key. */
export const phoneRoutes = Router();
const known = wrap(async (req, res, next) => {
  const key = String(req.get('x-phone-key') || '');
  if (!PRACTICE && isPracticeKey(key)) { await phoneToPractice(req, res, key, { ok: true, kept: false, every: 300, notes: [] }); return; }
  const it = await byKey(key);
  if (!it) { res.status(401).json({ error: 'Please sign in' }); return; }
  Object.assign(req, it);
  next();
});

// Where the phone is, as the phone itself says it: { latitude, longitude, accuracy, speed, bearing }. Kept only in working hours, or
// while they are on a job; at any other time nothing is written down. `every`: in how many seconds it is to say it again. The app
// goes by it from build 16 on: often while they drive, seldom while they stay, and hardly ever outside working hours.
phoneRoutes.post('/where', known, wrap(async (req, res) => {
  const { latitude, longitude, accuracy, speed, bearing } = req.body || {};
  if (!(await mustShare(req.user)) || !(await onDuty(req.user.id))) { res.json({ ok: true, kept: false, every: 300 }); return; }
  const { moving } = await hear(req.user.id, { lat: latitude, lng: longitude, accuracy: typeof accuracy === 'number' && accuracy >= 0 ? accuracy : 100, speed, heading: bearing });
  res.json({ ok: true, kept: true, every: every(moving) });
}));

// The same from an iPhone, where the free app Traccar Client sends it: a form with id (the key), lat, lon, accuracy and
// timestamp (seconds). Without a signal it keeps its places and sends them later, one by one, so each is judged and kept
// at its own time. Whatever is not a 2xx it sends again for ever: it always hears yes, also when nothing is kept.
const OLD = 12 * 3600;
phoneRoutes.post('/place', express.urlencoded({ extended: false, limit: '4kb' }), wrap(async (req, res) => {
  const { id, lat, lon, accuracy, timestamp, speed, bearing } = req.body || {};
  if (!PRACTICE && isPracticeKey(id)) { await phoneToPractice(req, res, String(id), { ok: true, kept: false }); return; }
  const it = await byKey(String(id || ''));
  const now = Math.floor(Date.now() / 1000);
  const at = Math.min(now, Math.floor(Number(timestamp)) || now);
  const p = { lat: lat ? Number(lat) : NaN, lng: lon ? Number(lon) : NaN, accuracy: Number(accuracy) >= 0 ? Number(accuracy) : 100, ...(Number(speed) >= 0 && speed ? { speed: Number(speed) * 0.5144, heading: Number(bearing) } : {}) }; // it says knots
  const kept = !!it && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && at > now - OLD && (await mustShare(it.user)) && (await onDuty(it.user.id, at))
    // The open page may have said something newer already: time does not go back.
    && !(await db.prepare('SELECT 1 FROM staff_locations WHERE user_id = ? AND at >= ?').get(it.user.id, at));
  if (kept) await hear(it.user.id, p, at);
  res.json({ ok: true, kept });
}));

// The notices waiting for this phone. `after`: the last one it has.
phoneRoutes.get('/notes', known, wrap(async (req, res) => res.json({ notes: await notesFor(req.phone, req.query.after) })));

/** Under /api/get, for anybody: the Android app itself. There is nothing in it but the way to jnrpro.co. */
export const getAppRoutes = Router();
getAppRoutes.get('/jnrpro.apk', (req, res) => {
  if (!existsSync(APK)) { res.status(404).json({ error: 'The app is not here yet.' }); return; }
  res.set({ 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="Riley.apk"', 'Cache-Control': 'no-cache' });
  res.sendFile(APK);
});

/** Under /api/my-location, signed in: the key for this phone, whether there is an app for it to install, and when the phone was last heard by its key. */
export const myPhoneRoutes = Router();
myPhoneRoutes.get('/phone', wrap(async (req, res) => {
  const { from, to } = await rules();
  const mine = await db.prepare('SELECT last_at::float8 AS at FROM staff_phones WHERE session_hash = ?').get(sessionHash(req) || '');
  res.json({ must: await mustShare(req.user), android: existsSync(APK), hours: [from, to], heard: mine?.at || null, now: Math.floor(Date.now() / 1000) });
}));
myPhoneRoutes.post('/phone', wrap(async (req, res) => res.json({ key: await phoneKey(sessionHash(req), req.user.id, req.body?.kind, req.body?.key) })));
