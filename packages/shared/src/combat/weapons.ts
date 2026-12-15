// Data-driven weapon table: 3 families x 4 tiers (spec §11). Every §11.6 stat is a field; combat rules read only this.
// Add a family by extending WEAPON_FAMILIES in mod/contract.ts and adding a row group here; no rules code changes.
// Economy lives elsewhere: `upgrade` carries ids only (recipe/gate owned by the progression goal).
import { FOUND_SWORDS } from './found-weapons.js';
import { FOUND_WEAPONS, WEAPON_FAMILIES, WEAPON_TIERS, isFoundWeapon, weaponId, type ItemId, type WeaponFamily, type WeaponSlotFamily, type WeaponId, type WeaponTier, type WorldFlagId } from '../mod/contract.js';

export type StatusKind = 'bleed' | 'venom' | 'flame';
export interface StatusSpec { kind: StatusKind; /** damage per second per stack */ dps: number; durationSec: number; maxStacks: number }
export type AmmoKind = 'standard' | 'piercing' | 'shrapnel';
export const AMMO_KINDS: readonly AmmoKind[] = ['standard', 'piercing', 'shrapnel'];

export interface WeaponDef {
  id: WeaponId; family: WeaponSlotFamily; tier: WeaponTier; name: string;
  kind: 'melee' | 'ranged';
  damage: number;
  /** Seconds between attack starts (attack speed). */
  attackInterval: number;
  /** Melee reach, or max effective range for ranged (m). */
  reach: number;
  /** Melee cleave arc (rad, full width) / ranged spread cone (rad, full width). */
  arc: number;
  staminaCost: number;
  /** Melee chain length before the finisher, and window (s) to continue it. */
  comboLength: number; comboWindowSec: number;
  /** Finisher damage multiplier (1 = no finisher bonus). */
  finisherMult: number;
  /** Ranged only: magazine size, reload seconds, post-shot recovery seconds (shooter cannot act). */
  magazine: number; reloadSec: number; recoverySec: number;
  ammoItem: ItemId | null; ammoKinds: readonly AmmoKind[];
  /** Stagger power dealt (compared to the target's poise) and knockback distance (m). */
  stagger: number; knockback: number;
  critChance: number; critMult: number;
  /** Fraction of target armor ignored (0..1). */
  armorPierce: number;
  /** Damage multipliers vs a target hit from behind/flank, and vs an unaware target (1 = none). */
  flankMult: number; unawareMult: number;
  status: StatusSpec | null;
  /** Guard: stamina cost to absorb one hit, parry window after guard raise (s), riposte damage multiplier. 0 = cannot guard. */
  blockStaminaCost: number; parryWindowSec: number; riposteMult: number;
  /** Movement boost (multiplier, seconds) after a finisher; 1/0 = none. */
  finisherSpeedMult: number; finisherSpeedSec: number;
  /** Progression refs only: recipe id (owned by economy goal) and world flag gating the forge. */
  upgrade: { recipe: string | null; gate: WorldFlagId | null };
}

type Row<T> = readonly [T, T, T, T];
const names: Record<WeaponFamily, Row<string>> = {
  dagger: ["Rigger's Dirk", 'Viper Tooth', 'Shadow-Hook Blade', 'Phantom Fang'],
  cutlass: ['Pitted Deck Cutlass', 'Tempered Salt-Blade', "Corsair's Sabre", 'Tidebreaker Edge'],
  deagle: ['Salvaged Hand-Cannon', "Tuned Mariner's Eagle", 'Reinforced Breacher', "Sovereign's Deagle"],
};

const base = {
  recoverySec: 0, magazine: 0, reloadSec: 0, ammoItem: null, ammoKinds: [] as AmmoKind[],
  finisherMult: 1, comboLength: 1, comboWindowSec: 0, status: null, armorPierce: 0, flankMult: 1, unawareMult: 1,
  finisherSpeedMult: 1, finisherSpeedSec: 0, blockStaminaCost: 0, parryWindowSec: 0, riposteMult: 1,
};
const bleed = (dps: number): StatusSpec => ({ kind: 'bleed', dps, durationSec: 4, maxStacks: 1 });
type Stats = Omit<WeaponDef, 'id' | 'family' | 'tier' | 'name' | 'upgrade'>;

