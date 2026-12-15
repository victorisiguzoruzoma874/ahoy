// AHOY balance numbers. CONTRACT FILE — single source of truth for every tunable value
// (GDD Appendix A items that are "to be decided"). Never hardcode these elsewhere.
// All values are first-pass placeholders for the vertical slice.

import type { CargoKind, FactionId, MerchantItem, ShipClassId } from './types.js';

// ───────── World ─────────
export const WORLD_SIZE = 2400;              // square ocean, coordinates in [-WORLD_SIZE/2, WORLD_SIZE/2]
export const HARBOR_RADIUS = 70;
/** Faction harbors sit near the four corners of the ocean (GDD §3.5: each faction has a starting port). */
export const HARBOR_POSITIONS: Record<FactionId, { x: number; z: number }> = {
  tide_reavers: { x: -950, z: -950 },
  ember_fleet: { x: 950, z: -950 },
  saltborn: { x: -950, z: 950 },
  stormcallers: { x: 950, z: 950 },
};
/** Ships of other factions take damage per second while inside an enemy harbor (keeps spawn safe). */
export const ENEMY_HARBOR_DPS = 25;

// ───────── Ships (GDD §4) ─────────
export interface ShipClassStats {
  displayName: string;
  role: string;
  crewMin: number;
  crewCapacity: number;
  maxHull: number;
  maxSpeed: number;          // m/s at full sail
  acceleration: number;      // m/s²
  turnRate: number;          // rad/s at full steer
  cargoCapacity: number;     // cargo units
  maxAmmo: number;           // default onboard rounds
  repairRate: number;        // hole severity patched per second per repairing crew member
  bailRate: number;          // waterLevel removed per second per bailing crew member
  gunsPerSide: number;       // cannonballs per broadside volley
  bowGuns: number;
  fishersAllowed: number;    // max crew fishing at once (GDD §5.2)
  length: number;            // hull length (m), used for hit tests & rendering
  beam: number;              // hull width (m)
  craftCostGold: number;
  craftCostMaterials: number;
}

/** Sailing speed boost over the original GDD numbers below: top speed and acceleration scale together (so the time to
 *  reach full speed is unchanged); turning gets a smaller lift so the bigger turning circle still feels responsive.
 *  One place to tune how fast every ship sails (server physics, client prediction, NPC AI and the shipyard read it). */
export const SAILING_SPEED_BOOST = 1.3;
/** Hard ceiling on any ship's speed (m/s). The fastest class at full sail sits exactly on it; the others keep their
 *  original proportions below it, and acceleration is scaled the same way so time-to-top-speed is unchanged. */
export const SHIP_SPEED_CAP = 7;
export const SAILING_TURN_BOOST = 1.1;

const BASE_SHIP_CLASSES: Record<ShipClassId, ShipClassStats> = {
  light_skiff:    { displayName: 'Light Skiff',    role: 'Starter / Raider', crewMin: 1,  crewCapacity: 3,  maxHull: 100, maxSpeed: 14,  acceleration: 3.0, turnRate: 0.75, cargoCapacity: 20,  maxAmmo: 24,  repairRate: 0.30, bailRate: 0.10, gunsPerSide: 1, bowGuns: 1, fishersAllowed: 1, length: 10, beam: 3.5, craftCostGold: 0,     craftCostMaterials: 0 },
  coastal_cutter: { displayName: 'Coastal Cutter', role: 'Fast Trader',      crewMin: 3,  crewCapacity: 5,  maxHull: 160, maxSpeed: 15,  acceleration: 2.6, turnRate: 0.62, cargoCapacity: 45,  maxAmmo: 40,  repairRate: 0.30, bailRate: 0.09, gunsPerSide: 2, bowGuns: 1, fishersAllowed: 2, length: 14, beam: 4.5, craftCostGold: 400,   craftCostMaterials: 30 },
  storm_brig:     { displayName: 'Storm Brig',     role: 'Balanced Combat',  crewMin: 5,  crewCapacity: 8,  maxHull: 260, maxSpeed: 12.5,acceleration: 2.0, turnRate: 0.48, cargoCapacity: 70,  maxAmmo: 80,  repairRate: 0.28, bailRate: 0.07, gunsPerSide: 4, bowGuns: 2, fishersAllowed: 3, length: 20, beam: 6,   craftCostGold: 1200,  craftCostMaterials: 90 },
  iron_frigate:   { displayName: 'Iron Frigate',   role: 'Heavy Fighter',    crewMin: 8,  crewCapacity: 12, maxHull: 420, maxSpeed: 11,  acceleration: 1.6, turnRate: 0.38, cargoCapacity: 110, maxAmmo: 140, repairRate: 0.25, bailRate: 0.05, gunsPerSide: 6, bowGuns: 2, fishersAllowed: 4, length: 28, beam: 8,   craftCostGold: 3000,  craftCostMaterials: 220 },
  sovereign:      { displayName: 'Sovereign',      role: 'Flagship',         crewMin: 12, crewCapacity: 18, maxHull: 650, maxSpeed: 10,  acceleration: 1.2, turnRate: 0.30, cargoCapacity: 170, maxAmmo: 220, repairRate: 0.22, bailRate: 0.04, gunsPerSide: 9, bowGuns: 3, fishersAllowed: 6, length: 38, beam: 10,  craftCostGold: 7000,  craftCostMaterials: 500 },
};

