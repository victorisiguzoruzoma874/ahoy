// Island animals renderer. Draws the deterministic animals from shared fauna.ts (chickens, pigs, dogs, goats, boars, monkeys,
// parrots, crabs, tortoises, seagulls, iguanas, flamingos, hermit crabs, pelicans, fruit bats) as sculpted, jointed models.
// POSITIONS ARE NEVER SIMULATED HERE: the shared animalAt() is the single source of truth (the server counts spotted animals from
// the very same function); this file only samples it ~8 times a second, interpolates between samples, and animates the body from
// the animal's state (idle/walk/fly). Legs are driven by DISTANCE TRAVELLED (a stance foot stays planted: no sliding), bodies tilt
// to the ground normal, and near animals react to the player (look up, freeze, ears forward, claws up).
// Models are lofted shapes (world/animal-models.ts, animal-species.ts) in body-local space (+Z forward, +X right, +Y up, feet on
// y = 0), one geometry per part shared per species and level of detail; every model owns just its skin materials (so each animal
// has its own tint). Meshes are pooled per species; the number drawn is capped per quality.
import * as THREE from 'three';
import { publishSolid, removeSolid, sidestep } from './animal-solids';
import { ANIMALS, animalsNear, groundY, type Animal, type AnimalId, type AtmosphereState } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { hashStr } from './mesher';
import { speciesSpec, SPECIES_IDS, type PartSpec, type Spec } from './animal-species';
import { DUTY, advanceStride, alertness, easeTo, groundTilt, headBob, idleBehaviour, legCycle, strideLength, wingPose, type WingKind } from './animal-motion';
import { SKIN_LOOK, applyWetness, createSkinMaterial, disposeSkinTextures, tintFor, type SkinKind } from './animal-skins';
import { GroundFx, contactStrength, footSurface } from './ground-fx';
import { createFolk, type FolkFigure } from './folk';
import { canLoadWorldModels, loadWorldModels, type WorldModelId } from './model-library';

/** Animals are drawn within this distance (m) of the camera focus. */
export const ANIMAL_RADIUS = 120;
/** Most animals drawn at once. */
export const ANIMAL_CAP: Record<Quality, number> = { low: 60, medium: 60, high: 60 }; // Same on every quality level: graphics quality only changes how things are drawn, never what is in the world (fairness).
/** Seconds between samples of the shared position function; the display interpolates between them. */
export const SAMPLE_DT = 0.12;
/** Animals this close (m) to the local player react: crabs scuttle, chickens flutter, heads turn. */
export const SHY_RANGE = 6;
/** Animals nearer than this (m) to the camera focus are animated every frame at full detail. */
export const ANIMATE_RANGE = 70;
/** Real sun shadows are cast only by animals this close (m), and only on high quality. */
export const SHADOW_RANGE = 28;

const TAU = Math.PI * 2;

// ───────── Selection (pure) ─────────

/** Which of `animals` to draw: within range, nearest first, capped. */
export function selectVisible(animals: readonly Animal[], fx: number, fz: number, quality: Quality, radius = ANIMAL_RADIUS): Animal[] {
  const r2 = radius * radius;
  const list: { a: Animal; d2: number }[] = [];
  for (const a of animals) {
    const d2 = (a.x - fx) ** 2 + (a.z - fz) ** 2;
    if (d2 <= r2) list.push({ a, d2 });
  }
  list.sort((p, q) => p.d2 - q.d2 || (p.a.id < q.a.id ? -1 : 1));
  return list.slice(0, ANIMAL_CAP[quality]).map(p => p.a);
}

// ───────── Models ─────────

/** Every species has a model. */
export const MODEL_SPECIES = SPECIES_IDS;

/** How many parts each species has. */
export const PART_COUNTS: Record<string, number> = Object.fromEntries(MODEL_SPECIES.map(sp => [sp, speciesSpec(sp).parts.length]));

/** Species drawn from a world model (world/model-library.ts) once it has loaded; until then (and in tests) their plain stand-in is drawn. */
export const WORLD_ANIMALS: Partial<Record<AnimalId, WorldModelId>> = {
  deer: 'deer', chital: 'chital', wolf: 'wolf', donkey: 'donkey', highland_cattle: 'highland_cattle', elephant: 'elephant',
  goblin: 'goblin_scavenger', orc_brute: 'orc_brute', orc_warchief: 'orc_warchief', minotaur: 'minotaur', houndfolk: 'dog_warrior',
  huntress: 'female_spirit', oathbreaker: 'varkhen', guardian: 'guardian_angel',
};
/** Creatures that square up to you when you walk in close (the others just watch). */
const HOSTILE: ReadonlySet<AnimalId> = new Set(['orc_brute', 'orc_warchief', 'minotaur', 'oathbreaker']);

