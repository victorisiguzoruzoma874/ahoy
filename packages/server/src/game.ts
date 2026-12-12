// Game: owns the world, profiles and connected players. Socket-agnostic — inject `send`/`close` per connection.
// Construction has no side effects (no timers, no disk) unless `dataDir` is given (then profiles are loaded from it).
import { LandStore } from './land-store.js';
import { IslandMod } from './island-mod.js';
import {
  DECK, FACTION_IDS, HARBOR_POSITIONS, HARBOR_RADIUS, MAX_CHAT_LEN, MAX_PLAYER_NAME, MERCHANT, PROTOCOL_VERSION,
  SNAPSHOT_RATE, TICK_RATE, WORLD_SIZE, NETWORK, type SnapshotMessage,
  type ClientMessage, type HarborPublic, type PlayerProfile, type ServerMessage, type VoyageResult,
} from '@ahoy/shared';
import { SERVER } from './config.js';
import { handleLobbyMessage } from './lobby.js';
import { settleWarIfDue } from './war.js';
import { Accounts } from './accounts.js';
import { CampaignDirector } from './campaign.js';
import { VoyagePersistence } from './persistence.js';
import { ProfileStore } from './profiles.js';
import { parseRaw, validate } from './session.js';
import { RateLimiter, sanitizeText, type Rng } from './util.js';
import { bindGameplay, captainAbandon, handleSeaMessage, onShipSunk, onShipCaptured, onHullRepaired, onPrizeTaken } from './voyage.js';
import { removeSwimmer } from './world/swimmers.js';
import { type ServerShip } from './world/ship.js';
import { World } from './world/world.js';

export interface Conn {
  id: number;
  send(msg: ServerMessage): void;
  close(): void;
  playerId: string | null;
  limiter: RateLimiter;
  /** Cosmetic saves: burst of two, then one every two seconds per connection. */
  appearanceLimiter: RateLimiter;
  floodWarned: boolean;
  ip: string;
  authPending: boolean;
}

export interface Player {
  id: string;
  profile: PlayerProfile;
  conn: Conn | null;
  shipId: string | null;
  /** ms epoch when the current voyage (launch or join) began. */
  voyageStartedAt: number;
  ackSeq: number;
  chatLimiter: RateLimiter;
  fireLimiter: RateLimiter;
  /** v4 Phase C: deck_pos token bucket (DECK.posBurst, DECK.posPerSec); excess is dropped silently. */
  deckLimiter: RateLimiter;
  /** v4 Phase C: ms of the last "Guns not loaded" error (AMMO_RACK rack_empty), for rate limiting. */
  rackWarnAt: number;
  /** A voyage that ended while this player was offline; delivered on reconnect. */
  pendingVoyageEnd: VoyageResult | null;
}

export interface GameOptions {
  /** Directory for profiles.json persistence; null/undefined = in-memory only. */
  dataDir?: string | null;
  /** File name inside dataDir (default profiles.json). */
  dataFile?: string;
  rng?: Rng;
  now?: () => number;
  log?: (...args: unknown[]) => void;
}

export class Game {
  readonly store: ProfileStore;
  /** Land/island progression (quests, items, world flags); persisted in the checkpoint. */
  readonly land = new LandStore();
  /** Quests, combat and merchants for the island upgrade (constructed after the world exists). */
  island!: IslandMod;
  readonly accounts: Accounts;
  readonly persistence: VoyagePersistence;
  readonly world: World;
  /** Campaign "The Drowned Crown": objective judge, story ships and rewards. */
  readonly campaign: CampaignDirector;
  readonly players = new Map<string, Player>();
  readonly rng: Rng;
  readonly now: () => number;
  readonly log: (...args: unknown[]) => void;
  readonly harbors: HarborPublic[] = FACTION_IDS.map(f => ({ faction: f, x: HARBOR_POSITIONS[f].x, z: HARBOR_POSITIONS[f].z, radius: HARBOR_RADIUS }));
  /** Set while a captain scuttles their own ship, so the sink hook can label the outcome 'abandoned'. */
  scuttlingPlayerId: string | null = null;