const SPEED_SCALE = SHIP_SPEED_CAP / Math.max(...Object.values(BASE_SHIP_CLASSES).map(c => c.maxSpeed));

export const SHIP_CLASSES: Record<ShipClassId, ShipClassStats> = Object.fromEntries(
  (Object.entries(BASE_SHIP_CLASSES) as [ShipClassId, ShipClassStats][]).map(([id, c]) => [id, {
    ...c,
    maxSpeed: Math.round(c.maxSpeed * SPEED_SCALE * 100) / 100,
    acceleration: Math.round(c.acceleration * SPEED_SCALE * 100) / 100,
    turnRate: Math.round(c.turnRate * SAILING_TURN_BOOST * 1000) / 1000,
  }]),
) as Record<ShipClassId, ShipClassStats>;

/** Speed multiplier per sail level. */
export const SAIL_SPEED_FACTOR = [0, 0.4, 0.7, 1.0, 1.5, 2.2] as const;
/** Highest sail setting. Levels: 0 furled, 1-3 as before (up to the old 5 m/s), 4 fast, 5 = "Speed 5" (top). */
export const MAX_SAIL_LEVEL = 5;
/** Speed 5 is the only stop allowed above SHIP_SPEED_CAP: its own ceiling, SHIP_SPEED_CAP × its sail factor, so the
 *  fastest class reaches 15.4 m/s while sail 1-3 stay at the 7 m/s cap (raised from 5 m/s: +40 % overall). */
export const SPEED5_SAIL_LEVEL = 5;
export const SHIP_SPEED5_CAP = SHIP_SPEED_CAP * SAIL_SPEED_FACTOR[SPEED5_SAIL_LEVEL];
/** Per-level ceiling: levels 0-3 keep SHIP_SPEED_CAP; levels 4-5 may exceed it by their sail factor. */
export function sailSpeedCap(sail: number): number { return SHIP_SPEED_CAP * Math.max(1, SAIL_SPEED_FACTOR[sail] ?? 1); }
/** Speed 5 trades agility for pace: turn rate is multiplied by this so the wider circle stays controllable. */
export const SPEED5_TURN_FACTOR = 0.85;

// ───────── Factions (GDD §3, §3.6) — multipliers applied on top of ship stats ─────────
export interface FactionMods {
  displayName: string;
  color: string;             // hex for flags/UI
  speed: number;
  turn: number;
  hull: number;
  cannonDamage: number;
  cannonRange: number;
  repair: number;
  fishing: number;
  hungerRate: number;
  reload: number;            // <1 = faster reload
  identity: string;
}
export const FACTIONS: Record<FactionId, FactionMods> = {
  tide_reavers: { displayName: 'Tide Reavers', color: '#c0392b', speed: 1.08, turn: 1.05, hull: 0.95, cannonDamage: 1.0,  cannonRange: 0.95, repair: 1.0,  fishing: 1.0,  hungerRate: 1.0,  reload: 0.95, identity: 'Aggressive raiders and boarding specialists.' },
  ember_fleet:  { displayName: 'Ember Fleet',  color: '#e67e22', speed: 0.94, turn: 0.95, hull: 1.12, cannonDamage: 1.15, cannonRange: 1.12, repair: 1.0,  fishing: 1.0,  hungerRate: 1.0,  reload: 1.05, identity: 'Heavy naval combat specialists.' },
  saltborn:     { displayName: 'Saltborn',     color: '#27ae60', speed: 1.0,  turn: 1.0,  hull: 1.0,  cannonDamage: 0.95, cannonRange: 1.0,  repair: 1.3,  fishing: 1.35, hungerRate: 0.85, reload: 1.0,  identity: 'Balanced sailors and survival specialists.' },
  stormcallers: { displayName: 'Stormcallers', color: '#2980b9', speed: 1.12, turn: 1.12, hull: 0.92, cannonDamage: 0.95, cannonRange: 1.0,  repair: 1.0,  fishing: 1.0,  hungerRate: 1.05, reload: 0.9,  identity: 'Mobile raiders and sabotage specialists.' },
};
/** Neutral modifiers for NPC ships. */
export const NPC_MODS: FactionMods = { displayName: 'Smugglers', color: '#555555', speed: 0.85, turn: 0.9, hull: 0.9, cannonDamage: 0.7, cannonRange: 0.9, repair: 1, fishing: 1, hungerRate: 0, reload: 1.3, identity: 'NPC vessels' };

