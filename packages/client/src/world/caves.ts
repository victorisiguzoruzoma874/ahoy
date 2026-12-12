// Island caves, client side (Development Update 01; rules and geometry live in shared/src/caves.ts).
//
//  * OUTSIDE (Update 05): every cave entrance is a large opening in a rock outcrop, sized and styled per cave (shared `mouth`):
//    a swept, displaced rock tunnel with a thick weathered skin (cave-geometry.ts), faced with fractured crag / boulder rocks
//    (rock-geometry.ts) under the procedural rock texture (surface-detail.ts), stalactite fangs and roots at the lip, ferns.
//  * INSIDE: the interior (a detached space, see shared caves.ts) is built from the shared depth / floor / roof functions the
//    server walks on: one finely displaced, textured rock shell with strata and flowstone, real speleothems (stalactites,
//    stalagmites, columns), wall boulders and rubble, pools with rims, lanterns, chests, the sword, bats and crabs.
//    Built lazily the first time you go in, and shown only while you are in it: the rest of the world is hidden and the
//    lighting (fog, a torch that follows you, a daylight glow at the mouth) is set for a cave that stays readable.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  allCaves, caveAt, caveDepth, caveFloorY, caveRoofY, creaturePose, groundY, hash, noise2,
  type CaveContainer, type CaveCreature, type CaveDef,
} from '@ahoy/shared';
import { getQuestWorld } from './quest-world';
import { ROCK_STYLES, fbm3, realisticRock } from './rock-geometry';
import { applySurfaceDetail } from './surface-detail';
import { buildMouthShell, columnGeometry, fernGeometry, speleothemGeometry, vineGeometry } from './cave-geometry';
import type { Quality } from '../state/store';

const sm = (a: number, b: number, v: number): number => THREE.MathUtils.smoothstep(v, a, b);
const TORCH_COLOR = 0xffc98a;

function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d')!, grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.35, 'rgba(255,255,255,0.45)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

interface Interior {
  cave: CaveDef; group: THREE.Group;
  chests: { c: CaveContainer; root: THREE.Object3D; lid?: THREE.Object3D; glint?: THREE.Sprite; sword?: boolean }[];
  creatures: { c: CaveCreature; root: THREE.Group; wings?: THREE.Object3D[]; flee: THREE.Vector2; legs?: THREE.Object3D[] }[];
  water: THREE.Mesh | null; lanterns: THREE.Vector3[]; glows: THREE.Sprite[];
}

export interface CaveFrame { t: number; dt: number; camera: THREE.PerspectiveCamera; own: { x: number; y: number; z: number } | null }

export class CaveLayer {
  /** Outside part: all entrances. */
  readonly outer = new THREE.Group();
  /** Inside part: the interiors (each built on first visit). */
  readonly inner = new THREE.Group();
  /** The cave the local player is in, or null. */
  current: CaveDef | null = null;
  private interiors = new Map<string, Interior>();
  private tex = glowTexture();
  private ambient = new THREE.AmbientLight(0x6a6c80, 0.9);
  private torch = new THREE.PointLight(TORCH_COLOR, 11, 18, 1.7);
  private mouth = new THREE.PointLight(0xd8ecff, 12, 18, 1.8);
  private lantern = [new THREE.PointLight(0xffa24a, 7, 11, 1.8), new THREE.PointLight(0xffa24a, 7, 11, 1.8)];
  private hidden = new Map<THREE.Object3D, boolean>();
  private fade = document.createElement('div');
  private fadeStart = -1e9;
  private savedEnv = 0.45;
  private wasIn = false;

  private quality: () => Quality;

  constructor(private scene: THREE.Scene, quality: () => Quality = () => 'medium') {
    this.quality = quality;
    this.outer.name = 'caves-outer'; this.inner.name = 'caves-inner'; this.inner.visible = false;
    this.buildEntrances();
    for (const l of [this.ambient, this.torch, this.mouth, ...this.lantern]) { l.visible = false; this.inner.add(l); }
    scene.add(this.outer, this.inner);
    Object.assign(this.fade.style, { position: 'fixed', inset: '0', background: '#000', opacity: '0', pointerEvents: 'none', zIndex: '5', transition: 'none' } satisfies Partial<CSSStyleDeclaration>);
    document.body.appendChild(this.fade);
  }

  /** Cross-fade when the server says you went in or out. */
  flash(): void { this.fadeStart = performance.now(); this.fade.style.opacity = '1'; }

  // ───────── Entrances (on the islands) ─────────

