// Server-authoritative land combat: validates intents, runs enemy AI, resolves hits with the shared pure rules.
// Decoupled from World through CombatHost so one adapter (worldCombatHost, wired by the integration owner next to
// stepSwimmers) is the only place that touches swimmers/LandStore. Runs from the same tick as stepSwimmers, after it.
// Nothing here is persisted except what the host writes back (equipped weapon, spent ammo).
import {
  ENEMIES, WEAPONS, scaleEnemyDamage, weaponDef, FISTS_ID, applyStatus, bearing, inEnemyAttack, makeRng, newDefender, newEnemyAi, newWeaponState,
  parryStagger, resolveHit, setGuard, weaponTiming, stepDefender, stepEnemy, stepWeapon, tryAttack, tryGuard, tryReload, weaponHit,
  type CombatEvent, type CombatIntent, type CombatResult, type Defender, type DenyReason, type EnemyAi, type EnemyDef, type EnemyView, type HitInput,
  type Rng, type StatusEvent, type WeaponDef, type WeaponState,
} from '@ahoy/shared';
import { isFoundWeapon, type EnemyArchetypeId, type ItemId, type WeaponId } from '../../shared/src/mod/contract.js';
import type { Vec2 } from '../../shared/src/types.js';
import { landAt, pushOutOfStructures } from '@ahoy/shared';

/** Enemy damage is balanced against ~100 HP; boarders have BOARDING.maxHp (30). Tuned here, not scattered. */
export const COMBAT_SERVER = {
  playerDamageScale: 0.3,
  /** Noise radii (m) that wake/alert enemies. */
  noiseMelee: 6, noiseGun: 22,
  /** Dead enemies linger this long (corpse/loot readability) before removal. */
  corpseSec: 8,
  /** Players farther than this from an enemy are never considered (interest radius). */
  interestRadius: 60,
  /** Ranged-enemy tolerance: target radius for shots. */
  hitRadius: 0.45,
  riposteSec: 1.5,
  /** Melee contact. The blade lands at the cut of the animation, up to ~0.4 s after the press, while the target keeps moving: so the reach gets this much slack (m),
   *  the cone widens by the angle the target's body subtends, and if nothing at all is struck the nearest enemy within reach inside `meleeAssistArc` (rad, half-angle) of the aim still takes the blow. */
  meleeReachSlack: 0.45, meleeAssistArc: 0.9,
  /** Cap intents per player per second to bound abuse. */
  maxIntentsPerSec: 12,
} as const;

/** Where a combatant is, which decides whether on-foot weapons work: `island` / `deck` fight; `helm` (steering), `post` (working
 *  a station) and `water` (swimming / diving) do not. */
export type Stance = 'island' | 'deck' | 'helm' | 'post' | 'water';
export interface CombatantView { id: string; x: number; z: number; hp: number; maxHp: number; alive: boolean; ashore: boolean; /** Absent = derived from `ashore` (island / water). */ stance?: Stance }
export const stanceOf = (c: Pick<CombatantView, 'ashore' | 'stance'>): Stance => c.stance ?? (c.ashore ? 'island' : 'water');
/** Weapons work only standing on land or walking the deck. */
export const canFight = (c: Pick<CombatantView, 'ashore' | 'stance'>): boolean => { const s = stanceOf(c); return s === 'island' || s === 'deck'; };
export interface CombatHost {
  /** Single accessor so only one place changes if the on-foot state moves out of swimmers. null = vanished. */
  getCombatant(id: string): CombatantView | null;
  combatants(): CombatantView[];
  /** Adds to the player's pending damage for the next swimmer step (which owns death/respawn). */
  damagePlayer(id: string, amount: number): void;
  itemCount(id: string, item: ItemId): number;
  /** Atomic spend. */
  spendItem(id: string, item: ItemId, qty: number): boolean;
  /** Highest unlocked tier per family (LandProgress.weaponTiers) plus persisted equipped weapon. */
  unlockedTier(id: string, family: string): number;
  /** Found (single-tier) weapons are owned by holding the item. Optional: hosts without them own none. */
  ownsFound?(id: string, weapon: WeaponId): boolean;
  equipped(id: string): WeaponId | undefined;
  setEquipped(id: string, weapon: WeaponId): void;
  /** True when the straight line between two points is blocked (walls, huts, trees). */
  occluded(a: Vec2, b: Vec2): boolean;
  /** Dry, unobstructed ground an enemy may stand on (not sea, not inside huts or trunks). */
  standable(x: number, z: number): boolean;
}

