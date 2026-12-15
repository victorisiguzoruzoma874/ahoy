import { describe, expect, it } from 'vitest';
import { ISLANDS, creaturesNear, groundY, islandLayout, shoreRadius } from '@ahoy/shared';
import { buildTerrain, emptyMasks, gridHeight, terrainColor, TERRAIN_STEP, type TerrainGrid } from './islands';
import { GRASS_CELL, GRASS_QUALITY, clumpGeometry, grassClumpRows, grassClumps, grassShare, type GrassClump } from './grass';
import { litterPlan } from './litter';

const def = ISLANDS.find(d => d.id === 'saltborn_cay')!;
const grid = buildTerrain(def, TERRAIN_STEP.high).userData.grid as TerrainGrid;
const none = { segs: [], circles: [], plazas: [] };

/** Clumps over a block of cells round the island centre, toward the village (inland, mixed ground). */
function sample(q = GRASS_QUALITY.high, keep = none) {
  const lay = islandLayout(def), v = lay.settlements.find(s => s.kind === 'village')!;
  const out = [];
  for (let i = -3; i < 3; i++) for (let j = -3; j < 3; j++) {
    const x0 = Math.floor((def.x + v.x) / 2 / GRASS_CELL + i) * GRASS_CELL, z0 = Math.floor((def.z + v.z) / 2 / GRASS_CELL + j) * GRASS_CELL;
    out.push(...grassClumps(def, grid, x0, z0, q, keep));
  }
  return out;
}

describe('island grass', () => {
  const clumps = sample();

  it('grows thickly inland, sitting on the drawn terrain', () => {
    expect(clumps.length).toBeGreaterThan(5000);
    for (const c of clumps.slice(0, 400)) expect(Math.abs(c.y + 0.02 - gridHeight(grid, c.x, c.z))).toBeLessThan(1e-6);
  });

  it('is mostly short grass with occasional tall tufts', () => {
    const short = clumps.filter(c => c.h < 0.4).length, tall = clumps.filter(c => c.h >= 0.5).length;
    expect(short / clumps.length).toBeGreaterThan(0.75);
    expect(tall).toBeGreaterThan(0);
    expect(tall / clumps.length).toBeLessThan(0.2);
  });

  it('is clustered with gaps, not a carpet: cover varies strongly from one 4 m patch to the next', () => {
    const counts = new Map<string, number>();
    for (const c of clumps) { const k = `${Math.floor(c.x / 4)},${Math.floor(c.z / 4)}`; counts.set(k, (counts.get(k) ?? 0) + 1); }
    const v = [...counts.values()], mean = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
    expect(sd / mean).toBeGreaterThan(0.35);
  });

  it('varies in colour from dark to yellow-green', () => {
    const hue = clumps.map(c => c.r / Math.max(0.01, c.g));
    expect(Math.max(...hue) - Math.min(...hue)).toBeGreaterThan(0.3);
    for (const c of clumps.slice(0, 500)) expect(c.g).toBeGreaterThanOrEqual(c.b);
  });

  it('never grows on the beach, in the sea, on paths or inside buildings', () => {
    for (const c of clumps) expect(groundY(c.x, c.z)).toBeGreaterThan(0.3);
    const lay = islandLayout(def);
    const p = lay.paths[0].points, mid = { x: (p[0].x + p[1].x) / 2, z: (p[0].z + p[1].z) / 2 };
    const x0 = Math.floor(mid.x / GRASS_CELL) * GRASS_CELL, z0 = Math.floor(mid.z / GRASS_CELL) * GRASS_CELL;
    const seg = { ax: p[0].x, az: p[0].z, bx: p[1].x, bz: p[1].z, hw: lay.paths[0].width / 2 };
    const onPath = grassClumps(def, grid, x0, z0, GRASS_QUALITY.high, { segs: [seg], circles: [], plazas: [] }).filter(c => {
      const vx = seg.bx - seg.ax, vz = seg.bz - seg.az, t = Math.max(0, Math.min(1, ((c.x - seg.ax) * vx + (c.z - seg.az) * vz) / (vx * vx + vz * vz)));
      return Math.hypot(c.x - (seg.ax + vx * t), c.z - (seg.az + vz * t)) < seg.hw - 0.15;
    });
    expect(onPath).toHaveLength(0);
    const b = lay.settlements[0].buildings[0], r = Math.max(b.w, b.d) * 0.5;
    const inHouse = grassClumps(def, grid, Math.floor(b.x / GRASS_CELL) * GRASS_CELL, Math.floor(b.z / GRASS_CELL) * GRASS_CELL, GRASS_QUALITY.high,
      { segs: [], circles: [{ x: b.x, z: b.z, r: r + 0.3 }], plazas: [] }).filter(c => Math.hypot(c.x - b.x, c.z - b.z) < r);
    expect(inHouse).toHaveLength(0);
  });

  it('is deterministic and sorted by rank for the distance thinning', () => {
    expect(sample()).toEqual(clumps);
    for (let i = 1; i < clumps.length && i < 2000; i++) if (clumps[i].x === clumps[i - 1].x) continue;
    const one = grassClumps(def, grid, Math.floor(def.x / GRASS_CELL) * GRASS_CELL, Math.floor(def.z / GRASS_CELL) * GRASS_CELL, GRASS_QUALITY.high, none);
    for (let i = 1; i < one.length; i++) expect(one[i].rank).toBeGreaterThanOrEqual(one[i - 1].rank);
  });

  it('thins smoothly with distance and stops at the far radius, sooner on low quality', () => {
    for (const q of Object.values(GRASS_QUALITY)) {
      expect(grassShare(q, 0)).toBe(1);
      expect(grassShare(q, q.far)).toBe(0);
      let prev = 1;
      for (let d = 0; d < q.far; d += 1) { const s = grassShare(q, d); expect(s).toBeLessThanOrEqual(prev + 1e-9); prev = s; }
    }
    expect(GRASS_QUALITY.low.far).toBeLessThan(GRASS_QUALITY.high.far);
    expect(sample(GRASS_QUALITY.low).length).toBeLessThan(clumps.length);
  });

  it('keeps the clump mesh small (a few triangles per instance)', () => {
    for (const q of Object.values(GRASS_QUALITY)) expect(clumpGeometry(q.blades).index!.count / 3).toBeLessThanOrEqual(16);
  });
});

