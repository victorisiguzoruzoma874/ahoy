// Character kit — procedural low-poly pirates for AHOY. CONTRACT between Agent K (owns this folder) and Agent D (deck crew).
// The exported API below is stable; Agent K replaces the PLACEHOLDER implementation with the real models & animation.
//
// Scale: world units are meters. A character's standing height is HUMAN_HEIGHT * READABILITY_SCALE (≈2.1 m rendered),
// with feet at local y = 0 and facing +Z (same convention as ships: rotation.y = heading points +Z forward).
import * as THREE from 'three';
import type { CharacterRole, FactionId } from '@ahoy/shared';
import type { Quality } from '../../state/store';
import { CharacterFigure } from './figure';
import { AxeCaptain } from './axe-captain';
import type { Locomotion } from './locomotion';
import { referenceFor, useReferenceCast, type ReferenceId } from './reference-cast';
import { archetypeDef, archetypeOfReference, archetypeReference, heldFor, referenceForNpc, type ArchetypeId } from './archetypes';

/** Real-world human height (m). */
export const HUMAN_HEIGHT = 1.75;
/** Slight upscale so figures read at gameplay camera distance without dwarfing a 10 m Light Skiff. */
export const READABILITY_SCALE = 1.2;
export const CHARACTER_HEIGHT = HUMAN_HEIGHT * READABILITY_SCALE;

/** Station/activity poses (deck), plus water/boarding poses (swimmers). */
export type Pose =
  | 'idle' | 'helm' | 'cannons' | 'repair' | 'bail' | 'fishing'   // on deck
  | 'tread' | 'swim' | 'climb' | 'board' | 'work'                  // overboard / boarding
  | 'trade' | 'wave'                                                // merchants, lobby
  | 'walk'                                                          // deck crew moving between stations (walk-in-place; caller moves root)
  | 'run'                                                           // running on deck (in place; caller moves root at RUN_SPEED)
  | 'attack' | 'hurt' | 'cheer' | 'haul'                            // boarding fights / sabotage, hit reaction, victory, sail mending
  | 'defeated'
  // Land combat (one-shot clips are driven with Character.play; guard/aim also hold as loops)
  | 'guard' | 'parry' | 'slash' | 'stab' | 'lunge' | 'aim' | 'shoot' | 'reload' | 'stagger' | 'fall'
  | 'draw' | 'sheathe' | 'jump';                                                                  // weapon out / away, the hop                                                     // knocked out, floating face-up (water pose like 'tread')

export type CombatProp = 'cutlass' | 'dagger' | 'pistol' | 'rifle' | 'rustySword';

export interface CharacterOptions {
  /** Named art-reference model, or custom to retain the original wardrobe kit. */
  referenceId?: ReferenceId | 'custom';
  /** Packed Appearance (see @ahoy/shared characters.ts). */
  look: number;
  role: CharacterRole;
  /** Allegiance for outfit colors (outfitPalette). */
  owner: FactionId | 'npc' | 'merchant';
  quality: Quality;
  /**
   * The local player's own figure (or the lobby showcase captain). Only affects which reference model is picked when
   * no referenceId is given: an own captain wears 'player-captain', every other captain its faction's model. The gold
   * highlight is separate (setOwn).
   */
  own?: boolean;
  /**
   * Optional occupation (archetypes.ts) + a stable id: with either, the figure wears a deterministic archetype variant
   * (body build, skin, hair, clothes) instead of the two-way harbor-hand split. Without both, nothing changes.
   */
  archetype?: ArchetypeId;
  npcId?: string;
  /** Players (own and remote): never hold a weapon in the idle stance; blades come out only when drawn / fighting. */
  unarmedIdle?: boolean;
  /** Players: idle, swim, tread, sword slash and pistol shot play the motion-captured clips. */
  mocap?: boolean;
  /** Only the combat clips (sword slashes, pistol shot) are the captured ones; idle, walk and the rest stay as they are. Enemy humanoids. */
  mocapCombat?: boolean;
}

