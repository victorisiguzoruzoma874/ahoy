import { SHIP_DESIGNS, SHIP_DESIGN_IDS, shipDesign, type SailPattern } from '@ahoy/shared';
// Lobby screen (GDD §15.1): profile, faction pick, shipyard, ammo packs, crew joining, war, last voyage.
import {
  FACTIONS, FACTION_IDS, LOBBY, MAX_PLAYER_NAME, MAX_SAIL_LEVEL, NPC_CREW, SAIL_SPEED_FACTOR, SHIP_CLASSES, SHIP_CLASS_ORDER, WAR,
  canCraft, type FactionId, type PlayerProfile, type ShipClassId, type VoyageResult, type WarInfo,
} from '@ahoy/shared';
import type { Connection } from '../net/connection';
import type { LobbyInfo, Store } from '../state/store';
import { button, fmtCountdown, fmtDuration, fmtInt, h, html, MS_TO_KNOTS, setDisabled, setText, toggleClass } from './dom';
import { FACTION_STRENGTHS, ICONS } from './content';
import type { Modal } from './modal';
import type { ConnectionOverlay } from './connection';
import { AccountPanel } from './account';
import { ProgressView } from './progression';
import { warHistory } from './war';
import { portrait } from './portrait';
import { WARDROBE_BUTTON_ICON, type Wardrobe } from './wardrobe';
import { createFullscreenButton } from '../platform/fullscreen';
import { keyHint } from '../state/controls';

/** tutorial/index.ts listens for this to (re)start the step-by-step guide. */
const GUIDE_START_EVENT = 'ahoy:guide-start';

export interface LobbyOpts {
  openSettings: () => void;
  /** Captain's wardrobe (X3): mounted inside the lobby; opened from the Wardrobe tile / profile. */
  wardrobe: Wardrobe;
}

/**
 * Lobby hub (responsive pass, theme.css + responsive-lobby.css): the 3D captain/ship showcase in the middle, compact
 * tiles on the left (faction/war, your ship, ship design, wardrobe), mode buttons on the right, icon buttons bottom-left
 * and ONE primary action bottom-right (Choose faction → Launch). Long content lives in a single side sheet (`.lobby-sheet`,
 * a .ui-panel) that replaces the tiles while open; each section belongs to a panel through `data-pane` (space-separated).
 * Portrait phones stack it: showcase band on top, tiles grid, mode grid, icon row, sticky primary action.
 *
 * Test hooks kept stable: faction cards' buttons start with "Pledge", the confirm with "Join <faction>", the primary
 * action with "Launch" (scripts/e2e-browser.ts, scripts/responsive-check.ts). No other lobby button starts with
 * "Pledge" or "Join " while unpledged — hence "Choose faction" and "Find crew".
 */
export type LobbyPanel = 'faction' | 'war' | 'ships' | 'design' | 'ammo' | 'join' | 'captain' | 'guide';
const PANELS: Record<LobbyPanel, { title: string; icon: string }> = {
  faction: { title: 'Choose your faction', icon: ICONS.flag },
  war: { title: 'War & faction', icon: ICONS.trophy },
  ships: { title: 'Shipyard', icon: ICONS.anchor },
  design: { title: 'Ship design', icon: ICONS.hull },
  ammo: { title: 'Ammo packs', icon: ICONS.ammo },
  join: { title: 'Find a crew', icon: ICONS.crew },
  captain: { title: 'Captain & account', icon: ICONS.user },
  guide: { title: 'How to play', icon: ICONS.star },
};

const FULLSCREEN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';
const CAST_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20c0-3.3 2.7-6 6-6 1.6 0 3 .6 4 1.6A5.6 5.6 0 0 1 16 14c3.3 0 6 2.7 6 6"/></svg>';

function pane<T extends HTMLElement>(el: T, ...panels: LobbyPanel[]): T {
  el.dataset.pane = panels.join(' ');
  return el;
}

/** Icon + UPPERCASE label in the theme's button family (theme.css). */
function uiLabel(icon: string | null, label: string): Node[] {
  return [...(icon ? [h('span', 'ui-ico', null, html(icon))] : []), h('span', 'ui-lbl', null, label)];
}

/** The same as one node, for button(): `.ui-ico` + `.ui-lbl` become direct children of the button. */
function uiContent(icon: string | null, label: string): DocumentFragment {
  const f = document.createDocumentFragment();
  f.append(...uiLabel(icon, label));
  return f;
}

/** The design's sail motif inside one sail's box (x, y, w, h), clipped to the sail by the caller. */
function sailMotif(pattern: SailPattern, x: number, y: number, w: number, hh: number, c: string): string {
  const r = (rx: number, ry: number, rw: number, rh: number) => `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${c}"/>`;
  switch (pattern) {
    case 'stripes': return [1, 3, 5].map((k) => r(x, y + (hh * k) / 6, w, hh / 6)).join('');
    case 'band': return r(x, y + hh * 0.36, w, hh * 0.28);
    case 'cross': return `<path d="M${x} ${y}L${x + w} ${y + hh}M${x + w} ${y}L${x} ${y + hh}" stroke="${c}" stroke-width="${w * 0.16}"/>`;
    case 'chevron': return `<path d="M${x} ${y + hh * 0.2}L${x + w / 2} ${y + hh * 0.62}L${x + w} ${y + hh * 0.2}" fill="none" stroke="${c}" stroke-width="${hh * 0.16}"/>`;
    case 'quarters': return r(x + w / 2, y, w / 2, hh / 2) + r(x, y + hh / 2, w / 2, hh / 2);
  }
}

function designSvg(id: (typeof SHIP_DESIGN_IDS)[number]): Element {
  const d = shipDesign(id);
  const sails = 'M51 16H80L76 48H51ZM94 11H118L114 47H94Z';
  const motif = d.pattern && d.accent
    ? `<clipPath id="sail-${id}"><path d="${sails}"/></clipPath><g clip-path="url(#sail-${id})">${sailMotif(d.pattern, 51, 16, 29, 32, d.accent)}${sailMotif(d.pattern, 94, 11, 24, 36, d.accent)}</g>`
    : '';
  return html('<svg viewBox="0 0 140 86" aria-hidden="true"><path d="M12 59L125 59L109 77L30 77Z" fill="' + d.hull + '"/><path d="M16 61H122" stroke="' + d.trim + '" stroke-width="5"/><path d="M48 13V61M91 8V61" stroke="#745338" stroke-width="3"/><path d="' + sails + '" fill="' + d.sail + '"/>' + motif + '<path d="M27 54H43V59H27Z" fill="' + d.trim + '"/></svg>');
}

