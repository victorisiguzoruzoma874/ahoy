import { describe, expect, it } from 'vitest';
import { ENEMIES, PRIMATE_TUNING as P, validateEnemy, validateEnemyTable } from './combat/enemies.js';
import { ENEMY_ARCHETYPES } from './mod/contract.js';
import { ENEMY_DAMAGE_SCALE, makeRng, scaleEnemyDamage, stepEnemy, newEnemyAi, newDefender } from './combat/rules.js';
import { LOOT_BY_ID } from './islands-mod/items.js';
import { groundY, islandById, landAt } from './islands.js';
import { pierOf } from './docking.js';
import { cavesOf } from './caves.js';
import { pushOutOfStructures } from './settlements.js';
import { PIT_ARENA_R, PIT_RING_R, saltwickPit } from './saltwick-pit.js';
import { primateSpawnPlan, PRIMATE_ISLAND_IDS } from './primate-spawns.js';

describe('primate archetypes', () => {
  it('are registered and valid', () => {
    for (const id of ['chimp', 'gorilla', 'silverback']) { expect(ENEMY_ARCHETYPES).toContain(id); expect(validateEnemy(ENEMIES[id]!)).toEqual([]); }
    expect(validateEnemyTable()).toEqual([]);
  });
  it('chimp: small, quick, a readable grab and a leaping tackle', () => {
    const c = ENEMIES.chimp!;
    expect(c).toMatchObject({ hp: 16, armor: 0, poise: 2, moveSpeed: 1.5, chaseSpeed: 4.6, callRadius: 10, wander: 6 });
    expect(c.perception).toMatchObject({ sightRange: 8, hearRange: 6, reactSec: 0.7, loseSec: 3.5 });
    expect(c.kit.animal).toBe('chimp'); expect(c.kit.variant).toBeUndefined();
    expect(c.attacks.map(a => a.id)).toEqual(['grab', 'leap']);
    const leap = c.attacks[1]!;
    expect(leap).toMatchObject({ kind: 'pounce', parryable: false, minDist: 2.8 }); expect(leap.minDist).toBeGreaterThan(c.attacks[0]!.maxDist);
    expect(c.attacks[0]).toMatchObject({ id: 'grab', kind: 'melee', windupSec: 0.7, activeSec: 0.25, recoverSec: 1.1, reach: 1.7, halfArc: 0.8, damage: 2, staggerPower: 2, knockback: 0.6, parryable: true });
  });
  it('gorilla: bigger, with a grab, a rarer close-range ground pound and a long barrel charge', () => {
    const g = ENEMIES.gorilla!;
    expect(g).toMatchObject({ hp: 200, armor: 0.2, poise: 12, moveSpeed: 1.3, chaseSpeed: 3.8, callRadius: 12 });
    expect(g.perception).toMatchObject({ sightRange: 9, hearRange: 7, reactSec: 0.9, loseSec: 4 });
    expect(g.kit.animal).toBe('gorilla'); expect(g.kit.scale).toBeGreaterThan(ENEMIES.chimp!.kit.scale);
    const grab = g.attacks.find(a => a.id === 'grab')!, pound = g.attacks.find(a => a.id === 'pound')!;
    expect(grab).toMatchObject({ windupSec: 0.9, reach: 2, halfArc: 0.9, damage: 5, knockback: 1.2 });
    expect(pound).toMatchObject({ windupSec: 1.1, activeSec: 0.25, recoverSec: 1.4, reach: 2.2, halfArc: 1, damage: 6, staggerPower: 5, knockback: 1.8, parryable: false });
    expect(pound.maxDist).toBeLessThanOrEqual(2); expect(grab.maxDist).toBe(2);
    const charge = g.attacks.find(a => a.id === 'charge')!;
    expect(charge).toMatchObject({ kind: 'charge', parryable: false, reach: 7 }); expect(charge.minDist).toBeGreaterThan(grab.maxDist); expect(charge.windupSec).toBeGreaterThanOrEqual(1);
  });
  it('silverback: a gorilla with more hp, a bit more damage and a variant for the client', () => {
    const s = ENEMIES.silverback!, g = ENEMIES.gorilla!;
    expect(s.hp).toBe(340); expect(s.hp).toBeGreaterThan(g.hp);
    expect(s.kit).toMatchObject({ animal: 'gorilla', variant: 'silverback' }); expect(s.kit.scale).toBeGreaterThan(g.kit.scale);
    expect(s.attacks.find(a => a.id === 'grab')!.damage).toBeGreaterThan(g.attacks.find(a => a.id === 'grab')!.damage);
  });
  it('they chase within 8 m and give up past 14 m, and drop loot from small enemy tables', () => {
    for (const id of ['chimp', 'gorilla', 'silverback']) { expect(ENEMIES[id]!.pursue).toEqual({ keepRange: 8, giveUpRange: 14 }); expect(LOOT_BY_ID.get(ENEMIES[id]!.lootTable)?.source).toBe('enemy'); }
    expect(ENEMIES.chimp!.lootTable).toBe('enemy.chimp'); expect(ENEMIES.gorilla!.lootTable).toBe('enemy.gorilla');
    expect(P.leash).toBe(16); expect(P.respawnSec).toBe(90);
  });
  it('the gorilla picks the pound about one time in four (and only close up)', () => {
    const g = ENEMIES.gorilla!, rng = makeRng(5);
    let pounds = 0, n = 0;
    for (let i = 0; i < 400; i++) {
      const ai = newEnemyAi({ x: 0, z: 0 }, 0); ai.state = 'approach'; ai.decisionLeft = 0;
      const ev = stepEnemy(ai, g, newDefender({ maxHp: g.hp }), 0.05, { target: { x: 0, z: 1.2 }, occluded: false, noises: [] }, rng);
      if (ev.startedAttack) { n++; if (ev.startedAttack.id === 'pound') pounds++; }
    }
    expect(n).toBe(400); expect(pounds / n).toBeGreaterThan(0.17); expect(pounds / n).toBeLessThan(0.33);
    let farPounds = 0;
    for (let i = 0; i < 200; i++) {
      const ai = newEnemyAi({ x: 0, z: 0 }, 0); ai.state = 'approach'; ai.decisionLeft = 0;
      const ev = stepEnemy(ai, g, newDefender({ maxHp: g.hp }), 0.05, { target: { x: 0, z: 1.95 }, occluded: false, noises: [] }, rng);
      if (ev.startedAttack?.id === 'pound') farPounds++;
    }
    expect(farPounds).toBe(0);
  });
});

