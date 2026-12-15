// Data-driven enemy archetypes (spec §12.1). Per-island variation = a `variant` that overrides numbers; the AI in
// rules.ts reads only this data. Ranges are configurable so nothing detects through walls or attacks off-screen.
import { ENEMY_ARCHETYPES, type EnemyArchetypeId, type ItemId } from '../mod/contract.js';

export type AttackKind = 'melee' | 'ranged' | 'charge' | 'pounce';
export interface EnemyAttack {
  id: string; kind: AttackKind;
  /** Telegraph (wind-up) seconds: the readable warning. Heavier hits must have longer wind-ups. */
  windupSec: number; activeSec: number; recoverSec: number;
  /** Reach (melee/pounce/charge distance) or range (ranged), metres, and half-angle of the hit cone (rad). */
  reach: number; halfArc: number;
  damage: number; staggerPower: number; knockback: number;
  parryable: boolean;
  /** Combo: when this attack's strike ends and the target is within `within` m, the enemy goes straight into attack `id` (its own windup, no recovery in between). */
  chain?: { id: string; within: number };
  /** Minimum/maximum distance to the target at which the AI may pick this attack. */
  minDist: number; maxDist: number;
  /** Relative pick weight among the attacks eligible at the current distance (default 1). Absent everywhere = uniform pick. */
  weight?: number;
}
export interface Perception {
  sightRange: number; /** full field of view, rad */ fov: number; hearRange: number;
  /** Seconds of lost contact before giving up the chase. */ loseSec: number;
  /** Seconds in `alert` before the first attack (reaction time). */ reactSec: number;
}
export interface EnemyDef {
  id: EnemyArchetypeId; name: string;
  hp: number; /** 0..0.9 fraction of damage removed */ armor: number; /** stagger power needed to stagger */ poise: number;
  moveSpeed: number; chaseSpeed: number;
  perception: Perception;
  attacks: readonly EnemyAttack[];
  /** Chance per decision to raise a guard / dodge instead of standing (0 = never). */
  blockChance: number; evadeChance: number;
  /** Prefers to hold at this distance and strafe (ranged). 0 = closes in. */
  preferredDist: number;
  /** Flanks: circles to the target's side/back before attacking. */
  flanks: boolean;
  /** Alerts allies within this radius when it spots a target (0 = never). */
  callRadius: number;
  /** Idle roaming: wanders to random spots within this many metres of its home (0/absent = stands still). Server-side only. */
  wander?: number;
  /** Ambush predators: once engaged the target stays 'seen' out to `keepRange` (instead of `perception.sightRange`, which is only the wake-up distance) and the chase is dropped beyond `giveUpRange`. */
  pursue?: { keepRange: number; giveUpRange: number };
  /** Retreats below this hp fraction (0 = fights to death). */
  retreatHpFrac: number;
  /** Only damaged from the front by melee / piercing (sentinel shield). */
  shielded: boolean;
  /** Default drop table id (owned by islands-mod/items.ts LOOT_TABLES); zones override it per island via enemyVariant. */
  lootTable: string;
  /** Look kit for the procedural character (mapped outside Appearance packing). */
  /** Radius (m) of the body for the player's melee hits (default 0.4): the bigger animals can be hit from further away. */
  bodyRadius?: number;
  kit: { build: 0 | 1 | 2; scale: number; hat: string; coat: string; prop: string; mask: boolean; /** Wildlife: drawn as this animal instead of a humanoid. */ animal?: 'snake' | 'boar' | 'wraith' | 'croc' | 'killer_croc' | 'chimp' | 'gorilla' | 'wolf' | 'tiger'; /** Look variant of the animal: 'silverback' = the troop leader (a bigger, grey-backed gorilla). */ variant?: 'silverback' | 'lesser' | 'alpha' | 'boss' };
  xpTier: 1 | 2 | 3;
}
const A = (a: Partial<EnemyAttack> & Pick<EnemyAttack, 'id' | 'kind' | 'windupSec' | 'reach' | 'damage'>): EnemyAttack => ({
  activeSec: 0.2, recoverSec: 0.6, halfArc: 0.6, staggerPower: 2, knockback: 0.5, parryable: true, minDist: 0, maxDist: a.reach, ...a,
});
const P = (sight: number, hear: number, reactSec = 0.6, fov = 2.2, loseSec = 6): Perception => ({ sightRange: sight, fov, hearRange: hear, loseSec, reactSec });

/**
 * Whisper Steps ghosts (preview build). EVERY number of the wraith lives here so 'hard mode' is one edit: raise hp / damage,
 * shorten windupSec, widen sight / leash, add spawns. The preview values are deliberately gentle.
 */
export const WRAITH_TUNING = {
  hp: 8, armor: 0, poise: 1,
  /** Slow drift while roaming / returning, and while chasing (both below a walking player). */
  moveSpeed: 0.9, chaseSpeed: 1.8,
  sightRange: 13, hearRange: 8, reactSec: 0.8, fov: 2.6, loseSec: 3,
  /** The hand swing: a wide, readable melee arc. */
  swing: { windupSec: 0.9, activeSec: 0.2, recoverSec: 1.2, reach: 2, halfArc: 0.9, damage: 3, staggerPower: 1, knockback: 0.3, parryable: true },
  /**
   * Strength tiers. The base numbers above (hp / swing) are the ROAMERS: the stray ghosts across the island, one or two hits from any weapon.
   * `guard` = the plaza in front of the cave mouth: several times tougher and hitting harder. `cave` = inside the Empress's cave: the toughest.
   */
  tiers: {
    guard: { hp: 60, armor: 0.15, poise: 6, damage: 8, sightRange: 15 },
    cave: { hp: 110, armor: 0.25, poise: 10, damage: 11, sightRange: 16 },
  },
  lootTable: 'enemy.rumour_wraith',
  /** Roaming ghosts: how many, how far they drift from home, how far they may be kited, and how long until they come back. */
  roamers: { count: 16, wander: 8, leash: 22, respawnSec: 75, minSeparation: 20 },
  /** Guards on the summit plaza in front of the cave mouth. */
  guards: { count: 6, wander: 4, leash: 12, respawnSec: 90, ringRadius: 6 },
  /** Ghosts inside the altar cave (on the chambers of the way in, clear of the boss arena). */
  cave: { count: 6, wander: 5, leash: 14, respawnSec: 120, minSeparation: 4.5 },
  /** Roamers keep at least this far (m) from the pier / landing point and from any cave mouth. */
  safeFromLanding: 14, safeFromCaves: 8,
  /** Stay off the very edge of the island (fraction of the shoreline radius). */
  maxShoreFrac: 0.85,
  seed: 0x57a1,
} as const;

