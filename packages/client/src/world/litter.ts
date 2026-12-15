// Ground litter (Development Update 04): the small things that make the land read as natural ground: ferns and low
// shrubs round tree bases and in the woods, fallen branches and logs in and near the forest, leaf litter under the
// broadleaves, part-buried stones on rough ground, and bleached driftwood along the beaches. Visual only: no collision,
// nothing to pick up. Placed once per island from the same terrain grid and cover masks as the grass, kept off paths,
// buildings and sites, and drawn as one InstancedMesh per kind (6 draw calls an island, shown only when the camera is
// near the island and hidden past LITTER_FAR from it in the vertex shader).
import * as THREE from 'three';
import { hash, islandLayout, noise2, type IslandDef, type Tree } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { applyWindSway, type WindUniforms } from './islandweather';
import { GROUND_CHANNELS, gridHeight, gridSample, type TerrainGrid } from './islands';

export type LitterKind = 'fern' | 'shrub' | 'branch' | 'log' | 'stone' | 'leaves' | 'driftwood';
export const LITTER_KINDS: readonly LitterKind[] = ['fern', 'shrub', 'branch', 'log', 'stone', 'leaves', 'driftwood'];

/** Camera distance (m) beyond which litter fades out, by quality. */
export const LITTER_FAR: Record<Quality, number> = { low: 45, medium: 70, high: 100 };
/** Side (m) of the squares the litter of each kind is split into for culling. */
export const LITTER_CHUNK = 64;
/** Share of candidate litter kept, by quality. */
const LITTER_KEEP: Record<Quality, number> = { low: 0.45, medium: 0.75, high: 1 };

export interface LitterItem { kind: LitterKind; x: number; y: number; z: number; yaw: number; pitch: number; roll: number; sx: number; sy: number; sz: number; tint: number }

const sm = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// ───────── Shapes (unit size, built once) ─────────

/** Vertex colours are linear in three.js: the shades below are written as sRGB (what they look like) and converted. */
const lin = (v: number): number => {
  const c = Math.max(0, Math.min(1, v));
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
};

function colored(g: THREE.BufferGeometry, fn: (y: number, x: number, z: number) => [number, number, number]): THREE.BufferGeometry {
  const p = g.getAttribute('position'), c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const [r, gg, b] = fn(p.getY(i), p.getX(i), p.getZ(i)); c[i * 3] = lin(r); c[i * 3 + 1] = lin(gg); c[i * 3 + 2] = lin(b); }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

/** Fern: 7 arching fronds (each a tapered strip with a centre crease) fanning out from the root. ~0.5 m tall, 1.2 m across. */
function fernGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const FR = 7, SEG = 5;
  for (let f = 0; f < FR; f++) {
    const a = (f / FR) * Math.PI * 2 + hash(f, 1, 9) * 0.6;
    const len = 0.5 + hash(f, 2, 9) * 0.25, rise = 0.45 + hash(f, 3, 9) * 0.2;
    const dx = Math.cos(a), dz = Math.sin(a), px = -dz, pz = dx;
    const base = pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const t = s / SEG;
      const r = len * t, y = rise * Math.sin(t * Math.PI * 0.85) * (1 - t * 0.35);
      const w = 0.13 * Math.sin(Math.min(1, t * 1.15) * Math.PI) + 0.01;
      const shade = 0.55 + 0.4 * t;
      for (const side of [-1, 0, 1]) {
        pos.push(dx * r + px * w * side, y + (side === 0 ? 0.025 : 0), dz * r + pz * w * side);
        col.push(lin(0.33 * shade), lin(0.55 * shade), lin(0.22 * shade));
      }
    }
    for (let s = 0; s < SEG; s++) {
      const i = base + s * 3;
      idx.push(i, i + 3, i + 1, i + 1, i + 3, i + 4, i + 1, i + 4, i + 2, i + 2, i + 4, i + 5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Low shrub: three squashed, lumpy blobs. ~0.7 m tall, 1.2 m across. */
function shrubGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const g = new THREE.IcosahedronGeometry(0.42 + hash(k, 1, 5) * 0.12, 1);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const j = 0.85 + 0.3 * hash(Math.round(x * 40), Math.round(y * 40) * 7 + Math.round(z * 40), k);
      p.setXYZ(i, x * j, y * j * 0.75, z * j);
    }
    const a = (k / 3) * Math.PI * 2;
    g.translate(Math.cos(a) * 0.28, 0.3 + k * 0.04, Math.sin(a) * 0.28);
    parts.push(g);
  }
  const g = mergeAll(parts);
  g.computeVertexNormals();
  return colored(g, (y) => { const s = 0.6 + y * 0.6; return [0.26 * s, 0.42 * s, 0.18 * s]; });
}

