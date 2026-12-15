// One character instance: a rigid-skinned SkinnedMesh (shared cached geometry + shared material, per-instance bones),
// hand props, procedural pose solving (FK + analytic two-bone IK) and smooth pose transitions.
// Per-instance GPU resources: the skeleton's bone texture and, only while fading, one transparent material clone.
import * as THREE from 'three';
import { hashSeed } from '@ahoy/shared';
import type { Character, CharacterOptions, CombatProp, Pose } from './index';
import { acquireBody, releaseBody, resolveStyle } from './body';
import { characterMaterial, ownCharacterMaterial, type CharMaterial } from './materials';
import { setCharacterDetailQuality } from './surface-detail';
import { acquireFabricTexture, releaseFabricTexture } from './fabric-texture';
import { B, BONE_COUNT, LEN, PARENT, createBones } from './rig';
import { HOLD_U, LIMBS, POSES, POSE_LOOP, PoseState, drawFrame, drawKindOf, jumpArc, type PoseCtx } from './poses';
import { CANE_TIP, PROP_GRIP, ROD_TIP, STAFF_TIP, propGeometry, type PropId } from './props';
import { GRIP, handFrame } from './reference-hands';
import { FAR_TICK, FigureLod } from './lod';
import { baseReferenceId, referenceDims, referenceSpec } from './reference-cast';
import { movementFor, usesGenericIdle, type HeldKind } from './archetypes';
import { headTrack, idleOverlay, makeOverlay, talkOverlay, walkOverlay, type MovementProfile } from './movement-profile';
import { CLOTH_PIECES, ClothMotion, captainGait, captainIdle, characterWind, makeClothInput } from './captain-motion';
import { accelLean, footPitchFor, groundLean, planFeet, slopeAngle, smoothK, steepness, turnBank, type Locomotion } from './locomotion';

const BLEND_SEC = 0.32;
/** Combat clips blend in quickly: a slash's wind-up is only ~0.25 s. */
const SHOT_BLEND_SEC = 0.09;
const SIDES = [1, -1] as const;
/** Animation tick per quality (low/medium figures re-solve at a reduced rate; high every frame). */
const TICK: Record<string, number> = { low: 1 / 20, medium: 1 / 30, high: 0 };
let instanceCounter = 0;

// Scratch (never allocate per frame).
const _inv = new THREE.Matrix4();
const _mA = new THREE.Matrix4();
const _mB = new THREE.Matrix4();
const _mC = new THREE.Matrix4();
const _basis = new THREE.Matrix4();
const _T = new THREE.Vector3();
const _P = new THREE.Vector3();
const _D = new THREE.Vector3();
const _Pp = new THREE.Vector3();
const _u = new THREE.Vector3();
const _f = new THREE.Vector3();
const _X = new THREE.Vector3();
const _Yv = new THREE.Vector3();
const _Z = new THREE.Vector3();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v3 = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _down = new THREE.Vector3(0, -1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);

// Grip fitting (fitGrips): the hands' grip channel axis and palm normal in each hand bone's frame (left mirrors x).
const CH_R = GRIP.axis.clone(), CH_L = CH_R.clone().setX(-CH_R.x);
const PALM_R = handFrame().N, PALM_L = PALM_R.clone().setX(-PALM_R.x);
const _gChest = new THREE.Quaternion(), _gFa = new THREE.Quaternion(), _gHand = new THREE.Quaternion();
const _gProp = new THREE.Quaternion(), _gRot = new THREE.Quaternion();
const _gAxis = new THREE.Vector3(), _gC = new THREE.Vector3(), _gN = new THREE.Vector3(), _gB = new THREE.Vector3();
const _gR = new THREE.Vector3(), _gL = new THREE.Vector3(), _gDir = new THREE.Vector3(), _gTarget = new THREE.Vector3();
const _gM = new THREE.Matrix4(), _gM2 = new THREE.Matrix4();
/** Cannonball centre above the midpoint of the two grips (it rests on the fists). */
const BALL_LIFT = 0.08;

const ss = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };

/** Keep coat-skirt hems at least this far above the deck (feet stand at root y = 0). */
const SKIRT_CLEARANCE = 0.03;
/** Swing search for the skirt fix: step (rad) and maximum swing, tried both forward and backward about the hips' X axis. */
const SKIRT_STEP = 0.06;
const SKIRT_MAX = 1.3;
const _hipsW = new THREE.Quaternion();
const _skW = new THREE.Quaternion();
const _skTry = new THREE.Quaternion();
const _pivot = new THREE.Vector3();
const _sx = new THREE.Vector3();
const _eSw = new THREE.Euler();
const _qSw = new THREE.Quaternion();
/** Bone of each CLOTH_PIECES entry (the skirts are handled separately). */
const SECONDARY_BONE: readonly number[] = [B.skL, B.skR, B.feather, B.tailL, B.tailR, B.beads, B.pouch];
/**
 * Hem sample points per skirt bone, as bind-pose offsets from that bone's pivot: the lowest vertex overall, the lowest
 * toward the front and the lowest toward the back (coat panels flare, so a swing that lifts one edge can drop the other).
 * Cached per shared body geometry; empty = no skirt panels.
 */
const skirtHemCache = new WeakMap<THREE.BufferGeometry, { left: THREE.Vector3[]; right: THREE.Vector3[] }>();
function skirtHem(geo: THREE.BufferGeometry, pivotL: THREE.Vector3, pivotR: THREE.Vector3) {
  let hem = skirtHemCache.get(geo);
  if (hem) return hem;
  hem = { left: [], right: [] };
  const pos = geo.getAttribute('position'), idx = geo.getAttribute('skinIndex'), wt = geo.getAttribute('skinWeight');
  if (pos && idx && wt) {
    for (const [bone, out, pivot] of [[B.skL, hem.left, pivotL], [B.skR, hem.right, pivotR]] as const) {
      let low: THREE.Vector3 | null = null, front: THREE.Vector3 | null = null, back: THREE.Vector3 | null = null;
      let minY = Infinity;
      for (let i = 0; i < pos.count; i++) {
        let on = false;
        for (let k = 0; k < 4; k++) if (idx.getComponent(i, k) === bone && wt.getComponent(i, k) > 0.5) { on = true; break; }
        if (on) minY = Math.min(minY, pos.getY(i));
      }
      if (!Number.isFinite(minY)) continue;
      // Points within 6 cm of the hem count as hem; keep the lowest, the front-most and the back-most of them.
      for (let i = 0; i < pos.count; i++) {
        let on = false;
        for (let k = 0; k < 4; k++) if (idx.getComponent(i, k) === bone && wt.getComponent(i, k) > 0.5) { on = true; break; }
        if (!on || pos.getY(i) > minY + 0.06) continue;
        const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).sub(pivot);
        if (!low || v.y < low.y) low = v;
        if (!front || v.z > front.z) front = v;
        if (!back || v.z < back.z) back = v;
      }
      for (const v of [low, front, back]) if (v) out.push(v);
    }
  }
  skirtHemCache.set(geo, hem);
  return hem;
}

/**
 * Analytic two-bone IK in the parent's space. Writes the upper bone's local rotation into `outQ` and returns the lower
 * bone's local x-rotation. `fold` = +1 for arms (forearm folds toward local +Z), -1 for legs (shin folds toward -Z).
 */
