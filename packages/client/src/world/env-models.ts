// Blender-made environment models (tools/blender/make_trees.py, make_buildings.py): loading and parsing.
// Both files are OPTIONAL. Where a file is missing, fails to load or lacks a model, the game keeps its code-built trees
// and buildings (world/forest.ts, world/settlements.ts), so nothing here may throw into the render loop.
//
// Contracts (see the docstrings of the two Python generators):
//   trees.glb      meshes named <kind>_<n>_trunk / <kind>_<n>_leaves (+ `_mid` / `_low` for the lighter tiers), 1 unit tall, base at 0.
//   buildings.glb  nodes named <key>_<n> with extras { w, d, h } (the size the model was built at); every primitive's
//                  MATERIAL NAME is `<slot>[@<minDetail>]`, slot = wall | roof | canvas | awning1 | awning2 | solid |
//                  window | chimney.
//   animals.glb    meshes named <species>_<n> (sculpted skin, smooth normals) and optionally <species>_<n>_d (crisp details):
//                  part n of that species in world/animals.ts, in the part's own space (its joint is the origin), with
//                  real vertex colours.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { TreeKind } from '@ahoy/shared';

export const TREES_URL = '/models/trees/trees.glb';
export const BUILDINGS_URL = '/models/buildings/buildings.glb';
export const ANIMALS_URL = '/models/animals/animals.glb';

let enabled = true;
/** Turn the Blender environment models off (the island viewer's models=0, to compare with the code-built world). */
export function setEnvModelsEnabled(on: boolean): void { enabled = on; }
export function envModelsEnabled(): boolean { return enabled; }

/** True where models can load (a browser). Node tests and the server never fetch, so they always see the fallback. */
export function canLoadModels(): boolean {
  return enabled && typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch !== 'undefined';
}

/**
 * Fetch and parse a GLB, or null. Vite's dev server answers unknown paths with index.html (HTTP 200), so the file's
 * magic number ("glTF") is checked before parsing.
 */
export async function fetchGlb(url: string): Promise<THREE.Group | null> {
  if (!canLoadModels()) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 12 || new TextDecoder().decode(buf.slice(0, 4)) !== 'glTF') return null;
    const gltf = await new GLTFLoader().parseAsync(buf, '');
    return gltf.scene;
  } catch (err) {
    console.warn(`[models] ${url} failed to load; using the built-in shapes.`, err);
    return null;
  }
}

// ───────── Trees ─────────

export interface TreeModel {
  trunk: THREE.BufferGeometry; leaves: THREE.BufferGeometry; triangles: number;
  /** Fruit / cones / coconuts / berries (the procedural trees: world/tree-models.ts); the Blender models have none. */
  fruit?: THREE.BufferGeometry;
}
/** Tree models per detail tier: `full` for high graphics, `mid` for medium, `low` for low. */
export interface TreeModels { full: Record<TreeKind, TreeModel[]>; mid: Record<TreeKind, TreeModel[]>; low: Record<TreeKind, TreeModel[]> }
export type TreeTier = keyof TreeModels;

const TREE_KINDS: readonly TreeKind[] = ['palm', 'broadleaf', 'pine', 'bush'];
const TREE_NAME = /^(palm|broadleaf|pine|bush)_(\d+)_(trunk|leaves)(?:_(mid|low))?$/;

const triCount = (g: THREE.BufferGeometry): number => (g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count) / 3;

/** A copy of a mesh's geometry with only what the forest needs: position, normal (the file's own, else flat) and an RGB float `color`. */
function plainGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry;
  const pos = src.getAttribute('position'), col = src.getAttribute('color'), nor = src.getAttribute('normal');
  const g = new THREE.BufferGeometry();
  const p = new Float32Array(pos.count * 3), c = new Float32Array(pos.count * 3), n = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  mesh.updateMatrix();
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrix);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrix);
    p[i * 3] = v.x; p[i * 3 + 1] = v.y; p[i * 3 + 2] = v.z;
    c[i * 3] = col ? col.getX(i) : 1; c[i * 3 + 1] = col ? col.getY(i) : 1; c[i * 3 + 2] = col ? col.getZ(i) : 1;
    if (nor) { v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); n[i * 3] = v.x; n[i * 3 + 1] = v.y; n[i * 3 + 2] = v.z; }
  }
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (nor) g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  const idx = src.getIndex();
  if (idx) g.setIndex(Array.from(idx.array as ArrayLike<number>));
  const out = g.toNonIndexed();   // one entry per triangle corner; the file's own normals are kept (smooth on sculpted skin, flat where the model is flat)
  g.dispose();
  if (!nor) out.computeVertexNormals();   // a model without normals gets flat faces
  out.computeBoundingSphere();
  return out;
}

