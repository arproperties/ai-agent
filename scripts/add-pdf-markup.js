// PDFs filed before Reem read comments and markup, brought up to date.
//
// Notes, strike-outs and highlights sit on top of a PDF, apart from its text, and were never
// read: a contract sent back with its changes marked that way was filed as if unchanged.
// This finds filed PDFs that carry markup and adds it to their kept text and search pieces,
// so a chat that opens them again sees the changes. No AI and no cost: the markup is read
// from the file itself; only the search pieces are re-made, on the server's own model.
//
// Without --apply it only reports which files have markup.
//
// Usage (on the server):
//   node --env-file=.env scripts/add-pdf-markup.js
//   node --env-file=.env scripts/add-pdf-markup.js --apply
import { existsSync, readFileSync } from 'node:fs';
import { db, closeDb } from '../server/db.js';
import { pdfMarkup, markupNotice } from '../server/pdfText.js';
import { indexChunks } from '../server/knowledge.js';
import { fullText } from '../server/shelf.js';

const apply = process.argv.includes('--apply');
const { getDocumentProxy } = await import('unpdf');

const docs = await db.prepare(`SELECT * FROM documents WHERE status = 'ready' AND path IS NOT NULL
  AND kind IS DISTINCT FROM 'fact' AND (mime = 'application/pdf' OR name ~* '\\.pdf$') ORDER BY id`).all();

let found = 0;
let failed = 0;
for (const d of docs) {
  if (!existsSync(d.path)) continue;
  let markup = '';
  try {
    const pdf = await getDocumentProxy(new Uint8Array(readFileSync(d.path)), { verbosity: 0 });
    markup = await pdfMarkup(pdf);
    await pdf.cleanup?.();
  } catch (e) {
    failed++;
    console.warn(`  could not open #${d.id} ${d.name}: ${e.message}`);
    continue;
  }
  if (!markup) continue;
  const text = await fullText(d.id);
  if (text.includes('--- Comments and markup on this PDF')) continue; // filed since the fix
  found++;
  console.log(`  #${d.id} (user ${d.user_id}) ${d.name}: ${markup.split('\n').filter((l) => l.startsWith('- ')).length} marks`);
  if (!apply) continue;
  const whole = `${markupNotice(markup)}${text}${markup}`;
  await db.prepare(`INSERT INTO document_texts (document_id, text) VALUES (?, ?)
    ON CONFLICT (document_id) DO UPDATE SET text = EXCLUDED.text`).run(d.id, whole);
  await indexChunks(d, whole);
}

console.log(`${docs.length} filed PDFs checked; ${found} with markup not yet read${failed ? `; ${failed} could not be opened` : ''}.`);
if (!apply && found) console.log('Nothing changed. Run again with --apply to add their markup.');
await closeDb();
