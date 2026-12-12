// Per-island scenery that belongs to one island's theme rather than to every island: the village palisade (Saltwick,
// Palmrest), Hushwater's mountain trail and waterfall, and the haunting of Whisper Steps. Each builder returns null for the
// islands it does not dress, so adding a theme is one file plus one line here. The group is a child of the island's own group
// (local coordinates: origin = the island centre, like the forest and the settlement).
import * as THREE from 'three';
import type { IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { buildVillageFence } from './village-fence';
import { buildHushwaterView } from './hushwater-view';
import { buildHauntedView } from './haunted-view';

/** What every extra is told each frame. */
export interface IslandExtraCtx {
  t: number; dt: number;
  /** Camera focus and camera position (world). */
  focus: THREE.Vector3; cam: THREE.Vector3;
  /** 0 = night … 1 = day. */
  daylight: number;
  /** Rain 0..1 and wind strength. */
  rain: number; wind: number;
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
  for (const b of [buildVillageFence, buildHushwaterView, buildHauntedView]) {
    const x = b(def, quality);
    if (x) out.push(x);
  }
  return out;
}