// ───────── Cannons (GDD §6.1) ─────────
export const CANNON = {
  muzzleSpeed: 55,           // m/s
  gravity: 9.81,
  defaultPitch: 0.12,        // radians elevation if client sends none
  maxPitch: 0.35,
  spreadRad: 0.04,           // random yaw spread per ball
  damage: 14,                // per ball hit before faction multiplier
  holeChance: 0.6,           // chance a hit opens a new hole
  holeSeverityMin: 0.25,
  holeSeverityMax: 0.6,
  reloadSec: { port: 4.0, starboard: 4.0, bow: 2.5 },
  maxRange: 260,             // projectiles removed after traveling this far
  hitHeight: 4,              // y below which a ball can hit a hull
};

// ───────── Flooding & sinking (GDD §5.3, §5.4, §6.3) ─────────
export const FLOOD = {
  /** waterLevel gained per second per 1.0 of total hole severity. */
  inflowPerSeverity: 0.018,
  /** Ship speed multiplier at waterLevel=1 (linearly interpolated from 1 at 0). */
  speedAtFull: 0.35,
  /** Hull health fraction below which speed is also reduced. */
  lowHullThreshold: 0.35,
  lowHullSpeedFactor: 0.8,
  /** When hull health hits 0, a catastrophic hole of this severity is added. */
  breachSeverity: 1.5,
  /** Seconds a sunk ship remains visible (sinking animation) before removal. */
  sinkRemoveDelay: 6,
};

// ───────── v4: Ship mechanic spec (docs/TASKS-v4-ships.md) ─────────
/** Torn sails (spec §6.1). */
export const SAIL_DAMAGE = {
  /** Chance a cannonball hit also tears the sails. */
  tearChance: 0.35,
  /** sailDamage added per tearing hit. */
  perTear: 0.12,
  /** Speed multiplier at sailDamage = 1 (linear from 1 at 0). */
  speedAtFull: 0.55,
  /** sailDamage mended per second per repairing crew member — only once there are no holes and no sabotage. */
  repairRate: 0.05,
};

/** Listing (spec §6.1): the ship leans toward the side whose holes let in more water. */
export const LIST = {
  /** Max roll (radians) at waterLevel = 1 with every hole on one side. */
  maxRad: 0.26,
  /** Roll per unit waterLevel that is always present when flooded (squat, not side-specific). Kept small. */
  floodPitchRad: 0.04,
};

/** Hole placement (spec §6): heights at which cannonball hits open holes. */
export const HOLE_PLACEMENT = {
  /** Hits land between these fractions of the hull side (0 = waterline, 1 = gunwale). */
  heightMin: 0.05,
  heightMax: 0.75,
  /** Hull-ends margin: `along` is clamped to ±(0.5 − this). */
  endMargin: 0.06,
};

/**
 * Physical station spots per tier (spec §5, §5.1, builder priority 5): ONE body per spot. Humans and NPC sailors both
 * occupy spots; humans take precedence (an NPC assignment is capped at spots − humans there). Fishing = fishersAllowed.
 * The client's deck anchors (client/src/world/deck.ts) must provide at least this many spots per station.
 */
export const STATION_SPOTS: Record<ShipClassId, Record<'helm' | 'cannons' | 'repair' | 'bail' | 'fishing', number>> = {
  light_skiff:    { helm: 1, cannons: 2, repair: 1, bail: 1, fishing: 1 },
  coastal_cutter: { helm: 1, cannons: 2, repair: 2, bail: 1, fishing: 2 },
  storm_brig:     { helm: 1, cannons: 4, repair: 2, bail: 2, fishing: 3 },
  iron_frigate:   { helm: 1, cannons: 6, repair: 3, bail: 3, fishing: 4 },
  sovereign:      { helm: 1, cannons: 8, repair: 4, bail: 4, fishing: 6 },
};

/**
 * v4 Phase C: walking on deck and station claims (docs/v4-onboard-design.md §2, §5.3). Positions are ship-body-local
 * (+X port, +Z bow). The server never simulates walking; it validates `deck_pos` and checks claims against the anchors.
 */
