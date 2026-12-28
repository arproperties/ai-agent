import { readFileSync, existsSync } from 'node:fs';
import { db } from './db.js';
import { isMaster, isExternal } from './access.js';
import { billAs } from './billing.js';
import { sendPush } from './push.js';
import { openDrawing, readPage, pageSummary, readingMarkdown, MAX_PAGES } from './drawingRead.js';

// Raised when the reader learns something new (2: walls, for the blockwork): a file read by an older one is read again.
const READER = 2;

// Drawing readings: a floor plan read closely (drawingRead.js) for what is on it, asked for in a
// building project's own chat (its page under Projects) or in a mini app. It takes a minute or
// more a floor, so it runs in the background, one reading at a time: the chat says it started,
// and when it is done the result is put in that same chat as Reem's message and the phone buzzes.
// Being in the chat, the result is there for every question after it.
//
// The same file is never read twice: a file read before gets the earlier result at once.

const SPEND_LIMIT = 5; // dollars a reading; a floor costs about 0.30
const MAX_SCAN_PAGES = 60; // pages looked at to find the floor plans in a big set
const READABLE = /\.(pdf|png|jpe?g)$/i;

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const line = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const NOW = 'extract(epoch from now())::bigint';

let push = sendPush;
let reader = readDrawingFile;
/** Tests stand in for the phone and for the reading itself. */
export const setDrawingTest = ({ pusher, read } = {}) => { if (pusher) push = pusher; if (read) reader = read; };

/** Reads a whole file: up to MAX_PAGES floor plans. Returns { floors, skipped }. */
async function readDrawingFile(row, { spend, progress }) {
  const buffer = readFileSync(row.path);
  const mime = /\.pdf$/i.test(row.name) || row.mime === 'application/pdf' ? 'application/pdf' : row.mime || 'image/png';
  const { m, doc, pages } = await openDrawing(buffer, mime);
  const floors = [];
  const skipped = [];
  for (let i = 0; i < Math.min(pages, MAX_SCAN_PAGES) && floors.length < MAX_PAGES; i++) {
    await progress(`Reading page ${i + 1} of ${pages}`);
    const p = await readPage(doc, m, i, { spend, onPiece: (d, n) => progress(`Reading page ${i + 1} of ${pages}: ${d} of ${n} pieces`) });
    if (p.plan) floors.push(pageSummary(p)); else skipped.push(p.title || `page ${i + 1}`);
  }
  return { floors, skipped, pages };
}

/**
 * Starts a reading (or gives the earlier one of the same file). where: { name, path, mime,
 * documentId, projectId, conversationId, agentId, miniAppId, miniChatId }.
 * Returns { id, status, reused }.
 */
