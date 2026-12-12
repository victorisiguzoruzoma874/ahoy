// AHOY island settlements and forests. Pure and deterministic, like islands.ts: the server uses it to keep walkers out of
// buildings and tree trunks, the client uses the SAME layout to build the village, the huts and the forest.
//
// Every island has: one medium VILLAGE (a plaza with a well, a tavern, a hall, ten-ish houses, market stalls, storehouses,
// a watchtower, a pier with a boat shed and a lighthouse on the shore), two or three small HAMLETS (a campfire ringed by
// huts, tents and fishing racks), dirt PATHS joining them, and a FOREST on every part of the land they do not occupy.

import { placePois, type Poi } from './island-pois.js';
import { scatterRocks, rockSolidR, type Rock } from './island-scatter.js';
import { ISLANDS, ISLAND_SCALE, groundY, hash, islandRel, keepShoreDistance, noise2, shoreRadius, type IslandDef } from './islands.js';
import { HUSHWATER_ID, hushwaterTrail, inFallsBasin, waterfallOf } from './hushwater.js';

export type BuildingKind =
  | 'house' | 'longhouse' | 'tavern' | 'storehouse' | 'market_stall' | 'watchtower' | 'lighthouse' | 'dock' | 'boat_shed'
  | 'well' | 'hut' | 'tent' | 'fishing_rack' | 'campfire';

export interface Building {
  id: string;
  kind: BuildingKind;
  x: number;
  z: number;
  /** Ground height at the centre (m above the sea): the client levels the building here. */
  y: number;
  /** Rotation about Y (radians; the front door faces (sin yaw, cos yaw)). */
  yaw: number;
  /** Footprint: width across the front (m) and depth front-to-back (m). */
  w: number;
  d: number;
  /** Wall height (m); lighthouses and towers are tall. */
  h: number;
  roof: 'thatch' | 'tile' | 'plank' | 'none';
}

export type SettlementKind = 'village' | 'hamlet' | 'landing';

/** The islands that have a village (with its tall palisade). Every other island keeps only a landing: a pier, a merchant's shed and a castaway's fire. */
export const VILLAGE_ISLANDS: ReadonlySet<string> = new Set(['saltborn_cay', 'lone_palm']);
export const hasVillage = (islandId: string): boolean => VILLAGE_ISLANDS.has(islandId);
/** The haunted island (Whisper Steps): a ruined landing and a thin dead wood. */
export const HAUNTED_ISLAND = 'rumour_rock';

/**
 * The palisade round a village: straight runs between ring points (dry ground only: it stops at the beach), with a gate wherever
 * a path leaves. Walkers collide with the runs (pushOutOfStructures); the client builds the logs, rails and gate towers from them.
 */
export interface Fence {
  /** Ring radius from the village centre (m) and the height of the logs (m). */
  radius: number; height: number;
  /** Straight runs, world coordinates. */
  runs: { x1: number; z1: number; x2: number; z2: number }[];
  /** Gates: centre on the ring, the direction through the gate (radians; (sin yaw, cos yaw) points out of the village) and the clear width (m). */
  gates: { x: number; z: number; yaw: number; width: number }[];
}
export type VillagerRole = 'villager' | 'merchant' | 'fisher' | 'guard' | 'child' | 'elder';

export interface Villager {
  x: number; z: number; role: VillagerRole; yaw: number;
  /** The doorstep of the house or hut they live in: they sleep behind it, set out from it and come home to it. */
  home?: { x: number; z: number };
}

/** The front doorstep of a building (1.2 m out from the door), where residents come and go. */
export function doorOf(b: Building): { x: number; z: number } {
  return { x: b.x + Math.sin(b.yaw) * (b.d / 2 + 1.2), z: b.z + Math.cos(b.yaw) * (b.d / 2 + 1.2) };
}

/** Beside a building's door (`lateral` m along the front), a little further out: a spot to stand and work. */
function beside(b: Building, lateral: number): { x: number; z: number } {
  const d = doorOf(b), c = Math.cos(b.yaw), sn = Math.sin(b.yaw);
  return { x: d.x + c * lateral + sn * 0.8, z: d.z - sn * lateral + c * 0.8 };
}
export interface Path { points: { x: number; z: number }[]; width: number }

export interface Settlement {
  id: string;
  islandId: string;
  name: string;
  kind: SettlementKind;
  x: number;
  z: number;
  /** Radius (m) of the cleared ground around the centre. */
  radius: number;
  buildings: Building[];
  villagers: Villager[];
  /** The palisade (villages only). */
  fence?: Fence;
}

export type TreeKind = 'palm' | 'broadleaf' | 'pine' | 'bush';
export interface Tree {
  x: number; z: number; y: number; kind: TreeKind; h: number;
  /** Trunk radius (m): walkers cannot pass through it. */ r: number;
  /** Canopy / girth scale (1 = the standard tree of that height): older trees are broad, saplings slim. */ w?: number;
  /** A dead, leafless tree (the haunted island's forest): the client draws the trunk and bare limbs only. */ dead?: boolean;
}

export interface IslandLayout {
  islandId: string;
  settlements: Settlement[];
  paths: Path[];
  trees: Tree[];
  /** Points of interest (coves, ruins, wreckage, camps, lookouts, caves...): see island-pois.ts. */
  pois: Poi[];
  /** Rocks, stones and formations (see island-scatter.ts); the solid ones are collision circles. */
  rocks: Rock[];
}

// ───────── Names ─────────

const VILLAGE_NAMES: Record<string, string> = {
  saltborn_cay: 'Saltwick', sleepers_isle: 'Hushwater', lone_palm: 'Palmrest', rumour_rock: 'Whisper Steps', crescent_bay: 'Turtle Cove',
};
const HAMLET_NAMES: Record<string, string[]> = {
  saltborn_cay: ['Driftwood Camp', 'Net Landing', 'Brine Hollow'],
  sleepers_isle: ['Mourner\'s Rest', 'Still Landing', 'Lantern Camp'],
  lone_palm: ['Coral Camp', 'Shellers\' Rest', 'Tidepool Landing'],
  rumour_rock: ['Listener\'s Perch', 'Goat Steps', 'Windbreak'],
  crescent_bay: ['Ray Landing', 'Shellback Camp', 'Pearl Divers\' Rest'],
};

// ───────── Layout ─────────

const VILLAGE_RADIUS_FRAC = 0.36;
const cache = new Map<string, IslandLayout>();

const TAU = Math.PI * 2;
function polar(def: IslandDef, angle: number, rel: number): { x: number; z: number } {
  const r = shoreRadius(def, angle) * rel;
  return { x: def.x + Math.cos(angle) * r, z: def.z + Math.sin(angle) * r };
}

