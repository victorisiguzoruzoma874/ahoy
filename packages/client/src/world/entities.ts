// Sea-mode entity sync: creates/updates/removes meshes keyed by id from store.snapshot / prevSnapshot,
// interpolating ~one snapshot interval behind (lerped positions, shortest-arc headings) and extrapolating
// projectiles ballistically in the same delayed timebase.
// Snapshots are interest-managed (W5): entities that drop out of the snapshot fade + sink out over FADE_SEC (ships
// keep coasting on their last heading/speed meanwhile), and newly appearing ones fade in. An id that comes back
// while fading out simply fades back in — never a duplicate. Swimmers/boarders (W1) and sabotage visuals live here too.
import { FIXED_QUALITY } from './quality';
import * as THREE from 'three';
import {
  CANNON, FLOOD, SHIP_CLASSES, SNAPSHOT_RATE, STATION_SPOTS, atmosphereAt, hourOf, talkContext, wrapAngle,
  type ChestPublic, type ExtractionPublic, type MerchantPublic, type ProjectilePublic, type SabotagePublic, type ShipPublic,
  type SwimmerPublic, type WreckPublic,
} from '@ahoy/shared';
import type { Quality, Snapshot, Store } from '../state/store';
/** Ships within this distance (m) of the view have talking crews. */
const DECK_EARSHOT = 70;
import { CrewBudget, DeckCrew, merchantCrewSpecs, shipCrewSpecs, type CrewBudgetEntry, type DrivePose } from './crew';
import { DeckProps } from './deck-props';
import type { EffectsLookup, Effects, ShipPose } from './effects';
import { FadeState } from './fade';
import { HullDamage, listRoll, sailTatter, type HullDamageHost } from './hull-damage';
import type { Labels } from './labels';
import { ExtractionVisual, ChestVisual, WreckVisual } from './props';
import { ShipVisual, lookFor } from './ships';
import { MooringLayer } from './mooring';
import { PALETTE } from './palette';
import type { Character } from './characters';
import { SwimmerLayer, type ShipRef } from './swimmers';
import { SharkAttackLayer, type HullObstacle, type MarineHunters } from './shark-attack';
import { SeizeLayer } from './seize-layer';
import { bracket } from '../state/snap-clock';
import { HelmPredictor, modelTurnRate } from './helm-predict';

const SNAP_DIST = 60; // m — larger jumps between snapshots are teleports (spawn / relocation), not motion
const MAX_PROJECTILES = 256;
/** How fast (1/s) a hull's turn heel follows the turn rate. */
const HEEL_RATE = 3.5;
/** Sabotage particle emitters only run for ships this close to the camera focus (m). */
const SABOTAGE_FX_DIST = 520;

function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function lerpAngle(a: number, b: number, t: number) { return a + wrapAngle(b - a) * t; }
function hashId(id: string): number { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0; return h; }

interface Pose { x: number; z: number; heading: number }

function interp<T extends { x: number; z: number; heading: number }>(prev: T | undefined, cur: T, a: number): Pose {
  if (!prev || Math.hypot(cur.x - prev.x, cur.z - prev.z) > SNAP_DIST) return { x: cur.x, z: cur.z, heading: cur.heading };
  return { x: lerp(prev.x, cur.x, a), z: lerp(prev.z, cur.z, a), heading: lerpAngle(prev.heading, cur.heading, a) };
}

interface ShipEntity {
  vis: ShipVisual; key: string; sinkStart: number | null; pose: Pose & { speed: number }; data: ShipPublic; fade: FadeState;
  crew: DeckCrew; crewFor: ShipPublic | null; dmg: HullDamage;
  /** The hull HullDamage was built for (vis.damageHost changes once when a Blender model attaches). */
  dmgHost: HullDamageHost;
  /** v4 Phase C: this frame's raw turn heel and list (rad), split for the on-board camera. */
  turnHeel: number; list: number;
  /** Eased turn heel (rad): a hull leans into a turn over a moment instead of stepping with each snapshot. */
  heelSm: number;
  /** v4 Phase C (lane C3): ammo crate / cargo hatch / food store meshes + patch markers. Player ships only. */
  props: DeckProps | null;
}

/** v4 Phase C: remote deck walkers are interpolated over one deck_pos interval (DECK.posHz = 5 → 200 ms). The window
 *  follows the measured gap between this walker's updates (+10 %), so jittered packets glide instead of stop-start. */
const WALK_INTERP_SEC = 0.2;
const WALK_INTERP_MIN = 0.12, WALK_INTERP_MAX = 0.4;
/** A remote figure counts as walking (walk cycle) for this long after its pos last changed. */
const WALK_HOLD_SEC = 0.35;
interface WalkInterp { fx: number; fz: number; fyaw: number; tx: number; tz: number; tyaw: number; t0: number; lastMove: number; dur: number }
interface MerchantEntity { vis: ShipVisual; pose: Pose; fade: FadeState; crew: DeckCrew }

/** Figures on a merchant ship (client-generated). */
const MERCHANT_CREW = 3;
interface PropEntity<V, D> { vis: V; data: D; fade: FadeState }

