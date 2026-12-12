// Realistic rock shapes (Update 04). A unit rock (radius ~1, flat-ish underside) built from a subdivided icosphere:
//  * fractured: a handful of random cutting planes slice the ball, leaving flat broken faces and sharp edges, the way
//    weathered stone splits along its joints, instead of a lumpy potato;
//  * weathered: multi-octave 3D noise roughens every face (fine pits and bulges);
//  * bedded: horizontal strata (alternating soft and hard layers) step the sides in and out;
//  * shaded: vertex colours carry the ambient occlusion of the shape itself (crevices and the underside darker, ridges
//    lighter) and lichen / moss on the faces that look up. The instance colour (the rock's tone) multiplies this.
// Crags (the small rocky mountains) use a tall variant: more fractures, deeper strata, vertical joints.
import * as THREE from 'three';
import { hash } from '@ahoy/shared';

/** 3D value noise in 0..1 (smooth, deterministic). */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const h = (a: number, b: number, c: number) => hash(xi + a + (zi + c) * 7919, yi + b, seed);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h(0, 0, 0), h(1, 0, 0), u), l(h(0, 1, 0), h(1, 1, 0), u), v),
    l(l(h(0, 0, 1), h(1, 0, 1), u), l(h(0, 1, 1), h(1, 1, 1), u), v), w);
}

export function fbm3(x: number, y: number, z: number, seed: number, oct: number): number {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let o = 0; o < oct; o++) { s += noise3(x * f, y * f, z * f, seed + o * 31) * a; n += a; a *= 0.5; f *= 2.03; }
  return s / n;
}

export interface RockStyle {
  /** Icosphere subdivision (1 = 80 tris, 2 = 320, 3 = 1280, 4 = 5120). */
  detail: number;
  /** Fracture planes. */
  cuts: number;
  /** Strata step depth (fraction of the radius). */
  strata: number;
  /** Vertical joints (crags): deep grooves running up the faces. */
  joints?: number;
}

export const ROCK_STYLES = {
  pebble: { detail: 1, cuts: 3, strata: 0 },
  rock: { detail: 2, cuts: 5, strata: 0.025 },
  boulder: { detail: 3, cuts: 7, strata: 0.035 },
  crag: { detail: 4, cuts: 9, strata: 0.06, joints: 0.07 },
} satisfies Record<string, RockStyle>;

const LICHEN = new THREE.Color('#9a9a6a'), MOSS = new THREE.Color('#55693a'), DARK = new THREE.Color('#3a352f'), BASE = new THREE.Color('#ffffff');

