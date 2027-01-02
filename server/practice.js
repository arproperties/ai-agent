import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { freemem, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentUser, recordSeen, sessionHash } from './auth.js';
import { PRACTICE, ROOT } from './config.js';

// The practice copy: what the people at Google and Apple see who try the staff app before it goes in the store. They have one
// account (createUser, works: 'tester'), and with it the whole app opens, the managers' and the admin's screens too, but with
// made-up people in it. None of it is ours: it is a second server with its own database in memory (server/practiceCopy.js).
//
// It runs only while one of them is there. Signing in starts it, and half an hour after their last request it stops and
// forgets everything; the next one finds it as new. Here in the live server is only the door to it: a request of a tester
// is passed on whole, with the copy's own sign-in in place of theirs, and the answer comes back without any cookie. Of
// everybody else's requests nothing is asked but whether they carry the mark a tester gets at signing in.
//
// Signing in and out and a new password are the live server's, and so is the tenants' portal, which has its own sign-in.

const MARK = 'jnr_practice'; // the cookie that says: look whether this is a tester
const FOLDER = 'riley-practice-';
const RUN = fileURLToPath(new URL('./practiceCopy.js', import.meta.url));
const MB = 1024 * 1024;
const NEEDS = 700 * MB; // free memory to start it: it takes about 500, and 650 for a moment while it starts
const LEAST = 150 * MB; // with less than this left it stops, whoever is in it
const IDLE = 30 * 60_000;
const STARTS = 3 * 60_000; // it has not come up in this time: it will not
const WAITS = 20_000; // how long a request waits for it, before it is told to ask again: the web server in front gives up after a minute
const AGAIN = 60_000; // and is not tried again for this long
const DAY = 86400_000;
const HAND_ON = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'TZ', 'APP_URL', // no secrets
  'ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'OPENAI_API_KEY', 'LIVE_VOICE_MODEL', 'READ_VOICE_MODEL']; // the chats and the voice: no other key goes along

export const PERSON = 'tester@example.com'; // who they are in the copy: an admin

const STARTING = 'The practice copy is starting. Please try again in a moment.';
const SILENT = 'The practice copy did not answer. Please try again.';
const busy = (message) => Object.assign(new Error(message), { status: 503 });

// ---------- starting and stopping it ----------

let copy = null; // { child, dir, secret, port, ready, sessions, used }
let notBefore = 0;

/** Everything of the live server's that the copy is given. */
export const handOn = (env = process.env) => Object.fromEntries(HAND_ON.filter((k) => env[k]).map((k) => [k, env[k]]));

/** How it is now, for the tests and the log. */
export const practiceState = () => (copy ? { pid: copy.child.pid, port: copy.port, dir: copy.dir, missing: copy.missing } : null);

const clear = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.error('[practice]', e.message); } };
/** Folders left by one that was cut off together with its server. */
function clearOld() {
  for (const f of readdirSync(tmpdir()).filter((n) => n.startsWith(FOLDER))) {
    const dir = join(tmpdir(), f);
    try { if (Date.now() - statSync(dir).mtimeMs > DAY) clear(dir); } catch { /* gone already */ }
  }
}

/** For the tests: something else in the place of the copy, to hear what it is told. */
export const usePractice = (it) => { copy = it && { sessions: new Map(), used: Date.now(), missing: [], child: { exitCode: 0 }, ...it }; if (copy) copy.ready = Promise.resolve(copy); };

export function stopPractice() {
  const it = copy;
  if (!it) return Promise.resolve();
  copy = null;
  return new Promise((done) => { if (it.child.exitCode !== null || it.child.signalCode) done(); else { it.child.once('exit', () => done()); it.child.kill(); } });
}

