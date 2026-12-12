import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, groundY, villageOf } from '@ahoy/shared';
import { FENCE_HALF } from '@ahoy/shared';
import { LOG_SINK, buildVillageFence, planFenceLogs } from './village-fence';

const def = (id: string) => ISLANDS.find(i => i.id === id)!;
const segDist = (px: number, pz: number, r: { x1: number; z1: number; x2: number; z2: number }): number => {
  const dx = r.x2 - r.x1, dz = r.z2 - r.z1, t = Math.max(0, Math.min(1, ((px - r.x1) * dx + (pz - r.z1) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (r.x1 + dx * t), pz - (r.z1 + dz * t));
};

describe('village fence', () => {
  it('returns null for islands without a village', () => {
    const none = ISLANDS.filter(i => !villageOf(i.id)?.fence);
    expect(none.length).toBeGreaterThan(0);
    for (const i of none) expect(buildVillageFence(i, 'high')).toBeNull();
  });

  for (const id of ['saltborn_cay', 'lone_palm']) {
    describe(id, () => {
      const d = def(id), fence = villageOf(id)!.fence!;
      it('has instanced logs, all on the runs, none in a gate, all on the ground', () => {
        const ex = buildVillageFence(d, 'high')!;
        let count = 0;
        ex.group.traverse(o => { if ((o as THREE.InstancedMesh).isInstancedMesh) count += (o as THREE.InstancedMesh).count; });
        expect(count).toBeGreaterThanOrEqual(fence.runs.length * 8);
        const logs = planFenceLogs(d)!;
        expect(logs.length).toBe(count);
        for (const l of logs) {
          expect(Math.min(...fence.runs.map(r => segDist(l.x, l.z, r)))).toBeLessThanOrEqual(FENCE_HALF + 0.01);
          for (const g of fence.gates) expect(Math.hypot(l.x - g.x, l.z - g.z)).toBeGreaterThanOrEqual(g.width / 2 - 0.1);
          expect(l.y).toBeCloseTo(groundY(l.x, l.z) - LOG_SINK, 5);
        }
        ex.dispose();
      });
      it('builds a gate group per gate and frees geometries', () => {
        const ex = buildVillageFence(d, 'medium')!;
        const gates: THREE.Object3D[] = [];
        const geos: THREE.BufferGeometry[] = [];
        ex.group.traverse(o => { if (o.name === 'fence-gate') gates.push(o); const m = o as THREE.Mesh; if (m.isMesh) geos.push(m.geometry); });
        expect(gates.length).toBe(fence.gates.length);
        let disposed = 0;
        for (const g of geos) g.addEventListener('dispose', () => disposed++);
        ex.update?.({ t: 0, dt: 0.016, focus: new THREE.Vector3(), cam: new THREE.Vector3(), daylight: 0, rain: 0, wind: 0, close: true });
        ex.dispose();
        expect(disposed).toBeGreaterThan(0);
        expect(ex.wetMaterials!.length).toBeGreaterThan(0);
      });
    });
  }
  it('is deterministic', () => {
    expect(planFenceLogs(def('lone_palm'))).toEqual(planFenceLogs(def('lone_palm')));
  });
});
