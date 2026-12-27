import { normalize } from './dashboardCore.js';

// A mini app is a JSON definition put together from ready blocks: tables with fields, steps
// that belong to roles, numbers worked out from the rows, dashboard pieces and automations.
// Reem writes the definition when its maker describes the app; this file is the only judge of
// whether it can run. The model never writes code, so an app cannot break or reach anything:
// what is not one of these blocks is refused, in words the maker can act on.
// Design: docs/superpowers/specs/2026-12-27-mini-apps-design.md.
//
// Plain code only, no database: the server and the tests import it.

export const FIELD_TYPES = ['text', 'number', 'money', 'date', 'choice', 'person', 'email', 'yesno', 'phone'];
const OPS = ['count', 'sum', 'avg', 'min', 'max'];
const MATH = ['minus', 'plus', 'times', 'percent'];
const WIDGETS = ['tile', 'bar', 'donut', 'list'];
const WHEN = ['added', 'step', 'field', 'date_passed'];
const DO = ['buzz', 'email', 'draft_email', 'set_step'];
const COLORS = ['blue', 'green', 'orange', 'red', 'purple', 'yellow', 'pink', 'grey'];
const LIMITS = { tables: 8, fields: 30, steps: 12, roles: 10, numbers: 30, widgets: 16, automations: 20, actions: 5 };

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const str = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, n);

/** "Hollow blocks (pcs)" -> "hollow_blocks_pcs": the key a block is known by. Arabic and other letters stay. */
export const slug = (v) => str(v, 60).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 40);

const list = (v, max, what) => {
  const a = Array.isArray(v) ? v : [];
  if (a.length > max) throw bad(`An app can have at most ${max} ${what}.`);
  return a;
};
function uniqueKeys(items, what) {
  const seen = new Set();
  for (const i of items) {
    if (!i.key) throw bad(`Each of the ${what} needs a name.`);
    if (seen.has(i.key)) throw bad(`Two ${what} are both called "${i.name}". Give them different names.`);
    seen.add(i.key);
  }
}

/**
 * The definition as it will be kept, or a 400 naming what is wrong. Keys come from the names
 * when the model left them out, so "Approve" and step "approve" are the same thing.
 */
