// Procedural poses (K2). Each pose writes a PoseState: hips placement, spine/chest/head angles, and for every limb
// either FK angles or an IK target (wrist / ankle, in character-root space) with a pole hint for the elbow / knee.
// Conventions: root space = feet at y = 0 on deck, facing +Z, character's left = +X.
//   tread / swim / defeated — root y = 0 is the water surface (the figure hangs / floats in it).
//   climb        — the figure faces the hull, whose face is ~0.3 m ahead (+Z); feet at y = 0.
//   walk / run   — in place; the caller moves the root at WALK_SPEED / RUN_SPEED (layout.ts) so planted feet don't skate.
// Positive x-rotation of spine/head = lean / look forward-down; negative x-rotation of an upper arm = raise forward.
//
// Every clip is EXACTLY periodic in T with period POSE_LOOP[pose] (every oscillation is a whole number of cycles per
// loop), so exported GLB loops are seamless. Irregular-looking motion comes from co-prime cycle counts within a loop.
import * as THREE from 'three';
import { IMPACT_U, type CharacterRole } from '@ahoy/shared';
import type { Pose } from './index';
import { LEN, Y, type BuildDims } from './rig';
import type { PropId } from './props';
import { gaitPoseOut, runWeight, solveGait, type GaitDims } from './gait-retarget';
import { RUN_ENTER, RUN_EXIT } from './locomotion';
import { CLIPS, type ClipId } from './clip-data';
import { applyClip, oneShotTime } from './clip-pose';

export interface ArmSpec { ik: boolean; target: THREE.Vector3; pole: THREE.Vector3; upper: THREE.Euler; elbow: number; hand: THREE.Euler }
export interface LegSpec { ik: boolean; target: THREE.Vector3; pole: THREE.Vector3; thigh: THREE.Euler; knee: number; /** Foot pitch vs flat (+ = toes down); null = follow shin. */ pitch: number | null }

const arm = (): ArmSpec => ({ ik: false, target: new THREE.Vector3(), pole: new THREE.Vector3(), upper: new THREE.Euler(), elbow: 0, hand: new THREE.Euler() });
const leg = (): LegSpec => ({ ik: true, target: new THREE.Vector3(), pole: new THREE.Vector3(0, 0, 1), thigh: new THREE.Euler(), knee: 0, pitch: 0 });

export class PoseState {
  hipsPos = new THREE.Vector3();
  hips = new THREE.Euler();
  spine = new THREE.Euler();
  chest = new THREE.Euler();
  head = new THREE.Euler();
  armL = arm(); armR = arm();
  legL = leg(); legR = leg();
  /** [limb, side] pairs (side +1 = character's left, +X), preallocated so per-frame loops don't allocate. */
  readonly arms: readonly (readonly [ArmSpec, 1 | -1])[] = [[this.armL, 1], [this.armR, -1]];
  readonly legs: readonly (readonly [LegSpec, 1 | -1])[] = [[this.legL, 1], [this.legR, -1]];
  /** Prop in the right hand (placed at its grip, oriented by propDir/propUp in root space). */
  propR: PropId | null = null;
  propDir = new THREE.Vector3(0, 0, 1);
  propUp = new THREE.Vector3(0, 1, 0);
  /** Prop in the left hand (ledger, off-hand blade). */
  propL: PropId | null = null;
  propLDir = new THREE.Vector3(0, 0, 1);
  propLUp = new THREE.Vector3(0, 1, 0);
  /** The left hand also grips the right-hand prop's shaft (rammer, rod, levelled harpoon): figure.ts slides the left
   *  wrist so its grip lands on the shaft line and turns the hand along it. */
  twoHand = false;
  /** Fishing line: 0 = hidden, else its end point in root space. */
  line = 0;
  lineEnd = new THREE.Vector3();
}

export interface PoseCtx {
  d: BuildDims; T: number; variant: number; role: CharacterRole;
  /** Reference-cast character id (docs/character-references), when the figure is one: drives signature stances & gear. */
  ref?: string;
  /** This figure's animation rate (T advances `rate`× wall time). Gaits shorten their stride by it so planted feet
   *  match a root moving at the nominal WALK_SPEED / RUN_SPEED. Default 1. */
  rate?: number;
  /** Distance-driven gait (locomotion.ts): cycle phase (0..1, left foot strikes at 0), ground distance per cycle and
   *  speed. When set, walk / run use it instead of the clock, so planted feet match a root moving at `speed`. */
  gait?: { phase: number; stride: number; speed: number; walkOnly?: boolean };
  /** Weapon held by the combat poses (default cutlass). */
  weapon?: PropId;
  /** A player's figure: the reference idle stances that hold weapons (twin cutlasses, daggers, harpoon, saber) are skipped,
   *  so a standing player never has a blade in hand. Weapons appear only through the draw / combat poses. */
  unarmedIdle?: boolean;
  /** Players: idle, swimming, treading, sword slashes and the pistol shot play the motion-captured clips (clip-data.ts). */
  mocap?: boolean;
  /** Sword slashes and the pistol shot play the captured clips (set for every player, and for enemy humanoids, who keep their own idle and walk). */
  mocapCombat?: boolean;
  /** Counts the sword swings played, so consecutive slashes alternate the outward and the inward cut. */
  combo?: number;
  /** Length (s) of the one-shot being played: a captured clip that should run at its own speed (the rifle shot) reads real seconds from it. */
  shotSec?: number;
  /** Seconds this player has stood still in the idle pose: the calm stand turns into the fidget after IDLE_CALM_SEC. */
  idleFor?: number;
}

