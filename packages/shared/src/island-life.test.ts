import { describe, expect, it } from 'vitest';
import {
  ANIMALS, ANIMAL_IDS, ISLANDS, animalAt, animalMood, animalsNear, atmosphereAt, clockLabel, groundY, islandHomes, islandRoutines, islandWeather,
  hasVillage, landAt, marketRates, mooringWeatherBlock, pushOutOfStructures, villageMood, villageOf, composeAtmosphere, severityOf, type AtmosphereState,
} from './index.js';

const MS = 1_800_000_000_000;
const sky = (tod: number, w: 'clear' | 'overcast' | 'rain' | 'storm'): AtmosphereState => composeAtmosphere(tod, severityOf(w), MS);
const NOON = 0.5, MIDNIGHT = 0, DUSK = 0.81;

describe('island weather', () => {
  it('lets Sleeper\'s Isle fill with mist at the twilights in still air, and Rumour Rock wear a cloud cap', () => {
    const sleepers = ISLANDS.find(i => i.id === 'sleepers_isle')!, rock = ISLANDS.find(i => i.id === 'rumour_rock')!;
    expect(islandWeather(sleepers, sky(DUSK, 'clear')).mist).toBeGreaterThan(islandWeather(sleepers, sky(NOON, 'clear')).mist);
    expect(islandWeather(rock, sky(NOON, 'overcast')).summitCloud).toBeGreaterThan(0);
    expect(islandWeather(rock, sky(NOON, 'clear')).summitCloud).toBe(0);
  });
  it('gives sheltered bays less wind and exposed rocks more rain', () => {
    const bay = ISLANDS.find(i => i.id === 'crescent_bay')!, rock = ISLANDS.find(i => i.id === 'rumour_rock')!, cay = ISLANDS[0];
    const a = sky(NOON, 'rain');
    expect(islandWeather(bay, a).wind).toBeLessThan(islandWeather(cay, a).wind);
    expect(islandWeather(rock, a).rain).toBeGreaterThanOrEqual(islandWeather(cay, a).rain);
  });
  it('describes the weather and formats the clock', () => {
    expect(islandWeather(ISLANDS[0], sky(NOON, 'storm')).label).toMatch(/thunderstorm/);
    expect(islandWeather(ISLANDS[0], sky(NOON, 'clear')).label).toMatch(/clear/);
    expect(clockLabel(0.5)).toBe('12:00');
    expect(clockLabel(0)).toBe('00:00');
    expect(clockLabel(0.75)).toBe('18:00');
  });
});

describe('the village through the day', () => {
  it('moods follow the phase, and rain or a storm sends everyone indoors', () => {
    expect(villageMood(sky(NOON, 'clear'))).toBe('day');
    expect(villageMood(sky(MIDNIGHT, 'clear'))).toBe('night');
    expect(villageMood(sky(DUSK, 'clear'))).toBe('evening');
    expect(villageMood(sky(NOON, 'storm'))).toBe('shelter');
  });
  it('keeps the guard out always, most villagers out by day, and almost nobody out at night or in a storm', () => {
    for (const i of ISLANDS) {
      const count = (a: AtmosphereState) => islandRoutines(i, a).filter(r => r.routine.present).length;
      const total = islandRoutines(i, sky(NOON, 'clear')).length;
      const day = count(sky(NOON, 'clear')), night = count(sky(MIDNIGHT, 'clear')), storm = count(sky(NOON, 'storm'));
      expect(day).toBeGreaterThan(total * 0.7);
      expect(night).toBeLessThan(day * 0.5);
      expect(storm).toBeLessThanOrEqual(night + 2);
      for (const a of [sky(NOON, 'clear'), sky(MIDNIGHT, 'storm')]) {
        expect(islandRoutines(i, a).filter(r => r.villager.role === 'guard').every(r => r.routine.present)).toBe(true);
      }
      // After dark everyone who is out carries a lamp; by day nobody does.
      expect(islandRoutines(i, sky(MIDNIGHT, 'clear')).filter(r => r.routine.present).every(r => r.routine.lamp)).toBe(true);
      expect(islandRoutines(i, sky(NOON, 'clear')).every(r => !r.routine.lamp)).toBe(true);
    }
  });
  it('gathers some villagers at the tavern door in the evening, standing on dry land', () => {
    const v = villageOf('saltborn_cay')!;
    const drinkers = islandRoutines(ISLANDS[0], sky(DUSK, 'clear')).filter(r => r.routine.activity === 'drink');
    expect(drinkers.length).toBeGreaterThan(0);
    for (const d of drinkers) { expect(landAt(d.routine.x, d.routine.z)?.id).toBe(ISLANDS[0].id); expect(Math.hypot(d.routine.x - v.x, d.routine.z - v.z)).toBeLessThan(v.radius + 4); }
  });
});

