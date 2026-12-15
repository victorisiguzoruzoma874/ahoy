import { describe, expect, it } from 'vitest';
import { IMPACT_U } from '@ahoy/shared';
import { CLIPS, CLIP_STRIDE, type ClipId } from './clip-data';
import { applyClip, oneShotTime, sampleClip } from './clip-pose';
import { POSES, POSE_LOOP, PoseState, SLASH_COMBO, type PoseCtx } from './poses';
import { BUILD_DIMS, Y } from './rig';

const IDS = Object.keys(CLIPS) as ClipId[];
const ctx = (over: Partial<PoseCtx> = {}, v: 0 | 1 | 2 = 1): PoseCtx => ({ d: BUILD_DIMS[v], variant: v, role: 'crew', T: 0, unarmedIdle: true, mocap: true, ...over });
const at = (pose: keyof typeof POSES, T: number, over: Partial<PoseCtx> = {}, v: 0 | 1 | 2 = 1) => { const P = new PoseState(); POSES[pose](P, ctx({ T, ...over }, v)); return P; };

describe('baked clip data', () => {
  it.each(IDS)('%s has whole frames of finite numbers and unit rotations', (id) => {
    const c = CLIPS[id];
    expect(c.data.length).toBe(c.frames * CLIP_STRIDE);
    expect(c.data.every(Number.isFinite)).toBe(true);
    for (let f = 0; f < c.frames; f++) for (const q of [3, 7, 11, 15]) {
      const o = f * CLIP_STRIDE + q;
      expect(Math.hypot(c.data[o]!, c.data[o + 1]!, c.data[o + 2]!, c.data[o + 3]!), `${id} frame ${f} q${q}`).toBeCloseTo(1, 3);
    }
  });
  it('loops close: the step from the last frame back to the first is as small as any other', () => {
    for (const id of IDS.filter((i) => CLIPS[i].loop)) {
      const c = CLIPS[id], S = CLIP_STRIDE;
      const gap = (a: number, b: number) => { let m = 0; for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(c.data[a * S + k]! - c.data[b * S + k]!)); for (let k = 19; k < 45; k++) m = Math.max(m, Math.abs(c.data[a * S + k]! - c.data[b * S + k]!)); return m; };
      let worst = 0; for (let f = 0; f + 1 < c.frames; f++) worst = Math.max(worst, gap(f, f + 1));
      expect(gap(c.frames - 1, 0), id).toBeLessThanOrEqual(worst * 1.5 + 0.02);
    }
  });
  it('one-shots carry an impact time inside the clip and a weapon direction', () => {
    for (const id of ['slashOut', 'slashIn', 'shoot'] as const) {
      const c = CLIPS[id];
      expect(c.loop).toBe(false); expect(c.hasProp).toBe(true);
      expect(c.impact!).toBeGreaterThanOrEqual(0); expect(c.impact!).toBeLessThan(c.duration);
      for (let f = 0; f < c.frames; f++) expect(Math.hypot(c.data[f * CLIP_STRIDE + 45]!, c.data[f * CLIP_STRIDE + 46]!, c.data[f * CLIP_STRIDE + 47]!)).toBeCloseTo(1, 3);
    }
  });
  it('samples between frames smoothly and wraps looping clips', () => {
    const c = CLIPS.swim, a = Array.from(sampleClip('swim', 0.0)), b = Array.from(sampleClip('swim', c.duration));
    for (let i = 0; i < CLIP_STRIDE; i++) expect(b[i]).toBeCloseTo(a[i]!, 4);
    const u = Array.from(sampleClip('swim', 1.234)), v = Array.from(sampleClip('swim', 1.234 + 1e-4));
    for (let i = 0; i < CLIP_STRIDE; i++) expect(Math.abs(u[i]! - v[i]!)).toBeLessThan(0.01);
  });
  it('maps a one-shot phase so the blow lands at the shared impact phase', () => {
    for (const id of ['slashOut', 'slashIn'] as const) expect(oneShotTime(id, IMPACT_U.slash, IMPACT_U.slash)).toBeCloseTo(CLIPS[id].impact!, 6);
    expect(oneShotTime('shoot', 0, IMPACT_U.shoot)).toBeCloseTo(CLIPS.shoot.impact!, 6);
    for (const id of ['slashOut', 'slashIn', 'shoot'] as const) {
      expect(oneShotTime(id, 1, IMPACT_U.slash)).toBeCloseTo(CLIPS[id].duration, 6);
      let prev = -1; for (let i = 0; i <= 50; i++) { const t = oneShotTime(id, i / 50, id === 'shoot' ? IMPACT_U.shoot : IMPACT_U.slash); expect(t).toBeGreaterThanOrEqual(prev); prev = t; }
    }
  });
});

