// Goal 5 (spec §13.1-2, §11 upgrades): island merchants. Pure + data-driven. Gold and banked materials use the EXISTING profile
// currency; item counts live in LandProgress.items (contract). The server calls these functions to validate and apply.

import type { ItemId, LandProgress, WeaponFamily, WeaponTier } from '../mod/contract.js';
import { WEAPON_FAMILIES, weaponId } from '../mod/contract.js';
import type { WorldFlagId } from '../mod/contract.js';
import { MERCHANT_SELL_MULT, WEAPON_ECONOMY } from '../balance.js';
import { ITEM_BY_ID, canSell } from './items.js';
import { VOYAGE } from '../voyage/config.js';

/** What a player must have achieved before a stock line appears (spec §13.2: no late gear at the first merchant). */
export interface Unlock {
  /** World flags (contract WorldFlagId) that must all be set. */
  flags?: string[];
  /** Items that must be held (keys/relics/blueprints). */
  items?: ItemId[];
  /** Minimum weapon tier owned in any family. */
  minTier?: WeaponTier;
  /** Minimum player level / reputation (existing profile fields). */
  level?: number;
  reputation?: number;
}

export interface StockLine {
  item: ItemId;
  /** Gold price per unit. */
  price: number;
  /** Units restocked to this level each restock. */
  stock: number;
  unlock?: Unlock;
}

export interface MerchantDef {
  id: string;
  islandId: string;
  name: string;
  /** Buys item categories in addition to cargo (spec §13.1). */
  buys: ('fish' | 'forage' | 'creature_drop' | 'material' | 'treasure')[];
  /** Offers weapon upgrades up to this tier (higher tiers sit at later merchants). */
  upgradeCeiling: WeaponTier;
  stock: StockLine[];
}

const L = (item: ItemId, price: number, stock: number, unlock?: Unlock): StockLine => ({ item, price, stock, unlock });
/** A tier-I weapon line: one per player (single-stack items are never rationed; 'already owned' stops repeats). */
const W = (family: WeaponFamily, unlock?: Unlock): StockLine => L(weaponId(family, 1), WEAPON_ECONOMY.price[family], 1, unlock);

export const MERCHANTS: readonly MerchantDef[] = [
  { id: 'merch_saltborn', islandId: 'saltborn_cay', name: 'Net Landing Trader', buys: ['fish', 'forage', 'creature_drop', 'material'], upgradeCeiling: 2,
    stock: [W('dagger'), W('cutlass'), L('dull_blade', 150, 1), L('cool_steel', 400, 1, { level: 2 }), L('ration', 5, 20), L('ammo_pistol', 2, 60), L('healing_tonic', 14, 6), L('lantern_oil', 6, 6), L('scrap_iron', 9, 15, { level: 2 }),
      ...WEAPON_FAMILIES.map(f => L(`recipe_${weaponId(f, 2)}`, 150, 1, { level: 3 }))] },
  { id: 'merch_sleepers', islandId: 'sleepers_isle', name: 'Wreck Broker', buys: ['material', 'treasure', 'creature_drop'], upgradeCeiling: 3,
    stock: [L('ration', 5, 10), L('ammo_pistol', 2, 40), L('healing_tonic', 14, 4), L('tempered_steel', 40, 4, { flags: ['flag_wreck_captain_down'] }),
      ...WEAPON_FAMILIES.map(f => L(`recipe_${weaponId(f, 3)}`, 400, 1, { flags: ['flag_wreck_captain_down'], items: [`recipe_${weaponId(f, 2)}`] }))] },
  { id: 'merch_rumour', islandId: 'rumour_rock', name: 'Forge Factor', buys: ['material', 'creature_drop', 'treasure'], upgradeCeiling: 4,
    stock: [L('great_sword', 2000, 1, { level: 5 }), L('bakufu', 2400, 1, { level: 6 }), L('narukami', 3000, 1, { level: 7 }), L('mistsplitter', 3800, 1, { level: 8 }), L('sword_of_victory', 4500, 1, { level: 9 }), L('obsidian_great_sword', 5000, 1, { level: 10 }),
      L('healing_tonic', 14, 4), L('antivenom', 22, 3), L('obsidian_shard', 36, 6, { minTier: 2 }),
      L('forge_ember', 120, 2, { minTier: 3 }),
      L('ammo_pistol_piercing', 6, 30, { minTier: 4 }), L('ammo_pistol_shrapnel', 6, 30, { minTier: 4 }),
      ...WEAPON_FAMILIES.map(f => L(`recipe_${weaponId(f, 4)}`, 900, 1, { items: [`recipe_${weaponId(f, 3)}`, 'key_forge_gate'] }))] },
  // Voyage loop: Old Marrow sells the rod and bait; Quartermaster Vess buys fish. Both stand at Net Landing on Saltborn Cay.
  { id: 'merch_fisher', islandId: 'saltborn_cay', name: 'Old Marrow\'s Tackle', buys: [], upgradeCeiling: 1,
    stock: [L('fishing_rod', VOYAGE.fishing.rodPrice, 1), L('bait', VOYAGE.fishing.baitPrice, VOYAGE.fishing.baitStock)] },
  { id: 'merch_quartermaster', islandId: 'saltborn_cay', name: 'Quartermaster Vess\'s Counter', buys: ['fish'], upgradeCeiling: 1,
    stock: [L('ration', 5, 20)] },
  { id: 'merch_lonepalm', islandId: 'lone_palm', name: 'Pearl Diver\'s Stall', buys: ['fish', 'forage', 'treasure'], upgradeCeiling: 1,
    stock: [W('dagger'), L('katana', 900, 1, { level: 3 }), L('ration', 5, 10), L('herb_bundle', 8, 8), L('lantern_oil', 6, 4)] },
  { id: 'merch_crescent', islandId: 'crescent_bay', name: 'Bay Chandler', buys: ['fish', 'forage', 'creature_drop'], upgradeCeiling: 2,
    stock: [W('deagle', { level: WEAPON_ECONOMY.deagleMinLevel }), L('ration', 5, 12), L('ammo_pistol', 2, 40), L('healing_tonic', 14, 4), L('sailcloth', 7, 12)] },
];

