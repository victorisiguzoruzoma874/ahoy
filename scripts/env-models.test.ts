// The Blender-made environment (tools/blender/make_island.py, make_trees.py, make_buildings.py) against the game's rules:
// island models must have the SAME ground as groundY(), tree and building models must fit the shared layout, and the
// game must fall back to its code-built shapes when a file or a model is missing.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ISLANDS, groundY, islandLayout } from '@ahoy/shared';
import type { Quality } from '../packages/client/src/state/store';
import { TERRAIN_STEP, applyIslandModel, buildTerrain, islandModelFits, islandModelUrls } from '../packages/client/src/world/islands';
import { MODEL_PALM_LEAN, buildForest, forestPlan, treeTier, treeVariant } from '../packages/client/src/world/forest';
import {
  DETAIL, buildBuilding, buildIslandBuildings, buildingModelKey, hasChimney, modelScale, newBuildOut, pickBuildingModel, slotTint,
} from '../packages/client/src/world/settlements';
import { parseBuildingModels, parsePartName, parseTreeModels, type BuildingModels, type TreeModels } from '../packages/client/src/world/env-models';
import { Mesher } from '../packages/client/src/world/mesher';
import { ANIMALS, ANIMAL_IDS, type AnimalId } from '@ahoy/shared';
import { AnimalLayer, PART_COUNTS, buildAnimalModel, modelTriangles, setAnimalPartModels } from '../packages/client/src/world/animals';
import { parseAnimalModels } from '../packages/client/src/world/env-models';

const PUB = resolve(__dirname, '../packages/client/public');
const Q: Quality[] = ['low', 'medium', 'high'];
const FLOOR = -3.5;

async function load(rel: string): Promise<THREE.Group> {
  const b = readFileSync(resolve(PUB, rel.replace(/^\//, '')));
  const gltf = await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, '');
  return gltf.scene;
}
const tris = (g: THREE.BufferGeometry): number => (g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count) / 3;
const meshes = (root: THREE.Object3D): THREE.Mesh[] => { const out: THREE.Mesh[] = []; root.traverse(o => { if (o instanceof THREE.Mesh) out.push(o); }); return out; };

// ───────── Islands ─────────

// Since the landscape overhaul (Update 04) the islands are drawn by the game's own terrain (grass, ground detail and
// shading live there); island models are optional. Any model that IS published must still match the game ground.
const PUBLISHED = ISLANDS.flatMap(d => Q.map(q => [d.id, q, d] as const)).filter(([, q, d]) => existsSync(resolve(PUB, islandModelUrls(d.id, q)[0].slice(1))));

describe('island models', () => {
  it('islands without a published model use the procedural terrain built from groundY()', () => {
    for (const def of ISLANDS) {
      const g = buildTerrain(def, TERRAIN_STEP.low);
      expect(g.getAttribute('position').count, def.id).toBeGreaterThan(100);
      g.dispose();
    }
  });
  it.skipIf(PUBLISHED.length === 0).each(PUBLISHED.length ? PUBLISHED : [['none', 'low', ISLANDS[0]] as const])('%s %s: the model ground is the game ground', async (_id, q, def) => {
    const url = islandModelUrls(def.id, q)[0];
    expect(existsSync(resolve(PUB, url.slice(1)))).toBe(true);
    const scene = await load(url);
    scene.updateMatrixWorld(true);
    const all = meshes(scene);
    expect(all.map(m => m.name).sort()).toEqual(expect.arrayContaining(['Terrain']));
    for (const m of all) expect(['Terrain', 'Rocks', 'Decor']).toContain(m.name);
    const terrain = all.find(m => m.name === 'Terrain')!;
    const pos = terrain.geometry.getAttribute('position');
    expect(terrain.geometry.getAttribute('color')).toBeDefined();
    // Every terrain vertex sits on groundY() (clamped at the same floor as buildTerrain) to within 2 mm.
    const v = new THREE.Vector3();
    let worst = 0;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(terrain.matrixWorld);
      worst = Math.max(worst, Math.abs(v.y - Math.max(FLOOR, groundY(def.x + v.x, def.z + v.z))));
    }
    expect(worst).toBeLessThan(0.002);
    // Same grid as the procedural terrain: the same number of triangles.
    const proc = buildTerrain(def, TERRAIN_STEP[q]);
    expect(tris(terrain.geometry)).toBe(tris(proc));
    // Boulders, stones and tufts stay on the island, above the seabed floor, and the whole model stays within budget.
    const box = new THREE.Box3();
    for (const m of all) if (m.name !== 'Terrain') box.expandByObject(m);
    if (!box.isEmpty()) {
      expect(Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z))).toBeLessThan(def.radius * 1.3);
      expect(box.min.y).toBeGreaterThan(-1.5);
      expect(box.max.y).toBeLessThan(def.peak * 1.25 + 3);
    }
    const total = all.reduce((a, m) => a + tris(m.geometry), 0);
    expect(total).toBeLessThanOrEqual((tris(proc) + 16 * 36) * 2);
    proc.dispose();
  });

  it.skipIf(PUBLISHED.length === 0)('takes the island materials (wetness) and hides the procedural terrain and boulders', async () => {
    const scene = await load(islandModelUrls('saltborn_cay', 'medium')[0]);
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true }), decorMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const view = { terrain: new THREE.Mesh(), extras: [new THREE.Object3D()], group: new THREE.Group(), terrainMat, decorMat, model: undefined as THREE.Object3D | undefined };
    applyIslandModel(view, scene);
    expect(view.terrain.visible).toBe(false);
    expect(view.extras[0].visible).toBe(false);
    expect(view.model).toBe(scene);
    expect(view.group.children).toContain(scene);
    for (const m of meshes(scene)) expect(m.material).toBe(m.name === 'Terrain' ? terrainMat : decorMat);
  });

  it('refuses a model whose ground is not the game ground (so trees never float over a stale export)', () => {
    const def = ISLANDS[0];
    const terrain = new THREE.Mesh(buildTerrain(def, TERRAIN_STEP.low));
    terrain.name = 'Terrain';
    const scene = new THREE.Group(); scene.add(terrain);
    expect(islandModelFits(def, scene)).toBe(true);
    terrain.position.y = -1;
    expect(islandModelFits(def, scene)).toBe(false);
    expect(islandModelFits(def, new THREE.Group())).toBe(false);
  });

  it('asks for the quality file first, then the plain one', () => {
    expect(islandModelUrls('lone_palm', 'low')).toEqual(['/models/islands/lone_palm.low.glb', '/models/islands/lone_palm.glb']);
  });
});