/**
 * Hushwater (Sleeper's Isle) crocodiles. EVERY number lives here so tuning is one edit.
 *  croc       the ordinary four-legged crocodile: lies half-submerged at the water's edge, wakes when you come within `sightRange`,
 *             chases while you stay within `pursueRange`, gives up beyond `giveUpRange` (or after `loseSec` out of sight) and goes back to rest.
 *  guard      'croc_brute', the Killer Croc: an upright bipedal brute (client draws it ~2.4 m tall) that guards the waterfall cave and fights with big arm swings.
 *  boss       Gorgath: see BOSS_KILLER_CROC (islands-mod/boss.ts); only the look scale is here.
 */
export const HUSHWATER_TUNING = {
  croc: {
    hp: 22, armor: 0, poise: 3, moveSpeed: 1.4, chaseSpeed: 5.2,
    sightRange: 7, hearRange: 6, pursueRange: 10, giveUpRange: 16, reactSec: 0.5, fov: 3, loseSec: 3.5,
    bite: { windupSec: 0.45, activeSec: 0.2, recoverSec: 0.8, reach: 1.6, halfArc: 0.7, damage: 5, staggerPower: 2, knockback: 0.4, parryable: true },
    deathRoll: { windupSec: 0.8, activeSec: 0.4, recoverSec: 1.2, reach: 3.2, minDist: 1.8, halfArc: 0.6, damage: 7, staggerPower: 4, knockback: 1.2, parryable: true },
    lootTable: 'enemy.hushwater_croc', scale: 1,
  },
  guard: {
    hp: 300, armor: 0.3, poise: 16, moveSpeed: 1.3, chaseSpeed: 3.6,
    sightRange: 16, hearRange: 10, reactSec: 0.9, fov: 2.4, loseSec: 5, callRadius: 12, wander: 3,
    overheadSlam: { windupSec: 1.1, activeSec: 0.25, recoverSec: 1.3, reach: 2.8, halfArc: 0.7, damage: 16, staggerPower: 10, knockback: 2.5, parryable: false },
    /** Wide arc; chains into the backhand when the target is still within `chainWithin` m afterwards. */
    haymaker: { windupSec: 0.9, activeSec: 0.25, recoverSec: 1.2, reach: 3.4, halfArc: 1.3, damage: 13, staggerPower: 6, knockback: 2, parryable: true },
    haymakerChainWithin: 3.2,
    backhand: { windupSec: 0.55, activeSec: 0.2, recoverSec: 1.1, reach: 2.6, halfArc: 1, damage: 9, staggerPower: 3, knockback: 1, parryable: true },
    lootTable: 'enemy.hushwater_croc_guard', scale: 2.4,
  },
  boss: { scale: 4.8 },
  /** Where they stand. `crocs.atPool` of the `crocs.count` lie round the waterfall pool and its outflow stream. */
  spawns: {
    crocs: { count: 14, atPool: 6, leash: 18, respawnSec: 120, minSeparation: 12, edgeMin: 1, edgeMax: 4, safeFromLanding: 18, safeFromSettlement: 18, safeFromGuards: 4, safeFromMouth: 5 },
    guards: { count: 4, leash: 14, respawnSec: 300, /** Lateral offsets (m) across the cave mouth, outer ones a little further out: a loose arc. */ spread: [-9, -3.2, 3.2, 9], standOff: 1.8, flare: 0.12 },
    seed: 0x68c0,
  },
} as const;
/**
 * Saltwick (`saltborn_cay`) and Lone Palm chimpanzees and gorillas, now real server-side enemies (preview build: deliberately gentle; with
 * ENEMY_DAMAGE_SCALE the effective damage per hit is a point or two). EVERY number lives here.
 * They stay calm and wander within `wander` m of home; a player who comes within `sightRange` wakes them (and the troop joins in via callRadius);
 * they chase while the player stays within `pursue.keepRange` and give up beyond `pursue.giveUpRange` or after `loseSec`; a target kited farther than
 * `leash` from their home is dropped and they walk back. They fight with a grab-and-shove (and the gorillas also pound the ground).
 */
