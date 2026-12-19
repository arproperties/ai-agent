import { saifsysKit } from './saifsys/index.js';
import { leaseKit } from './leases.js';
import { EMAIL_READ_TOOLS } from './email.js';
import { imapAccount, imapTools } from './imap.js';

// The READ-ONLY kits a person's own agents (myAgents.js) look things up with: their mailbox,
// saifsys and the leases. No email write tools and no saifsys actions, so an agent can find and
// read but never send, book, change or delete anything.

/** The mailbox, reading only. */
async function emailKit(user) {
  if (!(await imapAccount(user.id))) return null;
  return {
    definitions: EMAIL_READ_TOOLS,
    run: async (block) => {
      try {
        const fn = imapTools[block.name];
        if (!fn) throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content: await fn(user.id, block.input || {}) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}

/** The reading tools for these sources. Missing ones are listed, not faked. */
export async function kitsFor(sources, user) {
  const want = new Set(sources);
  const made = {
    email: want.has('email') ? await emailKit(user) : null,
    saifsys: want.has('saifsys') ? await saifsysKit(user) : null,
    leases: want.has('leases') ? await leaseKit(user) : null,
  };
  const kits = Object.values(made).filter(Boolean);
  const missing = [...want].filter((s) => !made[s]);
  return { kits, missing };
}