/** How badly the ground in a disc of radius `r` departs from flat (m), and whether all of it is dry land. */
function roughness(x: number, z: number, r: number): { dev: number; dry: boolean; y: number } {
  const y0 = groundY(x, z);
  let dev = 0, dry = y0 > 1.2;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU;
    const g = groundY(x + Math.cos(a) * r, z + Math.sin(a) * r);
    dev = Math.max(dev, Math.abs(g - y0));
    if (g < 1.0) dry = false;
  }
  return { dev, dry, y: y0 };
}

/** Find the flattest dry site of radius `r` away from `avoid` circles; prefers rel in [relMin, relMax] of the shoreline. */
function findSite(def: IslandDef, salt: number, r: number, relMin: number, relMax: number, avoid: { x: number; z: number; r: number }[]): { x: number; z: number } | null {
  let best: { x: number; z: number; score: number } | null = null;
  for (let k = 0; k < 160; k++) {
    const a = hash(k, salt, def.seed) * TAU, rel = relMin + hash(k, salt + 1, def.seed) * (relMax - relMin);
    const p = polar(def, a, rel);
    if (avoid.some(c => Math.hypot(p.x - c.x, p.z - c.z) < c.r + r + 6)) continue;
    const g = roughness(p.x, p.z, r);
    if (!g.dry) continue;
    const score = g.dev + 0.02 * Math.abs(g.y - def.peak * 0.18);
    if (!best || score < best.score) best = { x: p.x, z: p.z, score };
  }
  return best;
}

function mk(def: IslandDef, set: string, i: number, kind: BuildingKind, x: number, z: number, yaw: number, w: number, d: number, h: number, roof: Building['roof']): Building {
  return { id: `${def.id}.${set}.${kind}${i}`, kind, x, z, y: groundY(x, z), yaw, w, d, h, roof };
}

/** Face the centre (the door side points at (cx, cz)). */
const faceTo = (x: number, z: number, cx: number, cz: number): number => Math.atan2(cx - x, cz - z);

function buildVillage(def: IslandDef, site: { x: number; z: number }, R: number, shoreAngle: number): Settlement {
  const set = 'v';
  const b: Building[] = [];
  const { x: cx, z: cz } = site;
  let n = 0;
  const add = (kind: BuildingKind, x: number, z: number, yaw: number, w: number, d: number, h: number, roof: Building['roof']) => {
    // Never build in the water or on top of another building.
    if (groundY(x, z) < 0.9) return;
    if (b.some(o => Math.hypot(x - o.x, z - o.z) < (Math.max(w, d) + Math.max(o.w, o.d)) * 0.5)) return;
    b.push(mk(def, set, n++, kind, x, z, yaw, w, d, h, roof));
  };
  add('well', cx, cz, 0, 2.2, 2.2, 1.1, 'none');
  // The tavern faces the plaza from the harbor side, the hall from the far side.
  const ta = shoreAngle, ha = shoreAngle + Math.PI;
  const tp = { x: cx + Math.cos(ta) * R * 0.5, z: cz + Math.sin(ta) * R * 0.5 };
  add('tavern', tp.x, tp.z, faceTo(tp.x, tp.z, cx, cz), 10, 7.5, 3.4, 'tile');
  const hp = { x: cx + Math.cos(ha) * R * 0.55, z: cz + Math.sin(ha) * R * 0.55 };
  add('longhouse', hp.x, hp.z, faceTo(hp.x, hp.z, cx, cz), 15, 7, 3.2, 'thatch');
  // Houses around the plaza, skipping the tavern / hall wedges.
  const houses = 10;
  for (let i = 0; i < houses; i++) {
    const a = ((i + 0.5) / houses) * TAU + (hash(i, 1, def.seed) - 0.5) * 0.25;
    if (Math.abs(Math.atan2(Math.sin(a - ta), Math.cos(a - ta))) < 0.4 || Math.abs(Math.atan2(Math.sin(a - ha), Math.cos(a - ha))) < 0.4) continue;
    const r = R * (0.62 + 0.3 * hash(i, 2, def.seed));
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const w = 5 + hash(i, 3, def.seed) * 2.5, d = 4.2 + hash(i, 4, def.seed) * 2;
    add('house', x, z, faceTo(x, z, cx, cz) + (hash(i, 5, def.seed) - 0.5) * 0.3, w, d, 2.5 + hash(i, 6, def.seed) * 0.5, hash(i, 7, def.seed) < 0.5 ? 'thatch' : 'tile');
  }
  // Market stalls in a small ring around the well.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.4, r = R * 0.22;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    add('market_stall', x, z, a + Math.PI / 2, 3.2, 2.2, 2.2, 'plank');
  }
  // Two storehouses and a watchtower at the edge.
  for (let i = 0; i < 2; i++) {
    const a = shoreAngle + 1.1 + i * 3.4, r = R * 0.95;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    add('storehouse', x, z, faceTo(x, z, cx, cz), 6.5, 5, 3, 'plank');
  }
  // Watchtower at the edge: the first of a few nearby spots that is dry and clear of the other buildings.
  let wp = { x: cx, z: cz };
  for (const da of [0, 0.35, -0.35, 0.7, -0.7, 1.05]) {
    const wa = shoreAngle - 1.3 + da;
    wp = { x: cx + Math.cos(wa) * R * 1.05, z: cz + Math.sin(wa) * R * 1.05 };
    const before = b.length;
    add('watchtower', wp.x, wp.z, faceTo(wp.x, wp.z, cx, cz), 3.4, 3.4, 9, 'plank');
    if (b.length > before) break;
  }

  // Villagers: stall keepers, a guard at the tower, an elder at the well, residents about the square.
  const villagers: Villager[] = [{ x: cx + 1.8, z: cz + 0.6, role: 'elder', yaw: 1 }, { x: wp.x + 2.5, z: wp.z, role: 'guard', yaw: wp.x }];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.4, r = R * 0.22 + 2.4;
    villagers.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r, role: 'merchant', yaw: a + Math.PI });
  }
  for (let i = 0; i < 6; i++) {
    const a = hash(i, 11, def.seed) * TAU, r = R * (0.3 + 0.45 * hash(i, 12, def.seed));
    villagers.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r, role: i % 3 === 2 ? 'child' : 'villager', yaw: hash(i, 13, def.seed) * TAU });
  }
  // More residents: staff at the tavern, hall and storehouses, and a second household member in most houses.
  const work: { b: Building; lat: number; role: VillagerRole }[] = [];
  for (const k of b) {
    if (k.kind === 'tavern') work.push({ b: k, lat: -2.2, role: 'villager' }, { b: k, lat: 2.4, role: 'villager' });
    if (k.kind === 'longhouse') work.push({ b: k, lat: 1.5, role: 'villager' });
    if (k.kind === 'storehouse') work.push({ b: k, lat: 1.8, role: 'villager' }, { b: k, lat: -1.8, role: 'villager' });
  }
  for (const w of work) { const q = beside(w.b, w.lat); villagers.push({ x: q.x, z: q.z, role: w.role, yaw: w.b.yaw }); }
  const homes = b.filter(k => k.kind === 'house');
  homes.forEach((h, i) => {
    if (hash(i, 14, def.seed) < 0.7) { const q = doorOf(h); villagers.push({ x: q.x + 2, z: q.z + 1, role: i % 2 ? 'child' : 'villager', yaw: h.yaw + Math.PI }); }
  });
  // Everyone lives somewhere: the households are dealt out across the houses (the elder and the guard get one too).
  if (homes.length) villagers.forEach((v, i) => { v.home = doorOf(homes[i % homes.length]); });
  return { id: `${def.id}.village`, islandId: def.id, name: VILLAGE_NAMES[def.id] ?? `${def.name} Village`, kind: 'village', x: cx, z: cz, radius: R, buildings: b, villagers };
}

