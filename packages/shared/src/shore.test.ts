import { describe, expect, it } from 'vitest';
import { ISLANDS, LAND_MIN, SHORE, groundY, islandRel, landAt, seabedDepth, shoalFactor, shoreRadius, walksAt } from './index.js';

/** Walk a ray from the island centre out to 2 shorelines in 0.25 m steps, stopping where another island's shore
 *  zone begins (since the landscape overhaul some neighbours are within two shorelines of each other). */
function* ray(i: (typeof ISLANDS)[number], angle: number) {
  const sr = shoreRadius(i, angle);
  for (let d = 0; d <= sr * 2; d += 0.25) {
    const x = i.x + Math.cos(angle) * d, z = i.z + Math.sin(angle) * d;
    if (ISLANDS.some(o => o !== i && islandRel(o, x, z) < 1.4)) return;
    yield { d, x, z };
  }
}

describe('shoreline model', () => {
  it('has no ledge at the waterline: the ground never drops more than a wading step between samples', () => {
    for (const i of ISLANDS) for (let k = 0; k < 24; k++) {
      let prev: number | null = null;
      for (const p of ray(i, (k / 24) * Math.PI * 2)) {
        // Hushwater's mountains rise inland (their rock faces are steep on purpose); the shore itself is checked like every other.
        if (i.id === 'sleepers_isle' && islandRel(i, p.x, p.z) < 0.97) { prev = null; continue; }
        const g = groundY(p.x, p.z);
        if (prev !== null) expect(Math.abs(g - prev), `${i.id} angle#${k} d=${p.d}`).toBeLessThan(0.45);
        prev = g;
      }
    }
  });

  it('walking is monotone in depth with hysteresis (no flicker between wadeEnter and wadeExit)', () => {
    for (const i of ISLANDS) for (let k = 0; k < 24; k++) {
      // Going out to sea from the beach: walk -> swim exactly once, and never back.
      let walking = true, switches = 0;
      for (const p of ray(i, (k / 24) * Math.PI * 2)) {
        const w = walksAt(p.x, p.z, walking);
        if (w !== walking) switches++;
        walking = w;
      }
      expect(switches, `${i.id} #${k} outbound`).toBeLessThanOrEqual(1);
    }
    // Inside the hysteresis band the previous state is kept.
    const i = ISLANDS[0]!;
    let found = false;
    for (const p of ray(i, 0.7)) {
      const d = seabedDepth(p.x, p.z);
      if (d > SHORE.wadeEnter + 0.02 && d < SHORE.wadeExit - 0.02) { expect(walksAt(p.x, p.z, true)).toBe(true); expect(walksAt(p.x, p.z, false)).toBe(false); found = true; break; }
    }
    expect(found).toBe(true);
  });

  it('dry land always walks; open water always swims; the sea reaches the shore', () => {
    for (const i of ISLANDS) {
      expect(landAt(i.x, i.z)).not.toBeNull();
      expect(walksAt(i.x, i.z, false)).toBe(true);
    }
    expect(walksAt(0, 0, true)).toBe(false);
    // Every dry cell is walkable regardless of the previous state, so nobody swims while standing on land.
    for (const i of ISLANDS) for (let k = 0; k < 24; k++) for (const p of ray(i, (k / 24) * Math.PI * 2)) {
      if (groundY(p.x, p.z) > LAND_MIN) expect(walksAt(p.x, p.z, false)).toBe(true);
    }
  });

  it('shoaling factor: 0 at the waterline, 1 in deep water', () => {
    expect(shoalFactor(0)).toBe(0);
    expect(shoalFactor(SHORE.waveFullDepth)).toBe(1);
    expect(shoalFactor(3)).toBeGreaterThan(0.4);
    expect(shoalFactor(0.5)).toBeLessThan(0.05);
  });
});
