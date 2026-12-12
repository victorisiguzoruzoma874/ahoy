// The village palisade (Saltwick, Palmrest): vertical logs standing snug along every run of villageOf(id).fence (the server
// treats the same runs as solid, FENCE_HALF = 0.3 m either side), lashed rails on the inside face, and a gatehouse at every
// gate with posts, lintel, cap, hanging name sign, two open iron-banded leaves and a lantern on each post that glows at dusk.
// Logs are two InstancedMeshes (pointed and hewn-flat tops); the rest is merged into a handful of meshes.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { groundY, hash, villageOf, type Fence, type IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import type { IslandExtra, IslandExtraCtx } from './island-extras';
import { signTexture, woodTextures } from './fence-textures';

/** How far the log feet are sunk below the ground (m), so uneven ground never shows a gap. */
export const LOG_SINK = 0.3;
const SPACING = 0.31;
const RADIAL: Record<Quality, number> = { low: 5, medium: 7, high: 9 };

export interface FenceLog { x: number; z: number; y: number; h: number; d: number; yaw: number; lx: number; lz: number; flat: boolean; chisel: boolean; tint: number }

/** Where every log stands (world coordinates, y = foot, already sunk). Deterministic; null when the island has no fence. */
export function planFenceLogs(def: IslandDef): FenceLog[] | null {
  const fence = villageOf(def.id)?.fence;
  if (!fence) return null;
  const out: FenceLog[] = [];
  const s = def.id.length * 977;
  fence.runs.forEach((r, ri) => {
    const dx = r.x2 - r.x1, dz = r.z2 - r.z1, L = Math.hypot(dx, dz);
    if (L < 0.2) return;
    const ux = dx / L, uz = dz / L, nx = -uz, nz = ux;
    const n = Math.max(2, Math.round(L / SPACING));
    for (let i = 0; i < n; i++) {
      const k = ri * 100 + i;
      // Keep logs a hair inside the run's ends so none stands in a gate opening.
      const t = Math.min(L - 0.05, Math.max(0.05, ((i + 0.5) / n) * L));
      const off = ((i % 2) * 2 - 1) * 0.07 + (hash(k, 3, s) - 0.5) * 0.08;   // zig-zag a little, well inside FENCE_HALF
      const x = r.x1 + ux * t + nx * off, z = r.z1 + uz * t + nz * off;
      const d = 0.30 + hash(k, 5, s) * 0.08;
      const roll = hash(k, 7, s);
      const rotted = roll < 0.05, flat = rotted || (roll >= 0.05 && roll < 0.16), chisel = !flat && roll > 0.55 && roll < 0.8;
      // Mostly one height with the odd stunted, rotted or replaced log; a few lean (heaved by frost, roots, age).
      const h = fence.height + (hash(k, 11, s) - 0.5) * 0.7 - (flat ? 0.2 : 0) - (rotted ? 0.9 + hash(k, 29, s) * 0.9 : 0);
      const leaner = hash(k, 31, s) < 0.07;
      const lean = leaner ? 0.07 + hash(k, 37, s) * 0.08 : 0.03;
      const dir = hash(k, 41, s) * Math.PI * 2;
      out.push({ x, z, y: groundY(x, z) - LOG_SINK, h: h + LOG_SINK, d, yaw: hash(k, 13, s) * Math.PI * 2, lx: Math.cos(dir) * lean * (0.4 + hash(k, 17, s)), lz: Math.sin(dir) * lean * (0.4 + hash(k, 19, s)), flat, chisel, tint: hash(k, 23, s) });
    }
  });
  return out;
}

