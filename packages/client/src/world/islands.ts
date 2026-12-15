// Islands: every ISLAND in the shared world definition (shared/src/islands.ts) as a vertex-coloured heightfield
// built from the SAME groundY() the server uses for shores, collision and diving, so the beach you see is the beach
// the rules judge. Also: a turquoise shallows ring, an animated shoreline foam ring, instanced rocks, the forest
// (world/forest.ts) and the village, hamlets, paths and villagers (world/settlements.ts).
// Optional upgrade: if /models/islands/<id>.<quality>.glb (or <id>.glb) exists (tools/blender/make_island.py) it replaces
// the procedural terrain and boulders for that island; a missing file is ignored silently. The model's terrain has the
// same grid and heights; the forest and the village are still drawn by the game on top of it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ISLANDS, groundY, noise2, shoreRadius, islandRel, landDetail, islandLayout, gravelField, type IslandDef, type Rock } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { buildForest, type ForestView } from './forest';
import { buildSettlementView, type SettlementView } from './settlements';
import { buildPoiView, type PoiView } from './poi-props';
import { buildIslandExtras, type IslandExtra } from './island-extras';
import { IslandWeatherFx } from './islandweather';
import { currentSky, currentFlash, lampLevel } from './islandlife';
import { LightPool, NightLife, type PooledSpot } from './nightlife';
import { windVector } from './islandlife';
import { envModelsEnabled } from './env-models';
import { GrassField } from './grass';
import { LitterView } from './litter';
import { ROCK_STYLES, realisticRock } from './rock-geometry';
import { applySurfaceDetail } from './surface-detail';
import { ashen } from './haunted-ground';

/** Grid spacing (m) of the terrain mesh per quality. */
/** Terrain grid spacing (m). Same on every level (fairness): a coarser grid smoothed away cliffs, coves and paths. */
export const TERRAIN_STEP: Record<Quality, number> = { low: 3, medium: 3, high: 3 };
/** The terrain grid reaches this many mean radii from the centre (the shelf fades into the sea beyond). */
export const REACH = 1.75;
/** Seabed below this is clamped (the opaque ocean hides it anyway) and triangles wholly beneath it are dropped. */
const FLOOR = -3.5;

const SAND_WET = new THREE.Color('#b9a57b');
const SAND = new THREE.Color('#e6d3a1');
const GRASS_LOW = new THREE.Color('#6f9a45');
const GRASS_HIGH = new THREE.Color('#4a7a38');
const ROCK = new THREE.Color('#847b70');
const ROCK_DARK = new THREE.Color('#5d564e');
const SEABED = new THREE.Color('#9fb88f');

const SOIL = new THREE.Color('#8c6f48');
const SOIL_DARK = new THREE.Color('#6d5538');
const MUD = new THREE.Color('#5f5238');
const DRY_GRASS = new THREE.Color('#a7a456');
const GRASS_LUSH = new THREE.Color('#3f7a33');
const GRAVEL = new THREE.Color('#9b9283');
const _t = new THREE.Color();
const _rk = new THREE.Color();
const STRATA_WARM = new THREE.Color('#9a8a72'), STRATA_COOL = new THREE.Color('#6f737a');
const LICHEN_C = new THREE.Color('#98966a'), MOSS_C = new THREE.Color('#58703c');

/** Where the ground is more than a smooth dome: the terrain bulge (m, landDetail) and the rock scatter's gravel (0..1). */
export interface GroundExtra { detail: number; gravel: number; x: number; z: number; seed: number }

/**
 * How much of each ground cover a terrain point has (0..1 each), as terrainColor() painted it: the grass layer
 * (world/grass.ts) reads the same masks, so blades grow where the ground is green and leave the sand, stone, bare soil
 * and mud the colouring shows.
 */
export interface GroundMasks { sand: number; dry: number; lush: number; soil: number; mud: number; rocky: number; gravel: number }
export const emptyMasks = (): GroundMasks => ({ sand: 1, dry: 0, lush: 0, soil: 0, mud: 0, rocky: 0, gravel: 0 });

const sm = (a: number, b: number, v: number): number => { const t = THREE.MathUtils.clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * Colour of a terrain point from its height above the sea (m), the island's peak and the surface slope (0 = flat,
 * 1 = vertical). `ex` (optional) adds the natural patchwork: dry-grass and lush stretches, bare soil, mud in hollows,
 * gravel round rocks and bare stone on mounds, every one blended in with smooth masks so there is no hard boundary.
 * `masks` (optional) receives the cover weights it used. Pure, so it can be unit-tested. Writes into `out` and returns it.
 */
