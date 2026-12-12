import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, groundY, hasVillage, islandLayout, villageOf, type Building, type BuildingKind } from '@ahoy/shared';
import {
  DETAIL, VILLAGER_CAP, VillagerCrowd, buildBuilding, buildIslandBuildings, buildPaths, buildSettlementView, currentDaylight, floorY,
  footprintCorners, glowTexture, newBuildOut, padDepth, villagerPose,
} from './settlements';
import type { Quality } from '../state/store';

const QUALITIES: Quality[] = ['low', 'medium', 'high'];
const KINDS: BuildingKind[] = ['house', 'longhouse', 'tavern', 'storehouse', 'market_stall', 'watchtower', 'lighthouse', 'dock', 'boat_shed', 'well', 'hut', 'tent', 'fishing_rack', 'campfire'];

describe('footprints and foundations', () => {
  it('footprintCorners is the oriented w × d rectangle around the building', () => {
    const b = { x: 10, z: -4, yaw: 0.6, w: 6, d: 4 };
    const c = footprintCorners(b);
    expect(c).toHaveLength(4);
    const cx = c.reduce((a, p) => a + p[0], 0) / 4, cz = c.reduce((a, p) => a + p[1], 0) / 4;
    expect(cx).toBeCloseTo(10); expect(cz).toBeCloseTo(-4);
    const side = (i: number) => Math.hypot(c[(i + 1) % 4][0] - c[i][0], c[(i + 1) % 4][1] - c[i][1]);
    expect(side(0)).toBeCloseTo(6); expect(side(1)).toBeCloseTo(4); expect(side(2)).toBeCloseTo(6); expect(side(3)).toBeCloseTo(4);
    // Door side: local +Z maps to (sin yaw, cos yaw).
    expect(footprintCorners({ x: 0, z: 0, yaw: Math.PI / 2, w: 2, d: 8 }).some(p => Math.abs(p[0] - 4) < 1e-9)).toBe(true);
  });

  it('the floor is never below the ground under any corner, and the pad bridges the slope', () => {
    for (const def of ISLANDS) for (const s of islandLayout(def).settlements) for (const b of s.buildings) {
      if (b.kind === 'dock') { expect(floorY(b)).toBe(0); expect(padDepth(b)).toBe(0); continue; }
      const f = floorY(b);
      for (const [x, z] of footprintCorners(b)) expect(f, b.id).toBeGreaterThanOrEqual(groundY(x, z) - 1e-9);
      expect(f).toBeGreaterThan(0.3);
      expect(padDepth(b)).toBeGreaterThan(0.4);
      expect(padDepth(b)).toBeLessThan(8);
    }
  });
});

describe('building meshes', () => {
  const fake = (kind: BuildingKind): Building => ({ id: `t.${kind}`, kind, x: ISLANDS[0].x + 30, z: ISLANDS[0].z + 5, y: 3, yaw: 0.4, w: kind === 'longhouse' ? 15 : 6, d: kind === 'dock' ? 18 : 5, h: kind === 'lighthouse' ? 15 : kind === 'watchtower' ? 9 : 2.8, roof: 'thatch' });

  it.each(KINDS)('%s builds finite geometry at every detail level, richer at higher detail', (kind) => {
    const tris: number[] = [];
    for (const q of QUALITIES) {
      const o = newBuildOut();
      buildBuilding(fake(kind), ISLANDS[0], DETAIL[q], o);
      expect(o.solid.triangles).toBeGreaterThan(0);
      for (const v of [...o.solid.pos, ...o.solid.col, ...o.windows.pos]) expect(Number.isFinite(v)).toBe(true);
      tris.push(o.solid.triangles + o.windows.triangles);
    }
    expect(tris[1]).toBeGreaterThanOrEqual(tris[0]);
    expect(tris[2]).toBeGreaterThanOrEqual(tris[1]);
  });

  it('houses get windows and chimney smoke only above low detail; lighthouses carry a beacon; campfires a fire', () => {
    const low = newBuildOut(), med = newBuildOut();
    const h = { ...fake('house'), id: 'a.house0' };
    buildBuilding(h, ISLANDS[0], 0, low); buildBuilding(h, ISLANDS[0], 1, med);
    expect(low.windows.triangles).toBe(0);
    expect(med.windows.triangles).toBeGreaterThan(0);
    const l = newBuildOut(); buildBuilding(fake('lighthouse'), ISLANDS[0], 1, l);
    expect(l.beacons).toHaveLength(1);
    expect(l.beacons[0].y).toBeGreaterThan(10);
    const c = newBuildOut(); buildBuilding(fake('campfire'), ISLANDS[0], 1, c);
    expect(c.fires).toHaveLength(1);
    expect(c.smokes).toHaveLength(1);
  });

  it('a building stays within its footprint (plus eaves, porch, props and pad)', () => {
    for (const kind of ['house', 'storehouse', 'hut', 'well', 'watchtower'] as BuildingKind[]) {
      const b = { ...fake(kind), yaw: 0 };
      const o = newBuildOut(); buildBuilding(b, ISLANDS[0], 2, o);
      const g = o.solid.toGeometry();
      const bb = g.boundingBox!;
      expect(bb.max.x - bb.min.x, kind).toBeLessThan(b.w + 5);
      expect(bb.max.x - bb.min.x, kind).toBeGreaterThan(b.w * 0.6);
      expect(bb.max.z - bb.min.z, kind).toBeLessThan(b.d + 6);
      expect(bb.max.y - floorY(b), kind).toBeGreaterThan(b.h * 0.5);
    }
  });
});

