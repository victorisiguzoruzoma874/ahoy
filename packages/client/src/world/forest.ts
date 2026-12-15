// Island forests: every Tree of the shared layout (shared/src/settlements.ts islandLayout().trees) as instanced meshes,
// one InstancedMesh pair per tree kind (trunk + crown): palms with a leaning trunk and a drooping frond crown, broadleaf
// with a rounded canopy, pines as stacked cones, low bushes. Colours vary per tree from a hash. The server treats the
// same trunks as solid, so the trees you can walk between are the trees you see.
// Optional upgrade: if /models/trees/trees.glb exists (tools/blender/make_trees.py) its tree models are instanced at the
// same places, sizes and tints in place of the code-built shapes; a missing file keeps the shapes below.
import * as THREE from 'three';
import { islandLayout, type IslandDef, type Tree, type TreeKind } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { hashStr } from './mesher';
import { applyWindSway, type WindUniforms } from './islandweather';
import { canLoadModels, floraModelsNow, loadFloraModels, treeModelsNow, type FloraModels, type TreeModel, type TreeModels, type TreeTier } from './env-models';
import { floraPalette, isFloraKind, populateFlora } from './flora';
import { FRUIT_CHANCE, isRealistic, realisticTreeModels } from './tree-models';
import { landmarkTrees, loadHybridTreeModels, packKinds } from './pack-trees';
import { buildSilhouettes, type Silhouettes } from './tree-silhouette';
import { canLoadWorldModels } from './model-library';
import { leafTexture } from './tree-textures';
import { applySurfaceDetail } from './surface-detail';

/** Fraction of the layout's trees drawn per quality (the choice is deterministic per tree, so it never flickers). */
/** Same on every quality level: graphics quality only changes how things are drawn, never what is in the world (fairness). Trunks are solid on the server, so every client must see every tree; only mesh detail varies. */
export const FOREST_KEEP: Record<Quality, number> = { low: 1, medium: 1, high: 1 };

export type TreeCounts = Record<TreeKind, number>;
export const emptyCounts = (): TreeCounts => ({ palm: 0, broadleaf: 0, pine: 0, bush: 0 });

/** Which trees are drawn at this quality (stable: tree i is kept if its hash is under the quality's fraction). */
export function forestPlan(def: IslandDef, quality: Quality): Tree[] {
  const trees = islandLayout(def).trees;
  const keep = FOREST_KEEP[quality];
  if (keep >= 1) return trees;
  return trees.filter((t, i) => hashStr(`${def.id}.t${i}`) < keep);
}

export function countByKind(trees: readonly Tree[]): TreeCounts {
  const c = emptyCounts();
  for (const t of trees) c[t.kind]++;
  return c;
}

/** A palm frond crown: seven drooping leaves around the origin. */
function frondGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const leaves = 7;
  for (let k = 0; k < leaves; k++) {
    const a = (k / leaves) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    const len = 3.0, w = 0.5;
    const mx = ca * len * 0.55, mz = sa * len * 0.55, tx = ca * len, tz = sa * len;
    const px = -sa * w, pz = ca * w;
    pos.push(0, 0, 0, mx + px, 0.4, mz + pz, mx - px, 0.4, mz - pz, mx + px, 0.4, mz + pz, tx, -0.6, tz, mx - px, 0.4, mz - pz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Three stacked cones of unit height and unit base radius (a pine), apex at y = 1. */
function pineGeometry(): THREE.BufferGeometry {
  const parts = [new THREE.ConeGeometry(1, 0.42, 7).translate(0, 0.21 + 0.14, 0), new THREE.ConeGeometry(0.78, 0.4, 7).translate(0, 0.2 + 0.4, 0), new THREE.ConeGeometry(0.52, 0.38, 7).translate(0, 0.19 + 0.66, 0)];
  const pos: number[] = [], idx: number[] = [];
  let base = 0;
  for (const g of parts) {
    const p = g.getAttribute('position'), ix = g.getIndex()!;
    for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i));
    for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + base);
    base += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  out.computeVertexNormals();
  return out;
}

