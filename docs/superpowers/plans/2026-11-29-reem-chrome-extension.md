# Reem in Chrome (the extension) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Chrome side-panel extension, master only, in which Reem reads and works the tab the master is on (his own logins), with the server doing all the thinking and every safety rule.

**Architecture:** The existing browser kit (`server/browser/kit.js`) is made to talk to a *driver* instead of Playwright directly. Today's Playwright code becomes the server driver, unchanged in behaviour. A new extension driver sends each page operation as a command over a held-open stream to the extension and waits for the result. The extension (`reem-extension/`, its own folder) is a side panel (chat, look "Aurora glass") plus a service worker that carries out commands in the tab with `chrome.debugger`.

**Tech Stack:** Server: Express 5, plain ESM, `pg` through `db.prepare`, `node:test` against Postgres. Extension: Manifest V3, Vite 8 + React 19 + Tailwind v4 (same versions as `client/`), `node --test` for its unit tests. No new server dependency.

**Spec:** `docs/superpowers/specs/2026-11-17-reem-chrome-extension-design.md` (read it first; this plan argues from it).

## Global Constraints

- **Never open DLD** (dubailand.gov.ae) in any test, script or manual check until Francis says so (2026-11-17: "don't test DLD for now"). Manual checks use one public site and one logged-in site of his choice.
- Master only (`isMaster(user)`), and only while the new switch `extension_enabled` is on. Default **off**. The switch lives in Settings → Browser (never only `.env`). It is independent of the server browser's `enabled` switch and of the `browser` module.
- `guard.js` (`needsOk`) decides every click and Enter in extension mode exactly as on the server. It can't be switched off.
- Never type into a password field; never read a password's value back (`readPage` already hides it). No `browser_login`, `browser_download` or `upload` in extension mode.
- CAPTCHA, one-time code, UAE Pass: Reem calls `browser_ask_person`; he does it himself and taps Done. Nothing solves or hides from a robot check.
- This repo is public: no address, key or token in the extension's code. Reem's address is typed once in the panel and kept in `chrome.storage.local`.
- Extension key: 32 random bytes base64url, only its sha256 stored (reuse `keyHash` / `newDeviceKey` from `server/tracker.js`). Header `X-Reem-Ext-Key`.
- Pairing code: 4 digits, lasts 5 minutes, works once, and the key is handed only to the long random token made with it.
- Command timeout 30 s. Channel gone for 20 s → the server ends the task (`stopped`, note `Chrome disconnected`). Step limit: the existing `max_steps` (default 40).
- The panel's chat offers only the browser tools (extension mode) and the lease tools (`leaseKit`), plus plain conversation.
- Site notes learned in Chrome are kept apart from the server browser's notes.
- New tables go in `server/db.js` and in `TABLES` in `tests/helpers/db.js`.
- `reem-extension/` has its own `package.json` and `CLAUDE.md`; it is never in Reem's build, tests or deploy.
- Use "Reem" for everything new. Comments explain *why* in plain words, like the rest of the code.
- Look "A. Aurora glass": dark `#06050f` background with purple/pink radial glow, glass cards (`rgb(255 255 255 / .06)` fill, `rgb(255 255 255 / .1)` border), user bubble gradient `#a78bfa → #f472b6`, tokens copied from `client/src/index.css` dark set. Mockup: `.superpowers/brainstorm/2464-1794936465/content/panel-look.html`, card "a-aurora".

## Review Focus

1. **The tab changes under Reem** (he navigates, closes the tab, or a click opens a new tab): commands must fail with a plain sentence the model can act on ("The tab was closed"), and a new tab opened *by the job's tab* is followed; any other tab is never touched. Tests in Task 7.
2. **The panel is closed mid-job or Chrome sleeps**: the server must end the task by itself within 20 s and any pending `waitForPerson` must resolve, so the chat reply finishes instead of hanging. Test in Task 3.
3. **A stale ref after the page changed**: `[12] isn't on the page any more: read it again.` must come back in extension mode exactly as on the server. Test in Task 5.
4. **Two connected Chromes, or the same Chrome reconnecting**: commands for a task go only to the device that started it; a second stream from the same device replaces the first. Test in Task 3.
5. **The switch is turned off or the device disconnected while a job runs**: the next door request is refused (403/401) and the running task ends. Test in Task 2.

---

## File map

