import { useEffect, useState } from 'react';
import { GIVEN } from '../../../server/placeGiven.js';
import { api } from './api';

// Which property a public page is for (server/places.js): the one in its link (?at=park-place), else the
// one the account on this device belongs to, kept when somebody signs in. With neither, it is for all of them.

const KEY = 'jnr:place';
const inLink = () => new URLSearchParams(window.location.search).get('at');

/** The property of the account signed in on this device last, or null: the master's, or one with several. */
export const myPlace = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
export function keepPlace(card) {
  try { if (card) localStorage.setItem(KEY, JSON.stringify(card)); else localStorage.removeItem(KEY); } catch { /* a private window */ }
}

export const linkTo = (path, place) => (place ? `${path}?at=${place.slug}` : path);
/** Its privacy policy: a page for the approved property, and the same one with another's name on it. */
export const privacyOf = (place) => (!place || place.slug === GIVEN.slug ? '/privacy.html' : `/api/places/${place.slug}/privacy`);
export const telOf = (phone) => { const d = String(phone || '').replace(/\D/g, ''); return `tel:+${d.length === 10 ? '1' : ''}${d}`; };

/** { here, all, several, of(building) }: the property this page is for, or null; those anybody can be shown; whether there is more than one; and a building's. */
export function usePlaces() {
  const want = inLink() || myPlace()?.slug;
  const [every, setEvery] = useState(null);
  useEffect(() => { api.get('/places').then((r) => setEvery(r.places)).catch(() => setEvery([])); }, []);
  const listed = (every || []).filter((p) => p.listed);
  const kept = inLink() ? null : myPlace();
  const here = every?.length ? every.find((p) => p.slug === want) || (listed.length === 1 ? listed[0] : null) : kept;
  return { here, all: listed.length ? listed : [GIVEN], several: (every || []).length > 1, waiting: !every && !!want && !kept,
    of: (id) => (every || []).find((p) => p.buildings.some((b) => b.id === Number(id))) || null };
}
