// Hushwater (Sleeper's Isle): big mountains, a trail that winds round the mountainside, and a waterfall that hides the mouth
// of a spacious cave. Pure and deterministic like islands.ts: groundNear() calls `hushwaterShape` for this island only, so the
// server's collision and the client's mesh agree on every metre of it.
//
// The island keeps a low, gentle plain in the middle (where the wreck, the tide pools and the boss deck are: biomes.ts puts
// them within 40 m of the centre) and raises a crescent of peaks on its north-western side, away from the pier:
//
//   Hushpeak  the big mountain the TRAIL climbs: a ledge cut into its flank that spirals up to the overlook.
//   Falls Mountain  the mountain behind the waterfall; an amphitheatre is cut into its foot.
//   two lesser peaks to close the range.
//
// Nothing here imports islands.ts values at load time (only functions), because islands.ts imports this file.

import { groundY, hash, noise2, shoreRadius, type IslandDef } from './islands.js';

export const HUSHWATER_ID = 'sleepers_isle';
const TAU = Math.PI * 2;
const smooth = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The island's gentle dome (m): low, so the mountains stand out of a plain instead of sitting on a hill. */
export const HUSHWATER_DOME = 9;

interface Peak { name: string; x: number; z: number; h: number; r: number }
interface Geo {
  peaks: Peak[];
  trail: Trail;
  falls: Falls;
}

/** Position `dist` m from the island centre at `deg` degrees (0 = +X, 90 = +Z). */
function polarDeg(def: IslandDef, deg: number, dist: number): { x: number; z: number } {
  const a = (deg / 180) * Math.PI;
  return { x: def.x + Math.cos(a) * dist, z: def.z + Math.sin(a) * dist };
}

// ───────── Mountains ─────────

/** The mountain mass (m, ≥ 0) before the shore fade, the trail and the falls: a sum of rounded peaks, no noise. */
function massifSmooth(g: { peaks: Peak[] }, x: number, z: number): number {
  let m = 0;
  for (const p of g.peaks) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d >= p.r) continue;
    const t = d / p.r, prof = 1 - t * t;
    m += p.h * prof * prof;
  }
  return m;
}

/** Rock character on top of the smooth mass: ridged crests, buttresses and crags, stronger where the mountain is high. */
function massifRugged(def: IslandDef, x: number, z: number, m: number): number {
  const s = def.seed;
  const ridge = 1 - Math.abs(2 * noise2(x / 41 + 9, z / 41 - 4, s + 301) - 1);
  const rib = 1 - Math.abs(2 * noise2(x / 17 - 3, z / 17 + 8, s + 302) - 1);
  const high = smooth(6, 34, m);
  const crag = (noise2(x / 9, z / 9, s + 303) - 0.5) * 2.2 + (noise2(x / 4.2, z / 4.2, s + 304) - 0.5) * 0.7;
  return m * (0.93 + 0.14 * (ridge * 0.65 + rib * 0.35) * high + 0.03 * (1 - high)) + crag * high;
}

// ───────── Trail ─────────

export interface Trail {
  /** The mountain the trail climbs (centre, world). */
  cx: number; cz: number;
  /** Spiral: radius from the peak at its start / end, angle at its start, total turn (radians, counter-clockwise). */
  r0: number; r1: number; a0: number; turn: number;
  /** Half the walkable width (m) and the shoulder (m) over which the cut blends back into the mountain. */
  halfW: number; shoulder: number;
  /** Ground height along the trail, one sample per `step` of the angle (a0 + i * step). */
  ys: Float32Array; step: number;
}

const TRAIL_N = 220;

