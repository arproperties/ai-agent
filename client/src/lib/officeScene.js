import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

// The Office (OfficeView.jsx): Reem's background jobs drawn as people who keep office hours,
// Dubai time. Redrawn on 2026-12-01 in the team view's look (teamScene.js), because the boss
// found the first one a toy: a dark deck in space, Reem the living cloud of light in the middle,
// every employee a glowing figure at a workstation on the ring round her, wired to her. Each one
// lives in a pod on the outer ring, eats at the ring table round Reem's foot, and walks a lit
// card to the boss's tray at the front. The night guard stands his post beside the tray.
// Where everyone is follows from the minute of the day alone, so the picture is right the moment
// it opens, and "Watch today" just runs the clock fast. The work itself comes from the server
// (office.js): when the clock passes a job, its person says what they did in a bubble and a
// spark runs down their wire into Reem. Nothing here is invented except the walking.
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

// Each employee's two colours, run one into the other like the team view's discs (the agents'
// colours in Avatar.jsx, and a few more in the same spirit). Given in turn round the ring rather
// than from their look, because many share a look (every agent's employee is violet) and the ring
// read as one smear. The light theme draws in both, the dark one glows in the first.
const PAIRS = [
  ['#a78bfa', '#d946ef'], ['#38bdf8', '#6366f1'], ['#fcd34d', '#f97316'], ['#34d399', '#06b6d4'], ['#fb7185', '#db2777'],
  ['#f0abfc', '#c026d3'], ['#7dd3fc', '#0284c7'], ['#fdba74', '#ea580c'], ['#86efac', '#059669'], ['#a5b4fc', '#4f46e5'],
];
const GUARD_PAIR = ['#94a3b8', '#475569'];
// Which theme the deck is being drawn for; set by createOfficeScene (there is one at a time).
let LIGHT = false;
const glow = () => (LIGHT ? THREE.NormalBlending : THREE.AdditiveBlending); // light added to a pale page is not seen
const P1 = '#a78bfa'; const P2 = '#f472b6'; const P3 = '#38bdf8';
const CORE_Y = 3.4;

// ---------- materials ----------

/** A figure's skin. Dark: dark glass with a neon rim and a slow scan line, a hologram. Light: the
 *  person's two colours from feet to head, softly shaded, like the team view's discs stood up. */