function solveTwoBone(parentWorld: THREE.Matrix4, rest: THREE.Vector3, a: number, b: number, target: THREE.Vector3, pole: THREE.Vector3, fold: 1 | -1, outQ: THREE.Quaternion): number {
  _inv.copy(parentWorld).invert();
  _T.copy(target).applyMatrix4(_inv);
  _P.copy(pole).transformDirection(_inv);
  _D.subVectors(_T, rest);
  let d = _D.length();
  if (d < 1e-5) _D.set(0, -1, 0); else _D.divideScalar(d);
  d = Math.max(Math.abs(a - b) + 0.02, Math.min(d, (a + b) * 0.9995));
  const cosA = (a * a + d * d - b * b) / (2 * a * d);
  const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
  const cosE = (a * a + b * b - d * d) / (2 * a * b);
  const bend = Math.PI - Math.acos(Math.max(-1, Math.min(1, cosE)));
  _Pp.copy(_P).addScaledVector(_D, -_P.dot(_D));
  if (_Pp.lengthSq() < 1e-8) { _Pp.set(0, 0, 1).addScaledVector(_D, -_D.z); if (_Pp.lengthSq() < 1e-8) _Pp.set(1, 0, 0); }
  _Pp.normalize();
  const ca = Math.cos(alpha), sa = Math.sin(alpha);
  _u.copy(_D).multiplyScalar(ca).addScaledVector(_Pp, sa);           // upper-bone direction (toward the pole)
  _f.copy(_D).multiplyScalar(sa).addScaledVector(_Pp, -ca);          // in-plane perpendicular toward the target side
  _Yv.copy(_u).negate();
  _Z.copy(_f).multiplyScalar(fold);
  _X.crossVectors(_Yv, _Z);
  _basis.makeBasis(_X, _Yv, _Z);
  outQ.setFromRotationMatrix(_basis);
  return fold > 0 ? -bend : bend;
}

export class CharacterFigure implements Character {
  readonly root = new THREE.Group();
  readonly height: number;
  private readonly mesh: THREE.SkinnedMesh;
  private readonly bones: THREE.Bone[];
  private readonly rest: THREE.Vector3[];
  private readonly skeleton: THREE.Skeleton;
  private readonly bodyKey: string;
  private readonly P = new PoseState();
  private readonly ctx: PoseCtx;
  private readonly tq: THREE.Quaternion[] = [];
  private readonly fromQ: THREE.Quaternion[] = [];
  private readonly hipsT = new THREE.Vector3();
  private readonly fromHips = new THREE.Vector3();
  private readonly quality: CharacterOptions['quality'];
  /** Prop meshes keyed by `${hand}:${id}` ('R:cutlass', 'L:cutlass', 'line'). */
  private readonly props = new Map<string, THREE.Mesh>();
  private readonly phase: number;
  private readonly rate: number;
  private pose: Pose = 'idle';
  private blend = 1;
  /** Seconds the current pose blend takes (combat clips blend faster than station poses). */
  private blendSec = BLEND_SEC;
  /** One-shot combat clip: the pose to resume afterwards, elapsed/duration, and whether it freezes at HOLD_U. */
  private shot: { pose: Pose; base: Pose; t: number; dur: number; hold: boolean } | null = null;
  private carry: CombatProp | null = null;
  /** The ready stance of a drawn gun that the figure raises by itself when standing still (see gunReady); an explicit play() clears it. */
  private autoAim = false;
  /** Something the NPC holds while standing or walking (cane, staff, mug, clasped hands); not a weapon, never in WEAPON_PROPS. */
  private held: HeldKind | null = null;
  private drawn = false;
  /** Seconds the figure has stood still in the idle pose (the calm stand turns into the fidget after a while). */
  private idleFor = 0;
  /** 0 = in the sheath, 1 = in the hand; eased toward the wanted state over DRAW_SEC. */
  private draw = 0;
  private started = false;
  private own = false;
  private fade = 1;
  private fadeMat: CharMaterial | null = null;
  private fadeOwn = false;
  private disposed = false;
  private acc = 0;
  /** Distance LOD (lod.ts): far body + slower re-solve + no props beyond ~40 m. */
  private readonly lod: FigureLod;
  private far = false;
  /** Hem sample offsets from each skirt pivot (bind pose); empty = no skirt panels. */
  private hemL: THREE.Vector3[] = [];
  private hemR: THREE.Vector3[] = [];
  /** Terrain-walking input (setLocomotion) and its smoothed state (feet, pelvis, leans). */
  private loco: Locomotion | null = null;
  private g = { init: false, yL: 0, yR: 0, pelvis: 0, pitch: 0, roll: 0, slope: 0, steep: 0, accel: 0, bank: 0, speed: 0, lean: 0, yaw: 0 };
  private readonly gaitCtx = { phase: 0, stride: 1, speed: 0, walkOnly: false };
  /** Movement profile (archetype / model style, movement-profile.ts), overlay scratch, head-tracking and talking state. */
  private readonly profile: MovementProfile;
  private readonly ovl = makeOverlay();
  private readonly seedN: number;
  private readonly look = { tyaw: 0, tpitch: 0, yaw: 0, pitch: 0, on: false };
  private readonly lookTmp = { yaw: 0, pitch: 0 };
  private talking = false;
  /** The video captain ('player-captain'): extra gait / idle refinements and cloth secondary motion (captain-motion.ts). */
  private readonly captain: boolean;
  private readonly cloth: ClothMotion | null;
  private readonly clothIn = makeClothInput();
  /** Low-passed ground speed and its previous value (for the acceleration the cloth lags), and the clock of the last cloth step. */
  private cSpeed = 0;

