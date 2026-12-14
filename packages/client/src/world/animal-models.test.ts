import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ANIMAL_IDS, ANIMALS, ISLANDS, animalAt, groundY, islandHomes } from '@ahoy/shared';
import { AnimalLayer, WORLD_ANIMALS, animateModel, buildAnimalModel, disposeAnimalModel, setModelLod, tintModel } from './animals';
import { body, coat, loft, make, MeshBuilder, resample, rgb, st, noise3 } from './animal-models';
import { createSkinMaterial, disposeSkinTextures, furPixels, featherPixels, shellPixels, skinTexture, tintFor } from './animal-skins';
import { speciesSpec } from './animal-species';
import { snakePath, snakeRadius } from './animal-figure';

const volume = (g: THREE.BufferGeometry): number => {
  const p = g.getAttribute('position'); let v = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) { a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2); v += a.dot(b.cross(c)) / 6; }
  return v;
};

describe('lofting', () => {
  it('makes a closed outward-facing shape with the expected size', () => {
    const g = make(mb => body(mb, [st(0, 0, -0.5, 0.05, 0.05), st(0, 0, 0, 0.2, 0.3), st(0, 0, 0.5, 0.05, 0.05)], { lod: 0 }, () => [1, 1, 1], { rings: 12, sides: 12 }));
    expect(volume(g)).toBeGreaterThan(0.02);   // positive signed volume: faces point outward
    const box = g.boundingBox!;
    expect(box.max.y).toBeCloseTo(0.3, 1); expect(box.max.x).toBeCloseTo(0.2, 1); expect(box.max.z).toBeLessThan(0.55);
    const n = g.getAttribute('normal');
    const c = new THREE.Vector3(), p = new THREE.Vector3(), nn = new THREE.Vector3();
    let out = 0;
    for (let i = 0; i < n.count; i += 7) { p.fromBufferAttribute(g.getAttribute('position'), i); nn.fromBufferAttribute(n, i); c.set(0, 0, p.z); if (nn.dot(p.sub(c)) > 0) out++; }
    expect(out / Math.ceil(n.count / 7)).toBeGreaterThan(0.9);
  });
  it('resamples smoothly and never gives a non-positive radius', () => {
    const r = resample([st(0, 0, 0, 0.1, 0.1), st(0, 0, 1, 0.001, 0.001), st(0, 0, 2, 0.3, 0.3)], 20);
    expect(r).toHaveLength(20);
    for (const s of r) { expect(s.rx).toBeGreaterThan(0); expect(s.ry).toBeGreaterThan(0); expect(Number.isFinite(s.p[2])).toBe(true); }
  });
  it('colours with a darker back and lighter belly (countershading)', () => {
    const sh = coat(rgb('#808080'), { belly: [1, 1, 1], back: [0, 0, 0] });
    const top = sh({ s: 0.5, ang: 0, p: [0, 1, 0], out: [0, 1, 0] }), bottom = sh({ s: 0.5, ang: Math.PI, p: [0, -1, 0], out: [0, -1, 0] });
    expect(bottom[0]).toBeGreaterThan(top[0]);
  });
  it('is deterministic', () => {
    expect(noise3(1.3, 2.1, 3.7)).toBe(noise3(1.3, 2.1, 3.7));
    const a = make(mb => loft(mb, resample([st(0, 0, 0, 0.1, 0.1), st(0, 1, 1, 0.1, 0.1)], 5), { sides: 6, color: () => [1, 0, 0] }));
    const b = make(mb => loft(mb, resample([st(0, 0, 0, 0.1, 0.1), st(0, 1, 1, 0.1, 0.1)], 5), { sides: 6, color: () => [1, 0, 0] }));
    expect(Array.from(a.getAttribute('position').array)).toEqual(Array.from(b.getAttribute('position').array));
    void MeshBuilder;
  });
});