export function terrainColor(y: number, peak: number, slope: number, noise: number, out = new THREE.Color(), ex?: GroundExtra, masks?: GroundMasks): THREE.Color {
  if (masks) Object.assign(masks, emptyMasks());
  if (y < 0) return out.copy(SEABED).lerp(SAND_WET, THREE.MathUtils.clamp(1 + y / 2.5, 0, 1));
  if (!ex) {
    if (slope > 0.62 || y > peak * 0.78) return out.copy(ROCK).lerp(ROCK_DARK, THREE.MathUtils.clamp(noise * 1.2, 0, 1) * 0.6);
    if (y < 0.55) return out.copy(SAND_WET).lerp(SAND, THREE.MathUtils.clamp(y / 0.55, 0, 1));
    if (y < 1.7) return out.copy(SAND).lerp(GRASS_LOW, THREE.MathUtils.clamp((y - 1.0) / 0.7, 0, 1));
    const t = THREE.MathUtils.clamp(y / (peak * 0.7), 0, 1);
    return out.copy(GRASS_LOW).lerp(GRASS_HIGH, t).lerp(ROCK, THREE.MathUtils.clamp((slope - 0.35) * 2, 0, 0.7)).multiplyScalar(0.9 + noise * 0.2);
  }
  const { x, z, seed, detail, gravel } = ex;
  const mid = noise2(x / 13, z / 13, seed + 201), big = noise2(x / 41, z / 41, seed + 202), fine = noise2(x / 5, z / 5, seed + 203);
  // Beach: wet sand, dry sand, and a band where sand and scrub interleave.
  const grassLine = 1.0 + mid * 0.9;
  let sand = 1, dry = 0, lush = 0, soil = 0, mud = 0;
  if (y < 0.55) out.copy(SAND_WET).lerp(SAND, THREE.MathUtils.clamp(y / 0.55, 0, 1));
  else if (y < grassLine + 0.7) { const k = sm(grassLine, grassLine + 0.7, y + (fine - 0.5) * 0.5); sand = 1 - k; out.copy(SAND).lerp(GRASS_LOW, k); }
  else {
    sand = 0;
    // Vegetation: lush where it is high and sheltered, dry and yellowed in the open patches.
    out.copy(GRASS_LOW).lerp(GRASS_HIGH, THREE.MathUtils.clamp(y / (peak * 0.7), 0, 1));
    lush = sm(0.5, 0.85, big);
    out.lerp(GRASS_LUSH, lush * 0.65);
    dry = sm(0.58, 0.8, mid + (fine - 0.5) * 0.25) * (1 - sm(0.3, 0.6, slope));
    out.lerp(DRY_GRASS, dry * 0.85);
    // Bare earth: patches on gentle ground, and mud in the hollows (landDetail < 0).
    soil = sm(0.68, 0.84, noise2(x / 9.5, z / 9.5, seed + 204) + (fine - 0.5) * 0.2) * (1 - sm(0.3, 0.55, slope));
    out.lerp(_t.copy(SOIL).lerp(SOIL_DARK, fine), soil * 0.75);
    mud = sm(-0.12, -0.45, detail) * (1 - sm(4, 8, y));
    out.lerp(MUD, mud * 0.9);
  }
  // Stone: steep faces, bare outcrops on the high ground (patchy, not a grey cap), bare tops of mounds, gravel round rocks.
  const mound = sm(1.0, 1.7, detail) * (0.55 + fine * 0.45);
  const summit = sm(peak * 0.9, peak * 1.1, y + (mid - 0.5) * peak * 0.35) * (0.2 + 0.8 * sm(0.45, 0.7, big));
  let rocky = Math.max(sm(0.5, 0.7, slope), summit, mound * 0.8);
  // Real mountains (peak >= 60 m): bare rock above ~55% of the peak, with a ragged tree line, and scree at the foot of steep faces.
  const mtn = peak >= 60;
  if (mtn) rocky = Math.max(rocky, sm(peak * 0.55, peak * 0.72, y + (mid - 0.5) * 9) * (0.6 + 0.4 * sm(0.35, 0.6, big)));
  if (rocky > 0) {
    out.lerp(_rk.copy(ROCK).lerp(ROCK_DARK, THREE.MathUtils.clamp(noise * 1.2, 0, 1) * 0.6), rocky);
    if (rocky > 0.2) {
      // Stratified rock: warm and cool bands by height (wobbling with the position), dark crevices, lichen and moss patches.
      const k = Math.min(1, rocky) * (mtn ? 1 : 0.4);
      const band = Math.sin(y * 1.25 + noise2(x / 23, z / 23, seed + 205) * 6) * 0.5 + 0.5;
      out.lerp(band > 0.5 ? STRATA_WARM : STRATA_COOL, (0.12 + 0.2 * Math.abs(band - 0.5) * 2) * k);
      const crack = 1 - Math.abs(2 * fine - 1);
      out.multiplyScalar(1 - sm(0.8, 0.97, crack) * 0.28 * k);
      const patch = noise2(x / 6.5, z / 6.5, seed + 206);
      out.lerp(LICHEN_C, sm(0.64, 0.78, patch) * 0.4 * k * (1 - sm(0.8, 1, slope)));
      out.lerp(MOSS_C, sm(0.6, 0.76, noise2(x / 11, z / 11, seed + 207)) * 0.55 * k * (1 - sm(0.6, 0.85, slope)) * (1 - sm(peak * 0.35, peak * 0.55, y)));
    }
    // Scree: loose grey stone fanned out at the foot of steep slopes.
    if (mtn && slope > 0.3 && slope < 0.62 && y < peak * 0.6) out.lerp(_rk.copy(GRAVEL).lerp(ROCK, 0.35), sm(0.3, 0.45, slope) * (1 - sm(0.5, 0.62, slope)) * sm(0.45, 0.65, fine) * 0.6);
  }
  if (gravel > 0) out.lerp(y < 1.4 ? _t.copy(GRAVEL).lerp(SAND, 0.35) : GRAVEL, Math.min(0.85, gravel));
  if (y >= 0.55) out.multiplyScalar(0.93 + noise * 0.12);
  if (masks) { masks.sand = sand; masks.dry = dry; masks.lush = lush; masks.soil = soil; masks.mud = mud; masks.rocky = rocky; masks.gravel = Math.min(1, gravel); }
  return out;
}

