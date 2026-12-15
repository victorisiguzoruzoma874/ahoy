// Swimmers & boarders (W1, K2): the character kit's pirates in their own look & faction colors. Poses by phase:
//   swimming  — treading water upright (idle) or front-crawl along the movement direction (moving)
//   climbing  — clinging to the target hull side, hand-over-hand, rising toward the gunwale
//   boarding  — standing on the target ship's deck (rides its bob/roll), working when you have an action running
// Each gets a compact name + hp label; your own swimmer gets a gold ring, the kit's gold rim light and a gold label.
// Positions are interpolated like ships; leaving/entering interest range fades (W5).
import * as THREE from 'three';
import { BOARDING, defaultLook, type FactionId, type SwimmerPublic } from '@ahoy/shared';
import { footSink, standNormal, standY } from './footing';
import { GroundFx, contactStrength, footSurface } from './ground-fx';
import { GaitState, type Locomotion } from './characters/locomotion';
import type { Quality } from '../state/store';
import { CHARACTER_HEIGHT, createCharacter, type Character } from './characters';
import { createCrewCharacter } from './characters/model-character';
import { FadeState } from './fade';
import type { Labels } from './labels';
import { PALETTE } from './palette';
import type { ShipVisual } from './ships';
import { waveHeight } from './waves';
import { OwnWalkPredictor, type WalkIntent } from './walk-predict';
import { cavePush, limitClimb, lowRockAhead, pushOutOfStructures } from '@ahoy/shared';
import { clearPlayer, publishPlayer, pushOutOfAnimals } from './animal-solids';

const SNAP_DIST = 40;
/** Climb: feet height below the waterline at the start, and below the deck at the end (hands reach the gunwale). */
const CLIMB_FEET_START = -1.25;
const CLIMB_FEET_BELOW_DECK = 2.0;
/** The kit's climb pose expects the hull face ~0.3 m ahead of the root. */
const CLIMB_STANDOFF = 0.3;

type SwimPose = 'tread' | 'swim' | 'climb' | 'board' | 'work' | 'walk' | 'run' | 'idle';

function hashId(id: string): number { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0; return Math.abs(h); }
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

/** Look for a swimmer: the snapshot's packed look, or a deterministic default while servers/snapshots lack it. */
export function swimmerLook(s: Pick<SwimmerPublic, 'playerId' | 'look'>): number {
  return typeof s.look === 'number' && s.look > 0 ? s.look : defaultLook(s.playerId);
}

let ringGeo: THREE.RingGeometry | null = null;

// ───────── Figure ─────────

export class SwimmerFigure {
  readonly root = new THREE.Group();
  private char: Character;
  private ring: THREE.Mesh | null = null;
  private ringMat: THREE.MeshBasicMaterial | null = null;
  private fade = 1;
  private own = false;
  /** Height above the root of the label anchor. */
  labelY = CHARACTER_HEIGHT + 0.55;

  /** `ownModel`: the local player's own on-foot figure wears the 'player-captain' model; remote swimmers keep their faction model. */
  constructor(faction: FactionId, readonly look: number, readonly quality: Quality, readonly ownModel = false) {
    this.char = ownModel
      ? createCharacter({ look, role: 'crew', owner: faction, quality, unarmedIdle: true, mocap: true, referenceId: 'player-captain', own: true })
      : createCrewCharacter({ look, role: 'crew', owner: faction, quality });
    this.root.add(this.char.root);
  }

  /** Terrain-walking input for the character (distance-driven gait, ground-planted feet); null = in-place animation. */
  setLocomotion(l: Locomotion | null): void { this.char.setLocomotion?.(l); }

  /** Start a hop (ashore); false when it cannot start. */
  jump(): boolean { return this.char.jump?.() ?? false; }
  jumpLift(): number { return this.char.jumpLift?.() ?? 0; }

  /** The underlying procedural character (combat plays one-shot clips on it). */
  character(): Character { return this.char; }

