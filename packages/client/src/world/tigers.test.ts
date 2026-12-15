// The client's tsconfig carries no Node types; these tests only read files from the repo.
// @ts-ignore
import { readFileSync, existsSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, HAUNTED_ISLAND } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { buildIslandExtras } from './island-extras';
import { FUR, LOAD_RANGE, TIGER_CLIP_NAMES, TIGER_LOD, TIGER_MODEL, plannedTigers, tigerCount, type TigerClip } from './tiger-plan';
import { TigerRig, buildTigerView, loadFurAsset, loadTigerAsset, resetTigerAsset, type FurAsset, type TigerAsset } from './tigers';

const ANIMALS = new URL('../../public/models/animals/', import.meta.url);
const GLB = new URL('siberian_tiger.glb', ANIMALS), FUR_GLB = new URL('siberian_tiger_fur.glb', ANIMALS), OLD_GLB = new URL('tiger.glb', ANIMALS);
const CREDITS = new URL('../../../../CREDITS.md', import.meta.url);

function glbJson(url: URL): any {
  const b = readFileSync(url) as { toString(enc: string, a: number, b: number): string; readUInt32LE(o: number): number };
  expect(b.toString('latin1', 0, 4)).toBe('glTF');
  const len = b.readUInt32LE(12);
  expect(b.toString('latin1', 16, 20)).toBe('JSON');
  return JSON.parse(b.toString('utf8', 20, 20 + len));
}

/** A stand-in for the parsed model: a skinned body, a tongue and the five clips, enough to exercise the layer without WebGL. */
function fakeAsset(): TigerAsset {
  const scene = new THREE.Group();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.getAttribute('position').count;
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const body = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ color: '#c08a2a' }));
  body.name = 'tiger';
  const bone = new THREE.Bone(); body.add(bone); body.bind(new THREE.Skeleton([bone]));
  const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshStandardMaterial()); tongue.name = 'tiger_tongue';
  scene.add(body, tongue);
  const clips = {} as Record<TigerClip, THREE.AnimationClip>;
  for (const k of Object.keys(TIGER_CLIP_NAMES) as TigerClip[]) clips[k] = new THREE.AnimationClip(TIGER_CLIP_NAMES[k], TIGER_MODEL.CLIP_SECONDS[k], []);
  return { scene, clips };
}
function fakeFur(): FurAsset { return { geometry: new THREE.BoxGeometry(1, 1, 1), material: new THREE.MeshStandardMaterial({ alphaTest: 0.4 }) }; }
const ctx = (x: number, z: number, dt = 1 / 30, camDist = 5, t = 0) => ({ t, dt, focus: new THREE.Vector3(x, 0, z), cam: new THREE.Vector3(x + camDist, 5, z), daylight: 1, rain: 0, wind: 0, close: true });

afterEach(() => { resetTigerAsset(); vi.restoreAllMocks(); });

