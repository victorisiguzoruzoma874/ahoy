// Captain's wardrobe (X3, lobby): one picker per Appearance field. Every change previews live on the 3D captain via
// store.setPreviewLook(); Save sends `set_appearance` and the preview is cleared once the server echoes the new look.
// Built once; selection state is updated in place.
import {
  ACCENT_COLORS, APPEARANCE_OPTIONS, BEARD_STYLES, BUILDS, COAT_STYLES, FACTIONS, HAIR_COLORS, HAT_STYLES, SKIN_TONES,
  decodeAppearance, encodeAppearance,
  type Appearance, type BeardStyle, type Build, type CoatStyle, type HatStyle,
} from '@ahoy/shared';
import type { Connection } from '../net/connection';
import type { Store } from '../state/store';
import { button, h, html, setDisabled, setHidden, setText, toggleClass } from './dom';
import { ICONS } from './content';
import { portrait, setPortrait, type PortraitOwner } from './portrait';

/** How long to wait for the server's profile echo before re-enabling Save. */
const SAVE_TIMEOUT_MS = 3500;
const SAVED_NOTE_MS = 2600;
/** The server rate-limits appearance changes (about one per 2 s): don't offer Save again sooner. */
const SAVE_COOLDOWN_MS = 2000;
const PREVIEW_SIZE = 168;

type ColorField = 'skin' | 'hair' | 'accent';
type IconField = 'hat' | 'beard' | 'coat' | 'build';

const SKIN_LABELS = ['Fair', 'Light', 'Tan', 'Bronze', 'Brown', 'Deep'];
const HAIR_LABELS = ['Black', 'Dark brown', 'Chestnut', 'Copper', 'Silver', 'Auburn'];
const ACCENT_LABELS = ['Gold', 'Crimson', 'Sea blue', 'Moss', 'Plum', 'Ivory'];

