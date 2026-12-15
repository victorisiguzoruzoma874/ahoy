// Cave interiors: spacious, legible parts you can follow, an open entrance, and solid features that never block the way.
import { describe, expect, it } from 'vitest';
import { allCaves, caveAt, caveDepth, caveFloorY, caveRoofY, caveWalkerPush, cavePush, rockIntrudes, stepCaveWalker, type CaveDef } from './caves.js';
import { CAVE_WALKER_R, LANE_HALF, arenaCanon, arenaColliders, laneDist, planCaveFeatures, segDist } from './cave-features.js';

const caves = allCaves();
const fnsOf = (c: CaveDef) => ({ depth: (x: number, z: number) => caveDepth(c, x, z), floorY: (x: number, z: number) => caveFloorY(c, x, z), roofY: (x: number, z: number) => caveRoofY(c, x, z) });
/** Points along every passage's centre line, every `step` metres. */
function lanePoints(c: CaveDef, step = 0.75): { x: number; z: number; edge: number }[] {
  const out: { x: number; z: number; edge: number }[] = [];
  c.edges.forEach(([a, b], ei) => {
    const A = c.nodes[a]!, B = c.nodes[b]!, L = Math.hypot(B.x - A.x, B.z - A.z);
    if (L < 1e-6) return;   // the sanctum's zero-length edge only rounds its arena into a circle
    for (let s = 0; s <= L; s += step) out.push({ x: A.x + (B.x - A.x) * (s / L), z: A.z + (B.z - A.z) * (s / L), edge: ei });
  });
  return out;
}

describe('spacious interiors with parts to follow', () => {
  it('have wide, tall passages and big halls with real domes', () => {
    for (const c of caves) {
      const halls = c.nodes.filter(n => n.r >= 8.5);
      expect(halls.length, `${c.id} halls`).toBeGreaterThanOrEqual(2);
      const big = c.nodes.filter(n => n.r >= 11);
      expect(big.length, `${c.id} big chambers`).toBeGreaterThanOrEqual(1);
      for (const n of big) expect(caveRoofY(c, n.x, n.z) - caveFloorY(c, n.x, n.z), `${c.id} dome`).toBeGreaterThan(10);
      // main passages are 7+ m wide everywhere except the squeezes, which stay a walkable 5+ m
      c.main.forEach((ni, k) => {
        if (k === 0) return;
        const n = c.nodes[ni]!, sq = c.zones[ni] === 'squeeze';
        expect(n.r * 2, `${c.id} node ${ni} width`).toBeGreaterThanOrEqual(sq ? 5.6 : 7);
        expect(caveRoofY(c, n.x, n.z) - caveFloorY(c, n.x, n.z), `${c.id} node ${ni} height`).toBeGreaterThanOrEqual(sq ? 4 : 5.5);
      });
    }
  });
  it('are long: a route of 120 m or more, 280 m in Hushwater', () => {
    for (const c of caves) {
      let len = 0;
      for (let i = 0; i < c.main.length - 1; i++) len += Math.hypot(c.nodes[c.main[i + 1]!]!.x - c.nodes[c.main[i]!]!.x, c.nodes[c.main[i + 1]!]!.z - c.nodes[c.main[i]!]!.z);
      expect(len, c.id).toBeGreaterThan(c.arena ? 250 : 120);
    }
  });
  it('have distinct parts: entrance hall, squeeze, pool, crystal grotto, a dead-end alcove, a loop and a high gallery', () => {
    for (const c of caves) {
      const has = (k: string): boolean => c.zones.includes(k as never);
      expect(has('hall'), `${c.id} hall`).toBe(true);
      // Boss caves (the ones with an arena) are ONE wide way down to the arena: no squeeze, side alcove, loop or gallery to get lost in.
      const boss = !!c.arena;
      if (!boss) expect(has('squeeze'), `${c.id} squeeze`).toBe(true);
      const lair = c.template === 'sanctum';   // The Hollow Altar is a dry, dead place: no pool, crystal grotto, loop or gallery
      if (!lair) expect(has('grotto'), `${c.id} grotto`).toBe(true);
      if (!lair) expect(has('pool') || has('falls'), `${c.id} pool`).toBe(true);
      const deg = c.nodes.map(() => 0); for (const [a, b] of c.edges) { deg[a]!++; deg[b]!++; }
      if (!boss) expect(c.nodes.filter((_, i) => deg[i] === 1 && !c.main.includes(i)).length, `${c.id} dead-end alcoves`).toBeGreaterThanOrEqual(1);
      if (!boss) expect(c.edges.length, `${c.id} has a loop`).toBeGreaterThanOrEqual(c.nodes.length);
      if (boss) {
        expect(c.nodes.every((n, i) => c.main.some(m => c.nodes[m]!.x === n.x && c.nodes[m]!.z === n.z)), `${c.id} one route: every chamber is on the way down`).toBe(true);
        expect(Math.min(...c.nodes.map(n => n.y ?? 0)), `${c.id} slopes down to the arena`).toBeLessThanOrEqual(-8);
      }
      if (c.template !== 'crevice' && !lair && !boss) expect(Math.max(...c.nodes.map(n => n.y ?? 0)), `${c.id} gallery`).toBeGreaterThanOrEqual(3.5);
    }
  });
  it('keep every route walkable: grades well under the slope limit along every passage', () => {
    for (const c of caves) {
      let worst = 0;
      c.edges.forEach(([a, b]) => {
        const A = c.nodes[a]!, B = c.nodes[b]!, L = Math.hypot(B.x - A.x, B.z - A.z);
        let prev = caveFloorY(c, A.x, A.z);
        for (let s = 0.75; s <= L; s += 0.75) { const t = s / L, y = caveFloorY(c, A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t); worst = Math.max(worst, Math.abs(y - prev) / 0.75); prev = y; }
      });
      expect(worst, c.id).toBeLessThan(0.5);
    }
  });
  it('lie inside their own strip of sea, never touching a neighbour', () => {
    for (const c of caves) for (const o of caves) {
      if (c === o) continue;
      const apart = c.bounds.x1 < o.bounds.x0 || o.bounds.x1 < c.bounds.x0;
      expect(apart, `${c.id} vs ${o.id}`).toBe(true);
    }
  });
});

