import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, groundY, hasVillage, islandLayout, pushOutOfStructures } from '@ahoy/shared';
import { FIREFLY_CAP, LIGHT_BUDGET } from './islandlife';
import { LightPool, NightLife, alongPath, lampSpots, nearestSpots } from './nightlife';

const QUALITIES = ['low', 'medium', 'high'] as const;

describe('lamp spots', () => {
  it('walk a path at a fixed spacing, offset to one side', () => {
    const pts = alongPath([{ x: 0, z: 0 }, { x: 100, z: 0 }], 10, 2);
    expect(pts).toHaveLength(10);
    expect(pts[0].x).toBeCloseTo(5, 6);
    expect(pts[1].x - pts[0].x).toBeCloseTo(10, 6);
    for (const p of pts) expect(Math.abs(p.z)).toBeCloseTo(2, 6);
    expect(alongPath([{ x: 0, z: 0 }], 10, 1)).toEqual([]);
    expect(alongPath([{ x: 0, z: 0 }, { x: 0, z: 0 }], 10, 1)).toEqual([]);
  });
  it('give every island path lamps, pier lamps, one bonfire and tavern windows, all standing clear on solid ground', () => {
    for (const def of ISLANDS) {
      const spots = lampSpots(def);
      const posts = spots.filter(s => s.kind === 'post'), pier = spots.filter(s => s.kind === 'pier');
      const walled = hasVillage(def.id);
      // A landing has no village lamps: only the castaway's fire and the pier's lamps.
      if (walled) { expect(posts.length).toBeGreaterThan(5); expect(posts.length).toBeLessThanOrEqual(26); }
      expect(pier).toHaveLength(6);
      expect(spots.filter(s => s.kind === 'bonfire')).toHaveLength(1);
      expect(spots.filter(s => s.kind === 'tavern')).toHaveLength(walled ? 2 : 0);
      for (const s of posts) { expect(groundY(s.x, s.z)).toBeGreaterThan(0.5); expect(pushOutOfStructures(s.x, s.z, 0.3).blocked).toBe(false); }
      const village = islandLayout(def).settlements[0];
      const bf = spots.find(s => s.kind === 'bonfire')!;
      expect(Math.hypot(bf.x - village.x, bf.z - village.z)).toBeLessThan(village.radius);
      expect(pushOutOfStructures(bf.x, bf.z, 0.3).blocked).toBe(false);
    }
  });
  it('are deterministic', () => { expect(lampSpots(ISLANDS[0])).toEqual(lampSpots(ISLANDS[0])); });
});

describe('the pooled real lights', () => {
  it('picks the nearest spots within range', () => {
    const spots = [10, 20, 30, 400].map((x, i) => ({ x, y: 1, z: 0, strength: 1 + i }));
    expect(nearestSpots(spots, 0, 0, 2).map(s => s.x)).toEqual([10, 20]);
    expect(nearestSpots(spots, 0, 0, 9).map(s => s.x)).toEqual([10, 20, 30]); // 400 m is out of range
    expect(nearestSpots([], 0, 0, 3)).toEqual([]);
  });
  it('creates exactly the budgeted lights once, and lights only the nearest lamps at night', () => {
    for (const q of QUALITIES) {
      const scene = new THREE.Scene();
      const pool = new LightPool(scene, q);
      expect(pool.size).toBe(LIGHT_BUDGET[q]);
      expect(scene.children.filter(c => c instanceof THREE.PointLight)).toHaveLength(LIGHT_BUDGET[q]);
      const spots = [0, 12, 24, 36, 48, 60].map(x => ({ x, y: 0, z: 0, strength: 1 }));
      for (let k = 0; k < 120; k++) pool.update(spots, 0, 0, 1, k * 0.05);
      const lit = pool.intensities.filter(i => i > 1).length;
      expect(lit).toBe(LIGHT_BUDGET[q]);
      for (let k = 0; k < 200; k++) pool.update(spots, 0, 0, 0, 6 + k * 0.05); // day
      expect(Math.max(0, ...pool.intensities)).toBeLessThan(0.2);
      expect(scene.children.filter(c => c instanceof THREE.PointLight)).toHaveLength(LIGHT_BUDGET[q]); // the count never changes
      pool.dispose();
      expect(scene.children).toHaveLength(0);
    }
  });
});

describe('NightLife', () => {
  it('builds at every quality, with the quality\'s firefly count', () => {
    for (const def of ISLANDS) for (const q of QUALITIES) {
      const n = new NightLife(def, q);
      expect(n.stats.posts).toBeGreaterThan(8);
      expect(n.stats.fireflies).toBeLessThanOrEqual(FIREFLY_CAP[q]);
      expect(n.stats.fireflies).toBeGreaterThan(10); // same fireflies on every quality (fairness)
      expect(n.stats.fireflies).toBe(new NightLife(def, 'high').stats.fireflies);
      n.dispose();
    }
  });
  it('lights up after dark, stays dark by day, and the fires gutter in rain', () => {
    const n = new NightLife(ISLANDS[0], 'high');
    for (let k = 0; k < 100; k++) n.update(k * 0.05, 0.05, true, 1, 0, 0.2);
    expect(n.lampGlow).toBeLessThan(0.01);
    const glowsDay = n.group.children.filter(c => c instanceof THREE.Sprite && c.visible).length;
    expect(glowsDay).toBe(0);
    for (let k = 0; k < 200; k++) n.update(5 + k * 0.05, 0.05, true, 0, 0, 0.2);
    expect(n.lampGlow).toBeGreaterThan(0.95);
    const glowsNight = n.group.children.filter(c => c instanceof THREE.Sprite && c.visible).length;
    expect(glowsNight).toBeGreaterThan(10);
    const flies = n.group.children.find(c => c instanceof THREE.Points) as THREE.Points;
    expect(flies.visible).toBe(true);
    // Rain puts the fireflies away.
    n.update(20, 0.05, true, 0, 0.9, 0.2);
    expect(flies.visible).toBe(false);
    // Far away: everything off.
    n.update(21, 0.05, false, 0, 0, 0.2);
    expect(n.group.children.filter(c => c instanceof THREE.Sprite && c.visible)).toHaveLength(0);
    n.dispose();
  });
  it('lends only bonfire, tavern and post lamps to the light pool, the bonfire strongest', () => {
    const n = new NightLife(ISLANDS[0], 'medium');
    const spots = n.lightSpots();
    expect(spots.length).toBe(n.spots.filter(s => s.kind !== 'pier').length);
    expect(Math.max(...spots.map(s => s.strength))).toBe(1.6);
    n.dispose();
  });
});
