// AHOY island rock scatter. Pure and deterministic like settlements.ts: the server uses the SOLID rocks as collision
// circles, the client draws every rock as an instanced mesh, and tools/blender reads the same list, so the rock you see is
// the rock that stops you. Rocks follow the land instead of a uniform sprinkle:
//   * pebbles and small stones across open ground, a few per clump;
//   * rocky and open stretches of coast (rocky sections hold medium rocks and tide-line stones, the rest stays clean sand);
//   * formations on steep and high ground, and rocky mounds where the terrain bulges (landDetail in islands.ts);
//   * a ring of buttress rocks around every cave mouth and cliff, leaving the front open to walk in;
//   * crags: a few tall tors (small rocky mountains, 7-17 m) on the high ground, ringed by their own fallen boulders.
// Rocks sit partly embedded in the ground. Only the bigger ones are solid; stones never block a walker.

import { groundY, hash, islandRel, landDetail, noise2, shoreRadius, type IslandDef } from './islands.js';
import type { Path, Settlement } from './settlements.js';
import type { Poi } from './island-pois.js';

/** `crag`: a small rocky mountain, a tor several metres high that stands out of the hills (Update 04). */
export type RockClass = 'pebble' | 'stone' | 'rock' | 'boulder' | 'crag';

export interface Rock {
  /** World position of the rock's centre on the ground. */
  x: number; z: number;
  /** Ground height at that point (the rock is embedded below this by `sink`). */
  y: number;
  /** Horizontal radius (m). */
  r: number;
  /** Height of the rock above the ground (m). */
  h: number;
  yaw: number;
  /** 0 = pale, 1 = dark. */
  tone: number;
  /** Which of the instanced shapes to use (0..2). */
  shape: number;
  cls: RockClass;
  /** Walkers cannot pass through it (the circle is `solidR`). */
  solid: boolean;
}

/** Collision radius of a solid rock: a little inside its visible footprint, so walkers slide round rather than snag. */
export const rockSolidR = (r: Rock): number => r.r * 0.78;

const TAU = Math.PI * 2;
const classOf = (r: number): RockClass => (r < 0.3 ? 'pebble' : r < 0.85 ? 'stone' : r < 2 ? 'rock' : 'boulder');

interface Ctx {
  def: IslandDef;
  settlements: Settlement[];
  paths: Path[];
  pois: Poi[];
  out: Rock[];
  cap: number;
}

