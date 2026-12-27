import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, makeUser, makeAgent, closeDb, db } from './helpers/db.js';
import { saveProject, proposeDelivery, acceptDelivery } from '../server/projects.js';
import {
  canSeeMoney, moneyProjects, moneyKit, projectBook, getCard, chatMoneyCards, saveMoneyCard, cancelMoneyCard, undoMoneyCard,
  proposeContract, proposeBill, proposePayment, proposeLink, proposeMilestones, proposeProgress, proposeLpo, proposeLpoUpdate, proposeNote, proposeCorrect,
  moneyChat, moneyChatBrief, moneyHere, moneyPage, projectFiles, newMoneyProject, setWatch, morningCheck, money, cleanDate,
} from '../server/projectMoney.js';

test.after(() => closeDb());

// A building job: the boss (master), two office people given Project money, the store keeper
// on site (on the project, never its money), someone else, and someone from outside.
async function setup() {
  await reset();
  const boss = { id: await makeUser('Boss'), role: 'master', name: 'Boss' };
  const francis = { id: await makeUser('Francis'), role: 'user', name: 'Francis' };
  const tauqeer = { id: await makeUser('Tauqeer'), role: 'user', name: 'Tauqeer' };
  const store = { id: await makeUser('Store'), role: 'user', name: 'Store' };
  const other = { id: await makeUser('Other'), role: 'user', name: 'Other' };
  const outsider = { id: await makeUser('Outsider'), role: 'user', external: true, name: 'Outsider' };
  await db.prepare('UPDATE users SET external = true WHERE id = ?').run(outsider.id);
  for (const u of [francis, tauqeer, outsider]) await db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?)').run(u.id, 'project_money');
  const director = await makeAgent(boss.id, 'Project Director');
  const p = await saveProject(boss, null, { name: 'JVC School', agent_id: director, members: [{ user_id: store.id, role: 'store' }, { user_id: tauqeer.id, role: 'manager' }] });
  const conv = (await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(francis.id, 'money')).id;
  return { boss, francis, tauqeer, store, other, outsider, director, projectId: p.project.id, conv };
}

const save = async (user, card) => {
  const c = await saveMoneyCard(user, card.id);
  assert.equal(c.status, 'saved');
  return c;
};

async function withContract(s) {
  return save(s.francis, await proposeContract(s.francis, { contractor: 'Builder Co LLC', title: 'Structure', value: '10,000,000', retention_pct: 10, advance_pct: 10, signed_on: '2025-05-20' }, { conversationId: s.conv }));
}

test('the boss, Francis and Tauqeer see project money; the store keeper, others and outsiders never', async () => {
  const s = await setup();
  assert.equal(await canSeeMoney(s.boss), true);
  assert.equal(await canSeeMoney(s.francis), true);
  assert.equal(await canSeeMoney(s.tauqeer), true);
  assert.equal(await canSeeMoney(s.store), false); // on the project, but not its money
  assert.equal(await canSeeMoney(s.other), false);
  assert.equal(await canSeeMoney(s.outsider), false); // even with the module ticked
  assert.deepEqual(await moneyProjects(s.store), []);
  assert.equal(await projectBook(s.store, s.projectId), null);
  assert.deepEqual((await moneyKit(s.store)).definitions, []);
  assert.ok((await moneyKit(s.boss)).definitions.some((d) => d.name === 'project_money'));
  await assert.rejects(proposeContract(s.other, { contractor: 'X', value: 1 }), /no building project/);
});

test('nothing is saved until Save; a cancelled card saves nothing; only its maker taps it', async () => {
  const s = await setup();
  const card = await proposeContract(s.francis, { contractor: 'Builder Co LLC', value: 'AED 10,000,000.00', vat_pct: 5 }, { conversationId: s.conv });
  assert.equal(card.status, 'pending');
  assert.equal(card.data.value, 10_000_000);
  assert.equal((await projectBook(s.francis, s.projectId)).contracts.length, 0);
  assert.equal(await getCard(s.tauqeer, card.id), null); // Tauqeer's chat is not Francis's
  assert.equal(await saveMoneyCard(s.tauqeer, card.id), null);
  await cancelMoneyCard(s.francis, card.id);
  await assert.rejects(saveMoneyCard(s.francis, card.id), /already done/);
  assert.equal((await projectBook(s.francis, s.projectId)).contracts.length, 0);
  assert.deepEqual((await chatMoneyCards(s.francis, s.conv)).map((c) => c.status), ['cancelled']);
});

