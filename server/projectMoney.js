import { Router } from 'express';
import { db, tx } from './db.js';
import { isExternal, seesProjectMoney } from './access.js';
import { userModules } from './modules.js';
import { sendPush } from './push.js';
import { dubaiDate, dubaiHour } from './saifsys/client.js';
import {
  r2, aed, numberKey, billFigures, matchPayments, checkBill, contractBook, contractClashes, lpoBook, TOLERANCE,
} from './projectMoneyMath.js';

// Project money: a building project's contracts, the contractors' bills, the payments and what
// each one paid, milestones and LPOs (docs/superpowers/specs/2026-12-25-project-money-design.md).
//
// Everything comes in from chat. A person says it or sends the file; the agent reads it and gets
// a card ready here; nothing is written until they tap Save, and Undo takes it back. Every sum a
// person is shown comes from projectMoneyMath.js, never from the model.
//
// Who: the master and whoever holds the Project money module (access.js seesProjectMoney), for
// every project. The store keeper on a project never sees its money. Projects themselves
// (projects.js) are only read here; nothing of theirs is changed.

const NOW = 'extract(epoch from now())::bigint';
const MAX_MONEY = 10_000_000_000;
const MAX_LINES = 60;
const WATCH_HOUR = 8; // the morning check, Dubai time

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const has = (whole, part) => String(whole ?? '').toLowerCase().includes(String(part ?? '').trim().toLowerCase());
const given = (v) => v !== null && v !== undefined && v !== '';

/** "1,000,000", "AED 250000.00", 250000 -> 250000. Empty -> null. Nonsense is refused, never guessed. */
export function money(v, what = 'amount', { optional = true, negative = false } = {}) {
  if (!given(v)) {
    if (optional) return null;
    throw bad(`Give the ${what} as a number. If it was not said and cannot be read, ask.`);
  }
  const n = Number(String(v).replace(/aed|dhs?|,|\s/gi, ''));
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MONEY || (!negative && n < 0)) throw bad(`The ${what} "${v}" is not a number Reem can use.`);
  return r2(n);
}
const pct = (v, what) => {
  const n = money(v, what);
  if (n !== null && n > 100) throw bad(`${what} is a percentage: 0 to 100.`);
  return n;
};

/** "YYYY-MM-DD", or null. A date that does not exist is refused. */
export function cleanDate(v, what = 'date') {
  if (!given(v)) return null;
  const s = String(v).trim();
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== s) throw bad(`The ${what} "${v}" should be YYYY-MM-DD (UAE papers write DD/MM/YYYY).`);
  return s;
}

// ---------- who, and which project ----------

export async function canSeeMoney(user) {
  if (!user || isExternal(user)) return false;
  return seesProjectMoney(user, await userModules(user));
}

/** Every building project, for those who see project money; nothing for anyone else. */
export async function moneyProjects(user) {
  if (!(await canSeeMoney(user))) return [];
  return db.prepare('SELECT id, name, agent_id FROM projects ORDER BY name, id').all();
}

async function pickProject(user, said, agentId) {
  const all = await moneyProjects(user);
  if (!all.length) throw bad('There is no building project in Reem yet.');
  const names = all.map((p) => p.name).join(', ');
  const s = line(said, 120);
  if (s) {
    const exact = all.filter((p) => p.name.toLowerCase() === s.toLowerCase());
    if (exact.length === 1) return exact[0]; // "JVC School" is not also "JVC School Phase 2"
    const hit = all.filter((p) => has(p.name, s) || has(s, p.name));
    if (hit.length === 1) return hit[0];
    throw bad(hit.length ? `More than one project matches "${s}": ${names}. Ask which.` : `No project called "${s}". The projects: ${names}.`);
  }
  const own = all.filter((p) => agentId && p.agent_id === agentId);
  if (own.length === 1) return own[0];
  if (all.length === 1) return all[0];
  throw bad(`Say which project: ${names}.`);
}

const contractsOf = (projectId) => db.prepare('SELECT * FROM project_contracts WHERE project_id = ? ORDER BY id').all(projectId);
const contractName = (c) => `${c.contractor}${c.title ? ` (${c.title})` : ''}`;

/** The contract a tool means: by its id, by the contractor's name, or the only one there is. */
async function pickContract(project, input = {}) {
  const all = await contractsOf(project.id);
  if (!all.length) throw bad(`No contract is recorded for ${project.name} yet. Record the contract first (money_contract), from its file or what the person says.`);
  const list = (cs) => cs.map((c) => `#${c.id} ${contractName(c)}${c.reference ? `, ref ${c.reference}` : ''}${c.signed_on ? `, ${c.signed_on}` : ''}${c.replaced_by ? ' (replaced)' : ''}`).join('; ');
  const id = Number(input.contract_id) || 0;
  if (id) {
    const c = all.find((x) => x.id === id);
    if (!c) throw bad(`There is no contract #${id} on ${project.name}. The contracts: ${list(all)}.`);
    return c;
  }
  const live = all.filter((c) => !c.replaced_by);
  const said = line(input.contractor, 120);
  if (said) {
    const hit = live.filter((c) => has(c.contractor, said) || has(said, c.contractor) || (c.title && has(c.title, said)));
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) throw bad(`There are ${hit.length} contracts for "${said}": ${list(hit)}. Ask which one applies, then pass its contract_id.`);
    throw bad(`No contract for "${said}" on ${project.name}. The contracts: ${list(all)}.`);
  }
  if (live.length === 1) return live[0];
  throw bad(`Say which contractor. The contracts: ${list(all)}.`);
}

/** A file sent in this chat (or earlier by this person), by its name: the contract, the bill, the receipt. */
async function fileByName(user, conversationId, name) {
  const want = line(name, 200).toLowerCase();
  if (!want) return null;
  const doc = await db.prepare(`SELECT id FROM documents WHERE user_id = ? AND path IS NOT NULL AND lower(name) = ?
    ORDER BY (conversation_id IS NOT DISTINCT FROM ?) DESC, id DESC LIMIT 1`).get(user.id, want, conversationId);
  if (!doc) throw bad(`There is no file called "${name}" from this person. Use the file's name exactly as it was attached, or leave it out.`);
  return doc.id;
}

// ---------- the whole picture ----------

async function contractRows(c) {
  const [bills, payments, milestones] = await Promise.all([
    db.prepare('SELECT * FROM project_bills WHERE contract_id = ? ORDER BY bill_date, id').all(c.id),
    db.prepare('SELECT * FROM project_payments WHERE contract_id = ? ORDER BY paid_on, id').all(c.id),
    db.prepare('SELECT * FROM project_milestones WHERE contract_id = ? ORDER BY seq, id').all(c.id),
  ]);
  const [payBills, payMiles, parts] = await Promise.all([
    db.prepare('SELECT x.* FROM project_payment_bills x JOIN project_payments p ON p.id = x.payment_id WHERE p.contract_id = ?').all(c.id),
    db.prepare('SELECT x.* FROM project_payment_milestones x JOIN project_payments p ON p.id = x.payment_id WHERE p.contract_id = ?').all(c.id),
    db.prepare('SELECT x.* FROM project_bill_parts x JOIN project_bills b ON b.id = x.bill_id WHERE b.contract_id = ?').all(c.id),
  ]);
  return { contract: c, bills, payments, payBills, payMiles, milestones, parts };
}