export function checkDefinition(raw) {
  if (!raw || typeof raw !== 'object') throw bad('The app came back empty.');
  const name = str(raw.name, 80);
  const roles = list(raw.roles, LIMITS.roles, 'roles').map((r) => {
    const n = str(typeof r === 'string' ? r : r?.name, 40);
    return { key: slug(typeof r === 'object' && r?.key ? r.key : n), name: n };
  });
  uniqueKeys(roles, 'roles');
  const roleKeys = new Set(roles.map((r) => r.key));
  const roleOf = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const k = slug(v);
    if (!roleKeys.has(k)) throw bad(`The role "${str(v, 40)}" is not one of the app's roles. Add it to the roles first.`);
    return k;
  };

  const tables = list(raw.tables, LIMITS.tables, 'tables').map((t) => {
    const tname = str(t?.name, 60);
    const fields = list(t?.fields, LIMITS.fields, `fields in one table`).map((f) => {
      const fname = str(f?.name, 60);
      const type = str(f?.type || 'text', 12).toLowerCase();
      if (!FIELD_TYPES.includes(type)) throw bad(`The field "${fname}" has the type "${type}", which is not one Reem knows (${FIELD_TYPES.join(', ')}).`);
      const options = type === 'choice' ? list(f?.options, 30, 'choices').map((o) => str(o, 40)).filter(Boolean) : undefined;
      if (type === 'choice' && !options.length) throw bad(`The choice field "${fname}" needs its choices.`);
      return { key: slug(f?.key || fname), name: fname, type, ...(options && { options }), ...(f?.required && { required: true }) };
    });
    uniqueKeys(fields, `fields of "${tname}"`);
    const steps = list(t?.steps, LIMITS.steps, 'steps in one table').map((s) => {
      const sname = str(s?.name, 40);
      return { key: slug(s?.key || sname), name: sname, role: roleOf(s?.role) };
    });
    uniqueKeys(steps, `steps of "${tname}"`);
    return { key: slug(t?.key || tname), name: tname, fields, steps };
  });
  if (!tables.length) throw bad('An app needs at least one table to keep its data in.');
  uniqueKeys(tables, 'tables');
  const tableOf = (k, where) => {
    const t = tables.find((x) => x.key === slug(k));
    if (!t) throw bad(`${where} uses the table "${str(k, 40)}", which the app does not have.`);
    return t;
  };
  const fieldOf = (t, k, where) => {
    const f = t.fields.find((x) => x.key === slug(k));
    if (!f) throw bad(`${where} uses the field "${str(k, 40)}", which "${t.name}" does not have.`);
    return f;
  };
  const stepOf = (t, k, where) => {
    const s = t.steps.find((x) => x.key === slug(k));
    if (!s) throw bad(`${where} uses the step "${str(k, 40)}", which "${t.name}" does not have.`);
    return s;
  };
  const whereOf = (t, w, where) => {
    if (!w || typeof w !== 'object') return undefined;
    if (w.step) return { step: stepOf(t, w.step, where).key };
    if (w.field) return { field: fieldOf(t, w.field, where).key, is: str(w.is ?? w.value, 80) };
    return undefined;
  };

  const numbers = [];
  for (const n of list(raw.numbers, LIMITS.numbers, 'numbers')) {
    const nname = str(n?.name, 60);
    const key = slug(n?.key || nname);
    const op = str(n?.op, 10).toLowerCase();
    const where = `The number "${nname}"`;
    if (MATH.includes(op)) {
      const of = list(n?.of, 2, 'parts').map((p) => (typeof p === 'number' ? p : slug(p)));
      if (of.length !== 2) throw bad(`${where} needs two parts to work out.`);
      for (const p of of) if (typeof p !== 'number' && !numbers.some((x) => x.key === p)) throw bad(`${where} uses "${p}", which is not a number defined before it.`);
      numbers.push({ key, name: nname, op, of });
    } else if (OPS.includes(op)) {
      const t = tableOf(n?.table, where);
      const field = op === 'count' ? undefined : fieldOf(t, n?.field, where);
      if (field && !['number', 'money'].includes(field.type)) throw bad(`${where} adds up "${field.name}", which is not a number.`);
      numbers.push({ key, name: nname, op, table: t.key, ...(field && { field: field.key }), ...(whereOf(t, n?.where, where) && { where: whereOf(t, n.where, where) }) });
    } else throw bad(`${where} has the sum "${op}", which is not one Reem knows.`);
    const unit = str(n?.unit, 12);
    if (unit) numbers.at(-1).unit = unit;
  }
  uniqueKeys(numbers, 'numbers');

  const widgets = list(raw.widgets, LIMITS.widgets, 'dashboard pieces').map((w) => {
    const type = str(w?.type, 10).toLowerCase();
    if (!WIDGETS.includes(type)) throw bad(`The dashboard piece "${type}" is not one Reem can draw (${WIDGETS.join(', ')}).`);
    const title = str(w?.title, 80);
    const color = COLORS.includes(str(w?.color, 10)) ? str(w.color, 10) : undefined;
    if (type === 'tile') {
      const k = slug(w?.number);
      if (!numbers.some((x) => x.key === k)) throw bad(`A number box shows "${str(w?.number, 40)}", which is not one of the app's numbers.`);
      return { type, number: k, ...(title && { title }), ...(color && { color }) };
    }
    const t = tableOf(w?.table, `The ${type} "${title}"`);
    if (type === 'list') return { type, table: t.key, title: title || t.name, limit: Math.min(Math.max(Number(w?.limit) || 10, 1), 50), ...(whereOf(t, w?.where, 'A list') && { where: whereOf(t, w.where, 'A list') }) };
    const group = w?.group === 'step' || !w?.group ? 'step' : fieldOf(t, w.group, `The ${type} "${title}"`).key;
    if (group === 'step' && !t.steps.length) throw bad(`The ${type} "${title}" is grouped by step, but "${t.name}" has no steps.`);
    const op = OPS.includes(str(w?.op, 10)) ? str(w.op, 10) : 'count';
    const field = op === 'count' ? undefined : fieldOf(t, w?.field, `The ${type} "${title}"`).key;
    return { type, table: t.key, title: title || t.name, group, op, ...(field && { field }), ...(color && { color }) };
  });

  const automations = list(raw.automations, LIMITS.automations, 'automations').map((a) => {
    const aname = str(a?.name, 80) || 'Automation';
    const where = `The automation "${aname}"`;
    const w = a?.when || {};
    const kind = str(w.kind, 12);
    if (!WHEN.includes(kind)) throw bad(`${where} starts on "${kind}", which is not one Reem knows (${WHEN.join(', ')}).`);
    const t = tableOf(w.table, where);
    const when = { kind, table: t.key };
    if (kind === 'step') when.step = stepOf(t, w.step, where).key;
    if (kind === 'field') { when.field = fieldOf(t, w.field, where).key; if (w.value !== undefined && w.value !== null && w.value !== '') when.value = str(w.value, 80); }
    if (kind === 'date_passed') {
      const f = fieldOf(t, w.field, where);
      if (f.type !== 'date') throw bad(`${where} waits for "${f.name}" to pass, which is not a date.`);
      when.field = f.key;
      // Below 0 is a reminder before the date ("2 days before the hearing").
      when.days_after = Math.min(Math.max(Math.round(Number(w.days_after) || 0), -365), 365);
      if (w.unless_step) when.unless_step = stepOf(t, w.unless_step, where).key;
      if (w.unless_field) when.unless_field = fieldOf(t, w.unless_field, where).key;
    }
    const actions = list(a?.do, LIMITS.actions, 'actions in one automation').map((d) => {
      const dk = str(d?.kind, 12);
      if (!DO.includes(dk)) throw bad(`${where} does "${dk}", which is not one Reem knows (${DO.join(', ')}).`);
      const out = { kind: dk, text: text(d?.text, 600) };
      if (dk === 'set_step') { out.step = stepOf(t, d?.step, where).key; return out; }
      if (dk === 'draft_email') {
        // An outside address: from a field of the row, or written out. Never sent by itself.
        if (d?.to_field) {
          const f = fieldOf(t, d.to_field, where);
          if (f.type !== 'email') throw bad(`${where} emails the address in "${f.name}", which is not an email field.`);
          out.to_field = f.key;
        } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(d?.to, 120))) out.to = str(d.to, 120);
        else throw bad(`${where} writes an email but does not say to whom.`);
        return out;
      }
      out.to = toOf(d?.to, t, roleKeys, where);
      return out;
    });
    if (!actions.length) throw bad(`${where} does nothing. Say what it should do.`);
    return { key: slug(a?.key || aname), name: aname, when, do: actions };
  });
  uniqueKeys(automations, 'automations');

  return { name, about: text(raw.about, 3000), roles, tables, numbers, widgets, automations };
}