// ───────── helpers ─────────
const ss = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };
const win = (u: number, a: number, b: number) => ss((u - a) / (b - a));
/** 0 → 1 over [a, a+r], 1 → 0 over [b-r, b]. */
const bump = (u: number, a: number, b: number, r: number) => win(u, a, a + r) * (1 - win(u, b - r, b));
const frac = (x: number) => x - Math.floor(x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = Math.PI * 2;

/**
 * Looping monotone cubic through keyframes [u, ...values] (u ascending in [0, 1)). Unlike `keys`, motion flows through
 * a key unless it is a hold (equal neighbour) or a turning point, where the slope is zero, so it never overshoots.
 */
function spline(u: number, k: readonly (readonly number[])[], out: number[]): number[] {
  const n = k.length;
  let i = n - 1;
  for (let j = 0; j < n; j++) if (k[j][0] <= u) i = j;
  const i0 = (i - 1 + n) % n, i2 = (i + 1) % n, i3 = (i + 2) % n;
  const t1 = k[i][0];
  const t0 = k[i0][0] - (i0 >= i ? 1 : 0);
  const t2 = k[i2][0] + (i2 <= i ? 1 : 0);
  const t3 = k[i3][0] + (i3 <= i ? 1 : 0);
  const uu = u < t1 ? u + 1 : u;
  const h = Math.max(1e-4, t2 - t1), s = (uu - t1) / h;
  const s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  for (let v = 1; v < k[i].length; v++) {
    const p0 = k[i0][v], p1 = k[i][v], p2 = k[i2][v], p3 = k[i3][v];
    out[v - 1] = h00 * p1 + h10 * h * slope(p0, p1, p2, t1 - t0, h) + h01 * p2 + h11 * h * slope(p1, p2, p3, h, t3 - t2);
  }
  return out;
}
function slope(a: number, b: number, c: number, hab: number, hbc: number): number {
  const d1 = (b - a) / Math.max(1e-4, hab), d2 = (c - b) / Math.max(1e-4, hbc);
  if (d1 * d2 <= 0) return 0;
  const m = (d1 + d2) / 2, lim = 3 * Math.min(Math.abs(d1), Math.abs(d2));
  return Math.max(-lim, Math.min(lim, m));
}
const KV: number[] = new Array(16).fill(0);

function stand(P: PoseState, d: BuildDims): void {
  P.hipsPos.set(0, Y.hips - 0.01, 0);
  P.hips.set(0, 0, 0); P.spine.set(0, 0, 0); P.chest.set(0, 0, 0); P.head.set(0, 0, 0);
  for (const [a, s] of P.arms) {
    a.ik = false; a.upper.set(0.04, 0, s * 0.1); a.elbow = -0.18; a.hand.set(0, 0, 0);
    a.pole.set(s * 0.6, -0.6, -0.6);
  }
  for (const [l, s] of P.legs) {
    l.ik = true; l.target.set(s * (d.hw + 0.015), Y.ankle, 0); l.pole.set(s * 0.15, 0, 1); l.pitch = 0;
  }
  P.propR = null; P.propL = null; P.line = 0; P.twoHand = false;
}

function handsOnHips(P: PoseState, d: BuildDims): void {
  for (const [a, s] of P.arms) {
    a.ik = true; a.target.set(s * (d.ww + 0.11), Y.hips + 0.1, 0.0); a.pole.set(s, -0.15, -0.45); a.hand.set(0, 0, s * 0.35);
  }
}

/** Point a prop: dir from pitch angle in the sagittal plane (0 = forward +Z, π/2 = up), up perpendicular. */
function pitchDir(P: PoseState, a: number, x = 0): void {
  P.propDir.set(x, Math.sin(a), Math.cos(a)).normalize();
  P.propUp.set(0, Math.cos(a), -Math.sin(a));
}
/** Blade direction from yaw (0 = +Z, + toward +X) and pitch (+ up); up = the blade's back edge, perpendicular. */
function aimDir(dir: THREE.Vector3, up: THREE.Vector3, yaw: number, pitch: number): void {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  dir.set(sy * cp, sp, cy * cp);
  up.set(-sy * sp, cp, -cy * sp);
}

/** Reference ids that carry twin blades / a harpoon (board, attack, cheer). */
interface Weapon { readonly main: PropId; readonly twin: boolean; readonly harpoon: boolean }
const W_TWIN_CUTLASS: Weapon = { main: 'cutlass', twin: true, harpoon: false };
const W_TWIN_DAGGER: Weapon = { main: 'dagger', twin: true, harpoon: false };
const W_HARPOON: Weapon = { main: 'harpoon', twin: false, harpoon: true };
const W_CUTLASS: Weapon = { main: 'cutlass', twin: false, harpoon: false };
function weaponOf(ref: string | undefined): Weapon {
  if (ref === 'tide-reaver-boarder' || ref === 'smuggler-runner') return W_TWIN_CUTLASS;
  if (ref === 'stormcaller-saboteur') return W_TWIN_DAGGER;
  if (ref === 'saltborn-marauder') return W_HARPOON;
  return W_CUTLASS;
}

// ───────── poses ─────────

/** Loop length (T units) of every clip. All periodic terms of a pose complete whole cycles in it. */
export const POSE_LOOP: Record<Pose, number> = {
  idle: 12, helm: 12, cannons: 6.5, repair: 4, bail: 3.3, fishing: 11, trade: 12, wave: 4,
  tread: 12, swim: CLIPS.swim.duration, climb: 2.4, board: 12, work: 5, walk: 1.1,
  run: 0.68, attack: 3, hurt: 2.4, defeated: 6, cheer: 3, haul: 2.4,
  // Combat clips: 1 T unit = 1 s. A one-shot is driven with u = elapsed / duration, so these only set the loop used by
  // guard/aim holds; every clip starts and ends in the fight stance.
  guard: 3, parry: 1, slash: 1, stab: 1, lunge: 1, aim: 3, shoot: 1, reload: 1, stagger: 1, fall: 1,
  // One-shots driven with u = elapsed / duration: drawing and putting away a weapon, and the hop.
  draw: 1, sheathe: 1, jump: 1,
};
/** Frame (0..1) a held one-shot freezes at. */
export const HOLD_U: Partial<Record<Pose, number>> = { fall: 0.55 };

/** Calm breathing (4 s cycle in the 12 s idle loop): quicker inhale, slower exhale. Range ≈ −1..1. */
const breath = (w: number) => Math.sin(3 * w + 0.45 * Math.sin(3 * w));

// ───────── the player's standing idle: calm first, then (after standing a while) the fidget ─────────

/** Seconds a still player stands calmly (Standing Idle) before the fidget (Standing Idle 03: the hands and shoulders move) kicks in. */
export const IDLE_CALM_SEC = 14;
/** Cross-fade (s) between the calm stand and the fidget. */
export const IDLE_FADE_SEC = 0.9;
/** How the idle splits a stand of `t` seconds: which clip, where in it, and how much of the fidget is mixed in. */
export function idlePlan(t: number): { calmT: number; fidgetT: number; fidget: number } {
  const calm = CLIPS.idleCalm.duration, fid = CLIPS.idle.duration, cycle = IDLE_CALM_SEC + fid;
  const x = ((t % cycle) + cycle) % cycle;
  const calmT = t % calm;
  if (x < IDLE_CALM_SEC - IDLE_FADE_SEC) return { calmT, fidgetT: 0, fidget: 0 };
  if (x < IDLE_CALM_SEC) return { calmT, fidgetT: 0, fidget: ss((x - (IDLE_CALM_SEC - IDLE_FADE_SEC)) / IDLE_FADE_SEC) };
  const f = x - IDLE_CALM_SEC;
  if (f < fid - IDLE_FADE_SEC) return { calmT, fidgetT: f, fidget: 1 };
  return { calmT, fidgetT: f, fidget: 1 - ss((f - (fid - IDLE_FADE_SEC)) / IDLE_FADE_SEC) };
}
const _fid = new PoseState();
const mixV = (a: THREE.Vector3, b: THREE.Vector3, k: number) => a.lerp(b, k);
const mixE = (a: THREE.Euler, b: THREE.Euler, k: number) => a.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
/** `P` moved `k` of the way toward `Q`, for two poses that both come from clips (every limb is IK there). */
function mixClipPoses(P: PoseState, Q: PoseState, k: number): void {
  mixV(P.hipsPos, Q.hipsPos, k); mixE(P.hips, Q.hips, k); mixE(P.spine, Q.spine, k); mixE(P.chest, Q.chest, k); mixE(P.head, Q.head, k);
  for (let i = 0; i < 2; i++) {
    const a = P.arms[i]![0], b = Q.arms[i]![0], l = P.legs[i]![0], m = Q.legs[i]![0];
    mixV(a.target, b.target, k); mixV(a.pole, b.pole, k);
    mixV(l.target, m.target, k); mixV(l.pole, m.pole, k);
    if (l.pitch !== null && m.pitch !== null) l.pitch += (m.pitch - l.pitch) * k;
  }
}
function idleClip(P: PoseState, d: BuildDims, stoodFor: number): void {
  const plan = idlePlan(stoodFor);
  applyClip(P, d, 'idleCalm', plan.calmT);
  if (plan.fidget > 0) { applyClip(_fid, d, 'idle', plan.fidgetT); mixClipPoses(P, _fid, plan.fidget); }
}

// ───────── drawing and putting away a weapon (captured: Sheathing Sword, Drawing Gun) ─────────

/** Which captured motion a carried weapon uses: swords ride on the left hip, guns on the right; a dagger has none. */
export type DrawKind = 'sword' | 'gun';
export const drawKindOf = (weapon: string | undefined): DrawKind | null => (!weapon || weapon === 'dagger' ? null : weapon === 'pistol' || weapon === 'rifle' ? 'gun' : 'sword');
/** Seconds of the Drawing Gun clip that are played (the draw and the raise to ready); the rest of it is the aim. */
const GUN_WINDOW = 1.35;
/** Clip, clip time (s) and share of the weapon that is in the hand (0 = sheath, 1 = hand) at one-shot phase u. */
export function drawFrame(kind: DrawKind, pose: 'draw' | 'sheathe', u: number): { clip: ClipId; t: number; inHand: number } {
  const x = Math.max(0, Math.min(1, u));
  if (kind === 'sword') {
    const c = CLIPS.sheatheSword;
    return pose === 'sheathe'
      ? { clip: 'sheatheSword', t: x * c.duration, inHand: 1 - ss((x - 0.62) / 0.2) }
      : { clip: 'sheatheSword', t: (1 - x) * c.duration, inHand: ss((x - 0.22) / 0.24) };
  }
  return pose === 'sheathe'
    ? { clip: 'holsterGun', t: (1 - x) * GUN_WINDOW, inHand: 1 - ss((x - 0.7) / 0.2) }
    : { clip: 'holsterGun', t: x * GUN_WINDOW, inHand: ss((x - 0.15) / 0.2) };
}
function drawPose(P: PoseState, c: PoseCtx, pose: 'draw' | 'sheathe'): void {
  const kind = drawKindOf(c.weapon);
  if (!c.mocap || !kind) { idle(P, { ...c, T: 0 }); return; }
  stand(P, c.d);
  const f = drawFrame(kind, pose, frac(c.T / POSE_LOOP[pose]));
  applyClip(P, c.d, f.clip, f.t, { prop: true });
  weaponProp(P, c, 'cutlass');
}
const draw = (P: PoseState, c: PoseCtx) => drawPose(P, c, 'draw');
const sheathe = (P: PoseState, c: PoseCtx) => drawPose(P, c, 'sheathe');

// ───────── the jump ─────────

/** Where the one-shot's air time sits (share of the clip): crouch and push-off before, landing after. */
export const JUMP_AIR = { from: 0.24, to: 0.76 } as const;
/** Height gained (0..1 of the apex) at one-shot phase u. */
export const jumpArc = (u: number): number => { const s = (u - JUMP_AIR.from) / (JUMP_AIR.to - JUMP_AIR.from); return s <= 0 || s >= 1 ? 0 : 4 * s * (1 - s); };
function jump(P: PoseState, c: PoseCtx): void {
  const { d } = c; stand(P, d);
  const u = frac(c.T / POSE_LOOP.jump);
  if (c.mocap) { applyClip(P, d, 'jump', u * CLIPS.jump.duration, { grounded: true }); return; }   // Jump.fbx; the root is lifted by figure.jumpLift
  const wind = ss(u / 0.2) * (1 - ss((u - 0.2) / 0.05));                  // sink into the legs before the push
  const land = ss((u - 0.72) / 0.06) * (1 - ss((u - 0.8) / 0.2));         // take the landing in the knees
  const crouch = Math.max(wind, 0.9 * land);
  const air = ss((u - 0.2) / 0.06) * (1 - ss((u - 0.7) / 0.08));         // 1 while off the ground
  const tuck = air * Math.sin(Math.PI * Math.max(0, Math.min(1, (u - JUMP_AIR.from) / (JUMP_AIR.to - JUMP_AIR.from))));
  P.hipsPos.set(0, Y.hips - 0.01 - 0.2 * crouch, 0.04 * crouch);
  P.spine.x = 0.28 * crouch - 0.08 * air; P.chest.x = 0.1 * crouch; P.head.x = -0.14 * crouch;
  for (const [l, s] of P.legs) {
    l.target.set(s * (d.hw + 0.015 + 0.02 * air), Y.ankle + 0.16 * tuck * (s > 0 ? 1 : 0.7), (s > 0 ? 0.1 : -0.1) * tuck);
    l.pole.set(s * 0.15, 0, 1);
  }
  // Arms swing back for the push, fly up as the feet leave, spread for balance in the air, then come forward on landing.
  const back = 0.9 * wind, up = -1.7 * ss((u - 0.18) / 0.1) * (1 - ss((u - 0.5) / 0.22)), fwd = -0.7 * land;
  for (const [a, s] of P.arms) {
    a.ik = false;
    a.upper.set(0.04 + back + up + fwd, 0, s * (0.1 + 0.55 * air * (1 - 0.4 * wind)));
    a.elbow = -0.18 - 0.5 * air - 0.4 * crouch; a.hand.set(0, 0, 0);
  }
}

function idle(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  if (c.mocap) { idleClip(P, d, c.idleFor ?? 0); return; }
  const w = (TAU * T) / POSE_LOOP.idle, u = frac(T / POSE_LOOP.idle);
  const b = breath(w);
  // Weight shift: sits on one leg for a while, then the other (tanh plateaus, uneven by the 3rd harmonic).
  const x = Math.sin(w + 0.3) + 0.3 * Math.sin(3 * w + 0.8);
  const ws = Math.tanh(2.4 * x) / Math.tanh(2.4);
  P.hipsPos.set(0.032 * ws, Y.hips - 0.022 - 0.012 * Math.abs(ws) + 0.003 * b, 0.004 * Math.sin(2 * w));
  P.hips.set(0.01, -0.04 * ws, 0.045 * ws);
  P.spine.set(0.012 * b, 0.02 * ws, -0.055 * ws);
  P.chest.set(-0.028 * b, 0.01 * Math.sin(5 * w + 1), -0.012 * ws);
  // Look-arounds: over the left shoulder, a glance down-right, up at the rigging; small saccades in between.
  const lookY = 0.55 * bump(u, 0.08, 0.26, 0.035) - 0.42 * bump(u, 0.46, 0.58, 0.03) + 0.18 * bump(u, 0.72, 0.88, 0.04);
  const lookX = -0.04 * bump(u, 0.08, 0.26, 0.035) + 0.12 * bump(u, 0.46, 0.58, 0.03) - 0.2 * bump(u, 0.72, 0.88, 0.04);
  P.chest.y += 0.22 * lookY; P.spine.y += 0.1 * lookY;
  P.head.set(
    0.03 + lookX + 0.012 * Math.sin(7 * w + 2) - 0.012 * b,
    0.68 * lookY + 0.03 * Math.sin(5 * w + 0.5) + 0.02 * Math.sin(11 * w + 1),
    -0.8 * (P.hips.z + P.spine.z + P.chest.z) + 0.02 * Math.sin(2 * w + 1),
  );
  // Feet planted; the unweighted knee relaxes (its hip drops), pole slightly inward.
  P.legL.target.set(d.hw + 0.03, Y.ankle, 0.04); P.legL.pole.set(0.15 - 0.1 * Math.max(0, -ws), 0, 1);
  P.legR.target.set(-d.hw - 0.03, Y.ankle, -0.03); P.legR.pole.set(-0.15 + 0.1 * Math.max(0, ws), 0, 1);
  if (c.ref && !c.unarmedIdle && referenceIdle(P, c, w, b)) return;
  const v = c.role === 'captain' ? 1 + (c.variant % 2) : c.variant % 3;
  if (v === 1) handsOnHips(P, d);
  else if (v === 2) {
    for (const [a, s] of P.arms) {
      a.ik = true; a.target.set(s * 0.07, Y.hips + 0.12 + 0.006 * b, -(d.wd + 0.11)); a.pole.set(s, -0.4, -0.25);
    }
  } else settledArms(P, w, b, ws);
}

/** Relaxed hanging arms that breathe and swing a touch with the weight shift. */
function settledArms(P: PoseState, w: number, b: number, ws: number): void {
  for (const [a, s] of P.arms) {
    a.ik = false;
    a.upper.set(0.06 + 0.02 * Math.sin(2 * w + (s > 0 ? 0 : 1.3)) + 0.01 * b, 0, s * (0.12 + 0.012 * b) + 0.02 * ws);
    a.elbow = -0.22 - 0.05 * Math.sin(w + (s > 0 ? 0.4 : 2)) - 0.015 * b;
    a.hand.set(0.12, s * 0.15, s * 0.05);
  }
}

/** Hold a blade / weapon low and ready in one hand (side +1 = left). `b` = breath (−1..1). */
function holdLow(P: PoseState, side: 1 | -1, id: PropId, spread: number, b: number): void {
  const a = side > 0 ? P.armL : P.armR;
  a.ik = false; a.upper.set(-0.12 + 0.02 * b, 0, side * spread); a.elbow = -0.55; a.hand.set(0, 0, 0);
  if (side > 0) { P.propL = id; P.propLDir.set(0.3, -0.45, 0.84).normalize(); P.propLUp.set(0, 0.88, 0.47); }
  else { P.propR = id; P.propDir.set(-0.3, -0.45, 0.84).normalize(); P.propUp.set(0, 0.88, 0.47); }
}

/**
 * Signature idle stances from the reference sheets (docs/character-references/*.png). Returns false when the reference
 * has no special stance (falls back to the generic idle variants). `w` = idle loop phase, `b` = breath.
 */
function referenceIdle(P: PoseState, c: PoseCtx, w: number, b: number): boolean {
  const { d } = c;
  switch (c.ref) {
    case 'player-captain': // hand on hip, saber held point-down
      P.armL.ik = true; P.armL.target.set(d.ww + 0.11, Y.hips + 0.1 + 0.004 * b, 0); P.armL.pole.set(1, -0.15, -0.45); P.armL.hand.set(0, 0, 0.35);
      P.armR.upper.set(-0.05 + 0.02 * b, 0, -0.16); P.armR.elbow = -0.3;
      P.propR = 'cutlass'; P.propDir.set(-0.05, -0.88, 0.47).normalize(); P.propUp.set(0, 0.47, 0.88);
      return true;
    case 'tide-reaver-boarder': // twin cutlasses, wide stance
      P.legL.target.x += 0.06; P.legR.target.x -= 0.06; P.hipsPos.y -= 0.03;
      holdLow(P, 1, 'cutlass', 0.3, b); holdLow(P, -1, 'cutlass', 0.3, b);
      return true;
    case 'stormcaller-saboteur': // twin daggers, low and coiled
      P.hipsPos.y -= 0.06; P.spine.x = 0.12; P.head.x -= 0.1;
      holdLow(P, 1, 'dagger', 0.22, b); holdLow(P, -1, 'dagger', 0.22, b);
      return true;
    case 'saltborn-marauder': // leaning on the harpoon
      P.armR.ik = true; P.armR.target.set(-d.sh - 0.08, 1.12 + 0.01 * b, 0.14); P.armR.pole.set(-1, -0.7, -0.3);
      P.propR = 'harpoon'; P.propDir.set(-0.02, 1, 0.05).normalize(); P.propUp.set(0, 0, 1);
      P.spine.z = -0.04; P.head.x += 0.06;
      settledArms(P, w, b, 0); P.armR.ik = true;
      return true;
    case 'shipwright-repair-master': { // arms crossed over the apron
      const z = d.td + 0.13;
      P.armL.ik = true; P.armL.target.set(-0.12, Y.chest - 0.02 + 0.008 * b, z); P.armL.pole.set(1, -0.7, 0.1); P.armL.hand.set(0, 0, -0.9);
      P.armR.ik = true; P.armR.target.set(0.12, Y.chest + 0.03 + 0.008 * b, z + 0.04); P.armR.pole.set(-1, -0.7, 0.1); P.armR.hand.set(0, 0, 0.9);
      return true;
    }
    case 'merchant-captain': { // the friendly open-handed welcome
      const g = Math.sin(w) * 0.7 + 0.3 * Math.sin(3 * w + 1);
      P.armL.ik = true; P.armL.target.set(d.ww + 0.11, Y.hips + 0.1 + 0.004 * b, 0.02); P.armL.pole.set(1, -0.15, -0.45); P.armL.hand.set(0, 0, 0.35);
      P.armR.ik = true; P.armR.target.set(-0.48 - 0.04 * g, 1.28 + 0.05 * g, 0.28); P.armR.pole.set(-1, -0.8, -0.3); P.armR.hand.set(-0.5, 0, -0.6);
      P.head.x -= 0.08;
      return true;
    }
    case 'harbor-quartermaster': // checking the manifest on her clipboard
      P.armL.ik = true; P.armL.target.set(0.1, 1.14 + 0.004 * b, 0.3); P.armL.pole.set(1, -0.8, -0.2);
      P.armR.ik = true; P.armR.target.set(-0.04 + 0.04 * Math.sin(4 * w), 1.2 + 0.01 * Math.sin(8 * w), 0.33); P.armR.pole.set(-1, -0.8, -0.2);
      P.propL = 'ledger'; P.propLDir.set(0, 0.5, 0.8).normalize(); P.propLUp.set(0, 0.8, -0.5).normalize();
      // Reads the page: head stays down except for the look-arounds.
      P.head.x += 0.18; P.head.y *= 0.5;
      return true;
    case 'fisher-deckhand': // hand on the rope coil over her shoulder
      P.armL.ik = true; P.armL.target.set(0.2, 1.5 + 0.008 * b, 0.1); P.armL.pole.set(1, -0.6, 0.2); P.armL.hand.set(-0.4, 0, 0);
      settledArms(P, w, b, 0); P.armL.ik = true;
      return true;
    case 'tavern-guide': // tankard raised, other hand open
      P.armR.ik = true; P.armR.target.set(-0.16, 1.24 + 0.02 * b, 0.3); P.armR.pole.set(-1, -0.8, -0.2);
      P.propR = 'tankard'; P.propDir.set(0, 0, 1); P.propUp.set(0, 1, 0);
      P.armL.ik = true; P.armL.target.set(0.44, 1.2 + 0.03 * Math.sin(2 * w), 0.26); P.armL.pole.set(1, -0.8, -0.3); P.armL.hand.set(-0.5, 0, 0.6);
      return true;
  }
  return false;
}

/** Helm grip: wheel centre & radius in character space (the figure stands behind it, facing +Z). */
export const HELM_WHEEL = { center: new THREE.Vector3(0, 1.25, 0.6), radius: 0.44 };

function helm(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const w = (TAU * T) / POSE_LOOP.helm, u = frac(T / POSE_LOOP.helm);
  // Long slow corrections plus a quicker counter-steer; the body leans into the turn and settles on the outside leg.
  const turn = 0.42 * Math.sin(w) + 0.12 * Math.sin(3 * w + 0.6) + 0.04 * Math.sin(7 * w + 2);
  const lean = 0.42 * Math.cos(w) + 0.36 * Math.cos(3 * w + 0.6); // turn rate: the body leads the wheel
  P.legL.target.set(d.hw + 0.1, Y.ankle, 0.08);
  P.legR.target.set(-d.hw - 0.1, Y.ankle, -0.06);
  P.hipsPos.set(-0.03 * turn - 0.012 * lean, Y.hips - 0.03 + 0.003 * breath(w), 0);
  P.hips.set(0, 0.04 * turn, 0.02 * turn);
  P.spine.set(0.05, 0.12 * turn + 0.03 * lean, 0.03 * turn);
  P.chest.set(0.04 - 0.02 * breath(w), 0.06 * turn, 0);
  // Eyes on the horizon; a glance up at the sails, and one over the shoulder.
  const look = 0.4 * bump(u, 0.3, 0.42, 0.03) - 0.5 * bump(u, 0.66, 0.76, 0.03);
  const up = bump(u, 0.3, 0.42, 0.03);
  P.head.set(-0.06 - 0.3 * up, 0.12 * turn + look + 0.03 * Math.sin(5 * w), 0);
  const C = HELM_WHEEL.center, r = HELM_WHEEL.radius;
  for (const [a, s] of P.arms) {
    const phi = (s > 0 ? 0.62 : Math.PI - 0.62) + turn;
    a.ik = true;
    a.target.set(C.x + Math.cos(phi) * r, C.y + Math.sin(phi) * r, C.z - 0.07);
    a.pole.set(s * 0.9, -1, -0.2);
    a.hand.set(-0.3, 0, 0);
  }
}

// [u, hipsY, hipsZ, spineX, Lx, Ly, Lz, Rx, Ry, Rz, headX, headY]
const CANNON_KEYS = [
  [0.0, 0.66, 0.0, 0.8, 0.2, 0.6, 0.52, -0.2, 0.6, 0.52, 0.2, 0],         // shot cradled on both fists (BALL_LIFT)
  [0.11, 0.74, 0.0, 0.55, 0.19, 0.76, 0.6, -0.19, 0.76, 0.6, 0.0, 0],
  [0.2, 0.74, 0.04, 0.5, 0.19, 0.74, 0.7, -0.19, 0.74, 0.7, 0.0, 0],
  [0.28, 0.84, 0.0, 0.25, 0.14, 0.98, 0.4, -0.12, 0.92, 0.04, 0.0, 0],   // rammer: left hand ahead on the staff
  [0.62, 0.84, 0.0, 0.25, 0.14, 0.98, 0.4, -0.12, 0.92, 0.04, 0.0, 0],
  [0.7, 0.76, 0.02, 0.5, 0.22, 0.74, 0.5, -0.22, 0.74, 0.5, -0.15, 0],
  [0.78, 0.76, 0.02, 0.5, 0.22, 0.74, 0.5, -0.22, 0.74, 0.5, -0.15, 0],
  [0.82, 0.86, -0.1, -0.08, 0.26, 1.2, 0.26, -0.3, 0.95, -0.12, -0.05, 0.55],
  [0.9, 0.86, -0.08, 0.0, 0.2, 1.05, 0.2, -0.25, 0.9, -0.05, 0.0, 0.3],
] as const;

function cannons(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.cannons);
  const k = spline(u, CANNON_KEYS, KV);
  // Ramming: two strokes, each a slow push and a quicker draw back.
  let thrust = 0;
  if (u > 0.3 && u < 0.6) { const r = frac((u - 0.3) / 0.15); thrust = 0.18 * (r < 0.62 ? ss(r / 0.62) : 1 - ss((r - 0.62) / 0.38)); }
  // Recoil flinch when the gun fires (u ≈ 0.8): lean back and turn the head away.
  const flinch = bump(u, 0.79, 0.9, 0.025);
  P.hipsPos.set(0, k[0] + 0.01 * flinch, k[1] + thrust * 0.25 - 0.04 * flinch);
  P.hips.x = k[2] * 0.3; P.spine.x = k[2] * 0.7 - 0.08 * flinch;
  P.chest.x = thrust * 0.15;
  P.head.set(k[9] - k[2] * 0.5, k[10], 0);
  P.armL.ik = P.armR.ik = true;
  P.armL.target.set(k[3], k[4], k[5] + thrust); P.armL.pole.set(0.8, -1, -0.3);
  P.armR.target.set(k[6], k[7], k[8] + thrust); P.armR.pole.set(-0.8, -1, -0.3);
  P.legL.target.set(d.hw + 0.12, Y.ankle, 0.16);
  P.legR.target.set(-d.hw - 0.12, Y.ankle, -0.14);
  P.legL.pole.set(0.35, 0, 1); P.legR.pole.set(-0.35, 0, 1);
  if (u < 0.205) P.propR = 'ball';
  else if (u > 0.27 && u < 0.64) {
    P.propR = 'rammer'; P.twoHand = true;
    P.propDir.subVectors(P.armL.target, P.armR.target).normalize();
    P.propUp.set(0, 1, 0);
  }
}

