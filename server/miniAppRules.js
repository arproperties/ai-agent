import { db } from './db.js';
import { sendPush } from './push.js';
import { sendMail } from './mailer.js';
import { billAs } from './billing.js';
import { dubaiDate } from './saifsys/client.js';

// A mini app's automations: "when this happens, do that". Plain code, no AI.
//
// They start on what a person does (an entry added, moved to a step, a field changed, also when
// it was said in a chat: "the delivery didn't come") and on their own, every few minutes, when a
// date has passed and the thing that should have happened did not.
//
// Each fires once per entry: the run is claimed in mini_app_runs before anything is sent, so a
// restart or two ticks at once never buzz twice.
//
// Inside people (the app's members) are buzzed or emailed at once. An outside address (a
// supplier) only ever gets a draft, which a member reads and sends with a tap (miniApps.js).
//
// Off production nothing reaches a phone or a mailbox unless LOCAL_SENDING=on or
// MINI_APPS_SEND=on: a local copy of the live database holds real people. What it would have
// done is still written in the app's history.

const NOW = 'extract(epoch from now())::bigint';
const DAY = 86400_000;
export const sendingOn = () => process.env.NODE_ENV === 'production' || process.env.LOCAL_SENDING === 'on' || process.env.MINI_APPS_SEND === 'on';

const note = (appId, rowId, text) =>
  db.prepare("INSERT INTO mini_app_events (app_id, row_id, kind, text) VALUES (?, ?, 'auto', ?)").run(appId, rowId, String(text).slice(0, 1000));

/** "{item} has not arrived" with the entry's own values put in, by key or by the field's name. */
export function fill(text, t, row) {
  return String(text || '').replace(/\{([^{}]{1,60})\}/g, (all, k) => {
    const key = k.trim().toLowerCase();
    const f = t.fields.find((x) => x.key === key || x.name.toLowerCase() === key);
    const v = f ? row.data?.[f.key] : key === 'step' ? t.steps.find((s) => s.key === row.step)?.name : undefined;
    return v === undefined || v === null || v === '' ? (f ? '—' : all) : String(v);
  });
}

const rowWords = (t, row) => t.fields.slice(0, 3).map((f) => row.data?.[f.key]).filter((v) => v !== null && v !== undefined && v !== '').join(', ') || `#${row.id}`;

async function people(app) {
  return db.prepare(`SELECT u.id, u.name, u.email, NULL AS role, true AS maker FROM users u WHERE u.id = ?
    UNION ALL SELECT u.id, u.name, u.email, m.role, false FROM mini_app_members m JOIN users u ON u.id = m.user_id WHERE m.app_id = ? AND NOT u.disabled`).all(app.owner_id, app.id);
}

/** Who an action goes to. A role nobody holds falls to the maker, so a buzz is never lost. */
function whoGets(to, all, row, byId) {
  let out = [];
  if (to === 'maker') out = all.filter((p) => p.maker);
  else if (to === 'everyone') out = all;
  else if (to === 'added_by') out = all.filter((p) => p.id === row.created_by);
  else if (to.startsWith('role:')) {
    out = all.filter((p) => p.role === to.slice(5));
    if (!out.length) out = all.filter((p) => p.maker);
  } else if (to.startsWith('person:')) {
    const name = String(row.data?.[to.slice(7)] ?? '').trim().toLowerCase();
    out = name ? all.filter((p) => p.name.toLowerCase() === name || p.name.toLowerCase().split(/\s+/)[0] === name) : [];
  }
  // Whoever made it happen knows already.
  const others = out.filter((p) => p.id !== byId);
  return others.length ? others : out.filter((p) => p.id !== byId || to !== 'everyone');
}

/** Claims one run. False when it already ran for this entry. */
const claim = async (appId, key, rowId) =>
  !!(await db.prepare('INSERT INTO mini_app_runs (app_id, automation, row_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING row_id').get(appId, key, rowId));

