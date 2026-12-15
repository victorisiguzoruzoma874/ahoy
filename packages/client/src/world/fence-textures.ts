// Canvas pictures for the village palisade: weathered log bark/wood (vertical grain, knots, cracks, grey weathering, moss near
// the foot, rain streaks) with a matching bump map, and the carved gate sign. Painted at run time; in Node (tests) there is no
// document and every function returns null, so callers fall back to plain colours. Textures are made per call: the caller owns
// and disposes them.
import * as THREE from 'three';
import { ANISOTROPY } from './quality';

function rnd(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function canvas(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return c.getContext('2d');
}
function tex(ctx: CanvasRenderingContext2D, srgb: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(ctx.canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = ANISOTROPY;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface WoodTextures { map: THREE.Texture; bump: THREE.Texture }

/** Weathered log wood: v = 0 is the foot (moss, dark damp), v = 1 the top (bleached grey). */
export function woodTextures(seed = 7): WoodTextures | null {
  const W = 128, H = 512;
  const col = canvas(W, H), bmp = canvas(W, H);
  if (!col || !bmp) return null;
  const R = rnd(seed);
  col.fillStyle = '#7a6044'; col.fillRect(0, 0, W, H);
  bmp.fillStyle = '#808080'; bmp.fillRect(0, 0, W, H);
  // Long vertical grain fibres (wrap in x so the tile is seamless around the log).
  for (let i = 0; i < 150; i++) {
    const x = R() * W, w = 0.6 + R() * 2.4, y0 = R() * H, len = 60 + R() * 300, dark = R() < 0.7;
    const a = 0.08 + R() * 0.22;
    for (const dx of [-W, 0, W]) {
      col.fillStyle = dark ? `rgba(35,24,14,${a})` : `rgba(180,160,125,${a * 0.7})`;
      col.fillRect(x + dx, y0, w, len);
      bmp.fillStyle = dark ? `rgba(0,0,0,${a * 1.6})` : `rgba(255,255,255,${a})`;
      bmp.fillRect(x + dx, y0, w, len);
    }
  }
  // Deep bark furrows.
  for (let i = 0; i < 16; i++) {
    const x = (i + R() * 0.6) * (W / 16); let y = R() * H * 0.2;
    col.strokeStyle = 'rgba(20,12,6,0.55)'; bmp.strokeStyle = 'rgba(0,0,0,0.7)'; col.lineWidth = bmp.lineWidth = 1 + R() * 1.5;
    col.beginPath(); bmp.beginPath(); col.moveTo(x, y); bmp.moveTo(x, y);
    while (y < H) { y += 18 + R() * 40; const xx = x + (R() - 0.5) * 5; col.lineTo(xx, y); bmp.lineTo(xx, y); if (R() < 0.12) y += 40 + R() * 60; }
    col.stroke(); bmp.stroke();
  }
  // Knots.
  for (let k = 0; k < 4; k++) {
    const x = R() * W, y = 40 + R() * (H - 120), r = 5 + R() * 6;
    for (const dx of [-W, 0, W]) for (let ring = 3; ring >= 1; ring--) {
      col.fillStyle = ring === 1 ? '#2a1a0e' : ring === 2 ? '#4a3220' : '#5d4630';
      col.beginPath(); col.ellipse(x + dx, y, r * ring * 0.5, r * ring * 0.9, 0, 0, Math.PI * 2); col.fill();
      bmp.fillStyle = ring === 1 ? '#202020' : ring === 2 ? '#c0c0c0' : '#a0a0a0';
      bmp.beginPath(); bmp.ellipse(x + dx, y, r * ring * 0.5, r * ring * 0.9, 0, 0, Math.PI * 2); bmp.fill();
    }
  }
  // Grey weathering towards the top (canvas top = v 1).
  const gw = col.createLinearGradient(0, 0, 0, H);
  gw.addColorStop(0, 'rgba(150,148,138,0.55)'); gw.addColorStop(0.45, 'rgba(150,148,138,0.12)'); gw.addColorStop(1, 'rgba(40,32,22,0.35)');
  col.fillStyle = gw; col.fillRect(0, 0, W, H);
  // Rain streaks.
  for (let i = 0; i < 26; i++) {
    const x = R() * W, y0 = R() * H * 0.6, len = 80 + R() * 220;
    const g = col.createLinearGradient(0, y0, 0, y0 + len);
    g.addColorStop(0, 'rgba(15,12,8,0)'); g.addColorStop(0.3, 'rgba(15,12,8,0.22)'); g.addColorStop(1, 'rgba(15,12,8,0)');
    col.fillStyle = g; col.fillRect(x, y0, 1.5 + R() * 3, len);
  }
  // Moss and lichen near the base (bottom of the canvas).
  for (let i = 0; i < 260; i++) {
    const x = R() * W, y = H - Math.pow(R(), 2.2) * H * 0.3, r = 1.5 + R() * 5;
    col.fillStyle = R() < 0.8 ? `rgba(${50 + R() * 25 | 0},${78 + R() * 30 | 0},${32 + R() * 15 | 0},0.5)` : `rgba(190,190,150,0.4)`;
    col.beginPath(); col.arc(x, y, r, 0, Math.PI * 2); col.fill();
  }
  return { map: tex(col, true), bump: tex(bmp, false) };
}

/** The carved sign: dark planks with the village's name routed into them. */
export function signTexture(name: string): THREE.Texture | null {
  const W = 512, H = 160;
  const c = canvas(W, H);
  if (!c) return null;
  const R = rnd(name.length * 131 + 5);
  c.fillStyle = '#5a4128'; c.fillRect(0, 0, W, H);
  for (let i = 0; i < 90; i++) { c.fillStyle = `rgba(${R() < 0.5 ? '25,15,8' : '150,120,80'},${0.06 + R() * 0.12})`; c.fillRect(0, R() * H, W, 1 + R() * 2); }
  c.strokeStyle = 'rgba(20,12,6,0.8)'; c.lineWidth = 3;
  for (const y of [H / 3, (2 * H) / 3]) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
  c.strokeStyle = '#2b1b0d'; c.lineWidth = 8; c.strokeRect(6, 6, W - 12, H - 12);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  let size = 78;
  c.font = `bold ${size}px serif`;
  while (c.measureText(name).width > W - 60 && size > 20) { size -= 4; c.font = `bold ${size}px serif`; }
  c.fillStyle = 'rgba(255,230,180,0.35)'; c.fillText(name, W / 2 + 2, H / 2 + 3);   // lit lower lip of the groove
  c.fillStyle = '#1c1008'; c.fillText(name, W / 2, H / 2);
  const t = new THREE.CanvasTexture(c.canvas);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = ANISOTROPY;
  return t;
}
