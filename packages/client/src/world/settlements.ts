// Island settlements: the procedural low-poly buildings of every village and hamlet in the shared layout
// (shared/src/settlements.ts), dirt paths, campfire and chimney smoke, window glow at dusk, a lighthouse whose lamp sweeps
// a beam at night, and the villagers who stand about. The layout is deterministic and shared with the server, which makes
// the same buildings solid for walkers, so what you bump into is what you see.
// Optional upgrade: if /models/buildings/buildings.glb exists (tools/blender/make_buildings.py) each building is drawn
// from its Blender model, scaled to the same footprint and wall height and merged into the same meshes; fires, smoke
// and the beacon keep their places. A missing file, or a kind without a model, keeps the code-built building.
//
// Cost: all solid geometry of an island is merged into ONE vertex-coloured mesh (+1 for the glowing windows, +1 for the
// paths); fire / smoke / beacon are a handful of additive sprites. Detail scales with the graphics quality.
import * as THREE from 'three';
import {
  groundY, islandLayout, npcLook, villagerRoutine, type AtmosphereState, type Building, type BuildingKind, type IslandDef, type Path,
  type Settlement, type Villager, type VillagerRoutine,
  ConversationPlanner, hourOf, talkContext, type Speaker,
} from '@ahoy/shared';
import type { Quality } from '../state/store';
import { CHARACTER_HEIGHT, createCharacter, type Character, type Pose } from './characters';
import { NpcLoco } from './characters/npc-loco';
import type { Locomotion } from './characters/locomotion';
import { archetypeForVillager, type VillagerPost } from './characters/archetypes';
import { Mesher, hashStr } from './mesher';
import { routineFade } from './islandlife';
import { Herd, herdTargets } from './herd';

/** Farmers' cattle are switched off (the cows were removed from the world). */
const HERDS_ENABLED = false;
import { applyBuildingDetail } from './building-textures';
import { detailedBoatShed, detailedHut, detailedWell, dockExtras, stallExtras, timberBuilding } from './building-detail';
import { HAUNTED_ISLAND, ruinedBuilding } from './ruined-landing';
import type { BuildingModel, BuildingModels, BuildingSlot } from './env-models';
import { loadVillageModels, villageModelsNow } from './village-models';
import { createFolk, loadVillagerModels, villagerModel, type FolkAct } from './folk';
import { canLoadWorldModels } from './model-library';
import { SpeechBubbles } from './speech';

/** 0 = low (silhouettes only), 1 = medium (doors, windows, chimneys, props), 2 = high (rails, ladders, small details). */
export type Detail = 0 | 1 | 2;
/** Same on every quality level: graphics quality only changes how things are drawn, never what is in the world (fairness). Props (barrels, crates, boats, ladders, rails) are content, so every level builds the full set. */
export const DETAIL: Record<Quality, Detail> = { low: 2, medium: 2, high: 2 };
/** Villagers instantiated at once (nearest first) per quality. */
/** Same on every quality level: graphics quality only changes how things are drawn, never what is in the world (fairness). */
export const VILLAGER_CAP: Record<Quality, number> = { low: 34, medium: 34, high: 34 };
/** Villagers appear inside this distance (m) of the camera focus and vanish beyond the second. */
export const VILLAGER_NEAR = 140, VILLAGER_FAR = 175;

export interface Vec3 { x: number; y: number; z: number }

const WALLS = ['#d9c8a4', '#cdb48a', '#b9a07a', '#e4d6b8', '#a8794f', '#c9b08d'];
const THATCH = ['#c4a04f', '#b8944a', '#cfae5e'];
const TILES = ['#b4503a', '#a14733', '#bf5a3f'];
const PLANK = '#6a4a30', PLANK_LIGHT = '#8a6a46', STONE = '#8d887e', STONE_DARK = '#6e695f', DOOR = '#4a3220', DIRT = '#7d633f';
const AWNINGS: [string, string][] = [['#c0392b', '#f0e6d2'], ['#2e6da4', '#f0e6d2'], ['#d4a72c', '#f0e6d2'], ['#3f8a4c', '#f0e6d2']];
const CANVAS = ['#d8c9a0', '#c7b78a', '#a9b9a0', '#b9946e'];

/** Kinds whose detailed code-built recipes (building-detail.ts) are used even when buildings.glb has a model for them. Remove a kind to let its Blender model win again. */
export const CODE_DETAILED: ReadonlySet<BuildingKind> = new Set<BuildingKind>(['house', 'tavern', 'longhouse', 'storehouse', 'boat_shed', 'hut', 'well']);

const pick = <T,>(arr: readonly T[], h: number): T => arr[Math.min(arr.length - 1, Math.floor(h * arr.length))];

// ───────── Pure placement helpers (unit-tested) ─────────

/** The four corners of a building's footprint in world coordinates, going round. */
export function footprintCorners(b: Pick<Building, 'x' | 'z' | 'yaw' | 'w' | 'd'>): [number, number][] {
  const sin = Math.sin(b.yaw), cos = Math.cos(b.yaw);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([sx, sz]) => {
    const lx = (sx * b.w) / 2, lz = (sz * b.d) / 2;
    return [b.x + lx * cos + lz * sin, b.z - lx * sin + lz * cos];
  });
}

/** Ground heights under a footprint (centre + corners + edge midpoints). */
function footprintGround(b: Building): number[] {
  const c = footprintCorners(b);
  const pts: [number, number][] = [[b.x, b.z], ...c];
  for (let i = 0; i < 4; i++) { const a = c[i], d = c[(i + 1) % 4]; pts.push([(a[0] + d[0]) / 2, (a[1] + d[1]) / 2]); }
  return pts.map(([x, z]) => groundY(x, z));
}

/** Height of the floor of a building: the highest ground under it, so no slope pokes through the walls. */
export function floorY(b: Building): number {
  if (b.kind === 'dock') return 0;
  return Math.max(...footprintGround(b), 0.4);
}

/** How far the foundation pad reaches down from the floor to the lowest ground under the building (m). */
export function padDepth(b: Building): number {
  if (b.kind === 'dock') return 0;
  return Math.max(0, floorY(b) - Math.min(...footprintGround(b))) + 0.45;
}

// ───────── Building builders ─────────

