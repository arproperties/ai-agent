import test from 'node:test';
import assert from 'node:assert/strict';
import { db, reset, makeUser, closeDb } from './helpers/db.js';

process.env.EMAIL_KEY ||= Buffer.alloc(32, 7).toString('base64');
process.env.SAIFSYS_API_KEY = 'test-read'; // never used: every call to saifsys is stubbed below
process.env.SAIFSYS_ACTION_KEY = 'test-act';
const { encrypt } = await import('../server/secrets.js');
const { needsModule, setModuleAccess } = await import('../server/modules.js');
const { look } = await import('../server/tenantCare.js');
const R = await import('../server/leaseRenewals.js');

test.after(() => closeDb());

// ---------- the world outside, stubbed ----------

const NOW = Date.parse('2026-07-15T06:00:00Z'); // 10:00 in Dubai; the lease below ends in 108 days
const LEASE = {
  lease_id: 294, company_id: 2, lease_number: 'PARKPLAC-610-0001', building: 'PARK PLACE', unit: '610', unit_type: '1br', bedrooms: 1,
  premises_number: '648037932', tenant: 'Mohamed Saeed', email: 'tenant@mail.com', start_date: '2025-11-01', end_date: '2026-10-31',
  annual_rent: 36000, cheques: 4, payment_method: 'cheque', ejari: '0120191002002504', saifsys_renewal: null,
};
const quoteOf = (rent) => ({
  current_rent: 36000, proposed_rent: rent, grand_total: rent + 300, rera: 300, start_date: '2026-11-01', end_date: '2027-10-31', number_of_cheques: 4,
  cheques: ['2026-11-01', '2027-01-31', '2027-05-02', '2027-10-31'].map((date) => ({ date, amount: rent / 4, type: 'rent' })),
  cheques_total: rent, terms_text: 'Sixty days notice to leave.', required_documents_text: 'Passport copy',
});

let world;
function stub({ leases = [LEASE], replies = [], docs = [], files = {} } = {}) {
  world = { sent: [], acts: [], mirrored: [], todos: [], pushes: [], replies: [...replies], docs: [...docs] };
  R.useForTests({
    now: () => world.now ?? NOW,
    ask: async (module, action, params) => {
      // The lease file the advisors read: the contract as saifsys holds it.
      if (`${module}/${action}` === 'legal/lease') {
        return { ok: true, lease: { lease: { id: params.id, number: 'L-7', status: 'active', start_date: '2025-08-01', end_date: '2026-07-31',
          annual_rent: 36000, installments: 4, chiller_fee: 3500, admin_fee: 0, notes: '' }, ejari: { number: 'EJ-99' }, saifsys_legal: { cases: [] } } };
      }
      if (`${module}/${action}` === 'legal/leases') return { ok: true, leases: [] }; // the earlier leases on the unit
      assert.equal(`${module}/${action}`, 'realestate/renewals_due'); return { ok: true, leases };
    },
    act: async (module, action, body) => {
      assert.equal(module, 'realestate_renewal');
      world.acts.push({ action, ...body });
      if (action === 'quote') {
        const admin = body.admin_fees ?? 1500;
        return { quote: { ...quoteOf(body.rent), grand_total: body.rent + admin * 1.05 + 300, fees: { admin, chiller: 0, chiller_shown: false } } };
      }
      if (action === 'contract') return { contract: { name: 'contract_525.pdf', data: Buffer.from('%PDF-saifsys-contract').toString('base64') } };
      if (action === 'start') return { renewal: { workflow_id: 117, status: 'notice_sent', notice: { name: 'renewal_notice_117.pdf', data: Buffer.from('%PDF-saifsys-notice!!').toString('base64') } } };
      if (action === 'convert') return { renewal: { workflow_id: 117, new_lease_id: 525, activate_now: false } };
      return { renewal: { workflow_id: body.workflow_id } };
    },
    readReply: async () => world.replies.shift() ?? { intent: 'unclear', summary: '?', dispute: false },
    readDocs: async () => world.docs.shift(),
    indexRent: async () => null,
    mirror: async (action, body) => { world.mirrored.push({ action, ...body }); },
    fetch: async (ref) => files[ref] ?? null,
    send: async (acc, pw, m) => { world.sent.push(m); },
    file: async () => {},
    push: async (ids, msg) => { world.pushes.push(msg.body); },
    todo: async (userId, t) => { world.todos.push({ userId, ...t }); },
    past: async (acc, email, since) => { world.pastAsked = { email, since }; return world.past || []; },
  });
}

async function setup() {
  await reset();
  const boss = { id: await makeUser('Boss'), role: 'master' };
  await db.prepare(`UPDATE users SET role = 'master' WHERE id = ?`).run(boss.id);
  await db.prepare(`INSERT INTO tenant_inbox (id, email, host, port, username, password_enc, smtp_host, smtp_port, smtp_secure, last_uid, uid_validity)
    VALUES (1, 'care@company.com', 'imap.titan.email', 993, 'care@company.com', ?, 'smtp.titan.email', 465, true, 10, 1)`).run(encrypt('pw'));
  await db.prepare(`INSERT INTO lease_renewal_settings (id, payee, actor_id) VALUES (1, 'Saif Holding LLC', ?)`).run(boss.id);
  return boss;
}

/** The last email sent, its quoted-printable text decoded so the words read whole. */
const lastMail = () => world.sent.at(-1).raw.toString()
  .replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
let uid = 100;
/** A tenant's email arriving in the Tenant care inbox, as Tenant care hands it on. */
const arrives = async (fields) => R.claim({ uid: ++uid, from: LEASE.email, subject: 'Re: Lease renewal', text: 'see', at: Math.floor((world.now ?? NOW) / 1000), ...fields }, 1);
const timeline = async (id) => (await db.prepare('SELECT kind, title FROM lease_renewal_events WHERE renewal_id = ? ORDER BY id').all(id)).map((e) => `${e.kind}: ${e.title}`);
const start = (boss, rent = 39600) => R.send(boss, { action: 'start', lease_id: LEASE.lease_id, rent });

// ---------- the rules ----------

test('the RERA index rent is the current rent up by the allowed increase, rounded down to the hundred', () => {
  assert.equal(R.indexRentFrom(36000, 5), 37800);
  assert.equal(R.indexRentFrom(36550, 5), 38300, '38,377.50 rounds down, so it never passes the index');
  assert.equal(R.indexRentFrom(36000, 0), 36000);
});

test('the papers: the signed agreement, and each cheque of the schedule to the landlord', () => {
  const r = { lease: LEASE, quote: quoteOf(37800) };
  const cheques = quoteOf(37800).cheques.map((ch) => ({ ...ch, payee: 'Saif Holding L.L.C', signed: true }));
  assert.equal(R.checkPapers(r, { agreement: 'signed', cheques }, 'Saif Holding LLC').complete, true);
  const wrong = R.checkPapers(r, { agreement: 'unsigned', cheques: [{ ...cheques[0], payee: 'Mohamed' }, ...cheques.slice(1, 3)] }, 'Saif Holding LLC');
  assert.match(wrong.missing.join('|'), /signature.*\|a cheque of AED 9,450 dated 31 October 2027/);
  assert.match(wrong.wrong[0], /payable to "Mohamed"/);
});

// ---------- starting ----------

test('the offer is a draft first, at any rent we choose; nothing goes out until Send', async () => {
  const boss = await setup();
  stub();
  const d = await R.draft(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 45000 });
  assert.equal(d.to, 'tenant@mail.com');
  assert.match(d.text, /Annual rent: AED 45,000/);
  assert.deepEqual(d.attachments, [], 'the offer goes with no PDF');
  assert.equal(world.sent.length, 0);
  assert.deepEqual(world.acts.map((a) => a.action), ['quote'], 'saifsys only priced it');
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_renewals').get()).n, 0);
});

test('Send: saifsys makes its renewal, the offer goes with no PDF, and the timeline starts', async () => {
  const boss = await setup();
  stub();
  const r = await R.send(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 45000, text: 'Dear Mohamed,\n\nOur offer, as we discussed.' });
  assert.deepEqual([r.status, r.offer, r.workflow_id, r.rent_source.kind], ['offer_sent', 45000, 117, 'manual']);
  assert.deepEqual(world.acts.map((a) => a.action), ['quote', 'start']);
  assert.equal(world.acts[1].email, 'care@company.com');
  assert.match(lastMail(), /Subject: Lease renewal: PARK PLACE, Unit 610/);
  assert.match(lastMail(), /Our offer, as we discussed/, 'the words the person approved, not the draft');
  assert.doesNotMatch(lastMail(), /Renewal notice/, 'saifsys\'s notice is left off');
  assert.ok(!lastMail().includes(Buffer.from('%PDF-saifsys-notice!!').toString('base64')), 'no PDF attached');
  assert.deepEqual(await timeline(r.id), ['out: Offer sent · AED 45,000']);
  await assert.rejects(start(boss), /already started/, 'a second tap starts nothing');
});

test('Start: the admin fee the person types goes to saifsys and into the offer; later steps keep it', async () => {
  const boss = await setup();
  stub();
  assert.deepEqual(await R.startFees(LEASE.lease_id), { admin: 1500, chiller: 0, chiller_shown: false, vat_rate: 5, rera: 300 }, 'the old lease\'s, for the Start box');
  const r = await R.send(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 45000, admin_fees: 2000 });
  assert.equal(world.acts.find((a) => a.action === 'start').admin_fees, 2000);
  assert.match(lastMail(), /Admin fee: AED 2,000 \+ 5% VAT AED 100 = AED 2,100\n- Ejari fee: AED 300\n- Total: AED 47,400\n/);
  await R.draft(boss, { id: r.id, action: 'counter', rent: 44000 });
  assert.equal(world.acts.at(-1).admin_fees, 2000, 'a counter-offer is priced with the same fee');
  assert.equal(world.acts.at(-1).pest_fee, 0, 'a renewal started without pest control gets none, not the old lease\'s');
});

test('a lease the staff started in saifsys, or with no email, cannot be started here', async () => {
  const boss = await setup();
  stub({ leases: [{ ...LEASE, saifsys_renewal: 'initiated' }, { ...LEASE, lease_id: 300, email: '' }] });
  await assert.rejects(start(boss), /staff already have a renewal/);
  await assert.rejects(R.draft(boss, { action: 'start', lease_id: 300, rent: 40000 }), /no email/);
});

test('a lease the staff rejected in saifsys is not started here, nor nudged', async () => {
  const boss = await setup();
  stub({ leases: [{ ...LEASE, saifsys_rejected: true }] });
  await assert.rejects(start(boss), /rejected this renewal in saifsys/);
  R.resetNudge();
  assert.equal(await R.nudge(), 0);
});

// ---------- the conversation ----------

test('negotiation: a counter, a dispute, the RERA index rent, agreement, papers, convert', async () => {
  const boss = await setup();
  const cheques = quoteOf(37800).cheques;
  const photo = (name) => ({ contentType: 'image/jpeg', filename: name, content: Buffer.from(name) });
  stub({
    replies: [
      { intent: 'counter', amount: 36000, summary: 'Asks for 36,000', dispute: false },
      { intent: 'unclear', summary: 'Says the increase is illegal and will go to RDC', dispute: true, disputeNote: 'Claims the increase breaks the Rental Index', suggestedReply: 'We will review it.' },
      { intent: 'accept', summary: 'Accepts', dispute: false },
    ],
    docs: [
      { agreement: 'signed', cheques: cheques.map((ch) => ({ ...ch, payee: 'Mohamed Saeed', signed: true })), unreadable: [] },
      { agreement: 'none', cheques: cheques.map((ch) => ({ ...ch, payee: 'Saif Holding LLC', signed: true })), unreadable: [] },
    ],
    files: { '1:104': { attachments: [photo('agreement.jpg'), photo('cheques.jpg')] }, '1:105': { attachments: [photo('cheques2.jpg')] } },
  });
  let r = await start(boss, 42000);
  const noticeId = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE kind = 'out'`).get()).message_id;

  // An email that has nothing to do with it is Tenant care's.
  assert.equal(await R.claim({ uid: 1, from: 'someone@else.com', subject: 'Leak', text: 'water', at: 1 }, 1), false);

  // The tenant asks for 36,000: the renewal waits for a person.
  assert.equal(await arrives({ inReplyTo: noticeId, text: 'Can you do 36,000?' }), true);
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.status, r.waiting, r.tenant_offer], ['offer_sent', 'reply', 36000]);
  assert.match(world.pushes.at(-1), /Tenant asks for AED 36,000/);

  // The person counters at 40,000.
  r = await R.send(boss, { id: r.id, action: 'counter', rent: 40000 });
  assert.deepEqual([r.status, r.offer, r.waiting], ['negotiating', 40000, null]);
  assert.deepEqual(world.acts.slice(-3).map((a) => [a.action, a.status ?? a.rent]), [['quote', 40000], ['rent', 40000], ['status', 'negotiation']]);
  assert.match(lastMail(), /can offer the renewal at AED 40,000 a year/);
  assert.match(lastMail(), /In-Reply-To: /, 'on the same thread');

  // The tenant disputes it: flagged, with Reem's suggested reply ready as the draft.
  await arrives({ text: 'This is illegal, I will go to RDC' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.dispute, 'Claims the increase breaks the Rental Index');
  assert.match(world.pushes.at(-1), /Dispute/);
  assert.match((await R.draft(boss, { id: r.id, action: 'reply' })).text, /We will review it\./);

  // So we fall back to the RERA index: 5% on 36,000.
  const d = await R.draft(boss, { id: r.id, action: 'index', pct: 5 });
  assert.equal(d.rent, 37800);
  assert.match(d.text, /RERA Rental Index/);
  r = await R.send(boss, { id: r.id, action: 'index', pct: 5 });
  assert.deepEqual([r.offer, r.rent_source], [37800, { kind: 'rera_index', pct: 5 }]);
  assert.match(world.acts.find((a) => a.action === 'rent' && a.rent === 37800).note, /RERA index rent \(\+5%\)/);

  // They accept; the person confirms, and the agreement goes.
  await arrives({ text: 'OK agreed' });
  await R.readInbound();
  r = await R.send(boss, { id: r.id, action: 'accept' });
  assert.deepEqual([r.status, r.agreed], ['agreed', 37800]);
  assert.equal(world.acts.at(-1).status, 'accepted');
  assert.deepEqual(world.acts.slice(-2).map((a) => a.action), ['contract', 'status'], 'the contract is made before the renewal moves on');
  assert.match(lastMail(), /Tenancy contract - PARK PLACE 610\.pdf/);
  assert.ok(lastMail().includes(Buffer.from('%PDF-saifsys-contract').toString('base64')), 'saifsys\'s contract, not one of ours');
  assert.match(lastMail(), /confirm the renewal of PARK PLACE, Unit 610 at AED 37,800/);
  assert.match(lastMail(), /payable to Saif Holding LLC/);

  // Papers with the wrong payee: Reem lists exactly what to fix, and the person sends it.
  await arrives({ text: 'attached' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.waiting, 'papers');
  assert.equal(r.papers.complete, false);
  assert.match((await R.draft(boss, { id: r.id, action: 'fix' })).text, /payable to "Mohamed Saeed"\. It must be payable to Saif Holding LLC/);
  await R.send(boss, { id: r.id, action: 'fix' });

  // The right cheques: complete. The person marks them OK and converts.
  await arrives({ text: 'new cheques' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.papers.complete, true);
  await R.mark(boss, r.id, 'papers_ok');
  const before = world.sent.length;
  r = await R.send(boss, { id: r.id, action: 'convert' });
  assert.equal(r.status, 'converted');
  assert.deepEqual(world.acts.at(-1), { action: 'convert', email: 'care@company.com', workflow_id: 117, expected_total: 37800 });
  assert.equal(world.sent.length, before, 'renewing in saifsys emails no one');
  assert.deepEqual(world.todos.map((t) => [t.userId, t.text]), [[boss.id, 'Collect the original cheques and register the Ejari for PARK PLACE 610']]);
  assert.deepEqual(await timeline(r.id), [
    'out: Offer sent · AED 42,000',
    'in: Tenant asks for AED 36,000',
    'out: Counter-offer · AED 40,000',
    'in: Says the increase is illegal and will go to RDC',
    'out: RERA index rent offered · AED 37,800',
    'in: Accepts',
    'out: Agreed · AED 37,800',
    'in: Tenant sent 2 files',
    'papers: Papers: 4 things to fix',
    'out: Asked to fix the papers',
    'in: Tenant sent 1 file',
    'papers: Papers complete: everything matches',
    'step: Papers checked and OK',
    'step: Renewed in saifsys · AED 37,800 (no email to the tenant)',
  ]);
});

test('the story is copied to saifsys: each email, each reply, each step, and the papers', async () => {
  const boss = await setup();
  const photo = { contentType: 'image/jpeg', filename: 'cheque.jpg', content: Buffer.from('cheque') };
  stub({ replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }], docs: [{ agreement: 'signed', cheques: [], unreadable: [] }] });
  let r = await start(boss, 37800);
  await arrives({ text: 'I accept' });
  await R.readInbound();
  r = await R.send(boss, { id: r.id, action: 'accept' });
  R.useForTests({ fetch: async () => ({ attachments: [photo] }) }); // the next email carries a cheque photo
  await arrives({ text: 'attached' });
  await R.readInbound();
  await R.mark(boss, r.id, 'close');
  const m = world.mirrored;
  assert.ok(m.every((x) => x.workflow_id === 117));
  assert.deepEqual(m.filter((x) => x.action === 'note').map((x) => x.message), [
    'Email to the tenant: Offer sent · AED 37,800',
    'The tenant replied: Accepts',
    'Email to the tenant: Agreed · AED 37,800',
    'The tenant emailed 1 file. To fix: a cheque of AED 9,450 dated 1 November 2026; a cheque of AED 9,450 dated 31 January 2027; a cheque of AED 9,450 dated 2 May 2027; a cheque of AED 9,450 dated 31 October 2027',
    'Closed: handled outside Reem',
  ]);
  assert.match(m[0].text, /Annual rent: AED 37,800/, 'the email itself goes to the notes');
  assert.deepEqual(m.filter((x) => x.action === 'file').map((x) => [x.name, x.mime]), [['cheque.jpg', 'image/jpeg']]);
});

test('a copy to saifsys that fails never stops the renewal', async () => {
  const boss = await setup();
  stub();
  R.useForTests({ mirror: async () => { throw new Error('saifsys is down'); } });
  const r = await start(boss);
  assert.equal(r.status, 'offer_sent');
  assert.equal(world.sent.length, 1);
});

test('not renewing: saifsys rejects its renewal and the tenant is thanked', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'reject', summary: 'Moving out', dispute: false }] });
  let r = await start(boss);
  await arrives({ text: 'We are leaving' });
  await R.readInbound();
  r = await R.send(boss, { id: r.id, action: 'not_renewing' });
  assert.equal(r.status, 'not_renewing');
  assert.deepEqual(world.acts.at(-1).status, 'rejected');
  assert.match(lastMail(), /will not renew/);
  await assert.rejects(R.send(boss, { id: r.id, action: 'counter', rent: 30000 }), /not renewing: that step is not open/);
});

// ---------- silence ----------

test('silence: Reem reminds by itself ten days apart, twice, then says No answer', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss);
  const day = 86400000;
  world.now = NOW + 9 * day; await R.chase();
  assert.equal(world.sent.length, 1, 'nine days is not yet ten');
  world.now = NOW + 10 * day; await R.chase();
  assert.match(lastMail(), /A reminder about the renewal/);
  world.now = NOW + 20 * day; await R.chase();
  assert.equal(world.sent.length, 3);
  world.now = NOW + 30 * day; await R.chase();
  assert.equal(world.sent.length, 3, 'no third reminder');
  assert.equal((await R.getRenewal(r.id)).waiting, 'no_answer');
  assert.match(world.pushes.at(-1), /No answer from the tenant/);
  assert.deepEqual((await timeline(r.id)).slice(1), ['out: Reminder 1 sent by Reem', 'out: Reminder 2 sent by Reem', 'step: No answer after 2 reminders']);
});

test('reminders can be switched off', async () => {
  const boss = await setup();
  stub();
  await start(boss);
  await db.prepare('UPDATE lease_renewal_settings SET reminders = false').run();
  world.now = NOW + 11 * 86400000; await R.chase();
  assert.equal(world.sent.length, 1);
});

// ---------- the inbox ----------

test('a reply on a renewal\'s thread is not answered by Tenant care\'s building-and-unit ask', async () => {
  const boss = await setup();
  stub();
  await start(boss);
  const noticeId = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE kind = 'out'`).get()).message_id;
  const sent = [];
  const mail = [{ uid: 11, from: 'stranger@mail.com', subject: 'hello', text: 'my sink is broken', inReplyTo: noticeId, at: 1, headers: new Map() }];
  await look({ read: async () => ({ mail, lastUid: 11, uidValidity: 1 }), dir: { buildings: [], tenants: new Set(), leases: [] }, send: async (a, p, m) => sent.push(m), file: async () => {} });
  assert.equal(sent.length, 0, 'Tenant care left it alone');
  assert.equal((await db.prepare(`SELECT count(*)::int AS n FROM lease_renewal_events WHERE kind = 'in'`).get()).n, 1);
});