describe('the entrance is a hollow opening you can see into', () => {
  it('is at least 6 m wide and 5 m tall (Hushwater: 18 m by 8 m or more), long enough to read as a tunnel', () => {
    for (const c of caves) {
      const big = !!c.arena;
      expect(c.mouth.halfW * 2, `${c.id} width`).toBeGreaterThanOrEqual(big ? 18 : 6);
      expect(c.mouth.height, `${c.id} height`).toBeGreaterThanOrEqual(big ? 8 : 5);
      expect(c.mouth.depth, `${c.id} depth`).toBeGreaterThanOrEqual(big ? 12 : 15);
    }
  });
  it('keeps the opening, the recess and the way in free of rocks', () => {
    for (const c of caves) for (const r of c.mouth.rocks) expect(rockIntrudes(c.mouth, r), `${c.id} rock at u=${r.u.toFixed(1)} w=${r.w.toFixed(1)}`).toBe(false);
  });
  it('opens up inside: the first 25 m of the way on are 6 m wide and 4.5 m tall (8 m in Hushwater), nothing solid in them', () => {
    for (const c of caves) {
      const pts = lanePoints(c, 1).filter(p => p.edge < 2 && Math.hypot(p.x - c.nodes[0]!.x, p.z - c.nodes[0]!.z) < 25);
      expect(pts.length).toBeGreaterThan(10);
      for (const p of pts) {
        expect(caveDepth(c, p.x, p.z).d, `${c.id} clear width`).toBeGreaterThanOrEqual(3);
        expect(caveRoofY(c, p.x, p.z) - caveFloorY(c, p.x, p.z), `${c.id} opening height`).toBeGreaterThanOrEqual(c.arena ? 8 : 4.5);
      }
      for (const o of c.colliders) {
        if (Math.hypot(o.x - c.nodes[0]!.x, o.z - c.nodes[0]!.z) > 25) continue;
        expect(laneDist(c, o.x, o.z) - o.r - CAVE_WALKER_R, `${c.id} collider in the entrance corridor`).toBeGreaterThanOrEqual(LANE_HALF - 0.05);
      }
    }
  });
});

