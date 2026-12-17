import { useEffect, useState } from 'react';
import { GIVEN } from '../../../server/placeGiven.js';
import { api } from './api';

// Which property a public page is for (server/places.js). The pages have one link for every property: people
// pick their city, then the property when the city has more than one, and the page is that property's. What they
// picked is kept while the tab is open, so asking about an apartment and then applying is one choice. On a device
// where somebody has signed in it starts with the property their account belongs to.

const KEY = 'jnr:place';
const PICKED = 'jnr:picked';

/** The property of the account signed in on this device last, or null: the master's, or one with several. */
export const myPlace = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
export function keepPlace(card) {
  try { if (card) localStorage.setItem(KEY, JSON.stringify(card)); else localStorage.removeItem(KEY); } catch { /* a private window */ }
}
const picked = () => { try { return sessionStorage.getItem(PICKED); } catch { return null; } };

/** Its privacy policy: a page for the approved property, and the same one with another's name on it. */
export const privacyOf = (place) => (!place || place.slug === GIVEN.slug ? '/privacy.html' : `/api/places/${place.slug}/privacy`);
/** The terms of its text messages, the same way. */
export const termsOf = (place) => (!place || place.slug === GIVEN.slug ? '/terms.html' : `/api/places/${place.slug}/terms`);
export const telOf = (phone) => { const d = String(phone || '').replace(/\D/g, ''); return `tel:+${d.length === 10 ? '1' : ''}${d}`; };

/** The properties by city, the approved one's city first: [{ city, places }]. "houston" and "Houston " are one city. */
export function byCity(places) {
  const cities = new Map();
  for (const p of places) {
    const city = p.city?.trim() || 'Other';
    const key = city.toLowerCase();
    if (!cities.has(key)) cities.set(key, { city, places: [] });
    cities.get(key).places.push(p);
  }
  const first = (c) => Number(!c.places.some((p) => p.slug === GIVEN.slug)) + (c.city === 'Other' ? 1 : 0);
  return [...cities.values()].sort((a, b) => first(a) - first(b) || a.city.localeCompare(b.city));
}

/**
 * { ready, here, all, many, mine, pick }: whether the list has come, the property this page is for (null until one
 * is picked), those anybody can be shown, whether there is a choice, this device's own, and pick(place or null).
 */
export function usePlaces() {
  const [every, setEvery] = useState(null);
  const [slug, setSlug] = useState(() => picked() || myPlace()?.slug || null);
  useEffect(() => { api.get('/places').then((r) => setEvery(r.places)).catch(() => setEvery([])); }, []);
  const pick = (place) => {
    try { if (place) sessionStorage.setItem(PICKED, place.slug); else sessionStorage.removeItem(PICKED); } catch { /* a private window */ }
    setSlug(place?.slug || null);
  };
  const listed = (every || []).filter((p) => p.listed);
  const own = myPlace();
  const mine = every?.length ? every.find((p) => p.slug === own?.slug) || null : own;
  const here = every?.length ? every.find((p) => p.slug === slug) || (listed.length === 1 ? listed[0] : null) : mine;
  return { ready: !!every, here, all: listed.length ? listed : [GIVEN], many: listed.length > 1, mine, pick };
}
