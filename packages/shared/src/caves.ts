// AHOY island caves (Development Update 01). Pure and deterministic, like island-pois.ts: the server uses it for collision,
// entering / leaving and cave wildlife; the client builds the SAME meshes from it.
//
// Two halves per cave:
//  * the ENTRANCE: a rock formation on the island with a real recess (side walls, roof, a dark back wall) you walk into.
//    Its parts are ordinary POI parts (kind 'cave'), so poi-props.ts draws them and pushOutOfStructures collides with them.
//  * the INTERIOR: a detached space (the island ground is a single-height surface, so a tunnel cannot be carved into it).
//    Interiors sit in a row along the south edge of the sea; walking to the end of the recess crosses into the interior
//    (the swimmer carries `cave`), and walking back to the interior's mouth returns you to the island.
//
// The interior is described by chambers and passages (capsules) so one signed-distance function gives collision, floor
// height, roof height and the mesh. Nothing here is a hard-coded island coordinate: entrances are SEARCHED on the ground.

import { ISLANDS, groundY, hash, noise2, shoreRadius, type IslandDef } from './islands.js';
import { FALLS_MOUTH, HUSHWATER_ID, waterfallOf } from './hushwater.js';
import { summitColonnade, summitOf } from './summit.js';
import { ZONE_OFFSETS } from './islands-mod/biomes.js';
import { islandLayout, setRecessProbe, type Settlement } from './settlements.js';
import type { Poi, PoiPart } from './island-pois.js';
import { TEMPLATES, type PartKind } from './cave-templates.js';
import { arenaColliders, arenaCanon, laneDist, planCaveFeatures, type CaveCollider, type CaveFeature, type CaveFns, type TrailMark } from './cave-features.js';


const TAU = Math.PI * 2;
const dist = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
const smooth = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// ───────── Interior templates: see cave-templates.ts ─────────

// ───────── Specs: every island gets its own caves ─────────

export type CaveCreatureKind = 'bat' | 'crab';
type SpecCreature = CaveCreatureKind | 'snake';
type Tier = 'common' | 'rich';
interface CaveSpec {
  key: string; name: string; blurb: string; template: keyof typeof TEMPLATES;
  /** Distance from the island centre as a fraction of the shoreline. */
  rel: [number, number];
  /** Rock around the mouth: how much the entrance is hidden by boulders / growth (0 = open, 1 = tucked away). */
  hidden: number;
  creatures: { kind: SpecCreature; n: number }[];
  /** Treasure: [shallow, deep] tiers; absent = none. `sword` puts the Old Rusty Sword in the deepest nook. */
  treasure?: [Tier | null, Tier | null];
  sword?: boolean;
  /** Where the entrance faces, to spread caves round the island (radians from +X); optional. */
  angle?: [number, number];
  /** The entrance is built into the terrain (Hushwater's waterfall): its site and size are fixed, not searched. */
  fixed?: boolean;
  /** The entrance stands on the island's summit plaza (summit.ts): its site is fixed and its mouth is the biggest of all (SUMMIT_MOUTH). */
  summit?: boolean;
}

/** The one place the first weapon lies: the deepest nook of Tidewatch Hollow on Saltborn Cay (where the trainer lives). */
export const SWORD_CAVE_ID = 'saltborn_cay.dune_cave';
export const SWORD_CONTAINER_ID = 'cave_sword';
/** The sword each of four caves hides in its treasure chest (combat/found-weapons.ts, source 'cave'): the better the cave, the better the blade. */
export const CAVE_WEAPON_CHESTS: Readonly<Record<string, string>> = { smugglers_grotto: 'boreas', echo_hollow: 'lions_roar', whisper_cave: 'freedom_sworn', drowned_vault: 'prototype_rancour' };

const SPECS: Record<string, CaveSpec[]> = {
  saltborn_cay: [
    { key: 'dune_cave', name: 'Tidewatch Hollow', blurb: 'A low cave in the dune rock. Bootprints go in; fewer come out.', template: 'winding', rel: [0.2, 0.85], hidden: 0.7, creatures: [{ kind: 'bat', n: 4 }, { kind: 'crab', n: 3 }], treasure: ['common', null], sword: true },
    { key: 'smugglers_grotto', name: 'Smugglers\' Grotto', blurb: 'A pool cave the Saltborn say was a smugglers\' stash. The crates are still down there.', template: 'grotto', rel: [0.3, 0.88], hidden: 0.3, creatures: [{ kind: 'crab', n: 4 }, { kind: 'snake', n: 1 }], treasure: ['common', 'rich'] },
  ],
  sleepers_isle: [
    { key: 'echo_hollow', name: 'Hollow of Echoes', blurb: 'A vast cavern behind Hushfall, the waterfall that never stops. It answers a half-second late.', template: 'cavern', rel: [0.2, 0.85], hidden: 0, creatures: [{ kind: 'bat', n: 9 }, { kind: 'crab', n: 3 }], treasure: ['common', 'rich'], fixed: true },
    { key: 'drowned_vault', name: 'Drowned Vault', blurb: 'A pool cave at the foot of the barrow hill. Something was buried down there on purpose.', template: 'crevice', rel: [0.3, 0.85], hidden: 0.8, creatures: [{ kind: 'snake', n: 2 }, { kind: 'bat', n: 2 }], treasure: [null, 'rich'] },
  ],
  lone_palm: [
    { key: 'coral_hollow', name: 'Coral Hollow', blurb: 'A sea cave behind the reef rock, dry at low tide. Crabs own it.', template: 'winding', rel: [0.35, 0.88], hidden: 0.4, creatures: [{ kind: 'crab', n: 6 }, { kind: 'bat', n: 2 }], treasure: ['common', 'rich'] },
  ],
  rumour_rock: [
    { key: 'whisper_cave', name: 'Whisper Cave', blurb: 'The Gullet swear the voices start here.', template: 'crevice', rel: [0.35, 0.8], hidden: 0.6, creatures: [{ kind: 'bat', n: 7 }], treasure: ['common', 'rich'] },
    { key: 'goat_den', name: 'Goat Den', blurb: 'A broad shelter in the cliff. Goats used it first; something else uses it now.', template: 'grotto', rel: [0.4, 0.82], hidden: 0.2, creatures: [{ kind: 'snake', n: 2 }, { kind: 'crab', n: 2 }], treasure: ['common', null] },
    // The boss cave (whisper-lair.ts): a great mouth in the summit, a deep sanctum and the broken altar chamber at the back. Last in the list so
    // that the interiors of every older cave keep their slots.
    { key: 'altar_cave', name: 'The Hollow Altar', blurb: 'The Whisper Steps lead up to a throat in the summit; what sits in the dark still holds court.', template: 'sanctum', rel: [0, 0.2], hidden: 0, creatures: [{ kind: 'bat', n: 5 }], treasure: ['common', 'rich'], fixed: true, summit: true },
  ],
  crescent_bay: [
    { key: 'turtle_grotto', name: 'Turtle Grotto', blurb: 'Where the reef turtles shelter in a storm. The floor is wet all year.', template: 'fork', rel: [0.3, 0.88], hidden: 0.35, creatures: [{ kind: 'crab', n: 5 }], treasure: ['common', null] },
    { key: 'pearl_cave', name: 'Pearl Divers\' Cave', blurb: 'The divers keep their best finds somewhere dry. Not all of them came back for them.', template: 'winding', rel: [0.3, 0.85], hidden: 0.65, creatures: [{ kind: 'bat', n: 3 }, { kind: 'snake', n: 1 }], treasure: [null, 'rich'] },
    // The boss cave (moonfang-lair.ts): a great mouth and a deep cavern with the throne arena, where Fenrath the Moonfang waits. Last in the list so that the
    // interiors of every older cave keep their slots.
    { key: 'moonfang_den', name: 'Moonfang\'s Den', blurb: 'Claw marks as long as a man score the rock at the mouth, and the wolves of the cove will not go past it. Something far bigger than a wolf sleeps at the back.', template: 'cavern', rel: [0.3, 0.85], hidden: 0, creatures: [{ kind: 'bat', n: 6 }], treasure: ['common', 'rich'], fixed: true },
  ],
};