/** Strike heights for the five hammer blows of one repair loop (not all the same). */
const REPAIR_LIFT = [1, 0.85, 1, 0.7, 0.95] as const;

function repair(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const L = POSE_LOOP.repair, w = (TAU * T) / L;
  const n = (T / L) * 5, s = frac(n), lift = REPAIR_LIFT[Math.floor(frac(T / L) * 5) % 5];
  // Raise (eased), brief anticipation at the top, a fast accelerating strike, a small rebound, then rest on the nail.
  const strikeU = 0.62;
  let up: number;
  if (s < 0.48) up = ss(s / 0.48);
  else if (s < strikeU) up = 1 + 0.06 * Math.sin(((s - 0.48) / (strikeU - 0.48)) * Math.PI);
  else if (s < 0.69) { const f = (s - strikeU) / 0.07; up = 1 - f * f; }
  else up = 0.08 * Math.sin(Math.min(1, (s - 0.69) / 0.16) * Math.PI);
  up *= lift;
  const impact = s > 0.68 ? Math.exp(-(s - 0.68) * 30) : 0;
  P.hipsPos.set(0, 0.57 - 0.008 * impact, 0.0);
  P.hips.x = 0.12; P.spine.x = 0.3 + 0.04 * up - 0.03 * impact; P.chest.x = 0.03 * up;
  P.spine.y = -0.06 * up;
  P.head.set(0.15 + 0.05 * impact - 0.03 * up, 0.04 * Math.sin(w), 0);
  // Kneel on the right knee: thigh near vertical so the knee rests on the deck (joint ≈ leg thickness above y = 0),
  // shin rising back to a raised ankle, toes tucked under with the toe tips on the deck.
  P.legL.target.set(d.hw + 0.04, Y.ankle, 0.34); P.legL.pole.set(0.2, 0.2, 1);
  P.legR.target.set(-d.hw - 0.02, 0.22, -0.33); P.legR.pole.set(-0.1, -0.6, 1); P.legR.pitch = 0.9;
  const hamA = 0.85 + up * 1.55;
  P.armR.ik = true;
  P.armR.target.set(-0.13 - up * 0.2, 0.72 + up * 0.55, 0.5 - up * 0.38);
  P.armR.pole.set(-1, -0.6, -0.2);
  P.armL.ik = true;
  P.armL.target.set(0.06, 0.78 + 0.02 * Math.sin(w) - 0.006 * impact, 0.56);
  P.armL.pole.set(1, -0.8, -0.3);
  P.armL.hand.set(-0.6, 0, 0);
  P.propR = 'hammer';
  pitchDir(P, hamA, 0.1);
}