export interface BossTarget { pos(): Vec2 | null; hit(attackerId: string, damage: number): number; /** Body radius (m) of a huge boss: added to the weapon's reach / aim tolerance (default: a person-sized target). */ radius?(): number | undefined }
interface PlayerCombat { def: Defender; ws: WeaponState; states: Map<WeaponId, WeaponState>; weapon: WeaponDef; magKind: string; riposteLeft: number; intentWindow: number[]; hpSeen: number }
export interface EnemySpawn { id: string; archetype: EnemyArchetypeId; x: number; z: number; heading?: number; variant?: Partial<EnemyDef>; respawnSec?: number; /** Leash: enemies drop a target farther than this from their home and walk back. */ radius?: number; /** Groups enemies into an encounter for the cleared hook. */ encounterId?: string; /** While this world flag is set the enemy does not respawn after dying (Gorgath down: the cave guards stay down). */ noRespawnFlag?: string; /** Flag the encounter sets when cleared (passed through to the hook). */ flag?: string }
/** Optional callbacks so quests/progression can react without combat importing them. */
export interface CombatHooks {
  /** An enemy died; `killerId` is the last player to damage it (null: status/unknown). `participants` = every player who hurt it. */
  onKill?(killerId: string | null, archetype: EnemyArchetypeId, enemyId: string, participants: string[]): void;
  /** The last living enemy of an encounter died. */
  onEncounterCleared?(participants: string[], encounterId: string, flag: string | undefined): void;
}
interface Enemy { roam: { to: Vec2 | null; wait: number }; participants: Set<string>; id: string; def: EnemyDef; ai: EnemyAi; self: Defender; spawn: EnemySpawn; deadFor: number; lastAttacker: string | null; windupLeft: number; target: string | null }

/** Ranged weapons start empty: every round must come from the item store, so ammo accounting stays exact. */
const freshState = (w: WeaponDef): WeaponState => { const s = newWeaponState(w); if (w.kind === 'ranged') s.mag = 0; return s; };
const deny = (seq: number, reason: DenyReason): CombatResult => ({ t: 'combat_result', seq, ok: false, reason });
const starter: WeaponId = 'cutlass_t1';

export class CombatSystem {
  /** Optional non-enemy target (the island boss): combat resolves reach/arc/occlusion, the owner applies the damage. */
  bossTarget: BossTarget | null = null;
  /** More bosses (Whisper Steps' Empress): each is resolved exactly like `bossTarget`; a ranged shot takes the nearest one. */
  bossTargets: BossTarget[] = [];
  /** Optional world-flag lookup (island-mod wires LandStore's world flags): gates `EnemySpawn.noRespawnFlag`. */
  worldFlag: ((flag: string) => boolean) | null = null;
  private bosses(): { t: BossTarget; pos: Vec2 }[] {
    const out: { t: BossTarget; pos: Vec2 }[] = [];
    for (const t of this.bossTarget ? [this.bossTarget, ...this.bossTargets] : this.bossTargets) { const pos = t.pos(); if (pos) out.push({ t, pos }); }
    return out;
  }
  private players = new Map<string, PlayerCombat>();
  private enemies = new Map<string, Enemy>();
  private events: CombatEvent[] = [];
  private noises: { x: number; z: number; r: number }[] = [];
  private rng: Rng;
  /** Idle roaming has its own stream so wandering never shifts the combat dice. */
  private roamRng: Rng = makeRng(0x20a1);
  private clock = 0;
  constructor(private host: CombatHost, seed = 1, private hooks: CombatHooks = {}) { this.rng = makeRng(seed); }
  private cleared = new Set<string>();
  /** Melee swings whose blade has not landed yet: resolved at the clip's impact time, like the visible animation. */
  private strikes: { at: number; id: string; comboIndex: number; riposte: boolean; aim: number; ammo?: 'standard' | 'piercing' | 'shrapnel' }[] = [];

  // ───────── enemies ─────────
  spawn(s: EnemySpawn): void {
    const base = ENEMIES[s.archetype]; if (!base) throw new RangeError(`unknown archetype ${s.archetype}`);
    const def = { ...base, ...s.variant, id: base.id, perception: { ...base.perception, ...s.variant?.perception } };
    const ai = newEnemyAi({ x: s.x, z: s.z }, s.heading ?? 0);
    const self = newDefender({ maxHp: def.hp, armor: def.armor, poise: def.poise, shielded: def.shielded, pos: ai.pos, heading: ai.heading });
    this.enemies.set(s.id, { roam: { to: null, wait: 1 + this.roamRng() * 3 }, participants: new Set(), id: s.id, def, ai, self, spawn: s, deadFor: 0, lastAttacker: null, windupLeft: 0, target: null });
  }
  enemyCount(): number { return this.enemies.size; }
  enemy(id: string): Enemy | undefined { return this.enemies.get(id); }
  views(near?: Vec2, radius = COMBAT_SERVER.interestRadius): EnemyView[] {
    const out: EnemyView[] = [];
    for (const e of this.enemies.values()) {
      if (near && Math.hypot(e.ai.pos.x - near.x, e.ai.pos.z - near.z) > radius) continue;
      out.push({ id: e.id, archetype: e.def.id, x: e.ai.pos.x, z: e.ai.pos.z, heading: e.ai.heading, hp: Math.ceil(e.self.hp), maxHp: e.def.hp, state: e.ai.state, ...(e.ai.attack && e.ai.state === 'attack' ? { attackId: e.ai.attack.id, windup: e.ai.phase === 'windup' ? e.ai.phaseLeft : 0 } : {}) });
    }
    return out;
  }
  /** Events produced since the last drain (hits, telegraphs, deaths). */
  drain(): CombatEvent[] { const e = this.events; this.events = []; return e; }
  status(id: string): StatusEvent | null {
    const p = this.players.get(id); const c = this.host.getCombatant(id); if (!p || !c) return null;
    return { t: 'combat_state', playerId: id, hp: c.hp, stamina: Math.floor(p.def.stamina.value), mag: p.ws.mag, reserve: this.host.itemCount(id, p.weapon.ammoItem ?? ''), weapon: p.weapon.id, guarding: p.def.guarding };
  }
  forget(id: string): void { this.players.delete(id); this.strikes = this.strikes.filter((x) => x.id !== id); }