  private snapshotCache = new Map<number, { shipId: string; lists: Record<string, { signature: string; sentAt: number }> }>();
  private conns = new Set<Conn>();
  private nextConnId = 1;
  private ticks = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStepAt = 0;
  private accumulator = 0;
  private lobbyTimer = 0;
  private saveTimer = 0;

  constructor(opts: GameOptions = {}) {
    this.rng = opts.rng ?? Math.random;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((...a) => console.log('[ahoy]', ...a));
    this.store = new ProfileStore(opts.dataDir ?? null, this.now(), opts.dataFile);
    if (opts.dataDir) this.store.load();
    this.accounts = new Accounts(opts.dataDir ?? null);
    this.persistence = new VoyagePersistence(opts.dataDir ?? null);
    this.world = new World(this.rng, { onShipSunk: (ship, by, split) => onShipSunk(this, ship, by, split), onShipCaptured: (ship, byPlayerId) => onShipCaptured(this, ship, byPlayerId),
      onHullRepaired: (ship, done) => { this.campaign.onRepair(ship); onHullRepaired(this, ship, done); }, onPrizeTaken: (playerId, prize) => { onPrizeTaken(this, playerId, prize); this.island.onPrizeSeized(playerId); } }, this.now());
    this.campaign = new CampaignDirector(this);
    this.world.story = this.campaign;
    this.persistence.restore(this);
    this.island = new IslandMod(this);
    bindGameplay(this);
  }

  // ───────── Lifecycle ─────────

  /** Start the fixed-tick loop (TICK_RATE Hz, catches up at most 5 ticks). */
  start(): void {
    if (this.timer) return;
    this.lastStepAt = performance.now();
    this.timer = setInterval(() => {
      const t = performance.now();
      this.accumulator = Math.min(this.accumulator + (t - this.lastStepAt) / 1000, 5 / TICK_RATE);
      this.lastStepAt = t;
      const dt = 1 / TICK_RATE;
      while (this.accumulator >= dt - 1e-9) {
        this.accumulator -= dt;
        try { this.step(); } catch (err) { this.log('tick error', err); }
      }
    }, 1000 / TICK_RATE);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.saveState();
  }

  /** Advance the simulation by exactly one tick (1/TICK_RATE s). Public so headless tests can drive it. */
  step(): void {
    const dt = 1 / TICK_RATE;
    const now = this.now();
    settleWarIfDue(this);
    this.ticks++;
    this.world.step(dt, now);
    this.campaign.tick(dt);
    this.island.step(dt);

    // Disconnect protection (GDD §18.4): a captain who stays away too long abandons the ship.
    for (const ship of [...this.world.ships.values()]) {
      if (ship.captainDisconnectedAt !== null && !ship.sinking && now - ship.captainDisconnectedAt >= SERVER.disconnectGraceSec * 1000) {
        captainAbandon(this, ship);
      }
    }

    if (this.ticks % Math.max(1, Math.round(TICK_RATE / SNAPSHOT_RATE)) === 0) this.broadcastSnapshots(now);

    this.lobbyTimer += dt;
    if (this.lobbyTimer >= SERVER.lobbyIntervalSec) { this.lobbyTimer = 0; this.broadcastLobby(); }

    this.saveTimer += dt;
    if (this.saveTimer >= SERVER.saveIntervalSec) { this.saveTimer = 0; this.saveState(); }
  }

  // ───────── Connections ─────────

  connect(send: (msg: ServerMessage) => void, close: () => void = () => {}, ip = 'local'): Conn {
    if (this.conns.size >= NETWORK.maxPlayers) throw new Error('Server full');
    const conn: Conn = {
      id: this.nextConnId++, send, close, playerId: null, ip, authPending: false,
      limiter: new RateLimiter(SERVER.messagesPerSec, SERVER.messagesPerSec, this.now()), floodWarned: false,
      appearanceLimiter: new RateLimiter(2, 0.5, this.now()),
    };
    this.conns.add(conn);
    return conn;
  }

