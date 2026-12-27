import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { db, tx } from './db.js';
import { isMaster, isExternal } from './access.js';
import { userModules } from './modules.js';
import { DATA_DIR } from './config.js';
import { checkDefinition, describeChanges, dashboardOf } from './miniAppDef.js';
import { afterChange } from './miniAppRules.js';
import { sendMail } from './mailer.js';

// Mini apps: small apps people make by talking to Reem, each with its own data, steps by role,
// a live dashboard and automations (design: docs/superpowers/specs/2026-12-27-mini-apps-design.md).
//
// Who reaches an app, decided here and nowhere else:
//   - its maker: everything, and the only one who changes how the app works;
//   - the people the maker shared it with: they use it (add and change rows, chat), and move a
//     step only when it belongs to their role;
//   - the master: every app's dashboard and data, read only, unless the maker shared it with him;
//   - anyone else: the app does not exist (404).
// Never an external person: the module is the company's own work.

const DIR = `${DATA_DIR}/uploads/mini-apps`;
const NOW = 'extract(epoch from now())::bigint';
const MAX_ROWS = 2000;   // rows of one app read at once, for the dashboard
const SHOWN_ROWS = 300;  // rows sent to the screen
export const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const line = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// ---------- who may do what ----------

/**
 * The app as this person may see it: { app, def, maker, member, role, readOnly }.
 * Throws 404 for anyone it is not shared with.
 */
export async function reach(user, id) {
  const app = await db.prepare('SELECT * FROM mini_apps WHERE id = ?').get(Number(id) || 0);
  if (!app || isExternal(user)) throw bad('Not found', 404);
  const maker = app.owner_id === user.id;
  const m = maker ? null : await db.prepare('SELECT role FROM mini_app_members WHERE app_id = ? AND user_id = ?').get(app.id, user.id);
  if (!maker && !m && !isMaster(user)) throw bad('Not found', 404);
  return { app, def: app.definition, maker, member: !!m, role: m?.role ?? null, readOnly: !maker && !m };
}
const writer = async (user, id) => {
  const r = await reach(user, id);
  if (r.readOnly) throw bad('You can see this app, but it was not shared with you, so you cannot change it.', 403);
  return r;
};
const makerOnly = async (user, id) => {
  const r = await reach(user, id);
  if (!r.maker) throw bad('Only the person who made this app can change how it works.', 403);
  return r;
};

/** Whether this person may move a row to this step: the maker always; others when it is their role's step. */
export function mayMove(r, step) {
  if (r.maker) return true;
  if (r.readOnly) return false;
  return !step.role || step.role === r.role;
}

// ---------- apps ----------

export async function listApps(user) {
  if (isExternal(user)) return [];
  const all = isMaster(user);
  const rows = await db.prepare(`SELECT a.id, a.name, a.owner_id, a.updated_at, o.name AS owner, m.role, m.user_id AS member_id,
      (SELECT count(*)::int FROM mini_app_rows r WHERE r.app_id = a.id) AS rows
    FROM mini_apps a JOIN users o ON o.id = a.owner_id
    LEFT JOIN mini_app_members m ON m.app_id = a.id AND m.user_id = ?
    WHERE a.owner_id = ? OR m.user_id IS NOT NULL OR ?
    ORDER BY a.updated_at DESC, a.id DESC`).all(user.id, user.id, all);
  return rows.map(({ member_id, ...a }) => ({ ...a, mine: a.owner_id === user.id, member: !!member_id, read_only: a.owner_id !== user.id && !member_id }));
}

/** Makes an app from a definition already written (by Reem from the maker's words). */
export async function createApp(user, definition) {
  if (isExternal(user)) throw bad('Not found', 404);
  const def = checkDefinition(definition);
  if (!def.name) throw bad('The app needs a name.');
  const { id } = await db.prepare('INSERT INTO mini_apps (owner_id, name, definition) VALUES (?, ?, ?::jsonb) RETURNING id').run(user.id, def.name, JSON.stringify(def));
  await event(id, null, user.id, 'design', `Made the app "${def.name}"`);
  return id;
}

