import './helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, rgb } from 'pdf-lib';
import { keptFrom, mergeAcross, pageSummary, readingMarkdown, openDrawing, readPage, piecesOf } from '../server/drawingRead.js';

const piece = (r, c, core, box) => ({ r, c, core, box });

test('a thing is kept only from the piece whose core holds it', () => {
  // Box 0..200 with core 50..150: the middle of the box is kept, its edge is not.
  const p = piece(0, 0, [50, 50, 150, 150], [0, 0, 200, 200]);
  const out = keptFrom([
    { kind: 'door', x: 0.5, y: 0.5 },
    { kind: 'door', x: 0.1, y: 0.5 }, // in the overlap: the next piece keeps it
    { kind: 'room', label: 'CLASSROOM', w: '7.00', l: '8', x: 0.5, y: 0.4 },
    { kind: 'cat', x: 0.5, y: 0.5 }, // not a kind Reem knows
    { kind: 'wc', x: 'left', y: 0.5 },
  ], p);
  assert.deepEqual(out.map((i) => i.kind), ['door', 'room']);
  assert.deepEqual([out[1].w, out[1].l, out[1].x, out[1].y], [7, 8, 100, 80]);
});

test('one thing seen from two pieces is counted once; two things side by side stay two', () => {
  const items = [
    { kind: 'stair', label: 'STAIR-3', x: 908, y: 1117, piece: '1-1' },
    { kind: 'stair', label: null, x: 898, y: 993, piece: '0-1' }, // the same stair, guessed from its top half
    { kind: 'parking', x: 977, y: 396, piece: '0-2' },
    { kind: 'parking', x: 977, y: 443, piece: '1-2' }, // the same long bay
    { kind: 'parking', x: 1044, y: 396, piece: '0-2' }, // the next bay, same piece: never merged
    { kind: 'room', label: 'Classroom', x: 100, y: 100, piece: '0-0', w: 7, l: null },
    { kind: 'room', label: 'CLASSROOM', x: 150, y: 110, piece: '0-1', w: null, l: 8 },
    { kind: 'room', label: 'LAB', x: 120, y: 100, piece: '0-1' },
  ];
  const out = mergeAcross(items);
  assert.equal(out.filter((i) => i.kind === 'stair').length, 1);
  assert.equal(out.find((i) => i.kind === 'stair').label, 'STAIR-3');
  assert.equal(out.filter((i) => i.kind === 'parking').length, 2);
  const rooms = out.filter((i) => i.kind === 'room');
  assert.deepEqual(rooms.map((r) => [r.label, r.w, r.l]), [['Classroom', 7, 8], ['LAB', undefined, undefined]]);
  assert.ok(out.every((i) => !('piece' in i)));
});

test('the sums are worked out in code, and the report groups rooms of the same name', () => {
  const s = pageSummary({
    page: 1, floor: 'Ground floor', scale: '1 : 100', notes: ['TOTAL CAR PARKING = 94 NOS'],
    items: [
      { kind: 'room', label: 'CLASSROOM', w: 7, l: 8 }, { kind: 'room', label: 'Classroom', w: 6.5, l: 8 },
      { kind: 'room', label: 'STORE', w: null, l: null },
      { kind: 'door', label: 'D02' }, { kind: 'door', label: 'D01' }, { kind: 'door', label: null }, { kind: 'door', label: 'D10' },
      { kind: 'wc' }, { kind: 'wc' }, { kind: 'basin' },
    ],
  });
  assert.equal(s.room_area, 108);
  assert.deepEqual(s.doors, [{ tag: 'D01', count: 1 }, { tag: 'D02', count: 1 }, { tag: 'D10', count: 1 }, { tag: 'no tag', count: 1 }]);
  assert.deepEqual([s.counts.wc, s.counts.basin, s.counts.lift], [2, 1, 0]);
  const md = readingMarkdown('A102.pdf', [s, { ...s, floor: 'First floor' }]);
  assert.match(md, /\| Classroom \| 2 \| 6\.5 × 8, 7 × 8 \| 108 \|/);
  assert.match(md, /\| STORE \| 1 \| — \| — \|/);
  assert.match(md, /Doors: 4 \(D01 × 1, D02 × 1, D10 × 1, no tag × 1\)/);
  assert.match(md, /TOTAL CAR PARKING = 94 NOS/);
  assert.match(md, /### All floors\nRooms 6, doors 8, windows 0, WCs 4, Basins 2\./);
  assert.match(readingMarkdown('x.pdf', []), /No floor plans/);
});

async function samplePlan() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([1000, 700]);
  // Walls all over the sheet, so every piece has ink and is read.
  for (let x = 20; x < 1000; x += 60) page.drawLine({ start: { x, y: 10 }, end: { x, y: 690 }, thickness: 2, color: rgb(0, 0, 0) });
  for (let y = 20; y < 700; y += 60) page.drawLine({ start: { x: 10, y }, end: { x: 990, y }, thickness: 2, color: rgb(0, 0, 0) });
  return Buffer.from(await pdf.save());
}

