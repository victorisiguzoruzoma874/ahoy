// The haunting of Whisper Steps (island id 'rumour_rock'): the dead wood (haunted-trees.ts), a permanent cold ground mist that
// thickens at dusk and night, pale wisps gathering over the graves, ruins and summit, a few crows perched on dead trees or
// circling the peak, a lantern swaying on the ruined pier and rags tied to a dead tree. Island-local coordinates (the group is a
// child of the island group). Detail scales with the quality tier (low: dead wood and mist only); everything is seeded from
// hashes (no Math.random) and disposed with the view. The sickly colouring of the ground lives in haunted-ground.ts and the
// ruined landing in ruined-landing.ts.
import * as THREE from 'three';
import { groundY, islandLayout, shoreRadius, type IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import type { IslandExtra, IslandExtraCtx } from './island-extras';
import { hashStr } from './mesher';
import { glowTexture } from './settlements';
import { buildDeadWood, type DeadWood } from './haunted-trees';
import { buildDeadSilhouettes, type Silhouettes } from './tree-silhouette';
import { HAUNTED_ISLAND } from './ruined-landing';
import { buildSpirits } from './haunted-spirits';
import { buildWraiths } from './haunted-wraiths';

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** How much of each haunting a quality tier gets. */
export interface HauntTier { mist: number; wisps: number; perched: number; circling: number; lantern: boolean; rags: number }
export const HAUNT_TIERS: Record<Quality, HauntTier> = {
  low: { mist: 22, wisps: 0, perched: 0, circling: 0, lantern: false, rags: 0 },
  medium: { mist: 36, wisps: 24, perched: 4, circling: 2, lantern: true, rags: 1 },
  high: { mist: 54, wisps: 48, perched: 7, circling: 4, lantern: true, rags: 3 },
};

/** 0 = day, 1 = deep night: the haunting's strength. */
export const nightOf = (daylight: number): number => 1 - smooth(0.12, 0.6, daylight);

const strip = (g: THREE.BufferGeometry): THREE.BufferGeometry => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** A perched crow, about 0.45 m long, facing +Z: body, head, beak, tail. */
function perchedCrowGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(strip(new THREE.SphereGeometry(0.5, 6, 4).scale(0.11, 0.1, 0.24).translate(0, 0.1, 0)));
  parts.push(strip(new THREE.SphereGeometry(0.5, 5, 4).scale(0.1, 0.1, 0.11).translate(0, 0.2, 0.2)));
  parts.push(strip(new THREE.ConeGeometry(0.03, 0.12, 4).rotateX(Math.PI / 2).translate(0, 0.19, 0.31)));
  parts.push(strip(new THREE.ConeGeometry(0.07, 0.3, 4).rotateX(-Math.PI / 2).translate(0, 0.08, -0.36)));
  return mergeParts(parts);
}

/** A crow on the wing, wings spread: body plus two triangular wings and a tail (about 1 m across). */
function flyingCrowGeometry(): THREE.BufferGeometry {
  const body = strip(new THREE.SphereGeometry(0.5, 6, 4).scale(0.1, 0.09, 0.3));
  const tail = strip(new THREE.ConeGeometry(0.07, 0.3, 4).rotateX(-Math.PI / 2).translate(0, 0, -0.35));
  const wing = (s: number): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    const v = [0, 0, 0.14, s * 0.62, 0.06, -0.02, 0, 0, -0.18,   0, 0, 0.14, 0, 0, -0.18, s * 0.62, 0.06, -0.02];
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.computeVertexNormals();
    return g;
  };
  return mergeParts([body, tail, wing(1), wing(-1)]);
}

/** Concatenate non-indexed, position+normal geometries (no dependency on the examples' merge helpers). */
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [];
  for (const p of parts) {
    if (!p.getAttribute('normal')) p.computeVertexNormals();
    for (const v of Array.from(p.getAttribute("position").array)) pos.push(v);
    for (const v of Array.from(p.getAttribute("normal").array)) nor.push(v);
    p.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.computeBoundingSphere();
  return g;
}

export interface HauntedStats { deadTrees: number; mist: number; wisps: number; perched: number; circling: number; rags: number; lantern: boolean }

/** The handle returned for tests and tooling on top of the generic IslandExtra. */
export interface HauntedView extends IslandExtra {
  stats: HauntedStats;
  deadWood: DeadWood;
  mistSprites: THREE.Sprite[];
  wisps: THREE.Points | null;
  wraiths: ReturnType<typeof buildWraiths>;
}