/** The maker's new definition. Returns what changed, in words. The one before is kept for Undo. */
export async function setDefinition(user, id, definition) {
  const r = await makerOnly(user, id);
  const def = checkDefinition({ ...definition, name: definition?.name || r.def.name });
  const changes = describeChanges(r.def, def);
  // A role taken away leaves nobody holding it: they keep using the app, with no role.
  await tx(async () => {
    await db.prepare(`UPDATE mini_apps SET name = ?, definition = ?::jsonb, previous = definition, updated_at = ${NOW} WHERE id = ?`).run(def.name, JSON.stringify(def), r.app.id);
    const keys = def.roles.map((x) => x.key);
    await db.prepare('UPDATE mini_app_members SET role = NULL WHERE app_id = ? AND role IS NOT NULL AND NOT (role = ANY(?::text[]))').run(r.app.id, keys);
    await event(r.app.id, null, user.id, 'design', changes.join('; ').slice(0, 1000));
  });
  return changes;
}

export async function undoDefinition(user, id) {
  const r = await makerOnly(user, id);
  if (!r.app.previous) throw bad('There is nothing to undo.', 409);
  const changes = describeChanges(r.def, r.app.previous);
  await db.prepare(`UPDATE mini_apps SET definition = previous, previous = definition, name = previous->>'name', updated_at = ${NOW} WHERE id = ?`).run(r.app.id);
  await event(r.app.id, null, user.id, 'design', `Undone: ${changes.join('; ')}`.slice(0, 1000));
  return changes;
}

export async function deleteApp(user, id) {
  const r = await makerOnly(user, id);
  const files = await db.prepare('SELECT path FROM mini_app_files WHERE app_id = ?').all(r.app.id);
  await db.prepare('DELETE FROM mini_apps WHERE id = ?').run(r.app.id);
  for (const f of files) rmSync(f.path, { force: true });
}

// ---------- sharing ----------

/** The people an app can be shared with: staff who hold the Mini apps module. */
export async function listPeople(user) {
  const people = await db.prepare(`SELECT id, name, email, role, external FROM users WHERE NOT disabled AND NOT external AND id <> ? ORDER BY lower(name)`).all(user.id);
  const out = [];
  for (const p of people) if ((await userModules(p)).includes('mini_apps')) out.push({ id: p.id, name: p.name, email: p.email });
  return out;
}

/** Replaces who the app is shared with: [{ user_id, role }]. Maker only. */
export async function setMembers(user, id, members) {
  const r = await makerOnly(user, id);
  const roles = new Set(r.def.roles.map((x) => x.key));
  const allowed = new Map((await listPeople(user)).map((p) => [p.id, p]));
  const want = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    const uid = Number(m?.user_id);
    if (!allowed.has(uid)) throw bad('That person cannot be given this app. Only staff with Mini apps ticked can.');
    const role = m?.role ? String(m.role) : null;
    if (role && !roles.has(role)) throw bad(`"${role}" is not one of this app's roles.`);
    want.set(uid, role);
  }
  await tx(async () => {
    await db.prepare('DELETE FROM mini_app_members WHERE app_id = ?').run(r.app.id);
    for (const [uid, role] of want) await db.prepare('INSERT INTO mini_app_members (app_id, user_id, role) VALUES (?, ?, ?)').run(r.app.id, uid, role);
    await db.prepare(`UPDATE mini_apps SET updated_at = ${NOW} WHERE id = ?`).run(r.app.id);
  });
  await event(r.app.id, null, user.id, 'share', `Shared with ${want.size} ${want.size === 1 ? 'person' : 'people'}`);
  return members;
}

/** Everyone in the app: the maker first, then the members, each with their role. */
export async function membersOf(appId) {
  return db.prepare(`SELECT u.id, u.name, u.email, NULL AS role, true AS maker FROM mini_apps a JOIN users u ON u.id = a.owner_id WHERE a.id = ?
    UNION ALL SELECT u.id, u.name, u.email, m.role, false FROM mini_app_members m JOIN users u ON u.id = m.user_id WHERE m.app_id = ? AND NOT u.disabled`).all(appId, appId);
}

// ---------- rows ----------

