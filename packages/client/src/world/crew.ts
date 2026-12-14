// Deck crew (K3, Agent D): character figures standing at their stations on every ship.
//
// - Anchors come from ShipVisual.layout (deck.ts) — computed from the hull geometry, feet on the walkable surface.
// - Figures live in ShipVisual.deck (mirrors the body's bob/roll/sink, but outside its MaterialFader) and fade with
//   the ship via Character.setFade.
// - Assignment is stable: a person keeps their spot until their station changes; then they take the nearest free
//   anchor of the new station and WALK there along the deck (around masts / wheel / guns, via a ladder to the castle).
//   Station overflow stands on an idle spot.
// - Who is listed: ShipPublic.crew (humans aboard + NPC sailors, from the server). NPC smuggler ships and merchants
//   get deterministic client-side crews (npcLook).
// - Budget by settings.quality (CREW_BUDGET): figure caps per ship, max distance, max ships; hidden figures are
//   disposed after a while and re-created lazily.
// - v4 Phase C (docs/v4-onboard-design.md §3.1, §4): slot assignment is index-deterministic across clients
//   (`assignSlots`): humans stand at their server `CrewPublic.spot` (an index into shared `spotsFor()` order, cannons
//   broadside-first), NPC sailors take the lowest free spot index in stable id order (with the game-34 crowding
//   penalty), the rest keep / take the nearest free anchor as before. Figures with a deck `pos` (walking,
//   quick-travelling, at a patch point or the ammo crate) are placed every frame through `drive()`, which is NOT part
//   of the change-detection signature (no setSpecs rebuild at 5 Hz).
import * as THREE from 'three';
import { ConversationPlanner, SHIP_CLASSES, hashSeed, npcLook, spotsFor, walkHeight, type CharacterRole, type FactionId, type ShipPublic, type Speaker, type TalkContext } from '@ahoy/shared';
import { SpeechBubbles } from './speech';
import type { Quality } from '../state/store';
import { NpcLoco } from './characters/npc-loco';
import { createCharacter, type Character, type Pose } from './characters';
import { createCrewCharacter } from './characters/model-character';
import { useReferenceCast, type ReferenceId } from './characters/reference-cast';
import { referenceForNpc } from './characters/archetypes';
import { bodyCached, warmReferenceBodies } from './characters/body';
import { WALK_SPEED } from './characters/layout';
import type { AnchorStation, DeckLayout, DeckSpot } from './deck';
import type { ShipVisual } from './ships';

export type CrewOwner = FactionId | 'npc' | 'merchant';
/** Anchor list a figure stands at ('showcase' = the lobby captain's spot). */
export type CrewSlotKind = AnchorStation | 'showcase';

export interface CrewSpec {
  id: string;
  look: number;
  role: CharacterRole;
  owner: CrewOwner;
  station: CrewSlotKind;
  /** Pose once at the spot (default: the station's pose; idle/showcase → 'idle'). */
  pose?: Pose;
  /** Local player's own figure (gold highlight). */
  own?: boolean;
  /** Lower = shown first when the quality budget caps the figures on this ship. */
  priority: number;
  /** v4: human holding a fixed anchor — index into spotsFor(layout, station) (CrewPublic.spot). */
  spot?: number;
  /** v4: NPC sailor — takes the lowest free spot index (deterministic across clients). */
  npc?: boolean;
  /** v4: placed from a deck `pos` via drive() (walking / patch point / loading): holds no anchor. */
  floating?: boolean;
}

/** v4: how drive() places a figure this frame (ship-body-local). */
export interface DrivePose {
  x: number; z: number; yaw: number;
  /** Feet height; default: the walkable surface incl. castle stairs (shared walkHeight). */
  y?: number;
  /** Walk cycle while true; otherwise `pose` (default 'idle'). */
  moving: boolean;
  pose?: Pose;
  /** Use `yaw` as is (own predicted body) instead of easing toward it (remote, 5 Hz). */
  exact?: boolean;
}

// ───────── Budgets ─────────

export interface CrewBudgetRule {
  /** Figures beyond this distance (m, from the camera focus) are hidden. */
  maxDist: number;
  /** Max figures per (non-own) ship. */
  perShip: number;
  /** Max (non-own) ships with figures. */
  maxShips: number;
}
export const CREW_BUDGET: Record<Quality, CrewBudgetRule> = {
  high: { maxDist: 600, perShip: Infinity, maxShips: Infinity },
  // Same on every level (fairness): every player sees every crew figure; low/medium draw them with cheaper bodies
  // (CREW_QUALITY below), never fewer of them.
  medium: { maxDist: 600, perShip: Infinity, maxShips: Infinity },
  low: { maxDist: 600, perShip: Infinity, maxShips: Infinity },
};

