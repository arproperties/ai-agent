import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, closeDb, db } from './helpers/db.js';
import { addTenant, listTenants, createBooking } from '../server/leasing.js';
import { create } from '../server/properties.js';
import { cleanRow, planImport, importTenants, undoImport, readTenantFiles, parseRows } from '../server/tenantImport.js';

test.after(() => closeDb());

const row = (tenant, contacts = tenant, account = '1', extra = {}) => ({ tenant, contacts, account, unit: '', email: '', phone: '', cut: false, company: false, ...extra });
const one = (r, existing = []) => planImport([r], existing)[0];

test('Rent Manager tags come out of the name and are kept in the notes', () => {
  const c = cleanRow(row('HENRY FOX M2M', 'HENRY FOX M2M', '4146'));
  assert.equal(c.name, 'HENRY FOX', 'kept in the capitals Rent Manager writes');
  assert.match(c.notes, /M2M/);
  assert.equal(cleanRow(row('DIANE M2M HUD HAR', 'DIANE HARPER')).name, 'DIANE HARPER', 'a cut-off name is finished from Contacts');
  assert.equal(cleanRow(row('Samantha ABP/75 Walke', 'Samantha Walker')).name, 'Samantha Walker');
  assert.equal(cleanRow(row('Marianne (LEGACY) S', 'Marianne Slater')).name, 'Marianne Slater');
  assert.equal(cleanRow(row('DREW (THIRD) KING', 'DREW KINGSLEY')).name, 'DREW KINGSLEY');
  assert.equal(cleanRow(row('Wendy Prescott  WDC', 'Wendy Prescott')).name, 'Wendy Prescott');
  assert.equal(cleanRow(row('Warren M2M Lambert', 'Warren Lambert JR')).name, 'Warren Lambert JR');
  assert.equal(cleanRow(row('GEORGE MCGUIRE')).name, 'GEORGE MCGUIRE');
  assert.match(cleanRow(row('Deborah (HUD) Reyes', 'Deborah Reyes')).notes, /HUD/);
});

test('a name cut off in the list is finished from Contacts, even where the last letter was misread', () => {
  assert.equal(cleanRow(row('ANNABELLE STRICK...', 'ANNABELLE STRICKER, J...')).name, 'ANNABELLE STRICKER');
  assert.equal(cleanRow(row('GEORGE M2M WOODI', 'GEORGE WOODLEY')).name, 'GEORGE WOODLEY', 'the column is full, so WOODI is WOODL cut off');
  assert.equal(one(row('GEORGE M2M WOODI', 'GEORGE WOODLEY')).status, 'new');
  assert.equal(one(row('PETER LENDRIX', 'PETER LENDRICKS')).name, 'PETER LENDRIX', 'the Tenant column wins over Contacts');
  assert.equal(one(row('Evelyn Novak', 'Cole Randy Novak, Evelyn...')).status, 'new', 'she is the second contact');
  const co = one(row('CONTINENTAL SERVI...', 'CONTINENTAL SERVICE SO...', '5172', { company: true }));
  assert.deepEqual([co.name, co.status], ['CONTINENTAL SERVICE SO', 'check'], 'both columns cut off');
  assert.equal(one(row('ALFONSO FF ABP/75', 'MILES CABRERA, ALFONS')).status, 'check', 'a person with no surname is looked at, not skipped');
  assert.equal(one(row('Jason Hobson', 'Meredith Hobson, Jason Hobso...', '5804', { cut: true })).status, 'new', 'the name is whole in the Tenant column');
  assert.equal(cleanRow(row('Benjamen Peter (Lega', 'Benjamen Peter')).name, 'Benjamen Peter', 'a tag cut off by the column');
  assert.equal(cleanRow(row('Warren M2M Lambert.', 'Warren Lambert JR')).name, 'Warren Lambert JR');
  assert.deepEqual(parseRows('[["MARTIN STANFORD","Martin Stanford","GSL 109 4950",0,0]]')[0].account, '4950', 'the unit read into the account cell is dropped');
});

test('the Tenant column is the name; other people in Contacts go to the notes', () => {
  const c = cleanRow(row('Caroline Becker', 'Meredith Ellington, Caroline Be'));
  assert.equal(c.name, 'Caroline Becker');
  assert.match(c.notes, /Meredith Ellington/);
  assert.doesNotMatch(c.notes, /Caroline/);
});

