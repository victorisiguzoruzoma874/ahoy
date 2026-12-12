// Realistic cave geometry (Update 05): the rock mouth of an entrance (a swept, displaced arch you walk into, wrapped in a
// thick weathered outer skin), natural speleothems (stalactites, stalagmites, columns) and the plants that grow at the lip.
// Pure geometry (no scene): caves.ts places and lights it. Everything is deterministic from the cave's seed.
import * as THREE from 'three';
import { groundY, type CaveDef } from '@ahoy/shared';
import { fbm3, noise3 } from './rock-geometry';

const sm = (a: number, b: number, v: number): number => THREE.MathUtils.smoothstep(v, a, b);
const lerp = THREE.MathUtils.lerp;

/** A point on a superellipse arch (|u/halfW|^n + (y/H)^n = 1): `a` runs from PI (left foot) over the top to 0 (right foot). */
function arch(a: number, halfW: number, H: number, n: number): { u: number; y: number } {
  const cu = Math.cos(a), sa = Math.sin(a), e = 2 / n;
  return { u: halfW * Math.sign(cu) * Math.pow(Math.abs(cu), e), y: H * Math.pow(Math.max(0, sa), e) };
}

const INNER = new THREE.Color('#756f63'), OUTER = new THREE.Color('#948d80'), SOIL = new THREE.Color('#4a4036'), GRAVEL = new THREE.Color('#554b40');
const LICHEN = new THREE.Color('#a3a374'), MOSS = new THREE.Color('#566c3a'), DAMP = new THREE.Color('#2f2c28');

/**
 * The rock of a cave mouth in world coordinates: the lined tunnel (walls and roof of rough displaced rock, a gravel floor,
 * darkening and lowering into the hill, a closed back) and a thick lumpy outer skin that meets the ground, so the mouth
 * reads as a real opening in a rock outcrop rather than a box with a hole. Vertex colours carry the shading (darkness
 * with depth, occlusion, moss on top, soil at the foot).
 */
