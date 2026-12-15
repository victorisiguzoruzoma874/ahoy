#!/usr/bin/env node
// Builds packages/client/public/models/characters/axe-captain.glb and packages/client/src/world/characters/axe-captain-data.ts from the Mixamo exports in the
// repository root (git-excluded inputs: the "Standing *.fbx" / "Crouch *.fbx" / "Unarmed *.fbx" files carry the skinned "Brute" character with his battle axe and
// one clip each; the rifle clips are mesh-free exports of the same skeleton).
//
//   1. the character (nine skinned meshes on a 72-joint Mixamo skeleton, 33 k triangles) is read with three's FBXLoader, welded (the FBX stores every triangle
//      with its own three vertices), scaled from centimetres to metres so he stands AXE_CAPTAIN_HEIGHT_M tall on y = 0 facing +Z, and written as one glTF skin;
//   2. the battle axe is bound to the right hand only: it is written as a plain mesh in the hand's own space (a child of the RightHand joint), so the game can
//      move it between the hand and the back (drawing and sheathing) without a skinned draw;
//   3. every clip is read from its own FBX, its horizontal root motion removed (the body is placed by the game), rotation tracks kept at 30 fps;
//   4. the textures are shrunk with ffmpeg (1024 px colour / normal maps for the body and axe, 512 px for the rest; cut-out hair and lashes keep their alpha);
//   5. the clip lengths, travel speeds and the cut points of the combos are written to the data file.
// Usage: node scripts/build-axe-captain.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { BinBuilder, writeGlb } from './lib/glb-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GLB = path.join(ROOT, 'packages/client/public/models/characters/axe-captain.glb');
const DATA = path.join(ROOT, 'packages/client/src/world/characters/axe-captain-data.ts');
export const HEIGHT_M = 2.2;

// ───────── clips ─────────
// id → source file; loop = a seamless cycle. `gun` clips are the small mesh-free exports (another rig scale: the hips are rescaled to this body).
const CLIPS = [
  { id: 'idle', file: 'Standing Idle Looking Ver. 1.fbx', loop: true },
  { id: 'walk', file: 'Walking.fbx', loop: true },
  { id: 'walkBack', file: 'Standing Walk Back.fbx', loop: true },
  { id: 'walkLeft', file: 'Standing Walk Left.fbx', loop: true },
  { id: 'run', file: 'Running.fbx', loop: true },
  { id: 'runBack', file: 'Standing Run Back.fbx', loop: true },
  { id: 'turnLeft', file: 'Standing Turn Left 90.fbx', loop: false },
  { id: 'crouch', file: 'Crouch Idle.fbx', loop: true },
  { id: 'standUp', file: 'Crouch To Standing Idle.fbx', loop: false },
  { id: 'draw', file: 'Unarmed Equip Over Shoulder.fbx', loop: false },
  { id: 'sheathe', file: 'Standing Disarm Over Shoulder.fbx', loop: false },
  { id: 'sheatheUnder', file: 'Standing Disarm Underarm.fbx', loop: false },
  { id: 'combo1', file: 'Standing Melee Combo Attack Ver. 1.fbx', loop: false },
  { id: 'combo2', file: 'Standing Melee Combo Attack Ver. 2.fbx', loop: false },
  { id: 'combo3', file: 'Standing Melee Combo Attack Ver. 3.fbx', loop: false },
  { id: 'backhand', file: 'Standing Melee Attack Backhand.fbx', loop: false },
  { id: 'downward', file: 'Standing Melee Attack Downward.fbx', loop: false },
  { id: 'spin', file: 'Standing Melee Attack 360 Low.fbx', loop: false },
  { id: 'kick', file: 'Standing Melee Attack Kick Ver. 2.fbx', loop: false },
  { id: 'leap', file: 'Standing Melee Run Jump Attack.fbx', loop: false },
  { id: 'react', file: 'Standing React Large From Right.fbx', loop: false },
  { id: 'taunt', file: 'Standing Taunt Chest Thump.fbx', loop: false },
  { id: 'rifleAim', file: 'Rifle Aiming Idle.fbx', loop: true, gun: true },
  { id: 'rifleFire', file: 'Firing Rifle.fbx', loop: false, gun: true },
  { id: 'blockReact', file: 'Standing Block React Large.fbx', loop: false, gun: true },
  { id: 'swim', file: 'Swimming.fbx', loop: true, gun: true },
  { id: 'tread', file: 'Treading Water.fbx', loop: true, gun: true },
];