test('rows that are not a person are skipped, unclear ones are checked', () => {
  for (const n of ['AIRBNB 1', 'AIRBNB NIGHTLY', 'FF', 'HECTOR EMP', 'HENRY EMPLOYEE', 'JOEL AIRBNB', 'STEVEN - MAINTAINCE']) {
    assert.equal(one(row(n, n)).status, 'skip', n);
  }
  const reed = one(row('JACK REED', 'judy reed'));
  assert.deepEqual([reed.status, reed.name], ['new', 'JACK REED'], 'the Tenant column is the account holder; Contacts is secondary');
  assert.match(reed.notes, /Also on the account: judy reed/);
  assert.equal(one(row('PETER LENDRIX', 'PETER LENDRICKS')).status, 'new');
  assert.equal(one(row('Stanley *SEE NOTE*', 'Victor Russel')).status, 'check');
  assert.equal(one(row('Denise Kemper - Balance', 'Denise Kemper - Balance')).status, 'check');
  assert.equal(one(row('TIMOTHY SANDERS', '', '7023', { cut: true })).status, 'check', 'the reader saw it cut off');
  const ok = one(row('CHRIS TANNER', 'CHRIS TANNER', '4033'));
  assert.deepEqual([ok.status, ok.pick, ok.name, ok.accounts], ['new', true, 'CHRIS TANNER', ['4033']]);
  assert.equal(one(row('Alan Brown')).pick, true);
  assert.equal(one(row('Stanley *SEE NOTE*', 'Victor Russel')).pick, false, 'only clear new rows start ticked');
});

test('the same person on several accounts is one tenant; companies are companies', () => {
  const plan = planImport([
    row('DREW (THIRD) KING', 'DREW KINGSLEY', '4240'), row('DREW (PRIMARY) KI', 'DREW KINGSLEY', '4241'),
    row('Natalie Moran', 'Natalie Moran', '5828'), row('Natalie Moran', 'Natalie Moran', '6274'),
    row('CONTINENTAL SERVI', 'CONTINENTAL SERVICE SO', '5172', { company: true }), row('CONTINENTAL SERVI', 'CONTINENTAL SERVICE SO', '5173', { company: true }),
  ], []);
  assert.equal(plan.length, 3);
  assert.deepEqual(plan[0].accounts, ['4240', '4241']);
  assert.deepEqual(plan[1].accounts, ['5828', '6274']);
  assert.equal(plan[2].kind, 'company');
  assert.deepEqual(plan[2].accounts, ['5172', '5173']);
});

test('a tenant already on file is not added again, by account number or by name', () => {
  const existing = [{ id: 7, full_name: 'Chris Tanner', old_account: null }, { id: 8, full_name: 'Someone Else', old_account: '4034' }];
  const chris = one(row('CHRIS TANNER', 'CHRIS TANNER', '4033'), existing);
  assert.deepEqual([chris.status, chris.tenant_id, chris.fill], ['update', 7, { accounts: ['4033'] }], 'found by name, and given the account number it lacked');
  assert.equal(one(row('DANIEL ROE', 'DANIEL ROE', '4034'), existing).status, 'exists');
});

test('the reader\'s reply is taken apart safely', () => {
  assert.deepEqual(parseRows('here {"rows":[["CHRIS TANNER","CHRIS TANNER","4033",0,0],["", "", "", 0, 0],["CONTINENTAL SERVI","CONTINENTAL SERVICE SO",5172,1,1]]}'),
    [row('CHRIS TANNER', 'CHRIS TANNER', '4033'), row('CONTINENTAL SERVI', 'CONTINENTAL SERVICE SO', '5172', { cut: true, company: true })]);
  assert.deepEqual(parseRows('nonsense'), []);
});

test('every file is read, and one that fails says so without losing the others', async () => {
  const files = [
    { buffer: Buffer.from('a'), mimetype: 'image/png', originalname: 'p1.png' },
    { buffer: Buffer.from('b'), mimetype: 'image/png', originalname: 'p2.png' },
    { buffer: Buffer.from('Tenant,Contacts,Account #\nDANIEL ROE,DANIEL ROE,4034\n'), mimetype: 'text/csv', originalname: 'list.csv' },
    { buffer: Buffer.from('x'), mimetype: 'application/zip', originalname: 'x.zip' },
  ];
  let calls = 0;
  const read = async (content) => {
    calls += 1;
    if (content.some((b) => b.type === 'text' && b.text.includes('DANIEL ROE'))) return '{"rows":[["DANIEL ROE","DANIEL ROE","4034",0,0]]}';
    if (content[0].source.data === Buffer.from('b').toString('base64')) throw new Error('boom');
    return '{"rows":[["CHRIS TANNER","CHRIS TANNER","4033",0,0]]}';
  };
  const kept = new Map();
  const saved = { get: async (h) => kept.get(h), set: async (h, rows) => { kept.set(h, rows); } };
  const got = await readTenantFiles(files, { read, saved });
  assert.equal(calls, 3, 'a zip is not sent to be read');
  assert.deepEqual(got.rows.map((r) => r.tenant), ['CHRIS TANNER', 'DANIEL ROE']);
  assert.deepEqual(got.failed.sort(), ['p2.png', 'x.zip']);

  // The same files again: what was read is not read (or paid for) twice; the one that failed is tried again.
  const again = await readTenantFiles(files, { read, saved });
  assert.equal(calls, 4, 'only p2.png is sent again');
  assert.deepEqual(again.rows.map((r) => r.tenant), ['CHRIS TANNER', 'DANIEL ROE']);
});

