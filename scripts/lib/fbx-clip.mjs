// Mixamo FBX animations for the offline bakers (Node only, no DOM): the FBX is parsed with three's FBXLoader, sampled with an
// AnimationMixer, and exposed through the same small interface as the GLB `Clip` in bake-gait.mjs
//   nodes[i].name, parent[i], duration, find(regex) -> node index, world(t) -> column-major 4x4 per node (array of 16 numbers).
// Mixamo files hold a skeleton and one clip, no mesh. Units are centimetres, Y up, the character faces +Z with its left on +X.
import fs from 'node:fs';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';

// The with-skin exports also carry a mesh and its embedded textures; the bakers only read the skeleton and the clip, and there is no DOM here to decode images: skip them.
THREE.TextureLoader.prototype.load = function () { return new THREE.Texture(); };

export class FbxClip {
  constructor(file) {
    const b = fs.readFileSync(file);
    this.root = new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), '');
    this.clip = this.root.animations[0];
    if (!this.clip) throw new Error(`${file}: no animation`);
    this.duration = this.clip.duration;
    this.objs = []; this.root.traverse((o) => { if (o.isBone || o === this.root) this.objs.push(o); });
    this.objs = this.objs.filter((o) => o.isBone);
    this.nodes = this.objs.map((o) => ({ name: o.name }));
    const idx = new Map(this.objs.map((o, i) => [o, i]));
    this.parent = this.objs.map((o) => (o.parent && idx.has(o.parent) ? idx.get(o.parent) : -1));
    this.byName = new Map(this.nodes.map((n, i) => [n.name, i]));
    // the unanimated skeleton is the T-pose every Mixamo file carries: the reference for rotation deltas
    this.root.updateMatrixWorld(true);
    this.rest = this.objs.map((o) => Array.from(o.matrixWorld.elements));
    this.mixer = new THREE.AnimationMixer(this.root);
    this.mixer.clipAction(this.clip).play();
  }
  find(re) { const i = this.nodes.findIndex((n) => re.test(n.name)); if (i < 0) throw new Error(`joint ${re} not found`); return i; }
  /** World matrices of every bone at time t (column-major, like glTF). */
  world(t) {
    this.mixer.setTime(Math.min(t, this.duration));
    this.root.updateMatrixWorld(true);
    return this.objs.map((o) => Array.from(o.matrixWorld.elements));
  }
}