  setOwn(on: boolean): void {
    if (on !== this.own) { this.own = on; this.char.setOwn(on); }
    if (on && !this.ring) {
      if (!ringGeo) ringGeo = new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2);
      this.ringMat = new THREE.MeshBasicMaterial({ color: PALETTE.ownHighlight, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      this.ring = new THREE.Mesh(ringGeo, this.ringMat);
      this.ring.scale.setScalar(1.6);
      this.ring.renderOrder = 3;
      this.root.add(this.ring);
    } else if (!on && this.ring) {
      this.ring.removeFromParent();
      this.ringMat?.dispose();
      this.ring = null; this.ringMat = null;
    }
  }

  setFade(a: number): void {
    if (a === this.fade) return;
    this.fade = a;
    this.char.setFade(a);
  }

  /**
   * Animate one frame. The root is placed by the layer: at the water surface for tread/swim, at the feet on deck for
   * board/work, and at the feet against the hull (facing it) for climb.
   */
  animate(pose: SwimPose, t: number, dt: number): void {
    this.char.setPose(pose);
    this.char.update(dt, t);
    let ringY = 0.1;
    if (pose === 'swim') this.labelY = 1.15;
    else if (pose === 'tread') this.labelY = 1.5;
    else { this.labelY = CHARACTER_HEIGHT + 0.55; ringY = 0.06; }
    if (this.ring && this.ringMat) {
      this.ring.position.y = ringY;
      this.ring.visible = pose !== 'climb';
      this.ringMat.opacity = (0.45 + 0.3 * Math.sin(t * 4)) * this.fade;
    }
  }

  dispose(): void {
    this.setOwn(false);
    this.char.dispose();
    this.root.removeFromParent();
  }
}

// ───────── Layer ─────────

/** What the swimmer layer needs to know about a ship (interpolated pose + visual). */
export interface ShipRef { vis: ShipVisual; x: number; z: number; heading: number }

interface Entry {
  fig: SwimmerFigure;
  data: SwimmerPublic;
  faction: FactionId;
  fade: FadeState;
  phaseSince: number;
  facing: number;
  speed: number;
  lastX: number; lastZ: number;
  world: THREE.Vector3;
  /** Smoothed height of the figure's root (ground when ashore, minus depth when diving, else the wave). */
  y: number;
  /** Ashore or diving last frame (the height is smoothed instead of snapped). */
  special: boolean;
  /** Walking ashore: distance-driven gait, locomotion input for the figure, turn rate, hysteresis for "moving". */
  gait: GaitState;
  loco: Locomotion;
  /** Root frame the loco.groundAt sampler reads (world x, z, facing, root height). */
  cell: { x: number; z: number; f: number; y: number };
  prevFacing: number;
  moving: boolean;
  /** Cached ground normal under the figure and where it was sampled. */
  nrm: { x: number; y: number; z: number; sx: number; sz: number };
}

/** How fast (1/s) the figure's height follows the ground / the dive depth. */
const HEIGHT_RATE = 9;

export interface SwimmerContext {
  t: number; dt: number; now: number;
  /** Interpolation factor between previous and current snapshot (0..1+). */
  alpha: number;
  intervalSec: number;
  ship: (id: string) => ShipRef | null;
  /** Graphics quality for the figures (character-kit LOD). Defaults to 'medium' when not provided. */
  quality?: Quality;
  myPlayerId: string | null;
  myFaction: string | null;
  /** True if you are running a boarding action (own figure shows the work pose). */
  ownWorking: boolean;
  /** Skip the fade-in (first snapshot after a reset). */
  instant: boolean;
  /** Your own walk input while on foot ashore (world/walk-predict.ts); null/absent = no local prediction. */
  ownWalk?: WalkIntent | null;
  /** Face this world angle while standing nearly still (a gun is out: the body squares up to where it shoots). */
  ownFaceAim?: number | null;
  /** Your own entry in the newest snapshot (the list above may be an older, interpolated one). */
  ownLatest?: SwimmerPublic | null;
  /** How far the newest snapshot lags real time for the input round trip (s); walk prediction lead. */
  ownLeadSec?: number;
  /** Camera position when the caller has it (else the layer learns it from the renderer): gates footprints and blobs by distance. */
  camera?: { x: number; y: number; z: number };
}

/** Own figure turns toward the held direction at this rate (1/s): fast, but eased, so it never snaps. */
const OWN_TURN_RATE = 14;
/** How fast a standing body squares up to its aim while a gun is out (1/s). */
const AIM_TURN_RATE = 14;

export class SwimmerLayer {
  private entries = new Map<string, Entry>();
  private tmp = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private predict = new OwnWalkPredictor();
  /** Contact shadows, footprints, dust and splashes for walkers ashore (ground-fx.ts), rebuilt when the quality changes. */
  private fx: GroundFx | null = null;
  private camPos = new THREE.Vector3(NaN, 0, 0);
  private camProbe: THREE.Mesh | null = null;

