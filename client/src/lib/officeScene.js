import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// The Office (OfficeView.jsx): Reem's background jobs drawn as small people who keep office
// hours, Dubai time. Each has a house at the back, a desk on the floor, a seat at the lunch
// table; the night guard has a booth. Where everyone is follows from the minute of the day
// alone, so the picture is right the moment it opens, and "Watch today" just runs the clock fast.
// The work itself comes from the server (office.js): when the clock passes a job, its person
// says what they did in a bubble, and if it left something for the boss they carry a paper to
// his tray at the front. Nothing here is invented except the walking.
//
//   staff:  [{ key, title, look, off }] — 'guard' is the night guard
//   work:   [{ at, who, text, forYou }] — epoch seconds
//   labels: key → { tag, status, bubble } elements, kept over their person ('tray' for the tray)

const TAU = Math.PI * 2;
const DUBAI = 4 * 3600;
export const minuteOf = (at) => ((at + DUBAI) % 86400) / 60;
const H = (h, m = 0) => h * 60 + m;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Shirt and trousers for each look (the agents' colour names).
const LOOKS = {
  blue: ['#60a5fa', '#1e3a8a'], teal: ['#2dd4bf', '#134e4a'], amber: ['#fbbf24', '#78350f'],
  rose: ['#fb7185', '#881337'], violet: ['#a78bfa', '#3b0764'], slate: ['#64748b', '#1e293b'],
};
const SKIN = ['#f1c27d', '#c68642', '#e0ac69', '#8d5524', '#ffdbac', '#d1a074'];
const HAIR = ['#2b1d0e', '#111111', '#4a2c12', '#6b4423', '#1f1a17', '#3d2b1f'];

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.02, ...extra });
const mesh = (geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; return o; };

