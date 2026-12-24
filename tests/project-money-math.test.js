import test from 'node:test';
import assert from 'node:assert/strict';
import { billFigures, matchPayments, checkBill, contractBook, contractClashes, lpoBook, numberKey, certificateKey } from '../server/projectMoneyMath.js';

// Made-up figures shaped like a real job: an advance, bills that state the work done to date,
// then a contractor who switches to stating only this bill's work, a payment split in two,
// four equal payments for one bill, a number used twice and two bills for one certificate.
const contract = { id: 1, contractor: 'Builder Co', value: 10_000_000, vat_pct: 5, retention_pct: 10, advance_pct: 10 };
const bill = (id, extra) => ({ id, contract_id: 1, kind: 'progress', basis: 'to_date', ...extra });
const bills = [
  bill(1, { number: 'BC/ADV', bill_date: '2026-01-10', kind: 'advance', basis: 'this_bill', taxable: 1_000_000, vat: 50_000, total: 1_050_000 }),
  bill(2, { number: 'BC/01', bill_date: '2026-02-28', certificate: 'IPC 1', work: 1_000_000, retention: 100_000, advance_back: 100_000, prev_certified: 0, taxable: 800_000, vat: 40_000, total: 840_000 }),
  bill(3, { number: 'BC/02', bill_date: '2026-03-31', certificate: 'IPC 2', work: 3_000_000, retention: 300_000, advance_back: 300_000, prev_certified: 800_000, taxable: 1_600_000, vat: 80_000, total: 1_680_000 }),
  bill(4, { number: 'BC/02 ', bill_date: '2026-04-30', certificate: 'IPC 3', work: 4_000_000, retention: 400_000, advance_back: 400_000, prev_certified: 2_400_000, taxable: 800_000, vat: 40_000, total: 840_000 }),
  bill(5, { number: 'BC/S1', bill_date: '2026-05-20', certificate: 'IPC 4', basis: 'this_bill', work: 500_000, retention: 50_000, advance_back: 50_000, taxable: 400_000, vat: 20_000, total: 420_000 }),
  bill(6, { number: 'BC/S2', bill_date: '2026-05-20', certificate: 'IPC-4', basis: 'this_bill', work: 1_000_000, retention: 100_000, advance_back: 100_000, taxable: 800_000, vat: 40_000, total: 840_000, words_total: 800_000 }),
];
const pay = (id, paid_on, amount, doc_id = 9) => ({ id, contract_id: 1, paid_on, amount, doc_id });

test('a contractor who switches from "to date" to "this bill" still adds up', () => {
  const { figures, work, retention, advanceBack } = billFigures(bills);
  assert.equal(figures.get(1), null); // the advance is not work
  assert.equal(figures.get(3).work_this, 2_000_000);
  assert.equal(figures.get(4).work_this, 1_000_000);
  assert.equal(figures.get(5).work_to_date, 4_500_000);
  assert.equal(work, 5_500_000);
  assert.equal(retention, 550_000);
  assert.equal(advanceBack, 550_000);
});

test('payments: what a person said first, then exact matches, then the oldest open bill', () => {
  const payments = [
    pay(1, '2026-03-05', 600_000), pay(2, '2026-03-12', 239_999.60), // BC/01 in two parts, 40 fils short
    pay(3, '2026-06-01', 210_000), pay(4, '2026-06-08', 210_000), // BC/S1 in two equal parts
    pay(5, '2026-06-20', 100_000), // nobody said: goes to the oldest open bill
  ];
  const said = [{ payment_id: 5, bill_id: 6, amount: 40_000 }]; // 40k of payment 5 was for BC/S2
  const { paidTo, onAccount } = matchPayments(bills, payments, said);
  assert.deepEqual(paidTo.get(2).map((x) => [x.payment_id, x.how]), [[1, 'matched'], [2, 'matched']]);
  assert.deepEqual(paidTo.get(5).map((x) => [x.payment_id, x.how]), [[3, 'matched'], [4, 'matched']]);
  assert.deepEqual(paidTo.get(6), [{ payment_id: 5, amount: 40_000, how: 'said' }]);
  assert.deepEqual(paidTo.get(1), [{ payment_id: 5, amount: 60_000, how: 'oldest' }]); // the advance bill is the oldest open one
  assert.deepEqual(onAccount, []);
});

test('the warnings: a number used twice, one certificate billed twice, words that are not the figures', () => {
  const book = contractBook({ contract, bills, payments: [pay(1, '2026-03-05', 840_000, null)] });
  const texts = book.warnings.map((w) => w.text).join('\n');
  assert.match(texts, /Bill number BC\/02 is used twice/);
  assert.match(texts, /BC\/S1 and BC\/S2 both say they are for certificate IPC-4/);
  assert.match(texts, /BC\/S2: the amount in words \(AED 800,000.00\) is not the total in figures \(AED 840,000.00\)/);
  assert.match(texts, /has no receipt attached/);
  assert.match(texts, /BC\/02 \(2026-03-31, AED 1,680,000.00\) has no payment matched to it/);
  // BC/01 was paid by an exact match: no "not paid" for it.
  assert.doesNotMatch(texts, /BC\/01 .*has no payment/);
  assert.equal(numberKey('adc/jvc/ tax07'), numberKey('ADC/JVC/TAX07'));
  assert.equal(certificateKey('IPC 10'), certificateKey('Certificate #10'));
});