function buildHamlet(def: IslandDef, index: number, site: { x: number; z: number }, R: number): Settlement {
  const set = `h${index}`;
  const b: Building[] = [];
  const { x: cx, z: cz } = site;
  let n = 0;
  const add = (kind: BuildingKind, x: number, z: number, yaw: number, w: number, d: number, h: number, roof: Building['roof']) => { b.push(mk(def, set, n++, kind, x, z, yaw, w, d, h, roof)); };
  add('campfire', cx, cz, 0, 1.6, 1.6, 0.4, 'none');
  const huts = 3 + Math.floor(hash(index, 21, def.seed) * 3);
  for (let i = 0; i < huts; i++) {
    const a = (i / huts) * TAU + hash(i, index + 22, def.seed) * 0.6, r = R * (0.55 + 0.3 * hash(i, index + 23, def.seed));
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    const tent = hash(i, index + 24, def.seed) < 0.3;
    add(tent ? 'tent' : 'hut', x, z, faceTo(x, z, cx, cz), tent ? 3.2 : 3.6, tent ? 3.6 : 3.4, tent ? 1.8 : 2.2, tent ? 'none' : 'thatch');
  }
  const ra = hash(index, 25, def.seed) * TAU;
  add('fishing_rack', cx + Math.cos(ra) * R * 1.05, cz + Math.sin(ra) * R * 1.05, ra, 4, 1.4, 2, 'none');
  const names = HAMLET_NAMES[def.id] ?? [];
  const villagers: Villager[] = [{ x: cx + 1.6, z: cz - 0.8, role: 'fisher', yaw: 2 }];
  if (huts > 3) villagers.push({ x: cx - 1.8, z: cz + 1.2, role: 'villager', yaw: 4 });
  // A resident or two for each hut, who tend the fire and mend nets by the rack, and sleep in their hut.
  const dwellings = b.filter(k => k.kind === 'hut' || k.kind === 'tent');
  const rack = b.find(k => k.kind === 'fishing_rack');
  dwellings.forEach((h, i) => {
    if (i === 0) return; // the fisher above lives in the first hut
    const q = doorOf(h);
    villagers.push(i % 3 === 2 ? { x: q.x + 1.2, z: q.z + 0.6, role: 'child', yaw: h.yaw + Math.PI } : rack && i % 2 ? { x: rack.x + 1.6, z: rack.z + 1.2, role: 'fisher', yaw: rack.yaw } : { x: cx + Math.cos(i * 2.1) * 2.4, z: cz + Math.sin(i * 2.1) * 2.4, role: 'villager', yaw: i });
  });
  villagers.forEach((v, i) => { if (dwellings.length) v.home = doorOf(dwellings[i % dwellings.length]); });
  return { id: `${def.id}.hamlet${index}`, islandId: def.id, name: names[index] ?? `${def.name} Camp ${index + 1}`, kind: 'hamlet', x: cx, z: cz, radius: R, buildings: b, villagers };
}

/**
 * The landing of an island with no village: a merchant's shed by the pier and a castaway's fire beside it. Nothing else.
 * (The haunted island's landing is the same two things, left to rot: the client draws them ruined.)
 */
function buildLanding(def: IslandDef, site: { x: number; z: number }, shoreAngle: number): Settlement {
  const set = 'v';
  const { x: cx, z: cz } = site;
  const out = { x: Math.cos(shoreAngle), z: Math.sin(shoreAngle) };      // toward the sea
  const b: Building[] = [];
  // The castaway's fire is the heart of the landing (open ground: it is the settlement's centre); the merchant's shed
  // stands a few steps toward the pier and faces it.
  b.push(mk(def, set, 1, 'campfire', cx, cz, 0, 1.6, 1.6, 0.4, 'none'));
  let sx = cx + out.x * 7 - out.z * 3.5, sz = cz + out.z * 7 + out.x * 3.5;
  if (groundY(sx, sz) < 1.2) { sx = cx + out.x * 7 + out.z * 3.5; sz = cz + out.z * 7 - out.x * 3.5; }
  if (groundY(sx, sz) < 1.2) { sx = cx - out.x * 7; sz = cz - out.z * 7; }
  const shed = mk(def, set, 0, 'storehouse', sx, sz, faceTo(sx, sz, cx + out.x * 30, cz + out.z * 30), 6.5, 5, 3, 'plank');
  b.unshift(shed);
  const door = doorOf(shed), c = Math.cos(shed.yaw), sn = Math.sin(shed.yaw);
  const villagers: Villager[] = [{ x: door.x + c * 1.6 + sn * 0.8, z: door.z - sn * 1.6 + c * 0.8, role: 'merchant', yaw: shed.yaw, home: door }];
  return { id: `${def.id}.village`, islandId: def.id, name: `${def.name} Landing`, kind: 'landing', x: cx, z: cz, radius: 12, buildings: b, villagers };
}

/**
 * The palisade: points on a ring round the village, joined into runs wherever both ends are dry land, with gates where the
 * paths cross the ring. Pure geometry; the logs are the client's business.
 */
