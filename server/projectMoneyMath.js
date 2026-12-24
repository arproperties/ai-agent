// Project money, worked out: what each contractor billed, what was paid against what, what each
// milestone has been certified and paid, and what does not add up. Pure: no DB, no AI.
//
// The model reads the files and the words; every number a person is shown comes from here.
// Design: docs/superpowers/specs/2026-12-25-project-money-design.md.
//
// Three things are kept apart, because mixing them is the whole headache:
//   a milestone is the work, a bill is what the contractor claimed for it, a payment is the money sent.
// A payment pays bills (in parts, or two at once); a bill covers milestones (its BOQ lines), so what a
// payment did for a milestone follows from the bill and nobody has to decide it by hand.
//
// A payment nobody said the bill for is matched by Reem: first an exact match (one payment, or
// payments in a row, adding up to a bill's open amount), then the oldest open bill first. Both are
// shown as Reem's match, not as fact, and are put right the moment someone says otherwise.

export const TOLERANCE = 1; // AED: a bill and its payments a few fils apart are the same amount
const MATCH_BEFORE_DAYS = 31; // a payment may come a little before the bill it pays (an agreed figure, the bill typed later)

export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const near = (a, b, tol = TOLERANCE) => Math.abs(r2(a) - r2(b)) <= tol;
const has = (v) => v !== null && v !== undefined && v !== '';
const dayNum = (d) => (d ? Date.parse(`${d}T00:00:00Z`) / 86_400_000 : NaN);
export const aed = (n) => `AED ${r2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "ADC/JVC/SCHOOL/TAX07", "adc/jvc/school/tax 07 " -> one key, so the same number written twice is seen. */
export const numberKey = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
/** "IPC 10", "IPC-10", "Certificate #10", "PA 4" -> "10", "4": the certificate a bill says it is for. */
export const certificateKey = (s) => {
  const m = String(s ?? '').match(/(\d+)\s*$/);
  return m ? String(Number(m[1])) : numberKey(s);
};

const byDate = (a, b) => String(a.bill_date || a.paid_on || '').localeCompare(String(b.bill_date || b.paid_on || '')) || a.id - b.id;

/**
 * Each progress bill's own share and the running totals after it. A bill either states the work
 * done to date (most payment applications) or only this bill's work (some contractors switch
 * format half way, as the JVC one did): both are turned into "this bill" and "to date".
 */
export function billFigures(bills) {
  let work = 0;
  let ret = 0;
  let adv = 0;
  const out = new Map();
  for (const b of [...bills].sort(byDate)) {
    if (b.kind !== 'progress') { out.set(b.id, null); continue; }
    const toDate = b.basis === 'to_date';
    const w = toDate ? r2(Number(b.work) - work) : r2(b.work);
    const r = has(b.retention) ? (toDate ? r2(Number(b.retention) - ret) : r2(b.retention)) : 0;
    const a = has(b.advance_back) ? (toDate ? r2(Number(b.advance_back) - adv) : r2(b.advance_back)) : 0;
    const was = { work, ret, adv };
    work = r2(work + w);
    ret = r2(ret + r);
    adv = r2(adv + a);
    out.set(b.id, { work_this: w, retention_this: r, advance_this: a, work_to_date: work, retention_to_date: ret, advance_to_date: adv, was });
  }
  return { figures: out, work, retention: ret, advanceBack: adv };
}

/**
 * Which payment went to which bill, and how it is known: 'said' (a person said so), 'matched'
 * (amounts add up exactly) or 'oldest' (Reem's guess: the oldest open bill first). Payments split
 * straight onto milestones (a job paid by milestone, with no bill) are left out of the bills.
 */
export function matchPayments(bills, payments, payBills = [], payMiles = []) {
  const due = new Map(bills.map((b) => [b.id, r2(b.total)]));
  const paidTo = new Map(bills.map((b) => [b.id, []]));
  const free = new Map();
  for (const p of payments) {
    const said = payBills.filter((x) => x.payment_id === p.id).reduce((s, x) => s + Number(x.amount), 0)
      + payMiles.filter((x) => x.payment_id === p.id).reduce((s, x) => s + Number(x.amount), 0);
    free.set(p.id, r2(Number(p.amount) - said));
  }
  for (const x of payBills) paidTo.get(x.bill_id)?.push({ payment_id: x.payment_id, amount: r2(x.amount), how: 'said' });
  const open = (id) => r2(due.get(id) - paidTo.get(id).reduce((s, x) => s + x.amount, 0));
  const sortedBills = [...bills].sort(byDate);
  const sortedPays = [...payments].sort(byDate);

  // Exact matches: one payment, or payments in a row with nothing else free between them, that come
  // to a bill's open amount ("900,000 + 369,187.52" for one bill, "4 × 250,000" for another).
  // Every bill's possible runs are weighed together, fewest payments and soonest after the bill
  // first: going bill by bill, three payments that happened to add up to an older bill took the
  // two that plainly paid the next one.
  for (;;) {
    let best = null;
    for (const b of sortedBills) {
      const want = open(b.id);
      if (want <= TOLERANCE) continue;
      const billDay = dayNum(b.bill_date);
      const pool = sortedPays.filter((p) => free.get(p.id) > TOLERANCE && !(dayNum(p.paid_on) < billDay - MATCH_BEFORE_DAYS));
      for (let i = 0; i < pool.length; i++) {
        let sum = 0;
        for (let j = i; j < pool.length && j < i + 12; j++) {
          sum = r2(sum + free.get(pool[j].id));
          if (sum > want + TOLERANCE) break;
          if (!near(sum, want)) continue;
          const gap = Number.isNaN(billDay) ? 0 : Math.abs(dayNum(pool[i].paid_on) - billDay);
          const score = (j - i) * 10_000 + gap;
          if (!best || score < best.score) best = { score, bill: b, run: pool.slice(i, j + 1) };
          break;
        }
      }
    }
    if (!best) break;
    for (const p of best.run) {
      paidTo.get(best.bill.id).push({ payment_id: p.id, amount: free.get(p.id), how: 'matched' });
      free.set(p.id, 0);
    }
  }

  // What is still free goes to the oldest open bill first.
  for (const p of sortedPays) {
    for (const b of sortedBills) {
      if (free.get(p.id) <= 0.005) break;
      const left = open(b.id);
      if (left <= 0.005) continue;
      const take = r2(Math.min(left, free.get(p.id)));
      paidTo.get(b.id).push({ payment_id: p.id, amount: take, how: 'oldest' });
      free.set(p.id, r2(free.get(p.id) - take));
    }
  }

  const onAccount = sortedPays.filter((p) => free.get(p.id) > 0.005).map((p) => ({ payment_id: p.id, amount: free.get(p.id) }));
  return { paidTo, onAccount };
}

/** A bill's own figures checked against each other and against the contract. Each problem once, in words. */
export function checkBill(b, contract = {}, fig = null) {
  const out = [];
  const vatPct = Number(contract.vat_pct ?? 5);
  const label = b.number || `the bill of ${b.bill_date || 'no date'}`;
  if (has(b.taxable) && has(b.vat) && !near(Number(b.taxable) * vatPct / 100, b.vat, 2)) {
    out.push(`${label}: VAT ${aed(b.vat)} is not ${vatPct}% of ${aed(b.taxable)} (that would be ${aed(Number(b.taxable) * vatPct / 100)}).`);
  }
  if (has(b.taxable) && has(b.vat) && !near(Number(b.taxable) + Number(b.vat), b.total)) {
    out.push(`${label}: ${aed(b.taxable)} + VAT ${aed(b.vat)} = ${aed(Number(b.taxable) + Number(b.vat))}, but the total says ${aed(b.total)}.`);
  }
  if (b.kind === 'progress' && has(b.work) && has(b.taxable)) {
    const less = Number(b.retention || 0) + Number(b.advance_back || 0) + (b.basis === 'to_date' ? Number(b.prev_certified || 0) : 0);
    const should = r2(Number(b.work) - less);
    // A "to date" bill whose previous-certified figure was not read cannot be checked this way.
    if ((b.basis !== 'to_date' || has(b.prev_certified)) && !near(should, b.taxable, 2)) {
      out.push(`${label}: work ${aed(b.work)} less retention, advance taken back${b.basis === 'to_date' ? ' and earlier bills' : ''} comes to ${aed(should)}, but the bill says ${aed(b.taxable)}.`);
    }
  }
  if (has(b.words_total) && !near(b.words_total, b.total)) {
    out.push(`${label}: the amount in words (${aed(b.words_total)}) is not the total in figures (${aed(b.total)}).`);
  }
  const work = fig ? fig.work_this : null;
  if (b.kind === 'progress' && fig && Number(contract.retention_pct) > 0 && has(b.retention) && !near(fig.retention_this, work * Number(contract.retention_pct) / 100, 2)) {
    out.push(`${label}: retention taken ${aed(fig.retention_this)} is not ${Number(contract.retention_pct)}% of this bill's work ${aed(work)}.`);
  }
  if (b.kind === 'progress' && fig && Number(contract.advance_pct) > 0 && has(b.advance_back) && !near(fig.advance_this, work * Number(contract.advance_pct) / 100, 2)) {
    out.push(`${label}: advance taken back ${aed(fig.advance_this)} is not ${Number(contract.advance_pct)}% of this bill's work ${aed(work)}.`);
  }
  if (b.kind === 'progress' && fig && fig.work_this < -TOLERANCE) {
    out.push(`${label}: work done to date went DOWN by ${aed(-fig.work_this)} from the bill before (was it corrected?).`);
  }
  return out;
}

