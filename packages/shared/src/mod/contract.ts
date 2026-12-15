/**
 * Cross-goal contract for the island-exploration upgrade (docs/MOD-TASKS.md).
 * Primitives only: each goal owns its own data files and imports these ids.
 * Additive; do not change existing fields without telling ahoy-2c.
 */

/** Stable string ids. Format: lowercase snake_case, namespaced by domain prefix. */
export type ItemId = string;     // e.g. 'scrap_iron', 'key_watchtower'
export type QuestId = string;    // e.g. 'q_saltborn_net_landing'
export type NpcId = string;      // e.g. 'npc_harbor_master'
export type WeaponId = string;   // e.g. 'dagger_t1', 'cutlass_t3', 'deagle_t2'
export type EnemyArchetypeId = string; // scavenger|raider|stalker|ranged|brute|sentinel|beast|elite
export type ZoneId = string;     // e.g. 'saltborn_cove'
export type WorldFlagId = string; // e.g. 'flag_net_landing_dock_repaired'

export const WEAPON_FAMILIES = ['dagger', 'cutlass', 'deagle'] as const;
export type WeaponFamily = typeof WEAPON_FAMILIES[number];
export const WEAPON_TIERS = [1, 2, 3, 4] as const;
export type WeaponTier = typeof WEAPON_TIERS[number];
/** Weapon ids follow `${family}_t${tier}`. */
export const weaponId = (f: WeaponFamily, t: WeaponTier): WeaponId => `${f}_t${t}`;

/** Single-tier weapons found through exploration (not forgeable: no tiers, recipes or merchants). One slot family each. */
export const FOUND_WEAPONS = [
  'old_rusty_sword', 'old_rifle',
  // Bought from merchants
  'dull_blade', 'cool_steel', 'katana', 'great_sword',
  // Found in caves
  'boreas', 'lions_roar', 'freedom_sworn', 'prototype_rancour',
  // Dropped by bosses
  'bakufu', 'narukami', 'mistsplitter', 'sword_of_victory', 'obsidian_great_sword',
] as const;
export type FoundWeaponId = typeof FOUND_WEAPONS[number];
export const isFoundWeapon = (id: string): id is FoundWeaponId => (FOUND_WEAPONS as readonly string[]).includes(id);
/** Equipment slot family: the forgeable families plus 'sword' (the Old Rusty Sword) and 'rifle' (the Old Rifle). */
export type WeaponSlotFamily = WeaponFamily | 'sword' | 'rifle' | 'fists';

export const ENEMY_ARCHETYPES = ['scavenger', 'raider', 'stalker', 'ranged', 'brute', 'sentinel', 'beast', 'elite', 'snake', 'boar', 'wraith', 'croc', 'croc_brute', 'chimp', 'gorilla', 'silverback', 'wolf_lesser', 'wolf', 'wolf_boss', 'tiger'] as const;

export type ItemCategory = 'weapon' | 'ammo' | 'food' | 'utility' | 'material' | 'creature_drop'
  | 'quest' | 'key_relic' | 'treasure' | 'blueprint';

/** Quantified item reference used by rewards, costs, loot and requirements. */
export interface ItemStack { item: ItemId; qty: number }

/** Reward bundle shared by quests, bosses and loot. Gold reuses the existing profile gold. */
export interface RewardBundle { gold?: number; items?: ItemStack[]; flags?: WorldFlagId[]; unlocks?: string[] }

/**
 * Per-player persistent progression (stored on the profile; server-authoritative).
 * Grants are idempotent: a reward id may be claimed once per player.
 */
export interface LandProgress {
  version: 1;
  /** questId -> state */
  quests: Record<QuestId, 'active' | 'completed' | 'claimed' | 'failed'>;
  /** questId -> objective index progress counters */
  objectives: Record<QuestId, number[]>;
  items: Record<ItemId, number>;
  weaponTiers: Partial<Record<WeaponFamily, WeaponTier>>;
  equipped?: WeaponId;
  flags: WorldFlagId[];
  claimedRewards: string[];
}
export const emptyLandProgress = (): LandProgress =>
  ({ version: 1, quests: {}, objectives: {}, items: {}, weaponTiers: {}, flags: [], claimedRewards: [] });

/** Shared (all-player) island state, persisted in the checkpoint. */
export interface IslandWorldState { version: 1; flags: WorldFlagId[]; clearedEncounters: string[] }
export const emptyIslandWorldState = (): IslandWorldState => ({ version: 1, flags: [], clearedEncounters: [] });