export interface BuildOut {
  solid: Mesher;
  /** Windows and lamp glass: drawn with a basic material tinted dark by day, warm at night. */
  windows: Mesher;
  fires: Vec3[];
  smokes: Vec3[];
  beacons: Vec3[];
  boats: number;
}
export const newBuildOut = (): BuildOut => ({ solid: new Mesher(), windows: new Mesher(), fires: [], smokes: [], beacons: [], boats: 0 });

function marketStall(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, h = hashStr(b.id);
  const [c1, c2] = pick(AWNINGS, h);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * (b.w / 2 - 0.1), 0, sz * (b.d / 2 - 0.1), 0.12, b.h, 0.12, PLANK);
  m.box(0, 0, b.d / 2 - 0.45, b.w - 0.2, 0.9, 0.7, PLANK_LIGHT, '#a98458');
  const stripes = 6, zf = b.d / 2 + 0.35, zb = -b.d / 2;
  for (let i = 0; i < stripes; i++) {
    const xa = -b.w / 2 - 0.15 + (i / stripes) * (b.w + 0.3), xb = -b.w / 2 - 0.15 + ((i + 1) / stripes) * (b.w + 0.3);
    m.quad([xa, b.h - 0.45, zf], [xb, b.h - 0.45, zf], [xb, b.h, zb], [xa, b.h, zb], i % 2 ? c2 : c1);
  }
  if (d > 0) {
    const goods = ['#d94f3a', '#e8b73a', '#5b9b4a', '#e8dcc0', '#8a5a9a'];
    for (let i = 0; i < 5; i++) m.box(-b.w / 2 + 0.5 + i * ((b.w - 1) / 4), 0.9, b.d / 2 - 0.45, 0.32, 0.22, 0.32, goods[(i + Math.floor(h * 5)) % goods.length]);
  }
}

function watchtower(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, top = b.h - 2.6;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * (b.w / 2 - 0.2), 0, sz * (b.d / 2 - 0.2), 0.34, top, 0.34, PLANK);
  if (d > 0) for (let y = 2.2; y < top - 1; y += 2.6) {
    m.box(0, y, b.d / 2 - 0.2, b.w - 0.4, 0.16, 0.16, PLANK_LIGHT); m.box(0, y, -b.d / 2 + 0.2, b.w - 0.4, 0.16, 0.16, PLANK_LIGHT);
    m.box(b.w / 2 - 0.2, y, 0, 0.16, 0.16, b.d - 0.4, PLANK_LIGHT); m.box(-b.w / 2 + 0.2, y, 0, 0.16, 0.16, b.d - 0.4, PLANK_LIGHT);
  }
  m.box(0, top, 0, b.w + 0.9, 0.26, b.d + 0.9, PLANK_LIGHT);
  if (d > 0) for (const [rx, rz, rw, rd] of [[0, (b.d + 0.9) / 2, b.w + 0.9, 0.1], [0, -(b.d + 0.9) / 2, b.w + 0.9, 0.1], [(b.w + 0.9) / 2, 0, 0.1, b.d + 0.9], [-(b.w + 0.9) / 2, 0, 0.1, b.d + 0.9]] as const) m.box(rx, top + 0.26, rz, rw, 1.0, rd, PLANK);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.box(sx * (b.w / 2 - 0.1), top + 0.26, sz * (b.d / 2 - 0.1), 0.14, 1.9, 0.14, PLANK);
  m.pyramid(0, top + 2.1, 0, b.w + 1.4, b.d + 1.4, 1.1, pick(TILES, hashStr(b.id, 2)));
  if (d > 1) { // ladder up the front
    for (const sx of [-0.35, 0.35]) m.box(sx, 0, b.d / 2 + 0.2, 0.08, top, 0.08, PLANK);
    for (let y = 0.35; y < top; y += 0.5) m.box(0, y, b.d / 2 + 0.2, 0.7, 0.06, 0.06, PLANK_LIGHT);
  }
}

function lighthouse(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, seg = d > 0 ? 10 : 7, h = b.h, r0 = b.w * 0.55, r1 = b.w * 0.36;
  m.cyl(0, 0, 0, r0 + 0.5, r0 + 0.2, 1.3, seg, STONE);
  const bands = 4;
  for (let i = 0; i < bands; i++) {
    const y0 = 1.3 + (i / bands) * (h - 1.3), y1 = 1.3 + ((i + 1) / bands) * (h - 1.3);
    const ra = r0 + (r1 - r0) * (y0 / h), rb = r0 + (r1 - r0) * (y1 / h);
    m.cyl(0, y0, 0, ra, rb, y1 - y0, seg, i % 2 ? '#b8352c' : '#efe9dc');
  }
  m.cyl(0, h, 0, r1 + 0.9, r1 + 0.9, 0.3, seg, STONE_DARK, true);
  if (d > 1) m.cyl(0, h + 0.3, 0, r1 + 0.85, r1 + 0.85, 0.08, 12, '#2a2a2a');
  o.windows.cyl(0, h + 0.3, 0, 1.0, 1.0, 1.8, 8, '#ffffff', true);
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + 0.4; m.box(Math.cos(a) * 1.05, h + 0.3, Math.sin(a) * 1.05, 0.14, 1.8, 0.14, '#2a2a2a'); }
  m.cone(0, h + 2.1, 0, 1.55, 1.5, 8, '#b8352c');
  m.box(0, 0.05, r0 + 0.4, 0.9, 1.8, 0.1, DOOR);
  const p = m.to(0, h + 1.2, 0);
  o.beacons.push({ x: p[0], y: p[1], z: p[2] });
}

