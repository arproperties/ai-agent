# Reem, the next level: from "email helper" to chief of staff

Date: 2026-12-09 · Status: plan, waiting for Francis's OK · Nothing built, nothing pushed.

## 1. The problem

The boss showed Reem to someone and called it "a simple AI assistant with email". He is
wrong about what Reem does, but right about what Reem *shows*:

- Reem already runs lease renewals by email, watches documents for expiry, files mail,
  writes drafts, keeps case folders, reads saifsys live, runs Autonomous Agents and has a
  virtual office of employees working all day.
- But when you open it you see a quiet chat box: "Hi Francis, ask anything". An empty
  chat box reads as "a chatbot". All the work happens out of sight.

**Reem waits to be asked. A chief of staff doesn't.** The fix is not more features; it is
making the work Reem already does visible, every time the app opens, and letting Reem
speak first.

## 2. What the research says

From current writing on AI executive assistants and agent design (Dec 2026):

1. **Proactive beats reactive.** What separates an assistant from a chatbot is that it runs on
   its own schedule, watches the inbox and commitments, and brings things up unasked.
2. **The morning briefing is the core moment:** overnight mail, today's calendar, open
   actions, each with a recommended next step and where it came from.
3. **Inbox triage = "the 5 that need a human" out of 200**, each with a draft ready, and
   anything sensitive sent only after approval.
4. **Separate "what I did" from "what I suggest".** Show what the agent did and why, and keep
   advice apart from actions taken.
5. **Interruptions only when urgent.** Non-urgent pop-ups annoy; urgency is what makes an
   interruption welcome.
6. **Trust is a dial per action type.** For example, sorting mail can be automatic while sending
   mail needs approval. Start low, raise it as trust grows. The one thing users never forgive:
   sending without showing first.
7. Property management tools now sell exactly this: alerts on renewals, rent patterns,
   owner summaries. But an assistant that is not wired to the core system (saifsys for us)
   only creates double work. Reem already is wired in; that is our advantage.

## 3. The vision in one line

**Open Reem, and it greets you, tells you what it did while you were away, what needs
you, and what to do next. Then it keeps you posted all day, only when it matters.**

Everything stays in the one chat screen (no new pages, no forms).

## 4. What the boss sees (the target)

On opening the app, in the chat, as Reem's first message:

> **Good morning, boss.** ☀️ Tuesday 9 Dec · 3 things need you today.
>
> 📩 **Inbox: 23 new since last night, 3 need you**
> 1. **Shyam, Park Place 401:** disputes the 5% increase. *[See draft reply]*
> 2. **Emirates NBD:** signature needed for the cheque book. *[Open]*
> 3. **Lawyer, case 2026/118:** hearing moved to 14 Dec. *[Add to calendar]*
>
> *20 others are for your info.* *[Show]*
>
> ✅ **While you were away, your team at Reem:**
> Renewals officer sent 3 offers, 1 tenant agreed · Mail clerk filed 41 emails ·
> Documents officer warned PRO about 2 visas · Secretary drafted 4 replies
>
> ⏳ **Waiting for you:** 4 drafts to approve · 1 report note · 2 renewals stuck
>
> 📅 **Today:** 2 to-dos due · Trade licence expires in 12 days · 3 ARS arrivals
>
> 💡 **My suggestion:** Answer Shyam first; his lease ends in 45 days.
>
> *[Approve drafts] [What needs me most?] [Show me the office]*

Every line is tappable and opens the thing itself. Numbers come straight from the data
(no AI guessing). AI only writes the greeting, the one-line email summaries and the
suggestion.

Then, during the day, when something important happens, Reem says it in the chat (and on
the phone if the app is closed):

> 🔔 **Tenant 401 just agreed to AED 44,600.** Shall I prepare the renewal in saifsys? *[Yes] [Later]*

## 5. The plan, in phases

Each phase is shippable alone, behind a Settings switch (master only at first), and
needs your OK before it is pushed.

### Phase 1: "Reem speaks first" (the briefing) — biggest effect, mostly existing data

**What:** the greeting and briefing card on the home screen, built from what Reem
already stores.

| Section | Comes from (already built) |
|---|---|
| Greeting by Dubai time (morning / afternoon / evening / late night) and name or "boss" | `dubaiHour()` |
| While you were away | `office.js` `dayWork()`: every employee's work since the last visit, grouped and counted |
| Waiting for you | `needsYou.js` + renewals needing you (`waiting`, `dispute`, `papers_ok`) + report notes (`report_checks` waiting) |
| Today | `dueTodos`, `dueRoutines`, `expiringDocuments`, meetings, ARS `summary` (arrivals, departures, occupancy, balances), maintenance overdue, recurring payments due this month |
| Shared inbox and Tenant care today | `mail_log` (already has a one-line reason per email), `tenant_asks` |
| My suggestion | one small AI call over the counts above: "what matters most today" |

**New pieces:**
- `server/briefing.js`: one route `GET /api/briefing` that gathers all of the above in
  parallel (plain SQL plus the saifsys reads, no AI except the greeting and suggestion
  lines), remembers when the master last saw it ("since last night" / "since 2 pm").
- `client/src/components/BriefingCard.jsx`: shown on the empty chat screen in place of the
  quiet "Hi Francis". Sections fold, every line taps through to its screen (the
  `/?renewals=12`-style links already exist).
- Settings switch: **Briefing on open** (on/off), and the greeting word ("boss" or the name).

**Cost:** about one small Haiku call per opening, cached for 30 minutes. A few cents a day.

### Phase 2: the inbox, sorted for you (the boss's daily question)

