// What the inspection screens share: the office's (components/Inspections.jsx) and the tenant's
// (components/portal/PortalInspection.jsx). A line is named "Kitchen · Countertops": its room and
// itself, as server/inspectionForm.js names them. An old inspection's lines have no room.

export const SEP = ' · ';
export const roomOf = (area) => (area.includes(SEP) ? area.slice(0, area.indexOf(SEP)) : '');
export const lineOf = (area) => (area.includes(SEP) ? area.slice(area.indexOf(SEP) + SEP.length) : area);

// What a line can be marked: [label, its colours].
export const RATES = {
  good: ['Good', 'bg-ok/15 text-ok'], fair: ['Fair', 'bg-warn/15 text-warn'], damaged: ['Damaged', 'bg-bad/15 text-bad'], none: ['Not here', 'bg-white/10 text-mute'],
  done: ['Done', 'bg-ok/15 text-ok'], pending: ['Pending', 'bg-warn/15 text-warn'],
};
export const CHOICES = (kind) => (kind === 'make_ready' ? ['done', 'pending'] : ['good', 'fair', 'damaged', 'none']);

/** The lines by room, in order: [[room, [line, …]], …]. */
export function byRoom(items) {
  const rooms = new Map();
  for (const it of items) { const r = roomOf(it.area); rooms.set(r, [...(rooms.get(r) || []), it]); }
  return [...rooms];
}

/**
 * A photo made small enough to send from a phone: a JPEG no wider or taller than `side`, turned the
 * right way up. One the browser cannot read is sent as it is.
 */
export async function smaller(file, side = 1600) {
  if (!/^image\//.test(file.type || 'image/') || file.type === 'image/gif') return file;
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, side / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => { c.toBlob(ok, 'image/jpeg', 0.82); });
    return blob ? new File([blob], `${(file.name || 'photo').replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' }) : file;
  } catch { return file; }
}
