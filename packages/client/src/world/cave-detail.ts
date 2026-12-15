// Extra dressing for every cave interior: puddles with ripples and drips, thin trickling streams, mineral crystals, calcite
// flowstone sheets and rimstone terraces on the walls and floor, moss and ferns near the light, roots hanging near the exit,
// bone piles, old campsites, mining timbers and plank walks in the wider tunnels, cobwebs in the corners and roosting bats.
// Visual only: nothing changes `caveDepth`. Solid-looking things keep clear of the spawn, the exit circle, the narrow tunnels
// (timbers need 4+ m of free width beyond the posts) and the arena's centre disc.
//
//  * `planDetail(cave, quality)`  pure, deterministic (seeded by cave.seed), capped per quality tier and scaled by cave size.
//  * `CaveDetail`                 builds the instanced meshes from a plan; `update` only advances shader time.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { caveDepth, caveFloorY, caveRoofY, hash, type CaveDef } from '@ahoy/shared';
import { fernGeometry, vineGeometry } from './cave-geometry';
import { GLSL_NOISE, TAU, depthGrad, disposeTree, pointScale, planeMatrix, wallMount } from './cave-fx';
import { planExit } from './cave-exit';
import type { Quality } from '../state/store';

export interface DetailCaps {
  puddles: number; drips: number; trickles: number; crystals: number; flows: number; terraces: number; ferns: number; moss: number;
  bonePiles: number; camps: number; timbers: number; planks: number; webs: number; batClusters: number; roots: number;
}
/** Base budget per quality tier (scaled by `detailScale` for the size of the cave). */
export const DETAIL_CAPS: Record<Quality, DetailCaps> = {
  low: { puddles: 6, drips: 0, trickles: 0, crystals: 6, flows: 6, terraces: 0, ferns: 6, moss: 8, bonePiles: 2, camps: 0, timbers: 0, planks: 0, webs: 0, batClusters: 2, roots: 6 },
  medium: { puddles: 14, drips: 4, trickles: 3, crystals: 14, flows: 12, terraces: 1, ferns: 14, moss: 18, bonePiles: 4, camps: 1, timbers: 3, planks: 1, webs: 6, batClusters: 5, roots: 14 },
  high: { puddles: 26, drips: 8, trickles: 6, crystals: 26, flows: 20, terraces: 3, ferns: 28, moss: 32, bonePiles: 8, camps: 3, timbers: 6, planks: 2, webs: 14, batClusters: 10, roots: 28 },
};
/** Total walkable length of the cave's passages, and from it a budget factor (small crevices get fewer things, Hushwater more). */
export function detailScale(c: CaveDef): number {
  let len = 0; for (const [a, b] of c.edges) len += Math.hypot(c.nodes[b]!.x - c.nodes[a]!.x, c.nodes[b]!.z - c.nodes[a]!.z);
  if (c.arena) len *= 1.6;   // boss caves are one wide route (halls 14-34 m across, no side branches), so their length alone undercounts the floor and walls to dress
  return THREE.MathUtils.clamp(len / 200, 0.4, 2.4);   // (the caves are about twice as long as they were, so the per-metre density stays the same)
}
const cap = (n: number, k: number): number => (n === 0 ? 0 : Math.max(1, Math.round(n * k)));

export interface P3 { x: number; y: number; z: number }
export interface DetailPlan {
  caps: DetailCaps;
  puddles: (P3 & { r: number; phase: number; roofY: number; drip: boolean })[];
  terraces: { x: number; z: number; dx: number; dz: number; n: number; r: number }[];
  trickles: { pts: P3[]; w: number }[];
  crystals: (P3 & { nx: number; nz: number; s: number; hue: number; n: number; seed: number })[];
  flows: (P3 & { nx: number; nz: number; w: number; h: number })[];
  ferns: (P3 & { s: number; yaw: number })[];
  moss: (P3 & { nx: number; nz: number; r: number; wall: boolean })[];
  bonePiles: (P3 & { yaw: number })[];
  camps: (P3 & { yaw: number })[];
  timbers: { x1: number; z1: number; x2: number; z2: number; y: number; beamY: number }[];
  planks: (P3 & { yaw: number; seed: number })[];
  webs: (P3 & { nx: number; nz: number; s: number })[];
  bats: (P3 & { n: number; seed: number })[];
  roots: (P3 & { len: number })[];
}

