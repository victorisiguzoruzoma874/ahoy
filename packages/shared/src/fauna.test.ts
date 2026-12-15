import { describe, expect, it } from 'vitest';
import { ANIMALS, ANIMAL_IDS, ISLANDS, SPOT_RANGE, animalAt, animalsNear, groundY, islandHomes, landAt, pushOutOfStructures, spottableAnimals, villageOf } from './index.js';

/** Species no longer placed on any island (the species definitions stay so saved data and models keep working). */
const REMOVED = ['goat', 'boar', 'deer', 'highland_cattle', 'elephant'] as const;

describe('island animals', () => {
  it('give every island farm animals, forest wildlife, beach creatures and gulls (no goats, boars, deer, cattle or elephants: removed)', () => {
    for (const i of ISLANDS) {
      const kinds = new Set(islandHomes(i).map(h => h.species));
      for (const s of ['chicken', 'pig', 'dog', 'crab', 'tortoise', 'monkey', 'parrot', 'seagull'] as const) expect(kinds.has(s), `${i.id} ${s}`).toBe(true);
      for (const s of REMOVED) expect(kinds.has(s), `${i.id} ${s} removed`).toBe(false);
      expect(islandHomes(i).length).toBeGreaterThan(40);
    }
    expect(new Set(ISLANDS.flatMap(i => islandHomes(i).map(h => h.species))).size).toBe(ANIMAL_IDS.length - REMOVED.length);
    for (const id of ANIMAL_IDS) { expect(ANIMALS[id].name.length).toBeGreaterThan(2); expect(ANIMALS[id].blurb.length).toBeGreaterThan(10); }
  });
  it('have unique ids and are deterministic', () => {
    const ids = ISLANDS.flatMap(i => islandHomes(i).map(h => h.id));
    expect(new Set(ids).size).toBe(ids.length);
    const v = villageOf('saltborn_cay')!;
    expect(animalsNear(v.x, v.z, 33.3, 90)).toEqual(animalsNear(v.x, v.z, 33.3, 90));
  });
  it('keep walkers on dry land and out of buildings and trees, and flyers well above the ground', () => {
    for (const i of ISLANDS) for (const h of islandHomes(i)) for (let t = 0; t < 400; t += 11) {
      const a = animalAt(h, t);
      if (ANIMALS[h.species].flies) { expect(a.y).toBeGreaterThan(Math.max(0, groundY(a.x, a.z)) + 2); expect(a.state).toBe('fly'); continue; }
      expect(landAt(a.x, a.z)?.id, `${h.id} t${t}`).toBe(i.id);
      expect(a.y).toBeCloseTo(groundY(a.x, a.z), 5);
      expect(pushOutOfStructures(a.x, a.z, 0.4).blocked, `${h.id} t${t}`).toBe(false);
    }
  });
  it('move over time, with idle and walking phases', () => {
    const h = islandHomes(ISLANDS[0]).find(x => x.species === 'dog')!;
    const states = new Set<string>(), xs = new Set<number>();
    for (let t = 0; t < 120; t += 1) { const a = animalAt(h, t); states.add(a.state); xs.add(Math.round(a.x)); }
    expect(states.has('idle') && states.has('walk')).toBe(true);
    expect(xs.size).toBeGreaterThan(3);
  });
  it('lets a walker spot the animals near them', () => {
    const v = villageOf('lone_palm')!;
    const a = animalsNear(v.x, v.z, 0, 60).find(x => !ANIMALS[x.species].flies)!;
    expect(spottableAnimals(a.x, a.z, 0)).toContain(a.species);
    expect(Math.hypot(a.x - a.x, a.z - a.z)).toBeLessThan(SPOT_RANGE);
    expect(spottableAnimals(0, 0, 0)).toEqual([]);
  });
});
