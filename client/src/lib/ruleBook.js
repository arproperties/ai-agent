// The renewals rule book is one free-text box the master types in. This reads it back into
// parts so the page can show the numbers worked out: a heading line ("1br", "2 BHK", "Studio")
// starts a unit type, a line like "Chiller fee (5000 to 7000) + vat" is a fee (VAT is 5%), a
// line about RERA is the rent, and anything else is a rule to read, shown as written.

export const VAT = 0.05;

const HEADING = /^\s*(studio|(\d+)\s*(?:br|bhk|bed(?:room)?s?))\s*:?\s*$/i;
const NUM = '(\\d[\\d,]*(?:\\.\\d+)?)';
const FEE = new RegExp(`^(.*?)[\\s:(\\-–]*${NUM}\\s*(?:(?:to|-|–)\\s*${NUM})?\\s*\\)?\\s*(\\+\\s*(?:5\\s*%\\s*)?vat)?\\s*\\.?$`, 'i');
const num = (s) => Number(String(s).replace(/,/g, ''));

const keyOf = (m) => (m[2] ? `${Number(m[2])}br` : 'studio');

/** The unit type a lease's rule book part is under: "studio", "1br", "2br"… or null. */
export function unitKey(unitType, bedrooms) {
  if (/studio/i.test(unitType || '')) return 'studio';
  const n = Number(bedrooms) || Number((String(unitType || '').match(/\d+/) || [])[0]);
  return n ? `${n}br` : null;
}

function row(line) {
  const t = line.trim();
  const fee = t.match(FEE);
  if (fee && fee[1].trim() && !/^(if|when|try|for|only|never|always)\b/i.test(fee[1].trim())) {
    const min = num(fee[2]);
    const max = fee[3] ? num(fee[3]) : min;
    return { kind: 'fee', label: fee[1].replace(/[\s:(\-–]+$/, '').trim(), min, max, vat: !!fee[4] };
  }
  if (/rera/i.test(t) && /rent/i.test(t) && t.length < 60) return { kind: 'rent', label: t };
  return { kind: 'note', text: t };
}

/** { sections: [{ key, title, rows }], general: [rows before any heading] } */
export function parseRuleBook(text) {
  const sections = [];
  const general = [];
  let at = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const h = line.match(HEADING);
    if (h) { at = { key: keyOf(h), title: line.trim(), rows: [] }; sections.push(at); continue; }
    (at ? at.rows : general).push(row(line));
  }
  return { sections, general };
}

/** A rule like "if the rent is under 50,000…": the amount, so the page can say whether it applies. */
export const underAmount = (text) => {
  const m = String(text || '').match(/(?:under|below|less than)\s*(?:aed\s*)?(\d[\d,]*)/i);
  return m ? num(m[1]) : null;
};

export const withVat = (n, vat) => (vat ? Math.round(n * (1 + VAT) * 100) / 100 : n);
