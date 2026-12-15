import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ShaderWarmup } from './shader-warmup';

function fake(opts: { async?: boolean; fail?: boolean } = {}) {
  const compiled: THREE.Object3D[] = [];
  const r = {
    toneMapping: THREE.NeutralToneMapping, info: { programs: [] as unknown[] },
    getRenderTarget: () => null,
    compile: (o: THREE.Object3D) => { compiled.push(o); },
    ...(opts.async === false ? {} : { compileAsync: (o: THREE.Object3D) => { compiled.push(o); return opts.fail ? Promise.reject(new Error('x')) : Promise.resolve(o); } }),
  };
  return { r: r as unknown as THREE.WebGLRenderer, compiled };
}
const world = () => {
  const scene = new THREE.Scene();
  const island = new THREE.Group();
  for (let i = 0; i < 6; i++) island.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  scene.add(island, new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  return scene;
};
const run = async (w: ShaderWarmup, n: number) => { for (let i = 0; i < n; i++) { w.tick(); await Promise.resolve(); } };

describe('shader warm-up', () => {
  it('compiles every unit once, splitting big groups, and does not repeat unchanged ones', async () => {
    const { r, compiled } = fake(); const scene = world();
    const w = new ShaderWarmup(r, scene, () => new THREE.PerspectiveCamera());
    await run(w, 100);
    expect(compiled.length).toBe(7);          // 6 island children + 1 loose mesh
    await run(w, 100);
    expect(compiled.length).toBe(7);
    expect(w.stats.done).toBe(7); expect(w.stats.failed).toBe(0);
  });
  it('picks up objects added later', async () => {
    const { r, compiled } = fake(); const scene = world();
    const w = new ShaderWarmup(r, scene, () => new THREE.PerspectiveCamera());
    await run(w, 60);
    const extra = new THREE.Group(); extra.add(new THREE.Mesh()); scene.add(extra);
    await run(w, 60);
    expect(compiled).toContain(extra);
  });
  it('counts a failed compile without throwing, and falls back to compile() without compileAsync', async () => {
    const f = fake({ fail: true }); const w = new ShaderWarmup(f.r, world(), () => new THREE.PerspectiveCamera());
    await run(w, 60); await new Promise(r => setTimeout(r, 5));
    expect(w.stats.failed).toBeGreaterThan(0);
    const g = fake({ async: false }); const w2 = new ShaderWarmup(g.r, world(), () => new THREE.PerspectiveCamera());
    await run(w2, 60);
    expect(g.compiled.length).toBe(7);
  });
  it('recompiles after the tone-mapping context changes, and does nothing when disabled', async () => {
    const { r, compiled } = fake(); const w = new ShaderWarmup(r, world(), () => new THREE.PerspectiveCamera());
    await run(w, 60); const n = compiled.length;
    r.toneMapping = THREE.CustomToneMapping; await run(w, 60);
    expect(compiled.length).toBe(n * 2);
    w.enabled = false; r.toneMapping = THREE.LinearToneMapping; await run(w, 60);
    expect(compiled.length).toBe(n * 2);
  });
});
