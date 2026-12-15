// Far-distance tree stand-ins (performance phase 1). An island seen from a kilometre or more away is a handful of pixels per tree, so
// drawing its forest with the ~1,000-triangle "low" tier (24 instanced draws per island, ~400k triangles) is wasted work. This module builds
// ONE tiny merged mesh per tree kind (crown + trunk, vertex-coloured, 20-100 triangles) and draws a whole island's forest of a kind with a
// single instanced draw: the same positions, heights, widths and tints as the detailed trees, so the island keeps its silhouette, its colour
// and its density and only loses detail nobody can see. Dead trees (the haunted island) get a bare-branch version.
//
// Pure geometry + a small instancing helper: no textures, deterministic. The forest (forest.ts) and the haunted view switch to it by distance.
import * as THREE from 'three';
import type { Tree, TreeKind } from '@ahoy/shared';

/** Collects one indexed mesh with vertex colours. */
class Acc {
  pos: number[] = []; nrm: number[] = []; col: number[] = []; idx: number[] = [];
  add(g: THREE.BufferGeometry, m: THREE.Matrix4, bottom: THREE.Color, top: THREE.Color, yMin: number, yMax: number): void {
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), base = this.pos.length / 3, v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(m), c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m);
      this.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); this.nrm.push(v.x, v.y, v.z);
      c.copy(bottom).lerp(top, THREE.MathUtils.clamp((this.pos[this.pos.length - 2]! - yMin) / Math.max(1e-6, yMax - yMin), 0, 1));
      this.col.push(c.r, c.g, c.b);
    }
    const ix = g.getIndex();
    if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i)); else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const mat4 = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): THREE.Matrix4 => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
const C = (h: string): THREE.Color => new THREE.Color(h);

/** The shapes (1 unit tall, base at the origin, like every tree model): a rounded crown on a short trunk, a cone, a flat frond crown, a shrub. */
function build(kind: TreeKind): THREE.BufferGeometry {
  const a = new Acc(), bark = C('#6b5238'), barkTop = C('#7d6244');
  switch (kind) {
    case 'broadleaf': {
      a.add(new THREE.CylinderGeometry(0.035, 0.055, 0.5, 5, 1), mat4(0, 0.25, 0), bark, barkTop, 0, 0.5);
      a.add(new THREE.IcosahedronGeometry(0.46, 1), mat4(0, 0.7, 0, 1, 0.78, 1), C('#7a9a62'), C('#d8ecc0'), 0.33, 1.06);
      break;
    }
    case 'pine': {
      a.add(new THREE.CylinderGeometry(0.025, 0.045, 0.3, 5, 1), mat4(0, 0.15, 0), bark, barkTop, 0, 0.3);
      a.add(new THREE.ConeGeometry(0.3, 0.55, 8, 1), mat4(0, 0.5, 0), C('#6f9a74'), C('#cfe8d0'), 0.22, 0.78);
      a.add(new THREE.ConeGeometry(0.2, 0.42, 8, 1), mat4(0, 0.78, 0), C('#78a67c'), C('#dcf0dc'), 0.56, 1);
      break;
    }
    case 'palm': {
      a.add(new THREE.CylinderGeometry(0.022, 0.04, 0.86, 5, 1), mat4(0, 0.43, 0), C('#8a7a60'), C('#a89a80'), 0, 0.86);
      a.add(new THREE.ConeGeometry(0.42, 0.2, 7, 1, true), mat4(0, 0.9, 0), C('#7ab050'), C('#b4dc84'), 0.8, 1);
      break;
    }
    default: {   // bush
      a.add(new THREE.IcosahedronGeometry(0.5, 1), mat4(0, 0.3, 0, 1, 0.62, 1), C('#7a9a62'), C('#d8ecc0'), 0, 0.62);
    }
  }
  return a.geometry();
}