/** Fallen branch: a bent limb (two thin tapered cylinders) with a side twig. Unit length along x, lying on the ground. */
function branchGeometry(): THREE.BufferGeometry {
  const a = new THREE.CylinderGeometry(0.025, 0.045, 0.6, 5, 1).rotateZ(Math.PI / 2).translate(-0.2, 0.04, 0);
  const b = new THREE.CylinderGeometry(0.015, 0.025, 0.5, 5, 1).rotateZ(Math.PI / 2).rotateY(0.35).translate(0.33, 0.03, -0.08);
  const c = new THREE.CylinderGeometry(0.008, 0.016, 0.3, 4, 1).rotateZ(Math.PI / 2).rotateY(-0.9).translate(0.0, 0.035, 0.1);
  const g = mergeAll([a.toNonIndexed(), b.toNonIndexed(), c.toNonIndexed()]);
  g.computeVertexNormals();
  return colored(g, () => [0.36, 0.27, 0.18]);
}

/** Log: a fallen trunk (8-sided, slightly irregular) with a broken stub. Unit length along x, radius ~0.5 (scaled down). */
function logGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.45, 0.5, 1, 8, 3, false).rotateZ(Math.PI / 2).toNonIndexed();
  const p = trunk.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const j = 0.9 + 0.2 * hash(Math.round(x * 20), Math.round(Math.atan2(z, y) * 5), 3);
    p.setXYZ(i, x, y * j + 0.42, z * j);
  }
  const stub = new THREE.CylinderGeometry(0.1, 0.16, 0.5, 6, 1).rotateZ(-0.9).translate(0.15, 0.7, 0.2).toNonIndexed();
  const g = mergeAll([trunk, stub]);
  g.computeVertexNormals();
  return colored(g, (y, x) => { const s = 0.75 + 0.25 * Math.sin(x * 23) * 0.5 + y * 0.15; return [0.4 * s, 0.31 * s, 0.22 * s]; });
}

/** Stone: a flattened, lumpy icosahedron (the instance sinks it into the ground). Unit radius. */
function stoneGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const j = 0.8 + 0.35 * hash(Math.round(x * 9), Math.round(y * 9) * 13 + Math.round(z * 9), 4);
    p.setXYZ(i, x * j, y * j * 0.6, z * j);
  }
  g.computeVertexNormals();
  return colored(g, (y) => { const s = 0.62 + y * 0.18; return [0.55 * s + 0.02, 0.53 * s + 0.02, 0.5 * s]; });
}