type RockTier = 'small' | 'rock' | 'boulder' | 'crag';
/** Which shape set a rock is drawn with. */
const rockTier = (r: Rock): RockTier => (r.cls === 'crag' ? 'crag' : r.cls === 'boulder' ? 'boulder' : r.cls === 'rock' ? 'rock' : 'small');

/** True if (x, z) is closer, in shorelines, to `def` than to any other island (so its terrain mesh draws it). */
export function ownedBy(def: IslandDef, x: number, z: number): boolean {
  const r = islandRel(def, x, z);
  if (r < 1) return true;
  for (const o of ISLANDS) if (o !== def && islandRel(o, x, z) < r) return false;
  return true;
}

/** Heightfield geometry around an island, in island-local coordinates (origin = island centre). */
export function buildTerrain(def: IslandDef, step: number): THREE.BufferGeometry {
  const gravel = gravelField(islandLayout(def).rocks);
  const half = def.radius * 1.22 * REACH;
  const n = Math.max(8, Math.ceil((half * 2) / step));
  const size = (half * 2) / n;
  const verts = (n + 1) * (n + 1);
  const pos = new Float32Array(verts * 3);
  const col = new Float32Array(verts * 3);
  const heights = new Float32Array(verts);
  for (let iz = 0; iz <= n; iz++) {
    for (let ix = 0; ix <= n; ix++) {
      const i = iz * (n + 1) + ix;
      const lx = -half + ix * size, lz = -half + iz * size;
      // Since the islands grew, a grid can reach a neighbour: ground nearer (in shorelines) to another island belongs
      // to that island's mesh, so here it is sunk below the floor (and dropped) instead of drawn twice.
      const y = ownedBy(def, def.x + lx, def.z + lz) ? groundY(def.x + lx, def.z + lz) : FLOOR - 1;
      heights[i] = y;
      pos[i * 3] = lx; pos[i * 3 + 1] = Math.max(FLOOR, y); pos[i * 3 + 2] = lz;
    }
  }
  const c = new THREE.Color();
  const mk = emptyMasks();
  const cover = new Uint8Array(verts * GROUND_CHANNELS);
  const slopes = new Uint8Array(verts);
  for (let iz = 0; iz <= n; iz++) {
    for (let ix = 0; ix <= n; ix++) {
      const i = iz * (n + 1) + ix;
      const l = heights[iz * (n + 1) + Math.max(0, ix - 1)], r = heights[iz * (n + 1) + Math.min(n, ix + 1)];
      const u = heights[Math.max(0, iz - 1) * (n + 1) + ix], d = heights[Math.min(n, iz + 1) * (n + 1) + ix];
      const slope = Math.min(1, Math.hypot(r - l, d - u) / (2 * size) / 1.4);
      const wx = def.x + pos[i * 3], wz = def.z + pos[i * 3 + 2];
      terrainColor(heights[i], def.peak, slope, noise2(wx / 9, wz / 9, def.seed + 31), c,
        { x: wx, z: wz, seed: def.seed, gravel: gravel(wx, wz), detail: heights[i] > 0 ? landDetail(def, wx, wz, islandRel(def, wx, wz)) : 0 }, mk);
      if (def.id === 'rumour_rock') ashen(c);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      const o = i * GROUND_CHANNELS;
      cover[o] = mk.sand * 255; cover[o + 1] = mk.dry * 255; cover[o + 2] = mk.lush * 255; cover[o + 3] = mk.soil * 255;
      cover[o + 4] = mk.mud * 255; cover[o + 5] = mk.rocky * 255; cover[o + 6] = mk.gravel * 255;
      slopes[i] = slope * 255;
    }
  }
  const idx: number[] = [];
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const a = iz * (n + 1) + ix, b = a + 1, cc = a + n + 1, dd = cc + 1;
      if (heights[a] < FLOOR && heights[b] < FLOOR && heights[cc] < FLOOR && heights[dd] < FLOOR) continue;
      if ((ix + iz) & 1) idx.push(a, cc, b, b, cc, dd); else idx.push(a, cc, dd, a, dd, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const grid: TerrainGrid = { ox: def.x - half, oz: def.z - half, n, size, heights, colors: col, cover, slopes };
  g.userData.grid = grid;
  return g;
}

/** Metres off an island's shore beyond which its forest switches to the low-detail tree models. */
export const FOREST_FAR = 320;
/** Beyond this distance (m from the shore) an island's forest is drawn as one tiny stand-in per tree kind (tree-silhouette.ts). */
export const FOREST_SIL = 650;

/** Ground cover channels kept per terrain vertex (GroundMasks order: sand, dry, lush, soil, mud, rocky, gravel). */
export const GROUND_CHANNELS = 7;

/** The terrain grid of one island as the mesh draws it (world origin of vertex 0, spacing), for surface queries. */
export interface TerrainGrid {
  ox: number; oz: number; n: number; size: number;
  /** groundY per vertex (unclamped; below FLOOR where a neighbour owns the ground). */
  heights: Float32Array;
  /** Vertex colour (r, g, b) per vertex. */
  colors: Float32Array;
  /** GROUND_CHANNELS bytes per vertex (0..255). */
  cover: Uint8Array;
  /** Slope 0..1 (×255) per vertex. */
  slopes: Uint8Array;
}

/**
 * Height of the DRAWN terrain at world (x, z): the same triangle the mesh uses (alternating diagonals), so things
 * planted on it (grass, litter) sit exactly on the surface you see, not on groundY() between grid points. NaN outside.
 */
export function gridHeight(g: TerrainGrid, x: number, z: number): number {
  const gx = (x - g.ox) / g.size, gz = (z - g.oz) / g.size;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  if (ix < 0 || iz < 0 || ix >= g.n || iz >= g.n) return NaN;
  const fx = gx - ix, fz = gz - iz, w = g.n + 1, h = g.heights;
  const a = Math.max(FLOOR, h[iz * w + ix]), b = Math.max(FLOOR, h[iz * w + ix + 1]);
  const c = Math.max(FLOOR, h[(iz + 1) * w + ix]), d = Math.max(FLOOR, h[(iz + 1) * w + ix + 1]);
  if ((ix + iz) & 1) {
    // Diagonal b–c: triangles (a, c, b) and (b, c, d).
    return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  }
  // Diagonal a–d: triangles (a, c, d) and (a, d, b).
  return fz >= fx ? a + (d - c) * fx + (c - a) * fz : a + (b - a) * fx + (d - b) * fz;
}

/** Bilinear sample of per-vertex bytes (`stride` channels, channel `ch`) at world (x, z), 0..1. */
export function gridSample(g: TerrainGrid, data: Uint8Array, stride: number, ch: number, x: number, z: number): number {
  const gx = (x - g.ox) / g.size, gz = (z - g.oz) / g.size;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  if (ix < 0 || iz < 0 || ix >= g.n || iz >= g.n) return 0;
  const fx = gx - ix, fz = gz - iz, w = g.n + 1;
  const v = (i: number) => data[i * stride + ch];
  const i0 = iz * w + ix;
  return ((v(i0) * (1 - fx) + v(i0 + 1) * fx) * (1 - fz) + (v(i0 + w) * (1 - fx) + v(i0 + w + 1) * fx) * fz) / 255;
}

/** A translucent annulus around the shoreline with per-vertex alpha: turquoise shallows, or white foam. */
function buildRing(def: IslandDef, rel: number[], alpha: number[], rgb: THREE.Color, y: number, segs = 96): THREE.Mesh {
  const rings = rel.length;
  const pos = new Float32Array(rings * segs * 3), col = new Float32Array(rings * segs * 4);
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2, rad = shoreRadius(def, a) * rel[r];
      const i = r * segs + s;
      pos[i * 3] = Math.cos(a) * rad; pos[i * 3 + 1] = y; pos[i * 3 + 2] = Math.sin(a) * rad;
      col[i * 4] = rgb.r; col[i * 4 + 1] = rgb.g; col[i * 4 + 2] = rgb.b; col[i * 4 + 3] = alpha[r];
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rings - 1; r++) for (let s = 0; s < segs; s++) {
    const a = r * segs + s, b = r * segs + (s + 1) % segs, c = (r + 1) * segs + s, d = (r + 1) * segs + (s + 1) % segs;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  // Drawn in the OPAQUE pass (custom alpha blend, no depth write) between the ocean (-1) and the ships (0). As a normal
  // transparent mesh these flat rings were drawn after every ship, so whenever a hull rode a wave trough below the ring
  // plane (ocean swell is ±1.7 m, ring y 0.22-0.3) the turquoise/foam tint painted over the deck and hull. Drawn before
  // the ships, a hull always overwrites the ring wherever it is in front of it, and the ring still blends over the sea.
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    vertexColors: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  }));
  m.renderOrder = -0.5;
  m.userData.skipAutoShadow = true;
  return m;
}

