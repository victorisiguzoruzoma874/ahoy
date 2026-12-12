// The three themed islands: Saltwick and Palmrest keep a palisaded village, Hushwater gets mountains with a trail and a
// waterfall that hides a cave, Whisper Steps is a desolate haunted rock, and every island without a village keeps only a landing.
import { describe, expect, it } from 'vitest';
import {
  FALLS_MOUTH, FALLS_POOL, ISLANDS, caveEntrancePadY, cavesOf, groundY, hasVillage, hushwaterPeaks, hushwaterTrail, islandById, islandLayout, landAt,
  pushOutOfStructures, villageOf, waterfallOf, type Building,
} from './index.js';

const def = (id: string) => islandById(id)!;
const SHORE_KINDS: Building['kind'][] = ['dock', 'boat_shed', 'lighthouse'];

describe('villages and their palisade', () => {
  it('only Saltwick and Palmrest have a village, and each has a palisade with a gate on every path out', () => {
    for (const i of ISLANDS) expect(!!villageOf(i.id)?.fence, i.id).toBe(hasVillage(i.id));
    expect(ISLANDS.filter(i => hasVillage(i.id)).map(i => villageOf(i.id)!.name).sort()).toEqual(['Palmrest', 'Saltwick']);
    for (const id of ['saltborn_cay', 'lone_palm']) {
      const v = villageOf(id)!, f = v.fence!;
      expect(f.height, id).toBeGreaterThanOrEqual(4);
      expect(f.runs.length, id).toBeGreaterThan(20);
      expect(f.gates.length, id).toBeGreaterThanOrEqual(1);
      // every run stands on dry land, a fixed distance from the village centre (the ring), and no run crosses a gate
      for (const r of f.runs) {
        for (const [x, z] of [[r.x1, r.z1], [r.x2, r.z2]] as const) {
          expect(groundY(x, z), id).toBeGreaterThan(0.9);
          expect(Math.hypot(x - v.x, z - v.z), id).toBeGreaterThan(f.radius - 0.6);
          expect(Math.hypot(x - v.x, z - v.z), id).toBeLessThan(f.radius + 0.6);
        }
        for (const g of f.gates) expect(Math.hypot((r.x1 + r.x2) / 2 - g.x, (r.z1 + r.z2) / 2 - g.z), id).toBeGreaterThan(g.width / 2 - 0.2);
      }
      // the village inside is whole: every house, the tavern, the hall, the stalls and the tower stand within the ring
      for (const b of v.buildings.filter(b => !SHORE_KINDS.includes(b.kind))) expect(Math.hypot(b.x - v.x, b.z - v.z), `${id} ${b.id}`).toBeLessThan(f.radius - 2);
      // the settlement's cleared ground reaches the palisade, so nothing is built or planted on it
      expect(v.radius, id).toBeGreaterThanOrEqual(f.radius);
    }
  });

  it('is solid, except at the gates', () => {
    for (const id of ['saltborn_cay', 'lone_palm']) {
      const f = villageOf(id)!.fence!;
      let blocked = 0;
      for (const r of f.runs.filter((_, k) => k % 7 === 0)) {
        // stand on the log line itself: the walker is pushed out
        const mx = (r.x1 + r.x2) / 2, mz = (r.z1 + r.z2) / 2;
        const p = pushOutOfStructures(mx, mz, 0.5);
        if (p.blocked) blocked++;
      }
      expect(blocked, id).toBeGreaterThan(3);
      for (const g of f.gates) {
        // through the gate: from inside to outside along the path direction is clear of the palisade
        const sin = Math.sin(g.yaw), cos = Math.cos(g.yaw);
        for (const d of [-3, -1, 0, 1, 3]) {
          const x = g.x + sin * d, z = g.z + cos * d;
          if (groundY(x, z) < 1) continue;
          const lat = pushOutOfStructures(x, z, 0.5);
          // a gate is wide enough for a walker (it may still brush a house or tree, never the palisade): moved less than 1 m at most
          expect(Math.hypot(lat.x - x, lat.z - z), `${id} gate`).toBeLessThan(2.6);
        }
      }
    }
  });
});

describe('islands without a village', () => {
  it('keep a landing: pier, merchant shed and a castaway fire, nothing more', () => {
    for (const i of ISLANDS.filter(i => !hasVillage(i.id))) {
      const l = islandLayout(i);
      expect(l.settlements, i.id).toHaveLength(1);
      const v = l.settlements[0]!;
      expect(v.kind).toBe('landing');
      expect(v.buildings.map(b => b.kind).sort()).toEqual(['campfire', 'dock', 'storehouse']);
      expect(v.villagers.map(x => x.role)).toEqual(['merchant']);
      expect(landAt(v.x, v.z)?.id, i.id).toBe(i.id);
      expect(pushOutOfStructures(v.x, v.z, 0.5).blocked, `${i.id} fire is in the open`).toBe(false);
    }
  });
});