/** Leaf litter: a flat, ragged patch (fan of triangles) a few cm above the ground, brown and rust. Unit radius. */
function leavesGeometry(): THREE.BufferGeometry {
  const pos: number[] = [0, 0.03, 0], col: number[] = [lin(0.42), lin(0.3), lin(0.16)], idx: number[] = [];
  const N = 14;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2, r = 0.6 + 0.4 * hash(i, 1, 21);
    pos.push(Math.cos(a) * r, 0.02, Math.sin(a) * r);
    const t = hash(i, 2, 21);
    col.push(lin(0.45 + t * 0.15), lin(0.3 + t * 0.06), lin(0.14));
    idx.push(0, 1 + ((i + 1) % N), 1 + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Driftwood: a bleached, twisted limb with a root knot. Unit length along x. */
function driftwoodGeometry(): THREE.BufferGeometry {
  const a = new THREE.CylinderGeometry(0.05, 0.09, 1, 6, 4).rotateZ(Math.PI / 2).toNonIndexed();
  const p = a.getAttribute('position');
  for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setXYZ(i, x, p.getY(i) + 0.08 + Math.sin(x * 5) * 0.03, p.getZ(i) + Math.sin(x * 3.3) * 0.06); }
  const knot = new THREE.IcosahedronGeometry(0.14, 0).scale(1, 0.8, 1.2).translate(0.5, 0.1, 0);
  const g = mergeAll([a, knot]);
  g.computeVertexNormals();
  return colored(g, () => [0.72, 0.66, 0.56]);
}

function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0; for (const p of parts) n += p.getAttribute('position').count;
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const p of parts) { const a = p.getAttribute('position'); for (let i = 0; i < a.count; i++, o++) { pos[o * 3] = a.getX(i); pos[o * 3 + 1] = a.getY(i); pos[o * 3 + 2] = a.getZ(i); } p.dispose(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

let shapes: Record<LitterKind, THREE.BufferGeometry> | null = null;
export function litterShapes(): Record<LitterKind, THREE.BufferGeometry> {
  shapes ??= { fern: fernGeometry(), shrub: shrubGeometry(), branch: branchGeometry(), log: logGeometry(), stone: stoneGeometry(), leaves: leavesGeometry(), driftwood: driftwoodGeometry() };
  return shapes;
}

// ───────── Placement ─────────

/** Trees in buckets of 8 m, for 'how wooded is it here' queries. */
function treeIndex(trees: readonly Tree[]): (x: number, z: number, r: number) => Tree[] {
  const B = 8, m = new Map<string, Tree[]>();
  for (const t of trees) { const k = `${Math.floor(t.x / B)},${Math.floor(t.z / B)}`; (m.get(k) ?? m.set(k, []).get(k)!).push(t); }
  return (x, z, r) => {
    const out: Tree[] = [];
    for (let i = Math.floor((x - r) / B); i <= Math.floor((x + r) / B); i++) for (let j = Math.floor((z - r) / B); j <= Math.floor((z + r) / B); j++)
      for (const t of m.get(`${i},${j}`) ?? []) if (Math.hypot(t.x - x, t.z - z) < r) out.push(t);
    return out;
  };
}

/**
 * Every litter item of one island, deterministic. Candidates on a jittered 3.2 m grid over the island's land; each picks
 * at most one kind from what the ground is there: woods (trees within 9 m) get ferns, shrubs, branches, logs and leaf
 * litter (leaves under broadleaves only); open grass gets the odd shrub, fern or branch; rough, rocky or gravel ground
 * gets part-buried stones; the dry beach gets driftwood. Nothing on paths, in buildings, site cores or the water.
 */
export function litterPlan(def: IslandDef, grid: TerrainGrid, quality: Quality): LitterItem[] {
  const lay = islandLayout(def);
  const near = treeIndex(lay.trees);
  const s = def.seed, out: LitterItem[] = [];
  const keepFrac = LITTER_KEEP[quality];
  const segs: { ax: number; az: number; bx: number; bz: number; hw: number }[] = [];
  for (const p of lay.paths) for (let i = 1; i < p.points.length; i++) segs.push({ ax: p.points[i - 1].x, az: p.points[i - 1].z, bx: p.points[i].x, bz: p.points[i].z, hw: p.width / 2 + 0.8 });
  const blocks: { x: number; z: number; r: number }[] = [];
  for (const st of lay.settlements) {
    blocks.push({ x: st.x, z: st.z, r: st.radius * 0.5 });
    for (const b of st.buildings) blocks.push({ x: b.x, z: b.z, r: Math.max(b.w, b.d) * 0.7 + 1 });
  }
  for (const p of lay.pois) { blocks.push({ x: p.x, z: p.z, r: p.radius * 0.6 }); for (const so of p.solids) blocks.push({ x: so.x, z: so.z, r: so.r + 1 }); }
  for (const r of lay.rocks) blocks.push({ x: r.x, z: r.z, r: r.r + 0.6 });
  for (const t of lay.trees) blocks.push({ x: t.x, z: t.z, r: t.r + 0.35 });
  const segDist = (px: number, pz: number, g: (typeof segs)[number]) => {
    const vx = g.bx - g.ax, vz = g.bz - g.az, l2 = vx * vx + vz * vz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - g.ax) * vx + (pz - g.az) * vz) / l2)) : 0;
    return Math.hypot(px - (g.ax + vx * t), pz - (g.az + vz * t));
  };
  // Bucket the keep-outs (16 m cells) so each candidate tests only its neighbours.
  const BK = 16, bucket = new Map<string, number[]>(), segBucket = new Map<string, number[]>();
  const add = (m: Map<string, number[]>, i: number, x0: number, z0: number, x1: number, z1: number) => {
    for (let a = Math.floor(x0 / BK); a <= Math.floor(x1 / BK); a++) for (let b = Math.floor(z0 / BK); b <= Math.floor(z1 / BK); b++) {
      const k = `${a},${b}`; (m.get(k) ?? m.set(k, []).get(k)!).push(i);
    }
  };
  const PAD = 2;
  blocks.forEach((b, i) => add(bucket, i, b.x - b.r - PAD, b.z - b.r - PAD, b.x + b.r + PAD, b.z + b.r + PAD));
  segs.forEach((g, i) => add(segBucket, i, Math.min(g.ax, g.bx) - g.hw - PAD, Math.min(g.az, g.bz) - g.hw - PAD, Math.max(g.ax, g.bx) + g.hw + PAD, Math.max(g.az, g.bz) + g.hw + PAD));
  const blocked = (x: number, z: number, pad: number) => {
    const k = `${Math.floor(x / BK)},${Math.floor(z / BK)}`;
    for (const i of bucket.get(k) ?? []) { const b = blocks[i]; if (Math.hypot(x - b.x, z - b.z) < b.r + pad) return true; }
    for (const i of segBucket.get(k) ?? []) { const g = segs[i]; if (segDist(x, z, g) < g.hw + pad) return true; }
    return false;
  };
  const ch = (k: number, x: number, z: number) => gridSample(grid, grid.cover, GROUND_CHANNELS, k, x, z);
  const SP = 3.2, R = def.radius * 1.15;
  for (let gx = -R; gx < R; gx += SP) for (let gz = -R; gz < R; gz += SP) {
    const hk = (k: number) => hash(Math.round(gx / SP) + 5000, Math.round(gz / SP) + 5000, s * 17 + k);
    if (hk(0) > keepFrac) continue;
    const x = def.x + gx + hk(1) * SP, z = def.z + gz + hk(2) * SP;
    const y = gridHeight(grid, x, z);
    if (!(y > 0.35)) continue;
    const slope = gridSample(grid, grid.slopes, 1, 0, x, z);
    if (slope > 0.55) continue;
    const sand = ch(0, x, z), rocky = ch(5, x, z), gravel = ch(6, x, z), soil = ch(3, x, z), dry = ch(1, x, z);
    const trees = near(x, z, 9);
    const wooded = Math.min(1, trees.length / 4);
    const broad = trees.some(t => t.kind === 'broadleaf');
    const r = hk(3), clump = noise2(x / 14, z / 14, s + 401);
    let kind: LitterKind | null = null;
    if (sand > 0.6) {
      // Driftwood on the dry upper beach (above the wet sand), in loose drifts.
      if (y > 0.5 && y < 2.2 && r < 0.05 * sm(0.45, 0.7, clump)) kind = 'driftwood';
    } else if (rocky > 0.4 || gravel > 0.35) {
      if (r < 0.28) kind = 'stone';
    } else if (wooded > 0) {
      const u = r / (0.62 * wooded + 0.04);
      if (u < 1) {
        const v = hk(4);
        kind = v < 0.34 ? 'fern' : v < 0.52 ? 'shrub' : v < 0.72 ? 'branch' : v < 0.8 ? 'log' : broad ? 'leaves' : 'fern';
      }
    } else {
      // Open ground: sparse, clumped. Stones where the ground is bare, the odd shrub or fern in the grass, a dropped branch.
      const p = 0.035 + 0.06 * sm(0.55, 0.8, clump) + soil * 0.08 + dry * 0.02;
      if (r < p) { const v = hk(4); kind = soil > 0.35 || v < 0.3 ? 'stone' : v < 0.65 ? 'shrub' : v < 0.88 ? 'fern' : 'branch'; }
    }
    if (!kind) continue;
    const long = kind === 'log' || kind === 'driftwood' || kind === 'branch';
    if (blocked(x, z, long ? 1.6 : 0.4)) continue;
    const yaw = hk(5) * Math.PI * 2;
    const tint = 0.82 + hk(6) * 0.3;
    let sx = 1, sy = 1, sz = 1, pitch = 0, roll = 0, yy = y;
    switch (kind) {
      case 'fern': { const k = 0.7 + hk(7) * 0.7; sx = sz = k; sy = k * (0.8 + hk(8) * 0.4); yy -= 0.03; break; }
      case 'shrub': { const k = 0.55 + hk(7) * 0.8; sx = k * (0.9 + hk(8) * 0.3); sz = k; sy = k * (0.7 + hk(9) * 0.5); yy -= 0.12 * k; break; }
      case 'branch': sx = 1.1 + hk(7) * 1.6; sy = sz = 0.8 + hk(8) * 0.5; yy -= 0.02; break;
      case 'log': { const L = 2.2 + hk(7) * 2.6, rad = 0.22 + hk(8) * 0.16; sx = L; sy = sz = rad * 2; yy -= rad * 0.45; break; }
      case 'stone': { const k = 0.18 + Math.pow(hk(7), 2) * 0.55; sx = k * (0.9 + hk(8) * 0.4); sz = k; sy = k * (0.7 + hk(9) * 0.5); yy -= k * 0.3; roll = (hk(10) - 0.5) * 0.4; break; }
      case 'leaves': { const k = 0.9 + hk(7) * 1.3; sx = k; sz = k * (0.7 + hk(8) * 0.5); sy = 1; break; }
      case 'driftwood': sx = 1.4 + hk(7) * 2.2; sy = sz = 1 + hk(8) * 0.8; yy -= 0.04; break;
    }
    if (long) {
      // Lie along the ground: pitch from the height at the two ends, and sink the lower end a touch.
      const ex = Math.cos(yaw) * sx * 0.5, ez = -Math.sin(yaw) * sx * 0.5;
      const ya = gridHeight(grid, x - ex, z - ez), yb = gridHeight(grid, x + ex, z + ez);
      if (Number.isFinite(ya) && Number.isFinite(yb)) { pitch = Math.atan2(yb - ya, sx); yy = Math.min(yy, (ya + yb) / 2 - 0.02); }
    }
    out.push({ kind, x, y: yy, z, yaw, pitch, roll, sx, sy, sz, tint });
  }
  return out;
}

