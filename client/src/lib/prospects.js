// Prospects (server/prospects.js): people interested in a unit, before they are tenants.

export const STATUSES = [['new', 'New'], ['viewing', 'Tour booked'], ['applied', 'Applied'], ['lost', 'Lost']];

// The price given to them (server/rentPrices.js), when it is for the unit they want: its rent, its unit, and the last day of that long a lease.
const priced = (p) => (!p.price || (p.unit_id && p.unit_id !== p.price.unit_id) ? {} : {
  rent_amount: p.price.rent, unit_id: p.price.unit_id, building_id: String(p.price.building_id), company_id: String(p.price.company_id), ...(p.price.lease_end ? { end_date: p.price.lease_end } : {}),
});

/** What the lease form starts from when Make lease is pressed: the prospect's details, and its id so the saved lease is tied to it. */
export const leasePreset = (p) => ({
  prospect_id: p.id,
  company_id: p.company_id ? String(p.company_id) : '', // as the form's pickers hold them
  building_id: p.building_id ? String(p.building_id) : '',
  unit_id: p.unit_id ?? '',
  start_date: p.move_in_date || '',
  source: p.source || '',
  ...priced(p),
  tenant: { full_name: p.full_name, phone: p.phone || '', email: p.email || '' },
});