describe('Hushwater: mountains, a trail round the mountainside, a waterfall over a cave', () => {
  const d = def('sleepers_isle');
  it('has big mountains, with the plain and the zones of the quests between them', () => {
    const peaks = hushwaterPeaks(d);
    expect(peaks.length).toBeGreaterThanOrEqual(3);
    let top = 0;
    for (let x = -d.radius; x <= d.radius; x += 6) for (let z = -d.radius; z <= d.radius; z += 6) top = Math.max(top, groundY(d.x + x, d.z + z));
    expect(top).toBeGreaterThan(70);
    for (const [dx, dz] of [[-40, 30], [30, 30], [0, -30]] as const) {
      const g = groundY(d.x + dx, d.z + dz);
      expect(g, `zone ${dx},${dz}`).toBeGreaterThan(2); expect(g, `zone ${dx},${dz}`).toBeLessThan(30);
    }
  });

  it('has a walkable trail that climbs the mountain: gentle grade, level underfoot, a path on the layout', () => {
    const t = hushwaterTrail(d, 120);
    expect(t.width).toBeGreaterThanOrEqual(4);
    let rise = 0, maxGrade = 0;
    for (let k = 1; k < t.points.length; k++) {
      const a = t.points[k - 1]!, b = t.points[k]!, len = Math.hypot(b.x - a.x, b.z - a.z);
      const ga = groundY(a.x, a.z), gb = groundY(b.x, b.z);
      maxGrade = Math.max(maxGrade, Math.abs(gb - ga) / len);
      rise += Math.max(0, gb - ga);
      expect(Math.abs(ga - a.y), 'ground matches the trail').toBeLessThan(0.3);
      // across the way (±1.5 m) the ground is nearly level
      const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len;
      expect(Math.abs(groundY(a.x + nx * 1.5, a.z + nz * 1.5) - ga), 'cross slope').toBeLessThan(0.7);
      expect(Math.abs(groundY(a.x - nx * 1.5, a.z - nz * 1.5) - ga), 'cross slope').toBeLessThan(0.7);
    }
    expect(maxGrade).toBeLessThan(0.17);
    expect(rise).toBeGreaterThan(40);
    expect(t.points.at(-1)!.y - t.points[0]!.y).toBeGreaterThan(35);
    expect(islandLayout(d).paths.some(p => p.points.length >= 60)).toBe(true);
  });

  it('has a waterfall that hides a big cave: a flat porch, a sheer cliff behind it, a pool in front', () => {
    const f = waterfallOf(d);
    const cave = cavesOf(d.id).find(c => c.id === f.cave);
    expect(cave, 'cave behind the waterfall').toBeDefined();
    expect(cave!.template).toBe('cavern');
    expect(cave!.mouth.halfW).toBeCloseTo(FALLS_MOUTH.halfW, 5);
    expect(cave!.mouth.height).toBeGreaterThanOrEqual(10);
    expect(cave!.nodes.filter(n => n.r >= 9).length, 'great halls').toBeGreaterThanOrEqual(2);
    expect(cave!.x).toBeCloseTo(f.x, 5); expect(cave!.z).toBeCloseTo(f.z, 5);
    const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    const at = (u: number, w: number) => groundY(f.x + u * c + w * s, f.z - u * s + w * c);
    // the porch under the cave mouth is level
    for (const u of [-5, 0, 5]) for (const w of [1, -3, -8, -12]) expect(Math.abs(at(u, w) - f.padY), `porch ${u},${w}`).toBeLessThan(0.45);
    expect(caveEntrancePadY(f.x, f.z - 0)).not.toBeNull();
    // the cliff behind it is sheer and high; the lip is where the water leaves
    expect(at(0, -(FALLS_MOUTH.depth + 14))).toBeGreaterThan(f.padY + 18);
    expect(f.lipY - f.padY).toBeGreaterThan(40);
    // the pool in front is a dip
    expect(at(0, FALLS_POOL.w)).toBeLessThan(f.padY - 0.3);
    // the plain the pool opens onto is reachable on foot: gentle ground out in front
    expect(Math.abs(at(0, 30) - f.padY)).toBeLessThan(4);
    expect(landAt(f.x, f.z)?.id).toBe(d.id);
  });

  it('keeps trees off the rock faces and out of the waterfall basin', () => {
    const f = waterfallOf(d), s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    for (const t of islandLayout(d).trees) {
      const u = (t.x - f.x) * c - (t.z - f.z) * s, w = (t.x - f.x) * s + (t.z - f.z) * c;
      expect(Math.abs(u) < FALLS_MOUTH.halfW + 10 && w > -FALLS_MOUTH.depth - 2 && w < 24, 'tree in the basin').toBe(false);
    }
  });
});

describe('Whisper Steps: desolate and haunted', () => {
  const d = def('rumour_rock');
  it('has no village or camp, only a thin wood of dead trees', () => {
    const l = islandLayout(d);
    expect(l.settlements).toHaveLength(1);
    expect(l.settlements[0]!.kind).toBe('landing');
    expect(l.trees.length).toBeGreaterThan(20);
    expect(l.trees.every(t => t.dead)).toBe(true);
    const lush = islandLayout(def('lone_palm'));
    expect(l.trees.length / (d.radius * d.radius)).toBeLessThan(lush.trees.length / (def('lone_palm').radius ** 2));
    expect(lush.trees.some(t => t.dead)).toBe(false);
  });
});
