// A project's page, laid out by talking: each person's own board of panels.
//
// Francis did not want a fixed page: "if I want to show milestones a different way, payments a
// different way, my own way". So the left side of a project's page is a board of panels, and the
// chat beside it changes the board: "milestones as a timeline", "payments by month as a line",
// "warnings at the top", "remove the LPO box". A panel keeps what to show and how, never the
// numbers: every time the page opens they are worked out again from the records (projectMoney.js),
// so a payment saved today is on every panel, and no number on the board comes from the model.
//
// Each person has their own board (the boss's, Francis's, Tauqeer's), starting from the page as
// it was built: the totals, what does not add up, the contracts, LPOs and notes. Every change can
// be undone, and "put it back how it was" starts again from that.
//
// The drawing is the chat's own dashboard (dashboardCore.js / Dashboard.jsx): the same boxes,
// bars, rings, lines, gauges and timelines, so a panel looks like the dashboards in chat.

import { Router } from 'express';
import { db } from './db.js';
import { projectBook, moneyProjects, canSeeMoney } from './projectMoney.js';
import { aed, r2 } from './projectMoneyMath.js';
import { normalize } from './dashboardCore.js';

const MAX_PANELS = 30;
const MAX_HISTORY = 20;

// The page as it was built: what everyone starts from, and "put it back" goes back to.
const BUILTINS = {
  totals: 'Totals',
  warnings: 'What does not add up',
  contracts: 'Contracts, with their bills, payments and milestones',
  lpos: 'LPOs',
  notes: 'Notes',
};
export const DEFAULT_BOARD = Object.keys(BUILTINS).map((k) => ({ id: k, view: 'builtin', source: k, size: 'full' }));

// What a panel can show, and the numbers each thing has.
export const SOURCES = {
  contractors: { about: 'one item per contractor', metrics: ['open', 'paid', 'billed', 'retention_held', 'advance_left', 'work_to_date', 'work_pct', 'value', 'left_to_bill'], metric: 'open' },
  bills: { about: 'one item per bill', metrics: ['total', 'paid', 'open'], metric: 'total' },
  payments: { about: 'one item per payment', metrics: ['amount'], metric: 'amount' },
  payments_by_month: { about: 'payments added up per month', metrics: ['amount'], metric: 'amount' },
  bills_by_month: { about: 'bills added up per month', metrics: ['total', 'paid', 'open'], metric: 'total' },
  milestones: { about: 'one item per milestone (subs too with subs: true)', metrics: ['certified', 'paid', 'amount', 'done_pct', 'unpaid'], metric: 'certified' },
  lpo_lines: { about: 'one item per LPO line', metrics: ['delivered', 'left', 'quantity'], metric: 'delivered' },
  warnings: { about: 'what does not add up', metrics: [], metric: null },
  totals: { about: 'the project\'s headline numbers', metrics: ['value', 'billed', 'paid', 'open', 'retention_held', 'advance_left'], metric: null },
};
export const VIEWS = ['tiles', 'bar', 'donut', 'line', 'gauge', 'timeline', 'table', 'list', 'note'];
const SIZES = ['full', 'half'];
const COLORS = ['green', 'yellow', 'orange', 'red', 'pink', 'blue', 'purple', 'grey'];
const METRIC_LABEL = {
  open: 'Still to pay', paid: 'Paid', billed: 'Billed', retention_held: 'Retention held', advance_left: 'Advance left', work_to_date: 'Work to date',
  work_pct: 'Work done %', value: 'Contract value', left_to_bill: 'Left to bill', total: 'Total', amount: 'Amount', certified: 'Certified',
  done_pct: 'Done %', unpaid: 'Certified, not paid', delivered: 'Delivered', left: 'Left to deliver', quantity: 'Ordered',
};
const PCT = new Set(['work_pct', 'done_pct']);
const NOT_MONEY = new Set(['work_pct', 'done_pct', 'delivered', 'left', 'quantity']);
const STATE_COLOR = { paid: 'green', paid_guess: 'yellow', part: 'orange', unpaid: 'red' };

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const month = (d) => (d ? String(d).slice(0, 7) : null);
const fmt = (metric, v) => (PCT.has(metric) ? `${r2(v)}%` : NOT_MONEY.has(metric) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 }) : aed(v));

// ---------- a panel, read from what was said ----------

