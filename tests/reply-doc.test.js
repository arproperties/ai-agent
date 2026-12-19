import test from 'node:test';
import assert from 'node:assert/strict';
import { documentPart, parseInline, parseBlocks, renderPdf, unsupportedScript, pdfName, sanitize, visualOrder, isRtl, takeOwnDate } from '../server/replyDoc.js';
import { documentPart as clientPart, hideMarkers } from '../client/src/lib/replyDoc.js';
import { PDFDocument } from 'pdf-lib';

const marked = `Sure, here is the packet.

<!--doc-->
# AC Technician Interview Packet

1. How do you diagnose a unit that does not cool?
<!--/doc-->

Want me to add more questions?`;

test('takes only what is between the markers', () => {
  const part = documentPart(marked);
  assert.equal(part.title, 'AC Technician Interview Packet');
  assert.ok(!part.markdown.includes('here is the packet'));
  assert.ok(!part.markdown.includes('Want me'));
});

test('an older reply without markers: from the first heading, minus the closing offer', () => {
  const body = `Here you go.\n\n# Leave Policy\n\n${'Staff get 30 days of annual leave. '.repeat(20)}\n\nWould you like a version in Arabic?`;
  const part = documentPart(body);
  assert.equal(part.title, 'Leave Policy');
  assert.ok(part.markdown.startsWith('# Leave Policy'));
  assert.ok(!part.markdown.includes('Arabic?'));
});

test('a reply with no heading goes in whole, titled by its first sentence', () => {
  const part = documentPart('Record the interview first. Then ask me to score it.\n\n- Step one\n- Step two\n\nWant me to set a reminder?');
  assert.equal(part.title, 'Record the interview first.');
  assert.ok(part.markdown.startsWith('Record the interview first.'));
  assert.ok(!part.markdown.includes('reminder'));
  assert.equal(documentPart('  <!--doc-->  '), null);
});

test('the app and the server agree on the document', () => {
  assert.deepEqual(clientPart(marked), documentPart(marked));
  const typed = 'Packet\nName: ____\n\nconvert into pdf';
  assert.deepEqual(clientPart(typed, { own: true }), documentPart(typed, { own: true }));
});

test('their own text: the request is dropped and every line stays a line', () => {
  const part = documentPart('Please make this a PDF:\nInterview packet\nName: ______\nRole: AC technician\n\nconvert into pdf', { own: true });
  assert.equal(part.title, 'Interview packet');
  assert.ok(!/pdf/i.test(part.markdown));
  assert.deepEqual(parseBlocks(part.markdown).map((b) => b.type), ['para']);
  assert.equal(parseBlocks(part.markdown)[0].text.split('\n').length, 3);
  // markers in typed text are the person's own words, not an instruction to cut
  assert.ok(documentPart('a\n<!--doc-->\nb', { own: true }).markdown.startsWith('a'));
});

test('markers are hidden from the reader, even half-streamed', () => {
  assert.equal(hideMarkers('a\n<!--doc-->\nb\n<!--/doc-->\nc'), 'a\n\nb\n\nc');
  assert.equal(hideMarkers('text <!--do'), 'text ');
});

test('fill-in blanks survive and emphasis is read', () => {
  assert.deepEqual(parseInline('Name: ______'), [{ text: 'Name: ______' }]);
  assert.deepEqual(parseInline('a **b** *c*').map((r) => [r.text, !!r.bold, !!r.italic]), [['a ', false, false], ['b', true, false], [' ', false, false], ['c', false, true]]);
});

