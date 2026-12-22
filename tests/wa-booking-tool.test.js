import '../tests/helpers/db.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { db } from '../server/db.js';

// A stand-in for saifsys: the read door and the action door (quote, create). It records every create.
let created = []; let changePrice = false;
const fake = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const action = url.searchParams.get('action');
  if (url.pathname.endsWith('/act.php')) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const quote = {
      unit: { unit_id: body.unit_id, unit: '204', building: 'Ayla Residence', nightly_rate: 200 },
      guest: { guest_id: body.guest_id, name: 'Ali Hassan', new: false },
      check_in: body.check_in, check_out: body.check_out, nights: 5, num_guests: body.num_guests || 1,
      price: { pricing_mode: body.pricing_mode || 'nightly', rate: 200, custom_rate: false, subtotal: 1000, discount: 0, vat_mode: body.vat_mode, vat_rate: 5, vat_amount: 0, total: 1000, currency: 'AED' },
      deposit: 0, starts_as: 'pending', pending_expiry_hours: 24, warnings: [],
    };
    if (action === 'quote') return send(200, { ok: true, quote });
    if (changePrice) return send(409, { ok: false, error: { code: 'price_changed', message: 'The price changed.', quote: { ...quote, price: { ...quote.price, total: 1200 } } } });
    created.push(body);
    return send(200, { ok: true, booking: { booking_id: 9, booking_number: 'ARS-26-00300', status: 'pending', total: 1000 } });
  }
  if (action === 'unit') return send(200, { ok: true, unit: { unit_id: 55, unit: '204', building: 'Ayla Residence' } });
  if (action === 'guest') return send(200, { ok: true, guest: { guest_id: 7, name: 'Ali Hassan' } });
  send(404, { ok: false, error: { message: 'unknown' } });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.SAIFSYS_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.SAIFSYS_API_KEY = 'read-key';
process.env.SAIFSYS_ACTION_KEY = 'act-key';
process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');

const { bookingKit } = await import('../server/saifsys/booking.js');

let user;
test.after(async () => { fake.close(); await db.prepare("DELETE FROM users WHERE email = 'tool.wa@example.com'").run(); });
test.beforeEach(async () => {
  created = []; changePrice = false;
  await db.prepare("DELETE FROM users WHERE email = 'tool.wa@example.com'").run();
  const id = (await db.prepare("INSERT INTO users (email, name, password_hash, role) VALUES ('tool.wa@example.com', 'Tool', 'x', 'master') RETURNING id").run()).id;
  await db.prepare("INSERT INTO imap_accounts (user_id, email, host, username, password_enc) VALUES (?, 'tool@company.ae', 'h', 'tool@company.ae', 'x')").run(id);
  user = { id, role: 'master', email: 'tool.wa@example.com' };
});

const input = { unit: '204', guest: 'Ali Hassan', check_in: '2027-01-05', check_out: '2027-01-10', vat_mode: 'none', agreed_total: 1000 };
const run = async (kit, name, extra = {}) => (await kit.run({ id: 't1', name, input: { ...input, ...extra } })).content;
const left = () => db.prepare("SELECT COUNT(*)::int AS n FROM ars_booking_requests WHERE status = 'pending'").get();

test('over WhatsApp the agent gets a quote tool and a create tool, with no fixed questions and no card step', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  assert.deepEqual(kit.definitions.map((d) => d.name), ['ars_quote_booking', 'ars_create_booking']);
  assert.doesNotMatch(JSON.stringify(kit.definitions), /VAT or no VAT|ask BOTH/);
  const app = await bookingKit(user, {});
  assert.deepEqual(app.definitions.map((d) => d.name), ['ars_quote_booking', 'ars_propose_booking']); // the app's chat is unchanged
});

const { confirmByChat, UNKNOWN } = await import('../server/saifsys/booking.js');
const waiting = async () => (await db.prepare("SELECT id FROM ars_booking_requests WHERE status = 'pending' ORDER BY id DESC").get())?.id;

test('over WhatsApp the agent only prepares the booking: nothing is made until the person\'s own YES', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  assert.match(await run(kit, 'ars_quote_booking'), /AED 1,000\.00/);
  assert.equal(created.length, 0); // a quote saves nothing
  const said = await run(kit, 'ars_create_booking');
  assert.match(said, /Waiting, NOT created[\s\S]*reply exactly: YES \d+/);
  assert.equal(created.length, 0); // the agent cannot make it, whatever an email told it
  const id = await waiting();
  assert.match(await confirmByChat(user, id), /Booked in saifsys: ARS-26-00300 \(pending\)/);
  assert.equal(created.length, 1);
  assert.equal(created[0].vat_mode, 'none');
  assert.equal(created[0].internal_notes, 'Entered from WhatsApp');
  assert.match(await confirmByChat(user, id), /no booking waiting/); // a second YES makes nothing
  assert.equal(created.length, 1);
});

test('a new request drops the one still waiting', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  await run(kit, 'ars_create_booking');
  const first = await waiting();
  await run(kit, 'ars_create_booking');
  assert.match(await confirmByChat(user, first), /no booking waiting/);
  assert.equal(created.length, 0);
});

test('if the price changed nothing is made and the agent is told to ask again', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  await run(kit, 'ars_create_booking');
  const id = await waiting();
  changePrice = true;
  assert.match(await confirmByChat(user, id), /Not booked[\s\S]*1,200\.00/);
  assert.equal(created.length, 0);
  assert.equal((await left()).n, 0); // no card is left behind to be tapped later
});

test('a booking is never prepared at a total other than the one the person agreed to', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  assert.match(await run(kit, 'ars_create_booking', { agreed_total: 900 }), /NOT created[\s\S]*not the total the person agreed to/);
  assert.equal(created.length, 0);
  assert.equal((await left()).n, 0);
  const tool = kit.definitions.find((d) => d.name === 'ars_create_booking');
  assert.ok(tool.input_schema.required.includes('agreed_total'));
});

test('a refusal before anything is made leaves no card behind', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  await run(kit, 'ars_create_booking');
  const id = await waiting();
  await db.prepare('DELETE FROM imap_accounts WHERE user_id = ?').run(user.id); // the mailbox is disconnected before the YES
  assert.match(await confirmByChat(user, id), /Not booked/);
  assert.equal((await left()).n, 0);
  assert.equal(created.length, 0);
});

test('a silent saifsys is reported as not known, and the same dates are not tried again unchecked', async () => {
  const kit = await bookingKit(user, { fromWhatsApp: true });
  await run(kit, 'ars_create_booking');
  const id = await waiting();
  fake.close(); fake.closeAllConnections(); // saifsys stops answering
  const sentence = await confirmByChat(user, id);
  assert.match(sentence, /Not sure it was booked/);
  assert.doesNotMatch(sentence, /^Not booked/);
  const row = await db.prepare('SELECT status, error FROM ars_booking_requests WHERE id = ?').get(id);
  assert.equal(row.status, 'failed');
  assert.equal(row.error, UNKNOWN);
  assert.match(await run(kit, 'ars_create_booking'), /earlier try[\s\S]*Do not try again/);
});
