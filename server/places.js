import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { db } from './db.js';
import { GIVEN } from './placeGiven.js';
import { usPhone } from './usFormat.js';
import { allPlaces, addressOf } from './placeStore.js';
import { OFFER_CONSENT, TEXT_CONSENT, wordsFor } from './applicationForm.js';

// The properties as people outside the office know them: a name, an address and the office's phone, for
// the sign-in page, the page to ask about an apartment, the application and the tenant portal. Several
// buildings can be one property (server/placeStore.js; a building of none goes by its own name). There is one
// link for all of them: people pick their city, then the property.
//
// The Gates at Sour Lake has the boxes about texts, as they were given to the phone companies (server/placeGiven.js).
// Another property's pages have them once the office says so on its page: they must be there to be looked at before its
// own texts are approved, with its own name in them.

const slugOf = (name) => String(name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
/** "Park Place - 2" is a building of Park Place. */
const bare = (name) => name.replace(/\s+[-–]\s*(?:bldg\.?\s*|building\s*)?(?:\d{1,3}|[A-Za-z])$/i, '').trim() || name;
const first = (rows, f) => rows.map((r) => r[f]?.trim()).find(Boolean) || null;

/** Every property with a building, the approved one first: { id, slug, name, about, city, address, phone, email, company, texts, listed, buildings: [{ id, name }] }. */
export async function places() {
  const rows = await db.prepare(`SELECT bl.id, bl.name, bl.signs_as, bl.place_id, bl.address, bl.city, bl.emirate AS state, bl.zip, c.name AS company, c.phone
    FROM prop_buildings bl JOIN prop_companies c ON c.id = bl.company_id ORDER BY lower(bl.name), bl.id`).all();
  const kept = new Map((await allPlaces()).map((p) => [p.id, p]));
  const by = new Map();
  for (const r of rows) {
    const own = kept.get(r.place_id);
    const name = own?.name || r.signs_as?.trim() || bare(r.name);
    let slug = slugOf(name) || `building-${r.id}`;
    if (own && by.has(slug) && by.get(slug).own?.id !== own.id) slug = `${slug}-${own.id}`; // "Park Place" and "Park-Place" are two
    if (!by.has(slug)) by.set(slug, { slug, name, own, rows: [] });
    by.get(slug).rows.push(r);
  }
  const all = [...by.values()].map(({ slug, name, own: p, rows: own }) => {
    const buildings = own.map((r) => ({ id: r.id, name: r.name }));
    const company = first(own, 'company');
    if (slug === GIVEN.slug) return { id: p?.id ?? null, ...GIVEN, company, buildings };
    const at = p?.address ? p : Object.fromEntries(['address', 'city', 'state', 'zip'].map((f) => [f, first(own, f)]));
    const [city, state] = [p?.city || at.city, p?.state || at.state];
    const town = [city, state].filter(Boolean).join(', ');
    return {
      id: p?.id ?? null, slug, name, company, about: `Apartments${town ? ` in ${town}` : ''}${company && company !== name ? `, operated by ${company}` : ''}`,
      city: city || null, address: addressOf({ ...at, city, state }),
      phone: usPhone(p?.phone || first(own, 'phone')) || null, email: p?.email || null,
      texts: by.size === 1 || !!(p?.texts.ask || p?.texts.live), // the only property there is: the app's texts are its own
      listed: !!at.address && p?.application.open !== false, buildings,
    };
  });
  return all.sort((a, b) => Number(b.slug === GIVEN.slug) - Number(a.slug === GIVEN.slug) || a.name.localeCompare(b.name));
}

const ofBuilding = async (id) => (id ? (await places()).find((p) => p.buildings.some((b) => b.id === Number(id))) : null) || null;
/** Whether somebody asking about this building may be asked about texts. With no building, the page is for the approved one. */
export const mayText = async (buildingId) => (buildingId ? !!(await ofBuilding(buildingId))?.texts : true);

/** What a page needs to show a property. */
const card = (p) => p && { slug: p.slug, name: p.name, company: p.company, about: p.about, city: p.city, address: p.address, phone: p.phone, texts: p.texts };
export const cardOfBuilding = async (id) => card(await ofBuilding(id));

/** The one property somebody works with: every building they are limited to is of it. Null for no limit, and for more than one. */
export async function cardOfLimit(limit) {
  if (!limit?.ids?.length) return null;
  const theirs = (await places()).filter((p) => p.buildings.some((b) => limit.ids.includes(b.id)));
  return theirs.length === 1 ? card(theirs[0]) : null;
}

const html = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (name) => readFileSync(new URL(`../client/public/${name}.html`, import.meta.url), 'utf8');

/** One of those pages with another property's name, address and phone in it. */
function renamed(words, p) {
  const tel = p.phone && `<a href="tel:${html(p.phone.replace(/[^\d+]/g, ''))}">${html(p.phone)}</a>`;
  const mail = p.email && `<a href="mailto:${html(p.email)}">${html(p.email)}</a>`;
  const contact = [html(p.name), p.address && html(p.address), tel, mail].filter(Boolean).join('<br />');
  let out = words.replace(/\r\n/g, '\n');
  for (const said of [TEXT_CONSENT, OFFER_CONSENT]) out = out.replace(said, () => html(wordsFor(said, p)));
  return out.replace(/(<h2>Contact us<\/h2>\s*<p>)[\s\S]*?(<\/p>)/, (_, a, b) => a + contact + b)
    .replace(/(Reply <b>HELP<\/b>), call <a[\s\S]*?<\/a>, or email <a[\s\S]*?<\/a>\./, (_, a) => `${[a, tel && `call ${tel}`, mail && `email ${mail}`].filter(Boolean).join(', or ')}.`)
    .replace(/href="\/(privacy|terms)\.html"/g, (_, w) => `href="/api/places/${p.slug}/${w}"`)
    .replace('The Gates at Sour Lake, operated by Houston Commercial Investments LLC', () => html(p.name) + (p.company && p.company !== p.name ? `, operated by ${html(p.company)}` : ''))
    .replace('The Gates at Sour Lake and Houston Commercial Investments LLC', () => html(p.name) + (p.company && p.company !== p.name ? ` and ${html(p.company)}` : ''))
    .replace(/The Gates at Sour Lake/g, () => html(p.name));
}

/** The privacy policy of another property: the same one, without the part about texts while its pages do not ask about them. */
export function privacyFor(p, words = page('privacy')) {
  if (p.texts) return renamed(words, p);
  return renamed(words.replace(/\r\n/g, '\n').replace(/\n\s*<section class="texts"[\s\S]*?<\/section>/, '')
    .replace(/Privacy Policy and Text Message Terms/g, 'Privacy Policy')
    .replace(', and how our text messages work', '').replace('What The Gates at Sour Lake collects, why, who', 'What The Gates at Sour Lake collects, why, and who')
    .replace(' our text messages, and the records', ' and the records'), p);
}
/** Its terms for texts. */
export const termsFor = (p, words = page('terms')) => renamed(words, p);

// Public: what stands on the properties' own signs. A property is offered to everybody once it has an address.
export const placeRoutes = Router();
placeRoutes.get('/', async (req, res, next) => {
  try { res.json({ places: (await places()).map((p) => ({ ...card(p), listed: p.listed, buildings: p.buildings })) }); } catch (e) { next(e); }
});
for (const [name, made] of [['privacy', privacyFor], ['terms', termsFor]]) {
  placeRoutes.get(`/:slug/${name}`, async (req, res, next) => {
    try {
      const p = (await places()).find((x) => x.slug === req.params.slug);
      if (!p || p.slug === GIVEN.slug || (name === 'terms' && !p.texts)) return res.redirect(`/${name}.html`);
      res.type('html').send(made(p));
    } catch (e) { next(e); }
  });
}
