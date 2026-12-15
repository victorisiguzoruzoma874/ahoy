// Muzzle flash for gun shots: at the mouth of the carried gun prop (the muzzle recorded on its geometry, characters/props.ts), a short
// additive flame cone and glow, a spray of hot sparks thrown down the barrel, a drift of powder smoke, and a thin tracer along the line of fire.
// Everything is pooled (no allocation per shot) and additive / unlit: no light is added to the scene, so no shader is rebuilt when a shot is fired.
// The shot is anchored to the real muzzle every frame of the flash, so it follows the recoil of the animation. The caller adds `group` to the scene
// and calls update(dt) every frame.
import * as THREE from 'three';
import type { WeaponDef } from '@ahoy/shared';
import type { Character } from './characters';
import type { Quality } from '../state/store';
import { muzzleAnchor } from './characters/props';

interface Particle { x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; life: number; r: number; g: number; b: number; on: boolean }
interface Shot { on: boolean; ch: Character | null; gun: THREE.Mesh | null; clock: number; life: number; big: number; burst: boolean; len: number }

const FLASH_LIFE = 0.075, TRACER_LIFE = 0.09;
const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _e = new THREE.Vector3(), _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _ref = new THREE.Vector3();

let dotTex: THREE.Texture | null = null;
/** Soft round sprite for the particles (a radial falloff drawn once). */
function dot(): THREE.Texture {
  if (dotTex) return dotTex;
  const N = 32, data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = (x + 0.5) / N * 2 - 1, dy = (y + 0.5) / N * 2 - 1, r = Math.min(1, Math.hypot(dx, dy)), a = Math.pow(1 - r, 1.6), i = (y * N + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = Math.round(a * 255);
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat); t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace;
  return (dotTex = t);
}

/** The visible gun prop on a figure: a mesh child of the root whose geometry records a muzzle. */
export function findGun(ch: Character): THREE.Mesh | null {
  for (const o of ch.root.children) { const m = o as THREE.Mesh; if (m.isMesh && m.visible && m.geometry && muzzleAnchor(m.geometry)) return m; }
  return null;
}

export class MuzzleFx {
  readonly group = new THREE.Group();
  private shots: Shot[] = [];
  private flame: THREE.Mesh[] = []; private glow: THREE.Sprite[] = []; private tracer: THREE.Mesh[] = [];
  private sparks: Particle[] = []; private smoke: Particle[] = [];
  private sparkGeo: THREE.BufferGeometry; private smokeGeo: THREE.BufferGeometry;
  private sparkPts: THREE.Points; private smokePts: THREE.Points;
  private materials: THREE.Material[] = [];
  private cs = 0; private cm = 0;
  private disposed = false;

