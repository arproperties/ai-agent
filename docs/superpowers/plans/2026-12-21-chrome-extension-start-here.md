# Reem in Chrome: start here (office PC, 2026-12-21)

Written for Francis and the Claude Code session he opens at the office. Read this first, then the two
files it names.

## What Francis wants

A Chrome extension of his own, like the Claude in Chrome extension, but one that **knows Reem's data**.
Today Claude in Chrome does not know his applications, so he has to explain every job, every time.
With Reem's own extension, the panel is a Reem chat: Reem already knows saifsys (leases, tenants,
units), the Shelf, memories, lease renewals and his workflows, and it would act in the tab he is on,
with his own logins.

The first job it is for: the DLD / RERA rental index for a lease (DLD blocks Reem's server browser with
an invisible robot check; his real Chrome passes it honestly). After that, any site he logs in to himself.

## The two documents (written in November, never built)

1. Design: `docs/superpowers/specs/2026-11-17-reem-chrome-extension-design.md` (goals, safety rules,
   approaches, why the extension is "Reem's hands" and the server does the thinking).
2. Plan: `docs/superpowers/plans/2026-11-29-reem-chrome-extension.md` (task by task, with tests).

Nothing of it exists in code yet. There is no `reem-extension/` folder.

## Before building: check the plan is still true

The plan is three weeks old. Reem changed since (Workflows, tool search in chat, and more). The first
session at the office should:

1. `git pull` on `main`, then read both documents.
2. Check what the plan builds on is still as it describes: `server/browser/` (`kit.js`, `engine.js`,
   `guard.js`, `snapshot.js`, `routes.js`, `settings.js`, `logins.js`), the chat pipeline in
   `server/chat.js` (tools now load on demand through tool search), `leaseKit` in `server/leases.js`,
   `keyHash` / `newDeviceKey` (the plan says `server/tracker.js`; the activity tracker was removed on
   2026-12-20, so these may have moved or gone: find them or write them again).
3. Write down what changed in a short note at the top of the plan, then build task by task.
4. Ask Francis for his OK on that short list before writing code (he wants a plan before building).

## Rules that still hold (from Francis)

- Master only at first, behind a switch in Settings (off by default). Open to others later by a setting.
- Never open DLD in tests until Francis says so.
- Never type a password, never solve or dodge a CAPTCHA. A one-time code, UAE Pass or CAPTCHA: Reem asks
  him and waits.
- Reem asks before anything final: submit, pay, send, delete, sign.
- The extension lives in its own folder `reem-extension/` with its own `package.json` and `CLAUDE.md`,
  never in Reem's build or deploy. This repo is public: no address, key or token in its code.
- Look "A. Aurora glass" (described in the plan). The original mockup file stayed on the home PC
  (`.superpowers/brainstorm/`), so the colours in the plan are the reference.
- Deploy by hand, only when Francis says, as `CLAUDE.md` describes.

## A cheaper path to weigh first (an opinion, not decided)

Claude in Chrome can also learn his data through a connector. Reem already has the pattern
(`aol-connector/`, `business-mail-connector/`): a small "Reem data" connector that lets his Claude in
Chrome look up leases, tenants and Shelf files, read-only. That is days of work instead of weeks,
uses the extension he already likes, and needs no extension of our own. Its limits: it runs in his
Claude account (his Claude plan, not Reem's billing), and Reem's own safety rules and per-site notes do
not apply. Talk this through with Francis before choosing.

## Prompt to paste at the office

> Read `docs/superpowers/plans/2026-12-21-chrome-extension-start-here.md`, then the design and the
> plan it names. Check them against the code as it is now and give me a short list of what changed and
> what you would do first. Also tell me plainly: the Chrome extension, or a Reem data connector for my
> Claude in Chrome, which is better for me and why. Don't build anything until I say OK.