function buildTrail(def: IslandDef, peaks: Peak[], hill: Peak): Trail {
  // The trail starts on the plain, on the side of the mountain that faces the island centre, and winds round counter-clockwise.
  const a0 = Math.atan2(def.z - hill.z, def.x - hill.x) - 0.35;
  const t: Trail = { cx: hill.x, cz: hill.z, r0: 100, r1: 36, a0, turn: TAU * 1.4, halfW: 2.3, shoulder: 9, ys: new Float32Array(TRAIL_N + 1), step: (TAU * 1.4) / TRAIL_N };
  const g = { peaks };
  // Ground height of the smooth surface under the centre line (dome + mountain), then limited to a walkable grade and made
  // monotonic, so the way only ever climbs and no stretch is steeper than a loaded mule would take.
  const ys: number[] = [];
  for (let i = 0; i <= TRAIL_N; i++) {
    const a = t.a0 + i * t.step, r = t.r0 + (t.r1 - t.r0) * (i / TRAIL_N);
    const x = t.cx + Math.cos(a) * r, z = t.cz + Math.sin(a) * r;
    const rel = Math.hypot(x - def.x, z - def.z) / shoreRadius(def, Math.atan2(z - def.z, x - def.x));
    const ms = massifSmooth(g, x, z);
    ys.push(HUSHWATER_DOME * Math.pow(Math.max(0, 1 - rel * rel), 1.25) + (ms > 0 ? massifRugged(def, x, z, ms) : 0) * (1 - smooth(0.80, 0.97, rel)));
  }
  // Moving average to iron out the surface (the way follows the land, it does not bridge saddles), then a grade limit (≤ 14 %)
  // in both directions, so no stretch is steeper than a loaded mule would take.
  const sm = ys.map((_, i) => { let s = 0, n = 0; for (let k = -14; k <= 14; k++) { const j = i + k; if (j >= 0 && j <= TRAIL_N) { s += ys[j]!; n++; } } return s / n; });
  const len = (i: number): number => { const r = t.r0 + (t.r1 - t.r0) * (i / TRAIL_N); return r * t.step; };
  for (let i = 1; i <= TRAIL_N; i++) sm[i] = Math.min(Math.max(sm[i]!, sm[i - 1]! - len(i) * 0.14), sm[i - 1]! + len(i) * 0.14);
  for (let i = TRAIL_N - 1; i >= 0; i--) sm[i] = Math.min(Math.max(sm[i]!, sm[i + 1]! - len(i + 1) * 0.14), sm[i + 1]! + len(i + 1) * 0.14);
  for (let i = 0; i <= TRAIL_N; i++) t.ys[i] = sm[i]!;
  return t;
}

/** Position and ground height of the trail's centre line at spiral fraction f (0 = the plain, 1 = the overlook). */
export function trailPoint(t: Trail, f: number): { x: number; z: number; y: number } {
  const i = Math.max(0, Math.min(TRAIL_N, f * TRAIL_N)), i0 = Math.floor(i), i1 = Math.min(TRAIL_N, i0 + 1), k = i - i0;
  const a = t.a0 + i * t.step, r = t.r0 + (t.r1 - t.r0) * (i / TRAIL_N);
  return { x: t.cx + Math.cos(a) * r, z: t.cz + Math.sin(a) * r, y: t.ys[i0]! + (t.ys[i1]! - t.ys[i0]!) * k };
}

/** How far (m) a point is from the trail's centre line, and the trail's ground height at its nearest point. */
function trailNearest(t: Trail, x: number, z: number): { d: number; y: number } {
  const dx = x - t.cx, dz = z - t.cz, rho = Math.hypot(dx, dz), phi = Math.atan2(dz, dx);
  let best = Infinity, by = 0;
  for (let k = -1; k <= 2; k++) {
    const a = phi + k * TAU;
    let f = (a - t.a0) / t.turn;
    if (f < -0.02 || f > 1.02) continue;
    f = Math.max(0, Math.min(1, f));
    const rp = t.r0 + (t.r1 - t.r0) * f, d = Math.abs(rho - rp);
    if (d < best) { best = d; const i = f * TRAIL_N, i0 = Math.floor(i), i1 = Math.min(TRAIL_N, i0 + 1); by = t.ys[i0]! + (t.ys[i1]! - t.ys[i0]!) * (i - i0); }
  }
  return { d: best, y: by };
}

// ───────── Waterfall ─────────

/** The cave mouth the waterfall hides, sized for a big, spacious cave (caves.ts builds the entrance from these). */
export const FALLS_MOUTH = { halfW: 9, height: 14, depth: 12.5, thick: 3.6, exp: 2.4 } as const;
/** Where the pool's centre lies in front of the mouth plane (m) and its radius. */
export const FALLS_POOL = { w: 14.5, r: 14 } as const;

export interface Falls {
  /** The cave this waterfall covers (caves.ts id). */
  cave: string;
  /** Centre of the cave mouth plane, and the direction it faces (radians; (sin yaw, cos yaw) points out of the cave). */
  x: number; z: number; yaw: number;
  /** Ground level of the porch pad and of the pool in front of it (m above the sea). */
  padY: number;
  /** Where the water leaves the cliff top: height of the lip, and its distance behind the mouth plane. */
  lipY: number; lipV: number;
  /** Height of the shelf the upper fall lands on (the roof of the porch), where the curtain over the mouth begins. */
  shelfY: number;
  /** Half the width of the sheet (m) at the lip and over the mouth. */
  lipHalfW: number; curtainHalfW: number;
  /** The pool the curtain falls into: centre, radius, water level. */
  pool: { x: number; z: number; r: number; y: number };
  /** The stream above the lip, from its first point to the lip (world, y = bed height). */
  stream: { x: number; z: number; y: number }[];
}

