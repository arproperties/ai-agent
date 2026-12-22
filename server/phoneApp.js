import { Router } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sessionHash } from './auth.js';
import { byKey, notesFor, phoneKey } from './phones.js';
import { hear, mustShare, onDuty } from './whereabouts.js';

// What the installed app asks the server for (phone/, client/src/lib/phoneApp.js, and server/phones.js for its key).

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const APK = fileURLToPath(new URL('./app/jnrpro.apk', import.meta.url));

/** Under /api/phone, before the sign-in check: the phone says who it is by its key. */
export const phoneRoutes = Router();
const known = wrap(async (req, res, next) => {
  const it = await byKey(String(req.get('x-phone-key') || ''));
  if (!it) { res.status(401).json({ error: 'Please sign in' }); return; }
  Object.assign(req, it);
  next();
});

// Where the phone is, as the phone itself says it: { latitude, longitude, accuracy }. Kept only in working hours, or while
// they are on a job; at any other time the answer is the same, and nothing is written down.
phoneRoutes.post('/where', known, wrap(async (req, res) => {
  const { latitude, longitude, accuracy } = req.body || {};
  if (!(await mustShare(req.user)) || !(await onDuty(req.user.id))) { res.json({ ok: true, kept: false }); return; }
  await hear(req.user.id, { lat: latitude, lng: longitude, accuracy: typeof accuracy === 'number' && accuracy >= 0 ? accuracy : 100 });
  res.json({ ok: true, kept: true });
}));

// The notices waiting for this phone. `after`: the last one it has.
phoneRoutes.get('/notes', known, wrap(async (req, res) => res.json({ notes: await notesFor(req.phone, req.query.after) })));

/** Under /api/get, for anybody: the Android app itself. There is nothing in it but the way to jnrpro.co. */
export const getAppRoutes = Router();
getAppRoutes.get('/jnrpro.apk', (req, res) => {
  if (!existsSync(APK)) { res.status(404).json({ error: 'The app is not here yet.' }); return; }
  res.set({ 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="JNRPro.apk"', 'Cache-Control': 'no-cache' });
  res.sendFile(APK);
});

/** Under /api/my-location, signed in: the key for this phone, and whether there is an app for it to install. */
export const myPhoneRoutes = Router();
myPhoneRoutes.get('/phone', wrap(async (req, res) => res.json({ must: await mustShare(req.user), android: existsSync(APK) })));
myPhoneRoutes.post('/phone', wrap(async (req, res) => res.json({ key: await phoneKey(sessionHash(req), req.user.id, req.body?.kind, req.body?.key) })));