  // ───────── player intents ─────────
  private player(id: string): PlayerCombat {
    let p = this.players.get(id);
    if (!p) {
      const eq = this.host.equipped(id); const w = (eq && WEAPONS[eq] && this.unlocked(id, WEAPONS[eq])) ? WEAPONS[eq] : WEAPONS[starter];
      p = { def: newDefender({ maxHp: 1 }), ws: freshState(w), states: new Map(), weapon: w, magKind: 'standard', riposteLeft: 0, intentWindow: [], hpSeen: 0 };
      this.players.set(id, p);
    }
    return p;
  }
  private unlocked(id: string, w: WeaponDef): boolean { if (w.id === FISTS_ID) return true; return isFoundWeapon(w.id) ? !!this.host.ownsFound?.(id, w.id) : this.host.unlockedTier(id, w.family) >= w.tier; }
  /** Position + stance of a player for event interest and enemy views (deck players are not swimmers). */
  where(id: string): CombatantView | null { return this.host.getCombatant(id); }
  /** Mirror authoritative hp/pos into the Defender before resolving anything against the player. */
  private sync(id: string, p: PlayerCombat, c: CombatantView, aim?: number): void {
    p.def.maxHp = c.maxHp; p.def.hp = c.hp; p.def.pos = { x: c.x, z: c.z }; if (aim !== undefined) p.def.heading = aim;
  }

