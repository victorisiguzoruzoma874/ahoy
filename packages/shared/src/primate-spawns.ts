// Where Saltwick's and Lone Palm's chimpanzees and gorillas stand (server-authoritative enemies since the preview build). Pure and
// deterministic (seeded): the server spawns exactly this plan and tests check it. All numbers live in PRIMATE_TUNING (combat/enemies.ts).
//
// Each island has `spawns.chimpTroops` chimpanzee troops (`spawns.chimps` animals each) and `spawns.gorillaFamilies` gorilla families (one
// silverback, the leader, and `spawns.gorillas` gorillas each). Saltwick also has the Mound's honour guard (PRIMATE_TUNING.guards): silverbacks at the
// gate and gorillas and chimps standing sentry inside the stones round the boss mound. A group's home is a seeded spot on dry, gentle ground, away from the pier, the village, the cave mouths and (Saltwick) the boss
// pit; the members stand 3-7 m round it. The two groups of an island are at least 60 m apart. Ids are `${archetype}:${island}:${index}` so a
// kill reports the archetype ('chimp' | 'gorilla' | 'silverback') to the quest engine, like every other enemy.
import { PRIMATE_TUNING } from './combat/enemies.js';
import { makeRng } from './combat/rules.js';
import { groundY, islandById, islandRel, landAt } from './islands.js';
import { pierOf } from './docking.js';
import { cavesOf } from './caves.js';
import { islandLayout, pushOutOfStructures } from './settlements.js';
import { PIT_ARENA_R, PIT_FLAT_R, PIT_GATE_W, PIT_RING_R, SALTWICK_ISLAND_ID, saltwickPit } from './saltwick-pit.js';

/** Every island with primates: Saltwick (`saltborn_cay`) and Lone Palm (village Palmrest). */
export const PRIMATE_ISLAND_IDS: readonly string[] = [SALTWICK_ISLAND_ID, 'lone_palm'];
export type PrimateArchetype = 'chimp' | 'gorilla' | 'silverback';
export interface PrimateSpawnPlan {
  id: string; archetype: PrimateArchetype; island: string; group: 'chimp-troop' | 'gorilla-family' | 'mound-guard'; index: number;
  x: number; z: number; heading: number;
  /** Idle roaming radius round home, the leash beyond which a target is dropped, and the respawn delay (s). */
  wander: number; leash: number; respawnSec: number;
}

const T = PRIMATE_TUNING.spawns;
const G = PRIMATE_TUNING.guards;

function pierDistance(islandId: string, x: number, z: number): number {
  const def = islandById(islandId); const pier = def && pierOf(def);
  if (!pier) return Infinity;
  const fx = Math.sin(pier.yaw), fz = Math.cos(pier.yaw), h = pier.d / 2;
  const t = Math.max(-h, Math.min(h, (x - pier.x) * fx + (z - pier.z) * fz));
  return Math.max(0, Math.hypot(x - (pier.x + fx * t), z - (pier.z + fz * t)) - pier.w / 2);
}
function settlementDistance(islandId: string, x: number, z: number): number {
  const def = islandById(islandId); if (!def) return Infinity;
  let best = Infinity;
  for (const s of islandLayout(def).settlements) for (const b of s.buildings) best = Math.min(best, Math.hypot(x - b.x, z - b.z) - Math.max(b.w, b.d) / 2);
  return best;
}
const slopeAt = (x: number, z: number): number => Math.max(Math.abs(groundY(x + 1, z) - groundY(x - 1, z)), Math.abs(groundY(x, z + 1) - groundY(x, z - 1))) / 2;

/** Dry, gentle, open ground of `islandId`, clear of the pier, the village, the caves and the boss pit. */
export function primateSpotOk(islandId: string, x: number, z: number): boolean {
  const def = islandById(islandId); if (!def) return false;
  if (landAt(x, z)?.id !== islandId || islandRel(def, x, z) > 0.85) return false;
  if (groundY(x, z) < T.minGroundY || slopeAt(x, z) > T.maxSlope) return false;
  if (pushOutOfStructures(x, z, 0.8).blocked) return false;
  if (pierDistance(islandId, x, z) < T.safeFromLanding || settlementDistance(islandId, x, z) < T.safeFromSettlement) return false;
  for (const c of cavesOf(islandId)) if (Math.hypot(x - c.x, z - c.z) < T.safeFromCaves) return false;
  if (islandId === SALTWICK_ISLAND_ID) { const m = saltwickPit().mound; if (Math.hypot(x - m.x, z - m.z) < PIT_ARENA_R + T.safeFromPit) return false; }
  return true;
}

