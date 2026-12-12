// Time-of-day colour keyframes and weather grading for world/atmosphere.ts. Pure colour math (no scene access).
// Keyframes are blended in linear colour space by timeOfDay (0 = midnight); weather then greys, darkens and
// flattens the result. The 0.764 key is the original warm-sunset palette (palette.ts / sky.ts defaults).
import * as THREE from 'three';
import type { AtmosphereState } from '@ahoy/shared';

export interface Look {
  zenith: THREE.Color; mid: THREE.Color; horizon: THREE.Color;
  /** Sun disk / glow colour. */
  sun: THREE.Color;
  /** Key directional light (sun by day, moon by night). */
  light: THREE.Color; lightI: number;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiI: number;
  fill: THREE.Color; fillI: number;
  deep: THREE.Color; shallow: THREE.Color;
  cloudLit: THREE.Color; cloudShade: THREE.Color;
  /** 0..1 stars + moon visibility. */
  stars: number;
}

type KeyDef = { t: number; zenith: string; mid: string; horizon: string; sun: string; light: string; lightI: number; hemiSky: string; hemiGround: string; hemiI: number; fill: string; fillI: number; deep: string; shallow: string; cloudLit: string; cloudShade: string; stars: number };

const NIGHT: Omit<KeyDef, 't'> = {
  zenith: '#0a1534', mid: '#1b2d5c', horizon: '#3a5482', sun: '#ffffff',
  light: '#a9c0f2', lightI: 1.1, hemiSky: '#86a2dc', hemiGround: '#26324a', hemiI: 1.65, fill: '#8aa6dc', fillI: 0.4,
  deep: '#0a2238', shallow: '#174c66', cloudLit: '#56688e', cloudShade: '#1c2540', stars: 1,
};

