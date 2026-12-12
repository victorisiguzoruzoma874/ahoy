// Client side of Goal 3: keeps the authoritative LandProgress/world flags the server sends, and registers every NPC,
// container, gatherable and structure of Saltborn Cay with the shared interaction registry (ahoy-eb's InteractRegistry),
// so exactly one prompt ever wins. All actions go out as QuestC2S requests; the server decides.
import {
  CASTAWAY_NPCS, castawayOf, castawayPosition, SALTBORN_NPCS, SALTBORN_QUEST_DEFS, VOYAGE_NPCS, allCaveContainers, VOYAGE_QUEST_DEFS, emptyLandProgress, indexQuests, npcPosition, voyageNpcPosition, saltbornLayout,
  type InteractRegistry, type LandProgress, type QuestC2S, type QuestDefs, type QuestEffect, type QuestS2C,
} from '@ahoy/shared';

export interface QuestWorldHooks {
  /** Server pushed a dialogue node (or null = closed). */
  onDialogue?: (view: Extract<QuestS2C, { t: 'dialogue' }>['view']) => void;
  onEffects?: (effects: QuestEffect[]) => void;
  onWorldChange?: (flags: string[]) => void;
  onProgress?: (p: LandProgress) => void;
}

/** Saltborn intro chain + the voyage loop (Tavern Guide chart fragments). */
export const ALL_QUEST_DEFS: QuestDefs = new Map([...SALTBORN_QUEST_DEFS, ...VOYAGE_QUEST_DEFS]);

export class QuestWorld {
  progress: LandProgress = emptyLandProgress();
  worldFlags = new Set<string>();
  readonly defs: QuestDefs;
  private off: (() => void)[] = [];

  constructor(private readonly send: (m: QuestC2S) => void, private readonly hooks: QuestWorldHooks = {}, defs: QuestDefs = ALL_QUEST_DEFS) {
    this.defs = defs ?? indexQuests([]);
  }

  /** Server message in. */
  onMessage(m: QuestS2C): void {
    switch (m.t) {
      case 'quest_state': this.progress = m.progress; this.hooks.onEffects?.(m.effects); this.hooks.onProgress?.(m.progress); break;
      case 'land_world': this.worldFlags = new Set(m.flags); this.hooks.onWorldChange?.(m.flags); break;
      case 'dialogue': this.hooks.onDialogue?.(m.view); break;
      case 'quest_result': break;   // UI shows m.message via its own toast hook if wanted
    }
  }

  isFlag(f: string): boolean { return this.worldFlags.has(f) || this.progress.flags.includes(f); }

  /** Register all island interactables. Safe to call again (replaces by id). Returns a disposer. */
  register(reg: InteractRegistry): () => void {
    this.dispose();
    const L = saltbornLayout();
    for (const n of [...SALTBORN_NPCS, ...VOYAGE_NPCS, ...CASTAWAY_NPCS]) {
      const pos = castawayOf(n.id) ? castawayPosition(n.id) : VOYAGE_NPCS.includes(n) ? voyageNpcPosition(n.id) : npcPosition(n);
      this.off.push(reg.register({
        id: n.id, kind: n.services.includes('merchant') ? 'merchant' : 'npc', pos, range: n.range, priority: 20,
        prompt: `Talk to ${n.name}`, valid: () => true, activate: () => this.send({ t: 'npc_talk', npc: n.id }),
      }));
    }
    for (const c of L.containers) {
      const key = `container:${c.id}`;
      this.off.push(reg.register({
        id: c.id, kind: 'container', pos: c, range: 2.6, priority: 10, prompt: `Search ${c.label.toLowerCase()}`,
        valid: () => !this.progress.claimedRewards.includes(key) && (!c.hiddenUntil || this.progress.flags.includes(c.hiddenUntil)),   // per-player, same rule as the server
        activate: () => this.send({ t: 'search_container', id: c.id }),
      }));
    }
    for (const c of allCaveContainers()) {
      const key = `container:${c.id}`;
      this.off.push(reg.register({
        id: c.id, kind: 'container', pos: c, range: 2.4, priority: 10,
        prompt: c.tier === 'sword' ? 'Take the rusted blade' : c.kind === 'chest' ? 'Open treasure chest' : `Search ${c.kind === 'barrel' ? 'old barrel' : 'old crate'}`,
        valid: () => !this.progress.claimedRewards.includes(key),
        activate: () => this.send({ t: 'search_container', id: c.id }),
      }));
    }
    for (const g of L.gatherables) {
      this.off.push(reg.register({
        id: g.id, kind: 'gatherable', pos: g, range: 2.2, priority: 10, prompt: `Gather ${g.label.toLowerCase()}`,
        valid: () => true, activate: () => this.send({ t: 'gather', id: g.id }),
      }));
    }
    for (const s of L.structures) {
      this.off.push(reg.register({
        id: s.id, kind: 'custom', pos: s, range: 3.2, priority: 10, prompt: `Repair ${s.label.toLowerCase()}`,
        // Each player earns their own repair credit; the repaired model is shown to everyone via worldFlags.
        valid: () => !this.progress.flags.includes(s.flag), activate: () => this.send({ t: 'repair_structure', id: s.id }),
      }));
    }
    return () => this.dispose();
  }
  dispose(): void { for (const f of this.off) f(); this.off = []; }

  /** Report entering a zone (client detects; the server re-checks the position). Debounced by the caller. */
  enterZone(zone: string): void { this.send({ t: 'enter_zone', zone }); }
  choose(npc: string, node: string, index: number): void { this.send({ t: 'npc_choose', npc, node, index }); }
  endTalk(npc: string): void { this.send({ t: 'npc_end', npc }); }
  /** The visible world-change flags the renderer should react to (repaired stage, cleared cove...). */
  worldChanged(flag: string): boolean { return this.isFlag(flag); }
}

let currentQuestWorld: QuestWorld | null = null;
export function setQuestWorld(w: QuestWorld | null): void { currentQuestWorld = w; }
export function getQuestWorld(): QuestWorld | null { return currentQuestWorld; }