describe('clip poses (players)', () => {
  const POSEWISE: [keyof typeof POSES, number][] = [['idle', 12], ['tread', 12], ['swim', POSE_LOOP.swim], ['slash', 1], ['aim', 3], ['shoot', 1]];
  it.each(POSEWISE)('%s stays finite across builds and the whole loop', (pose, loop) => {
    for (const v of [0, 1, 2] as const) for (let i = 0; i <= 40; i++) {
      const P = at(pose, (i / 40) * loop, {}, v);
      const vals = [...P.hipsPos.toArray(), P.hips.x, P.hips.y, P.hips.z, P.spine.x, P.chest.x, P.head.x, ...P.propDir.toArray()];
      for (const [a] of P.arms) vals.push(...a.target.toArray(), ...a.pole.toArray());
      for (const [l] of P.legs) vals.push(...l.target.toArray(), ...l.pole.toArray());
      expect(vals.every(Number.isFinite), `${pose} v${v} i${i}`).toBe(true);
    }
  });
  it('non-player figures keep the procedural poses', () => {
    const a = at('idle', 3, { mocap: false }), b = at('idle', 3, { mocap: true });
    expect(a.hipsPos.distanceTo(b.hipsPos) + a.armL.target.distanceTo(b.armL.target)).toBeGreaterThan(0.001);
    expect(POSE_LOOP.idle).toBe(12);
  });
  it('idle stands: feet on the ground, pelvis at standing height, and it loops', () => {
    for (let i = 0; i < 30; i++) {
      const P = at('idle', (i / 30) * 12);
      expect(P.hipsPos.y).toBeGreaterThan(Y.hips - 0.12); expect(P.hipsPos.y).toBeLessThan(Y.hips + 0.06);
      for (const [l] of P.legs) expect(l.target.y).toBeGreaterThan(Y.ankle - 0.03);
    }
    const a = at('idle', 0), b = at('idle', 12);
    expect(a.hipsPos.distanceTo(b.hipsPos)).toBeLessThan(0.02);
    expect(a.armR.target.distanceTo(b.armR.target)).toBeLessThan(0.05);
  });
  it('swim lies face-down at the surface; tread hangs upright with the head above it', () => {
    let hy = 0, pitch = 0; const N = 24;
    for (let i = 0; i < N; i++) { const P = at('swim', (i / N) * POSE_LOOP.swim); hy += P.hipsPos.y / N; pitch += P.hips.x / N; }
    expect(hy).toBeCloseTo(-0.12, 1); expect(pitch).toBeGreaterThan(1.1);
    let ty = 0; for (let i = 0; i < N; i++) ty += at('tread', (i / N) * 12).hipsPos.y / N;
    expect(ty).toBeCloseTo(-0.44, 1);
    expect(at('tread', 1).hips.x).toBeLessThan(0.9);   // a seated, leaning-back kick; the torso is still more upright than prone
  });
  it('swim strokes: the arms cycle and the legs kick', () => {
    const ys: number[] = [], zs: number[] = [];
    for (let i = 0; i < 24; i++) { const P = at('swim', (i / 24) * POSE_LOOP.swim); ys.push(P.armL.target.y); zs.push(P.legL.target.y); }
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.2);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.1);
  });
  it('slash: the hand is fast through the blow, with the blade out in front; consecutive cuts alternate', () => {
    const speed = (u: number, combo: number) => { const a = at('slash', (u - 0.01) * POSE_LOOP.slash, { combo }), b = at('slash', (u + 0.01) * POSE_LOOP.slash, { combo }); return a.armR.target.distanceTo(b.armR.target) / 0.02; };
    for (const combo of [0, 1, 2, 3]) {
      const hit = speed(IMPACT_U.slash, combo);
      expect(hit, `combo ${combo}`).toBeGreaterThan(speed(0.05, combo) * 1.3);
      expect(hit).toBeGreaterThan(speed(0.95, combo) * 1.3);
    }
    const out = at('slash', 0.4, { combo: 0 }), inn = at('slash', 0.4, { combo: 1 });
    expect(out.propR).toBe('cutlass');
    expect(out.propDir.distanceTo(inn.propDir)).toBeGreaterThan(0.3);
    expect(at('slash', 0.4, { combo: SLASH_COMBO.length }).propDir.distanceTo(out.propDir)).toBeLessThan(1e-9);   // the chain wraps after its last cut
    for (const combo of [2, 3]) expect(at('slash', 0.4, { combo }).propDir.distanceTo(out.propDir), `combo ${combo}`).toBeGreaterThan(0.05);   // great slash and slam are their own cuts
    expect(out.propDir.z).toBeGreaterThan(0.5);      // the outward cut meets the target with the blade pointing forward
  });
  it('the dagger family keeps its own stab; the sword clip is for the cutlass slash', () => {
    expect(at('slash', 0.3, { weapon: 'dagger' }).propR).toBe('dagger');
    expect(at('stab', 0.3).propR).toBe('dagger');
  });
  it('aim holds the pistol out in front with both hands, and the shot kicks the muzzle up then settles', () => {
    for (let i = 0; i < 12; i++) { const P = at('aim', (i / 12) * 3); expect(P.propR).toBe('pistol'); expect(P.propDir.z).toBeGreaterThan(0.9); expect(P.armR.target.z).toBeGreaterThan(0.35); expect(P.armL.ik).toBe(true); }
    const pre = at('shoot', 0), kick = at('shoot', 0.1), late = at('shoot', 0.9);
    expect(kick.propDir.y).toBeGreaterThan(pre.propDir.y + 0.25);
    expect(kick.spine.x).toBeLessThan(pre.spine.x - 0.08);
    expect(Math.abs(late.propDir.y - pre.propDir.y)).toBeLessThan(0.1);
  });
  it('applyClip leaves hands within reach of the shoulders', () => {
    for (const id of IDS) for (let i = 0; i < 20; i++) {
      const P = new PoseState(); applyClip(P, BUILD_DIMS[1]!, id, (i / 20) * CLIPS[id].duration);
      for (const [a] of P.arms) { expect(a.ik).toBe(true); expect(a.target.length()).toBeLessThan(id === 'axeLeap' ? 5 : 3); }   // the leap attack clears the ground by about 1.5 m: its hands ride that high above the root
    }
  });
});