// ───────── FBX in Node ─────────
const blobs = new Map(); let blobN = 0;
URL.createObjectURL = (b) => { const u = `blob:axe/${blobN++}`; blobs.set(u, b); return u; };
THREE.TextureLoader.prototype.load = function (url) { const t = new THREE.Texture(); t.userData.url = String(url); return t; };
const readFbx = (file) => { const b = fs.readFileSync(path.join(ROOT, file)); return new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), ''); };
const r6 = (x) => Math.round(x * 1e6) / 1e6;
function ffmpegPath() {
  const ff = process.env.FFMPEG || spawnSync('python3', ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).stdout.trim();
  if (!ff || !fs.existsSync(ff)) throw new Error('ffmpeg not found (set FFMPEG=/path/to/ffmpeg): the pictures have to be shrunk');
  return ff;
}

export async function build() {
  const missing = CLIPS.filter((c) => !fs.existsSync(path.join(ROOT, c.file)));
  if (missing.length) throw new Error(`missing source files: ${missing.map((c) => c.file).join(', ')}`);
  const ref = readFbx('Standing Walk Forward.fbx'); ref.updateMatrixWorld(true);
  // FBXLoader repeats the skeleton under every mesh; the top-level one (a direct child of the file's root) is the character's.
  const bones = []; ref.children.find((o) => o.isBone && o.name === 'mixamorigHips').traverse((o) => { if (o.isBone && !bones.some((x) => x.name === o.name)) bones.push(o); });
  const boneIndex = new Map(bones.map((b, i) => [b.name, i]));
  const skinned = []; ref.traverse((o) => { if (o.isSkinnedMesh) skinned.push(o); });
  const axeMesh = skinned.find((m) => m.name === 'BattleAxe_GEO');
  const bodyMeshes = skinned.filter((m) => m !== axeMesh);

  // Height: the sole of the shoe to the top of the hair, in the bind pose, scales the model to HEIGHT_M.
  const box = new THREE.Box3(); for (const m of bodyMeshes) if (!/Earrings/.test(m.name)) box.expandByObject(m);
  const F = HEIGHT_M / (box.max.y - box.min.y), footY = box.min.y;
  const hipsBone = bones.find((b) => b.name === 'mixamorigHips');
  const bindHipsY = hipsBone.position.y;

  const j = { asset: { version: '2.0', generator: 'ahoy build-axe-captain.mjs' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], meshes: [], skins: [], materials: [], textures: [], images: [], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }], accessors: [], bufferViews: [], animations: [] };
  // nodes: 0 root, 1.. one per bone (same order as `bones`), then the mesh nodes.
  const rootNode = { name: 'AxeCaptain', children: [] }; j.nodes.push(rootNode);
  bones.forEach((b, i) => {
    const n = { name: b.name };
    const p = b.position.clone().multiplyScalar(F); if (b === hipsBone) p.y -= footY * F;   // feet on y = 0
    n.translation = p.toArray().map(r6);
    const q = b.quaternion; if (Math.abs(q.w - 1) > 1e-7) n.rotation = [q.x, q.y, q.z, q.w].map(r6);
    n.children = [...new Set(b.children.filter((c) => c.isBone && boneIndex.has(c.name) && boneIndex.get(c.name) !== i).map((c) => boneIndex.get(c.name) + 1))];
    if (!n.children.length) delete n.children;
    j.nodes.push(n);
  });
  rootNode.children.push(boneIndex.get('mixamorigHips') + 1);
  const jointsOf = bones.map((_, i) => i + 1);
  // inverse bind matrices: bone-local <- model space, metres, feet on y = 0 (the model's own bind pose, whatever the skeleton node transforms are)
  const worldCm = bones.map((b) => b.matrixWorld.clone());
  const fit = new THREE.Matrix4().makeScale(F, F, F).premultiply(new THREE.Matrix4().makeTranslation(0, -footY * F, 0));   // cm model space -> metre model space
  const ibm = new Float32Array(bones.length * 16);
  // a bone's world matrix in metre space keeps unit axes: only its translation is scaled (and lifted so the soles are on y = 0)
  bones.forEach((_, i) => { const w = worldCm[i].clone(); w.elements[12] *= F; w.elements[13] = w.elements[13] * F - footY * F; w.elements[14] *= F; w.invert().toArray(ibm, i * 16); });

  const b = new BinBuilder(j, Buffer.alloc(0));
  const pad = () => { const p = (4 - b.len % 4) % 4; if (p) { b.chunks.push(Buffer.alloc(p)); b.len += p; } };
  j.skins.push({ inverseBindMatrices: b.add(ibm, 'MAT4', 5126), joints: jointsOf, skeleton: boneIndex.get('mixamorigHips') + 1 });

  // ── textures ──
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'axe-'));
  const imageOf = new Map();   // key: blob url + size + mode -> texture index
  const addTexture = (url, maxPx, alpha) => {
    const blob = blobs.get(url); if (!blob) return undefined;
    const key = `${url}|${maxPx}|${alpha}`; if (imageOf.has(key)) return imageOf.get(key);
    const src = path.join(tmp, `s${imageOf.size}.${blob.type.includes('jpeg') ? 'jpg' : 'png'}`), out = path.join(tmp, `o${imageOf.size}.${alpha ? 'png' : 'jpg'}`);
    fs.writeFileSync(src, Buffer.from(blob.__bytes));
    const r = spawnSync(ffmpegPath(), ['-v', 'error', '-y', '-i', src, '-vf', `scale='min(${maxPx},iw)':-2`, ...(alpha ? [] : ['-q:v', '3']), out]);
    if (r.status !== 0) throw new Error(`ffmpeg failed for ${url}: ${r.stderr}`);
    const data = fs.readFileSync(out); pad();
    j.bufferViews.push({ buffer: 0, byteOffset: b.len, byteLength: data.length }); b.chunks.push(data); b.len += data.length;
    j.images.push({ bufferView: j.bufferViews.length - 1, mimeType: alpha ? 'image/png' : 'image/jpeg' });
    j.textures.push({ sampler: 0, source: j.images.length - 1 });
    imageOf.set(key, j.textures.length - 1); return j.textures.length - 1;
  };
  // Blob bytes: read them out now (Blob.arrayBuffer is async).
  for (const [u, bl] of blobs) bl.__bytes = new Uint8Array(await bl.arrayBuffer());

  const matIndex = new Map();
  const addMaterial = (m, isAxe) => {
    if (matIndex.has(m)) return matIndex.get(m);
    const cut = /hair|moustache|lash|eyebrow/i.test(m.name), px = isAxe || /body/i.test(m.name) ? 1024 : 512;
    const pbr = { metallicFactor: isAxe ? 0.55 : 0, roughnessFactor: isAxe ? 0.5 : /eye/i.test(m.name) ? 0.15 : 0.78 };
    if (m.map?.userData.url) { const t = addTexture(m.map.userData.url, px, cut); if (t !== undefined) pbr.baseColorTexture = { index: t }; }
    if (!pbr.baseColorTexture) pbr.baseColorFactor = [m.color.r, m.color.g, m.color.b, 1];
    const gm = { name: m.name || 'material', pbrMetallicRoughness: pbr };
    if (m.normalMap?.userData.url) { const t = addTexture(m.normalMap.userData.url, px, false); if (t !== undefined) gm.normalTexture = { index: t }; }
    if (cut) { gm.alphaMode = 'MASK'; gm.alphaCutoff = 0.4; gm.doubleSided = true; }
    j.materials.push(gm); matIndex.set(m, j.materials.length - 1); return j.materials.length - 1;
  };

  // ── skinned meshes (welded) ──
  let tris = 0, verts = 0;
  for (const mesh of bodyMeshes) {
    const g = mesh.geometry, pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
    const remap = mesh.skeleton.bones.map((bn) => boneIndex.get(bn.name));
    const mats = [].concat(mesh.material), groups = g.groups?.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : pos.count, materialIndex: 0 }];
    const key2v = new Map(), P = [], N = [], U = [], J = [], W = [];
    const vertexOf = (i) => {
      const jn = [0, 0, 0, 0], wt = [0, 0, 0, 0]; let ws = 0;
      for (let k = 0; k < 4; k++) { jn[k] = remap[si.getComponent(i, k)] ?? 0; wt[k] = sw.getComponent(i, k); ws += wt[k]; }
      if (ws > 0) for (let k = 0; k < 4; k++) wt[k] /= ws; else { jn[0] = 0; wt[0] = 1; }
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(fit);
      const nn = new THREE.Vector3().fromBufferAttribute(nor, i).transformDirection(mesh.matrixWorld);
      const t = uv ? [uv.getX(i), 1 - uv.getY(i)] : [0, 0];
      const key = [p.x, p.y, p.z, nn.x, nn.y, nn.z, t[0], t[1], ...jn, ...wt].map((x) => Math.round(x * 1e5)).join(',');
      let id = key2v.get(key);
      if (id === undefined) { id = P.length / 3; key2v.set(key, id); P.push(p.x, p.y, p.z); N.push(nn.x, nn.y, nn.z); U.push(t[0], t[1]); J.push(...jn); W.push(...wt); }
      return id;
    };
    const prims = [];
    for (const grp of groups) {
      const idx = []; for (let k = 0; k < grp.count; k++) idx.push(vertexOf(g.index ? g.index.getX(grp.start + k) : grp.start + k));
      prims.push({ idx, mat: mats[grp.materialIndex ?? 0] }); tris += idx.length / 3;
    }
    verts += P.length / 3;
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P[i + c]); mx[c] = Math.max(mx[c], P[i + c]); }
    const attrs = { POSITION: b.add(Float32Array.from(P), 'VEC3', 5126, { target: 34962, min: mn, max: mx }), NORMAL: b.add(Float32Array.from(N), 'VEC3', 5126, { target: 34962 }), TEXCOORD_0: b.add(Float32Array.from(U), 'VEC2', 5126, { target: 34962 }), JOINTS_0: b.add(Uint8Array.from(J), 'VEC4', 5121, { target: 34962 }), WEIGHTS_0: b.add(Float32Array.from(W), 'VEC4', 5126, { target: 34962 }) };
    j.meshes.push({ name: mesh.name, primitives: prims.map((p) => ({ attributes: attrs, indices: b.add(Uint32Array.from(p.idx), 'SCALAR', 5125, { target: 34963 }), material: addMaterial(p.mat, false) })) });
    j.nodes.push({ name: mesh.name, mesh: j.meshes.length - 1, skin: 0 }); rootNode.children.push(j.nodes.length - 1);
  }

  // ── the axe: a plain mesh in the right hand's space ──
  {
    const g = axeMesh.geometry, pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const handInv = worldCm[boneIndex.get('mixamorigRightHand')].clone().invert();
    const key2v = new Map(), P = [], N = [], U = [], idx = [];
    for (let i = 0; i < pos.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(axeMesh.matrixWorld).applyMatrix4(handInv).multiplyScalar(F);
      const nn = new THREE.Vector3().fromBufferAttribute(nor, i).transformDirection(axeMesh.matrixWorld).transformDirection(handInv);
      const t = [uv.getX(i), 1 - uv.getY(i)];
      const key = [p.x, p.y, p.z, nn.x, nn.y, nn.z, t[0], t[1]].map((x) => Math.round(x * 1e5)).join(',');
      let id = key2v.get(key); if (id === undefined) { id = P.length / 3; key2v.set(key, id); P.push(p.x, p.y, p.z); N.push(nn.x, nn.y, nn.z); U.push(...t); }
      idx.push(id);
    }
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P[i + c]); mx[c] = Math.max(mx[c], P[i + c]); }
    tris += idx.length / 3; verts += P.length / 3;
    j.meshes.push({ name: 'Axe', primitives: [{ attributes: { POSITION: b.add(Float32Array.from(P), 'VEC3', 5126, { target: 34962, min: mn, max: mx }), NORMAL: b.add(Float32Array.from(N), 'VEC3', 5126, { target: 34962 }), TEXCOORD_0: b.add(Float32Array.from(U), 'VEC2', 5126, { target: 34962 }) }, indices: b.add(Uint32Array.from(idx), 'SCALAR', 5125, { target: 34963 }), material: addMaterial([].concat(axeMesh.material)[0], true) }] });
    j.nodes.push({ name: 'Axe', mesh: j.meshes.length - 1 });
    const handNode = j.nodes[boneIndex.get('mixamorigRightHand') + 1]; (handNode.children ??= []).push(j.nodes.length - 1);
  }

  // ── clips ──
  blobs.clear();   // every texture used is written by now; the clip files below carry the same images again
  const info = {};
  const animBv = j.bufferViews.length; j.bufferViews.push({ buffer: 0, byteOffset: 0, byteLength: 0 });
  const chunks = []; let animLen = 0;
  const addAcc = (typed, type, extra = {}) => {
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const padN = (4 - animLen % 4) % 4; if (padN) { chunks.push(Buffer.alloc(padN)); animLen += padN; }
    j.accessors.push({ bufferView: animBv, byteOffset: animLen, componentType: 5126, count: typed.length / ({ SCALAR: 1, VEC3: 3, VEC4: 4 })[type], type, ...extra });
    chunks.push(buf); animLen += buf.length; return j.accessors.length - 1;
  };
  for (const c of CLIPS) {
    const fbx = readFbx(c.file), clip = fbx.animations[0]; blobs.clear();
    if (!clip) throw new Error(`${c.file}: no animation`);
    // the rig's own proportions: the hips of this file's bind pose against this body's (the mesh-free rifle exports come from the default rig)
    let hipsScale = 1; if (c.gun) { const hb = (() => { let h; fbx.traverse((o) => { if (o.isBone && /Hips$/.test(o.name)) h = o; }); return h; })(); hipsScale = bindHipsY / hb.position.y; }
    const hipsTrack = clip.tracks.find((t) => /Hips\.position$/.test(t.name));
    const n = hipsTrack.times.length, times = Float32Array.from(hipsTrack.times, (x) => Math.round(x * 1e4) / 1e4);
    const tIn = addAcc(times, 'SCALAR', { min: [times[0]], max: [times[n - 1]] });
    const samplers = [], channels = [];
    for (const t of clip.tracks) {
      const bn = t.name.split('.')[0], node = boneIndex.get(bn); if (node === undefined) continue;
      // a bone that does not move in this clip (hair, ...) has one or two keys: it gets its own time accessor
      const own = t.times.length === n ? tIn : addAcc(Float32Array.from(t.times, (x) => Math.round(x * 1e4) / 1e4), 'SCALAR', { min: [t.times[0]], max: [t.times[t.times.length - 1]] });
      if (/quaternion$/.test(t.name)) { samplers.push({ input: own, output: addAcc(Float32Array.from(t.values, r6), 'VEC4'), interpolation: 'LINEAR' }); channels.push({ sampler: samplers.length - 1, target: { node: node + 1, path: 'rotation' } }); }
    }
    // hips: horizontal root motion removed (the body is moved by the game; the bind pose's own tiny offset stays); the height keeps the clip's own rise and fall
    const v = hipsTrack.values, out = new Float32Array(n * 3), x0 = v[0], z0 = v[2];
    for (let i = 0; i < n; i++) { out[i * 3] = hipsBone.position.x * F; out[i * 3 + 1] = v[i * 3 + 1] * hipsScale * F - footY * F; out[i * 3 + 2] = hipsBone.position.z * F; }
    samplers.push({ input: tIn, output: addAcc(Float32Array.from(out, r6), 'VEC3'), interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: boneIndex.get('mixamorigHips') + 1, path: 'translation' } });
    j.animations.push({ name: c.id, samplers, channels });
    const duration = times[n - 1], travel = Math.hypot(v[(n - 1) * 3] - x0, v[(n - 1) * 3 + 2] - z0) * hipsScale * F;
    info[c.id] = { duration: +duration.toFixed(3), loop: c.loop, travel: +travel.toFixed(3) };
    // drawing / sheathing over the shoulder: the instant the right hand is nearest the upper back is when the axe leaves / enters its place on the back
    if (['draw', 'sheathe', 'sheatheUnder'].includes(c.id)) {
      const handB = ref.getObjectByName('mixamorigRightHand'), spineB = ref.getObjectByName('mixamorigSpine2'), mixer = new THREE.AnimationMixer(ref), act = mixer.clipAction(clip); act.play();
      let best = 1e9, bt = 0; const hp = new THREE.Vector3(), sp = new THREE.Vector3();
      for (let k = 0; k <= Math.floor(duration * 30); k++) { mixer.setTime(k / 30); ref.updateMatrixWorld(true); hp.setFromMatrixPosition(handB.matrixWorld); sp.setFromMatrixPosition(spineB.matrixWorld); sp.z -= 18; sp.x -= 10; const d = hp.distanceTo(sp); if (d < best) { best = d; bt = k / 30; } }
      info[c.id].grab = +bt.toFixed(2); mixer.stopAllAction(); mixer.uncacheRoot(ref);
    }
  }
  pad();
  j.bufferViews[animBv] = { buffer: 0, byteOffset: b.len, byteLength: animLen };
  for (const ch of chunks) { b.chunks.push(ch); b.len += ch.length; }
  const bin = b.finish();
  fs.rmSync(tmp, { recursive: true, force: true });
  return { j, bin, info, tris, verts, bones: bones.length };
}