/**
 * One contract, worked out: totals, every bill with what paid it, every payment with where it
 * went, milestones with certified and paid, and the warnings.
 * rows: { contract, bills, payments, payBills, payMiles, milestones, parts } as stored.
 */
export function contractBook({ contract: c, bills = [], payments = [], payBills = [], payMiles = [], milestones = [], parts = [] }) {
  const { figures, work, retention, advanceBack } = billFigures(bills);
  const { paidTo, onAccount } = matchPayments(bills, payments, payBills, payMiles);
  const warnings = [];
  const warn = (key, level, text) => warnings.push({ key: `${c.id}:${key}`, level, text, contract_id: c.id });
  const pays = new Map(payments.map((p) => [p.id, p]));

  const billRows = [...bills].sort(byDate).map((b) => {
    const got = paidTo.get(b.id);
    const sure = r2(got.filter((x) => x.how !== 'oldest').reduce((s, x) => s + x.amount, 0));
    const paid = r2(got.reduce((s, x) => s + x.amount, 0));
    const status = paid >= Number(b.total) - TOLERANCE ? (sure >= Number(b.total) - TOLERANCE ? 'paid' : 'paid_guess')
      : paid > TOLERANCE ? 'part' : 'unpaid';
    for (const [i, text] of checkBill(b, c, figures.get(b.id)).entries()) warn(`bill:${b.id}:${i}`, 'red', text);
    if (Number(b.total) > TOLERANCE && sure < Number(b.total) - TOLERANCE) {
      // Money put on it only by the oldest-bill-first guess is not "no payment": say it is a guess.
      const guessed = r2(paid - sure);
      if (guessed > TOLERANCE) warn(`unpaid:${b.id}`, 'amber', `${b.number || 'A bill'} (${b.bill_date || 'no date'}, ${aed(b.total)}): ${sure > TOLERANCE ? `${aed(sure)} is known paid and ` : ''}${aed(guessed)} is Reem's guess (oldest bill first)${paid < Number(b.total) - TOLERANCE ? `, ${aed(Number(b.total) - paid)} still open` : ''}. Say which bill those payments were for.`);
      else warn(`unpaid:${b.id}`, 'amber', sure > TOLERANCE
        ? `${b.number || 'A bill'} (${b.bill_date || 'no date'}): ${aed(sure)} of ${aed(b.total)} is known paid; ${aed(Number(b.total) - sure)} has no payment matched to it.`
        : `${b.number || 'A bill'} (${b.bill_date || 'no date'}, ${aed(b.total)}) has no payment matched to it.`);
    }
    return { ...b, figures: figures.get(b.id), paid, paid_sure: sure, open: r2(Number(b.total) - paid), status,
      payments: got.map((x) => ({ ...x, paid_on: pays.get(x.payment_id)?.paid_on, reference: pays.get(x.payment_id)?.reference })) };
  });

  // The same number twice, and two bills for one certificate.
  const seen = new Map();
  for (const b of billRows) {
    const k = numberKey(b.number);
    if (!k) continue;
    if (seen.has(k)) warn(`dup:${k}`, 'red', `Bill number ${String(b.number).trim()} is used twice (${seen.get(k).bill_date || '?'} and ${b.bill_date || '?'}).`);
    else seen.set(k, b);
  }
  const certs = new Map();
  for (const b of billRows.filter((x) => x.kind === 'progress' && x.certificate)) {
    const k = certificateKey(b.certificate);
    if (certs.has(k)) warn(`cert:${k}`, 'red', `${certs.get(k).number || 'One bill'} and ${b.number || 'another bill'} both say they are for certificate ${b.certificate}.`);
    else certs.set(k, b);
  }
  for (const b of billRows.filter((x) => x.refers_to)) {
    const was = billRows.find((x) => x.id === b.refers_to);
    if (was) b.corrects = was.number;
  }

  const payRows = [...payments].sort(byDate).map((p) => {
    const went = billRows.flatMap((b) => b.payments.filter((x) => x.payment_id === p.id).map((x) => ({ bill_id: b.id, number: b.number, amount: x.amount, how: x.how })));
    const miles = payMiles.filter((x) => x.payment_id === p.id).map((x) => ({ milestone_id: x.milestone_id, amount: r2(x.amount) }));
    const ahead = onAccount.find((x) => x.payment_id === p.id)?.amount || 0;
    if (!p.doc_id) warn(`noproof:${p.id}`, 'amber', `Payment ${aed(p.amount)} on ${p.paid_on} has no receipt attached.`);
    return { ...p, bills: went, milestones: miles, on_account: ahead };
  });
  const ahead = r2(onAccount.reduce((s, x) => s + x.amount, 0));
  if (ahead > TOLERANCE) warn('ahead', 'amber', `${aed(ahead)} paid is more than every bill recorded so far: paid ahead, or a bill is missing.`);

  const billed = r2(bills.reduce((s, b) => s + Number(b.total), 0));
  const paid = r2(payments.reduce((s, p) => s + Number(p.amount), 0));
  const value = r2(c.value);
  const vatPct = Number(c.vat_pct ?? 5);
  const advanceBilled = r2(bills.filter((b) => b.kind === 'advance').reduce((s, b) => s + Number(has(b.taxable) ? b.taxable : Number(b.total) / (1 + vatPct / 100)), 0));
  const retentionBack = r2(bills.filter((b) => b.kind === 'retention').reduce((s, b) => s + Number(has(b.taxable) ? b.taxable : b.total), 0));
  if (value > 0 && work > value + TOLERANCE) warn('overwork', 'red', `Work billed to date ${aed(work)} is more than the contract ${aed(value)}.`);
  if (value > 0 && paid > r2(value * (1 + vatPct / 100)) + TOLERANCE) warn('overpaid', 'red', `Paid ${aed(paid)} is more than the whole contract with VAT ${aed(value * (1 + vatPct / 100))}.`);
  if (advanceBack > advanceBilled + TOLERANCE && advanceBilled > 0) warn('advback', 'red', `Advance taken back ${aed(advanceBack)} is more than the advance billed ${aed(advanceBilled)}.`);

  // Milestones: certified from the bills' parts, cash from what paid those bills (shared by each
  // part's size), plus payments put straight on a milestone.
  const mains = milestones.filter((m) => !m.main_id).sort((a, b) => a.seq - b.seq || a.id - b.id);
  const subsOf = (m) => milestones.filter((x) => x.main_id === m.id).sort((a, b) => a.seq - b.seq || a.id - b.id);
  const billPaid = new Map(billRows.map((b) => [b.id, b.paid]));
  const partsOf = (billId) => parts.filter((x) => x.bill_id === billId);
  const mile = (m) => {
    const certified = r2(parts.filter((x) => x.milestone_id === m.id).reduce((s, x) => s + Number(x.amount), 0));
    let cash = 0;
    for (const x of parts.filter((y) => y.milestone_id === m.id)) {
      const all = partsOf(x.bill_id).reduce((s, y) => s + Number(y.amount), 0);
      if (all > 0) cash += (billPaid.get(x.bill_id) || 0) * Number(x.amount) / all;
    }
    cash += payMiles.filter((x) => x.milestone_id === m.id).reduce((s, x) => s + Number(x.amount), 0);
    return { certified, paid: r2(cash) };
  };
  const mileRows = mains.map((m) => {
    const subs = subsOf(m).map((s) => {
      const f = mile(s);
      const amount = r2(s.amount);
      return { ...s, amount, ...f, done_pct: s.done_pct ?? (amount > 0 ? Math.min(100, Math.round(f.certified / amount * 100)) : null) };
    });
    const own = mile(m);
    const amount = Number(m.amount) > 0 ? r2(m.amount) : r2(subs.reduce((s, x) => s + x.amount, 0));
    const certified = r2(own.certified + subs.reduce((s, x) => s + x.certified, 0));
    const cash = r2(own.paid + subs.reduce((s, x) => s + x.paid, 0));
    const done = m.done_pct ?? (amount > 0 ? Math.min(100, Math.round(certified / amount * 100)) : null);
    if (amount > 0 && cash > r2(amount * (1 + vatPct / 100)) + TOLERANCE) warn(`mile:${m.id}`, 'amber', `Milestone "${m.title}": paid ${aed(cash)} is more than its amount with VAT ${aed(amount * (1 + vatPct / 100))}.`);
    return { ...m, amount, certified, paid: cash, done_pct: done, subs };
  });

  return {
    contract: c,
    totals: {
      value, vat_pct: vatPct, value_with_vat: r2(value * (1 + vatPct / 100)),
      work_to_date: work, work_pct: value > 0 ? Math.round(work / value * 1000) / 10 : null, left_to_bill: r2(value - work),
      billed, paid, open: r2(billed - paid),
      retention_held: r2(retention - retentionBack), advance_billed: advanceBilled, advance_back: advanceBack, advance_left: r2(advanceBilled - advanceBack),
      on_account: ahead,
    },
    bills: billRows, payments: payRows, milestones: mileRows, warnings,
  };
}

