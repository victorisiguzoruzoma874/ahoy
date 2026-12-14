// The island animals as sculpted, jointed models: for every species the list of parts (body, head, tail, ears, eyes, legs with
// knees, wings with a hand, claws), where each joint sits, and a builder that sculpts that part's geometry (lofted bodies with
// painted markings, see animal-models.ts). Parts are children of one rig; "attached" parts (lower legs, hand wings, eyes, tail
// segments) follow their parent through a tiny forward-kinematics pass in animals.ts, so a knee really bends. Body-local space:
// +Z forward, +X right, +Y up, feet on y = 0 (flyers are centred on the body).
import { ANIMALS, type AnimalId } from '@ahoy/shared';
import type * as THREE from 'three';
import type { Gait } from './animal-motion';
import type { SkinKind } from './animal-skins';
import {
  batArm, batHand, body, coat, eye, feather, flat, hoof, make, mixRGB, nostril, paw, rgb, shade, smoothstep, st, toes,
  wingArm, wingHand, type BuildCtx, type LoftSample, type RGB, type Shader, type St, type V3, type WingStyle,
} from './animal-models';

export type Anim = 'none' | 'leg' | 'head' | 'tail' | 'wing' | 'claw' | 'body' | 'shin' | 'tip' | 'ear' | 'eyes';

export interface PartSpec {
  anim: Anim;
  /** Joint position in body space. */
  pos: V3;
  build: (c: BuildCtx) => THREE.BufferGeometry;
  skin: SkinKind;
  /** Gait phase offset (legs, radians) / flap phase. */
  phase?: number;
  /** -1 left, +1 right (legs, wings, claws, ears). */
  side?: number;
  /** Follows another part (index into the parts list): `offset` is the joint's position in the parent's frame. */
  attach?: { to: number; offset: V3 };
  /** Leg: its total length to the ground (m). Used for the stride and the hip drop. */
  len?: number;
  /** Free tag for the animator: 'fore' | 'hind' | 'arm' | 'wingtip' ... */
  tag?: string;
}

export type Family = 'quad' | 'biped' | 'flyer' | 'crab' | 'lizard' | 'tortoise' | 'bat';
export interface Spec {
  parts: PartSpec[];
  /** Body scale (1 = the sizes below, in metres). */
  scale: number;
  /** Extra yaw so the model travels the way the heading says (crabs go sideways). */
  yawOffset: number;
  /** Walk swing amplitude (rad). */
  amp: number;
  family: Family;
  gait: Gait;
  /** Quadrupeds: walk (lateral sequence) or trot (diagonal pairs). */
  quad?: 'walk' | 'trot';
  /** Leg length (m), half body length and half width for the ground tilt and the stride. */
  legLen: number; halfLen: number; halfWid: number;
  /** Full wingspan when spread (m), for flyers. */
  wingSpan?: number;
}

const C = (id: AnimalId): RGB => rgb(ANIMALS[id].color);
const R = rgb;

// ───────── Shared limb builders ─────────

interface UpperOpts { len: number; rx0: number; ry0: number; rx1: number; ry1: number; bz?: number; col: Shader; rings?: number }
function legUpper(c: BuildCtx, o: UpperOpts): THREE.BufferGeometry {
  const bz = o.bz ?? 0;
  return make(mb => body(mb, [st(0, 0.012, 0, o.rx0, o.ry0), st(0, -o.len * 0.5, bz * 0.45, o.rx0 * 0.72 + o.rx1 * 0.28, o.ry0 * 0.72 + o.ry1 * 0.28), st(0, -o.len, bz, o.rx1, o.ry1)], c, o.col, { rings: o.rings ?? 6, sides: 7, up: [0, 0, 1] }));
}
interface LowerOpts { len: number; r: number; col: Shader; end: 'hoof' | 'paw' | 'split' | 'none'; endCol: RGB; toeCol?: RGB; w?: number; bz?: number }
function legLower(c: BuildCtx, o: LowerOpts): THREE.BufferGeometry {
  const bz = o.bz ?? 0, L = o.len;
  return make(mb => {
    body(mb, [st(0, 0.004, 0, o.r * 1.08, o.r * 1.1), st(0, -L * 0.4, bz * 0.5, o.r * 0.68, o.r * 0.72), st(0, -L * 0.86, bz, o.r * 0.82, o.r * 0.86)], c, o.col, { rings: 6, sides: 7, up: [0, 0, 1] });
    const w = o.w ?? o.r * 2.2;
    if (o.end === 'hoof' || o.end === 'split') hoof(mb, 0, -L, bz, w, L * 0.14, o.endCol, o.end === 'split' ? 1 : 0);
    else if (o.end === 'paw') paw(mb, 0, -L, bz, w, L * 0.22, o.col({ s: 1, ang: 0, p: [0, -L, 0], out: [0, 0, 1] }), o.toeCol ?? R('#d9d2c4'));
  });
}

type Add = (p: PartSpec) => number;
/** Adds the four legs (upper + lower) of a quadruped; phases come from the gait. */
function quadLegs(add: Add, ph: { fl: number; fr: number; hl: number; hr: number }, o: {
  fore: { pos: V3; stance: number; len: number; up: (c: BuildCtx, s: number) => THREE.BufferGeometry; low: (c: BuildCtx, s: number) => THREE.BufferGeometry; knee: V3 };
  hind: { pos: V3; stance: number; len: number; up: (c: BuildCtx, s: number) => THREE.BufferGeometry; low: (c: BuildCtx, s: number) => THREE.BufferGeometry; knee: V3 };
  skin: SkinKind;
}): void {
  const TAU = Math.PI * 2;
  for (const [tag, g, p] of [['fore', o.fore, ph], ['hind', o.hind, ph]] as const) {
    for (const s of [-1, 1]) {
      const phase = (tag === 'fore' ? (s < 0 ? p.fl : p.fr) : (s < 0 ? p.hl : p.hr)) * TAU;
      const i = add({ anim: 'leg', pos: [s * g.stance, g.pos[1], g.pos[2]], phase, side: s, len: g.len, tag, skin: o.skin, build: c => g.up(c, s) });
      add({ anim: 'shin', pos: [s * g.stance, g.pos[1], g.pos[2]], phase, side: s, len: g.len, tag, skin: o.skin, attach: { to: i, offset: g.knee }, build: c => g.low(c, s) });
    }
  }
}

/** A floppy or pointed ear on the side of the head, `base` joint on the head, hanging/pointing along `dir`. */
function ear(c: BuildCtx, side: number, len: number, wid: number, dir: V3, col: Shader, inner?: RGB): THREE.BufferGeometry {
  return make(mb => {
    const k = Math.hypot(...dir) || 1, d: V3 = [dir[0] / k, dir[1] / k, dir[2] / k];
    body(mb, [st(0, 0, 0, wid * 0.55, 0.004), st(d[0] * len * 0.5 * side, d[1] * len * 0.5, d[2] * len * 0.5, wid * 0.5, 0.0035), st(d[0] * len * side, d[1] * len, d[2] * len, wid * 0.08, 0.003)],
      c, col, { rings: 5, sides: 5, up: [side, 0.3, 0] });
    if (inner) body(mb, [st(side * 0.0015, 0.001, 0.002, wid * 0.32, 0.004), st(d[0] * len * 0.55 * side + side * 0.0015, d[1] * len * 0.55, d[2] * len * 0.55 + 0.002, wid * 0.28, 0.0035)], c, flat(inner), { rings: 3, sides: 4, up: [side, 0.3, 0] });
  });
}

/** Both eyes of a head as one glossy part. */
function eyesPart(x: number, y: number, z: number, r: number, iris?: RGB): (c: BuildCtx) => THREE.BufferGeometry {
  return () => make(mb => { for (const s of [-1, 1]) eye(mb, s * x, y, z, r, s, iris); });
}

const WHITE = R('#f4efe4'), CREAM = R('#e9ddc6');

// ───────── Species ─────────

function dog(): Spec {
  const base = C('dog'), cream = R('#e8d6b8'), dark = R('#3a281c');
  const fur = coat(base, { belly: cream, bellyAmt: 0.75, back: shade(base, 0.8), mottle: dark, mottleAmt: 0.35, mottleScale: 9, seed: 3, mark: (a, c) => (a.s > 0.86 && a.out[1] < 0.2 ? mixRGB(c, cream, 0.7) : c) });
  const paws: Shader = a => (a.s > 0.55 ? mixRGB(fur(a), WHITE, smoothstep(0.55, 0.75, a.s)) : fur(a));
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.36, 0], skin: 'fur', build: c => make(mb => body(mb, [st(0, -0.01, 0.29, 0.05, 0.07), st(0, 0, 0.2, 0.085, 0.125), st(0, 0.015, 0.04, 0.08, 0.115), st(0, 0.03, -0.08, 0.068, 0.095), st(0, 0.035, -0.22, 0.082, 0.105), st(0, 0.02, -0.31, 0.05, 0.07)], c, fur, { rings: 12 })) });
  const head = add({ anim: 'head', pos: [0, 0.43, 0.26], skin: 'fur', build: c => make(mb => {
    const hc: Shader = a => (a.s > 0.7 ? mixRGB(fur(a), dark, smoothstep(0.7, 0.95, a.s) * 0.8) : fur(a));
    body(mb, [st(0, -0.02, -0.03, 0.058, 0.066), st(0, 0.045, 0.045, 0.05, 0.055)], c, fur, { rings: 5, capStart: false, capEnd: false });
    body(mb, [st(0, 0.11, 0.07, 0.05, 0.052), st(0, 0.105, 0.14, 0.046, 0.046), st(0, 0.088, 0.21, 0.03, 0.03), st(0, 0.082, 0.27, 0.021, 0.021)], c, hc, { rings: 8 });
    body(mb, [st(0, 0.066, 0.1, 0.03, 0.013), st(0, 0.064, 0.18, 0.026, 0.011), st(0, 0.066, 0.25, 0.017, 0.009)], c, flat(shade(cream, 0.92)), { rings: 5 });
    mb.ellipsoid(0, 0.09, 0.285, 0.02, 0.014, 0.014, R('#141010'), undefined, undefined, 6);
    nostril(mb, 0.008, 0.094, 0.292, 0.004); nostril(mb, -0.008, 0.094, 0.292, 0.004);
  }) });
  add({ anim: 'eyes', pos: [0, 0.43, 0.26], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.034, 0.125, 0.155, 0.0095, R('#6a3f1c')) });
  for (const s of [-1, 1]) add({ anim: 'ear', pos: [0, 0.43, 0.26], side: s, skin: 'fur', attach: { to: head, offset: [s * 0.04, 0.152, 0.095] }, build: c => ear(c, s, 0.085, 0.05, [0.5, -0.8, -0.1], coat(shade(base, 0.7), { seed: 5 }), R('#b88f6e')) });
  add({ anim: 'tail', pos: [0, 0.385, -0.3], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0, 0.022, 0.022), st(0, 0.06, -0.06, 0.02, 0.02), st(0, 0.13, -0.09, 0.015, 0.015), st(0, 0.185, -0.085, 0.011, 0.011)], c, a => (a.s > 0.82 ? cream : fur(a)), { rings: 7, sides: 6 })) });
  const sock: Shader = a => paws(a);
  quadLegs(add, { fl: 0, hr: 0, fr: 0.5, hl: 0.5 }, {
    skin: 'fur',
    fore: { pos: [0, 0.3, 0.21], stance: 0.07, len: 0.3, knee: [0, -0.15, 0], up: c => legUpper(c, { len: 0.15, rx0: 0.036, ry0: 0.042, rx1: 0.024, ry1: 0.026, col: sock }), low: c => legLower(c, { len: 0.15, r: 0.02, col: sock, end: 'paw', endCol: WHITE, w: 0.05 }) },
    hind: { pos: [0, 0.32, -0.22], stance: 0.078, len: 0.32, knee: [0, -0.15, 0.04], up: c => legUpper(c, { len: 0.15, rx0: 0.05, ry0: 0.065, rx1: 0.024, ry1: 0.028, bz: 0.04, col: sock }), low: c => legLower(c, { len: 0.17, r: 0.019, col: sock, end: 'paw', endCol: WHITE, w: 0.05, bz: -0.04 }) },
  });
  return { parts, scale: 1, yawOffset: 0, amp: 0.5, family: 'quad', gait: 'trot', quad: 'trot', legLen: 0.31, halfLen: 0.25, halfWid: 0.08 };
}

