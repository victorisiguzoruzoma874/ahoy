import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Tree } from '@ahoy/shared';
import { buildDeadSilhouettes, buildSilhouettes, silhouetteTriangles } from './tree-silhouette';

const tree = (i: number, kind: Tree['kind'], dead = false): Tree => ({ x: i * 7, z: i * 3, y: 4, h: 9, kind, ...(dead ? { dead: true } : {}) } as Tree);

describe('far tree stand-ins', () => {
  it('are tiny: every kind is a few dozen to ~150 triangles (the detailed low tier is ~1,000+)', () => {
    for (const k of ['palm', 'broadleaf', 'pine', 'bush', 'dead'] as const) { const n = silhouetteTriangles(k); expect(n, k).toBeGreaterThan(10); expect(n, k).toBeLessThan(160); }
  });
  it('draw a whole island with one instanced draw per kind, keeping every tree', () => {
    const trees = [...Array.from({ length: 30 }, (_, i) => tree(i, 'broadleaf')), ...Array.from({ length: 12 }, (_, i) => tree(40 + i, 'palm')), tree(99, 'pine')];
    const s = buildSilhouettes(trees, () => new THREE.Matrix4(), () => new THREE.Color('#6a9a4a'));
    const meshes = s.group.children as THREE.InstancedMesh[];
    expect(meshes).toHaveLength(3);
    expect(meshes.reduce((a, m) => a + m.count, 0)).toBe(43);
    expect(s.triangles).toBe(silhouetteTriangles('broadleaf') * 30 + silhouetteTriangles('palm') * 12 + silhouetteTriangles('pine'));
    expect(meshes.every(m => m.frustumCulled && !m.castShadow)).toBe(true);
    s.dispose();
  });
  it('draw only the dead trees of a layout as bare stand-ins', () => {
    const trees = [tree(1, 'broadleaf', true), tree(2, 'broadleaf', true), tree(3, 'broadleaf')];
    const s = buildDeadSilhouettes(trees, () => new THREE.Matrix4());
    expect((s.group.children[0] as THREE.InstancedMesh).count).toBe(2);
    s.dispose();
  });
});
