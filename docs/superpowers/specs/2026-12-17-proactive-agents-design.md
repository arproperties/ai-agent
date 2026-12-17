# Proactive agents and projects — design

Date: 2026-12-17. Status: plan for Francis to check. Nothing built.

## Summary (read this first)

- Every Reem **user** can create their **own** proactive agents from chat. The master's agents
  and Autonomous Agents are not touched and never mixed in.
- An agent = name + job + what it can use + **rules** + notebook (memory) + monthly budget.
- A rule = **WHEN** (any date/time, repeat, range, "when X happens", "when nothing happens")
  + **WHAT** (check, highlight, draft, email any address/CC, remind, buzz, update a project),
  set to "do it by itself" or "prepare for my OK".
- **Projects** for long work: steps, checklist per step, people, deadlines, %, daily diary.
- One **floor screen** with your agents; ask by voice ("How is Ledgerly going?"); live updates
  every 5 minutes.
- Cheap to run: AI only when something changed; cheap model for routine; budget per agent.
- First agent: **Renewal Officer** (Francis's daily hour → ~5 minutes).
  First project: **Ledgerly** (daily progress until 31 Mar).

**Next step:** Francis answers the 4 questions in section 11, then Phase 1 is built (local review
first).

## 1. The problem

Reem does a lot of work, but it feels dead. The pieces sit on different pages (Responsibilities,
Checklists, Autonomous Agents, to-do repeats), each job runs on a fixed timer, and every step
ends up waiting for a person. Francis spends about an hour a day re-reading renewal cards and
re-asking "how did we calculate this?", and if he skips a day he misses things. The "agents"
answer when asked; they do not act on their own. They are email assistants, not agents.

## 2. The goal

Any Reem user can create their own **proactive agent** from chat, any day, for any job, with no code:
it has a name and a job, works 24/7 on the server (app closed, phone off), follows any rules it is
given (any date, any time, any repeat, any event, any email address), remembers every case, raises
what is urgent at once, and reports progress until the work is done. Long work is a **project**
with steps, checklists, people and deadlines, which an agent keeps up to date every day.

## 3. The three building blocks

### 3.1 Agent
| Part | What it is |
|---|---|
| Name and job | Plain words. "Renewal Officer: watch every renewal, highlight issues, chase tenants, prepare replies." |
| What it can use | Picked from what Reem is connected to: renewals, leases, email, Shelf, saifsys, to-dos, documents, Projects, web. It never sees more than the person who made it. |
| Rules | Any number (3.3). Added, changed, paused from chat at any time. |
| What is urgent | Plain words. "A lease ending in under 30 days with no answer; a tenant mentioning RDC." |
| How freely it acts | Default per agent, overridable per rule: **do it by itself** or **prepare it for my OK**. |
| Notebook | Its memory, one page per thing it handles (a renewal, a tenant, a project step): story so far, calculations, what it promised, next step. Never re-read from scratch. |
| Budget | Monthly limit in AED/USD. At the limit it pauses and tells its owner. |

**Who makes them: each Reem user, for themselves.** These are the users' own agents, kept fully
apart from the master's. The master's existing chat agents and Autonomous Agents are **not
touched**: not changed, not merged, not moved. A user's agent belongs to that user only; other
users do not see it, and it never appears among the master's agents or in the chat router's
choice of agent.

### 3.2 Project
For work that runs for weeks or months.

| Part | What it is |
|---|---|
| Name and goal | "Ledgerly accounting software — ready for daily use by Ihtisham's team." |
| Steps | Ordered, each with a due date and its own **checklist** of points. |
| People | Who does what: owner, doer per step, reviewer, who gets reports. People can be users or any email. |
| Deadline | Whole project, plus per step. |
| Progress | % done, on time / behind, from the ticked points and the dates. |
| Agent | The agent that keeps it alive: asks for updates, ticks, chases, reports. |
| Diary | One line per day of what moved, kept for good. |

Projects are generic (accounting software, marketing, a fit-out, a research job). The existing
JVC site **Projects** module (materials, manpower, floor steps) stays as it is; a generic project
can link to it so its agent reads the site's numbers.

### 3.3 Rule = WHEN + WHAT
Completely free; Reem turns the sentence into a rule and shows it on a card before saving.

| WHEN (any of) | WHAT (any of) |
|---|---|
| A date and time — "20 Dec 09:00" | Check something and highlight issues |
| Repeating — "every Sunday 08:00", "1st of each month" | Write a draft (email, letter, report) |
| A range — "daily 18:00, 1 Jan – 31 Mar" | Send an email to **any address, any CC**, with attachments from the Shelf |
| Something happens — "a tenant replies", "a document is uploaded", "a step is ticked" | Set a reminder or to-do for anyone |
| Nothing happens — "no reply in 5 days", "no update by 18:30" | Buzz a phone, message in chat |
| Within duty hours only, or any time | Update a project (tick, note, % ) |
| | Ask a person a question and wait for the answer |

Example: "Renewal Officer, every Sunday at 09:00 email leasing@… the silent tenants; if a lease
ends in under 30 days with no answer, buzz me at once."

No rule adds the boss in CC unless someone types it. Urgent items go to whoever the agent's
owner named.

## 4. Creating from chat

1. "Create an agent called Renewal Officer" (or "Create a project: Ledgerly").
2. Reem asks only what is missing, one question at a time: job, what it can use, what is urgent,
   who gets reports (with an email box), first rules.
3. One card shows the whole agent or project; every box editable; **Save**.
4. Later: "Renewal Officer, also …", "Pause the Sunday email", "Move Ledgerly step 4 to 10 Jan".
   Each change is a card.

## 5. Where you see it: one place

### 5.1 Agents floor (central screen)
Built from today's Office screen, in 3D like the agents' 3D view:
- Every one of **your own** agents at its desk with a live state: 🟢 working, 🟡 waiting for someone, 🔴 flagged.
- A line under each: what it is doing now ("Reading Ahmed's reply, Unit 304").
- Projects as boards on the wall with their %.
- **Mic**: "What did the Renewal Officer do today?", "How is Ledgerly going?" — answered out loud.
- **Live mode**: "Keep me updated" — every 5 minutes, while the screen is open, Reem says what
  changed, until "stop".

### 5.2 Agent desk (tap an agent)
Everything about it on one page: job, rules (with next run time), notebook, projects it keeps,
today's activity feed, what needs you (one-tap decisions), cost this month, pause switch.

### 5.3 In chat
Agents speak first: "Good morning Francis — since yesterday 3 renewals changed, 1 needs you."
The "needs you" items open as cards in the chat.

## 6. Worked example A — Renewal Officer (Francis's daily hour)

- **Every morning 07:00**: goes through all renewals; updates each card's **summary** (story,
  calculation "50,000 + RERA 4% = 52,000, 4 cheques", next step, needs you or not).