test('a fresh email from the tenant about something else is let go, and nobody is asked', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'unclear', summary: 'The AC is not cooling', dispute: false }] });
  const r = await start(boss);
  await arrives({ subject: 'AC problem', text: 'The AC is not cooling' });
  await R.readInbound();
  assert.equal((await R.getRenewal(r.id)).waiting, null);
});

test('the Dispute label by hand: settled takes it off and does not hand back to Reem; Mark as dispute stops Reem', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'unclear', summary: 'Says it is illegal', dispute: true, disputeNote: 'Claims the increase breaks the index' }] });
  let r = await start(boss, 42000);
  await arrives({ text: 'This is illegal, I will go to RDC' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.dispute, 'Claims the increase breaks the index');
  await db.prepare(`INSERT INTO lease_renewal_dispute_reminders (renewal_id, n, created_at) VALUES (?, 1, 1)`).run(r.id);

  r = await R.mark(boss, r.id, 'dispute_off');
  assert.equal(r.dispute, null);
  assert.equal(r.auto, false, 'settling it never hands the lease back to Reem');
  assert.equal((await db.prepare(`SELECT status FROM lease_renewal_dispute_reminders WHERE renewal_id = ?`).get(r.id)).status, 'cancelled');

  await R.mark(boss, r.id, 'auto_on');
  r = await R.mark(boss, r.id, 'dispute_on');
  assert.match(r.dispute, /Marked as a dispute/);
  assert.equal(r.auto, false, 'a dispute stops Reem emailing by itself');
  const t = await timeline(r.id);
  assert.ok(t.includes('step: Dispute settled: marked by staff'));
  assert.ok(t.includes('step: Marked as a dispute by staff'));
});

