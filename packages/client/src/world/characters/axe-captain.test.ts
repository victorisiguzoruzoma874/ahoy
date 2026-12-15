// @ts-nocheck: reads the real model file from the repo (Node types are not in the client tsconfig).
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { MuzzleFx } from '../muzzle-fx';
import { AXE_CHAIN, AXE_CUTS, AxeCaptain, prepareAxeCaptain } from './axe-captain';
import { AXE_CLIPS, AXE_CAPTAIN_HEIGHT_M } from './axe-captain-data';
import { createCharacter } from './index';

const GLB = path.resolve(__dirname, '../../../public/models/characters/axe-captain.glb');
/** The model without its pictures (decoding images needs a browser); the skeleton, meshes and clips are all the tests use. */
function loadNoTextures(): Promise<import('three/examples/jsm/loaders/GLTFLoader.js').GLTF> {
  const b = fs.readFileSync(GLB), jl = b.readUInt32LE(12), json = JSON.parse(b.toString('utf8', 20, 20 + jl)), bin = b.subarray(28 + jl, 28 + jl + b.readUInt32LE(20 + jl));
  for (const m of json.materials) { delete m.normalTexture; delete m.pbrMetallicRoughness.baseColorTexture; }
  delete json.textures; delete json.images;
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - js.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8); head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  jh.writeUInt32LE(js.length, 0); jh.write('JSON', 4, 'latin1'); bh.writeUInt32LE(bin.length, 0); bh.write('BIN\0', 4, 'latin1');
  const all = Buffer.concat([head, jh, js, bh, bin]);
  return new Promise((res, rej) => new GLTFLoader().parse(all.buffer.slice(all.byteOffset, all.byteOffset + all.length), '', res, rej));
}
const LOOK = 5;
const make = (extra: object = {}) => createCharacter({ look: LOOK, role: 'captain', owner: 'tide_reavers', quality: 'low', own: true, ...extra } as never) as AxeCaptain;
function run(c: AxeCaptain, sec: number, t0 = 0): number { let t = t0; for (let i = 0; i < Math.round(sec * 60); i++) { t += 1 / 60; c.update(1 / 60, t); } return t; }
const walkLoco = (speed: number) => ({ speed, phase: 0, stride: 1.4, yawRate: 0, groundAt: null, sink: 0 });
const world = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld); };

beforeAll(async () => { (globalThis as { self?: unknown }).self ??= globalThis; prepareAxeCaptain(await loadNoTextures()); }, 60_000);

describe('the Axe Captain is the only player captain', () => {
  it('builds for the local player, the lobby showcase and a human captain, whatever their look', () => {
    for (const look of [0, 5, 4242, 77759]) {
      const own = createCharacter({ look, role: 'crew', owner: 'tide_reavers', quality: 'low', own: true, unarmedIdle: true, mocap: true, referenceId: 'player-captain' } as never);
      const cap = createCharacter({ look, role: 'captain', owner: 'ember_fleet', quality: 'low' } as never);
      expect(own, `own ${look}`).toBeInstanceOf(AxeCaptain); expect(cap, `captain ${look}`).toBeInstanceOf(AxeCaptain);
      own.dispose(); cap.dispose();
    }
  });
  it('never builds for an NPC: archetypes, NPC ids, NPC sailors, merchants, smugglers and NPC-owned captains keep their own models', () => {
    const base = { look: 5, quality: 'low' };
    expect(createCharacter({ ...base, role: 'npc_sailor', owner: 'npc', npcId: 'x' } as never)).not.toBeInstanceOf(AxeCaptain);
    expect(createCharacter({ ...base, role: 'captain', owner: 'npc', archetype: 'captain', npcId: 'c' } as never)).not.toBeInstanceOf(AxeCaptain);
    expect(createCharacter({ ...base, role: 'captain', owner: 'npc' } as never)).not.toBeInstanceOf(AxeCaptain);
    for (const role of ['npc_sailor', 'smuggler', 'merchant', 'crew'] as const) expect(createCharacter({ ...base, role, owner: 'npc' } as never), role).not.toBeInstanceOf(AxeCaptain);
  });
  it('the code-built captain stands in underneath until the model is there', () => {
    const c = make(); expect(c.debug().loaded).toBe(true); c.dispose();
  });
});