/** One rock shape. Deterministic from `seed`. Indexed, smooth normals (the fractures give the sharp edges). */
export function realisticRock(seed: number, style: RockStyle): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, style.detail);
  // Icosahedron is non-indexed in three.js: merge coincident vertices so the shape stays watertight while displaced.
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  const geo = mergeVertices(g);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  // Fracture planes: random normals (biased sideways and up, rarely downward), at 0.55-0.85 of the radius.
  const planes: { n: THREE.Vector3; d: number }[] = [];
  for (let i = 0; i < style.cuts; i++) {
    const a = hash(i, 1, seed) * Math.PI * 2, el = (hash(i, 2, seed) - 0.3) * 1.3;
    planes.push({ n: new THREE.Vector3(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)).normalize(), d: 0.42 + hash(i, 3, seed) * 0.3 });
  }
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    // Broad shape: an irregular ellipsoid.
    v.multiplyScalar(0.85 + 0.3 * fbm3(v.x * 0.9 + 3, v.y * 0.9, v.z * 0.9, seed + 7, 2));
    // Fractures: pull every vertex back behind every plane it crosses (a convex cut, with a slight bevel).
    for (const p of planes) {
      const over = v.dot(p.n) - p.d;
      if (over > 0) v.addScaledVector(p.n, -over * 0.97);
    }
    // Strata: soft layers recede, hard ones stand proud (only on the sides).
    if (style.strata > 0) {
      const side = Math.sqrt(Math.max(0, 1 - (v.y / (v.length() || 1)) ** 2));
      const band = Math.sin(v.y * 15 + fbm3(v.x * 2, v.y * 2, v.z * 2, seed + 9, 2) * 4) > 0.35 ? -1 : 0.3;
      const r = Math.hypot(v.x, v.z) || 1;
      const k = 1 + band * style.strata * side;
      v.x = (v.x / r) * r * k; v.z = (v.z / r) * r * k;
    }
    // Vertical joints (crags): grooves at a few angles.
    if (style.joints) {
      const ang = Math.atan2(v.z, v.x);
      const groove = Math.pow(Math.abs(Math.sin(ang * (3 + (seed % 3)) + hash(0, 5, seed) * 6)), 8);
      const r = Math.hypot(v.x, v.z);
      if (r > 0.01) { const k = 1 - groove * style.joints; v.x *= k; v.z *= k; }
    }
    // Weathering: fine roughness everywhere.
    const rough = fbm3(v.x * 4 + 11, v.y * 4, v.z * 4, seed + 13, 3) - 0.5;
    v.multiplyScalar(1 + rough * 0.07);
    // Flat-ish underside: it sits embedded in the ground.
    v.y = Math.max(v.y, -0.5 + rough * 0.05);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  // Ambient occlusion from the shape: a vertex sunk below the average of its neighbours sits in a crevice.
  const idx = geo.getIndex()!;
  const sum = new Float32Array(pos.count * 3), cnt = new Uint16Array(pos.count);
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    for (const [p, q] of [[a, b], [b, c], [c, a], [b, a], [c, b], [a, c]]) {
      sum[p * 3] += pos.getX(q); sum[p * 3 + 1] += pos.getY(q); sum[p * 3 + 2] += pos.getZ(q); cnt[p]++;
    }
  }
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3), c = new THREE.Color(), nv = new THREE.Vector3(), avg = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i); nv.fromBufferAttribute(nor, i);
    avg.set(sum[i * 3], sum[i * 3 + 1], sum[i * 3 + 2]).divideScalar(Math.max(1, cnt[i]));
    const cavity = THREE.MathUtils.clamp(avg.sub(v).dot(nv) * 14, -1, 1);   // > 0: crevice, < 0: ridge
    const under = THREE.MathUtils.clamp((0.1 - v.y) * 1.6, 0, 1);              // low and underneath: in shadow and soil
    const up = Math.max(0, nv.y);
    c.copy(BASE);
    // Mineral variation: veins and blotches.
    const vein = fbm3(v.x * 3 + 2, v.y * 6, v.z * 3, seed + 17, 3);
    c.multiplyScalar(0.86 + vein * 0.26);
    c.lerp(DARK, Math.max(0, cavity) * 0.55 + under * 0.35);
    if (cavity < 0) c.multiplyScalar(1 - cavity * 0.12);
    // Lichen and moss on the tops (patchy).
    const patch = fbm3(v.x * 2.5 + 5, v.y * 2.5, v.z * 2.5, seed + 19, 2);
    c.lerp(LICHEN, THREE.MathUtils.smoothstep(up, 0.55, 0.9) * THREE.MathUtils.smoothstep(patch, 0.5, 0.68) * 0.45);
    c.lerp(MOSS, THREE.MathUtils.smoothstep(up, 0.7, 0.95) * THREE.MathUtils.smoothstep(patch, 0.62, 0.78) * 0.6);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

/** Weld coincident vertices (positions only) into an indexed geometry. */
function mergeVertices(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.getAttribute('position');
  const map = new Map<string, number>(), out: number[] = [], idx: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    let j = map.get(k);
    if (j === undefined) { j = out.length / 3; map.set(k, j); out.push(p.getX(i), p.getY(i), p.getZ(i)); }
    idx.push(j);
  }
  g.dispose();
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  m.setIndex(idx);
  return m;
}