/** `dagger_t2` -> 2 / 'dagger'; undefined for anything that is not a weapon id. */
export const weaponTierOf = (id: string): number | undefined => { const m = /^(dagger|cutlass|deagle)_t([1-4])$/.exec(id); return m ? Number(m[2]) : undefined; };
export const weaponFamilyOf = (id: string): string | undefined => /^(dagger|cutlass|deagle)_t[1-4]$/.exec(id)?.[1];

export const merchantById = (id: string): MerchantDef | undefined => MERCHANTS.find(m => m.id === id);

/** Player facts a merchant judges. The server fills this from the profile + LandProgress. */
export interface BuyerCtx { gold: number; materials: number; level: number; reputation: number; land: LandProgress }

/** Single-stack persistent unlocks (recipes) have unlimited supply per player; the already-owned guard stops repeats. */
export const isUnlimitedLine = (item: ItemId): boolean => { const d = ITEM_BY_ID.get(item); return !!d && d.persistent === true && d.stack === 1; };

export function unlockMet(u: Unlock | undefined, c: BuyerCtx): boolean {
  if (!u) return true;
  if (u.flags?.some(f => !c.land.flags.includes(f))) return false;
  if (u.items?.some(i => (c.land.items[i] ?? 0) < 1)) return false;
  if (u.minTier && Math.max(0, ...Object.values(c.land.weaponTiers).map(t => t ?? 0)) < u.minTier) return false;
  if (u.level && c.level < u.level) return false;
  if (u.reputation && c.reputation < u.reputation) return false;
  return true;
}

/** Stock the player may currently see/buy. */
export function visibleStock(m: MerchantDef, c: BuyerCtx): StockLine[] { return m.stock.filter(l => unlockMet(l.unlock, c)); }

export type TxResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Validate a purchase and return the new state. `remaining` is the merchant's current units of that line. */
export function buyItem(m: MerchantDef, item: ItemId, qty: number, remaining: number, c: BuyerCtx): TxResult<{ gold: number; land: LandProgress; remaining: number }> {
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return { ok: false, reason: 'bad quantity' };
  const line = m.stock.find(l => l.item === item);
  if (!line || !unlockMet(line.unlock, c)) return { ok: false, reason: 'not for sale' };
  const def = ITEM_BY_ID.get(item);
  if (!def) return { ok: false, reason: 'unknown item' };
  // Permanent per-player unlocks (recipes, blueprints) are never rationed: one player's purchase must not lock out others.
  const unlimited = isUnlimitedLine(item);
  if (!unlimited && qty > remaining) return { ok: false, reason: 'out of stock' };
  const have = c.land.items[item] ?? 0;
  if (def.stack === 1 && have >= 1) return { ok: false, reason: 'already owned' };
  // A weapon you already hold at this tier or better (e.g. upgraded) is owned even if the base item is gone.
  if (def.category === 'weapon' && (weaponTierOf(item) ?? 99) <= (c.land.weaponTiers[weaponFamilyOf(item) as WeaponFamily] ?? 0)) return { ok: false, reason: 'already owned' };
  if (have + qty > def.stack) return { ok: false, reason: 'stack full' };
  const cost = line.price * qty;
  if (c.gold < cost) return { ok: false, reason: 'not enough gold' };
  return { ok: true, value: { gold: c.gold - cost, remaining: unlimited ? remaining : remaining - qty, land: { ...c.land, items: { ...c.land.items, [item]: have + qty } } } };
}