export function primateSpawnPlan(): PrimateSpawnPlan[] {
  const out: PrimateSpawnPlan[] = [];
  for (const islandId of PRIMATE_ISLAND_IDS) {
    const def = islandById(islandId); if (!def) continue;
    const rng = makeRng(T.seed ^ (islandId.length * 7919) ^ [...islandId].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0));
    const homes: { x: number; z: number }[] = [];
    const groups: { group: PrimateSpawnPlan['group']; kinds: PrimateArchetype[]; spread: readonly number[] }[] = [];
    // Interleave troops and families so neither kind claims all the good ground.
    for (let n = 0; n < Math.max(T.chimpTroops, T.gorillaFamilies); n++) {
      if (n < T.chimpTroops) groups.push({ group: 'chimp-troop', kinds: Array.from({ length: T.chimps }, () => 'chimp' as const), spread: T.chimpSpread });
      if (n < T.gorillaFamilies) groups.push({ group: 'gorilla-family', kinds: [...Array.from({ length: T.silverbacks }, () => 'silverback' as const), ...Array.from({ length: T.gorillas }, () => 'gorilla' as const)], spread: T.familySpread });
    }
    const counts: Record<PrimateArchetype, number> = { chimp: 0, gorilla: 0, silverback: 0 };
    for (const g of groups) {
      let home: { x: number; z: number } | null = null;
      for (let k = 0; k < 900 && !home; k++) {
        const a = rng() * Math.PI * 2, d = def.radius * (0.15 + rng() * 0.6), x = def.x + Math.cos(a) * d, z = def.z + Math.sin(a) * d;
        // The separation relaxes on a crowded island rather than dropping the group.
        const sep = T.homeSeparation * (k < 450 ? 1 : 0.6);
        if (homes.some(h => Math.hypot(h.x - x, h.z - z) < sep)) continue;
        if (primateSpotOk(islandId, x, z)) home = { x, z };
      }
      if (!home) continue;
      homes.push(home);
      const placed: { x: number; z: number }[] = [];
      g.kinds.forEach((kind, i) => {
        let p: { x: number; z: number } | null = i === 0 ? home : null;
        for (let k = 0; k < 200 && !p; k++) {
          const a = rng() * Math.PI * 2, d = g.spread[0]! + rng() * (g.spread[1]! - g.spread[0]!) + k * 0.05;
          const x = home!.x + Math.cos(a) * d, z = home!.z + Math.sin(a) * d;
          if (placed.some(o => Math.hypot(o.x - x, o.z - z) < T.minSeparation)) continue;
          if (primateSpotOk(islandId, x, z)) p = { x, z };
        }
        if (!p) return;
        placed.push(p);
        const heading = rng() * Math.PI * 2;
        out.push({ id: `${kind}:${islandId}:${counts[kind]++}`, archetype: kind, island: islandId, group: g.group, index: i, x: p.x, z: p.z, heading, wander: PRIMATE_TUNING.wander, leash: PRIMATE_TUNING.leash, respawnSec: PRIMATE_TUNING.respawnSec });
      });
    }
    if (islandId === SALTWICK_ISLAND_ID) out.push(...moundGuards(counts));
  }
  return out;
}

/** True on open ground just outside the ring of stones round the boss arena (level ground), not inside a collision. */
function guardSpotOk(x: number, z: number): boolean {
  const pit = saltwickPit(), m = pit.mound, d = Math.hypot(x - m.x, z - m.z);
  // The guard stands AROUND the boss space (outside the ring of stones), never inside the arena with the boss.
  if (d < PIT_RING_R + 2.5 || d > PIT_FLAT_R + 4) return false;
  return !pushOutOfStructures(x, z, 0.8).blocked;
}

/**
 * The Mound's honour guard. The silverbacks stand just OUTSIDE the gate, one each side of the way in, facing out; the gorillas and chimps are spread
 * round the outside of the stones on alternating places of a ring `ringRadius` m from the mound (chimps between the gorillas), facing the mound.
 * None of them stands inside the arena: the guardians are around the boss space, not in it.
 */
export function moundGuards(counts: Record<PrimateArchetype, number>): PrimateSpawnPlan[] {
  const pit = saltwickPit(), out: PrimateSpawnPlan[] = [];
  const sx = Math.sin(pit.yaw), sz = Math.cos(pit.yaw);       // centre -> gate
  const px = sz, pz = -sx;                                    // across the gate
  const put = (archetype: PrimateArchetype, x: number, z: number, facing: number, index: number): void => {
    // Nudge towards the centre until the spot is clear.
    for (let k = 0; k < 12; k++) {
      const t = k * 0.7, nx = x + (pit.x - x) * (t / Math.max(1, Math.hypot(pit.x - x, pit.z - z))), nz = z + (pit.z - z) * (t / Math.max(1, Math.hypot(pit.x - x, pit.z - z)));
      if (!guardSpotOk(nx, nz)) continue;
      out.push({ id: `${archetype}:${SALTWICK_ISLAND_ID}:guard:${counts[archetype]++}`, archetype, island: SALTWICK_ISLAND_ID, group: 'mound-guard', index, x: nx, z: nz, heading: facing, wander: G.wander, leash: G.leash, respawnSec: G.respawnSec });
      return;
    }
  };
  const gateFacing = Math.atan2(sx, sz);
  for (let i = 0; i < G.silverbacks; i++) {
    const side = G.silverbacks <= 1 ? 0 : (i / (G.silverbacks - 1) - 0.5) * 2;     // -1 .. 1
    const r = PIT_RING_R + 5;
    put('silverback', pit.x + sx * r + px * side * (PIT_GATE_W * 0.75), pit.z + sz * r + pz * side * (PIT_GATE_W * 0.75), gateFacing, i);
  }
  // The ring: gorillas and chimps alternate, starting a quarter turn from the gate so the first thing through the gate meets the silverbacks.
  const ring = Math.max(G.gorillas + G.chimps, 1);
  let gi = 0, ci = 0;
  for (let i = 0; i < ring; i++) {
    const a = pit.yaw + Math.PI * 0.35 + (i / ring) * Math.PI * 2 * 0.86;
    const x = pit.x + Math.sin(a) * G.ringRadius, z = pit.z + Math.cos(a) * G.ringRadius;
    const gorilla = (i % 2 === 0 && gi < G.gorillas) || ci >= G.chimps;
    if (gorilla) put('gorilla', x, z, a + Math.PI, G.silverbacks + gi++);
    else put('chimp', x, z, a + Math.PI, G.silverbacks + G.gorillas + ci++);
  }
  return out;
}