describe('the old captain never shows through the new one', () => {
  const shown = (o: THREE.Object3D | null): boolean => { for (let n = o; n; n = n.parent) if (!n.visible) return false; return true; };
  it('stays hidden through fades, poses, swings and a gun, as the game drives them every frame', () => {
    const c = make(); const old = (c as unknown as { inner: { root: THREE.Object3D } }).inner.root; let t = 0;
    const meshes: THREE.Mesh[] = []; old.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    expect(meshes.length).toBeGreaterThan(0);
    const check = (what: string) => expect(meshes.filter((m) => shown(m)).length, what).toBe(0);
    for (let i = 0; i < 30; i++) { c.setFade(1); t += 1 / 60; c.update(1 / 60, t); } check('fully faded in');
    c.setFade(0.5); t = run(c, 0.2, t); c.setFade(1); check('after a fade');
    c.setOwn(true); c.setCarry('cutlass'); c.setDrawn(true); c.setFade(1); t = run(c, 1.5, t); check('drawn');
    c.play('slash', 0.6); for (let i = 0; i < 20; i++) { c.setFade(1); t += 1 / 60; c.update(1 / 60, t); } check('swinging');
    c.setCarry('rifle'); c.setWeapon('rifle'); c.setFade(1); t = run(c, 1, t); check('with a gun');
    c.dispose();
  });
});

