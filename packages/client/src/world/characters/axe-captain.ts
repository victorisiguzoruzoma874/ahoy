// The Axe Captain: a finished rigged character (Mixamo "Brute", see scripts/build-axe-captain.mjs) who can be chosen as your captain in the wardrobe.
// His only weapon is the battle axe that comes with the model: in his hand while the weapon is drawn, on his back otherwise. He plays every clip from the
// supplied animation files: the idle, the walks and runs, the three combos (cut into single swings so one press plays one cut and the next press the next),
// the backhand, downward chop, low 360, kick and the leap attack, the draw and sheathe over the shoulder, the guard crouch, the hit reaction, the taunt, and the
// rifle stance and shot (upper body only, so he can aim while walking).
//
// This is a Character like the code-built figure and sits on top of one: until the model has loaded (and for good where models cannot load: tests, the server)
// the code-built captain is what is drawn, and every call is also passed to it so the state (weapon carried, drawn, ...) is always there.
//
// Blending: a base layer (idle / walk / run / crouch) always weighs 1; the rifle upper-body layer and the full-body one-shot layer are laid over it with the weight
// that gives them their share (a layer with share f weighs f / (1 - f) against the base, which three's mixer normalises).
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { IMPACT_U } from '@ahoy/shared';
import type { Quality } from '../../state/store';
import { canLoadWorldModels } from '../model-library';
import { AXE_CAPTAIN_HEIGHT_M, AXE_CAPTAIN_URL, AXE_CLIPS, type AxeClipId } from './axe-captain-data';
import { characterMaterial, ownCharacterMaterial } from './materials';
import { jumpArc } from './poses';
import { propGeometry, type PropId } from './props';
import { RUN_ENTER, RUN_EXIT, type Locomotion } from './locomotion';
import type { Character, CombatProp, Pose } from './index';

/** One swing cut out of a longer clip: wind-up from t0, the blow at hit, follow-through to t1 (seconds in the source clip). */
interface Cut { clip: AxeClipId; t0: number; hit: number; t1: number }
export const AXE_CUTS = {
  c2a: { clip: 'combo2', t0: 0.4, hit: 1.0, t1: 1.45 }, c2b: { clip: 'combo2', t0: 1.3, hit: 1.67, t1: 2.15 }, c2c: { clip: 'combo2', t0: 2.0, hit: 2.63, t1: 3.2 },
  c3a: { clip: 'combo3', t0: 0.4, hit: 1.03, t1: 1.45 }, c3b: { clip: 'combo3', t0: 1.3, hit: 1.77, t1: 2.5 },
  c1a: { clip: 'combo1', t0: 1.3, hit: 1.93, t1: 2.6 }, c1b: { clip: 'combo1', t0: 2.5, hit: 2.93, t1: 3.9 },
  backhand: { clip: 'backhand', t0: 0.3, hit: 1.1, t1: 1.9 }, downward: { clip: 'downward', t0: 0.1, hit: 0.85, t1: 1.4 }, spin: { clip: 'spin', t0: 0.3, hit: 1.0, t1: 1.8 },
  kick: { clip: 'kick', t0: 0.1, hit: 0.65, t1: 1.15 }, leap: { clip: 'leap', t0: 0.9, hit: 1.73, t1: 2.5 },
} as const satisfies Record<string, Cut>;
export type AxeCutId = keyof typeof AXE_CUTS;
/** The order a run of presses walks through: the three-cut combo, the two-cut one, the long combo, then the single heavy swings. */
export const AXE_CHAIN: readonly AxeCutId[] = ['c2a', 'c2b', 'c2c', 'c3a', 'c3b', 'c1a', 'c1b', 'backhand', 'downward', 'spin'];
/** A press this long after the last one starts the chain over. */
const CHAIN_RESET_SEC = 1.9;

const FADE_BASE = 0.2, FADE_LAYER = 0.14;
const JUMP_SEC = 0.78, JUMP_HEIGHT = 0.75;
/** Bones the rifle stance takes over (the legs and hips keep the walk). */
const UPPER = /(Spine|Neck|Head|Shoulder|Arm|Hand)/, LOWER = /(UpLeg|Leg|Foot|Toe|Hips)/;
const BASE_IDS: readonly AxeClipId[] = ['idle', 'walk', 'run', 'walkBack', 'runBack', 'walkLeft', 'crouch', 'swim', 'tread'];