function dock(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid;
  // Deck at height b.y (0.7) over the water: the local frame's origin is sea level.
  m.box(0, b.y - 0.2, 0, b.w, 0.2, b.d, PLANK_LIGHT, '#9a7a52');
  if (d > 0) for (let z = -b.d / 2 + 0.6; z < b.d / 2; z += 1.2) m.box(0, b.y - 0.02, z, b.w + 0.2, 0.05, 0.08, PLANK);
  const posts = Math.max(3, Math.floor(b.d / 3));
  for (let i = 0; i <= posts; i++) {
    const z = -b.d / 2 + (i / posts) * b.d;
    for (const sx of [-1, 1]) m.cyl(sx * (b.w / 2 + 0.05), -2.6, z, 0.16, 0.14, 3.6 + b.y, d > 0 ? 6 : 4, PLANK);
  }
  m.cyl(0, b.y, b.d / 2 - 0.3, 0.2, 0.2, 0.5, 6, PLANK, true);
  // Moored rowboats alongside the far end of the pier.
  for (let k = 0; k < 2; k++) {
    const side = k ? -1 : 1, bx = side * (b.w / 2 + 1.5), bz = b.d * (k ? 0.12 : 0.3);
    m.box(bx, -0.18, bz, 1.4, 0.55, 3.6, k ? '#7a4a2a' : '#3f6a8a', '#2a1c12');
    m.box(bx, -0.1, bz + 2.0, 0.9, 0.4, 0.8, k ? '#7a4a2a' : '#3f6a8a', '#2a1c12');
    if (d > 0) m.box(bx, 0.15, bz, 1.0, 0.06, 0.5, PLANK_LIGHT);
  }
}

function tent(b: Building, o: BuildOut): void {
  const c = pick(CANVAS, hashStr(b.id));
  o.solid.gable(0, 0, 0, b.w, b.d, b.h, 0.05, c, '#6a5a40');
}

function fishingRack(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid;
  for (const sx of [-1, 1]) m.box(sx * (b.w / 2), 0, 0, 0.16, b.h, 0.16, PLANK);
  m.box(0, b.h - 0.25, 0, b.w, 0.1, 0.1, PLANK_LIGHT);
  if (d > 0) for (let i = 0; i < 7; i++) m.box(-b.w / 2 + 0.4 + i * ((b.w - 0.8) / 6), b.h - 0.85, 0, 0.1, 0.55, 0.03, i % 2 ? '#aab4bd' : '#c9d2d8');
  if (d > 1) m.quad([-b.w / 2, b.h - 0.3, 0.05], [b.w / 2, b.h - 0.3, 0.05], [b.w / 2, 0.6, 0.05], [-b.w / 2, 0.6, 0.05], '#8a7a55');
}

function campfire(b: Building, o: BuildOut, d: Detail): void {
  const m = o.solid, n = d > 0 ? 8 : 6;
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; m.box(Math.cos(a) * 0.7, 0, Math.sin(a) * 0.7, 0.3, 0.22, 0.3, STONE_DARK, STONE); }
  m.box(0, 0.05, 0, 1.0, 0.14, 0.14, '#3a2a1c'); m.box(0, 0.05, 0, 0.14, 0.14, 1.0, '#3a2a1c');
  if (d > 0) m.box(0, 0.18, 0, 0.8, 0.12, 0.12, '#2a1c12');
  const p = m.to(0, 0.45, 0);
  o.fires.push({ x: p[0], y: p[1], z: p[2] });
  o.smokes.push({ x: p[0], y: p[1] + 0.4, z: p[2] });
}

// ───────── Blender models (optional) ─────────

/** Whether the code gives this building a chimney (and its smoke): some houses, every tavern and longhouse. */
export function hasChimney(b: Pick<Building, 'id' | 'kind'>): boolean {
  if (b.kind !== 'house' && b.kind !== 'tavern' && b.kind !== 'longhouse') return false;
  return hashStr(b.id) < (b.kind === 'house' ? 0.55 : 1);
}

/** The key of a building's models in buildings.glb: houses have a set per roof type. */
export function buildingModelKey(b: Pick<Building, 'kind' | 'roof'>): string {
  return b.kind === 'house' ? `house_${b.roof === 'tile' ? 'tile' : 'thatch'}` : b.kind;
}

/** The model variant for a building (stable per building id), or null when there is none for its kind. */
export function pickBuildingModel(models: BuildingModels | null | undefined, b: Pick<Building, 'id' | 'kind' | 'roof'>): BuildingModel | null {
  const list = models?.get(buildingModelKey(b));
  if (!list?.length) return null;
  return list[Math.min(list.length - 1, Math.floor(hashStr(b.id, 9) * list.length))];
}

/** Scale from a model's own size to a building's footprint and wall height (a dock keeps its height: the deck is at b.y). */
export function modelScale(model: Pick<BuildingModel, 'w' | 'd' | 'h'>, b: Pick<Building, 'kind' | 'w' | 'd' | 'h'>): { sx: number; sy: number; sz: number } {
  return { sx: b.w / model.w, sy: b.kind === 'dock' ? 1 : b.h / model.h, sz: b.d / model.d };
}

const _tint = new THREE.Color();
/** The colour a tinted model part gets on this building: the same picks as the code-built building. */
export function slotTint(slot: BuildingSlot, b: Building): THREE.Color | undefined {
  switch (slot) {
    case 'wall': return _tint.set(b.kind === 'storehouse' || b.kind === 'boat_shed' ? PLANK_LIGHT : pick(WALLS, hashStr(b.id, 1)));
    case 'roof':
      if (b.kind === 'watchtower') return _tint.set(pick(TILES, hashStr(b.id, 2)));
      if (b.kind === 'well') return _tint.set(pick(TILES, hashStr(b.id)));
      return _tint.set(b.roof === 'tile' ? pick(TILES, hashStr(b.id, 2)) : b.roof === 'thatch' ? pick(THATCH, hashStr(b.id, 2)) : PLANK);
    case 'canvas': return _tint.set(pick(CANVAS, hashStr(b.id)));
    case 'awning1': return _tint.set(pick(AWNINGS, hashStr(b.id))[0]);
    case 'awning2': return _tint.set(pick(AWNINGS, hashStr(b.id))[1]);
    default: return undefined;
  }
}

/** Append a building's model to the outputs (the meshers' local frame must already be placed on the building). */
export function placeBuildingModel(model: BuildingModel, b: Building, d: Detail, o: BuildOut): void {
  const { sx, sy, sz } = modelScale(model, b);
  const chimney = hasChimney(b);
  for (const part of model.parts) {
    if (part.detail > d) continue;
    if (part.slot === 'chimney' && !chimney) continue;
    (part.slot === 'window' ? o.windows : o.solid).addTriangles(part.pos, part.col, sx, sy, sz, slotTint(part.slot, b));
  }
}