export const PRIMATE_TUNING = {
  pursue: { keepRange: 8, giveUpRange: 14 },
  /** Idle roaming radius round home, and the leash beyond which a target is dropped. */
  wander: 6, leash: 16, respawnSec: 90,
  chimp: {
    hp: 16, armor: 0, poise: 2, moveSpeed: 1.5, chaseSpeed: 4.6, sightRange: 8, hearRange: 6, reactSec: 0.7, fov: 3, loseSec: 3.5, callRadius: 10,
    grab: { windupSec: 0.7, activeSec: 0.25, recoverSec: 1.1, reach: 1.7, halfArc: 0.8, damage: 2, staggerPower: 2, knockback: 0.6, parryable: true, weight: 3, maxDist: 2.6 },
    /** Leaping tackle: springs from 2.8..5.5 m, flies about 4.5 m in an arc and bowls the target over. Cannot be parried, only dodged. */
    leap: { windupSec: 0.8, activeSec: 0.38, recoverSec: 1.3, reach: 4.5, halfArc: 0.55, damage: 3, staggerPower: 4, knockback: 2.2, parryable: false, weight: 2, minDist: 2.8, maxDist: 5.5 },
    lootTable: 'enemy.chimp', scale: 1,
  },
  gorilla: {
    hp: 200, armor: 0.2, poise: 12, moveSpeed: 1.3, chaseSpeed: 3.8, sightRange: 9, hearRange: 7, reactSec: 0.9, fov: 3, loseSec: 4, callRadius: 12,
    grab: { windupSec: 0.9, activeSec: 0.25, recoverSec: 1.2, reach: 2.0, halfArc: 0.9, damage: 5, staggerPower: 3, knockback: 1.2, parryable: true, weight: 3 },
    /** Double-fist ground pound: only picked inside `poundWithin` m, one time in four (weight 1 against the grab's 3). */
    pound: { windupSec: 1.1, activeSec: 0.25, recoverSec: 1.4, reach: 2.2, halfArc: 1.0, damage: 6, staggerPower: 5, knockback: 1.8, parryable: false, weight: 1 },
    poundWithin: 1.8,
    /** Barrel charge: rears up and beats its chest, drops onto its knuckles and bulldozes 7 m in a straight line (steer clear, it cannot turn). */
    charge: { windupSec: 1.25, activeSec: 0.65, recoverSec: 1.6, reach: 7, halfArc: 0.45, damage: 8, staggerPower: 7, knockback: 3.4, parryable: false, weight: 2, minDist: 4.5, maxDist: 9 },
    /** The silverback's follow-up: after a grab that lands in reach it goes straight into the pound (chain). */
    grabChainWithin: 2.2,
    lootTable: 'enemy.gorilla', scale: 1.5,
  },
  /** The troop leader: a gorilla with more hp and a little more bite. */
  silverback: {
    hp: 340, armor: 0.3, poise: 16, damageMult: 1.3, callRadius: 18, chargeKnockback: 4.2, lootTable: 'enemy.gorilla', scale: 1.75,
  },
  /** Where they live (shared/primate-spawns.ts): per island, one chimp troop and one gorilla family (a silverback and `gorillas` more). */
  spawns: {
    /** Per troop / family. Each island has `chimpTroops` troops and `gorillaFamilies` families (homes at least `homeSeparation` m apart). */
    chimps: 4, gorillas: 2, silverbacks: 1, chimpTroops: 3, gorillaFamilies: 3, homeSeparation: 42,
    chimpSpread: [3, 7], familySpread: [3, 7], minSeparation: 2.2, safeFromLanding: 18, safeFromSettlement: 14, safeFromCaves: 10, safeFromPit: 15, minGroundY: 0.6, maxSlope: 0.5, seed: 0x9a11,
  },
  /**
   * The Mound's honour guard (Saltwick only): silverbacks flank the gate, gorillas and chimps stand sentry inside the stones. They wake at the same
   * range as any primate but call every guard within `callRadius`, so the whole ring turns on an intruder; the leash keeps them inside the arena.
   */
  /** ringRadius 31 = PIT_RING_R (25) + 6: the guard stands round the OUTSIDE of the stones, not inside the arena. */
  guards: { silverbacks: 2, gorillas: 4, chimps: 4, wander: 2.5, leash: 30, respawnSec: 150, ringRadius: 31, gateInset: 7 },
} as const;

/**
 * Turtle Cove's wolves (shared/wolf-spawns.ts): a pack at the mouth of the boss cave and another inside it. Three kinds, drawn at 1.7x / 2.1x / 3.5x
 * (the client's WOLF_SIZE): the lesser wolf, the alpha, and the pack leader, the boss wolf. They are fast, bite, and spring at a target from a few
 * metres (a pounce: dodge it, it cannot be parried); the pack answers a howl: whoever spots you calls the others (`callRadius`). They wander near home,
 * never leave their leash and come back after dying.
 */
export const WOLF_TUNING = {
  pursue: { keepRange: 10, giveUpRange: 18 },
  wander: 7, leash: 22, respawnSec: 120,
  lesser: {
    hp: 24, armor: 0, poise: 3, moveSpeed: 1.8, chaseSpeed: 5.8, sightRange: 14, hearRange: 10, reactSec: 0.6, fov: 3.4, loseSec: 5, callRadius: 14, scale: 1.7, bodyRadius: 1.0,
    bite: { windupSec: 0.6, activeSec: 0.25, recoverSec: 0.9, reach: 2.6, halfArc: 0.7, damage: 3, staggerPower: 2, knockback: 0.8, parryable: true, weight: 3, maxDist: 3.4 },
    lunge: { windupSec: 0.8, activeSec: 0.4, recoverSec: 1.3, reach: 5.5, halfArc: 0.5, damage: 4, staggerPower: 4, knockback: 2.0, parryable: false, weight: 2, minDist: 3.4, maxDist: 7 },
    lootTable: 'enemy.wolf',
  },
  alpha: {
    hp: 170, armor: 0.2, poise: 12, moveSpeed: 1.8, chaseSpeed: 6.2, sightRange: 16, hearRange: 12, reactSec: 0.6, fov: 3.4, loseSec: 5, callRadius: 18, scale: 2.1, bodyRadius: 1.3,
    bite: { windupSec: 0.7, activeSec: 0.25, recoverSec: 1.0, reach: 3.2, halfArc: 0.75, damage: 6, staggerPower: 3, knockback: 1.2, parryable: true, weight: 3, maxDist: 4.2 },
    lunge: { windupSec: 0.9, activeSec: 0.42, recoverSec: 1.4, reach: 6.5, halfArc: 0.5, damage: 8, staggerPower: 5, knockback: 2.6, parryable: false, weight: 2, minDist: 4.2, maxDist: 8.5 },
    lootTable: 'enemy.wolf_alpha',
  },
  /** The pack leader: far bigger and tougher; a long, slow-to-start lunge and a bite that can be parried. */
  boss: {
    hp: 560, armor: 0.3, poise: 22, moveSpeed: 1.6, chaseSpeed: 5.4, sightRange: 20, hearRange: 14, reactSec: 0.8, fov: 3.4, loseSec: 6, callRadius: 26, scale: 3.5, bodyRadius: 2.2,
    bite: { windupSec: 0.85, activeSec: 0.3, recoverSec: 1.2, reach: 5.0, halfArc: 0.8, damage: 12, staggerPower: 6, knockback: 2.2, parryable: true, weight: 3, maxDist: 6.5 },
    lunge: { windupSec: 1.05, activeSec: 0.5, recoverSec: 1.8, reach: 10, halfArc: 0.5, damage: 15, staggerPower: 8, knockback: 3.6, parryable: false, weight: 2, minDist: 6.5, maxDist: 12 },
    lootTable: 'enemy.wolf_leader',
  },
} as const;