/** Per-snapshot id → entity lookup, rebuilt only when the snapshot object changes. */
class IndexCache {
  private ref: Snapshot | null = null;
  ships = new Map<string, ShipPublic>();
  merchants = new Map<string, MerchantPublic>();
  projectiles = new Map<number, ProjectilePublic>();
  swimmers = new Map<string, SwimmerPublic>();
  get(s: Snapshot | null): this {
    if (s === this.ref) return this;
    this.ref = s;
    this.ships.clear(); this.merchants.clear(); this.projectiles.clear(); this.swimmers.clear();
    if (s) {
      for (const x of s.ships ?? []) this.ships.set(x.id, x);
      for (const x of s.merchants ?? []) this.merchants.set(x.id, x);
      for (const x of s.projectiles ?? []) this.projectiles.set(x.id, x);
      for (const x of s.swimmers ?? []) this.swimmers.set(x.playerId, x);
    }
    return this;
  }
}

const NO_SABOTAGE: SabotagePublic[] = [];

export class EntityManager implements EffectsLookup {
  private ships = new Map<string, ShipEntity>();
  private merchants = new Map<string, MerchantEntity>();
  private chests = new Map<string, PropEntity<ChestVisual, ChestPublic>>();
  private wrecks = new Map<string, PropEntity<WreckVisual, WreckPublic>>();
  private zones = new Map<string, PropEntity<ExtractionVisual, ExtractionPublic>>();
  private swimmers: SwimmerLayer;
  /** Spec §1: sharks hunting swimmers who stayed overboard too long. */
  private sharks: SharkAttackLayer;
  /** Perfect-centre SABOTAGE: boarding parties taking ships (ShipPublic.seize). */
  private seizes: SeizeLayer;
  /** Mooring lines, fenders, gangplanks and lanterns for ships tied up at a pier (world/mooring.ts). */
  private mooring: MooringLayer;
  private balls: THREE.InstancedMesh;
  private prevIdx = new IndexCache();
  private m4 = new THREE.Matrix4();
  private v3 = new THREE.Vector3();
  private w1 = new THREE.Vector3();
  private w2 = new THREE.Vector3();
  private interval = 1000 / SNAPSHOT_RATE;
  /** First update after a reset: everything already in range appears without fading in. */
  private fresh = true;
  private focus = new THREE.Vector3();
  /** Interpolation factor between prevSnapshot (0) and snapshot (1). */
  alpha = 1;
  ownShipId: string | null = null;
  private myPlayerId: string | null = null;
  /** The steer last sent to the server while you hold the helm (input.sentSteer), else null: own-ship heading
   *  prediction (world/helm-predict.ts). */
  ownSteer: number | null = null;
  private helm = new HelmPredictor();
  /** RTT + render delay (s): how long a sent steer takes to show in the interpolated stream. */
  private helmLatency = 0.3;
  /** Locally-held sail level for the own ship while at the helm (instant W/S feedback), else null. */
  sailOverride: number | null = null;
  /** Your on-foot walk intent this frame (input.ownWalkIntent), for local walk prediction in the swimmer layer. */
  ownWalk: { dx: number; dz: number; speed: number; sprint?: boolean; cargo?: number; hunger?: number } | null = null;
  /** World angle your body should face while a gun is out and you stand still (combat-client aimFacing), so the muzzle points where the shot goes. */
  ownFaceAim: number | null = null;
  private crewBudget = new CrewBudget();
  private budgetEntries: CrewBudgetEntry[] = [];
  /** v4 Phase C: the own body's predicted deck pose (world/onboard.ts), or null = place it from the snapshot. */
  ownDrive: DrivePose | null = null;
  /** v4 Phase C: hide the own figure (first-person on-board camera). */
  ownHidden = false;
  /** v4 Phase C: you are in on-board view (patch markers show on your own ship). Set by world/index.ts. */
  ownOnboard = false;
  private walkInterp = new Map<string, WalkInterp>();
  private walkSeen = new Set<string>();

  constructor(private scene: THREE.Scene, private labels: Labels, private fx: () => Effects) {
    const g = new THREE.SphereGeometry(0.42, 8, 6);
    const m = new THREE.MeshLambertMaterial({ color: PALETTE.metal });
    this.balls = new THREE.InstancedMesh(g, m, MAX_PROJECTILES);
    this.balls.count = 0;
    this.balls.frustumCulled = false;
    scene.add(this.balls);
    this.swimmers = new SwimmerLayer(scene, labels);
    this.sharks = new SharkAttackLayer();
    this.seizes = new SeizeLayer(scene);
    this.mooring = new MooringLayer(scene);
  }

  /** The marine renderer draws the hunting sharks' bodies (world/fish.ts). */
  setMarine(m: MarineHunters): void { this.sharks.setMarine(m); }

  /** Current smoothed snapshot interval (ms) — also used to delay event effects. */
  get delayMs(): number { return this.interval; }

