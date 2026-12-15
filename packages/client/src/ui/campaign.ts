// Campaign UI: "The Drowned Crown". The story book (stage list + storyboard + launch), the at-sea objective tracker
// with sub-missions, radio hails from the cast, the stage-clear screen and the ending choice.
// The server judges everything (server/src/campaign.ts); this file only shows it and sends `launch` / `campaign_ending`.
import {
  ACTS, CAST, ENDINGS, SHIP_CLASSES, SHIP_CLASS_ORDER, STAGES, STAGE_COUNT, STAGE_HINTS, objectiveList, stageById, stageUnlocked, stepHint,
  type CampaignEnding, type CastId, type Objective, type Panel, type ShipClassId, type StageDef, type StageResult,
} from '@ahoy/shared';
import type { Connection } from '../net/connection';
import type { Store } from '../state/store';
import { button, h, setHidden } from './dom';
import { portrait } from './portrait';

const HAIL_SECONDS = 8;
const STORY_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5"/><path d="M9 8h6M9 12h6"/></svg>';

/** The objective text with its {n} progress filled in. */
export function objectiveLabel(o: Objective, progress: number, goal: number): string {
  const timed = o.kind === 'survive' || o.kind === 'hold';
  const n = goal > 0 ? (timed ? `${progress}s / ${goal}s` : `${progress} / ${goal}`) : '';
  return o.text.includes('{n}') ? o.text.replace('{n}', n) : (n && !timed ? `${o.text} (${n})` : o.text);
}

function stripN(text: string): string { return text.replace(/\s*\(?\{n\}\)?/g, ''); }

export class CampaignUI {
  readonly el: HTMLDivElement;
  private openBtn: HTMLButtonElement;
  private book: HTMLDivElement;
  private tracker: HTMLDivElement;
  private hailCard: HTMLDivElement;
  private clear: HTMLDivElement;
  private selected = 1;
  private shipChoice: ShipClassId | null = null;
  private bookOpen = false;
  private trackerOpen = true;
  /** Hint shown for this (stage, objective) in the tracker; reset when the objective changes. */
  private hintFor = '';
  private lastBookKey = '';
  private lastTrackerKey = '';
  private lastClearKey = '';
  private hailShown: { who: CastId; text: string; until: number } | null = null;

  constructor(private store: Store, private net: Connection) {
    this.openBtn = button(h('span', 'cmp-btn-in', null, h('span', 'cmp-ico', null), 'Story'), 'cmp-open ui-btn is-sm', () => this.setOpen(!this.bookOpen), { title: 'The Drowned Crown: the campaign story' });
    (this.openBtn.querySelector('.cmp-ico') as HTMLElement).innerHTML = STORY_ICON;
    this.book = h('div', 'cmp-book', { role: 'dialog', 'aria-label': 'The Drowned Crown' });
    this.tracker = h('div', 'cmp-tracker');
    this.hailCard = h('div', 'cmp-hail');
    this.clear = h('div', 'cmp-clear', { role: 'dialog' });
    this.el = h('div', 'cmp-root', null, this.openBtn, this.book, this.tracker, this.hailCard, this.clear);
    setHidden(this.book, true); setHidden(this.tracker, true); setHidden(this.hailCard, true); setHidden(this.clear, true);
    window.setInterval(() => this.tickHails(), 250);
  }

  get isOpen(): boolean { return this.bookOpen; }

  setOpen(open: boolean): void {
    this.bookOpen = open;
    if (open) {
      // Start on the next playable stage.
      this.selected = Math.min(STAGE_COUNT, (this.store.profile?.campaign?.cleared ?? 0) + 1);
      this.lastBookKey = '';
    }
    this.update();
  }

  // ───────── Per-frame update (called from ui/index.ts render) ─────────

  update(): void {
    const s = this.store;
    const lobby = s.mode === 'lobby';
    setHidden(this.openBtn, !lobby || !s.profile);
    if (!lobby && this.bookOpen) this.bookOpen = false;
    this.renderBook();
    this.renderTracker();
    this.renderClear();
  }

  // ───────── Portraits & panels ─────────

