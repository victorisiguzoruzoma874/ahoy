import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, groundY, waterfallOf, hushwaterTrail, FALLS_MOUTH } from '@ahoy/shared';
import { buildHushwaterView } from './hushwater-view';
import { CURTAIN_W } from './waterfall';

const def = ISLANDS.find(i => i.id === 'sleepers_isle')!;
const verts = (m: THREE.Mesh): THREE.Vector3[] => {
  const p = m.geometry.getAttribute('position'), out: THREE.Vector3[] = [];
  for (let i = 0; i < p.count; i++) out.push(new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)));
  return out;
};
const find = (root: THREE.Object3D, name: string): THREE.Object3D => { let r: THREE.Object3D | undefined; root.traverse(o => { if (o.name === name) r = o; }); return r!; };

describe('Hushwater view', () => {
  it('is only for Hushwater', () => {
    for (const i of ISLANDS) if (i.id !== 'sleepers_isle') expect(buildHushwaterView(i, 'high')).toBeNull();
    expect(buildHushwaterView(def, 'high')).not.toBeNull();
  });

  it('keeps every sheet vertex in front of the rock and the curtain spans the mouth from shelfY to the pool', () => {
    const f = waterfallOf(def);
    for (const q of ['low', 'high'] as const) {
      const ex = buildHushwaterView(def, q)!;
      for (const n of ['falls-cascade', 'falls-curtain', 'falls-pool']) {
        const m = find(ex.group, n) as THREE.Mesh;
        expect(m, n).toBeTruthy();
        for (const v of verts(m)) {
          expect(Number.isFinite(v.x + v.y + v.z)).toBe(true);
          if (n !== 'falls-pool') expect(v.y, `${n} ${v.x.toFixed(1)},${v.z.toFixed(1)}`).toBeGreaterThanOrEqual(groundY(v.x + def.x, v.z + def.z) - (n === 'falls-curtain' ? 0.2 : 1e-6));   // (the curtain's last row dips 0.16 m below the porch lip into the pool)
        }
      }
      const cur = verts(find(ex.group, 'falls-curtain') as THREE.Mesh);
      const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
      let umax = 0, ytop = -1e9, ybot = 1e9;
      for (const v of cur) {
        const dx = v.x + def.x - f.x, dz = v.z + def.z - f.z, u = dx * c - dz * s, w = dx * s + dz * c;
        umax = Math.max(umax, Math.abs(u)); ytop = Math.max(ytop, v.y); ybot = Math.min(ybot, v.y);
        expect(w).toBeGreaterThanOrEqual(CURTAIN_W - 1e-3);          // in front of the mouth plane
      }
      expect(umax).toBeGreaterThanOrEqual(FALLS_MOUTH.halfW);
      expect(ytop).toBeCloseTo(f.shelfY, 5);
      expect(ybot).toBeCloseTo(f.pool.y, 5);
      ex.dispose();
    }
  });

  it('puts the trail furniture on the ground', () => {
    const ex = buildHushwaterView(def, 'high')!;
    const posts = find(ex.group, 'trail-posts') as THREE.InstancedMesh;
    expect(posts.count).toBeGreaterThan(5);
    const m = new THREE.Matrix4();
    for (let i = 0; i < posts.count; i++) {
      posts.getMatrixAt(i, m);
      const e = m.elements;
      expect(e[13]! + 0.25 - groundY(e[12]! + def.x, e[14]! + def.z)).toBeCloseTo(0, 1);
    }
    for (const n of ['trail-stones', 'trail-steps']) {
      const im = find(ex.group, n) as THREE.InstancedMesh;
      expect(im, n).toBeTruthy();
      for (let i = 0; i < im.count; i++) { im.getMatrixAt(i, m); const e = m.elements; expect(Math.abs(e[13]! - groundY(e[12]! + def.x, e[14]! + def.z)), n).toBeLessThan(1.6); }
    }
    const end = hushwaterTrail(def, 160).points.at(-1)!;
    const plat = find(ex.group, 'overlook-platform');
    expect(plat).toBeTruthy();
    expect(Math.hypot(plat.position.x + def.x - end.x, plat.position.z + def.z - end.z)).toBeLessThan(4);
    expect(find(ex.group, 'overlook-sign').userData.text).toBe('Hushpeak Overlook');
    ex.dispose();
  });

  it('is deterministic and disposes its geometries', () => {
    const a = buildHushwaterView(def, 'medium')!, b = buildHushwaterView(def, 'medium')!;
    const pa = (find(a.group, 'falls-curtain') as THREE.Mesh).geometry.getAttribute('position'), pb = (find(b.group, 'falls-curtain') as THREE.Mesh).geometry.getAttribute('position');
    expect(Array.from(pa.array)).toEqual(Array.from(pb.array));
    const geos: THREE.BufferGeometry[] = [];
    a.group.traverse(o => { const g = (o as THREE.Mesh).geometry; if (g) geos.push(g); });
    expect(geos.length).toBeGreaterThan(5);
    const done = new Set<THREE.BufferGeometry>();
    for (const g of geos) g.addEventListener("dispose", () => done.add(g));
    a.dispose();
    expect(done.size).toBe(new Set(geos).size);
    expect(a.wetMaterials!.length).toBeGreaterThan(0);
    b.dispose();
  });
});
