import './helpers/db.js'; // first, as every test file (this one needs no database itself)
import test from 'node:test';
import assert from 'node:assert/strict';
import { documentHtml, inlineHtml } from '../server/htmlPdf.js';
import { unsupportedScript } from '../server/replyDoc.js';

// A PDF in any language (htmlPdf.js): the page the browser prints. What would go quietly
// wrong: an Urdu list laid out left to right (its numbers fell off the page, 2026-11-30), a
// colour mark lost, the title printed twice, or text getting into the page as markup.

const notice = `# Notice (Urdu & Hindi)

## اردو
1. ہر چیک لسٹ کو مکمل کرنا لازمی ہے

## हिंदी
1. हर चेकलिस्ट को पूरी तरह भरा जाना चाहिए

| نام | دستخط |
|---|---|
| | |`;

test('Urdu and Hindi on one page each read their own way', () => {
  assert.equal(unsupportedScript(notice), true, 'Hindi is what sends it to the browser');
  const html = documentHtml({ title: 'Notice (Urdu & Hindi)', markdown: notice, date: new Date('2026-11-30T10:00:00Z') });
  assert.match(html, /<ol dir="rtl">\s*<li dir="rtl"[^>]*>ہر/);
  assert.match(html, /<ol dir="ltr">\s*<li dir="ltr"[^>]*>हर/);
  assert.match(html, /<table dir="rtl">/);
  assert.equal(html.match(/Notice \(Urdu &amp; Hindi\)/g).length, 2, 'the title once on the page, once as the document title - not again as a heading');
  assert.match(html, /30 November 2026/);
});

test('inline markdown becomes markup, and nothing else does', () => {
  assert.equal(inlineHtml('**5%** of <b>wage</b>'), '<b>5%</b> of &lt;b&gt;wage&lt;/b&gt;');
  assert.match(inlineHtml('🟢 708'), /class="dot" style="background:#29a654"/);
  const html = documentHtml({ title: '摘要', markdown: '| 单位 | 状态 |\n|---|---|\n| 🔴 402 | 逾期 |' });
  assert.match(html, /<tr style="background:#fcd4d4">/, 'a red-marked row is shaded red');
});
