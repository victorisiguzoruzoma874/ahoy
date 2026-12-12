// The dead wood of Whisper Steps: every `dead` Tree of the shared layout drawn as a bare, gnarled tree (a tapered trunk that
// twists, forked leafless limbs, broken stubs; bleached grey, some charred, a few leaning or half fallen) and the dead bushes as
// brittle twig clumps. A handful of geometry variants (chosen per tree by a stable hash), instanced, scaled by the tree's
// height and girth, placed where forest.ts would have put the live tree. Vertex-coloured, no textures, no randomness
// beyond seeded hashes.
import * as THREE from 'three';
import { islandLayout, type IslandDef, type Tree } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { hashStr } from './mesher';

type V3 = [number, number, number];

/** A point on a bare limb where a bird can sit (unit-tree coordinates) and the direction the limb runs there. */
export interface Perch { p: V3; dir: V3 }
export interface BareModel { geometry: THREE.BufferGeometry; perches: Perch[]; triangles: number }

/** Small deterministic generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class Builder {
  pos: number[] = []; col: number[] = []; idx: number[] = [];
  perches: Perch[] = [];
  private c = new THREE.Color();
  ring(p: V3, d: V3, r: number, color: THREE.Color, sides: number): number {
    // Two vectors perpendicular to d.
    const ax: V3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let ux = d[1] * ax[2] - d[2] * ax[1], uy = d[2] * ax[0] - d[0] * ax[2], uz = d[0] * ax[1] - d[1] * ax[0];
    const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
    const vx = d[1] * uz - d[2] * uy, vy = d[2] * ux - d[0] * uz, vz = d[0] * uy - d[1] * ux;
    const base = this.pos.length / 3;
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      this.pos.push(p[0] + ux * ca + vx * sa, p[1] + uy * ca + vy * sa, p[2] + uz * ca + vz * sa);
      this.col.push(color.r, color.g, color.b);
    }
    return base;
  }
  /** A tapered prism from a to b; `cap` closes the far end with a pale broken face. */
  seg(a: V3, b: V3, r0: number, r1: number, c0: THREE.Color, c1: THREE.Color, sides: number, cap = false): void {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...d) || 1; d[0] /= l; d[1] /= l; d[2] /= l;
    const i0 = this.ring(a, d, r0, c0, sides), i1 = this.ring(b, d, r1, c1, sides);
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      this.idx.push(i0 + i, i1 + i, i0 + j, i0 + j, i1 + i, i1 + j);
    }
    if (cap) {
      this.c.set('#cfc6b2');
      const tip = this.ring(b, d, r1 * 0.9, this.c, sides);
      const centre = this.pos.length / 3;
      this.pos.push(b[0] + d[0] * r1 * 0.5, b[1] + d[1] * r1 * 0.5, b[2] + d[2] * r1 * 0.5); this.col.push(this.c.r, this.c.g, this.c.b);
      for (let i = 0; i < sides; i++) this.idx.push(tip + i, centre, tip + (i + 1) % sides);
    }
  }
  geometry(): BareModel {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return { geometry: g, perches: this.perches, triangles: this.idx.length / 3 };
  }
}

interface Style {
  seed: number;
  /** Trunk lean (unit sideways drift over the trunk's height). */ lean: number;
  /** Trunk length as a fraction of the tree (the top of the snag). */ trunk: number;
  /** Chance that a limb is only a broken stub. */ broken: number;
  /** Limb length factor. */ limbs: number;
  /** 0 = bleached grey, 1 = charred black. */ char: number;
  /** Fork chance per trunk segment. */ fork: number;
}
const STYLES: Style[] = [
  { seed: 11, lean: 0.06, trunk: 0.5, broken: 0.18, limbs: 1.0, char: 0.0, fork: 0.9 },    // the classic bare tree: forked, wide
  { seed: 29, lean: 0.34, trunk: 0.46, broken: 0.1, limbs: 0.9, char: 0.0, fork: 0.8 },    // wind-bent, leaning hard
  { seed: 47, lean: 0.12, trunk: 0.62, broken: 0.55, limbs: 0.6, char: 1.0, fork: 0.6 },   // burnt: black, mostly stubs
  { seed: 83, lean: -0.1, trunk: 0.8, broken: 0.35, limbs: 0.55, char: 0.3, fork: 0.45 },  // a tall snag with a snapped top
];

const BARK = ['#7b766b', '#6a655b', '#8a857a', '#5d584f'].map(c => new THREE.Color(c));
const CHAR = ['#2a2724', '#1f1d1b', '#34302b'].map(c => new THREE.Color(c));