function dataFile(info) {
  const rows = Object.entries(info).map(([id, c]) => `  ${id}: { duration: ${c.duration}, loop: ${c.loop}, travel: ${c.travel}${c.grab !== undefined ? `, grab: ${c.grab}` : ''} },`).join('\n');
  return `// GENERATED by scripts/build-axe-captain.mjs from the Mixamo "Brute" exports. Do not edit by hand: \`node scripts/build-axe-captain.mjs\` rewrites it together with
// public/models/characters/axe-captain.glb. Times are seconds in the clip (30 fps); travel is the straight-line distance the source clip walks (metres, at the
// model's own scale; the game removes it and moves the body itself).

/** Where the model is served from. */
export const AXE_CAPTAIN_URL = '/models/characters/axe-captain.glb';
/** Standing height, soles to the top of the hair (metres). */
export const AXE_CAPTAIN_HEIGHT_M = ${HEIGHT_M};
export interface AxeClipInfo { duration: number; loop: boolean; travel: number; /** drawing / sheathing: when the axe changes between the hand and the back (s) */ grab?: number }
export type AxeClipId = ${Object.keys(info).map((k) => `'${k}'`).join(' | ')};
export const AXE_CLIPS: Record<AxeClipId, AxeClipInfo> = {
${rows}
};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await build();
  fs.mkdirSync(path.dirname(GLB), { recursive: true });
  writeGlb(GLB, r.j, r.bin);
  fs.writeFileSync(DATA, dataFile(r.info));
  console.log(`wrote ${path.relative(ROOT, GLB)} (${(fs.statSync(GLB).size / 1e6).toFixed(2)} MB: ${r.tris} triangles, ${r.verts} vertices, ${r.bones} joints, ${r.j.animations.length} clips, ${r.j.images.length} images)`);
}