export interface CrewBudgetEntry { id: string; dist: number; own: boolean }

/** Allots visible-figure counts per ship (with 10% distance hysteresis so ships at the edge don't flicker). */
export class CrewBudget {
  private shown = new Set<string>();
  private out = new Map<string, number>();

  allot(entries: CrewBudgetEntry[], quality: Quality): Map<string, number> {
    const rule = CREW_BUDGET[quality] ?? CREW_BUDGET.high;
    this.out.clear();
    const cands: CrewBudgetEntry[] = [];
    for (const e of entries) {
      if (e.own) { this.out.set(e.id, Infinity); continue; }
      const lim = rule.maxDist * (this.shown.has(e.id) ? 1.1 : 1);
      if (e.dist <= lim) cands.push(e);
    }
    cands.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < cands.length && i < rule.maxShips; i++) this.out.set(cands[i].id, rule.perShip);
    this.shown.clear();
    for (const [id, n] of this.out) if (n > 0) this.shown.add(id);
    return this.out;
  }
}

// ───────── Crew lists ─────────

/** Figures for a snapshot ship: its public crew list, or a generated smuggler crew for NPC ships. */
export function shipCrewSpecs(s: ShipPublic, myPlayerId: string | null, ownAboard: boolean): CrewSpec[] {
  const cap = SHIP_CLASSES[s.shipClass]?.crewCapacity ?? 3;
  const owner: CrewOwner = s.faction;
  const list = s.crew ?? [];
  if (s.isNpc && list.length === 0) {
    // Smugglers (§12): 2–4 hands, one at the helm, the rest on the guns.
    const n = Math.min(cap, 2 + (hashSeed(s.id) % 3));
    const out: CrewSpec[] = [];
    for (let i = 0; i < n; i++) {
      const id = `${s.id}:s${i}`;
      out.push({ id, look: npcLook(id, 'smuggler'), role: 'smuggler', owner: 'npc', station: i === 0 ? 'helm' : 'cannons', priority: i === 0 ? 2 : 4 });
    }
    return out;
  }
  return list.map((c) => {
    const own = ownAboard && c.id === myPlayerId;
    const role: CharacterRole = c.isNpc ? 'npc_sailor' : c.isCaptain ? 'captain' : 'crew';
    const priority = own ? 0 : c.isCaptain ? 1 : c.station === 'helm' ? 2 : c.isNpc ? 5 : 3;
    const spec: CrewSpec = { id: c.id, look: c.look, role, owner, station: c.station, own, priority };
    // v4 (absent from older servers → behaves as before).
    if (c.isNpc) spec.npc = true;
    else if (c.spot !== undefined) spec.spot = c.spot;
    else if (c.pos) spec.floating = true;
    return spec;
  });
}

/** Merchant ship hands (§8.1): 2–3 traders in white & gold, gesturing at the rail or idling. */
export function merchantCrewSpecs(merchantId: string): CrewSpec[] {
  const n = 2 + (hashSeed(merchantId) % 2);
  const out: CrewSpec[] = [];
  for (let i = 0; i < n; i++) {
    const id = `${merchantId}:m${i}`;
    // Traders stand at the rails (one per side, facing outboard toward visiting ships); the third idles amidships.
    out.push({ id, look: npcLook(id, 'merchant'), role: 'merchant', owner: 'merchant', station: i === 1 ? 'idle' : 'repair', pose: i === 1 ? 'idle' : 'trade', priority: i });
  }
  return out;
}

// ───────── Slot assignment (v4: deterministic) ─────────

export interface Slot { kind: CrewSlotKind; idx: number; overflow: boolean }
export type SpotCaps = Partial<Record<'helm' | 'cannons' | 'repair' | 'bail' | 'fishing', number>>;

export interface SlotRequest {
  id: string;
  station: CrewSlotKind;
  spot?: number;
  npc?: boolean;
  floating?: boolean;
  /** Current slot, kept when `keep` (station unchanged, no fixed rule applies) and still free. */
  prev: Slot | null;
  keep: boolean;
  /** Current position (nearest free anchor when moving), null = fresh (list order). */
  at: { x: number; z: number } | null;
}

/** Station order of the NPC pass (fixed, so every client resolves crowding identically). */
const NPC_STATIONS = ['helm', 'cannons', 'repair', 'bail', 'fishing'] as const;
type SpotStation = typeof NPC_STATIONS[number];
const isSpotStation = (k: CrewSlotKind): k is SpotStation => (NPC_STATIONS as readonly string[]).includes(k);

