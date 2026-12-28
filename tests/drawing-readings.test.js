import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reset, makeUser, db, closeDb } from './helpers/db.js';
import { materialRequest } from './helpers/miniApps.js';
import { drawingKit, drawingsIdle, setDrawingTest, findDrawing } from '../server/drawingReadings.js';
import { design, talk } from '../server/miniAppTalk.js';

const dir = mkdtempSync(join(tmpdir(), 'drawings-'));
const pushes = [];
let reads = 0;
let reading = async (row, { spend, progress }) => {
  reads++;
  await progress('Reading page 1 of 1');
  await spend(0.3);
  return { floors: [{ page: 1, floor: 'Ground floor', title: 'GROUND FLOOR PLAN', scale: '1:100', notes: [], rooms: [{ name: 'CLASSROOM', w: 7, l: 8, area: 56 }], room_area: 56, doors: [{ tag: 'no tag', count: 12 }], door_count: 12, windows: [], window_count: 0, counts: { wc: 4, basin: 2, urinal: 0, shower: 0, sink: 0, stair: 2, lift: 1, parking: 0 }, walls_m: { thick: 80, thin: 20 } }], skipped: ['SECTIONS'] };
};
setDrawingTest({ pusher: async (ids, msg) => { pushes.push({ ids, ...msg }); }, read: (row, o) => reading(row, o) });

test.beforeEach(async () => { await reset(); pushes.length = 0; reads = 0; });
test.after(() => closeDb());