/** Stable slot of every cave (island order, then spec order): decides where its interior sits. */
const SLOTS: string[] = [...ISLANDS.flatMap(i => (SPECS[i.id] ?? []).filter(s => !s.summit).map(s => `${i.id}.${s.key}`)), ...ISLANDS.flatMap(i => (SPECS[i.id] ?? []).filter(s => s.summit).map(s => `${i.id}.${s.key}`))];
// 11 interiors now (Fenrath the Moonfang's cave made the eleventh): 200 m apart still clears the widest one (73 m either side of its origin).
const SLOT_X0 = -1000, SLOT_DX = 200, SLOT_Z = -1128;
/** How far (m) an interior may reach from its slot's start line; the strip of sea reserved for interiors is this deep (the islands end at z = -450). */
const INTERIOR_REACH = 300;

// ───────── Public types ─────────

export interface CaveContainer {
  id: string; kind: 'crate' | 'barrel' | 'chest' | 'wreckage' | 'locker'; zone: string; x: number; z: number; label: string;
  loot: { item: string; qty: number }[]; gold?: number;
  /** The cave it lies in (the server checks you are inside it). */
  cave: string;
  /** Tier drives how the client dresses it (rich chests glint). */
  tier: Tier | 'sword';
}
export interface CaveCreature { id: string; cave: string; kind: CaveCreatureKind; x: number; z: number; r: number; phase: number }
export interface CaveDef {
  id: string; islandId: string; name: string; blurb: string; template: string;
  /** Entrance on the island. (x, z) = centre of the mouth plane; yaw faces OUT of the cave (sin, cos). */
  x: number; z: number; yaw: number;
  /** Walk into this circle (back of the recess) to go inside. */
  enter: { x: number; z: number; r: number };
  /** Where you stand when you come out (in front of the mouth). */
  outside: { x: number; z: number };
  /** Level of the recess floor (pad), plus the footprint the pad covers (entrance-local rectangle). */
  padY: number;
  /** Interior: origin in world metres (local (u, v) -> world (origin.x + u, origin.z + v)). */
  origin: { x: number; z: number };
  /** Where you appear inside, and the circle that returns you to the island. */
  spawn: { x: number; z: number };
  exit: { x: number; z: number; r: number };
  baseY: number;
  /** Chambers and junctions: `y` is the floor level above `baseY` (ramps up to a high gallery). */
  nodes: { x: number; z: number; r: number; y?: number }[];
  edges: [number, number][];
  /** What each node is (entrance hall, pool, squeeze, crystal grotto ...): the dressing gives every part its own look. */
  zones: PartKind[];
  /** The way on: node indexes from the mouth to the deepest chamber (torches, trail and markers follow it). */
  main: number[];
  /** True when some node is raised (the floor height then blends the nodes' levels). */
  elevated: boolean;
  /** Solid features (stalagmites, columns, boulders, crates, posts ...) and everything that stops a walker: circles in world metres. */
  features: CaveFeature[];
  colliders: CaveCollider[];
  /** Footprints of the worn trail along the way on. */
  trail: TrailMark[];
  pool: { x: number; z: number; r: number; waterY: number } | null;
  containers: CaveContainer[];
  creatures: CaveCreature[];
  /** Snake homes (spawned as combat enemies by the server). */
  snakes: { id: string; x: number; z: number }[];
  /** The entrance's own size and look (differs from cave to cave); the client builds the rock face from it. */
  mouth: Mouth;
  /** Legacy entrance parts (empty: the client draws the entrance from `mouth`). */
  parts: PoiPart[];
  solids: { x: number; z: number; r: number }[];
  /** Decor sites (world coords, interior): lanterns, bones, crates, glow moss. */
  decor: { kind: 'lantern' | 'bones' | 'crate' | 'barrel' | 'moss' | 'skull'; x: number; z: number; yaw: number }[];
  /** A big open circular chamber reserved for a set-piece fight (Hushwater's boss arena); absent in ordinary caves. */
  arena?: { x: number; z: number; r: number; /** 'throne' (Hushwater's sleeper's lair) or 'altar' (The Hollow Altar's broken altar and its ring of fallen columns). */ style?: 'throne' | 'altar' };
  /** Bounding box of the interior (world). */
  bounds: { x0: number; z0: number; x1: number; z1: number };
  seed: number;
  /** True when the entrance is tucked away (rocks / growth): prompts and the map show it only once you are near. */
  hidden: boolean;
}

// ───────── Interior shape: one function for collision, floor, roof and mesh ─────────

const BASE_Y = 2;
const WALL_SOFT = 1.3;       // how far (m) beyond the wall the rock surface keeps sloping up to the roof

interface Nearest { d: number; r: number }
/** Depth (m) inside the nearest wall (>0 open space, <0 rock), and the local radius there. */
export function caveDepth(c: CaveDef, x: number, z: number): Nearest {
  let best = -1e9, rr = 2;
  const nodes = c.nodes;
  for (const [a, b] of c.edges) {
    const A = nodes[a]!, B = nodes[b]!;
    const abx = B.x - A.x, abz = B.z - A.z, l2 = abx * abx + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((x - A.x) * abx + (z - A.z) * abz) / l2));
    const px = A.x + abx * t, pz = A.z + abz * t;
    const r = A.r + (B.r - A.r) * t;
    const d = r - Math.hypot(x - px, z - pz);
    if (d > best) { best = d; rr = r; }
  }
  // Rough walls: the same noise on server and client keeps collision and picture identical (±0.45 m, never pinches a 1.6 m tunnel shut).
  best += (noise2(x * 0.33 + 11, z * 0.33 + 7, c.seed) - 0.5) * 0.9;
  return { d: best, r: rr };
}

/**
 * Floor level of the raised parts (ramps, the high gallery) above the base: the nodes' levels blended along the passages. Blended
 * smoothly (a softmax by depth inside each passage), so there is no seam where two passages meet and the floor is continuous.
 */
export function caveElev(c: CaveDef, x: number, z: number): number {
  if (!c.elevated) return 0;
  const nodes = c.nodes;
  let top = -1e9;
  for (const [a, b] of c.edges) {
    const A = nodes[a]!, B = nodes[b]!, abx = B.x - A.x, abz = B.z - A.z, l2 = abx * abx + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((x - A.x) * abx + (z - A.z) * abz) / l2));
    const d = A.r + (B.r - A.r) * t - Math.hypot(x - (A.x + abx * t), z - (A.z + abz * t));
    if (d > top) top = d;
  }
  let ws = 0, es = 0;
  for (const [a, b] of c.edges) {
    const A = nodes[a]!, B = nodes[b]!, abx = B.x - A.x, abz = B.z - A.z, l2 = abx * abx + abz * abz || 1;
    const t = Math.max(0, Math.min(1, ((x - A.x) * abx + (z - A.z) * abz) / l2));
    const d = A.r + (B.r - A.r) * t - Math.hypot(x - (A.x + abx * t), z - (A.z + abz * t));
    const w = Math.exp(Math.max(-30, (d - top) * 0.7));
    ws += w; es += w * ((A.y ?? 0) + ((B.y ?? 0) - (A.y ?? 0)) * t);
  }
  return es / (ws || 1);
}