// [u, hipsY, spineX, Rx, Ry, Rz, Lx, Ly, Lz, tilt]
const BAIL_KEYS = [
  [0.0, 0.7, 0.95, -0.12, 0.56, 0.48, 0.12, 0.4, 0.56, 0.9],
  [0.16, 0.7, 0.95, -0.12, 0.56, 0.48, 0.12, 0.4, 0.56, 0.0],
  [0.4, 0.92, 0.12, -0.14, 1.12, 0.32, 0.12, 0.92, 0.4, 0.0],
  [0.55, 0.95, -0.06, -0.08, 1.55, 0.5, 0.12, 1.32, 0.56, 2.1],
  [0.68, 0.95, -0.06, -0.08, 1.55, 0.5, 0.12, 1.32, 0.56, 2.1],
  [0.86, 0.8, 0.5, -0.12, 0.9, 0.5, 0.18, 0.9, 0.4, 1.2],
] as const;

function bail(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.bail), w = TAU * u;
  const k = spline(u, BAIL_KEYS, KV);
  // A heave of effort while the full bucket comes up (u 0.16..0.4): knees drive, chest lifts.
  const heave = bump(u, 0.16, 0.45, 0.1);
  P.hipsPos.set(0, k[0], -0.04 - 0.02 * heave);
  P.hips.x = k[1] * 0.3; P.spine.x = k[1] * 0.7; P.chest.x = -0.06 * heave;
  P.head.set(-k[1] * 0.45, 0.12 * Math.sin(w), 0);
  P.legL.target.set(d.hw + 0.12, Y.ankle, 0.14); P.legR.target.set(-d.hw - 0.12, Y.ankle, -0.1);
  P.legL.pole.set(0.35, 0, 1); P.legR.pole.set(-0.35, 0, 1);
  P.armR.ik = true; P.armR.target.set(k[2], k[3], k[4]); P.armR.pole.set(-1, -0.7, -0.3);
  P.armL.ik = true; P.armL.target.set(k[5], k[6], k[7]); P.armL.pole.set(1, -0.7, -0.3);
  const tilt = k[8];
  P.propR = 'bucket';
  P.propUp.set(0, Math.cos(tilt), Math.sin(tilt));
  P.propDir.set(0, -Math.sin(tilt), Math.cos(tilt));
}

function fishing(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const L = POSE_LOOP.fishing, u = frac(T / L), w = TAU * u;
  P.legL.target.set(d.hw + 0.05, Y.ankle, 0.12); P.legR.target.set(-d.hw - 0.05, Y.ankle, -0.08);
  let pitch: number, ry: number, rz: number, lineLen: number, effort = 0;
  if (u < 0.12) {
    // Cast: swing back over the shoulder (slow), a beat at the top, then whip forward (fast).
    const back = win(u, 0.0, 0.055), fwd = win(u, 0.068, 0.1);
    pitch = 0.55 + back * 1.35 - fwd * 1.55;
    ry = 1.05 + back * 0.3 - fwd * 0.2; rz = 0.3 - back * 0.15 + fwd * 0.1;
    lineLen = fwd;
    effort = back - fwd;
  } else if (u < 0.72) {
    // Waiting: the tip bobs with the swell; an occasional nibble twitches it.
    const bite = Math.max(0, Math.sin(2 * w + 0.4) * Math.sin(5 * w)) ** 6;
    pitch = 0.38 + 0.02 * Math.sin(3 * w) - 0.12 * bite;
    ry = 1.05; rz = 0.32;
    lineLen = 1;
  } else {
    const r = win(u, 0.72, 1.0);
    pitch = 0.38 + r * 0.55;
    ry = 1.05 + 0.05 * r; rz = 0.3;
    lineLen = 1 - r * 0.85;
  }
  P.hipsPos.set(0, Y.hips - 0.02 + 0.003 * Math.sin(4 * w), -0.02 * effort);
  P.spine.set(0.04 - 0.08 * effort, 0.12 + 0.15 * effort, 0); P.head.set(0.12 - 0.1 * effort, 0.05 + 0.05 * Math.sin(w), 0);
  P.chest.x = -0.015 * Math.sin(4 * w);
  P.armR.ik = true; P.armR.target.set(-0.13, ry, rz); P.armR.pole.set(-1, -0.6, -0.3);
  P.propR = 'rod';
  pitchDir(P, pitch, 0.08);
  // Left hand: forward on the rod while waiting, cranking the reel while reeling.
  P.armL.ik = true; P.armL.pole.set(1, -0.7, -0.3);
  if (u >= 0.72) {
    // Crank the reel: its handle turns on the left of the reel (below the rod, ~0.1 m up it from the grip).
    const a = 16 * w;
    P.armL.target.copy(P.armR.target).addScaledVector(P.propDir, 0.1).addScaledVector(P.propUp, -0.1);
    P.armL.target.x += 0.17; P.armL.target.y += Math.sin(a) * 0.045; P.armL.target.z += Math.cos(a) * 0.045;
  } else {
    // Casting and waiting one-handed; the free hand rests on the hip (the rod's butt is out of the left arm's reach).
    P.armL.target.set(d.ww + 0.11, Y.hips + 0.1, 0.02); P.armL.pole.set(1, -0.15, -0.45); P.armL.hand.set(0, 0, 0.35);
  }
  if (lineLen > 0.02) {
    P.line = 1;
    const dist = 1.5 + 3.5 * lineLen;
    P.lineEnd.set(0.4 + 0.2 * Math.sin(w), -1.6, rz + dist);
  }
}

function trade(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const w = (TAU * T) / POSE_LOOP.trade;
  const sw = Math.sin(w + 0.4);
  P.hipsPos.x = 0.02 * sw; P.hips.z = -0.02 * sw; P.spine.z = 0.03 * sw;
  P.chest.x = -0.02 * breath(w);
  // Nods while talking; turns to the customer and back.
  P.head.set(0.06 * Math.sin(16 * w) * Math.max(0, Math.sin(3 * w)), 0.18 * Math.sin(2 * w + 0.5), 0.05 * Math.sin(w + 1));
  const a = 3 * w;
  P.armR.ik = true; P.armR.target.set(-(0.3 + 0.1 * Math.sin(a)), 1.2 + 0.14 * Math.sin(a * 0.5 + 1) ** 2, 0.36 + 0.08 * Math.cos(a));
  P.armR.pole.set(-1, -0.8, -0.4); P.armR.hand.set(-0.4, 0, -0.5);
  if (c.role === 'merchant') {
    P.armL.ik = true; P.armL.target.set(0.12, 1.13, 0.3); P.armL.pole.set(1, -0.8, -0.2);
    P.propL = 'ledger';
    P.propLDir.set(0, 0.5, 0.8).normalize();
    P.propLUp.set(0, 0.8, -0.5).normalize();
  } else {
    const b = a + 2.2;
    P.armL.ik = true; P.armL.target.set(0.3 + 0.1 * Math.sin(b), 1.2 + 0.14 * Math.sin(b * 0.5 + 1) ** 2, 0.36 + 0.08 * Math.cos(b));
    P.armL.pole.set(1, -0.8, -0.4); P.armL.hand.set(-0.4, 0, 0.5);
  }
}

function wave(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const w = (TAU * T) / POSE_LOOP.wave;
  P.legL.target.set(d.hw + 0.04, Y.ankle, 0.03); P.legR.target.set(-d.hw - 0.03, Y.ankle, -0.02);
  P.hipsPos.x = -0.03; P.hips.z = 0.03; P.spine.z = -0.07;
  P.head.set(-0.05, 0.1 * Math.sin(w), 0.08);
  // Five waves per loop; the forearm leads, the hand trails it.
  const sw = Math.sin(5 * w), lag = Math.sin(5 * w - 0.7);
  P.armR.ik = true; P.armR.target.set(-0.5 - 0.13 * sw, 1.96 - 0.02 * Math.abs(sw), 0.1); P.armR.pole.set(-1, -0.45, 0.1);
  P.armR.hand.set(0, 0, -0.4 * lag);
  P.chest.z = -0.02 * sw;
  P.armL.ik = true; P.armL.target.set(d.ww + 0.11, Y.hips + 0.1, 0); P.armL.pole.set(1, -0.15, -0.45); P.armL.hand.set(0, 0, 0.35);
}

