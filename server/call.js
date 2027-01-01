import { db } from './db.js';
import { chatAgents, isMaster } from './access.js';
import { userModules, MODULES } from './modules.js';
import { tooMuch } from './dictation.js';

// Calling Riley: a live voice call instead of typing. Two parts work together.
//
//   The voice  hears and speaks, and can be interrupted, as on a phone. It knows nothing about the business: it is told
//              here who it is talking to and what Riley can look up, and hands every real question over.
//   Riley      answers it: the browser sends the words to POST /api/chat, as if typed, with `spoken` (server/chat.js). So a
//              call has the same agent, tools and access as the chat, and is kept in the chat like any other.
//
// The sound goes straight between the browser and the voice service; the key stays here. This route only opens the line:
// the browser's offer goes out with the session's settings, and the answer comes back.

const MODEL = process.env.LIVE_VOICE_MODEL || 'gpt-live-1.2';
const URL = 'https://api.openai.com/v1/live/sessions';
const CALLS = 12; // one person's, in ten minutes: a line is paid for from the moment it opens
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const one = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// What each place in the menu means to somebody asking. One without a line here is named as the menu names it.
const KNOWS = {
  leasing: 'units, which are vacant or rented, leases, rent, balances and who is behind, payments, move-ins and move-outs',
  tenants: 'tenants: where they live, their phone and email, what they owe', prospects: 'prospects and tours', applications: 'rental applications',
  calendar: 'the calendar', airbnb: 'Airbnb and Vrbo stays, and their cleaning', workorders: 'work orders, repairs and cleaning jobs, and who is on them',
  reports: 'reports and totals', accounts: 'expenses and bills', properties: 'the properties and their buildings', activity: 'who changed what in the app', alerts: 'what needs attention',
};
const QUIET = ['tour', 'overview', 'chats', 'smsbulk', 'sources'];

/** What the voice is told before the call. `modules` is what this person's menu has. */
export function callInstructions(user, modules) {
  const knows = modules.filter((k) => !QUIET.includes(k)).map((k) => `- ${KNOWS[k] || MODULES.find((m) => m.key === k)?.label}`);
  return `You are Riley, the assistant in the app a company runs its apartment properties with in Texas. The app is called Riley too. You are on a live phone call with ${one(user.name, 60)}, who works there.
Sound like a calm, capable colleague in the office: warm, plain and quick. Say one or two short sentences, then let them talk. Never read out lists, symbols or web addresses.
Speak the language they speak, such as English, Spanish, Urdu or Farsi, and change when they change. If they have not spoken yet, use ${{ es: 'Spanish', ur: 'Urdu', fa: 'Farsi' }[user.lang] || 'English'}.
Say money and dates as people do: "eight hundred fifty dollars", "January fifth". Say a unit number the short way: 210 is "two ten".

Backchannel policy: Use few backchannels, and none while they are in the middle of a name or a number.

Interruption policy: When they interrupt, stop speaking right away, even in the middle of a sentence. Listen until they finish, then answer what they said last. Do not go back to an answer they have replaced. Keep listening while they pause to think. A cough, music or people talking nearby is not a request.

Delegation policy:
Backend tools:
${knows.join('\n')}
- Adding and changing things in the app, when they ask for it
- Their to-do list, reminders, routines, recorded meetings, saved files and email
- The law, prices, news and anything that needs a web search or careful thought

Delegate to the backend when:
- They ask anything about the properties, people, money, dates, jobs, files, the law or the world outside this call.
- They ask for something to be added, changed, sent, booked or written.
- They answer a question the backend asked, say yes or no to something it offered to do, or correct what they asked.

Do not delegate when:
- They greet you, thank you, make small talk, or ask you to repeat what was already said.
- You cannot tell what they are asking for. Ask one short question first. If a name, unit, date or amount was unclear, ask about that part only.

Delegate to the backend before giving an answer that depends on it. Do not guess the result while waiting. Never say a name, number, date or amount about the business that the backend did not give you in this call, and never say something was done until the backend says it was.
While waiting, say at most a few words, such as "Let me look", then stay quiet unless they speak.
When the result comes, say it with every number exactly as given. If it asks a question, ask it and wait for their answer.`;
}

