import { useEffect, useState } from 'react';
import { api } from './api';

// The property somebody with several is working on, picked at the top of the menu (PlaceSwitch.jsx). Every list, count
// and report then shows only it. It is a cookie, so a file or a report opened in its own tab carries it too; the server
// does the narrowing (placeScope in server/buildingAccess.js), and only ever to what is theirs.

const CHANGED = 'jnr:places';
export const atPlace = () => Number(/(?:^|;\s*)jnr_at=(\d+)/.exec(document.cookie)?.[1]) || null;
export const setAtPlace = (id) => { document.cookie = `jnr_at=${id || ''}; path=/; SameSite=Lax; max-age=${id ? 31536000 : 0}`; };
/** A property was added, renamed or deleted: the switch is read again. */
export const placesChanged = () => window.dispatchEvent(new Event(CHANGED));

/** What there is to pick, only what is theirs: { places: [{ id, name, city, buildings }], loose }, or null until it is read. */
export function useSpots() {
  const [spots, setSpots] = useState(null);
  useEffect(() => { api.get('/leasing/places/buildings').then(setSpots).catch(() => {}); }, []);
  return spots;
}

/** The properties this person works with: [{ id, name, city }], or [] until they are read. */
export function useMyPlaces() {
  const [list, setList] = useState([]);
  useEffect(() => {
    const read = () => api.get('/leasing/places').then(setList).catch(() => {});
    read();
    window.addEventListener(CHANGED, read);
    return () => window.removeEventListener(CHANGED, read);
  }, []);
  return list;
}
