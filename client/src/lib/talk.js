// What is said on a call to Riley, and what has to be looked up (client/src/lib/call.js has the line itself).
//
// The voice sends both sides as bits of text, and, when a question needs the business's own records, only a signal: "look
// this up". It does not say what. So the words are kept here, and what the person has said since the last question is what
// Riley is asked. Questions go one at a time: two at once could do the same thing twice.

const SETTLE = 450; // the last words of a question arrive a moment after the signal
const LATEST = 2200; // and after this nothing more is waited for
const SLOW = 9000; // quiet this long while something is looked up, and the voice says it is still at it
const PIECE = 1500; // one thing handed to the voice, in letters (its limit is 500 tokens)
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** An answer as it can be said: no document, drawing, table, mark or web address. */
export function sayable(reply) {
  return String(reply || '')
    .replace(/<!--\s*doc\s*-->[\s\S]*?(<!--\s*\/doc\s*-->|$)/gi, ' ')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    .replace(/^\s*\|.*$/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:[-*•]|#+)\s+/gm, '')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ').trim();
}

/** Two things said after each other come without a space between them: "Let me look." "It is rented." */
const joined = (a, b) => (/[.?!۔؟]$/.test(a) && /^\p{L}/u.test(b) ? `${a} ${b}` : a + b);

/** Long text in pieces the voice can take, cut where a sentence ends. */
export function pieces(text, max = PIECE) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    const end = Math.max(...['. ', '? ', '! ', '۔ ', '؟ '].map((m) => rest.lastIndexOf(m, max - 2)));
    const at = end > 0 ? end + 1 : rest.lastIndexOf(' ', max) > 0 ? rest.lastIndexOf(' ', max) : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...out, rest] : out;
}

/**
 * ask(question, heard) is Riley: it gives back { reply, error, acted }. tell(kind, lookup, text) hands something to the
 * voice: 'commentary' is said aloud, 'thinking' only known. onLines gets the call so far, onBusy whether something is
 * being looked up.
 */
export function makeTalk({ ask, tell, onLines = () => {}, onBusy = () => {}, me = 'You', settle = SETTLE, latest = LATEST, slow = SLOW }) {
  let lines = []; // { who: 'me' | 'riley', text, end }
  let said = ''; // everything the person has said
  let asked = 0; // how much of it has been asked
  let lastWord = 0;
  let waiting = 0;
  let queue = Promise.resolve();
  let over = false;

  /** A bit of what was said, by either side. Both can talk at once, so a bit goes to its own speaker's line. */
  const add = (who, text, start = 0, end = start) => {
    if (!text || over) return;
    if (who === 'me') { said += text; lastWord = Date.now(); }
    const last = lines.length - 1;
    const at = lines[last]?.who === who ? last : lines[last - 1]?.who === who && start - lines[last - 1].end < 1200 ? last - 1 : -1;
    lines = at < 0 ? [...lines, { who, text: text.trimStart(), end }] : lines.map((l, i) => (i === at ? { ...l, text: joined(l.text, text), end } : l));
    onLines(lines);
  };

  const heard = () => lines.slice(-24).map((l) => `${l.who === 'me' ? me : 'You'}: ${l.text.trim()}`).join('\n');

  const settled = async () => {
    const since = Date.now();
    while (!over && Date.now() - since < latest) {
      if (said.slice(asked).trim() && Date.now() - lastWord >= settle) return;
      await wait(60);
    }
  };

  const answer = async (lookup) => {
    await settled();
    if (over) return;
    const question = said.slice(asked).replace(/\s+/g, ' ').trim().slice(-1500);
    asked = said.length;
    if (!question) { tell('commentary', lookup, 'Nothing was heard clearly. Ask them to say it again.'); return; }
    const late = setTimeout(() => tell('commentary', lookup, 'Still looking, one moment.'), slow);
    let got;
    try { got = await ask(question, heard()); } catch (e) { got = { error: e.message }; } finally { clearTimeout(late); }
    if (over) return;
    const words = sayable(got?.reply);
    if (words) for (const p of pieces(words)) tell('commentary', lookup, p);
    else if (got?.acted || got?.reply) tell('commentary', lookup, 'It is ready in the chat, for them to look at.');
    else tell('commentary', lookup, `That did not finish: ${got?.error || 'no answer came'}. If it was to change something, they should look in the app before asking again.`);
  };

  /** The voice wants something looked up. */
  const lookUp = (lookup) => {
    waiting += 1; onBusy(true);
    queue = queue.then(() => answer(lookup)).catch(() => {}).finally(() => { waiting -= 1; if (!waiting) onBusy(false); });
    return queue;
  };

  return { add, lookUp, busy: () => waiting > 0, end: () => { over = true; } };
}