// ───────── model loading (once; every figure clones it) ─────────
interface Prepared { gltf: GLTF; clips: Map<string, THREE.AnimationClip>; headDir: THREE.Vector3 }
let loading: Promise<Prepared | null> | null = null;
let prepared: Prepared | null = null;
export const axeCaptainReady = (): boolean => prepared !== null;
/** Make a loaded glTF ready for cloning (also the way tests hand the class a model without a browser). */
export function prepareAxeCaptain(gltf: GLTF): Prepared {
  const clips = new Map(gltf.animations.map((a) => [a.name, a]));
  // the rifle stance and shot for the upper body alone: the tracks of the arms, spine and head
  for (const [from, to] of [['rifleAim', 'rifleAimUp'], ['rifleFire', 'rifleFireUp']] as const) {
    const src = clips.get(from); if (!src) continue;
    clips.set(to, new THREE.AnimationClip(to, src.duration, src.tracks.filter((t) => { const b = t.name.split('.')[0]!; return UPPER.test(b) && !LOWER.test(b); }).map((t) => t.clone())));
  }
  gltf.scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isMesh) { o.userData.skipAutoShadow = true; m.frustumCulled = false; m.castShadow = true; }
  });
  // the axe head's direction in the hand's space: toward the vertex farthest from the grip
  const axe = gltf.scene.getObjectByName('Axe') as THREE.Mesh | undefined, headDir = new THREE.Vector3(0, 0, 1);
  if (axe) { const p = axe.geometry.attributes.position, v = new THREE.Vector3(); let far = 0; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); if (v.length() > far) { far = v.length(); headDir.copy(v); } } headDir.normalize(); }
  prepared = { gltf, clips, headDir };
  return prepared;
}
export function loadAxeCaptain(): Promise<Prepared | null> {
  if (!canLoadWorldModels()) return Promise.resolve(null);
  loading ??= new Promise<Prepared | null>((resolve) => {
    new GLTFLoader().load(AXE_CAPTAIN_URL, (gltf) => { try { resolve(prepareAxeCaptain(gltf)); } catch { resolve(null); } }, undefined, () => resolve(null));
  });
  return loading;
}

/** Body offsets for the water and fallen poses: pitch (rad), height and forward shift (m). Swimming and treading have clips of their own (the body is already pitched in them); the fallen poses tilt the standing idle. */
function standIn(pose: Pose, h: number): { pitch: number; y: number; z: number; clip: AxeClipId } {
  switch (pose) {
    case 'tread': return { pitch: 0, y: -1.65, z: 0, clip: 'tread' };
    case 'swim': return { pitch: 0, y: -0.95, z: 0, clip: 'swim' };
    case 'climb': return { pitch: -0.15, y: -h * 0.3, z: 0, clip: 'walk' };
    case 'defeated': return { pitch: -Math.PI / 2, y: -0.12, z: h * 0.5, clip: 'idle' };
    case 'fall': return { pitch: -Math.PI / 2, y: 0.22, z: h * 0.5, clip: 'idle' };
    default: return { pitch: 0, y: 0, z: 0, clip: 'idle' };
  }
}

interface OneShot {
  pose: Pose; cut: Cut | null; clip: AxeClipId; t: number; dur: number; hold: boolean;
  /** 'warp': the cut's blow is placed at the game's impact phase; 'real': plays at its own speed from t0. */
  mode: 'warp' | 'real'; impactU: number; upper: boolean;
}