const geoCache = new Map<string, THREE.BufferGeometry>();
/** Optional replacement part shapes (e.g. from a Blender file), keyed `<species>:<part>`. Empty by default: the sculpted models are used. */
const modelGeo = new Map<string, THREE.BufferGeometry>();
/** Use externally made part shapes where a species has ALL of its parts in `parts`; null goes back to the sculpted shapes. */
export function setAnimalPartModels(parts: Map<string, THREE.BufferGeometry> | null): AnimalId[] {
  modelGeo.clear();
  const used: AnimalId[] = [];
  if (parts) for (const sp of MODEL_SPECIES) {
    const n = speciesSpec(sp).parts.length;
    if (!Array.from({ length: n }, (_, i) => parts.has(`${sp}:${i}`)).every(Boolean)) continue;
    for (let i = 0; i < n; i++) modelGeo.set(`${sp}:${i}`, parts.get(`${sp}:${i}`)!);
    used.push(sp);
  }
  return used;
}
function partGeometry(sp: AnimalId, i: number, lod: 0 | 1 = 0): THREE.BufferGeometry {
  const ext = modelGeo.get(`${sp}:${i}`);
  if (ext) return ext;
  const key = `${sp}:${i}:${lod}`;
  let g = geoCache.get(key);
  if (!g) { g = speciesSpec(sp).parts[i].build({ lod }); geoCache.set(key, g); }
  return g;
}

export interface AnimalModel {
  species: AnimalId;
  /** Placed and rotated (heading, ground tilt) by the layer. */
  root: THREE.Group;
  /** Inside the root: body bob, lean and the hanging pose of a roosting bat. */
  rig: THREE.Group;
  /** The sculpted model standing in for the parts (WORLD_ANIMALS), once loaded. */
  fig?: FolkFigure | null;
  parts: { mesh: THREE.Mesh; spec: PartSpec; base: THREE.Euler }[];
  spec: Spec;
  /** This model's own skin materials (so each animal can have its own tint and wetness). */
  mats: Map<SkinKind, THREE.MeshStandardMaterial>;
  lod: 0 | 1;
  /** Shadow casting currently on. */
  cast: boolean;
  /** Bump detail on (off on low quality: a texture lookup less per pixel). */
  bump: boolean;
}

/** Mapped skins are multiplied by a grey detail texture (average ~0.6); this brings the colour back up. */
const GAIN = 1.5;

function modelMaterial(mats: Map<SkinKind, THREE.MeshStandardMaterial>, kind: SkinKind): THREE.MeshStandardMaterial {
  let m = mats.get(kind);
  if (!m) { m = createSkinMaterial(kind); m.userData.gain = SKIN_LOOK[kind].map && m.map ? GAIN : 1; m.color.setScalar(m.userData.gain as number); mats.set(kind, m); }
  return m;
}

/** Build one animal model (shared geometry; its own group, meshes and skin materials). */
export function buildAnimalModel(species: AnimalId): AnimalModel {
  const spec = speciesSpec(species);
  const root = new THREE.Group(), rig = new THREE.Group();
  root.rotation.order = 'YXZ';
  root.userData.skipAutoShadow = true;
  root.add(rig);
  const mats = new Map<SkinKind, THREE.MeshStandardMaterial>();
  const parts: AnimalModel['parts'] = spec.parts.map((p, i) => {
    const mesh = new THREE.Mesh(partGeometry(species, i), modelMaterial(mats, p.skin));
    mesh.position.set(...p.pos);
    mesh.rotation.order = 'YXZ';
    mesh.userData.skipAutoShadow = true;
    mesh.receiveShadow = p.skin !== 'eye';
    mesh.frustumCulled = true;
    rig.add(mesh);
    return { mesh, spec: p, base: mesh.rotation.clone() };
  });
  // Rest pose: attached parts (lower legs, hands, claws) sit at their parent's joint offset.
  for (const { mesh, spec: p } of parts) if (p.attach) { const par = parts[p.attach.to].mesh; mesh.position.set(par.position.x + p.attach.offset[0], par.position.y + p.attach.offset[1], par.position.z + p.attach.offset[2]); }
  root.scale.setScalar(spec.scale);
  const model: AnimalModel = { species, root, rig, parts, spec, mats, lod: 0, cast: false, bump: true };
  useWorldModel(model);
  return model;
}

/** Swap an animal's code-built parts for its world model, if it has one and it has loaded. */
function useWorldModel(model: AnimalModel): boolean {
  const id = WORLD_ANIMALS[model.species];
  if (!id || model.fig) return false;
  const fig = createFolk(id, Math.random());
  if (!fig) return false;
  model.rig.visible = false;
  fig.root.traverse(o => { o.userData.skipAutoShadow = true; });
  // The stand-in's scale is on the root; the sculpted model is already life-size.
  fig.root.scale.setScalar(1 / model.spec.scale);
  model.root.add(fig.root);
  model.fig = fig;
  return true;
}

/** Free a model's own materials (geometry is shared and freed by the layer). */
export function disposeAnimalModel(m: AnimalModel): void { for (const mat of m.mats.values()) mat.dispose(); m.mats.clear(); }