test('the list shows the reply Reem has ready on the card, and the person\'s own draft before it', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'unclear', summary: 'Asks about the chiller', dispute: false, suggestedReply: 'Thank you.\n- Rent: AED 39,600 a year\nWe will check the chiller fee.' }] });
  const r = await start(boss);
  const list = () => new Promise((done) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(body) { done(body); } };
    R.leaseRenewalRoutes({ method: 'GET', url: '/', user: boss, headers: {}, query: {} }, res, (err) => done({ error: err?.message }));
  });
  const cardOf = async () => (await list()).leases.find((l) => l.lease_id === LEASE.lease_id);
  assert.equal((await cardOf()).ready_reply, null, 'nothing ready while we wait for the tenant');

  const noticeId = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE kind = 'out'`).get()).message_id;
  assert.equal(await arrives({ inReplyTo: noticeId, text: 'Why is the chiller more?' }), true);
  await R.readInbound();
  assert.equal((await R.getRenewal(r.id)).waiting, 'reply');
  const ready = (await cardOf()).ready_reply;
  assert.equal(ready.mine, false);
  assert.match(ready.text, /We will check the chiller fee/);
  assert.doesNotMatch(ready.text, /AED/, 'figures are left out, as in the email');

  await R.keepDraft(boss, r.id, 'Dear Mohamed,\n\nMy own words.');
  assert.deepEqual((await cardOf()).ready_reply, { text: 'My own words.', mine: true });
});

test('a tenant "asking for" the rent we offered is shown as agreeing, not haggling', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'counter', amount: 42000, summary: 'Fine, but Ejari by transfer', dispute: false }] });
  const r = await start(boss, 42000);
  await arrives({ text: 'OK with 42,000 but I pay Ejari by transfer' });
  await R.readInbound();
  assert.ok((await timeline(r.id)).includes('in: Tenant agrees to AED 42,000, with conditions in the email'));
});

test('the Lease renewals routes are only for those with the module', async () => {
  await setup();
  const staff = { id: await makeUser('Staff'), role: 'user' };
  const knock = (user) => new Promise((done) => {
    needsModule('renewals')({ user }, { status: (code) => ({ json: () => done(code) }) }, () => done('in'));
  });
  assert.equal(await knock(staff), 403);
  await setModuleAccess(staff.id, ['renewals']);
  assert.equal(await knock(staff), 'in');
});

// ---------- the advisors and the RDC case pack ----------

const agent = async (owner, name, color = 'slate') => (await db.prepare(`INSERT INTO agents (user_id, name, icon, color, persona) VALUES (?, ?, 'scale', ?, ?) RETURNING id`)
  .get(owner, name, color, `You are ${name}.`)).id;

test('advisors: they answer only when asked, the agents picked and what the person typed; a failing one is left out', async () => {
  const boss = await setup();
  const lawyer = await agent(boss.id, 'Lawyer');
  const rdc = await agent(boss.id, 'RDC', 'rose');
  const writer = await agent(boss.id, 'Writer');
  const stranger = await makeUser('stranger');
  const theirs = await agent(stranger, 'Not yours');
  await db.prepare(`UPDATE lease_renewal_settings SET advisors = ?`).run(JSON.stringify([lawyer, rdc]));
  stub({ replies: [{ intent: 'unclear', summary: 'Says it is illegal', dispute: true, disputeNote: 'Claims the increase breaks the index' }] });
  const asked = [];
  R.useForTests({
    advise: async ({ agent: a, facts, thread, dispute, ask }) => {
      asked.push({ name: a.name, persona: a.persona, facts, thread, dispute, ask });
      if (a.name === 'Lawyer') throw new Error('overloaded');
      return { view: `${a.name}: offer to meet halfway.`, reply: null };
    },
  });
  const r = await start(boss, 42000);
  await arrives({ text: 'This is illegal, I will go to RDC' });
  await R.readInbound();
  assert.equal(asked.length, 0, 'a dispute alone asks nobody');

  // The person picks Lawyer and Writer (not a picked advisor), and someone else's agent, which is dropped.
  assert.equal(await R.askAdvisors(await R.getRenewal(r.id), { user: boss, ask: 'Help me negotiate the chiller fee', agentIds: [lawyer, writer, theirs] }), 1);
  assert.deepEqual(asked.map((a) => a.name), ['Lawyer', 'Writer'], 'only the agents ticked that the person may use');
  assert.equal(asked[1].persona, 'You are Writer.', 'each answers in its own persona');
  assert.equal(asked[1].ask, 'Help me negotiate the chiller fee');
  assert.equal(asked[1].dispute, 'Claims the increase breaks the index');
  assert.match(asked[1].facts, /AED 36,000 a year/);
  assert.match(asked[1].facts, /Lease L-7 in saifsys \(active\)[\s\S]*chiller fee AED 3,500[\s\S]*Ejari EJ-99/, 'the contract from saifsys, with its charges');
  assert.match(asked[1].thread, /We wrote[\s\S]*Tenant wrote/, 'the emails, oldest first');
  const advice = await db.prepare(`SELECT title, data FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'advice'`).all(r.id);
  assert.deepEqual(advice.map((a) => [a.title, a.data.agent.name, a.data.reply, a.data.asked, a.data.ask]),
    [["Writer's view", 'Writer', null, true, 'Help me negotiate the chiller fee']]);
  assert.equal(world.sent.length, 1, 'advice never emails the tenant');

  // No agents named: the picked advisors answer; a reply they write opens as a draft to change.
  let earlier = null;
  R.useForTests({ advise: async ({ agent: a, earlier: e }) => { earlier = e; return { view: `${a.name} again`, reply: `Reply from ${a.name}` }; } });
  assert.equal(await R.askAdvisors(await R.getRenewal(r.id), { user: boss, ask: 'Write a reply' }), 2);
  assert.match(earlier, /Writer, asked by Boss: "Help me negotiate the chiller fee"\nAnswer: Writer: offer to meet halfway\./, 'a follow-up sees what was asked and answered before');
  const d = await R.draft(boss, { id: r.id, action: 'reply', words: 'Reply from RDC' });
  assert.match(d.text, /^Dear Mohamed Saeed,\n\nReply from RDC\n/);
});

test('advisors: none picked means none asked; every one failing says so', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss, 42000);
  assert.equal(await R.askAdvisors(r), 0);
  const rdc = await agent(boss.id, 'RDC');
  await db.prepare(`UPDATE lease_renewal_settings SET advisors = ?`).run(JSON.stringify([rdc]));
  R.useForTests({ advise: async () => { throw new Error('down'); } });
  await assert.rejects(R.askAdvisors(r), /None of the advisors could answer/);
});

test('the RDC case pack: a PDF of the story and its papers, without the advisors\' views', async () => {
  const boss = await setup();
  const rdc = await agent(boss.id, 'RDC');
  await db.prepare(`UPDATE lease_renewal_settings SET advisors = ?`).run(JSON.stringify([rdc]));
  stub({ replies: [{ intent: 'unclear', summary: 'Says it is illegal', dispute: true, disputeNote: 'Claims the increase breaks the index' }] });
  let story = null;
  R.useForTests({
    advise: async () => ({ view: 'SECRET ADVICE', reply: null }),
    caseSummary: async (x) => { story = x.story; return { issue: 'The rent increase.', landlord: 'AED 42,000', tenant: 'Says it is illegal', now: 'No agreement yet.', steps: [{ date: '2026-07-15', from: 'Landlord', said: 'Offered AED 42,000.' }] }; },
  });
  const r = await start(boss, 42000);
  await arrives({ text: 'This is illegal' });
  await R.readInbound();
  await R.askAdvisors(await R.getRenewal(r.id), { user: boss, ask: 'What now?' });
  const bytes = await R.casePack(await R.getRenewal(r.id));
  const text = Buffer.from(bytes).toString('latin1');
  assert.match(text, /^%PDF-/);
  assert.match(story, /Email to the tenant: Offer sent · AED 42,000/);
  assert.match(story, /Email from the tenant: Says it is illegal/);
  assert.doesNotMatch(story, /view/, 'the advisors\' views stay ours');
  assert.match(story, /This is illegal/, 'the tenant\'s own words, not just a title');
  assert.doesNotMatch(story, /Reem/, 'Reem\'s own workings stay out of a paper for RDC');

  // A summary that cannot be written still leaves the timeline and the list of papers.
  R.useForTests({ caseSummary: async () => { throw new Error('down'); } });
  assert.match(Buffer.from(await R.casePack(await R.getRenewal(r.id))).toString('latin1'), /^%PDF-/);
});

test('saifsys records every step as its Tenant care user, never as the person who tapped', async () => {
  const boss = await setup();
  stub();
  await start(boss, 42000);
  assert.ok(world.acts.length >= 2);
  assert.deepEqual([...new Set(world.acts.map((a) => a.email))], ['care@company.com']);

  const again = await setup();
  stub();
  await db.prepare('DELETE FROM tenant_inbox').run();
  await assert.rejects(R.draft(again, { action: 'start', lease_id: LEASE.lease_id, rent: 40000 }), /Tenant care inbox is not connected/);
});

test('a cheque re-sent for the same date replaces the wrong one, so the papers can complete', () => {
  const r = { lease: { payment_method: 'cheque' }, quote: quoteOf(42000) };
  const sched = quoteOf(42000).cheques;
  const ok = (ch) => ({ amount: ch.amount, date: ch.date, payee: 'Saif Holding LLC', signed: true });
  let got = R.addPapers({}, { agreement: 'signed', cheques: [ok(sched[0]), ok(sched[1]), ok(sched[2]), { ...ok(sched[3]), amount: 10000 }] });
  let check = R.checkPapers(r, got, 'Saif Holding LLC');
  assert.equal(check.complete, false);
  assert.equal(check.wrong.length, 1);
  got = R.addPapers(got, { agreement: 'none', cheques: [ok(sched[3])] });
  check = R.checkPapers(r, got, 'Saif Holding LLC');
  assert.deepEqual(check, { missing: [], wrong: [], complete: true });
  assert.equal(got.cheques.length, 4);
});

test('words typed inside the quoted email are still the tenant\'s', () => {
  assert.equal(R.tenantWords('I can pay 51,000\n\nOn Thu, 15 Oct 2026 at 15:40, Tenant Care <care@company.com> wrote:\n> Dear Test,\n> Our offer'), 'I can pay 51,000');
  assert.equal(R.tenantWords('On Thu, 15 Oct 2026 at 15:53, Tenant Care <care@company.com> wrote:\n> OK, I accept 53,000\n>\n> Dear Test Two Counter,\n> Thank you for your reply.'), 'OK, I accept 53,000');
  assert.equal(R.tenantWords('> OK, I accept\n> Dear Test,\n> offer'), 'OK, I accept');
});

test('rewrite with Reem: only the words between greeting and sign-off are rewritten, nothing is sent', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss, 42000);
  const asked = [];
  R.useForTests({ rewriteReply: async (x) => { asked.push(x); return 'We would be pleased to clarify the admin fee.'; } });
  const out = await R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nadmin fee is standard ok\n\nKind regards,\nTenant Care Team');
  assert.equal(asked[0].draft, 'admin fee is standard ok');
  assert.match(asked[0].facts, /AED 36,000 a year/);
  assert.equal(out.text, 'Dear Mohamed Saeed,\n\nWe would be pleased to clarify the admin fee.\n\nKind regards,\nTenant Care Team');
  assert.equal(world.sent.length, 1, 'only the offer was ever sent');
  await assert.rejects(R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nKind regards,\nTenant Care Team'), /Write a few words first/);
});

test('a reply never says Dear twice: a greeting or sign-off the AI put in is taken off', () => {
  assert.equal(R.replyWords('Dear Hoda, thank you for your email. We agree.'), 'Thank you for your email. We agree.');
  assert.equal(R.replyWords('Dear Hoda,\n\nWe agree.\n\nKind regards,\nTenant Care Team'), 'We agree.');
  assert.equal(R.replyWords('We will write with regards to the chiller.'), 'We will write with regards to the chiller.');
});

test('ask Reem: what the person wants said goes to the AI, even with an empty box', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss, 42000);
  const asked = [];
  R.useForTests({ rewriteReply: async (x) => { asked.push(x); return 'Dear Mohamed, we are pleased to agree to your offer.'; } });
  const out = await R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nKind regards,\nTenant Care Team', 'tell him we agree with his offer');
  assert.equal(asked[0].ask, 'tell him we agree with his offer');
  assert.equal(asked[0].draft, '');
  assert.equal(out.text, 'Dear Mohamed Saeed,\n\nWe are pleased to agree to your offer.\n\nKind regards,\nTenant Care Team');
});

// Park Place-like: a chiller shown, admin 1,500 and chiller 8,000 as offered. saifsys's quote
// and its charges step price exactly the fees given, VAT 5% on them, Ejari 300.
function chillerWorld({ chargesTotal = null, oldSaifsys = false } = {}) {
  const priced = (rent, admin, chiller) => rent + Math.round((admin + chiller) * 1.05 * 100) / 100 + 300;
  R.useForTests({ act: async (module, action, body) => {
    world.acts.push({ action, ...body });
    if (action === 'quote') {
      // An older saifsys reads an admin fee of 0 as "keep the old one".
      const admin = oldSaifsys && body.admin_fees === 0 ? 1500 : (body.admin_fees ?? 1500);
      const chiller = body.chiller_charges ?? 8000;
      const total = priced(body.rent, admin, chiller);
      // Laid out as saifsys lays Reem's renewals out: VAT, fees and Ejari in cheque 1.
      const per = Math.floor(body.rent / 4) + Math.floor(chiller / 4);
      const cheques = quoteOf(body.rent).cheques.map((c, i) => ({ ...c, amount: i === 0 ? Math.round((total - per * 3) * 100) / 100 : per }));
      return { quote: { ...quoteOf(body.rent), cheques, grand_total: total, cheques_total: total, fees: { admin, chiller, chiller_shown: true, pest: 0 } } };
    }
    if (action === 'charges') {
      if (oldSaifsys) throw new Error('Unknown action.');
      return { renewal: { workflow_id: body.workflow_id, grand_total: chargesTotal ?? priced(body.rent, body.admin_fees, body.chiller_charges), admin: body.admin_fees, chiller: body.chiller_charges } };
    }
    if (action === 'contract') return { contract: { name: 'c.pdf', data: Buffer.from('%PDF-c').toString('base64') } };
    if (action === 'contract_preview') {
      return { grand_total: priced(body.rent, body.admin_fees ?? 1500, body.chiller_charges ?? 8000), contract: { name: 'p.pdf', data: Buffer.from('%PDF-preview').toString('base64') } };
    }
    if (action === 'start') return { renewal: { workflow_id: 117, status: 'notice_sent', notice: { name: 'n.pdf', data: Buffer.from('%PDF-n').toString('base64') } } };
    return { renewal: { workflow_id: body.workflow_id } };
  } });
}

test('the AI writing to the tenant gets saifsys\'s cheque layout: all the VAT in cheque 1, never split', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  const asked = [];
  R.useForTests({ rewriteReply: async (x) => { asked.push(x); return 'Confirmed.'; } });
  await R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nok\n\nKind regards,\nTenant Care Team', 'confirm chiller 6,000 and admin waived');
  const f = asked[0].facts;
  assert.match(f, /AED 19,125 \(rent AED 14,850 \+ chiller AED 2,000 \+ chiller VAT AED 400 \+ admin fee with VAT AED 1,575 \+ Ejari fee AED 300\)/);
  assert.match(f, /2\. .*: AED 16,850 \(rent AED 14,850 \+ chiller AED 2,000\)/);
  assert.match(f, /ALL the VAT, every other fee and the Ejari fee/);
  assert.match(f, /VAT is never split over the cheques/);
});

test('a renewal whose cheques are not laid out Reem\'s way: the AI is told not to work cheques out', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss, 42000);
  const asked = [];
  R.useForTests({ rewriteReply: async (x) => { asked.push(x); return 'ok'; } });
  await R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nhello\n\nKind regards,\nTenant Care Team');
  assert.match(asked[0].facts, /Cheque layout: not known for this renewal\. Never work cheque amounts out/);
});

test('ask Reem with agreed terms: the figures and cheques are saifsys\'s, never the AI\'s', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  world.acts = [];
  R.useForTests({ rewriteReply: async () => ({
    // The AI's own cheque line (wrong sums) must not survive; the marker gets saifsys's block.
    reply: 'We are pleased to accept your proposal.\n\n{{FIGURES}}\n\n1. 25 February 2027: AED 16,800 (rent AED 14,850 + chiller AED 1,500)\n\nPlease reply "I accept".',
    terms: { rent: null, admin: 0, chiller: 6000 },
  }) });
  const { text } = await R.rewrite(r.id, '', 'accept her proposal: chiller 6,000, admin waived');
  assert.deepEqual(world.acts.map((a) => [a.action, a.admin_fees, a.chiller_charges]), [['quote', 0, 6000]], 'a quote only: saifsys keeps its figures');
  assert.match(text, /^Dear Mohamed Saeed,\n\nWe are pleased to accept your proposal\.\n\n- Period: /);
  assert.match(text, /- Chiller fee: AED 6,000 \+ 5% VAT AED 300 = AED 6,300/);
  assert.doesNotMatch(text, /Admin fee/, 'waived: not charged');
  assert.doesNotMatch(text, /Total VAT/, 'one charge with VAT: its own line shows it');
  assert.match(text, /- Total: AED 66,000/);
  assert.match(text, /1\. 1 November 2026: AED 16,950 \(rent AED 14,850 \+ chiller AED 1,500 \+ chiller VAT AED 300 \+ Ejari fee AED 300\)/);
  assert.match(text, /2\. .*: AED 16,350 \(rent AED 14,850 \+ chiller AED 1,500\)/);
  assert.match(text, /- Cheques payable to Saif Holding LLC/);
  assert.doesNotMatch(text, /16,800/, 'the AI\'s sum is gone');
  assert.match(text, /Please reply "I accept"\.\n\nKind regards,\nTenant Care Team$/);
  assert.equal((await R.getRenewal(r.id)).quote.grand_total, 69675, 'the renewal is as it was');
});

test('ask Reem: figures the AI writes without terms are taken out; a saifsys that will not price the fees writes nothing', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  R.useForTests({ rewriteReply: async () => ({ reply: 'Thank you.\n- Total: AED 1\n2. 25 May 2027: AED 5 (rent AED 2 + chiller AED 2)', terms: null }) });
  assert.equal((await R.rewrite(r.id, '', 'thank her')).text, 'Dear Mohamed Saeed,\n\nThank you.\n\nKind regards,\nTenant Care Team');
  chillerWorld({ oldSaifsys: true });
  R.useForTests({ rewriteReply: async () => ({ reply: 'Accepted.\n\n{{FIGURES}}', terms: { rent: null, admin: 0, chiller: null } }) });
  await assert.rejects(R.rewrite(r.id, '', 'waive the admin fee'), /Reem did not write the figures/);
});

test('a reply being written is kept: reopened it is there, Start again forgets it, Send clears it', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss);
  assert.equal((await R.draft(boss, { id: r.id, action: 'reply' })).saved, false);
  await R.keepDraft(boss, r.id, 'Dear Mohamed Saeed,\n\nHalf written');
  let d = await R.draft(boss, { id: r.id, action: 'reply' });
  assert.deepEqual([d.text, d.saved], ['Dear Mohamed Saeed,\n\nHalf written', true]);
  await R.keepDraft(boss, r.id, '');
  assert.equal((await R.draft(boss, { id: r.id, action: 'reply' })).saved, false, 'Start again');
  await R.keepDraft(boss, r.id, 'Dear Mohamed Saeed,\n\nReady');
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed Saeed,\n\nReady' });
  d = await R.draft(boss, { id: r.id, action: 'reply' });
  assert.equal(d.saved, false, 'sent: forgotten');
});

test('reply ideas: made once per tenant email, none before the tenant wrote', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'counter', amount: 38000, summary: 'Asks for 38,000', asksLess: true, dispute: false }] });
  const r = await start(boss);
  let asked = 0;
  R.useForTests({ replyIdeas: async () => { asked++; return ['Accept AED 38,000', 'Counter at AED 39,000']; } });
  assert.deepEqual(await R.ideas(r.id), { ideas: [] });
  await arrives({ text: 'Can you do 38,000?' });
  await R.readInbound();
  assert.deepEqual((await R.ideas(r.id)).ideas, ['Accept AED 38,000', 'Counter at AED 39,000']);
  await R.ideas(r.id);
  assert.equal(asked, 1, 'reopening asks the AI nothing');
});

test('offer saved as a draft: nothing sent, nothing in saifsys; continued later and sent as the same renewal', async () => {
  const boss = await setup();
  stub();
  const ask = { action: 'start', lease_id: LEASE.lease_id, rent: 39600 };
  const first = await R.draft(boss, ask);
  let r = await R.saveOfferDraft(boss, { ...ask, text: first.text.replace('we would be glad to renew it.', 'we would be very glad to renew it.') });
  assert.equal(r.status, 'draft');
  assert.equal(world.sent.length, 0, 'nothing to the tenant');
  assert.ok(!world.acts.some((a) => a.action === 'start'), 'nothing made in saifsys');
  assert.equal(await R.claim({ uid: 900, from: LEASE.email, subject: 'hello', text: 'hi', at: 1 }, 1), false, 'a draft never takes the tenant\'s emails');

  // Saved again: still one draft, overwritten.
  r = await R.saveOfferDraft(boss, { ...ask, text: first.text.replace('we would be glad to renew it.', 'we would be very glad to renew it.') });
  const d = await R.draft(boss, ask);
  assert.deepEqual([d.draftKept, d.draftChanged], [true, false]);
  assert.match(d.text, /we would be very glad to renew it\./, 'the saved words');

  const sent = await R.send(boss, { ...ask, text: d.text });
  assert.deepEqual([sent.id, sent.status], [r.id, 'offer_sent'], 'the same renewal');
  assert.match(lastMail(), /we would be very glad to renew it\./);
  assert.ok(world.acts.some((a) => a.action === 'start'));
});

test('offer draft: changed saifsys figures write the email again; a failed send leaves the draft; delete frees the lease', async () => {
  const boss = await setup();
  stub();
  const ask = { action: 'start', lease_id: LEASE.lease_id, rent: 39600 };
  const r = await R.saveOfferDraft(boss, { ...ask, text: 'Dear Mohamed Saeed,\n\nMy own words AED 39,600.' });
  // saifsys now prices it differently (a new admin fee): the old words are not reused.
  R.useForTests({ act: async (m, action, body) => {
    world.acts.push({ action, ...body });
    if (action === 'quote') return { quote: { ...quoteOf(body.rent), grand_total: body.rent + 2000 * 1.05 + 300, fees: { admin: 2000, chiller: 0, chiller_shown: false } } };
    if (action === 'start') throw new Error('saifsys is down');
    return { renewal: {} };
  } });
  const d = await R.draft(boss, ask);
  assert.deepEqual([d.draftKept, d.draftChanged], [false, true]);
  assert.doesNotMatch(d.text, /My own words/);
  await assert.rejects(R.send(boss, { ...ask, text: d.text }), /saifsys is down/);
  assert.equal((await R.getRenewal(r.id)).status, 'draft', 'still the draft');
  assert.equal(await R.mark(boss, r.id, 'delete_draft'), null);
  assert.ok(!(await R.getRenewal(r.id)), 'gone');
  stub();
  assert.equal((await start(boss)).status, 'offer_sent', 'the lease starts as normal');
});

test('send test: the Agree email with the previewed contract goes only to the typed address, and nothing else moves', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  const sentBefore = world.sent.length;
  const events = (await timeline(r.id)).length;
  world.acts = [];
  const ask = { id: r.id, action: 'accept', rent: 59400, admin_fees: 0, chiller_charges: 6000 };
  const out = await R.sendTest(boss, { ...ask, text: 'Dear Mohamed Saeed,\n\nConfirmed.', test_to: ' Me@Company.com ' });
  assert.equal(out.to, 'me@company.com');
  assert.deepEqual(world.acts.map((a) => a.action), ['quote', 'contract_preview'], 'no charges, no status, no real contract');
  assert.equal(world.sent.length, sentBefore + 1);
  const m = world.sent.at(-1);
  assert.deepEqual(m.envelope.to, ['me@company.com'], 'not the tenant, no Cc, no Bcc');
  const raw = m.raw.toString();
  assert.match(raw, /Subject: \[TEST\] Lease renewal: PARK PLACE, Unit 610/);
  assert.match(raw, /Test: this was not sent to the tenant \(tenant@mail\.com\)/);
  assert.ok(raw.includes(Buffer.from('%PDF-preview').toString('base64')), 'the contract at the new fees');
  const now = await R.getRenewal(r.id);
  assert.deepEqual([now.status, now.quote.grand_total, now.quote.fees.admin], ['offer_sent', 69675, 1500], 'the renewal is as it was');
  assert.equal((await timeline(r.id)).length, events, 'nothing on the timeline');
});

test('a reply carries the person\'s own files, several at once: in the email, on the test, and kept on the timeline', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss);
  const files = [
    { filename: 'cheque-1.jpg', contentType: 'image/jpeg', content: Buffer.from('one').toString('base64') },
    { filename: 'receipt.pdf', contentType: 'application/pdf', content: Buffer.from('two').toString('base64') },
  ];
  await R.sendTest(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed Saeed,\n\nAttached.', test_to: 'me@company.com' }, files);
  assert.match(lastMail(), /cheque-1\.jpg/);
  assert.match(lastMail(), /receipt\.pdf/);
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed Saeed,\n\nAttached.' }, files);
  assert.match(lastMail(), /filename=cheque-1\.jpg/);
  assert.match(lastMail(), /filename=receipt\.pdf/);
  const kept = await db.prepare('SELECT name FROM lease_renewal_files WHERE renewal_id = ? ORDER BY id').all(r.id);
  assert.deepEqual(kept.map((f) => f.name).slice(-2), ['cheque-1.jpg', 'receipt.pdf']);
});

test('send test: same figures print the draft lease as it is; a reply has no attachment; the tenant\'s address is refused', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  world.acts = [];
  await R.sendTest(boss, { id: r.id, action: 'accept', rent: 59400, text: 'x', test_to: 'me@company.com' });
  assert.deepEqual(world.acts.map((a) => a.action), ['contract']);
  world.acts = [];
  await R.sendTest(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed Saeed,\n\nHello.', test_to: 'me@company.com' });
  assert.deepEqual(world.acts, [], 'a reply asks nothing of saifsys');
  assert.doesNotMatch(world.sent.at(-1).raw.toString(), /application\/pdf/);
  const n = world.sent.length;
  await assert.rejects(R.sendTest(boss, { id: r.id, action: 'reply', text: 'x', test_to: 'TENANT@mail.com' }), /never goes to the tenant/);
  await assert.rejects(R.sendTest(boss, { id: r.id, action: 'reply', text: 'x', test_to: 'not an email' }), /Type the email address/);
  assert.equal(world.sent.length, n);
});

test('agree with other fees: saifsys gets the new chiller and the waived admin fee before the contract is made', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  let r = await start(boss, 59400);
  assert.deepEqual(r.quote.fees, { admin: 1500, chiller: 8000, chiller_shown: true, pest: 0 });
  assert.equal(r.quote.grand_total, 69675);
  const sentBefore = world.sent.length;

  const ask = { id: r.id, action: 'accept', rent: 59400, admin_fees: 0, chiller_charges: 6000 };
  const d = await R.draft(boss, ask);
  assert.equal(d.total, 66000, 'what the person reads before Send is the new total');
  assert.deepEqual(d.charges.items.map((x) => [x.key, x.amount, x.vat]), [['chiller', 6000, 300]]);
  assert.equal(world.sent.length, sentBefore, 'a draft sends nothing');

  world.acts = [];
  r = await R.send(boss, ask);
  assert.deepEqual(world.acts.map((a) => a.action), ['quote', 'charges', 'contract', 'status'], 'the fees change first, the contract after');
  const ch = world.acts.find((a) => a.action === 'charges');
  assert.deepEqual([ch.rent, ch.cheques, ch.admin_fees, ch.chiller_charges], [59400, 4, 0, 6000]);
  assert.deepEqual([r.status, r.agreed, r.quote.grand_total, r.quote.fees.admin, r.quote.fees.chiller], ['agreed', 59400, 66000, 0, 6000]);
  assert.equal(world.sent.length, sentBefore + 1);
});

test('agree with the same fees: nothing new asked of saifsys', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  world.acts = [];
  await R.send(boss, { id: r.id, action: 'accept', rent: 59400, admin_fees: 1500, chiller_charges: 8000 });
  assert.deepEqual(world.acts.map((a) => a.action), ['contract', 'status']);
});

test('other fees: when saifsys ends at another total, nothing is emailed and the renewal stays as it was', async () => {
  const boss = await setup();
  stub();
  chillerWorld({ chargesTotal: 69675 });
  const r = await start(boss, 59400);
  const sentBefore = world.sent.length;
  world.acts = [];
  await assert.rejects(R.send(boss, { id: r.id, action: 'accept', rent: 59400, admin_fees: 0, chiller_charges: 6000 }), /not the AED 66,000 Reem worked out, so nothing was sent/);
  assert.equal(world.sent.length, sentBefore);
  assert.ok(!world.acts.some((a) => a.action === 'contract' || a.action === 'status'), 'no contract, no status change');
  const now = await R.getRenewal(r.id);
  assert.deepEqual([now.status, now.quote.grand_total], ['offer_sent', 69675]);
});

test('other fees on a saifsys without the update: stopped at the draft, nothing sent', async () => {
  const boss = await setup();
  stub();
  chillerWorld({ oldSaifsys: true });
  const r = await start(boss, 59400);
  const sentBefore = world.sent.length;
  await assert.rejects(R.draft(boss, { id: r.id, action: 'accept', rent: 59400, admin_fees: 0, chiller_charges: 6000 }), /saifsys needs its update/);
  await assert.rejects(R.send(boss, { id: r.id, action: 'accept', rent: 59400, admin_fees: 0, chiller_charges: 6000 }), /saifsys needs its update/);
  // Only the chiller changed: the quote prices it, but the charges step is unknown, so still nothing goes.
  await assert.rejects(R.send(boss, { id: r.id, action: 'accept', rent: 59400, chiller_charges: 6000 }), /Unknown action/);
  assert.equal(world.sent.length, sentBefore);
  assert.equal((await R.getRenewal(r.id)).status, 'offer_sent');
});

test('a counter-offer with other fees sets them in saifsys in place of the rent alone', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  let r = await start(boss, 59400);
  world.acts = [];
  r = await R.send(boss, { id: r.id, action: 'counter', rent: 58000, admin_fees: 1000, chiller_charges: 7000 });
  assert.deepEqual(world.acts.map((a) => a.action), ['quote', 'charges', 'status']);
  assert.deepEqual([r.status, r.offer, r.quote.fees.admin, r.quote.fees.chiller], ['negotiating', 58000, 1000, 7000]);
});

test('charges: each extra listed, VAT taken from saifsys\'s own total, shown as 5% on the charges', () => {
  const q = { proposed_rent: 249375, rera: 300, grand_total: 249375 + 1500 + 2000 + 175 + 300, fees: { admin: 1500, chiller: 0, parking: 2000, small_store: 0, big_store: 0 } };
  const c = R.chargesOf(q);
  assert.deepEqual(c.items.map((x) => [x.label, x.amount]), [['Admin fee', 1500], ['Additional parking slot', 2000]]);
  assert.equal(c.vat, 175);
  assert.equal(c.onCharges, true);
  assert.equal(c.total, 249375 + 3500 + 175);
  assert.equal(R.chargesOf({ proposed_rent: 1000, rera: 0, grand_total: 1000, fees: {} }).vat, 0);
});

// ---------- automatic: the person gives the RERA index, Reem does the rest ----------

const autoStart = (boss, rent = 42000, rera = 5) => R.send(boss, { action: 'start', lease_id: LEASE.lease_id, rent, rera_pct: rera });

test('automatic: asking for less gets the RERA index rent, an acceptance waits for a person to send the contract, papers are sent back, then staff renew', async () => {
  const boss = await setup();
  const cheques = quoteOf(37800).cheques;
  const photo = (name) => ({ contentType: 'image/jpeg', filename: name, content: Buffer.from(name) });
  stub({
    replies: [
      { intent: 'unclear', summary: 'Asks for less', asksLess: true, dispute: false },
      { intent: 'accept', summary: 'Accepts', dispute: false },
    ],
    docs: [
      { agreement: 'signed', cheques: cheques.map((ch) => ({ ...ch, payee: 'Mohamed Saeed', signed: true })), unreadable: [] },
      { agreement: 'none', cheques: cheques.map((ch) => ({ ...ch, payee: 'Saif Holding LLC', signed: true })), unreadable: [] },
    ],
  });
  let r = await autoStart(boss);
  assert.deepEqual([r.status, r.auto, r.rera_pct], ['offer_sent', true, 5]);

  await arrives({ text: 'Can you do less?' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.status, r.offer, r.waiting, r.rent_source], ['negotiating', 37800, null, { kind: 'rera_index', pct: 5 }]);
  assert.match(lastMail(), /RERA Rental Index/);
  assert.match(world.pushes.at(-1), /Reem offered the RERA index rent, AED 37,800/);

  // The tenant accepts: Reem sends nothing by itself and asks a person, who sends the contract.
  const before = world.sent.length;
  world.acts = [];
  await arrives({ text: 'OK agreed' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.status, r.agreed, r.waiting, r.auto], ['negotiating', null, 'reply', true]);
  assert.equal(world.sent.length, before, 'no contract by itself');
  assert.ok(!world.acts.some((a) => ['contract', 'status', 'rent', 'charges'].includes(a.action)), 'saifsys untouched');
  assert.match(world.pushes.at(-1), /The contract email is ready: tap Agree, check it, then Send/);
  r = await R.send(boss, { id: r.id, action: 'accept' });
  assert.deepEqual([r.status, r.agreed], ['agreed', 37800]);
  assert.match(lastMail(), /Tenancy contract - PARK PLACE 610\.pdf/);

  R.useForTests({ fetch: async () => ({ attachments: [photo('a.jpg')] }) });
  await arrives({ text: 'attached' });
  await R.readInbound();
  assert.match(lastMail(), /It must be payable to Saif Holding LLC/, 'Reem sent back what is wrong');
  assert.equal((await R.getRenewal(r.id)).waiting, null);

  await arrives({ text: 'new cheques' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.status, 'papers_ok', 'Renew in saifsys stays a person\'s step');
  assert.ok(!world.acts.some((a) => a.action === 'convert'));
  assert.match(world.pushes.at(-1), /tap Renew in saifsys/);
  r = await R.send(boss, { id: r.id, action: 'convert' });
  assert.equal(r.status, 'converted');
  assert.deepEqual(world.todos.map((t) => t.userId), [boss.id]);
  assert.deepEqual((await timeline(r.id)).filter((t) => t.startsWith('out')), [
    'out: Offer sent · AED 42,000', 'out: RERA index rent offered · AED 37,800', 'out: Agreed · AED 37,800',
    'out: Asked to fix the papers',
  ]);
});

test('automatic: a tenant who disputes it never gets an email from Reem by itself again', async () => {
  const boss = await setup();
  stub({ replies: [
    { intent: 'unclear', summary: 'Will go to RDC over the chiller fee', dispute: true, disputeNote: 'Refuses the chiller increase, cites RDC' },
    { intent: 'accept', summary: 'Accepts', dispute: false },
  ] });
  let r = await autoStart(boss);
  const mails = world.sent.length;
  await arrives({ text: 'I will go to the Rental Dispute Center' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(world.sent.length, mails, 'no RERA index offer, no email at all');
  assert.deepEqual([r.auto, r.offer, r.waiting], [false, 42000, 'reply']);
  assert.match(world.pushes.at(-1), /Reem stopped on this lease: the tenant disputes the renewal/);
  assert.ok((await timeline(r.id)).some((t) => /Reem stopped: the tenant disputes/.test(t)));

  await assert.rejects(R.mark(boss, r.id, 'auto_on'), /disputes this renewal/, 'it can not be handed back to Reem');
  await db.prepare('UPDATE lease_renewals SET auto = true WHERE id = ?').run(r.id);
  assert.equal(R.autoAnswer(await R.getRenewal(r.id), { intent: 'accept' }), null, 'a later acceptance waits for a person too');

  // Silence: no reminders go to a tenant who disputes it.
  await db.prepare('UPDATE lease_renewals SET waiting = NULL, last_out_at = last_out_at - 30 * 86400 WHERE id = ?').run(r.id);
  await R.chase();
  assert.equal(world.sent.length, mails);
});

/** A renewal the tenant disputed, answered by a person on day 2. */
async function disputedAndAnswered(boss) {
  const day = 86400000;
  const r = await start(boss);
  world.now = NOW + day;
  await arrives({ text: 'This increase is not legal, I will go to RDC' });
  await R.readInbound();
  world.now = NOW + 2 * day;
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nOur offer is within the RERA index.' });
  return r;
}
const DISPUTES = [{ intent: 'unclear', summary: 'Says it is not legal', dispute: true, disputeNote: 'Says the increase is not legal, cites RDC' }];

test('dispute: 25 days without a reply, a reminder is ready and a person sends it; twice, then No answer', async () => {
  const boss = await setup();
  stub({ replies: [...DISPUTES] });
  const day = 86400000;
  const r = await disputedAndAnswered(boss);
  const mails = world.sent.length;

  world.now = NOW + 26 * day; await R.disputeChase(); await R.chase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder, null, '24 days is not yet 25');
  world.now = NOW + 27 * day; await R.disputeChase(); await R.disputeChase(); await R.chase();
  let x = await R.getRenewal(r.id);
  assert.equal(x.dispute_reminder.n, 1, 'one reminder ready, however often the clock ticks');
  assert.equal(world.sent.length, mails, 'nothing goes to the tenant by itself');
  assert.match(world.pushes.at(-1), /No reply to the dispute for 25 days. Reminder 1 is ready/);

  const d = await R.draft(boss, { id: r.id, action: 'remind' });
  assert.match(d.text, /We wrote to you on 17 July 2026 about the renewal of your tenancy of PARK PLACE, Unit 610, and we have not heard back from you/);
  x = await R.send(boss, { id: r.id, action: 'remind' });
  assert.equal(x.dispute_reminder, null);
  assert.equal(world.sent.length, mails + 1);
  assert.match(lastMail(), /Our offer is within the RERA index/, 'our reply quoted underneath');
  await assert.rejects(R.send(boss, { id: r.id, action: 'remind' }), /no reminder waiting/, 'a second tap sends nothing');

  world.now = NOW + 51 * day; await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder, null, 'the 25 days start again from the reminder');
  world.now = NOW + 52 * day; await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder.n, 2);
  await R.send(boss, { id: r.id, action: 'remind' });

  world.now = NOW + 77 * day; await R.disputeChase();
  x = await R.getRenewal(r.id);
  assert.deepEqual([x.waiting, x.dispute_reminder], ['no_answer', null], 'no third reminder');
  assert.equal(world.sent.length, mails + 2);
  assert.match(world.pushes.at(-1), /after 2 dispute reminders/);
  assert.deepEqual((await timeline(r.id)).filter((t) => /ispute/.test(t)), [
    'step: Dispute reminder 1 ready: no reply for 25 days. Nothing goes until a person taps Send',
    'out: Dispute reminder 1 sent',
    'step: Dispute reminder 2 ready: no reply for 25 days. Nothing goes until a person taps Send',
    'out: Dispute reminder 2 sent',
    'step: No answer to the dispute after 2 reminders',
  ]);
});

test('dispute: a reminder still waiting is dropped when the tenant replies or the renewal ends; none while the tenant spoke last', async () => {
  const boss = await setup();
  stub({ replies: [...DISPUTES, { intent: 'unclear', summary: 'Still disagrees', dispute: true, disputeNote: 'Still says not legal' }] });
  const day = 86400000;
  const r = await disputedAndAnswered(boss);
  world.now = NOW + 27 * day; await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder.n, 1);

  world.now = NOW + 28 * day;
  await arrives({ text: 'I still say it is not legal' });
  await R.readInbound();
  await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder, null, 'the tenant answered: the reminder is dropped');
  await assert.rejects(R.send(boss, { id: r.id, action: 'remind' }), /no reminder waiting/);
  await R.mark(boss, r.id, 'seen'); // read, no reply: the tenant spoke last
  world.now = NOW + 60 * day; await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder, null, 'never a reminder after the tenant\'s own email');

  // Answered again, quiet again, then handled outside Reem: the reminder goes with it.
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nWe stay with our offer.' });
  world.now = NOW + 86 * day; await R.disputeChase();
  assert.equal((await R.getRenewal(r.id)).dispute_reminder.n, 1, 'counted again from the tenant\'s last email');
  await R.mark(boss, r.id, 'close');
  await R.disputeChase();
  assert.equal((await db.prepare(`SELECT count(*)::int AS n FROM lease_renewal_dispute_reminders WHERE status = 'ready'`).get()).n, 0);
});

test('an email Reem could not read shows why, and Read again reads it', async () => {
  const boss = await setup();
  let r = await R.send(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 42000 });
  let fail = true;
  R.useForTests({ readReply: async () => { if (fail) throw new Error('Reem could not read that: the answer was too long and got cut off.'); return { intent: 'question', summary: 'Asks about parking', dispute: false }; } });
  await arrives({ text: 'a long email' });
  await R.readInbound();
  const e = await db.prepare(`SELECT id, status, error FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'in'`).get(r.id);
  assert.deepEqual([e.status, e.error], ['error', 'Reem could not read that: the answer was too long and got cut off.']);
  fail = false;
  await R.reread(r.id, e.id);
  const again = await db.prepare('SELECT status, title, error FROM lease_renewal_events WHERE id = ?').get(e.id);
  assert.deepEqual([again.status, again.title, again.error], ['read', 'Asks about parking', null]);
  await assert.rejects(R.reread(r.id, e.id), /already been read/);
});

test('automatic: never a counter of its own; a second push-back, a question or not renewing waits for a person', async () => {
  const boss = await setup();
  stub({ replies: [
    { intent: 'counter', amount: 36000, summary: 'Asks for 36,000', asksLess: true, dispute: false },
    { intent: 'counter', amount: 36000, summary: 'Still asks for 36,000', asksLess: true, dispute: false },
  ] });
  let r = await autoStart(boss);
  await arrives({ text: '36,000?' });
  await R.readInbound();
  assert.equal((await R.getRenewal(r.id)).offer, 37800, 'the index rent, not the tenant\'s figure');
  await arrives({ text: 'still 36,000' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.offer, r.waiting], [37800, 'reply']);
  assert.match(world.pushes.at(-1), /needs you/);

  assert.equal(R.autoAnswer({ ...r, status: 'offer_sent', rent_source: { kind: 'manual' } }, { intent: 'reject' }), null);
  assert.equal(R.autoAnswer({ ...r, status: 'offer_sent', rent_source: { kind: 'manual' } }, { intent: 'question' }), null);
  assert.equal(R.autoAnswer({ ...r, status: 'offer_sent', offer: 37800, rent_source: { kind: 'manual' } }, { intent: 'counter', asksLess: true }), null,
    'an offer already at the index has nothing to fall back to');
  assert.equal(R.autoAnswer({ ...r, status: 'offer_sent', auto: false }, { intent: 'accept' }), null, 'switched off: a person answers');
});

test('a renewal started without the RERA index, or switched off, waits for a person as before', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }, { intent: 'accept', summary: 'Accepts', dispute: false }] });
  const r = await start(boss);
  assert.equal(r.auto, false);
  await arrives({ text: 'I accept' });
  await R.readInbound();
  assert.deepEqual([(await R.getRenewal(r.id)).status, world.sent.length], ['offer_sent', 1]);
});

test('scheduled: started more than 120 days ahead, the offer waits, then Reem sends it on the day', async () => {
  const boss = await setup();
  const later = { ...LEASE, end_date: '2026-12-31' }; // 169 days from NOW: the offer is due on 2 September
  stub({ leases: [later] });
  let r = await autoStart(boss);
  assert.equal(r.status, 'scheduled');
  assert.equal(world.sent.length, 0);
  assert.ok(!world.acts.some((a) => a.action === 'start'), 'saifsys has nothing yet');
  assert.deepEqual(await timeline(r.id), ['step: Offer ready: Reem sends it on 2 September 2026']);

  world.now = Date.parse('2026-09-01T06:00:00Z');
  await R.sendDue();
  assert.equal(world.sent.length, 0, 'not yet');
  world.now = Date.parse('2026-09-02T06:00:00Z');
  await R.sendDue();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.status, r.workflow_id, r.plan], ['offer_sent', 117, null]);
  assert.match(lastMail(), /Please reply to this email by 16 September 2026/, 'the reply-by date is from the day it went');
  assert.match(world.pushes.at(-1), /Reem sent the renewal offer/);
  await R.sendDue();
  assert.equal(world.sent.length, 1, 'once');
});

test('scheduled: a person can send it now or cancel it', async () => {
  const boss = await setup();
  stub({ leases: [{ ...LEASE, end_date: '2026-12-31' }] });
  let r = await autoStart(boss);
  assert.equal(await R.mark(boss, r.id, 'unschedule'), null);
  assert.ok(!(await R.getRenewal(r.id)), 'gone: the lease can start again');
  r = await autoStart(boss);
  r = await R.mark(boss, r.id, 'send_now');
  assert.equal(r.status, 'offer_sent');
});

test('on hold: no start, no scheduled offer, no nudge, with the reason shown; released, it goes on', async () => {
  const boss = await setup();
  stub();
  await assert.rejects(R.hold(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, reason: '  ' }), /Say why/);
  const h = await R.hold(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, reason: 'Owner is selling the unit' });
  assert.deepEqual([h.reason, h.by], ['Owner is selling the unit', 'Boss']);
  await assert.rejects(R.hold(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, reason: 'again' }), /already on hold/);
  await assert.rejects(autoStart(boss), /on hold: Owner is selling the unit \(Boss\)/);
  R.resetNudge();
  assert.equal(await R.nudge(), 0, 'a held lease is not nudged');
  assert.equal(world.sent.length, 0);

  const edited = await R.editHold(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, reason: 'Owner selling; buyer moves in' });
  assert.equal(edited.reason, 'Owner selling; buyer moves in', 'the reason can be changed while on hold');
  await R.release(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date });
  await assert.rejects(R.editHold(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, reason: 'changed later' }), /no longer on hold/,
    'once released the reason is the record');
  await assert.rejects(R.release(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date }), /not on hold/);
  assert.equal((await autoStart(boss)).status, 'offer_sent', 'released: it starts as normal');
  const kept = await db.prepare('SELECT reason, released_at FROM lease_renewal_holds').all();
  assert.equal(kept.length, 1, 'the released hold and its reason are kept');
  assert.ok(kept[0].released_at);
});

test('on hold: a scheduled offer waits on its day and goes once released; the timeline keeps the reason', async () => {
  const boss = await setup();
  const later = { ...LEASE, end_date: '2026-12-31' };
  stub({ leases: [later] });
  const r = await autoStart(boss);
  assert.equal(r.status, 'scheduled');
  await R.hold(boss, { lease_id: later.lease_id, end_date: later.end_date, reason: 'Legal case open' });
  world.now = Date.parse('2026-09-02T06:00:00Z');
  await R.sendDue();
  assert.equal(world.sent.length, 0, 'held: nothing sent');
  assert.equal((await R.getRenewal(r.id)).waiting, null, 'and no error raised');
  await assert.rejects(R.mark(boss, r.id, 'send_now'), /on hold/);
  await R.release(boss, { lease_id: later.lease_id, end_date: later.end_date });
  await R.sendDue();
  assert.equal((await R.getRenewal(r.id)).status, 'offer_sent');
  const steps = await timeline(r.id);
  assert.ok(steps.includes('step: Put on hold: Legal case open'));
  assert.ok(steps.includes('step: Hold released (it was: Legal case open)'));
  // Once the offer has gone, a hold is refused: Take over is the way to stop Reem then.
  await assert.rejects(R.hold(boss, { lease_id: later.lease_id, end_date: later.end_date, reason: 'late' }), /already gone/);
});

test('RERA index checked: kept with who and when, checking again replaces it, and the nudge leaves it out', async () => {
  const boss = await setup();
  stub({ leases: [LEASE, { ...LEASE, lease_id: 295, unit: '611' }] });
  await assert.rejects(R.reraChecked(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, pct: '' }), /Pick the %/);
  await assert.rejects(R.reraChecked(boss, { lease_id: 999, end_date: LEASE.end_date, pct: 5 }), /not in saifsys/);
  const c = await R.reraChecked(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, pct: 10 });
  assert.deepEqual([c.pct, c.by], [10, 'Boss']);
  assert.ok(c.at > 0);
  const again = await R.reraChecked(boss, { lease_id: LEASE.lease_id, end_date: LEASE.end_date, pct: 15 });
  assert.equal(again.pct, 15, 'checked again: the new % replaces the old');
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM lease_renewal_rera_checks').get()).n, 1);
  R.resetNudge();
  assert.equal(await R.nudge(), 1, 'only the unchecked lease is nudged');
  assert.match(world.pushes.at(-1), /611 is due/);
});

test('the RERA check: leases 120 days from the end that nobody started are told once, in one push', async () => {
  const boss = await setup();
  stub({ leases: [LEASE, { ...LEASE, lease_id: 295, unit: '611' }, { ...LEASE, lease_id: 296, end_date: '2026-12-31' }] });
  R.resetNudge();
  assert.equal(await R.nudge(), 2, 'the one 169 days away is not due yet');
  assert.match(world.pushes.at(-1), /2 leases are due: check the RERA index/);
  R.resetNudge();
  assert.equal(await R.nudge(), 0, 'each lease once');
});

// ---------- staff can step in ----------

test('take over: staff run it by hand, and can hand it back', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }] });
  let r = await autoStart(boss);
  r = await R.mark(boss, r.id, 'auto_off');
  assert.equal(r.auto, false);
  await arrives({ text: 'I accept' });
  await R.readInbound();
  assert.deepEqual([(await R.getRenewal(r.id)).status, world.sent.length], ['offer_sent', 1], 'Reem sent nothing');
  r = await R.mark(boss, r.id, 'auto_on');
  assert.equal(r.auto, true);
  assert.deepEqual((await timeline(r.id)).filter((t) => t.startsWith('step')), ['step: Taken over: staff run it by hand', 'step: Handed back to Reem']);
});

test('handled outside Reem: a reply on the old thread is kept, but not read, answered or copied to saifsys', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }] });
  let r = await autoStart(boss);
  await R.mark(boss, r.id, 'close');
  const [sent, acts, mirrored] = [world.sent.length, world.acts.length, world.mirrored.length];
  const offerId = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'out'`).get(r.id)).message_id;
  assert.equal(await arrives({ text: 'I accept', inReplyTo: offerId }), true, 'kept here, so Tenant care does not answer it either');
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.status, world.sent.length, world.acts.length, world.mirrored.length], ['closed', sent, acts, mirrored]);
  assert.equal(world.replies.length, 1, 'the AI never read it');
  assert.equal((await timeline(r.id)).at(-1), 'in: Tenant emailed (handled outside Reem)');
  assert.match(world.pushes.at(-1), /handled outside Reem/);
});