  private face(who: CastId, size: number): HTMLElement {
    if (who === 'captain') {
      const p = this.store.profile;
      const img = portrait(p?.look ?? null, p?.faction ?? 'npc', size, 'cmp-face', true);
      img.alt = 'You, the Captain';
      return img;
    }
    const img = h('img', 'cmp-face', { src: `/story/${who}.jpg`, alt: CAST[who].name, width: size, height: size, loading: 'lazy' });
    img.style.setProperty('--c', CAST[who].color);
    return img;
  }

  private panel(p: Panel, index: number): HTMLElement {
    const cast = CAST[p.who];
    const you = p.who === 'captain';
    const name = you ? (this.store.profile?.name ?? 'You') : cast.name;
    const el = h('div', `cmp-panel ${you ? 'is-you' : 'is-them'}`, null,
      h('div', 'cmp-portrait', null, this.face(p.who, 84)),
      h('div', 'cmp-bubble', null, h('div', 'cmp-name', null, name, h('span', 'cmp-role', null, you ? 'The Captain' : cast.title)), h('p', null, null, p.text)));
    el.style.setProperty('--c', cast.color);
    el.style.setProperty('--i', String(index));
    return el;
  }

  private strip(panels: Panel[]): HTMLElement {
    return h('div', 'cmp-strip', null, ...panels.map((p, i) => this.panel(p, i)));
  }

  // ───────── The story book (lobby) ─────────

  private renderBook(): void {
    setHidden(this.book, !this.bookOpen);
    if (!this.bookOpen) return;
    const p = this.store.profile;
    const camp = p?.campaign;
    const owned = p?.ownedShips ?? ['light_skiff'];
    if (!this.shipChoice || !owned.includes(this.shipChoice)) this.shipChoice = owned[owned.length - 1] ?? 'light_skiff';
    const key = JSON.stringify([this.selected, camp, owned, this.shipChoice, p?.faction, p?.look]);
    if (key === this.lastBookKey) return;
    this.lastBookKey = key;

    const cleared = camp?.cleared ?? 0;
    const list = h('nav', 'cmp-list');
    let lastAct = 0;
    for (const st of STAGES) {
      if (st.act !== lastAct) { lastAct = st.act; list.append(h('div', 'cmp-act', null, ACTS[st.act].title)); }
      const locked = !stageUnlocked(camp, st.id);
      const done = st.id <= cleared;
      const row = button(
        h('span', 'cmp-row', null,
          h('span', 'cmp-num', null, done ? '✓' : locked ? '🔒' : String(st.id)),
          h('span', 'cmp-row-t', null, st.title),
          h('span', 'cmp-row-who', null, CAST[st.spotlight].id === 'captain' ? 'The Captain' : CAST[st.spotlight].name)),
        `cmp-item${st.id === this.selected ? ' is-sel' : ''}${locked ? ' is-locked' : ''}${done ? ' is-done' : ''}`,
        () => { this.selected = st.id; this.lastBookKey = ''; this.update(); });
      list.append(row);
    }

    const st = stageById(this.selected)!;
    const locked = !stageUnlocked(camp, st.id);
    const detail = h('div', 'cmp-detail');
    detail.append(
      h('div', 'cmp-head', null,
        h('div', 'cmp-head-face', null, this.face(st.spotlight, 72)),
        h('div', null, null,
          h('div', 'cmp-kicker', null, `${ACTS[st.act].title} · Stage ${st.id} of ${STAGE_COUNT}`),
          h('h2', null, null, st.title),
          h('div', 'cmp-sub', null, `Starring ${CAST[st.spotlight].name}`, h('span', 'cmp-chip', null, st.teaches)))),
      h('p', 'cmp-blurb', null, st.blurb),
      this.strip(st.intro),
      this.objectivesBlock(st, camp?.subs ?? []),
      this.hintsBlock(st),
      this.rewardBlock(st),
    );

    // Launch row.
    const launch = h('div', 'cmp-launch');
    if (!p?.faction) launch.append(h('p', 'cmp-note', null, 'Choose a faction in the lobby before you set sail.'));
    else if (locked) launch.append(h('p', 'cmp-note', null, `Clear stage ${st.id - 1} to unlock this one.`));
    else {
      const sel = h('select', 'cmp-ship', { 'aria-label': 'Ship' });
      for (const c of SHIP_CLASS_ORDER) if (owned.includes(c)) {
        const o = h('option', null, { value: c }, SHIP_CLASSES[c].displayName);
        if (c === this.shipChoice) o.selected = true;
        sel.append(o);
      }
      sel.addEventListener('change', () => { this.shipChoice = sel.value as ShipClassId; this.lastBookKey = ''; });
      launch.append(h('label', 'cmp-ship-l', null, 'Ship ', sel),
        button(st.id <= cleared ? `Replay stage ${st.id}` : `Begin stage ${st.id}`, 'ui-btn is-primary is-lg cmp-go', () => this.launch(st)));
    }
    detail.append(launch);

    const close = button('×', 'ui-icon-btn cmp-close', () => this.setOpen(false), { 'aria-label': 'Close' });
    const bar = h('div', 'cmp-bar', null, h('div', 'cmp-title', null, 'THE DROWNED CROWN', h('span', null, null, `${cleared} / ${STAGE_COUNT} cleared${camp?.titles.length ? ' · ' + camp.titles[camp.titles.length - 1] : ''}`)), close);
    this.book.replaceChildren(bar, h('div', 'cmp-cols', null, list, detail));
  }

