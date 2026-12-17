import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { db } from './db.js';
import { GIVEN } from './placeGiven.js';
import { usPhone } from './usFormat.js';

// The properties as people outside the office know them: a name, an address and the office's phone, for
// the sign-in page, the page to ask about an apartment, the application and the tenant portal. Several
// buildings can be one property: those with the same property name (prop_buildings.signs_as; a building
// without one goes by its own name). There is one link for all of them: people pick their city, then the property.
//
// Only a property whose texts the phone companies approved has the boxes about texts: that is The Gates at
// Sour Lake (server/placeGiven.js). Another one's need an approval of their own first.

const slugOf = (name) => String(name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
/** "Park Place - 2" is a building of Park Place. */
const bare = (name) => name.replace(/\s+[-–]\s*(?:bldg\.?\s*|building\s*)?(?:\d{1,3}|[A-Za-z])$/i, '').trim() || name;
const first = (rows, f) => rows.map((r) => r[f]?.trim()).find(Boolean) || null;

/** Every property, the approved one first: { slug, name, about, city, address, phone, company, texts, listed, buildings: [{ id, name }] }. */
export async function places() {
  const rows = await db.prepare(`SELECT bl.id, bl.name, bl.signs_as, bl.address, bl.city, bl.emirate AS state, bl.zip, c.name AS company, c.phone
    FROM prop_buildings bl JOIN prop_companies c ON c.id = bl.company_id ORDER BY lower(bl.name), bl.id`).all();
  const by = new Map();
  for (const r of rows) {
    const name = r.signs_as?.trim() || bare(r.name);
    const slug = slugOf(name) || `building-${r.id}`;
    if (!by.has(slug)) by.set(slug, { slug, name, rows: [] });
    by.get(slug).rows.push(r);
  }
  const all = [...by.values()].map(({ slug, name, rows: own }) => {
    const buildings = own.map((r) => ({ id: r.id, name: r.name }));
    const company = first(own, 'company');
    if (slug === GIVEN.slug) return { ...GIVEN, company, buildings };
    const [address, city, state, zip] = ['address', 'city', 'state', 'zip'].map((f) => first(own, f));
    const town = [city, state].filter(Boolean).join(', ');
    return {
      slug, name, company, about: `Apartments${town ? ` in ${town}` : ''}${company && company !== name ? `, operated by ${company}` : ''}`,
      city: city || null, address: [address, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null,
      phone: usPhone(first(own, 'phone')) || null,
      texts: by.size === 1, listed: !!address, buildings, // the only property there is: the app's texts are its own
    };
  });
  return all.sort((a, b) => Number(b.slug === GIVEN.slug) - Number(a.slug === GIVEN.slug) || a.name.localeCompare(b.name));
}

const ofBuilding = async (id) => (id ? (await places()).find((p) => p.buildings.some((b) => b.id === Number(id))) : null) || null;
/** Whether somebody asking about this building may be asked about texts. With no building, the page is for the approved one. */
export const mayText = async (buildingId) => (buildingId ? !!(await ofBuilding(buildingId))?.texts : true);

/** What a page needs to show a property. */
const card = (p) => p && { slug: p.slug, name: p.name, about: p.about, city: p.city, address: p.address, phone: p.phone, texts: p.texts };
export const cardOfBuilding = async (id) => card(await ofBuilding(id));

/** The one property somebody works with: every building they are limited to is of it. Null for no limit, and for more than one. */
export async function cardOfLimit(limit) {
  if (!limit?.ids?.length) return null;
  const theirs = (await places()).filter((p) => p.buildings.some((b) => limit.ids.includes(b.id)));
  return theirs.length === 1 ? card(theirs[0]) : null;
}

const html = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PRIVACY = new URL('../client/public/privacy.html', import.meta.url);

/** The privacy policy with another property's name and address: the same one, without the part about texts. */
export function privacyFor(p, page = readFileSync(PRIVACY, 'utf8')) {
  const contact = [html(p.name), p.address && html(p.address), p.phone && `<a href="tel:${html(p.phone.replace(/[^\d+]/g, ''))}">${html(p.phone)}</a>`].filter(Boolean).join('<br />');
  return page.replace(/\r\n/g, '\n')
    .replace(/\n\s*<section class="texts"[\s\S]*?<\/section>/, '')
    .replace(/(<h2>Contact us<\/h2>\s*<p>)[\s\S]*?(<\/p>)/, (_, a, b) => a + contact + b)
    .replace(/Privacy Policy and Text Message Terms/g, 'Privacy Policy')
    .replace(', and how our text messages work', '').replace('What The Gates at Sour Lake collects, why, who', 'What The Gates at Sour Lake collects, why, and who')
    .replace(' our text messages, and the records', ' and the records')
    .replace('The Gates at Sour Lake, operated by Houston Commercial Investments LLC', () => html(p.name) + (p.company && p.company !== p.name ? `, operated by ${html(p.company)}` : ''))
    .replace('The Gates at Sour Lake and Houston Commercial Investments LLC', () => html(p.name) + (p.company && p.company !== p.name ? ` and ${html(p.company)}` : ''))
    .replace(/The Gates at Sour Lake/g, () => html(p.name));
}

// Public: what stands on the properties' own signs. A property is offered to everybody once it has an address.
export const placeRoutes = Router();
placeRoutes.get('/', async (req, res, next) => {
  try { res.json({ places: (await places()).map((p) => ({ ...card(p), listed: p.listed, buildings: p.buildings })) }); } catch (e) { next(e); }
});
placeRoutes.get('/:slug/privacy', async (req, res, next) => {
  try {
    const p = (await places()).find((x) => x.slug === req.params.slug);
    if (!p || p.slug === GIVEN.slug) return res.redirect('/privacy.html');
    res.type('html').send(privacyFor(p));
  } catch (e) { next(e); }
});
