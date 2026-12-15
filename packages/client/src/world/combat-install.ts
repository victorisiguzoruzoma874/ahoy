// One-call wiring of the combat client to the on-foot layer (onfoot.ts) and the touch HUD (ui/context-actions.ts).
//   const combat = installCombatClient({ quality, localId, send, local, groundY, project });
//   // every frame:        combat.update(dt, t)
//   // server messages:    combat.client.onResult / onEvents / onEnemies
//   // teardown:           combat.dispose()
// One input path for every place you can fight (island, cave, ship deck): this module owns the window key/pointer
// listeners and the HUD/touch weapon buttons, and asks `stance()` (combat-context.ts) whether weapons are usable, so a
// player at the helm or in the water never reaches the combat controller. Touch and the desktop HUD get a hold button
// via registerContextAction; keyboard/mouse use the same controller methods, so every input triggers the same logic.
import { weaponDef, type WeaponFamily, type WeaponId } from '@ahoy/shared';
import type { Character } from './characters';
import type { Quality } from '../state/store';
import type { CombatIntent } from '@ahoy/shared';
import { CombatClient } from './combat-client';
import type { Project } from './combat-hud';
import { getOnFoot } from './onfoot';
import { stanceCanFight, stanceNote, type CombatStance } from './combat-context';
import { fightView, fightLabelWithKey } from './fight-button';
import { SlashFx } from './slash-fx';
import { MuzzleFx } from './muzzle-fx';
import { registerContextAction } from '../ui/context-actions';

export interface InstallOpts {
  quality: Quality; localId: string | (() => string);
  send(i: CombatIntent): void;
  /** The local fighter's figure: swimmer/walker ashore, or the body on the deck. */
  local(): Character | null;
  tiers(): Partial<Record<WeaponFamily, number>>;
  /** Found weapons held (Old Rusty Sword). */
  found?(): WeaponId[];
  equipped?(): string | undefined;
  groundY?(x: number, z: number): number;
  project?: Project;
  onDenied?(reason: string): void;
  /** Equipment panel hook (I key / Gear button). */
  toggleEquipment?(): void;
  /** Where the player is (see combat-context.ts). Default: the on-foot controller's state. */
  stance?(): CombatStance;
  /** World pose of the body while walking the deck (the on-foot walker is null there). */
  deckPose?(): { x: number; z: number; facing: number } | null;
}

const SVG = (d: string) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const ICONS = { attack: SVG('M5 19L17 7M14 5h5v5M5 19l2-2'), guard: SVG('M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z'), reload: SVG('M4 12a8 8 0 0 1 14-5M20 4v4h-4M20 12a8 8 0 0 1-14 5M4 20v-4h4'), swap: SVG('M7 7h11l-3-3M17 17H6l3 3'), gear: SVG('M4 7h16M4 12h16M4 17h16M8 5v4M16 10v4M10 15v4'),
  // Sword: blade running to the top right, crossguard, grip and pommel.
  sword: SVG('M20 4l-9.5 9.5M20 4h-4M20 4v4M8 11l5 5M6 18l-2 2M9 15l-3 3') };

export interface InstalledCombat { client: CombatClient; update(dt: number, t: number): void; dispose(): void; stance(): CombatStance }

const typing = (): boolean => { if (typeof document === 'undefined') return false; const el = document.activeElement; return el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); };