  disconnect(conn: Conn): void {
    this.snapshotCache.delete(conn.id);
    if (!this.conns.delete(conn)) return;
    const player = conn.playerId ? this.players.get(conn.playerId) : undefined;
    conn.playerId = null;
    if (!player || player.conn !== conn) return;
    player.conn = null;
    this.island.onLeave(player);
    const swimmer = this.world.swimmers.get(player.id);
    if (swimmer) { swimmer.dir = { x: 0, z: 0 }; swimmer.action = null; swimmer.returning = false; }
    const ship = this.shipOf(player);
    if (ship) {
      if (ship.captainId === player.id) {
        ship.captainDisconnectedAt = this.now();
        const me = ship.crew.find(c => c.playerId === player.id);
        if (me?.station === 'helm') ship.steer = 0;
        this.log(`captain ${player.profile.name} disconnected at sea; holding ${ship.id} for ${SERVER.disconnectGraceSec}s`);
        return;
      }
      removeSwimmer(this.world, player.id, true);
      ship.crew = ship.crew.filter(c => c.playerId !== player.id);
      player.shipId = null;
    }
    if (!player.shipId && !player.pendingVoyageEnd) this.players.delete(player.id);
    this.store.markDirty();
  }

  /** Raw text frame from a connection. */
  receive(conn: Conn, raw: string): void {
    if (!conn.limiter.take(this.now())) {
      if (!conn.floodWarned) { conn.floodWarned = true; conn.send({ t: 'error', message: 'Too many messages' }); }
      return;
    }
    conn.floodWarned = false;
    const parsed = parseRaw(raw);
    if (!parsed.ok) { conn.send({ t: 'error', message: parsed.error }); return; }
    this.handle(conn, parsed.msg);
  }

  /** Handle a decoded message (re-validated defensively, so tests may pass arbitrary objects). */
  handle(conn: Conn, input: ClientMessage | unknown): void {
    if (!this.conns.has(conn)) return;
    const parsed = validate(input);
    // Pings carry no account state: answer them even mid-login (the client measures RTT every 2 s).
    if (parsed.ok && parsed.msg.t === 'ping') { conn.send({ t: 'pong', now: parsed.msg.now, serverTime: this.now() }); return; }
    if (conn.authPending) { conn.send({ t: 'error', message: 'Account operation in progress' }); return; }
    if (!parsed.ok) { conn.send({ t: 'error', message: parsed.error }); return; }
    const msg = parsed.msg;
    try {
      if (msg.t === 'hello') { this.onHello(conn, msg); return; }
      const player = conn.playerId ? this.players.get(conn.playerId) : undefined;
      if (!player) { conn.send({ t: 'error', message: 'Say hello first' }); return; }
      if (msg.t === 'register' || msg.t === 'login') { void this.onAuth(conn, player, msg); return; }
      if (msg.t === 'tutorial_done') { player.profile.tutorialDone = true; this.profileChanged(player); return; }
      if (msg.t === 'set_appearance') {
        if (this.shipOf(player)) { this.error(player, 'Change your appearance in the lobby'); return; }
        if (!conn.appearanceLimiter.take(this.now())) { this.error(player, 'Appearance changes too fast; wait two seconds'); return; }
        player.profile.look = msg.look; this.profileChanged(player); return;
      }
      if (msg.t === 'chat') { this.onChat(player, msg.channel, msg.text); return; }
      if (this.island.handle(player, msg)) return;
      if (handleLobbyMessage(this, player, msg)) return;
      if (handleSeaMessage(this, player, msg)) return;
      conn.send({ t: 'error', message: 'Unsupported message' });
    } catch (err) {
      this.log('handler error', err);
      conn.send({ t: 'error', message: 'Internal server error' });
    }
  }