export const DECK = {
  /** Walk speed on deck (m/s), same as the client crew figures (crew.ts WALK_SPEED). */
  walkSpeed: 2.1,
  /** Run multiplier (Shift). */
  runMult: 1.5,
  /** Max distance (m) from a spot / patch point / the ammo crate when claiming it. */
  claimTol: 2.0,
  /** claimTol on the light skiff (anchors are only ~0.85 m apart there). */
  claimTolSkiff: 1.5,
  /** Quick-travel (set_station without a spot, keys 1–5) costs distance ÷ walkSpeed, capped at this (s). */
  travelCapSec: 4,
  /** Client: proximity prompt radius (m). */
  promptR: 1.1,
  /** Client: deck_pos send rate while moving (Hz). */
  posHz: 5,
  /** Server deck_pos rate limit: token bucket burst and refill per second (excess dropped silently). */
  posBurst: 8,
  posPerSec: 6,
  /** Speed check: hypot(Δ) ≤ walkSpeed × runMult × max(Δt, posMinDt) × posSlack + posPad. */
  posMinDt: 0.2,
  posSlack: 1.3,
  posPad: 0.3,
  /** Coarse deck box: |z| ≤ L/2 − boundsZ, |x| ≤ (beam/2)·halfWidth(z/L + 0.5) − boundsX. */
  boundsZ: 0.5,
  boundsX: 0.3,
  /** Five rejected deck_pos within rejectWindowSec stop broadcasting your `pos` for muteSec. */
  rejectMax: 5,
  rejectWindowSec: 10,
  muteSec: 5,
  /** Walking farther than this (m) from the ammo crate stops loading. */
  crateStopDist: 1,
};

/**
 * v4 Phase C: ready rack at the guns (design §3.6). Firing draws from a per-ship rack carved out of the magazine and
 * refilled from it (rack + ammo ≤ maxAmmo, never minted). NPC ships are exempt. OFF until balanced (open question Q4):
 * with `enabled: false` firing, buying and the wire are exactly as before.
 */
export const AMMO_RACK = {
  enabled: false as boolean,
  /** rackMax = volleys × (2·gunsPerSide + bowGuns). */
  volleys: 2,
  /** Refill rates as fractions of the class's sustained demand D = 2·gunsPerSide/reloadSec.port + bowGuns/reloadSec.bow. */
  trickle: 0.6,
  /** Per NPC sailor assigned to cannons. */
  npcGunner: 0.15,
  /** One human holding F at the crate (× their gunnery skill bonus). */
  loader: 0.6,
  /** Min seconds between "Guns not loaded" errors to one player. */
  emptyErrorSec: 1.5,
};

// ───────── Hunger (GDD §5.1, §5.2) ─────────
export const HUNGER = {
  ratePerSec: 0.35,          // hunger points gained per second at sea (×faction mod)
  max: 100,
  autoEatThreshold: 40,      // crew eats from food stores when hunger above this
  foodRestores: 12,          // hunger removed per food unit eaten
  eatIntervalSec: 2,         // at most one food unit eaten per interval
  /** Penalty tiers: hunger >= threshold → multipliers. */
  tiers: [
    { threshold: 85, speed: 0.75, fishing: 0.5, reload: 1.5, damage: 0.75, label: 'Starving' },
    { threshold: 60, speed: 0.9,  fishing: 0.75, reload: 1.2, damage: 0.9,  label: 'Hungry' },
  ],
  startingFood: 5,
};

// ───────── Fishing (GDD §5.2) ─────────
export const FISHING = {
  /** Seconds per catch attempt per fisher (before hunger/faction mods). */
  attemptSec: 5,
  /** Fishing only works when ship speed below this (m/s). */
  maxSpeed: 4,
  /** Catch table — weights. Fish go to the food store first (and cargo 'fish' if store is full). */
  table: [
    { kind: 'fish' as CargoKind, amount: 1, weight: 70 },
    { kind: 'materials' as CargoKind, amount: 1, weight: 20 },
    { kind: 'treasure' as CargoKind, amount: 1, weight: 3 },
    { kind: null, amount: 0, weight: 7 },   // nothing
  ],
  foodStoreMax: 20,
};

// ───────── Economy (GDD §8, §10, §18.2) ─────────
/** Base value in Gold Coins of one cargo unit. */
export const CARGO_VALUE: Record<CargoKind, number> = { fish: 4, materials: 10, trade_goods: 25, treasure: 120 };
/** Merchants pay better than harbors (GDD §8.3). Harbor sale multiplier applied on extraction. */
export const MERCHANT_SELL_MULT = 1.25;
export const HARBOR_SELL_MULT = 1.0;
/** Spec §2 (fight mechanics): bigger ships bank more gold. Multiplies the extraction payout's gold (purse + cargo sold),
 *  never materials. Applied once, at banking time, so purse sources (sales, chests, bounties) never compound.
 *  The Light Skiff stays at exactly 1. */
export const SHIP_REWARD_MULT: Record<ShipClassId, number> = { light_skiff: 1, coastal_cutter: 1.15, storm_brig: 1.3, iron_frigate: 1.5, sovereign: 1.75 };
/** Materials are banked as materials on extraction (for crafting), not sold. */
export const MERCHANT_PRICES: Record<MerchantItem, { price: number; amount: number; stock: number }> = {
  ammo:       { price: 3,  amount: 1, stock: 60 },   // price per round
  food:       { price: 6,  amount: 1, stock: 30 },
  materials:  { price: 14, amount: 1, stock: 25 },
  repair_kit: { price: 40, amount: 1, stock: 5 },    // stored aboard (ShipPrivate.repairKits); an Overhaul (REPAIR) spends one
};
export const MERCHANT = {
  count: 4,
  tradeRadius: 45,
  lifetimeSec: 180,          // stays in place this long, then relocates (GDD §8.2)
  restockOnRelocate: true,
  minDistFromHarbor: 300,
};
/**
 * Weapon acquisition (equipment panel, merchants, missions). Tier I weapons are bought in gold at island merchants
 * (islands-mod/merchants.ts reads these) or earned from a mission (saltborn/quests.ts); upgrades stay with the smith
 * (UPGRADE_COSTS). Combat stats live in combat/weapons.ts. `drawHoldSec` is how long a drawn weapon stays out after the
 * last combat action before the character sheathes it (client combat-input.ts mirrors it as SHEATHE_AFTER_SEC).
 */
