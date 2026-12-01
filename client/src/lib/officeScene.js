import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

// The Office (OfficeView.jsx): Reem's background jobs drawn as people who keep office hours,
// Dubai time. Redrawn on 2026-12-01 in the team view's look (teamScene.js), because the boss
// found the first one a toy: a dark deck in space, Reem the living cloud of light in the middle,
// every employee a disc with their job's icon (as the team view draws agents) at a workstation
// on the ring round her, wired to her. Each one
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

/** A round plate in someone's two colours, run from the top left to the bottom right as the
 *  team view's discs (and the sidebar's) are. */
const discTex = ([from, to]) => paint(128, 128, (g) => {
  const f = g.createLinearGradient(20, 20, 108, 108);
  f.addColorStop(0, from); f.addColorStop(1, to);
  g.fillStyle = f; g.beginPath(); g.arc(64, 64, 60, 0, TAU); g.fill();
});
const ringTex = () => paint(128, 128, (g) => { g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.arc(64, 64, 60, 0, TAU); g.stroke(); });
/** The icon of someone's job, as SVG drawn white; filled in once the browser has drawn it. */
function iconTex(svg) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  if (svg) {
    const img = new Image();
    img.onload = () => { c.getContext('2d').drawImage(img, 0, 0, 128, 128); t.needsUpdate = true; };
    img.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }
  return t;
}
const sprite = (map, color, size, opacity = 1, blending = THREE.NormalBlending) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, color, transparent: true, opacity, depthWrite: false, toneMapped: false, blending }));
  s.scale.set(size, size, 1); return s;
};

/** An employee: a person of real proportions, like the figures in an architect's model, in a
 *  jacket of their colour over a white shirt, with no face drawn. (Capsule people looked like a
 *  cartoon and plain discs did not look like staff, 2026-12-01.) Their job's icon floats over
 *  their head as a badge, the disc the team view gives an agent. Limbs hang from joints so they
 *  can sit, walk and type. */