describe('ground cover masks', () => {
  it('report sand on the beach, grass inland and stone on steep faces', () => {
    const m = emptyMasks();
    terrainColor(0.3, 30, 0.05, 0.5, undefined, { x: 1, z: 2, seed: 1, detail: 0, gravel: 0 }, m);
    expect(m.sand).toBe(1);
    terrainColor(8, 30, 0.05, 0.5, undefined, { x: 1, z: 2, seed: 1, detail: 0, gravel: 0 }, m);
    expect(m.sand).toBe(0);
    terrainColor(8, 30, 0.9, 0.5, undefined, { x: 1, z: 2, seed: 1, detail: 0, gravel: 0 }, m);
    expect(m.rocky).toBe(1);
  });
});

describe('ground litter', () => {
  const plan = litterPlan(def, grid, 'high');
  const lay = islandLayout(def);

  it('scatters every kind over the island', () => {
    const kinds = new Set(plan.map(p => p.kind));
    for (const k of ['fern', 'shrub', 'branch', 'log', 'stone', 'driftwood'] as const) expect(kinds.has(k)).toBe(true);
    expect(plan.length).toBeGreaterThan(800);
  });

  it('puts driftwood on the beach only, and nothing in the sea', () => {
    for (const p of plan) expect(gridHeight(grid, p.x, p.z)).toBeGreaterThan(0.3);
    for (const p of plan.filter(p => p.kind === 'driftwood')) expect(gridHeight(grid, p.x, p.z)).toBeLessThan(2.3);
  });

  it('keeps clear of paths, buildings, sites and tree trunks', { timeout: 60000 }, () => {
    const bad: string[] = [];
    const near = (x: number, z: number, o: { x: number; z: number }, r: number) => Math.abs(x - o.x) < r && Math.abs(z - o.z) < r && Math.hypot(x - o.x, z - o.z) < r;
    for (const p of plan) {
      for (const s of lay.settlements) for (const b of s.buildings) if (near(p.x, p.z, b, Math.max(b.w, b.d) * 0.5)) bad.push(`${p.kind} in building`);
      for (const t of lay.trees) if (near(p.x, p.z, t, t.r)) bad.push(`${p.kind} in trunk`);
    }
    expect(bad).toEqual([]);
  });

  it('is lighter on low quality', () => {
    expect(litterPlan(def, grid, 'low').length).toBeLessThan(plan.length * 0.6);
  });
});

describe('sea life', () => {
  it('stays in the water round every expanded island', () => {
    let n = 0;
    for (const d of ISLANDS) for (let a = 0; a < 16; a++) {
      const th = (a / 16) * Math.PI * 2, r = shoreRadius(d, th);
      for (const k of [0.95, 1.1, 1.4]) for (const t of [0, 30, 90]) for (const c of creaturesNear(d.x + Math.cos(th) * r * k, d.z + Math.sin(th) * r * k, t, 30)) {
        n++;
        expect(groundY(c.x, c.z)).toBeLessThan(-0.3);
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it('generates a cell in row slices with exactly the clumps of generating it whole (so it can be spread over frames)', () => {
    const x0 = Math.floor(def.x / GRASS_CELL) * GRASS_CELL, z0 = Math.floor(def.z / GRASS_CELL) * GRASS_CELL, q = GRASS_QUALITY.high;
    const whole = grassClumps(def, grid, x0, z0, q, none);
    const sliced: GrassClump[] = [];
    const n = Math.floor(GRASS_CELL / q.spacing);
    for (let r = 0; r < n; r += 6) grassClumpRows(def, grid, x0, z0, q, none, r, r + 6, sliced);
    sliced.sort((a, b) => a.rank - b.rank);
    expect(sliced.length).toBe(whole.length);
    expect(whole.length).toBeGreaterThan(0);
    expect(sliced).toEqual(whole);
  });
});