/** The code-built building (no foundation pad): boxes, roofs and props, plus its fires, smoke and beacon points. */
function proceduralBuilding(b: Building, d: Detail, o: BuildOut, ruined = false): void {
  if (ruined && ruinedBuilding(b, d, o)) return;   // Whisper Steps: the landing has fallen into ruin
  switch (b.kind) {
    case 'house': case 'tavern': case 'longhouse': case 'storehouse': timberBuilding(b, o, d); break;
    case 'boat_shed': detailedBoatShed(b, o, d); break;
    case 'market_stall': marketStall(b, o, d); stallExtras(b, o, d); break;
    case 'watchtower': watchtower(b, o, d); break;
    case 'lighthouse': lighthouse(b, o, d); break;
    case 'dock': dock(b, o, d); dockExtras(b, o, d); o.boats += 2; break;
    case 'well': detailedWell(b, o, d); break;
    case 'hut': detailedHut(b, o, d); break;
    case 'tent': tent(b, o); break;
    case 'fishing_rack': fishingRack(b, o, d); break;
    case 'campfire': campfire(b, o, d); break;
  }
}

/**
 * Append one building to the outputs. `x, z` are island-local; the foundation pad is added for solid kinds.
 * With `models`, a building whose kind has a Blender model is drawn from it; its fires, smoke and beacon points still
 * come from the code-built recipe, so effects, lamps and tests see the same places either way.
 */
export function buildBuilding(b: Building, def: IslandDef, d: Detail, o: BuildOut, models?: BuildingModels | null): void {
  const fy = floorY(b);
  const lx = b.x - def.x, lz = b.z - def.z, by = b.kind === 'dock' ? 0 : fy;
  o.solid.base(lx, by, lz, b.yaw);
  o.windows.base(lx, by, lz, b.yaw);
  // Foundation pad: a stone-and-earth block from the lowest ground up to the floor, a little wider than the building.
  if (b.kind !== 'dock' && b.kind !== 'tent' && b.kind !== 'campfire' && b.kind !== 'fishing_rack') {
    const pd = padDepth(b);
    if (pd > 0.1) o.solid.box(0, -pd + 0.02, 0, b.w + 0.7, pd, b.d + 0.7, DIRT, STONE_DARK);
  }
  const ruined = def.id === HAUNTED_ISLAND;
  const model = ruined || CODE_DETAILED.has(b.kind) ? null : pickBuildingModel(models, b);
  if (!model) { proceduralBuilding(b, d, o, ruined); return; }
  // Effects from the recipe (built into a scratch output that is thrown away), geometry from the model.
  const scratch = newBuildOut();
  scratch.solid.base(lx, by, lz, b.yaw); scratch.windows.base(lx, by, lz, b.yaw);
  proceduralBuilding(b, d, scratch);
  o.fires.push(...scratch.fires); o.smokes.push(...scratch.smokes); o.beacons.push(...scratch.beacons); o.boats += scratch.boats;
  placeBuildingModel(model, b, d, o);
}

// ───────── Paths ─────────

/** Ground-hugging dirt ribbons along each path; only the parts over dry land are drawn. */
export function buildPaths(def: IslandDef, paths: readonly Path[], step = 1.8): Mesher {
  const m = new Mesher();
  for (const p of paths) {
    // Resample the polyline (a smooth quadratic through its three points when there is a bend).
    const pts: { x: number; z: number }[] = [];
    const P = p.points;
    const segs = Math.max(2, Math.ceil(Math.hypot(P[P.length - 1].x - P[0].x, P[P.length - 1].z - P[0].z) / step));
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      if (P.length >= 3) pts.push({ x: (1 - t) * (1 - t) * P[0].x + 2 * (1 - t) * t * P[1].x + t * t * P[2].x, z: (1 - t) * (1 - t) * P[0].z + 2 * (1 - t) * t * P[1].z + t * t * P[2].z });
      else pts.push({ x: P[0].x + (P[P.length - 1].x - P[0].x) * t, z: P[0].z + (P[P.length - 1].z - P[0].z) * t });
    }
    const hw = p.width / 2;
    const edge = pts.map((q, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      const nx = -dz / l, nz = dx / l;
      const L = { x: q.x + nx * hw, z: q.z + nz * hw }, R = { x: q.x - nx * hw, z: q.z - nz * hw };
      return { L, R, ok: [q, L, R].every(v => groundY(v.x, v.z) > 0.35) };
    });
    for (let i = 0; i + 1 < edge.length; i++) {
      const a = edge[i], b = edge[i + 1];
      if (!a.ok || !b.ok) continue;
      const v = (pt: { x: number; z: number }): [number, number, number] => [pt.x - def.x, groundY(pt.x, pt.z) + 0.07, pt.z - def.z];
      const shade = i % 2 ? '#8a6f48' : '#7d633f';
      // Counter-clockwise seen from above (+Y): L→R is the ribbon's width direction.
      m.rawTri(v(a.L), v(b.L), v(a.R), shade).rawTri(v(a.R), v(b.L), v(b.R), shade);
    }
  }
  return m;
}

// ───────── Whole-island geometry ─────────

export interface IslandBuildings {
  solid: THREE.BufferGeometry;
  windows: THREE.BufferGeometry;
  paths: THREE.BufferGeometry;
  fires: Vec3[];
  smokes: Vec3[];
  beacons: Vec3[];
  triangles: number;
  buildings: number;
  /** How many of the buildings were drawn from a Blender model. */
  modelled: number;
}

export function buildIslandBuildings(def: IslandDef, quality: Quality, models?: BuildingModels | null): IslandBuildings {
  const d = DETAIL[quality];
  const lay = islandLayout(def);
  const out = newBuildOut();
  let n = 0, modelled = 0;
  for (const s of lay.settlements) for (const b of s.buildings) { buildBuilding(b, def, d, out, models); n++; if (def.id !== HAUNTED_ISLAND && !CODE_DETAILED.has(b.kind) && pickBuildingModel(models, b)) modelled++; }
  const paths = buildPaths(def, lay.paths);
  // Chimney smoke is a medium+ luxury; campfires and the beacon always glow.
  return {
    solid: out.solid.toGeometry(), windows: out.windows.toGeometry(), paths: paths.toGeometry(),
    fires: out.fires, smokes: d > 0 ? out.smokes : out.smokes.filter((_, i) => i < out.fires.length), beacons: out.beacons,
    triangles: out.solid.triangles + out.windows.triangles + paths.triangles, buildings: n, modelled,
  };
}