function pig(): Spec {
  const base = C('pig'), belly = R('#f2c4bc'), patch = R('#a8605a');
  const hide = coat(base, { belly, bellyAmt: 0.6, mottle: patch, mottleAmt: 0.5, mottleScale: 5, seed: 8 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.34, 0], skin: 'hide', build: c => make(mb => body(mb, [st(0, -0.01, 0.33, 0.09, 0.11), st(0, 0, 0.2, 0.14, 0.17), st(0, 0, 0, 0.15, 0.18), st(0, 0, -0.2, 0.14, 0.17), st(0, -0.02, -0.33, 0.1, 0.12), st(0, -0.04, -0.38, 0.05, 0.06)], c, hide, { rings: 12 })) });
  const head = add({ anim: 'head', pos: [0, 0.37, 0.31], skin: 'hide', build: c => make(mb => {
    const snout: Shader = a => (a.s > 0.78 ? mixRGB(hide(a), R('#d98c88'), smoothstep(0.78, 0.95, a.s)) : hide(a));
    body(mb, [st(0, 0.0, -0.04, 0.1, 0.1), st(0, 0.01, 0.05, 0.095, 0.095), st(0, -0.015, 0.14, 0.07, 0.07), st(0, -0.03, 0.22, 0.055, 0.05)], c, snout, { rings: 9 });
    mb.ellipsoid(0, -0.032, 0.255, 0.05, 0.046, 0.016, R('#e69a96'), undefined, undefined, 8);
    nostril(mb, 0.017, -0.03, 0.27, 0.008, R('#6a2e2e')); nostril(mb, -0.017, -0.03, 0.27, 0.008, R('#6a2e2e'));
  }) });
  add({ anim: 'eyes', pos: [0, 0.37, 0.31], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.075, 0.045, 0.07, 0.009, R('#5a3a26')) });
  for (const s of [-1, 1]) add({ anim: 'ear', pos: [0, 0.37, 0.31], side: s, skin: 'hide', attach: { to: head, offset: [s * 0.06, 0.085, 0.02] }, build: c => ear(c, s, 0.12, 0.085, [0.55, -0.45, 0.45], coat(shade(base, 0.92), { seed: 2 }), R('#e8a09a')) });
  add({ anim: 'tail', pos: [0, 0.37, -0.37], skin: 'hide', build: c => make(mb => body(mb, [st(0, 0, 0, 0.014, 0.014), st(0.0, 0.03, -0.03, 0.011, 0.011), st(0.03, 0.05, -0.02, 0.009, 0.009), st(0.03, 0.03, 0.01, 0.007, 0.007), st(0, 0.02, 0.02, 0.006, 0.006)], c, flat(shade(base, 0.9)), { rings: 8, sides: 5 })) });
  quadLegs(add, { hl: 0, fl: 0.25, hr: 0.5, fr: 0.75 }, {
    skin: 'hide',
    fore: { pos: [0, 0.22, 0.22], stance: 0.1, len: 0.22, knee: [0, -0.1, 0], up: c => legUpper(c, { len: 0.1, rx0: 0.05, ry0: 0.055, rx1: 0.03, ry1: 0.03, col: hide }), low: c => legLower(c, { len: 0.12, r: 0.026, col: hide, end: 'split', endCol: R('#3a2a28'), w: 0.06 }) },
    hind: { pos: [0, 0.23, -0.22], stance: 0.1, len: 0.23, knee: [0, -0.1, 0.02], up: c => legUpper(c, { len: 0.1, rx0: 0.06, ry0: 0.07, rx1: 0.03, ry1: 0.03, bz: 0.02, col: hide }), low: c => legLower(c, { len: 0.13, r: 0.025, col: hide, end: 'split', endCol: R('#3a2a28'), w: 0.06, bz: -0.02 }) },
  });
  return { parts, scale: 1, yawOffset: 0, amp: 0.38, family: 'quad', gait: 'walk', quad: 'walk', legLen: 0.22, halfLen: 0.3, halfWid: 0.1 };
}

function goat(): Spec {
  const base = C('goat'), belly = R('#f3ebdc'), grey = R('#8d8576');
  const fur = coat(base, { belly, bellyAmt: 0.6, mottle: grey, mottleAmt: 0.35, mottleScale: 7, seed: 12 });
  const dark = R('#3b3027'), horn = R('#b8a98a');
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.55, 0], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0.27, 0.07, 0.1), st(0, 0.02, 0.15, 0.1, 0.15), st(0, 0, -0.02, 0.1, 0.14), st(0, 0.01, -0.2, 0.1, 0.14), st(0, -0.01, -0.3, 0.06, 0.1)], c, fur, { rings: 11 })) });
  const head = add({ anim: 'head', pos: [0, 0.66, 0.25], skin: 'fur', build: c => make(mb => {
    body(mb, [st(0, -0.04, -0.03, 0.06, 0.07), st(0, 0.04, 0.04, 0.046, 0.055), st(0, 0.1, 0.1, 0.043, 0.05)], c, fur, { rings: 6, capStart: false, capEnd: false });
    body(mb, [st(0, 0.14, 0.11, 0.046, 0.05), st(0, 0.125, 0.17, 0.038, 0.04), st(0, 0.105, 0.225, 0.03, 0.03), st(0, 0.1, 0.255, 0.024, 0.022)], c, a => (a.s > 0.7 ? mixRGB(fur(a), dark, 0.55) : fur(a)), { rings: 7 });
    // Beard.
    body(mb, [st(0, 0.09, 0.22, 0.01, 0.012), st(0, 0.045, 0.215, 0.012, 0.014), st(0, 0.02, 0.2, 0.004, 0.006)], c, flat(shade(belly, 0.95)), { rings: 4, sides: 5 });
    // Swept-back horns.
    for (const s of [-1, 1]) body(mb, [st(s * 0.022, 0.18, 0.08, 0.014, 0.014), st(s * 0.032, 0.235, 0.065, 0.012, 0.012), st(s * 0.04, 0.275, 0.0, 0.009, 0.009), st(s * 0.042, 0.28, -0.07, 0.004, 0.004)], c, a => mixRGB(horn, shade(horn, 0.6), a.s * 0.7), { rings: 9, sides: 6 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.66, 0.25], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.042, 0.155, 0.1, 0.0105, R('#b8a23a')) });
  for (const s of [-1, 1]) add({ anim: 'ear', pos: [0, 0.66, 0.25], side: s, skin: 'fur', attach: { to: head, offset: [s * 0.045, 0.15, 0.06] }, build: c => ear(c, s, 0.1, 0.045, [1, -0.1, -0.2], coat(shade(base, 0.85), { seed: 4 }), R('#e9c4b8')) });
  add({ anim: 'tail', pos: [0, 0.6, -0.3], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0, 0.018, 0.016), st(0, 0.04, -0.03, 0.015, 0.014), st(0, 0.075, -0.045, 0.006, 0.006)], c, fur, { rings: 4, sides: 5 })) });
  const hooves = R('#2b221b');
  quadLegs(add, { fl: 0, hr: 0, fr: 0.5, hl: 0.5 }, {
    skin: 'fur',
    fore: { pos: [0, 0.42, 0.2], stance: 0.065, len: 0.42, knee: [0, -0.2, 0], up: c => legUpper(c, { len: 0.2, rx0: 0.04, ry0: 0.05, rx1: 0.022, ry1: 0.024, col: fur }), low: c => legLower(c, { len: 0.22, r: 0.017, col: fur, end: 'split', endCol: hooves, w: 0.045 }) },
    hind: { pos: [0, 0.43, -0.2], stance: 0.07, len: 0.43, knee: [0, -0.2, 0.05], up: c => legUpper(c, { len: 0.2, rx0: 0.055, ry0: 0.07, rx1: 0.022, ry1: 0.026, bz: 0.05, col: fur }), low: c => legLower(c, { len: 0.23, r: 0.017, col: fur, end: 'split', endCol: hooves, w: 0.045, bz: -0.05 }) },
  });
  return { parts, scale: 1, yawOffset: 0, amp: 0.45, family: 'quad', gait: 'trot', quad: 'trot', legLen: 0.42, halfLen: 0.28, halfWid: 0.08 };
}