/** A panel as the agent described it, cut to what can be drawn; an error names what is wrong. */
export function cleanPanel(raw, id) {
  if (!raw || typeof raw !== 'object') throw bad('A panel needs a view and what it shows.');
  const view = text(raw.view, 20).toLowerCase();
  if (!VIEWS.includes(view)) throw bad(`View "${raw.view}" is not one of: ${VIEWS.join(', ')}.`);
  const p = { id, view, title: text(raw.title, 100) || null, size: SIZES.includes(raw.size) ? raw.size : (['bar', 'timeline', 'table', 'list'].includes(view) ? 'full' : 'half') };
  if (view === 'note') {
    p.text = text(raw.text, 1200);
    if (!p.text) throw bad('A note panel needs its text.');
    return p;
  }
  const source = text(raw.source, 30).toLowerCase();
  const s = SOURCES[source];
  if (!s) throw bad(`"${raw.source}" is not something a panel can show. It can show: ${Object.keys(SOURCES).join(', ')}.`);
  p.source = source;
  if (s.metrics.length) {
    const metric = text(raw.metric, 30).toLowerCase() || s.metric;
    if (!s.metrics.includes(metric)) throw bad(`${source} can show: ${s.metrics.join(', ')}; not "${raw.metric}".`);
    p.metric = metric;
  }
  const f = raw.filter && typeof raw.filter === 'object' ? raw.filter : {};
  const filter = {};
  if (text(f.contractor, 120)) filter.contractor = text(f.contractor, 120);
  for (const k of ['from', 'to']) if (/^\d{4}-\d{2}(-\d{2})?$/.test(text(f[k], 10))) filter[k] = text(f[k], 10);
  if (['paid', 'part', 'unpaid', 'open', 'late'].includes(text(f.status, 10))) filter.status = text(f.status, 10);
  if (f.subs === true) filter.subs = true;
  if (Number(f.top) > 0) filter.top = Math.min(50, Math.floor(Number(f.top)));
  if (Object.keys(filter).length) p.filter = filter;
  if (COLORS.includes(raw.color)) p.color = raw.color;
  return p;
}

// ---------- a panel, filled in from the records ----------

const live = (book) => book.contracts.filter((b) => !b.contract.replaced_by);
function contractsOf(book, filter) {
  const all = live(book);
  if (!filter?.contractor) return all;
  const want = filter.contractor.toLowerCase();
  return all.filter((b) => b.contract.contractor.toLowerCase().includes(want) || (b.contract.title || '').toLowerCase().includes(want));
}
const inDates = (d, f) => (!f?.from || (d && d >= f.from)) && (!f?.to || (d && d.slice(0, f.to.length) <= f.to));
const name = (b) => b.contract.contractor;