export function caveFloorY(c: CaveDef, x: number, z: number): number {
  const { d, r } = caveDepth(c, x, z);
  const bump = (noise2(x * 0.55, z * 0.55, c.seed + 3) - 0.5) * 0.4 + (noise2(x * 0.17, z * 0.17, c.seed + 5) - 0.5) * 0.5;
  let y = c.baseY + bump + caveElev(c, x, z);
  if (c.pool) {
    const pd = Math.hypot(x - c.pool.x, z - c.pool.z);
    y -= 0.62 * (1 - smooth(c.pool.r * 0.25, c.pool.r * 1.0, pd));
  }
  const H = caveRoofHeight(c, x, z, r);
  // Walls: the floor slopes up toward the rock, meeting the roof at depth -WALL_SOFT.
  const s = smooth(-WALL_SOFT, 1.6, d);
  return y + (1 - s) * H * 0.5;
}
function caveRoofHeight(c: CaveDef, x: number, z: number, r: number): number {
  // (halls wider than 9 m, such as Hushwater's, get proper vaults; every older cave is narrower, so none of them changes)
  return 4.0 + 1.9 * noise2(x * 0.09 + 3, z * 0.09 + 9, c.seed + 9) + Math.min(3.8, Math.max(0, r - 2) * 0.72) + Math.min(5.5, Math.max(0, r - 9) * 1.1) + Math.min(9, Math.max(0, r - 16) * 0.5);
}
export function caveRoofY(c: CaveDef, x: number, z: number): number {
  const { d, r } = caveDepth(c, x, z);
  const H = caveRoofHeight(c, x, z, r);
  const s = smooth(-WALL_SOFT, 1.6, d);
  const bump = (noise2(x * 0.4, z * 0.4, c.seed + 13) - 0.5) * 0.7;
  return c.baseY + caveElev(c, x, z) + H * 0.5 + (H * 0.5 + bump) * s;
}
/** Surface (water) height of the pool, or null. */
export function caveWaterAt(c: CaveDef, x: number, z: number): number | null {
  if (!c.pool || Math.hypot(x - c.pool.x, z - c.pool.z) > c.pool.r) return null;
  return c.pool.waterY;
}

/** Keep a walker of `radius` inside the open space: pushes back along the gradient of the depth field. */
export function caveConstrain(c: CaveDef, x: number, z: number, radius = 0.5): { x: number; z: number; hit: boolean } {
  let hit = false;
  for (let it = 0; it < 6; it++) {
    const { d } = caveDepth(c, x, z);
    if (d >= radius) break;
    hit = true;
    const e = 0.25;
    const gx = caveDepth(c, x + e, z).d - caveDepth(c, x - e, z).d, gz = caveDepth(c, x, z + e).d - caveDepth(c, x, z - e).d;
    const gl = Math.hypot(gx, gz);
    if (gl < 1e-6) break;
    const push = Math.min(1.2, radius - d + 0.02);
    x += (gx / gl) * push; z += (gz / gl) * push;
  }
  return { x, z, hit };
}

/** Is the camera / a point inside the open space, with margin? */
export const caveInside = (c: CaveDef, x: number, z: number, margin = 0): boolean => caveDepth(c, x, z).d > margin;

// ───────── Entrance geometry ─────────

/** Shape families of a cave mouth: a round arch, a tall narrow split, a wide low overhang, a leaning A-frame. */
export type MouthStyle = 'arch' | 'fissure' | 'overhang' | 'aframe';
/** One rock of the entrance's face, in entrance-local metres (u across, w outward from the cave). */
export interface FacadeRock {
  u: number; w: number;
  /** Footprint radius and height of the rock. */
  r: number; h: number; yaw: number;
  kind: 'crag' | 'boulder' | 'rock' | 'pebble';
  /** Colour tone 0..1 (dark..light) and height of its base above the recess floor (negative = sunk into the ground). */
  tone: number; lift: number;
  /** Variant of the shared rock geometry (0..2). */
  variant: number;
}
export interface Mouth {
  style: MouthStyle;
  /** Half the opening's width, its height (floor to the top of the arch) and the recess's depth, in metres. */
  halfW: number; height: number; depth: number;
  /** Roundness exponent of the opening (1 = pointed, 2 = round, 4 = squared) and the sideways shift of its top (m). */
  exp: number; skew: number;
  /** Rock thickness around the opening (m). */
  thick: number;
  rocks: FacadeRock[];
  ferns: { u: number; w: number; s: number }[];
  /** Roots / vines hanging from the lip (u across), and stalactite fangs along the lip. */
  vines: number[];
}