describe('species geometry', () => {
  it('every part of every species is finite, indexed by a valid joint, and bodies face outward', () => {
    for (const sp of ANIMAL_IDS) {
      const spec = speciesSpec(sp);
      spec.parts.forEach((p, i) => {
        if (p.attach) { expect(p.attach.to, `${sp}:${i}`).toBeLessThan(i); expect(p.attach.offset.every(Number.isFinite)).toBe(true); }
        for (const lod of [0, 1] as const) {
          const g = p.build({ lod });
          const pos = g.getAttribute('position'), col = g.getAttribute('color'), nor = g.getAttribute('normal');
          expect(pos.count, `${sp}:${i}`).toBeGreaterThan(0);
          expect(pos.count % 3).toBe(0);
          expect(col.count).toBe(pos.count); expect(nor.count).toBe(pos.count);
          expect(Array.from(pos.array).every(Number.isFinite) && Array.from(nor.array).every(Number.isFinite), `${sp}:${i} finite`).toBe(true);
          if (p.anim === 'body' && lod === 0) expect(volume(g), `${sp} body`).toBeGreaterThan(0);
          g.dispose();
        }
      });
    }
  });
  it('the far level of detail is lighter than the near one', () => {
    for (const sp of ANIMAL_IDS) {
      const m = buildAnimalModel(sp);
      const count = () => m.parts.reduce((n, p) => n + p.mesh.geometry.getAttribute('position').count, 0);
      const near = count();
      setModelLod(m, 1);
      expect(count(), sp).toBeLessThan(near);
      setModelLod(m, 0);
      disposeAnimalModel(m);
    }
  });
  it('gives the families their anatomy: legs with knees, eyes, wings with hands, claws with pincers, 8 crab legs', () => {
    const n = (sp: Parameters<typeof speciesSpec>[0], a: string) => speciesSpec(sp).parts.filter(p => p.anim === a).length;
    for (const sp of ['dog', 'pig', 'goat', 'boar'] as const) { expect(n(sp, 'leg')).toBe(4); expect(n(sp, 'shin')).toBe(4); expect(n(sp, 'ear')).toBe(2); expect(n(sp, 'eyes')).toBe(1); }
    for (const sp of ['seagull', 'pelican', 'parrot', 'flamingo', 'chicken', 'fruit_bat'] as const) { expect(n(sp, 'wing')).toBe(2); expect(n(sp, 'tip')).toBeGreaterThanOrEqual(2); }
    expect(n('crab', 'leg')).toBe(8); expect(n('crab', 'shin')).toBe(8); expect(n('crab', 'claw')).toBe(2);
    expect(n('iguana', 'leg')).toBe(4);
  });
  it('feet stand on the ground when at rest (legs reach y = 0)', () => {
    for (const sp of ['dog', 'pig', 'goat', 'boar', 'chicken', 'flamingo', 'tortoise', 'iguana', 'monkey', 'crab'] as const) {
      const m = buildAnimalModel(sp); const box = new THREE.Box3();
      for (const { mesh } of m.parts) { mesh.geometry.computeBoundingBox(); box.union(mesh.geometry.boundingBox!.clone().translate(mesh.position)); }
      expect(Math.abs(box.min.y), sp).toBeLessThan(0.03);
      disposeAnimalModel(m);
    }
  });
});

