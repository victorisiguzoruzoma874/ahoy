import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ShadowRange, sphereInShadowBox, worldSphere } from './shadow-range';

function rig() {
  const light = new THREE.DirectionalLight();
  const cam = light.shadow.camera as THREE.OrthographicCamera;
  Object.assign(cam, { left: -65, right: 65, top: 65, bottom: -65, near: 1, far: 380 });
  cam.position.set(0, 180, 0); cam.lookAt(0, 0, 0); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  return { light, cam };
}
const mesh = (x: number, z: number, r = 1) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 6, 4), new THREE.MeshStandardMaterial());
  m.position.set(x, 0, z); m.castShadow = true; m.updateMatrixWorld(); return m;
};

describe('shadow range', () => {
  it('knows the shadow box: inside, edge-touching with margin, and far outside', () => {
    const { cam } = rig();
    expect(sphereInShadowBox(new THREE.Vector3(10, 0, 10), 1, cam, 0)).toBe(true);
    expect(sphereInShadowBox(new THREE.Vector3(70, 0, 0), 1, cam, 0)).toBe(false);
    expect(sphereInShadowBox(new THREE.Vector3(70, 0, 0), 1, cam, 10)).toBe(true);
    expect(sphereInShadowBox(new THREE.Vector3(900, 0, 900), 20, cam, 18)).toBe(false);
    expect(sphereInShadowBox(new THREE.Vector3(0, 400, 0), 1, cam, 0)).toBe(false);   // behind the light
  });
  it('turns casting off beyond the box and back on when the mesh comes near', () => {
    const { light } = rig(); const sr = new ShadowRange(light);
    const near = mesh(5, 5), far = mesh(500, 0);
    sr.begin(); sr.visit(near); sr.visit(far); sr.end();
    expect(near.castShadow).toBe(true); expect(far.castShadow).toBe(false);
    expect(sr.stats).toEqual({ casters: 2, active: 1, culled: 1 });
    far.position.set(20, 0, 0); far.updateMatrixWorld();
    sr.begin(); sr.visit(far); sr.end();
    expect(far.castShadow).toBe(true);
  });
  it('leaves meshes that never cast alone, and restores everything when disabled', () => {
    const { light } = rig(); const sr = new ShadowRange(light);
    const never = mesh(500, 0); never.castShadow = false;
    const far = mesh(500, 0);
    sr.begin(); sr.visit(never); sr.visit(far); sr.end();
    expect(never.castShadow).toBe(false); expect(far.castShadow).toBe(false);
    sr.enabled = false; sr.visit(never); sr.visit(far);
    expect(never.castShadow).toBe(false); expect(far.castShadow).toBe(true);
  });
  it('uses an instanced set\'s own bounds and gives skinned meshes a radius floor', () => {
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
    im.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-300, 0, 0)); im.setMatrixAt(1, new THREE.Matrix4().makeTranslation(300, 0, 0));
    im.updateMatrixWorld();
    expect(worldSphere(im)!.radius).toBeGreaterThan(299);
    const sk = new THREE.SkinnedMesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
    expect(worldSphere(sk)!.radius).toBeGreaterThanOrEqual(4);
  });
});
