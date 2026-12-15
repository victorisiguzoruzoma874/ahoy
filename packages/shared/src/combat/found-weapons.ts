// The found swords: single-tier weapons that are bought, looted from cave chests or dropped by bosses (no forge, no recipes).
// One table; weapons.ts builds the WeaponDefs, items.ts the items, merchants.ts / items.ts (boss loot) / caves.ts say where each can be had.
// The better the sword the more damage it deals: the ladder is merchant < cave < boss, and every sword beats the starter Old Rusty Sword (12) and
// stays below the long guns (45+). Heavier swords swing slower (`attackInterval`) and reach further.
import type { ItemId } from '../mod/contract.js';

export type FoundSwordSource = 'merchant' | 'cave' | 'boss';
export interface FoundSwordSpec {
  id: ItemId; name: string; desc: string; source: FoundSwordSource;
  damage: number; attackInterval: number; reach: number; arc: number; staminaCost: number; stagger: number; knockback: number;
  critChance: number; critMult: number; comboLength: number;
}

const S = (source: FoundSwordSource, id: string, name: string, desc: string, damage: number, o: Partial<FoundSwordSpec> = {}): FoundSwordSpec => ({
  id, name, desc, source, damage, attackInterval: 0.6, reach: 1.9, arc: 1.2, staminaCost: 12, stagger: 3, knockback: 0.7, critChance: 0.06, critMult: 1.6, comboLength: 2, ...o,
});

export const FOUND_SWORDS: readonly FoundSwordSpec[] = [
  // Merchants: a clear step up from the Old Rusty Sword.
  S('merchant', 'dull_blade', 'Dull Blade', 'Plain, heavy steel with the edge worn flat. Honest and cheap.', 15, { attackInterval: 0.62 }),
  S('merchant', 'cool_steel', 'Cool Steel', 'A well-kept blade with a pale, cold shine.', 18, { attackInterval: 0.58, reach: 1.95, critChance: 0.07 }),
  S('merchant', 'katana', 'Katana', 'A curved single-edged blade: fast, and it finds the gaps.', 21, { attackInterval: 0.46, reach: 2.0, comboLength: 3, critChance: 0.12, critMult: 1.8 }),
  S('merchant', 'great_sword', 'Great Sword', 'A two-handed slab of steel. Slow to swing, and it staggers anything it hits.', 46, { attackInterval: 0.95, reach: 2.5, arc: 1.5, staminaCost: 20, stagger: 8, knockback: 1.6, comboLength: 2, critMult: 1.8 }),
  // Caves: rare finds in the chests.
  S('cave', 'boreas', 'Boreas', 'A north-wind blade, edged with frost. It sings as it cuts.', 24, { attackInterval: 0.56, reach: 2.0, critChance: 0.08 }),
  S('cave', 'lions_roar', "Lion's Roar", 'A broad, gilded sword with a lion on the guard.', 27, { attackInterval: 0.6, reach: 2.0, stagger: 4, knockback: 0.9 }),
  S('cave', 'freedom_sworn', 'Freedom-Sworn', 'An old oath-blade, bright as the day it was forged.', 30, { attackInterval: 0.54, reach: 2.1, comboLength: 3, critChance: 0.1 }),
  S('cave', 'prototype_rancour', 'Prototype Rancour', 'A first-of-its-kind blade, ground down by its own grudge. It bites deep.', 33, { attackInterval: 0.58, reach: 2.1, stagger: 4, critChance: 0.1, critMult: 1.8 }),
  // Bosses: the best weapons in the game, one for each island boss.
  S('boss', 'bakufu', 'Bakufu', "The Wreck Captain's thunder-forged sword.", 36, { attackInterval: 0.6, reach: 2.2, stagger: 5, knockback: 1.1, comboLength: 3, critChance: 0.1, critMult: 1.8 }),
  S('boss', 'narukami', 'Narukami', "A storm-bright blade taken from the Gorilla King's hoard.", 40, { attackInterval: 0.52, reach: 2.2, stagger: 5, comboLength: 3, critChance: 0.12, critMult: 1.9 }),
  S('boss', 'mistsplitter', 'Mistsplitter Reforged', "Gorgath's trophy: a sword that cuts through the waterfall's mist.", 44, { attackInterval: 0.55, reach: 2.3, stagger: 6, knockback: 1.2, comboLength: 4, critChance: 0.14, critMult: 1.9 }),
  S('boss', 'sword_of_victory', 'Sword of Victory', "The Blackwing Empress's blade. Nothing that holds it has lost.", 50, { attackInterval: 0.58, reach: 2.4, arc: 1.4, stagger: 7, knockback: 1.4, comboLength: 4, critChance: 0.15, critMult: 2 }),
  S('boss', 'obsidian_great_sword', 'Obsidian Great Sword', "Moonfang's black two-hander. Slow, and nothing stands up to it.", 62, { attackInterval: 0.95, reach: 2.6, arc: 1.5, staminaCost: 22, stagger: 10, knockback: 2.0, comboLength: 2, critChance: 0.15, critMult: 2.1 }),
];