test('when something breaks Reem stops on that lease and tells staff', async () => {
  const boss = await setup();
  stub({ replies: [{ intent: 'counter', amount: 36000, summary: 'Asks for 36,000', asksLess: true, dispute: false }] });
  let r = await autoStart(boss);
  R.useForTests({ act: async () => { throw new Error('saifsys is down'); } });
  await arrives({ text: 'Can you do 36,000?' });
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.deepEqual([r.auto, r.waiting], [false, 'reply']);
  assert.match(world.pushes.at(-1), /Reem stopped on this lease: .*saifsys is down.*take it from here/);
  assert.match((await timeline(r.id)).at(-1), /step: Reem stopped/);
});

test('papers still wrong after three tries: Reem stops', async () => {
  const boss = await setup();
  const wrongDocs = { agreement: 'none', cheques: [], unreadable: [] };
  stub({ replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }], docs: [wrongDocs, wrongDocs, wrongDocs, wrongDocs] });
  let r = await autoStart(boss);
  await arrives({ text: 'I accept' });
  await R.readInbound();
  await R.send(boss, { id: r.id, action: 'accept' }); // a person sends the contract
  R.useForTests({ fetch: async () => ({ attachments: [{ contentType: 'image/jpeg', filename: 'x.jpg', content: Buffer.from('x') }] }) });
  for (let i = 0; i < 4; i++) { await arrives({ text: `try ${i}` }); await R.readInbound(); }
  r = await R.getRenewal(r.id);
  assert.equal((await timeline(r.id)).filter((t) => t === 'out: Asked to fix the papers').length, 3);
  assert.deepEqual([r.auto, r.waiting], [false, 'papers']);
  assert.match(world.pushes.at(-1), /still not right after 3 tries/);
});

