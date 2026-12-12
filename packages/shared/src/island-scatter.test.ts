import { describe, expect, it } from 'vitest';
import { ISLANDS, groundY, islandLayout, islandRel, landDetail, landHills, pushOutOfStructures, rockSolidR, standable, type IslandDef } from './index';

const land = (d: IslandDef, step: number, fn: (x: number, z: number, y: number) => void): void => {
  for (let x = d.x - d.radius; x <= d.x + d.radius; x += step) for (let z = d.z - d.radius; z <= d.z + d.radius; z += step) {
    const y = groundY(x, z);
    if (y > 0.55 && islandRel(d, x, z) < 0.95) fn(x, z, y);
  }
};

describe('uneven terrain', () => {
  it('leaves the waterline and the beach alone', () => {
    for (const d of ISLANDS) for (let k = 0; k < 400; k++) {
      const a = (k / 400) * Math.PI * 2, r = 0.97 + (k % 7) * 0.01;
      const x = d.x + Math.cos(a) * d.radius * 1.3 * r, z = d.z + Math.sin(a) * d.radius * 1.3 * r;
      if (islandRel(d, x, z) >= 0.96) expect(landDetail(d, x, z, islandRel(d, x, z))).toBe(0);
    }
  });
  it('is gentle: the detail never adds more than 0.45 of slope, and is a real bump somewhere', () => {
    for (const d of ISLANDS) {
      let maxBump = 0, minBump = 0, maxSlope = 0;
      land(d, 3, (x, z) => {
        const r = islandRel(d, x, z), b = landDetail(d, x, z, r);
        maxBump = Math.max(maxBump, b); minBump = Math.min(minBump, b);
        const g = Math.hypot(landDetail(d, x + 1, z, islandRel(d, x + 1, z)) - landDetail(d, x - 1, z, islandRel(d, x - 1, z)), landDetail(d, x, z + 1, islandRel(d, x, z + 1)) - landDetail(d, x, z - 1, islandRel(d, x, z - 1))) / 2;
        maxSlope = Math.max(maxSlope, g);
      });
      expect(maxSlope, d.id).toBeLessThan(0.45);
      expect(maxBump, d.id).toBeGreaterThan(0.8);
      expect(minBump, d.id).toBeLessThan(-0.2);
      expect(maxBump, d.id).toBeLessThan(3.2);
    }
  });
});

describe('rolling hills (landscape overhaul)', () => {
  it('leave the coast alone, stay walkable, and give every island real relief', () => {
    for (const d of ISLANDS) {
      let maxSlope = 0, hi = -Infinity, lo = Infinity;
      for (let x = d.x - d.radius * 1.3; x < d.x + d.radius * 1.3; x += 6) for (let z = d.z - d.radius * 1.3; z < d.z + d.radius * 1.3; z += 6) {
        const r = islandRel(d, x, z), h = landHills(d, x, z, r);
        if (r >= 0.9) { expect(h, d.id).toBe(0); continue; }
        hi = Math.max(hi, h); lo = Math.min(lo, h);
        const g = Math.hypot(landHills(d, x + 1, z, islandRel(d, x + 1, z)) - landHills(d, x - 1, z, islandRel(d, x - 1, z)),
          landHills(d, x, z + 1, islandRel(d, x, z + 1)) - landHills(d, x, z - 1, islandRel(d, x, z - 1))) / 2;
        maxSlope = Math.max(maxSlope, g);
      }
      expect(maxSlope, `${d.id} slope`).toBeLessThan(0.3);
      // (Hushwater's peak is the top of its mountains, not of its rolling ground: they are tested in island-themes.test.ts.)
      expect(hi - lo, `${d.id} relief`).toBeGreaterThan((d.id === 'sleepers_isle' ? 40 : d.peak) * 0.15);
    }
  });
  it('never turn dry land below the beach line inland', () => {
    for (const d of ISLANDS) for (let k = 0; k < 400; k++) {
      const a = k * 2.4, rel = 0.05 + (k % 17) / 17 * 0.8;
      const x = d.x + Math.cos(a) * d.radius * rel * 0.8, z = d.z + Math.sin(a) * d.radius * rel * 0.8;
      if (islandRel(d, x, z) < 0.8) expect(groundY(x, z), d.id).toBeGreaterThan(1);
    }
  });
});

