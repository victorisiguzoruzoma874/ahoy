// Integration host for the island upgrade (lead). Owns the QuestService, CombatSystem and merchant stock, and is the ONLY
// place that connects them to Game (players, swimmers, profiles, LandStore). Game calls: onJoin / onLeave / handle / step.
import {
  COMBAT_C2S_TYPES, ISLANDS_C2S_TYPES, QUEST_C2S_TYPES, islandNear, playerLevel, rollLoot, saltbornLayout, normalizeWeapons, makeRng,
  islandById, ISLANDS, islandLayout, caveSnakes, wraithSpawnPlan, wraithVariant, tigerSpawnPlan, hushwaterSpawnPlan, primateSpawnPlan, wolfSpawnPlan, scaleEnemyDamage, KILLER_CROC_DOWN_FLAG, type ClientMessage, type ServerMessage,
  npcPlaceAt, tradeOfNpc, CASTAWAY_DIALOGUE, CASTAWAY_NPCS, castawayOf, castawayPosition, SALTBORN_DIALOGUE, SALTBORN_NPCS, SALTBORN_QUESTS, npcPosition, VOYAGE, VOYAGE_CHAIN, VOYAGE_DIALOGUES, VOYAGE_NPCS, VOYAGE_QUESTS, VOYAGE_ZONE,
  anchoragePos, activeChampionStep, countPrize, championSpot, voyageNpcPosition, stepByChampion, castCheck, rollCatch, spotById, VOYAGE_BAIT, bindOf, bindPointById, bindIslandAt, withBind, restPointById, voyageDay, withRest, withReadyDay, timerDue, VOYAGE_QUEST, VOYAGE_HULL_READY_FLAG, canPassStormWall, barrierPush, diveGateReason, stormWall, stormWallPush, STORM_WALL_NOTICE,
} from '@ahoy/shared';
import type { Game, Player } from './game.js';
import { CombatSystem, canFight, islandTerrain, worldCombatHost } from './combat.js';
import { QuestService } from './quests.js';
import { IslandRuntime } from './islands-mod/runtime.js';
import { handleMerchantMsg, type StockState } from './islands-mod/merchant-handler.js';

const has = (list: readonly string[], t: string) => list.includes(t);

export class IslandMod {
  readonly quests: QuestService;
  readonly combat: CombatSystem;
  readonly runtime: IslandRuntime;
  private readonly stock: StockState = new Map();
  private readonly lootRng = makeRng(0x1510);
  /** encounter id -> enemy ids still alive (not persisted: encounters re-arm on restart unless cleared). */
  private readonly alive = new Map<string, Set<string>>();
  private readonly encounterOf = new Map<string, string>();

