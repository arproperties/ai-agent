import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { DATA_DIR, DATABASE_URL, PRACTICE } from './config.js';

mkdirSync(DATA_DIR, { recursive: true }); // uploads and the embedding model still live on disk

if (!DATABASE_URL) throw new Error('DATABASE_URL is not set (postgres://user:pass@host:5432/dbname)');

// node-postgres hands back bigint and numeric as strings to avoid precision loss.
// Every such column here is a row id or a unix timestamp, both well inside Number.
pg.types.setTypeParser(20, (v) => parseInt(v, 10)); // int8
pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric

// The practice copy's database is one session however many connect to it, and two at once would get each other's answers: there, one at a time, and none waits for ever.
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: PRACTICE ? 1 : 10, connectionTimeoutMillis: PRACTICE ? 30_000 : 0, idle_in_transaction_session_timeout: 10000 });
pool.on('error', (e) => console.error('[db] idle client error:', e.message));
// An address on this machine could still be the real one: the practice copy asks the database itself what it is, before anything is written.
if (PRACTICE && !/emscripten|emcc|wasm/i.test((await pool.query('SELECT version() AS v')).rows[0].v)) throw new Error('The practice copy takes no database but its own.');

// Inside tx() every query must run on that transaction's own connection, not a
// fresh one from the pool, or it would not be part of the transaction at all.
const inTx = new AsyncLocalStorage();

// Who is making the changes, for the activity log (server/activityCapture.js): set for each
// signed-in request and each chat turn, and handed to Postgres with every write as
// app.actor / app.via, which the logging trigger reads. Reads are left alone.
const actors = new AsyncLocalStorage();
export const withActor = (actor, fn) => actors.run(actor, fn);
export const currentActor = () => actors.getStore();
const WRITE = /^\s*(insert|update|delete|with)\b/i;
const told = new WeakMap(); // the transaction client -> the actor it was told about
const tell = (client, a) => client.query("SELECT set_config('app.actor', $1, true), set_config('app.via', $2, true)", [String(a.userId), a.via || 'screen']);

async function run(text, params) {
  const client = inTx.getStore();
  const actor = actors.getStore();
  if (!actor || !WRITE.test(text)) return (client || pool).query(text, params);
  if (client) {
    if (told.get(client) !== actor) { await tell(client, actor); told.set(client, actor); }
    return client.query(text, params);
  }
  // a single write outside tx(): set_config(…, true) lasts only for its transaction, so give it one
  const own = await pool.connect();
  try {
    await own.query('BEGIN');
    await tell(own, actor);
    const r = await own.query(text, params);
    await own.query('COMMIT');
    return r;
  } catch (e) {
    await own.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    own.release();
  }
}

// The queries are written with SQLite-style `?` placeholders; Postgres wants $1, $2…
const compiled = new Map();
function compile(sql) {
  let text = compiled.get(sql);
  if (!text) {
    let i = 0;
    text = sql.replace(/\?/g, () => `$${++i}`);
    compiled.set(sql, text);
  }
  return text;
}

/**
 * Same shape as the old node:sqlite statements, but every call is async.
 * `.run()` on an INSERT ... RETURNING id also gives back that id.
 */
export const db = {
  prepare(sql) {
    const text = compile(sql);
    return {
      get: async (...params) => (await run(text, params)).rows[0],
      all: async (...params) => (await run(text, params)).rows,
      run: async (...params) => {
        const r = await run(text, params);
        return { changes: r.rowCount, id: r.rows[0]?.id };
      },
    };
  },
  exec: (sql) => run(sql),
};

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    told.delete(client); // a pooled client is reused: each transaction is told afresh
    const out = await inTx.run(client, fn);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export const closeDb = () => pool.end();

const NOW = "extract(epoch from now())::bigint"; // unix seconds, matching the original schema

// Dimensions of Xenova/all-MiniLM-L6-v2, the local embedding model in ai.js.
// Changing the model means changing this and re-embedding everything.
export const EMBED_DIMS = 384;

// pgvector does the similarity search inside Postgres, against an index. Creating an
// extension needs superuser, which the app's role deliberately is not, so on a fresh
// database run once:  sudo -u postgres psql -d <db> -c 'CREATE EXTENSION vector;'
// Re-running it as a normal role once it exists is only a NOTICE, so boot stays safe.
if (!(await db.prepare("SELECT 1 FROM pg_extension WHERE extname = 'vector'").get())) {
  try {
    await db.exec('CREATE EXTENSION IF NOT EXISTS vector;');
  } catch (e) {
    throw new Error(
      'The "vector" extension is required but not installed in this database. ' +
      `Install the package (apt-get install postgresql-16-pgvector) and run, as a superuser:\n` +
      "  CREATE EXTENSION vector;\n" + `(${e.message})`
    );
  }
}

await db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS agents (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    icon TEXT DEFAULT 'bot',
    color TEXT DEFAULT 'violet',
    persona TEXT DEFAULT '',
    model TEXT DEFAULT 'claude-sonnet-5',
    voice TEXT DEFAULT 'alloy',
    starters TEXT DEFAULT '[]',
    created_at BIGINT DEFAULT ${NOW}
  );

  -- Access to an agent comes from an assignment, not from ownership. agents.user_id is
  -- the owner (the master); these rows are who may use it.
  --   mode 'chat'      - appears in the user's sidebar, the router may select it
  --   mode 'knowledge' - hidden agent, its shelf is readable in the background
  CREATE TABLE IF NOT EXISTS agent_assignments (
    agent_id   INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
    mode       TEXT    NOT NULL DEFAULT 'chat' CHECK (mode IN ('chat', 'knowledge')),
    is_primary BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (agent_id, user_id)
  );

  -- a conversation belongs to the user; each reply records which agent wrote it
  CREATE TABLE IF NOT EXISTS conversations (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT,
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    files TEXT DEFAULT '[]',
    sources TEXT DEFAULT '[]',
    created_at BIGINT DEFAULT ${NOW}
  );

  -- files: agent_id NULL = shared library (visible to all the user's agents)
  -- agent_id is which shelf a file sits on, not who owns it - user_id is the owner.
  -- So it detaches when an agent goes, the way messages.agent_id already does; it must
  -- never take other people's files down with it.
  CREATE TABLE IF NOT EXISTS documents (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    title TEXT,
    folder TEXT DEFAULT 'Other',
    summary TEXT,
    tags TEXT DEFAULT '[]',
    doc_date TEXT,
    hash TEXT,
    path TEXT,
    mime TEXT,
    kind TEXT,
    size INTEGER,
    status TEXT DEFAULT 'ready',
    error TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );

  -- chunk/memory text is searched two ways: by meaning (embedding) and by keyword (tsvector).
  -- 384 dims = Xenova/all-MiniLM-L6-v2, and embed() normalises, so cosine is the right metric.
  CREATE TABLE IF NOT EXISTS chunks (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL, -- a shelf label; see documents.agent_id
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    embedding vector(${EMBED_DIMS}),
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED
  );
  -- memories are about the user, so every agent shares them
  CREATE TABLE IF NOT EXISTS memories (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    embedding vector(${EMBED_DIMS}),
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
    created_at BIGINT DEFAULT ${NOW}
  );

  -- one connected Outlook mailbox per user (read-only access through Microsoft Graph)
  CREATE TABLE IF NOT EXISTS outlook_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    access_token TEXT,
    refresh_token TEXT NOT NULL,
    expires_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );

  -- one connected IMAP mailbox per user (Titan, Gmail…); the password is encrypted with EMAIL_KEY
  CREATE TABLE IF NOT EXISTS imap_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 993,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );


  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
  CREATE INDEX IF NOT EXISTS idx_assign_user ON agent_assignments(user_id);
  CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at);
  CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_docs_user ON documents(user_id);
  CREATE INDEX IF NOT EXISTS idx_docs_hash ON documents(user_id, hash);
  CREATE INDEX IF NOT EXISTS idx_chunks_user ON chunks(user_id, agent_id);
  CREATE INDEX IF NOT EXISTS idx_mem_user ON memories(user_id);
  CREATE INDEX IF NOT EXISTS idx_chunks_tsv ON chunks USING GIN(tsv);
  CREATE INDEX IF NOT EXISTS idx_mem_tsv ON memories USING GIN(tsv);
`);

// Databases created before pgvector stored embeddings as raw float32 BYTEA and scored them
// in JavaScript, which meant reading every row on every query. The vectors cannot be cast
// across in SQL, but the text they came from is still here, so the column is simply replaced
// and scripts/backfill-embeddings.js re-embeds it. Until that runs the embedding is NULL and
// search falls back to keywords, which is degraded but correct.
await db.exec(`
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'chunks' AND column_name = 'embedding' AND data_type = 'bytea') THEN
      ALTER TABLE chunks DROP COLUMN embedding;
      ALTER TABLE chunks ADD COLUMN embedding vector(${EMBED_DIMS});
      RAISE NOTICE 'chunks.embedding converted to vector(${EMBED_DIMS}) - run scripts/backfill-embeddings.js';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'memories' AND column_name = 'embedding' AND data_type = 'bytea') THEN
      ALTER TABLE memories DROP COLUMN embedding;
      ALTER TABLE memories ADD COLUMN embedding vector(${EMBED_DIMS});
      RAISE NOTICE 'memories.embedding converted to vector(${EMBED_DIMS}) - run scripts/backfill-embeddings.js';
    END IF;
  END $$;

  CREATE INDEX IF NOT EXISTS idx_chunks_vec ON chunks USING hnsw (embedding vector_cosine_ops);
  CREATE INDEX IF NOT EXISTS idx_mem_vec ON memories USING hnsw (embedding vector_cosine_ops);
