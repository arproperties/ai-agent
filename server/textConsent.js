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

const ten = (phone) => { const d = String(phone ?? '').replace(/\D/g, ''); return d.length < 10 ? null : d.slice(-10); };
const STAFF = {
  texts: `SELECT phone FROM lease_tenants WHERE texts_ok AND phone IS NOT NULL UNION SELECT phone FROM lease_prospects WHERE texts_ok AND phone IS NOT NULL`,
  offers: 'SELECT phone FROM lease_prospects WHERE offers_ok AND phone IS NOT NULL',
};
const FORM = { texts: agreedToTexts, offers: agreedToOffers };
export const NOT_AGREED = { texts: 'Has not agreed to texts', offers: 'Has not agreed to offers by text' };

/** Every number with a yes to that kind, by its last ten digits: ask with `agreed.has(phone)`. */
export async function agreedNumbers(kind = 'texts') {
  const staff = await db.prepare(STAFF[kind]).all();
  const forms = await db.prepare('SELECT phone, agreed FROM lease_applications WHERE phone IS NOT NULL').all();
  const yes = new Set([...staff, ...forms.filter((a) => FORM[kind](a.agreed))].map((r) => ten(r.phone)).filter(Boolean));
  return { has: (phone) => yes.has(ten(phone)) };
}

export const hasAgreed = async (phone, kind = 'texts') => (await agreedNumbers(kind)).has(phone);
