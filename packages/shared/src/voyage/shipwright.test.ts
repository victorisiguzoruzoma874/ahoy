import { describe, expect, it } from 'vitest';
import { ATMOSPHERE_EPOCH_MS, DAY_LENGTH_MS } from '../atmosphere.js';
import { groundY } from '../islands.js';
import { ITEM_BY_ID } from '../islands-mod/items.js';
import { emptyLandProgress, type LandProgress } from '../mod/contract.js';
import { beginTalk, choose, showNode } from '../quests/dialogue.js';
import { grantItem, indexQuests, questStatus } from '../quests/engine.js';
import { VOYAGE } from './config.js';
import { naturalDay, readyDay, restDays, timerDue, voyageDay, withReadyDay, withRest } from './clock.js';
import { VOYAGE_DIALOGUES } from './dialogue.js';
import { VOYAGE_HULL_READY_FLAG, VOYAGE_ITEM, VOYAGE_NPC, VOYAGE_QUEST } from './ids.js';
import { TOLLIVER, voyageNpcPosition, saltbornInteractables, NPC_CLEARANCE } from './npcs.js';
import { VOYAGE_QUESTS } from './quests.js';
import { restPointById, restPoints } from './rest.js';
import { saltbornStandable } from '../saltborn/zones.js';

const T0 = ATMOSPHERE_EPOCH_MS + 100 * DAY_LENGTH_MS + 5000;

describe('voyage clock', () => {
  it('the shared day number rolls over every DAY_LENGTH_MS', () => {
    expect(naturalDay(T0)).toBe(100);
    expect(naturalDay(T0 + DAY_LENGTH_MS)).toBe(101);
  });
  it('resting adds days to the player\'s own clock, without touching anyone else\'s', () => {
    let f: string[] = ['met:x'];
    expect(voyageDay(f, T0)).toBe(100);
    f = withRest(f, 1);
    expect(restDays(f)).toBe(1);
    expect(voyageDay(f, T0)).toBe(101);
    f = withRest(f, 2);
    expect(voyageDay(f, T0)).toBe(103);
    expect(f.filter(x => x.startsWith('rest:'))).toHaveLength(1);
    expect(f).toContain('met:x');
    expect(voyageDay(['met:x'], T0)).toBe(100);                         // another player is unchanged
  });
  it('a timer is due once the voyage day reaches it, and not before', () => {
    let f = withReadyDay([], voyageDay([], T0) + 1);
    expect(readyDay(f)).toBe(101);
    expect(timerDue(f, T0)).toBe(false);
    expect(timerDue(f, T0 + DAY_LENGTH_MS)).toBe(true);                 // real time passing
    expect(timerDue(withRest(f, 1), T0)).toBe(true);                    // resting
    f = withReadyDay(f, undefined);
    expect(readyDay(f)).toBeUndefined();
    expect(timerDue(f, T0 + 9 * DAY_LENGTH_MS)).toBe(false);
  });
  it('ignores junk flags', () => {
    expect(restDays(['rest:abc', 'rest:-4'])).toBe(0);
    expect(readyDay(['readyday:1.5'])).toBeUndefined();
  });
});

describe('shipwright quest', () => {
  const defs = indexQuests(VOYAGE_QUESTS), dlg = VOYAGE_DIALOGUES.find(d => d.id === 'dlg_tolliver')!;
  const S = VOYAGE.shipwright;
  const talk = (p: LandProgress, pick?: string) => {
    p = beginTalk(defs, p, TOLLIVER).state;
    const n = showNode(defs, p, dlg, 'hub')!;
    const c = pick ? n.choices.find(x => x.choice.text.includes(pick)) : n.choices[0];
    return { p: c ? choose(defs, p, dlg, 'hub', c.index).state : p, said: n.text, choices: n.choices.map(x => x.choice.text) };
  };
  it('is registered and valid: needs the configured supplies and promises "by tomorrow"', () => {
    const q = defs.get(VOYAGE_QUEST.hull)!;
    expect(q.objectives[0]).toMatchObject({ kind: 'deliver', target: S.supplyItem, count: S.supplyQty });
    expect(q.rewards.items).toEqual([{ item: VOYAGE_ITEM.plating, qty: 1 }]);
    expect(ITEM_BY_ID.has(S.supplyItem)).toBe(true);
    expect(ITEM_BY_ID.has(VOYAGE_ITEM.plating)).toBe(true);
    expect(dlg.nodes[0]!.variants.map(v => v.text).join(' ')).toMatch(/by tomorrow/);
  });
  it('full flow: offer -> supplies -> "ready by tomorrow" -> nothing until the work is done -> plating, once', () => {
    let p = emptyLandProgress();
    expect(questStatus(defs, p, VOYAGE_QUEST.hull)).toBe('available');
    let r = talk(p, 'fetch'); p = r.p;
    expect(r.said).toMatch(/by tomorrow/);
    expect(p.quests[VOYAGE_QUEST.hull]).toBe('active');
    expect(talk(p).said).toMatch(/Six lengths/);                          // no supplies yet: says what is needed
    p = grantItem(defs, p, S.supplyItem, S.supplyQty).state;
    r = talk(p, 'Hand over'); p = r.p;
    expect(p.items[S.supplyItem] ?? 0).toBe(0);                        // supplies consumed
    r = talk(p);
    expect(r.said).toMatch(/ready by tomorrow/i);
    expect(r.choices).toEqual([]);                                         // can not collect early
    p = { ...p, flags: [...p.flags, VOYAGE_HULL_READY_FLAG] };             // the server sets this when the day arrives
    r = talk(p, 'Fit it'); p = r.p;
    expect(p.quests[VOYAGE_QUEST.hull]).toBe('claimed');
    expect(p.items[VOYAGE_ITEM.plating]).toBe(1);
    expect(talk(p).said).toMatch(/Good plating/);
    expect(talk(p).choices).toEqual([]);
  });
});

describe('tavern rest points and the Wright\'s post', () => {
  it('every tavern door is dry, unique and found by id', () => {
    const pts = restPoints();
    expect(pts.length).toBeGreaterThanOrEqual(2);   // only the two villages have a tavern
    expect(new Set(pts.map(p => p.id)).size).toBe(pts.length);
    for (const p of pts) { expect(groundY(p.x, p.z), p.id).toBeGreaterThan(0.3); expect(restPointById(p.id)).toBe(p); }
    expect(restPointById('nope')).toBeUndefined();
  });
  it('Wright Tolliver stands on dry ground, clear of every other prompt (including the Saltwick tavern door)', () => {
    const w = voyageNpcPosition(VOYAGE_NPC.wright);
    expect(saltbornStandable(w.x, w.z)).toBe(true);
    for (const o of saltbornInteractables()) expect(Math.hypot(o.x - w.x, o.z - w.z)).toBeGreaterThanOrEqual(NPC_CLEARANCE);
    const rest = restPoints().find(r => r.islandId === 'saltborn_cay')!;
    for (const id of Object.values(VOYAGE_NPC)) { const p = voyageNpcPosition(id); expect(Math.hypot(p.x - rest.x, p.z - rest.z), id).toBeGreaterThanOrEqual(3); }
  });
});
