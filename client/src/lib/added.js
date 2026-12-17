/** What a box says once `said` is added to it (components/TalkBox.jsx), no longer than it may be. */
export function added(now, said, { line = false, most = 0 } = {}) {
  const words = line ? said.replace(/\s+/g, ' ') : said;
  const whole = !now || /\s$/.test(now) ? now + words : `${now} ${words}`;
  return most > 0 ? whole.slice(0, most) : whole;
}