export interface Character {
  /** Add this to the scene/ship. Feet at y=0, facing +Z. */
  readonly root: THREE.Object3D;
  /** Rendered standing height in meters. */
  readonly height: number;
  setPose(pose: Pose): void;
  /** Weapon prop used by the combat poses (default cutlass; 'pistol' for the sidearm). */
  setWeapon(weapon: CombatProp): void;
  /**
   * The weapon this fighter carries (null = unarmed / pose props apply). A carried weapon rides in its sheath or
   * holster and is drawn into the hand while setDrawn(true) or a combat clip is playing.
   */
  setCarry(weapon: CombatProp | null): void;
  setDrawn(drawn: boolean): void;
  isDrawn(): boolean;
  /** Players ashore: start the hop (false when it cannot: swimming, mid-attack, far away). */
  jump?(): boolean;
  /** Metres the body is lifted by a jump right now; the caller adds it to the root height. */
  jumpLift?(): number;
  /**
   * Play a combat clip once over `durationSec` (its whole 0..1 phase), then return to the pose set with setPose.
   * `hold` freezes it at the clip's held frame (e.g. lying after 'fall') until stopPlay(). Replaces any current clip.
   */
  play(pose: Pose, durationSec: number, hold?: boolean): void;
  stopPlay(): void;
  /** The one-shot clip currently playing, or null. */
  playing(): Pose | null;
  /**
   * Optional: walking on terrain (locomotion.ts): distance-driven gait, ground-planted feet, slope/turn leans. Applies to
   * the idle / walk / run poses only; null restores the in-place animation.
   */
  setLocomotion?(loco: Locomotion | null): void;
  /** Optional head tracking: target yaw / pitch relative to the body (rad) and distance (m); null = look ahead. Clamped. */
  setLookTarget?(relYaw: number | null, relPitch?: number, distance?: number): void;
  /** Optional: gesture with the hands while talking (idle pose only). */
  setTalking?(on: boolean): void;
  /** Advance animation. `dt` seconds since last frame, `t` absolute seconds (for phase offsets). */
  update(dt: number, t: number): void;
  /** Gold highlight for the local player's own character. */
  setOwn(own: boolean): void;
  /** 0..1 opacity for fade in/out. */
  setFade(alpha: number): void;
  dispose(): void;
}

/**
 * Create one procedural low-poly pirate (Agent K kit). Geometry is cached per look/role/allegiance/quality and shared;
 * all figures share one vertex-colored material; each figure renders as ONE skinned draw call (+1 per visible prop).
 * Pose conventions: deck poses stand on y = 0; 'tread'/'swim' hang below y = 0 = the water surface; 'climb' faces a hull
 * face ~0.3 m ahead (+Z). Station extras (helm wheel grip, etc.) are exported from './layout'.
 */
export function createCharacter(opts: CharacterOptions, standIn = false): Character {
  // The Axe Captain is the player captain: the local player, the lobby showcase and every human captain. NPCs (archetypes, NPC ids, NPC crew) keep their own models.
  // The code-built sea captain stands in underneath until the model has loaded.
  if (!standIn && !opts.archetype && !opts.npcId && (opts.own || (opts.role === 'captain' && opts.owner !== 'npc'))) {
    return new AxeCaptain(createCharacter({ ...opts, referenceId: opts.referenceId ?? (opts.own ? 'player-captain' : undefined) }, true), opts.quality);
  }
  let ref: ReferenceId | 'custom' | undefined = opts.referenceId;
  if (!ref) {
    if (!useReferenceCast()) ref = 'custom';
    else if (opts.archetype && !opts.own) ref = archetypeReference(opts.archetype, opts.npcId ?? opts.archetype);
    else ref = opts.npcId && !opts.own ? referenceForNpc(opts.role, opts.owner, opts.look, opts.npcId) : referenceFor(opts.role, opts.owner, opts.look, opts.own);
  }
  const fig = new CharacterFigure({ ...opts, referenceId: ref }, CHARACTER_HEIGHT);
  const carry = opts.archetype ? archetypeDef(opts.archetype).carry : null;
  if (carry && opts.archetype === 'guard') fig.setCarry(carry);
  // Elders lean on a cane, hermits on a staff, tavern keepers hold a mug, priests clasp their hands (never the player's own figure).
  if (!opts.own && typeof ref === 'string') {
    const a = archetypeOfReference(ref);
    if (a) fig.setHeld(heldFor(a, Number(ref.slice(ref.lastIndexOf(':') + 1))));
  }
  return fig;
}
