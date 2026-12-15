// A hostile island tiger drawn for the combat layer (EnemyViews): the same model and clips as the roaming tigers of old (tigers.ts TigerRig) but driven by the SERVER's
// enemy (archetype 'tiger', combat/enemies.ts TIGER_TUNING). It implements the slice of Character that EnemyViews uses, plus `drive()` and `telegraph()` (as WolfFigure):
//   idle / return   the tiger clips for the ground speed (stand, walk, trot, gallop);   alert   a roar;
//   bite / lunge    the same head-rear + snap and crouch + spring poses as the wolves (wolfAttackPose);   stagger   a flinch;   dead   rolls onto its side.
// The model loads lazily (the shared tiger asset); until then, and in tests with no fetch, the figure is an empty group.
import * as THREE from 'three';
import type { AiState } from '@ahoy/shared';
import type { Pose } from './characters';
import type { Quality } from '../state/store';
import { TigerRig, loadFurAsset, loadTigerAsset, type FurAsset, type TigerAsset } from './tigers';
import { wolfAttackPose } from './wolf-figure';

export interface TigerDrive { state: AiState; vel: number; groundY: number; attackId?: string; windup?: number }
const smooth = (x: number): number => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

export class TigerFigure {
  readonly root = new THREE.Group();
  readonly height = 1.1;
  rig: TigerRig | null = null;
  private drive_: TigerDrive = { state: 'idle', vel: 0, groundY: 0 };
  private attack: { id: string; windup: number; t: number } | null = null;
  private dying = -1; private flinch = 0; private flash = 0; private clock = 0; private disposed = false;
  private readonly mats: THREE.MeshStandardMaterial[] = [];
  readonly look = { pitch: 0, forward: 0, up: 0, crouch: 0, roll: 0, phase: 'none' as string };

  constructor(private seed = 0, private quality: Quality = 'medium', assets?: { tiger: Promise<TigerAsset | null>; fur?: Promise<FurAsset | null> }) {
    this.root.name = 'tiger';
    void this.load(assets);
  }
  private async load(assets?: { tiger: Promise<TigerAsset | null>; fur?: Promise<FurAsset | null> }): Promise<void> {
    if (!assets && typeof window === 'undefined') return;
    const a = await (assets ? assets.tiger : loadTigerAsset());
    if (this.disposed || !a) return;
    this.build(a);
    if (this.quality === 'high') { const f = await (assets ? assets.fur ?? Promise.resolve(null) : loadFurAsset()); if (!this.disposed && f && this.rig) { this.rig.attachFur(f); this.rig.setFurVisible(true); } }
  }
  /** Attach the model (also called directly by tests). */
  build(a: TigerAsset): void {
    const rig = new TigerRig(a, this.seed, this.quality === 'high');
    this.root.add(rig.root);
    rig.root.traverse(o => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m && (o as THREE.Mesh).isMesh && 'emissive' in m && !this.mats.includes(m)) this.mats.push(m); });
    this.rig = rig;
  }

  // ───────── the slice of Character that EnemyViews uses ─────────
  setWeapon(): void { /* no prop */ }
  play(pose: Pose, _sec = 0, _hold = false): void { if (pose === 'fall') { if (this.dying < 0) this.dying = 0; this.attack = null; } else if (pose === 'stagger' && this.dying < 0) { this.flinch = 0.5; this.attack = null; } }
  stopPlay(): void { this.dying = -1; this.attack = null; this.flinch = 0; }
  playing(): Pose | null { return this.dying >= 0 ? 'fall' : this.flinch > 0 ? 'stagger' : this.attack ? 'slash' : null; }
  setPose(): void { /* none */ }
  setFlash(v: number): void { this.flash = v; }
  drive(d: TigerDrive): void { this.drive_ = d; }
  telegraph(id: string, windup: number): void { if (this.dying < 0) this.attack = { id, windup: Math.max(0.15, windup), t: 0 }; }

  update(dt: number, _t: number): void {
    if (this.disposed) return;
    dt = Math.min(0.1, Math.max(0, dt)); this.clock += dt;
    const d = this.drive_;
    let pitch = 0, fwd = 0, up = 0, crouch = 0, roll = 0, roar = false, speed = d.vel, phase = 'none';
    if (this.dying >= 0) { this.dying += dt; const k = smooth(this.dying / 0.8); roll = 1.5 * k; up = -0.12 * k; crouch = 0.3 * k; speed = 0; phase = 'dead'; }
    else if (this.attack) {
      const a = this.attack; a.t += dt;
      const p = wolfAttackPose(a.id, a.windup, a.t); phase = p.phase;
      if (p.phase === 'done') this.attack = null; else { pitch = p.pitch; fwd = p.forward; up = p.up; crouch = p.crouch; if (p.phase === 'windup') speed = 0; }
    } else if (this.flinch > 0) { this.flinch = Math.max(0, this.flinch - dt); const k = this.flinch / 0.5; pitch = 0.3 * Math.sin(k * Math.PI); roll = Math.sin(this.clock * 50) * 0.06 * k; speed = 0; phase = 'stagger'; }
    else if (d.state === 'alert') { roar = true; speed = 0; pitch = 0.1; phase = 'alert'; }
    else if (d.state === 'attack') speed = 0;
    Object.assign(this.look, { pitch, forward: fwd, up, crouch, roll, phase });
    const rig = this.rig;
    if (rig) {
      rig.setMotion(speed, roar, crouch);
      rig.animate(dt);
      rig.root.position.set(0, up - crouch * 0.2, fwd * 1.4); rig.root.rotation.x = -(pitch - crouch * 0.18); rig.root.rotation.z = roll;
      const f = this.flash > 0 ? 1 : 0;
      for (const m of this.mats) { m.emissive.setRGB(this.flash * 6 * f, this.flash * 6 * f, this.flash * 6 * f); m.emissiveIntensity = f; }
    }
  }
  dispose(): void { this.disposed = true; this.rig?.dispose(); this.rig = null; this.root.removeFromParent(); }
}