export function planDetail(c: CaveDef, quality: Quality): DetailPlan {
  const caps = DETAIL_CAPS[quality], k = detailScale(c), sd = c.seed + 2203, n0 = c.nodes[0]!, arena = c.arena ?? null, ex = planExit(c);
  const dist = (x: number, z: number, o: { x: number; z: number }): number => Math.hypot(x - o.x, z - o.z);
  const inPool = (x: number, z: number, pad = 0.6): boolean => !!c.pool && dist(x, z, c.pool) < c.pool.r + pad;
  const inArena = (x: number, z: number, f = 0.75): boolean => !!arena && dist(x, z, arena) < arena.r * f;
  /** Solid-ish props: away from the spawn, the exit and its approach, the pool and the arena's centre. */
  const solidOk = (x: number, z: number): boolean => dist(x, z, c.spawn) > 2.6 && dist(x, z, n0) > 3 && dist(x, z, ex) > 4 && !inPool(x, z, 0.4) && !inArena(x, z) && c.containers.every(o => dist(x, z, o) > 1.8);
  const { x0, z0, x1, z1 } = c.bounds;
  /** Seeded scatter of open-floor spots. */
  const scatter = (count: number, salt: number, test: (x: number, z: number, d: number, i: number) => boolean, tries = 90): { x: number; z: number; i: number }[] => {
    const out: { x: number; z: number; i: number }[] = [];
    for (let i = 0; i < count * tries && out.length < count; i++) {
      const x = x0 + hash(i, salt, sd) * (x1 - x0), z = z0 + hash(i, salt + 1, sd) * (z1 - z0), d = caveDepth(c, x, z).d;
      if (d > 0.6 && test(x, z, d, i)) out.push({ x, z, i });
    }
    return out;
  };
  const apart = (list: { x: number; z: number }[], gap: number) => (x: number, z: number): boolean => list.every(o => Math.hypot(o.x - x, o.z - z) > gap);
  const plan: DetailPlan = { caps, puddles: [], terraces: [], trickles: [], crystals: [], flows: [], ferns: [], moss: [], bonePiles: [], camps: [], timbers: [], planks: [], webs: [], bats: [], roots: [] };

  // Puddles (the first few get a dripping stalactite above them).
  const pud = scatter(cap(caps.puddles, k), 11, (x, z, d) => d < 4.2 && !inPool(x, z, 0.5) && dist(x, z, c.spawn) > 1.2);
  pud.forEach((s, j) => {
    const fy = caveFloorY(c, s.x, s.z), ry = caveRoofY(c, s.x, s.z);
    plan.puddles.push({ x: s.x, y: fy, z: s.z, r: 0.35 + hash(s.i, 12, sd) * 0.75, phase: hash(s.i, 13, sd), roofY: ry, drip: j < cap(caps.drips, k) && ry - fy > 2 });
  });
  // Rimstone terraces: a little staircase of rimmed pools along a wall.
  scatter(cap(caps.terraces, k), 21, (x, z, d) => d > 1.2 && d < 3 && solidOk(x, z)).forEach(s => {
    const g = depthGrad(c, s.x, s.z), dx = -g.z, dz = g.x, n = 4 + Math.floor(hash(s.i, 22, sd) * 3), r = 0.55 + hash(s.i, 23, sd) * 0.25;
    let ok = true; for (let q = 0; q < n; q++) if (caveDepth(c, s.x + dx * q * 1.2, s.z + dz * q * 1.2).d < 0.7 || inPool(s.x + dx * q * 1.2, s.z + dz * q * 1.2, 0.3)) ok = false;
    if (ok && g.x + g.z !== 0) plan.terraces.push({ x: s.x, z: s.z, dx, dz, n, r });
  });
  // Trickles: a seep high on the wall, running downhill across the floor.
  scatter(cap(caps.trickles, k), 31, (x, z, d) => d > 1 && d < 3.2).forEach(s => {
    const g = depthGrad(c, s.x, s.z), m = wallMount(c, s.x, s.z, -g.x, -g.z, 0.7, 6, 1.2);
    if (!m) return;
    const pts: P3[] = [{ x: m.x + m.nx * 0.15, y: m.y + 0.04, z: m.z + m.nz * 0.15 }];
    let dirx = m.nx, dirz = m.nz;
    for (let i = 0; i < 14; i++) {
      const p = pts[pts.length - 1]!, e = 0.4, gx = caveFloorY(c, p.x + e, p.z) - caveFloorY(c, p.x - e, p.z), gz = caveFloorY(c, p.x, p.z + e) - caveFloorY(c, p.x, p.z - e), gl = Math.hypot(gx, gz);
      if (gl > 0.03) { dirx = dirx * 0.5 - (gx / gl) * 0.5; dirz = dirz * 0.5 - (gz / gl) * 0.5; const l = Math.hypot(dirx, dirz) || 1; dirx /= l; dirz /= l; }
      const x = p.x + dirx * 0.8, z = p.z + dirz * 0.8;
      if (caveDepth(c, x, z).d < 0.2) break;
      pts.push({ x, y: caveFloorY(c, x, z) + 0.04, z });
    }
    if (pts.length >= 5) plan.trickles.push({ pts, w: 0.18 + hash(s.i, 32, sd) * 0.2 });
  });
  // Crystals and flowstone sheets on the walls.
  const wallSpots = (count: number, salt: number, rise: () => number, minGap: number, test: (x: number, z: number) => boolean = () => true): { m: NonNullable<ReturnType<typeof wallMount>>; i: number }[] => {
    const out: { m: NonNullable<ReturnType<typeof wallMount>>; i: number }[] = [];
    for (const s of scatter(count * 3, salt, (x, z, d) => d > 1 && d < 3.4 && test(x, z))) {
      if (out.length >= count) break;
      const g = depthGrad(c, s.x, s.z), m = wallMount(c, s.x, s.z, -g.x, -g.z, rise(), 6, minGap);
      if (m && dist(m.x, m.z, n0) > 2.5) out.push({ m, i: s.i });
    }
    return out;
  };
  wallSpots(cap(caps.crystals, k), 41, () => 0.6 + hash(1, 2, sd) * 0.6, 1.0).forEach(({ m, i }) => plan.crystals.push({ x: m.x, y: m.y, z: m.z, nx: m.nx, nz: m.nz, s: 0.35 + hash(i, 42, sd) * 0.55, hue: Math.floor(hash(i, 43, sd) * 3), n: 3 + Math.floor(hash(i, 44, sd) * 3), seed: i }));
  wallSpots(cap(caps.flows, k), 51, () => 0.8, 1.4).forEach(({ m, i }) => plan.flows.push({ x: m.x, y: m.y, z: m.z, nx: m.nx, nz: m.nz, w: 0.5 + hash(i, 52, sd) * 0.7, h: 0.9 + hash(i, 53, sd) * 1.3 }));
  // Moss and ferns where the light is (the exit, lanterns and glow moss).
  const lights = [ex, ...c.decor.filter(d => d.kind === 'lantern' || d.kind === 'moss')];
  const nearLight = (x: number, z: number, r: number): boolean => lights.some(l => dist(x, z, l) < r);
  scatter(cap(caps.ferns, k), 61, (x, z, d) => d < 3.4 && nearLight(x, z, 14) && dist(x, z, c.spawn) > 1.2 && !inPool(x, z, 0.3)).forEach(s => plan.ferns.push({ x: s.x, y: caveFloorY(c, s.x, s.z) - 0.03, z: s.z, s: 0.5 + hash(s.i, 62, sd) * 0.8, yaw: hash(s.i, 63, sd) * TAU }));
  const nMoss = cap(caps.moss, k);
  scatter(Math.ceil(nMoss * 0.6), 71, (x, z, d) => d < 3 && nearLight(x, z, 16) && !inPool(x, z, 0.2)).forEach(s => plan.moss.push({ x: s.x, y: caveFloorY(c, s.x, s.z) + 0.02, z: s.z, nx: 0, nz: 0, r: 0.3 + hash(s.i, 72, sd) * 0.6, wall: false }));
  wallSpots(Math.floor(nMoss * 0.4), 81, () => 0.5, 1.2, (x, z) => nearLight(x, z, 16)).forEach(({ m, i }) => plan.moss.push({ x: m.x, y: m.y, z: m.z, nx: m.nx, nz: m.nz, r: 0.35 + hash(i, 82, sd) * 0.6, wall: true }));
  // Roots hang from the roof near the exit.
  scatter(cap(caps.roots, k), 91, (x, z) => dist(x, z, ex) < 15).forEach(s => {
    const ry = caveRoofY(c, s.x, s.z), len = Math.min(0.5 + hash(s.i, 92, sd) * 1.6, ry - caveFloorY(c, s.x, s.z) - 2.4);
    if (len >= 0.45) plan.roots.push({ x: s.x, y: ry + 0.1, z: s.z, len });
  });
  // Bone piles in the nooks, campsites in the halls.
  scatter(cap(caps.bonePiles, k), 101, (x, z, d) => d > 0.9 && d < 2.4 && solidOk(x, z)).forEach(s => plan.bonePiles.push({ x: s.x, y: caveFloorY(c, s.x, s.z), z: s.z, yaw: hash(s.i, 102, sd) * TAU }));
  const camps: { x: number; z: number }[] = [];
  scatter(cap(caps.camps, k), 111, (x, z, d) => d > 1.4 && d < 3.6 && solidOk(x, z) && caveDepth(c, x, z).r >= 3.4 && apart(camps, 14)(x, z)).forEach(s => { camps.push(s); plan.camps.push({ x: s.x, y: caveFloorY(c, s.x, s.z), z: s.z, yaw: hash(s.i, 112, sd) * TAU }); });
  // Timbers: frames in wide passages only (4 m of free width remain beyond the posts); plank walks along open floor.
  const nTim = cap(caps.timbers, k), nPl = cap(caps.planks, k);
  const framed: { x: number; z: number }[] = [];
  c.edges.forEach(([a, b], ei) => {
    const A = c.nodes[a]!, B = c.nodes[b]!, L = Math.hypot(B.x - A.x, B.z - A.z), tx = (B.x - A.x) / (L || 1), tz = (B.z - A.z) / (L || 1), px = -tz, pz = tx;
    for (let s = 5 + hash(ei, 121, sd) * 4; s < L - 4 && plan.timbers.length < nTim; s += 9 + hash(ei, 122, sd) * 5) {
      const x = A.x + tx * s, z = A.z + tz * s;
      if (!solidOk(x, z) || !apart(framed, 8)(x, z) || caveDepth(c, x, z).d < 1.5) continue;
      const reach = (sg: number): number => { let q = 0; while (q < 12 && caveDepth(c, x + px * sg * (q + 0.2), z + pz * sg * (q + 0.2)).d >= 0.8) q += 0.2; return q; };
      const l = reach(1), r = reach(-1);
      if (l + r < 5.4) continue;
      const x1p = x + px * (l - 0.45), z1p = z + pz * (l - 0.45), x2p = x - px * (r - 0.45), z2p = z - pz * (r - 0.45), fy = Math.max(caveFloorY(c, x1p, z1p), caveFloorY(c, x2p, z2p));
      const roof = Math.min(caveRoofY(c, x1p, z1p), caveRoofY(c, x2p, z2p), caveRoofY(c, x, z));
      if (roof - fy < 3.0) continue;
      framed.push({ x, z }); plan.timbers.push({ x1: x1p, z1: z1p, x2: x2p, z2: z2p, y: fy, beamY: Math.min(roof - 0.25, fy + 3.1) });
    }
    if (plan.planks.length < nPl * 12 && ei > 0 && L > 10 && hash(ei, 123, sd) < 0.6) {
      const s0 = 3 + hash(ei, 124, sd) * (L - 12), yaw = Math.atan2(tx, tz);
      const okRun = [0, 2, 4, 6, 7].every(q => { const x = A.x + tx * (s0 + q), z = A.z + tz * (s0 + q); return caveDepth(c, x, z).d > 1.2 && !inPool(x, z, 0.5) && dist(x, z, c.spawn) > 1.5 && !inArena(x, z, 0.95); });
      if (okRun && plan.planks.length < nPl * 12) for (let q = 0; q < 12; q++) { const x = A.x + tx * (s0 + q * 0.6), z = A.z + tz * (s0 + q * 0.6); plan.planks.push({ x, y: caveFloorY(c, x, z), z, yaw, seed: q }); }
    }
  });
  // Cobwebs in the corners where the wall meets the roof, bats roosting on the roof of the halls.
  wallSpots(cap(caps.webs, k), 131, () => 1.9, 0.3).forEach(({ m, i }) => { if (m.roof - m.y < 1.6) plan.webs.push({ x: m.x, y: m.y + 0.5, z: m.z, nx: m.nx, nz: m.nz, s: 0.8 + hash(i, 132, sd) * 0.9 }); });
  scatter(cap(caps.batClusters, k), 141, (x, z, d) => d > 1.2 && d < 5 && dist(x, z, ex) > 8 && caveDepth(c, x, z).r >= 3.2 && !inArena(x, z, 0.5)).forEach(s => plan.bats.push({ x: s.x, y: caveRoofY(c, s.x, s.z), z: s.z, n: 4 + Math.floor(hash(s.i, 142, sd) * 5), seed: s.i }));
  return plan;
}