export function installCombatClient(o: InstallOpts): InstalledCombat {
  const stance = (): CombatStance => o.stance?.() ?? (getOnFoot()?.state === 'on_foot' ? 'island' : 'none');
  /** Weapons usable right now: a fighting stance with no dialogue / merchant modal and no ship transition pending. */
  const live = (): boolean => {
    if (!stanceCanFight(stance())) return false;
    const f = getOnFoot();
    return !f || f.overlay.inputAllowed(f.state);
  };
  const client = new CombatClient({
    quality: o.quality, localId: o.localId, send: o.send, local: o.local, tiers: o.tiers, found: o.found, equipped: o.equipped, groundY: o.groundY, project: o.project, onDenied: o.onDenied,
    walker: () => getOnFoot()?.walker() ?? o.deckPose?.() ?? null,
    aim: () => {
      if (stance() === 'deck') { const p = o.deckPose?.(); return p ? p.facing : null; }
      const d = getOnFoot()?.aimDir(); return d ? Math.atan2(d.x, d.z) : null;
    },
    active: live,
    mode: () => (stance() === 'deck' ? 'deck' : 'island'),
  });
  // Bright slash trails for every melee swing (the local player's and remote players'); the ribbons live in the enemies' group so the scene mounts them with it.
  const slash = new SlashFx(o.quality);
  client.enemies.group.add(slash.group);
  client.onAttackClip = (ch, w, combo, clip) => slash.start(ch, w, combo, clip);
  // Muzzle flash, sparks, smoke and a tracer for every gun shot (the local player's and remote players').
  const muzzle = new MuzzleFx(o.quality);
  client.enemies.group.add(muzzle.group);
  client.onShot = (ch, w) => muzzle.fire(ch, w);
  client.controller.setToggleEquipment(() => o.toggleEquipment?.());
  const c = client.controller;
  const weapon = () => (c.weapon ? weaponDef(c.weapon) ?? null : null);
  const fighting = () => live();
  const view = () => fightView({ live: fighting(), owned: c.owned(), weapon: c.activeWeapon, drawn: c.drawn });
  // The FIGHT button changes with what the player carries (see fight-button.ts). The label is read on every HUD refresh.
  const fightAction = { id: 'combat-attack', icon: ICONS.sword, cls: 'ctx-weapon ctx-round', onPress: () => c.fightDown(), onRelease: () => c.fightUp(), visible: () => view().visible };
  Object.defineProperty(fightAction, 'label', { get: () => fightLabelWithKey(view()), enumerable: true });
  const offs = [
    // Only exists while weapons are usable, so at the helm / in the water / in a dialogue it is gone.
    registerContextAction(fightAction as never),
    registerContextAction({ id: 'combat-sheathe', label: 'Sheathe', cls: 'ctx-round', icon: ICONS.swap, onPress: () => c.sheathe(), visible: () => view().canSheathe }),
    registerContextAction({ id: 'combat-guard', label: 'Guard', cls: 'ctx-round', icon: ICONS.guard, onPress: () => c.guardDown(), onRelease: () => c.guardUp(), visible: () => fighting() && (weapon()?.blockStaminaCost ?? 0) > 0 }),
    registerContextAction({ id: 'combat-reload', label: 'Reload', cls: 'ctx-round', icon: ICONS.reload, onPress: () => c.reload(), visible: () => fighting() && weapon()?.kind === 'ranged' }),
    registerContextAction({ id: 'combat-equipment', label: 'Gear', cls: 'ctx-round', icon: ICONS.gear, onPress: () => o.toggleEquipment?.(), visible: () => fighting() && stance() === 'island' }),
    registerContextAction({ id: 'combat-swap', label: 'Swap', cls: 'ctx-round', icon: ICONS.swap, onPress: () => c.cycle(1), visible: () => view().canSwap }),
  ];
  // Window listeners (capture, so a handled key never also fires a ship control such as the bow cannon on Space).
  const down = (e: KeyboardEvent) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || typing() || !live()) return;
    if (c.key(e.code, true)) { e.preventDefault(); e.stopImmediatePropagation(); }
  };
  const up = (e: KeyboardEvent) => { c.key(e.code, false); };   // releases always pass: a held attack / guard must not stick
  const pdown = (e: MouseEvent) => { if ((e.target as HTMLElement | null)?.tagName === 'CANVAS' && live() && c.pointer(e.button, true)) e.preventDefault(); };
  const pup = (e: MouseEvent) => { c.pointer(e.button, false); };
  const ctx = (e: Event) => { if ((e.target as HTMLElement | null)?.tagName === 'CANVAS' && stance() === 'island') e.preventDefault(); };
  const blur = () => { c.attackUp(); c.guardUp(); };
  const win = typeof window === 'undefined' ? null : window;
  win?.addEventListener('keydown', down as EventListener, { capture: true }); win?.addEventListener('keyup', up as EventListener);
  win?.addEventListener('mousedown', pdown as EventListener); win?.addEventListener('mouseup', pup as EventListener); win?.addEventListener('contextmenu', ctx); win?.addEventListener('blur', blur);
  return {
    client, stance,
    update(dt, t) { client.update(dt, t); slash.update(dt); muzzle.update(dt); },
    dispose() {
      for (const off of offs) off();
      win?.removeEventListener('keydown', down as EventListener, { capture: true }); win?.removeEventListener('keyup', up as EventListener);
      win?.removeEventListener('mousedown', pdown as EventListener); win?.removeEventListener('mouseup', pup as EventListener); win?.removeEventListener('contextmenu', ctx); win?.removeEventListener('blur', blur);
      client.onAttackClip = undefined; client.onShot = undefined; client.enemies.group.remove(slash.group); slash.dispose(); muzzle.dispose();
      client.dispose();
    },
  };
}
export { stanceNote };
