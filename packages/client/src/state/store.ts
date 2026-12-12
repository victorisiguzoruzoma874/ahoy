import { isShipDesign, SHIP_CLASSES, SNAPSHOT_RATE, type ShipDesignId, type ShipClassId } from '@ahoy/shared';
import { SNAP_CLOCK, SnapshotClock } from './snap-clock';
// Client-side state store. Owner: lead. CONTRACT for world/ and ui/ — read state, subscribe to changes.
// The store never decides game outcomes; it only mirrors what the server sent.
import type { CampaignRunPublic, CastId, GameEvent, HarborPublic, PlayerProfile, ServerMessage, SnapshotMessage, VoyageResult, WarInfo } from '@ahoy/shared';
import { sanitizeNumber, sanitizeTouchLayout, TOUCH_OPACITY, TOUCH_SCALE, type TouchLayoutPrefs } from '../world/touch-layout';
import { sanitizeHudLayout, type HudLayoutPrefs } from '../world/hud-layout';
import { DEFAULT_SABOTAGE_KEY, sanitizeKey } from '../ui/keybind';

/** A snapshot as seen by consumers: optional static lists are always filled in (carried over from the previous one). */
export type Snapshot = Required<SnapshotMessage>;
export type WarEnded = Extract<ServerMessage, { t: 'war_ended' }>;

export type Quality = 'low' | 'medium' | 'high';
/** Per-device client settings, persisted in localStorage. UI edits them; world/audio read them. */
export interface Settings {
  /** Master volume 0..1. */
  volume: number;
  muted: boolean;
  /** 'auto' = show touch controls on coarse-pointer devices. */
  touchControls: 'auto' | 'on' | 'off';
  /** Lobby-only: user dismissed/finished the tutorial prompt on this device. */
  tutorialPromptDismissed: boolean;
  /** v4 Phase C: on-board camera ship motion (waves x1 / x0.3 / x0; list keeps at least x0.5). */
  cameraSway: 'full' | 'reduced' | 'off';
  /** Player-placed touch controls (Settings → Button layout), per orientation; empty = default spots. */
  touchLayout: TouchLayoutPrefs;
  /** Touch control size multiplier (0.75..1.3). */
  touchScale: number;
  /** Touch control opacity (0.4..1). */
  touchOpacity: number;
  /** Player-placed HUD buttons (MAP, CREW, SKILLS, CARGO, REPAIRS, CHAT) per HUD layout (compact landscape /
   *  portrait, roomy); empty = in their toolbars (world/hud-layout.ts). */
  hudLayout: HudLayoutPrefs;
  /** Desktop SABOTAGE key (KeyboardEvent.code; Settings → Controls). */
  sabotageKey: string;
}
const SETTINGS_KEY = 'ahoy.settings';
const DEFAULT_SETTINGS: Settings = { volume: 0.7, muted: false, touchControls: 'auto', tutorialPromptDismissed: false, cameraSway: 'reduced',
  touchLayout: {}, touchScale: TOUCH_SCALE.def, touchOpacity: TOUCH_OPACITY.def, hudLayout: {}, sabotageKey: DEFAULT_SABOTAGE_KEY };
function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Record<string, unknown>;
    // Graphics quality is no longer a setting (fixed High). Drop a legacy `quality` key, keep every other preference.
    if ('quality' in saved) { delete saved.quality; try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved)); } catch { /* ignore */ } }
    const s: Settings = { ...DEFAULT_SETTINGS, ...saved };
    s.touchLayout = sanitizeTouchLayout(s.touchLayout);
    s.touchScale = sanitizeNumber(s.touchScale, TOUCH_SCALE);
    s.touchOpacity = sanitizeNumber(s.touchOpacity, TOUCH_OPACITY);
    s.hudLayout = sanitizeHudLayout(s.hudLayout);
    s.sabotageKey = sanitizeKey(s.sabotageKey);
    return s;
  } catch { return { ...DEFAULT_SETTINGS }; }
}
export type LobbyInfo = Extract<ServerMessage, { t: 'lobby' }>;
export type ChatLine = { channel: string; from: string; text: string; at: number };

export type Mode = 'lobby' | 'sea';
export type Status = 'connecting' | 'connected' | 'disconnected';

type Listener = () => void;
type EventListener = (e: GameEvent) => void;