**What:** Reem reads the boss's own mailbox in the background and sorts every new email:

| Group | Meaning | Reem does |
|---|---|---|
| **Needs you** | someone waits for his answer, money, legal, deadlines, a tenant problem | top of the briefing, one-line summary, draft reply on tap |
| **For your info** | receipts, updates, copies | one line each, folded |
| **Ignore** | newsletters, promotions, auto-mails | hidden, counted |

**New pieces:**
- A background job every 5 minutes (under `billAs`, only when "sending" is on) that fetches
  *only new envelopes and a short preview* of the master's mailbox (cheaper than today's
  `recentInbox`), remembers the last one seen, and stores them in a new table
  `inbox_items` (id, from, subject, at, preview, group, reason, urgent, state).
  Add the table to `TABLES` in `tests/helpers/db.js`.
- Sorting with the cheap model (Haiku 4.5, as mail routing already does), in batches.
  Knows our world: tenants (saifsys directory), lawyers and case parties (case folders),
  banks, staff, saifsys notices.
- A chat tool so "anything new? / what needs me?" is answered in seconds from the table,
  not by re-reading the mailbox.
- **Draft reply only on tap** (not for every email) using the existing draft card, so it is
  never sent without his approval.
- **Learns from him:** "not important" on an email → Reem remembers that sender as FYI.
  "Always tell me about X" → that sender is always Needs you.
- **Urgent = phone notification right away** (legal deadline, bounced cheque, angry tenant,
  bank). Everything else waits for the briefing. Quiet hours at night.

**Cost:** Haiku sorting at ~100 emails a day is well under a dollar a day. Measured on
real mail before switching on.

**Trust:** first week **read-only**: it sorts and shows, nothing else. You check that
the sorting is right before we let it do more.

### Phase 3: Reem keeps you posted, live

**What:** the home screen stays alive while open, and Reem brings things up as they happen.

- Moments that matter, said in the chat: a tenant agreed or disputed, an urgent email,
  a document entering its last 14 days, a report late, an Autonomous Agent's finding,
  a draft waiting more than a day.
- The briefing refreshes itself (counts tick up as the office works); a small "live" dot.
- **Urgency only** for pop-ups and pushes; everything else collects quietly into the next
  briefing.
- **The 6 pm "end of day" report** (office step 2, already planned): what each employee did,
  what's left for tomorrow, in one message.

### Phase 4: the business pulse (needs saifsys work)

**What:** the numbers a boss of a property company actually lives on, which saifsys has
but does not yet give Reem:

- **Cheques due this week and bounced cheques**, across all leases.
- **Rent collection this month**: collected vs expected, by building.
- **Occupancy** for long-term buildings (ARS already has it).
- **Expired leases nobody has dealt with** (now accurate after this week's fix).

**New pieces:** three read-only actions on the saifsys side (`realestate`: `cheques_due`,
`collection`, `occupancy`), and their lines in the briefing. Needs the saifsys repo
change and its own deploy.

**Plus a weekly owner summary**: Sunday morning, one page (PDF or email) for the boss:
the week's money, leases, documents and what Reem's team did. This is the thing he can
forward to others.

### Phase 5: the "wow" layer (for demos)

- **"What can you do?" tour:** one tap, Reem walks through its own abilities using today's
  real numbers (renewals running, documents watched, mail sorted). Built for showing
  visitors exactly what the boss could not show.
- **Spoken greeting (opt-in):** "Good morning boss, three things need you today." `tts.js`
  already exists.
- **Autonomy dial in Settings**, per kind of action: sort mail (auto), draft replies (auto),
  send replies (always ask), saifsys changes (always ask). Makes the trust visible.

## 6. Order and size

| Phase | Effect on the boss | Work | Needs |
|---|---|---|---|
| 1 Briefing | very high | small to medium | your OK |
| 2 Inbox sorted | very high (his daily question) | medium | your OK, boss's mailbox connected in Reem |
| 3 Live updates + 6 pm report | high | medium | your OK |
| 4 Business pulse + weekly summary | high | medium | saifsys change and deploy |
| 5 Tour, voice, autonomy dial | demo effect | small each | your OK |

**Suggestion:** build 1 and 2 together as "Reem's briefing" and show the boss that. It
answers his daily question and changes the first five seconds of every visit.

## 7. Rules this plan keeps

- Everything in the one chat screen; no new forms or pages.
- Every feature has its own Settings switch, never only `.env`.
- Nothing is sent to anyone without approval. Sorting and showing are automatic; sending is not.
- Works by itself: no manual steps for the boss.
- Off by default locally (real people's data); background jobs under `billAs`.
- Cost measured on real data before switching on.
- Master only at first; later, a smaller briefing for each staff member on their own modules.

## 8. How we show the boss (the demo)

1. Open Reem in the morning on his phone: the greeting and his 3 emails that need him.
2. Tap the first: the summary and a draft reply, ready. He approves, it's sent.
3. Scroll: "while you were away, your team…": the renewals officer's offers, the
   documents officer's warnings.
4. Ask "what needs me most?" and get an answer in seconds.
5. Later in the day, his phone buzzes: "Tenant 401 agreed."
6. Tap "What can you do?" in front of the visitor.

## 9. Questions for Francis before building

1. Is the boss the master user in Reem, and is **his** mailbox (the one he asks about) connected
   under Email? Or is it a different mailbox?
2. Greeting: "boss", his name, or both ("Good morning, Mr. Amran")?
3. What counts as **urgent** for him? (Proposed: legal, bank, bounced cheque, tenant dispute,
   anything from the owner.)
4. Phase 4 needs a saifsys deploy: OK to plan that side too?