/**
 * Island tigers (shared/tiger-spawns.ts): on every island but Whisper Steps. They are the easy big cat: they stalk, bite and spring, but a few sword hits
 * bring one down (hp well under a gorilla's) and every blow is mild. Their fang is worth good gold to a merchant. EVERY number lives here.
 */
export const TIGER_TUNING = {
  pursue: { keepRange: 10, giveUpRange: 18 },
  wander: 8, leash: 22, respawnSec: 100,
  hp: 40, armor: 0, poise: 3, moveSpeed: 1.6, chaseSpeed: 5.2, sightRange: 14, hearRange: 9, reactSec: 0.7, fov: 3.2, loseSec: 4, callRadius: 0, scale: 1, bodyRadius: 1.0,
  bite: { windupSec: 0.65, activeSec: 0.25, recoverSec: 1.0, reach: 2.4, halfArc: 0.7, damage: 4, staggerPower: 2, knockback: 0.7, parryable: true, weight: 3, maxDist: 3.2 },
  pounce: { windupSec: 0.9, activeSec: 0.4, recoverSec: 1.4, reach: 5.0, halfArc: 0.5, damage: 5, staggerPower: 3, knockback: 1.6, parryable: false, weight: 2, minDist: 3.2, maxDist: 6.5 },
  lootTable: 'enemy.tiger',
  /** One tiger per this many metres of island radius, between `min` and `max` (the same count the decorative tigers had). */
  perRadius: 43, min: 2, max: 6, homeSeparation: 28, seed: 0x71c3,
} as const;

const silverDamage = (n: number): number => Math.round(n * PRIMATE_TUNING.silverback.damageMult);

/** World flag set when Gorgath falls: while it is set the cave guards no longer (re)spawn. */
export const KILLER_CROC_DOWN_FLAG = 'flag_killer_croc_down';