export class Store {
  status: Status = 'connecting';
  mode: Mode = 'lobby';
  playerId: string | null = null;
  profile: PlayerProfile | null = null;
  war: WarInfo | null = null;
  harbors: HarborPublic[] = [];
  worldSize = 2400;
  lobby: LobbyInfo | null = null;
  lastVoyage: VoyageResult | null = null;
  /** Campaign: live stage progress from the server (null = no stage running). */
  campaignRun: CampaignRunPublic | null = null;
  /** Campaign: a stage the player launched and has not finished yet (to tell a failed run from a free voyage). */
  pendingStage: number | null = null;
  /** Campaign: radio hails received at sea; the UI shows and drains them. */
  hails: { who: CastId; text: string; stage: number; at: number }[] = [];
  /** Campaign: the result of a stage run, shown on the clear screen until dismissed. */
  stageClear: VoyageResult | null = null;
  /** Campaign: a stage that was launched and ended without a result (sunk, abandoned, captured). */
  stageFailed: number | null = null;
  dismissStageClear() { this.stageClear = null; this.emit(); }
  dismissStageFailed() { this.stageFailed = null; this.emit(); }
  /** Latest two snapshots, for interpolation. `snapshot` is the newest. */
  snapshot: Snapshot | null = null;
  prevSnapshot: Snapshot | null = null;
  /** performance.now() when `snapshot` arrived. */
  snapshotAt = 0;
  prevSnapshotAt = 0;
  /** Recent snapshots, oldest → newest (newest === snapshot), for jitter-free interpolation (state/snap-clock.ts). */
  history: Snapshot[] = [];
  /** Smooth server clock estimated from snapshot timing: use clock.serverNow(now) instead of serverTime + age. */
  readonly clock = new SnapshotClock(1000 / SNAPSHOT_RATE);
  /** Smoothed round-trip time to the server (ms), from ping/pong every 2 s. */
  rttMs = 150;
  private rttSamples = 0;
  /** Smoothed server time now (ms), or null before the first snapshot of a voyage. */
  serverNow(now = performance.now()): number | null { return this.snapshot && this.clock.synced ? this.clock.serverNow(now) : null; }
  private clearSnapshots(): void {
    this.snapshot = this.prevSnapshot = null;
    this.history = [];
    this.clock.reset();
  }
  chat: ChatLine[] = [];
  /** Set when a war_ended message arrives; UI shows the results and clears it via dismissWarEnded(). */
  warEnded: WarEnded | null = null;
  settings: Settings = loadSettings();
  /** Lobby wardrobe: an unsaved look being previewed (packed Appearance). World shows previewLook ?? profile.look. */
  previewLook: number | null = null;
  selectedShipDesign: ShipDesignId = (() => { try { const d = localStorage.getItem('ahoy.shipDesign'); return isShipDesign(d) ? d : 'classic'; } catch { return 'classic'; } })();
  previewShipClass: ShipClassId | null = null;
  setShipDesign(design: ShipDesignId) {
    this.selectedShipDesign = design;
    try { localStorage.setItem('ahoy.shipDesign', design); } catch { /* private browsing */ }
    this.emit();
  }
  previewShip(shipClass: ShipClassId) { this.previewShipClass = shipClass; this.emit(); }
  /** Button-layout editor open (transient, not saved): world/touch.ts shows every touch control and HUD button and
   *  lets the player drag them (HUD buttons only when touch controls are off). */
  touchEditing = false;
  setTouchEditing(on: boolean) { if (this.touchEditing !== on) { this.touchEditing = on; this.emit(); } }
  toasts: { text: string; kind: 'info' | 'error' | 'good'; at: number }[] = [];

  private listeners = new Set<Listener>();
  private eventListeners = new Set<EventListener>();

  /** Subscribe to any state change. Returns an unsubscribe fn. */
  subscribe(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  /** Subscribe to discrete game events (hits, splashes, sinkings…) as they arrive in snapshots. */
  onEvent(fn: EventListener): () => void { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); }

  setStatus(s: Status) { this.status = s; this.emit(); }

  updateSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch { /* ignore */ }
    this.emit();
  }

  dismissWarEnded() { this.warEnded = null; this.emit(); }

  setPreviewLook(look: number | null) { this.previewLook = look; this.emit(); }

  toast(text: string, kind: 'info' | 'error' | 'good' = 'info') {
    this.toasts.push({ text, kind, at: performance.now() });
    if (this.toasts.length > 6) this.toasts.shift();
    this.emit();
  }

  private extra = new Set<(m: ServerMessage) => void>();
  /** Subscribe to every server message (feature modules such as quests keep their own state). Returns unsubscribe. */
  onMessage(cb: (m: ServerMessage) => void): () => void { this.extra.add(cb); return () => { this.extra.delete(cb); }; }

  handle(msg: ServerMessage): void {
    for (const cb of this.extra) cb(msg);
    switch (msg.t) {
      case 'welcome':
        this.status = 'connected';
        this.playerId = msg.playerId;
        this.profile = msg.profile;
        this.war = msg.war;
        this.harbors = msg.harbors;
        this.worldSize = msg.worldSize;
        this.mode = 'lobby';
        break;
      case 'profile': this.profile = msg.profile; break;
      case 'lobby': this.lobby = msg; this.war = msg.war; break;
      case 'voyage_start':
        this.mode = 'sea';
        this.clearSnapshots();
        break;
      case 'voyage_end':
        this.mode = 'lobby';
        this.lastVoyage = msg.result;
        if (msg.result.stage) this.stageClear = msg.result;
        else if (this.pendingStage !== null) this.stageFailed = this.pendingStage;
        this.pendingStage = null;
        this.campaignRun = null;
        this.hails = [];
        if (msg.result.outcome === 'extracted') this.toast(extractionToast(msg.result), 'good');
        this.profile = msg.profile;
        this.clearSnapshots();
        break;
      case 'snapshot': {
        const prev = this.snapshot;
        const full: Snapshot = {
          ...msg,
          merchants: msg.merchants ?? prev?.merchants ?? [],
          wrecks: msg.wrecks ?? prev?.wrecks ?? [],
          extractions: msg.extractions ?? prev?.extractions ?? [],
        };
        this.prevSnapshot = prev;
        this.prevSnapshotAt = this.snapshotAt;
        this.snapshot = full;
        this.snapshotAt = performance.now();
        // Out-of-order / duplicate packets never enter the interpolation timeline.
        let last: Snapshot | undefined = this.history[this.history.length - 1];
        // A big step back is a server restart, not reordering: start the timeline over.
        if (last && full.serverTime < last.serverTime - 1000) { this.history = []; this.clock.reset(); last = undefined; }
        if (!last || full.serverTime > last.serverTime) {
          this.history.push(full);
          if (this.history.length > SNAP_CLOCK.history) this.history.shift();
          this.clock.observe(full.serverTime, this.snapshotAt);
        }
        for (const e of msg.events) for (const l of this.eventListeners) l(e);
        break;
      }
      case 'auth_result': this.toast(msg.message, msg.ok ? 'good' : 'error'); return;
      case 'war_ended':
        this.warEnded = msg;
        this.war = msg.war;
        this.profile = msg.profile;
        break;
      case 'campaign_run': this.campaignRun = msg.run; break;
      case 'story':
        this.hails.push({ who: msg.who, text: msg.text, stage: msg.stage, at: performance.now() });
        if (this.hails.length > 6) this.hails.shift();
        break;
      case 'sub_done': this.toast(`Sub-mission complete: ${msg.text} (+${msg.gold}g when the stage is cleared)`, 'good'); return;
      case 'trade_result': this.toast(msg.message, msg.ok ? 'good' : 'error'); return;
      case 'error': this.toast(msg.message, 'error'); return;
      case 'chat':
        this.chat.push({ channel: msg.channel, from: msg.from, text: msg.text, at: Date.now() });
        if (this.chat.length > 50) this.chat.shift();
        break;
      case 'pong': {
        const rtt = performance.now() - msg.now;
        if (rtt >= 0 && rtt < 5000) this.rttMs = this.rttSamples++ === 0 ? rtt : this.rttMs * 0.75 + rtt * 0.25;
        return;
      }
    }
    this.emit();
  }

  private emit() { for (const l of this.listeners) l(); }
}

/** Spec §2: say clearly what an extraction banked and how much of it came from the ship-size bonus. */
export function extractionToast(r: VoyageResult): string {
  const base = `Voyage complete: +${r.goldBanked} gold banked`;
  if (!r.bonusGold || !r.shipClass || !r.rewardMult || r.rewardMult <= 1) return base;
  return `${base} (incl. +${r.bonusGold} ${SHIP_CLASSES[r.shipClass].displayName} bonus ×${r.rewardMult})`;
}