  /** Rock material for everything of the caves: the island rock's look (vertex colours + the procedural rock texture). */
  private rockMaterial(side: THREE.Side = THREE.FrontSide, kind: 'rock' | 'cave' = 'rock'): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side });
    applySurfaceDetail(m, kind, this.quality());
    return m;
  }

  private buildEntrances(): void {
    const caves = allCaves();
    if (!caves.length) return;
    const q = this.quality();
    // 1. The tunnel and its outer skin, one merged mesh for every entrance.
    const shells = caves.map(c => buildMouthShell(c));
    const shell = new THREE.Mesh(mergeGeometries(shells)!, this.rockMaterial(THREE.DoubleSide));
    shells.forEach(g => g.dispose());
    shell.frustumCulled = false; shell.castShadow = true; shell.receiveShadow = true; shell.userData.skipAutoShadow = true; shell.name = 'cave-entrances';
    this.outer.add(shell);
    // 2. The face: fractured rocks (the same generator as the island rocks), instanced per shape.
    const detail = q === 'low' ? 1 : 0;
    const styles = { crag: { ...ROCK_STYLES.crag, detail: 3 - detail }, boulder: { ...ROCK_STYLES.boulder, detail: 3 - detail }, rock: ROCK_STYLES.rock, pebble: ROCK_STYLES.pebble };
    const seeds = [301, 313, 337];
    const buckets = new Map<string, { kind: keyof typeof styles; variant: number; items: THREE.Matrix4[]; colors: THREE.Color[] }>();
    const lo = new THREE.Color('#6a645a'), hi = new THREE.Color('#a8a295');
    const e = new THREE.Euler(), qn = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    for (const c of caves) {
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
      for (const r of c.mouth.rocks) {
        const x = c.x + r.u * cy + r.w * sy, z = c.z - r.u * sy + r.w * cy;
        const h = Math.min(r.h, 2.6 * r.r + 1.2), syc = h / 1.5;
        const bottom = r.lift > 1 ? c.padY + r.lift : Math.min(c.padY + r.lift, groundY(x, z) - 0.4);
        e.set(0, r.yaw, 0); qn.setFromEuler(e); sc.set(r.r, syc, r.r * (0.8 + 0.4 * ((r.tone * 7.3) % 1)));
        ps.set(x, bottom + 0.5 * syc, z);
        const key = `${r.kind}${r.variant}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, b = { kind: r.kind, variant: r.variant, items: [], colors: [] });
        b.items.push(new THREE.Matrix4().compose(ps, qn, sc));
        b.colors.push(new THREE.Color().lerpColors(lo, hi, r.tone));
      }
    }
    const faceMat = this.rockMaterial();
    for (const b of buckets.values()) {
      const geo = realisticRock(seeds[b.variant]! + (b.kind === 'crag' ? 0 : b.kind === 'boulder' ? 40 : b.kind === 'rock' ? 80 : 120), styles[b.kind]);
      const mesh = new THREE.InstancedMesh(geo, faceMat, b.items.length);
      b.items.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, b.colors[i]!); });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.skipAutoShadow = true; mesh.name = `cave-face-${b.kind}`;
      this.outer.add(mesh);
    }
    // 3. Lip: stalactite fangs, hanging roots, ferns.
    this.buildLip(caves);
  }

  /** Roof height (above the pad) of a mouth at local (u, w): the arch of the opening, lowered toward the back. */
  private roofAt(c: CaveDef, u: number, w: number): number {
    const m = c.mouth, a = Math.min(0.999, Math.abs(u) / m.halfW), f = Math.min(1, Math.max(0, -w / m.depth));
    return m.height * (1 - 0.4 * sm(0.3, 1, f)) * Math.pow(1 - Math.pow(a, m.exp), 1 / m.exp);
  }

  private buildLip(caves: CaveDef[]): void {
    const tite = new THREE.InstancedMesh(speleothemGeometry(11, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), caves.length * 14);
    const fern = fernGeometry(), vine = vineGeometry();
    const ferns: THREE.Matrix4[] = [], vines: THREE.Matrix4[] = [];
    const m4 = new THREE.Matrix4(), qn = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    let n = 0;
    for (const c of caves) {
      const m = c.mouth, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
      const at = (u: number, w: number): [number, number] => [c.x + u * cy + w * sy, c.z - u * sy + w * cy];
      for (let i = 0; i < 14; i++) {
        const u = (hash(i, 7, c.seed) - 0.5) * 1.7 * m.halfW, w = -0.4 - hash(i, 8, c.seed) * Math.min(6, m.depth * 0.6);
        const roof = this.roofAt(c, u, w);
        if (roof < 1.2) { tite.setMatrixAt(n++, m4.makeScale(0, 0, 0)); continue; }
        const [x, z] = at(u, w), wd = 0.35 + hash(i, 9, c.seed) * 0.5, len = 0.9 + hash(i, 10, c.seed) * 1.5 * (m.height / 6);
        ps.set(x, c.padY + roof + 0.7, z); sc.set(wd, len, wd); tite.setMatrixAt(n++, m4.compose(ps, flip, sc));
      }
      for (const u of m.vines) {
        const roof = this.roofAt(c, u, -0.35), [x, z] = at(u, -0.35 + (hash(u * 10 | 0, 3, c.seed) - 0.5) * 0.4);
        ps.set(x, c.padY + roof - 0.1, z); sc.set(0.7 + hash(u * 10 | 0, 4, c.seed), 1.3 + hash(u * 10 | 0, 5, c.seed) * 2.4, 0.7 + hash(u * 10 | 0, 6, c.seed)); vines.push(new THREE.Matrix4().compose(ps, qn.identity(), sc));
      }
      for (const f of m.ferns) {
        const [x, z] = at(f.u, f.w);
        ps.set(x, groundY(x, z) - 0.05, z); sc.setScalar(f.s * (0.7 + hash(f.u * 9 | 0, 1, c.seed) * 0.8));
        ferns.push(new THREE.Matrix4().compose(ps, qn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(f.w * 9 | 0, 2, c.seed) * 6.28), sc));
      }
    }
    tite.count = n; tite.instanceMatrix.needsUpdate = true; tite.frustumCulled = false; tite.userData.skipAutoShadow = true; this.outer.add(tite);
    const mk = (geo: THREE.BufferGeometry, list: THREE.Matrix4[], mat: THREE.Material): void => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.frustumCulled = false; mesh.userData.skipAutoShadow = true; this.outer.add(mesh);
    };
    mk(fern, ferns, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    mk(vine, vines, new THREE.MeshLambertMaterial({ vertexColors: true }));
  }

  // ───────── Interiors ─────────

  private interior(c: CaveDef): Interior {
    let it = this.interiors.get(c.id);
    if (it) return it;
    const group = new THREE.Group(); group.name = `cave:${c.id}`; group.visible = false;
    it = { cave: c, group, chests: [], creatures: [], water: null, lanterns: [], glows: [] };
    this.buildShell(it);
    this.buildFormations(it);
    this.buildDecor(it);
    this.buildContainers(it);
    this.buildCreatures(it);
    this.inner.add(group);
    this.interiors.set(c.id, it);
    return it;
  }

  private buildShell(it: Interior): void {
    const c = it.cave, { x0, z0, x1, z1 } = c.bounds, q = this.quality();
    const STEP = q === 'low' ? 0.75 : q === 'medium' ? 0.55 : 0.45, sd = c.seed;
    const nx = Math.ceil((x1 - x0) / STEP) + 1, nz = Math.ceil((z1 - z0) / STEP) + 1, N = nx * nz;
    const pos = new Float32Array(N * 2 * 3), dep = new Float32Array(N), fl = new Float32Array(N), rf = new Float32Array(N);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + i * STEP, z = z0 + j * STEP, k = j * nx + i;
      const { d } = caveDepth(c, x, z);
      dep[k] = d;
      let fy = caveFloorY(c, x, z), ry = caveRoofY(c, x, z);
      // Real rock is never smooth: gentle undulation underfoot (the walk height is unchanged where you stand), heavy
      // lumps and ledges where the floor climbs into the wall, a rough roof with stepped beds.
      const wallW = 1 - sm(-0.3, 0.45, d);
      fy += (fbm3(x * 0.9, 1, z * 0.9, sd + 3, 3) - 0.5) * 0.09 * (1 - wallW) + (fbm3(x * 0.55, fy * 0.55, z * 0.55, sd + 5, 4) - 0.5) * 1.3 * wallW;
      ry += (fbm3(x * 0.5, ry * 0.5, z * 0.5, sd + 7, 4) - 0.5) * 0.9 + Math.sin(ry * 3.2 + fbm3(x * 0.4, 0, z * 0.4, sd + 9, 2) * 5) * 0.06;
      if (ry < fy + 0.15) ry = fy + 0.15;
      fl[k] = fy; rf[k] = ry;
      pos.set([x, fy, z], k * 3); pos.set([x, ry, z], (N + k) * 3);
    }
    const idx: number[] = [];
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, cc = a + nx, d = cc + 1;
      if (Math.max(dep[a]!, dep[b]!, dep[cc]!, dep[d]!) < -1.9) continue;
      idx.push(a, cc, b, b, cc, d);                       // floor, facing up
      idx.push(N + a, N + b, N + cc, N + b, N + d, N + cc); // roof, facing down
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    // Colour: strata and mineral veins, flowstone streaks down the walls, damp and algae by the water, occlusion in the
    // corners where wall meets floor and roof, daylight tint at the mouth.
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute, col = new Float32Array(N * 2 * 3);
    const mouth = c.nodes[0]!, t = new THREE.Color(), warm = new THREE.Color('#c4b48e'), STREAK = new THREE.Color('#b3a584'), ALGAE = new THREE.Color('#3f5a3a'), SILT = new THREE.Color('#463d33');
    const floorBase = new THREE.Color('#857d6e'), wallBase = new THREE.Color('#948c7a'), roofBase = new THREE.Color('#726e66');
    for (let L = 0; L < 2; L++) for (let k = 0; k < N; k++) {
      const v = L * N + k, x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!, d = dep[k]!;
      const wallness = 1 - sm(0.2, 1.5, d) * (L === 0 ? 1 : 0.75);          // on the walls (both layers reach them)
      const ny = nor.getY(v) * (L === 0 ? 1 : -1);
      const vein = fbm3(x * 0.9, y * 1.8, z * 0.9, sd + 51, 3);
      const band = Math.sin(y * 4.4 + fbm3(x * 0.3, y * 0.3, z * 0.3, sd + 57, 2) * 6) * 0.5 + 0.5;
      t.copy(L === 0 ? floorBase : roofBase).lerp(wallBase, wallness * 0.8).multiplyScalar(0.72 + vein * 0.5 + (band - 0.5) * 0.14 * wallness);
      // Flowstone: pale vertical drip streaks (stretched noise) on the walls and under the roof.
      const streak = fbm3(x * 2.4, y * 0.28, z * 2.4, sd + 61, 3);
      t.lerp(STREAK, sm(0.56, 0.72, streak) * Math.max(wallness, L === 1 ? 0.5 : 0) * 0.5);
      if (L === 0) {
        // Silt in the low places, damp and algae by the water.
        t.lerp(SILT, sm(0.55, 0.3, fbm3(x * 0.4, 0, z * 0.4, sd + 71, 3)) * (1 - wallness) * 0.5);
        if (c.pool) {
          const wet = Math.max(0, 1 - Math.hypot(x - c.pool.x, z - c.pool.z) / (c.pool.r + 2.6));
          t.multiplyScalar(1 - wet * 0.38); t.lerp(ALGAE, wet * wet * sm(0.4, 0.62, fbm3(x * 0.8, 0, z * 0.8, sd + 73, 2)) * 0.6);
        }
      }
      // Occlusion: darker where the wall meets floor/roof, deeper into the narrow reaches.
      t.multiplyScalar(THREE.MathUtils.lerp(0.62, 1, sm(-0.9, 1.7, d)) * (0.9 + 0.1 * ny));
      t.lerp(warm, Math.exp(-Math.hypot(x - mouth.x, z - mouth.z) / 7) * (L === 0 ? 0.3 : 0.2));
      col[v * 3] = t.r; col[v * 3 + 1] = t.g; col[v * 3 + 2] = t.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mesh = new THREE.Mesh(geo, this.rockMaterial(THREE.DoubleSide, 'cave'));
    mesh.frustumCulled = false; mesh.userData.skipAutoShadow = true;
    it.group.add(mesh);
    // Pool: a glassy teal sheet just under the lip of its basin, with a rim of wet stones.
    if (c.pool) {
      const w = new THREE.Mesh(new THREE.CircleGeometry(c.pool.r * 1.08, 28), new THREE.MeshPhongMaterial({ color: 0x2f8a96, transparent: true, opacity: 0.72, shininess: 90, specular: 0x9fe3ee, emissive: 0x0a2a30 }));
      w.rotation.x = -Math.PI / 2; w.position.set(c.pool.x, c.pool.waterY, c.pool.z); w.userData.skipAutoShadow = true;
      it.group.add(w); it.water = w;
    }
    // Daylight at the mouth: a hazy glow where the passage meets the outside.
    const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0xfff1d0, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    g.scale.set(5.5, 5.5, 1); g.position.set(mouth.x, caveFloorY(c, mouth.x, mouth.z) + 1.4, mouth.z - 0.3);
    it.group.add(g); it.glows.push(g);
  }

  /** Stalactites, stalagmites, columns, wall boulders, rubble and pool stones, placed by the shared depth field so they never block the way. */
  private buildFormations(it: Interior): void {
    const c = it.cave, { x0, z0, x1, z1 } = c.bounds, sd = c.seed;
    type P = [number, number, number];
    const spots = { tite: [] as P[], mite: [] as P[], col: [] as P[], wall: [] as P[], rock: [] as P[] };
    const area = (x1 - x0) * (z1 - z0);
    const tries = Math.min(4200, Math.round(area * 0.9));
    for (let k = 0; k < tries; k++) {
      const x = x0 + hash(k, 1, sd) * (x1 - x0), z = z0 + hash(k, 2, sd) * (z1 - z0);
      const { d } = caveDepth(c, x, z);
      if (d < -0.9) continue;
      const near = Math.hypot(x - c.nodes[0]!.x, z - c.nodes[0]!.z) < 5 || Math.hypot(x - c.spawn.x, z - c.spawn.z) < 2.4;
      const roll = hash(k, 3, sd), r = hash(k, 4, sd);
      const gap = caveRoofY(c, x, z) - caveFloorY(c, x, z);
      if (d < 0.1) { if (roll < 0.34 && !near) spots.wall.push([x, z, r]); continue; }           // right at the wall: boulders half sunk in it
      if (roll < 0.4) spots.tite.push([x, z, r]);
      else if (roll < 0.5 && d > 0.95 && d < 1.7 && gap < 5.2 && gap > 1.8 && !near && spots.col.length < 8) spots.col.push([x, z, r]);   // wall-hugging columns
      else if (roll < 0.62 && d > 1.15 && d < 3.6 && !near) spots.mite.push([x, z, r]);           // along the sides, clear of the path's centre
      else if (roll < 0.92 && !near) spots.rock.push([x, z, r]);
    }
    const m4 = new THREE.Matrix4(), qn = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    const flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI), yaw = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], colors?: THREE.Color[]): void => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((m, i) => { mesh.setMatrixAt(i, m); if (colors) mesh.setColorAt(i, colors[i]!); });
      mesh.frustumCulled = false; mesh.userData.skipAutoShadow = true;
      it.group.add(mesh);
    };
    const limestone = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
    // Speleothems: three shapes each, so no two neighbours are twins.
    const tites: THREE.Matrix4[][] = [[], [], []], mites: THREE.Matrix4[][] = [[], [], []], cols: THREE.Matrix4[] = [];
    for (const [x, z, r] of spots.tite) {
      const ry = caveRoofY(c, x, z), gap = ry - caveFloorY(c, x, z);
      const h = 0.35 + Math.pow(r, 1.8) * Math.min(3.4, gap * 0.34), w = 0.5 + r * 0.8;
      ps.set(x, ry + 0.25, z); sc.set(w, h, w); qn.copy(flip).premultiply(yaw.setFromAxisAngle(up, r * 40));
      tites[Math.floor(r * 3.99) % 3]!.push(m4.clone().compose(ps, qn, sc));
    }
    for (const [x, z, r] of spots.mite) {
      const h = 0.3 + Math.pow(r, 1.6) * 1.6, w = 0.55 + r * 0.9;
      ps.set(x, caveFloorY(c, x, z) - 0.12, z); sc.set(w, h, w); qn.setFromAxisAngle(up, r * 30);
      mites[Math.floor(r * 5.1) % 3]!.push(m4.clone().compose(ps, qn, sc));
    }
    for (const [x, z, r] of spots.col) {
      const fy = caveFloorY(c, x, z), ry = caveRoofY(c, x, z), w = 0.4 + r * 0.3;
      ps.set(x, fy - 0.2, z); sc.set(w, ry - fy + 0.45, w); qn.setFromAxisAngle(up, r * 20);
      cols.push(m4.clone().compose(ps, qn, sc));
    }
    for (let v = 0; v < 3; v++) { mk(speleothemGeometry(sd % 97 + v * 13, false), limestone, tites[v]!); mk(speleothemGeometry(sd % 89 + v * 17 + 3, true), limestone, mites[v]!); }
    mk(columnGeometry(sd % 53), limestone, cols);
    // Rocks: the same fractured generator as the island rocks. Wall boulders swell out of the walls; rubble litters the floor;
    // a ring of stones rims the pool.
    const rockMat = this.rockMaterial(), cave = new THREE.Color('#8a8478'), dark = new THREE.Color('#5a554d'), col = new THREE.Color();
    const boulders: THREE.Matrix4[][] = [[], []], boulderCol: THREE.Color[][] = [[], []], rubble: THREE.Matrix4[][] = [[], []], rubbleCol: THREE.Color[][] = [[], []];
    for (const [x, z, r] of spots.wall) {
      const s = 0.7 + r * 1.2, fy = caveFloorY(c, x, z);
      e.set(r * 0.4, r * 40, r * 0.3); qn.setFromEuler(e); ps.set(x, fy + s * 0.15, z); sc.set(s, s * 0.9, s * (0.8 + r * 0.5));
      const b = r < 0.5 ? 0 : 1; boulders[b]!.push(m4.clone().compose(ps, qn, sc)); boulderCol[b]!.push(col.clone().lerpColors(dark, cave, hash(Math.floor(x * 7), Math.floor(z * 7), sd)));
    }
    spots.rock.forEach(([x, z, r], i) => {
      const s = 0.1 + Math.pow(r, 2) * 0.5, b = i % 2;
      e.set(r * 5, r * 9, r * 3); qn.setFromEuler(e); ps.set(x, caveFloorY(c, x, z) + s * 0.1, z); sc.set(s, s * 0.7, s * 1.1);
      rubble[b]!.push(m4.clone().compose(ps, qn, sc)); rubbleCol[b]!.push(col.clone().lerpColors(dark, cave, r));
    });
    if (c.pool) {
      const n = 14 + Math.round(c.pool.r * 2);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + hash(i, 5, sd) * 0.3, rr = c.pool.r * (0.98 + hash(i, 6, sd) * 0.25), x = c.pool.x + Math.cos(a) * rr, z = c.pool.z + Math.sin(a) * rr;
        if (caveDepth(c, x, z).d < 0.7) continue;
        const s = 0.16 + hash(i, 7, sd) * 0.3;
        e.set(hash(i, 8, sd), a, 0); qn.setFromEuler(e); ps.set(x, caveFloorY(c, x, z) + s * 0.12, z); sc.set(s * 1.2, s * 0.65, s);
        rubble[i % 2]!.push(m4.clone().compose(ps, qn, sc)); rubbleCol[i % 2]!.push(col.clone().lerpColors(dark, cave, 0.2 + hash(i, 9, sd) * 0.4));
      }
    }
    const rubbleStyles = [ROCK_STYLES.pebble, ROCK_STYLES.rock], boulderStyles = [ROCK_STYLES.rock, { ...ROCK_STYLES.boulder, detail: this.quality() === 'low' ? 2 : 3 }];
    for (let b = 0; b < 2; b++) {
      mk(realisticRock(sd % 211 + b * 31 + 400, boulderStyles[b]!), rockMat, boulders[b]!, boulderCol[b]!);
      mk(realisticRock(sd % 173 + b * 29 + 460, rubbleStyles[b]!), rockMat, rubble[b]!, rubbleCol[b]!);
    }
  }

  private buildDecor(it: Interior): void {
    const c = it.cave;
    const lit = (x: number, y: number, z: number): void => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0xffb35a, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
      s.scale.set(2.1, 2.1, 1); s.position.set(x, y, z); it.group.add(s); it.glows.push(s);
    };
    for (const d of c.decor) {
      const y = caveFloorY(c, d.x, d.z), g = new THREE.Group();
      g.position.set(d.x, y, d.z); g.rotation.y = d.yaw;
      switch (d.kind) {
        case 'lantern': {
          const body = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.3, 6), new THREE.MeshLambertMaterial({ color: 0x2c2a26, emissive: 0xffa040, emissiveIntensity: 0.9 }));
          body.position.y = 0.25; g.add(body);
          const cap = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.12, 6), new THREE.MeshLambertMaterial({ color: 0x1c1a17 })); cap.position.y = 0.47; g.add(cap);
          lit(d.x, y + 0.35, d.z); it.lanterns.push(new THREE.Vector3(d.x, y + 0.6, d.z));
          break;
        }
        case 'bones': {
          const mat = new THREE.MeshLambertMaterial({ color: 0xd9d2bd });
          for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.5 + i * 0.1, 5), mat); b.rotation.set(Math.PI / 2, 0, i * 0.8); b.position.set(Math.cos(i * 1.7) * 0.25, 0.05, Math.sin(i * 1.7) * 0.25); g.add(b); }
          break;
        }
        case 'skull': {
          const sk = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshLambertMaterial({ color: 0xe0dac6 })); sk.scale.set(1, 0.9, 1.1); sk.position.y = 0.12; g.add(sk);
          break;
        }
        case 'crate': {
          const b = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.6, 0.7), new THREE.MeshLambertMaterial({ color: 0x6d5236 })); b.position.y = 0.3; g.add(b);
          break;
        }
        case 'barrel': {
          const b = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.3, 0.75, 9), new THREE.MeshLambertMaterial({ color: 0x5c4630 })); b.position.y = 0.38; g.add(b);
          const band = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.025, 4, 12), new THREE.MeshLambertMaterial({ color: 0x2b2824 })); band.rotation.x = Math.PI / 2; band.position.y = 0.5; g.add(band);
          break;
        }
        case 'moss': {
          // Glowing cave moss: pale cyan-green clumps that also light the floor around them.
          for (let i = 0; i < 6; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(0.18 + i * 0.02, 6, 5), new THREE.MeshLambertMaterial({ color: 0x3f8f6a, emissive: 0x2fd49a, emissiveIntensity: 0.85 })); m.scale.y = 0.45; m.position.set(Math.cos(i * 2.1) * 0.5, 0.06, Math.sin(i * 2.1) * 0.5); g.add(m); }
          const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0x38e0a8, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending }));
          s.scale.set(3, 3, 1); s.position.y = 0.3; g.add(s);
          break;
        }
      }
      it.group.add(g);
    }
  }

  private buildContainers(it: Interior): void {
    const c = it.cave;
    for (const k of c.containers) {
      const root = new THREE.Group(); const y = caveFloorY(c, k.x, k.z);
      root.position.set(k.x, y, k.z); root.rotation.y = hash(k.x | 0, k.z | 0, c.seed) * 6.28;
      let lid: THREE.Object3D | undefined, glint: THREE.Sprite | undefined;
      if (k.tier === 'sword') {
        // A flat slab ringed with stacked stones; the blade wedged upright between them, rust-red and pitted.
        const stone = new THREE.MeshLambertMaterial({ color: 0x6f685c, flatShading: true });
        const slab = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.05, 0.22, 8), stone); slab.position.y = 0.11; root.add(slab);
        for (let i = 0; i < 6; i++) { const a = i * 1.05, r = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2 + (i % 3) * 0.06, 0), stone); r.position.set(Math.cos(a) * 0.75, 0.3 + (i % 2) * 0.12, Math.sin(a) * 0.75); r.rotation.set(i, i * 2, 0); root.add(r); }
        const rust = new THREE.MeshLambertMaterial({ color: 0x8a4a22, flatShading: true }), dark = new THREE.MeshLambertMaterial({ color: 0x4a2a16 });
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.0, 0.025), rust); blade.position.y = 0.95; root.add(blade);
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.0636, 0.16, 4), rust); tip.rotation.y = Math.PI / 4; tip.scale.set(1, 1, 0.3); tip.position.y = 1.53; root.add(tip);
        const guard = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.05, 0.06), dark); guard.position.y = 0.43; root.add(guard);
        const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.22, 6), new THREE.MeshLambertMaterial({ color: 0x2a1c12 })); grip.position.y = 0.3; root.add(grip);
        for (let i = 0; i < 4; i++) { const pit = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.03), dark); pit.position.set((i % 2 - 0.5) * 0.06, 0.7 + i * 0.18, 0.015); root.add(pit); }
        root.rotation.y = 0; root.rotation.z = 0.06;
        glint = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0xffd9a0, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
        glint.scale.set(2.2, 2.2, 1); glint.position.y = 0.9; root.add(glint);
      } else if (k.kind === 'chest') {
        const wood = new THREE.MeshLambertMaterial({ color: 0x6b4a2b }), iron = new THREE.MeshLambertMaterial({ color: 0x2e2b27 }), gold = new THREE.MeshLambertMaterial({ color: 0xc89b2a, emissive: 0x4a3606 });
        const base = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.45, 0.62), wood); base.position.y = 0.23; root.add(base);
        const lidPivot = new THREE.Group(); lidPivot.position.set(0, 0.46, -0.3);
        const lidMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 1.0, 10, 1, false, 0, Math.PI), wood); lidMesh.rotation.z = Math.PI / 2; lidMesh.rotation.y = Math.PI / 2; lidMesh.position.set(0, 0, 0.3);
        lidMesh.rotation.set(0, 0, Math.PI / 2); lidMesh.scale.set(1, 1, 1);
        lidPivot.add(lidMesh); root.add(lidPivot); lid = lidPivot;
        for (const x of [-0.32, 0.32]) { const band = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.5, 0.66), iron); band.position.set(x, 0.24, 0); root.add(band); }
        const lock = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 0.05), gold); lock.position.set(0, 0.42, 0.33); root.add(lock);
        const coins = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.38, 0.1, 8), gold); coins.position.set(0, 0.42, 0); coins.visible = false; coins.name = 'coins'; root.add(coins);
        glint = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0xffd36a, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending }));
        glint.scale.set(1.6, 1.6, 1); glint.position.y = 0.55; root.add(glint);
      } else if (k.kind === 'barrel') {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.32, 0.8, 10), new THREE.MeshLambertMaterial({ color: 0x5c4630 })); b.position.y = 0.4; root.add(b);
        for (const yy of [0.2, 0.62]) { const band = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.025, 4, 12), new THREE.MeshLambertMaterial({ color: 0x2b2824 })); band.rotation.x = Math.PI / 2; band.position.y = yy; root.add(band); }
      } else {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.6, 0.7), new THREE.MeshLambertMaterial({ color: 0x765a3a })); b.position.y = 0.3; root.add(b);
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.87, 0.06, 0.72), new THREE.MeshLambertMaterial({ color: 0x4b3924 })); slat.position.y = 0.3; root.add(slat);
        root.rotation.y += 0.4;
      }
      it.group.add(root);
      it.chests.push({ c: k, root, lid, glint, sword: k.tier === 'sword' });
    }
  }

  private buildCreatures(it: Interior): void {
    for (const cr of it.cave.creatures) {
      const root = new THREE.Group();
      if (cr.kind === 'bat') {
        const dark = new THREE.MeshLambertMaterial({ color: 0x2a2227, side: THREE.DoubleSide });
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 5), dark); body.scale.set(1, 0.9, 1.5); root.add(body);
        const wings: THREE.Object3D[] = [];
        for (const s of [-1, 1]) {
          const pivot = new THREE.Group(); pivot.position.set(s * 0.05, 0.02, 0);
          const w = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.2), dark); w.rotation.x = -Math.PI / 2; w.position.x = s * 0.17; pivot.add(w);
          root.add(pivot); wings.push(pivot);
        }
        const ears = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.08, 4), dark); ears.position.set(0, 0.08, 0.1); root.add(ears);
        it.creatures.push({ c: cr, root, wings, flee: new THREE.Vector2() });
      } else {
        const shell = new THREE.MeshLambertMaterial({ color: 0xc4532c }), legMat = new THREE.MeshLambertMaterial({ color: 0x9c3e22 });
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), shell); body.scale.set(1.15, 0.5, 0.85); body.position.y = 0.12; root.add(body);
        for (const s of [-1, 1]) { const claw = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 5), shell); claw.scale.set(1, 0.7, 1.3); claw.position.set(s * 0.26, 0.14, 0.2); root.add(claw); }
        for (const s of [-1, 1]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(0.025, 4, 4), new THREE.MeshBasicMaterial({ color: 0x111111 })); eye.position.set(s * 0.07, 0.24, 0.14); root.add(eye); }
        const legs: THREE.Object3D[] = [];
        for (const s of [-1, 1]) for (let i = 0; i < 3; i++) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.02, 0.02), legMat); l.position.set(s * 0.26, 0.05, -0.08 + i * 0.08); l.rotation.z = s * 0.4; root.add(l); legs.push(l); }
        it.creatures.push({ c: cr, root, flee: new THREE.Vector2(), legs });
      }
      it.group.add(root);
    }
  }

  // ───────── Per frame ─────────

  /** Keep the camera inside the open space of the cave (never inside the rock, where the island would show through). */
  clampCamera(camera: THREE.Camera, own: { x: number; y: number; z: number }): void {
    const c = this.current; if (!c) return;
    const p = camera.position;
    if (caveDepth(c, p.x, p.z).d < 1.2) {
      // Pull the camera back toward the player along the line until it is inside.
      let lo = 0, hi = 1;
      for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; const x = own.x + (p.x - own.x) * m, z = own.z + (p.z - own.z) * m; if (caveDepth(c, x, z).d >= 1.2) lo = m; else hi = m; }
      p.x = own.x + (p.x - own.x) * lo; p.z = own.z + (p.z - own.z) * lo;
    }
    const roof = caveRoofY(c, p.x, p.z) - 0.6, floor = caveFloorY(c, p.x, p.z) + 0.35;
    p.y = Math.max(floor, Math.min(roof, p.y));
  }

  /** Called every frame after the atmosphere update and before the render. Returns true while you are inside a cave. */
  update(f: CaveFrame): boolean {
    const c = f.own ? caveAt(f.own.x, f.own.z) : null;
    this.current = c;
    { const k = Math.max(0, 1 - (performance.now() - this.fadeStart) / 650); this.fade.style.opacity = k > 0 ? String(k * k) : '0'; }   // real time: independent of the frame rate
    if (!c) { if (this.wasIn) this.leave(); return false; }
    if (!this.wasIn) { this.wasIn = true; this.savedEnv = this.scene.environmentIntensity; }
    const it = this.interior(c);
    for (const i of this.interiors.values()) i.group.visible = i === it;
    this.inner.visible = true;
    this.hideWorld();
    this.light(f, it);
    this.animate(f, it);
    return true;
  }

  private hideWorld(): void {
    for (const o of this.scene.children) {
      if (o === this.inner || (o as THREE.Light).isLight || o.userData.keepInCave || /enem|entit|swimmer|character|combat|player|crew|cave-keep/i.test(o.name)) continue;
      if (!this.hidden.has(o)) this.hidden.set(o, o.visible);
      o.visible = false;
    }
  }
  private leave(): void {
    this.wasIn = false;
    for (const [o, v] of this.hidden) o.visible = v;
    this.hidden.clear();
    this.inner.visible = false;
    for (const l of [this.ambient, this.torch, this.mouth, ...this.lantern]) l.visible = false;
    this.scene.environmentIntensity = this.savedEnv;
    for (const i of this.interiors.values()) i.group.visible = false;
  }

  private light(f: CaveFrame, it: Interior): void {
    const sc = this.scene, c = it.cave;
    for (const o of sc.children) if ((o as THREE.Light).isLight && !this.inner.children.includes(o)) o.visible = false;   // the sun means nothing down here
    if (sc.fog) { const fog = sc.fog as THREE.Fog; fog.color.set(0x14110f); fog.near = 6; fog.far = 46; }
    if (sc.background instanceof THREE.Color) sc.background.set(0x0b0a09); else sc.background = new THREE.Color(0x0b0a09);
    sc.environmentIntensity = 0.12;
    this.ambient.visible = this.torch.visible = this.mouth.visible = true;
    const own = f.own!;
    this.torch.position.set(own.x, own.y + 1.9, own.z);
    const m = c.nodes[0]!;
    this.mouth.position.set(m.x, caveFloorY(c, m.x, m.z) + 1.6, m.z + 1.2);
    // The two nearest lanterns light themselves.
    const near = [...it.lanterns].sort((a, b) => Math.hypot(a.x - own.x, a.z - own.z) - Math.hypot(b.x - own.x, b.z - own.z));
    this.lantern.forEach((l, i) => { const p = near[i]; l.visible = !!p; if (p) l.position.copy(p); });
    this.torch.intensity = 11 * (1 + Math.sin(f.t * 7.3) * 0.03 + Math.sin(f.t * 3.1) * 0.03);
  }

  private animate(f: CaveFrame, it: Interior): void {
    const own = f.own!, claimed = getQuestWorld()?.progress.claimedRewards ?? [];
    if (it.water) { (it.water.material as THREE.MeshPhongMaterial).opacity = 0.7 + Math.sin(f.t * 1.3) * 0.04; it.water.position.y = it.cave.pool!.waterY + Math.sin(f.t * 0.9) * 0.012; }
    it.glows.forEach((g, i) => { (g.material as THREE.SpriteMaterial).opacity = (i === 0 ? 0.8 : 0.7) + Math.sin(f.t * 5 + i * 2) * 0.05; });
    for (const ch of it.chests) {
      const open = claimed.includes(`container:${ch.c.id}`);
      if (ch.sword) ch.root.visible = !open;
      if (ch.lid) ch.lid.rotation.x = open ? -1.9 : 0;
      const coins = ch.root.getObjectByName('coins'); if (coins) coins.visible = open && false;
      if (ch.glint) ch.glint.visible = !open;
    }
    for (const cr of it.creatures) {
      const p = creaturePose(cr.c, f.t), y0 = caveFloorY(it.cave, p.x, p.z);
      const dx = p.x - own.x, dz = p.z - own.z, d = Math.hypot(dx, dz) || 1;
      const scare = cr.c.kind === 'bat' ? 7 : 3.4;
      const target = d < scare ? (scare - d) * (cr.c.kind === 'bat' ? 0.9 : 0.55) : 0;
      cr.flee.x += ((dx / d) * target - cr.flee.x) * Math.min(1, f.dt * 4); cr.flee.y += ((dz / d) * target - cr.flee.y) * Math.min(1, f.dt * 4);
      let x = p.x + cr.flee.x, z = p.z + cr.flee.y;
      const q = caveDepth(it.cave, x, z).d < 0.6 ? { x: p.x, z: p.z } : { x, z };
      x = q.x; z = q.z;
      const scared = target > 0.4;
      if (cr.c.kind === 'bat') {
        const lift = p.lift + (scared ? 0.5 : 0), fy = caveFloorY(it.cave, x, z), ry = caveRoofY(it.cave, x, z);
        cr.root.position.set(x, Math.min(ry - 0.35, fy + lift), z);
        cr.root.rotation.y = p.heading;
        const flap = Math.sin(f.t * (scared ? 26 : 16) + cr.c.phase * 9) * 0.9;
        cr.wings![0]!.rotation.z = flap; cr.wings![1]!.rotation.z = -flap;
      } else {
        cr.root.position.set(x, caveFloorY(it.cave, x, z) + (caveFloorY(it.cave, x, z) < y0 ? 0 : 0), z);
        cr.root.rotation.y = scared ? Math.atan2(dx, dz) : p.heading;
        const moving = p.moving || scared;
        cr.legs!.forEach((l, i) => { l.rotation.y = moving ? Math.sin(f.t * 22 + i) * 0.5 : 0; });
      }
    }
  }
}