  constructor(private readonly game: Game) {
    const anchorage = anchoragePos();
    this.quests = new QuestService({
      progress: pid => game.land.progress(pid),
      setProgress: (pid, p) => game.land.setProgress(pid, p),
      pos: pid => { const sw = game.world.swimmers.get(pid); return sw && sw.ashore && sw.state.phase !== 'dead' ? { x: sw.state.x, z: sw.state.z } : null; },
      addGold: (pid, n) => { const pl = game.players.get(pid); if (pl && n > 0) { pl.profile.gold += Math.floor(n); game.profileChanged(pl); } },
      world: game.land.world,
      now: () => game.now(),
      send: (pid, msg) => game.send(pid, msg),
      broadcast: msg => { for (const pl of game.players.values()) game.sendTo(pl, msg); },
      // Shipwright: once the supplies are delivered, "ready by tomorrow" starts on the player's own voyage clock.
      onEffects: (pid, fx) => {
        if (fx.some(e => e.t === 'objective_done' && e.quest === VOYAGE_QUEST.hull && e.objective === 'supplies')) {
          const p = game.land.progress(pid);
          p.flags = withReadyDay(p.flags, voyageDay(p.flags, game.now()) + VOYAGE.shipwright.readyAfterDays);
        }
      },
    }, {
      quests: [...SALTBORN_QUESTS, ...VOYAGE_QUESTS],
      npcs: [...SALTBORN_NPCS, ...VOYAGE_NPCS, ...CASTAWAY_NPCS],
      dialogues: [...SALTBORN_DIALOGUE, ...VOYAGE_DIALOGUES, ...CASTAWAY_DIALOGUE],
      positions: n => (castawayOf(n.id) ? castawayPosition(n.id) : VOYAGE_NPCS.some(v => v.id === n.id) ? voyageNpcPosition(n.id) : npcPosition(n)),
      livePositions: (n, ms) => (tradeOfNpc(n) ? npcPlaceAt(n, ms) : npcPosition(n)),
      zones: [{ id: VOYAGE_ZONE.anchorage, x: anchorage.x, z: anchorage.z, radius: anchorage.radius }],
    });
    this.combat = new CombatSystem(worldCombatHost(game.world, game.land));
    const w = game.world;
    this.runtime = new IslandRuntime({
      ashore: () => [...w.swimmers].filter(([, sw]) => sw.ashore && sw.state.phase !== 'dead').map(([id, sw]) => ({ id, x: sw.state.x, z: sw.state.z })),
      progress: pid => game.land.progress(pid),
      grantItem: (pid, item, qty) => this.quests.grant(pid, item, qty),
      grantReward: (pid, rewardId, bundle) => game.land.grant(pid, rewardId, bundle),
      addGold: (pid, n) => { const pl = game.players.get(pid); if (pl && n > 0) { pl.profile.gold += Math.floor(n); game.profileChanged(pl); } },
      setWorldFlag: flag => game.land.setWorldFlag(flag),
      worldFlags: () => game.land.world.flags,
      report: (pid, ev) => this.quests.report(pid, ev),
      // Boss strikes (source 'boss:*': Wreck Captain, Empress, Gorgath, Gorrak) are enemy damage and take ENEMY_DAMAGE_SCALE; environmental
      // hazards (gas, cold, fire: any other source) are not enemies and stay at full strength.
      damage: (pid, amount, source) => { const sw = w.swimmers.get(pid); const n = source.startsWith('boss:') ? scaleEnemyDamage(amount) : amount; if (sw && n > 0) { sw.pendingDamage += n; sw.lastHit = 'other'; } },
      shove: (pid, dx, dz) => { const sw = w.swimmers.get(pid); if (sw && sw.ashore && sw.state.phase !== 'dead') { sw.state.x += dx; sw.state.z += dz; } },
      send: (pid, msg) => game.send(pid, msg),
      rng: () => this.lootRng(),
    });
    this.combat.bossTarget = { pos: () => this.runtime.bossPos(), hit: (pid, dmg) => this.runtime.onPlayerHit(pid, dmg) };
    // Whisper Steps' Blackwing Empress, fought inside the summit altar cave.
    // Hushwater's Gorgath joins it: every cave lair is a boss target resolved exactly alike.
    this.combat.bossTargets = this.runtime.lairs.map(l => ({ pos: () => l.pos(), hit: (pid: string, dmg: number) => l.onPlayerHit(pid, dmg), radius: () => l.bodyRadius }));
    this.combat.worldFlag = flag => game.land.world.flags.includes(flag);
    w.diveHooks = {
      breathMult: pid => this.runtime.breathMultiplier(pid),
      onDiver: (pid, x, z, d) => { this.runtime.onDiver(pid, x, z, d); },
      gate: (pid, x, z) => diveGateReason(game.land.progress(pid).items, x, z),   // tide charm at Sleeper's Isle
    };
    w.walkBlock = (x, z) => barrierPush(x, z, game.land.world.flags);   // Rumour Rock fallen-rock barrier
    // Home port: dying ashore on the island you bound to wakes you at its lighthouse.
    w.respawnHook = (pid, x, z) => {
      const point = bindPointById(bindOf(game.land.progress(pid).flags));
      return point && bindIslandAt(x, z) === point.islandId ? { x: point.x, z: point.z } : null;
    };
    this.armEncounters();
    this.armChampions();
    this.armWildlife();
    this.armWraiths();
    this.armHushwater();
    this.armPrimates();
    this.armWolves();
    this.armTigers();
  }