  private objectivesBlock(st: StageDef, paid: string[]): HTMLElement {
    const main = h('ol', 'cmp-obj');
    for (const o of objectiveList(st)) main.append(h('li', null, null, stripN(o.text)));
    const subs = h('ul', 'cmp-subs');
    for (const sub of st.subs) {
      const got = paid.includes(`${st.id}.${sub.id}`);
      subs.append(h('li', got ? 'is-paid' : '', null, h('span', 'cmp-tick', null, got ? '✓' : '○'), h('span', null, null, sub.text), h('b', null, null, `${sub.gold}g`)));
    }
    return h('div', 'cmp-goals', null,
      h('div', null, null, h('h3', null, null, 'Missions'), main),
      h('div', null, null, h('h3', null, null, 'Sub-missions', h('small', null, null, 'optional, paid once')), subs));
  }

  /** Tips and a hint per objective. Collapsed by default so the story is not spoiled by accident. */
  private hintsBlock(st: StageDef): HTMLElement {
    const hints = STAGE_HINTS[st.id];
    const d = h('details', 'cmp-hints');
    d.append(h('summary', null, null, 'Hints: how to complete this stage'));
    if (!hints) return d;
    d.append(
      h('h3', null, null, 'Tips'), h('ul', 'cmp-tips', null, ...hints.tips.map(t => h('li', null, null, t))),
      h('h3', null, null, 'Step by step'), h('ol', 'cmp-steps', null, ...hints.steps.map(t => h('li', null, null, t))));
    return d;
  }

  private rewardBlock(st: StageDef): HTMLElement {
    const r = st.reward;
    const bits = [`${r.gold} gold`];
    if (r.materials) bits.push(`${r.materials} materials`);
    if (r.skill) bits.push(`${r.skill.xp} ${r.skill.id} XP`);
    if (r.ship) bits.push(`${SHIP_CLASSES[r.ship].displayName} (ship)`);
    if (r.title) bits.push(`title "${r.title}"`);
    return h('p', 'cmp-reward', null, h('b', null, null, 'Reward: '), bits.join(' · '));
  }

  private launch(st: StageDef): void {
    const ship = this.shipChoice ?? 'light_skiff';
    this.store.pendingStage = st.id;
    this.net.send({ t: 'launch', shipClass: ship, shipDesign: this.store.selectedShipDesign, npcCrew: 0, stage: st.id });
    this.setOpen(false);
  }

  // ───────── At sea: tracker ─────────

