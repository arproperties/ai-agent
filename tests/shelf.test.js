import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';
import { shelfKit, spellingMatch, soundKey, MAX_LIST, searchShelf, shelfPointers } from '../server/shelf.js';
import { libraryCatalog } from '../server/files.js';

test.after(() => closeDb());

const doc = async (userId, title, { name = `${title}.pdf`, kind = 'doc', shared = false, text = '' } = {}) => {
  const { id } = await db.prepare(`INSERT INTO documents (user_id, name, title, kind, shared, status)
    VALUES (?, ?, ?, ?, ?, 'ready') RETURNING id`).run(userId, name, title, kind, shared);
  // No embedding: these rows are found by words alone, which is all the tests need.
  for (const t of [].concat(text || [])) {
    await db.prepare('INSERT INTO chunks (user_id, document_id, text, shared) VALUES (?, ?, ?, ?)').run(userId, id, `[${title}] ${t}`, shared);
  }
  return id;
};

async function fixture() {
  await reset();
  const masterId = await makeUser('Master');
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(masterId);
  const master = await db.prepare('SELECT * FROM users WHERE id = ?').get(masterId);
  const rona = await db.prepare('SELECT * FROM users WHERE id = ?').get(await makeUser('Rona'));
  return { master, rona };
}

const call = async (user, name, input) => (await shelfKit(user).run({ id: 't', name, input }));

test('an old file is found by its title, however many newer ones there are', async () => {
  const { master } = await fixture();
  const contract = await doc(master.id, 'JVC School – Concrete Structure Contract AED 26.2M');
  for (let i = 0; i < 60; i++) await doc(master.id, `Site photo ${i}`, { kind: 'image' });

  const catalog = await libraryCatalog(master);
  assert.ok(!catalog.files.some((l) => l.includes('Structure Contract')), 'it has fallen off the newest-files list');

  const found = await call(master, 'search_files', { query: 'structure contract' });
  assert.match(found.content, new RegExp(`#${contract} JVC School – Concrete Structure Contract`));
});

test('a name spelt the way it was heard still finds the file', async () => {
  const { master } = await fixture();
  const receipt = await doc(master.id, 'Transfer receipt – AED 600,000 to AL ADEEB');
  await doc(master.id, 'Trade licence renewal 2026');

  for (const heard of ['Aladeb', 'Aladeep', 'al adeeb']) {
    const found = await call(master, 'search_files', { query: `${heard} receipt` });
    assert.match(found.content, new RegExp(`#${receipt} `), `"${heard}" finds it`);
  }
  assert.ok(spellingMatch('aladeb', 'aladeeb') > 0.6);
  assert.equal(spellingMatch('licence', 'invoice') > 0.6, false, 'different words stay different');
});

test('a file is found by what is written inside it', async () => {
  const { master } = await fixture();
  const verdict = await doc(master.id, 'Eviction verdict – Park Place F201', { text: 'The tenant Haley Morgan is ordered to vacate unit F201.' });
  await doc(master.id, 'Chiller maintenance quotation', { text: 'Annual maintenance of two chillers.' });

  const found = await call(master, 'search_files', { query: 'Haley case' });
  assert.match(found.content, new RegExp(`#${verdict} Eviction verdict`));
  assert.match(found.content, /Haley Morgan is ordered to vacate/, 'with the lines that matched');
});

test('a name that is only in the summary of a file finds it, spelt as it was heard', async () => {
  const { master } = await fixture();
  const verdict = await doc(master.id, 'Eviction verdict – Park Place F201, non-payment', { text: 'The defendant is ordered to vacate unit F201.' });
  await db.prepare('UPDATE documents SET summary = ? WHERE id = ?').run('Eviction of the tenant Hailey from Park Place F201 for unpaid rent.', verdict);
  await doc(master.id, 'Chiller maintenance quotation', { text: 'Annual maintenance of two chillers.' });

  const found = await call(master, 'search_files', { query: 'Haley case' });
  assert.match(found.content.split('\n')[1], new RegExp(`^#${verdict} `), 'first in the list');
  assert.match(found.content, /About: Eviction of the tenant Hailey/, 'with what the file is about');
});

test('nobody finds or opens a file that is not theirs and not shared', async () => {
  const { master, rona } = await fixture();
  const priv = await doc(master.id, 'Salary sheet October', { text: 'Salaries for October.' });
  const pub = await doc(master.id, 'Leave policy handbook', { shared: true, text: 'Annual leave is 30 days.' });

  const none = await call(rona, 'search_files', { query: 'salary sheet' });
  assert.doesNotMatch(none.content, /Salary sheet/);
  assert.match(none.content, /No saved file matches/);
  assert.equal((await call(rona, 'read_file', { id: priv })).is_error, true);

  assert.match((await call(rona, 'search_files', { query: 'leave policy' })).content, new RegExp(`#${pub} `));
  assert.match((await call(rona, 'read_file', { id: pub })).content, /Annual leave is 30 days\./);
});