test('a reading is kept in the database, so the same file is not paid for after a restart', async () => {
  await reset();
  const file = { buffer: Buffer.from('page one'), mimetype: 'image/png', originalname: 'p1.png' };
  let calls = 0;
  const read = async () => { calls += 1; return '{"rows":[["CHRIS TANNER","CHRIS TANNER","4033",0,0]]}'; };
  await readTenantFiles([file], { read });
  const second = await readTenantFiles([{ ...file, originalname: 'renamed.png' }], { read });
  assert.equal(calls, 1, 'the same picture under another name is the same file');
  assert.equal(second.rows[0].account, '4033');
  await readTenantFiles([{ ...file, buffer: Buffer.from('page two') }], { read });
  assert.equal(calls, 2, 'a different file is read');
});

test('importing saves the ticked tenants with their account numbers, and undo takes back only that batch', async () => {
  await reset();
  const before = await addTenant({ full_name: 'Kept Tenant' });
  const plan = planImport([row('CHRIS TANNER', 'CHRIS TANNER', '4033'), row('DREW (THIRD) KING', 'DREW KINGSLEY', '4240'), row('DREW (PRIMARY) KI', 'DREW KINGSLEY', '4241'),
    row('CONTINENTAL SERVI', 'CONTINENTAL SERVICE SO', '5172', { company: true })], await listTenants());
  const r = await importTenants(plan.map((p) => ({ ...p, name: p.name === 'CHRIS TANNER' ? 'Christopher Tanner' : p.name })), null);
  assert.equal(r.added, 3);
  const t = await listTenants();
  const chris = t.find((x) => x.full_name === 'Christopher Tanner');
  assert.equal(chris.old_account, '4033', 'a name fixed in the preview is the one saved');
  assert.equal(t.find((x) => x.full_name === 'DREW KINGSLEY').old_account, '4240, 4241');
  assert.equal(t.find((x) => x.kind === 'company').full_name, 'CONTINENTAL SERVICE SO');
  assert.equal((await listTenants('4241')).length, 1, 'the old account number can be searched');
  const legacy = planImport([row('Marianne (LEGACY) S', 'Marianne Slater', '5299')], await listTenants());
  assert.equal(legacy[0].housing_authority, 'Legacy');
  assert.equal(one(row('Benjamen Peter (Lega', 'Benjamen Peter')).housing_authority, 'Legacy', 'the tag cut off by the column');
  assert.equal(one(row('Deborah (HUD) Reyes', 'Deborah Reyes')).housing_authority, null, 'HUD does not say which authority');
  await importTenants(legacy, null);
  const [leo] = await listTenants('legacy');
  assert.deepEqual([leo.full_name, leo.housing, leo.housing_authority], ['Marianne Slater', true, 'Legacy'], 'saved as a Legacy housing tenant, and found through the notes');
  await db.prepare("DELETE FROM lease_tenants WHERE full_name = 'Marianne Slater'").run();

  const again = await importTenants(plan, null);
  assert.deepEqual([again.added, again.skipped], [0, 3], 'importing the same list twice adds no one');

  // A tenant who has a lease by now is kept on undo.
  const c = await create('company', { name: 'A' });
  const b = await create('building', { name: 'Tower' }, c.id);
  const u = await create('unit', { unit_no: '101' }, b.id);
  await createBooking({ unit_id: u.id, tenant_id: chris.id, start_date: '2026-11-01', end_date: '2026-11-30', rent_amount: 900 });
  const undone = await undoImport(r.batch);
  assert.deepEqual([undone.removed, undone.kept], [2, 1]);
  assert.deepEqual((await listTenants()).map((x) => x.full_name).sort(), ['Christopher Tanner', 'Kept Tenant']);
  assert.ok(before.id);
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM lease_tenants').get()).n), 2);
});

