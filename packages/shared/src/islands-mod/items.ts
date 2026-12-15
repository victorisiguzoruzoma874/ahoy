// Goal 5 (spec §20): item definitions and loot tables. Pure data + pure functions; no I/O.
// Extends the existing economy: items map onto the existing Cargo kinds where they are trade goods (cargoKind), so selling
// to a merchant reuses CARGO_VALUE / MERCHANT_SELL_MULT instead of a parallel currency.

import type { CargoKind } from '../types.js';
import type { ItemCategory, ItemId } from '../mod/contract.js';
import { WEAPON_FAMILIES, weaponId } from '../mod/contract.js';
import { VOYAGE } from '../voyage/config.js';
import { FOUND_SWORDS } from '../combat/found-weapons.js';

export type { ItemCategory } from '../mod/contract.js';

export interface ItemDef {
  id: ItemId;
  name: string;
  desc: string;
  category: ItemCategory;
  /** Max per stack (1 = unstackable). */
  stack: number;
  /** Gold when sold to a merchant (before MERCHANT_SELL_MULT). 0 = cannot be sold. */
  sell: number;
  /** Existing cargo kind this converts into when carried at sea, if any. */
  cargoKind?: CargoKind;
  /** Quest-protected: never sellable, droppable or consumable except by its quest (spec §20.2). */
  protected?: boolean;
  /** Persists through death/sinking (keys, relics, blueprints). */
  persistent?: boolean;
  /** Passive effect read by the rules while the relic is held (spec §18 boon). */
  effect?: { breathMult?: number; currentResist?: number };
}

const I = (d: ItemDef): ItemDef => d;
const WEAPON_NAMES = { dagger: "Rigger's Dirk", cutlass: 'Pitted Deck Cutlass', deagle: 'Salvaged Hand-Cannon' } as const;