test('bills and payments: the card checks the sums, and payments are matched to bills by amount', async () => {
  const s = await setup();
  await withContract(s);
  const b1 = await proposeBill(s.francis, { number: 'BC/01', bill_date: '2026-02-28', kind: 'progress', basis: 'to_date', work: 1_000_000, retention: 100_000, advance_back: 100_000,
    prev_certified: 0, taxable: 800_000, vat: 40_000, total: 840_000, certificate: 'IPC 1' }, { conversationId: s.conv });
  assert.deepEqual(b1.data.checks, []);
  await save(s.francis, b1);
  // The same number again, figures that do not add up, and words that are not the total.
  const b2 = await proposeBill(s.francis, { number: 'bc/01', bill_date: '2026-03-31', basis: 'this_bill', work: 500_000, retention: 50_000, advance_back: 50_000,
    taxable: 450_000, vat: 20_000, total: 420_000, words_total: 400_000 }, { conversationId: s.conv });
  const said = b2.data.checks.join('\n');
  assert.match(said, /Bill number bc\/01 is already recorded/);
  assert.match(said, /comes to AED 400,000.00, but the bill says AED 450,000.00/);
  assert.match(said, /amount in words/);
  await save(s.francis, b2);

  // Two payments nobody said the bill for: they come to BC/01 exactly, so they are matched to it.
  const p1 = await proposePayment(s.francis, { paid_on: '2026-03-05', amount: 600_000, reference: 'REF1' }, { conversationId: s.conv });
  assert.deepEqual(p1.data.match.map((x) => x.how), ['oldest']); // alone it only fills the oldest bill
  assert.match(p1.data.checks.join(' '), /No receipt attached/);
  await save(s.francis, p1);
  await save(s.francis, await proposePayment(s.francis, { paid_on: '2026-03-12', amount: 240_000 }, { conversationId: s.conv }));
  let book = await projectBook(s.francis, s.projectId);
  const [first, second] = book.contracts[0].bills;
  assert.equal(first.status, 'paid');
  assert.deepEqual(first.payments.map((x) => x.how), ['matched', 'matched']);
  assert.equal(second.status, 'unpaid');
  assert.ok(book.warnings.some((w) => /Bill number bc\/01 is used twice/.test(w.text)));

  // The same payment again is caught on the card.
  const twice = await proposePayment(s.francis, { paid_on: '2026-03-05', amount: 600_000, reference: 'ref1' }, { conversationId: s.conv });
  assert.match(twice.data.checks.join(' '), /already recorded/);
  assert.match(twice.data.checks.join(' '), /Bank reference ref1 is already on payment/);
  await cancelMoneyCard(s.francis, twice.id);

  // A payment said to be for the second bill (its number is used twice, so by #id).
  await assert.rejects(proposePayment(s.francis, { paid_on: '2026-04-10', amount: 100_000, bills: [{ bill: 'BC/01' }] }), /used by more than one bill/);
  await save(s.francis, await proposePayment(s.francis, { paid_on: '2026-04-10', amount: 100_000, bills: [{ bill: `#${second.id}` }] }, { conversationId: s.conv }));
  book = await projectBook(s.francis, s.projectId);
  assert.equal(book.contracts[0].bills[1].status, 'part');
  assert.equal(book.contracts[0].bills[1].open, 320_000);
  assert.equal(book.totals.paid, 940_000);
  assert.equal(book.totals.billed, 1_260_000);
});

