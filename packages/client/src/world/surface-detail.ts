// Surface detail (Update 04): close-up texture for the terrain and the rocks, generated in the fragment shader from the
// world position, so there is no texture to download, no tiling and no stretching on slopes.
//  * ground: grain and clods at two scales, scattered pebble specks, darker damp hollows, layered rock bands on the steep
//    faces, and a matching bump (the lighting itself sees the unevenness, not just the colour);
//  * rock: 3D (triplanar-free) mineral grain, pitting and fine cracks, with a stronger bump.
// Everything fades out with camera distance (the vertex colours carry the large-scale look), and low quality uses fewer
// noise octaves and a shorter reach.
import type * as THREE from 'three';
import type { Quality } from '../state/store';

/** `cave`: the rock look without thin crack lines (they read as contour lines on big smooth cave walls). */
/** `bark`: deep vertical furrows and ridges (tree trunks); `ringbark`: palm trunks, horizontal leaf-scar rings over fine fibre. */
export type SurfaceKind = 'ground' | 'rock' | 'cave' | 'bark' | 'ringbark';

/** Camera distance (m) at which the detail has faded out completely, by quality. */
export const DETAIL_FAR: Record<Quality, number> = { low: 45, medium: 90, high: 140 };

const NOISE = /* glsl */ `
float sdHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float sdNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sdHash(i), sdHash(i + vec3(1,0,0)), f.x), mix(sdHash(i + vec3(0,1,0)), sdHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(sdHash(i + vec3(0,0,1)), sdHash(i + vec3(1,0,1)), f.x), mix(sdHash(i + vec3(0,1,1)), sdHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float sdFbm(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int o = 0; o < SD_OCTAVES; o++) { s += sdNoise(p) * a; p = p * 2.07 + 17.1; a *= 0.5; }
  return s;
}
`;

/**
 * Add the detail pass to a MeshStandardMaterial (chains any onBeforeCompile already set, e.g. the wind sway). Works on
 * plain and instanced meshes.
 */