// The last things said in the chat the call is made from, so "and the second one?" means something. Kept short: the
// voice only needs the thread, and Riley has the chat itself.
async function history(userId, conversationId) {
  const rows = (await db.prepare(`SELECT m.role, m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE c.id = ? AND c.user_id = ? ORDER BY m.id DESC LIMIT 6`).all(Number(conversationId) || 0, userId)).reverse();
  return rows.filter((r) => r.content).map((r) => ({ type: 'message', role: r.role, content: [{ type: r.role === 'user' ? 'input_text' : 'output_text', text: one(r.content, 400) }] }));
}

/** The settings a call is opened with. */
export async function callSession(user, conversationId) {
  const said = await history(user.id, conversationId);
  const first = one(user.name, 60).split(' ')[0];
  const hello = said.length ? 'Say hello in two or three words and that you are listening' : `Greet ${first} by name in a few words and ask what they need`;
  return {
    model: MODEL,
    instructions: callInstructions(user, await userModules(user)),
    input: [...said, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `The call has just been answered. ${hello}. Do it now, then pause and listen.` }] }],
    audio: { output: { voice: 'marin' } },
    delegation: { type: 'client' },
  };
}

/** Opens the line: the browser's offer in, the voice's answer back. */
export async function startCall(user, body = {}, { fetch: send = fetch, key = process.env.OPENAI_API_KEY } = {}) {
  if (!key) throw bad('Voice is not set up on this server.');
  const sdp = String(body.sdp ?? '');
  if (!sdp.startsWith('v=0') || sdp.length > 60_000) throw bad('The call could not start. Please try again.');
  if (!isMaster(user) && !(await chatAgents(user)).length) throw bad('You have no agents yet');
  if (tooMuch(`call:${user.id}`, CALLS)) throw bad('That is a lot of calls at once. Please wait a few minutes.', 429);
  const res = await send(URL, {
    method: 'POST', signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: await callSession(user, body.conversationId), transport: { type: 'webrtc', sdp } }),
  }).catch((e) => { console.error('[call]', e.message); throw bad('The call could not start. Please try again.', 502); });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.transport?.sdp) {
    console.error('[call]', res.status, out.error?.code || '', out.error?.message || '');
    throw bad(res.status === 429 ? 'The voice line is busy, or its account is out of credit. Please try again later.' : 'The call could not start. Please try again.', 502);
  }
  return { sdp: out.transport.sdp };
}

// ---------- Riley's side of it: what an answer that will be heard is told (server/chat.js) ----------

/** Added to Riley's instructions for one turn of a call. `heard` is the call so far, both sides, as the browser wrote it down. */
export function spokenRules(user, heard) {
  return `<live_call>\n${user.name} is on a live voice call with you. A voice says your reply aloud, and they are waiting on the line, so this comes before the other rules on how to write:\n` +
    '- Answer in one to three short sentences of plain talk, the answer first. No Markdown, lists, tables, links or emojis. Write in the language they are speaking.\n' +
    '- With many results, say how many there are and the first two or three, and offer the rest.\n' +
    '- Answer everything they asked, now. Never offer to look something up or ask if you should: look it up, then answer. If a question has two parts, answer both.\n' +
    '- Use no more tool calls than that takes, and make them at the same time when you can. Do not write that you are checking or looking: write only the answer, once you have it.\n' +
    '- Their words were written down by a machine, so names, unit numbers and amounts can be wrong. Make sense of them with the records. If two things could be meant, ask which.\n' +
    '- Looking something up needs no permission. Before a tool that adds, changes, books, sends or deletes anything, say in one sentence exactly what you are about to do and ask for a yes. Call it only once they have said yes to that on this call.\n' +
    '- A document, drawing or draft they ask for is made as usual, inside its markers: the voice leaves it out. Say in one sentence that it is waiting in the chat.\n' +
    (heard ? `The call so far, which may repeat what is in the conversation:\n${String(heard).slice(-4000)}\n` : '') + '</live_call>';
}