function tread(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  if (c.mocap) { applyClip(P, d, 'tread', T % CLIPS.tread.duration, { anchorY: -0.44 }); for (const [l] of P.legs) l.pitch = null; return; }
  const w = (TAU * T) / POSE_LOOP.tread;
  P.hipsPos.set(0, -0.44 + 0.05 * Math.sin(4 * w), 0);
  P.hips.x = 0.1; P.spine.x = 0.04;
  P.head.set(-0.12, 0.55 * Math.sin(w), 0);
  const sc = Math.sin(6 * w);
  for (const [a, s] of P.arms) {
    a.ik = true; a.target.set(s * (0.52 + 0.05 * sc), -0.02, 0.16 + s * 0.13 * sc); a.pole.set(s * 0.4, -1, -0.5);
    a.hand.set(0, 0, s * 0.3 * sc);
  }
  for (const [l, s] of P.legs) {
    const ph = s > 0 ? 0 : Math.PI;
    const a = 5 * w + ph;
    l.target.set(s * (d.hw + 0.12), -0.44 - 0.62 + 0.07 * Math.sin(a), 0.05 + 0.16 * Math.cos(a));
    l.pole.set(s * 0.5, 0, 1); l.pitch = null;
  }
}

function swim(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  if (c.mocap) { applyClip(P, d, 'swim', T % CLIPS.swim.duration, { anchorY: -0.12, anchorZ: -0.5 }); for (const [l] of P.legs) l.pitch = null; return; }
  const w = (TAU * T) / POSE_LOOP.swim, a = 2 * w;
  P.hipsPos.set(0, -0.12, -0.5);
  P.hips.set(1.36, 0.32 * Math.sin(a), 0);
  P.spine.set(0.06, 0, 0);
  const breathe = Math.max(0, Math.sin(w)) ** 4;
  P.head.set(-1.0 + 0.2 * breathe, 0.9 * breathe, 0);
  for (const [am, s] of P.arms) {
    const ph = s > 0 ? 0 : Math.PI;
    am.ik = false;
    const phi = Math.PI + a + ph;
    const m = ((phi % TAU) + TAU) % TAU;
    am.upper.set(m, 0, s * 0.18);   // wrapped (same rotation) so the state itself is periodic
    am.elbow = m < Math.PI ? -1.1 * Math.sin(m) : -0.15;
  }
  for (const [l, s] of P.legs) {
    const ph = s > 0 ? 0 : Math.PI;
    l.ik = false;
    const k = Math.sin(4 * w + ph);
    l.thigh.set(0.32 * k, 0, s * 0.06);
    l.knee = 0.25 + 0.2 * Math.max(0, -k);
    l.pitch = null;
  }
}

function climb(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const cy = (TAU * T) / POSE_LOOP.climb, s = Math.sin(cy);
  P.hipsPos.set(0, Y.hips - 0.12 + 0.05 * Math.abs(s), -0.1);
  P.hips.x = -0.05; P.spine.x = 0.16;
  P.head.set(-0.4, 0.15 * s, 0);
  P.armL.ik = true; P.armL.target.set(d.sh - 0.07, 1.9 + 0.24 * s, 0.24); P.armL.pole.set(0.6, -1, -0.5);
  P.armR.ik = true; P.armR.target.set(-(d.sh - 0.07), 1.9 - 0.24 * s, 0.24); P.armR.pole.set(-0.6, -1, -0.5);
  P.armL.hand.set(-0.6, 0, 0); P.armR.hand.set(-0.6, 0, 0);
  P.legL.target.set(d.hw + 0.02, 0.32 - 0.2 * s, 0.18); P.legL.pole.set(0.2, 0.4, 1); P.legL.pitch = -0.5;
  P.legR.target.set(-d.hw - 0.02, 0.32 + 0.2 * s, 0.18); P.legR.pole.set(-0.2, 0.4, 1); P.legR.pitch = -0.5;
}

function board(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const w = (TAU * T) / POSE_LOOP.board;
  P.hipsPos.set(0.03 * Math.sin(2 * w), 0.8 + 0.022 * Math.sin(5 * w), -0.03);
  P.hips.x = 0.08; P.spine.x = 0.2; P.chest.x = 0.04;
  P.head.set(-0.22, 0.6 * Math.sin(w), 0);
  P.legL.target.set(d.hw + 0.13, Y.ankle, 0.15); P.legL.pole.set(0.35, 0, 1);
  P.legR.target.set(-d.hw - 0.13, Y.ankle, -0.14); P.legR.pole.set(-0.35, 0, 1);
  const bob = 0.03 * Math.sin(5 * w);
  P.armR.ik = true; P.armR.target.set(-0.24, 1.12 + bob, 0.36); P.armR.pole.set(-1, -0.6, -0.4);
  P.armL.ik = true; P.armL.target.set(0.22, 1.2 + bob, 0.3); P.armL.pole.set(1, -0.6, -0.4);
  P.propR = 'cutlass';
  P.propDir.set(0.12, 0.62, 0.78).normalize();
  P.propUp.set(0, 0.78, -0.62);
  const wpn = weaponOf(c.ref);
  if (wpn.twin) {
    // Twin blades (reference gear): mirror the guard hand.
    P.propR = wpn.main; P.propL = wpn.main;
    P.propLDir.set(-0.12, 0.62, 0.78).normalize();
    P.propLUp.set(0, 0.78, -0.62);
  } else if (wpn.harpoon) {
    // Harpoon levelled two-handed.
    P.propR = 'harpoon';
    P.armR.target.set(-0.16, 1.0 + bob, 0.12);
    P.propDir.set(0.08, 0.22, 0.97).normalize(); P.propUp.set(0, 0.97, -0.22);
    P.armL.target.copy(P.armR.target).addScaledVector(P.propDir, 0.5); P.twoHand = true;
  }
}

function work(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const L = POSE_LOOP.work, w = (TAU * T) / L;
  P.hipsPos.set(0, 0.56, -0.12);
  P.hips.x = 0.3; P.spine.x = 0.6;
  P.head.set(-0.35, 0.1 * Math.sin(w), 0);
  P.legL.target.set(d.hw + 0.1, Y.ankle, 0.12); P.legL.pole.set(0.45, 0, 1);
  P.legR.target.set(-d.hw - 0.1, Y.ankle, 0.08); P.legR.pole.set(-0.45, 0, 1);
  const s = frac((T / L) * 8);
  const up = s < 0.6 ? ss(s / 0.5) : 1 - ss((s - 0.6) / 0.09);
  P.armR.ik = true; P.armR.target.set(-0.13, 0.44 + up * 0.36, 0.52 - up * 0.2); P.armR.pole.set(-1, -0.6, -0.2);
  P.armL.ik = true; P.armL.target.set(0.11, 0.42, 0.54); P.armL.pole.set(1, -0.6, -0.2);
  P.propR = 'hammer';
  pitchDir(P, 0.35 + up * 1.4, 0.05);
}

// ───────── gaits (walk, run) ─────────
// Motion-reference gaits: the foot, pelvis, torso, head and arm curves of 'Mr Man Walking' (walk) and 'Low Poly Pirate'
// (run) retargeted by leg length (gait-data.ts baked by scripts/bake-gait.mjs; gait-retarget.ts scales them to the build).
// Both poses run the SAME solver, cross-fading the two tables by ground speed (phase-matched, left foot strike at 0), so
// switching the pose between walk and run never pops. Root motion is the caller's job.

/** Walk cycle for the in-place fallback (no locomotion attached): period in seconds at rate 1 and stride half-amplitude in
 *  meters. Root motion: ground speed 4·amp/period (layout.ts WALK_SPEED); each cycle moves the root D = 4·amp metres. */
export const WALK = { period: 1.1, amp: 0.25 };
/** Run cycle, same convention: 4·amp/period ≈ 3.15 m/s (v4 DECK.walkSpeed × DECK.runMult). */
export const RUN = { period: 0.68, amp: 0.5355 };
/** Ground speed (m/s) matching the 'run' pose's planted feet at rate 1. */
export const RUN_SPEED = (4 * RUN.amp) / RUN.period;

const _gd: GaitDims = { leg: Y.hipJoint - Y.ankle, hw: 0, ankle: Y.ankle, hipsAboveJoint: Y.hips - Y.hipJoint };
const _gp = gaitPoseOut();

/** Write the retargeted gait for a cycle phase `uL` (left foot strike at 0), cycle distance D (m), speed and run-table weight. */
function gait(P: PoseState, c: PoseCtx, uL: number, D: number, speed: number, wRun: number): void {
  const { d } = c;
  stand(P, d);
  _gd.hw = d.hw;
  const g = solveGait(_gp, uL, D, speed, wRun, _gd);
  P.hipsPos.set(g.hipsX, g.hipsY, g.hipsZ);
  P.hips.set(g.hips[0], g.hips[1], g.hips[2]);
  P.spine.set(g.spine[0], g.spine[1], g.spine[2]);
  P.chest.set(g.chest[0], g.chest[1], g.chest[2]);
  P.head.set(g.head[0], g.head[1], g.head[2]);
  for (let i = 0; i < 2; i++) {
    const l = P.legs[i][0], f = g.foot[i];
    l.ik = true; l.target.set(f.x, f.y, f.z); l.pole.set(f.poleX, f.poleY, f.poleZ); l.pitch = f.pitch;
  }
  for (let i = 0; i < 2; i++) {
    const [a, side] = P.arms[i], r = g.arm[i];
    // Arms swing opposite the legs (the table's arm curves already do); FK: x = swing, z = outward abduction, elbow folds forward.
    a.ik = false;
    a.upper.set(r.swing, 0, side * r.abd);
    a.elbow = -r.flex;
    a.hand.set(0.1 + 0.15 * wRun, side * 0.12 * (1 - wRun), -side * 0.1 * wRun);
  }
}

function walk(P: PoseState, c: PoseCtx): void {
  const g = c.gait;
  if (g) gait(P, c, frac(g.phase), g.stride, g.speed, g.walkOnly ? 0 : runWeight(g.speed, RUN_EXIT, RUN_ENTER));
  else gait(P, c, frac(c.T / WALK.period), (4 * WALK.amp) / (c.rate ?? 1), (4 * WALK.amp) / WALK.period, 0);
}

function run(P: PoseState, c: PoseCtx): void {
  const g = c.gait;
  if (g) gait(P, c, frac(g.phase), g.stride, g.speed, g.walkOnly ? 0 : runWeight(g.speed, RUN_EXIT, RUN_ENTER));
  else gait(P, c, frac(c.T / RUN.period), (4 * RUN.amp) / (c.rate ?? 1), RUN_SPEED, 1);
}

// ───────── new gameplay clips ─────────

// Cutlass combo: forehand diagonal, backhand, lunge thrust (u = fraction of the 3 s loop).
// [u, hx, hy, hz, bladeYaw, bladePitch, torsoYaw, hipsZ, hipsDrop, spineX, headY]
const ATTACK_KEYS = [
  [0.0, -0.44, 1.78, -0.02, -0.4, 1.9, -0.42, -0.03, 0.0, 0.0, 0.2],     // forehand windup, blade over the right shoulder
  [0.08, -0.46, 1.84, -0.05, -0.45, 2.05, -0.48, -0.04, 0.0, -0.04, 0.22],
  [0.135, 0.12, 1.14, 0.52, 0.8, -0.32, 0.32, 0.07, 0.05, 0.22, 0.0],    // cut lands low-left
  [0.2, 0.24, 1.08, 0.42, 1.05, -0.45, 0.4, 0.06, 0.05, 0.25, -0.05],    // follow-through, blade clear of the legs
  [0.33, 0.28, 1.58, 0.28, 1.5, 0.55, 0.38, 0.0, 0.01, 0.05, -0.1],      // backhand windup high left
  [0.45, -0.46, 1.22, 0.42, -1.05, -0.12, -0.38, 0.06, 0.04, 0.18, 0.12], // backhand cut
  [0.52, -0.5, 1.15, 0.3, -1.2, -0.3, -0.42, 0.04, 0.04, 0.16, 0.14],
  [0.64, -0.24, 1.14, 0.0, -0.05, 0.12, -0.3, -0.06, 0.02, 0.0, 0.08],   // chamber the thrust, weight back
  [0.74, -0.1, 1.26, 0.7, 0.02, 0.02, 0.32, 0.15, 0.08, 0.3, -0.04],     // lunge
  [0.82, -0.1, 1.26, 0.68, 0.02, 0.05, 0.3, 0.15, 0.08, 0.3, -0.04],
  [0.92, -0.36, 1.6, 0.12, -0.3, 1.4, -0.3, 0.0, 0.02, 0.05, 0.15],      // recover into the next windup
] as const;

