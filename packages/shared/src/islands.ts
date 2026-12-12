// AHOY islands, seabed and sea life. Pure and deterministic: the server uses it for collision, shore and dive rules,
// the client uses the SAME functions to build the island meshes, the seabed and the creatures, so what you see is what the
// rules judge. Coordinates are world metres (X/Z), heights are relative to the sea surface (0): land is positive,
// the seabed is negative.

import { HUSHWATER_DOME, HUSHWATER_ID, hushwaterShape } from './hushwater.js';

// ───────── Islands ─────────

export interface IslandDef {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Mean shoreline radius (m). The real shoreline wobbles ±22% with the angle. */
  radius: number;
  /** Height of the island's dome above the sea (m); rolling hills (landHills) rise up to ~20 % higher. */
  peak: number;
  /** Seeds the shape, the dunes and the palm positions. */
  seed: number;
  blurb: string;
}

export const ISLANDS: readonly IslandDef[] = [
  { id: 'saltborn_cay', name: 'Saltborn Cay', x: -360, z: -190, radius: 260, peak: 30, seed: 11, blurb: 'A crescent of white sand and scrub. The Saltborn forage here between voyages.' },
  { id: 'sleepers_isle', name: 'Sleeper\'s Isle', x: -530, z: 510, radius: 230, peak: 80, seed: 23, blurb: 'Its shallows hide the graves of the earlier bearers. The water is unnaturally still.' },
  { id: 'lone_palm', name: 'Lone Palm', x: 590, z: 400, radius: 180, peak: 22, seed: 37, blurb: 'A small island with one tall palm and a coral shelf teeming with fish.' },
  { id: 'rumour_rock', name: 'Rumour Rock', x: 100, z: 760, radius: 210, peak: 50, seed: 41, blurb: 'A steep rock the Gullet swears whispers. From its summit the key can be heard.' },
  { id: 'crescent_bay', name: 'Crescent Bay', x: 620, z: -260, radius: 240, peak: 24, seed: 59, blurb: 'A sheltered bay with a reef full of turtles and rays.' },
];

/**
 * How much bigger every island is than in the first release (the shoreline shape is unchanged, only scaled). The village,
 * pier and hamlets keep their original distance from the beach; the extra interior is the new exploration ground
 * (island-pois.ts). 1.4 in the first expansion (Update 02), 2.0 since the landscape overhaul (Update 04): islands were
 * also moved apart (≤ 110 m) so every pair keeps a 150 m channel between their shores.
 */
export const ISLAND_SCALE = 2.0;
/** A relative-to-shoreline position that sat at `rel` on the original island, expressed on the enlarged one at the same distance (m) from the beach. */
export const keepShoreDistance = (rel: number): number => 1 - (1 - rel) / ISLAND_SCALE;
export function islandById(id: string): IslandDef | undefined { return ISLANDS.find(i => i.id === id); }

/** Height above this counts as dry land you can stand on. */
export const LAND_MIN = 0.3;

const smooth = (a: number, b: number, v: number): number => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