/** Frame of the falls: u across the mouth, w out of the cave (toward the pool), world <-> local. */
function fallsFrame(f: { x: number; z: number; yaw: number }) {
  const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
  return {
    toLocal: (x: number, z: number) => { const dx = x - f.x, dz = z - f.z; return { u: dx * c - dz * s, w: dx * s + dz * c }; },
    toWorld: (u: number, w: number) => ({ x: f.x + u * c + w * s, z: f.z - u * s + w * c }),
  };
}

// ───────── The island ─────────

const memo = new Map<string, Geo>();

function geo(def: IslandDef): Geo {
  const hit = memo.get(def.id);
  if (hit) return hit;
  // Mountains: Hushpeak (the trail), Falls Mountain (the waterfall) and two lesser peaks.
  const hush: Peak = { name: 'Hushpeak', ...polarDeg(def, 214, 114), h: 78, r: 128 };
  const mouthDeg = 300, mouthDist = 100;
  const P = polarDeg(def, mouthDeg, mouthDist);
  const yaw = Math.atan2(def.x - P.x, def.z - P.z);     // the mouth faces the island centre
  const back = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
  const fm: Peak = { name: 'Falls Mountain', x: P.x + back.x * 82, z: P.z + back.z * 82, h: 108, r: 118 };
  const peaks: Peak[] = [hush, fm, { name: 'Gravewatch', ...polarDeg(def, 168, 118), h: 52, r: 70 }, { name: 'Mournridge', ...polarDeg(def, 346, 128), h: 50, r: 72 }];
  const g = { peaks };
  const dome = (x: number, z: number): number => { const rel = Math.hypot(x - def.x, z - def.z) / shoreRadius(def, Math.atan2(z - def.z, x - def.x)); return HUSHWATER_DOME * Math.pow(Math.max(0, 1 - rel * rel), 1.25); };
  const shoreFade = (x: number, z: number): number => 1 - smooth(0.80, 0.97, Math.hypot(x - def.x, z - def.z) / shoreRadius(def, Math.atan2(z - def.z, x - def.x)));
  const surf = (x: number, z: number): number => dome(x, z) + massifSmooth(g, x, z) * shoreFade(x, z);

  const mouth = FALLS_MOUTH;
  const padY = dome(P.x, P.z) + 0.5;
  const frame = fallsFrame({ x: P.x, z: P.z, yaw });
  // The cliff top: the mountain's own height 22 m behind the back wall of the porch (and a little above the pad).
  const lipV = mouth.depth + 11;
  const lipPt = frame.toWorld(0, -lipV);
  const lipY = Math.max(padY + 36, surf(lipPt.x, lipPt.z) * 0.96);
  const pool = { ...frame.toWorld(0, FALLS_POOL.w), r: FALLS_POOL.r, y: padY - 0.16 };
  const stream: { x: number; z: number; y: number }[] = [];
  // The stream: a gently winding course from 60 m behind the lip to the lip, riding the mountain's smooth surface.
  for (let i = 0; i <= 14; i++) {
    const v = lipV + 70 - i * (70 / 14);
    const u = Math.sin(i * 0.7 + 1) * 5 * (1 - i / 14);
    const p = frame.toWorld(u, -v);
    stream.push({ x: p.x, z: p.z, y: 0 });
  }
  const falls: Falls = {
    cave: `${def.id}.echo_hollow`, x: P.x, z: P.z, yaw, padY, lipY, lipV,
    shelfY: padY + mouth.height + 1.4, lipHalfW: 7, curtainHalfW: mouth.halfW + 2, pool, stream,
  };
  const trail = buildTrail(def, peaks, hush);
  const out: Geo = { peaks, trail, falls };
  memo.set(def.id, out);
  return out;
}

/** The mountains of the island, for labels and the viewer. */
export function hushwaterPeaks(def: IslandDef): { name: string; x: number; z: number; h: number; r: number }[] {
  return geo(def).peaks.map(p => ({ ...p }));
}
/** The trail up the mountain (centre line sampled in `n` steps), for the path mesh and the minimap. */
export function hushwaterTrail(def: IslandDef, n = 64): { points: { x: number; z: number; y: number }[]; width: number } {
  const t = geo(def).trail, points: { x: number; z: number; y: number }[] = [];
  for (let i = 0; i <= n; i++) points.push(trailPoint(t, i / n));
  return { points, width: t.halfW * 2 };
}
/** The trail's geometry (centre, spiral, ledge width). */
export function hushwaterTrailGeo(def: IslandDef): Trail { return geo(def).trail; }
/** Where the trail starts on the plain, and the overlook at its end. */
export function hushwaterTrailEnds(def: IslandDef): { start: { x: number; z: number; y: number }; end: { x: number; z: number; y: number } } {
  const t = geo(def).trail;
  return { start: trailPoint(t, 0), end: trailPoint(t, 1) };
}
/** The waterfall (copy). */
export function waterfallOf(def: IslandDef): Falls {
  const f = geo(def).falls;
  // (the stream's bed rides the finished ground, a hand's breadth below it)
  return { ...f, pool: { ...f.pool }, stream: f.stream.map(p => ({ x: p.x, z: p.z, y: groundY(p.x, p.z) - 0.2 })) };
}