Server (new): `server/browser/readPage.js` (the in-page reader, no imports, shared with the extension), `server/browser/drivers.js` (Playwright driver), `server/browser/extEngine.js` (extension tasks, command channel), `server/browser/extDoor.js` (pairing, key check, door routes, master routes).
Server (changed): `server/browser/snapshot.js`, `server/browser/kit.js`, `server/browser/settings.js`, `server/browser/routes.js`, `server/chat.js`, `server/index.js`, `server/db.js`.
Client (changed): `client/src/components/BrowserSettings.jsx`, `client/src/components/BrowserCard.jsx`, `client/src/App.jsx` (the `?pair=` link).
Tests: `tests/browser.test.js` (unchanged, must stay green), `tests/browser-extension.test.js` (new), `tests/helpers/db.js`.
Extension (new): `reem-extension/` — `package.json`, `CLAUDE.md`, `README.md`, `vite.config.js`, `public/manifest.json`, `public/icons/*`, `sidepanel.html`, `src/worker/{index.js,cdp.js,runner.js,tabs.js}`, `src/panel/{main.jsx,App.jsx,api.js,stream.js,Connect.jsx,Chat.jsx,Steps.jsx,AskCard.jsx,theme.css}`, `tests/{runner,tabs,stream}.test.js`.

---

### Task 1: Schema and the switch

**Files:**
- Modify: `server/db.js` (beside the `browser_*` tables, ~line 3040)
- Modify: `server/browser/settings.js`
- Modify: `tests/helpers/db.js` (`TABLES`)
- Test: `tests/browser-extension.test.js` (create)

**Interfaces:**
- Produces: tables `ext_devices (id SERIAL PK, user_id INT NOT NULL REFERENCES users ON DELETE CASCADE, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at BIGINT, last_seen_at BIGINT)`, `ext_pairings (id SERIAL PK, code TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, approved_by INT REFERENCES users ON DELETE CASCADE, key TEXT, expires_at BIGINT NOT NULL, claimed BOOLEAN NOT NULL DEFAULT false)`, `browser_ext_notes (host TEXT PK, notes TEXT NOT NULL, updated_at BIGINT)`; columns `browser_tasks.surface TEXT NOT NULL DEFAULT 'server'`, `browser_tasks.device_id INTEGER`. `getSettings()` now also returns `extension_enabled: false` by default; `setSettings({ extension_enabled })` accepts a boolean.
- (`ext_pairings.key` holds the plain key only between approval and the one claim, then is set to NULL. Separate notes table rather than a column on `browser_site_notes`, because its primary key is `host` alone.)

- [ ] **Step 1: Write the failing tests** in the new file (import `./helpers/db.js` first, `beforeEach` resets and makes a master `boss` and a normal `other`, like `tests/browser.test.js`):

```js
test('the Chrome switch starts off and is separate from the server browser', async () => {
  assert.equal((await getSettings()).extension_enabled, false);
  await setSettings({ extension_enabled: true });
  const s = await getSettings();
  assert.equal(s.extension_enabled, true);
  assert.equal(s.enabled, false);
});
test('extension tables exist and tasks remember their surface', async () => {
  const { id } = await db.prepare(`INSERT INTO browser_tasks (user_id, status, goal) VALUES (?, 'working', 'x') RETURNING id`).get(boss.id);
  assert.equal((await db.prepare('SELECT surface FROM browser_tasks WHERE id = ?').get(id)).surface, 'server');
  for (const t of ['ext_devices', 'ext_pairings', 'browser_ext_notes']) assert.ok(await db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).all());
});
```

- [ ] **Step 2: Run** `npm test -- tests/browser-extension.test.js` (with `TEST_DATABASE_URL` set). Expected: FAIL (`extension_enabled` undefined / relation does not exist).
- [ ] **Step 3: Implement**: DDL with `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE browser_tasks ADD COLUMN IF NOT EXISTS`; add the three tables to `TABLES`; in `settings.js` add `extension_enabled: false` to `DEFAULTS` and `if (patch.extension_enabled !== undefined) next.extension_enabled = !!patch.extension_enabled;`.
- [ ] **Step 4: Run** the new file and `tests/browser.test.js`. Expected: PASS, both.
- [ ] **Step 5: Commit** `feat(browser): tables and switch for Reem in Chrome`

---

### Task 2: Pairing, the key check, and the master's screen routes