  handle(id: string, intent: CombatIntent): CombatResult {
    const c = this.host.getCombatant(id);
    if (!c) return deny(intent.seq, 'not_ashore');
    if (!c.alive) return deny(intent.seq, 'dead');
    // Choosing which weapon is equipped is allowed anywhere; swinging, guarding and reloading need a free pair of hands:
    // never at the helm, never working a station, never swimming.
    if (intent.t !== 'combat_switch' && !canFight(c)) { const st = stanceOf(c); return deny(intent.seq, st === 'helm' ? 'helm' : st === 'post' ? 'at_post' : 'swimming'); }
    const p = this.player(id);
    // rate limit
    p.intentWindow = p.intentWindow.filter((t) => this.clock - t < 1);
    if (p.intentWindow.length >= COMBAT_SERVER.maxIntentsPerSec) return deny(intent.seq, 'cooldown');
    p.intentWindow.push(this.clock);
    this.sync(id, p, c, 'aim' in intent ? intent.aim : undefined);

    switch (intent.t) {
      case 'combat_switch': {
        const w = weaponDef(intent.weapon); if (!w) return deny(intent.seq, 'unknown_weapon');
        if (!this.unlocked(id, w)) return deny(intent.seq, 'locked');
        if (p.ws.reloadLeft > 0) return deny(intent.seq, 'reloading');
        if (w.id !== p.weapon.id) { p.states.set(p.weapon.id, p.ws); p.weapon = w; p.ws = p.states.get(w.id) ?? freshState(w); p.magKind = 'standard'; setGuard(p.def, false); if (w.id !== FISTS_ID) this.host.setEquipped(id, w.id); }
        return { t: 'combat_result', seq: intent.seq, ok: true, weapon: w.id };
      }
      case 'combat_guard': {
        if (!tryGuard(p.weapon, p.def, intent.on) && intent.on) return deny(intent.seq, p.weapon.blockStaminaCost <= 0 ? 'cannot_guard' : p.def.staggerLeft > 0 ? 'staggered' : 'stamina');
        return { t: 'combat_result', seq: intent.seq, ok: true, weapon: p.weapon.id };
      }
      case 'combat_reload': {
        const w = p.weapon; if (w.kind !== 'ranged') return deny(intent.seq, 'unknown_weapon');
        const kind = intent.ammo ?? 'standard';
        if (!w.ammoKinds.includes(kind)) return deny(intent.seq, 'bad_ammo');
        if (p.ws.reloadLeft > 0) return deny(intent.seq, 'reloading');
        if (p.ws.mag >= w.magazine) return deny(intent.seq, 'full');
        const item = kind === 'standard' ? w.ammoItem! : `${w.ammoItem}_${kind}`;
        const take = Math.min(w.magazine - p.ws.mag, this.host.itemCount(id, item));
        if (take <= 0) return deny(intent.seq, 'no_ammo');
        // Swapping ammo kinds mid-magazine isn't allowed (keeps accounting exact).
        if (p.ws.mag > 0 && kind !== p.magKind) return deny(intent.seq, 'bad_ammo');
        if (!this.host.spendItem(id, item, take)) return deny(intent.seq, 'no_ammo');
        p.ws.reserve = take; p.magKind = kind; tryReload(p.ws, w, p.def);
        return { t: 'combat_result', seq: intent.seq, ok: true, weapon: w.id };
      }
      case 'combat_attack': {
        if (intent.weapon !== p.weapon.id) return deny(intent.seq, weaponDef(intent.weapon) ? 'locked' : 'unknown_weapon');
        // The fallback starter weapon is only usable if it is really owned (a new player with an empty loadout is unarmed).
        if (!this.unlocked(id, p.weapon)) return deny(intent.seq, 'locked');
        const w = p.weapon;
        if (w.kind === 'ranged' && intent.ammo && intent.ammo !== p.magKind && p.ws.mag > 0) return deny(intent.seq, 'bad_ammo');
        const r = tryAttack(p.ws, w, p.def);
        if (!r.ok) return deny(intent.seq, r.reason);
        const from = { x: c.x, z: c.z };
        this.noises.push({ ...from, r: w.kind === 'ranged' ? COMBAT_SERVER.noiseGun : COMBAT_SERVER.noiseMelee });
        const riposte = p.riposteLeft > 0 && w.kind === 'melee'; if (riposte) p.riposteLeft = 0;
        const ammo = w.kind === 'ranged' ? (p.magKind as 'standard' | 'piercing' | 'shrapnel') : undefined;
        const impact = weaponTiming(w, r.comboIndex).impactSec;
        // The blade lands when the animation's cut does, not when the button was pressed.
        // Tell everyone nearby the swing happened (remote animation). Emitted here, after validation, never relayed from the client.
        this.events.push({ t: 'combat_swing', playerId: id, weapon: w.id, comboIndex: r.comboIndex, aim: intent.aim, x: c.x, z: c.z });
        if (impact > 0) this.strikes.push({ at: this.clock + impact, id, comboIndex: r.comboIndex, riposte, aim: intent.aim });
        else this.resolveSwing(id, p, from, intent.aim, r.comboIndex, riposte, ammo);
        return { t: 'combat_result', seq: intent.seq, ok: true, weapon: w.id };
      }
    }
  }