export const ENEMIES: Readonly<Record<EnemyArchetypeId, EnemyDef>> = {
  scavenger: { id: 'scavenger', name: 'Scavenger', hp: 40, armor: 0, poise: 4, moveSpeed: 1.6, chaseSpeed: 3.2, perception: P(12, 8, 0.8), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0, retreatHpFrac: 0.25, shielded: false, lootTable: 'enemy.scavenger', xpTier: 1,
    attacks: [A({ id: 'jab', kind: 'melee', windupSec: 0.5, reach: 1.6, damage: 8 })], kit: { build: 1, scale: 1, hat: 'bandana', coat: 'patched', prop: 'cutlass', mask: false } },
  raider: { id: 'raider', name: 'Raider', hp: 60, armor: 0.1, poise: 6, moveSpeed: 2, chaseSpeed: 4.4, perception: P(14, 10, 0.5), blockChance: 0.1, evadeChance: 0.1, preferredDist: 0, flanks: false, callRadius: 8, retreatHpFrac: 0, shielded: false, lootTable: 'enemy.wreck_raider', xpTier: 2,
    attacks: [A({ id: 'slash', kind: 'melee', windupSec: 0.45, reach: 1.8, damage: 11 }), A({ id: 'lunge', kind: 'melee', windupSec: 0.7, reach: 3.2, minDist: 2, damage: 14, knockback: 1 })], kit: { build: 0, scale: 1, hat: 'hood', coat: 'light', prop: 'cutlass', mask: true } },
  stalker: { id: 'stalker', name: 'Stalker', hp: 45, armor: 0, poise: 3, moveSpeed: 2.4, chaseSpeed: 5, perception: P(18, 12, 0.4, 2.6), blockChance: 0, evadeChance: 0.3, preferredDist: 0, flanks: true, callRadius: 0, retreatHpFrac: 0.4, shielded: false, lootTable: 'enemy.mire_stalker', xpTier: 2,
    attacks: [A({ id: 'ambush_stab', kind: 'melee', windupSec: 0.4, reach: 1.5, damage: 16, staggerPower: 1 })], kit: { build: 0, scale: 0.97, hat: 'hood', coat: 'light', prop: 'dagger', mask: true } },
  ranged: { id: 'ranged', name: 'Ranged Pirate', hp: 40, armor: 0, poise: 3, moveSpeed: 1.8, chaseSpeed: 3, perception: P(22, 14, 0.7), blockChance: 0, evadeChance: 0.15, preferredDist: 10, flanks: false, callRadius: 10, retreatHpFrac: 0.3, shielded: false, lootTable: 'enemy.wreck_raider', xpTier: 2,
    attacks: [A({ id: 'pistol_shot', kind: 'ranged', windupSec: 0.9, activeSec: 0.1, recoverSec: 1.4, reach: 18, minDist: 4, maxDist: 18, halfArc: 0.08, damage: 12, staggerPower: 2, knockback: 0.8, parryable: false })], kit: { build: 1, scale: 1, hat: 'tricorn', coat: 'longcoat', prop: 'pistol', mask: false } },
  brute: { id: 'brute', name: 'Brute', hp: 180, armor: 0.25, poise: 14, moveSpeed: 1.2, chaseSpeed: 2.4, perception: P(10, 8, 1.0, 2), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0, retreatHpFrac: 0, shielded: false, lootTable: 'enemy.brute', xpTier: 3,
    attacks: [A({ id: 'overhead', kind: 'melee', windupSec: 1.2, activeSec: 0.25, recoverSec: 1.2, reach: 2.4, halfArc: 0.9, damage: 28, staggerPower: 10, knockback: 2.5, parryable: false }), A({ id: 'sweep', kind: 'melee', windupSec: 0.9, recoverSec: 1, reach: 2.6, halfArc: 1.3, damage: 18, staggerPower: 6, knockback: 1.5 })], kit: { build: 2, scale: 1.25, hat: 'none', coat: 'armor', prop: 'hammer', mask: false } },
  sentinel: { id: 'sentinel', name: 'Sentinel', hp: 120, armor: 0.5, poise: 12, moveSpeed: 1.1, chaseSpeed: 2.2, perception: P(14, 6, 1.0, 1.6), blockChance: 0.5, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 6, retreatHpFrac: 0, shielded: true, lootTable: 'enemy.sentinel', xpTier: 3,
    attacks: [A({ id: 'shield_bash', kind: 'melee', windupSec: 0.8, reach: 1.9, damage: 14, staggerPower: 8, knockback: 2 })], kit: { build: 2, scale: 1.15, hat: 'helm', coat: 'armor', prop: 'cutlass', mask: false } },
  beast: { id: 'beast', name: 'Beast', hp: 50, armor: 0, poise: 5, moveSpeed: 2.6, chaseSpeed: 5.5, perception: P(16, 14, 0.3, 3), blockChance: 0, evadeChance: 0.2, preferredDist: 0, flanks: true, callRadius: 12, retreatHpFrac: 0.2, shielded: false, lootTable: 'enemy.beast', xpTier: 1,
    attacks: [A({ id: 'bite', kind: 'melee', windupSec: 0.4, reach: 1.4, damage: 9 }), A({ id: 'pounce', kind: 'pounce', windupSec: 0.8, activeSec: 0.4, reach: 5, minDist: 3, damage: 15, staggerPower: 5, knockback: 1.5 })], kit: { build: 1, scale: 0.9, hat: 'none', coat: 'hide', prop: 'none', mask: false } },
  elite: { id: 'elite', name: 'Champion', hp: 240, armor: 0.3, poise: 16, moveSpeed: 2, chaseSpeed: 4, perception: P(18, 12, 0.5, 2.4), blockChance: 0.3, evadeChance: 0.2, preferredDist: 0, flanks: false, callRadius: 14, retreatHpFrac: 0, shielded: false, lootTable: 'enemy.elite', xpTier: 3,
    attacks: [A({ id: 'combo_a', kind: 'melee', windupSec: 0.5, reach: 2, damage: 14 }), A({ id: 'rend', kind: 'melee', windupSec: 1.1, recoverSec: 1, reach: 2.4, halfArc: 1, damage: 30, staggerPower: 10, knockback: 2, parryable: false }), A({ id: 'dash', kind: 'charge', windupSec: 0.9, activeSec: 0.5, reach: 6, minDist: 4, damage: 18, staggerPower: 6, knockback: 2 })], kit: { build: 2, scale: 1.15, hat: 'tricorn', coat: 'longcoat', prop: 'cutlass', mask: false } },
  // Wildlife. Separate from the decorative island animals (fauna.ts): these have health, a perception cone and bite back.
  snake: { id: 'snake', name: 'Cave Snake', hp: 14, armor: 0, poise: 1, moveSpeed: 0.9, chaseSpeed: 3, perception: P(6, 5, 0.35, 2.4, 4), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0, retreatHpFrac: 0, shielded: false, lootTable: 'enemy.snake',
    attacks: [A({ id: 'strike', kind: 'melee', windupSec: 0.4, recoverSec: 0.9, reach: 1.2, halfArc: 0.5, damage: 7, staggerPower: 1, knockback: 0.2 })], kit: { build: 0, scale: 0.6, hat: 'none', coat: 'shirt', prop: 'none', mask: false, animal: 'snake' }, xpTier: 1 },
  // Whisper Steps ghost: floats (ordinary ground xz), roams slowly, swings its hands. See WRAITH_TUNING.
  wraith: { id: 'wraith', name: 'Whisper Wraith', hp: WRAITH_TUNING.hp, armor: WRAITH_TUNING.armor, poise: WRAITH_TUNING.poise, moveSpeed: WRAITH_TUNING.moveSpeed, chaseSpeed: WRAITH_TUNING.chaseSpeed,
    perception: P(WRAITH_TUNING.sightRange, WRAITH_TUNING.hearRange, WRAITH_TUNING.reactSec, WRAITH_TUNING.fov, WRAITH_TUNING.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0, wander: WRAITH_TUNING.roamers.wander, retreatHpFrac: 0, shielded: false, lootTable: WRAITH_TUNING.lootTable,
    attacks: [A({ id: 'swing', kind: 'melee', ...WRAITH_TUNING.swing })], kit: { build: 0, scale: 1.1, hat: 'none', coat: 'shirt', prop: 'none', mask: false, animal: 'wraith' }, xpTier: 1 },
  // Hushwater ambush crocodile: lies in wait, wakes at ~7 m, chases to ~10 m, gives up past ~16 m. See HUSHWATER_TUNING.
  croc: { id: 'croc', name: 'Marsh Crocodile', hp: HUSHWATER_TUNING.croc.hp, armor: HUSHWATER_TUNING.croc.armor, poise: HUSHWATER_TUNING.croc.poise, moveSpeed: HUSHWATER_TUNING.croc.moveSpeed, chaseSpeed: HUSHWATER_TUNING.croc.chaseSpeed,
    perception: P(HUSHWATER_TUNING.croc.sightRange, HUSHWATER_TUNING.croc.hearRange, HUSHWATER_TUNING.croc.reactSec, HUSHWATER_TUNING.croc.fov, HUSHWATER_TUNING.croc.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0,
    pursue: { keepRange: HUSHWATER_TUNING.croc.pursueRange, giveUpRange: HUSHWATER_TUNING.croc.giveUpRange }, retreatHpFrac: 0, shielded: false, lootTable: HUSHWATER_TUNING.croc.lootTable,
    attacks: [A({ id: 'bite', kind: 'melee', ...HUSHWATER_TUNING.croc.bite }), A({ id: 'death_roll', kind: 'pounce', ...HUSHWATER_TUNING.croc.deathRoll, maxDist: HUSHWATER_TUNING.croc.deathRoll.reach })],
    kit: { build: 1, scale: HUSHWATER_TUNING.croc.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'croc' }, xpTier: 1 },
  // Hushwater cave guard: the upright Killer Croc brute. Big arm swings; haymaker chains into a backhand. See HUSHWATER_TUNING.guard.
  croc_brute: { id: 'croc_brute', name: 'Killer Croc', hp: HUSHWATER_TUNING.guard.hp, armor: HUSHWATER_TUNING.guard.armor, poise: HUSHWATER_TUNING.guard.poise, moveSpeed: HUSHWATER_TUNING.guard.moveSpeed, chaseSpeed: HUSHWATER_TUNING.guard.chaseSpeed,
    perception: P(HUSHWATER_TUNING.guard.sightRange, HUSHWATER_TUNING.guard.hearRange, HUSHWATER_TUNING.guard.reactSec, HUSHWATER_TUNING.guard.fov, HUSHWATER_TUNING.guard.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: HUSHWATER_TUNING.guard.callRadius, wander: HUSHWATER_TUNING.guard.wander, retreatHpFrac: 0, shielded: false, lootTable: HUSHWATER_TUNING.guard.lootTable,
    attacks: [
      A({ id: 'overhead_slam', kind: 'melee', ...HUSHWATER_TUNING.guard.overheadSlam }),
      A({ id: 'sweeping_haymaker', kind: 'melee', ...HUSHWATER_TUNING.guard.haymaker, chain: { id: 'backhand', within: HUSHWATER_TUNING.guard.haymakerChainWithin } }),
      // Chain-only: maxDist 0 keeps the AI from opening with it.
      A({ id: 'backhand', kind: 'melee', ...HUSHWATER_TUNING.guard.backhand, maxDist: 0 }),
    ],
    kit: { build: 2, scale: HUSHWATER_TUNING.guard.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'killer_croc' }, xpTier: 3 },
  // Saltwick / Lone Palm primates. See PRIMATE_TUNING. Chimps are small and quick (grab-and-shove); gorillas bigger (grab, and now and then a ground pound); the silverback leads.
  chimp: { id: 'chimp', name: 'Chimpanzee', hp: PRIMATE_TUNING.chimp.hp, armor: PRIMATE_TUNING.chimp.armor, poise: PRIMATE_TUNING.chimp.poise, moveSpeed: PRIMATE_TUNING.chimp.moveSpeed, chaseSpeed: PRIMATE_TUNING.chimp.chaseSpeed,
    perception: P(PRIMATE_TUNING.chimp.sightRange, PRIMATE_TUNING.chimp.hearRange, PRIMATE_TUNING.chimp.reactSec, PRIMATE_TUNING.chimp.fov, PRIMATE_TUNING.chimp.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: PRIMATE_TUNING.chimp.callRadius, wander: PRIMATE_TUNING.wander,
    pursue: PRIMATE_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: PRIMATE_TUNING.chimp.lootTable,
    attacks: [A({ id: 'grab', kind: 'melee', ...PRIMATE_TUNING.chimp.grab }), A({ id: 'leap', kind: 'pounce', ...PRIMATE_TUNING.chimp.leap })],
    kit: { build: 1, scale: PRIMATE_TUNING.chimp.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'chimp' }, xpTier: 1 },
  gorilla: { id: 'gorilla', name: 'Gorilla', hp: PRIMATE_TUNING.gorilla.hp, armor: PRIMATE_TUNING.gorilla.armor, poise: PRIMATE_TUNING.gorilla.poise, moveSpeed: PRIMATE_TUNING.gorilla.moveSpeed, chaseSpeed: PRIMATE_TUNING.gorilla.chaseSpeed,
    perception: P(PRIMATE_TUNING.gorilla.sightRange, PRIMATE_TUNING.gorilla.hearRange, PRIMATE_TUNING.gorilla.reactSec, PRIMATE_TUNING.gorilla.fov, PRIMATE_TUNING.gorilla.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: PRIMATE_TUNING.gorilla.callRadius, wander: PRIMATE_TUNING.wander,
    pursue: PRIMATE_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: PRIMATE_TUNING.gorilla.lootTable,
    attacks: [A({ id: 'grab', kind: 'melee', ...PRIMATE_TUNING.gorilla.grab }), A({ id: 'pound', kind: 'melee', ...PRIMATE_TUNING.gorilla.pound, maxDist: PRIMATE_TUNING.gorilla.poundWithin }), A({ id: 'charge', kind: 'charge', ...PRIMATE_TUNING.gorilla.charge })],
    kit: { build: 2, scale: PRIMATE_TUNING.gorilla.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'gorilla' }, xpTier: 2 },
  silverback: { id: 'silverback', name: 'Silverback', hp: PRIMATE_TUNING.silverback.hp, armor: PRIMATE_TUNING.silverback.armor, poise: PRIMATE_TUNING.silverback.poise, moveSpeed: PRIMATE_TUNING.gorilla.moveSpeed, chaseSpeed: PRIMATE_TUNING.gorilla.chaseSpeed,
    perception: P(PRIMATE_TUNING.gorilla.sightRange, PRIMATE_TUNING.gorilla.hearRange, PRIMATE_TUNING.gorilla.reactSec, PRIMATE_TUNING.gorilla.fov, PRIMATE_TUNING.gorilla.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: PRIMATE_TUNING.silverback.callRadius, wander: PRIMATE_TUNING.wander,
    pursue: PRIMATE_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: PRIMATE_TUNING.silverback.lootTable,
    attacks: [
      A({ id: 'grab', kind: 'melee', ...PRIMATE_TUNING.gorilla.grab, damage: silverDamage(PRIMATE_TUNING.gorilla.grab.damage), chain: { id: 'pound', within: PRIMATE_TUNING.gorilla.grabChainWithin } }),
      A({ id: 'pound', kind: 'melee', ...PRIMATE_TUNING.gorilla.pound, damage: silverDamage(PRIMATE_TUNING.gorilla.pound.damage), maxDist: PRIMATE_TUNING.gorilla.poundWithin }),
      A({ id: 'charge', kind: 'charge', ...PRIMATE_TUNING.gorilla.charge, damage: silverDamage(PRIMATE_TUNING.gorilla.charge.damage), knockback: PRIMATE_TUNING.silverback.chargeKnockback }),
    ],
    kit: { build: 2, scale: PRIMATE_TUNING.silverback.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'gorilla', variant: 'silverback' }, xpTier: 2 },
  wolf_lesser: { id: 'wolf_lesser', name: 'Lesser Wolf', hp: WOLF_TUNING.lesser.hp, armor: WOLF_TUNING.lesser.armor, poise: WOLF_TUNING.lesser.poise, moveSpeed: WOLF_TUNING.lesser.moveSpeed, chaseSpeed: WOLF_TUNING.lesser.chaseSpeed, bodyRadius: WOLF_TUNING.lesser.bodyRadius,
    perception: P(WOLF_TUNING.lesser.sightRange, WOLF_TUNING.lesser.hearRange, WOLF_TUNING.lesser.reactSec, WOLF_TUNING.lesser.fov, WOLF_TUNING.lesser.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: true, callRadius: WOLF_TUNING.lesser.callRadius, wander: WOLF_TUNING.wander,
    pursue: WOLF_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: WOLF_TUNING.lesser.lootTable,
    attacks: [A({ id: 'bite', kind: 'melee', ...WOLF_TUNING.lesser.bite }), A({ id: 'lunge', kind: 'pounce', ...WOLF_TUNING.lesser.lunge })],
    kit: { build: 2, scale: WOLF_TUNING.lesser.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'wolf', variant: 'lesser' }, xpTier: 1 },
  wolf: { id: 'wolf', name: 'Alpha Wolf', hp: WOLF_TUNING.alpha.hp, armor: WOLF_TUNING.alpha.armor, poise: WOLF_TUNING.alpha.poise, moveSpeed: WOLF_TUNING.alpha.moveSpeed, chaseSpeed: WOLF_TUNING.alpha.chaseSpeed, bodyRadius: WOLF_TUNING.alpha.bodyRadius,
    perception: P(WOLF_TUNING.alpha.sightRange, WOLF_TUNING.alpha.hearRange, WOLF_TUNING.alpha.reactSec, WOLF_TUNING.alpha.fov, WOLF_TUNING.alpha.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: true, callRadius: WOLF_TUNING.alpha.callRadius, wander: WOLF_TUNING.wander,
    pursue: WOLF_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: WOLF_TUNING.alpha.lootTable,
    attacks: [A({ id: 'bite', kind: 'melee', ...WOLF_TUNING.alpha.bite }), A({ id: 'lunge', kind: 'pounce', ...WOLF_TUNING.alpha.lunge })],
    kit: { build: 2, scale: WOLF_TUNING.alpha.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'wolf', variant: 'alpha' }, xpTier: 2 },
  wolf_boss: { id: 'wolf_boss', name: 'Wolf Pack Leader', hp: WOLF_TUNING.boss.hp, armor: WOLF_TUNING.boss.armor, poise: WOLF_TUNING.boss.poise, moveSpeed: WOLF_TUNING.boss.moveSpeed, chaseSpeed: WOLF_TUNING.boss.chaseSpeed, bodyRadius: WOLF_TUNING.boss.bodyRadius,
    perception: P(WOLF_TUNING.boss.sightRange, WOLF_TUNING.boss.hearRange, WOLF_TUNING.boss.reactSec, WOLF_TUNING.boss.fov, WOLF_TUNING.boss.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: true, callRadius: WOLF_TUNING.boss.callRadius, wander: WOLF_TUNING.wander,
    pursue: WOLF_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: WOLF_TUNING.boss.lootTable,
    attacks: [A({ id: 'bite', kind: 'melee', ...WOLF_TUNING.boss.bite }), A({ id: 'lunge', kind: 'pounce', ...WOLF_TUNING.boss.lunge })],
    kit: { build: 2, scale: WOLF_TUNING.boss.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'wolf', variant: 'boss' }, xpTier: 3 },
  tiger: { id: 'tiger', name: 'Tiger', hp: TIGER_TUNING.hp, armor: TIGER_TUNING.armor, poise: TIGER_TUNING.poise, moveSpeed: TIGER_TUNING.moveSpeed, chaseSpeed: TIGER_TUNING.chaseSpeed, bodyRadius: TIGER_TUNING.bodyRadius,
    perception: P(TIGER_TUNING.sightRange, TIGER_TUNING.hearRange, TIGER_TUNING.reactSec, TIGER_TUNING.fov, TIGER_TUNING.loseSec), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: true, callRadius: TIGER_TUNING.callRadius, wander: TIGER_TUNING.wander,
    pursue: TIGER_TUNING.pursue, retreatHpFrac: 0, shielded: false, lootTable: TIGER_TUNING.lootTable,
    attacks: [A({ id: 'bite', kind: 'melee', ...TIGER_TUNING.bite }), A({ id: 'lunge', kind: 'pounce', ...TIGER_TUNING.pounce })],
    kit: { build: 2, scale: TIGER_TUNING.scale, hat: 'none', coat: 'hide', prop: 'none', mask: false, animal: 'tiger' }, xpTier: 1 },
  boar: { id: 'boar', name: 'Wild Boar', hp: 38, armor: 0, poise: 4, moveSpeed: 1.1, chaseSpeed: 4.6, perception: P(5, 6, 0.6, 2.2, 5), blockChance: 0, evadeChance: 0, preferredDist: 0, flanks: false, callRadius: 0, retreatHpFrac: 0, shielded: false, lootTable: 'enemy.boar',
    attacks: [A({ id: 'gore', kind: 'melee', windupSec: 0.6, recoverSec: 1, reach: 1.5, halfArc: 0.6, damage: 10, staggerPower: 4, knockback: 1.2 })], kit: { build: 1, scale: 0.8, hat: 'none', coat: 'shirt', prop: 'none', mask: false, animal: 'boar' }, xpTier: 1 },
};

/** Spawn variant for one Whisper Steps ghost tier (WRAITH_TUNING.tiers): roamers use the base wraith; guards and cave ghosts get more hp / armor / damage. */
export function wraithVariant(role: 'roamer' | 'guard' | 'cave', wander?: number): Partial<EnemyDef> {
  const base = ENEMIES.wraith, v: Partial<EnemyDef> = wander ? { wander } : {};
  if (role === 'roamer') return v;
  const t = WRAITH_TUNING.tiers[role];
  return { ...v, lootTable: role === 'guard' ? 'enemy.wraith_guard' : 'enemy.wraith_cave', hp: t.hp, armor: t.armor, poise: t.poise, perception: { ...base.perception, sightRange: t.sightRange }, attacks: base.attacks.map(a => ({ ...a, damage: t.damage })) };
}

export const getEnemy = (id: EnemyArchetypeId): EnemyDef | undefined => ENEMIES[id];
/** Per-island tuning: shallow-merge numeric overrides onto an archetype (id kept). */
export function enemyVariant(id: EnemyArchetypeId, o: Partial<Pick<EnemyDef, 'hp' | 'armor' | 'poise' | 'moveSpeed' | 'chaseSpeed' | 'lootTable' | 'callRadius'>> & { perception?: Partial<Perception> }): EnemyDef {
  const b = ENEMIES[id]; if (!b) throw new RangeError(`unknown archetype ${id}`);
  const { perception, ...rest } = o;
  return { ...b, ...rest, perception: { ...b.perception, ...perception } };
}

export function validateEnemy(e: EnemyDef): string[] {
  const x: string[] = [];
  const fin = (k: string, v: number, min = 0) => { if (!Number.isFinite(v) || v < min) x.push(`${e.id}.${k} must be finite and >= ${min}`); };
  fin('hp', e.hp, 1); fin('poise', e.poise); fin('moveSpeed', e.moveSpeed, 0.1); fin('chaseSpeed', e.chaseSpeed, 0.1);
  if (!(e.armor >= 0 && e.armor <= 0.9)) x.push(`${e.id}.armor must be 0..0.9`);
  fin('perception.sightRange', e.perception.sightRange, 1); fin('perception.hearRange', e.perception.hearRange, 0); fin('perception.reactSec', e.perception.reactSec);
  if (e.attacks.length === 0) x.push(`${e.id}: needs at least one attack`);
  for (const a of e.attacks) {
    for (const k of ['windupSec', 'activeSec', 'recoverSec', 'reach', 'damage', 'staggerPower', 'knockback', 'minDist', 'maxDist'] as const) fin(`${a.id}.${k}`, a[k]);
    if (a.windupSec < 0.3) x.push(`${e.id}.${a.id}: windup < 0.3s is unreadable`);
    if (a.maxDist < a.minDist) x.push(`${e.id}.${a.id}: maxDist < minDist`);
    if (a.damage >= 25 && a.windupSec < 1) x.push(`${e.id}.${a.id}: heavy hit (>=25) needs windup >= 1s`);
  }
  if (!/^[a-z_]+\.[a-z_]+$/.test(e.lootTable)) x.push(`${e.id}.lootTable must look like scope.name`);
  return x;
}
export function validateEnemyTable(t: Readonly<Record<EnemyArchetypeId, EnemyDef>> = ENEMIES): string[] {
  const x: string[] = [];
  for (const id of ENEMY_ARCHETYPES) { if (!t[id]) x.push(`missing archetype ${id}`); else if (t[id].id !== id) x.push(`${id}: id mismatch`); }
  for (const e of Object.values(t)) x.push(...validateEnemy(e));
  return x;
}
export type { ItemId };