class RigState {
  readonly scene: THREE.Object3D; readonly mixer: THREE.AnimationMixer;
  readonly actions = new Map<string, THREE.AnimationAction>();
  readonly weight = new Map<string, number>();
  readonly hand: THREE.Object3D; readonly leftHand: THREE.Object3D; readonly spine: THREE.Object3D; readonly head: THREE.Object3D;
  readonly axe: THREE.Object3D | null;
  readonly backPos = new THREE.Vector3(); readonly backQuat = new THREE.Quaternion();
  readonly meshes: THREE.Mesh[] = [];
  constructor(readonly p: Prepared) {
    this.scene = cloneSkinned(p.gltf.scene);
    this.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) this.meshes.push(o as THREE.Mesh); });
    this.mixer = new THREE.AnimationMixer(this.scene);
    const bone = (n: string) => this.scene.getObjectByName(n)!;
    this.hand = bone('mixamorigRightHand'); this.leftHand = bone('mixamorigLeftHand'); this.spine = bone('mixamorigSpine2'); this.head = bone('mixamorigHead');
    this.axe = this.scene.getObjectByName('Axe') ?? null;
    // where the axe rides on the back, in the upper spine's own space: the handle slants from the left hip up past the right shoulder, the blade high
    this.scene.updateMatrixWorld(true);
    const qs = this.spine.getWorldQuaternion(new THREE.Quaternion()).invert();
    const want = new THREE.Vector3(-0.45, 0.88, -0.1).normalize().applyQuaternion(qs);
    this.backQuat.setFromUnitVectors(p.headDir, want);
    this.backPos.set(0.06, -0.55, -0.22).applyQuaternion(qs);
    for (const [id, clip] of p.clips) {
      const a = this.mixer.clipAction(clip); a.enabled = false; a.setEffectiveWeight(0); a.play();
      a.setLoop((AXE_CLIPS as Record<string, { loop: boolean }>)[id]?.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity); a.clampWhenFinished = true;
      this.actions.set(id, a); this.weight.set(id, 0);
    }
  }
  /** Seat the axe in the hand or on the back. */
  seatAxe(inHand: boolean): void {
    const axe = this.axe; if (!axe) return;
    const target = inHand ? this.hand : this.spine;
    if (axe.parent !== target) target.add(axe);
    if (inHand) { axe.position.set(0, 0, 0); axe.quaternion.identity(); } else { axe.position.copy(this.backPos); axe.quaternion.copy(this.backQuat); }
  }
}

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4();

export class AxeCaptain implements Character {
  readonly root = new THREE.Group();
  readonly height = AXE_CAPTAIN_HEIGHT_M;
  private rig: RigState | null = null;
  private disposed = false;
  private pose: Pose = 'idle';
  private loco: Locomotion | null = null;
  private carry: CombatProp | null = null;
  private drawn = false;
  private own = false;
  private fade = 1;
  private shot: OneShot | null = null;
  private chain = 0; private lastSwing = -99; private clock = 0;
  private baseId: AxeClipId = 'idle';
  private running = false;
  private layer = { upper: 0, full: 0 };
  private upperShot = 0;
  private axeInHand = false;
  private drawing: { kind: 'draw' | 'sheathe'; t: number; grab: number; dur: number } | null = null;
  private gun = new Map<PropId, THREE.Mesh>();
  private autoSwing = 0;
  private mine = new Map<THREE.Material, THREE.Material>();
  private shared = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();

  /** Holds the code-built captain. Hidden as a whole once the model is there: the figure's own code sets its root's `visible` (every fade), so the switch has to sit on a parent it cannot reach. */
  private readonly standIn = new THREE.Group();

  constructor(private readonly inner: Character, private readonly quality: Quality) {
    this.standIn.add(inner.root);
    this.root.add(this.standIn);
    if (axeCaptainReady()) this.adopt(prepared!); else void loadAxeCaptain().then((p) => { if (p && !this.disposed) this.adopt(p); });
  }

  /** The model has loaded: it takes over from the code-built captain. */
  private adopt(p: Prepared): void {
    const rig = new RigState(p);
    this.standIn.visible = false;
    this.root.add(rig.scene);
    this.rig = rig;
    for (const m of rig.meshes) this.shared.set(m, m.material);
    rig.seatAxe(this.axeShouldBeInHand()); this.axeInHand = this.axeShouldBeInHand();
    this.setBase('idle', 1, true);
    this.restyle();
  }