  constructor(private scene: THREE.Scene, private labels: Labels) {}

  /** World position of a swimmer (for effects / camera). */
  pos(playerId: string): THREE.Vector3 | null {
    const e = this.entries.get(playerId);
    return e ? e.world : null;
  }

  /** Your own swimmer's character (for combat animation), when it is shown. */
  ownCharacter(playerId: string | null): Character | null {
    if (!playerId) return null;
    const e = this.entries.get(playerId);
    return e && e.fade.dir >= 0 ? e.fig.character() : null;
  }

  /** Own swimmer world pose for the camera, or null when you are aboard your ship. */
  own(playerId: string | null): { x: number; y: number; z: number; phase: SwimmerPublic['phase'] } | null {
    if (!playerId) return null;
    const e = this.entries.get(playerId);
    if (!e || e.fade.dir < 0) return null;
    return { x: e.world.x, y: e.world.y, z: e.world.z, phase: e.data.phase };
  }

  update(list: SwimmerPublic[], prev: Map<string, SwimmerPublic>, c: SwimmerContext): void {
    const seen = new Set<string>();
    // Walking ashore, your own figure is predicted from the newest snapshot, so it must be in the list even when the
    // interpolated (older) one doesn't have it yet.
    const ownNew = c.ownWalk && c.ownLatest && c.ownLatest.phase === 'swimming' ? c.ownLatest : null;
    if (ownNew && !list.some(x => x.playerId === ownNew.playerId)) list = [...list, ownNew];
    for (let s of list) {
      if (ownNew && s.playerId === ownNew.playerId) s = ownNew;
      seen.add(s.playerId);
      let e = this.entries.get(s.playerId);
      const look = swimmerLook(s);
      const quality = c.quality ?? 'medium';
      const ownModel = s.playerId === c.myPlayerId;
      // Rebuilt when who it is changes: the own figure wears the captain model, so it must be rebuilt if `own` flips.
      if (e && (e.faction !== s.faction || e.fig.look !== look || e.fig.quality !== quality || e.fig.ownModel !== ownModel)) { this.remove(s.playerId); e = undefined; }
      if (!e) {
        const fig = new SwimmerFigure(s.faction, look, quality, ownModel);
        fig.root.userData.keepInCave = true; // still drawn while the island is hidden inside a cave (caves.ts)
        this.scene.add(fig.root);
        const cell = { x: s.x, z: s.z, f: 0, y: 0 };
        const loco: Locomotion = {
          speed: 0, phase: 0, stride: 1, yawRate: 0, sink: 0,
          // Ground height under a root-local point, relative to the figure's own root height.
          groundAt: (lx, lz) => {
            const cs = Math.cos(cell.f), sn = Math.sin(cell.f);
            return standY(cell.x + lx * cs + lz * sn, cell.z - lx * sn + lz * cs) - cell.y;
          },
        };
        e = {
          fig, data: s, faction: s.faction, fade: new FadeState(c.instant), phaseSince: c.now, facing: 0, speed: 0,
          lastX: s.x, lastZ: s.z, world: new THREE.Vector3(s.x, 0, s.z), y: 0, special: false,
          gait: new GaitState(), loco, cell, prevFacing: 0, moving: false, nrm: { x: 0, y: 1, z: 0, sx: NaN, sz: NaN },
        };
        this.entries.set(s.playerId, e);
      }
      e.fade.dir = 1;
      if (e.data.phase !== s.phase) e.phaseSince = c.now;
      e.data = s;
      const p = prev.get(s.playerId);
      let x = s.x, z = s.z;
      const walk = s.playerId === c.myPlayerId && s.phase === 'swimming' ? c.ownWalk ?? null : null;
      if (walk) {
        // Your own walker ashore: predicted locally, reconciled to the server (walk-predict.ts).
        const lead = c.ownLeadSec ?? Math.min(1, c.alpha) * c.intervalSec + c.intervalSec;
        const q = this.predict.step(s, lead, walk, c.dt, (px, pz) => {
          const r = pushOutOfStructures(px, pz, 0.5), k = cavePush(r.x, r.z, 0.5);
          // Animals are solid: you cannot walk through them (then the walls again, so an animal never shoves you into a house).
          const a = pushOutOfAnimals(k.x, k.z, 0.5);
          if (!a.hit) return { x: k.x, z: k.z };
          const r2 = pushOutOfStructures(a.x, a.z, 0.5), k2 = cavePush(r2.x, r2.z, 0.5);
          return { x: k2.x, z: k2.z };
        }, limitClimb);
        x = q.x; z = q.z;
        publishPlayer(x, z);
        const len = Math.hypot(walk.dx, walk.dz);
        // Low rocks are no obstacle (shared HOP_MAX_H): walking at one makes the figure hop it (the Jump.fbx clip), no button needed.
        if (len > 1e-6 && this.predict.speed > 0.8 && e.fig.jumpLift() === 0 && lowRockAhead(x, z, walk.dx, walk.dz, 0.5 + this.predict.speed * 0.3)) e.fig.jump();
        const v = walk.sprint !== undefined ? this.predict.speed : len > 1e-6 ? walk.speed * Math.min(1, len) : 0;
        e.speed += (v - e.speed) * (1 - Math.exp(-c.dt * 12));
        if (len > 1e-6) e.facing += wrap(Math.atan2(walk.dx, walk.dz) - e.facing) * (1 - Math.exp(-c.dt * OWN_TURN_RATE));
        if (c.ownFaceAim != null && e.speed < 0.6) e.facing += wrap(c.ownFaceAim - e.facing) * (1 - Math.exp(-c.dt * AIM_TURN_RATE));
      } else if (s.playerId === c.myPlayerId) { this.predict.reset(); clearPlayer(); }
      if (walk) { /* position, speed and facing come from the prediction above */ }
      else if (p && Math.hypot(s.x - p.x, s.z - p.z) < SNAP_DIST) {
        const a = Math.min(1, c.alpha);
        x = lerp(p.x, s.x, a); z = lerp(p.z, s.z, a);
        const v = Math.hypot(s.x - p.x, s.z - p.z) / Math.max(0.04, c.intervalSec);
        e.speed += (v - e.speed) * (1 - Math.exp(-c.dt * 6));
        if (v > 0.25) e.facing += wrap(Math.atan2(s.x - p.x, s.z - p.z) - e.facing) * (1 - Math.exp(-c.dt * 5));
      } else e.speed *= Math.exp(-c.dt * 4);
      e.lastX = x; e.lastZ = z;
      this.place(e, x, z, c);
    }
    for (const [id, e] of this.entries) {
      if (seen.has(id)) continue;
      // Left the snapshot (out of range, back aboard, or died): keep treading where it was while fading out.
      e.fade.dir = -1;
      e.speed *= Math.exp(-c.dt * 4);
      this.place(e, e.lastX, e.lastZ, c);
      if (e.fade.gone) this.remove(id);
    }
    this.fx?.update(c.dt, this.scene);
  }

