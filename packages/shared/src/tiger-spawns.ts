// Where the island tigers stand (server-authoritative enemies; numbers: TIGER_TUNING in combat/enemies.ts). Every island but Whisper Steps (the haunted one) has
// `clamp(floor(radius / 43), 2, 6)` tigers, each at a seeded home on dry, gentle, open ground clear of the pier, the village and the caves. Pure and deterministic.
import { TIGER_TUNING } from './combat/enemies.js';
import { makeRng } from './combat/rules.js';
import { ISLANDS } from './islands.js';
import { primateSpotOk } from './primate-spawns.js';
import { WHISPER_ISLAND_ID } from './whisper-lair.js';

export interface TigerSpawn { id: string; island: string; x: number; z: number; heading: number; wander: number; leash: number; respawnSec: number }

/** How many tigers an island has. */
export const tigerCountFor = (radius: number, id: string): number => id === WHISPER_ISLAND_ID ? 0 : Math.min(TIGER_TUNING.max, Math.max(TIGER_TUNING.min, Math.floor(radius / TIGER_TUNING.perRadius)));

export function tigerSpawnPlan(): TigerSpawn[] {
  const T = TIGER_TUNING, out: TigerSpawn[] = [];
  for (const def of ISLANDS) {
    const n = tigerCountFor(def.radius, def.id); if (!n) continue;
    const rng = makeRng(T.seed ^ [...def.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7));
    const placed: { x: number; z: number }[] = [];
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 400; k++) {
        const a = rng() * Math.PI * 2, d = def.radius * (0.18 + rng() * 0.55), x = def.x + Math.cos(a) * d, z = def.z + Math.sin(a) * d;
        const sep = T.homeSeparation * (k < 200 ? 1 : 0.5);
        if (placed.some(p => Math.hypot(p.x - x, p.z - z) < sep) || !primateSpotOk(def.id, x, z)) continue;
        placed.push({ x, z });
        out.push({ id: `tiger:${def.id}:${i}`, island: def.id, x, z, heading: rng() * Math.PI * 2, wander: T.wander, leash: T.leash, respawnSec: T.respawnSec });
        break;
      }
    }
  }
  return out;
}