  private resolveSwing(id: string, p: PlayerCombat, from: Vec2, aim: number, comboIndex: number, riposte: boolean, ammo?: 'standard' | 'piercing' | 'shrapnel'): void {
    const hit = weaponHit(p.weapon, from, comboIndex, { riposte, ammo });
    if (p.weapon.kind === 'melee') this.meleeStrike(id, p, from, aim, hit); else this.shoot(id, p, from, aim, hit);
  }
  /** Land the swings that have reached their impact time; a swing interrupted by stagger/death/leaving land never lands. */
  private flushStrikes(): void {
    if (this.strikes.length === 0) return;
    const due = this.strikes.filter((x) => x.at <= this.clock); if (due.length === 0) return;
    this.strikes = this.strikes.filter((x) => x.at > this.clock);
    for (const st of due) {
      const p = this.players.get(st.id), c = this.host.getCombatant(st.id);
      if (!p || !c || !c.alive || !canFight(c) || p.def.staggerLeft > 0) continue;
      this.resolveSwing(st.id, p, { x: c.x, z: c.z }, st.aim, st.comboIndex, st.riposte);
    }
  }
  private hitEnemy(attackerId: string, e: Enemy, hit: HitInput, w: WeaponDef): void {
    if (e.self.hp <= 0) return;
    const r = resolveHit(e.self, hit, this.rng);
    if (!r.hit) return;
    e.lastAttacker = attackerId; e.participants.add(attackerId);
    if (r.hit && !r.blocked && w.status) applyStatus(e.self.statuses, w);
    this.events.push({ t: 'combat_hit', attackerId, targetId: e.id, targetKind: 'enemy', damage: round1(r.damage), crit: r.crit, blocked: r.blocked, parried: r.parried, guardBroken: r.guardBroken, staggered: r.staggered, knockback: r.knockback, killed: r.killed, weapon: w.id });
    if (r.knockback > 0 && !r.blocked && e.self.hp > 0) { const a = bearing(hit.from, e.ai.pos); e.ai.pos.x += Math.sin(a) * Math.min(r.knockback, 4); e.ai.pos.z += Math.cos(a) * Math.min(r.knockback, 4); }
    if (e.ai.state === 'idle' || e.ai.state === 'investigate') { e.ai.lastKnown = { x: hit.from.x, z: hit.from.z }; e.ai.state = 'alert'; e.ai.timer = 0; }
  }
  /** Does a swing from `from` along `aim` reach a body of `radius` at `at`? Reach has slack for movement during the wind-up; the cone counts the body's own width. */
  private swingReaches(w: WeaponDef, from: Vec2, aim: number, at: Vec2, radius: number): boolean {
    const d = Math.hypot(at.x - from.x, at.z - from.z);
    if (d > w.reach + radius + COMBAT_SERVER.meleeReachSlack) return false;
    const off = Math.abs(wrap(bearing(from, at) - aim));
    return off <= w.arc / 2 + Math.atan2(radius, Math.max(d, 0.5));
  }
  private meleeStrike(id: string, p: PlayerCombat, from: Vec2, aim: number, hit: HitInput): void {
    let struck = false;
    for (const e of this.enemies.values()) {
      if (e.self.hp <= 0) continue;
      if (!this.swingReaches(p.weapon, from, aim, e.ai.pos, e.def.bodyRadius ?? 0.4) || this.host.occluded(from, e.ai.pos)) continue;
      this.hitEnemy(id, e, hit, p.weapon); struck = true;
    }
    for (const b of this.bosses()) if (this.swingReaches(p.weapon, from, aim, b.pos, b.t.radius?.() ?? 0.4) && !this.host.occluded(from, b.pos)) { b.t.hit(id, hit.damage); struck = true; }
    if (struck) return;
    // Nothing in the cone: a target that is in reach but slipped sideways during the swing still takes it (the nearest one).
    let best: Enemy | null = null, bestD = Infinity;
    for (const e of this.enemies.values()) {
      if (e.self.hp <= 0) continue;
      const r = e.def.bodyRadius ?? 0.4, d = Math.hypot(e.ai.pos.x - from.x, e.ai.pos.z - from.z);
      if (d > p.weapon.reach + r + COMBAT_SERVER.meleeReachSlack || d >= bestD) continue;
      if (Math.abs(wrap(bearing(from, e.ai.pos) - aim)) > COMBAT_SERVER.meleeAssistArc || this.host.occluded(from, e.ai.pos)) continue;
      best = e; bestD = d;
    }
    if (best) this.hitEnemy(id, best, hit, p.weapon);
  }
  /** Hitscan: nearest un-occluded enemy inside the spread cone, within range. */
  private shoot(id: string, p: PlayerCombat, from: Vec2, aim: number, hit: HitInput): void {
    let best: Enemy | null = null, bestD = Infinity;
    for (const e of this.enemies.values()) {
      if (e.self.hp <= 0) continue;
      const d = Math.hypot(e.ai.pos.x - from.x, e.ai.pos.z - from.z);
      if (d > p.weapon.reach || d >= bestD) continue;
      const off = Math.abs(wrap(bearing(from, e.ai.pos) - aim));
      if (off > p.weapon.arc / 2 + Math.atan2(COMBAT_SERVER.hitRadius, Math.max(d, 0.5))) continue;
      if (this.host.occluded(from, e.ai.pos)) continue;
      best = e; bestD = d;
    }
    let bossBest: { t: BossTarget; d: number } | null = null;
    for (const b of this.bosses()) {
      const d = Math.hypot(b.pos.x - from.x, b.pos.z - from.z), body = b.t.radius?.() ?? 0;
      const off = Math.abs(wrap(bearing(from, b.pos) - aim));
      if (d <= p.weapon.reach + body && d < bestD && (!bossBest || d < bossBest.d) && off <= p.weapon.arc / 2 + Math.atan2(Math.max(2, body), Math.max(d, 0.5)) && !this.host.occluded(from, b.pos)) bossBest = { t: b.t, d };
    }
    if (bossBest) { bossBest.t.hit(id, hit.damage); return; }
    if (best) this.hitEnemy(id, best, hit, p.weapon);
    // piercing rounds also hit the next target in line (kept simple: none for standard)
  }

