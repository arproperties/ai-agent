// Checkr Tenant: the background check on an applicant (https://checkr-tenant-api-docs.redocly.app).
//
// Placing an order makes Checkr email the applicant its own secure page, where they pay, agree to
// the check and give their Social Security number. None of that passes through this app; what comes
// back is a status for each check and a report to read. Nothing here decides about anyone.
//
// The key: ckr_sk_test_… is practice (made-up results, nobody is written to or charged),
// ckr_sk_live_… is real. The master pastes it in Applications → Settings, so it never has to go
// through a chat; until then, and again if they remove it, CHECKR_TENANT_KEY in .env is used.
// It is kept in a file, encrypted, and not in the database: the activity log writes down every
// change to a table, and a key has no place there. It is never sent back to a screen.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DATA_DIR } from './config.js';
import { decrypt, encrypt } from './secrets.js';

const API = process.env.CHECKR_TENANT_URL || 'https://tenant.checkr.com/api';
const VERSION = '2026-04-29';
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

const KEY_FILE = `${DATA_DIR}/checkr-key`;
const modeOf = (key) => /^ckr_sk_(live|test)_/.exec(key || '')?.[1] || null;
const pasted = () => { try { return decrypt(readFileSync(KEY_FILE, 'utf8')); } catch { return null; } };

/** The key to use: the pasted one first. `live`: for an order already placed, the kind of key that placed it, since the other cannot see it. */
function keyFor(live) {
  const keys = [pasted(), process.env.CHECKR_TENANT_KEY].filter(modeOf);
  return (live == null ? null : keys.find((k) => modeOf(k) === (live ? 'live' : 'test'))) || keys[0] || null;
}
export const checkrMode = () => modeOf(keyFor());
export const checkrPasted = () => !!modeOf(pasted());

/** Keep the key the master pasted, once Checkr has accepted it. Asking for an order that is not there changes nothing: 404 is a good key. */
export async function saveCheckrKey(value) {
  const key = String(value ?? '').trim();
  if (!/^ckr_sk_(live|test)_[\w-]{8,200}$/.test(key)) throw bad('That is not a whole Checkr key. It starts with ckr_sk_live_');
  const res = await call('/orders/key-check', { use: key });
  if (res.status === 401 || res.status === 403) throw bad('Checkr does not accept that key. Copy it again from Checkr, or create a new one.');
  if (res.status >= 500 || res.status === 429) throw bad('Checkr could not check the key just now. Try again in a minute.', 502);
  writeFileSync(KEY_FILE, encrypt(key), { mode: 0o600 });
}
export const removeCheckrKey = () => rmSync(KEY_FILE, { force: true });

// The checks of the Complete package, in the order staff asked for them.
export const CHECKS = [
  ['criminal_history', 'Criminal history'], ['global_watchlist', 'Global watchlist'], ['sex_offender_registry', 'Sex offender registry'],
  ['credit_report', 'Credit report'], ['eviction_history', 'Eviction history'], ['income_verification', 'Income verification'],
];

async function call(path, { method = 'GET', body, key, live, use = keyFor(live), wait = 30000 } = {}) {
  if (!use) throw bad('Background checks are not set up yet: the Checkr key is missing.', 503);
  try {
    return await fetch(`${API}${path}`, {
      method, signal: AbortSignal.timeout(wait),
      headers: { Authorization: `Bearer ${use}`, 'Checkr-Tenant-Version': VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body && JSON.stringify(body),
    });
  } catch { throw bad('Checkr did not answer. Try again in a minute.', 502); }
}
async function json(res) {
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const said = [data.error?.message, ...(data.errors || data.error?.errors || []).map((e) => e?.message || e?.detail)].filter(Boolean).join(' ');
  throw bad(`Checkr refused: ${said || `error ${res.status}`}`, 502);
}

// Checkr's own made-up people for trying the results out, with their reserved numbers. Test key only.
const PRACTICE = { 'herbert humphrey': '111-11-1111', 'madelyn webster': '222-22-2222', 'norma davies': '333-33-3333', 'tim watkins': '444-44-4444', 'hudson green': '555-55-5555' };

/** Ask Checkr to screen someone. `key` makes a second press of the button the same order, not another one. */
export async function placeOrder({ first_name, last_name, email, phone, property }, key) {
  const live = checkrMode() === 'live';
  const practice = !live && PRACTICE[`${first_name} ${last_name}`.toLowerCase()];
  const order = {
    package: 'complete', property,
    applicant: { first_name, last_name, email, ...(live && phone ? { phone } : {}), ...(practice ? { dob: '1996-04-27', ssn: practice } : {}) },
    ...(live ? { payer: 'applicant' } : {}), // the test key refuses it
  };
  return json(await call('/orders', { method: 'POST', body: { order }, key }));
}

export const getOrder = async (id, live) => json(await call(`/orders/${encodeURIComponent(id)}`, { live }));

/** The report so far as { id, checks: { criminal_history: 'clear' | 'consider' | null, … }, score }, or null before there is one. */
export async function getReport(orderId, live) {
  const res = await call(`/orders/${encodeURIComponent(orderId)}/report`, { live });
  if (res.status === 404) return null;
  const r = await json(res);
  return { id: r.id, checks: Object.fromEntries(CHECKS.map(([k]) => [k, r[k]?.status ?? null])), score: r.credit_report?.credit_score ?? null };
}

/** Checkr's report as a PDF, passed on and never kept here. */
export async function reportPdf(reportId, live) {
  const res = await call(`/reports/${encodeURIComponent(reportId)}/pdf`, { live, wait: 90000 });
  if (!res.ok) await json(res);
  return Buffer.from(await res.arrayBuffer());
}