const KEYS: KeyDef[] = [
  { t: 0, ...NIGHT },
  { t: 0.12, ...NIGHT },
  { t: 0.155, zenith: '#0f1a40', mid: '#30396b', horizon: '#80688a', sun: '#ffd8b0', light: '#b0b8e0', lightI: 0.6, hemiSky: '#8e98c8', hemiGround: '#2a2a3a', hemiI: 1.4, fill: '#8a9fd0', fillI: 0.32, deep: '#0a2337', shallow: '#17455a', cloudLit: '#8f7c9c', cloudShade: '#2e2e4c', stars: 0.55 },
  { t: 0.19, zenith: '#2a4078', mid: '#a77d97', horizon: '#ffab6e', sun: '#fff0c8', light: '#ffb27a', lightI: 1.1, hemiSky: '#ffcfaa', hemiGround: '#3e4656', hemiI: 1.4, fill: '#b6c9ec', fillI: 0.4, deep: '#0d3550', shallow: '#1f6f84', cloudLit: '#ffc49a', cloudShade: '#6e5a72', stars: 0.1 },
  { t: 0.225, zenith: '#3a5f9e', mid: '#c2a2a8', horizon: '#ffd3a3', sun: '#fff3d6', light: '#ffd2a0', lightI: 2.0, hemiSky: '#ffe2c8', hemiGround: '#5a5a52', hemiI: 1.5, fill: '#b6d9ec', fillI: 0.5, deep: '#0d4262', shallow: '#1f8296', cloudLit: '#fff0dc', cloudShade: '#a2939a', stars: 0 },
  { t: 0.3, zenith: '#3a72c4', mid: '#8fb9e6', horizon: '#d6e6f0', sun: '#fffaf0', light: '#fff1dc', lightI: 2.5, hemiSky: '#d9e8ff', hemiGround: '#74634f', hemiI: 1.65, fill: '#b6d9ec', fillI: 0.55, deep: '#0d4a6e', shallow: '#1d93a6', cloudLit: '#ffffff', cloudShade: '#a9b6c8', stars: 0 },
  { t: 0.5, zenith: '#2d66c4', mid: '#7cb2ea', horizon: '#cfe4f3', sun: '#fffdf5', light: '#fff7ea', lightI: 2.6, hemiSky: '#d9e8ff', hemiGround: '#74634f', hemiI: 1.65, fill: '#b6d9ec', fillI: 0.55, deep: '#0c4c72', shallow: '#1b98aa', cloudLit: '#ffffff', cloudShade: '#a8b8cc', stars: 0 },
  { t: 0.68, zenith: '#3463b0', mid: '#93b3da', horizon: '#ecdcc0', sun: '#fff4dc', light: '#ffe6be', lightI: 2.45, hemiSky: '#e6e4f0', hemiGround: '#74634f', hemiI: 1.62, fill: '#b6d9ec', fillI: 0.55, deep: '#0d4766', shallow: '#1f8a9a', cloudLit: '#fff6e6', cloudShade: '#a8adbb', stars: 0 },
  // Golden hour: the light warms and drops before the sky turns; long shadows over the grass.
  { t: 0.73, zenith: '#2f5596', mid: '#a7a6c8', horizon: '#f3cf9e', sun: '#fff0cc', light: '#ffd09a', lightI: 2.35, hemiSky: '#e3dcec', hemiGround: '#7a6448', hemiI: 1.58, fill: '#b9cfe8', fillI: 0.5, deep: '#0d4462', shallow: '#1f8494', cloudLit: '#ffe2bc', cloudShade: '#9c90a6', stars: 0 },
  // Warm sunset: orange horizon, pink and violet sky, orange key light, violet-tinted shade (Update 04 reference).
  { t: 0.764, zenith: '#2a4479', mid: '#b27d8c', horizon: '#f5a26c', sun: '#fff0c8', light: '#ffbe86', lightI: 2.3, hemiSky: '#d6cfe2', hemiGround: '#72604c', hemiI: 1.6, fill: '#b0bfe0', fillI: 0.52, deep: '#0d3a57', shallow: '#1f7f8f', cloudLit: '#ffcaa0', cloudShade: '#806a86', stars: 0 },
  { t: 0.81, zenith: '#18234e', mid: '#5c3f74', horizon: '#e07a5c', sun: '#ffc8a0', light: '#ff9a6a', lightI: 0.9, hemiSky: '#b6a8d8', hemiGround: '#3c3448', hemiI: 1.45, fill: '#8fa6d8', fillI: 0.4, deep: '#0b2c47', shallow: '#18586d', cloudLit: '#ff9e7a', cloudShade: '#4c3b5e', stars: 0.15 },
  { t: 0.85, zenith: '#0b1438', mid: '#28295c', horizon: '#544874', sun: '#ffb090', light: '#a8b4e6', lightI: 0.55, hemiSky: '#8290c8', hemiGround: '#262836', hemiI: 1.4, fill: '#7d99cc', fillI: 0.32, deep: '#081f33', shallow: '#123e55', cloudLit: '#6c5f86', cloudShade: '#262640', stars: 0.6 },
  { t: 0.9, ...NIGHT },
  { t: 1, ...NIGHT },
];

const COLOR_KEYS = ['zenith', 'mid', 'horizon', 'sun', 'light', 'hemiSky', 'hemiGround', 'fill', 'deep', 'shallow', 'cloudLit', 'cloudShade'] as const;
const NUM_KEYS = ['lightI', 'hemiI', 'fillI', 'stars'] as const;

// Pre-parse keyframes (THREE.Color converts sRGB hex → linear working space).
const PARSED = KEYS.map((k) => {
  const o: Record<string, THREE.Color | number> = { t: k.t };
  for (const c of COLOR_KEYS) o[c] = new THREE.Color(k[c]);
  for (const n of NUM_KEYS) o[n] = k[n];
  return o as unknown as Look & { t: number };
});

export function newLook(): Look {
  const o: Record<string, THREE.Color | number> = {};
  for (const c of COLOR_KEYS) o[c] = new THREE.Color();
  for (const n of NUM_KEYS) o[n] = 0;
  return o as unknown as Look;
}