const likeSafe = (s) => String(s ?? '').toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`);

/** What the store recorded in Projects against an LPO line: same supplier (when the LPO names one), same item, on or after the LPO. */
async function matchedDelivery(projectId, lpo, item) {
  const row = await db.prepare(`SELECT coalesce(sum(quantity), 0) AS n FROM project_moves
    WHERE project_id = ? AND kind = 'in'
      AND (lower(item) LIKE '%' || ? || '%' OR ? LIKE '%' || lower(item) || '%')
      AND (? = '' OR lower(coalesce(supplier, '')) LIKE '%' || ? || '%')
      AND (?::text IS NULL OR day >= ?::text)`)
    .get(projectId, likeSafe(item), String(item).toLowerCase(), likeSafe(lpo.supplier), likeSafe(lpo.supplier), lpo.lpo_date, lpo.lpo_date);
  return Number(row?.n || 0);
}

async function lposOf(project) {
  const lpos = await db.prepare('SELECT * FROM project_lpos WHERE project_id = ? ORDER BY lpo_date, id').all(project.id);
  const today = dubaiDate();
  const out = [];
  for (const l of lpos) {
    const lines = await db.prepare('SELECT * FROM project_lpo_lines WHERE lpo_id = ? ORDER BY id').all(l.id);
    for (const x of lines) x.delivered_matched = await matchedDelivery(project.id, l, x.item);
    out.push(lpoBook(l, lines, today));
  }
  return out;
}

/** Everything about one project's money, worked out. null when it is not this person's to see. */
export async function projectBook(user, projectId) {
  const project = (await moneyProjects(user)).find((p) => p.id === Number(projectId));
  if (!project) return null;
  const contracts = await contractsOf(project.id);
  const books = [];
  for (const c of contracts) books.push(contractBook(await contractRows(c)));
  const lpos = await lposOf(project);
  const notes = await db.prepare(`SELECT n.*, u.name AS by_name FROM project_money_notes n LEFT JOIN users u ON u.id = n.created_by
    WHERE n.project_id = ? ORDER BY n.id DESC LIMIT 50`).all(project.id);
  const warnings = [...contractClashes(contracts), ...books.flatMap((b) => b.warnings), ...lpos.flatMap((l) => l.warnings)];
  const live = books.filter((b) => !b.contract.replaced_by);
  const sum = (k) => r2(live.reduce((s, b) => s + b.totals[k], 0));
  return {
    project, contracts: books, lpos, notes, warnings,
    totals: { value: sum('value'), billed: sum('billed'), paid: sum('paid'), open: sum('open'), retention_held: sum('retention_held'), advance_left: sum('advance_left') },
  };
}

// ---------- the chat's read: project_money ----------

const HOW = { said: 'said', matched: 'Reem matched, amounts add up', oldest: 'Reem guessed: oldest open bill first' };

/** The picture in words for the agent. Every figure here is from the code; the agent repeats them, never works them out. */
export function bookText(book, { contractor, what = 'all' } = {}) {
  const want = (k) => what === 'all' || what === k;
  const out = [`# ${book.project.name}: project money (worked out by Reem's code; repeat these figures, never add up yourself)`];
  const cs = book.contracts.filter((b) => !contractor || has(b.contract.contractor, contractor) || has(contractor, b.contract.contractor));
  if (!cs.length) out.push(contractor ? `No contract for "${contractor}".` : 'No contract recorded yet.');
  for (const b of cs) {
    const c = b.contract;
    const t = b.totals;
    out.push(`\n## Contract #${c.id}: ${contractName(c)}${c.replaced_by ? ` — REPLACED by #${c.replaced_by}, not in the totals` : ''}`);
    out.push(`Value ${aed(t.value)} + VAT ${c.vat_pct}% = ${aed(t.value_with_vat)}; retention ${c.retention_pct}%, advance ${c.advance_pct}%${c.reference ? `; ref ${c.reference}` : ''}${c.signed_on ? `; signed ${c.signed_on}` : ''}.`);
    if (c.terms) out.push(`Terms: ${c.terms}`);
    if (want('summary') || want('bills') || want('payments')) {
      out.push(`Work billed to date ${aed(t.work_to_date)}${t.work_pct !== null ? ` (${t.work_pct}% of the contract)` : ''}; left to bill ${aed(t.left_to_bill)}.`,
        `Bills ${aed(t.billed)}; paid ${aed(t.paid)}; ${t.open >= 0 ? `still to pay on the bills ${aed(t.open)}` : `paid ahead of the bills ${aed(-t.open)}`}.`,
        `Retention held ${aed(t.retention_held)}; advance billed ${aed(t.advance_billed)}, taken back ${aed(t.advance_back)}, left to take back ${aed(t.advance_left)}.`);
    }
    if (want('bills') || what === 'all') {
      out.push(b.bills.length ? 'Bills (oldest first):' : 'Bills: none recorded yet.');
      for (const x of b.bills) {
        const state = { paid: 'PAID', paid_guess: 'paid only by Reem\'s guess', part: `PART paid, ${aed(x.open)} open`, unpaid: 'NOT paid' }[x.status];
        out.push(`- bill #${x.id} ${x.number || '(no number)'} ${x.bill_date || ''} ${x.kind}${x.certificate ? ` ${x.certificate}` : ''}: total ${aed(x.total)} — ${state}` +
          (x.payments.length ? `; paid by ${x.payments.map((p) => `${aed(p.amount)} on ${p.paid_on} (payment #${p.payment_id}, ${HOW[p.how]})`).join(', ')}` : '') +
          (x.corrects ? `; corrects ${x.corrects}` : '') + (x.doc_id ? '' : '; no file'));
      }
    }
    if (want('payments') || what === 'all') {
      out.push(b.payments.length ? 'Payments:' : 'Payments: none recorded yet.');
      for (const p of b.payments) {
        const to = [...p.bills.map((x) => `${aed(x.amount)} to ${x.number || `bill #${x.bill_id}`} (${HOW[x.how]})`),
          ...p.milestones.map((m) => `${aed(m.amount)} to milestone #${m.milestone_id} (said)`),
          ...(p.on_account > 0 ? [`${aed(p.on_account)} ahead of any bill`] : [])];
        out.push(`- payment #${p.id} ${p.paid_on} ${aed(p.amount)}${p.reference ? ` ref ${p.reference}` : ''}${p.doc_id ? '' : ' (no receipt)'}: ${to.join('; ') || 'nothing'}`);
      }
    }
    if ((want('milestones') || what === 'all') && b.milestones.length) {
      out.push('Milestones (amounts without VAT; paid is the cash share, VAT in):');
      for (const m of b.milestones) {
        out.push(`- milestone #${m.id} ${m.title}: ${aed(m.amount)}${m.done_pct !== null ? `, ${m.done_pct}% done` : ''}, certified ${aed(m.certified)}, paid ${aed(m.paid)}${m.target_date ? `, due ${m.target_date}` : ''}`);
        for (const s of m.subs) out.push(`  - #${s.id} ${s.title}: ${aed(s.amount)}${s.done_pct !== null ? `, ${s.done_pct}%` : ''}, certified ${aed(s.certified)}, paid ${aed(s.paid)}`);
      }
    }
  }
  if ((want('lpos') || what === 'all') && book.lpos.length && !contractor) {
    out.push('\n## LPOs');
    for (const l of book.lpos) {
      out.push(`- LPO #${l.id} ${l.number || ''} ${l.supplier || ''} ${l.lpo_date || ''}: ${l.state}${l.due_date ? `, due ${l.due_date}` : ''}${l.value ? `, ${aed(l.value)}` : ''}; ` +
        l.lines.map((x) => `${x.item} ${x.delivered}/${x.quantity} ${x.unit || ''}`.trim()).join(', '));
    }
  }
  if ((want('notes') || what === 'all') && book.notes.length && !contractor) {
    out.push('\n## Notes');
    for (const n of book.notes.slice(0, 15)) out.push(`- ${dubaiDate(Number(n.created_at) * 1000)} ${n.by_name || ''}: ${n.body}`);
  }
  const ws = book.warnings.filter((w) => !contractor || cs.some((b) => b.contract.id === w.contract_id));
  if (ws.length) out.push('\n## What does not add up', ...ws.map((w) => `- ${w.level === 'red' ? 'PROBLEM' : 'Check'}: ${w.text}`));
  return out.join('\n');
}

// ---------- cards ----------

const cardRow = (id) => db.prepare(`SELECT c.*, p.name AS project FROM project_money_cards c JOIN projects p ON p.id = c.project_id WHERE c.id = ?`).get(Number(id) || 0);

function cardOut(user, row) {
  return {
    id: row.id, kind: row.kind, status: row.status, project: { id: row.project_id, name: row.project }, data: row.data, saved_id: row.saved_id,
    created_at: row.created_at, can: { act: row.status === 'pending' && row.user_id === user.id, undo: row.status === 'saved' && row.user_id === user.id },
  };
}

async function newCard(user, project, kind, data, conversationId) {
  const { id } = await db.prepare(`INSERT INTO project_money_cards (project_id, user_id, conversation_id, kind, data) VALUES (?, ?, ?, ?, ?::jsonb) RETURNING id`)
    .run(project.id, user.id, conversationId || null, kind, JSON.stringify(data));
  return cardOut(user, await cardRow(id));
}

/** A card, for whoever made it. */
export async function getCard(user, id) {
  const row = await cardRow(id);
  if (!row || row.user_id !== user.id || !(await canSeeMoney(user))) return null;
  return cardOut(user, row);
}

/** The money cards a chat made, after a refresh. */
export async function chatMoneyCards(user, conversationId) {
  if (!(await canSeeMoney(user))) return [];
  const rows = await db.prepare(`SELECT c.*, p.name AS project FROM project_money_cards c JOIN projects p ON p.id = c.project_id
    WHERE c.user_id = ? AND c.conversation_id = ? ORDER BY c.id`).all(user.id, Number(conversationId) || 0);
  return rows.map((r) => cardOut(user, r));
}

const ref = (c) => ({ contract_id: c.id, contractor: contractName(c) });

/** A contract, from its file or from what was said. */
export async function proposeContract(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const contractor = line(input.contractor, 120);
  if (!contractor) throw bad('Say who the contractor is.');
  const others = (await contractsOf(p.id)).filter((c) => !c.replaced_by);
  let replaces = null;
  if (input.replaces_contract_id) {
    replaces = others.find((c) => c.id === Number(input.replaces_contract_id));
    if (!replaces) throw bad(`There is no live contract #${input.replaces_contract_id} on ${p.name}.`);
  }
  const same = others.filter((c) => c.id !== replaces?.id && (has(c.contractor, contractor) || has(contractor, c.contractor)));
  const data = {
    contractor, title: line(input.title, 120), reference: line(input.reference, 60) || null,
    value: money(input.value, 'contract value', { optional: false }), vat_pct: pct(input.vat_pct, 'VAT') ?? 5,
    retention_pct: pct(input.retention_pct, 'Retention') ?? 0, advance_pct: pct(input.advance_pct, 'Advance') ?? 0,
    terms: text(input.terms, 2000), signed_on: cleanDate(input.signed_on, 'signing date'),
    doc_id: await fileByName(user, conversationId, input.file), file: line(input.file, 200) || null,
    replaces: replaces ? { id: replaces.id, name: contractName(replaces), reference: replaces.reference } : null,
    checks: same.length ? [`${p.name} already has a contract for ${same.map((c) => `${contractName(c)} (#${c.id}${c.reference ? `, ${c.reference}` : ''})`).join(', ')}. ` +
      'Saving keeps both and they are flagged until someone says which one applies.'] : [],
  };
  return newCard(user, p, 'contract', data, conversationId);
}

async function milestoneOf(contract, said) {
  const all = await db.prepare('SELECT * FROM project_milestones WHERE contract_id = ? ORDER BY seq, id').all(contract.id);
  const id = Number(said) || Number(String(said ?? '').replace(/^#/, '')) || 0;
  if (id && String(said).trim().replace(/^#/, '') === String(id)) {
    const m = all.find((x) => x.id === id);
    if (!m) throw bad(`There is no milestone #${id} on ${contractName(contract)}.`);
    return m;
  }
  const s = line(said, 120);
  const exact = all.filter((m) => m.title.toLowerCase() === s.toLowerCase());
  const hit = exact.length ? exact : all.filter((m) => has(m.title, s));
  if (hit.length === 1) return hit[0];
  const list = all.map((m) => `#${m.id} ${m.title}`).join('; ') || 'none yet';
  throw bad(hit.length ? `"${s}" matches more than one milestone: ${hit.map((m) => `#${m.id} ${m.title}`).join('; ')}. Pass its id.`
    : `No milestone "${s}" on ${contractName(contract)}. Its milestones: ${list}. Add it first with money_milestones.`);
}

/** Milestones (and sub-milestones) for a contract: added to what is there, never replacing it. */
export async function proposeMilestones(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const c = await pickContract(p, input);
  const under = given(input.under) ? await milestoneOf(c, input.under) : null;
  if (under?.main_id) throw bad(`"${under.title}" is itself a sub-milestone; sub-milestones go one level only.`);
  const one = (m, sub) => {
    const title = line(m?.title, 160);
    if (!title) throw bad('Each milestone needs a title.');
    return { title, amount: money(m.amount, `amount of "${title}"`) ?? 0, target_date: cleanDate(m.target_date, `date of "${title}"`), notes: line(m.notes, 400) || null,
      subs: sub ? [] : (Array.isArray(m.subs) ? m.subs : []).slice(0, MAX_LINES).map((s) => one(s, true)) };
  };
  const items = (Array.isArray(input.items) ? input.items : []).slice(0, MAX_LINES).map((m) => one(m, !!under));
  if (!items.length) throw bad('List the milestones, each with its title and amount if known.');
  return newCard(user, p, 'milestones', { ...ref(c), under: under ? { id: under.id, title: under.title } : null, items }, conversationId);
}

async function billOf(contract, said) {
  const all = await db.prepare('SELECT * FROM project_bills WHERE contract_id = ? ORDER BY bill_date, id').all(contract.id);
  const s = String(said ?? '').trim();
  const id = /^#?\d+$/.test(s) && !all.some((b) => numberKey(b.number) === numberKey(s)) ? Number(s.replace('#', '')) : 0;
  if (id) {
    const b = all.find((x) => x.id === id);
    if (!b) throw bad(`There is no bill #${id} on ${contractName(contract)}.`);
    return b;
  }
  const k = numberKey(s);
  const exact = all.filter((b) => numberKey(b.number) === k);
  const hit = exact.length ? exact : all.filter((b) => k && numberKey(b.number).endsWith(k));
  if (hit.length === 1) return hit[0];
  const list = all.map((b) => `#${b.id} ${b.number || '(no number)'} ${b.bill_date || ''} ${aed(b.total)}`).join('; ') || 'none yet';
  throw bad(hit.length ? `Bill number ${s} is used by more than one bill: ${hit.map((b) => `#${b.id} of ${b.bill_date} for ${aed(b.total)}`).join('; ')}. Pass its bill id (#…).`
    : `No bill "${s}" on ${contractName(contract)}. Its bills: ${list}.`);
}

const KINDS = ['advance', 'progress', 'supplementary', 'retention', 'other'];

/** A contractor's bill or payment application, read from the file. Its own sums are checked on the card. */
export async function proposeBill(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const c = await pickContract(p, input);
  const kind = KINDS.includes(input.kind) ? input.kind : 'progress';
  const draft = {
    id: -1, contract_id: c.id, number: line(input.number, 80), certificate: line(input.certificate, 40) || null, bill_date: cleanDate(input.bill_date, 'bill date'),
    kind, basis: input.basis === 'to_date' ? 'to_date' : 'this_bill',
    work: money(input.work, 'work done'), retention: money(input.retention, 'retention'), advance_back: money(input.advance_back, 'advance taken back'),
    prev_certified: money(input.prev_certified, 'previously certified'), taxable: money(input.taxable, 'amount before VAT', { negative: true }),
    vat: money(input.vat, 'VAT', { negative: true }), total: money(input.total, 'total of the bill', { optional: false, negative: true }),
    words_total: money(input.words_total, 'amount in words'), notes: line(input.notes, 600) || null,
  };
  if (kind === 'progress' && draft.work === null) throw bad('A progress bill needs the work done (to date, or this bill only: say which in basis).');
  const existing = await db.prepare('SELECT * FROM project_bills WHERE contract_id = ?').all(c.id);
  const refers = given(input.corrects) ? await billOf(c, input.corrects) : null;
  const fig = billFigures([...existing, draft]).figures.get(-1);
  const checks = checkBill(draft, c, fig);
  const twin = existing.find((b) => draft.number && numberKey(b.number) === numberKey(draft.number));
  if (twin) checks.unshift(`Bill number ${draft.number} is already recorded (bill #${twin.id} of ${twin.bill_date || '?'} for ${aed(twin.total)}). If this is another bill with the same number, save it: it stays flagged.`);
  // Its work by milestone: this bill's share, or to date (then this bill's share is worked out).
  const parts = [];
  for (const x of (Array.isArray(input.parts) ? input.parts : []).slice(0, MAX_LINES)) {
    const m = await milestoneOf(c, x.milestone);
    let amount = money(x.amount, `work on "${m.title}"`);
    if (amount === null && given(x.to_date)) {
      const before = await db.prepare('SELECT coalesce(sum(x.amount), 0) AS n FROM project_bill_parts x WHERE x.milestone_id = ?').get(m.id);
      amount = r2(money(x.to_date, `work to date on "${m.title}"`) - Number(before.n));
    }
    if (amount === null) throw bad(`Give the work on "${m.title}" for this bill (amount) or to date (to_date).`);
    if (amount) parts.push({ milestone_id: m.id, title: m.title, amount });
  }
  return newCard(user, p, 'bill', {
    ...ref(c), ...draft, id: undefined, refers_to: refers?.id || null, corrects: refers ? refers.number || `#${refers.id}` : null,
    figures: fig, parts, doc_id: await fileByName(user, conversationId, input.file), file: line(input.file, 200) || null, checks,
  }, conversationId);
}

/** What a payment was for, as said: bills by number, milestones by name, each with its AED (or the rest of the payment). */
async function linksOf(c, input, amount, paymentId = null) {
  const bills = [];
  const miles = [];
  let left = amount;
  for (const x of (Array.isArray(input.bills) ? input.bills : []).slice(0, 20)) {
    const b = await billOf(c, x.bill ?? x.number ?? x.bill_id);
    const paidElse = await db.prepare(`SELECT coalesce(sum(amount), 0) AS n FROM project_payment_bills WHERE bill_id = ? AND payment_id IS DISTINCT FROM ?`).get(b.id, paymentId);
    const open = r2(Number(b.total) - Number(paidElse.n));
    const a = money(x.amount, `amount for ${b.number || 'the bill'}`) ?? r2(Math.max(0, Math.min(left, open)));
    if (a > 0) { bills.push({ bill_id: b.id, number: b.number || `#${b.id}`, amount: a }); left = r2(left - a); }
  }
  for (const x of (Array.isArray(input.milestones) ? input.milestones : []).slice(0, 20)) {
    const m = await milestoneOf(c, x.milestone ?? x.milestone_id);
    const a = money(x.amount, `amount for "${m.title}"`) ?? r2(Math.max(0, left));
    if (a > 0) { miles.push({ milestone_id: m.id, title: m.title, amount: a }); left = r2(left - a); }
  }
  if (left < -TOLERANCE) throw bad(`What it was for adds up to ${aed(amount - left)}, more than the payment ${aed(amount)}. Check the amounts.`);
  return { bills, milestones: miles };
}

/** What Reem would match a new payment to, if nobody says: the same rules the page uses. */
async function wouldMatch(c, draft) {
  const rows = await contractRows(c);
  const { paidTo } = matchPayments(rows.bills, [...rows.payments, draft], rows.payBills, rows.payMiles);
  return rows.bills.flatMap((b) => (paidTo.get(b.id) || []).filter((x) => x.payment_id === draft.id).map((x) => ({ number: b.number || `#${b.id}`, amount: x.amount, how: x.how })));
}

/** Money sent to a contractor, from the receipt or what was said. */
export async function proposePayment(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const c = await pickContract(p, input);
  const paidOn = cleanDate(input.paid_on, 'payment date');
  if (!paidOn) throw bad('Say the date it was paid (from the receipt, or ask).');
  const amount = money(input.amount, 'amount paid', { optional: false });
  if (!(amount > 0)) throw bad('The amount paid must be above 0.');
  const links = await linksOf(c, input, amount);
  const checks = [];
  const same = await db.prepare(`SELECT id FROM project_payments WHERE contract_id = ? AND paid_on = ? AND abs(amount - ?) < 0.01`).get(c.id, paidOn, amount);
  if (same) checks.push(`A payment of ${aed(amount)} on ${paidOn} is already recorded (payment #${same.id}). Is this the same one?`);
  const refNo = line(input.reference, 80);
  const sameRef = refNo && await db.prepare('SELECT id FROM project_payments WHERE contract_id = ? AND lower(reference) = lower(?)').get(c.id, refNo);
  if (sameRef) checks.push(`Bank reference ${refNo} is already on payment #${sameRef.id}.`);
  const docId = await fileByName(user, conversationId, input.file);
  if (!docId) checks.push('No receipt attached: it can be added later by sending it.');
  const match = links.bills.length || links.milestones.length ? [] : await wouldMatch(c, { id: -1, contract_id: c.id, paid_on: paidOn, amount });
  return newCard(user, p, 'payment', {
    ...ref(c), paid_on: paidOn, amount, method: line(input.method, 40) || null, reference: refNo || null, notes: line(input.notes, 600) || null,
    doc_id: docId, file: line(input.file, 200) || null, ...links, match, checks,
  }, conversationId);
}

async function paymentOf(c, input) {
  const id = Number(String(input.payment_id ?? '').replace('#', '')) || 0;
  if (id) {
    const x = await db.prepare('SELECT * FROM project_payments WHERE id = ? AND contract_id = ?').get(id, c.id);
    if (!x) throw bad(`There is no payment #${id} to ${contractName(c)}.`);
    return x;
  }
  const on = cleanDate(input.paid_on, 'payment date');
  const amount = money(input.amount, 'amount paid');
  const rows = await db.prepare(`SELECT * FROM project_payments WHERE contract_id = ?${on ? ' AND paid_on = ?' : ''}${amount !== null ? ' AND abs(amount - ?) < 0.01' : ''} ORDER BY paid_on, id`)
    .all(...[c.id, ...(on ? [on] : []), ...(amount !== null ? [amount] : [])]);
  if (rows.length === 1) return rows[0];
  throw bad(rows.length ? `More than one payment matches: ${rows.map((x) => `#${x.id} ${x.paid_on} ${aed(x.amount)}`).join('; ')}. Pass payment_id.`
    : 'No payment matches. Look at project_money for the payment ids.');
}

/** What an existing payment was for, as said now: it replaces anything said before about it. */
export async function proposeLink(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const c = await pickContract(p, input);
  const pay = await paymentOf(c, input);
  const links = await linksOf(c, input, Number(pay.amount), pay.id);
  if (!links.bills.length && !links.milestones.length) throw bad('Say which bill(s) or milestone(s) the payment was for.');
  return newCard(user, p, 'link', { ...ref(c), payment_id: pay.id, paid_on: pay.paid_on, amount: Number(pay.amount), ...links }, conversationId);
}

/** How far a milestone is, as a person said it. */
export async function proposeProgress(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const c = await pickContract(p, input);
  const m = await milestoneOf(c, input.milestone);
  const done = Math.round(Number(input.done_pct));
  if (!(done >= 0 && done <= 100)) throw bad('Give how far it is as 0 to 100 (%).');
  return newCard(user, p, 'progress', { ...ref(c), milestone_id: m.id, title: m.title, done_pct: done, was: m.done_pct }, conversationId);
}

async function lpoOf(project, said) {
  const all = await db.prepare('SELECT * FROM project_lpos WHERE project_id = ? ORDER BY id').all(project.id);
  const s = String(said ?? '').trim();
  const k = numberKey(s);
  const hit = all.filter((l) => numberKey(l.number) === k);
  if (hit.length === 1) return hit[0];
  const byId = /^#\d+$/.test(s) ? all.find((l) => l.id === Number(s.slice(1))) : null;
  if (byId) return byId;
  throw bad(hit.length ? `LPO number ${s} is on more than one LPO: ${hit.map((l) => `#${l.id} ${l.supplier}`).join('; ')}. Pass it as #id.`
    : `No LPO "${s}" on ${project.name}. LPOs: ${all.map((l) => `#${l.id} ${l.number} ${l.supplier}`).join('; ') || 'none yet'}.`);
}

/** An LPO: what was ordered from whom, line by line. */
export async function proposeLpo(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const lines = (Array.isArray(input.lines) ? input.lines : []).slice(0, MAX_LINES).map((x) => {
    const item = line(x?.item, 120);
    const quantity = money(x?.quantity, `quantity of ${item || 'an item'}`, { optional: false });
    if (!item || !(quantity > 0)) throw bad('Each LPO line needs the item and a quantity above 0.');
    return { item, quantity, unit: line(x.unit, 20) || null, rate: money(x.rate, `rate of ${item}`) };
  });
  if (!lines.length) throw bad('List what is ordered: item and quantity, and the rate if known.');
  const number = line(input.number, 60);
  const twin = number && await db.prepare('SELECT id, supplier FROM project_lpos WHERE project_id = ? AND upper(regexp_replace(number, \'[^A-Za-z0-9]\', \'\', \'g\')) = ?').get(p.id, numberKey(number));
  return newCard(user, p, 'lpo', {
    number, supplier: line(input.supplier, 120), lpo_date: cleanDate(input.lpo_date, 'LPO date') || dubaiDate(), due_date: cleanDate(input.due_date, 'delivery date'),
    lines, notes: line(input.notes, 600) || null, doc_id: await fileByName(user, conversationId, input.file), file: line(input.file, 200) || null,
    value: r2(lines.reduce((s, x) => s + x.quantity * (x.rate || 0), 0)),
    checks: twin ? [`LPO ${number} already exists (#${twin.id}${twin.supplier ? `, ${twin.supplier}` : ''}).`] : [],
  }, conversationId);
}

/** What came against an LPO (as said), or that it is closed or cancelled. */
export async function proposeLpoUpdate(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const l = await lpoOf(p, input.lpo);
  const lines = await db.prepare('SELECT * FROM project_lpo_lines WHERE lpo_id = ? ORDER BY id').all(l.id);
  const changes = [];
  for (const x of (Array.isArray(input.delivered) ? input.delivered : []).slice(0, MAX_LINES)) {
    const want = line(x?.item, 120);
    const hit = lines.filter((y) => y.item.toLowerCase() === want.toLowerCase() || has(y.item, want));
    if (hit.length !== 1) throw bad(`"${want}" is not one line of LPO ${l.number}: ${lines.map((y) => y.item).join('; ')}.`);
    const n = money(x.delivered_to_date, `delivered of ${want}`, { optional: false });
    changes.push({ line_id: hit[0].id, item: hit[0].item, quantity: Number(hit[0].quantity), unit: hit[0].unit, delivered: n, was: Number(hit[0].delivered_said) });
  }
  const status = ['open', 'closed', 'cancelled'].includes(input.status) ? input.status : null;
  if (!changes.length && !status) throw bad('Say what was delivered (to date, per item), or that the LPO is closed or cancelled.');
  return newCard(user, p, 'lpo_update', { lpo_id: l.id, number: l.number, supplier: l.supplier, delivered: changes, status, was_status: l.status }, conversationId);
}

/** Anything else worth keeping about the money: a promise, an agreed change, a dispute. */
export async function proposeNote(user, input, { conversationId = null, agentId = null } = {}) {
  const p = await pickProject(user, input.project, agentId);
  const body = text(input.note, 2000);
  if (!body) throw bad('Say what to note.');
  const c = given(input.contractor) || input.contract_id ? await pickContract(p, input) : null;
  return newCard(user, p, 'note', { body, ...(c ? ref(c) : {}) }, conversationId);
}

// What may be put right on a saved record, and how each field is read.
const FIELDS = {
  contract: { table: 'project_contracts', fields: { contractor: (v) => line(v, 120), title: (v) => line(v, 120), reference: (v) => line(v, 60) || null,
    value: (v) => money(v, 'value', { optional: false }), vat_pct: (v) => pct(v, 'VAT'), retention_pct: (v) => pct(v, 'Retention'), advance_pct: (v) => pct(v, 'Advance'),
    terms: (v) => text(v, 2000), signed_on: (v) => cleanDate(v), replaced_by: (v) => (Number(v) || null) } },
  bill: { table: 'project_bills', fields: { number: (v) => line(v, 80), certificate: (v) => line(v, 40) || null, bill_date: (v) => cleanDate(v),
    kind: (v) => { if (!KINDS.includes(v)) throw bad(`kind is one of ${KINDS.join(', ')}.`); return v; },
    basis: (v) => (v === 'to_date' ? 'to_date' : 'this_bill'), work: (v) => money(v), retention: (v) => money(v), advance_back: (v) => money(v),
    prev_certified: (v) => money(v), taxable: (v) => money(v, 'amount', { negative: true }), vat: (v) => money(v, 'VAT', { negative: true }),
    total: (v) => money(v, 'total', { optional: false, negative: true }), words_total: (v) => money(v), notes: (v) => line(v, 600) || null } },
  payment: { table: 'project_payments', fields: { paid_on: (v) => cleanDate(v) || (() => { throw bad('A payment needs its date.'); })(),
    amount: (v) => { const n = money(v, 'amount', { optional: false }); if (!(n > 0)) throw bad('The amount must be above 0.'); return n; },
    method: (v) => line(v, 40) || null, reference: (v) => line(v, 80) || null, notes: (v) => line(v, 600) || null } },
  milestone: { table: 'project_milestones', fields: { title: (v) => line(v, 160) || (() => { throw bad('A milestone needs a title.'); })(),
    amount: (v) => money(v) ?? 0, target_date: (v) => cleanDate(v), notes: (v) => line(v, 400) || null } },
  lpo: { table: 'project_lpos', fields: { number: (v) => line(v, 60), supplier: (v) => line(v, 120), lpo_date: (v) => cleanDate(v), due_date: (v) => cleanDate(v), notes: (v) => line(v, 600) || null } },
};

/** The project a saved record belongs to, so a correction cannot reach another one. */
async function recordProject(what, id) {
  const q = {
    contract: 'SELECT project_id FROM project_contracts WHERE id = ?',
    bill: 'SELECT c.project_id FROM project_bills b JOIN project_contracts c ON c.id = b.contract_id WHERE b.id = ?',
    payment: 'SELECT c.project_id FROM project_payments x JOIN project_contracts c ON c.id = x.contract_id WHERE x.id = ?',
    milestone: 'SELECT c.project_id FROM project_milestones m JOIN project_contracts c ON c.id = m.contract_id WHERE m.id = ?',
    lpo: 'SELECT project_id FROM project_lpos WHERE id = ?',
  }[what];
  return (await db.prepare(q).get(id))?.project_id || null;
}

/** Put a saved record right: a field or two, or the file it came from (a receipt sent later). */
export async function proposeCorrect(user, input, { conversationId = null, agentId = null } = {}) {
  const what = input.what;
  const spec = FIELDS[what];
  if (!spec) throw bad(`what is one of ${Object.keys(FIELDS).join(', ')}.`);
  const id = Number(String(input.id ?? '').replace('#', '')) || 0;
  const projectId = id && await recordProject(what, id);
  const p = (await moneyProjects(user)).find((x) => x.id === projectId);
  if (!p) throw bad(`There is no ${what} #${input.id}. Look at project_money for the ids.`);
  const now = await db.prepare(`SELECT * FROM ${spec.table} WHERE id = ?`).get(id);
  const changes = {};
  for (const [k, v] of Object.entries(input.changes || {})) {
    if (!spec.fields[k]) throw bad(`A ${what} has no field "${k}" that can be changed. It has: ${Object.keys(spec.fields).join(', ')}.`);
    changes[k] = spec.fields[k](v);
  }
  if (what === 'contract' && changes.replaced_by) {
    const other = await db.prepare('SELECT id FROM project_contracts WHERE id = ? AND project_id = ?').get(changes.replaced_by, p.id);
    if (!other || other.id === id) throw bad('replaced_by is the id of the other contract on the same project, the one that applies.');
  }
  if (given(input.file)) changes.doc_id = await fileByName(user, conversationId, input.file);
  if (!Object.keys(changes).length) throw bad('Say what to change.');
  const was = Object.fromEntries(Object.keys(changes).map((k) => [k, now[k] ?? null]));
  return newCard(user, p, 'correct', { what, id, label: now.number || now.contractor || now.title || now.paid_on || `#${id}`, changes, was, file: line(input.file, 200) || null }, conversationId);
}

// ---------- the taps ----------

async function mine(user, id) {
  const row = await cardRow(id);
  if (!row || row.user_id !== user.id || !(await canSeeMoney(user))) return null;
  return row;
}

async function step(row, from, to, extra = {}) {
  const keys = Object.keys(extra);
  const { changes } = await db.prepare(`UPDATE project_money_cards SET status = ?, decided_at = ${NOW}${keys.map((k) => `, ${k} = ?${k === 'before' ? '::jsonb' : ''}`).join('')} WHERE id = ? AND status = ?`)
    .run(to, ...keys.map((k) => (k === 'before' ? JSON.stringify(extra[k]) : extra[k])), row.id, from);
  if (!changes) throw bad('This card was already done.', 409);
}

async function insertLinks(paymentId, d) {
  for (const x of d.bills || []) await db.prepare('INSERT INTO project_payment_bills (payment_id, bill_id, amount) VALUES (?, ?, ?)').run(paymentId, x.bill_id, x.amount);
  for (const x of d.milestones || []) await db.prepare('INSERT INTO project_payment_milestones (payment_id, milestone_id, amount) VALUES (?, ?, ?)').run(paymentId, x.milestone_id, x.amount);
}

const APPLY = {
  contract: async (d, by) => {
    const { id } = await db.prepare(`INSERT INTO project_contracts (project_id, contractor, title, reference, value, vat_pct, retention_pct, advance_pct, terms, signed_on, doc_id, created_by)
      SELECT project_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM project_money_cards WHERE id = ? RETURNING id`)
      .run(d.contractor, d.title, d.reference, d.value, d.vat_pct, d.retention_pct, d.advance_pct, d.terms, d.signed_on, d.doc_id, by, d.card);
    if (d.replaces) await db.prepare('UPDATE project_contracts SET replaced_by = ?, updated_at = ' + NOW + ' WHERE id = ?').run(id, d.replaces.id);
    return { id };
  },
  milestones: async (d) => {
    const ids = [];
    let seq = Number((await db.prepare('SELECT coalesce(max(seq), 0) AS n FROM project_milestones WHERE contract_id = ? AND main_id IS NOT DISTINCT FROM ?').get(d.contract_id, d.under?.id || null)).n);
    for (const m of d.items) {
      const { id } = await db.prepare('INSERT INTO project_milestones (contract_id, main_id, seq, title, amount, target_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .run(d.contract_id, d.under?.id || null, ++seq, m.title, m.amount, m.target_date, m.notes);
      ids.push(id);
      let s = 0;
      for (const x of m.subs || []) {
        ids.push((await db.prepare('INSERT INTO project_milestones (contract_id, main_id, seq, title, amount, target_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
          .run(d.contract_id, id, ++s, x.title, x.amount, x.target_date, x.notes)).id);
      }
    }
    return { id: ids[0], before: { ids } };
  },
  bill: async (d, by) => {
    const { id } = await db.prepare(`INSERT INTO project_bills (contract_id, number, certificate, bill_date, kind, basis, work, retention, advance_back, prev_certified, taxable, vat, total, words_total, refers_to, doc_id, notes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .run(d.contract_id, d.number, d.certificate, d.bill_date, d.kind, d.basis, d.work, d.retention, d.advance_back, d.prev_certified, d.taxable, d.vat, d.total, d.words_total, d.refers_to, d.doc_id, d.notes, by);
    for (const x of d.parts || []) await db.prepare('INSERT INTO project_bill_parts (bill_id, milestone_id, amount) VALUES (?, ?, ?)').run(id, x.milestone_id, x.amount);
    return { id };
  },
  payment: async (d, by) => {
    const { id } = await db.prepare(`INSERT INTO project_payments (contract_id, paid_on, amount, method, reference, doc_id, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .run(d.contract_id, d.paid_on, d.amount, d.method, d.reference, d.doc_id, d.notes, by);
    await insertLinks(id, d);
    return { id };
  },
  link: async (d) => {
    const before = {
      bills: await db.prepare('SELECT bill_id, amount FROM project_payment_bills WHERE payment_id = ?').all(d.payment_id),
      milestones: await db.prepare('SELECT milestone_id, amount FROM project_payment_milestones WHERE payment_id = ?').all(d.payment_id),
    };
    await db.prepare('DELETE FROM project_payment_bills WHERE payment_id = ?').run(d.payment_id);
    await db.prepare('DELETE FROM project_payment_milestones WHERE payment_id = ?').run(d.payment_id);
    await insertLinks(d.payment_id, d);
    return { id: d.payment_id, before };
  },
  progress: async (d) => {
    const was = await db.prepare('SELECT done_pct FROM project_milestones WHERE id = ?').get(d.milestone_id);
    if (!was) throw bad('That milestone is no longer there.');
    await db.prepare('UPDATE project_milestones SET done_pct = ? WHERE id = ?').run(d.done_pct, d.milestone_id);
    return { id: d.milestone_id, before: { done_pct: was.done_pct } };
  },
  lpo: async (d, by) => {
    const { id } = await db.prepare(`INSERT INTO project_lpos (project_id, number, supplier, lpo_date, due_date, notes, doc_id, created_by)
      SELECT project_id, ?, ?, ?, ?, ?, ?, ? FROM project_money_cards WHERE id = ? RETURNING id`)
      .run(d.number, d.supplier, d.lpo_date, d.due_date, d.notes, d.doc_id, by, d.card);
    for (const x of d.lines) await db.prepare('INSERT INTO project_lpo_lines (lpo_id, item, quantity, unit, rate) VALUES (?, ?, ?, ?, ?)').run(id, x.item, x.quantity, x.unit, x.rate);
    return { id };
  },
  lpo_update: async (d) => {
    const before = { status: (await db.prepare('SELECT status FROM project_lpos WHERE id = ?').get(d.lpo_id))?.status, lines: [] };
    for (const x of d.delivered) {
      before.lines.push({ line_id: x.line_id, delivered: Number((await db.prepare('SELECT delivered_said FROM project_lpo_lines WHERE id = ?').get(x.line_id))?.delivered_said || 0) });
      await db.prepare('UPDATE project_lpo_lines SET delivered_said = ? WHERE id = ? AND lpo_id = ?').run(x.delivered, x.line_id, d.lpo_id);
    }
    if (d.status) await db.prepare('UPDATE project_lpos SET status = ? WHERE id = ?').run(d.status, d.lpo_id);
    return { id: d.lpo_id, before };
  },
  note: async (d, by) => {
    const { id } = await db.prepare(`INSERT INTO project_money_notes (project_id, contract_id, body, created_by)
      SELECT project_id, ?, ?, ? FROM project_money_cards WHERE id = ? RETURNING id`).run(d.contract_id || null, d.body, by, d.card);
    return { id };
  },
  correct: async (d) => {
    const spec = FIELDS[d.what];
    const keys = Object.keys(d.changes);
    const now = await db.prepare(`SELECT ${keys.join(', ')} FROM ${spec.table} WHERE id = ?`).get(d.id);
    if (!now) throw bad('That record is no longer there.');
    await db.prepare(`UPDATE ${spec.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => d.changes[k]), d.id);
    // A payment made smaller must not stay counted in full on its bills and milestones: a 1,269,187.92
    // payment corrected to 900,000 kept 1,269,187.92 on its bill. What it was for is cut to fit, in order.
    if (d.what === 'payment' && 'amount' in d.changes) return { id: d.id, before: { ...now, _links: await fitLinks(d.id, Number(d.changes.amount)) } };
    return { id: d.id, before: now };
  },
};

/** Cut a payment's bill and milestone shares down to its amount (oldest bill first); returns them as they were, for Undo. */
async function fitLinks(paymentId, amount) {
  const bills = await db.prepare(`SELECT x.bill_id, x.amount FROM project_payment_bills x JOIN project_bills b ON b.id = x.bill_id
    WHERE x.payment_id = ? ORDER BY b.bill_date, b.id`).all(paymentId);
  const milestones = await db.prepare('SELECT milestone_id, amount FROM project_payment_milestones WHERE payment_id = ? ORDER BY milestone_id').all(paymentId);
  for (const [list, table, key] of [[bills, 'project_payment_bills', 'bill_id'], [milestones, 'project_payment_milestones', 'milestone_id']]) {
    let left = amount;
    for (const x of list) {
      const keep = Math.round(Math.min(Number(x.amount), Math.max(left, 0)) * 100) / 100;
      left -= keep;
      if (keep === Number(x.amount)) continue;
      if (keep > 0) await db.prepare(`UPDATE ${table} SET amount = ? WHERE payment_id = ? AND ${key} = ?`).run(keep, paymentId, x[key]);
      else await db.prepare(`DELETE FROM ${table} WHERE payment_id = ? AND ${key} = ?`).run(paymentId, x[key]);
    }
  }
  return { bills, milestones };
}

// Undo: what Save did, taken back. Anything since built on it (a payment on a bill) stops it, and says so.
const UNDO = {
  contract: async (row) => {
    const used = await db.prepare(`SELECT (SELECT count(*) FROM project_bills WHERE contract_id = ?) + (SELECT count(*) FROM project_payments WHERE contract_id = ?)
      + (SELECT count(*) FROM project_milestones WHERE contract_id = ?) AS n`).get(row.saved_id, row.saved_id, row.saved_id);
    if (Number(used.n)) throw bad('This contract already has bills, payments or milestones. Undo those first, or correct the contract instead.');
    if (row.data.replaces) await db.prepare('UPDATE project_contracts SET replaced_by = NULL WHERE id = ? AND replaced_by = ?').run(row.data.replaces.id, row.saved_id);
    await db.prepare('DELETE FROM project_contracts WHERE id = ?').run(row.saved_id);
  },
  milestones: async (row) => {
    const ids = row.before?.ids || [];
    if (!ids.length) return;
    const marks = ids.map(() => '?').join(', ');
    const used = await db.prepare(`SELECT (SELECT count(*) FROM project_bill_parts WHERE milestone_id IN (${marks})) + (SELECT count(*) FROM project_payment_milestones WHERE milestone_id IN (${marks})) AS n`).get(...ids, ...ids);
    if (Number(used.n)) throw bad('Bills or payments already point at these milestones. Undo those first.');
    await db.prepare(`DELETE FROM project_milestones WHERE id IN (${marks})`).run(...ids);
  },
  bill: async (row) => {
    const used = await db.prepare('SELECT count(*) AS n FROM project_payment_bills WHERE bill_id = ?').get(row.saved_id);
    if (Number(used.n)) throw bad('A payment was said to be for this bill. Undo or change that payment first.');
    await db.prepare('DELETE FROM project_bills WHERE id = ?').run(row.saved_id);
  },
  payment: async (row) => { await db.prepare('DELETE FROM project_payments WHERE id = ?').run(row.saved_id); },
  link: async (row) => {
    await db.prepare('DELETE FROM project_payment_bills WHERE payment_id = ?').run(row.saved_id);
    await db.prepare('DELETE FROM project_payment_milestones WHERE payment_id = ?').run(row.saved_id);
    await insertLinks(row.saved_id, row.before || {});
  },
  progress: async (row) => { await db.prepare('UPDATE project_milestones SET done_pct = ? WHERE id = ?').run(row.before?.done_pct ?? null, row.saved_id); },
  lpo: async (row) => {
    await db.prepare('DELETE FROM project_lpos WHERE id = ?').run(row.saved_id);
  },
  lpo_update: async (row) => {
    for (const x of row.before?.lines || []) await db.prepare('UPDATE project_lpo_lines SET delivered_said = ? WHERE id = ?').run(x.delivered, x.line_id);
    if (row.data.status && row.before?.status) await db.prepare('UPDATE project_lpos SET status = ? WHERE id = ?').run(row.before.status, row.saved_id);
  },
  note: async (row) => { await db.prepare('DELETE FROM project_money_notes WHERE id = ?').run(row.saved_id); },
  correct: async (row) => {
    const spec = FIELDS[row.data.what];
    const { _links: links, ...before } = row.before || {};
    const keys = Object.keys(before);
    if (links) {
      await db.prepare('DELETE FROM project_payment_bills WHERE payment_id = ?').run(row.saved_id);
      await db.prepare('DELETE FROM project_payment_milestones WHERE payment_id = ?').run(row.saved_id);
      await insertLinks(row.saved_id, links);
    }
    if (keys.length) await db.prepare(`UPDATE ${spec.table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => before[k]), row.saved_id);
  },
};

/** Save: what the card says goes into the records, once. */
export async function saveMoneyCard(user, id) {
  const row = await mine(user, id);
  if (!row) return null;
  if (row.status !== 'pending') throw bad('This card was already done.', 409);
  await tx(async () => {
    const done = await APPLY[row.kind]({ ...row.data, card: row.id }, user.id);
    await step(row, 'pending', 'saved', { saved_id: done.id, ...(done.before ? { before: done.before } : {}) });
  });
  return getCard(user, id);
}

export async function cancelMoneyCard(user, id) {
  const row = await mine(user, id);
  if (!row) return null;
  await step(row, 'pending', 'cancelled');
  return getCard(user, id);
}

/** Undo a saved card: the record comes out, or goes back to what it was. */
export async function undoMoneyCard(user, id) {
  const row = await mine(user, id);
  if (!row) return null;
  if (row.status !== 'saved') throw bad('Only a saved card can be undone.', 409);
  await tx(async () => {
    await UNDO[row.kind](row);
    await step(row, 'saved', 'undone');
  });
  return getCard(user, id);
}

// ---------- the chat tools ----------

const PROJECT = { type: 'string', description: 'The project, if there is more than one (e.g. "JVC School"). Leave out when there is one.' };
const CONTRACT = {
  contractor: { type: 'string', description: 'Whose contract: the contractor\'s name as said ("Builder Co").' },
  contract_id: { type: 'integer', description: 'The contract\'s id from project_money, when the contractor has more than one.' },
};
const FILE = { type: 'string', description: 'The name of the file attached in this chat that this comes from (the PDF or photo), exactly as attached. Leave out if none.' };
const MONEY = { type: ['number', 'string'] };
const NOT_SAVED = 'This only shows a card: nothing is saved until the person taps Save. Never say it was saved or recorded.';

const DEFS = {
  read: {
    name: 'project_money',
    description: 'Read a building project\'s money, worked out exactly by the app: each contractor\'s contract, bills (paid, part paid, not paid, and which payment paid what), ' +
      'payments (and what each was for: said by a person, matched by amounts, or Reem\'s oldest-first guess), retention held, advance left to take back, milestones ' +
      '(certified and paid), LPOs, notes and everything that does not add up. Use it for ANY question about what was paid, what is owed, what is left, which payment ' +
      'was for what, or what is wrong, and before recording anything, to see what is already there. Repeat its figures; never add up or work out money yourself.',
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT,
        contractor: { type: 'string', description: 'Only this contractor, if asked about one.' },
        what: { type: 'string', enum: ['all', 'summary', 'bills', 'payments', 'milestones', 'lpos', 'notes'], description: 'Default all.' },
      },
    },
  },
  contract: {
    name: 'money_contract',
    description: 'Get a contractor\'s contract ready on a card, from the contract file attached in this chat or from what was said: contractor, value WITHOUT VAT, VAT %, retention %, ' +
      'advance %, payment terms in a sentence or two (when payments are due, how retention is released, the delay penalty), reference and signing date. ' +
      'Read the BOQ for the value when the contract points to it. If a second contract for the same contractor turns up with different terms, record it and ask the person which one ' +
      `applies; when they say, use replaces_contract_id (or money_correct). ${NOT_SAVED}`,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, contractor: { type: 'string' }, title: { type: 'string', description: 'What it is for, short: "Structure works".' },
        reference: { type: 'string' }, value: { ...MONEY, description: 'Contract value without VAT.' }, vat_pct: MONEY, retention_pct: MONEY, advance_pct: MONEY,
        terms: { type: 'string' }, signed_on: { type: 'string', description: 'YYYY-MM-DD.' }, file: FILE,
        replaces_contract_id: { type: 'integer', description: 'Only when the person said this contract applies instead of an earlier one.' },
      },
      required: ['contractor', 'value'],
    },
  },
  milestones: {
    name: 'money_milestones',
    description: 'Add milestones to a contract on a card: the stages of the work and what each is worth WITHOUT VAT (from the BOQ sections, the payment schedule, or as said), ' +
      'each with sub-milestones if it has parts. To add sub-milestones under one already there, pass under. They are added to what is there, never replacing it. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, ...CONTRACT,
        under: { type: 'string', description: 'The existing main milestone (title or id) the items go under as sub-milestones.' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' }, amount: MONEY, target_date: { type: 'string' }, notes: { type: 'string' },
              subs: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, amount: MONEY, target_date: { type: 'string' } }, required: ['title'] } },
            },
            required: ['title'],
          },
        },
      },
      required: ['items'],
    },
  },
  bill: {
    name: 'money_bill',
    description: 'Get a contractor\'s bill (tax invoice, payment application, IPC, advance invoice) ready on a card, read from the file attached in this chat. Copy the figures exactly as printed. ' +
      'kind: advance (the advance invoice: record its FULL advance + VAT as total, never the net after "previously received"), progress (work done), supplementary (corrects an ' +
      'earlier bill: pass corrects), retention (retention given back), other (fees passed on, e.g. authority charges). For progress: basis to_date when the bill shows the work ' +
      'done UP TO DATE with "less previous certified", this_bill when it shows only this bill\'s work. total = the amount due on the bill, VAT in. words_total = the amount ' +
      'written in words, as a number. parts = this bill\'s work by milestone when the bill or its BOQ pages show it (to_date when they show amounts to date). ' +
      'The card checks the bill\'s own sums and its number; say what it found in one line. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, ...CONTRACT, number: { type: 'string', description: 'The invoice number exactly as printed (also if hand-corrected: say so in notes).' },
        certificate: { type: 'string', description: 'The payment certificate or application it is for, e.g. "IPC 10", "PA 4".' },
        bill_date: { type: 'string', description: 'YYYY-MM-DD.' }, kind: { type: 'string', enum: KINDS }, basis: { type: 'string', enum: ['to_date', 'this_bill'] },
        work: MONEY, retention: MONEY, advance_back: MONEY, prev_certified: MONEY, taxable: { ...MONEY, description: 'The amount before VAT that the bill charges.' },
        vat: MONEY, total: MONEY, words_total: MONEY, corrects: { type: 'string', description: 'For a supplementary bill: the number of the bill it corrects.' },
        parts: { type: 'array', items: { type: 'object', properties: { milestone: { type: 'string' }, amount: MONEY, to_date: MONEY }, required: ['milestone'] } },
        notes: { type: 'string' }, file: FILE,
      },
      required: ['total'],
    },
  },
  payment: {
    name: 'money_payment',
    description: 'Get a payment to a contractor ready on a card, from a bank receipt, a cheque or what was said: the date, the amount as paid (VAT in), the bank reference. ' +
      'If the person or the receipt says what it was for, pass bills (by number, with the amount for each when split) and/or milestones. If nobody says, leave them out: ' +
      'the app matches it to the bills by the amounts and shows its match, to be put right later with money_link. A payment for two bills, or part of one, is normal. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, ...CONTRACT, paid_on: { type: 'string', description: 'YYYY-MM-DD.' }, amount: MONEY,
        method: { type: 'string', description: 'Bank transfer, cheque, cash.' }, reference: { type: 'string', description: 'Bank or cheque reference.' },
        bills: { type: 'array', items: { type: 'object', properties: { bill: { type: 'string', description: 'Bill number, or #id when a number is used twice.' }, amount: MONEY }, required: ['bill'] } },
        milestones: { type: 'array', items: { type: 'object', properties: { milestone: { type: 'string' }, amount: MONEY }, required: ['milestone'] } },
        notes: { type: 'string' }, file: FILE,
      },
      required: ['paid_on', 'amount'],
    },
  },
  link: {
    name: 'money_link',
    description: 'Say what a payment already recorded was for: "that 250k was for SCH/11", "the 900k was half for milestone 3, half for 4". It replaces anything said about that ' +
      'payment before. Find the payment id with project_money. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, ...CONTRACT, payment_id: { type: 'integer' }, paid_on: { type: 'string' }, amount: MONEY,
        bills: { type: 'array', items: { type: 'object', properties: { bill: { type: 'string' }, amount: MONEY }, required: ['bill'] } },
        milestones: { type: 'array', items: { type: 'object', properties: { milestone: { type: 'string' }, amount: MONEY }, required: ['milestone'] } },
      },
    },
  },
  progress: {
    name: 'money_progress',
    description: 'Say how far a contract milestone is, as a person said it ("raft slab 100%", "retaining wall 80%"). Without this it is worked out from the bills. ' + NOT_SAVED,
    input_schema: { type: 'object', properties: { project: PROJECT, ...CONTRACT, milestone: { type: 'string' }, done_pct: { type: 'number' } }, required: ['milestone', 'done_pct'] },
  },
  lpo: {
    name: 'money_lpo',
    description: 'Get an LPO (local purchase order) ready on a card: supplier, number, date, delivery date, and each line with item, quantity, unit and rate. ' +
      'Deliveries the store records in Projects are matched to it by supplier and item. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, number: { type: 'string' }, supplier: { type: 'string' }, lpo_date: { type: 'string' }, due_date: { type: 'string' },
        lines: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, quantity: MONEY, unit: { type: 'string' }, rate: MONEY }, required: ['item', 'quantity'] } },
        notes: { type: 'string' }, file: FILE,
      },
      required: ['lines'],
    },
  },
  lpo_update: {
    name: 'money_lpo_update',
    description: 'Update an LPO on a card: what has come against it so far, per item (to date), or that it is closed (no more coming) or cancelled. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        project: PROJECT, lpo: { type: 'string', description: 'The LPO number, or #id.' },
        delivered: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, delivered_to_date: MONEY }, required: ['item', 'delivered_to_date'] } },
        status: { type: 'string', enum: ['open', 'closed', 'cancelled'] },
      },
      required: ['lpo'],
    },
  },
  note: {
    name: 'money_note',
    description: 'Keep a note about a project\'s money that is not a bill or a payment: a promise, an agreed change, a dispute, a reason ("agreed to hold 50k until the slab test passes"). ' + NOT_SAVED,
    input_schema: { type: 'object', properties: { project: PROJECT, ...CONTRACT, note: { type: 'string' } }, required: ['note'] },
  },
  correct: {
    name: 'money_correct',
    description: 'Put a saved contract, bill, payment, milestone or LPO right: change a field or two (an amount misread, a date, a number), attach its file later (a receipt sent now), ' +
      'or mark a contract replaced by the one that applies (changes.replaced_by = the other contract id). Find the id with project_money. ' + NOT_SAVED,
    input_schema: {
      type: 'object',
      properties: {
        what: { type: 'string', enum: Object.keys(FIELDS) }, id: { type: 'integer' },
        changes: { type: 'object', description: 'Field: new value, e.g. { "amount": 250000 } or { "paid_on": "2026-11-23" }.' }, file: FILE,
      },
      required: ['what', 'id'],
    },
  },
};