`);

// Columns added for the master/assignment model. ADD COLUMN IF NOT EXISTS is safe to
// re-run, so this block is idempotent and runs on every boot like the rest of the schema.
// users.role deliberately has no CHECK constraint: more roles may follow, and a
// constraint here would need a migration to change. The values are 'master' and 'user'.
await db.exec(`
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS role       TEXT    NOT NULL DEFAULT 'user';
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS disabled   BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

  -- The tool calls a reply made (name, input, how it came out), replayed to the model on later turns.
  ALTER TABLE messages  ADD COLUMN IF NOT EXISTS tools TEXT DEFAULT '[]';

  -- Sharing is per-item and opt-in. Denormalised onto chunks for the same reason
  -- agent_id already is: recall() must filter without joining documents.
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE chunks    ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT false;

  CREATE INDEX IF NOT EXISTS idx_chunks_shared ON chunks(shared) WHERE shared;

  -- Where a learned fact came from, so a wrong one can be traced to the conversation
  -- that produced it and deleted at the source. Only facts set it.
  -- (No origin_user_id: facts are captured from the master's own chats, so it would
  --  always repeat documents.user_id. Add it if that is ever widened.)
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS origin_conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;

  -- The company a file is for, read off the document by the classifier. NULL means it
  -- names no company (only people, or nobody), which the Shelf shows as "Other".
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS company TEXT;

  -- A folder or ZIP brought in at once. Its files are ordinary documents, filed one by one
  -- from the queue (status 'queued'); this row is the receipt: how many arrived, how many
  -- were already there, and what was deliberately left out (voice notes, videos, ...).
  CREATE TABLE IF NOT EXISTS imports (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    added      INTEGER NOT NULL DEFAULT 0,
    duplicates INTEGER NOT NULL DEFAULT 0,
    ignored    TEXT NOT NULL DEFAULT '{}',
    uploaded   BOOLEAN NOT NULL DEFAULT false,
    dismissed  BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  -- The date a document stops being valid, read off it by the classifier: a trade licence,
  -- a visa, an Emirates ID, a tenancy, an insurance policy. Text in the same YYYY-MM-DD
  -- shape as doc_date, so the two sort and compare the same way. NULL is the normal
  -- answer - most paperwork does not expire, and a guessed expiry is worse than none.
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS expires_on TEXT;
  CREATE INDEX IF NOT EXISTS idx_docs_expiry ON documents(user_id, expires_on) WHERE expires_on IS NOT NULL;

  ALTER TABLE documents ADD COLUMN IF NOT EXISTS import_id INTEGER REFERENCES imports(id) ON DELETE SET NULL;
  CREATE INDEX IF NOT EXISTS idx_docs_queued ON documents(id) WHERE status = 'queued';
  CREATE INDEX IF NOT EXISTS idx_docs_import ON documents(import_id) WHERE import_id IS NOT NULL;

  -- Whatever broke, wherever it broke. user_id is nulled rather than cascaded when an
  -- account goes: the fault outlives the account that met it, and a crash nobody is left
  -- to name is still a crash worth seeing. Anonymous rows are ordinary - a failure on the
  -- sign-in screen has no user to attach to.
  CREATE TABLE IF NOT EXISTS error_log (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    source     TEXT NOT NULL CHECK (source IN ('client', 'server')),
    message    TEXT NOT NULL,
    stack      TEXT,
    url        TEXT,
    agent      TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_errors_recent ON error_log(id DESC);

  -- Master can read anyone's workspace, so it is recorded, and both sides can see it.
  -- target_id is deliberately NOT a foreign key: deleting the file that was read must
  -- not delete the record of it having been read.
  CREATE TABLE IF NOT EXISTS access_log (
    id SERIAL PRIMARY KEY,
    actor_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action     TEXT NOT NULL,
    target_id  INTEGER,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_access_subject ON access_log(subject_user_id, id DESC);
`);

// Sending. The mailbox row gains its SMTP side and one switch: can_write. It defaults to
// false so every connection made before this feature existed stays read-only — write
// access is something its owner turns on, never something they inherit.
await db.exec(`
  ALTER TABLE imap_accounts ADD COLUMN IF NOT EXISTS smtp_host   TEXT;
  ALTER TABLE imap_accounts ADD COLUMN IF NOT EXISTS smtp_port   INTEGER NOT NULL DEFAULT 465;
  ALTER TABLE imap_accounts ADD COLUMN IF NOT EXISTS smtp_secure BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE imap_accounts ADD COLUMN IF NOT EXISTS can_write   BOOLEAN NOT NULL DEFAULT false;

  -- An email an agent wrote but has not been allowed to send. The status IS the approval:
  -- nothing reaches SMTP except by a row moving to 'approved', and only the user moves it.
  -- That also makes the send queue durable — a restart loses nothing that was approved.
  --   refs: the References header. 'references' is a reserved word in Postgres.
  --   reply_to_id: the folder:uid of the email being answered, the same id search_email gives.
  CREATE TABLE IF NOT EXISTS email_drafts (
    id SERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id        INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    to_addrs   TEXT NOT NULL DEFAULT '[]',
    cc_addrs   TEXT NOT NULL DEFAULT '[]',
    subject    TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    in_reply_to TEXT,
    refs        TEXT,
    reply_to_id TEXT,
    status     TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'approved', 'sending', 'sent', 'rejected', 'failed')),
    message_id TEXT,
    error      TEXT,
    created_at BIGINT DEFAULT ${NOW},
    decided_at BIGINT,
    sent_at    BIGINT
  );

  -- Every send and every mailbox action, for the person whose mailbox it is. draft_id and
  -- agent_id are deliberately NOT foreign keys: deleting the draft, or the agent that wrote
  -- it, must not delete the record of what was done. Recipients and ids only — never a body,
  -- never a credential.
  CREATE TABLE IF NOT EXISTS email_action_log (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id   INTEGER,
    action     TEXT NOT NULL,
    draft_id   INTEGER,
    recipients TEXT,
    target     TEXT,
    message_id TEXT,
    ok         BOOLEAN NOT NULL DEFAULT true,
    error      TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );

  CREATE INDEX IF NOT EXISTS idx_drafts_queue ON email_drafts(id) WHERE status = 'approved';
  CREATE INDEX IF NOT EXISTS idx_drafts_user  ON email_drafts(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_email_log_rate ON email_action_log(user_id, created_at) WHERE action = 'send' AND ok;
`);

// 'sending' is the claim a drain takes on a draft before it touches SMTP, so that two
// drains running at once cannot both deliver the same email. Databases created before
// that existed have the older five-value constraint, which would reject the claim.
await db.exec(`
  ALTER TABLE email_drafts DROP CONSTRAINT IF EXISTS email_drafts_status_check;
  ALTER TABLE email_drafts ADD CONSTRAINT email_drafts_status_check
    CHECK (status IN ('pending', 'approved', 'sending', 'sent', 'rejected', 'failed'));
`);

// A settled email card can be folded down to one line in the chat, so an old one stops
// filling the screen without being thrown away.
await db.exec(`ALTER TABLE email_drafts ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false`);

// The mailbox a draft was written from. The card shows this, not whatever is connected
// today, so a draft written before a mailbox change still says who it was from.
await db.exec(`ALTER TABLE email_drafts ADD COLUMN IF NOT EXISTS from_addr TEXT`);

// Files that go with the email - a meeting's PDF, say - as JSON [{ filename, contentType, content (base64) }].
await db.exec(`ALTER TABLE email_drafts ADD COLUMN IF NOT EXISTS attachments TEXT`);

// Databases created before this treated agents.id as the OWNER of a document, so
// deleting a shared agent destroyed every assigned user's files. agent_id is a shelf
// label; the owner is user_id. Swap the two foreign keys over to SET NULL so a deleted
// shelf detaches its contents instead of taking them with it.
await db.exec(`
  DO $$
  DECLARE t text; c text;
  BEGIN
    FOREACH t IN ARRAY ARRAY['documents', 'chunks'] LOOP
      SELECT tc.constraint_name INTO c
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
        JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       WHERE tc.table_name = t AND tc.constraint_type = 'FOREIGN KEY'
         AND kcu.column_name = 'agent_id' AND rc.delete_rule = 'CASCADE';
      IF c IS NOT NULL THEN
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, c);
        EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL', t, t || '_agent_id_fkey');
        RAISE NOTICE '%.agent_id now detaches instead of cascading', t;
      END IF;
    END LOOP;
  END $$;
`);

// A detached item must not become MORE visible than it was. recall() reads
// `shared AND agent_id IS NULL` as "reaches every user", so a shared shelf item whose
// agent_id has just been nulled would go from "the people assigned this shelf" to
// "everyone". Unsharing it as the agent goes closes that on the way out, at the same
// layer the SET NULL happens, so no deletion path can skip it.
await db.exec(`
  CREATE OR REPLACE FUNCTION unshare_orphaned_shelf_items() RETURNS trigger AS $$
  BEGIN
    UPDATE documents SET shared = false WHERE agent_id = OLD.id AND shared;
    UPDATE chunks    SET shared = false WHERE agent_id = OLD.id AND shared;
    RETURN OLD;
  END $$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS trg_unshare_orphaned_shelf_items ON agents;
  CREATE TRIGGER trg_unshare_orphaned_shelf_items
    BEFORE DELETE ON agents
    FOR EACH ROW EXECUTE FUNCTION unshare_orphaned_shelf_items();
`);

// Messages between people (the Messages screen). Entirely separate from the AI chats:
// none of these tables touch conversations/messages, and nothing here is sent to an agent.
//   dm_chats.direct_key: "<lower id>:<higher id>" for a one-to-one chat, so two people
//   only ever share one; NULL for groups.
//   dm_members.last_read_id / last_delivered_id: how far each member has got, which is
//   all the ticks need — a message is read by someone once their pointer passes its id.
//   dm_messages.user_id NULL is a system line ("Sara added Tom").
await db.exec(`
  ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at BIGINT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS look TEXT; -- the colours they picked (look.js)
  ALTER TABLE users ADD COLUMN IF NOT EXISTS job TEXT; -- 'maintenance' or 'cleaner': sees only the work orders given to them (server/workOrders.js)

  CREATE TABLE IF NOT EXISTS dm_chats (
    id SERIAL PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    name       TEXT,
    direct_key TEXT UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS dm_members (
    chat_id INTEGER NOT NULL REFERENCES dm_chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
    role    TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    last_read_id      INTEGER NOT NULL DEFAULT 0,
    last_delivered_id INTEGER NOT NULL DEFAULT 0,
    joined_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (chat_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS dm_messages (
    id SERIAL PRIMARY KEY,
    chat_id     INTEGER NOT NULL REFERENCES dm_chats(id) ON DELETE CASCADE,
    user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'image', 'file', 'system')),
    body        TEXT NOT NULL DEFAULT '',
    reply_to_id INTEGER REFERENCES dm_messages(id) ON DELETE SET NULL,
    file_path TEXT,
    file_name TEXT,
    file_mime TEXT,
    file_size INTEGER,
    deleted   BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_dm_members_user ON dm_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_dm_messages_chat ON dm_messages(chat_id, id);
`);

// Groups hold topics. A group is only a name: nobody is a member of the group itself.
// Each topic is an ordinary group chat (dm_chats kind 'group') pointing at its group,
// with its own members, messages and ticks - so everything a chat does, a topic does.
//   Who sees a group: anyone in at least one of its topics, and the master (who is put
//   in every topic). Only the master makes groups; anyone in a group can add a topic.
//   group_id NULL on a 'group' chat only survives until the step below has run once.
await db.exec(`
  CREATE TABLE IF NOT EXISTS dm_groups (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE dm_chats ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES dm_groups(id) ON DELETE CASCADE;
  CREATE INDEX IF NOT EXISTS idx_dm_chats_group ON dm_chats(group_id);
`);

// Group chats from before topics existed: each becomes a group of the same name, with
// itself as that group's "General" topic. Members, messages and ticks stay exactly as
// they were. The master joins it, caught up, so the new history is not a pile of unread.
// Runs once per chat: afterwards group_id is set and the WHERE finds nothing.
await db.exec(`
  DO $$
  DECLARE c RECORD; gid INTEGER; top INTEGER;
  BEGIN
    FOR c IN SELECT * FROM dm_chats WHERE kind = 'group' AND group_id IS NULL LOOP
      INSERT INTO dm_groups (name, created_by, created_at) VALUES (COALESCE(c.name, 'Group'), c.created_by, c.created_at) RETURNING id INTO gid;
      UPDATE dm_chats SET group_id = gid, name = 'General' WHERE id = c.id;
      SELECT COALESCE(MAX(id), 0) INTO top FROM dm_messages WHERE chat_id = c.id;
      INSERT INTO dm_members (chat_id, user_id, role, last_read_id, last_delivered_id)
        SELECT c.id, u.id, 'admin', top, top FROM users u WHERE u.role = 'master' AND NOT u.disabled
        ON CONFLICT (chat_id, user_id) DO NOTHING;
    END LOOP;
  END $$;
`);

// A Riley reply, carried into a team chat by the person who asked for it.
//
// Its own table on purpose. What lands in the chat is an ordinary dm_message and stays
// one - it replies, deletes and reads like every other message. This row is only the
// label saying where the words came from, so nobody mistakes Riley for the sender.
//   agent_name is copied, not looked up: the agent may be renamed or removed later, and
//     the message must keep saying who actually wrote it at the time.
//   source_message_id detaches rather than cascades - the sender clearing his own chat
//     history must never empty what he already shared with the team.
await db.exec(`
  CREATE TABLE IF NOT EXISTS dm_shared_replies (
    message_id        INTEGER PRIMARY KEY REFERENCES dm_messages(id) ON DELETE CASCADE,
    source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    agent_id          INTEGER REFERENCES agents(id)   ON DELETE SET NULL,
    agent_name        TEXT NOT NULL,
    created_at        BIGINT DEFAULT ${NOW}
  );
`);

// The to-do list. A reminder is remind_at and nothing more: no job runs at that moment,
// because nothing in this app is awake when the user is not. What the time does is make
// the todo *due*, and due work is shown the way expiring paperwork already is.
//   agent_id / conversation_id: which agent raised it and where, so "who told me this?"
//     has an answer. Both detach rather than cascade — losing the agent must not lose
//     the task, exactly as documents.agent_id already works.
//   document_id: the file it is about ("renew this licence"), detaching for the same reason.
//   done_at: when it was ticked, NULL while it is open — the finished list sorts on it.
await db.exec(`
  CREATE TABLE IF NOT EXISTS todos (
    id SERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id        INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    document_id     INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    text      TEXT NOT NULL,
    notes     TEXT,
    remind_at BIGINT,
    done      BOOLEAN NOT NULL DEFAULT false,
    done_at   BIGINT,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_todos_user ON todos(user_id, done, id DESC);
  -- The badge asks "what is due for this user" on every load, and the answer is almost
  -- always a handful of rows out of a list that only grows, so it gets its own partial index.
  CREATE INDEX IF NOT EXISTS idx_todos_due ON todos(user_id, remind_at) WHERE remind_at IS NOT NULL AND NOT done;
`);

// Routines: the things that come back, kept deliberately apart from todos. A todo is
// finished and leaves; a routine never finishes, so it is not a repeat flag on that table.
//
// There is no "next occurrence" column on purpose. A routine is its first occurrence
// (starts_at), an interval, and the times it was actually done — everything else is
// derived in routines.js. So there is no schedule to drift out of step with reality, and
// ticking a turn off and un-ticking it are one insert and one delete of the same row.
//   every_n: "every N units". 1 + month = monthly, 3 + month = quarterly. Named every_n
//     because EVERY is a reserved word in Postgres and would need quoting for ever after.
await db.exec(`
  CREATE TABLE IF NOT EXISTS routines (
    id SERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id        INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    text      TEXT NOT NULL,
    notes     TEXT,
    starts_at BIGINT  NOT NULL,
    every_n   INTEGER NOT NULL DEFAULT 1 CHECK (every_n BETWEEN 1 AND 366),
    unit      TEXT    NOT NULL CHECK (unit IN ('day', 'week', 'month', 'year')),
    paused    BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  -- One row per turn actually done. user_id is carried as well as routine_id so a read
  -- can be scoped to its owner without joining, the way chunks.agent_id already is.
  CREATE TABLE IF NOT EXISTS routine_completions (
    id SERIAL PRIMARY KEY,
    routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
    done_at    BIGINT  NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_routines_user ON routines(user_id, id);
  CREATE INDEX IF NOT EXISTS idx_routine_done ON routine_completions(user_id, done_at DESC);
`);

// One switched-on device, for the notifications that arrive while the app is shut.
//
// A row per device, not per person: a phone, an iPad and a laptop are three separate
// permissions and three separate rows. The row existing IS the permission — switching
// notifications off deletes it, so there is no on/off column to fall out of step with
// what the browser actually allows.
//   endpoint: the address the push service gave this browser, and the thing that
//     identifies the device. Unique across the table rather than per user, so that
//     someone signing in as a different person on the same phone takes the row over
//     instead of leaving it aimed at the previous account.
//   p256dh / auth: the browser's own keys. The notice is encrypted to them, so the push
//     service carrying it cannot read what it is carrying.
await db.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id SERIAL PRIMARY KEY,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh   TEXT NOT NULL,
    auth     TEXT NOT NULL,
    device   TEXT,
    created_at   BIGINT DEFAULT ${NOW},
    last_used_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
`);

// One reminder already dealt with — the bookkeeping behind server/reminders.js.
//
// Its own table rather than a column on todos: "has this been sent" is about delivery,
// not about the task, and routines need the same answer without a todo to hang it on.
//   due_at is the moment it was due, not the moment it was sent, and it is what makes
//     this idempotent. A todo moved to next week has a new due_at, so it buzzes again;
//     one that has already buzzed matches an existing row and stays quiet however many
//     times the timer runs.
//   Two partial unique indexes rather than one constraint, because each row is about
//     either a todo or a routine and never both.
await db.exec(`
  CREATE TABLE IF NOT EXISTS reminders_sent (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    todo_id    INTEGER REFERENCES todos(id)    ON DELETE CASCADE,
    routine_id INTEGER REFERENCES routines(id) ON DELETE CASCADE,
    due_at  BIGINT NOT NULL,
    sent_at BIGINT DEFAULT ${NOW},
    CHECK ((todo_id IS NULL) <> (routine_id IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reminded_todo    ON reminders_sent(todo_id, due_at)    WHERE todo_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reminded_routine ON reminders_sent(routine_id, due_at) WHERE routine_id IS NOT NULL;
`);

// An earlier chat brought into the one open now — the bookkeeping behind server/chatRecap.js.
//
// A chat normally sees only its own last 20 messages, so points that live in chat A and
// chat B cannot reach chat C. These two tables are how they get there.
//   carried_chats: which chats were brought into which message. Its own table rather than
//     a column on messages, because it is a list, and because the same conversation can be
//     brought in by one message and still count for every message after it.
//     title is copied in, not read back through source_id, so the record survives the
//     source chat being renamed or deleted — what was brought in stays true.
//   chat_recaps: the recap of one chat, cached. Summarising is a paid call and the recap
//     is re-read on every later message, so it is written down and only made again when
//     that chat has grown: through_id is the last message it was written from.
await db.exec(`
  CREATE TABLE IF NOT EXISTS carried_chats (
    id SERIAL PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    source_id  INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_carried_message ON carried_chats(message_id);
  CREATE TABLE IF NOT EXISTS chat_recaps (
    conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    through_id INTEGER NOT NULL,
    summary TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
`);

// Which of the app's own modules each person has: one row per ticked place in the left
// menu (server/modules.js). The master has them all and is never listed; Chats is
// everyone's and is never listed either. It starts empty: nobody is given a screen
// they were not ticked for.
await db.exec(`
  CREATE TABLE IF NOT EXISTS module_access (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module TEXT NOT NULL,
    PRIMARY KEY (user_id, module)
  );

  -- The properties a person is limited to (server/buildingAccess.js). No row: every property.
  -- whole: they also see the records that have no property chosen.
  CREATE TABLE IF NOT EXISTS building_limits (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    building_ids INTEGER[] NOT NULL,
    whole BOOLEAN NOT NULL DEFAULT true
  );

  -- Somebody from an app store: signing in opens the practice copy for them (server/practice.js). The account made for that on
  -- 2027-01-01, the day before there was one, is maintenance at no property; nobody else was made like that, and it gets the mark once.
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'tester') THEN
      ALTER TABLE users ADD COLUMN tester BOOLEAN NOT NULL DEFAULT false;
      UPDATE users u SET tester = true FROM building_limits l
        WHERE l.user_id = u.id AND u.job = 'maintenance' AND l.building_ids = '{}' AND u.created_at > 1798675200; -- 2026-12-31
    END IF;
  END $$;
`);

// What each person may change in the modules they hold: 'add', 'edit', 'delete', one row
// each (server/actions.js). The master may do all of it and is never listed. When the
// table first appears, everyone who is not a master gets add and edit, which is what staff
// could do before; delete was the master's alone. Someone new after that starts with none.
// One transaction: a start that dies between making the table and filling it must not
// leave a table that looks done and every staff member with nothing.
export async function ensureActionAccess() {
  await tx(async () => {
    const fresh = !(await db.prepare(`SELECT to_regclass('action_access') AS t`).get()).t;
    await db.exec(`
      CREATE TABLE IF NOT EXISTS action_access (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        PRIMARY KEY (user_id, action)
      );
    `);
    if (fresh) await db.exec(`INSERT INTO action_access (user_id, action)
      SELECT id, a FROM users, unnest(ARRAY['add', 'edit']) AS a WHERE role IS DISTINCT FROM 'master' ON CONFLICT DO NOTHING`);
  });
}
await ensureActionAccess();

// Meetings (server/meetings.js): a recording, turned into who-said-what by OpenAI's speech
// model and then summarised by Claude. Four tables of their own; nothing else reads them.
//   voice_profiles: a short sample of one person's voice, kept as a data URL because that is
//     exactly the form the speech API takes it in, and it is small (8 seconds, ~70 KB).
//   meetings.speakers: the voice_profile ids picked for this meeting (JSON), at most four —
//     the speech API names up to four known voices per request.
//   meeting_parts: the recording arrives in ten-minute pieces as it is made, so a phone that
//     dies at 1h50 still leaves 1h50. offset_s is where the piece starts in the meeting.
//   meeting_lines: what was said. speaker NULL means a voice nobody taught Riley.
await db.exec(`
  CREATE TABLE IF NOT EXISTS voice_profiles (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name   TEXT NOT NULL,
    sample TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_profiles_name ON voice_profiles(user_id, lower(name));
  CREATE TABLE IF NOT EXISTS meetings (
    id SERIAL PRIMARY KEY,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title    TEXT NOT NULL,
    status   TEXT NOT NULL DEFAULT 'recording',
    speakers TEXT NOT NULL DEFAULT '[]',
    summary  TEXT,
    error    TEXT,
    duration_s INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW},
    ended_at   BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_user ON meetings(user_id, id DESC);
  CREATE TABLE IF NOT EXISTS meeting_parts (
    id SERIAL PRIMARY KEY,
    meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    seq      INTEGER NOT NULL,
    offset_s REAL NOT NULL DEFAULT 0,
    path     TEXT NOT NULL,
    mime     TEXT NOT NULL,
    status   TEXT NOT NULL DEFAULT 'waiting',
    attempts INTEGER NOT NULL DEFAULT 0,
    error    TEXT,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (meeting_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_meeting_parts_waiting ON meeting_parts(id) WHERE status = 'waiting';
  CREATE TABLE IF NOT EXISTS meeting_lines (
    id SERIAL PRIMARY KEY,
    meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    seq     INTEGER NOT NULL,
    start_s REAL NOT NULL,
    end_s   REAL NOT NULL,
    speaker TEXT,
    text    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_meeting_lines ON meeting_lines(meeting_id, start_s);
`);

// Transcribe (server/transcripts.js): any audio file or quick recording, turned into plain
// text. Apart from meetings on purpose: no speakers, no summary. path is the uploaded file,
// kept only until it has been read.
await db.exec(`
  CREATE TABLE IF NOT EXISTS transcripts (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title  TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'upload',
    status TEXT NOT NULL DEFAULT 'processing',
    text   TEXT NOT NULL DEFAULT '',
    error  TEXT,
    path   TEXT NOT NULL DEFAULT '',
    duration_s INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_transcripts_user ON transcripts(user_id, id DESC);
`);

// A reminder one person sends to others — the tables behind server/teamReminders.js.
//
// Apart from todos on purpose: a todo is one person's own list, this is a message with a
// sender, several people on the end of it, and each of them ticking it off on their own.
//   status: pending until the sender taps Send on the card in chat (Riley only ever
//     proposes), then scheduled, then delivered once the phones have been told. cancelled
//     for one the sender thought better of. Nothing reaches anyone while it is pending.
//   remind_at: NULL means "as soon as they tap Send".
//   everyone: remembered so the card can say "Everyone" rather than a list of twenty names.
//   team_reminder_people: one row per person it went to, and each person's own tick.
//   team_reminder_photos: pictures sent along with it. path is the reminder's own copy of
//     the bytes, under data/reminder-files, not the sender's Shelf file.
await db.exec(`
  CREATE TABLE IF NOT EXISTS team_reminders (
    id SERIAL PRIMARY KEY,
    sender_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    text      TEXT NOT NULL,
    remind_at BIGINT,
    everyone  BOOLEAN NOT NULL DEFAULT false,
    status    TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scheduled', 'delivered', 'cancelled')),
    delivered_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS team_reminder_people (
    id SERIAL PRIMARY KEY,
    reminder_id INTEGER NOT NULL REFERENCES team_reminders(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    done    BOOLEAN NOT NULL DEFAULT false,
    done_at BIGINT,
    UNIQUE (reminder_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_team_rem_sender ON team_reminders(sender_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_team_rem_waiting ON team_reminders(remind_at) WHERE status = 'scheduled';
  CREATE INDEX IF NOT EXISTS idx_team_rem_people ON team_reminder_people(user_id, done);
  CREATE TABLE IF NOT EXISTS team_reminder_photos (
    id SERIAL PRIMARY KEY,
    reminder_id INTEGER NOT NULL REFERENCES team_reminders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    path TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_team_rem_photos ON team_reminder_photos(reminder_id);
`);

// Reminders Riley thinks someone might want — the tables behind server/suggestions.js.
//
// Only ever suggested: nothing becomes a todo until the person taps "Remind me". So this
// is its own table, not todos with a flag — a suggestion that was waved away still has to
// be remembered, or the same email would be suggested again at the next look.
//   source / ref: where it came from — 'email' + "INBOX:uid", or 'chat' + a message id.
//     Unique per person, so reading the same email twice cannot suggest it twice.
//   status: pending on the first screen, accepted (todo_id says which todo it became),
//     or dismissed.
//   suggestion_scans: when this person was last looked at, and the last chat message read,
//     so each look only reads what is new and runs at most every few hours.
await db.exec(`
  CREATE TABLE IF NOT EXISTS reminder_suggestions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source  TEXT NOT NULL CHECK (source IN ('email', 'chat')),
    ref     TEXT NOT NULL,
    text    TEXT NOT NULL,
    why     TEXT,
    remind_at BIGINT,
    status  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (user_id, source, ref)
  );
  CREATE INDEX IF NOT EXISTS idx_suggestions_open ON reminder_suggestions(user_id) WHERE status = 'pending';
  CREATE TABLE IF NOT EXISTS suggestion_scans (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    scanned_at BIGINT NOT NULL,
    last_message_id INTEGER NOT NULL DEFAULT 0
  );
`);

await db.exec(`
  -- The app was renamed from Jarvis to Reem (2026-10-01), then from Reem to Riley
  -- (2026-10-04). The general assistant every account started with keeps its chats; only
  -- its name and the name in its persona change.
  UPDATE agents SET name = 'Riley', persona = replace(persona, 'You are Jarvis', 'You are Riley')
   WHERE name = 'Jarvis';
  UPDATE agents SET name = 'Riley', persona = replace(persona, 'You are Reem', 'You are Riley')
   WHERE name = 'Reem';
`);

// What each person is responsible for, written by the master in their own words.
//
// Its own table rather than a column on users: a person can hold several, each one is
// edited and deleted on its own, and nothing about who they are changes with them.
//   title: optional, a few words ("Rent collection"). body: free text, any length.
//   created_by: the master who wrote it, kept if that account is later removed.
await db.exec(`
  CREATE TABLE IF NOT EXISTS responsibilities (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT,
    body       TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_responsibilities_user ON responsibilities(user_id, id);
`);

// A change to someone's responsibilities that Riley got ready from the master's chat,
// waiting on a card for Save or Cancel. Nothing touches `responsibilities` until Save.
//   action: add a new one, edit one (responsibility_id), or remove one.
//   title / body: what it will say after Save (for an edit, the whole new text).
//   result_id: the responsibility that Save wrote, so the card can say what became of it.
await db.exec(`
  CREATE TABLE IF NOT EXISTS responsibility_proposals (
    id SERIAL PRIMARY KEY,
    master_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    action  TEXT NOT NULL CHECK (action IN ('add', 'edit', 'remove')),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    responsibility_id INTEGER REFERENCES responsibilities(id) ON DELETE SET NULL,
    title TEXT,
    body  TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'cancelled')),
    result_id  INTEGER,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_resp_proposals_chat ON responsibility_proposals(master_id, conversation_id, id);
`);

// Properties: company → building → unit, kept here. The base the leasing
// module builds on later. A unit's occupancy is never stored; bookings will say it.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_companies (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    trade_license_no TEXT,
    trn        TEXT,
    phone      TEXT,
    email      TEXT,
    address    TEXT,
    notes      TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS prop_buildings (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES prop_companies(id) ON DELETE RESTRICT,
    name       TEXT NOT NULL,
    emirate    TEXT,
    area       TEXT,
    address    TEXT,
    plot_no    TEXT,
    makani_no  TEXT,
    notes      TEXT,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (company_id, name)
  );
  CREATE TABLE IF NOT EXISTS prop_units (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES prop_buildings(id) ON DELETE RESTRICT,
    unit_no    TEXT NOT NULL,
    floor      TEXT,
    type       TEXT,
    size_sqft  NUMERIC,
    furnished  BOOLEAN NOT NULL DEFAULT false,
    dewa_no    TEXT,
    blocked    BOOLEAN NOT NULL DEFAULT false,
    notes      TEXT,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (building_id, unit_no)
  );
`);

// A company's documents, named freely (Trade License, MOA, EIN Letter…). Several with one
// name may be kept: the old licence stays when a renewed one is added under the same name,
// and the newest decides the status.
//   expiry_date: null for documents that do not expire (MOA), which show as "on file".
//   file_path: on disk under data/properties; the row can exist without a file.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_documents (
    id SERIAL PRIMARY KEY,
    company_id  INTEGER NOT NULL REFERENCES prop_companies(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    number      TEXT,
    issue_date  DATE,
    expiry_date DATE,
    notes       TEXT,
    file_path   TEXT,
    file_name   TEXT,
    file_mime   TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_prop_documents ON prop_documents(company_id, lower(title));
`);

// A document can belong to a building or a unit instead (an insurance policy, a
// certificate): exactly one of the three owns it.
//   renew_days: how long before it expires its renewal window opens (the rule is three months).
//   renew_by: 'remind' (one issuer: it is tracked) or 'quotes' (it is shopped around for).
//   details: the figures read from it, as JSON (insurer, premium, sum_insured, deductible, cover).
await db.exec(`
  ALTER TABLE prop_documents ALTER COLUMN company_id DROP NOT NULL;
  ALTER TABLE prop_documents ADD COLUMN IF NOT EXISTS building_id INTEGER REFERENCES prop_buildings(id) ON DELETE CASCADE;
  ALTER TABLE prop_documents ADD COLUMN IF NOT EXISTS unit_id INTEGER REFERENCES prop_units(id) ON DELETE CASCADE;
  ALTER TABLE prop_documents ADD COLUMN IF NOT EXISTS renew_days INTEGER NOT NULL DEFAULT 90;
  ALTER TABLE prop_documents ADD COLUMN IF NOT EXISTS renew_by TEXT NOT NULL DEFAULT 'remind';
  ALTER TABLE prop_documents ADD COLUMN IF NOT EXISTS details TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE prop_documents DROP CONSTRAINT IF EXISTS prop_documents_one_owner;
  ALTER TABLE prop_documents ADD CONSTRAINT prop_documents_one_owner CHECK (num_nonnulls(company_id, building_id, unit_id) = 1);
  CREATE INDEX IF NOT EXISTS idx_prop_documents_building ON prop_documents(building_id);
  CREATE INDEX IF NOT EXISTS idx_prop_documents_unit ON prop_documents(unit_id);
`);

// Renewals: getting a document renewed, with Riley's help - see server/renewals.js.
//   prop_suppliers: a company that can be asked for a quote, kept from one year to the next.
//     email_confirmed: a person has seen this address and said it is right; nothing is drafted to one that is not.
//     about: what was found out about it (licence, rating, how long it has traded), with where it was found, as JSON.
//   prop_renewals: one case, on the copy of the document being renewed.
//     compared: the offers side by side with the reasons, as JSON; closing: the emails written once an offer is chosen.
//   prop_renewal_requests: one supplier on one renewal, and the email asking it. Where the request stands
//     is worked out from its draft, not kept: a draft that is rejected or deleted simply frees it.
//     seen: the ids of the emails from it already read, so none is read twice.
//   prop_renewal_quotes: one offer, as read from the reply or from a file put in by hand.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_suppliers (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    email      TEXT,
    phone      TEXT,
    website    TEXT,
    kind       TEXT NOT NULL DEFAULT 'insurer',
    found_by   TEXT NOT NULL DEFAULT 'person',
    email_confirmed BOOLEAN NOT NULL DEFAULT false,
    notes      TEXT,
    about      TEXT NOT NULL DEFAULT '{}',
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_prop_suppliers_name ON prop_suppliers(lower(name));
  CREATE TABLE IF NOT EXISTS prop_renewals (
    id SERIAL PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES prop_documents(id) ON DELETE CASCADE,
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided', 'renewed', 'not_renewing', 'cancelled')),
    opened_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    chosen_quote_id INTEGER,
    compared    TEXT,
    closing     TEXT NOT NULL DEFAULT '[]',
    created_at  BIGINT DEFAULT ${NOW},
    closed_at   BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_prop_renewals_document ON prop_renewals(document_id);
  CREATE TABLE IF NOT EXISTS prop_renewal_requests (
    id SERIAL PRIMARY KEY,
    renewal_id  INTEGER NOT NULL REFERENCES prop_renewals(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES prop_suppliers(id) ON DELETE CASCADE,
    is_current  BOOLEAN NOT NULL DEFAULT false,
    draft_id    INTEGER REFERENCES email_drafts(id) ON DELETE SET NULL,
    subject     TEXT,
    body        TEXT,
    manual_sent_at  BIGINT,
    chaser_draft_id INTEGER REFERENCES email_drafts(id) ON DELETE SET NULL,
    chased_at   BIGINT,
    seen        TEXT NOT NULL DEFAULT '[]',
    reply_kind  TEXT,
    reply_note  TEXT,
    replied_at  BIGINT,
    created_at  BIGINT DEFAULT ${NOW},
    UNIQUE (renewal_id, supplier_id)
  );
  CREATE TABLE IF NOT EXISTS prop_renewal_quotes (
    id SERIAL PRIMARY KEY,
    renewal_id  INTEGER NOT NULL REFERENCES prop_renewals(id) ON DELETE CASCADE,
    supplier_id INTEGER NOT NULL REFERENCES prop_suppliers(id) ON DELETE CASCADE,
    premium     TEXT,
    sum_insured TEXT,
    deductible  TEXT,
    cover       TEXT,
    exclusions  TEXT,
    valid_until DATE,
    note        TEXT,
    source      TEXT NOT NULL DEFAULT 'email',
    email_id    TEXT,
    file_path   TEXT,
    file_name   TEXT,
    file_mime   TEXT,
    told        BOOLEAN NOT NULL DEFAULT false,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_prop_renewal_quotes ON prop_renewal_quotes(renewal_id);
  -- When a request went, and as which message: kept on the request itself once its draft is
  -- sent, so tidying the draft away afterwards does not undo the asking.
  ALTER TABLE prop_renewal_requests ADD COLUMN IF NOT EXISTS sent_at BIGINT;
  ALTER TABLE prop_renewal_requests ADD COLUMN IF NOT EXISTS message_id TEXT;
`);

// The day a company was registered, as YYYY-MM-DD. Kept as text so it reads back as written.
await db.exec(`ALTER TABLE prop_companies ADD COLUMN IF NOT EXISTS registration_date TEXT;`);

// Where a company is: its address column is the street line, and these finish it. The state is two letters (TX).
await db.exec(`
  ALTER TABLE prop_companies ADD COLUMN IF NOT EXISTS city TEXT;
  ALTER TABLE prop_companies ADD COLUMN IF NOT EXISTS state TEXT;
  ALTER TABLE prop_companies ADD COLUMN IF NOT EXISTS zip TEXT;
`);

// A building's city and ZIP code. Its state is kept in the emirate column, as two letters (TX).
await db.exec(`
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS city TEXT;
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS zip TEXT;
`);

// Where each unit really is on its floor, read off the building's floor plans: JSON, in
// metres from the building's south-west corner (server/floorPlans.js). Null is no plan.
await db.exec(`
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS plan TEXT;
  ALTER TABLE prop_units ADD COLUMN IF NOT EXISTS plan TEXT;
`);

// Leasing: the people and companies who rent units, and their bookings. A booking is any
// stay, a month or a five-year lease alike; its rent is set here, never on the unit.
//   status: draft (holds nothing) → confirmed (the unit is taken for those dates), or
//     cancelled. Whether a confirmed one is upcoming, running or over comes from its dates.
//   end_date: the last night, inclusive. Two confirmed bookings of one unit never share
//     a day — checked in leasing.js under a lock on the unit row.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_tenants (
    id SERIAL PRIMARY KEY,
    kind       TEXT NOT NULL DEFAULT 'person',
    full_name  TEXT NOT NULL,
    nationality TEXT,
    emirates_id_no TEXT,
    emirates_id_expiry DATE,
    passport_no TEXT,
    phone      TEXT,
    email      TEXT,
    notes      TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS lease_bookings (
    id SERIAL PRIMARY KEY,
    unit_id    INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE RESTRICT,
    tenant_id  INTEGER NOT NULL REFERENCES lease_tenants(id) ON DELETE RESTRICT,
    type       TEXT NOT NULL DEFAULT 'short_term',
    start_date DATE NOT NULL,
    end_date   DATE NOT NULL,
    rent_amount NUMERIC NOT NULL,
    rent_period TEXT NOT NULL DEFAULT 'month',
    payment_frequency TEXT NOT NULL DEFAULT 'monthly',
    security_deposit NUMERIC,
    status     TEXT NOT NULL DEFAULT 'draft',
    contract_no TEXT,
    cancel_reason TEXT,
    notes      TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    CHECK (end_date >= start_date)
  );
  CREATE INDEX IF NOT EXISTS idx_lease_bookings_unit ON lease_bookings(unit_id, start_date);
`);

// What is kept with a booking: the signed contract, the tenant's ID and passport, payment
// slips. Named freely, like a company's documents, but with no expiry to watch.
//   file_path: on disk under data/leasing; the row can exist without a file.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_documents (
    id SERIAL PRIMARY KEY,
    booking_id  INTEGER NOT NULL REFERENCES lease_bookings(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    notes       TEXT,
    file_path   TEXT,
    file_name   TEXT,
    file_mime   TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_documents ON lease_documents(booking_id);
`);

// A confirmed booking's rent, written out as one row per payment due, and what has been
// received against each. A payment can be part of what is due; whether a row is paid,
// part paid or overdue is worked out from its payments, never stored.
//   method: transfer | cash | card. Staff record a payment by hand after the money arrives.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_installments (
    id SERIAL PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES lease_bookings(id) ON DELETE CASCADE,
    due_date   DATE NOT NULL,
    amount     NUMERIC NOT NULL,
    UNIQUE (booking_id, due_date)
  );
  CREATE TABLE IF NOT EXISTS lease_payments (
    id SERIAL PRIMARY KEY,
    installment_id INTEGER NOT NULL REFERENCES lease_installments(id) ON DELETE CASCADE,
    amount      NUMERIC NOT NULL,
    method      TEXT NOT NULL,
    received_on DATE NOT NULL,
    reference   TEXT,
    notes       TEXT,
    recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_payments ON lease_payments(installment_id);
`);

// Leasing alerts. lease_settings holds the master's alert rules as one JSON value.
// lease_alerts_sent is the sent-once log: one row per person, alert and day, written
// before the notice goes, so a restart never buzzes anyone twice for the same thing.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lease_alerts_sent (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT NOT NULL,
    day     DATE NOT NULL,
    PRIMARY KEY (user_id, key, day)
  );
`);

// Later additions to leasing, as changes so a database made before them catches up:
//   a schedule row is rent, the security deposit, or a named other charge (fee);
//   a booking carries its other charges, the booking it renews, and how its deposit was settled;
//   prop_photos is the one picture a company (its logo) or a building (a photo of it) may have;
//   prop_unit_photos is a unit's photos, several of them, the first being the one on its card;
//   a payment can carry its proof: the transfer slip, the card slip or a photo of the cash receipt;
//   lease_events is each booking's history: what happened, who did it, when;
//   lease_services is the list a booking's other charges are picked from (pet fee, parking…).
await db.exec(`
  ALTER TABLE lease_installments ADD COLUMN IF NOT EXISTS kind  TEXT NOT NULL DEFAULT 'rent';
  ALTER TABLE lease_installments ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '';
  ALTER TABLE lease_installments DROP CONSTRAINT IF EXISTS lease_installments_booking_id_due_date_key;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_installments_one ON lease_installments(booking_id, kind, label, due_date);
  CREATE TABLE IF NOT EXISTS prop_photos (
    kind       TEXT NOT NULL,
    owner_id   INTEGER NOT NULL,
    file_path  TEXT NOT NULL,
    file_mime  TEXT NOT NULL,
    updated_at BIGINT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (kind, owner_id)
  );
  CREATE TABLE IF NOT EXISTS prop_unit_photos (
    id SERIAL PRIMARY KEY,
    unit_id    INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    file_path  TEXT NOT NULL,
    file_mime  TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_prop_unit_photos ON prop_unit_photos(unit_id);
  ALTER TABLE lease_payments ADD COLUMN IF NOT EXISTS file_path TEXT;
  ALTER TABLE lease_payments ADD COLUMN IF NOT EXISTS file_name TEXT;
  ALTER TABLE lease_payments ADD COLUMN IF NOT EXISTS file_mime TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS fees TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS renewed_from INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_refunded NUMERIC;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_note TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_settled_on DATE;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_passed_to INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_passed_on DATE;
  CREATE TABLE IF NOT EXISTS lease_events (
    id SERIAL PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES lease_bookings(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    detail     TEXT,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_events ON lease_events(booking_id);
  CREATE TABLE IF NOT EXISTS lease_services (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    amount     NUMERIC,
    repeats    BOOLEAN NOT NULL DEFAULT FALSE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
`);

// Who looks after a building (they get its leasing alerts, with whoever made the booking and
// the master), and the days a tenant was emailed a reminder automatically, so none goes twice.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_building_staff (
    building_id INTEGER NOT NULL REFERENCES prop_buildings(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (building_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS lease_tenant_notices (
    booking_id INTEGER NOT NULL REFERENCES lease_bookings(id) ON DELETE CASCADE,
    day        DATE NOT NULL,
    PRIMARY KEY (booking_id, day)
  );
`);

// A service belongs to a building: each building has its own list and its own prices, and a
// booking picks from the list of the building it is in. (One with no building is offered in
// all of them.) So a name is taken once per building, not once for everything.
await db.exec(`
  ALTER TABLE lease_services ADD COLUMN IF NOT EXISTS building_id INTEGER REFERENCES prop_buildings(id) ON DELETE CASCADE;
  DROP INDEX IF EXISTS idx_lease_services_name;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_services_place ON lease_services(coalesce(building_id, 0), lower(name));
`);

// A booking's discount and tax. The discount comes off the rent as it was entered (so off the
// month, or off the year): a percentage, or an amount. The tax is a percentage on the rent
// after its discount and on the other charges, never on the deposit; none at all is NULL.
//   lease_installments.tax: how much of a row's amount is tax, kept so a receipt can say so.
await db.exec(`
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS discount_type TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS discount_value NUMERIC;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS discount_note TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS tax_percent NUMERIC;
  ALTER TABLE lease_installments ADD COLUMN IF NOT EXISTS tax NUMERIC NOT NULL DEFAULT 0;
`);
// Discounts that come off the monthly rent between dates of their own, as JSON [{ amount, from?, until?, note? }]:
// no `from` is from the start, no `until` to the end. They take the place of the single discount above on the form.
await db.exec("ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS discounts TEXT NOT NULL DEFAULT '[]'");

// Where a booking's tenant came from (a walk-in, a referral, a listing site…). lease_sources is
// the one list for the whole app, picked from on the booking form; a booking keeps the name
// itself, so removing a source from the list never touches a booking. A list made for the
// first time starts with the usual ones, which can be renamed or removed like any other.
const hadSources = (await db.prepare("SELECT to_regclass('lease_sources') AS t").get()).t;
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_sources (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_sources_name ON lease_sources(lower(name));
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS source TEXT;
`);
// The tenant who sent this one, when that is known (beside the source, not in place of it).
// A tenant removed later takes the link with them; the lease stays.
await db.exec('ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS referred_by INTEGER REFERENCES lease_tenants(id) ON DELETE SET NULL');
// Prospects (server/prospects.js): people interested in a unit, before they are tenants. No
// tenant row is made for one; the lease made from it is booking_id, and while that lease is
// there and not cancelled the prospect is leased. A unit or building removed leaves the prospect.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_prospects (
    id SERIAL PRIMARY KEY,
    full_name    TEXT NOT NULL,
    phone        TEXT,
    email        TEXT,
    building_id  INTEGER REFERENCES prop_buildings(id) ON DELETE SET NULL,
    unit_id      INTEGER REFERENCES prop_units(id) ON DELETE SET NULL,
    move_in_date DATE,
    source       TEXT,
    status       TEXT NOT NULL DEFAULT 'new',
    lost_reason  TEXT,
    notes        TEXT,
    follow_up    DATE,
    booking_id   INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_prospects_booking ON lease_prospects(booking_id);
`);
// Rental applications sent in from the public page (server/applications.js), before anyone is a
// prospect or a tenant. answers_enc: every answer, encrypted; the few columns beside it are what
// the list shows. agreed: the fees and approval rules as they were when it was signed. office: the
// form's "office use only" box. screening_*: the Checkr order and the status of each check.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_applications (
    id SERIAL PRIMARY KEY,
    submit_key   TEXT NOT NULL UNIQUE,
    full_name    TEXT NOT NULL,
    phone        TEXT,
    email        TEXT,
    building_id  INTEGER REFERENCES prop_buildings(id) ON DELETE SET NULL,
    move_in_date DATE,
    answers_enc  TEXT NOT NULL,
    agreed       TEXT,
    signature    TEXT NOT NULL,
    signed_ip    TEXT,
    status       TEXT NOT NULL DEFAULT 'new',
    office       TEXT,
    prospect_id  INTEGER REFERENCES lease_prospects(id) ON DELETE SET NULL,
    decided_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at   BIGINT,
    screening_key    TEXT,
    screening_order  TEXT,
    screening_report TEXT,
    screening_status TEXT,
    screening_live   BOOLEAN,
    screening_checks TEXT,
    screening_at     BIGINT,
    created_at   BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS lease_application_files (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES lease_applications(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    file_path  TEXT NOT NULL,
    file_name  TEXT,
    file_mime  TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_application_files ON lease_application_files(application_id);
  ALTER TABLE lease_applications ADD COLUMN IF NOT EXISTS screening_package TEXT; -- what was ordered from Checkr; empty: complete
  ALTER TABLE lease_applications ADD COLUMN IF NOT EXISTS amrent TEXT; -- what AmRent's report said, typed by staff (server/applications.js saveAmrent)
`);
// A lease sent to its tenant to sign on their phone (server/leaseSigning.js). token: the private
// link's key. file_path: the contract exactly as sent, kept so what was signed is what was read;
// fingerprint its SHA-256, pages which pages of the staff's package it holds. On signing: what they
// typed, when, from where, and the signed copy (signed_doc_id, signed_fingerprint). status: sent,
// signed or cancelled. One open link per lease: sending again cancels the last.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_signings (
    id SERIAL PRIMARY KEY,
    booking_id   INTEGER NOT NULL REFERENCES lease_bookings(id) ON DELETE CASCADE,
    token        TEXT NOT NULL UNIQUE,
    status       TEXT NOT NULL DEFAULT 'sent',
    tenant_name  TEXT NOT NULL,
    owner_name   TEXT NOT NULL,
    pages        TEXT NOT NULL,
    file_path    TEXT NOT NULL,
    fingerprint  TEXT NOT NULL,
    expires_at   BIGINT NOT NULL,
    viewed_at    BIGINT,
    signed_name  TEXT,
    initials     TEXT,
    signed_at    BIGINT,
    signed_ip    TEXT,
    signed_device TEXT,
    signed_doc_id INTEGER REFERENCES lease_documents(id) ON DELETE SET NULL,
    signed_fingerprint TEXT,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_signings_booking ON lease_signings(booking_id);
  ALTER TABLE lease_signings ADD COLUMN IF NOT EXISTS form TEXT; -- the paper it was made on (server/leaseForm.js); empty: the package before it
  ALTER TABLE lease_signings ADD COLUMN IF NOT EXISTS completed_at BIGINT; -- when the last of those who sign did; empty on those signed before the others had links
  -- The other residents who sign the same lease (server/leaseSigning.js), each by their own link. The tenant is on
  -- lease_signings itself, which stays "sent" until everyone has signed.
  CREATE TABLE IF NOT EXISTS lease_signers (
    id SERIAL PRIMARY KEY,
    signing_id   INTEGER NOT NULL REFERENCES lease_signings(id) ON DELETE CASCADE,
    place        INTEGER NOT NULL,
    name         TEXT NOT NULL,
    phone        TEXT,
    token        TEXT NOT NULL UNIQUE,
    viewed_at    BIGINT,
    signed_name  TEXT,
    initials     TEXT,
    signed_at    BIGINT,
    signed_ip    TEXT,
    signed_device TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_lease_signers_signing ON lease_signers(signing_id);
`);
// Text messages (server/sms.js). sms_messages: every text, out and in, one row each. Times are
// unix milliseconds. direction: out | in. status of one going out: scheduled (waits for send_at) →
// queued → sent → delivered, or failed, or cancelled; one coming in is received. test: written while
// sending was off, so nothing really went. kind: manual | bulk | auto | reply; event and event_key
// say which automatic text it was, event_key once only. phone: the other side, as +15551234567.
// sms_batches: one bulk send, its words and who it was for. sms_templates: wording staff keep for
// texts typed by hand. sms_optouts: numbers that may not be texted (STOP, or put there by staff).
// sms_links: short private links a text carries (a payment's receipt). A prospect's viewing_at is
// the booked viewing, unix milliseconds.
await db.exec(`
  CREATE TABLE IF NOT EXISTS sms_batches (
    id SERIAL PRIMARY KEY,
    body       TEXT NOT NULL,
    audience   TEXT NOT NULL,
    label      TEXT,
    count      INTEGER NOT NULL DEFAULT 0,
    send_at    BIGINT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS sms_messages (
    id SERIAL PRIMARY KEY,
    direction  TEXT NOT NULL,
    phone      TEXT NOT NULL,
    body       TEXT NOT NULL,
    status     TEXT NOT NULL,
    test       BOOLEAN NOT NULL DEFAULT false,
    kind       TEXT NOT NULL DEFAULT 'manual',
    event      TEXT,
    event_key  TEXT UNIQUE,
    batch_id   INTEGER REFERENCES sms_batches(id) ON DELETE SET NULL,
    name       TEXT,
    tenant_id  INTEGER REFERENCES lease_tenants(id) ON DELETE SET NULL,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    prospect_id INTEGER REFERENCES lease_prospects(id) ON DELETE SET NULL,
    application_id INTEGER REFERENCES lease_applications(id) ON DELETE SET NULL,
    provider_id TEXT,
    error      TEXT,
    send_at    BIGINT,
    sent_at    BIGINT,
    delivered_at BIGINT,
    read_at    BIGINT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint
  );
  CREATE INDEX IF NOT EXISTS idx_sms_messages_phone ON sms_messages(phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_sms_messages_tenant ON sms_messages(tenant_id);
  CREATE INDEX IF NOT EXISTS idx_sms_messages_waiting ON sms_messages(status, send_at);
  CREATE INDEX IF NOT EXISTS idx_sms_messages_provider ON sms_messages(provider_id);
  CREATE TABLE IF NOT EXISTS sms_templates (
    id SERIAL PRIMARY KEY,
    name       TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS sms_optouts (
    phone      TEXT PRIMARY KEY,
    source     TEXT NOT NULL,
    note       TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  -- Texts answered by AI (server/smsAnswer.js). ai: how a text that came in went. sms_talks: who answers a number, 'ai' or
  -- 'person', since when, and why when the AI handed it to the office.
  ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS ai TEXT;
  CREATE INDEX IF NOT EXISTS sms_messages_ai_waiting ON sms_messages (id) WHERE ai IN ('wait', 'busy');
  CREATE TABLE IF NOT EXISTS sms_talks (
    phone      TEXT PRIMARY KEY,
    mode       TEXT NOT NULL,
    why        TEXT,
    note       TEXT,
    by_user    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at         BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sms_links (
    token      TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    ref_id     INTEGER NOT NULL,
    expires_at BIGINT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS viewing_at BIGINT;
`);
// The waitlist (server/waitlist.js). waitlist_at: when a prospect joined it, which is their place in
// line. texts_ok: they said yes to texts. told_*: the last time they were told a unit is open.
await db.exec(`
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS waitlist_at BIGINT;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS texts_ok BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS told_at BIGINT;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS told_unit_id INTEGER REFERENCES prop_units(id) ON DELETE SET NULL;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS told_how TEXT;
`);
// Agreeing to texts (server/textConsent.js). lease_tenants.texts_ok: the tenant said yes, in their
// portal or in writing to the office. lease_prospects.offers_ok: a yes of its own, to texts about open
// apartments and discounts; agreed: the words they ticked on the public page /interest, when and from
// where (server/interest.js). asked_*: the last message staff sent a prospect, which of
// them it was and how it went (server/prospectTexts.js).
await db.exec(`
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS texts_ok BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS offers_ok BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS agreed TEXT;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS asked_at BIGINT;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS asked_what TEXT;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS asked_how TEXT;
`);
// Who the energy (electricity and water) bill of a booked unit goes to. false: the company's
// account, the one whose number is kept on the unit. true: the tenant has opened an account
// of their own, so the unit's number is not shown while they are in it.
await db.exec('ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS tenant_energy_account BOOLEAN NOT NULL DEFAULT false');
// A tenant's social security number, asked for in place of nationality (still kept for the
// tenants who have one). housing: their rent is paid in part by a housing authority, named
// in housing_authority (Beaumont, Port Arthur, Orange, Legacy or Louisiana); for Louisiana,
// housing_detail is what staff type in about it.
await db.exec(`
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS ssn TEXT;
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS housing BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS housing_authority TEXT;
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS housing_detail TEXT;
`);

// Tenants brought in from Rent Manager's tenant list (server/tenantImport.js): old_account
// holds their account numbers there ("4240, 4241"), so a list imported twice adds no one twice;
// old_name is the name exactly as it was written there; import_batch lets one import be undone.
await db.exec(`
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS old_account TEXT;
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS old_name TEXT;
  ALTER TABLE lease_tenants ADD COLUMN IF NOT EXISTS import_batch TEXT;
`);

// Leases brought in from Rent Manager's Rent Roll (server/leaseImport.js): import_batch lets one
// import be undone, and marks a tenant who was already living there (no move-in inspection).
// billed_from: the schedule only asks for rent falling due on or after it; what came before was
// billed in Rent Manager.
await db.exec(`
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS import_batch TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS billed_from DATE;
`);

// prorate: how a lease that does not start on the 1st charges its part first month (NULL: rent is due on
// the move-in day each month; 'first': the part month at move-in, then the 1st; 'second': the part month with the 2nd).
await db.exec('ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS prorate TEXT');
// last_part: how the last month (or week) is charged when the lease ends inside it: 'full', or 'days' (only the days
// stayed). NULL: as the lease does by itself, which is by the day when it prorates and in full when it does not.
await db.exec('ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS last_part TEXT');

// What Rent Manager's General tab keeps on a lease, for leases entered by hand from it.
//   start_date stays the lease start (rent is billed from it); move_in_date is the day the tenant moved in.
//   part_month_amount: the part month's rent as typed, in place of the one worked out by the day.
//   deposit_due: the day the deposit was charged, when not the lease start (paid before moving in). NULL: the start.
//   no_*: Rent Manager's ticks. no_checks and no_twa are kept only: the app takes no checks and has no TWA.
// lease_installments.kind 'charge': a charge added by hand on a date of its own (a key deposit, a court cost).
// lease_installments.held: a charge added by hand that Rent Manager counts in the deposit held (GSL 103's pet fee).
// lease_payments.batch: the payments one amount was spread into, so the transactions list shows it once.
// lease_documents.category: Lease, Application, Notice, Move-in form or Other, as Rent Manager files its notes.
await db.exec(`
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS lease_sign_date DATE;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS move_in_date DATE;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS notice_date DATE;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS expected_move_out DATE;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS leasing_agent TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS part_month_amount NUMERIC;
  -- shown_rent: the rent a month as typed to show on the lease and the summary; shown only, never billed or counted.
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS shown_rent NUMERIC;
  -- rent_amount_2: the part of the rent HUD or an agency pays; the rest is the tenant's. rent_amount stays the whole rent, both parts together.
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS rent_amount_2 NUMERIC;
  -- rent_lines: the rent as dated lines (JSON [{label, amount, from, until, hud}]); each month bills the lines it falls in,
  -- hud ones as the HUD/Agency part. Empty: rent_amount every month, as before. rent_amount/rent_amount_2 stay the rent at the start.
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS rent_lines TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_late_fees BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_checks BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_partial_payments BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_payments BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_twa BOOLEAN NOT NULL DEFAULT false;
  -- no_emails: the tenant of this lease gets none of the automatic emails (dues reminders, late fees).
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS no_emails BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_payments ADD COLUMN IF NOT EXISTS batch TEXT;
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS deposit_due DATE;
  ALTER TABLE lease_installments ADD COLUMN IF NOT EXISTS held BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_documents ADD COLUMN IF NOT EXISTS category TEXT;
`);
// The lease contract the system made from the lease (server/leaseContract.js), as opposed to the signed copy someone adds.
await db.exec('ALTER TABLE lease_documents ADD COLUMN IF NOT EXISTS generated BOOLEAN NOT NULL DEFAULT false');
// The lease package (server/leasePackage.js): a lease's own contract terms as JSON (late fees, pets; see server/leaseTerms.js),
// and what each building's Floodplain and Flood Notice says. Staff said on 2026-12-12 every building is in a flood zone and has flooded.
await db.exec(`
  ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS contract_terms TEXT;
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS flood_zone BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS flooded_recently BOOLEAN NOT NULL DEFAULT true;
`);
// The name a building's leases are signed with for the owner, like "The Gates at Sour Lake" (staff, 2026-12-17). Empty: the owner's legal name.
await db.exec('ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS signs_as TEXT');
// The properties themselves (server/placeStore.js, 2026-12-17: five more are coming, in other cities). One property is
// one or more buildings. lease, application and texts are JSON: only what is different from the office's usual settings.
// A building that already had a property name gets its property here.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_places (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT, email TEXT, address TEXT, city TEXT, state TEXT, zip TEXT,
    lease TEXT NOT NULL DEFAULT '{}',
    application TEXT NOT NULL DEFAULT '{}',
    texts TEXT NOT NULL DEFAULT '{}',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  CREATE UNIQUE INDEX IF NOT EXISTS prop_places_name ON prop_places (lower(name));
  ALTER TABLE prop_buildings ADD COLUMN IF NOT EXISTS place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL;
  CREATE INDEX IF NOT EXISTS prop_buildings_place ON prop_buildings (place_id);
  CREATE INDEX IF NOT EXISTS prop_units_building ON prop_units (building_id);
  CREATE INDEX IF NOT EXISTS lease_bookings_tenant ON lease_bookings (tenant_id);
  CREATE INDEX IF NOT EXISTS lease_bookings_renewed ON lease_bookings (renewed_from) WHERE renewed_from IS NOT NULL;
  CREATE INDEX IF NOT EXISTS sms_messages_prospect ON sms_messages (prospect_id) WHERE prospect_id IS NOT NULL;
  ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL;
  -- whose a phone number is, by its last ten digits
  CREATE INDEX IF NOT EXISTS lease_tenants_ten ON lease_tenants (right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10));
  CREATE INDEX IF NOT EXISTS lease_prospects_ten ON lease_prospects (right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10));
  CREATE INDEX IF NOT EXISTS lease_applications_ten ON lease_applications (right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10));
  INSERT INTO prop_places (name) SELECT DISTINCT ON (lower(trim(signs_as))) trim(signs_as) FROM prop_buildings
    WHERE place_id IS NULL AND trim(coalesce(signs_as, '')) <> '' ON CONFLICT DO NOTHING;
  UPDATE prop_buildings b SET place_id = p.id FROM prop_places p WHERE b.place_id IS NULL AND lower(trim(b.signs_as)) = lower(p.name);
`);

// Bonus sheets (server/bonuses.js): one a property a month. bonus_lines: what the admin decided about a line
// the app found. kept: the sheet as it was approved.
// The calendar (server/calendar.js): its notes, and the stays from Airbnb, Vrbo and the like (server/stays.js).
await db.exec(`
  CREATE TABLE IF NOT EXISTS bonus_sheets (
    id SERIAL PRIMARY KEY,
    place_id INTEGER NOT NULL REFERENCES prop_places(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sent', 'back', 'approved', 'paid')),
    note TEXT,
    answer TEXT,
    sent_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sent_at BIGINT,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at BIGINT,
    paid_on DATE,
    kept TEXT,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint,
    UNIQUE (place_id, month)
  );
  CREATE TABLE IF NOT EXISTS bonus_lines (
    id SERIAL PRIMARY KEY,
    sheet_id INTEGER NOT NULL REFERENCES bonus_sheets(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    counted BOOLEAN,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint,
    UNIQUE (sheet_id, key)
  );
  CREATE TABLE IF NOT EXISTS calendar_notes (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    note TEXT,
    on_date DATE NOT NULL,
    until DATE,
    at_time TEXT,
    building_id INTEGER REFERENCES prop_buildings(id) ON DELETE CASCADE,
    unit_id INTEGER REFERENCES prop_units(id) ON DELETE SET NULL,
    tenant_id INTEGER REFERENCES lease_tenants(id) ON DELETE SET NULL,
    done_at BIGINT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  CREATE INDEX IF NOT EXISTS calendar_notes_on ON calendar_notes (on_date);
  ALTER TABLE calendar_notes ADD COLUMN IF NOT EXISTS place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL; -- about a whole property, not one of its buildings: building_id is empty then
  CREATE TABLE IF NOT EXISTS stay_links (
    id SERIAL PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    site TEXT NOT NULL,
    url_enc TEXT NOT NULL,
    last_run_at BIGINT,
    last_ok_at BIGINT,
    last_error TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  CREATE TABLE IF NOT EXISTS stays (
    id SERIAL PRIMARY KEY,
    link_id INTEGER REFERENCES stay_links(id) ON DELETE SET NULL,
    unit_id INTEGER REFERENCES prop_units(id) ON DELETE CASCADE, -- none: from a booking email, until somebody picks it
    place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL,
    site TEXT NOT NULL,
    uid TEXT,
    code TEXT,
    phone4 TEXT,
    guest TEXT,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    blocked BOOLEAN NOT NULL DEFAULT false,
    note TEXT,
    gone_at BIGINT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint,
    UNIQUE (link_id, uid)
  );
  CREATE INDEX IF NOT EXISTS stays_days ON stays (start_date, end_date);
  ALTER TABLE stays ADD COLUMN IF NOT EXISTS site_end DATE; -- the day the site has them leave, while end_date is a later one the office gave (server/airbnb.js staysLonger)
  ALTER TABLE stays ADD COLUMN IF NOT EXISTS site_end DATE; -- the day the site has them leave, while end_date is a later one the office gave (server/airbnb.js staysLonger)
  -- the office's Gmail (server/officeMail.js): the one for every property has no place_id
  CREATE TABLE IF NOT EXISTS office_mailboxes (
    id SERIAL PRIMARY KEY,
    place_id INTEGER REFERENCES prop_places(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    sends BOOLEAN NOT NULL DEFAULT true,
    reads BOOLEAN NOT NULL DEFAULT true,
    last_run_at BIGINT,
    last_ok_at BIGINT,
    last_error TEXT,
    found INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  CREATE UNIQUE INDEX IF NOT EXISTS office_mailboxes_place ON office_mailboxes (coalesce(place_id, 0));
  -- the units let by the night (server/airbnb.js): off_on, changed to long-term that day; share_token, its calendar's link for the sites to read
  CREATE TABLE IF NOT EXISTS airbnb_units (
    unit_id INTEGER PRIMARY KEY REFERENCES prop_units(id) ON DELETE CASCADE,
    name TEXT,
    cleaner TEXT,
    on_since DATE NOT NULL,
    off_on DATE,
    held TEXT, -- somebody has it until the office marks it back: 'guest', 'weekly', 'monthly' or 'other'
    held_who TEXT,
    held_note TEXT,
    held_on DATE,
    share_token TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  ALTER TABLE airbnb_units ADD COLUMN IF NOT EXISTS held_ok_on DATE; -- the last day somebody said it is still taken
  ALTER TABLE airbnb_units ADD COLUMN IF NOT EXISTS reads_from BIGINT NOT NULL DEFAULT (extract(epoch from now()) * 1000)::bigint; -- since when (ms) we watch whether the sites read its calendar
  -- the last time each site read a unit's own calendar (ms), and what it said it was
  CREATE TABLE IF NOT EXISTS stay_reads (
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    site TEXT NOT NULL,
    first_at BIGINT NOT NULL,
    last_at BIGINT NOT NULL,
    times INTEGER NOT NULL DEFAULT 1,
    agent TEXT,
    PRIMARY KEY (unit_id, site)
  );
  -- each time one has to be cleaned: from dirty_at (ms), until somebody says it is clean
  CREATE TABLE IF NOT EXISTS airbnb_cleanings (
    id SERIAL PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    stay_id INTEGER REFERENCES stays(id) ON DELETE SET NULL,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    due_on DATE NOT NULL,
    dirty_at BIGINT NOT NULL,
    why TEXT,
    work_order_id INTEGER,
    started_at BIGINT,
    cleaned_at BIGINT,
    cleaned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    cleaner TEXT,
    note TEXT,
    created_at BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
  );
  -- waits: not given to the cleaner yet, because nobody knows that the guest is out; from sends_at (ms) it goes by itself, or
  -- only when somebody says so (none: they were seen in it); asked_at (ms): when the office was last asked
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS waits BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS sends_at BIGINT;
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS asked_at BIGINT;
  -- waits: not given to the cleaner yet, because nobody knows that the guest is out; from sends_at (ms) it goes by itself, or
  -- only when somebody says so (none: they were seen in it); asked_at (ms): when the office was last asked
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS waits BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS sends_at BIGINT;
  ALTER TABLE airbnb_cleanings ADD COLUMN IF NOT EXISTS asked_at BIGINT;
  CREATE INDEX IF NOT EXISTS airbnb_cleanings_unit ON airbnb_cleanings (unit_id, due_on);
  CREATE INDEX IF NOT EXISTS airbnb_cleanings_order ON airbnb_cleanings (work_order_id);
  -- what a unit usually rents for a month, each property's rules for a longer lease or a credit score (JSON),
  -- and the price given to somebody (server/rentPrices.js): the last one of a prospect is theirs
  CREATE TABLE IF NOT EXISTS unit_rents (
    unit_id INTEGER PRIMARY KEY REFERENCES prop_units(id) ON DELETE CASCADE,
    rent NUMERIC NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rent_rules (
    place_id INTEGER PRIMARY KEY REFERENCES prop_places(id) ON DELETE CASCADE,
    lease TEXT NOT NULL DEFAULT '[]',
    credit TEXT NOT NULL DEFAULT '[]',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rent_offers (
    id SERIAL PRIMARY KEY,
    prospect_id INTEGER NOT NULL REFERENCES lease_prospects(id) ON DELETE CASCADE,
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    months INTEGER NOT NULL,
    usual NUMERIC,
    lease_change NUMERIC NOT NULL DEFAULT 0,
    credit_change NUMERIC NOT NULL DEFAULT 0,
    suggested NUMERIC,
    rent NUMERIC NOT NULL,
    reason TEXT,
    credit_raised BOOLEAN NOT NULL DEFAULT false, -- credit made it higher: they are owed an adverse action notice
    notice_sent_on DATE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rent_offers_prospect ON rent_offers (prospect_id, id);
  -- the tour somebody asked for on the website, until the office books it (viewing_at)
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS tour_wanted DATE;
  ALTER TABLE lease_prospects ADD COLUMN IF NOT EXISTS tour_time TEXT;
`);

// lease_bookings.reserved_on: the day its unit was reserved on a deposit, before the lease is signed (reserveUnit in
// server/leasing.js). Empty: not a reservation. It stays on the lease once it is confirmed.
await db.exec('ALTER TABLE lease_bookings ADD COLUMN IF NOT EXISTS reserved_on DATE');

// What Claude read off each tenant-list file, by a fingerprint of the file (and of the
// instructions it was read with), so the same screenshot uploaded again is not paid for twice.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_import_reads (
    hash       TEXT PRIMARY KEY,
    rows       JSONB NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
`);

// A tenant's record beyond the money: complaints made about them (noise, parking…) and
// maintenance done for them, typed in by staff. Late rent is not here: it is worked out from
// the schedule and its payments (leasingHistory.js).
//   kind: complaint | maintenance. Maintenance is a work order now (server/workOrders.js); only older notes with no lease stay as maintenance here. category: a free word for it (Noise, AC…).
//   booking_id: the booking the tenant was in that day, so the entry carries the unit.
//   resolved_on: NULL while it is open.
//   lease_tenant_log_files: what is attached to an entry (photos, the invoice), any number.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_tenant_log (
    id SERIAL PRIMARY KEY,
    tenant_id   INTEGER NOT NULL REFERENCES lease_tenants(id) ON DELETE CASCADE,
    booking_id  INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL,
    category    TEXT,
    detail      TEXT NOT NULL,
    reported_by TEXT,
    happened_on DATE NOT NULL,
    resolved_on DATE,
    resolution  TEXT,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_tenant_log ON lease_tenant_log(tenant_id, happened_on);
  CREATE TABLE IF NOT EXISTS lease_tenant_log_files (
    id SERIAL PRIMARY KEY,
    log_id      INTEGER NOT NULL REFERENCES lease_tenant_log(id) ON DELETE CASCADE,
    file_path   TEXT NOT NULL,
    file_name   TEXT,
    file_mime   TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_tenant_log_files ON lease_tenant_log_files(log_id);
`);
if (!hadSources) {
  for (const name of ['Walk-in', 'Referral', 'Existing tenant', 'Agent / broker', 'Airbnb', 'Booking.com', 'Property Finder', 'Bayut', 'Dubizzle', 'Instagram', 'Facebook', 'WhatsApp', 'Website']) {
    await db.prepare('INSERT INTO lease_sources (name) VALUES (?) ON CONFLICT DO NOTHING').run(name);
  }
}

// A unit's condition, written down each time it changes hands, and kept: the unit's history
// is every one of these, so its state a year ago can be set beside its state today.
//   kind: make_ready (the work done before it is let again) | move_in | move_out.
//   booking_id: the lease it was done for; tenant: their name as it was, kept if the lease goes.
//   items: JSON, one per area: { area, condition, note }. An inspection rates each
//     good | fair | damaged; a make-ready marks each done | pending.
//   complete: false while a make-ready still has work pending, or an inspection has areas not rated yet.
//   prop_inspection_photos: the pictures, each under the area it shows.
await db.exec(`
  CREATE TABLE IF NOT EXISTS prop_inspections (
    id SERIAL PRIMARY KEY,
    unit_id      INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    booking_id   INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL,
    inspected_on DATE NOT NULL,
    tenant       TEXT,
    notes        TEXT,
    items        TEXT NOT NULL DEFAULT '[]',
    complete     BOOLEAN NOT NULL DEFAULT true,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_prop_inspections ON prop_inspections(unit_id, inspected_on);
  CREATE TABLE IF NOT EXISTS prop_inspection_photos (
    id SERIAL PRIMARY KEY,
    inspection_id INTEGER NOT NULL REFERENCES prop_inspections(id) ON DELETE CASCADE,
    area        TEXT NOT NULL,
    file_path   TEXT NOT NULL,
    file_mime   TEXT,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_prop_inspection_photos ON prop_inspection_photos(inspection_id);
`);

// Two more kinds (2026-12-17): full, the office going through a unit somebody lives in, whenever it wants to; and
// tenant, the resident's own move-in inspection, done on their phone in the tenant portal (server/tenantInspection.js).
//   A photo can also be under a room ("Kitchen"), not only under one of its lines.
//   doc_id: its report among the lease's documents.
//   sent_at, signed_name: when the resident sent theirs, and the name they signed it with.
//   reviewed_by, reviewed_at: who in the office went through it. sent_back: what the office asked them to add.
await db.exec(`
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS doc_id INTEGER REFERENCES lease_documents(id) ON DELETE SET NULL;
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS sent_at BIGINT;
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS not_inspected BOOLEAN NOT NULL DEFAULT false; -- a move-out nobody inspected: it closes the lease, with nothing rated
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS signed_name TEXT;
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS reviewed_at BIGINT;
  ALTER TABLE prop_inspections ADD COLUMN IF NOT EXISTS sent_back TEXT;
`);

// A repair to a unit, from the day it is reported to the day it is fixed. It belongs to the
// unit; the lease and tenant are the ones the unit had that day, filled in by the server
// (workOrders.js), or none when it was empty. Nothing is charged: repairs are under the AMC.
//   status: open → assigned → in_progress → done → closed, or cancelled.
//   tenant: their name as it was, kept if the lease or the tenant goes.
//   lease_work_order_events: its history, one row per change, written and never changed.
//   lease_work_order_files: photos and files, any number.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_work_orders (
    id SERIAL PRIMARY KEY,
    unit_id       INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE RESTRICT,
    booking_id    INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    tenant_id     INTEGER REFERENCES lease_tenants(id) ON DELETE SET NULL,
    tenant        TEXT,
    category      TEXT,
    priority      TEXT NOT NULL DEFAULT 'normal',
    detail        TEXT NOT NULL,
    reported_by   TEXT,
    reported_on   DATE NOT NULL,
    status        TEXT NOT NULL DEFAULT 'open',
    assigned_to   TEXT,
    scheduled_on  DATE,
    resolution    TEXT,
    done_on       DATE,
    cancel_reason TEXT,
    created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at    BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_work_orders_unit ON lease_work_orders(unit_id, reported_on);
  CREATE INDEX IF NOT EXISTS idx_lease_work_orders_tenant ON lease_work_orders(tenant_id, reported_on);
  CREATE INDEX IF NOT EXISTS idx_lease_work_orders_booking ON lease_work_orders(booking_id);
  CREATE TABLE IF NOT EXISTS lease_work_order_events (
    id SERIAL PRIMARY KEY,
    work_order_id INTEGER NOT NULL REFERENCES lease_work_orders(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    detail     TEXT,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_work_order_events ON lease_work_order_events(work_order_id);
  CREATE TABLE IF NOT EXISTS lease_work_order_files (
    id SERIAL PRIMARY KEY,
    work_order_id INTEGER NOT NULL REFERENCES lease_work_orders(id) ON DELETE CASCADE,
    file_path   TEXT NOT NULL,
    file_name   TEXT,
    file_mime   TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_work_order_files ON lease_work_order_files(work_order_id);

  -- The Rent Manager archive: old leases kept as history only, in tables of their own that no
  -- live query reads, so they can never reach a balance, a schedule or a report (server/leaseArchive.js).
  CREATE TABLE IF NOT EXISTS lease_archive (
    id SERIAL PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE RESTRICT,
    tenant_id INTEGER REFERENCES lease_tenants(id) ON DELETE SET NULL,
    tenant_name TEXT NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    rent_amount NUMERIC,
    security_deposit NUMERIC,
    ended_how TEXT NOT NULL,
    unpaid_at_end NUMERIC,
    notes TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_archive_unit ON lease_archive(unit_id, start_date);
  CREATE INDEX IF NOT EXISTS idx_lease_archive_tenant ON lease_archive(tenant_id);
  CREATE TABLE IF NOT EXISTS lease_archive_payments (
    id SERIAL PRIMARY KEY,
    archive_id INTEGER NOT NULL REFERENCES lease_archive(id) ON DELETE CASCADE,
    received_on DATE NOT NULL,
    amount NUMERIC NOT NULL,
    method TEXT NOT NULL,
    reference TEXT,
    notes TEXT,
    file_path TEXT,
    file_name TEXT,
    file_mime TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_archive_payments ON lease_archive_payments(archive_id);
  CREATE TABLE IF NOT EXISTS lease_archive_work_orders (
    id SERIAL PRIMARY KEY,
    archive_id INTEGER NOT NULL REFERENCES lease_archive(id) ON DELETE CASCADE,
    reported_on DATE NOT NULL,
    detail TEXT NOT NULL,
    resolution TEXT,
    done_on DATE,
    cost NUMERIC,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_archive_work_orders ON lease_archive_work_orders(archive_id);
  CREATE TABLE IF NOT EXISTS lease_archive_files (
    id SERIAL PRIMARY KEY,
    archive_id INTEGER NOT NULL REFERENCES lease_archive(id) ON DELETE CASCADE,
    work_order_id INTEGER REFERENCES lease_archive_work_orders(id) ON DELETE CASCADE,
    title TEXT,
    category TEXT,
    file_path TEXT NOT NULL,
    file_name TEXT,
    file_mime TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_archive_files ON lease_archive_files(archive_id);
`);

// Checklists: the points of one job, ticked off each time it is done - see server/checklists.js.
// Their own tables rather than a flag on todos or routines: those are single things, and
// a checklist is several steps that belong together and are done as one.
//   kind: 'daily' comes back empty every morning; 'ondemand' is started when the job comes up.
//   checklist_runs: one go. day is the Dubai date for a daily go (one per day, hence the
//     unique index - NULLs do not collide, so a when-needed checklist has as many as it likes).
//   checklist_run_items: the go's own copy of the points, so editing the checklist later
//     never rewrites what was ticked before. item_id is where the copy came from.
await db.exec(`
  CREATE TABLE IF NOT EXISTS checklists (
    id SERIAL PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    kind        TEXT NOT NULL CHECK (kind IN ('daily', 'ondemand')),
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_checklists_user ON checklists(user_id, id);

  CREATE TABLE IF NOT EXISTS checklist_items (
    id SERIAL PRIMARY KEY,
    checklist_id INTEGER NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    text     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_checklist_items ON checklist_items(checklist_id, position);

  CREATE TABLE IF NOT EXISTS checklist_runs (
    id SERIAL PRIMARY KEY,
    checklist_id INTEGER NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT,
    day   TEXT,
    started_at  BIGINT DEFAULT ${NOW},
    finished_at BIGINT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_checklist_run_day ON checklist_runs(checklist_id, day);

  CREATE TABLE IF NOT EXISTS checklist_run_items (
    id SERIAL PRIMARY KEY,
    run_id  INTEGER NOT NULL REFERENCES checklist_runs(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES checklist_items(id) ON DELETE SET NULL,
    position INTEGER NOT NULL DEFAULT 0,
    text     TEXT NOT NULL,
    done_at  BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_checklist_run_items ON checklist_run_items(run_id, position);
`);

// QuickBooks Desktop, through Intuit's Web Connector (server/quickbooks.js).
//   qb_connection: one row. The Web Connector's own sign-in (its password only as a hash),
//     the ids written into the .qwc file, the on/off switch, and the company file it is
//     tied to: the first file that connects, after which any other file is refused, so a
//     test copy and the real books can never be mixed up.
//   qb_sessions: one Web Connector run, by its ticket.
//   qb_queue: what is waiting to go to QuickBooks, one request each, oldest first.
//     A long list comes back in pages: the row stays 'waiting' with the iterator to continue.
//   qb_lists: QuickBooks' own lists (accounts, classes, vendors, customers, items) as last
//     read, so the app shows the same names; a full read drops what QuickBooks no longer has.
//   qb_log: every step of every run, for the master's screen.
await db.exec(`
  CREATE TABLE IF NOT EXISTS qb_connection (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT false,
    company_file TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS qb_sessions (
    ticket TEXT PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    company_file TEXT,
    handled INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    closed_at TIMESTAMPTZ
  );

  CREATE TABLE IF NOT EXISTS qb_queue (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    what TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'done', 'failed')),
    iterator_id TEXT,
    ticket TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at TIMESTAMPTZ,
    done_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS idx_qb_queue_status ON qb_queue(status, id);

  CREATE TABLE IF NOT EXISTS qb_lists (
    kind TEXT NOT NULL,
    list_id TEXT NOT NULL,
    name TEXT NOT NULL,
    full_name TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    type TEXT,
    read_by INTEGER,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, list_id)
  );

  CREATE TABLE IF NOT EXISTS qb_log (
    id BIGSERIAL PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ticket TEXT,
    event TEXT NOT NULL,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_qb_log_at ON qb_log(at DESC);

  -- A look at how the books are kept: a sample of recent transactions of one type, as
  -- QuickBooks returned it, read only. Used to match the app's entries to the bookkeeper's.
  ALTER TABLE qb_queue ADD COLUMN IF NOT EXISTS since DATE;
  CREATE TABLE IF NOT EXISTS qb_looks (
    id SERIAL PRIMARY KEY,
    queue_id INTEGER,
    what TEXT NOT NULL,
    xml TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- A 'sync' row is one of the app's entries kept in step with QuickBooks (what = its key, e.g.
  -- 'deposit:2026-10-21', 'expense:7'). stage is what was sent for it (vendor, add, mod, del),
  -- sent_hash what the entry looked like when it was sent.
  ALTER TABLE qb_queue ADD COLUMN IF NOT EXISTS stage TEXT;
  -- made_here: a vendor the app made in QuickBooks, so a move to another company file makes it again there.
  ALTER TABLE qb_lists ADD COLUMN IF NOT EXISTS made_here BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE qb_queue ADD COLUMN IF NOT EXISTS sent_hash TEXT;
`);

// What the app has put into QuickBooks, and how to send it there (server/qbSync.js).
//   qb_settings: the master's choices: the day sending starts from, the bank account money
//     goes into, the income account for each kind of charge, where security deposits sit.
//     Values are QuickBooks ListIDs (or a date).
//   qb_sync: one row per entry the app made in QuickBooks, by the same key as its queue row:
//     the QuickBooks transaction it became, its EditSequence (needed to change it), and the
//     fingerprint of what was sent, so a change in the app is noticed and sent again.
// Expenses are recorded in the app (Accounts) and sent as checks or credit card charges:
//   expenses / expense_lines: one payment out, split over expense accounts as QuickBooks splits it.
//     The vendor and accounts are QuickBooks' own (ListIDs from qb_lists); a vendor typed new is
//     created in QuickBooks first.
//   expense_repeats: a bill paid every month (insurance, a loan, a utility), made into an expense
//     on its day each month, from first_month on.
await db.exec(`
  CREATE TABLE IF NOT EXISTS qb_settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS qb_sync (
    key TEXT PRIMARY KEY,
    txn_type TEXT NOT NULL,
    txn_id TEXT NOT NULL,
    edit_seq TEXT,
    hash TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS expense_repeats (
    id SERIAL PRIMARY KEY,
    vendor_name TEXT NOT NULL,
    vendor_list_id TEXT,
    pay_from TEXT NOT NULL,
    ref_no TEXT,
    account_list_id TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    memo TEXT,
    day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 28),
    first_month TEXT NOT NULL,
    last_month TEXT,
    building_id INTEGER REFERENCES prop_buildings(id) ON DELETE SET NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    paid_on DATE NOT NULL,
    vendor_name TEXT NOT NULL,
    vendor_list_id TEXT,
    pay_from TEXT NOT NULL,
    ref_no TEXT,
    memo TEXT,
    building_id INTEGER REFERENCES prop_buildings(id) ON DELETE SET NULL,
    unit_id INTEGER REFERENCES prop_units(id) ON DELETE SET NULL,
    work_order_id INTEGER REFERENCES lease_work_orders(id) ON DELETE SET NULL,
    repeat_id INTEGER REFERENCES expense_repeats(id) ON DELETE SET NULL,
    file_path TEXT,
    file_name TEXT,
    file_mime TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (repeat_id, paid_on)
  );
  CREATE INDEX IF NOT EXISTS idx_expenses_paid ON expenses(paid_on DESC);

  CREATE TABLE IF NOT EXISTS expense_lines (
    id SERIAL PRIMARY KEY,
    expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    account_list_id TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    memo TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_expense_lines ON expense_lines(expense_id);
  -- An expense saved before its price is known has no lines yet: the accounts chosen for it wait here (JSON).
  ALTER TABLE expenses ADD COLUMN IF NOT EXISTS later_lines TEXT;
  -- Paid for a whole property, not for one of its buildings: building_id is empty then.
  ALTER TABLE expenses ADD COLUMN IF NOT EXISTS place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL;
  ALTER TABLE expense_repeats ADD COLUMN IF NOT EXISTS place_id INTEGER REFERENCES prop_places(id) ON DELETE SET NULL;
`);

// Rent collected online through Zego, brought in from Zego's payments report (server/zego.js).
//   zego_payouts: one deposit Zego made into the bank (the report's "#1468 · date · total" line).
//     It goes to QuickBooks as one Deposit, as it shows on the bank statement.
//   zego_transactions: one tenant's payment inside a payout, by Zego's own Trans #, so a report
//     uploaded twice records nothing twice. booking_id is the lease it went to and batch the
//     lease payments it became; both empty while it is on no lease.
//   zego_names: a name as Zego writes it that is not the tenant's name here, tied to the tenant
//     once by a person, so the next report matches it by itself.
await db.exec(`
  CREATE TABLE IF NOT EXISTS zego_payouts (
    id SERIAL PRIMARY KEY,
    bank TEXT,
    paid_on DATE NOT NULL,
    total NUMERIC(14,2) NOT NULL,
    file_name TEXT,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );

  CREATE TABLE IF NOT EXISTS zego_transactions (
    trans_no TEXT PRIMARY KEY,
    payout_id INTEGER NOT NULL REFERENCES zego_payouts(id) ON DELETE CASCADE,
    resident TEXT NOT NULL,
    property TEXT,
    unit TEXT,
    init_date DATE NOT NULL,
    pay_type TEXT,
    amount NUMERIC(14,2) NOT NULL,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    batch TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_zego_transactions_payout ON zego_transactions(payout_id);
  CREATE INDEX IF NOT EXISTS idx_zego_transactions_batch ON zego_transactions(batch);

  CREATE TABLE IF NOT EXISTS zego_names (
    name_key TEXT PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES lease_tenants(id) ON DELETE CASCADE
  );
`);

// The Gmail Zego's reports are emailed to, connected for that alone (server/zegoMail.js): one row.
// password_enc is a Google app password, encrypted (server/secrets.js). last_ok_at is the last run
// that could read the mailbox (the next looks back from there); last_result what the last run did.
await db.exec(`
  CREATE TABLE IF NOT EXISTS zego_mailbox (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    email TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    sender TEXT NOT NULL DEFAULT 'zego',
    auto BOOLEAN NOT NULL DEFAULT true,
    last_run_at TIMESTAMPTZ,
    last_ok_at TIMESTAMPTZ,
    last_result JSONB,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
`);

// The tenant portal (server/portal.js): tenants sign in to their own account, apart from staff.
//   portal_accounts: one per tenant. Staff invite them; the invite link (invite_hash, its SHA-256)
//     lets them choose a password, and then they sign in with their email. status: invited | active | disabled.
//     texts_ok is no longer read: whether they agreed to texts is kept on the tenant (server/textConsent.js).
//   portal_sessions: a signed-in tenant's browser, by the SHA-256 of its cookie, like staff sessions.
//   portal_announcements: a notice from the office, to every tenant, a building's, or one lease's.
//   portal_requests: what a tenant asks the office (a question, a renewal, their notice to vacate),
//     with portal_request_messages the conversation about it, tenant and office in turn.
//   portal_insurance: the renters insurance a tenant says they hold, with the policy if they attach it.
//   lease_documents.tenant_visible: the tenant sees it in their portal (the signed lease, a notice).
//   lease_work_orders.from_portal: the tenant raised it themselves from the portal.
await db.exec(`
  CREATE TABLE IF NOT EXISTS portal_accounts (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL UNIQUE REFERENCES lease_tenants(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    password_hash TEXT,
    status TEXT NOT NULL DEFAULT 'invited',
    invite_hash TEXT,
    invite_expires BIGINT,
    texts_ok BOOLEAN NOT NULL DEFAULT true,
    last_login_at BIGINT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE portal_accounts ADD COLUMN IF NOT EXISTS look TEXT; -- the colours they picked (look.js)
  ALTER TABLE portal_accounts ADD COLUMN IF NOT EXISTS app_at BIGINT; -- when they last opened it from their home screen (tenantApp.js)
  CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_accounts_email ON portal_accounts(lower(email));
  CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_accounts_invite ON portal_accounts(invite_hash);
  ALTER TABLE portal_accounts ALTER COLUMN email DROP NOT NULL; -- none for a tenant who signs in with their phone number
  CREATE TABLE IF NOT EXISTS portal_codes ( -- the six digits texted to a tenant who signs in with their phone number (portalPhone.js)
    phone TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    sent_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS portal_signups ( -- somebody who made an account with an email and a password, until it is known to be them (portalSignup.js)
    id SERIAL PRIMARY KEY,
    key_hash TEXT NOT NULL UNIQUE, -- the browser it was made on
    name TEXT NOT NULL, unit_no TEXT NOT NULL, place TEXT, building_ids INTEGER[], phone TEXT NOT NULL, email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting', -- waiting | yes | no
    tenant_id INTEGER REFERENCES lease_tenants(id) ON DELETE CASCADE, -- whose phone or email the code went to; then who the office said they are
    code_hash TEXT, code_expires BIGINT, code_sent BIGINT, tries INTEGER NOT NULL DEFAULT 0,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL, decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS portal_signups_email ON portal_signups (email);
  CREATE TABLE IF NOT EXISTS portal_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS portal_devices ( -- where a tenant turned notifications on (tenantApp.js)
    id SERIAL PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device TEXT,
    created_at BIGINT DEFAULT ${NOW},
    last_used_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_portal_devices_account ON portal_devices(account_id);
  CREATE TABLE IF NOT EXISTS portal_announcements (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    building_id INTEGER REFERENCES prop_buildings(id) ON DELETE CASCADE,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE CASCADE,
    until DATE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS portal_requests (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES lease_tenants(id) ON DELETE CASCADE,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    move_out_date DATE,
    status TEXT NOT NULL DEFAULT 'open',
    staff_unread BOOLEAN NOT NULL DEFAULT true,
    tenant_unread BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_portal_requests_tenant ON portal_requests(tenant_id);
  CREATE TABLE IF NOT EXISTS portal_request_messages (
    id SERIAL PRIMARY KEY,
    request_id INTEGER NOT NULL REFERENCES portal_requests(id) ON DELETE CASCADE,
    from_tenant BOOLEAN NOT NULL,
    body TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_portal_request_messages ON portal_request_messages(request_id);
  CREATE TABLE IF NOT EXISTS portal_insurance (
    tenant_id INTEGER PRIMARY KEY REFERENCES lease_tenants(id) ON DELETE CASCADE,
    provider TEXT,
    policy_no TEXT,
    liability NUMERIC,
    expires_on DATE,
    file_path TEXT,
    file_name TEXT,
    file_mime TEXT,
    updated_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE lease_documents ADD COLUMN IF NOT EXISTS tenant_visible BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS from_portal BOOLEAN NOT NULL DEFAULT false;
  -- Given to a maintenance account (users.job): when they took it, and when they said they were on the way, in
  -- how many minutes (unix seconds, as created_at). assigned_to keeps their name, as it keeps a vendor's.
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS accepted_at BIGINT;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS coming_at BIGINT;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS coming_minutes INTEGER;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS rung_at BIGINT; -- the last time the maintenance person's phone rang for it, until they accept
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS rings INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_lease_work_orders_crew ON lease_work_orders(assigned_user_id) WHERE assigned_user_id IS NOT NULL;
  -- a material a job needs: asked for by the maintenance person, ordered and handed over by the office (server/workOrders.js)
  CREATE TABLE IF NOT EXISTS lease_work_order_materials (
    id SERIAL PRIMARY KEY,
    work_order_id INTEGER NOT NULL REFERENCES lease_work_orders(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    qty         INTEGER NOT NULL DEFAULT 1,
    model_no    TEXT, -- the number on the part
    note        TEXT,
    file_path   TEXT, -- a photo of it
    file_name   TEXT,
    file_mime   TEXT,
    status      TEXT NOT NULL DEFAULT 'asked', -- asked, ordered, ready, no, cancelled
    answer      TEXT,
    asked_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  BIGINT DEFAULT ${NOW},
    answered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    answered_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_lease_work_order_materials ON lease_work_order_materials(work_order_id);
  -- a notice to every tenant of some buildings: what "every tenant" is for somebody limited to them
  ALTER TABLE portal_announcements ADD COLUMN IF NOT EXISTS building_ids INTEGER[];
  ALTER TABLE calendar_notes ADD COLUMN IF NOT EXISTS kind TEXT; -- a date of its own kind: pest, hud, court, writ or inspect (DATES in calendar.js); none: a note
  ALTER TABLE calendar_notes ADD COLUMN IF NOT EXISTS color TEXT; -- as #38bdf8, the one they picked for the note; none: the usual blue
  ALTER TABLE calendar_notes ADD COLUMN IF NOT EXISTS look TEXT; -- 'full' (the whole bar in its color) or 'day' (the whole day); none: a light bar
  ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT; -- the language they read the app in: en, es, ur or fa (look.js); none: whatever the device says
  ALTER TABLE portal_accounts ADD COLUMN IF NOT EXISTS lang TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS calendar_look TEXT; -- the colours they picked for the calendar (look.js)
  -- a work order on no unit but a place of the property (its office, the laundry room): area is what it is called, in that building
  ALTER TABLE lease_work_orders ALTER COLUMN unit_id DROP NOT NULL;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS building_id INTEGER REFERENCES prop_buildings(id) ON DELETE RESTRICT;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS area TEXT;
  ALTER TABLE lease_work_order_files ADD COLUMN IF NOT EXISTS moment TEXT; -- a photo from 'before' or 'after' the work
  -- a unit between two tenants (server/makeReady.js): the pre-clean, the repairs, the final clean. One open at a time for a unit.
  CREATE TABLE IF NOT EXISTS unit_turns (
    id SERIAL PRIMARY KEY,
    unit_id INTEGER NOT NULL REFERENCES prop_units(id) ON DELETE CASCADE,
    booking_id INTEGER REFERENCES lease_bookings(id) ON DELETE SET NULL, -- the lease that ended
    inspection_id INTEGER REFERENCES prop_inspections(id) ON DELETE SET NULL, -- its move-out inspection
    pre BOOLEAN NOT NULL DEFAULT true, -- whether it is cleaned before the repairs
    final BOOLEAN NOT NULL DEFAULT true, -- and after them
    repairs TEXT, -- what maintenance has to fix, kept here until the pre-clean is done and it is sent to them
    started_at BIGINT, -- the office sent the cleaner; none: it waits for the office
    started_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    pre_at BIGINT, -- when each cleaning was sent
    final_at BIGINT,
    ready_at BIGINT,
    ready_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    make_ready_id INTEGER REFERENCES prop_inspections(id) ON DELETE SET NULL, -- what it wrote in the unit's history
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS unit_turns_open ON unit_turns (unit_id) WHERE ready_at IS NULL;
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS turn_id INTEGER REFERENCES unit_turns(id) ON DELETE SET NULL;
  -- an agent's answer somebody reported (server/replyReports.js), kept with its words
  CREATE TABLE IF NOT EXISTS reply_reports (
    id SERIAL PRIMARY KEY,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    note TEXT,
    reply TEXT NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  ALTER TABLE lease_work_orders ADD COLUMN IF NOT EXISTS turn_step TEXT; -- 'pre', 'repair' or 'final'
  CREATE INDEX IF NOT EXISTS idx_lease_work_orders_turn ON lease_work_orders (turn_id) WHERE turn_id IS NOT NULL;
`);