/** The rows a panel shows: { label, value, max?, date?, color?, cells } from the records, never from the model. */
export function rowsOf(panel, book) {
  const f = panel.filter || {};
  const m = panel.metric;
  const many = contractsOf(book, f).length > 1;
  let rows = [];
  if (panel.source === 'contractors') {
    rows = contractsOf(book, f).map((b) => ({ label: name(b), value: b.totals[m] ?? 0, ...(m === 'work_pct' && { max: 100 }),
      cells: [name(b), aed(b.totals.value), aed(b.totals.billed), aed(b.totals.paid), aed(b.totals.open), aed(b.totals.retention_held)] }));
  } else if (panel.source === 'bills' || panel.source === 'bills_by_month') {
    let bills = contractsOf(book, f).flatMap((b) => b.bills.map((x) => ({ ...x, who: name(b) })));
    bills = bills.filter((x) => inDates(x.bill_date, f) && (!f.status || (f.status === 'paid' ? x.status === 'paid' : f.status === 'unpaid' ? x.status === 'unpaid' : f.status === 'part' ? x.status === 'part' : f.status === 'open' ? x.status !== 'paid' : true)));
    bills.sort((a, b) => String(a.bill_date || '').localeCompare(String(b.bill_date || '')) || a.id - b.id);
    if (panel.source === 'bills') {
      rows = bills.map((x) => ({ label: `${x.number || 'No number'}${many ? ` · ${x.who}` : ''}`, value: Number(x[m]) || 0, date: x.bill_date, color: STATE_COLOR[x.status],
        note: x.status === 'paid' ? 'paid' : x.status === 'unpaid' ? 'not paid' : `${aed(x.open)} open`,
        cells: [x.number || '—', x.bill_date || '—', many ? x.who : null, aed(x.total), aed(x.paid), aed(x.open), x.status.replace('_', ' ')].filter((c) => c !== null) }));
    } else rows = byMonth(bills, (x) => x.bill_date, (x) => Number(x[m]) || 0);
  } else if (panel.source === 'payments' || panel.source === 'payments_by_month') {
    let pays = contractsOf(book, f).flatMap((b) => b.payments.map((x) => ({ ...x, who: name(b) }))).filter((x) => inDates(x.paid_on, f));
    pays.sort((a, b) => String(a.paid_on).localeCompare(String(b.paid_on)) || a.id - b.id);
    if (panel.source === 'payments') {
      rows = pays.map((x) => ({ label: `${x.paid_on}${x.reference ? ` · ${x.reference}` : ''}${many ? ` · ${x.who}` : ''}`, value: Number(x.amount), date: x.paid_on,
        dated: `${aed(x.amount)}${x.reference ? ` · ${x.reference}` : ''}${many ? ` · ${x.who}` : ''}`,
        note: x.bills.map((y) => y.number).filter(Boolean).join(', ') || (x.on_account > 0 ? 'ahead of the bills' : ''),
        color: x.bills.some((y) => y.how === 'oldest') ? 'yellow' : undefined,
        cells: [x.paid_on, many ? x.who : null, aed(x.amount), x.reference || '—', x.bills.map((y) => y.number).filter(Boolean).join(', ') || '—', x.doc_id ? 'yes' : 'no'].filter((c) => c !== null) }));
    } else rows = byMonth(pays, (x) => x.paid_on, (x) => Number(x.amount));
  } else if (panel.source === 'milestones') {
    for (const b of contractsOf(book, f)) {
      for (const ms of b.milestones) {
        const list = f.subs && ms.subs?.length ? ms.subs.map((s) => ({ ...s, title: `${ms.title} › ${s.title}` })) : [ms];
        for (const x of list) {
          const unpaid = r2(Math.max(0, x.certified - x.paid));
          const v = m === 'unpaid' ? unpaid : Number(x[m]) || 0;
          const done = x.done_pct ?? 0;
          rows.push({ label: `${x.title}${many ? ` · ${name(b)}` : ''}`, value: v, max: m === 'done_pct' ? 100 : Number(x.amount) || undefined, date: x.target_date || null,
            color: done >= 100 && x.paid >= x.amount - 1 ? 'green' : x.target_date && x.target_date < today() && done < 100 ? 'red' : done > 0 ? 'blue' : 'grey',
            note: `${done}% done · ${fmt('amount', x.paid)} paid`,
            cells: [x.title, many ? name(b) : null, aed(x.amount), aed(x.certified), aed(x.paid), aed(unpaid), `${done}%`, x.target_date || '—'].filter((c) => c !== null) });
        }
      }
    }
    if (f.status === 'late') rows = rows.filter((r) => r.color === 'red');
  } else if (panel.source === 'lpo_lines') {
    for (const l of book.lpos) {
      if (f.contractor && !(l.supplier || '').toLowerCase().includes(f.contractor.toLowerCase())) continue;
      if (f.status === 'open' && !['open', 'partly'].includes(l.state)) continue;
      for (const x of l.lines) {
        rows.push({ label: `LPO ${l.number || l.id} · ${x.item}`, value: Number(x[m]) || 0, max: m === 'delivered' ? Number(x.quantity) : undefined, date: l.due_date,
          color: x.delivered >= x.quantity ? 'green' : l.due_date && l.due_date < today() ? 'red' : x.delivered > 0 ? 'orange' : 'grey',
          cells: [`LPO ${l.number || l.id}`, l.supplier || '—', x.item, `${fmt('quantity', x.quantity)} ${x.unit || ''}`.trim(), fmt('delivered', x.delivered), fmt('left', x.left), l.due_date || '—'] });
      }
    }
  } else if (panel.source === 'warnings') {
    rows = book.warnings.filter((w) => !f.contractor || contractsOf(book, f).some((b) => b.contract.id === w.contract_id))
      .map((w) => ({ label: w.text, value: 1, color: w.level === 'red' ? 'red' : 'orange', cells: [w.level === 'red' ? 'Wrong' : 'Check', w.text] }));
  } else if (panel.source === 'totals') {
    const t = f.contractor ? sumTotals(contractsOf(book, f)) : book.totals;
    rows = ['value', 'billed', 'paid', 'open', 'retention_held', 'advance_left'].filter((k) => !m || k === m)
      .map((k) => ({ label: METRIC_LABEL[k], value: t[k] || 0, metric: k, cells: [METRIC_LABEL[k], aed(t[k] || 0)] }));
  }
  if (f.top) rows = [...rows].sort((a, b) => b.value - a.value).slice(0, f.top);
  if (panel.color) rows = rows.map((r) => ({ ...r, color: panel.source === 'bills' || panel.source === 'milestones' ? r.color || panel.color : panel.color }));
  return rows;
}

