import { Router } from 'express';
import multer from 'multer';
import { readFileSync } from 'node:fs';
import { fileName } from './files.js';
import {
  listApps, getApp, setMembers, listPeople, undoDefinition, deleteApp, addRow, changeRow, moveRow, deleteRow,
  sendDraft, dropDraft, fileOf,
} from './miniApps.js';
import { design, talk } from './miniAppTalk.js';

// /api/mini-apps, behind the Mini apps module (the master has every module). Who may do what
// inside one app is decided in miniApps.js, never here.

export const miniAppRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 5 } });
const asFiles = (req) => (req.files || []).map((f) => ({ name: fileName(f), mime: f.mimetype, buffer: f.buffer }));
const app = (req) => getApp(req.user, req.params.id, { chat: req.query.chat });

miniAppRoutes.get('/', wrap(async (req, res) => res.json({ apps: await listApps(req.user) })));
miniAppRoutes.get('/people', wrap(async (req, res) => res.json({ people: await listPeople(req.user) })));
// A new app, from what its maker says.
miniAppRoutes.post('/design', upload.array('files', 5), wrap(async (req, res) => res.json(await design(req.user, null, req.body?.text, asFiles(req)))));
miniAppRoutes.get('/:id', wrap(async (req, res) => res.json(await app(req))));
miniAppRoutes.delete('/:id', wrap(async (req, res) => { await deleteApp(req.user, req.params.id); res.json({ ok: true }); }));
miniAppRoutes.post('/:id/design', upload.array('files', 5), wrap(async (req, res) => {
  const out = await design(req.user, req.params.id, req.body?.text, asFiles(req));
  res.json({ ...out, app: await app(req) });
}));
miniAppRoutes.post('/:id/undo', wrap(async (req, res) => { const changes = await undoDefinition(req.user, req.params.id); res.json({ changes, app: await app(req) }); }));
miniAppRoutes.put('/:id/members', wrap(async (req, res) => { await setMembers(req.user, req.params.id, req.body?.members); res.json(await app(req)); }));
miniAppRoutes.post('/:id/talk', upload.array('files', 5), wrap(async (req, res) => res.json(await talk(req.user, req.params.id, req.body?.text, asFiles(req), { chat: req.body?.chat || 'new' }))));
miniAppRoutes.post('/:id/rows', wrap(async (req, res) => { await addRow(req.user, req.params.id, req.body?.table, req.body?.data, { step: req.body?.step }); res.json(await app(req)); }));
miniAppRoutes.patch('/:id/rows/:row', wrap(async (req, res) => {
  if (req.body?.step) await moveRow(req.user, req.params.id, req.params.row, req.body.step);
  if (req.body?.data) await changeRow(req.user, req.params.id, req.params.row, req.body.data);
  res.json(await app(req));
}));
miniAppRoutes.delete('/:id/rows/:row', wrap(async (req, res) => { await deleteRow(req.user, req.params.id, req.params.row); res.json(await app(req)); }));
miniAppRoutes.post('/:id/drafts/:draft/send', wrap(async (req, res) => { await sendDraft(req.user, req.params.id, req.params.draft, req.body || {}); res.json(await app(req)); }));
miniAppRoutes.delete('/:id/drafts/:draft', wrap(async (req, res) => { await dropDraft(req.user, req.params.id, req.params.draft); res.json(await app(req)); }));
miniAppRoutes.get('/:id/files/:file', wrap(async (req, res) => {
  const f = await fileOf(req.user, req.params.id, req.params.file);
  res.setHeader('Content-Type', /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/.test(f.mime) ? f.mime : 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(readFileSync(f.path));
}));