describe('animation never breaks the model', () => {
  it('stays finite in every species and state, and keeps limbs inside a sensible reach', () => {
    for (const sp of ANIMAL_IDS) {
      const m = buildAnimalModel(sp);
      for (const state of ['idle', 'walk', 'fly'] as const) for (const t of [0, 0.37, 5.1, 91]) for (const near of [0, 0.5, 1]) for (const rest of [0, 1]) {
        animateModel(m, { t, state, seed: 0.37, near, look: 1.2, rest, hunch: 0.3, stride: t * 0.7, move: state === 'walk' ? 1 : 0, tiltPitch: 0.2, tiltRoll: -0.2 });
        for (const { mesh } of m.parts) {
          const p = mesh.position, q = mesh.quaternion;
          expect(Number.isFinite(p.x + p.y + p.z + q.x + q.y + q.z + q.w), `${sp} ${state}`).toBe(true);
          // The big game and the tall folk (WORLD_ANIMALS stand-ins) have joints further from the origin than the small animals.
          expect(Math.hypot(p.x, p.y, p.z), sp).toBeLessThan(sp in WORLD_ANIMALS ? 4.5 : 2.5);
        }
      }
      disposeAnimalModel(m);
    }
  });
  it('legs keep the right phase relationships while walking: diagonal pairs match in a trot', () => {
    const m = buildAnimalModel('dog');
    animateModel(m, { t: 0, state: 'walk', seed: 0.2, near: 0, look: 0, stride: 0.23, move: 1 });
    const leg = (tag: string, side: number) => m.parts.find(p => p.spec.anim === 'leg' && p.spec.tag === tag && p.spec.side === side)!.mesh.rotation.x;
    expect(leg('fore', -1)).toBeCloseTo(leg('hind', 1), 6);
    expect(leg('fore', 1)).toBeCloseTo(leg('hind', -1), 6);
    expect(leg('fore', -1)).not.toBeCloseTo(leg('fore', 1), 2);
    // Advancing the stride moves the legs.
    const before = leg('fore', -1);
    animateModel(m, { t: 0, state: 'walk', seed: 0.2, near: 0, look: 0, stride: 0.31, move: 1 });
    expect(leg('fore', -1)).not.toBeCloseTo(before, 3);
    disposeAnimalModel(m);
  });
  it('knees bend only while the foot is in the air, and the lower leg follows the upper', () => {
    const m = buildAnimalModel('goat');
    const shin = m.parts.find(p => p.spec.anim === 'shin')!, up = m.parts[shin.spec.attach!.to];
    let bent = 0, straight = 0;
    for (let i = 0; i < 40; i++) {
      animateModel(m, { t: 0, state: 'walk', seed: 0, near: 0, look: 0, stride: i / 40, move: 1 });
      const d = shin.mesh.position.distanceTo(up.mesh.position);
      expect(d).toBeCloseTo(Math.hypot(...shin.spec.attach!.offset), 5);
      if (shin.mesh.rotation.x > 0.3) bent++; else straight++;
    }
    expect(bent).toBeGreaterThan(3); expect(straight).toBeGreaterThan(10);
    disposeAnimalModel(m);
  });
  it('folds wings on the ground and spreads them in flight; a bat roosts upside down', () => {
    const g = buildAnimalModel('seagull');
    animateModel(g, { t: 1, state: 'idle', seed: 0.2, near: 0, look: 0 });
    const w = g.parts.find(p => p.spec.anim === 'wing')!;
    expect(Math.abs(w.mesh.rotation.y)).toBeGreaterThan(1.2);   // swept back along the body
    animateModel(g, { t: 1, state: 'fly', seed: 0.2, near: 0, look: 0 });
    expect(Math.abs(w.mesh.rotation.y)).toBeLessThan(0.3);
    const b = buildAnimalModel('fruit_bat');
    animateModel(b, { t: 1, state: 'idle', seed: 0.2, near: 0, look: 0, rest: 1 });
    expect(b.rig.rotation.x).toBeCloseTo(Math.PI);
    animateModel(b, { t: 1, state: 'fly', seed: 0.2, near: 0, look: 0, rest: 0 });
    expect(b.rig.rotation.x).toBe(0);
  });
  it('tints every individual differently, deterministically', () => {
    const a = buildAnimalModel('dog'), b = buildAnimalModel('dog');
    tintModel(a, 0.1); tintModel(b, 0.8);
    const col = (m: typeof a) => [...m.mats.values()][0].color.toArray().join(',');
    expect(col(a)).not.toBe(col(b));
    tintModel(b, 0.1);
    expect(col(a)).toBe(col(b));
    expect(tintFor(0.4)).toEqual(tintFor(0.4));
    for (const k of tintFor(0.9)) expect(Math.abs(k - 1)).toBeLessThan(0.25);
  });
});

describe('skins (Node safe)', () => {
  it('pixel generators are deterministic and sized', () => {
    for (const fn of [furPixels, featherPixels, shellPixels]) {
      const a = fn(32), b = fn(32);
      expect(a.length).toBe(32 * 32 * 4);
      expect(Array.from(a)).toEqual(Array.from(b));
      let lo = 255, hi = 0; for (let i = 0; i < a.length; i += 4) { lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]); }
      expect(hi - lo).toBeGreaterThan(30);
    }
  });
  it('textures are null without a canvas, and materials still build', () => {
    expect(typeof document).toBe('undefined');
    expect(skinTexture('fur')).toBeNull(); expect(skinTexture('shell')).toBeNull();
    const m = createSkinMaterial('feather');
    expect(m.map).toBeNull(); expect(m.vertexColors).toBe(true); expect(m.side).toBe(THREE.DoubleSide);
    m.dispose(); disposeSkinTextures();
  });
});

