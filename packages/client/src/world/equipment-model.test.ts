import { FOUND_WEAPONS } from '@ahoy/shared';
import { describe, expect, it } from 'vitest';
import { emptyLandProgress, type LandProgress } from '@ahoy/shared';
import { slotCards } from './equipment-model';

const p = (o: Partial<LandProgress> = {}): LandProgress => ({ ...emptyLandProgress(), ...o });

describe('equipment panel model', () => {
  it('shows every slot when nothing is owned, as empty, with real ways to fill it and nothing to equip', () => {
    const c = slotCards(p(), 1, null);
    expect(c.slice(0, 3).map((x) => [x.family, x.state, x.badge])).toEqual([['dagger', 'empty', 'Empty'], ['cutlass', 'empty', 'Empty'], ['deagle', 'empty', 'Empty']]);
    expect(c.slice(3).every((x) => x.state === 'locked' && x.badge === 'Locked')).toBe(true); expect(c.length).toBe(3 + FOUND_WEAPONS.length);
    for (const x of c.filter((y) => y.family !== 'sword' && y.family !== 'rifle')) { expect(x.equip).toBeNull(); expect(x.weapon).toBeNull(); expect(x.sources.length).toBeGreaterThan(0); expect(x.title).toBe('Nothing equipped'); }
    expect(c[0].sources.some((s) => s.startsWith('Mission:'))).toBe(true);
    expect(c[0].sources.some((s) => s.startsWith('Buy from Net Landing Trader'))).toBe(true);
    expect(c[2].sources.join(' ')).toContain('Needs level');
  });
  it('distinguishes equipped, owned (equippable) and empty; equipping the live selection wins over a stale save', () => {
    const own = p({ items: { dagger_t1: 1, cutlass_t1: 1 }, weaponTiers: { dagger: 1, cutlass: 1 }, equipped: 'dagger_t1' });
    expect(slotCards(own, 1, null).map((x) => x.state)).toEqual(['equipped', 'owned', 'empty', ...FOUND_WEAPONS.map(() => 'locked')]);
    const live = slotCards(own, 1, 'cutlass_t1');
    expect(live.map((x) => x.state)).toEqual(['owned', 'equipped', 'empty', ...FOUND_WEAPONS.map(() => 'locked')]);
    expect(live[0].equip).toBe('dagger_t1'); expect(live[1].equip).toBeNull();
    expect(live[0].title).toBe("Rigger's Dirk");
  });
  it('lists no fake entries: an owned weapon appears once, in its own slot only', () => {
    const c = slotCards(p({ items: { deagle_t1: 1 }, weaponTiers: { deagle: 1 } }), 5, null);
    expect(c.filter((x) => x.weapon).map((x) => x.weapon)).toEqual(['deagle_t1']);
    expect(c[2].sources).toEqual([]);
  });
  it('the Old Rusty Sword gets its own slot, shown once owned and equippable', () => {
    const c = slotCards(p({ items: { old_rusty_sword: 1 } }), 1, null);
    const sword = c.find((x) => x.family === 'sword')!;
    expect(sword).toMatchObject({ state: 'owned', title: 'Old Rusty Sword', equip: 'old_rusty_sword' });
    expect(sword.detail).toContain('12 dmg');
    const rifle = slotCards(p({ items: { old_rifle: 1 } }), 1, null).find((x) => x.family === 'rifle')!;
    expect(rifle).toMatchObject({ state: 'owned', title: 'Old Rifle', equip: 'old_rifle' });
    expect(rifle.detail).toContain('1 rounds');
    expect(slotCards(p({ items: { old_rusty_sword: 1 }, equipped: 'old_rusty_sword' }), 1, null).find((x) => x.family === 'sword')!.state).toBe('equipped');
  });
});
