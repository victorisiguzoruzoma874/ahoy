// Client-side combat glue. The integrator creates one CombatClient per session and calls:
//   onResult(r)      for each CombatResult from the server        onEvents(evs)   for each CombatEvent batch
//   onEnemies(views) for each EnemyView snapshot in interest      update(dt, t)  every frame
// and mounts `enemies.group` in the scene and `hud.el` over the canvas (if a `project` function is given).
// On-foot input reaches `controller` through handleCombatKey / handleCombatPointer (ahoy-eb's setCombatHandler).
import { weaponDef, type WeaponId, type WeaponDef, type CombatEvent, type SwingEvent, type CombatIntent, type CombatResult, type EnemyView, type WeaponFamily } from '@ahoy/shared';
import type { Character } from './characters';
import type { Quality } from '../state/store';
import { addHitFeedback, attackClip, newFx, propOf, reactionClip, stepFx, timeScale } from './combat-anim';
import { CombatController, SHEATHE_AFTER_SEC, installCombat } from './combat-input';
import { CombatHud, hudItems, type Project } from './combat-hud';
import { EnemyViews } from './enemies-view';
import { shakeFalloff } from './hushwater-fight';

export interface CombatClientOpts {
  quality: Quality; /** The local player id (a getter, since it is unknown until the welcome message). */ localId: string | (() => string);
  send(i: CombatIntent): void;
  /** The local player's figure (null when not rendered). */
  local(): Character | null;
  /** Position and aim of the on-foot walker, 0 = +Z, + toward +X. */
  walker(): { x: number; z: number; facing: number } | null;
  /** Aim override (camera forward), if better than facing. */
  aim?(): number | null;
  active(): boolean;
  /** 'deck' while walking the ship's deck (fewer keys, no mouse attack). */
  mode?(): 'island' | 'deck';
  tiers(): Partial<Record<WeaponFamily, number>>;
  found?(): WeaponId[];
  equipped?(): string | undefined;
  groundY?(x: number, z: number): number;
  project?: Project;
  onDenied?(reason: string): void;
}