export const WEAPON_ECONOMY = {
  /** Gold price of a tier-I weapon per family, at the merchants that stock it. */
  price: { dagger: 60, cutlass: 100, deagle: 240 } as Record<'dagger' | 'cutlass' | 'deagle', number>,
  /** Player level a merchant requires before it sells the pistol. */
  deagleMinLevel: 3,
  /** Mission reward: gold added to the earned weapon. */
  missionGold: 15,
  drawHoldSec: 4,
};
export const LOBBY = {
  ammoPackPrice: 30,
  ammoPackRounds: 10,
  maxAmmoPacksPerLaunch: 5,
  startingGold: 200,
};

// ───────── Sinking & extraction (GDD §6.4, §7) ─────────
export const SINK = {
  /** Fraction of purse + cargo value the sunk crew keeps (credited as banked gold). */
  crewRetainFraction: 0.15,
  /** Rest drops in a floating chest worth this fraction (some value is destroyed). */
  chestFraction: 0.85,
  chestDespawnSec: 120,
  chestPickupRadius: 12,
  /** Gold reward for sinking an enemy player ship / NPC ship, added to the shooter's purse. */
  bountyPlayerShip: 300,
  bountyNpcShip: 150,
};
export const EXTRACTION = {
  temporaryCount: 3,
  radius: 50,
  lifetimeSec: 240,
  /** Ship must be slower than this (m/s) to extract. */
  maxSpeed: 3,
};

// ───────── World content ─────────
export const WRECKS = { count: 6, salvageRadius: 30, salvagePerSec: 0.05, maxSpeed: 4, lootValueUnits: 12 };
/** NPC smugglers. `aggroRadius` = the farthest a DETECTED hostile ship is engaged from (detection itself is NPC_AI).
 *  `startingCargoUnits` = Light Skiff trade goods; bigger classes carry NPC_AI.classes[cls].cargo instead. */
export const NPC_SHIPS = { count: 5, aggroRadius: 160, fireRange: 140, startingCargoUnits: 8 };

/**
 * NPC smuggler behaviour (server/src/world/npc.ts + npc-awareness.ts): temperaments, stops, awareness/detection of
 * ships and swimmers, fight-or-flee, swimmer alarms / boarder repelling, and class-scaled spawning & strength.
 * Rates are per second; awareness is 0..1 per (NPC, threat). A ship is DETECTED when its awareness reaches 1; a
 * swimmer by a seeded roll whose hazard grows with awareness (certain at 1) — a chance, never a certainty.
 */