  // ───────── Character API ─────────
  setPose(pose: Pose): void {
    const was = this.pose;
    this.pose = pose; this.inner.setPose(pose);
    // the lobby waves and the crew cheers by setting a pose, not by playing a clip: the taunt plays once as it starts
    if (this.rig && pose !== was && (pose === 'wave' || pose === 'cheer') && !this.shot) this.play(pose, 2.6);
  }
  setWeapon(weapon: CombatProp): void { this.inner.setWeapon(weapon); }
  setCarry(weapon: CombatProp | null): void { this.carry = weapon; this.inner.setCarry(weapon); }
  setDrawn(drawn: boolean): void {
    if (drawn === this.drawn) return;
    this.drawn = drawn; this.inner.setDrawn(drawn);
    const rig = this.rig; if (!rig) return;
    const melee = this.carry !== 'rifle' && this.carry !== 'pistol';
    const still = !this.loco || this.loco.speed < 0.35;
    if (melee && still && this.pose === 'idle' && !this.shot) {
      // reach back over the shoulder and take the axe (or put it away): the axe changes places at the clip's own moment
      const kind = drawn ? 'draw' : 'sheathe', info = AXE_CLIPS[kind];
      this.drawing = { kind, t: 0, grab: info.grab ?? info.duration * 0.5, dur: info.duration / 1.9 };
    } else { this.drawing = null; this.seatAxeNow(); }
  }
  isDrawn(): boolean { return this.inner.isDrawn(); }

  jump(): boolean {
    if (this.shot || (this.pose !== 'idle' && this.pose !== 'walk' && this.pose !== 'run')) return false;
    if (!this.rig) return this.inner.jump?.() ?? false;
    this.shot = { pose: 'jump', cut: AXE_CUTS.leap, clip: 'leap', t: 0, dur: JUMP_SEC, hold: false, mode: 'warp', impactU: 0.5, upper: false };
    // only the airborne part of the leap (the run-up and the landing blow are not a hop): shrink the cut to it
    this.shot.cut = { clip: 'leap', t0: 0.78, hit: 1.2, t1: 1.62 };
    return true;
  }
  jumpLift(): number { const s = this.shot; return s && s.pose === 'jump' ? JUMP_HEIGHT * jumpArc(s.t / s.dur) : (this.rig ? 0 : this.inner.jumpLift?.() ?? 0); }

  play(pose: Pose, durationSec: number, hold = false): void {
    this.inner.play(pose, durationSec, hold);
    const dur = Math.max(0.05, Number.isFinite(durationSec) ? durationSec : 0.5);
    if (!this.rig) return;
    if (pose === 'draw' || pose === 'sheathe') { return; }   // the draw / sheathe over the shoulder is driven by setDrawn
    this.drawing = null;
    const base: OneShot = { pose, cut: null, clip: 'idle', t: 0, dur, hold, mode: 'warp', impactU: IMPACT_U.slash, upper: false };
    switch (pose) {
      case 'slash': case 'attack': {
        if (this.clock - this.lastSwing > CHAIN_RESET_SEC) this.chain = 0;
        const id = AXE_CHAIN[this.chain % AXE_CHAIN.length]!; this.chain++; this.lastSwing = this.clock;
        this.shot = { ...base, cut: AXE_CUTS[id], clip: AXE_CUTS[id].clip }; break;
      }
      case 'stab': this.shot = { ...base, cut: AXE_CUTS.kick, clip: 'kick', impactU: IMPACT_U.stab }; break;
      case 'lunge': this.shot = { ...base, cut: AXE_CUTS.leap, clip: 'leap', impactU: IMPACT_U.lunge }; break;
      case 'shoot': this.shot = { ...base, cut: { clip: 'rifleFire', t0: 0.07, hit: 0.1, t1: 1.167 }, clip: 'rifleFire', mode: 'real', upper: true }; break;
      case 'parry': this.shot = { ...base, cut: { clip: 'blockReact', t0: 0, hit: 0.15, t1: 1.3 }, clip: 'blockReact' }; break;
      case 'stagger': case 'hurt': this.shot = { ...base, cut: { clip: 'react', t0: 0, hit: 0.2, t1: 1.7 }, clip: 'react' }; break;
      case 'cheer': case 'wave': this.shot = { ...base, cut: { clip: 'taunt', t0: 0, hit: 0.7, t1: 2.8 }, clip: 'taunt', impactU: 0.25 }; break;
      case 'fall': case 'defeated': this.shot = { ...base, cut: null, clip: 'idle' }; break;
      default: this.shot = null;   // reload, aim, jump, guard and the rest are base / layer states, not one-shots
    }
    if (this.shot && this.shot.pose !== 'jump') this.seatAxeNow();
  }
  stopPlay(): void { this.inner.stopPlay(); if (this.shot?.pose !== 'jump') this.shot = null; }
  playing(): Pose | null { return this.rig ? (this.shot?.pose ?? null) : this.inner.playing(); }
  setLocomotion(l: Locomotion | null): void { this.loco = l; this.inner.setLocomotion?.(l); }
  setLookTarget(relYaw: number | null, relPitch?: number, distance?: number): void { this.inner.setLookTarget?.(relYaw, relPitch, distance); }
  setTalking(on: boolean): void { this.inner.setTalking?.(on); }
  setOwn(own: boolean): void { this.inner.setOwn(own); if (own !== this.own) { this.own = own; this.restyle(); } }
  setFade(alpha: number): void { this.inner.setFade(alpha); const a = Math.max(0, Math.min(1, alpha)); if (a !== this.fade) { this.fade = a; this.restyle(); } }