function buildFence(def: IslandDef, village: Settlement, paths: Path[], radius: number): Fence {
  const N = 96, GATE = 7.5;
  const ring = (i: number): { x: number; z: number } => { const a = (i / N) * TAU; return { x: village.x + Math.cos(a) * radius, z: village.z + Math.sin(a) * radius }; };
  // Gates: where each path that starts in the village first crosses the ring.
  const gates: Fence['gates'] = [];
  const at = (x: number, z: number, yaw: number): void => {
    if (gates.some(g => Math.hypot(g.x - x, g.z - z) < GATE * 1.6)) return;
    gates.push({ x, z, yaw, width: GATE });
  };
  for (const pa of paths) {
    if (Math.hypot(pa.points[0]!.x - village.x, pa.points[0]!.z - village.z) > village.radius) continue;
    for (let i = 0; i + 1 < pa.points.length; i++) {
      const a = pa.points[i]!, c = pa.points[i + 1]!;
      const da = Math.hypot(a.x - village.x, a.z - village.z), dc = Math.hypot(c.x - village.x, c.z - village.z);
      if (da <= radius && dc > radius) {
        const t = (radius - da) / (dc - da), x = a.x + (c.x - a.x) * t, z = a.z + (c.z - a.z) * t;
        at(village.x + (x - village.x) / radius * radius, village.z + (z - village.z) / radius * radius, Math.atan2(x - village.x, z - village.z));
        break;
      }
    }
  }
  if (!gates.length) { const p = ring(0); at(p.x, p.z, 0); }
  const inGate = (x: number, z: number): boolean => gates.some(g => Math.hypot(g.x - x, g.z - z) < g.width / 2);
  const dry = (p: { x: number; z: number }): boolean => groundY(p.x, p.z) >= 1.1;
  const runs: Fence['runs'] = [];
  for (let i = 0; i < N; i++) {
    const a = ring(i), c = ring(i + 1), m = { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2 };
    if (!dry(a) || !dry(c) || !dry(m) || inGate(m.x, m.z)) continue;
    // A run that would end inside a gate is trimmed back to the gate's edge.
    let { x: x1, z: z1 } = a, { x: x2, z: z2 } = c;
    for (const g of gates) {
      const d1 = Math.hypot(x1 - g.x, z1 - g.z), d2 = Math.hypot(x2 - g.x, z2 - g.z), half = g.width / 2;
      if (d1 < half && d2 >= half) { const t = (half - d1) / (d2 - d1); x1 += (x2 - x1) * t; z1 += (z2 - z1) * t; }
      else if (d2 < half && d1 >= half) { const t = (half - d2) / (d1 - d2); x2 += (x1 - x2) * t; z2 += (z1 - z2) * t; }
    }
    if (Math.hypot(x2 - x1, z2 - z1) < 0.8) continue;
    runs.push({ x1, z1, x2, z2 });
  }
  void def;
  return { radius, height: 4.4, runs, gates };
}

/** A shoreline fraction tuned on the 1.4× islands, at the same distance (m) from the beach on today's islands: the
 *  pier, boat shed and lighthouse belong to the beach, not to a fixed fraction of an ever larger island. */
const nearShore = (rel14: number): number => 1 - (1 - rel14) * 1.4 / ISLAND_SCALE;

function dockAndLighthouse(def: IslandDef, village: Settlement, shoreAngle: number, dockOnly = false): Building[] {
  const out: Building[] = [];
  // Pier: from the dry shore straight out to sea.
  const sa = shoreAngle + 0.18;
  const shore = polar(def, sa, 1);
  const inland = polar(def, sa, nearShore(0.93));
  const yaw = Math.atan2(shore.x - inland.x, shore.z - inland.z); // pointing out to sea
  const len = 18;
  const mid = { x: inland.x + Math.sin(yaw) * (len / 2 + 1), z: inland.z + Math.cos(yaw) * (len / 2 + 1) };
  out.push({ id: `${def.id}.dock`, kind: 'dock', x: mid.x, z: mid.z, y: 0.7, yaw, w: 3.2, d: len, h: 0.4, roof: 'none' });
  if (dockOnly) return out;
  // The boat shed stands on dry ground a little way up the beach from the pier, to either side.
  let shed: { x: number; z: number } | null = null;
  for (const side of [-1, 1]) for (const rel of [0.86, 0.8, 0.74]) {
    const p = polar(def, sa + side * 0.1 * 1.4 / ISLAND_SCALE, nearShore(rel));
    if (!shed && groundY(p.x, p.z) > 1.2) shed = p;
  }
  if (shed) out.push(mk(def, 'v', 90, 'boat_shed', shed.x, shed.z, yaw + Math.PI / 2, 7.5, 4.2, 2.6, 'plank'));
  // Lighthouse on the shore a little way round the coast, on the highest nearby ground that is still dry.
  let best = polar(def, shoreAngle - 0.55 * 1.4 / ISLAND_SCALE, nearShore(0.9)), by = -Infinity;
  for (let k = 0; k < 12; k++) {
    const p = polar(def, shoreAngle - (0.4 + k * 0.07) * 1.4 / ISLAND_SCALE, nearShore(0.86 + 0.06 * (k % 3)));
    const g = groundY(p.x, p.z);
    if (g > 1 && g > by) { by = g; best = p; }
  }
  out.push(mk(def, 'v', 91, 'lighthouse', best.x, best.z, 0, 4.4, 4.4, 15, 'tile'));
  void village;
  return out;
}

/** The compass angle (from the island centre) of the coast nearest the village, where the pier goes. */
function coastAngle(def: IslandDef, site: { x: number; z: number }): number {
  return Math.atan2(site.z - def.z, site.x - def.x);
}