  constructor(opts: CharacterOptions, height: number) {
    this.height = height;
    this.quality = opts.quality;
    acquireFabricTexture(); // shared lazily-built cloth/leather tile; released in dispose()
    setCharacterDetailQuality(opts.quality); // shared uniform: skin/cloth detail tier, no recompile
    const style = resolveStyle(opts.look, opts.role);
    const ref = opts.referenceId === 'custom' ? undefined : opts.referenceId;
    if (ref) style.dims = referenceDims(ref);
    const { key, geo } = acquireBody(opts.look, opts.role, opts.owner, opts.quality, ref);
    this.root.name = ref ?? 'custom-character';
    if (ref) this.root.userData = { referenceId: ref, title: referenceSpec(ref).name, status: 'stylized-first-pass' };
    this.bodyKey = key;
    const { bones, rest } = createBones(style.dims);
    this.bones = bones; this.rest = rest;
    this.mesh = new THREE.SkinnedMesh(geo, characterMaterial());
    this.mesh.add(bones[0]);
    this.skeleton = new THREE.Skeleton(bones);
    this.mesh.bind(this.skeleton);
    // Generous fixed bounds covering every pose (swim stretches ~1.5 m fore/aft, climb reaches overhead).
    this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), 2.4);
    this.root.add(this.mesh);
    this.lod = new FigureLod(this.mesh, geo, ref, !!opts.own);
    for (let i = 0; i < BONE_COUNT; i++) { this.tq.push(new THREE.Quaternion()); this.fromQ.push(new THREE.Quaternion()); }
    const bindPivot = (sk: number) => rest[B.root].clone().add(rest[B.hips]).add(rest[sk]);
    const hem = skirtHem(geo, bindPivot(B.skL), bindPivot(B.skR));
    this.hemL = hem.left; this.hemR = hem.right;
    const seed = (hashSeed(`${opts.look}:${opts.role}:${opts.owner}`) ^ Math.imul(++instanceCounter, 0x9e3779b1)) >>> 0;
    this.phase = (seed % 10007) / 10007 * 97;
    this.rate = 0.93 + ((seed >>> 14) % 1000) / 1000 * 0.14;
    this.profile = movementFor(ref);
    this.captain = ref === 'player-captain';
    this.cloth = this.captain ? new ClothMotion() : null;
    this.seedN = seed;
    this.ctx = { d: style.dims, T: 0, variant: style.variant, role: opts.role, ref: ref ? baseReferenceId(ref) : undefined, rate: this.rate, unarmedIdle: opts.unarmedIdle || usesGenericIdle(ref), mocap: !!opts.mocap, mocapCombat: !!(opts.mocap || opts.mocapCombat) };
    this.update(0, 0);
  }

  setPose(pose: Pose): void {
    // A running one-shot keeps playing; the new pose is what we return to afterwards.
    if (this.shot) { this.shot.base = pose; return; }
    this.switchTo(pose, BLEND_SEC);
  }

  private switchTo(pose: Pose, blendSec: number, force = false): void {
    if (pose === this.pose && !force) return;
    this.pose = pose;
    this.blendSec = blendSec;
    if (!this.started) return;
    for (let i = 0; i < BONE_COUNT; i++) this.fromQ[i].copy(this.bones[i].quaternion);
    this.fromHips.copy(this.bones[B.hips].position);
    this.blend = 0;
  }

  setWeapon(weapon: CombatProp): void { this.ctx.weapon = weapon; }

  /**
   * Walking on terrain: distance-driven gait phase, ground-planted feet, slope / acceleration / turn leans. Applies to
   * the idle, walk and run poses (and only while no one-shot clip plays); null = the old in-place animation.
   */
  setLocomotion(l: Locomotion | null): void {
    if (!l && this.loco) this.g.init = false;
    this.loco = l;
  }

  /**
   * Weapon management for the local fighter. With a carried weapon the figure owns its visibility: the weapon rides in
   * its sheath/holster (SHEATH) whatever the pose, and is drawn into the hand while `drawn` (or during a combat clip).
   * Without it (null) the pose's own props apply unchanged (deck crew, NPCs).
   */
  setCarry(weapon: CombatProp | null): void {
    if (weapon === this.carry) return;
    this.carry = weapon;
    if (weapon) this.ctx.weapon = weapon;
    if (!weapon) this.draw = 0;
  }
  setDrawn(drawn: boolean): void {
    const was = this.drawn; this.drawn = drawn;
    // A player standing still draws / puts away the weapon with the captured motion (the weapon travels between sheath and hand with it).
    if (drawn === was || !this.carry || !this.ctx.mocap || this.far || this.shot || this.pose !== 'idle' || (this.loco && this.loco.speed > 0.35)) return;
    const kind = drawKindOf(this.carry); if (!kind) return;
    this.play(drawn ? 'draw' : 'sheathe', DRAW_ANIM_SEC[kind][drawn ? 'draw' : 'sheathe']);
  }
  /** The hop: crouch, push off, air time, landing. Standing or on the move, ashore only; false when it cannot start. */
  jump(): boolean {
    if (this.shot || this.far || (this.pose !== 'idle' && this.pose !== 'walk' && this.pose !== 'run')) return false;
    this.play('jump', JUMP_SEC);
    return true;
  }
  /** Metres the body is above the ground right now because of a jump (0 when not jumping): the caller adds it to the root height. */
  jumpLift(): number { const s = this.shot; return s && s.pose === 'jump' ? JUMP_HEIGHT * jumpArc(s.t / s.dur) : 0; }
  /** NPC accessory held in the idle / walk poses (archetypes.ts heldFor). Combat clips and other poses ignore it. */
  setHeld(kind: HeldKind | null): void { this.held = kind; }
  isDrawn(): boolean { return this.carry !== null && this.draw > 0.5; }

  play(pose: Pose, durationSec: number, hold = false): void {
    const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 0.5);
    const base = this.shot ? this.shot.base : this.pose;
    if (pose === 'slash') this.ctx.combo = (this.ctx.combo ?? 0) + 1;
    this.autoAim = false;
    this.shot = { pose, base, t: 0, dur, hold };
    // Restart even if the same clip is already showing; blend quickly so the telegraph reads.
    this.switchTo(pose, SHOT_BLEND_SEC, true);
  }

  stopPlay(): void {
    if (!this.shot) return;
    const base = this.shot.base;
    this.shot = null;
    this.switchTo(base, SHOT_BLEND_SEC * 1.5, true);
  }

  playing(): Pose | null { return this.shot ? this.shot.pose : null; }

  /** A drawn gun, nothing else going on and the figure standing still: the weapon is held up ready (rifle: shouldered, breathing) instead of hanging low. */
  private gunReady(far: boolean): boolean {
    return !far && (this.carry === 'rifle' || this.carry === 'pistol') && this.drawn && !!(this.ctx.mocapCombat ?? this.ctx.mocap) && (this.shot ? this.shot.base : this.pose) === 'idle' && (!this.loco || this.loco.speed < 0.35);
  }
  /** Raise the ready stance (a held 'aim' that runs on the clock); the pose blend eases into it. */
  private raiseGun(): void { this.play('aim', 3600, true); this.autoAim = true; }

  update(dt: number, t: number): void {
    if (this.disposed) return;
    if (this.lod.hidden) return;
    this.acc += dt;
    const far = this.lod.step(), swapped = far !== this.far;
    this.far = far;
    if (this.started && !swapped && this.acc < (far ? FAR_TICK : TICK[this.quality] ?? 0)) return;
    dt = this.acc; this.acc = 0;
    const c = this.ctx;
    const inPlaceGait = (this.pose === 'walk' || this.pose === 'run') && !this.loco;
    const cad = inPlaceGait ? this.profile.cadence : 1;
    c.rate = this.rate * cad;
    c.T = t * this.rate * cad + this.phase;
    // The gun's ready stance comes and goes with the figure standing still and the weapon being out.
    if (this.autoAim && !this.gunReady(far)) { this.autoAim = false; if (this.shot?.pose === 'aim') this.stopPlay(); }
    else if (!this.shot && this.gunReady(far)) this.raiseGun();
    const shot = this.shot;
    c.shotSec = shot ? shot.dur : undefined;
    this.idleFor = this.pose === 'idle' && !shot && (!this.loco || this.loco.speed < 0.35) ? this.idleFor + dt : 0;
    c.idleFor = this.idleFor;
    if (shot) {
      shot.t += dt;
      const hold = shot.hold ? HOLD_U[shot.pose] : undefined;
      if (this.autoAim && shot.pose === 'aim') { shot.t = 0; c.T = t * this.rate * cad + this.phase; }   // the ready stance breathes on the clock
      else if (hold !== undefined && shot.t / shot.dur >= hold) c.T = hold * POSE_LOOP[shot.pose];
      else if (shot.t >= shot.dur) {
        // A shot or draw that ends with the gun still out and the figure still goes straight back to the ready stance (no dip to the low carry between).
        if (this.gunReady(far)) { this.raiseGun(); c.T = t * this.rate * cad + this.phase; } else { this.stopPlay(); c.T = t * this.rate * cad + this.phase; }
      }
      else c.T = (shot.t / shot.dur) * POSE_LOOP[shot.pose];
    }
    const loco = this.loco && !shot && !far && (this.pose === 'walk' || this.pose === 'run' || this.pose === 'idle') ? this.loco : null;
    if (loco && this.pose !== 'idle') {
      const gc = this.gaitCtx;
      gc.phase = loco.phase; gc.stride = loco.stride; gc.speed = loco.speed; gc.walkOnly = !!loco.walkOnly;
      c.gait = gc;
    } else c.gait = undefined;
    POSES[this.pose](this.P, c);
    if (!shot) this.applyProfile(dt, t, loco, far);
    if (loco) this.applyGround(loco, dt);
    if (this.carry) this.applyCarry(dt);
    else if (this.held && !shot && !far) this.applyHeld(t, !!loco && loco.speed > 0.3);
    if (loco) this.swayProp(loco);
    if (this.cloth && !far) this.stepCloth(dt, t, loco);
    this.solve();
    const bones = this.bones;
    if (this.blend < 1 && this.started) {
      this.blend = Math.min(1, this.blend + dt / this.blendSec);
      const w = ss(this.blend);
      for (let i = 0; i < BONE_COUNT; i++) bones[i].quaternion.slerpQuaternions(this.fromQ[i], this.tq[i], w);
      bones[B.hips].position.lerpVectors(this.fromHips, this.hipsT, w);
    } else {
      for (let i = 0; i < BONE_COUNT; i++) bones[i].quaternion.copy(this.tq[i]);
      bones[B.hips].position.copy(this.hipsT);
      this.blend = 1;
    }
    this.started = true;
    this.placeProps();
  }

  /** Where to look: yaw / pitch relative to the body (rad) and the distance (m); null = neutral. Clamped (HEAD_TRACK). */
  setLookTarget(relYaw: number | null, relPitch = 0, distance = 0): void {
    if (relYaw === null) { this.look.tyaw = 0; this.look.tpitch = 0; this.look.on = false; return; }
    headTrack(relYaw, relPitch, distance, this.lookTmp);
    this.look.tyaw = this.lookTmp.yaw; this.look.tpitch = this.lookTmp.pitch; this.look.on = true;
  }
  /** Talking: adds hand gestures and head nods to the idle pose. */
  setTalking(on: boolean): void { this.talking = on; }

  /**
   * Archetype movement on top of the solved pose (additive, bounded by MOVE_LIMITS): walk / run sway, twist, bob,
   * posture, limp and foot drag; the occupation's idle gesture and weight shift when standing; talking gestures; head
   * tracking. Far figures skip it (not visible at that range).
   */
  private applyProfile(dt: number, t: number, loco: Locomotion | null, far: boolean): void {
    if (far) return;
    const P = this.P, o = this.ovl, pr = this.profile, pose = this.pose;
    let on = false;
    if (pose === 'walk' || pose === 'run') {
      const phase = loco ? loco.phase : (this.ctx.T / POSE_LOOP[pose]) % 1;
      const runs = pose === 'run' && !loco?.walkOnly ? 1 : 0;
      walkOverlay(pr, phase, 1, runs, this.seedN % 97, t, o); on = true;
      if (this.captain) captainGait(o, phase, 1, runs, loco ? loco.speed : pose === 'run' ? 4.2 : 1.5, t);
    } else if (pose === 'idle') {
      if (loco && loco.speed > 0.3) {
        const m = Math.min(1, loco.speed / 1.5), run = loco.speed > 3 && !loco.walkOnly ? 1 : 0;
        walkOverlay(pr, loco.phase, m, run, this.seedN % 97, t, o);
        if (this.captain) captainGait(o, loco.phase, m, run, loco.speed, t);
      } else if (this.talking) talkOverlay(t, this.seedN, o);
      else {
        idleOverlay(pr, t, this.seedN, o);
        if (this.captain) captainIdle(o, t, this.seedN, this.carry !== null && this.draw > 0.5);
      }
      on = true;
    }
    const k = this.look;
    if (k.on || Math.abs(k.yaw) + Math.abs(k.pitch) > 1e-3) {
      const f = smoothK(6, dt);
      k.yaw += (k.tyaw - k.yaw) * f; k.pitch += (k.tpitch - k.pitch) * f;
      P.head.y += k.yaw * 0.8; P.chest.y += k.yaw * 0.2; P.head.x += k.pitch;
    }
    if (!on) return;
    P.hipsPos.x += o.hipsX; P.hipsPos.y += o.hipsY;
    P.hips.x += o.hipsRx; P.hips.y += o.hipsRy; P.hips.z += o.hipsRz;
    P.chest.x += o.chestRx; P.chest.y += o.chestRy; P.chest.z += o.chestRz;
    P.head.x += o.headRx; P.head.y += o.headRy; P.head.z += o.headRz;
    for (const [a, side] of P.arms) {
      const i = side > 0 ? 1 : 0;
      if (a.ik) { a.target.x += o.armDx[i]; a.target.y += o.armDy[i]; a.target.z += o.armDz[i]; }
      else { a.upper.x = a.upper.x * o.armScale + o.armUpperX[i]; a.elbow += o.armElbow[i]; }
    }
    for (const [l, side] of P.legs) {
      const drag = side > 0 ? o.dragL : o.dragR;
      if (drag > 0 && l.ik && l.target.y > 0.1) l.target.y = 0.1 + (l.target.y - 0.1) * (1 - 0.5 * drag);
    }
  }

  /**
   * Terrain contact on the solved pose: each ankle target follows the ground under its foot (sinking a little in soft
   * ground), the pelvis settles toward the lower foot, soles pitch to the slope, and the body leans into hills, into
   * acceleration and into turns. Everything is smoothed, so a step or a pier edge never pops.
   */
  private applyGround(L: Locomotion, dt: number): void {
    const P = this.P, G = this.g;
    const f = smoothK(16, dt), first = !G.init;
    let dyL = 0, dyR = 0, slope = 0, side = 0;
    if (L.groundAt) {
      const gl = P.legL.target, gr = P.legR.target;
      dyL = L.groundAt(gl.x, gl.z); dyR = L.groundAt(gr.x, gr.z);
      slope = slopeAngle(L.groundAt(0, 0.45), L.groundAt(0, -0.45), 0.45);
      side = Math.atan2(L.groundAt(-0.3, 0) - L.groundAt(0.3, 0), 0.6);   // + = higher on the character's left (+X)
      side = -side;
    }
    const liftL = P.legL.target.y - 0.1, liftR = P.legR.target.y - 0.1;
    const plan = planFeet(dyL, dyR, liftL, liftR, L.sink);
    const lean = groundLean(slope, side);
    // Acceleration from the speed change (low-passed: the speed itself is already eased by the caller).
    const accel = dt > 1e-4 && !first ? (L.speed - G.speed) / dt : 0;
    G.speed = L.speed;
    const st = steepness(Math.tan(slope));
    if (first) { G.init = true; G.yL = plan.yL; G.yR = plan.yR; G.pelvis = plan.pelvis; G.pitch = lean.pitch; G.roll = lean.roll; G.slope = slope; G.steep = st; G.accel = 0; G.bank = 0; G.lean = 0; G.yaw = 0; }
    G.yL += (plan.yL - G.yL) * f; G.yR += (plan.yR - G.yR) * f; G.pelvis += (plan.pelvis - G.pelvis) * f;
    G.pitch += (lean.pitch - G.pitch) * smoothK(8, dt); G.roll += (lean.roll - G.roll) * smoothK(8, dt);
    G.slope += (slope - G.slope) * f; G.steep += (st - G.steep) * smoothK(4, dt);
    G.accel += (accel - G.accel) * smoothK(5, dt);
    G.lean += (accelLean(G.accel) - G.lean) * smoothK(7, dt);
    G.bank += (turnBank(L.yawRate, L.speed) - G.bank) * smoothK(6, dt);
    G.yaw += (Math.max(-0.35, Math.min(0.35, L.yawRate * 0.12)) - G.yaw) * smoothK(7, dt);
    const moving = Math.min(1, L.speed / 1.5);
    P.legL.target.y += G.yL; P.legR.target.y += G.yR;
    if (P.legL.pitch !== null) P.legL.pitch += footPitchFor(G.slope, liftL);
    if (P.legR.pitch !== null) P.legR.pitch += footPitchFor(G.slope, liftR);
    P.hipsPos.y += G.pelvis;
    // Lean: slope + acceleration (+ a cautious forward stoop when climbing steeply); the head keeps the eyes level.
    const pitch = G.pitch * (0.6 + 0.4 * moving) + G.lean * moving + 0.16 * G.steep * Math.max(0, Math.sign(G.slope));
    P.hips.x += pitch; P.hips.z += G.roll + G.bank * moving;
    P.head.x -= 0.65 * pitch; P.head.y += G.yaw; P.head.z -= 0.5 * (G.roll + G.bank * moving);
    // Steep ground: hands come out for balance (a careful gait: the slope already slowed the walker).
    if (G.steep > 0.01) {
      for (const [a, s] of P.arms) {
        if (a.ik) { a.target.x += s * 0.16 * G.steep; a.target.y += 0.1 * G.steep; a.target.z += 0.08 * G.steep; }
        else { a.upper.x -= 0.28 * G.steep; a.upper.z += s * 0.4 * G.steep; a.elbow -= 0.12 * G.steep; }
      }
    }
  }

  /**
   * Cloth secondary motion (captain only): the springs of captain-motion.ts, driven by the walking speed (own locomotion or
   * the pose's nominal speed), its rate of change, the turn rate and the shared wind rotated into the figure's frame.
   */
  private stepCloth(dt: number, t: number, loco: Locomotion | null): void {
    const c = this.cloth!, I = this.clothIn;
    const nominal = this.shot ? 0 : this.pose === 'run' ? 4.2 : this.pose === 'walk' ? 1.5 : 0;
    const speed = loco ? loco.speed : nominal;
    const h = Math.max(1e-3, Math.min(dt, 0.1));
    const prev = this.cSpeed;
    this.cSpeed += (speed - this.cSpeed) * smoothK(9, h);
    I.fwd = this.cSpeed; I.accFwd = (this.cSpeed - prev) / h;
    I.yawRate = loco ? loco.yawRate : 0; I.accLat = this.cSpeed * I.yawRate;
    // Wind: the world direction (rad from +Z toward +X) rotated into the figure's frame via its world yaw.
    const e = this.root.matrixWorld.elements, yaw = Math.atan2(e[8], e[10]);
    const wx = Math.sin(characterWind.dir) * characterWind.speed, wz = Math.cos(characterWind.dir) * characterWind.speed;
    I.windZ = wx * Math.sin(yaw) + wz * Math.cos(yaw); I.windX = wx * Math.cos(yaw) - wz * Math.sin(yaw);
    I.t = t; I.phase = loco ? loco.phase : (this.ctx.T / POSE_LOOP[this.pose === 'run' ? 'run' : 'walk']) % 1;
    c.step(h, I);
  }

  /** Write the cloth springs into the target pose: skirts turn about their pivots, the secondary bones take their angles. */
  private applyCloth(q: THREE.Quaternion[]): void {
    const a = this.cloth!.angles;
    for (let i = 0; i < CLOTH_PIECES.length; i++) {
      // Pieces that point up (the feather) swing the opposite way to hanging ones for the same drive.
      const k = CLOTH_PIECES[i] === 'feather' ? -1 : 1;
      _eSw.set(a[i][0] * k, 0, a[i][1] * k, 'XYZ'); _qSw.setFromEuler(_eSw);
      if (i === 0) q[B.skL].premultiply(_qSw);
      else if (i === 1) q[B.skR].premultiply(_qSw);
      else q[SECONDARY_BONE[i]].copy(_qSw);
    }
  }

  /** A carried / held prop rocks gently with the stride (after applyCarry has put it in the hand). */
  private swayProp(L: Locomotion): void {
    const P = this.P;
    if (!P.propR || L.speed < 0.5) return;
    P.propDir.y += Math.sin(L.phase * Math.PI * 4) * 0.035 * Math.min(1, L.speed / 1.5);
    P.propDir.normalize();
  }

  private local(i: number, q: THREE.Quaternion, out: THREE.Matrix4): THREE.Matrix4 {
    return out.compose(i === B.hips ? this.hipsT : this.rest[i], q, _one);
  }

  private solve(): void {
    const P = this.P, q = this.tq;
    q[B.root].identity();
    q[B.hips].setFromEuler(P.hips);
    q[B.spine].setFromEuler(P.spine);
    q[B.chest].setFromEuler(P.chest);
    q[B.head].setFromEuler(P.head);
    this.hipsT.copy(P.hipsPos);
    const wHips = this.local(B.hips, q[B.hips], _mA);
    const wChest = _mB.multiplyMatrices(wHips, this.local(B.spine, q[B.spine], _mC));
    wChest.multiply(this.local(B.chest, q[B.chest], _mC));

    for (const side of SIDES) {
      const a = side > 0 ? P.armL : P.armR;
      const ua = side > 0 ? B.uaL : B.uaR, fa = side > 0 ? B.faL : B.faR, hd = side > 0 ? B.hdL : B.hdR;
      let elbow: number;
      if (a.ik) elbow = solveTwoBone(wChest, this.rest[ua], LIMBS.upper, LIMBS.fore, a.target, a.pole, 1, q[ua]);
      else { q[ua].setFromEuler(a.upper); elbow = a.elbow; }
      q[fa].setFromAxisAngle(X_AXIS, elbow);
      q[hd].setFromEuler(a.hand);
    }
    this.fitGrips(wChest);
    for (const side of SIDES) {
      const l = side > 0 ? P.legL : P.legR;
      const th = side > 0 ? B.thL : B.thR, sh = side > 0 ? B.shL : B.shR, ft = side > 0 ? B.ftL : B.ftR;
      let knee: number;
      if (l.ik) knee = solveTwoBone(wHips, this.rest[th], LIMBS.thigh, LIMBS.shin, l.target, l.pole, -1, q[th]);
      else { q[th].setFromEuler(l.thigh); knee = l.knee; }
      q[sh].setFromAxisAngle(X_AXIS, knee);
      // Coat skirt panel follows the thigh part-way (so crouches don't lift a rigid slab).
      const sk = side > 0 ? B.skL : B.skR;
      q[sk].identity().slerp(q[th], 0.5);
      this.keepSkirtAboveDeck(sk, q);
      if (l.pitch === null) q[ft].identity();
      else {
        // Keep the foot level (or at a set pitch) in root space regardless of the leg above it.
        _q.copy(q[B.hips]).multiply(q[th]).multiply(q[sh]).invert();
        _q2.setFromAxisAngle(X_AXIS, l.pitch);
        q[ft].multiplyQuaternions(_q, _q2);
      }
    }
    if (this.cloth) this.applyCloth(q);
  }

  /**
   * Turn each holding hand so its grip channel runs along the held prop's handle (props.ts PROP_GRIP) instead of
   * letting the handle cut through the fingers. With `twoHand`, the left wrist also slides so the left grip lands on
   * the right-hand prop's shaft, then turns along it. Works on the target pose (q = this.tq), like the IK.
   */
  private fitGrips(wChest: THREE.Matrix4): void {
    const P = this.P, q = this.tq;
    _gChest.setFromRotationMatrix(wChest);
    if (P.propR === 'ball') {
      // Two fists cradle the shot from below and the sides: turn each palm toward the ball centre.
      this.gripAt(-1, wChest, _gR); this.gripAt(1, wChest, _gL);
      _gTarget.addVectors(_gR, _gL).multiplyScalar(0.5); _gTarget.y += BALL_LIFT;
      for (const side of SIDES) this.palmToward(side, side > 0 ? _gL : _gR, _gTarget);
      return;
    }
    if (P.propR) this.fitHand(-1, P.propR, P.propDir, P.propUp);
    if (P.twoHand && P.propR && P.armL.ik && PROP_GRIP[P.propR]) {
      _gDir.copy(P.propDir).normalize();
      this.gripAt(-1, wChest, _gR);
      for (let it = 0; it < 3; it++) {
        this.fitHand(1, P.propR, P.propDir, P.propUp);
        this.gripAt(1, wChest, _gL);
        // Move the wrist by the left grip's offset from the shaft line (sliding along the shaft toward the shoulder
        // when the pose's grip is out of reach), re-solve the arm.
        let along = _gB.subVectors(_gL, _gR).dot(_gDir);
        _gN.copy(this.rest[B.uaL]).applyMatrix4(wChest);
        const t0 = _gB.subVectors(_gN, _gR).dot(_gDir), h2 = _gB.lengthSq() - t0 * t0;
        const reach = (LIMBS.upper + LIMBS.fore) * 0.97 + LEN.grip * 0.5;
        if (h2 < reach * reach) { const w = Math.sqrt(reach * reach - h2); along = Math.max(t0 - w, Math.min(t0 + w, along)); }
        else along = t0;
        _gB.copy(_gR).addScaledVector(_gDir, along).sub(_gL);
        _gTarget.setFromMatrixPosition(_gM).add(_gB);   // from where the wrist actually is (IK may have clamped)
        const elbow = solveTwoBone(wChest, this.rest[B.uaL], LIMBS.upper, LIMBS.fore, _gTarget, P.armL.pole, 1, q[B.uaL]);
        q[B.faL].setFromAxisAngle(X_AXIS, elbow);
        q[B.hdL].setFromEuler(P.armL.hand);
      }
      this.fitHand(1, P.propR, P.propDir, P.propUp);
    } else if (P.propL) this.fitHand(1, P.propL, P.propLDir, P.propLUp);
  }

  /** Rotate one hand (side +1 = left) onto prop `id` held along dir/up (root space); see props.ts PROP_GRIP. */
  private fitHand(side: 1 | -1, id: PropId, dir: THREE.Vector3, up: THREE.Vector3): void {
    const g = PROP_GRIP[id];
    if (!g) return;
    const q = this.tq;
    const ua = side > 0 ? B.uaL : B.uaR, fa = side > 0 ? B.faL : B.faR, hd = side > 0 ? B.hdL : B.hdR;
    orient(_gProp, dir, up);
    _gAxis.copy(g.axis).applyQuaternion(_gProp);
    _gFa.copy(_gChest).multiply(q[ua]).multiply(q[fa]);
    _gHand.copy(_gFa).multiply(q[hd]);
    _gC.copy(side > 0 ? CH_L : CH_R).applyQuaternion(_gHand);
    if (g.sign === 0 && _gC.dot(_gAxis) < 0) _gAxis.negate();
    // Smallest turn that lays the channel along the handle (keeps the pose's own wrist roll as far as possible) ...
    _gRot.setFromUnitVectors(_gC, _gAxis);
    _gHand.premultiply(_gRot);
    if (g.body) {
      // ... then roll about the handle so the prop's bulk sits beyond the fingers, not through them.
      _gB.copy(g.body).applyQuaternion(_gProp);
      _gN.copy(side > 0 ? PALM_L : PALM_R).applyQuaternion(_gHand);
      _gB.addScaledVector(_gAxis, -_gB.dot(_gAxis));
      _gN.addScaledVector(_gAxis, -_gN.dot(_gAxis));
      const ang = Math.atan2(_gC.crossVectors(_gN, _gB).dot(_gAxis), _gN.dot(_gB));
      _gRot.setFromAxisAngle(_gAxis, ang);
      _gHand.premultiply(_gRot);
    }
    q[hd].copy(_gFa.invert()).multiply(_gHand);
  }

  /** Smallest turn of a hand that points its palm (N) from its grip point `from` toward `to`. */
  private palmToward(side: 1 | -1, from: THREE.Vector3, to: THREE.Vector3): void {
    const q = this.tq, ua = side > 0 ? B.uaL : B.uaR, fa = side > 0 ? B.faL : B.faR, hd = side > 0 ? B.hdL : B.hdR;
    _gFa.copy(_gChest).multiply(q[ua]).multiply(q[fa]);
    _gHand.copy(_gFa).multiply(q[hd]);
    _gN.copy(side > 0 ? PALM_L : PALM_R).applyQuaternion(_gHand);
    _gB.subVectors(to, from).normalize();
    _gRot.setFromUnitVectors(_gN, _gB);
    _gHand.premultiply(_gRot);
    q[hd].copy(_gFa.invert()).multiply(_gHand);
  }

  /** Root-space grip point of a hand in the TARGET pose (side +1 = left). */
  private gripAt(side: 1 | -1, wChest: THREE.Matrix4, out: THREE.Vector3): THREE.Vector3 {
    const q = this.tq, ua = side > 0 ? B.uaL : B.uaR, fa = side > 0 ? B.faL : B.faR, hd = side > 0 ? B.hdL : B.hdR;
    _gM.copy(wChest).multiply(this.local(ua, q[ua], _gM2)).multiply(this.local(fa, q[fa], _gM2)).multiply(this.local(hd, q[hd], _gM2));
    return out.copy(GRIP.point).applyMatrix4(_gM);
  }

  /**
   * Kneeling/crouching lowers the hips, and a long coat skirt hanging from them would pass through the deck.
   * If the hem would end up below SKIRT_CLEARANCE, swing the panel outward (in the direction it already leans, else
   * forward) just far enough that the hem clears the deck. Works on the target pose, so blending stays smooth.
   */
  private keepSkirtAboveDeck(sk: number, q: THREE.Quaternion[]): void {
    const hem = sk === B.skL ? this.hemL : this.hemR;
    if (!hem.length) return;
    // Pivot of this skirt bone in root space, from the TARGET pose (root → hips → skirt).
    _hipsW.copy(q[B.root]).multiply(q[B.hips]);
    _pivot.copy(this.rest[sk]).applyQuaternion(q[B.hips]).add(this.hipsT).applyQuaternion(q[B.root]).add(this.rest[B.root]);
    _skW.copy(_hipsW).multiply(q[sk]);
    if (this.lowestHem(hem, _skW) >= SKIRT_CLEARANCE) return;
    // Smallest swing about the hips' X axis (forward or back) that lifts every hem sample clear of the deck.
    _sx.set(1, 0, 0).applyQuaternion(_hipsW);
    let bestQ: THREE.Quaternion | null = null, bestLow = -Infinity;
    for (let a = SKIRT_STEP; a <= SKIRT_MAX + 1e-6 && !bestQ; a += SKIRT_STEP) {
      for (const sign of [1, -1]) {
        _skTry.setFromAxisAngle(_sx, sign * a).multiply(_skW);
        const low = this.lowestHem(hem, _skTry);
        if (low >= SKIRT_CLEARANCE) { bestQ = _skTry.clone(); break; }
        if (low > bestLow) bestLow = low;
      }
    }
    if (!bestQ) return; // can't clear (extreme pose) — leave as is rather than flipping the coat
    q[sk].copy(_hipsW).invert().multiply(bestQ);
  }

  /** Lowest root-space y of the hem samples for a skirt orientation `w` (root space) about `_pivot`. */
  private lowestHem(hem: THREE.Vector3[], w: THREE.Quaternion): number {
    let low = Infinity;
    for (const h of hem) low = Math.min(low, _pivot.y + _v.copy(h).applyQuaternion(w).y);
    return low;
  }

  /** Root-space matrix of a bone from the CURRENT (blended) bone transforms. */
  private boneWorld(i: number, out: THREE.Matrix4): THREE.Matrix4 {
    out.identity();
    const chain: number[] = CHAINS[i];
    for (const j of chain) {
      const b = this.bones[j];
      _mC.compose(b.position, b.quaternion, _one);
      out.multiply(_mC);
    }
    return out;
  }

  /**
   * Carried-weapon override of the pose's props: strip weapon props the pose put in the hands (reference idles hold
   * twin blades; walk/run hold nothing), then, while drawn or mid-transition, put the carried weapon in the right hand.
   */
  private applyCarry(dt: number): void {
    const P = this.P, w = this.carry!;
    const inCombatPose = (this.shot !== null && this.shot.pose !== 'jump') || COMBAT_POSES.has(this.pose);
    const sp = this.shot?.pose, kind = sp === 'draw' || sp === 'sheathe' ? drawKindOf(w) : null;
    if (kind && sp && this.shot) this.draw = drawFrame(kind, sp as 'draw' | 'sheathe', this.shot.t / this.shot.dur).inHand;   // the captured hand decides when the weapon leaves / enters the sheath
    else {
      const want = this.drawn || inCombatPose ? 1 : 0;
      this.draw += Math.max(-1, Math.min(1, (want - this.draw) / Math.max(1e-3, DRAW_SEC) * dt)) ;
      this.draw = Math.max(0, Math.min(1, this.draw));
    }
    const poseHoldsCarry = inCombatPose && P.propR === w;
    if (!poseHoldsCarry) {
      if (P.propR && WEAPON_PROPS.has(P.propR)) P.propR = null;
      if (P.propL && WEAPON_PROPS.has(P.propL)) P.propL = null;
      if (P.twoHand && !P.propR) P.twoHand = false;
    }
    if (this.draw > 0 && !P.propR) {
      // Low-ready carry: blade forward and down; the arm keeps whatever swing the gait gave it.
      P.propR = w; P.propDir.set(-0.12, -0.4, 0.91).normalize(); P.propUp.set(0, 0.91, 0.4);
      if (!P.armR.ik) P.armR.elbow = Math.min(P.armR.elbow, -0.5);
    }
    if (this.draw > 0 && !P.armR.ik && (this.pose === 'walk' || this.pose === 'run') && !inCombatPose) {
      // Weapon drawn on the move: the sword arm holds its low-ready carry (blade forward) instead of pumping with the
      // gait; the left arm and the legs keep the retargeted walk / run (gait-retarget.ts).
      const k = ss(this.draw);
      P.armR.upper.x += (-0.5 - P.armR.upper.x) * k; P.armR.upper.z += (-0.16 - P.armR.upper.z) * k;
      P.armR.elbow += (-0.9 - P.armR.elbow) * k;
    }
  }

  /**
   * Held accessory of an NPC (cane / staff planted at the side, a mug polished in front of the belly, hands clasped), applied
   * to the solved idle / walk pose. The arms are set in FK, so the walk's arm swing and the idle's weight shift stay out of it.
   */
  private applyHeld(t: number, moving: boolean): void {
    const P = this.P, h = this.held!;
    if (this.pose !== 'idle' && this.pose !== 'walk') return;
    const walking = moving || this.pose === 'walk';
    if (h === 'cane' || h === 'staff') {
      // Right hand on the stick, planted just ahead of the foot; it tilts a little with the walk (swayProp).
      P.propR = h; P.propL = null; P.twoHand = false;
      P.armR.ik = false; P.armR.upper.set(-0.26, 0, -0.1); P.armR.elbow = h === 'staff' ? -0.75 : -0.62; P.armR.hand.set(0.1, 0, 0);
      P.propDir.set(-0.03, -1, h === 'staff' ? 0.06 : 0.16).normalize(); P.propUp.set(0, 0, 1);
    } else if (h === 'mug') {
      P.propR = 'tankard'; P.propL = null; P.twoHand = false;
      P.armR.ik = false; P.propDir.set(0.32, 0.02, 0.95).normalize(); P.propUp.set(0, 1, 0);
      if (walking) { P.armR.upper.set(-0.42, 0, -0.14); P.armR.elbow = -1.15; P.armR.hand.set(0, 0, 0); return; }
      // Standing: mug at the belt in the right hand, the left hand rubbing it with a cloth.
      const w = t * 3.4;
      P.armR.upper.set(-0.55, 0, 0.3); P.armR.elbow = -1.5; P.armR.hand.set(0, 0, 0);
      P.armL.ik = false; P.armL.upper.set(-0.85 + 0.04 * Math.sin(w), 0, -0.2); P.armL.elbow = -1.55 + 0.1 * Math.sin(w + 1); P.armL.hand.set(0, 0, 0);
    } else if (h === 'clasp') {
      P.propR = null; P.propL = null; P.twoHand = false;
      // Both hands meet in front of the belt, the right over the left (IK targets like the quartermaster's clipboard hold).
      const z = this.ctx.d.td + 0.16, br = 0.004 * Math.sin(t * 1.5);
      P.armL.ik = true; P.armL.target.set(0.045, 1.1 + br, z); P.armL.pole.set(1, -0.8, -0.2); P.armL.hand.set(0.25, 0.1, 0.1);
      P.armR.ik = true; P.armR.target.set(-0.045, 1.13 + br, z + 0.03); P.armR.pole.set(-1, -0.8, -0.2); P.armR.hand.set(0.25, -0.1, -0.1);
    }
  }

  /** Root-space transform of the carried weapon in its sheath/holster (hips-local SHEATH slot). */
  private sheathPose(m: THREE.Mesh, id: CombatProp): void {
    const sl = SHEATH[id], d = this.ctx.d;
    this.boneWorld(B.hips, _mA);
    _v.set(sl.side * (d.ww + sl.out), sl.y, sl.z);
    orient(_q3, _v2.set(sl.side * sl.dir[0], sl.dir[1], sl.dir[2]), _v3.set(sl.side, 0, 0));
    m.position.copy(_v).applyMatrix4(_mA);
    _mC.makeRotationFromQuaternion(_q3);
    _mB.multiplyMatrices(_mA, _mC);
    m.quaternion.setFromRotationMatrix(_mB);
  }

  private prop(key: string, id: PropId): THREE.Mesh {
    let m = this.props.get(key);
    if (!m) {
      m = new THREE.Mesh(propGeometry(id, this.quality, this.captain ? 'captain' : 'default'), this.currentMaterial());
      this.props.set(key, m);
      this.root.add(m);
    }
    return m;
  }

  private placeProps(): void {
    const P = this.P;
    const carry = this.carry;
    // A carried weapon never blinks out during pose blends (that made it vanish as idle -> run switched).
    const show = (carry !== null || this.blend > 0.55) && !this.far;
    const keyR = P.propR ? `R:${P.propR}` : '', keyL = P.propL ? `L:${P.propL}` : '';
    const keyS = carry && this.draw < 1 ? `R:${carry}` : '';
    for (const [key, m] of this.props) m.visible = show && (key === keyR || key === keyL || key === keyS || (key === 'line' && P.line > 0 && P.propR === 'rod'));
    if (!show) return;
    if (carry && this.draw < 1 && !(P.propR === carry && this.draw > 0)) {
      // Fully sheathed (draw == 0): the weapon sits in its sheath/holster.
      const m = this.prop(`R:${carry}`, carry);
      this.sheathPose(m, carry);
      m.visible = true;
      if (!P.propR) return;
    }
    if (P.propR) {
      const m = this.prop(keyR, P.propR);
      const gripR = this.grip(B.hdR, _v);
      if (P.propR === 'ball') {
        const gripL = this.grip(B.hdL, _v2);
        m.position.addVectors(gripR, gripL).multiplyScalar(0.5);
        m.position.y += BALL_LIFT;
        m.quaternion.identity();
      } else {
        m.position.copy(gripR);
        orient(m.quaternion, P.propDir, P.propUp);
        // A held cane / staff is planted on the ground whatever the arm does: stretch its shaft so the ferrule reaches y = 0.
        if (P.propR === 'cane' || P.propR === 'staff') {
          const reach = P.propR === 'cane' ? CANE_TIP : STAFF_TIP, down = Math.max(0.4, -P.propDir.y);
          m.scale.set(1, 1, Math.max(0.8, Math.min(1.25, gripR.y / (reach * down))));
        } else if (m.scale.z !== 1) m.scale.set(1, 1, 1);
        if (carry && P.propR === carry && this.draw < 1) {
          // Draw / sheathe transition: travel between the sheath and the hand.
          const k = ss(this.draw);
          _v2.copy(m.position); _q3.copy(m.quaternion);
          this.sheathPose(m, carry);
          m.position.lerp(_v2, k); m.quaternion.slerp(_q3, k);
        }
      }
      if (P.propR === 'rod' && P.line > 0) {
        const line = this.prop('line', 'line');
        line.visible = true;
        _v2.copy(m.position).addScaledVector(P.propDir, ROD_TIP);
        line.position.copy(_v2);
        _D.subVectors(P.lineEnd, _v2);
        const len = Math.max(0.01, _D.length());
        line.quaternion.setFromUnitVectors(_down, _D.divideScalar(len));
        line.scale.set(1, len, 1);
      }
    }
    if (P.propL) {
      const m = this.prop(keyL, P.propL);
      m.position.copy(this.grip(B.hdL, _v));
      orient(m.quaternion, P.propLDir, P.propLUp);
    }
  }

  private grip(hand: number, out: THREE.Vector3): THREE.Vector3 {
    this.boneWorld(hand, _mA);
    return out.set(0, -LEN.grip, 0.01).applyMatrix4(_mA);
  }

  private currentMaterial(): THREE.Material {
    return this.fadeMat ?? (this.own ? ownCharacterMaterial() : characterMaterial());
  }

  private applyMaterials(): void {
    const base = this.own ? ownCharacterMaterial() : characterMaterial();
    if (this.fade >= 0.999) {
      if (this.fadeMat) { this.fadeMat.dispose(); this.fadeMat = null; }
    } else {
      if (!this.fadeMat || this.fadeOwn !== this.own) {
        this.fadeMat?.dispose();
        this.fadeMat = base.clone();
        this.fadeMat.transparent = true;
        this.fadeOwn = this.own;
      }
      this.fadeMat.opacity = this.fade;
    }
    const mat = this.fadeMat ?? base;
    this.mesh.material = mat;
    for (const m of this.props.values()) m.material = mat;
    this.root.visible = this.fade > 0.01;
  }

  setOwn(own: boolean): void {
    if (own === this.own) return;
    this.own = own;
    this.lod.setOwn(own);
    this.applyMaterials();
  }

  setFade(alpha: number): void {
    const a = Math.max(0, Math.min(1, alpha));
    if (a === this.fade && (a >= 0.999) === (this.fadeMat === null)) return;
    this.fade = a;
    this.applyMaterials();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    releaseFabricTexture();
    this.root.removeFromParent();
    this.fadeMat?.dispose();
    this.fadeMat = null;
    this.skeleton.dispose();
    this.lod.dispose();
    releaseBody(this.bodyKey);
  }

  /** Debug/perf: triangles drawn for this figure (body + visible props). */
  get triangles(): number {
    let n = (this.mesh.geometry.getAttribute('position').count / 3);
    for (const m of this.props.values()) if (m.visible) n += m.geometry.getAttribute('position').count / 3;
    return n;
  }
}

