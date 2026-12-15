import { describe, expect, it } from 'vitest';
import { REFERENCE_CAST, referenceFor, referenceSpec, type ReferenceId } from './reference-cast';
import {
  ARCHETYPE_IDS, ARCHETYPE_SLOTS, archetypeFor, archetypeForVillager, slotFor, variantReferenceId, variantSpec, type ArchetypeId,
} from './archetypes';
import { OUTFIT_ARCHETYPES, hasOutfits, isCaptainCombo, outfitSignature, silhouetteKey } from './npc-outfits';
import { buildReferenceBody, sculptReferenceBody } from './reference-body';
import { buildFarBody } from './lod';
import { PROP_IDS, propGeometry } from './props';
import { heldFor, archetypeForQuestNpc, archetypeDef, movementFor } from './archetypes';
import { MOVE_LIMITS, MOVE_STYLES } from './movement-profile';
import { createCharacter } from './index';
import { acquireBody, releaseBody } from './body';

const FACTION: ArchetypeId[] = ['boarder', 'gunner', 'marauder', 'saboteur'];
const TOTAL = { low: 5250, medium: 18700, high: 32500 } as const;
const REGION: Record<string, { low: number; medium: number; high: number }> = {
  body: { low: 3050, medium: 9600, high: 16000 }, head: { low: 1050, medium: 3300, high: 6000 }, hands: { low: 380, medium: 2150, high: 4000 },
  hair: { low: 1200, medium: 5200, high: 8800 }, headwear: { low: 320, medium: 1450, high: 2200 },
};