**Files:**
- Create: `server/browser/extDoor.js`
- Modify: `server/browser/routes.js` (master routes under `/extension`)
- Modify: `server/index.js` (mount the public door before `app.use('/api', requireUser)`, beside `/api/from-tracker`)
- Test: `tests/browser-extension.test.js`

**Interfaces:**
- Consumes: `newDeviceKey`, `keyHash` from `server/tracker.js`; `getSettings` (Task 1); `isMaster` from `server/access.js`; `onlyPrivateAgents` as `requireUser` uses it (export it from `server/auth.js` if not exported, or call the same function from `access.js`).
- Produces:
  - `startPairing({ name }) → { code: string /^\d{4}$/, token: string }` — inserts a row expiring in 300 s.
  - `approvePairing(user, code) → { name }` — master only (403 otherwise), code must be unexpired and unapproved (404 `That code is wrong or has run out. Make a new one in Chrome.`); creates the `ext_devices` row for `user`, stores the plain key on the pairing row.
  - `claimPairing(token) → { key } | { waiting: true } | null` — `null` when unknown/expired; returns the key once, then sets `key = NULL, claimed = true`.
  - `fromExtension(req, res, next)` — reads `X-Reem-Ext-Key`; 401 `This Chrome is not connected to Reem` if unknown; 403 if the user is disabled, not master, or `extension_enabled` is off (`Reem in Chrome is switched off. Turn it on in Settings → Browser.`); sets `req.user` (with `ownFilesOnly`), `req.device = { id, user_id, name }`, updates `last_seen_at`.
  - `extDoorRoutes` (Router, mounted at `/api/from-extension`): `POST /pair` {name} → startPairing; `GET /pair/:token` → claimPairing (404 for null); everything below `fromExtension` + `billingContext`: `GET /hello → { name: user.name, device: device.name }`. (Task 3 and 6 add routes to it.)
  - Master routes in `browserRoutes`: `GET /extension/devices → [{ id, name, createdAt, lastSeenAt }]`, `POST /extension/approve {code}`, `DELETE /extension/devices/:id` (ends that device's open tasks via Task 3's `endDeviceTasks`; until Task 3 exists, just delete).

- [ ] **Step 1: Write the failing tests** (call the functions directly, and the middleware with a fake `req/res`):

```js
test('pair: code shown in Chrome, approved by the master, key handed out once', async () => {
  const { code, token } = await startPairing({ name: 'Office Chrome' });
  assert.match(code, /^\d{4}$/);
  assert.deepEqual(await claimPairing(token), { waiting: true });
  await assert.rejects(approvePairing(other, code), { status: 403 });
  await approvePairing(boss, code);
  const { key } = await claimPairing(token);
  assert.equal(key.length, 43);
  assert.equal(await claimPairing(token), null, 'second claim gets nothing');
  assert.equal((await db.prepare('SELECT count(*)::int n FROM ext_pairings WHERE key IS NOT NULL').get()).n, 0);
});
test('a code runs out after 5 minutes and works once', async () => {
  const { code } = await startPairing({ name: 'x' });
  await db.prepare('UPDATE ext_pairings SET expires_at = extract(epoch from now())::bigint - 1').run();
  await assert.rejects(approvePairing(boss, code), { status: 404 });
});
test('the door: unknown key 401, switch off 403, not master 403, good key sets the person', async () => { /* … */ });
test('switching off mid-job: the next door request is refused', async () => { /* Review Focus 5 */ });
```

  The third test asserts the exact status codes listed above and that `req.user.id === boss.id` and `req.device.name === 'Office Chrome'` on success; a device row whose `user_id` is `other` (forced in SQL) gets 403.