export async function startReading(user, where) {
  const name = line(where.name, 200) || 'drawing';
  if (!READABLE.test(name) && !/^(application\/pdf|image\/(png|jpeg))$/.test(where.mime || '')) throw bad(`${name} is not a PDF or a picture, so Reem cannot read it as a drawing.`);
  if (!where.path || !existsSync(where.path)) throw bad(`The file ${name} is not on the server any more.`, 404);
  const ids = [user.id, name, where.path, where.mime || null, where.documentId || null, where.projectId || null, where.conversationId || null, where.agentId || null, where.miniAppId || null, where.miniChatId || null];
  const busy = await db.prepare(`SELECT id, status FROM drawing_readings WHERE path = ? AND status IN ('waiting', 'reading') ORDER BY id DESC LIMIT 1`).get(where.path);
  if (busy) return { id: busy.id, status: busy.status, reused: false };
  const done = await db.prepare(`SELECT * FROM drawing_readings WHERE path = ? AND status = 'done' AND reader = ? ORDER BY id DESC LIMIT 1`).get(where.path, READER);
  if (done) {
    // Read before: the same result, put in this chat too, at no cost.
    const { id } = await db.prepare(`INSERT INTO drawing_readings (user_id, name, path, mime, document_id, project_id, conversation_id, agent_id, mini_app_id, mini_chat_id,
      status, floors, markdown, finished_at, reader) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?::jsonb, ?, ${NOW}, ?) RETURNING id`)
      .run(...ids, JSON.stringify(done.floors), done.markdown, READER);
    await deliver(await db.prepare('SELECT * FROM drawing_readings WHERE id = ?').get(id), { buzz: false });
    return { id, status: 'done', reused: true };
  }
  const { id } = await db.prepare(`INSERT INTO drawing_readings (user_id, name, path, mime, document_id, project_id, conversation_id, agent_id, mini_app_id, mini_chat_id, reader)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).run(...ids, READER);
  kick();
  return { id, status: 'waiting', reused: false };
}

/** The result into the chat it was asked in, and a buzz. */
async function deliver(row, { buzz = true } = {}) {
  const text = row.status === 'done' ? row.markdown : `I could not read ${row.name}: ${row.error || 'something went wrong'}. Nothing was charged past what was read.`;
  if (row.conversation_id) {
    await db.prepare(`INSERT INTO messages (conversation_id, agent_id, role, content) VALUES (?, ?, 'assistant', ?)`).run(row.conversation_id, row.agent_id, text);
    await db.prepare(`UPDATE conversations SET updated_at = ${NOW} WHERE id = ?`).run(row.conversation_id).catch(() => {});
  }
  if (row.mini_chat_id) {
    await db.prepare(`INSERT INTO mini_app_talk (app_id, chat_id, user_id, said, reply, changes) VALUES (?, ?, ?, ?, ?, '[]'::jsonb)`)
      .run(row.mini_app_id, row.mini_chat_id, row.user_id, `Read the drawing ${row.name}`, text);
  }
  if (!buzz) return;
  const url = row.mini_app_id ? `/?miniapp=${row.mini_app_id}` : row.project_id ? `/?projectmoney=${row.project_id}` : row.conversation_id ? `/?chat=${row.conversation_id}` : '/';
  await push([row.user_id], {
    title: row.status === 'done' ? 'Drawing read' : 'Drawing not read',
    body: row.status === 'done' ? `${row.name}: the rooms, sizes and doors are in the chat.` : `${row.name}: ${line(row.error, 120)}`,
    url, tag: `drawing-${row.id}`,
  }).catch(() => {});
}

let running = null;
/** One reading at a time, oldest first, until none is waiting. */
function kick() {
  running ??= (async () => {
    try {
      for (;;) {
        const row = await db.prepare(`UPDATE drawing_readings SET status = 'reading' WHERE id = (SELECT id FROM drawing_readings WHERE status = 'waiting' ORDER BY id LIMIT 1) RETURNING *`).get();
        if (!row) break;
        await work(row);
      }
    } catch (e) {
      console.warn('[drawings]', e.message);
    } finally {
      running = null;
    }
  })();
  return running;
}
/** For tests: resolves when no reading is going on. */
export const drawingsIdle = () => running || Promise.resolve();

/** Reads one file and delivers it; any failure is said in the chat. */
export async function work(row) {
  let spent = 0;
  const spend = async (cost) => {
    spent += cost;
    await db.prepare('UPDATE drawing_readings SET spent = ? WHERE id = ?').run(spent, row.id);
    if (spent >= SPEND_LIMIT) throw bad(`it reached the limit of $${SPEND_LIMIT} for one reading`);
  };
  const progress = (p) => db.prepare('UPDATE drawing_readings SET progress = ? WHERE id = ?').run(line(p, 120), row.id).catch(() => {});
  try {
    const { floors, skipped } = await billAs({ userId: row.user_id, job: 'drawings', note: null }, () => reader(row, { spend, progress }));
    let markdown = readingMarkdown(row.name, floors);
    if (skipped.length && floors.length) markdown += `\n\nNot floor plans, so not read: ${skipped.slice(0, 12).join(', ')}${skipped.length > 12 ? '…' : ''}.`;
    if (!floors.length) markdown = `I looked at ${row.name}, but found no floor plan in it${skipped.length ? ` (it has: ${skipped.slice(0, 8).join(', ')})` : ''}.`;
    await db.prepare(`UPDATE drawing_readings SET status = 'done', floors = ?::jsonb, markdown = ?, progress = NULL, finished_at = ${NOW} WHERE id = ?`).run(JSON.stringify(floors), markdown, row.id);
  } catch (e) {
    console.warn('[drawings] reading', row.id, e.message);
    await db.prepare(`UPDATE drawing_readings SET status = 'failed', error = ?, progress = NULL, finished_at = ${NOW} WHERE id = ?`).run(line(e.message, 300), row.id);
  }
  await deliver(await db.prepare('SELECT * FROM drawing_readings WHERE id = ?').get(row.id));
}

/** At boot: a reading cut off by a restart is read again. */
export async function startDrawingReadings() {
  await db.prepare(`UPDATE drawing_readings SET status = 'waiting' WHERE status = 'reading'`).run();
  kick();
}

/** Readings of a mini app, newest first: for its chats' prompt. */
export async function appReadings(appId) {
  return db.prepare(`SELECT DISTINCT ON (path) id, name, status, progress, markdown FROM drawing_readings WHERE mini_app_id = ? ORDER BY path, id DESC`).all(appId)
    .then((rows) => rows.sort((a, b) => b.id - a.id).slice(0, 6));
}

// ---------- for a project's own chat ----------

/**
 * The file a person names in a project's chat: one sent in this chat, one of the project's files,
 * one sent on the project's page by anyone, or one of their own (the master: anyone's inside the company). Never an outside person's file.
 */
export async function findDrawing(user, { conversationId, projectId, file }) {
  const want = line(file, 200);
  if (!want) throw bad('Say which file: its name, as in the chat.');
  const like = `%${want.replace(/[%_\\]/g, '\\$&')}%`;
  const rows = await db.prepare(`
    SELECT d.id, d.name, d.mime, d.path, CASE WHEN d.conversation_id = ? THEN 0 WHEN d.user_id = ? THEN 1 ELSE 2 END AS rank
    FROM documents d JOIN users u ON u.id = d.user_id
    WHERE d.path IS NOT NULL AND (d.name ILIKE ? OR d.title ILIKE ?) AND NOT coalesce(u.external, false)
      AND (d.conversation_id = ? OR d.user_id = ? OR ? OR d.conversation_id IN (SELECT conversation_id FROM project_money_chats WHERE project_id = ?))
    ORDER BY rank, (lower(d.name) = lower(?)) DESC, d.id DESC LIMIT 6`)
    .all(conversationId || 0, user.id, like, like, conversationId || 0, user.id, isMaster(user), projectId || 0, want);
  if (!rows.length) throw bad(`No file called "${want}" was found. Ask them to send it in this chat.`);
  const exact = rows.filter((r) => r.name.toLowerCase() === want.toLowerCase());
  const pick = exact.length ? exact : rows;
  if (pick.length > 1 && pick[0].rank === pick[1].rank && !exact.length) {
    throw bad(`Which file: ${pick.slice(0, 5).map((r) => r.name).join(', ')}? Ask them.`);
  }
  return pick[0];
}

const DEFS = [
  {
    name: 'read_drawing',
    description: 'Read a floor plan drawing (a PDF, or a photo of one) closely for what is on it: every room with the sizes written on it and its area, ' +
      'the doors and windows, the toilets and basins, stairs, lifts and parking, floor by floor. It is read piece by piece in the background ' +
      '(about a minute a floor, about 1 AED a floor; a set with many pages takes longer) and the result comes into this chat by itself, with a buzz. ' +
      'Use it when they want what is on a plan (rooms, sizes, doors, quantities from the drawing), not for a quick look. ' +
      'file: the file\'s name as in the chat or as they say it. After calling, tell them in one short line that it is being read and comes here.',
    input_schema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
  },
  {
    name: 'drawing_readings',
    description: 'The drawings read for this project: how far a reading is, and the results (rooms, sizes, areas, doors, fittings and a rough blockwork per floor). ' +
      'Use it for questions about a drawing read before, and repeat its figures: never add them up again yourself. ' +
      'When they give the real wall height ("walls are 3.4 m"), pass wall_height_m: the blockwork is worked out again with it.',
    input_schema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Part of the file name, to pick one.' },
        wall_height_m: { type: 'number', description: 'Only when they said the height of the block walls, in metres.' },
      },
    },
  },
];

/** The drawing tools, in a building project's own chat. ctx: { conversationId, agentId, projectId }. */
export function drawingKit(user, ctx = {}) {
  const none = { definitions: [], status: () => '', run: async (b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Not available.', is_error: true }) };
  if (isExternal(user) || !ctx.projectId) return none;
  const handlers = {
    read_drawing: async (input) => {
      const d = await findDrawing(user, { ...ctx, file: input.file });
      const r = await startReading(user, { name: d.name, path: d.path, mime: d.mime, documentId: d.id, projectId: ctx.projectId, conversationId: ctx.conversationId, agentId: ctx.agentId });
      if (r.reused) return `${d.name} was read before: the result was put in this chat just now. Say so in one line and answer from it.`;
      return `${d.name} is being read now, in the background; the result comes into this chat by itself and their phone buzzes. Say that in one short line. Nothing is read yet: give no figures.`;
    },
    drawing_readings: async (input) => {
      const rows = await db.prepare(`SELECT DISTINCT ON (path) name, status, progress, markdown, error, floors FROM drawing_readings WHERE project_id = ? ORDER BY path, id DESC`).all(ctx.projectId);
      const height = Number(input.wall_height_m);
      const tall = height >= 1 && height <= 12 ? height : null;
      const want = line(input.file, 200).toLowerCase();
      const hit = rows.filter((r) => !want || r.name.toLowerCase().includes(want));
      if (!hit.length) return want ? `No drawing matching "${input.file}" was read for this project.` : 'No drawing was read for this project yet.';
      return hit.slice(0, 4).map((r) => (r.status === 'done' ? (tall && Array.isArray(r.floors) ? readingMarkdown(r.name, r.floors, { height: tall }) : r.markdown) : r.status === 'failed' ? `${r.name}: could not be read (${r.error}).` : `${r.name}: ${r.progress || 'waiting to be read'}.`)).join('\n\n---\n\n').slice(0, 30_000);
    },
  };
  return {
    definitions: DEFS,
    status: (name) => (name === 'read_drawing' ? 'Getting the drawing read…' : 'Looking at the drawings…'),
    run: async (block) => {
      try {
        const fn = handlers[block.name];
        if (!fn) throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content: await fn(block.input || {}) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}