function holo([top, bottom], time, dim = 1) {
  return new THREE.ShaderMaterial({
    defines: LIGHT ? { LIGHTMODE: 1 } : {},
    uniforms: { ca: { value: new THREE.Color(top).multiplyScalar(dim) }, cb: { value: new THREE.Color(bottom).multiplyScalar(dim) }, t: time, lit: { value: 1 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying float vY;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vY = w.y; vec4 mv = viewMatrix * w;
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 ca; uniform vec3 cb; uniform float t; uniform float lit; varying vec3 vN; varying vec3 vV; varying float vY;
      void main() { float f = pow(1.0 - clamp(abs(dot(normalize(vN), normalize(vV))), 0.0, 1.0), 2.0);
      #ifdef LIGHTMODE
        vec3 c = mix(cb, ca, smoothstep(0.1, 1.75, vY));
        float d = max(dot(normalize(vN), normalize(vec3(-0.3, 0.8, 0.6))), 0.0);
        vec3 col = c * (0.68 + 0.32 * d) * (0.85 + 0.15 * lit) + vec3(pow(f, 3.0) * 0.3);
      #else
        vec3 c = ca;
        float scan = 0.8 + 0.2 * sin(vY * 38.0 - t * 3.0);
        vec3 col = c * (0.3 + 0.15 * lit) + c * f * (0.5 + 1.1 * lit) * scan;
      #endif
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
// Dark glass on the dark deck; on the light one the same pieces are white, like paper models.
const glass = (color = '#15132b', extra = {}, pale = '#ffffff') => new THREE.MeshStandardMaterial(LIGHT
  ? { color: pale, roughness: 0.55, metalness: 0, ...extra } : { color, roughness: 0.25, metalness: 0.6, ...extra });
const neon = (color, opacity = 1, extra = {}) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, toneMapped: false, depthWrite: false, ...extra });
const add = (color, opacity = 1) => neon(color, opacity, { blending: glow(), side: THREE.DoubleSide });
const at = (o, x = 0, y = 0, z = 0) => { o.position.set(x, y, z); return o; };

function paint(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const dotTex = () => paint(64, 64, (g) => {
  const f = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  f.addColorStop(0, 'rgba(255,255,255,1)'); f.addColorStop(0.4, 'rgba(255,255,255,0.35)'); f.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = f; g.fillRect(0, 0, 64, 64);
});
/** What is on a workstation's screen: lines of text and a little chart, drawn white and tinted. */
const screenTex = () => {
  const t = paint(256, 512, (g, w, h) => {
    for (let y = 8; y < h; y += 14) {
      const n = 3 + Math.floor(Math.random() * 4); let x = 12;
      for (let k = 0; k < n && x < w - 20; k++) { const len = 10 + Math.random() * 60; g.fillStyle = `rgba(255,255,255,${0.35 + Math.random() * 0.5})`; g.fillRect(x, y, len, 5); x += len + 8; }
      if (Math.random() < 0.08) { for (let b = 0; b < 12; b++) { const bh = 6 + Math.random() * 30; g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(14 + b * 18, y + 40 - bh, 10, bh); } y += 44; }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 0.45); return t;
};

/** Reem as a cloud of points on a ball, its surface always moving (as in the team view). */
function orb(radius, count, dot) {
  const base = new Float32Array(count * 3); const pos = new Float32Array(count * 3); const col = new Float32Array(count * 3);
  const [a, b, c] = [P1, P2, P3].map((x) => new THREE.Color(x));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2; const r = Math.sqrt(1 - y * y); const th = i * 2.399963;
    base.set([Math.cos(th) * r, y, Math.sin(th) * r], i * 3);
    const k = new THREE.Color().copy(a).lerp(b, (y + 1) / 2).lerp(c, Math.max(0, Math.sin(th * 0.5)) * 0.6);
    col.set([k.r, k.g, k.b], i * 3);
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)).setAttribute('color', new THREE.BufferAttribute(col, 3));
  const points = new THREE.Points(geo, new THREE.PointsMaterial({ map: dot, size: radius * (LIGHT ? 0.15 : 0.11), vertexColors: true, transparent: true, depthWrite: false, blending: glow(), toneMapped: false }));
  points.userData.tick = (t, stir = 0) => {
    for (let i = 0; i < count; i++) {
      const [x, y, z] = [base[i * 3], base[i * 3 + 1], base[i * 3 + 2]];
      const r = radius * (1 + (0.13 + stir * 0.12) * Math.sin(x * 3.1 + t * 1.3) + 0.1 * Math.sin(y * 4.3 - t * 1.7) + 0.08 * Math.sin(z * 5.2 + t * 0.9));
      pos.set([x * r, y * r, z * r], i * 3);
    }
    geo.attributes.position.needsUpdate = true;
    points.rotation.y = t * 0.15;
  };
  points.userData.tick(0);
  return points;
}

// ---------- the pieces ----------

/** A figure about 1.65 tall, facing +z, in its own neon. */
function person(pair, time) {
  const color = LIGHT ? pair[1] : pair[0];
  const skin = holo(pair, time); const dark = holo(pair, time, LIGHT ? 0.8 : 0.55);
  const face = holo(pair.map((c) => new THREE.Color(c).lerp(new THREE.Color('#ffffff'), LIGHT ? 0.25 : 0.05)), time);
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body);
  const leg = (x) => {
    const p = at(new THREE.Group(), x, 0.62, 0);
    p.add(at(new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.42, 4, 10), dark), 0, -0.3, 0));
    p.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.07, 0.24), dark), 0, -0.6, 0.05));
    body.add(p); return p;
  };
  const legs = [leg(-0.11), leg(0.11)];
  body.add(at(new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.36, 6, 16), skin), 0, 0.98, 0));
  const arm = (x) => {
    const p = at(new THREE.Group(), x, 1.2, 0);
    p.add(at(new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.36, 4, 10), skin), 0, -0.22, 0));
    p.add(at(new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 10), face), 0, -0.45, 0));
    body.add(p); return p;
  };
  const arms = [arm(-0.29), arm(0.29)];
  const head = at(new THREE.Group(), 0, 1.47, 0); body.add(head);
  head.add(new THREE.Mesh(new THREE.SphereGeometry(0.19, 24, 18), face));
  // A visor across the eyes, the one bright line on the face.
  head.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.05, 0.05), neon(LIGHT ? '#312e81' : '#ffffff')), 0, 0.02, 0.16));
  const paper = at(new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.3), neon(color, 0.75, { side: THREE.DoubleSide })), 0, 0.98, 0.32);
  paper.visible = false; body.add(paper);
  const hit = at(new THREE.Mesh(new THREE.SphereGeometry(0.8, 10, 8), new THREE.MeshBasicMaterial({ visible: false })), 0, 0.95, 0);
  g.add(hit);
  const top = at(new THREE.Object3D(), 0, 2, 0); g.add(top); // where the bubble hangs
  const foot = at(new THREE.Object3D(), 0, -0.05, 0); g.add(foot); // and the name tag
  return { g, body, legs, arms, head, paper, hit, top, foot, mats: [skin, dark, face] };
}