test('a bill whose own figures do not add up is pointed out, one that does is not', () => {
  assert.deepEqual(checkBill(bills[2], contract, billFigures(bills).figures.get(3)), []);
  const wrong = { ...bills[2], taxable: 1_650_000 };
  const said = checkBill(wrong, contract, billFigures(bills).figures.get(3)).join('\n');
  assert.match(said, /comes to AED 1,600,000.00, but the bill says AED 1,650,000.00/);
  assert.match(said, /AED 1,650,000.00 \+ VAT AED 80,000.00 = AED 1,730,000.00, but the total says AED 1,680,000.00/);
  const lowRetention = bill(9, { number: 'X', bill_date: '2026-06-01', basis: 'this_bill', work: 1_000, retention: 50, advance_back: 100, taxable: 850, vat: 42.5, total: 892.5 });
  assert.match(checkBill(lowRetention, contract, billFigures([lowRetention]).figures.get(9)).join('\n'), /retention taken AED 50.00 is not 10%/);
});

test('totals: billed, paid, retention held, advance left, and what is left to bill', () => {
  const book = contractBook({ contract, bills, payments: [pay(1, '2026-03-05', 840_000), pay(2, '2026-12-01', 9_000_000)] });
  const t = book.totals;
  assert.equal(t.work_to_date, 5_500_000);
  assert.equal(t.work_pct, 55);
  assert.equal(t.left_to_bill, 4_500_000);
  assert.equal(t.billed, 5_670_000);
  assert.equal(t.paid, 9_840_000);
  assert.equal(t.retention_held, 550_000);
  assert.equal(t.advance_billed, 1_000_000);
  assert.equal(t.advance_left, 450_000);
  assert.equal(t.on_account, 4_170_000);
  assert.ok(book.warnings.some((w) => /paid ahead, or a bill is missing/.test(w.text)));
});

test('milestones: certified from the bills, paid in the same shares as the bill was paid', () => {
  const milestones = [
    { id: 1, contract_id: 1, main_id: null, seq: 1, title: 'Basement', amount: 0 },
    { id: 2, contract_id: 1, main_id: 1, seq: 1, title: 'Raft', amount: 1_500_000 },
    { id: 3, contract_id: 1, main_id: 1, seq: 2, title: 'Walls', amount: 500_000 },
    { id: 4, contract_id: 1, main_id: null, seq: 2, title: 'Waterproofing', amount: 400_000, done_pct: 30 },
  ];
  // BC/01's work: 750k raft, 250k waterproofing. It was paid in full (840k).
  const parts = [{ bill_id: 2, milestone_id: 2, amount: 750_000 }, { bill_id: 2, milestone_id: 4, amount: 250_000 }];
  const payMiles = [{ payment_id: 2, milestone_id: 3, amount: 50_000 }]; // straight onto a milestone, no bill
  const book = contractBook({ contract, bills, payments: [pay(1, '2026-03-05', 840_000), pay(2, '2026-03-06', 50_000)], payMiles, milestones, parts });
  const [basement, wp] = book.milestones;
  assert.equal(basement.amount, 2_000_000); // its own amount is 0: the sum of its subs
  assert.equal(basement.certified, 750_000);
  assert.equal(basement.paid, 680_000); // 3/4 of 840k, plus the 50k paid straight to Walls
  assert.equal(basement.subs[0].done_pct, 50);
  assert.equal(wp.certified, 250_000);
  assert.equal(wp.paid, 210_000);
  assert.equal(wp.done_pct, 30); // said by a person: kept over the worked-out figure
});

test('two live contracts for one contractor are asked about; a replaced one is not', () => {
  const a = { id: 1, contractor: 'Builder Co LLC', reference: 'A/1', signed_on: '2025-04-23' };
  const b = { id: 2, contractor: 'BUILDER CO. L.L.C', reference: 'B/2', signed_on: '2025-05-20' };
  assert.equal(contractClashes([a, b]).length, 1);
  assert.match(contractClashes([a, b])[0].text, /There are 2 contracts for Builder Co LLC/);
  assert.deepEqual(contractClashes([{ ...a, replaced_by: 2 }, b]), []);
});

test('an LPO: delivered from the store records or as said, late, over and closed short', () => {
  const lpo = { id: 7, number: '45', supplier: 'Block Co', due_date: '2026-12-01', status: 'open' };
  const lines = [{ id: 1, item: 'Block 200mm', quantity: 20_000, unit: 'pcs', rate: 3, delivered_said: 0, delivered_matched: 12_000 }];
  const open = lpoBook(lpo, lines, '2026-12-10');
  assert.equal(open.state, 'partly');
  assert.equal(open.value, 60_000);
  assert.equal(open.lines[0].left, 8_000);
  assert.match(open.warnings[0].text, /was due 2026-12-01 and is only partly delivered/);
  assert.equal(lpoBook(lpo, [{ ...lines[0], delivered_said: 21_000 }], '2026-11-01').warnings[0].key, 'lpo-over:1');
  assert.match(lpoBook({ ...lpo, status: 'closed' }, lines, '2026-12-10').warnings[0].text, /closed short: 8000 pcs Block 200mm never came/);
});