export function hash(x: number, z: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth value noise in [0, 1). */
export function noise2(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed), c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** The shoreline radius of an island in the direction of `angle` (radians). */
export function shoreRadius(def: IslandDef, angle: number): number {
  const c = Math.cos(angle), s = Math.sin(angle);
  // The broad shape (±22 %), plus coves and headlands a few dozen metres across (±4 %) so the coast is never a smooth oval.
  return def.radius * (1 + 0.44 * (noise2(c * 2.2 + 5, s * 2.2 + 5, def.seed) - 0.5) + 0.08 * (noise2(c * 7.5 + 17, s * 7.5 + 17, def.seed + 5) - 0.5));
}

/** Distance from the island centre as a fraction of its shoreline: <1 land, 1 the waterline, >1 sea. */
export function islandRel(def: IslandDef, x: number, z: number): number {
  const dx = x - def.x, dz = z - def.z;
  return Math.hypot(dx, dz) / shoreRadius(def, Math.atan2(dz, dx));
}

/**
 * Shoreline / water-contact model shared by the server (walk vs swim), the client (feet, wave damping) and the ocean
 * shader (via the baked grid in client waves.ts). One place for every threshold so the picture and the rules agree.
 */
export const SHORE = {
  /** Width of the continuous beach slope below the waterline, in shorelines (r - 1). ~10 m on a 100 m island. */
  beachRamp: 0.1,
  /** Waves are full height only in water at least this deep (m); shoaling damps them smoothly to zero at the waterline,
   *  so crests never wash over walkable beach (the sea surface at the shore stays at the still-water level). */
  waveFullDepth: 6,
  /** A swimmer starts WALKING (wading, feet on the seabed) once the water is shallower than this (m)... */
  wadeEnter: 0.8,
  /** ...and goes back to SWIMMING only when it is deeper than this: the gap is hysteresis against flicker. */
  wadeExit: 1.0,
} as const;

/** The seabed shelf and beach ramp keep the width (m) they had at ISLAND_SCALE 1.4, as a fraction of today's radius. */
const SEA_SCALE = 1.4 / 2.0;

/** Open-sea depth (m) away from every island. */
export const OPEN_DEPTH = 34;

/** Land detail fades to nothing between these two shoreline fractions, so the waterline, beach slope and wade rules are untouched. */
const LAND_DETAIL_FADE = [0.82, 0.96] as const;

/**
 * Small natural unevenness on top of the island's smooth dome (m, positive = higher): rolling ground, low ridges, rocky
 * mounds and shallow dips. Gentle on purpose (steepest slope about 0.25): walkers, NPCs and the camera need no special
 * handling, only the colouring and the rock scatter notice it. Pure and deterministic, so the server's collision and
 * the client's mesh agree. Zero beyond LAND_DETAIL_FADE[1].
 */
export function landDetail(def: IslandDef, x: number, z: number, r: number): number {
  const w = 1 - smooth(LAND_DETAIL_FADE[0], LAND_DETAIL_FADE[1], r);
  if (w <= 0) return 0;
  const s = def.seed;
  // Some stretches of the island are calm, some are rough.
  const wild = 0.45 + 0.9 * noise2(x / 85, z / 85, s + 111);
  let h = (noise2(x / 19, z / 19, s + 101) - 0.5) * 1.0 + (noise2(x / 8.5, z / 8.5, s + 102) - 0.5) * 0.36;
  // Low ridges (ridged noise: the crest line of a noise field), only where the ground is 'wild'.
  const ridge = 1 - Math.abs(2 * noise2(x / 38, z / 38, s + 103) - 1);
  h += Math.pow(ridge, 3) * 0.95 * smooth(0.5, 1.0, wild);
  h *= wild;
  // Mounds and dips: one candidate per 40 m cell, Gaussian, so they never pile up.
  const cx = Math.floor(x / 40), cz = Math.floor(z / 40);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const ix = cx + i, iz = cz + j, roll = hash(ix, iz, s + 120);
    if (roll > 0.5) continue;
    const mx = (ix + 0.15 + 0.7 * hash(ix, iz, s + 121)) * 40, mz = (iz + 0.15 + 0.7 * hash(ix, iz, s + 122)) * 40;
    const sig = 3.8 + 3.4 * hash(ix, iz, s + 123);
    const d2 = ((x - mx) ** 2 + (z - mz) ** 2) / (2 * sig * sig);
    if (d2 > 6) continue;
    // About a third of the features are dips (hollows that hold mud), the rest mounds up to ~1.9 m.
    const amp = roll < 0.16 ? -(0.35 + 0.35 * hash(ix, iz, s + 124)) : 0.7 + 1.2 * hash(ix, iz, s + 124);
    h += amp * Math.exp(-d2);
  }
  return h * w;
}

/** Rolling hills fade out between these shoreline fractions: the beach and the shallows keep their gentle slope. */
const HILLS_FADE = [0.62, 0.9] as const;

/**
 * Landscape-scale relief on top of the dome (m): broad rolling hills and the valleys between them, a long ridge on
 * some islands, a wide lowland meadow on others. Scales with the island's height (relief ≈ 0.2 × peak), gentle enough
 * to walk anywhere (steepest ~0.3), and zero from HILLS_FADE[1] outward so the coast is untouched. Pure and
 * deterministic, like landDetail.
 */