export const ITEMS: readonly ItemDef[] = [
  // Food, supplies, tonics
  I({ id: 'ration', name: 'Ship Ration', desc: 'Hard biscuit and salt fish.', category: 'food', stack: 20, sell: 3 }),
  I({ id: 'healing_tonic', name: 'Healing Tonic', desc: 'Bitter herb tonic that knits wounds.', category: 'utility', stack: 10, sell: 8 }),
  I({ id: 'antivenom', name: 'Antivenom Draught', desc: 'Counters mire and reef venom.', category: 'utility', stack: 5, sell: 12 }),
  I({ id: 'lantern_oil', name: 'Lantern Oil', desc: 'Fuel for lanterns in wreck holds and caves.', category: 'food', stack: 10, sell: 4 }),
  I({ id: 'ammo_pistol', name: 'Pistol Rounds', desc: 'Ammunition for the Desert Eagle line.', category: 'ammo', stack: 60, sell: 1 }),
  I({ id: 'ammo_pistol_piercing', name: 'Piercing Pistol Rounds', desc: 'Armor-piercing rounds for the Sovereign\'s Deagle.', category: 'ammo', stack: 30, sell: 2 }),
  I({ id: 'ammo_pistol_shrapnel', name: 'Shrapnel Pistol Rounds', desc: 'Scatter rounds for the Sovereign\'s Deagle.', category: 'ammo', stack: 30, sell: 2 }),
  // Fish, forage, creature drops (merchants buy these)
  I({ id: 'reef_fish', name: 'Reef Fish', desc: 'A fresh catch.', category: 'food', stack: 20, sell: 4, cargoKind: 'fish' }),
  I({ id: 'herb_bundle', name: 'Herb Bundle', desc: 'Foraged medicinal herbs.', category: 'material', stack: 20, sell: 5 }),
  I({ id: 'crab_shell', name: 'Crab Shell', desc: 'Hard chitin plate from a shore crab.', category: 'creature_drop', stack: 20, sell: 6 }),
  I({ id: 'beast_hide', name: 'Beast Hide', desc: 'Tough hide from island beasts.', category: 'creature_drop', stack: 15, sell: 9 }),
  // Trophy drops that pay for the big swords (sold to merchants who buy creature drops): the harder the beast, the better the trophy.
  I({ id: 'croc_skin', name: 'Crocodile Skin', desc: 'A thick, scaled hide from a marsh crocodile.', category: 'creature_drop', stack: 10, sell: 60 }),
  I({ id: 'killer_croc_hide', name: 'Killer Croc Hide', desc: 'Armour-grade hide from a cave-guard brute.', category: 'creature_drop', stack: 5, sell: 240 }),
  I({ id: 'wolf_mane', name: 'Wolf Mane', desc: 'A thick grey ruff from a cove wolf.', category: 'creature_drop', stack: 10, sell: 70 }),
  I({ id: 'alpha_wolf_mane', name: 'Alpha Wolf Mane', desc: 'The silvered mane of a pack alpha.', category: 'creature_drop', stack: 5, sell: 200 }),
  I({ id: 'wolf_king_mane', name: 'Moonfang Mane', desc: 'The pale mane of the pack leader. Furriers pay dearly.', category: 'creature_drop', stack: 3, sell: 600 }),
  I({ id: 'tiger_fang', name: 'Tiger Fang', desc: 'A long curved fang from an island tiger.', category: 'creature_drop', stack: 10, sell: 90 }),
  I({ id: 'ghost_cloak', name: 'Ghost Cloak', desc: 'A shred of cold, shimmering shroud left by a restless ghost.', category: 'creature_drop', stack: 10, sell: 120 }),
  I({ id: 'wraith_shroud', name: 'Altar Shroud', desc: 'A heavy shroud from a ghost of the Hollow Altar.', category: 'creature_drop', stack: 5, sell: 320 }),
  I({ id: 'viper_fang', name: 'Viper Fang', desc: 'Venom-bearing fang.', category: 'creature_drop', stack: 15, sell: 11 }),
  // Salvage and crafting
  I({ id: 'scrap_iron', name: 'Scrap Iron', desc: 'Salvaged ironwork.', category: 'material', stack: 40, sell: 5, cargoKind: 'materials' }),
  I({ id: 'sailcloth', name: 'Torn Sailcloth', desc: 'Salvageable canvas.', category: 'material', stack: 30, sell: 4, cargoKind: 'materials' }),
  I({ id: 'tempered_steel', name: 'Tempered Steel', desc: 'Needed for Tier II+ blades.', category: 'material', stack: 20, sell: 18 }),
  I({ id: 'obsidian_shard', name: 'Obsidian Shard', desc: 'Glass-sharp volcanic rock.', category: 'material', stack: 20, sell: 20 }),
  I({ id: 'forge_ember', name: 'Forge Ember', desc: 'A coal that never cools. Tier III/IV crafting.', category: 'material', stack: 10, sell: 45 }),
  I({ id: 'trade_crate', name: 'Trade Crate', desc: 'Sealed cargo.', category: 'treasure', stack: 5, sell: 25, cargoKind: 'trade_goods' }),
  I({ id: 'gold_idol', name: 'Gold Idol', desc: 'Old and heavy.', category: 'treasure', stack: 3, sell: 120, cargoKind: 'treasure' }),
  // Tier-I weapons: owned weapons are items (combat reads them through LandProgress.weaponTiers). One per family,
  // never stackable, kept through death and sinking, not resellable (equipment, not cargo).
  I({ id: 'dagger_t1', name: WEAPON_NAMES.dagger, desc: 'A rigger\'s dirk. Quick, light, and best from behind.', category: 'weapon', stack: 1, sell: 0, persistent: true }),
  I({ id: 'cutlass_t1', name: WEAPON_NAMES.cutlass, desc: 'A pitted deck cutlass. Dependable, and it can guard.', category: 'weapon', stack: 1, sell: 0, persistent: true }),
  I({ id: 'deagle_t1', name: WEAPON_NAMES.deagle, desc: 'A salvaged hand-cannon. Slow, loud, and it needs pistol rounds.', category: 'weapon', stack: 1, sell: 0, persistent: true }),
  // Found weapon: single tier, no recipes or merchants. Kept through death and sinking like the tiered weapons.
  I({ id: 'old_rusty_sword', name: 'Old Rusty Sword', desc: 'Pitted and flaking, but the edge still bites. A slow, honest swing.', category: 'weapon', stack: 1, sell: 0, persistent: true }),
  I({ id: 'old_rifle', name: 'Old Rifle', desc: 'A long flintlock, older than the wreck it came from. Slow to load, but it carries far. Uses pistol rounds.', category: 'weapon', stack: 1, sell: 0, persistent: true }),
  // Found swords (combat/found-weapons.ts): bought, found in cave chests or dropped by bosses. One of each, kept through death and sinking.
  ...FOUND_SWORDS.map(w => I({ id: w.id, name: w.name, desc: w.desc, category: 'weapon', stack: 1, sell: 0, persistent: true })),
  // Weapon upgrade recipes: one per weapon id (names match combat/weapons.ts `upgrade.recipe`), permanent unlocks.
  ...WEAPON_FAMILIES.flatMap(f => [2, 3, 4].map(t => I({ id: `recipe_${weaponId(f, t as 2 | 3 | 4)}`, name: `Recipe: ${f} tier ${t}`, desc: `Lets a smith forge ${weaponId(f, t as 2 | 3 | 4)}.`, category: 'blueprint', stack: 1, sell: 0, persistent: true }))),
  // Saltborn Cay quest items proposed by Goal 3 (ahoy-fd); ids confirmed as-is.
  I({ id: 'salvage_scrap', name: 'Salvage Scrap', desc: 'Beach-combed wreck scrap for the dock repair.', category: 'material', stack: 30, sell: 3, cargoKind: 'materials' }),
  I({ id: 'driftwood', name: 'Driftwood', desc: 'Sound planks for repairs.', category: 'material', stack: 30, sell: 2 }),
  I({ id: 'crab_claw', name: 'Crab Claw', desc: 'A trophy claw from a shore crab.', category: 'creature_drop', stack: 20, sell: 7 }),
  I({ id: 'herb_sea_sage', name: 'Sea Sage', desc: 'Salt-loving herb for tonics.', category: 'material', stack: 20, sell: 6 }),
  I({ id: 'key_watchtower', name: 'Watchtower Key', desc: 'Opens the ruined watchtower door.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'chart_saltborn_next', name: 'Chart: Beyond the Cay', desc: 'A hand-drawn chart pointing to the next island.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  // Quest items, keys and relics (protected)
  I({ id: 'ship_rudder_pin', name: 'Brannock\'s Rudder Pin', desc: 'Lost in the wreck shallows.', category: 'quest', stack: 1, sell: 0, protected: true }),
  I({ id: 'wreck_manifest', name: 'Wreck Manifest', desc: 'A cargo manifest that names the captain\'s vault.', category: 'quest', stack: 1, sell: 0, protected: true }),
  I({ id: 'key_wreck_vault', name: 'Wreck Captain\'s Key', desc: 'Opens the sunken captain\'s vault.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'key_forge_gate', name: 'Cinder Seal', desc: 'Opens the forge ridge gate.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'relic_tide_charm', name: 'Tidecaller\'s Charm', desc: 'Passive: breath lasts a quarter longer and currents pull less.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true, effect: { breathMult: 1.25, currentResist: 0.5 } }),
  // Voyage loop (Tavern Guide chart-fragment chain): fragments, the assembled chart and one gear piece per faction.
  I({ id: 'chart_fragment_tide', name: 'Chart Fragment: Crescent Bay', desc: 'Half a torn chart. The compass rose points at Crescent Bay.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'chart_fragment_ember', name: 'Chart Fragment: Lone Palm', desc: 'A scorched chart scrap. It points at Lone Palm.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'chart_fragment_salt', name: 'Chart Fragment: Saltborn Cay', desc: 'A salt-stiffened scrap. It points back at Saltborn Cay.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'chart_fragment_storm', name: 'Chart Fragment: Rumour Rock', desc: 'A damp, ink-run scrap. It points at Rumour Rock.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'chart_voyage_assembled', name: 'The Whole Chart', desc: 'Four fragments joined. It points at the Sunken Anchorage off Sleeper\'s Isle.', category: 'quest', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'gear_tide_charm', name: 'Reaver\'s Tide Charm', desc: 'Opens the deep water at Sleeper\'s Isle to a diver.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'gear_ember_cannon', name: 'Ember Breaching Cannon', desc: 'A short cannon that can break the rock barrier at Rumour Rock.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'gear_saltborn_lantern', name: 'Salt-ward Lantern', desc: 'Shows the hidden ways around Saltborn Cay.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'gear_stormcaller_sail', name: 'Stormcaller\'s Sail', desc: 'A sail that lets a ship pass through storm walls.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  I({ id: 'hull_plating', name: 'Reinforced Hull Plating', desc: 'Wright Tolliver\'s work: every ship you launch has a stronger hull.', category: 'key_relic', stack: 1, sell: 0, protected: true, persistent: true }),
  // Voyage loop fishing economy (prices live in voyage/config.ts). Fish carry cargoKind 'fish' so every merchant that buys fish buys them.
  I({ id: 'fishing_rod', name: 'Fishing Rod', desc: 'A sturdy rod. Cast it at any fishing rack with bait on the hook.', category: 'utility', stack: 1, sell: 0, persistent: true }),
  I({ id: 'bait', name: 'Bait', desc: 'A pinch of bait. One goes on the hook per cast.', category: 'utility', stack: VOYAGE.fishing.baitStackMax, sell: 0 }),
  ...VOYAGE.fishing.fish.map(f => I({ id: f.id, name: f.name, desc: 'A fresh catch. The quartermaster pays by the fish.', category: 'food', stack: 30, sell: f.sell, cargoKind: 'fish' })),
];

export const ITEM_BY_ID: ReadonlyMap<string, ItemDef> = new Map(ITEMS.map(i => [i.id, i]));
export const itemById = (id: string): ItemDef | undefined => ITEM_BY_ID.get(id);

/** May this item be sold/dropped/consumed by the player? Protected items and unsellable items cannot. */
export function canSell(id: string): boolean {
  const it = ITEM_BY_ID.get(id);
  return !!it && !it.protected && it.sell > 0;
}

// ───────── Loot tables (spec §20.3) ─────────

export type LootSource = 'island' | 'zone' | 'enemy' | 'container' | 'quest' | 'boss';

export interface LootEntry { item: string; weight: number; min: number; max: number }
export interface LootTable {
  id: string;
  source: LootSource;
  /** Independent rolls on this table. */
  rolls: number;
  /** Chance (0..1) that a roll yields nothing. */
  nothing?: number;
  entries: LootEntry[];
  /** Always granted in addition (boss / quest rewards). */
  guaranteed?: { item: string; qty: number }[];
}

const E = (item: string, weight: number, min = 1, max = min): LootEntry => ({ item, weight, min, max });

export const LOOT_TABLES: readonly LootTable[] = [
  { id: 'container.crate', source: 'container', rolls: 1, nothing: 0.2, entries: [E('ration', 5, 1, 3), E('scrap_iron', 4, 1, 3), E('lantern_oil', 2), E('ammo_pistol', 3, 5, 15), E('healing_tonic', 1)] },
  { id: 'container.wreck_chest', source: 'container', rolls: 2, nothing: 0.1, entries: [E('scrap_iron', 5, 2, 5), E('sailcloth', 4, 1, 4), E('trade_crate', 2), E('tempered_steel', 1), E('gold_idol', 0.3)] },
  { id: 'zone.reef_shallows', source: 'zone', rolls: 1, nothing: 0.3, entries: [E('reef_fish', 6, 1, 3), E('herb_bundle', 2), E('crab_shell', 3)] },
  { id: 'enemy.shore_crab', source: 'enemy', rolls: 1, nothing: 0.4, entries: [E('crab_shell', 6), E('reef_fish', 1)] },
  { id: 'enemy.scavenger', source: 'enemy', rolls: 1, nothing: 0.35, entries: [E('scrap_iron', 4, 1, 2), E('sailcloth', 3), E('ration', 2), E('ammo_pistol', 2, 2, 6)] },
  { id: 'enemy.snake', source: 'enemy', rolls: 1, nothing: 0.6, entries: [E('viper_fang', 3), E('herb_bundle', 1)] },
  { id: 'enemy.boar', source: 'enemy', rolls: 1, nothing: 0.3, entries: [E('beast_hide', 5), E('ration', 3)] },
  { id: 'enemy.beast', source: 'enemy', rolls: 1, nothing: 0.35, entries: [E('beast_hide', 5), E('crab_claw', 2), E('reef_fish', 1)] },
  { id: 'enemy.brute', source: 'enemy', rolls: 1, nothing: 0.2, entries: [E('beast_hide', 3, 1, 2), E('tempered_steel', 2), E('scrap_iron', 3, 2, 3), E('healing_tonic', 1)] },
  { id: 'enemy.sentinel', source: 'enemy', rolls: 1, nothing: 0.3, entries: [E('obsidian_shard', 4), E('tempered_steel', 2), E('forge_ember', 0.3)] },
  { id: 'enemy.elite', source: 'enemy', rolls: 2, nothing: 0.25, entries: [E('tempered_steel', 3), E('obsidian_shard', 2), E('healing_tonic', 2), E('ammo_pistol', 3, 5, 12), E('gold_idol', 0.3), E('forge_ember', 0.2)] },
  { id: 'enemy.wreck_raider', source: 'enemy', rolls: 1, nothing: 0.25, entries: [E('ammo_pistol', 5, 3, 10), E('scrap_iron', 4, 1, 2), E('healing_tonic', 1)] },
  { id: 'enemy.ember_raider', source: 'enemy', rolls: 1, nothing: 0.3, entries: [E('obsidian_shard', 4), E('scrap_iron', 3), E('forge_ember', 0.4)] },
  { id: 'enemy.mire_stalker', source: 'enemy', rolls: 1, nothing: 0.3, entries: [E('beast_hide', 5), E('viper_fang', 3), E('antivenom', 0.5)] },
  { id: 'island.sleepers_isle', source: 'island', rolls: 1, nothing: 0.5, entries: [E('sailcloth', 3), E('scrap_iron', 3), E('herb_bundle', 2)] },
  { id: 'island.rumour_rock', source: 'island', rolls: 1, nothing: 0.5, entries: [E('obsidian_shard', 3), E('tempered_steel', 1), E('herb_bundle', 2)] },
  { id: 'enemy.rumour_wraith', source: 'enemy', rolls: 1, nothing: 0.5, entries: [E('ghost_cloak', 3), E('herb_bundle', 3), E('lantern_oil', 2), E('obsidian_shard', 1)] },
  { id: 'enemy.wraith_guard', source: 'enemy', rolls: 2, nothing: 0.25, entries: [E('ghost_cloak', 5), E('obsidian_shard', 2), E('healing_tonic', 1)] },
  { id: 'enemy.wraith_cave', source: 'enemy', rolls: 2, nothing: 0.15, entries: [E('wraith_shroud', 3), E('ghost_cloak', 4), E('obsidian_shard', 2), E('gold_idol', 0.4)] },
  { id: 'enemy.tiger', source: 'enemy', rolls: 1, nothing: 0.35, entries: [E('tiger_fang', 4), E('beast_hide', 4, 1, 2), E('ration', 1)] },
  { id: 'enemy.hushwater_croc', source: 'enemy', rolls: 1, nothing: 0.3, entries: [E('croc_skin', 6), E('beast_hide', 2), E('crab_claw', 1), E('reef_fish', 2), E('viper_fang', 1)] },
  { id: 'enemy.hushwater_croc_guard', source: 'enemy', rolls: 2, nothing: 0.15, entries: [E('killer_croc_hide', 5), E('croc_skin', 4, 1, 2), E('tempered_steel', 3), E('healing_tonic', 2), E('scrap_iron', 3, 2, 3), E('gold_idol', 0.6)] },
  { id: 'enemy.chimp', source: 'enemy', rolls: 1, nothing: 0.5, entries: [E('beast_hide', 4), E('herb_bundle', 3), E('ration', 2)] },
  { id: 'enemy.wolf', source: 'enemy', rolls: 1, nothing: 0.35, entries: [E('wolf_mane', 5), E('beast_hide', 3, 1, 2), E('ration', 2), E('herb_bundle', 2)] },
  { id: 'enemy.wolf_alpha', source: 'enemy', rolls: 1, nothing: 0.2, entries: [E('alpha_wolf_mane', 5), E('wolf_mane', 3), E('beast_hide', 3, 1, 2), E('healing_tonic', 1)] },
  { id: 'enemy.wolf_leader', source: 'enemy', rolls: 2, nothing: 0.05, entries: [E('wolf_king_mane', 4), E('alpha_wolf_mane', 4, 1, 2), E('beast_hide', 5, 2, 4), E('tempered_steel', 3, 1, 2), E('healing_tonic', 2), E('gold_idol', 2)],
    guaranteed: [{ item: 'beast_hide', qty: 3 }] },
  { id: 'enemy.gorilla', source: 'enemy', rolls: 1, nothing: 0.35, entries: [E('beast_hide', 5, 1, 2), E('herb_bundle', 2), E('healing_tonic', 1), E('ration', 2)] },
  { id: 'boss.gorilla_king', source: 'boss', rolls: 3, nothing: 0.05, entries: [E('beast_hide', 4, 2, 4), E('tempered_steel', 3, 1, 3), E('obsidian_shard', 2, 1, 3), E('gold_idol', 2), E('forge_ember', 1), E('healing_tonic', 2, 1, 2)],
    guaranteed: [{ item: 'narukami', qty: 1 }, { item: 'beast_hide', qty: 3 }, { item: 'healing_tonic', qty: 3 }] },
  { id: 'quest.fetch_rudder_pin', source: 'quest', rolls: 0, entries: [], guaranteed: [{ item: 'wreck_manifest', qty: 1 }, { item: 'healing_tonic', qty: 2 }] },
  { id: 'boss.wreck_captain', source: 'boss', rolls: 3, entries: [E('tempered_steel', 4, 2, 4), E('gold_idol', 2), E('forge_ember', 1), E('trade_crate', 3, 1, 2)],
    guaranteed: [{ item: 'bakufu', qty: 1 }, { item: 'key_wreck_vault', qty: 1 }, { item: 'key_forge_gate', qty: 1 }, { item: 'relic_tide_charm', qty: 1 }, ...WEAPON_FAMILIES.map(f => ({ item: `recipe_${weaponId(f, 2)}`, qty: 1 }))] },
  { id: 'boss.blackwing_empress', source: 'boss', rolls: 2, nothing: 0.1, entries: [E('obsidian_shard', 4, 2, 4), E('tempered_steel', 3, 1, 3), E('forge_ember', 1), E('gold_idol', 2), E('healing_tonic', 2, 1, 2)],
    guaranteed: [{ item: 'sword_of_victory', qty: 1 }, { item: 'healing_tonic', qty: 3 }] },
  { id: 'boss.killer_croc', source: 'boss', rolls: 3, nothing: 0.05, entries: [E('beast_hide', 4, 2, 4), E('tempered_steel', 4, 2, 4), E('obsidian_shard', 2, 1, 3), E('gold_idol', 2), E('forge_ember', 1), E('healing_tonic', 2, 1, 2)],
    guaranteed: [{ item: 'mistsplitter', qty: 1 }, { item: 'beast_hide', qty: 3 }, { item: 'healing_tonic', qty: 3 }] },
  { id: 'boss.moonfang', source: 'boss', rolls: 3, nothing: 0.05, entries: [E('tempered_steel', 5, 2, 4), E('obsidian_shard', 4, 1, 3), E('beast_hide', 3, 1, 2), E('gold_idol', 3), E('healing_tonic', 2, 1, 2)],
    guaranteed: [{ item: 'obsidian_great_sword', qty: 1 }, { item: 'beast_hide', qty: 2 }, { item: 'healing_tonic', qty: 3 }] },
];

export const LOOT_BY_ID: ReadonlyMap<string, LootTable> = new Map(LOOT_TABLES.map(t => [t.id, t]));

/** Roll a table with an injected RNG (0..1), so it is deterministic in tests and server-authoritative in play. */
export function rollLoot(tableId: string, rng: () => number): { item: string; qty: number }[] {
  const t = LOOT_BY_ID.get(tableId);
  if (!t) return [];
  const out = new Map<string, number>();
  const add = (item: string, qty: number) => out.set(item, (out.get(item) ?? 0) + qty);
  const total = t.entries.reduce((s, e) => s + e.weight, 0);
  for (let r = 0; r < t.rolls && total > 0; r++) {
    if (rng() < (t.nothing ?? 0)) continue;
    let pick = rng() * total;
    for (const e of t.entries) {
      pick -= e.weight;
      if (pick <= 0) { add(e.item, e.min + Math.floor(rng() * (e.max - e.min + 1))); break; }
    }
  }
  for (const g of t.guaranteed ?? []) add(g.item, g.qty);
  // Respect stack limits per grant.
  return [...out].map(([item, qty]) => ({ item, qty: Math.min(qty, ITEM_BY_ID.get(item)?.stack ?? qty) }));
}

/** Data validation: returns a list of problems (empty = valid). Used by tests and at server start. */
export function validateItemData(): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const i of ITEMS) {
    if (ids.has(i.id)) errs.push(`duplicate item ${i.id}`);
    ids.add(i.id);
    if (i.stack < 1) errs.push(`${i.id}: stack < 1`);
    if (i.sell < 0) errs.push(`${i.id}: negative sell`);
    if (i.protected && i.sell !== 0) errs.push(`${i.id}: protected items must not be sellable`);
    if ((i.category === 'quest' || i.category === 'key_relic') && !i.protected) errs.push(`${i.id}: ${i.category} must be protected`);
  }
  const tids = new Set<string>();
  for (const t of LOOT_TABLES) {
    if (tids.has(t.id)) errs.push(`duplicate loot table ${t.id}`);
    tids.add(t.id);
    for (const e of t.entries) {
      if (!ids.has(e.item)) errs.push(`${t.id}: unknown item ${e.item}`);
      if (e.weight <= 0 || e.min < 1 || e.max < e.min) errs.push(`${t.id}: bad entry ${e.item}`);
    }
    for (const g of t.guaranteed ?? []) if (!ids.has(g.item)) errs.push(`${t.id}: unknown guaranteed item ${g.item}`);
    if (t.source !== 'quest' && t.source !== 'boss' && t.entries.length === 0) errs.push(`${t.id}: empty`);
    if (t.entries.some(e => ITEM_BY_ID.get(e.item)?.protected)) errs.push(`${t.id}: random entries must not include protected items`);
  }
  return errs;
}