describe('the model', () => {
  it('stands 2.2 m on the ground facing +Z, with the code-built captain hidden behind him', () => {
    const c = make(); run(c, 1);
    expect(c.height).toBe(AXE_CAPTAIN_HEIGHT_M);
    const head = world(c.bone('mixamorigHead')!), hips = world(c.bone('mixamorigHips')!), foot = world(c.bone('mixamorigLeftFoot')!);
    expect(head.y).toBeGreaterThan(1.65); expect(head.y).toBeLessThan(2.1); expect(foot.y).toBeLessThan(0.3); expect(hips.y).toBeGreaterThan(0.9);
    expect(head.z - hips.z).toBeGreaterThan(0.05);   // the head leads the hips: he faces +Z
    c.dispose();
  });
  it('idle at rest, walk and run by speed, the guard crouches, and he never leaves the ground plane', () => {
    const c = make(); let t = run(c, 0.5);
    expect(c.debug().base).toBe('idle');
    c.setPose('walk'); c.setLocomotion(walkLoco(1.3)); t = run(c, 0.6, t); expect(c.debug().base).toBe('walk');
    c.setPose('run'); c.setLocomotion(walkLoco(4.5)); t = run(c, 0.6, t); expect(c.debug().base).toBe('run');
    c.setLocomotion(null); c.setPose('guard'); t = run(c, 0.6, t); expect(c.debug().base).toBe('crouch');
    expect(world(c.bone('mixamorigHead')!).y).toBeLessThan(1.7);   // lower than standing
    c.dispose();
  });
  it('runs when the player runs, even though the game only ever says walk ashore: the walk/run switch follows locomotion.ts', () => {
    const c = make(); let t = run(c, 0.5);
    c.setPose('walk'); c.setLocomotion(walkLoco(1.5)); t = run(c, 0.5, t); expect(c.debug().base).toBe('walk');
    c.setLocomotion(walkLoco(4.6)); t = run(c, 0.5, t); expect(c.debug().base).toBe('run');
    c.setLocomotion(walkLoco(2.7)); t = run(c, 0.5, t); expect(c.debug().base).toBe('run');    // hysteresis: stays running above 2.4
    c.setLocomotion(walkLoco(2.0)); t = run(c, 0.5, t); expect(c.debug().base).toBe('walk');
    c.setLocomotion({ ...walkLoco(4.6), walkOnly: true } as never); t = run(c, 0.5, t); expect(c.debug().base).toBe('walk');   // crew and NPC walkers never run
    c.setLocomotion(null); c.setPose('idle'); t = run(c, 0.5, t); expect(c.debug().base).toBe('idle');
    c.dispose();
  });
  it('walk and run are the Walking and Running clips, played at the speed the player moves so the feet do not skate', () => {
    expect(AXE_CLIPS.walk.duration).toBeCloseTo(1.033, 2); expect(AXE_CLIPS.run.duration).toBeCloseTo(0.633, 2);
    const c = make(); let t = run(c, 0.3);
    const rate = (speed: number) => { c.setLocomotion(walkLoco(speed)); t = run(c, 0.4, t); return (c as unknown as { rig: { actions: Map<string, { getEffectiveTimeScale(): number }> } }).rig.actions.get(c.debug().base)!.getEffectiveTimeScale(); };
    c.setPose('walk');
    const walkAt = (v: number) => rate(v) * (AXE_CLIPS.walk.travel / AXE_CLIPS.walk.duration);   // ground speed of the clip as played
    expect(walkAt(1.4)).toBeCloseTo(1.4, 1); expect(walkAt(2.1)).toBeCloseTo(2.1, 1);
    const runAt = (v: number) => rate(v) * (AXE_CLIPS.run.travel / AXE_CLIPS.run.duration);
    for (const v of [3.2, 5, 7]) expect(runAt(v), `run at ${v}`).toBeCloseTo(v, 1);
    c.dispose();
  });
  it('swims with the Swimming clip and treads water with the Treading Water clip, the body hung in the water, never above it', () => {
    const c = make(); let t = run(c, 0.3);
    c.setPose('swim'); t = run(c, 0.6, t); expect(c.debug().base).toBe('swim');
    let hips = world(c.bone('mixamorigHips')!); expect(hips.y).toBeLessThan(0.2); expect(hips.y).toBeGreaterThan(-1.5);   // hips at the surface or just under it
    const head = world(c.bone('mixamorigHead')!); expect(head.y).toBeLessThan(0.6);                                        // face down: head near the surface, not standing up
    c.setPose('tread'); t = run(c, 0.6, t); expect(c.debug().base).toBe('tread');
    hips = world(c.bone('mixamorigHips')!); expect(hips.y).toBeLessThan(-0.2);
    expect(world(c.bone('mixamorigHead')!).y).toBeGreaterThan(0.1);                                                       // head and shoulders out of the water
    c.setPose('idle'); t = run(c, 0.6, t); expect(c.debug().base).toBe('idle');
    c.dispose();
  });
  it('a run of presses walks the chain of swings, then starts over after a pause', () => {
    const c = make(); c.setCarry('cutlass'); c.setDrawn(true); let t = run(c, 2);
    const seen: string[] = [];
    for (let i = 0; i < AXE_CHAIN.length + 1; i++) { c.play('slash', 0.6); seen.push(c.debug().clip!); expect(c.playing()).toBe('slash'); t = run(c, 0.7, t); expect(c.playing()).toBeNull(); }
    expect(seen.slice(0, AXE_CHAIN.length)).toEqual(AXE_CHAIN.map((id) => AXE_CUTS[id].clip));
    t = run(c, 2.5, t); c.play('slash', 0.6); expect(c.debug().clip).toBe(AXE_CUTS[AXE_CHAIN[0]!].clip);
    c.dispose();
  });
  it('every swing keeps the body together: finite bones, feet near the ground, the axe within reach', () => {
    const c = make(); c.setCarry('cutlass'); c.setDrawn(true); let t = run(c, 2);
    for (const pose of ['slash', 'slash', 'slash', 'slash', 'slash', 'slash', 'slash', 'slash', 'slash', 'slash', 'stab', 'lunge', 'parry', 'stagger', 'cheer'] as const) {
      c.play(pose, pose === 'lunge' ? 0.9 : 0.7);
      for (let i = 0; i < 70; i++) {
        t += 1 / 60; c.update(1 / 60, t);
        const hips = world(c.bone('mixamorigHips')!), foot = world(c.bone('mixamorigRightFoot')!), hand = world(c.bone('mixamorigRightHand')!);
        expect([hips.x, hips.y, hips.z, hand.x, hand.y, hand.z].every(Number.isFinite), pose).toBe(true);
        expect(hips.y).toBeGreaterThan(0.4); expect(foot.y).toBeLessThan(2.3);   // the kick and the leap attack lift a foot high (the leap clears about 1.5 m) expect(hand.distanceTo(hips)).toBeLessThan(1.6);
      }
    }
    c.dispose();
  });
  it('the blow of a swing lands at the game’s impact phase: the axe is moving fast there', () => {
    const c = make(); c.setCarry('cutlass'); c.setDrawn(true); let t = run(c, 2);
    c.play('slash', 1.0); const hand = c.bone('mixamorigRightHand')!; const speeds: number[] = []; let prev = world(hand);
    for (let i = 0; i < 60; i++) { t += 1 / 60; c.update(1 / 60, t); const p = world(hand); speeds.push(p.distanceTo(prev) * 60); prev = p; }
    const around = Math.max(...speeds.slice(18, 33));   // 0.3 .. 0.55 s of the 1 s swing; the blow is placed at 0.4
    expect(around).toBeGreaterThan(3);
    expect(speeds.slice(52).every((v) => v < around)).toBe(true);   // and it has settled by the end
    c.dispose();
  });
});

