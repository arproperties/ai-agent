# Mini-apps inside Reem — design

Date: 2026-12-27. Agreed with Francis in chat ("go with your suggestion and please complete the job").
Built locally first, then shipped the usual way.

## Why

Staff keep asking for new software (a construction tracker, a material request, a case tracker).
Each one costs Francis a build, a check and wiring into Reem. Mini-apps let a person make such an
app themselves by talking to Reem, so one engine serves every app.

## What Francis decided

- **Projects and Workflows stay exactly as they are.** Mini-apps is a new, separate module.
- **Who makes apps:** anyone the master ticks the module for, the master included. No tick, no
  "New app" button. It uses the same People → Modules ticks as every other module.
- **Sharing:** the maker shares an app with chosen people. Everyone works on the same app and the
  same data (never a copy). Each person has their own chats inside it.
- **Changing the app:** only its maker. Others only use it (add data, chat, move their steps).
- **The master** sees every app's dashboard and data (a report view) but cannot change the app.
- **Roles and steps are in the first version**, e.g. material request: storekeeper asks → admin
  approves → accountant pays → storekeeper receives. Each step belongs to a role; only that role
  (or the maker) moves it; the next role is buzzed.
- **Automations:** "when this happens → do that". They start when someone says it in a chat
  ("delivery didn't come") or on their own when a date passes and nothing happened. Inside people
  are buzzed or emailed automatically. **Outside people (a supplier) only get a draft that a person
  taps Send on.** Reem never emails outsiders by itself.
- A demonstration video at the end (material request, construction tracker, case tracker).

## Key rule: building blocks, never generated code

The AI never writes code. It writes a JSON **app definition** that plain code checks and runs:

```
{ about,                      // the app's brain: what it is for, how to answer
  roles:   ["Storekeeper", "Admin", "Accountant"],
  tables:  [{ key, name, fields: [{ key, name, type: text|number|money|date|choice|person|email|yesno, options? }],
              steps?: [{ key, name, role }] }],     // a table with steps is a flow (each row walks them)
  numbers: [{ key, name, table, field?, op: count|sum|avg|min|max, where?: { field|step: value } }
            | { key, name, op: minus|plus|times|percent, of: [numberKey, numberKey|constant] }],
  widgets: [{ type: tile, number } | { type: bar|donut, table, group, field?, op? } | { type: list, table, where?, limit }],
  automations: [{ name,
     when: { kind: added|step|field|date_passed, table, step?, field?, value?, days_after? , unless_step? , unless_field? },
     do:   [{ kind: buzz|email|draft_email|set_step, to?: role|"maker"|"everyone"|"row_person:<field>", to_field?, text, step? }] }] }
```

A definition that does not pass the checks is refused with the reason in plain words. Nothing
half-built is saved.

## Approaches considered

1. **Generated code per app** (the model writes a small program): dropped. Apps could break, could
   reach anything, and cannot be edited by chat safely.
2. **Real database tables per app** (CREATE TABLE per app): dropped. DDL at run time, hard to
   change a column by chat, risky on a live DB.
3. **One engine over generic rows (`jsonb`) plus a JSON definition**: **chosen**. Safe, one engine,
   a column is added by changing the definition.

## How it works

- **Storage** (all new tables, nothing old touched): `mini_apps` (owner, name, definition, the
  previous definition for Undo), `mini_app_members` (person, role), `mini_app_rows` (table key,
  data jsonb, step key, who made it, step history), `mini_app_chats`, `mini_app_talk`,
  `mini_app_events` (history), `mini_app_runs` (which automation already fired for which row, so
  each fires once), `mini_app_drafts` (emails to outsiders waiting for Send), `mini_app_files`.
- **Creating / changing (maker only):** the maker says what they want ("Material request: the
  storekeeper asks, the admin approves, the accountant pays…"). Reem returns a full definition; code
  checks it and shows what changed; Undo puts the old one back. Three starter examples are offered
  on the New app screen (Material request, Construction tracker, Case tracker): just sentences that
  fill the box.
- **Using it (members and maker):** the app's chat, like Workflows: Reem answers with JSON
  actions (`add` a row, `change` a row's fields, `step` to move a row, `remember`), plain code makes
  them and refuses what the person's role may not do. Files and photos (an invoice, a floor plan)
  are attached; the model reads them and fills the row. Floor-plan take-offs are the model reading
  the drawing and writing numbers into rows (no special take-off block in v1).
- **Dashboard:** worked out by plain code from the definition and the rows each time it is opened
  (never stored, never stale), drawn with the existing dashboard pieces (`dashboardCore.js`).
- **Automations:** checked right after every change (added / step / field) and by a timer every
  5 minutes (date_passed). Only in production, or with `LOCAL_SENDING=on`, like the other timers
  that reach people. Buzz = web push; inside email = the company mailer to the person's email;
  outside email = a draft card in the app for a member to Send.
- **Master view:** the list shows every app; opening one he is not a member of shows the dashboard
  and the data, read only.
- **AI cost:** billed as job `mini_apps` under the person (`billAs`).

## Non-goals (v1)

- Any app at all (custom screens, code). Reading saifsys or Shelf from an app. External users.
- Apps sending outside emails by themselves. Copies/templates shared between makers.

## Calls I made (Francis can change them)

- Module key `mini_apps`, label **"Mini apps"** ("Apps" is already Settings → Apps, the connectors).
- Company module: never for external people.
- A member who is not given a role can still add rows and chat, but moves no role's step.
- The maker counts as every role.
- Outside emails go out through the company mailer with Reply-To the person who tapped Send.
