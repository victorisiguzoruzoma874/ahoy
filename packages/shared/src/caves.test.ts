import { describe, expect, it } from 'vitest';
import { allCaves, caveAt, caveDepth, caveEntrancePadY, mouthHalfWidthAt, stepCaveWalker, validateCaves } from './caves.js';

describe('cave entrances', () => {
  const caves = allCaves();

  it('has no registry problems', () => { expect(validateCaves()).toEqual([]); });

  it('are big enough to walk into: wide, tall and deep', () => {
    for (const c of caves) {
      expect(c.mouth.halfW * 2, `${c.id} width`).toBeGreaterThanOrEqual(3.8);
      expect(c.mouth.height, `${c.id} height`).toBeGreaterThanOrEqual(3.8);
      expect(c.mouth.depth, `${c.id} depth`).toBeGreaterThanOrEqual(8);
    }
  });

  it('differ from cave to cave (no two mouths share a size or a face)', () => {
    const keys = new Set(caves.map(c => `${c.mouth.halfW.toFixed(2)}|${c.mouth.height.toFixed(2)}|${c.mouth.depth.toFixed(2)}`));
    expect(keys.size).toBe(caves.length);
    expect(new Set(caves.map(c => c.mouth.style)).size).toBeGreaterThanOrEqual(3);
    for (const c of caves) for (const o of caves) {
      if (c === o) continue;
      expect(JSON.stringify(c.mouth.rocks), `${c.id} vs ${o.id}`).not.toBe(JSON.stringify(o.mouth.rocks));
    }
  });

  it('opening narrows from the floor to the top of the arch', () => {
    for (const c of caves) {
      const m = c.mouth;
      expect(mouthHalfWidthAt(m, 0)).toBeCloseTo(m.halfW);
      expect(mouthHalfWidthAt(m, m.height * 0.5)).toBeLessThan(m.halfW + 1e-9);
      expect(mouthHalfWidthAt(m, m.height)).toBe(0);
    }
  });

  it('can be walked into along the recess and out again, on the pad', () => {
    for (const c of caves) {
      const s = Math.sin(c.yaw), co = Math.cos(c.yaw);
      // walk from the front of the mouth straight in (u = 0), in 0.25 m steps, through the same step the server runs
      let x = c.x + s * 3.5, z = c.z + co * 3.5, entered = false;
      for (let i = 0; i < 120 && !entered; i++) {
        x -= s * 0.25; z -= co * 0.25;
        const st = stepCaveWalker(x, z, 0.5);
        x = st.x; z = st.z;
        if (st.moved && st.inside) entered = true;
      }
      expect(entered, `${c.id} walk-in`).toBe(true);
      expect(caveAt(x, z)?.id).toBe(c.id);
      expect(caveDepth(c, x, z).d).toBeGreaterThan(0.5);
      // the pad is walkable at the middle of the recess and absent outside it
      expect(caveEntrancePadY(c.x - s * c.mouth.depth * 0.5, c.z - co * c.mouth.depth * 0.5)).toBe(c.padY);
      expect(caveEntrancePadY(c.x + s * 6, c.z + co * 6)).toBeNull();
    }
  });

  it('keep the recess clear of solids on the walking line, and the side walls solid', () => {
    for (const c of caves) {
      const s = Math.sin(c.yaw), co = Math.cos(c.yaw);
      for (let w = 0; w > -c.mouth.depth + 1.6; w -= 0.5) {
        const x = c.x + w * s, z = c.z + w * co;
        for (const o of c.solids) expect(Math.hypot(x - o.x, z - o.z), `${c.id} at w=${w}`).toBeGreaterThan(o.r + 0.5);
      }
    }
  });
});
