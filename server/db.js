import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { DATA_DIR, DATABASE_URL, EMBED_MODEL } from './config.js';

mkdirSync(DATA_DIR, { recursive: true }); // uploads and the embedding model still live on disk

if (!DATABASE_URL) throw new Error('DATABASE_URL is not set (postgres://user:pass@host:5432/dbname)');

// node-postgres hands back bigint and numeric as strings to avoid precision loss.
// Every such column here is a row id or a unix timestamp, both well inside Number.
pg.types.setTypeParser(20, (v) => parseInt(v, 10)); // int8
pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10, idle_in_transaction_session_timeout: 10000 });
pool.on('error', (e) => console.error('[db] idle client error:', e.message));

// Inside tx() every query must run on that transaction's own connection, not a
// fresh one from the pool, or it would not be part of the transaction at all.
const inTx = new AsyncLocalStorage();
const run = (text, params) => (inTx.getStore() || pool).query(text, params);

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

// Dimensions of EMBED_MODEL (config.js), the local embedding model in ai.js.
// A model of another size means changing this as well as re-embedding everything.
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
    model TEXT DEFAULT 'auto',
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
  -- 384 dims = EMBED_MODEL, and embed() normalises, so cosine is the right metric.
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
  -- One file's pieces (reading it, re-filing it, deleting it) without going through everyone's (2026-11-03).
  CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id);
  -- Backups (2026-11-03): when the master last downloaded each kind, for the weekly reminder.
  CREATE TABLE IF NOT EXISTS backup_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    database_at BIGINT,
    files_at BIGINT,
    reminded_at BIGINT,
    started_at BIGINT NOT NULL DEFAULT ${NOW}
  );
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

// Which model made each vector. A question is embedded with today's model, and measured
// against a vector from another one the distance means nothing - it would rank at random
// rather than fail. So a vector from any other model is cleared here, and search falls
// back to keywords for that row until scripts/backfill-embeddings.js has rebuilt it.
await db.exec(`
  ALTER TABLE chunks   ADD COLUMN IF NOT EXISTS embed_model TEXT;
  ALTER TABLE memories ADD COLUMN IF NOT EXISTS embed_model TEXT;
  UPDATE chunks   SET embedding = NULL WHERE embedding IS NOT NULL AND embed_model IS DISTINCT FROM '${EMBED_MODEL}';
  UPDATE memories SET embedding = NULL WHERE embedding IS NOT NULL AND embed_model IS DISTINCT FROM '${EMBED_MODEL}';
`);

