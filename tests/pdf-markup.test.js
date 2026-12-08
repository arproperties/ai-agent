import test from 'node:test';
import assert from 'node:assert/strict';
import { closeDb } from './helpers/db.js';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { extractText } from '../server/knowledge.js';

test.after(() => closeDb());

// A contract sent back "with our comments": the changes are notes and strike-outs laid on
// top of the page, not part of its text. Reem read only the text and said nothing changed.
async function commentedContract({ marks = true } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const lines = [
    '1.1.3 Supply and installation of Concrete Panels by the Second Party.',
    '1.2 Duration: 45 working days from mobilization.',
    'Filler line so the page has enough text to count as a real text layer, not a scan.',
    'Another filler line so the page has enough text to count as a real text layer here.',
  ];
  lines.forEach((l, i) => page.drawText(l, { x: 72, y: 700 - i * 20, size: 12, font }));
  if (marks) {
    // Strike "Supply and" on the first line: find where those words sit.
    const x0 = 72 + font.widthOfTextAtSize('1.1.3 ', 12);
    const x1 = x0 + font.widthOfTextAtSize('Supply and', 12);
    const y0 = 697; const y1 = 711;
    const strike = pdf.context.obj({
      Type: 'Annot', Subtype: 'StrikeOut', Rect: [x0, y0, x1, y1],
      QuadPoints: [x0, y1, x1, y1, x0, y0, x1, y0], C: [1, 0, 0],
    });
    const note = pdf.context.obj({
      Type: 'Annot', Subtype: 'FreeText', Rect: [300, 600, 560, 620],
      Contents: PDFString.of('Installation only. Panels supplied by the First Party.'), DA: PDFString.of('/Helv 10 Tf 1 0 0 rg'),
    });
    const ink = pdf.context.obj({ Type: 'Annot', Subtype: 'Ink', Rect: [72, 500, 200, 560], InkList: [[72, 500, 200, 560]] });
    page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(strike), pdf.context.register(note), pdf.context.register(ink)]));
  }
  return Buffer.from(await pdf.save());
}

const read = (buffer) => extractText({ buffer, mimetype: 'application/pdf', originalname: 'contract.pdf' });

test('notes and strike-outs on a PDF are read, with the struck words', async () => {
  const text = await read(await commentedContract());
  assert.match(text, /^\[This PDF has comments and markup/, 'flagged at the top so a long file does not hide it');
  assert.match(text, /1\.1\.3 Supply and installation/, 'the printed text is still there');
  assert.match(text, /Page 1:/);
  assert.match(text, /Struck out: "Supply and"/);
  assert.match(text, /Note written on the page: "Installation only\. Panels supplied by the First Party\."/);
  assert.match(text, /1 drawn mark .* open the PDF/, 'a mark with no words is still mentioned');
});

test('a PDF with no comments reads exactly as before', async () => {
  const text = await read(await commentedContract({ marks: false }));
  assert.doesNotMatch(text, /Comments and markup|This PDF has comments/);
  assert.match(text, /1\.2 Duration/);
});