/** A workstation: a glass desk edged in the person's neon, a screen floating over it, a chair. */
function desk(color) {
  const g = new THREE.Group();
  const top = new THREE.BoxGeometry(1.7, 0.06, 0.8);
  g.add(at(new THREE.Mesh(top, glass()), 0, 0.76, 0));
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(top), new THREE.LineBasicMaterial({ color, toneMapped: false, transparent: true }));
  at(edge, 0, 0.76, 0); g.add(edge);
  g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.18, 0.73, 12), glass('#1d1a3a')), 0, 0.37, 0));
  // The keyboard, a strip of light under the hands.
  g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.012, 0.18), neon(color, 0.8)), 0, 0.8, -0.18));
  // The screen floats over the far edge, facing the seat.
  const tex = screenTex();
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.72), add(color, 0.85));
  scr.material.map = tex; at(scr, 0, 1.42, 0.22); scr.rotation.y = Math.PI; scr.rotation.x = 0.12; g.add(scr);
  if (LIGHT) { // on a pale page the screen needs a pane of its own behind the lines
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.72), neon('#ffffff', 0.75, { side: THREE.DoubleSide }));
    pane.position.copy(scr.position); pane.rotation.copy(scr.rotation); pane.translateZ(-0.01); g.add(pane);
  }
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1.24, 0.76)), new THREE.LineBasicMaterial({ color, toneMapped: false, transparent: true }));
  frame.position.copy(scr.position); frame.rotation.copy(scr.rotation); g.add(frame);
  // The pad on the floor, which lights up while its person works.
  const pad = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.18, 6), add(color, 0.3));
  pad.rotation.x = -Math.PI / 2; at(pad, 0, 0.02, -0.25); g.add(pad);
  const fill = new THREE.Mesh(new THREE.CircleGeometry(1.05, 6), add(color, 0.05));
  fill.rotation.x = -Math.PI / 2; at(fill, 0, 0.015, -0.25); g.add(fill);
  const chair = at(new THREE.Group(), 0, 0, -0.75); g.add(chair);
  chair.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.07, 0.48), glass('#221f40')), 0, 0.45, 0));
  chair.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.06), glass('#221f40')), 0, 0.78, -0.23));
  chair.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.42, 8), glass('#2e2a52')), 0, 0.22, 0));
  return { g, tex, scr: scr.material, edge: edge.material, frame: frame.material, pad: pad.material, fill: fill.material };
}

/** A home pod on the outer ring: a glass dome on a lit ring, its light on while someone is in. */
function pod(color) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.95, 28, 14, 0, TAU, 0, Math.PI / 2), glass('#191636', { transparent: true, opacity: LIGHT ? 0.28 : 0.85, depthWrite: !LIGHT })));
  const inner = new THREE.Mesh(new THREE.SphereGeometry(0.7, 20, 10, 0, TAU, 0, Math.PI / 2), add(color, 0.1));
  g.add(inner);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.97, 0.035, 8, 48), neon(color));
  ring.rotation.x = Math.PI / 2; at(ring, 0, 0.03, 0); g.add(ring);
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.55), add(color, 0.5));
  at(door, 0, 0.3, 0.93); g.add(door);
  return { g, inner: inner.material, ring: ring.material, door: door.material };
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