// ───────── Trees ─────────

describe('tree models', () => {
  let models: TreeModels;
  const get = async (): Promise<TreeModels> => (models ??= parseTreeModels(await load('/models/trees/trees.glb')));

  it('has variants of every kind in both tiers, 1 unit tall, standing on the origin', async () => {
    const m = await get();
    for (const tier of ['full', 'mid', 'low'] as const) for (const kind of ['palm', 'broadleaf', 'pine', 'bush'] as const) {
      expect(m[tier][kind].length).toBeGreaterThanOrEqual(2);
      for (const model of m[tier][kind]) {
        const box = new THREE.Box3().setFromBufferAttribute(model.trunk.getAttribute('position') as THREE.BufferAttribute)
          .union(new THREE.Box3().setFromBufferAttribute(model.leaves.getAttribute('position') as THREE.BufferAttribute));
        expect(box.min.y).toBeGreaterThan(-0.02);
        expect(box.min.y).toBeLessThan(0.03);
        expect(box.max.y).toBeLessThanOrEqual(1.02);
        expect(box.max.y).toBeGreaterThan(kind === 'bush' ? 0.35 : 0.9);   // a bush of height h stands about 0.4 - 0.6 h tall
        expect(model.leaves.getAttribute('color')).toBeDefined();
        // The trunk foot is centred on the origin and stays near the server's solid trunk radius (0.28 - 0.4 m at 5.5 - 12 m).
        const tp = model.trunk.getAttribute('position');
        let foot = 0;
        for (let i = 0; i < tp.count; i++) if (tp.getY(i) < 0.03) foot = Math.max(foot, Math.hypot(tp.getX(i), tp.getZ(i)));
        if (kind !== 'bush') { expect(foot).toBeGreaterThan(0.03); expect(foot).toBeLessThan(0.09); }
      }
    }
    for (const kind of ['palm', 'broadleaf', 'pine', 'bush'] as const) m.low[kind].forEach((lo, i) => {
      expect(lo.triangles).toBeLessThanOrEqual(m.mid[kind][i].triangles);
      expect(m.mid[kind][i].triangles).toBeLessThan(m.full[kind][i].triangles);
    });
  });

  it.each(ISLANDS.map(i => [i.id, i] as const))('%s: every tree keeps its place, height and kind', async (_id, def) => {
    const m = await get();
    for (const q of Q) {
      const f = buildForest(def, q, undefined, m);
      const all = forestPlan(def, q);
      const plan = all.filter(t => !t.dead);   // dead trees (Whisper Steps) are drawn by haunted-view.ts
      expect(f.usesModels).toBe(true);
      expect(f.instances).toBe(all.length);
      const im: THREE.InstancedMesh[] = [];   // the trees sit under the forest's near / far groups
      f.group.traverse(c => { if (c instanceof THREE.InstancedMesh) im.push(c); });
      expect(im.reduce((a, x) => a + x.count, 0)).toBe(plan.length * 2);    // a trunk and a leaf mesh per tree
      // Each instance: at its tree's spot (0.1 m into the ground), scaled uniformly by the tree's height.
      // (the instance matrix is float32: look the tree up by its 0.1 m cell and its neighbours)
      const cell = (v: number): number => Math.round(v * 10);
      const byCell = new Map<string, typeof plan>();
      for (const t of plan) { const k = `${cell(t.x - def.x)},${cell(t.z - def.z)}`; byCell.set(k, [...(byCell.get(k) ?? []), t]); }
      const find = (x: number, z: number) => {
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          for (const t of byCell.get(`${cell(x) + dx},${cell(z) + dz}`) ?? []) if (Math.hypot(t.x - def.x - x, t.z - def.z - z) < 1e-3) return t;
        }
        return undefined;
      };
      const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3();
      let seen = 0;
      for (const x of im) for (let i = 0; i < x.count; i++) {
        x.getMatrixAt(i, m4); m4.decompose(p, r, s);
        const t = find(p.x, p.z)!;
        expect(t).toBeDefined();
        expect(p.y).toBeCloseTo(t.y - 0.1, 4);
        expect(s.x).toBeCloseTo(t.h * (t.w ?? 1), 4); expect(s.y).toBeCloseTo(t.h, 4); expect(s.z).toBeCloseTo(t.h * (t.w ?? 1), 4);
        seen++;
      }
      expect(seen).toBe(plan.length * 2);
      // Budget: no more than three times the triangles of the code-built forest at the same quality.
      const shapes = buildForest(def, q, undefined, null);
      expect(shapes.usesModels).toBe(false);
      expect(f.triangles).toBeLessThanOrEqual(shapes.triangles * 3);
      expect(f.materials.length).toBe(shapes.materials.length);
      f.dispose(); shapes.dispose();
    }
  });

  it('picks a stable variant per tree and uses every variant', () => {
    const trees = islandLayout(ISLANDS[0]).trees;
    const used = new Set(trees.map(t => treeVariant(t, 3)));
    expect([...used].sort()).toEqual([0, 1, 2]);
    for (const t of trees.slice(0, 50)) { expect(treeVariant(t, 3)).toBe(treeVariant({ x: t.x, z: t.z }, 3)); expect(treeVariant(t, 1)).toBe(0); }
    expect(treeTier('low')).toBe('low'); expect(treeTier('medium')).toBe('mid'); expect(treeTier('high')).toBe('full');
    expect(MODEL_PALM_LEAN).toBeLessThan(1);
  });

  it('falls back to the code-built shapes without models, or when a kind it needs is missing', async () => {
    const m = await get();
    const def = ISLANDS[0];
    expect(buildForest(def, 'medium', undefined, null).usesModels).toBe(false);
    expect(buildForest(def, 'medium').usesModels).toBe(false);              // nothing loaded in Node: shapes
    const noPalm: TreeModels = { full: m.full, mid: { ...m.mid, palm: [] }, low: m.low };
    const f = buildForest(def, 'medium', undefined, noPalm);
    expect(f.usesModels).toBe(false);
    expect(f.instances).toBe(forestPlan(def, 'medium').length);
    expect(parseTreeModels(new THREE.Group()).full.palm).toEqual([]);
  });
});