  // ───────── EffectsLookup ─────────
  shipPose(id: string): ShipPose | null {
    const e = this.ships.get(id);
    return e ? { x: e.pose.x, z: e.pose.z, heading: e.pose.heading, shipClass: e.data.shipClass } : null;
  }
  chestPos(id: string): { x: number; z: number } | null {
    const c = this.chests.get(id);
    return c ? { x: c.vis.root.position.x, z: c.vis.root.position.z } : null;
  }
  swimmerPos(playerId: string): { x: number; z: number } | null {
    const p = this.swimmers.pos(playerId);
    return p ? { x: p.x, z: p.z } : null;
  }
  deckY(shipId: string): number | null {
    const e = this.ships.get(shipId);
    return e ? e.vis.body.position.y + e.vis.deckAt(0) : null;
  }

  /** Interpolated own-ship pose for the camera (no wave bob). */
  ownPose(): (Pose & { length: number; sinking: boolean }) | null {
    if (!this.ownShipId) return null;
    const e = this.ships.get(this.ownShipId);
    return e ? { ...e.pose, length: e.vis.length, sinking: e.data.sinking } : null;
  }

  /** v4 Phase C: the own ship's visual + tilt split for the on-board camera / walker. */
  ownDeck(): { vis: ShipVisual; data: ShipPublic; heading: number; turnHeel: number; list: number } | null {
    if (!this.ownShipId) return null;
    const e = this.ships.get(this.ownShipId);
    if (!e || e.fade.dir < 0) return null;
    return { vis: e.vis, data: e.data, heading: e.pose.heading, turnHeel: e.turnHeel, list: e.list };
  }

  /** v4 Phase C: your own deck figure's current ship-local pose (null when not aboard / not built yet). */
  ownFigurePose(): ReturnType<DeckCrew['figurePose']> {
    if (!this.ownShipId || !this.myPlayerId) return null;
    return this.ships.get(this.ownShipId)?.crew.figurePose(this.myPlayerId) ?? null;
  }

  /** Your own swimmer/walker figure (combat plays clips on it), or null when not shown. */
  ownCharacter(): Character | null { return this.myPlayerId ? this.characterOf(this.myPlayerId) : null; }

  /** Any human's figure: their swimmer/walker ashore, else their body on a ship's deck (combat clips play on it). */
  characterOf(playerId: string): Character | null {
    const sw = this.swimmers.ownCharacter(playerId);
    if (sw) return sw;
    for (const e of this.ships.values()) { const c = e.crew.character(playerId); if (c) return c; }
    return null;
  }

  /** Your swimmer / boarder world position, when you are overboard. */
  ownSwimmerPose(): { x: number; y: number; z: number; phase: SwimmerPublic['phase'] } | null {
    return this.swimmers.own(this.myPlayerId);
  }

  update(store: Store, now: number, t: number, dt: number, focus?: THREE.Vector3): void {
    const latest = store.snapshot;
    if (!latest) { this.clear(); return; }
    if (focus) this.focus.copy(focus);
    // Moving things (ships, merchants, swimmers, cannonballs) are drawn at the smooth render clock between the two
    // snapshots that bracket it (state/snap-clock.ts), not from packet arrival times: network jitter no longer shows.
    // Everything else (you, chests, wrecks, zones) reads the newest snapshot.
    const pair = store.clock.synced ? bracket(store.history, store.clock.renderTime(now)) : null;
    const snap = pair?.cur ?? latest;
    const prev = pair ? pair.prev : store.prevSnapshot;
    if (pair && pair.spanMs > 0) this.interval = pair.spanMs;
    else this.interval = store.clock.intervalMs;
    this.alpha = pair ? pair.alpha : 1;
    const a = prev ? this.alpha : 1;
    const pIdx = this.prevIdx.get(prev);
    this.ownShipId = latest.you?.shipId ?? null;
    this.helmLatency = (store.rttMs + store.clock.delayMs) / 1000;
    this.myPlayerId = store.playerId;
    const myFaction = store.profile?.faction ?? null;
    const fx = this.fx();

    this.syncShips(snap.ships ?? [], pIdx, a, now, t, dt, myFaction, fx);
    this.syncMerchants(snap.merchants ?? [], pIdx, a, t, dt);
    this.syncChests(latest.chests ?? [], t, dt);
    this.syncWrecks(latest.wrecks ?? [], t, dt);
    this.syncZones(latest.extractions ?? [], t, dt);
    this.syncProjectiles(snap.projectiles ?? [], prev ? prev.projectiles ?? [] : [], pIdx, fx);
    this.syncCrews(store, t, dt);
    const sw = latest.you?.swimmer;
    // Own walker prediction reconciles against the newest server position, `lead` = how far that lags real time
    // (its age on the smooth clock, ≤ one interval, + one interval for the input's trip), as before.
    const me = this.myPlayerId;
    const ownLatest = me ? (latest.swimmers ?? []).find(x => x.playerId === me) ?? null : null;
    const ivSec = store.clock.intervalMs / 1000;
    const age = store.clock.synced ? Math.max(0, Math.min(ivSec, (store.clock.serverNow(now) - latest.serverTime) / 1000)) : 0;
    this.swimmers.update(snap.swimmers ?? [], pIdx.swimmers, {
      t, dt, now, alpha: a, intervalSec: this.interval / 1000,
      ship: (id) => this.shipRef(id),
      myPlayerId: this.myPlayerId, myFaction,
      ownWorking: !!sw && sw.phase === 'boarding' && !!sw.actionKey,
      instant: this.fresh,
      ownWalk: this.ownWalk,
      ownFaceAim: this.ownFaceAim,
      ownLatest, ownLeadSec: age + ivSec,
    });
    this.sharks.update(snap.swimmers ?? [], id => this.swimmers.pos(id), dt, this.hulls());
    this.seizes.update(snap.ships ?? [], {
      t, dt, quality: FIXED_QUALITY, myPlayerId: this.myPlayerId, fx,
      // Ships fading out still count: a taken prize sinks out of view with its fallen crew on deck.
      ship: (id) => { const e = this.ships.get(id); return e ? { vis: e.vis, x: e.pose.x, z: e.pose.z, heading: e.pose.heading } : null; },
      factionOf: (id) => this.ships.get(id)?.data.faction ?? null,
    });
    this.fresh = false;
  }

