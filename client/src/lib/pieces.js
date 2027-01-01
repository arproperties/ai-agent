// A reply is read in pieces, each cut at a sentence end, where a short pause sounds
// natural anyway. A piece is played when all of it is there: so the first is short, to be
// heard soon, and every next one is made while the one before it plays.
const FIRST = 240, NEXT = 600;

export function splitForSpeech(text) {
  const out = [];
  let rest = text.trim();
  for (let most = FIRST; rest.length > most; most = NEXT) {
    const window = rest.slice(0, most);
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('\n'));
    const space = window.lastIndexOf(' ');
    // A sentence end reads best, a word break will do — and failing both, cut at
    // the limit: text with no spaces at all (a long URL, or a language that does
    // not space its words) must still be split rather than silently truncated.
    const at = sentence > most / 4 ? sentence + 1 : space > most / 2 ? space : most;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}