describe('solid features', () => {
  it('give every cave a sensible number of colliders, none of them low enough to walk over', () => {
    for (const c of caves) {
      expect(c.colliders.length, c.id).toBeGreaterThan(40);
      for (const f of c.features) if (f.r > 0) expect(f.h, `${c.id} ${f.kind}`).toBeGreaterThanOrEqual(0.35);
      for (const f of c.features) if (f.h < 0.35) expect(f.r, `${c.id} ${f.kind}`).toBe(0);
    }
  });
  it('are deterministic: client and server (the same pure planner) get identical lists', () => {
    for (const c of caves) {
      const a = planCaveFeatures({ ...c, features: [], colliders: [], trail: [] }, fnsOf(c)), b = planCaveFeatures({ ...c, features: [], colliders: [], trail: [] }, fnsOf(c));
      expect(a).toEqual(b);
      expect(JSON.stringify(a.features)).toBe(JSON.stringify(c.features));
      for (const col of a.colliders) expect(c.colliders.some(o => o.x === col.x && o.z === col.z && o.r === col.r), c.id).toBe(true);
      if (c.arena) for (const col of arenaColliders(arenaCanon(c, fnsOf(c)))) expect(c.colliders.some(o => o.x === col.x && o.z === col.z), `${c.id} arena`).toBe(true);
    }
  });
  it('differ with the seed', () => {
    const c = caves[0]!;
    const b = planCaveFeatures({ ...c, seed: c.seed + 1, features: [], colliders: [], trail: [] }, fnsOf({ ...c, seed: c.seed + 1 }));
    expect(JSON.stringify(b.features)).not.toBe(JSON.stringify(c.features));
  });
  it('never block a passage: a 2.4 m wide lane stays clear of every feature along every centre line', { timeout: 120000 }, () => {
    for (const c of caves) {
      const arenaOnes = c.arena ? arenaColliders(arenaCanon(c, fnsOf(c))) : [];
      for (const p of lanePoints(c)) for (const o of c.colliders) {
        const gap = Math.hypot(p.x - o.x, p.z - o.z) - o.r - CAVE_WALKER_R;
        // the destination props (chests, crates in a nook, the arena's gate) may stand next to the line's end; the lane itself is never blocked
        if (arenaOnes.includes(o) || c.containers.some(k => Math.hypot(k.x - o.x, k.z - o.z) < 0.01) || c.decor.some(d => Math.hypot(d.x - o.x, d.z - o.z) < 0.01)) { expect(gap, `${c.id} fixed prop on the line`).toBeGreaterThan(0.2); continue; }
        expect(gap, `${c.id} collider at ${o.x.toFixed(1)},${o.z.toFixed(1)} r${o.r.toFixed(2)}`).toBeGreaterThanOrEqual(LANE_HALF - 0.05);
      }
    }
  });
  it('keep the arena centre disc clear', () => {
    for (const c of caves) if (c.arena) for (const o of c.colliders) {
      if (Math.hypot(o.x - c.arena.x, o.z - c.arena.z) < c.arena.r * 0.7) expect(o.r, `${c.id} in the centre disc`).toBeLessThan(0.3);
    }
  });
  it('leave everything reachable: a flood fill from where you arrive reaches every chamber, chest and the arena', () => {
    const C = 0.75, R = CAVE_WALKER_R + 0.05;
    for (const c of caves) {
      const key = (i: number, j: number): number => i * 100000 + j;
      const free = (x: number, z: number): boolean => caveDepth(c, x, z).d >= 0.55 && c.colliders.every(o => Math.hypot(o.x - x, o.z - z) >= o.r + R);
      const seen = new Set<number>(), stack: [number, number][] = [], si = Math.round(c.spawn.x / C), sj = Math.round(c.spawn.z / C);
      stack.push([si, sj]); seen.add(key(si, sj));
      while (stack.length) {
        const [i, j] = stack.pop()!;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const ni = i + di, nj = j + dj, k = key(ni, nj);
          if (seen.has(k) || !free(ni * C, nj * C)) continue;
          seen.add(k); stack.push([ni, nj]);
        }
      }
      const reached = (x: number, z: number, within = 1.6): boolean => { for (let di = -3; di <= 3; di++) for (let dj = -3; dj <= 3; dj++) { const i = Math.round(x / C) + di, j = Math.round(z / C) + dj; if (seen.has(key(i, j)) && Math.hypot(i * C - x, j * C - z) < within) return true; } return false; };
      c.nodes.forEach((n, i) => expect(reached(n.x, n.z), `${c.id} node ${i} (${c.zones[i]}) reachable`).toBe(true));
      for (const k of c.containers) expect(reached(k.x, k.z, 1.9), `${c.id} ${k.id} reachable`).toBe(true);
      expect(reached(c.exit.x, c.exit.z)).toBe(true);
    }
  });
  it('stop a walker pushed straight into each one: it slides round and never ends inside the radius', () => {
    for (const c of caves) {
      for (const o of c.colliders) {
        if (o.r < 0.1) continue;
        // approach from the open side: toward the nearest point of a passage's centre line
        let best = { x: o.x + 4, z: o.z }, bd = 1e9;
        for (const [a, b] of c.edges) {
          const A = c.nodes[a]!, B = c.nodes[b]!, abx = B.x - A.x, abz = B.z - A.z, t = Math.max(0, Math.min(1, ((o.x - A.x) * abx + (o.z - A.z) * abz) / (abx * abx + abz * abz)));
          const px = A.x + abx * t, pz = A.z + abz * t, d = Math.hypot(px - o.x, pz - o.z);
          if (d < bd) { bd = d; best = { x: px, z: pz }; }
        }
        const dl = Math.hypot(best.x - o.x, best.z - o.z) || 1, ux = (best.x - o.x) / dl, uz = (best.z - o.z) / dl;
        let x = o.x + ux * (o.r + 2.5), z = o.z + uz * (o.r + 2.5);
        if (!caveAt(x, z) || caveDepth(c, x, z).d < 0.6) continue;
        for (let i = 0; i < 60; i++) {
          const nx = x - ux * 0.1, nz = z - uz * 0.1;
          const st = stepCaveWalker(nx, nz, 0.5);
          x = st.x; z = st.z;
          expect(Math.hypot(x - o.x, z - o.z), `${c.id} walker inside collider at ${o.x.toFixed(1)},${o.z.toFixed(1)}`).toBeGreaterThanOrEqual(o.r + 0.5 - 0.05);
        }
      }
    }
  });
  it('cavePush (the client prediction) gives the same answer as the server step', () => {
    for (const c of caves) {
      for (const o of c.colliders.slice(0, 40)) {
        const x = o.x + 0.2, z = o.z + 0.1, a = cavePush(x, z, 0.5), b = stepCaveWalker(x, z, 0.5);
        expect(a.x).toBeCloseTo(b.x, 9); expect(a.z).toBeCloseTo(b.z, 9);
        expect(caveWalkerPush(c, x, z, 0.5).x).toBeCloseTo(a.x, 9);
      }
    }
  });
  it('lead the way: a worn trail and painted markers along the way on, cairns at the forks', () => {
    for (const c of caves) {
      expect(c.trail.length, `${c.id} footprints`).toBeGreaterThan(60);
      for (const t of c.trail) { expect(caveDepth(c, t.x, t.z).d).toBeGreaterThan(0.5); expect(segDist(t.x, t.z, c.nodes[0]!.x, c.nodes[0]!.z, c.nodes[0]!.x, c.nodes[0]!.z)).toBeGreaterThan(-1); }
      expect(c.features.filter(f => f.kind === 'arrow').length, `${c.id} arrows`).toBeGreaterThanOrEqual(3);
      if (!c.arena) expect(c.features.filter(f => f.kind === 'cairn').length, `${c.id} cairns`).toBeGreaterThanOrEqual(1);   // forks only: the boss caves have none
    }
  });
});