const person = async (name, { role = 'user', external = false } = {}) => {
  const id = await makeUser(name);
  await db.prepare('UPDATE users SET role = ?, external = ? WHERE id = ?').run(role, external, id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
};
const fileOn = (name) => { const path = join(dir, `${Math.random()}-${name}`); writeFileSync(path, 'pdf'); return path; };
const doc = async (user, name, conversationId = null) => (await db.prepare(`INSERT INTO documents (user_id, name, title, status, path, mime, conversation_id)
  VALUES (?, ?, ?, 'ready', ?, 'application/pdf', ?) RETURNING id`).run(user.id, name, name, fileOn(name), conversationId)).id;
const run = (kit, name, input) => kit.run({ id: 't1', name, input });

async function projectChat() {
  const boss = await person('Francis', { role: 'master' });
  const { id: projectId } = await db.prepare(`INSERT INTO projects (name, created_by) VALUES ('JVC School', ?) RETURNING id`).run(boss.id);
  const { id: conversationId } = await db.prepare(`INSERT INTO conversations (user_id, title) VALUES (?, 'JVC School · money') RETURNING id`).run(boss.id);
  await db.prepare('INSERT INTO project_money_chats (user_id, project_id, conversation_id) VALUES (?, ?, ?)').run(boss.id, projectId, conversationId);
  return { boss, projectId, conversationId, kit: drawingKit(boss, { conversationId, projectId, agentId: null }) };
}
const messages = (conversationId) => db.prepare(`SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id`).all(conversationId);

test('in a project chat a floor plan is read in the background; the result comes into the chat with a buzz', async () => {
  const { boss, conversationId, kit } = await projectChat();
  await doc(boss, 'ARCH_A102_Ground-Floor-Plan.pdf', conversationId);
  const started = await run(kit, 'read_drawing', { file: 'Ground-Floor' });
  assert.equal(started.is_error, undefined);
  assert.match(started.content, /being read now/);
  await drawingsIdle();
  const [m] = await messages(conversationId);
  assert.equal(m.role, 'assistant');
  assert.match(m.content, /\| CLASSROOM \| 1 \| 7 × 8 \| 56 \|/);
  assert.match(m.content, /Not floor plans, so not read: SECTIONS/);
  assert.deepEqual(pushes.map((p) => [p.ids, p.title, p.url.startsWith('/?projectmoney=')]), [[[boss.id], 'Drawing read', true]]);
  const r = await db.prepare('SELECT status, spent FROM drawing_readings').get();
  assert.deepEqual([r.status, Number(r.spent)], ['done', 0.3]);

  // Asked again: the same result, at once, without reading it again.
  const again = await run(kit, 'read_drawing', { file: 'ARCH_A102_Ground-Floor-Plan.pdf' });
  assert.match(again.content, /read before/);
  assert.equal(reads, 1);
  assert.equal((await messages(conversationId)).length, 2);
  const kept = await run(kit, 'drawing_readings', {});
  assert.match(kept.content, /CLASSROOM/);
  assert.match(kept.content, /Walls taken as 3 m high/);
  const taller = await run(kit, 'drawing_readings', { wall_height_m: 4 });
  assert.match(taller.content, /Walls taken as 4 m high/);
  assert.equal(reads, 1, 'a new height is worked out, not read again');
});

test('a file read by an older reader is read again', async () => {
  const { boss, conversationId, kit } = await projectChat();
  await doc(boss, 'old.pdf', conversationId);
  const path = (await db.prepare(`SELECT path FROM documents WHERE name = 'old.pdf'`).get()).path;
  await db.prepare(`INSERT INTO drawing_readings (user_id, name, path, status, floors, markdown, reader) VALUES (?, 'old.pdf', ?, 'done', '[]'::jsonb, 'old', 1)`).run(boss.id, path);
  const r = await run(kit, 'read_drawing', { file: 'old.pdf' });
  assert.match(r.content, /being read now/);
  await drawingsIdle();
  assert.equal(reads, 1);
});

test('a reading that fails, or goes past its limit, says so in the chat', async () => {
  const { boss, conversationId, kit } = await projectChat();
  await doc(boss, 'plan.pdf', conversationId);
  const was = reading;
  reading = async (row, { spend }) => { await spend(3); await spend(3); return { floors: [], skipped: [] }; };
  try {
    await run(kit, 'read_drawing', { file: 'plan.pdf' });
    await drawingsIdle();
  } finally { reading = was; }
  const [m] = await messages(conversationId);
  assert.match(m.content, /could not read plan\.pdf: it reached the limit of \$5/);
  assert.equal(pushes[0].title, 'Drawing not read');
});

test('which files a project chat may read: never an outside person\'s, nor a colleague\'s private one', async () => {
  const { conversationId, projectId } = await projectChat();
  const staff = await person('Tauqeer');
  const outsider = await person('Jeff', { external: true });
  await doc(outsider, 'secret-plan.pdf');
  const theirs = await doc(staff, 'staff-plan.pdf');
  await assert.rejects(findDrawing(await db.prepare(`SELECT * FROM users WHERE role = 'master'`).get(), { conversationId, projectId, file: 'secret-plan' }), /No file/);
  const other = await person('Arzhel');
  await assert.rejects(findDrawing(other, { conversationId: 0, projectId, file: 'staff-plan' }), /No file/);
  assert.equal((await findDrawing(staff, { conversationId: 0, projectId, file: 'staff-plan' })).id, theirs);
  // A file sent on the project's page is the project's: anyone in its chat may have it read.
  const boss = await db.prepare(`SELECT * FROM users WHERE role = 'master'`).get();
  const onPage = await doc(boss, 'site-plan.pdf', conversationId);
  assert.equal((await findDrawing(other, { conversationId: 0, projectId, file: 'site-plan' })).id, onPage);
  assert.equal(drawingKit(outsider, { conversationId, projectId }).definitions.length, 0);
});

test('in a mini app, "read this plan" reads it in the background into that chat, and the next question sees the result', async () => {
  const maker = await person('Francisca');
  await db.prepare(`INSERT INTO module_access (user_id, module) VALUES (?, 'mini_apps')`).run(maker.id);
  const model = (...replies) => {
    const seen = [];
    return { seen, messages: { create: async (req) => { seen.push(req); const r = replies[Math.min(seen.length - 1, replies.length - 1)]; return { content: [{ type: 'text', text: JSON.stringify(r) }] }; } } };
  };
  const { id } = await design(maker, null, 'Construction tracker', [], { ai: model({ reply: 'Made.', definition: materialRequest() }) });
  const file = { name: 'Ground floor.pdf', mime: 'application/pdf', buffer: Buffer.from('%PDF-1.4') };
  const app = await talk(maker, id, 'read this floor plan', [file], { chat: 'new', ai: model({ reply: 'Reading it now; it comes here.', actions: [{ do: 'read_drawing', file: 'Ground floor.pdf' }], title: 'Floor plan' }) });
  assert.match(app.talk.find((t) => t.said.startsWith('read this floor plan')).changes.join(' '), /Reading the drawing Ground floor\.pdf/);
  await drawingsIdle();
  const talks = await db.prepare('SELECT said, reply FROM mini_app_talk WHERE app_id = ? AND chat_id IS NOT NULL ORDER BY id').all(id);
  assert.equal(talks.length, 2);
  assert.match(talks[1].reply, /CLASSROOM/);
  assert.equal(pushes[0].url, `/?miniapp=${id}`);

  const ask = model({ reply: 'One classroom of 56 m².', actions: [] });
  await talk(maker, id, 'how big is the classroom?', [], { chat: app.chat_id, ai: ask });
  assert.match(ask.seen[0].messages[0].content.at(-1).text, /Drawings read for this app[\s\S]*CLASSROOM \| 1 \| 7 × 8 \| 56/);

  const missing = await talk(maker, id, 'read the roof plan', [], { chat: 'new', ai: model({ reply: 'Reading it.', actions: [{ do: 'read_drawing', file: 'Roof.pdf' }] }) });
  assert.match(missing.talk.at(-1).reply, /could not find the file "Roof\.pdf"/);
});