/** Harpoon jab heights (wrist y) for the three jabs of one attack loop. */
const JAB_H = [1.12, 1.3, 0.98] as const;

function attack(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.attack), w = TAU * u;
  const k = spline(u, ATTACK_KEYS, KV);
  const wpn = weaponOf(c.ref);
  // Fencing stance: right foot forward, left back; the pelvis follows the torso part-way.
  P.legR.target.set(-d.hw - 0.06, Y.ankle, 0.24); P.legR.pole.set(-0.3, 0, 1);
  P.legL.target.set(d.hw + 0.1, Y.ankle, -0.2); P.legL.pole.set(0.5, 0, 1); P.legL.pitch = 0;
  P.hipsPos.set(-0.02, Y.hips - 0.07 - k[8], 0.02 + k[7]);
  P.hips.set(0.06 + 0.3 * k[9] * 0.4, 0.22 + 0.35 * k[6], 0);
  P.spine.set(0.05 + k[9] * 0.6, 0.45 * k[6], 0);
  P.chest.set(k[9] * 0.2, 0.25 * k[6], 0);
  // Eyes stay on the opponent: undo most of the body's yaw.
  P.head.set(-0.08 - k[9] * 0.5, -0.22 - 1.05 * k[6] + k[10] * 0.2, 0);
  if (wpn.harpoon) {
    // Two-handed harpoon jabs at three heights.
    const j = frac(u * 3), jab = j < 0.25 ? ss(j / 0.25) : 1 - ss((j - 0.25) / 0.6);
    const h = JAB_H[Math.floor(u * 3) % 3];
    P.armR.ik = true; P.armR.target.set(-0.18, h, 0.02 + 0.32 * jab); P.armR.pole.set(-1, -0.6, -0.4);
    P.propR = 'harpoon'; P.propDir.set(0.1, 0.12 - 0.08 * jab, 0.98).normalize(); P.propUp.set(0, 1, -0.1);
    P.armL.ik = true; P.armL.target.copy(P.armR.target).addScaledVector(P.propDir, 0.3); P.armL.pole.set(1, -0.6, -0.4); P.twoHand = true;
    P.hipsPos.z = 0.02 + 0.1 * jab; P.spine.x = 0.08 + 0.15 * jab;
    return;
  }
  P.armR.ik = true; P.armR.target.set(k[0], k[1], k[2]); P.armR.pole.set(-1, -0.5, -0.5);
  P.armR.hand.set(0, 0, 0);
  P.propR = wpn.main;
  aimDir(P.propDir, P.propUp, k[3], k[4]);
  if (wpn.twin) {
    // Off-hand blade: guard high, then a short stab on the lunge.
    const stab = bump(u, 0.66, 0.9, 0.06);
    P.armL.ik = true; P.armL.target.set(0.26 - 0.1 * stab, 1.36 + 0.03 * Math.sin(w), 0.22 + 0.25 * stab); P.armL.pole.set(1, -0.6, -0.4);
    P.propL = wpn.main; aimDir(P.propLDir, P.propLUp, -0.25 + 0.2 * stab, 0.75 - 0.6 * stab);
  } else {
    // Free arm thrown back for balance, opposite the blade.
    P.armL.ik = false;
    P.armL.upper.set(0.25 + 0.35 * k[6], 0, 0.75 - 0.3 * k[6]); P.armL.elbow = -0.6 - 0.2 * k[6]; P.armL.hand.set(0.2, 0, 0.3);
  }
}

function hurt(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.hurt), w = TAU * u;
  // Doubled over, clutching the side, swaying on unsteady legs; a stagger step back and a step to recover.
  const sway = Math.sin(w), heave = Math.sin(2 * w + 0.5);
  P.hipsPos.set(0.035 * sway, Y.hips - 0.1 - 0.015 * heave, -0.05 + 0.025 * Math.sin(w + 1));
  P.hips.set(0.18, 0.08 * Math.sin(w + 0.7), 0.05 * sway);
  P.spine.set(0.45 + 0.06 * heave, -0.12, -0.07 * Math.sin(w + 0.4));
  P.chest.set(0.18 + 0.04 * heave, -0.05, -0.02 * sway);
  P.head.set(0.25 + 0.08 * Math.sin(w + 2), 0.22 * Math.sin(w + 0.5), 0.16 * Math.sin(w + 1.2));
  // Feet: the left planted, the right lifts, steps back, then forward again (only moves while off the deck).
  P.legL.target.set(d.hw + 0.06, Y.ankle, 0.08); P.legL.pole.set(0.3, 0, 1);
  const back = win(u, 0.14, 0.3), fwd = win(u, 0.6, 0.76);
  const stepZ = -0.02 - 0.16 * back + 0.16 * fwd;
  const lift = 0.07 * (Math.sin(Math.PI * Math.min(1, Math.max(0, (u - 0.14) / 0.16))) + Math.sin(Math.PI * Math.min(1, Math.max(0, (u - 0.6) / 0.16))));
  P.legR.target.set(-d.hw - 0.08, Y.ankle + lift, stepZ); P.legR.pole.set(-0.3, 0, 1);
  P.legR.pitch = 0.25 * lift / 0.07 * (back < 1 ? 1 : -0.6);
  // Left hand presses the right side of the belly; the right arm hangs out for balance.
  P.armL.ik = true; P.armL.target.set(-0.04, Y.spine - 0.02 + 0.015 * heave, d.wd + d.belly + 0.13); P.armL.pole.set(1, -0.4, -0.6);
  P.armL.hand.set(0.4, 0, -0.6);
  P.armR.ik = false;
  P.armR.upper.set(-0.2 + 0.12 * sway, 0, -0.42 - 0.1 * Math.sin(w + 1)); P.armR.elbow = -0.55 - 0.15 * Math.sin(w + 2); P.armR.hand.set(0.3, 0, -0.2);
}

function defeated(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const w = (TAU * T) / POSE_LOOP.defeated;
  // Knocked out, floating limp (root y = 0 = water): body hanging nearly upright, head lolled back face-up at the
  // surface, arms spread out on the water, legs dangling; it only bobs and drifts round on the swell (no swimming).
  // Keeping the pelvis upright and deep means a coat skirt hangs straight down in the water and the deck-clearance
  // swing in figure.ts can't flip it up through the surface.
  const swell = Math.sin(w), roll = Math.sin(w + 1.3);
  P.hipsPos.set(0.02 * roll, -0.56 + 0.035 * swell, 0.04);
  P.hips.set(-0.26 + 0.03 * Math.sin(w + 0.6), 0.14 * Math.sin(w + 0.4), 0.05 * roll);
  P.spine.set(-0.12, 0, -0.03 * roll);
  P.chest.set(-0.1 - 0.02 * Math.sin(2 * w), 0, -0.02 * roll);
  P.head.set(-0.5 + 0.05 * swell, 0.28 + 0.05 * Math.sin(w + 2), 0.3 + 0.06 * roll);
  for (const [a, s] of P.arms) {
    a.ik = false;
    const drift = Math.sin(w + (s > 0 ? 0 : 2.1));
    a.upper.set(-0.15 - 0.08 * drift, 0, s * (1.3 + 0.06 * drift)); a.elbow = -0.35 - 0.12 * drift; a.hand.set(0.25, 0, s * 0.2);
  }
  for (const [l, s] of P.legs) {
    l.ik = false;
    const drift = Math.sin(w + (s > 0 ? 0.8 : 2.6));
    l.thigh.set(-0.28 - 0.06 * drift, 0, s * (0.12 + 0.03 * drift)); l.knee = 0.45 + 0.1 * drift; l.pitch = null;
  }
}

function cheer(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.cheer), w = TAU * u;
  // Four fist pumps per loop, hopping on every other one; head thrown back, shouting.
  const beat = frac(u * 4);
  const pump = beat < 0.2 ? ss(beat / 0.2) : 1 - ss((beat - 0.2) / 0.8);
  const hb = frac(u * 2);                                    // hop beat (two hops per loop)
  const crouch = bump(hb < 0.1 ? hb + 1 : hb, 0.72, 1.08, 0.12);
  const air = hb < 0.32 ? Math.sin(Math.PI * Math.max(0, hb - 0.04) / 0.28) * (hb > 0.04 ? 1 : 0) : 0;
  const hop = 0.07 * air;
  P.hipsPos.set(0, Y.hips - 0.02 - 0.07 * crouch + hop, 0.01);
  P.hips.set(0.04 * crouch, 0, 0);
  P.spine.set(-0.06 + 0.08 * crouch, 0.05 * Math.sin(w), 0);
  P.chest.set(-0.08 - 0.04 * pump, 0, 0);
  P.head.set(-0.28 - 0.06 * pump, 0.12 * Math.sin(2 * w + 0.6), 0.04 * Math.sin(w));
  for (const [l, s] of P.legs) {
    l.target.set(s * (d.hw + 0.07), Y.ankle + hop * 0.9, s > 0 ? 0.05 : -0.02);
    l.pole.set(s * 0.3, 0, 1); l.pitch = 0.25 * air;
  }
  // Right fist punches up on every beat; the left alternates between a raised V and a pump.
  P.armR.ik = true; P.armR.target.set(-0.34, 1.86 + 0.26 * pump + hop, 0.12 + 0.04 * pump); P.armR.pole.set(-1, -0.3, -0.4);
  P.armR.hand.set(-0.2, 0, 0);
  const lp = frac(u * 4 + 0.5), lpump = lp < 0.2 ? ss(lp / 0.2) : 1 - ss((lp - 0.2) / 0.8);
  P.armL.ik = true; P.armL.target.set(0.4 + 0.05 * lpump, 1.8 + 0.24 * lpump + hop, 0.14); P.armL.pole.set(1, -0.3, -0.4);
  P.armL.hand.set(-0.2, 0, 0);
  const wpn = weaponOf(c.ref);
  if (c.ref && !c.unarmedIdle && c.ref !== 'merchant-captain' && c.ref !== 'harbor-quartermaster' && c.ref !== 'tavern-guide' && c.ref !== 'fisher-deckhand' && c.ref !== 'shipwright-repair-master') {
    // Fighters brandish their weapon overhead.
    P.propR = wpn.main;
    P.propDir.set(-0.15, 1, 0.25 - 0.2 * pump).normalize(); P.propUp.set(0, 0, -1);
    if (wpn.twin) { P.propL = wpn.main; P.propLDir.set(0.15, 1, 0.25 - 0.2 * lpump).normalize(); P.propLUp.set(0, 0, -1); }
    if (wpn.harpoon) { P.propDir.set(-0.1, 1, 0.1).normalize(); }
  }
}

/** Hauling line: where it runs past the hands (x, z at y = 1.5) and its lean (dz per dy, toward the yard). */
const ROPE = { x: 0, z: 0.36, y: 1.5, lean: 0.22 };