function boar(): Spec {
  const base = C('boar'), grey = R('#7a6a5a'), dark = R('#1f1713');
  const fur = coat(base, { belly: shade(base, 1.35), bellyAmt: 0.6, mottle: grey, mottleAmt: 0.5, mottleScale: 22, seed: 21, mark: (a, c) => (a.out[1] > 0.7 ? mixRGB(c, dark, 0.45 * smoothstep(0.7, 0.95, a.out[1])) : c) });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.5, 0], skin: 'fur', build: c => make(mb => {
    body(mb, [st(0, 0.03, 0.4, 0.1, 0.15), st(0, 0.06, 0.26, 0.17, 0.24), st(0, 0.02, 0.02, 0.16, 0.22), st(0, -0.02, -0.2, 0.14, 0.2), st(0, -0.04, -0.36, 0.09, 0.14)], c, fur, { rings: 12 });
    // Bristle mane: a row of stiff dark hairs along the shoulders and spine.
    for (let i = 0; i < (c.lod ? 6 : 12); i++) { const z = 0.3 - i * 0.045; feather(mb, [0, 0.27 - i * 0.012, z], [0, 1, -0.5], 0.06, 0.012, 0.01, [1, 0, 0], dark, shade(grey, 0.7), grey, 2); }
  }) });
  const head = add({ anim: 'head', pos: [0, 0.52, 0.4], skin: 'fur', build: c => make(mb => {
    const hd: Shader = a => (a.s > 0.75 ? mixRGB(fur(a), R('#2a201b'), smoothstep(0.75, 0.95, a.s)) : fur(a));
    body(mb, [st(0, -0.02, -0.06, 0.13, 0.15), st(0, 0.0, 0.06, 0.11, 0.12), st(0, -0.03, 0.17, 0.075, 0.08), st(0, -0.06, 0.29, 0.055, 0.055), st(0, -0.065, 0.34, 0.05, 0.047)], c, hd, { rings: 9 });
    mb.ellipsoid(0, -0.065, 0.352, 0.05, 0.047, 0.016, R('#3d2d27'), undefined, undefined, 7);
    nostril(mb, 0.018, -0.063, 0.364, 0.008); nostril(mb, -0.018, -0.063, 0.364, 0.008);
    for (const s of [-1, 1]) body(mb, [st(s * 0.048, -0.1, 0.26, 0.013, 0.013), st(s * 0.075, -0.075, 0.3, 0.011, 0.011), st(s * 0.082, -0.015, 0.32, 0.005, 0.005)], c, a => mixRGB(R('#d9d0b4'), R('#8a7d5e'), 1 - a.s), { rings: 6, sides: 5 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.52, 0.4], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.085, 0.045, 0.1, 0.01, R('#4a2a14')) });
  for (const s of [-1, 1]) add({ anim: 'ear', pos: [0, 0.52, 0.4], side: s, skin: 'fur', attach: { to: head, offset: [s * 0.075, 0.1, 0.01] }, build: c => ear(c, s, 0.1, 0.06, [0.35, 0.8, -0.2], coat(shade(base, 0.8), { seed: 2 }), R('#6a4a3a')) });
  add({ anim: 'tail', pos: [0, 0.54, -0.4], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0, 0.012, 0.012), st(0, -0.04, -0.03, 0.01, 0.01), st(0, -0.1, -0.035, 0.008, 0.008), st(0, -0.14, -0.03, 0.01, 0.01)], c, a => (a.s > 0.8 ? dark : fur(a)), { rings: 6, sides: 5 })) });
  quadLegs(add, { fl: 0, hr: 0, fr: 0.5, hl: 0.5 }, {
    skin: 'fur',
    fore: { pos: [0, 0.34, 0.26], stance: 0.1, len: 0.34, knee: [0, -0.16, 0], up: c => legUpper(c, { len: 0.16, rx0: 0.06, ry0: 0.07, rx1: 0.033, ry1: 0.034, col: fur }), low: c => legLower(c, { len: 0.18, r: 0.025, col: a => mixRGB(fur(a), dark, 0.5), end: 'split', endCol: R('#1a1410'), w: 0.06 }) },
    hind: { pos: [0, 0.34, -0.22], stance: 0.1, len: 0.34, knee: [0, -0.16, 0.03], up: c => legUpper(c, { len: 0.16, rx0: 0.07, ry0: 0.085, rx1: 0.033, ry1: 0.036, bz: 0.03, col: fur }), low: c => legLower(c, { len: 0.18, r: 0.025, col: a => mixRGB(fur(a), dark, 0.5), end: 'split', endCol: R('#1a1410'), w: 0.06, bz: -0.03 }) },
  });
  return { parts, scale: 1, yawOffset: 0, amp: 0.42, family: 'quad', gait: 'trot', quad: 'trot', legLen: 0.34, halfLen: 0.36, halfWid: 0.12 };
}

function monkey(): Spec {
  const base = C('monkey'), face = R('#d8b98f'), pale = R('#c9aa7c'), dark = R('#4a3522');
  const fur = coat(base, { belly: pale, bellyAmt: 0.5, back: shade(base, 0.8), mottle: dark, mottleAmt: 0.35, mottleScale: 18, seed: 31 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0, 0], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0.2, -0.06, 0.07, 0.06), st(0, 0.3, -0.03, 0.085, 0.075), st(0, 0.4, 0.03, 0.08, 0.07), st(0, 0.47, 0.06, 0.05, 0.05)], c, fur, { rings: 9, up: [0, 0, 1] })) });
  const head = add({ anim: 'head', pos: [0, 0.5, 0.06], skin: 'fur', build: c => make(mb => {
    body(mb, [st(0, 0.0, -0.01, 0.075, 0.075), st(0, 0.075, 0.0, 0.085, 0.082), st(0, 0.085, 0.03, 0.075, 0.07)], c, fur, { rings: 6 });
    mb.ellipsoid(0, 0.065, 0.062, 0.058, 0.052, 0.034, face, undefined, undefined, 8);
    mb.ellipsoid(0, 0.04, 0.08, 0.034, 0.028, 0.03, shade(face, 0.9), undefined, undefined, 7);
    nostril(mb, 0.008, 0.052, 0.108, 0.004); nostril(mb, -0.008, 0.052, 0.108, 0.004);
    mb.ellipsoid(0, 0.022, 0.085, 0.022, 0.003, 0.02, R('#6a4036'), undefined, undefined, 5);
    for (const s of [-1, 1]) mb.ellipsoid(s * 0.088, 0.07, 0.0, 0.012, 0.024, 0.02, face, undefined, undefined, 6);
  }) });
  add({ anim: 'eyes', pos: [0, 0.5, 0.06], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.03, 0.084, 0.088, 0.0095, R('#6b4524')) });
  add({ anim: 'tail', pos: [0, 0.24, -0.09], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0, 0.018, 0.018), st(0, -0.04, -0.1, 0.016, 0.016), st(0, 0.0, -0.2, 0.014, 0.014), st(0, 0.12, -0.24, 0.013, 0.013), st(0, 0.2, -0.2, 0.011, 0.011), st(0, 0.22, -0.14, 0.009, 0.009)], c, fur, { rings: 12, sides: 6 })) });
  const handCol: Shader = a => (a.s > 0.7 ? mixRGB(fur(a), R('#2c2018'), 0.7) : fur(a));
  // Legs (hind) with a bent knee; arms hang long and swing opposite the legs.
  for (const s of [-1, 1]) {
    const ph = (s < 0 ? 0 : 0.5) * Math.PI * 2;
    const i = add({ anim: 'leg', pos: [s * 0.065, 0.22, -0.03], skin: 'fur', phase: ph, side: s, len: 0.22, tag: 'hind', build: c => legUpper(c, { len: 0.11, rx0: 0.04, ry0: 0.05, rx1: 0.024, ry1: 0.026, bz: 0.025, col: fur }) });
    add({ anim: 'shin', pos: [s * 0.065, 0.22, -0.03], skin: 'fur', phase: ph, side: s, len: 0.22, tag: 'hind', attach: { to: i, offset: [0, -0.11, 0.025] }, build: c => legLower(c, { len: 0.11, r: 0.019, col: handCol, end: 'paw', endCol: dark, w: 0.045, bz: -0.025 }) });
    const j = add({ anim: 'leg', pos: [s * 0.1, 0.42, 0.02], skin: 'fur', phase: ph + Math.PI, side: s, len: 0.28, tag: 'arm', build: c => legUpper(c, { len: 0.14, rx0: 0.03, ry0: 0.032, rx1: 0.02, ry1: 0.02, bz: -0.01, col: fur }) });
    add({ anim: 'shin', pos: [s * 0.1, 0.42, 0.02], skin: 'fur', phase: ph + Math.PI, side: s, len: 0.28, tag: 'arm', attach: { to: j, offset: [0, -0.14, -0.01] }, build: c => legLower(c, { len: 0.14, r: 0.016, col: handCol, end: 'paw', endCol: dark, w: 0.04, bz: 0.01 }) });
  }
  return { parts, scale: 1, yawOffset: 0, amp: 0.55, family: 'biped', gait: 'walk', legLen: 0.22, halfLen: 0.12, halfWid: 0.08 };
}

// ───────── Birds ─────────

function birdLegs(add: Add, o: { x: number; y: number; z: number; up: number; low: number; r: number; col: RGB; thigh: Shader; toeLen: number; ntoes: number; hind: number; skin?: SkinKind }): void {
  for (const s of [-1, 1]) {
    const ph = (s < 0 ? 0 : 0.5) * Math.PI * 2;
    const i = add({ anim: 'leg', pos: [s * o.x, o.y, o.z], skin: o.skin ?? 'feather', phase: ph, side: s, len: o.up + o.low, tag: 'bird', build: c => legUpper(c, { len: o.up, rx0: o.r * 2.4, ry0: o.r * 2.6, rx1: o.r * 1.1, ry1: o.r * 1.2, bz: 0, col: o.thigh }) });
    add({ anim: 'shin', pos: [s * o.x, o.y, o.z], skin: 'scale', phase: ph, side: s, len: o.up + o.low, tag: 'bird', attach: { to: i, offset: [0, -o.up, 0] },
      build: c => make(mb => {
        body(mb, [st(0, 0.003, 0, o.r * 1.1, o.r * 1.1), st(0, -o.low * 0.5, 0, o.r * 0.8, o.r * 0.8), st(0, -o.low * 0.96, 0, o.r, o.r)], c, flat(o.col), { rings: 5, sides: 5, up: [0, 0, 1] });
        toes(mb, -o.low, o.toeLen, o.r * 0.75, o.col, R('#2a2420'), o.ntoes, 0.5, o.hind);
      }) });
  }
}