  /** Whisper Steps' ghosts: roamers across the island and guards on the summit plaza (plan + numbers: shared wraith-spawns.ts / WRAITH_TUNING). */
  private armWraiths(): void {
    for (const w of wraithSpawnPlan()) this.combat.spawn({ id: w.id, archetype: 'wraith', x: w.x, z: w.z, heading: w.heading, respawnSec: w.respawnSec, radius: w.leash, variant: wraithVariant(w.role, w.wander) });
  }

  /**
   * Hushwater: 14 marsh crocodiles lying at the water's edge and 4 Killer Croc guards on the porch of the waterfall cave (plan + numbers:
   * shared hushwater-spawns.ts / HUSHWATER_TUNING). While `flag_killer_croc_down` (Gorgath beaten) is set the guards neither spawn nor respawn;
   * the crocs always come back (120 s).
   */
  private armHushwater(): void {
    const bossDown = this.game.land.world.flags.includes(KILLER_CROC_DOWN_FLAG);
    for (const p of hushwaterSpawnPlan()) {
      if (p.noRespawnFlag && bossDown) continue;
      this.combat.spawn({ id: p.id, archetype: p.archetype, x: p.x, z: p.z, heading: p.heading, respawnSec: p.respawnSec, radius: p.leash, noRespawnFlag: p.noRespawnFlag, variant: p.wander ? { wander: p.wander } : undefined });
    }
  }

  /**
   * Saltwick's and Lone Palm's chimpanzee troops (3 of 4 each), gorilla families (3 each: a silverback and 2 gorillas) and, on Saltwick, the honour
   * guard of the boss Mound (2 silverbacks at the gate, gorillas and chimps inside the stones): server-side enemies (plan + numbers: shared
   * primate-spawns.ts / PRIMATE_TUNING). They wander near home, fight only when a player comes close, never leave their leash (16 m; 30 m for the
   * guard, which keeps them in the arena) and come back after dying (90 s; 150 s for the guard).
   */
  private armPrimates(): void {
    for (const p of primateSpawnPlan()) this.combat.spawn({ id: p.id, archetype: p.archetype, x: p.x, z: p.z, heading: p.heading, respawnSec: p.respawnSec, radius: p.leash, variant: { wander: p.wander } });
  }

  /**
   * Turtle Cove's wolves (plan + numbers: shared wolf-spawns.ts / WOLF_TUNING): a pack of 8 round the mouth of the boss cave, led by the huge boss wolf, and
   * 6 inside the cave. They wander near home, hunt a player who comes close (the pack answers when one spots you), never leave their leash and return
   * after dying. The ones outside are kept only on standable ground (a spot that is not is pulled toward the leader's spot until it is).
   */
  private armWolves(): void {
    const plan = wolfSpawnPlan(), lead = plan.find(w => w.archetype === 'wolf_boss');
    for (const w of plan) {
      let { x, z } = w;
      if (!w.inside) {
        for (let k = 0; k < 10 && !islandTerrain.standable(x, z) && lead; k++) { x += (lead.x - x) * 0.25; z += (lead.z - z) * 0.25; }
        if (!islandTerrain.standable(x, z)) continue;
      }
      this.combat.spawn({ id: w.id, archetype: w.archetype, x, z, heading: w.heading, respawnSec: w.respawnSec, radius: w.leash, variant: { wander: w.wander } });
    }
  }

  /** The island tigers (plan + numbers: shared tiger-spawns.ts / TIGER_TUNING): they stalk, bite and spring, are easy to kill and drop tiger fangs that sell well. */
  private armTigers(): void {
    for (const t of tigerSpawnPlan()) this.combat.spawn({ id: t.id, archetype: 'tiger', x: t.x, z: t.z, heading: t.heading, respawnSec: t.respawnSec, radius: t.leash, variant: { wander: t.wander } });
  }

