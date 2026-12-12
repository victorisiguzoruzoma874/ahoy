// Keyboard (and touch-fed) sea controls.
// Aboard your ship (SPEC "Controls"): W/S sail level, A/D steer (held), Q/E broadsides, Space bow gun,
//   F jump overboard. Sends `input` on change and at ~10 Hz; `fire` on key press.
// Overboard (seam 7): phase 'swimming' — W/A/S/D swim camera-relative (`swim` on change and ~10 Hz, zero when idle),
//   F climbs when `you.swimmer.canClimb`; R returns to your ship while swimming/boarding. Q/E/Space and ship `input`
//   are never sent while you have a swimmer (a captain in the water must not steer the ship from the sea).
// Never binds 1–5, X, T, N, K, G, Enter or Esc (UI-owned). Ignores keys while a text field is focused; releases on blur.
// v4 Phase C (docs/v4-onboard-design.md §1.1, §3.3–3.4): V toggles External ⇄ On-board. In on-board view
//   (`onboard.walkKeys()`): WASD / arrows / the stick walk instead of sailing (Shift runs), except at the helm where
//   they sail and steer as before; F only performs the on-board prompt (keydown = press, keyup = release, for the
//   hold-type ammo crate); Q/E/Space are not sent while you work no post. The 10 Hz `input` stream runs only for the
//   helmsman at the wheel when the server sends deck data (older servers: unchanged).
// The touch controls call the public methods below, so keyboard and touch share one sender (no competing 10 Hz streams).
import { BOARDING, LAND, MAX_SAIL_LEVEL, type FireSide, type SailLevel } from '@ahoy/shared';
import type { Connection } from '../net/connection';
import type { Store } from '../state/store';
import { toggleAutoFire } from '../ui/autofire';

const SEND_INTERVAL_MS = 100;
const STEER_PORT = new Set(['KeyA', 'ArrowLeft']);
const STEER_STBD = new Set(['KeyD', 'ArrowRight']);
const FWD = new Set(['KeyW', 'ArrowUp']);
const BACK = new Set(['KeyS', 'ArrowDown']);
const MOVE_KEYS = new Set([...STEER_PORT, ...STEER_STBD, ...FWD, ...BACK]);
const RUN = new Set(['ShiftLeft', 'ShiftRight']);

/** v4 Phase C: what the on-board controller (world/onboard.ts) offers the keyboard / touch input. */
export interface OnboardInput {
  readonly view: 'external' | 'onboard';
  /** True: movement keys / stick walk the body (not sail / steer). */
  walkKeys(): boolean;
  /** Camera-relative walk intent, each −1..1. */
  setMove(fwd: number, right: number, run: boolean): void;
  setStick(x: number, y: number): void;
  toggle(): void;
  /** F / context button: down performs the prompt, up releases a hold (ammo crate). */
  press(down: boolean): void;
  blocksFire(): boolean;
  streamInput(): boolean;
}

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

const q2 = (v: number) => Math.round(v * 100) / 100;

/** What the player can do right now (drives the contextual touch buttons). */
export interface SeaContext {
  atSea: boolean;
  aboard: boolean;
  phase: 'swimming' | 'climbing' | 'boarding' | null;
  canJump: boolean;
  canClimb: boolean;
  canReturn: boolean;
  /** False while your swimmer is dead (hp 0) and waiting to respawn. */
  alive: boolean;
}

/** Camera-relative swim axes (forward / right) → world XZ direction, length ≤ 1. `f` = the input frame's forward. */
export function swimWorldVector(fwd: number, right: number, f: { x: number; z: number }): { dx: number; dz: number } {
  // Screen-right on the water plane = forward × up = (-f.z, f.x).
  let dx = f.x * fwd - f.z * right, dz = f.z * fwd + f.x * right;
  const l = Math.hypot(dx, dz);
  if (l > 1) { dx /= l; dz /= l; }
  return { dx, dz };
}