  // ───────── tick ─────────
  step(dt: number): CombatEvent[] {
    if (!(dt >= 0) || !Number.isFinite(dt)) throw new RangeError('dt must be finite and nonnegative');
    this.clock += dt;
    const all = this.host.combatants().filter((c) => c.alive && c.ashore);
    // players: timers, hp sync, parry/riposte decay
    for (const [id, p] of [...this.players]) {
      const c = this.host.getCombatant(id);
      if (!c) { this.players.delete(id); continue; }
      this.sync(id, p, c);
      stepDefender(p.def, dt); stepWeapon(p.ws, p.weapon, dt);
      p.riposteLeft = Math.max(0, p.riposteLeft - dt);
      if (!c.alive || !canFight(c)) { setGuard(p.def, false); }
    }
    this.flushStrikes();
    const noises = this.noises; this.noises = [];
    for (const e of [...this.enemies.values()]) this.stepOne(e, dt, all, noises);
    return this.drain();
  }

  private stepOne(e: Enemy, dt: number, all: CombatantView[], noises: { x: number; z: number; r: number }[]): void {
    if (e.self.hp <= 0) {
      if (e.ai.state !== 'dead') {
        stepEnemy(e.ai, e.def, e.self, dt, { target: null, occluded: false, noises: [] }, this.rng);
        this.events.push({ t: 'combat_enemy_died', enemyId: e.id, archetype: e.def.id, lootTable: e.def.lootTable, x: e.ai.pos.x, z: e.ai.pos.z, killerId: e.lastAttacker });
        this.afterDeath(e);
      }
      e.deadFor += dt;
      if (e.deadFor >= (e.spawn.respawnSec ?? COMBAT_SERVER.corpseSec)) {
        this.enemies.delete(e.id);
        if (e.spawn.respawnSec && !(e.spawn.noRespawnFlag && this.worldFlag?.(e.spawn.noRespawnFlag))) this.spawn(e.spawn);
      }
      return;
    }
    stepDefender(e.self, dt);
    // nearest valid target (alive, ashore, tolerates players vanishing: getCombatant may return null)
    let tgt: CombatantView | null = null, td = Infinity;
    const leash = e.spawn.radius;
    for (const c of all) {
      const d = Math.hypot(c.x - e.ai.pos.x, c.z - e.ai.pos.z);
      // Encounter leash: a target kited beyond the encounter's radius from home is dropped.
      if (leash !== undefined && Math.hypot(c.x - e.ai.home.x, c.z - e.ai.home.z) > leash) continue;
      if (d < td && d <= COMBAT_SERVER.interestRadius) { tgt = c; td = d; }
    }
    if (leash !== undefined && !tgt && Math.hypot(e.ai.pos.x - e.ai.home.x, e.ai.pos.z - e.ai.home.z) > leash * (e.def.pursue ? 1 : 1.2) && ['approach', 'reposition', 'alert', 'investigate', 'block', 'retreat'].includes(e.ai.state)) { e.ai.state = 'return'; e.ai.timer = 0; e.ai.lastKnown = null; setGuard(e.self, false); }
    const prev = { x: e.ai.pos.x, z: e.ai.pos.z };
    const occluded = tgt ? this.host.occluded(e.ai.pos, tgt) : false;
    const heard = noises.filter((n) => Math.hypot(n.x - e.ai.pos.x, n.z - e.ai.pos.z) <= Math.min(n.r, e.def.perception.hearRange * 1.5)).map((n) => ({ x: n.x, z: n.z }));
    const ev = stepEnemy(e.ai, e.def, e.self, dt, { target: tgt ? { x: tgt.x, z: tgt.z } : null, occluded, noises: heard }, this.rng);
    if (e.def.wander && e.ai.state === 'idle' && !ev.startedAttack) this.roam(e, dt);
    this.keepOnGround(e, prev);
    e.target = tgt?.id ?? null;
    if (ev.calledAllies) this.alertAllies(e, ev.calledAllies);
    if (ev.startedAttack) this.events.push({ t: 'combat_telegraph', enemyId: e.id, attackId: ev.startedAttack.id, kind: ev.startedAttack.kind, windupSec: ev.startedAttack.windupSec, reach: ev.startedAttack.reach, halfArc: ev.startedAttack.halfArc });
    if (ev.strike) this.enemyStrike(e, ev.strike, all);
  }
  /** Idle roaming for enemies with `def.wander`: drift to a random standable spot near home, pause, repeat. Never leaves the leash. */
  private roam(e: Enemy, dt: number): void {
    const r = e.roam, ai = e.ai;
    if (r.wait > 0) { r.wait -= dt; return; }
    if (!r.to) {
      const a = this.roamRng() * Math.PI * 2, d = (0.35 + 0.65 * this.roamRng()) * e.def.wander!;
      const to = { x: ai.home.x + Math.sin(a) * d, z: ai.home.z + Math.cos(a) * d };
      if (!this.host.standable(to.x, to.z) || this.host.occluded(ai.pos, to)) { r.wait = 0.5; return; }
      r.to = to;
    }
    const dx = r.to.x - ai.pos.x, dz = r.to.z - ai.pos.z, dist = Math.hypot(dx, dz);
    if (dist < 0.4) { r.to = null; r.wait = 2 + this.roamRng() * 4; return; }
    const step = Math.min(dist, e.def.moveSpeed * 0.6 * dt);
    ai.pos.x += (dx / dist) * step; ai.pos.z += (dz / dist) * step;
    const want = Math.atan2(dx, dz); let dh = want - ai.heading; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    ai.heading += Math.max(-3 * dt, Math.min(3 * dt, dh));
  }
  private afterDeath(e: Enemy): void {
    const who = [...e.participants];
    this.hooks.onKill?.(e.lastAttacker, e.def.id, e.id, who);
    const enc = e.spawn.encounterId;
    if (!enc || this.cleared.has(enc)) return;
    for (const o of this.enemies.values()) if (o !== e && o.spawn.encounterId === enc && o.self.hp > 0) return;
    // Everyone who helped with any enemy of this encounter shares the credit.
    const all = new Set<string>(who);
    for (const o of this.enemies.values()) if (o.spawn.encounterId === enc) for (const p of o.participants) all.add(p);
    this.cleared.add(enc);
    this.hooks.onEncounterCleared?.([...all], enc, e.spawn.flag);
  }
  /** Re-arm an encounter (e.g. after a world reset) so it can be cleared again. */
  resetEncounter(encounterId: string): void { this.cleared.delete(encounterId); }
  /** Encounter ids already cleared this session (the persisted truth is the world flag). */
  clearedEncounters(): string[] { return [...this.cleared]; }
  /** Enemies never walk into the sea or through huts/trunks: slide along an axis, else stay put. Already-bad ground is left alone. */
  private keepOnGround(e: Enemy, prev: Vec2): void {
    const p = e.ai.pos;
    if (p.x === prev.x && p.z === prev.z) return;
    if (this.host.standable(p.x, p.z) || !this.host.standable(prev.x, prev.z)) return;
    if (this.host.standable(p.x, prev.z)) { p.z = prev.z; return; }
    if (this.host.standable(prev.x, p.z)) { p.x = prev.x; return; }
    p.x = prev.x; p.z = prev.z;
  }
  private alertAllies(src: Enemy, at: Vec2): void {
    for (const o of this.enemies.values()) {
      if (o === src || o.self.hp <= 0 || o.ai.state !== 'idle') continue;
      if (Math.hypot(o.ai.pos.x - at.x, o.ai.pos.z - at.z) <= src.def.callRadius) { o.ai.lastKnown = { ...at }; o.ai.state = 'investigate'; o.ai.timer = 0; }
    }
  }
  private enemyStrike(e: Enemy, a: NonNullable<ReturnType<typeof stepEnemy>['strike']>, all: CombatantView[]): void {
    for (const c of all) {
      if (!inEnemyAttack(a, e.ai.pos, e.ai.heading, { x: c.x, z: c.z }, COMBAT_SERVER.hitRadius)) continue;
      if (a.kind === 'ranged' && this.host.occluded(e.ai.pos, { x: c.x, z: c.z })) continue;
      const p = this.player(c.id); this.sync(c.id, p, c);
      const hit: HitInput = { damage: a.damage, staggerPower: a.staggerPower, knockback: a.knockback, armorPierce: 0, critChance: 0, critMult: 1, flankMult: 1, unawareMult: 1, parryable: a.parryable, from: { ...e.ai.pos } };
      const w = p.weapon;
      const r = resolveHit(p.def, hit, this.rng, w.blockStaminaCost || 12, w.parryWindowSec);
      if (!r.hit) continue;
      // ENEMY_DAMAGE_SCALE (rules.ts): the testing-phase dial on everything an enemy deals; boss strikes are scaled in IslandMod's host.damage.
      const dmg = scaleEnemyDamage(r.damage * COMBAT_SERVER.playerDamageScale);
      if (dmg > 0) this.host.damagePlayer(c.id, dmg);
      if (r.parried) { parryStagger(e.self); e.ai.attack = null; p.riposteLeft = COMBAT_SERVER.riposteSec; }
      this.events.push({ t: 'combat_hit', attackerId: e.id, targetId: c.id, targetKind: 'player', damage: round1(dmg), crit: false, blocked: r.blocked, parried: r.parried, guardBroken: r.guardBroken, staggered: r.staggered, knockback: r.knockback, killed: false, attackId: a.id });
    }
  }
}
const round1 = (n: number) => Math.round(n * 10) / 10;
const wrap = (a: number) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