// ───────── Geometry (merged, vertex-coloured) ─────────

function tint(g: THREE.BufferGeometry, hex: number, jitter = 0.1): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, col = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { const k = 1 + Math.sin(i * 12.9898 + hex) * jitter; col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
const merge = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => { const flat = parts.map(p => (p.index ? p.toNonIndexed() : p)); const g = mergeGeometries(flat)!; parts.forEach(p => p.dispose()); flat.forEach(p => p.dispose()); return g; };
const rot = (g: THREE.BufferGeometry, x: number, y: number, z: number): THREE.BufferGeometry => g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(x, y, z)));

/** A heap of old bones with a skull and a few ribs (about 0.8 m across). */
export function bonePileGeometry(seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [], h = (i: number): number => hash(i, 3, seed);
  for (let i = 0; i < 7; i++) parts.push(tint(rot(new THREE.CylinderGeometry(0.03, 0.036, 0.4 + h(i) * 0.3, 5), Math.PI / 2 + (h(i + 9) - 0.5) * 0.4, h(i + 20) * TAU, (h(i + 30) - 0.5) * 0.5).translate((h(i + 40) - 0.5) * 0.5, 0.05 + h(i + 50) * 0.08, (h(i + 60) - 0.5) * 0.5), 0xd9d2bd, 0.08));
  parts.push(tint(new THREE.SphereGeometry(0.11, 7, 5).scale(1, 0.85, 1.15).translate(0.12, 0.1, -0.1), 0xe0dac6, 0.05));
  parts.push(tint(new THREE.BoxGeometry(0.07, 0.05, 0.06).translate(0.12, 0.05, -0.2), 0xcfc7b0));
  for (let i = 0; i < 3; i++) parts.push(tint(new THREE.TorusGeometry(0.16, 0.012, 3, 8, Math.PI).rotateX(Math.PI / 2).rotateZ(0.2).translate(-0.15 + i * 0.07, 0.04 + i * 0.01, 0.15), 0xd2cab5));
  return merge(parts);
}