// Who a buzz or an inside email goes to: a role, the maker, everyone in the app, or the
// person named in a person field of the row ("person:requested_by").
function toOf(v, t, roleKeys, where) {
  const s = str(v, 60);
  if (['maker', 'everyone', 'added_by'].includes(s)) return s;
  if (s.startsWith('person:')) {
    const f = t.fields.find((x) => x.key === slug(s.slice(7)));
    if (!f || f.type !== 'person') throw bad(`${where} buzzes the person in "${s.slice(7)}", which is not a person field.`);
    return `person:${f.key}`;
  }
  const k = slug(s);
  if (roleKeys.has(k)) return `role:${k}`;
  if (s.startsWith('role:') && roleKeys.has(slug(s.slice(5)))) return `role:${slug(s.slice(5))}`;
  throw bad(`${where} goes to "${s}", which is not a role of the app, "maker" or "everyone".`);
}

// The database keeps jsonb with its keys in its own order, so two equal blocks are compared
// with their keys sorted.
const same = (a, b) => stable(a) === stable(b);
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));

/** What changed between two definitions, in short lines for the maker. */
export function describeChanges(was, now) {
  if (!was) return [`Made the app "${now.name}"`];
  const out = [];
  const diff = (a, b, what, nameOf = (x) => x.name) => {
    const ak = new Map(a.map((x) => [x.key, x]));
    const bk = new Map(b.map((x) => [x.key, x]));
    for (const [k, x] of bk) if (!ak.has(k)) out.push(`Added ${what}: ${nameOf(x)}`);
    for (const [k, x] of ak) if (!bk.has(k)) out.push(`Removed ${what}: ${nameOf(x)}`);
    for (const [k, x] of bk) if (ak.has(k) && !same(ak.get(k), x)) out.push(`Changed ${what}: ${nameOf(x)}`);
  };
  if (was.name !== now.name) out.push(`Renamed to "${now.name}"`);
  diff(was.roles, now.roles, 'role');
  for (const t of now.tables) {
    const old = was.tables.find((x) => x.key === t.key);
    if (!old) { out.push(`Added table: ${t.name}`); continue; }
    diff(old.fields, t.fields, `field in ${t.name}`);
    diff(old.steps, t.steps, `step in ${t.name}`);
  }
  for (const t of was.tables) if (!now.tables.some((x) => x.key === t.key)) out.push(`Removed table: ${t.name} (its data is kept)`);
  diff(was.numbers, now.numbers, 'number');
  diff(was.automations, now.automations, 'automation');
  if (!same(was.widgets, now.widgets)) out.push('Changed the dashboard');
  if (was.about !== now.about) out.push("Changed the app's instructions");
  return out.length ? out : ['Nothing changed'];
}