interface IslandView {
  def: IslandDef;
  /** Forest distance step last applied (0 full tiers, 1 low-detail models, 2 stand-ins). */
  forestLevel?: 0 | 1 | 2;
  group: THREE.Group;
  terrain: THREE.Mesh;
  /** Short grass in clusters around the camera (world/grass.ts). */
  grass: GrassField;
  /** Ferns, shrubs, branches, logs, stones, leaf litter and driftwood (world/litter.ts). */
  litter: LitterView;
  extras: THREE.Object3D[];
  forest: ForestView;
  settle: SettlementView;
  foam: THREE.Mesh;
  shallows: THREE.Mesh;
  quality: Quality;
  /** Wind, wetness, rain splashes, mist, flags (world/islandweather.ts) and the village's night lamps (world/nightlife.ts). */
  fx: IslandWeatherFx;
  night: NightLife;
  pois: PoiView;
  /** Theme scenery of this island: palisade, mountain trail and waterfall, haunting (island-extras.ts). */
  themed: IslandExtra[];
  terrainMat: THREE.MeshStandardMaterial;
  /** The Blender island model, once loaded (its geometries are owned by this view). */
  model?: THREE.Object3D;
  /** Material of the model's rocks and decoration (registered for wetness with the terrain). */
  decorMat: THREE.MeshStandardMaterial;
  /** The instanced rocks and stones of the layout (always shown) and their material. */
  rocks: THREE.Group;
  /** The same rocks for an island seen from afar (built on first use): no pebbles or stones, simple shapes. */
  rocksFar: THREE.Group | null;
  rockMat: THREE.MeshStandardMaterial;
}