/** Give a model its own individual shade (deterministic from a 0..1 seed). */
export function tintModel(m: AnimalModel, seed: number): void {
  const [r, g, b] = tintFor(seed);
  for (const mat of m.mats.values()) { const k = (mat.userData.gain as number | undefined) ?? 1; if (mat.userData.baseRoughness !== SKIN_LOOK.eye.roughness) mat.color.setRGB(r * k, g * k, b * k); }
}

/** Swap a model between the near (0) and far (1) level of detail. */
export function setModelLod(m: AnimalModel, lod: 0 | 1): void {
  if (m.lod === lod) return;
  m.lod = lod;
  m.parts.forEach((p, i) => {
    p.mesh.geometry = partGeometry(m.species, i, lod);
    p.mesh.visible = !(lod === 1 && (p.spec.anim === 'eyes' || p.spec.anim === 'ear')); // far animals skip the fine parts (fewer draw calls)
  });
}

/** Fine surface bump detail on or off (low quality drops it); recompiles the model's materials only when it changes. */
export function setModelBump(m: AnimalModel, on: boolean): void {
  if (m.bump === on) return;
  m.bump = on;
  for (const mat of m.mats.values()) if (mat.map) { mat.bumpMap = on ? mat.map : null; mat.needsUpdate = true; }
}

function setCast(m: AnimalModel, on: boolean): void {
  if (m.cast === on) return;
  m.cast = on;
  for (const p of m.parts) p.mesh.castShadow = on && p.spec.skin !== 'eye' && p.spec.skin !== 'membrane';
}

/** Triangle count of one model at full detail (all its parts; for budgets and tests). */
export function modelTriangles(species: AnimalId): number {
  let n = 0;
  for (let i = 0; i < speciesSpec(species).parts.length; i++) n += partGeometry(species, i).attributes.position.count / 3;
  return n;
}

export interface AnimCtx {
  /** Seconds (any monotonic clock). */
  t: number;
  state: Animal['state'];
  /** Per-animal 0..1 so animals do not move in step. */
  seed: number;
  /** 0 (far) .. 1 (right next to the local player). */
  near: number;
  /** Yaw of the player relative to the animal's heading (rad). */
  look: number;
  /** 0 awake .. 1 fast asleep (head down, curled up); 0 .. 1 how hunched it is against the weather. */
  rest?: number;
  hunch?: number;
  /** Gait phase in cycles, advanced by DISTANCE travelled (no foot sliding). Without it the cycle follows the clock. */
  stride?: number;
  /** 0 .. 1 how much of the gait is applied (eases in and out so a stop never pops). Default: 1 when walking. */
  move?: number;
  /** Ground tilt of the whole animal (rad), already capped. */
  tiltPitch?: number;
  tiltRoll?: number;
}

/** Scale factors for an animal that is asleep (squashed down) or hunched against the weather. Pure. */
export function restScale(rest: number, hunch: number): { y: number; xz: number } {
  const r = clamp(rest, 0, 1), h = clamp(hunch, 0, 1);
  return { y: 1 - 0.42 * r - 0.12 * h, xz: 1 + 0.08 * r + 0.04 * h };
}

/** Move a 0..1 value toward a target at `rate` per second (state transitions never pop). Pure. */
export function approach(cur: number, target: number, dt: number, rate: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * Math.max(0, dt)));
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const wingKind = (sp: AnimalId): WingKind => (sp === 'parrot' ? 'bound' : sp === 'fruit_bat' ? 'bat' : 'soar');
const KNEE: Record<string, number> = { quad: 1.05, biped: 0.9, tortoise: 0.25, lizard: 0.5, flyer: 0.9 };
const _q = new THREE.Quaternion(), _v = new THREE.Vector3();

