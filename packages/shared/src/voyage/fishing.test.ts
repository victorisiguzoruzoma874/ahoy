import { describe, expect, it } from 'vitest';
import { MERCHANT_SELL_MULT } from '../balance.js';
import { ISLANDS, groundY } from '../islands.js';
import { ITEM_BY_ID } from '../islands-mod/items.js';
import { buyItem, merchantById, sellItem, sellPrice, type BuyerCtx } from '../islands-mod/merchants.js';
import { emptyLandProgress } from '../mod/contract.js';
import { parseIslandsMessage } from '../mod/wire.js';
import { beginTalk, choose, showNode } from '../quests/dialogue.js';
import { indexQuests } from '../quests/engine.js';
import { VOYAGE } from './config.js';
import { VOYAGE_DIALOGUES } from './dialogue.js';
import { castCheck, fishingSpots, rollCatch, spotById } from './fishing.js';
import { VOYAGE_BAIT, VOYAGE_MERCHANT, VOYAGE_NPC, VOYAGE_ROD } from './ids.js';
import { MARROW, NPC_CLEARANCE, VESS, VOYAGE_NPCS, saltbornInteractables, voyageNpcPosition } from './npcs.js';
import { saltbornStandable } from '../saltborn/zones.js';

const F = VOYAGE.fishing;
const ctx = (gold: number, items: Record<string, number> = {}): BuyerCtx => ({ gold, materials: 0, level: 1, reputation: 0, land: { ...emptyLandProgress(), items } });
const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

describe('fish data', () => {
  it('has 3-5 fish types with distinct sell prices, all registered as fish cargo', () => {
    expect(F.fish.length).toBeGreaterThanOrEqual(3);
    expect(F.fish.length).toBeLessThanOrEqual(5);
    expect(new Set(F.fish.map(f => f.sell)).size).toBe(F.fish.length);
    expect(new Set(F.fish.map(f => f.id)).size).toBe(F.fish.length);
    for (const f of F.fish) expect(ITEM_BY_ID.get(f.id)).toMatchObject({ cargoKind: 'fish', sell: f.sell });
  });
  it('rarer fish are worth more', () => {
    const byWeight = [...F.fish].sort((a, b) => b.weight - a.weight);
    for (let i = 1; i < byWeight.length; i++) expect(byWeight[i]!.sell).toBeGreaterThan(byWeight[i - 1]!.sell);
  });
});

describe('rollCatch', () => {
  it('maps the low end of the roll to the commonest fish and the high end to no bite', () => {
    expect(rollCatch(() => 0)).toBe(F.fish[0]!.id);
    expect(rollCatch(() => 0.9999999)).toBeNull();
  });
  it('matches the configured weights over many casts', () => {
    const rng = seeded(7), n = 40000, got = new Map<string | null, number>();
    for (let i = 0; i < n; i++) { const k = rollCatch(rng); got.set(k, (got.get(k) ?? 0) + 1); }
    const total = F.nothingWeight + F.fish.reduce((a, x) => a + x.weight, 0);
    for (const f of F.fish) expect((got.get(f.id) ?? 0) / n).toBeCloseTo(f.weight / total, 1);
    expect((got.get(null) ?? 0) / n).toBeCloseTo(F.nothingWeight / total, 1);
  });
});

describe('castCheck', () => {
  it('names the missing thing and where to get it', () => {
    expect(castCheck({})).toMatchObject({ ok: false, reason: expect.stringMatching(/rod.*Old Marrow/) });
    expect(castCheck({ [VOYAGE_ROD]: 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/bait.*Old Marrow/) });
    expect(castCheck({ [VOYAGE_ROD]: 1, [VOYAGE_BAIT]: 1 })).toEqual({ ok: true });
  });
});

describe('fishing spots', () => {
  it('has unique ids, sits on dry ground and covers several islands', () => {
    const spots = fishingSpots();
    expect(new Set(spots.map(s => s.id)).size).toBe(spots.length);
    expect(new Set(spots.map(s => s.islandId)).size).toBeGreaterThanOrEqual(2);   // the village islands (the other islands keep only a landing)
    for (const s of spots) expect(groundY(s.x, s.z), s.id).toBeGreaterThan(0.2);
    expect(spotById(spots[0]!.id)).toBe(spots[0]);
    expect(spotById('nope')).toBeUndefined();
  });
});