  private hullBuf: HullObstacle[] = [];
  /** Hulls near the camera focus (ships and merchants) that sharks must swim round. */
  private hulls(): HullObstacle[] {
    const out = this.hullBuf; out.length = 0;
    const near = (x: number, z: number) => Math.hypot(x - this.focus.x, z - this.focus.z) < 220;
    for (const e of this.ships.values()) if (!e.data.sinking && near(e.pose.x, e.pose.z)) out.push({ x: e.pose.x, z: e.pose.z, heading: e.pose.heading, length: e.vis.length, beam: e.vis.beam });
    for (const m of this.merchants.values()) if (near(m.pose.x, m.pose.z)) out.push({ x: m.pose.x, z: m.pose.z, heading: m.pose.heading, length: m.vis.length, beam: m.vis.beam });
    return out;
  }

  private shipRef(id: string): ShipRef | null {
    const e = this.ships.get(id);
    if (!e || e.fade.dir < 0) return null;
    return { vis: e.vis, x: e.pose.x, z: e.pose.z, heading: e.pose.heading };
  }

  private syncShips(list: ShipPublic[], pIdx: IndexCache, a: number, now: number, t: number, dt: number, myFaction: string | null, fx: Effects): void {
    const seen = new Set<string>();
    const intervalSec = this.interval / 1000;
    for (const s of list) {
      seen.add(s.id);
      const key = `${s.shipClass}|${s.faction}|${s.shipDesign ?? 'classic'}`;
      let e = this.ships.get(s.id);
      if (e && e.key !== key) { this.removeShip(s.id); e = undefined; }
      const p = pIdx.ships.get(s.id);
      const pose = interp(p, s, a);
      if (!e) {
        const vis = ShipVisual.forClass(s.shipClass, lookFor(s.faction), s.shipDesign ?? 'classic');
        vis.setSail(s.sail, true);
        this.scene.add(vis.root);
        const instant = this.fresh || s.id === this.ownShipId;
        const crew = new DeckCrew(vis, SHIP_CLASSES[s.shipClass]?.crewCapacity ?? 3, STATION_SPOTS[s.shipClass]);
        // Deck props follow the class (a class change re-creates the entity: `key` includes the class).
        const props = s.isNpc ? null : new DeckProps(s.shipClass, vis.deck);
        e = { vis, key, sinkStart: null, pose: { ...pose, speed: s.speed }, data: s, fade: new FadeState(instant), crew, crewFor: null, dmg: new HullDamage(vis.damageHost), dmgHost: vis.damageHost, turnHeel: 0, list: 0, heelSm: 0, props };
        this.ships.set(s.id, e);
      }
      e.fade.dir = 1;
      e.data = s;
      e.pose = { ...pose, speed: p ? lerp(p.speed, s.speed, Math.min(1, a)) : s.speed };
      let angVel = p ? wrapAngle(s.heading - p.heading) / intervalSec : 0;
      if (s.id === this.ownShipId) {
        // Own ship: the hull answers the wheel immediately (heading only; see helm-predict.ts). The server ignores the
        // rudder while docked or sinking, so no lead then.
        const steer = this.ownSteer !== null && !s.docked && !s.sinking ? this.ownSteer : 0;
        const lead = this.helm.step(now / 1000, steer, modelTurnRate(s.shipClass, s.faction, s.sail), this.helmLatency, p ? angVel : null, dt);
        e.pose.heading = wrapAngle(e.pose.heading + lead);
        angVel += this.helm.leadRate;
      }
      this.animateShip(e, now, t, dt, angVel, myFaction, fx);
    }
    for (const [id, e] of this.ships) {
      if (seen.has(id)) continue;
      // Out of the snapshot. A ship that was already going down is just gone; anything else left interest range:
      // keep it coasting on its last heading while it fades and sinks out.
      if (e.sinkStart !== null && now - e.sinkStart > FLOOD.sinkRemoveDelay * 1000 * 0.6) { this.removeShip(id); continue; }
      e.fade.dir = -1;
      const f = e.pose;
      f.x += Math.sin(f.heading) * f.speed * dt;
      f.z += Math.cos(f.heading) * f.speed * dt;
      this.animateShip(e, now, t, dt, 0, myFaction, fx);
      if (e.fade.gone) this.removeShip(id);
    }
    this.mooring.sync(this.ships.values(), t, dt);
  }