describe('the tiger model files', () => {
  it('the base file is in public/models/animals with the five clips, one skin and no fur cards', () => {
    expect(existsSync(GLB)).toBe(true);
    const j = glbJson(GLB);
    expect(j.animations.map((a: any) => a.name)).toEqual(['01_Idle', '02_Walk', '03_Trot', '04_Gallop', '05_Roar']);
    expect(Object.values(TIGER_CLIP_NAMES)).toEqual(j.animations.map((a: any) => a.name));
    expect(j.skins).toHaveLength(1);
    expect(j.meshes.map((m: any) => m.name).sort()).toEqual(['tiger', 'tiger_eye_L', 'tiger_eye_R', 'tiger_tongue', 'tiger_whiskers']);
    expect(j.materials.some((m: any) => m.name === 'Tiger_Fur')).toBe(false);
    expect(j.extensionsUsed).toContain('KHR_materials_clearcoat');
    // The clip lengths baked into tiger-plan match the file.
    for (const a of j.animations) {
      const k = (Object.keys(TIGER_CLIP_NAMES) as TigerClip[]).find(c => TIGER_CLIP_NAMES[c] === a.name)!;
      expect(j.accessors[a.samplers[0].input].max[0], a.name).toBeCloseTo(TIGER_MODEL.CLIP_SECONDS[k], 2);
    }
  });
  it('the fur file holds only the fur cards, thinned, with the same skeleton and no animation', () => {
    expect(existsSync(FUR_GLB)).toBe(true);
    const j = glbJson(FUR_GLB), base = glbJson(GLB);
    expect(j.meshes.map((m: any) => m.name)).toEqual(['tiger_fur_cards']);
    expect(j.animations ?? []).toHaveLength(0);
    expect(j.skins[0].joints).toEqual(base.skins[0].joints);
    const tris = j.accessors[j.meshes[0].primitives[0].indices].count / 3;
    expect(tris).toBeGreaterThan(30000); expect(tris).toBeLessThan(120000);   // the original has 298,980
  });
  it('both are small enough for the web (base under 5 MB, fur under 8 MB)', () => {
    expect(statSync(GLB).size).toBeLessThan(5 * 1024 * 1024);
    expect(statSync(FUR_GLB).size).toBeLessThan(8 * 1024 * 1024);
  });
  it('the old Running Tiger copy is gone from the runtime path', () => {
    expect(existsSync(OLD_GLB)).toBe(false);
  });
  it('is credited honestly: the Siberian tiger with author and license unconfirmed, and no Running Tiger entry', () => {
    const c = readFileSync(CREDITS, 'utf8') as string;
    expect(c).toContain('Siberian Tiger (rigged, animated, fur)');
    expect(c).toContain('author and license NOT confirmed');
    expect(c).toContain('to be filled in by the project owner before release');
    expect(c).not.toContain('Running Tiger');
    expect(c).not.toContain('francescolima74');
  });
});

describe('registration', () => {
  it('no island gets the decorative tiger layer any more: tigers are server enemies now (shared tiger-spawns.ts, drawn by TigerFigure)', () => {
    for (const d of ISLANDS) {
      const ex = buildIslandExtras(d, 'low');
      const t = ex.find(e => e.name === 'tigers');
      expect(t, d.id).toBeUndefined();
      for (const e of ex) e.dispose();
    }
  });
});

