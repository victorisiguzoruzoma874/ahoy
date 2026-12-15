import { describe, expect, it } from 'vitest';
import { WEAPONS, weaponTiming } from '@ahoy/shared';
import { CombatSystem, type CombatHost, type CombatantView } from './combat.js';

// A swing lands when the animation's cut does (up to ~0.4 s after the press), so a target that keeps moving must still be hit while it is in range.
function setup(weapon: keyof typeof WEAPONS) {
  const players = new Map<string, CombatantView>();
  const h: CombatHost = {
    getCombatant: id => players.get(id) ?? null, combatants: () => [...players.values()], damagePlayer: () => {},
    itemCount: () => 0, spendItem: () => false, unlockedTier: () => 4, equipped: () => weapon as never, setEquipped: () => {},
    occluded: () => false, standable: () => true,
  };
  players.set('p', { id: 'p', x: 0, z: 0, hp: 100, maxHp: 100, alive: true, ashore: true });
  const c = new CombatSystem(h);
  c.spawn({ id: 'e', archetype: 'scavenger', x: 0, z: 1, heading: 0, radius: 0, respawnSec: 60, variant: { wander: 0 } } as never);
  return { c, weapon };
}
const hits = (ev: ReturnType<CombatSystem['step']>) => ev.filter(e => e.t === 'combat_hit' && e.targetKind === 'enemy');

describe('melee contact is consistent while the enemy is in range', () => {
  it('lands on a target that slid sideways while the blade was coming round', () => {
    const { c, weapon } = setup('cutlass_t1' as never);
    const w = WEAPONS[weapon as never] as never as { reach: number };
    const r = c.handle('p', { t: 'combat_attack', seq: 1, weapon: weapon as never, aim: 0 });
    expect(r).toMatchObject({ ok: true });
    // The enemy is at 1 m dead ahead at the press, then steps to the side (about 40 degrees off the aim, still well inside reach).
    const e = c.enemy('e')!; e.ai.pos.x = Math.sin(0.7) * 1.0; e.ai.pos.z = Math.cos(0.7) * 1.0;
    expect(Math.hypot(e.ai.pos.x, e.ai.pos.z)).toBeLessThan(w.reach);
    const ev: ReturnType<CombatSystem['step']> = [];
    for (let t = 0; t < 0.8; t += 0.02) ev.push(...c.step(0.02));
    expect(hits(ev).length).toBeGreaterThanOrEqual(1);
  });
  it('still misses a target that is out of reach', () => {
    const { c, weapon } = setup('cutlass_t1' as never);
    c.handle('p', { t: 'combat_attack', seq: 1, weapon: weapon as never, aim: 0 });
    const e = c.enemy('e')!; e.ai.pos.x = 0; e.ai.pos.z = 4;
    const ev: ReturnType<CombatSystem['step']> = [];
    for (let t = 0; t < 0.8; t += 0.02) ev.push(...c.step(0.02));
    expect(hits(ev).length).toBe(0);
    expect(weaponTiming(WEAPONS[weapon as never], 0).impactSec).toBeGreaterThan(0);
  });
});