export class SailingInput {
  private held = new Set<string>();
  private seq = 0;
  private sail: SailLevel = 0;
  private keySteer = 0;
  private touchSteer = 0;
  private touchMove = { x: 0, y: 0 };
  private lastSent: { steer: number; sail: SailLevel } | null = null;
  private lastSwim: { dx: number; dz: number } | null = null;
  /** Back to Ship pressed: the server auto-walks/swims you home until you steer, so there is no local walk intent to predict. */
  private autoReturn = false;
  /** Ship id we seeded sail from (re-seed per voyage / ship). */
  private seededFor: string | null = null;
  private wasSea = false;
  private wasOverboard = false;
  /** v4 Phase C: set by world/index.ts once the on-board controller exists. */
  onboard: OnboardInput | null = null;
  /** Sea-to-land controller (onfoot.ts), set by world/index.ts: F asks it first so one prompt wins. */
  onFoot: { interact(): boolean; inputBlocked(): boolean; readonly state: string; readonly sprinting?: boolean } | null = null;
  /** Camera states (camera-states.ts): set by world/index.ts. `cycle` = C key / touch VIEW; `label` = current state. */
  camera: { cycle(): void; label(): string } | null = null;
  private wasWalking = false;

  /** `cameraForward` = horizontal camera look direction (unit XZ), for camera-relative swimming. */
  constructor(private store: Store, private net: Connection, private cameraForward: () => { x: number; z: number }) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.release);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.release(); });
    // Focusing a text field (e.g. chat) mid-turn must not leave the helm stuck turning.
    document.addEventListener('focusin', (e) => { if (isEditable(e.target as Element | null)) this.release(); });
    window.setInterval(this.tick, SEND_INTERVAL_MS);
    store.subscribe(this.onStore);
  }

  private atSea(): boolean { return this.store.mode === 'sea'; }
  private swimmer() { return this.store.snapshot?.you?.swimmer ?? null; }
  /** Alive and in the water. A dead swimmer stays in you.swimmer (phase 'swimming', hp 0) until respawn — no controls then. */
  private swimming(): boolean { const s = this.swimmer(); return s?.phase === 'swimming' && s.hp > 0; }

  get context(): SeaContext {
    const you = this.store.snapshot?.you ?? null;
    const sw = you?.swimmer ?? null;
    const alive = !sw || sw.hp > 0;
    const atSea = this.atSea() && !!you;
    const ship = you ? this.store.snapshot?.ships.find((s) => s.id === you.shipId) : undefined;
    return {
      atSea,
      aboard: atSea && !sw,
      phase: sw?.phase ?? null,
      canJump: atSea && !sw && !ship?.sinking,
      canClimb: atSea && alive && sw?.phase === 'swimming' && sw.canClimb === true,
      canReturn: atSea && alive && (sw?.phase === 'swimming' || sw?.phase === 'boarding'),
      alive,
    };
  }

  private onStore = (): void => {
    const sea = this.atSea();
    if (sea !== this.wasSea) {
      this.wasSea = sea;
      this.held.clear();
      this.keySteer = 0;
      this.touchSteer = 0;
      this.touchMove = { x: 0, y: 0 };
      this.lastSent = null;
      this.lastSwim = null;
      if (!sea) this.seededFor = null;
    }
    const you = this.store.snapshot?.you;
    if (!sea || !you) return;
    const overboard = !!you.swimmer;
    if (overboard !== this.wasOverboard) {
      this.wasOverboard = overboard;
      this.lastSwim = null;
      this.lastSent = null;
      if (!overboard) { this.keySteer = 0; this.updateSteer(); }
    }
    const ship = this.store.snapshot?.ships.find((s) => s.id === you.shipId);
    if (!ship) return;
    // Seed once per voyage from the server's sail; while not at the helm (or overboard) keep mirroring it, so taking
    // the helm starts from the ship's real setting. At the helm, local state is authoritative (the echo lags).
    if (this.seededFor !== you.shipId || you.station !== 'helm' || overboard) {
      this.seededFor = you.shipId;
      this.sail = ship.sail;
      if (this.lastSent) this.lastSent = { ...this.lastSent, sail: this.sail };
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!this.atSea() || isEditable(document.activeElement)) return;
    const c = e.code;
    const overboard = !!this.swimmer();
    // V toggles the on-deck view; while overboard it is the dive key, handled by ui/dive.ts.
    if (c === 'KeyV') { if (!e.repeat && !overboard) this.onboard?.toggle(); return; }
    if (RUN.has(c)) { this.held.add(c); if (this.walking()) this.updateWalk(); return; }
    if (MOVE_KEYS.has(c)) {
      const fresh = !this.held.has(c);
      this.held.add(c);
      e.preventDefault();
      if (overboard) { if (this.swimming()) this.sendSwimIfChanged(); return; }
      if (this.walking()) { this.updateWalk(); return; }
      if (STEER_PORT.has(c) || STEER_STBD.has(c)) { this.updateSteer(); return; }
      // W/S: one sail step per press (not per auto-repeat).
      if (fresh && !e.repeat) this.sailStep(FWD.has(c) ? 1 : -1);
      return;
    }
    if (c === 'Space') e.preventDefault();
    if (e.repeat) return;
    if (c === 'KeyF' && !overboard && this.onboard?.view === 'onboard') { this.fKey = true; this.onboard.press(true); return; }
    switch (c) {
      case 'KeyQ': this.fire('port'); break;
      case 'KeyE': this.fire('starboard'); break;
      case 'Space': this.fire('bow'); break;
      case 'KeyF': this.primaryAction(); break;
      case 'KeyR': if (this.onFoot?.state !== 'on_foot') this.returnToShip(); break; // on foot R belongs to combat (reload); reboard is a prompt
      default: return;
    }
  };

  private fKey = false;

  private onKeyUp = (e: KeyboardEvent): void => {
    // Always process releases (even while typing) so held steering/swimming can't get stuck.
    if (e.code === 'KeyF' && this.fKey) { this.fKey = false; this.onboard?.press(false); }
    if (this.held.delete(e.code)) this.onHeldChanged();
    if (e.code === 'Space' && this.atSea() && !isEditable(document.activeElement)) e.preventDefault();
  };

  private release = (): void => {
    if (this.held.size === 0 && this.keySteer === 0) return;
    this.held.clear();
    this.onHeldChanged();
  };

  private onHeldChanged(): void {
    if (this.swimmer()) { if (this.swimming()) this.sendSwimIfChanged(); }
    else if (this.walking()) this.updateWalk();
    else this.updateSteer();
  }

  // ───────── Walking on deck (v4 Phase C) ─────────

  /** Movement keys walk the body right now (on-board view, not at the wheel). */
  private walking(): boolean { return !!this.onboard && !this.swimmer() && this.onboard.walkKeys(); }

  private updateWalk(): void {
    let fwd = 0, right = 0, run = false;
    for (const k of this.held) {
      if (FWD.has(k)) fwd += 1; if (BACK.has(k)) fwd -= 1;
      if (STEER_STBD.has(k)) right += 1; if (STEER_PORT.has(k)) right -= 1;
      if (RUN.has(k)) run = true;
    }
    this.onboard?.setMove(Math.max(-1, Math.min(1, fwd)), Math.max(-1, Math.min(1, right)), run);
  }

  /** Walk ⇄ sail hand-over (leaving / taking the helm, toggling the view): no stuck rudder, no stuck walk. */
  private syncWalkMode(): void {
    const w = this.walking();
    if (w === this.wasWalking) return;
    this.wasWalking = w;
    if (w) {
      this.keySteer = 0; this.touchSteer = 0;
      if (this.lastSent && this.lastSent.steer !== 0 && this.streams()) this.send();
      this.updateWalk();
      this.onboard?.setStick(this.touchMove.x, this.touchMove.y);
    } else {
      this.onboard?.setMove(0, 0, false);
      this.onboard?.setStick(0, 0);
      this.updateSteer();
    }
  }

  /** Whether the 10 Hz ship `input` stream runs (always on older servers). */
  private streams(): boolean { return this.onboard ? this.onboard.streamInput() : true; }

  private updateSteer(): void {
    let port = false, stbd = false;
    for (const k of this.held) { if (STEER_PORT.has(k)) port = true; if (STEER_STBD.has(k)) stbd = true; }
    this.keySteer = (stbd ? 1 : 0) - (port ? 1 : 0);
    this.sendIfChanged();
  }

  private get steer(): number { return this.keySteer !== 0 ? this.keySteer : this.touchSteer; }

  private sendIfChanged(): void {
    if (this.swimmer() || this.walking()) return;
    if (!this.lastSent || this.lastSent.steer !== this.steer || this.lastSent.sail !== this.sail) this.send();
  }

  private send(): void {
    if (!this.atSea() || this.swimmer()) return;
    const steer = this.steer;
    this.lastSent = { steer, sail: this.sail };
    this.net.send({ t: 'input', seq: ++this.seq, steer, sail: this.sail });
  }

  // ───────── Swimming ─────────

  /** Swim axes from the keys, else the touch stick: forward / right, each −1..1. */
  private swimAxes(): { fwd: number; right: number } {
    if (this.onFoot?.inputBlocked()) return { fwd: 0, right: 0 }; // dialogue / merchant open: stand still, keys stay held
    let fwd = 0, right = 0;
    for (const k of this.held) {
      if (FWD.has(k)) fwd += 1; if (BACK.has(k)) fwd -= 1;
      if (STEER_STBD.has(k)) right += 1; if (STEER_PORT.has(k)) right -= 1;
    }
    fwd = Math.max(-1, Math.min(1, fwd)); right = Math.max(-1, Math.min(1, right));
    if (fwd === 0 && right === 0) { fwd = this.touchMove.y; right = this.touchMove.x; }
    return { fwd, right };
  }

  /** Your on-foot walk intent for local prediction (world/walk-predict.ts): the exact direction this client sends in
   *  `swim`, at the server's speed (sprint ashore = LAND.sprintSpeed). Null when not walking ashore. */
  ownWalkIntent(): { dx: number; dz: number; speed: number } | null {
    if (!this.atSea() || !this.swimming() || this.onFoot?.state !== 'on_foot') return null;
    const v = this.swimVector();
    // Auto-return with no steering: the server moves you, so draw you like any moving figure (walk pose, facing, no slide).
    if (this.autoReturn && v.dx === 0 && v.dz === 0) return null;
    return { dx: v.dx, dz: v.dz, speed: this.onFoot.sprinting ? LAND.sprintSpeed : BOARDING.swimSpeed };
  }

  /** Swim input (keys or stick) is held: the swimming camera keeps its input frame latched (camera.ts). */
  get swimSteering(): boolean {
    if (!this.swimming()) return false;
    const a = this.swimAxes();
    return a.fwd !== 0 || a.right !== 0;
  }

  /** Desired swim direction in world XZ (camera-relative keys, else the touch stick), length ≤ 1. */
  private swimVector(): { dx: number; dz: number } {
    const { fwd, right } = this.swimAxes();
    if (fwd === 0 && right === 0) return { dx: 0, dz: 0 };
    const v = swimWorldVector(fwd, right, this.cameraForward());
    return { dx: q2(v.dx), dz: q2(v.dz) };
  }

  private sendSwimIfChanged(): void {
    const v = this.swimVector();
    const l = this.lastSwim;
    if (!l || Math.abs(l.dx - v.dx) > 0.04 || Math.abs(l.dz - v.dz) > 0.04 || ((v.dx === 0 && v.dz === 0) !== (l.dx === 0 && l.dz === 0))) this.sendSwim(v);
  }

  private sendSwim(v = this.swimVector()): void {
    if (!this.atSea() || !this.swimming()) return;
    this.lastSwim = v;
    this.net.send({ t: 'swim', dx: v.dx, dz: v.dz });
  }

  private tick = (): void => {
    if (!this.atSea() || !this.store.snapshot?.you) return;
    const sw = this.swimmer();
    if (this.autoReturn && !this.swimming()) this.autoReturn = false;
    this.syncWalkMode();
    if (!sw) { if (this.streams() && !this.walking()) this.send(); }
    else if (sw.phase === 'swimming') this.sendSwim();
    // climbing / boarding: nothing continuous (boarding actions are UI-owned).
  };

  // ───────── Public actions (keyboard + touch) ─────────

  /** Sail one level up (+1) or down (-1). Ignored overboard. */
  sailStep(d: 1 | -1): void {
    if (!this.atSea() || this.swimmer() || this.walking()) return;
    const l = Math.max(0, Math.min(MAX_SAIL_LEVEL, this.sail + d)) as SailLevel;
    if (l === this.sail) return;
    this.sail = l;
    this.sendIfChanged();
  }

  /** Spec §4: NPC auto-fire ON/OFF (touch AUTO button; the G key lives in ui/index.ts). */
  toggleAutoFire(): void { toggleAutoFire(this.store, this.net); }

  fire(side: FireSide): void {
    if (!this.atSea() || this.swimmer() || !this.store.snapshot?.you) return;
    if (this.onboard?.blocksFire()) return;
    this.net.send({ t: 'fire', side });
  }

  /** F: jump overboard when aboard; climb when swimming within reach of an enemy hull. On-board view: the prompt. */
  primaryAction(): void {
    const ctx = this.context;
    if (ctx.aboard && this.onboard?.view === 'onboard') { this.onboard.press(true); return; }
    // One winner (spec §19): go ashore / climb aboard / any registered interactable beats the legacy jump and climb.
    if (this.onFoot?.interact()) return;
    if (ctx.canJump) {
      // Let go of the wheel first so the ship doesn't keep turning without you.
      this.keySteer = 0; this.touchSteer = 0;
      if (this.lastSent && this.lastSent.steer !== 0) this.send();
      this.net.send({ t: 'jump_overboard' });
    } else if (ctx.canClimb) this.net.send({ t: 'climb' });
  }

  /** R: head back to your ship while swimming / boarding. */
  returnToShip(): void {
    if (this.context.canReturn) { this.autoReturn = this.swimming(); this.net.send({ t: 'return_to_ship' }); }
  }

  /** Touch: analog steer -1..1 (aboard). */
  setTouchSteer(v: number): void {
    const s = Math.abs(v) < 0.15 ? 0 : Math.round(Math.max(-1, Math.min(1, v)) * 20) / 20;
    if (s === this.touchSteer) return;
    this.touchSteer = s;
    this.sendIfChanged();
  }

  /** Touch: stick vector (x = right, y = forward/up on screen), each -1..1. Steers aboard, swims overboard. */
  setTouchStick(x: number, y: number): void {
    this.touchMove = { x: Math.abs(x) < 0.12 ? 0 : q2(x), y: Math.abs(y) < 0.12 ? 0 : q2(y) };
    if (this.swimmer()) { if (this.swimming()) this.sendSwimIfChanged(); }
    else if (this.walking()) this.onboard!.setStick(this.touchMove.x, this.touchMove.y);
    else this.setTouchSteer(x);
  }

  /** Locally-held sail level (for the world to show immediate feedback on the own ship). */
  get localSail(): SailLevel { return this.sail; }
  /** The steer the server was last sent (−1..1), for local helm prediction (world/helm-predict.ts). */
  get sentSteer(): number { return this.lastSent?.steer ?? 0; }
  get atHelm(): boolean { const y = this.store.snapshot?.you; return y?.station === 'helm' && !y.swimmer && (!y.deck || y.deck.spot !== null); }
}
