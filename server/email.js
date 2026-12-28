import { outlookAccount, outlookTools } from './outlook.js';
import { imapAccount, imapTools, imapActions, replySubject, emailFile } from './imap.js';
import { createDraft, getDraft, withdrawDraft, draftOut, logAction, listDrafts } from './drafts.js';
import { kick } from './outbox.js';
import { gather, discard } from './draftFiles.js';
import { checkAddresses } from './addressBook.js';
import { externalId } from './access.js';

// The tool surface the agents see. Reading works against an IMAP mailbox or Outlook.
// Acting works against IMAP only, and only when its owner has turned it on — the write
// tools are not described-and-refused, they are absent, because an agent cannot be talked
// into using a tool it was never given.

export const EMAIL_READ_TOOLS = [
  {
    name: 'search_email',
    description: "Search or list emails in the user's mailbox. Returns up to `limit` messages with id, date, sender, subject and a short preview. " +
      'Leave query empty to list the latest emails; those the user already replied to are left out (a search marks them ALREADY REPLIED). ' +
      'Use read_email with an id to read the full message.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, a person, company or email address. Empty = latest emails.' },
        folder: { type: 'string', enum: ['inbox', 'sent', 'all'], description: 'Default: inbox and sent when searching, inbox when listing.' },
        unread_only: { type: 'boolean' },
        include_replied: { type: 'boolean', description: 'Listing the inbox leaves out emails the user has already replied to. ' +
          'Set true only when they ask about replied emails or which ones they answered.' },
        since: { type: 'string', description: 'Only emails received on or after this date (YYYY-MM-DD).' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Default 10.' },
      },
    },
  },
  {
    name: 'read_email',
    description: 'Read one email in full (recipients, body text and attachment names) by the id from search_email. ' +
      'To read what is inside an attachment, use read_attachment.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'read_attachment',
    description: 'Read the contents of one file attached to an email: PDF (including scanned ones), Word (.docx), Excel (.xlsx/.xls/.ods), PowerPoint (.pptx), OpenDocument, RTF, attached emails (.eml/.msg), ZIPs, text/CSV and images (including iPhone HEIC). ' +
      'Takes the email id from search_email and the attachment name as read_email listed it. Returns the text of the file. ' +
      'It only reads: nothing is saved, and the email is not marked as read.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The id of the email, exactly as search_email gave it.' },
        name: { type: 'string', description: 'The attachment file name. May be left out when the email has only one attachment.' },
      },
      required: ['id'],
    },
  },
];

// The file itself under the reply, to tap and open (2026-11-30): before, Reem could only read
// an attachment out, and "can it open the file directly?" had no answer. IMAP mailboxes only.
export const SHOW_ATTACHMENT = {
  name: 'show_attachment',
  description: 'Put a file attached to an email under your reply, so the user can open or download it with one tap. ' +
    'Use it whenever they ask to open, see, show, get or download an attachment or "the file" in an email. ' +
    'Takes the email id from search_email and the attachment name as read_email listed it. Nothing is saved or sent. ' +
    'Then say in one line which file it is; do not tell them to open their mailbox.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The id of the email, exactly as search_email gave it.' },
      name: { type: 'string', description: 'The attachment file name. May be left out when the email has only one attachment.' },
    },
    required: ['id'],
  },
};

const ATTACHMENTS = {
  type: 'array',
  description: 'Files to attach. Each is one of the user\'s saved files (their Shelf, including any file they attached in this chat) ' +
    'by its file name, or — with email_id — a file that came attached to an email, to send it on. Only attach what the user asked for. ' +
    'Size is never a reason to refuse or to ask for Dropbox/OneDrive or a split Zip: files too big for the email go out ' +
    'automatically as a download link in it (valid 30 days), so always attach the file.',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The file name, exactly as listed.' },
      email_id: { type: 'string', description: 'Only for a file attached to an email: the id of that email from search_email.' },
    },
    required: ['name'],
  },
};

// Drafts are plain text, but rows with "|" between cells go out as a real table (emailTable.js).
const TABLE_HINT = 'For a table, write one row per line with " | " between the cells, header row first, ' +
  'every row the same number of cells, no "---" lines and no other Markdown; it is sent as a proper table.';
const MESSAGE_ID = { type: 'string', description: 'The id of an email, exactly as search_email gave it (for example "INBOX:1423").' };

/**
 * Who a reply goes to. The mailbox's own address is dropped — answering yourself is never
 * what was meant — and when that empties the list (a reply to something you sent), the
 * original recipients are the right audience instead.
 */