test('a page is cut into overlapping pieces and each thing counted once; a sheet that is not a plan is not cut', async () => {
  const { m, doc } = await openDrawing(await samplePlan());
  const { pieces, cols, rows } = piecesOf(m, doc.loadPage(0));
  assert.equal(cols * rows, pieces.length);
  assert.ok(pieces.length >= 4);
  const seen = [];
  let spent = 0;
  const ai = {
    messages: {
      create: async (req) => {
        seen.push(req);
        const isOverview = req.system.startsWith('You look at one sheet');
        // Every piece reports a door in its very middle (its own, in its core) and one on its left edge (its neighbour's).
        const text = isOverview ? JSON.stringify({ plan: true, title: 'GROUND FLOOR PLAN', floor: 'Ground floor', scale: '1:100', notes: [] })
          : JSON.stringify({ items: [{ kind: 'door', label: null, x: 0.5, y: 0.5 }, { kind: 'door', label: null, x: 0.01, y: 0.5 }] });
        return { model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text }] };
      },
    },
  };
  const p = await readPage(doc, m, 0, { ai, spend: (c) => { spent += c; } });
  assert.equal(p.plan, true);
  assert.equal(p.floor, 'Ground floor');
  assert.equal(seen.length, 1 + pieces.length);
  // The left-edge door of a piece is its neighbour's, kept there; on the sheet's own left edge there is no neighbour, so it is kept.
  assert.equal(p.items.filter((i) => i.kind === 'door').length, pieces.length + rows, 'one door per piece, the overlap ones dropped');
  assert.ok(spent > 0);
  assert.equal(seen[1].messages[0].content[0].type, 'image');

  const notPlan = { messages: { create: async () => ({ usage: {}, content: [{ type: 'text', text: '{"plan": false, "title": "SECTIONS"}' }] }) } };
  const s = await readPage(doc, m, 0, { ai: notPlan });
  assert.deepEqual([s.plan, s.title], [false, 'SECTIONS']);
});

test('the scale written on an ISO sheet gives metres per point; anything else measures nothing', async () => {
  const { metresPerPoint } = await import('../server/drawingRead.js');
  assert.equal(Math.round(metresPerPoint('1 : 100', 3370) * 1e5) / 1e5, 0.03528); // A0 at 1:100
  assert.equal(Math.round(metresPerPoint('1:50', 2384) * 1e5) / 1e5, 0.01764); // A1 at 1:50
  assert.equal(metresPerPoint('NTS', 3370), null);
  assert.equal(metresPerPoint('1:100', 1000), null, 'not a standard sheet');
});

test('a wall crossing pieces is cut to each core, so it is measured once', async () => {
  const { wallsFrom } = await import('../server/drawingRead.js');
  // Box 0..200, core 50..150. A wall right across the box keeps only its 100-point middle.
  const p = { box: [0, 0, 200, 200], core: [50, 50, 150, 150] };
  const [w] = wallsFrom([{ x1: 0, y1: 0.5, x2: 1, y2: 0.5, t: 'thick' }], p);
  assert.deepEqual([w.x1, w.x2, w.y1, w.thin], [50, 150, 100, false]);
  assert.equal(wallsFrom([{ x1: 0, y1: 0.1, x2: 1, y2: 0.1 }], p).length, 0, 'in the overlap only: the neighbour has it');
  assert.equal(wallsFrom([{ x1: 'a', y1: 0, x2: 1, y2: 1 }], p).length, 0);
  assert.equal(wallsFrom([{ x1: 0.5, y1: 0.4, x2: 0.5, y2: 0.6, t: 'thin' }], p)[0].thin, true);
});

test('blockwork is worked out in code: length x height, less the doors, 12.5 blocks a m2, 23 AED a m2', async () => {
  const { blockwork, pageSummary, readingMarkdown } = await import('../server/drawingRead.js');
  const f = pageSummary({
    page: 1, floor: 'Ground floor', scale: '1:100', notes: [], metres_per_point: 0.05,
    items: [{ kind: 'door' }, { kind: 'door' }],
    walls: [{ x1: 0, y1: 0, x2: 1600, y2: 0, thin: false }, { x1: 0, y1: 0, x2: 0, y2: 400, thin: true }], // 80 m thick, 20 m thin
  });
  assert.deepEqual(f.walls_m, { thick: 80, thin: 20 });
  const b = blockwork(f, 3);
  // 300 m2 of wall less 2 doors (4.4 m2) shared 80/20: 236.48 -> 236 and 59.12 -> 59
  assert.deepEqual([b.area20, b.area10, b.area, b.blocks20, b.blocks10, b.labour, b.plaster], [236, 59, 295, 2950, 738, 295 * 23, 295 * 2 * 22]);
  assert.equal(blockwork(f, 4).area, 395);
  assert.equal(blockwork({ ...f, walls_m: null }), null);
  const md = readingMarkdown('A102.pdf', [f], { height: 3 });
  assert.match(md, /\| \*\*Total\*\* \| 100 m \| \*\*295 m²\*\* \| \*\*3,688\*\* \|/);
  assert.match(md, /Labour at 23 AED\/m²: 6,785 AED/);
  assert.match(md, /rough estimate/);
});
