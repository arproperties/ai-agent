import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { PRACTICE } from './config.js';
import { db, withActor } from './db.js';
import { createUser } from './admin.js';
import { addStay } from './stays.js';
import { addUnit, hold, saidClean, turnovers } from './airbnb.js';
import { addNote } from './calendar.js';
import { addInspection } from './inspections.js';
import { addProspect } from './prospects.js';
import { addAnnouncement, sendRequest, shareDocument } from './portal.js';
import { addArchive } from './leaseArchive.js';
import { addBookingDoc, bookingPayments, createBooking, recordPayment, settleDeposit } from './leasing.js';
import { acceptWorkOrder, addWorkOrderFiles, createWorkOrder, getWorkOrder, updateWorkOrder } from './workOrders.js';
import { create } from './properties.js';
import { createChecklist } from './checklists.js';
import { createExpense, createRepeat } from './expenses.js';
import { createRoutine } from './routines.js';
import { createTodo } from './todos.js';
import { addResponsibility } from './responsibilities.js';
import { hashPassword } from './auth.js';
import { saveDefaults } from './leaseTerms.js';
import { saveSettings as saveApplicationSettings, submit } from './applications.js';
import { saveSmsSettings } from './sms.js';
import { startTurn } from './makeReady.js';
import { todayHere } from './leasingRegion.js';
import { useOfficeMail } from './officeMail.js';
import { PERSON } from './practice.js';

// The made-up town of the practice copy (server/practiceCopy.js): a company, four properties, the people who rent there and the
// people who work there. Nobody in it is real: the phones are 555-01xx, which are never given out, and the emails are at
// example.com, which has no mail. It is written anew each time the copy starts, so its dates are always around today.

const DAY = 86400_000;
const nobody = async () => {}; // no notice goes out for any of it

/** A plain drawing of a room, as a photo: a wall, a window and a floor. `n` turns its colours. */
function photo(n) {
  const [W, H] = [480, 360];
  const wall = [[226, 232, 240], [240, 236, 226], [226, 240, 232], [236, 228, 240]][n % 4];
  const rows = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const glass = x > 90 + (n % 3) * 90 && x < 230 + (n % 3) * 90 && y > 50 && y < 170;
    const frame = glass && (x % 70 < 4 || y < 56 || y > 164);
    const c = frame ? [255, 255, 255] : glass ? [160, 196, 232] : y > 262 ? [176 - (x % 60 < 2 ? 30 : 0), 146, 112] : y > 254 ? [255, 255, 255] : wall;
    rows.set(c, y * (W * 3 + 1) + 1 + x * 3);
  }
  const part = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 2, 0, 0, 0], 8);
  const buffer = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), part('IHDR', head), part('IDAT', deflateSync(rows, { level: 1 })), part('IEND', Buffer.alloc(0))]);
  return { buffer, originalname: `room-${n + 1}.png`, mimetype: 'image/png', size: buffer.length };
}