/** Length (s) of the captured draw / put-away, per weapon kind. */
const DRAW_ANIM_SEC = { sword: { draw: 0.8, sheathe: 1.2 }, gun: { draw: 0.8, sheathe: 0.9 } } as const;
/** The hop: seconds, and metres gained at the top. */
const JUMP_SEC = 0.78, JUMP_HEIGHT = 0.75;
/** Seconds to draw / sheathe a carried weapon. */
const DRAW_SEC = 0.22;
/** Props that are weapons (the carried-weapon override replaces these; tools such as the hammer are left alone). */
const WEAPON_PROPS: ReadonlySet<PropId> = new Set<PropId>(['cutlass', 'dagger', 'pistol', 'rifle', 'rustySword']);
/** Poses that are combat stances/clips: the carried weapon is in hand for them. */
const COMBAT_POSES: ReadonlySet<Pose> = new Set<Pose>(['attack', 'guard', 'parry', 'slash', 'stab', 'lunge', 'aim', 'shoot', 'reload']);
/**
 * Sheath / holster slots, hips-bone local. `side` +1 = left hip; the prop's +Z (blade / barrel) points along `dir`
 * (x mirrored by side), its grip sitting `out` beyond the waist half-width ww, `y` above the hip bone, `z` forward.
 */
const SHEATH: Readonly<Record<CombatProp, { side: 1 | -1; out: number; y: number; z: number; dir: readonly [number, number, number] }>> = {
  cutlass: { side: 1, out: 0.075, y: 0.0, z: 0.02, dir: [0.06, -0.78, -0.62] },
  dagger: { side: -1, out: 0.07, y: -0.02, z: -0.06, dir: [0.0, -0.55, -0.83] },
  pistol: { side: -1, out: 0.07, y: -0.04, z: 0.04, dir: [0.0, -0.45, 0.89] },
  rustySword: { side: 1, out: 0.075, y: 0.0, z: 0.02, dir: [0.06, -0.78, -0.62] },
  rifle: { side: -1, out: 0.09, y: 0.1, z: -0.16, dir: [-0.02, -0.55, -0.83] },   // slung at the right hip, muzzle down (not yet seen in game)
};

function orient(out: THREE.Quaternion, dir: THREE.Vector3, up: THREE.Vector3): void {
  _Z.copy(dir).normalize();
  _Yv.copy(up).addScaledVector(_Z, -up.dot(_Z));
  if (_Yv.lengthSq() < 1e-8) _Yv.set(0, 1, 0).addScaledVector(_Z, -_Z.y);
  _Yv.normalize();
  _X.crossVectors(_Yv, _Z);
  _basis.makeBasis(_X, _Yv, _Z);
  out.setFromRotationMatrix(_basis);
}

/** Bone chains root → bone (inclusive), for root-space matrices. */
const CHAINS: number[][] = (() => {
  const out: number[][] = [];
  for (let i = 0; i < PARENT.length; i++) {
    const c: number[] = [];
    for (let j = i; j >= 0; j = PARENT[j]) c.unshift(j);
    out.push(c);
  }
  return out;
})();