describe('the battle axe', () => {
  it('rides on the back, comes to the hand when he draws it, and goes back when he sheathes it', () => {
    const c = make(); c.setCarry('cutlass'); let t = run(c, 1);
    expect(c.debug().axe).toBe('mixamorigSpine2');
    c.setDrawn(true); t = run(c, 1.5, t); expect(c.debug().axe).toBe('mixamorigRightHand');
    c.setDrawn(false); t = run(c, 1.8, t); expect(c.debug().axe).toBe('mixamorigSpine2');
    // moving: no reaching over the shoulder, it simply changes places
    c.setLocomotion(walkLoco(3)); c.setPose('run'); c.setDrawn(true); t = run(c, 0.05, t); expect(c.debug().axe).toBe('mixamorigRightHand');
    c.dispose();
  });
  it('the axe on the back sits behind him, above the hips, not in front or through the floor', () => {
    const c = make(); c.setCarry('cutlass'); run(c, 1);
    const axe = c.bone('Axe') as THREE.Mesh, hips = world(c.bone('mixamorigHips')!), box = new THREE.Box3().setFromObject(axe);
    const mid = box.getCenter(new THREE.Vector3());
    expect(mid.z - hips.z).toBeLessThan(0.05); expect(box.min.y).toBeGreaterThan(0.2); expect(box.max.y).toBeLessThan(2.9);
    c.dispose();
  });
});