/** A dead camp: ash circle ringed with stones, charred logs, a bedroll scrap and a broken crate (about 2 m across). */
export function campGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(new THREE.CylinderGeometry(0.55, 0.6, 0.03, 12).translate(0, 0.015, 0), 0x2a2724, 0.15));
  for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; parts.push(tint(new THREE.IcosahedronGeometry(0.1 + (i % 3) * 0.02, 0).translate(Math.cos(a) * 0.68, 0.07, Math.sin(a) * 0.68), 0x6b665c, 0.2)); }
  for (const a of [0.4, 2.1]) parts.push(tint(rot(new THREE.CylinderGeometry(0.05, 0.06, 0.7, 6), 0, 0, Math.PI / 2).rotateY(a).translate(0, 0.08, 0), 0x1d1814, 0.2));
  parts.push(tint(rot(new THREE.CylinderGeometry(0.15, 0.15, 0.95, 8), 0, 0, Math.PI / 2).rotateY(0.5).translate(-1.15, 0.15, 0.4), 0x6e5a48, 0.12));
  parts.push(tint(rot(new THREE.CylinderGeometry(0.16, 0.16, 0.04, 8), 0, 0, Math.PI / 2).rotateY(0.5).translate(-0.7, 0.15, 0.2), 0x3a2e24));
  parts.push(tint(new THREE.BoxGeometry(0.5, 0.05, 0.12).rotateY(0.3).translate(1.1, 0.04, -0.3), 0x6d5236, 0.15));
  parts.push(tint(new THREE.BoxGeometry(0.42, 0.05, 0.12).rotateY(1.2).rotateZ(0.2).translate(1.3, 0.1, -0.1), 0x5a4329, 0.15));
  parts.push(tint(new THREE.BoxGeometry(0.12, 0.34, 0.12).translate(0.95, 0.17, -0.55), 0x4b3924));
  return merge(parts);
}