/** A bare dead tree: a trunk with three forked limbs (~30 triangles). */
function buildDead(): THREE.BufferGeometry {
  const a = new Acc(), c0 = C('#5a554a'), c1 = C('#8b857a');
  a.add(new THREE.CylinderGeometry(0.02, 0.05, 0.7, 4, 1), mat4(0, 0.35, 0), c0, c1, 0, 0.7);
  for (let i = 0; i < 3; i++) {
    const ang = i * 2.1 + 0.4, g = new THREE.CylinderGeometry(0.006, 0.02, 0.42, 3, 1);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(Math.cos(ang) * 0.09, 0.78, Math.sin(ang) * 0.09), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(ang) * 0.6, 0, -Math.cos(ang) * 0.6)), new THREE.Vector3(1, 1, 1));
    a.add(g, m, c0, c1, 0.5, 1.1);
  }
  return a.geometry();
}

const geoCache = new Map<string, THREE.BufferGeometry>();
export const silhouetteGeometry = (kind: TreeKind | 'dead'): THREE.BufferGeometry => {
  let g = geoCache.get(kind);
  if (!g) { g = kind === 'dead' ? buildDead() : build(kind); geoCache.set(kind, g); }
  return g;
};
export const silhouetteTriangles = (kind: TreeKind | 'dead'): number => { const g = silhouetteGeometry(kind); return (g.getIndex()?.count ?? 0) / 3; };

export interface Silhouettes {
  group: THREE.Group;
  /** Triangles of every draw together. */
  triangles: number;
  dispose(): void;
}

/**
 * One instanced draw per tree kind for these trees. `matrixOf` gives each tree's transform (island-local, the same one the detailed trees use),
 * `tintOf` its foliage colour. The material is shared by the island and unlit by shadows: stand-ins never cast shadows.
 */
export function buildSilhouettes(trees: readonly Tree[], matrixOf: (t: Tree, k: TreeKind) => THREE.Matrix4, tintOf: (t: Tree, k: TreeKind) => THREE.Color, name = 'forest:silhouette'): Silhouettes {
  const group = new THREE.Group(); group.name = name;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const made: THREE.InstancedMesh[] = [];
  let triangles = 0;
  for (const kind of ['palm', 'broadleaf', 'pine', 'bush'] as const) {
    const list = trees.filter(t => t.kind === kind && !t.dead);
    if (!list.length) continue;
    const im = new THREE.InstancedMesh(silhouetteGeometry(kind), mat, list.length);
    list.forEach((t, i) => { im.setMatrixAt(i, matrixOf(t, kind)); im.setColorAt(i, tintOf(t, kind)); });
    im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = false; im.receiveShadow = false; im.userData.skipAutoShadow = true;
    im.computeBoundingSphere(); if (im.boundingSphere) im.boundingSphere.radius += 4; im.frustumCulled = true;
    group.add(im); made.push(im); triangles += silhouetteTriangles(kind) * list.length;
  }
  return { group, triangles, dispose() { for (const m of made) { group.remove(m); m.dispose(); } mat.dispose(); group.removeFromParent(); } };
}

/** The dead trees of an island (flagged `dead` in its layout) as bare-branch stand-ins: one draw. */
export function buildDeadSilhouettes(trees: readonly Tree[], matrixOf: (t: Tree) => THREE.Matrix4, name = 'deadwood:silhouette'): Silhouettes {
  const group = new THREE.Group(); group.name = name;
  const list = trees.filter(t => t.dead);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const made: THREE.InstancedMesh[] = [];
  let triangles = 0;
  if (list.length) {
    const im = new THREE.InstancedMesh(silhouetteGeometry('dead'), mat, list.length);
    list.forEach((t, i) => { im.setMatrixAt(i, matrixOf(t)); im.setColorAt(i, new THREE.Color('#d8d4c8')); });
    im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = false; im.receiveShadow = false; im.userData.skipAutoShadow = true;
    im.computeBoundingSphere(); if (im.boundingSphere) im.boundingSphere.radius += 4; im.frustumCulled = true;
    group.add(im); made.push(im); triangles = silhouetteTriangles('dead') * list.length;
  }
  return { group, triangles, dispose() { for (const m of made) { group.remove(m); m.dispose(); } mat.dispose(); group.removeFromParent(); } };
}
