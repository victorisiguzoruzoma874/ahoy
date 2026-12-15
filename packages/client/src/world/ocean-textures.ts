// Procedural detail for the sea: a tileable RGBA map generated once at start-up (no canvas, no downloads, so it also
// works in Node tests). R,G = surface slope (normal x,z), B = ridged "caustic / foam lace" network, A = soft blobs
// used to break foam up. The ocean shader samples it at three scales with different scroll directions. All maths here is
// pure and deterministic; only `oceanDetailTexture` touches three.js and the caller owns / disposes the result.
import * as THREE from 'three';
import { ANISOTROPY } from './quality';

function rnd(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Tileable value noise on a `cells` x `cells` lattice sampled over `size` x `size` texels (period = size). Values 0..1. */
export function tileableNoise(size: number, cells: number, seed: number): Float32Array {
  const R = rnd(seed * 7919 + cells);
  const lat = new Float32Array(cells * cells);
  for (let i = 0; i < lat.length; i++) lat[i] = R();
  const out = new Float32Array(size * size);
  const step = cells / size;
  for (let y = 0; y < size; y++) {
    const fy = y * step, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    const y0 = iy % cells, y1 = (iy + 1) % cells;
    for (let x = 0; x < size; x++) {
      const fx = x * step, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const x0 = ix % cells, x1 = (ix + 1) % cells;
      const a = lat[y0 * cells + x0]!, b = lat[y0 * cells + x1]!, c = lat[y1 * cells + x0]!, d = lat[y1 * cells + x1]!;
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
}

export interface OceanDetailData {
  size: number;
  /** RGBA8 texels, row-major. */
  data: Uint8Array;
}

/**
 * The detail map. Height field = ridged octaves (sharp crests, soft troughs) so the slopes look like wind chop rather
 * than smooth blobs; slopes are central differences with wrap-around, so the map tiles without a seam.
 */
export function oceanDetailData(size = 256, seed = 11): OceanDetailData {
  const n = size * size;
  const h = new Float32Array(n);
  const octaves = [[4, 1.0], [8, 0.55], [16, 0.3], [32, 0.16]] as const;
  let total = 0;
  octaves.forEach(([cells, amp], o) => {
    const nz = tileableNoise(size, cells, seed + o);
    for (let i = 0; i < n; i++) h[i] = h[i]! + (1 - Math.abs(nz[i]! * 2 - 1)) * amp;
    total += amp;
  });
  for (let i = 0; i < n; i++) h[i] = h[i]! / total;
  // Ridge network for caustics / foam lace: product of two ridged layers, sharpened.
  const r1 = tileableNoise(size, 6, seed + 40), r2 = tileableNoise(size, 12, seed + 41), blob = tileableNoise(size, 5, seed + 42), blob2 = tileableNoise(size, 14, seed + 43);
  const data = new Uint8Array(n * 4);
  const k = size * 0.11; // slope gain: ~0.2..0.4 typical
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1 + size) % size) * size, yp = ((y + 1) % size) * size, yc = y * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size, xp = (x + 1) % size, i = yc + x;
      const sx = (h[yc + xp]! - h[yc + xm]!) * k, sz = (h[yp + x]! - h[ym + x]!) * k;
      const ridge = Math.pow((1 - Math.abs(r1[i]! * 2 - 1)) * (1 - Math.abs(r2[i]! * 2 - 1)), 1.6);
      const o = i * 4;
      data[o] = clamp8(128 + sx * 127);
      data[o + 1] = clamp8(128 + sz * 127);
      data[o + 2] = clamp8(ridge * 255 * 1.25);
      data[o + 3] = clamp8((blob[i]! * 0.65 + blob2[i]! * 0.35) * 255);
    }
  }
  return { size, data };
}

function clamp8(v: number): number { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }

/** Texture size per quality: 256 px tiles on low/medium, 512 on high (never above 512). */
export function oceanDetailSize(q: 'low' | 'medium' | 'high'): number { return q === 'high' ? 512 : 256; }

/** Tileable, mip-mapped detail texture. Owner disposes. */
export function oceanDetailTexture(size = 256): THREE.DataTexture {
  const d = oceanDetailData(size);
  const t = new THREE.DataTexture(d.data, d.size, d.size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = ANISOTROPY;
  t.needsUpdate = true;
  return t;
}

let shared: THREE.DataTexture | null = null;
let sharedRefs = 0;
/** Shared 256 px detail texture (ocean + underwater use one copy). Pair every acquire with a release. */
export function acquireDetailTexture(): THREE.DataTexture {
  if (!shared) shared = oceanDetailTexture(256);
  sharedRefs++;
  return shared;
}
export function releaseDetailTexture(): void {
  if (sharedRefs === 0) return;
  if (--sharedRefs === 0 && shared) { shared.dispose(); shared = null; }
}
/** Live references to the shared texture (tests). */
export function detailTextureRefs(): number { return sharedRefs; }

// ───────── pure look helpers (mirrored by the shader; unit tested) ─────────

/** 0 in open water .. 1 on the waterline, from the shoal damping factor (shared shoalFactor: 0 at shore, 1 at >= 6 m). */
export function shallowness(shoal: number): number {
  const s = Math.max(0, Math.min(1, shoal));
  const k = 1 - s;
  return k * k * (3 - 2 * k);
}

/** Water colour by depth (m): turquoise shallows over sand blending to deep blue offshore. Writes into `out` (r,g,b 0..1). */
export function waterColorAtDepth(depth: number, deep: readonly [number, number, number], shallow: readonly [number, number, number], out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const k = shallowness(Math.max(0, depth) / 6);
  const turq: [number, number, number] = [0.16, 0.62, 0.6];
  for (let i = 0; i < 3; i++) {
    const base = deep[i]! + (shallow[i]! - deep[i]!) * 0.35;
    out[i] = base + (turq[i]! - base) * k;
  }
  return out;
}

export interface SeaDetail {
  /** Multiplier on the normal-map slopes (0 = glassy, ~1.6 = storm chop). */
  normalStrength: number;
  /** Specular exponent for the broad glint lobe (rougher sea = lower). */
  glintPower: number;
  /** Extra foam coverage 0..1. */
  foam: number;
}

/** Wind-driven roughness from the weather values the atmosphere already writes (chop 0.85..1.25, foam boost 0..1, rain 0..1). */
export function seaDetail(chop: number, foamBoost: number, rain: number): SeaDetail {
  const c = Math.max(0, Math.min(1.4, chop));
  const f = Math.max(0, Math.min(1, foamBoost));
  const r = Math.max(0, Math.min(1, rain));
  return {
    normalStrength: 0.55 + (c - 0.85) * 1.6 + f * 0.5 + r * 0.15,
    glintPower: 220 - 120 * Math.min(1, Math.max(0, (c - 0.85) / 0.4)) - 40 * f,
    foam: Math.min(1, f + r * 0.1),
  };
}
