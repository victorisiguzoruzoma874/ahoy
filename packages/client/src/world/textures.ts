// Tiny procedurally generated textures (no external assets), created lazily and shared.
import * as THREE from 'three';
import { ANISOTROPY } from './quality';

let glow: THREE.Texture | null = null;
let star: THREE.Texture | null = null;

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

/** Soft radial falloff, white. Tint via material color. */
export function glowTexture(): THREE.Texture {
  if (glow) return glow;
  const [c, ctx] = canvas(64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glow = new THREE.CanvasTexture(c);
  glow.colorSpace = THREE.SRGBColorSpace;
  return glow;
}

/** Four-point glint star. */
export function starTexture(): THREE.Texture {
  if (star) return star;
  const [c, ctx] = canvas(64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 12);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.beginPath();
  ctx.moveTo(32, 0); ctx.lineTo(35, 29); ctx.lineTo(64, 32); ctx.lineTo(35, 35);
  ctx.lineTo(32, 64); ctx.lineTo(29, 35); ctx.lineTo(0, 32); ctx.lineTo(29, 29);
  ctx.closePath();
  ctx.fill();
  star = new THREE.CanvasTexture(c);
  star.colorSpace = THREE.SRGBColorSpace;
  return star;
}

export function additiveSprite(tex: THREE.Texture, color: THREE.ColorRepresentation, opacity = 1): THREE.Sprite {
  const m = new THREE.SpriteMaterial({
    map: tex, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  });
  const s = new THREE.Sprite(m);
  s.renderOrder = 5;
  return s;
}

/** Shared, deterministic surface maps: no downloads or per-frame texture work. */
const surfaceCache = new Map<string, { map: THREE.Texture; bumpMap: THREE.Texture }>();
export function surfaceMaps(kind: 'wood' | 'canvas' | 'stone'): { map: THREE.Texture; bumpMap: THREE.Texture } {
  const cached = surfaceCache.get(kind);
  if (cached) return cached;
  const size = 512;
  const [c, ctx] = canvas(size);
  let seed = 173;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
  ctx.fillStyle = kind === 'canvas' ? '#e7e2d7' : '#bdb7a9';
  ctx.fillRect(0, 0, size, size);
  if (kind === 'wood') {
    for (let plank = 0; plank < 8; plank++) {
      const y = plank * 64;
      const value = 168 + Math.floor(random() * 35);
      ctx.fillStyle = `rgb(${value + 12},${value + 7},${value})`;
      ctx.fillRect(0, y, size, 64);
      for (let grain = 0; grain < 42; grain++) {
        const gy = y + 3 + random() * 57;
        ctx.strokeStyle = `rgba(60,40,20,${0.03 + random() * 0.13})`;
        ctx.lineWidth = 0.5 + random();
        ctx.beginPath(); ctx.moveTo(0, gy);
        ctx.bezierCurveTo(150, gy + random() * 8 - 4, 340, gy + random() * 8 - 4, size, gy); ctx.stroke();
      }
      ctx.fillStyle = '#756b59'; ctx.fillRect(0, y, size, 2);
      ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(0, y + 2, size, 1);
      const joint = (plank % 3) * 153 + 32;
      ctx.fillStyle = '#847864'; ctx.fillRect(joint, y, 2, 64);
      for (const x of [joint - 6, joint + 8]) for (const offset of [10, 54]) {
        ctx.fillStyle = '#6c6354'; ctx.beginPath(); ctx.arc(x, y + offset, 1.4, 0, Math.PI * 2); ctx.fill();
      }
    }
  } else {
    const data = ctx.getImageData(0, 0, size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const weave = kind === 'canvas' ? (x % 4 === 0 || y % 4 === 0 ? -18 : 0) : 0;
      const value = (kind === 'canvas' ? 224 : 184) + weave + (random() - 0.5) * (kind === 'canvas' ? 12 : 42);
      data.data[i] = value; data.data[i + 1] = value; data.data[i + 2] = value;
    }
    ctx.putImageData(data, 0, 0);
    if (kind === 'canvas') {
      ctx.strokeStyle = 'rgba(100,85,65,0.22)'; ctx.lineWidth = 2;
      for (let x = 64; x < size; x += 128) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke(); }
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = ANISOTROPY;
  const bumpMap = map.clone();
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.needsUpdate = true;
  const maps = { map, bumpMap };
  surfaceCache.set(kind, maps);
  return maps;
}

/** Planar coordinates in meters, so merged deck/hull pieces retain consistent grain scale. */
export function surfaceUVs(geometry: THREE.BufferGeometry, scale = 4): THREE.BufferGeometry {
  const positions = geometry.getAttribute('position');
  const normals = geometry.getAttribute('normal');
  const uv = new Float32Array(positions.count * 2);
  for (let i = 0; i < positions.count; i++) {
    const nx = Math.abs(normals.getX(i)), ny = Math.abs(normals.getY(i)), nz = Math.abs(normals.getZ(i));
    uv[i * 2] = (nz > nx && nz > ny ? positions.getX(i) : positions.getZ(i)) / scale;
    uv[i * 2 + 1] = (ny >= nx && ny >= nz ? positions.getX(i) : positions.getY(i)) / scale;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

export function woodMaterial(color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, ...surfaceMaps('wood'), roughness: 0.82, bumpScale: 0.045 });
}