export const NPC_AI = {
  /** Temperaments rolled from the world rng at spawn. `weight` = spawn share; `courage` = largest threat/self strength
   *  ratio (√ of hull × guns, see npc-awareness combatPower) the NPC still fights; below `fleeHullFrac` of its hull it
   *  always runs; `vigilance` multiplies every awareness gain (lookout quality); `pauseMult` scales the gap between stops. */
  temperaments: {
    bold:   { weight: 0.3,  courage: 1.7,  fleeHullFrac: 0.2,  vigilance: 1.1,  pauseMult: 1.4 },
    steady: { weight: 0.45, courage: 1.25, fleeHullFrac: 0.35, vigilance: 1.0,  pauseMult: 1.0 },
    timid:  { weight: 0.25, courage: 0.9,  fleeHullFrac: 0.5,  vigilance: 0.85, pauseMult: 0.75 },
  },
  /** Per-ship jitter on courage and vigilance (× rand(1 − j, 1 + j)) so two NPCs of one temperament still differ. */
  temperamentJitter: 0.12,

  // ── A. Periodic stops (windows for swimmers to approach and sabotage)
  pause: {
    /** Fraction of NPCs that never stop at all. */
    neverChance: 0.2,
    /** Each ship's mean gap between stops is rolled in this range (s) at spawn (× temperament pauseMult)... */
    gapSec: [25, 70] as const,
    /** ...and each actual gap is that mean × rand(1 − gapJitter, 1 + gapJitter): no two ships stop in sync. */
    gapJitter: 0.5,
    /** Each ship's base stop length is rolled in this range (s) at spawn; each stop is base × rand(1 ∓ durationJitter). */
    durationSec: [4, 10] as const,
    durationJitter: 0.3,
    /** Lookouts slack off while stopped: awareness gains × this. */
    vigilanceMult: 0.75,
    /** No stop starts while any threat's awareness is at or above this (the crew is already uneasy). */
    maxThreatLevel: 0.35,
  },

  // ── B. Awareness of hostile SHIPS (deterministic build-up; detected at 1)
  ship: {
    /** Awareness only builds inside this range (m); beyond it, it decays. (Old NPCs saw everything inside 160 m at once.) */
    detectRange: 220,
    /** Inside this range a ship is detected at once (point blank). */
    instantRange: 40,
    /** Seconds to notice a ship when every factor is 1. */
    noticeSec: 4,
    /** Proximity factor: c = (detectRange − d) / (detectRange − instantRange); prox = proxFloor + (proxMax − proxFloor)·c². */
    proxFloor: 0.15,
    proxMax: 2.2,
    /** Speed factor from speedMin (dead in the water) to speedMax (≥ fastSpeed m/s, i.e. under full sail). */
    speedMin: 0.6,
    speedMax: 1.5,
    fastSpeed: SHIP_SPEED_CAP,
    /** Lookout arc: factor dead ahead / dead astern (cosine blend between; ~0.9 abeam). */
    aheadMult: 1.3,
    asternMult: 0.45,
    /** Hull size factor = (length / sizeRefLength)^sizeExp — big ships are easier to spot. */
    sizeRefLength: 14,
    sizeExp: 0.5,
    /** Awareness lost per second while out of range. */
    decayPerSec: 0.12,
    /** A detected ship stays tracked out to this range (m); beyond it awareness decays and it is lost below forgetLevel. */
    trackRange: 320,
    forgetLevel: 0.4,
    /** A player cannon fired within this range (m) of an NPC = instant detection of the shooter. Being hit = instant too. */
    hearGunfireRange: 300,
  },

  // ── B. Awareness of SWIMMERS / boarders (much harder to notice; a seeded chance)
  swimmer: {
    /** Awareness only builds inside this range (m) of the hull centre. */
    detectRange: 70,
    /** Gain per second = gainPerSec × proximity² × noise × lookout arc × vigilance (proximity = 1 − d / detectRange). */
    gainPerSec: 0.28,
    /** Awareness lost per second (a far, quiet swimmer's awareness settles near 0). */
    decayPerSec: 0.1,
    /** Detection hazard per second = hazardPerSec × awareness²; detection is certain at awareness 1. */
    hazardPerSec: 0.6,
    /** Noise from swim speed v: noiseStill + (1 − noiseStill)·min(1, v / BOARDING.swimSpeed)² — treading water or a slow
     *  half-stick swim is quiet; the automatic GAMEPLAY chase burst adds no noise (it is an assist, not a choice). */
    noiseStill: 0.3,
    /** Climbing the hull is loud. */
    climbNoise: 1.8,
    /** Lookout arc for swimmers (low in the water; astern is a blind spot). */
    aheadMult: 1.2,
    asternMult: 0.6,
    /** On deck: an undetected boarder gets this long before the crew can notice at all... */
    deckGraceSec: 6,
    /** ...then awareness builds at this rate per second (× deckActionMult while working an action). */
    deckGainPerSec: 0.07,
    deckActionMult: 1.5,
    /** A detected swimmer is forgotten once farther than this (m) and its awareness has decayed below forgetLevel. */
    forgetRange: 90,
    forgetLevel: 0.3,
  },

  // ── B. Reactions
  stance: {
    /** Inside this range (m) running is hard: the courage threshold × cornerMult (cornered NPCs fight). */
    cornerRange: 60,
    cornerMult: 1.35,
    /** While already fighting, flee only once the ratio exceeds courage × this (hysteresis, no flip-flopping). */
    fightHysteresis: 1.15,
    /** Fleeing ends once the threat is this far (m) or lost. */
    safeRange: 320,
    /** Sail while fleeing / evading swimmers (3 = full). */
    fleeSail: 3 as const,
    /** Flee steering is pushed away from harbors inside (HARBOR_RADIUS + npcHarborAvoid + harborMargin) and from the
     *  world edge inside edgeMargin (m). */
    harborMargin: 150,
    edgeMargin: 180,
  },
  alarm: {
    /** After spotting a swimmer the NPC sails away from it at fleeSail for this long (s), or until it is evadeClearRange m off. */
    evadeSec: 12,
    evadeClearRange: 60,
    /** The deck crew reaches a detected climber / boarder this long (s) after the alarm and knocks them into the sea... */
    repelDelaySec: 2.5,
    /** ...dealing this damage (BOARDING.maxHp is 30). */
    repelDamage: 8,
    /** The alarm lasts this long (s); meanwhile the deck crew clears sabotage × repairMult faster. */
    alarmSec: 20,
    repairMult: 2.5,
  },

  // ── C. Class scaling
  /** Strength and rewards per NPC class. Hull / ammo / guns already scale through SHIP_CLASSES (× NPC_MODS).
   *  `repairers` / `bailers` = crew-equivalents at each station (the old flat value was 0.6); `aimMult` × SERVER.npcAimError
   *  (bigger crews aim better); `cargo` = starting hold (bigger hulls are worth more); `bountyMult` × SINK.bountyNpcShip.
   *  The Light Skiff row reproduces the old smuggler exactly. */
  classes: {
    light_skiff:    { tier: 0, repairers: 0.6, bailers: 0.6, aimMult: 1.0,  bountyMult: 1,   cargo: { trade_goods: 8 } },
    coastal_cutter: { tier: 1, repairers: 0.9, bailers: 0.9, aimMult: 0.9,  bountyMult: 1.5, cargo: { trade_goods: 14 } },
    storm_brig:     { tier: 2, repairers: 1.4, bailers: 1.3, aimMult: 0.8,  bountyMult: 2.5, cargo: { trade_goods: 22, materials: 6 } },
    iron_frigate:   { tier: 3, repairers: 2.0, bailers: 1.8, aimMult: 0.7,  bountyMult: 4,   cargo: { trade_goods: 30, materials: 10, treasure: 1 } },
    sovereign:      { tier: 4, repairers: 2.6, bailers: 2.3, aimMult: 0.65, bountyMult: 6,   cargo: { trade_goods: 40, materials: 14, treasure: 2 } },
  } as Record<ShipClassId, { tier: number; repairers: number; bailers: number; aimMult: number; bountyMult: number; cargo: Partial<Record<CargoKind, number>> }>,
  /** Spawn class weights by the class of the player ship(s) an NPC is spawned for. Small prey always stays likely. */
  spawnWeights: {
    light_skiff:    { light_skiff: 6, coastal_cutter: 3, storm_brig: 1,   iron_frigate: 0,   sovereign: 0 },
    coastal_cutter: { light_skiff: 4, coastal_cutter: 4, storm_brig: 2,   iron_frigate: 0.5, sovereign: 0 },
    storm_brig:     { light_skiff: 3, coastal_cutter: 3, storm_brig: 3,   iron_frigate: 1.5, sovereign: 0.3 },
    iron_frigate:   { light_skiff: 3, coastal_cutter: 2, storm_brig: 3,   iron_frigate: 3,   sovereign: 1 },
    sovereign:      { light_skiff: 3, coastal_cutter: 2, storm_brig: 2.5, iron_frigate: 3,   sovereign: 2 },
  } as Record<ShipClassId, Record<ShipClassId, number>>,
  /** No players at sea: the old smuggler mix (2 skiffs : 1 cutter). */
  spawnWeightsEmpty: { light_skiff: 2, coastal_cutter: 1, storm_brig: 0, iron_frigate: 0, sovereign: 0 } as Record<ShipClassId, number>,
  /** Classes of this tier and above are "large"; at most floor(maxLargeFrac × NPC_SHIPS.count) NPCs may be large at once. */
  largeTier: 2,
  maxLargeFrac: 0.5,
  /** Chance a (re)spawn is placed near a random player ship (between these radii, m) and scaled for that ship alone;
   *  otherwise it spawns anywhere, scaled for the whole fleet at sea. */
  spawnNearChance: 0.6,
  spawnNearMin: 450,
  spawnNearMax: 640,
};