- [ ] **Step 2: Run** the file. Expected: FAIL (`startPairing` not exported).
- [ ] **Step 3: Implement** `extDoor.js` as specified; mount `app.use('/api/from-extension', extDoorRoutes)` with a one-line why-comment, before `requireUser`. `billingContext` is applied inside `extDoorRoutes` after `fromExtension`, so AI cost is priced to the master as for any chat.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(browser): pair a Chrome with Reem by a code the master approves`

---

### Task 3: Extension tasks and the command channel

**Files:**
- Create: `server/browser/extEngine.js`
- Modify: `server/browser/extDoor.js` (stream, results, answer, stop routes)
- Test: `tests/browser-extension.test.js`

**Interfaces:**
- Consumes: `browser_tasks` (`surface`, `device_id`), `getSettings`.
- Produces (all keyed by task id; one open extension task per person, as on the server):
  - `openExtTask(user, device, { conversationId, goal, tabId }) → task` (status `working`, `surface 'extension'`). 409 `Reem is still working in Chrome in another chat. Stop that one first.` if the person has another open one in a different conversation; same conversation returns it.
  - `attachStream(deviceId, res)` — writes SSE `event: command` frames `{ id, taskId, tabId, op, args }` and a `: ping` comment every 15 s; a second stream for the same device closes the first. On close, starts a 20 s timer that calls `endDeviceTasks(deviceId, 'Chrome disconnected')` unless a new stream arrives.
  - `command(taskId, op, args = {}) → Promise<any>` — sends to the task's device; rejects with `Error('Chrome didn't answer in 30 seconds.')` on timeout, `Error('Chrome is not connected.')` if no stream, and with the extension's own error text when the result is `{ error }`.
  - `deliver(deviceId, { id, result?, error? })` — resolves the matching pending command; ignored if the command belongs to another device.
  - `stepExt(taskId, stepText)`, `waitForPersonExt(taskId, ask) → Promise<reply|null>` (10 min, like `waitForPerson`), `answerExt(taskId, user, reply)`, `endExtTask(taskId, status, note)`, `endDeviceTasks(deviceId, note)`, `extTaskOut(task)` (same shape as `taskOut` plus `surface: 'extension'`, `history`), `getExtTask(id)`.
  - Door routes added: `GET /stream` (SSE, holds), `POST /results {id, result|error}`, `POST /tasks/:id/answer {ok}|{done}`, `POST /tasks/:id/stop`. Each refuses a task that isn't this device's with 404.
  - Ending a task resolves any pending command with an error and any `waitForPersonExt` with `null`.
  - Wire Task 2's `DELETE /extension/devices/:id` to call `endDeviceTasks(id, 'Disconnected in Settings')` before deleting the row, and close that device's stream.
- `recoverAtBoot` in `engine.js` already stops every open task, extension ones included; no change.

- [ ] **Step 1: Write the failing tests**, driving `attachStream` with a fake response object that collects written frames and lets the test emit `close`:

```js
test('a command goes to the task's own Chrome and its answer comes back', async () => { /* two devices; only device A's stream gets the frame; deliver from B is ignored; deliver from A resolves */ });
test('no answer in 30 seconds is a plain error', async () => { /* use the injectable clock/timeout (export useForTests like engine.js) set to 50 ms; assert rejects /didn't answer/ */ });
test('the panel closed: 20 seconds later the task ends by itself and a waiting OK gets null', async () => { /* Review Focus 2: timers shortened via useForTests; assert status 'stopped', note 'Chrome disconnected', waitForPersonExt resolved null */ });
test('a new stream from the same Chrome replaces the old one and keeps the task', async () => { /* Review Focus 4 */ });
test('only the owner answers or stops; another person's task is 404', async () => {});
```

- [ ] **Step 2: Run.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `extEngine.js` with in-memory maps `streams: deviceId → res`, `pending: cmdId → { deviceId, resolve, reject, timer }`, `waits: taskId → resolve`; expose `useForTests({ commandMs, dropMs, waitMs })`. Add the door routes.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(browser): command channel between Reem and the Chrome extension`

---

### Task 4: One reader, one driver shape (server behaviour unchanged)

**Files:**
- Create: `server/browser/readPage.js` (move the `readPage` function out of `snapshot.js` verbatim, `export function readPage()`; no imports, because the extension bundles this same file)
- Modify: `server/browser/snapshot.js` (import `readPage`; split out `formatSnapshot(got, { title, url }) → { url, title, text, hasCardFields }` holding today's text layout and the 16 000-character cut)
- Create: `server/browser/drivers.js`
- Modify: `server/browser/kit.js` (every page call goes through the driver)
- Test: `tests/browser.test.js` must pass **unchanged**

**Interfaces:**
- Produces the driver shape both surfaces implement (every method async):
  `goto(url)`, `url()`, `read() → { url, title, text, hasCardFields }`, `describe(ref) → { label, role, isFormSubmit }`, `nameOf(ref) → string`, `exists(ref) → boolean`, `isPassword(ref) → boolean`, `formButton(ref) → string|null` (the label of the submit button of `ref`'s form, as `kit.js` computes it today), `click(ref)`, `type(ref, value)`, `choose(ref, value)`, `check(ref)`, `press(ref, key)`, `scroll('up'|'down')`, `screenshot() → Buffer|null`, `settle()`.
  `playwrightDriver(page)` in `drivers.js` wraps exactly today's calls (`refOf`, `describe`, `nameOf`, `settle`, `el.fill`, `selectOption` with label then value, etc.). Upload, download and login stay Playwright-only and keep using `pageOf` directly.
- Consumes: nothing new.

- [ ] **Step 1: Run** `npm test -- tests/browser.test.js` and note the pass count (Chromium installed: `npx playwright install chromium`).
- [ ] **Step 2: Implement** the move and the driver; in `kit.js` replace `pageOf(taskId)` + locator calls in `browser_open/look/act/confirm/ask_person/note` with `const drv = playwrightDriver(pageOf(taskId))`.
- [ ] **Step 3: Run** `tests/browser.test.js`. Expected: the same pass count as Step 1, zero new failures.
- [ ] **Step 4: Commit** `refactor(browser): the kit works the page through a driver`

---

### Task 5: The kit in extension mode, and the extension driver

**Files:**
- Modify: `server/browser/drivers.js` (add `extensionDriver(taskId)`)
- Modify: `server/browser/kit.js`
- Test: `tests/browser-extension.test.js`

**Interfaces:**
- Consumes: `command` (Task 3), driver shape and `formatSnapshot` (Task 4), `openExtTask`, `stepExt`, `waitForPersonExt`, `endExtTask`, `extTaskOut`, `getExtTask` (Task 3).
- Produces:
  - `extensionDriver(taskId)`: each method is `command(taskId, op, args)` with `op` equal to the method name (`'read'` returns the raw `readPage()` result plus `{ title, url }`, which the driver passes through `formatSnapshot`). `screenshot` returns `Buffer.from(base64, 'base64')`.
  - `browserKit(user, { conversationId, onCard, surface = 'server', device = null, tabId = null })`. With `surface: 'extension'`: returns null unless `isMaster(user)` and `extension_enabled` (the `browser` module and `enabled` are **not** required); `definitions` omit `browser_login` and `browser_download`, and `browser_act`'s `do` enum omits `upload`; `browser_open` opens (or reuses) the extension task with `tabId` and calls `goto`; site notes read/write `browser_ext_notes`; `browser_confirm` / `browser_ask_person` use `waitForPersonExt`; cards are `extTaskOut(...)`. The tool descriptions add one line: `You are working in the person's own Chrome, in the tab they gave you; they are already logged in.` Everything else (guard, step limit, error texts) is the same code path as the server.

- [ ] **Step 1: Write the failing tests** with a fake extension: a helper `fakeChrome(device, pages)` that attaches a fake stream and answers commands by running `readPage` and the ops inside a real Playwright page serving the same `PAGES` as `tests/browser.test.js` (skip when Chromium is missing, as that file does). This proves the extension path end to end without Chrome.

```js
test('extension mode: no login, download or upload tools; master and switch only', async () => {
  assert.equal(await browserKit(other, { surface: 'extension', onCard() {} }), null);
  await setSettings({ extension_enabled: true });
  const kit = await browserKit(boss, { surface: 'extension', device, tabId: 7, conversationId: 1, onCard() {} });
  const names = kit.definitions.map((d) => d.name);
  assert.ok(!names.includes('browser_login') && !names.includes('browser_download'));
  assert.ok(!kit.definitions.find((d) => d.name === 'browser_act').input_schema.properties.actions.items.properties.do.enum.includes('upload'));
});
test('extension mode: Search is clicked, "Submit enquiry" waits for OK, OK presses it', { skip }, async () => { /* mirror the server test at line ~155 */ });
test('extension mode: a stale number says read it again', { skip }, async () => { /* Review Focus 3: exact text "isn't on the page any more: read it again." */ });
test('extension mode: never types into a password field', { skip }, async () => {});
test('extension notes stay out of the server browser', { skip }, async () => { /* browser_note in extension mode → row in browser_ext_notes, none in browser_site_notes */ });
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new file and `tests/browser.test.js`. Expected: PASS, both.
- [ ] **Step 5: Commit** `feat(browser): Reem works a Chrome tab through the extension`

---

### Task 6: The panel's chat

**Files:**
- Modify: `server/chat.js` (`runChat`, the `kits` list)
- Modify: `server/browser/extDoor.js` (`POST /chat`)
- Test: `tests/browser-extension.test.js`

**Interfaces:**
- Consumes: `chat(req, res)`; `leaseKit(user)`; `browserKit` (Task 5).
- Produces:
  - Door route `POST /chat` (JSON body `{ text, conversationId, tabId }`, no files): sets `req.reemSurface = 'extension'`, `req.reemDevice = req.device`, `req.reemTab = Number(tabId)` and calls `chat(req, res)`. Same SSE stream as the app (`delta`, `status`, `done`, `error`, `agent`, `meta`, `browser`).
  - Exported `extensionKits(user, { conversationId, onCard, device, tabId }) → kit[]` in `server/browser/kit.js`: `[await leaseKit(user), await browserKit(user, { surface: 'extension', … })].filter(Boolean)`.
  - In `runChat`, when `req.reemSurface === 'extension'`, `kits` is `extensionKits(...)` instead of the full list (one `if` around the existing array; the rest of `runChat` unchanged). The conversation is an ordinary one, so it shows in Reem's history.

- [ ] **Step 1: Write the failing test**

```js
test('the panel's chat has only browser and lease tools', async () => {
  await setSettings({ extension_enabled: true });
  const kits = await extensionKits(boss, { conversationId: 1, onCard() {}, device, tabId: 7 });
  const names = kits.flatMap((k) => k.definitions.map((d) => d.name));
  assert.ok(names.length && names.every((n) => n.startsWith('browser_') || /lease/.test(n)), names.join(','));
});
```

  (If `leaseKit` needs saifsys config and returns null in tests, the assertion still holds on the browser tools.)
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, then the whole suite `npm test`. Expected: PASS; any failures must be the same ones `main` already has (compare by running `npm test` on `main` first).
- [ ] **Step 5: Commit** `feat(chat): a chat from Chrome uses only the browser and lease tools`

---

### Task 7: The extension's hands (service worker)

**Files:**
- Create: `reem-extension/package.json` (`"type": "module"`, scripts `dev` = `vite build --watch`, `build` = `vite build`, `test` = `node --test`; devDeps `vite`, `@vitejs/plugin-react`, `react`, `react-dom`, `tailwindcss`, `@tailwindcss/vite` at the versions in `client/package.json`)
- Create: `reem-extension/CLAUDE.md` (what it is, that it is not part of Reem's build/deploy, how to load it, the DLD rule from Global Constraints), `reem-extension/README.md` (install steps for Francis: `npm install`, `npm run build`, chrome://extensions → Developer mode → Load unpacked → `reem-extension/dist`)
- Create: `reem-extension/vite.config.js` (two inputs: `sidepanel.html` and `src/worker/index.js` → `dist/worker.js`, no hash in file names; `public/` copied)
- Create: `reem-extension/public/manifest.json` (MV3; `side_panel.default_path: "sidepanel.html"`; `background.service_worker: "worker.js"`, `type: "module"`; `permissions: ["sidePanel", "debugger", "tabs", "storage"]`; `optional_host_permissions: ["https://*/*", "http://localhost/*"]`; `action` opens the panel via `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` in the worker)
- Create: `reem-extension/src/worker/cdp.js`, `runner.js`, `tabs.js`, `index.js`
- Test: `reem-extension/tests/runner.test.js`, `reem-extension/tests/tabs.test.js`

**Interfaces:**
- Consumes: `readPage` imported from `../../../server/browser/readPage.js` (Vite bundles it: one source).
- Produces:
  - `cdp.js`: `attach(tabId)`, `detach(tabId)`, `send(tabId, method, params)` over `chrome.debugger` (protocol `1.3`), `evaluate(tabId, fn, ...args)` via `Runtime.evaluate` with `returnByValue: true, awaitPromise: true`.
  - `runner.js`: `runCommand(cmd, { cdp, tabs }) → result` for every driver op from Task 4. Rules: `click` = scroll into view by script, get the centre box by script, `highlight` (below), then `Input.dispatchMouseEvent` pressed/released at the centre; `type` = focus, select all by script, then `Input.dispatchKeyEvent` per character (`char` events; `insertText` only as a fallback for characters with no key), then fire `change`; `choose`/`check` by script with `input` + `change` events; `press` = `keyDown`/`keyUp` with the right `key`/`code`; `scroll` = `Input.dispatchMouseEvent` `mouseWheel` ±700; `screenshot` = `Page.captureScreenshot` jpeg 80; `goto` = `Page.navigate` then wait for `Page.loadEventFired` (15 s cap); `settle` = wait for `document.readyState !== 'loading'` + 600 ms. Errors are plain sentences (`[12] isn't on the page any more: read it again.`, `The tab was closed.`).
  - `highlight(tabId, ref)`: a fixed overlay `div` (pointer-events none, 2 px border, `box-shadow: 0 0 18px #a78bfa99`, gradient border #a78bfa→#f472b6, 600 ms fade) around the element, removed after; it never changes the page's own elements.
  - `tabs.js`: `JobTabs` class — `start(tabId)`, `owns(tabId)`, `follow(openerTabId, newTabId)` (adopted only when `openerTabId` is the job's current tab), `current()`, `refuse(url) → string|null` (refuses `chrome://`, `chrome-extension://`, `chromewebstore.google.com`, and Reem's own origin from storage).
  - `index.js`: listens on a `chrome.runtime` port named `reem-panel`; messages `{ type: 'command', cmd }` → `runCommand` → posts `{ type: 'result', id, result|error }`; `chrome.tabs.onCreated` → `follow`; `chrome.tabs.onRemoved` of the job tab → pending commands fail `The tab was closed.`; port `onDisconnect` → `detach` all.

- [ ] **Step 1: Write the failing tests** with `cdp` and `chrome.*` faked (plain objects recording calls):

```js
test('click scrolls, glows, then presses and releases at the centre', async () => { /* assert order of recorded calls and coordinates from the fake box */ });
test('type selects what is there and sends key events, not only insertText', async () => {});
test('a missing ref is the same sentence as on the server', async () => {});
test('a tab opened by the job tab is followed; any other tab is refused', () => { /* Review Focus 1 */ });
test('chrome:// pages, the Web Store and Reem itself are refused', () => {});
```

- [ ] **Step 2: Run** `cd reem-extension && npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npm run build`. Expected: tests PASS; `dist/` holds `manifest.json`, `worker.js`, `sidepanel.html`.
- [ ] **Step 5: Commit** `feat(reem-extension): the service worker that clicks and types in the tab`

---

### Task 8: The side panel (look A)

**Files:**
- Create: `reem-extension/sidepanel.html`, `src/panel/main.jsx`, `App.jsx`, `api.js`, `stream.js`, `Connect.jsx`, `Chat.jsx`, `Steps.jsx`, `AskCard.jsx`, `theme.css`, `public/icons/icon-{16,32,48,128}.png` (Reem's orb: conic gradient #a78bfa/#f472b6/#38bdf8 on #06050f)
- Test: `reem-extension/tests/stream.test.js`

**Interfaces:**
- Consumes: door routes from Tasks 2, 3, 6; worker port `reem-panel` (Task 7).
- Produces:
  - `stream.js`: `readSse(response, onEvent(name, data))` — parses `event:`/`data:` frames from a `fetch` body reader, ignores `:` comments, handles frames split across chunks. (EventSource can't send the key header.)
  - `api.js`: `base()` / `setBase(url)` and `key()` / `setKey(k)` in `chrome.storage.local`; `door(path, opts)` adds `X-Reem-Ext-Key`; a 401 clears the key and shows Connect.
  - The panel holds the command stream (`GET /stream`) open whenever connected, forwards each `command` to the worker port, POSTs results to `/results`, and reconnects after 2 s on drop.
  - **Connect** (no key): field "Reem's address" + Connect. On click (a user gesture): `chrome.permissions.request({ origins: [origin + '/*'] })`, `POST /pair { name: 'Chrome on ' + navigator.platform }`, show the 4-digit code large, open `origin + '/?pair=' + code` in a new tab, poll `GET /pair/:token` every 2 s until `{ key }` (save it) or 404 (show "The code ran out. Try again.").
  - **Ready**: orb + "Reem", "Working in this tab" when a job runs, otherwise the tab's title; two starters: `Read this page for me`, `Fill this form from what I tell you`.
  - **Chat**: `POST /chat { text, conversationId, tabId }` with the active tab's id; `delta` builds Reem's reply; `status` shows under the reply; `browser` events (the task card) drive **Steps** (✓ done, ● now, from `history` and `step`) and **AskCard**: `waiting_ok` → title `Press "<label>"?`, line `ask.what`, buttons OK / No → `/tasks/:id/answer {ok}`; `waiting_person` → title `Your turn`, line `ask.why`, button Done → `{ done: true }`. Footer `Step N · Stop` → `/tasks/:id/stop`. `error` → plain sentence + Try again.
  - Look A exactly as in the Global Constraints; user bubble right-aligned gradient; glass cards for steps and asks; amber-tinted border (`#fbbf2455`) on the OK card; input bar glass with a gradient round send button. Respect `prefers-reduced-motion` (no glow pulse).

- [ ] **Step 1: Write the failing test** for `readSse`: frames split mid-line across two chunks; a `: ping` comment ignored; two events in one chunk; JSON data parsed.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `stream.js`, then the panel.
- [ ] **Step 4: Run** `npm test` and `npm run build`. Expected: PASS, build succeeds.
- [ ] **Step 5: Commit** `feat(reem-extension): the side panel, Aurora glass`

---

### Task 9: Reem's side of the screen (Settings → Browser, the pair link, cards)

**Files:**
- Modify: `client/src/components/BrowserSettings.jsx`
- Modify: `client/src/App.jsx` (`?pair=1234` opens Settings → Browser with the code filled in, master only, then removes the parameter from the address)
- Modify: `client/src/components/BrowserCard.jsx`

**Interfaces:**
- Consumes: `GET/PUT /api/browser/settings` (`extension_enabled`), `GET /api/browser/extension/devices`, `POST /api/browser/extension/approve`, `DELETE /api/browser/extension/devices/:id` (Task 2).
- Produces: a "Reem in Chrome" section below the existing switch, master only: switch `extension_enabled` with the line `On: Reem can work in your own Chrome.` / `Off: the extension can't do anything.`; "Connect a Chrome" with a 4-digit code box and **Allow**, success line `Connected: <name>`; the list of connected Chromes (name, last seen in Dubai time) with **Disconnect** (confirm first). `BrowserCard` for a card with `surface === 'extension'`: no live window, no Take over; one line `Done in Chrome` plus the steps list.
- The section is on the existing Browser page, so no new Settings menu row is needed. Still check it renders in a real browser (lesson: a new row must be forwarded through `Sidebar.jsx`).

- [ ] **Step 1: Implement.**
- [ ] **Step 2: Verify** with `npm run dev`, signed in as the master: the section shows; the switch flips and survives reload; opening `http://localhost:5173/?pair=1234` lands on the section with 1234 filled in; a bad code shows `That code is wrong or has run out. Make a new one in Chrome.`; a normal user doesn't see the section.
- [ ] **Step 3: Run** `npm run build`. Expected: success.
- [ ] **Step 4: Commit** `feat(browser): connect and manage Reem in Chrome from Settings`

---

### Task 10: Try it for real, then hand over

**Files:**
- Modify: `CLAUDE.md` (a short `### reem-extension/ (not part of Reem)` section, same style as `activity-tracker/`)
- Modify: `README.md` (one paragraph under Browser)
- Add: `docs/superpowers/specs/2026-11-17-reem-chrome-extension-design.md` (still uncommitted)

- [ ] **Step 1:** Local run: `npm run dev`; turn the switch on; `cd reem-extension && npm run build`; load `dist` unpacked in Chrome; connect to `http://localhost:5173` (dev proxy serves `/api`) with the code.
- [ ] **Step 2:** On a public site (not DLD): ask `Read this page for me`, then a search that needs typing and a click. Check: steps appear live, the glow shows before each click, Chrome's debugging bar appears and goes when the job ends.
- [ ] **Step 3:** On a form with a Submit button (a test page served locally is fine): the OK card appears; No leaves it unpressed; OK presses it.
- [ ] **Step 4:** Close the panel mid-job: within 20 s the chat in Reem's app shows the job stopped.
- [ ] **Step 5:** Ask Francis for one logged-in site of his choice and run one read-only job there with him watching. **Not DLD.**
- [ ] **Step 6:** Update the docs, commit the spec, open the PR to `main`. Deploy only the server part, following CLAUDE.md (`pg_dump` first; compare live with `main`); the switch stays **off** on live until Francis turns it on. The extension itself is never deployed; Francis loads `reem-extension/dist` on his PC.
- [ ] **Step 7: Commit** `docs: Reem in Chrome`