function birdWings(add: Add, w: WingStyle, x: number, y: number, z: number, tag = 'wing'): void {
  for (const s of [-1, 1]) {
    const i = add({ anim: 'wing', pos: [s * x, y, z], skin: 'feather', side: s, tag, phase: s, build: c => wingArm(c, w, s) });
    add({ anim: 'tip', pos: [s * x, y, z], skin: 'feather', side: s, tag, attach: { to: i, offset: [s * w.arm, 0, 0] }, build: c => wingHand(c, w, s) });
  }
}

function chicken(): Spec {
  const base = C('chicken'), gold = R('#d8913a'), black = R('#1d2420'), green = R('#2c5a4a'), red = R('#c42a2a');
  const plume = coat(base, { belly: shade(base, 0.7), bellyAmt: 0.5, mottle: gold, mottleAmt: 0.6, mottleScale: 22, seed: 41, mark: (a, c) => (a.s < 0.28 ? mixRGB(c, black, 0.7 * (1 - a.s / 0.28)) : c) });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.26, 0], skin: 'feather', build: c => make(mb => body(mb, [st(0, -0.01, 0.17, 0.02, 0.025), st(0, -0.015, 0.12, 0.075, 0.085), st(0, 0, 0, 0.085, 0.095), st(0, 0.02, -0.1, 0.07, 0.085), st(0, 0.05, -0.18, 0.035, 0.05), st(0, 0.07, -0.22, 0.012, 0.02)], c, plume, { rings: 10 })) });
  const head = add({ anim: 'head', pos: [0, 0.33, 0.11], skin: 'feather', build: c => make(mb => {
    const hackle: Shader = a => mixRGB(gold, shade(base, 0.9), a.s * 0.4 + 0.1 * Math.sin(a.p[1] * 160));
    body(mb, [st(0, -0.015, -0.012, 0.046, 0.046), st(0, 0.05, 0.002, 0.03, 0.03), st(0, 0.105, 0.022, 0.02, 0.022)], c, hackle, { rings: 7, capStart: false });
    mb.ellipsoid(0, 0.145, 0.04, 0.019, 0.022, 0.03, R('#dcc9a8'), undefined, undefined, 7);
    body(mb, [st(0, 0.145, 0.062, 0.011, 0.01), st(0, 0.14, 0.085, 0.006, 0.006), st(0, 0.136, 0.1, 0.002, 0.002)], c, a => mixRGB(R('#e8b24a'), R('#a8742a'), a.s), { rings: 4, sides: 5 });
    for (let i = 0; i < 3; i++) mb.ellipsoid(0, 0.172 + (i === 1 ? 0.012 : 0.0), 0.022 + i * 0.016, 0.004, i === 1 ? 0.02 : 0.015, 0.014, red, undefined, undefined, 5);
    mb.ellipsoid(0, 0.11, 0.068, 0.005, 0.02, 0.008, red, undefined, undefined, 5);
    for (const s of [-1, 1]) mb.ellipsoid(s * 0.016, 0.122, 0.044, 0.004, 0.011, 0.008, R('#d4c4b0'), undefined, undefined, 4);
  }) });
  add({ anim: 'eyes', pos: [0, 0.33, 0.11], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.0195, 0.153, 0.05, 0.0065, R('#c46a1a')) });
  add({ anim: 'tail', pos: [0, 0.32, -0.17], skin: 'feather', build: c => make(mb => {
    const nf = c.lod ? 3 : 6;
    for (let i = 0; i < nf; i++) {
      const u = i / (nf - 1) - 0.5, dx = u * 0.1;
      const col = (a: LoftSample): RGB => mixRGB(mixRGB(green, black, 0.35), gold, smoothstep(0.85, 1, a.s) * 0.5);
      body(mb, [st(0, 0, 0, 0.018, 0.004), st(dx * 0.6, 0.06, -0.035, 0.022, 0.004), st(dx * 1.1, 0.1, -0.1, 0.022, 0.004), st(dx * 1.4, 0.09, -0.17, 0.012, 0.003)], c, col, { rings: 6, sides: 4, up: [Math.cos(u * 1.4), 0, Math.sin(u * 1.4)] });
    }
  }) });
  birdWings(add, { arm: 0.09, hand: 0.1, chord: 0.12, cover: shade(gold, 0.95), second: base, primary: shade(base, 0.7), tip: black, shaftCol: R('#e9d8b8'), nPrim: 7, nSec: 7, thick: 0.012 }, 0.082, 0.32, 0.05);
  birdLegs(add, { x: 0.04, y: 0.2, z: -0.01, up: 0.09, low: 0.11, r: 0.0085, col: R('#d6aa48'), thigh: plume, toeLen: 0.05, ntoes: 3, hind: 0.4 });
  return { parts, scale: 1, yawOffset: 0, amp: 0.7, family: 'biped', gait: 'bird', legLen: 0.2, halfLen: 0.15, halfWid: 0.06 };
}

function flamingo(): Spec {
  const base = C('flamingo'), deep = R('#e8607e'), pale = R('#f7b8c4'), black = R('#1b1618');
  const plume = coat(base, { belly: pale, bellyAmt: 0.3, mottle: deep, mottleAmt: 0.5, mottleScale: 10, seed: 51 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.72, 0], skin: 'feather', build: c => make(mb => body(mb, [st(0, 0, 0.16, 0.035, 0.05), st(0, 0, 0.08, 0.08, 0.095), st(0, 0.01, -0.05, 0.085, 0.095), st(0, 0.03, -0.17, 0.06, 0.07), st(0, 0.04, -0.25, 0.02, 0.03)], c, plume, { rings: 10 })) });
  const head = add({ anim: 'head', pos: [0, 0.78, 0.14], skin: 'feather', build: c => make(mb => {
    // The S-curved neck, then the small head with the bent, black-tipped bill.
    body(mb, [st(0, 0, -0.01, 0.04, 0.045), st(0, 0.1, 0.03, 0.022, 0.024), st(0, 0.2, 0.0, 0.016, 0.017), st(0, 0.3, 0.035, 0.015, 0.016), st(0, 0.39, 0.075, 0.014, 0.015)], c, a => mixRGB(plume(a), pale, 0.2 + 0.1 * Math.sin(a.p[1] * 90)), { rings: 12, sides: 7, capStart: false });
    mb.ellipsoid(0, 0.405, 0.085, 0.022, 0.022, 0.03, pale, undefined, undefined, 7);
    body(mb, [st(0, 0.4, 0.105, 0.016, 0.014), st(0, 0.395, 0.145, 0.014, 0.012), st(0, 0.375, 0.18, 0.011, 0.01), st(0, 0.34, 0.2, 0.004, 0.004)], c, a => (a.s > 0.45 ? black : mixRGB(R('#f4d8dc'), black, a.s)), { rings: 8, sides: 6 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.78, 0.14], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.0215, 0.412, 0.1, 0.0055, R('#e8c43a')) });
  add({ anim: 'tail', pos: [0, 0.76, -0.2], skin: 'feather', build: c => make(mb => body(mb, [st(0, 0, 0.02, 0.03, 0.006), st(0, -0.02, -0.06, 0.026, 0.005), st(0, -0.05, -0.12, 0.012, 0.004)], c, a => mixRGB(plume(a), black, smoothstep(0.7, 1, a.s)), { rings: 5, sides: 4 })) });
  birdWings(add, { arm: 0.15, hand: 0.17, chord: 0.2, cover: deep, second: pale, primary: shade(black, 1.2), tip: black, shaftCol: R('#fbe6ea'), nPrim: 8, nSec: 8, thick: 0.014 }, 0.085, 0.79, 0.02);
  birdLegs(add, { x: 0.045, y: 0.64, z: -0.01, up: 0.3, low: 0.34, r: 0.0085, col: deep, thigh: flat(deep), toeLen: 0.075, ntoes: 3, hind: 0.3, skin: 'scale' });
  return { parts, scale: 1, yawOffset: 0, amp: 0.4, family: 'biped', gait: 'bird', legLen: 0.64, halfLen: 0.2, halfWid: 0.06, wingSpan: 0.8 };
}

function parrot(): Spec {
  const red = C('parrot'), blue = R('#2f6aa8'), yellow = R('#e9c53a'), white = R('#f2e7cc'), dark = R('#2a2420');
  const plume = coat(red, { belly: shade(red, 0.85), mottle: shade(red, 1.15), mottleAmt: 0.4, mottleScale: 20, seed: 61 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0, 0], skin: 'feather', build: c => make(mb => body(mb, [st(0, 0.0, 0.1, 0.02, 0.025), st(0, 0.0, 0.06, 0.05, 0.055), st(0, 0, -0.02, 0.055, 0.06), st(0, -0.01, -0.1, 0.04, 0.045), st(0, -0.012, -0.16, 0.012, 0.015)], c, plume, { rings: 9 })) });
  const head = add({ anim: 'head', pos: [0, 0.035, 0.1], skin: 'feather', build: c => make(mb => {
    body(mb, [st(0, 0.0, -0.01, 0.038, 0.04), st(0, 0.012, 0.03, 0.04, 0.042), st(0, 0.01, 0.055, 0.025, 0.028)], c, plume, { rings: 6 });
    mb.ellipsoid(0, 0.0, 0.052, 0.032, 0.03, 0.024, white, undefined, undefined, 7);
    body(mb, [st(0, 0.014, 0.052, 0.014, 0.014), st(0, 0.016, 0.078, 0.014, 0.017), st(0, 0.0, 0.098, 0.011, 0.014), st(0, -0.03, 0.098, 0.004, 0.006)], c, a => mixRGB(R('#efe6d2'), R('#9a8f78'), a.s), { rings: 8, sides: 6 });
    body(mb, [st(0, -0.008, 0.062, 0.011, 0.008), st(0, -0.02, 0.082, 0.008, 0.008), st(0, -0.02, 0.095, 0.004, 0.004)], c, flat(dark), { rings: 4, sides: 5 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.035, 0.1], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.0345, 0.02, 0.045, 0.0075, R('#f0e8a0')) });
  add({ anim: 'tail', pos: [0, -0.005, -0.1], skin: 'feather', build: c => make(mb => {
    const cols = [blue, red, yellow, blue, red];
    for (let i = 0; i < (c.lod ? 3 : 5); i++) {
      const u = (i - 2) * 0.04, col = cols[i];
      body(mb, [st(0, 0, 0, 0.012, 0.003), st(u * 0.5, 0.0, -0.1, 0.016, 0.003), st(u, -0.01, -0.22, 0.014, 0.003), st(u * 1.1, -0.012, -0.29, 0.004, 0.002)], c, a => mixRGB(col, shade(blue, 0.8), smoothstep(0.7, 1, a.s)), { rings: 5, sides: 4, up: [0, 1, 0] });
    }
  }) });
  birdWings(add, { arm: 0.1, hand: 0.13, chord: 0.11, cover: red, second: mixRGB(blue, yellow, 0.35), primary: blue, tip: shade(blue, 0.55), shaftCol: R('#a9c4e2'), nPrim: 7, nSec: 7, thick: 0.01 }, 0.045, 0.02, 0.01);
  birdLegs(add, { x: 0.025, y: -0.04, z: -0.005, up: 0.03, low: 0.035, r: 0.0065, col: R('#6f6a64'), thigh: plume, toeLen: 0.025, ntoes: 2, hind: 0.9, skin: 'scale' });
  return { parts, scale: 1.1, yawOffset: 0, amp: 0.5, family: 'flyer', gait: 'bird', legLen: 0.075, halfLen: 0.1, halfWid: 0.05, wingSpan: 0.5 };
}

function seagull(): Spec {
  const white = R('#f5f5f1'), mantle = R('#9aa3ab'), black = R('#23282d'), yellow = R('#f0b323'), pink = R('#d98a78');
  const plume = coat(white, { belly: white, back: mantle, mottle: shade(white, 0.92), mottleAmt: 0.3, mottleScale: 16, seed: 71 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0, 0], skin: 'feather', build: c => make(mb => body(mb, [st(0, 0, 0.19, 0.02, 0.03), st(0, 0.0, 0.12, 0.06, 0.065), st(0, 0, 0.0, 0.07, 0.072), st(0, 0.005, -0.12, 0.05, 0.05), st(0, 0.01, -0.22, 0.025, 0.02), st(0, 0.012, -0.27, 0.008, 0.01)], c, plume, { rings: 10 })) });
  const head = add({ anim: 'head', pos: [0, 0.045, 0.2], skin: 'feather', build: c => make(mb => {
    body(mb, [st(0, -0.01, -0.02, 0.04, 0.045), st(0, 0.015, 0.03, 0.036, 0.04), st(0, 0.012, 0.065, 0.026, 0.03)], c, flat(white), { rings: 6 });
    body(mb, [st(0, 0.0, 0.06, 0.012, 0.012), st(0, -0.002, 0.1, 0.011, 0.012), st(0, -0.01, 0.135, 0.008, 0.01), st(0, -0.022, 0.15, 0.003, 0.004)], c, a => mixRGB(yellow, R('#d8a01a'), a.s * 0.4), { rings: 8, sides: 6 });
    mb.ellipsoid(0, -0.016, 0.128, 0.0105, 0.004, 0.0075, R('#d23c2d'), undefined, undefined, 4);
  }) });
  add({ anim: 'eyes', pos: [0, 0.045, 0.2], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.0345, 0.022, 0.04, 0.0085, R('#efe8c8')) });
  add({ anim: 'tail', pos: [0, 0.01, -0.2], skin: 'feather', build: c => make(mb => {
    for (let i = 0; i < (c.lod ? 3 : 5); i++) { const u = (i - 2) * 0.1; feather(mb, [u * 0.1, 0, 0], [u, 0, -1], 0.13 - Math.abs(u) * 0.05, 0.036, -0.004, [0, 1, 0], white, shade(white, 0.9), R('#d9d9d4'), 4); }
  }) });
  birdWings(add, { arm: 0.28, hand: 0.27, chord: 0.17, cover: white, second: mantle, primary: mixRGB(mantle, black, 0.45), tip: black, shaftCol: R('#e8ecee'), nPrim: 9, nSec: 9, thick: 0.014 }, 0.05, 0.03, 0.02);
  birdLegs(add, { x: 0.03, y: -0.05, z: -0.01, up: 0.04, low: 0.06, r: 0.0065, col: pink, thigh: flat(white), toeLen: 0.04, ntoes: 3, hind: 0.2, skin: 'scale' });
  return { parts, scale: 1, yawOffset: 0, amp: 0.5, family: 'flyer', gait: 'bird', legLen: 0.12, halfLen: 0.16, halfWid: 0.06, wingSpan: 1.1 };
}