const MOUTH_STYLES: MouthStyle[] = ['arch', 'fissure', 'overhang', 'aframe'];
const MOUTH_DIMS: Record<MouthStyle, { w: [number, number]; h: [number, number]; n: [number, number] }> = {
  arch: { w: [3.0, 4.6], h: [5.2, 7.6], n: [2.2, 3.0] },
  fissure: { w: [1.9, 2.7], h: [8.0, 11.0], n: [1.0, 1.5] },
  overhang: { w: [4.6, 6.2], h: [3.8, 5.0], n: [3.2, 4.5] },
  aframe: { w: [2.8, 4.0], h: [6.5, 8.5], n: [1.0, 1.0] },
};
/** The generous mouths every cave is built with now (at least 6 m wide and 5 m tall: a clearly hollow opening you can see into). */
const ROOMY_DIMS: Record<MouthStyle, { w: [number, number]; h: [number, number]; n: [number, number] }> = {
  arch: { w: [3.4, 4.8], h: [6.0, 8.2], n: [2.2, 3.0] },
  fissure: { w: [3.0, 3.6], h: [8.6, 11.2], n: [1.0, 1.5] },
  overhang: { w: [4.8, 6.4], h: [5.2, 6.4], n: [3.2, 4.5] },
  aframe: { w: [3.2, 4.2], h: [7.2, 9.0], n: [1.0, 1.0] },
};
/** How much deeper the recess is than its site was searched for (the extra length is hill, so the way in reads as a long hollow). */
const RECESS_EXTRA = 8;
const lerp = (r: [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;

/** Half-width (m) of the opening at height y above the floor: the curve of the arch. */
export function mouthHalfWidthAt(m: Mouth, y: number): number {
  const t = y / m.height;
  if (t <= 0) return m.halfW;
  if (t >= 1) return 0;
  return m.halfW * Math.pow(1 - Math.pow(t, m.exp), 1 / m.exp);
}

/** A cave's mouth: its style, size and the rocks of its face. Deterministic from the cave's seed, so every cave differs. */
function mouthFor(seed: number, hidden: number, slot: number, big = false, roomy = false, summit = false, dragon = false): Mouth {
  const h = (i: number, k = 31): number => hash(i, k, seed);
  const style = MOUTH_STYLES[(Math.max(0, slot) + Math.floor(h(1) * 3)) % MOUTH_STYLES.length]!;
  const d = (roomy ? ROOMY_DIMS : MOUTH_DIMS)[style];
  const halfW = lerp(d.w, h(2)), height = lerp(d.h, h(3)), depth = 8 + h(4) * 4.5 + (roomy && !big ? RECESS_EXTRA : 0), exp = lerp(d.n, h(5));
  const skew = (h(6) - 0.5) * 0.7 * halfW, thick = 2.4 + h(7) * 1.8;
  const rocks: FacadeRock[] = [];
  const add = (u: number, w: number, r: number, hh: number, kind: FacadeRock['kind'], lift: number, i: number): void => {
    rocks.push({ u, w, r, h: hh, yaw: h(i, 41) * TAU, kind, tone: h(i, 42), lift, variant: Math.floor(h(i, 43) * 3) % 3 });
  };
  // Jamb buttresses either side of the mouth: different sizes, never mirrored.
  for (const side of [-1, 1]) {
    const k = side > 0 ? 1 : 0;
    add(side * (halfW + 1.9 + h(10 + k) * 1.4), 0.4 + (h(12 + k) - 0.5) * 2, 2.5 + h(14 + k) * 1.5, height * (0.62 + h(16 + k) * 0.4), 'crag', -1, 10 + k);
  }
  // Lintel: a massive slab over the opening (a few caves have a lower brow instead).
  if (style !== 'fissure' || h(18) > 0.5) add(skew * 0.6, -1.0, halfW * 0.85 + 2.2, 2.2 + h(19) * 1.6, 'boulder', height - 0.9, 18);
  // The rock mass behind and above: this is what makes the entrance read as a hillside.
  const mass = 3 + Math.round(h(20) * 2);
  for (let i = 0; i < mass; i++) add((i - (mass - 1) / 2) * (4.2 + h(21 + i) * 3) + (h(26 + i) - 0.5) * 2, -depth - 1.5 - h(30 + i) * 4, 4.6 + h(35 + i) * 3.4, height * (0.9 + h(40 + i) * 0.9) + 1.5, 'crag', -1.5, 20 + i);
  add(skew * 0.5, -depth * 0.5, halfW + thick + 1.2, height * 0.55 + 1.8, 'crag', height * 0.93, 50);   // sits ON the roof of the tunnel, never inside it
  // Flank outcrops of mixed size, further out on a randomly leaning side.
  const flank = 4 + Math.round(h(55) * 3);
  for (let i = 0; i < flank; i++) {
    const side = h(56 + i) > 0.45 ? 1 : -1;
    add(side * (halfW + 4 + h(60 + i) * 6), -1 - h(64 + i) * 7, 1.8 + h(68 + i) * 2.8, 2.4 + h(72 + i) * 3.8, i % 2 ? 'boulder' : 'crag', -1, 60 + i);
  }
  // Boulders and growth that hide more or less of the way in.
  const hide = Math.round(1 + hidden * 4);
  for (let i = 0; i < hide; i++) {
    const side = h(80 + i) > 0.5 ? 1 : -1;
    add(side * (halfW + 0.8 + h(84 + i) * 2.4), 1.6 + h(88 + i) * 3.8, 0.7 + h(92 + i) * 0.9, 0.9 + h(96 + i) * 1.1, 'boulder', -0.3, 80 + i);
  }
  if (hidden > 0.55) {
    const side = h(100) > 0.5 ? 1 : -1;
    add(side * (halfW * 0.7), 2.4, 1.7, 2.1, 'rock', -0.2, 100);   // a fallen slab you squeeze past
  }
  // Rubble fallen across the floor of the mouth (never solid).
  for (let i = 0; i < 7; i++) add((h(110 + i) - 0.5) * 2 * (halfW - 0.4), 0.3 + h(118 + i) * 5.4, 0.18 + h(126 + i) * 0.34, 0.18 + h(134 + i) * 0.3, i % 3 === 0 ? 'rock' : 'pebble', -0.05, 110 + i);
  const ferns = Array.from({ length: 4 + Math.round(hidden * 5) }, (_, i) => ({ u: (i % 2 ? 1 : -1) * (halfW + 0.6 + h(140 + i) * 3.6), w: 0.4 + h(150 + i) * 4.4, s: 0.8 + h(160 + i) * 0.9 }));
  const vines = Array.from({ length: 3 + Math.round(h(170) * 5) }, (_, i) => (h(171 + i) - 0.5) * 1.7 * halfW);
  const m: Mouth = big ? bigMouth({ style, halfW, height, depth, exp, skew, thick, rocks, ferns, vines }, summit ? SUMMIT_MOUTH : dragon ? MOONFANG_MOUTH : FALLS_MOUTH) : { style, halfW, height, depth, exp, skew, thick, rocks, ferns, vines };
  if (summit) return keepOpeningClear(summitMassif(m, seed));
  return roomy ? keepOpeningClear(m) : m;
}

/** The corridor of the opening: across the arch's width, from just inside the back wall out to the approach in front of the mouth. */
export const MOUTH_CORRIDOR_OUT = 8;
/** Does a rock of the face stand in the opening? Only rocks above the arch (roof, lintel) and low rubble may overlap it. */
export function rockIntrudes(m: Mouth, r: FacadeRock): boolean {
  if (r.kind === 'pebble' || r.lift > m.height * 0.8 || r.h < 0.6) return false;
  const reach = r.r * 0.85, hw = m.halfW * 0.97;
  if (r.w - reach > MOUTH_CORRIDOR_OUT || r.w + reach < -m.depth - 0.2) return false;
  return Math.abs(r.u) - reach < hw;
}
/**
 * The face of a cave is made of big rocks; some of the old random placements stood IN the opening (a roof boulder hanging half way
 * down the tunnel, buttresses leaning over the doorway, the hill's rock mass poking through the back wall) so the mouth read as
 * blocked. Move every such rock out of the corridor: the hill mass back behind the end wall, the face rocks sideways.
 */
function keepOpeningClear(m: Mouth): Mouth {
  const rocks = m.rocks.map(r => {
    if (!rockIntrudes(m, r)) return r;
    const reach = r.r * 0.85;
    if (r.w < -2) return { ...r, w: -m.depth - 0.4 - reach - 0.3 };
    const sign = r.u < 0 ? -1 : 1;
    return { ...r, u: sign * (m.halfW * 0.97 + reach + 0.15) };
  });
  return { ...m, rocks };
}

/** The Hollow Altar's mouth: a monumental arch, wider (2 x 11 m) and taller (19 m) than Hushwater's waterfall cave (2 x 9 m, 14 m) and any other. */
/** Moonfang's Den (Turtle Cove): a tall, narrower arch than the falls cave, so no two boss mouths match. */
export const MOONFANG_MOUTH = { halfW: 9.6, height: 17, depth: 13, thick: 4, exp: 2.4 } as const;
export const SUMMIT_MOUTH = { halfW: 11, height: 19, depth: 15, thick: 4.6, exp: 2.7 } as const;
/**
 * The summit has no hillside to dig into: the mouth is crowned by a massif of huge crags (a rock mass behind and above the arch, two
 * pylon-like buttresses either side and a ring of broken flank rocks), so the entrance reads as a black crown of rock on the hilltop.
 */
function summitMassif(m: Mouth, seed: number): Mouth {
  const h = (i: number, k = 61): number => hash(i, k, seed);
  const rocks = m.rocks.filter(r => r.w > -2 || r.kind === 'pebble' || r.r < 3);
  const add = (u: number, w: number, r: number, hh: number, kind: FacadeRock['kind'], lift: number, i: number): void => {
    rocks.push({ u, w, r, h: hh, yaw: h(i, 41) * TAU, kind, tone: 0.12 + h(i, 42) * 0.4, lift, variant: Math.floor(h(i, 43) * 3) % 3 });
  };
  for (let i = 0; i < 7; i++) add((i - 3) * (6.5 + h(i) * 2.5) + (h(i + 9) - 0.5) * 3, -m.depth - 2 - h(i + 20) * 9, 7.5 + h(i + 30) * 3.5, m.height * (1.15 + h(i + 40) * 0.7) + 4, 'crag', -2, 200 + i);
  for (const side of [-1, 1]) add(side * (m.halfW + 4.4), 0.5, 4.4 + h(side + 5) * 0.8, m.height * 1.05, 'crag', -1.5, 220 + (side > 0 ? 1 : 0));
  add(0, -m.depth * 0.55, m.halfW + m.thick + 3, m.height * 0.5 + 2, 'crag', m.height * 0.93, 230);   // a crag riding the roof of the tunnel
  return { ...m, rocks };
}

/** The waterfall cave's mouth: a tall, wide arch (hushwater.ts holds its size, because the terrain is shaped round it). */
function bigMouth(m: Mouth, F: { halfW: number; height: number; depth: number; thick: number; exp: number } = FALLS_MOUTH): Mouth {
  // The rocks of the face scale with the opening; the mass behind the back wall stays where the cliff is.
  const k = F.halfW / Math.max(m.halfW, 0.1);
  const rocks = m.rocks.map(r => ({ ...r, u: r.u * k, r: r.r * Math.min(1.6, k), h: r.h * Math.min(1.8, F.height / Math.max(m.height, 0.1)) }));
  return { ...m, style: 'arch', halfW: F.halfW, height: F.height, depth: F.depth, exp: F.exp, skew: 0, thick: F.thick, rocks, ferns: m.ferns.map(f => ({ ...f, u: f.u * k })), vines: m.vines.map(u => u * k) };
}

function entranceFrame(x: number, z: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  /** local (u across, w outward from the cave) -> world */
  return { at: (u: number, w: number) => ({ x: x + u * c + w * s, z: z - u * s + w * c }) };
}

/** Collision for the entrance: the side walls of the recess, the back wall and the big rocks of the face. */
function buildEntrance(cx: number, cz: number, yaw: number, m: Mouth): { solids: { x: number; z: number; r: number }[] } {
  const solids: { x: number; z: number; r: number }[] = [];
  const f = entranceFrame(cx, cz, yaw);
  for (const side of [-1, 1]) for (let w = -0.4; w > -m.depth - 0.3; w -= 1.2) solids.push(entPoint(f, side * (m.halfW + 0.55), w, 0.62));
  for (let u = 0; u <= m.halfW; u += 2.4) for (const sg of u === 0 ? [1] : [-1, 1]) solids.push(entPoint(f, sg * u, -m.depth - 0.7, 1.6));
  // The face's big rocks (not the rubble and not the mass behind the back wall).
  for (const r of m.rocks) if (r.kind !== 'pebble' && r.r >= 0.6 && r.w > -m.depth - 0.5 && (Math.abs(r.u) > m.halfW + 0.3 || r.lift > 1)) {
    // A roof / lintel rock is above head height: it never blocks the walk. Only rocks that stand on the ground do.
    if (r.lift > 1) continue;
    solids.push(entPoint(f, r.u, r.w, r.r * 0.78));
  }
  return { solids };
}
/** Where the two torch posts beside the mouth stand (clear of the face's rocks): the client draws them there, and they are solid. */
export function entrancePostSpots(c: Pick<CaveDef, 'x' | 'z' | 'yaw' | 'padY' | 'mouth'>): { x: number; z: number; groundY: number }[] {
  const m = c.mouth, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), out: { x: number; z: number; groundY: number }[] = [];
  const at = (u: number, w: number): [number, number] => [c.x + u * cy + w * sy, c.z - u * sy + w * cy];
  const solid = m.rocks.filter(r => r.kind !== 'pebble' && r.lift <= 1.5 && r.r >= 0.5);
  for (const side of [-1, 1]) {
    let best: { u: number; w: number; s: number } | null = null;
    for (let u = m.halfW + 0.15; u <= m.halfW + 3.2; u += 0.3) for (let w = 0.6; w <= 5; w += 0.35) {
      if (solid.some(r => Math.hypot(side * u - r.u, w - r.w) < r.r * 0.85 + 0.45)) continue;
      const s = Math.abs(u - (m.halfW + 0.9)) + Math.abs(w - 1.8) * 0.7;
      if (!best || s < best.s) best = { u: side * u, w, s };
    }
    const b = best ?? { u: side * (m.halfW + 0.9), w: 2.4, s: 0 }, [x, z] = at(b.u, b.w);
    out.push({ x, z, groundY: Math.max(groundY(x, z), c.padY - 0.6) });
  }
  return out;
}

/** A point `d` metres from node a toward node b. */
function along(a: { x: number; z: number }, b: { x: number; z: number }, d: number): { x: number; z: number } { const l = Math.hypot(b.x - a.x, b.z - a.z) || 1; return { x: a.x + (b.x - a.x) / l * d, z: a.z + (b.z - a.z) / l * d }; }
function entPoint(f: { at(u: number, w: number): { x: number; z: number } }, u: number, w: number, r: number) { const p = f.at(u, w); return { x: p.x, z: p.z, r }; }

/** Height of the recess floor pad at (x, z) when it lies inside a cave entrance, else null: walkers stand on it, not on the ground under it. */
export function caveEntrancePadY(x: number, z: number): number | null {
  for (const def of ISLANDS) {
    if (Math.abs(x - def.x) > def.radius * 1.3 || Math.abs(z - def.z) > def.radius * 1.3) continue;
    for (const c of cavesOf(def.id)) {
      const reach = c.mouth.depth + 2;
      if (Math.abs(x - c.x) > reach || Math.abs(z - c.z) > reach) continue;
      const dx = x - c.x, dz = z - c.z, s = Math.sin(c.yaw), co = Math.cos(c.yaw);
      const u = dx * co - dz * s, w = dx * s + dz * co;
      if (Math.abs(u) <= c.mouth.halfW + 0.2 && w <= 0.3 && w >= -c.mouth.depth - 0.4) return c.padY;
    }
  }
  return null;
}

setRecessProbe((x, z) => caveEntrancePadY(x, z) !== null);

// ───────── Placement ─────────

function roughness(x: number, z: number, r: number): { dev: number; min: number; max: number } {
  const y0 = groundY(x, z);
  let dev = 0, min = y0, max = y0;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU, g = groundY(x + Math.cos(a) * r, z + Math.sin(a) * r);
    dev = Math.max(dev, Math.abs(g - y0)); min = Math.min(min, g); max = Math.max(max, g);
  }
  return { dev, min, max };
}

