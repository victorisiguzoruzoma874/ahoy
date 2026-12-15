import { describe, expect, it } from 'vitest';
import { FOUND_WEAPONS } from './mod/contract.js';
import { FOUND_SWORDS } from './combat/found-weapons.js';
import { WEAPONS, validateWeaponTable } from './combat/weapons.js';
import { ITEM_BY_ID, LOOT_TABLES } from './islands-mod/items.js';
import { MERCHANTS } from './islands-mod/merchants.js';
import { CAVE_WEAPON_CHESTS } from './caves.js';
import { tigerSpawnPlan } from './tiger-spawns.js';
import { ENEMIES, validateEnemyTable } from './combat/enemies.js';

const price = (id: string): number => Math.min(...MERCHANTS.flatMap(m => m.stock.filter(l => l.item === id).map(l => l.price)));
describe('found swords', () => {
  it('are all valid weapons and items, listed in FOUND_WEAPONS', () => {
    expect(validateWeaponTable()).toEqual([]);
    for (const f of FOUND_SWORDS) { expect(FOUND_WEAPONS).toContain(f.id); expect(WEAPONS[f.id]!.damage).toBe(f.damage); expect(ITEM_BY_ID.get(f.id)?.category).toBe('weapon'); }
    expect(FOUND_WEAPONS.length).toBe(2 + FOUND_SWORDS.length);
  });
  it('deal more damage the better they are: merchant < cave < boss, and all beat the starter sword', () => {
    const best = (s: string) => Math.max(...FOUND_SWORDS.filter(f => f.source === s && !/great/.test(f.id)).map(f => f.damage)), worst = (s: string) => Math.min(...FOUND_SWORDS.filter(f => f.source === s && !/great/.test(f.id)).map(f => f.damage));
    expect(worst('merchant')).toBeGreaterThan(WEAPONS.old_rusty_sword!.damage);
    expect(worst('cave')).toBeGreaterThan(best('merchant')); expect(worst('boss')).toBeGreaterThan(best('cave'));
  });
  it('every sword can be had: merchants, cave chests or boss rewards; the top swords cost 2000-5000 gold', () => {
    for (const f of FOUND_SWORDS) {
      if (f.source === 'merchant' || f.damage >= 36) expect(Number.isFinite(price(f.id)), f.id).toBe(true);
      if (f.source === 'cave') expect(Object.values(CAVE_WEAPON_CHESTS)).toContain(f.id);
      if (f.source === 'boss') expect(LOOT_TABLES.some(t => t.source === 'boss' && t.guaranteed?.some(g => g.item === f.id)), f.id).toBe(true);
    }
    for (const f of FOUND_SWORDS.filter(s => s.damage >= 36)) { expect(price(f.id)).toBeGreaterThanOrEqual(2000); expect(price(f.id)).toBeLessThanOrEqual(5000); }
    const ps = FOUND_SWORDS.filter(s => s.damage >= 36 && s.id !== 'great_sword').sort((a, b) => a.damage - b.damage).map(s => price(s.id));
    expect(ps).toEqual([...ps].sort((a, b) => a - b));
  });
});
describe('trophy loot and tigers', () => {
  it('the trophies sell for good gold and drop from the right beasts', () => {
    for (const [item, table] of [['croc_skin', 'enemy.hushwater_croc'], ['wolf_mane', 'enemy.wolf'], ['tiger_fang', 'enemy.tiger'], ['ghost_cloak', 'enemy.rumour_wraith']] as const) {
      expect(ITEM_BY_ID.get(item)!.sell).toBeGreaterThanOrEqual(60);
      expect(LOOT_TABLES.find(t => t.id === table)!.entries.some(e => e.item === item), item).toBe(true);
    }
  });
  it('tigers are easy, bite back, and stand on every island but Whisper Steps', () => {
    const t = ENEMIES.tiger!;
    expect(validateEnemyTable()).toEqual([]);
    expect(t.hp).toBeLessThan(ENEMIES.wolf!.hp); expect(t.attacks.length).toBeGreaterThan(0);
    const plan = tigerSpawnPlan();
    expect(plan.length).toBeGreaterThan(5); expect(plan.some(p => p.island === 'rumour_rock')).toBe(false);
    expect(new Set(plan.map(p => p.id)).size).toBe(plan.length);
  });
});