function pelican(): Spec {
  const base = C('pelican'), white = R('#f3efe2'), dark = R('#3d3630'), orange = R('#e0a43a'), pouch = R('#c9783a'), crown = R('#e8d27a');
  const plume = coat(base, { belly: shade(base, 1.1), back: shade(base, 0.85), mottle: dark, mottleAmt: 0.35, mottleScale: 14, seed: 81 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0, 0], skin: 'feather', build: c => make(mb => body(mb, [st(0, 0, 0.24, 0.03, 0.04), st(0, 0, 0.14, 0.09, 0.1), st(0, 0, 0, 0.1, 0.105), st(0, 0.01, -0.14, 0.07, 0.07), st(0, 0.015, -0.26, 0.025, 0.025), st(0, 0.015, -0.32, 0.01, 0.012)], c, plume, { rings: 10 })) });
  const head = add({ anim: 'head', pos: [0, 0.06, 0.2], skin: 'feather', build: c => make(mb => {
    // Neck folded back into the S of a gliding pelican, head tucked, long bill forward.
    body(mb, [st(0, 0.0, 0.0, 0.05, 0.055), st(0, 0.06, 0.05, 0.028, 0.03), st(0, 0.08, 0.1, 0.026, 0.028), st(0, 0.06, 0.14, 0.032, 0.034)], c, a => mixRGB(white, plume(a), smoothstep(0.0, 0.2, 0.15 - a.s) * 0.2), { rings: 8, capStart: false });
    mb.ellipsoid(0, 0.085, 0.16, 0.034, 0.034, 0.045, white, undefined, undefined, 7);
    mb.ellipsoid(0, 0.112, 0.15, 0.03, 0.012, 0.04, crown, undefined, undefined, 6);
    body(mb, [st(0, 0.075, 0.19, 0.022, 0.014), st(0, 0.07, 0.3, 0.02, 0.012), st(0, 0.065, 0.42, 0.014, 0.01), st(0, 0.058, 0.48, 0.007, 0.012)], c, a => mixRGB(orange, R('#9a6a2a'), smoothstep(0.85, 1, a.s)), { rings: 9, sides: 6 });
    body(mb, [st(0, 0.06, 0.2, 0.02, 0.012), st(0, 0.032, 0.3, 0.024, 0.032), st(0, 0.036, 0.4, 0.014, 0.018), st(0, 0.054, 0.46, 0.006, 0.008)], c, a => mixRGB(pouch, orange, a.s * 0.6), { rings: 8, sides: 6 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.06, 0.2], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.032, 0.095, 0.155, 0.008, R('#f0f0d0')) });
  add({ anim: 'tail', pos: [0, 0.015, -0.28], skin: 'feather', build: c => make(mb => { for (let i = 0; i < 4; i++) { const u = (i - 1.5) * 0.12; feather(mb, [u * 0.05, 0, 0], [u, 0, -1], 0.13, 0.04, -0.004, [0, 1, 0], shade(base, 0.8), dark, R('#c9c0b0'), 3); } }) });
  birdWings(add, { arm: 0.3, hand: 0.29, chord: 0.22, cover: shade(base, 1.05), second: shade(base, 0.8), primary: dark, tip: R('#1f1b18'), shaftCol: R('#c9c0b0'), nPrim: 10, nSec: 10, thick: 0.02 }, 0.075, 0.04, 0.03);
  birdLegs(add, { x: 0.04, y: -0.07, z: -0.02, up: 0.04, low: 0.07, r: 0.01, col: R('#7a7468'), thigh: plume, toeLen: 0.07, ntoes: 3, hind: 0.2, skin: 'scale' });
  return { parts, scale: 1, yawOffset: 0, amp: 0.5, family: 'flyer', gait: 'bird', legLen: 0.14, halfLen: 0.22, halfWid: 0.08, wingSpan: 1.55 };
}

function fruitBat(): Spec {
  const base = C('fruit_bat'), collar = R('#a8703a'), mem = R('#3a2a22'), bone = R('#2a1d18');
  const fur = coat(base, { belly: shade(base, 1.25), mottle: shade(base, 0.7), mottleAmt: 0.3, mottleScale: 25, seed: 91, mark: (a, c) => (a.s < 0.32 ? mixRGB(c, collar, 0.6) : c) });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0, 0], skin: 'fur', build: c => make(mb => body(mb, [st(0, 0, 0.08, 0.03, 0.035), st(0, 0, 0.04, 0.042, 0.048), st(0, -0.005, -0.04, 0.036, 0.042), st(0, -0.01, -0.1, 0.018, 0.022)], c, fur, { rings: 8 })) });
  const head = add({ anim: 'head', pos: [0, 0.01, 0.1], skin: 'fur', build: c => make(mb => {
    body(mb, [st(0, 0.0, -0.01, 0.028, 0.03), st(0, 0.004, 0.03, 0.026, 0.026), st(0, -0.002, 0.058, 0.014, 0.014), st(0, -0.005, 0.075, 0.009, 0.009)], c, a => mixRGB(fur(a), R('#7a5638'), 0.35 + a.s * 0.3), { rings: 7 });
    mb.ellipsoid(0, -0.006, 0.077, 0.009, 0.006, 0.006, R('#1a1210'), undefined, undefined, 5);
    mb.ellipsoid(0, -0.016, 0.052, 0.009, 0.004, 0.02, R('#6a3f36'), undefined, undefined, 5);
    for (const s of [-1, 1]) body(mb, [st(s * 0.016, 0.022, 0.005, 0.01, 0.003), st(s * 0.022, 0.05, 0.002, 0.012, 0.003), st(s * 0.024, 0.07, 0.0, 0.003, 0.002)], c, flat(shade(R('#3a2a22'), 1)), { rings: 5, sides: 4, up: [1, 0, 0] });
  }) });
  add({ anim: 'eyes', pos: [0, 0.01, 0.1], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.019, 0.014, 0.032, 0.0075, R('#6a3a14')) });
  for (const s of [-1, 1]) {
    const i = add({ anim: 'wing', pos: [s * 0.03, 0.02, 0.02], skin: 'membrane', side: s, tag: 'wing', phase: s, build: c => batArm(c, 0.17, 0.12, base, mem, bone, s) });
    add({ anim: 'tip', pos: [s * 0.03, 0.02, 0.02], skin: 'membrane', side: s, tag: 'wing', attach: { to: i, offset: [s * 0.17, 0, 0] }, build: c => batHand(c, 0.26, 0.13, mem, bone, s) });
  }
  for (const s of [-1, 1]) add({ anim: 'leg', pos: [s * 0.02, -0.03, -0.07], skin: 'fur', side: s, phase: s, len: 0.06, tag: 'bat', build: c => legUpper(c, { len: 0.045, rx0: 0.012, ry0: 0.014, rx1: 0.006, ry1: 0.006, bz: -0.01, col: fur }) });
  return { parts, scale: 1, yawOffset: 0, amp: 0.5, family: 'bat', gait: 'none', legLen: 0.06, halfLen: 0.08, halfWid: 0.05, wingSpan: 0.48 };
}

