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
    return send(404, { ok: false, error: { code: 'unknown', message: 'unknown action' } });
  }
  if (action === 'renewals') return send(200, { ok: true, ending: [STAY], overstaying: [] });
  send(200, { ok: true, units: [], bookings: [] });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.SAIFSYS_API_KEY = 'read-key';
process.env.SAIFSYS_ACTION_KEY = 'act-key';
const { arsRenewalRoutes } = await import('../server/arsRenewals.js');

let server;
let base;
let user;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/ars-renewals', arsRenewalRoutes);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/ars-renewals`;
});
test.after(async () => { server?.close(); fake.close(); await closeDb(); });
test.beforeEach(async () => {
  await reset();
  asked = [];
  const id = await makeUser('Boss');
  await db.prepare(`UPDATE users SET role = 'master', email = 'boss@ainalreempro.com' WHERE id = ?`).run(id);
  user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
});

const post = async (path, body = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const openCase = async () => {
  const r = await post('/ask', { booking_id: STAY.booking_id, subject: 'Your stay', body: 'Renewing or moving out?' });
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
