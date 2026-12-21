/** The few letters under an icon on a phone: "The Gates at Sour Lake" is "Sour Lake" there, and "Oak Court Apartments" is "Oak Court". */
export function shortName(name) {
  const full = String(name ?? '').trim();
  const at = /\s(?:at|of)\s+(.+)$/i.exec(full)?.[1];
  return at || full.replace(/\s+(apartment homes|apartments?|town ?homes?|townhouses?|homes|rentals)$/i, '').replace(/^the\s+/i, '') || full;
}