// ───────── Effects: fire, smoke, beacon ─────────

let glowTex: THREE.DataTexture | null = null;
/** A soft radial blob (white, alpha falling off), generated without a canvas. */
export function glowTexture(): THREE.DataTexture {
  if (glowTex) return glowTex;
  const N = 32, data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (x + 0.5) / N * 2 - 1, dy = (y + 0.5) / N * 2 - 1, r = Math.min(1, Math.hypot(dx, dy));
    const a = Math.pow(1 - r, 2);
    const i = (y * N + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = Math.round(a * 255);
  }
  glowTex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  glowTex.needsUpdate = true;
  return glowTex;
}

interface FxState { fires: THREE.Sprite[]; smoke: { s: THREE.Sprite; base: Vec3; phase: number }[]; beacon: { glow: THREE.Sprite; beams: THREE.Mesh[]; pos: Vec3 }[] }

/** Daylight 0..1 from the atmosphere (1 = full day); falls back to day when the atmosphere is off. */
export function currentDaylight(): number {
  const a = (typeof window !== 'undefined' ? (window as unknown as { __ahoyAtmo?: { state?: { daylight?: number } } }).__ahoyAtmo : undefined);
  const d = a?.state?.daylight;
  return typeof d === 'number' && Number.isFinite(d) ? Math.max(0, Math.min(1, d)) : 1;
}

const smooth = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// ───────── Villagers ─────────

interface VillagerProps { lantern: THREE.Group | null; mug: THREE.Mesh | null }
/** What the crowd needs of a body: the code-built Character, or a world model (world/folk.ts) behind the same calls. */
type VillagerBody = Pick<Character, 'root' | 'setPose' | 'update' | 'dispose'> & { model?: boolean; setLookTarget?(relYaw: number | null, relPitch?: number, distance?: number): void; setLocomotion?(l: Locomotion | null): void };
interface VillagerSlot {
  id: string; v: Villager; settlement: Settlement; index: number;
  char: VillagerBody | null; y: number; pose: Pose; scale: number;
  /** Where the villager stands now (moves toward the routine's spot), and the 0..1 fade of their presence. */
  x: number; z: number; yaw: number; fade: number; props: VillagerProps | null;
  /** Distance-driven walk with ground-planted feet (characters/npc-loco.ts). */
  loco?: NpcLoco;
  /** A farmer's cattle (herd.ts) and when to next try creating them. */
  herd?: Herd; herdTry?: number;
}

/** Where a villager's household spot is: the tavern's staff become tavern keepers, the hall's resident a priest (archetypes.ts). */
function villagerPost(s: VillagerSlot): VillagerPost | undefined {
  let best: VillagerPost | undefined, bestD = Infinity;
  for (const b of s.settlement.buildings) {
    if (b.kind !== 'tavern' && b.kind !== 'longhouse') continue;
    // The staff stand by the door: half a depth plus ~2 m out, up to ~2.4 m along the front (shared/settlements.ts `beside`).
    const d = Math.hypot(b.x - s.v.x, b.z - s.v.z), reach = Math.hypot(b.d / 2 + 2.1, 2.6) + 0.3;
    if (d < reach && d < bestD) { bestD = d; best = b.kind === 'tavern' ? 'tavern' : 'hall'; }
  }
  return best;
}

const ROLE_POSE: Record<Villager['role'], Pose> = { villager: 'idle', merchant: 'trade', fisher: 'haul', guard: 'idle', child: 'cheer', elder: 'wave', farmer: 'idle' };

/** The pose a villager takes (some residents work instead of idling, deterministic by id). */
export function villagerPose(id: string, role: Villager['role']): Pose {
  if (role === 'villager') return hashStr(id) < 0.4 ? 'work' : hashStr(id) < 0.6 ? 'wave' : 'idle';
  return ROLE_POSE[role];
}

/** The pose for what a villager is doing right now (the shared routine's activity). Pure. */
export function activityPose(id: string, role: Villager['role'], activity: VillagerRoutine['activity']): Pose {
  switch (activity) {
    case 'trade': return 'trade';
    case 'guard': case 'herd': return 'idle';
    case 'drink': case 'rest': return 'idle';
    case 'play': return 'cheer';
    case 'chat': return hashStr(id, 7) < 0.5 ? 'wave' : 'idle';
    case 'work': return role === 'child' ? 'cheer' : role === 'fisher' ? 'haul' : 'work';
    default: return villagerPose(id, role);
  }
}

/** What a world-model villager does for each pose (their clips: Idle, Walk, Run, LookAround, Attack). Pure. */
export function poseAct(pose: Pose): FolkAct {
  switch (pose) {
    case 'walk': return 'walk';
    case 'run': return 'run';
    case 'wave': case 'trade': case 'cheer': case 'work': return 'look';
    default: return 'idle';
  }
}

/** A villager drawn from their world model, or null while the models are not loaded (or cannot load). */
function modelBody(id: string, role: Villager['role']): VillagerBody | null {
  const fig = createFolk(villagerModel(id, role), hashStr(id, 5));
  if (!fig) return null;
  return { root: fig.root, model: true, setPose: p => fig.setAct(poseAct(p)), update: (dt, t) => fig.update(dt, t), dispose: () => fig.dispose() };
}

/** Villagers walk to their post at this pace (m/s). */
export const VILLAGER_WALK = 1.4;

/** Step a position toward a target at `speed`; returns the new position and whether it moved. Pure. */
export function stepToward(x: number, z: number, tx: number, tz: number, speed: number, dt: number): { x: number; z: number; moved: boolean } {
  const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
  if (d < 0.08) return { x: tx, z: tz, moved: false };
  // A huge jump (a first sighting, the clock was set) snaps instead of striding across the island.
  if (d > 90) return { x: tx, z: tz, moved: false };
  const step = Math.min(d, speed * dt);
  return { x: x + (dx / d) * step, z: z + (dz / d) * step, moved: true };
}