function person(pair, icon, dot) {
  const color = LIGHT ? pair[1] : pair[0];
  const mat = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.62, metalness: 0, transparent: true, ...(LIGHT ? {} : { emissive: c, emissiveIntensity: 0.18 }), ...extra });
  const jacket = mat(new THREE.Color(pair[0]).lerp(new THREE.Color(pair[1]), 0.55));
  const shirt = mat(LIGHT ? '#ffffff' : '#e7e5f4');
  const trousers = mat(LIGHT ? '#3b3757' : '#2c2848');
  const skin = mat(LIGHT ? '#e4dcd3' : '#b9aea6');
  const hair = mat(LIGHT ? '#2b2533' : '#3a3346');
  const shoe = mat('#1b1826');
  const mats = [jacket, shirt, trousers, skin, hair, shoe];
  const limb = (r1, r2, len, m) => { const x = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, 14), m); x.position.y = -len / 2; return x; };
  const sc = (o, x, y, z) => { o.scale.set(x, y, z); return o; };
  const ball = (r, m) => new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m);
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body); // what sinks onto the chair and bobs
  const hips = at(new THREE.Group(), 0, 0.9, 0); body.add(hips);
  hips.add(sc(ball(0.16, trousers), 1, 0.55, 0.72));
  // Legs: thigh from the hip, shin from the knee, a shoe on the end.
  const leg = (x) => {
    const thigh = at(new THREE.Group(), x, 0, 0); hips.add(thigh);
    thigh.add(limb(0.075, 0.06, 0.44, trousers));
    const knee = at(new THREE.Group(), 0, -0.44, 0); thigh.add(knee);
    knee.add(ball(0.06, trousers)); knee.add(limb(0.058, 0.045, 0.42, trousers));
    const foot = at(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.06, 0.24), shoe), 0, -0.44, 0.05); knee.add(foot);
    return { thigh, knee };
  };
  const legs = [leg(-0.085), leg(0.085)];
  // The torso turned on a lathe: broad at the shoulders, in at the waist, flattened front to back.
  const torso = new THREE.Mesh(new THREE.LatheGeometry([[0.001, 0], [0.15, 0], [0.155, 0.1], [0.14, 0.24], [0.165, 0.38], [0.195, 0.47], [0.165, 0.53], [0.05, 0.57], [0.001, 0.57]].map(([r, y]) => new THREE.Vector2(r, y)), 28), jacket);
  torso.scale.z = 0.6; hips.add(torso);
  // The shirt showing in the open collar.
  const collar = at(new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.2, 3), shirt), 0, 0.46, 0.085);
  collar.rotation.x = Math.PI; collar.scale.z = 0.25; hips.add(collar);
  const neck = at(new THREE.Group(), 0, 0.56, 0); hips.add(neck);
  neck.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.09, 12), skin), 0, 0.04, 0));
  const head = at(new THREE.Group(), 0, 0.09, 0); neck.add(head);
  head.add(sc(at(ball(0.1, skin), 0, 0.11, 0.005), 0.88, 1.12, 0.98));
  const cap = at(new THREE.Mesh(new THREE.SphereGeometry(0.103, 18, 10, 0, TAU, 0, Math.PI * 0.55), hair), 0, 0.125, -0.012);
  cap.scale.set(0.9, 1.1, 1.02); cap.rotation.x = -0.25; head.add(cap);
  // Arms: upper arm from the shoulder, forearm from the elbow, a hand.
  const arm = (x) => {
    const shoulder = at(new THREE.Group(), x, 0.5, 0); hips.add(shoulder);
    shoulder.add(ball(0.062, jacket)); shoulder.add(limb(0.058, 0.048, 0.3, jacket));
    const elbow = at(new THREE.Group(), 0, -0.3, 0); shoulder.add(elbow);
    elbow.add(limb(0.046, 0.036, 0.27, jacket));
    elbow.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.037, 0.037, 0.03, 10), shirt), 0, -0.27, 0)); // a cuff
    elbow.add(sc(at(ball(0.04, skin), 0, -0.31, 0), 0.7, 1.15, 1));
    shoulder.rotation.z = x < 0 ? -0.06 : 0.06;
    return { shoulder, elbow };
  };
  const arms = [arm(-0.205), arm(0.205)];
  // The badge: their job's icon on a disc in their two colours, floating over the head.
  const badge = at(new THREE.Group(), 0, 2.05, 0); g.add(badge);
  const halo = sprite(dot, color, 1.3, LIGHT ? 0.22 : 0.3, glow());
  const plate = sprite(discTex(pair), LIGHT ? 0xffffff : 0xb4b4b4, 0.5);
  const ring = sprite(ringTex(), color, 0.6);
  const mark = sprite(iconTex(icon), 0xffffff, 0.26);
  for (const x of [halo, plate, ring, mark]) badge.add(x);
  halo.renderOrder = 1; plate.renderOrder = 2; ring.renderOrder = 3; mark.renderOrder = 4;
  // The card they carry to the tray, held in front.
  const paper = at(new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.28), neon(LIGHT ? '#ffffff' : '#fdf2f8', 0.95, { side: THREE.DoubleSide })), 0, 0.28, 0.3);
  paper.rotation.x = -0.5; paper.visible = false; hips.add(paper);
  const shade = new THREE.Mesh(new THREE.CircleGeometry(0.4, 32), new THREE.MeshBasicMaterial({ map: dot, color: LIGHT ? '#4c1d95' : color, transparent: true, opacity: LIGHT ? 0.2 : 0.35, depthWrite: false, toneMapped: false, blending: glow() }));
  shade.rotation.x = -Math.PI / 2; shade.position.y = 0.02; g.add(shade);
  const hit = at(new THREE.Mesh(new THREE.SphereGeometry(0.75, 10, 8), new THREE.MeshBasicMaterial({ visible: false })), 0, 1.1, 0);
  g.add(hit);
  const top = at(new THREE.Object3D(), 0, 2.4, 0); g.add(top); // where the bubble hangs
  const foot = at(new THREE.Object3D(), 0, -0.05, 0); g.add(foot); // and the name tag
  return { g, body, hips, legs, arms, head: neck, badge, halo, ring, paper, shade, hit, top, foot, mats };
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

/** A home on the outer ring: a little house with a pitched roof in its person's colour, its
 *  windows warm while someone is in. The door faces the office. (Glass domes did not read as
 *  homes, 2026-12-01.) */