/** A bat folded up asleep, hanging head-down from the roof at the origin (0.25 m long). */
export function batRoostGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(new THREE.SphereGeometry(0.06, 6, 5).scale(1, 1.6, 1).translate(0, -0.12, 0), 0x2e2924, 0.12));
  parts.push(tint(new THREE.SphereGeometry(0.04, 5, 4).translate(0, -0.25, 0.01), 0x3a332c));
  for (const s of [-1, 1]) parts.push(tint(new THREE.ConeGeometry(0.05, 0.2, 4).rotateX(Math.PI).translate(s * 0.06, -0.13, 0).rotateZ(s * 0.12), 0x1f1b18));
  for (const s of [-1, 1]) parts.push(tint(new THREE.ConeGeometry(0.014, 0.05, 3).translate(s * 0.025, -0.3, 0.01), 0x2a241f));
  return merge(parts);
}

// ───────── Shaders ─────────

const PUDDLE_VS = /* glsl */ `varying vec2 vUv; varying vec3 vC; void main(){ vUv = uv; vC = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`;
const PUDDLE_FS = /* glsl */ `
uniform float uTime; varying vec2 vUv; varying vec3 vC;
${GLSL_NOISE}
void main(){
  float r = length(vUv - 0.5) * 2.0;
  float damp = smoothstep(1.0, 0.62, r) * 0.38;
  float water = smoothstep(0.66, 0.58, r);
  float ph = fract(uTime * 0.4 + vC.r), rad = max(0.0, ph - 0.62) / 0.38 * 0.6;
  float ring = smoothstep(0.05, 0.0, abs(r - rad)) * step(0.62, ph) * (1.0 - ph) * 2.4;
  float slow = smoothstep(0.04, 0.0, abs(r - fract(uTime * 0.1 + vC.r * 3.0) * 0.6)) * 0.25;
  float sheen = vnoise(vUv * 6.0 + uTime * 0.08) * 0.14;
  vec3 col = mix(vec3(0.02, 0.025, 0.025), vec3(0.05, 0.1, 0.12) + sheen, water) + vec3(0.6, 0.75, 0.85) * (ring + slow) * water;
  gl_FragColor = vec4(col, max(damp, water * 0.78));
}`;
const DRIP_VS = /* glsl */ `
attribute vec3 aS; uniform float uTime, uScale; varying float vA;
void main(){
  float cyc = fract(uTime * 0.4 + aS.y), f = cyc / 0.62; vec3 p = position;
  p.y = position.y - (position.y - aS.x) * f * f; vA = cyc < 0.62 ? 0.85 : 0.0;
  vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = max(1.5, 0.035 * uScale / max(0.1, -mv.z));
}`;
const DRIP_FS = /* glsl */ `varying float vA; void main(){ float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(0.62, 0.78, 0.9, smoothstep(1.0, 0.2, r) * vA); }`;
const STREAM_VS = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const STREAM_FS = /* glsl */ `
uniform float uTime; varying vec2 vUv;
${GLSL_NOISE}
void main(){ float edge = smoothstep(1.0, 0.45, abs(vUv.x)), flow = vnoise(vec2(vUv.x * 3.0, vUv.y * 22.0 - uTime * 1.6)), fade = smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.85, vUv.y);
  vec3 col = mix(vec3(0.05, 0.1, 0.12), vec3(0.5, 0.68, 0.78), flow * 0.7);
  gl_FragColor = vec4(col, edge * fade * (0.45 + 0.25 * flow)); }`;