describe('NPC wardrobe', () => {
  it('keeps the total number of distinct variants (cached bodies) bounded', () => {
    // 140 before the tavern keeper and the priest were added (23 archetypes x 6 slots = 138); 25 x 6 = 150 now. Each variant is a
    // lazily built, ref-counted body shared by every NPC wearing it, so the ceiling stays a modest, explicit number.
    expect(ARCHETYPE_IDS.length * ARCHETYPE_SLOTS).toBeLessThanOrEqual(156);
    expect(ARCHETYPE_SLOTS).toBeGreaterThanOrEqual(6);
  });

  it('dresses every archetype except the four faction crews', () => {
    for (const a of ARCHETYPE_IDS) expect(hasOutfits(a), a).toBe(!FACTION.includes(a));
    expect(OUTFIT_ARCHETYPES).toHaveLength(ARCHETYPE_IDS.length - FACTION.length);
  });

  it('gives each archetype at least 6 distinct outfits (6 slots, no two the same)', () => {
    for (const a of ARCHETYPE_IDS) {
      const sigs = new Set<string>(), looks = new Set<string>();
      for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
        const v = variantSpec(a, s);
        if (v.outfit) sigs.add(outfitSignature(v.outfit));
        looks.add([v.build, v.skin, v.hair, v.female, v.outfit ? outfitSignature(v.outfit) : v.coat].join('|'));
      }
      expect(looks.size, `${a} looks`).toBeGreaterThanOrEqual(6);
      if (hasOutfits(a)) expect(sigs.size, `${a} outfits`).toBeGreaterThanOrEqual(6);
    }
  });

  it('is exclusive: only the player captain wears frock coat + tricorn + baldric', () => {
    for (const a of ARCHETYPE_IDS) for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
      const o = variantSpec(a, s).outfit;
      if (o) { expect(isCaptainCombo(o), `${a}:${s}`).toBe(false); expect(o.coat, `${a}:${s}`).not.toBe('frock'); expect(o.baldric).toBe(false); expect(o.hat).not.toBe('tricorn'); }
    }
    // Archetype captains specifically: cut coats and bicornes / felt hats, never the video captain's combination.
    for (let s = 0; s < ARCHETYPE_SLOTS; s++) { const o = variantSpec('captain', s).outfit!; expect(['justaucorps', 'waistcoat', 'jacket']).toContain(o.coat); }
    expect(isCaptainCombo({ ...variantSpec('captain', 0).outfit!, coat: 'frock', hat: 'tricorn', baldric: true })).toBe(true);
    expect(referenceSpec('player-captain').outfit).toBeUndefined();
  });

  it('spreads 40 villagers over at least 10 distinct silhouettes', () => {
    const sil = new Set<string>(), arch = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const id = `villager-${i}`, a = archetypeForVillager('villager', id), o = variantSpec(a, slotFor(a, id)).outfit!;
      arch.add(a); sil.add(silhouetteKey(o));
    }
    expect(sil.size).toBeGreaterThanOrEqual(10);
    expect(arch.size).toBeGreaterThanOrEqual(4);
  });

  it('keeps faction crew colours and old referenceFor outputs untouched', () => {
    for (const a of FACTION) for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
      const v = variantSpec(a, s), b = referenceSpec(v.base);
      expect(v.outfit).toBeUndefined();
      expect(v.coat).toBe(b.coat); expect(v.accent).toBe(b.accent);
    }
    expect(referenceFor('crew', 'tide_reavers', 0)).toBe('tide-reaver-boarder');
    expect(referenceFor('crew', 'ember_fleet', 3)).toBe('ember-fleet-gunner');
    expect(referenceFor('crew', 'saltborn', 3)).toBe('saltborn-marauder');
    expect(referenceFor('crew', 'stormcallers', 3)).toBe('stormcaller-saboteur');
    expect(referenceFor('npc_sailor', 'npc', 1)).toBe('fisher-deckhand');
    expect(referenceFor('npc_sailor', 'npc', 2)).toBe('shipwright-repair-master');
    expect(referenceFor('merchant', 'merchant', 0)).toBe('merchant-captain');
    expect(referenceFor('smuggler', 'npc', 0)).toBe('smuggler-runner');
    expect(referenceFor('captain', 'npc', 0, true)).toBe('player-captain');
    expect(REFERENCE_CAST).toHaveLength(10);
  });

  it('is deterministic per id', () => {
    for (const a of ARCHETYPE_IDS) for (let s = 0; s < ARCHETYPE_SLOTS; s++) expect(variantSpec(a, s)).toEqual(variantSpec(a, s));
    expect(archetypeFor('npc_sailor', 'npc', 'x1')).toBe(archetypeFor('npc_sailor', 'npc', 'x1'));
    expect(variantReferenceId('healer', 2)).toBe(variantReferenceId('healer', 2));
  });

  it('never weights an NPC to the captain-only secondary bones', () => {
    for (const a of OUTFIT_ARCHETYPES) {
      const g = buildReferenceBody(variantReferenceId(a as ArchetypeId, 1), 'low'), idx = g.getAttribute('skinIndex');
      for (let i = 0; i < idx.count; i++) for (let k = 0; k < 4; k++) expect(idx.getComponent(i, k)).toBeLessThan(19);
      g.dispose();
    }
  }, 120000);

  it.each(['low', 'medium', 'high'] as const)('every archetype variant builds at %s with finite attributes under the triangle budget', (q) => {
    const over: string[] = [];
    for (const a of ARCHETYPE_IDS) for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
      const id = variantReferenceId(a, s) as ReferenceId, sc = sculptReferenceBody(id, q);
      let total = 0;
      for (const [region, tris] of sc.regionTris) { total += tris; const lim = REGION[region]?.[q]; if (lim === undefined || tris > lim) over.push(`${id} ${region}: ${tris} > ${lim}`); }
      if (total > TOTAL[q]) over.push(`${id} total: ${total} > ${TOTAL[q]}`);
      for (const p of sc.parts) { for (const v of p.getAttribute('position').array) if (!Number.isFinite(v)) { over.push(`${id} non-finite`); break; } p.dispose(); }
    }
    expect(over).toEqual([]);
  }, 600000);

  it('far LOD bodies build for every variant, in the outfit colours', () => {
    for (const a of ARCHETYPE_IDS) for (let s = 0; s < ARCHETYPE_SLOTS; s += 2) {
      const id = variantReferenceId(a, s) as ReferenceId, g = buildFarBody(id);
      expect(g.getAttribute('position').count / 3, id).toBeGreaterThan(150);
      expect(g.getAttribute('position').count / 3, id).toBeLessThan(1600);
      expect(Array.from(g.getAttribute('position').array).every(Number.isFinite)).toBe(true);
      g.dispose();
    }
  });

  it('shares one cached body per variant and releases it on dispose', () => {
    const mk = () => createCharacter({ look: 0, role: 'npc_sailor', owner: 'npc', quality: 'low', archetype: 'fisher', npcId: 'wardrobe-1' });
    const a = mk(), b = mk();
    expect(a.root.name).toBe(b.root.name);
    a.setPose('idle'); a.update(.1, 1); a.setPose('walk'); a.update(.1, 2);
    a.dispose(); b.dispose();
    const { key } = acquireBody(0, 'npc_sailor', 'npc', 'low', a.root.name as ReferenceId);
    releaseBody(key);
    expect(buildReferenceBody(a.root.name as ReferenceId, 'low').getAttribute('position').count).toBeGreaterThan(0);
  });
});