describe('market and mooring weather', () => {
  it('charges more and pays less after dark and in storms', () => {
    const day = marketRates(sky(NOON, 'clear')), dusk = marketRates(sky(DUSK, 'clear')), night = marketRates(sky(MIDNIGHT, 'clear')), storm = marketRates(sky(NOON, 'storm'));
    expect(day).toMatchObject({ buy: 1, sell: 1 });
    expect(dusk.buy).toBeGreaterThan(day.buy); expect(dusk.buy).toBeLessThan(night.buy);
    expect(night.sell).toBeLessThan(day.sell);
    expect(storm.buy).toBeGreaterThan(night.buy); expect(storm.sell).toBeLessThan(night.sell);
    expect(storm.label.length).toBeGreaterThan(5);
  });
  it('blocks mooring only in heavy weather', () => {
    expect(mooringWeatherBlock(sky(NOON, 'clear'))).toBeNull();
    expect(mooringWeatherBlock(sky(NOON, 'rain'))).toBeNull();
    expect(mooringWeatherBlock(sky(NOON, 'storm'))).toMatch(/swell/i);
  });
});

describe('animals through the day and the weather', () => {
  it('has chickens roost at night, crabs come out after dark, gulls leave in storms and at night, the dog keep watch', () => {
    expect(animalMood('chicken', sky(NOON, 'clear')).awake).toBe(true);
    expect(animalMood('chicken', sky(MIDNIGHT, 'clear')).awake).toBe(false);
    expect(animalMood('crab', sky(MIDNIGHT, 'clear')).awake).toBe(true);
    expect(animalMood('crab', sky(NOON, 'clear')).awake).toBe(false);
    expect(animalMood('seagull', sky(NOON, 'clear')).present).toBe(true);
    expect(animalMood('seagull', sky(MIDNIGHT, 'clear')).present).toBe(false);
    expect(animalMood('seagull', sky(NOON, 'storm')).present).toBe(false);
    expect(animalMood('dog', sky(MIDNIGHT, 'clear')).awake).toBe(true);
    expect(animalMood('goat', sky(NOON, 'rain')).shelter).toBe(true);
    expect(animalMood('goat', sky(NOON, 'clear')).shelter).toBe(false);
  });
  it('sleeping and sheltering animals stand still on clear ground, and gulls are filtered out at night', () => {
    for (const i of ISLANDS) for (const h of islandHomes(i)) {
      for (const a of [sky(MIDNIGHT, 'clear'), sky(NOON, 'storm'), sky(DUSK, 'rain')]) {
        const x = animalAt(h, 123.4, a), y = animalAt(h, 987.6, a);
        if (x.hidden) { expect(['seagull', 'pelican']).toContain(h.species); continue; }
        if (x.asleep || x.sheltering) {
          expect(x.state).toBe('idle');
          expect([x.x, x.z]).toEqual([y.x, y.z]);
          if (!ANIMALS[h.species].flies) { expect(landAt(x.x, x.z)?.id, `${h.id}`).toBe(i.id); expect(pushOutOfStructures(x.x, x.z, 0.3).blocked, h.id).toBe(false); expect(x.y).toBeCloseTo(groundY(x.x, x.z), 5); }
        }
      }
    }
    const v = villageOf('lone_palm')!;
    const night = animalsNear(v.x, v.z, 10, 200, sky(MIDNIGHT, 'clear'));
    expect(night.some(a => a.species === 'seagull')).toBe(false);
    expect(night.some(a => a.species === 'dog')).toBe(true);
    const day = animalsNear(v.x, v.z, 10, 200, sky(NOON, 'clear'));
    expect(day.some(a => a.species === 'seagull')).toBe(true);
  });
  it('is unchanged when no atmosphere is given', () => {
    const h = islandHomes(ISLANDS[0])[0];
    expect(animalAt(h, 50)).toEqual(animalAt(h, 50, undefined));
    expect(ANIMAL_IDS.length).toBe(15);
    expect(atmosphereAt(MS).time).toBe(MS);
  });
});