let lanternGeo: THREE.BufferGeometry | null = null, lanternMat: THREE.MeshBasicMaterial | null = null, mugGeo: THREE.BufferGeometry | null = null, mugMat: THREE.MeshStandardMaterial | null = null;
function makeLantern(): THREE.Group {
  lanternGeo ??= new THREE.BoxGeometry(0.12, 0.18, 0.12);
  lanternMat ??= new THREE.MeshBasicMaterial({ color: '#ffdf8a' });
  const g = new THREE.Group();
  const body = new THREE.Mesh(lanternGeo, lanternMat); body.userData.skipAutoShadow = true;
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ffd27a', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.8 }));
  glow.scale.setScalar(1.3);
  g.add(body, glow);
  g.position.set(0.34, 0.92, 0.2); // approximate hand height; the characters' hands are not tracked
  return g;
}
function makeMug(): THREE.Mesh {
  mugGeo ??= new THREE.CylinderGeometry(0.045, 0.04, 0.1, 6);
  mugMat ??= new THREE.MeshStandardMaterial({ color: '#8a6a3a', roughness: 0.8 });
  const m = new THREE.Mesh(mugGeo, mugMat);
  m.position.set(0.3, 1.08, 0.26); m.userData.skipAutoShadow = true;
  return m;
}

export class VillagerCrowd {
  private slots: VillagerSlot[] = [];
  private nCreated = 0;
  private sky: AtmosphereState | null = null;
  /** Villagers standing near each other talk, and greet whoever walks up (shared conversations.ts). */
  readonly talk: ConversationPlanner;
  private readonly speech = new SpeechBubbles();
  constructor(private group: THREE.Group, private def: IslandDef, settlements: readonly Settlement[], private quality: Quality) {
    this.talk = new ConversationPlanner(`village:${def.id}`);
    group.add(this.speech.group);
    for (const s of settlements) s.villagers.forEach((v, i) => {
      const id = `${s.id}.v${i}`;
      this.slots.push({ id, v, settlement: s, index: i, char: null, y: groundY(v.x, v.z), pose: villagerPose(id, v.role), scale: v.role === 'child' ? 0.64 : 1, x: v.x, z: v.z, yaw: v.yaw, fade: 1, props: null });
    });
    // The villagers' models arrive a moment later (or never): the code-built figures already out are sent home and
    // come back as models, two per frame like any other arrival.
    if (canLoadWorldModels()) void loadVillagerModels().then(() => { if (!this.disposed) for (const s of this.slots) if (s.char && !s.char.model) this.remove(s); });
  }
  private disposed = false;
  get active(): number { return this.slots.filter(s => s.char).length; }
  get total(): number { return this.slots.length; }
  /** Villagers out and about right now (present in the current routine, fully or partly faded in). */
  get out(): number { return this.slots.filter(s => s.fade > 0.02).length; }

  private routineOf(s: VillagerSlot): VillagerRoutine | null {
    return this.sky ? villagerRoutine(s.settlement, s.v, s.index, this.sky) : null;
  }

  update(dt: number, t: number, focus: THREE.Vector3, sky?: AtmosphereState | null): void {
    const firstSky = !this.sky && !!sky;
    this.sky = sky ?? null;
    const cap = VILLAGER_CAP[this.quality];
    if (cap === 0 && this.active === 0) return;
    const dist = (s: VillagerSlot) => Math.hypot(s.x - focus.x, s.z - focus.z);
    // The routines first, so a villager whose time has come to go indoors fades out before they are removed.
    const routines = new Map<VillagerSlot, VillagerRoutine | null>();
    for (const s of this.slots) {
      const near = dist(s) < VILLAGER_FAR + 40;
      if (!near && !s.char) {
        // Out of sight: keep the slot where it will be (no walking), so it is right when you come back.
        const r = this.routineOf(s);
        if (r) { s.x = r.x; s.z = r.z; s.yaw = r.yaw; s.fade = r.present ? 1 : 0; }
        continue;
      }
      const r = this.routineOf(s);
      routines.set(s, r);
      if (firstSky && r) { s.x = r.x; s.z = r.z; s.yaw = r.yaw; s.fade = r.present ? 1 : 0; }
    }
    for (const s of this.slots) if (s.char && (cap === 0 || dist(s) > VILLAGER_FAR)) this.remove(s);
    if (cap > 0) {
      let active = this.active, created = 0;
      const near = this.slots.filter(s => !s.char && dist(s) < VILLAGER_NEAR && (s.fade > 0.02 || routines.get(s)?.present !== false)).sort((a, b) => dist(a) - dist(b));
      for (const s of near) { if (active >= cap || created >= 2) break; this.add(s); active++; created++; }
    }
    for (const s of this.slots) {
      if (!s.char) continue;
      const r = routines.get(s) ?? null;
      const present = r ? r.present : true;
      s.fade = routineFade(s.fade, present, dt);
      if (!present && s.fade <= 0.02) { s.fade = 0; this.remove(s); continue; }
      let pose = s.pose;
      if (r) {
        const m = stepToward(s.x, s.z, r.x, r.z, VILLAGER_WALK, dt);
        s.x = m.x; s.z = m.z;
        if (m.moved) { s.yaw = Math.atan2(r.x - s.x, r.z - s.z); pose = 'walk'; }
        else {
          // Standing: turned the way the routine says, or toward whoever they are talking to.
          const to = this.talk.facing(s.id);
          const want = to && Math.hypot(to.x - s.x, to.z - s.z) > 0.2 ? Math.atan2(to.x - s.x, to.z - s.z) : r.yaw;
          const dy = Math.atan2(Math.sin(want - s.yaw), Math.cos(want - s.yaw)); s.yaw += dy * Math.min(1, dt * 4);
          pose = to ? 'idle' : activityPose(s.id, s.v.role, r.activity);
        }
        this.setProps(s, r);
      }
      s.y = Math.max(groundY(s.x, s.z), 0.2);
      const e = s.fade * s.fade * (3 - 2 * s.fade);
      s.char.root.position.set(s.x - this.def.x, s.y, s.z - this.def.z);
      s.char.root.rotation.y = s.yaw;
      s.char.root.scale.setScalar(s.scale * (0.001 + 0.999 * e));
      s.char.root.visible = e > 0.01;
      if (pose !== s.pose) { s.pose = pose; s.char.setPose(pose); }
      if (s.char.setLookTarget) {   // standing villagers glance toward the player when near (clamped neck turn)
        const dx = focus.x - s.x, dz = focus.z - s.z, rel = Math.atan2(Math.sin(Math.atan2(dx, dz) - s.yaw), Math.cos(Math.atan2(dx, dz) - s.yaw));
        s.char.setLookTarget(pose === 'walk' ? null : rel, 0, Math.hypot(dx, dz));
      }
      // The reference walk: phase by distance so the feet plant, ground-following feet on slopes (characters/npc-loco.ts).
      (s.loco ??= new NpcLoco((x, z) => Math.max(groundY(x, z), 0.2))).apply(s.char, s.x, s.z, s.y, s.yaw, pose === 'walk' ? VILLAGER_WALK : 0, dt, s.scale);
      s.char.update(dt, t);
    }
    this.tendHerds(dt, t, focus, cap, routines);
    this.converse(dt, focus);
  }