describe('snake', () => {
  it('has a slim neck, thick middle and tapering tail, and a path that slithers in bounds', () => {
    expect(snakeRadius(0)).toBeLessThan(snakeRadius(0.35)); expect(snakeRadius(1)).toBeLessThan(snakeRadius(0.5) / 3);
    const a = new Float32Array(30 * 3), b = new Float32Array(30 * 3);
    snakePath(a, 30, 1.2, 1, 0.08, 0, 0); snakePath(b, 30, 2.0, 1, 0.08, 0, 0);
    expect(Array.from(a)).not.toEqual(Array.from(b));
    for (let i = 0; i < 30; i++) { expect(Math.abs(a[i * 3])).toBeLessThanOrEqual(0.081); expect(a[i * 3 + 1]).toBeGreaterThanOrEqual(0); }
    const r = new Float32Array(30 * 3); snakePath(r, 30, 0, 1, 0, 1, 0);
    expect(r[1]).toBeGreaterThan(0.1);    // rears its head
    const l = new Float32Array(30 * 3), n0 = new Float32Array(30 * 3); snakePath(l, 30, 0, 1, 0, 0, 1); snakePath(n0, 30, 0, 1, 0, 0, 0);
    expect(l[2]).toBeGreaterThan(n0[2] + 0.2); // lunges forward
  });
});

describe('layer extras', () => {
  const village = ISLANDS.find(i => i.id === 'lone_palm')!;
  it('tilts walkers to the ground within the cap and plants them at the shared height', () => {
    const scene = new THREE.Scene(), layer = new AnimalLayer(scene);
    const home = islandHomes(village).find(h => h.species === 'dog')!;
    const a = animalAt(home, 0);
    for (let i = 0; i < 40; i++) layer.update({ t: i * 0.05, worldT: i * 0.05, focus: { x: a.x, z: a.z }, self: null, quality: 'high' });
    const group = scene.children.find(c => c.name === 'island-animals')!;
    for (const root of group.children) {
      expect(Math.abs(root.rotation.x)).toBeLessThanOrEqual(0.45 + 1e-9); expect(Math.abs(root.rotation.z)).toBeLessThanOrEqual(0.45 + 1e-9);
      expect(root.position.y).toBeGreaterThan(groundY(root.position.x, root.position.z) - 1.5);
    }
    expect(group.children.length).toBeGreaterThan(0);
    layer.dispose();
  });
  it('casts real shadows only for near animals on high, and frees its materials on dispose', () => {
    const scene = new THREE.Scene(), layer = new AnimalLayer(scene);
    const home = islandHomes(village).find(h => h.species === 'dog')!, a = animalAt(home, 0);
    const run = (q: 'low' | 'high') => { for (let i = 0; i < 30; i++) layer.update({ t: i * 0.05, worldT: i * 0.05, focus: { x: a.x, z: a.z }, self: null, quality: q }); };
    const casting = () => { let n = 0; scene.traverse(o => { if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).castShadow && o.parent && o.parent.parent?.parent?.name === 'island-animals') n++; }); return n; };
    run('low'); expect(casting()).toBe(0);
    run('high'); expect(casting()).toBeGreaterThan(0);
    const models = (layer as unknown as { active: Map<string, { model: { mats: Map<string, THREE.Material> } }> }).active;
    const some = [...models.values()][0].model.mats.values().next().value as THREE.Material;
    let disposed = 0; some.addEventListener('dispose', () => disposed++);
    layer.dispose();
    expect(disposed).toBe(1);
  });
  it('every shared species has its animal counted (no species without a model)', () => {
    for (const id of ANIMAL_IDS) expect(speciesSpec(id).parts.length, ANIMALS[id].name).toBeGreaterThanOrEqual(7);
  });
});