/** Pose the model's limbs for this instant. Pure with respect to the scene: only touches this model's meshes. */
export function animateModel(model: AnimalModel, c: AnimCtx): void {
  const sp = model.species, spec = model.spec, fam = spec.family;
  const rest = c.rest ?? 0, hunch = c.hunch ?? 0;
  const walk = c.state === 'walk', fly = c.state === 'fly';
  const speed = ANIMALS[sp].speed;
  const w = 3 + speed * 5 + (c.near > 0.5 && sp === 'crab' ? 8 : 0);
  const cycles = c.stride ?? (c.t * w + c.seed * 20) / TAU;
  const move = clamp(c.move ?? (walk ? 1 : 0), 0, 1);
  const alert = alertness(c.near) * (1 - rest);
  const scared = c.near > 0.4;
  const duty = DUTY[spec.gait];
  const gait = spec.gait;
  const flies = fam === 'flyer' || fam === 'bat';
  const wing = flies && fly && rest <= 0.5 && hunch <= 0.5 ? wingPose(wingKind(sp), c.t, c.seed, scared) : null;
  const fold = wing ? wing.tuck : sp === 'chicken' && scared && rest < 0.5 ? 0.3 : 1;
  const flap = wing ? wing.flap : sp === 'chicken' && scared && rest < 0.5 ? 0.5 + Math.sin(c.t * 30) * 0.5 : 0;
  const lag = wing ? wing.lag : 0;
  const idleB = c.state === 'idle' && rest < 0.3 ? idleBehaviour(c.t, c.seed, 3) : { which: -1, u: 0 };
  const breathe = Math.sin(c.t * (sp === 'tortoise' ? 0.9 : 2.4) + c.seed * 9) * (fam === 'crab' ? 0.004 : 0.012);
  let minStance = Infinity;
  const spineY = Math.sin(cycles * TAU + 1) * (fam === 'lizard' ? 0.2 : fam === 'quad' ? 0.04 : 0.02) * move;
  for (const { mesh, spec: p, base } of model.parts) {
    mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
    mesh.rotation.copy(base);
    mesh.scale.set(1, 1, 1);
    const side = p.side ?? 1;
    switch (p.anim) {
      case 'leg': {
        if (fam === 'bat') { mesh.rotation.x = fly ? 0.9 : 0; break; }
        if (flies && fly) { mesh.rotation.x = 1.3; break; }
        if (!flies || !fly) {
          const L = p.len ?? spec.legLen;
          const arm = p.tag === 'arm';
          const ls = legCycle(cycles + (p.phase ?? 0) / TAU, spec.amp * (arm ? 0.8 : 1), L, duty);
          const th = ls.theta * move;
          if (fam === 'crab') { mesh.rotation.y = side * th * 0.8; mesh.rotation.z = side * ls.lift * 0.35 * move; if (scared) mesh.rotation.z += side * 0.15; }
          else if (fam === 'lizard') { mesh.rotation.y = side * th; mesh.rotation.z = side * ls.lift * 0.3 * move; }
          else {
            mesh.rotation.x = th;
            if (!arm && ls.stance && move > 0.05) minStance = Math.min(minStance, Math.abs(ls.theta));
          }
          if (arm && sp === 'monkey' && c.state === 'idle' && side > 0 && idleB.which === 0) mesh.rotation.x = -1.5 + Math.sin(c.t * 9) * 0.35; // scratching its head
          if (alert > 0.3 && !walk && !arm) mesh.rotation.x = 0; // freezes
        }
        break;
      }
      case 'shin': {
        if (fam === 'bat') break;
        const L = p.len ?? spec.legLen;
        if (flies && fly) { mesh.rotation.x = 1.0; break; }
        const ls = legCycle(cycles + (p.phase ?? 0) / TAU, spec.amp * (p.tag === 'arm' ? 0.8 : 1), L, duty);
        const k = KNEE[fam] ?? 0.8;
        if (fam === 'crab') mesh.rotation.z = side * ls.lift * 0.55 * move;
        else mesh.rotation.x = ls.lift * k * move + (ls.stance ? 0.06 * move : 0);
        break;
      }
      case 'head': {
        let pitch = 0;
        const idle = c.state === 'idle';
        if (sp === 'chicken') pitch = idle ? Math.max(0, Math.sin(c.t * 3 + c.seed * 9)) * 0.9 : 0;
        else if (sp === 'pig' || sp === 'boar') pitch = idle ? 0.35 + Math.sin(c.t * 2 + c.seed * 5) * 0.12 : 0.12 * Math.sin(cycles * TAU * 2) * move; // rooting / sniffing
        else if (sp === 'goat') pitch = idle ? 0.4 * Math.max(0, Math.sin(c.t * 0.6 + c.seed * 7)) : 0;                                                  // grazing
        else if (sp === 'dog') pitch = idle ? (idleB.which === 0 ? 0.5 * Math.sin(idleB.u * Math.PI) : 0) : 0.06 * Math.sin(cycles * TAU * 2) * move; // sniffs the ground
        else if (sp === 'tortoise') pitch = Math.sin(c.t * 0.5 + c.seed * 3) * 0.12;
        else if (fam === 'flyer' || fam === 'bat') pitch = Math.sin(c.t * 1.3 + c.seed * 6) * 0.1;
        else if (sp === 'flamingo') pitch = idle ? 1.15 * Math.max(0, Math.sin(c.t * 0.7 + c.seed * 9)) : 0.1 * Math.sin(cycles * TAU) * move; // head down, sieving the shallows
        else if (sp === 'iguana') pitch = idle && Math.sin(c.t * 0.9 + c.seed * 11) > 0.2 ? -0.3 * Math.abs(Math.sin(c.t * 7)) : 0;             // head bobs
        else if (sp === 'monkey') pitch = idle ? Math.sin(c.t * 1.4 + c.seed * 5) * 0.12 : 0;
        // Alert: looks up and stands still. Asleep: head down on the chest; hunched: tucked in against the rain.
        mesh.rotation.x = (pitch - alert * 0.32) * (1 - rest) + rest * 1.0 + hunch * 0.45;
        mesh.rotation.y = clamp(c.look, -0.9, 0.9) * c.near * (1 - rest) - spineY * 0.5;
        if (fam === 'biped' && (sp === 'chicken' || sp === 'flamingo')) mesh.position.z += headBob(cycles) * (sp === 'chicken' ? 0.03 : 0.04) * move; // head bob
        if (sp === 'tortoise') mesh.position.z -= alert * 0.07;
        break;
      }
      case 'ear': {
        const flick = idleBehaviour(c.t * 1.7, c.seed + side * 0.31, 1, 3.3);
        const f = flick.which === 0 ? Math.sin(flick.u * Math.PI) : 0;
        mesh.rotation.z = side * (0.25 * f + (sp === 'dog' || sp === 'pig' || sp === 'goat' ? 0 : 0)) - side * rest * 0.2;
        mesh.rotation.x = -alert * 0.4 + 0.15 * (sp === 'dog' && walk ? Math.sin(cycles * TAU * 2) : 0);
        break;
      }
      case 'tail': {
        const idle = c.state === 'idle';
        if (sp === 'iguana') mesh.rotation.y = Math.sin(cycles * TAU + 0.5) * 0.3 * move + Math.sin(c.t * 0.7 + c.seed * 3) * 0.04;
        else {
          const rate = sp === 'dog' && idle ? 11 : 5;
          mesh.rotation.y = Math.sin(c.t * rate + c.seed * 4) * (sp === 'monkey' ? 0.25 : sp === 'dog' ? 0.5 : sp === 'pig' ? 0.2 : 0.35);
          if (sp === 'dog') mesh.rotation.x = -0.35 + alert * 0.4;
          if (fam === 'flyer' && fly) mesh.rotation.x = Math.sin(c.t * 2 + c.seed) * 0.08 + 0.05;
          if (sp === 'chicken') mesh.rotation.x = -0.1 + (walk ? Math.sin(cycles * TAU * 2) * 0.05 : 0) + (idleB.which === 1 ? Math.sin(idleB.u * 18) * 0.12 : 0);
        }
        break;
      }
      case 'wing': {
        mesh.rotation.set(-fold * 0.95, side * (fold * 1.36 + (sp === 'seagull' || sp === 'pelican' ? 0.05 : 0)), side * flap * (1 - fold * 0.85));
        if (rest > 0.5 || hunch > 0.5) mesh.rotation.z = 0;
        break;
      }
      case 'tip': {
        if (p.tag === 'wing') mesh.rotation.set(0, 0, side * lag * (1 - fold) + side * fold * Math.PI * 0.97);
        else if (p.tag === 'claw') {
          const snap = Math.max(0, Math.sin(c.t * 9 + side * 2)) * 0.25 * c.near;
          mesh.rotation.y = -side * snap;
        } else if (p.tag === 'tail1') mesh.rotation.y = Math.sin(cycles * TAU - 0.9) * 0.35 * move + Math.sin(c.t * 0.7 + c.seed * 3 - 0.8) * 0.05;
        else if (p.tag === 'tail2') mesh.rotation.y = Math.sin(cycles * TAU - 1.8) * 0.45 * move + Math.sin(c.t * 0.7 + c.seed * 3 - 1.6) * 0.06;
        break;
      }
      case 'claw': {
        mesh.rotation.x = -c.near * 0.9 + Math.sin(c.t * 7 + side) * 0.12 * c.near + Math.sin(c.t * 1.3 + c.seed * 5 + side) * 0.12 * (1 - c.near);
        mesh.rotation.z = -side * c.near * 0.25;
        if (rest > 0.5) mesh.rotation.x = 0.3;
        break;
      }
      case 'body': {
        mesh.scale.set(1 + breathe * 0.5, 1 + breathe, 1);
        mesh.rotation.y = spineY;
        mesh.rotation.z = Math.sin(cycles * TAU) * 0.02 * move + (fam === 'lizard' ? Math.sin(cycles * TAU) * 0.04 * move : 0);
        if (sp === 'chicken' && scared) mesh.position.y += Math.abs(Math.sin(c.t * 14)) * 0.08;
        break;
      }
      default: break;
    }
  }
  // Forward kinematics: lower legs, hands, claws, ears, eyes and tail segments follow their parents.
  for (const { mesh, spec: p } of model.parts) {
    if (!p.attach) continue;
    const parent = model.parts[p.attach.to].mesh;
    _q.setFromEuler(mesh.rotation);
    _v.set(p.attach.offset[0], p.attach.offset[1], p.attach.offset[2]).applyQuaternion(parent.quaternion);
    mesh.position.copy(parent.position).add(_v);
    mesh.quaternion.copy(parent.quaternion).multiply(_q);
  }
  // Whole-body motion: the hip drops as a stance leg swings away from the vertical; a roosting bat hangs upside down.
  const rig = model.rig;
  let dy = 0, hang = 0;
  if (Number.isFinite(minStance) && fam !== 'crab' && fam !== 'lizard') dy = -spec.legLen * (1 - Math.cos(minStance)) * move;
  if (fam === 'crab') dy = -0.045 * rest;
  if (sp === 'fruit_bat' && rest > 0) { hang = rest; dy = -0.07 * rest; }
  rig.position.set(0, dy, 0);
  rig.rotation.set(Math.PI * hang, 0, 0);
  if (fam === 'quad' && move > 0.1) rig.rotation.z = Math.sin(cycles * TAU) * 0.012 * move;
  // Gulls bank into their wide circle; parrots dip a little as they flit; walkers lie on the slope.
  const root = model.root;
  if (flies && fly) {
    root.rotation.z = sp === 'seagull' ? -0.3 : sp === 'pelican' ? -0.22 : sp === 'fruit_bat' ? -0.1 : 0;
    root.rotation.x = sp === 'parrot' ? Math.sin(c.t * 5 + c.seed * 7) * 0.12 : sp === 'fruit_bat' ? Math.sin(c.t * 9.5 + c.seed * 9) * 0.06 : 0;
  } else {
    root.rotation.z = sp === 'seagull' ? -0.3 : sp === 'pelican' ? -0.22 : (c.tiltRoll ?? 0);
    root.rotation.x = sp === 'parrot' ? Math.sin(c.t * 5 + c.seed * 7) * 0.12 : (c.tiltPitch ?? 0);
    if (flies) { root.rotation.z = 0; root.rotation.x = 0; }
  }
}