  /** Farmers' cattle: follow the farmer out to pasture, graze about them, and are penned behind the house when the farmer is in. */
  private tendHerds(dt: number, t: number, focus: THREE.Vector3, cap: number, routines: Map<VillagerSlot, VillagerRoutine | null>): void {
    // Cows are removed from the game: no herd is ever created (herd.ts is kept for when they return).
    if (HERDS_ENABLED) for (const s of this.slots) {
      if (s.v.role !== 'farmer') continue;
      const d = Math.hypot(s.x - focus.x, s.z - focus.z);
      if (cap === 0 || d > VILLAGER_FAR) { s.herd?.dispose(); s.herd = undefined; continue; }
      if (!s.herd) {
        if (d > VILLAGER_NEAR || t < (s.herdTry ?? 0)) continue;
        s.herdTry = t + 1.5;
        s.herd = new Herd(this.group, { x: this.def.x, z: this.def.z }, hashStr(s.id, 11));
      }
      if (s.herd.count === 0) { s.herd.ensure({ x: s.x, z: s.z }); if (s.herd.count === 0) continue; }
      const r = routines.get(s);
      const out = !!r && r.present && r.activity === 'herd';
      s.herd.update(dt, t, herdTargets(s.settlement, s.v, { x: s.x, z: s.z }, out, t));
    }
  }

  /** Run the village's conversations and float what is being said over the speakers' heads. */
  private converse(dt: number, focus: THREE.Vector3): void {
    const sky = this.sky;
    if (!sky) { this.speech.show([], () => null); return; }
    const speakers: Speaker[] = [];
    const out = new Map<string, VillagerSlot>();
    for (const s of this.slots) {
      if (!s.char || s.fade < 0.95) continue;
      out.set(s.id, s);
      speakers.push({ id: s.id, x: s.x, z: s.z, kind: s.v.role, free: s.pose !== 'walk' });
    }
    this.talk.update(dt, speakers, talkContext('village', hourOf(sky), sky.rain, sky.storm, this.def.id), { x: focus.x, z: focus.z });
    this.speech.show(this.talk.lines(), id => {
      const s = out.get(id);
      return s ? { x: s.x - this.def.x, y: s.y + VillagerCrowd.heightOf(s.v.role) + 0.25, z: s.z - this.def.z } : null;
    });
  }

  /** The lantern a villager carries after dark and the mug of an evening drinker. */
  private setProps(s: VillagerSlot, r: VillagerRoutine): void {
    const want = { lantern: r.lamp && r.activity !== 'drink', mug: r.activity === 'drink' };
    const props = s.props ??= { lantern: null, mug: null };
    if (want.lantern && !props.lantern) { props.lantern = makeLantern(); s.char!.root.add(props.lantern); }
    if (!want.lantern && props.lantern) { props.lantern.removeFromParent(); props.lantern = null; }
    if (want.mug && !props.mug) { props.mug = makeMug(); s.char!.root.add(props.mug); }
    if (!want.mug && props.mug) { props.mug.removeFromParent(); props.mug = null; }
  }

  private add(s: VillagerSlot): void {
    const role = s.v.role === 'merchant' ? 'merchant' : 'npc_sailor';
    const char: VillagerBody = modelBody(s.id, s.v.role) ?? createCharacter({ look: npcLook(s.id, role), role, owner: s.v.role === 'merchant' ? 'merchant' : 'npc', quality: this.quality });
    char.root.position.set(s.x - this.def.x, s.y, s.z - this.def.z);
    char.root.rotation.y = s.yaw;
    char.root.scale.setScalar(s.scale);
    char.setPose(s.pose);
    this.group.add(char.root);
    s.char = char; this.nCreated++;
  }

  private remove(s: VillagerSlot): void {
    if (s.props) { s.props.lantern?.removeFromParent(); s.props.mug?.removeFromParent(); s.props = null; }
    s.char?.dispose(); s.char = null;
  }

  dispose(): void { this.disposed = true; this.speech.dispose(); for (const s of this.slots) { this.remove(s); s.herd?.dispose(); s.herd = undefined; } }
  get created(): number { return this.nCreated; }
  /** Standing height of a villager (m) — children are smaller. */
  static heightOf(role: Villager['role']): number { return CHARACTER_HEIGHT * (role === 'child' ? 0.64 : 1); }
}

// ───────── The island's settlement layer ─────────

export interface SettlementView {
  group: THREE.Group;
  /** `ctx.sky` runs the villagers' daily routines; `ctx.wind` (unit x/z, strength 0..1) blows the smoke downwind. */
  update(t: number, dt: number, focus: THREE.Vector3, daylight: number, ctx?: { sky?: AtmosphereState | null; wind?: { x: number; z: number; strength: number } }): void;
  /** Materials that darken when it rains (buildings and paths). */
  wetMaterials: THREE.MeshStandardMaterial[];
  dispose(): void;
  stats: { triangles: number; buildings: number; fires: number; smokes: number; beacons: number; villagers: number; modelled: number };
  crowd: VillagerCrowd;
}