// ───────── Crabs, tortoise, iguana ─────────

function crabLegs(add: Add, o: { z0: number; dz: number; x: number; y: number; up: number; out: number; low: number; col: Shader; r: number }): void {
  const TAU = Math.PI * 2, offs = [0, 0.5, 0.25, 0.75];
  for (const s of [-1, 1]) for (let k = 0; k < 4; k++) {
    const z = o.z0 - k * o.dz, ph = (offs[k] + (s > 0 ? 0.5 : 0)) * TAU, fan = (k - 1.5) * 0.18;
    const kneeUp: V3 = [s * o.up, o.out, -fan * 0.05];
    const i = add({ anim: 'leg', pos: [s * o.x, o.y, z], skin: 'chitin', phase: ph, side: s, len: 0.1, tag: 'crab', build: c => make(mb => body(mb, [st(0, 0, 0, o.r * 1.1, o.r * 1.1), st(kneeUp[0] * 0.5, kneeUp[1] * 0.5, kneeUp[2] * 0.5, o.r, o.r), st(kneeUp[0], kneeUp[1], kneeUp[2], o.r * 0.9, o.r * 0.9)], c, o.col, { rings: 4, sides: 5, up: [0, 0, 1] })) });
    add({ anim: 'shin', pos: [s * o.x, o.y, z], skin: 'chitin', phase: ph, side: s, len: 0.1, tag: 'crab', attach: { to: i, offset: kneeUp }, build: c => make(mb => body(mb, [st(0, 0, 0, o.r * 0.9, o.r * 0.9), st(s * o.low * 0.35, -o.out * 0.7 - o.low * 0.1, fan * 0.02, o.r * 0.7, o.r * 0.7), st(s * o.low * 0.6, -(o.y + o.out), fan * 0.04, o.r * 0.15, o.r * 0.15)], c, o.col, { rings: 4, sides: 5, up: [0, 0, 1] })) });
  }
}

function crab(): Spec {
  const base = C('crab'), light = R('#f1c9a0'), dark = R('#8a3a22');
  const shell = coat(base, { belly: light, bellyAmt: 0.9, mottle: dark, mottleAmt: 0.55, mottleScale: 22, seed: 101 });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  const bodyIdx = add({ anim: 'body', pos: [0, 0.07, 0], skin: 'chitin', build: c => make(mb => {
    // The carapace: a wide, low dome (loft runs left to right).
    body(mb, [st(-0.17, 0, 0.0, 0.03, 0.018), st(-0.12, 0.004, 0, 0.082, 0.04), st(0, 0.01, 0, 0.1, 0.05), st(0.12, 0.004, 0, 0.082, 0.04), st(0.17, 0, 0.0, 0.03, 0.018)], c, shell, { rings: 9, up: [0, 1, 0] });
    for (let i = 0; i < (c.lod ? 3 : 5); i++) mb.ellipsoid(-0.08 + i * 0.04, 0.015, 0.088, 0.012, 0.01, 0.01, shade(base, 1.2), undefined, undefined, 4);
    for (const s of [-1, 1]) body(mb, [st(s * 0.04, 0.03, 0.07, 0.006, 0.006), st(s * 0.046, 0.06, 0.1, 0.005, 0.005), st(s * 0.048, 0.072, 0.115, 0.005, 0.005)], c, flat(shade(base, 0.9)), { rings: 4, sides: 4 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.07, 0], skin: 'eye', attach: { to: bodyIdx, offset: [0, 0, 0] }, build: () => make(mb => { for (const s of [-1, 1]) eye(mb, s * 0.048, 0.077, 0.118, 0.0085, s); }) });
  for (const s of [-1, 1]) {
    const arm = add({ anim: 'claw', pos: [s * 0.15, 0.07, 0.07], skin: 'chitin', side: s, tag: 'claw', build: c => make(mb => body(mb, [st(0, 0, 0, 0.014, 0.014), st(s * 0.03, 0.012, 0.03, 0.016, 0.014), st(s * 0.04, 0.01, 0.05, 0.012, 0.012)], c, shell, { rings: 5, sides: 6, up: [0, 1, 0] })) });
    add({ anim: 'tip', pos: [s * 0.15, 0.07, 0.07], skin: 'chitin', side: s, tag: 'claw', attach: { to: arm, offset: [s * 0.04, 0.01, 0.05] }, build: c => make(mb => {
      mb.ellipsoid(s * 0.008, 0, 0.03, 0.03, 0.02, 0.038, shade(base, 1.1), undefined, undefined, 8);
      body(mb, [st(s * 0.0, 0, 0.05, 0.012, 0.01), st(s * 0.004, 0, 0.08, 0.01, 0.009), st(s * 0.01, 0, 0.1, 0.003, 0.003)], c, a => mixRGB(base, R('#f7e8d6'), smoothstep(0.7, 1, a.s)), { rings: 5, sides: 5 });
      body(mb, [st(s * 0.026, 0, 0.045, 0.009, 0.008), st(s * 0.032, 0, 0.078, 0.008, 0.007), st(s * 0.026, 0, 0.098, 0.003, 0.003)], c, a => mixRGB(base, R('#f7e8d6'), smoothstep(0.7, 1, a.s)), { rings: 5, sides: 5 });
    }) });
  }
  crabLegs(add, { z0: 0.05, dz: 0.035, x: 0.1, y: 0.06, up: 0.06, out: 0.045, low: 0.1, col: coat(shade(base, 0.9), { seed: 3 }), r: 0.0065 });
  return { parts, scale: 1, yawOffset: -Math.PI / 2, amp: 0.7, family: 'crab', gait: 'crab', legLen: 0.1, halfLen: 0.1, halfWid: 0.15 };
}

function hermitCrab(): Spec {
  const base = C('hermit_crab'), shellA = R('#e8dcc0'), shellB = R('#b8703f');
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  const body0 = add({ anim: 'body', pos: [0, 0.06, 0], skin: 'shell', build: c => make(mb => {
    // The borrowed shell: a whorled cone that spirals up and back.
    const turns = 2.4, n = c.lod ? 14 : 26, ctl: St[] = [];
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), a = u * turns * Math.PI * 2, r = 0.006 + 0.05 * Math.pow(1 - u, 0.8), rad = 0.008 + 0.03 * u;
      ctl.push(st(Math.cos(a) * rad, 0.012 + 0.058 * u, -0.03 - 0.022 * u + Math.sin(a) * rad, r, r));
    }
    body(mb, ctl, c, a => mixRGB(shellA, shellB, 0.5 + 0.3 * Math.sin(a.s * 36) + 0.12 * Math.sin(a.ang * 3)), { rings: n, sides: c.lod ? 6 : 9, capStart: true, capEnd: true });
    // The crab's body and abdomen peeking out of the mouth.
    mb.ellipsoid(0, -0.004, 0.044, 0.026, 0.02, 0.03, shade(base, 0.9), undefined, undefined, 7);
    for (const s of [-1, 1]) body(mb, [st(s * 0.012, 0.012, 0.062, 0.003, 0.003), st(s * 0.016, 0.034, 0.075, 0.003, 0.003)], c, flat(shade(base, 0.8)), { rings: 3, sides: 4 });
  }) });
  add({ anim: 'eyes', pos: [0, 0.06, 0], skin: 'eye', attach: { to: body0, offset: [0, 0, 0] }, build: () => make(mb => { for (const s of [-1, 1]) eye(mb, s * 0.016, 0.037, 0.078, 0.0055, s); }) });
  for (const s of [-1, 1]) {
    const big = s > 0;
    const arm = add({ anim: 'claw', pos: [s * 0.04, 0.045, 0.06], skin: 'chitin', side: s, tag: 'claw', build: c => make(mb => body(mb, [st(0, 0, 0, 0.008, 0.008), st(s * 0.01, 0.0, 0.025, 0.009, 0.008)], c, flat(shade(base, 1.05)), { rings: 3, sides: 5, up: [0, 1, 0] })) });
    add({ anim: 'tip', pos: [s * 0.04, 0.045, 0.06], skin: 'chitin', side: s, tag: 'claw', attach: { to: arm, offset: [s * 0.01, 0, 0.025] }, build: c => make(mb => {
      const k = big ? 1 : 0.6;
      mb.ellipsoid(0, 0, 0.022 * k, 0.018 * k, 0.012 * k, 0.026 * k, shade(base, 1.1), undefined, undefined, 6);
      body(mb, [st(0, 0, 0.04 * k, 0.007 * k, 0.006 * k), st(0, 0, 0.06 * k, 0.003, 0.003)], c, flat(shade(base, 1.2)), { rings: 3, sides: 4 });
    }) });
  }
  crabLegs(add, { z0: 0.03, dz: 0.03, x: 0.03, y: 0.04, up: 0.03, out: 0.025, low: 0.05, col: coat(shade(base, 0.8), { seed: 5 }), r: 0.0042 });
  return { parts, scale: 1, yawOffset: 0, amp: 0.6, family: 'crab', gait: 'crab', legLen: 0.06, halfLen: 0.06, halfWid: 0.06 };
}

function tortoise(): Spec {
  const base = C('tortoise'), skin = R('#8fa35e'), darkSkin = R('#6f7f48'), horn = R('#d8c690');
  const scute: Shader = a => {
    // Hexagon-ish plates: darker, ringed seams from a cell lattice on the shell surface.
    const gx = a.p[0] * 11, gz = a.p[2] * 11, cx = Math.floor(gx), cz = Math.floor(gz), fx = gx - cx - 0.5, fz = gz - cz - 0.5;
    const seam = smoothstep(0.38, 0.5, Math.max(Math.abs(fx), Math.abs(fz)));
    const hv = Math.sin(cx * 12.99 + cz * 78.23) * 43758.5, tone = 0.82 + (hv - Math.floor(hv)) * 0.15;
    const top = smoothstep(-0.1, 0.6, a.out[1]);
    const col = mixRGB(mixRGB(darkSkin, horn, 0.3), shade(base, tone), top);
    return mixRGB(col, shade(base, 0.45), seam * top * 0.9);
  };
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.17, 0], skin: 'shell', build: c => make(mb => body(mb, [st(0, -0.03, 0.31, 0.1, 0.07), st(0, 0.0, 0.2, 0.2, 0.16), st(0, 0.01, 0, 0.23, 0.18), st(0, 0.0, -0.2, 0.2, 0.155), st(0, -0.03, -0.31, 0.09, 0.065)], c, scute, { rings: 13, sides: c.lod ? 8 : 14, uvScale: 3 })) });
  const head = add({ anim: 'head', pos: [0, 0.14, 0.27], skin: 'hide', build: c => make(mb => {
    const sk: Shader = a => mixRGB(skin, darkSkin, 0.3 + 0.3 * Math.sin(a.p[2] * 90));
    body(mb, [st(0, 0, -0.03, 0.05, 0.05), st(0, 0.02, 0.05, 0.036, 0.036), st(0, 0.045, 0.11, 0.034, 0.034)], c, sk, { rings: 7, capStart: false });
    mb.ellipsoid(0, 0.05, 0.135, 0.034, 0.03, 0.04, sk({ s: 1, ang: 0, p: [0, 0, 0], out: [0, 1, 0] }), undefined, undefined, 7);
    mb.ellipsoid(0, 0.04, 0.17, 0.02, 0.008, 0.016, horn, undefined, undefined, 5);
    nostril(mb, 0.008, 0.052, 0.172, 0.0035);
  }) });
  add({ anim: 'eyes', pos: [0, 0.14, 0.27], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.03, 0.057, 0.14, 0.0075, R('#d6b84a')) });
  add({ anim: 'tail', pos: [0, 0.1, -0.3], skin: 'hide', build: c => make(mb => body(mb, [st(0, 0, 0.02, 0.018, 0.018), st(0, -0.01, -0.04, 0.012, 0.012), st(0, -0.015, -0.07, 0.003, 0.003)], c, flat(skin), { rings: 4, sides: 5 })) });
  const lg = coat(skin, { mottle: darkSkin, mottleAmt: 0.6, mottleScale: 40, seed: 7 });
  quadLegs(add, { fl: 0, hr: 0, fr: 0.5, hl: 0.5 }, {
    skin: 'scale',
    fore: { pos: [0, 0.13, 0.2], stance: 0.19, len: 0.13, knee: [0.02, -0.06, 0.02], up: c => legUpper(c, { len: 0.065, rx0: 0.045, ry0: 0.05, rx1: 0.036, ry1: 0.038, col: lg }), low: c => make(mb => { body(mb, [st(0, 0.004, 0, 0.036, 0.038), st(0, -0.03, 0.005, 0.034, 0.034), st(0, -0.062, 0.02, 0.036, 0.04)], c, lg, { rings: 4, sides: 7, up: [0, 0, 1] }); for (let i = 0; i < 4; i++) mb.ellipsoid((i - 1.5) * 0.017, -0.062, 0.045, 0.006, 0.004, 0.01, horn, undefined, undefined, 4); }) },
    hind: { pos: [0, 0.12, -0.2], stance: 0.18, len: 0.12, knee: [0.0, -0.055, -0.01], up: c => legUpper(c, { len: 0.055, rx0: 0.05, ry0: 0.055, rx1: 0.038, ry1: 0.04, col: lg }), low: c => make(mb => { body(mb, [st(0, 0.004, 0, 0.038, 0.04), st(0, -0.03, 0, 0.034, 0.034), st(0, -0.06, 0.01, 0.036, 0.04)], c, lg, { rings: 4, sides: 7, up: [0, 0, 1] }); for (let i = 0; i < 3; i++) mb.ellipsoid((i - 1) * 0.02, -0.062, 0.03, 0.006, 0.004, 0.01, horn, undefined, undefined, 4); }) },
  });
  return { parts, scale: 1, yawOffset: 0, amp: 0.35, family: 'tortoise', gait: 'walk', quad: 'walk', legLen: 0.13, halfLen: 0.26, halfWid: 0.2 };
}