/** The copy, started if it is not running. `free`: the memory there is (Linux counts what it can take back). */
export function startPractice({ free = freemem() } = {}) {
  if (copy) return copy.ready;
  if (PRACTICE) return Promise.reject(busy('This is the practice copy already.'));
  if (free < NEEDS) return Promise.reject(busy('The practice copy cannot start now: the server is short of memory. Please try again later.'));
  if (Date.now() < notBefore) return Promise.reject(busy('The practice copy did not start. Please try again in a minute.'));
  clearOld();

  const began = Date.now();
  const dir = mkdtempSync(join(tmpdir(), FOLDER));
  const secret = randomBytes(24).toString('base64url'); // the password in the copy: nobody ever sees it
  const child = spawn(process.execPath, ['--max-old-space-size=320', RUN], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...handOn(), PRACTICE_COPY: '1', PRACTICE_PASSWORD: secret, DATA_DIR: dir },
  });
  try { setPriority(child.pid, 10); } catch { /* it only runs as the rest then */ } // ours comes first while it starts
  const it = { child, dir, secret, port: null, missing: [], sessions: new Map(), used: Date.now() };
  copy = it;
  let said = ''; // the last it complained about, to tell why it stopped
  child.stderr.on('data', (d) => { said = (said + d).slice(-1500); });
  it.ready = new Promise((ok, fail) => {
    const late = setTimeout(() => child.kill(), STARTS);
    const watch = setInterval(() => {
      const why = Date.now() - it.used > IDLE ? 'nobody is in it' : freemem() < LEAST ? 'the memory is needed' : null;
      if (why && it.port) { console.log(`[practice] stopped: ${why}`); if (copy === it) copy = null; child.kill(); }
    }, 60_000);
    watch.unref();
    child.on('message', (m) => {
      if (!m?.port) return;
      clearTimeout(late);
      Object.assign(it, { port: m.port, missing: m.missing || [], used: Date.now() });
      console.log(`[practice] started in ${Math.round((Date.now() - began) / 1000)} s${it.missing.length ? `, without: ${it.missing.join('; ')}` : ''}`);
      ok(it);
    });
    child.on('error', (e) => { said = e.message; child.emit('exit'); });
    child.once('exit', () => {
      clearTimeout(late); clearInterval(watch);
      if (!it.port || copy === it) console.error(`[practice] ended by itself: ${said.trim() || 'nothing said'}`);
      if (!it.port) notBefore = Date.now() + AGAIN;
      if (copy === it) copy = null;
      clear(dir);
      fail(busy('The practice copy did not start. Please try again in a minute.'));
    });
  });
  it.ready.catch(() => {});
  return it.ready;
}

/** The copy, when it is up soon. Else the page is told to ask again by itself (client/src/lib/api.js), and shows that it is busy. */
async function soon(res) {
  let timer;
  const late = new Promise((ok) => { timer = setTimeout(ok, WAITS, null); });
  const it = await Promise.race([startPractice(), late]).finally(() => clearTimeout(timer));
  if (it) return it;
  res.set('Retry-After', '1');
  throw busy(STARTING);
}

// ---------- their sign-in there ----------

