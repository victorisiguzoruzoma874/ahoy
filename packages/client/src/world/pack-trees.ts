// Trees and undergrowth from the low-poly nature pack (public/models/world/nature/, cut by tools/models/optimize-models.mjs)
// and the landmark trees (banyan, old tree, pine grove, tree house). The forest (world/forest.ts) draws the pack's oaks,
// blossom trees, spruces and shrubs in place of its own broadleaf / pine / bush models; palms stay the grown ones (the
// pack has none). Everything is optional: without the files the forest keeps what it had.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { HAUNTED_ISLAND, hash, islandLayout, type IslandDef, type Tree, type TreeKind } from '@ahoy/shared';
import { parseTreeModels, type TreeModels } from './env-models';
import { canLoadWorldModels, type WorldModelId } from './model-library';
import { realisticTreeModels, type RealisticTreeModels } from './tree-models';

export const PACK_TREES_URL = '/models/world/nature/trees.glb';
export const UNDERGROWTH_URL = '/models/world/nature/undergrowth.glb';

/**
 * The kinds the pack replaces. NONE any more: the pack's oaks, spruces and shrubs are solid, flat-shaded low-poly blobs with no real leaves, so the forest
 * keeps the grown trees (tree-models.ts: leaf cards with painted veins, real needles) for every kind. (Set it back to ['broadleaf', 'pine', 'bush'] to use the pack.)
 */
export const PACK_KINDS: readonly TreeKind[] = [];

/** The forest's model set with some kinds taken from the pack: those are solid, vertex-coloured, flat-shaded trees. */
export interface HybridTreeModels extends RealisticTreeModels { pack: ReadonlySet<TreeKind> }
export const packKinds = (m: TreeModels | null | undefined): ReadonlySet<TreeKind> => (m as HybridTreeModels | null | undefined)?.pack ?? NONE;
const NONE: ReadonlySet<TreeKind> = new Set();

async function fetchScene(url: string): Promise<THREE.Group | null> {
  if (!canLoadWorldModels()) return null;
  try {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    return (await loader.loadAsync(url)).scene;
  } catch (err) {
    console.warn(`[models] ${url} failed to load; keeping the built-in trees.`, err);
    return null;
  }
}

let hybrid: Promise<HybridTreeModels | null> | null = null;
/** The forest's models with the pack's trees in them (built once, shared by every island), or null without the file. */
export function loadHybridTreeModels(): Promise<HybridTreeModels | null> {
  hybrid ??= fetchScene(PACK_TREES_URL).then(scene => {
    if (!scene) return null;
    const pack = parseTreeModels(scene), base = realisticTreeModels();
    const used = PACK_KINDS.filter(k => pack.full[k].length > 0);
    if (!used.length) return null;
    const out: HybridTreeModels = { realistic: true, pack: new Set(used), full: { ...base.full }, mid: { ...base.mid }, low: { ...base.low } };
    for (const k of used) for (const tier of ['full', 'mid', 'low'] as const) out[tier][k] = pack[tier][k];
    return out;
  });
  return hybrid;
}

// ───────── Undergrowth ─────────

export type UndergrowthKind = 'flower' | 'fern' | 'succulent' | 'grass' | 'reed' | 'mushroom' | 'rock';
export interface UndergrowthModel { kind: UndergrowthKind; geometry: THREE.BufferGeometry }

let undergrowth: Promise<UndergrowthModel[] | null> | null = null;
/** The pack's small plants and stones, one geometry each (real size, base at y = 0, flat-shaded vertex colours). */
export function loadUndergrowth(): Promise<UndergrowthModel[] | null> {
  undergrowth ??= fetchScene(UNDERGROWTH_URL).then(scene => {
    if (!scene) return null;
    const out: UndergrowthModel[] = [];
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      const m = /^(flower|fern|succulent|grass|reed|mushroom|rock)_\d+$/.exec(o.name);
      if (!m) return;
      const g = (o.geometry.getIndex() ? o.geometry.toNonIndexed() : o.geometry.clone()) as THREE.BufferGeometry;
      o.updateMatrixWorld(true);
      g.applyMatrix4(o.matrixWorld);
      g.computeVertexNormals();
      out.push({ kind: m[1] as UndergrowthKind, geometry: g });
    });
    return out.length ? out : null;
  });
  return undergrowth;
}

// ───────── Landmark trees ─────────

export interface LandmarkTree { tree: Tree; model: WorldModelId; /** Metres tall. */ height: number }

const LANDMARKS: readonly { model: WorldModelId; height: number }[] = [
  { model: 'banyan', height: 21 }, { model: 'old_tree', height: 14 }, { model: 'pines', height: 22 }, { model: 'tree_house', height: 24 },
];

const cache = new Map<string, LandmarkTree[]>();
/**
 * The trees of an island that are drawn as landmarks instead of ordinary forest trees: big broadleafs and pines of the
 * shared layout, well apart and away from the village, so each landmark stands where a real (solid) trunk already is.
 * Deterministic. The haunted island keeps its dead wood.
 */
export function landmarkTrees(def: IslandDef): LandmarkTree[] {
  const hit = cache.get(def.id);
  if (hit) return hit;
  const out: LandmarkTree[] = [];
  if (def.id !== HAUNTED_ISLAND) {
    const lay = islandLayout(def);
    const clear = (t: Tree, r: number) => lay.settlements.every(s => Math.hypot(s.x - t.x, s.z - t.z) > s.radius + r) && out.every(o => Math.hypot(o.tree.x - t.x, o.tree.z - t.z) > 45);
    // Tallest first, with a stable shuffle among equals so islands differ.
    const pool = lay.trees.filter(t => !t.dead && (t.kind === 'broadleaf' || t.kind === 'pine') && t.y > 3)
      .map((t, i) => ({ t, k: t.h + 2 * hash(i, 301, def.seed) })).sort((a, b) => b.k - a.k).map(e => e.t);
    // Every island gets a banyan and an old tree; the larger ones the pine grove and the tree house too.
    const want = def.radius >= 220 ? LANDMARKS : LANDMARKS.slice(0, 2 + (def.seed % 2));
    for (const lm of want) {
      const t = pool.find(c => clear(c, lm.model === 'tree_house' ? 30 : 14));
      if (t) out.push({ tree: t, model: lm.model, height: lm.height });
    }
  }
  cache.set(def.id, out);
  return out;
}