  private animateShip(e: ShipEntity, now: number, t: number, dt: number, angVel: number, myFaction: string | null, fx: Effects): void {
    const s = e.data, pose = e.pose, vis = e.vis;
    const fade = e.fade.step(dt);
    const eased = e.fade.eased;
    if (s.sinking && e.sinkStart === null) e.sinkStart = now;
    const sinkP = e.sinkStart === null ? 0 : Math.min(1, (now - e.sinkStart) / (FLOOD.sinkRemoveDelay * 1000 * 0.92));
    const heelTarget = Math.max(-0.12, Math.min(0.12, angVel * Math.abs(pose.speed) * 0.012));
    e.heelSm += (heelTarget - e.heelSm) * (1 - Math.exp(-dt * HEEL_RATE));
    const heel = e.heelSm;

    // Fading in/out also sinks/raises the whole ship a few metres.
    vis.root.position.set(pose.x, -(1 - eased) * (2 + vis.length * 0.12), pose.z);
    vis.root.rotation.y = pose.heading;
    const own = s.id === this.ownShipId;
    vis.setSail(s.sinking ? 0 : own && this.sailOverride !== null ? this.sailOverride : s.sail);
    vis.setHighlight(own);
    // v4: list toward the flooded side, inside animate()'s roll so body and deck crew stay in sync (outside the turn clamp).
    e.turnHeel = heel;
    e.list = listRoll(s);
    vis.animate(t, dt, s.waterLevel, sinkP, heel + e.list);
    vis.setFade(eased);
    vis.setSailTatter(sailTatter(s));
    if (e.props) {
      // vis.deck sits outside the body's MaterialFader: the props fade themselves.
      e.props.setFade(eased);
      e.props.update(s, own && this.ownOnboard);
    }

    const leaving = e.fade.dir < 0;
    if (e.dmgHost !== vis.damageHost) {
      // The ship's model just loaded: rebuild the hole decals on the model's hull (holes re-sync from the snapshot).
      e.dmg.dispose();
      e.dmg = new HullDamage(vis.damageHost);
      e.dmgHost = vis.damageHost;
    }
    e.dmg.update(t, dt, s, fx, { fade: eased, fx: !leaving && Math.hypot(pose.x - this.focus.x, pose.z - this.focus.z) < SABOTAGE_FX_DIST });
    if (!s.sinking && !leaving) fx.wake(pose.x, pose.z, pose.heading, pose.speed, vis.length, vis.beam, dt);
    else if (s.sinking && sinkP < 0.95 && Math.random() < dt * 30 * fx.emitScale) fx.bubbles(pose.x, pose.z, vis.length * 0.3);

    const sab = s.sinking || leaving ? NO_SABOTAGE : s.sabotage ?? NO_SABOTAGE;
    vis.setHelmDamaged(sab.some((x) => x.kind === 'helm'), t);
    if (sab.length && Math.hypot(pose.x - this.focus.x, pose.z - this.focus.z) < SABOTAGE_FX_DIST) this.sabotageFx(e, sab, dt, fx);

    const kind = own ? 'own' : s.isNpc ? 'npc' : myFaction && s.faction === myFaction ? 'ally' : 'enemy';
    if (sinkP < 0.4 && fade > 0.05) {
      this.v3.set(pose.x, vis.mastTop + 3 + vis.body.position.y + vis.root.position.y, pose.z);
      this.labels.upsert(`s:${s.id}`, this.v3, {
        text: s.name, hp: s.maxHullHealth > 0 ? s.hullHealth / s.maxHullHealth : null, kind, maxDist: own ? 2000 : 520, alpha: eased,
      });
    } else this.labels.remove(`s:${s.id}`);
  }