/**
 * Shape the ground of Hushwater: `base` is the gentle land the generic code made (dome, hills, detail). Adds the
 * mountains, cuts the waterfall's amphitheatre into the foot of Falls Mountain, and cuts the trail ledge into Hushpeak.
 */
export function hushwaterShape(def: IslandDef, x: number, z: number, r: number, base: number): number {
  if (r >= 1) return base;
  const g = geo(def);
  const fade = 1 - smooth(0.80, 0.97, r);
  let h = base;
  if (fade > 0) {
    const m = massifSmooth(g, x, z);
    if (m > 0) h += massifRugged(def, x, z, m) * fade;
  }
  h = fallsShape(def, g.falls, x, z, h, fade);
  h = trailShape(g.trail, x, z, h);
  return h;
}

/** The ledge: within the half-width the ground is the trail's own level; the shoulder blends it back into the mountain. */
function trailShape(t: Trail, x: number, z: number, h: number): number {
  const dx = x - t.cx, dz = z - t.cz;
  if (Math.abs(dx) > t.r0 + 14 || Math.abs(dz) > t.r0 + 14) return h;
  const n = trailNearest(t, x, z);
  if (n.d > t.halfW + t.shoulder) return h;
  const w = 1 - smooth(t.halfW, t.halfW + t.shoulder, n.d);
  // A slight camber (the outside edge sits a touch lower) so rain would run off it; nothing a walker would notice.
  return h + (n.y - h) * w;
}

/**
 * The amphitheatre: a flat porch for the cave's rock mouth, a pool in front of it, a sheer cliff behind it that rises to the
 * level of the mountain, and a notch for the stream above the lip. Everything else blends back into the mountain.
 */
function fallsShape(def: IslandDef, f: Falls, x: number, z: number, h: number, fade: number): number {
  const dx = x - f.x, dz = z - f.z;
  if (Math.abs(dx) > 120 || Math.abs(dz) > 120) return h;
  const fr = fallsFrame(f), { u, w } = fr.toLocal(x, z), v = -w, m = FALLS_MOUTH;
  const au = Math.abs(u);
  // Alcove width follows the cliff: a half-circle of rock round the porch that opens out toward the pool.
  const wallHalf = m.halfW + 11 + Math.max(0, v - m.depth) * 0.35;
  const mu = 1 - smooth(wallHalf, wallHalf + 20, au);                 // across
  const mFront = smooth(-48, -22, v);                                  // toward the pool: the plain takes over
  const mBack = 1 - smooth(m.depth + 42, m.depth + 74, v);           // above the cliff: the mountain takes over
  const mask = mu * mFront * mBack;
  if (mask <= 0) return h;
  // Shaped ground: the porch level in front and under the mouth, the cliff behind the back wall, a stream notch above it.
  const backWall = m.depth + 1.6;
  const cliff = smooth(backWall, backWall + 11, v);
  // The mountain's own height above the lip (what the cliff top blends into).
  const top = Math.max(f.lipY, h * 0.5 + f.lipY * 0.5);
  let shaped = f.padY + (top - f.padY) * Math.pow(cliff, 0.9);
  // The pool: a basin in front of the porch.
  const pd = Math.hypot(u, w - FALLS_POOL.w);
  shaped -= 0.7 * (1 - smooth(f.pool.r * 0.55, f.pool.r * 0.98, pd));
  // The stream notch: a groove above the lip that ends in the sheer drop.
  const stream = (1 - smooth(2.2, 6, au)) * smooth(backWall + 10, backWall + 19, v) * 1.8;
  shaped -= stream;
  const out = h + (shaped - h) * mask * Math.max(fade, 0.8);
  void def;
  return out;
}

/** True when (x, z) lies in the porch or the pool of the waterfall (kept clear of trees and rocks). */
export function inFallsBasin(def: IslandDef, x: number, z: number, pad = 0): boolean {
  if (def.id !== HUSHWATER_ID) return false;
  const f = geo(def).falls, { u, w } = fallsFrame(f).toLocal(x, z);
  return Math.abs(u) < FALLS_MOUTH.halfW + 10 + pad && w > -FALLS_MOUTH.depth - 2 - pad && w < 24 + pad;
}

void hash;