  private onHello(conn: Conn, msg: Extract<ClientMessage, { t: 'hello' }>): void {
    if (conn.playerId) { conn.send({ t: 'error', message: 'Already greeted' }); return; }
    if (msg.v !== PROTOCOL_VERSION) { conn.send({ t: 'error', message: `Protocol version mismatch (server ${PROTOCOL_VERSION}, client ${msg.v})` }); return; }
    const cleanName = sanitizeText(msg.name).slice(0, MAX_PLAYER_NAME).trim();

    let profile = msg.token ? this.store.byToken(msg.token) : undefined;
    let token = msg.token ?? '';
    if (!profile) {
      const created = this.store.create(cleanName || `Pirate${Math.floor(this.rng() * 9000 + 1000)}`);
      profile = created.profile; token = created.token;
    } else if (cleanName && cleanName !== profile.name) {
      profile.name = cleanName;
      this.store.markDirty();
    }

    let player = this.players.get(profile.id);
    if (player?.conn && player.conn !== conn) {
      const old = player.conn;
      old.send({ t: 'error', message: 'Signed in from another connection' });
      old.playerId = null;
      this.conns.delete(old);
      try { old.close(); } catch { /* ignore */ }
    }
    if (!player) {
      const now = this.now();
      player = {
        id: profile.id, profile, conn: null, shipId: null, voyageStartedAt: 0, ackSeq: 0,
        chatLimiter: new RateLimiter(SERVER.chatPerWindow, SERVER.chatPerWindow / SERVER.chatWindowSec, now),
        fireLimiter: new RateLimiter(SERVER.firePerSec, SERVER.firePerSec, now),
        deckLimiter: new RateLimiter(DECK.posBurst, DECK.posPerSec, now), rackWarnAt: 0,
        pendingVoyageEnd: null,
      };
      this.players.set(player.id, player);
    }
    this.snapshotCache.delete(conn.id);
    player.conn = conn;
    conn.playerId = player.id;
    this.island.onJoin(player);

    conn.send({ t: 'welcome', v: PROTOCOL_VERSION, playerId: profile.id, token, profile: structuredClone(profile), war: this.store.warInfo(), harbors: this.harbors, worldSize: WORLD_SIZE });

    if (player.pendingVoyageEnd) {
      conn.send({ t: 'voyage_end', result: player.pendingVoyageEnd, profile: structuredClone(profile) });
      player.pendingVoyageEnd = null;
    }
    const ship = this.shipOf(player);
    const me = ship?.crew.find(c => c.playerId === player.id);
    if (ship && me) {
      if (ship.captainId === player.id) ship.captainDisconnectedAt = null;
      player.ackSeq = 0;
      conn.send({ t: 'voyage_start', shipId: ship.id, station: me.station });
      this.log(`${profile.name} reconnected aboard ${ship.id}`);
    } else {
      player.shipId = null;
      this.sendLobby(player);
    }
  }

  private async onAuth(conn: Conn, player: Player, msg: Extract<ClientMessage, { t: 'register' | 'login' }>): Promise<void> {
    if (player.shipId) { conn.send({ t: 'auth_result', ok: false, message: 'Return to the lobby before signing in or registering' }); return; }
    if (msg.t === 'register' && player.profile.account) { conn.send({ t: 'auth_result', ok: false, message: 'This profile already has an account' }); return; }
    conn.authPending = true;
    try {
      // Persist the guest identity before attaching a durable account to it.
      this.saveState();
      const account = await this.accounts.authenticate(msg.t, msg.username, msg.password, player.id, conn.id, conn.ip, this.now());
      const profile = this.store.get(account.profileId);
      if (!profile) throw new Error('Account profile unavailable');
      profile.account = account.username; this.store.markDirty();
      const token = this.store.issueToken(profile.id);
      this.saveState();
      if (!this.conns.has(conn)) return;
      if (player.conn !== conn || player.shipId) throw new Error('Session changed; retry sign-in');
      player.conn = null; conn.playerId = null;
      if (!player.pendingVoyageEnd) this.players.delete(player.id);
      conn.send({ t: 'auth_result', ok: true, message: msg.t === 'register' ? 'Account created' : 'Signed in' });
      this.onHello(conn, { t: 'hello', v: PROTOCOL_VERSION, name: profile.name, token });
    } catch (error) {
      if (this.conns.has(conn)) conn.send({ t: 'auth_result', ok: false, message: error instanceof Error ? error.message : 'Account service unavailable' });
    } finally { conn.authPending = false; }
  }