  private renderTracker(): void {
    const s = this.store, run = s.campaignRun;
    const show = s.mode === 'sea' && !!run;
    setHidden(this.tracker, !show);
    if (!show || !run) return;
    const st = stageById(run.stage);
    if (!st) return;
    const objs = objectiveList(st);
    const o = objs[run.objective];
    const you = s.snapshot?.ships.find(x => x.id === s.snapshot?.you?.shipId);
    let nav = '';
    let navDeg: number | null = null;
    if (run.mark && you) {
      const dx = run.mark.x - you.x, dz = run.mark.z - you.z;
      const dist = Math.round(Math.hypot(dx, dz));
      // Compass bearing of the mark relative to the bow (forward = +Z, steer + = starboard).
      const rel = Math.atan2(dx, dz) - you.heading;
      navDeg = (rel * 180) / Math.PI;
      nav = `${dist} m`;
    }
    const hintKey = `${run.stage}:${run.objective}`;
    const hintOpen = this.hintFor === hintKey;
    const key = JSON.stringify([run, this.trackerOpen, nav, navDeg === null ? null : Math.round(navDeg / 6), hintOpen]);
    if (key === this.lastTrackerKey) return;
    this.lastTrackerKey = key;
    const mission = o ? objectiveLabel(o, run.progress, run.goal) : '';
    const head = button(h('span', 'cmp-t-head', null,
      h('span', 'cmp-t-stage', null, `STAGE ${st.id} · ${st.title}`),
      h('span', 'cmp-t-step', null, `Objective ${Math.min(run.objective + 1, objs.length)} / ${objs.length}`)), 'cmp-t-toggle', () => { this.trackerOpen = !this.trackerOpen; this.lastTrackerKey = ''; this.update(); });
    const arrow = navDeg === null ? null : h('span', 'cmp-arrow', { 'aria-hidden': true }, '➤');
    if (arrow) arrow.style.transform = `rotate(${(navDeg! - 90).toFixed(0)}deg)`;
    const now = h('div', 'cmp-t-now', null, h('span', null, null, mission), arrow ? h('span', 'cmp-nav', null, arrow, nav) : null);
    const hintBtn = button(hintOpen ? 'Hide hint' : 'Hint', 'cmp-hint-btn', () => { this.hintFor = hintOpen ? '' : hintKey; this.lastTrackerKey = ''; this.update(); }, { title: 'How to complete this step' });
    const hintText = stepHint(run.stage, run.objective);
    const kids: (Node | null)[] = [head, now, hintText ? hintBtn : null, hintOpen && hintText ? h('p', 'cmp-hint', null, hintText) : null];
    if (this.trackerOpen) {
      const subs = h('ul', 'cmp-t-subs');
      st.subs.forEach((sub, i) => {
        const v = run.subs?.[i];
        const prog = sub.kind === 'hull' || sub.kind === 'time' ? 'at the quay' : `${v?.progress ?? 0}/${sub.n}`;
        subs.append(h('li', v?.done ? 'is-done' : '', null, h('span', 'cmp-tick', null, v?.done ? '✓' : '○'), h('span', null, null, sub.text), h('em', null, null, v?.done ? `+${sub.gold}g` : prog)));
      });
      kids.push(h('div', 'cmp-t-label', null, 'Sub-missions'), subs);
    }
    this.tracker.replaceChildren(...(kids.filter(Boolean) as Node[]));
  }

  // ───────── At sea: hails from the cast ─────────

  private tickHails(): void {
    const s = this.store;
    const now = performance.now();
    if (this.hailShown && now >= this.hailShown.until) { this.hailShown = null; setHidden(this.hailCard, true); }
    if (!this.hailShown && s.hails.length > 0) {
      const next = s.hails.shift()!;
      this.hailShown = { who: next.who, text: next.text, until: now + HAIL_SECONDS * 1000 };
      const c = CAST[next.who];
      this.hailCard.style.setProperty('--c', c.color);
      this.hailCard.replaceChildren(
        h('div', 'cmp-portrait', null, this.face(next.who, 64)),
        h('div', 'cmp-bubble', null, h('div', 'cmp-name', null, next.who === 'captain' ? (s.profile?.name ?? 'You') : c.name, h('span', 'cmp-role', null, 'radio')), h('p', null, null, next.text)));
      setHidden(this.hailCard, false);
    }
    if (s.mode !== 'sea') { this.hailShown = null; setHidden(this.hailCard, true); }
  }

  // ───────── Stage clear / failed / ending ─────────