export function landHills(def: IslandDef, x: number, z: number, r: number): number {
  const w = 1 - smooth(HILLS_FADE[0], HILLS_FADE[1], r);
  if (w <= 0) return 0;
  const s = def.seed, relief = Math.min(def.peak * 0.2, def.radius * 0.025);
  // Two octaves of rolling ground: crests 80–120 m apart, and smaller swells on their flanks.
  let h = (noise2(x / 70, z / 70, s + 141) - 0.5) * 1.5 + (noise2(x / 33, z / 33, s + 142) - 0.5) * 0.4;
  // A long ridge line across part of the island (ridged noise with a rounded crest, so it is a hill, not a blade).
  const n = 2 * noise2(x / 120 + 3, z / 120 - 7, s + 143) - 1;
  const ridge = 1 - Math.sqrt(n * n + 0.04);
  h += Math.pow(Math.max(0, ridge), 3) * 0.8;
  // Lowland basins: wide, flat meadows where the noise is low (pressed down and flattened, never below the beach).
  const basin = smooth(0.42, 0.22, noise2(x / 150, z / 150, s + 144));
  h = h * (1 - 0.6 * basin) - basin * 0.3;
  return h * relief * w;
}

function groundNear(def: IslandDef, x: number, z: number): number {
  const r = islandRel(def, x, z);
  if (r < 1) {
    const dunes = 0.85 + 0.3 * noise2(x / 24, z / 24, def.seed + 7);
    // Hushwater is a low plain with mountains standing on it (hushwater.ts), not one big dome.
    const dome = def.id === HUSHWATER_ID ? HUSHWATER_DOME : def.peak;
    const base = dome * Math.pow(1 - r * r, 1.25) * dunes + (r < HILLS_FADE[1] ? landHills(def, x, z, r) : 0);
    const low = r < LAND_DETAIL_FADE[1] ? base + landDetail(def, x, z, r) : base;
    return def.id === HUSHWATER_ID ? hushwaterShape(def, x, z, r, low) : low;
  }
  // Seabed: a shallow shelf (reef) near the shore that drops away into open water. The first SHORE.beachRamp
  // shorelines are a continuous beach slope from the waterline (0) down to the shelf, so there is no ledge at the
  // waterline: wading in, the ground sinks away gradually instead of stepping 1.2 m down.
  // Both are sized to the island as it was before the landscape overhaul (SEA_SCALE): growing the land did not widen
  // the reefs, so the open sea, the shark water and the sea life keep their size in metres.
  const shelf = smooth(0, 1, (r - 1) / (1.8 * SEA_SCALE));
  const ramp = smooth(0, 1, (r - 1) / (SHORE.beachRamp * SEA_SCALE));
  const ripple = (noise2(x / 14, z / 14, def.seed + 3) - 0.5) * 1.2 * shelf;
  return -(1.2 * ramp + (OPEN_DEPTH - 1.2) * shelf) + ripple;
}

/** Height of the ground at (x, z) relative to the sea surface: positive = land, negative = seabed. */
export function groundY(x: number, z: number): number {
  let best = -(OPEN_DEPTH + 6 * (noise2(x / 70, z / 70, 99) - 0.5));
  for (const def of ISLANDS) {
    if (Math.abs(x - def.x) > def.radius * 4 || Math.abs(z - def.z) > def.radius * 4) continue;
    const g = groundNear(def, x, z);
    if (g > best) best = g;
  }
  return best;
}

/** Wave amplitude factor 0..1 for water of the given depth (m): 0 on land / at the waterline, 1 in open water. */
export function shoalFactor(depth: number): number { return smooth(0, SHORE.waveFullDepth, depth); }

/**
 * Walking or swimming for a body at (x, z)? Dry land is always walking; open water always swimming; between
 * wadeEnter and wadeExit the previous answer is kept (hysteresis), so a wave-sized change never toggles the state.
 */
export function walksAt(x: number, z: number, wasWalking: boolean): boolean {
  const depth = seabedDepth(x, z);
  if (depth < SHORE.wadeEnter) return true;
  return wasWalking && depth <= SHORE.wadeExit;
}

/** Depth of the seabed below the surface at (x, z), 0 on land. */
export function seabedDepth(x: number, z: number): number { return Math.max(0, -groundY(x, z)); }

/** The island whose dry land (above LAND_MIN) contains the point, if any. */
export function landAt(x: number, z: number): IslandDef | null {
  for (const def of ISLANDS) {
    if (islandRel(def, x, z) < 1 && groundY(x, z) > LAND_MIN) return def;
  }
  return null;
}