  /** Continuous sabotage visuals, emitted at ship-local points transformed to world space. */
  private sabotageFx(e: ShipEntity, sab: SabotagePublic[], dt: number, fx: Effects): void {
    const vis = e.vis;
    vis.root.updateMatrixWorld(true);
    const world = (lx: number, ly: number, lz: number, out: THREE.Vector3) => vis.body.localToWorld(out.set(lx, ly, lz));
    const mast = vis.masts.reduce((m, x) => (x.top - x.base > m.top - m.base ? x : m), vis.masts[0]);
    for (const s of sab) {
      switch (s.kind) {
        case 'mast': case 'slow': {
          if (!mast) break;
          const y = mast.base + (mast.top - mast.base) * (s.kind === 'mast' ? 0.55 : 0.75);
          world(0, y, mast.z, this.w1);
          fx.mastSmoke(this.w1.x, this.w1.y, this.w1.z, dt, s.kind === 'slow');
          break;
        }
        case 'cannons': {
          const lz = (Math.random() - 0.5) * vis.length * 0.5;
          const side = Math.random() < 0.5 ? 1 : -1;
          world(side * vis.halfBeamAt(lz) * 1.05, vis.deckAt(lz) - 0.35, lz, this.w1);
          fx.gunSoot(this.w1.x, this.w1.y, this.w1.z, dt);
          break;
        }
        case 'disable_battery': {
          // Ship-local +X is port (see types.ts: rotation.y = heading maps +X to the port vector).
          let lx = 0, lz = vis.length * 0.42, ox = 0, oz = 1;
          if (s.side === 'port' || s.side === 'starboard') {
            const sign = s.side === 'port' ? 1 : -1;
            lz = (Math.random() - 0.5) * vis.length * 0.45;
            lx = sign * vis.halfBeamAt(lz);
            ox = sign; oz = 0;
          }
          world(lx, vis.deckAt(lz) - 0.3, lz, this.w1);
          world(lx + ox, vis.deckAt(lz) - 0.3, lz + oz, this.w2);
          fx.batterySparks(this.w1.x, this.w1.y, this.w1.z, this.w2.x - this.w1.x, this.w2.z - this.w1.z, dt);
          break;
        }
        case 'flood': {
          const lz = (Math.random() - 0.3) * vis.length * 0.4;
          const side = Math.random() < 0.5 ? 1 : -1;
          world(side * vis.halfBeamAt(lz) * 0.7, vis.deckAt(lz), lz, this.w1);
          world(side * vis.halfBeamAt(lz) * 0.7 + side, vis.deckAt(lz), lz, this.w2);
          fx.floodSpray(this.w1.x, this.w1.y, this.w1.z, this.w2.x - this.w1.x, this.w2.z - this.w1.z, dt);
          break;
        }
        case 'helm': {
          // The wheel indicator is a mesh (ShipVisual.setHelmDamaged); add an occasional spark.
          if (Math.random() < dt * 2 * fx.emitScale) {
            world(0, vis.helm.y, vis.helm.z, this.w1);
            fx.sparks(this.w1.x, this.w1.y, this.w1.z, 4, undefined, 2);
          }
          break;
        }
      }
    }
  }

  /**
   * Deck crews (K3): refresh crew lists when a ship's snapshot data changes, allot the quality budget by distance to
   * the camera focus, then animate the visible figures. Runs after ships/merchants have been posed this frame.
   */
  private syncCrews(store: Store, t: number, dt: number): void {
    const quality: Quality = FIXED_QUALITY;
    const you = store.snapshot?.you ?? null;
    const ownAboard = !!you && !you.swimmer;
    const entries = this.budgetEntries;
    entries.length = 0;
    for (const [id, e] of this.ships) {
      if (e.crewFor !== e.data) {
        const first = e.crewFor === null; // first crew list: no per-figure fade (the ship's own fade covers it)
        e.crewFor = e.data;
        e.crew.setSpecs(shipCrewSpecs(e.data, this.myPlayerId, ownAboard && you!.shipId === id), first);
      }
      entries.push({ id: `s:${id}`, dist: Math.hypot(e.pose.x - this.focus.x, e.pose.z - this.focus.z), own: id === this.ownShipId });
    }
    for (const [id, e] of this.merchants) entries.push({ id: `m:${id}`, dist: Math.hypot(e.pose.x - this.focus.x, e.pose.z - this.focus.z), own: false });
    const allot = this.crewBudget.allot(entries, quality);
    // Deck talk: the hands of ships within earshot chat, about the hour and the weather they are in.
    const ms = store.serverNow();
    const sky = ms != null ? atmosphereAt(ms) : null;
    const deckTalk = sky ? talkContext('deck', hourOf(sky), sky.rain, sky.storm) : null;
    const heard = (x: number, z: number) => deckTalk && Math.hypot(x - this.focus.x, z - this.focus.z) < DECK_EARSHOT ? deckTalk : null;
    this.walkSeen.clear();
    for (const [id, e] of this.ships) {
      this.driveWalkers(id, e, t, ownAboard && you!.shipId === id);
      // A ship being seized: the boarding fight (SeizeLayer) replaces its generated deck crew.
      const shown = e.data.seize || this.seizes.active(id) ? 0 : allot.get(`s:${id}`) ?? 0;
      e.crew.update({ t, dt, fade: e.fade.eased, shown, quality, talk: heard(e.pose.x, e.pose.z) });
    }
    for (const k of this.walkInterp.keys()) if (!this.walkSeen.has(k)) this.walkInterp.delete(k);
    for (const [id, e] of this.merchants) {
      e.crew.update({ t, dt, fade: e.fade.eased, shown: allot.get(`m:${id}`) ?? 0, quality, talk: heard(e.pose.x, e.pose.z) });
    }
  }