const ico = (body: string) =>
  `<svg class="icon wd-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const FACE = '<ellipse cx="12" cy="11.5" rx="6" ry="7.3"/><circle cx="9.6" cy="10.4" r=".9" fill="currentColor" stroke="none"/><circle cx="14.4" cy="10.4" r=".9" fill="currentColor" stroke="none"/>';

const HAT_ICONS: Record<HatStyle, { label: string; svg: string }> = {
  tricorn: { label: 'Tricorn', svg: ico('<path d="M7 9.2Q7 3.6 12 3.6Q17 3.6 17 9.2" fill="currentColor" fill-opacity=".3"/><path d="M2.2 8.6Q12 6.4 21.8 8.6Q17.6 15 12 19.6Q6.4 15 2.2 8.6Z" fill="currentColor" fill-opacity=".18"/><path d="M4.8 10.2Q8.6 14.6 12 17.4Q15.4 14.6 19.2 10.2" stroke-width="1.1"/>') },
  bicorne: { label: 'Bicorne', svg: ico('<path d="M1.8 15.5Q12 19.5 22.2 15.5Q19.5 4.8 12 4.8Q4.5 4.8 1.8 15.5Z" fill="currentColor" fill-opacity=".18"/><path d="M4.5 13.6Q6.8 7 12 7Q17.2 7 19.5 13.6" stroke-width="1.2"/><circle cx="14.6" cy="11.4" r="1.9"/>') },
  bandana: { label: 'Bandana', svg: ico('<path d="M4.5 15.5Q3.8 6 12 5.6Q20.2 6 19.5 15.5Q12 12.6 4.5 15.5Z" fill="currentColor" fill-opacity=".18"/><circle cx="19.3" cy="14.6" r="1.6"/><path d="M20.2 16l2.2 4M18.9 16.3l.6 4.6"/><circle cx="9" cy="9.6" r=".7" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r=".7" fill="currentColor" stroke="none"/><circle cx="15.6" cy="10" r=".7" fill="currentColor" stroke="none"/>') },
  cap: { label: 'Cap', svg: ico('<path d="M5 14Q5 4.2 12 4.2Q19 4.2 19 14Z" fill="currentColor" fill-opacity=".18"/><path d="M4 13.4Q12 11.4 20 13.4V18Q12 16 4 18Z"/><path d="M8 13v4M12 12.5v4M16 13v4" stroke-width="1"/>') },
  none: { label: 'None', svg: ico('<circle cx="12" cy="13" r="6.4"/><path d="M5.6 12.4Q5.4 5 12 5.2Q18.6 5 18.4 12.4Q16 9.2 12.4 9.6Q8.4 9.2 5.6 12.4Z" fill="currentColor" fill-opacity=".45"/>') },
};
const BEARD_ICONS: Record<BeardStyle, { label: string; svg: string }> = {
  none: { label: 'Clean', svg: ico(`${FACE}<path d="M9.6 14.8Q12 16.6 14.4 14.8"/>`) },
  stubble: { label: 'Stubble', svg: ico(`${FACE}<path d="M9.8 15.2Q12 16.4 14.2 15.2"/><g fill="currentColor" stroke="none"><circle cx="7.4" cy="14.6" r=".55"/><circle cx="8.4" cy="16.6" r=".55"/><circle cx="10.2" cy="18" r=".55"/><circle cx="12" cy="18.5" r=".55"/><circle cx="13.8" cy="18" r=".55"/><circle cx="15.6" cy="16.6" r=".55"/><circle cx="16.6" cy="14.6" r=".55"/></g>`) },
  full: { label: 'Full', svg: ico(`${FACE}<path d="M6 11.6Q6 21.6 12 22Q18 21.6 18 11.6Q16.4 15 12 14.4Q7.6 15 6 11.6Z" fill="currentColor" fill-opacity=".55"/>`) },
  braided: { label: 'Braided', svg: ico(`${FACE}<path d="M8.6 14.6Q12 12.8 15.4 14.6" stroke-width="2"/><path d="M12 16.5v6.2" stroke-width="2.6"/><path d="M10.6 18.6h2.8M10.6 21h2.8" stroke-width="1.2"/>`) },
};
const COAT_ICONS: Record<CoatStyle, { label: string; svg: string }> = {
  longcoat: { label: 'Longcoat', svg: ico('<path d="M8 3L3.5 6l.6 15.5H9.5L12 12l2.5 9.5h5.4L20.5 6 16 3l-4 6z" fill="currentColor" fill-opacity=".18"/><path d="M8 3l2 7M16 3l-2 7"/><circle cx="9.5" cy="14" r=".7" fill="currentColor"/><circle cx="14.5" cy="14" r=".7" fill="currentColor"/>') },
  vest: { label: 'Vest', svg: ico('<path d="M8.6 3L5.4 5.2 6 20.5h5.6V9.4zM15.4 3l3.2 2.2-.6 15.3h-5.6V9.4z" fill="currentColor" fill-opacity=".18"/><circle cx="10.2" cy="13.5" r=".6" fill="currentColor"/><circle cx="10.2" cy="16.5" r=".6" fill="currentColor"/>') },
  shirt: { label: 'Shirt', svg: ico('<path d="M8 3.5L3 7.2l2.2 4.3L7 10.6V20.5h10V10.6l1.8.9L21 7.2l-5-3.7Q12 8.4 8 3.5Z" fill="currentColor" fill-opacity=".18"/><path d="M12 6.5v4M10.8 7.6l2.4 1M13.2 7.6l-2.4 1"/>') },
};
const BUILD_ICONS: Record<Build, { label: string; svg: string }> = {
  lean: { label: 'Lean', svg: ico('<circle cx="12" cy="7" r="3.2"/><path d="M8 21.5Q7.8 12.6 12 12.6Q16.2 12.6 16 21.5" fill="currentColor" fill-opacity=".18"/>') },
  average: { label: 'Average', svg: ico('<circle cx="12" cy="7" r="3.5"/><path d="M5.6 21.5Q5.6 12.2 12 12.2Q18.4 12.2 18.4 21.5" fill="currentColor" fill-opacity=".18"/>') },
  broad: { label: 'Broad', svg: ico('<circle cx="12" cy="7" r="3.8"/><path d="M2.6 21.5Q3 11.6 12 11.6Q21 11.6 21.4 21.5" fill="currentColor" fill-opacity=".18"/>') },
};

const ICON_OPTIONS: Record<IconField, { label: string; svg: string }[]> = {
  hat: HAT_STYLES.map((s) => HAT_ICONS[s]),
  beard: BEARD_STYLES.map((s) => BEARD_ICONS[s]),
  coat: COAT_STYLES.map((s) => COAT_ICONS[s]),
  build: BUILDS.map((s) => BUILD_ICONS[s]),
};
const COLOR_OPTIONS: Record<ColorField, { colors: readonly string[]; labels: string[] }> = {
  skin: { colors: SKIN_TONES, labels: SKIN_LABELS },
  hair: { colors: HAIR_COLORS, labels: HAIR_LABELS },
  accent: { colors: ACCENT_COLORS, labels: ACCENT_LABELS },
};
const FIELD_LABEL: Record<Exclude<keyof Appearance, 'eyepatch'>, string> = {
  skin: 'Skin', hair: 'Hair', hat: 'Hat', beard: 'Beard', coat: 'Coat', accent: 'Trim', build: 'Build',
};
const ROW_ORDER: Exclude<keyof Appearance, 'eyepatch'>[] = ['hat', 'coat', 'accent', 'skin', 'hair', 'beard', 'build'];

const WARDROBE_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7.5a2 2 0 1 1 2-2c0 1.2-2 1.6-2 3.2"/><path d="M12 8.7L2.8 15.4c-.9.7-.4 2.1.7 2.1h17c1.1 0 1.6-1.4.7-2.1z"/></svg>';
const DICE_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><circle cx="8.5" cy="8.5" r="1" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1" fill="currentColor"/></svg>';
const UNDO_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
export const WARDROBE_BUTTON_ICON = WARDROBE_ICON;

export function randomAppearance(rand: () => number = Math.random): Appearance {
  const a = {} as Appearance;
  for (const k of Object.keys(APPEARANCE_OPTIONS) as (keyof Appearance)[]) a[k] = Math.floor(rand() * APPEARANCE_OPTIONS[k]) % APPEARANCE_OPTIONS[k];
  // An eyepatch on every other captain gets old: keep it to roughly one in four.
  a.eyepatch = rand() < 0.25 ? 1 : 0;
  return a;
}

export class Wardrobe {
  readonly el: HTMLElement;
  private open = false;
  private draft: Appearance = decodeAppearance(0);
  private pending: { look: number; at: number } | null = null;
  private savedAt = 0;
  private sentAt = -Infinity;
  private coolTimer = 0;
  private failed = false;
  private opts = {} as Record<Exclude<keyof Appearance, 'eyepatch'>, HTMLButtonElement[]>;
  /** Every dress-up row: kept for the saved look's sake but never shown, because the player is always the Axe Captain, who comes as he is. */
  private dressRows: HTMLElement[] = [];
  private axeNote = h('p', 'wd-note', null, 'You sail as the Axe Captain. His look is his own and his battle axe is his only weapon, so there is nothing to dress.');
  private patchBtn: HTMLButtonElement;
  private patchState = h('span', 'wd-switch-state');
  private preview: HTMLImageElement;
  private nameEl = h('div', 'wd-name');
  private factionEl = h('div', 'wd-faction');
  private statusEl = h('div', 'wd-status', { role: 'status', 'aria-live': 'polite' });
  private saveBtn: HTMLButtonElement;
  private resetBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  /** Called when the wardrobe opens/closes (the lobby hides its panels so the 3D captain is in view). */
  onToggle: (open: boolean) => void = () => {};

  constructor(private store: Store, private net: Connection) {
    this.preview = portrait(null, 'npc', PREVIEW_SIZE, 'wd-portrait', true);

    const rows: HTMLElement[] = [];
    for (const field of ROW_ORDER) {
      const list = h('div', 'wd-opts', { role: 'radiogroup', 'aria-label': FIELD_LABEL[field] });
      const btns: HTMLButtonElement[] = [];
      if (field === 'skin' || field === 'hair' || field === 'accent') {
        const { colors, labels } = COLOR_OPTIONS[field];
        colors.forEach((c, i) => {
          const b = button(h('span', 'wd-swatch-dot'), `wd-swatch wd-${field}`, () => this.pick(field, i),
            { role: 'radio', 'aria-label': labels[i], title: labels[i], 'aria-checked': 'false' });
          b.style.setProperty('--sw', c);
          btns.push(b);
        });
      } else {
        ICON_OPTIONS[field].forEach((o, i) => {
          const b = button(h('span', 'wd-opt-inner', null, html(o.svg), h('span', 'wd-opt-label', null, o.label)),
            'wd-opt', () => this.pick(field, i), { role: 'radio', 'aria-label': o.label, title: o.label, 'aria-checked': 'false' });
          btns.push(b);
        });
      }
      list.append(...btns);
      this.opts[field] = btns;
      const row = h('div', `wd-row wd-row-${field}`, null, h('span', 'wd-label', null, FIELD_LABEL[field]), list);
      this.dressRows.push(row);
      rows.push(row);
    }
    this.patchBtn = button(h('span', 'wd-switch-inner', null, h('span', 'wd-switch-track', null, h('span', 'wd-switch-knob')), this.patchState),
      'wd-switch', () => this.pick('eyepatch', this.draft.eyepatch ? 0 : 1), { role: 'switch', 'aria-checked': 'false', 'aria-label': 'Eyepatch' });
    const patchRow = h('div', 'wd-row wd-row-eyepatch', null, h('span', 'wd-label', null, 'Eyepatch'), h('div', 'wd-opts', null, this.patchBtn));
    this.dressRows.push(patchRow);
    rows.push(patchRow);
    rows.unshift(this.axeNote);

    const randomBtn = button(h('span', 'wd-btn-inner', null, html(DICE_ICON), 'Randomize'), 'ui-btn is-sm wd-random', () => this.randomize(),
      { title: 'Roll a random look' });
    this.resetBtn = button(h('span', 'wd-btn-inner', null, html(UNDO_ICON), 'Reset to saved'), 'ui-btn is-sm wd-reset', () => this.reset(),
      { title: 'Back to the look you last saved' });
    this.saveBtn = button('Save look', 'ui-btn is-primary wd-save', () => this.save());
    const closeBtn = button('Close', 'ui-btn wd-close', () => this.setOpen(false), { title: 'Close without saving (Esc)' });
    const xBtn = button(h('span', 'ui-ico', null, html(ICONS.close)), 'ui-icon-btn wd-x', () => this.setOpen(false), { 'aria-label': 'Close wardrobe', title: 'Close (Esc)' });

    this.bodyEl = h('div', 'wd-body', null,
      h('div', 'wd-preview', null,
        h('div', 'wd-medallion', null, this.preview),
        h('div', 'wd-id', null, this.nameEl, this.factionEl,
          h('div', 'wd-tools', null, randomBtn, this.resetBtn))),
      h('div', 'wd-pickers', null, ...rows));

    this.el = h('section', 'wardrobe card interactive', { role: 'dialog', 'aria-label': 'Captain’s wardrobe' },
      h('div', 'wd-head', null, h('span', 'wd-head-icon', null, html(WARDROBE_ICON)), h('h3', 'card-title wd-title', null, 'Captain’s wardrobe'), xBtn),
      this.bodyEl,
      h('div', 'wd-foot', null, this.statusEl, h('div', 'wd-actions', null, closeBtn, this.saveBtn)));
    this.el.hidden = true;
    const styleNote = document.createElement('p');
    styleNote.style.cssText = 'padding:10px 18px;font-size:12px;line-height:1.5';
    styleNote.textContent = 'Reference cast uses fixed character outfits. Switch to the customizable crew to use these wardrobe options. ';
    const styleButton = document.createElement('button');
    styleButton.className = 'ui-btn is-sm';
    const custom = localStorage.getItem('ahoy-character-style') === 'custom';
    styleButton.textContent = custom ? 'Use reference cast' : 'Use customizable crew';
    styleButton.onclick = () => { localStorage.setItem('ahoy-character-style', custom ? 'reference' : 'custom'); location.reload(); };
    styleNote.append(styleButton);
    this.bodyEl.prepend(styleNote);
  }

  get isOpen(): boolean { return this.open; }

  setOpen(open: boolean): void {
    if (open === this.open) return;
    if (open) {
      const p = this.store.profile;
      if (!p || this.store.mode !== 'lobby') return;
      this.draft = decodeAppearance(this.store.previewLook ?? this.pending?.look ?? p.look);
      this.failed = false;
      this.open = true;
      setHidden(this.el, false);
      this.bodyEl.scrollTop = 0;
      this.render();
    } else {
      this.open = false;
      setHidden(this.el, true);
      // Keep showing a look that is still being saved; otherwise drop the unsaved preview.
      const keep = this.pending && encodeAppearance(this.draft) === this.pending.look ? this.pending.look : null;
      if (this.store.previewLook !== keep) this.store.setPreviewLook(keep);
    }
    this.onToggle(open);
  }

  toggle(): void { this.setOpen(!this.open); }

  private get savedLook(): number | null { return this.store.profile?.look ?? null; }

  private pick(field: keyof Appearance, value: number): void {
    if (!this.open) return;
    this.draft = { ...this.draft, [field]: value };
    this.changed();
  }

  private changed(): void {
    this.failed = false;
    this.savedAt = 0;
    this.store.setPreviewLook(encodeAppearance(this.draft));
    this.render();
  }

  private randomize(): void {
    const cur = encodeAppearance(this.draft);
    const roll = () => randomAppearance();
    let next = roll();
    for (let i = 0; i < 4 && encodeAppearance(next) === cur; i++) next = roll();
    this.draft = next;
    this.changed();
  }

  private reset(): void {
    const saved = this.savedLook;
    if (saved === null) return;
    this.draft = decodeAppearance(saved);
    this.failed = false;
    if (this.store.previewLook !== null) this.store.setPreviewLook(null);
    this.render();
  }

  private save(): void {
    const look = encodeAppearance(this.draft);
    if (this.pending || look === this.savedLook || this.store.mode !== 'lobby' || this.coolingDown()) return;
    this.pending = { look, at: performance.now() };
    this.sentAt = this.pending.at;
    this.failed = false;
    this.net.send({ t: 'set_appearance', look });
    this.render();
  }

  private coolingDown(): boolean { return performance.now() - this.sentAt < SAVE_COOLDOWN_MS; }

  /** Once a second (lobby tick): lets a save that never got an echo time out. */
  tick(): void { this.update(); }

  /** Every UI render, in any mode: watches for the save echo, closes outside the lobby, refreshes when open. */
  update(): void {
    const s = this.store;
    if (this.open && s.mode !== 'lobby') this.setOpen(false);
    const pend = this.pending;
    if (pend) {
      if (s.profile?.look === pend.look) {
        this.pending = null;
        this.savedAt = performance.now();
        if (s.previewLook === pend.look) s.setPreviewLook(null);
      } else if (performance.now() - pend.at > SAVE_TIMEOUT_MS || s.mode !== 'lobby') {
        this.pending = null;
        this.failed = true;
        if (!this.open && s.previewLook === pend.look) s.setPreviewLook(null);
      }
    } else if (!this.open && s.mode !== 'lobby' && s.previewLook !== null) {
      s.setPreviewLook(null);
    }
    if (this.open) this.render();
  }

  private render(): void {
    const p = this.store.profile;
    const a = this.draft;
    const look = encodeAppearance(a);
    const owner: PortraitOwner = p?.faction ?? 'npc';
    for (const field of ROW_ORDER) {
      this.opts[field].forEach((b, i) => {
        const on = a[field] === i;
        toggleClass(b, 'active', on);
        if (b.getAttribute('aria-checked') !== String(on)) b.setAttribute('aria-checked', String(on));
      });
    }
    for (const row of this.dressRows) setHidden(row, true);
    const patch = a.eyepatch === 1;
    toggleClass(this.patchBtn, 'active', patch);
    if (this.patchBtn.getAttribute('aria-checked') !== String(patch)) this.patchBtn.setAttribute('aria-checked', String(patch));
    setText(this.patchState, patch ? 'Worn' : 'None');
    setPortrait(this.preview, look, owner, PREVIEW_SIZE, true);
    setText(this.nameEl, p?.name ?? 'Captain');
    const f = p?.faction ? FACTIONS[p.faction] : null;
    setText(this.factionEl, f ? `${f.displayName} colours` : 'Unpledged — faction colours come with your pledge');
    if (f) this.factionEl.style.setProperty('--fc', f.color); else this.factionEl.style.removeProperty('--fc');
    toggleClass(this.factionEl, 'unpledged', !f);

    const dirty = look !== this.savedLook;
    const saving = this.pending !== null;
    const cooling = !saving && dirty && this.coolingDown();
    setDisabled(this.saveBtn, saving || !dirty || cooling);
    if (cooling && !this.coolTimer) {
      this.coolTimer = window.setTimeout(() => { this.coolTimer = 0; if (this.open) this.render(); }, SAVE_COOLDOWN_MS - (performance.now() - this.sentAt) + 20);
    }
    setDisabled(this.resetBtn, saving || !dirty);
    setText(this.saveBtn, saving ? 'Saving…' : 'Save look');
    toggleClass(this.el, 'is-dirty', dirty);
    let status: string;
    let tone = '';
    if (saving) status = 'Sending your new look to the harbor…';
    else if (this.failed) { status = 'Not saved — the harbor didn’t answer. Try again in a moment.'; tone = 'bad'; }
    else if (!dirty && this.savedAt && performance.now() - this.savedAt < SAVED_NOTE_MS) { status = 'Saved! Your crew will know you anywhere.'; tone = 'good'; }
    else if (dirty) { status = 'Unsaved changes — previewing on your captain.'; tone = 'warn'; }
    else status = 'This is your saved look.';
    setText(this.statusEl, status);
    toggleClass(this.statusEl, 'good', tone === 'good');
    toggleClass(this.statusEl, 'bad', tone === 'bad');
    toggleClass(this.statusEl, 'warn', tone === 'warn');
  }
}