/** The island whose shore ring (land plus shallows out to `rel` shorelines) contains the point, if any. */
export function islandNear(x: number, z: number, rel = 2): IslandDef | null {
  let best: IslandDef | null = null, bestR = Infinity;
  for (const def of ISLANDS) {
    const r = islandRel(def, x, z);
    if (r < rel && r < bestR) { bestR = r; best = def; }
  }
  return best;
}

/** Ships cannot sail onto an island: the shoreline plus this margin (m) plus half the hull is solid. */
export const SHORE_MARGIN = 10;

/**
 * Push a ship of the given half-length off every island. Returns the corrected position and the depth of the
 * deepest overlap (m, 0 = clear). The push is straight away from the island centre.
 */
export function pushOffIslands(x: number, z: number, halfLength: number): { x: number; z: number; overlap: number } {
  let overlap = 0;
  for (const def of ISLANDS) {
    const dx = x - def.x, dz = z - def.z, d = Math.hypot(dx, dz);
    if (d > def.radius * 1.6 + halfLength + SHORE_MARGIN) continue;
    const limit = shoreRadius(def, Math.atan2(dz, dx)) + SHORE_MARGIN + halfLength * 0.6;
    if (d < limit) {
      const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
      overlap = Math.max(overlap, limit - d);
      x = def.x + ux * limit; z = def.z + uz * limit;
    }
  }
  return { x, z, overlap };
}

/** True if a point is clear of every island (with `margin` metres to spare): used to place wrecks, merchants and NPCs. */
export function clearOfIslands(x: number, z: number, margin = 60): boolean {
  for (const def of ISLANDS) {
    const dx = x - def.x, dz = z - def.z;
    if (Math.hypot(dx, dz) < shoreRadius(def, Math.atan2(dz, dx)) + SHORE_MARGIN + margin) return false;
  }
  return true;
}

/** Deterministic palm positions on an island (world coordinates), on dry land away from the waterline and the summit. */
export function palmSpots(def: IslandDef, count = 14): { x: number; z: number; h: number }[] {
  const out: { x: number; z: number; h: number }[] = [];
  for (let i = 0; i < count * 6 && out.length < count; i++) {
    const a = hash(i, 1, def.seed) * Math.PI * 2, r = 0.25 + 0.6 * hash(i, 2, def.seed);
    const sr = shoreRadius(def, a);
    const x = def.x + Math.cos(a) * sr * r, z = def.z + Math.sin(a) * sr * r;
    const g = groundY(x, z);
    if (g < 0.8 || g > def.peak * 0.6) continue;
    out.push({ x, z, h: 5 + hash(i, 3, def.seed) * 4 });
  }
  return out;
}

// ───────── Diving ─────────

export const DIVE = {
  /** Seconds of air in one breath. */
  maxBreath: 40,
  /** Air regained per second at the surface. */
  regenPerSec: 10,
  /** Metres per second down / up. */
  descendRate: 2.6,
  ascendRate: 3.6,
  /** Divers hover this far above the seabed (m) and never go shallower than the surface + this. */
  hoverAboveBed: 1.4,
  /** Hit points lost per second after the air runs out (the diver is also forced up). */
  drownDps: 6,
  /** A diver can see and be credited with creatures within this range (m). */
  observeRange: 14,
  /** Seabed treasure can be taken from this close (m). */
  chestRange: 6,
  /** You cannot dive in water shallower than this (m). */
  minWater: 2.5,
} as const;

/** A treasure chest on the seabed (taken by diving close to it). */
export interface SeabedChest { id: string; x: number; z: number; label: string; gold: number }
export const SEABED_CHESTS: readonly SeabedChest[] = [
  { id: 'first_bearer', x: -304, z: 327, label: 'The first bearer\'s keepsake', gold: 150 },
  { id: 'lone_palm_pearl', x: 590, z: 169, label: 'A pearl as big as a fist', gold: 120 },
  { id: 'bay_cache', x: 320, z: -260, label: 'A smuggler\'s sunken cache', gold: 140 },
];

// ───────── Sea life ─────────

export type SpeciesId = 'reef_fish' | 'angelfish' | 'jellyfish' | 'turtle' | 'manta_ray' | 'octopus' | 'dolphin' | 'reef_shark';

export interface Species {
  id: SpeciesId;
  name: string;
  /** What it is, shown in the wildlife log. */
  blurb: string;
  /** Typical colour (hex), for the client. */
  color: string;
  /** Where it lives: reef = the shallow shelf, shelf = mid depths near islands, open = deep open water. */
  habitat: 'reef' | 'shelf' | 'open';
  /** Rarity weight within its habitat (higher = more common). */
  weight: number;
}