// ───────── adapter onto the existing swimmer state (integration owner wires the call site) ─────────
import type { World } from './world/world.js';
import { presencePos } from './world/deck.js';
/** The slice of LandStore / LandProgress this system needs. */
export interface LandLike {
  itemCount(playerId: string, item: ItemId): number;
  spend(playerId: string, cost: { item: ItemId; qty: number }[]): boolean;
  progress(playerId: string): { weaponTiers: Partial<Record<string, number>>; equipped?: WeaponId; items?: Record<string, number> };
}
/** Ashore players are swimmers today; swap this one function if on-foot state moves. */
/** Default terrain: dry island ground clear of buildings and trunks; sight lines blocked by the same structures. */
export const islandTerrain = {
  standable: (x: number, z: number): boolean => !!landAt(x, z) && !pushOutOfStructures(x, z, 0.45).blocked,
  occluded: (a: Vec2, b: Vec2): boolean => {
    const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(d / 0.75));
    for (let i = 1; i < n; i++) { const t = i / n; if (pushOutOfStructures(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, 0.05).blocked) return true; }
    return false;
  },
};
/** A player who is aboard (not a swimmer): helm, a station post, or walking the deck. World position = ship pose + deck offset. */
function aboardView(world: World, id: string): CombatantView | null {
  const ship = world.shipOfPlayer(id); if (!ship) return null;
  const crew = ship.crew.find(c => c.playerId === id); if (!crew) return null;
  const pres = world.deck.get(id);
  const walking = pres?.atPost === false;
  const stance: Stance = walking ? 'deck' : crew.station === 'helm' ? 'helm' : 'post';
  // Ship-local (+X port, +Z bow) to world, rotated by the heading.
  const p = pres ? presencePos(pres, world.lastNow) : { x: 0, z: 0 };
  const sin = Math.sin(ship.heading), cos = Math.cos(ship.heading);
  return { id, x: ship.x + p.x * cos + p.z * sin, z: ship.z - p.x * sin + p.z * cos, hp: 30, maxHp: 30, alive: !ship.sinking, ashore: false, stance };
}
export function worldCombatHost(world: World, land: LandLike, terrain: { standable(x: number, z: number): boolean; occluded(a: Vec2, b: Vec2): boolean } = islandTerrain): CombatHost {
  const view = (id: string): CombatantView | null => {
    const sw = world.swimmers.get(id);
    if (sw) return { id, x: sw.state.x, z: sw.state.z, hp: sw.state.hp, maxHp: 30, alive: sw.state.phase !== 'dead' && sw.state.hp > 0 && sw.respawnIn <= 0, ashore: !!sw.ashore, stance: sw.ashore ? 'island' : 'water' };
    return aboardView(world, id);
  };
  return {
    getCombatant: view,
    combatants: () => [...world.swimmers.keys()].map(view).filter((v): v is CombatantView => !!v),   // swimmers only: enemies never target the deck
    damagePlayer: (id, amount) => { const sw = world.swimmers.get(id); if (sw && amount > 0) { sw.pendingDamage += amount; sw.lastHit = 'other'; } },
    itemCount: (id, item) => land.itemCount(id, item),
    spendItem: (id, item, qty) => land.spend(id, [{ item, qty }]),
    // Ownership = the recorded tier, or the best `${family}_t${n}` weapon item the player holds (wreck loot grants items).
    unlockedTier: (id, family) => {
      const p = land.progress(id); let best = p.weaponTiers[family] ?? 0;
      for (let t = 4; t > best; t--) if ((p.items?.[`${family}_t${t}`] ?? 0) > 0) { best = t; break; }
      return best;
    },
    ownsFound: (id, w) => (land.progress(id).items?.[w] ?? 0) > 0,
    equipped: (id) => land.progress(id).equipped,
    setEquipped: (id, w) => { land.progress(id).equipped = w; },
    occluded: terrain.occluded, standable: terrain.standable,
  };
}

/** Structural slice of saltborn Encounter (shared/src/saltborn/zones.ts) so any island layout can feed combat. */
export interface EncounterLike { id: string; flag: string; x?: number; z?: number; radius?: number; spawns: readonly { archetype: EnemyArchetypeId; x: number; z: number }[] }
/**
 * Spawn every enemy of each encounter whose world flag is not already set (the persisted truth that it was cleared).
 * Ids are `${encounterId}:${i}`; enemies face the encounter's centre so they do not start with their backs turned.
 * Returns the number of enemies spawned.
 */
export function spawnEncounters(sys: CombatSystem, encounters: readonly EncounterLike[], isCleared: (flag: string) => boolean = () => false): number {
  let n = 0;
  for (const e of encounters) {
    if (isCleared(e.flag)) continue;
    e.spawns.forEach((s, i) => {
      const heading = e.x !== undefined && e.z !== undefined && (s.x !== e.x || s.z !== e.z) ? Math.atan2(e.x - s.x, e.z - s.z) : 0;
      sys.spawn({ id: `${e.id}:${i}`, archetype: s.archetype, x: s.x, z: s.z, heading, encounterId: e.id, flag: e.flag, radius: e.radius }); n++;
    });
  }
  return n;
}
