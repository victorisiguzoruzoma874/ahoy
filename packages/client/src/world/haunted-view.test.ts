import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, groundY, islandLayout } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { buildHauntedView, HAUNT_TIERS, type HauntedView } from './haunted-view';
import { buildForest } from './forest';
import { buildIslandBuildings } from './settlements';

const Q: Quality[] = ['low', 'medium', 'high'];
const rock = ISLANDS.find(i => i.id === 'rumour_rock')!;
const dead = islandLayout(rock).trees.filter(t => t.dead);

describe('haunted view', () => {
  it('exists only for Whisper Steps', () => {
    for (const d of ISLANDS) if (d.id !== 'rumour_rock') expect(buildHauntedView(d, 'high')).toBeNull();
    const v = buildHauntedView(rock, 'low');
    expect(v).not.toBeNull();
    v!.dispose();
  });

  it.each(Q)('%s: one dead-tree instance per dead tree, on the ground, finite', (q) => {
    const v = buildHauntedView(rock, q) as HauntedView;
    expect(dead.length).toBeGreaterThan(10);
    const meshes = v.deadWood.meshes;
    expect(meshes.length).toBeGreaterThanOrEqual(2);
    expect(meshes.reduce((a, m) => a + m.count, 0)).toBe(dead.length);
    expect(v.deadWood.instances).toBe(dead.length);
    const m4 = new THREE.Matrix4(), p = new THREE.Vector3();
    let n = 0;
    for (const im of meshes) for (let i = 0; i < im.count; i++) {
      im.getMatrixAt(i, m4); p.setFromMatrixPosition(m4);
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
      expect(Math.abs(p.y - (groundY(p.x + rock.x, p.z + rock.z) - 0.1))).toBeLessThan(0.6);
      n++;
    }
    expect(n).toBe(dead.length);
    v.dispose();
  });

  it('scales the haunting with quality: low is dead wood and mist only', () => {
    const lo = buildHauntedView(rock, 'low') as HauntedView, hi = buildHauntedView(rock, 'high') as HauntedView;
    expect(lo.stats.mist).toBe(HAUNT_TIERS.low.mist);
    expect(lo.stats.mist).toBeGreaterThan(0);
    expect(lo.wisps).toBeNull();
    expect(lo.stats.perched + lo.stats.circling + lo.stats.rags).toBe(0);
    expect(hi.wisps).not.toBeNull();
    expect(hi.stats.wisps).toBe(HAUNT_TIERS.high.wisps);
    expect(hi.stats.mist).toBeGreaterThan(lo.stats.mist);
    expect(hi.stats.perched).toBeGreaterThan(0);
    expect(hi.stats.lantern).toBe(true);
    lo.dispose(); hi.dispose();
  });

  it('is deterministic', () => {
    const a = buildHauntedView(rock, 'high') as HauntedView, b = buildHauntedView(rock, 'high') as HauntedView;
    expect(a.deadWood.perches).toEqual(b.deadWood.perches);
    expect(a.mistSprites.map(s => s.position.toArray())).toEqual(b.mistSprites.map(s => s.position.toArray()));
    a.dispose(); b.dispose();
  });

  it('updates without error, wisps brighten at night, mist thickens', () => {
    const v = buildHauntedView(rock, 'high') as HauntedView;
    const ctx = (daylight: number) => ({ t: 12, dt: 0.016, focus: new THREE.Vector3(), cam: new THREE.Vector3(), daylight, rain: 0, wind: 0.3, close: true });
    v.update!(ctx(1));
    const day = (v.mistSprites[0].material as THREE.SpriteMaterial).opacity;
    const dayCol = Array.from(v.wisps!.geometry.getAttribute('color').array as Float32Array).reduce((a, b) => a + b, 0);
    v.update!(ctx(0));
    const night = (v.mistSprites[0].material as THREE.SpriteMaterial).opacity;
    const nightCol = Array.from(v.wisps!.geometry.getAttribute('color').array as Float32Array).reduce((a, b) => a + b, 0);
    expect(night).toBeGreaterThan(day);
    expect(nightCol).toBeGreaterThan(dayCol);
    expect(v.wisps!.visible).toBe(true);
    v.update!({ ...ctx(0), close: false });
    expect(v.mistSprites[0].visible).toBe(false);
    v.dispose();
  });

  it('dispose frees the geometries', () => {
    const v = buildHauntedView(rock, 'high') as HauntedView;
    const geos = new Set<THREE.BufferGeometry>();
    v.group.traverse(o => { const g = (o as THREE.Mesh).geometry; if (g && !(o as THREE.Sprite).isSprite) geos.add(g); });   // (sprites share three's one quad)
    expect(geos.size).toBeGreaterThan(4);
    let freed = 0;
    for (const g of geos) g.addEventListener('dispose', () => { freed++; });
    v.dispose();
    expect(freed).toBe(geos.size);
    expect(v.group.parent).toBeNull();
  });
});

describe('the haunted island elsewhere', () => {
  it('forest.ts leaves the dead trees to the haunted view but still counts them', () => {
    const f = buildForest(rock, 'high');
    expect(f.instances).toBe(islandLayout(rock).trees.length);
    const drawn = f.group.getObjectByName('forest:near')!.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
    expect(drawn.reduce((a, m) => a + m.count, 0)).toBe(0);
    f.dispose();
  });

  it('the landing is drawn ruined: a fire (no chimney smoke) and geometry, finite', () => {
    const b = buildIslandBuildings(rock, 'high', null);
    expect(b.fires.length).toBe(1);
    expect(b.modelled).toBe(0);
    const pos = b.solid.getAttribute('position').array as Float32Array;
    expect(pos.length).toBeGreaterThan(0);
    expect(pos.every(Number.isFinite)).toBe(true);
    b.solid.dispose(); b.windows.dispose(); b.paths.dispose();
  });
});