/** Pick the tree models out of a loaded scene. Kinds without a complete trunk + leaves pair get an empty list. */
export function parseTreeModels(scene: THREE.Object3D): TreeModels {
  const empty = (): Record<TreeKind, TreeModel[]> => ({ palm: [], broadleaf: [], pine: [], bush: [] });
  const parts = new Map<string, { trunk?: THREE.BufferGeometry; leaves?: THREE.BufferGeometry }>();
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = TREE_NAME.exec(o.name);
    if (!m) return;
    const key = `${m[4] ?? 'full'}|${m[1]}|${m[2]}`;
    const e = parts.get(key) ?? {};
    e[m[3] as 'trunk' | 'leaves'] = plainGeometry(o);
    parts.set(key, e);
  });
  const out: TreeModels = { full: empty(), mid: empty(), low: empty() };
  for (const tier of ['full', 'mid', 'low'] as const) for (const kind of TREE_KINDS) {
    for (let n = 0; ; n++) {
      const e = parts.get(`${tier}|${kind}|${n}`);
      if (!e?.trunk || !e.leaves) break;
      out[tier][kind].push({ trunk: e.trunk, leaves: e.leaves, triangles: triCount(e.trunk) + triCount(e.leaves) });
    }
  }
  // A file without the lighter tiers still works: fall back to the next heavier one.
  for (const kind of TREE_KINDS) {
    if (!out.mid[kind].length) out.mid[kind] = out.full[kind];
    if (!out.low[kind].length) out.low[kind] = out.mid[kind];
  }
  return out;
}

let treesPromise: Promise<TreeModels | null> | null = null;
let treesReady: TreeModels | null | undefined;

/** Start (or reuse) the load of the tree models. Resolves to null when there are none. */
export function loadTreeModels(): Promise<TreeModels | null> {
  treesPromise ??= fetchGlb(TREES_URL).then(scene => {
    const m = scene ? parseTreeModels(scene) : null;
    treesReady = m && TREE_KINDS.some(k => m.full[k].length > 0) ? m : null;
    return treesReady;
  });
  return treesPromise;
}
/** The tree models if already loaded, null if there are none, undefined while loading (or before the first load). */
export function treeModelsNow(): TreeModels | null | undefined { return treesReady; }

// ───────── Buildings ─────────

export type BuildingSlot = 'wall' | 'roof' | 'canvas' | 'awning1' | 'awning2' | 'solid' | 'window' | 'chimney';
const SLOTS: readonly BuildingSlot[] = ['wall', 'roof', 'canvas', 'awning1', 'awning2', 'solid', 'window', 'chimney'];

export interface BuildingPart {
  slot: BuildingSlot;
  /** Lowest detail level (0 low, 1 medium, 2 high) at which this part is drawn. */
  detail: number;
  /** Non-indexed triangles: 9 numbers per triangle, building-local metres at the model's own size. */
  pos: Float32Array;
  /** One RGB per vertex (linear), matching `pos`. */
  col: Float32Array;
}
export interface BuildingModel { name: string; w: number; d: number; h: number; parts: BuildingPart[] }
/** Models by key (`house_thatch`, `house_tile`, `tavern`, `dock` …), each with its variants in order. */
export type BuildingModels = Map<string, BuildingModel[]>;

/** `wall@1` → { slot: 'wall', detail: 1 }. Unknown names are treated as plain solid parts (Blender may add `.001`). */
export function parsePartName(name: string): { slot: BuildingSlot; detail: number } {
  const m = /^([a-z0-9]+)(?:@(\d))?/.exec(name);
  const slot = (m && (SLOTS as readonly string[]).includes(m[1]) ? m[1] : 'solid') as BuildingSlot;
  return { slot, detail: m?.[2] ? Math.min(2, Number(m[2])) : 0 };
}

function partFromMesh(mesh: THREE.Mesh, toRoot: THREE.Matrix4): BuildingPart {
  const src = mesh.geometry;
  const pos = src.getAttribute('position'), col = src.getAttribute('color'), idx = src.getIndex();
  const n = idx ? idx.count : pos.count;
  const p = new Float32Array(n * 3), c = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const k = idx ? idx.getX(i) : i;
    v.fromBufferAttribute(pos, k).applyMatrix4(toRoot);
    p[i * 3] = v.x; p[i * 3 + 1] = v.y; p[i * 3 + 2] = v.z;
    c[i * 3] = col ? col.getX(k) : 1; c[i * 3 + 1] = col ? col.getY(k) : 1; c[i * 3 + 2] = col ? col.getZ(k) : 1;
  }
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return { ...parsePartName(mat?.name ?? ''), pos: p, col: c };
}

