import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ROCK_STYLES, realisticRock } from './rock-geometry';

const tris = (g: THREE.BufferGeometry) => g.getIndex()!.count / 3;

describe('realistic rocks', () => {
  it('stay within budget per size tier, finite, with crevice shading in the vertex colours', () => {
    const budget = { pebble: 100, rock: 400, boulder: 1400, crag: 5200 };
    for (const [k, style] of Object.entries(ROCK_STYLES) as [keyof typeof budget, (typeof ROCK_STYLES)[keyof typeof ROCK_STYLES]][]) {
      const g = realisticRock(7, style);
      expect(tris(g), k).toBeLessThanOrEqual(budget[k]);
      const p = g.getAttribute('position'), c = g.getAttribute('color');
      let lo = 1, hi = 0;
      for (let i = 0; i < p.count; i++) {
        for (const v of [p.getX(i), p.getY(i), p.getZ(i), c.getX(i)]) expect(Number.isFinite(v)).toBe(true);
        expect(Math.hypot(p.getX(i), p.getY(i), p.getZ(i))).toBeLessThan(1.4);
        expect(p.getY(i)).toBeGreaterThan(-0.6);   // flat-ish, buried underside
        lo = Math.min(lo, c.getX(i)); hi = Math.max(hi, c.getX(i));
      }
      if (k !== 'pebble') expect(hi - lo, `${k} shading range`).toBeGreaterThan(0.2);
    }
  });

  it('is fractured: the cuts carve away a real share of the rounded shape', () => {
    const mean = (g: THREE.BufferGeometry) => { const p = g.getAttribute('position'); let t = 0; for (let i = 0; i < p.count; i++) t += Math.hypot(p.getX(i), p.getY(i), p.getZ(i)); return t / p.count; };
    for (const seed of [3, 8, 21]) expect(mean(realisticRock(seed, ROCK_STYLES.boulder))).toBeLessThan(mean(realisticRock(seed, { ...ROCK_STYLES.boulder, cuts: 0 })) * 0.95);
  });

  it('is deterministic and differs between seeds', () => {
    const a = realisticRock(5, ROCK_STYLES.rock).getAttribute('position').array;
    expect(realisticRock(5, ROCK_STYLES.rock).getAttribute('position').array).toEqual(a);
    expect(realisticRock(6, ROCK_STYLES.rock).getAttribute('position').array).not.toEqual(a);
  });
});