test('milestones: a payment split onto them, progress said, and Undo stops where something depends on it', async () => {
  const s = await setup();
  await withContract(s);
  const ms = await save(s.francis, await proposeMilestones(s.francis, { items: [{ title: 'Basement', subs: [{ title: 'Raft', amount: 1_500_000 }, { title: 'Walls', amount: 500_000 }] }, { title: 'Roof', amount: 800_000 }] }, { conversationId: s.conv }));
  const bill = await save(s.francis, await proposeBill(s.francis, { number: 'BC/01', bill_date: '2026-02-28', basis: 'this_bill', work: 1_000_000, retention: 100_000, advance_back: 100_000,
    taxable: 800_000, vat: 40_000, total: 840_000, parts: [{ milestone: 'Raft', amount: 750_000 }, { milestone: 'Walls', to_date: 250_000 }] }, { conversationId: s.conv }));
  const pay = await save(s.francis, await proposePayment(s.francis, { paid_on: '2026-03-05', amount: 420_000 }, { conversationId: s.conv }));
  let book = await projectBook(s.francis, s.projectId);
  const basement = book.contracts[0].milestones[0];
  assert.equal(basement.amount, 2_000_000);
  assert.equal(basement.certified, 1_000_000);
  assert.equal(basement.paid, 420_000); // the bill was half paid, all of it basement work
  assert.equal(basement.subs[0].done_pct, 50);

  // "That payment was for the roof": put straight onto the milestone, it no longer pays the bill.
  await save(s.francis, await proposeLink(s.francis, { payment_id: pay.saved_id, milestones: [{ milestone: 'Roof' }] }, { conversationId: s.conv }));
  await save(s.francis, await proposeProgress(s.francis, { milestone: 'Roof', done_pct: 40 }, { conversationId: s.conv }));
  book = await projectBook(s.francis, s.projectId);
  assert.equal(book.contracts[0].milestones[1].paid, 420_000);
  assert.equal(book.contracts[0].milestones[1].done_pct, 40);
  assert.equal(book.contracts[0].bills[0].status, 'unpaid');

  await assert.rejects(undoMoneyCard(s.francis, ms.id), /Bills or payments already point at these milestones/);
  await undoMoneyCard(s.francis, bill.id);
  book = await projectBook(s.francis, s.projectId);
  assert.equal(book.contracts[0].bills.length, 0);
  assert.equal(book.contracts[0].milestones[0].certified, 0);
});

test('two contracts for the same contractor are flagged until one is said to apply', async () => {
  const s = await setup();
  const first = await withContract(s);
  const second = await proposeContract(s.francis, { contractor: 'BUILDER CO', value: 10_000_000, retention_pct: 10, reference: 'B/2' }, { conversationId: s.conv });
  assert.match(second.data.checks[0], /already has a contract for Builder Co LLC/);
  const saved = await save(s.francis, second);
  assert.ok((await projectBook(s.francis, s.projectId)).warnings.some((w) => /There are 2 contracts for/.test(w.text)));
  await assert.rejects(proposeBill(s.francis, { contractor: 'Builder', total: 10 }), /There are 2 contracts for "Builder"/);
  const fix = await save(s.francis, await proposeCorrect(s.francis, { what: 'contract', id: first.saved_id, changes: { replaced_by: saved.saved_id } }, { conversationId: s.conv }));
  let book = await projectBook(s.francis, s.projectId);
  assert.ok(!book.warnings.some((w) => /contracts for/.test(w.text)));
  assert.equal(book.totals.value, 10_000_000); // the replaced one is not counted
  await undoMoneyCard(s.francis, fix.id);
  book = await projectBook(s.francis, s.projectId);
  assert.ok(book.warnings.some((w) => /There are 2 contracts for/.test(w.text)));
});

test('a correction changes the field and Undo puts it back; a receipt can be attached later', async () => {
  const s = await setup();
  await withContract(s);
  const pay = await save(s.francis, await proposePayment(s.francis, { paid_on: '2026-03-05', amount: 250_000 }, { conversationId: s.conv }));
  const doc = (await db.prepare(`INSERT INTO documents (user_id, name, mime, path, conversation_id) VALUES (?, 'receipt.pdf', 'application/pdf', '/tmp/receipt.pdf', ?) RETURNING id`).run(s.francis.id, s.conv)).id;
  const card = await proposeCorrect(s.francis, { what: 'payment', id: pay.saved_id, changes: { amount: '255,000' }, file: 'receipt.pdf' }, { conversationId: s.conv });
  assert.deepEqual(card.data.changes, { amount: 255_000, doc_id: doc });
  assert.deepEqual(card.data.was, { amount: 250_000, doc_id: null });
  const done = await save(s.francis, card);
  let p = await db.prepare('SELECT amount, doc_id FROM project_payments WHERE id = ?').get(pay.saved_id);
  assert.deepEqual([p.amount, p.doc_id], [255_000, doc]);
  await undoMoneyCard(s.francis, done.id);
  p = await db.prepare('SELECT amount, doc_id FROM project_payments WHERE id = ?').get(pay.saved_id);
  assert.deepEqual([p.amount, p.doc_id], [250_000, null]);
  await assert.rejects(proposeCorrect(s.francis, { what: 'payment', id: pay.saved_id, changes: { contract_id: 9 } }), /no field "contract_id"/);
  await assert.rejects(proposeCorrect(s.store, { what: 'payment', id: pay.saved_id, changes: { amount: 1 } }), /There is no payment/);
});