describe('the global enemy damage scale', () => {
  it('is 0.5 and rounds sensibly with a floor of 1', () => {
    expect(ENEMY_DAMAGE_SCALE).toBe(0.5);
    expect(scaleEnemyDamage(12)).toBe(6); expect(scaleEnemyDamage(0.9)).toBe(1); expect(scaleEnemyDamage(0.45)).toBe(1); expect(scaleEnemyDamage(3.3)).toBe(1.7); expect(scaleEnemyDamage(0)).toBe(0);
    expect(scaleEnemyDamage(10, 1)).toBe(10);
  });
});

describe('primate spawn plan', () => {
  const plan = primateSpawnPlan();
  it('is deterministic, with unique ids, and kills report the archetype', () => {
    expect(primateSpawnPlan()).toEqual(plan);
    expect(new Set(plan.map(p => p.id)).size).toBe(plan.length);
    for (const p of plan) expect(p.id.split(':')[0]).toBe(p.archetype);
  });
  const roaming = plan.filter(p => p.group !== 'mound-guard'), guards = plan.filter(p => p.group === 'mound-guard');
  it('gives each island 3 chimp troops of 4 and 3 gorilla families (a silverback and 2 gorillas each)', () => {
    for (const isl of PRIMATE_ISLAND_IDS) {
      const here = roaming.filter(p => p.island === isl);
      expect(here.filter(p => p.archetype === 'chimp')).toHaveLength(P.spawns.chimpTroops * P.spawns.chimps);
      expect(here.filter(p => p.archetype === 'gorilla')).toHaveLength(P.spawns.gorillaFamilies * P.spawns.gorillas);
      expect(here.filter(p => p.archetype === 'silverback')).toHaveLength(P.spawns.gorillaFamilies * P.spawns.silverbacks);
    }
    expect(PRIMATE_ISLAND_IDS).toEqual(['saltborn_cay', 'lone_palm']);
  });
  it('stands on dry, gentle land of its own island, off structures', () => {
    for (const p of plan) {
      expect(landAt(p.x, p.z)?.id).toBe(p.island); expect(groundY(p.x, p.z)).toBeGreaterThanOrEqual(P.spawns.minGroundY);
      expect(pushOutOfStructures(p.x, p.z, 0.45).blocked).toBe(false);
    }
    for (const p of roaming) { expect(p.wander).toBe(6); expect(p.leash).toBe(16); expect(p.respawnSec).toBe(90); }
  });
  it('keeps the roaming troops clear of the pier, the caves and the boss pit', () => {
    const pit = saltwickPit();
    for (const p of roaming) {
      const pier = pierOf(islandById(p.island)!);
      if (pier) expect(Math.hypot(p.x - pier.x, p.z - pier.z)).toBeGreaterThanOrEqual(P.spawns.safeFromLanding);
      for (const c of cavesOf(p.island)) expect(Math.hypot(p.x - c.x, p.z - c.z)).toBeGreaterThanOrEqual(P.spawns.safeFromCaves);
      if (p.island === 'saltborn_cay') expect(Math.hypot(p.x - pit.mound.x, p.z - pit.mound.z)).toBeGreaterThanOrEqual(PIT_ARENA_R + P.spawns.safeFromPit);
    }
  });
  it('keeps the groups of an island apart and their members together', () => {
    for (const isl of PRIMATE_ISLAND_IDS) {
      const here = roaming.filter(p => p.island === isl), leaders = here.filter(p => p.index === 0);
      expect(leaders).toHaveLength(P.spawns.chimpTroops + P.spawns.gorillaFamilies);
      for (let i = 0; i < leaders.length; i++) for (let j = i + 1; j < leaders.length; j++) expect(Math.hypot(leaders[i]!.x - leaders[j]!.x, leaders[i]!.z - leaders[j]!.z)).toBeGreaterThanOrEqual(P.spawns.homeSeparation * 0.6 - 1e-6);
      // Members follow their leader in the plan: every animal is within 8 m of the nearest preceding leader of its group kind.
      let lead = here[0]!;
      for (const p of here) { if (p.index === 0) lead = p; expect(Math.hypot(p.x - lead.x, p.z - lead.z)).toBeLessThanOrEqual(8); }
    }
  });
});