test('pause all: Reem answers nothing and sends no scheduled offer until it is back on', async () => {
  const boss = await setup();
  stub({ leases: [LEASE, { ...LEASE, lease_id: 296, end_date: '2026-12-31' }], replies: [{ intent: 'accept', summary: 'Accepts', dispute: false }] });
  const r = await autoStart(boss);
  const later = await R.send(boss, { action: 'start', lease_id: 296, rent: 42000, rera_pct: 5 });
  await db.prepare('UPDATE lease_renewal_settings SET paused = true').run();
  await arrives({ text: 'I accept' });
  await R.readInbound();
  assert.deepEqual([(await R.getRenewal(r.id)).status, world.sent.length], ['offer_sent', 1]);
  world.now = Date.parse('2026-09-02T06:00:00Z');
  await R.sendDue();
  assert.equal((await R.getRenewal(later.id)).status, 'scheduled');
  await db.prepare('UPDATE lease_renewal_settings SET paused = false').run();
  await R.sendDue();
  assert.equal((await R.getRenewal(later.id)).status, 'offer_sent');
});

// ---------- the offer's figures ----------

test('the offer for unit 604: each charge with its VAT, the total, and what cheque 1 is made of', async () => {
  const boss = await setup();
  stub();
  const dates = ['2027-02-18', '2027-04-18', '2027-06-18', '2027-08-18', '2027-10-18', '2027-12-18'];
  R.useForTests({ act: async (m, action, body) => {
    world.acts.push({ action, ...body });
    return { quote: {
      proposed_rent: 60690, rera: 300, grand_total: 75690, start_date: '2027-02-18', end_date: '2028-02-17', terms_text: '', required_documents_text: '',
      fees: { chiller: 8000, admin: 1500, parking: 3000, small_store: 1500, big_store: 0, chiller_shown: true },
      cheques: dates.map((date, i) => ({ date, amount: i === 0 ? 18450 : 11448, type: 'rent' })), cheques_total: 75690,
    } };
  } });
  const d = await R.draft(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 60690, cheques: 6 });
  assert.match(d.text, new RegExp([
    '- Annual rent: AED 60,690',
    '- Chiller fee: AED 8,000 + 5% VAT AED 400 = AED 8,400',
    '- Admin fee: AED 1,500 + 5% VAT AED 75 = AED 1,575',
    '- Additional parking slot: AED 3,000 + 5% VAT AED 150 = AED 3,150',
    '- Small storeroom: AED 1,500 + 5% VAT AED 75 = AED 1,575',
    '- Total VAT: AED 700',
    '- Ejari fee: AED 300',
    '- Total: AED 75,690',
    '- Payment by 6 cheques:',
    '  1. 18 February 2027: AED 18,450 (rent AED 10,115 + chiller AED 1,335 + chiller VAT AED 400 + admin fee with VAT AED 1,575 + additional parking slot with VAT AED 3,150 + small storeroom with VAT AED 1,575 + Ejari fee AED 300)',
    '  2. 18 April 2027: AED 11,448 (rent AED 10,115 + chiller AED 1,333)',
  ].join('\n').replace(/[()+.]/g, '\\$&')));
  assert.match(d.text, /6\. 18 December 2027: AED 11,448/);
});

test('the admin fee starts at 1,500 for every renewal', async () => {
  await setup();
  stub();
  R.useForTests({ act: async () => ({ quote: { ...quoteOf(36000), fees: { admin: 900, chiller: 0, chiller_shown: false } } }) });
  assert.equal((await R.startFees(LEASE.lease_id)).admin, 1500);
});

test('Bcc: every renewal email goes silently to the addresses in Settings, and the tenant never sees them', async () => {
  const boss = await setup();
  stub();
  await db.prepare(`UPDATE lease_renewal_settings SET bcc = '["accounts@ainalreempro.com", "boss@ainalreempro.com", "TENANT@mail.com"]'`).run();
  await start(boss);
  const m = world.sent.at(-1);
  assert.deepEqual(m.envelope.to.sort(), ['accounts@ainalreempro.com', 'boss@ainalreempro.com', 'tenant@mail.com']);
  assert.doesNotMatch(lastMail(), /^Bcc:/mi, 'not in the email itself');
  assert.doesNotMatch(lastMail(), /accounts@ainalreempro/);
});