export function replyRecipients(original, myAddress) {
  const mine = String(myAddress || '').trim().toLowerCase();
  const norm = (list) => [...new Set((list || []).map((a) => String(a).trim().toLowerCase()).filter(Boolean))];
  const from = norm(original.from).filter((a) => a !== mine);
  if (from.length) return from;
  return norm(original.to).filter((a) => a !== mine);
}

/**
 * Who a reply copies in. A reply keeps everyone who was on the email — the other people it
 * went to and its Cc — so nobody silently drops off the conversation; only the sender-only
 * reply the user asks for leaves them out. Yourself and anyone already in To are never
 * repeated, and extra people the agent adds come after.
 */
export function replyCc(original, myAddress, to = [], extra = [], { all = true } = {}) {
  const skip = new Set([myAddress, ...to].map((a) => String(a || '').trim().toLowerCase()));
  const kept = all ? [...(original.to || []), ...(original.cc || [])] : [];
  const out = [];
  for (const a of [...kept, ...(extra || [])]) {
    const v = String(a || '').trim().toLowerCase();
    if (v && !skip.has(v)) { skip.add(v); out.push(v); }
  }
  return out;
}

// "Send it tomorrow at 9": Reem only fills in the time on the card. The person still taps
// Send later (or Send now) themselves; nothing is booked from the chat alone.
const SEND_AT = {
  type: 'string',
  description: 'Only when the user asks for the email to go at a set time ("send it tomorrow at 9am"): that moment in Dubai time, ' +
    'as "YYYY-MM-DD HH:MM" (24-hour). It is shown on the card for them to confirm; leave it out to send when they approve.',
};

/** "2026-12-30 09:00" in Dubai (UTC+4, no daylight saving) → epoch seconds, or null. */
export function dubaiSendAt(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/.exec(String(value || '').trim());
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 4, +m[5]) / 1000;
  return Number.isFinite(t) ? t : null;
}

// A changed draft is a new draft: the old one is taken back so only one is left waiting.
const REPLACES = {
  type: 'integer',
  description: 'When this is a corrected version of a draft still waiting for approval, its id. That draft is withdrawn, so only the new one is left to approve.',
};

export const EMAIL_WRITE_TOOLS = [
  {
    name: 'create_draft',
    description: 'Write a new email and show it to the user for approval. This does NOT send it: the user sees the draft ' +
      'and taps Approve or Reject, and only then does it go out. Say in your reply that you have written a draft and it is waiting for them. ' +
      'To answer an email that already exists, use reply_email instead so it threads.',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'array', items: { type: 'string' }, description: 'Recipient email addresses.' },
        cc: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string', description: 'Plain text. No Markdown — this goes out as an email, not a chat message. ' + TABLE_HINT },
        in_reply_to: { ...MESSAGE_ID, description: 'Optional: an email this is a reply to, so it threads. Prefer reply_email.' },
        attachments: ATTACHMENTS,
        replaces: REPLACES,
        send_at: SEND_AT,
      },
      required: ['to', 'body'],
    },
  },
  {
    name: 'reply_email',
    description: 'Write a reply to an existing email, correctly threaded onto it, and show it to the user for approval. ' +
      'This does NOT send it — the user must tap Approve. Recipients and subject are taken from the original, and ' +
      'everyone who was on it (its To and Cc) stays copied in, like Reply All; use cc to add anyone else, and set ' +
      'reply_all to false only when the user wants to answer the sender alone.',
    input_schema: {
      type: 'object',
      properties: {
        message_id: MESSAGE_ID, body: { type: 'string', description: 'Plain text. ' + TABLE_HINT },
        cc: { type: 'array', items: { type: 'string' }, description: 'Extra people to copy in, beyond those already on the email.' },
        reply_all: { type: 'boolean', description: 'Default true: keep everyone already on the email. False answers the sender alone.' },
        attachments: ATTACHMENTS, replaces: REPLACES, send_at: SEND_AT,
      },
      required: ['message_id', 'body'],
    },
  },
  {
    name: 'send_email',
    description: 'Submit a draft you created earlier for sending. It still cannot go out until the user has approved it — ' +
      'if they have not yet, this simply reports that it is waiting for them. You never need to call this straight after ' +
      'create_draft or reply_email: an approved draft sends itself.',
    input_schema: {
      type: 'object',
      properties: { draft_id: { type: 'integer', description: 'The draft id returned by create_draft or reply_email.' } },
      required: ['draft_id'],
    },
  },
  {
    name: 'mark_read',
    description: 'Mark one email as read. Takes effect immediately and can be undone with mark_unread.',
    input_schema: { type: 'object', properties: { message_id: MESSAGE_ID }, required: ['message_id'] },
  },
  {
    name: 'mark_unread',
    description: 'Mark one email as unread, for example to leave it for the user to deal with. Takes effect immediately.',
    input_schema: { type: 'object', properties: { message_id: MESSAGE_ID }, required: ['message_id'] },
  },
  {
    name: 'move_email',
    description: 'File one email into another folder of the mailbox. Takes effect immediately and can be undone by moving it back. ' +
      'If the folder does not exist the error lists the folders that do.',
    input_schema: {
      type: 'object',
      properties: { message_id: MESSAGE_ID, folder: { type: 'string', description: 'The folder name as the user would say it, e.g. "Archive".' } },
      required: ['message_id', 'folder'],
    },
  },
];