export function buildMouthShell(c: CaveDef): THREE.BufferGeometry {
  const m = c.mouth, seed = c.seed + 4001;
  const K = 34, S = 30, F = 10;                         // points per ring, sections along the tunnel, floor columns
  const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
  const world = (u: number, w: number, y: number): [number, number, number] => [c.x + u * cy + w * sy, c.padY + y, c.z - u * sy + w * cy];
  const pos: number[] = [], kind: number[] = [], depthAt: number[] = [], loc: number[] = [], idx: number[] = [];
  const push = (u: number, w: number, y: number, k: number): number => {
    const p = world(u, w, y);
    pos.push(p[0], p[1], p[2]); kind.push(k); depthAt.push(Math.max(0, -w) / m.depth); loc.push(y);
    return pos.length / 3 - 1;
  };
  const wOf = (j: number): number => (j === 0 ? 0.15 : -m.depth * (j / S));
  const innerRings: number[][] = [], outerRings: number[][] = [], floorRows: number[][] = [];
  for (let j = 0; j <= S; j++) {
    const w = wOf(j), f = j / S;
    const hs = 1 - 0.4 * sm(0.3, 1, f), wob = Math.sin(w * 0.37 + m.skew) * 0.35 * sm(0, 0.6, f);
    const ring: number[] = [];
    let uL = 0, uR = 0;
    for (let i = 0; i <= K; i++) {
      const a = Math.PI * (1 - i / K), p = arch(a, m.halfW, m.height * hs, m.exp);
      let u = p.u + m.skew * Math.pow(p.y / Math.max(1, m.height), 1.3) + wob, y = p.y;
      // Roughen: broad bulges and fine pits; only outward near the floor so the walkable strip never shrinks.
      const n = (fbm3(u * 0.4 + 3, y * 0.4, w * 0.4, seed, 3) - 0.5) * 1.2 + (fbm3(u * 1.7, y * 1.7 + 5, w * 1.7, seed + 9, 2) - 0.5) * 0.34;
      const ox = -u, oy = (m.height * 0.35 - y) * -1, ol = Math.hypot(ox, oy) || 1;     // outward direction (away from the tunnel's middle)
      const k = n >= 0 ? n : n * sm(0.3, 2.2, y);
      u += (ox / ol) * k; y = Math.max(0, y + (oy / ol) * k);
      if (i === 0) uL = u; if (i === K) uR = u;
      ring.push(push(u, w, i === 0 || i === K ? 0 : y, 0));
    }
    innerRings.push(ring);
    // Gravel floor across the tunnel (a hair above the pad so it never z-fights with it).
    const row: number[] = [];
    for (let q = 0; q <= F; q++) { const u = lerp(uL, uR, q / F); row.push(push(u, w, 0.03 + (fbm3(u * 1.4, 0, w * 1.4, seed + 21, 2) - 0.5) * 0.07, 2)); }
    floorRows.push(row);
    // Outer skin: bigger arch, thick and lumpy, with skirts that sink into the ground at both feet.
    const T = m.thick * (0.85 + 0.35 * noise3(w * 0.2, 1, 0, seed)) * (j === 0 ? 0.8 : 1), ow = j === 0 ? 0.3 : w;
    const out: number[] = [];
    const base = (u: number): number => Math.min(-0.3, groundY(c.x + u * cy + ow * sy, c.z - u * sy + ow * cy) - 0.7 - c.padY);
    const skirt = (side: number): number => { const u = side * (m.halfW + T); return push(u, ow, base(u), 1); };
    out.push(skirt(-1));
    for (let i = 0; i <= K; i++) {
      const a = Math.PI * (1 - i / K), p = arch(a, m.halfW + T, m.height * hs + T * 0.9, Math.max(1.2, m.exp * 0.9));
      let u = p.u + m.skew * 0.9 * Math.pow(p.y / Math.max(1, m.height), 1.3), y = p.y;
      const n = (fbm3(u * 0.22 + 7, y * 0.22, w * 0.22, seed + 31, 3) - 0.5) * 2.3 + (fbm3(u * 0.9, y * 0.9 + 3, w * 0.9, seed + 37, 3) - 0.5) * 0.8;
      const ox = u, oy = y - m.height * 0.3, ol = Math.hypot(ox, oy) || 1;
      u += (ox / ol) * n; y = Math.max(0.1, y + (oy / ol) * n);
      out.push(push(u, ow, y, 1));
    }
    out.push(skirt(1));
    outerRings.push(out);
  }
  const strip = (A: number[], B: number[]): void => { for (let i = 0; i < A.length - 1; i++) idx.push(A[i]!, B[i]!, A[i + 1]!, A[i + 1]!, B[i]!, B[i + 1]!); };
  for (let j = 0; j < S; j++) { strip(innerRings[j]!, innerRings[j + 1]!); strip(outerRings[j]!, outerRings[j + 1]!); strip(floorRows[j]!, floorRows[j + 1]!); }
  // The face of the mouth: a reveal joining the lip of the opening to the outer skin (a skirt point is skipped).
  const o0 = outerRings[0]!.slice(1, -1), i0 = innerRings[0]!;
  strip(i0, o0);
  // Backs: a dark wall closing the tunnel, and the outer skin closed behind it.
  const cap = (ring: number[], cx: number, cyy: number, cw: number, k: number): void => {
    const mid = push(cx, cw, cyy, k);
    for (let i = 0; i < ring.length - 1; i++) idx.push(ring[i]!, ring[i + 1]!, mid);
    idx.push(ring[ring.length - 1]!, ring[0]!, mid);
  };
  cap(innerRings[S]!, 0, m.height * 0.2, -m.depth - 0.3, 3);
  cap(outerRings[S]!, 0, m.height * 0.3, -m.depth - 0.6, 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Colour.
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute, col = new Float32Array((pos.length / 3) * 3), t = new THREE.Color();
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3]!, y = pos[v * 3 + 1]!, z = pos[v * 3 + 2]!, up = nor.getY(v), ly = loc[v]!, dp = depthAt[v]!;
    const vein = fbm3(x * 0.8, y * 1.6, z * 0.8, seed + 51, 3), band = Math.sin(y * 3.1 + fbm3(x * 0.3, y * 0.3, z * 0.3, seed + 57, 2) * 5) * 0.5 + 0.5;
    const k = kind[v]!;
    if (k === 1) {
      t.copy(OUTER).multiplyScalar(0.78 + vein * 0.42 + (band - 0.5) * 0.1);
      t.lerp(SOIL, 0.7 * (1 - sm(0, 1.4, ly)) + 0.0);                                   // soil and damp at the foot
      const patch = fbm3(x * 0.5 + 5, y * 0.5, z * 0.5, seed + 63, 2);
      t.lerp(LICHEN, sm(0.45, 0.85, up) * sm(0.48, 0.66, patch) * 0.4);
      t.lerp(MOSS, sm(0.6, 0.95, up) * sm(0.55, 0.74, patch) * 0.65);
    } else if (k === 0) {
      t.copy(INNER).multiplyScalar(0.72 + vein * 0.44 + (band - 0.5) * 0.16);
      t.lerp(DAMP, 0.35 * (1 - sm(0, 2.2, ly)));                                        // wet darker rock near the floor
      t.multiplyScalar(lerp(1, 0.07, sm(0.12, 0.95, dp)));                              // swallowed by darkness
    } else if (k === 2) {
      t.copy(GRAVEL).multiplyScalar(0.7 + vein * 0.5);
      t.multiplyScalar(lerp(1, 0.1, sm(0.1, 0.95, dp)));
    } else t.setRGB(0.012, 0.011, 0.01);
    col[v * 3] = t.r; col[v * 3 + 1] = t.g; col[v * 3 + 2] = t.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

// ───────── Speleothems ─────────

/**
 * A tapering mineral spike of unit height (base at y = 0 on the rock it grows from, tip at y = 1) and a base radius of 0.5:
 * ribbed by drip rings, lumpy from deposits, slightly curved, banded from grey-brown at the root to pale calcite at the tip.
 * Stalactites hang it (flip it); stalagmites stand it up, blunter and rounder.
 */
export function speleothemGeometry(seed: number, mite: boolean): THREE.BufferGeometry {
  const R = 16, P = 10, pos: number[] = [], col: number[] = [], idx: number[] = [];
  const root = new THREE.Color(mite ? '#6b6254' : '#5a5348'), mid = new THREE.Color('#9b917b'), tip = new THREE.Color(mite ? '#cfc4a8' : '#e0d6ba'), c = new THREE.Color();
  for (let r = 0; r <= R; r++) {
    const t = r / R;
    const prof = Math.pow(1 - t, mite ? 1.55 : 1.2) * (mite ? 1 - 0.28 * Math.exp(-((t - 0.1) ** 2) * 60) * 0 : 1);
    const flare = 1 + Math.max(0, 0.12 - t) * 3.2;                                  // spreads where it meets the rock
    const ring = 1 + 0.07 * Math.sin(t * 38 + seed) * (1 - t) + 0.05 * Math.sin(t * 17 + seed * 2);
    for (let p = 0; p < P; p++) {
      const th = (p / P) * Math.PI * 2, cs = Math.cos(th), sn = Math.sin(th);
      const lump = 0.82 + 0.36 * noise3(cs * 1.4 + seed, t * 3.2, sn * 1.4, seed + 5);
      const rad = Math.max(0.012, 0.5 * prof * flare * ring * lump + (mite && t > 0.88 ? 0.03 : 0));
      const bend = Math.sin(t * 2.2 + seed) * 0.1 * t;
      pos.push(cs * rad + bend, t, sn * rad);
      c.copy(root).lerp(mid, sm(0.0, 0.5, t)).lerp(tip, sm(0.45, 1, t)).multiplyScalar(0.85 + 0.3 * noise3(cs * 3 + 1, t * 9, sn * 3, seed + 9));
      col.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < R; r++) for (let p = 0; p < P; p++) {
    const a = r * P + p, b = r * P + ((p + 1) % P), d = (r + 1) * P + p, e = (r + 1) * P + ((p + 1) % P);
    idx.push(a, d, b, b, d, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** A column (stalactite and stalagmite joined): unit height, base radius 0.5, narrowest in the middle, fluted. */
export function columnGeometry(seed: number): THREE.BufferGeometry {
  const R = 14, P = 12, pos: number[] = [], col: number[] = [], idx: number[] = [];
  const a = new THREE.Color('#6a6155'), b = new THREE.Color('#aaa088'), c = new THREE.Color();
  for (let r = 0; r <= R; r++) {
    const t = r / R, pin = 0.5 + 0.5 * Math.pow(Math.abs(2 * t - 1), 1.7);
    for (let p = 0; p < P; p++) {
      const th = (p / P) * Math.PI * 2, flute = 1 + 0.1 * Math.sin(th * 5 + seed) + 0.06 * Math.sin(th * 9 + t * 6);
      const lump = 0.85 + 0.3 * noise3(Math.cos(th) * 1.3 + seed, t * 3, Math.sin(th) * 1.3, seed + 3);
      const rad = 0.5 * (0.5 + 0.5 * pin) * flute * lump;
      pos.push(Math.cos(th) * rad, t, Math.sin(th) * rad);
      c.copy(a).lerp(b, 0.35 + 0.65 * Math.abs(Math.sin(t * 3.1 + seed))).multiplyScalar(0.85 + 0.3 * noise3(Math.cos(th) * 3, t * 8, Math.sin(th) * 3, seed + 7));
      col.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < R; r++) for (let p = 0; p < P; p++) {
    const q = r * P + p, w = r * P + ((p + 1) % P), d = (r + 1) * P + p, e = (r + 1) * P + ((p + 1) % P);
    idx.push(q, d, w, w, d, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// ───────── Growth at the lip ─────────

/** A fern: nine arching fronds from one root, 1 m tall, dark at the base and fresh green at the tips. */
export function fernGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], idx: number[] = [], A = new THREE.Color('#2c4a22'), B = new THREE.Color('#6f9a3e'), c = new THREE.Color();
  const blades = 9, seg = 5;
  for (let b = 0; b < blades; b++) {
    const th = (b / blades) * Math.PI * 2 + (b % 2) * 0.3, reach = 0.55 + 0.4 * ((b * 37) % 10) / 10, tall = 0.55 + 0.45 * (((b * 53) % 10) / 10);
    const px = -Math.sin(th), pz = Math.cos(th), o = pos.length / 3;
    for (let s = 0; s <= seg; s++) {
      const t = s / seg, h = tall * (1.6 * t - 1.25 * t * t) + 0.02, d = reach * t, wd = 0.12 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.012;
      for (const sd of [-1, 1]) { pos.push(Math.cos(th) * d + px * wd * sd, h, Math.sin(th) * d + pz * wd * sd); c.copy(A).lerp(B, t); col.push(c.r, c.g, c.b); }
    }
    for (let s = 0; s < seg; s++) { const q = o + s * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** A hanging root / vine: unit length, from y = 0 down to y = -1, thick at the top. */
export function vineGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.035, 0.012, 1, 5, 4);
  g.translate(0, -0.5, 0);
  const p = g.getAttribute('position'), col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { p.setX(i, p.getX(i) + Math.sin(p.getY(i) * 5) * 0.03); c.set('#3a4a28').lerp(new THREE.Color('#6a8a3c'), -p.getY(i)); col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g;
}