test('Bcc: accounts@ is copied by default', async () => {
  await setup();
  stub();
  assert.equal((await R.settings()).bcc[0], 'accounts@ainalreempro.com', 'accounts@ by default');
});

test('EV charger: 700 + VAT on the offer and in cheque 1, and its fee goes to saifsys', async () => {
  const boss = await setup();
  stub();
  R.useForTests({ act: async (m, action, body) => {
    world.acts.push({ action, ...body });
    return { quote: {
      proposed_rent: 50000, rera: 300, grand_total: 50000 + 1575 + 3150 + 735 + 300, start_date: '2026-11-01', end_date: '2027-10-31', terms_text: '', required_documents_text: '',
      fees: { chiller: 0, admin: 1500, parking: 3000, small_store: 0, big_store: 0, ev: 700, chiller_shown: false },
      cheques: [{ date: '2026-11-01', amount: 12500 + 1575 + 3150 + 735 + 300, type: 'rent' }, ...['2027-02-01', '2027-05-01', '2027-08-01'].map((date) => ({ date, amount: 12500, type: 'rent' }))],
      cheques_total: 55760,
    } };
  } });
  const d = await R.draft(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 50000, cheques: 4, ev_fee: 700, additional_parking_fee: 3000 });
  assert.equal(world.acts.at(-1).ev_fee, 700);
  assert.match(d.text, /- EV charger: AED 700 \+ 5% VAT AED 35 = AED 735/);
  assert.match(d.text, /- Total: AED 55,760/);
  assert.match(d.text, /1\. 1 November 2026: AED 18,260 \(rent AED 12,500 \+ admin fee with VAT AED 1,575 \+ additional parking slot with VAT AED 3,150 \+ EV charger with VAT AED 735 \+ Ejari fee AED 300\)/);
});

test('Pest control & cleaning: its fee + VAT on the offer and in cheque 1, and its fee goes to saifsys', async () => {
  const boss = await setup();
  stub();
  R.useForTests({ act: async (m, action, body) => {
    world.acts.push({ action, ...body });
    return { quote: {
      proposed_rent: 52000, rera: 300, grand_total: 52000 + 1575 + 3276 + 300, start_date: '2026-11-01', end_date: '2027-10-31', terms_text: '', required_documents_text: '',
      fees: { chiller: 0, admin: 1500, parking: 0, small_store: 0, big_store: 0, ev: 0, pest: 3120, chiller_shown: false },
      cheques: [{ date: '2026-11-01', amount: 13000 + 1575 + 3276 + 300, type: 'rent' }, ...['2027-02-01', '2027-05-01', '2027-08-01'].map((date) => ({ date, amount: 13000, type: 'rent' }))],
      cheques_total: 57151,
    } };
  } });
  const d = await R.draft(boss, { action: 'start', lease_id: LEASE.lease_id, rent: 52000, cheques: 4, pest_fee: 3120 });
  assert.equal(world.acts.at(-1).pest_fee, 3120);
  assert.match(d.text, /- Pest control & cleaning: AED 3,120 \+ 5% VAT AED 156 = AED 3,276/);
  assert.match(d.text, /- Total: AED 57,151/);
  assert.match(d.text, /1\. 1 November 2026: AED 18,151 \(rent AED 13,000 \+ admin fee with VAT AED 1,575 \+ pest control & cleaning with VAT AED 3,276 \+ Ejari fee AED 300\)/);
});

test('an email that failed is tried again, further apart each time, never twice at once, and not for an ended renewal', async () => {
  const boss = await setup();
  stub();
  let fail = true;
  let release;
  const sends = [];
  R.useForTests({ send: async (acc, pw, m) => { sends.push(m); if (fail) throw new Error('mailbox busy'); if (release) await new Promise((ok) => { release = ok; }); world.sent.push(m); } });
  const r = await start(boss);
  const out = () => db.prepare(`SELECT status, tries FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'out'`).get(r.id);
  assert.deepEqual(await out(), { status: 'failed', tries: 1 });
  await R.resend();
  assert.equal(sends.length, 1, 'not again within 3 minutes');
  world.now = NOW + 180_000; await R.resend();
  assert.deepEqual([sends.length, (await out()).tries], [2, 2]);
  world.now = NOW + 400_000; await R.resend();
  assert.equal(sends.length, 2, 'the next try waits 6 minutes after the last');
  // A slow mail server: the clock's retry and a second retry reach the same email together.
  fail = false; release = true;
  world.now = NOW + 3_600_000;
  const first = R.resend();
  await new Promise((ok) => setTimeout(ok, 20));
  await R.resend();
  release(); await first;
  assert.equal(world.sent.length, 1, 'the tenant gets it once');
  assert.equal((await out()).status, 'sent');
  // An ended renewal's failed email stays where it is.
  fail = true; release = null;
  await db.prepare(`UPDATE lease_renewal_events SET status = 'failed', tries = 1, tried_at = 0 WHERE renewal_id = ?`).run(r.id);
  await db.prepare(`UPDATE lease_renewals SET status = 'closed' WHERE id = ?`).run(r.id);
  const before = sends.length;
  await R.resend();
  assert.equal(sends.length, before);
});

// ---------- emailing the team ----------

test('Email someone: Reem drafts it from the lease, it goes from the person\'s own mailbox, and stays out of the tenant thread', async () => {
  const boss = await setup();
  stub();
  const asked = [];
  let kicked = 0;
  R.useForTests({
    mailbox: async () => ({ address: 'francis@ainalreempro.com', canSend: true }),
    kick: () => { kicked += 1; },
    teamEmail: async (x) => { asked.push(x); return { subject: 'Accounts review: PARK PLACE 610', body: 'Dear Accounts Team,\n\nPlease review.' }; },
    caseSummary: async (x) => { story = x.story; return null; },
  });
  let story = '';
  const r = await start(boss);
  const sentToTenant = world.sent.length;

  const d = await R.teamMailDraft({ ...boss, name: 'Francis' }, r.id, { reason: 'accounts', to: ['accounts@ainalreempro.com'] });
  assert.equal(d.subject, 'Accounts review: PARK PLACE 610');
  assert.match(asked[0].facts, /AED 39,600 a year/, 'the renewal\'s own figures');
  assert.match(asked[0].facts, /Where it stands: The offer was sent/);
  assert.match(asked[0].reason, /^Accounts review/);
  assert.equal(asked[0].sender, 'Francis');
  await assert.rejects(R.teamMailDraft(boss, r.id, { reason: 'other' }), /what the email is about/);

  await assert.rejects(R.teamMailSend(boss, r.id, { to: ['acount@ainalreempro.com'], subject: 's', text: 't' }), /not in the company address book/);
  await assert.rejects(R.teamMailSend(boss, r.id, { to: ['someone@gmail.com'], subject: 's', text: 't' }), /not in the company address book/);
  await R.teamMailSend(boss, r.id, { reason: 'accounts', to: ['accounts@ainalreempro.com'], cc: ['rona@ainalreempro.com'], subject: d.subject, text: d.body });

  const draft = await db.prepare('SELECT * FROM email_drafts WHERE user_id = ?').get(boss.id);
  assert.equal(draft.from_addr, 'francis@ainalreempro.com', 'from the person, never the Tenant care inbox');
  assert.equal(draft.status, 'approved', 'handed to the outbox');
  assert.deepEqual(JSON.parse(draft.cc_addrs), ['rona@ainalreempro.com']);
  assert.equal(kicked, 1);
  assert.equal(world.sent.length, sentToTenant, 'nothing through the Tenant care inbox');
  assert.deepEqual((await timeline(r.id)).at(-1), 'team: Emailed accounts@ainalreempro.com · Accounts review');

  // Not part of the emails with the tenant, so the advisors and the RDC pack never read it as one.
  await R.casePack(await R.getRenewal(r.id));
  assert.match(story, /Offer sent/);
  assert.doesNotMatch(story, /Please review|Accounts review/);
});

test('Email someone: a mailbox that cannot send is refused, and nothing is drafted', async () => {
  const boss = await setup();
  stub();
  R.useForTests({ mailbox: async () => ({ address: 'me@ainalreempro.com', canSend: false }), kick: () => {} });
  const r = await start(boss);
  assert.match((await R.teamMailSetup(boss)).problem, /reading only/);
  await assert.rejects(R.teamMailSend(boss, r.id, { to: ['accounts@ainalreempro.com'], subject: 's', text: 't' }), /cannot send/);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM email_drafts').get()).n, 0);
});

// ---------- the chat beside a renewal ----------

test('the chat beside a renewal: one per person, it knows the lease and the emails, and no one else\'s chat gets it', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss);
  const { conversationId } = await R.renewalChat({ ...boss, name: 'Boss' }, r.id);
  assert.deepEqual(await R.renewalChat(boss, r.id), { conversationId }, 'opened again: the same chat');
  assert.equal((await db.prepare('SELECT title FROM conversations WHERE id = ?').get(conversationId)).title, 'PARK PLACE 610 · lease renewal');

  const brief = await R.renewalChatBrief({ ...boss, name: 'Boss' }, conversationId);
  assert.match(brief, /<lease_renewal>/);
  assert.match(brief, /Where it stands: The offer was sent/);
  assert.match(brief, /Lease L-7 in saifsys[\s\S]*chiller fee AED 3,500/, 'the old lease, with its charges');
  assert.match(brief, /We wrote to the tenant[^:]*: Offer sent/, 'the whole story, with the emails');

  const other = { id: await makeUser('Other') };
  assert.equal(await R.renewalChatBrief(other, conversationId), null, 'not their chat');
  const { id: plain } = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(boss.id, 'hello');
  assert.equal(await R.renewalChatBrief(boss, plain), null, 'an ordinary chat knows nothing of it');
  const { conversationId: theirs } = await R.renewalChat(other, r.id);
  assert.notEqual(theirs, conversationId, 'each person has their own');
});

test('a reply goes on the same thread like Reply All: the tenant\'s email quoted underneath, whoever they copied kept on Cc, no notice again', async () => {
  const boss = await setup();
  const addr = (...a) => ({ value: a.map((address) => ({ address })) });
  stub({ files: { '1:900': { from: addr(LEASE.email), to: addr('care@company.com'), cc: addr('brother@mail.com', 'accounts@ainalreempro.com'),
    subject: 'Re: Lease renewal', date: new Date(NOW), text: 'Can you lower the rent please?' } } });
  const r = await start(boss);
  await R.claim({ uid: 900, from: LEASE.email, subject: 'Re: Lease renewal', text: 'Can you lower the rent please?', messageId: '<t1@mail.com>', at: 1 }, 1);
  const d = await R.draft(boss, { id: r.id, action: 'reply', words: 'We will check.' });
  assert.deepEqual(d.cc, ['brother@mail.com'], 'accounts@ is already the Bcc, so not Cc too');
  assert.deepEqual(d.attachments, []);
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nWe will check.' });
  const m = lastMail();
  assert.match(m, /In-Reply-To: <t1@mail\.com>/);
  assert.match(m, /Subject: Re: Lease renewal: PARK PLACE, Unit 610/);
  assert.match(m, /Cc: brother@mail\.com/);
  assert.match(m, /Can you lower the rent please\?/, 'the tenant\'s email is quoted underneath');
  assert.doesNotMatch(m, /Renewal notice/, 'the notice is not sent again');
  assert.ok(world.sent.at(-1).envelope.to.includes('brother@mail.com'));
  // The next email (a reminder, say) quotes our reply and keeps the Cc.
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nA follow-up.' });
  assert.match(lastMail(), /Cc: brother@mail\.com/);
  assert.match(lastMail(), /We will check\./);
});

// ---------- a renewal the staff ran in saifsys ----------

test('a renewal the staff ran in saifsys opens with who did what; an old saifsys is said plainly', async () => {
  const boss = await setup();
  // The route run as Express runs it, without a socket: what it answers, or the error it hands on.
  const get = (url) => new Promise((done) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(body) { done({ status: this.code, body }); } };
    R.leaseRenewalRoutes({ method: 'GET', url, user: boss, headers: {}, query: {} }, res, (err) => done({ status: err?.status || 404, body: { error: err?.message || 'Not found' } }));
  });
  const asked = [];
  const history = [{ workflow_id: 99, status: 'rejected', rejected_by: 'A Staff', tenant_response: 'Need to discuss the rent', events: [], messages: [] }];
  R.useForTests({ ask: async (module, action, params) => { asked.push([module, action, params]); return { ok: true, renewals: history }; } });
  const ok = await get('/saifsys/150');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.renewals, history);
  assert.deepEqual(asked, [['realestate', 'renewal_history', { lease_id: 150 }]]);

  assert.equal((await get('/saifsys/abc')).status, 404); // not a lease: saifsys is not asked
  assert.equal(asked.length, 1);

  // saifsys before its update: the person is told what is missing, not "Unknown action".
  R.useForTests({ ask: async () => { throw Object.assign(new Error('saifsys said: Unknown Real Estate action.'), { status: 502 }); } });
  const old = await get('/saifsys/150');
  assert.equal(old.status, 502);
  assert.match(old.body.error, /not been uploaded/);
});

// ---------- taking over a renewal the staff ran in saifsys ----------

// saifsys's log of the renewal the staff ran on LEASE: offered, the tenant asked to discuss, rejected.
const T = Math.floor(NOW / 1000); // the test's now: saifsys's log is before it, the portal's news after
const STAFF_LOG = [
  { id: 500, type: 'admin_send_renewal_notice', text: 'Renewal notice email sent', by: 'A Staff', tenant: false, ts: T - 50 * 86400 },
  { id: 519, type: 'notice_opened', text: 'Tenant opened renewal notice in portal.', by: 'Tenant', tenant: true, ts: T - 40 * 86400 },
  { id: 520, type: 'decision_negotiate', text: 'Need to discuss the rent', by: 'Tenant', tenant: true, ts: T - 40 * 86400 + 34 },
  { id: 525, type: 'admin_reject', text: 'Renewal workflow rejected by admin.', by: 'A Staff', tenant: false, ts: T - 36 * 86400 },
];
const STAFF_FEES = { admin: 1500, chiller: 8000, parking: 0, small_store: 0, big_store: 0, ev: 0, pest: 0 };

/** The world with a staff renewal (#99) on the lease. log grows as the tenant acts in the portal. */
function staffWorld({ lease = { ...LEASE, saifsys_rejected: true }, was = 'rejected', log = [...STAFF_LOG], replies = [] } = {}) {
  stub({ leases: [lease], replies });
  world.log = log;
  R.useForTests({
    ask: async (module, action) => {
      if (`${module}/${action}` === 'realestate/renewals_due') return { ok: true, leases: [lease] };
      if (`${module}/${action}` === 'realestate/renewal_history') return { ok: true, renewals: [{ workflow_id: 99, status: 'negotiation', events: world.log, messages: [] }] };
      if (`${module}/${action}` === 'legal/lease') return { ok: true, lease: { lease: { id: 294, number: 'L-7', status: 'active' }, ejari: {}, saifsys_legal: { cases: [] } } };
      if (`${module}/${action}` === 'legal/leases') return { ok: true, leases: [] };
      throw new Error(`unexpected ask ${module}/${action}`);
    },
    act: async (module, action, body) => {
      world.acts.push({ action, ...body });
      if (action === 'takeover') {
        world.log.push({ id: 734, type: 'reem_takeover', text: 'Taken over in Reem', by: 'Care', tenant: false, ts: T });
        return { renewal: { workflow_id: 99, status: 'negotiation', was, proposed_rent: 39600, cheques: 3, fees: STAFF_FEES } };
      }
      if (action === 'quote') return { quote: { ...quoteOf(body.rent), fees: { admin: body.admin_fees, chiller: body.chiller_charges, chiller_shown: true } } };
      if (action === 'contract') return { contract: { name: 'contract_525.pdf', data: Buffer.from('%PDF-saifsys-contract').toString('base64') } };
      return { renewal: { workflow_id: body.workflow_id } };
    },
  });
}
const saifsysLine = (id) => db.prepare('SELECT kind, title, body, status, data, at FROM lease_renewal_events WHERE renewal_id = ? ORDER BY at, id').all(id);