/** Foliage tints of the realistic trees: lighter than the code-built shapes (the leaf pictures and the canopy shading darken them). */
const REAL_GREENS = {
  palm: ['#6aae4a', '#78ba52', '#5c9e44', '#86c05a'],
  broadleaf: ['#68a64a', '#74b252', '#82b856', '#5c9444', '#8dba52'],
  pine: ['#5f9d64', '#6aa972', '#548f5e', '#74b07a'],
  bush: ['#78ac4e', '#86b858', '#6c9e46', '#94bc58'],
};
const GREENS = {
  palm: ['#3f8a3c', '#4a9a44', '#357a38', '#58a24a'],
  broadleaf: ['#3c7a35', '#4b8a3a', '#5a9a3e', '#336a34', '#6a9a3c'],
  pine: ['#2d5f3a', '#356b40', '#27533a', '#3d7346'],
  bush: ['#5a8a3a', '#6a9a44', '#4c7a36', '#7aa84a'],
};

export interface ForestView {
  group: THREE.Group;
  counts: TreeCounts;
  instances: number;
  /** Standard materials of trunks and foliage (for wetness and wind). */
  materials: THREE.MeshStandardMaterial[];
  /** True once the Blender tree models are on screen (false = the code-built shapes). */
  readonly usesModels: boolean;
  /** Triangles drawn for this forest right now. */
  readonly triangles: number;
  /**
   * Distance detail: `true` draws the low-detail tree models (built on first use) in place of the quality's own tier,
   * for an island seen from afar. No effect on low quality (already the low tier) or with the code-built shapes.
   */
  setFar(far: boolean): void;
  /**
   * Distance detail in three steps: 0 = the quality's own tiers around the viewer, 1 = the low-detail tree models (island seen from afar),
   * 2 = one tiny instanced stand-in per tree kind (tree-silhouette.ts: same positions, heights and tints; an island a kilometre away).
   */
  setDistance(level: 0 | 1 | 2): void;
  /**
   * Where the camera is (world metres): the realistic trees near it are drawn in full detail, farther ones lighter (cheap to
   * call every frame; the sets are rebuilt only after the viewer has moved a few metres). No effect on the other tree sets.
   */
  setViewer(x: number, z: number): void;
  dispose(): void;
}

/** Which model variant a tree uses: stable per tree, spread evenly over the variants. */
export function treeVariant(t: Pick<Tree, 'x' | 'z'>, variants: number): number {
  return variants <= 1 ? 0 : Math.min(variants - 1, Math.floor(hashStr(`${t.x},${t.z}`, 5) * variants));
}

/** The model tier for a graphics quality: lighter models on medium and low. */
export const treeTier = (quality: Quality): TreeTier => (quality === 'low' ? 'low' : quality === 'medium' ? 'mid' : 'full');

/** How much of the code-built palm lean a palm MODEL gets (its trunk is already curved). */
export const MODEL_PALM_LEAN = 0.35;

interface ForestMaterials {
  trunk: THREE.MeshStandardMaterial;
  /** Trunks of the Blender models: white, coloured by the model's own vertex colours. */
  modelTrunk: THREE.MeshStandardMaterial;
  leaves: Record<TreeKind, THREE.MeshStandardMaterial>;
  /** The realistic trees: furrowed bark (palms: ringed), and fruit. */
  bark: Record<TreeKind, THREE.MeshStandardMaterial>;
  fruit: THREE.MeshStandardMaterial;
  /** True while the realistic tree models are shown (leaf pictures, bark shader, fruit, brighter tints). */
  realistic: boolean;
}

const geoTriangles = (g: THREE.BufferGeometry): number => (g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count) / 3;