export const SPECIES: Record<SpeciesId, Species> = {
  reef_fish: { id: 'reef_fish', name: 'Reef Fish', color: '#ffb347', habitat: 'reef', weight: 10, blurb: 'Bright schools that dart through the coral shallows.' },
  angelfish: { id: 'angelfish', name: 'Angelfish', color: '#4aa3ff', habitat: 'reef', weight: 6, blurb: 'Blue-striped and bold. They circle divers out of curiosity.' },
  jellyfish: { id: 'jellyfish', name: 'Moon Jellyfish', color: '#d9a8ff', habitat: 'shelf', weight: 5, blurb: 'Pulsing, glowing and slow. Best admired from a distance.' },
  turtle: { id: 'turtle', name: 'Green Turtle', color: '#5fae6f', habitat: 'reef', weight: 3, blurb: 'Ancient and unhurried. They graze the seagrass beds.' },
  manta_ray: { id: 'manta_ray', name: 'Manta Ray', color: '#4b5563', habitat: 'shelf', weight: 3, blurb: 'Wide as a longboat, gliding like a slow dark bird.' },
  octopus: { id: 'octopus', name: 'Reef Octopus', color: '#e0664a', habitat: 'reef', weight: 2, blurb: 'A master of disguise. Look for eyes among the rocks.' },
  dolphin: { id: 'dolphin', name: 'Dolphin', color: '#9fb4c7', habitat: 'open', weight: 4, blurb: 'Fast and curious, riding the bow waves of passing ships.' },
  reef_shark: { id: 'reef_shark', name: 'Reef Shark', color: '#7a8794', habitat: 'open', weight: 3, blurb: 'Sleek, patient and shy of divers, usually.' },
};
export const SPECIES_IDS = Object.keys(SPECIES) as SpeciesId[];

export interface Creature {
  /** Stable id: cell + slot. */
  id: string;
  species: SpeciesId;
  x: number;
  /** Depth below the surface (m, positive = down). */
  depth: number;
  z: number;
  /** Heading (radians, forward = (sin h, cos h)). */
  heading: number;
}

const CELL = 36;

function habitatAt(x: number, z: number): 'reef' | 'shelf' | 'open' {
  const d = seabedDepth(x, z);
  if (d < 9) return 'reef';
  if (d < 22) return 'shelf';
  return 'open';
}

function pickSpecies(habitat: 'reef' | 'shelf' | 'open', r: number): SpeciesId {
  // Reefs also host shelf creatures now and then; open water hosts everything rarely.
  const pool = SPECIES_IDS.filter(s => SPECIES[s].habitat === habitat || (habitat === 'reef' && SPECIES[s].habitat === 'shelf' && SPECIES[s].weight < 4));
  const list = pool.length ? pool : SPECIES_IDS;
  const total = list.reduce((a, s) => a + SPECIES[s].weight, 0);
  let v = r * total;
  for (const s of list) { if (v < SPECIES[s].weight) return s; v -= SPECIES[s].weight; }
  return list[list.length - 1];
}

/** Where a creature is at time `t` (seconds): each wanders in a lazy loop around its home point. */
function placeCreature(cx: number, cz: number, slot: number, t: number): Creature | null {
  const seed = 1000 + slot;
  const hx = (cx + hash(cx, cz, seed + 1)) * CELL, hz = (cz + hash(cx, cz, seed + 2)) * CELL;
  const habitat = habitatAt(hx, hz);
  const species = pickSpecies(habitat, hash(cx, cz, seed + 3));
  const radius = 5 + hash(cx, cz, seed + 4) * 12;
  const speed = (0.08 + hash(cx, cz, seed + 5) * 0.16) * (species === 'dolphin' || species === 'reef_shark' ? 1.8 : 1);
  const phase = hash(cx, cz, seed + 6) * Math.PI * 2;
  const a = phase + t * speed;
  const x = hx + Math.cos(a) * radius, z = hz + Math.sin(a * 0.8) * radius * 0.7;
  const bed = seabedDepth(x, z);
  if (bed < DIVE.minWater) return null; // creatures stay in water, never on land
  let depth: number;
  switch (species) {
    case 'turtle': case 'octopus': depth = Math.max(0.5, bed - 0.9 - hash(cx, cz, seed + 7) * 1.5); break;
    case 'manta_ray': depth = Math.max(1, bed - 2.5 - hash(cx, cz, seed + 7) * 2); break;
    case 'dolphin': depth = 1.5 + hash(cx, cz, seed + 7) * 3; break;
    case 'jellyfish': depth = Math.min(bed - 1, 3 + hash(cx, cz, seed + 7) * 8); break;
    case 'reef_shark': depth = Math.max(1.5, Math.min(bed - 2, 6 + hash(cx, cz, seed + 7) * 10)); break;
    default: depth = Math.max(0.8, bed - 1.5 - hash(cx, cz, seed + 7) * 3);
  }
  // Heading follows the direction of travel.
  const vx = -Math.sin(a) * radius * speed, vz = Math.cos(a * 0.8) * radius * 0.7 * 0.8 * speed;
  return { id: `${cx}:${cz}:${slot}`, species, x, depth, z, heading: Math.atan2(vx, vz) };
}