interface Site { x: number; z: number; yaw: number; padY: number; lowY: number }

/** Best spot for an entrance: dry, a flat step to stand on, ground rising behind it (a hillside to dig into). */
function findSite(def: IslandDef, spec: CaveSpec, si: number, mouth: Mouth, settlements: Settlement[], pois: Poi[], taken: { x: number; z: number }[]): Site | null {
  if (spec.summit) { const su = summitOf(def); if (su) return { x: su.x, z: su.z, yaw: su.yaw, padY: su.y + 0.04, lowY: su.y }; }
  if (spec.fixed && def.id === HUSHWATER_ID) { const f = waterfallOf(def); return { x: f.x, z: f.z, yaw: f.yaw, padY: f.padY + 0.04, lowY: f.padY }; }
  const pier = settlements[0]?.buildings.find(b => b.kind === 'dock');
  const avoid: { x: number; z: number; r: number }[] = [];
  for (const o of Object.values(ZONE_OFFSETS)) avoid.push({ x: def.x + o.dx, z: def.z + o.dz, r: o.r });
  for (const level of [0, 1, 2]) {
    let best: (Site & { score: number }) | null = null;
    for (let k = 0; k < 500; k++) {
      const a = spec.angle ? spec.angle[0] + hash(k, 900 + si, def.seed) * (spec.angle[1] - spec.angle[0]) : hash(k, 900 + si, def.seed) * TAU;
      const rel = spec.rel[0] + hash(k, 901 + si, def.seed) * (spec.rel[1] - spec.rel[0]);
      const sr = shoreRadius(def, a) * rel;
      const x = def.x + Math.cos(a) * sr, z = def.z + Math.sin(a) * sr;
      const g = groundY(x, z);
      if (g < 1.4 || g > def.peak * 0.7) continue;
      if (settlements.some(s => dist(s, { x, z }) < s.radius + 16)) continue;
      if (pier && dist(pier, { x, z }) < 34) continue;
      if (avoid.some(c => dist(c, { x, z }) < c.r + 14)) continue;
      if (pois.some(p => dist(p, { x, z }) < p.radius + 14)) continue;
      if (taken.some(t => dist(t, { x, z }) < 45)) continue;
      // Face roughly down the slope (out of the hill): sample 12 directions, take the one whose far side rises most.
      let bestYaw = 0, bestRise = -1e9;
      for (let d = 0; d < 12; d++) {
        const yaw = (d / 12) * TAU, ox = Math.sin(yaw), oz = Math.cos(yaw);
        const rise = groundY(x - ox * (mouth.depth + 3), z - oz * (mouth.depth + 3)) - g;
        if (rise > bestRise) { bestRise = rise; bestYaw = yaw; }
      }
      const ox = Math.sin(bestYaw), oz = Math.cos(bestYaw);
      const front = roughness(x + ox * 2.5, z + oz * 2.5, 2.4 + mouth.halfW * 0.4);
      // The recess footprint and the approach must be dry and fairly flat.
      let lo = 1e9, hi = -1e9;
      for (let w = -mouth.depth; w <= 4; w += 1.1) for (const u of [-mouth.halfW, 0, mouth.halfW]) {
        const px = x + u * Math.cos(bestYaw) + w * ox, pz = z - u * Math.sin(bestYaw) + w * oz, gg = groundY(px, pz);
        lo = Math.min(lo, gg); hi = Math.max(hi, gg);
      }
      const flat = hi - lo;
      const maxFlat = level === 0 ? 1.0 : level === 1 ? 1.8 : 3.0, minRise = level === 0 ? 1.2 : level === 1 ? 0.3 : -9;
      if (lo < 0.6 || flat > maxFlat || bestRise < minRise || front.min < 0.5) continue;
      const score = Math.min(bestRise, 4) - flat * 1.2 + hash(k, 903 + si, def.seed) * 0.2;
      if (!best || score > best.score) best = { x, z, yaw: bestYaw, padY: hi + 0.04, lowY: lo, score };
    }
    if (best) return best;
  }
  return null;
}