  /** Recreate offline runtime membership without manufacturing sockets. */
  restorePlayer(profile: PlayerProfile, shipId: string | null, voyageStartedAt: number, pendingVoyageEnd: VoyageResult | null = null): Player {
    const player: Player = { id: profile.id, profile, conn: null, shipId, voyageStartedAt, ackSeq: 0,
      chatLimiter: new RateLimiter(SERVER.chatPerWindow, SERVER.chatPerWindow / SERVER.chatWindowSec, this.now()),
      fireLimiter: new RateLimiter(SERVER.firePerSec, SERVER.firePerSec, this.now()),
      deckLimiter: new RateLimiter(DECK.posBurst, DECK.posPerSec, this.now()), rackWarnAt: 0, pendingVoyageEnd };
    this.players.set(player.id, player); return player;
  }
  saveState(): void { this.store.save(true); this.persistence.save(this); }
  clearVoyageTransients(): void {
    this.world.projectiles = []; this.world.chests = []; this.world.events = [];
    this.world.swimmers.clear(); this.world.inspections.clear(); this.world.deck.clear();
    this.world.ledger.xp.clear(); this.world.ledger.rep.clear(); this.world.ledger.timer = 0;
  }

  private onChat(player: Player, channel: 'crew' | 'faction' | 'all', rawText: string): void {
    const text = sanitizeText(rawText).slice(0, MAX_CHAT_LEN);
    if (!text) return;
    if (!player.chatLimiter.take(this.now())) { this.sendTo(player, { t: 'error', message: 'You are chatting too fast' }); return; }
    const from = player.profile.name;
    let recipients: Player[];
    if (channel === 'crew') {
      const ship = this.shipOf(player);
      if (!ship) { this.sendTo(player, { t: 'error', message: 'You are not aboard a ship' }); return; }
      recipients = ship.crew.map(c => this.players.get(c.playerId)).filter((p): p is Player => !!p);
    } else if (channel === 'faction') {
      if (!player.profile.faction) { this.sendTo(player, { t: 'error', message: 'Choose a faction first' }); return; }
      recipients = [...this.players.values()].filter(p => p.profile.faction === player.profile.faction);
    } else {
      recipients = [...this.players.values()];
    }
    for (const p of recipients) this.sendTo(p, { t: 'chat', channel, from, text });
  }

  // ───────── Helpers used by lobby.ts / voyage.ts ─────────

  sendTo(player: Player, msg: ServerMessage): void { player.conn?.send(msg); }

  /** Send a message to a player by id (no-op if offline). */
  send(playerId: string, msg: ServerMessage): void {
    const p = this.players.get(playerId);
    if (p) this.sendTo(p, msg);
  }

  error(player: Player, message: string): void { this.sendTo(player, { t: 'error', message }); }

  /** Profile changed: persist & push to the client. */
  profileChanged(player: Player): void {
    this.store.markDirty();
    this.sendTo(player, { t: 'profile', profile: structuredClone(player.profile) });
  }

  shipOf(player: Player): ServerShip | null {
    if (!player.shipId) return null;
    const s = this.world.ships.get(player.shipId);
    return s && !s.sinking ? s : null;
  }

  /** End a player's voyage: back to the lobby with a result (delivered later if offline). */
  endVoyage(player: Player, result: VoyageResult): void {
    if (result.outcome === 'extracted') this.store.fundExtraction(result.goldBanked);
    player.shipId = null;
    this.store.markDirty();
    if (player.conn) {
      this.sendTo(player, { t: 'voyage_end', result, profile: structuredClone(player.profile) });
      this.sendLobby(player);
    } else {
      player.pendingVoyageEnd = result;
    }
  }

  // ───────── Broadcasts ─────────

  lobbyMessage(player: Player, war = this.store.warInfo()): Extract<ServerMessage, { t: 'lobby' }> {
    const f = player.profile.faction;
    const joinableShips = !f ? [] : [...this.world.ships.values()]
      .filter(s => !s.isNpc && s.faction === f && !s.sinking && s.captainDisconnectedAt === null && s.crew.length + s.npcCrew < s.crewCapacity)
      .map(s => ({ shipId: s.id, name: s.name, shipClass: s.shipClass, crew: s.crew.length, crewCapacity: s.crewCapacity }));
    return { t: 'lobby', war, joinableShips };
  }