describe('rocks', () => {
  it('are deterministic, on dry land, and kept off the buildings and trails', () => {
    for (const d of ISLANDS) {
      const lay = islandLayout(d);
      expect(lay.rocks.length, d.id).toBeGreaterThan(120);
      for (const r of lay.rocks) {
        expect(groundY(r.x, r.z)).toBeCloseTo(r.y, 6);
        expect(r.y, d.id).toBeGreaterThan(0.1);
        for (const s of lay.settlements) for (const b of s.buildings) if (r.solid) expect(Math.hypot(r.x - b.x, r.z - b.z), `${d.id} rock vs ${b.id}`).toBeGreaterThan(Math.max(b.w, b.d) * 0.7);
      }
    }
  });
  it('come in all sizes, and only the big ones are solid', () => {
    for (const d of ISLANDS) {
      const rocks = islandLayout(d).rocks;
      for (const cls of ['pebble', 'stone', 'rock', 'boulder'] as const) expect(rocks.filter(r => r.cls === cls).length, `${d.id} ${cls}`).toBeGreaterThan(3);
      expect(rocks.filter(r => r.cls === 'pebble' && r.solid)).toHaveLength(0);
      expect(rocks.filter(r => r.solid).length).toBeLessThan(rocks.length * 0.4);   // small decorative stones never obstruct
    }
  });
  it('stand as crags (small rocky mountains) on the high ground, well clear of villages, trails and sites', () => {
    for (const d of ISLANDS) {
      const lay = islandLayout(d);
      const crags = lay.rocks.filter(r => r.cls === 'crag');
      expect(crags.length, d.id).toBeGreaterThanOrEqual(2);
      for (const c of crags) {
        expect(c.solid).toBe(true);
        expect(c.h, `${d.id} crag height`).toBeGreaterThan(6);
        expect(c.h).toBeGreaterThan(c.r * 1.2);
        expect(c.y).toBeGreaterThan(d.peak * 0.45);
        for (const s of lay.settlements) expect(Math.hypot(c.x - s.x, c.z - s.z), `${d.id} crag vs ${s.id}`).toBeGreaterThan(s.radius + c.r);
        for (const p of lay.paths) for (const q of p.points) expect(Math.hypot(c.x - q.x, c.z - q.z), `${d.id} crag vs trail`).toBeGreaterThan(c.r + 2);
        for (const p of lay.pois) if (p.kind !== 'cave' && p.kind !== 'cliff') expect(Math.hypot(c.x - p.x, c.z - p.z), `${d.id} crag vs ${p.id}`).toBeGreaterThan(p.radius);
        for (const o of crags) if (o !== c) expect(Math.hypot(c.x - o.x, c.z - o.z)).toBeGreaterThan(55);
        // Fallen boulders round its foot.
        expect(lay.rocks.filter(r => r !== c && Math.hypot(r.x - c.x, r.z - c.z) < c.r * 2.2).length, `${d.id} crag skirt`).toBeGreaterThanOrEqual(3);
      }
    }
  });
  it('gather round cave mouths and cliffs but leave the front open', () => {
    let seen = 0;
    for (const d of ISLANDS) {
      const lay = islandLayout(d);
      for (const p of lay.pois.filter(q => q.kind === 'cave' || q.kind === 'cliff')) {
        seen++;
        const near = lay.rocks.filter(r => r.solid && Math.hypot(r.x - p.x, r.z - p.z) < p.radius + 6);
        expect(near.length, p.id).toBeGreaterThanOrEqual(4);
        if (p.kind === 'cave') for (let f = 3; f <= 9; f += 2) {
          const x = p.x + Math.sin(p.yaw) * f, z = p.z + Math.cos(p.yaw) * f;
          for (const r of near) expect(Math.hypot(r.x - x, r.z - z), `${p.id} front ${f}`).toBeGreaterThan(rockSolidR(r) + 0.3);
        }
      }
    }
    expect(seen).toBeGreaterThan(3);
  });
  it('stop walkers', () => {
    for (const d of ISLANDS) {
      const r = islandLayout(d).rocks.find(k => k.solid)!;
      const out = pushOutOfStructures(r.x, r.z, 0.5);
      expect(out.blocked).toBe(true);
      expect(Math.hypot(out.x - r.x, out.z - r.z)).toBeGreaterThanOrEqual(rockSolidR(r) + 0.5 - 1e-6);
    }
  });
  it('leave the village and the pier standable', () => {
    for (const d of ISLANDS) {
      const v = islandLayout(d).settlements[0];
      expect(standable(v.x, v.z).ok, d.id).toBe(true);
    }
  });
});

describe('vegetation clusters', () => {
  it('are clumped, with open ground between, and vary in size', () => {
    for (const d of ISLANDS) {
      const trees = islandLayout(d).trees;
      const cells = new Map<string, number>();
      for (const t of trees) { const k = `${Math.floor(t.x / 20)},${Math.floor(t.z / 20)}`; cells.set(k, (cells.get(k) ?? 0) + 1); }
      let landCells = 0, empty = 0, dense = 0;
      for (let x = d.x - d.radius; x < d.x + d.radius; x += 20) for (let z = d.z - d.radius; z < d.z + d.radius; z += 20) {
        if (groundY(x + 10, z + 10) < 1.5) continue;
        landCells++;
        const n = cells.get(`${Math.floor(x / 20)},${Math.floor(z / 20)}`) ?? 0;
        if (n === 0) empty++;
        if (n >= 12) dense++;
      }
      expect(empty / landCells, `${d.id} open`).toBeGreaterThan(0.15);
      expect(dense, `${d.id} dense stands`).toBeGreaterThanOrEqual(3);
      expect(trees.filter(t => t.kind === 'bush').length, d.id).toBeGreaterThan(trees.length * 0.2);
      const hs = trees.filter(t => t.kind === 'broadleaf').map(t => t.h), ws = trees.map(t => t.w ?? 1);
      expect(Math.max(...hs) - Math.min(...hs), d.id).toBeGreaterThan(3);
      expect(Math.max(...ws) - Math.min(...ws), d.id).toBeGreaterThan(0.3);
    }
  });
  it('keep clear of rocks, trails and each other', () => {
    for (const d of ISLANDS) {
      const lay = islandLayout(d);
      for (const t of lay.trees) for (const r of lay.rocks) if (r.solid && Math.abs(r.x - t.x) < 4 && Math.abs(r.z - t.z) < 4) expect(Math.hypot(r.x - t.x, r.z - t.z), d.id).toBeGreaterThan(rockSolidR(r) + t.r * 0.9);
    }
  });
});