export function createOfficeScene(el, { light = false, onPick, onWork, onClock } = {}) {
  LIGHT = !!light;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: LIGHT });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = LIGHT ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping; // the light theme's colours as they are
  el.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scene = new THREE.Scene();
  const time = { value: 0 }; // shared by every figure's scan line
  const dot = dotTex();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 400);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.enablePan = false;
  controls.maxPolarAngle = Math.PI / 2 - 0.1; controls.minDistance = 5; controls.maxDistance = 60;
  controls.autoRotate = !still; controls.autoRotateSpeed = 0.3;
  controls.addEventListener('start', () => { controls.autoRotate = false; });

  // The sky: a deep gradient that warms at dawn and dusk and lifts a little by day.
  const skyU = { top: { value: new THREE.Color('#03020a') }, mid: { value: new THREE.Color('#0d0b24') } };
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(180, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: skyU,
    vertexShader: 'varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 mid; varying vec3 vP; void main() { float h = clamp(vP.y * 2.2, 0.0, 1.0); gl_FragColor = vec4(mix(mid, top, h), 1.0); }',
  }));
  // The light theme has no sky: the deck stands on the page itself, as the team view does.
  if (!LIGHT) scene.add(skyDome);
  const stars = new Float32Array(700 * 3);
  for (let i = 0; i < 700; i++) { const p = new THREE.Vector3().randomDirection().multiplyScalar(60 + Math.random() * 80); p.y = Math.abs(p.y) * 0.9 + 2; stars.set([p.x, p.y, p.z], i * 3); }
  const starMat = new THREE.PointsMaterial({ map: dot, size: 0.7, color: '#c4b5fd', transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  if (!LIGHT) scene.add(new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(stars, 3)), starMat));

  const hemi = LIGHT ? new THREE.HemisphereLight('#ffffff', '#ddd6fe', 2) : new THREE.HemisphereLight('#a5b4fc', '#0b0a1a', 0.6);
  const coreLight = new THREE.PointLight('#c4b5fd', LIGHT ? 0 : 30, 26, 1.6);
  coreLight.position.set(0, CORE_Y, 0);
  const key = new THREE.DirectionalLight('#ffffff', LIGHT ? 1.4 : 0.6); key.position.set(-8, 12, 10);
  scene.add(hemi, coreLight, key);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.7, 0.5, 0.18);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  let world = null;
  let people = new Map(); // key → { ...person, key, seat, face, paths, offset, guard, off, say, trip }
  let labels = new Map();
  let desks = new Map();
  let wires = new Map(); // key → { curve, mat, sparks, color }
  let bursts = []; // sparks carrying a finished job into Reem (and on to the tray)
  let trayCards = [];
  let rings = []; // the floor's lit circles, brighter at night
  let core = null;
  let guardBeam = null;
  let trayCurve = null;
  let work = [];
  let fired = new Set();
  let tray = 0;
  let clockMode = { replay: false };
  let minute = 0;
  let lastFire = null;
  let speaker = null; // only the newest one to speak has a bubble, or the floor fills with them
  let primed = false; // has this floor had its first list of the day yet
  let R = 7; // the ring of desks

  const v = (x, z) => new THREE.Vector3(x, 0, z);
  const polar = (a, r) => v(Math.sin(a) * r, Math.cos(a) * r);
  function clear() {
    if (!world) return;
    scene.remove(world);
    world.traverse((o) => { o.geometry?.dispose(); for (const m of [].concat(o.material || [])) { if (m.map && m.map !== dot) m.map.dispose(); m.dispose(); } });
    world = null; people = new Map(); desks = new Map(); wires = new Map(); bursts = []; trayCards = []; rings = []; core = null; guardBeam = null;
  }

  /** Lay out the deck for these people. */
  function setStaff(staff) {
    clear();
    world = new THREE.Group(); scene.add(world);
    const crew = staff.filter((s) => s.key !== 'guard');
    const GAP = 0.5; // the open arc at the front, for the tray and the guard
    const span = TAU - GAP * 2;
    const step = crew.length > 1 ? span / (crew.length - 1) : 0;
    R = Math.max(6.5, crew.length > 1 ? 3.3 / step : 6.5);
    const RH = R + 4.8; const RL = 3.5; // the pods, and the lunch seats
    const angleOf = (i) => (crew.length > 1 ? GAP + i * step : Math.PI);

    // The deck: dark glass, a polar grid, and lit circles under the desks, the table and the pods.
    const deck = new THREE.Mesh(new THREE.CircleGeometry(RH + 2.4, 96), glass('#0a0918', { roughness: 0.75, metalness: 0.25 }, '#f6f4ff')); // matt, or Reem's light shines off it in a white streak
    deck.rotation.x = -Math.PI / 2;
    // On the light page there is no slab: the grid lies on the page itself, as the team view's does.
    if (!LIGHT) world.add(deck);
    if (!LIGHT) world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(RH + 2.4, RH + 2.1, 0.6, 96, 1, true), glass('#12102a')), 0, -0.3, 0));
    // The light page's ground is the team view's: one plain square grid of fine violet lines, and
    // nothing else on the floor; the dark deck keeps its round grid and lit circles.
    const size = Math.ceil((RH + 2.4) * 2.3);
    const grid = LIGHT ? new THREE.GridHelper(size, Math.round(size / 1.25), '#8b5cf6', '#8b5cf6') : new THREE.PolarGridHelper(RH + 2.4, 24, 10, 96, P1, P1);
    grid.material.transparent = true; grid.material.opacity = LIGHT ? 0.28 : 0.14; grid.position.y = 0.005; world.add(grid);
    if (!LIGHT) for (const [r, w, c, o] of [[RH + 2.38, 0.08, P1, 0.9], [R + 1.95, 0.04, P1, 0.35], [R - 0.75, 0.03, P3, 0.3], [RL + 0.55, 0.04, P2, 0.3], [RH - 1.2, 0.03, P1, 0.25]]) {
      const m = new THREE.Mesh(new THREE.RingGeometry(r - w, r, 128), add(c, o));
      m.rotation.x = -Math.PI / 2; m.position.y = 0.01; world.add(m); rings.push({ m: m.material, o });
    }

    // Reem in the middle, over her pedestal, with the lunch table round her foot.
    world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(1, 1.25, 0.5, 48), glass('#1a1736')), 0, 0.25, 0));
    const ped = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.04, 8, 64), neon(P1)); ped.rotation.x = Math.PI / 2; at(ped, 0, 0.5, 0); world.add(ped);
    world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.9, CORE_Y - 0.5, 32, 1, true), add(P1, 0.12)), 0, 0.5 + (CORE_Y - 0.5) / 2, 0));
    core = orb(1.55, 2600, dot); at(core, 0, CORE_Y, 0); world.add(core);
    const table = new THREE.Mesh(new THREE.RingGeometry(1.9, 2.85, 96), glass('#1b1838', { transparent: true, opacity: LIGHT ? 0.55 : 0.9, side: THREE.DoubleSide }));
    table.rotation.x = -Math.PI / 2; at(table, 0, 0.74, 0); world.add(table);
    for (const r of [1.9, 2.85]) { const e = new THREE.Mesh(new THREE.TorusGeometry(r, 0.02, 6, 96), neon(P2, 0.45)); e.rotation.x = Math.PI / 2; at(e, 0, 0.76, 0); world.add(e); }
    if (!LIGHT) world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.72, 48, 1, true), glass('#14122a', { side: THREE.DoubleSide })), 0, 0.37, 0));

    // The boss's tray at the front: a lit pad where the cards pile up.
    const trayAt = polar(0, R + 0.2);
    world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.8, 6), glass('#1d1a3a')), trayAt.x, 0.4, trayAt.z));
    const trayRing = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.03, 6, 6), neon(P2)); trayRing.rotation.x = Math.PI / 2; at(trayRing, trayAt.x, 0.82, trayAt.z); world.add(trayRing);
    for (let k = 0; k < 14; k++) {
      const c = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.016, 0.3), neon('#f9a8d4', 0.7));
      at(c, trayAt.x + (Math.random() - 0.5) * 0.05, 0.83 + k * 0.025, trayAt.z + (Math.random() - 0.5) * 0.05);
      c.rotation.y = (Math.random() - 0.5) * 0.4; c.visible = false; world.add(c); trayCards.push(c);
    }
    const trayTop = at(new THREE.Object3D(), trayAt.x, 1.55, trayAt.z); world.add(trayTop);
    people.set('tray', { top: trayTop, tray: true });
    trayCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, CORE_Y, 0), new THREE.Vector3(trayAt.x, CORE_Y + 1.2, trayAt.z * 0.5), new THREE.Vector3(trayAt.x, 0.95, trayAt.z));

    crew.forEach((s, i) => {
      const pair = PAIRS[i % PAIRS.length];
      const color = LIGHT ? pair[1] : pair[0];
      const a = angleOf(i);
      const d = desk(color);
      d.g.position.copy(polar(a, R)); d.g.rotation.y = a + Math.PI; world.add(d.g); desks.set(s.key, d);
      const h = pod(color); h.g.position.copy(polar(a, RH)); h.g.rotation.y = a; world.add(h.g);
      const p = person(pair, time); world.add(p.g);
      const seat = polar(a, R + 0.75);
      // The wire from the screen to Reem, with sparks running in while its person works.
      const from = polar(a, R - 0.25).setY(1.8);
      const curve = new THREE.QuadraticBezierCurve3(from, polar(a, R * 0.5).setY(CORE_Y + 2.2), new THREE.Vector3(0, CORE_Y, 0).add(polar(a, 1.1)));
      const wire = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(40)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.25, toneMapped: false, blending: glow(), depthWrite: false }));
      world.add(wire);
      const sparks = [0, 0.5].map((ph) => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color, transparent: true, depthWrite: false, blending: glow(), toneMapped: false })); sp.scale.setScalar(0.35); world.add(sp); return { sp, ph }; });
      wires.set(s.key, { curve, mat: wire.material, sparks, color });
      // Round the desk on the way in to the table, and round the outer ring to the tray.
      const side = a + 0.22;
      const out = R + 2.3;
      const arc = []; const n = 10;
      for (let k = 0; k <= n; k++) { const b = a * (1 - k / n) + (a > Math.PI ? TAU : 0) * (k / n); arc.push(polar(b, out)); }
      people.set(s.key, {
        ...p, key: s.key, seat, face: a + Math.PI, off: !!s.off, house: h, offset: (i * 7) % 15, color,
        mealFace: a + Math.PI,
        toWork: [polar(a, RH - 0.95), seat],
        toLunch: [seat, polar(side, R + 0.75), polar(side, RL + 0.4), polar(a, RL)],
        toTray: [seat, ...arc, polar(0, R + 1.25)],
        say: null, trip: null,
      });
    });

    // The night guard's post, out in front beside the tray, with a scanner light that is on while he is on duty.
    const gp = staff.find((s) => s.key === 'guard');
    if (gp) {
      const post = polar(-0.16, R + 3.4);
      world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.9, 0.12, 6), glass('#1d1a3a')), post.x, 0.06, post.z));
      const gr = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.03, 6, 6), neon(P3)); gr.rotation.x = Math.PI / 2; at(gr, post.x, 0.13, post.z); world.add(gr);
      guardBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 3, 6, 1, true), add(P3, 0.08)); at(guardBeam, post.x, 1.6, post.z); world.add(guardBeam);
      const p = person(GUARD_PAIR, time); world.add(p.g);
      p.body.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.08, 18), neon(P3)), 0, 1.64, 0)); // his cap
      people.set('guard', { ...p, key: 'guard', guard: true, seat: post.clone().setY(0.12), face: Math.atan2(-post.x, -post.z), say: null, trip: null });
    }
    whole();
    fired = new Set(); tray = 0; lastFire = null; primed = false;
    if (work.length) { setWork(work, true); primed = true; }
  }

  /** Where each person is and what they are doing at minute m of the day. */
  function place(P, m, now) {
    const off = P.offset || 0;
    let pos = P.seat; let heading = P.face; let walk = 0; let sit = 0; let shown = true; let status = 'At desk'; let lit = false; let working = false; let eat = false;
    const go = (path, a, b) => { const r = along(path, (m - a) / (b - a)); pos = r.p; heading = r.heading; walk = 1; };
    if (P.guard) {
      const duty = m < H(9) || m >= H(18) || (m >= H(13) && m < H(14));
      status = duty ? 'On duty' : 'Resting'; working = duty;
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
  function spark(curve, color, dur, then) {
    if (!world) return;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color, transparent: true, depthWrite: false, blending: glow(), toneMapped: false }));
    sp.scale.setScalar(0.9); world.add(sp);
    bursts.push({ sp, curve, start: performance.now() / 1000, dur, then });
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
    // The job runs down the wire into Reem; if it is for the boss, on from her to the tray.
    const wire = wires.get(P.key);
    if (wire) spark(wire.curve, wire.color, clockMode.replay ? 0.9 : 1.6, () => { if (core) core.userData.kick = 1; if (w.forYou && trayCurve) spark(trayCurve, P2, 1.1); });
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
  /** The camera's place to take in the whole deck: further back on a phone held upright. */
  function whole() {
    const far = (R + 6.5) * 2.0 * Math.min(Math.max(1, 1.5 / camera.aspect), 2.2);
    camera.position.set(0, far * 0.58, far);
    controls.target.set(0, 0.6, 0);
  }
  function size() {
    view.w = el.clientWidth || 1; view.h = el.clientHeight || 1;
    renderer.setSize(view.w, view.h, false);
    composer.setSize(view.w, view.h);
    camera.aspect = view.w / view.h; camera.updateProjectionMatrix();
    whole();
  }
  const watch = new ResizeObserver(size); watch.observe(el); size();

  const spot = new THREE.Vector3();
  function hang(node, obj, shown, below = false) {
    if (!node) return;
    obj.getWorldPosition(spot);
    const dist = spot.distanceTo(camera.position);
    spot.project(camera);
    const o = shown && spot.z < 1 ? 1 : 0;
    node.style.opacity = String(o);
    node.style.visibility = o ? 'visible' : 'hidden';
    node.style.zIndex = String(Math.max(1, Math.round(900 - dist * 8)));
    node.style.transform = `translate(${(((spot.x + 1) / 2) * view.w).toFixed(1)}px, ${(((1 - spot.y) / 2) * view.h).toFixed(1)}px) translate(-50%, ${below ? '0' : '-100%'})`;
  }

  // ---------- every frame ----------
  let frame = 0; let stopped = false; let lastClock = -1;
  const clock = new THREE.Clock();
  const statuses = new Map();
  // Kept near black at every hour, as the team view is: by day it only lifts to a deep navy.
  const NIGHT_TOP = new THREE.Color('#020108'); const NIGHT_MID = new THREE.Color('#07061a');
  const DAY_TOP = new THREE.Color('#04040f'); const DAY_MID = new THREE.Color('#0d1030');
  const DUSK = new THREE.Color('#3a1235');
  function step() {
    if (stopped) return;
    frame = requestAnimationFrame(step);
    const now = clock.getElapsedTime();
    const t = still ? 2 : now;
    time.value = t;
    const prev = minute;
    minute = clockMode.replay ? replayMinute(performance.now() / 1000 - replayStart) : realMinute();

    // The jobs the clock has just passed. A big jump (a slept tab) is caught up quietly.
    if (lastFire === null || minute < prev) lastFire = minute;
    if (minute - lastFire < 90) {
      for (const w of work) { const wm = minuteOf(w.at); if (wm <= minute && !fired.has(`${w.at}|${w.who}|${w.text}`)) fire(w, now); }
    } else setWork(work, true);
    lastFire = minute;

    // The sky lifts by day, glows rose at dawn and dusk, and is deep night otherwise.
    const day = smooth(H(5, 45), H(7, 15), minute) - smooth(H(18), H(19, 30), minute);
    const edge = Math.max(Math.exp(-(((minute - H(6, 40)) / 45) ** 2)), Math.exp(-(((minute - H(18, 40)) / 45) ** 2)));
    skyU.top.value.copy(NIGHT_TOP).lerp(DAY_TOP, day);
    skyU.mid.value.copy(NIGHT_MID).lerp(DAY_MID, day).lerp(DUSK, edge * 0.6);
    starMat.opacity = 0.25 + (1 - day) * 0.65;
    if (!LIGHT) hemi.intensity = 0.35 + day * 0.5;
    for (const r of rings) r.m.opacity = r.o * (0.7 + (1 - day) * 0.5);

    if (core) {
      const kick = core.userData.kick = Math.max(0, (core.userData.kick || 0) - 0.02);
      core.userData.tick(t, kick);
      core.scale.setScalar(1 + kick * 0.15);
      if (!LIGHT) coreLight.intensity = 22 + Math.sin(t * 1.6) * 4 + kick * 30;
    }

    for (const P of people.values()) {
      if (P.tray) continue;
      const s = place(P, minute, now);
      P.g.visible = s.shown;
      P.g.position.copy(s.pos);
      P.g.rotation.y = s.walk ? s.heading : (s.eat ? P.mealFace : P.face);
      const swing = s.walk ? Math.sin(now * 9) * 0.55 : 0;
      P.legs[0].rotation.x = s.sit ? -1.45 : swing;
      P.legs[1].rotation.x = s.sit ? -1.45 : -swing;
      P.body.position.y = s.sit ? -0.17 : s.walk ? Math.abs(Math.sin(now * 9)) * 0.04 : 0;
      const talking = P.say && P.say.until > now;
      const typing = s.working && s.sit && !P.guard;
      for (const m of P.mats) m.uniforms.lit.value = P.guard ? (s.working ? 1 : 0.45) : talking ? 1.4 : 1;
      P.arms[0].rotation.x = typing ? -1.1 + Math.sin(now * (talking ? 14 : 4) + 1) * (talking ? 0.12 : 0.04) : s.eat ? -0.9 + Math.sin(now * 2) * 0.3 : P.paper.visible ? -1.2 : -swing * 0.8;
      P.arms[1].rotation.x = typing ? -1.1 + Math.sin(now * (talking ? 14 : 4)) * (talking ? 0.12 : 0.04) : s.eat ? -0.6 : P.paper.visible ? -1.2 : swing * 0.8;
      P.head.rotation.x = P.guard && !s.working ? 0.35 : 0; // the guard dozes in the day
      if (P.guard && guardBeam) guardBeam.material.opacity = s.working ? 0.07 + Math.sin(t * 2) * 0.03 : 0;
      if (P.house) {
        P.house.inner.opacity = s.lit ? 0.35 + Math.sin(t * 1.3 + P.offset) * 0.05 : 0.04;
        P.house.door.opacity = s.lit ? 0.8 : 0.2;
        P.house.ring.opacity = s.lit ? 1 : 0.45;
      }
      const d = desks.get(P.key);
      if (d) {
        const on = minute >= H(9) && minute < H(18) && !P.off;
        d.scr.opacity = on ? (talking ? 0.95 : 0.7) : 0.08;
        d.frame.opacity = on ? 1 : 0.25;
        d.edge.opacity = on ? 0.9 : 0.3;
        d.pad.opacity = typing ? (talking ? 0.9 : 0.55) : 0.12;
        d.fill.opacity = typing ? (talking ? 0.18 : 0.08) : 0.02;
        if (on && !still) d.tex.offset.y -= (talking ? 0.02 : 0.0025);
      }
      const wire = wires.get(P.key);
      if (wire) {
        wire.mat.opacity = typing ? (talking ? 0.8 : 0.35) : 0.07;
        for (const { sp, ph } of wire.sparks) {
          const f = (t * (talking ? 0.9 : 0.3) + ph + P.offset * 0.07) % 1;
          sp.position.copy(wire.curve.getPoint(f));
          sp.material.opacity = typing ? Math.sin(f * Math.PI) : 0;
        }
      }
      const label = labels.get(P.key);
      if (label) {
        if (statuses.get(P.key) !== s.status && label.status) { label.status.textContent = s.status; statuses.set(P.key, s.status); }
        // At home the name stands by the pod, so a sleeping deck still says who lives where.
        hang(label.tag, s.shown ? P.foot : P.house?.g ?? P.foot, !s.eat, true); // at lunch ten names would bury the table
        hang(label.bubble, P.top, s.shown && talking && speaker === P.key);
        if (label.bubble) label.bubble.dataset.hot = P.say?.hot ? '1' : '';
      }
      P.status = s.status;
    }
    // Sparks carrying a finished job.
    const sec = performance.now() / 1000;
    bursts = bursts.filter((b) => {
      const f = (sec - b.start) / b.dur;
      if (f >= 1) { world?.remove(b.sp); b.sp.material.dispose(); b.then?.(); return false; }
      b.sp.position.copy(b.curve.getPoint(f));
      b.sp.scale.setScalar(0.6 + Math.sin(f * Math.PI) * 0.6);
      return true;
    });
    trayCards.forEach((c, k) => { c.visible = k < Math.min(tray, trayCards.length); });
    const tl = labels.get('tray');
    if (tl?.tag && people.get('tray')) { hang(tl.tag, people.get('tray').top, true); if (tl.count) tl.count.textContent = String(tray); }

    if (Math.floor(minute) !== lastClock) { lastClock = Math.floor(minute); onClock?.(minute); }
    controls.update();
    if (LIGHT) renderer.render(scene, camera); else composer.render(); // no bloom on a pale page: it only greys it
  }
  step();

  return {
    setStaff,
    // The first list a live floor gets is what already happened today: counted, not played.
    setWork: (l) => { const quiet = !primed && !clockMode.replay; setWork(l, quiet); if (people.size) primed = true; }, setClock, setLabels: (m) => { labels = m; },
    statusOf: (k) => people.get(k)?.status || '',
    minute: () => minute,
    dispose() {
      stopped = true; cancelAnimationFrame(frame); watch.disconnect();
      dom.removeEventListener('pointerdown', onDown); dom.removeEventListener('pointerup', onUp); dom.removeEventListener('pointermove', onMove);
      clear(); controls.dispose(); composer.dispose(); dot.dispose(); renderer.dispose(); dom.remove();
    },
  };
}