/** A block of DOM that is rebuilt only when its key changes. */
class Section {
  readonly el: HTMLElement;
  private key: string | null = null;
  constructor(cls: string, tag: 'section' | 'div' | 'nav' = 'section') {
    this.el = h(tag, cls);
  }
  render(key: string, build: () => (Node | string)[]): void {
    if (key === this.key) return;
    this.key = key;
    this.el.replaceChildren(...build());
  }
  invalidate(): void { this.key = null; }
}

function stat(label: string, value: string | number, cls = ''): HTMLElement {
  return h('div', `stat ${cls}`, null, h('span', 'stat-value', null, String(value)), h('span', 'stat-label', null, label));
}

function factionSwatch(f: FactionId): HTMLElement {
  const s = h('span', 'swatch');
  s.style.setProperty('--fc', FACTIONS[f].color);
  return s;
}

export class Lobby {
  readonly el: HTMLDivElement;
  private nameInput: HTMLInputElement;
  private renameBtn: HTMLButtonElement;
  private lastProfileName = '';

  private factionSec = new Section('card faction-section');
  private profileSec = new Section('card profile-section');
  private voyageSec = new Section('card voyage-section');
  private shipyardSec = new Section('card shipyard-section');
  private designSec = new Section('card ship-design-section');
  private ammoSec = new Section('card ammo-section');
  private joinSec = new Section('card join-section');
  private warSec = new Section('card war-section');

  private ammoQty = 1;
  private countdownEl: HTMLElement | null = null;
  private tileCountdownEl: HTMLElement | null = null;
  private warEndsAt = 0;
  private historyOpen = false;
  /** NPC sailors to hire per owned ship class (launch flow). */
  private npcHire = new Map<ShipClassId, number>();

  private account: AccountPanel;
  private progress = new ProgressView('card');
  private harborBtn: HTMLButtonElement;
  private harborView = false;
  private wardrobe: Wardrobe;
  private wardrobeOpen = false;

  // Hub
  private chips = new Section('lobby-chips', 'div');
  private tiles = new Section('lobby-tiles interactive', 'nav');
  private cta = new Section('lobby-cta interactive', 'div');
  private modeBtns = new Map<LobbyPanel, HTMLButtonElement>();
  private joinBadge = h('span', 'lobby-badge');
  private profileBtn: HTMLButtonElement;
  private sheet: HTMLElement;
  private sheetBody: HTMLElement;
  private sheetTitle = h('span', 'ui-panel-title');
  private sheetIcon = h('span', 'ui-ico');
  private panel: LobbyPanel | null = null;
  /** The faction picker opens by itself once per unpledged profile (first visit, new war). */
  private autoFaction = true;
  private lastFaction: FactionId | null | undefined = undefined;
  /** Platform "go fullscreen" button (phones only, via CSS); null where fullscreen is unsupported or already standalone. */
  private fsBtn = createFullscreenButton('Fullscreen');

