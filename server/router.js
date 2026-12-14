import { db } from './db.js';
import { claude } from './ai.js';
import { FAST_MODEL } from './config.js';

const SYSTEM = `You route a user's message to the best agent on their personal AI team.
Never answer the message itself: only pick who should, with the pick_agent tool.
Rules:
- Pick the agent whose expertise, persona and files best match what the user needs right now.
- Judge attached files by their type and purpose, not by words that merely appear in them (an offer letter for an accountant job is an HR matter; a tenancy contract is a property matter).
- If the message continues the current topic (follow-ups like "make it shorter", "what about the second one?"), keep the current agent.
- Keep the current agent for anything that answers it, corrects it or acts on its last answer: "yes", "proceed", a name, a number, "cc Rona", "draft the email", "show me", "check again".
- Every agent can read and draft emails, make PDFs and keep to-dos, so asking for one of those is never a reason to switch.
- Switch only when the user plainly starts a different subject that another agent knows better.
- If nothing specific fits, pick the general assistant.`;

// A boss's chat went Reem → Architectural Engineer → Writer → Project Director in a few
// minutes, each one correcting the one before, over replies like "Cc Rona" and "Yes it is
// done". A short reply with nothing attached is a follow-up: it stays with who asked.
// A correction is a follow-up too, however it is worded: "No, take the PDF that's on the
// shelf" (8 words) went from the HR Manager who wrote the notice to the Facility Maintenance
// Engineer, who did not know which notice was meant (2026-11-30).
const CORRECTION = /^(no|nope|not|actually|instead|wait|rather|wrong|don'?t|do not)\b/i;
export const isFollowUp = (text, attachments = []) => {
  if (attachments.length) return false;
  const n = text.trim().split(/\s+/).filter(Boolean).length;
  return n <= 6 || (n <= 20 && CORRECTION.test(text.trim()));
};

// Asked for JSON in words, the fast model sometimes answered the boss's message instead, and the
// pick fell back to whoever was there (98 times in the live log by 2026-12-14). A tool it must
// call leaves it nothing else to say.
const PICK = {
  name: 'pick_agent',
  description: 'Say which agent should answer the new message.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'integer', description: 'The id of the agent, from TEAM.' },
      why: { type: 'string', description: 'Topic label shown to the user, 2-4 words, e.g. "Email drafting" or "Tenant rent issue".' },
    },
    required: ['id', 'why'],
  },
};
async function pick(prompt) {
  const res = await claude.messages.create({
    model: FAST_MODEL, max_tokens: 200, system: SYSTEM, tools: [PICK], tool_choice: { type: 'tool', name: PICK.name },
    messages: [{ role: 'user', content: prompt }],
  });
  return res.content.find((b) => b.type === 'tool_use')?.input ?? {};
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('router timeout')), ms))]);

/**
 * Filenames for the router prompt, so it can tell what each agent already holds.
 * Scoped to the calling user: an agent may be shared between users, but one user's
 * documents must never appear in another user's routing prompt.
 */
export async function teamDocuments(userId, agentIds) {
  if (!agentIds.length) return [];
  return db.prepare(`SELECT agent_id, name FROM documents
    WHERE user_id = ? AND agent_id IN (${agentIds.map(() => '?').join(',')})`)
    .all(userId, ...agentIds);
}

/**
 * Chooses which of the user's agents should answer.
 * Order: explicit "@Name" mention → only one agent → Claude Haiku router → fallback (current or first agent).
 */
// `byName` are agents never picked on their own - the master's private ones. They answer
// when @named, and keep a conversation they were named into until another agent is named.
// `caseKey`: the key of this chat's primary case, if it has one. Work on one case is never split
// across agents:
// - an agent bound to a case (agents.case_key) gets every chat about that case, and answers
//   nothing else - not picked for other chats, and not even when @named in another case's chat;
// - a case chat with no agent of its own goes to the case agent (handles_cases).
export async function pickAgent({ agents, byName = [], userId, text, attachments = [], recent, currentAgentId, caseKey = null }) {
  const lower = text.toLowerCase();
  const everyone = [...agents, ...byName];
  const mentioned = everyone.find((a) => lower.startsWith(`@${a.name.toLowerCase()}`));
  const bound = caseKey && everyone.find((a) => a.case_key === caseKey);
  if (bound) {
    const why = mentioned && mentioned.id !== bound.id ? `${bound.name} works on this case` : bound.id === currentAgentId ? null : 'Case chat';
    return { agent: bound, why };
  }
  // Another case's agent is never asked; one named in a chat with no case yet brings its case.
  const free = (a) => !a.case_key || (!caseKey && a === mentioned);
  if (mentioned && free(mentioned)) return { agent: mentioned, why: 'You asked for this agent' };
  const caseAgent = caseKey && everyone.find((a) => a.handles_cases && !a.case_key);
  if (caseAgent) return { agent: caseAgent, why: caseAgent.id === currentAgentId ? null : 'Case chat' };
  agents = agents.filter((a) => !a.case_key);
  byName = byName.filter((a) => !a.case_key);
  if (!agents.length && !byName.length) return { agent: everyone[0], why: null }; // nobody else to ask
  const kept = byName.find((a) => a.id === currentAgentId);
  if (kept || !agents.length) return { agent: kept || byName[0], why: null };

  const current = agents.find((a) => a.id === currentAgentId);
  const fallback = current || agents[0];
  if (agents.length === 1) return { agent: agents[0], why: null };
  if (current && isFollowUp(text, attachments)) return { agent: current, why: null };

  const docs = await teamDocuments(userId, agents.map((a) => a.id));
  const team = agents.map((a) => {
    const files = docs.filter((d) => d.agent_id === a.id).slice(0, 8).map((d) => d.name);
    return `- id=${a.id} · ${a.name}: ${a.persona.slice(0, 350).replace(/\s+/g, ' ')}${files.length ? ` · files: ${files.join(', ')}` : ''}`;
  }).join('\n');
  const convo = recent.slice(-4).map((m) => `${m.role === 'user' ? 'USER' : m.agent_name || 'ASSISTANT'}: ${m.content.slice(0, 240).replace(/\s+/g, ' ')}`).join('\n');

  const prompt = `TEAM:\n${team}\n\nCURRENT AGENT: ${current ? `id=${current.id} · ${current.name}` : 'none (new conversation)'}\n\n` +
    `RECENT CONVERSATION:\n${convo || '(none)'}\n\nNEW MESSAGE: ${text.slice(0, 1500) || '(no text)'}` +
    (attachments.length ? `\nATTACHED FILES:\n${attachments.map((a) => `- ${a.name}${a.snippet ? `: ${a.snippet.slice(0, 500).replace(/\s+/g, ' ')}` : ' (image)'}`).join('\n')}` : '');

  try {
    const { id, why } = await withTimeout(pick(prompt), 8000);
    const agent = agents.find((a) => a.id === Number(id));
    if (agent) return { agent, why: why || null };
  } catch (e) {
    console.warn('[router]', e.message);
  }
  return { agent: fallback, why: null };
}