function pod(color) {
  const g = new THREE.Group();
  const W = 1.5; const D = 1.2; const Hh = 0.95;
  const walls = new THREE.BoxGeometry(W, Hh, D);
  g.add(at(new THREE.Mesh(walls, glass('#1a1735', {}, '#ffffff')), 0, Hh / 2, 0));
  const line = (geo, y = 0) => { const l = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, toneMapped: false, transparent: true })); l.position.y = y; return l; };
  const ring = line(walls, Hh / 2); g.add(ring);
  // The roof: a gable run along the width, overhanging the walls a little.
  const tri = new THREE.Shape(); tri.moveTo(-D / 2 - 0.12, 0); tri.lineTo(D / 2 + 0.12, 0); tri.lineTo(0, 0.6); tri.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(tri, { depth: W + 0.16, bevelEnabled: false });
  roofGeo.translate(0, 0, -(W + 0.16) / 2); roofGeo.rotateY(Math.PI / 2);
  const roofMat = new THREE.MeshStandardMaterial({ color: LIGHT ? new THREE.Color(color).lerp(new THREE.Color('#ffffff'), 0.35) : new THREE.Color(color).multiplyScalar(0.45), roughness: 0.55, metalness: LIGHT ? 0 : 0.3 });
  g.add(at(new THREE.Mesh(roofGeo, roofMat), 0, Hh, 0));
  const roofLine = line(roofGeo, Hh); g.add(roofLine); roofLine.material = ring.material;
  g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.36, 0.16), glass('#1a1735', {}, '#ffffff')), 0.42, Hh + 0.45, 0.18)); // a chimney
  // The windows and door are on the side facing the office (-z, the house is turned to face out).
  const win = add('#fde68a', 0.1); const front = -D / 2 - 0.006;
  for (const x of [-0.45, 0.45]) {
    const w = at(new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.3), win), x, 0.58, front); w.rotation.y = Math.PI; g.add(w);
    const f = line(new THREE.PlaneGeometry(0.34, 0.32)); f.material = ring.material; f.position.set(x, 0.58, front - 0.002); f.rotation.y = Math.PI; g.add(f);
  }
  const door = at(new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.56), add(color, 0.5)), 0, 0.28, front); door.rotation.y = Math.PI; g.add(door);
  // A path of light from the door, so the walk to work starts somewhere.
  const step = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.5), add(color, 0.18)); step.rotation.x = -Math.PI / 2; at(step, 0, 0.02, front - 0.28); g.add(step);
  return { g, inner: win, ring: ring.material, door: door.material };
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
      const p = person(pair, s.icon, dot); world.add(p.g);
      const seat = polar(a, R + 0.75);
      // A stool at the lunch table, so a person sitting down to eat has something under them.
      const st = polar(a, RL);
      world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.06, 20), glass('#221f40')), st.x, 0.45, st.z));
      world.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 8), glass('#2e2a52')), st.x, 0.21, st.z));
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
      const p = person(GUARD_PAIR, gp.icon, dot); world.add(p.g);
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
      const talking = P.say && P.say.until > now;
      const typing = s.working && s.sit && !P.guard;
      // Turned to face where they are going, or the desk, or the lunch table.
      P.g.rotation.y = s.walk ? s.heading : (s.eat ? P.mealFace : P.face);
      const dozing = P.guard && !s.working; // the guard rests in the day, head down
      const pace = now * 6.5 + (P.offset || 0);
      const swing = s.walk ? Math.sin(pace) * 0.5 : 0;
      // Seated, the hips drop onto the chair and the thighs come forward; walking, the legs swing
      // and the body rises and falls with each step.
      P.body.position.y = s.sit ? -0.42 : s.walk ? Math.abs(Math.cos(pace)) * 0.03 - 0.02 : 0;
      P.legs[0].thigh.rotation.x = s.sit ? -1.5 : swing; P.legs[1].thigh.rotation.x = s.sit ? -1.5 : -swing;
      P.legs[0].knee.rotation.x = s.sit ? 1.5 : Math.max(0, -swing) * 0.9; P.legs[1].knee.rotation.x = s.sit ? 1.5 : Math.max(0, swing) * 0.9;
      const tap = (k) => Math.sin(now * (talking ? 14 : 5) + k) * (talking ? 0.08 : 0.03);
      const carrying = P.paper.visible;
      P.arms.forEach((A, k) => {
        A.shoulder.rotation.x = typing ? -0.45 + tap(k) : s.eat ? -0.5 : carrying ? -0.55 : (k ? swing : -swing) * 0.7;
        A.elbow.rotation.x = typing ? -1.05 : s.eat ? (k ? -1.3 + Math.sin(now * 2) * 0.3 : -1) : carrying ? -0.9 : s.walk ? -0.25 : -0.12;
      });
      P.head.rotation.x = dozing ? 0.45 : typing ? 0.12 : 0;
      P.hips.rotation.x = typing ? 0.06 : 0;
      // The badge bobs over the head and swells when they have something to say.
      P.badge.position.y = (s.sit ? 1.65 : 2.08) + Math.sin(t * 1.6 + (P.offset || 0)) * 0.04;
      P.badge.scale.setScalar(talking ? 1.35 + Math.sin(t * 8) * 0.05 : 1);
      P.ring.material.opacity = talking ? 1 : typing || P.guard ? 0.85 : 0.6;
      P.halo.material.opacity = (LIGHT ? 0.2 : 0.28) * (talking ? 2 : typing ? 1.2 : 1) * (dozing ? 0.4 : 1);
      P.badge.children.forEach((c) => { if (c !== P.halo && c !== P.ring) c.material.opacity = dozing ? 0.55 : 1; });
      if (P.guard && guardBeam) guardBeam.material.opacity = s.working ? 0.07 + Math.sin(t * 2) * 0.03 : 0;
      if (P.house) {
        P.house.inner.opacity = s.lit ? 0.8 + Math.sin(t * 1.3 + P.offset) * 0.06 : 0.06;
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
