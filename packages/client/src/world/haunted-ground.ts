// Whisper Steps' ground: the terrain colours drained towards a cold ash grey (called from islands.ts buildTerrain).
import * as THREE from 'three';

const _hsl = { h: 0, s: 0, l: 0 };
const ASH = new THREE.Color('#6d7474');

/** Desaturate, darken and chill a terrain colour in place. */
export function ashen(c: THREE.Color): THREE.Color {
  c.getHSL(_hsl);
  c.setHSL(_hsl.h, _hsl.s * 0.4, _hsl.l * 0.82);
  return c.lerp(ASH, 0.16);
}
