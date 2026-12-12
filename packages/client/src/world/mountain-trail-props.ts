// Furniture of Hushwater's mountain trail (shared hushwaterTrail): edge stones on the downhill side, a post-and-rope railing
// where the ground falls away, cairns every ~40 m, wooden steps on the steepest bits, and at the end an overlook platform with a
// railing and a signpost. Island-local coordinates; every prop is placed on groundY; deterministic (hash).
import * as THREE from 'three';
import { groundY, hash, hushwaterTrail, hushwaterTrailGeo, type IslandDef } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { ROCK_STYLES, realisticRock } from './rock-geometry';

export const SIGN_TEXT = 'Hushpeak Overlook';
const POST_H = 1.1;
const SHOULDER = 5.5;

export interface TrailProps {
  group: THREE.Group;
  wetMaterials: THREE.MeshStandardMaterial[];
  dispose(): void;
}

/** A canvas with the sign's lettering (null in Node, where there is no document). */
function signTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
  const g = cv.getContext('2d'); if (!g) return null;
  g.fillStyle = '#7a5a38'; g.fillRect(0, 0, 512, 128);
  for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(40,25,10,${0.05 + (i % 3) * 0.03})`; g.fillRect(0, 2 + i * 5 + (i % 4), 512, 1.5); }
  g.strokeStyle = '#3d2a14'; g.lineWidth = 6; g.strokeRect(5, 5, 502, 118);
  g.fillStyle = '#f1e3c0'; g.font = 'bold 54px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(SIGN_TEXT, 256, 66);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

interface Sample { x: number; z: number; y: number; tx: number; tz: number; nx: number; nz: number; down: number; drop: number; grade: number; s: number }

/** Trail samples with tangent, the normal pointing to the downhill side, how far the ground falls there, the grade and arc length. */
export function trailSamples(def: IslandDef, n = 160): { samples: Sample[]; halfW: number } {
  const tr = hushwaterTrail(def, n), pts = tr.points, halfW = tr.width / 2, out: Sample[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]!, b = pts[Math.min(pts.length - 1, i + 1)]!, p = pts[i]!;
    let tx = b.x - a.x, tz = b.z - a.z; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    if (i > 0) s += Math.hypot(p.x - pts[i - 1]!.x, p.z - pts[i - 1]!.z);
    // Which side is lower. The ledge is cut 2.3 m each side and blends back over a 9 m shoulder, so the fall-away is measured
    // at the shoulder (5.5 m across the centre line) rather than at 2.5 m, where the ground is still the ledge itself.
    const g1 = groundY(p.x - tz * SHOULDER, p.z + tx * SHOULDER), g2 = groundY(p.x + tz * SHOULDER, p.z - tx * SHOULDER);
    const sgn = g1 <= g2 ? 1 : -1;   // normal (-tz, tx) is +1
    const gy = groundY(p.x, p.z);
    const grade = i > 0 && i < pts.length - 1 ? (b.y - a.y) / Math.max(0.01, Math.hypot(b.x - a.x, b.z - a.z)) : 0;
    out.push({ x: p.x - def.x, z: p.z - def.z, y: gy, tx, tz, nx: -tz * sgn, nz: tx * sgn, down: Math.min(g1, g2), drop: gy - Math.min(g1, g2), grade, s });
  }
  return { samples: out, halfW };
}

export function buildTrailProps(def: IslandDef, quality: Quality): TrailProps {
  const group = new THREE.Group(); group.name = 'hushwater-trail';
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => { owned.push(o); return o; };
  const wet: THREE.MeshStandardMaterial[] = [];
  const mat = (color: string, rough = 0.9, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial => { const m = own(new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, ...extra })); wet.push(m); return m; };
  const low = quality === 'low';
  const { samples, halfW } = trailSamples(def, 160);
  const ox = def.x, oz = def.z;
  const gy = (x: number, z: number): number => groundY(x + ox, z + oz);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), e = new THREE.Euler(), X = new THREE.Vector3(1, 0, 0);

  // Edge stones (low rock curb) on the downhill side, and cairn stones: one instanced mesh.
  const stoneGeo = own(realisticRock(77, ROCK_STYLES.rock));
  const stoneMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 })); wet.push(stoneMat);
  const stones: { m: THREE.Matrix4; c: THREE.Color }[] = [];
  const addStone = (x: number, z: number, r: number, sy: number, seed: number, lift = 0): void => {
    e.set((hash(seed, 1, 3) - 0.5) * 0.4, hash(seed, 2, 3) * 6.28, (hash(seed, 3, 3) - 0.5) * 0.4); q.setFromEuler(e);
    P.set(x, gy(x, z) - 0.12 * r + lift, z); S.set(r * (0.9 + hash(seed, 4, 3) * 0.4), r * sy, r * (0.9 + hash(seed, 5, 3) * 0.4));
    const t = 0.75 + hash(seed, 6, 3) * 0.3;
    stones.push({ m: new THREE.Matrix4().compose(P, q, S), c: new THREE.Color(t, t * 0.98, t * 0.93) });
  };
  const steepAt = new Set<number>();
  samples.forEach((s, i) => { if (s.drop > 1.8) steepAt.add(i); });
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!, nx = samples[Math.min(i + 1, samples.length - 1)]!;
    if (s.drop < 0.6) continue;
    for (let k = 0; k < 2; k++) {
      const t = k * 0.5, x = s.x + (nx.x - s.x) * t, z = s.z + (nx.z - s.z) * t, off = halfW - 0.1 + (hash(i * 2 + k, 7, 3) - 0.5) * 0.4;
      addStone(x + s.nx * off, z + s.nz * off, 0.28 + hash(i * 2 + k, 8, 3) * 0.2, 0.7, i * 2 + k);
    }
  }
  // Cairns: every ~40 m on the uphill side.
  const cairns: { x: number; z: number; y: number }[] = [];
  let nextC = 28;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    if (s.s < nextC) continue;
    nextC += 40;
    const x = s.x - s.nx * (halfW + 0.7), z = s.z - s.nz * (halfW + 0.7);
    cairns.push({ x, z, y: gy(x, z) });
    const n = 5;
    for (let k = 0; k < n; k++) {
      const seed = 5000 + cairns.length * 10 + k, r = 0.5 * (1 - k * 0.14);
      addStone(x + (hash(seed, 1, 4) - 0.5) * 0.12, z + (hash(seed, 2, 4) - 0.5) * 0.12, r, 0.55, seed, k * 0.4 * 0.9);
    }
  }
  // Overlook platform footing stones are added below; build the stone mesh at the end.

  // Railing: posts at the downhill edge where the ground falls away steeply, ropes between them.
  const postGeo = own(new THREE.CylinderGeometry(0.06, 0.08, 1, 6)); postGeo.translate(0, 0.5, 0);
  const ropeGeo = own(new THREE.CylinderGeometry(0.025, 0.025, 1, 5)); ropeGeo.rotateZ(Math.PI / 2);
  const posts: THREE.Matrix4[] = [], ropes: THREE.Matrix4[] = [];
  const rail: { x: number; z: number; y: number }[] = [];
  const flushRail = (): void => {
    for (let i = 0; i < rail.length; i++) {
      const a = rail[i]!;
      P.set(a.x, a.y - 0.25, a.z); S.set(1, POST_H + 0.25, 1);
      q.setFromEuler(e.set(0, hash(i, a.x | 0, 6) * 6.28, 0));
      posts.push(new THREE.Matrix4().compose(P, q, S));
      const b = rail[i + 1];
      if (b) for (const h of [0.95, 0.55]) {
        const ax = a.x, ay = a.y + h - 0.02, az = a.z, bx = b.x, by = b.y + h - 0.02, bz = b.z;
        const dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.hypot(dx, dy, dz);
        const sag = 0.07;
        q.setFromUnitVectors(X, new THREE.Vector3(dx / len, dy / len, dz / len));
        P.set((ax + bx) / 2, (ay + by) / 2 - sag, (az + bz) / 2); S.set(len, 1, 1);
        ropes.push(new THREE.Matrix4().compose(P, q, S));
      }
    }
    rail.length = 0;
  };
  for (let i = 0; i < samples.length - 1; i++) {
    const s = samples[i]!;
    if (s.drop > 1.8) {
      // a post every other sample (~7 m is too wide; every sample is ~3.8 m)
      const x = s.x + s.nx * (halfW + 0.15), z = s.z + s.nz * (halfW + 0.15);
      rail.push({ x, z, y: gy(x, z) });
    } else if (rail.length) flushRail();
  }
  flushRail();

  // Wooden steps on the steepest grades: a log across the path every ~1.2 m along the grade.
  const stepGeo = own(new THREE.BoxGeometry(1, 1, 1));
  const steps: THREE.Matrix4[] = [];
  const nSteps = low ? 30 : 90;
  for (let i = 0; i < samples.length - 1 && steps.length < nSteps; i++) {
    const s = samples[i]!, b = samples[i + 1]!;
    if (s.grade < 0.135 || i % 5 !== 0) continue;      // short flights on the steepest stretches
    const len = Math.hypot(b.x - s.x, b.z - s.z), n = Math.max(1, Math.round(len / 1.4));
    for (let k = 0; k < n && steps.length < nSteps; k++) {
      const t = (k + 0.5) / n, x = s.x + (b.x - s.x) * t, z = s.z + (b.z - s.z) * t, g = gy(x, z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(s.tx, s.tz));
      P.set(x, g + 0.02, z); S.set(halfW * 1.7, 0.2, 0.34);
      steps.push(new THREE.Matrix4().compose(P, q, S));
    }
  }

  // Overlook: a stone viewing platform out past the last point, on the downhill side, railed on three sides, with the sign.
  const end = samples[samples.length - 1]!, tr = hushwaterTrailGeo(def);
  let ox2 = end.x + def.x - tr.cx, oz2 = end.z + def.z - tr.cz; const ol = Math.hypot(ox2, oz2) || 1; ox2 /= ol; oz2 /= ol;   // outward from the mountain
  const pw = 5.2, pd = 4.6, cx = end.x + ox2 * 1.7, cz = end.z + oz2 * 1.7, yaw = Math.atan2(ox2, oz2);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const loc = (a: number, b: number): { x: number; z: number } => ({ x: cx + a * cs + b * sn, z: cz - a * sn + b * cs });   // a across, b outward
  const corners = [loc(-pw / 2, -pd / 2), loc(pw / 2, -pd / 2), loc(-pw / 2, pd / 2), loc(pw / 2, pd / 2), loc(0, 0)];
  const top = end.y + 0.32;
  const minG = Math.min(...corners.map(c => gy(c.x, c.z)));
  const platH = Math.max(0.5, top - minG + 0.6);
  const platGeo = own(new THREE.BoxGeometry(pw, platH, pd));
  const platMat = mat('#8a857b', 0.95);
  const plat = new THREE.Mesh(platGeo, platMat);
  plat.position.set(cx, top - platH / 2, cz); plat.rotation.y = yaw; plat.name = 'overlook-platform'; plat.receiveShadow = true; plat.castShadow = !low;
  group.add(plat);
  // rails around the outer three sides: posts every 1.3 m, two timber rails
  const railPts: { x: number; z: number }[] = [];
  const edge = (a0: number, b0: number, a1: number, b1: number): void => { const n = Math.max(1, Math.round(Math.hypot(a1 - a0, b1 - b0) / 1.3)); for (let i = 0; i <= n; i++) railPts.push(loc(lerp(a0, a1, i / n), lerp(b0, b1, i / n))); };
  edge(-pw / 2 + 0.15, -pd / 2 + 0.6, -pw / 2 + 0.15, pd / 2 - 0.15);
  edge(-pw / 2 + 0.15, pd / 2 - 0.15, pw / 2 - 0.15, pd / 2 - 0.15);
  edge(pw / 2 - 0.15, pd / 2 - 0.15, pw / 2 - 0.15, -pd / 2 + 0.6);
  const pPosts: THREE.Matrix4[] = [];
  for (const p of railPts) { P.set(p.x, top, p.z); S.set(1.4, 1.05, 1.4); q.identity(); pPosts.push(new THREE.Matrix4().compose(P, q, S)); }
  const railBeams: THREE.Matrix4[] = [];
  for (let i = 0; i < railPts.length - 1; i++) {
    const a = railPts[i]!, b = railPts[i + 1]!;
    if (Math.hypot(b.x - a.x, b.z - a.z) > 1.6) continue;      // corner jump: no beam across
    for (const h of [1.0, 0.55]) {
      const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(dz, dx));
      P.set((a.x + b.x) / 2, top + h, (a.z + b.z) / 2); S.set(len + 0.06, 0.09, 0.07);
      railBeams.push(new THREE.Matrix4().compose(P, q, S));
    }
  }
  // sign: a post by the path onto the platform, with a board facing the walker coming up the trail
  const sp = loc(-pw / 2 + 0.2, -pd / 2 - 1.4);
  const signBase = gy(sp.x, sp.z), signTex = signTexture();
  if (signTex) own(signTex);
  const postMat = mat('#5d4129', 0.95);
  const sign = new THREE.Group(); sign.name = 'overlook-sign';
  const sPost = new THREE.Mesh(own(new THREE.BoxGeometry(0.16, 2.5, 0.16)), postMat);
  sPost.position.y = 1.05;
  const boardMat = own(new THREE.MeshStandardMaterial({ color: signTex ? '#ffffff' : '#7a5a38', map: signTex, roughness: 0.85 })); wet.push(boardMat);
  const board = new THREE.Mesh(own(new THREE.BoxGeometry(1.9, 0.5, 0.07)), boardMat);
  board.position.set(0, 1.85, 0.1); board.name = 'overlook-board';
  sign.add(sPost, board);
  sign.position.set(sp.x, signBase - 0.2, sp.z);
  // face back down the trail (toward the trail's tangent reversed)
  sign.rotation.y = Math.atan2(-end.tx, -end.tz);
  sign.userData.text = SIGN_TEXT;
  group.add(sign);

  // Instanced meshes.
  const inst = (geo: THREE.BufferGeometry, material: THREE.Material, list: THREE.Matrix4[], name: string, colors?: THREE.Color[], shadow = false): THREE.InstancedMesh | null => {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((m, i) => { im.setMatrixAt(i, m); if (colors) im.setColorAt(i, colors[i]!); });
    im.instanceMatrix.needsUpdate = true; im.name = name; im.frustumCulled = false; im.castShadow = shadow; im.receiveShadow = true;
    group.add(im);
    owned.push({ dispose: () => im.dispose() });
    return im;
  };
  inst(stoneGeo, stoneMat, stones.map(s => s.m), 'trail-stones', stones.map(s => s.c), !low);
  inst(postGeo, postMat, posts, 'trail-posts');
  inst(ropeGeo, mat('#b79c6a', 0.95), ropes, 'trail-ropes');
  inst(stepGeo, mat('#6b4c2c', 0.95), steps, 'trail-steps', undefined, !low);
  inst(postGeo, postMat, pPosts, 'overlook-posts');
  inst(stepGeo, postMat, railBeams, 'overlook-rails');
  group.userData.cairns = cairns;

  return { group, wetMaterials: wet, dispose() { for (const o of owned) o.dispose(); group.removeFromParent(); } };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
