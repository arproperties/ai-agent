// Import this FIRST in every test file. server/db.js opens a pool and runs its DDL at
// import time, so DATABASE_URL has to be set before that module is loaded. The
// process.loadEnvFile() call in config.js does not override variables already present
// in the environment, so this wins over the project's .env without touching config.js.
import { randomBytes } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    'TEST_DATABASE_URL is not set. Create a throwaway database and point at it:\n' +
    '  createdb reem_test && psql -d reem_test -c "CREATE EXTENSION vector;"\n' +
    '  TEST_DATABASE_URL=postgres://user:pass@localhost:5432/reem_test npm test'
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
  'observer_messages', 'observer_attachments',
  'browser_settings', 'browser_logins', 'browser_sessions', 'browser_tasks', 'browser_site_notes',
  'users', 'sessions', 'password_resets', 'agents', 'agent_assignments', 'conversations', 'messages',
  'imports', 'documents', 'chunks', 'memories', 'memory_reviews', 'outlook_accounts', 'imap_accounts', 'email_drafts', 'draft_links', 'email_action_log',
  'dm_groups', 'dm_chats', 'dm_members', 'dm_messages', 'dm_shared_replies', 'error_log', 'todos', 'routines', 'routine_completions',
  'push_subscriptions', 'reminders_sent', 'carried_chats', 'chat_recaps', 'saifsys_runs', 'saifsys_access', 'saifsys_action_access', 'ars_booking_requests',
  'voice_profiles', 'meetings', 'meeting_parts', 'meeting_lines', 'transcripts', 'translations', 'translation_turns', 'team_reminders', 'team_reminder_people', 'team_reminder_photos', 'reminder_suggestions', 'suggestion_scans', 'usual_questions',
  'tenant_inbox', 'tenant_inbox_members', 'tenant_asks', 'responsibilities', 'responsibility_proposals', 'hr_links',
  'diary_entries', 'sketches',
  'buildings', 'building_jobs_seen', 'team_activity_hidden',
  'inventory_areas', 'inventory_items', 'inventory_log', 'inventory_proposals',
  'module_access', 'module_rollouts', 'module_defaults', 'tenant_notices', 'tenant_notice_photos', 'pictures',
  'recurring_buildings', 'recurring_payments', 'recurring_payment_dues', 'recurring_payment_receipts', 'recurring_accounts', 'recurring_transfers', 'recurring_heads', 'recurring_activity',
  'mail_front', 'mail_route_rules', 'mail_people', 'mail_log', 'backup_state',
  'lease_renewal_settings', 'lease_renewals', 'lease_renewal_events', 'lease_renewal_files', 'lease_renewal_nudges', 'lease_renewal_chats', 'lease_renewal_dispute_reminders', 'lease_renewal_drafts', 'lease_renewal_holds', 'lease_renewal_rera_checks', 'lease_renewal_urgent',
  'document_texts', 'document_copies', 'company_addresses', 'address_proposals', 'whatsapp_contacts', 'lesson_proposals', 'agent_lessons','ai_costs', 'ai_keys', 'saifsys_doc_links', 'saifsys_company_doc_links', 'doc_renewal_case_tasks', 'doc_renewal_case_events', 'doc_renewal_cases', 'doc_renewal_case_settings', 'document_alerts', 'document_alert_settings', 'document_types', 'document_categories',
  'case_settings', 'case_folders', 'case_emails', 'case_proposals', 'case_time', 'case_deadline_scans', 'case_deadlines',
  'case_briefs', 'case_brief_suggestions', 'server_health', 'app_connectors', 'mail_connectors',
  'projects', 'project_members', 'project_proposals', 'project_proposal_shown', 'project_moves', 'project_manpower',
  'project_steps', 'project_step_points', 'project_step_updates', 'project_areas',
  'project_issues', 'project_inspections', 'project_plans', 'plan_alerts', 'plan_models',
  'project_contracts', 'project_milestones', 'project_bills', 'project_bill_parts', 'project_payments', 'project_payment_bills', 'project_payment_milestones',
  'project_lpos', 'project_lpo_lines', 'project_money_notes', 'project_money_cards', 'project_money_chats', 'project_money_watch', 'project_boards',
  'feed_days', 'feed_settings', 'feed_videos', 'yt_search_cache', 'yt_history',
  'briefing_prefs', 'inbox_items', 'inbox_senders',
  'staff_audit_mailboxes', 'staff_audits',
  'workflow_accounts', 'workflows', 'workflow_steps', 'workflow_files', 'workflow_events', 'workflow_chats', 'workflow_memory', 'workflow_talk', 'workflow_nudges',
  'mini_apps', 'mini_app_members', 'mini_app_rows', 'mini_app_chats', 'mini_app_talk', 'mini_app_memory', 'mini_app_files', 'mini_app_events', 'mini_app_runs', 'mini_app_drafts', 'drawing_readings',
  'my_agents', 'my_agent_rules', 'my_agent_notes', 'my_agent_runs', 'my_agent_proposals', 'my_agent_settings', 'renewal_agent_notes', 'lease_renewal_seen',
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
