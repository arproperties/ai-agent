// Import this FIRST in every test file. server/db.js opens a pool and runs its DDL at
// import time, so DATABASE_URL has to be set before that module is loaded. The
// process.loadEnvFile() call in config.js does not override variables already present
// in the environment, so this wins over the project's .env without touching config.js.
import { randomBytes } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    'TEST_DATABASE_URL is not set. Create a throwaway database and point at it:\n' +
    '  createdb jarvis_test && psql -d jarvis_test -c "CREATE EXTENSION vector;"\n' +
    '  TEST_DATABASE_URL=postgres://user:pass@localhost:5432/jarvis_test npm test'
  );
}

// reset() TRUNCATEs every table. Against the production database that is unrecoverable,
// so refuse to run unless the database is named like a test one. Checking the name
// rather than comparing against DATABASE_URL is deliberate: the project's .env has not
// been loaded at this point, so DATABASE_URL may still be unset here and a comparison
// would silently pass.
const dbName = new URL(url).pathname.replace(/^\//, '');
if (!/_test$/.test(dbName)) {
  throw new Error(
    `Refusing to run: the test database must be named with a "_test" suffix (got "${dbName}").\n` +
    'Every test truncates every table.'
  );
}
process.env.DATABASE_URL = url;

const { db, tx, closeDb } = await import('../../server/db.js');
export { db, tx, closeDb };

const TABLES = [
  'users', 'sessions', 'password_resets', 'agents', 'agent_assignments', 'conversations', 'messages',
  'imports', 'documents', 'chunks', 'memories', 'outlook_accounts', 'imap_accounts', 'email_drafts', 'email_action_log',
  'dm_groups', 'dm_chats', 'dm_members', 'dm_messages', 'dm_shared_replies', 'error_log', 'todos', 'routines', 'routine_completions',
  'push_subscriptions', 'reminders_sent', 'carried_chats', 'chat_recaps', 'module_access', 'action_access', 'building_limits',
  'voice_profiles', 'meetings', 'meeting_parts', 'meeting_lines', 'transcripts', 'team_reminders', 'team_reminder_people', 'team_reminder_photos', 'reminder_suggestions', 'suggestion_scans',
  'responsibilities', 'responsibility_proposals',
  'checklists', 'checklist_items', 'checklist_runs', 'checklist_run_items',
  'bonus_sheets', 'bonus_lines', 'calendar_notes', 'stay_links', 'stays', 'airbnb_units', 'airbnb_cleanings', 'unit_rents', 'rent_rules', 'rent_offers', 'office_mailboxes', 'prop_companies', 'prop_places', 'prop_buildings', 'prop_units', 'prop_documents', 'prop_photos', 'prop_unit_photos', 'lease_tenants', 'lease_import_reads', 'lease_bookings', 'lease_documents', 'lease_installments', 'lease_payments', 'lease_settings', 'lease_alerts_sent', 'lease_events', 'lease_services', 'lease_sources', 'lease_prospects', 'lease_applications', 'lease_application_files', 'lease_signers', 'lease_signings', 'sms_batches', 'sms_messages', 'sms_templates', 'sms_optouts', 'sms_links', 'sms_talks', 'prop_building_staff', 'lease_tenant_notices', 'lease_tenant_log', 'lease_tenant_log_files', 'prop_inspections', 'prop_inspection_photos',
  'prop_suppliers', 'prop_renewals', 'prop_renewal_requests', 'prop_renewal_quotes',
  'lease_work_orders', 'lease_work_order_events', 'lease_work_order_files', 'lease_work_order_materials',
  'lease_archive', 'lease_archive_payments', 'lease_archive_work_orders', 'lease_archive_files',
  'activity_log',
  'qb_connection', 'qb_sessions', 'qb_queue', 'qb_lists', 'qb_log', 'qb_looks', 'qb_settings', 'qb_sync', 'expenses', 'expense_lines', 'expense_repeats',
  'zego_payouts', 'zego_transactions', 'zego_names', 'zego_mailbox',
  'portal_accounts', 'portal_sessions', 'portal_codes', 'portal_signups', 'portal_devices', 'portal_announcements', 'portal_requests', 'portal_request_messages', 'portal_insurance',
];

/** Empty every table and restart the id sequences, so ids are predictable per test. */
export async function reset() {
  await db.exec(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
}

export async function makeUser(name = 'Test') {
  const email = `${name.toLowerCase()}-${randomBytes(4).toString('hex')}@example.com`;
  const { id } = await db
    .prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id')
    .run(email, name, 'not-a-real-hash');
  return id;
}

export async function makeAgent(userId, name) {
  const { id } = await db
    .prepare('INSERT INTO agents (user_id, name, persona) VALUES (?, ?, ?) RETURNING id')
    .run(userId, name, `You are ${name}.`);
  return id;
}

/** agentId null = the shared library. */
export async function makeDoc(userId, agentId, name) {
  const { id } = await db
    .prepare(`INSERT INTO documents (user_id, agent_id, name, title, status)
              VALUES (?, ?, ?, ?, 'ready') RETURNING id`)
    .run(userId, agentId, name, name);
  return id;
}

/**
 * A team-chat group to put topics in. Only the master makes groups, so `user` becomes
 * the master - in the database and on the object the handlers are given.
 */
export async function makeGroup(user, name = 'Office') {
  await db.prepare(`UPDATE users SET role = 'master' WHERE id = ?`).run(user.id);
  user.role = 'master';
  const { id } = await db.prepare('INSERT INTO dm_groups (name, created_by) VALUES (?, ?) RETURNING id').run(name, user.id);
  return id;
}

/** Tick modules for someone, as the master would on their People profile. */
/** Ticks actions ('add', 'edit', 'delete') for a person, as their People profile would. */
export async function giveActions(userId, ...keys) {
  for (const k of keys) {
    await db.prepare('INSERT INTO action_access (user_id, action) VALUES (?, ?) ON CONFLICT DO NOTHING').run(userId, k);
  }
}

export async function giveModules(userId, ...keys) {
  for (const k of keys) {
    await db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?) ON CONFLICT DO NOTHING').run(userId, k);
  }
}