  private place(e: Entry, x: number, z: number, c: SwimmerContext): void {
    const fade = e.fade.step(c.dt);
    const s = e.data;
    const own = s.playerId === c.myPlayerId;
    const fig = e.fig;
    fig.setOwn(own);
    fig.setFade(e.fade.eased);
    const ref = s.targetShipId ? c.ship(s.targetShipId) : null;
    const root = fig.root;
    if ((s.phase === 'climbing' || s.phase === 'boarding') && ref && e.fade.dir > 0) {
      const v = ref.vis;
      v.root.updateMatrixWorld(true);
      const h = ref.heading;
      // Swimmer offset in ship-local coordinates (inverse of rotation.y = heading).
      const dx = x - ref.x, dz = z - ref.z;
      let lx = dx * Math.cos(h) - dz * Math.sin(h);
      let lz = dx * Math.sin(h) + dz * Math.cos(h);
      let ly: number, faceLocal: number;
      if (s.phase === 'climbing') {
        const side = lx >= 0 ? 1 : -1;
        lz = Math.max(-v.length * 0.36, Math.min(v.length * 0.36, lz));
        lx = side * (v.halfBeamAt(lz) + CLIMB_STANDOFF);
        const dur = BOARDING.climbSec / (s.faction === 'tide_reavers' ? BOARDING.reaverRate : 1);
        // Re-sync the local climb clock to the server's remaining time (fixes climbers first seen mid-climb).
        if (s.climbRemainingSec > 0) {
          const serverSince = c.now - Math.max(0, dur - s.climbRemainingSec) * 1000;
          if (Math.abs(serverSince - e.phaseSince) > 300) e.phaseSince = serverSince;
        }
        const p = Math.min(1, (c.now - e.phaseSince) / 1000 / dur);
        ly = lerp(CLIMB_FEET_START, v.deckAt(lz) - CLIMB_FEET_BELOW_DECK, p);
        faceLocal = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      } else {
        // Boarding: the server snaps the boarder to the ship centre; spread boarders over the deck by id.
        const hsh = hashId(s.playerId);
        lz = (((hsh % 7) / 6) - 0.5) * v.length * 0.5;
        lx = ((((hsh >> 3) % 5) / 4) - 0.5) * v.halfBeamAt(lz) * 1.1;
        ly = v.deckAt(lz);
        faceLocal = ((hsh >> 6) % 628) / 100;
      }
      this.tmp.set(lx, ly, lz);
      v.body.localToWorld(this.tmp);
      root.position.copy(this.tmp);
      v.body.getWorldQuaternion(this.q);
      this.e.set(0, faceLocal, 0);
      root.quaternion.copy(this.q).multiply(new THREE.Quaternion().setFromEuler(this.e));
      const pose: SwimPose = s.phase === 'climbing' ? 'climb' : own && c.ownWorking ? 'work' : 'board';
      fig.animate(pose, c.t, c.dt);
    } else {
      // Height: the wave on the surface, the ground when ashore (standing), minus the depth when diving.
      const special = !!s.ashore || !!s.diving;
      const target = s.ashore ? standY(x, z) : s.diving ? -(s.depth ?? 0) : waveHeight(x, z, c.t);
      const rate = special || e.special ? HEIGHT_RATE : 60;
      e.y = fade < 0.02 && !special ? target : e.y + (target - e.y) * (1 - Math.exp(-c.dt * rate));
      e.special = special;
      root.position.set(x, e.y + (s.ashore ? fig.jumpLift() : 0), z);   // a hop lifts the body clear of the ground (visual only)
      root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, e.facing);
      const swimming = s.phase === 'swimming';
      // Hysteresis: starts moving above 0.7 m/s, stops below 0.4, so a creeping speed doesn't flicker the pose.
      e.moving = swimming && (e.moving ? e.speed > (s.ashore ? 0.4 : 0.6) : e.speed > (s.ashore ? 0.7 : 0.6));
      const moving = e.moving;
      let pose: SwimPose = s.ashore ? (moving ? 'walk' : 'idle') : moving ? 'swim' : 'tread';
      if (s.ashore && swimming) {
        pose = this.walkAshore(e, x, z, moving, c);
      } else {
        fig.setLocomotion(null);
        e.gait.reset();
      }
      fig.animate(pose, c.t, c.dt);
    }
    e.world.copy(root.position);
    if ((s.phase === 'swimming' || !ref) && !(s.phase === 'climbing' || s.phase === 'boarding')) e.world.y = s.ashore || s.diving ? e.y : waveHeight(x, z, c.t);