function distToPath(x: number, z: number, p: Path): number {
  let best = Infinity;
  for (let i = 0; i + 1 < p.points.length; i++) {
    const a = p.points[i], c = p.points[i + 1], dx = c.x - a.x, dz = c.z - a.z, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

/** Slope of the ground (rise over run) at a point. */
export function slopeAt(x: number, z: number, e = 1.5): number {
  return Math.hypot(groundY(x + e, z) - groundY(x - e, z), groundY(x, z + e) - groundY(x, z - e)) / (2 * e);
}

/**
 * Can a rock of radius `r` stand here? Dry land, off the villages, buildings, trails and sites, and never on top of a
 * solid rock already placed (so formations do not merge into one blocking wall).
 */
function free(c: Ctx, x: number, z: number, r: number, opts: { solid: boolean; allowPoi?: boolean; minY?: number }): boolean {
  const y = groundY(x, z);
  if (y < (opts.minY ?? 0.5)) return false;
  for (const s of c.settlements) {
    if (Math.hypot(x - s.x, z - s.z) < s.radius * (opts.solid ? 1.0 : 0.7)) return false;
    // Every building, also those outside the settlement circle (the pier, boat shed and lighthouse on the beach).
    for (const b of s.buildings) if (Math.hypot(x - b.x, z - b.z) < Math.max(b.w, b.d) * 0.7 + 1.5 + r) return false;
  }
  for (const p of c.paths) if (distToPath(x, z, p) < p.width / 2 + 0.8 + r) return false;
  if (!opts.allowPoi) for (const p of c.pois) if (p.kind !== 'cave' && p.kind !== 'cliff' && Math.hypot(x - p.x, z - p.z) < p.radius + 1.5) return false;
  for (const o of c.out) {
    if (Math.abs(o.x - x) > 7 || Math.abs(o.z - z) > 7) continue;
    const d = Math.hypot(o.x - x, o.z - z);
    if (o.solid && opts.solid && d < (o.r + r) * 0.9) return false;
  }
  return true;
}

function add(c: Ctx, x: number, z: number, r: number, key: number, opts: { solid?: boolean; stretch?: number; allowPoi?: boolean; minY?: number; cls?: RockClass } = {}): Rock | null {
  if (c.out.length >= c.cap) return null;
  const cls = opts.cls ?? classOf(r);
  const solid = opts.solid ?? (r >= 0.85);
  if (!free(c, x, z, r, { solid, allowPoi: opts.allowPoi, minY: opts.minY })) return null;
  const s = c.def.seed;
  const y = groundY(x, z);
  const squash = (cls === 'crag' ? 1.0 : cls === 'boulder' ? 0.78 : cls === 'rock' ? 0.7 : 0.55) + hash(key, 3, s) * 0.2;
  const rock: Rock = {
    x, z, y, r, h: Math.max(0.12, r * squash * (opts.stretch ?? 1)),
    yaw: hash(key, 4, s) * TAU, tone: hash(key, 5, s), shape: Math.floor(hash(key, 6, s) * 3), cls, solid,
  };
  c.out.push(rock);
  return rock;
}

/** A clump: a main rock with smaller ones around it, like debris that fell off it. */
function clump(c: Ctx, x: number, z: number, r: number, key: number, satellites: number, solid = true): void {
  const main = add(c, x, z, r, key, { solid });
  if (!main && r >= 0.85) return;
  const s = c.def.seed;
  for (let i = 0; i < satellites; i++) {
    const a = hash(key, 10 + i, s) * TAU, d = r * (0.9 + hash(key, 30 + i, s) * 1.4);
    const k = r * (0.15 + hash(key, 50 + i, s) * 0.4);
    add(c, x + Math.cos(a) * d, z + Math.sin(a) * d, k, key * 17 + i, { solid: k >= 0.85 });
  }
}

/** All the rocks of one island. Called by islandLayout() once the sites and trails are known. */
export function scatterRocks(def: IslandDef, settlements: Settlement[], paths: Path[], pois: Poi[]): Rock[] {
  const s = def.seed;
  const area = (def.radius * def.radius) / (130 * 130);
  const c: Ctx = { def, settlements, paths, pois, out: [], cap: Math.round(520 * Math.min(1.6, area)) };
  const pt = (a: number, rel: number): { x: number; z: number } => ({ x: def.x + Math.cos(a) * shoreRadius(def, a) * rel, z: def.z + Math.sin(a) * shoreRadius(def, a) * rel });

  // 0. Crags: small rocky mountains on the high, open ground, well away from the villages, trails and sites. Each is a
  //    tall tor (one solid rock, `stretch` makes it 1.3-2.1x as high as it is wide) with a skirt of fallen boulders.
  const wantCrags = Math.max(2, Math.round(def.radius / 70));
  let crags = 0;
  for (let k = 0; k < 400 && crags < wantCrags; k++) {
    const a = hash(k, 690, s) * TAU, rel = 0.18 + 0.55 * Math.sqrt(hash(k, 691, s));
    const q = pt(a, rel);
    const y = groundY(q.x, q.z);
    if (y < def.peak * 0.45 || slopeAt(q.x, q.z, 3) > 0.32) continue;
    const r = 3.6 + hash(k, 692, s) * 3.4;
    // Keep a wide berth: nothing of the village, trails or sites within the crag and its boulder skirt.
    if (!free(c, q.x, q.z, r + 6, { solid: true })) continue;
    if (c.out.some(o => o.cls === 'crag' && Math.hypot(o.x - q.x, o.z - q.z) < 60)) continue;
    const main = add(c, q.x, q.z, r, 6000 + k, { solid: true, cls: 'crag', stretch: 1.3 + hash(k, 693, s) * 0.8 });
    if (!main) continue;
    crags++;
    const n = 5 + Math.floor(hash(k, 694, s) * 5);
    for (let i = 0; i < n; i++) {
      const aa = hash(k, 695 + i, s) * TAU, d = r * (1.05 + hash(k, 705 + i, s) * 0.9);
      const rr = r * (0.18 + hash(k, 715 + i, s) * 0.32);
      clump(c, q.x + Math.cos(aa) * d, q.z + Math.sin(aa) * d, rr, 6100 + k * 16 + i, 1, rr >= 0.85);
    }
  }

  // 1. Caves and cliffs: buttress rocks round the mouth, leaving a corridor in front.
  for (const p of pois) {
    if (p.kind !== 'cave' && p.kind !== 'cliff') continue;
    const faceA = Math.atan2(Math.cos(p.yaw), Math.sin(p.yaw));   // the mouth faces (sin yaw, cos yaw): that direction as an angle from +X
    const n = p.kind === 'cave' ? 16 : 10;
    for (let i = 0; i < n; i++) {
      // spread over the back and sides; the front sector (+-0.55 rad) stays open
      const ang = faceA + (0.55 + (i / n) * (TAU - 1.1));
      const d = (p.kind === 'cave' ? 4.2 : 5.5) + hash(i, 701, s) * p.radius * 0.9;
      const big = i % 3 === 0;
      const r = big ? 1.5 + hash(i, 702, s) * 1.5 : 0.5 + hash(i, 703, s) * 0.9;
      const x = p.x + Math.cos(ang) * d, z = p.z + Math.sin(ang) * d;
      clump(c, x, z, r, 7000 + p.x * 3 + i, big ? 2 : 1, true);
    }
    // loose stones strewn in front of the mouth (never solid)
    for (let i = 0; i < 9; i++) {
      const lat = (hash(i, 710, s) - 0.5) * 6, fwdD = 3 + hash(i, 711, s) * 7;
      add(c, p.x + Math.sin(p.yaw) * fwdD + Math.cos(p.yaw) * lat, p.z + Math.cos(p.yaw) * fwdD - Math.sin(p.yaw) * lat, 0.12 + hash(i, 712, s) * 0.3, 7500 + i, { solid: false, allowPoi: true });
    }
  }

  // 2. Coast: rocky stretches (medium rocks and tide-line stones) alternate with clean beach.
  const coastN = Math.round(def.radius * 0.7);
  for (let k = 0; k < coastN * 4 && c.out.length < c.cap * 0.45; k++) {
    const a = hash(k, 720, s) * TAU;
    const rocky = noise2(Math.cos(a) * 2.6 + 9, Math.sin(a) * 2.6 + 9, s + 140);   // 0..1 around the coast
    if (rocky < 0.52 && hash(k, 721, s) > 0.12) continue;                              // open beach: almost none
    const rel = 0.87 + hash(k, 722, s) * 0.12;
    const q = pt(a, rel);
    const y = groundY(q.x, q.z);
    if (y < 0.15 || y > 2.6) continue;
    const big = rocky > 0.62 && hash(k, 723, s) < 0.25;
    clump(c, q.x, q.z, big ? 1.1 + hash(k, 724, s) * 1.3 : 0.2 + hash(k, 725, s) * 0.55, 8000 + k, big ? 4 : 2, big);
  }

  // 3. Rocky ground: formations on steep and high ground, rocks on mounds, stones elsewhere.
  const wantFormations = Math.round(def.radius * 0.28);
  let made = 0;
  for (let k = 0; k < 900 && made < wantFormations && c.out.length < c.cap * 0.8; k++) {
    const a = hash(k, 730, s) * TAU, rel = 0.1 + 0.8 * Math.sqrt(hash(k, 731, s));
    const q = pt(a, rel);
    const y = groundY(q.x, q.z);
    if (y < 1.5) continue;
    const rr = islandRel(def, q.x, q.z);
    const bump = landDetail(def, q.x, q.z, rr);
    const sl = slopeAt(q.x, q.z);
    const score = sl * 2.2 + Math.max(0, bump - 0.5) * 0.9 + Math.max(0, y / def.peak - 0.55) * 1.5 + noise2(q.x / 30, q.z / 30, s + 141) * 0.35;
    if (score < 0.75 + hash(k, 732, s) * 0.5) continue;
    // a formation: a big rock, several medium ones leaning against it, and gravel
    const n = 2 + Math.floor(hash(k, 733, s) * 4);
    const base = 1.4 + hash(k, 734, s) * (1.2 + Math.min(1.5, sl * 3));
    for (let i = 0; i < n; i++) {
      const aa = hash(k, 740 + i, s) * TAU, d = i === 0 ? 0 : base * (0.7 + hash(k, 750 + i, s) * 1.1);
      const r = i === 0 ? base : base * (0.35 + hash(k, 760 + i, s) * 0.45);
      clump(c, q.x + Math.cos(aa) * d, q.z + Math.sin(aa) * d, r, 9000 + k * 8 + i, i === 0 ? 3 : 1, true);
    }
    made++;
  }
  // 4. Stones across open ground: sparse, in drifts rather than evenly spread.
  const stones = Math.round(def.radius * 1.5);
  for (let k = 0; k < stones * 5 && c.out.length < c.cap; k++) {
    const a = hash(k, 770, s) * TAU, rel = 0.1 + 0.85 * Math.sqrt(hash(k, 771, s));
    const q = pt(a, rel);
    const drift = noise2(q.x / 26, q.z / 26, s + 142);
    if (drift < 0.55 + hash(k, 772, s) * 0.3) continue;
    const r = 0.1 + Math.pow(hash(k, 773, s), 2.2) * 0.9;
    clump(c, q.x, q.z, r, 10000 + k, r > 0.5 ? 2 : 1, false);
  }
  return c.out;
}

/**
 * How much gravel / bare stone the ground carries at a point: 0..1, high under and around the big rocks. A 12 m bucket
 * grid keeps this cheap enough to run once per terrain vertex. Used by the terrain colouring (client and Blender export).
 */
export function gravelField(rocks: readonly Rock[]): (x: number, z: number) => number {
  const cell = 12, buckets = new Map<number, Rock[]>();
  const key = (i: number, j: number): number => i * 100003 + j;
  for (const r of rocks) {
    if (r.cls === 'pebble') continue;
    const pad = r.r * 2.2;
    for (let i = Math.floor((r.x - pad) / cell); i <= Math.floor((r.x + pad) / cell); i++)
      for (let j = Math.floor((r.z - pad) / cell); j <= Math.floor((r.z + pad) / cell); j++) {
        const k = key(i, j), l = buckets.get(k);
        if (l) l.push(r); else buckets.set(k, [r]);
      }
  }
  return (x, z) => {
    const l = buckets.get(key(Math.floor(x / cell), Math.floor(z / cell)));
    if (!l) return 0;
    let v = 0;
    for (const r of l) {
      const d = Math.hypot(x - r.x, z - r.z) / (r.r * (r.cls === 'stone' ? 1.6 : 2.2));
      if (d < 1) v = Math.max(v, (1 - d) * (r.cls === 'stone' ? 0.6 : 1));
    }
    return v;
  };
}
