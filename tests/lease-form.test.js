import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { reset, closeDb, db } from './helpers/db.js';
import { DATA_DIR } from '../server/config.js';
import { create } from '../server/properties.js';
import { createBooking, updateBooking, bookingDocs, bookingPayments, getBooking, listBookings } from '../server/leasing.js';
import { saveSettings } from '../server/leasingAlerts.js';
import { contractRow, renderContract, fileContract, keepPaperTerms } from '../server/leaseContract.js';
import { cleanTerms, saveDefaults } from '../server/leaseTerms.js';
import { FORM, PLACES, browserOf, formPages, paper, savePaper } from '../server/leaseForm.js';
import { householdOf, isMinor, peopleOf } from '../server/leasePeople.js';
import { cancelSigning, sendForSigning, signingOf, signingPage, signingPdf, signLease } from '../server/leaseSigning.js';
import { onLeaseSigned, textSigningLink } from '../server/smsAuto.js';
import { formOf, SEP } from '../server/inspectionForm.js';
import { encrypt } from '../server/secrets.js';
import { actionFor } from '../server/actions.js';
import { needed } from '../server/modules.js';

// The staff's lease paper, Lease Form V13 (server/leaseForm.js). The paper itself is not in the repository, so these
// tests type on 27 blank pages of its size: all that is read back is what the app wrote.
process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
const { PDFDocument } = await import('pdf-lib');
const { extractText } = await import('unpdf');
const FILE = `${DATA_DIR}/leasing/lease-form-v13.pdf`;
const blank = await PDFDocument.create();
for (let k = 0; k < 27; k++) blank.addPage([612, 1008]);
const PAPER = Buffer.from(await blank.save());
const REAL = FORM.sha256;
const use = () => { FORM.sha256 = createHash('sha256').update(PAPER).digest('hex'); savePaper(PAPER); };
const away = () => { rmSync(FILE, { force: true }); FORM.sha256 = REAL; };
test.beforeEach(away);
test.after(() => { away(); return closeDb(); });

async function lease(extra = {}, { deposit = 250 } = {}) {
  await reset();
  const c = await create('company', { name: 'Gates Holdings LLC', address: '100 Main St', city: 'Beaumont', state: 'TX', zip: '77701' });
  const b = await create('building', { name: 'The Gates', address: '2440 Hwy 326 S', city: 'Sour Lake', emirate: 'Texas', zip: '77659' }, c.id);
  const u = await create('unit', { unit_no: '601' }, b.id);
  await saveDefaults({ owner_name: 'GSL Owner LLC', office_phone: '409-555-0100', late_initial: 50, late_daily: 5 });
  return createBooking({ unit_id: u.id, start_date: '2027-01-15', end_date: '2028-01-31', rent_amount: 1050, security_deposit: deposit, payment_frequency: 'monthly', prorate: 'second',
    tenant: { full_name: 'Jane Example', phone: '4095550101' }, ...extra });
}
const textOf = async (bytes) => (await extractText(new Uint8Array(bytes), { mergePages: false })).text;
const flat = (s) => s.replace(/\s+/g, ' '); // the words, however they fell on the lines
const tokenOf = async (id) => (await db.prepare("SELECT token FROM lease_signings WHERE booking_id = ? AND status = 'sent'").get(id)).token;
const apply = async (id, answers) => {
  const p = await db.prepare("INSERT INTO lease_prospects (full_name, booking_id) VALUES ('Jane Example', ?) RETURNING id").run(id);
  await db.prepare('INSERT INTO lease_applications (submit_key, full_name, answers_enc, prospect_id, agreed, signature) VALUES (?, ?, ?, ?, ?, ?)').run(`k${id}`, 'Jane Example', encrypt(JSON.stringify(answers)), p.id, '{}', 'x');
};
const HOUSE = { has_co: 'yes', co_applicants: [{ name: 'John Example', email: 'john@example.com' }], occupants: [{ name: 'jane  example', birth_date: '1990-01-01' }, { name: 'Lily Example', birth_date: '2015-05-01' }, { name: 'Rosa Example', birth_date: '1955-01-01' }],
  has_job: 'yes', job_phone: '4095550140', vehicles: [{ year: '2019', make: 'Toyota', model: 'Camry', color: 'Silver', plate: 'ABC1234', state: 'TX' }],
  emergency_name: 'Mary Sample', emergency_relationship: 'Mother', emergency_phone: '4095550120', insured: 'no', insurer: 'Old Mutual' };