/** A tapered log of unit height and unit diameter, foot at y = 0; pointed (hewn tip over the top 9%) or flat. */
function logGeometry(radial: number, flat: boolean, chisel = false): THREE.BufferGeometry {
  const rings: [number, number][] = [[0, 0.5], [0.04, 0.53], [0.5, 0.49], flat ? [0.985, 0.455] : chisel ? [0.955, 0.46] : [0.91, 0.45], flat ? [1, 0.36] : chisel ? [1, 0.2] : [1, 0.03]];
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const bump = (a: number): number => 1 + 0.05 * Math.sin(a * 3 + 1) + 0.03 * Math.sin(a * 7);
  rings.forEach(([y, r], ri) => {
    for (let i = 0; i <= radial; i++) {
      const a = (i / radial) * Math.PI * 2;
      // A chisel cut slices the tip on a slant: one side of the top ring sits lower than the other.
      const yy = chisel && y > 0.95 ? y - 0.045 * (1 + Math.cos(a)) : y;
      pos.push(Math.cos(a) * r * bump(a), yy, Math.sin(a) * r * bump(a)); uv.push(i / radial, y);
    }
    if (ri > 0) { const a = (ri - 1) * (radial + 1), b = ri * (radial + 1); for (let i = 0; i < radial; i++) idx.push(a + i, b + i, a + i + 1, a + i + 1, b + i, b + i + 1); }
  });
  if (flat) { // top cap
    const c = pos.length / 3; pos.push(0, 1, 0); uv.push(0.5, 1);
    const last = (rings.length - 1) * (radial + 1);
    for (let i = 0; i < radial; i++) idx.push(c, last + i + 1, last + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** A box centred at (x,y,z) turned by yaw, as plain geometry with uv. If `across` the wood grain runs along its long x side. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0, grainX = false, tiltX = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (grainX) { const uv = g.getAttribute('uv'); for (let i = 0; i < uv.count; i++) { const u = uv.getX(i), v = uv.getY(i); uv.setXY(i, v * Math.max(1, h * 3), u * Math.max(1, w / 1.5)); } }
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tiltX, yaw, 0, 'YXZ')), new THREE.Vector3(1, 1, 1)));
  return g;
}
const merge = (gs: THREE.BufferGeometry[]): THREE.BufferGeometry => {
  const m = mergeGeometries(gs.map(g => (g.index ? g.toNonIndexed() : g)), false)!;
  gs.forEach(g => g.dispose());
  return m;
};