  constructor(quality: Quality = 'high') {
    this.group.name = 'muzzle-fx';
    const low = quality === 'low', nShots = low ? 2 : 4, nSpark = low ? 20 : 56, nSmoke = low ? 8 : 20;
    const flameMat = new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide });
    const tracerMat = new THREE.MeshBasicMaterial({ color: '#ffe9b0', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide });
    const glowMat = new THREE.SpriteMaterial({ map: dot(), color: '#ffd27a', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
    this.materials.push(flameMat, tracerMat, glowMat);
    // Flame: a cone whose tip points away from the muzzle (along +Y, rotated onto the barrel direction); tracer: a unit-length quad along +Y.
    const cone = new THREE.ConeGeometry(0.05, 0.42, 7, 1, true); cone.translate(0, 0.21, 0);
    const quad = new THREE.PlaneGeometry(0.014, 1); quad.translate(0, 0.5, 0);
    for (let i = 0; i < nShots; i++) {
      this.shots.push({ on: false, ch: null, gun: null, clock: 0, life: FLASH_LIFE, big: 1, burst: false, len: 12 });
      const f = new THREE.Mesh(cone, flameMat.clone()); f.visible = false; f.frustumCulled = false; f.renderOrder = 8; this.flame.push(f); this.group.add(f); this.materials.push(f.material as THREE.Material);
      const g = new THREE.Sprite(glowMat.clone()); g.visible = false; g.renderOrder = 9; this.glow.push(g); this.group.add(g); this.materials.push(g.material);
      const t = new THREE.Mesh(quad, tracerMat.clone()); t.visible = false; t.frustumCulled = false; t.renderOrder = 8; this.tracer.push(t); this.group.add(t); this.materials.push(t.material as THREE.Material);
    }
    const mk = (n: number, size: number, additive: boolean) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
      const mat = new THREE.PointsMaterial({ size, map: dot(), vertexColors: true, transparent: true, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false, fog: false, toneMapped: false, sizeAttenuation: true });
      this.materials.push(mat);
      const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = additive ? 9 : 7; pts.visible = false; this.group.add(pts);
      return { geo, pts };
    };
    const sp = mk(nSpark, 0.075, true), sm = mk(nSmoke, 0.5, false);
    this.sparkGeo = sp.geo; this.sparkPts = sp.pts; this.smokeGeo = sm.geo; this.smokePts = sm.pts;
    const blank = (): Particle => ({ x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1, r: 1, g: 1, b: 1, on: false });
    for (let i = 0; i < nSpark; i++) this.sparks.push(blank());
    for (let i = 0; i < nSmoke; i++) this.smoke.push(blank());
  }

  /** A shot leaves `ch`'s gun now (call at the press: the flash is placed from the next frame's pose). */
  fire(ch: Character, w: Pick<WeaponDef, 'kind' | 'family' | 'reach'>): void {
    if (this.disposed || w.kind !== 'ranged') return;
    let s = this.shots.find((x) => !x.on);
    if (!s) s = this.shots.reduce((a, b) => (a.clock > b.clock ? a : b));   // all busy: recycle the oldest
    s.on = true; s.ch = ch; s.gun = null; s.clock = 0; s.burst = false;
    const rifle = w.family === 'rifle';
    s.big = rifle ? 1.45 : 1; s.life = rifle ? FLASH_LIFE * 1.25 : FLASH_LIFE; s.len = Math.min(26, Math.max(8, w.reach * 0.6));
  }

  /** Active shots (tests / budget). */
  active(): number { let n = 0; for (const s of this.shots) if (s.on) n++; return n; }

  update(dt: number): void {
    if (this.disposed) return;
    this.shots.forEach((s, i) => { if (s.on) this.step(s, i, dt); });
    this.stepParticles(dt);
  }

  /** World muzzle position and barrel direction of the shot's gun this frame, or false when the figure or gun is gone. */
  private locate(s: Shot): boolean {
    const ch = s.ch; if (!ch || !ch.root.parent) return false;
    if (!s.gun || !s.gun.visible || s.gun.parent !== ch.root) s.gun = findGun(ch);
    const g = s.gun, a = g ? muzzleAnchor(g.geometry) : null;
    if (!g || !a) return false;
    ch.root.updateWorldMatrix(true, false); g.updateWorldMatrix(false, false);
    _p.set(a[0], a[1], a[2]).applyMatrix4(g.matrixWorld);
    _d.set(0, 0, 1).transformDirection(g.matrixWorld);
    return true;
  }

  private step(s: Shot, i: number, dt: number): void {
    s.clock += dt;
    const flame = this.flame[i], glow = this.glow[i], tracer = this.tracer[i];
    if (s.clock > Math.max(s.life, TRACER_LIFE) + dt) { s.on = false; s.ch = null; s.gun = null; flame.visible = glow.visible = tracer.visible = false; return; }
    if (!this.locate(s)) { s.on = false; flame.visible = glow.visible = tracer.visible = false; return; }
    // Flame: base at the muzzle, tip along the barrel; it flares fast and is gone in a few frames.
    const k = s.clock / s.life;
    if (k < 1) {
      const sc = (0.55 + 1.1 * Math.sin(Math.min(1, k * 1.4) * Math.PI * 0.5)) * s.big, a = (1 - k) * (1 - k);
      flame.visible = true; flame.position.copy(_p); flame.quaternion.setFromUnitVectors(_up, _d); flame.scale.set(sc * (0.9 + 0.2 * Math.sin(s.clock * 190)), sc * (1.1 - 0.4 * k), sc);
      (flame.material as THREE.MeshBasicMaterial).opacity = a; (flame.material as THREE.MeshBasicMaterial).color.setHSL(0.09 + 0.05 * (1 - k), 1, 0.5 + 0.3 * (1 - k));
      glow.visible = true; glow.position.copy(_p).addScaledVector(_d, 0.05); glow.scale.setScalar((0.55 + 0.5 * (1 - k)) * s.big);
      (glow.material as THREE.SpriteMaterial).opacity = a;
    } else flame.visible = glow.visible = false;
    // The first frame the muzzle is known: throw sparks and smoke from it.
    if (!s.burst) { s.burst = true; this.burst(s); }
    // Tracer: a thin streak down the line of fire, fading in a blink.
    const tk = s.clock / TRACER_LIFE;
    if (tk < 1) { tracer.visible = true; tracer.position.copy(_p); tracer.quaternion.setFromUnitVectors(_up, _d); tracer.scale.set(1, s.len * (0.25 + 0.75 * Math.min(1, tk * 3)), 1); (tracer.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - tk); }
    else tracer.visible = false;
  }

  private burst(s: Shot): void {
    const nS = Math.min(this.sparks.length, s.big > 1.2 ? 26 : 16), nM = Math.min(this.smoke.length, s.big > 1.2 ? 8 : 5);
    const seed = s.clock * 91.7 + _p.x * 3.1 + _p.z * 7.7;
    const rnd = (k: number) => { const a = Math.sin(seed + k * 12.9898) * 43758.5453; return a - Math.floor(a); };
    // Two vectors perpendicular to the barrel: sparks fan out in its own frame.
    _ref.set(Math.abs(_d.y) > 0.9 ? 1 : 0, Math.abs(_d.y) > 0.9 ? 0 : 1, 0); _bx.crossVectors(_d, _ref).normalize(); _by.crossVectors(_d, _bx);
    for (let i = 0; i < nS; i++) {
      const p = this.sparks[this.cs]; this.cs = (this.cs + 1) % this.sparks.length;
      const sp = 3 + 7 * rnd(i), th = rnd(i + 50) * Math.PI * 2, spread = 0.1 + 0.32 * rnd(i + 99);
      _e.set(Math.cos(th), Math.sin(th), 0).multiplyScalar(spread);
      const vx = _d.x + _bx.x * _e.x + _by.x * _e.y, vy = _d.y + _bx.y * _e.x + _by.y * _e.y, vz = _d.z + _bx.z * _e.x + _by.z * _e.y;
      p.on = true; p.age = 0; p.life = 0.16 + 0.22 * rnd(i + 7); p.x = _p.x; p.y = _p.y; p.z = _p.z;
      p.vx = vx * sp; p.vy = vy * sp + 0.4; p.vz = vz * sp;
      const hot = rnd(i + 3); p.r = 1; p.g = 0.62 + 0.3 * hot; p.b = 0.18 + 0.5 * hot * hot;
    }
    for (let i = 0; i < nM; i++) {
      const p = this.smoke[this.cm]; this.cm = (this.cm + 1) % this.smoke.length;
      const sp = 0.6 + 1.6 * rnd(i + 200);
      p.on = true; p.age = 0; p.life = 0.7 + 0.7 * rnd(i + 17);
      p.x = _p.x + _d.x * 0.12 * i; p.y = _p.y + _d.y * 0.12 * i; p.z = _p.z + _d.z * 0.12 * i;
      p.vx = _d.x * sp + (rnd(i + 31) - 0.5) * 0.5; p.vy = _d.y * sp + 0.35 + rnd(i + 41) * 0.4; p.vz = _d.z * sp + (rnd(i + 61) - 0.5) * 0.5;
      const g = 0.55 + 0.25 * rnd(i + 5); p.r = g; p.g = g; p.b = g * 0.95;
    }
  }

  private stepParticles(dt: number): void {
    const run = (list: Particle[], geo: THREE.BufferGeometry, pts: THREE.Points, gravity: number, drag: number, fade: (f: number) => number): void => {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute, col = geo.getAttribute('color') as THREE.BufferAttribute;
      let any = false;
      list.forEach((p, i) => {
        if (p.on) {
          p.age += dt;
          if (p.age >= p.life) p.on = false;
          else { const k = Math.exp(-drag * dt); p.vx *= k; p.vy = p.vy * k - gravity * dt; p.vz *= k; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; any = true; }
        }
        const f = p.on ? fade(1 - p.age / p.life) : 0;
        pos.setXYZ(i, p.x, p.on ? p.y : -999, p.z); col.setXYZ(i, p.r * f, p.g * f, p.b * f);
      });
      pts.visible = any;
      if (any) { pos.needsUpdate = true; col.needsUpdate = true; }
    };
    run(this.sparks, this.sparkGeo, this.sparkPts, 6, 1.2, (f) => f);
    run(this.smoke, this.smokeGeo, this.smokePts, -0.15, 1.6, (f) => 0.32 * f * f);
  }

  dispose(): void {
    this.disposed = true;
    for (const m of this.materials) m.dispose();
    this.sparkGeo.dispose(); this.smokeGeo.dispose();
    this.flame[0]?.geometry.dispose(); this.tracer[0]?.geometry.dispose();   // one cone and one quad are shared by every shot
    this.group.removeFromParent();
  }
}
