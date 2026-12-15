import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { db, reset, makeUser, closeDb } from './helpers/db.js';

// A stand-in for saifsys: the read door gives one stay ending soon; the action door answers the ARS renewal
// steps and records what it was asked. Nothing reaches a real saifsys.
const STAY = { booking_id: 41, booking_number: 'ARS-26-0041', unit: '218', building: 'Ayla Residence', guest: 'Test Guest',
  guest_email: 'guest@example.com', guest_phone: '+971500000000', check_in: '2026-11-15', check_out: '2026-12-15', days_left: 8,
  nightly_rate: 200, vat_mode: 'none', extensions: [] };
let asked = [];
let extendAnswer = null;
let notFree = null; // the quote says the unit is not free: { conflicts } or {} (no list)
let readDown = false; // the read door fails, as when saifsys is down
let whilePricing = null; // runs while saifsys is pricing, before it answers
const fake = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const action = url.searchParams.get('action');
  if (url.pathname.endsWith('/act.php')) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    asked.push({ action, body });
    if (action === 'moving_out') return send(200, { ok: true, moving_out: { date: body.date } });
    if (action === 'overstay') return send(200, { ok: true, days_over: 1, check_out: STAY.check_out });
    if (action === 'extend') return send(200, { ok: true, extended: extendAnswer });
    if (action === 'quote') {
      if (whilePricing) await whilePricing();
      const nights = 10;
      return send(200, { ok: true, quote: { from: STAY.check_out, to: body.new_check_out, nights, rate_per_night: 200, amount: 2000,
        vat_mode: 'none', vat_rate: 0, net: 2000, vat: 0, total: 2000, unit_free: !notFree, ...(notFree || { conflicts: [] }) } });
    }
    return send(404, { ok: false, error: { code: 'unknown', message: 'unknown action' } });
  }
  if (readDown) return send(502, { ok: false, error: { code: 'down', message: 'Bad gateway' } });
  if (action === 'renewals') return send(200, { ok: true, ending: [STAY], overstaying: [] });
  send(200, { ok: true, units: [], bookings: [] });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.SAIFSYS_API_KEY = 'read-key';
process.env.SAIFSYS_ACTION_KEY = 'act-key';
const { arsRenewalRoutes, arsRenewalSaifsysRoutes } = await import('../server/arsRenewals.js');