test('Take over: the staff\'s rejected renewal carries on in Reem, same renewal, nothing sent, the tenant\'s last word waiting', async () => {
  const boss = await setup();
  staffWorld({ replies: [{ intent: 'unclear', summary: 'Wants to discuss the rent', dispute: false, asksLess: true }] });
  const r = await R.takeover(boss, LEASE.lease_id);

  // The same saifsys renewal, at the staff's rent and cheques, priced with the staff's charges.
  assert.equal(r.status, 'negotiating');
  assert.equal(r.workflow_id, 99);
  assert.equal(r.offer, 39600);
  assert.equal(r.cheques, 3);
  assert.equal(r.auto, false);
  assert.deepEqual(world.acts.map((a) => a.action), ['takeover', 'quote']);
  assert.equal(world.acts[1].admin_fees, 1500);
  assert.equal(world.acts[1].chiller_charges, 8000);
  assert.equal(world.sent.length, 0); // no email: a second offer would only confuse the tenant

  // What happened in saifsys is on the timeline, under the day it happened.
  const t = await saifsysLine(r.id);
  assert.match(t[0].title, /A Staff, in saifsys: sent the renewal notice/);
  assert.equal(Number(t[0].at), T - 50 * 86400);
  assert.match(t[1].title, /Tenant, in the portal: opened the notice/);
  assert.match(t[3].title, /A Staff, in saifsys: rejected the renewal/);
  assert.match(t[4].title, /Taken over from saifsys \(it was rejected there\)/);
  // The tenant's unanswered word is read like an email and waits for a person.
  assert.equal(t[2].kind, 'in');
  assert.equal(t[2].body, 'Need to discuss the rent');
  assert.equal(t[2].status, 'read');
  assert.equal(t[2].data.via, 'portal');
  assert.equal(r.waiting, 'reply');
  assert.equal(r.portal_seen, 734);

  await assert.rejects(R.takeover(boss, LEASE.lease_id), /already in Reem/);
});

test('Take over: a reply goes by email and into the portal; what the tenant does in the portal comes in like an email', async () => {
  const boss = await setup();
  staffWorld({ replies: [{ intent: 'unclear', summary: 'Wants to discuss the rent', dispute: false }, { intent: 'accept', summary: 'Accepts', dispute: false }] });
  const r = await R.takeover(boss, LEASE.lease_id);

  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nHappy to discuss. The rent follows the index.' });
  assert.equal(world.sent.length, 1);
  const note = world.mirrored.find((m) => m.action === 'note' && /Email to the tenant/.test(m.message));
  assert.equal(note.to_tenant, true); // saifsys shows it to the tenant in the portal
  assert.match(note.text, /Happy to discuss/);

  // Nothing new in the portal: nothing comes in.
  assert.equal(await R.checkPortal(), 0);

  // The tenant accepts in the portal, and uploads a paper there.
  world.log.push({ id: 800, type: 'reem_email', text: 'Email to the tenant', by: 'Care', tenant: false, ts: T + 100 });
  world.log.push({ id: 801, type: 'decision_accept', text: 'Decision: accept', by: 'Tenant', tenant: true, ts: T + 200 });
  world.log.push({ id: 802, type: 'document_uploaded', text: 'passport: p.pdf', by: 'Tenant', tenant: true, ts: T + 300 });
  assert.equal(await R.checkPortal(), 1);
  await R.readInbound();
  const after = await R.getRenewal(r.id);
  assert.equal(after.portal_seen, 802);
  assert.equal(after.waiting, 'reply');
  const t = await saifsysLine(r.id);
  const came = t.find((e) => e.kind === 'in' && Number(e.at) === T + 200);
  assert.equal(came.body, 'I accept the renewal offer.');
  assert.equal(came.status, 'read');
  assert.ok(t.some((e) => /Tenant, in the portal: uploaded a paper/.test(e.title)));
  assert.ok(world.pushes.some((p) => /uploaded a paper in the tenant portal/.test(p)));

  // Read once: the same lines are not taken in again.
  assert.equal(await R.checkPortal(), 0);
});

test('Take over: an unfinished renewal can be taken; a lease with none, or one Reem already runs, cannot; a renewal Reem started stays email only', async () => {
  const boss = await setup();
  // Unfinished: the staff sent the notice and left it.
  staffWorld({ lease: { ...LEASE, saifsys_renewal: 'notice_sent' }, was: 'notice_sent', log: [STAFF_LOG[0]] });
  const r = await R.takeover(boss, LEASE.lease_id);
  assert.equal(r.status, 'negotiating');
  assert.equal(r.waiting, null); // the tenant has said nothing yet
  assert.match((await saifsysLine(r.id)).at(-1).title, /it was notice sent there/);

  // No staff renewal on the lease: there is nothing to take over.
  await setup();
  staffWorld({ lease: { ...LEASE } });
  await assert.rejects(R.takeover(boss, LEASE.lease_id), /no renewal for this lease in saifsys/);
  assert.equal(world.acts.length, 0);

  // A renewal Reem started itself: its emails are not copied to the portal.
  const boss2 = await setup();
  stub();
  const own = await start(boss2);
  assert.equal(own.portal_seen, null);
  assert.ok(world.mirrored.filter((m) => m.action === 'note').every((m) => !m.to_tenant));
  assert.equal(await R.checkPortal(), 0);
});

// ---------- the emails written before the takeover ----------

/** An email in the Tenant care inbox from before the takeover. */
const pastMail = (n, from, at, text, extra = {}) => ({
  messageId: `<past-${n}@mail>`, from, name: from === LEASE.email ? 'Mohamed Saeed' : 'Gautam', to: [from === LEASE.email ? 'care@company.com' : LEASE.email],
  cc: [], subject: 'Re: Renewal of PARK PLACE 610', text, at, raw: Buffer.from(`Message-ID: <past-${n}@mail>\r\nFrom: ${from}\r\nTo: x@y.z\r\nSubject: Re: Renewal\r\n\r\n${text}`), attachments: [], ...extra,
});

test('Take over: the emails the staff and the tenant wrote are brought onto the timeline; answered, nothing waits and nothing is sent', async () => {
  const boss = await setup();
  staffWorld();
  world.past = [
    pastMail(1, LEASE.email, T - 49 * 86400, 'DLD allows no increase.'),
    pastMail(2, 'gautam@company.com', T - 30 * 86400, 'Please find the revised contract.', {
      cc: ['tenant@mail.com', 'jacob@company.com'],
      attachments: [{ filename: 'contract.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-revised') }],
    }),
    pastMail(3, 'agent@broker.com', T - 29 * 86400, 'I act for the tenant.'), // neither the tenant nor us: left out
    pastMail(4, LEASE.email, T - 20 * 86400, 'Two cheques please.'),
    pastMail(5, 'care@company.com', T - 10 * 86400, 'Management refuses. Deadline 6 PM.'),
  ];
  const r = await R.takeover(boss, LEASE.lease_id);

  assert.equal(world.pastAsked.email, LEASE.email);
  assert.equal(world.pastAsked.since, Date.parse('2025-10-31T00:00:00Z') / 1000); // a year before the end, the lease's start being later
  const t = await saifsysLine(r.id);
  const mails = t.filter((e) => e.data?.past);
  assert.deepEqual(mails.map((e) => e.kind), ['in', 'out', 'in', 'out']);
  assert.equal(mails[1].body, 'Please find the revised contract.');
  assert.equal(mails[1].data.name, 'Gautam');
  assert.deepEqual(mails[1].data.cc, ['jacob@company.com']);
  assert.equal(mails[1].status, 'sent');
  const files = await db.prepare('SELECT name FROM lease_renewal_files WHERE renewal_id = ?').all(r.id);
  assert.deepEqual(files.map((f) => f.name), ['contract.pdf']);

  // The staff wrote last: the September "discuss" was answered, nothing waits, and Reem read nothing.
  const after = await R.getRenewal(r.id);
  assert.equal(after.waiting, null);
  assert.equal(after.last_out_at, null); // so the silence reminders do not email the tenant by themselves
  assert.ok(t.filter((e) => e.kind === 'in').every((e) => e.status === 'read'));
  assert.equal(world.sent.length, 0);
  assert.ok(!world.mirrored.some((m) => /Please find the revised|DLD allows/.test(m.text || '')));
  await R.chase();
  assert.equal(world.sent.length, 0);

  // The tenant answers the staff's last email: it lands on this renewal, by its thread.
  assert.equal(await R.claim({ uid: 900, from: 'other@mail.com', inReplyTo: '<past-5@mail>', subject: 'Re', text: 'OK, I accept.', at: T + 60 }, 1), true);
  assert.ok((await saifsysLine(r.id)).some((e) => e.kind === 'in' && e.body === 'OK, I accept.' && e.data.via === 'thread'));

  // Bringing them in again adds nothing.
  assert.equal((await R.bringInPast(boss, r.id)).n, 0);

  // A mailbox that answers with emails the tenant is not on (Titan did, 2026-11-18): none
  // come in, and any brought in before are taken off with their files.
  const bad = await db.prepare(`INSERT INTO lease_renewal_events (renewal_id, kind, title, body, message_id, status, data, at)
    VALUES (?, 'out', 'Emailed the tenant: Move out Procedure - Ayla 405', 'x', '<other@mail>', 'sent', '{"past": true}', ?) RETURNING id`).run(r.id, T - 2 * 86400);
  world.past = [...world.past, pastMail(6, 'care@company.com', T - 86400, 'Your cheque bounced.', { to: ['someone@else.com'] })];
  const again = await R.bringInPast(boss, r.id);
  assert.equal(again.n, 0);
  assert.equal(again.removed, 1);
  const left = await saifsysLine(r.id);
  assert.ok(!left.some((e) => e.id === bad.id || /Ayla 405|bounced/.test(`${e.title} ${e.body}`)));
  assert.equal(left.filter((e) => e.data?.past).length, 4);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_renewal_files WHERE renewal_id = ?').get(r.id)).n, 1);
});

test('Take over: a last email from the tenant nobody answered waits for a person', async () => {
  const boss = await setup();
  staffWorld({ replies: [{ intent: 'unclear', summary: 'Wants to discuss the rent', dispute: false }, { intent: 'unclear', summary: 'Asks for two cheques', dispute: false, asksLess: true }] });
  const r = await R.takeover(boss, LEASE.lease_id); // the inbox had nothing yet: the portal's "discuss" is read
  world.past = [pastMail(1, 'care@company.com', T - 30 * 86400, 'Revised offer.'), pastMail(2, LEASE.email, T - 5 * 86400, 'Two cheques please.')];
  const { n, renewal } = await R.bringInPast(boss, r.id);
  assert.equal(n, 2);
  assert.equal(renewal.waiting, 'reply');
  const t = await saifsysLine(r.id);
  const last = t.filter((e) => e.kind === 'in').at(-1);
  assert.equal(last.body, 'Two cheques please.');
  assert.equal(last.title, 'Asks for two cheques'); // read by Reem, like any reply
  assert.equal(t.filter((e) => e.kind === 'in' && e.data?.via === 'portal')[0].status, 'read');
  assert.equal(world.sent.length, 0);

  // Our reply then goes on the same thread, quoting the tenant's email.
  await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed,\n\nFour cheques stay.' });
  assert.match(lastMail(), /In-Reply-To: <past-2@mail>/);
  assert.match(lastMail(), /Two cheques please/);
});

test('Past emails on every renewal: a draft shows the exchange since the lease began, and nothing waits on it', async () => {
  const boss = await setup();
  stub();
  const ask = { action: 'start', lease_id: LEASE.lease_id, rent: 39600 };
  const first = await R.draft(boss, ask);
  const r = await R.saveOfferDraft(boss, { ...ask, text: first.text });
  assert.equal(r.past_at, null); // never looked: the screen looks once by itself
  world.past = [
    pastMail(1, LEASE.email, T - 90 * 86400, 'Car parking for July is paid.', { subject: 'Outstanding Extra Parking Charges' }),
    pastMail(2, 'care@company.com', T - 80 * 86400, 'Thank you for the transfer receipt.', { subject: 'Re: Outstanding Extra Parking Charges' }),
    pastMail(3, LEASE.email, T - 60 * 86400, 'September is paid too.', { subject: 'Re: Outstanding Extra Parking Charges' }),
  ];
  const { n, renewal } = await R.bringInPast(boss, r.id);
  assert.equal(n, 3);
  assert.equal(world.pastAsked.since, Date.parse('2025-10-31T00:00:00Z') / 1000);
  assert.ok(renewal.past_at > 0);
  assert.equal(renewal.status, 'draft');
  assert.equal(renewal.waiting, null); // a parking email is not a reply to an offer not yet sent
  const t = await saifsysLine(r.id);
  assert.deepEqual(t.filter((e) => e.data?.past).map((e) => [e.kind, e.status]), [['in', 'read'], ['out', 'sent'], ['in', 'read']]);
  assert.equal(world.sent.length, 0);
  assert.equal((await R.bringInPast(boss, r.id)).n, 0); // again: nothing twice
});

test('the renewal chat reads every email with the tenant from Tenant care, both ways, not only the renewal\'s', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss);
  const { conversationId } = await R.renewalChat({ ...boss, name: 'Boss' }, r.id);
  const at = Math.floor(NOW / 1000);
  world.past = [
    pastMail(2, 'care@company.com', at - 20 * 86400, 'Our technician will fix the leak on Monday.', { subject: 'Re: Pool leak' }),
    pastMail(1, LEASE.email, at - 30 * 86400, 'Water is leaking from the pool into my unit.', { subject: 'Pool leak' }),
    pastMail(3, 'agent@broker.com', at - 10 * 86400, 'I act for the tenant.'), // neither the tenant nor us: left out
  ];
  const kit = await R.renewalKit(boss, conversationId);
  assert.deepEqual(kit.definitions.map((d) => d.name), ['tenant_emails']);
  const out = await kit.run({ id: 't1', name: 'tenant_emails', input: {} });
  assert.ok(!out.is_error);
  assert.equal(world.pastAsked.email, LEASE.email);
  assert.equal(world.pastAsked.since, Date.parse(`${LEASE.start_date}T00:00:00Z`) / 1000, 'the whole current lease');
  assert.match(out.content, /^2 email\(s\)/);
  assert.match(out.content, /The tenant <tenant@mail.com> wrote, "Pool leak"[\s\S]*leaking from the pool[\s\S]*Our technician will fix/, 'oldest first, in full');
  assert.doesNotMatch(out.content, /I act for the tenant/);

  await kit.run({ id: 't2', name: 'tenant_emails', input: { since: '2024-01-01' } });
  assert.equal(world.pastAsked.since, Date.parse('2024-01-01T00:00:00Z') / 1000, 'further back when asked');

  const { id: plain } = await db.prepare('INSERT INTO conversations (user_id, title) VALUES (?, ?) RETURNING id').run(boss.id, 'hello');
  assert.equal(await R.renewalKit(boss, plain), null, 'an ordinary chat has no such tool');
  assert.equal(await R.renewalKit({ id: await makeUser('Other') }, conversationId), null, 'nor someone else');
});

// ---------- Legal's notice of non-renewal ----------

async function legalMailbox() {
  const legal = await makeUser('Mohammed Legal');
  await db.prepare(`INSERT INTO imap_accounts (user_id, email, host, port, username, password_enc, smtp_host, can_write)
    VALUES (?, 'legal@ainalreempro.com', 'imap.titan.email', 993, 'legal@ainalreempro.com', ?, 'smtp.titan.email', true)`).run(legal, encrypt('pw'));
  return legal;
}
const fromLine = (m) => /^From: .*$/m.exec(m.raw.toString())?.[0] || '';
const noticeAi = () => R.useForTests({ noticeEmail: async ({ kind, reason }) => ({ subject: kind === 'reply' ? 'Re: Notice' : 'Notice of non-renewal', body: `Dear tenant, ${reason || 'reply'}` }) });

