import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CLIPS, CLIP_STRIDE } from './clip-data';
import { sampleClip } from './clip-pose';
import { createCharacter, type Character } from './index';
import { muzzleAnchor } from './props';

const frame = (id: 'rifleAim' | 'rifleFire', k: number) => CLIPS[id].data.slice(k * CLIP_STRIDE, (k + 1) * CLIP_STRIDE);
const player = (): Character => createCharacter({ look: 7, role: 'crew', owner: 'player', quality: 'low', unarmedIdle: true, mocap: true } as never);
function run(c: Character, sec: number, t0 = 0): number { let t = t0; for (let i = 0; i < sec * 60; i++) { t += 1 / 60; c.update(1 / 60, t); } return t; }
const gun = (c: Character): THREE.Mesh | undefined => c.root.children.find((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh && !(o as THREE.SkinnedMesh).isSkinnedMesh && !!muzzleAnchor((o as THREE.Mesh).geometry));

describe('the captured rifle clips', () => {
  it('are baked with the barrel straight ahead (the body is turned so the shot goes where the figure faces)', () => {
    for (const id of ['rifleAim', 'rifleFire'] as const) {
      const f = frame(id, 0), c = CLIPS[id];
      expect(c.hasProp).toBe(true);
      expect(f[47], `${id} barrel z`).toBeGreaterThan(0.95);          // forward
      expect(Math.abs(f[45]!), `${id} barrel x`).toBeLessThan(0.12);   // not toward either side
      expect(f[46]!, `${id} barrel y`).toBeGreaterThan(-0.1);          // level or slightly up
    }
  });
  it('the ready stance is one seamless breathing loop; the shot starts and ends in it', () => {
    const a = CLIPS.rifleAim; expect(a.loop).toBe(true); expect(a.duration).toBeGreaterThan(3);
    const first = frame('rifleAim', 0), last = frame('rifleAim', a.frames - 1);
    for (let k = 0; k < CLIP_STRIDE; k++) expect(Math.abs(first[k]! - last[k]!), `channel ${k}`).toBeLessThan(0.08);
    const s = CLIPS.rifleFire; expect(s.loop).toBe(false); expect(s.impact).toBeGreaterThan(0.05); expect(s.impact).toBeLessThan(0.2);
    const s0 = frame('rifleFire', 0), s1 = frame('rifleFire', s.frames - 1);
    for (let k = 0; k < CLIP_STRIDE; k++) expect(Math.abs(s0[k]! - s1[k]!), `channel ${k}`).toBeLessThan(0.08);
  });
  it('has both hands on the gun: the left wrist is out ahead of the right', () => {
    const f = sampleClip('rifleAim', 1);
    expect(f[21]! , 'left wrist forward').toBeGreaterThan(0.2);
    expect(f[27]!, 'right wrist forward').toBeGreaterThan(0.2);
  });
});

describe('a drawn gun', () => {
  it.each(['rifle', 'pistol'] as const)('%s: raised by itself when the player stands still, lowered when they move', (w) => {
    const c = player(); c.setCarry(w); c.setDrawn(true);
    let t = run(c, 2);
    expect(c.playing?.()).toBe('aim');
    c.setLocomotion?.({ speed: 2, phase: 0.3, stride: 1.4, yawRate: 0, sink: 0 } as never); c.setPose('walk');
    t = run(c, 0.4, t);
    expect(c.playing?.()).toBe(null);
    c.setLocomotion?.({ speed: 0, phase: 0, stride: 1, yawRate: 0, sink: 0 } as never); c.setPose('idle');
    t = run(c, 0.4, t);
    expect(c.playing?.()).toBe('aim');
    c.setDrawn(false); run(c, 0.4, t);
    expect(c.playing?.()).toBe(null);
    c.dispose?.();
  });
  it('a shot plays out and returns to the ready stance; the rifle stays in the hand throughout', () => {
    const c = player(); c.setCarry('rifle'); c.setWeapon('rifle'); c.setDrawn(true);
    let t = run(c, 2);
    c.play('shoot', 1.6); t = run(c, 0.2, t);
    expect(c.playing?.()).toBe('shoot'); expect(gun(c)?.visible).toBe(true);
    t = run(c, 1.6, t);
    expect(c.playing?.()).toBe('aim');
    c.dispose?.();
  });
  it('the rifle in the ready stance points forward and its muzzle is in front of the body', () => {
    const c = player(); c.setCarry('rifle'); c.setWeapon('rifle'); c.setDrawn(true); run(c, 2.5);
    const g = gun(c)!; expect(g).toBeTruthy();
    c.root.updateMatrixWorld(true);
    const a = muzzleAnchor(g.geometry)!, p = new THREE.Vector3(...a).applyMatrix4(g.matrixWorld), d = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld);
    expect(d.z, 'barrel forward').toBeGreaterThan(0.85);
    expect(p.z, 'muzzle ahead of the chest').toBeGreaterThan(0.5);
    expect(p.y, 'muzzle at shoulder height').toBeGreaterThan(1.0);
    c.dispose?.();
  });
});