const daggerStats: Row<Stats> = [
  { ...base, kind: 'melee', damage: 7, attackInterval: 0.38, reach: 1.2, arc: 0.6, staminaCost: 5, comboLength: 3, comboWindowSec: 0.5, finisherMult: 1.3, stagger: 1, knockback: 0.2, critChance: 0.05, critMult: 1.6, flankMult: 2 },
  { ...base, kind: 'melee', damage: 9, attackInterval: 0.34, reach: 1.2, arc: 0.6, staminaCost: 5, comboLength: 3, comboWindowSec: 0.6, finisherMult: 1.4, stagger: 1, knockback: 0.2, critChance: 0.12, critMult: 1.7, flankMult: 2.1, status: bleed(2) },
  { ...base, kind: 'melee', damage: 10, attackInterval: 0.32, reach: 1.25, arc: 0.6, staminaCost: 4, comboLength: 4, comboWindowSec: 0.6, finisherMult: 1.5, stagger: 2, knockback: 0.25, critChance: 0.15, critMult: 1.8, flankMult: 2.2, unawareMult: 2.5, status: bleed(2.5), finisherSpeedMult: 1.25, finisherSpeedSec: 2 },
  { ...base, kind: 'melee', damage: 12, attackInterval: 0.26, reach: 1.3, arc: 0.7, staminaCost: 4, comboLength: 5, comboWindowSec: 0.7, finisherMult: 1.7, stagger: 2, knockback: 0.3, critChance: 0.25, critMult: 2, flankMult: 2.5, unawareMult: 3, status: { kind: 'venom', dps: 2, durationSec: 5, maxStacks: 3 }, finisherSpeedMult: 1.35, finisherSpeedSec: 2.5 },
];
const cutlassStats: Row<Stats> = [
  { ...base, kind: 'melee', damage: 14, attackInterval: 0.65, reach: 1.9, arc: 1.0, staminaCost: 14, comboLength: 2, comboWindowSec: 0.6, finisherMult: 1.2, stagger: 3, knockback: 0.6, critChance: 0.05, critMult: 1.5, blockStaminaCost: 10, parryWindowSec: 0.15, riposteMult: 1.25 },
  { ...base, kind: 'melee', damage: 17, attackInterval: 0.6, reach: 1.9, arc: 1.3, staminaCost: 14, comboLength: 2, comboWindowSec: 0.6, finisherMult: 1.25, stagger: 3, knockback: 0.6, critChance: 0.06, critMult: 1.5, blockStaminaCost: 10, parryWindowSec: 0.22, riposteMult: 1.4 },
  { ...base, kind: 'melee', damage: 19, attackInterval: 0.55, reach: 2, arc: 1.3, staminaCost: 12, comboLength: 3, comboWindowSec: 0.65, finisherMult: 1.6, stagger: 4, knockback: 0.8, critChance: 0.08, critMult: 1.6, blockStaminaCost: 6, parryWindowSec: 0.22, riposteMult: 1.7 },
  { ...base, kind: 'melee', damage: 22, attackInterval: 0.45, reach: 2.1, arc: 1.4, staminaCost: 12, comboLength: 4, comboWindowSec: 0.7, finisherMult: 1.9, stagger: 4, knockback: 0.9, critChance: 0.15, critMult: 1.9, blockStaminaCost: 6, parryWindowSec: 0.25, riposteMult: 1.8, status: { kind: 'flame', dps: 3, durationSec: 4, maxStacks: 1 } },
];
const ammo = { ammoItem: 'ammo_pistol' as ItemId, kind: 'ranged' as const };
const deagleStats: Row<Stats> = [
  { ...base, ...ammo, damage: 45, attackInterval: 0.55, reach: 25, arc: 0.12, staminaCost: 0, magazine: 7, reloadSec: 3.2, recoverySec: 0.6, ammoKinds: ['standard'], stagger: 8, knockback: 3, critChance: 0.05, critMult: 1.5 },
  { ...base, ...ammo, damage: 48, attackInterval: 0.5, reach: 28, arc: 0.06, staminaCost: 0, magazine: 7, reloadSec: 2.4, recoverySec: 0.4, ammoKinds: ['standard'], stagger: 8, knockback: 3, critChance: 0.08, critMult: 1.5 },
  { ...base, ...ammo, damage: 52, attackInterval: 0.5, reach: 28, arc: 0.06, staminaCost: 0, magazine: 8, reloadSec: 2.4, recoverySec: 0.3, ammoKinds: ['standard'], stagger: 9, knockback: 3.5, critChance: 0.15, critMult: 1.8, armorPierce: 0.5 },
  { ...base, ...ammo, damage: 58, attackInterval: 0.45, reach: 30, arc: 0.05, staminaCost: 0, magazine: 9, reloadSec: 2.2, recoverySec: 0.3, ammoKinds: ['standard', 'piercing', 'shrapnel'], stagger: 10, knockback: 3.5, critChance: 0.3, critMult: 2.2, armorPierce: 0.6 },
];
/** Old Rusty Sword: the starter melee weapon (also found in a cave). Deliberately basic: one slash, no combo, a weak guard. */
const rustySword: WeaponDef = {
  ...base, kind: 'melee', id: 'old_rusty_sword', family: 'sword', tier: 1, name: 'Old Rusty Sword',
  damage: 12, attackInterval: 0.7, reach: 1.8, arc: 1.1, staminaCost: 10, stagger: 2, knockback: 0.5, critChance: 0.03, critMult: 1.5,
  blockStaminaCost: 8, parryWindowSec: 0.1, riposteMult: 1.1,
  upgrade: { recipe: null, gate: null },
};
/** Old Rifle: the starter long gun. A flintlock: one shot, a long reload, slow, but it carries further and hits harder than the
 *  Tier-I pistol. Uses the same pistol rounds. */