// cut_short: the reply ran out of web searches or steps before it finished, so the app
// shows a Continue button under it (still there after a reload).
await db.exec(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS cut_short BOOLEAN NOT NULL DEFAULT false;`);

// A memory that a newer one corrected is kept, not deleted, so "what was the rent before?"
// still has an answer. replaced_by points at the newer version; chats read only memories
// with no replaced_at, and the history tool walks the chain.
await db.exec(`
  ALTER TABLE memories ADD COLUMN IF NOT EXISTS replaced_at BIGINT;
  ALTER TABLE memories ADD COLUMN IF NOT EXISTS replaced_by INTEGER REFERENCES memories(id) ON DELETE SET NULL;
  -- pinned: a key fact (who someone is, which side they are on) read into every chat, not only when recalled
  ALTER TABLE memories ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS idx_mem_replaced_by ON memories(replaced_by);
`);

// "Please check" (memoryReview.js): memories Reem thinks are wrong or out of date, for the
// person to keep, fix or remove. resolution: 'keep' | 'fix' | 'remove'; a kept one is not flagged again.
await db.exec(`
  CREATE TABLE IF NOT EXISTS memory_reviews (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW},
    resolved_at BIGINT,
    resolution TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_memory_reviews_user ON memory_reviews(user_id, resolved_at);
`);

// Columns added for the master/assignment model. ADD COLUMN IF NOT EXISTS is safe to
// re-run, so this block is idempotent and runs on every boot like the rest of the schema.
// users.role deliberately has no CHECK constraint: more roles may follow, and a
// constraint here would need a migration to change. The values are 'master' and 'user'.
await db.exec(`
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS role       TEXT    NOT NULL DEFAULT 'user';
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS disabled   BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  -- Someone from outside the company (access.js, isExternal): their own things only.
  ALTER TABLE users     ADD COLUMN IF NOT EXISTS external   BOOLEAN NOT NULL DEFAULT false;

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

// A private agent belongs to the people it is ticked for and to nobody else. It is never
// lent out as a 'knowledge' shelf, and the master's own chats never route to it unless
// they name it - so a personal agent stays out of the team's day-to-day work.
await db.exec(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS private BOOLEAN NOT NULL DEFAULT false;`);
// The agent every chat about a case goes to (router.js), e.g. Soutex Case Attorney. One per owner.
await db.exec(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS handles_cases BOOLEAN NOT NULL DEFAULT false;`);
// An agent bound to one case (router.js): every chat about that case goes to it, and it answers
// nothing else. case_key is case_number in the form that matches across spellings (caseMatch.js).
await db.exec(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS case_number TEXT;
  ALTER TABLE agents ADD COLUMN IF NOT EXISTS case_key TEXT;`);
// The talking face (client TalkingFace.jsx) the master picked for an agent: its headwear or hair,
// and a skin tone 0 (light) to 3 (dark). NULL leaves the face Reem picks from the agent's id.
await db.exec(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS face_style TEXT;
  ALTER TABLE agents ADD COLUMN IF NOT EXISTS face_skin INTEGER;`);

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

  -- A file too big to ride on an email, sent instead as a download link in it (draftFiles.js).
  -- The row is made when the email goes, so the link works from the moment it arrives, and
  -- goes (with the file) when it runs out. The token is the whole of the access: anyone the
  -- email reaches can download, nobody else can guess it.
  CREATE TABLE IF NOT EXISTS draft_links (
    token        TEXT PRIMARY KEY,
    user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
    draft_id     INTEGER,
    filename     TEXT NOT NULL,
    content_type TEXT,
    path         TEXT NOT NULL,
    size         BIGINT,
    downloads    INTEGER NOT NULL DEFAULT 0,
    expires_at   BIGINT NOT NULL,
    created_at   BIGINT DEFAULT ${NOW}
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

// "Send later": the moment (epoch seconds) an approved email may go. The outbox leaves an
// approved draft alone until then. On a draft still waiting it is only Reem's suggestion
// ("send it tomorrow at 9"), shown on the card; nothing is booked until the person taps.
await db.exec(`ALTER TABLE email_drafts ADD COLUMN IF NOT EXISTS send_at BIGINT`);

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

// A Reem reply, carried into a team chat by the person who asked for it.
//
// Its own table on purpose. What lands in the chat is an ordinary dm_message and stays
// one - it replies, deletes and reads like every other message. This row is only the
// label saying where the words came from, so nobody mistakes Reem for the sender.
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

// saifsys jobs that run once a day (server/saifsys.js). One row per job per Dubai day,
// written the moment the job claims the day, so a restart or a second tick never makes a
// second reminder. Its own small table so the next saifsys job just uses a new job name.
//   found: how many rows saifsys returned — kept so "did it run, and what did it see" has an answer.
await db.exec(`
  CREATE TABLE IF NOT EXISTS saifsys_runs (
    job TEXT NOT NULL,
    day DATE NOT NULL,
    found INTEGER NOT NULL DEFAULT 0,
    ran_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (job, day)
  );
`);

// Which saifsys modules each person may use (server/saifsys/index.js). The master has
// them all and is never listed here. When the table first appears, everyone who is not
// a master gets ARS — before modules, every user could look up checkouts, and nobody
// should lose that just because the list got split.
{
  const fresh = !(await db.prepare(`SELECT to_regclass('saifsys_access') AS t`).get()).t;
  await db.exec(`
    CREATE TABLE IF NOT EXISTS saifsys_access (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      module TEXT NOT NULL,
      PRIMARY KEY (user_id, module)
    );
  `);
  if (fresh) await db.exec(`INSERT INTO saifsys_access (user_id, module)
    SELECT id, 'ars' FROM users WHERE role IS DISTINCT FROM 'master' ON CONFLICT DO NOTHING`);
}

// Things Reem may DO in saifsys, per person (server/saifsys/booking.js). Separate from
// saifsys_access, which is only what they may look at. The master may do all of it and
// is never listed. One row per person per action; today the only action is
// 'ars_create_booking'.
await db.exec(`
  CREATE TABLE IF NOT EXISTS saifsys_action_access (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    PRIMARY KEY (user_id, action)
  );
`);

// An ARS booking Reem has got ready in chat, waiting for the person to tap Create.
//   status: pending (the card is showing), creating (Create was tapped; the lock that
//     stops a double tap making two bookings), created, cancelled, failed.
//   input: what goes to saifsys, with unit and guest already resolved to ids.
//   quote: saifsys's price for it, which is what the card shows and what saifsys must
//     still charge when Create is tapped (expected_total), or nothing is made.
//   result: saifsys's answer once created — the booking number above all.
await db.exec(`
  CREATE TABLE IF NOT EXISTS ars_booking_requests (
    id SERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'creating', 'created', 'cancelled', 'failed')),
    input  JSONB NOT NULL,
    quote  JSONB NOT NULL,
    result JSONB,
    error  TEXT,
    note   TEXT,
    created_at BIGINT DEFAULT ${NOW},
    decided_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_ars_booking_requests_conv ON ars_booking_requests(conversation_id);
`);

// Meetings (server/meetings.js): a recording, turned into who-said-what by OpenAI's speech
// model and then summarised by Claude. Four tables of their own; nothing else reads them.
//   voice_profiles: a short sample of one person's voice, kept as a data URL because that is
//     exactly the form the speech API takes it in, and it is small (8 seconds, ~70 KB).
//   meetings.speakers: the voice_profile ids picked for this meeting (JSON), at most four —
//     the speech API names up to four known voices per request.
//   meeting_parts: the recording arrives in ten-minute pieces as it is made, so a phone that
//     dies at 1h50 still leaves 1h50. offset_s is where the piece starts in the meeting.
//   meeting_lines: what was said. speaker NULL means a voice nobody taught Reem.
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

// Live Translator (server/translate.js): two people, two languages, one phone. A
// conversation is fixed to its pair of languages; each turn keeps what was said and what
// it was turned into. side is who spoke: 'a' spoke lang_a, 'b' spoke lang_b. error is set
// when the words were heard but could not be translated, so the turn can be tried again.
// No audio is kept.
await db.exec(`
  CREATE TABLE IF NOT EXISTS translations (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title  TEXT NOT NULL DEFAULT '',
    lang_a TEXT NOT NULL,
    lang_b TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_translations_user ON translations(user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS translation_turns (
    id SERIAL PRIMARY KEY,
    translation_id INTEGER NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
    side TEXT NOT NULL,
    original   TEXT NOT NULL,
    translated TEXT NOT NULL DEFAULT '',
    error TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_translation_turns ON translation_turns(translation_id, id);
`);

// A reminder one person sends to others — the tables behind server/teamReminders.js.
//
// Apart from todos on purpose: a todo is one person's own list, this is a message with a
// sender, several people on the end of it, and each of them ticking it off on their own.
//   status: pending until the sender taps Send on the card in chat (Reem only ever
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

// Since 2026-10-14 a sent reminder lands as a to-do on each person's own list, so what
// they have to do is in one place and not split between the list and the first screen.
//   todos.team_reminder_id: set on a to-do someone else gave them. Who it is from, and the
//     photos, are read through it. One per person per reminder, so it is only made once.
//   team_reminder_people.todo_id: that person's to-do. The tick lives on the to-do; the
//     old done column is only read for a row that has no to-do.
await db.exec(`
  ALTER TABLE todos ADD COLUMN IF NOT EXISTS team_reminder_id INTEGER REFERENCES team_reminders(id) ON DELETE SET NULL;
  ALTER TABLE team_reminder_people ADD COLUMN IF NOT EXISTS todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_team ON todos(team_reminder_id, user_id) WHERE team_reminder_id IS NOT NULL;
`);

// Reminders Reem thinks someone might want — the tables behind server/suggestions.js.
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

// Your usual questions (server/usualQuestions.js): the buttons on the main screen, written
// once a day from what this person has asked Reem lately. One row per person.
await db.exec(`
  CREATE TABLE IF NOT EXISTS usual_questions (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    questions TEXT NOT NULL DEFAULT '[]',
    made_on TEXT NOT NULL,
    made_at BIGINT DEFAULT ${NOW}
  );
`);

// Tenant care — one shared inbox tenants write to (server/tenantCare.js). When a new email
// does not say which building and unit it is about, Reem writes a reply asking, and the
// people looking after the inbox tap Send. Its own tables, not imap_accounts: that mailbox
// belongs to one person, this one to a team.
//   tenant_inbox: at most one row (id = 1). last_uid is the newest email already looked
//     at; a new connection starts from the top of the inbox, so old mail is never asked about.
//     uid_validity: when the mail server renumbers the inbox, last_uid starts again.
//   tenant_inbox_members: who sees the replies and may send them (the master always may).
//   tenant_asks: one row per email that needs asking. ref = "<uid_validity>:<uid>", unique,
//     so looking at the same email twice cannot ask twice. missing: building, unit or both.
await db.exec(`
  CREATE TABLE IF NOT EXISTS tenant_inbox (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    email TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 993,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    smtp_host TEXT NOT NULL,
    smtp_port INTEGER NOT NULL,
    smtp_secure BOOLEAN NOT NULL DEFAULT true,
    last_uid BIGINT,
    uid_validity BIGINT,
    checked_at BIGINT,
    error TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS tenant_inbox_members (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS tenant_asks (
    id SERIAL PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    message_id TEXT,
    refs TEXT,
    from_addr TEXT NOT NULL,
    from_name TEXT,
    subject TEXT,
    preview TEXT,
    received_at BIGINT,
    missing TEXT NOT NULL CHECK (missing IN ('building', 'unit', 'both')),
    reply TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
    error TEXT,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_tenant_asks_open ON tenant_asks(id DESC) WHERE status IN ('pending', 'failed');
  CREATE INDEX IF NOT EXISTS idx_tenant_asks_from ON tenant_asks(from_addr, created_at DESC);

  -- The app was renamed from Jarvis to Reem (2026-10-01). The general assistant every
  -- account started with keeps its chats; only its name and the name in its persona change.
  UPDATE agents SET name = 'Reem', persona = replace(persona, 'You are Jarvis', 'You are Reem')
   WHERE name = 'Jarvis';

  -- Auto became the default model (2026-10-19). Agents still on the old default move to it;
  -- ones the master set to something else keep it. Runs once: the column default changes too.
  DO $$ BEGIN
    IF (SELECT column_default FROM information_schema.columns
         WHERE table_name = 'agents' AND column_name = 'model') = '''claude-sonnet-5''::text' THEN
      UPDATE agents SET model = 'auto' WHERE model = 'claude-sonnet-5';
      ALTER TABLE agents ALTER COLUMN model SET DEFAULT 'auto';
    END IF;
  END $$;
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

// A change to someone's responsibilities that Reem got ready from the master's chat,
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

// Which saifsys HR employee a Reem account is - see server/hrLinks.js.
//
// By employee code, not email: some staff have no email, and emails change in HR while
// the code (E00012) is set once when the employee is created and never edited.
// One row per person and each code at most once, so two accounts can never be the same
// employee. hr_name is the name HR gave when it was linked, for showing without a lookup.
await db.exec(`
  CREATE TABLE IF NOT EXISTS hr_links (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    employee_code TEXT NOT NULL UNIQUE,
    hr_name   TEXT,
    linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    linked_at BIGINT DEFAULT ${NOW}
  );
`);

// Whose files a person may read besides their own: "Rona can see Said's files". Set by
// the master per person - see server/fileAccess.js. Its own table, not a flag on users or
// documents: it is a pair of people, and a file being shared with everyone is a different
// thing (documents.shared). Reading only; changing a file stays with its owner.
await db.exec(`
  CREATE TABLE IF NOT EXISTS file_access (
    viewer_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    granted_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (viewer_id, owner_id),
    CHECK (viewer_id <> owner_id)
  );
`);

// Buildings: who runs each building - see server/buildings.js. Its own tables: this is
// the company's structure, not HR's manager field and not a responsibility.
//   buildings: one row per saifsys building (site_id = re_buildings.id), under saifsys's
//     own name, with its administrator and who handles its renewals when that is not
//     the administrator. Nothing is typed: the rows are copied from saifsys. watched_at:
//     when the job watcher first looked, so the first look records what is there
//     without buzzing.
//   building_jobs_seen: each staff job as the watcher last saw it, so a buzz goes out
//     once when something changes and never again for the same thing.
await db.exec(`
  CREATE TABLE IF NOT EXISTS buildings (
    id SERIAL PRIMARY KEY,
    site_id     INTEGER NOT NULL,
    name        TEXT NOT NULL,
    admin_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    renewals_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    watched_at BIGINT,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_buildings_admin ON buildings(admin_id);

  CREATE TABLE IF NOT EXISTS building_jobs_seen (
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    job_id      INTEGER NOT NULL,
    status      TEXT NOT NULL,
    late            BOOLEAN NOT NULL DEFAULT false,
    needs_materials BOOLEAN NOT NULL DEFAULT false,
    problems        BOOLEAN NOT NULL DEFAULT false,
    last_message_id INTEGER NOT NULL DEFAULT 0,
    seen_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (building_id, job_id)
  );
`);

// Inventory: the things kept in each unit and area of a building - see server/inventory.js.
// Its own tables, hung off buildings so the same people keep it who run the building.
//   inventory_areas: the places of a building that are not a unit (lobby, store room).
//   inventory_items: one thing in one place. unit is the saifsys unit number as text;
//     an item is in a unit or in an area, never both. photo is a path on disk.
//   inventory_log: every change, with who made it. item_id is not a foreign key, so
//     what happened to an item is still there after the item is removed.
await db.exec(`
  CREATE TABLE IF NOT EXISTS inventory_areas (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );

  CREATE TABLE IF NOT EXISTS inventory_items (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    unit    TEXT,
    area_id INTEGER REFERENCES inventory_areas(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    counted_in TEXT,
    quantity   NUMERIC NOT NULL DEFAULT 1,
    condition  TEXT NOT NULL DEFAULT 'good' CHECK (condition IN ('good', 'damaged', 'missing')),
    notes TEXT,
    photo TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW},
    CHECK ((unit IS NULL) <> (area_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_items_building ON inventory_items(building_id);

  CREATE TABLE IF NOT EXISTS inventory_log (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
    item_id   INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    place     TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    what TEXT NOT NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_log_item ON inventory_log(item_id, id);
`);

// What was taken out for a saifsys job - see takeItem in server/inventory.js. Kept on the
// log line itself (job_id set = this line is a take), so an item's history and a job's
// list of materials are the same record and cannot disagree.
await db.exec(`
  ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS job_id     INTEGER;
  ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS taken      NUMERIC;
  ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS counted_in TEXT;
  ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS note       TEXT;
  CREATE INDEX IF NOT EXISTS idx_inventory_log_job ON inventory_log(job_id) WHERE job_id IS NOT NULL;
`);

// Inventory is kept per real saifsys building (site_id = re_buildings.id), not per entry
// on the Buildings screen - see the top of server/inventory.js. The old building_id stays
// on rows written before this and is no longer read or written; its foreign key and its
// NOT NULL go, so regrouping or deleting an entry there cannot take a real building's
// inventory with it.
//
// Rows from before are moved once (site_id IS NULL marks them): a unit item of an entry
// covering several buildings carried "Name · unit" and goes to that building with the
// plain unit; everything else goes to the entry's building, the first by name when it
// covered several. An entry with nothing ticked had no real building: its rows stay
// unmoved and unseen. building_sites is where an entry's buildings were kept; it is gone
// once the Buildings screen itself is one row per saifsys building (below), and with it
// there is nothing left to move.
const FIRST_SITE = (alias) => `(SELECT s.site_id FROM building_sites s WHERE s.building_id = ${alias}.building_id ORDER BY lower(s.name), s.site_id LIMIT 1)`;
await db.exec(`
  ALTER TABLE inventory_areas     ADD COLUMN IF NOT EXISTS site_id INTEGER;
  ALTER TABLE inventory_items     ADD COLUMN IF NOT EXISTS site_id INTEGER;
  ALTER TABLE inventory_log       ADD COLUMN IF NOT EXISTS site_id INTEGER;

  ALTER TABLE inventory_areas DROP CONSTRAINT IF EXISTS inventory_areas_building_id_fkey;
  ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS inventory_items_building_id_fkey;
  ALTER TABLE inventory_log   DROP CONSTRAINT IF EXISTS inventory_log_building_id_fkey;
  ALTER TABLE inventory_areas ALTER COLUMN building_id DROP NOT NULL;
  ALTER TABLE inventory_items ALTER COLUMN building_id DROP NOT NULL;
  ALTER TABLE inventory_log   ALTER COLUMN building_id DROP NOT NULL;

  DO $move$ BEGIN IF to_regclass('building_sites') IS NOT NULL THEN
  UPDATE inventory_areas a SET site_id = ${FIRST_SITE('a')} WHERE a.site_id IS NULL AND a.building_id IS NOT NULL;
  UPDATE inventory_items i SET site_id = s.site_id, unit = substr(i.unit, length(s.name) + 4)
    FROM building_sites s
    WHERE i.site_id IS NULL AND i.unit IS NOT NULL AND s.building_id = i.building_id
      AND left(i.unit, length(s.name) + 3) = s.name || ' · '
      AND (SELECT count(*) FROM building_sites c WHERE c.building_id = i.building_id) > 1;
  UPDATE inventory_items i SET site_id = a.site_id FROM inventory_areas a WHERE i.site_id IS NULL AND i.area_id = a.id;
  UPDATE inventory_items i SET site_id = ${FIRST_SITE('i')} WHERE i.site_id IS NULL AND i.building_id IS NOT NULL;
  UPDATE inventory_log l SET site_id = i.site_id FROM inventory_items i WHERE l.site_id IS NULL AND l.item_id = i.id;
  UPDATE inventory_log l SET site_id = ${FIRST_SITE('l')} WHERE l.site_id IS NULL AND l.building_id IS NOT NULL;
  END IF; END $move$;

  -- Two entries that both covered one building may each have had a "Store room": the
  -- later one keeps its items and gets its number in the name, so the index below holds.
  UPDATE inventory_areas a SET name = a.name || ' (' || a.id || ')'
    WHERE a.site_id IS NOT NULL AND EXISTS (SELECT 1 FROM inventory_areas o
      WHERE o.site_id = a.site_id AND lower(o.name) = lower(a.name) AND o.id < a.id);
  DROP INDEX IF EXISTS idx_inventory_areas_name;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_areas_site_name ON inventory_areas(site_id, lower(name)) WHERE site_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_inventory_items_site ON inventory_items(site_id);
`);

// The Buildings screen is the saifsys buildings themselves: no name of the office's own
// over one or several of them, and no cleaners and technicians from HR.
//
// Entries from before are moved once (building_sites still being there marks it). Each
// entry becomes its first saifsys building, by name, and takes that building's name; any
// other building it covered gets a row of its own with the same administrator and
// renewals. Where two entries covered one building the earlier entry keeps it. An entry
// with nothing ticked had no real building and goes. After the inventory's own move
// above, which reads building_sites.
await db.exec(`
  ALTER TABLE buildings ADD COLUMN IF NOT EXISTS site_id INTEGER;
  DO $sites$ BEGIN IF to_regclass('building_sites') IS NOT NULL THEN
  UPDATE buildings b SET site_id = f.site_id, name = f.name FROM (
      SELECT DISTINCT ON (site_id) building_id, site_id, name FROM (
        SELECT DISTINCT ON (building_id) building_id, site_id, name FROM building_sites ORDER BY building_id, lower(name), site_id
      ) first_of ORDER BY site_id, building_id
    ) f WHERE b.id = f.building_id AND b.site_id IS NULL;
  INSERT INTO buildings (site_id, name, admin_id, renewals_id)
    SELECT DISTINCT ON (s.site_id) s.site_id, s.name, b.admin_id, b.renewals_id
    FROM building_sites s JOIN buildings b ON b.id = s.building_id
    WHERE NOT EXISTS (SELECT 1 FROM buildings x WHERE x.site_id = s.site_id)
    ORDER BY s.site_id, b.id;
  DELETE FROM buildings WHERE site_id IS NULL;
  DROP TABLE building_sites;
  DROP TABLE IF EXISTS building_staff;
  END IF; END $sites$;
  ALTER TABLE buildings ALTER COLUMN site_id SET NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_buildings_site ON buildings(site_id);
`);

// Inventory items got ready from chat, waiting for Add or Cancel on their card - see
// "adding from chat" in server/inventory.js. lines is every item in every place, as it
// will be added; added is how many went in.
await db.exec(`
  CREATE TABLE IF NOT EXISTS inventory_proposals (
    id SERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    building_id     INTEGER REFERENCES buildings(id) ON DELETE SET NULL,
    lines JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'added', 'cancelled')),
    added INTEGER,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_proposals_chat ON inventory_proposals(user_id, conversation_id, id);
  ALTER TABLE inventory_proposals ADD COLUMN IF NOT EXISTS site_id INTEGER;
`);

// Recurring payments: money that should come in every month from something in a building
// (a shop's rent, the washing machine in Ayla) - see server/recurringPayments.js.
//   recurring_buildings: the module's own buildings, typed by the accountants. Nothing to
//     do with the Buildings screen, the inventory or the saifsys building list.
//   recurring_payments: the entry, made once, in one of those buildings. day is the day of
//     the month its line is created.
//   recurring_payment_dues: one month's line of one entry, pending until marked paid.
//     amount is the entry's amount on the day the line was made, so a later change to the
//     entry never rewrites a month already asked for. One line per entry per month, by
//     the unique index, so the creator can run as often as it likes.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_buildings (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_buildings_name ON recurring_buildings(lower(name));

  CREATE TABLE IF NOT EXISTS recurring_payments (
    id SERIAL PRIMARY KEY,
    building_id INTEGER NOT NULL REFERENCES recurring_buildings(id),
    unit  TEXT,
    title TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    day    INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
    auto_create BOOLEAN NOT NULL DEFAULT true,
    first_month TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    notes TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );

  -- Entries made while a building was a saifsys building (site_id, site_name): each name
  -- becomes a building of the module's own, once, and the old columns go.
  ALTER TABLE recurring_payments ADD COLUMN IF NOT EXISTS building_id INTEGER REFERENCES recurring_buildings(id);
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'recurring_payments' AND column_name = 'site_name') THEN
      INSERT INTO recurring_buildings (name)
        SELECT min(site_name) FROM recurring_payments GROUP BY lower(site_name)
        ON CONFLICT DO NOTHING;
      UPDATE recurring_payments p SET building_id = b.id FROM recurring_buildings b
        WHERE p.building_id IS NULL AND lower(b.name) = lower(p.site_name);
      ALTER TABLE recurring_payments ALTER COLUMN building_id SET NOT NULL;
      DROP INDEX IF EXISTS idx_recurring_payments_site;
      ALTER TABLE recurring_payments DROP COLUMN site_id, DROP COLUMN site_name;
    END IF;
  END $$;
  CREATE INDEX IF NOT EXISTS idx_recurring_payments_building ON recurring_payments(building_id);

  CREATE TABLE IF NOT EXISTS recurring_payment_dues (
    id SERIAL PRIMARY KEY,
    payment_id INTEGER NOT NULL REFERENCES recurring_payments(id) ON DELETE CASCADE,
    month    TEXT NOT NULL,
    due_date TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
    paid_at BIGINT,
    paid_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_payment_dues_month ON recurring_payment_dues(payment_id, month);
  CREATE INDEX IF NOT EXISTS idx_recurring_payment_dues_by_month ON recurring_payment_dues(month);
`);

// Recurring payments, where the money is: the module's own accounts ("Cash to Mr Tauqeer",
// "Bank"), a free list typed by the accountants and used nowhere else.
//   recurring_accounts: the list.
//   recurring_payment_dues.account_id: the account a paid line's money went into;
//     paid_on is the day it was received (picked, so it can be an earlier day than the
//     one it was written down on, which is paid_at);
//     attachment is the file kept with it (a receipt), a path under data/recurring.
//   recurring_transfers: money handed from one account to another, with its own file.
// An account holds what was paid into it, plus what was transferred in, less what was
// transferred out. Nothing is stored for that; it is added up when asked.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_accounts (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_accounts_name ON recurring_accounts(lower(name));

  ALTER TABLE recurring_payment_dues ADD COLUMN IF NOT EXISTS account_id INTEGER REFERENCES recurring_accounts(id);
  ALTER TABLE recurring_payment_dues ADD COLUMN IF NOT EXISTS attachment TEXT;
  ALTER TABLE recurring_payment_dues ADD COLUMN IF NOT EXISTS paid_on TEXT;
  UPDATE recurring_payment_dues SET paid_on = to_char(to_timestamp(paid_at + 4 * 3600) AT TIME ZONE 'UTC', 'YYYY-MM-DD')
    WHERE status = 'paid' AND paid_on IS NULL AND paid_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_recurring_payment_dues_account ON recurring_payment_dues(account_id);

  CREATE TABLE IF NOT EXISTS recurring_transfers (
    id SERIAL PRIMARY KEY,
    from_account_id INTEGER NOT NULL REFERENCES recurring_accounts(id),
    to_account_id   INTEGER NOT NULL REFERENCES recurring_accounts(id),
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    date TEXT NOT NULL,
    notes TEXT,
    attachment TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    CHECK (from_account_id <> to_account_id)
  );
  CREATE INDEX IF NOT EXISTS idx_recurring_transfers_from ON recurring_transfers(from_account_id);
  CREATE INDEX IF NOT EXISTS idx_recurring_transfers_to ON recurring_transfers(to_account_id);
`);

// Recurring payments, paid in parts: a line's money can come in more than once.
//   recurring_payment_receipts: each time money came in for a line - how much, the account
//     it went into, the day it was received, and its own file. A line is paid once its
//     receipts add up to its amount; till then it is pending, partly paid when any came in.
//     The line's own paid_on, paid_by, paid_at and account_id are the last receipt's, kept
//     in step by server/recurringPayments.js; an account holds its receipts, not its lines.
// A line paid before parts existed becomes one receipt of its whole amount, once, and its
// file moves with it. account_id is empty only on those, from before accounts were there.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_payment_receipts (
    id SERIAL PRIMARY KEY,
    due_id INTEGER NOT NULL REFERENCES recurring_payment_dues(id) ON DELETE CASCADE,
    account_id INTEGER REFERENCES recurring_accounts(id),
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    paid_on TEXT NOT NULL,
    attachment TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_recurring_payment_receipts_due ON recurring_payment_receipts(due_id);
  CREATE INDEX IF NOT EXISTS idx_recurring_payment_receipts_account ON recurring_payment_receipts(account_id);

  INSERT INTO recurring_payment_receipts (due_id, account_id, amount, paid_on, attachment, created_by, created_at)
    SELECT d.id, d.account_id, d.amount,
      COALESCE(d.paid_on, to_char(to_timestamp(COALESCE(d.paid_at, d.created_at) + 4 * 3600) AT TIME ZONE 'UTC', 'YYYY-MM-DD')),
      d.attachment, d.paid_by, COALESCE(d.paid_at, d.created_at)
    FROM recurring_payment_dues d
    WHERE d.status = 'paid' AND NOT EXISTS (SELECT 1 FROM recurring_payment_receipts r WHERE r.due_id = d.id);
  UPDATE recurring_payment_dues d SET attachment = NULL
    WHERE d.attachment IS NOT NULL AND EXISTS (SELECT 1 FROM recurring_payment_receipts r WHERE r.due_id = d.id AND r.attachment = d.attachment);
`);

// Recurring payments, more files for a receipt: a receipt keeps its own attachment, and any
// number of further files here (a cheque's two sides, a slip and a photo).
//   recurring_payment_receipt_files: one row per further file, a path under data/recurring.
// The rows go with their receipt; the files on disk are removed by server/recurringPayments.js.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_payment_receipt_files (
    id SERIAL PRIMARY KEY,
    receipt_id INTEGER NOT NULL REFERENCES recurring_payment_receipts(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_recurring_payment_receipt_files_receipt ON recurring_payment_receipt_files(receipt_id);
`);

// Recurring payments, what the money is for: the module's own income heads ("Shop",
// "DEWA", "Washing Machine"), one list for every building, typed by the accountants.
//   recurring_heads: the list.
//   recurring_payments.head_id: the head an entry comes under. Empty on entries made
//     before the list was there, until somebody picks one.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_heads (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_heads_name ON recurring_heads(lower(name));

  ALTER TABLE recurring_payments ADD COLUMN IF NOT EXISTS head_id INTEGER REFERENCES recurring_heads(id);
  CREATE INDEX IF NOT EXISTS idx_recurring_payments_head ON recurring_payments(head_id);
`);

// Recurring payments, a line put in by mistake: deleted by hand. It stays as a marker, so the
// hourly creator does not make that month again; "Create now" for that month brings it back.
//   recurring_payment_dues.deleted_at / deleted_by: when and by whom; empty on a live line.
await db.exec(`
  ALTER TABLE recurring_payment_dues ADD COLUMN IF NOT EXISTS deleted_at BIGINT;
  ALTER TABLE recurring_payment_dues ADD COLUMN IF NOT EXISTS deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
`);

// Recurring payments, the activity list: one line each time somebody adds, changes or deletes
// an entry, a payment, a receipt, a transfer or a file. Written by server/recurringPayments.js
// and only ever read after that - a deleted entry or receipt is gone from its own table, and
// this is what is left to say it was there.
//   recurring_activity: who (the name is kept too, so it outlives the person's account) did
//     what (action) and when. title, building, unit, month and amount are copied here as they
//     were at that moment, because the row they describe may be deleted later. ref_kind and
//     ref_id say which row it was. old: filled in from what was already kept, on the day the
//     list was first made (see below), not written when it happened.
await db.exec(`
  CREATE TABLE IF NOT EXISTS recurring_activity (
    id SERIAL PRIMARY KEY,
    at BIGINT NOT NULL DEFAULT ${NOW},
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT,
    action TEXT NOT NULL,
    ref_kind TEXT,
    ref_id INTEGER,
    title TEXT,
    building TEXT,
    unit TEXT,
    month TEXT,
    amount DOUBLE PRECISION,
    detail TEXT,
    old BOOLEAN NOT NULL DEFAULT false
  );
  CREATE INDEX IF NOT EXISTS idx_recurring_activity_at ON recurring_activity(at);
`);
// The list starts with what was already known: who added each entry, receipt and transfer
// that is still there, and which payments were deleted. Only while the list is empty, in one
// statement, so it happens once. Edits, and deletions of entries, receipts and transfers from
// before this day, were never kept anywhere and cannot be shown.
await db.exec(`
  INSERT INTO recurring_activity (at, user_id, user_name, action, ref_kind, ref_id, title, building, unit, month, amount, detail, old)
  SELECT x.* FROM (
    SELECT p.created_at AS at, p.created_by, u.name, 'entry_added' AS action, 'entry' AS ref_kind, p.id, p.title, b.name AS building, p.unit,
        NULL::text AS month, p.amount::float8 AS amount, NULL::text AS detail, true AS old
      FROM recurring_payments p JOIN recurring_buildings b ON b.id = p.building_id LEFT JOIN users u ON u.id = p.created_by
    UNION ALL
    SELECT r.created_at, r.created_by, u.name, 'money_received', 'receipt', r.id, p.title, b.name, p.unit, d.month, r.amount::float8,
        'Into ' || COALESCE(a.name, 'an account') || ' on ' || r.paid_on, true
      FROM recurring_payment_receipts r JOIN recurring_payment_dues d ON d.id = r.due_id JOIN recurring_payments p ON p.id = d.payment_id
      JOIN recurring_buildings b ON b.id = p.building_id LEFT JOIN recurring_accounts a ON a.id = r.account_id LEFT JOIN users u ON u.id = r.created_by
    UNION ALL
    SELECT t.created_at, t.created_by, u.name, 'transfer_added', 'transfer', t.id, f.name || ' → ' || o.name, NULL, NULL, NULL, t.amount::float8,
        'Dated ' || t.date || COALESCE(' · ' || t.notes, ''), true
      FROM recurring_transfers t JOIN recurring_accounts f ON f.id = t.from_account_id JOIN recurring_accounts o ON o.id = t.to_account_id
      LEFT JOIN users u ON u.id = t.created_by
    UNION ALL
    SELECT d.deleted_at, d.deleted_by, u.name, 'payment_deleted', 'payment', d.id, p.title, b.name, p.unit, d.month, d.amount::float8,
        'Deleted, or moved to another month', true
      FROM recurring_payment_dues d JOIN recurring_payments p ON p.id = d.payment_id JOIN recurring_buildings b ON b.id = p.building_id
      LEFT JOIN users u ON u.id = d.deleted_by WHERE d.deleted_at IS NOT NULL
  ) x
  WHERE x.at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM recurring_activity)
  ORDER BY x.at;
`);

// Reem's own modules (server/modules.js): a screen a person gets only once the master
// ticks it on their People profile. The master has them all and is never listed here.
await db.exec(`
  CREATE TABLE IF NOT EXISTS module_access (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module TEXT NOT NULL,
    PRIMARY KEY (user_id, module)
  );
  -- A screen that became a module, and has been given once to everyone who was here then.
  CREATE TABLE IF NOT EXISTS module_rollouts (
    module TEXT PRIMARY KEY,
    done_at BIGINT DEFAULT ${NOW}
  );
  -- A module the master has said every new person starts with (People → Modules).
  CREATE TABLE IF NOT EXISTS module_defaults (
    module TEXT PRIMARY KEY,
    set_at BIGINT DEFAULT ${NOW}
  );
`);

// Tenant notices (server/notices.js): what a watchman saw at a unit, with photos, emailed
// to that unit's tenant from the Tenant care inbox.
//   tenant_notices: one row per report. building and unit are saifsys's own spellings,
//     kept as text because saifsys is only ever read. to_addrs is who it was emailed to.
//     status: sending, sent, failed (the mail server said no; error says why), or
//     no_email when saifsys has no tenant email for the unit.
//   tenant_notice_photos: its pictures, files under data/notices.
await db.exec(`
  CREATE TABLE IF NOT EXISTS tenant_notices (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    building TEXT NOT NULL,
    unit TEXT NOT NULL,
    description TEXT NOT NULL,
    to_addrs TEXT,
    status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'no_email')),
    error TEXT,
    sent_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_tenant_notices_user ON tenant_notices(user_id, id DESC);
  CREATE TABLE IF NOT EXISTS tenant_notice_photos (
    id SERIAL PRIMARY KEY,
    notice_id INTEGER NOT NULL REFERENCES tenant_notices(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    path TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tenant_notice_photos ON tenant_notice_photos(notice_id);
`);

// A notice can also be got ready in a chat (server/notices.js, noticeKit): it waits there as
// a draft on a card until Send is tapped, or is cancelled. Neither is on the Tenant notices list.
await db.exec(`
  ALTER TABLE tenant_notices ADD COLUMN IF NOT EXISTS conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;
  ALTER TABLE tenant_notices DROP CONSTRAINT IF EXISTS tenant_notices_status_check;
  ALTER TABLE tenant_notices ADD CONSTRAINT tenant_notices_status_check
    CHECK (status IN ('draft', 'cancelled', 'sending', 'sent', 'failed', 'no_email'));
  CREATE INDEX IF NOT EXISTS idx_tenant_notices_chat ON tenant_notices(user_id, conversation_id, id);
`);

// Sales & purchase was taken out on 2026-10-14, before anything was recorded in it: its two
// tables were empty and are dropped.
await db.exec(`DROP TABLE IF EXISTS trade_entry_files, trade_entries;`);

// Pictures (server/pictures.js): an infographic drawn for a chat message that opened with
// /explain, /breakdown or /explore. The file is under data/pictures; the reply's message
// carries the picture's id in its files.
await db.exec(`
  CREATE TABLE IF NOT EXISTS pictures (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    tag TEXT NOT NULL,
    topic TEXT NOT NULL,
    title TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_pictures_user ON pictures(user_id, id DESC);
`);

// Mail routing (server/mailRouting.js): the shared inbox everyone writes to, and who each
// email is passed on to. Master only.
//   mail_front: at most one row (id = 1), the shared mailbox. last_uid/uid_validity follow its
//     inbox and sent_uid/sent_validity its Sent folder, each starting from the moment it is
//     connected so old mail is never passed on. rules: the master's own words for who gets
//     what; missing: the names in them Reem could not find among the staff (JSON). auto: off, Reem only writes down who it would pass each email to; on, it does.
//   mail_people: who emails can go to, found by Reem in the master's rules (in_rules) from the
//     staff in Reem. A password is optional: given, Reem also reads that mailbox's Sent
//     folder, so the log shows what they send. Someone dropped from the rules keeps their row
//     while it holds a password, so what they send is still logged.
//   mail_log: one row per email. kind 'in' is an email to the shared inbox and where it went;
//     'out' is an email someone sent. ref = "<mailbox>:<folder>:<uid_validity>:<uid>", unique,
//     so reading the same email twice logs it once. status for 'in': would (auto off),
//     forwarded, failed, none (the rules say nobody); for 'out': sent (from a person's own
//     mailbox) or direct (from the shared mailbox, not by Reem: someone used it themselves).
await db.exec(`
  CREATE TABLE IF NOT EXISTS mail_front (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    email TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 993,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    smtp_host TEXT NOT NULL,
    smtp_port INTEGER NOT NULL,
    smtp_secure BOOLEAN NOT NULL DEFAULT true,
    last_uid BIGINT,
    uid_validity BIGINT,
    sent_uid BIGINT,
    sent_validity BIGINT,
    checked_at BIGINT,
    error TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS mail_route_rules (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    rules TEXT NOT NULL DEFAULT '',
    auto BOOLEAN NOT NULL DEFAULT false,
    missing TEXT NOT NULL DEFAULT '[]',
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS mail_people (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    in_rules BOOLEAN NOT NULL DEFAULT true,
    host TEXT,
    port INTEGER DEFAULT 993,
    username TEXT,
    password_enc TEXT,
    smtp_host TEXT,
    smtp_port INTEGER,
    smtp_secure BOOLEAN DEFAULT true,
    sent_uid BIGINT,
    sent_validity BIGINT,
    checked_at BIGINT,
    error TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS mail_log (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('in', 'out')),
    ref TEXT NOT NULL UNIQUE,
    mailbox TEXT NOT NULL,
    uid BIGINT,
    uid_validity BIGINT,
    message_id TEXT,
    from_addr TEXT,
    from_name TEXT,
    to_addrs TEXT,
    subject TEXT,
    preview TEXT,
    at BIGINT,
    reason TEXT,
    route_to TEXT,
    status TEXT NOT NULL CHECK (status IN ('would', 'forwarded', 'failed', 'none', 'sent', 'direct')),
    forward_id TEXT,
    error TEXT,
    forwarded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_mail_log_at ON mail_log(at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_mail_log_forward ON mail_log(forward_id) WHERE forward_id IS NOT NULL;
  ALTER TABLE mail_people ADD COLUMN IF NOT EXISTS in_rules BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE mail_route_rules ADD COLUMN IF NOT EXISTS missing TEXT NOT NULL DEFAULT '[]';
  -- Replies from staff go out from the shared mailbox (see server/mailRouting.js): reply_addr
  -- is where the email's own sender wants answers; 'replied' is a staff reply Reem sent on.
  ALTER TABLE mail_log ADD COLUMN IF NOT EXISTS reply_addr TEXT;
  ALTER TABLE mail_log DROP CONSTRAINT IF EXISTS mail_log_status_check;
  ALTER TABLE mail_log ADD CONSTRAINT mail_log_status_check CHECK (status IN ('would', 'forwarded', 'failed', 'none', 'sent', 'direct', 'replied'));
  -- answers: for a 'replied' row, the email it answers, so the Shared inbox page can show who
  -- has replied to what. forwarded_by on a 'replied' row is who pressed Send in Reem.
  ALTER TABLE mail_log ADD COLUMN IF NOT EXISTS answers INTEGER;
  CREATE INDEX IF NOT EXISTS idx_mail_log_answers ON mail_log(answers) WHERE answers IS NOT NULL;
`);

// The automatic Lease renewals (Reem emailing tenants) was taken out on 2026-10-15; its
// tables go with it. It was never switched on, so they hold nothing.
await db.exec(`
  DROP TABLE IF EXISTS renewal_files, renewal_messages, renewal_cases, renewal_settings;
`);

// Lease renewals (server/leaseRenewals.js): a person renews a lease with its tenant by email
// from Reem, step by step, on saifsys's own renewal workflow (workflow_id).
//   lease_renewal_settings: one row. payee is who the cheques are made out to; actor_id is
//     who last saved them (saifsys records the steps as its Tenant care user); reminders: Reem chases a silent
//     tenant by itself. auto is for later: the steps Reem takes alone, e.g. {"rent": "dld_api"}.
//     advisors: the master's agents (ids) who advise on each renewal.
//   lease_renewals: one per lease and end date. lease is saifsys's row when it started;
//     status where it is; waiting what it needs from a person now (null: nothing). rent_source
//     is where the rent on offer came from: {"kind": "manual" | "rera_index" | "dld_api", ...}.
//     quote is saifsys's cheques for the rent on offer; received and papers what the tenant
//     sent back and Reem's check of it.
//   lease_renewal_events: the timeline. kind 'out' / 'in' is an email (an outgoing one keeps
//     its exact bytes, so a retry sends the same Message-ID; an incoming one is 'new' until
//     Reem has read it); 'step' a step a person took; 'papers' Reem's check of the papers;
//     'advice' one advisor's view (body) and the reply it suggests (data.reply), never sent by itself;
//     'team' an email a person sent to a colleague (accounts, legal) from their own mailbox, its
//     sending tracked on the email_drafts row in data.draftId; 'note' a note a person wrote on
//     the timeline for the team (body), never sent to the tenant.
//   lease_renewal_files: what came with the emails, both ways (letters, agreements, cheques).
await db.exec(`
  CREATE TABLE IF NOT EXISTS lease_renewal_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    payee TEXT,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reminders BOOLEAN NOT NULL DEFAULT true,
    auto JSONB NOT NULL DEFAULT '{}',
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS lease_renewals (
    id SERIAL PRIMARY KEY,
    lease_id INTEGER NOT NULL,
    end_date TEXT NOT NULL,
    lease JSONB NOT NULL,
    workflow_id INTEGER,
    status TEXT NOT NULL CHECK (status IN ('offer_sent', 'negotiating', 'agreed', 'papers_ok', 'converted', 'not_renewing', 'closed')),
    waiting TEXT CHECK (waiting IN ('reply', 'papers', 'no_answer', 'error')),
    offer NUMERIC,
    cheques INTEGER,
    rent_source JSONB,
    agreed NUMERIC,
    tenant_offer NUMERIC,
    quote JSONB,
    received JSONB NOT NULL DEFAULT '{}',
    papers JSONB,
    dispute TEXT,
    reminders INTEGER NOT NULL DEFAULT 0,
    last_out_at BIGINT,
    last_in_at BIGINT,
    error TEXT,
    started_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW},
    UNIQUE (lease_id, end_date)
  );
  CREATE INDEX IF NOT EXISTS idx_lease_renewals_status ON lease_renewals(status);
  CREATE TABLE IF NOT EXISTS lease_renewal_events (
    id SERIAL PRIMARY KEY,
    renewal_id INTEGER NOT NULL REFERENCES lease_renewals(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('out', 'in', 'step', 'papers', 'advice')),
    title TEXT NOT NULL,
    body TEXT,
    subject TEXT,
    message_id TEXT,
    ref TEXT,
    raw BYTEA,
    status TEXT CHECK (status IN ('sent', 'failed', 'new', 'read', 'error')),
    error TEXT,
    reading JSONB,
    data JSONB,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_renewal_events ON lease_renewal_events(renewal_id, id);
  CREATE INDEX IF NOT EXISTS idx_lease_renewal_events_mid ON lease_renewal_events(message_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_renewal_events_ref ON lease_renewal_events(ref) WHERE ref IS NOT NULL;
  -- Sending tries (2026-11-03): an email that keeps failing is tried less and less often, then left.
  ALTER TABLE lease_renewal_events ADD COLUMN IF NOT EXISTS tries INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE lease_renewal_events ADD COLUMN IF NOT EXISTS tried_at BIGINT;
  -- Advisors (2026-10-15): the master's picks, and their views on the timeline.
  ALTER TABLE lease_renewal_settings ADD COLUMN IF NOT EXISTS advisors JSONB NOT NULL DEFAULT '[]';
  ALTER TABLE lease_renewal_events DROP CONSTRAINT IF EXISTS lease_renewal_events_kind_check;
  ALTER TABLE lease_renewal_events ADD CONSTRAINT lease_renewal_events_kind_check CHECK (kind IN ('out', 'in', 'step', 'papers', 'advice', 'team', 'note'));
  -- The chat beside a renewal (2026-11-13): one saved conversation per person per renewal, which
  -- knows the lease, the renewal and its emails. It is an ordinary chat, in their list too.
  CREATE TABLE IF NOT EXISTS lease_renewal_chats (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    renewal_id INTEGER NOT NULL REFERENCES lease_renewals(id) ON DELETE CASCADE,
    conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, renewal_id)
  );
  CREATE TABLE IF NOT EXISTS lease_renewal_files (
    id SERIAL PRIMARY KEY,
    renewal_id INTEGER NOT NULL REFERENCES lease_renewals(id) ON DELETE CASCADE,
    event_id INTEGER REFERENCES lease_renewal_events(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lease_renewal_files ON lease_renewal_files(renewal_id);
  -- Automatic renewals (2026-10-23): a person checks the RERA index once (rera_pct, the
  -- increase it allows) and Reem does the rest when auto is on. A renewal started more than
  -- 120 days before the end is 'scheduled': plan holds the offer's words and fees until then.
  ALTER TABLE lease_renewals ADD COLUMN IF NOT EXISTS rera_pct NUMERIC;
  ALTER TABLE lease_renewals ADD COLUMN IF NOT EXISTS auto BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE lease_renewals ADD COLUMN IF NOT EXISTS plan JSONB;
  -- A renewal the staff ran in saifsys that Reem took over (2026-11-17): portal_seen is the
  -- last line of saifsys's log Reem has read, so what the tenant does in the tenant portal
  -- after it comes in like an email. Null for every other renewal: those are email only.
  ALTER TABLE lease_renewals ADD COLUMN IF NOT EXISTS portal_seen INTEGER;
  -- When the Tenant care inbox was looked through for the tenant's past emails (2026-12-23):
  -- every renewal does it once, the first time it is opened.
  ALTER TABLE lease_renewals ADD COLUMN IF NOT EXISTS past_at BIGINT;
  ALTER TABLE lease_renewals DROP CONSTRAINT IF EXISTS lease_renewals_status_check;
  ALTER TABLE lease_renewals ADD CONSTRAINT lease_renewals_status_check
    CHECK (status IN ('draft', 'scheduled', 'offer_sent', 'negotiating', 'agreed', 'papers_ok', 'converted', 'not_renewing', 'closed', 'notice'));
  -- 'notice' (2026-11-28): Legal told the tenant by email from legal@ that the lease is not
  -- renewed (server/leaseRenewals.js, "notice of non-renewal"). Reem sends nothing on it by itself.
  -- 'draft' (2026-11-20): a first offer a person saved to finish later. plan holds its words and
  -- what was typed (rent, fees); nothing went to the tenant or saifsys, and Reem never sends it.
  -- paused: the master stops Reem on every renewal at once; each waits for staff.
  ALTER TABLE lease_renewal_settings ADD COLUMN IF NOT EXISTS paused BOOLEAN NOT NULL DEFAULT false;
  -- bcc: addresses copied silently (Bcc) on every renewal email to a tenant, e.g. accounts.
  ALTER TABLE lease_renewal_settings ADD COLUMN IF NOT EXISTS bcc JSONB NOT NULL DEFAULT '["accounts@ainalreempro.com"]';
  -- The rule book: the master's own pricing rules for renewals (fees by unit type, as ranges), one
  -- free-text box on the Lease renewals page, a reference for the team (no AI reads it).
  ALTER TABLE lease_renewal_settings ADD COLUMN IF NOT EXISTS rule_book TEXT;
  -- Leases the renewals people were told need the RERA check, so each is told once.
  CREATE TABLE IF NOT EXISTS lease_renewal_nudges (
    lease_id INTEGER NOT NULL,
    end_date TEXT NOT NULL,
    at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (lease_id, end_date)
  );
  -- Reminders to a tenant who disputes the renewal and has gone quiet (2026-11-14). Reem never
  -- emails a disputing tenant by itself: after 25 days of silence since our last email it gets a
  -- reminder ready ('ready') and a person taps Send ('sent'). One the tenant's reply or another
  -- email of ours made pointless is 'cancelled'. n: 1 or 2, counted since the tenant last wrote.
  CREATE TABLE IF NOT EXISTS lease_renewal_dispute_reminders (
    id SERIAL PRIMARY KEY,
    renewal_id INTEGER NOT NULL REFERENCES lease_renewals(id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'sent', 'cancelled')),
    event_id INTEGER REFERENCES lease_renewal_events(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL,
    sent_at BIGINT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_renewal_dispute_ready ON lease_renewal_dispute_reminders(renewal_id) WHERE status = 'ready';
  -- A reply being written to a tenant, kept as it is typed (2026-11-20), so closing the window
  -- does not lose it: reopened, it is there again, on any device. Gone once a reply is sent.
  CREATE TABLE IF NOT EXISTS lease_renewal_drafts (
    renewal_id INTEGER PRIMARY KEY REFERENCES lease_renewals(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT NOT NULL
  );
  -- On hold (2026-11-28): staff stop a lease's renewal from starting, with the reason, so later
  -- everyone knows why. Kept by lease and end date, so a lease can be held before any renewal
  -- exists. While held nothing goes to the tenant: no Start, no scheduled offer, no RERA nudge.
  -- Released holds stay (released_at set), so the reason is never lost.
  CREATE TABLE IF NOT EXISTS lease_renewal_holds (
    id SERIAL PRIMARY KEY,
    lease_id INTEGER NOT NULL,
    end_date TEXT NOT NULL,
    reason TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL,
    released_at BIGINT,
    released_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_lease_renewal_holds_on ON lease_renewal_holds(lease_id, end_date) WHERE released_at IS NULL;
  -- "RERA index checked" (2026-11-30): a person looked the unit up on the DLD Rental Index and
  -- marked the % it allows, before starting, so nobody wonders later whether it was checked.
  -- One per lease and end date; checking again replaces it with the new % and time.
  CREATE TABLE IF NOT EXISTS lease_renewal_rera_checks (
    lease_id INTEGER NOT NULL,
    end_date TEXT NOT NULL,
    pct NUMERIC NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    checked_at BIGINT NOT NULL,
    PRIMARY KEY (lease_id, end_date)
  );
  -- Urgent (2026-12-26): staff flag a lease so it stands out and sits under its own Urgent tab
  -- on the renewals page. Only a mark for people: Reem sends nothing because of it. Kept by
  -- lease and end date, so a lease can be flagged before any renewal exists; unmarking deletes it.
  CREATE TABLE IF NOT EXISTS lease_renewal_urgent (
    lease_id INTEGER NOT NULL,
    end_date TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    marked_at BIGINT NOT NULL,
    PRIMARY KEY (lease_id, end_date)
  );
`);

// Reading a file in full (2026-10-20). The chunks are cut to overlap for search, so stitched
// back together they repeat themselves; this is the file's text once, start to end, that
// read_file pages through. Kept by the filing, not by the upload.
// A copy is the same document saved again under another name (the same judgment downloaded
// twice, say). Exact copies never get this far - saveUpload refuses the same bytes - so this
// is for a second download or a re-scan, which the agent should treat as one file, not two.
await db.exec(`
  CREATE TABLE IF NOT EXISTS document_texts (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS document_copies (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    same_as INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_document_copies_same ON document_copies(same_as);
`);

// Document Renewals (server/docCategories.js, 2026-10-24): a Shelf file can belong to a
// category (Employee Documents, Company Documents, any the master adds) and a type in it.
//   document_categories: the master's list. private: hidden from shared and file_access,
//     seen only by its uploader, the master and Document Renewals holders (retrievalScope).
//     links_to: what a file in it is for - 'employee' (a saifsys employee, by code) or
//     'subject' (free text: the company, a plate, a policy). Never deleted, only retired
//     (active false), so the files that have it keep it.
//   document_types: the types in a category. opens_case: an expiring file of this type
//     opens an Employee Renewals case (the labour contract).
//   documents: category_id/type_id (NULL = a personal file); employee_code/employee_name or
//     subject; who confirmed the expiry and the employee link (an AI read is unconfirmed);
//     superseded_by the renewed file; not_renewing_* when nobody will renew it.
//   chunks.category_id is denormalised off documents, as shared is, because recall() reads
//     chunks without joining documents. The triggers keep it right on every write path.
await db.exec(`
  CREATE TABLE IF NOT EXISTS document_categories (
    id SERIAL PRIMARY KEY,
    label TEXT NOT NULL,
    private BOOLEAN NOT NULL DEFAULT false,
    links_to TEXT NOT NULL CHECK (links_to IN ('employee', 'subject')),
    active BOOLEAN NOT NULL DEFAULT true,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_document_categories_label ON document_categories(lower(label));
  CREATE TABLE IF NOT EXISTS document_types (
    id SERIAL PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES document_categories(id),
    label TEXT NOT NULL,
    opens_case BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_document_types_label ON document_types(category_id, lower(label));
  -- required: every current employee should have one (passport, visa, Emirates ID); Document
  -- Renewals lists who is missing it. The master ticks it per type.
  ALTER TABLE document_types ADD COLUMN IF NOT EXISTS required BOOLEAN NOT NULL DEFAULT false;

  ALTER TABLE documents ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES document_categories(id);
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS type_id INTEGER REFERENCES document_types(id);
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS employee_code TEXT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS employee_name TEXT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS subject TEXT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS expiry_confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS expiry_confirmed_at BIGINT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS link_confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS link_confirmed_at BIGINT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS superseded_by INTEGER REFERENCES documents(id) ON DELETE SET NULL;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS not_renewing_at BIGINT;
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS not_renewing_note TEXT;
  CREATE INDEX IF NOT EXISTS idx_docs_category ON documents(category_id, expires_on) WHERE category_id IS NOT NULL;

  ALTER TABLE chunks ADD COLUMN IF NOT EXISTS category_id INTEGER;
  CREATE INDEX IF NOT EXISTS idx_chunks_category ON chunks(category_id) WHERE category_id IS NOT NULL;

  CREATE OR REPLACE FUNCTION chunk_takes_category() RETURNS trigger AS $$
  BEGIN
    NEW.category_id := (SELECT category_id FROM documents WHERE id = NEW.document_id);
    RETURN NEW;
  END $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_chunk_takes_category ON chunks;
  CREATE TRIGGER trg_chunk_takes_category
    BEFORE INSERT OR UPDATE OF document_id, category_id ON chunks
    FOR EACH ROW EXECUTE FUNCTION chunk_takes_category();

  CREATE OR REPLACE FUNCTION chunks_follow_category() RETURNS trigger AS $$
  BEGIN
    UPDATE chunks SET category_id = NEW.category_id WHERE document_id = NEW.id;
    RETURN NEW;
  END $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_chunks_follow_category ON documents;
  CREATE TRIGGER trg_chunks_follow_category
    AFTER UPDATE OF category_id ON documents
    FOR EACH ROW WHEN (OLD.category_id IS DISTINCT FROM NEW.category_id)
    EXECUTE FUNCTION chunks_follow_category();
`);

// Read by everyone inside the company, whatever its category: the copies of saifsys's employee
// documents (Francis, 2026-11-23; saifsysDocSync.js). Not "shared": a file the master shared
// before it was filed under a private category stays private (knowledge.js retrievalScope).
// chunks carry it too, kept in step by triggers like category_id, so the search sees it.
await db.exec(`
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS company_wide BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE chunks ADD COLUMN IF NOT EXISTS company_wide BOOLEAN NOT NULL DEFAULT false;

  CREATE OR REPLACE FUNCTION chunk_takes_company_wide() RETURNS trigger AS $$
  BEGIN
    NEW.company_wide := coalesce((SELECT company_wide FROM documents WHERE id = NEW.document_id), false);
    RETURN NEW;
  END $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_chunk_takes_company_wide ON chunks;
  CREATE TRIGGER trg_chunk_takes_company_wide
    BEFORE INSERT OR UPDATE OF document_id, company_wide ON chunks
    FOR EACH ROW EXECUTE FUNCTION chunk_takes_company_wide();

  CREATE OR REPLACE FUNCTION chunks_follow_company_wide() RETURNS trigger AS $$
  BEGIN
    UPDATE chunks SET company_wide = NEW.company_wide WHERE document_id = NEW.id;
    RETURN NEW;
  END $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS trg_chunks_follow_company_wide ON documents;
  CREATE TRIGGER trg_chunks_follow_company_wide
    AFTER UPDATE OF company_wide ON documents
    FOR EACH ROW WHEN (OLD.company_wide IS DISTINCT FROM NEW.company_wide)
    EXECUTE FUNCTION chunks_follow_company_wide();
`);

// saifsys's employee documents, copied onto the Shelf (server/saifsysDocSync.js): which
// saifsys document became which file, when saifsys last changed it, and whether its file
// has come yet (saifsys may hold the row before the file).
await db.exec(`
  -- Expiry alerts (server/documentAlerts.js): the master's alert days, and every alert sent,
  -- one per file and step, so none is sent twice.
  CREATE TABLE IF NOT EXISTS document_alert_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    days INTEGER[] NOT NULL DEFAULT '{60,30,14}',
    overdue_every_days INTEGER NOT NULL DEFAULT 7,
    hour INTEGER NOT NULL DEFAULT 8
  );
  CREATE TABLE IF NOT EXISTS document_alerts (
    id SERIAL PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    step TEXT NOT NULL,
    sent_to INTEGER[] NOT NULL DEFAULT '{}',
    sent_at BIGINT DEFAULT ${NOW},
    UNIQUE (document_id, step)
  );
  -- Renewal cases (server/renewalCases.js): a document being renewed or cancelled, from the
  -- decision through approval and the PRO to the papers that come back. A contract opens one by
  -- itself at open_days; any other document when the admin taps Renew or Cancel. One open case
  -- per document. status: open (nobody has decided), renew_review / cancel_review (deciding the
  -- terms), needs_review (deferred), approved (the proposal is saved: ready for the PRO; there is
  -- no approval step since 2026-10-26), with_pro, checking_documents, writing_back,
  -- paused (paused_from is where it was), closed. Every step is an event, with who took it.
  CREATE TABLE IF NOT EXISTS doc_renewal_case_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    open_days INTEGER NOT NULL DEFAULT 60,
    approver_ids INTEGER[] NOT NULL DEFAULT '{}',
    pro_ids INTEGER[] NOT NULL DEFAULT '{}'
  );
  CREATE TABLE IF NOT EXISTS doc_renewal_cases (
    id SERIAL PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    employee_code TEXT,
    employee_name TEXT,
    subject TEXT,
    ends_on TEXT,
    kind TEXT CHECK (kind IN ('renew', 'cancel')),
    status TEXT NOT NULL DEFAULT 'open',
    paused_from TEXT,
    paused_reason TEXT,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    proposal JSONB,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW},
    closed_at BIGINT,
    closed_note TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS doc_idx_renewal_cases_open ON doc_renewal_cases(document_id) WHERE closed_at IS NULL;
  CREATE TABLE IF NOT EXISTS doc_renewal_case_events (
    id SERIAL PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES doc_renewal_cases(id) ON DELETE CASCADE,
    at BIGINT DEFAULT ${NOW},
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    detail JSONB NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS doc_idx_renewal_case_events ON doc_renewal_case_events(case_id, id);
  CREATE TABLE IF NOT EXISTS doc_renewal_case_tasks (
    id SERIAL PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES doc_renewal_cases(id) ON DELETE CASCADE,
    assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    instructions TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'blocked')),
    evidence JSONB NOT NULL DEFAULT '{}',
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  -- Document Renewals sending (case emails, expiry alerts), the master's switch on the settings
  -- screen; DOC_RENEWALS_SEND=on in .env also turns it on. Who flipped it last, and when.
  ALTER TABLE doc_renewal_case_settings ADD COLUMN IF NOT EXISTS send_on BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE doc_renewal_case_settings ADD COLUMN IF NOT EXISTS send_changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE doc_renewal_case_settings ADD COLUMN IF NOT EXISTS send_changed_at BIGINT;
  -- The approval step was taken out: a case that was waiting for it is ready for the PRO.
  UPDATE doc_renewal_cases SET status = 'approved' WHERE status = 'awaiting_approval';
  UPDATE doc_renewal_cases SET paused_from = 'approved' WHERE paused_from = 'awaiting_approval';
  CREATE TABLE IF NOT EXISTS saifsys_doc_links (
    saifsys_id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    changed_at TEXT,
    has_file BOOLEAN NOT NULL DEFAULT false,
    synced_at BIGINT DEFAULT ${NOW}
  );
  -- Whether saifsys itself holds a file for it (null: not known yet), so a document with none is not offered for fetching.
  ALTER TABLE saifsys_doc_links ADD COLUMN IF NOT EXISTS saifsys_has_file BOOLEAN;
  -- saifsys's company documents on the Shelf (saifsysCompanyDocs.js): one row per Shelf copy, by
  -- saifsys document id and version_no (0 = its live, current issue; 1, 2... its earlier issues).
  -- file_key is saifsys's stored file name, which changes whenever a new file replaces the old.
  CREATE TABLE IF NOT EXISTS saifsys_company_doc_links (
    saifsys_id INTEGER NOT NULL,
    version_no INTEGER NOT NULL DEFAULT 0,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    company_id INTEGER,
    doc_type TEXT,
    changed_at TEXT,
    file_key TEXT,
    synced_at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (saifsys_id, version_no)
  );
  CREATE INDEX IF NOT EXISTS idx_saifsys_company_doc_links_doc ON saifsys_company_doc_links(document_id);
  -- What Reem read off a labour contract (its pay), with the file's hash: read again only for a new file.
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS terms_read JSONB;
  -- Where that pay differs from the company salary, as last checked: a flag on Document Renewals' bell.
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS terms_flags JSONB;
`);

// Legal cases was taken out of Reem on 2026-11-13 (the user's call): its tables go, so
// nothing of it is left behind. The leases it read from saifsys are in server/leases.js.
await db.exec(`
  DROP TABLE IF EXISTS legal_case_advice, legal_case_leases, legal_case_alerts, legal_case_files,
    legal_case_events, legal_cases, legal_case_types, legal_case_settings CASCADE;
  DELETE FROM module_access WHERE module = 'legal';
  DELETE FROM module_defaults WHERE module = 'legal';
`);

// Company mailboxes the master added to the address book (server/addressBook.js), next to
// the ones written into the code. Only addresses on our own domains: anything else is
// never checked, so it needs no entry.
//   address_proposals: an address Reem got ready from the master's chat, waiting on a card
//   for Add or Cancel. Nothing is added until Add.
await db.exec(`
  CREATE TABLE IF NOT EXISTS company_addresses (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS address_proposals (
    id SERIAL PRIMARY KEY,
    master_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    email  TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'added', 'cancelled')),
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_address_proposals_chat ON address_proposals(master_id, conversation_id, id);
`);

// Whose WhatsApp number is whose, per person (server/whatsapp.js): said once in a chat, then
// "message Ahmed on WhatsApp" finds it. A table and not the chat memory, because a number has
// to come back exactly, not as a model's recollection of it. Each person only ever sees their own.
//   name_key: the name lowercased and trimmed, so "Ahmed" and "ahmed " are one contact.
//   phone: digits with the country code, as WhatsApp wants it (971501234567).
await db.exec(`
  CREATE TABLE IF NOT EXISTS whatsapp_contacts (
    id SERIAL PRIMARY KEY,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name     TEXT NOT NULL,
    name_key TEXT NOT NULL,
    phone    TEXT NOT NULL,
    updated_at BIGINT DEFAULT ${NOW},
    UNIQUE (user_id, name_key)
  );
`);

// What guests wrote to the ARS WhatsApp number (server/waInbox.js): Meta's webhook posts each
// message, the master reads them on the WhatsApp inbox screen. wa_id is Meta's own message id,
// so a post Meta repeats is kept once. phone: digits with the country code. at: unix seconds.
await db.exec(`
  CREATE TABLE IF NOT EXISTS wa_messages (
    id SERIAL PRIMARY KEY,
    wa_id     TEXT NOT NULL UNIQUE,
    direction TEXT NOT NULL DEFAULT 'in',
    phone     TEXT NOT NULL,
    name      TEXT NOT NULL DEFAULT '',
    kind      TEXT NOT NULL DEFAULT 'text',
    body      TEXT NOT NULL DEFAULT '',
    status    TEXT NOT NULL DEFAULT 'received',
    at        BIGINT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS wa_messages_phone_at ON wa_messages (phone, at);
`);

// What the WhatsApp observer posted (server/observer.js): each message and its files, kept only,
// no AI. msg_id is the observer's own id, so a message it sends again is kept once.
// sent_at: unix seconds. path: where the file sits under data/uploads/observer/.
await db.exec(`
  CREATE TABLE IF NOT EXISTS observer_messages (
    id SERIAL PRIMARY KEY,
    msg_id      TEXT NOT NULL UNIQUE,
    chat        TEXT NOT NULL DEFAULT '',
    from_name   TEXT NOT NULL DEFAULT '',
    from_number TEXT NOT NULL DEFAULT '',
    sent_at     BIGINT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    created_at  BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS observer_messages_chat_at ON observer_messages (chat, sent_at);
  CREATE TABLE IF NOT EXISTS observer_attachments (
    id SERIAL PRIMARY KEY,
    message_id INTEGER NOT NULL REFERENCES observer_messages(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    path TEXT NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS observer_attachments_message ON observer_attachments (message_id);
`);

// The WhatsApp inbox's Setup box (server/waInbox.js): the verify token, the app secret
// (stored encrypted) and the optional phone number id. Falls back to .env when a name is empty.
await db.exec(`
  CREATE TABLE IF NOT EXISTS wa_settings (
    name  TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_at BIGINT DEFAULT ${NOW}
  );
`);

// The WhatsApp rent assistant (server/waAssistant.js), all kept here, nothing in saifsys:
//   wa_apartments: the apartments it offers (the opening monthly rent is for a 12-month contract)
//   wa_scripts: the texts the person edited; a text not in here uses the one in the code
//   wa_rent_sessions: where each guest is in the chat
//   wa_rent_leads: the people who agreed a price and left their details
await db.exec(`
  CREATE TABLE IF NOT EXISTS wa_apartments (
    id SERIAL PRIMARY KEY,
    label TEXT NOT NULL,
    building TEXT NOT NULL DEFAULT '',
    size_sqft INTEGER NOT NULL DEFAULT 0,
    monthly_rent INTEGER NOT NULL DEFAULT 0,
    nightly_rate INTEGER NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS wa_scripts (
    key TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS wa_rent_sessions (
    phone TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wa_rent_leads (
    id SERIAL PRIMARY KEY,
    phone TEXT NOT NULL,
    name TEXT NOT NULL,
    emirates_id TEXT NOT NULL DEFAULT '',
    apartment TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'month',
    months INTEGER NOT NULL DEFAULT 0,
    nights INTEGER NOT NULL DEFAULT 0,
    move_in TEXT NOT NULL DEFAULT '',
    asking INTEGER NOT NULL DEFAULT 0,
    agreed INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE wa_rent_leads ADD COLUMN IF NOT EXISTS answers TEXT NOT NULL DEFAULT '[]';
  -- chats that have a price but no details yet, for the manager's summary: still talking, accepted, or said no
  CREATE TABLE IF NOT EXISTS wa_rent_talks (
    phone TEXT PRIMARY KEY,
    what TEXT NOT NULL,
    offer INTEGER NOT NULL DEFAULT 0,
    price INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'talking',
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wa_account_sessions (
    phone TEXT PRIMARY KEY,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wa_reem_people (
    phone TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
  );
  -- numbers whose automatic replies (the picked agents and the greeting) are switched off, one chat at a time
  CREATE TABLE IF NOT EXISTS wa_auto_off (
    phone TEXT PRIMARY KEY,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS wa_reem_sessions (
    phone TEXT PRIMARY KEY,
    step TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    conversation_id INTEGER,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wa_agents (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT DEFAULT ${NOW}
  );
  -- a row can point at an agent made on the Agents page: it then answers from that agent's prompt
  ALTER TABLE wa_agents ADD COLUMN IF NOT EXISTS agent_id INTEGER REFERENCES agents(id) ON DELETE CASCADE;
  -- a photo or file a person sent: only Meta's id is kept, the agent fetches the file when it needs it
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS media_id TEXT;
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS media_mime TEXT;
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS media_name TEXT;
  -- what an agent may do in saifsys: none (text only), read or write (server/waDoor.js)
  ALTER TABLE wa_agents ADD COLUMN IF NOT EXISTS door TEXT NOT NULL DEFAULT 'none';
  -- the renewal agent, once, switched off: deleting it does not bring it back
  INSERT INTO wa_agents (name, active, instructions)
    SELECT 'Renewal', FALSE, 'Questions about renewing a tenancy or extending a stay.
If someone says they want to renew or extend, or that they are leaving, thank them and say our team will contact them about it.
Never state a rent, a date, a notice period or any other term.'
    WHERE NOT EXISTS (SELECT 1 FROM wa_settings WHERE name = 'agents_seeded') AND NOT EXISTS (SELECT 1 FROM wa_agents);
  INSERT INTO wa_settings (name, value) VALUES ('agents_seeded', '1') ON CONFLICT (name) DO NOTHING;
`);

// Rules the master taught an agent by correcting it in a chat (server/lessons.js; the
// screen calls them Rules). The agent follows them in every chat, with anyone.
//   lesson_proposals: a rule Reem wrote from the correction, waiting on a "Learn this?"
//   card. Nothing is applied until Approve; a No is kept so it is never offered again.
//   agent_lessons: the rules in force. agent_id NULL = All agents of that owner. Removing
//   one sets removed_at, so it counts as a No too.
await db.exec(`
  CREATE TABLE IF NOT EXISTS lesson_proposals (
    id SERIAL PRIMARY KEY,
    master_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    agent_id        INTEGER REFERENCES agents(id) ON DELETE CASCADE,
    rule TEXT NOT NULL,
    replaces_lesson_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_lesson_proposals_chat ON lesson_proposals(master_id, conversation_id, id);
  CREATE TABLE IF NOT EXISTS agent_lessons (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES agents(id) ON DELETE CASCADE,
    rule TEXT NOT NULL,
    from_proposal_id INTEGER REFERENCES lesson_proposals(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    removed_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_agent_lessons_owner ON agent_lessons(owner_id, agent_id) WHERE removed_at IS NULL;
`);

// What each AI call cost, one row per model per call (server/billing.js). Written as the
// answer comes back, so the Billing screen shows money by person, by job and by model.
// user_id is empty for work nobody asked for in person (renewals, the shared inboxes).
await db.exec(`
  CREATE TABLE IF NOT EXISTS ai_costs (
    id SERIAL PRIMARY KEY,
    at BIGINT NOT NULL DEFAULT ${NOW},
    user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    job      TEXT NOT NULL,
    note     TEXT,
    provider TEXT NOT NULL,
    model    TEXT NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read    INTEGER NOT NULL DEFAULT 0,
    cache_write   INTEGER NOT NULL DEFAULT 0,
    searches      INTEGER NOT NULL DEFAULT 0,
    units    REAL NOT NULL DEFAULT 0,
    usd      DOUBLE PRECISION NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ai_costs_at ON ai_costs(at);
  CREATE INDEX IF NOT EXISTS idx_ai_costs_user ON ai_costs(user_id, at);
  ALTER TABLE ai_costs ADD COLUMN IF NOT EXISTS key_source TEXT;
`);

// People the master took off Settings → Team activity (server/teamActivity.js): shared
// logins, test accounts, building watch accounts. Only the page forgets them; nothing else.
await db.exec(`
  CREATE TABLE IF NOT EXISTS team_activity_hidden (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    hidden_at BIGINT NOT NULL DEFAULT ${NOW}
  );
`);

// Settings → Staff audit (server/staffAudit.js), the master's alone.
//   staff_audit_mailboxes: the staff mailboxes the master typed in for the audit. Kept apart
//     from imap_accounts on purpose: adding one here connects nothing on the person's own
//     Email screen, and Reem only counts and lists subjects from it, never reads the text.
//   staff_audits: one row per audit the master ran. status running → done | failed; step is
//     what it is doing now, for the page; report is the finished report (markdown), data the
//     numbers it was made from (saifsys and email), kept so old audits can be compared.
await db.exec(`
  CREATE TABLE IF NOT EXISTS staff_audit_mailboxes (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    host TEXT NOT NULL,
    port INTEGER NOT NULL DEFAULT 993,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    checked_at BIGINT,
    error TEXT,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS staff_audits (
    id SERIAL PRIMARY KEY,
    from_date TEXT NOT NULL,
    to_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
    step TEXT,
    report TEXT,
    data JSONB,
    error TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    finished_at BIGINT
  );
`);

// The AI keys the master types in (server/aiKeys.js): the company's (owner_id 0) and any
// person's own, which wins for that person. Stored encrypted; .env stays the last fallback.
// failed_at/failed_reason: the last time the provider turned the key down, shown on screen.
await db.exec(`
  CREATE TABLE IF NOT EXISTS ai_keys (
    owner_id INTEGER NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')),
    secret   TEXT NOT NULL,
    last4    TEXT NOT NULL,
    set_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    set_at   BIGINT NOT NULL DEFAULT ${NOW},
    failed_at BIGINT,
    failed_reason TEXT,
    PRIMARY KEY (owner_id, provider)
  );
`);

// Mailboxes the master connects to Claude.ai as a custom connector (server/apps.js).
// secret: the app password, sealed like the AI keys. token: the end of the connector link,
// which is all the separate connector server needs to ask Reem for the login.
await db.exec(`
  CREATE TABLE IF NOT EXISTS app_connectors (
    app     TEXT PRIMARY KEY,
    email   TEXT NOT NULL,
    secret  TEXT NOT NULL,
    token   TEXT NOT NULL UNIQUE,
    set_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    set_at  BIGINT NOT NULL DEFAULT ${NOW}
  );
`);

// Email in Claude.ai (server/mailConnector.js): a person's private link to their own
// mailbox (the one in imap_accounts) for their Claude.ai. Its own table, not a column on
// imap_accounts: reconnecting the mailbox under Email must not change or kill the link.
await db.exec(`
  CREATE TABLE IF NOT EXISTS mail_connectors (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
`);

// Case folders for an external user (server/caseFolders.js): their inbox sorted by case number.
//   case_settings:  the user's own case-number pattern (empty = the built-in ones)
//   case_folders:   one folder per case; case_key is the number in a form that matches across spellings
//   case_emails:    the mails filed in a folder; body is kept so the PDF can be rebuilt without the mailbox
//   case_proposals: a folder Reem got ready from the chat, waiting on a card for Create or Cancel
await db.exec(`
  CREATE TABLE IF NOT EXISTS case_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    pattern TEXT
  );
  CREATE TABLE IF NOT EXISTS case_folders (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    case_number TEXT NOT NULL,
    case_key TEXT NOT NULL,
    party_a TEXT,
    party_b TEXT,
    full_pdf BOOLEAN NOT NULL DEFAULT true,
    per_email BOOLEAN NOT NULL DEFAULT false,
    tracking BOOLEAN NOT NULL DEFAULT true,
    summary_doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    share_token TEXT UNIQUE,
    share_on BOOLEAN NOT NULL DEFAULT false,
    last_checked_at BIGINT,
    last_error TEXT,
    new_count INTEGER NOT NULL DEFAULT 0,
    updated_at BIGINT,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (user_id, case_key)
  );
  CREATE TABLE IF NOT EXISTS case_emails (
    id SERIAL PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES case_folders(id) ON DELETE CASCADE,
    mail_key TEXT NOT NULL,
    message_id TEXT,
    at BIGINT,
    sender TEXT,
    recipients TEXT,
    subject TEXT,
    body TEXT,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    UNIQUE (folder_id, mail_key)
  );
  CREATE TABLE IF NOT EXISTS case_proposals (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    case_number TEXT NOT NULL,
    party_a TEXT,
    party_b TEXT,
    name TEXT NOT NULL,
    emails JSONB NOT NULL,
    folder_id INTEGER REFERENCES case_folders(id) ON DELETE SET NULL,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS case_folder_id INTEGER REFERENCES case_folders(id) ON DELETE SET NULL;
  -- An import started from a chat (a Dropbox link, dropbox.js): that chat is told when the last
  -- file is read (imports.js, announceFinished). error is a link that could not be fetched;
  -- skipped_names the files Reem cannot read, named in that message.
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL;
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS case_folder_id INTEGER REFERENCES case_folders(id) ON DELETE SET NULL;
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS notified BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS error TEXT;
  ALTER TABLE imports ADD COLUMN IF NOT EXISTS skipped_names TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE documents ADD COLUMN IF NOT EXISTS case_made BOOLEAN NOT NULL DEFAULT false;
  -- The emails the user unticked on Save, as [{ mail_key, message_id }] only (no content),
  -- so a later update never brings them back.
  ALTER TABLE case_folders ADD COLUMN IF NOT EXISTS excluded_keys JSONB NOT NULL DEFAULT '[]';

  -- Primary case (server/caseFocus.js): the first case a chat names, written once and never
  -- changed, as { number, key, partyA, partyB, title, folderId, legalCaseId, source }.
  -- reference_cases: every other case named in the chat since, as [{ number, key }].
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS primary_case JSONB;
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS reference_cases JSONB NOT NULL DEFAULT '[]';
  -- Time spent on a case, counted by the chat's timer (caseFocus.js) in 30-second beats.
  -- One row per person, case, chat and Dubai day; case_key joins the chats about one case.
  -- Only ever read back by the person themselves.
  CREATE TABLE IF NOT EXISTS case_time (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_key TEXT NOT NULL,
    case_number TEXT NOT NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    day DATE NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0,
    last_beat_at BIGINT,
    UNIQUE (user_id, case_key, conversation_id, day)
  );
  CREATE INDEX IF NOT EXISTS idx_case_time_user ON case_time(user_id, case_key, day);
  -- Legal dates read out of a case's files and emails (server/caseDeadlines.js), shown beside
  -- the chat. A scan replaces them all; fingerprint is what the case had when it was read, so
  -- the next look reads it again only when a file or an email has come in since.
  CREATE TABLE IF NOT EXISTS case_deadline_scans (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_key TEXT NOT NULL,
    fingerprint TEXT,
    scanned_at BIGINT,
    error TEXT,
    PRIMARY KEY (user_id, case_key)
  );
  CREATE TABLE IF NOT EXISTS case_deadlines (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_key TEXT NOT NULL,
    due DATE NOT NULL,
    what TEXT NOT NULL,
    basis TEXT,
    quote TEXT NOT NULL,
    source_name TEXT NOT NULL,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_case_deadlines ON case_deadlines(user_id, case_key, due);

  -- The case brief (server/caseBrief.js): what has been settled on a case, per person, handed
  -- to every new chat on it. Written only when the person approves a suggestion or edits it.
  -- brief_upto: the last message of a chat already read for a suggestion.
  CREATE TABLE IF NOT EXISTS case_briefs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_key TEXT NOT NULL,
    case_number TEXT NOT NULL,
    body TEXT NOT NULL,
    updated_at BIGINT,
    PRIMARY KEY (user_id, case_key)
  );
  -- status: pending | approved | dismissed | replaced (a newer suggestion was written on top of it)
  CREATE TABLE IF NOT EXISTS case_brief_suggestions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_key TEXT NOT NULL,
    case_number TEXT NOT NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at BIGINT DEFAULT ${NOW},
    decided_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_case_brief_suggestions ON case_brief_suggestions(user_id, case_key, status);
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS brief_upto INTEGER;
  -- Pinned from the chat list: kept at the top whatever its age (when it was pinned, so the
  -- most recently pinned sits first).
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned_at BIGINT;
`);

// One reading an hour of the numbers that grow (server/serverHealth.js), so the master's
// Server health screen can show how fast the disk, memory and database are filling up.
await db.exec(`
  CREATE TABLE IF NOT EXISTS server_health (
    id SERIAL PRIMARY KEY,
    at BIGINT NOT NULL DEFAULT ${NOW},
    disk_used BIGINT NOT NULL,
    disk_total BIGINT NOT NULL,
    mem_used BIGINT NOT NULL,
    mem_total BIGINT NOT NULL,
    app_mem BIGINT NOT NULL,
    db_bytes BIGINT NOT NULL,
    uploads_bytes BIGINT NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_server_health_at ON server_health(at);
`);

// Projects: a building job (the JVC school), recorded from chat - see server/projects.js.
//   projects:          the job. floors are the labels each entry can carry (Basement, Ground…).
//                      agent_id is the agent that speaks for it: its chats default to this project.
//                      reminded_on is the Dubai day the 5 pm manpower reminder last went out.
//   project_members:   who works on it. store = the store keeper on site, who records;
//                      manager = decides the deliveries that failed a check.
//   project_proposals: a delivery, material given out or a day's manpower got ready in chat,
//                      waiting on its card. A delivery that failed a check waits at 'sent'
//                      for a manager.
//   project_moves:     material in (accepted deliveries) and out. Stock is their sum.
//   project_manpower:  how many of each trade worked on a day; a later report of the same
//                      day replaces the earlier one.
await db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    floors JSONB NOT NULL DEFAULT '["Basement","Ground","1st","2nd","3rd","Roof"]',
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    reminded_on TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('store', 'manager')),
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS project_proposals (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('delivery', 'out', 'manpower')),
    data JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'sent', 'accepted', 'accepted_note', 'rejected', 'confirmed', 'cancelled')),
    failed JSONB,
    note TEXT,
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_project_proposals_chat ON project_proposals(user_id, conversation_id, id);
  CREATE INDEX IF NOT EXISTS idx_project_proposals_waiting ON project_proposals(project_id, status);
  -- Someone else's card shown in a chat (a delivery waiting for the manager): kept, so it is
  -- still in that chat after a refresh, like the cards the chat made itself.
  CREATE TABLE IF NOT EXISTS project_proposal_shown (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    proposal_id INTEGER NOT NULL REFERENCES project_proposals(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, conversation_id, proposal_id)
  );
  CREATE TABLE IF NOT EXISTS project_moves (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    proposal_id INTEGER REFERENCES project_proposals(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('in', 'out')),
    item TEXT NOT NULL,
    counted_in TEXT NOT NULL DEFAULT 'pcs',
    quantity NUMERIC NOT NULL CHECK (quantity > 0),
    floor TEXT,
    supplier TEXT,
    party TEXT,
    day TEXT NOT NULL,
    note TEXT,
    by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_project_moves ON project_moves(project_id, lower(item));
  CREATE TABLE IF NOT EXISTS project_manpower (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    trade TEXT NOT NULL,
    subcontractor TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL CHECK (count > 0),
    floor TEXT,
    by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_project_manpower ON project_manpower(project_id, day);
  -- The office's plan for a day (saifsys Daily Work Schedule): who is sent, per trade. Kept apart
  -- from project_manpower, which is what the site confirms actually worked.
  CREATE TABLE IF NOT EXISTS project_manpower_plan (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    rows JSONB NOT NULL,
    by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW},
    PRIMARY KEY (project_id, day)
  );
`);

// A count of what is left on site: the store keeper counts a pile once it is small, and the
// difference from the record goes in as count_up / count_down, so stock is right again
// without a big counting day. Received and given out leave these out.
// The card kinds are listed once, here, with the progress, area and issue ones (below) among them: this
// runs at every boot, so a second list that left a kind out would fail on the rows it has.
await db.exec(`
  ALTER TABLE project_proposals DROP CONSTRAINT IF EXISTS project_proposals_kind_check;
  ALTER TABLE project_proposals ADD CONSTRAINT project_proposals_kind_check
    CHECK (kind IN ('delivery', 'out', 'manpower', 'count', 'progress', 'signoff', 'area', 'issue', 'issue_close', 'inspection'));
  ALTER TABLE project_moves DROP CONSTRAINT IF EXISTS project_moves_kind_check;
  ALTER TABLE project_moves ADD CONSTRAINT project_moves_kind_check CHECK (kind IN ('in', 'out', 'count_up', 'count_down'));
`);

// Progress (server/projectProgress.js): how far the work is, floor by floor.
//   project_steps:        the steps of each floor, in order, under one of four stages, with
//                         their status, %, hold point and planned weeks. Filled from a
//                         template the first time the project's progress is opened.
//   project_step_points:  the checklist inside a step, ticked one by one.
//   project_step_updates: every confirmed change, in words, so the history is kept.
//   projects.start_day:   week 1 of the programme; a manager can move it.
// A change said in chat waits on a card in project_proposals ('progress', or 'signoff' for a
// manager signing a hold point) like everything else on a project.
await db.exec(`
  ALTER TABLE projects ADD COLUMN IF NOT EXISTS start_day TEXT;
  ALTER TABLE projects ADD COLUMN IF NOT EXISTS steps_seeded BOOLEAN NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS project_steps (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('concrete', 'blockwork', 'mep', 'finishes')),
    position INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    who TEXT,
    hold_point TEXT,
    week_from INTEGER,
    week_to INTEGER,
    status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'done', 'blocked')),
    percent INTEGER NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
    note TEXT,
    signed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    signed_note TEXT,
    signed_at BIGINT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_project_steps ON project_steps(project_id, floor, position);
  CREATE TABLE IF NOT EXISTS project_step_points (
    id SERIAL PRIMARY KEY,
    step_id INTEGER NOT NULL REFERENCES project_steps(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    done BOOLEAN NOT NULL DEFAULT false,
    done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    done_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_project_step_points ON project_step_points(step_id, position);
  CREATE TABLE IF NOT EXISTS project_step_updates (
    id SERIAL PRIMARY KEY,
    step_id INTEGER NOT NULL REFERENCES project_steps(id) ON DELETE CASCADE,
    proposal_id INTEGER REFERENCES project_proposals(id) ON DELETE SET NULL,
    what TEXT NOT NULL,
    by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_project_step_updates ON project_step_updates(step_id, id);
`);

// Areas (server/projectAreas.js): the rooms of each floor with the material each needs (the
// block take-off), how far each is, and - on material given out - which room it went to.
// One room needing two materials (mortar: cement and sand) is two rows with the same name.
await db.exec(`
  ALTER TABLE projects ADD COLUMN IF NOT EXISTS areas_seeded BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE project_moves ADD COLUMN IF NOT EXISTS area TEXT;
  CREATE TABLE IF NOT EXISTS project_areas (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    item TEXT NOT NULL,
    counted_in TEXT NOT NULL DEFAULT 'pcs',
    needed NUMERIC NOT NULL CHECK (needed >= 0),
    week_from INTEGER,
    week_to INTEGER,
    percent INTEGER NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
    note TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_project_areas ON project_areas(project_id, position);
`);

// Issues and wall checks (server/projectIssues.js): questions for the consultant and problems
// holding work up, open until a manager closes them with the answer; and the daily walk along
// new blockwork, nine checks Pass or Fail for a room.
await db.exec(`
  ALTER TABLE projects ADD COLUMN IF NOT EXISTS issues_seeded BOOLEAN NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS project_issues (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    floor TEXT,
    step_id INTEGER REFERENCES project_steps(id) ON DELETE SET NULL,
    text TEXT NOT NULL,
    asked TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    answer TEXT,
    opened_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    opened_at BIGINT DEFAULT ${NOW},
    closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    closed_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_project_issues ON project_issues(project_id, status);
  CREATE TABLE IF NOT EXISTS project_inspections (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    proposal_id INTEGER REFERENCES project_proposals(id) ON DELETE SET NULL,
    floor TEXT,
    area TEXT,
    day TEXT NOT NULL,
    results JSONB NOT NULL,
    note TEXT,
    by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_project_inspections ON project_inspections(project_id, day);
`);

// Project plans (server/projectPlans.js): the master attaches one project file in a chat;
// Reem reads it, asks what it does not say, and writes the whole plan. Start puts the plan's
// steps into the project (Progress). After that the plan is watched against what the site
// reports, with no AI: what is late becomes a plan_alert, once per thing.
//   project_plans: one per file and project; plan is the JSON the planner wrote.
//   plan_alerts:   something late against the plan; key says what, so it is raised once.
//                  change: the weeks Reem proposes, applied only when the master accepts.
await db.exec(`
  CREATE TABLE IF NOT EXISTS project_plans (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    project_said TEXT,
    document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'reading' CHECK (status IN
      ('reading', 'asking', 'planning', 'planned', 'started', 'cancelled', 'failed')),
    working TEXT,
    error TEXT,
    notes TEXT,
    facts JSONB,
    answers TEXT,
    change TEXT,
    plan JSONB,
    problems JSONB,
    spent NUMERIC NOT NULL DEFAULT 0,
    spend_limit NUMERIC NOT NULL DEFAULT 5,
    report TEXT,
    report_on TEXT,
    watched_on TEXT,
    report_doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    started_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  -- The card asks one question at a time; each answer is kept here as it is given ('' =
  -- "I don't know", null = not reached), so the master can close the app and carry on.
  ALTER TABLE project_plans ADD COLUMN IF NOT EXISTS card_answers JSONB;
  CREATE INDEX IF NOT EXISTS idx_project_plans_chat ON project_plans(user_id, conversation_id, id);
  CREATE INDEX IF NOT EXISTS idx_project_plans_project ON project_plans(project_id, status);
  CREATE TABLE IF NOT EXISTS plan_alerts (
    id SERIAL PRIMARY KEY,
    plan_id INTEGER NOT NULL REFERENCES project_plans(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('not_started', 'not_finished', 'material', 'unsigned', 'blocked')),
    step_id INTEGER REFERENCES project_steps(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    change JSONB,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined')),
    decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW},
    UNIQUE (plan_id, key)
  );
`);

// 3D views of drawings that are not CAD (a PDF plan, a photo or scan of one): the walls Reem
// traced, with the size read off the drawing's dimensions. Traced once per file (it costs a
// Claude reading per plan page) and kept, so it opens at once the next time. `hash` is the
// file's, so a replaced file is traced again.
await db.exec(`
  CREATE TABLE IF NOT EXISTS plan_models (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    hash TEXT,
    model JSONB NOT NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
`);

// Feeds (2026-11-06): the master's morning page of prices and news - see server/feeds.js.
//   feed_days:     one row per Dubai day: what Reem found that morning (JSON), and when.
//                  A failed morning keeps its error so the page can say why, and is tried again later.
//   feed_settings: one row: the time the master wants the morning buzz (HH:MM Dubai, '' = no buzz)
//                  and the Dubai day it last went out, so a restart never buzzes twice.
await db.exec(`
  CREATE TABLE IF NOT EXISTS feed_days (
    day TEXT PRIMARY KEY,
    data JSONB,
    error TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0,
    made_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  -- The Watch card: YouTube videos and live streams the master pinned to the page.
  CREATE TABLE IF NOT EXISTS feed_videos (
    id SERIAL PRIMARY KEY,
    video_id TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    added_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS feed_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    push_at TEXT NOT NULL DEFAULT '07:00',
    pushed_on TEXT NOT NULL DEFAULT ''
  );
  -- The master's YouTube key (Google's YouTube Data API), encrypted like a mailbox password,
  -- for searching and browsing YouTube on the Feeds page. '' = not set.
  ALTER TABLE feed_settings ADD COLUMN IF NOT EXISTS youtube_key TEXT NOT NULL DEFAULT '';
  -- The switch on the Feeds page: whether Reem looks everything up by itself each morning.
  -- Off to begin with, because every morning costs a dollar or two in web reading; the page
  -- and its Refresh button stay, so the master still gets a feed when he asks for one.
  ALTER TABLE feed_settings ADD COLUMN IF NOT EXISTS auto_on BOOLEAN NOT NULL DEFAULT false;
  -- YouTube searches kept for 24 hours, so asking the same thing again costs none of the
  -- key's daily allowance (a search is 100 of its 10,000 units).
  CREATE TABLE IF NOT EXISTS yt_search_cache (
    query TEXT PRIMARY KEY,
    items JSONB NOT NULL,
    next TEXT,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  -- Every video the master played in Reem (chat or the YouTube tab), and when: "what did I watch".
  CREATE TABLE IF NOT EXISTS yt_history (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    channel TEXT NOT NULL DEFAULT '',
    duration TEXT NOT NULL DEFAULT '',
    watched_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_yt_history_user ON yt_history(user_id, watched_at DESC);
`);

// Reem's browser (server/browser/): the master's switches, each person's saved logins and
// their signed-in cookies (both encrypted), the jobs, and what Reem learned about each site.
await db.exec(`
  CREATE TABLE IF NOT EXISTS browser_settings (
    id INTEGER PRIMARY KEY DEFAULT 1,
    data JSONB NOT NULL DEFAULT '{}'
  );
  CREATE TABLE IF NOT EXISTS browser_logins (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    host TEXT NOT NULL,
    username TEXT NOT NULL,
    secret TEXT NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    UNIQUE (user_id, host, username)
  );
  CREATE TABLE IF NOT EXISTS browser_sessions (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS browser_tasks (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER,
    status TEXT NOT NULL,
    goal TEXT,
    url TEXT,
    steps INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_browser_tasks_user ON browser_tasks(user_id, status);
  CREATE TABLE IF NOT EXISTS browser_site_notes (
    host TEXT PRIMARY KEY,
    notes TEXT NOT NULL,
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
`);

// Diary: a person's own notes, written or drawn with a pen - see server/diary.js.
// Its own table rather than todos or the Shelf: a page is kept to read back later,
// not something to do or a file to file. Private to the one who wrote it.
//   drawing: the pen strokes as JSON (not a picture), so a page opens again with every
//     stroke still undoable and sharp on any screen. NULL when nothing was drawn.
//   thumb: a small picture of the drawing made by the phone, so the list of pages shows
//     each sketch without loading every stroke of every page.
await db.exec(`
  CREATE TABLE IF NOT EXISTS diary_entries (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    drawing    TEXT,
    thumb      TEXT,
    color      TEXT NOT NULL DEFAULT 'plain',
    pinned     BOOLEAN NOT NULL DEFAULT false,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_diary_user ON diary_entries(user_id, updated_at DESC);
`);

// Drawing: a person's own sketches, saved under a name - see server/sketches.js. Its own
// table, not the Diary's: a drawing is not a diary page. Private to the one who drew it.
//   drawing: the pen strokes as JSON, so it opens again with every line still undoable.
//   thumb: a small picture made by the phone, for the history list.
await db.exec(`
  CREATE TABLE IF NOT EXISTS sketches (
    id SERIAL PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    drawing    TEXT NOT NULL,
    thumb      TEXT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS idx_sketches_user ON sketches(user_id, updated_at DESC);
`);

// Checklists, Attendance and the Activity tracker were deleted entirely on 2026-12-20, their data with them.
await db.exec(`
  DROP TABLE IF EXISTS checklist_run_items, checklist_runs, checklist_items, checklists;
  DROP TABLE IF EXISTS attendance_entries, attendance_reviews, attendance_photos, attendance_chat_days, attendance_names, attendance_teams, attendance_people, attendance_imports;
  DROP TABLE IF EXISTS tracker_days, tracker_devices, tracker_settings;
  DELETE FROM module_access WHERE module IN ('checklists', 'attendance', 'activity_reports');
  DELETE FROM module_defaults WHERE module IN ('checklists', 'attendance', 'activity_reports');
`);

// Autonomous Agents (report checks) were deleted entirely on 2026-12-19, their data with them.
await db.exec(`
  DROP TABLE IF EXISTS report_monthly, report_agent_runs, report_checks, report_check_seen, report_check_marks, report_types;
  DELETE FROM module_access WHERE module = 'report_checks';
  -- The briefing on the first screen (server/briefing.js), one row per person:
  -- on/off, what Reem calls them ('' = "boss" for the master, the first name for others),
  -- and the visits it counts "while you were away" from. last_seen is this visit's start,
  -- prev_seen the one before; a visit is everything less than 30 minutes apart.
  -- suggestion/suggested_at: Reem's one line of advice, kept 30 minutes so a reload costs nothing.
  CREATE TABLE IF NOT EXISTS briefing_prefs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    on_open BOOLEAN NOT NULL DEFAULT true,
    call_me TEXT NOT NULL DEFAULT '',
    last_seen BIGINT,
    prev_seen BIGINT,
    suggestion TEXT NOT NULL DEFAULT '',
    suggestion_key TEXT NOT NULL DEFAULT '',
    suggested_at BIGINT
  );
  -- Phase 2 of the briefing: the master's own inbox, sorted (server/inboxSort.js).
  -- inbox_on: the switch; inbox_push: urgent emails buzz the phone. inbox_uid/inbox_validity:
  -- the last email read, so each look reads only what is new.
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_on BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_push BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_uid BIGINT;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_validity BIGINT;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_checked_at BIGINT;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_error TEXT NOT NULL DEFAULT '';
  -- One row per email Reem sorted: grp is needs | fyi | ignore, reason the one line it shows,
  -- state open | done (he cleared it) | replied (his Sent folder has the answer).
  CREATE TABLE IF NOT EXISTS inbox_items (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uid_validity BIGINT NOT NULL,
    uid BIGINT NOT NULL,
    message_id TEXT,
    from_name TEXT NOT NULL DEFAULT '',
    from_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    at BIGINT NOT NULL,
    grp TEXT NOT NULL DEFAULT 'fyi',
    reason TEXT NOT NULL DEFAULT '',
    urgent BOOLEAN NOT NULL DEFAULT false,
    state TEXT NOT NULL DEFAULT 'open',
    pushed_at BIGINT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    UNIQUE (user_id, uid_validity, uid)
  );
  CREATE INDEX IF NOT EXISTS inbox_items_user_at ON inbox_items (user_id, at DESC);
  -- What he taught Reem: "not important" on an email makes its sender fyi, "always tell me" needs.
  CREATE TABLE IF NOT EXISTS inbox_senders (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    grp TEXT NOT NULL,
    updated_at BIGINT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (user_id, address)
  );
  -- The boss's own Inbox page (2026-12-14). inbox_notify replaces inbox_push: every new email
  -- that needs him buzzes his phone, not only urgent ones, and it starts on (he asked for it).
  -- speak_on_open: Reem reads the morning line out loud when he opens Reem.
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS inbox_notify BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE briefing_prefs ADD COLUMN IF NOT EXISTS speak_on_open BOOLEAN NOT NULL DEFAULT true;
  -- buzz: a Needs you email written to him (not only cc'd), which buzzes his phone once. Old
  -- rows stay false, so turning this on does not buzz a day's backlog. draft_id: Reem's
  -- suggested reply to it, an ordinary email draft that waits for his Send.
  ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS buzz BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS draft_id INTEGER;
`);

// ---------- My agents (2026-12-17) ----------
// Each person's own proactive agents (server/myAgents.js), kept apart from the master's chat
// agents (agents). An agent belongs to its maker only.
//   my_agents: the job in plain words, what it may use, what counts as urgent, whether it acts by
//     itself or prepares things for its maker's OK, and a monthly budget in dollars. state/doing
//     are what its last run said, for the list. over_budget: the month ("2026-12") it was paused
//     for reaching its budget, so its maker is told once.
//   my_agent_rules: WHEN (when_spec: a date, a repeat, or something that happens) + WHAT (plain
//     words). next_at is the next time a timed rule is due; checked_at is how far an event rule
//     has looked. mode null = the agent's own act_mode. writes: needs the stronger model.
//   my_agent_notes: its notebook, one page per thing it handles (a renewal, a tenant, a step).
//   my_agent_runs: every run, with what it found and did (actions: emails, reminders, buzzes).
//   my_agent_proposals: an agent or a change got ready in chat, waiting on a card for Save.
//   my_agent_settings: the master's switch for the whole feature.
//   renewal_agent_notes: an agent's summary on a renewal card (story, figures, next step).
//   lease_renewal_seen: when each person last opened a renewal, for "changed since you looked".
await db.exec(`
  CREATE TABLE IF NOT EXISTS my_agents (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    job TEXT NOT NULL DEFAULT '',
    uses JSONB NOT NULL DEFAULT '[]',
    urgent TEXT NOT NULL DEFAULT '',
    act_mode TEXT NOT NULL DEFAULT 'ask' CHECK (act_mode IN ('ask', 'auto')),
    budget_usd NUMERIC NOT NULL DEFAULT 20,
    paused BOOLEAN NOT NULL DEFAULT false,
    over_budget TEXT,
    state TEXT NOT NULL DEFAULT 'idle',
    doing TEXT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS my_agents_user ON my_agents (user_id);
  CREATE TABLE IF NOT EXISTS my_agent_rules (
    id SERIAL PRIMARY KEY,
    agent_id INTEGER NOT NULL REFERENCES my_agents(id) ON DELETE CASCADE,
    when_spec JSONB NOT NULL,
    what TEXT NOT NULL,
    mode TEXT CHECK (mode IN ('ask', 'auto')),
    writes BOOLEAN NOT NULL DEFAULT false,
    paused BOOLEAN NOT NULL DEFAULT false,
    next_at BIGINT,
    last_at BIGINT,
    checked_at BIGINT,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS my_agent_rules_agent ON my_agent_rules (agent_id);
  CREATE TABLE IF NOT EXISTS my_agent_notes (
    id SERIAL PRIMARY KEY,
    agent_id INTEGER NOT NULL REFERENCES my_agents(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    updated_at BIGINT NOT NULL DEFAULT ${NOW},
    UNIQUE (agent_id, key)
  );
  CREATE TABLE IF NOT EXISTS my_agent_runs (
    id SERIAL PRIMARY KEY,
    agent_id INTEGER NOT NULL REFERENCES my_agents(id) ON DELETE CASCADE,
    rule_id INTEGER,
    ran_at BIGINT NOT NULL,
    trigger TEXT,
    headline TEXT,
    doing TEXT,
    findings JSONB NOT NULL DEFAULT '[]',
    actions JSONB NOT NULL DEFAULT '[]',
    nothing_new BOOLEAN NOT NULL DEFAULT false,
    tools_used INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS my_agent_runs_agent ON my_agent_runs (agent_id, ran_at DESC);
  CREATE TABLE IF NOT EXISTS my_agent_proposals (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    agent_id INTEGER REFERENCES my_agents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('agent', 'change')),
    data JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'cancelled')),
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS my_agent_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled BOOLEAN NOT NULL DEFAULT true
  );
  CREATE TABLE IF NOT EXISTS renewal_agent_notes (
    renewal_id INTEGER PRIMARY KEY REFERENCES lease_renewals(id) ON DELETE CASCADE,
    agent_id INTEGER REFERENCES my_agents(id) ON DELETE SET NULL,
    summary TEXT NOT NULL,
    needs_you BOOLEAN NOT NULL DEFAULT false,
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS lease_renewal_seen (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    renewal_id INTEGER NOT NULL REFERENCES lease_renewals(id) ON DELETE CASCADE,
    seen_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, renewal_id)
  );
`);

// ---------- Workflows (2026-12-20) ----------
// A person's own goals, each with steps, followed until it is finished (server/workflows.js).
//   workflow_accounts: mailboxes connected inside Workflows only (a personal Gmail). Apart from
//     imap_accounts on purpose: one added here changes nothing on the person's Email.
//   workflows: from_account_id null = the mailbox under Email. No ON DELETE, so a workflow never
//     falls back to the company address because its own mailbox was removed.
//   workflow_steps: waiting_since is when it started waiting for someone, for the reminder.
//   workflow_events: the history, emails sent among them (data: from, to, cc, subject, body).
//   workflow_chats: a workflow holds as many chats as they like, as a Claude project does.
//   workflow_memory: what every chat of the workflow knows, beside its steps and files.
//   workflow_files: step_id null = it belongs to the workflow and no step. text is what Reem read
//     in it; read_error why it could not.
//   workflow_talk: what they said to Reem in a workflow and what came of it. changes is what was
//     really changed, in words; undo what it takes to put that back; ask something Reem wants a yes
//     for first (removing a step); draft an email written for them.
//   workflow_nudges: the Dubai day each person was last buzzed, so a morning buzzes once.
await db.exec(`
  CREATE TABLE IF NOT EXISTS workflow_accounts (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    smtp_host TEXT NOT NULL,
    smtp_port INTEGER NOT NULL,
    smtp_secure BOOLEAN NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    UNIQUE (user_id, email)
  );
  CREATE TABLE IF NOT EXISTS workflows (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    from_account_id INTEGER REFERENCES workflow_accounts(id),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    finished_at BIGINT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflows_user ON workflows (user_id);
  CREATE TABLE IF NOT EXISTS workflow_steps (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'waiting', 'done', 'skipped')),
    waiting_since BIGINT,
    done_at BIGINT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_steps_workflow ON workflow_steps (workflow_id, position);
  CREATE TABLE IF NOT EXISTS workflow_files (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    step_id INTEGER NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_files_workflow ON workflow_files (workflow_id);
  CREATE TABLE IF NOT EXISTS workflow_events (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    step_id INTEGER REFERENCES workflow_steps(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    data JSONB,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_events_workflow ON workflow_events (workflow_id, id DESC);
  CREATE TABLE IF NOT EXISTS workflow_talk (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    said TEXT NOT NULL,
    reply TEXT NOT NULL,
    changes JSONB NOT NULL DEFAULT '[]',
    undo JSONB,
    undone_at BIGINT,
    ask JSONB,
    draft JSONB,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_talk_workflow ON workflow_talk (workflow_id, id DESC);
  CREATE TABLE IF NOT EXISTS workflow_chats (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_chats_workflow ON workflow_chats (workflow_id, updated_at DESC);
  ALTER TABLE workflow_talk ADD COLUMN IF NOT EXISTS chat_id INTEGER REFERENCES workflow_chats(id) ON DELETE CASCADE;
  CREATE INDEX IF NOT EXISTS workflow_talk_chat ON workflow_talk (chat_id, id DESC);
  -- What was said before there were chats becomes the workflow's first chat.
  INSERT INTO workflow_chats (workflow_id, title, created_at, updated_at)
    SELECT workflow_id, 'First chat', min(at), max(at) FROM workflow_talk WHERE chat_id IS NULL GROUP BY workflow_id;
  UPDATE workflow_talk t SET chat_id = (SELECT min(c.id) FROM workflow_chats c WHERE c.workflow_id = t.workflow_id AND c.title = 'First chat') WHERE chat_id IS NULL;
  CREATE TABLE IF NOT EXISTS workflow_memory (
    id SERIAL PRIMARY KEY,
    workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS workflow_memory_workflow ON workflow_memory (workflow_id, id);
  ALTER TABLE workflow_files ALTER COLUMN step_id DROP NOT NULL;
  ALTER TABLE workflow_files ADD COLUMN IF NOT EXISTS text TEXT;
  ALTER TABLE workflow_files ADD COLUMN IF NOT EXISTS read_error TEXT;
  CREATE TABLE IF NOT EXISTS workflow_nudges (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL
  );
`);

// ---------- Project money (2026-12-25) ----------
// A building project's contractors, their bills, the payments and what they paid, milestones and
// LPOs, recorded from chat on a card (server/projectMoney.js, the sums in projectMoneyMath.js).
// Beside the Projects tables, never changing them. Amounts in AED; dates "YYYY-MM-DD".
//   project_contracts: value is without VAT. replaced_by: the contract that applies instead, when
//     two were signed for the same job, so the two are never mixed.
//   project_milestones: main_id set on a sub-milestone (one level). amount without VAT; 0 on a main
//     one = the sum of its subs. done_pct only when a person said it, else worked out.
//   project_bills: what a contractor claimed. basis: the work figure is to date or this bill only.
//     total is what the bill asks, VAT in. words_total the amount in words, when it was read.
//     refers_to: the bill a supplementary one corrects.
//   project_bill_parts: a bill's work by milestone, this bill only (without VAT).
//   project_payments: money sent, as paid (VAT in). doc_id the receipt.
//   project_payment_bills / project_payment_milestones: what a payment was for, when someone said.
//     Anything not said is matched by the code each time it is read, and shown as Reem's match.
//   project_lpos / project_lpo_lines: delivered_said is what someone said came; deliveries the store
//     records in Projects are matched to it by supplier and item.
//   project_money_cards: what Reem got ready from chat; nothing is written until Save. before: what
//     a change replaced, so Undo puts it back.
//   project_money_chats: the chat on a project's page, one per person and project.
//   project_money_watch: the morning check, per person, off until they switch it on.
await db.exec(`
  CREATE TABLE IF NOT EXISTS project_contracts (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    contractor TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    reference TEXT,
    value NUMERIC(14,2) NOT NULL DEFAULT 0,
    vat_pct NUMERIC(5,2) NOT NULL DEFAULT 5,
    retention_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    advance_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    terms TEXT NOT NULL DEFAULT '',
    signed_on TEXT,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    replaced_by INTEGER REFERENCES project_contracts(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW},
    updated_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_contracts_project ON project_contracts (project_id);
  CREATE TABLE IF NOT EXISTS project_milestones (
    id SERIAL PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES project_contracts(id) ON DELETE CASCADE,
    main_id INTEGER REFERENCES project_milestones(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL DEFAULT 0,
    target_date TEXT,
    done_pct INTEGER CHECK (done_pct BETWEEN 0 AND 100),
    notes TEXT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_milestones_contract ON project_milestones (contract_id);
  CREATE TABLE IF NOT EXISTS project_bills (
    id SERIAL PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES project_contracts(id) ON DELETE CASCADE,
    number TEXT NOT NULL DEFAULT '',
    certificate TEXT,
    bill_date TEXT,
    kind TEXT NOT NULL DEFAULT 'progress' CHECK (kind IN ('advance', 'progress', 'supplementary', 'retention', 'other')),
    basis TEXT NOT NULL DEFAULT 'this_bill' CHECK (basis IN ('to_date', 'this_bill')),
    work NUMERIC(14,2),
    retention NUMERIC(14,2),
    advance_back NUMERIC(14,2),
    prev_certified NUMERIC(14,2),
    taxable NUMERIC(14,2),
    vat NUMERIC(14,2),
    total NUMERIC(14,2) NOT NULL,
    words_total NUMERIC(14,2),
    refers_to INTEGER REFERENCES project_bills(id) ON DELETE SET NULL,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    notes TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_bills_contract ON project_bills (contract_id);
  CREATE TABLE IF NOT EXISTS project_bill_parts (
    bill_id INTEGER NOT NULL REFERENCES project_bills(id) ON DELETE CASCADE,
    milestone_id INTEGER NOT NULL REFERENCES project_milestones(id) ON DELETE CASCADE,
    amount NUMERIC(14,2) NOT NULL,
    PRIMARY KEY (bill_id, milestone_id)
  );
  CREATE TABLE IF NOT EXISTS project_payments (
    id SERIAL PRIMARY KEY,
    contract_id INTEGER NOT NULL REFERENCES project_contracts(id) ON DELETE CASCADE,
    paid_on TEXT NOT NULL,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    method TEXT,
    reference TEXT,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    notes TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_payments_contract ON project_payments (contract_id);
  CREATE TABLE IF NOT EXISTS project_payment_bills (
    payment_id INTEGER NOT NULL REFERENCES project_payments(id) ON DELETE CASCADE,
    bill_id INTEGER NOT NULL REFERENCES project_bills(id) ON DELETE CASCADE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    PRIMARY KEY (payment_id, bill_id)
  );
  CREATE TABLE IF NOT EXISTS project_payment_milestones (
    payment_id INTEGER NOT NULL REFERENCES project_payments(id) ON DELETE CASCADE,
    milestone_id INTEGER NOT NULL REFERENCES project_milestones(id) ON DELETE CASCADE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    PRIMARY KEY (payment_id, milestone_id)
  );
  CREATE TABLE IF NOT EXISTS project_lpos (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    number TEXT NOT NULL DEFAULT '',
    supplier TEXT NOT NULL DEFAULT '',
    lpo_date TEXT,
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
    notes TEXT,
    doc_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_lpos_project ON project_lpos (project_id);
  CREATE TABLE IF NOT EXISTS project_lpo_lines (
    id SERIAL PRIMARY KEY,
    lpo_id INTEGER NOT NULL REFERENCES project_lpos(id) ON DELETE CASCADE,
    item TEXT NOT NULL,
    quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
    unit TEXT,
    rate NUMERIC(14,2),
    delivered_said NUMERIC(14,3) NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS project_money_notes (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    contract_id INTEGER REFERENCES project_contracts(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS project_money_cards (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    data JSONB NOT NULL,
    before JSONB,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'cancelled', 'undone')),
    saved_id INTEGER,
    decided_at BIGINT,
    created_at BIGINT DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS project_money_cards_chat ON project_money_cards (user_id, conversation_id);
  CREATE TABLE IF NOT EXISTS project_money_chats (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, project_id)
  );
  CREATE TABLE IF NOT EXISTS project_money_watch (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    on_ BOOLEAN NOT NULL DEFAULT false,
    sent_on TEXT,
    told JSONB NOT NULL DEFAULT '[]'
  );
  -- Each person's own layout of a project's page (projectBoard.js): the panels, top to bottom,
  -- and the earlier layouts for undo. No row: the page as it was built.
  CREATE TABLE IF NOT EXISTS project_boards (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    panels JSONB NOT NULL DEFAULT '[]',
    history JSONB NOT NULL DEFAULT '[]',
    updated_at BIGINT,
    PRIMARY KEY (user_id, project_id)
  );
`);

// ---------- Mini apps (2026-12-27) ----------
// Apps people make by talking to Reem (server/miniApps.js, the blocks in miniAppDef.js). One
// engine over generic rows: an app is a checked JSON definition and its data is jsonb rows, so
// adding a column is a change to the definition and never DDL at run time.
//   mini_apps: previous is the definition before the last change, for Undo.
//   mini_app_members: the people the maker shared it with; role is one of the definition's roles
//     (null: they use it but move no role's step). The maker is not in here.
//   mini_app_rows: table_key/step are keys of the definition. A field or table taken out of the
//     definition leaves its data in the row, so putting it back brings it back.
//   mini_app_chats: each person's own chats inside an app; they share the rows and the memory.
//   mini_app_talk: what was said and what came of it. chat_id null = the maker designing the app.
//   mini_app_runs: which automation already fired for which row, claimed before it acts so a
//     restart or two timer ticks never fire it twice.
//   mini_app_drafts: emails to outside people, waiting for a member to tap Send.
await db.exec(`
  CREATE TABLE IF NOT EXISTS mini_apps (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    definition JSONB NOT NULL,
    previous JSONB,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_apps_owner ON mini_apps (owner_id);
  CREATE TABLE IF NOT EXISTS mini_app_members (
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT,
    PRIMARY KEY (app_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS mini_app_members_user ON mini_app_members (user_id);
  CREATE TABLE IF NOT EXISTS mini_app_rows (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    table_key TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}',
    step TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_rows_app ON mini_app_rows (app_id, table_key, id DESC);
  CREATE TABLE IF NOT EXISTS mini_app_chats (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    updated_at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_chats_app ON mini_app_chats (app_id, user_id, updated_at DESC);
  CREATE TABLE IF NOT EXISTS mini_app_talk (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    chat_id INTEGER REFERENCES mini_app_chats(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    said TEXT NOT NULL,
    reply TEXT NOT NULL,
    changes JSONB NOT NULL DEFAULT '[]',
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_talk_chat ON mini_app_talk (app_id, chat_id, id);
  CREATE TABLE IF NOT EXISTS mini_app_memory (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE TABLE IF NOT EXISTS mini_app_files (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    row_id INTEGER REFERENCES mini_app_rows(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_files_app ON mini_app_files (app_id, id DESC);
  CREATE TABLE IF NOT EXISTS mini_app_events (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    row_id INTEGER REFERENCES mini_app_rows(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_events_app ON mini_app_events (app_id, id DESC);
  CREATE TABLE IF NOT EXISTS mini_app_runs (
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    automation TEXT NOT NULL,
    row_id INTEGER NOT NULL REFERENCES mini_app_rows(id) ON DELETE CASCADE,
    at BIGINT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (app_id, automation, row_id)
  );
  CREATE TABLE IF NOT EXISTS mini_app_drafts (
    id SERIAL PRIMARY KEY,
    app_id INTEGER NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
    row_id INTEGER REFERENCES mini_app_rows(id) ON DELETE SET NULL,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'dropped')),
    done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    done_at BIGINT,
    at BIGINT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS mini_app_drafts_app ON mini_app_drafts (app_id, status);
`);

// Drawing readings (drawingReadings.js): a floor plan read piece by piece for its rooms, sizes,
// doors and fittings, asked for in a project's chat or in a mini app. One row per reading; the
// same file read before is not read again.
await db.exec(`
  CREATE TABLE IF NOT EXISTS drawing_readings (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    mime TEXT,
    document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
    mini_app_id INTEGER REFERENCES mini_apps(id) ON DELETE CASCADE,
    mini_chat_id INTEGER REFERENCES mini_app_chats(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    progress TEXT,
    floors JSONB,
    markdown TEXT,
    spent NUMERIC NOT NULL DEFAULT 0,
    error TEXT,
    created_at BIGINT NOT NULL DEFAULT ${NOW},
    finished_at BIGINT
  );
  ALTER TABLE drawing_readings ADD COLUMN IF NOT EXISTS reader INTEGER NOT NULL DEFAULT 1; -- which version of the reader made it; an older one is read again
  CREATE INDEX IF NOT EXISTS drawing_readings_path ON drawing_readings (path, status);
  CREATE INDEX IF NOT EXISTS drawing_readings_app ON drawing_readings (mini_app_id, id DESC);
  CREATE INDEX IF NOT EXISTS drawing_readings_project ON drawing_readings (project_id, id DESC);
`);
