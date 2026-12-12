import { describe, expect, it } from 'vitest';
import { ISLANDS, clearOfIslands, groundY, landAt } from '../islands.js';
import { BIND_PREFIX, bindOf, bindPointById, bindPoints, withBind } from './bind.js';
import { saltbornInteractables } from './npcs.js';
import { VOYAGE } from './config.js';

describe('bind points', () => {
  it('there is one per village island (Saltwick, Palmrest) with a lighthouse, unique ids, on dry ground', () => {
    const pts = bindPoints();
    expect(pts.map(p => p.islandId).sort()).toEqual(['lone_palm', 'saltborn_cay']);
    expect(new Set(pts.map(p => p.id)).size).toBe(pts.length);
    expect(new Set(pts.map(p => p.islandId)).size).toBe(pts.length);
    for (const p of pts) {
      expect(ISLANDS.some(i => i.id === p.islandId)).toBe(true);
      expect(groundY(p.x, p.z), p.id).toBeGreaterThan(0.3);
      expect(landAt(p.x, p.z)?.id, p.id).toBe(p.islandId);
    }
  });
  it('every launch point is open sea clear of all islands', () => {
    for (const p of bindPoints()) {
      expect(clearOfIslands(p.seaX, p.seaZ, 40), p.id).toBe(true);
      expect(groundY(p.seaX, p.seaZ), p.id).toBeLessThan(-6);
    }
  });
  it('a lighthouse prompt never sits on top of another Saltborn prompt', () => {
    const others = saltbornInteractables();
    for (const p of bindPoints().filter(b => b.islandId === 'saltborn_cay')) for (const o of others) expect(Math.hypot(o.x - p.x, o.z - p.z), p.id).toBeGreaterThanOrEqual(3);
  });
  it('lookup and the flag helpers keep exactly one home port', () => {
    const [a, b] = bindPoints();
    expect(bindPointById(a!.id)).toBe(a);
    expect(bindPointById('nope')).toBeUndefined();
    expect(bindPointById(undefined)).toBeUndefined();
    let flags = ['met:npc_x'];
    expect(bindOf(flags)).toBeUndefined();
    flags = withBind(flags, a!.id);
    expect(bindOf(flags)).toBe(a!.id);
    flags = withBind(flags, b!.id);
    expect(bindOf(flags)).toBe(b!.id);
    expect(flags.filter(f => f.startsWith(BIND_PREFIX))).toHaveLength(1);
    expect(flags).toContain('met:npc_x');
  });
  it('tunables are sane', () => { expect(VOYAGE.bind.reachM).toBeGreaterThan(0); });
});