// ---------- numbers and the dashboard, from the rows ----------

const asNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = /-?\d[\d,]*(\.\d+)?/.exec(String(v ?? ''));
  return m ? Number(m[0].replace(/,/g, '')) : null;
};
const matches = (row, where) => {
  if (!where) return true;
  if (where.step) return row.step === where.step;
  return str(row.data?.[where.field], 80).toLowerCase() === where.is.toLowerCase();
};
function reduce(op, rows, field) {
  if (op === 'count') return rows.length;
  const vals = rows.map((r) => asNumber(r.data?.[field])).filter((v) => v !== null);
  if (!vals.length) return 0;
  if (op === 'sum') return vals.reduce((a, b) => a + b, 0);
  if (op === 'avg') return vals.reduce((a, b) => a + b, 0) / vals.length;
  return op === 'min' ? Math.min(...vals) : Math.max(...vals);
}

/** Every number of the app, worked out from its rows (rows: { table, step, data }). */
export function computeNumbers(def, rows) {
  const out = new Map();
  for (const n of def.numbers) {
    if (MATH.includes(n.op)) {
      const [a, b] = n.of.map((p) => (typeof p === 'number' ? p : out.get(p) ?? 0));
      out.set(n.key, n.op === 'minus' ? a - b : n.op === 'plus' ? a + b : n.op === 'times' ? a * b : b ? (a / b) * 100 : 0);
    } else out.set(n.key, reduce(n.op, rows.filter((r) => r.table === n.table && matches(r, n.where)), n.field));
  }
  return out;
}

const shown = (v) => Number(v.toFixed(2)).toLocaleString('en-US');
const PALETTE = ['blue', 'green', 'orange', 'purple', 'yellow', 'pink', 'red', 'grey'];

/** The app's dashboard, worked out now: { dashboard (as dashboardCore draws it) | null, lists }. */
export function dashboardOf(def, rows) {
  const nums = computeNumbers(def, rows);
  const tiles = [];
  const charts = [];
  const lists = [];
  for (const w of def.widgets) {
    if (w.type === 'tile') {
      const n = def.numbers.find((x) => x.key === w.number);
      tiles.push({ label: w.title || n.name, value: `${shown(nums.get(n.key) ?? 0)}${n.unit ? ` ${n.unit}` : n.op === 'percent' ? '%' : ''}`, color: w.color });
      continue;
    }
    const t = def.tables.find((x) => x.key === w.table);
    const mine = rows.filter((r) => r.table === t.key && matches(r, w.where));
    if (w.type === 'list') {
      lists.push({ title: w.title, table: t.key, fields: t.fields.slice(0, 6).map((f) => ({ key: f.key, name: f.name })),
        rows: mine.slice(0, w.limit).map((r) => ({ id: r.id, step: t.steps.find((s) => s.key === r.step)?.name || null, data: r.data })) });
      continue;
    }
    const groups = new Map();
    if (w.group === 'step') for (const s of t.steps) groups.set(s.name, []);
    for (const r of mine) {
      const label = w.group === 'step' ? (t.steps.find((s) => s.key === r.step)?.name || 'No step') : str(r.data?.[w.group], 40) || '(empty)';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(r);
    }
    const items = [...groups].map(([label, rs], i) => ({ label, value: reduce(w.op, rs, w.field), color: w.type === 'donut' ? PALETTE[i % PALETTE.length] : w.color }))
      .filter((i) => w.type === 'bar' || i.value > 0);
    charts.push({ type: w.type, title: w.title, items });
  }
  return { dashboard: normalize({ title: def.name, tiles, charts }), lists };
}