  /** What the figure is doing right now (tests and debugging). */
  debug(): { loaded: boolean; base: string; clip: string | null; axe: string | null; gun: boolean; upper: number; full: number } {
    return { loaded: !!this.rig, base: this.baseId, clip: this.shot?.clip ?? null, axe: this.rig?.axe?.parent?.name ?? null, gun: [...this.gun.values()].some((g) => g.visible), upper: this.layer.upper, full: this.layer.full };
  }
  /** The skeleton's bones by name (tests). */
  bone(name: string): THREE.Object3D | null { return this.rig?.scene.getObjectByName(name) ?? null; }

  // ───────── per frame ─────────
  update(dt: number, t: number): void {
    this.clock += dt;
    const rig = this.rig;
    if (!rig) { this.inner.update(dt, t); return; }
    this.step(rig, Math.min(dt, 0.1));
  }

  private gunDrawn(): boolean { return (this.carry === 'rifle' || this.carry === 'pistol') && this.drawn; }
  private axeShouldBeInHand(): boolean {
    if (this.drawing) return this.drawing.kind === 'draw' ? this.drawing.t >= this.drawing.grab : this.drawing.t < this.drawing.grab;
    if (this.gunDrawn()) return false;
    const s = this.shot; if (s && s.pose !== 'jump' && s.upper === false && ['slash', 'attack', 'stab', 'lunge'].includes(s.pose)) return true;
    return this.drawn;
  }
  private seatAxeNow(): void { const rig = this.rig; if (!rig) return; const h = this.axeShouldBeInHand(); if (h !== this.axeInHand || !rig.axe?.parent) { this.axeInHand = h; rig.seatAxe(h); } }

  private setBase(id: AxeClipId, ts: number, instant = false): void {
    const rig = this.rig; if (!rig) return;
    this.baseId = id;
    const a = rig.actions.get(id); if (a) a.setEffectiveTimeScale(ts);
    if (instant) for (const b of BASE_IDS) rig.weight.set(b, b === id ? 1 : 0);
  }