/** Seconds the figure keeps its weapon after combat stops being possible (see update). */
const CARRY_GRACE_SEC = 2.5;
export class CombatClient {
  readonly enemies: EnemyViews;
  readonly controller: CombatController;
  readonly fx = newFx();
  readonly hud: CombatHud | null;
  /** Other players' figures (swimmer / deck body), so their swings can be played. Set by the mount. */
  remoteChar: ((playerId: string) => Character | null) | null = null;
  /** A melee attack clip just started on a figure (the local player's predicted swing, or a remote player's swing): the slash trail hooks in here. */
  onAttackClip?: (ch: Character, w: WeaponDef, comboIndex: number, clip: { pose: string; sec: number }) => void;
  /** A gun shot leaves a figure's gun now (the local player's press, or a validated remote shot): the muzzle flash hooks here. */
  onShot?: (ch: Character, w: WeaponDef) => void;
  /** Remote fighters with a weapon out: seconds until it goes back in the sheath. */
  private remoteDrawn = new Map<string, number>();
  /** Mirror of the combo chain, for the slash colour only (the controller keeps the authoritative one privately). */
  private chain = { at: -9, i: -1, clock: 0 };
  private nextChain(w: WeaponDef): number {
    const c = this.chain, live = c.clock - c.at <= w.comboWindowSec + w.attackInterval + 0.15 && c.i >= 0 && c.i < w.comboLength - 1;
    c.i = live ? c.i + 1 : 0; c.at = c.clock; return c.i;
  }
  constructor(private o: CombatClientOpts) {
    this.enemies = new EnemyViews(o.quality, o.groundY);
    this.enemies.viewer = () => o.walker();
    this.enemies.attackerPos = (id) => { const me = typeof o.localId === 'function' ? o.localId() : o.localId; if (id === me) return o.walker(); const p = this.remoteChar?.(id)?.root.position; return p ? { x: p.x, z: p.z } : null; };   // blood and stagger go away from whoever struck
    this.enemies.onShake = (amp, x, z) => { const w = o.walker(); this.fx.shake = Math.max(this.fx.shake, Math.min(0.8, amp * (w ? shakeFalloff(Math.hypot(w.x - x, w.z - z)) : 1))); };   // Killer Croc slams and footsteps
    this.hud = o.project && typeof document !== 'undefined' ? new CombatHud() : null;
    this.controller = installCombat({
      send: o.send,
      aim: () => o.aim?.() ?? o.walker()?.facing ?? null,
      active: o.active, mode: o.mode, tiers: o.tiers, found: o.found, equipped: o.equipped,
      playClip: (c) => {
        const l = o.local(); l?.play(c.pose, c.sec, c.hold);
        const w = this.controller.weapon ? weaponDef(this.controller.weapon) : null;
        if (l && w && this.onAttackClip && w.kind === 'melee') this.onAttackClip(l, w, this.nextChain(w), c);
        if (l && w && w.kind === 'ranged') {
          this.onShot?.(l, w);
          // The shot's punch reaches the camera: the long gun kicks harder than the pistol.
          this.fx.shake = Math.max(this.fx.shake, w.family === 'rifle' ? 0.34 : 0.2);
        }
      },
      stopClip: () => o.local()?.stopPlay(),
      setStance: (s) => { const l = o.local(); if (!l) return; if (s) l.play(s, 3600, true); else l.stopPlay(); },
      setWeaponProp: (w) => { const l = o.local(); if (l) { const pr = propOf(w); if (pr) l.setWeapon(pr); l.setCarry(pr); } },
      clearWeaponProp: () => o.local()?.setCarry(null),
      setDrawn: (d) => o.local()?.setDrawn(d),
      denied: (r) => o.onDenied?.(r),
    });
    this.controller.sync();
  }
  onResult(r: CombatResult): void { this.controller.onResult(r); }
  onEnemies(views: readonly EnemyView[]): void { this.enemies.sync(views); }
  onEvents(evs: readonly CombatEvent[]): void {
    const me = typeof this.o.localId === 'function' ? this.o.localId() : this.o.localId;
    for (const ev of evs) {
      this.enemies.onEvent(ev);
      if (ev.t === 'combat_swing') { this.onSwing(ev); continue; }
      if (ev.t !== 'combat_hit') continue;
      const victimIsMe = ev.targetId === me;
      const pos = victimIsMe ? this.o.walker() : this.enemies.position(ev.targetId);
      if (pos) addHitFeedback(this.fx, ev, pos, ev.attackerId === me, victimIsMe);
      if (victimIsMe) { const r = reactionClip(ev); if (r && !r.hold) this.o.local()?.play(r.pose, r.sec); }
      else if (ev.attackerId !== me && ev.targetKind === 'enemy') { /* ally hit: enemy reaction already played */ }
    }
  }
  /** A validated swing from the server. Everyone but the swinger plays it (the swinger already predicted theirs). */
  private onSwing(ev: SwingEvent): void {
    const me = typeof this.o.localId === 'function' ? this.o.localId() : this.o.localId;
    if (ev.playerId === me) return;
    const def = weaponDef(ev.weapon); const ch = this.remoteChar?.(ev.playerId); if (!def || !ch) return;
    ch.setCarry(propOf(def)); ch.setDrawn(true);
    const clip = attackClip(def, ev.comboIndex);
    ch.play(clip.pose, clip.sec, clip.hold);
    this.onAttackClip?.(ch, def, ev.comboIndex, clip);
    if (def.kind === 'ranged') this.onShot?.(ch, def);
    this.remoteDrawn.set(ev.playerId, SHEATHE_AFTER_SEC);
  }
  /** Put remote fighters' weapons away a few seconds after their last swing. */
  stepRemote(dt: number): void {
    for (const [id, left] of this.remoteDrawn) {
      if (left - dt > 0) { this.remoteDrawn.set(id, left - dt); continue; }
      this.remoteDrawn.delete(id); this.remoteChar?.(id)?.setDrawn(false);
    }
  }
  /**
   * World angle (0 = +Z, positive toward +X) the local body should face while a gun is out, so the muzzle points where the shot goes; null when no
   * gun is out. The figure only follows it while standing still (a walking body keeps turning with its movement).
   */
  aimFacing(): number | null {
    const id = this.controller.weapon, def = id ? weaponDef(id) : null;
    if (!def || def.kind !== 'ranged' || !this.controller.drawn || !this.o.active()) return null;
    return this.o.aim?.() ?? null;
  }
  /** Screen shake amount 0..1 for the camera owner to apply. */
  get shake(): number { return this.fx.shake; }
  private carryGrace = 0;
  update(dt: number, t: number, project?: Project): void {
    this.chain.clock += dt;
    this.controller.sync();
    // The figure can appear (or be rebuilt) after the weapon was chosen: keep its carried weapon in step every frame.
    const l = this.o.local(), wid = this.controller.weapon;
    if (l) {
      // The weapon is dropped from the figure only when fighting has been impossible for CARRY_GRACE_SEC: a momentary 'not active' (hit overlay, a prompt, a state change mid-fight) must not
      // make the sword vanish from the hand while the swing clip is still playing.
      if (this.o.active()) this.carryGrace = CARRY_GRACE_SEC; else this.carryGrace = Math.max(0, this.carryGrace - dt);
      const def = wid ? weaponDef(wid) : null; l.setCarry(def && (this.o.active() || this.carryGrace > 0 || !!l.playing?.()) ? propOf(def) : null);
    }
    const scaled = dt * timeScale(this.fx);
    this.controller.step(dt);
    this.enemies.update(scaled, t);
    stepFx(this.fx, dt);
    const p = project ?? this.o.project;
    if (this.hud && p) this.hud.render(hudItems(this.fx, this.enemies.views(), (id) => this.enemies.position(id), p));
  }
  dispose(): void { this.enemies.dispose(); this.hud?.dispose(); }
}
