// Island viewer (?island=saltborn_cay): one island drawn by the real IslandLayer (terrain or Blender model, forest,
// village, weather, night life) over a flat sea, to check environment models without sailing there.
//   ?island=<id>&quality=low|medium|high&view=sea|beach|village|crag|peak|top|tree (kind=palm|broadleaf|pine|bush&n=0&side=0.8&d=2.3)&time=0..1&storm=0..3&models=0|1&animal=<species>
// animal=<species> stands the camera next to the first animal of that species (the world clock is frozen so it stays put).
// models=0 turns the Blender island / tree / building models off, to compare with the code-built island.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ISLANDS, animalAt, composeAtmosphere, groundY, islandHomes, islandLayout, villageOf } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { IslandLayer } from './islands';
import { setEnvModelsEnabled } from './env-models';
import { AnimalLayer } from './animals';

export function createIslandViewer(): void {
  const params = new URLSearchParams(location.search);
  const def = ISLANDS.find(i => i.id === params.get('island')) ?? ISLANDS[0];
  const quality = (['low', 'medium', 'high'].includes(params.get('quality') ?? '') ? params.get('quality') : 'high') as Quality;
  const view = params.get('view') ?? 'sea';
  const time = Number(params.get('time') ?? 0.5), storm = Number(params.get('storm') ?? 0);
  const models = params.get('models') !== '0';
  setEnvModelsEnabled(models);

  // The islands read the shared sky from window.__ahoyAtmo (world/islandlife.ts).
  const sky = composeAtmosphere(time, storm, 0);
  (window as unknown as { __ahoyAtmo: unknown }).__ahoyAtmo = { state: sky, lightning: { flash: 0 } };

  document.title = `AHOY · ${def.name}`;
  document.body.innerHTML = '';
  document.body.style.cssText = 'margin:0;background:#0f2530;overflow:hidden;font:13px system-ui,sans-serif;color:#f2e5c9';
  const info = document.createElement('div');
  info.style.cssText = 'position:absolute;left:12px;top:10px;background:#10232bcc;padding:8px 12px;border-radius:6px;white-space:pre;line-height:1.45;pointer-events:none';
  document.body.append(info);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.NeutralToneMapping;
  document.body.append(renderer.domElement);

  const day = sky.daylight;
  const scene = new THREE.Scene();
  const skyCol = new THREE.Color('#0b1626').lerp(new THREE.Color('#9cc9e6'), day).lerp(new THREE.Color('#77828c'), Math.min(1, storm / 3) * 0.7);
  scene.background = skyCol;
  scene.fog = new THREE.Fog(skyCol, def.radius * 4, def.radius * 14);
  scene.add(new THREE.HemisphereLight('#dcefff', '#4a5a48', 0.25 + 1.2 * day));
  const sun = new THREE.DirectionalLight('#fff1d8', 0.15 + 2.3 * day);
  sun.position.set(sky.sunDirection.x, Math.max(0.15, sky.sunDirection.y), sky.sunDirection.z).multiplyScalar(500);
  scene.add(sun);
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#06202e').lerp(new THREE.Color('#1c7d9a'), day), roughness: 0.35, metalness: 0.1 }));
  sea.position.set(def.x, 0, def.z);
  scene.add(sea);

  const layer = new IslandLayer(scene);
  layer.setQuality(quality);

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 6000);
  const controls = new OrbitControls(camera, renderer.domElement);
  const village = villageOf(def.id);
  const vx = village?.x ?? def.x, vz = village?.z ?? def.z;
  const R = def.radius;
  const at = (x: number, z: number, up: number) => new THREE.Vector3(x, Math.max(0, groundY(x, z)) + up, z);
  if (view === 'top') { camera.position.set(def.x, R * 3.2, def.z + 1); controls.target.set(def.x, 0, def.z); }
  else if (view === 'beach') {
    const a = Math.atan2(vz - def.z, vx - def.x) + 0.9;
    camera.position.copy(at(def.x + Math.cos(a) * R * 1.02, def.z + Math.sin(a) * R * 1.02, 2.2));
    controls.target.copy(at(def.x + Math.cos(a + 0.5) * R * 0.5, def.z + Math.sin(a + 0.5) * R * 0.5, 4));
  } else if (view === 'village') {
    const dx = vx - def.x, dz = vz - def.z, l = Math.hypot(dx, dz) || 1;
    camera.position.copy(at(vx + (dx / l) * 34 + (dz / l) * 14, vz + (dz / l) * 34 - (dx / l) * 14, 11));
    controls.target.copy(at(vx, vz, 2.5));
  } else if (view === 'crag') {
    // Close to the island's first crag (a small rocky mountain), looking at it across the grass from 3x its height.
    const c = islandLayout(def).rocks.find(r => r.cls === 'crag') ?? { x: def.x, z: def.z, y: 0, h: 8, r: 4 };
    const a = Math.atan2(c.z - def.z, c.x - def.x) + Number(params.get('side') ?? 0.6);
    camera.position.copy(at(c.x + Math.cos(a) * c.h * 2.4, c.z + Math.sin(a) * c.h * 2.4, 1.9));
    controls.target.copy(at(c.x, c.z, c.h * 0.45));
  } else if (view === 'tree') {
    // Close to one tree (kind=palm|broadleaf|pine|bush, n=which of that kind, side=angle): to judge branches, leaves, bark and fruit.
    const kind = params.get('kind') ?? 'broadleaf', n = Number(params.get('n') ?? 0);
    const all = islandLayout(def).trees;
    // The n-th most isolated tree of the kind (so nothing stands between the camera and it).
    const room = (q: (typeof all)[number]): number => all.reduce((m, o) => (o === q ? m : Math.min(m, Math.hypot(o.x - q.x, o.z - q.z))), 1e9);
    const t = all.filter(q => q.kind === kind && q.h >= (kind === 'bush' ? 1 : 8)).sort((p, q) => room(q) - room(p))[n] ?? all[0]!;
    const a = Number(params.get('side') ?? 0.8), d = Number(params.get('d') ?? 2.3) * t.h;
    camera.position.copy(at(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, t.h * 0.35));
    controls.target.copy(at(t.x, t.z, t.h * (kind === 'bush' ? 0.4 : 0.5)));
  } else if (view === 'peak') { camera.position.copy(at(def.x + 4, def.z + 4, 5)); controls.target.copy(at(vx, vz, 2)); }
  else { camera.position.set(def.x + R * 1.55, R * 0.42, def.z + R * 1.3); controls.target.set(def.x, def.peak * 0.3, def.z); }
  const look = params.get('animal');
  const lookHome = look ? islandHomes(def).find(h => h.species === look) : undefined;
  if (lookHome) {
    const a = animalAt(lookHome, 0, sky);
    const d = a.state === 'fly' ? 5 : 2.6;
    const sgn = params.get('side') === '-1' ? -1 : 1;   // side=-1 looks from the other side (when a tree is in the way)
    camera.position.set(a.x + d * sgn, a.y + d * 0.45, a.z + d * sgn);
    controls.target.set(a.x, a.y + 0.3, a.z);
  }
  controls.update();
  const animals = new AnimalLayer(scene);

  addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
  const t0 = performance.now();
  let frames = 0, last = t0, fps = 0;
  const focus = new THREE.Vector3();
  const tick = (): void => {
    const now = performance.now();
    layer.update((now - t0) / 1000, focus.copy(controls.target), camera.position);
    animals.update({ t: (now - t0) / 1000, worldT: lookHome ? 0 : (now - t0) / 1000, focus: { x: controls.target.x, z: controls.target.z }, self: null, quality, atmo: sky });
    renderer.render(scene, camera);
    if (++frames % 30 === 0) { fps = 30000 / (now - last); last = now; }
    const v = layer.viewsById.get(def.id);
    const ri = renderer.info.render;
    info.textContent = `${def.name} · ${quality} · view ${view} · time ${time} · storm ${storm}\n`
      + `island: ${v?.model ? 'Blender model' : 'code-built'}   trees: ${v?.forest.usesModels ? 'tree models' : 'code-built'}   `
      + `buildings: ${v?.settle.stats.modelled ?? 0}/${v?.settle.stats.buildings ?? 0} from models\n`
      + `triangles ${ri.triangles.toLocaleString()} · draw calls ${ri.calls} · ${fps.toFixed(0)} fps`;
    (window as unknown as { __islandViewer: unknown }).__islandViewer = {
      ready: frames > 20, island: !!v?.model, trees: !!v?.forest.usesModels, modelled: v?.settle.stats.modelled ?? 0, buildings: v?.settle.stats.buildings ?? 0,
      triangles: ri.triangles, calls: ri.calls, fps,
    };
    requestAnimationFrame(tick);
  };
  tick();
}