/** A paper of one page that says what it is. */
function paper(name) {
  const text = `BT /F1 20 Tf 72 700 Td (${name}) Tj /F1 12 Tf 0 -30 Td (Example Homes LLC. Made up for the practice copy.) Tj ET`;
  const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = parts.map((p, i) => { const from = out.length; out += `${i + 1} 0 obj${p}endobj\n`; return from; });
  const table = out.length;
  out += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${parts.length + 1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
  const buffer = Buffer.from(out, 'latin1');
  return { buffer, originalname: `${name.toLowerCase().replace(/\W+/g, '-')}.pdf`, mimetype: 'application/pdf', size: buffer.length };
}

/** Fill the copy. What could not be made is left out and said: the rest of the app works without it. */
export async function seed(password = process.env.PRACTICE_PASSWORD) {
  if (!PRACTICE) throw new Error('The made-up people belong in the practice copy only.');
  if (await db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new Error('This database has people in it already.');
  useOfficeMail({ check: async () => true, bookings: async () => [], send: async () => ({}) }); // an email is written down as sent, and goes nowhere

  const T = todayHere();
  const day = (n) => new Date(Date.parse(`${T}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const month = (n) => { const [y, m] = T.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  const before = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - DAY).toISOString().slice(0, 10);
  const now = Date.now();
  const missing = [];

  // Who works there. The person from the app store is the admin.
  const first = await createUser({ id: null, role: 'master' }, { name: 'Alex Morgan', email: PERSON, password });
  await db.prepare("UPDATE users SET role = 'master' WHERE id = ?").run(first.id);
  const boss = { id: first.id, role: 'master' };
  const step = async (name, fn, by = boss.id) => { try { await withActor({ userId: by, via: 'screen' }, fn); } catch (e) { missing.push(`${name}: ${e.message}`); } };

  const B = {}; const U = {}; const L = {}; const P = {};
  await step('properties', async () => {
    const company = await create('company', { name: 'Example Homes LLC' });
    for (const [name, city, address, zip] of [['Pine Hill', 'Beaumont', '10 Pine Hill Rd', '77701'], ['Lakeview Court', 'Houston', '22 Lakeview Dr', '77002'], ['Maple Row', 'Houston', '5 Maple St', '77003'], ['Bay Pointe', 'Port Arthur', '80 Bay Ave', '77640']]) {
      const b = await create('building', { name, city, emirate: 'TX', address, zip }, company.id);
      const place = b.place_id || (await db.prepare('INSERT INTO prop_places (name) VALUES (?) RETURNING id').get(name)).id;
      if (!b.place_id) await db.prepare('UPDATE prop_buildings SET place_id = ? WHERE id = ?').run(place, b.id);
      B[name] = { id: b.id, place };
    }
    const unit = async (b, no, type) => { U[no] = (await create('unit', { unit_no: no, type, floor: no < '107' || no > '200' ? '1' : '2', size_sqft: type === '2 bed' ? 940 : 690 }, B[b].id)).id; };
    for (const no of ['101', '102', '104', '106', '108', '111']) await unit('Pine Hill', no, '2 bed');
    for (const no of ['103', '105', '107', '109', '110', '112']) await unit('Pine Hill', no, '1 bed');
    for (const no of ['201', '202', '203']) await unit('Lakeview Court', no, '2 bed');
    for (const no of ['301', '302']) await unit('Maple Row', no, '2 bed');
    await unit('Bay Pointe', '401', '2 bed');
  });
  const pine = B['Pine Hill']?.id;
  await step('staff', async () => {
    const add = async (key, name, works, ids) => { P[key] = (await createUser(boss, { name, email: `${key}@example.com`, password: randomUUID(), works, building_ids: ids })).id; };
    await add('mia', 'Mia Torres', 'manager', [pine]);
    await add('noah', 'Noah Price', 'manager', [B['Lakeview Court'].id, B['Maple Row'].id]);
    await add('sam', 'Sam Reyes', 'maintenance', [pine]);
    await add('lucia', 'Lucia Diaz', 'cleaner', [pine]);
    await db.prepare('UPDATE users SET last_seen_at = ? WHERE id <> ?').run(Math.floor(now / 1000) - 600, boss.id);
    await saveDefaults({ owner_name: 'Example Homes LLC', office_phone: '409-555-0100' });
  });

  await step('leases', async () => {
    for (const [no, full_name, rent, from, until, n] of [
      ['101', 'Ann Lee', 1050, -4, 8, '01'], ['103', 'Marcus Hill', 925, -11, 1, '03'], ['104', 'Priya Shah', 1100, -5, 7, '04'], ['105', 'Dan Cole', 925, -2, 10, '05'], ['106', 'Rosa Vega', 1075, -10, 2, '06'],
      ['107', 'Eli Grant', 950, 0, 12, '07'], ['201', 'Joe Park', 1200, -3, 9, '21'], ['202', 'Nina Fox', 1250, -4, 8, '22'], ['301', 'Omar Bell', 1150, -2, 10, '31'],
      ['108', 'Kim Ortiz', 1050, -12, null, '08'], ['203', 'Leo Marsh', 1180, -12, null, '23'], // moved out days ago
    ]) {
      L[no] = await createBooking({ unit_id: U[no], start_date: month(from), end_date: until === null ? day(no === '108' ? -6 : -3) : before(month(until)), rent_amount: rent, security_deposit: 250, payment_frequency: 'monthly', status: 'confirmed',
        tenant: { full_name, email: `${full_name.split(' ')[0].toLowerCase()}@example.com`, phone: `409-555-01${n}` } }, boss.id);
    }
    await db.prepare('UPDATE lease_tenants SET texts_ok = true').run();
  });
  await step('payments', async () => { // everybody has paid, but for four who are behind
    const behind = { 103: month(-1), 105: month(0), 106: month(0), 201: month(0) };
    let n = 0;
    for (const [no, b] of Object.entries(L)) {
      for (const i of await db.prepare("SELECT id, amount, to_char(due_date, 'YYYY-MM-DD') AS due FROM lease_installments WHERE booking_id = ? AND due_date <= ?::date ORDER BY due_date").all(b.id, T)) {
        if (behind[no] && i.due >= behind[no]) continue;
        await db.prepare('INSERT INTO lease_payments (installment_id, amount, method, reference, received_on, recorded_by) VALUES (?, ?, ?, ?, ?, ?)').run(i.id, i.amount, ['cash', 'transfer', 'money_order'][n++ % 3], `R-${1000 + i.id}`, i.due, P.mia ?? null);
      }
      const dep = (await bookingPayments(b.id, T)).find((r) => r.kind === 'deposit');
      if (dep?.left > 0 && no !== '201') await recordPayment(dep.id, { amount: no === '105' ? dep.left / 2 : dep.left, method: 'money_order', received_on: b.start_date < T ? b.start_date : T, reference: `MO ${1200 + n}` }, boss.id, T);
    }
    await settleDeposit(L['108'].id, { refunded: 150, note: 'Carpet cleaning and a lost key' }, boss.id, T);
  });
  await step('work orders', async () => {
    const push = nobody;
    await createWorkOrder({ unit_id: U['201'], category: 'Plumbing', detail: 'Bathroom sink drains slowly' }, P.noah, undefined, { push });
    await createWorkOrder({ unit_id: U['301'], category: 'Electrical', detail: 'Porch light does not turn on' }, P.noah, undefined, { push });
    await createWorkOrder({ unit_id: U['401'], category: 'Painting', detail: 'Touch up the hallway' }, boss.id, undefined, { push });
    await createWorkOrder({ unit_id: U['101'], category: 'AC', detail: 'The AC is running but not cooling. The bedroom is 82 degrees.', priority: 'urgent' }, P.mia, undefined, { push });
    await createWorkOrder({ area: 'Pool', building_id: pine, category: 'Other', detail: 'The gate does not close', auto_assign: false }, P.mia, undefined, { push });
    const sink = await createWorkOrder({ unit_id: U['104'], category: 'Appliance', detail: 'Dishwasher leaves water at the bottom' }, P.mia, undefined, { push });
    await acceptWorkOrder(sink.id, P.sam, undefined, { push });
    await updateWorkOrder(sink.id, { status: 'in_progress' }, P.sam, undefined, { push });
    const lock = await createWorkOrder({ unit_id: U['106'], category: 'Doors and locks', detail: 'The front door sticks' }, P.mia, undefined, { push });
    await acceptWorkOrder(lock.id, P.sam, undefined, { push });
    await updateWorkOrder(lock.id, { status: 'in_progress' }, P.sam, undefined, { push });
    await updateWorkOrder(lock.id, { status: 'done', resolution: 'Planed the edge of the door and oiled the hinges' }, P.sam, undefined, { push });
  });
  await step('move-outs', async () => {
    const push = nobody;
    const out = (no, items, by) => addInspection(U[no], { kind: 'move_out', booking_id: L[no].id, items }, by, undefined, { push });
    await addInspection(U['107'], { kind: 'move_in', booking_id: L['107'].id, items: [{ area: 'Kitchen · Stove', condition: 'good' }, { area: 'Bedroom · Walls', condition: 'good' }] }, P.mia, undefined, { push });
    await out('203', [{ area: 'Kitchen · Sink', condition: 'damaged', note: 'drips' }, { area: 'Bathroom · Shower', condition: 'good' }], P.noah);
    await out('108', [{ area: 'Hall · Paint', condition: 'damaged', note: 'scratched' }, { area: 'Kitchen · Stove', condition: 'good' }], P.mia);
    const t = await startTurn(U['108'], { repairs: 'Hall · Paint: scratched\nReplace the smoke alarm battery' }, P.mia, undefined, { push });
    for (const { id } of await db.prepare("SELECT id FROM lease_work_orders WHERE turn_id = ? AND turn_step = 'pre'").all(t.id)) { // the first cleaning is done
      const w = await getWorkOrder(id);
      if (!w.accepted_at) await acceptWorkOrder(id, P.lucia, undefined, { push });
      await addWorkOrderFiles(id, [photo(0), photo(1)], P.lucia, undefined, 'before');
      await updateWorkOrder(id, { status: 'in_progress' }, P.lucia, undefined, { push });
      await addWorkOrderFiles(id, [photo(2), photo(3)], P.lucia, undefined, 'after');
      await updateWorkOrder(id, { status: 'done', resolution: 'Cleaned' }, P.lucia, undefined, { push });
    }
  });
  await step('waiting list', async () => {
    const wait = async (full_name, ago, more) => { const p = await addProspect({ full_name, waitlist: true, unit_id: U['102'], texts_ok: true, offers_ok: true, ...more }); await db.prepare('UPDATE lease_prospects SET waitlist_at = ? WHERE id = ?').run(now - ago * DAY, p.id); };
    await wait('Maria Lopez', 20, { phone: '4095550141', email: 'maria@example.com' });
    await wait('Kevin Brown', 12, { phone: '4095550142' });
    await wait('Tina Reed', 3, { phone: '4095550143', email: 'tina@example.com' });
    await addProspect({ full_name: 'Carlos Medina', phone: '4095550144', email: 'carlos@example.com', unit_id: U['102'], texts_ok: true, offers_ok: true, viewing_at: Date.parse(`${day(1)}T17:00:00Z`), source: 'Walk-in' });
    await addProspect({ full_name: 'Hana Kim', phone: '4095550145', building_id: pine, texts_ok: true, offers_ok: true, viewing_at: Date.parse(`${day(2)}T20:30:00Z`), source: 'Facebook' });
  }, P.mia);
  await step('applications', async () => {
    await saveApplicationSettings({ open: true, application_fee: 50, application_deposit: 100, returned_fee: 30 });
    const paperOf = (fieldname, name) => ({ ...paper(name), fieldname });
    await submit({ key: randomUUID(), signature: 'Tim Watkins', consents: { criteria: true, screening: true, declaration: true }, answers: {
      building_id: String(pine), move_in_date: month(1), adults: '1', has_co: 'no', first_name: 'Tim', last_name: 'Watkins', birth_date: '1996-04-27', id_type: 'DL 00000000', id_issuer: 'TX', phone: '409-555-0151', email: 'tim@example.com',
      us_citizen: 'yes', smokes: 'no', military: 'no', rented_before: 'no', voucher: 'no', needs_guarantor: 'no', home_street: '1 Main St', home_city: 'Beaumont', home_state: 'TX', home_zip: '77701', home_type: 'rent', home_since: '2015-01-01', home_notice: 'no', home_owes: 'no', has_prev: 'no',
      jail: 'no', prison: 'no', probation: 'no', parole: 'no', work_status: 'full', has_job: 'no', has_old_job: 'no', wants_parking: 'no', big_vehicle: 'no', insured: 'no', business: 'no',
      emergency_name: 'Jane Watkins', emergency_relationship: 'Sister', emergency_phone: '409-555-0152' } }, [paperOf('photo_id', 'Photo ID'), paperOf('income', 'Pay stub')]);
  });
  await step('nights', async () => {
    for (const [no, name] of [['109', 'The Blue Door'], ['110', 'The Green Door'], ['111', 'The Orchard'], ['112', 'The Willow']]) await addUnit({ unit_id: U[no], name, cleaner: 'Lucia' }, boss.id, day(-40));
    const stay = (no, from, to, guest) => addStay({ unit_id: U[no], start: day(from), end: day(to), site: 'Airbnb', guest }, boss.id);
    await stay('109', -3, -1, 'Sam Doe'); await stay('109', 1, 4, 'Kim Coe'); await stay('110', -1, 3, 'Pat Poe'); await stay('111', 2, 6, 'Lee Ray');
    await turnovers(T);
    await saidClean(U['111'], { cleaner: 'Lucia' }, boss.id);
    await hold(U['112'], { kind: 'monthly', who: 'Long stay' });
  });
  await step('calendar', async () => {
    for (const [title, n, time] of [['Pest control, all buildings', 1, '09:00'], ['Pool company visit', 3, '14:00'], ['Meet the painter at 102', -1, '11:00'], ['Rent reminders', 9, '10:00']]) await addNote({ title, date: day(n), time, building_id: pine }, P.mia);
  }, P.mia);
  await step('texts', async () => {
    const place = B['Pine Hill'].place;
    await saveSmsSettings({ sender: 'Pine Hill', quiet: { from: 0, to: 23 } });
    await db.prepare("INSERT INTO lease_settings (key, value) VALUES ('sms_ai', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ places: { [place]: { on: true, notes: '' } } }));
    const add = (phone, name, dir, body, ago, more = {}) => db.prepare("INSERT INTO sms_messages (direction, phone, name, body, status, kind, event, ai, place_id, read_at, created_at) VALUES (?, ?, ?, ?, ?, 'reply', ?, ?, ?, ?, ?)")
      .run(dir, phone, name, body, dir === 'in' ? 'received' : 'delivered', more.event || null, more.ai || null, place, more.read ? now : null, now - ago);
    await add('+14095550161', 'Pat Doe', 'in', 'Hi, do you have a 2 bedroom open?', 600_000, { ai: 'answered', read: true });
    await add('+14095550161', 'Pat Doe', 'out', 'Pine Hill: Yes, we have a 2 bedroom open now. You can ask the office for a tour.\nThis is an automated assistant. Text PERSON to reach the office.', 590_000, { event: 'ai' });
    await add('+14095550161', 'Pat Doe', 'in', 'PERSON', 200_000, { ai: 'handed' });
    await add('+14095550161', 'Pat Doe', 'out', 'Pine Hill: Thanks for your message. A person from our office will answer you here.', 195_000, { event: 'ai' });
    await db.prepare("INSERT INTO sms_talks (phone, mode, why, note, at) VALUES ('+14095550161', 'person', 'asked', 'Wants to talk about the 2 bedroom.', ?) ON CONFLICT (phone) DO NOTHING").run(now - 195_000);
  });
  await step('tenant portal', async () => {
    const account = await db.prepare("INSERT INTO portal_accounts (tenant_id, email, status, password_hash) VALUES (?, 'ann@example.com', 'active', ?) RETURNING *").get(L['101'].tenant_id, await hashPassword(randomUUID()));
    await sendRequest(account, { kind: 'question', subject: 'Parking', message: 'Can I have a second parking spot from next month?' }, T);
    await addAnnouncement({ title: 'Pest control tomorrow', body: 'They come to every building between 9 and 11.', place_id: B['Pine Hill'].place }, P.mia);
  });
  await step('papers', async () => {
    await addBookingDoc(L['107'].id, { title: 'Signed lease', category: 'lease' }, paper('Signed lease'), P.mia);
    for (const title of ['Signed lease', 'House rules']) { const d = await addBookingDoc(L['101'].id, { title, category: 'lease' }, paper(title), P.mia); await shareDocument(d.id, true, P.mia); }
    await addArchive({ unit_id: U['102'], tenant_name: 'Gina Moss', start_date: month(-30), end_date: before(month(-6)), rent_amount: 990, security_deposit: 250, ended_how: 'moved_out', notes: 'Left the apartment clean' }, boss.id);
  }, P.mia);
  await step('accounts', async () => {
    for (const [kind, id, name, type] of [['Account', 'B1', 'Operating account', 'Bank'], ['Account', 'E1', 'Repairs and maintenance', 'Expense'], ['Account', 'E2', 'Utilities', 'Expense'], ['Vendor', 'V1', 'Joe Plumbing', null], ['Vendor', 'V2', 'City Water', null]]) await db.prepare('INSERT INTO qb_lists (kind, list_id, name, full_name, type) VALUES (?, ?, ?, ?, ?)').run(kind, id, name, name, type);
    const spend = (n, vendor_list_id, account_list_id, amount, memo) => createExpense({ paid_on: day(-n), vendor_list_id, pay_from: 'B1', memo, building_id: pine, lines: [{ account_list_id, amount, memo }] }, null, boss.id, T);
    await spend(4, 'V1', 'E1', 185, 'Water heater, unit 104'); await spend(11, 'V2', 'E2', 412.6, 'Water, all buildings'); await spend(19, 'V1', 'E1', 95, 'Kitchen faucet, unit 101');
    await createRepeat({ vendor_list_id: 'V2', pay_from: 'B1', account_list_id: 'E2', amount: 410, day: 12, memo: 'Water', building_id: pine }, boss.id, T);
  });
  await step('where they are', async () => {
    const at = Math.floor(now / 1000);
    const [HERE, SHOP] = [[30.0802, -94.1266], [30.0941, -94.1412]];
    const spot = (name, lat, lng, radius) => db.prepare("INSERT INTO prop_spots (building_id, name, lat, lng, radius, how, looked_at) VALUES (?, ?, ?, ?, ?, 'map', ?) ON CONFLICT DO NOTHING").run(pine, name, lat, lng, radius, at);
    await spot('', ...HERE, 200); await spot('Office', HERE[0] + 0.0007, HERE[1] + 0.0009, 30);
    const put = (who, lat, lng, from, to, moving = 0.6) => db.prepare('INSERT INTO staff_points (user_id, lat, lng, accuracy, at, until, moved, felt) VALUES (?, ?, ?, 9, ?, ?, ?, ?)').run(who, lat, lng, from, to, Math.round((to - from) * moving), to - from);
    const go = async (who, a, b, from, minutes) => { for (let i = 0; i < minutes; i++) await put(who, a[0] + ((b[0] - a[0]) * i) / minutes, a[1] + ((b[1] - a[1]) * i) / minutes, from + i * 60, from + i * 60 + 50, 1); };
    const t = at - 4 * 3600;
    await put(P.lucia, ...HERE, t, t + 95 * 60); await go(P.lucia, HERE, SHOP, t + 96 * 60, 9); await put(P.lucia, ...SHOP, t + 106 * 60, t + 131 * 60, 0.3);
    await go(P.lucia, SHOP, HERE, t + 132 * 60, 8); await put(P.lucia, HERE[0] + 0.0003, HERE[1] - 0.0004, t + 141 * 60, at - 20);
    await put(P.sam, HERE[0] - 0.0005, HERE[1] + 0.0006, at - 3000, at - 30, 0.4);
    const is = db.prepare("INSERT INTO staff_locations (user_id, state, lat, lng, accuracy, at, said_at, moved_at) VALUES (?, 'on', ?, ?, 9, ?, ?, ?)");
    await is.run(P.lucia, HERE[0] + 0.0003, HERE[1] - 0.0004, at - 20, at - 20, at - 20); await is.run(P.sam, HERE[0] - 0.0005, HERE[1] + 0.0006, at - 30, at - 30, at - 600);
  });
  await step('the office', async () => {
    const { id: riley } = await db.prepare('INSERT INTO agents (user_id, name, icon, color, persona, starters) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').get(boss.id, 'Riley', 'bot', 'blue',
      'You are Riley, a calm, clear and friendly assistant in the office of a company that rents out apartments in Texas. You help with everyday questions, letters to tenants, planning the week and the work of a property manager.',
      JSON.stringify(['Who is behind on rent?', 'Write a letter about quiet hours', 'What is open for me today?']));
    for (const who of Object.values(P)) await db.prepare("INSERT INTO agent_assignments (agent_id, user_id, mode, is_primary) VALUES (?, ?, 'chat', true)").run(riley, who);
    await createTodo(boss.id, { text: 'Call Marcus Hill about last month', remind_at: null });
    await createTodo(boss.id, { text: 'Sign the contract with the pool company', remind_at: null });
    await createRoutine(boss.id, { text: 'Walk the property with the manager', every: 1, unit: 'week' });
    await createChecklist(boss.id, { title: 'Opening the office', description: '', kind: 'daily', items: ['Lights and heating', 'Read the messages', 'Look at today\'s work orders'] });
    await addResponsibility(boss, P.mia, { title: 'Move-ins at Pine Hill', body: 'Walk the apartment with the new tenant and take the photos the same day.' });
  });
  await step('team chat', async () => {
    const chat = async (other, lines) => {
      const key = `${Math.min(boss.id, other)}:${Math.max(boss.id, other)}`;
      const { id } = await db.prepare("INSERT INTO dm_chats (kind, direct_key, created_by) VALUES ('direct', ?, ?) RETURNING id").get(key, boss.id);
      await db.prepare('INSERT INTO dm_members (chat_id, user_id) VALUES (?, ?), (?, ?)').run(id, boss.id, id, other);
      for (const [who, body] of lines) await db.prepare("INSERT INTO dm_messages (chat_id, user_id, kind, body) VALUES (?, ?, 'text', ?)").run(id, who, body);
    };
    await chat(P.mia, [[boss.id, 'Is 102 ready to show tomorrow?'], [P.mia, 'Yes. The painter finished today, and the keys are in the office.']]);
    await chat(P.sam, [[P.sam, 'The part for the dishwasher in 104 comes on Thursday.']]);
  });
  return missing;
}