const tableOf = (def, key) => {
  const t = def.tables.find((x) => x.key === key) || def.tables.find((x) => x.name.toLowerCase() === String(key ?? '').toLowerCase());
  if (!t) throw bad(`This app has no table "${line(key, 40)}".`);
  return t;
};
const stepIn = (t, key) => {
  const s = t.steps.find((x) => x.key === key) || t.steps.find((x) => x.name.toLowerCase() === String(key ?? '').toLowerCase());
  if (!s) throw bad(`"${t.name}" has no step "${line(key, 40)}".`);
  return s;
};

/** A value as the field keeps it, or a 400 in words. Empty means "clear it" (null). */
export function cleanValue(f, v) {
  if (v === null || v === undefined || v === '') return null;
  const s = line(v, 2000);
  switch (f.type) {
    case 'number': case 'money': {
      const n = typeof v === 'number' ? v : Number(s.replace(/[^\d.-]/g, ''));
      if (!Number.isFinite(n) || !/\d/.test(String(v))) throw bad(`"${f.name}" must be a number, not "${s}".`);
      return n;
    }
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw bad(`"${f.name}" must be a date like 2027-01-31, not "${s}".`);
      return s;
    }
    case 'yesno': return v === true || /^(yes|true|y|1|نعم)$/i.test(s);
    case 'choice': {
      const o = f.options.find((x) => x.toLowerCase() === s.toLowerCase());
      if (!o) throw bad(`"${f.name}" can be ${f.options.join(', ')}, not "${s}".`);
      return o;
    }
    case 'email': {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad(`"${f.name}" must be an email address, not "${s}".`);
      return s.toLowerCase();
    }
    default: return s;
  }
}
function cleanData(t, data, { adding }) {
  const out = {};
  for (const [k, v] of Object.entries(data && typeof data === 'object' ? data : {})) {
    const f = t.fields.find((x) => x.key === k) || t.fields.find((x) => x.name.toLowerCase() === k.toLowerCase());
    if (!f) throw bad(`"${t.name}" has no field "${line(k, 40)}".`);
    out[f.key] = cleanValue(f, v);
  }
  if (adding) for (const f of t.fields) if (f.required && (out[f.key] === null || out[f.key] === undefined)) throw bad(`"${f.name}" is needed for a new ${t.name.toLowerCase()} entry.`);
  return out;
}

const rowOf = async (appId, rowId) => {
  const row = await db.prepare('SELECT * FROM mini_app_rows WHERE id = ? AND app_id = ?').get(Number(rowId) || 0, appId);
  if (!row) throw bad('That entry is not in this app.', 404);
  return row;
};
const asRow = (r) => ({ id: r.id, table: r.table_key, step: r.step, data: r.data, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at });
export const event = (appId, rowId, userId, kind, text) =>
  db.prepare('INSERT INTO mini_app_events (app_id, row_id, user_id, kind, text) VALUES (?, ?, ?, ?, ?)').run(appId, rowId, userId, kind, line(text, 1000));

/** A summary of a row for words: "Cement, 500, 2027-01-04". */
export const rowTitle = (t, row) => t.fields.slice(0, 3).map((f) => row.data?.[f.key]).filter((v) => v !== null && v !== undefined && v !== '').join(', ') || `#${row.id}`;

/**
 * A new entry. It starts at the table's first step; asked to start further on (an order
 * already approved), that step must be the person's to move.
 */
export async function addRow(user, id, tableKey, data, { step, ...opts } = {}) {
  const r = await writer(user, id);
  const t = tableOf(r.def, tableKey);
  const clean = cleanData(t, data, { adding: true });
  let at = t.steps[0] || null;
  if (step && t.steps.length) {
    at = stepIn(t, step);
    if (at !== t.steps[0] && !mayMove(r, at)) throw bad(`Only the ${roleName(r.def, at.role)} can put an entry at "${at.name}".`, 403);
  }
  const { id: rowId } = await db.prepare('INSERT INTO mini_app_rows (app_id, table_key, data, step, created_by) VALUES (?, ?, ?::jsonb, ?, ?) RETURNING id')
    .run(r.app.id, t.key, JSON.stringify(clean), at?.key ?? null, user.id);
  const row = await rowOf(r.app.id, rowId);
  await event(r.app.id, rowId, user.id, 'add', `${user.name} added to ${t.name}: ${rowTitle(t, row)}`);
  await touch(r.app.id);
  await afterChange(r.app, row, { kind: 'added', by: user }, opts);
  if (at) await afterChange(r.app, row, { kind: 'step', step: at.key, by: user }, opts);
  return asRow(row);
}