test('a payment corrected down is cut to fit on its bill, and Undo puts the old share back', async () => {
  const s = await setup();
  await withContract(s);
  const bill = await save(s.francis, await proposeBill(s.francis, { number: 'BC/07', bill_date: '2026-05-15', kind: 'progress', basis: 'this_bill', work: 1_000_000,
    taxable: 1_000_000, vat: 50_000, total: 1_050_000 }, { conversationId: s.conv }));
  const pay = await save(s.francis, await proposePayment(s.francis, { paid_on: '2026-05-25', amount: 1_050_000, bills: [{ bill: `#${bill.saved_id}` }] }, { conversationId: s.conv }));
  const share = async () => Number((await db.prepare('SELECT amount FROM project_payment_bills WHERE payment_id = ?').get(pay.saved_id)).amount);
  assert.equal(await share(), 1_050_000);

  const fix = await save(s.francis, await proposeCorrect(s.francis, { what: 'payment', id: pay.saved_id, changes: { amount: '900,000' } }, { conversationId: s.conv }));
  assert.equal(await share(), 900_000);
  let b = (await projectBook(s.francis, s.projectId)).contracts[0].bills[0];
  assert.equal(b.paid, 900_000);
  assert.equal(b.status, 'part');

  await undoMoneyCard(s.francis, fix.id);
  assert.equal(await share(), 1_050_000);
  b = (await projectBook(s.francis, s.projectId)).contracts[0].bills[0];
  assert.equal(b.status, 'paid');
});

test('an LPO counts the deliveries the store recorded in Projects, and what is said came', async () => {
  const s = await setup();
  await save(s.francis, await proposeLpo(s.francis, { number: '45', supplier: 'Block Co', lpo_date: '2026-11-01', due_date: '2026-11-20',
    lines: [{ item: 'Hollow block 200mm', quantity: 20_000, unit: 'pcs', rate: 3 }, { item: 'Cement', quantity: 500, unit: 'bags', rate: 18 }] }, { conversationId: s.conv }));
  const d = await proposeDelivery(s.store, { item: 'Hollow block 200mm', quantity: 12_000, supplier: 'Block Co LLC', date: '2026-11-05' }, {});
  await acceptDelivery(s.store, d.id, { passed: d.data.checks });
  await save(s.francis, await proposeLpoUpdate(s.francis, { lpo: '45', delivered: [{ item: 'Cement', delivered_to_date: 500 }] }, { conversationId: s.conv }));
  const [lpo] = (await projectBook(s.francis, s.projectId)).lpos;
  assert.equal(lpo.state, 'partly');
  assert.equal(lpo.lines[0].delivered, 12_000);
  assert.equal(lpo.lines[1].delivered, 500);
  assert.equal(lpo.value, 69_000);
  await assert.rejects(proposeLpoUpdate(s.francis, { lpo: '46', status: 'closed' }), /No LPO "46"/);
});

