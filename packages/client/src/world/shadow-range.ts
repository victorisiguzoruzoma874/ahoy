// Shadow range (performance phase 4). The sun's shadow map covers a 130 m × 130 m tube around the player, yet the shadow pass also drew
// every shadow-casting mesh whose own bounds were not culled: skinned animals and crews (never frustum-culled), fences, caves and trails of
// other islands, whole-island instanced sets. This module switches `castShadow` off for casters whose bounds lie outside that tube (plus a
// margin for movement between checks) and back on when they come near, so the shadow pass only draws what can land in the map. Nothing
// visible changes: a caster outside the tube could not have been seen in the map anyway. Checked a few times a second, from the same scene scan
// that configures new meshes; no per-frame cost.
import * as THREE from 'three';

const _c = new THREE.Vector3(), _s = new THREE.Sphere();

/** True when a world-space sphere touches the shadow camera's box (x,y: ±half extent, z: near..far) grown by `margin` metres. */
export function sphereInShadowBox(center: THREE.Vector3, radius: number, cam: THREE.OrthographicCamera, margin: number): boolean {
  _c.copy(center).applyMatrix4(cam.matrixWorldInverse);
  const r = radius + margin;
  // Camera space looks down -z: depth is -z.
  return _c.x + r >= cam.left && _c.x - r <= cam.right && _c.y + r >= cam.bottom && _c.y - r <= cam.top && -_c.z + r >= cam.near && -_c.z - r <= cam.far;
}

/** World-space bounding sphere of a mesh (instanced sets use their own sphere, skinned meshes get a floor on the radius: the rig moves its bones). */
export function worldSphere(m: THREE.Mesh, out: THREE.Sphere = _s): THREE.Sphere | null {
  const im = m as THREE.InstancedMesh;
  let local: THREE.Sphere | null = null;
  if (im.isInstancedMesh) { if (!im.boundingSphere) im.computeBoundingSphere(); local = im.boundingSphere; }
  else { const g = m.geometry; if (!g) return null; if (!g.boundingSphere) g.computeBoundingSphere(); local = g.boundingSphere; }
  if (!local) return null;
  out.copy(local).applyMatrix4(m.matrixWorld);
  if ((m as THREE.SkinnedMesh).isSkinnedMesh) out.radius = Math.max(out.radius, 4);
  return out;
}

export interface ShadowRangeStats { casters: number; active: number; culled: number }

export class ShadowRange {
  /** Metres added to every caster's radius: movement since the last check, light motion and the map's snapping. */
  margin = 18;
  readonly stats: ShadowRangeStats = { casters: 0, active: 0, culled: 0 };
  enabled = true;
  private n = { casters: 0, active: 0, culled: 0 };

  constructor(private light: THREE.DirectionalLight) {}

  /** Call once at the start of a scan pass. */
  begin(): void { this.n = { casters: 0, active: 0, culled: 0 }; }
  /** Call once at the end of a scan pass. */
  end(): void { Object.assign(this.stats, this.n); }

  /** Visit one mesh during the scan: switch its shadow casting by distance. Meshes that never cast are left alone. */
  visit(m: THREE.Mesh): void {
    const ud = m.userData;
    if (!this.enabled) { if (ud.shadowCulled) { m.castShadow = true; ud.shadowCulled = false; } return; }
    // `shadowCulled` marks "we turned it off"; a mesh that is off for any other reason is not ours to touch, and one that its owner turned
    // back on while we had it off counts as wanting shadows again.
    if (!m.castShadow && !ud.shadowCulled) return;
    this.n.casters++;
    if (!ud.shadowSeen) { ud.shadowSeen = true; m.updateWorldMatrix(true, false); }   // a new mesh has not been through a render yet
    const sphere = worldSphere(m);
    const cam = this.light.shadow.camera;
    const inside = !sphere || sphere.radius > 2000 || sphereInShadowBox(sphere.center, sphere.radius, cam, this.margin);
    if (inside) { if (ud.shadowCulled || !m.castShadow) { m.castShadow = true; ud.shadowCulled = false; } this.n.active++; }
    else { m.castShadow = false; ud.shadowCulled = true; this.n.culled++; }
  }
}