function haul(P: PoseState, c: PoseCtx): void {
  const { d, T } = c;
  stand(P, d);
  const u = frac(T / POSE_LOOP.haul), w = TAU * u;
  // Hand over hand: each hand pulls for half the loop while the other reaches up to grip higher.
  // `pull` 0 → 1 over a hand's pull (fast start, braking at the bottom); the free hand rises and regrips.
  const half = frac(u * 2), first = u < 0.5;
  const pull = half < 0.82 ? ss(half / 0.82) : 1;
  const reach = half < 0.75 ? ss(half / 0.75) : 1;
  const top = 1.84, bottom = 1.1;
  const yPull = lerp(top, bottom, pull), yReach = lerp(bottom, top, reach);
  const along = (y: number) => ROPE.z + (y - ROPE.y) * ROPE.lean;
  const off = 0.035;
  const pullA = first ? P.armR : P.armL, reachA = first ? P.armL : P.armR, ps = first ? -1 : 1;
  pullA.ik = true; pullA.target.set(ROPE.x + ps * off, yPull, along(yPull)); pullA.pole.set(ps, -0.7, -0.3); pullA.hand.set(-0.3, 0, 0);
  reachA.ik = true; reachA.target.set(ROPE.x - ps * off, yReach, along(yReach) + 0.05 * Math.sin(Math.PI * reach)); reachA.pole.set(-ps, -0.7, -0.3);
  reachA.hand.set(-0.3, 0, 0);
  // Body: sits back into each pull, chest lifts as the arms come down; feet planted wide, one ahead.
  const effort = Math.sin(Math.PI * Math.min(1, half / 0.85));
  P.hipsPos.set(0.02 * Math.sin(w), Y.hips - 0.05 - 0.05 * effort, -0.06 - 0.04 * effort);
  P.hips.set(-0.02 - 0.06 * effort, 0.1 * Math.sin(w), 0);
  P.spine.set(-0.06 - 0.06 * effort, 0.06 * Math.sin(w), 0);
  P.chest.set(-0.05 + 0.05 * effort, 0, 0);
  P.head.set(-0.3 + 0.05 * effort, 0.05 * Math.sin(w + 1), 0);
  P.legL.target.set(d.hw + 0.06, Y.ankle, 0.2); P.legL.pole.set(0.3, 0, 1);
  P.legR.target.set(-d.hw - 0.06, Y.ankle, -0.14); P.legR.pole.set(-0.3, 0, 1);
  // The rope rides in the pulling hand (it moves down with it; sliding it along its own axis is invisible).
  if (first) { P.propR = 'rope'; P.propDir.set(0, 1, ROPE.lean).normalize(); P.propUp.set(0, 0, -1); }
  else { P.propL = 'rope'; P.propLDir.set(0, 1, ROPE.lean).normalize(); P.propLUp.set(0, 0, -1); }
}


// ───────── land combat ─────────
// Clips are functions of their own phase u in [0,1): u = 0 and u = 1 are both the fight stance, so a clip can chain
// into itself or into guard/aim without a pop. Right (-X) hand holds the weapon. Heading: yaw + toward +X.
export const SLASH_KEYS = [
  [0.00, -0.2, 1.25, 0.35, 0.0, 0.6, 0.0, 0.0],
  [0.26, -0.42, 1.82, -0.06, 0.3, 1.25, -0.55, -0.1],   // wind-up: high and behind (the telegraph)
  [0.40, 0.05, 1.45, 0.58, -0.2, 0.2, 0.55, 0.22],       // the cut
  [0.54, 0.45, 1.12, 0.5, -1.0, -0.3, 0.85, 0.26],       // follow-through across the body
  [0.78, 0.1, 1.2, 0.4, -0.2, 0.5, 0.2, 0.06],
];
export const STAB_KEYS = [
  [0.00, -0.15, 1.3, 0.28, 0.0, 0.1, 0.0],
  [0.18, -0.2, 1.3, 0.06, 0.0, 0.1, -0.2],   // draw back
  [0.34, -0.12, 1.32, 0.64, 0.0, 0.0, 1.0],  // thrust
  [0.55, -0.12, 1.32, 0.58, 0.0, 0.0, 0.8],
  [0.82, -0.15, 1.3, 0.3, 0.0, 0.1, 0.1],
];
const fightFeet = (P: PoseState, d: BuildDims, step = 0): void => {
  P.legR.target.set(-d.hw - 0.06, Y.ankle, 0.24 + step); P.legR.pole.set(-0.3, 0, 1);
  P.legL.target.set(d.hw + 0.1, Y.ankle, -0.2); P.legL.pole.set(0.5, 0, 1); P.legL.pitch = 0;
};
/** Free (left) arm held up in a loose guard, tucked toward the chest. */
function freeArm(P: PoseState, x = 0.3, y = 1.15, z = 0.28): void {
  P.armL.ik = true; P.armL.target.set(x, y, z); P.armL.pole.set(1, -0.5, -0.4); P.armL.hand.set(0, 0, 0);
}
function weaponProp(P: PoseState, c: PoseCtx, def: PropId): PropId { const w = c.weapon ?? def; P.propR = w; return w; }

function guardPose(P: PoseState, c: PoseCtx): void {
  const { d, T } = c; stand(P, d);
  const u = frac(T / POSE_LOOP.guard), w = TAU * u;
  fightFeet(P, d);
  P.hipsPos.set(-0.02, Y.hips - 0.08 + 0.008 * Math.sin(w), 0.03);
  P.hips.set(0.06, 0.25, 0); P.spine.set(0.08, 0.2, 0); P.chest.set(0.06 + 0.012 * Math.sin(w), 0.12, 0); P.head.set(-0.1, -0.3, 0);
  P.armR.ik = true; P.armR.target.set(-0.1, 1.4 + 0.012 * Math.sin(w), 0.42); P.armR.pole.set(-1, -0.5, -0.5); P.armR.hand.set(0, 0, 0);
  weaponProp(P, c, 'cutlass'); aimDir(P.propDir, P.propUp, 0.45, 1.15); // blade up and across the body
  freeArm(P);
}
function parry(P: PoseState, c: PoseCtx): void {
  if (c.mocapCombat ?? c.mocap) {
    // A blow on the raised guard: the captured reaction (the body rocks back off the block and recovers), with the blade held across the body as in the guard.
    stand(P, c.d);
    const u = frac(c.T / POSE_LOOP.parry);
    applyClip(P, c.d, 'blockReact', u * CLIPS.blockReact.duration * 0.9);
    weaponProp(P, c, 'cutlass'); aimDir(P.propDir, P.propUp, 0.45, 1.15);
    return;
  }
  guardPose(P, { ...c, T: 0 });
  const u = frac(c.T / POSE_LOOP.parry), k = bump(u, 0.08, 0.75, 0.14);
  P.armR.target.set(-0.1 - 0.5 * k, 1.4 - 0.05 * k, 0.42 + 0.12 * k);
  aimDir(P.propDir, P.propUp, 0.45 - 1.5 * k, 1.15 - 0.55 * k);
  P.spine.y += -0.35 * k; P.hips.y += -0.1 * k; P.head.y += 0.3 * k;
}
/**
 * The motion-captured cuts of a melee chain, by combo index. The sword's own four (outward, inward, the forward great slash, the kneeling slam) are mixed with the
 * axe fighter's: the three-cut and two-cut combos, the long combo's cuts, the backhand, the downward chop and the low 360. A run of presses
 * walks down the list (it wraps after the last), so a long fight never repeats the same swing back to back.
 */
export const SLASH_COMBO: readonly ClipId[] = [
  'slashOut', 'slashIn', 'axeC2a', 'axeC2b', 'axeC2c', 'slashGreat', 'axeC3a', 'axeC3b', 'axeBackhand', 'axeC1a', 'axeC1b', 'axeDown', 'axeSpin', 'slashSlam',
];
function slash(P: PoseState, c: PoseCtx): void {
  const { d } = c; stand(P, d);
  const u = frac(c.T / POSE_LOOP.slash);
  if (c.mocapCombat ?? c.mocap) {
    // Motion-captured cut, alternating outward / inward; its blow is placed at the shared impact phase so the visible hit lands with the server's.
    const id = SLASH_COMBO[(c.combo ?? 0) % SLASH_COMBO.length]!;
    applyClip(P, d, id, oneShotTime(id, u, IMPACT_U.slash), { prop: true });
    weaponProp(P, c, 'cutlass');
    return;
  }
  const k = spline(u, SLASH_KEYS, KV);
  fightFeet(P, d, 0.1 * k[6]);
  P.hipsPos.set(-0.02, Y.hips - 0.08, 0.03 + 0.2 * k[7]);
  P.hips.set(0.06, 0.22 + 0.3 * k[6], 0); P.spine.set(0.08 + 0.3 * k[7], 0.5 * k[6], 0); P.chest.set(0.05, 0.5 * k[6], 0);
  P.head.set(-0.1, -0.3 - 0.75 * k[6], 0);
  P.armR.ik = true; P.armR.target.set(k[0], k[1], k[2]); P.armR.pole.set(-1, -0.5, -0.5); P.armR.hand.set(0, 0, 0);
  weaponProp(P, c, 'cutlass'); aimDir(P.propDir, P.propUp, k[3], k[4]);
  P.armL.ik = false; P.armL.upper.set(0.25 + 0.3 * k[6], 0, 0.75 - 0.3 * k[6]); P.armL.elbow = -0.6; P.armL.hand.set(0.2, 0, 0.3);
}
function strike(P: PoseState, c: PoseCtx, lunge: number): void {
  const { d } = c; stand(P, d);
  const u = frac(c.T / POSE_LOOP.stab), k = spline(u, STAB_KEYS, KV);
  fightFeet(P, d, lunge * Math.max(0, k[5]));
  P.hipsPos.set(-0.02, Y.hips - 0.08 - 0.05 * lunge * Math.max(0, k[5]), 0.03 + lunge * k[5]);
  P.hips.set(0.06 + 0.1 * k[5] * lunge, 0.22, 0); P.spine.set(0.08 + 0.25 * k[5] * lunge + 0.1 * k[5], 0.15, 0); P.chest.set(0.05, 0.1, 0); P.head.set(-0.1 - 0.15 * k[5], -0.25, 0);
  P.armR.ik = true; P.armR.target.set(k[0], k[1], k[2]); P.armR.pole.set(-1, -0.5, -0.5); P.armR.hand.set(0, 0, 0);
  weaponProp(P, c, 'dagger'); aimDir(P.propDir, P.propUp, k[3], k[4]);
  freeArm(P, 0.3 - 0.1 * k[5], 1.15, 0.28 - 0.1 * k[5]);
}
const stab = (P: PoseState, c: PoseCtx) => strike(P, c, 0.05);
/** The lunge is the captured leap attack (a few strides in, a jump and the blow as the feet land) where the captured clips play. */
function lunge(P: PoseState, c: PoseCtx): void {
  if (c.mocapCombat ?? c.mocap) {
    stand(P, c.d);
    applyClip(P, c.d, 'axeLeap', oneShotTime('axeLeap', frac(c.T / POSE_LOOP.lunge), IMPACT_U.lunge), { prop: true });
    weaponProp(P, c, 'cutlass');
    return;
  }
  strike(P, c, 0.3);
}