/** Two live contracts for the same contractor on one project: which one applies has to be said, never mixed. */
export function contractClashes(contracts) {
  const live = contracts.filter((c) => !c.replaced_by);
  const out = [];
  const groups = new Map();
  for (const c of live) {
    const k = String(c.contractor || '').toLowerCase().replace(/\b(l\.?l\.?c|building|contracting|co|company)\b|[^a-z0-9]/g, '');
    groups.set(k, [...(groups.get(k) || []), c]);
  }
  for (const [k, cs] of groups) {
    if (cs.length < 2) continue;
    out.push({ key: `clash:${k}`, level: 'red', contract_id: cs[0].id,
      text: `There are ${cs.length} contracts for ${cs[0].contractor} (${cs.map((c) => `#${c.id}${c.reference ? ` ${c.reference}` : ''}${c.signed_on ? ` of ${c.signed_on}` : ''}`).join(', ')}). ` +
        'Say which one applies (the other is kept as replaced), so terms are not mixed.' });
  }
  return out;
}

/** An LPO with what came against it: late, short or over. today: "YYYY-MM-DD". */
export function lpoBook(lpo, lines, today) {
  const rows = lines.map((l) => {
    const delivered = r2(Math.max(Number(l.delivered_said || 0), Number(l.delivered_matched || 0)));
    return { ...l, delivered, left: r2(Number(l.quantity) - delivered) };
  });
  const value = r2(rows.reduce((s, l) => s + Number(l.quantity) * Number(l.rate || 0), 0));
  const full = rows.length > 0 && rows.every((l) => l.left <= 0.0005);
  const some = rows.some((l) => l.delivered > 0);
  const state = lpo.status === 'cancelled' ? 'cancelled' : lpo.status === 'closed' ? 'closed' : full ? 'delivered' : some ? 'partly' : 'open';
  const warnings = [];
  const name = `LPO ${lpo.number || `#${lpo.id}`}${lpo.supplier ? ` (${lpo.supplier})` : ''}`;
  if (['open', 'partly'].includes(state) && lpo.due_date && lpo.due_date < today) {
    warnings.push({ key: `lpo-late:${lpo.id}`, level: 'amber', text: `${name} was due ${lpo.due_date} and is ${state === 'partly' ? 'only partly' : 'not'} delivered.` });
  }
  for (const l of rows.filter((x) => x.left < -0.0005)) {
    warnings.push({ key: `lpo-over:${l.id}`, level: 'amber', text: `${name}: ${l.item} delivered ${l.delivered} ${l.unit || ''}, more than the ${l.quantity} ordered.` });
  }
  if (state === 'closed' && rows.some((l) => l.left > 0.0005)) {
    warnings.push({ key: `lpo-short:${lpo.id}`, level: 'amber', text: `${name} was closed short: ${rows.filter((l) => l.left > 0.0005).map((l) => `${l.left} ${l.unit || ''} ${l.item}`.trim()).join(', ')} never came.` });
  }
  return { ...lpo, lines: rows, value, state, warnings };
}