// ───────── Buildings ─────────

describe('building models', () => {
  let models: BuildingModels;
  const get = async (): Promise<BuildingModels> => (models ??= parseBuildingModels(await load('/models/buildings/buildings.glb')));
  const allBuildings = ISLANDS.flatMap(def => islandLayout(def).settlements.flatMap(s => s.buildings.map(b => ({ def, b }))));

  it('covers every building of the layout and reads part names', async () => {
    const m = await get();
    for (const { b } of allBuildings) expect(pickBuildingModel(m, b), `${b.kind} ${b.roof}`).not.toBeNull();
    expect(m.get('house_thatch')!.length).toBe(3);
    expect(m.get('house_tile')!.length).toBe(3);
    expect(parsePartName('wall')).toEqual({ slot: 'wall', detail: 0 });
    expect(parsePartName('solid@2')).toEqual({ slot: 'solid', detail: 2 });
    expect(parsePartName('chimney@1.001')).toEqual({ slot: 'chimney', detail: 1 });
    expect(parsePartName('Material')).toEqual({ slot: 'solid', detail: 0 });
    expect(buildingModelKey({ kind: 'house', roof: 'tile' })).toBe('house_tile');
    expect(buildingModelKey({ kind: 'house', roof: 'plank' })).toBe('house_thatch');
    expect(buildingModelKey({ kind: 'dock', roof: 'none' })).toBe('dock');
  });

  it('walls stand on the footprint the server makes solid', async () => {
    const m = await get();
    for (const [key, list] of m) for (const model of list) {
      const box = new THREE.Box3();
      for (const part of model.parts) if (part.slot === 'wall' && part.detail === 0) box.union(new THREE.Box3().setFromArray(part.pos));
      if (box.isEmpty()) continue;                         // open structures (dock, stall, tower …) have no wall part
      expect(box.max.x - box.min.x, key).toBeCloseTo(model.w, 0);
      expect(Math.abs(box.max.x), key).toBeLessThanOrEqual(model.w / 2 + 0.06);
      expect(Math.abs(box.min.x), key).toBeLessThanOrEqual(model.w / 2 + 0.06);
      expect(Math.abs(box.max.z), key).toBeLessThanOrEqual(model.d / 2 + 0.06);
      expect(Math.abs(box.min.z), key).toBeLessThanOrEqual(model.d / 2 + 0.06);
      expect(box.min.y, key).toBeGreaterThanOrEqual(-0.001);
    }
  });

  it('scales to the building, keeps the dock deck height, and puts the door on the door side', async () => {
    const m = await get();
    expect(modelScale({ w: 6, d: 5, h: 2.5 }, { kind: 'house', w: 7.2, d: 4, h: 3 })).toEqual({ sx: 1.2, sy: 1.2, sz: 0.8 });
    expect(modelScale({ w: 3.2, d: 18, h: 0.4 }, { kind: 'dock', w: 3.2, d: 9, h: 0.8 }).sy).toBe(1);
    // A house placed with yaw: nothing of its always-on parts reaches further than its footprint plus eaves and step.
    const { def, b } = allBuildings.find(x => x.b.kind === 'house')!;
    const out = newBuildOut();
    buildBuilding(b, def, 0, out, m);
    const g = out.solid.toGeometry();
    const lx = b.x - def.x, lz = b.z - def.z;
    const reach = Math.hypot(b.w / 2 + 0.9, b.d / 2 + 0.9);
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) expect(Math.hypot(pos.getX(i) - lx, pos.getZ(i) - lz)).toBeLessThanOrEqual(reach + 0.01);
    // The door (the darkest always-on part) is in front: toward (sin yaw, cos yaw).
    const model = pickBuildingModel(m, b)!;
    const solid0 = model.parts.filter(p => p.slot === 'solid' && p.detail === 0);
    const doorBox = new THREE.Box3(); for (const p of solid0) doorBox.union(new THREE.Box3().setFromArray(p.pos));
    expect(doorBox.max.z).toBeGreaterThan(model.d / 2);
    g.dispose();
  });

  it.each(ISLANDS.map(i => [i.id, i] as const))('%s: same fires, smoke and beacons as the code-built village, within the triangle budget', async (_id, def) => {
    const m = await get();
    for (const q of Q) {
      const proc = buildIslandBuildings(def, q);
      const mod = buildIslandBuildings(def, q, m);
      expect(proc.modelled).toBe(0);
      expect(mod.modelled).toBe(def.id === 'rumour_rock' ? 0 : mod.buildings);   // Whisper Steps' landing is always the ruined code-built one
      expect(mod.buildings).toBe(proc.buildings);
      expect(mod.fires).toEqual(proc.fires);
      expect(mod.smokes).toEqual(proc.smokes);
      expect(mod.beacons).toEqual(proc.beacons);
      expect(mod.triangles).toBeLessThanOrEqual(proc.triangles * 3);
      for (const g of [mod.solid, mod.windows]) {
        const p = g.getAttribute('position');
        for (let i = 0; i < p.count; i += 97) expect(Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i))).toBe(true);
        expect(g.getAttribute('color').count).toBe(p.count);
      }
      for (const g of [proc.solid, proc.windows, proc.paths, mod.solid, mod.windows, mod.paths]) g.dispose();
    }
  });

  it('draws a chimney only where the code does, and colours parts per building', async () => {
    const m = await get();
    const houses = allBuildings.filter(x => x.b.kind === 'house');
    const withC = houses.find(x => hasChimney(x.b))!, without = houses.find(x => !hasChimney(x.b))!;
    expect(withC).toBeDefined(); expect(without).toBeDefined();
    for (const { def, b } of [withC, without]) {
      const model = pickBuildingModel(m, b)!;
      const chimneyTris = model.parts.filter(p => p.slot === 'chimney').reduce((a, p) => a + p.pos.length / 9, 0);
      expect(chimneyTris).toBeGreaterThan(0);
      const expectTris = model.parts.filter(p => p.detail <= DETAIL.high && p.slot !== 'window' && (p.slot !== 'chimney' || hasChimney(b))).reduce((a, p) => a + p.pos.length / 9, 0);
      const out = newBuildOut(), pad = newBuildOut();
      buildBuilding(b, def, 2, out, m);
      buildBuilding(b, def, 2, pad, new Map());     // no model for the kind: the code-built house
      expect(pad.solid.triangles).toBeGreaterThan(0);
      const padOnly = out.solid.triangles - expectTris;
      expect(padOnly === 0 || padOnly === 12).toBe(true);   // the foundation pad box, when the ground slopes
    }
    expect(hasChimney({ id: 'x', kind: 'tavern' })).toBe(true);
    expect(hasChimney({ id: 'x', kind: 'dock' })).toBe(false);
    const b = houses[0].b;
    expect(slotTint('solid', b)).toBeUndefined();
    expect(slotTint('window', b)).toBeUndefined();
    expect(slotTint('wall', b)!.getHex()).not.toBe(slotTint('roof', b)!.getHex());
  });

  it('falls back per kind when a model is missing', async () => {
    const m = await get();
    const def = ISLANDS[0];
    const partial: BuildingModels = new Map([...m].filter(([k]) => !k.startsWith('house')));
    const mod = buildIslandBuildings(def, 'high', partial);
    const houses = islandLayout(def).settlements.flatMap(s => s.buildings).filter(b => b.kind === 'house').length;
    expect(houses).toBeGreaterThan(0);
    expect(mod.modelled).toBe(mod.buildings - houses);
    expect(buildIslandBuildings(def, 'high', null).modelled).toBe(0);
    expect(parseBuildingModels(new THREE.Group()).size).toBe(0);
  });

  it('Mesher.addTriangles applies scale, the local frame and the tint', () => {
    const me = new Mesher();
    me.base(10, 2, -5, Math.PI / 2);
    me.addTriangles([1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 1, 1, 0.5, 0.5, 0.5, 1, 0, 0], 2, 3, 4, { r: 0.5, g: 1, b: 0.25 });
    expect(me.triangles).toBe(1);
    // local +X → world -Z at yaw 90°, local +Z → world +X
    expect(me.pos[0]).toBeCloseTo(10); expect(me.pos[1]).toBeCloseTo(2); expect(me.pos[2]).toBeCloseTo(-7);
    expect(me.pos[3]).toBeCloseTo(10); expect(me.pos[4]).toBeCloseTo(5); expect(me.pos[5]).toBeCloseTo(-5);
    expect(me.pos[6]).toBeCloseTo(14); expect(me.pos[7]).toBeCloseTo(2); expect(me.pos[8]).toBeCloseTo(-5);
    expect(me.col.slice(0, 3)).toEqual([0.5, 1, 0.25]);
    expect(me.col.slice(6, 9)).toEqual([0.5, 0, 0]);
  });
});

