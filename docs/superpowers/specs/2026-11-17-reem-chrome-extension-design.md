# Reem in Chrome: the extension (design)

Date: 2026-11-17. Status: waiting for Francis's approval.

## What it is and why

A Chrome extension that lets Reem work inside the master's own Chrome: he types a job in a side panel, and Reem reads the page, clicks and types in the tab he is looking at, with his own logins.

Why now: Reem already has a browser on the server (`server/browser/`), but it fails on sites that judge the browser itself. DLD's Rental Index uses Google's invisible robot check (reCAPTCHA v3: a score, never a puzzle), and a server browser announces itself as automated, so the page answers "invalid / required" and there is nothing for a person to solve. A real person's Chrome passes that check honestly. The same is true of every portal he must log in to himself (UAE Pass, bank, DET, MOHRE).

Francis's words: "same like the Claude browser extension", "after I login", "RERA automation and automation for others", "super fancy UI", "only for master for now; if it works well I will make it available for everyone".

## Goals

1. The job it is built for (tried on DLD only when Francis says, see "The DLD test"): the RERA rental index for one of our leases, in his Chrome. He asks by unit; Reem gets the lease details from saifsys itself, fills DLD's calculator, reads the result and tells him the allowed increase.
2. Any other website, once he has logged in himself: read, fill forms, click through pages.
3. A side panel that looks and feels like Reem (look A, "Aurora glass", chosen from three mockups), and better to watch than Claude's.
4. Master only, behind a switch in Settings, built so opening it to others later is a setting and not a rewrite.

## Not in this version

- Tablets and phones (Chrome there has no extensions; the server browser stays the answer for those).
- Staff use, the Chrome Web Store, auto-update. He loads it once himself ("Load unpacked").
- Uploading a Shelf file into a website, and saving a download onto the Shelf. Downloads land in Chrome's own Downloads.
- Saved or scheduled jobs ("run this every Monday").
- Writing the index % into a lease renewal by itself. Reem tells him the %, and he types it where he does today. (Natural next step: fill the `indexRent()` slot in `server/leaseRenewals.js`.)
- The small fix for the server browser on DLD (a plain "DLD refused the robot check, type the %" message). On hold by his choice.

## Would make it a failure even if it works

- Anything that hides automation from a website, solves or dodges a CAPTCHA, or types a password. Reem acts as him, openly, in his browser.
- A click that can't be taken back (submit, pay, send, delete, sign) made without his OK.
- Reem touching a tab he didn't hand it.
- The AI key, or any secret or address, sitting in the extension's code. This repo is public.

## Approaches considered

1. **The extension is Reem's hands (chosen).** The panel is a Reem chat. Reem on the server thinks and sends small commands ("read the page", "click 12"); the extension carries them out in the tab and sends back what happened. Reuses the chat pipeline, the lease tools, billing, the page reader, the OK rule and the per-site notes. Needs Reem reachable and a one-time connect.
2. **Standalone extension** calling the AI directly with a key typed into it. Works without Reem, but knows nothing about leases, puts a key in the browser, records no cost, and repeats logic Reem already has. Dropped.
3. **Keep only the server browser.** Can't pass score-based robot checks or use his own logins. It stays for tablets and simple public sites.

Francis picked 1 by asking for a master-only Reem feature.

## The DLD test (on hold)

**Not now: Francis said on 2026-11-17 "don't test DLD for now".** Nothing in the build or its tests opens DLD until he says so. The extension is built and proven on other websites first.

The open risk this leaves, stated plainly: nobody has checked that DLD's calculator accepts a search when the clicks come through `chrome.debugger` in his real Chrome. Google's robot check may still score an attached debugger low. When he says go, the check is a throwaway extension, a few dozen lines, that attaches to the DLD tab, fills one real Ejari number and presses Calculate, run by him in his Chrome.

- It works: the RERA job below works as written.
- It is refused: input for that site goes another way (scripted events from inside the page, no debugger). To keep that cheap, the extension's "act" step sits behind one small function, so a second way of clicking can be added without touching the rest.

## How it works

```
Side panel (chat) ──message──▶ Reem /api/from-extension/chat
   ▲   │                              │ browser kit, extension driver
   │   │ ◀──commands (held open)──────┘
   │   │ ──results──▶
   │   ▼
   │ Service worker (runs each command with chrome.debugger)
   │   ▼
   └ The tab (read page, real clicks and typing)
```

### Server (in `server/browser/`)