/** A small person, about 1.65 tall, facing +z. */
function person(look, i) {
  const [shirt, trousers] = LOOKS[look] || LOOKS.violet;
  const g = new THREE.Group();
  const body = new THREE.Group(); // everything but the legs: lowered when sitting
  g.add(body);
  const leg = (x) => {
    const p = new THREE.Group(); p.position.set(x, 0.62, 0);
    p.add(mesh(new THREE.CapsuleGeometry(0.085, 0.42, 4, 8), mat(trousers), 0, -0.3, 0));
    p.add(mesh(new THREE.BoxGeometry(0.15, 0.08, 0.26), mat('#1f2937'), 0, -0.6, 0.05));
    body.add(p); return p;
  };
  const legs = [leg(-0.11), leg(0.11)];
  body.add(mesh(new THREE.CapsuleGeometry(0.21, 0.36, 4, 12), mat(shirt), 0, 0.98, 0));
  const arm = (x) => {
    const p = new THREE.Group(); p.position.set(x, 1.2, 0);
    p.add(mesh(new THREE.CapsuleGeometry(0.065, 0.36, 4, 8), mat(shirt), 0, -0.22, 0));
    p.add(mesh(new THREE.SphereGeometry(0.07, 10, 8), mat(SKIN[i % SKIN.length]), 0, -0.45, 0));
    body.add(p); return p;
  };
  const arms = [arm(-0.29), arm(0.29)];
  const head = new THREE.Group(); head.position.y = 1.47; body.add(head);
  head.add(mesh(new THREE.SphereGeometry(0.2, 20, 16), mat(SKIN[i % SKIN.length])));
  head.add(mesh(new THREE.SphereGeometry(0.212, 20, 12, 0, TAU, 0, Math.PI * 0.5), mat(HAIR[i % HAIR.length]), 0, 0.015, -0.01));
  const eye = new THREE.SphereGeometry(0.026, 8, 6);
  head.add(mesh(eye, mat('#111'), -0.07, 0.01, 0.18), mesh(eye, mat('#111'), 0.07, 0.01, 0.18));
  head.add(mesh(new THREE.BoxGeometry(0.08, 0.015, 0.01), mat('#7c2d12'), 0, -0.08, 0.19));
  const paper = mesh(new THREE.BoxGeometry(0.26, 0.34, 0.02), mat('#ffffff'), 0, 0.98, 0.3);
  paper.visible = false;
  body.add(paper);
  const hit = new THREE.Mesh(new THREE.SphereGeometry(0.75, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.y = 0.95;
  g.add(hit);
  const top = new THREE.Object3D(); top.position.y = 1.95; g.add(top); // where the bubble hangs
  const foot = new THREE.Object3D(); foot.position.y = -0.05; g.add(foot); // and the name tag
  return { g, body, legs, arms, head, paper, hit, top, foot };
}

function desk(x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z);
  const wood = mat('#e7d7c1'); const metal = mat('#9ca3af');
  g.add(mesh(new THREE.BoxGeometry(1.6, 0.07, 0.85), wood, 0, 0.76, 0));
  for (const [a, b] of [[-0.72, -0.36], [0.72, -0.36], [-0.72, 0.36], [0.72, 0.36]]) g.add(mesh(new THREE.BoxGeometry(0.05, 0.74, 0.05), metal, a, 0.38, b));
  // A laptop facing the seat (behind the desk); the lid's back shows the camera when it is on.
  g.add(mesh(new THREE.BoxGeometry(0.5, 0.025, 0.34), mat('#4b5563'), 0, 0.81, -0.05));
  const lid = new THREE.Group(); lid.position.set(0, 0.82, 0.12); lid.rotation.x = -0.25; g.add(lid);
  lid.add(mesh(new THREE.BoxGeometry(0.5, 0.34, 0.02), mat('#374151'), 0, 0.17, 0));
  const glow = new THREE.Mesh(new THREE.CircleGeometry(0.045, 16), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.2 }));
  glow.position.set(0, 0.19, 0.012); lid.add(glow);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.28), new THREE.MeshBasicMaterial({ color: '#1e293b' }));
  screen.position.set(0, 0.17, -0.012); screen.rotation.y = Math.PI; lid.add(screen);
  g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.1, 12), mat('#f8fafc'), 0.55, 0.84, 0.2)); // a mug
  // The chair, behind the desk.
  const chair = new THREE.Group(); chair.position.set(0, 0, -0.75); g.add(chair);
  chair.add(mesh(new THREE.BoxGeometry(0.55, 0.08, 0.5), mat('#334155'), 0, 0.45, 0));
  chair.add(mesh(new THREE.BoxGeometry(0.55, 0.6, 0.07), mat('#334155'), 0, 0.78, -0.24));
  chair.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.4, 8), metal, 0, 0.22, 0));
  return { g, screen: screen.material, glow: glow.material };
}

function house(x, z, roofColor) {
  const g = new THREE.Group(); g.position.set(x, 0, z);
  g.add(mesh(new THREE.BoxGeometry(1.7, 1.25, 1.5), mat('#f5efe6'), 0, 0.625, 0));
  const roof = mesh(new THREE.ConeGeometry(1.35, 0.85, 4), mat(roofColor), 0, 1.67, 0);
  roof.rotation.y = Math.PI / 4; g.add(roof);
  g.add(mesh(new THREE.BoxGeometry(0.42, 0.75, 0.04), mat('#7c5a3a'), -0.35, 0.375, 0.76));
  const win = new THREE.MeshBasicMaterial({ color: '#334155' });
  const w = new THREE.Mesh(new THREE.PlaneGeometry(0.45, 0.38), win); w.position.set(0.38, 0.75, 0.77); g.add(w);
  return { g, win, door: new THREE.Vector3(x - 0.35, 0, z + 1.05) };
}

/** Distance along a path of points, and the point and heading at a fraction of it. */
function along(points, f) {
  const segs = []; let total = 0;
  for (let i = 1; i < points.length; i++) { const d = points[i].distanceTo(points[i - 1]); segs.push(d); total += d; }
  let left = clamp(f) * total;
  for (let i = 0; i < segs.length; i++) {
    if (left <= segs[i] || i === segs.length - 1) {
      const k = segs[i] ? clamp(left / segs[i]) : 1;
      const p = points[i].clone().lerp(points[i + 1], k);
      const dir = points[i + 1].clone().sub(points[i]);
      return { p, heading: Math.atan2(dir.x, dir.z) };
    }
    left -= segs[i];
  }
  return { p: points[points.length - 1].clone(), heading: 0 };
}