/** The label the chat screen shows while a tool is running. */
export function statusFor(name, input = {}) {
  const q = String(input.query || '').slice(0, 60);
  switch (name) {
    case 'read_email': return 'Reading an email…';
    case 'read_attachment': return input.name ? `Reading ${String(input.name).slice(0, 60)}…` : 'Reading an attachment…';
    case 'show_attachment': return 'Getting the file…';
    case 'search_email': return q ? `Searching your email: “${q}”` : 'Checking your inbox…';
    case 'create_draft': return 'Writing a draft…';
    case 'reply_email': return 'Writing a reply…';
    case 'send_email': return 'Checking a draft…';
    case 'mark_read': return 'Marking an email as read…';
    case 'mark_unread': return 'Marking an email as unread…';
    case 'move_email': return input.folder ? `Filing an email in ${String(input.folder).slice(0, 40)}…` : 'Filing an email…';
    default: return 'Working on your email…';
  }
}

// ctx: { agentId, conversationId, onDraft, canAddAddress } — onDraft puts the approval card in the chat
// as the draft is written, rather than making the user go and look for it.
// A subject without its Re:/Fw: prefixes, for telling whether two drafts are the same email.
const bareSubject = (s) => String(s || '').replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, '').trim().toLowerCase();

function writeTools(ctx) {
  const show = (d) => { ctx.onDraft?.(draftOut(d)); return d; };
  const waiting = (d) => `Draft ${d.id} is written and is now in front of ${ctx.userName || 'the user'} with Approve and Reject buttons. ` +
    'It has NOT been sent and you cannot send it — tell them it is ready for them to approve.' +
    (d.send_at ? ` The card is set to send it at ${new Date(d.send_at * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} Dubai time once they tap Send later; it is not booked until they do.` : '') +
    (d.attachments ? ` Attached: ${JSON.parse(d.attachments).map((a) => a.filename + (a.link ? ' (too big to attach, so it goes as a download link in the email, valid 30 days)' : '')).join(', ')}.` : '');

  // Marking and moving happen without anyone tapping anything, so the log is the only
  // record that they happened at all — and the only way a user finds out that an email
  // telling the agent to file everything away was obeyed. Failures are recorded too: a
  // refusal is as much a thing that happened as a success.
  const act = async (userId, action, target, fn) => {
    try {
      const out = await fn();
      await logAction(userId, { agentId: ctx.agentId, action, target });
      return out;
    } catch (e) {
      await logAction(userId, { agentId: ctx.agentId, action, target, ok: false, error: e.message });
      throw e;
    }
  };

  // The files are copied before the draft exists, so a draft that is then refused (a bad
  // address, say) must not leave its copies behind.
  const draftWith = async (userId, wanted, fields) => {
    const attachments = await gather(userId, wanted);
    try {
      return await createDraft(userId, { ...fields, attachments });
    } catch (e) {
      discard({ attachments: JSON.stringify(attachments) });
      throw e;
    }
  };

  const drafted = (userId, d) =>
    logAction(userId, { agentId: ctx.agentId, action: 'draft', draftId: d.id, recipients: d.to_addrs, target: d.reply_to_id });

  // A new draft to the same people, in the same chat, while one is still waiting is a
  // correction of it, even when the agent forgets to say so: it asked the boss to "reject
  // the earlier draft" by hand (2026-11-30). The older one is withdrawn, as replaces would.
  const sameTo = (a, b) => JSON.stringify([...a].map((x) => String(x).trim().toLowerCase()).sort())
    === JSON.stringify([...b].map((x) => String(x).trim().toLowerCase()).sort());
  const earlier = async (userId, to, replaces) => {
    if (replaces || !ctx.conversationId) return replaces;
    const waitingNow = await listDrafts(userId, { conversationId: ctx.conversationId, status: 'pending' });
    return waitingNow.find((d) => sameTo(JSON.parse(d.to_addrs || '[]'), to || []))?.id ?? null;
  };

  // Drafts and emails are both numbered, and the agent once redid "draft 1217" by replying to
  // email INBOX:1217, an unrelated email, so the letter went into that thread (2026-12-07).
  // An email id whose number is a draft in this chat that is not itself a reply to that email
  // is that mix-up, and is refused with what to do instead.
  const notADraftNumber = async (userId, id) => {
    const m = /^INBOX:(\d+)$/i.exec(String(id || '').trim());
    if (!m || !ctx.conversationId) return;
    const d = await getDraft(userId, Number(m[1]));
    if (!d || Number(d.conversation_id) !== Number(ctx.conversationId) || d.reply_to_id === String(id).trim()) return;
    throw new Error(`${id} is not an email: ${m[1]} is the number of draft ${m[1]} in this chat. ` +
      `To redo that draft, call create_draft (or reply_email with the id of the email it answers, from search_email) and pass replaces: ${m[1]}.`);
  };

  // Taken back only once its replacement exists: a corrected draft that fails to write
  // leaves the old one waiting, rather than nothing.
  const replace = async (userId, oldId) => {
    if (!oldId) return '';
    const old = await withdrawDraft(userId, oldId);
    if (!old) return ` Draft ${oldId} was not withdrawn: it is no longer waiting, so the user may still see it.`;
    show(old);
    return ` Draft ${oldId} has been withdrawn, so only this one is waiting.`;
  };

  return {
    create_draft: async (userId, { to, cc, subject, body, in_reply_to, attachments, replaces: asked, send_at }) => {
      const replaces = await earlier(userId, to, asked);
      // The company's list of real mailboxes is not checked for, or named to, someone external.
      if (!await externalId(userId)) await checkAddresses([...(to || []), ...(cc || [])], { canAdd: ctx.canAddAddress });
      const acc = await imapAccount(userId);
      // in_reply_to is optional here and best-effort: a draft that cannot be threaded is
      // still a draft worth showing, so a failed lookup loses the headers, not the email.
      if (in_reply_to) await notADraftNumber(userId, in_reply_to);
      let thread = in_reply_to ? await imapActions.original(userId, in_reply_to).catch(() => null) : null;
      // A "Re: …" with no id is the agent answering an email whose id it no longer has (chat
      // history keeps only words). Without the headers it would open a new thread on the
      // other side, so the email it answers is found by subject and recipient instead.
      let replyToId = in_reply_to ?? null;
      // A correction of a reply ("add the Cc", "change a line") is often written as a fresh
      // draft. It must stay a reply: without the old draft's headers it lands on the other
      // side as a separate email, so the thread and subject are taken from the draft it replaces.
      // Only when the subject says it is the same email, though: a draft given a subject of its
      // own is a new email: a letter was once threaded under an unrelated
      // email because the bad draft it replaced was threaded there (2026-12-07).
      const prev = !thread && replaces ? await getDraft(userId, Number(replaces)) : null;
      if (prev?.in_reply_to && (!String(subject || '').trim() || bareSubject(subject) === bareSubject(prev.subject))) {
        thread = { messageId: prev.in_reply_to, refs: prev.refs };
        replyToId = prev.reply_to_id;
        if (!/^\s*re\s*:/i.test(subject || '')) subject = prev.subject;
      }
      if (!thread && /^\s*re\s*:/i.test(subject || '')) {
        const found = await imapActions.findThread(userId, { to, subject }).catch(() => null);
        if (found) { thread = found; replyToId = found.id; }
      }
      const d = show(await draftWith(userId, attachments, {
        agentId: ctx.agentId, conversationId: ctx.conversationId,
        to, cc, subject, body, from: acc?.email ?? null,
        inReplyTo: thread?.messageId ?? null, refs: thread?.refs ?? null, replyToId,
        sendAt: dubaiSendAt(send_at),
      }));
      await drafted(userId, d);
      return waiting(d) + await replace(userId, replaces);
    },

    reply_email: async (userId, { message_id, body, cc, reply_all, attachments, replaces: asked, send_at }) => {
      await notADraftNumber(userId, message_id);
      if (!await externalId(userId)) await checkAddresses(cc, { canAdd: ctx.canAddAddress });
      const o = await imapActions.original(userId, message_id);
      const acc = await imapAccount(userId);
      const to = replyRecipients(o, acc.email);
      const replaces = await earlier(userId, to, asked);
      // Only the extra people are checked against the address book (above): those already on
      // the email are whoever wrote to us, not addresses the agent made up.
      const allCc = replyCc(o, acc.email, to, cc, { all: reply_all !== false });
      const d = show(await draftWith(userId, attachments, {
        agentId: ctx.agentId, conversationId: ctx.conversationId,
        to, cc: allCc,
        subject: replySubject(o.subject),
        body, from: acc.email,
        inReplyTo: o.messageId, refs: o.refs, replyToId: message_id,
        sendAt: dubaiSendAt(send_at),
      }));
      await drafted(userId, d);
      return `${waiting(d)} It is threaded onto “${o.subject || '(no subject)'}”.${await replace(userId, replaces)}`;
    },

    send_email: async (userId, { draft_id }) => {
      const d = await getDraft(userId, Number(draft_id));
      if (!d) throw new Error(`No draft with id ${draft_id}. Use the id create_draft or reply_email gave you.`);
      switch (d.status) {
        case 'pending': return `Draft ${d.id} is waiting for the user to tap Approve. It will go out the moment they do — there is nothing more for you to do.`;
        case 'approved':
          if (d.send_at && d.send_at > Date.now() / 1000) return `Draft ${d.id} is booked to go at the time the user picked; it sends itself then.`;
          kick(); return `Draft ${d.id} is approved and queued; it will be sent shortly.`;
        case 'sending': return `Draft ${d.id} is approved and is going out now.`;
        case 'sent': return `Draft ${d.id} has already been sent.`;
        default: return `Draft ${d.id} was ${d.status} and cannot be sent. Write a new one if the user asks.`;
      }
    },

    mark_read: (userId, { message_id }) =>
      act(userId, 'mark_read', message_id, () => imapActions.markSeen(userId, message_id, true)),
    mark_unread: (userId, { message_id }) =>
      act(userId, 'mark_unread', message_id, () => imapActions.markSeen(userId, message_id, false)),
    // target carries both ends of the move: which email, and where it went.
    move_email: (userId, { message_id, folder }) =>
      act(userId, 'move_email', `${message_id} → ${folder}`, () => imapActions.moveMessage(userId, message_id, folder)),
  };
}