  constructor(private store: Store, private net: Connection, private modal: Modal, private overlay: ConnectionOverlay, opts: LobbyOpts) {
    this.nameInput = h('input', 'name-input', {
      type: 'text', maxlength: MAX_PLAYER_NAME, placeholder: 'Your pirate name', 'aria-label': 'Pirate name', spellcheck: 'false',
      autocapitalize: 'off', autocorrect: 'off', enterkeyhint: 'done',
    });
    this.renameBtn = button(uiContent(null, 'Rename'), 'ui-btn is-sm', () => this.rename());
    this.nameInput.addEventListener('input', () => this.syncRename());
    this.nameInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); this.rename(); }
      else if (e.key === 'Escape') { this.nameInput.value = this.lastProfileName; this.nameInput.blur(); this.syncRename(); }
    });
    this.wardrobe = opts.wardrobe;

    // ── Top bar: logo + resource chips ──
    const top = h('header', 'lobby-top', null, h('h1', 'logo', null, 'AHOY'), this.chips.el);

    // ── Right edge: mode buttons ──
    const mode = (id: LobbyPanel, label: string, icon: string, extra?: Node) => {
      const b = button(h('span', 'lobby-mode-inner', null, ...uiLabel(icon, label), extra ?? null), 'ui-btn lobby-mode', () => this.togglePanel(id),
        { 'aria-expanded': 'false', 'data-panel': id });
      this.modeBtns.set(id, b);
      return b;
    };
    const castLink = h('a', 'ui-btn lobby-mode', { href: '/?cast=1', title: 'Meet the 10 characters' },
      h('span', 'lobby-mode-inner', null, ...uiLabel(CAST_ICON, 'Meet the cast')));
    const modes = h('nav', 'lobby-modes ui-stack interactive', { 'aria-label': 'Lobby' },
      mode('ships', 'Shipyard', ICONS.anchor),
      mode('join', 'Find crew', ICONS.crew, this.joinBadge),
      mode('ammo', 'Buy ammo', ICONS.ammo),
      mode('guide', 'How to play', ICONS.star),
      castLink);

    // ── Bottom-left: icon buttons ──
    const gear = button(h('span', 'ui-ico', null, html(ICONS.gear)), 'ui-icon-btn lobby-gear', () => opts.openSettings(),
      { title: 'Settings', 'aria-label': 'Settings' });
    this.profileBtn = button(h('span', 'ui-ico', null, html(ICONS.user)), 'ui-icon-btn lobby-profile', () => this.togglePanel('captain'),
      { title: 'Captain & account', 'aria-label': 'Captain and account' });
    this.harborBtn = button(h('span', 'ui-ico', null, html(ICONS.eye)), 'ui-icon-btn lobby-harbor-btn', () => this.setHarborView(!this.harborView),
      { title: 'Hide the panels and look at the harbor', 'aria-label': 'View harbor', 'aria-pressed': 'false' });
    if (this.fsBtn) {
      this.fsBtn.classList.add('ui-icon-btn', 'lobby-fs');
      this.fsBtn.replaceChildren(h('span', 'ui-ico', null, html(FULLSCREEN_ICON)));
      this.fsBtn.title = 'Fullscreen';
    }
    const dock = h('div', 'lobby-dock ui-row interactive', null, gear, this.profileBtn, this.harborBtn, this.fsBtn);

    // ── The sheet: one .ui-panel for every long section ──
    this.account = new AccountPanel(store, net, modal, overlay);
    const progressCard = h('section', 'card progress-section', null, h('h3', 'card-title', null, 'Captain’s log'), this.progress.el);
    const nameCard = h('section', 'card name-card', null,
      h('div', 'name-field', null,
        h('label', 'name-label', null, 'Captain’s name'),
        h('div', 'name-row', null, this.nameInput, this.renameBtn)));
    const tip = h('div', 'card tip', null,
      h('strong', null, null, 'Beginner tip: '),
      'Extract early until you’re comfortable. Cargo is only yours once it’s banked in a harbor or extraction zone.');
    this.sheetBody = h('div', 'ui-panel-body lobby-sheet-body', null,
      pane(this.factionSec.el, 'faction', 'war'),
      pane(this.warSec.el, 'war'),
      pane(this.shipyardSec.el, 'ships'),
      pane(this.designSec.el, 'design'),
      pane(this.ammoSec.el, 'ammo'),
      pane(this.joinSec.el, 'join'),
      pane(nameCard, 'captain'),
      pane(this.profileSec.el, 'captain'),
      pane(this.voyageSec.el, 'captain'),
      pane(this.account.el, 'captain'),
      pane(progressCard, 'captain'),
      pane(tip, 'guide'),
      pane(this.howToPlay(), 'guide'));
    const close = button(h('span', 'ui-ico', null, html(ICONS.close)), 'ui-icon-btn lobby-sheet-close', () => this.closePanel(),
      { 'aria-label': 'Close panel', title: 'Close (Esc)' });
    this.sheet = h('section', 'lobby-sheet ui-panel interactive', { role: 'dialog', 'aria-label': 'Lobby panel' },
      h('div', 'ui-panel-head', null, this.sheetIcon, this.sheetTitle, close),
      this.sheetBody);
    this.sheet.hidden = true;

    // The window cell stays empty: a window onto the 3D captain behind the lobby (centre column / portrait band).
    this.el = h('div', 'lobby interactive', null,
      h('div', 'lobby-hub', null,
        top, this.tiles.el, h('div', 'lobby-window', { 'aria-hidden': 'true' }), modes, dock, this.cta.el,
        this.sheet, this.wardrobe.el));
    this.el.hidden = true;
    this.el.dataset.panel = '';

    // Esc closes the open panel (registered before ui/index.ts's handler, so a dialog above us is still open here).
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.el.hidden || !this.panel) return;
      if (document.querySelector('.ahoy-ui .settings-backdrop:not([hidden]), .ahoy-ui .modal-backdrop:not([hidden]), .ahoy-ui .war-backdrop:not([hidden])')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      this.closePanel();
    });
  }

  // ───────── Panels ─────────

  /** Open one panel in the side sheet (closes the wardrobe; leaves harbor view). */
  openPanel(p: LobbyPanel): void {
    if (this.harborView) this.setHarborView(false);
    if (this.wardrobeOpen) this.wardrobe.setOpen(false);
    const changed = p !== this.panel;
    this.panel = p;
    this.syncPanel();
    if (changed) this.sheetBody.scrollTop = 0;
  }

  closePanel(): void {
    if (!this.panel) return;
    this.panel = null;
    this.syncPanel();
  }

  private togglePanel(p: LobbyPanel): void {
    if (this.panel === p) this.closePanel();
    else this.openPanel(p);
  }

  get openPanelId(): LobbyPanel | null { return this.panel; }

  private syncPanel(): void {
    const p = this.panel;
    this.el.dataset.panel = p ?? '';
    this.sheet.hidden = !p;
    toggleClass(this.el, 'sheet-open', !!p || this.wardrobeOpen);
    if (p) {
      const pledged = !!this.store.profile?.faction;
      setText(this.sheetTitle, p === 'faction' && pledged ? 'Your faction' : PANELS[p].title);
      this.sheetIcon.replaceChildren(html(PANELS[p].icon));
      this.sheet.setAttribute('aria-label', PANELS[p].title);
    }
    for (const [id, b] of this.modeBtns) {
      toggleClass(b, 'is-active', id === p);
      b.setAttribute('aria-expanded', String(id === p));
    }
    toggleClass(this.profileBtn, 'is-active', p === 'captain');
    this.tiles.invalidate();
    this.update();
  }

  /** Hide the panels to show off the harbor (top bar and icon buttons stay). */
  setHarborView(on: boolean): void {
    if (on && this.wardrobeOpen) this.wardrobe.setOpen(false);
    this.harborView = on;
    toggleClass(this.el, 'harbor-view', on);
    toggleClass(this.harborBtn, 'is-active', on);
    this.harborBtn.setAttribute('aria-pressed', String(on));
    this.harborBtn.setAttribute('aria-label', on ? 'Show panels' : 'View harbor');
    this.harborBtn.title = on ? 'Show the panels again' : 'Hide the panels and look at the harbor';
  }

  get isHarborView(): boolean { return this.harborView; }

  /** The wardrobe is open: it takes the sheet's place so the 3D captain stays in view. */
  setWardrobeOpen(on: boolean): void {
    if (on && this.harborView) this.setHarborView(false);
    this.wardrobeOpen = on;
    if (on && this.panel) { this.panel = null; }
    this.syncPanel();
    toggleClass(this.el, 'wardrobe-open', on);
  }

  /** After a war ends: bring the faction picker into view. */
  focusFaction(): void {
    this.setHarborView(false);
    this.openPanel('faction');
    this.factionSec.el.classList.remove('flash');
    void this.factionSec.el.offsetWidth;
    this.factionSec.el.classList.add('flash');
  }

  private syncRename(): void {
    const v = this.nameInput.value.trim();
    setDisabled(this.renameBtn, v.length === 0 || v === this.lastProfileName);
  }

  private rename(): void {
    const v = this.nameInput.value.trim().slice(0, MAX_PLAYER_NAME);
    if (!v || v === this.lastProfileName) return;
    this.nameInput.blur();
    this.overlay.softUntil('rename', 4000);
    this.net.setName(v);
  }

  /** Called once per second for countdowns. */
  tick(): void {
    if (this.warEndsAt) {
      const t = fmtCountdown(this.warEndsAt - Date.now());
      if (this.countdownEl) setText(this.countdownEl, t);
      if (this.tileCountdownEl) setText(this.tileCountdownEl, t);
    }
    this.account.update();
  }

  update(): void {
    const s = this.store;
    const p = s.profile;
    if (p && p.name !== this.lastProfileName) {
      this.lastProfileName = p.name;
      if (document.activeElement !== this.nameInput) this.nameInput.value = p.name;
      this.syncRename();
    }
    this.account.update();
    toggleClass(this.profileBtn, 'has-dot', !!p && !p.account);
    if (!p) {
      this.profileSec.render('none', () => [h('p', 'muted', null, 'Waiting for your profile…')]);
      this.cta.render('none', () => []);
      this.tiles.render('none', () => []);
      this.chips.render('none', () => []);
      return;
    }
    // The faction picker opens by itself while unpledged (once; the player may close it), and closes after pledging.
    if (p.faction !== this.lastFaction) {
      const was = this.lastFaction;
      this.lastFaction = p.faction;
      if (!p.faction) this.autoFaction = true;
      else if (was === null && this.panel === 'faction') { this.panel = null; this.syncPanel(); return; }
    }
    if (!p.faction && this.autoFaction && !this.panel && !this.wardrobeOpen) {
      this.autoFaction = false;
      this.panel = 'faction';
      this.syncPanel();
      return;
    }
    this.designSec.render(this.store.selectedShipDesign + '|' + this.store.previewShipClass, () => [
      h('p', 'muted small', null, 'Eight free designs inspired by classic wooden sailing ships. Your design applies to the ship you launch; class stats stay the same.'),
      h('div', 'ship-design-grid', null, ...SHIP_DESIGN_IDS.map(id => {
        const d = SHIP_DESIGNS[id];
        const selected = id === this.store.selectedShipDesign;
        return button(h('span', 'ship-design-body', null, designSvg(id), h('strong', null, null, d.name), h('span', 'small muted', null, d.description)), 'ship-design-card' + (selected ? ' selected' : ''), () => {
          if (!this.store.previewShipClass) this.store.previewShip(p.ownedShips[p.ownedShips.length - 1] ?? 'light_skiff');
          this.store.setShipDesign(id);
        }, { 'aria-pressed': String(selected), title: 'Preview ' + d.name });
      })),
      h('p', 'small', null, 'Selected: ' + SHIP_DESIGNS[this.store.selectedShipDesign].name + ' · use the eye button to inspect the full ship.'),
    ]);
    this.progress.update(p);
    this.factionSec.render(`f:${p.faction}`, () => this.buildFaction(p));
    this.profileSec.render(`p:${JSON.stringify(p)}`, () => this.buildProfile(p));
    this.voyageSec.render(`v:${JSON.stringify(s.lastVoyage)}`, () => this.buildVoyage(s.lastVoyage));
    this.shipyardSec.render(`s:${p.faction}|${p.gold}|${p.materials}|${p.ownedShips.join(',')}|${p.ammoPacks}|${[...this.npcHire].join(',')}`, () => this.buildShipyard(p));
    this.ammoSec.render(`a:${p.gold}|${p.ammoPacks}|${this.ammoQty}`, () => this.buildAmmo(p));
    this.joinSec.render(`j:${p.faction}|${JSON.stringify(s.lobby?.joinableShips ?? null)}`, () => this.buildJoin(p, s.lobby));
    this.warSec.render(`w:${p.faction}|${JSON.stringify(s.war)}`, () => this.buildWar(s.war, p.faction));

    const ship = this.launchClass(p);
    const joinable = p.faction ? (s.lobby?.joinableShips ?? []).filter((sh) => sh.crew < sh.crewCapacity).length : 0;
    setText(this.joinBadge, joinable > 0 ? String(joinable) : '');
    this.chips.render(`${p.gold}|${p.materials}|${p.seaShards}|${p.ammoPacks}`, () => this.buildChips(p));
    const war = s.war;
    const rank = war && p.faction ? [...war.scores].sort((a, b) => b.score - a.score).findIndex((x) => x.faction === p.faction) + 1 : 0;
    this.tiles.render(`${p.faction}|${ship}|${ship ? this.hireCount(p, ship) : 0}|${this.store.selectedShipDesign}|${p.look}|${p.name}|${war?.warNumber}|${war?.endsAt}|${rank}|${this.panel}`,
      () => this.buildTiles(p, ship, rank));
    this.cta.render(`${p.faction}|${ship}|${ship ? this.hireCount(p, ship) : 0}`, () => this.buildCta(p, ship));
  }

  // ───────── Hub pieces ─────────

  private buildChips(p: PlayerProfile): Node[] {
    const chip = (icon: string, value: string, label: string, cls: string) =>
      h('span', `lobby-chip ${cls}`, { title: label, 'aria-label': `${label}: ${value}` }, h('span', 'ui-ico', null, html(icon)), h('span', 'lobby-chip-val', null, value));
    return [
      chip(ICONS.coin, fmtInt(p.gold), 'Banked gold', 'is-gold'),
      chip(ICONS.cargo, fmtInt(p.materials), 'Materials', 'is-mat'),
      chip(ICONS.shard, fmtInt(p.seaShards), 'Sea Shards', 'is-shard'),
    ];
  }

  private buildTiles(p: PlayerProfile, ship: ShipClassId | null, rank: number): Node[] {
    const tile = (cls: string, media: Node, title: string, sub: Node | string, onClick: () => void, active: boolean, label: string) =>
      button(h('span', 'lobby-tile-inner', null,
        h('span', 'lobby-tile-media', null, media),
        h('span', 'lobby-tile-text', null, h('span', 'lobby-tile-title', null, title), h('span', 'lobby-tile-sub', null, sub))),
      `ui-btn lobby-tile ${cls}${active ? ' is-active' : ''}`, onClick, { 'aria-label': label });
    const f = p.faction ? FACTIONS[p.faction] : null;
    this.tileCountdownEl = null;
    let factionTile: HTMLElement;
    if (f && p.faction) {
      const sw = factionSwatch(p.faction);
      this.tileCountdownEl = h('span', null, null, this.warEndsAt ? fmtCountdown(this.warEndsAt - Date.now()) : '');
      const sub = h('span', null, null, rank ? `#${rank} · ` : '', this.tileCountdownEl);
      factionTile = tile('tile-war', sw, f.displayName, sub, () => this.togglePanel('war'), this.panel === 'war', `${f.displayName}: war standings`);
      factionTile.style.setProperty('--fc', f.color);
    } else {
      factionTile = tile('tile-faction is-attn', html(ICONS.flag), 'Faction', 'Choose your colours', () => this.togglePanel('faction'),
        this.panel === 'faction', 'Choose your faction');
    }
    const n = ship ? this.hireCount(p, ship) : 0;
    const shipTile = tile('tile-ship', html(ICONS.anchor), ship ? SHIP_CLASSES[ship].displayName : 'No ship',
      ship ? (n > 0 ? `+${n} NPC sailor${n === 1 ? '' : 's'}` : 'Your ship') : 'Craft one', () => this.togglePanel('ships'),
      this.panel === 'ships', 'Your ship: shipyard and crew');
    const design = SHIP_DESIGNS[this.store.selectedShipDesign];
    const designTile = tile('tile-design', designSvg(this.store.selectedShipDesign), design.name, 'Ship design', () => this.togglePanel('design'),
      this.panel === 'design', 'Ship design');
    const wardrobeTile = tile('tile-wardrobe', portrait(p.look, p.faction ?? 'npc', 40, 'lobby-tile-portrait', true), p.name, 'Wardrobe',
      () => this.wardrobe.setOpen(!this.wardrobeOpen), this.wardrobeOpen, 'Wardrobe: change your captain’s look');
    return [factionTile, shipTile, designTile, wardrobeTile];
  }

  /** The one primary action: Choose faction (unpledged) → Launch. */
  private buildCta(p: PlayerProfile, ship: ShipClassId | null): Node[] {
    if (!p.faction) {
      return [
        h('span', 'lobby-cta-info', null, h('span', 'lobby-cta-title', null, 'Pick your colours'), h('span', 'lobby-cta-sub', null, 'to set sail')),
        button(uiContent(ICONS.flag, 'Choose faction'), 'ui-btn is-primary is-lg lobby-cta-btn', () => this.openPanel('faction')),
      ];
    }
    if (!ship) return [button(uiContent(ICONS.anchor, 'Open shipyard'), 'ui-btn is-primary is-lg lobby-cta-btn', () => this.openPanel('ships'))];
    const n = this.hireCount(p, ship);
    return [
      h('span', 'lobby-cta-info', null,
        h('span', 'lobby-cta-title', null, SHIP_CLASSES[ship].displayName),
        h('span', 'lobby-cta-sub', null, n > 0 ? `+${n} NPC · ${fmtInt(n * NPC_CREW.hireCost)}g` : 'Crew: just you')),
      button(uiContent(ICONS.anchor, 'Launch'), 'ui-btn is-primary is-lg lobby-cta-btn', () => this.launch(ship), { title: `Launch your ${SHIP_CLASSES[ship].displayName}` }),
    ];
  }

  // ───────── Launch (shared by the shipyard cards and the primary action) ─────────

  /** Ship the primary action launches: the previewed class if you own it, otherwise your newest ship. */
  private launchClass(p: PlayerProfile): ShipClassId | null {
    const prev = this.store.previewShipClass;
    if (prev && p.ownedShips.includes(prev)) return prev;
    return p.ownedShips[p.ownedShips.length - 1] ?? null;
  }

  /** NPC sailors you may hire for a class: crew room (`max`) and what your banked gold covers (`limit`). */
  private hireLimits(p: PlayerProfile, id: ShipClassId): { max: number; limit: number } {
    const max = Math.max(0, SHIP_CLASSES[id].crewCapacity - 1);
    return { max, limit: Math.min(max, Math.floor(p.gold / NPC_CREW.hireCost)) };
  }

  private hireCount(p: PlayerProfile, id: ShipClassId): number {
    return Math.max(0, Math.min(this.npcHire.get(id) ?? 0, this.hireLimits(p, id).limit));
  }

  private launch(id: ShipClassId): void {
    const p = this.store.profile;
    if (!p || !p.faction || !p.ownedShips.includes(id)) return;
    this.net.send({ t: 'launch', shipClass: id, shipDesign: this.store.selectedShipDesign, npcCrew: this.hireCount(p, id) });
  }

  // ───────── Sections ─────────

  private buildFaction(p: PlayerProfile): Node[] {
    if (p.faction) {
      const f = FACTIONS[p.faction];
      const badge = h('div', 'faction-badge', null, factionSwatch(p.faction),
        h('div', null, null,
          h('div', 'faction-badge-name', null, f.displayName),
          h('div', 'muted small', null, f.identity)));
      badge.style.setProperty('--fc', f.color);
      return [h('h3', 'card-title', null, 'Your faction'), badge,
        h('p', 'muted small', null, 'Pledged for this war. You can choose again when the next war begins.')];
    }
    const cards = FACTION_IDS.map((id) => {
      const f = FACTIONS[id];
      const card = h('div', 'faction-card', null,
        h('div', 'faction-card-head', null, factionSwatch(id), h('span', 'faction-card-name', null, f.displayName)),
        h('p', 'faction-identity', null, f.identity),
        h('ul', 'faction-strengths', null, ...FACTION_STRENGTHS[id].map((t) => h('li', null, null, t))),
        button(uiContent(null, 'Pledge'), 'ui-btn is-wide btn-faction', () => this.confirmFaction(id)));
      card.style.setProperty('--fc', f.color);
      return card;
    });
    return [
      h('p', 'muted small', null, 'Your faction is locked for the whole war. Choose the way you like to sail.'),
      h('div', 'faction-grid', null, ...cards),
    ];
  }

  private confirmFaction(id: FactionId): void {
    const f = FACTIONS[id];
    this.modal.confirm({
      title: `Pledge to the ${f.displayName}?`,
      body: [
        f.identity,
        `Strengths: ${FACTION_STRENGTHS[id].join(', ')}.`,
        'This choice is locked until the current war ends.',
      ],
      confirmLabel: `Join ${f.displayName}`,
      onConfirm: () => this.net.send({ t: 'choose_faction', faction: id }),
    });
  }

  private buildProfile(p: PlayerProfile): Node[] {
    const open = () => this.wardrobe.setOpen(true);
    const face = button(portrait(p.look, p.faction ?? 'npc', 84, 'profile-portrait-img', true), 'profile-portrait', open,
      { title: 'Open the wardrobe', 'aria-label': 'Change your captain’s look' });
    const fac = p.faction ? FACTIONS[p.faction] : null;
    const facLine = h('div', `profile-faction small ${fac ? '' : 'muted'}`, null, fac ? factionSwatch(p.faction!) : null, fac ? fac.displayName : 'No faction yet');
    return [
      h('div', 'profile-head', null,
        face,
        h('div', 'profile-head-main', null,
          h('h3', 'card-title', null, p.name),
          facLine,
          button(uiContent(WARDROBE_BUTTON_ICON, 'Wardrobe'), 'ui-btn is-sm btn-wardrobe', open,
            { title: 'Change your captain’s look' }))),
      h('div', 'stat-grid', null,
        stat('Gold', fmtInt(p.gold), 'gold'),
        stat('Materials', fmtInt(p.materials)),
        stat('Sea Shards', fmtInt(p.seaShards), 'shards'),
        stat('Reputation', fmtInt(p.reputation))),
      h('div', 'stat-grid stat-grid-small', null,
        stat('Voyages', p.stats.voyages),
        stat('Extractions', p.stats.extractions),
        stat('Times sunk', p.stats.sinks),
        stat('Ships sunk', p.stats.shipsSunk),
        stat('Gold earned', fmtInt(p.stats.goldEarned))),
      h('p', 'muted small', null,
        `Gold is war currency. At war end, every ${WAR.goldToShardRate} leftover gold becomes 1 Sea Shard.`),
    ];
  }

  private buildVoyage(v: VoyageResult | null): Node[] {
    if (!v) return [h('h3', 'card-title', null, 'Last voyage'), h('p', 'muted small', null, 'No voyages yet. The sea awaits.')];
    const label = v.outcome === 'extracted' ? 'Extracted safely' : v.outcome === 'sunk' ? 'Sunk at sea' : v.outcome === 'captured' ? 'Ship captured by boarders' : 'Voyage abandoned';
    return [
      h('h3', 'card-title', null, 'Last voyage'),
      h('div', `voyage-outcome outcome-${v.outcome}`, null, label),
      h('div', 'stat-grid', null,
        stat('Gold banked', `+${fmtInt(v.goldBanked)}`, 'gold'),
        // Spec §2: the ship-size share of that gold.
        ...(v.bonusGold && v.rewardMult && v.shipClass ? [stat(`${SHIP_CLASSES[v.shipClass].displayName} bonus ×${v.rewardMult}`, `+${fmtInt(v.bonusGold)}`, 'gold')] : []),
        stat('Materials banked', `+${fmtInt(v.materialsBanked)}`),
        stat('Cargo lost', fmtInt(v.cargoLostValue), v.cargoLostValue > 0 ? 'bad' : ''),
        stat('Time at sea', fmtDuration(v.durationSec))),
    ];
  }

  private buildShipyard(p: PlayerProfile): Node[] {
    const fm = p.faction ? FACTIONS[p.faction] : null;
    const cards = SHIP_CLASS_ORDER.map((id, i) => this.shipCard(p, id, i, fm?.speed ?? 1, fm?.hull ?? 1));
    return [
      h('p', 'muted small', null,
        'Craft ships in order with banked gold and materials. Launch any ship you own as captain.' +
        (p.ammoPacks > 0 ? ` Your ${p.ammoPacks} ammo pack${p.ammoPacks === 1 ? '' : 's'} will be loaded on launch.` : '')),
      h('div', 'ship-list', null, ...cards),
    ];
  }

  private shipCard(p: PlayerProfile, id: ShipClassId, idx: number, speedMod: number, hullMod: number): HTMLElement {
    const s = SHIP_CLASSES[id];
    const owned = p.ownedShips.includes(id);
    const reason = owned ? null : canCraft(p, id);
    const kn = (s.maxSpeed * speedMod * SAIL_SPEED_FACTOR[MAX_SAIL_LEVEL] * MS_TO_KNOTS).toFixed(1);
    const actions: HTMLElement[] = [];
    let hire: HTMLElement | null = null;
    if (owned) {
      const { max: maxNpc, limit } = this.hireLimits(p, id);
      const n = this.hireCount(p, id);
      if (n !== (this.npcHire.get(id) ?? 0)) this.npcHire.set(id, n);
      const cost = n * NPC_CREW.hireCost;
      const launch = button(uiContent(null, n > 0 ? `Launch · ${fmtInt(cost)}g` : 'Launch'), `ui-btn is-primary is-sm${n > 0 ? ' launch-with-crew' : ''}`, () => this.launch(id));
      if (!p.faction) { launch.disabled = true; launch.title = 'Choose a faction first'; }
      actions.push(launch);
      if (!p.faction) actions.push(h('span', 'reason', null, 'Choose a faction first'));
      if (maxNpc > 0) {
        const minus = button('−', 'ui-icon-btn btn-step', () => { this.npcHire.set(id, Math.max(0, n - 1)); this.update(); }, { 'aria-label': 'Fewer NPC sailors' });
        const plus = button('+', 'ui-icon-btn btn-step', () => { this.npcHire.set(id, Math.min(limit, n + 1)); this.update(); }, { 'aria-label': 'More NPC sailors' });
        minus.disabled = n <= 0;
        plus.disabled = n >= limit;
        if (n >= limit && limit < maxNpc) plus.title = `Need ${fmtInt((n + 1) * NPC_CREW.hireCost)} banked gold`;
        hire = h('div', 'npc-hire', { title: `NPC sailors work stations at ${Math.round(NPC_CREW.efficiency * 100)}% of a player and eat too` },
          h('span', 'npc-hire-label', null, html(ICONS.npc), ' NPC sailors'),
          h('div', 'stepper', null, minus, h('span', 'stepper-value', null, String(n)), plus),
          h('span', `npc-hire-cost ${n > 0 ? 'on' : ''}`, null,
            n > 0 ? `${n} × ${NPC_CREW.hireCost} = ${fmtInt(cost)} of ${fmtInt(p.gold)} gold` : `${NPC_CREW.hireCost} gold each · up to ${maxNpc}`),
          limit < maxNpc && n >= limit ? h('span', 'reason', null, 'Not enough banked gold for more') : null);
      }
    } else {
      const craft = button(uiContent(null, 'Craft'), 'ui-btn is-sm', () => this.confirmCraft(id));
      if (reason) { craft.disabled = true; craft.title = reason; }
      actions.push(craft);
      if (reason) actions.push(h('span', 'reason', null, reason));
    }
    const cost = owned
      ? h('span', 'cost', null, s.craftCostGold === 0 && s.craftCostMaterials === 0 ? 'Starter ship' : 'In your fleet')
      : s.craftCostGold === 0 && s.craftCostMaterials === 0
      ? h('span', 'cost', null, 'Starter ship')
      : h('span', 'cost', null,
        h('span', `cost-gold ${p.gold >= s.craftCostGold ? '' : 'short'}`, null, `${fmtInt(s.craftCostGold)} gold`),
        ' + ',
        h('span', `cost-mat ${p.materials >= s.craftCostMaterials ? '' : 'short'}`, null, `${fmtInt(s.craftCostMaterials)} materials`));
    return h('div', `ship-card ${owned ? 'owned' : reason ? 'locked' : 'craftable'}`, null,
      h('div', 'ship-card-head', null,
        h('span', 'ship-tier', null, `${['I', 'II', 'III', 'IV', 'V'][idx]}`),
        h('div', null, null,
          h('div', 'ship-name', null, s.displayName),
          h('div', 'ship-role', null, s.role)),
        h('span', `ship-state ${owned ? 'is-owned' : ''}`, null, owned ? 'Owned' : reason ? 'Locked' : 'Ready to craft')),
      h('dl', 'ship-stats', null,
        h('dt', null, null, 'Crew'), h('dd', null, null, `${s.crewMin}–${s.crewCapacity}`),
        h('dt', null, null, 'Hull'), h('dd', null, null, String(Math.round(s.maxHull * hullMod))),
        h('dt', null, null, 'Speed'), h('dd', null, null, `${kn} kn`),
        h('dt', null, null, 'Cargo'), h('dd', null, null, String(s.cargoCapacity)),
        h('dt', null, null, 'Guns'), h('dd', null, null, `${s.gunsPerSide}×2 + ${s.bowGuns} bow`),
        h('dt', null, null, 'Ammo'), h('dd', null, null, String(s.maxAmmo))),
      button(uiContent(ICONS.eye, 'Preview'), 'ui-btn is-sm is-wide', () => { this.store.previewShip(id); this.setHarborView(true); }, { title: 'Look at this ship class in the harbor' }),
      hire,
      h('div', 'ship-card-foot', null, cost, h('div', 'ship-actions', null, ...actions)));
  }

  private confirmCraft(id: ShipClassId): void {
    const s = SHIP_CLASSES[id];
    this.modal.confirm({
      title: `Craft a ${s.displayName}?`,
      body: [`${s.role}. Costs ${fmtInt(s.craftCostGold)} banked gold and ${fmtInt(s.craftCostMaterials)} materials.`],
      confirmLabel: 'Craft ship',
      onConfirm: () => this.net.send({ t: 'craft_ship', shipClass: id }),
    });
  }

  private buildAmmo(p: PlayerProfile): Node[] {
    const room = Math.max(0, LOBBY.maxAmmoPacksPerLaunch - p.ammoPacks);
    const affordable = Math.floor(p.gold / LOBBY.ammoPackPrice);
    const maxBuy = Math.max(0, Math.min(room, affordable));
    this.ammoQty = Math.max(1, Math.min(this.ammoQty, Math.max(1, maxBuy)));
    const qty = this.ammoQty;
    const total = qty * LOBBY.ammoPackPrice;
    let reason = '';
    if (room === 0) reason = `Hold is full (max ${LOBBY.maxAmmoPacksPerLaunch} packs per launch)`;
    else if (affordable < qty) reason = `Need ${total} gold`;
    const buy = button(uiContent(ICONS.coin, `Buy · ${total}g`), 'ui-btn is-primary is-sm', () => {
      this.net.send({ t: 'buy_ammo_pack', count: this.ammoQty });
    });
    if (reason) { buy.disabled = true; buy.title = reason; }
    const minus = button('−', 'ui-icon-btn btn-step', () => { this.ammoQty = Math.max(1, this.ammoQty - 1); this.update(); }, { 'aria-label': 'Fewer packs' });
    const plus = button('+', 'ui-icon-btn btn-step', () => { this.ammoQty = Math.min(Math.max(1, maxBuy), this.ammoQty + 1); this.update(); }, { 'aria-label': 'More packs' });
    minus.disabled = qty <= 1;
    plus.disabled = qty >= maxBuy;
    return [
      h('p', 'muted small', null,
        `${LOBBY.ammoPackRounds} extra cannonballs per pack, ${LOBBY.ammoPackPrice} gold each. Loaded on your next launch (max ${LOBBY.maxAmmoPacksPerLaunch}).`),
      h('div', 'ammo-owned', null, html(ICONS.ammo), ` Packs ready: `, h('strong', null, null, `${p.ammoPacks} / ${LOBBY.maxAmmoPacksPerLaunch}`)),
      h('div', 'stepper-row', null,
        h('div', 'stepper', null, minus, h('span', 'stepper-value', null, String(qty)), plus),
        buy),
      ...(reason ? [h('span', 'reason', null, reason)] : []),
    ];
  }

  private buildJoin(p: PlayerProfile, lobby: LobbyInfo | null): Node[] {
    const ships = lobby?.joinableShips ?? [];
    const head = [h('p', 'muted small', null, 'Allied ships at sea with free crew slots. Loot is split evenly among the crew.')];
    if (!p.faction) return [...head, h('p', 'muted small', null, 'Pledge to a faction to see allied ships.')];
    if (ships.length === 0) return [...head, h('p', 'empty', null, 'No allied ships are looking for crew right now.')];
    return [...head, h('ul', 'join-list', null, ...ships.map((sh) => {
      const full = sh.crew >= sh.crewCapacity;
      const b = button(uiContent(null, 'Join'), 'ui-btn is-primary is-sm', () => this.net.send({ t: 'join_crew', shipId: sh.shipId }));
      b.disabled = full;
      return h('li', 'join-item', null,
        h('div', null, null,
          h('div', 'join-name', null, sh.name),
          h('div', 'muted small', null, `${SHIP_CLASSES[sh.shipClass]?.displayName ?? sh.shipClass} · crew ${sh.crew}/${sh.crewCapacity}`)),
        b);
    }))];
  }

  private buildWar(war: WarInfo | null, mine: FactionId | null): Node[] {
    this.countdownEl = null;
    if (!war) return [h('h3', 'card-title', null, 'The war'), h('p', 'muted small', null, 'Awaiting news from the front…')];
    this.warEndsAt = war.endsAt;
    this.countdownEl = h('span', 'countdown', null, fmtCountdown(war.endsAt - Date.now()));
    const sorted = [...war.scores].sort((a, b) => b.score - a.score);
    const top = Math.max(1, ...sorted.map((s) => s.score));
    return [
      h('h3', 'card-title', null, `War ${war.warNumber}`),
      h('div', 'war-meta', null,
        h('div', 'war-ends', null, 'Ends in ', this.countdownEl),
        h('div', 'prize-pool', { title: 'Shared prize pool, split between factions by final score (the winner takes a bonus)' },
          html(ICONS.trophy), h('span', null, null, 'Prize pool '), h('strong', null, null, `${fmtInt(war.prizePool ?? 0)} gold`))),
      h('ul', 'score-list', null, ...sorted.map((sc, i) => {
        const f = FACTIONS[sc.faction];
        const fill = h('div', 'score-fill');
        fill.style.width = `${(sc.score / top) * 100}%`;
        const li = h('li', `score-row ${sc.faction === mine ? 'mine' : ''}`, null,
          h('div', 'score-head', null,
            h('span', 'score-rank', null, `${i + 1}`),
            factionSwatch(sc.faction),
            h('span', 'score-name', null, f?.displayName ?? sc.faction),
            h('span', 'score-players muted small', null, `${sc.players} sailor${sc.players === 1 ? '' : 's'}`),
            h('span', 'score-value', null, fmtInt(sc.score))),
          h('div', 'score-bar', null, fill));
        li.style.setProperty('--fc', f?.color ?? '#888');
        return li;
      })),
      h('p', 'muted small', null, 'Faction score grows with every gold coin extracted and every enemy ship sunk.'),
      warHistory(war.history, mine, this.historyOpen, (o) => { this.historyOpen = o; }),
    ];
  }

  private howToPlay(): HTMLElement {
    const row = (k: string, d: string) => h('li', null, null, h('kbd', null, null, k), h('span', null, null, d));
    const guide = button(uiContent(ICONS.star, 'Start step-by-step guide'), 'ui-btn is-primary is-wide how-guide-btn', () => {
      this.closePanel();
      window.dispatchEvent(new CustomEvent(GUIDE_START_EVENT));
    }, { title: 'Replay the first-voyage guide: it highlights each button to press' });
    const crewGuide = button(uiContent(ICONS.npc, 'NPC crew guide'), 'ui-btn is-wide how-guide-btn', () => {
      this.closePanel();
      window.dispatchEvent(new CustomEvent(GUIDE_START_EVENT, { detail: { guide: 'crew' } }));
    }, { title: 'How to hire NPC sailors and give them jobs' });
    const accountGuide = button(uiContent(ICONS.user, 'Create an account guide'), 'ui-btn is-wide how-guide-btn', () => {
      this.closePanel();
      window.dispatchEvent(new CustomEvent(GUIDE_START_EVENT, { detail: { guide: 'account' } }));
    }, { title: 'How to register, save your progress and log in on another device' });
    return h('section', 'card how-to', null,
      guide,
      accountGuide,
      crewGuide,
      h('ol', 'how-steps', null,
        h('li', null, null, 'Launch a ship (or join an ally’s crew).'),
        h('li', null, null, 'Fish, salvage wrecks, trade with merchants and fight for loot.'),
        h('li', null, null, 'Keep the crew fed, patch holes and bail water to stay afloat.'),
        h('li', null, null, 'Return to your harbor or an extraction pillar, slow down, and press ' + keyHint('ship.extract') + ' to bank it all.')),
      h('p', 'muted small', null, 'Sink and you keep only a small share — the rest floats away in a chest for others to claim.'),
      h('p', 'how-touch small', null, 'On a touch screen: steer with the stick on the left; sail and cannon buttons are on the right. The keys below are for keyboards.'),
      h('ul', 'keys', null,
        row(`${keyHint('move.forward')} / ${keyHint('move.back')}`, 'Raise / lower sail'),
        row(`${keyHint('move.left')} / ${keyHint('move.right')}`, 'Steer port / starboard'),
        row(`${keyHint('ship.port')} / ${keyHint('ship.starboard')}`, 'Fire port / starboard broadside'),
        row(keyHint('ship.bow'), 'Fire bow gun'),
        row('1–5', 'Helm · Cannons · Repair · Bail · Fishing'),
        row(keyHint('ship.primary'), 'Jump overboard / climb an enemy hull'),
        row(keyHint('water.return'), 'Swim back to your ship'),
        row('1–5 aboard', 'Boarding actions on an enemy deck'),
        row(keyHint('ship.crew'), 'NPC crew (captain)'),
        row(keyHint('ui.skills'), 'Skills & level'),
        row(keyHint('ship.extract'), 'Extract (in a safe zone)'),
        row(keyHint('ship.trade'), 'Trade (near a merchant)'),
        row(`${keyHint('onfoot.interact')} / ${keyHint('onfoot.jump')}`, 'On foot: use / jump'),
        row(`${keyHint('onfoot.attack')} / ${keyHint('onfoot.guard')}`, 'On foot: attack / guard (or left / right mouse)'),
        row(`${keyHint('onfoot.draw')} / ${keyHint('onfoot.reload')}`, 'On foot: draw or sheathe / reload'),
        row(`${keyHint('onfoot.prev')} ${keyHint('onfoot.next')}`, 'On foot: previous / next weapon (or mouse wheel)'),
        row('Settings', 'Every key can be changed under Settings > Controls'),
        row('Enter', 'Chat'),
        row('Drag / wheel', 'Orbit / zoom camera')));
  }
}