describe('loading', () => {
  it('a failing loader logs once, resolves null and never throws (base and fur)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = () => Promise.reject(new Error('boom'));
    expect(await loadTigerAsset(bad)).toBeNull();
    expect(await loadTigerAsset(bad)).toBeNull();
    expect(await loadFurAsset(bad)).toBeNull();
    expect(await loadFurAsset(bad)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
  it('a failed load leaves the island without tigers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = ISLANDS.find(i => i.id === 'lone_palm')!;
    const v = buildTigerView(d, 'high', Promise.reject(new Error('x')).catch(() => null))!;
    await v.ready;
    expect(v.roamers).toHaveLength(0);
    v.update!(ctx(d.x, d.z)); v.dispose();
  });
  it('nothing loads until the camera comes within range of the island; Node (no fetch) then quietly yields no tigers', async () => {
    const d = ISLANDS.find(i => i.id === 'lone_palm')!;
    const v = buildTigerView(d, 'high')!;
    expect(v.loading).toBe(false);
    v.update!(ctx(d.x + d.radius + LOAD_RANGE + 50, d.z));
    expect(v.loading).toBe(false);
    v.update!(ctx(d.x + d.radius + LOAD_RANGE - 50, d.z));
    expect(v.loading).toBe(true);
    await v.ready;
    expect(v.roamers).toHaveLength(0);
    v.dispose();
  });
  it('a null asset spawns nothing', async () => {
    const d = ISLANDS.find(i => i.id === 'lone_palm')!;
    const v = buildTigerView(d, 'high', Promise.resolve(null))!;
    await v.ready;
    expect(v.roamers).toHaveLength(0);
    v.dispose(); v.dispose();
  });
});

describe('the rig', () => {
  it('plays the clip for the speed: idle, walk, trot, gallop, and the roar once with the tongue only while roaring', () => {
    const rig = new TigerRig(fakeAsset(), 1, false);
    expect(rig.clip).toBe('idle'); expect(rig.tongueVisible).toBe(false);
    rig.setMotion(1.1); rig.animate(0.1); expect(rig.clip).toBe('walk');
    rig.setMotion(3); rig.animate(0.1); expect(rig.clip).toBe('trot');
    rig.setMotion(6.5); rig.animate(0.1); expect(rig.clip).toBe('gallop');
    rig.setMotion(0); rig.animate(0.1); expect(rig.clip).toBe('idle');
    expect(rig.tongueVisible).toBe(false);
    rig.setMotion(0, true); rig.animate(0.1); expect(rig.clip).toBe('roar'); expect(rig.tongueVisible).toBe(true);
    rig.setMotion(0, false); rig.animate(1); expect(rig.clip).toBe('idle'); expect(rig.tongueVisible).toBe(false);
    rig.dispose();
  });
  it('cross-fades over 0.25 s and keeps the time scale at speed over natural speed', () => {
    const rig = new TigerRig(fakeAsset(), 1, false) as any;
    rig.setMotion(TIGER_MODEL.NATURAL_SPEED.trot * 1.2);
    expect(rig.clip).toBe('trot');
    expect(rig.actions.trot.timeScale).toBeCloseTo(1.2, 6);
    rig.animate(0.1);
    expect(rig.actions.idle.getEffectiveWeight()).toBeGreaterThan(0);   // still fading out
    expect(rig.actions.trot.getEffectiveWeight()).toBeGreaterThan(0);
    rig.animate(0.3);
    expect(rig.actions.idle.getEffectiveWeight()).toBeCloseTo(0, 5);
    expect(rig.actions.trot.getEffectiveWeight()).toBeCloseTo(1, 5);
    rig.dispose();
  });
  it('cleans up its own materials only; the shared geometry, materials and fur stay with the assets', () => {
    const asset = fakeAsset(), fur = fakeFur();
    const shared = ((asset.scene.children[0] as THREE.Mesh).material as THREE.Material);
    const sharedTongue = ((asset.scene.children[1] as THREE.Mesh).material as THREE.Material);
    const disposeShared = vi.spyOn(shared, 'dispose'), disposeTongue = vi.spyOn(sharedTongue, 'dispose');
    const disposeFurGeo = vi.spyOn(fur.geometry, 'dispose'), disposeFurMat = vi.spyOn(fur.material, 'dispose');
    const rig = new TigerRig(asset, 1, false);
    rig.attachFur(fur);
    expect(rig.furAttached).toBe(true);
    rig.dispose(); rig.dispose();
    expect(disposeShared).not.toHaveBeenCalled(); expect(disposeTongue).not.toHaveBeenCalled();
    expect(disposeFurGeo).not.toHaveBeenCalled(); expect(disposeFurMat).not.toHaveBeenCalled();
  });
});

describe('the layer', () => {
  it.each(['low', 'medium', 'high'] as Quality[])('%s: spawns the planned count, keeps them on the ground, hides far ones, disposes cleanly', async (q) => {
    const asset = fakeAsset();
    for (const d of ISLANDS.filter(i => i.id !== HAUNTED_ISLAND)) {
      const v = buildTigerView(d, q, Promise.resolve(asset), Promise.resolve(fakeFur()))!;
      await v.ready;
      expect(v.roamers.length, d.id).toBeLessThanOrEqual(tigerCount(d, q));
      expect(v.roamers.length, d.id).toBeGreaterThanOrEqual(Math.min(2, tigerCount(d, q)));
      expect(v.roamers.length).toBeLessThanOrEqual(plannedTigers(d));
      for (let k = 0; k < 60; k++) v.update!(ctx(d.x, d.z));
      for (const r of v.roamers) {
        expect(r.rig.root.visible).toBe(true);
        expect(Number.isFinite(r.rig.root.position.y)).toBe(true);
        expect(r.rig.root.position.y).toBeGreaterThan(0.4);
        expect(r.rig.root.parent).toBe(v.group);
      }
      // A camera far away hides them and freezes their brains.
      const before = v.roamers.map(r => [r.brain.x, r.brain.z]);
      v.update!(ctx(d.x + TIGER_LOD[q].hide * 5, d.z));
      v.roamers.forEach((r, i) => { expect(r.rig.root.visible).toBe(false); expect([r.brain.x, r.brain.z]).toEqual(before[i]); });
      v.dispose();
      expect(v.group.parent).toBeNull();
      expect(v.roamers).toHaveLength(0);
    }
  });
  it('low shows at most 2 tigers per island', async () => {
    const d = ISLANDS.find(i => i.id === 'saltborn_cay')!;
    const v = buildTigerView(d, 'low', Promise.resolve(fakeAsset()))!;
    await v.ready;
    expect(v.roamers.length).toBeLessThanOrEqual(2);
    v.dispose();
  });
  it('fur cards only on high quality and only on tigers within 25 m of the camera', async () => {
    const d = ISLANDS.find(i => i.id === 'saltborn_cay')!;
    for (const q of ['low', 'medium', 'high'] as Quality[]) {
      const v = buildTigerView(d, q, Promise.resolve(fakeAsset()), Promise.resolve(fakeFur()))!;
      await v.ready;
      expect(v.roamers.length).toBeGreaterThan(0);
      for (const r of v.roamers) expect(r.rig.furAttached, q).toBe(q === 'high');
      // Camera on top of the first tiger: it has fur; the others are as far as they are.
      const first = v.roamers[0]!;
      const near = (): void => { const c = ctx(first.brain.x, first.brain.z, 1 / 30, 3); c.cam.set(first.brain.x + 3, 3, first.brain.z); v.update!(c); };
      near();
      for (const r of v.roamers) {
        const dist = Math.hypot(first.brain.x + 3 - r.brain.x, first.brain.z - r.brain.z);
        if (q !== 'high') expect(r.rig.furVisible, q).toBe(false);
        else if (dist <= FUR.showWithin - 1) expect(r.rig.furVisible).toBe(true);
        else if (dist > FUR.hideBeyond + 1) expect(r.rig.furVisible).toBe(false);
      }
      expect(first.rig.furVisible).toBe(q === 'high');
      // Pull the camera back 60 m: no fur anywhere.
      const far = ctx(first.brain.x, first.brain.z); far.cam.set(first.brain.x + 60, 5, first.brain.z);
      v.update!(far);
      for (const r of v.roamers) expect(r.rig.furVisible).toBe(false);
      v.dispose();
    }
  });
  it('a failed fur load leaves the tigers without fur', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = ISLANDS.find(i => i.id === 'saltborn_cay')!;
    const v = buildTigerView(d, 'high', Promise.resolve(fakeAsset()), loadFurAsset(() => Promise.reject(new Error('no fur'))))!;
    await v.ready;
    expect(v.roamers.length).toBeGreaterThan(0);
    for (const r of v.roamers) expect(r.rig.furAttached).toBe(false);
    v.dispose();
  });
  it('the hooks drive behaviour: engage -> chase, health -> flee, setPrey / debug, and "all" covers every tiger', async () => {
    const d = ISLANDS.find(i => i.id === 'saltborn_cay')!;
    const v = buildTigerView(d, 'low', Promise.resolve(fakeAsset()))!;
    await v.ready;
    const t0 = v.roamers[0]!;
    // No prey, no enemy: nobody runs.
    v.setPrey('all', () => []);
    for (let k = 0; k < 600; k++) v.update!(ctx(d.x, d.z, 1 / 30, 5, k / 30));
    for (const r of v.roamers) expect(['roam', 'rest']).toContain(r.brain.state);
    // Engage tiger 0 with an enemy 10 m away: a chase begins.
    v.engage(0, () => ({ x: t0.brain.x + 8, z: t0.brain.z + 6 }));
    v.update!(ctx(d.x, d.z));
    expect(t0.brain.state).toBe('chase');
    // Wounded: it flees instead.
    v.setHealth(0, 0.2);
    v.update!(ctx(d.x, d.z));
    expect(t0.brain.state).toBe('flee');
    expect(t0.brain.health).toBeCloseTo(0.2, 6);
    expect(v.roamers.length > 1 ? v.roamers[1]!.brain.health : 1).toBe(1);
    // debug / disengage.
    v.engage('all', null);
    expect(v.debug(0, 'flee')).toBe(false);
    expect(v.debug(0, 'roar')).toBe(true);
    expect(t0.brain.state).toBe('roar');
    v.setHealth('all', 2); expect(t0.brain.health).toBe(1);
    v.setPrey(0, null);   // back to the island's own fauna
    expect(t0.brain.prey).not.toBeNull();
    v.dispose();
  });
});
