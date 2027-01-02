import { createHash, randomBytes } from 'node:crypto';
import { PRACTICE } from './config.js';
import { db } from './db.js';

// The staff's phones that say where they are by themselves, with JNRPro closed or the screen locked.
//
// Android: JNRPro installed as an app (phone/). iPhone: JNRPro in Safari as before, and next to it the free app Traccar Client
// from the App Store, which sends the phone's place to an address it is given (client/src/components/GetStaffApp.jsx). An
// iPhone app of our own is in phone/ios too, but nobody can install that without a paid membership at Apple.
//
// Either one works from the phone's own side and not from the page, so it cannot use the page's sign-in: it gets a key of its own.
// The key does two things and nothing else: say where this phone is, and pick up this person's notices, since an app
// around a page has no push of its own. It belongs to the sign-in it was given to: signing out, a new password or a
// closed account ends the sign-in, and the key with it.
//
//   staff_phones: one per sign-in in the app. The key is kept only as its hash.
//   phone_notes: a notice waiting for a phone to pick it up; gone once it says it has it, or after an hour.

await db.exec(`
  CREATE TABLE IF NOT EXISTS staff_phones (
    session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL, -- android: our app, which rings as well; ios: only the place
    made_at BIGINT NOT NULL,
    last_at BIGINT -- when it last sent or asked anything
  );
  CREATE INDEX IF NOT EXISTS staff_phones_user ON staff_phones (user_id);
  CREATE TABLE IF NOT EXISTS phone_notes (
    id BIGSERIAL PRIMARY KEY,
    phone TEXT NOT NULL REFERENCES staff_phones(session_hash) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, tag TEXT, loud BOOLEAN NOT NULL DEFAULT FALSE,
    at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS phone_notes_phone ON phone_notes (phone, id);
`);

const nowSec = () => Math.floor(Date.now() / 1000);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const KEEP = 3600; // a notice older than this is no news any more
export const HEARD = 10 * 60; // asked within this: the app is alive on that phone, and it can ring

// A key made in the practice copy (server/practice.js) begins like this, so the live server knows it without looking for it, and passes
// the phone on. Neither takes a key of the other: a phone that changes from one to the other gets a new one.
const MADE_UP = 'practice';
export const isPracticeKey = (key) => String(key || '').startsWith(MADE_UP);
const fresh = () => (PRACTICE ? MADE_UP : '') + randomBytes(32).toString('base64url');

/**
 * This phone's key. `had`: the one it says it has. It keeps that, also over a new sign-in: an iPhone's other app was given it
 * by hand, and would have to be connected again each time. It then belongs to whoever is signed in on that phone now.
 */
export async function phoneKey(session, userId, kind, had = null) {
  if (!session) throw Object.assign(new Error('Sign in again.'), { status: 401 });
  const key = /^[\w-]{43}$/.test(String(had || '')) && isPracticeKey(had) === PRACTICE ? String(had) : fresh().slice(0, 43);
  const row = await db.prepare('SELECT key_hash, user_id FROM staff_phones WHERE session_hash = ?').get(session);
  if (row && row.key_hash === sha(key) && row.user_id === userId) return key;
  await db.prepare('DELETE FROM staff_phones WHERE key_hash = ? AND session_hash <> ?').run(sha(key), session);
  await db.prepare(`INSERT INTO staff_phones (session_hash, user_id, key_hash, kind, made_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (session_hash) DO UPDATE SET user_id = EXCLUDED.user_id, key_hash = EXCLUDED.key_hash, kind = EXCLUDED.kind, made_at = EXCLUDED.made_at`).run(session, userId, sha(key), kind === 'ios' ? 'ios' : 'android', nowSec());
  return key;
}

/** Whose phone this key is, with the person as signed in; null when the key is no good any more. */
export async function byKey(key, now = nowSec()) {
  if (!key) return null;
  const row = await db.prepare(`SELECT p.session_hash AS phone, u.* FROM staff_phones p JOIN sessions s ON s.token_hash = p.session_hash JOIN users u ON u.id = p.user_id
    WHERE p.key_hash = ? AND s.user_id = p.user_id AND s.expires_at > ? AND NOT u.disabled`).get(sha(key), now);
  if (!row) return null;
  await db.prepare('UPDATE staff_phones SET last_at = ? WHERE session_hash = ?').run(now, row.phone);
  const { phone, ...user } = row;
  return { phone, user };
}

/** Leave a notice for each phone with the app these people have. How many phones it waits for. */
export async function noteFor(userIds, { title, body, url = '/', tag = null, loud = false }, now = nowSec()) {
  const phones = await db.prepare(`SELECT p.session_hash AS phone FROM staff_phones p JOIN sessions s ON s.token_hash = p.session_hash
    WHERE p.user_id = ANY(?::int[]) AND p.kind = 'android' AND s.expires_at > ? AND p.last_at > ?`).all(userIds, now, now - 7 * 86400);
  for (const { phone } of phones) {
    // The same thing said again takes the place of the one still waiting, as it does on the phone's screen.
    if (tag) await db.prepare('DELETE FROM phone_notes WHERE phone = ? AND tag = ?').run(phone, tag);
    await db.prepare('INSERT INTO phone_notes (phone, title, body, url, tag, loud, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(phone, String(title || 'Riley').slice(0, 120), String(body || '').slice(0, 200), String(url).startsWith('/') ? String(url).slice(0, 300) : '/', tag, !!loud, now);
  }
  return phones.length;
}

/** What waits for this phone after the last one it has. Those it has are let go. */
export async function notesFor(phone, after = 0, now = nowSec()) {
  await db.prepare('DELETE FROM phone_notes WHERE (phone = ? AND id <= ?) OR at < ?').run(phone, Number(after) || 0, now - KEEP);
  return db.prepare('SELECT id::float8 AS id, title, body, url, tag, loud FROM phone_notes WHERE phone = ? ORDER BY id LIMIT 20').all(phone);
}

/** Whether a phone of this person can ring: notifications on in a browser, or our app alive on an Android phone. SQL, with `u` the person's id column. */
export const RINGS = (u) => `(EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = ${u}) OR EXISTS (SELECT 1 FROM staff_phones f WHERE f.user_id = ${u} AND f.kind = 'android' AND f.last_at > extract(epoch from now()) - ${HEARD}))`;
export const canRing = async (userId) => !!(await db.prepare(`SELECT ${RINGS('u.id')} AS yes FROM users u WHERE u.id = ?`).get(userId))?.yes;