describe('tavern keepers and priests', () => {
  const NEW = ['tavern_keeper', 'priest'] as const;

  it('are outfit archetypes with 6 distinct outfits, looks and silhouettes each', () => {
    for (const a of NEW) {
      expect(hasOutfits(a), a).toBe(true);
      const sigs = new Set<string>(), sil = new Set<string>();
      for (let s = 0; s < ARCHETYPE_SLOTS; s++) { const o = variantSpec(a, s).outfit!; sigs.add(outfitSignature(o)); sil.add(silhouetteKey(o)); }
      expect(sigs.size, `${a} outfits`).toBe(6);
      expect(sil.size, `${a} silhouettes`).toBeGreaterThanOrEqual(5);
    }
  });

  it('never wear the captain combination and keep builds and bones in range', () => {
    for (const a of NEW) for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
      const v = variantSpec(a, s), o = v.outfit!;
      expect(isCaptainCombo(o)).toBe(false); expect(o.coat).not.toBe('frock'); expect(o.hat).not.toBe('tricorn'); expect(o.baldric).toBe(false);
      expect(v.build).toBeGreaterThanOrEqual(0); expect(v.build).toBeLessThan(8);
    }
  });

  it('dress the part: apron and bar towel for the keeper, a dark robe with a symbol and no weapon for the priest', () => {
    for (let s = 0; s < ARCHETYPE_SLOTS; s++) {
      const k = variantSpec('tavern_keeper', s).outfit!;
      expect(k.extras).toContain('towel'); expect(k.apron).not.toBe('none'); expect(k.sword).toBe(false);
      const p = variantSpec('priest', s).outfit!;
      expect(p.top).toBe('robe'); expect(p.extras).toContain('symbol'); expect(p.belt).not.toBeNull(); expect(p.sword).toBe(false);
      // Tavern keepers are stout (heavy / broad / stocky builds); priests plain.
      expect([1, 2, 4, 5]).toContain(variantSpec('tavern_keeper', s).build);
    }
    expect(archetypeDef('tavern_keeper').props).toContain('tankard');
  });

  it('are assigned to tavern and hall staff, quest NPCs and the plain villager pool', () => {
    let k = 0, p = 0;
    for (let i = 0; i < 40; i++) { if (archetypeForVillager('villager', `t${i}`, 'tavern') === 'tavern_keeper') k++; if (archetypeForVillager('villager', `h${i}`, 'hall') === 'priest') p++; }
    expect(k).toBeGreaterThan(20); expect(p).toBeGreaterThan(20);
    const pool = new Set(Array.from({ length: 200 }, (_, i) => archetypeForVillager('villager', `v${i}`)));
    expect(pool.has('tavern_keeper')).toBe(true); expect(pool.has('priest')).toBe(true);
    expect(archetypeForQuestNpc({ id: 'x', title: 'Tavern Keeper' })).toBe('tavern_keeper');
    expect(archetypeForQuestNpc({ id: 'x', title: 'Innkeeper' })).toBe('tavern_keeper');
    expect(archetypeForQuestNpc({ id: 'x', title: 'Priest of the Drowned Chapel' })).toBe('priest');
    expect(archetypeForQuestNpc({ id: 'x', title: 'Village Healer' })).toBe('healer');
    // Existing mappings are unchanged.
    expect(archetypeForQuestNpc({ id: 'npc_castaway_cove', title: 'Castaway' })).toBe('castaway');
    expect(archetypeForQuestNpc({ id: 'x', title: 'Saltfolk Elder' })).toBe('elder');
    expect(archetypeForVillager('elder', 'e1') === 'elder' || archetypeForVillager('elder', 'e1') === 'healer').toBe(true);
    expect(archetypeDef('informant').name).toBe('Tavern Keeper');
  });

  it('move differently: a brisk keeper who wipes a mug, a slow priest with still hands', () => {
    const keeper = movementFor(variantReferenceId('tavern_keeper', 0)), priest = movementFor(variantReferenceId('priest', 0)), base = MOVE_STYLES.default;
    expect(keeper.idle).toBe('wipe'); expect(keeper.cadence).toBeGreaterThan(base.cadence);
    expect(priest.cadence).toBeLessThan(base.cadence); expect(priest.stride).toBeLessThan(base.stride); expect(priest.armSwing).toBeLessThan(0.6);
    for (const p of [keeper, priest]) for (const [key, [lo, hi]] of Object.entries(MOVE_LIMITS)) { const v = p[key as keyof typeof p] as number; expect(v).toBeGreaterThanOrEqual(lo); expect(v).toBeLessThanOrEqual(hi); }
  });

  it('far LOD builds and variants share one cached body each; dispose releases it', () => {
    for (const a of NEW) {
      const g = buildFarBody(variantReferenceId(a, 3));
      expect(g.getAttribute('position').count / 3).toBeGreaterThan(150);
      g.dispose();
      const mk = () => createCharacter({ look: 0, role: 'npc_sailor', owner: 'npc', quality: 'low', archetype: a, npcId: `${a}-1` });
      const c1 = mk(), c2 = mk();
      expect(c1.root.name).toBe(c2.root.name);
      c1.setPose('idle'); c1.update(0.1, 1); c1.setPose('walk'); c1.update(0.1, 2); c1.update(0.1, 3);
      c1.dispose(); c2.dispose();
      const { key } = acquireBody(0, 'npc_sailor', 'npc', 'low', c1.root.name as ReferenceId);
      releaseBody(key);
    }
  });
});