// ───────── View ─────────

/** One island's litter: an InstancedMesh per kind in world coordinates (the group undoes the island offset). */
export class LitterView {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshStandardMaterial;
  readonly swayMaterial: THREE.MeshStandardMaterial;
  readonly counts: Partial<Record<LitterKind, number>> = {};
  private uFar = { value: 80 };
  private chunks: { mesh: THREE.InstancedMesh; x: number; z: number; r: number }[] = [];

  constructor(def: IslandDef, grid: TerrainGrid, quality: Quality, wind?: WindUniforms) {
    this.group.name = `litter:${def.id}`;
    this.group.position.set(-def.x, 0, -def.z);
    this.uFar.value = LITTER_FAR[quality];
    this.material = this.fadeMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }), 'litter');
    const sway = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    if (wind) applyWindSway(sway, wind);
    this.swayMaterial = this.fadeMaterial(sway, 'litter-sway');
    const plan = litterPlan(def, grid, quality);
    const shapes = litterShapes();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3(), c = new THREE.Color();
    for (const kind of LITTER_KINDS) {
      const items = plan.filter(i => i.kind === kind);
      this.counts[kind] = items.length;
      if (!items.length) continue;
      const leafy = kind === 'fern' || kind === 'shrub';
      // Spatial chunks (LITTER_CHUNK m squares): litter shrinks to nothing past LITTER_FAR from the camera, so only the chunks near it need
      // drawing (distance-checked in update()) and only the chunks inside the shadow box cast shadows. One draw per chunk instead of one
      // island-wide draw with hundreds of thousands of invisible triangles.
      const cells = new Map<string, typeof items>();
      for (const it of items) { const k = `${Math.floor(it.x / LITTER_CHUNK)},${Math.floor(it.z / LITTER_CHUNK)}`; let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(it); }
      for (const [ck, list] of cells) {
        const im = new THREE.InstancedMesh(shapes[kind], leafy ? this.swayMaterial : this.material, list.length);
        list.forEach((it, i) => {
          e.set(it.roll, it.yaw, it.pitch, 'YXZ');
          q.setFromEuler(e);
          m4.compose(v.set(it.x, it.y, it.z), q, sc.set(it.sx, it.sy, it.sz));
          im.setMatrixAt(i, m4);
          im.setColorAt(i, c.setScalar(it.tint));
        });
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        im.computeBoundingSphere();
        im.receiveShadow = true;
        im.castShadow = kind === 'log' || kind === 'shrub';
        im.userData.skipAutoShadow = true;
        im.name = `litter:${kind}`;
        this.group.add(im);
        const bs = im.boundingSphere!;
        this.chunks.push({ mesh: im, x: bs.center.x, z: bs.center.z, r: bs.radius });
        void ck;
      }
    }
  }

  /** Per frame: chunks wholly beyond the fade distance are not drawn (their instances are shrunk to nothing there anyway). */
  update(camX: number, camZ: number): void {
    const far = this.uFar.value;
    for (const c of this.chunks) c.mesh.visible = Math.hypot(c.x - camX, c.z - camZ) - c.r < far;
  }

  /** Hide the whole layer when the island is far (its parts also fade out past LITTER_FAR in the shader). */
  setVisible(on: boolean): void { this.group.visible = on; }

  private fadeMaterial(m: THREE.MeshStandardMaterial, key: string): THREE.MeshStandardMaterial {
    const prevKey = m.customProgramCacheKey.bind(m), prev = m.onBeforeCompile;
    m.customProgramCacheKey = () => `${prevKey()}|${key}-fade`;
    m.onBeforeCompile = (shader, renderer) => {
      prev.call(m, shader, renderer);
      shader.uniforms.uLitterFar = this.uFar;
      // Shrink each instance to nothing over the last 25 % of the range, so litter never pops in or out.
      shader.vertexShader = `uniform float uLitterFar;\n${shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 ltBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  transformed *= 1.0 - smoothstep(uLitterFar * 0.75, uLitterFar, distance(cameraPosition.xz, ltBase.xz));
#endif`)}`;
    };
    return m;
  }

  dispose(): void {
    for (const o of this.group.children) (o as THREE.InstancedMesh).dispose();
    this.material.dispose();
    this.swayMaterial.dispose();
    this.group.removeFromParent();
  }
}