const WEB_VS = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`;
const WEB_FS = /* glsl */ `
varying vec2 vUv;
void main(){ vec2 p = vUv - vec2(0.0, 0.0); float r = length(p), a = atan(p.y, p.x);
  float spokes = smoothstep(0.03, 0.0, abs(sin(a * 6.0)) * r * 0.6);
  float rings = smoothstep(0.03, 0.0, abs(fract(r * 7.0) - 0.5) - 0.42) * smoothstep(0.0, 0.2, r);
  float shape = step(0.0, p.x) * step(0.0, p.y) * smoothstep(1.0, 0.85, r);
  gl_FragColor = vec4(0.82, 0.84, 0.82, (spokes + rings * 0.7) * shape * 0.55); }`;

/** The meshes of one interior's extra detail. */
export class CaveDetail {
  readonly group = new THREE.Group();
  readonly plan: DetailPlan;
  private time = { value: 0 }; private scale = { value: 900 };
  private disposed = false;

  constructor(readonly cave: CaveDef, readonly quality: Quality) {
    const p = this.plan = planDetail(cave, quality), sd = cave.seed + 3301; this.group.name = 'cave-detail';
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), sc = new THREE.Vector3(), ps = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, ms: THREE.Matrix4[], cols?: THREE.Color[], order = 0): THREE.InstancedMesh | null => {
      if (!ms.length) { geo.dispose(); mat.dispose(); return null; }
      const mesh = new THREE.InstancedMesh(geo, mat, ms.length);
      ms.forEach((m, i) => { mesh.setMatrixAt(i, m); if (cols) mesh.setColorAt(i, cols[i]!); });
      mesh.frustumCulled = false; mesh.userData.skipAutoShadow = true; mesh.renderOrder = order; this.group.add(mesh); return mesh;
    };
    const lam = (extra: THREE.MeshLambertMaterialParameters = {}): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ vertexColors: true, ...extra });
    const flat = (pos: THREE.Vector3, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 => m4.clone().compose(pos, q.setFromAxisAngle(Y, yaw), sc.set(sx, sy, sz));
    // Puddles (flat discs) with ripples, plus rimstone terraces (rims and lower pools).
    const pud: THREE.Matrix4[] = [], pudCol: THREE.Color[] = [], flatQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const puddle = (x: number, y: number, z: number, r: number, phase: number): void => { pud.push(m4.clone().compose(ps.set(x, y + 0.045, z), flatQ, sc.set(r * 1.6, r * 1.6, 1))); pudCol.push(new THREE.Color(phase, 0, 0)); };
    p.puddles.forEach(d => puddle(d.x, d.y, d.z, d.r, d.phase));
    const rims: THREE.Matrix4[] = [], rimCol: THREE.Color[] = [];
    p.terraces.forEach((t, ti) => {
      for (let i = 0; i < t.n; i++) {
        const x = t.x + t.dx * i * 1.2, z = t.z + t.dz * i * 1.2, y = caveFloorY(cave, x, z), r = t.r * (0.85 + 0.3 * hash(i, ti, sd));
        puddle(x, y + 0.02, z, r * 0.72, hash(i, ti + 5, sd));
        rims.push(m4.clone().compose(ps.set(x, y + 0.05, z), flatQ, sc.set(r, r, 0.55 + hash(i, ti + 9, sd) * 0.4))); rimCol.push(new THREE.Color('#bdb398').multiplyScalar(0.8 + 0.3 * hash(i, ti + 2, sd)));
      }
    });
    if (pud.length) {
      const mat = new THREE.ShaderMaterial({ vertexShader: PUDDLE_VS, fragmentShader: PUDDLE_FS, transparent: true, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, uniforms: { uTime: this.time } });
      add(new THREE.CircleGeometry(0.5, 20), mat, pud, pudCol, 1);
    }
    add(new THREE.TorusGeometry(1, 0.12, 5, 16), new THREE.MeshLambertMaterial({ color: 0xffffff }), rims, rimCol);
    // Drips: a bead falling from the roof into its puddle, in step with the ripple.
    const dr = p.puddles.filter(d => d.drip);
    if (dr.length) {
      const P: number[] = [], S: number[] = [];
      dr.forEach(d => { P.push(d.x, d.roofY - 0.1, d.z); S.push(d.y + 0.05, d.phase, 0); });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 3));
      const pts = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: DRIP_VS, fragmentShader: DRIP_FS, transparent: true, depthWrite: false, fog: false, uniforms: { uTime: this.time, uScale: this.scale } }));
      pts.frustumCulled = false; this.group.add(pts);
    }
    // Trickling streams: ribbons along the floor.
    const rp: number[] = [], ru: number[] = [], ri: number[] = [];
    p.trickles.forEach(t => {
      const base = rp.length / 3;
      t.pts.forEach((a, i) => {
        const b = t.pts[Math.min(i + 1, t.pts.length - 1)]!, a0 = t.pts[Math.max(i - 1, 0)]!, dx = b.x - a0.x, dz = b.z - a0.z, l = Math.hypot(dx, dz) || 1, px = -dz / l * t.w, pz = dx / l * t.w, w = 1 + i * 0.08;
        rp.push(a.x - px * w, a.y, a.z - pz * w, a.x + px * w, a.y, a.z + pz * w); ru.push(-1, i / (t.pts.length - 1), 1, i / (t.pts.length - 1));
        if (i < t.pts.length - 1) { const k = base + i * 2; ri.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
      });
    });
    if (rp.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(ru, 2)); g.setIndex(ri);
      const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: STREAM_VS, fragmentShader: STREAM_FS, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, uniforms: { uTime: this.time } }));
      mesh.frustumCulled = false; mesh.renderOrder = 1; this.group.add(mesh);
    }
    // Crystals: clusters leaning out of the wall.
    const cry: THREE.Matrix4[] = [], cryCol: THREE.Color[] = [], HUES = ['#9fd8ee', '#b99ae8', '#f0c46a'];
    p.crystals.forEach(cl => {
      for (let i = 0; i < cl.n; i++) {
        const a = hash(cl.seed, 200 + i, sd) * TAU, dir = new THREE.Vector3(cl.nx * 0.85 + Math.cos(a) * 0.35, 0.35 + hash(cl.seed, 210 + i, sd) * 0.6, cl.nz * 0.85 + Math.sin(a) * 0.35).normalize();
        const s = cl.s * (0.5 + hash(cl.seed, 220 + i, sd) * 0.8);
        cry.push(m4.clone().compose(ps.set(cl.x + cl.nx * 0.05 + Math.cos(a) * 0.1, cl.y + 0.15 + hash(cl.seed, 230 + i, sd) * 0.2, cl.z + cl.nz * 0.05 + Math.sin(a) * 0.1), q.setFromUnitVectors(Y, dir), sc.set(s * 0.22, s, s * 0.22)));
        cryCol.push(new THREE.Color(HUES[cl.hue]!).multiplyScalar(0.8 + 0.4 * hash(cl.seed, 240 + i, sd)));
      }
    });
    add(new THREE.CylinderGeometry(0.0, 0.5, 1, 6, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x2f5470, emissiveIntensity: 0.75, roughness: 0.25, metalness: 0.1, flatShading: true }), cry, cryCol);
    // Flowstone sheets: pale calcite draped on the wall.
    const flow: THREE.Matrix4[] = [], flowCol: THREE.Color[] = [], up = new THREE.Vector3(0, 1, 0);
    p.flows.forEach((f, i) => { const N = new THREE.Vector3(f.nx * 0.6, 0.8, f.nz * 0.6); flow.push(planeMatrix(ps.set(f.x, f.y + 0.2, f.z).clone(), N, up, f.w, f.h).multiply(new THREE.Matrix4().makeScale(1, 1, 0.16))); flowCol.push(new THREE.Color('#d9d0b6').multiplyScalar(0.8 + 0.3 * hash(i, 5, sd))); });
    add(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshLambertMaterial({ color: 0xffffff }), flow, flowCol);
    // Ferns, moss, roots.
    add(fernGeometry(), lam({ side: THREE.DoubleSide }), p.ferns.map(f => flat(ps.set(f.x, f.y, f.z), f.yaw, f.s, f.s, f.s)));
    const moss: THREE.Matrix4[] = [], mossCol: THREE.Color[] = [];
    p.moss.forEach((m, i) => {
      if (m.wall) moss.push(planeMatrix(new THREE.Vector3(m.x, m.y + 0.1, m.z), new THREE.Vector3(m.nx * 0.5, 0.85, m.nz * 0.5), up, m.r, m.r).multiply(new THREE.Matrix4().makeScale(1, 1, 0.2)));
      else moss.push(m4.clone().compose(ps.set(m.x, m.y, m.z), q.identity(), sc.set(m.r, 0.1, m.r * (0.8 + 0.4 * hash(i, 6, sd)))));
      mossCol.push(new THREE.Color('#3e5e2a').lerp(new THREE.Color('#79a447'), hash(i, 7, sd)));
    });
    add(new THREE.SphereGeometry(1, 7, 4), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x0f1a09 }), moss, mossCol);
    add(vineGeometry(), lam(), p.roots.map((r, i) => m4.clone().compose(ps.set(r.x, r.y, r.z), q.setFromEuler(e.set((hash(i, 8, sd) - 0.5) * 0.2, 0, (hash(i, 9, sd) - 0.5) * 0.2)), sc.set(1.4, r.len, 1.4))));
    // Bone piles, camps.
    add(bonePileGeometry(cave.seed % 97), lam(), p.bonePiles.map(b => flat(ps.set(b.x, b.y, b.z), b.yaw, 1, 1, 1)));
    add(campGeometry(), lam(), p.camps.map(b => flat(ps.set(b.x, b.y, b.z), b.yaw, 1, 1, 1)));
    // Mining timbers: two posts and a cross beam, with a couple of boards. Planks: a walk on the floor.
    const posts: THREE.Matrix4[] = [], beams: THREE.Matrix4[] = [];
    p.timbers.forEach(t => {
      for (const [x, z, fy] of [[t.x1, t.z1, caveFloorY(cave, t.x1, t.z1)], [t.x2, t.z2, caveFloorY(cave, t.x2, t.z2)]] as [number, number, number][]) posts.push(m4.clone().compose(ps.set(x, fy - 0.1, z), q.identity(), sc.set(0.32, t.beamY - fy + 0.1, 0.32)));
      const mx = (t.x1 + t.x2) / 2, mz = (t.z1 + t.z2) / 2, len = Math.hypot(t.x2 - t.x1, t.z2 - t.z1) + 0.5;
      beams.push(m4.clone().compose(ps.set(mx, t.beamY + 0.12, mz), q.setFromAxisAngle(Y, Math.atan2(t.x2 - t.x1, t.z2 - t.z1) - Math.PI / 2), sc.set(len, 0.28, 0.3)));
    });
    const wood = (hex: number): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ color: hex });
    add(new THREE.CylinderGeometry(0.5, 0.56, 1, 7).translate(0, 0.5, 0), wood(0x5d452c), posts);
    add(new THREE.BoxGeometry(1, 1, 1), wood(0x4f3a25), beams);
    add(new THREE.BoxGeometry(1.0, 0.05, 0.26), wood(0x6a5034), p.planks.map(pl => m4.clone().compose(ps.set(pl.x, pl.y + 0.045, pl.z), q.setFromAxisAngle(Y, pl.yaw + (hash(pl.seed, 4, sd) - 0.5) * 0.08), sc.set(1.0 + hash(pl.seed, 5, sd) * 0.3, 1, 1))));
    // Cobwebs, roosting bats.
    const webs = p.webs.map((w, i) => planeMatrix(new THREE.Vector3(w.x, w.y, w.z), new THREE.Vector3(w.nx * 0.7, -0.35, w.nz * 0.7), new THREE.Vector3(0, 1, 0), w.s, w.s).multiply(new THREE.Matrix4().makeRotationZ(hash(i, 3, sd) * TAU)));
    if (webs.length) {
      const mat = new THREE.ShaderMaterial({ vertexShader: WEB_VS, fragmentShader: WEB_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
      add(new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0), mat, webs, undefined, 1);
    }
    const bats: THREE.Matrix4[] = [];
    p.bats.forEach(b => { for (let i = 0; i < b.n; i++) { const a = hash(b.seed, 300 + i, sd) * TAU, r = Math.sqrt(hash(b.seed, 310 + i, sd)) * 0.55; bats.push(flat(ps.set(b.x + Math.cos(a) * r, caveRoofY(cave, b.x + Math.cos(a) * r, b.z + Math.sin(a) * r) + 0.15, b.z + Math.sin(a) * r), hash(b.seed, 320 + i, sd) * TAU, 1.2, 1.2, 1.2)); } });
    add(batRoostGeometry(), lam(), bats);
    void one;
  }

  update(t: number, camera: THREE.PerspectiveCamera | null): void {
    if (this.disposed) return;
    this.time.value = t; this.scale.value = pointScale(camera ?? undefined);
  }

  dispose(): void { if (this.disposed) return; this.disposed = true; disposeTree(this.group); }
}