/** File names tried for an island's model, best first. */
export function islandModelUrls(id: string, quality: Quality): string[] {
  return [`/models/islands/${id}.${quality}.glb`, `/models/islands/${id}.glb`];
}

/** How far (m) a model's terrain may sit from groundY() before the model is refused as stale. */
export const MODEL_GROUND_TOLERANCE = 0.05;

/**
 * Whether a loaded island model's `Terrain` lies on the game's ground (groundY(), clamped at FLOOR). Trees, buildings,
 * animals and collision all use groundY(), so a model exported before the island shape changed would leave them floating
 * or buried: such a model is refused and the procedural terrain stays.
 */
export function islandModelFits(def: IslandDef, scene: THREE.Object3D): boolean {
  let terrain: THREE.Mesh | undefined;
  scene.traverse(o => { if (!terrain && o instanceof THREE.Mesh && o.name === 'Terrain') terrain = o; });
  if (!terrain) return false;
  scene.updateMatrixWorld(true);
  const pos = terrain.geometry.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 7) {
    v.fromBufferAttribute(pos, i).applyMatrix4(terrain.matrixWorld);
    const wx = def.x + v.x, wz = def.z + v.z;
    if (!ownedBy(def, wx, wz)) continue; // a neighbour's ground: not this model's to match
    if (Math.abs(v.y - Math.max(FLOOR, groundY(wx, wz))) > MODEL_GROUND_TOLERANCE) return false;
  }
  return true;
}