test('a list with emails and phones: new tenants get them, tenants on file get only what they lack', async () => {
  const rows = parseRows('{"rows":[["JOANNE FARROW","JOANNE FARROW","4045","JOANNEFARROW@EXAMPLE.COM","(409)555-0171",0,0],["Luke Stonebriar - MTM","Luke Stonebriar","6397","STONEBRIARLUKE@EXAMPLE.COM","1(409)555-0178",0,0],["CHRIS TANNER","CHRIS TANNER","4033","","",0,0],["Natalie Moran","Natalie Moran","6274","morannatalie@example.com","(409)555-0136",0,0],["OLD READING","OLD READING","9",0,0]]}');
  assert.deepEqual(rows.map((r) => [r.email, r.phone]), [['joannefarrow@example.com', '(409)555-0171'], ['stonebriarluke@example.com', '1(409)555-0178'], ['', ''], ['morannatalie@example.com', '(409)555-0136'], ['', '']], 'a reading made before emails were asked for still parses');

  await reset();
  const kept = await addTenant({ full_name: 'Natalie Moran', phone: '409-000-0000' });
  await db.prepare("UPDATE lease_tenants SET old_account = '5828' WHERE id = ?").run(kept.id);
  const plan = planImport(rows, await listTenants());
  const luke = plan.find((p) => p.name === 'Luke Stonebriar');
  assert.deepEqual([luke.status, luke.tags, luke.phone], ['new', ['M2M'], '409-555-0178'], '"- MTM" is the month-to-month tag, not a luke to look at');
  const natalie = plan.find((p) => p.name === 'Natalie Moran');
  assert.deepEqual([natalie.status, natalie.pick, natalie.fill], ['update', true, { email: 'morannatalie@example.com', accounts: ['6274'] }], 'her phone is kept; the email and the second account are added');

  const r = await importTenants(plan.filter((p) => p.pick), null);
  assert.deepEqual([r.added, r.updated], [4, 1]);
  const all = await listTenants();
  const c = all.find((t) => t.id === kept.id);
  assert.deepEqual([c.phone, c.email, c.old_account], ['409-000-0000', 'morannatalie@example.com', '5828, 6274']);
  const joanne = all.find((t) => t.full_name === 'JOANNE FARROW');
  assert.deepEqual([joanne.phone, joanne.email], ['409-555-0171', 'joannefarrow@example.com']);

  const again = planImport(rows, await listTenants());
  assert.ok(again.filter((p) => !['skip'].includes(p.status)).every((p) => p.status === 'exists'), 'once filled in, the same list has nothing left to add');
});

test('the unit goes into the notes, for new tenants and for those already on file', async () => {
  const rows = parseRows('{"rows":[["CHRIS TANNER","CHRIS TANNER","4033","GSL 101","","",0,0],["DREW (THIRD) KINGSLEY","DREW KINGSLEY","4240","GSL 409","","",0,0],["DREW (PRIMARY) KINGSLEY","DREW KINGSLEY","4241","GSL 411","drew.kingsley@example.com","(405)555-0143",0,0],["OWEN MERCER","OWEN MERCER","4188","GSL 312 WDC*","OWENM01@EXAMPLE.COM","(409)555-0180",0,0]]}');
  assert.deepEqual(rows.map((r) => r.unit), ['GSL 101', 'GSL 409', 'GSL 411', 'GSL 312 WDC']);
  assert.equal(rows[2].email, 'drew.kingsley@example.com', 'the email still lands in its place after the unit');

  await reset();
  const chris = await addTenant({ full_name: 'CHRIS TANNER', notes: 'Pays on the 5th.' });
  await db.prepare("UPDATE lease_tenants SET old_account = '4033' WHERE id = ?").run(chris.id);
  const plan = planImport(rows, await listTenants());
  const drew = plan.find((p) => p.name === 'DREW KINGSLEY');
  assert.match(drew.notes, /Unit in Rent Manager: GSL 409, GSL 411\./);
  const c = plan.find((p) => p.name === 'CHRIS TANNER');
  assert.deepEqual([c.status, c.fill], ['update', { units: ['GSL 101'] }]);

  await importTenants(plan.filter((p) => p.pick), null);
  const saved = (await listTenants()).find((t) => t.id === chris.id);
  assert.equal(saved.notes, 'Pays on the 5th. Unit in Rent Manager: GSL 101.', 'added after what staff wrote, never over it');
  assert.equal((await listTenants('gsl 312')).length, 1, 'a tenant can be found by unit');
  const again = planImport(rows, await listTenants());
  assert.ok(again.every((p) => p.status === 'exists'), 'the unit is not added twice');
});