function iguana(): Spec {
  const base = C('iguana'), dark = R('#3f6a2a'), light = R('#b7cf7a'), band = R('#2f4a22'), dew = R('#c9d48a');
  const scales = coat(base, { belly: light, bellyAmt: 0.7, mottle: dark, mottleAmt: 0.5, mottleScale: 16, seed: 111, mark: (a, c) => (a.p[2] < -0.18 && Math.sin(a.p[2] * 110) > 0.3 ? mixRGB(c, band, 0.5) : c) });
  const parts: PartSpec[] = [];
  const add: Add = p => parts.push(p) - 1;
  add({ anim: 'body', pos: [0, 0.1, 0], skin: 'scale', build: c => make(mb => {
    body(mb, [st(0, 0.005, 0.21, 0.03, 0.035), st(0, 0.01, 0.12, 0.058, 0.055), st(0, 0.005, -0.04, 0.065, 0.058), st(0, 0.0, -0.17, 0.05, 0.045), st(0, -0.005, -0.23, 0.036, 0.035)], c, scales, { rings: 10 });
    // Dorsal crest of spines.
    for (let i = 0; i < (c.lod ? 6 : 12); i++) { const z = 0.17 - i * 0.032; body(mb, [st(0, 0.05 - i * 0.0015, z, 0.003, 0.004), st(0, 0.075 - i * 0.0015, z - 0.005, 0.0012, 0.002)], c, flat(dark), { rings: 2, sides: 3 }); }
  }) });
  const head = add({ anim: 'head', pos: [0, 0.12, 0.24], skin: 'scale', build: c => make(mb => {
    body(mb, [st(0, 0, -0.03, 0.04, 0.038), st(0, 0.004, 0.03, 0.036, 0.034), st(0, -0.002, 0.08, 0.026, 0.024), st(0, -0.006, 0.12, 0.017, 0.016)], c, a => mixRGB(scales(a), light, smoothstep(0.7, 1, a.s) * 0.2), { rings: 8 });
    mb.ellipsoid(0, -0.036, 0.0, 0.006, 0.04, 0.045, dew, undefined, undefined, 6);
    mb.ellipsoid(0, -0.006, 0.145, 0.016, 0.012, 0.01, shade(base, 0.95), undefined, undefined, 5);
    mb.ellipsoid(0.0, 0.034, 0.04, 0.012, 0.01, 0.014, light, undefined, undefined, 5);
    nostril(mb, 0.007, 0.002, 0.125, 0.003, dark);
    for (let i = 0; i < 4; i++) mb.ellipsoid((i - 1.5) * 0.008, 0.036 + i * 0.0, 0.0 + 0.0, 0.003, 0.008, 0.003, dark, undefined, undefined, 3);
  }) });
  add({ anim: 'eyes', pos: [0, 0.12, 0.24], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(0.032, 0.014, 0.05, 0.0065, R('#d4a02a')) });
  // Tail: three chained segments so it can undulate.
  const t0 = add({ anim: 'tail', pos: [0, 0.098, -0.23], skin: 'scale', build: c => make(mb => body(mb, [st(0, 0, 0, 0.035, 0.034), st(0, -0.002, -0.1, 0.026, 0.026), st(0, -0.004, -0.2, 0.02, 0.02)], c, a => mixRGB(scales(a), band, 0.5 * (0.5 + 0.5 * Math.sin(a.s * 22))), { rings: 6, sides: 7 })) });
  const t1 = add({ anim: 'tip', pos: [0, 0.098, -0.23], skin: 'scale', tag: 'tail1', attach: { to: t0, offset: [0, -0.004, -0.2] }, build: c => make(mb => body(mb, [st(0, 0, 0, 0.02, 0.02), st(0, 0, -0.1, 0.014, 0.014), st(0, 0, -0.2, 0.01, 0.01)], c, a => mixRGB(scales(a), band, 0.55 * (0.5 + 0.5 * Math.sin(a.s * 22 + 1))), { rings: 6, sides: 6 })) });
  add({ anim: 'tip', pos: [0, 0.098, -0.23], skin: 'scale', tag: 'tail2', attach: { to: t1, offset: [0, 0, -0.2] }, build: c => make(mb => body(mb, [st(0, 0, 0, 0.01, 0.01), st(0, 0, -0.1, 0.006, 0.006), st(0, 0, -0.18, 0.001, 0.001)], c, a => mixRGB(scales(a), band, 0.6), { rings: 5, sides: 5 })) });
  // Sprawled legs: out to the elbow, then down to the foot.
  const TAU = Math.PI * 2;
  for (const [z, fore] of [[0.13, true], [-0.12, false]] as const) for (const s of [-1, 1]) {
    const ph = ((fore ? 0 : 0.5) + (s > 0 ? 0.5 : 0)) * TAU;
    const i = add({ anim: 'leg', pos: [s * 0.055, 0.075, z], skin: 'scale', phase: ph, side: s, len: 0.09, tag: 'lizard', build: c => make(mb => body(mb, [st(0, 0, 0, 0.022, 0.022), st(s * 0.03, -0.006, 0.005, 0.016, 0.016), st(s * 0.06, -0.02, 0.01, 0.013, 0.013)], c, scales, { rings: 5, sides: 6, up: [0, 0, 1] })) });
    add({ anim: 'shin', pos: [s * 0.055, 0.075, z], skin: 'scale', phase: ph, side: s, len: 0.09, tag: 'lizard', attach: { to: i, offset: [s * 0.06, -0.02, 0.01] }, build: c => make(mb => { body(mb, [st(0, 0, 0, 0.013, 0.013), st(s * 0.005, -0.03, 0.01, 0.011, 0.011), st(s * 0.006, -0.054, 0.02, 0.012, 0.012)], c, scales, { rings: 4, sides: 5, up: [0, 0, 1] }); toes(mb, -0.056, 0.03, 0.005, shade(base, 0.85), dark, 5, 0.7, 0); }) });
  }
  return { parts, scale: 1, yawOffset: 0, amp: 0.55, family: 'lizard', gait: 'sprawl', legLen: 0.075, halfLen: 0.2, halfWid: 0.08 };
}

// ───────── Stand-ins for the big game and the folk ─────────
// These species are drawn from their sculpted world models (WORLD_ANIMALS in animals.ts) in the browser; the plain shapes
// below are what tests, the server-side tools and a failed download see.

