// Island weather: the sea's day/night cycle and weather fronts (shared atmosphere.ts, drawn by world/atmosphere.ts) as the
// islands experience them (shared island-life.ts): trees and palm fronds sway with the island's wind, chimney and campfire
// smoke drift downwind, banners flutter on the towers, rain splashes on the land around the camera, the ground and roofs
// darken when wet, mist banks lie over the islands (thickest on Sleeper's Isle) and a cloud cap hugs Rumour Rock's peak.
// Lightning lights the island too. The sky is read from window.__ahoyAtmo.state, the very state the sea is lit with, so the
// islands and the sea can never disagree; without it (atmosphere off, tests) a clear noon is assumed.
//
// Everything pure (sway amplitudes, wetness easing, gating of lamps / fireflies / rain, fades, budgets) is exported and
// unit-tested; the THREE objects are built at the bottom.
import * as THREE from 'three';
import { groundY, islandLayout, islandWeather, noise2, shoreRadius, type AtmosphereState, type IslandDef, type IslandWeather } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { glowTexture } from './settlements';
import {
  easeWetness, flagWave, mistSprites, splashCount, swayFor, windVector, wetMultiplier, wetRoughness,
} from './islandlife';

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
import { hashStr } from './mesher';

// ───────── Wind in the trees (shader) ─────────

export interface WindUniforms {
  uTime: { value: number };
  /** x, z = unit wind direction; z... see below: (dirX, dirZ, amplitude m) */
  uWind: { value: THREE.Vector3 };
  uFlutter: { value: number };
}

export function makeWindUniforms(): WindUniforms {
  return { uTime: { value: 0 }, uWind: { value: new THREE.Vector3(1, 0, 0.04) }, uFlutter: { value: 0.02 } };
}

/** The GLSL that replaces three's project_vertex for instanced foliage: lean and sway growing with height above the base. */
export const SWAY_PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  float leafFlutter = sin(uWindTime * 9.0 + transformed.x * 3.1 + transformed.z * 2.3) * uFlutter * length(transformed.xz);
  mvPosition = instanceMatrix * mvPosition;
  vec3 treeBase = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
  float hgt = max(0.0, mvPosition.y - treeBase.y);
  float ph = treeBase.x * 0.13 + treeBase.z * 0.17;
  float gustWave = sin(uWindTime * 1.3 + ph) * 0.6 + sin(uWindTime * 2.7 + ph * 1.7) * 0.4;
  float bend = hgt * hgt * 0.01 * (gustWave * uWind.z + uWind.z * 0.35);
  mvPosition.x += uWind.x * bend + leafFlutter * 0.5;
  mvPosition.z += uWind.y * bend + leafFlutter * 0.5;
  mvPosition.y -= abs(bend) * 0.08;