describe('held accessories (cane, staff, mug, clasped hands)', () => {
  it('adds cane and staff props with real meshes, keeps every existing prop id', () => {
    for (const id of ['hammer', 'bucket', 'rod', 'rammer', 'ball', 'ledger', 'cutlass', 'dagger', 'harpoon', 'tankard', 'line', 'rope', 'pistol', 'rapier'] as const) expect(PROP_IDS).toContain(id);
    expect(PROP_IDS).toContain('cane'); expect(PROP_IDS).toContain('staff');
    for (const id of ['cane', 'staff'] as const) for (const q of ['low', 'high'] as const) {
      const g = propGeometry(id, q), p = g.getAttribute('position');
      expect(p.count / 3, `${id} ${q}`).toBeGreaterThan(40);
      expect(Array.from(p.array).every(Number.isFinite)).toBe(true);
      g.computeBoundingBox();
      const b = g.boundingBox!;
      // Shaft along Z; the cane's crook rises toward +Y and its ferrule reaches about 0.8 m below the grip.
      expect(b.max.z - b.min.z).toBeGreaterThan(id === 'cane' ? 0.9 : 1.4);
      expect(b.max.y).toBeGreaterThan(id === 'cane' ? 0.08 : 0.02);
    }
  });

  it('gives elders a cane, hermits a staff, keepers a mug, priests clasped hands; nothing else holds anything', () => {
    for (let s = 0; s < ARCHETYPE_SLOTS; s++) { expect(heldFor('elder', s)).toBe('cane'); expect(heldFor('hermit', s)).toBe('staff'); expect(heldFor('tavern_keeper', s)).toBe('mug'); expect(heldFor('priest', s)).toBe('clasp'); }
    expect([0, 1, 2, 3, 4, 5].map(s => heldFor('healer', s))).toContain('cane');
    expect([0, 1, 2, 3, 4, 5].map(s => heldFor('castaway', s))).toContain('staff');
    for (const a of ['captain', 'guard', 'fisher', 'merchant', 'villager_man', 'child']) expect(heldFor(a as ArchetypeId, 0), a).toBeNull();
  });

  it('a cane is not a weapon: it appears in the elder idle and walk, and never when playing a combat clip or unarmedIdle', () => {
    const el = createCharacter({ look: 0, role: 'npc_sailor', owner: 'npc', quality: 'low', archetype: 'elder', npcId: 'cane-1' });
    const props = () => [...(el as unknown as { props: Map<string, { visible: boolean }> }).props.entries()].filter(([, m]) => m.visible).map(([k]) => k);
    el.setPose('idle'); for (let i = 0; i < 4; i++) el.update(0.1, i * 0.1);
    expect(props()).toEqual(['R:cane']);
    el.setPose('walk'); for (let i = 0; i < 6; i++) el.update(0.1, 1 + i * 0.1);
    expect(props()).toEqual(['R:cane']);
    el.play('attack', 0.6); for (let i = 0; i < 3; i++) el.update(0.1, 2 + i * 0.1);
    expect(props()).not.toContain('R:cane');
    el.dispose();
    // The own / player figure never holds one (even with an elder reference id), and the weapon rule is untouched.
    const me = createCharacter({ look: 0, role: 'crew', owner: 'tide_reavers', quality: 'low', unarmedIdle: true, own: true }, true);
    me.setPose('idle'); me.update(0.1, 0);
    expect((me as unknown as { held: unknown }).held).toBeNull();
    me.dispose();
  });
});