let server;
let base;
let user;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/ars-renewals', arsRenewalRoutes);
  app.use('/api/from-saifsys/ars-renewals', arsRenewalSaifsysRoutes);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/ars-renewals`;
});
test.after(async () => { server?.close(); fake.close(); await closeDb(); });
test.beforeEach(async () => {
  await reset();
  asked = [];
  whilePricing = null;
  notFree = null;
  readDown = false;
  STAY.check_out = '2026-12-15';
  const id = await makeUser('Boss');
  await db.prepare(`UPDATE users SET role = 'master', email = 'boss@ainalreempro.com' WHERE id = ?`).run(id);
  user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
});

const post = async (path, body = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const openCase = async () => {
  const r = await post('/start', { booking_id: STAY.booking_id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
};
const vacancies = () => db.prepare('SELECT unit, free_from, status FROM ars_vacancies ORDER BY id').all();
const steps = async (id) => (await db.prepare(`SELECT title FROM ars_renewal_events WHERE renewal_id = ? AND kind = 'step' ORDER BY id`).all(id)).map((e) => e.title);

test('an overstay takes the unit off Vacancies; once the guest leaves it is back on, free from today', async () => {
  const id = await openCase();
  assert.equal((await post(`/${id}/moving-out`)).status, 200);
  assert.deepEqual(await vacancies(), [{ unit: '218', free_from: '2026-12-15', status: 'open' }]);

  assert.equal((await post(`/${id}/overstay`)).status, 200);
  assert.equal((await vacancies()).filter((v) => v.status === 'open').length, 0, 'not free while the guest is in');
  assert.ok((await steps(id)).includes('Unit 218 taken off Vacancies: the guest is still in (overstay)'));

  assert.equal((await post(`/${id}/vacated`)).status, 200);
  const open = (await vacancies()).filter((v) => v.status === 'open');
  assert.equal(open.length, 1);
  assert.match(open[0].free_from, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(open[0].free_from, '2026-12-15');
  assert.ok((await steps(id)).some((t) => t.startsWith('Unit 218 back on Vacancies, free from ')));
});

test('a guest who leaves on the day keeps the unit on Vacancies from the end date', async () => {
  const id = await openCase();
  await post(`/${id}/moving-out`);
  assert.equal((await post(`/${id}/vacated`)).status, 200);
  assert.deepEqual(await vacancies(), [{ unit: '218', free_from: '2026-12-15', status: 'open' }]);
});

test('closing a case takes its unit off Vacancies', async () => {
  const id = await openCase();
  await post(`/${id}/moving-out`);
  assert.equal((await post(`/${id}/close`, { why: 'move-out cancelled' })).status, 200);
  assert.equal((await vacancies()).filter((v) => v.status === 'open').length, 0);
  assert.ok((await steps(id)).includes('Unit 218 taken off Vacancies: the case was closed'));
});

test('payment confirmed again after a lost answer: saifsys says already done, and the case finishes as renewed', async () => {
  const id = await openCase();
  await db.prepare(`UPDATE ars_renewals SET stage = 'renewing', new_check_out = '2026-12-20', quote = ? WHERE id = ?`)
    .run(JSON.stringify({ amount: 1000, total: 1000, nights: 5 }), id);
  extendAnswer = { already_done: true, invoice_number: 'ARS-EXT-2026-00999', total: 1000, check_out: '2026-12-20', warning: null };
  const r = await post(`/${id}/paid`, { payment_reference: 'TT-1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = await db.prepare('SELECT stage, invoice FROM ars_renewals WHERE id = ?').get(id);
  assert.deepEqual(c, { stage: 'renewed', invoice: 'ARS-EXT-2026-00999' });
  assert.ok((await steps(id)).some((t) => t.includes('saifsys had already extended the stay to 2026-12-20') && t.includes('nothing billed again')));
  assert.equal(asked.filter((a) => a.action === 'extend').length, 1);
  assert.equal(asked.find((a) => a.action === 'extend').body.request_id, `ars-renewal-${id}:2026-12-20`);
});

test('end date changed in saifsys, then moving out: the case follows the stay, which is listed once', async () => {
  const id = await openCase();
  STAY.check_out = '2026-12-17'; // changed in saifsys after the guest was asked
  assert.equal((await post(`/${id}/moving-out`)).status, 200);
  const c = await db.prepare('SELECT check_out, move_out_date, stage FROM ars_renewals WHERE id = ?').get(id);
  assert.deepEqual(c, { check_out: '2026-12-17', move_out_date: '2026-12-17', stage: 'moving_out' });
  assert.ok((await steps(id)).includes('End date changed in saifsys: 2026-12-15 → 2026-12-17'));
  assert.deepEqual(await vacancies(), [{ unit: '218', free_from: '2026-12-17', status: 'open' }]);

  const list = await (await fetch(base)).json();
  const mine = list.stays.filter((s) => s.booking_id === STAY.booking_id);
  assert.equal(mine.length, 1, 'shown once');
  assert.equal(mine[0].renewal?.id, id);
  assert.ok(!mine[0].gone);
  // and it cannot be asked again
  assert.equal((await post('/start', { booking_id: STAY.booking_id })).status, 409);
});

test('only a case still under way can be closed; a renewed one keeps its outcome', async () => {
  const id = await openCase();
  assert.equal((await post(`/${id}/close`)).status, 200);
  const again = await post(`/${id}/close`);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already finished \(closed\)/);

  await db.prepare(`UPDATE ars_renewals SET stage = 'renewed' WHERE id = ?`).run(id);
  const r = await post(`/${id}/close`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /already finished \(renewed\)/);
  assert.equal((await db.prepare('SELECT stage FROM ars_renewals WHERE id = ?').get(id)).stage, 'renewed');
});

test('a re-price never overwrites a payment confirmed while saifsys was pricing', async () => {
  const id = await openCase();
  const first = { amount: 1000, total: 1000, nights: 5 };
  await db.prepare(`UPDATE ars_renewals SET stage = 'renewing', new_check_out = '2026-12-20', quote = ? WHERE id = ?`).run(JSON.stringify(first), id);
  // Person A confirms the payment (to 20 Dec) while person B's new price (to 25 Dec) is still with saifsys.
  whilePricing = () => db.prepare(`UPDATE ars_renewals SET stage = 'renewed', invoice = 'ARS-EXT-2026-00999' WHERE id = ?`).run(id);
  const r = await post(`/${id}/renewing`, { new_check_out: '2026-12-25' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /just confirmed the payment/);
  const c = await db.prepare('SELECT stage, new_check_out, quote FROM ars_renewals WHERE id = ?').get(id);
  assert.equal(c.stage, 'renewed');
  assert.equal(c.new_check_out, '2026-12-20');
  assert.deepEqual(typeof c.quote === 'string' ? JSON.parse(c.quote) : c.quote, first);
  assert.ok(!(await steps(id)).some((t) => t.startsWith('Renewing to 2026-12-25')));

  // With nobody else on it, pricing again works as before.
  whilePricing = null;
  await db.prepare(`UPDATE ars_renewals SET stage = 'renewing' WHERE id = ?`).run(id);
  const ok = await post(`/${id}/renewing`, { new_check_out: '2026-12-25' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await db.prepare('SELECT new_check_out FROM ars_renewals WHERE id = ?').get(id)).new_check_out, '2026-12-25');
});

test('unit not free: a clear message with or without the bookings in the way, and the case unchanged', async () => {
  const id = await openCase();
  notFree = { conflicts: ['ARS-26-0050 (20-28 Dec)'] };
  let r = await post(`/${id}/renewing`, { new_check_out: '2026-12-25' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'The unit is not free until 2026-12-25: ARS-26-0050 (20-28 Dec).');

  notFree = {}; // saifsys says not free, with no list
  r = await post(`/${id}/renewing`, { new_check_out: '2026-12-25' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "The unit is not free until 2026-12-25. Check the unit's bookings in saifsys.");
  const c = await db.prepare('SELECT stage, new_check_out, quote FROM ars_renewals WHERE id = ?').get(id);
  assert.deepEqual(c, { stage: 'asked', new_check_out: null, quote: null });
});

test('saifsys down: the page still opens with the kept cases and Vacancies, with a notice; back to normal after', async () => {
  const id = await openCase();
  await post(`/${id}/moving-out`);
  readDown = true;
  const r = await fetch(base);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.ok(d.saifsysDown, 'a notice for the page');
  assert.equal(d.stays.length, 1);
  assert.equal(d.stays[0].renewal.id, id);
  assert.equal(d.stays[0].renewal.stage, 'moving_out');
  assert.equal(d.stays[0].gone, false, 'not called gone just because saifsys did not answer');
  assert.equal(d.vacancies.length, 1);

  readDown = false;
  const back = await (await fetch(base)).json();
  assert.equal(back.saifsysDown, null);
  assert.equal(back.stays.filter((s) => s.booking_id === STAY.booking_id).length, 1);
  assert.ok(!back.stays[0].gone);
});

test('the Gmail page in saifsys opens the case; opening it again gives the same case, not an error', async () => {
  const door = (body) => fetch(`${base.replace('/api/ars-renewals', '/api/from-saifsys/ars-renewals')}/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const a = await door({ booking_id: STAY.booking_id });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.ok(a.body.id && !a.body.existing);
  const b = await door({ booking_id: STAY.booking_id });
  assert.equal(b.status, 200);
  assert.equal(b.body.id, a.body.id);
  assert.equal(b.body.existing, true);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM ars_renewals').get()).n, 1);
  // Reem's own page still says so when the stay already has a case.
  assert.equal((await post('/start', { booking_id: STAY.booking_id })).status, 409);
  // A stay saifsys does not list: a clear 404, no case.
  assert.equal((await door({ booking_id: 999 })).status, 404);
});

test('reading a reply for saifsys keeps and sends nothing: no reply is a clear 400, no case or event is made', async () => {
  const r = await fetch(`${base.replace('/api/ars-renewals', '/api/from-saifsys/ars-renewals')}/read-reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '   ', unit: '218' }) });
  assert.equal(r.status, 400);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM ars_renewals').get()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM ars_renewal_events').get()).n, 0);
  assert.equal(asked.length, 0);
});