/**
 * Who stands at which anchor (design §3.1). Passes, each in stable id order:
 *  1. floating figures (driven from a deck pos) hold no anchor;
 *  2. humans with a server `spot` stand exactly there (spotsFor order → raw anchor index);
 *  3. humans without a spot (older server) keep their current slot while their station is unchanged;
 *  4. NPC sailors take the lowest free spot index of their station (within `caps` = STATION_SPOTS first), with the
 *     game-34 crowding penalty against anchors already occupied in this pass;
 *  5. everyone else takes the nearest free anchor (fresh: list order), crowding penalty included.
 * Station overflow stands on an idle anchor. Same inputs → same result on every client.
 */
export function assignSlots(layout: DeckLayout, reqs: readonly SlotRequest[], caps?: SpotCaps): Map<string, Slot | null> {
  const out = new Map<string, Slot | null>();
  const taken = new Map<CrewSlotKind, Set<number>>();
  const list = (k: CrewSlotKind): DeckSpot[] => (k === 'showcase' ? [layout.showcase] : layout[k]);
  const isTaken = (k: CrewSlotKind, i: number) => taken.get(k)?.has(i) ?? false;
  const take = (s: Slot) => { let m = taken.get(s.kind); if (!m) taken.set(s.kind, m = new Set()); m.add(s.idx); };
  const set = (id: string, s: Slot | null) => { out.set(id, s); if (s) take(s); };
  // Anchors of different stations may sit only SPACING (0.85 m) apart (e.g. a repair spot right behind a gun spot);
  // posed bodies (crouching gunner, kneeling repairer) then overlap. Prefer free anchors clear of occupied ones.
  const crowd = (p: DeckSpot): number => {
    let pen = 0;
    for (const [k, idxs] of taken) {
      const l = list(k);
      for (const i of idxs) {
        const q = l[i];
        if (q === p) continue;
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        if (d < CROWD_DIST) pen += CROWD_DIST - d;
      }
    }
    return pen;
  };
  const nearest = (kind: CrewSlotKind, near: { x: number; z: number } | null): Slot | null => {
    const l = list(kind);
    let best = -1, bestScore = Infinity;
    for (let i = 0; i < l.length; i++) {
      if (isTaken(kind, i)) continue;
      // List order is the preferred order (first gun pair, forward fishing spots…): a small per-index cost keeps it.
      const base = near ? Math.hypot(l[i].x - near.x, l[i].z - near.z) : i * 0.01;
      const score = base + crowd(l[i]) * CROWD_WEIGHT;
      if (score < bestScore) { bestScore = score; best = i; }
    }
    return best >= 0 ? { kind, idx: best, overflow: false } : null;
  };
  const overflow = (near: { x: number; z: number } | null): Slot | null => {
    const s = nearest('idle', near);
    if (s) s.overflow = true;
    return s;
  };
  const sorted = [...reqs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rest: SlotRequest[] = [];
  const npcs: SlotRequest[] = [];
  const keepers: SlotRequest[] = [];
  // 1 + 2
  for (const r of sorted) {
    if (r.floating) { out.set(r.id, null); continue; }
    if (r.npc && isSpotStation(r.station)) { npcs.push(r); continue; }
    if (r.spot !== undefined && isSpotStation(r.station)) {
      const sp = spotsFor(layout, r.station)[r.spot];
      const idx = sp ? list(r.station).indexOf(sp) : -1;
      if (idx >= 0 && !isTaken(r.station, idx)) { set(r.id, { kind: r.station, idx, overflow: false }); continue; }
    }
    if (r.keep && r.prev && r.spot === undefined && !r.npc) keepers.push(r);
    else rest.push(r);
  }
  // 3
  for (const r of keepers) {
    const s = r.prev!;
    if (!isTaken(s.kind, s.idx) && s.idx < list(s.kind).length) set(r.id, { ...s });
    else rest.push(r);
  }
  // 4
  npcs.sort((a, b) => NPC_STATIONS.indexOf(a.station as SpotStation) - NPC_STATIONS.indexOf(b.station as SpotStation) || (a.id < b.id ? -1 : 1));
  for (const r of npcs) {
    const st = r.station as SpotStation;
    const order = spotsFor(layout, st);
    const raw = list(st);
    const cap = Math.min(order.length, caps?.[st] ?? order.length);
    let pick: Slot | null = null;
    for (const [from, to] of [[0, cap], [cap, order.length]] as const) {
      let bestScore = Infinity;
      for (let j = from; j < to; j++) {
        const idx = raw.indexOf(order[j]);
        if (idx < 0 || isTaken(st, idx)) continue;
        const score = j * 0.01 + crowd(order[j]) * CROWD_WEIGHT;
        if (score < bestScore) { bestScore = score; pick = { kind: st, idx, overflow: false }; }
      }
      if (pick) break;
    }
    set(r.id, pick ?? overflow(r.at));
  }
  // 5
  for (const r of rest) {
    if (out.has(r.id)) continue;
    let s = nearest(r.station, r.at);
    if (!s && r.station !== 'idle') s = overflow(r.at);
    set(r.id, s);
  }
  return out;
}

function sameSlot(a: Slot | null, b: Slot | null): boolean {
  return a === b || (!!a && !!b && a.kind === b.kind && a.idx === b.idx && a.overflow === b.overflow);
}

// ───────── Paths ─────────

interface PathPt { x: number; z: number; y: number; stair: boolean }

const CLEAR = 0.4;
/** Station anchors closer than this (m) to an occupied anchor are avoided when a less crowded free one exists. */
const CROWD_DIST = 1.3;
/** Cost per meter of crowding, vs. 0.01 per list index (fresh) or 1 per meter walked (station change). */
const CROWD_WEIGHT = 10;

function segDist(px: number, pz: number, qx: number, qz: number, ox: number, oz: number): { d: number; cx: number; cz: number } {
  const dx = qx - px, dz = qz - pz;
  const l2 = dx * dx + dz * dz || 1e-9;
  const u = Math.max(0, Math.min(1, ((ox - px) * dx + (oz - pz) * dz) / l2));
  const cx = px + dx * u, cz = pz + dz * u;
  return { d: Math.hypot(ox - cx, oz - cz), cx, cz };
}

/** Straight-line route on one walking plane, detouring around obstacle circles. */
function route(layout: DeckLayout, px: number, pz: number, qx: number, qz: number, depth: number, out: { x: number; z: number }[]): void {
  if (depth < 4) {
    let best: { o: DeckLayout['obstacles'][number]; cx: number; cz: number; u: number } | null = null;
    for (const o of layout.obstacles) {
      const need = o.r + (o.clear ?? CLEAR);
      if (Math.hypot(px - o.x, pz - o.z) < need || Math.hypot(qx - o.x, qz - o.z) < need) continue; // endpoint hugs it (helm, gun)
      const s = segDist(px, pz, qx, qz, o.x, o.z);
      if (s.d >= need) continue;
      const u = Math.hypot(s.cx - px, s.cz - pz);
      if (!best || u < best.u) best = { o, cx: s.cx, cz: s.cz, u };
    }
    if (best) {
      const { o } = best;
      let vx = best.cx - o.x, vz = best.cz - o.z;
      let vl = Math.hypot(vx, vz);
      if (vl < 1e-3) {
        // Head-on: step aside toward the roomier side (or starboard).
        const dx = qx - px, dz = qz - pz, l = Math.hypot(dx, dz) || 1;
        vx = -dz / l; vz = dx / l;
        if (Math.sign(vx) !== (Math.sign(px + qx) || 1)) { vx = -vx; vz = -vz; }
        vl = 1;
      }
      const r = o.r + (o.clear ?? CLEAR) + 0.12;
      const dzp = o.z + (vz / vl) * r;
      let dxp = o.x + (vx / vl) * r;
      const mx = layout.maxX(dzp);
      if (Math.abs(dxp) > mx) dxp = Math.sign(dxp) * mx;
      route(layout, px, pz, dxp, dzp, depth + 1, out);
      route(layout, dxp, dzp, qx, qz, depth + 1, out);
      return;
    }
  }
  out.push({ x: qx, z: qz });
}

/** Deck path from a to b (excluding a): via a castle ladder when changing level, around masts / wheel / guns. */
export function planDeckPath(layout: DeckLayout, ax: number, az: number, bx: number, bz: number): PathPt[] {
  const legs: { x: number; z: number; stair: boolean }[] = [];
  const flat = (px: number, pz: number, qx: number, qz: number) => {
    const pts: { x: number; z: number }[] = [];
    route(layout, px, pz, qx, qz, 0, pts);
    for (const p of pts) legs.push({ ...p, stair: false });
  };
  const ca = layout.onCastle(ax, az), cb = layout.onCastle(bx, bz);
  if (ca !== cb && layout.stairs.length) {
    const midX = (ax + bx) / 2;
    const st = layout.stairs.reduce((m, s) => (Math.abs(s.x - midX) < Math.abs(m.x - midX) ? s : m), layout.stairs[0]);
    // Down: castle → top → front edge → (stairs) → foot → deck. Up: the reverse.
    if (ca) { flat(ax, az, st.x, st.topZ); legs.push({ x: st.x, z: st.edgeZ, stair: false }); legs.push({ x: st.x, z: st.footZ, stair: true }); flat(st.x, st.footZ, bx, bz); }
    else { flat(ax, az, st.x, st.footZ); legs.push({ x: st.x, z: st.edgeZ, stair: true }); legs.push({ x: st.x, z: st.topZ, stair: false }); flat(st.x, st.topZ, bx, bz); }
  } else flat(ax, az, bx, bz);
  return legs.map((p) => ({ ...p, y: layout.surfaceAt(p.x, p.z) }));
}

// ───────── Figures ─────────

// Walkers move at the kit's WALK_SPEED (matches the 'walk' pose's foot cadence, so feet don't skate).
const FIG_FADE_SEC = 0.35;
/** Hidden (budget/distance) figures release their character after this long. */
const DISPOSE_HIDDEN_SEC = 8;

/** Deck crew render one quality step below the global setting (reference bodies are 4–5k / 11–15k / 18–26k tris). */
const CREW_QUALITY: Record<Quality, Quality> = { high: 'medium', medium: 'low', low: 'low' };
/** Figures whose body geometry isn't cached yet: at most this many are built per frame (all ships); the rest wait. */
const MAX_BODY_BUILDS_PER_FRAME = 1;
let buildFrameT = NaN;
let buildsThisFrame = 0;
/** Crew qualities whose reference geometries were queued for idle-time warm-up. */
const warmed = new Set<Quality>();

/** The local player's own figure, or the lobby showcase captain (full quality, 'player-captain' model). */
function isOwnFigure(s: CrewSpec): boolean { return !!s.own || s.station === 'showcase'; }

const STATION_POSE: Record<CrewSlotKind, Pose> = {
  helm: 'helm', cannons: 'cannons', repair: 'repair', bail: 'bail', fishing: 'fishing', idle: 'idle', showcase: 'idle',
};

function wrapAngle(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

class Figure {
  readonly holder = new THREE.Group();
  /** The reference walk for this figure (characters/npc-loco.ts), driven by how far it actually moved. */
  readonly loco = new NpcLoco();
  char: Character | null = null;
  charKey = '';
  slot: Slot | null = null;
  x = 0; z = 0; y = 0; yaw = 0;
  path: PathPt[] = [];
  segFrom = { x: 0, z: 0, y: 0 };
  alpha: number;
  leaving = false;
  hiddenFor = 0;
  pose: Pose | null = null;
  lastFade = -1;
  lastOwn: boolean | null = null;
  /** v4: placed by drive() this frame (released automatically when not driven in a frame). */
  driven: DrivePose | null = null;
  drivenAt = -1;

  constructor(public spec: CrewSpec, instant: boolean) { this.alpha = instant ? 1 : 0; }

  get walking(): boolean { return this.path.length > 0; }

  releaseChar(): void {
    if (!this.char) return;
    this.char.root.removeFromParent();
    this.char.dispose();
    this.char = null;
    this.charKey = '';
    this.pose = null;
    this.lastFade = -1;
    this.lastOwn = null;
  }
}

export interface CrewFrame {
  t: number;
  dt: number;
  /** Ship fade (0..1, eased). */
  fade: number;
  /** Max figures visible on this ship this frame (0 = none). */
  shown: number;
  quality: Quality;
  /**
   * Set while the ship is close enough to be heard: the idle NPC hands talk among themselves (shared conversations.ts).
   * Omitted = a silent deck. Human crew never speak for themselves.
   */
  talk?: TalkContext | null;
}

/** NPC figures talk; a player's own figure does not have words put in its mouth. */
const canTalk = (s: CrewSpec): boolean => !!s.npc || s.role === 'npc_sailor' || s.role === 'merchant' || s.owner === 'npc' || s.owner === 'merchant';

/** All figures on one ship. */
export class DeckCrew {
  private figs = new Map<string, Figure>();
  private order: Figure[] = [];
  private sig = '';
  private readonly group = new THREE.Group();
  private readonly layout: DeckLayout;
  private readonly capacity: number;
  private frameNo = 0;
  private hideId: string | null = null;

  /**
   * @param capacity max figures ever shown on this hull (crew capacity).
   * @param caps v4: STATION_SPOTS for this class (NPCs prefer the first N spots of each station).
   */
  constructor(private vis: ShipVisual, capacity: number, private readonly caps?: SpotCaps) {
    this.layout = vis.layout;
    this.capacity = capacity;
    this.group.name = 'crew';
    vis.deck.add(this.group);
  }

  get size(): number { return this.figs.size; }

  /** Update who is aboard and where they stand. Cheap when nothing changed. `instant` = no fade-in for newcomers. */
  setSpecs(specs: CrewSpec[], instant = false): void {
    let sig = '';
    for (const s of specs) sig += `${s.id}:${s.station}:${s.pose ?? ''}:${s.look}:${s.role}:${s.owner}:${s.own ? 1 : 0}:${s.spot ?? ''}:${s.npc ? 1 : 0}${s.floating ? 1 : 0}|`;
    if (sig === this.sig) return;
    this.sig = sig;

    const ids = new Set<string>();
    for (const s of specs) ids.add(s.id);
    for (const [id, f] of this.figs) if (!ids.has(id) && !f.leaving) { f.leaving = true; f.slot = null; }

    const reqs: SlotRequest[] = [];
    const fresh = new Set<Figure>();
    for (const s of specs) {
      let f = this.figs.get(s.id);
      if (f && f.leaving) { f.leaving = false; } // came back while fading out
      const keep = !!f && !!f.slot && f.spec.station === s.station;
      const at = f && (f.slot || f.char || f.driven) ? { x: f.x, z: f.z } : null;
      if (!f) { f = new Figure(s, instant); this.figs.set(s.id, f); this.group.add(f.holder); fresh.add(f); }
      f.spec = s;
      reqs.push({ id: s.id, station: s.station, spot: s.spot, npc: s.npc, floating: s.floating, prev: f.slot, keep, at });
    }
    const slots = assignSlots(this.layout, reqs, this.caps);
    for (const s of specs) {
      const f = this.figs.get(s.id)!;
      const ns = slots.get(s.id) ?? null;
      if (fresh.has(f)) {
        f.slot = ns;
        if (ns) { const sp = this.spot(ns); f.x = sp.x; f.z = sp.z; f.y = sp.y; f.yaw = sp.yaw; }
        continue;
      }
      if (sameSlot(f.slot, ns)) continue;
      f.slot = ns;
      if (ns && !f.driven) this.walkTo(f, this.spot(ns));
      else if (!ns) f.path = [];
    }
    this.order = [...this.figs.values()].sort((a, b) => a.spec.priority - b.spec.priority || (a.spec.id < b.spec.id ? -1 : 1));
  }

  /**
   * v4: place figure `id` at `pose` THIS frame (call every frame before update(); a figure not driven in a frame is
   * released and walks back to its slot, if any). Not part of the setSpecs signature.
   */
  drive(id: string, pose: DrivePose): void {
    const f = this.figs.get(id);
    if (!f || f.leaving) return;
    if (!f.driven) {
      f.path = [];
      // First driven frame: start from where the figure stands unless it is far (teleport, e.g. fresh figure).
      if (Math.hypot(f.x - pose.x, f.z - pose.z) > 3 || (!f.char && f.alpha <= 0)) { f.x = pose.x; f.z = pose.z; f.yaw = pose.yaw; }
    }
    f.driven = pose;
    f.drivenAt = this.frameNo;
  }

  /** v4: stop driving `id` now (it walks to its slot, if it has one). */
  release(id: string): void {
    const f = this.figs.get(id);
    if (f) this.releaseFig(f);
  }

  private releaseFig(f: Figure): void {
    if (!f.driven) return;
    f.driven = null;
    if (f.slot) this.walkTo(f, this.spot(f.slot));
  }

  /** The figure's character (combat plays attack clips on it), when built and not leaving. */
  character(id: string): Character | null { const f = this.figs.get(id); return f && !f.leaving ? f.char : null; }

  /** v4: hide one figure (the own body in first person); null = none. */
  setHidden(id: string | null): void { this.hideId = id; }

  /** v4: a figure's current ship-local pose (the own body for the on-board camera). */
  figurePose(id: string): { x: number; y: number; z: number; yaw: number; walking: boolean; slot: Slot | null } | null {
    const f = this.figs.get(id);
    if (!f || f.leaving) return null;
    return { x: f.x, y: f.y, z: f.z, yaw: f.yaw, walking: f.walking || !!f.driven?.moving, slot: f.slot };
  }

  private list(kind: CrewSlotKind): DeckSpot[] {
    return kind === 'showcase' ? [this.layout.showcase] : this.layout[kind];
  }

  private spot(s: Slot): DeckSpot { return this.list(s.kind)[s.idx]; }

  private walkTo(f: Figure, to: DeckSpot): void {
    if (!f.char && f.alpha <= 0) { f.x = to.x; f.z = to.z; f.y = to.y; f.path = []; return; }
    f.path = planDeckPath(this.layout, f.x, f.z, to.x, to.z);
    f.segFrom = { x: f.x, z: f.z, y: f.y };
  }

  /** World-ish debug: current figure positions (ship-local), for harness checks. */
  debugFigures(): { id: string; x: number; y: number; z: number; walking: boolean; pose: Pose | null; visible: boolean; slot: string; driven: boolean }[] {
    return [...this.figs.values()].map((f) => ({
      id: f.spec.id, x: f.x, y: f.y, z: f.z, walking: f.walking, pose: f.pose, visible: f.holder.visible, driven: !!f.driven,
      slot: f.slot ? `${f.slot.kind}#${f.slot.idx}${f.slot.overflow ? '(overflow)' : ''}` : '-',
    }));
  }

  update(fr: CrewFrame): void {
    const shown = Math.min(fr.shown, this.capacity);
    const crewQ = CREW_QUALITY[fr.quality] ?? fr.quality;
    if (!warmed.has(crewQ) && useReferenceCast()) { warmed.add(crewQ); warmReferenceBodies(crewQ); }
    if (fr.t !== buildFrameT) { buildFrameT = fr.t; buildsThisFrame = 0; }
    let rank = 0;
    for (const f of this.order) {
      if (f.driven && f.drivenAt !== this.frameNo) this.releaseFig(f);
      if (f.leaving) {
        f.alpha = Math.max(0, f.alpha - fr.dt / FIG_FADE_SEC);
        if (f.alpha <= 0) { this.remove(f); continue; }
      } else f.alpha = Math.min(1, f.alpha + fr.dt / FIG_FADE_SEC);
      const visible = fr.fade > 0.01 && !!(f.slot || f.leaving || f.driven) && (f.leaving || rank++ < shown);
      if (!visible) {
        f.holder.visible = false;
        f.hiddenFor += fr.dt;
        // Hidden walkers just arrive (they'll be in place when they reappear).
        if (f.driven) { const d = f.driven; f.x = d.x; f.z = d.z; f.y = d.y ?? walkHeight(this.layout, d.x, d.z).y; f.yaw = d.yaw; }
        else if (f.walking) { const last = f.path[f.path.length - 1]; f.x = last.x; f.z = last.z; f.y = last.y; f.path = []; if (f.slot) f.yaw = this.spot(f.slot).yaw; }
        if (f.hiddenFor > DISPOSE_HIDDEN_SEC) f.releaseChar();
        continue;
      }
      f.hiddenFor = 0;
      // Body not built yet and this frame's build budget is spent: appear a frame later.
      if (!this.ensureChar(f, isOwnFigure(f.spec) ? fr.quality : crewQ)) { f.holder.visible = false; continue; }
      f.holder.visible = f.spec.id !== this.hideId;
      this.step(f, fr);
      const c = f.char!;
      const a = fr.fade * f.alpha;
      if (Math.abs(a - f.lastFade) > 0.004 || (a >= 1 && f.lastFade < 1)) { c.setFade(a); f.lastFade = a; }
      const own = !!f.spec.own;
      if (own !== f.lastOwn) { c.setOwn(own); f.lastOwn = own; }
      c.update(fr.dt, fr.t);
    }
    this.converse(fr);
    this.frameNo++;
  }

  /** Deck talk between the NPC hands standing about (ship-local coordinates; bubbles ride with the ship). */
  private talk: ConversationPlanner | null = null;
  private speech: SpeechBubbles | null = null;
  private converse(fr: CrewFrame): void {
    if (!fr.talk || fr.fade < 0.9) { this.speech?.show([], () => null); return; }
    const speakers: Speaker[] = [];
    for (const f of this.order) {
      if (!f.char || !f.holder.visible || f.leaving || f.alpha < 0.95 || !canTalk(f.spec)) continue;
      speakers.push({ id: f.spec.id, x: f.x, z: f.z, kind: f.spec.role === 'captain' ? 'captain' : 'sailor', free: !f.walking && !f.driven && !!f.slot });
    }
    // Decks are small: anyone within a few steps is a neighbour. Nobody greets (the player is crew, not a visitor).
    const talk = this.talk ??= new ConversationPlanner(`deck:${this.order[0]?.spec.id ?? ''}`, { reach: 7, breakAt: 10, max: 1, greetAt: 0, rest: [18, 40] });
    talk.update(fr.dt, speakers, fr.talk, null);
    if (!this.speech) { this.speech = new SpeechBubbles(); this.group.add(this.speech.group); }
    this.speech.show(talk.lines(), id => {
      const f = this.figs.get(id);
      return f && f.char ? { x: f.x, y: f.y + f.char.height + 0.25, z: f.z } : null;
    });
  }

  /** Create the figure's character if needed. False = deferred (uncached geometry, per-frame build budget spent). */
  private ensureChar(f: Figure, quality: Quality): boolean {
    const own = isOwnFigure(f.spec);
    const key = `${f.spec.look}|${f.spec.role}|${f.spec.owner}|${quality}|${own ? 1 : 0}`;
    if (f.char && f.charKey === key) return true;
    const referenceId: ReferenceId | 'custom' = useReferenceCast() ? referenceForNpc(f.spec.role, f.spec.owner, f.spec.look, f.spec.id, own) : 'custom';
    const ref = referenceId === 'custom' ? undefined : referenceId;
    if (!bodyCached(f.spec.look, f.spec.role, f.spec.owner, quality, ref)) {
      if (buildsThisFrame >= MAX_BODY_BUILDS_PER_FRAME) return !!f.char; // keep the old body (if any) one more frame
      buildsThisFrame++;
    }
    f.releaseChar();
    f.char = createCrewCharacter({ look: f.spec.look, role: f.spec.role, owner: f.spec.owner, quality, referenceId, own });
    f.charKey = key;
    f.holder.add(f.char.root);
    return true;
  }

  private step(f: Figure, fr: CrewFrame): void {
    const c = f.char!;
    const px = f.x, pz = f.z;
    if (f.driven) {
      const d = f.driven;
      f.x = d.x; f.z = d.z;
      f.y = d.y ?? walkHeight(this.layout, d.x, d.z).y;
      if (d.exact) f.yaw = d.yaw;
      else f.yaw += wrapAngle(d.yaw - f.yaw) * (1 - Math.exp(-fr.dt * 12));
      const pose: Pose = d.moving ? 'walk' : d.pose ?? 'idle';
      if (f.pose !== pose) { c.setPose(pose); f.pose = pose; }
    } else if (f.walking) {
      let budget = WALK_SPEED * fr.dt;
      let dirX = 0, dirZ = 0;
      while (budget > 0 && f.path.length) {
        const tg = f.path[0];
        const dx = tg.x - f.x, dz = tg.z - f.z;
        const d = Math.hypot(dx, dz);
        if (d > 1e-4) { dirX = dx / d; dirZ = dz / d; }
        if (d <= budget) {
          f.x = tg.x; f.z = tg.z; f.y = tg.y; budget -= d;
          f.segFrom = { x: tg.x, z: tg.z, y: tg.y };
          f.path.shift();
        } else {
          f.x += (dx / d) * budget; f.z += (dz / d) * budget; budget = 0;
          if (tg.stair) {
            const total = Math.hypot(tg.x - f.segFrom.x, tg.z - f.segFrom.z) || 1;
            const u = 1 - Math.hypot(tg.x - f.x, tg.z - f.z) / total;
            f.y = f.segFrom.y + (tg.y - f.segFrom.y) * Math.max(0, Math.min(1, u));
          } else f.y = this.layout.surfaceAt(f.x, f.z);
        }
      }
      if (dirX || dirZ) f.yaw += wrapAngle(Math.atan2(dirX, dirZ) - f.yaw) * (1 - Math.exp(-fr.dt * 12));
      if (f.pose !== 'walk') { c.setPose('walk'); f.pose = 'walk'; }
    } else if (f.slot) {
      const sp = this.spot(f.slot);
      // At the spot: facing the way the station does, or whoever they are talking to.
      const to = this.talk?.facing(f.spec.id);
      // Only an idle hand turns to talk: one at the wheel or a gun keeps facing their work and talks over a shoulder.
      const turn = to && (f.slot.kind === 'idle' || f.slot.overflow) && Math.hypot(to.x - f.x, to.z - f.z) > 0.2;
      const want = turn ? Math.atan2(to!.x - f.x, to!.z - f.z) : sp.yaw;
      f.yaw += wrapAngle(want - f.yaw) * (1 - Math.exp(-fr.dt * 6));
      const pose: Pose = f.slot.overflow ? 'idle' : f.spec.pose ?? STATION_POSE[f.slot.kind];
      if (f.pose !== pose) { c.setPose(pose); f.pose = pose; }
    }
    const moved = Math.hypot(f.x - px, f.z - pz);
    if (moved > 2.5) f.loco.reset();      // teleported (a new post, a snapshot jump): not a step
    else f.loco.apply(c, f.x, f.z, f.y, f.yaw, fr.dt > 0 ? moved / fr.dt : 0, fr.dt);
    f.holder.position.set(f.x, f.y, f.z);
    f.holder.rotation.set(0, f.yaw, 0, 'YXZ');
  }

  private remove(f: Figure): void {
    f.releaseChar();
    f.holder.removeFromParent();
    this.figs.delete(f.spec.id);
    this.order = this.order.filter((x) => x !== f);
  }

  dispose(): void {
    for (const f of this.figs.values()) { f.releaseChar(); f.holder.removeFromParent(); }
    this.figs.clear();
    this.order = [];
    this.speech?.dispose(); this.speech = null; this.talk = null;
    this.group.removeFromParent();
    this.sig = '';
  }
}
