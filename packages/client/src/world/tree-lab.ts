// Tree lab (?treelab=1): the realistic tree models on a flat meadow, without an island, to judge branches, leaves, bark and
// fruit up close and quickly.
//   ?treelab=1&kind=all|palm|broadleaf|pine|bush&v=0..2&tier=full|mid|low&d=<camera distance in tree heights>&side=<angle>&up=<camera height in tree heights>&time=0..1
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Tree, TreeKind } from '@ahoy/shared';
import { buildTreeLab } from './forest';
import { makeWindUniforms } from './islandweather';
import type { Quality } from '../state/store';

const HEIGHT: Record<TreeKind, number> = { palm: 11, broadleaf: 10, pine: 12, bush: 1.8 };

export function createTreeLab(): void {
  const q = new URLSearchParams(location.search);
  const kindParam = q.get('kind') ?? 'all', kinds = (kindParam === 'all' ? ['palm', 'broadleaf', 'pine', 'bush'] : [kindParam]) as TreeKind[];
  const quality = (['low', 'medium', 'high'].includes(q.get('quality') ?? '') ? q.get('quality') : 'high') as Quality;
  const tier = (['full', 'mid', 'low'].includes(q.get('tier') ?? '') ? q.get('tier') : quality === 'high' ? 'full' : quality === 'medium' ? 'mid' : 'low') as 'full' | 'mid' | 'low';
  const only = q.get('v') !== null ? Number(q.get('v')) : -1;
  const time = Number(q.get('time') ?? 0.5);
  document.body.innerHTML = ''; document.body.style.cssText = 'margin:0;overflow:hidden;background:#8cc4ea';
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); renderer.toneMapping = THREE.NeutralToneMapping;
  document.body.append(renderer.domElement);
  const info = document.createElement('div');
  info.style.cssText = 'position:absolute;left:10px;top:8px;color:#fff;font:12px system-ui;background:#0008;padding:4px 8px;border-radius:4px';
  document.body.append(info);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#9ccbee'); scene.fog = new THREE.Fog('#9ccbee', 80, 400);
  const sun = new THREE.DirectionalLight('#fff1d6', 2.6 + 0.4 * (1 - Math.abs(time - 0.5) * 2));
  sun.position.set(-30, 60 * (0.5 + 0.5 * Math.min(1, 2 - Math.abs(time - 0.5) * 3)), 25); scene.add(sun, new THREE.HemisphereLight('#bcd8f0', '#5a6a3a', 1.1));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: '#6f9a45', roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; scene.add(ground);
  const trees: Tree[] = [];
  const spacing = 11;
  kinds.forEach((kind, ki) => {
    for (let v = 0; v < 3; v++) {
      if (only >= 0 && v !== only) continue;
      // The forest picks the variant from the tree's x,z hash; nudge each position until the wanted variant comes up.
      let x = (only >= 0 ? 0 : v * spacing) , z = ki * spacing * 1.3;
      for (let tries = 0; tries < 400; tries++) { if (variantOf(x, z) === v) break; x += 0.1; }
      trees.push({ x, z, y: 0.1, kind, h: HEIGHT[kind], r: 0.3, w: 1 });
    }
  });
  const wind = makeWindUniforms();
  const lab = buildTreeLab(trees, quality, tier, wind);
  scene.add(lab.group);
  const cx = trees.reduce((a, t) => a + t.x, 0) / trees.length, cz = trees.reduce((a, t) => a + t.z, 0) / trees.length;
  const h = kinds.length === 1 ? HEIGHT[kinds[0]!] : 11, d = Number(q.get('d') ?? (kinds.length === 1 && only >= 0 ? 1.7 : 2.2)) * h, side = Number(q.get('side') ?? 0.3), up = Number(q.get('up') ?? 0.4);
  const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.2, 2000);
  const controls = new OrbitControls(camera, renderer.domElement);
  const span = kinds.length === 1 && only < 0 ? spacing : 0;
  camera.position.set(cx + Math.sin(side) * (d + span), h * up, cz + Math.cos(side) * (d + span));
  controls.target.set(cx, h * (kinds.length === 1 && kinds[0] === 'bush' ? 0.4 : 0.5), cz); controls.update();
  addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
  let frames = 0;
  const tick = (): void => {
    wind.uTime.value = performance.now() / 1000;
    renderer.render(scene, camera);
    frames++;
    info.textContent = `tree lab · ${kinds.join('+')} · tier ${tier} · ${renderer.info.render.triangles.toLocaleString()} triangles`;
    (window as unknown as { __islandViewer: unknown }).__islandViewer = { ready: frames > 6 };
    requestAnimationFrame(tick);
  };
  tick();
}

import { treeVariant } from './forest';
const variantOf = (x: number, z: number): number => treeVariant({ x, z }, 3);