  private renderClear(): void {
    const s = this.store;
    const res = s.stageClear?.stage;
    const failed = s.stageFailed;
    const show = s.mode === 'lobby' && (!!res || failed !== null);
    setHidden(this.clear, !show);
    if (!show) { this.lastClearKey = ''; return; }
    const key = JSON.stringify([res, failed, s.profile?.campaign]);
    if (key === this.lastClearKey) return;
    this.lastClearKey = key;
    this.clear.replaceChildren(res ? this.clearCard(res) : this.failCard(failed!));
  }

  private failCard(stage: number): HTMLElement {
    const st = stageById(stage);
    return h('div', 'cmp-card', null,
      h('div', 'cmp-kicker', null, 'STAGE NOT CLEARED'),
      h('h2', null, null, st?.title ?? `Stage ${stage}`),
      h('p', 'cmp-note', null, 'Your ship went down before the stage was done. What you banked is safe; what you carried is gone. The sea will wait.'),
      h('div', 'cmp-launch', null,
        button('Back to the lobby', 'ui-btn is-sm', () => this.store.dismissStageFailed()),
        button('Read the briefing again', 'ui-btn is-primary', () => { this.store.dismissStageFailed(); this.selected = stage; this.setOpen(true); })));
  }

  private clearCard(r: StageResult): HTMLElement {
    const st = stageById(r.stage);
    const card = h('div', 'cmp-card');
    if (!st) return card;
    if (!r.cleared) {
      card.append(h('div', 'cmp-kicker', null, 'STAGE NOT CLEARED'), h('h2', null, null, st.title),
        h('p', 'cmp-note', null, r.note ?? 'Some objectives were still open when you came home. Your cargo is banked, but the stage is not cleared.'),
        button('Continue', 'ui-btn is-primary', () => this.store.dismissStageClear()));
      return card;
    }
    card.append(h('div', 'cmp-kicker', null, r.firstClear ? 'STAGE CLEARED' : 'STAGE REPLAYED'), h('h2', null, null, st.title), this.strip(st.outro));
    const rows = h('ul', 'cmp-rewards');
    rows.append(h('li', null, null, h('span', null, null, 'Stage reward'), h('b', null, null, `+${r.goldBonus}g`)));
    if (r.materialsBonus) rows.append(h('li', null, null, h('span', null, null, 'Materials'), h('b', null, null, `+${r.materialsBonus}`)));
    st.subs.forEach(sub => {
      const v = r.subs?.find(x => x.id === sub.id);
      const text = v?.done ? (v.gold > 0 ? `+${v.gold}g` : 'already paid') : 'missed';
      rows.append(h('li', v?.done ? 'is-done' : 'is-missed', null, h('span', null, null, `${v?.done ? '✓' : '○'} ${sub.text}`), h('b', null, null, text)));
    });
    if (r.unlockedShip) rows.append(h('li', 'is-big', null, h('span', null, null, 'New ship'), h('b', null, null, SHIP_CLASSES[r.unlockedShip].displayName)));
    if (r.title) rows.append(h('li', 'is-big', null, h('span', null, null, 'Title earned'), h('b', null, null, r.title)));
    card.append(rows);
    // Final stage: the ending choice.
    const camp = this.store.profile?.campaign;
    if (r.stage === STAGE_COUNT && r.firstClear && !camp?.ending) {
      card.append(h('h3', null, null, 'What becomes of the Crown?'),
        h('div', 'cmp-ending', null, ...(['keep', 'sink'] as CampaignEnding[]).map(c =>
          button(h('span', null, null, h('b', null, null, ENDINGS[c].label), h('small', null, null, ENDINGS[c].text)), 'cmp-end-card', () => this.net.send({ t: 'campaign_ending', choice: c })))));
    } else {
      if (camp?.ending && r.stage === STAGE_COUNT) card.append(h('p', 'cmp-end-text', null, ENDINGS[camp.ending].text));
      const next = Math.min(STAGE_COUNT, r.stage + 1);
      card.append(h('div', 'cmp-launch', null,
        button('Continue', 'ui-btn is-sm', () => this.store.dismissStageClear()),
        r.cleared && r.stage < STAGE_COUNT ? button(`Next: ${stageById(next)?.title ?? ''}`, 'ui-btn is-primary', () => { this.store.dismissStageClear(); this.selected = next; this.setOpen(true); }) : null));
    }
    return card;
  }
}