/** Build (and cache) the full layout of one island. */
export function islandLayout(def: IslandDef): IslandLayout {
  const hit = cache.get(def.id);
  if (hit) return hit;
  const isVillage = hasVillage(def.id);
  const R = Math.max(24, Math.min(46, def.radius * VILLAGE_RADIUS_FRAC));
  // Hushwater's mountains and waterfall take up much of the island: its landing keeps well clear of them.
  const keepOut: { x: number; z: number; r: number }[] = [];
  if (def.id === HUSHWATER_ID) { const f = waterfallOf(def); keepOut.push({ x: f.x, z: f.z, r: 70 }); const tr = hushwaterTrail(def, 8); keepOut.push({ x: tr.points[0]!.x, z: tr.points[0]!.z, r: 30 }); }
  const site = isVillage
    ? findSite(def, 100, R, keepShoreDistance(0.38), keepShoreDistance(0.62), []) ?? polar(def, 0, 0.4)
    : findSite(def, 100, 9, keepShoreDistance(0.5), keepShoreDistance(0.7), keepOut) ?? findSite(def, 100, 9, keepShoreDistance(0.38), keepShoreDistance(0.8), []) ?? polar(def, 0, 0.6);
  const shoreAngle = coastAngle(def, site);
  const village = isVillage ? buildVillage(def, site, R, shoreAngle) : buildLanding(def, site, shoreAngle);
  village.buildings.push(...dockAndLighthouse(def, village, shoreAngle, !isVillage));
  // Two fishers work the beach by the pier: they set out from their houses at dawn.
  const pier = village.buildings.find(b => b.kind === 'dock');
  if (pier && isVillage) {
    const start = { x: pier.x - Math.sin(pier.yaw) * (pier.d / 2 + 0.5), z: pier.z - Math.cos(pier.yaw) * (pier.d / 2 + 0.5) };
    const houses = village.buildings.filter(b => b.kind === 'house').sort((a, c) => Math.hypot(a.x - pier.x, a.z - pier.z) - Math.hypot(c.x - pier.x, c.z - pier.z));
    [-1, 1].forEach((side, i) => {
      const x = start.x + Math.cos(pier.yaw) * side * 3.2, z = start.z - Math.sin(pier.yaw) * side * 3.2;
      if (groundY(x, z) > 1.0) village.villagers.push({ x, z, role: 'fisher', yaw: pier.yaw, home: houses.length ? doorOf(houses[i % houses.length]) : undefined });
    });
  }
  const settlements: Settlement[] = [village];
  const avoid = [{ x: site.x, z: site.z, r: R * 1.2 }, ...keepOut];
  // Only the village islands have camps besides: the other islands keep the landing and nothing else.
  const hamlets = !isVillage ? 0 : def.radius / ISLAND_SCALE >= 110 ? 3 : 2;
  const HR = 13;
  for (let i = 0; i < hamlets; i++) {
    const hs = findSite(def, 200 + i * 10, HR, keepShoreDistance(0.4), keepShoreDistance(0.8), avoid);
    if (!hs) continue;
    settlements.push(buildHamlet(def, i, hs, HR));
    avoid.push({ x: hs.x, z: hs.z, r: HR * 1.2 });
  }
  // Dirt paths: plaza to pier, plaza to every hamlet (bent slightly so they wander).
  const paths: Path[] = [];
  const dock = village.buildings.find(b => b.kind === 'dock')!;
  const link = (a: { x: number; z: number }, c: { x: number; z: number }, salt: number, width: number) => {
    const mx = (a.x + c.x) / 2 + (hash(salt, 1, def.seed) - 0.5) * 14, mz = (a.z + c.z) / 2 + (hash(salt, 2, def.seed) - 0.5) * 14;
    paths.push({ points: [{ x: a.x, z: a.z }, { x: mx, z: mz }, { x: c.x, z: c.z }], width });
  };
  link(village, { x: dock.x - Math.sin(dock.yaw) * dock.d * 0.4, z: dock.z - Math.cos(dock.yaw) * dock.d * 0.4 }, 1, 2.6);
  settlements.slice(1).forEach((h, i) => link(village, h, 10 + i, 1.8));
  // Points of interest in the expanded interior and along the coast, each joined to the village by a trail.
  const pois = placePois(def, settlements);
  pois.forEach((p, i) => {
    const nearest = settlements.reduce((b, s) => (Math.hypot(s.x - p.x, s.z - p.z) < Math.hypot(b.x - p.x, b.z - p.z) ? s : b), settlements[0]);
    paths.push(trailTo(def, nearest, p, 40 + i));
  });
  // Hushwater: the trail that winds up the mountain, joined to the landing.
  if (def.id === HUSHWATER_ID) {
    const tr = hushwaterTrail(def, 72);
    paths.push({ points: tr.points.map(p => ({ x: p.x, z: p.z })), width: tr.width });
    paths.push(trailTo(def, village, tr.points[0]!, 90));
  }
  // The palisade round the village, with a gate wherever a path leaves it. Its ring becomes the village's cleared ground.
  if (isVillage) {
    village.fence = buildFence(def, village, paths, R * 1.24);
    village.radius = Math.max(village.radius, village.fence.radius);
  }
  // Forest everywhere else.
  const rocks = scatterRocks(def, settlements, paths, pois);
  const trees = growForest(def, settlements, paths, pois, rocks);
  const layout: IslandLayout = { islandId: def.id, settlements, paths, trees, pois, rocks };
  cache.set(def.id, layout);
  return layout;
}

/** A trail from a settlement to a point of interest: a wandering polyline every ~22 m, pulled inland wherever it would touch the water. */
function trailTo(def: IslandDef, from: { x: number; z: number }, to: { x: number; z: number }, salt: number): Path {
  const len = Math.hypot(to.x - from.x, to.z - from.z), n = Math.max(2, Math.ceil(len / 22));
  const nx = -(to.z - from.z) / (len || 1), nz = (to.x - from.x) / (len || 1);
  const points: { x: number; z: number }[] = [{ x: from.x, z: from.z }];
  for (let i = 1; i < n; i++) {
    const t = i / n, wob = (hash(i, salt, def.seed) - 0.5) * 14 * Math.sin(Math.PI * t);
    let x = from.x + (to.x - from.x) * t + nx * wob, z = from.z + (to.z - from.z) * t + nz * wob;
    for (let k = 0; k < 6 && groundY(x, z) < 1.0; k++) { x += (def.x - x) * 0.2; z += (def.z - z) * 0.2; }
    points.push({ x, z });
  }
  points.push({ x: to.x, z: to.z });
  return { points, width: 1.5 };
}