const oldRifle: WeaponDef = {
  ...base, ...ammo, id: 'old_rifle', family: 'rifle', tier: 1, name: 'Old Rifle',
  damage: 55, attackInterval: 1.4, reach: 40, arc: 0.03, staminaCost: 0, magazine: 1, reloadSec: 3.8, recoverySec: 0.5,
  ammoKinds: ['standard'], stagger: 9, knockback: 3, critChance: 0.05, critMult: 1.5,
  upgrade: { recipe: null, gate: null },
};

/** Bare hands: built in, always usable, never in WEAPONS / loot / shops / saves (so nothing enumerating the table sees it).
 *  Weakest weapon in the game: low damage, short reach, quick jabs, no armor pierce, no guard. */
export const FISTS_ID = 'fists';
export const FISTS: WeaponDef = {
  ...base, kind: 'melee', id: FISTS_ID, family: 'fists', tier: 1, name: 'Fists',
  damage: 3, attackInterval: 0.42, reach: 1.0, arc: 0.8, staminaCost: 3, comboLength: 2, comboWindowSec: 0.5, finisherMult: 1.25,
  stagger: 0.5, knockback: 0.1, critChance: 0, critMult: 1, upgrade: { recipe: null, gate: null },
};
/** Table lookup that also knows the built-in fists. */
export const weaponDef = (id: WeaponId): WeaponDef | undefined => (id === FISTS_ID ? FISTS : WEAPONS[id]);

const stats: Record<WeaponFamily, Row<Stats>> = { dagger: daggerStats, cutlass: cutlassStats, deagle: deagleStats };

export const WEAPONS: Readonly<Record<WeaponId, WeaponDef>> = (() => {
  const out: Record<WeaponId, WeaponDef> = {};
  for (const family of WEAPON_FAMILIES) for (const tier of WEAPON_TIERS) {
    const id = weaponId(family, tier);
    out[id] = {
      ...stats[family][tier - 1], id, family, tier, name: names[family][tier - 1],
      // Tier I is found/starter; upgrades need a recipe (economy goal) and Tier IV also a late-game flag.
      upgrade: { recipe: tier === 1 ? null : `recipe_${id}`, gate: tier === 4 ? `flag_forge_${family}_t4` : null },
    };
  }
  for (const f of FOUND_SWORDS) out[f.id] = {
    ...base, kind: 'melee', id: f.id, family: 'sword', tier: 1, name: f.name, damage: f.damage, attackInterval: f.attackInterval, reach: f.reach, arc: f.arc,
    staminaCost: f.staminaCost, stagger: f.stagger, knockback: f.knockback, critChance: f.critChance, critMult: f.critMult,
    comboLength: f.comboLength, comboWindowSec: f.comboLength > 1 ? 0.65 : 0, finisherMult: f.comboLength > 1 ? 1.4 + 0.1 * f.comboLength : 1,
    blockStaminaCost: 8, parryWindowSec: 0.15, riposteMult: 1.3, upgrade: { recipe: null, gate: null },
  };
  out[rustySword.id] = rustySword;
  out[oldRifle.id] = oldRifle;
  return out;
})();