- **When a tenant replies**: reads it, prepares the answer per the renewal's rules, notes it.
- **Renewal screen**: "changed since you last looked" on top, unchanged cards folded.
- **Message to Francis**: only what changed and what needs him.
- **11:00 if not opened**: reminder. **Urgent** (under 30 days, no answer; RDC mention): email
  and buzz Francis and his manager at once.
- Acts by itself only where renewals already do (reminders to silent tenants, auto renewals);
  any new tenant-facing email is "prepare for my OK" until Francis changes it.

## 7. Worked example B — Ledgerly as a project

**Create**: "Create a project: Ledgerly accounting software, finish by 31 Mar."
Reem drafts the steps; Francis edits them. Example (his to change):

| # | Step | Due | Checklist (examples) |
|---|---|---|---|
| 1 | Chart of accounts and companies | 31 Dec | accounts list agreed; group companies set; opening balances entered by hand |
| 2 | Vouchers and expenses | 15 Jan | draft vouchers; attachments; approval |
| 3 | Bank reconciliation | 31 Jan | statement import; cash coding; matching |
| 4 | VAT and corporate tax reports | 15 Feb | VAT return figures; CT schedule; checked by accountant |
| 5 | Real-books test with Ihtisham | 28 Feb | one month entered; differences listed; fixed |
| 6 | Go live | 31 Mar | backups; user logins; training |

**People**: Francis builds; Ihtisham reviews steps 4–5; the daily report goes to whatever email
Francis types.

**Agent "Ledgerly Tracker"** with rules:
- **Daily 18:00**: asks Francis in chat (or by voice) "What did you finish on Ledgerly today?" —
  one sentence back; it ticks the points, writes the diary line, updates the %.
- **Daily 18:30 if no answer**: one reminder; if still none, the day is logged "no update".
- **Daily 19:00**: progress email — done today, % overall, next step, behind or on time.
- **Every Sunday 09:00**: weekly summary with the plan for the week.
- **A step 3 days late**: urgent — buzz Francis and email the reviewer.
- **When a step is ticked fully**: tells the reviewer it is ready to check.
- Optional later: read Ledgerly's GitHub commits to tick points by itself (needs one connection,
  built once).

Ledgerly's books themselves are never touched by this agent.

## 8. How it runs 24/7 (engine)

- One server timer every minute picks due rules; events (new email, renewal change, upload,
  tick) are pushed to the agents that listen for them. Runs whether anyone is logged in or not.
- **Free checks first**: plain code decides if anything changed or anything is due. No change →
  no AI call → no cost.
- **Cheap model for routine** (reading, sorting, ticking); the stronger model only for writing a
  problem email, a report or research.
- Each agent's fixed part (job, rules, documents) is prompt-cached; it reads the notebook's
  short summary, not the full history.
- Every run is billed to the agent's owner under `billAs` with a job name, and counts toward the
  agent's budget.
- Every action is logged on the agent's desk; failed sends retry, then show as failed.

## 9. Safety

- On/off switch for the whole feature in Settings, and a pause switch per agent and per rule.
- "Do it by itself" vs "prepare for my OK" per rule; new tenant-facing emails start on "for my OK".
- An agent never sees more than its maker; external users' data stays out, as everywhere.
- Locally (not production) nothing sends unless `LOCAL_SENDING=on`, like the other timers.
- No boss in CC unless typed.
- Emails come from the company mailbox or the maker's connected mailbox (open question 1),
  signed as the agent ("Renewal Officer, Reem").

## 10. Building in phases

| Phase | What | You can then |
|---|---|---|
| 1 | Engine, agents with rules, create from chat, notebook, agent desk, budget. First agent: **Renewal Officer** with card summaries and "changed since you looked". | Stop the daily renewal hour. |
| 2 | Projects: steps, checklists, people, deadlines, diary, daily/weekly reports. First project: **Ledgerly**. | Get Ledgerly's daily progress without chasing it. |
| 3 | Agents floor (3D) with voice questions and 5-minute live mode. | See and ask everything from one screen. |
| 4 | Later, only if wanted: let a user's own Checklists and to-do repeats show inside their agents and projects. The master's agents, Autonomous Agents and Responsibilities stay as they are. | Fewer places for users to look. |

Each phase: local review first, tests, boss test for any chat change, then live.

## 11. Open questions

1. Which mailbox sends agent emails: company mailbox, or the maker's own connected mailbox?
2. Which users get it first: everyone, or only those given a new module ("My agents", off by
   default, granted per person like the other modules; never for external users)?
3. Ledgerly progress: Francis's daily one-line answer only, or also connect GitHub later?
4. Monthly budget to start with per agent (e.g. $20)?