/** Time-of-day look (clear sky) into `out`. */
export function lookAt(tod: number, out: Look): Look {
  let i = 0;
  while (i < PARSED.length - 2 && PARSED[i + 1].t <= tod) i++;
  const a = PARSED[i], b = PARSED[i + 1];
  const span = b.t - a.t;
  const raw = span > 0 ? (tod - a.t) / span : 0;
  const f = raw * raw * (3 - 2 * raw); // ease between keys
  for (const c of COLOR_KEYS) out[c].copy(a[c]).lerp(b[c], f);
  for (const n of NUM_KEYS) out[n] = a[n] + (b[n] - a[n]) * f;
  return out;
}

const GREY_TINT = new THREE.Color('#c9d2dc');
const STORM_TINT = new THREE.Color('#7f8a99');
const tmp = new THREE.Color();
const scratch = new THREE.Color();

function luminance(c: THREE.Color): number { return c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722; }
/** Desaturate toward a cool grey of the same brightness, scaled by `k`. */
function greyed(c: THREE.Color, tint: THREE.Color, k: number, out: THREE.Color): THREE.Color {
  const l = luminance(c) / Math.max(1e-4, luminance(tint));
  return out.copy(tint).multiplyScalar(l * k);
}
function smoothstep(e0: number, e1: number, x: number): number { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }

/** Overcast weight (0 in a clear sky, 1 under full cover). */
export function overcastOf(a: AtmosphereState): number { return smoothstep(0.32, 0.92, a.cloudCover); }

/** Apply weather (cloud cover, rain, storm) to a clear-sky look in place. */
export function gradeWeather(look: Look, a: AtmosphereState): Look {
  const o = overcastOf(a), rain = a.rain, storm = a.storm;
  const dark = 1 - 0.14 * rain - 0.4 * storm;
  const tint = tmp.copy(GREY_TINT).lerp(STORM_TINT, storm);
  // Overcast flattens the gradient (zenith pulls toward the horizon) and greys everything.
  look.zenith.lerp(look.mid, o * 0.45);
  for (const k of ['zenith', 'mid', 'horizon'] as const) {
    const c = look[k];
    c.lerp(greyed(c, tint, 1, scratch), o * (0.72 + 0.2 * rain)).multiplyScalar(dark);
  }
  // Under heavy cloud the horizon is brighter than the zenith, never darker.
  look.mid.lerp(look.horizon, o * 0.25);
  for (const k of ['hemiSky', 'fill', 'cloudLit', 'light'] as const) look[k].lerp(greyed(look[k], tint, 1, scratch), o * 0.75);
  look.cloudShade.lerp(greyed(look.cloudShade, tint, 0.9, scratch), o * 0.6).multiplyScalar(1 - 0.35 * storm);
  look.cloudLit.multiplyScalar(1 - 0.3 * storm - 0.1 * rain);
  look.deep.lerp(greyed(look.deep, tint, 0.9, scratch), o * 0.45).multiplyScalar(1 - 0.25 * storm);
  look.shallow.lerp(greyed(look.shallow, tint, 0.85, scratch), o * 0.5).multiplyScalar(1 - 0.3 * storm);
  look.lightI *= 1 - 0.7 * o - 0.12 * storm;
  look.hemiI *= 1 + 0.12 * o - 0.2 * storm;
  look.fillI *= 1 - 0.3 * o;
  look.stars *= 1 - o;
  return look;
}

/** Per-frame inputs handed from world/atmosphere.ts to the scenery/weather sub-systems. */
export interface AtmoFrame {
  dt: number;
  /** World animation time (s), the same `t` the ocean and floating objects use. */
  t: number;
  camera: THREE.PerspectiveCamera;
  state: AtmosphereState;
  look: Look;
  /** Approximate gameplay focus on the water (the point the camera looks at). */
  focus: THREE.Vector3;
  /** Lightning flash 0..1. */
  flash: number;
  /** Direction toward the key light (sun or moon) and its colour × intensity. */
  keyDir: THREE.Vector3;
  keyColor: THREE.Color;
  /** Hemisphere sky colour × intensity (ambient). */
  ambient: THREE.Color;
  /** Current fog / horizon colour. */
  fogColor: THREE.Color;
  /** Wind velocity on the water plane (m/s, world xz). */
  windX: number;
  windZ: number;
}