test('legal notice: drafted with the hold reason, sent from legal@ with Tenant care copied; nothing else of Reem\'s touches it', async () => {
  const boss = await setup();
  stub();
  noticeAi();
  const where = { lease_id: LEASE.lease_id, end_date: LEASE.end_date };
  await assert.rejects(R.sendNotice(boss, { ...where, subject: 'x', text: 'y' }), /not connected in Reem with sending on/);
  await legalMailbox();
  await R.hold(boss, { ...where, reason: 'Owner is selling the unit' });
  const d = await R.noticeDraft(boss, where);
  assert.match(d.body, /Owner is selling the unit/);

  let r = await R.sendNotice(boss, { ...where, subject: d.subject, text: d.body });
  assert.equal(r.status, 'notice');
  assert.equal(world.sent.length, 1);
  assert.match(fromLine(world.sent[0]), /legal@ainalreempro\.com/);
  assert.deepEqual(world.sent[0].envelope.to.sort(), ['care@company.com', 'tenant@mail.com']);
  assert.ok(!world.acts.length, 'nothing started in saifsys');
  assert.match(world.pushes.at(-1), /Legal sent the notice/);
  await assert.rejects(R.sendNotice(boss, { ...where, subject: 'x', text: 'y' }), /already on this lease/);

  // Reem's own rounds leave it alone: no offer, no reminder, no nudge.
  world.now = Date.parse('2026-08-30T06:00:00Z');
  await R.sendDue(); await R.chase(); await R.disputeChase(); await R.resend();
  R.resetNudge();
  assert.equal(await R.nudge(), 0);
  assert.equal(world.sent.length, 1);

  // A reply-all to Tenant care lands on it, waits for a person, and is not read as a renewal answer.
  const notice = (await db.prepare(`SELECT message_id FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'out'`).get(r.id)).message_id;
  world.replies = [{ intent: 'accept', summary: 'SHOULD NOT BE READ', dispute: false }];
  assert.equal(await arrives({ inReplyTo: notice, text: 'I need more time' }), true);
  await R.readInbound();
  r = await R.getRenewal(r.id);
  assert.equal(r.waiting, 'reply');
  assert.equal(world.replies.length, 1, 'the AI renewal reader was not used');
  assert.equal(world.sent.length, 1, 'Reem did not answer it');

  // Legal's reply goes from legal@ on the same thread; the tenant agreeing moves it to Moving out.
  await R.noticeReply(boss, r.id, { subject: 'Re: Notice of non-renewal', text: 'We can discuss the date.' });
  assert.match(fromLine(world.sent[1]), /legal@ainalreempro\.com/);
  assert.match(world.sent[1].raw.toString(), new RegExp(`In-Reply-To: ${notice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal((await R.getRenewal(r.id)).waiting, null);
  r = await R.mark(boss, r.id, 'notice_agrees');
  assert.equal(r.status, 'not_renewing');
  await R.noticeReply(boss, r.id, { subject: 'Re: x', text: 'Thank you.' }); // still answerable from legal@
  assert.equal(world.sent.length, 3);
});

test('legal notice: a send the mail server refuses keeps nothing, so it can be tried again', async () => {
  const boss = await setup();
  stub();
  await legalMailbox();
  R.useForTests({ send: async () => { throw new Error('mailbox busy'); } });
  const where = { lease_id: LEASE.lease_id, end_date: LEASE.end_date };
  await assert.rejects(R.sendNotice(boss, { ...where, subject: 'Notice', text: 'Dear tenant' }), /did not go/);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM lease_renewals').get()).n, 0);
});

test('legal notice already sent: picked from legal@\'s Sent, or typed in; Bring in emails adds the rest only when tapped', async () => {
  const boss = await setup();
  stub();
  await legalMailbox();
  const where = { lease_id: LEASE.lease_id, end_date: LEASE.end_date };
  const sent = { messageId: '<n1@legal>', from: 'legal@ainalreempro.com', to: [LEASE.email], cc: [], bcc: [], subject: 'Non-renewal of Unit 610', text: 'Dear Mohamed, not renewed.', at: 1784000000, raw: null, attachments: [] };
  const other = { ...sent, messageId: '<x@legal>', to: ['someone@else.com'], subject: 'Other unit' };
  // Unit 107's notice went from tenantcare@ with legal@ copied: it is listed too. A stranger's email is not.
  const viaCare = { ...sent, messageId: '<c1@care>', from: 'tenantcare@ainalreempro.com', cc: ['legal@ainalreempro.com'], subject: 'Notice via Tenant care', at: 1784050000 };
  const stranger = { ...sent, messageId: '<s1@x>', from: 'agent@else.com', subject: 'Not ours' };
  world.past = [other, sent, viaCare, stranger];
  const list = await R.legalSent(boss, where);
  assert.deepEqual(list.emails.map((e) => e.messageId), ['<c1@care>', '<n1@legal>'], 'our team\'s emails to this tenant, newest first');
  await assert.rejects(R.recordNotice(boss, { ...where, messageId: '<s1@x>' }), /no longer in legal/);

  const r = await R.recordNotice(boss, { ...where, messageId: '<n1@legal>' });
  assert.equal(r.status, 'notice');
  assert.equal(world.sent.length, 0, 'nothing sent again');
  const ev = await db.prepare(`SELECT kind, subject, message_id, at FROM lease_renewal_events WHERE renewal_id = ? AND kind = 'out'`).get(r.id);
  assert.deepEqual([ev.subject, ev.message_id, Number(ev.at)], ['Non-renewal of Unit 610', '<n1@legal>', 1784000000]);

  // The tenant's answer to legal@ alone: only with the button, and once.
  world.past = [sent, { ...sent, messageId: '<t1@mail>', from: LEASE.email, to: ['legal@ainalreempro.com'], subject: 'Re: Non-renewal', text: 'Ok I will leave', at: 1784100000 }];
  assert.equal((await R.bringInNotice(boss, r.id)).n, 1);
  assert.equal((await R.getRenewal(r.id)).waiting, 'reply');
  assert.equal((await R.bringInNotice(boss, r.id)).n, 0, 'tapped again: nothing twice');

  // Typed in by hand when it is not in the mailbox.
  await reset();
  const boss2 = await setup();
  stub();
  await assert.rejects(R.recordNotice(boss2, { ...where, date: '2099-01-01', subject: 'x', text: 'y' }), /Pick the date/);
  const r2 = await R.recordNotice(boss2, { ...where, date: '2026-07-01', subject: 'Notice', text: 'Dear tenant' });
  assert.equal(r2.status, 'notice');
});

test('notes: the team writes them on the timeline, Reem reads them, the tenant and RDC never see them; only the writer changes one', async () => {
  const boss = await setup();
  stub();
  const r = await start(boss, 42000);
  const staff = { id: await makeUser('Rona'), role: 'user' };
  const other = { id: await makeUser('Said'), role: 'user' };
  await assert.rejects(R.addNote(staff, r.id, '   '), /Write the note first/);
  const { id: noteId } = await R.addNote(staff, r.id, 'Tenant called, wants 4 cheques');
  assert.deepEqual((await timeline(r.id)).at(-1), 'note: Note');

  const asked = [];
  R.useForTests({ rewriteReply: async (x) => { asked.push(x); return 'Fine.'; } });
  await R.rewrite(r.id, 'Dear Mohamed Saeed,\n\nok\n\nKind regards,\nTenant Care Team');
  assert.match(asked[0].thread, /We wrote[\s\S]*Notes our team wrote[\s\S]*never quote[\s\S]*Rona: Tenant called, wants 4 cheques/, 'the reply knows the note, marked private');
  assert.equal(world.sent.length, 1, 'a note never emails anyone');
  const pack = Buffer.from(await R.casePack(await R.getRenewal(r.id))).toString('latin1');
  assert.doesNotMatch(pack, /wants 4 cheques/, 'the RDC pack leaves notes out');

  await assert.rejects(R.editNote(other, r.id, noteId, 'changed'), /Only whoever wrote this note/);
  await assert.rejects(R.deleteNote(other, r.id, noteId), /Only whoever wrote this note/);
  await R.editNote(staff, r.id, noteId, 'Tenant called, wants 6 cheques');
  const row = await db.prepare('SELECT body, data FROM lease_renewal_events WHERE id = ?').get(noteId);
  assert.equal(row.body, 'Tenant called, wants 6 cheques');
  assert.ok(row.data.edited);
  await R.deleteNote(boss, r.id, noteId); // the master may
  assert.equal((await db.prepare(`SELECT count(*)::int AS n FROM lease_renewal_events WHERE kind = 'note'`).get()).n, 0);
});

test('rule book: a reference for people only, no AI reads it; the starting rules until one is saved', async () => {
  const boss = await setup();
  const rdc = await agent(boss.id, 'RDC');
  await db.prepare(`UPDATE lease_renewal_settings SET advisors = ?`).run(JSON.stringify([rdc]));
  assert.match((await R.settings()).rule_book, /^1br\n[\s\S]*Chiller fee \(5000 to 7000\) \+ vat[\s\S]*under 70,000/, 'never saved: the starting rules');
  await db.prepare(`UPDATE lease_renewal_settings SET rule_book = ''`).run();
  assert.equal((await R.settings()).rule_book, '', 'saved empty stays empty');
  await db.prepare(`UPDATE lease_renewal_settings SET rule_book = ?`).run('1br\nChiller fee (5000 to 7000) + vat');
  stub();
  let facts = '';
  R.useForTests({ advise: async ({ facts: f }) => { facts = f; return { view: 'ok', reply: null }; } });
  const r = await start(boss, 42000);
  assert.equal(await R.askAdvisors(await R.getRenewal(r.id), { user: boss, ask: 'Can we lower the chiller?' }), 1);
  assert.match(facts, /AED 36,000 a year/);
  assert.doesNotMatch(facts, /rule book|5000 to 7000/i);
});

test('agreed outside Reem: marked agreed and renewed in saifsys with no email to the tenant at all', async () => {
  const boss = await setup();
  stub();
  let r = await start(boss);
  const before = world.sent.length;
  world.acts = [];
  r = await R.mark(boss, r.id, 'agreed_quiet');
  assert.deepEqual([r.status, r.agreed], ['papers_ok', 39600], 'the cheques came first: ready to renew in saifsys');
  assert.deepEqual(world.acts.map((a) => [a.action, a.status]), [['status', 'accepted']], 'saifsys told, no contract made');
  r = await R.mark(boss, r.id, 'activate');
  assert.equal(r.status, 'converted');
  assert.equal(world.acts.at(-1).action, 'convert');
  assert.equal(world.sent.length, before, 'nothing went to the tenant');
  assert.deepEqual((await timeline(r.id)).slice(-2), ['step: Agreed · AED 39,600 (no email sent, the tenant already had it)', 'step: Renewed in saifsys · AED 39,600 (no email to the tenant)']);
  await assert.rejects(R.mark(boss, r.id, 'agreed_quiet'), /past agreeing/);
  // Renewed, staff can still write to the tenant: the reply goes, and it stays renewed.
  r = await R.send(boss, { id: r.id, action: 'reply', text: 'Dear Mohamed Saeed,\n\nThe signed contract will follow.' });
  assert.equal(r.status, 'converted');
  assert.equal(world.sent.length, before + 1);
});

test('A saifsys line opened: the notice email nearest to it, the offer, the PDF; a Reem line is refused', async () => {
  const boss = await setup();
  staffWorld();
  const r = await R.takeover(boss, LEASE.lease_id);
  const notice = { pdf: true, emails: [
    { to: 'old@x.com', subject: 'First notice', status: 'failed', error: 'SMTP down', ts: T - 80 * 86400 },
    { to: LEASE.email, subject: 'Renewal notice 101', status: 'sent', error: null, ts: T - 50 * 86400 + 5 },
  ] };
  R.useForTests({ ask: async () => ({ ok: true, renewals: [{ workflow_id: 99, status: 'negotiation', current_rent: 36000, proposed_rent: 39600, cheques: 3, tenant_opened_at: '2026-08-25 10:12:00', notice, events: world.log, messages: [] }] }) });

  const line = (await db.prepare(`SELECT id FROM lease_renewal_events WHERE renewal_id = ? AND data->>'saifsys_event' = '500'`).get(r.id));
  const got = await R.saifsysStep(r.id, line.id);
  assert.equal(got.type, 'admin_send_renewal_notice');
  assert.equal(got.notice.pdf, true);
  assert.equal(got.notice.email.subject, 'Renewal notice 101'); // the one sent with this line, not the failed first try
  assert.equal(got.notice.sent_times, 2);
  assert.equal(got.renewal.proposed_rent, 39600);

  // Another line of saifsys's has no notice part; a line Reem wrote is not saifsys's to open.
  const opened = await db.prepare(`SELECT id FROM lease_renewal_events WHERE renewal_id = ? AND data->>'saifsys_event' = '519'`).get(r.id);
  assert.equal((await R.saifsysStep(r.id, opened.id)).notice, null);
  const ours = await db.prepare(`SELECT id FROM lease_renewal_events WHERE renewal_id = ? AND data->>'saifsys_event' IS NULL`).get(r.id);
  await assert.rejects(R.saifsysStep(r.id, ours.id), /did not come from saifsys/);
});

test('change figures: saifsys and the renewal take the new rent, cheques and fees, and no email goes', async () => {
  const boss = await setup();
  stub();
  chillerWorld();
  const r = await start(boss, 59400);
  const sentBefore = world.sent.length;
  world.acts = [];
  // The rent alone: saifsys's rent step, the status left as it is.
  let now = await R.changeFigures(boss, r.id, { rent: 58000, cheques: 2, admin_fees: 1500, chiller_charges: 8000 });
  assert.deepEqual(world.acts.map((a) => a.action), ['quote', 'rent']);
  assert.deepEqual([now.status, now.offer, now.cheques], ['offer_sent', 58000, 2]);
  // New fees: saifsys's charges step, its total checked.
  world.acts = [];
  now = await R.changeFigures(boss, r.id, { rent: 58000, cheques: 2, admin_fees: 0, chiller_charges: 6000 });
  assert.deepEqual(world.acts.map((a) => [a.action, a.admin_fees, a.chiller_charges]), [['quote', 0, 6000], ['charges', 0, 6000]]);
  assert.deepEqual([now.quote.fees.admin, now.quote.fees.chiller], [0, 6000]);
  assert.equal(world.sent.length, sentBefore, 'nothing emailed');
  const last = (await timeline(r.id)).at(-1);
  assert.match(last, /^step: Figures changed: rent AED 58,000, 2 cheques, admin AED 0, chiller AED 6,000, total .*\(no email to the tenant\)$/);
});

test('change figures: a total saifsys does not match stops it, and a finished renewal is refused', async () => {
  const boss = await setup();
  stub();
  chillerWorld({ chargesTotal: 1 });
  const r = await start(boss, 59400);
  await assert.rejects(R.changeFigures(boss, r.id, { rent: 59400, admin_fees: 0, chiller_charges: 6000 }), /not the AED .* Reem worked out, so nothing was sent/);
  assert.equal((await R.getRenewal(r.id)).quote.fees.admin, 1500, 'Reem keeps the old figures');
  await db.prepare(`UPDATE lease_renewals SET status = 'converted' WHERE id = ?`).run(r.id);
  await assert.rejects(R.changeFigures(boss, r.id, { rent: 59400 }), /still being talked over/);
});

test('urgent: marked and unmarked by lease, before or after a renewal starts; the timeline says so', async () => {
  const boss = await setup();
  stub();
  const key = { lease_id: LEASE.lease_id, end_date: LEASE.end_date };
  await assert.rejects(R.markUrgent(boss, { lease_id: 0, end_date: 'soon' }), /Which lease/);
  assert.equal((await R.markUrgent(boss, key)).urgent.by, 'Boss', 'a lease not started yet can be marked');
  assert.equal((await R.markUrgent(boss, key)).urgent.by, 'Boss', 'marking again changes nothing');
  assert.equal((await R.markUrgent(boss, { ...key, on: false })).urgent, null);
  const r = await autoStart(boss);
  await R.markUrgent(boss, key);
  await R.markUrgent(boss, { ...key, on: false });
  const titles = (await db.prepare('SELECT title FROM lease_renewal_events WHERE renewal_id = ? ORDER BY id').all(r.id)).map((e) => e.title);
  assert.ok(titles.includes('Marked urgent') && titles.includes('No longer urgent'));
  assert.equal(world.sent.length, 1, 'only the offer went: the mark sends nothing');
});
