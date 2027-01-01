import { useEffect, useRef, useState } from 'react';
import { AttributionControl, LngLatBounds, Map as Ground, Marker, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './staffMap.css';
import { LocateFixed, Map as MapIcon, Satellite, Users } from 'lucide-react';

// The map the staff are on (Where.jsx). Streets, houses and shops are drawn by this page itself from OpenStreetMap's data, which
// OpenFreeMap gives out free, so it is sharp at every size; from above it is the government's own pictures: the U.S. Geological
// Survey's, and close up those of the State of Texas, in which a car can be told from a pickup.
//
// A person's bubble has its tip exactly where the phone said it is. It glides from one place to the next instead of jumping, and the
// pale circle around it is how exact the phone was. Nothing of a person goes to any of these: they only see which part of the map is looked at.

setWorkerUrl(workerUrl);

const STREETS = 'https://tiles.openfreemap.org/styles/liberty';
const OLD = { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap' } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] };
const ABOVE = {
  usgs: { type: 'raster', tileSize: 256, maxzoom: 16, attribution: 'USGS', tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'] },
  texas: { type: 'raster', tileSize: 512, minzoom: 16, maxzoom: 18, attribution: 'Texas Geographic Information Office, USDA', bounds: [-106.7, 25.8, -93.5, 36.6],
    tiles: ['https://imagery.geographic.texas.gov/server/rest/services/NAIP/NAIP22_NCCIR_60cm/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpg&f=image&bandIds=0,1,2'] },
};
const COLOR = { property: '#059669', else: '#d97706', move: '#1d4ed8', closed: '#64748b', none: '#64748b', off: '#dc2626' };
const GLIDE = 4000; // as long as it takes until the next place comes
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
const mph = (mps) => Math.round(mps * 2.23694);
const none = { type: 'FeatureCollection', features: [] };
const far = (a, b) => Math.hypot((a.lat - b.lat) * 110_950, (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180));
/** A circle so many meters around a place. */
const ring = (p, meters, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [Array.from({ length: 65 }, (_, i) => { const a = (i / 64) * 2 * Math.PI; return [p.lng + (meters * Math.cos(a)) / (111_320 * Math.cos((p.lat * Math.PI) / 180)), p.lat + (meters * Math.sin(a)) / 110_950]; })] } });
/** A piece of the map's furniture. A name is only ever put in as words. */
const el = (tag, cls, words) => { const d = document.createElement(tag); d.className = cls; if (words !== undefined) d.textContent = words; return d; };

async function streets() {
  try {
    const s = await (await fetch(STREETS, { signal: AbortSignal.timeout(8000) })).json();
    // Quieter than it comes: what matters here are the people on it.
    for (const l of s.layers) if (/^(boundary_|poi_transit|label_country|natural_earth)/.test(l.id)) l.layout = { ...l.layout, visibility: 'none' };
    return s;
  } catch { return OLD; } // the plain pictures, rather than no map
}

/**
 * `people`: [{ id, name, lat, lng, accuracy, live, speed, heading, tone }]. `spots`: the properties' places. `day`: the day of `chosen`, as
 * server/whereabouts.js tells it. `part`: the stay or way to go to. `then`: where they were at the time picked. `picking`: a tap is a place.
 */
export default function StaffMap({ people, spots, chosen = null, day = null, part = null, then = null, picking = false, onPick, onPerson, onPart, className = '' }) {
  const box = useRef(null);
  const ground = useRef(null);
  const drawn = useRef({ people: new Map(), signs: [], stops: [], then: null });
  const hand = useRef({});
  const framed = useRef(''); // what it was last moved to: news does not move the map under somebody's finger
  const held = useRef(false); // they moved the map themselves: it follows nobody until asked
  const [ready, setReady] = useState(false);
  const [above, setAbove] = useState(() => { try { return localStorage.getItem('jnrpro:map-above') === '1'; } catch { return false; } });
  const [away, setAway] = useState(false); // the map was moved by hand: the button to go back to them
  const [broken, setBroken] = useState(false);
  hand.current = { picking, onPick, onPerson, onPart, people };

  useEffect(() => {
    let gone = false; let m = null; let size = null;
    streets().then((style) => {
      if (gone) return;
      try { m = new Ground({ container: box.current, style, center: [-94.2, 30.08], zoom: 10, maxZoom: 20, attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false }); } catch { setBroken(true); return; }
      ground.current = m;
      m.touchZoomRotate.disableRotation();
      m.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
      m.addControl(new AttributionControl({ compact: true }), 'bottom-left');
      if (box.current.clientWidth < 640) m.once('load', () => { const a = box.current?.querySelector('.maplibregl-ctrl-attrib'); a?.classList.remove('maplibregl-compact-show'); a?.removeAttribute('open'); }); // on a phone it opens with a tap
      m.on('click', (e) => {
        if (!hand.current.picking) return;
        hand.current.onPick?.({ lat: e.lngLat.lat, lng: e.lngLat.lng });
        if (m.getZoom() < 15.5) m.easeTo({ center: e.lngLat, zoom: 16.5, duration: 900 }); // near enough to see the roofs
      });
      for (const how of ['dragstart', 'wheel']) m.on(how, () => { held.current = true; setAway(true); });
      m.on('moveend', spread);
      m.on('zoom', signs);
      m.once('style.load', () => {
        // The pictures from above go over the ground and the houses, and under every name.
        const all = m.getStyle().layers; const last = all.findLastIndex((l) => l.type !== 'symbol'); const under = all[last + 1]?.id;
        for (const [id, source] of Object.entries(ABOVE)) { m.addSource(id, source); m.addLayer({ id, type: 'raster', source: id, minzoom: source.minzoom ? 16.3 : 0, layout: { visibility: 'none' }, paint: id === 'texas' ? { 'raster-contrast': 0.18, 'raster-saturation': 0.15, 'raster-fade-duration': 400 } : {} }, under); }
        for (const id of ['areas', 'exact', 'way']) m.addSource(id, { type: 'geojson', data: none });
        m.addLayer({ id: 'areas', type: 'fill', source: 'areas', paint: { 'fill-color': '#059669', 'fill-opacity': 0.1 } }, under);
        m.addLayer({ id: 'areas-edge', type: 'line', source: 'areas', paint: { 'line-color': '#059669', 'line-width': 2, 'line-opacity': 0.75 } }, under);
        m.addLayer({ id: 'exact', type: 'fill', source: 'exact', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 } }, under);
        m.addLayer({ id: 'exact-edge', type: 'line', source: 'exact', paint: { 'line-color': ['get', 'color'], 'line-width': 1.2, 'line-opacity': 0.55 } }, under);
        const look = { layout: { 'line-cap': 'round', 'line-join': 'round' }, filter: ['!', ['get', 'unseen']] };
        m.addLayer({ id: 'way-edge', type: 'line', source: 'way', ...look, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 17, 11] } }, under);
        m.addLayer({ id: 'way', type: 'line', source: 'way', ...look, paint: { 'line-color': ['case', ['get', 'on'], '#1d4ed8', '#60a5fa'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 17, 7] } }, under);
        m.addLayer({ id: 'way-unseen', type: 'line', source: 'way', filter: ['get', 'unseen'], paint: { 'line-color': '#64748b', 'line-width': 2.5, 'line-dasharray': [1.5, 2] } }, under);
        m.addImage('way-to', arrow(), { pixelRatio: 2 });
        m.addLayer({ id: 'way-to', type: 'symbol', source: 'way', minzoom: 12, filter: look.filter, layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'icon-image': 'way-to', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
        if (!gone) setReady(true);
      });
      size = new ResizeObserver(() => m.resize());
      size.observe(box.current);
    });
    return () => { gone = true; size?.disconnect(); cancelAnimationFrame(frame.current); drawn.current = { people: new Map(), signs: [], stops: [], then: null }; framed.current = ''; ground.current = null; m?.remove(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- people: each glides to where the phone says it is now ----
  const frame = useRef(0);
  const glide = () => {
    cancelAnimationFrame(frame.current);
    const step = () => {
      const t = performance.now(); let more = false; const rings = [];
      for (const q of drawn.current.people.values()) {
        const k = Math.min(1, (t - q.since) / q.time);
        q.at = { lat: q.from.lat + (q.to.lat - q.from.lat) * k, lng: q.from.lng + (q.to.lng - q.from.lng) * k };
        q.marker.setLngLat([q.at.lng, q.at.lat]);
        if (k < 1) more = true;
        if (q.exact) rings.push(ring(q.at, q.exact, { color: q.color }));
      }
      ground.current?.getSource('exact')?.setData({ type: 'FeatureCollection', features: rings });
      if (more) frame.current = requestAnimationFrame(step);
    };
    step();
  };
  /** Two at the same place stand next to each other, each with its dot where it belongs. */
  const spread = () => {
    const m = ground.current; if (!m) return;
    const all = [...drawn.current.people.values()].map((q) => ({ q, ...(({ x, y }) => ({ x, y }))(m.project([q.to.lng, q.to.lat])) })).sort((a, b) => a.x - b.x);
    const seen = new Set();
    for (const a of all) {
      if (seen.has(a)) continue;
      const near = all.filter((b) => !seen.has(b) && Math.hypot(a.x - b.x, a.y - b.y) < 44);
      near.forEach((b, i) => { seen.add(b); b.q.root.style.setProperty('--dx', `${(i - (near.length - 1) / 2) * 54}px`); });
    }
  };

  useEffect(() => {
    const m = ground.current; if (!ready || !m) return;
    const now = performance.now(); const have = drawn.current.people; const shown = new Set();
    for (const p of people) {
      if (p.lat === null || p.lat === undefined || (day && chosen !== p.id)) continue;
      shown.add(p.id);
      let q = have.get(p.id);
      if (!q) {
        const root = el('div', 'sm-person'); const way = el('span', 'way'); const face = el('button', '', initials(p.name)); const tag = el('span', 'tag');
        face.type = 'button'; face.title = p.name; face.setAttribute('aria-label', p.name); tag.translate = false;
        face.addEventListener('click', (e) => { e.stopPropagation(); hand.current.onPerson?.(p.id); });
        root.append(el('span', 'spot'), way, face, tag);
        q = { root, way, tag, from: p, to: p, at: p, since: now, time: 1, marker: new Marker({ element: root, anchor: 'center' }).setLngLat([p.lng, p.lat]).addTo(m) };
        have.set(p.id, q);
      } else if (q.to.lat !== p.lat || q.to.lng !== p.lng) {
        const jump = far(q.at, p) > 3000 || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
        Object.assign(q, { from: jump ? p : q.at, to: p, since: now, time: jump ? 1 : GLIDE });
      }
      q.color = COLOR[p.tone] || COLOR.none;
      q.exact = p.live ? Math.max(p.accuracy || 0, 6) : 0;
      q.root.style.setProperty('--c', q.color);
      const going = p.live && p.speed > 1.5;
      for (const [cls, on] of [['is-live', p.live], ['is-old', !p.live], ['is-chosen', chosen === p.id], ['is-going', going && p.heading !== null && p.heading !== undefined]]) q.root.classList.toggle(cls, !!on);
      q.way.style.transform = `rotate(${p.heading || 0}deg)`;
      q.tag.replaceChildren(String(p.name || '').split(' ')[0], ...(going && p.speed > 4 ? [el('b', '', `${mph(p.speed)} mph`)] : []));
    }
    for (const [id, q] of have) if (!shown.has(id)) { q.marker.remove(); have.delete(id); }
    glide(); spread();
  }, [ready, people, chosen, !!day]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the properties ----
  /** The name of a property hangs under its circle, and clear of whoever stands in the middle of it; the office and the like only close up. */
  const signs = () => {
    const m = ground.current; if (!m) return;
    for (const { marker, root, s } of drawn.current.signs) {
      const px = s.radius / ((156543.034 * Math.cos((s.lat * Math.PI) / 180)) / 2 ** (m.getZoom() + 1)); // the map counts zoom by tiles of 512
      marker.setOffset([0, Math.max(s.name ? 8 : 38, px + 5)]);
      root.style.visibility = s.name && px < 14 ? 'hidden' : '';
    }
  };
  useEffect(() => {
    const m = ground.current; if (!ready || !m) return;
    m.getSource('areas').setData({ type: 'FeatureCollection', features: spots.map((s) => ring(s, s.radius)) });
    drawn.current.signs.forEach((x) => x.marker.remove());
    drawn.current.signs = spots.map((s) => { const d = el('div', `sm-sign ${s.name ? 'is-small' : ''}`, s.name || s.property); d.translate = false; return { s, root: d, marker: new Marker({ element: d, anchor: 'top' }).setLngLat([s.lng, s.lat]).addTo(m) }; });
    signs();
  }, [ready, spots]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- somebody's day ----
  useEffect(() => {
    const m = ground.current; if (!ready || !m) return;
    const points = day?.points || []; const lines = [];
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]]; const unseen = b.at - a.until > 300;
      const on = !part || part.kind !== 'move' || (a.until >= part.from - 1 && b.at <= part.to + 1);
      const last = lines.at(-1);
      if (last && last.properties.unseen === unseen && last.properties.on === on && !unseen) last.geometry.coordinates.push([b.lng, b.lat]);
      else lines.push({ type: 'Feature', properties: { unseen, on }, geometry: { type: 'LineString', coordinates: [[a.lng, a.lat], [b.lng, b.lat]] } });
    }
    m.getSource('way').setData({ type: 'FeatureCollection', features: lines });
    drawn.current.stops.forEach((x) => x.remove());
    drawn.current.stops = (day?.parts || []).filter((x) => x.kind === 'stay').map((x, i) => {
      const b = el('button', `sm-stop ${part === x ? 'is-on' : ''}`, String(i + 1)); b.type = 'button';
      b.style.setProperty('--c', x.at_property ? COLOR.property : COLOR.else);
      b.addEventListener('click', (e) => { e.stopPropagation(); hand.current.onPart?.(x); });
      return new Marker({ element: b }).setLngLat([x.lng, x.lat]).addTo(m);
    });
  }, [ready, day, part]);

  useEffect(() => {
    const m = ground.current; if (!ready || !m) return;
    const d = drawn.current;
    if (!then) { d.then?.remove(); d.then = null; return; }
    d.then ??= new Marker({ element: el('div', 'sm-then') }).setLngLat([then.lng, then.lat]).addTo(m);
    d.then.setLngLat([then.lng, then.lat]);
    if (!m.getBounds().contains([then.lng, then.lat])) m.easeTo({ center: [then.lng, then.lat], duration: 400 });
  }, [ready, then?.lat, then?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- where the map looks ----
  const see = (list, zoom = 17) => {
    const m = ground.current; if (!m || !list.length) return;
    const b = new LngLatBounds(); list.forEach((p) => b.extend([p.lng, p.lat]));
    const room = Math.min(90, m.getContainer().clientWidth / 6);
    m.fitBounds(b, { padding: { top: room + 20, bottom: room, left: room, right: room }, maxZoom: zoom, duration: framed.current ? 900 : 0 });
  };
  const me = people.find((p) => p.id === chosen);
  const all = () => { const on = people.filter((p) => p.lat !== null && p.lat !== undefined); const live = on.filter((p) => p.live); see(live.length ? live : on.length ? on : spots, 16); };
  const look = () => { if (me?.lat && (!day || day.live)) see([me], 17.2); else if (day?.points.length) see(day.points); else all(); };
  useEffect(() => {
    if (!ready) return;
    const what = part ? `part ${part.from}` : chosen ? `${chosen} ${day?.day || ''} ${!!day?.points.length}` : `all ${people.some((p) => p.lat)}`;
    if (framed.current === what) return;
    held.current = false; setAway(false);
    if (part) see(part.kind === 'stay' ? [part] : (day?.points || []).filter((p) => p.until >= part.from - 1 && p.at <= part.to + 1), 17.5); else look();
    framed.current = what;
  }, [ready, chosen, day, part, people]); // eslint-disable-line react-hooks/exhaustive-deps
  // It goes along with the one who was picked, until somebody moves the map.
  useEffect(() => {
    const m = ground.current; if (!ready || !m || !me?.live || held.current || part || then || (day && !day.live) || !framed.current) return;
    const at = m.project([me.lng, me.lat]); const { clientWidth: w, clientHeight: h } = m.getContainer();
    if (at.x < w * 0.25 || at.x > w * 0.75 || at.y < h * 0.3 || at.y > h * 0.75) m.easeTo({ center: [me.lng, me.lat], duration: GLIDE, easing: (t) => t });
  }, [ready, me?.lat, me?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  // With nobody picked everybody stays in the picture: one who drives out of it makes it wider, until somebody moves the map.
  useEffect(() => {
    const m = ground.current; if (!ready || !m || chosen || picking || held.current || !framed.current || m.isMoving()) return;
    const { clientWidth: w, clientHeight: h } = m.getContainer();
    if (people.some((p) => { if (!p.live || !p.lat) return false; const at = m.project([p.lng, p.lat]); return at.x < 24 || at.x > w - 24 || at.y < 56 || at.y > h - 24; })) all();
  }, [ready, people]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = ground.current; if (!ready || !m) return;
    for (const id of Object.keys(ABOVE)) m.setLayoutProperty(id, 'visibility', above ? 'visible' : 'none');
    try { localStorage.setItem('jnrpro:map-above', above ? '1' : '0'); } catch { /* asked again next time */ }
  }, [ready, above]);

  const KEY = 'flex h-10 items-center gap-1.5 rounded-xl bg-[#fff] px-3 text-xs font-semibold text-[#0f172a] shadow-lg active:scale-95';
  return (
    <div className={`sm-map relative isolate overflow-hidden rounded-2xl border ${picking ? 'border-p1 ring-2 ring-p1 [&_canvas]:!cursor-crosshair' : 'border-stroke'} ${className}`}>
      <div ref={box} className="h-full w-full bg-[#eef1f4]" dir="ltr" />
      {broken && <p className="absolute inset-0 grid place-items-center bg-surface p-6 text-center text-sm text-mute">This browser cannot draw the map. Try Chrome, or the phone app.</p>}
      <div className="absolute left-3 top-3 z-10 flex flex-wrap gap-2">
        <button type="button" onClick={() => setAbove(!above)} aria-pressed={above} className={KEY}>{above ? <><MapIcon size={15} /> Map</> : <><Satellite size={15} /> Satellite</>}</button>
        {!chosen && away && <button type="button" onClick={() => { held.current = false; setAway(false); all(); }} className={KEY}><Users size={15} /> Everybody</button>}
        {chosen && away && <button type="button" onClick={() => { held.current = false; setAway(false); look(); }} className={KEY}><LocateFixed size={15} /> Back to them</button>}
      </div>
    </div>
  );
}

/** The small arrow on the line, the way they went. */
function arrow() {
  const c = document.createElement('canvas'); c.width = 24; c.height = 24;
  const x = c.getContext('2d'); x.strokeStyle = '#fff'; x.lineWidth = 3.5; x.lineCap = 'round'; x.lineJoin = 'round';
  x.beginPath(); x.moveTo(9, 6); x.lineTo(16, 12); x.lineTo(9, 18); x.stroke();
  return x.getImageData(0, 0, 24, 24);
}