// ───────── War (GDD §11) ─────────
export const WAR = {
  durationDays: 21,
  goldToShardRate: 100,      // 100 leftover gold → 1 Sea Shard
  scorePerExtractedGold: 1,
  scorePerShipSunk: 50,
};

export const MAX_PLAYER_NAME = 20;
export const MAX_CHAT_LEN = 200;

// ───────── v2: NPC crew (GDD §12) ─────────
/**
 * Spec §2 — hull repairs with merchant materials. A repair is channelled for `seconds` (the ship keeps taking damage
 * meanwhile, so it is never invincible), then restores `hullFrac` × max hull, capped at max. Costs are paid up front;
 * without enough materials / kits the repair does not start. Repair crew (players + NPCs at the repair station) speed
 * the channel. One repair at a time.
 */
export const REPAIR = {
  patch:    { label: 'Patch',    materials: 3, kits: 0, hullFrac: 0.12, seconds: 4 },
  overhaul: { label: 'Overhaul', materials: 2, kits: 1, hullFrac: 0.35, seconds: 7, sealsWorstHole: true },
  /** Hull fraction below which the HUD flags the ship as critical (repairs stay allowed at any health). */
  criticalFrac: 0.3,
  /** Each repair-station crew member cuts the channel time by this fraction (capped). */
  crewSpeedup: 0.15,
  maxSpeedup: 0.5,
} as const;