/** Put a loaded island model in place of the procedural terrain and boulders of a view. */
export function applyIslandModel(v: Pick<IslandView, 'terrain' | 'extras' | 'group' | 'terrainMat' | 'decorMat'> & { model?: THREE.Object3D }, scene: THREE.Object3D): void {
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    o.userData.skipAutoShadow = true; o.receiveShadow = true;
    const old = o.material as THREE.Material | THREE.Material[];
    o.material = o.name === 'Terrain' ? v.terrainMat : v.decorMat;
    for (const m of Array.isArray(old) ? old : [old]) m.dispose();
  });
  scene.name = 'island-model';
  v.terrain.visible = false;
  for (const e of v.extras) e.visible = false;
  v.group.add(scene);
  v.model = scene;
}

export class IslandLayer {
  private views = new Map<string, IslandView>();
  private quality: Quality = 'medium';
  private built = false;
  /** Three angular, slightly lumpy rock shapes shared by every island (unit radius; instances scale them). */
  /**
   * Rock shapes by size tier (pebbles and stones, rocks, boulders, crags), three fractured, weathered variants each
   * (world/rock-geometry.ts). Built once and shared by every island.
   */
  private rockShapes: Record<RockTier, THREE.BufferGeometry[]> = {
    small: [11, 23, 37].map(sd => realisticRock(sd, ROCK_STYLES.pebble)),
    rock: [41, 53, 67].map(sd => realisticRock(sd, ROCK_STYLES.rock)),
    boulder: [71, 83, 97].map(sd => realisticRock(sd, ROCK_STYLES.boulder)),
    crag: [101, 113, 127].map(sd => realisticRock(sd, ROCK_STYLES.crag)),
  };
  /** Distant islands: one simple shape set for rocks and boulders, a lighter crag (silhouettes only at that range). */
  private rockShapesFar: Record<RockTier, THREE.BufferGeometry[]> = (() => {
    const simple = [11, 23, 37].map(sd => realisticRock(sd + 500, ROCK_STYLES.pebble));
    return { small: [], rock: simple, boulder: simple, crag: [101, 113, 127].map(sd => realisticRock(sd, { ...ROCK_STYLES.crag, detail: 2 })) };
  })();
  private lights: LightPool | null = null;
  /** Bumped on every rebuild so a model that finishes loading for an old set of views is dropped. */
  private generation = 0;
  private lastT = 0;

  constructor(private scene: THREE.Scene) {}

  /** The shared pool of real lamp lights (a few, moved to the lamps nearest the camera). */
  get lightPool(): LightPool | null { return this.lights; }
  /** The island views, for tests and stats. */
  get viewsById(): ReadonlyMap<string, IslandView> { return this.views; }

  setQuality(q: Quality): void {
    if (q === this.quality && this.built) return;
    this.quality = q;
    this.rebuild();
  }

  /** (Re)create every island at the current quality. */
  private rebuild(): void {
    for (const v of this.views.values()) this.disposeView(v);
    this.views.clear();
    this.lights?.dispose();
    this.lights = new LightPool(this.scene, this.quality);
    for (const def of ISLANDS) this.views.set(def.id, this.build(def));
    this.built = true;
    this.generation++;
    for (const def of ISLANDS) void this.tryGlb(def, this.generation);
  }