function distToPath(x: number, z: number, path: Path): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.points.length; i++) {
    const a = path.points[i], c = path.points[i + 1];
    const dx = c.x - a.x, dz = c.z - a.z, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

/** Ground too steep for roots (slope > ~40°): the rock faces of Hushwater's mountains. */
function steepAt(x: number, z: number): boolean {
  const e = 1.5;
  return Math.hypot(groundY(x + e, z) - groundY(x - e, z), groundY(x, z + e) - groundY(x, z - e)) / (2 * e) > 0.85;
}

/**
 * The vegetation of one island, grown in clusters instead of on a grid:
 *   jungle   big irregular stands (dense canopy, bushes underneath) where the forest noise is high;
 *   groves   small knots of one or two kinds of tree;
 *   thickets bush-only tangles;
 *   solitary trees standing alone in the open ground between;
 *   shore palms in short loose rows behind the beach;
 * plus bushes round the roots of clustered trees, round the larger rocks and in front of cave mouths. What is left stays
 * open meadow, beach and bare rock, so every island has open, enclosed and overgrown stretches.
 */
function growForest(def: IslandDef, settlements: Settlement[], paths: Path[], pois: Poi[], rocks: Rock[]): Tree[] {
  const trees: Tree[] = [];
  const s = def.seed;
  const haunted = def.id === HAUNTED_ISLAND;
  const target = Math.round(def.radius * def.radius * 0.022 * (haunted ? 0.45 : 1));       // trunks (not bushes) the island may hold (the haunted island: a thin dead wood)
  const bushCap = Math.round(target * 0.55);
  const clear = [...settlements.map(c => ({ x: c.x, z: c.z, r: c.radius + 5 })), ...pois.filter(p => p.kind !== 'cave' && p.kind !== 'cliff').map(p => ({ x: p.x, z: p.z, r: p.radius + 3 })), ...pois.filter(p => p.kind === 'cave' || p.kind === 'cliff').map(p => ({ x: p.x, z: p.z, r: p.radius + 0.2 }))];
  const solidRocks = rocks.filter(r => r.solid);
  // Spacing grid (6 m cells) so trunks keep their distance.
  const grid = new Map<number, Tree[]>();
  const gk = (i: number, j: number): number => i * 73856 + j;
  const near = (x: number, z: number): Tree[] => {
    const out: Tree[] = [], ci = Math.floor(x / 6), cj = Math.floor(z / 6);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) { const l = grid.get(gk(i, j)); if (l) out.push(...l); }
    return out;
  };
  let trunks = 0, bushes = 0;
  /** Try to plant; returns the tree or null when the spot is water, built on, on a trail, on a rock or crowded. */
  const plant = (x: number, z: number, kind: TreeKind, h: number, w: number, spacing = 1.0): Tree | null => {
    const y = groundY(x, z);
    if (y < 0.55) return null;
    if (def.id === HUSHWATER_ID && (steepAt(x, z) || inFallsBasin(def, x, z, 2))) return null;   // nothing grows on the mountain's rock faces or in the waterfall's basin
    const r = kind === 'bush' ? 0.3 + 0.12 * w : (kind === 'palm' ? 0.26 : 0.36) * (0.75 + 0.25 * w);
    if (clear.some(c => Math.hypot(x - c.x, z - c.z) < c.r)) return null;
    if (paths.some(pa => distToPath(x, z, pa) < pa.width + (kind === 'bush' ? 0.9 : 1.8))) return null;
    for (const c of settlements) {
      if (Math.hypot(x - c.x, z - c.z) > c.radius + 12) continue;
      for (const b of c.buildings) if (Math.hypot(x - b.x, z - b.z) < Math.max(b.w, b.d) * 0.7 + (kind === 'bush' ? 1.6 : 2.5)) return null;
    }
    for (const k of solidRocks) if (Math.abs(k.x - x) < k.r + 1 && Math.abs(k.z - z) < k.r + 1 && Math.hypot(k.x - x, k.z - z) < rockSolidR(k) + r + 0.2) return null;
    for (const o of near(x, z)) {
      const gap = Math.hypot(o.x - x, o.z - z) - o.r - r;
      if (gap < (o.kind === 'bush' || kind === 'bush' ? 0.35 : spacing)) return null;
    }
    const t: Tree = { x, z, y, kind, h, r, w };
    if (haunted) t.dead = true;
    trees.push(t);
    const k = gk(Math.floor(x / 6), Math.floor(z / 6)), l = grid.get(k);
    if (l) l.push(t); else grid.set(k, [t]);
    if (kind === 'bush') bushes++; else trunks++;
    return t;
  };
  /** The species for a spot from its height, the way the island climbs from beach palms to summit pines. */
  const speciesAt = (y: number, roll: number, dense: number): TreeKind => {
    if (y < 2.8) return roll < 0.8 ? 'palm' : 'bush';
    if (y < def.peak * 0.5) return roll < 0.5 + 0.2 * dense ? 'broadleaf' : roll < 0.82 ? 'palm' : 'bush';
    return roll < 0.75 ? 'pine' : roll < 0.9 ? 'broadleaf' : 'bush';
  };
  const dims = (kind: TreeKind, y: number, k: number, salt: number, age: number): { h: number; w: number } => {
    const v = hash(k, salt, s);
    const w = 0.78 + 0.5 * hash(k, salt + 1, s) + age * 0.15;
    const base = kind === 'palm' ? 5.2 + v * 4.2 : kind === 'broadleaf' ? 5.5 + v * 5.5 : kind === 'pine' ? 6.5 + v * 6.5 : 0.9 + v * 0.9;
    // Trees up on the exposed ground stay shorter.
    return { h: base * (y > def.peak * 0.65 ? 0.82 : 1) * (0.9 + age * 0.2), w };
  };
  const forestness = (x: number, z: number): number => noise2(x / 62, z / 62, s + 5) * 0.65 + noise2(x / 24, z / 24, s + 6) * 0.35;
  const pt = (a: number, rel: number): { x: number; z: number } => { const r = shoreRadius(def, a) * rel; return { x: def.x + Math.cos(a) * r, z: def.z + Math.sin(a) * r }; };
  const centres: { x: number; z: number; rad: number; dense: number }[] = [];

  // 1. Jungle: large stands. Centres sit where the forest noise is high; density fades towards the edge of each stand.
  const jungles = Math.max(3, Math.round(def.radius / 26));
  for (let k = 0, made = 0; k < 400 && made < jungles; k++) {
    const c = pt(hash(k, 310, s) * TAU, 0.2 + 0.6 * Math.sqrt(hash(k, 311, s)));
    if (groundY(c.x, c.z) < 2.2 || forestness(c.x, c.z) < 0.52) continue;
    if (centres.some(o => Math.hypot(o.x - c.x, o.z - c.z) < (o.rad + 20))) continue;
    const rad = 15 + hash(k, 312, s) * 17;
    centres.push({ ...c, rad, dense: 0.6 + hash(k, 313, s) * 0.4 });
    made++;
  }
  const jungleTrunks = Math.round(target * 0.55);
  centres.forEach((c, ci) => {
    const share = Math.round((jungleTrunks * c.rad * c.rad) / centres.reduce((a, o) => a + o.rad * o.rad, 0));
    for (let k = 0, got = 0; k < share * 7 && got < share && trunks < target; k++) {
      const a = hash(k, 320 + ci, s) * TAU, d = c.rad * Math.pow(hash(k, 321 + ci, s), 0.65);
      // ragged edge: the stand's outline wobbles with the angle
      if (d > c.rad * (0.7 + 0.5 * noise2(Math.cos(a) * 1.7 + ci * 9, Math.sin(a) * 1.7, s + 7))) continue;
      const x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d, y = groundY(x, z);
      const kind = speciesAt(y, hash(k, 322 + ci, s), c.dense);
      const { h, w } = dims(kind, y, k * 7 + ci, 330, 1 - d / c.rad);
      if (plant(x, z, kind, h, w, kind === 'bush' ? 0 : 0.9 - c.dense * 0.5)) got++;
    }
  });
  // 2. Groves: small knots of one kind, scattered where the forest noise is middling.
  const groves = Math.round(def.radius / 8);
  for (let k = 0, made = 0; k < groves * 10 && made < groves && trunks < target * 0.85; k++) {
    const c = pt(hash(k, 340, s) * TAU, 0.15 + 0.78 * Math.sqrt(hash(k, 341, s)));
    const y = groundY(c.x, c.z);
    if (y < 1.0 || forestness(c.x, c.z) < 0.34) continue;
    if (centres.some(o => Math.hypot(o.x - c.x, o.z - c.z) < o.rad * 0.8)) continue;
    const kind = speciesAt(y, hash(k, 342, s) * 0.7, 0.5);
    const kind2 = hash(k, 343, s) < 0.3 ? speciesAt(y, 0.55, 0.5) : kind;
    const n = 4 + Math.floor(hash(k, 344, s) * 6), rad = 4.5 + hash(k, 345, s) * 4.5;
    let got = 0;
    for (let i = 0; i < n * 4 && got < n; i++) {
      const a = hash(i, 346 + k, s) * TAU, d = rad * Math.sqrt(hash(i, 347 + k, s));
      const x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
      const kk = i % 3 === 2 ? kind2 : kind;
      const { h, w } = dims(kk, y, k * 11 + i, 350, hash(i, 351 + k, s));
      if (kk !== 'bush' && plant(x, z, kk, h, w)) got++;
    }
    if (got) { made++; centres.push({ ...c, rad: rad * 1.2, dense: 0.4 }); }
  }
  // 3. Shore palms: short loose rows behind the beach, with gaps for open sand.
  const rows = Math.round(def.radius / 22);
  for (let k = 0; k < rows * 6; k++) {
    const a0 = hash(k, 360, s) * TAU;
    if (noise2(Math.cos(a0) * 2.6 + 9, Math.sin(a0) * 2.6 + 9, s + 140) > 0.6 && hash(k, 361, s) < 0.7) continue;   // rocky coast: fewer palms
    const n = 2 + Math.floor(hash(k, 362, s) * 4);
    for (let i = 0; i < n; i++) {
      const p = pt(a0 + i * (0.035 + hash(i, 363 + k, s) * 0.03), 0.82 + hash(i, 364 + k, s) * 0.1);
      const y = groundY(p.x, p.z);
      if (y < 0.9 || y > 3.2) continue;
      const { h, w } = dims('palm', y, k * 5 + i, 365, hash(i, 366 + k, s));
      plant(p.x, p.z, 'palm', h, w, 1.6);
    }
  }
  // 4. Solitary trees in open ground: one at a time, well apart from everything else.
  const lone = Math.round(def.radius / 6);
  for (let k = 0, made = 0; k < lone * 12 && made < lone && trunks < target; k++) {
    const p = pt(hash(k, 370, s) * TAU, 0.18 + 0.75 * Math.sqrt(hash(k, 371, s)));
    const y = groundY(p.x, p.z);
    if (y < 1.0 || y > def.peak * 0.8 || forestness(p.x, p.z) > 0.5) continue;       // only in the open
    if (near(p.x, p.z).length || centres.some(o => Math.hypot(o.x - p.x, o.z - p.z) < o.rad * 1.1)) continue;
    const kind = speciesAt(y, hash(k, 372, s) * 0.8, 0.2);
    if (kind === 'bush') continue;
    const { h, w } = dims(kind, y, k * 13, 373, 0.8 + hash(k, 374, s) * 0.2);
    if (plant(p.x, p.z, kind, h * 1.05, w * 1.1)) made++;
  }
  // 5. Thickets: bush-only tangles in the open and on the margins of the stands.
  const thickets = Math.round(def.radius / 9);
  for (let k = 0, made = 0; k < thickets * 10 && made < thickets && bushes < bushCap * 0.5; k++) {
    const c = pt(hash(k, 380, s) * TAU, 0.2 + 0.72 * Math.sqrt(hash(k, 381, s)));
    const y = groundY(c.x, c.z);
    if (y < 1.0 || y > def.peak * 0.75) continue;
    const n = 5 + Math.floor(hash(k, 382, s) * 9), rad = 3.5 + hash(k, 383, s) * 4;
    let got = 0;
    for (let i = 0; i < n * 3 && got < n; i++) {
      const a = hash(i, 384 + k, s) * TAU, d = rad * Math.sqrt(hash(i, 385 + k, s));
      const { h, w } = dims('bush', y, k * 17 + i, 386, hash(i, 387 + k, s));
      if (plant(c.x + Math.cos(a) * d, c.z + Math.sin(a) * d, 'bush', h, w)) got++;
    }
    if (got) made++;
  }
  // 6. Understory: bushes at the roots of clustered trees, at the foot of the bigger rocks and by the cave mouths.
  const clustered = trees.filter(t => t.kind !== 'bush');
  for (let i = 0; i < clustered.length && bushes < bushCap; i++) {
    const t = clustered[i];
    if (hash(i, 390, s) > 0.3 || !near(t.x, t.z).some(o => o !== t && o.kind !== 'bush' && Math.hypot(o.x - t.x, o.z - t.z) < 5)) continue;   // not for loners
    const a = hash(i, 391, s) * TAU, d = t.r + 0.6 + hash(i, 392, s) * 1.4;
    const { h, w } = dims('bush', t.y, i, 393, hash(i, 394, s));
    plant(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, 'bush', h * 0.8, w);
  }
  rocks.forEach((r, i) => {
    if ((r.cls !== 'rock' && r.cls !== 'boulder') || bushes >= bushCap || hash(i, 395, s) > 0.6) return;
    for (let n = 0; n < 1 + Math.floor(hash(i, 396, s) * 2.5); n++) {
      const a = hash(i, 397 + n, s) * TAU, d = r.r * (1.0 + hash(i, 398 + n, s) * 0.9) + 0.5;
      const { h, w } = dims('bush', r.y, i * 3 + n, 399, hash(i, 400 + n, s));
      plant(r.x + Math.cos(a) * d, r.z + Math.sin(a) * d, 'bush', h * 0.75, w);
    }
  });
  for (const p of pois) {
    if (p.kind !== 'cave' && p.kind !== 'cliff') continue;
    const faceA = Math.atan2(Math.cos(p.yaw), Math.sin(p.yaw));
    for (let i = 0; i < 14; i++) {
      const a = faceA + 0.75 + (i / 14) * (TAU - 1.5) + (hash(i, 410, s) - 0.5) * 0.3, d = p.radius + 0.6 + hash(i, 411, s) * 5;
      const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
      const { h, w } = dims('bush', p.y, i, 412, hash(i, 413, s));
      if (i % 4 === 3 && hash(i, 414, s) < 0.7) { plant(x, z, 'broadleaf', 5 + hash(i, 415, s) * 3, 0.8 + hash(i, 416, s) * 0.3, 0.6); continue; }
      plant(x, z, 'bush', h, w);
    }
  }
  return trees;
}