const READY = 'NOT saved yet - tell them in one short line to check the card and tap Save';
const said = (checks) => (checks?.length ? ` The card says: ${checks.join(' ')}` : '');

/** The project money tools, only for those who see project money. ctx: { conversationId, agentId, onCard }. */
export async function moneyKit(user, ctx = {}) {
  if (!(await canSeeMoney(user))) return { definitions: [], status: () => '', run: async (b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Not available.', is_error: true }) };
  const opts = { conversationId: ctx.conversationId, agentId: ctx.agentId };
  const shown = (c) => { ctx.onCard?.(c); return c; };
  const handlers = {
    project_money: async (input) => {
      const p = await pickProject(user, input.project, ctx.agentId);
      return bookText(await projectBook(user, p.id), { contractor: line(input.contractor, 120) || null, what: input.what || 'all' });
    },
    money_contract: async (input) => {
      const c = shown(await proposeContract(user, input, opts));
      return `Card #${c.id}: contract ${c.data.contractor} ${aed(c.data.value)} + VAT ${c.data.vat_pct}%, retention ${c.data.retention_pct}%, advance ${c.data.advance_pct}%. ${READY}.${said(c.data.checks)}`;
    },
    money_milestones: async (input) => {
      const c = shown(await proposeMilestones(user, input, opts));
      return `Card #${c.id}: ${c.data.items.length} milestone(s) for ${c.data.contractor}${c.data.under ? ` under "${c.data.under.title}"` : ''}. ${READY}.`;
    },
    money_bill: async (input) => {
      const c = shown(await proposeBill(user, input, opts));
      return `Card #${c.id}: bill ${c.data.number || '(no number)'} ${c.data.bill_date || ''} ${c.data.kind}, total ${aed(c.data.total)}. ${READY}.` +
        (c.data.checks.length ? ` What does not add up on it: ${c.data.checks.join(' ')}` : ' Its own sums add up.');
    },
    money_payment: async (input) => {
      const c = shown(await proposePayment(user, input, opts));
      const d = c.data;
      const to = [...d.bills.map((x) => `${aed(x.amount)} to ${x.number}`), ...d.milestones.map((x) => `${aed(x.amount)} to "${x.title}"`)];
      const m = d.match.map((x) => `${aed(x.amount)} to ${x.number} (${x.how === 'matched' ? 'amounts add up' : 'oldest open bill, a guess'})`);
      return `Card #${c.id}: payment ${aed(d.amount)} to ${d.contractor} on ${d.paid_on}. ` +
        (to.length ? `For: ${to.join('; ')}.` : m.length ? `Nobody said what for; Reem would match it: ${m.join('; ')}.` : 'It is ahead of every bill recorded.') + ` ${READY}.${said(d.checks)}`;
    },
    money_link: async (input) => {
      const c = shown(await proposeLink(user, input, opts));
      return `Card #${c.id}: payment ${aed(c.data.amount)} of ${c.data.paid_on} → ${[...c.data.bills.map((x) => `${aed(x.amount)} ${x.number}`), ...c.data.milestones.map((x) => `${aed(x.amount)} "${x.title}"`)].join('; ')}. ${READY}.`;
    },
    money_progress: async (input) => {
      const c = shown(await proposeProgress(user, input, opts));
      return `Card #${c.id}: "${c.data.title}" ${c.data.done_pct}%${c.data.was !== null ? ` (was ${c.data.was}%)` : ''}. ${READY}.`;
    },
    money_lpo: async (input) => {
      const c = shown(await proposeLpo(user, input, opts));
      return `Card #${c.id}: LPO ${c.data.number || ''} ${c.data.supplier}, ${c.data.lines.length} line(s)${c.data.value ? `, ${aed(c.data.value)}` : ''}. ${READY}.${said(c.data.checks)}`;
    },
    money_lpo_update: async (input) => {
      const c = shown(await proposeLpoUpdate(user, input, opts));
      return `Card #${c.id}: LPO ${c.data.number}${c.data.delivered.map((x) => `, ${x.item} ${x.delivered}/${x.quantity}`).join('')}${c.data.status ? `, ${c.data.status}` : ''}. ${READY}.`;
    },
    money_note: async (input) => { const c = shown(await proposeNote(user, input, opts)); return `Card #${c.id}: note. ${READY}.`; },
    money_correct: async (input) => {
      const c = shown(await proposeCorrect(user, input, opts));
      return `Card #${c.id}: ${c.data.what} ${c.data.label}: ${Object.keys(c.data.changes).map((k) => `${k} ${c.data.was[k] ?? '—'} → ${c.data.changes[k] ?? '—'}`).join(', ')}. ${READY}.`;
    },
  };
  return {
    definitions: Object.values(DEFS),
    status: (name) => (name === 'project_money' ? 'Working out the project money…' : 'Getting the card ready…'),
    run: async (block) => {
      try {
        const fn = handlers[block.name];
        if (!fn) throw new Error(`Unknown tool ${block.name}`);
        // A project's own chat works on that project only, whatever name the model passes.
        const page = ctx.conversationId ? await moneyPage(user, ctx.conversationId) : null;
        return { type: 'tool_result', tool_use_id: block.id, content: await fn(page ? { ...(block.input || {}), project: page.name } : (block.input || {})) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}

/** Said in the system prompt of someone who sees project money, so a bill or a receipt in chat is recorded, never added up by the model. */
export const MONEY_RULE = 'Project money: when someone sends or mentions a contractor\'s contract, BOQ, bill, invoice, payment application, a bank receipt or payment to a contractor, ' +
  'a milestone or an LPO for a building project, get it ready on a card with the money_ tools (project_money first to see what is there). Read each figure off the file exactly. ' +
  'For any question about what was paid, owed or left, or which payment was for what, use project_money and repeat its figures: never add up money yourself.';

/** Is this chat about project money: the money page's own chat, or a building project's own agent? */
export async function moneyHere(user, conversationId, agentId) {
  const ps = await moneyProjects(user);
  if (!ps.length) return false;
  if (agentId && ps.some((p) => p.agent_id === agentId)) return true;
  return !!(await db.prepare('SELECT 1 FROM project_money_chats WHERE user_id = ? AND conversation_id = ?').get(user.id, Number(conversationId) || 0));
}

/**
 * A new project, from the Projects page: only a name. Anyone who sees project money may start one;
 * it gets the agent the other projects use (the Project Director), so it answers the same way.
 */
export async function newMoneyProject(user, name) {
  if (!(await canSeeMoney(user))) return null;
  const n = line(name, 120);
  if (!n) throw bad('Give the project a name.');
  if (await db.prepare('SELECT 1 FROM projects WHERE lower(name) = lower(?)').get(n)) throw bad(`There is already a project called "${n}".`);
  const agent = await db.prepare(`SELECT agent_id FROM projects WHERE agent_id IS NOT NULL GROUP BY agent_id ORDER BY count(*) DESC, max(id) DESC LIMIT 1`).get();
  const { id } = await db.prepare('INSERT INTO projects (name, agent_id, created_by) VALUES (?, ?, ?) RETURNING id').run(n, agent?.agent_id || null, user.id);
  return { id, name: n };
}

/** The page's own chat: one per person and project, made the first time. */
export async function moneyChat(user, projectId) {
  const p = (await moneyProjects(user)).find((x) => x.id === Number(projectId));
  if (!p) return null;
  const had = await db.prepare(`SELECT c.conversation_id FROM project_money_chats c JOIN conversations v ON v.id = c.conversation_id
    WHERE c.user_id = ? AND c.project_id = ? AND v.user_id = ?`).get(user.id, p.id, user.id);
  if (had) return { conversationId: had.conversation_id, agentId: p.agent_id };
  const { id } = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(user.id, `${p.name} · money`.slice(0, 60));
  await db.prepare(`INSERT INTO project_money_chats (user_id, project_id, conversation_id) VALUES (?, ?, ?)
    ON CONFLICT (user_id, project_id) DO UPDATE SET conversation_id = EXCLUDED.conversation_id`).run(user.id, p.id, id);
  return { conversationId: id, agentId: p.agent_id };
}

/** For chat.js: a chat opened on a project's money page knows which project it is about. */
/**
 * A project's files, newest first, for the page's side panel: every file behind a record (anyone's,
 * like the records themselves), then what this person sent in their own chat on the page and is not
 * a record yet. Each file once, with what it is.
 */
export async function projectFiles(user, projectId) {
  const project = (await moneyProjects(user)).find((p) => p.id === Number(projectId));
  if (!project) return null;
  const rows = await db.prepare(`
    SELECT d.id, d.name, d.mime, d.created_at, f.what, f.ref FROM (
      SELECT doc_id, 'Contract' AS what, contractor AS ref, 1 AS rank FROM project_contracts WHERE project_id = ? AND doc_id IS NOT NULL
      UNION ALL SELECT b.doc_id, 'Bill', b.number, 2 FROM project_bills b JOIN project_contracts c ON c.id = b.contract_id WHERE c.project_id = ? AND b.doc_id IS NOT NULL
      UNION ALL SELECT p.doc_id, 'Receipt', p.paid_on, 3 FROM project_payments p JOIN project_contracts c ON c.id = p.contract_id WHERE c.project_id = ? AND p.doc_id IS NOT NULL
      UNION ALL SELECT doc_id, 'LPO', number, 4 FROM project_lpos WHERE project_id = ? AND doc_id IS NOT NULL
      UNION ALL SELECT d.id, 'Sent in chat', NULL, 5 FROM documents d JOIN project_money_chats m ON m.conversation_id = d.conversation_id AND m.user_id = d.user_id
        WHERE m.project_id = ? AND m.user_id = ?
    ) f JOIN documents d ON d.id = f.doc_id AND d.path IS NOT NULL
    ORDER BY f.rank, d.created_at DESC, d.id DESC`).all(project.id, project.id, project.id, project.id, project.id, user.id);
  const seen = new Set();
  const files = rows.filter((r) => !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({ id: r.id, name: r.name, mime: r.mime, what: r.what, ref: r.ref || '', at: r.created_at }));
  files.sort((a, b) => b.at - a.at || b.id - a.id);
  return { files };
}

/** The project whose own chat this is (its page under Projects), for someone who sees project money; else null. */
export async function moneyPage(user, conversationId) {
  const row = await db.prepare(`SELECT p.id, p.name FROM project_money_chats c JOIN projects p ON p.id = c.project_id
    WHERE c.user_id = ? AND c.conversation_id = ?`).get(user.id, Number(conversationId) || 0);
  return row && (await canSeeMoney(user)) ? row : null;
}

export async function moneyChatBrief(user, conversationId) {
  const row = await db.prepare(`SELECT p.id, p.name FROM project_money_chats c JOIN projects p ON p.id = c.project_id
    WHERE c.user_id = ? AND c.conversation_id = ?`).get(user.id, Number(conversationId) || 0);
  if (!row || !(await canSeeMoney(user))) return null;
  // The project's own notes are its memory here, in place of the person's memory and other chats,
  // which this chat does not see: everyone on the project works from the same notes.
  const notes = await db.prepare(`SELECT n.body, n.created_at, u.name AS by_name FROM project_money_notes n LEFT JOIN users u ON u.id = n.created_by
    WHERE n.project_id = ? ORDER BY n.id DESC LIMIT 20`).all(row.id);
  // The page is this chat and nothing else: a small side panel holds the totals and the files, and any
  // picture of the money (milestones, payments, a trend) is drawn here in the chat, the way it is asked for.
  return `<project_money_page>\nThis chat is the page of ${row.name}: there is no fixed layout, only this chat and a small side panel with the totals and the files. ` +
    `${user.name} records by saying it or sending the file; you get each one ready on a card (money_ tools) and the totals update when they tap Save. ` +
    `When asked to show something (milestones, payments, what is left, a trend), draw it here as a dashboard block in the style asked for, ` +
    `with the figures exactly as project_money gives them. Pass project "${row.name}". Answer money questions from project_money.\n` +
    `This project is kept apart: this chat does not see ${user.name}'s memory or their other chats, and nothing said here is added to them. ` +
    `Work only from this project's records, its notes and the files sent here. Anything to remember for the project (an agreement, a rule, a decision) ` +
    `goes in a project note (money_note); never write a running total or a balance in a note, since project_money works those out fresh.\n` +
    (notes.length ? `Project notes, newest first:\n${notes.map((n) => `- ${dubaiDate(Number(n.created_at) * 1000)} ${n.by_name || ''}: ${n.body}`).join('\n')}\n` : 'No project notes yet.\n') +
    `</project_money_page>`;
}

// ---------- the morning check ----------

/** Morning check settings for this person: off until they switch it on. */
export async function getWatch(user) {
  const w = await db.prepare('SELECT on_ FROM project_money_watch WHERE user_id = ?').get(user.id);
  return { on: !!w?.on_ };
}

export async function setWatch(user, on) {
  await db.prepare(`INSERT INTO project_money_watch (user_id, on_) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET on_ = EXCLUDED.on_`).run(user.id, !!on);
  return getWatch(user);
}

/**
 * Once a Dubai morning, from 8 am: each person who switched it on gets one push when something new
 * does not add up on a project's money (a bill not paid, a number used twice, an LPO late). Nothing new:
 * no push. Plain code: no AI is paid for. Only to them, never to a contractor.
 */
export async function morningCheck(push = sendPush, at = Date.now()) {
  if (dubaiHour(at) < WATCH_HOUR || dubaiHour(at) >= 12) return 0;
  const today = dubaiDate(at);
  const due = await db.prepare(`SELECT w.user_id, w.told, u.id, u.name, u.role, u.external FROM project_money_watch w JOIN users u ON u.id = w.user_id
    WHERE w.on_ AND w.sent_on IS DISTINCT FROM ?`).all(today);
  let sent = 0;
  for (const w of due) {
    const { changes } = await db.prepare('UPDATE project_money_watch SET sent_on = ? WHERE user_id = ? AND sent_on IS DISTINCT FROM ?').run(today, w.user_id, today);
    if (!changes) continue;
    const user = { id: w.id, name: w.name, role: w.role, external: w.external };
    const found = [];
    for (const p of await moneyProjects(user)) {
      const book = await projectBook(user, p.id);
      for (const x of book.warnings) found.push({ ...x, project: p });
    }
    const told = new Set(Array.isArray(w.told) ? w.told : []);
    const fresh = found.filter((x) => !told.has(`${x.project.id}:${x.key}`));
    await db.prepare('UPDATE project_money_watch SET told = ?::jsonb WHERE user_id = ?').run(JSON.stringify(found.map((x) => `${x.project.id}:${x.key}`)), w.user_id);
    if (!fresh.length) continue;
    const first = fresh.sort((a, b) => (a.level === 'red' ? 0 : 1) - (b.level === 'red' ? 0 : 1))[0];
    await push([w.user_id], {
      title: `${first.project.name}: ${fresh.length} new thing${fresh.length === 1 ? '' : 's'} to look at`,
      body: fresh.slice(0, 2).map((x) => x.text).join(' · ').slice(0, 300),
      url: `/?projectmoney=${first.project.id}`, tag: `project-money-${w.user_id}`,
    }).catch(() => {});
    sent++;
  }
  return sent;
}

export function startProjectMoney() {
  const tick = () => morningCheck().catch((e) => console.error('[project money]', e.message));
  setInterval(tick, 10 * 60_000).unref();
  tick();
}

// ---------- routes (behind needsModule('project_money') in index.js) ----------

export const projectMoneyRoutes = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const send = (res, row) => (row ? res.json(row) : res.status(404).json({ error: 'Not found' }));

projectMoneyRoutes.get('/projects', wrap(async (req, res) => {
  const out = [];
  for (const p of await moneyProjects(req.user)) {
    const b = await projectBook(req.user, p.id);
    out.push({ id: p.id, name: p.name, contracts: b.contracts.length, totals: b.totals, warnings: b.warnings.length });
  }
  res.json(out);
}));
projectMoneyRoutes.post('/projects', wrap(async (req, res) => send(res, await newMoneyProject(req.user, req.body?.name))));
projectMoneyRoutes.get('/projects/:id', wrap(async (req, res) => send(res, await projectBook(req.user, req.params.id))));
projectMoneyRoutes.post('/projects/:id/chat', wrap(async (req, res) => send(res, await moneyChat(req.user, req.params.id))));
projectMoneyRoutes.get('/cards', wrap(async (req, res) => res.json(await chatMoneyCards(req.user, req.query.conversation))));
projectMoneyRoutes.post('/cards/:id/save', wrap(async (req, res) => send(res, await saveMoneyCard(req.user, req.params.id))));
projectMoneyRoutes.post('/cards/:id/cancel', wrap(async (req, res) => send(res, await cancelMoneyCard(req.user, req.params.id))));
projectMoneyRoutes.post('/cards/:id/undo', wrap(async (req, res) => send(res, await undoMoneyCard(req.user, req.params.id))));
projectMoneyRoutes.get('/watch', wrap(async (req, res) => res.json(await getWatch(req.user))));
projectMoneyRoutes.put('/watch', wrap(async (req, res) => res.json(await setWatch(req.user, !!req.body?.on))));

projectMoneyRoutes.get('/projects/:id/files', wrap(async (req, res) => send(res, await projectFiles(req.user, req.params.id))));

// A record's file (the contract, the bill, the receipt), for anyone who sees project money, whoever sent it;
// or a file this person sent in their own chat on a project's page.
projectMoneyRoutes.get('/files/:doc', wrap(async (req, res) => {
  const id = Number(req.params.doc) || 0;
  const used = await db.prepare(`SELECT 1 FROM project_contracts WHERE doc_id = ? UNION ALL SELECT 1 FROM project_bills WHERE doc_id = ?
    UNION ALL SELECT 1 FROM project_payments WHERE doc_id = ? UNION ALL SELECT 1 FROM project_lpos WHERE doc_id = ?
    UNION ALL SELECT 1 FROM documents d JOIN project_money_chats c ON c.conversation_id = d.conversation_id AND c.user_id = d.user_id
      WHERE d.id = ? AND d.user_id = ? LIMIT 1`).get(id, id, id, id, id, req.user.id);
  const doc = used && await db.prepare('SELECT name, mime, path FROM documents WHERE id = ? AND path IS NOT NULL').get(id);
  if (!doc) return res.status(404).json({ error: 'Not found' });
  res.set('Cache-Control', 'private, max-age=3600').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.name)}`).type(doc.mime || 'application/octet-stream').sendFile(doc.path);
}));