  private disposeView(v: IslandView): void {
    v.group.removeFromParent();
    v.terrain.geometry.dispose();
    v.shallows.geometry.dispose(); (v.shallows.material as THREE.Material).dispose();
    v.foam.geometry.dispose(); (v.foam.material as THREE.Material).dispose();
    for (const e of v.extras) if (e instanceof THREE.InstancedMesh) e.dispose();
    v.rocks.traverse(o => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    v.rocksFar?.traverse(o => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    v.rockMat.dispose();
    v.forest.dispose();
    v.settle.dispose();
    v.fx.dispose();
    v.night.dispose();
    v.pois.dispose();
    for (const x of v.themed) x.dispose();
    v.grass.destroy();
    v.litter.dispose();
    v.terrainMat.dispose();
    v.decorMat.dispose();
    v.model?.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
  }

  private build(def: IslandDef): IslandView {
    const group = new THREE.Group();
    group.position.set(def.x, 0, def.z);
    group.name = `island:${def.id}`;

    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    applySurfaceDetail(terrainMat, 'ground', this.quality);
    const terrain = new THREE.Mesh(buildTerrain(def, TERRAIN_STEP[this.quality]), terrainMat);
    terrain.receiveShadow = true;
    terrain.userData.skipAutoShadow = true;
    group.add(terrain);

    const shallows = buildRing(def, [0.9, 1.05, 1.4, 1.8, 2.3], [0.55, 0.5, 0.32, 0.14, 0], new THREE.Color('#3fe0cc'), 0.22);
    const foam = buildRing(def, [0.96, 1.02, 1.1], [0, 0.85, 0], new THREE.Color('#ffffff'), 0.3);
    group.add(shallows, foam);

    const extras: THREE.Object3D[] = [];
    const rockMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0, vertexColors: true });
    applySurfaceDetail(rockMat, 'rock', this.quality);
    const rocks = this.rockInstances(def, rockMat);
    group.add(rocks);

    // Forest, village, hamlets, paths and villagers sit on top of the terrain (they keep drawing over a GLB island: the
    // Blender terrain follows the same shared height function).
    const fx = new IslandWeatherFx(def, this.quality);
    const forest = buildForest(def, this.quality, fx.wind, undefined, m => fx.addWet(m));
    const settle = buildSettlementView(def, this.quality);
    const night = new NightLife(def, this.quality);
    const decorMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true, side: THREE.DoubleSide });
    fx.addWet(terrainMat);
    fx.addWet(decorMat);
    fx.addWet(rockMat);
    for (const m of forest.materials) fx.addWet(m);
    for (const m of settle.wetMaterials) fx.addWet(m);
    const pois = buildPoiView(def);
    const grid = terrain.geometry.userData.grid;
    const grass = new GrassField(def, grid, this.quality, fx.wind);
    const litter = new LitterView(def, grid, this.quality, fx.wind);
    fx.addWet(grass.material); fx.addWet(litter.material); fx.addWet(litter.swayMaterial);
    const themed = buildIslandExtras(def, this.quality);
    for (const x of themed) { group.add(x.group); for (const m of x.wetMaterials ?? []) fx.addWet(m); }
    group.add(forest.group, settle.group, pois.group, night.group, fx.group, grass.group, litter.group);

    this.scene.add(group);
    return { def, group, terrain, grass, litter, extras, forest, settle, foam, shallows, quality: this.quality, fx, night, pois, themed, terrainMat, decorMat, rocks, rocksFar: null, rockMat };
  }

  /**
   * Every rock of the island's layout (shared/island-scatter.ts: pebbles to boulders, embedded in the ground) as instanced
   * meshes, three shapes per island: a handful of draw calls however many stones there are. Drawn over the procedural
   * terrain AND over a Blender model, because the layout (not the model) decides where the solid ones stand.
   */
  private rockInstances(def: IslandDef, mat: THREE.MeshStandardMaterial, far = false): THREE.Group {
    const g = new THREE.Group();
    g.name = far ? `rocks-far:${def.id}` : `rocks:${def.id}`;
    const shapes = far ? this.rockShapesFar : this.rockShapes;
    const rocks = islandLayout(def).rocks;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3(), c = new THREE.Color();
    // The shapes carry their own crevice shading and lichen, so the tones are a little lighter than the old flat rocks.
    const light = new THREE.Color('#b8b0a2'), dark = new THREE.Color('#6a635a'), moss = new THREE.Color('#6a7f4c');
    for (const tier of Object.keys(shapes) as RockTier[]) shapes[tier].forEach((geo, shape) => {
      const mine = rocks.filter(r => r.shape === shape && rockTier(r) === tier);
      if (!mine.length) return;
      const im = new THREE.InstancedMesh(geo, mat, mine.length);
      mine.forEach((r: Rock, i) => {
        e.set((r.tone - 0.5) * 0.35, r.yaw, (r.x * 0.37 % 1 - 0.5) * 0.3);
        q.setFromEuler(e);
        p.set(r.x - def.x, r.y + r.h * 0.35, r.z - def.z);
        sc.set(r.r, r.h * 0.75, r.r * (0.85 + r.tone * 0.3));
        m.compose(p, q, sc);
        im.setMatrixAt(i, m);
        c.copy(dark).lerp(light, r.tone);
        if (r.y < 1.6) c.lerp(light, 0.25);                                         // sun-bleached on the shore
        else if (r.cls !== 'pebble' && (r.x * 7.3 + r.z * 3.1) % 1 > 0.62) c.lerp(moss, 0.28);   // some are mossy
        im.setColorAt(i, c);
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere(); im.frustumCulled = true; im.userData.skipAutoShadow = true;
      // Boulders and crags cast shadows (the long sunset shadows across the grass); the small ones are not worth it.
      im.castShadow = !far && (tier === 'boulder' || tier === 'crag'); im.receiveShadow = true;
      g.add(im);
    });
    return g;
  }

  /**
   * Swap in a Blender-made model if one is published (the file for this quality first, then the plain <id>.glb).
   * Vite's dev server answers unknown paths with index.html (HTTP 200), so the file's magic number is checked ("glTF")
   * before parsing; anything else is silently ignored. The model's meshes take the island's own materials, so they get
   * wet in the rain and flash with lightning like the procedural terrain.
   */
  private async tryGlb(def: IslandDef, generation: number): Promise<void> {
    if (typeof fetch === 'undefined' || !envModelsEnabled()) return;
    for (const url of islandModelUrls(def.id, this.quality)) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        if (buf.byteLength < 12 || new TextDecoder().decode(buf.slice(0, 4)) !== 'glTF') continue;
        const gltf = await new GLTFLoader().parseAsync(buf, '');
        const v = this.views.get(def.id);
        if (!v || generation !== this.generation || v.model) return;
        if (!islandModelFits(def, gltf.scene)) {
          console.warn(`[models] ${url} does not match the island's ground (stale export); using the built-in terrain.`);
          return;
        }
        applyIslandModel(v, gltf.scene);
        return;
      } catch { /* optional asset: keep the procedural island */ }
    }
  }

  /**
   * Animate the foam, the weather and the night life; `focus` is the camera focus (islands far beyond the fog are
   * skipped), `cam` the camera position (grass density by distance; defaults to the focus) and `walker` your figure's
   * position while on foot (grass parts around it), or null.
   */
  update(t: number, focus: THREE.Vector3, cam: THREE.Vector3 = focus, walker: THREE.Vector3 | null = null): void {
    const dt = this.lastT ? Math.min(0.1, Math.max(0, t - this.lastT)) : 0;
    this.lastT = t;
    const sky = currentSky(), flash = currentFlash();
    const spots: PooledSpot[] = [];
    for (const v of this.views.values()) {
      const near = Math.hypot(v.def.x - focus.x, v.def.z - focus.z) < 2600;
      v.group.visible = near;
      if (!near) continue;
      v.grass.update(cam, walker);
      const mat = v.foam.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.55 + 0.35 * Math.sin(t * 1.3 + v.def.seed);
      const k = 1 + 0.012 * Math.sin(t * 0.9 + v.def.seed);
      v.foam.scale.set(k, 1, k);
      const close = Math.hypot(v.def.x - focus.x, v.def.z - focus.z) < v.def.radius * 3.2;
      const camDist = Math.hypot(v.def.x - cam.x, v.def.z - cam.z);
      v.litter.setVisible(camDist < v.def.radius * 1.3 + 120);
      v.litter.update(cam.x, cam.z);
      // Islands seen from well off their shore draw the low-detail tree models (hysteresis so it never flickers).
      const off = camDist - v.def.radius * 1.15;
      // (three steps with hysteresis so an island on the boundary never flickers: full tiers < 320 m, low-detail models, then stand-ins past 650 m)
      const lvl: 0 | 1 | 2 = v.forestLevel ?? 0;
      let next: 0 | 1 | 2 = lvl;
      if (lvl === 0 && off > FOREST_FAR + 30) next = 1;
      if (lvl >= 1 && off < FOREST_FAR - 30) next = 0;
      if (next === 1 && off > FOREST_SIL + 40) next = 2;
      if (lvl === 2 && next === 2 && off < FOREST_SIL - 40) next = 1;
      if (next !== lvl) { v.forestLevel = next; v.forest.setDistance(next); }
      v.forest.setViewer(cam.x, cam.z);
      // Rocks follow the same switch: pebbles and stones vanish (sub-pixel there), the rest take simple shapes.
      if (off > FOREST_FAR + 30 && !v.rocks.userData.far) {
        if (!v.rocksFar) { v.rocksFar = this.rockInstances(v.def, v.rockMat, true); v.rocks.parent?.add(v.rocksFar); }
        v.rocks.visible = false; v.rocksFar.visible = true; v.rocks.userData.far = true;
      } else if (off < FOREST_FAR - 30 && v.rocks.userData.far) {
        v.rocks.visible = true; if (v.rocksFar) v.rocksFar.visible = false; v.rocks.userData.far = false;
      }
      const w = v.fx.update(t, dt, focus, sky, flash, close);
      const wv = windVector(w.windDirection);
      v.settle.update(t, dt, focus, sky.daylight, { sky, wind: { x: wv.x, z: wv.z, strength: w.wind } });
      v.night.update(t, dt, close, sky.daylight, w.rain, w.wind);
      for (const x of v.themed) x.update?.({ t, dt, focus, cam, daylight: sky.daylight, rain: w.rain, wind: w.wind, windDir: w.windDirection, close });
      if (close && v.night.lampGlow > 0.02) spots.push(...v.night.lightSpots());
    }
    this.lights?.update(spots, focus.x, focus.z, lampLevel(sky.daylight), t);
  }

  dispose(): void {
    for (const v of this.views.values()) this.disposeView(v);
    this.views.clear();
    for (const set of [this.rockShapes, this.rockShapesFar]) for (const g of new Set(Object.values(set).flat())) g.dispose();
    this.lights?.dispose(); this.lights = null;
  }
}