/** Materials of one forest: foliage (swaying), trunks (plain, and the realistic furrowed bark), fruit. */
function makeForestMaterials(quality: Quality, wind?: WindUniforms): { fm: ForestMaterials; mats: THREE.MeshStandardMaterial[]; owned: { dispose(): void }[] } {
  const owned: { dispose(): void }[] = [];
  const mats: THREE.MeshStandardMaterial[] = [];
  // Every foliage material sways with the island wind (instanced vertex shader); trunks too, a little.
  const track = (m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => { mats.push(m); if (wind) applyWindSway(m, wind); owned.push(m); return m; };
  // Leaf cards are lit as part of the crown: the back of a card keeps the front's normal (which points away from the crown's
  // middle) instead of flipping, so the underside of a canopy is shaded softly rather than going black.
  const leafMat = (side: THREE.Side = THREE.FrontSide) => {
    const m = track(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, side }));
    const prevKey = m.customProgramCacheKey.bind(m), prev = m.onBeforeCompile;
    m.customProgramCacheKey = () => `${prevKey()}|leafnoflip`;
    m.onBeforeCompile = (shader, renderer) => {
      prev.call(m, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'));
    };
    return m;
  };
  const fm: ForestMaterials = {
    trunk: track(new THREE.MeshStandardMaterial({ color: '#7a5a3a', roughness: 1 })),
    modelTrunk: track(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, vertexColors: true })),
    leaves: { palm: leafMat(THREE.DoubleSide), broadleaf: leafMat(), pine: leafMat(), bush: leafMat() },
    bark: {} as Record<TreeKind, THREE.MeshStandardMaterial>,
    fruit: track(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.42, metalness: 0, vertexColors: true })),
    realistic: false,
  };
  for (const k of ['palm', 'broadleaf', 'pine', 'bush'] as TreeKind[]) {
    const m = track(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.96, vertexColors: true }));
    applySurfaceDetail(m, k === 'palm' ? 'ringbark' : 'bark', quality);
    fm.bark[k] = m;
  }
  return { fm, mats, owned };
}

/** Set the leaf materials up for the models in use: vertex colours (models), leaf pictures and double sides (realistic). */
function configureLeaves(fm: ForestMaterials, useModels: boolean, real: boolean, pack: ReadonlySet<TreeKind> = new Set()): void {
  fm.realistic = real;
  for (const k of Object.keys(fm.leaves) as TreeKind[]) {
    const lm = fm.leaves[k];
    lm.vertexColors = useModels;
    // Realistic leaves are pictures on cards: alpha-tested, seen from both sides. (The palm's leaflets are real geometry.)
    // Pack trees are solid low-poly crowns in their own colours: no picture, flat faces.
    const cards = real && !pack.has(k);
    lm.map = cards ? leafTexture(k) : null; lm.alphaTest = cards && lm.map ? 0.42 : 0;
    lm.flatShading = pack.has(k);
    lm.side = real || k === 'palm' ? THREE.DoubleSide : THREE.FrontSide;
    lm.needsUpdate = true;
  }
}