const FOUND: readonly string[] = FOUND_WEAPONS;
export const getWeapon = (id: WeaponId): WeaponDef | undefined => WEAPONS[id];
export const weaponsOfFamily = (f: typeof WEAPON_FAMILIES[number]): WeaponDef[] => WEAPON_TIERS.map((t) => WEAPONS[weaponId(f, t)]);

const NUMERIC: (keyof Stats)[] = ['damage', 'attackInterval', 'reach', 'arc', 'staminaCost', 'comboLength', 'comboWindowSec', 'finisherMult', 'magazine', 'reloadSec', 'recoverySec', 'stagger', 'knockback', 'critChance', 'critMult', 'armorPierce', 'flankMult', 'unawareMult', 'blockStaminaCost', 'parryWindowSec', 'riposteMult', 'finisherSpeedMult', 'finisherSpeedSec'];

/** Returns human-readable problems; empty = valid. */
export function validateWeapon(w: WeaponDef): string[] {
  const e: string[] = [];
  if (!isFoundWeapon(w.id) && w.id !== FISTS_ID && w.id !== weaponId(w.family as WeaponFamily, w.tier)) e.push(`${w.id}: id must be ${weaponId(w.family as WeaponFamily, w.tier)}`);
  for (const k of NUMERIC) { const v = w[k] as number; if (!Number.isFinite(v) || v < 0) e.push(`${w.id}.${k} must be finite and >= 0`); }
  if (w.damage <= 0) e.push(`${w.id}.damage must be > 0`);
  if (w.attackInterval <= 0) e.push(`${w.id}.attackInterval must be > 0`);
  if (w.reach <= 0) e.push(`${w.id}.reach must be > 0`);
  if (w.critChance > 1) e.push(`${w.id}.critChance must be <= 1`);
  if (w.armorPierce > 1) e.push(`${w.id}.armorPierce must be <= 1`);
  if (w.critMult < 1) e.push(`${w.id}.critMult must be >= 1`);
  if (w.kind === 'ranged') {
    if (w.magazine < 1 || w.reloadSec <= 0) e.push(`${w.id}: ranged needs magazine >= 1 and reloadSec > 0`);
    if (!w.ammoItem || w.ammoKinds.length === 0) e.push(`${w.id}: ranged needs ammoItem and ammoKinds`);
  } else {
    if (w.comboLength < 1) e.push(`${w.id}.comboLength must be >= 1`);
    if (w.ammoItem) e.push(`${w.id}: melee cannot use ammo`);
  }
  if (w.status && (w.status.dps <= 0 || w.status.durationSec <= 0 || w.status.maxStacks < 1)) e.push(`${w.id}: invalid status`);
  return e;
}

export function validateWeaponTable(table: Readonly<Record<WeaponId, WeaponDef>> = WEAPONS): string[] {
  const e: string[] = [];
  for (const f of WEAPON_FAMILIES) for (const t of WEAPON_TIERS) if (!table[weaponId(f, t)]) e.push(`missing ${weaponId(f, t)}`);
  for (const w of Object.values(table)) e.push(...validateWeapon(w));
  if (table === WEAPONS) for (const id of FOUND) if (!table[id]) e.push(`missing ${id}`);
  return e;
}

/** Stats that count as "not just more damage" when judging a tier step. */
export const NON_DAMAGE_STATS: readonly (keyof WeaponDef)[] = ['attackInterval', 'reach', 'arc', 'staminaCost', 'comboLength', 'comboWindowSec', 'finisherMult', 'magazine', 'reloadSec', 'recoverySec', 'ammoKinds', 'stagger', 'knockback', 'critChance', 'critMult', 'armorPierce', 'flankMult', 'unawareMult', 'status', 'blockStaminaCost', 'parryWindowSec', 'riposteMult', 'finisherSpeedMult', 'finisherSpeedSec'];