/** Layouts of every island. */
export function allLayouts(): IslandLayout[] { return ISLANDS.map(islandLayout); }

/** Every point of interest of every island. */
export function allPois(): Poi[] { return ISLANDS.flatMap(i => islandLayout(i).pois); }
/** One point of interest by id (e.g. 'rumour_rock.whisper_cave'): missions use its x / z / radius. */
export function poiById(id: string): Poi | undefined { return allPois().find(p => p.id === id); }
/** The points of interest of one island. */
export function poisOf(islandId: string): Poi[] { const d = ISLANDS.find(i => i.id === islandId); return d ? islandLayout(d).pois : []; }

/** The village of an island. */
export function villageOf(islandId: string): Settlement | undefined {
  const def = ISLANDS.find(i => i.id === islandId);
  return def ? islandLayout(def).settlements[0] : undefined;
}

/** The settlement (village or hamlet) whose cleared ground contains the point, if any. */
export function settlementAt(x: number, z: number): Settlement | null {
  for (const def of ISLANDS) {
    if (islandRel(def, x, z) > 1.05) continue;
    for (const s of islandLayout(def).settlements) if (Math.hypot(x - s.x, z - s.z) <= s.radius + 2) return s;
  }
  return null;
}

/** Half the thickness of the palisade (m): walkers keep their body radius plus this from a run. */
export const FENCE_HALF = 0.3;