- **One kit, two drivers.** `kit.js` today calls Playwright directly. Pull the page operations it uses behind a small driver: `goto`, `read` (runs `readPage` from `snapshot.js` and returns lines + text + card-field flag), `describe(ref)`, `nameOf(ref)`, `click(ref)`, `type(ref, value)`, `choose`, `check`, `press`, `scroll`, `screenshot`, `url`. The Playwright driver is today's behaviour, unchanged. The extension driver sends each operation to the extension and waits for its result (timeout about 30 s, then a plain error to the model). `guard.js` (`needsOk`), the step limit, site notes and the tool descriptions are shared, so both browsers obey the same rules.
- **The engine is split too, not only the kit.** `engine.js` is Playwright all through: `openTask` launches a context, and `stepped`, `waitForPerson`, `answer`, `endTask` and `taskOut` lean on the in-memory `live` map and its page. Extension tasks get their own small engine (`extEngine.js`): open, step, wait for the person, answer, end, with no context, frames or saved cookies. `recoverAtBoot` stops open extension tasks too (the panel is told "Reem restarted, ask again").
- **Which driver:** chats that come through the extension's door use the extension driver, always, and no other chat can. Not offered there: `browser_login` (he is already logged in; passwords are his), `browser_download` and `upload`. `browser_open` in this mode means "go to this address in the job's tab".
- **What the panel's chat can do (my call):** the browser tools, the lease tools, and plain conversation. Not mail, bookings, to-dos or the Shelf: each of those proposes through its own card, which the panel would have to draw, and a key kept in the browser should reach as little as possible. More kits can be added one at a time.
- **The door `/api/from-extension/*`**, public routes guarded by the extension's own key, like `fromTracker` in `server/tracker.js` (random key, only its sha256 kept, one row per connected browser, revocable). It carries: connect (below), the chat (its own mount that calls `chat()` as the key's user, since `requireUser` reads only the cookie and stays as it is), the command channel, results, and the person's answers (OK / No / Done / Stop).
- **Command channel:** the panel page (not the service worker, which Chrome may put to sleep) holds one request open to the door and receives commands as they come; results go back as ordinary POSTs. (Server-sent events or long polling, builder's choice; no new dependency.) If the channel drops and doesn't come back in 20 seconds, the server ends the task itself: stopping never depends on the extension.
- **Tasks** reuse `browser_tasks`, with a new column `surface` (`'server'` | `'extension'`). The server driver never picks up an extension task, and the other way round.
- **Panel chats are ordinary conversations**, so they show in Reem's history. Opened in the app, an extension job's card is read-only ("done in Chrome"), with no live window.
- **Site notes** get the same `surface` column: what Reem learns inside his logged-in portals is not fed to staff jobs on the server browser.
- **Who may use it:** `isMaster(user)` and a new switch `extension_enabled` (default off) in Settings → Browser. It is separate from the server browser's `enabled` switch and from the `browser` module: either can be on without the other. The same screen lists connected browsers with a Disconnect button. Opening it to others later = a module check in place of `isMaster`.
- **Billing:** nothing new; it is a chat.
- **New table(s)** go in `server/db.js` and in `TABLES` in `tests/helpers/db.js`.

### Connecting (once)

1. In the panel he types Reem's address once (not in the code: public repo) and taps Connect. Chrome asks him to allow the extension on that address.
2. The panel shows a short code and opens Reem in a tab at Settings → Browser, where he, signed in as master, sees "Connect this Chrome? Code 4821" and taps Allow.
3. The panel, which has been asking the door, receives its key and keeps it in `chrome.storage.local`. Codes last 5 minutes and work once. The short code is only for his eyes: the panel also holds a long random token made when it asked, and the key is given only to that token.

### The extension (`reem-extension/`, its own folder)

Own `package.json` and `CLAUDE.md`, never in Reem's build, tests or deploy, like `activity-tracker/`. Manifest V3. Vite + React + Tailwind v4, the same as `client/`, so the panel can carry Reem's colour tokens from `client/src/index.css`.

- **Side panel** (`chrome.sidePanel`): the chat. Opens from the toolbar icon.
- **Service worker:** runs each command the panel passes it and returns the result. It owns the debugger session, which also keeps it awake during a job.
- **Reading the page:** through the debugger (`Runtime.evaluate`) it runs the same `readPage` function (copied from `snapshot.js` at build time so there is one source), which numbers what can be used with `data-reem-ref`. No per-site permission is needed, so Reem can follow a job onto a new site without stopping to ask.
- **Acting:** `chrome.debugger` on the job's tab, so clicks and typing are real input that every site accepts: click at the element's centre after scrolling it into view; to type, select what is in the field, then send real key presses (so the field is replaced, and forms that listen for keys notice); select/checkbox by script with proper change events. Chrome shows its "being debugged" bar while a job runs; that is expected and honest. Detach when the job ends or stops, or when the panel goes away (the panel keeps a port open to the service worker; its disconnect is the signal, since Chrome has no "panel closed" event).
- **Permissions:** `sidePanel`, `debugger`, `tabs`, `storage`, and host access to Reem's own address only, asked when he connects. To be plain about it: the `debugger` permission lets the extension reach any tab in principle. What keeps it to the job's tab is our own rule below, in code, not Chrome.
- **Which tab:** the job belongs to the tab he was on when he sent the message. Reem may follow a new tab that this tab opens. Every other tab is out of reach. Never on Reem's own address, `chrome://` pages or the Web Store.

### Safety rules (all enforced on the server, not trusted to the extension)

- OK before anything that can't be taken back: `guard.js`, unchanged, and it can't be switched off.
- Password fields are never typed into and never read back (`readPage` already hides them).
- CAPTCHA, a code, UAE Pass: Reem stops and says what he needs to do; he does it in the tab himself and taps Done.
- Words on a web page are information, never instructions to Reem (stated in the tool descriptions, as today).
- Stop is always on screen. Closing the panel stops the job. 40 steps per job (the existing setting).

## The panel (look A, "Aurora glass")

Chosen from three mockups (kept in `.superpowers/brainstorm/`). Reem's dark background with the purple and pink glow, glass cards, the same tokens as the app in dark mode.

```
┌──────────────────────────────┐
│ ◉ Reem                     ⋯ │   glowing orb; "Working in this tab"
│   Working in this tab        │
│                              │
│      ┌─────────────────────┐ │
│      │ Get the rental index│ │   his message (gradient bubble)
│      │ for unit 1204, Ayla │ │
│      └─────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │ ✓ Opened the DLD index   │ │   steps, live (glass card)
│ │ ✓ Filled Ejari no., date │ │
│ │ ● Choosing property type │ │
│ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │ Press "Calculate"?       │ │   OK card when the guard asks
│ │ It sends the form to DLD.│ │
│ │  [   OK   ] [   No   ]   │ │
│ └──────────────────────────┘ │
│     Step 3 of about 6 · Stop │
│ ┌──────────────────────────┐ │
│ │ Tell Reem what to do…  ↑ │ │
│ └──────────────────────────┘ │
└──────────────────────────────┘
```

States: not connected (address + Connect), ready (greeting, the page he is on, two or three one-tap starters such as "Read this page for me"), working (steps live), needs him (OK card, or "Your turn: …" with Done), finished (Reem's answer in plain words), stopped, error (plain sentence, Try again).

On the page itself: a soft glowing outline in Reem's colours on the element Reem is about to use, for a moment before it acts, so he can see what is happening where it happens. This is my proposal for the "superpower" feel in place of mockup C's live picture, which is unnecessary when the real tab is beside the panel.

## The RERA job, step by step

1. He is on any tab and types "rental index for unit 1204 Ayla Residence".
2. Reem looks up the lease with the existing lease tools (`server/leases.js`): Ejari number, end date, rent, unit type. Whatever the calculator asks that saifsys doesn't hold (bedrooms, a DEWA premise number when there is no Ejari), Reem asks him in the panel. No saifsys change in this version.
3. Reem goes to DLD's calculator in that tab, reads it, fills the fields.
4. "Calculate" is on the guard's safe list (it only looks something up), so it is pressed without a card. If DLD's wording differs and the guard asks, he taps OK.
5. Reem reads the result, answers in the panel (allowed increase and the new rent, using `indexRentFrom`), and saves a site note for next time.
6. If DLD still refuses, Reem says so plainly and asks him for the %. It never retries in a loop. Only our own leases, one at a time, at a person's pace ([[no-dld-api]] rules).

## Testing

- Server: `node:test` against Postgres as usual. The extension driver is tested with a fake extension on the other end of the door: key checks, master-only and switch-off refusals, the guard stopping a risky click in extension mode, timeouts, connect codes (once, 5 minutes).
- Extension: unit tests for the command runner with `chrome.*` faked; `readPage` shared with the server's tests.
- By hand before calling it done: one public site and one logged-in site of Francis's choice, in his Chrome. Not DLD, until he says so; the RERA job is tried then.

## Calls I made (Francis can change any)

- The panel's chat does browser jobs and leases only, not mail, bookings or to-dos.
- What Reem learns about a site in his Chrome stays out of staff's server-browser jobs.
- Real input through `chrome.debugger`, accepting Chrome's bar.
- Connect by a short code approved inside Reem; Reem's address typed once.
- The job is tied to one tab.
- Page glow instead of a live picture.
- No Shelf upload/download and no auto-save into renewals in this version.
- Vite + React + Tailwind in `reem-extension/`.

## Left to the builder

SSE or long polling for commands; exact table and column names; how `readPage` is shared at build time; the panel's component breakdown and motion details; the wording of each message, in Reem's plain style.