function sumTotals(books) {
  const out = {};
  for (const k of ['value', 'billed', 'paid', 'open', 'retention_held', 'advance_left']) out[k] = r2(books.reduce((s, b) => s + (b.totals[k] || 0), 0));
  return out;
}

function byMonth(list, dateOf, valueOf) {
  const sums = new Map();
  for (const x of list) { const k = month(dateOf(x)); if (k) sums.set(k, r2((sums.get(k) || 0) + valueOf(x))); }
  return [...sums.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ label: k, value: v, date: `${k}-01`, cells: [k, aed(v)] }));
}

const today = () => new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 10); // Dubai's date

const HEADS = {
  contractors: ['Contractor', 'Contract', 'Billed', 'Paid', 'Still to pay', 'Retention'],
  bills: (many) => ['Bill', 'Date', ...(many ? ['Contractor'] : []), 'Total', 'Paid', 'Open', 'State'],
  payments: (many) => ['Date', ...(many ? ['Contractor'] : []), 'Amount', 'Reference', 'For bills', 'Receipt'],
  payments_by_month: ['Month', 'Paid'], bills_by_month: ['Month', 'Amount'],
  milestones: (many) => ['Milestone', ...(many ? ['Contractor'] : []), 'Worth', 'Certified', 'Paid', 'Certified, not paid', 'Done', 'Target'],
  lpo_lines: ['LPO', 'Supplier', 'Item', 'Ordered', 'Delivered', 'Left', 'Due'],
  warnings: ['', 'What'], totals: ['', 'AED'],
};

/** A panel ready to draw: a dashboard (as in chat), a table, a list or a note; `empty` says why there is nothing. */
export function resolvePanel(panel, book) {
  const base = { id: panel.id, view: panel.view, size: panel.size || 'full', title: panel.title || null, source: panel.source || null };
  if (panel.view === 'builtin') return { ...base, title: BUILTINS[panel.source] };
  if (panel.view === 'note') return { ...base, text: panel.text };
  const rows = rowsOf(panel, book);
  const what = panel.title || `${METRIC_LABEL[panel.metric] || ''} ${panel.source.replace(/_/g, ' ')}`.trim();
  if (!rows.length) return { ...base, title: what, empty: `Nothing recorded for this yet${panel.filter ? ' (with its filter)' : ''}.` };
  if (panel.view === 'table') {
    const many = contractsOf(book, panel.filter).length > 1;
    const h = HEADS[panel.source];
    return { ...base, title: what, table: { columns: typeof h === 'function' ? h(many) : h, rows: rows.slice(0, 200).map((r) => r.cells) } };
  }
  if (panel.view === 'list') return { ...base, title: what, list: rows.slice(0, 100).map((r) => ({ label: r.label, value: r.metric || panel.metric ? fmt(r.metric || panel.metric, r.value) : null, note: r.note || null, color: r.color || null })) };
  if (panel.view === 'tiles') {
    const tiles = rows.slice(0, 8).map((r) => ({ label: r.label, value: fmt(r.metric || panel.metric, r.value), note: r.note, color: r.color }));
    return { ...base, title: what, dashboard: normalize({ tiles }) };
  }
  const type = panel.view;
  const unit = PCT.has(panel.metric) ? '%' : NOT_MONEY.has(panel.metric) ? '' : 'AED';
  const items = type === 'timeline'
    ? rows.filter((r) => r.date).map((r) => ({ date: r.date, label: r.dated || r.label, note: [r.note, panel.metric && !r.dated ? fmt(panel.metric, r.value) : null].filter(Boolean).join(' · '), color: r.color }))
    : rows.map((r) => ({ label: r.label.slice(0, 60), value: r.value, note: r.note, color: r.color, ...(type === 'gauge' && { max: r.max || (PCT.has(panel.metric) ? 100 : r.value) }) }));
  const dashboard = normalize({ charts: [{ type, title: '', unit, color: panel.color, items: type === 'donut' ? items.filter((i) => i.value > 0).slice(0, 8) : items }] });
  if (!dashboard) return { ...base, title: what, empty: type === 'timeline' ? 'None of these have a date to put on a timeline.' : type === 'line' ? 'A trend line needs at least two points.' : 'Nothing to draw here yet.' };
  return { ...base, title: what, dashboard };
}