function gateGroup(fence: Fence, gi: number, def: IslandDef, wood: THREE.Material, iron: THREE.Material, rope: THREE.Material, lampMat: THREE.Material, signMat: THREE.Material, shadows: boolean): THREE.Group {
  const gt = fence.gates[gi]!;
  const grp = new THREE.Group(); grp.name = 'fence-gate';
  grp.position.set(gt.x - def.x, groundY(gt.x, gt.z), gt.z - def.z); grp.rotation.y = gt.yaw;
  const half = gt.width / 2, px = half + 0.2, postH = 6.5, base = -0.8;
  const timber: THREE.BufferGeometry[] = [], ironG: THREE.BufferGeometry[] = [], ropeG: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const x = sx * px;
    timber.push(box(0.8, postH - base, 0.8, x, (postH + base) / 2, 0));                              // post
    timber.push(box(1.0, 0.35, 1.0, x, postH + 0.15, 0));                                           // post cap block
    timber.push(box(0.75, 0.3, 0.75, x, postH + 0.5, 0, Math.PI / 4));                              // pointed cap steps
    timber.push(box(0.4, 0.3, 0.4, x, postH + 0.75, 0, Math.PI / 4));
    timber.push(box(0.15, 0.3, 0.15, x, postH + 1.0, 0, Math.PI / 4));
    ironG.push(box(0.88, 0.1, 0.88, x, 1.4, 0), box(0.88, 0.1, 0.88, x, 3.6, 0), box(0.88, 0.1, 0.88, x, 5.6, 0));
    // Braces from the post foot out to the lintel on the inside.
    timber.push(box(0.3, 2.6, 0.3, x, 4.7, -1.1, 0, false, 0.0));
    // The open leaf: swung back against the inside of the fence, hinged on the post, pointing into the village (-z).
    const lx = sx * (px + 0.55), len = 3.5;
    timber.push(box(0.12, 4.6, len, lx, 2.5, -0.5 - len / 2));
    for (const yy of [0.9, 2.5, 4.1]) { ironG.push(box(0.16, 0.18, len * 0.95, lx, yy, -0.5 - len / 2)); ropeG.push(box(0.18, 0.05, 0.05, lx, yy, -0.5 - len + 0.1)); }
    ironG.push(box(0.5, 0.2, 0.22, sx * (px + 0.2), 1.6, 0.0, 0), box(0.5, 0.2, 0.22, sx * (px + 0.2), 4.6, 0.0, 0));       // hinge straps
    // Lantern bracket.
    timber.push(box(0.08, 0.08, 0.9, x, 4.2, 0.85));
    ropeG.push(box(0.04, 0.5, 0.04, x, 3.95, 1.25));
  }
  // Lintel, raised ridge plank and the two roof slopes over the gap.
  timber.push(box(gt.width + 2.6, 0.55, 0.7, 0, postH - 0.2, 0, 0, true));
  timber.push(box(gt.width + 2.0, 0.4, 0.55, 0, postH - 1.1, 0, 0, true));
  for (const sz of [-1, 1]) timber.push(box(gt.width + 3.2, 0.12, 1.5, 0, postH + 0.85, sz * 0.6, 0, true, sz * 0.35));
  ropeG.push(box(0.86, 0.12, 0.86, -px, postH - 0.5, 0), box(0.86, 0.12, 0.86, px, postH - 0.5, 0));
  const addMesh = (g: THREE.BufferGeometry, m: THREE.Material): void => { const me = new THREE.Mesh(g, m); me.castShadow = me.receiveShadow = shadows; grp.add(me); };
  addMesh(merge(timber), wood); addMesh(merge(ironG), iron); addMesh(merge(ropeG), rope);
  // Hanging sign on two short chains, on the outer face of the lintel.
  const sign = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.05, 0.12), signMat);
  sign.position.set(0, postH - 1.95, 0.45); sign.castShadow = shadows; grp.add(sign);
  const chains = merge([box(0.04, 0.8, 0.04, -1.4, postH - 1.4, 0.45), box(0.04, 0.8, 0.04, 1.4, postH - 1.4, 0.45)]);
  addMesh(chains, iron);
  // Lanterns.
  const lampG = merge([new THREE.BoxGeometry(0.3, 0.38, 0.3).translate(-px, 3.8, 1.25), new THREE.BoxGeometry(0.3, 0.38, 0.3).translate(px, 3.8, 1.25)]);
  const lamps = new THREE.Mesh(lampG, lampMat); lamps.name = 'fence-lamps'; grp.add(lamps);
  return grp;
}