/** Build the forest of one island (island-local coordinates: the caller positions the group at the island centre). */
export function buildForest(def: IslandDef, quality: Quality, wind?: WindUniforms, models: TreeModels | null | undefined = treeModelsNow(), onMaterial?: (m: THREE.MeshStandardMaterial) => void): ForestView {
  const planned = forestPlan(def, quality);
  // Dead trees (Whisper Steps) are drawn by world/haunted-view.ts; landmark trees by world/island-folk.ts (in a browser).
  const marks = new Set(canLoadWorldModels() ? landmarkTrees(def).map(l => l.tree) : []);
  const trees = planned.filter(t => !t.dead && !marks.has(t));
  const counts = countByKind(trees);
  const group = new THREE.Group();
  group.name = `forest:${def.id}`;
  const { fm, mats, owned } = makeForestMaterials(quality, wind);

  type TreeSet = { dispose(): void; readonly triangles: number; update?(vx: number, vz: number): void };
  let current: TreeSet | null = null;
  let viewer: { x: number; z: number } | null = null, viewerAt: { x: number; z: number } | null = null;
  let farSet: { dispose(): void; triangles: number } | null = null;
  let loaded: TreeModels | null = null;
  let usesModels = false, disposed = false, far = false, level: 0 | 1 | 2 = 0;
  let silSet: Silhouettes | null = null;
  const near = new THREE.Group(), distant = new THREE.Group();
  near.name = 'forest:near'; distant.name = 'forest:far'; distant.visible = false;
  group.add(near, distant);
  const tier = treeTier(quality);
  // The textured tree species (flora.ts) draw the broadleaf and pine trees of the islands that have a palette, once their file
  // has loaded; palms and bushes (and everything, until then) stay with the forest's own models.
  const palette = floraPalette(def.id);
  let flora: FloraModels | null = null, lastModels: TreeModels | null = null;
  const show = (m: TreeModels | null): void => {
    current?.dispose(); farSet?.dispose(); farSet = null;
    lastModels = m;
    const useModels = !!m && (Object.keys(counts) as TreeKind[]).every(k => counts[k] === 0 || m[tier][k].length > 0);
    // Model leaves carry shading in their vertex colours; the code-built shapes have no colour attribute.
    configureLeaves(fm, useModels, useModels && isRealistic(m), useModels ? packKinds(m) : undefined);
    current = useModels ? (isRealistic(m) ? populateLod(near, def, trees, fm, m, quality) : populateModels(near, def, trees, tier, fm, m!)) : populateShapes(near, def, trees, quality, fm);
    usesModels = useModels; loaded = useModels ? m : null;
    if (viewer && current.update) { current.update(viewer.x, viewer.z); viewerAt = { ...viewer }; }
    apply();
  };
  const farUsable = () => !!loaded && (tier !== 'low' || isRealistic(loaded)) && (Object.keys(counts) as TreeKind[]).every(k => counts[k] === 0 || loaded!.low[k].length > 0);
  const apply = (): void => {
    const useSil = level >= 2;
    const useFar = far && !useSil && farUsable();
    if (useFar && !farSet) farSet = populateModels(distant, def, trees, 'low', fm, loaded!);
    if (useSil && !silSet) {
      silSet = buildSilhouettes(trees, (t, k) => treeMatrix(def, k, t), (t, k) => { _col.set(REAL_GREENS[k][Math.floor(hashStr(`${t.x},${t.z}`, 2) * REAL_GREENS[k].length) % REAL_GREENS[k].length]); _col.offsetHSL(0, 0, (hashStr(`${t.x},${t.z}`, 3) - 0.5) * 0.08); return _col.clone(); });
      group.add(silSet.group);
    }
    near.visible = !useFar && !useSil; distant.visible = useFar;
    if (silSet) silSet.group.visible = useSil;
  };
  show(models ?? null);
  // Models still loading (or never asked for): keep the shapes on screen and swap when the file arrives.
  // In a browser the realistic trees replace the shapes right away (built once, shared by every island); elsewhere (tests,
  // the server) the shapes stay.
  if (models === undefined && canLoadModels()) {
    let pack = false;
    const id = setTimeout(() => { if (!disposed && !pack) show(realisticTreeModels()); }, 0);
    owned.push({ dispose() { clearTimeout(id); } });
    // The nature pack's oaks, spruces and shrubs take over from the grown broadleafs, pines and bushes when they arrive.
    void loadHybridTreeModels().then(m => { if (m && !disposed) { pack = true; show(m); } });
  }
  // The flora file (a few MB) loads once for the whole game; when it arrives the island's broadleaf and pine trees swap to it.
  if (palette && canLoadModels()) {
    const ready = floraModelsNow();
    const adopt = (f: FloraModels | null): void => { if (disposed || !f || flora) return; flora = f; show(lastModels); };
    if (ready) adopt(ready); else loadFloraModels().then(adopt, () => { /* keep the forest's own trees */ });
  }

  return {
    group, counts: countByKind(planned), instances: planned.length, materials: mats,
    get usesModels() { return usesModels; },
    get triangles() { return (silSet?.group.visible ? silSet.triangles : distant.visible ? farSet?.triangles : current?.triangles) ?? 0; },
    setFar(v: boolean) { if (v === far) return; far = v; if (!v) level = 0; else if (level === 0) level = 1; apply(); },
    setDistance(l: 0 | 1 | 2) { if (l === level) return; level = l; far = l > 0; apply(); },
    setViewer(x: number, z: number) {
      viewer = { x, z };
      if (!current?.update || far) return;
      if (viewerAt && Math.hypot(x - viewerAt.x, z - viewerAt.z) < 3) return;
      viewerAt = { x, z }; current.update(x, z);
    },
    dispose() { disposed = true; current?.dispose(); current = null; farSet?.dispose(); farSet = null; silSet?.dispose(); silSet = null; for (const d of owned) d.dispose(); group.removeFromParent(); },
  };
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _col = new THREE.Color();

function instanced(group: THREE.Group, made: THREE.InstancedMesh[], geo: THREE.BufferGeometry, mat: THREE.Material, n: number): THREE.InstancedMesh {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
  im.count = n; im.frustumCulled = false; im.userData.skipAutoShadow = true; im.castShadow = false;
  group.add(im); made.push(im);
  return im;
}

const treeRot = (t: Tree, lean: number): THREE.Quaternion => {
  const yaw = hashStr(`${t.x},${t.z}`, 1) * Math.PI * 2;
  _e.set(lean, yaw, 0, 'YXZ'); return _q.setFromEuler(_e);
};
/** Pack trees (world/pack-trees.ts) carry their own leaf colours: they only vary a little in lightness. */
const PACK_TINT = '#f4f4f4';
const treeTint = (k: TreeKind, t: Tree, im: THREE.InstancedMesh, i: number, real = false, pack = false): void => {
  const pal = real ? REAL_GREENS[k] : GREENS[k];
  _col.set(pack ? PACK_TINT : pal[Math.floor(hashStr(`${t.x},${t.z}`, 2) * pal.length) % pal.length]);
  _col.offsetHSL(0, 0, (hashStr(`${t.x},${t.z}`, 3) - 0.5) * 0.08);
  im.setColorAt(i, _col);
};
const finish = (group: THREE.Group, made: THREE.InstancedMesh[], geos: THREE.BufferGeometry[]): { dispose(): void; triangles: number } => {
  let triangles = 0;
  for (const o of made) {
    o.instanceMatrix.needsUpdate = true; if (o.instanceColor) o.instanceColor.needsUpdate = true;
    triangles += geoTriangles(o.geometry) * o.count;
    // Cull a whole kind/variant when none of its trees can be on screen (bounds padded for the wind sway).
    o.computeBoundingSphere();
    if (o.boundingSphere) { o.boundingSphere.radius += 4; o.frustumCulled = true; }
  }
  return { triangles, dispose() { for (const o of made) { group.remove(o); o.dispose(); } for (const g of geos) g.dispose(); } };
};

/** The Blender models: one InstancedMesh pair (trunk + leaves) per kind and variant, each tree scaled to its height. */
function populateModels(group: THREE.Group, def: IslandDef, trees: readonly Tree[], tier: TreeTier, fm: ForestMaterials, models: TreeModels): { dispose(): void; triangles: number } {
  const made: THREE.InstancedMesh[] = [];
  const set = models[tier];
  for (const kind of Object.keys(set) as TreeKind[]) {
    const variants: TreeModel[] = set[kind];
    if (!variants.length) continue;
    const mine = trees.filter(t => t.kind === kind);
    variants.forEach((model, v) => {
      const list = mine.filter(t => treeVariant(t, variants.length) === v);
      if (!list.length) return;
      const trunks = instanced(group, made, model.trunk, fm.realistic ? fm.bark[kind] : fm.modelTrunk, list.length);
      const leaves = instanced(group, made, model.leaves, fm.leaves[kind], list.length);
      // Fruit: only on the trees that bear it (a stable pick per tree).
      const bearing = model.fruit && fm.realistic ? list.filter(t => hashStr(`${t.x},${t.z}`, 6) < FRUIT_CHANCE[kind]) : [];
      const fruit = bearing.length ? instanced(group, made, model.fruit!, fm.fruit, bearing.length) : null;
      let fi = 0;
      list.forEach((t, i) => {
        const lean = kind === 'palm' ? (hashStr(`${t.x},${t.z}`, 4) - 0.5) * 0.45 * MODEL_PALM_LEAN : 0;
        treeRot(t, lean);
        _p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
        _m.compose(_p, _q, _s.set(t.h * (t.w ?? 1), t.h, t.h * (t.w ?? 1)));
        trunks.setMatrixAt(i, _m); leaves.setMatrixAt(i, _m);
        if (fruit && fi < bearing.length && bearing[fi] === t) fruit.setMatrixAt(fi++, _m);
        treeTint(kind, t, leaves, i, fm.realistic, packKinds(models).has(kind));
      });
    });
  }
  return finish(group, made, []);   // the geometries belong to the shared model cache
}

/** Metres from the viewer inside which a tree is drawn at full detail / at mid detail (beyond: the light tier), by quality. */
export const LOD_RADII: Record<Quality, [number, number]> = { high: [24, 75], medium: [12, 48], low: [0, 24] };

const treeMatrix = (def: IslandDef, kind: TreeKind, t: Tree, q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3()): THREE.Matrix4 => {
  const lean = kind === 'palm' ? (hashStr(`${t.x},${t.z}`, 4) - 0.5) * 0.45 * MODEL_PALM_LEAN : 0;
  const yaw = hashStr(`${t.x},${t.z}`, 1) * Math.PI * 2;
  q.setFromEuler(new THREE.Euler(lean, yaw, 0, 'YXZ'));
  p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
  return new THREE.Matrix4().compose(p, q, s.set(t.h * (t.w ?? 1), t.h, t.h * (t.w ?? 1)));
};

/**
 * The realistic trees with distance detail: every tree exists in three tiers (full, mid, light) and is drawn in the one that
 * matches its distance to the viewer, so the few trees you stand among are rich (branches, leaves, fruit) while the forest
 * as a whole stays inside the triangle budget. `update(x, z)` reassigns the instances; nothing is rebuilt.
 */
function populateLod(group: THREE.Group, def: IslandDef, trees: readonly Tree[], fm: ForestMaterials, models: TreeModels, quality: Quality): { dispose(): void; readonly triangles: number; update(vx: number, vz: number): void } {
  const made: THREE.InstancedMesh[] = [];
  const [rFull, rMid] = LOD_RADII[quality], tiers = ['full', 'mid', 'low'] as const;
  interface Group {
    xs: number[]; zs: number[]; mats: THREE.Matrix4[]; tints: THREE.Color[]; bears: boolean[];
    trunk: THREE.InstancedMesh[]; leaves: THREE.InstancedMesh[]; fruit: (THREE.InstancedMesh | null)[];
  }
  const groups: Group[] = [];
  for (const kind of Object.keys(models.full) as TreeKind[]) {
    const variants = models.full[kind];
    if (!variants.length) continue;
    const mine = trees.filter(t => t.kind === kind);
    variants.forEach((_, v) => {
      const list = mine.filter(t => treeVariant(t, variants.length) === v);
      if (!list.length) return;
      const g: Group = { xs: list.map(t => t.x), zs: list.map(t => t.z), mats: list.map(t => treeMatrix(def, kind, t)), tints: list.map(t => { _col.set(packKinds(models).has(kind) ? PACK_TINT : REAL_GREENS[kind][Math.floor(hashStr(`${t.x},${t.z}`, 2) * REAL_GREENS[kind].length) % REAL_GREENS[kind].length]); _col.offsetHSL(0, 0, (hashStr(`${t.x},${t.z}`, 3) - 0.5) * 0.08); return _col.clone(); }), bears: list.map(t => hashStr(`${t.x},${t.z}`, 6) < FRUIT_CHANCE[kind]), trunk: [], leaves: [], fruit: [] };
      for (const tier of tiers) {
        const model = models[tier][kind][v]!;
        g.trunk.push(instanced(group, made, model.trunk, fm.bark[kind], list.length));
        g.leaves.push(instanced(group, made, model.leaves, fm.leaves[kind], list.length));
        g.fruit.push(model.fruit ? instanced(group, made, model.fruit, fm.fruit, g.bears.filter(Boolean).length) : null);
        for (const o of [g.trunk[g.trunk.length - 1]!, g.leaves[g.leaves.length - 1]!, g.fruit[g.fruit.length - 1]]) if (o) { o.count = 0; o.frustumCulled = false; o.instanceMatrix.setUsage(THREE.DynamicDrawUsage); }
        g.leaves[g.leaves.length - 1]!.setColorAt(0, g.tints[0]!);
        g.leaves[g.leaves.length - 1]!.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      }
      groups.push(g);
    });
  }
  let triangles = 0;
  const r0 = rFull * rFull, r1 = rMid * rMid;
  const update = (vx: number, vz: number): void => {
    triangles = 0;
    for (const g of groups) {
      const n = [0, 0, 0], nf = [0, 0, 0];
      for (let i = 0; i < g.xs.length; i++) {
        const dx = g.xs[i]! - vx, dz = g.zs[i]! - vz, d2 = dx * dx + dz * dz, t = d2 < r0 ? 0 : d2 < r1 ? 1 : 2, k = n[t]!++;
        g.trunk[t]!.setMatrixAt(k, g.mats[i]!); g.leaves[t]!.setMatrixAt(k, g.mats[i]!); g.leaves[t]!.setColorAt(k, g.tints[i]!);
        const fr = g.fruit[t];
        if (fr && g.bears[i]) fr.setMatrixAt(nf[t]!++, g.mats[i]!);
      }
      for (let t = 0; t < 3; t++) {
        const tr = g.trunk[t]!, lv = g.leaves[t]!, fr = g.fruit[t];
        tr.count = lv.count = n[t]!; tr.instanceMatrix.needsUpdate = lv.instanceMatrix.needsUpdate = true; lv.instanceColor!.needsUpdate = true;
        triangles += (geoTriangles(tr.geometry) + geoTriangles(lv.geometry)) * n[t]!;
        if (fr) { fr.count = nf[t]!; fr.instanceMatrix.needsUpdate = true; triangles += geoTriangles(fr.geometry) * nf[t]!; }
      }
    }
  };
  update(1e9, 1e9);   // until a viewer is known, everything is light
  return { get triangles() { return triangles; }, update, dispose() { for (const o of made) { group.remove(o); o.dispose(); } } };
}

/** The code-built shapes: palms with a leaning trunk and a frond crown, broadleaf, pines and bushes. */
function populateShapes(group: THREE.Group, def: IslandDef, trees: readonly Tree[], quality: Quality, fm: ForestMaterials): { dispose(): void; triangles: number } {
  const made: THREE.InstancedMesh[] = [], geos: THREE.BufferGeometry[] = [];
  const own = <T extends THREE.BufferGeometry>(g: T): T => { geos.push(g); return g; };
  const seg = quality === 'high' ? 7 : quality === 'medium' ? 6 : 5;
  const trunkGeo = own(new THREE.CylinderGeometry(0.1, 0.18, 1, seg).translate(0, 0.5, 0));
  const frondGeo = own(frondGeometry());
  const canopyGeo = own(new THREE.IcosahedronGeometry(1, quality === 'high' ? 1 : 0));
  const pineGeo = own(pineGeometry());
  const bushGeo = own(new THREE.DodecahedronGeometry(1, 0));
  const m = _m, q = _q, p = _p, s = _s;
  const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number) => instanced(group, made, geo, mat, n);
  const byKind = (k: TreeKind) => trees.filter(t => t.kind === k);
  const rot = treeRot, tint = treeTint;
  const trunkMat = fm.trunk;

  // Palms: a leaning trunk and a frond crown at its top.
  const palms = byKind('palm');
  if (palms.length) {
    const trunks = mk(trunkGeo, trunkMat, palms.length), crowns = mk(frondGeo, fm.leaves.palm, palms.length);
    palms.forEach((t, i) => {
      const lean = (hashStr(`${t.x},${t.z}`, 4) - 0.5) * 0.45;
      rot(t, lean);
      p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
      m.compose(p, q, s.set(1.2 * (t.w ?? 1), t.h, 1.2 * (t.w ?? 1))); trunks.setMatrixAt(i, m);
      // Crown at the trunk top: the lean tilts the trunk toward +Z in its yaw frame.
      const up = new THREE.Vector3(0, t.h, 0).applyQuaternion(q);
      p.add(up);
      m.compose(p, q, s.set(t.w ?? 1, 1, t.w ?? 1)); crowns.setMatrixAt(i, m);
      tint('palm', t, crowns, i);
    });
  }
  // Broadleaf: a trunk and a rounded canopy.
  const broad = byKind('broadleaf');
  if (broad.length) {
    const trunks = mk(trunkGeo, trunkMat, broad.length), canopy = mk(canopyGeo, fm.leaves.broadleaf, broad.length);
    broad.forEach((t, i) => {
      rot(t, (hashStr(`${t.x},${t.z}`, 4) - 0.5) * 0.12);
      p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
      m.compose(p, q, s.set(1.7 * (t.w ?? 1), t.h * 0.55, 1.7 * (t.w ?? 1))); trunks.setMatrixAt(i, m);
      p.y += t.h * 0.5;
      m.compose(p, q, s.set(t.h * 0.34 * (t.w ?? 1), t.h * 0.3, t.h * 0.34 * (t.w ?? 1))); canopy.setMatrixAt(i, m);
      tint('broadleaf', t, canopy, i);
    });
  }
  // Pines: a short trunk under three cones.
  const pines = byKind('pine');
  if (pines.length) {
    const trunks = mk(trunkGeo, trunkMat, pines.length), cones = mk(pineGeo, fm.leaves.pine, pines.length);
    pines.forEach((t, i) => {
      rot(t, 0);
      p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
      m.compose(p, q, s.set(1.4 * (t.w ?? 1), t.h * 0.3, 1.4 * (t.w ?? 1))); trunks.setMatrixAt(i, m);
      p.y += t.h * 0.18;
      m.compose(p, q, s.set(t.h * 0.2 * (t.w ?? 1), t.h * 0.82, t.h * 0.2 * (t.w ?? 1))); cones.setMatrixAt(i, m);
      tint('pine', t, cones, i);
    });
  }
  // Bushes.
  const bushes = byKind('bush');
  if (bushes.length) {
    const shrub = mk(bushGeo, fm.leaves.bush, bushes.length);
    bushes.forEach((t, i) => {
      rot(t, 0);
      p.set(t.x - def.x, t.y + t.h * 0.2, t.z - def.z);
      m.compose(p, q, s.set(t.h * 0.55 * (t.w ?? 1), t.h * 0.42, t.h * 0.55 * (t.w ?? 1))); shrub.setMatrixAt(i, m);
      tint('bush', t, shrub, i);
    });
  }
  return finish(group, made, geos);
}

/**
 * A row of trees for judging the tree models up close (world/tree-lab.ts): the given trees drawn with the realistic models
 * and the forest's own materials, without an island around them.
 */
export function buildTreeLab(trees: readonly Tree[], quality: Quality, tier: TreeTier = treeTier(quality), wind?: WindUniforms): { group: THREE.Group; dispose(): void } {
  const { fm, owned } = makeForestMaterials(quality, wind);
  const models = realisticTreeModels();
  configureLeaves(fm, true, true);
  const group = new THREE.Group();
  const set = populateModels(group, { x: 0, z: 0 } as IslandDef, trees, tier, fm, models);
  return { group, dispose() { set.dispose(); for (const o of owned) o.dispose(); group.removeFromParent(); } };
}