export function createOfficeScene(el, { light = true, onPick, onWork, onClock } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  el.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 300);
  camera.position.set(0, 15, 23);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.12; controls.minDistance = 6; controls.maxDistance = 48;
  controls.target.set(0, 0, 0);

  const sky = new THREE.HemisphereLight('#ffffff', '#c7c2e0', 1);
  const sun = new THREE.DirectionalLight('#fff4e0', 1.6);
  sun.position.set(-10, 18, 10); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 60 });
  const lamp = new THREE.PointLight('#ffd9a0', 0, 9);
  scene.add(sky, sun, lamp);

  let world = null;
  let people = new Map(); // key → { ...person, key, seat, paths, offset, guard, off, state, say, trip }
  let labels = new Map();
  let houses = [];
  let desks = new Map();
  let trayPapers = [];
  let trayAt = new THREE.Vector3();
  let work = [];
  let fired = new Set();
  let tray = 0;
  let clockMode = { replay: false };
  let minute = 0;
  let lastFire = null;
  let speaker = null; // only the newest one to speak has a bubble, or the floor fills with them
  let primed = false; // has this floor had its first list of the day yet

  const v = (x, z) => new THREE.Vector3(x, 0, z);
  function clear() {
    if (!world) return;
    scene.remove(world);
    world.traverse((o) => { o.geometry?.dispose(); for (const m of [].concat(o.material || [])) m.dispose(); });
    world = null; people = new Map(); houses = []; desks = new Map(); trayPapers = [];
  }

  /** Lay out the floor for these people. */
  function setStaff(staff) {
    clear();
    world = new THREE.Group(); scene.add(world);
    const crew = staff.filter((s) => s.key !== 'guard');
    const cols = Math.max(2, Math.ceil(crew.length / 2));
    const GAP = 3.4;
    const half = ((cols - 1) / 2) * GAP;
    const W = half * 2 + 20;

    const floor = mesh(new THREE.PlaneGeometry(W, 30), mat(light ? '#ede9fe' : '#1e1b3a'));
    floor.rotation.x = -Math.PI / 2; floor.position.z = -1; floor.castShadow = false; world.add(floor);
    const grid = new THREE.GridHelper(Math.max(W, 30), Math.round(Math.max(W, 30) / 1.5), '#a78bfa', '#a78bfa');
    grid.material.transparent = true; grid.material.opacity = light ? 0.25 : 0.15; grid.position.y = 0.005; world.add(grid);
    const rug = mesh(new THREE.PlaneGeometry(half * 2 + 4.5, 8.2), mat(light ? '#ddd6fe' : '#2a2550'));
    rug.rotation.x = -Math.PI / 2; rug.position.set(0, 0.01, 1.4); rug.castShadow = false; world.add(rug);

    // The lunch table, on the right; the guard's booth on the left; the boss's tray at the front.
    const lunch = v(half + 4.6, 1.6);
    world.add(mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.08, 32), mat('#fde68a'), lunch.x, 0.74, lunch.z));
    world.add(mesh(new THREE.CylinderGeometry(0.12, 0.2, 0.72, 12), mat('#9ca3af'), lunch.x, 0.36, lunch.z));
    for (let k = 0; k < 6; k++) world.add(mesh(new THREE.CylinderGeometry(0.16, 0.12, 0.12, 12), mat(['#f87171', '#34d399', '#60a5fa'][k % 3]), lunch.x + Math.cos(k) * 0.8, 0.84, lunch.z + Math.sin(k) * 0.8));
    const booth = v(-half - 5.2, 1.6);
    world.add(mesh(new THREE.BoxGeometry(1.8, 0.1, 1.8), mat('#cbd5e1'), booth.x, 0.05, booth.z));
    for (const [a, b] of [[-0.85, -0.85], [0.85, -0.85], [-0.85, 0.85], [0.85, 0.85]]) world.add(mesh(new THREE.BoxGeometry(0.1, 2.2, 0.1), mat('#475569'), booth.x + a, 1.1, booth.z + b));
    world.add(mesh(new THREE.BoxGeometry(2, 0.12, 2), mat('#475569'), booth.x, 2.25, booth.z));
    world.add(mesh(new THREE.BoxGeometry(1.7, 1, 0.05), mat('#bae6fd', { transparent: true, opacity: 0.35 }), booth.x, 1.4, booth.z - 0.85));
    lamp.position.set(booth.x, 2.1, booth.z);
    world.add(mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.45, 16), mat('#334155'), booth.x, 0.225, booth.z - 0.3)); // the guard's stool
    trayAt = v(0, 7.4);
    world.add(mesh(new THREE.BoxGeometry(1.4, 0.06, 0.8), mat('#c4b5fd'), 0, 0.72, trayAt.z));
    for (const [a, b] of [[-0.62, -0.32], [0.62, -0.32], [-0.62, 0.32], [0.62, 0.32]]) world.add(mesh(new THREE.BoxGeometry(0.05, 0.7, 0.05), mat('#9ca3af'), a, 0.35, trayAt.z + b));
    world.add(mesh(new THREE.BoxGeometry(0.7, 0.06, 0.5), mat('#7c3aed'), 0, 0.78, trayAt.z));
    const trayTop = new THREE.Object3D(); trayTop.position.set(0, 1.4, trayAt.z); world.add(trayTop);
    for (let k = 0; k < 14; k++) {
      const p = mesh(new THREE.BoxGeometry(0.5, 0.018, 0.36), mat('#ffffff'), (Math.random() - 0.5) * 0.06, 0.82 + k * 0.022, trayAt.z + (Math.random() - 0.5) * 0.06);
      p.rotation.y = (Math.random() - 0.5) * 0.3; p.visible = false; world.add(p); trayPapers.push(p);
    }
    people.set('tray', { top: trayTop, tray: true });

    const roofs = ['#f87171', '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#2dd4bf'];
    const houseGap = Math.max(2.4, (half * 2 + 6) / Math.max(1, crew.length - 1));
    const corr = -2.6;
    crew.forEach((s, i) => {
      const col = i % cols; const row = Math.floor(i / cols);
      const dx = col * GAP - half; const dz = row * 3.3;
      const d = desk(dx, dz); world.add(d.g); desks.set(s.key, d);
      const hx = (i - (crew.length - 1) / 2) * houseGap;
      const h = house(hx, -10, roofs[i % roofs.length]); world.add(h.g); houses.push(h);
      const p = person(s.look, i); world.add(p.g);
      const seat = v(dx, dz - 0.75);
      const aisle = dx + GAP / 2;
      const front = 5.6;
      const ang = (i / crew.length) * TAU;
      const meal = v(lunch.x + Math.cos(ang) * 2.15, lunch.z + Math.sin(ang) * 2.15);
      world.add(mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.45, 14), mat('#f59e0b'), meal.x, 0.225, meal.z)); // a stool at the lunch table
      people.set(s.key, {
        ...p, key: s.key, seat, off: !!s.off, house: h, offset: (i * 7) % 15,
        mealFace: Math.atan2(lunch.x - meal.x, lunch.z - meal.z),
        toWork: [h.door, v(h.door.x, corr), v(aisle, corr), v(aisle, seat.z), seat],
        toLunch: [seat, v(aisle, seat.z), v(aisle, front), v(meal.x, front), meal],
        toTray: [seat, v(aisle, seat.z), v(aisle, front), v(trayAt.x + (aisle > 0 ? 0.5 : -0.5), trayAt.z - 0.7)],
        say: null, trip: null,
      });
    });
    const gp = staff.find((s) => s.key === 'guard');
    if (gp) {
      const p = person('slate', 7); world.add(p.g);
      p.body.add(mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.1, 16), mat('#0f172a'), 0, 1.66, 0)); // his cap
      people.set('guard', { ...p, key: 'guard', guard: true, seat: v(booth.x, booth.z - 0.15), say: null, trip: null });
    }
    fired = new Set(); tray = 0; lastFire = null; primed = false;
    if (work.length) { setWork(work, true); primed = true; }
  }

  /** Where each person is and what they are doing at minute m of the day. */
  function place(P, m, now) {
    const off = P.offset || 0;
    let pos = P.seat; let heading = 0; let walk = 0; let sit = 0; let shown = true; let status = 'At desk'; let lit = false; let working = false; let eat = false;
    const go = (path, a, b) => { const r = along(path, (m - a) / (b - a)); pos = r.p; heading = r.heading; walk = 1; };
    if (P.guard) {
      const duty = m < H(9) || m >= H(18) || (m >= H(13) && m < H(14));
      status = duty ? 'On duty' : 'Resting'; sit = duty ? 0 : 1; working = duty;
      heading = 0;
    } else if (P.off) {
      shown = false; status = 'On leave'; lit = m > H(7) && m < H(22);
    } else {
      const wake = H(7, 40) + off; const leave = H(8, 26) + off; const arrive = leave + 16;
      const out = H(18) + off * 0.5; const home = out + 16; const bed = H(22, 30) + off;
      if (m < wake || m >= bed) { shown = false; status = 'Asleep'; }
      else if (m < leave) { shown = false; status = 'Getting ready'; lit = true; }
      else if (m < arrive) { go(P.toWork, leave, arrive); status = 'On the way to work'; }
      else if (m < H(9)) { sit = 1; status = 'Ready for 9:00'; }
      else if (m < H(13)) { sit = 1; working = true; }
      else if (m < H(13, 6)) { go(P.toLunch, H(13), H(13, 6)); status = 'Going to lunch'; }
      else if (m < H(13, 54)) { pos = P.toLunch[P.toLunch.length - 1]; heading = P.mealFace; sit = 1; eat = true; status = 'At lunch'; }
      else if (m < H(14)) { go([...P.toLunch].reverse(), H(13, 54), H(14)); status = 'Back from lunch'; }
      else if (m < out) { sit = 1; working = true; }
      else if (m < home) { go([...P.toWork].reverse(), out, home); status = 'Going home'; }
      else { shown = false; status = 'Home'; lit = true; }
      if (working) status = 'At desk';
    }
    // A trip to the tray takes the person off their chair for a few seconds, whatever the clock says.
    if (P.trip && working) {
      const f = (now - P.trip.start) / P.trip.span;
      if (f >= 1) { P.trip = null; tray += 1; }
      else {
        const there = f < 0.5; const k = there ? f * 2 : (f - 0.5) * 2;
        const r = along(there ? P.toTray : [...P.toTray].reverse(), smooth(0, 1, k));
        pos = r.p; heading = r.heading; walk = 1; sit = 0; status = 'Bringing you something';
        P.paper.visible = there;
      }
    } else if (P.paper) P.paper.visible = false;
    return { pos, heading, walk, sit, shown, status, lit, working, eat };
  }

  /** The jobs of the day. On a first load of the live day, what is already past is just counted. */
  function setWork(list, quiet = false) {
    work = list || [];
    if (!people.size) return;
    for (const w of work) {
      const id = `${w.at}|${w.who}|${w.text}`;
      if (fired.has(id)) continue;
      if (quiet && !clockMode.replay && minuteOf(w.at) <= minute) { fired.add(id); if (w.forYou) tray += 1; }
    }
  }
  function fire(w, now) {
    fired.add(`${w.at}|${w.who}|${w.text}`);
    onWork?.(w);
    const P = people.get(w.who) || people.get('guard');
    if (!P) return;
    const span = clockMode.replay ? 2.6 : 7;
    P.say = { text: w.text, until: now + span, hot: w.forYou };
    speaker = P.key;
    const label = labels.get(P.key);
    if (label?.bubble) label.bubble.textContent = w.text;
    if (w.forYou) { if (!P.guard && !P.trip) P.trip = { start: now, span: clockMode.replay ? 3 : 9 }; else tray += 1; }
  }

  /** Live: the real Dubai clock. Replay: the day from midnight, fast. */
  function setClock(mode) {
    clockMode = mode;
    if (mode.replay) { fired = new Set(); tray = 0; replayStart = performance.now() / 1000; for (const P of people.values()) { P.trip = null; P.say = null; } }
    else { fired = new Set(); tray = 0; minute = realMinute(); setWork(work, true); primed = true; }
  }
  let replayStart = 0;
  const realMinute = () => minuteOf(Date.now() / 1000);
  // Replay runs the night fast and the working day slower, so the day is what you watch.
  function replayMinute(sec) {
    const nightRate = 40; const dayRate = 9; // minutes per second
    const dawn = H(7, 30); const dusk = H(18, 45);
    const t1 = dawn / nightRate; const t2 = t1 + (dusk - dawn) / dayRate;
    if (sec < t1) return sec * nightRate;
    if (sec < t2) return dawn + (sec - t1) * dayRate;
    return Math.min(H(24) - 0.01, dusk + (sec - t2) * nightRate);
  }

  // ---------- pointing ----------
  const ray = new THREE.Raycaster(); const pt = new THREE.Vector2();
  let down = null;
  const dom = renderer.domElement;
  const pick = (e) => {
    const box = dom.getBoundingClientRect();
    pt.set(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1);
    ray.setFromCamera(pt, camera);
    const hits = [...people.values()].filter((p) => p.hit && p.g.visible).map((p) => p.hit);
    const h = ray.intersectObjects(hits, false)[0];
    return h ? [...people.values()].find((p) => p.hit === h.object)?.key : null;
  };
  const onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
  const onUp = (e) => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) onPick?.(pick(e)); down = null; };
  const onMove = (e) => { if (e.pointerType === 'mouse' && !e.buttons) dom.style.cursor = pick(e) ? 'pointer' : 'grab'; };
  dom.addEventListener('pointerdown', onDown); dom.addEventListener('pointerup', onUp); dom.addEventListener('pointermove', onMove);

  // ---------- size ----------
  const view = { w: 1, h: 1 };
  function size() {
    view.w = el.clientWidth || 1; view.h = el.clientHeight || 1;
    renderer.setSize(view.w, view.h, false);
    camera.aspect = view.w / view.h; camera.updateProjectionMatrix();
    const far = camera.aspect < 1 ? 1.9 : 1;
    camera.position.set(0, 15 * far, 23 * far);
  }
  const watch = new ResizeObserver(size); watch.observe(el); size();

  const spot = new THREE.Vector3();
  function hang(node, obj, shown, below = false) {
    if (!node) return;
    obj.getWorldPosition(spot);
    spot.project(camera);
    const o = shown && spot.z < 1 ? 1 : 0;
    node.style.opacity = String(o);
    node.style.visibility = o ? 'visible' : 'hidden';
    node.style.transform = `translate(${(((spot.x + 1) / 2) * view.w).toFixed(1)}px, ${(((1 - spot.y) / 2) * view.h).toFixed(1)}px) translate(-50%, ${below ? '0' : '-100%'})`;
  }

  // ---------- every frame ----------
  let frame = 0; let stopped = false; let lastClock = -1;
  const clock = new THREE.Clock();
  const statuses = new Map();
  function step() {
    if (stopped) return;
    frame = requestAnimationFrame(step);
    const now = clock.getElapsedTime();
    const prev = minute;
    minute = clockMode.replay ? replayMinute(performance.now() / 1000 - replayStart) : realMinute();

    // The jobs the clock has just passed. A big jump (a slept tab) is caught up quietly.
    if (lastFire === null || minute < prev) lastFire = minute;
    if (minute - lastFire < 90) {
      for (const w of work) { const wm = minuteOf(w.at); if (wm <= minute && !fired.has(`${w.at}|${w.who}|${w.text}`) && (clockMode.replay ? wm >= 0 : true)) fire(w, now); }
    } else setWork(work, true);
    lastFire = minute;

    // Daylight: the light comes up from 6:00 and goes after 18:30.
    const day = smooth(H(5, 45), H(7, 15), minute) - smooth(H(18), H(19, 30), minute);
    sky.intensity = 0.35 + day * 0.75;
    sun.intensity = 0.15 + day * 1.5;
    sun.color.set(day > 0.6 ? '#fff4e0' : '#c7d2fe');
    lamp.intensity = (1 - day) * 6;

    for (const P of people.values()) {
      if (P.tray) continue;
      const s = place(P, minute, now);
      P.g.visible = s.shown;
      if (P.house) P.house.win.color.set(s.lit ? '#fcd34d' : day > 0.5 ? '#94a3b8' : '#334155');
      P.g.position.copy(s.pos);
      P.g.rotation.y = s.walk ? s.heading : (P.guard ? 0 : s.eat ? P.mealFace : 0);
      const swing = s.walk ? Math.sin(now * 9) * 0.55 : 0;
      P.legs[0].rotation.x = s.sit ? -1.45 : swing;
      P.legs[1].rotation.x = s.sit ? -1.45 : -swing;
      P.body.position.y = s.sit ? -0.17 : s.walk ? Math.abs(Math.sin(now * 9)) * 0.04 : 0;
      const talking = P.say && P.say.until > now;
      const typing = s.working && s.sit && !P.guard;
      P.arms[0].rotation.x = typing ? -1.1 + Math.sin(now * (talking ? 14 : 4) + 1) * (talking ? 0.12 : 0.04) : s.eat ? -0.9 + Math.sin(now * 2) * 0.3 : P.paper.visible ? -1.2 : -swing * 0.8;
      P.arms[1].rotation.x = typing ? -1.1 + Math.sin(now * (talking ? 14 : 4)) * (talking ? 0.12 : 0.04) : s.eat ? -0.6 : P.paper.visible ? -1.2 : swing * 0.8;
      P.head.rotation.x = P.guard && !s.working ? 0.35 : 0; // the guard dozes in the day
      const d = desks.get(P.key);
      if (d) {
        const on = minute >= H(9) && minute < H(18) && !P.off;
        d.screen.color.set(on ? (talking ? '#a5f3fc' : '#bfdbfe') : '#1e293b');
        d.glow.opacity = on ? (talking ? 0.6 + Math.sin(now * 10) * 0.3 : 0.55) : 0.12;
      }
      const label = labels.get(P.key);
      if (label) {
        if (statuses.get(P.key) !== s.status && label.status) { label.status.textContent = s.status; statuses.set(P.key, s.status); }
        // At home the name stands over the house, so a sleeping office still says who lives where.
        hang(label.tag, s.shown ? P.foot : P.house?.g ?? P.foot, !s.eat, true); // at lunch ten names would bury the table
        hang(label.bubble, P.top, s.shown && talking && speaker === P.key);
        if (label.bubble) label.bubble.dataset.hot = P.say?.hot ? '1' : '';
      }
      P.status = s.status;
    }
    trayPapers.forEach((p, k) => { p.visible = k < Math.min(tray, trayPapers.length); });
    const t = labels.get('tray');
    if (t?.tag) { hang(t.tag, people.get('tray').top, true); if (t.count) t.count.textContent = String(tray); }

    if (Math.floor(minute) !== lastClock) { lastClock = Math.floor(minute); onClock?.(minute); }
    controls.update();
    renderer.render(scene, camera);
  }
  step();

  return {
    setStaff,
    // The first list a live floor gets is what already happened today: counted, not played.
    setWork: (l) => { const quiet = !primed && !clockMode.replay; setWork(l, quiet); if (people.size) primed = true; }, setClock, setLabels: (m) => { labels = m; },
    statusOf: (key) => people.get(key)?.status || '',
    minute: () => minute,
    dispose() {
      stopped = true; cancelAnimationFrame(frame); watch.disconnect();
      dom.removeEventListener('pointerdown', onDown); dom.removeEventListener('pointerup', onUp); dom.removeEventListener('pointermove', onMove);
      clear(); controls.dispose(); renderer.dispose(); dom.remove();
    },
  };
}
