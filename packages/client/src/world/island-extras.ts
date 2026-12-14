// Per-island scenery that belongs to one island's theme rather than to every island: the village palisade (Saltwick,
// Palmrest), Hushwater's mountain trail and waterfall, the haunting of Whisper Steps, and the roaming tigers (every island but Whisper Steps), the chimpanzees and gorillas of Saltwick and Lone Palm, the wolves of Turtle Cove. Each builder returns null for the
// islands it does not dress (island-folk.ts dresses them all: landmark trees, undergrowth, creature camps, fishing boats), so adding a theme is one file plus one line here. The group is a child of the island's own group
// (local coordinates: origin = the island centre, like the forest and the settlement).
import * as THREE from 'three';
import type { IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { buildVillageFence } from './village-fence';
import { buildHushwaterView } from './hushwater-view';
import { buildHauntedView } from './haunted-view';
import { buildIslandFolk } from './island-folk';
import { buildAltarSummitView } from './altar-summit';
import { buildTigerView } from './tigers';
import { buildDomesticExtra } from './domestic-animals';
import { buildPrimateView } from './primates';
import { buildCrocodileView } from './crocodiles';
import { buildSaltwickPitView } from './saltwick-pit-view';
import { buildGorrakView } from './gorrak-view';

/** What every extra is told each frame. */
export interface IslandExtraCtx {
  t: number; dt: number;
  /** Camera focus and camera position (world). */
  focus: THREE.Vector3; cam: THREE.Vector3;
  /** 0 = night … 1 = day. */
  daylight: number;
  /** Rain 0..1 and wind strength. */
  rain: number; wind: number;
  /** Wind heading (rad, world xz: the direction it blows toward = (cos, sin)); optional, absent in older callers/tests. */
  windDir?: number;
  /** True when the camera is within a few shorelines of the island. */
  close: boolean;
}

export interface IslandExtra {
  name: string;
  group: THREE.Object3D;
  update?(c: IslandExtraCtx): void;
  /** Materials that should get wet in the rain, like the terrain's. */
  wetMaterials?: THREE.MeshStandardMaterial[];
  dispose(): void;
}

export function buildIslandExtras(def: IslandDef, quality: Quality): IslandExtra[] {
  const out: IslandExtra[] = [];
  for (const b of [buildVillageFence, buildHushwaterView, buildHauntedView, buildIslandFolk, buildAltarSummitView, buildTigerView, buildPrimateView, buildCrocodileView, buildSaltwickPitView, buildGorrakView, buildDomesticExtra]) {
    const x = b(def, quality);
    if (x) out.push(x);
  }
  return out;
}