/** One-handed sidearm held out at eye height; the free arm back for balance. */
function pistolStance(P: PoseState, c: PoseCtx, sway: number): void {
  const { d } = c; stand(P, d);
  P.legR.target.set(-d.hw - 0.08, Y.ankle, 0.16); P.legR.pole.set(-0.3, 0, 1);
  P.legL.target.set(d.hw + 0.12, Y.ankle, -0.14); P.legL.pole.set(0.5, 0, 1); P.legL.pitch = 0;
  P.hipsPos.set(-0.02, Y.hips - 0.05, 0.02);
  P.hips.set(0.04, 0.18, 0); P.spine.set(0.05, 0.12, 0); P.chest.set(0.04 + 0.01 * sway, 0.1, 0); P.head.set(-0.04, -0.22, 0);
  P.armR.ik = true; P.armR.target.set(-0.12, 1.5 + 0.01 * sway, 0.55); P.armR.pole.set(-1, -0.4, -0.5); P.armR.hand.set(0, 0, 0);
  weaponProp(P, c, 'pistol'); P.propDir.set(0, 0.02, 1).normalize(); P.propUp.set(0, 1, -0.02);
  P.armL.ik = false; P.armL.upper.set(0.15, 0, 0.55); P.armL.elbow = -0.5; P.armL.hand.set(0.2, 0, 0.3);
}
/** The long gun is held in two hands: its own captured stance and shot (rifleAim / rifleFire), not the pistol's. */
const isRifle = (c: PoseCtx): boolean => c.weapon === 'rifle';
function aim(P: PoseState, c: PoseCtx): void {
  if (c.mocapCombat ?? c.mocap) {
    stand(P, c.d);
    if (isRifle(c)) {
      // Shouldered rifle, breathing: the captured 3.1 s cycle plays at its own pace (T is in seconds while a hold runs on the clock).
      applyClip(P, c.d, 'rifleAim', c.T, { prop: true });
      weaponProp(P, c, 'rifle');
      return;
    }
    // Held stance: the settled part of the shooting clip, breathing back and forth through a few frames of it (a smooth loop in POSE_LOOP.aim).
    applyClip(P, c.d, 'shoot', 0.45 + 0.4 * (0.5 - 0.5 * Math.cos(TAU * frac(c.T / POSE_LOOP.aim))), { prop: true });
    weaponProp(P, c, 'pistol');
    return;
  }
  pistolStance(P, c, Math.sin(TAU * frac(c.T / POSE_LOOP.aim)));
}
/** How hard the shot shoves the shooter: snaps in over `up` seconds, settles over `down`. */
const recoil = (s: number, up: number, down: number): number => (s < up ? ss(s / up) : 1 - ss((s - up) / down));
function shoot(P: PoseState, c: PoseCtx): void {
  if (c.mocapCombat ?? c.mocap) {
    stand(P, c.d);
    const u = frac(c.T / POSE_LOOP.shoot);
    if (isRifle(c)) {
      // The captured rifle shot at its own speed (the server's cooldown is longer than the clip: it ends back in the shouldered stance and holds it).
      const clip = CLIPS.rifleFire, s = u * (c.shotSec ?? clip.duration - (clip.impact ?? 0));
      applyClip(P, c.d, 'rifleFire', Math.min(clip.duration, (clip.impact ?? 0) + s), { prop: true });
      weaponProp(P, c, 'rifle');
      // A flintlock rifle kicks hard: the muzzle flips up, the shoulder is driven back, the head rocks and the body takes the shove through the legs.
      const kick = recoil(s, 0.045, 0.34);
      for (const [a] of P.arms) { a.target.y += 0.05 * kick; a.target.z -= 0.14 * kick; }
      P.propDir.y += 0.34 * kick; P.propDir.normalize();
      P.spine.x -= 0.1 * kick; P.chest.x -= 0.07 * kick; P.hipsPos.z -= 0.07 * kick; P.hipsPos.y -= 0.025 * kick; P.head.x -= 0.1 * kick;
      return;
    }
    applyClip(P, c.d, 'shoot', oneShotTime('shoot', u, IMPACT_U.shoot), { prop: true });
    weaponProp(P, c, 'pistol');
    // The captured recoil is faint: add the snap of the muzzle and the shove of the body that the shot should have.
    const kick = u < 0.1 ? ss(u / 0.1) : 1 - ss((u - 0.1) / 0.55);
    for (const [a] of P.arms) { a.target.y += 0.07 * kick; a.target.z -= 0.09 * kick; }
    P.propDir.y += 0.4 * kick; P.propDir.normalize();
    P.spine.x -= 0.12 * kick; P.chest.x -= 0.06 * kick; P.hipsPos.z -= 0.05 * kick; P.head.x -= 0.08 * kick;
    return;
  }
  pistolStance(P, c, 0);
  const u = frac(c.T / POSE_LOOP.shoot);
  const kick = u < 0.1 ? ss(u / 0.1) : 1 - ss((u - 0.1) / 0.55); // snap up, settle back
  P.armR.target.set(-0.12, 1.5 + 0.12 * kick, 0.55 - 0.14 * kick);
  pitchDir(P, 0.02 + 0.55 * kick);
  P.spine.x -= 0.16 * kick; P.chest.x -= 0.08 * kick; P.hipsPos.z -= 0.06 * kick; P.head.x -= 0.1 * kick;
  P.armL.upper.x -= 0.3 * kick;
}
/** Reloading the long gun: from the shouldered stance the muzzle comes up and the head drops to the lock, the left hand slides back to the breech, rams, and the rifle comes back down. */
function rifleReload(P: PoseState, c: PoseCtx): void {
  stand(P, c.d);
  const u = frac(c.T / POSE_LOOP.reload);
  applyClip(P, c.d, 'rifleAim', 0.4, { prop: true });
  weaponProp(P, c, 'rifle');
  const down = bump(u, 0.08, 0.86, 0.14), ram = bump(u, 0.3, 0.62, 0.06), jolt = bump(u, 0.62, 0.7, 0.025);
  P.propDir.y += 0.75 * down; P.propDir.normalize();
  P.head.x += 0.34 * down; P.spine.x += 0.1 * down; P.hipsPos.z += 0.02 * down;
  // The left hand leaves the fore-end: back along the barrel toward the lock, then ramming forward and back.
  P.armL.target.z -= 0.34 * down + 0.2 * ram * Math.sin(u * 40); P.armL.target.y -= 0.12 * down; P.armL.target.x += 0.1 * down;
  P.armR.target.y -= 0.06 * jolt;
}
function reload(P: PoseState, c: PoseCtx): void {
  if ((c.mocapCombat ?? c.mocap) && isRifle(c)) { rifleReload(P, c); return; }
  pistolStance(P, c, 0);
  const u = frac(c.T / POSE_LOOP.reload);
  const down = bump(u, 0.08, 0.86, 0.14), grab = bump(u, 0.24, 0.7, 0.1);
  const jolt = bump(u, 0.46, 0.56, 0.03);
  P.armR.target.set(-0.1 + 0.06 * down, 1.5 - 0.42 * down - 0.03 * jolt, 0.55 - 0.2 * down);
  pitchDir(P, 0.02 + 0.85 * down - 0.1 * jolt);
  P.head.x += 0.38 * down; P.spine.x += 0.1 * down;
  // Left hand comes across to the butt of the grip, slaps the magazine home.
  P.armL.ik = true; P.armL.target.set(-0.02 + 0.2 * (1 - grab), 1.1 - 0.02 * grab - 0.05 * jolt, 0.42 - 0.1 * (1 - grab)); P.armL.pole.set(1, -0.6, -0.3);
  P.armL.hand.set(0.1, 0, 0.2);
  if (grab < 0.01) { P.armL.ik = false; P.armL.upper.set(0.15, 0, 0.55); P.armL.elbow = -0.5; P.armL.hand.set(0.2, 0, 0.3); }
}
function stagger(P: PoseState, c: PoseCtx): void {
  const { d } = c; stand(P, d);
  const u = frac(c.T / POSE_LOOP.stagger), f = bump(u, 0, 1, 0.3) * (0.4 + 0.6 * bump(u, 0.05, 0.55, 0.1));
  fightFeet(P, d, -0.3 * f);
  P.legL.target.z = -0.2 - 0.12 * f;
  P.hipsPos.set(-0.02, Y.hips - 0.08 - 0.03 * f, 0.03 - 0.16 * f);
  P.hips.set(0.06 - 0.12 * f, 0.22 - 0.25 * f, 0.08 * f); P.spine.set(0.08 - 0.45 * f, 0.15, 0.1 * f); P.chest.set(0.05 - 0.2 * f, 0.1, 0); P.head.set(-0.1 - 0.35 * f, -0.2, 0.12 * f);
  weaponProp(P, c, 'cutlass'); pitchDir(P, 0.2 + 0.4 * f, -0.25 * f);
  P.armR.ik = false; P.armR.upper.set(0.3 - 0.9 * f, 0, -(0.1 + 0.7 * f)); P.armR.elbow = -0.5 + 0.2 * f; P.armR.hand.set(0, 0, 0);
  P.armL.ik = false; P.armL.upper.set(0.3 - 0.7 * f, 0, 0.1 + 0.8 * f); P.armL.elbow = -0.4; P.armL.hand.set(0.1, 0, 0);
}
/** Knockdown / death: knocked off the feet, lies face-up (held at HOLD_U), then (if not held) climbs back to the stance. */
function fall(P: PoseState, c: PoseCtx): void {
  const { d } = c; stand(P, d);
  const u = frac(c.T / POSE_LOOP.fall);
  const down = win(u, 0.0, 0.3) * (1 - win(u, 0.78, 1));
  fightFeet(P, d, -0.1 * down);
  P.hipsPos.set(-0.02, lerp(Y.hips - 0.08, 0.2, down), lerp(0.03, -0.2, down));
  P.hips.set(0.06 - 1.5 * down, 0.22 * (1 - down), 0.08 * down); P.spine.set(0.05, 0.1 * (1 - down), 0); P.chest.set(0.05, 0.1 * (1 - down), 0); P.head.set(-0.1 + 0.4 * down, -0.2 * (1 - down), 0.2 * down);
  // Legs straight out along the ground, arms flung wide.
  const spread = down;
  P.legR.target.set(-d.hw - 0.06 - 0.06 * spread, Y.ankle + 0.02 * down, lerp(0.24, 0.9, spread)); P.legR.pole.set(-0.3, 0.3 * down, 1);
  P.legL.target.set(d.hw + 0.1 + 0.06 * spread, Y.ankle + 0.02 * down, lerp(-0.2, 0.85, spread)); P.legL.pole.set(0.5, 0.3 * down, 1);
  weaponProp(P, c, 'cutlass'); pitchDir(P, 0.1, -0.6 * down);
  P.armR.ik = false; P.armR.upper.set(0.3, 0, -(0.1 + 1.0 * down)); P.armR.elbow = -0.2; P.armR.hand.set(0, 0, 0);
  P.armL.ik = false; P.armL.upper.set(0.3, 0, 0.1 + 1.1 * down); P.armL.elbow = -0.2; P.armL.hand.set(0, 0, 0);
}

export const POSES: Record<Pose, (P: PoseState, c: PoseCtx) => void> = {
  walk,
  idle, helm, cannons, repair, bail, fishing, trade, wave, tread, swim, climb, board, work,
  run, attack, hurt, defeated, cheer, haul,
  guard: guardPose, parry, slash, stab, lunge, aim, shoot, reload, stagger, fall,
  draw, sheathe, jump,
};

/** Poses whose root y = 0 is the water surface (not the deck). */
export const WATER_POSES: readonly Pose[] = ['tread', 'swim', 'defeated'];

/** Arm & leg segment lengths for the IK solver. */
export const LIMBS = { upper: LEN.upperArm, fore: LEN.foreArm, thigh: LEN.thigh, shin: LEN.shin };