/** One bare tree of unit height (trunk base at the origin). `depthMax` is how many forking generations the limbs get. */
function bareTree(style: Style, depthMax: number, sides: number): BareModel {
  const R = rng(style.seed * 7919), b = new Builder();
  const tmp = new THREE.Color();
  const shade = (k: number, depth: number): THREE.Color => {
    const base = style.char > 0.5 ? CHAR[Math.floor(R() * CHAR.length)] : BARK[Math.floor(R() * BARK.length)];
    tmp.copy(base);
    // Lower trunk is dirtier, high limbs bleached; a charred tree stays dark.
    if (style.char < 0.5) tmp.multiplyScalar(0.8 + 0.35 * k + (depth > 1 ? 0.1 : 0));
    else tmp.multiplyScalar(0.8 + 0.5 * k);
    return tmp.clone();
  };
  const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

  const limb = (p0: V3, dir0: V3, len: number, r0: number, depth: number): void => {
    let p = p0, dir = dir0, r = r0;
    const segs = depth === 0 ? 5 : 3;
    for (let s = 0; s < segs; s++) {
      // Gnarl: every segment turns a little, and the turning has a handedness (the twist).
      dir = norm([dir[0] + (R() - 0.5) * 0.55, dir[1] + (R() - 0.5) * 0.3 - (depth > 1 ? 0.04 : 0), dir[2] + (R() - 0.5) * 0.55]);
      const step = len / segs;
      const q: V3 = [p[0] + dir[0] * step, p[1] + dir[1] * step, p[2] + dir[2] * step];
      const r1 = r * (depth === 0 ? 0.78 : 0.6);
      const last = s === segs - 1;
      const broken = last && depth > 0 && R() < style.broken;
      b.seg(p, q, r * (s === 0 && depth === 0 ? 1.5 : 1), broken ? r1 * 1.1 : last ? Math.max(0.0012, r1 * 0.35) : r1, shade(q[1], depth), shade(q[1], depth), sides, broken);
      // A fork leaves from here.
      if (depth < depthMax && s >= (depth === 0 ? 1 : 0) && !last && R() < style.fork) {
        const sway = R() * Math.PI * 2, spread = 0.7 + R() * 0.5;
        const cd = norm([dir[0] + Math.cos(sway) * spread, dir[1] * 0.6 + 0.25 - (depth > 0 ? 0.2 * R() : 0), dir[2] + Math.sin(sway) * spread]);
        const cl = len * (depth === 0 ? 0.62 : 0.55) * style.limbs * (0.75 + 0.5 * R()) * (1 - 0.25 * Math.min(1, q[1]));
        limb(q, cd, cl, r1 * 0.8, depth + 1);
      }
      p = q; r = r1;
      if (last && depth === 1 && !broken && p[1] > 0.5) b.perches.push({ p: [p[0], p[1], p[2]], dir });
      if (broken) break;
    }
  };
  // The trunk: a few fat limbs' worth of height, drifting to one side; 2 to 3 leaders fork off the top.
  const lx = style.lean, a0 = R() * Math.PI * 2;
  limb([0, -0.02, 0], norm([Math.cos(a0) * lx, 1, Math.sin(a0) * lx]), style.trunk, 0.036, 0);
  // Exposed roots: three short ridges at the foot.
  for (let i = 0; i < 3; i++) {
    const a = a0 + i * 2.1 + R();
    b.seg([0, 0.03, 0], [Math.cos(a) * 0.07, -0.01, Math.sin(a) * 0.07], 0.016, 0.006, shade(0, 0), shade(0, 0), 4);
  }
  // The leaders: the top of the snag splits into two or three upward limbs of their own.
  const top = style.trunk * 0.9;
  const leaders = style.trunk > 0.7 ? 1 : 2 + (R() < 0.5 ? 1 : 0);
  for (let i = 0; i < leaders; i++) {
    const a = a0 + (i / leaders) * Math.PI * 2 + R();
    limb([Math.cos(a0) * lx * top, top, Math.sin(a0) * lx * top], norm([Math.cos(a) * 0.7, 1, Math.sin(a) * 0.7]), (1 - top) * (1.5 + R()) * style.limbs, 0.016, 1);
  }
  return b.geometry();
}