export function applySurfaceDetail(mat: THREE.MeshStandardMaterial, kind: SurfaceKind, quality: Quality): void {
  const octaves = quality === 'low' ? 2 : quality === 'medium' ? 3 : 4;
  const far = DETAIL_FAR[quality];
  const prevKey = mat.customProgramCacheKey.bind(mat), prev = mat.onBeforeCompile;
  mat.customProgramCacheKey = () => `${prevKey()}|sd-${kind}-${octaves}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uSdFar = { value: far };
    shader.vertexShader = `varying vec3 vSdW;\n${shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  {
    vec4 sdP = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      sdP = instanceMatrix * sdP;
    #endif
    vSdW = (modelMatrix * sdP).xyz;
  }`)}`;
    const head = `#define SD_OCTAVES ${octaves}\nvarying vec3 vSdW;\nuniform float uSdFar;\n${NOISE}\nfloat sdH = 0.0;\nfloat sdFade = 0.0;\n`;
    const bark = /* glsl */ `
  {
    sdFade = 1.0 - smoothstep(uSdFar * 0.4, uSdFar * 1.6, distance(cameraPosition, vSdW));
    if (sdFade > 0.001) {
      ${kind === 'bark' ? `
      // Furrows run up the trunk: noise stretched along y, warped so they wander and split like real bark plates.
      float sdWarp = sdNoise(vSdW * vec3(3.0, 0.8, 3.0)) * 0.9;
      float f1 = sdFbm(vec3(vSdW.x * 16.0 + sdWarp, vSdW.y * 1.7, vSdW.z * 16.0 + sdWarp));
      float f2 = sdNoise(vec3(vSdW.x * 41.0, vSdW.y * 6.0, vSdW.z * 41.0));
      float plate = smoothstep(0.34, 0.62, f1);
      float crack = 1.0 - smoothstep(0.0, 0.16, abs(f1 - 0.45));
      diffuseColor.rgb *= mix(1.0, mix(0.38, 1.18, plate) * (0.9 + 0.2 * f2), sdFade);
      sdH = plate * 0.22 + f2 * 0.03 - crack * 0.06;` : `
      // Palm trunk: leaf-scar rings (each a pale band over a dark groove) on a fibrous grain.
      float sdRing = 0.5 + 0.5 * sin(vSdW.y * 36.0 + sdNoise(vSdW * vec3(2.0, 0.6, 2.0)) * 2.4);
      float sdGroove = smoothstep(0.78, 1.0, sdRing);                       // a narrow dark groove under each scar
      float sdFibre = sdFbm(vec3(vSdW.x * 22.0, vSdW.y * 2.4, vSdW.z * 22.0));
      diffuseColor.rgb *= mix(1.0, (1.0 - 0.5 * sdGroove) * (0.8 + 0.4 * sdFibre), sdFade);
      sdH = (1.0 - sdGroove) * 0.1 + sdFibre * 0.05;`}
    }
  }`;
    const albedo = kind === 'bark' || kind === 'ringbark' ? bark : kind === 'ground' ? /* glsl */ `
  {
    sdFade = 1.0 - smoothstep(uSdFar * 0.35, uSdFar, distance(cameraPosition, vSdW));
    // World-space normal of the drawn surface (flat normal from derivatives: reliable on the heightfield).
    vec3 sdN = normalize(cross(dFdx(vSdW), dFdy(vSdW)));
    float sdSteep = smoothstep(0.55, 0.85, 1.0 - abs(sdN.y));
    float sdBroad = sdNoise(vSdW * 0.11);
    if (sdFade > 0.001) {
      float g1 = sdFbm(vSdW * vec3(1.6, 0.0, 1.6));
      float g2 = sdNoise(vSdW * vec3(6.5, 0.0, 6.5));
      // Pebble specks: a round spot at a random point in some 25 cm cells (soft edge, never a square).
      vec2 sdC = floor(vSdW.xz * 4.0), sdF = fract(vSdW.xz * 4.0);
      vec2 sdO = vec2(sdHash(vec3(sdC, 1.0)), sdHash(vec3(sdC, 2.0))) * 0.6 + 0.2;
      float sdR = 0.06 + 0.1 * sdHash(vec3(sdC, 3.0));
      float specks = step(0.78, sdHash(vec3(sdC, 4.0))) * (1.0 - smoothstep(sdR * 0.6, sdR, length(sdF - sdO)));
      // Grain and clods; damp darker hollows; pale pebble specks; strata on the steep faces.
      diffuseColor.rgb *= mix(1.0, 0.8 + 0.42 * g1, sdFade);
      diffuseColor.rgb *= mix(1.0, 0.92 + 0.16 * g2, sdFade * 0.8);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.3 + 0.025, specks * sdFade * 0.45);
      float sdBands = 0.5 + 0.5 * sin(vSdW.y * 4.2 + g1 * 5.0);
      diffuseColor.rgb *= mix(1.0, 0.78 + 0.34 * sdBands, sdSteep * sdFade);
      sdH = g1 * 0.06 + g2 * 0.012 - specks * 0.01 + sdBands * sdSteep * 0.05;
    }
    // Large, gentle tonal drift (visible at any distance): breaks up the vertex-colour blotches.
    diffuseColor.rgb *= 0.93 + 0.14 * sdBroad;
  }` : /* glsl */ `
  {
    sdFade = 1.0 - smoothstep(uSdFar * 0.35, uSdFar, distance(cameraPosition, vSdW));
    if (sdFade > 0.001) {
      float r1 = sdFbm(vSdW * 2.3);
      float r2 = sdNoise(vSdW * 9.0);
      // Fine cracks: thin dark lines where a stretched noise crosses its middle.
      // Thin cracks where a stretched noise crosses its middle; the width follows the pixel footprint (no aliasing) and
      // they fade out sooner than the grain.
      float sdCn = sdNoise(vSdW * vec3(2.4, 5.2, 2.4)) - 0.5;
      float sdW = max(0.012, fwidth(sdCn) * 1.2);
      float crack = ${kind === 'cave' ? '0.0' : '1.0'} * (1.0 - smoothstep(0.0, sdW, abs(sdCn))) * (1.0 - smoothstep(uSdFar * 0.15, uSdFar * 0.4, distance(cameraPosition, vSdW)));
      diffuseColor.rgb *= mix(1.0, (0.8 + 0.38 * r1) * (0.93 + 0.14 * r2) * (1.0 - crack * 0.14), sdFade);
      sdH = r1 * 0.08 + r2 * 0.015 - crack * 0.015;
    }
  }`;
    const bump = /* glsl */ `
  if (sdFade > 0.001) {
    // Bump from the procedural height (screen-space derivatives, as three's bump map does).
    vec3 sdSx = dFdx(-vViewPosition), sdSy = dFdy(-vViewPosition);
    vec3 sdR1 = cross(sdSy, normal), sdR2 = cross(normal, sdSx);
    float sdDet = dot(sdSx, sdR1) * faceDirection;
    vec2 sdD = vec2(dFdx(sdH), dFdy(sdH)) * sdFade;
    vec3 sdGrad = sign(sdDet) * (sdD.x * sdR1 + sdD.y * sdR2);
    normal = normalize(abs(sdDet) * normal - sdGrad);
  }`;
    shader.fragmentShader = head + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>\n${albedo}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${bump}`);
  };
  mat.needsUpdate = true;
}