describe('island buildings', () => {
  it.each(ISLANDS.map(i => [i.id, i] as const))('%s: every building is built, triangles scale with quality and stay within budget', (_id, def) => {
    const counts = islandLayout(def).settlements.reduce((a, s) => a + s.buildings.length, 0);
    const res = QUALITIES.map(q => buildIslandBuildings(def, q));
    res.forEach(r => expect(r.buildings).toBe(counts));
    expect(res[0].triangles).toBeLessThanOrEqual(res[1].triangles);
    expect(res[1].triangles).toBeLessThanOrEqual(res[2].triangles);
    expect(res[2].triangles).toBeLessThan(90_000);
    expect(res[0].triangles).toBeGreaterThan(hasVillage(def.id) ? 1500 : 150);   // a landing is a pier, a shed and a fire
    for (const r of res) {
      const pos = r.solid.getAttribute('position');
      for (let i = 0; i < pos.count; i += 13) { expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))).toBe(true); expect(Math.hypot(pos.getX(i), pos.getZ(i))).toBeLessThan(def.radius * 1.5); }
      expect(r.beacons).toHaveLength(hasVillage(def.id) ? 1 : 0);   // the lighthouse is the village's
      const fires = islandLayout(def).settlements.flatMap(s => s.buildings).filter(b => b.kind === 'campfire').length;
      expect(r.fires).toHaveLength(fires);
    }
  });

  it('draws dirt paths only over dry land', () => {
    for (const def of ISLANDS) {
      const m = buildPaths(def, islandLayout(def).paths);
      expect(m.triangles).toBeGreaterThan(20);
      for (let i = 0; i < m.pos.length; i += 3) expect(groundY(m.pos[i] + def.x, m.pos[i + 2] + def.z)).toBeGreaterThan(0.2);
    }
  });
});

describe('effects and villagers', () => {
  it('the lighthouse beams are two cones, narrow at the lamp and wide away from it, pointing opposite ways', () => {
    const v = buildSettlementView(ISLANDS[0], 'medium');
    const beams = v.group.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh && c.geometry.type === 'CylinderGeometry');
    expect(beams).toHaveLength(2);
    const zs = beams.map(b => { const bb = new THREE.Box3().setFromObject(b); return (bb.min.z + bb.max.z) / 2 - b.position.z; });
    expect(Math.sign(zs[0])).toBe(-Math.sign(zs[1]));
    for (const b of beams) {
      const pos = b.geometry.getAttribute('position');
      let nearR = Infinity, farR = 0;
      for (let i = 0; i < pos.count; i++) { const r = Math.hypot(pos.getX(i), pos.getY(i)), a = Math.abs(pos.getZ(i)); if (a < 1) nearR = Math.min(nearR, r); if (a > 140) farR = Math.max(farR, r); }
      expect(farR).toBeGreaterThan(nearR * 5);
    }
    v.dispose();
  });
  it('the glow texture needs no canvas and falls off from the centre', () => {
    const t = glowTexture();
    const d = t.image.data as Uint8Array;
    expect(d[(16 * 32 + 16) * 4 + 3]).toBeGreaterThan(200);
    expect(d[3]).toBe(0);
    expect(glowTexture()).toBe(t);
  });
  it('reads daylight from the atmosphere, defaulting to day', () => {
    expect(currentDaylight()).toBe(1);
  });
  it('villager poses are deterministic and by role', () => {
    expect(villagerPose('a.v1', 'villager')).toBe(villagerPose('a.v1', 'villager'));
    expect(villagerPose('x', 'merchant')).toBe('trade');
    expect(villagerPose('x', 'elder')).toBe('wave');
    expect(villagerPose('x', 'fisher')).toBe('haul');
    expect(VillagerCrowd.heightOf('child')).toBeLessThan(VillagerCrowd.heightOf('villager'));
  });
  it('shows the same villagers on every quality (fairness)', () => {
    expect(VILLAGER_CAP.high).toBeGreaterThan(0);
    expect(VILLAGER_CAP.low).toBe(VILLAGER_CAP.high);
    expect(VILLAGER_CAP.medium).toBe(VILLAGER_CAP.high);
  });
  it('builds the same settlement props on every quality (fairness)', () => {
    const def = ISLANDS[0];
    const [lo, hi] = (['low', 'high'] as const).map(q => buildSettlementView(def, q));
    expect(lo.stats.buildings).toBe(hi.stats.buildings);
    expect(lo.stats.fires).toBe(hi.stats.fires);
    lo.dispose(); hi.dispose();
  });
  it('builds, animates and disposes a whole island view on every quality', () => {
    const def = ISLANDS[0];
    for (const q of QUALITIES) {
      const v = buildSettlementView(def, q);
      expect(v.stats.buildings).toBeGreaterThan(15);
      expect(v.stats.beacons).toBe(1);
      expect(v.stats.fires).toBeGreaterThanOrEqual(3);
      v.group.position.set(def.x, 0, def.z);
      const far = new THREE.Vector3(5000, 0, 5000);
      v.update(1, 0.016, far, 1);
      v.update(2, 0.016, far, 0.1); // night, far away: nothing to do
      expect(v.crowd.active).toBe(0);
      if (q === 'low') {
        const vv = villageOf(def.id)!;
        v.update(3, 0.016, new THREE.Vector3(vv.x, 0, vv.z), 0.1); // night, in the village: effects animate
      }
      v.dispose();
    }
  });
});
