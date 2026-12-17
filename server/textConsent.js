import { db } from './db.js';
import { agreedToTexts, agreedToOffers } from './applicationForm.js';

// Who has said yes to texts. There are two kinds, each with a yes of its own:
//   texts   about their own application, tour, lease, rent and repairs (TEXT_CONSENT);
//   offers  about open apartments, prices and discounts (OFFER_CONSENT). That is advertising, so
//           the law and the phone companies want a separate yes, in writing.
// A yes belongs to a phone number, wherever it was written down: the boxes on a rental application
// or on the page to ask about an apartment (server/interest.js), the tenant's own box in their
// portal, or staff ticking it for somebody who said so in writing. A STOP reply, or a number staff
// put on the list (sms_optouts), is stronger than any of them and is checked apart (server/sms.js).
//
// A yes on a form names one property (wordsFor in server/applicationForm.js), so it is a yes to that one's texts and
// not another's. One with no property on it, or a tenant's own in their portal, counts wherever they are.

const ten = (phone) => { const d = String(phone ?? '').replace(/\D/g, ''); return d.length < 10 ? null : d.slice(-10); };
const PROSPECT = (ok) => `SELECT p.phone, b.place_id FROM lease_prospects p LEFT JOIN prop_buildings b ON b.id = p.building_id WHERE p.${ok} AND p.phone IS NOT NULL`;
const STAFF = {
  texts: [['t', 'SELECT t.phone, NULL::int AS place_id FROM lease_tenants t WHERE t.texts_ok AND t.phone IS NOT NULL'], ['p', PROSPECT('texts_ok')]],
  offers: [['p', PROSPECT('offers_ok')]],
};
const FORMS = 'SELECT a.phone, a.agreed, b.place_id FROM lease_applications a LEFT JOIN prop_buildings b ON b.id = a.building_id WHERE a.phone IS NOT NULL';
/** The last ten digits of a phone column: written the same as its index (server/db.js), so one number is found at once. */
const TEN = (col) => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;
const FORM = { texts: agreedToTexts, offers: agreedToOffers };
export const NOT_AGREED = { texts: 'Has not agreed to texts', offers: 'Has not agreed to offers by text' };

/** Whether one of these yeses is good for that property's texts. No property: any is. */
const good = (places, placeId) => !!places && (!placeId || places.has(null) || places.has(placeId));

/** Every number with a yes to that kind, by its last ten digits: ask with `agreed.has(phone, property)`. */
export async function agreedNumbers(kind = 'texts', phone = null) {
  const only = phone == null ? null : ten(phone);
  if (phone != null && !only) return { has: () => false };
  const read = (sql, t) => (only ? db.prepare(`${sql} AND ${TEN(`${t}.phone`)} = ?`).all(only) : db.prepare(sql).all());
  const rows = [];
  for (const [t, sql] of STAFF[kind]) rows.push(...await read(sql, t));
  rows.push(...(await read(FORMS, 'a')).filter((a) => FORM[kind](a.agreed)));
  const yes = new Map();
  for (const r of rows) {
    const n = ten(r.phone);
    if (n) yes.set(n, (yes.get(n) || new Set()).add(r.place_id ?? null));
  }
  return { has: (number, placeId = null) => good(yes.get(ten(number)), placeId) };
}

export const hasAgreed = async (phone, kind = 'texts', placeId = null) => (await agreedNumbers(kind, String(phone ?? ''))).has(phone, placeId);
