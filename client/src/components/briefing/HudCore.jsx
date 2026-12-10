import { useEffect, useRef } from 'react';
import * as THREE from 'three';

/**
 * The Command style's core: a sphere of glowing particles that turns slowly and breathes.
 * It quickens while Reem thinks or listens, and pulses while she speaks. Drawn with Three.js
 * (already in the app for the 3D buildings). Stops drawing when it leaves the screen.
 */
export default function HudCore({ state = 'idle', speaking = false, className = '' }) {
  const box = useRef(null);
  const live = useRef({ state, speaking });
  live.current = { state, speaking };

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return undefined; // no WebGL: the rings around it still show
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.z = 4.2;

    // Points on a sphere, evenly spread (a Fibonacci sphere), each with a little jitter.
    const N = 2200;
    const base = new Float32Array(N * 3);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const t = golden * i;
      const j = 1 + (Math.random() - 0.5) * 0.06;
      base[i * 3] = Math.cos(t) * r * j;
      base[i * 3 + 1] = y * j;
      base[i * 3 + 2] = Math.sin(t) * r * j;
    }
    const pos = new Float32Array(base);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const col = new Float32Array(N * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const dot = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d');
      const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.35, 'rgba(255,255,255,0.85)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(c);
    })();
    const mat = new THREE.PointsMaterial({ size: 0.055, map: dot, vertexColors: true, transparent: true, depthWrite: false });
    const sphere = new THREE.Points(geo, mat);
    scene.add(sphere);

    // An inner glowing heart.
    const heart = new THREE.Mesh(new THREE.SphereGeometry(0.42, 32, 32),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.18 }));
    scene.add(heart);

    // Two thin orbit rings, tilted.
    const ring = (radius, tilt) => {
      const pts = [];
      for (let i = 0; i <= 128; i++) { const a = (i / 128) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius)); }
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45 }));
      l.rotation.x = tilt;
      scene.add(l);
      return l;
    };
    const r1 = ring(1.35, 1.2);
    const r2 = ring(1.5, -0.9);

    // Reem's own colours, the same as the rest of the app: violet on top, pink in the middle,
    // blue at the bottom. Light mode uses the deeper shades, drawn normally (glow-by-adding
    // vanishes on a light background).
    const paint = () => {
      const light = document.documentElement.dataset.mode === 'light';
      const [a, b, c] = (light ? ['#7c3aed', '#db2777', '#0284c7'] : ['#a78bfa', '#f472b6', '#38bdf8']).map((h) => new THREE.Color(h));
      const tmp = new THREE.Color();
      for (let i = 0; i < N; i++) {
        const y = base[i * 3 + 1]; // -1 … 1
        if (y > 0) tmp.copy(b).lerp(a, y); else tmp.copy(b).lerp(c, -y);
        col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
      }
      geo.attributes.color.needsUpdate = true;
      const blend = light ? THREE.NormalBlending : THREE.AdditiveBlending;
      mat.blending = blend; mat.opacity = light ? 0.85 : 1; mat.needsUpdate = true;
      heart.material.color.copy(light ? a : b); heart.material.blending = blend; heart.material.opacity = light ? 0.12 : 0.18; heart.material.needsUpdate = true;
      r1.material.color.copy(a); r2.material.color.copy(c);
    };
    paint();
    const themeWatch = new MutationObserver(paint);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });

    const size = () => {
      const w = el.clientWidth || 1;
      renderer.setSize(w, w, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);

    let visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    io.observe(el);

    let raf;
    const start = performance.now();
    const draw = (now) => {
      raf = requestAnimationFrame(draw);
      if (!visible) return;
      const t = (now - start) / 1000;
      const { state: s, speaking: sp } = live.current;
      const busy = s === 'thinking' || s === 'listening';
      const speed = still ? 0 : busy ? 0.6 : 0.18;
      sphere.rotation.y += speed * 0.016;
      sphere.rotation.x = Math.sin(t * 0.2) * 0.25;
      r1.rotation.z += speed * 0.02;
      r2.rotation.z -= speed * 0.015;
      // The surface breathes; it ripples while Reem speaks or thinks.
      const amp = still ? 0 : sp ? 0.09 : busy ? 0.06 : 0.025;
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        const wave = 1 + Math.sin(t * (sp ? 6 : 2) + base[k + 1] * 6 + base[k] * 3) * amp;
        pos[k] = base[k] * wave; pos[k + 1] = base[k + 1] * wave; pos[k + 2] = base[k + 2] * wave;
      }
      geo.attributes.position.needsUpdate = true;
      heart.scale.setScalar(1 + Math.sin(t * (sp ? 8 : 1.6)) * (sp ? 0.12 : 0.05));
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      themeWatch.disconnect();
      ro.disconnect();
      io.disconnect();
      geo.dispose(); mat.dispose(); dot.dispose();
      heart.geometry.dispose(); heart.material.dispose();
      [r1, r2].forEach((l) => { l.geometry.dispose(); l.material.dispose(); });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={box} className={className} aria-hidden />;
}