export function buildVillageFence(def: IslandDef, quality: Quality): IslandExtra | null {
  const village = villageOf(def.id), fence = village?.fence;
  if (!village || !fence) return null;
  const logs = planFenceLogs(def)!;
  const shadows = quality === 'high';
  const textured = typeof document !== 'undefined';
  const tx = textured ? woodTextures(def.id.length) : null;
  const sign = textured ? signTexture(village.name) : null;
  const disposables: { dispose(): void }[] = [];
  const wood = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, map: tx?.map ?? null, bumpMap: tx?.bump ?? null, bumpScale: 1.4 });
  if (!tx) wood.color.set(0x7d6446);
  const iron = new THREE.MeshStandardMaterial({ color: 0x2a2a2d, roughness: 0.55, metalness: 0.7 });
  const rope = new THREE.MeshStandardMaterial({ color: 0xa08a5a, roughness: 1 });
  const signMat = new THREE.MeshStandardMaterial({ color: sign ? 0xffffff : 0x5a4128, map: sign, roughness: 0.9 });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x4a3a20, emissive: 0xffa640, emissiveIntensity: 0, roughness: 0.6 });
  const mats = [wood, iron, rope, signMat, lampMat];
  if (tx) disposables.push(tx.map, tx.bump);
  if (sign) disposables.push(sign);

  const group = new THREE.Group(); group.name = 'village-fence';
  const radial = RADIAL[quality];
  const geos: THREE.BufferGeometry[] = [];
  const sets: { flat: boolean; chisel: boolean; items: FenceLog[] }[] = [{ flat: false, chisel: false, items: logs.filter(l => !l.flat && !l.chisel) }, { flat: false, chisel: true, items: logs.filter(l => l.chisel) }, { flat: true, chisel: false, items: logs.filter(l => l.flat) }];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), pv = new THREE.Vector3(), c = new THREE.Color();
  for (const set of sets) {
    if (!set.items.length) continue;
    const g = logGeometry(radial, set.flat, set.chisel); geos.push(g);
    const mesh = new THREE.InstancedMesh(g, wood, set.items.length);
    mesh.name = set.flat ? 'fence-logs-flat' : set.chisel ? 'fence-logs-chisel' : 'fence-logs';
    set.items.forEach((l, i) => {
      e.set(l.lx, l.yaw, l.lz, 'YXZ'); q.setFromEuler(e);
      m4.compose(pv.set(l.x - def.x, l.y, l.z - def.z), q, sc.set(l.d, l.h, l.d));
      mesh.setMatrixAt(i, m4);
      const v = 0.72 + l.tint * 0.4;
      mesh.setColorAt(i, c.setRGB(v * (0.96 + l.tint * 0.06), v * (0.97 + (1 - l.tint) * 0.03), v * (0.9 + (1 - l.tint) * 0.1)));
    });
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = mesh.receiveShadow = shadows; mesh.frustumCulled = false;
    group.add(mesh);
  }

  // Footing: a ragged bank of packed earth and fieldstones heaped against both faces, where a real palisade is
  // bedded and braced. Each lump is a jittered, squashed low-poly rock with its own vertex colour (grey stone or dark soil).
  {
    const lumps: THREE.BufferGeometry[] = [];
    const sc2 = def.id.length * 313, step = quality === 'low' ? 1.9 : 1.05;
    const pal = [[0.46, 0.45, 0.42], [0.36, 0.35, 0.33], [0.55, 0.52, 0.46], [0.3, 0.26, 0.2], [0.26, 0.21, 0.15]];
    fence.runs.forEach((r, ri) => {
      const dx = r.x2 - r.x1, dz = r.z2 - r.z1, L = Math.hypot(dx, dz);
      if (L < 0.5) return;
      const ux = dx / L, uz = dz / L, nx = -uz, nz = ux;
      const n = Math.max(1, Math.round(L / step));
      for (let i = 0; i < n; i++) for (const side of [-1, 1]) {
        const k = ri * 211 + i * 2 + (side > 0 ? 1 : 0);
        if (hash(k, 51, sc2) < 0.18) continue;
        const t = ((i + hash(k, 53, sc2)) / n) * L;
        const off = side * (0.42 + hash(k, 55, sc2) * 0.42);
        const x = r.x1 + ux * t + nx * off, z = r.z1 + uz * t + nz * off;
        const stone = hash(k, 57, sc2) < 0.62;
        const sz = stone ? 0.2 + hash(k, 59, sc2) * 0.34 : 0.35 + hash(k, 61, sc2) * 0.35;
        const g = new THREE.IcosahedronGeometry(1, quality === 'high' && stone ? 1 : 0).toNonIndexed();
        const gp = g.getAttribute('position');
        const col = pal[stone ? Math.floor(hash(k, 63, sc2) * 3) : 3 + Math.floor(hash(k, 65, sc2) * 2)]!;
        const shade = 0.85 + hash(k, 67, sc2) * 0.3, cols: number[] = [];
        for (let v = 0; v < gp.count; v++) {
          const j = 0.78 + hash(k, 100 + v, sc2) * 0.44;
          gp.setXYZ(v, gp.getX(v) * j * sz * (stone ? 1.15 : 1.5), gp.getY(v) * j * sz * (stone ? 0.8 : 0.5), gp.getZ(v) * j * sz * (stone ? 1.0 : 1.5));
          cols.push(col[0]! * shade, col[1]! * shade, col[2]! * shade);
        }
        g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
        g.rotateY(hash(k, 69, sc2) * Math.PI * 2);
        g.translate(x - def.x, groundY(x, z) + sz * (stone ? 0.18 : 0.05), z - def.z);
        g.computeVertexNormals();
        lumps.push(g);
      }
    });
    if (lumps.length) {
      const g = merge(lumps); geos.push(g);
      const m = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.96, flatShading: true });
      mats.push(m);
      const me = new THREE.Mesh(g, m); me.name = 'fence-footing'; me.castShadow = me.receiveShadow = shadows; me.frustumCulled = false; group.add(me);
    }
  }

  // Rails (two on the inside face, three where the logs are tall) with lashings, merged per village.
  if (quality !== 'low') {
    const railG: THREE.BufferGeometry[] = [], ropeG: THREE.BufferGeometry[] = [], bandG: THREE.BufferGeometry[] = [];
    fence.runs.forEach((r, ri) => {
      const dx = r.x2 - r.x1, dz = r.z2 - r.z1, L = Math.hypot(dx, dz);
      if (L < 0.8) return;
      // Inside = towards the village centre.
      const ux = dx / L, uz = dz / L; let nx = -uz, nz = ux;
      if ((village.x - (r.x1 + r.x2) / 2) * nx + (village.z - (r.z1 + r.z2) / 2) * nz < 0) { nx = -nx; nz = -nz; }
      const mx = (r.x1 + r.x2) / 2 + nx * 0.36 - def.x, mz = (r.z1 + r.z2) / 2 + nz * 0.36 - def.z;
      const gy = groundY((r.x1 + r.x2) / 2, (r.z1 + r.z2) / 2), yaw = Math.atan2(ux, uz) - Math.PI / 2;
      [1.0, 2.4, 3.7].forEach((hy, k) => {
        if (k === 2 && quality !== 'high') return;
        railG.push(box(L + 0.04, 0.2, 0.2, mx, gy + hy + (hash(ri, k, 31) - 0.5) * 0.08, mz, yaw, true));
        for (const t of [-0.42, 0, 0.42]) {
          const lx = mx + ux * L * t, lz = mz + uz * L * t;
          ropeG.push(box(0.24, 0.26, 0.26, lx, gy + hy, lz, yaw));
        }
        if (k === 1 && ri % 3 === 0) bandG.push(box(0.1, 0.26, 0.26, mx + ux * L * 0.2, gy + hy, mz + uz * L * 0.2, yaw));
      });
    });
    const addMerged = (gs: THREE.BufferGeometry[], m: THREE.Material, name: string): void => {
      if (!gs.length) return;
      const g = merge(gs); geos.push(g);
      const me = new THREE.Mesh(g, m); me.name = name; me.castShadow = me.receiveShadow = shadows; me.frustumCulled = false; group.add(me);
    };
    addMerged(railG, wood, 'fence-rails'); addMerged(ropeG, rope, 'fence-lashings'); addMerged(bandG, iron, 'fence-bands');
  }

  // Gatehouses. Their own geometries live on the meshes; collect them for disposal below.
  fence.gates.forEach((_g, gi) => group.add(gateGroup(fence, gi, def, wood, iron, rope, lampMat, signMat, shadows)));

  let glow = -1;
  return {
    name: 'village-fence', group, wetMaterials: [wood, rope],
    update(ctx: IslandExtraCtx) {
      // Lanterns light as daylight falls below ~0.45.
      const target = Math.max(0, Math.min(1, (0.5 - ctx.daylight) / 0.25));
      if (Math.abs(target - glow) < 0.01) return;
      glow = target; lampMat.emissiveIntensity = glow * 2.6;
    },
    dispose() {
      group.traverse(o => { const me = o as THREE.Mesh; if (me.isMesh && me.geometry) me.geometry.dispose(); });
      geos.forEach(g => g.dispose());
      mats.forEach(m => m.dispose());
      disposables.forEach(d => d.dispose());
      group.removeFromParent();
    },
  };
}