// ───────── The layer ─────────

interface Entry {
  id: string;
  model: AnimalModel;
  seed: number;
  from: { x: number; y: number; z: number; h: number };
  to: { x: number; y: number; z: number; h: number };
  state: Animal['state'];
  asleep: boolean; sheltering: boolean;
  /** Smoothed 0..1: how asleep / hunched it looks now, and how visible it is (fades in on arrival, out on leaving). */
  rest: number; hunch: number; fade: number; leaving: boolean;
  /** Gait phase in cycles, advanced by the distance walked; how much gait is applied (eased); the last display position and ground tilt. */
  stride: number; move: number; px: number; pz: number; havePos: boolean; pitch: number; roll: number;
}

const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Species that leave dust, prints and splashes when their feet land. */
const LEAVES_PRINTS = new Set<AnimalId>(['dog', 'pig', 'goat', 'boar', 'tortoise', 'monkey', 'iguana', 'flamingo']);

export interface AnimalUpdate {
  /** Frame clock (seconds) for animation. */
  t: number;
  /** World clock (seconds) from the server snapshots, for the shared positions. */
  worldT: number;
  focus: { x: number; z: number };
  /** The local player's body on foot or in the water, if any (animals react to it). */
  self: { x: number; z: number } | null;
  quality: Quality;
  /** The shared sky: animals sleep, shelter and leave with it (animalAt's atmosphere argument). */
  atmo?: AtmosphereState | null;
}