export async function changeRow(user, id, rowId, data, opts = {}) {
  const r = await writer(user, id);
  const row = await rowOf(r.app.id, rowId);
  const t = tableOf(r.def, row.table_key);
  const clean = cleanData(t, data, { adding: false });
  const changed = Object.keys(clean).filter((k) => JSON.stringify(row.data?.[k] ?? null) !== JSON.stringify(clean[k]));
  if (!changed.length) return asRow(row);
  await db.prepare(`UPDATE mini_app_rows SET data = data || ?::jsonb, updated_at = ${NOW} WHERE id = ?`).run(JSON.stringify(clean), row.id);
  const now = await rowOf(r.app.id, row.id);
  await event(r.app.id, row.id, user.id, 'change', `${user.name} changed ${changed.map((k) => t.fields.find((f) => f.key === k).name).join(', ')} of ${rowTitle(t, now)}`);
  await touch(r.app.id);
  for (const k of changed) await afterChange(r.app, now, { kind: 'field', field: k, by: user }, opts);
  return asRow(now);
}

const roleName = (def, key) => def.roles.find((x) => x.key === key)?.name || key;

/** Moves an entry to a step, if that step is the person's to move. */
export async function moveRow(user, id, rowId, stepKey, opts = {}) {
  const r = await writer(user, id);
  const row = await rowOf(r.app.id, rowId);
  const t = tableOf(r.def, row.table_key);
  if (!t.steps.length) throw bad(`"${t.name}" has no steps.`);
  const s = stepIn(t, stepKey);
  if (!mayMove(r, s)) throw bad(`Only the ${roleName(r.def, s.role)} can move it to "${s.name}".`, 403);
  if (row.step === s.key) return asRow(row);
  await db.prepare(`UPDATE mini_app_rows SET step = ?, updated_at = ${NOW} WHERE id = ?`).run(s.key, row.id);
  const now = await rowOf(r.app.id, row.id);
  await event(r.app.id, row.id, user.id, 'step', `${user.name} moved ${rowTitle(t, now)} to ${s.name}`);
  await touch(r.app.id);
  await afterChange(r.app, now, { kind: 'step', step: s.key, by: user }, opts);
  return asRow(now);
}