/** Does what one automation says, for one entry. */
async function run(app, auto, row, { by = null, pusher = sendPush, mailer = sendMail, depth = 0 } = {}) {
  const def = app.definition;
  const t = def.tables.find((x) => x.key === row.table_key);
  if (!t) return;
  if (!(await claim(app.id, auto.key, row.id))) return;
  const all = await people(app);
  const live = sendingOn() || pusher !== sendPush || mailer !== sendMail;
  const what = rowWords(t, row);
  for (const d of auto.do) {
    const words = fill(d.text, t, row) || `${auto.name}: ${what}`;
    try {
      if (d.kind === 'buzz' || d.kind === 'email') {
        const to = whoGets(d.to, all, row, by?.id);
        if (!to.length) { await note(app.id, row.id, `${auto.name}: nobody to tell`); continue; }
        const names = to.map((p) => p.name).join(', ');
        if (!live) { await note(app.id, row.id, `${auto.name}: would ${d.kind === 'buzz' ? 'buzz' : 'email'} ${names} (not sent from a local copy)`); continue; }
        if (d.kind === 'buzz') {
          await Promise.resolve(pusher(to.map((p) => p.id), { title: app.name, body: words, url: `/?miniapp=${app.id}`, tag: `miniapp-${app.id}` }));
          await note(app.id, row.id, `${auto.name}: buzzed ${names}`);
        } else {
          const emails = to.map((p) => p.email).filter(Boolean);
          await mailer({ to: emails.join(', '), subject: `${app.name}: ${auto.name}`, text: `${words}\n\n${t.name}: ${what}\n\nOpen it in Reem, Mini apps → ${app.name}.` });
          await note(app.id, row.id, `${auto.name}: emailed ${names}`);
        }
      } else if (d.kind === 'draft_email') {
        const to = d.to_field ? row.data?.[d.to_field] : d.to;
        if (!to) { await note(app.id, row.id, `${auto.name}: no email address on ${what}, so no email was written`); continue; }
        await db.prepare('INSERT INTO mini_app_drafts (app_id, row_id, to_email, subject, body) VALUES (?, ?, ?, ?, ?)')
          .run(app.id, row.id, to, `${app.name}: ${what}`.slice(0, 200), words);
        await note(app.id, row.id, `${auto.name}: wrote an email to ${to}. It waits for someone to tap Send.`);
      } else if (d.kind === 'set_step') {
        const s = t.steps.find((x) => x.key === d.step);
        if (!s || row.step === s.key) continue;
        await db.prepare(`UPDATE mini_app_rows SET step = ?, updated_at = ${NOW} WHERE id = ?`).run(s.key, row.id);
        await note(app.id, row.id, `${auto.name}: moved ${what} to ${s.name}`);
        // One automation may start the next, but never round and round.
        if (depth < 3) {
          const now = await db.prepare('SELECT * FROM mini_app_rows WHERE id = ?').get(row.id);
          await afterChange(app, now, { kind: 'step', step: s.key, by }, { pusher, mailer, depth: depth + 1 });
        }
      }
    } catch (e) {
      console.warn(`[mini-apps] ${app.id} ${auto.key}:`, e.message);
      await note(app.id, row.id, `${auto.name}: could not ${d.kind === 'buzz' ? 'buzz' : 'send'} (${String(e.message).slice(0, 120)})`);
    }
  }
}

/** Runs the automations a change starts. event: { kind: added|step|field, step?, field?, by }. Never fails the change. */
export async function afterChange(app, row, event, opts = {}) {
  const autos = (app.definition.automations || []).filter((a) => a.when.table === row.table_key && a.when.kind === event.kind
    && (event.kind !== 'step' || a.when.step === event.step)
    && (event.kind !== 'field' || (a.when.field === event.field && (a.when.value === undefined || String(row.data?.[event.field] ?? '').toLowerCase() === a.when.value.toLowerCase()))));
  for (const a of autos) {
    await billAs({ userId: app.owner_id, job: 'mini_apps' }, () => run(app, a, row, { ...opts, by: event.by }))
      .catch((e) => console.warn('[mini-apps] automation:', e.message));
  }
}

/** Whether an entry is past an automation's date and the thing it waits for has not happened. */
export function overdue(t, when, row, today) {
  const d = row.data?.[when.field];
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const due = new Date(Date.parse(`${d}T00:00:00Z`) + when.days_after * DAY).toISOString().slice(0, 10);
  // 0 or more: once that day has passed. Below 0 is a reminder before the date: on that day.
  if (when.days_after < 0 ? today < due : today <= due) return false;
  if (when.unless_step) {
    const at = t.steps.findIndex((s) => s.key === row.step);
    const goal = t.steps.findIndex((s) => s.key === when.unless_step);
    if (at >= goal && goal >= 0) return false;
  }
  if (when.unless_field) {
    const v = row.data?.[when.unless_field];
    if (v !== null && v !== undefined && v !== '' && v !== false) return false;
  }
  return true;
}

/** The dates part: every app, every "date passed" automation, every entry past it. */
export async function tick({ now = Date.now(), ...opts } = {}) {
  const today = dubaiDate(now);
  const apps = await db.prepare(`SELECT * FROM mini_apps WHERE definition->'automations' @> '[{"when": {"kind": "date_passed"}}]'::jsonb`).all();
  let fired = 0;
  for (const app of apps) {
    for (const a of app.definition.automations.filter((x) => x.when.kind === 'date_passed')) {
      const t = app.definition.tables.find((x) => x.key === a.when.table);
      if (!t) continue;
      const rows = await db.prepare(`SELECT r.* FROM mini_app_rows r WHERE r.app_id = ? AND r.table_key = ? AND r.data ->> ? IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM mini_app_runs x WHERE x.app_id = r.app_id AND x.automation = ? AND x.row_id = r.id)`).all(app.id, t.key, a.when.field, a.key);
      for (const row of rows) {
        if (!overdue(t, a.when, row, today)) continue;
        await billAs({ userId: app.owner_id, job: 'mini_apps' }, () => run(app, a, row, opts)).catch((e) => console.warn('[mini-apps] tick:', e.message));
        fired++;
      }
    }
  }
  return fired;
}

let timer = null;
export function startMiniApps() {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.error('[mini-apps]', e.message)), 5 * 60_000);
  timer.unref();
}
