import { describe, expect, it } from 'vitest';
import { CLIPS, CLIP_STRIDE, type ClipId } from './clip-data';
import { sampleClip } from './clip-pose';
import { SLASH_COMBO } from './poses';
import { createCharacter } from './index';

const AXE_IDS = ['axeC2a', 'axeC2b', 'axeC2c', 'axeC3a', 'axeC3b', 'axeC1a', 'axeC1b', 'axeBackhand', 'axeDown', 'axeSpin', 'axeKick', 'axeLeap', 'axeTaunt', 'axeReact'] as const satisfies readonly ClipId[];

describe('the axe fighter’s baked swings on the existing captain', () => {
  it('every clip is finite, lasts about a second and has its blow inside it', () => {
    for (const id of AXE_IDS) {
      const c = CLIPS[id];
      expect(c.data.length, id).toBe(c.frames * CLIP_STRIDE);
      expect(c.data.every(Number.isFinite), id).toBe(true);
      expect(c.duration, id).toBeGreaterThan(0.6); expect(c.duration, id).toBeLessThan(3.2);
      expect(c.impact, id).toBeGreaterThan(0.1); expect(c.impact, id).toBeLessThan(c.duration);
      expect(c.loop, id).toBe(false);
    }
  });
  it('the weapon follows the hand through every swing: a unit direction, never a zero vector', () => {
    for (const id of AXE_IDS.filter((i) => CLIPS[i].hasProp)) {
      const c = CLIPS[id];
      for (let k = 0; k < c.frames; k++) { const f = c.data.slice(k * CLIP_STRIDE, (k + 1) * CLIP_STRIDE); expect(Math.hypot(f[45]!, f[46]!, f[47]!), `${id} frame ${k}`).toBeGreaterThan(0.99); }
    }
  });
  it('the blow is the fast part: the weapon turns fastest around the impact', () => {
    for (const id of ['axeC2a', 'axeC2b', 'axeC3a', 'axeBackhand', 'axeDown', 'axeSpin'] as const) {
      const c = CLIPS[id], turn: number[] = []; let prev = sampleClip(id, 0).slice(45, 48);
      for (let k = 1; k < c.frames; k++) { const f = sampleClip(id, k / c.fps).slice(45, 48); turn.push(Math.acos(Math.max(-1, Math.min(1, prev[0]! * f[0]! + prev[1]! * f[1]! + prev[2]! * f[2]!))) * c.fps); prev = f; }
      const around = Math.max(...turn.slice(Math.max(0, Math.floor(c.impact! * c.fps) - 6), Math.floor(c.impact! * c.fps) + 6));
      expect(around, id).toBeGreaterThan(0.5 * Math.max(...turn));
    }
  });
  it('the sword chain mixes the sword’s own four cuts with the axe cuts, and every one exists', () => {
    expect(SLASH_COMBO.slice(0, 2)).toEqual(['slashOut', 'slashIn']);
    expect(SLASH_COMBO.length).toBeGreaterThanOrEqual(12);
    for (const id of SLASH_COMBO) expect(CLIPS[id], id).toBeTruthy();
    expect(SLASH_COMBO.filter((id) => id.startsWith('axe')).length).toBeGreaterThanOrEqual(8);
    expect(new Set(SLASH_COMBO).size).toBe(SLASH_COMBO.length);   // no cut twice in a chain
  });
  it('a sea captain plays the whole chain, the leap and the taunt-free poses without error', () => {
    const c = createCharacter({ look: 7, role: 'crew', owner: 'player', quality: 'low', unarmedIdle: true, mocap: true } as never);
    c.setCarry('cutlass'); c.setDrawn(true); let t = 0;
    for (let i = 0; i < SLASH_COMBO.length + 1; i++) { c.play('slash', 0.6); for (let k = 0; k < 40; k++) { t += 1 / 60; c.update(1 / 60, t); } }
    c.play('lunge', 0.9); for (let k = 0; k < 60; k++) { t += 1 / 60; c.update(1 / 60, t); }
    c.dispose?.();
  });
});