describe('merchants: tackle and quartermaster', () => {
  const fisher = merchantById(VOYAGE_MERCHANT.fisher)!, qm = merchantById(VOYAGE_MERCHANT.quartermaster)!;
  it('Old Marrow sells a rod once and bait by the unit at the configured prices', () => {
    const r = buyItem(fisher, VOYAGE_ROD, 1, 1, ctx(100));
    expect(r.ok && r.value.gold).toBe(100 - F.rodPrice);
    expect(buyItem(fisher, VOYAGE_ROD, 1, 1, ctx(100, { [VOYAGE_ROD]: 1 }))).toMatchObject({ ok: false, reason: 'already owned' });
    const b = buyItem(fisher, VOYAGE_BAIT, 5, F.baitStock, ctx(100));
    expect(b.ok && b.value.gold).toBe(100 - 5 * F.baitPrice);
    expect(buyItem(fisher, VOYAGE_ROD, 1, 1, ctx(F.rodPrice - 1))).toMatchObject({ ok: false, reason: 'not enough gold' });
  });
  it('the quartermaster pays the configured price for every fish and refuses anything else', () => {
    for (const f of F.fish) {
      expect(sellPrice(qm, f.id)).toBe(Math.floor(f.sell * MERCHANT_SELL_MULT));
      const r = sellItem(qm, f.id, 3, ctx(10, { [f.id]: 3 }));
      expect(r.ok && r.value.gold).toBe(10 + 3 * Math.floor(f.sell * MERCHANT_SELL_MULT));
      expect(r.ok && r.value.land.items[f.id]).toBeUndefined();
    }
    expect(sellItem(qm, F.fish[0]!.id, 1, ctx(0))).toMatchObject({ ok: false, reason: 'not enough items' });
    expect(sellItem(qm, 'scrap_iron', 1, ctx(0, { scrap_iron: 1 })).ok).toBe(false);
  });
  it('prices climb with rarity at the counter too', () => {
    const p = F.fish.map(f => sellPrice(qm, f.id));
    expect(p).toEqual([...p].sort((a, b) => a - b));
  });
});

describe('Old Marrow and Quartermaster Vess', () => {
  const defs = indexQuests([]);
  const talk = (npc: typeof MARROW, dlgId: string) => {
    const d = VOYAGE_DIALOGUES.find(x => x.id === dlgId)!;
    const p = beginTalk(defs, emptyLandProgress(), npc).state;
    const n = showNode(defs, p, d, 'hub')!;
    return choose(defs, p, d, 'hub', n.choices[0]!.index);
  };
  it('their first choice opens the shop', () => {
    expect(talk(MARROW, 'dlg_marrow').opens).toEqual(['shop']);
    expect(talk(VESS, 'dlg_vess').opens).toEqual(['shop']);
  });
  it('they stand at Net Landing on dry ground, apart from each other', () => {
    const a = voyageNpcPosition(VOYAGE_NPC.fisher), b = voyageNpcPosition(VOYAGE_NPC.quartermaster);
    expect(saltbornStandable(a.x, a.z)).toBe(true);
    expect(saltbornStandable(b.x, b.z)).toBe(true);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(1.5);
  });
});

describe('voyage NPCs never hide an existing prompt', () => {
  it('every post keeps clear of every existing Saltborn interactable and of each other', () => {
    const others = saltbornInteractables();
    const mine = VOYAGE_NPCS.map(n => ({ id: n.id, ...voyageNpcPosition(n.id) }));
    for (const m of mine) {
      for (const o of others) expect(Math.hypot(o.x - m.x, o.z - m.z), `${m.id} vs interactable`).toBeGreaterThanOrEqual(NPC_CLEARANCE);
      for (const q of mine) if (q.id !== m.id) expect(Math.hypot(q.x - m.x, q.z - m.z), `${m.id} vs ${q.id}`).toBeGreaterThanOrEqual(NPC_CLEARANCE);
      expect(saltbornStandable(m.x, m.z)).toBe(true);
    }
  });
});

describe('wire', () => {
  it('parses a cast and rejects junk', () => {
    expect(parseIslandsMessage({ t: 'isl_fish', spot: 'fishspot_x1' })).toEqual({ t: 'isl_fish', spot: 'fishspot_x1' });
    expect(parseIslandsMessage({ t: 'isl_fish' })).toBeNull();
    expect(parseIslandsMessage({ t: 'isl_fish', spot: 'a b; drop' })).toBeNull();
    expect(parseIslandsMessage({ t: 'isl_fish', spot: 'x'.repeat(200) })).toBeNull();
  });
});