    // Label (compact): name + hp bar.
    const kind = own ? 'own' : c.myFaction && s.faction === c.myFaction ? 'ally' : 'enemy';
    if (fade > 0.05) {
      this.tmp.set(0, fig.labelY, 0);
      root.localToWorld(this.tmp);
      this.labels.upsert(`w:${s.playerId}`, this.tmp, {
        text: s.name, hp: s.maxHp > 0 ? s.hp / s.maxHp : null, kind, maxDist: own ? 2000 : 260, small: true, alpha: e.fade.eased,
      });
    } else this.labels.remove(`w:${s.playerId}`);
  }

  /** Walking ashore: advance the gait by distance, hand the figure its terrain input, leave footfall effects and a contact shadow. */
  private walkAshore(e: Entry, x: number, z: number, moving: boolean, c: SwimmerContext): SwimPose {
    const fig = e.fig, dt = c.dt;
    const fx = this.ensureFx(c.quality ?? 'medium', c.camera);
    const cell = e.cell;
    cell.x = x; cell.z = z; cell.f = e.facing; cell.y = e.y;
    // Turn rate (smoothed) from the facing change.
    const yr = dt > 1e-4 ? wrap(e.facing - e.prevFacing) / dt : 0;
    e.prevFacing = e.facing;
    const L = e.loco;
    L.yawRate += (Math.max(-12, Math.min(12, yr)) - L.yawRate) * (1 - Math.exp(-dt * 10));
    const v = moving ? e.speed : 0;
    const hit = e.gait.update(v, dt);
    L.speed = e.speed; L.phase = e.gait.phase; L.stride = e.gait.stride;
    const gy = standY(x, z);
    L.sink = footSink(x, z, gy);
    fig.setLocomotion(L);
    // Distance to the camera gates the extras (only near figures leave marks; far ones keep just a faint blob).
    const dist = Number.isFinite(this.camPos.x) ? Math.hypot(x - this.camPos.x, gy - this.camPos.y, z - this.camPos.z) : 0;
    const fade = e.fade.eased;
    if (hit && fade > 0.5) {
      const cs = Math.cos(e.facing), sn = Math.sin(e.facing);
      for (const side of [1, -1] as const) {
        if (!(hit & (side > 0 ? 1 : 2))) continue;
        const lx = side * 0.12, lz = 0.12;
        const fxp = x + lx * cs + lz * sn, fzp = z - lx * sn + lz * cs;
        const fy = standY(fxp, fzp);
        fx.footfall(fxp, fy, fzp, e.facing, side, footSurface(fy), e.speed, dist, [e.nrm.x, e.nrm.y, e.nrm.z]);
      }
    }
    const str = contactStrength(fx.quality, dist) * fade * (1 - Math.max(0, Math.min(1, (-gy - 0.05) / 0.35)));
    if (str > 0.01 && gy > -0.4) {
      const n = e.nrm;
      if (!(Math.hypot(x - n.sx, z - n.sz) < 0.35)) {   // refresh the cached normal when the figure has moved
        if (dist < 60) standNormal(x, z, n); else { n.x = 0; n.y = 1; n.z = 0; }
        n.sx = x; n.sz = z;
      }
      fx.shadow(x, Math.max(gy, e.y), z, n.x, n.y, n.z, 1, str);
    }
    return moving ? (e.gait.kind === 'run' ? 'run' : 'walk') : 'idle';
  }

