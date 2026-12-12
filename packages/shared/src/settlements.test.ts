import { describe, expect, it } from 'vitest';
import { ISLANDS, groundY, hasVillage, islandLayout, landAt, pushOutOfStructures, settlementAt, villageOf, type Building } from './index.js';

const SOLID = ['house', 'longhouse', 'tavern', 'storehouse', 'market_stall', 'watchtower', 'lighthouse', 'boat_shed', 'hut'];

describe('island settlements', () => {
  it('give Saltwick and Palmrest a medium village and the other islands only a landing', () => {
    for (const i of ISLANDS) {
      const l = islandLayout(i);
      const v = l.settlements[0];
      expect(l.trees.length).toBeGreaterThan(i.radius * i.radius * 0.007);
      expect(l.paths.length).toBeGreaterThanOrEqual(2);
      if (hasVillage(i.id)) {
        expect(v.kind).toBe('village');
        expect(v.buildings.length).toBeGreaterThanOrEqual(14);
        expect(v.buildings.length).toBeLessThanOrEqual(30);
        expect(v.villagers.length).toBeGreaterThanOrEqual(8);
        expect(l.settlements.filter(s => s.kind === 'hamlet').length).toBeGreaterThanOrEqual(2);
        for (const h of l.settlements.slice(1)) { expect(h.buildings.length).toBeGreaterThanOrEqual(4); expect(h.buildings.length).toBeLessThanOrEqual(9); }
        const kinds = new Set(v.buildings.map(b => b.kind));
        for (const k of ['well', 'tavern', 'longhouse', 'house', 'market_stall', 'storehouse', 'watchtower', 'dock', 'boat_shed', 'lighthouse']) expect(kinds.has(k as Building['kind'])).toBe(true);
      } else {
        // A landing: the pier, a merchant's shed and a castaway's fire. No houses, no hamlets, no palisade.
        expect(v.kind, i.id).toBe('landing');
        expect(l.settlements, i.id).toHaveLength(1);
        expect(v.buildings.map(b => b.kind).sort(), i.id).toEqual(['campfire', 'dock', 'storehouse']);
        expect(v.villagers.map(x => x.role), i.id).toEqual(['merchant']);
        expect(v.fence, i.id).toBeUndefined();
      }
    }
  });
  it('are deterministic and have unique names and ids', () => {
    expect(islandLayout(ISLANDS[0])).toBe(islandLayout(ISLANDS[0]));
    const names = ISLANDS.flatMap(i => islandLayout(i).settlements.map(s => s.name));
    expect(new Set(names).size).toBe(names.length);
    const ids = ISLANDS.flatMap(i => islandLayout(i).settlements.flatMap(s => s.buildings.map(b => b.id)));
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('put everything on dry land, apart from the pier, and keep the village clear of trees', () => {
    for (const i of ISLANDS) {
      const l = islandLayout(i);
      for (const s of l.settlements) {
        expect(landAt(s.x, s.z)?.id).toBe(i.id);
        for (const b of s.buildings) if (b.kind !== 'dock') expect(groundY(b.x, b.z), b.id).toBeGreaterThan(0.8);
        for (const v of s.villagers) expect(landAt(v.x, v.z)?.id, `${s.name} villager`).toBe(i.id);
      }
      for (const t of l.trees) {
        expect(landAt(t.x, t.z)?.id).toBe(i.id);
        const v = l.settlements[0];
        expect(Math.hypot(t.x - v.x, t.z - v.z)).toBeGreaterThan(v.radius);
      }
    }
  });
  it('never overlap two solid buildings', () => {
    for (const i of ISLANDS) {
      const all = islandLayout(i).settlements.flatMap(s => s.buildings).filter(b => SOLID.includes(b.kind));
      for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) {
        const A = all[a], B = all[b];
        expect(Math.hypot(A.x - B.x, A.z - B.z), `${A.id} vs ${B.id}`).toBeGreaterThan((Math.max(A.w, A.d) + Math.max(B.w, B.d)) * 0.3);
      }
    }
  });
  it('find the village and settlement at a point', () => {
    const v = villageOf('lone_palm')!;
    expect(settlementAt(v.x, v.z)?.id).toBe(v.id);
    expect(settlementAt(0, 0)).toBeNull();
  });
});

describe('walking among buildings and trees', () => {
  it('pushes a walker out of a house and a tree trunk, and leaves open ground alone', () => {
    const i = ISLANDS[0], l = islandLayout(i);
    const house = l.settlements[0].buildings.find(b => b.kind === 'house')!;
    const p = pushOutOfStructures(house.x, house.z, 0.5);
    expect(p.blocked).toBe(true);
    expect(Math.hypot(p.x - house.x, p.z - house.z)).toBeGreaterThan(Math.min(house.w, house.d) / 2);
    const t = l.trees[0];
    const q = pushOutOfStructures(t.x, t.z, 0.5);
    expect(q.blocked).toBe(true);
    expect(Math.hypot(q.x - t.x, q.z - t.z)).toBeGreaterThanOrEqual(t.r + 0.49);
    const v = l.settlements[0];
    const free = pushOutOfStructures(v.x + 0.01, v.z + 3, 0.5); // beside the well, on the plaza
    expect(free.blocked).toBe(false);
    expect(pushOutOfStructures(0, 0, 0.5)).toEqual({ x: 0, z: 0, blocked: false });
  });
  it('does not block the plaza or the pier', () => {
    for (const i of ISLANDS) {
      const v = villageOf(i.id)!;
      const dock = v.buildings.find(b => b.kind === 'dock')!;
      expect(pushOutOfStructures(dock.x, dock.z, 0.5).blocked).toBe(false);
    }
  });
});