/** One cave's interior, entrance data, treasure and wildlife. */
const caveSeed = (def: IslandDef, si: number): number => def.seed * 131 + si * 17 + 5;

function buildCave(def: IslandDef, spec: CaveSpec, si: number, site: Site, slot: number, mouth: Mouth): { cave: CaveDef; parts: PoiPart[]; solids: { x: number; z: number; r: number }[] } {
  const id = `${def.id}.${spec.key}`;
  const seed = caveSeed(def, si);
  const tpl = TEMPLATES[spec.template]!;
  const origin = { x: SLOT_X0 + SLOT_DX * slot, z: SLOT_Z };
  // Half the caves of a template run the other way round (mirrored across the entrance axis), so no two look alike.
  const flip = !tpl.arena && (seed & 1) === 1 ? -1 : 1;
  // The tunnel behind the mouth is as wide as the mouth: the first two chambers open up to match it.
  const nodes = tpl.nodes.map((n, i) => ({ x: origin.x + n.u * flip, z: origin.z + n.v, r: i === 0 ? Math.max(n.r, Math.min(7, mouth.halfW * 0.95)) : i === 1 ? Math.max(n.r, Math.min(6.5, mouth.halfW * 0.8)) : n.r, ...(n.y ? { y: n.y } : {}) }));
  const f = entranceFrame(site.x, site.z, site.yaw);
  const enterP = f.at(0, -mouth.depth + 1.1), outP = f.at(0, 4.2 + mouth.halfW * 0.4);
  const ent = buildEntrance(site.x, site.z, site.yaw, mouth);
  for (const p of entrancePostSpots({ x: site.x, z: site.z, yaw: site.yaw, padY: site.padY, mouth })) ent.solids.push({ x: p.x, z: p.z, r: 0.16 });
  if (spec.summit) for (const k of summitColonnade(def)) ent.solids.push({ x: k.x, z: k.z, r: k.r * 0.95 });   // the columns along the way up (summit.ts)
  let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
  for (const n of nodes) { x0 = Math.min(x0, n.x - n.r - 4); x1 = Math.max(x1, n.x + n.r + 4); z0 = Math.min(z0, n.z - n.r - 4); z1 = Math.max(z1, n.z + n.r + 4); }
  const cave: CaveDef = {
    id, islandId: def.id, name: spec.name, blurb: spec.blurb, template: spec.template,
    x: site.x, z: site.z, yaw: site.yaw, enter: { x: enterP.x, z: enterP.z, r: 1.15 + mouth.halfW * 0.22 }, outside: outP, padY: site.padY,
    origin, spawn: along(nodes[0]!, nodes[1]!, 3.6), exit: { x: nodes[0]!.x, z: nodes[0]!.z, r: 1.1 },
    baseY: BASE_Y, nodes, edges: tpl.edges, zones: tpl.nodes.map(n => n.part), main: tpl.main, elevated: nodes.some(n => !!n.y), features: [], colliders: [], trail: [],
    pool: null, containers: [], creatures: [], snakes: [], mouth, parts: [], solids: ent.solids, decor: [], bounds: { x0, z0, x1, z1 }, seed, hidden: spec.hidden >= 0.55,
  };
  if (tpl.pool !== undefined) {
    const n = nodes[tpl.pool]!;
    cave.pool = { x: n.x + 0.4, z: n.z, r: n.r * 0.62, waterY: BASE_Y - 0.2 };
  }
  const nodeSpot = (ni: number, k: number, spread = 0.55): { x: number; z: number } => {
    const n = nodes[ni]!, a = hash(k, ni, seed) * TAU, rr = n.r * spread * (0.5 + 0.5 * hash(k, ni + 40, seed));
    return { x: n.x + Math.cos(a) * rr, z: n.z + Math.sin(a) * rr };
  };
  // A spot at the edge of a node (not in the pool, inside the open space): chests sit against the wall.
  const wallSpot = (ni: number, k: number): { x: number; z: number } => {
    const n = nodes[ni]!;
    for (let t = 0; t < 40; t++) {
      const a = hash(k * 7 + t, ni + 60, seed) * TAU, rr = n.r * (0.55 + 0.25 * hash(t, k, seed));
      const x = n.x + Math.cos(a) * rr, z = n.z + Math.sin(a) * rr;
      if (caveDepth(cave, x, z).d < 0.9) continue;
      if (cave.pool && Math.hypot(x - cave.pool.x, z - cave.pool.z) < cave.pool.r + 0.7) continue;
      if (t < 28 && laneDist(cave, x, z) < 2.7) continue;          // keep props off the way through (relaxed in the tightest nooks)
      return { x, z };
    }
    return { x: n.x, z: n.z - n.r * 0.3 };
  };
  const lootFor = (tier: Tier, k: number): { loot: CaveContainer['loot']; gold: number } => {
    if (tier === 'common') {
      const pick = [[{ item: 'scrap_iron', qty: 2 }], [{ item: 'ration', qty: 2 }], [{ item: 'sailcloth', qty: 2 }], [{ item: 'lantern_oil', qty: 1 }]][Math.floor(hash(k, 5, seed) * 4)]!;
      return { loot: pick, gold: 18 + Math.floor(hash(k, 6, seed) * 30) };
    }
    const rare = [{ item: 'gold_idol', qty: 1 }], steel = [{ item: 'tempered_steel', qty: 2 }, { item: 'obsidian_shard', qty: 1 }];
    return { loot: hash(k, 7, seed) > 0.5 ? rare : steel, gold: 90 + Math.floor(hash(k, 8, seed) * 80) };
  };
  const tiers = spec.treasure ?? [null, null];
  tiers.forEach((tier, i) => {
    if (!tier) return;
    const ni = i === 0 ? tpl.treasure[0]! : tpl.treasure[1]!;
    const p = wallSpot(ni, i + 1);
    const { loot: baseLoot, gold } = lootFor(tier, i + si);
    const sword = tier === 'rich' ? CAVE_WEAPON_CHESTS[id.split('.')[1] ?? ''] : undefined;
    const loot = sword ? [{ item: sword, qty: 1 }, ...baseLoot] : baseLoot;
    cave.containers.push({
      id: `cavec_${id}_${i}`, kind: tier === 'rich' ? 'chest' : i % 2 ? 'barrel' : 'crate', zone: id, x: p.x, z: p.z,
      label: tier === 'rich' ? 'Weathered treasure chest' : 'Old wooden crate', loot, gold, cave: id, tier,
    });
  });
  if (spec.sword) {
    // Tucked into the deepest nook, on a flat slab marked by a ring of stacked stones and a dropped lantern.
    const n = nodes[tpl.treasure[1]!]!;
    const p = { x: n.x - 0.4, z: n.z + n.r * 0.35 };
    cave.containers.push({ id: SWORD_CONTAINER_ID, kind: 'wreckage', zone: id, x: p.x, z: p.z, label: 'A rusted blade wedged between the stones', loot: [{ item: 'old_rusty_sword', qty: 1 }], cave: id, tier: 'sword' });
    cave.decor.push({ kind: 'bones', x: p.x + 1.2, z: p.z + 0.5, yaw: 0.7 }, { kind: 'lantern', x: p.x - 1.1, z: p.z - 0.2, yaw: 0 }, { kind: 'skull', x: p.x + 0.4, z: p.z - 1.3, yaw: 1.2 });
  }
  // Wildlife, placed at the nodes the template reserves for it; snakes guard the treasure nodes.
  let ci = 0;
  for (const c of spec.creatures) {
    for (let i = 0; i < c.n; i++) {
      const wildNodes = tpl.wild, ni = c.kind === 'snake' ? tpl.treasure[Math.min(i, 1)]! : wildNodes[(i + ci) % wildNodes.length]!;
      const p = c.kind === 'snake' ? wallSpot(ni, 30 + i) : nodeSpot(ni, 50 + ci);
      const bounded = caveConstrain(cave, p.x, p.z, 0.9);
      if (c.kind === 'snake') cave.snakes.push({ id: `${id}.snake${i}`, x: bounded.x, z: bounded.z });
      else cave.creatures.push({ id: `${id}.${c.kind}${i}`, cave: id, kind: c.kind, x: bounded.x, z: bounded.z, r: c.kind === 'bat' ? nodes[ni]!.r * 0.7 : 1.6, phase: hash(ci, i, seed) });
      ci++;
    }
  }
  // Dressing: a lantern beside the way in, old crates and bones in the chambers, glow moss in the damp ones.
  {
    const n0 = nodes[0]!, n1 = nodes[1]!, l = Math.hypot(n1.x - n0.x, n1.z - n0.z) || 1, px = -(n1.z - n0.z) / l, pz = (n1.x - n0.x) / l, off = Math.max(2, Math.min(3.4, n1.r - 1.3));
    cave.decor.push({ kind: 'lantern', x: n1.x + px * off, z: n1.z + pz * off, yaw: 0 });
  }
  tpl.wild.forEach((ni, i) => {
    const p = wallSpot(ni, 80 + i);
    cave.decor.push({ kind: i % 3 === 0 ? 'bones' : i % 3 === 1 ? 'moss' : 'barrel', x: p.x, z: p.z, yaw: hash(i, 3, seed) * TAU });
  });
  if (tpl.arena !== undefined) {
    // The deep cave: lanterns hung along the way in, then a ring of them round the arena, which is kept clear of creatures and clutter.
    const ar = nodes[tpl.arena]!; cave.arena = { x: ar.x, z: ar.z, r: ar.r, style: tpl.arenaStyle ?? 'throne' };
    const altar = cave.arena.style === 'altar';
    for (const ni of tpl.main) { const nd = nodes[ni]!; if (ni >= 3 && ni < tpl.arena - 1 && nd.r >= 5.5) cave.decor.push({ kind: 'lantern', x: nd.x + nd.r * 0.45, z: nd.z, yaw: 0 }); }
    if (!altar) for (let k = 0; k < 8; k++) { const a = (k / 8) * TAU + 0.2; cave.decor.push({ kind: 'lantern', x: ar.x + Math.cos(a) * ar.r * 0.86, z: ar.z + Math.sin(a) * ar.r * 0.86, yaw: a }); }
    for (let k = 0; k < 6; k++) { const a = hash(k, 91, seed) * TAU, rr = ar.r * (0.55 + 0.3 * hash(k, 92, seed)); cave.decor.push({ kind: k % 2 ? 'skull' : 'bones', x: ar.x + Math.cos(a) * rr, z: ar.z + Math.sin(a) * rr, yaw: hash(k, 93, seed) * TAU }); }
  }
  if (cave.pool) cave.decor.push({ kind: 'moss', x: cave.pool.x + cave.pool.r + 0.8, z: cave.pool.z, yaw: 0 });
  // Solid features and the guiding landmarks: planned from the same seed the client draws them from (cave-features.ts).
  const fns: CaveFns = { depth: (x, z) => caveDepth(cave, x, z), floorY: (x, z) => caveFloorY(cave, x, z), roofY: (x, z) => caveRoofY(cave, x, z) };
  const plan = planCaveFeatures(cave, fns);
  cave.features = plan.features; cave.trail = plan.trail;
  const cols: CaveCollider[] = [...plan.colliders];
  if (cave.arena) cols.push(...arenaColliders(arenaCanon(cave, fns)));
  for (const k of cave.containers) cols.push({ x: k.x, z: k.z, r: k.tier === 'sword' ? 0.35 : 0.45 });
  for (const d of cave.decor) {
    if (d.kind === 'crate' || d.kind === 'barrel') cols.push({ x: d.x, z: d.z, r: 0.45 });
    else if (d.kind === 'lantern' && laneDist(cave, d.x, d.z) > 1.9 && !(cave.arena && Math.hypot(d.x - cave.arena.x, d.z - cave.arena.z) < cave.arena.r * 0.7)) cols.push({ x: d.x, z: d.z, r: 0.18 });
  }
  cave.colliders = cols;
  return { cave, parts: [], solids: ent.solids };
}