export function buildHauntedView(def: IslandDef, quality: Quality): IslandExtra | null {
  if (def.id !== HAUNTED_ISLAND) return null;
  const tier = HAUNT_TIERS[quality];
  const lay = islandLayout(def);
  const group = new THREE.Group();
  group.name = `haunted:${def.id}`;
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => { owned.push(o); return o; };
  const hash = (k: string, salt = 0): number => hashStr(`${def.id}.${k}`, salt);

  // Dead trees and bushes.
  const wood = buildDeadWood(def, quality);
  group.add(wood.group);

  // Places the haunting gathers: graves first, then ruins, wrecks, the summit, the landing.
  const haunts: { x: number; z: number; r: number; w: number }[] = [];
  for (const p of lay.pois) {
    const w = p.kind === 'graves' ? 3 : p.kind === 'ruin' || p.kind === 'wreckage' ? 2 : p.id.endsWith('summit_perch') || p.kind === 'cave' ? 1.5 : 0;
    if (w) haunts.push({ x: p.x - def.x, z: p.z - def.z, r: Math.min(10, p.radius * 0.7), w });
  }
  const landing = lay.settlements[0];
  if (landing) haunts.push({ x: landing.x - def.x, z: landing.z - def.z, r: 7, w: 1.5 });
  if (!haunts.length) haunts.push({ x: 0, z: 0, r: 12, w: 1 });
  const totalW = haunts.reduce((a, h) => a + h.w, 0);
  const pickHaunt = (u: number) => { let a = u * totalW; for (const h of haunts) { a -= h.w; if (a <= 0) return h; } return haunts[haunts.length - 1]; };

  // ── Mist: low, layered, drifting sprites hugging the ground. ──
  const glow = glowTexture();
  const mistMat = own(new THREE.SpriteMaterial({ map: glow, color: '#aebcc0', transparent: true, depthWrite: false, opacity: 0.15 }));
  const mist: { s: THREE.Sprite; base: THREE.Vector3; ph: number; amp: number }[] = [];
  for (let i = 0; i < tier.mist; i++) {
    // Half over the island at large, half drawn to the haunted places.
    let x: number, z: number;
    if (i % 2) { const h = pickHaunt(hash('mh', i)), a = hash('ma', i) * Math.PI * 2, r = Math.sqrt(hash('mr', i)) * (h.r + 6); x = h.x + Math.cos(a) * r; z = h.z + Math.sin(a) * r; }
    else { const a = hash('ma', i) * Math.PI * 2, r = (0.1 + 0.9 * Math.sqrt(hash('mr', i))) * shoreRadius(def, a) * 0.98; x = Math.cos(a) * r; z = Math.sin(a) * r; }
    const layer = i % 3;     // three layers: just above the ground, knee-to-hip, and a thin high veil
    const y = Math.max(groundY(def.x + x, def.z + z), 0) + 0.7 + layer * 1.25;
    const s = new THREE.Sprite(mistMat);
    s.position.set(x, y, z);
    s.scale.set(16 + 22 * hash('mw', i), 2.6 + layer * 0.9, 1);
    s.userData.skipAutoShadow = true;
    mist.push({ s, base: s.position.clone(), ph: hash('mp', i) * 20, amp: 3 + 5 * hash('mm', i) });
    group.add(s);
  }

  // ── Wisps: faint blue-white lights drifting and bobbing round the haunted places. ──
  let wisps: THREE.Points | null = null;
  const wispData: { h: (typeof haunts)[number]; ph: number; ang: number; r: number; speed: number; lift: number; bob: number }[] = [];
  let wispPos: Float32Array | null = null, wispCol: Float32Array | null = null;
  const wispMat = tier.wisps ? own(new THREE.PointsMaterial({ map: glow, size: 1.7, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true })) : null;
  if (tier.wisps && wispMat) {
    for (let i = 0; i < tier.wisps; i++) {
      const h = pickHaunt(hash('wh', i));
      wispData.push({ h, ph: hash('wp', i) * 50, ang: hash('wa', i) * Math.PI * 2, r: 1 + hash('wr', i) * (h.r + 2), speed: (0.08 + 0.18 * hash('ws', i)) * (hash('wd', i) < 0.5 ? -1 : 1), lift: 0.5 + hash('wl', i) * 2.2, bob: 0.3 + hash('wb', i) * 0.5 });
    }
    wispPos = new Float32Array(tier.wisps * 3); wispCol = new Float32Array(tier.wisps * 3);
    const g = own(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(wispPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(wispCol, 3).setUsage(THREE.DynamicDrawUsage));
    wisps = new THREE.Points(g, wispMat);
    wisps.frustumCulled = false; wisps.userData.skipAutoShadow = true; wisps.visible = false;
    group.add(wisps);
  }

  // ── Shrouded figures, green grave-lights and a dark cloud canopy (medium and up). ──
  const spirits = buildSpirits(def, quality, haunts, glow);
  group.add(spirits.group);

  // ── Floating wraiths: hooded reapers drifting over the whole island (visual only; all tiers). ──
  const wraiths = buildWraiths(def, quality);
  group.add(wraiths.group);

  // ── Crows: perched on dead trees, and a few circling the peak. ──
  const perchSpots = wood.perches;
  const perchedSpots: typeof perchSpots = [];
  const usedTrees = new Set<number>();
  for (let k = 0; k < perchSpots.length && perchedSpots.length < tier.perched + tier.rags; k++) {
    const sp = perchSpots[Math.floor(hash('pk', k) * perchSpots.length)];
    if (usedTrees.has(sp.tree)) continue;
    usedTrees.add(sp.tree); perchedSpots.push(sp);
  }
  const crowMat = own(new THREE.MeshStandardMaterial({ color: '#17181c', roughness: 0.9, metalness: 0, side: THREE.DoubleSide, flatShading: true }));
  let perchedMesh: THREE.InstancedMesh | null = null, flyMesh: THREE.InstancedMesh | null = null;
  const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), ee = new THREE.Euler(0, 0, 0, 'YXZ'), pp = new THREE.Vector3(), ss = new THREE.Vector3();
  const nPerched = Math.min(tier.perched, perchedSpots.length);
  if (nPerched) {
    const geo = own(perchedCrowGeometry());
    perchedMesh = new THREE.InstancedMesh(geo, crowMat, nPerched);
    for (let i = 0; i < nPerched; i++) {
      const sp = perchedSpots[i];
      m4.compose(pp.set(sp.x, sp.y + 0.02, sp.z), qq.setFromEuler(ee.set(0, sp.yaw + (hash('py', i) - 0.5), 0)), ss.setScalar(1.15));
      perchedMesh.setMatrixAt(i, m4);
    }
    perchedMesh.userData.skipAutoShadow = true; perchedMesh.castShadow = false; perchedMesh.instanceMatrix.needsUpdate = true;
    perchedMesh.computeBoundingSphere();
    group.add(perchedMesh);
  }
  const circ = Array.from({ length: tier.circling }, (_, i) => ({
    r: def.radius * (0.18 + 0.22 * hash('cr', i)), h: def.peak * 0.85 + 8 + hash('ch', i) * 10, w: (0.16 + 0.1 * hash('cw', i)) * (i % 2 ? -1 : 1), ph: hash('cp', i) * Math.PI * 2, wob: hash('cb', i) * 10,
  }));
  if (circ.length) {
    const geo = own(flyingCrowGeometry());
    flyMesh = new THREE.InstancedMesh(geo, crowMat, circ.length);
    flyMesh.frustumCulled = false; flyMesh.userData.skipAutoShadow = true; flyMesh.castShadow = false; flyMesh.visible = false;
    flyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(flyMesh);
  }

  // ── Props: a lantern swaying on the pier's landward post, rags tied to dead trees. ──
  let lantern: { pivot: THREE.Group; glow: THREE.Sprite } | null = null;
  const dock = landing?.buildings.find(b => b.kind === 'dock');
  const lanternMat = tier.lantern ? own(new THREE.SpriteMaterial({ map: glow, color: '#a6dcff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.6 })) : null;
  if (tier.lantern && dock && lanternMat) {
    const sin = Math.sin(dock.yaw), cos = Math.cos(dock.yaw);
    const lx = dock.w / 2 + 0.05, lz = -dock.d / 2 + 0.7;   // landward corner of the deck (local +X across, +Z seaward)
    const px = dock.x - def.x + lx * cos + lz * sin, pz = dock.z - def.z - lx * sin + lz * cos;
    const wood2 = own(new THREE.MeshStandardMaterial({ color: '#3a3128', roughness: 1 }));
    const postGeo = own(new THREE.CylinderGeometry(0.06, 0.08, 2.6, 5).translate(0, 1.3, 0));
    const armGeo = own(new THREE.BoxGeometry(0.7, 0.06, 0.06).translate(-0.3, 2.55, 0));
    const lampGeo = own(new THREE.BoxGeometry(0.2, 0.28, 0.2));
    const lampMat = own(new THREE.MeshBasicMaterial({ color: '#cdeeff' }));
    const root = new THREE.Group();
    root.position.set(px, dock.y, pz); root.rotation.y = dock.yaw;
    root.add(new THREE.Mesh(postGeo, wood2), new THREE.Mesh(armGeo, wood2));
    const pivot = new THREE.Group();
    pivot.position.set(-0.6, 2.55, 0);
    const lamp = new THREE.Mesh(lampGeo, lampMat); lamp.position.y = -0.55;
    const chain = new THREE.Mesh(own(new THREE.CylinderGeometry(0.012, 0.012, 0.42, 3).translate(0, -0.21, 0)), wood2);
    const gl = new THREE.Sprite(lanternMat); gl.position.y = -0.55; gl.scale.setScalar(1.6);
    pivot.add(chain, lamp, gl);
    root.add(pivot);
    root.traverse(o => { o.userData.skipAutoShadow = true; });
    group.add(root);
    lantern = { pivot, glow: gl };
  }
  const rags: { mesh: THREE.Mesh; base: Float32Array; ph: number }[] = [];
  const ragSpots = perchedSpots.slice(nPerched, nPerched + tier.rags);
  if (ragSpots.length) {
    const ragMat = own(new THREE.MeshStandardMaterial({ color: '#6f6a5c', roughness: 1, side: THREE.DoubleSide }));
    ragSpots.forEach((sp, i) => {
      const geo = own(new THREE.PlaneGeometry(0.3, 1.1, 2, 5).translate(0, -0.55, 0));
      const mesh = new THREE.Mesh(geo, ragMat);
      mesh.position.set(sp.x, sp.y, sp.z); mesh.rotation.y = sp.yaw; mesh.userData.skipAutoShadow = true;
      group.add(mesh);
      rags.push({ mesh, base: new Float32Array(geo.getAttribute('position').array as Float32Array), ph: hash('rg', i) * 9 });
    });
  }

  const stats: HauntedStats = { deadTrees: wood.instances, mist: mist.length, wisps: wispData.length, perched: nPerched, circling: circ.length, rags: rags.length, lantern: !!lantern };
  let visibleNow = true;
  // Seen from afar the dead wood is drawn as one tiny bare-branch stand-in per tree (tree-silhouette.ts): same spots, heights and lean.
  let deadSil: Silhouettes | null = null, woodFar = false;

  const view: HauntedView = {
    name: 'haunted', group, stats, deadWood: wood, mistSprites: mist.map(m => m.s), wisps, wraiths,
    update(c: IslandExtraCtx): void {
      const night = nightOf(c.daylight);
      // Beyond the island's surroundings only the dead wood stays drawn.
      const show = c.close;
      const dist = Math.hypot(c.cam.x - def.x, c.cam.z - def.z) - def.radius * 1.15, wantFar = woodFar ? dist > 610 : dist > 690;
      if (wantFar !== woodFar) {
        woodFar = wantFar;
        if (wantFar && !deadSil) {
          const layout = islandLayout(def).trees, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), p = new THREE.Vector3(), sc = new THREE.Vector3();
          deadSil = buildDeadSilhouettes(layout, t => {
            const yaw = hashStr(`${t.x.toFixed(2)},${t.z.toFixed(2)}`, 1) * Math.PI * 2, g = t.w ?? 1;
            q.setFromEuler(e.set(0, yaw, 0)); p.set(t.x - def.x, t.y - 0.1, t.z - def.z); sc.set(t.h * g, t.h, t.h * g);
            return m4.clone().compose(p, q, sc);
          });
          group.add(deadSil.group);
        }
        wood.group.visible = !woodFar;
        if (deadSil) deadSil.group.visible = woodFar;
      }
      if (show !== visibleNow) { visibleNow = show; for (const ch of group.children) if (ch !== wood.group && ch !== deadSil?.group) ch.visible = show; }
      if (!show) return;
      const t = c.t;
      spirits.update(t, night, c.cam, def.x, def.z, c.rain);
      wraiths.update(t, night, c.cam, def.x, def.z, c.rain, c.windDir ?? 0.6, c.wind);
      mistMat.opacity = 0.2 + 0.24 * night + 0.06 * c.rain;
      mistMat.color.set(c.daylight > 0.4 ? '#aebcc0' : '#5f7090');
      for (const m of mist) m.s.position.set(m.base.x + Math.sin(t * 0.05 + m.ph) * m.amp, m.base.y + Math.sin(t * 0.11 + m.ph * 2) * 0.25, m.base.z + Math.cos(t * 0.043 + m.ph) * m.amp);

      if (wisps && wispPos && wispCol) {
        const bright = 0.1 + 0.9 * night;
        wisps.visible = bright > 0.05;
        for (let i = 0; i < wispData.length; i++) {
          const w = wispData[i], a = w.ang + t * w.speed, r = w.r * (0.75 + 0.25 * Math.sin(t * 0.21 + w.ph));
          const x = w.h.x + Math.cos(a) * r, z = w.h.z + Math.sin(a) * r;
          const y = Math.max(groundY(def.x + x, def.z + z), 0) + w.lift + Math.sin(t * 0.8 + w.ph) * w.bob;
          wispPos[i * 3] = x; wispPos[i * 3 + 1] = y; wispPos[i * 3 + 2] = z;
          // Slow swells and a quick flicker; they dim out and in rather than blink.
          const f = bright * (0.35 + 0.65 * Math.max(0, Math.sin(t * 0.35 + w.ph * 1.7))) * (0.85 + 0.15 * Math.sin(t * 3.1 + w.ph));
          wispCol[i * 3] = 0.5 * f; wispCol[i * 3 + 1] = 0.78 * f; wispCol[i * 3 + 2] = 1.0 * f;
        }
        (wisps.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        (wisps.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      }

      if (flyMesh) {
        // Crows roost at dusk: they circle only by day and early evening.
        const out = smooth(0.2, 0.45, c.daylight) * (1 - clamp01(c.rain * 1.2));
        flyMesh.visible = out > 0.02;
        if (flyMesh.visible) {
          circ.forEach((b, i) => {
            const th = b.ph + t * b.w, sgn = Math.sign(b.w);
            const x = Math.cos(th) * b.r, z = Math.sin(th) * b.r, y = b.h + Math.sin(t * 0.5 + b.wob) * 1.6;
            const dx = -Math.sin(th) * sgn, dz = Math.cos(th) * sgn;
            qq.setFromEuler(ee.set(Math.sin(t * 0.7 + b.wob) * 0.06, Math.atan2(dx, dz), -0.35 * sgn));
            m4.compose(pp.set(x, y, z), qq, ss.setScalar(1.25 * out));
            flyMesh!.setMatrixAt(i, m4);
          });
          flyMesh.instanceMatrix.needsUpdate = true;
        }
      }

      if (lantern) {
        const sway = (0.1 + 0.25 * clamp01(c.wind)) * Math.sin(t * 1.3) + 0.04 * Math.sin(t * 3.7);
        lantern.pivot.rotation.z = sway; lantern.pivot.rotation.x = 0.05 * Math.sin(t * 1.1 + 1);
        lantern.glow.scale.setScalar(1.3 + 0.35 * night + 0.15 * Math.sin(t * 7.3) * Math.sin(t * 2.9));
        lanternMat!.opacity = 0.35 + 0.5 * night;
      }
      for (const r of rags) {
        const pos = r.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const k = 0.25 + 0.9 * clamp01(c.wind);
        for (let i = 0; i < pos.count; i++) {
          const depth = -r.base[i * 3 + 1] / 1.1;   // 0 at the knot, 1 at the tattered end
          pos.setZ(i, Math.sin(t * (2 + 3 * k) - depth * 4 + r.ph + r.base[i * 3]) * 0.22 * k * depth);
          pos.setX(i, r.base[i * 3] + Math.sin(t * 1.7 + r.ph + depth * 3) * 0.08 * k * depth);
        }
        pos.needsUpdate = true;
      }
    },
    dispose(): void {
      wood.dispose(); spirits.dispose(); wraiths.dispose();
      for (const o of owned) o.dispose();
      perchedMesh?.dispose(); flyMesh?.dispose();
      group.removeFromParent();
    },
  };
  return view;
}