  /** Combat wildlife (separate from the decorative fauna): snakes in the caves, a boar defends each island's high ground. */
  private armWildlife(): void {
    // Snakes live in the cave interiors (shared/caves.ts owns their homes); a short leash keeps them on the open floor.
    for (const s of caveSnakes()) this.combat.spawn({ id: `wild:snake:${s.id}`, archetype: 'snake', x: s.x, z: s.z, heading: 0, respawnSec: 90, radius: 3 });
    for (const def of ISLANDS) {
      const pois = islandLayout(def).pois;
      const place = (kind: string, archetype: 'snake' | 'boar', count: number, ring: number, tag: string) => {
        for (const poi of pois.filter(p => p.kind === kind)) for (let i = 0; i < count; i++) {
          // Walk a ring around the site until a standable spot turns up.
          for (let k = 0; k < 12; k++) {
            const a = (i * 2.4 + k * 0.9) + poi.yaw, r = ring + (k % 3);
            const x = poi.x + Math.sin(a) * r, z = poi.z + Math.cos(a) * r;
            if (!islandTerrain.standable(x, z)) continue;
            this.combat.spawn({ id: `wild:${tag}:${poi.id}:${i}`, archetype, x, z, heading: a + Math.PI, respawnSec: 120, radius: 14 });
            break;
          }
        }
      };
      place('ridge', 'boar', 1, 5, 'boar');
      place('lookout', 'boar', 1, 5, 'boar');
    }
  }

  /** One named faction champion per island of the voyage chain. They return after `respawnSec` so a retry is always possible. */
  private armChampions(): void {
    for (const s of VOYAGE_CHAIN) {
      const p = championSpot(s);
      this.combat.spawn({
        id: `${s.champion.id}:0`, archetype: 'elite', x: p.x, z: p.z, respawnSec: VOYAGE.champion.respawnSec, radius: VOYAGE.champion.leashRadius,
        variant: { hp: VOYAGE.steps[s.faction].hp },
      });
    }
  }

  /** Spawn each Saltborn encounter's enemies unless that encounter was already cleared. */
  private armEncounters(): void {
    for (const enc of saltbornLayout().encounters) {
      if (this.game.land.world.clearedEncounters.includes(enc.id)) continue;
      const ids = new Set<string>();
      enc.spawns.forEach((s, i) => {
        const id = `${enc.id}:${i}`;
        this.combat.spawn({ id, archetype: s.archetype, x: s.x, z: s.z });
        ids.add(id); this.encounterOf.set(id, enc.id);
      });
      this.alive.set(enc.id, ids);
    }
  }

  onJoin(player: Player): void { this.syncWeapons(player.id); this.quests.onJoin(player.id); }
  onLeave(player: Player): void { this.combat.forget(player.id); this.castAt.delete(player.id); this.stormNoticeAt.delete(player.id); }

  /** Returns true when the message belonged to the island upgrade (handled or refused). */
  handle(player: Player, msg: ClientMessage): boolean {
    const t = msg.t as string;
    if (has(QUEST_C2S_TYPES, t)) { this.quests.handle(player.id, msg as never); return true; }
    if (has(COMBAT_C2S_TYPES, t)) {
      this.syncWeapons(player.id);
      const res = this.combat.handle(player.id, msg as never);
      this.game.sendTo(player, res);
      const st = this.combat.status(player.id);
      if (st) this.game.sendTo(player, st);
      return true;
    }
    if (t === 'isl_rest') { this.rest(player, (msg as unknown as { point: string }).point); return true; }
    if (t === 'isl_bind') { this.bind(player, (msg as unknown as { point: string }).point); return true; }
    if (t === 'isl_fish') { this.fish(player, (msg as unknown as { spot: string }).spot); return true; }
    if (t === 'isl_gate') { this.runtime.tryGate(player.id, (msg as { gateId: string }).gateId); return true; }
    if (has(ISLANDS_C2S_TYPES, t)) { this.merchant(player, msg as never); return true; }
    return false;
  }