/** A plain four-legged stand-in (body, head, tail, four jointed legs), `h` tall at the back. */
function standInQuad(id: AnimalId, o: { h: number; len: number; wid: number; neck: number; head: number; horn?: string; trunk?: boolean }): () => Spec {
  return () => {
    const base = C(id), hide = coat(base, { belly: shade(base, 1.15), bellyAmt: 0.5, back: shade(base, 0.85), seed: 61 });
    const belly = o.h * 0.55, bh = o.h - belly, ry = bh / 2, rx = o.wid / 2, hl = o.len / 2, lr = o.wid * 0.12;
    const parts: PartSpec[] = [];
    const add: Add = p => parts.push(p) - 1;
    add({ anim: 'body', pos: [0, belly + ry, 0], skin: 'hide', build: c => make(mb => body(mb, [st(0, 0, hl, rx * 0.6, ry * 0.7), st(0, 0, hl * 0.5, rx, ry), st(0, 0, -hl * 0.5, rx, ry), st(0, 0, -hl, rx * 0.6, ry * 0.7)], c, hide, { rings: 10 })) });
    const hy = o.h + o.neck, hz = hl;
    const head = add({ anim: 'head', pos: [0, hy, hz], skin: 'hide', build: c => make(mb => {
      body(mb, [st(0, -o.neck - ry * 0.6, -o.head * 0.5, rx * 0.5, ry * 0.6), st(0, -o.head * 0.2, -o.head * 0.1, o.head * 0.3, o.head * 0.3)], c, hide, { rings: 5 });
      body(mb, [st(0, 0, -o.head * 0.2, o.head * 0.32, o.head * 0.32), st(0, -o.head * 0.08, o.head * 0.4, o.head * 0.26, o.head * 0.26), st(0, -o.head * 0.16, o.head * 0.9, o.head * 0.15, o.head * 0.15)], c, hide, { rings: 7 });
      if (o.horn) for (const s of [-1, 1]) body(mb, [st(s * o.head * 0.22, o.head * 0.25, 0, o.head * 0.07, o.head * 0.07), st(s * o.head * 0.4, o.head * 1.1, -o.head * 0.1, o.head * 0.02, o.head * 0.02)], c, flat(R(o.horn)), { rings: 4, sides: 5 });
      if (o.trunk) body(mb, [st(0, -o.head * 0.2, o.head * 0.85, o.head * 0.15, o.head * 0.15), st(0, -o.head * 0.9, o.head * 1.0, o.head * 0.11, o.head * 0.11), st(0, -o.head * 1.6, o.head * 0.9, o.head * 0.07, o.head * 0.07)], c, flat(shade(base, 0.85)), { rings: 6, sides: 6 });
    }) });
    add({ anim: 'eyes', pos: [0, hy, hz], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(o.head * 0.26, o.head * 0.08, o.head * 0.3, o.head * 0.045) });
    for (const s of [-1, 1]) add({ anim: 'ear', pos: [0, hy, hz], side: s, skin: 'hide', attach: { to: head, offset: [s * o.head * 0.26, o.head * 0.22, -o.head * 0.1] }, build: c => ear(c, s, o.head * (o.trunk ? 0.9 : 0.4), o.head * (o.trunk ? 0.7 : 0.22), o.trunk ? [0.5, -0.8, -0.3] : [0.5, 0.8, -0.2], flat(shade(base, 0.8))) });
    add({ anim: 'tail', pos: [0, o.h - bh * 0.2, -hl], skin: 'hide', build: c => make(mb => body(mb, [st(0, 0, 0, lr * 0.5, lr * 0.5), st(0, -bh * 0.5, -lr, lr * 0.3, lr * 0.3)], c, flat(shade(base, 0.8)), { rings: 4, sides: 5 })) });
    const up = belly * 0.5, low = belly * 0.425, hoofCol = shade(base, 0.35);
    const limb = { stance: o.wid * 0.32, len: belly, knee: [0, -up, 0] as V3, up: (c: BuildCtx) => legUpper(c, { len: up, rx0: lr * 1.3, ry0: lr * 1.4, rx1: lr * 0.9, ry1: lr * 0.9, col: hide }), low: (c: BuildCtx) => legLower(c, { len: low, r: lr * 0.8, col: hide, end: 'hoof', endCol: hoofCol, w: lr * 2.2 }) };
    quadLegs(add, { hl: 0, fl: 0.25, hr: 0.5, fr: 0.75 }, { skin: 'hide', fore: { ...limb, pos: [0, belly, hl * 0.72] }, hind: { ...limb, pos: [0, belly, -hl * 0.72] } });
    return { parts, scale: 1, yawOffset: 0, amp: 0.4, family: 'quad', gait: 'walk', quad: 'walk', legLen: belly, halfLen: hl, halfWid: rx };
  };
}

/** A plain upright stand-in (legs, body, arms, head) for the folk that are not human, as tall as `h`. */
function standInBiped(id: AnimalId, h: number, wide = 0.26): () => Spec {
  return () => {
    const base = C(id), hide = coat(base, { belly: shade(base, 1.1), bellyAmt: 0.4, back: shade(base, 0.85), seed: 67 });
    const w = h * wide, legH = h * 0.45, bodyH = h * 0.36, hr = h * 0.085, lr = w * 0.16;
    const parts: PartSpec[] = [];
    const add: Add = p => parts.push(p) - 1;
    add({ anim: 'body', pos: [0, 0, 0], skin: 'hide', build: c => make(mb => body(mb, [st(0, legH * 0.9, 0, w * 0.4, w * 0.28), st(0, legH + bodyH * 0.5, 0, w * 0.5, w * 0.3), st(0, legH + bodyH * 0.9, 0, w * 0.55, w * 0.3), st(0, legH + bodyH, 0, w * 0.2, w * 0.18)], c, hide, { rings: 8, up: [0, 0, 1] })) });
    const head = add({ anim: 'head', pos: [0, legH + bodyH, 0], skin: 'hide', build: c => make(mb => body(mb, [st(0, 0, 0, hr * 0.6, hr * 0.6), st(0, hr, 0, hr, hr), st(0, hr * 2, 0, hr * 0.6, hr * 0.6)], c, flat(shade(base, 1.1)), { rings: 6, up: [0, 0, 1] })) });
    add({ anim: 'eyes', pos: [0, legH + bodyH, 0], skin: 'eye', attach: { to: head, offset: [0, 0, 0] }, build: eyesPart(hr * 0.4, hr * 1.1, hr * 0.85, hr * 0.14) });
    for (const s of [-1, 1]) {
      const ph = (s < 0 ? 0 : 0.5) * Math.PI * 2, up = legH * 0.5, aLen = bodyH * 0.55;
      const i = add({ anim: 'leg', pos: [s * w * 0.25, legH, 0], skin: 'hide', phase: ph, side: s, len: legH, tag: 'hind', build: c => legUpper(c, { len: up, rx0: lr * 1.2, ry0: lr * 1.3, rx1: lr * 0.9, ry1: lr * 0.9, col: hide }) });
      add({ anim: 'shin', pos: [s * w * 0.25, legH, 0], skin: 'hide', phase: ph, side: s, len: legH, tag: 'hind', attach: { to: i, offset: [0, -up, 0] }, build: c => legLower(c, { len: legH - up, r: lr * 0.8, col: hide, end: 'paw', endCol: shade(base, 0.5), w: lr * 2.2 }) });
      const j = add({ anim: 'leg', pos: [s * w * 0.62, legH + bodyH * 0.9, 0], skin: 'hide', phase: ph + Math.PI, side: s, len: aLen * 2, tag: 'arm', build: c => legUpper(c, { len: aLen, rx0: lr * 0.9, ry0: lr * 0.9, rx1: lr * 0.7, ry1: lr * 0.7, col: hide }) });
      add({ anim: 'shin', pos: [s * w * 0.62, legH + bodyH * 0.9, 0], skin: 'hide', phase: ph + Math.PI, side: s, len: aLen * 2, tag: 'arm', attach: { to: j, offset: [0, -aLen, 0] }, build: c => legLower(c, { len: aLen, r: lr * 0.6, col: hide, end: 'none', endCol: base }) });
    }
    return { parts, scale: 1, yawOffset: 0, amp: 0.5, family: 'biped', gait: 'walk', legLen: legH, halfLen: w * 0.3, halfWid: w * 0.5 };
  };
}

const BUILDERS: Record<AnimalId, () => Spec> = {
  chicken, pig, dog, goat, boar, monkey, parrot, crab, tortoise, seagull, iguana, flamingo, hermit_crab: hermitCrab, pelican, fruit_bat: fruitBat,
  deer: standInQuad('deer', { h: 1.15, len: 1.3, wid: 0.36, neck: 0.4, head: 0.3, horn: '#d8c9a8' }),
  chital: standInQuad('chital', { h: 0.85, len: 1.05, wid: 0.3, neck: 0.3, head: 0.24 }),
  wolf: standInQuad('wolf', { h: 0.75, len: 1.15, wid: 0.32, neck: 0.1, head: 0.3 }),
  donkey: standInQuad('donkey', { h: 1.0, len: 1.2, wid: 0.36, neck: 0.25, head: 0.34 }),
  highland_cattle: standInQuad('highland_cattle', { h: 1.15, len: 1.7, wid: 0.62, neck: 0.05, head: 0.42, horn: '#e6dcc4' }),
  elephant: standInQuad('elephant', { h: 2.5, len: 3.2, wid: 1.4, neck: 0.1, head: 0.95, horn: '#efe6d2', trunk: true }),
  goblin: standInBiped('goblin', 1.4, 0.4), orc_brute: standInBiped('orc_brute', 2.7, 0.36), orc_warchief: standInBiped('orc_warchief', 2.8, 0.36), minotaur: standInBiped('minotaur', 2.9, 0.4),
  houndfolk: standInBiped('houndfolk', 2.2), huntress: standInBiped('huntress', 2.4), oathbreaker: standInBiped('oathbreaker', 3.0, 0.32), guardian: standInBiped('guardian', 3.6, 0.3),
};

const specCache = new Map<AnimalId, Spec>();
/** The spec (parts, joints, builders) of one species; built lazily and cached. */
export function speciesSpec(id: AnimalId): Spec {
  let s = specCache.get(id);
  if (!s) { s = BUILDERS[id](); specCache.set(id, s); }
  return s;
}
export const SPECIES_IDS = Object.keys(BUILDERS) as AnimalId[];