// ---------- each person's board ----------

async function boardRow(user, projectId) {
  return db.prepare('SELECT panels, history FROM project_boards WHERE user_id = ? AND project_id = ?').get(user.id, projectId);
}

/** This person's panels for a project: their own, or the page as it was built. */
export async function boardOf(user, projectId) {
  const row = await boardRow(user, projectId);
  return Array.isArray(row?.panels) ? row.panels : DEFAULT_BOARD;
}

async function project(user, said) {
  const all = await moneyProjects(user);
  if (!all.length) throw bad('There is no project in Reem yet.');
  if (said === undefined || said === null || said === '') {
    if (all.length === 1) return all[0];
    throw bad(`Which project: ${all.map((p) => p.name).join(', ')}?`);
  }
  const n = Number(said);
  const hit = all.filter((p) => p.id === n || p.name.toLowerCase() === String(said).toLowerCase());
  const near = hit.length ? hit : all.filter((p) => p.name.toLowerCase().includes(String(said).toLowerCase()));
  if (near.length !== 1) throw bad(near.length ? `"${said}" is more than one project: ${near.map((p) => p.name).join(', ')}.` : `No project "${said}". There is: ${all.map((p) => p.name).join(', ')}.`);
  return near[0];
}

const newId = (panels) => { let i = 1; while (panels.some((p) => p.id === `p${i}`)) i += 1; return `p${i}`; };

/**
 * Changes this person's board, in order: add, update, remove, move, reset, undo. Each call is one
 * step back for undo. Nothing here touches the records; it is only how they are shown.
 */
export async function changeBoard(user, said, ops) {
  if (!(await canSeeMoney(user))) throw bad('Not available.');
  const p = await project(user, said);
  const row = await boardRow(user, p.id);
  const was = Array.isArray(row?.panels) ? row.panels : DEFAULT_BOARD;
  let history = Array.isArray(row?.history) ? row.history : [];
  let panels = was.map((x) => ({ ...x }));
  const done = [];
  const find = (id) => {
    const i = panels.findIndex((x) => x.id === String(id) || (x.title && x.title.toLowerCase() === String(id).toLowerCase()) || (x.view === 'builtin' && BUILTINS[x.source]?.toLowerCase().startsWith(String(id).toLowerCase())));
    if (i < 0) throw bad(`No panel "${id}" on the board. It has: ${panels.map((x) => `${x.id} (${x.title || BUILTINS[x.source] || x.source})`).join(', ')}.`);
    return i;
  };
  for (const op of (Array.isArray(ops) ? ops : []).slice(0, 20)) {
    const kind = text(op?.op, 10);
    if (kind === 'undo') {
      if (!history.length) throw bad('Nothing to undo: this is the board as it started.');
      panels = history[history.length - 1];
      history = history.slice(0, -1);
      done.push('undid the last change');
      await save(user, p.id, panels, history);
      return { project: p, panels, done };
    }
    if (kind === 'reset') { panels = DEFAULT_BOARD.map((x) => ({ ...x })); done.push('put the page back as it was built'); continue; }
    if (kind === 'add') {
      if (panels.length >= MAX_PANELS) throw bad(`A board holds ${MAX_PANELS} panels; remove one first.`);
      const panel = cleanPanel(op.panel, newId(panels));
      const at = op.at === 'top' ? 0 : Number.isInteger(op.at) ? Math.max(0, Math.min(panels.length, op.at)) : panels.length;
      panels.splice(at, 0, panel);
      done.push(`added ${panel.id}${panel.title ? ` "${panel.title}"` : ''}`);
    } else if (kind === 'update') {
      const i = find(op.id);
      if (panels[i].view === 'builtin') {
        // A built-in panel can only change size; to show it another way, add a new panel.
        if (SIZES.includes(op.set?.size)) panels[i] = { ...panels[i], size: op.set.size };
        else throw bad(`"${BUILTINS[panels[i].source]}" is part of the page as built: it can be moved, made half or full width, or removed. To show it another way, add a new panel.`);
      } else {
        const merged = { ...panels[i], ...(op.set || {}), filter: op.set && 'filter' in op.set ? op.set.filter : panels[i].filter };
        panels[i] = cleanPanel(merged, panels[i].id);
      }
      done.push(`changed ${panels[i].id}`);
    } else if (kind === 'remove') {
      const i = find(op.id);
      done.push(`removed ${panels[i].title || BUILTINS[panels[i].source] || panels[i].id}`);
      panels.splice(i, 1);
    } else if (kind === 'move') {
      const i = find(op.id);
      const [x] = panels.splice(i, 1);
      const to = op.to === 'top' ? 0 : op.to === 'bottom' ? panels.length : op.after ? find(op.after) + 1 : op.before ? find(op.before) : Math.max(0, Math.min(panels.length, Number(op.to) || 0));
      panels.splice(to, 0, x);
      done.push(`moved ${x.title || BUILTINS[x.source] || x.id}`);
    } else throw bad(`Unknown change "${op?.op}": add, update, remove, move, reset or undo.`);
  }
  if (!done.length) throw bad('Say what to change on the board.');
  history = [...history, was].slice(-MAX_HISTORY);
  await save(user, p.id, panels, history);
  return { project: p, panels, done };
}