  /** Set the player's home port. Must be ashore within reach of that lighthouse; says what happened either way. */
  private bind(player: Player, pointId: string): void {
    const say = (ok: boolean, message: string) => this.game.send(player.id, { t: 'quest_result', ok, message });
    const sw = this.game.world.swimmers.get(player.id);
    const point = bindPointById(pointId);
    if (!point) return say(false, 'That is not a home port.');
    if (!sw || !sw.ashore || sw.state.phase === 'dead') return say(false, 'You must be standing at the lighthouse.');
    if (Math.hypot(sw.state.x - point.x, sw.state.z - point.z) > VOYAGE.bind.reachM + 1.5) return say(false, 'Too far from the lighthouse.');
    const p = this.game.land.progress(player.id);
    if (bindOf(p.flags) === point.id) return say(true, `${point.name} is already your home port.`);
    p.flags = withBind(p.flags, point.id);
    this.quests.sync(player.id);
    say(true, `Home port set: ${point.name}.`);
  }

  /** Sleep at a tavern door: pays the price, skips this player's own voyage clock forward, and finishes any work that is due. */
  private rest(player: Player, pointId: string): void {
    const say = (ok: boolean, message: string) => this.game.send(player.id, { t: 'quest_result', ok, message });
    const sw = this.game.world.swimmers.get(player.id);
    const point = restPointById(pointId);
    if (!point) return say(false, 'There is no bed here.');
    if (!sw || !sw.ashore || sw.state.phase === 'dead') return say(false, 'You must be standing at the tavern door.');
    if (Math.hypot(sw.state.x - point.x, sw.state.z - point.z) > VOYAGE.rest.reachM + 1.5) return say(false, 'Too far from the tavern door.');
    const prof = player.profile;
    if (prof.gold < VOYAGE.rest.price) return say(false, `A bed costs ${VOYAGE.rest.price} gold, and you do not have it.`);
    prof.gold -= VOYAGE.rest.price;
    this.game.profileChanged(player);
    const p = this.game.land.progress(player.id);
    p.flags = withRest(p.flags, VOYAGE.rest.days);
    const done = this.finishDueWork(player.id);
    this.quests.sync(player.id);
    say(true, `You sleep until morning. It is day ${voyageDay(p.flags, this.game.now())} of your voyage.${done ? ' Wright Tolliver\'s work on your hull is done.' : ''}`);
  }

  /** Shipwright timer: when the player's voyage day reaches the ready day, flag the work as done. Returns true if it just finished. */
  private finishDueWork(pid: string): boolean {
    const p = this.game.land.progress(pid);
    if (!timerDue(p.flags, this.game.now())) return false;
    p.flags = [...withReadyDay(p.flags, undefined), VOYAGE_HULL_READY_FLAG];
    return true;
  }
  /** A ship was seized: it counts toward the player's active chain step. The last one needed breaks the fleet, same as beating the champion. */
  onPrizeSeized(pid: string): void {
    const p = this.game.land.progress(pid);
    const step = activeChampionStep(p);
    if (!step) return;
    const r = countPrize(p.flags, step);
    p.flags = r.flags;
    const left = VOYAGE.boarding.prizesNeeded - r.n;
    if (!r.defeated) { this.game.send(pid, { t: 'quest_result', ok: true, message: `Prize taken from ${step.champion.name}'s fleet. ${left} more to break it.` }); return; }
    this.quests.report(pid, { kind: 'kill', target: step.champion.id });
    this.game.send(pid, { t: 'dialogue', view: { npc: step.champion.id, node: 'defeat', text: step.champion.defeatLine, choices: [], opens: [] } });
  }
  private timerAcc = 0;
  private checkTimers(dt: number): void {
    this.timerAcc += dt; if (this.timerAcc < 1) return; this.timerAcc = 0;
    for (const pl of this.game.players.values()) {
      if (!this.finishDueWork(pl.id)) continue;
      this.quests.sync(pl.id);
      this.game.send(pl.id, { t: 'quest_result', ok: true, message: 'Wright Tolliver\'s work on your hull should be done by now.' });
    }
  }