/** Pick the building models out of a loaded scene. A node counts when it is named <key>_<n> and carries w, d, h. */
export function parseBuildingModels(scene: THREE.Object3D): BuildingModels {
  const found = new Map<string, Map<number, BuildingModel>>();
  for (const node of scene.children) {
    const m = /^(.+)_(\d+)$/.exec(node.name);
    const { w, d, h } = node.userData as { w?: number; d?: number; h?: number };
    if (!m || !(w! > 0) || !(d! > 0) || !(h! > 0)) continue;
    const parts: BuildingPart[] = [];
    node.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    node.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      parts.push(partFromMesh(o, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)));
    });
    if (!parts.length) continue;
    const byN = found.get(m[1]) ?? new Map<number, BuildingModel>();
    byN.set(Number(m[2]), { name: node.name, w: w!, d: d!, h: h!, parts });
    found.set(m[1], byN);
  }
  const out: BuildingModels = new Map();
  for (const [key, byN] of found) out.set(key, [...byN.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]));
  return out;
}

let buildingsPromise: Promise<BuildingModels | null> | null = null;
let buildingsReady: BuildingModels | null | undefined;

/** Start (or reuse) the load of the building models. Resolves to null when there are none. */
export function loadBuildingModels(): Promise<BuildingModels | null> {
  buildingsPromise ??= fetchGlb(BUILDINGS_URL).then(scene => {
    const m = scene ? parseBuildingModels(scene) : null;
    buildingsReady = m && m.size > 0 ? m : null;
    return buildingsReady;
  });
  return buildingsPromise;
}
/** The building models if already loaded, null if there are none, undefined while loading (or before the first load). */
export function buildingModelsNow(): BuildingModels | null | undefined { return buildingsReady; }

// ───────── Animals ─────────

const ANIMAL_PART = /^([a-z_]+)_(\d+)(_d)?$/;

/** A mesh's triangles as plain arrays, keeping the file's own normals (smooth on sculpted skin, flat on details). */
function shadedTriangles(mesh: THREE.Mesh): { pos: number[]; nor: number[]; col: number[] } {
  const src = mesh.geometry.getIndex() ? mesh.geometry.toNonIndexed() : mesh.geometry;
  if (!src.getAttribute('normal')) src.computeVertexNormals();
  const p = src.getAttribute('position'), n = src.getAttribute('normal'), c = src.getAttribute('color');
  const out = { pos: [] as number[], nor: [] as number[], col: [] as number[] };
  for (let i = 0; i < p.count; i++) {
    out.pos.push(p.getX(i), p.getY(i), p.getZ(i));
    out.nor.push(n.getX(i), n.getY(i), n.getZ(i));
    out.col.push(c ? c.getX(i) : 1, c ? c.getY(i) : 1, c ? c.getZ(i) : 1);
  }
  return out;
}

/**
 * The animal part shapes of a loaded scene, keyed `<species>:<part index>`. A part's sculpted skin (`<species>_<n>`)
 * and its crisp details (`<species>_<n>_d`) are merged into one geometry with the file's normals.
 */
export function parseAnimalModels(scene: THREE.Object3D): Map<string, THREE.BufferGeometry> {
  const acc = new Map<string, { pos: number[]; nor: number[]; col: number[] }>();
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = ANIMAL_PART.exec(o.name);
    if (!m) return;
    const key = `${m[1]}:${Number(m[2])}`, t = shadedTriangles(o);
    const e = acc.get(key) ?? { pos: [], nor: [], col: [] };
    e.pos.push(...t.pos); e.nor.push(...t.nor); e.col.push(...t.col);
    acc.set(key, e);
  });
  const out = new Map<string, THREE.BufferGeometry>();
  for (const [key, e] of acc) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(e.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(e.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(e.col, 3));
    g.computeBoundingSphere();
    out.set(key, g);
  }
  return out;
}

let animalsPromise: Promise<Map<string, THREE.BufferGeometry> | null> | null = null;
/** Load the animal part shapes once (null where models cannot load or the file is missing). */
export function loadAnimalModels(): Promise<Map<string, THREE.BufferGeometry> | null> {
  animalsPromise ??= fetchGlb(ANIMALS_URL).then(scene => {
    const parts = scene ? parseAnimalModels(scene) : null;
    return parts && parts.size ? parts : null;
  });
  return animalsPromise;
}
