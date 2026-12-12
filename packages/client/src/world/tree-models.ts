// Realistic procedural trees (Update 06). Builds the same `TreeModels` the forest draws from the Blender file (one trunk +
// leaves geometry per kind, variant and detail tier, 1 unit tall, base at the origin), but grown from rules instead of
// sculpted by hand:
//  * BRANCHES: a recursive pipe-model branching (thickness follows the area-preserving rule, limbs reach up then arch,
//    twigs droop), curved wandering limbs, root flare and buttress lobes at the foot, bark colour from the tube's own noise.
//  * LEAVES: clusters on the twigs as alpha-tested cards (the leaf pictures are painted at run time: tree-textures.ts),
//    lit with normals blended toward "away from the crown's middle" so a canopy shades as one soft volume instead of
//    a heap of flat cards, with darker leaves inside it. Palms get real pinnate fronds (a rachis with leaflets).
//  * FRUIT: apples / oranges / pears on the broadleaf variants, coconuts under the palm crown, cones on the pines,
//    berries on the bushes, as their own geometry (the forest hides them on some trees, so not every tree bears).
// Pure geometry: no textures, no scene. Deterministic: a tree is a function of (kind, variant, tier).
import * as THREE from 'three';
import type { TreeKind } from '@ahoy/shared';
import type { TreeModel, TreeModels, TreeTier } from './env-models';

/** What the forest needs to know that a model set is the realistic one (textures, bark shader and fruit are applied for it). */
export interface RealisticTreeModels extends TreeModels { realistic: true }

/** Variants built per kind (the forest spreads trees over them). */
export const TREE_VARIANTS = 3;

/** Chance that a given tree of a kind carries fruit (the forest decides per tree, deterministically). */
export const FRUIT_CHANCE: Record<TreeKind, number> = { palm: 0.9, broadleaf: 0.6, pine: 0.9, bush: 0.65 };

// ───────── Small helpers ─────────

function rng(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const V = (x = 0, y = 0, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const lerp = THREE.MathUtils.lerp, clamp = THREE.MathUtils.clamp, smooth = (a: number, b: number, v: number): number => THREE.MathUtils.smoothstep(v, a, b);

interface Tier {
  /** Sides of a trunk / limb tube. */
  sides: number;
  /** Leaf-card count factor (1 = full). */
  cards: number;
  /** Deepest branching level (twigs). */
  depth: number;
  /** Thinnest radius a twig may have (so far-away tiers keep sturdy, visible branches). */
  minR: number;
  /** Fruit count factor and fruit sphere detail. */
  fruit: number; fruitDetail: number;
  /** Palm leaflets per frond side, and fronds. */
  leaflets: number; fronds: number;
  /** Pine whorls. */
  whorls: number;
  /** Primary limbs of a broadleaf, and whether pine boughs get their own tubes (the far tiers show only needles). */
  limbs: number; tubes: boolean;
}
const TIERS: Record<TreeTier, Tier> = {
  full: { sides: 8, cards: 1, depth: 3, minR: 0.0012, fruit: 1, fruitDetail: 1, leaflets: 26, fronds: 16, whorls: 22, limbs: 6, tubes: true },
  mid: { sides: 6, cards: 0.3, depth: 1, minR: 0.0028, fruit: 0.5, fruitDetail: 0, leaflets: 12, fronds: 10, whorls: 12, limbs: 5, tubes: true },
  low: { sides: 4, cards: 0.05, depth: 0, minR: 0.006, fruit: 0, fruitDetail: 0, leaflets: 4, fronds: 6, whorls: 7, limbs: 3, tubes: false },
};

/** Accumulates one indexed mesh: position, normal, colour (and uv for leaf cards). */
class Mesh {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  constructor(private withUv = false) {}
  get vertices(): number { return this.pos.length / 3; }
  vertex(p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color | number[], u = 0, v = 0): number {
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z);
    if (Array.isArray(c)) this.col.push(c[0]!, c[1]!, c[2]!); else this.col.push(c.r, c.g, c.b);
    if (this.withUv) this.uv.push(u, v);
    return this.vertices - 1;
  }
  tri(a: number, b: number, c: number): void { this.idx.push(a, b, c); }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.withUv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
  get triangles(): number { return this.idx.length / 3; }
}

/** A tube along a polyline (parallel-transport frames), radius per point, tapering to the last point. */
function tube(m: Mesh, pts: THREE.Vector3[], radii: number[], sides: number, color: (t: number, a: number) => THREE.Color, flare?: { height: number; k: number; lobes: number; phase: number }): void {
  const n = pts.length, base = m.vertices;
  let nrm = Math.abs(pts[1]!.clone().sub(pts[0]!).normalize().y) > 0.95 ? V(1, 0, 0) : V(0, 1, 0);
  const tan = V(), side = V(), up2 = V(), p = V(), nn = V();
  for (let i = 0; i < n; i++) {
    tan.copy(pts[Math.min(n - 1, i + 1)]!).sub(pts[Math.max(0, i - 1)]!).normalize();
    side.crossVectors(tan, nrm).normalize(); up2.crossVectors(side, tan).normalize(); nrm = up2.clone();
    const t = i / (n - 1);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      let r = radii[i]!;
      if (flare) {
        const h = pts[i]!.y, e = Math.exp(-h / flare.height);
        r *= 1 + flare.k * e * (0.55 + 0.45 * Math.max(0, Math.cos(a * flare.lobes + flare.phase)));
      }
      nn.set(0, 0, 0).addScaledVector(side, ca).addScaledVector(up2, sa).normalize();
      p.copy(pts[i]!).addScaledVector(nn, r);
      m.vertex(p, nn, color(t, a));
    }
  }
  for (let i = 0; i < n - 1; i++) for (let s = 0; s < sides; s++) {
    const a = base + i * (sides + 1) + s, b = a + 1, c = a + sides + 1, d = c + 1;
    m.tri(a, c, b); m.tri(b, c, d);
  }
}

