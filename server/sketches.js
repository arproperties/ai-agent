import { Router } from 'express';
import { db } from './db.js';

// Drawing: a plain pad to draw on, with a history of the drawings a person saved under a
// name. Not the Diary (a notebook of pages) and not the floor plans Reem draws in chat
// (server/drawing.js): just someone's own sketches. Private to the one who drew them.
//
// A drawing is kept as its pen strokes (JSON), so it opens again with every line still
// there to undo or add to. The phone also sends a small picture (thumb) for the history.
// Downloading as a picture or a PDF happens on the phone; nothing here makes files.

const MAX_TITLE = 200;
const MAX_DRAWING = 5_000_000; // characters of stroke JSON: far beyond a busy sketch
const MAX_THUMB = 300_000;
const LIST_LIMIT = 500;

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const secs = () => Math.floor(Date.now() / 1000);

function cleanTitle(v) {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
  if (!t) throw bad('Give the drawing a name');
  return t;
}

function cleanDrawing(v) {
  const text = typeof v === 'string' ? v : JSON.stringify(v ?? null);
  if (text.length > MAX_DRAWING) throw bad('This drawing is too big to keep. Start a new one for the rest.', 413);
  let d;
  try { d = JSON.parse(text); } catch { throw bad('The drawing could not be read'); }
  if (!d || !Array.isArray(d.strokes)) throw bad('The drawing could not be read');
  if (!d.strokes.length) throw bad('There is nothing drawn yet');
  return text;
}

function cleanThumb(v) {
  if (!v) return null;
  const s = String(v);
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) || s.length > MAX_THUMB) throw bad('The drawing preview could not be read');
  return s;
}

/** Their saved drawings, the latest first, without the strokes. */
export async function listSketches(userId) {
  return db.prepare(`SELECT id, title, thumb, created_at, updated_at FROM sketches WHERE user_id = ?
    ORDER BY updated_at DESC, id DESC LIMIT ${LIST_LIMIT}`).all(userId);
}

export async function getSketch(userId, id) {
  const row = await db.prepare('SELECT id, title, drawing, thumb, created_at, updated_at FROM sketches WHERE id = ? AND user_id = ?')
    .get(Number(id) || 0, userId);
  if (!row) throw bad('Drawing not found', 404);
  return row;
}

export async function createSketch(userId, input = {}) {
  const { id } = await db.prepare('INSERT INTO sketches (user_id, title, drawing, thumb) VALUES (?, ?, ?, ?) RETURNING id')
    .run(userId, cleanTitle(input.title), cleanDrawing(input.drawing), cleanThumb(input.thumb));
  return getSketch(userId, id);
}

/** Saving again keeps the same drawing in the history, with its new name and lines. */
export async function updateSketch(userId, id, input = {}, now = secs()) {
  await getSketch(userId, id); // someone else's drawing is "not found", never changed
  await db.prepare('UPDATE sketches SET title = ?, drawing = ?, thumb = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(cleanTitle(input.title), cleanDrawing(input.drawing), cleanThumb(input.thumb), now, Number(id), userId);
  return getSketch(userId, id);
}

export async function deleteSketch(userId, id) {
  const { changes } = await db.prepare('DELETE FROM sketches WHERE id = ? AND user_id = ?').run(Number(id) || 0, userId);
  if (!changes) throw bad('Drawing not found', 404);
  return { ok: true };
}

// ---------- routes (behind needsModule('drawing') in index.js) ----------

export const sketchRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

sketchRoutes.get('/', wrap(async (req, res) => res.json(await listSketches(req.user.id))));
sketchRoutes.post('/', wrap(async (req, res) => res.json(await createSketch(req.user.id, req.body || {}))));
sketchRoutes.get('/:id', wrap(async (req, res) => res.json(await getSketch(req.user.id, req.params.id))));
sketchRoutes.put('/:id', wrap(async (req, res) => res.json(await updateSketch(req.user.id, req.params.id, req.body || {}))));
sketchRoutes.delete('/:id', wrap(async (req, res) => res.json(await deleteSketch(req.user.id, req.params.id))));