export class AnimalLayer {
  private readonly group = new THREE.Group();
  private active = new Map<string, Entry>();
  private pool = new Map<AnimalId, AnimalModel[]>();
  private nextSample = -Infinity;
  private sampleAt = 0;
  private lastQuality: Quality = 'medium';
  private lastT = 0;
  private fx: GroundFx | null = null;
  private fxQuality: Quality | null = null;
  private wet = 0;
  private disposed = false;

  constructor(private scene: THREE.Scene) {
    this.group.name = 'island-animals';
    scene.add(this.group);
    // The big game's sculpted models: animals already out (as code-built stand-ins) change over when the files arrive.
    if (canLoadWorldModels()) void loadWorldModels(Object.values(WORLD_ANIMALS)).then(() => {
      if (this.disposed) return;
      for (const m of [...this.active.values()].map(e => e.model).concat(...this.pool.values())) useWorldModel(m);
    });
  }

  /** Switch to externally made part shapes (null = back to the sculpted ones), also on models already drawn or pooled. */
  useModels(parts: Map<string, THREE.BufferGeometry> | null): AnimalId[] {
    const used = setAnimalPartModels(parts);
    const all = [...this.active.values()].map(e => e.model).concat(...this.pool.values());
    for (const m of all) m.parts.forEach((p, i) => { p.mesh.geometry = partGeometry(m.species, i, m.lod); });
    return used;
  }

  /** How many animals are currently drawn (tests and budgets). */
  get count(): number { return this.active.size; }
  get visibleIds(): string[] { return [...this.active.keys()].sort(); }

  private ensureFx(q: Quality): GroundFx {
    if (!this.fx || this.fxQuality !== q) { this.fx?.dispose(); this.fx = new GroundFx(this.scene, q); this.fxQuality = q; }
    return this.fx;
  }

