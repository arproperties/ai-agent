// How a reply reads, held by more than a line in the prompt (2026-12-14). The boss had asked for
// short answers and drafts with only his words in them; the rules went into the prompt on
// 29 November, at the end of some thousands of words of feature rules, and two weeks later 27 of
// his 55 answers in a day ran long and a one-line email took three tries. Two things here:
//   1. turnNote: the few rules that matter, beside the message itself, where they are followed.
//   2. offerGate: the "Want me to…?" at the end is taken off by the app, whatever the model does.
// scripts/boss-test.js puts his real questions through the chat and checks both.

/** Put after the person's message for this turn only; never saved, never shown. */
export function turnNote(name, { canDraft = false } = {}) {
  return '<app_note>\nFrom the app, not from the person. How to answer the message above:\n' +
    `- At most 4 short lines, about 50 words. Say the answer first; a yes/no question starts with Yes or No. ` +
    'Then only what they need to understand it. No headings, no tables, no list of side points, even if earlier answers in this chat were long.\n' +
    // Told only to be short, it also looked less: "no reply" after one search, with the email there.
    '- Short is the answer, not the work. Look as carefully as for a long one: if a search for a person or company finds nothing from them, search again by one word of the name, ' +
    'their email domain and the subject before you say there is nothing. When the question is what someone sent, said, added or agreed, read their newest email as well as the file: ' +
    'if the two differ, say both ("Yes, by email today; the offer itself still says none").\n' +
    // Short answers also agreed too fast: told "they only answered for the enforcement", Reem said yes
    // without opening the email, which names the appeal cases.
    '- When the message says what an email or a file says or leaves out, open it again and check before you agree. If it says something else, say so first, politely, with its words.\n' +
    '- Longer only if the message itself asks for more: "tell me more", "explain", a list, a plan, a comparison, a summary of many things, or a written document. Then about 120 words is plenty, and a document is one page unless they ask for a full one. Only what was asked for goes in.\n' +
    '- "Why did you…?" wants the reason in one or two sentences, and nothing redone.\n' +
    '- "Make it simple", "too much", "short": cut it to under half, in everyday words.\n' +
    '- Stop when the question is answered. Do not offer a next step.\n' +
    '- Most answers need no warning. Add one short line only for something that could really cost money or a legal right and that they have not been told in this chat.\n' +
    (canDraft
      ? `- When the message asks for an email: the email says only what ${name} told you to say, in 1 to 3 plain sentences, unless they ask for a full letter. ` +
        'Do not add reasons, conditions, deadlines or background they did not give you. Do not mention, answer or reject the other side\'s terms (no "not tied to…", no "instead of…"). ' +
        `What you suggested earlier in this chat is your idea, not ${name}'s instruction: leave it out unless they agreed to it. ` +
        'If they say "just" or "nothing else", the email is that one point alone. ' +
        'Write it with the tool first, and only then say, once and in one line, that the draft is ready; do not describe what is in it, they can see it. ' +
        'If something important is missing from it, say that in one line here, never in the email.\n'
      : '') +
    '</app_note>';
}

// An offer to do more, as a sentence of its own or after a dash. A question the agent needs
// answered ("Which unit?", "Should I send it to HR or to Legal?") is not one and stays.
const OFFER = /(?:^|[\n.!?)*_:]\s*|\s[—–-]+\s*)(?:\*\*|_)?(?:(?:do you |would you )?want me to|would you like me to|would you like a|want (?:a|it|this|that|them|one)\b(?=[^.?!\n]*\?)|i can (?:also )?(?:draft|write|prepare|send|make|redo)[^.?!\n]{0,80} now|tell me if you(?:'d| would)? (?:like|want)|let me know if you(?:'d| would)? (?:like|want|need)|(?:just )?say the word|if you(?:'d| would)? (?:like|want),? i can|i can (?:also )?[^.?!\n]{0,80} if you(?:'d| would)? (?:like|want))\b/gi;
const HOLD = 48; // long enough to hold any of the openings above while the rest of it arrives

/** Where the closing offer starts, or -1. It is one only when nothing but the offer follows. */
function offerAt(text) {
  for (const m of text.matchAll(OFFER)) {
    const lead = /^[\n.!?)*_:]/.test(m[0]) ? 1 : 0; // the full stop before it belongs to the answer
    const rest = text.slice(m.index + m[0].length);
    const end = rest.search(/[.?!](?=\s|\*|_|$)/);
    if (end < 0 || !/[^\s*_]/.test(rest.slice(end + 1))) return m.index + lead;
  }
  return -1;
}

/** The reply without its closing offer. A reply that is nothing else is left as it is. */
export function withoutOffer(text) {
  const at = offerAt(text);
  return at > 0 && text.slice(0, at).trim() ? text.slice(0, at).trimEnd() : text;
}

/**
 * The same while the reply streams, so an offer never shows and then vanishes: the last few
 * words, and anything that looks like an offer, wait until what follows settles it.
 */
export function offerGate(out) {
  let all = '';
  let sent = 0;
  const upTo = (n) => { if (n > sent) { out(all.slice(sent, n)); sent = n; } };
  return {
    push(t) {
      all += t;
      const at = offerAt(all);
      upTo(at >= 0 ? Math.min(at, all.length - HOLD) : all.length - HOLD);
    },
    /** The turn's text is over for now (a tool runs, or the reply is done): drop an offer or let the rest go. */
    end() {
      const kept = withoutOffer(all);
      if (kept.length > sent) upTo(kept.length);
      if (kept === all) upTo(all.length);
      all = ''; sent = 0;
    },
  };
}