  private step(rig: RigState, dt: number): void {
    const loco = this.loco, still = !loco || loco.speed < 0.35, gun = this.gunDrawn();
    // ── one-shot clock and the NPC fight loop ──
    const s = this.shot;
    if (s) {
      s.t += dt;
      if (s.t >= s.dur && !s.hold && !(s.pose === 'shoot' && gun && false)) this.shot = null;
    }
    if (!this.shot && this.pose === 'attack') { this.autoSwing -= dt; if (this.autoSwing <= 0) { this.play('attack', 0.8); this.autoSwing = 1.5; } }
    // ── what the base layer plays ──
    const so = standIn(this.shot?.pose === 'fall' || this.shot?.pose === 'defeated' ? this.shot.pose : this.pose, this.height);
    let base: AxeClipId = so.clip, ts = 1;
    const moving = !still;
    // The player's gait switches walk <-> run on speed (the same thresholds as locomotion.ts, so legs and ground agree), whatever pose the game names: ashore it only ever says 'walk'.
    if (loco && moving && !loco.walkOnly) this.running = this.running ? loco.speed >= RUN_EXIT : loco.speed > RUN_ENTER; else if (!moving) this.running = false;
    if (this.pose === 'guard') base = 'crouch';
    else if (this.pose === 'run' || (this.running && this.pose !== 'swim' && this.pose !== 'climb')) { base = 'run'; if (loco) ts = clamp(loco.speed / (AXE_CLIPS.run.travel / AXE_CLIPS.run.duration), 0.4, 2.2); }
    else if (this.pose === 'walk' || moving) { base = so.clip === 'idle' && this.pose !== 'walk' && !moving ? 'idle' : 'walk'; if (loco && moving) ts = clamp(loco.speed / (AXE_CLIPS.walk.travel / AXE_CLIPS.walk.duration), 0.5, 2.4); }
    else if (this.pose === 'swim') { base = 'swim'; ts = 1.15; }
    else if (this.pose === 'climb') { base = 'walk'; ts = 1.1; }
    if (base !== this.baseId || (base === 'walk' || base === 'run')) this.setBase(base, ts);
    // ── weights ──
    const rate = dt / FADE_BASE;
    let sum = 0;
    for (const id of BASE_IDS) { const w = rig.weight.get(id) ?? 0, target = id === this.baseId ? 1 : 0; const nw = w + clamp(target - w, -rate, rate); rig.weight.set(id, nw); sum += nw; }
    // layers
    const one = this.shot, oneUp = one?.upper ?? false;
    // a one-shot eases in over its first 0.1 s and out over its last 0.22 s (it ends mid follow-through, so the way back to the stance has to be soft)
    const ease = (x: number) => { const k = clamp(x, 0, 1); return k * k * (3 - 2 * k); };
    const wantFull = one && !oneUp && one.pose !== 'fall' && one.pose !== 'defeated' ? 0.985 * ease(one.t / 0.1) * (one.hold ? 1 : ease((one.dur - one.t) / 0.22)) : 0;
    const wantUpper = gun && wantFull < 0.5 ? 0.97 : 0;
    const lr = dt / FADE_LAYER;
    this.layer.full = one && !oneUp ? wantFull : this.layer.full + clamp(wantFull - this.layer.full, -lr, lr); this.layer.upper += clamp(wantUpper - this.layer.upper, -lr, lr);
    this.upperShot += clamp((oneUp ? 1 : 0) - this.upperShot, -dt / 0.06, dt / 0.06);
    const asW = (f: number) => (f <= 0.001 ? 0 : f / (1 - Math.min(0.995, f)));
    const eff = new Map<string, number>();
    for (const id of BASE_IDS) eff.set(id, sum > 1e-3 ? (rig.weight.get(id) ?? 0) / sum : id === 'idle' ? 1 : 0);
    const W_up = asW(this.layer.upper);
    eff.set('rifleAimUp', W_up * (1 - this.upperShot)); eff.set('rifleFireUp', W_up * this.upperShot);
    // the one-shot clip: its time is set by hand (warped to the game's impact phase), so the action itself does not advance
    for (const [id, a] of rig.actions) {
      const isOne = !!one && !oneUp && id === one.clip, w = isOne ? asW(this.layer.full) : (eff.get(id) ?? 0);
      const on = w > 0.0005 || (isOne && this.layer.full > 0.001);
      a.enabled = on; a.setEffectiveWeight(on ? w : 0);
      if (isOne) { a.paused = false; a.setEffectiveTimeScale(0); a.time = this.shotTime(one!); }
      else if (id === 'rifleFireUp') { a.setEffectiveTimeScale(0); a.time = oneUp && one ? this.shotTime(one) : 0; }
      else if (id === 'rifleAimUp') a.setEffectiveTimeScale(1);
      else if (!BASE_IDS.includes(id as AxeClipId)) { if (!on) a.time = 0; a.setEffectiveTimeScale(0); }
    }
    // the draw / sheathe over the shoulder runs over the base layer as a full-body clip of its own
    this.stepDrawing(rig, dt);
    // ── body placement: the water and fallen poses tilt and sink the whole model ──
    const lift = this.pose === 'tread' || this.pose === 'swim' ? 0.05 * Math.sin(this.clock * 2.4) : 0;
    const fallen = this.shot?.pose === 'fall' || this.shot?.pose === 'defeated' ? standIn(this.shot.pose, this.height) : so;
    rig.scene.rotation.x = fallen.pitch; rig.scene.position.set(0, fallen.y + lift, fallen.z);
    // ── move, then seat things that follow the hands ──
    rig.mixer.update(dt);
    this.seatAxeNow();
    rig.scene.updateMatrixWorld(true);
    this.placeGun(rig, gun);
  }