  update(u: AnimalUpdate): void {
    if (u.quality !== this.lastQuality) {
      this.lastQuality = u.quality; this.nextSample = -Infinity;
      for (const m of [...this.active.values()].map(e => e.model).concat(...this.pool.values())) setModelBump(m, u.quality !== 'low');
    }
    if (u.t >= this.nextSample) {
      this.nextSample = u.t + SAMPLE_DT;
      this.sampleAt = u.t;
      this.sample(u);
    }
    const alpha = clamp((u.t - this.sampleAt) / SAMPLE_DT, 0, 1);
    const dt = this.lastT ? Math.min(0.2, Math.max(0, u.t - this.lastT)) : 0;
    this.lastT = u.t;
    this.wet = approach(this.wet, clamp(((u.atmo?.rain ?? 0) - 0.1) * 1.6, 0, 1), dt, 0.3);
    for (const [id, e] of this.active) {
      e.rest = approach(e.rest, e.asleep ? 1 : 0, dt, 2.2);
      e.hunch = approach(e.hunch, e.sheltering ? 1 : 0, dt, 2.2);
      e.fade = clamp(e.fade + (e.leaving ? -dt / 0.7 : dt / 0.9), 0, 1);
      if (e.leaving && e.fade <= 0) { this.release(e); this.active.delete(id); removeSolid(id); }
    }
    const fx = this.active.size ? this.ensureFx(u.quality) : this.fx;
    for (const [id, e] of this.active) {
      const f = e.from, to = e.to;
      const m = e.model, root = m.root, spec = m.spec;
      let x = f.x + (to.x - f.x) * alpha, y = f.y + (to.y - f.y) * alpha, z = f.z + (to.z - f.z) * alpha;
      // Solid: a walking animal steps out of the player's way and the others', and blocks the player (animal-solids.ts).
      if (spec.family !== 'flyer' && spec.family !== 'bat' && e.state !== 'fly' && e.fade > 0.5) {
        const rad = clamp(Math.max(spec.halfLen, spec.halfWid) * spec.scale * 0.8, 0.15, 1.2);
        const q = sidestep(id, x, z, rad); x = q.x; z = q.z;
        publishSolid(id, x, z, rad);
      } else removeSolid(id);
      const h = f.h + wrapPi(to.h - f.h) * alpha;
      // Gait phase follows the DISTANCE actually covered on screen, so a planted foot never slides.
      const moved = e.havePos ? Math.hypot(x - e.px, z - e.pz) : 0;
      const prevStride = e.stride;
      if (spec.gait !== 'none' && e.state === 'walk') e.stride = advanceStride(e.stride, moved, strideLength(spec.legLen, spec.amp, DUTY[spec.gait]));
      e.px = x; e.pz = z; e.havePos = true;
      e.move = approach(e.move, e.state === 'walk' && !e.asleep && !e.sheltering ? 1 : 0, dt, 7);
      root.position.set(x, y, z);
      const yaw = h + spec.yawOffset;
      root.rotation.y = yaw;
      const rs = restScale(e.rest, e.hunch), fe = e.fade * e.fade * (3 - 2 * e.fade), sc = spec.scale;
      root.scale.set(sc * rs.xz * Math.max(0.001, fe), sc * rs.y * Math.max(0.001, fe), sc * rs.xz * Math.max(0.001, fe));
      const dFocus2 = (x - u.focus.x) ** 2 + (z - u.focus.z) ** 2;
      let near = 0, look = 0;
      if (u.self) {
        const dx = u.self.x - x, dz = u.self.z - z, d = Math.hypot(dx, dz);
        if (d < SHY_RANGE) { near = 1 - d / SHY_RANGE; look = wrapPi(Math.atan2(dx, dz) - h); }
      }
      // Far animals keep their pose (cheap): only those within ~70 m animate their limbs, and only the near ones get full detail.
      if (m.fig) {
        // A sculpted model: its own clips (or a sway for the ones without a skeleton). Curious when you come close.
        const still = e.asleep || e.sheltering || e.state === 'idle';
        m.fig.setAct(near > 0.3 && !e.asleep && HOSTILE.has(m.species) ? 'attack' : still ? (near > 0.25 && !e.asleep ? 'look' : 'idle') : 'walk');
        if (dFocus2 < 90 * 90) m.fig.update(e.asleep ? dt * 0.3 : dt, u.t);
      } else if (dFocus2 < ANIMATE_RANGE * ANIMATE_RANGE) {
        const lod: 0 | 1 = dFocus2 > (m.lod ? 40 : 55) ** 2 ? 1 : 0;
        setModelLod(m, lod);
        setCast(m, u.quality === 'high' && dFocus2 < SHADOW_RANGE * SHADOW_RANGE && !(spec.family === 'flyer' || spec.family === 'bat'));
        // Lie on the slope: pitch / roll to the ground, capped and eased.
        const flying = spec.family === 'flyer' || spec.family === 'bat' || e.state === 'fly';
        if (!flying && dFocus2 < 50 * 50) {
          const tl = groundTilt(groundY, x, z, yaw, spec.halfLen * sc, spec.halfWid * sc);
          e.pitch = easeTo(e.pitch, tl.pitch, dt, 6); e.roll = easeTo(e.roll, tl.roll, dt, 6);
        }
        animateModel(m, { t: u.t, state: e.asleep || e.sheltering ? 'idle' : e.state, seed: e.seed, near: e.asleep ? 0 : near, look, rest: e.rest, hunch: e.hunch, stride: e.stride, move: e.move, tiltPitch: e.pitch, tiltRoll: e.roll });
        if (fx && !flying && e.fade > 0.5) this.groundEffects(fx, e, x, y, z, yaw, prevStride, Math.sqrt(dFocus2), u.quality, moved, dt);
      } else if (m.lod === 0) setModelLod(m, 1);
      if (m.lod === 1 && dFocus2 > 60 * 60 && m.cast) setCast(m, false);
      if (m.mats.size) for (const mat of m.mats.values()) if (Math.abs((mat.userData.wet as number | undefined ?? 0) - this.wet) > 0.03) { mat.userData.wet = this.wet; applyWetness(mat, this.wet); }
    }
    if (fx) fx.update(dt);
  }