test('the chat tools only get cards ready, and project_money answers with the code\'s figures', async () => {
  const s = await setup();
  const cards = [];
  const kit = await moneyKit(s.francis, { conversationId: s.conv, agentId: s.director, onCard: (c) => cards.push(c) });
  const run = async (name, input) => (await kit.run({ id: 't', name, input })).content;
  assert.match(await run('money_contract', { contractor: 'Builder Co', value: 1_000_000, retention_pct: 10 }), /NOT saved yet/);
  await saveMoneyCard(s.francis, cards[0].id);
  assert.match(await run('money_bill', { contractor: 'Builder Co', number: 'B1', bill_date: '2026-01-31', basis: 'this_bill', work: 100_000, retention: 10_000, taxable: 90_000, vat: 4_500, total: 94_500 }), /Its own sums add up/);
  await saveMoneyCard(s.francis, cards[1].id);
  assert.match(await run('money_payment', { paid_on: '2026-02-05', amount: 94_500 }), /Reem would match it: AED 94,500.00 to B1 \(amounts add up\)/);
  await saveMoneyCard(s.francis, cards[2].id);
  await run('money_note', { note: 'Agreed to hold 10k until the slab test passes.' });
  await saveMoneyCard(s.francis, cards[3].id);
  const said = await run('project_money', {});
  assert.match(said, /bill #\d+ B1 2026-01-31 progress: total AED 94,500.00 — PAID/);
  assert.match(said, /Retention held AED 10,000.00/);
  assert.match(said, /Agreed to hold 10k/);
  assert.match((await kit.run({ id: 't', name: 'money_payment', input: { amount: 5 } })).content, /Say the date it was paid/);
});

test('the page has its own chat, which knows its project', async () => {
  const s = await setup();
  const a = await moneyChat(s.francis, s.projectId);
  const b = await moneyChat(s.francis, s.projectId);
  assert.equal(a.conversationId, b.conversationId);
  assert.equal(a.agentId, s.director);
  assert.match(await moneyChatBrief(s.francis, a.conversationId), /This chat is the page of JVC School/);
  assert.equal(await moneyChat(s.store, s.projectId), null);
  assert.equal(await moneyChatBrief(s.tauqeer, a.conversationId), null);
});

test('a project\'s own chat is kept apart: it is known as the project\'s page, and its notes are its memory', async () => {
  const s = await setup();
  const page = await moneyChat(s.francis, s.projectId);
  assert.deepEqual(await moneyPage(s.francis, page.conversationId), { id: s.projectId, name: 'JVC School' });
  assert.equal(await moneyPage(s.francis, s.conv), null); // an ordinary chat is not
  assert.equal(await moneyPage(s.tauqeer, page.conversationId), null); // nor someone else\'s page chat
  await withContract(s);
  await save(s.francis, await proposeNote(s.francis, { note: 'Retention is released 5% at handover' }, { conversationId: page.conversationId }));
  const brief = await moneyChatBrief(s.francis, page.conversationId);
  assert.match(brief, /does not see Francis's memory or their other chats/);
  assert.match(brief, /Retention is released 5% at handover/);
});

test('a new project is started from its name, and its own chat records only for it', async () => {
  const s = await setup();
  const ayla = await newMoneyProject(s.tauqeer, 'Ayla Fit-out');
  assert.equal(ayla.name, 'Ayla Fit-out');
  assert.equal((await db.prepare('SELECT agent_id FROM projects WHERE id = ?').get(ayla.id)).agent_id, s.director); // the same agent as JVC
  await assert.rejects(newMoneyProject(s.francis, 'ayla fit-out'), /already a project/);
  await assert.rejects(newMoneyProject(s.francis, '  '), /Give the project a name/);
  assert.equal(await newMoneyProject(s.store, 'Mine'), null);
  assert.equal(await newMoneyProject(s.outsider, 'Mine'), null);

  // Its chat records on it even when another project's name is passed.
  const page = await moneyChat(s.francis, ayla.id);
  const kit = await moneyKit(s.francis, { conversationId: page.conversationId, agentId: s.director, onCard: () => {} });
  const out = await kit.run({ id: 't1', name: 'money_contract', input: { project: 'JVC School', contractor: 'Fitout Co', value: 500000 } });
  assert.ok(!out.is_error, out.content);
  const card = await db.prepare('SELECT project_id FROM project_money_cards ORDER BY id DESC LIMIT 1').get();
  assert.equal(card.project_id, ayla.id);
});

test('the side panel lists the files behind records for all, and chat files only for who sent them', async () => {
  const s = await setup();
  const page = await moneyChat(s.francis, s.projectId);
  const doc = async (user, name, conv) => (await db.prepare(`INSERT INTO documents (user_id, name, mime, path, conversation_id)
    VALUES (?, ?, 'application/pdf', '/tmp/x.pdf', ?) RETURNING id`).run(user.id, name, conv)).id;
  const contractDoc = await doc(s.francis, 'contract.pdf', page.conversationId);
  const sent = await doc(s.francis, 'boq.pdf', page.conversationId);
  await doc(s.francis, 'elsewhere.pdf', s.conv); // a file in another chat is not the project's
  await save(s.francis, await proposeContract(s.francis, { contractor: 'Builder Co LLC', title: 'Structure', value: '1,000,000', file: 'contract.pdf' }, { conversationId: page.conversationId }));

  const mine = (await projectFiles(s.francis, s.projectId)).files;
  assert.deepEqual(mine.map((f) => [f.name, f.what]).sort(), [['boq.pdf', 'Sent in chat'], ['contract.pdf', 'Contract']]);
  assert.equal(mine.find((f) => f.id === contractDoc).ref, 'Builder Co LLC');
  // Tauqeer sees the contract's file, not what Francis sent in his own chat.
  assert.deepEqual((await projectFiles(s.tauqeer, s.projectId)).files.map((f) => f.id), [contractDoc]);
  assert.ok(!(await projectFiles(s.tauqeer, s.projectId)).files.some((f) => f.id === sent));
  assert.equal(await projectFiles(s.store, s.projectId), null);
});

test('the morning check: only for who switched it on, once a morning, and only what is new', async () => {
  const s = await setup();
  await withContract(s);
  await save(s.francis, await proposeBill(s.francis, { number: 'B1', bill_date: '2026-01-31', basis: 'this_bill', work: 100_000, retention: 10_000, advance_back: 10_000, taxable: 80_000, vat: 4_000, total: 84_000 }, { conversationId: s.conv }));
  const pushes = [];
  const push = async (ids, msg) => { pushes.push({ ids, ...msg }); };
  const nine = Date.parse('2026-12-26T05:00:00Z'); // 9 am in Dubai
  assert.equal(await morningCheck(push, nine), 0); // nobody switched it on
  await setWatch(s.francis, true);
  assert.equal(await morningCheck(push, Date.parse('2026-12-26T02:00:00Z')), 0); // 6 am: too early
  assert.equal(await morningCheck(push, nine), 1);
  assert.deepEqual(pushes[0].ids, [s.francis.id]);
  assert.match(pushes[0].title, /JVC School: 1 new thing to look at/);
  assert.match(pushes[0].body, /B1 .* has no payment matched to it/);
  assert.equal(await morningCheck(push, nine + 3_600_000), 0); // once a morning
  assert.equal(await morningCheck(push, nine + 86_400_000), 0); // the next day: nothing new
  await setWatch(s.francis, false);
});

test('amounts and dates are read strictly, never guessed', () => {
  assert.equal(money('AED 1,155,597.50'), 1_155_597.5);
  assert.equal(money(''), null);
  assert.throws(() => money('about a million'), /not a number/);
  assert.throws(() => money(-5), /not a number/);
  assert.equal(cleanDate('2026-02-28'), '2026-02-28');
  assert.throws(() => cleanDate('31/12/2025'), /YYYY-MM-DD/);
  assert.throws(() => cleanDate('2026-02-30'), /YYYY-MM-DD/);
});

test('a note needs words; LPO lines need a quantity', async () => {
  const s = await setup();
  await assert.rejects(proposeNote(s.francis, { note: ' ' }), /Say what to note/);
  await assert.rejects(proposeLpo(s.francis, { lines: [{ item: 'Sand' }] }), /quantity/);
});

test('money is in full only in money chats: the page chat and the project agent, not the boss\'s other chats', async () => {
  const s = await setup();
  const other = await makeAgent(s.boss.id, 'Lawyer');
  const plain = (await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(s.boss.id, 'email')).id;
  assert.equal(await moneyHere(s.boss, plain, other), false); // the boss asking the Lawyer about an email
  assert.equal(await moneyHere(s.boss, plain, s.director), true); // the project's own agent
  const page = await moneyChat(s.boss, s.projectId);
  assert.equal(await moneyHere(s.boss, page.conversationId, other), true); // the money page's chat
  assert.equal(await moneyHere(s.store, plain, s.director), false); // no money for the store keeper
});