/** Build the meshes, effects and villagers of one island (island-local coordinates; the caller positions the group). */
export function buildSettlementView(def: IslandDef, quality: Quality, models: BuildingModels | null | undefined = villageModelsNow()): SettlementView {
  const b = buildIslandBuildings(def, quality, models ?? null);
  const haunted = def.id === HAUNTED_ISLAND;   // Old Hesper's fire burns low and pale blue
  const group = new THREE.Group();
  group.name = `settlements:${def.id}`;

  const solid = new THREE.Mesh(b.solid, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
  solid.castShadow = quality !== 'low'; solid.receiveShadow = true; solid.userData.skipAutoShadow = true;
  const winMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: '#3a4a5c' });
  const windows = new THREE.Mesh(b.windows, winMat);
  windows.userData.skipAutoShadow = true;
  const pathMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const solidMat = solid.material as THREE.MeshStandardMaterial;
  applyBuildingDetail(solidMat, quality);   // shared grain / plaster / thatch / shingle detail (a no-op without a canvas)
  const paths = new THREE.Mesh(b.paths, pathMat);
  paths.receiveShadow = true; paths.userData.skipAutoShadow = true;
  group.add(solid, windows, paths);

  const fx: FxState = { fires: [], smoke: [], beacon: [] };
  const tex = glowTexture();
  const fireMat = new THREE.SpriteMaterial({ map: tex, color: haunted ? '#8fd4ff' : '#ff9a3c', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const smokeMat = new THREE.SpriteMaterial({ map: tex, color: '#b9b4ac', transparent: true, depthWrite: false, opacity: 0.35 });
  const lampMat = new THREE.SpriteMaterial({ map: tex, color: '#ffe9a8', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  const beamMat = new THREE.MeshBasicMaterial({ color: '#fff1c0', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  for (const f of b.fires) {
    const s = new THREE.Sprite(fireMat); s.position.set(f.x, f.y + 0.2, f.z); s.scale.setScalar(2.2); fx.fires.push(s); group.add(s);
  }
  b.smokes.forEach((p, i) => {
    for (let k = 0; k < (quality === 'high' ? 3 : 2); k++) {
      const s = new THREE.Sprite(smokeMat); s.position.set(p.x, p.y, p.z); s.scale.setScalar(0.6); s.visible = false;
      fx.smoke.push({ s, base: p, phase: (k / 3 + i * 0.37) % 1 }); group.add(s);
    }
  });
  for (const p of b.beacons) {
    const glow = new THREE.Sprite(lampMat); glow.position.set(p.x, p.y, p.z); glow.scale.setScalar(9); glow.visible = false; group.add(glow);
    const beams: THREE.Mesh[] = [];
    for (let k = 0; k < 2; k++) {
      // A long cone lying along +Z from the lamp; two of them back to back sweep round.
      const geo = new THREE.CylinderGeometry(6, 0.25, 150, 10, 1, true).rotateX(Math.PI / 2).translate(0, 0, 75).rotateY(k * Math.PI);
      const beam = new THREE.Mesh(geo, beamMat); beam.position.set(p.x, p.y, p.z); beam.visible = false; beam.userData.skipAutoShadow = true; beam.frustumCulled = false; beams.push(beam); group.add(beam);
    }
    fx.beacon.push({ glow, beams, pos: p });
  }

  const crowd = new VillagerCrowd(group, def, islandLayout(def).settlements, quality);
  const dayCol = new THREE.Color('#3a4a5c'), nightCol = new THREE.Color('#ffd27a');
  const world = new THREE.Vector3();
  const away = new THREE.Vector3(1e9, 0, 1e9);

  const stats = { triangles: b.triangles, buildings: b.buildings, fires: b.fires.length, smokes: fx.smoke.length, beacons: b.beacons.length, villagers: crowd.total, modelled: b.modelled };
  let disposed = false;
  // Models still loading: the code-built village is on screen now; swap its geometry when the file arrives. Fires, smoke
  // and the beacon do not move (they come from the same recipe either way).
  if (models === undefined) void loadVillageModels().then(m => {
    if (!m || disposed) return;
    const nb = buildIslandBuildings(def, quality, m);
    solid.geometry.dispose(); windows.geometry.dispose();
    solid.geometry = nb.solid; windows.geometry = nb.windows;
    nb.paths.dispose();
    stats.triangles = nb.triangles; stats.modelled = nb.modelled;
  });

  return {
    group, crowd, wetMaterials: [solidMat, pathMat],
    stats,
    update(t, dt, focus, daylight, ctx) {
      group.getWorldPosition(world);
      const near = Math.hypot(world.x - focus.x, world.z - focus.z) < def.radius * 3.2;
      if (!near) { crowd.update(dt, t, away, ctx?.sky); return; }
      const wind = ctx?.wind ?? { x: 0.8, z: 0.3, strength: 0.3 };
      const night = 1 - smooth(0.12, 0.6, daylight);
      winMat.color.copy(dayCol).lerp(nightCol, night);
      fireMat.opacity = 0.55 + 0.45 * night;
      for (let i = 0; i < fx.fires.length; i++) {
        const s = fx.fires[i], f = 0.82 + 0.18 * Math.sin(t * 11 + i * 2.1) * Math.sin(t * 7.3 + i);
        s.scale.setScalar(2.2 * f * (0.8 + 0.5 * night) * (haunted ? 0.42 : 1));
      }
      for (const m of fx.smoke) {
        const k = (t * 0.28 + m.phase) % 1;
        m.s.visible = true;
        // Smoke leans downwind: the stronger the wind, the flatter and longer the plume.
        const lean = 1.4 + 9 * wind.strength;
        m.s.position.set(m.base.x + wind.x * k * lean, m.base.y + k * (4.5 - 2 * wind.strength), m.base.z + wind.z * k * lean);
        m.s.scale.setScalar(0.6 + k * 2.6);
        // Fade in and out: opacity is shared, so shrink instead of fading out per sprite.
        if (k > 0.85) m.s.scale.multiplyScalar((1 - k) / 0.15);
      }
      for (const bc of fx.beacon) {
        bc.glow.visible = night > 0.05;
        bc.glow.scale.setScalar(7 + 2 * Math.sin(t * 2));
        lampMat.opacity = Math.min(1, night * 1.2);
        beamMat.opacity = 0.2 * night;
        bc.beams.forEach((beam, k) => { beam.visible = night > 0.05; beam.rotation.y = t * 0.55 + k * Math.PI; });
      }
      crowd.update(dt, t, focus, ctx?.sky);
    },
    dispose() {
      disposed = true;
      crowd.dispose();
      for (const o of [solid, windows, paths]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
      for (const m of [fireMat, smokeMat, lampMat, beamMat]) m.dispose();
      for (const bc of fx.beacon) for (const bm of bc.beams) bm.geometry.dispose();
      group.removeFromParent();
    },
  };
}

export type { BuildingKind };
