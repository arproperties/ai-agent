// The other side of the app's trial (trial/run.sh): stands in for jnrpro.co. The page is a bare one, but it uses the real
// client/src/lib/phoneApp.js; what the phone sends is written to the log with whether the page was looking.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('../../client/src/lib/phoneApp.js', import.meta.url));
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><body style="background:#0b0912;color:#fff;font:18px sans-serif;padding:60px 20px"><h1>Trial</h1><p id="s">starting</p>
<script type="module">
import { appKind, follow, inApp, placeAllowed, unfollow } from '/phoneApp.js';
const say = (t) => { document.getElementById('s').textContent = t; fetch('/said', { method: 'POST', body: t }); };
window.addEventListener('error', (e) => say('error ' + e.message)); window.addEventListener('unhandledrejection', (e) => say('error ' + (e.reason?.message || e.reason)));
say('path ' + location.pathname + ' inApp ' + inApp() + ' ' + appKind() + ' may ' + await placeAllowed());
if (location.pathname === '/out') { await unfollow(); say('signed out'); }
else {
  await follow({ giveKey: async () => 'trial-key', heard: (p) => say('heard ' + JSON.stringify(p)), failed: (c) => say('failed ' + c),
    words: { following: 'Your location is on while you work.', stopped: 'Location is off', signIn: 'Sign in', jobs: 'New jobs', notices: 'Messages', ...(location.pathname === '/ask' ? { always: 'Pick the first one' } : {}) } });
  say('following');
}
</script>`;
let notes = [];
let gone = false;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const key = req.headers['x-phone-key'];
    if (url.pathname === '/phoneApp.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(LIB)); return; }
    if (url.pathname === '/said') { log('PAGE', body); json({}); return; }
    if (url.pathname === '/note') { notes.push({ id: notes.length + 1, ...JSON.parse(body) }); log('NOTE left'); json({}); return; }
    if (url.pathname === '/end') { gone = true; log('KEY ended'); json({}); return; }
    if (url.pathname === '/api/phone/where') { log('WHERE', key, body); json({ ok: true }, key === 'trial-key' && !gone ? 200 : 401); return; }
    if (url.pathname === '/api/phone/notes') { log('ASKED', url.search, key); if (gone || key !== 'trial-key') { json({}, 401); return; } json({ notes: notes.filter((n) => n.id > Number(url.searchParams.get('after'))) }); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
}).listen(8080, '0.0.0.0', () => log('ready'));