  private readonly castAt = new Map<string, number>();
  /** Cast a line at a fishing rack: needs a rod and one bait (bait is spent either way). Every refusal says what is missing. */
  private fish(player: Player, spotId: string): void {
    const no = (message: string) => this.game.send(player.id, { t: 'quest_result', ok: false, message });
    const sw = this.game.world.swimmers.get(player.id);
    if (!sw || !sw.ashore || sw.state.phase === 'dead') return no('You must be standing ashore to fish.');
    const spot = spotById(spotId);
    if (!spot || Math.hypot(sw.state.x - spot.x, sw.state.z - spot.z) > VOYAGE.fishing.spotReachM + 1.5) return no('There is no fishing rack within reach.');
    const chk = castCheck(this.game.land.progress(player.id).items);
    if (!chk.ok) return no(chk.reason);
    const now = this.game.now();
    if (now - (this.castAt.get(player.id) ?? -Infinity) < VOYAGE.fishing.castCooldownSec * 1000) return no('Your line is still in the water.');
    this.castAt.set(player.id, now);
    this.game.land.spend(player.id, [{ item: VOYAGE_BAIT, qty: 1 }]);
    const fish = rollCatch(() => this.lootRng());
    if (!fish) { this.quests.sync(player.id); return no('Nothing bites. The bait is gone.'); }
    this.quests.grant(player.id, fish, 1);   // quest_state carries the "+1 <fish>" toast and the new bait count
  }

  private merchant(player: Player, msg: Parameters<typeof handleMerchantMsg>[0]): void {
    const sw = this.game.world.swimmers.get(player.id);
    // Merchants are on islands: you must be standing ashore (not aboard, swimming or dead).
    const here = sw && sw.ashore && sw.state.phase !== 'dead' ? islandNear(sw.state.x, sw.state.z, 1.2) : null;
    const prof = player.profile;
    const { reply, facts } = handleMerchantMsg(msg, {
      gold: prof.gold, materials: prof.materials, level: playerLevel(prof.xp), reputation: prof.reputation,
      land: this.game.land.progress(player.id), nearIsland: here?.id ?? null,
    }, this.stock);
    if (reply.t === 'isl_tx' && reply.ok) {
      prof.gold = facts.gold; prof.materials = facts.materials;
      this.game.land.setProgress(player.id, facts.land);
      this.syncWeapons(player.id);
      this.quests.pushState(player.id);   // the client's inventory / weapon slots follow the purchase
      this.game.profileChanged(player);
    }
    this.game.sendTo(player, reply);
  }

  /** Weapons found or bought are items (`dagger_t1`...); combat reads LandProgress.weaponTiers. Keep them in step. */
  private syncWeapons(pid: string): void {
    const p = this.game.land.progress(pid), n = normalizeWeapons(p);
    if (n !== p) this.game.land.setProgress(pid, n);
  }

  private nearSaltborn = new Set<string>();
  private departTimer = 0;
  /** Tell the quest chain when a crew sails away from Saltborn Cay (the 'sail onward' step). */
  private checkDepartures(dt: number): void {
    this.departTimer += dt; if (this.departTimer < 1) return; this.departTimer = 0;
    const isl = islandById('saltborn_cay'); if (!isl) return;
    for (const pl of this.game.players.values()) {
      const ship = pl.shipId ? this.game.world.ships.get(pl.shipId) : undefined;
      if (!ship) { this.nearSaltborn.delete(pl.id); continue; }
      const d = Math.hypot(ship.x - isl.x, ship.z - isl.z);
      if (d < isl.radius + 60) this.nearSaltborn.add(pl.id);
      else if (d > isl.radius + 200 && this.nearSaltborn.delete(pl.id)) this.quests.departed(pl.id);
    }
  }

