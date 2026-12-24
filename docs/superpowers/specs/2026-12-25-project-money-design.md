# Project money: contractors, payments, milestones and LPOs, by chat

Date: 25 Dec 2026 · Status: **plan only, nothing built**, waiting for Francis's OK.

## Why

A building project's money is spread over a contract, a BOQ, payment applications, invoices,
bank receipts and LPOs. Kept in chat alone it goes wrong over time: totals are guessed, an
invoice number is used twice, a payment has no proof, a correction a month later is lost.
Workflows (a flat list of steps) cannot hold it, and Francis does not want a second app with
forms. So the project agent keeps exact records behind the chat, and one page shows them.

Construction-App (separate repo, `arproperties/Construction-App`) already worked out the money
rules for the same project. It is used here as the **blueprint only**: nothing is imported from
it, and it is not changed. Reem's own Projects code (deliveries, stock, manpower, progress,
issues, plans) is not changed either; this sits beside it.

## The feel (Francis's rules)

- **Chat first, no forms.** Everything goes in by talking or sending a file: "paid the
  contractor 250k today, receipt attached", "here is invoice SCH/11", "LPO for 20,000 blocks".
- **One small card, one tap.** Reem reads the message or file, shows what it understood
  (amount, date, contractor, invoice, milestone) and saves on Save. Money is never written
  without the tap. Anything unclear is one question on the card, not a form.
- **The boss changes nothing in his habits.** In his normal chat, "how much is left for the
  contractor?" is routed to the project agent and answered from the records.
- **Numbers come from code, never from the model.** The model reads files and words; adding
  up, retention, advance left and warnings are plain code, tested.
- **One page to look at.** A menu row opens the project page: the picture on the left, the
  chat on the right. Nothing on it is typed into.

## What is recorded (all new tables, nothing old altered)

| Record | What it holds | Comes from |
|---|---|---|
| Contract | contractor, scope, value (excl. VAT), VAT %, retention %, advance %, payment terms, delay penalty, start rule and duration, handover dates, the file | the contract PDF, read once |
| BOQ line | section, item, unit, qty, rate, amount | the BOQ PDF, read once; sums checked in code |
| Milestone | title, amount, target date, % done, optional sub-milestones (one level) | said in chat or read from the contract/BOQ |
| Bill | the contractor's invoice or payment application: number, date, work done to date, retention, advance taken back, previous certified, VAT, total, the file | the invoice PDF or photo |
| Payment | date, amount as paid, method, bank reference, the receipt, which bill(s) it pays | the bank receipt, or said in chat |
| Payment link | which milestone(s) a payment was for, in AED | said in chat, any time later |
| LPO | supplier, number, lines, status (asked → approved → ordered → partly / fully delivered) | said in chat; deliveries already recorded in Projects are matched to it |
| Note | anything else that matters (a promise, an agreed change, a dispute) with its source | chat |

Every record keeps where it came from (the message or the file) so any number can be traced
back and opened.

## Rules taken from the blueprint

- The advance is recorded in full (advance + VAT), never the invoice's "net after previously
  received".
- Retention held is money we keep, never a payable; it becomes claimable only by the handover
  dates.
- A payment is taken as paid: only the VAT inside it is worked out. Advance taken back and
  retention are never guessed for old payments.
- Payments can come in any order and be linked to bills or milestones later. Unlinked ones
  still count, and are pointed out.
- Milestone totals count only main milestones (subs are inside them).

## Warnings (code, shown on the page and by the morning check)

- An invoice number used twice, or two bills for the same certificate.
- A bill whose own figures do not add up (work done × terms ≠ the total, words ≠ figures).
- A bill with no payment, or a payment with no bill or no receipt.
- Paid more than certified, or more than the contract value.
- A correction invoice (supplementary) that points to an earlier one, shown together.
- Two contract files for the same job that differ on terms (penalty, payment %, dates):
  Reem asks which one applies and does not mix them.
- An LPO late, or delivered short.

## The project page

A row in the menu, **Projects**, for those who can see project money. Full width, like Lease
renewals; on a phone the chat is a tab.

- Left: each contractor with contract, billed, paid, advance left, retention held, still due;
  milestones with %; bills with their payment proof; open LPOs; the warnings.
  Tap a number to see the records behind it and open their files. Read only.
- Right: the chat with the project agent, the same chat as anywhere else in Reem.

## Who sees it

- Decided 25 Dec: **the master (the boss), Francis and Tauqeer** see project money, through the
  new **Project money** module. Nobody else: store keepers and site staff keep what they have
  today and never see money.
- All three may **record payments** (by chat, with the card's tap).
- The AI acts with the chatting person's rights; it never pays, approves, sends or deletes.

## Steps (each one usable on its own; Francis checks each locally before the next)

1. **Contracts and payments.** Tables, the kit tools (read a contract, read a bill, record a
   payment, link it), the cards, the totals and warnings in code, with tests. The test case is
   the JVC School files, kept outside the repo.
2. **The project page** and the menu row.
3. **Milestones** and linking payments to them.
4. **LPOs**, matched to the deliveries Projects already records.
5. **Morning check** (only when Francis switches it on): a short note to Francis only, when
   something needs him; nothing is ever emailed to a contractor.
6. **Bring in the earlier records** from the Construction-App backup, only if Francis wants.

## Safe for what exists

- New tables and new files only. Projects, Workflows, case folders and every agent stay as
  they are; the project agent only gets extra tools.
- The new module is off for everyone until ticked.
- Built on a branch; nothing merged or deployed until Francis has tried it locally.
- Reading files is paid once per file (kept), and only from a tap, never on page load.
- This repo is public: no contract figures, names or files go into code or tests.

## Decided / on hold

- Who sees and records project money: the boss, Francis, Tauqeer (25 Dec).
- Maintenance requests: **on hold**. Ask Francis again once step 1 is in use.