/** A small hanging / sitting ball (smooth normals), `detail` 0 = 20 triangles, 1 = 80. */
function ball(m: Mesh, at: THREE.Vector3, radii: THREE.Vector3, detail: number, color: (n: THREE.Vector3) => THREE.Color, yaw = 0): void {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.getAttribute('position');
  const map = new Map<string, number>(), base = new THREE.Vector3(), key = (v: THREE.Vector3): string => `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
  const ids: number[] = [];
  for (let i = 0; i < p.count; i++) {
    base.fromBufferAttribute(p, i);
    const k = key(base); let id = map.get(k);
    if (id === undefined) {
      const n = base.clone().normalize();
      const pos = V(n.x * radii.x, n.y * radii.y, n.z * radii.z).applyAxisAngle(UP, yaw).add(at);
      id = m.vertex(pos, n.clone().applyAxisAngle(UP, yaw), color(n));
      map.set(k, id);
    }
    ids.push(id);
  }
  for (let i = 0; i < ids.length; i += 3) m.tri(ids[i]!, ids[i + 1]!, ids[i + 2]!);
  g.dispose();
}

/** One leaf card (a quad with its picture): faces away from `outward`, shaded as part of the crown around it. */
function card(m: Mesh, c: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, hw: number, hh: number, outward: THREE.Vector3, shade: number, tint: [number, number, number], flat = 0.25): void {
  const face = V().crossVectors(right, up).normalize();
  const flip = face.dot(outward) < 0;
  const n = outward.clone().multiplyScalar(1 - flat).addScaledVector(flip ? face.clone().negate() : face, flat).normalize();
  const col: number[] = [shade * tint[0], shade * tint[1], shade * tint[2]];
  const o = [V(-1, -1), V(1, -1), V(1, 1), V(-1, 1)], uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const ids = o.map((q, i) => { const p = c.clone().addScaledVector(right, q.x * hw).addScaledVector(up, q.y * hh); p.y = Math.max(0.004, p.y); return m.vertex(p, n, col, uv[i]![0], uv[i]![1]); });   // never below the ground
  if (flip) { m.tri(ids[0]!, ids[2]!, ids[1]!); m.tri(ids[0]!, ids[3]!, ids[2]!); } else { m.tri(ids[0]!, ids[1]!, ids[2]!); m.tri(ids[0]!, ids[2]!, ids[3]!); }
}

const BARK: Record<TreeKind, string[]> = {
  broadleaf: ['#6e5f4e', '#5f5142', '#7a6a58'],
  pine: ['#74503a', '#654431', '#82614a'],
  palm: ['#9a8a70', '#887a62', '#a89a80'],
  bush: ['#62503c', '#54442f', '#72604a'],
};
/** Leaf-card size factor: fewer cards (far tiers) are drawn bigger so the crown keeps its mass. */
const cardK = (cards: number): number => Math.max(1, 0.9 * Math.pow(1 / Math.max(0.04, cards), 0.5));
const barkColor = (kind: TreeKind, seed: number): ((t: number, a: number) => THREE.Color) => {
  const c = new THREE.Color(), base = BARK[kind].map(h => new THREE.Color(h));
  return (t, a) => {
    c.copy(base[0]!).lerp(base[1]!, 0.5 + 0.5 * Math.sin(a * 3 + seed + t * 9)).lerp(base[2]!, smooth(0.2, 1, t) * 0.55);
    return c.multiplyScalar(0.8 + 0.3 * Math.abs(Math.sin(a * 5.3 + t * 17 + seed)) - 0.2 * (1 - smooth(0, 0.08, t)));
  };
};

interface Built { trunk: Mesh; leaves: Mesh; fruit: Mesh }
const fresh = (): Built => ({ trunk: new Mesh(), leaves: new Mesh(true), fruit: new Mesh() });
const tint = (r: () => number, lo = 0.9, hi = 1.0): [number, number, number] => { const k = lo + (hi - lo) * r(); return [k, k, k * (0.82 + 0.1 * r())]; };

// ───────── Broadleaf ─────────

function growBroadleaf(b: Built, tier: Tier, variant: number, seed: number): void {
  const R = rng(seed);
  const spread = [1.0, 1.22, 0.86][variant]!, tall = [1.0, 0.88, 1.12][variant]!;
  const trunkH = 0.34 * tall, crownC = V(0, trunkH + 0.27 * tall, 0), crownR = V(0.37 * spread, 0.31 * tall, 0.37 * spread);
  const barkC = barkColor('broadleaf', seed);
  const inCrown = (p: THREE.Vector3): number => Math.hypot((p.x - crownC.x) / crownR.x, (p.y - crownC.y) / crownR.y, (p.z - crownC.z) / crownR.z);
  const sites: { p: THREE.Vector3; d: THREE.Vector3; level: number }[] = [];
  // Trunk: a gentle S, flared at the foot with buttress lobes, ending where the limbs start.
  const tp: THREE.Vector3[] = [], tr: number[] = [];
  const lean = V((R() - 0.5) * 0.05, 0, (R() - 0.5) * 0.05);
  for (let i = 0; i <= 8; i++) { const t = i / 8; tp.push(V(lean.x * t + Math.sin(t * 3 + seed) * 0.012 * t, trunkH * t, lean.z * t + Math.cos(t * 2.4 + seed) * 0.01 * t)); tr.push(lerp(0.027, 0.0175, t)); }
  tube(b.trunk, tp, tr, tier.sides, barkC, { height: 0.04, k: 1.0, lobes: 5, phase: R() * 6 });
  const top = tp[tp.length - 1]!.clone();
  // Branches: recursive; `len` and radius shrink, limbs lean upward, twigs droop; leaf sites collect on the thin levels.
  const KIDS = [3, 2, 2, 0];
  const grow = (start: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number, level: number): void => {
    const steps = level === 0 ? 6 : level === 1 ? 5 : 4, pts = [start.clone()], rad = [r0];
    const d = dir.clone();
    for (let i = 1; i <= steps; i++) {
      const prev = pts[i - 1]!;
      d.add(V((R() - 0.5) * 0.45, (R() - 0.5) * 0.3, (R() - 0.5) * 0.45)).addScaledVector(UP, level === 0 ? 0.16 : level === 1 ? 0.05 : -0.06).normalize();
      const p = prev.clone().addScaledVector(d, len / steps);
      if (inCrown(p) > 1.12 && level > 0) { if (i > 1) break; }
      pts.push(p); rad.push(Math.max(tier.minR, lerp(r0, r0 * 0.62, i / steps)));
      // Side branches at fixed, spread-out steps (a set number per level keeps the tree's size in budget).
      const kids = KIDS[level] ?? 0, every = Math.max(1, Math.floor((steps - 2) / Math.max(1, kids)));
      if (level < tier.depth && kids > 0 && i >= 2 && i <= steps - 1 && (i - 2) % every === 0 && (i - 2) / every < kids) {
        const ax = V().crossVectors(d, V(R() - 0.5, R() - 0.5, R() - 0.5)).normalize();
        const cd = d.clone().applyAxisAngle(ax, 0.6 + R() * 0.5).add(V(0, 0.12, 0)).normalize();
        grow(p, cd, len * (0.62 + R() * 0.12), Math.max(tier.minR, rad[rad.length - 1]! * 0.66), level + 1);
      }
      if (level >= tier.depth - 1) sites.push({ p: p.clone(), d: d.clone(), level });
    }
    if (pts.length >= 2) tube(b.trunk, pts, rad.map((r, i) => (i === rad.length - 1 ? r * 0.55 : r)), Math.max(3, tier.sides - level * 2), barkC);
    if (level >= tier.depth - 1) { const e = pts[pts.length - 1]!; sites.push({ p: e.clone(), d: d.clone(), level: level + 1 }); }
  };
  const limbs = tier.limbs + (tier.limbs > 4 ? Math.round(R()) : 0);
  for (let i = 0; i < limbs; i++) {
    const az = (i / limbs) * Math.PI * 2 + R() * 0.7, el = 0.5 + R() * 0.55;
    const dir = V(Math.cos(az) * Math.cos(el) * 0.9, Math.sin(el) + 0.25, Math.sin(az) * Math.cos(el) * 0.9).normalize();
    grow(top.clone().add(V(0, -0.02 * R(), 0)), dir, (0.27 + R() * 0.1) * Math.min(spread, 1.1), 0.0135 + R() * 0.002, 0);
  }
  // A leader through the crown so the middle is not hollow.
  grow(top.clone(), V((R() - 0.5) * 0.3, 1, (R() - 0.5) * 0.3).normalize(), 0.3 * tall, 0.009, 1);
  // Leaves: clusters round the twig sites, darker toward the inside of the crown.
  const target = Math.round(840 * tier.cards), size = 0.064 * cardK(tier.cards), fill = Math.round(target * 0.4);
  const per = Math.max(1, Math.ceil(target / Math.max(1, sites.length)));
  const out = V(), right = V(), up = V(), hint = V();
  let made = 0;
  for (const s of sites) for (let k = 0; k < per && made < target; k++, made++) {
    const c = s.p.clone().add(V((R() - 0.5) * 0.09, (R() - 0.5) * 0.07, (R() - 0.5) * 0.09));
    out.copy(c).sub(crownC); const dist = out.length(); out.normalize();
    hint.copy(out).add(V((R() - 0.5) * 0.7, (R() - 0.5) * 0.5 - 0.1, (R() - 0.5) * 0.7)).normalize();
    right.crossVectors(hint, Math.abs(hint.y) > 0.9 ? V(1, 0, 0) : UP).normalize().applyAxisAngle(hint, R() * 6.28);
    up.crossVectors(right, hint).normalize();
    const sc = size * (0.8 + R() * 0.55);
    card(b.leaves, c, right, up, sc, sc * (0.9 + R() * 0.2), out, 0.62 + 0.38 * smooth(0.25, 1.0, inCrown(c)) + (R() - 0.5) * 0.1, tint(R), 0.3);
    void dist;
  }
  // Fill: leaves scattered through the crown's outer volume so the silhouette is full and round, not just twig-shaped.
  for (let k = 0; k < fill; k++) {
    // Half of the fill clumps round the limb ends (lobes with gaps between them), half fills the outer volume.
    let dirv = V(R() - 0.5, R() - 0.35, R() - 0.5).normalize(), rr = 0.62 + 0.4 * Math.cbrt(R());
    let c = crownC.clone().add(V(dirv.x * crownR.x * rr, dirv.y * crownR.y * rr, dirv.z * crownR.z * rr));
    if (k % 2 && sites.length) {
      const st = sites[Math.floor(R() * sites.length)]!;
      c = st.p.clone().add(V((R() - 0.5) * 0.2, (R() - 0.5) * 0.16, (R() - 0.5) * 0.2));
      dirv = c.clone().sub(crownC).normalize(); rr = clamp(inCrown(c), 0.5, 1.1);
    }
    out.copy(dirv);
    hint.copy(out).add(V((R() - 0.5) * 0.7, (R() - 0.5) * 0.5 - 0.1, (R() - 0.5) * 0.7)).normalize();
    right.crossVectors(hint, Math.abs(hint.y) > 0.9 ? V(1, 0, 0) : UP).normalize().applyAxisAngle(hint, R() * 6.28);
    up.crossVectors(right, hint).normalize();
    const sc = size * (0.8 + R() * 0.5);
    card(b.leaves, c, right, up, sc, sc * 0.95, out, 0.62 + 0.38 * smooth(0.55, 1.05, rr) + (R() - 0.5) * 0.1, tint(R), 0.3);
  }
  // Fruit hanging at the outer, lower twigs. Variant picks the fruit: red apples, oranges, yellow-green pears.
  const nFruit = Math.round(16 * tier.fruit);
  if (nFruit) {
    const palette = [['#b3242a', '#d6452f', '#e0b23a'], ['#e07a12', '#f0952a', '#c85f10'], ['#c9c447', '#dad45a', '#a9a634']][variant]!.map(h => new THREE.Color(h));
    const outer = sites.filter(s => inCrown(s.p) > 0.62 && s.p.y < crownC.y + 0.12).sort(() => R() - 0.5).slice(0, nFruit);
    for (const s of outer) {
      const r = 0.008 + R() * 0.002, c = s.p.clone().add(V((R() - 0.5) * 0.03, -r * 1.7, (R() - 0.5) * 0.03));
      const pear = variant === 2;
      ball(b.fruit, c, V(r, r * (pear ? 1.28 : 0.92), r), tier.fruitDetail, n => { const k = clamp(n.y * 0.5 + 0.5, 0, 1); return new THREE.Color().copy(palette[0]!).lerp(palette[1]!, 0.4 + 0.3 * Math.sin(n.x * 4)).lerp(palette[2]!, smooth(0.6, 1, k) * 0.35 + smooth(0.8, 1, n.y) * 0.3); });
      // stem
      tube(b.fruit, [c.clone().add(V(0, r * 0.85, 0)), c.clone().add(V(0.002, r * 1.7, 0))], [0.0008, 0.0006], 3, () => new THREE.Color('#4a3a24'));
    }
  }
}

// ───────── Pine ─────────

function growPine(b: Built, tier: Tier, variant: number, seed: number): void {
  const R = rng(seed);
  const barkC = barkColor('pine', seed), width = [1, 1.18, 0.88][variant]!;
  // Leader: nearly straight, a slight sway, tapering to the tip.
  const lp: THREE.Vector3[] = [], lr: number[] = [];
  const sway = V((R() - 0.5) * 0.05, 0, (R() - 0.5) * 0.05);
  for (let i = 0; i <= 8; i++) { const t = i / 8; lp.push(V(sway.x * t * t, t, sway.z * t * t)); lr.push(lerp(0.0185, 0.0028, Math.pow(t, 0.8))); }
  tube(b.trunk, lp, lr, tier.sides, barkC, { height: 0.03, k: 0.8, lobes: 6, phase: R() * 6 });
  const needles = V(), right = V(), up = V(), bd = V();
  const y0 = 0.17, y1 = 0.975, whorls = tier.whorls;
  const target = Math.round(1.0 * tier.cards);   // cards per branch scale below
  const cardsPerBranch = Math.max(1, Math.round(5 * Math.pow(tier.cards, 0.6)));
  void target;
  const cones: { p: THREE.Vector3; d: THREE.Vector3 }[] = [];
  for (let w = 0; w < whorls; w++) {
    const y = lerp(y0, y1, w / (whorls - 1)), t = (y - y0) / (y1 - y0);
    const L = (0.27 * Math.pow(1 - t, 0.9) + 0.035) * width * (0.88 + R() * 0.24);
    const nb = t > 0.8 ? 4 : 5, az0 = R() * 6.28;
    const lx = sway.x * y * y, lz = sway.z * y * y;
    for (let k = 0; k < nb; k++) {
      const az = az0 + (k / nb) * 6.283 + (R() - 0.5) * 0.5;
      // Lower boughs droop, then turn up at the tip; the top ones point up.
      const pitch = lerp(-0.32, 0.42, smooth(0.0, 1.0, t)) + (R() - 0.5) * 0.2;
      bd.set(Math.cos(az) * Math.cos(pitch), Math.sin(pitch), Math.sin(az) * Math.cos(pitch)).normalize();
      const start = V(lx, y + (R() - 0.5) * 0.012, lz), pts = [start.clone()], rad = [Math.max(tier.minR, 0.0048 * (1 - t * 0.6))];
      const segs = 3;
      for (let i = 1; i <= segs; i++) {
        const f = i / segs;
        const q = start.clone().addScaledVector(bd, L * f).add(V(0, -0.05 * L * f * f, 0)); q.y = Math.max(0.03, q.y);
        pts.push(q);
        rad.push(Math.max(tier.minR, 0.0048 * (1 - t * 0.6) * (1 - f * 0.8)));
      }
      if (tier.tubes) tube(b.trunk, pts, rad, tier.sides >= 8 ? 4 : 3, barkC);
      // Needle sprigs along the bough: flat fans in the bough's own plane, tipped a little up.
      for (let c = 0; c < cardsPerBranch; c++) {
        const f = cardsPerBranch === 1 ? 0.62 : lerp(0.32, 0.92, c / (cardsPerBranch - 1));
        const p = start.clone().addScaledVector(bd, L * f).add(V(0, -0.05 * L * f * f, 0)); p.y = Math.max(0.09, p.y);
        const hl = L * (0.34 + 0.07 * c) * (0.92 + R() * 0.2) * (tier.tubes ? 1 : 1.5), hw = (0.05 + 0.075 * L * 3) * (tier.tubes ? 1 : 1.4);
        // The sprig's long axis follows the bough; its plane is nearly horizontal (tilted a little up at the tips).
        right.copy(bd).applyAxisAngle(UP, (R() - 0.5) * 0.5);
        needles.copy(UP).multiplyScalar(0.9).addScaledVector(V(bd.x, 0, bd.z).normalize(), 0.35 + 0.2 * R()).normalize();
        up.crossVectors(needles, right).normalize();
        card(b.leaves, p.clone().addScaledVector(bd, hl * 0.15), right, up, hl, hw, needles, 0.78 + 0.25 * (1 - Math.abs(f - 0.7)) + (R() - 0.5) * 0.1, tint(R, 0.88, 1), 0.3);
      }
      if (t > 0.18 && t < 0.85 && R() < 0.34) cones.push({ p: start.clone().addScaledVector(bd, L * (0.5 + R() * 0.4)), d: bd.clone() });
    }
  }
  // Cones hang from the boughs.
  const nCones = Math.round(11 * tier.fruit);
  for (const cn of cones.sort(() => R() - 0.5).slice(0, nCones)) {
    const len = 0.016 + R() * 0.006, r = 0.0058 + R() * 0.0015, base = cn.p.clone().add(V(0, -0.006, 0));
    const col = new THREE.Color(R() < 0.5 ? '#6b4a2c' : '#7c5a36');
    ball(b.fruit, base.clone().add(V(0, -len * 0.5, 0)), V(r, len * 0.5, r), tier.fruitDetail, n => col.clone().multiplyScalar(0.7 + 0.5 * Math.abs(Math.sin(n.y * 13 + n.x * 5 + n.z * 3))));
  }
}

// ───────── Palm ─────────

function growPalm(b: Built, tier: Tier, variant: number, seed: number): void {
  const R = rng(seed);
  const barkC = barkColor('palm', seed), H = [0.86, 0.78, 0.92][variant]!, bend = [0.16, 0.24, 0.1][variant]!, az = R() * 6.28;
  const dirX = Math.cos(az), dirZ = Math.sin(az);
  const tp: THREE.Vector3[] = [], tr: number[] = [];
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, off = bend * t * t;
    tp.push(V(dirX * off + Math.sin(t * 5 + seed) * 0.006 * t, H * t, dirZ * off + Math.cos(t * 4 + seed) * 0.006 * t));
    tr.push(lerp(0.0215, 0.0145, t) * (1 + 0.55 * Math.exp(-t * 30)) * (1 + 0.18 * smooth(0.9, 1, t)));
  }
  tube(b.trunk, tp, tr, tier.sides, (t, a) => {
    const ring = 0.94 + 0.06 * Math.sin(t * 95);   // faint banding (the leaf-scar grooves come from the bark shader)
    const c = barkC(t, a); return c.multiplyScalar(ring);
  }, { height: 0.04, k: 0.9, lobes: 7, phase: R() * 6 });
  const top = tp[tp.length - 1]!.clone();
  // Fronds: the middle ones up, the outer ones arching and drooping. Each is a rachis with paired leaflets.
  const nF = tier.fronds, fr = V(), side = V(), tan = V(), dir = V(), down = V(0, -1, 0), nrm = V();
  for (let f = 0; f < nF; f++) {
    const a = (f / nF) * Math.PI * 2 + R() * 0.45, young = f % 3 === 0;
    const elev = young ? 0.9 + R() * 0.3 : lerp(0.55, -0.25, R()), L = (0.31 + R() * 0.07) * (young ? 0.85 : 1);
    const h = V(Math.cos(a), 0, Math.sin(a)), N = 9, rp: THREE.Vector3[] = [];
    for (let i = 0; i <= N; i++) { const s = i / N; rp.push(top.clone().addScaledVector(h, L * s * Math.cos(Math.min(1.2, elev))).add(V(0, L * (s * Math.sin(elev) * 0.9 - (young ? 0.3 : 0.62) * s * s), 0))); }
    // The rachis: a thin ribbon.
    const rid = rp.map((p, i) => { const s = i / N; const w = 0.0032 * (1 - s * 0.7); fr.copy(rp[Math.min(N, i + 1)]!).sub(rp[Math.max(0, i - 1)]!).normalize(); side.crossVectors(fr, UP).normalize();
      return [b.leaves.vertex(p.clone().addScaledVector(side, w), UP, [0.95, 0.95, 0.7], 0, 0), b.leaves.vertex(p.clone().addScaledVector(side, -w), UP, [0.95, 0.95, 0.7], 1, 0)]; });
    for (let i = 0; i < N; i++) { b.leaves.tri(rid[i]![0]!, rid[i + 1]![0]!, rid[i]![1]!); b.leaves.tri(rid[i]![1]!, rid[i + 1]![0]!, rid[i + 1]![1]!); }
    // Leaflets: both sides, each a thin tapered blade hanging down-and-out.
    const pairs = tier.leaflets;
    for (let i = 0; i < pairs; i++) {
      const s = lerp(0.12, 0.99, i / Math.max(1, pairs - 1)), idx = s * N, i0 = Math.min(N - 1, Math.floor(idx)), fi = idx - i0;
      const p = rp[i0]!.clone().lerp(rp[i0 + 1]!, fi);
      tan.copy(rp[i0 + 1]!).sub(rp[i0]!).normalize(); side.crossVectors(tan, UP).normalize();
      const len = 0.105 * Math.pow(Math.sin(Math.PI * (0.12 + 0.88 * s)), 0.55) * (0.85 + R() * 0.3) * (tier.leaflets < 12 ? 1.5 : 1);
      const wid = 0.0095 * (tier.leaflets < 12 ? 2.2 : 1);
      for (const sd of [-1, 1]) {
        dir.copy(side).multiplyScalar(sd * 0.82).addScaledVector(tan, 0.38).addScaledVector(down, 0.5 + 0.35 * s).normalize();
        const tip = p.clone().addScaledVector(dir, len);
        nrm.set(0, 1, 0).addScaledVector(dir, -0.1).normalize();
        const bl = b.leaves.vertex(p.clone().addScaledVector(tan, -wid), nrm, [0.7, 0.72, 0.5]), br = b.leaves.vertex(p.clone().addScaledVector(tan, wid), nrm, [0.7, 0.72, 0.5]);
        const tp2 = b.leaves.vertex(tip, nrm, [1, 1, 0.7]);
        b.leaves.tri(bl, br, tp2); b.leaves.tri(bl, tp2, br);   // both faces (the leaves material is double-sided; this keeps winding-agnostic lighting)
      }
    }
  }
  // Coconuts in a cluster under the crown.
  const nC = Math.round(8 * Math.max(0.5, tier.fruit));
  if (tier.fruit > 0) {
    const green = new THREE.Color('#6e8c3a'), brown = new THREE.Color('#80603a');
    for (let i = 0; i < nC; i++) {
      const a = (i / nC) * 6.28 + R(), rr = 0.014 + R() * 0.008, c = top.clone().add(V(Math.cos(a) * rr, -0.016 - R() * 0.014, Math.sin(a) * rr));
      const col = (R() < 0.55 ? green : brown).clone();
      ball(b.fruit, c, V(0.0105, 0.0135, 0.0105), tier.fruitDetail, n => col.clone().multiplyScalar(0.82 + 0.25 * n.y), R() * 6);
    }
  }
}

// ───────── Bush ─────────

function growBush(b: Built, tier: Tier, variant: number, seed: number): void {
  const R = rng(seed);
  const barkC = barkColor('bush', seed), stems = (tier.cards < 0.1 ? 4 : 6) + variant, spread = [1, 1.2, 0.85][variant]!;
  const sites: { p: THREE.Vector3; d: THREE.Vector3 }[] = [];
  const crownC = V(0, 0.5, 0), cr = V(0.55 * spread, 0.5, 0.55 * spread);
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * 6.28 + R() * 0.6, el = 0.8 + R() * 0.45, len = 0.42 + R() * 0.3;
    const d = V(Math.cos(a) * Math.cos(el * 0.8) * spread, Math.sin(el) * 0.9, Math.sin(a) * Math.cos(el * 0.8) * spread).normalize();
    const pts = [V(0, -0.01, 0)], rad = [0.022];
    for (let i = 1; i <= 5; i++) {
      d.add(V((R() - 0.5) * 0.3, (R() - 0.5) * 0.15 + 0.03, (R() - 0.5) * 0.3)).normalize();
      pts.push(pts[i - 1]!.clone().addScaledVector(d, len / 5)); rad.push(Math.max(tier.minR, 0.022 * (1 - i / 6.5)));
      if (i >= 2) sites.push({ p: pts[i]!.clone(), d: d.clone() });
      if (tier.depth >= 2 && i === 3 && R() < 0.8) {
        const sd = d.clone().applyAxisAngle(V().crossVectors(d, UP).normalize(), 0.7).normalize(), sp = [pts[3]!.clone(), pts[3]!.clone().addScaledVector(sd, len * 0.3), pts[3]!.clone().addScaledVector(sd, len * 0.55)];
        tube(b.trunk, sp, [0.008, 0.005, 0.0025].map(r => Math.max(tier.minR, r)), 4, barkC); sites.push({ p: sp[1]!, d: sd }, { p: sp[2]!, d: sd });
      }
    }
    tube(b.trunk, pts, rad, Math.max(3, tier.sides - 2), barkC);
  }
  const target = Math.round(430 * tier.cards), size = 0.082 * cardK(tier.cards), fillB = Math.round(target * 0.55);
  const per = Math.max(1, Math.ceil(target / Math.max(1, sites.length)));
  const out = V(), right = V(), up = V(), hint = V();
  let made = 0;
  for (const s of sites) for (let k = 0; k < per && made < target; k++, made++) {
    const c = s.p.clone().add(V((R() - 0.5) * 0.12, (R() - 0.5) * 0.09, (R() - 0.5) * 0.12));
    c.y = Math.max(c.y, size * 0.7);
    out.copy(c).sub(crownC).normalize();
    hint.copy(out).add(V((R() - 0.5) * 0.8, (R() - 0.5) * 0.5, (R() - 0.5) * 0.8)).normalize();
    right.crossVectors(hint, Math.abs(hint.y) > 0.9 ? V(1, 0, 0) : UP).normalize().applyAxisAngle(hint, R() * 6.28);
    up.crossVectors(right, hint).normalize();
    const sc = size * (0.75 + R() * 0.6);
    card(b.leaves, c, right, up, sc, sc, out, 0.62 + 0.38 * smooth(0.2, 1, Math.hypot((c.x - crownC.x) / cr.x, (c.y - crownC.y) / cr.y, (c.z - crownC.z) / cr.z)) + (R() - 0.5) * 0.1, tint(R), 0.3);
  }
  // Fill the dome so the bush is a dense mound of leaves.
  for (let k = 0; k < fillB; k++) {
    const dv = V(R() - 0.5, R() * 0.9 - 0.1, R() - 0.5).normalize(), rr = 0.55 + 0.5 * Math.cbrt(R());
    const c = V(dv.x * cr.x * rr, Math.max(size * 0.7, 0.12 + dv.y * 0.78 * rr), dv.z * cr.z * rr);
    out.copy(dv);
    hint.copy(out).add(V((R() - 0.5) * 0.7, (R() - 0.5) * 0.5, (R() - 0.5) * 0.7)).normalize();
    right.crossVectors(hint, Math.abs(hint.y) > 0.9 ? V(1, 0, 0) : UP).normalize().applyAxisAngle(hint, R() * 6.28);
    up.crossVectors(right, hint).normalize();
    const sc = size * (0.75 + R() * 0.55);
    card(b.leaves, c, right, up, sc, sc, out, 0.62 + 0.38 * smooth(0.5, 1.05, rr) + (R() - 0.5) * 0.1, tint(R), 0.3);
  }
  // Berries (red / dark blue); variant 2 is a plain shrub.
  const nB = variant === 2 ? 0 : Math.round(26 * tier.fruit);
  const col = variant === 0 ? new THREE.Color('#b8202e') : new THREE.Color('#2e3a6e');
  for (const s of sites.sort(() => R() - 0.5).slice(0, nB)) {
    const c = s.p.clone().add(V((R() - 0.5) * 0.05, -0.012, (R() - 0.5) * 0.05)), r = 0.0045 + R() * 0.0015;
    ball(b.fruit, c, V(r, r, r), 0, n => col.clone().multiplyScalar(0.75 + 0.35 * n.y));
  }
}

// ───────── Public ─────────

const GROW: Record<TreeKind, (b: Built, tier: Tier, variant: number, seed: number) => void> = { broadleaf: growBroadleaf, pine: growPine, palm: growPalm, bush: growBush };
const SEED: Record<TreeKind, number> = { palm: 11, broadleaf: 23, pine: 37, bush: 53 };

/** One tree of a kind, variant and tier. */
export function buildTreeModel(kind: TreeKind, variant: number, tier: TreeTier): TreeModel {
  const b = fresh();
  GROW[kind](b, TIERS[tier], variant, SEED[kind] * 101 + variant * 17 + 3);
  const trunk = b.trunk.build(), leaves = b.leaves.build();
  const model: TreeModel = { trunk, leaves, triangles: b.trunk.triangles + b.leaves.triangles + b.fruit.triangles };
  if (b.fruit.vertices) model.fruit = b.fruit.build();
  return model;
}

let cache: RealisticTreeModels | null = null;
/** Every tree model (built once, shared by all islands). Takes a few tens of milliseconds. */
export function realisticTreeModels(): RealisticTreeModels {
  if (cache) return cache;
  const kinds: TreeKind[] = ['palm', 'broadleaf', 'pine', 'bush'], tiers: TreeTier[] = ['full', 'mid', 'low'];
  const out = { full: {}, mid: {}, low: {}, realistic: true } as unknown as RealisticTreeModels;
  for (const t of tiers) {
    const rec = {} as Record<TreeKind, TreeModel[]>;
    for (const k of kinds) rec[k] = Array.from({ length: TREE_VARIANTS }, (_, v) => buildTreeModel(k, v, t));
    out[t] = rec;
  }
  cache = out;
  return out;
}
export const isRealistic = (m: TreeModels | null | undefined): m is RealisticTreeModels => !!m && (m as RealisticTreeModels).realistic === true;