  private readonly sailShips = new Set<string>();
  private readonly stormNoticeAt = new Map<string, number>();
  /**
   * Storm wall around Lone Palm: a player ship inside it without a Stormcaller's sail on board is stopped at the rim and
   * told why (never a silent block). Cheap: a few ships, no allocation unless a ship actually hits the wall.
   */
  private stepStormWall(): void {
    if (!VOYAGE.stormWall.enabled) return;
    const wall = stormWall();
    const sails = this.sailShips; sails.clear();
    for (const pl of this.game.players.values()) if (pl.shipId && canPassStormWall(this.game.land.progress(pl.id).items)) sails.add(pl.shipId);
    for (const pl of this.game.players.values()) {
      const ship = pl.shipId ? this.game.world.ships.get(pl.shipId) : undefined;
      if (!ship || sails.has(ship.id)) continue;
      if (Math.abs(ship.x - wall.x) > wall.radius || Math.abs(ship.z - wall.z) > wall.radius) continue;
      const push = stormWallPush(ship.x, ship.z);
      if (!push) continue;
      ship.x = push.x; ship.z = push.z; ship.speed *= VOYAGE.stormWall.hitSpeedMult;
      const t = this.game.now(), last = this.stormNoticeAt.get(pl.id) ?? -Infinity;
      if (t - last >= VOYAGE.stormWall.noticeCooldownSec * 1000) {
        this.stormNoticeAt.set(pl.id, t);
        this.game.send(pl.id, { t: 'quest_result', ok: false, message: STORM_WALL_NOTICE });
      }
    }
  }

  /** Run after stepSwimmers each tick. */
  step(dt: number): void {
    this.checkDepartures(dt);
    this.checkTimers(dt);
    this.stepStormWall();
    const events = this.combat.step(dt);
    this.runtime.step(dt);
    if (!events.length && !this.combat.enemyCount()) return;
    for (const e of events) {
      if (e.t === 'combat_enemy_died') this.onEnemyDied(e);
      for (const pl of this.game.players.values()) if (pl.conn && this.nearEvent(pl.id, e)) this.game.sendTo(pl, e);
    }
  }

  private nearEvent(pid: string, e: object): boolean {
    const me = this.combat.where(pid); if (!me) return false;   // swimmers and players aboard alike
    const { x, z } = e as { x?: number; z?: number };
    return x === undefined || z === undefined || Math.hypot(me.x - x, me.z - z) < 90;
  }

  private onEnemyDied(e: { enemyId: string; lootTable: string; killerId: string | null }): void {
    const killer = e.killerId;
    if (killer && this.game.players.has(killer)) {
      // Loot is rolled server-side and granted through the quest engine, which updates LandProgress.items and any
      // 'collect' objective. A dead enemy emits one died event, so a drop cannot be granted twice.
      for (const d of rollLoot(e.lootTable, () => this.lootRng())) if (d.qty > 0) this.quests.grant(killer, d.item, d.qty);
      const prefix = e.enemyId.split(':')[0];
      this.quests.report(killer, { kind: 'kill', target: prefix });
      // A champion speaks their own defeat line (shown through the normal dialogue box; no choices).
      const step = stepByChampion(prefix);
      if (step) this.game.send(killer, { t: 'dialogue', view: { npc: step.champion.id, node: 'defeat', text: step.champion.defeatLine, choices: [], opens: [] } });
    }
    const enc = this.encounterOf.get(e.enemyId);
    const left = enc ? this.alive.get(enc) : undefined;
    if (enc && left) {
      left.delete(e.enemyId);
      if (left.size === 0) {
        const def = saltbornLayout().encounters.find(x => x.id === enc);
        this.alive.delete(enc);
        if (def) {
          const credit = new Set<string>(killer ? [killer] : []);
          for (const [pid, sw] of this.game.world.swimmers) if (sw.ashore && Math.hypot(sw.state.x - def.x, sw.state.z - def.z) <= def.radius + 25) credit.add(pid);
          this.quests.encounterCleared([...credit], enc, def.flag);
        }
      }
    }
  }

  /** Per-snapshot interest view for an ashore player. */
  enemiesFor(pid: string): ServerMessage | null {
    const me = this.combat.where(pid);
    if (!me || !canFight(me)) return null;   // ashore or walking the deck; not at the helm, a post, or in the water
    const enemies = this.combat.views({ x: me.x, z: me.z });
    return enemies.length ? { t: 'combat_enemies', enemies } : null;
  }
}