test('until the paper is on the server leases are made as before; only the paper the places were read from is taken', async () => {
  const bk = await lease();
  assert.equal(paper(), null);
  assert.throws(() => savePaper(PAPER), (e) => e.status === 400 && /not the lease form/.test(e.message));
  assert.throws(() => savePaper(Buffer.alloc(0)), /not the lease form/);
  const old = await renderContract(await contractRow(bk.id));
  assert.deepEqual([old.pages.length, old.form], [21, null]);
  use();
  const now = await renderContract(await contractRow(bk.id));
  assert.deepEqual([now.pages.length, now.form, now.name], [24, FORM.key, old.name]);
});

test('its pages: no Animal Addendum without an animal, the lease alone for a renewal, the certificate only once signed', () => {
  const p = (terms, renewed_from) => formPages({ terms, renewed_from });
  assert.deepEqual([p({}).includes(22), p({ pets: [{ name: 'Rex' }] }).includes(22)], [false, true]);
  assert.deepEqual(p({ pets: [{ name: 'Rex' }] }, 7), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(!p({}).includes(25) && !p({}).includes(26));
});

test('what is typed on it: the parties, the place, the rent, the late fees, the charges and the household from the application', async () => {
  use();
  const bk = await lease({ fees: [{ label: 'Trash', amount: 25, repeats: true }, { label: 'Water & sewer', amount: 45, repeats: true }, { label: 'Admin fee', amount: 150 }] });
  await apply(bk.id, HOUSE);
  const { bytes } = await renderContract(await contractRow(bk.id));
  const t = await textOf(bytes);
  for (const said of ['Jane Example', 'John Example', 'Lily Example', 'GSL Owner LLC', '2440 Hwy 326 S', 'Sour Lake', 'TX', '77659', '01/15/2027', '01/31/2028', '1,050.00', '575.81', '250.00', '50.00', '5.00', '10', '3rd', '25.00', 'Water & sewer', '45.00']) assert.ok(t[0].includes(said), `page 1: ${said}`);
  assert.match(t[7], /ONE-TIME CHARGE: ADMIN FEE \$150\.00\./);
  assert.match(flat(t[7]), /GSL Owner LLC, doing business as The Gates\. Managed by our on-site office, 2440 Hwy 326 S, Sour Lake, TX 77659,/);
  assert.match(t[15], /409-555-0100/);
  assert.match(t[22], /Toyota Camry/); // no Animal Addendum, so Resident Information is one page earlier
  for (const said of ['Mary Sample', 'Mother', 'ABC1234 TX', 'Lily Example', 'Minor', 'Rosa Example', 'john@example.com']) assert.ok(t[22].includes(said), said);
  assert.doesNotMatch(t[22], /Old Mutual/, 'an insurer they no longer have');
});

test("the staff's own amounts are on it when the property's settings say nothing, and the settings win when they do", async () => {
  use();
  const bk = await lease({ prorate: null });
  const first = async () => (await textOf((await renderContract(await contractRow(bk.id))).bytes));
  const own = await first();
  for (const said of ['30.00', '100.00', '10.00', '100,000.00']) assert.ok(own[0].includes(said), said);
  assert.equal(own[0].split('50.00').length - 1 >= 4, true, 'the late fee, the insurance charge, the utility fee and the deposit of 250.00');
  await saveDefaults({ owner_name: 'The Gates', notice_address: '9 Office Rd, Sour Lake, TX 77659', returned_fee: 25, insurance_charge: 41, electric_charge: 42 });
  const set = await first();
  for (const said of ['25.00', '41.00', '42.00']) assert.ok(set[0].includes(said), said);
  assert.doesNotMatch(set[0], /30\.00/);
  assert.match(flat(set[7]), /The Gates\. Managed by our on-site office, 9 Office Rd, Sour Lake, TX 77659,/, 'an owner of the same name does business as nothing else');
});

test('the special provisions have two lines left: one that is too long goes on to the second', async () => {
  use();
  const fees = [{ label: 'Key copy', amount: 10 }, { label: 'Administration Fee', amount: 150 }, { label: 'Mailbox lock', amount: 20 }];
  const bk = await lease({ fees });
  const said = async (id) => flat((await textOf((await renderContract(await contractRow(id))).bytes))[7]);
  assert.match(await said(bk.id), /ONE-TIME CHARGES: ADMINISTRATION FEE \$150\.00, KEY COPY \$10\.00, MAILBOX LOCK \$20\.00\./);
  const week = await lease({ fees, rent_amount: 495, rent_period: 'week', payment_frequency: 'weekly', prorate: null });
  assert.match(await said(week.id), /RENT IS \$495\.00 A WEEK, .* ONE-TIME CHARGES: ADMINISTRATION FEE \$150\.00/);
});

test('rent by the week is said as that, with the days it is due', async () => {
  use();
  const bk = await lease({ rent_amount: 495, rent_period: 'week', payment_frequency: 'weekly', prorate: null });
  const t = await textOf((await renderContract(await contractRow(bk.id))).bytes);
  assert.match(t[0], /495\.00 a week/);
  assert.match(flat(t[7]), /RENT IS \$495\.00 A WEEK, DUE 01\/15\/2027 AND EVERY 7 DAYS AFTER\./);
});

test('who else is on the lease comes from the application, is kept on the lease, and staff can put it right', async () => {
  use();
  const bk = await lease();
  await apply(bk.id, HOUSE);
  await fileContract(bk.id);
  assert.deepEqual((await getBooking(bk.id)).contract_terms.people, [{ name: 'John Example', signs: true, email: 'john@example.com' }, { name: 'Lily Example', minor: true }, { name: 'Rosa Example', signs: true }], 'the tenant is not listed twice, and whoever is 18 or older signs');
  assert.deepEqual(peopleOf({ occupants: [{ name: 'Ann' }, { name: 'Bo', birth_date: '2009-01-01' }] }, 'Jane', '2027-01-01'), [{ name: 'Ann' }, { name: 'Bo', signs: true }], 'an age not given is for staff to say');
  await updateBooking(bk.id, { contract_terms: { late_initial: 50, late_daily: 5, people: [] } });
  await fileContract(bk.id);
  assert.deepEqual((await contractRow(bk.id)).people, [], 'nobody else: the application does not bring them back');
  assert.deepEqual(peopleOf(null, 'Jane', '2027-01-01'), []);
  assert.deepEqual([isMinor('2009-01-02', '2027-01-01'), isMinor('2009-01-01', '2027-01-01'), isMinor('', '2027-01-01')], [true, false, null]);
  assert.deepEqual(householdOf(null), { work_phone: '', vehicles: [], emergency: [], insurer: '', policy_no: '' });
});

test("a lease on it is billed the late fees it says: up to 10 days, at most $100 or 10% of a month's rent; how far they go is never taken from the screen", async () => {
  use();
  const bk = await lease({ contract_terms: { late_initial: 50, late_daily: 5, late_days: 60, late_cap: 9999 } });
  assert.deepEqual((await getBooking(bk.id)).contract_terms, { late_initial: 50, late_daily: 5 });
  await fileContract(bk.id);
  assert.deepEqual((await getBooking(bk.id)).contract_terms, { late_initial: 50, late_daily: 5, late_days: 10, late_cap: 100 });
  await updateBooking(bk.id, { contract_terms: { late_initial: 50, late_daily: 5, pets: [{ name: 'Rex' }] } });
  assert.equal((await getBooking(bk.id)).contract_terms.late_days, 10, 'a change of its other terms keeps it');
  // None said anywhere: the paper's own rules print $50 and $5, so the lease has those.
  const none = await lease({ contract_terms: {} });
  await keepPaperTerms(none.id);
  assert.deepEqual((await getBooking(none.id)).contract_terms, { late_initial: 50, late_daily: 5, late_days: 10, late_cap: 100 });
  const never = await lease({ contract_terms: {}, no_late_fees: true });
  await keepPaperTerms(never.id);
  assert.equal((await getBooking(never.id)).contract_terms, null);
});

test('those late fees as billed: 50 then 5 a day for 10 days, and the most for one month', async () => {
  const late = async (id, day) => (await bookingPayments(id, day)).filter((r) => r.kind === 'late').map((r) => [r.label, r.amount]);
  const LIMITS = { late_days: 10, late_cap: 100 };
  const billed = async (extra, days) => {
    const bk = await lease({ start_date: '2026-09-01', end_date: '2027-08-31', prorate: null, ...extra }, { deposit: null });
    await db.prepare("UPDATE lease_bookings SET status = 'confirmed', contract_terms = ? WHERE id = ?").run(cleanTerms({ late_initial: 50, late_daily: 5 }, days), bk.id);
    await saveSettings({ latefee: { on: true } }, '2026-09-01');
    return bk.id;
  };
  const a = await billed({}, LIMITS);
  assert.deepEqual(await late(a, '2026-09-03'), []);
  assert.deepEqual(await late(a, '2026-09-04'), [['2026-09-01', 50]]);
  assert.deepEqual(await late(a, '2026-09-13'), [['2026-09-01', 95]]);
  assert.deepEqual(await late(a, '2026-09-30'), [['2026-09-01', 100]], 'ten days of 5, no more');
  assert.deepEqual(await late(await billed({ rent_amount: 800 }, LIMITS), '2026-09-30'), [['2026-09-01', 80]], '10% of the rent is less than $100');
  assert.deepEqual(await late(await billed({ rent_amount: 3000 }, LIMITS), '2026-09-30'), [['2026-09-01', 100]]);
  assert.deepEqual(await late(await billed({ rent_amount: 3000 }, null), '2026-09-30'), [['2026-09-01', 85]], 'a lease on the paper before: seven days');
  // By the week there is rent due more than once a month: all its late fees together stay within the month's most.
  const week = await late(await billed({ rent_amount: 495, rent_period: 'week', payment_frequency: 'weekly' }, LIMITS), '2026-09-30');
  assert.deepEqual(week, [['2026-09-01', 49.5], ['2026-09-08', 49.5], ['2026-09-15', 1]]);
});

test('signed on it: their signature on its lines, initials where it asks for them, and its certificate filled in at the end', async () => {
  use();
  const bk = await lease();
  await sendForSigning(bk.id);
  const token = await tokenOf(bk.id);
  await signLease(token, { name: 'Jane Example', initials: 'JE', agree: true }, { ip: '203.0.113.9', device: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' });
  const s = await db.prepare('SELECT * FROM lease_signings WHERE booking_id = ?').get(bk.id);
  assert.equal(s.form, FORM.key);
  const t = await textOf(readFileSync((await signingPdf(token)).path));
  assert.equal(t.length, 26, 'the 24 pages and the certificate');
  const count = (page, word) => t[page].split(word).length - 1;
  for (const page of [8, 9, 10, 12, 21, 22, 23]) assert.ok(count(page, 'Jane Example') >= 1 && count(page, 'GSL Owner LLC') >= 1, `page ${page + 1} is signed by both`);
  assert.ok(!/\bJE\b/.test(t[2]) && /\bJE\b/.test(t[14]), 'initials only where the paper has a line for them');
  assert.match(t[24], /203\.0\.113\.9/);
  assert.match(t[24], /Chrome 143 on Windows/);
  assert.match(t[24], /26, with this certificate/);
  assert.match(t[25], new RegExp(s.fingerprint));
  assert.match(t[25], /sent the documents for signing/);
  assert.doesNotMatch(t.join(' '), new RegExp(token), 'the key of the link is not in the paper');
});

const PEOPLE = [{ name: 'John Example', signs: true, phone: '4095550102' }, { name: 'Lily Example', minor: true }, { name: 'Rosa Example', signs: true }];
const tokensOf = async (id) => [await tokenOf(id), ...(await db.prepare("SELECT o.token FROM lease_signers o JOIN lease_signings s ON s.id = o.signing_id WHERE s.booking_id = ? AND s.status = 'sent' ORDER BY o.place").all(id)).map((r) => r.token)];
const shared = async () => {
  use();
  const bk = await lease({ contract_terms: { late_initial: 50, late_daily: 5, people: PEOPLE } });
  await sendForSigning(bk.id);
  return [bk, ...(await tokensOf(bk.id))];
};
const yes = (name, initials) => ({ name, initials, agree: true });

test('everyone who signs has a link of their own, and the lease is signed when the last of them has', async () => {
  const [bk, jane, john, rosa] = await shared();
  const sent = await signingOf(bk.id);
  assert.deepEqual(sent.signers.map((w) => [w.name, w.link]), [['Jane Example', `/sign/${jane}`], ['John Example', `/sign/${john}`], ['Rosa Example', `/sign/${rosa}`]], 'not the child');
  assert.equal(new Set([jane, john, rosa]).size, 3);
  const page = await signingPage(john);
  assert.deepEqual([page.tenant, page.status, page.waiting], ['John Example', 'sent', ['Jane Example', 'John Example', 'Rosa Example']]);
  await assert.rejects(signLease(john, yes('Jane Example', 'JE')), /as it is on the lease: John Example/, 'each signs for themselves');

  const first = await signLease(john, yes('John Example', 'JQ'), { ip: '203.0.113.7', device: 'Johns phone' });
  assert.deepEqual([first.status, first.waiting], ['waiting', ['Jane Example', 'Rosa Example']]);
  await assert.rejects(signLease(john, yes('John Example', 'JQ')), /already signed/);
  assert.deepEqual((await listBookings())[0].signature, { ...(await listBookings())[0].signature, state: 'sent', signed: 1, of: 3 });
  assert.equal((await bookingDocs(bk.id)).some((d) => d.title === 'Signed Lease Contract'), false, 'no signed copy yet');
  assert.equal((await getBooking(bk.id)).lease_sign_date, null);
  assert.equal((await signLease(jane, yes('Jane Example', 'JE'), { ip: '203.0.113.9' })).status, 'waiting');
  assert.deepEqual((await signingOf(bk.id)).signers.map((w) => !!w.link), [false, false, true], 'only the links still wanted are shown');

  assert.equal((await signLease(rosa, yes('Rosa Example', 'RE'), { ip: '203.0.113.5' })).status, 'signed');
  for (const token of [jane, john]) assert.equal((await signingPage(token)).status, 'signed', 'their own link shows it signed');
  const signed = (await bookingDocs(bk.id)).filter((d) => d.title === 'Signed Lease Contract');
  assert.equal(signed.length, 1);
  assert.match(signed[0].notes, /Signed online by Jane Example and John Example and Rosa Example/);
  assert.ok((await getBooking(bk.id)).lease_sign_date);
  assert.equal((await listBookings())[0].signature.state, 'signed');

  const t = await textOf(readFileSync((await signingPdf(john)).path));
  const count = (page, word) => t[page].split(word).length - 1;
  for (const page of [8, 9, 10, 21]) for (const name of ['Jane Example', 'John Example', 'Rosa Example']) assert.ok(count(page, name) >= 1, `page ${page + 1}: ${name}`);
  assert.match(t[14], /JE\s+JQ\s+RE/);
  assert.match(t[24], /signed by the 3 residents and the owner/);
  const last = flat(t[25]);
  assert.match(last, /Resident 2 John Example, initials JQ\. Signed .* From 203\.0\.113\.7/);
  assert.match(last, /Resident 3 Rosa Example, initials RE\./);
  assert.doesNotMatch(t.join(' '), new RegExp([jane, john, rosa].join('|')), 'no key of a link is in the paper');
});

test('the last two signing at the same moment make one signed copy', async () => {
  const [bk, jane, john, rosa] = await shared();
  await signLease(rosa, yes('Rosa Example', 'RE'));
  const both = await Promise.all([signLease(jane, yes('Jane Example', 'JE')), signLease(john, yes('John Example', 'JQ'))]);
  assert.ok(both.some((p) => p.status === 'signed'));
  assert.equal((await signingPage(jane)).status, 'signed');
  assert.equal((await bookingDocs(bk.id)).filter((d) => d.title === 'Signed Lease Contract').length, 1);
});

test('when no signed copy can be made the last signature is not kept: they press again', async () => {
  const [bk, jane, john, rosa] = await shared();
  await signLease(jane, yes('Jane Example', 'JE'));
  await signLease(john, yes('John Example', 'JQ'));
  rmSync(FILE, { force: true }); // its certificate cannot be added
  await assert.rejects(signLease(rosa, yes('Rosa Example', 'RE')));
  assert.deepEqual((await signingOf(bk.id)).signers.map((w) => !!w.signed_at), [true, true, false]);
  use();
  assert.equal((await signLease(rosa, yes('Rosa Example', 'RE'))).status, 'signed');
});

test('new links or none: all of the old ones stop, and everyone signs again', async () => {
  const [bk, jane, john] = await shared();
  await signLease(jane, yes('Jane Example', 'JE'));
  await sendForSigning(bk.id);
  await assert.rejects(signingPage(john), /no longer in use/);
  assert.deepEqual((await signingOf(bk.id)).signers.map((w) => !!w.signed_at), [false, false, false]);
  const again = await tokensOf(bk.id);
  await cancelSigning(bk.id);
  for (const token of again) await assert.rejects(signLease(token, yes('Rosa Example', 'RE')), /no longer in use/);
});

test('the link by text goes to the one it is for, and nobody is told it is signed before it is', async () => {
  const [bk, jane, john, rosa] = await shared();
  const [, two, three] = (await signingOf(bk.id)).signers;
  await assert.rejects(textSigningLink(bk.id, { manual: true, signer: 999999 }), /not on the lease that was sent/);
  await assert.rejects(textSigningLink(bk.id, { manual: true, signer: three.id }), /Rosa Example: there is no phone number/);
  const m = await textSigningLink(bk.id, { manual: true, signer: two.id }).catch((e) => e);
  if (m instanceof Error) assert.match(m.message, /John Example has not agreed to texts/, 'their own yes is asked for, not the tenant\'s');
  else { assert.match(m.body, new RegExp(john)); assert.doesNotMatch(m.body, new RegExp(jane)); }
  await signLease(rosa, yes('Rosa Example', 'RE'));
  assert.equal(await onLeaseSigned(rosa), undefined);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM sms_messages WHERE event = 'lease_signed'").get()).n, 0);
});

test('a renewal signed on it says which forms were not part of it', async () => {
  use();
  const bk = await lease();
  await db.prepare('UPDATE lease_bookings SET renewed_from = id WHERE id = ?').run(bk.id); // stands in for a lease it renews
  await sendForSigning(bk.id);
  const token = await tokenOf(bk.id);
  await signLease(token, { name: 'Jane Example', initials: 'JE', agree: true });
  const t = await textOf(readFileSync((await signingPdf(token)).path));
  assert.equal(t.length, 11);
  assert.match(t[9], /Not part of this lease/);
  assert.doesNotMatch(t[9], /Bed Bug Addendum, Mold/);
});

test('a lease sent on the paper before, and signed after the new one came, is signed in that one\'s places and keeps its late fees', async () => {
  const bk = await lease();
  await sendForSigning(bk.id);
  const token = await tokenOf(bk.id);
  use();
  await signLease(token, { name: 'Jane Example', initials: 'JE', agree: true });
  const t = await textOf(readFileSync((await signingPdf(token)).path));
  assert.equal(t.length, 22);
  assert.match(t[21], /Electronic Signature Record/);
  assert.equal((await getBooking(bk.id)).contract_terms.late_days, undefined);
});

test('a lease sent on a form that was replaced since is not signed in the wrong places: they are asked to get a new link', async () => {
  use();
  const bk = await lease();
  await sendForSigning(bk.id);
  const token = await tokenOf(bk.id);
  await db.prepare("UPDATE lease_signings SET form = 'lease-form-v6' WHERE booking_id = ?").run(bk.id);
  await assert.rejects(signLease(token, { name: 'Jane Example', initials: 'JE', agree: true }), (e) => e.status === 409 && /ask the office for a new link/.test(e.message));
  assert.equal((await db.prepare('SELECT status FROM lease_signings WHERE booking_id = ?').get(bk.id)).status, 'sent');
});

test('every line of an inspection has its place on the condition form', () => {
  const lines = formOf('3BR 2BA').flatMap(({ room, lines: l }) => l.map((x) => `${room}${SEP}${x}`));
  assert.deepEqual(lines.filter((a) => !PLACES.has(a)), []);
  assert.equal(browserOf('Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1'), 'Safari 19 on iPhone');
  assert.equal(browserOf(''), 'Unknown');
});

test('only a master sees or changes the paper, and putting it there counts as an edit', () => {
  assert.equal(actionFor('POST', '/leasing/lease-form'), 'edit');
  for (const m of ['GET', 'POST']) assert.deepEqual(needed(m, '/leasing/lease-form'), needed('PUT', '/leasing/lease-defaults'), m);
  assert.notDeepEqual(needed('GET', '/leasing/lease-form'), needed('GET', '/leasing/lease-defaults'));
});
