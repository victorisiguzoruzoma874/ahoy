import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { allCaves } from '@ahoy/shared';
import { buildMouthShell, columnGeometry, fernGeometry, speleothemGeometry, vineGeometry } from './cave-geometry';

function finite(g: { getAttribute(n: string): { array: ArrayLike<number> } }, attr: string): boolean {
  return Array.from(g.getAttribute(attr).array).every(Number.isFinite);
}

describe('cave geometry', () => {
  it('builds a closed, finite, coloured mouth for every cave', () => {
    for (const c of allCaves()) {
      const g = buildMouthShell(c);
      expect(g.getIndex()!.count / 3, c.id).toBeGreaterThan(2000);
      expect(finite(g, 'position'), `${c.id} position`).toBe(true);
      expect(finite(g, 'normal'), `${c.id} normal`).toBe(true);
      expect(finite(g, 'color'), `${c.id} color`).toBe(true);
      g.computeBoundingBox();
      const size = g.boundingBox!.getSize(new Vector3());
      // the rock is bigger than the opening it surrounds
      expect(Math.max(size.x, size.z), c.id).toBeGreaterThan(c.mouth.halfW * 2 + c.mouth.thick);
      expect(size.y, c.id).toBeGreaterThan(c.mouth.height);
    }
  });

  it('gives different meshes to different caves', () => {
    const caves = allCaves(), seen = new Set<string>();
    for (const c of caves) { const g = buildMouthShell(c); g.computeBoundingBox(); seen.add(`${g.getIndex()!.count}|${g.boundingBox!.max.y.toFixed(2)}`); }
    expect(seen.size).toBe(caves.length);
  });

  it('builds finite speleothems, columns, ferns and vines', () => {
    for (const g of [speleothemGeometry(3, false), speleothemGeometry(4, true), columnGeometry(5), fernGeometry(), vineGeometry()]) {
      expect(finite(g, 'position')).toBe(true);
      expect(finite(g, 'color')).toBe(true);
    }
    const s = speleothemGeometry(1, false);
    s.computeBoundingBox();
    expect(s.boundingBox!.max.y).toBeCloseTo(1, 5);
    expect(s.boundingBox!.max.x).toBeLessThan(0.95);   // base radius 0.5, flaring where it meets the rock
  });
});