  /**
   * v4 Phase C: figures with a deck `pos` (walkers, quick-travellers, patch points, the ammo crate) are driven every
   * frame, interpolated over one deck_pos interval with shortest-arc yaw. The own body uses `ownDrive` (local
   * prediction) when set. Without pos (older server, muted walker) figures stay on their anchors as before.
   */
  private driveWalkers(shipId: string, e: ShipEntity, t: number, ownHere: boolean): void {
    const me = this.myPlayerId;
    if (ownHere && me) {
      if (this.ownDrive) e.crew.drive(me, { ...this.ownDrive, exact: true });
      e.crew.setHidden(this.ownHidden ? me : null);
    } else e.crew.setHidden(null);
    for (const c of e.data.crew ?? []) {
      if (!c.pos || (ownHere && c.id === me && this.ownDrive)) continue;
      const key = `${shipId}:${c.id}`;
      this.walkSeen.add(key);
      const [px, pz, pyaw] = c.pos;
      let w = this.walkInterp.get(key);
      if (!w) { w = { fx: px, fz: pz, fyaw: pyaw, tx: px, tz: pz, tyaw: pyaw, t0: t, lastMove: -Infinity, dur: WALK_INTERP_SEC }; this.walkInterp.set(key, w); }
      if (w.tx !== px || w.tz !== pz || w.tyaw !== pyaw) {
        const u = Math.min(1, (t - w.t0) / w.dur);
        w.fx = lerp(w.fx, w.tx, u); w.fz = lerp(w.fz, w.tz, u); w.fyaw = lerpAngle(w.fyaw, w.tyaw, u);
        // Only gaps while walking say anything about the update rate (a start after standing is just a long pause).
        const gap = t - w.t0;
        if (t - w.lastMove < WALK_HOLD_SEC && gap > 0) w.dur = Math.max(WALK_INTERP_MIN, Math.min(WALK_INTERP_MAX, w.dur * 0.7 + gap * 1.1 * 0.3));
        if (Math.hypot(px - w.tx, pz - w.tz) > 0.02) w.lastMove = t;
        w.tx = px; w.tz = pz; w.tyaw = pyaw; w.t0 = t;
      }
      const u = Math.min(1, (t - w.t0) / w.dur);
      const moving = t - w.lastMove < WALK_HOLD_SEC;
      // Standing at a patch point: hammering pose; at the crate / anywhere else: idle.
      const pose = c.station === 'repair' ? 'repair' as const : 'idle' as const;
      e.crew.drive(c.id, { x: lerp(w.fx, w.tx, u), z: lerp(w.fz, w.tz, u), yaw: lerpAngle(w.fyaw, w.tyaw, u), moving, pose });
    }
  }

  /** Harness/debug: figure placement on a ship's deck. */
  debugCrew(shipId: string): ReturnType<DeckCrew['debugFigures']> | null {
    return this.ships.get(shipId)?.crew.debugFigures() ?? this.merchants.get(shipId)?.crew.debugFigures() ?? null;
  }

  private removeShip(id: string): void {
    const e = this.ships.get(id);
    if (!e) return;
    e.crew.dispose();
    e.dmg.dispose();
    e.props?.dispose();
    e.vis.dispose();
    this.ships.delete(id);
    this.labels.remove(`s:${id}`);
  }

  private syncMerchants(list: MerchantPublic[], pIdx: IndexCache, a: number, t: number, dt: number): void {
    const seen = new Set<string>();
    for (const m of list) {
      seen.add(m.id);
      let e = this.merchants.get(m.id);
      if (!e) {
        const vis = ShipVisual.merchant();
        this.scene.add(vis.root);
        const crew = new DeckCrew(vis, MERCHANT_CREW);
        crew.setSpecs(merchantCrewSpecs(m.id), true);
        e = { vis, pose: { x: m.x, z: m.z, heading: m.heading }, fade: new FadeState(this.fresh), crew };
        this.merchants.set(m.id, e);
      }
      e.fade.dir = 1;
      e.pose = interp(pIdx.merchants.get(m.id), m, a);
      this.animateMerchant(m.id, e, t, dt);
    }
    for (const [id, e] of this.merchants) {
      if (seen.has(id)) continue;
      e.fade.dir = -1;
      this.animateMerchant(id, e, t, dt);
      if (e.fade.gone) { e.crew.dispose(); e.vis.dispose(); this.merchants.delete(id); this.labels.remove(`m:${id}`); }
    }
  }

  private animateMerchant(id: string, e: MerchantEntity, t: number, dt: number): void {
    e.fade.step(dt);
    const eased = e.fade.eased;
    e.vis.root.position.set(e.pose.x, -(1 - eased) * 4, e.pose.z);
    e.vis.root.rotation.y = e.pose.heading;
    e.vis.animate(t, dt, 0, 0, 0);
    e.vis.setFade(eased);
    this.v3.set(e.pose.x, e.vis.mastTop + 9, e.pose.z);
    if (eased > 0.05) this.labels.upsert(`m:${id}`, this.v3, { text: 'Merchant', hp: null, kind: 'merchant', maxDist: 900, alpha: eased });
    else this.labels.remove(`m:${id}`);
  }