/** A dead bush: a brittle clump of twigs of about 0.8 unit height. */
function bareBush(sides: number): BareModel {
  const R = rng(5309), b = new Builder(), col = new THREE.Color('#6d675c'), dark = new THREE.Color('#4c473f');
  const twig = (p0: V3, dir0: V3, len: number, r: number, depth: number): void => {
    let p = p0, dir = dir0;
    for (let s = 0; s < 3; s++) {
      dir = [dir[0] + (R() - 0.5) * 0.5, dir[1] + (R() - 0.5) * 0.3, dir[2] + (R() - 0.5) * 0.5];
      const l = Math.hypot(...dir); dir = [dir[0] / l, dir[1] / l, dir[2] / l];
      const q: V3 = [p[0] + dir[0] * len / 3, p[1] + dir[1] * len / 3, p[2] + dir[2] * len / 3];
      b.seg(p, q, r, r * 0.6, s ? col : dark, col, sides);
      if (depth < 2 && s > 0 && R() < 0.7) twig(q, [dir[0] + (R() - 0.5), dir[1] * 0.7, dir[2] + (R() - 0.5)], len * 0.55, r * 0.55, depth + 1);
      p = q; r *= 0.6;
    }
  };
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2 + R() * 0.5; twig([0, 0, 0], [Math.cos(a) * 0.7, 0.8 + R() * 0.5, Math.sin(a) * 0.7], 0.55 + R() * 0.3, 0.012, 0); }
  return b.geometry();
}

export interface DeadWood {
  group: THREE.Group;
  /** Trees and bushes drawn (equals the dead trees of the layout). */
  instances: number;
  meshes: THREE.InstancedMesh[];
  /** Spots on high limbs (island-local coordinates, y in metres) where a crow can sit, and a heading. */
  perches: { x: number; y: number; z: number; yaw: number; tree: number }[];
  triangles: number;
  dispose(): void;
}

/** Hash for a tree's stable personality: variant, yaw, lean, tint. */
const hk = (t: Tree, salt: number): number => hashStr(`${t.x.toFixed(2)},${t.z.toFixed(2)}`, salt);

export function buildDeadWood(def: IslandDef, quality: Quality): DeadWood {
  const trees = islandLayout(def).trees.filter(t => t.dead);
  const depth = quality === 'low' ? 2 : 3, sides = quality === 'low' ? 4 : 5;
  const models = STYLES.map(s => bareTree(s, depth, sides));
  const bush = bareBush(quality === 'low' ? 3 : 4);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: quality !== 'low' });
  const group = new THREE.Group();
  group.name = `deadwood:${def.id}`;
  const lists: Tree[][] = models.map(() => []);
  const bushes: Tree[] = [];
  trees.forEach(t => { if (t.kind === 'bush') bushes.push(t); else lists[Math.min(models.length - 1, Math.floor(hk(t, 7) * models.length))].push(t); });

  const meshes: THREE.InstancedMesh[] = [];
  const perches: DeadWood['perches'] = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), p = new THREE.Vector3(), s = new THREE.Vector3(), tint = new THREE.Color();
  let triangles = 0, treeIndex = 0;
  const fill = (model: BareModel, list: Tree[], isBush: boolean, name: string): void => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(model.geometry, mat, list.length);
    im.name = name;
    im.castShadow = quality !== 'low'; im.receiveShadow = true; im.userData.skipAutoShadow = true;
    list.forEach((t, i) => {
      const yaw = hk(t, 1) * Math.PI * 2;
      // A tenth of the trees are half fallen; the rest stand a few degrees out of true.
      const fallen = !isBush && hk(t, 2) < 0.1;
      const tilt = isBush ? 0 : fallen ? 0.35 + hk(t, 3) * 0.35 : (hk(t, 3) - 0.5) * 0.12;
      q.setFromEuler(e.set(tilt, yaw, 0));
      const g = t.w ?? 1;
      p.set(t.x - def.x, t.y - 0.1, t.z - def.z);
      s.set(t.h * g, t.h, t.h * g);
      m4.compose(p, q, s);
      im.setMatrixAt(i, m4);
      // Tint: bleached silver to dirty brown-grey, a few much darker.
      const k = 0.8 + hk(t, 4) * 0.45, warm = hk(t, 5) * 0.12;
      tint.setRGB(k, k - warm * 0.3, k - warm);
      im.setColorAt(i, tint);
      if (!isBush && fallen === false) {
        for (const pc of model.perches) {
          const v = new THREE.Vector3(pc.p[0], pc.p[1], pc.p[2]).multiply(s).applyQuaternion(q).add(p);
          perches.push({ x: v.x, y: v.y, z: v.z, yaw: Math.atan2(pc.dir[0], pc.dir[2]) + yaw, tree: treeIndex });
        }
      }
      treeIndex++;
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    triangles += model.triangles * list.length;
    meshes.push(im); group.add(im);
  };
  models.forEach((m, i) => fill(m, lists[i], false, `deadtree:${i}`));
  fill(bush, bushes, true, 'deadbush');
  return {
    group, instances: trees.length, meshes, perches, triangles,
    dispose() {
      for (const m of models) m.geometry.dispose();
      bush.geometry.dispose();
      mat.dispose();
      for (const im of meshes) im.dispose();
      group.removeFromParent();
    },
  };
}