/** Place every cave of one island on its generated ground (settlements and POIs are read, never changed). */
function placeCaves(def: IslandDef, settlements: Settlement[], pois: Poi[]): CaveDef[] {
  const specs = SPECS[def.id] ?? [];
  const caves: CaveDef[] = [];
  const taken: { x: number; z: number }[] = [];
  specs.forEach((spec, si) => {
    const slot = SLOTS.indexOf(`${def.id}.${spec.key}`);
    // The site is searched with the original (smaller) mouth so every cave keeps its place; the roomy mouth is built on that site.
    const probe = mouthFor(caveSeed(def, si), spec.hidden, slot, !!spec.fixed, false, !!spec.summit, spec.key === 'moonfang_den');
    const site = findSite(def, spec, si, probe, settlements, pois, taken);
    if (!site) return;
    taken.push(site);
    const mouth = mouthFor(caveSeed(def, si), spec.hidden, slot, !!spec.fixed, true, !!spec.summit, spec.key === 'moonfang_den');
    caves.push(buildCave(def, spec, si, site, slot, mouth).cave);
  });
  return caves;
}

const memo = new Map<string, CaveDef[]>();
export function cavesOf(islandId: string): CaveDef[] {
  let hit = memo.get(islandId);
  if (!hit) {
    const d = ISLANDS.find(i => i.id === islandId);
    if (!d) return [];
    const lay = islandLayout(d);
    hit = placeCaves(d, lay.settlements, lay.pois);
    memo.set(islandId, hit);
  }
  return hit;
}

