// Hushwater (Sleeper's Isle): the mountain trail's furniture and the big waterfall that hides the cave mouth. Island-local
// coordinates (the group is a child of the island's group). Returns null for every other island.
import * as THREE from 'three';
import { HUSHWATER_ID, type IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import type { IslandExtra, IslandExtraCtx } from './island-extras';
import { buildWaterfall } from './waterfall';
import { buildTrailProps } from './mountain-trail-props';

export function buildHushwaterView(def: IslandDef, quality: Quality): IslandExtra | null {
  if (def.id !== HUSHWATER_ID) return null;
  const group = new THREE.Group();
  group.name = 'hushwater-view';
  const falls = buildWaterfall(def, quality), trail = buildTrailProps(def, quality);
  group.add(falls.group, trail.group);
  return {
    name: 'hushwater',
    group,
    wetMaterials: [...falls.wetMaterials, ...trail.wetMaterials],
    update(c: IslandExtraCtx) { falls.update(c.t, c.daylight, c.wind, c.rain, c.cam); },
    dispose() { falls.dispose(); trail.dispose(); group.removeFromParent(); },
  };
}