test('the master finds and opens what a team member uploaded, private files too, and by who uploaded them', async () => {
  const { master, rona } = await fixture();
  const said = await db.prepare('SELECT * FROM users WHERE id = ?').get(await makeUser('Said'));
  const tax = await doc(said.id, 'Tax Invoice 1363 – Black Sand Supply', { text: 'Black sand 20 tonnes, AED 4,200.' });
  const memo = await doc(said.id, 'Cash memo – vehicle recovery 250 AED');
  const other = await doc(rona.id, 'Tax Invoice – ABEL Hardware');
  // An invoice that only mentions the name is not one he uploaded.
  const mention = await doc(master.id, 'Invoice to customer Gul Said', { text: 'Bill to: Gul Said.' });

  const all = await call(master, 'search_files', { uploaded_by: 'said' });
  assert.match(all.content, /^2 saved files uploaded by Said/);
  assert.match(all.content, new RegExp(`#${memo} Cash memo[^\\n]*uploaded by Said on \\d{4}-\\d{2}-\\d{2}`));
  assert.match(all.content, new RegExp(`#${tax} `));
  for (const id of [other, mention]) assert.doesNotMatch(all.content, new RegExp(`#${id} `));

  const byEmail = await call(master, 'search_files', { query: 'black sand', uploaded_by: said.email });
  assert.match(byEmail.content, new RegExp(`#${tax} `));
  assert.doesNotMatch(byEmail.content, new RegExp(`#${memo} `));

  assert.match((await call(master, 'search_files', { query: 'ABEL hardware' })).content, new RegExp(`#${other} [^\\n]*uploaded by Rona`), 'private files of anyone, for the master');
  assert.match((await call(master, 'read_file', { id: tax })).content, /AED 4,200/);
  assert.match((await call(master, 'search_files', { uploaded_by: 'Nobodyhere' })).content, /Nobody called "Nobodyhere"/);

  // Nobody else gets the same view.
  assert.match((await call(rona, 'search_files', { uploaded_by: 'Said' })).content, /No saved file uploaded by Said/);
  assert.equal((await call(rona, 'read_file', { id: tax })).is_error, true);
});

test('a name spelt as heard still finds the person: Syed is Said, Saif is not', () => {
  for (const w of ['syed', 'saeed', 'sayed', 'saied']) assert.equal(soundKey(w), soundKey('said'), w);
  assert.equal(soundKey('muhammed'), soundKey('mohammad'));
  assert.notEqual(soundKey('saif'), soundKey('said'));
});

test('"what has Syed purchased" gives what Said uploaded first, not files that only mention Syed', async () => {
  const { master } = await fixture();
  const said = await makeUser('Said');
  const bill = await doc(said, 'Invoice Royal Home Building Materials', { text: 'Cement 20 bags, AED 400.' });
  // The master's old ledger: it says Syed, but Said did not upload it.
  const ledger = await doc(master.id, 'General Ledger – Syed Purchaser Account', { text: 'Mr Syed Purchaser, generator oil.' });

  const byName = await call(master, 'search_files', { uploaded_by: 'Syed' });
  assert.match(byName.content, new RegExp(`^1 saved files uploaded by Said[\\s\\S]*#${bill} `));

  const asked = (await call(master, 'search_files', { query: 'Syed purchases school site' })).content;
  assert.match(asked, /names Said from the team/);
  assert.match(asked, new RegExp(`#${bill} `));
  assert.doesNotMatch(asked, new RegExp(`#${ledger} `), 'nothing mixed in that Said did not upload');

  // All of them, however many: none held back for being old.
  for (let i = 0; i < 45; i++) await doc(said, `Receipt ${i}`);
  const all = (await call(master, 'search_files', { uploaded_by: 'Said' })).content;
  assert.match(all, /^46 saved files uploaded by Said/);
  assert.match(all, new RegExp(`#${bill} `), 'the oldest is listed too');

  // A plain word that sounds like the name is not the person.
  assert.doesNotMatch((await call(master, 'search_files', { query: 'ledger left side' })).content, /from the team/);
});