  sendLobby(player: Player): void { this.sendTo(player, this.lobbyMessage(player)); }

  private broadcastLobby(): void {
    const war = this.store.warInfo();
    for (const p of this.players.values()) if (p.conn && !p.shipId) this.sendTo(p, this.lobbyMessage(p, war));
  }

  private broadcastSnapshots(now: number): void {
    const w = this.world;
    const view: Pick<Required<SnapshotMessage>, 'ships' | 'projectiles' | 'merchants' | 'chests' | 'wrecks' | 'extractions' | 'swimmers'> = w.publicView();
    const events = w.events; w.events = [];
    for (const p of this.players.values()) {
      if (!p.conn || !p.shipId) continue;
      const you = w.youState(p.id);
      if (!you) continue;
      const origin = you.swimmer ?? view.ships.find(s => s.id === you.shipId);
      if (!origin) continue;
      const near = (e: { x: number; z: number }) => (e.x - origin.x) ** 2 + (e.z - origin.z) ** 2 <= NETWORK.interestRadius ** 2;
      const ships = view.ships.filter(s => s.id === you.shipId || near(s));
      const shipIds = new Set(ships.map(s => s.id));
      const swimmers = view.swimmers.filter(s => s.playerId === p.id || near(s));
      const swimmerIds = new Set(swimmers.map(s => s.playerId));
      const relevantEvents = events.filter(e => {
        if ('x' in e && 'z' in e) return near(e);
        if ('playerId' in e && (e.playerId === p.id || swimmerIds.has(e.playerId))) return true;
        if ('shipId' in e) return shipIds.has(e.shipId);
        if ('fromShipId' in e) return shipIds.has(e.fromShipId) || e.byPlayerId === p.id;
        if ('merchantId' in e) return view.merchants.some(m => m.id === e.merchantId && near(m));
        return false;
      });
      const msg: SnapshotMessage = { t: 'snapshot', tick: w.tick, serverTime: now,
        ships, projectiles: view.projectiles.filter(near), chests: view.chests.filter(near), swimmers,
        you, events: relevantEvents, ackSeq: p.ackSeq };
      let cache = this.snapshotCache.get(p.conn.id);
      if (!cache || cache.shipId !== p.shipId) { cache = { shipId: p.shipId, lists: {} }; this.snapshotCache.set(p.conn.id, cache); }
      for (const key of ['merchants', 'wrecks', 'extractions'] as const) {
        const list = view[key].filter(near);
        // Countdown alone is not a structural change; refresh it at least every 2s.
        const signature = JSON.stringify(list, (k, v: unknown) => k === 'relocatesIn' || k === 'expiresIn' ? undefined : typeof v === 'number' ? Math.round(v * 100) / 100 : v);
        const previous = cache.lists[key];
        if (!previous || previous.signature !== signature || now - previous.sentAt >= NETWORK.staticResendSec * 1000) {
          Object.assign(msg, { [key]: list }); cache.lists[key] = { signature, sentAt: now };
        }
      }
      // Round only wire values; never mutate authoritative simulation state.
      p.conn.send(roundWire(msg) as SnapshotMessage);
      const foes = this.island.enemiesFor(p.id);
      if (foes) p.conn.send(foes);
    }
  }
}

/** Copy `value` with fractional numbers rounded for the wire (one pass; replaces a JSON stringify+parse round trip
 *  per player per snapshot, which was the hottest allocation in the tick loop with many players). */
function roundWire(value: unknown, key = ''): unknown {
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return value;
    const precision = key === 'heading' ? 10000 : key === 'waterLevel' || key === 'severity' ? 1000 : 100;
    return Math.round(value * precision) / precision;
  }
  if (Array.isArray(value)) return value.map(v => roundWire(v, key));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k in value as Record<string, unknown>) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = roundWire(v, k);
    }
    return out;
  }
  return value;
}