/**
 * The name an email from this address is signed with: amran@x.com → Amran,
 * mary.grace@x.com → Mary Grace. It follows the sending address, so changing the
 * connected mailbox changes the sign-off with it.
 */
export const senderName = (address) => String(address || '').split('@')[0]
  .split(/[._-]+/).filter((w) => /[a-z]/i.test(w))
  .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');

/** The user's connected mailbox (IMAP first, then Outlook), or null when none is connected. */
export async function connectedMailbox(userId, ctx = {}) {
  const imap = await imapAccount(userId);
  const acc = imap || (await outlookAccount(userId));
  if (!acc) return null;

  // Outlook stays read-only: sending through Graph is a separate integration with its own
  // consent. An Outlook mailbox therefore never gets the write tools, whatever is stored.
  const canWrite = !!(imap && imap.can_write && imap.smtp_host);
  // Showing an attachment only checks it is there; the app fetches it again when it is tapped.
  const showAttachment = async (userId, { id, name }) => {
    const f = await emailFile(userId, { id, name });
    ctx.onAttachment?.({ email: { id: String(id), name: f.name }, name: f.name, mime: f.mimetype || '', size: f.buffer?.length || 0 });
    return `Shown under your reply: ${f.name}. It opens with one tap.`;
  };
  const tools = imap ? { ...imapTools, show_attachment: showAttachment, ...(canWrite ? writeTools(ctx) : {}) } : outlookTools;

  return {
    address: acc.email || 'connected mailbox',
    canWrite,
    definitions: [...EMAIL_READ_TOOLS, ...(imap ? [SHOW_ATTACHMENT] : []), ...(canWrite ? EMAIL_WRITE_TOOLS : [])],
    status: statusFor,
    // runs one tool_use block and returns its tool_result
    run: async (block) => {
      try {
        const fn = tools[block.name];
        if (!fn) throw new Error(`Unknown tool ${block.name}`);
        return { type: 'tool_result', tool_use_id: block.id, content: await fn(userId, block.input || {}) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: block.id, content: e.message, is_error: true };
      }
    },
  };
}