/** Sell value of one unit at a merchant, in gold. Protected quest items are refused (spec §20.2). */
export function sellPrice(m: MerchantDef, item: ItemId): number {
  const def = ITEM_BY_ID.get(item);
  if (!def || !canSell(item)) return 0;
  const want = def.cargoKind ? (def.cargoKind === 'fish' ? 'fish' : def.cargoKind === 'treasure' ? 'treasure' : 'material')
    : def.category === 'creature_drop' ? 'creature_drop' : def.category === 'material' ? ((def.id === 'herb_bundle' || def.id === 'herb_sea_sage') ? 'forage' : 'material') : null;
  if (!want || !m.buys.includes(want)) return 0;
  return Math.floor(def.sell * MERCHANT_SELL_MULT);
}

export function sellItem(m: MerchantDef, item: ItemId, qty: number, c: BuyerCtx): TxResult<{ gold: number; land: LandProgress }> {
  if (!Number.isInteger(qty) || qty < 1) return { ok: false, reason: 'bad quantity' };
  if (!canSell(item)) return { ok: false, reason: 'protected item' };
  const unit = sellPrice(m, item);
  if (unit <= 0) return { ok: false, reason: 'merchant does not buy this' };
  const have = c.land.items[item] ?? 0;
  if (have < qty) return { ok: false, reason: 'not enough items' };
  const items = { ...c.land.items, [item]: have - qty };
  if (items[item] === 0) delete items[item];
  return { ok: true, value: { gold: c.gold + unit * qty, land: { ...c.land, items } } };
}

// ───────── Weapon upgrades (Tier I → IV) ─────────

export interface UpgradeCost { gold: number; materials: number; items: { item: ItemId; qty: number }[] }

/** Cost to move a weapon from tier-1 to `to`. Tier I is the starting find, so upgrades start at II. Also needs the weapon's
 *  recipe item (`recipe_<weaponId>`, matching combat/weapons.ts) and, at Tier IV, its forge gate flag. */
export const UPGRADE_COSTS: Record<2 | 3 | 4, UpgradeCost> = {
  2: { gold: 120, materials: 8, items: [{ item: 'scrap_iron', qty: 4 }] },
  3: { gold: 340, materials: 20, items: [{ item: 'tempered_steel', qty: 3 }] },
  4: { gold: 800, materials: 40, items: [{ item: 'tempered_steel', qty: 4 }, { item: 'forge_ember', qty: 2 }] },
};
export const forgeGate = (family: WeaponFamily): WorldFlagId => `flag_forge_${family}_t4`;

export function upgradeWeapon(m: MerchantDef, family: WeaponFamily, c: BuyerCtx): TxResult<{ gold: number; materials: number; land: LandProgress; weapon: string }> {
  if (!WEAPON_FAMILIES.includes(family)) return { ok: false, reason: 'unknown weapon family' };
  const cur = c.land.weaponTiers[family];
  if (!cur) return { ok: false, reason: 'you do not own that weapon' };
  if (cur >= 4) return { ok: false, reason: 'already at the highest tier' };
  const to = (cur + 1) as 2 | 3 | 4;
  if (to > m.upgradeCeiling) return { ok: false, reason: 'this smith cannot work that tier' };
  const cost = UPGRADE_COSTS[to];
  if ((c.land.items[`recipe_${weaponId(family, to)}`] ?? 0) < 1) return { ok: false, reason: 'missing recipe' };
  if (to === 4 && !c.land.flags.includes(forgeGate(family))) return { ok: false, reason: 'the forge is not lit' };
  if (c.gold < cost.gold) return { ok: false, reason: 'not enough gold' };
  if (c.materials < cost.materials) return { ok: false, reason: 'not enough materials' };
  for (const it of cost.items) if ((c.land.items[it.item] ?? 0) < it.qty) return { ok: false, reason: `need ${it.qty} ${it.item}` };
  const items = { ...c.land.items };
  for (const it of cost.items) { items[it.item] -= it.qty; if (items[it.item] === 0) delete items[it.item]; }
  const weapon = weaponId(family, to as WeaponTier);
  const equipped = c.land.equipped === weaponId(family, cur) ? weapon : c.land.equipped;
  return { ok: true, value: { gold: c.gold - cost.gold, materials: c.materials - cost.materials, weapon,
    land: { ...c.land, items, weaponTiers: { ...c.land.weaponTiers, [family]: to as WeaponTier }, equipped } } };
}

export function validateMerchantData(): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const m of MERCHANTS) {
    if (ids.has(m.id)) errs.push(`duplicate merchant ${m.id}`);
    ids.add(m.id);
    for (const l of m.stock) {
      const d = ITEM_BY_ID.get(l.item);
      if (!d) { errs.push(`${m.id}: unknown item ${l.item}`); continue; }
      if (d.protected) errs.push(`${m.id}: sells protected item ${l.item}`);
      if (l.price <= 0 || l.stock < 1) errs.push(`${m.id}: bad line ${l.item}`);
      if (l.price <= Math.floor(d.sell * MERCHANT_SELL_MULT)) errs.push(`${m.id}: ${l.item} buy price must exceed sell price (arbitrage)`);
      for (const u of l.unlock?.items ?? []) if (!ITEM_BY_ID.has(u)) errs.push(`${m.id}: unlock item ${u} unknown`);
    }
  }
  return errs;
}