  private ensureFx(q: Quality, cam?: { x: number; y: number; z: number }): GroundFx {
    if (this.fx && this.fx.quality !== q) this.disposeFx();
    if (!this.fx) {
      this.fx = new GroundFx(this.scene, q);
      // The renderer tells us the camera each frame (SwimmerContext has none): a degenerate, invisible probe mesh.
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      const m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
      const probe = new THREE.Mesh(g, m);
      probe.frustumCulled = false; probe.userData.skipAutoShadow = true; probe.userData.keepInCave = true;
      probe.onBeforeRender = (_r, _s, camera) => { camera.getWorldPosition(this.camPos); };
      this.scene.add(probe);
      this.camProbe = probe;
    }
    if (cam) this.camPos.set(cam.x, cam.y, cam.z);
    return this.fx;
  }

  private disposeFx(): void {
    this.fx?.dispose(); this.fx = null;
    if (this.camProbe) {
      this.camProbe.removeFromParent();
      this.camProbe.geometry.dispose();
      (this.camProbe.material as THREE.Material).dispose();
      this.camProbe = null;
    }
  }

  private remove(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.fig.dispose();
    this.entries.delete(id);
    this.labels.remove(`w:${id}`);
  }

  clear(): void { for (const id of [...this.entries.keys()]) this.remove(id); this.predict.reset(); this.disposeFx(); }
}