  /** Clip time of a one-shot at its current moment. */
  private shotTime(s: OneShot): number {
    const c = s.cut; if (!c) return 0;
    if (s.mode === 'real') return Math.min(c.t1, c.t0 + s.t);
    const u = clamp(s.t / s.dur, 0, 1), iu = clamp(s.impactU, 0.02, 0.95);
    return u < iu ? c.t0 + (c.hit - c.t0) * (u / iu) : c.hit + (c.t1 - c.hit) * ((u - iu) / (1 - iu));
  }

  private stepDrawing(rig: RigState, dt: number): void {
    const d = this.drawing;
    if (!d) return;
    d.t += dt;
    const a = rig.actions.get(d.kind);
    if (!a) { this.drawing = null; return; }
    const info = AXE_CLIPS[d.kind], k = info.duration / d.dur, clipT = d.t * k;
    const f = clipT < 0.12 ? clipT / 0.12 : clipT > info.duration - 0.2 ? clamp((info.duration - clipT) / 0.2, 0, 1) : 1;
    // the rest of the layers give way while the clip plays
    const w = f * 0.985 / (1 - f * 0.985 + 1e-6);
    a.enabled = true; a.setEffectiveWeight(w); a.setEffectiveTimeScale(0); a.time = Math.min(info.duration, clipT);
    if (clipT >= info.duration) { a.enabled = false; a.setEffectiveWeight(0); this.drawing = null; }
  }

  /** The rifle or pistol rides in both hands: its barrel runs from the right hand toward the left, sights up. */
  private placeGun(rig: RigState, show: boolean): void {
    const id: PropId = this.carry === 'pistol' ? 'pistol' : 'rifle';
    for (const [k, m] of this.gun) m.visible = show && k === id;
    if (!show) return;
    let m = this.gun.get(id);
    if (!m) { m = new THREE.Mesh(propGeometry(id, this.quality), this.own ? ownCharacterMaterial() : characterMaterial()); m.frustumCulled = false; m.userData.skipAutoShadow = true; m.castShadow = true; this.gun.set(id, m); this.root.add(m); this.restyle(); }
    m.visible = true;
    this.root.updateWorldMatrix(true, false);
    rig.hand.getWorldPosition(_v); rig.leftHand.getWorldPosition(_w);
    _z.copy(_w).sub(_v);
    if (_z.lengthSq() < 1e-4) return;
    _z.normalize(); _y.set(0, 1, 0).addScaledVector(_z, -_z.y).normalize();   // sights up, square to the barrel
    _x.crossVectors(_y, _z).normalize();
    _m.makeBasis(_x, _y, _z);
    // a root-local pose: the world one is turned back through the figure's own transform
    const inv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const world = new THREE.Matrix4().makeBasis(_x, _y, _z).setPosition(_v.addScaledVector(_z, id === 'rifle' ? -0.2 : -0.04).addScaledVector(_y, id === 'rifle' ? -0.02 : 0.0));
    const local = inv.multiply(world);
    local.decompose(m.position, m.quaternion, _w.set(1, 1, 1));
    m.scale.set(1, 1, 1);
  }

  /** Gold rim for the local player's own figure, and opacity while fading: the model's materials are shared, so a styled figure gets its own. */
  private restyle(): void {
    const rig = this.rig; if (!rig) return;
    const styled = this.own || this.fade < 1;
    rig.scene.visible = this.fade > 0.01;
    for (const m of this.gun.values()) { m.visible = !!m.visible && this.fade > 0.01; m.material = this.own ? ownCharacterMaterial() : characterMaterial(); }
    for (const [mesh, orig] of this.shared) {
      if (!styled) { mesh.material = orig; continue; }
      const one = (m: THREE.Material): THREE.Material => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        let c = this.mine.get(m) as THREE.MeshStandardMaterial | undefined;
        if (!c) { c = m.clone(); this.mine.set(m, c); }
        c.transparent = this.fade < 1 || m.alphaTest > 0 || m.transparent; c.opacity = this.fade; c.depthWrite = this.fade > 0.5;
        c.emissive.set(this.own ? '#20160a' : '#000000'); c.emissiveIntensity = 1;
        return c;
      };
      mesh.material = Array.isArray(orig) ? orig.map(one) : one(orig);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.rig?.mixer.stopAllAction();
    this.rig?.mixer.uncacheRoot(this.rig.scene);
    for (const m of this.mine.values()) m.dispose();
    this.mine.clear(); this.shared.clear(); this.gun.clear();
    this.inner.dispose();
    this.root.removeFromParent();
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