/** Sea creatures within `radius` metres of (x, z) at time `t` (seconds). Deterministic: server and client agree. */
export function creaturesNear(x: number, z: number, t: number, radius = 60): Creature[] {
  const out: Creature[] = [];
  const c0x = Math.floor((x - radius - 20) / CELL), c1x = Math.floor((x + radius + 20) / CELL);
  const c0z = Math.floor((z - radius - 20) / CELL), c1z = Math.floor((z + radius + 20) / CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      // Reefs near islands are crowded (up to 3 per cell), the open sea is sparse (0–1).
      const home = habitatAt((cx + 0.5) * CELL, (cz + 0.5) * CELL);
      const roll = hash(cx, cz, 900);
      const count = home === 'reef' ? 1 + Math.floor(roll * 3) : home === 'shelf' ? Math.floor(roll * 2.4) : roll < 0.35 ? 1 : 0;
      for (let slot = 0; slot < count; slot++) {
        const c = placeCreature(cx, cz, slot, t);
        if (c && Math.hypot(c.x - x, c.z - z) <= radius) out.push(c);
      }
    }
  }
  return out;
}

// ───────── The surface and the shallows ─────────

/** Wildlife that can be seen from the surface (through clear, shallow water): the reef dwellers. Dolphins and sharks have their own ambient renderer. */
export const SURFACE_SPECIES: readonly SpeciesId[] = ['reef_fish', 'angelfish', 'turtle', 'jellyfish', 'manta_ray'];
/** How far (m) a swimmer, wader or sailor can make out creatures swimming just below the surface. */
export const SURFACE_SIGHT = 12;
/** Island shallows: water this shallow (m) near an island is a safe place to swim. */
export const SHALLOWS_DEPTH = 3;

/** Creatures near enough to the surface to be seen from above, drawn rising to just under the waves. Deterministic like creaturesNear. */
export function surfaceCreatures(x: number, z: number, t: number, radius = 60): Creature[] {
  return creaturesNear(x, z, t, radius)
    .filter(c => SURFACE_SPECIES.includes(c.species))
    .map(c => ({ ...c, depth: Math.min(c.depth, 0.2) }));
}

/** Species visible from the surface within SURFACE_SIGHT of (x, z), shown regardless of how deep they really swim. */
export function surfaceSpecies(x: number, z: number, t: number): SpeciesId[] {
  const seen = new Set<SpeciesId>();
  for (const c of surfaceCreatures(x, z, t, SURFACE_SIGHT)) seen.add(c.species);
  return [...seen];
}

/** Knee-to-chest-deep water beside an island: swimmers here tire no one, and the sharks keep to deeper water. */
export function inIslandShallows(x: number, z: number): boolean {
  return !landAt(x, z) && seabedDepth(x, z) <= SHALLOWS_DEPTH && islandNear(x, z, 1.6) !== null;
}

/** Species a diver at (x, z, depth) can currently observe (within DIVE.observeRange). */
export function observableSpecies(x: number, z: number, depth: number, t: number): SpeciesId[] {
  const seen = new Set<SpeciesId>();
  for (const c of creaturesNear(x, z, t, DIVE.observeRange)) {
    const dy = c.depth - depth;
    if (Math.hypot(c.x - x, c.z - z, dy) <= DIVE.observeRange) seen.add(c.species);
  }
  return [...seen];
}