  /** Contact shadow under the animal, and dust / prints / splashes where a foot lands. */
  private groundEffects(fx: GroundFx, e: Entry, x: number, y: number, z: number, yaw: number, prevStride: number, dist: number, q: Quality, moved: number, dt: number): void {
    const m = e.model, spec = m.spec, sc = spec.scale;
    const st = contactStrength(q, dist) * e.fade * (1 - 0.6 * e.rest);
    if (st > 0.01) {
      const d = 0.4, gx = (groundY(x + d, z) - groundY(x - d, z)) / (2 * d), gz = (groundY(x, z + d) - groundY(x, z - d)) / (2 * d), l = Math.hypot(gx, 1, gz);
      fx.shadow(x, y + 0.015, z, -gx / l, 1 / l, -gz / l, Math.max(spec.halfLen, spec.halfWid) * 2.1 * sc, st);
    }
    if (!LEAVES_PRINTS.has(m.species) || e.state !== 'walk' || e.move < 0.5 || dist > 40 || dt <= 0) return;
    // A foot lands each time a leg's cycle wraps (its stance begins).
    for (const p of spec.parts) {
      if (p.anim !== 'leg' || p.tag === 'arm') continue;
      const ph = (p.phase ?? 0) / TAU;
      if (Math.floor(e.stride + ph) === Math.floor(prevStride + ph)) continue;
      const s = p.side ?? 1, sn = Math.sin(yaw), cs = Math.cos(yaw);
      const lx = p.pos[0] * sc, lz = p.pos[2] * sc;
      const fxp = x + lx * cs + lz * sn, fzp = z - lx * sn + lz * cs, gy = groundY(fxp, fzp);
      fx.footfall(fxp, gy, fzp, yaw, s > 0 ? -1 : 1, footSurface(gy), moved / Math.max(dt, 1e-3), dist);
    }
  }

  private sample(u: AnimalUpdate): void {
    const near = animalsNear(u.focus.x, u.focus.z, u.worldT, ANIMAL_RADIUS, u.atmo ?? undefined);
    const show = selectVisible(near, u.focus.x, u.focus.z, u.quality);
    const keep = new Set<string>();
    let created = 0;
    for (const a of show) {
      keep.add(a.id);
      let e = this.active.get(a.id);
      if (!e) {
        if (created >= 8) continue; // spread model creation over a few frames
        const model = this.take(a.species);
        created++;
        const seed = hashStr(a.id);
        tintModel(model, seed);
        setModelBump(model, u.quality !== 'low');
        for (const mat of model.mats.values()) { mat.userData.wet = this.wet; applyWetness(mat, this.wet); }
        e = { id: a.id, model, seed, from: { x: a.x, y: a.y, z: a.z, h: a.heading }, to: { x: a.x, y: a.y, z: a.z, h: a.heading }, state: a.state, asleep: !!a.asleep, sheltering: !!a.sheltering, rest: a.asleep ? 1 : 0, hunch: a.sheltering ? 1 : 0, fade: 0, leaving: false, stride: seed, move: 0, px: a.x, pz: a.z, havePos: false, pitch: 0, roll: 0 };
        model.root.visible = true;
        this.group.add(model.root);
        this.active.set(a.id, e);
      } else {
        e.from = { ...e.to };
        e.to = { x: a.x, y: a.y, z: a.z, h: a.heading };
        // A jump bigger than a stride means a new sample region (teleport / wrap): do not slide across the island.
        if (Math.hypot(e.to.x - e.from.x, e.to.z - e.from.z) > 6) { e.from = { ...e.to }; e.havePos = false; }
        e.state = a.state;
        e.asleep = !!a.asleep; e.sheltering = !!a.sheltering; e.leaving = false;
      }
    }
    // Animals that vanish (a gull leaving at dusk, anything out of range) fade out instead of popping.
    for (const e of this.active.values()) if (!keep.has(e.id)) e.leaving = true;
  }

  private take(sp: AnimalId): AnimalModel {
    const list = this.pool.get(sp);
    return list?.pop() ?? buildAnimalModel(sp);
  }

  private release(e: Entry): void {
    e.model.root.visible = false;
    setCast(e.model, false);
    this.group.remove(e.model.root);
    const list = this.pool.get(e.model.species) ?? [];
    list.push(e.model);
    this.pool.set(e.model.species, list);
  }

  dispose(): void {
    this.disposed = true;
    this.scene.remove(this.group);
    for (const [id, e] of this.active) { disposeAnimalModel(e.model); removeSolid(id); }
    for (const list of this.pool.values()) for (const m of list) disposeAnimalModel(m);
    this.active.clear();
    this.pool.clear();
    this.fx?.dispose(); this.fx = null;
    for (const g of geoCache.values()) g.dispose();
    geoCache.clear();
    disposeSkinTextures();
  }
}