#endif
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;
`;

/**
 * Make an (instanced) standard material sway with the island wind. The shared uniforms are updated once per frame by
 * IslandWeatherFx. Safe to call on any material: if three's chunk text is not found the material is left unchanged.
 */
export function applyWindSway(material: THREE.Material, uniforms: WindUniforms): void {
  const key = 'islandsway';
  material.customProgramCacheKey = () => key;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    if (!shader.vertexShader.includes('#include <project_vertex>')) return;
    shader.uniforms.uWindTime = uniforms.uTime;
    shader.uniforms.uWind = uniforms.uWind;
    shader.uniforms.uFlutter = uniforms.uFlutter;
    shader.vertexShader = `uniform float uWindTime;\nuniform vec3 uWind;\nuniform float uFlutter;\n${shader.vertexShader.replace('#include <project_vertex>', SWAY_PROJECT)}`;
  };
  material.needsUpdate = true;
}

// ───────── Wet surfaces ─────────

export interface WetTarget { mat: THREE.MeshStandardMaterial; color: THREE.Color; roughness: number }

export function wetTarget(mat: THREE.MeshStandardMaterial): WetTarget { return { mat, color: mat.color.clone(), roughness: mat.roughness }; }

export function applyWetness(targets: readonly WetTarget[], wet: number, flash: number): void {
  const k = wetMultiplier(wet);
  for (const t of targets) {
    t.mat.color.copy(t.color).multiplyScalar(k);
    t.mat.roughness = wetRoughness(t.roughness, wet);
    // A lightning flash lights the whole island for an instant.
    t.mat.emissive.setScalar(flash * 0.32);
  }
}

// ───────── The per-island weather rig ─────────

export interface IslandWeatherStats { splashes: number; mist: number; flags: number; wet: number; wind: number }

export class IslandWeatherFx {
  readonly group = new THREE.Group();
  readonly wind = makeWindUniforms();
  weather: IslandWeather | null = null;
  wet = 0;
  private wetTargets: WetTarget[] = [];
  private splash: { pts: THREE.Points; pos: Float32Array; age: Float32Array; n: number } | null = null;
  private mist: { s: THREE.Sprite; base: THREE.Vector3; ph: number }[] = [];
  private summit: { s: THREE.Sprite; base: THREE.Vector3; ph: number }[] = [];
  private flags: { mesh: THREE.Mesh; base: Float32Array; u: Float32Array; phase: number; pole: THREE.Object3D }[] = [];
  private mistMat: THREE.SpriteMaterial;
  private capMat: THREE.SpriteMaterial;
  private splashMat: THREE.PointsMaterial;
  private owned: { dispose(): void }[] = [];

  constructor(private def: IslandDef, private quality: Quality) {
    this.group.name = `islandweather:${def.id}`;
    const tex = glowTexture();
    this.mistMat = new THREE.SpriteMaterial({ map: tex, color: '#dfe6ea', transparent: true, depthWrite: false, opacity: 0 });
    this.capMat = new THREE.SpriteMaterial({ map: tex, color: '#eef1f3', transparent: true, depthWrite: false, opacity: 0 });
    this.splashMat = new THREE.PointsMaterial({ map: tex, color: '#dfeaf2', size: 0.5, transparent: true, depthWrite: false, opacity: 0.55, sizeAttenuation: true });
    this.owned.push(this.mistMat, this.capMat, this.splashMat);
    this.buildMist();
    this.buildSplash();
    this.buildFlags();
  }

  /** Register a material that darkens when the island is wet (and flashes with lightning). */
  addWet(mat: THREE.MeshStandardMaterial): void { this.wetTargets.push(wetTarget(mat)); }

  private buildMist(): void {
    const n = mistSprites(this.def, this.quality);
    for (let i = 0; i < n; i++) {
      const a = noise2(i * 1.7, 3.1, this.def.seed) * Math.PI * 2 * 3, r = 0.15 + 0.95 * noise2(i * 2.3, 9.7, this.def.seed);
      const R = shoreRadius(this.def, a);
      const x = Math.cos(a) * R * r, z = Math.sin(a) * R * r;
      const s = new THREE.Sprite(this.mistMat);
      const y = Math.max(groundY(this.def.x + x, this.def.z + z), 0) + 2 + 3 * noise2(i, 5.5, this.def.seed);
      s.position.set(x, y, z);
      s.scale.set(50 + 40 * noise2(i, 1.1, this.def.seed), 12, 1);
      s.userData.skipAutoShadow = true;
      s.visible = false;
      this.mist.push({ s, base: s.position.clone(), ph: i * 1.9 });
      this.group.add(s);
    }
    if (this.def.id === 'rumour_rock') {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const s = new THREE.Sprite(this.capMat);
        s.position.set(Math.cos(a) * 14, this.def.peak * 0.6, Math.sin(a) * 14);
        s.scale.set(70, 30, 1);
        s.userData.skipAutoShadow = true; s.visible = false;
        this.summit.push({ s, base: s.position.clone(), ph: i * 1.3 });
        this.group.add(s);
      }
    }
  }

  private buildSplash(): void {
    const cap = splashCount(1, this.quality);
    if (cap === 0) return;
    const pos = new Float32Array(cap * 3), age = new Float32Array(cap);
    for (let i = 0; i < cap; i++) age[i] = Math.random();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setDrawRange(0, 0);
    const pts = new THREE.Points(g, this.splashMat);
    pts.frustumCulled = false; pts.userData.skipAutoShadow = true; pts.visible = false;
    this.splash = { pts, pos, age, n: cap };
    this.owned.push(g);
    this.group.add(pts);
  }

  /** Banners on the watchtower and the lighthouse: a few triangles each, waved from the CPU. */
  private buildFlags(): void {
    for (const s of islandLayout(this.def).settlements) for (const b of s.buildings) {
      if (b.kind !== 'watchtower' && b.kind !== 'lighthouse') continue;
      const topY = Math.max(b.y, 0.4) + b.h + (b.kind === 'lighthouse' ? 2.4 : 1.2);
      const w = b.kind === 'lighthouse' ? 2.2 : 1.6, hgt = b.kind === 'lighthouse' ? 1.0 : 0.8, segs = 6;
      const verts: number[] = [], idx: number[] = [];
      const u = new Float32Array((segs + 1));
      for (let i = 0; i <= segs; i++) { u[i] = i / segs; verts.push(u[i] * w, 0, 0, u[i] * w, -hgt, 0); }
      for (let i = 0; i < segs; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mat = new THREE.MeshBasicMaterial({ color: b.kind === 'lighthouse' ? '#e8e0cf' : '#c0392b', side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(g, mat);
      const pole = new THREE.Group();
      pole.position.set(b.x - this.def.x, topY, b.z - this.def.z);
      pole.add(mesh);
      mesh.userData.skipAutoShadow = true;
      this.group.add(pole);
      this.owned.push(g, mat);
      this.flags.push({ mesh, base: new Float32Array(verts), u, phase: hashStr(b.id) * 6, pole });
    }
  }

  get stats(): IslandWeatherStats {
    return { splashes: this.splash?.pts.geometry.drawRange.count ?? 0, mist: this.mist.filter(m => m.s.visible).length, flags: this.flags.length, wet: this.wet, wind: this.weather?.wind ?? 0 };
  }

  /**
   * Per-frame update. `focus` is the camera focus in WORLD coordinates; `sky` is the shared sky; `flash` the lightning
   * flash 0..1. Returns this island's weather for the others to use (smoke drift, villagers).
   */
  update(t: number, dt: number, focus: THREE.Vector3, sky: AtmosphereState, flash: number, near: boolean): IslandWeather {
    const w = islandWeather(this.def, sky);
    this.weather = w;
    // Wind (cheap; always, so trees are right the moment you arrive).
    const sw = swayFor(w.wind, sky.storm);
    const v = windVector(w.windDirection);
    this.wind.uTime.value = t;
    this.wind.uWind.value.set(v.x, v.z, sw.amp);
    this.wind.uFlutter.value = sw.flutter;
    if (!near) return w;
    this.wet = easeWetness(this.wet, w.rain, dt);
    applyWetness(this.wetTargets, this.wet, flash);
    this.updateMist(t, w, sky);
    this.updateSplash(t, dt, focus, w);
    this.updateFlags(t, w, v);
    return w;
  }

  private updateMist(t: number, w: IslandWeather, sky: AtmosphereState): void {
    let mistA = clamp01(w.mist) * (0.22 + 0.2 * (1 - sky.daylight * 0.5));
    // Whisper Steps: a permanent cold mist that thickens at dusk and night.
    const haunted = this.def.id === 'rumour_rock';
    if (haunted) mistA = Math.max(mistA, 0.2 + 0.2 * (1 - smooth(0.12, 0.6, sky.daylight)));
    this.mistMat.opacity = mistA;
    this.mistMat.color.set(haunted ? (sky.daylight > 0.4 ? '#b9c8cc' : '#5f7090') : sky.daylight > 0.4 ? '#e6ecef' : '#7d8ba6');
    for (const m of this.mist) {
      m.s.visible = mistA > 0.01;
      if (!m.s.visible) continue;
      m.s.position.set(m.base.x + Math.sin(t * 0.05 + m.ph) * 8, m.base.y + Math.sin(t * 0.11 + m.ph * 2) * 0.8, m.base.z + Math.cos(t * 0.045 + m.ph) * 8);
    }
    const cap = w.summitCloud > 0 ? clamp01(0.45 + 0.4 * sky.cloudCover) : 0;
    this.capMat.opacity += (cap - this.capMat.opacity) * 0.05;
    for (const c of this.summit) {
      c.s.visible = this.capMat.opacity > 0.02;
      c.s.position.set(c.base.x + Math.sin(t * 0.08 + c.ph) * 10, Math.max(w.summitCloud, 4) + Math.sin(t * 0.13 + c.ph) * 1.2, c.base.z + Math.cos(t * 0.07 + c.ph) * 10);
    }
  }

  private updateSplash(t: number, dt: number, focus: THREE.Vector3, w: IslandWeather): void {
    const sp = this.splash;
    if (!sp) return;
    const want = splashCount(w.rain, this.quality);
    const cx = focus.x - this.def.x, cz = focus.z - this.def.z;
    // Only when the camera is over the island (the sea has its own rain).
    const over = Math.hypot(cx, cz) < this.def.radius * 1.4;
    const n = over ? want : 0;
    sp.pts.visible = n > 0;
    sp.pts.geometry.setDrawRange(0, n);
    if (n === 0) return;
    const R = 40;
    for (let i = 0; i < n; i++) {
      sp.age[i] += dt * (1.6 + (i % 5) * 0.2);
      if (sp.age[i] >= 1 || (sp.pos[i * 3] === 0 && sp.pos[i * 3 + 2] === 0)) {
        sp.age[i] = (sp.age[i] % 1) * 0.5;
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * R;
        const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        const gy = groundY(this.def.x + x, this.def.z + z);
        sp.pos[i * 3] = x; sp.pos[i * 3 + 1] = gy > 0.2 ? gy + 0.05 : -50; sp.pos[i * 3 + 2] = z; // -50: hidden over water
      }
    }
    sp.pts.geometry.attributes.position.needsUpdate = true;
    // Ripples grow and fade through each splash's life (shared size, so pulse it with the mean age).
    this.splashMat.size = 0.35 + 0.6 * ((t * 1.7) % 1);
    this.splashMat.opacity = 0.55 * (1 - ((t * 1.7) % 1) * 0.7) * smooth(0.05, 0.4, w.rain);
  }

  private updateFlags(t: number, w: IslandWeather, v: { x: number; z: number }): void {
    for (const f of this.flags) {
      // The cloth streams downwind: yaw so the +X axis of the mesh points along the wind.
      f.pole.rotation.y = Math.atan2(-v.z, v.x);
      const pos = f.mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < f.u.length; i++) {
        const wave = flagWave(f.u[i], t, w.wind, f.phase);
        pos.setZ(i * 2, f.base[i * 6 + 2] + wave); pos.setZ(i * 2 + 1, f.base[i * 6 + 5] + wave);
        pos.setY(i * 2 + 1, f.base[i * 6 + 4] - 0.05 * Math.sin(t * 5 + f.u[i] * 4) * w.wind);
      }
      pos.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.group.removeFromParent();
  }
}