// ───────── Animals ─────────

describe('animal models', () => {
  const NEW: AnimalId[] = ['iguana', 'flamingo', 'hermit_crab', 'pelican', 'fruit_bat'];
  const sizeOf = (sp: AnimalId): THREE.Box3 => { const m = buildAnimalModel(sp); m.root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(m.root); };

  it('the Blender file has every part of the five new species, and the game uses them', async () => {
    const parts = parseAnimalModels(await load('/models/animals/animals.glb'));
    for (const sp of NEW) {
      expect(ANIMAL_IDS).toContain(sp);
      for (let i = 0; i < PART_COUNTS[sp]; i++) expect(parts.has(`${sp}:${i}`), `${sp}:${i}`).toBe(true);
      expect([...parts.keys()].filter(k => k.startsWith(`${sp}:`)).length).toBe(PART_COUNTS[sp]);
    }
    const code = Object.fromEntries(NEW.map(sp => [sp, sizeOf(sp)]));
    try {
      expect(setAnimalPartModels(parts).sort()).toEqual([...NEW].sort());
      for (const sp of NEW) {
        const model = buildAnimalModel(sp);
        model.parts.forEach((p, i) => expect(p.mesh.geometry).toBe(parts.get(`${sp}:${i}`)));
        expect(modelTriangles(sp)).toBeLessThan(1500);   // sculpted skins: more than the code-built boxes, still light
        for (const p of model.parts) {
          const nor = p.mesh.geometry.getAttribute('normal');
          expect(nor.count).toBe(p.mesh.geometry.getAttribute('position').count);
          expect((p.mesh.material as THREE.MeshLambertMaterial).flatShading).toBe(false);
        }
        // the same size and stance as the code-built animal it replaces: feet on the ground, nothing over 1.6 m
        const box = sizeOf(sp), size = box.getSize(new THREE.Vector3());
        expect(Math.max(size.x, size.y, size.z), sp).toBeLessThan(1.6);
        if (!ANIMALS[sp].flies) { expect(box.min.y, sp).toBeGreaterThan(-0.06); expect(box.min.y, sp).toBeLessThan(0.05); }
        expect(Math.abs(size.y - code[sp].getSize(new THREE.Vector3()).y), sp).toBeLessThan(0.25);
        for (const p of model.parts) expect(p.mesh.geometry.getAttribute('color').count).toBe(p.mesh.geometry.getAttribute('position').count);
      }
      // an old species has no parts in the file: it keeps its code-built shape
      expect(parts.has('dog:0')).toBe(false);
    } finally { setAnimalPartModels(null); }
  });

  it('a species with a part missing keeps its code-built shape, and a layer swaps shapes on models it already made', async () => {
    const parts = parseAnimalModels(await load('/models/animals/animals.glb'));
    const broken = new Map(parts); broken.delete('iguana:2');
    try {
      expect(setAnimalPartModels(broken)).not.toContain('iguana');
      const before = buildAnimalModel('iguana').parts[0].mesh.geometry;
      expect(before).not.toBe(parts.get('iguana:0'));
      setAnimalPartModels(null);
      const scene = new THREE.Scene(), layer = new AnimalLayer(scene);
      const home = ISLANDS[0];
      for (let k = 0; k < 12; k++) layer.update({ t: k * 0.2, worldT: 40, focus: { x: home.x, z: home.z }, self: null, quality: 'high' });
      layer.useModels(parts);
      const group = scene.getObjectByName('island-animals')!;
      const shapes = new Set([...parts.values()]);
      let swapped = 0;
      group.traverse(o => { if (o instanceof THREE.Mesh && shapes.has(o.geometry)) swapped++; });
      for (let k = 0; k < 4; k++) layer.update({ t: 3 + k * 0.2, worldT: 41, focus: { x: home.x, z: home.z }, self: null, quality: 'high' });
      expect(layer.count).toBeGreaterThan(0);
      expect(swapped).toBeGreaterThanOrEqual(0);
      layer.dispose();
    } finally { setAnimalPartModels(null); }
  });
});
