# Workflows — design

Date: 2026-12-20. Agreed with Francis in chat. Built locally first; live only after his OK.

**What.** One goal with steps, followed until it is finished ("I'm leaving my flat": notice, SEWA bill,
NOC, keys, deposit). Steps are done, skipped, added and moved in any order. Each has notes, a date,
files and a state (to do / waiting for someone / done / skipped).

**Who.** Module `workflows`: the master has it and ticks it for others. A workflow is seen only by its
maker; the module's description tells the master so. Never external people.

**Approaches.**
1. A hidden feature: dropped, the master must know it exists.
2. Part of the chat: dropped, he wants it apart from the normal chat.
3. Extend To-do: a to-do has no goal, files or waiting.
4. Its own screen behind a module: **chosen**.

**Email.** The mailbox connected under Email is the default From and is not changed in any way
(`imap_accounts` is only read). Other mailboxes (Gmail…) are connected inside Workflows, in
`workflow_accounts`, used by nothing else. Each workflow remembers its From; it can be changed before
sending. Nothing is sent without a tap on Send. A mailbox an open workflow uses cannot be removed, so
a personal email never quietly falls back to the company address.

**AI cost.** The cheap model, only on a tap: suggest the steps, "what next?", write an email draft.
$1 a month per person; past it only those three stop. Ticking, reminders, files and history are plain
code.

**Reminders.** One buzz a day per person at 09:00 Dubai, only when something is due, overdue, or has
been waiting on someone for 5 days. Not off production (`LOCAL_SENDING=on` to test).

**Talking to it (added 2026-12-20, agreed with Francis: text answers only).** The chat's own box sits
at the bottom of a workflow: mic, typing, files. They say what happened; the model names the changes as
JSON and plain code makes them. Considered: opening it in the normal chat (dropped, he wants it apart) and
a full tool loop (dropped, slower and dearer for the same result).
- Small changes happen at once, with the list of what really changed and an Undo. Undo refuses when the
  same thing was changed again since.
- Removing a step and finishing ask first. An email is only a draft. Nothing is sent.
- Kept in `workflow_talk`, seen only by the maker. It counts towards the same $1 a month; turning voice
  into text is billed as it is in chat.
- On the list, the same box starts a new workflow from a spoken goal.

**Like a Claude project (added 2026-12-21, his request: "many chats under the same workflow, with its own memory").**
- A workflow holds many chats (`workflow_chats`). Each has its own words; all share the steps, the memory
  (`workflow_memory`) and the files. Nothing of it reaches the normal chats.
- Memory: Reem saves names, numbers, terms and decisions as it goes; the person can add, change or remove
  any of it, and Undo covers what Reem changed.
- Files are read once (text, Word, PDF; pictures and scans by the AI, a scan up to 12 pages) and kept as
  text. Short ones are always shown to the model; a long one is opened when needed, by the parts that
  have the words looked for.
- Screen: the chat in the middle, the chats on the left where there is room, steps / files / memory /
  more on the right; on a phone, tabs.

**Not in this part.** Reading replies from the mailbox and ticking steps from them.
