import { describe, expect, it } from 'vitest';
import { InteractRegistry, VOYAGE_NPC, emptyLandProgress, voyageNpcPosition, saltbornLayout, allCaveContainers, type QuestC2S } from '@ahoy/shared';
import { QuestWorld } from './quest-world';

const L = saltbornLayout();
describe('QuestWorld interactables', () => {
  it('registers npcs, containers, gatherables and structures; one winner by priority', () => {
    const sent: QuestC2S[] = [];
    const w = new QuestWorld(m => sent.push(m));
    const reg = new InteractRegistry();
    w.register(reg);
    expect(reg.size).toBe(6 + 4 /* the Gullet, Old Marrow, Quartermaster Vess, Wright Tolliver (voyage loop) */ + 3 /* the castaways */ + L.containers.length + allCaveContainers().length /* island caves */ + L.gatherables.length + L.structures.length);
    const g = voyageNpcPosition(VOYAGE_NPC.guide);
    expect(reg.interact({ x: g.x, z: g.z })?.id).toBe(VOYAGE_NPC.guide);
    expect(sent.pop()).toEqual({ t: 'npc_talk', npc: VOYAGE_NPC.guide });
    const c = L.containers.find(x => x.id === 'cont_wreck_barrel')!;
    const hit = reg.interact({ x: c.x, z: c.z });
    expect(hit?.id).toBe('cont_wreck_barrel');
    expect(sent).toEqual([{ t: 'search_container', id: 'cont_wreck_barrel' }]);
  });
  it('searched containers and hidden caches do not offer a prompt', () => {
    const w = new QuestWorld(() => {});
    const reg = new InteractRegistry();
    w.register(reg);
    const hidden = L.containers.find(c => c.hiddenUntil)!;
    expect(reg.resolve({ x: hidden.x, z: hidden.z })?.id).not.toBe(hidden.id);
    w.onMessage({ t: 'land_world', flags: [hidden.hiddenUntil!], cleared: [] });          // someone else's progress: still hidden
    expect(reg.resolve({ x: hidden.x, z: hidden.z })?.id).not.toBe(hidden.id);
    w.onMessage({ t: 'quest_state', progress: { ...emptyLandProgress(), flags: [hidden.hiddenUntil!] }, effects: [] });
    expect(reg.resolve({ x: hidden.x, z: hidden.z })?.id).toBe(hidden.id);
    w.onMessage({ t: 'quest_state', progress: { ...emptyLandProgress(), claimedRewards: [`container:${hidden.id}`] }, effects: [] });
    expect(reg.resolve({ x: hidden.x, z: hidden.z })?.id).not.toBe(hidden.id);
  });
  it('repaired dock removes its repair prompt and reports the world change', () => {
    const w = new QuestWorld(() => {});
    const reg = new InteractRegistry();
    w.register(reg);
    const s = L.structures[0]!;
    expect(reg.resolve({ x: s.x, z: s.z })?.id).toBe(s.id);
    w.onMessage({ t: 'land_world', flags: [s.flag], cleared: [] });
    expect(w.worldChanged(s.flag)).toBe(true);                           // repaired model visible to everyone
    expect(reg.resolve({ x: s.x, z: s.z })?.id).toBe(s.id);              // but this player still has their own repair credit to earn
    w.onMessage({ t: 'quest_state', progress: { ...emptyLandProgress(), flags: [s.flag] }, effects: [] });
    expect(reg.resolve({ x: s.x, z: s.z })?.id).not.toBe(s.id);
  });
  it('dispose unregisters everything', () => {
    const w = new QuestWorld(() => {});
    const reg = new InteractRegistry();
    const off = w.register(reg); off();
    expect(reg.size).toBe(0);
  });
});