async function save(user, projectId, panels, history) {
  await db.prepare(`INSERT INTO project_boards (user_id, project_id, panels, history, updated_at) VALUES (?, ?, ?::jsonb, ?::jsonb, extract(epoch from now())::bigint)
    ON CONFLICT (user_id, project_id) DO UPDATE SET panels = EXCLUDED.panels, history = EXCLUDED.history, updated_at = EXCLUDED.updated_at`)
    .run(user.id, projectId, JSON.stringify(panels), JSON.stringify(history));
}

/** The board ready to draw, from today's records. Null when this person does not see the project. */
export async function boardView(user, projectId) {
  const book = await projectBook(user, projectId);
  if (!book) return null;
  const panels = await boardOf(user, book.project.id);
  const row = await boardRow(user, book.project.id);
  return { project: book.project, book, panels: panels.map((p) => resolvePanel(p, book)), canUndo: !!row?.history?.length, custom: Array.isArray(row?.panels) };
}

/** The board in words, for the agent: each panel, so "remove the payments chart" can find it. */
export function boardText(projectName, panels) {
  return `Board of ${projectName} (top to bottom):\n` + panels.map((p, i) => `${i + 1}. ${p.id}: ${p.view === 'builtin' ? `${BUILTINS[p.source]} (part of the page as built)` :
    p.view === 'note' ? `note "${text(p.text, 60)}"` : `${p.title ? `"${p.title}" — ` : ''}${p.view} of ${p.source}${p.metric ? `, ${p.metric}` : ''}${p.filter ? `, filter ${JSON.stringify(p.filter)}` : ''}`}, ${p.size}`).join('\n');
}

// ---------- chat ----------

const PANEL_SCHEMA = {
  type: 'object',
  properties: {
    view: { type: 'string', enum: VIEWS, description: 'tiles = number boxes; bar to compare; donut = parts of a whole; line = trend over time; gauge = progress against a target; timeline = dates; table; list; note = your own text.' },
    source: { type: 'string', enum: Object.keys(SOURCES), description: Object.entries(SOURCES).map(([k, s]) => `${k}: ${s.about}${s.metrics.length ? ` (${s.metrics.join(', ')})` : ''}`).join('; ') },
    metric: { type: 'string', description: 'Which number of the source to show; the source\'s first is used if not said.' },
    title: { type: 'string' },
    size: { type: 'string', enum: SIZES, description: 'full width, or half (two side by side on a wide screen).' },
    color: { type: 'string', enum: COLORS, description: 'Only when asked for a colour.' },
    text: { type: 'string', description: 'For a note panel only.' },
    filter: { type: 'object', properties: { contractor: { type: 'string' }, from: { type: 'string', description: 'YYYY-MM or YYYY-MM-DD' }, to: { type: 'string' },
      status: { type: 'string', enum: ['paid', 'part', 'unpaid', 'open', 'late'] }, subs: { type: 'boolean', description: 'milestones: show sub-milestones' }, top: { type: 'integer', description: 'only the biggest N' } } },
  },
  required: ['view'],
};