  /** Shared fade-in/out bookkeeping for simple props (chests, wrecks, zones). */
  private syncProps<V extends { root: THREE.Object3D; setFade(a: number): void; dispose(): void }, D extends { id: string; x: number; z: number }>(
    map: Map<string, PropEntity<V, D>>, list: D[], make: (d: D) => V, step: (e: PropEntity<V, D>, eased: number) => void, dt: number, onRemove?: (id: string) => void,
  ): void {
    const seen = new Set<string>();
    for (const d of list) {
      seen.add(d.id);
      let e = map.get(d.id);
      if (!e) { const vis = make(d); this.scene.add(vis.root); e = { vis, data: d, fade: new FadeState(this.fresh) }; map.set(d.id, e); }
      e.fade.dir = 1;
      e.data = d;
    }
    for (const [id, e] of map) {
      if (!seen.has(id)) e.fade.dir = -1;
      e.fade.step(dt);
      const eased = e.fade.eased;
      e.vis.root.position.set(e.data.x, -(1 - eased) * 1.5, e.data.z);
      e.vis.setFade(eased);
      step(e, eased);
      if (e.fade.gone) { e.vis.dispose(); map.delete(id); onRemove?.(id); }
    }
  }

  private syncChests(list: ChestPublic[], t: number, dt: number): void {
    this.syncProps(this.chests, list, () => new ChestVisual(), (e) => e.vis.animate(t), dt);
  }

  private syncWrecks(list: WreckPublic[], t: number, dt: number): void {
    this.syncProps(this.wrecks, list, (w) => new WreckVisual((hashId(w.id) % 628) / 100), (e) => {
      e.vis.setRemaining(e.data.remaining);
      e.vis.animate(t);
    }, dt);
  }

  private syncZones(list: ExtractionPublic[], t: number, dt: number): void {
    this.syncProps(this.zones, list, () => new ExtractionVisual(), (e, eased) => {
      const z = e.data;
      e.vis.root.position.y = 0;
      e.vis.setRadius(z.radius);
      e.vis.setExpires(z.expiresIn);
      e.vis.animate(t);
      const m = Math.max(0, Math.floor(z.expiresIn / 60)), s = Math.max(0, Math.floor(z.expiresIn % 60));
      this.v3.set(z.x, 40, z.z);
      if (eased > 0.05) this.labels.upsert(`z:${z.id}`, this.v3, { text: `Extraction ${m}:${s.toString().padStart(2, '0')}`, hp: null, kind: 'zone', maxDist: 1400, alpha: eased });
      else this.labels.remove(`z:${z.id}`);
    }, dt, (id) => this.labels.remove(`z:${id}`));
  }

  private syncProjectiles(cur: ProjectilePublic[], prev: ProjectilePublic[], pIdx: IndexCache, fx: Effects): void {
    const iv = this.interval / 1000;
    // Render time relative to the newest snapshot (≤ 0 while interpolating behind it).
    const dtCur = (this.alpha - 1) * iv;
    let n = 0;
    const g = CANNON.gravity;
    const trailP = 0.35 * fx.emitScale;
    const place = (p: ProjectilePublic, dt: number) => {
      if (n >= MAX_PROJECTILES) return;
      const y = p.y + p.vy * dt - 0.5 * g * dt * dt;
      if (y < -0.6) return;
      const x = p.x + p.vx * dt, z = p.z + p.vz * dt;
      this.m4.makeTranslation(x, y, z);
      this.balls.setMatrixAt(n++, this.m4);
      if (Math.random() < trailP) fx.trail(x, y, z);
    };
    const curIds = new Set<number>();
    for (const p of cur) {
      curIds.add(p.id);
      // Newly fired this interval: hide until roughly its spawn moment so it doesn't appear behind the muzzle.
      if (!pIdx.projectiles.has(p.id) && dtCur < -iv * 0.5) continue;
      place(p, dtCur);
    }
    // Balls that ended (hit/splash) since the previous snapshot keep flying until the delayed render time catches up.
    for (const p of prev) if (!curIds.has(p.id)) place(p, dtCur + iv);
    this.balls.count = n;
    this.balls.instanceMatrix.needsUpdate = true;
  }

  clear(): void {
    for (const id of [...this.ships.keys()]) this.removeShip(id);
    for (const [, e] of this.merchants) { e.crew.dispose(); e.vis.dispose(); }
    this.merchants.clear();
    for (const [, e] of this.chests) e.vis.dispose();
    this.chests.clear();
    for (const [, e] of this.wrecks) e.vis.dispose();
    this.wrecks.clear();
    for (const [, e] of this.zones) e.vis.dispose();
    this.zones.clear();
    this.swimmers.clear();
    this.sharks.clear();
    this.seizes.clear();
    this.balls.count = 0;
    this.ownShipId = null;
    this.helm.reset();
    this.labels.clear();
    this.fresh = true;
  }
}