test('someone with thousands of files: naming them searches every file as usual, and their uploads list stops at the newest 150', async () => {
  const { master } = await fixture();
  const said = await makeUser('Said');
  await db.prepare(`INSERT INTO documents (user_id, name, title, kind, shared, status)
    SELECT ?, 'r' || g || '.pdf', 'Receipt ' || g, 'doc', false, 'ready' FROM generate_series(1, ${MAX_LIST + 10}) g`).run(said);
  // The bill that names him, filed by someone else: what "the bill Said paid" is asking for.
  const bill = await doc(master.id, 'Cash bill AED 420 paid by Said – Chinaren');

  const asked = (await call(master, 'search_files', { query: 'Said cash bill Chinaren' })).content;
  assert.doesNotMatch(asked, /from the team/, 'not answered with every file he uploaded');
  assert.match(asked, new RegExp(`#${bill} `));
  assert.ok(asked.length < 20_000, 'and short');

  const all = (await call(master, 'search_files', { uploaded_by: 'Said' })).content;
  assert.match(all, new RegExp(`^${MAX_LIST + 10} saved files uploaded by Said - too many to list at once`));
  assert.equal(all.match(/^#\d+ /gm).length, MAX_LIST, 'only the newest are listed');
});

test('show_files hangs the files themselves on the reply, and only ones the person may open', async () => {
  const { master, rona } = await fixture();
  const said = await makeUser('Said');
  const bill = await doc(said, 'Tax Invoice 1363 – Black Sand Supply', { name: 'bill.jpg', kind: 'image' });
  const mine = await doc(rona.id, 'Rona receipt');

  const shown = [];
  const res = await shelfKit(master, { onShow: (f) => shown.push(...f) }).run({ id: 't', name: 'show_files', input: { ids: [bill, mine, 999999] } });
  assert.deepEqual(shown.map((f) => f.docId), [bill, mine], 'the master gets anyone\'s, in the order asked');
  assert.equal(shown[0].name, 'bill.jpg');
  assert.equal(shown[0].kind, 'image');
  assert.match(res.content, /Shown under your reply: #\d+ Tax Invoice 1363/);
  assert.match(res.content, /No saved file has the number #999999/);

  const hers = [];
  await shelfKit(rona, { onShow: (f) => hers.push(...f) }).run({ id: 't', name: 'show_files', input: { ids: [bill, mine] } });
  assert.deepEqual(hers.map((f) => f.docId), [mine], 'nobody else is shown a file that is not theirs');

  const { readableDocument } = await import('../server/files.js');
  assert.ok(await readableDocument(master, bill), 'so the master can open it from the chat');
  assert.equal(await readableDocument(rona, bill), undefined);
});

test('read_file gives the words of the file, and only the matching part when asked', async () => {
  const { master } = await fixture();
  const id = await doc(master.id, 'MEP Works Sub-Contract', {
    text: ['Clause 1. The contractor supplies all ducting.', 'Clause 9. NOCs are obtained by the main contractor.'],
  });

  const whole = await call(master, 'read_file', { id });
  assert.match(whole.content, /Clause 1\./);
  assert.match(whole.content, /Clause 9\./);
  assert.doesNotMatch(whole.content, /\[MEP Works Sub-Contract\] Clause/, 'the search label is not part of the file');

  const part = await call(master, 'read_file', { id, search: 'NOCs' });
  assert.match(part.content, /Clause 9\./);
  assert.doesNotMatch(part.content, /Clause 1\./);
});

test('the newest-files list leaves captured facts out and says how many files there are', async () => {
  const { master } = await fixture();
  await doc(master.id, 'Trade licence 2026');
  for (let i = 0; i < 45; i++) await doc(master.id, `Notice period is ${i} days`, { kind: 'fact' });

  const catalog = await libraryCatalog(master);
  assert.equal(catalog.total, 1, 'facts are not files');
  assert.equal(catalog.files.length, 1);
  assert.match(catalog.files[0], /Trade licence 2026/);
});

// ---------- the Shelf screen's search box ----------
// It matched only what was typed, as one piece, in a title: "AC interview" never found
// "HVAC Technician Interview Pack". Now it is the chat's search.

test('the Shelf search box finds a file by any words in any order, a slip, or what is inside', async () => {
  const { master } = await fixture();
  const pack = await doc(master.id, 'HVAC Technician Interview Pack', { text: 'Part 1 technical questions on superheat and subcooling.' });
  const other = await doc(master.id, 'Tax Invoice – Fan Motor 275 pcs');

  assert.equal((await searchShelf(master, 'interview technician'))[0], pack);
  assert.equal((await searchShelf(master, 'technican intervew'))[0], pack, 'spelling slips');
  assert.equal((await searchShelf(master, 'subcooling'))[0], pack, 'a word only inside the file');
  assert.ok(!(await searchShelf(master, 'interview technician')).includes(other));
  assert.deepEqual(await searchShelf(master, '   '), []);
});

test("the Shelf search box never returns someone else's private file", async () => {
  const { master, rona } = await fixture();
  await doc(master.id, 'Salary sheet October', { text: 'Salaries for October.' });
  const pub = await doc(master.id, 'Leave policy handbook', { shared: true });
  assert.deepEqual(await searchShelf(rona, 'salary sheet'), []);
  assert.deepEqual(await searchShelf(rona, 'leave policy'), [pub]);
});

test('learned facts never come back from the Shelf search box', async () => {
  const { master } = await fixture();
  await doc(master.id, 'Interview scoring scale 1 to 5', { kind: 'fact', text: 'Interview scoring scale.' });
  assert.deepEqual(await searchShelf(master, 'interview scoring'), []);
});

test('a reply that sends them to the Shelf for a file gets those files put under it', () => {
  assert.deepEqual(shelfPointers("No, I can't open a Shelf file in the chat. It's #5153, CONTRACT MEP.pdf. Tap it on the Shelf screen to open it."), [5153]);
  assert.deepEqual(shelfPointers('It is #5153 and is saved on your Shelf. Open it from the Shelf screen. There is also #5124.'), [5153, 5124]);
  // Naming a file without sending them off for it is left alone.
  assert.deepEqual(shelfPointers('The contract is #5153, dated 02/03/2026; the price is AED 12,700,000.'), []);
});