const DEFS = [
  {
    name: 'project_board',
    description: 'The panels on a project page as this person laid it out, top to bottom, with their ids. Look before changing it.',
    input_schema: { type: 'object', properties: { project: { type: 'string', description: 'Name, if there is more than one project.' } } },
  },
  {
    name: 'project_board_change',
    description: 'Change how a project page looks for this person: add a panel (a chart, number boxes, a table, a list or a note), change one, remove, move, ' +
      '"reset" to the page as built, or "undo" the last change. It changes only how the records are shown, never the records, and is saved at once (no card). ' +
      'Panels keep what to show, not numbers: the figures are worked out again from the records each time the page opens. ' +
      'Also for "pin this to the project page" from any chat: add the panel that shows the same thing live.',
    input_schema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add', 'update', 'remove', 'move', 'reset', 'undo'] },
              panel: { ...PANEL_SCHEMA, description: 'For add.' },
              at: { description: '"top" or a position from 0, for add; the bottom if not said.' },
              id: { type: 'string', description: 'The panel for update, remove or move: its id from project_board.' },
              set: { ...PANEL_SCHEMA, required: [], description: 'For update: only what changes.' },
              to: { description: 'For move: "top", "bottom" or a position from 0.' },
              after: { type: 'string', description: 'For move: put it after this panel id.' },
              before: { type: 'string', description: 'For move: put it before this panel id.' },
            },
            required: ['op'],
          },
        },
      },
      required: ['changes'],
    },
  },
];

/** The project page's layout tools, for those who see project money. onBoard tells the page to redraw. */
export async function boardKit(user, ctx = {}) {
  if (!(await canSeeMoney(user))) return { definitions: [], status: () => '', run: async (b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Not available.', is_error: true }) };
  const handlers = {
    project_board: async (input) => {
      const p = await project(user, input.project);
      return `${boardText(p.name, await boardOf(user, p.id))}\nThe page beside the chat shows it.`;
    },
    project_board_change: async (input) => {
      const r = await changeBoard(user, input.project, input.changes);
      ctx.onBoard?.({ project_id: r.project.id });
      const book = await projectBook(user, r.project.id);
      const empty = r.panels.map((x) => resolvePanel(x, book)).filter((x) => x.empty).map((x) => `${x.id} "${x.title}": ${x.empty}`);
      return `Done: ${r.done.join('; ')}. ${boardText(r.project.name, r.panels)}${empty.length ? `\nShowing nothing yet: ${empty.join(' ')}` : ''}\nSay it in a few words; the page has already changed.`;
    },
  };
  return {
    definitions: DEFS,
    status: () => 'Changing the page…',
    run: async (block) => {
      try {
        const fn = handlers[block.name];
        if (!fn) throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content: await fn(block.input || {}) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}

export const BOARD_RULE = 'The project page beside this chat is laid out by talking: when asked to show something another way, add, change, move or remove a panel ' +
  'with project_board_change (look with project_board first). Pick the view that fits: a timeline for dates, a line for a trend over months, gauges for progress, ' +
  'bars to compare, a donut for shares of one whole, a table for detail. Then say what changed in one short line.';

// ---------- the page ----------

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
export const boardRoutes = Router();

boardRoutes.get('/:project', wrap(async (req, res) => {
  const v = await boardView(req.user, Number(req.params.project) || 0);
  if (!v) return res.status(404).json({ error: 'No such project.' });
  res.json(v);
}));

// The ✕ on a panel and the page's undo / start again: the same changes the chat makes.
boardRoutes.post('/:project', wrap(async (req, res) => {
  try {
    const p = (await moneyProjects(req.user)).find((x) => x.id === Number(req.params.project));
    if (!p) return res.status(404).json({ error: 'No such project.' });
    const op = text(req.body?.op, 10);
    if (!['remove', 'undo', 'reset', 'move'].includes(op)) return res.status(400).json({ error: 'remove, move, undo or reset.' });
    await changeBoard(req.user, p.id, [{ op, id: req.body?.id, to: req.body?.to }]);
    res.json(await boardView(req.user, p.id));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
}));
