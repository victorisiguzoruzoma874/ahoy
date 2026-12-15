import { describe, expect, it } from 'vitest';
import { FOUND_WEAPONS, WEAPON_FAMILIES, WEAPON_TIERS, weaponId } from '../mod/contract.js';
import { FISTS, FISTS_ID, weaponDef as lookupDef, NON_DAMAGE_STATS, WEAPONS, validateWeapon, validateWeaponTable, weaponsOfFamily } from './weapons.js';

describe('weapon table', () => {
  it('has 12 tiered weapons plus the Old Rusty Sword and the Old Rifle, all valid', () => {
    expect(Object.keys(WEAPONS)).toHaveLength(12 + FOUND_WEAPONS.length);
    expect(WEAPONS.old_rusty_sword).toMatchObject({ kind: 'melee', family: 'sword', comboLength: 1, blockStaminaCost: 8, parryWindowSec: 0.1, riposteMult: 1.1 });
    expect(WEAPONS.old_rifle).toMatchObject({ kind: 'ranged', family: 'rifle', damage: 55, attackInterval: 1.4, reach: 40, magazine: 1, reloadSec: 3.8, ammoItem: 'ammo_pistol' });
    expect(WEAPONS.old_rifle.damage).toBeGreaterThan(WEAPONS.deagle_t1.damage);
    expect(WEAPONS.old_rifle.reach).toBeGreaterThan(WEAPONS.deagle_t1.reach);
    expect(WEAPONS.old_rifle.attackInterval).toBeGreaterThan(WEAPONS.deagle_t1.attackInterval);
    expect(validateWeapon(WEAPONS.old_rifle)).toEqual([]);
    expect(WEAPON_FAMILIES).toEqual(['dagger', 'cutlass', 'deagle']);   // found families are never forgeable
    expect(validateWeaponTable()).toEqual([]);
    for (const f of WEAPON_FAMILIES) for (const t of WEAPON_TIERS) expect(WEAPONS[weaponId(f, t)].tier).toBe(t);
  });
  it('every tier step changes a non-damage stat, never lowers damage', () => {
    for (const f of WEAPON_FAMILIES) {
      const ws = weaponsOfFamily(f);
      for (let i = 1; i < 4; i++) {
        const changed = NON_DAMAGE_STATS.filter((k) => JSON.stringify(ws[i][k]) !== JSON.stringify(ws[i - 1][k]));
        expect(changed.length, `${ws[i].id}`).toBeGreaterThanOrEqual(2);
        expect(ws[i].damage).toBeGreaterThanOrEqual(ws[i - 1].damage);
      }
    }
  });
  it('keeps family identities', () => {
    const [d, c, g] = [WEAPONS.dagger_t1, WEAPONS.cutlass_t1, WEAPONS.deagle_t1];
    expect(d.attackInterval).toBeLessThan(c.attackInterval);
    expect(d.staminaCost).toBeLessThan(c.staminaCost);
    expect(d.reach).toBeLessThan(c.reach);
    expect(d.flankMult).toBeGreaterThan(c.flankMult);
    expect(d.stagger).toBeLessThan(c.stagger);
    expect(g.stagger).toBeGreaterThan(c.stagger);
    expect(g.magazine).toBeGreaterThan(0);
    expect(c.parryWindowSec).toBeGreaterThan(0);
    expect(d.parryWindowSec).toBe(0);
  });
  it('tier IV is gated, tier I is not; specialist ammo only at deagle IV', () => {
    expect(WEAPONS.cutlass_t1.upgrade).toEqual({ recipe: null, gate: null });
    expect(WEAPONS.cutlass_t4.upgrade.gate).toBeTruthy();
    expect(WEAPONS.deagle_t3.ammoKinds).toEqual(['standard']);
    expect(WEAPONS.deagle_t4.ammoKinds).toContain('piercing');
  });
  it('validator rejects bad data', () => {
    expect(validateWeapon({ ...WEAPONS.deagle_t1, magazine: 0 })).not.toEqual([]);
    expect(validateWeapon({ ...WEAPONS.cutlass_t1, critChance: 2 })).not.toEqual([]);
    expect(validateWeapon({ ...WEAPONS.dagger_t1, id: 'x' })).not.toEqual([]);
    expect(validateWeapon({ ...WEAPONS.dagger_t1, damage: NaN })).not.toEqual([]);
    expect(validateWeaponTable({ dagger_t1: WEAPONS.dagger_t1 }).length).toBeGreaterThan(0);
  });
});

describe('built-in fists', () => {
  it('are valid, outside WEAPONS, and the weakest, shortest, fastest, no pierce', () => {
    expect(validateWeapon(FISTS)).toEqual([]); expect(WEAPONS[FISTS_ID]).toBeUndefined(); expect(lookupDef(FISTS_ID)).toBe(FISTS);
    for (const w of Object.values(WEAPONS)) { expect(FISTS.damage).toBeLessThan(w.damage); expect(FISTS.reach).toBeLessThanOrEqual(w.reach); expect(FISTS.armorPierce).toBe(0); }
    expect(FISTS.blockStaminaCost).toBe(0);
  });
});