/** Ask the copy something short, and read the whole answer. */
const ask = (it, { method = 'POST', path, headers = {}, body = '' }) => new Promise((ok, fail) => {
  const up = request({ host: '127.0.0.1', port: it.port, method, path, agent: false, timeout: 30_000, headers: { ...headers, ...(method === 'GET' ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (r) => {
    let text = '';
    r.setEncoding('utf8').on('data', (d) => { text += d; }).on('end', () => ok({ status: r.statusCode, headers: r.headers, text })).on('error', () => fail(busy(SILENT)));
  });
  up.on('timeout', () => up.destroy(new Error('late'))).on('error', () => fail(busy(SILENT)));
  up.end(method === 'GET' ? undefined : body);
});

/** A sign-in in the copy: { cookie, user }. */
async function signIn(it, res) {
  const r = await ask(it, { path: '/api/auth/login', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: PERSON, password: it.secret }) });
  const cookie = /^[^;]+/.exec(r.headers['set-cookie']?.[0] || '')?.[0];
  if (r.status === 200 && cookie) return { cookie, user: JSON.parse(r.text).user };
  if (copy === it) stopPractice(); // somebody in it changed that password, or took the account away: it begins as new
  res.set('Retry-After', '1');
  throw busy(STARTING);
}
/** The one that goes with this sign-in here. Each has its own, as each phone in the copy needs one. */
function enter(it, session, res) {
  if (!it.sessions.has(session)) {
    const made = signIn(it, res);
    it.sessions.set(session, made);
    made.catch(() => it.sessions.delete(session));
  }
  return it.sessions.get(session);
}

/** Whether this person goes to the practice copy. In the copy itself nobody does. */
export const practises = (user) => !PRACTICE && !!user?.tester && !user.disabled;

/** A tester signs in: the copy first, so that no sign-in is made when it cannot start. `start` makes the one here, and says its hash. */
export async function letIn(req, res, start) {
  const it = await soon(res);
  const made = await signIn(it, res);
  it.sessions.set(await start(), Promise.resolve(made));
  res.cookie(MARK, '1', { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge: 60 * 86400_000 });
  res.json({ user: made.user });
}

const marked = (req) => (req.headers.cookie || '').includes(`${MARK}=`);
/** Somebody signs out, or another person in: no mark any more, and the copy signs them out as well. */
export function letOut(req, res) {
  if (!marked(req)) return;
  res.clearCookie(MARK, { path: '/' });
  const session = sessionHash(req);
  const it = copy;
  it?.sessions.get(session)?.then(({ cookie }) => ask(it, { path: '/api/auth/logout', headers: { cookie } })).catch(() => {});
  it?.sessions.delete(session);
}

// ---------- the door ----------

// What a request says that the copy may hear. Nothing else of it goes along: no cookie, no key, no address of theirs.
const SAYS = ['accept', 'accept-language', 'content-type', 'content-length', 'content-disposition', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'cache-control',
  'user-agent', 'origin', 'referer', 'host', 'last-event-id', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-site'];
const KEPT_BACK = new Set(['set-cookie', 'connection', 'keep-alive', 'transfer-encoding']);
const PICKED = /(?:^|;\s*)(jnr_at=\d+)/; // the property picked at the top of the menu (server/buildingAccess.js)
// The live server's own: signing in and out, the tenants' portal, the phones (they have a key, below), and crashes, which we want to hear of.
const LIVE = /^\/(auth\/(login|logout|forgot|reset)|portal|phone|get|errors)(\/|$)/i;

function passOn(it, cookie, req, res, next) {
  const headers = { 'x-forwarded-proto': req.protocol, cookie: [cookie, PICKED.exec(req.headers.cookie || '')?.[1]].filter(Boolean).join('; ') };
  for (const h of SAYS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
  const up = request({ host: '127.0.0.1', port: it.port, method: req.method, path: req.originalUrl, headers, agent: false }, (r) => {
    res.status(r.statusCode);
    for (const [k, v] of Object.entries(r.headers)) if (!KEPT_BACK.has(k)) res.setHeader(k, v);
    res.flushHeaders(); // a chat is read while it is being written
    r.on('error', () => res.destroy());
    r.pipe(res);
  });
  up.on('error', () => { if (res.headersSent) res.destroy(); else if (!res.destroyed) next(busy(SILENT)); });
  res.on('close', () => up.destroy());
  req.pipe(up);
}

/** Under /api, before anything reads what was sent. */
export function practiceGate(req, res, next) {
  if (!marked(req) || LIVE.test(req.path)) return next();
  (async () => {
    const user = await currentUser(req);
    if (!practises(user)) return next(); // signed out, or somebody else signed in here since
    recordSeen(user.id);
    const it = await soon(res);
    it.used = Date.now();
    const { cookie } = await enter(it, sessionHash(req), res);
    passOn(it, cookie, req, res, next);
  })().catch(next);
}

/**
 * A phone that got its key in the copy says where it is, or asks for its notices. That neither starts the copy nor keeps it: with
 * the copy gone, or as new since, the phone hears `quiet`, that nothing is kept and nothing waits, and tries again later.
 */
export async function phoneToPractice(req, res, key, quiet) {
  const it = copy?.port ? copy : null;
  const form = !!req.is('urlencoded');
  const r = it && await ask(it, {
    method: req.method, path: req.originalUrl, headers: { 'x-phone-key': key, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
    body: form ? new URLSearchParams(req.body || {}).toString() : JSON.stringify(req.body || {}),
  }).catch(() => null);
  res.json(r?.status === 200 ? JSON.parse(r.text) : quiet);
}