export const NPC_CREW = {
  hireCost: 15,              // banked gold per NPC sailor per voyage
  /** Work rate of one NPC relative to a human at the same station. */
  efficiency: 0.6,
  /** NPCs eat too: extra hunger rate per NPC aboard (fraction of base rate). */
  hungerPerNpc: 0.08,
};

// ───────── v2: Progression (GDD §10.3, §10.4) ─────────
export const PROGRESSION = {
  /** XP needed for level n (n≥2) = xpBase * (n-1)^2. Level 1 at 0 XP. */
  xpBase: 60,
  maxSkillLevel: 10,
  maxPlayerLevel: 30,
  /** Each skill level above 1 gives this fractional bonus to that skill's activity (e.g. +3% repair speed). */
  bonusPerLevel: 0.03,
  /** XP awards. */
  xp: {
    sailingPerKm: 6,         // sailing: distance travelled at the helm
    gunneryPerHit: 4,
    gunneryPerSink: 25,
    boardingPerAction: 5,    // completed steal/damage/plant/inspect
    fishingPerCatch: 3,
    repairPerSeverity: 8,    // per 1.0 hole severity patched
    repairPerWater: 6,       // per 1.0 water bailed
    extraction: 20,          // to every crew member on successful extraction
  },
};
export const REPUTATION = {
  perExtraction: 5,
  perExtractedGold: 0.02,    // +1 rep per 50 gold banked
  perEnemyShipSunk: 10,
  perNpcShipSunk: 3,
  perCargoStolen: 1,
  lossOnSink: 2,
};

// ───────── v2: War economy (GDD §11.4) ─────────
export const PRIZE_POOL = {
  /** Base pool seeded at the start of each war. */
  seed: 5000,
  /** Fraction of every extraction payout added to the pool (not taken from the player — minted). */
  extractionContribution: 0.05,
  historyKept: 10,
};

// ───────── v2: Network / platform ─────────
export const NETWORK = {
  /** Ships, projectiles, chests, swimmers farther than this from your ship are not sent. */
  interestRadius: 650,
  /** Static-ish lists (merchants, wrecks, extractions) are re-sent at least this often even if unchanged. */
  staticResendSec: 2,
  maxPlayers: 200,
  maxConnectionsPerIp: 8,
};
export const ACCOUNTS = { usernameMin: 3, usernameMax: 20, passwordMin: 8, passwordMax: 128 };

// SERVER_TUNING: authoritative simulation and platform settings (C8).
export const SERVER_TUNING = {
  /** Ship deceleration = acceleration × this when target speed is below current speed (sail lowered / damage). */
  decelFactor: 1.7,
  /** Seconds a disconnected captain's ship stays at sea before being treated as abandoned (GDD §18.4). */
  disconnectGraceSec: 60,
  /** Seconds before a sunk NPC smuggler respawns elsewhere. */
  npcRespawnSec: 30,
  // NPC crew repair/bail strength and the smuggler class mix now scale per class: see NPC_AI.classes / spawnWeights.
  /** NPC wander sail level and attack sail level. */
  npcWanderSail: 2 as const,
  npcAttackSail: 2 as const,
  /** NPC aim error (radians of pitch / yaw noise). */
  npcAimError: 0.03,
  /** NPCs drop aggro and steer away when this close to any harbor edge (m). */
  npcHarborAvoid: 120,
  /** Seconds after the last hit during which the attacker gets the sink credit / bounty. */
  attackerCreditSec: 60,
  /** Fraction of salvage units that come out as materials (the rest trade_goods). */
  salvageMaterialsFraction: 0.7,
  /** Seconds an emptied wreck lingers before respawning elsewhere. */
  wreckRespawnSec: 20,
  /** Simple ship-ship separation: collision radius = (length + beam) / 4 × this. */
  collisionRadiusMult: 1.0,
  /** Merchant collision radius (m). */
  merchantRadius: 7,
  /** Cannon muzzle height above water (m). */
  muzzleHeight: 1.5,
  /** Fraction of hull length over which broadside guns are spread. */
  broadsideSpread: 0.6,
  /** Seconds between harbor-damage 'hit' events per ship. */
  harborHitEventSec: 1,
  /** Min seconds between out_of_ammo events per ship. */
  outOfAmmoEventSec: 1,
  /** Max cannon-ball substep length for hit testing (m). */
  projectileSubstep: 1.0,
  /** Margin from the world edge where ships are clamped (m). */
  worldEdgeMargin: 5,
  /** Rate limits. */
  chatPerWindow: 5,
  chatWindowSec: 5,
  firePerSec: 30,
  messagesPerSec: 120,
  /** Max WebSocket frame size (bytes). */
  maxPayload: 16 * 1024,
  /** Max qty in one trade / ammo-pack request. */
  maxTradeQty: 500,
  /** Lobby broadcast interval (s). */
  lobbyIntervalSec: 1,
  /** Profile persistence flush interval (s). */
  saveIntervalSec: 10,
};