describe('everyone lives a life', () => {
  const hour = (h: number): AtmosphereState => sky(h / 24, 'clear');
  const people = (i: (typeof ISLANDS)[number]) => islandRoutines(i, hour(12));

  it('has a good crowd on every village island, each with a home on dry land', () => {
    for (const i of ISLANDS.filter(i => hasVillage(i.id))) {
      const all = people(i);
      expect(all.length, i.id).toBeGreaterThanOrEqual(24);
      for (const { villager: v, settlement } of all) {
        expect(v.home, `${settlement.name} ${v.role}`).toBeDefined();
        expect(landAt(v.home!.x, v.home!.z)?.id).toBe(i.id);
      }
      const roles = new Set(all.map(r => r.villager.role));
      for (const r of ['villager', 'merchant', 'fisher', 'guard', 'child', 'elder']) expect(roles.has(r as never), `${i.id} has a ${r}`).toBe(true);
    }
  });
  it('wakes the village gradually, sleeps it gradually, and sleeps behind the home door', () => {
    for (const i of ISLANDS.filter(i => hasVillage(i.id))) {
      const out = (h: number) => islandRoutines(i, hour(h)).filter(r => r.routine.present).length;
      expect(out(3)).toBeLessThan(out(9) * 0.4);
      expect(out(5.5)).toBeLessThanOrEqual(out(6.5)); expect(out(6.5)).toBeLessThan(out(9));
      expect(out(21)).toBeGreaterThan(out(23.5)); expect(out(20)).toBeGreaterThan(out(22.5));
      for (const r of islandRoutines(i, hour(2)).filter(r => !r.routine.present)) {
        expect(r.routine).toMatchObject({ x: r.villager.home!.x, z: r.villager.home!.z });
      }
    }
  });
  it('sends people home for lunch, then back to work', () => {
    const i = ISLANDS[0];
    const at = (h: number) => islandRoutines(i, hour(h)).filter(r => r.villager.role === 'villager' && r.villager.home);
    const atHome = (rs: ReturnType<typeof at>) => rs.filter(r => r.routine.present && Math.hypot(r.routine.x - r.villager.home!.x, r.routine.z - r.villager.home!.z) < 0.5).length;
    expect(atHome(at(12.5))).toBe(at(12.5).length);
    expect(atHome(at(10.5))).toBeLessThan(at(10.5).length * 0.3);
  });
  it('gives different people different days: strolls, the well, the tavern, play', () => {
    const i = ISLANDS[0];
    const acts = new Set<string>();
    for (let h = 7; h < 22; h += 0.5) for (const r of islandRoutines(i, hour(h))) if (r.routine.present) acts.add(r.routine.activity);
    for (const a of ['work', 'chat', 'trade', 'guard', 'drink', 'play', 'rest']) expect(acts.has(a), a).toBe(true);
  });
  it('never asks anyone to cross more than the crowd can walk or snap in ten game minutes', () => {
    for (const i of ISLANDS) {
      const prev = new Map<string, { x: number; z: number }>();
      for (let h = 6; h < 22; h += 1 / 6) {
        islandRoutines(i, hour(h)).forEach((r, k) => {
          if (!r.routine.present) return;
          const key = String(k), p = prev.get(key);
          if (p) expect(Math.hypot(r.routine.x - p.x, r.routine.z - p.z), `${i.id} #${k} at ${h.toFixed(2)}h`).toBeLessThan(80);
          prev.set(key, { x: r.routine.x, z: r.routine.z });
        });
      }
    }
  });
  it('keeps everyone standing on their island', () => {
    for (const i of ISLANDS) for (let h = 0; h < 24; h += 1.5) for (const r of islandRoutines(i, hour(h))) if (r.routine.present) expect(landAt(r.routine.x, r.routine.z)?.id, `${i.id} ${r.villager.role} at ${h}h`).toBe(i.id);
  });
});