export async function deleteRow(user, id, rowId) {
  const r = await writer(user, id);
  const row = await rowOf(r.app.id, rowId);
  if (!r.maker && row.created_by !== user.id) throw bad('Only the person who added it, or the maker of the app, can remove it.', 403);
  const t = r.def.tables.find((x) => x.key === row.table_key);
  await db.prepare('DELETE FROM mini_app_rows WHERE id = ?').run(row.id);
  await event(r.app.id, null, user.id, 'remove', `${user.name} removed ${t ? rowTitle(t, row) : `#${row.id}`}`);
  await touch(r.app.id);
}

const touch = (id) => db.prepare(`UPDATE mini_apps SET updated_at = ${NOW} WHERE id = ?`).run(id);

// ---------- emails to outside people ----------

/**
 * Sends one draft an automation wrote, after a member read it (and maybe changed it). Claimed
 * first, so two taps send it once; a failed send puts it back to be tried again.
 * Through the company mailer, with Reply-To the person who tapped Send.
 */
export async function sendDraft(user, id, draftId, input = {}, { mailer = sendMail } = {}) {
  const r = await writer(user, id);
  const d = await db.prepare(`UPDATE mini_app_drafts SET status = 'sent', done_by = ?, done_at = ${NOW} WHERE id = ? AND app_id = ? AND status = 'waiting' RETURNING *`)
    .get(user.id, Number(draftId) || 0, r.app.id);
  if (!d) throw bad('That email was already sent or dropped.', 409);
  const to = line(input.to ?? d.to_email, 300);
  const subject = line(input.subject ?? d.subject, 200);
  const body = String(input.body ?? d.body).trim().slice(0, 20000);
  try {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad(`"${to}" is not an email address.`);
    await mailer({ to, subject, text: body, replyTo: user.email });
  } catch (e) {
    await db.prepare(`UPDATE mini_app_drafts SET status = 'waiting', done_by = NULL, done_at = NULL WHERE id = ?`).run(d.id);
    throw e.status ? e : bad(`The email could not be sent: ${e.message}`, 502);
  }
  await db.prepare('UPDATE mini_app_drafts SET to_email = ?, subject = ?, body = ? WHERE id = ?').run(to, subject, body, d.id);
  await event(r.app.id, d.row_id, user.id, 'email', `${user.name} sent the email to ${to}`);
}

export async function dropDraft(user, id, draftId) {
  const r = await writer(user, id);
  const d = await db.prepare(`UPDATE mini_app_drafts SET status = 'dropped', done_by = ?, done_at = ${NOW} WHERE id = ? AND app_id = ? AND status = 'waiting' RETURNING *`)
    .get(user.id, Number(draftId) || 0, r.app.id);
  if (!d) throw bad('That email was already sent or dropped.', 409);
  await event(r.app.id, d.row_id, user.id, 'email', `${user.name} dropped the email to ${d.to_email}`);
}

// ---------- files ----------

export async function keepFile(appId, userId, rowId, { name, mime, buffer }) {
  mkdirSync(DIR, { recursive: true });
  const path = `${DIR}/${randomUUID()}`; // the name a person gave is never part of a path
  writeFileSync(path, buffer);
  const { id } = await db.prepare('INSERT INTO mini_app_files (app_id, row_id, name, mime, size, path, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .run(appId, rowId, line(name, 200) || 'file', mime || 'application/octet-stream', buffer.length, path, userId);
  return id;
}

export async function fileOf(user, id, fileId) {
  const r = await reach(user, id);
  const f = await db.prepare('SELECT * FROM mini_app_files WHERE id = ? AND app_id = ?').get(Number(fileId) || 0, r.app.id);
  if (!f) throw bad('Not found', 404);
  return f;
}

// ---------- the whole app, for its screen ----------

/** chat: one of the person's own chats ('new' or left out for none). */
export async function getApp(user, id, { chat } = {}) {
  const r = await reach(user, id);
  const all = await db.prepare(`SELECT * FROM mini_app_rows WHERE app_id = ? ORDER BY id DESC LIMIT ${MAX_ROWS}`).all(r.app.id);
  const rows = all.map(asRow);
  const { dashboard, lists } = dashboardOf(r.def, rows);
  const chats = r.readOnly ? [] : await db.prepare('SELECT id, title, updated_at FROM mini_app_chats WHERE app_id = ? AND user_id = ? ORDER BY updated_at DESC, id DESC').all(r.app.id, user.id);
  const open = chat && chat !== 'new' ? chats.find((c) => c.id === Number(chat)) : null;
  const talk = open ? await db.prepare('SELECT id, said, reply, changes, at FROM mini_app_talk WHERE chat_id = ? ORDER BY id').all(open.id) : [];
  const design = r.maker ? await db.prepare('SELECT id, said, reply, changes, at FROM mini_app_talk WHERE app_id = ? AND chat_id IS NULL ORDER BY id DESC LIMIT 30').all(r.app.id) : [];
  const files = await db.prepare('SELECT id, row_id, name, mime, size, at FROM mini_app_files WHERE app_id = ? ORDER BY id DESC LIMIT 100').all(r.app.id);
  return {
    id: r.app.id, name: r.app.name, definition: r.def, can_undo: r.maker && !!r.app.previous,
    me: { maker: r.maker, member: r.member, role: r.role, read_only: r.readOnly },
    members: await membersOf(r.app.id),
    rows: rows.slice(0, SHOWN_ROWS), dashboard, lists, files,
    memory: await db.prepare('SELECT id, text FROM mini_app_memory WHERE app_id = ? ORDER BY id').all(r.app.id),
    drafts: r.readOnly ? [] : await db.prepare(`SELECT id, row_id, to_email, subject, body, at FROM mini_app_drafts WHERE app_id = ? AND status = 'waiting' ORDER BY id`).all(r.app.id),
    events: await db.prepare('SELECT e.id, e.row_id, e.kind, e.text, e.at FROM mini_app_events e WHERE e.app_id = ? ORDER BY e.id DESC LIMIT 40').all(r.app.id),
    chats, chat_id: open?.id ?? null, talk, design: design.reverse(),
  };
}