// ───────── Lookups ─────────

export function allCaves(): CaveDef[] { return ISLANDS.flatMap(d => cavesOf(d.id)); }
export function caveById(id: string): CaveDef | undefined { return allCaves().find(c => c.id === id); }
export const allCaveContainers = (): CaveContainer[] => allCaves().flatMap(c => c.containers);

// ───────── Wildlife: where each creature is at time t ─────────

export interface CreaturePose { x: number; z: number; /** Height above the cave floor (bats fly). */ lift: number; heading: number; moving: boolean }
export function creaturePose(c: CaveCreature, t: number): CreaturePose {
  const w = t * (c.kind === 'bat' ? 0.55 : 0.4) + c.phase * TAU;
  switch (c.kind) {
    case 'bat': {
      const r = c.r * (0.55 + 0.35 * Math.sin(w * 0.7 + c.phase * 5));
      return { x: c.x + Math.cos(w) * r, z: c.z + Math.sin(w) * r, lift: 1.9 + 0.5 * Math.sin(w * 2.3), heading: Math.atan2(Math.cos(w), -Math.sin(w)), moving: true };
    }
    case 'crab': {
      // Sideways shuffles: pause, scuttle, pause.
      const k = Math.sin(w * 1.7) > 0.25;
      const x = c.x + Math.cos(w * 0.8) * c.r * 0.7, z = c.z + Math.sin(w * 0.6) * c.r * 0.5;
      return { x, z, lift: 0, heading: Math.sin(w * 0.8) > 0 ? 0.4 : 2.7, moving: k };
    }
  }
}

/** Snake homes of every cave (the server spawns the combat `snake` archetype here). */
export const caveSnakes = (): { id: string; cave: string; x: number; z: number }[] => allCaves().flatMap(c => c.snakes.map(s => ({ ...s, cave: c.id })));

/** Which cave interior contains this world point (interiors lie in their own strip of the sea, so position alone says it). */
export function caveAt(x: number, z: number): CaveDef | null {
  if (z > SLOT_Z + INTERIOR_REACH || z < SLOT_Z - 16) return null;
  for (const c of allCaves()) if (x >= c.bounds.x0 && x <= c.bounds.x1 && z >= c.bounds.z0 && z <= c.bounds.z1) return c;
  return null;
}
/** Height of the surface a walker stands on: the cave floor inside an interior, else the island ground. */
export function walkY(x: number, z: number): number {
  const c = caveAt(x, z);
  return c ? caveFloorY(c, x, z) : groundY(x, z);
}

/** Any registry sanity problems (the tests run this): empty = valid. */
export function validateCaves(): string[] {
  const e: string[] = [];
  const seen = new Set<string>();
  for (const isl of ISLANDS) {
    const cs = cavesOf(isl.id);
    if (cs.length < 1) e.push(`${isl.id}: no cave`);
    for (const c of cs) {
      if (seen.has(c.id)) e.push(`${c.id}: duplicate`);
      seen.add(c.id);
      if (caveDepth(c, c.spawn.x, c.spawn.z).d < 0.9) e.push(`${c.id}: spawn is in rock`);
      for (const k of c.containers) if (caveDepth(c, k.x, k.z).d < 0.7) e.push(`${k.id}: container in rock`);
      for (const k of c.creatures) if (caveDepth(c, k.x, k.z).d < 0.5) e.push(`${k.id}: creature in rock`);
      if (c.bounds.x0 < -1160 || c.bounds.x1 > 1160 || c.bounds.z0 < -1160) e.push(`${c.id}: interior outside the world`);
    }
  }
  return e;
}

// ───────── Walking: the one step the server runs for a walker (also used by tests) ─────────

/** Push a walker of `radius` out of the interior's solid features (circles), keeping it inside the open space. Slides along them. */
export function caveWalkerPush(c: CaveDef, x: number, z: number, radius = 0.5): { x: number; z: number; hit: boolean } {
  let hit = false;
  for (let pass = 0; pass < 8; pass++) {
    const q = caveConstrain(c, x, z, radius);
    x = q.x; z = q.z; hit = hit || q.hit;
    let pushed = false;
    for (const o of c.colliders) {
      const dx = x - o.x, dz = z - o.z, r = o.r + radius;
      if (Math.abs(dx) >= r || Math.abs(dz) >= r) continue;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      const d = Math.sqrt(d2), ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
      x = o.x + ux * r; z = o.z + uz * r; pushed = true; hit = true;
    }
    if (!pushed) break;
  }
  if (hit) { const q = caveConstrain(c, x, z, radius); x = q.x; z = q.z; }
  return { x, z, hit };
}

/** The solid rock and posts of an entrance on the island (the recess walls, the face's rocks): slide a walker out of them. */
function pushOutOfEntrances(x: number, z: number, radius: number): { x: number; z: number; hit: boolean } {
  let hit = false;
  for (const def of ISLANDS) {
    if (Math.abs(x - def.x) > def.radius * 1.3 || Math.abs(z - def.z) > def.radius * 1.3) continue;
    for (const c of cavesOf(def.id)) {
      const reach = c.mouth.depth + c.mouth.halfW + 14;
      if (Math.abs(x - c.x) > reach || Math.abs(z - c.z) > reach) continue;
      for (let pass = 0; pass < 2; pass++) for (const o of c.solids) {
        const dx = x - o.x, dz = z - o.z, r = o.r + radius, d = Math.hypot(dx, dz);
        if (d < r) { const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0; x = o.x + ux * r; z = o.z + uz * r; hit = true; }
      }
    }
  }
  return { x, z, hit };
}

/**
 * Everything solid about caves for a walker, without any crossing: inside an interior the walls and every solid feature hold you,
 * on the island the entrance rock does. The server runs it inside `stepCaveWalker`; the client's prediction runs it as is, so
 * the two agree to the centimetre.
 */
export function cavePush(x: number, z: number, radius = 0.5): { x: number; z: number } {
  const inCave = caveAt(x, z);
  if (inCave) { const q = caveWalkerPush(inCave, x, z, radius); return { x: q.x, z: q.z }; }
  const q = pushOutOfEntrances(x, z, radius);
  return { x: q.x, z: q.z };
}

export interface CaveStep { x: number; z: number; /** The walker crossed between island and interior this step. */ moved: boolean; inside: boolean; cave: string }
/**
 * Apply cave rules to a walker's position: inside an interior, stay in the open space, slide round its solid features and leave by
 * the mouth; on the island, the entrance rock is solid and the end of the recess leads in. Idempotent when nothing applies.
 */
export function stepCaveWalker(x: number, z: number, radius = 0.5): CaveStep {
  const inCave = caveAt(x, z);
  if (inCave) {
    const q = caveWalkerPush(inCave, x, z, radius);
    if (dist(q, inCave.exit) < inCave.exit.r) return { x: inCave.outside.x, z: inCave.outside.z, moved: true, inside: false, cave: inCave.id };
    return { x: q.x, z: q.z, moved: false, inside: true, cave: inCave.id };
  }
  const q = pushOutOfEntrances(x, z, radius);
  x = q.x; z = q.z;
  for (const def of ISLANDS) {
    if (Math.abs(x - def.x) > def.radius * 1.3 || Math.abs(z - def.z) > def.radius * 1.3) continue;
    for (const c of cavesOf(def.id)) {
      const reach = c.mouth.depth + c.mouth.halfW + 14;
      if (Math.abs(x - c.x) > reach || Math.abs(z - c.z) > reach) continue;
      if (dist({ x, z }, c.enter) < c.enter.r) return { x: c.spawn.x, z: c.spawn.z, moved: true, inside: true, cave: c.id };
    }
  }
  return { x, z, moved: false, inside: false, cave: '' };
}