describe('guns', () => {
  it('the rifle rides in both hands, barrel ahead of him, sights up, muzzle in front; the axe goes on his back', () => {
    const c = make(); c.setCarry('rifle'); c.setWeapon('rifle'); c.setDrawn(true); run(c, 1.5);
    const d = c.debug(); expect(d.gun).toBe(true); expect(d.axe).toBe('mixamorigSpine2'); expect(d.upper).toBeGreaterThan(0.9);
    const gun = c.root.children.find((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.userData.muzzle) as THREE.Mesh;
    expect(gun?.visible).toBe(true);
    c.root.updateMatrixWorld(true);
    const m = gun.geometry.userData.muzzle as number[], p = new THREE.Vector3(...m).applyMatrix4(gun.matrixWorld), dir = new THREE.Vector3(0, 0, 1).transformDirection(gun.matrixWorld);
    const hips = world(c.bone('mixamorigHips')!);
    expect(dir.z).toBeGreaterThan(0.6); expect(p.z - hips.z).toBeGreaterThan(0.5); expect(p.y).toBeGreaterThan(1.1);
    c.dispose();
  });
  it('a shot plays the upper-body kick, flashes at the muzzle and the figure goes back to aiming', () => {
    const c = make(); c.setCarry('rifle'); c.setWeapon('rifle'); c.setDrawn(true); let t = run(c, 1.5);
    const fx = new MuzzleFx('low'); const parent = new THREE.Group(); parent.add(c.root, fx.group);
    c.play('shoot', 1.6); fx.fire(c, { kind: 'ranged', family: 'rifle', reach: 40 } as never);
    expect(c.playing()).toBe('shoot');
    t = run(c, 0.05, t); fx.update(1 / 60); fx.update(1 / 60);
    const flame = fx.group.children.find((o) => (o as THREE.Mesh).geometry?.type === 'ConeGeometry') as THREE.Mesh;
    expect(flame.visible).toBe(true); expect(flame.position.z).toBeGreaterThan(0.4);
    t = run(c, 1.8, t); expect(c.playing()).toBeNull(); expect(c.debug().gun).toBe(true);
    fx.dispose(); c.dispose();
  });
  it('he can aim while walking: legs from the walk, arms from the rifle stance', () => {
    const c = make(); c.setCarry('rifle'); c.setWeapon('rifle'); c.setDrawn(true); let t = run(c, 1);
    c.setPose('walk'); c.setLocomotion(walkLoco(1.3)); t = run(c, 0.8, t);
    const d = c.debug(); expect(d.base).toBe('walk'); expect(d.upper).toBeGreaterThan(0.9); expect(d.gun).toBe(true);
    c.dispose();
  });
});

describe('the rest of the Character contract', () => {
  it('jumps (a lift that rises and returns), refuses mid-swing, and the water poses tilt and sink him', () => {
    const c = make(); let t = run(c, 1);
    expect(c.jump()).toBe(true); let max = 0;
    for (let i = 0; i < 60; i++) { t += 1 / 60; c.update(1 / 60, t); max = Math.max(max, c.jumpLift()); }
    expect(max).toBeGreaterThan(0.5); expect(c.jumpLift()).toBe(0);
    c.play('slash', 0.7); expect(c.jump()).toBe(false); t = run(c, 1, t);
    c.setPose('swim'); t = run(c, 0.5, t); expect(world(c.bone('mixamorigHips')!).y).toBeLessThan(0.6);
    c.setPose('tread'); t = run(c, 0.5, t); expect(world(c.bone('mixamorigHips')!).y).toBeLessThan(0.6);
    c.dispose();
  });
  it('fades, highlights, falls and disposes without error', () => {
    const c = make(); let t = run(c, 0.5);
    c.setOwn(true); c.setFade(0.5); t = run(c, 0.2, t); c.setFade(1); c.setOwn(false); t = run(c, 0.2, t);
    c.play('fall', 1, true); t = run(c, 0.5, t); expect(c.playing()).toBe('fall');
    c.stopPlay(); t = run(c, 0.2, t);
    expect(() => c.dispose()).not.toThrow();
  });
  it('waving or cheering by pose plays the taunt once', () => {
    const c = make(); let t = run(c, 0.5);
    c.setPose('wave'); expect(c.playing()).toBe('wave'); expect(c.debug().clip).toBe('taunt');
    t = run(c, 3, t); expect(c.playing()).toBeNull(); c.setPose('idle');
    c.dispose();
  });
  it('knows every clip the data file lists', () => {
    const c = make(); const names = Object.keys(AXE_CLIPS); expect(names.length).toBe(27);
    for (const cut of Object.values(AXE_CUTS)) { expect(AXE_CLIPS[cut.clip]).toBeTruthy(); expect(cut.t1).toBeLessThanOrEqual(AXE_CLIPS[cut.clip].duration + 0.01); }
    c.dispose();
  });
});