describe("the Mound's honour guard", () => {
  const pit = saltwickPit(), plan = primateSpawnPlan(), guards = plan.filter(p => p.group === 'mound-guard');
  it('stands on Saltwick only: silverbacks outside the gate, gorillas and chimps round the outside of the stones', () => {
    expect(guards.every(g => g.island === 'saltborn_cay')).toBe(true);
    expect(guards.filter(g => g.archetype === 'silverback')).toHaveLength(P.guards.silverbacks);
    expect(guards.filter(g => g.archetype === 'gorilla')).toHaveLength(P.guards.gorillas);
    expect(guards.filter(g => g.archetype === 'chimp')).toHaveLength(P.guards.chimps);
  });
  it('is AROUND the boss space, outside the ring of stones and never inside the arena', () => {
    for (const g of guards) {
      const d = Math.hypot(g.x - pit.mound.x, g.z - pit.mound.z);
      expect(d).toBeGreaterThan(PIT_RING_R); expect(d).toBeGreaterThan(PIT_ARENA_R);
      expect(g.leash).toBe(P.guards.leash); expect(g.wander).toBe(P.guards.wander);
    }
  });
  it('keeps the silverbacks on the gate side of the arena, facing out', () => {
    const gx = Math.sin(pit.yaw), gz = Math.cos(pit.yaw);
    for (const g of guards.filter(g => g.archetype === 'silverback')) {
      expect((g.x - pit.x) * gx + (g.z - pit.z) * gz).toBeGreaterThan(8);
      expect(Math.cos(g.heading - pit.yaw)).toBeGreaterThan(0.99);
    }
  });
  it('has unique ids that never collide with the roaming troops', () => { expect(new Set(plan.map(p => p.id)).size).toBe(plan.length); });
});