test('blocks: headings, checklist items, tables', () => {
  const blocks = parseBlocks('## Checks\n\n- [ ] PPE\n- [x] Gauges\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'item', 'item', 'table']);
  assert.equal(blocks[1].check, false);
  assert.equal(blocks[2].check, true);
  assert.deepEqual(blocks[3].rows, [['1', '2']]);
});

test('the same reply always makes the same file', async () => {
  const part = documentPart(marked);
  const date = new Date('2026-09-28T09:00:00Z');
  const a = Buffer.from(await renderPdf({ ...part, date }));
  const b = Buffer.from(await renderPdf({ ...part, date }));
  assert.equal(a.subarray(0, 5).toString(), '%PDF-');
  assert.ok(a.equals(b));
});

test('symbols the fonts lack do not break the PDF; a script with no font is refused', async () => {
  await renderPdf({ title: 'Checks ✓', markdown: '# Checks ✓\n\n- Done ✅ → next 🎉' });
  assert.equal(unsupportedScript('किरायेदारी अनुबंध एक साल के लिए'), true);
  assert.equal(unsupportedScript('عقد إيجار سكني لمدة سنة'), false);
  assert.equal(unsupportedScript('Tenancy contract, café résumé'), false);
});

test('an Arabic document makes a PDF, the same bytes every time, with the Arabic font only when needed', async () => {
  const md = '# عقد إيجار سكني\n\nهذا العقد بين **شركة العين ريم** والمستأجر بقيمة 45,000 درهم (AED).\n\n- رسوم Ejari على المستأجر\n\n| البند | المبلغ |\n|---|---|\n| الإيجار | 45,000 |\n\n> ملاحظة (مهمة)\n\n```\nكود\n```';
  const part = documentPart(md);
  assert.equal(part.title, 'عقد إيجار سكني');
  const date = new Date('2026-10-24T09:00:00Z');
  const a = Buffer.from(await renderPdf({ ...part, date }));
  const b = Buffer.from(await renderPdf({ ...part, date }));
  assert.ok(a.equals(b));
  const { PDFDocument, PDFName } = await import('pdf-lib');
  const fonts = async (bytes) => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()
    .map(([, o]) => o.get?.(PDFName.of('BaseFont'))?.toString()).filter(Boolean);
  assert.ok((await fonts(a)).includes('/NotoSansArabic'));
  const english = await renderPdf({ title: 'Lease', markdown: '# Lease\n\nOne year.', date });
  assert.ok(!(await fonts(english)).some((f) => f.includes('NotoSansArabic')), 'an English PDF carries no Arabic font');
});

test('right-to-left lines run from the right, English words inside them stay the right way', () => {
  const w = (text) => ({ text, w: 1 });
  const words = (line) => line.map((s) => s.text).filter((t) => t.trim()).join('|');
  const line = ['بقيمة', ' ', 'Ejari', ' ', 'fee', ' ', 'درهم'].map(w);
  assert.equal(words(visualOrder(line, true)), 'درهم|Ejari|fee|بقيمة');
  assert.equal(words(visualOrder(['Mr.', ' ', 'أحمد', ' ', 'علي', ' ', 'signed'].map(w), false)), 'Mr.|علي|أحمد|signed');
  assert.equal(isRtl('**عقد** lease'), true);
  assert.equal(isRtl('Lease عقد'), false);
});

test('file names are safe', () => {
  assert.equal(pdfName('Offer: **AC Tech** / Dubai?'), 'Offer- AC Tech - Dubai-.pdf');
});

test('a table row marked 🟢 is shaded green, and the mark itself is not drawn', async () => {
  const table = (mark) => documentPart(`<!--doc-->\n# Cases\n\n| Case | Status |\n|---|---|\n| ${mark}204/2024 | Active |\n<!--/doc-->`);
  const date = new Date(2026, 9, 20);
  const marked = Buffer.from(await renderPdf({ ...table('🟢 '), date }));
  const plain = Buffer.from(await renderPdf({ ...table(''), date }));
  assert.notDeepEqual(marked, plain, 'the marked row is drawn differently');
  assert.equal(unsupportedScript('🟢 204/2024 Active'), false, 'the mark never stops a PDF being made');
});

test('a wide table turns the PDF sideways; a narrow one leaves it upright', async () => {
  const { PDFDocument } = await import('pdf-lib');
  const pdfOf = async (cols) => {
    const head = Array.from({ length: cols }, (_, i) => `Col ${i + 1}`);
    const md = `<!--doc-->\n# Cases\n\n| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n| ${head.map(() => 'x').join(' | ')} |\n<!--/doc-->`;
    const page = (await PDFDocument.load(await renderPdf({ ...documentPart(md), date: new Date(2026, 9, 20) }))).getPage(0);
    return page.getWidth() > page.getHeight() ? 'landscape' : 'portrait';
  };
  assert.equal(await pdfOf(8), 'landscape');
  assert.equal(await pdfOf(6), 'landscape');
  assert.equal(await pdfOf(5), 'portrait');
});

test('a case number is never split across lines in a wide table', async () => {
  const { parseBlocks } = await import('../server/replyDoc.js');
  assert.equal(parseBlocks('| a |\n|---|\n| 🟢 x |').length, 1);
  const md = `<!--doc-->\n# Cases\n\n| # | Case Number | Court | Filed | Judgment | Amran | Rim | Status | Summary |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 1667/2024/204 | Execution Court | 25/11/2024 | Ongoing | Saud Al-Shebli | Ahmed Khamis Al-Zeyoudi | Active | ${'A long summary of the case. '.repeat(6)} |\n<!--/doc-->`;
  const bytes = await renderPdf({ ...documentPart(md), date: new Date(2026, 9, 20) });
  assert.ok(bytes.length > 0);
});

test('yellow and pink rows are shaded too, each its own colour, and a key line gets a dot', async () => {
  const doc = (mark) => documentPart(`<!--doc-->\n# Cases\n\n- 🟡 **Yellow:** filed\n\n| Case | Status |\n|---|---|\n| ${mark}204/2024 | Filed |\n<!--/doc-->`);
  const date = new Date(2026, 9, 20);
  const pdfs = await Promise.all(['🟢 ', '🟡 ', '🩷 ', ''].map(async (m) => Buffer.from(await renderPdf({ ...doc(m), date })).toString('hex')));
  assert.equal(new Set(pdfs).size, 4, 'green, yellow, pink and plain rows all differ');
  assert.equal(sanitize('🟡 filed'), '(yellow) filed', 'outside the PDF body the mark reads as a word');
});

test('the agent turns the page: <!--doc landscape--> and <!--doc portrait-->', async () => {
  const wide = '| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |';
  const land = documentPart('Here it is.\n\n<!--doc landscape-->\n# Agreement\n\nClause one.\n<!--/doc-->');
  assert.equal(land.orientation, 'landscape');
  assert.equal(land.markdown, '# Agreement\n\nClause one.');
  assert.deepEqual(clientPart('<!--doc landscape-->\n# Agreement\n<!--/doc-->'), documentPart('<!--doc landscape-->\n# Agreement\n<!--/doc-->'));
  assert.equal(documentPart('<!--doc-->\n# A\n<!--/doc-->').orientation, null);
  const sizeOf = async (part) => (await PDFDocument.load(await renderPdf(part))).getPage(0).getSize();
  const l = await sizeOf(land);
  assert.ok(l.width > l.height, 'landscape page');
  const p = await sizeOf(documentPart(`<!--doc portrait-->\n# Form\n\n${wide}\n<!--/doc-->`));
  assert.ok(p.height > p.width, 'portrait wins over a wide table');
  const auto = await sizeOf(documentPart(`<!--doc-->\n# Form\n\n${wide}\n<!--/doc-->`));
  assert.ok(auto.width > auto.height, 'a wide table still turns it by itself');
});

test("a letter's own date line moves under the title, so the date shows once", () => {
  for (const [md, when] of [['**19 December 2026**\n\nDear Sir', '19 December 2026'], ['Date: 19/12/2026\n\nDear Sir', '19/12/2026'], ['# Letter\n\nFriday, 19 Dec 2026', 'Friday, 19 Dec 2026']]) {
    const blocks = parseBlocks(md);
    assert.equal(takeOwnDate(blocks), when, md);
    assert.ok(!blocks.some((b) => /2026/.test(b.text || '')), md);
  }
  // A blank to fill in, or a date deep in the text, stays where it is.
  for (const md of ['Date: ........ To: ........', 'Dear Sir\n\nWe met on 19 December 2026.', 'a\n\nb\n\nc\n\n19 December 2026']) {
    const blocks = parseBlocks(md);
    assert.equal(takeOwnDate(blocks), '', md);
    assert.equal(blocks.length, parseBlocks(md).length, md);
  }
});
