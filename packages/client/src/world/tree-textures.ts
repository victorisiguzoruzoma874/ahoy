// Leaf pictures for the realistic trees (Update 06), painted once at run time on a canvas (no files to download).
// Each is a transparent card holding a spray of leaves (or a pine sprig): grey-green values with veins, edge darkening and
// a gentle light-to-dark sweep, so the forest's per-tree tint colours it and the card reads as many leaves, not a flat sheet.
// The leaves material alpha-tests them. In Node (tests, the server) there is no canvas and these return null.
import * as THREE from 'three';
import type { TreeKind } from '@ahoy/shared';
import { ANISOTROPY } from './quality';

const cache = new Map<string, THREE.Texture | null>();
const SIZE = 256;

function rnd(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const g = (v: number, warm = 0): string => { const c = Math.round(Math.max(0, Math.min(1, v)) * 255); return `rgb(${c},${c},${Math.round(c * (1 - warm))})`; };

/** One simple leaf, pointing along +x from the origin: ovate outline, midrib, side veins, a light-to-dark sweep. */
function leaf(ctx: CanvasRenderingContext2D, len: number, wid: number, shade: number, serrate: boolean): void {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(len * 0.18, -wid * 1.05, len * 0.62, -wid * 0.95, len, 0);
  ctx.bezierCurveTo(len * 0.62, wid * 0.95, len * 0.18, wid * 1.05, 0, 0);
  const grad = ctx.createLinearGradient(0, -wid, 0, wid);
  grad.addColorStop(0, g(shade * 1.08, 0.1)); grad.addColorStop(0.5, g(shade, 0.05)); grad.addColorStop(1, g(shade * 0.82, 0.02));
  ctx.fillStyle = grad; ctx.fill();
  if (serrate) { ctx.strokeStyle = g(shade * 0.7); ctx.lineWidth = 1.2; ctx.stroke(); }
  ctx.strokeStyle = g(shade * 0.64); ctx.lineWidth = Math.max(1, wid * 0.07);
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len * 0.97, 0); ctx.stroke();            // midrib
  ctx.lineWidth = Math.max(0.6, wid * 0.035); ctx.strokeStyle = g(shade * 0.72);
  for (let i = 1; i <= 5; i++) {                                                           // side veins
    const x = len * (0.12 + i * 0.15), w = wid * 0.8 * Math.sin(Math.PI * (x / len) * 0.92);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + len * 0.12, -w); ctx.moveTo(x, 0); ctx.lineTo(x + len * 0.12, w); ctx.stroke();
  }
}

/** A spray of leaves on a short twig. */
function sprig(ctx: CanvasRenderingContext2D, seed: number, n: number, lenR: [number, number], widK: number, serrate: boolean): void {
  const R = rnd(seed);
  ctx.save(); ctx.translate(SIZE * 0.08, SIZE / 2);
  ctx.strokeStyle = g(0.45, 0.4); ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(SIZE * 0.4, (R() - 0.5) * 30, SIZE * 0.78, (R() - 0.5) * 24); ctx.stroke();
  ctx.restore();
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), a = (i % 2 ? 1 : -1) * (0.45 + R() * 0.6), len = lenR[0] + (lenR[1] - lenR[0]) * R();
    ctx.save();
    ctx.translate(SIZE * (0.12 + 0.62 * t), SIZE / 2 + (R() - 0.5) * 14);
    ctx.rotate(a + (R() - 0.5) * 0.4);
    leaf(ctx, len, len * widK, 0.62 + 0.38 * R(), serrate);
    ctx.restore();
  }
  // Terminal leaf.
  ctx.save(); ctx.translate(SIZE * 0.8, SIZE / 2); ctx.rotate((R() - 0.5) * 0.3); leaf(ctx, lenR[1] * 1.05, lenR[1] * widK, 0.95, serrate); ctx.restore();
}

/** A pine sprig: a twig with many fine needles in pairs, fanned about it. */
function needleSprig(ctx: CanvasRenderingContext2D, seed: number): void {
  const R = rnd(seed);
  ctx.save(); ctx.translate(0, SIZE / 2);
  ctx.strokeStyle = g(0.4, 0.45); ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(SIZE * 0.02, 0); ctx.lineTo(SIZE * 0.96, 0); ctx.stroke();
  for (let i = 0; i < 118; i++) {
    const t = i / 118, x = SIZE * (0.04 + 0.9 * t), side = i % 2 ? 1 : -1;
    const ang = side * (0.5 + R() * 0.45) - 0.25 * Math.sign(side) * 0, len = SIZE * (0.2 + 0.26 * Math.sin(Math.PI * (0.18 + 0.78 * t)) + R() * 0.04);
    const shade = 0.55 + 0.45 * R();
    ctx.strokeStyle = g(shade, 0.05); ctx.lineWidth = 1.5 + R() * 0.9;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.quadraticCurveTo(x + Math.cos(ang) * len * 0.5, Math.sin(ang) * len * 0.5 * 0.9, x + Math.cos(ang * 0.6) * len * 0.85, Math.sin(ang) * len * 0.95); ctx.stroke();
  }
  ctx.restore();
}

/** The leaf card of a tree kind (null where there is no canvas: the palm has real geometry and needs none). */
export function leafTexture(kind: TreeKind): THREE.Texture | null {
  if (kind === 'palm') return null;
  if (cache.has(kind)) return cache.get(kind)!;
  if (typeof document === 'undefined') { cache.set(kind, null); return null; }
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) { cache.set(kind, null); return null; }
  ctx.clearRect(0, 0, SIZE, SIZE);
  if (kind === 'pine') needleSprig(ctx, 77);
  else if (kind === 'bush') sprig(ctx, 91, 13, [34, 58], 0.5, true);
  else sprig(ctx, 63, 9, [52, 84], 0.46, false);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = ANISOTROPY; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  cache.set(kind, tex);
  return tex;
}