/** Buildings walkers cannot enter (the pier is walkable; wells, fires and fishing racks are low and ignored). */
const SOLID: ReadonlySet<BuildingKind> = new Set(['house', 'longhouse', 'tavern', 'storehouse', 'market_stall', 'watchtower', 'lighthouse', 'boat_shed', 'hut']);

/**
 * Push a walker of the given body radius out of any building footprint or tree trunk. Returns the corrected position and
 * whether anything was in the way. Buildings are oriented rectangles; trees are circles.
 */
export function pushOutOfStructures(x: number, z: number, radius = 0.5): { x: number; z: number; blocked: boolean } {
  let blocked = false;
  for (let pass = 0; pass < 2; pass++) {
    for (const def of ISLANDS) {
      if (Math.abs(x - def.x) > def.radius * 1.3 || Math.abs(z - def.z) > def.radius * 1.3) continue;
      const lay = islandLayout(def);
      for (const s of lay.settlements) {
        if (Math.hypot(x - s.x, z - s.z) > s.radius + 14) continue;
        // The palisade: a wall of logs 0.35 m thick; its gates are the gaps between runs.
        if (s.fence) for (const f of s.fence.runs) {
          const fx = f.x2 - f.x1, fz = f.z2 - f.z1, l2 = fx * fx + fz * fz || 1;
          const t = Math.max(0, Math.min(1, ((x - f.x1) * fx + (z - f.z1) * fz) / l2));
          const px = f.x1 + fx * t, pz = f.z1 + fz * t, dx = x - px, dz = z - pz, r = FENCE_HALF + radius, d = Math.hypot(dx, dz);
          if (d < r) { blocked = true; const ux = d > 1e-6 ? dx / d : -fz / Math.sqrt(l2), uz = d > 1e-6 ? dz / d : fx / Math.sqrt(l2); x = px + ux * r; z = pz + uz * r; }
        }
        for (const b of s.buildings) {
          if (!SOLID.has(b.kind)) continue;
          const dx = x - b.x, dz = z - b.z;
          if (Math.abs(dx) > Math.max(b.w, b.d) + radius || Math.abs(dz) > Math.max(b.w, b.d) + radius) continue;
          // Into the building's frame: u across the front, v front-to-back.
          const sin = Math.sin(b.yaw), cos = Math.cos(b.yaw);
          const u = dx * cos - dz * sin, v = dx * sin + dz * cos;
          const hw = b.w / 2 + radius, hd = b.d / 2 + radius;
          if (Math.abs(u) < hw && Math.abs(v) < hd) {
            blocked = true;
            // Leave through the nearest side.
            const pu = hw - Math.abs(u), pv = hd - Math.abs(v);
            let nu = u, nv = v;
            if (pu < pv) nu = Math.sign(u || 1) * hw; else nv = Math.sign(v || 1) * hd;
            x = b.x + nu * cos + nv * sin; z = b.z - nu * sin + nv * cos;
          }
        }
      }
      for (const poi of lay.pois) {
        if (Math.hypot(x - poi.x, z - poi.z) > poi.radius + 6) continue;
        for (const o of poi.solids) {
          const dx = x - o.x, dz = z - o.z, r = o.r + radius, d = Math.hypot(dx, dz);
          if (d < r) { blocked = true; const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0; x = o.x + ux * r; z = o.z + uz * r; }
        }
      }
      for (const k of lay.rocks) {
        if (!k.solid) continue;
        const dx = x - k.x, dz = z - k.z;
        if (Math.abs(dx) > k.r + radius + 0.5 || Math.abs(dz) > k.r + radius + 0.5) continue;
        const r = rockSolidR(k) + radius, d = Math.hypot(dx, dz);
        if (d < r) { blocked = true; const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0; x = k.x + ux * r; z = k.z + uz * r; }
      }
      for (const t of lay.trees) {
        const dx = x - t.x, dz = z - t.z;
        if (Math.abs(dx) > 2 || Math.abs(dz) > 2) continue;
        const r = t.r + radius, d = Math.hypot(dx, dz);
        if (d < r) {
          blocked = true;
          const ux = d > 1e-6 ? dx / d : 1, uz = d > 1e-6 ? dz / d : 0;
          x = t.x + ux * r; z = t.z + uz * r;
        }
      }
    }
  }
  return { x, z, blocked };
}
