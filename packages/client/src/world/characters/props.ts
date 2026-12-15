// Hand props for station poses. Each prop is one shared vertex-colored geometry (drawn with the shared character
// material). Local frame: origin at the hand grip, +Z = the tool's working direction, +Y = the tool's "up".
import * as THREE from 'three';
import type { Quality } from '../../state/store';
import { PALETTE } from '../palette';
import { MeshBuilder, col } from './builder';
import { surfaceColor } from './materials';
import { RUST_SURFACE, STEEL_SURFACE, appendBlade, makeBlade, type Blade } from './swords';

export type PropId = 'hammer' | 'bucket' | 'rod' | 'rammer' | 'ball' | 'ledger' | 'cutlass' | 'dagger' | 'harpoon' | 'tankard' | 'line' | 'rope' | 'pistol' | 'rapier' | 'cane' | 'staff' | 'rifle' | 'rustySword';
export const PROP_IDS: readonly PropId[] = ['hammer', 'bucket', 'rod', 'rammer', 'ball', 'ledger', 'cutlass', 'dagger', 'harpoon', 'tankard', 'line', 'rope', 'pistol', 'rapier', 'cane', 'staff', 'rifle', 'rustySword'];

/** Fishing rod length (grip → tip) and other prop dimensions the animator needs. */
export const ROD_TIP = 2.2;
export const RAMMER_HEAD = 1.15;

/**
 * How a hand holds each prop, in the prop's local frame. figure.ts turns the holding hand so its grip channel
 * (reference-hands.ts GRIP.axis) runs along `axis`. `sign` 1: the channel's +end (thumb / index side) must point along
 * +axis (blades and tools come out of the top of the fist); 0: either end (shafts, rope). `body`, when set: the
 * direction from the handle to the prop's bulk, which must lie beyond the curled fingers (the hand's palm normal N),
 * so the hand also rolls about the handle (mug beside the fingers, bucket below the bail, book past the edge).
 * Props without an entry (ball, line) aren't gripped.
 */
export interface PropGrip { readonly axis: THREE.Vector3; readonly sign: 0 | 1; readonly body?: THREE.Vector3 }
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1), NEG_Y = new THREE.Vector3(0, -1, 0);
export const PROP_GRIP: Readonly<Partial<Record<PropId, PropGrip>>> = {
  cutlass: { axis: AZ, sign: 1 }, rapier: { axis: AZ, sign: 1 }, dagger: { axis: AZ, sign: 1 }, hammer: { axis: AZ, sign: 1 }, rod: { axis: AZ, sign: 1 },
  rammer: { axis: AZ, sign: 0 }, harpoon: { axis: AZ, sign: 0 }, rope: { axis: AZ, sign: 0 },
  // Walking stick and staff: the fist closes round the shaft (crook / head is toward -Z, the ferrule toward +Z).
  cane: { axis: AZ, sign: 0 }, staff: { axis: AZ, sign: 0 },
  tankard: { axis: AY, sign: 0, body: AZ },
  // Heavy sidearm: the handle runs along Y, the slide and barrel are the bulk beyond the curled fingers (+Z).
  pistol: { axis: AY, sign: 0, body: AZ },
  rifle: { axis: AY, sign: 0, body: AZ }, rustySword: { axis: AZ, sign: 1 },
  bucket: { axis: AX, sign: 0, body: NEG_Y },
  ledger: { axis: AX, sign: 0, body: AZ },
};
/** Tankard: handle bar (grip) to mug centre. The handle is a real loop standing off the mug so fingers fit through. */
export const TANKARD_OFFSET = 0.13;
/** Ledger: grip on its near edge; the book extends this far beyond it (+Z). */
export const LEDGER_EDGE = 0.05;

const cache = new Map<string, THREE.BufferGeometry>();

/** 'captain': the sea captain's own weapons (broad curved cutlass, flintlock pistol); everything else is shared. */
export type PropStyle = 'default' | 'captain';
const CAPTAIN_PROPS: ReadonlySet<PropId> = new Set<PropId>(['cutlass', 'pistol']);

export function propGeometry(id: PropId, quality: Quality, style: PropStyle = 'default'): THREE.BufferGeometry {
  const lo = quality === 'low';
  const st: PropStyle = style === 'captain' && CAPTAIN_PROPS.has(id) ? 'captain' : 'default';
  const key = `${id}|${lo ? 'lo' : 'hi'}|${st}`;
  let g = cache.get(key);
  if (g) return g;
  const m = new MeshBuilder();
  let blade: Blade | null = null;
  const segs = lo ? 5 : 10;
  const wood = col(PALETTE.woodLight), woodDark = col(PALETTE.woodDark), metal = col('#4a4d54'), steel = col('#c9cdd4');
  // Brass fittings, as on the reference sheets' blades, tankards and tools.
  const brass = col('#c39a3e'), leather = col('#4a2f1e'), rope = col('#c2a26a');
  for (const c of [metal, steel, brass]) surfaceColor(c, 'metal');
  for (const c of [wood, woodDark]) surfaceColor(c, 'wood');
  surfaceColor(leather, 'leather');
  switch (id) {
    case 'hammer':
      m.paint(wood).between(0, 0, -0.05, 0, 0, 0.33, 0.035, 0.035);
      if (!lo) m.paint(leather).between(0, 0, -0.05, 0, 0, 0.08, 0.042, 0.042);
      m.paint(metal).box(0.075, 0.17, 0.075, 0, 0.03, 0.34);
      if (!lo) m.paint(brass).box(0.082, 0.025, 0.082, 0, -0.035, 0.34);
      break;
    case 'bucket':
      m.paint(wood).cyl(0.165, 0.13, 0.25, lo ? 6 : 8, 0, -0.21, 0, { flatFront: false });
      if (!lo) for (const y of [-0.12, -0.29]) m.paint(woodDark).cyl(0.17 - (y + 0.12) * -0.2, 0.17 - (y + 0.12) * -0.2, 0.025, 8, 0, y, 0, { open: true, flatFront: false });
      m.paint(col('#3c8fa0')).cyl(0.15, 0.15, 0.012, lo ? 6 : 8, 0, -0.1, 0, { flatFront: false });
      m.paint(metal).between(-0.16, -0.09, 0, -0.02, 0.0, 0, 0.018, 0.018);
      m.paint(metal).between(0.16, -0.09, 0, 0.02, 0.0, 0, 0.018, 0.018);
      m.paint(metal).box(0.06, 0.02, 0.02, 0, 0.0, 0);
      break;
    case 'rod':
      m.paint(col('#b8925a')).between(0, 0, -0.28, 0, 0, 0.25, 0.04, 0.04);
      m.paint(col('#6b4a2a')).between(0, 0, 0.25, 0, 0, 1.2, 0.028, 0.028);
      m.paint(col('#6b4a2a')).between(0, 0, 1.2, 0, 0, ROD_TIP, 0.015, 0.015);
      m.paint(metal).cyl(0.045, 0.045, 0.035, 6, 0, -0.055, 0.1, { rz: Math.PI / 2, flatFront: false });
      if (!lo) m.paint(metal).box(0.012, 0.012, 0.012, 0, 0.01, ROD_TIP);
      break;
    case 'rammer':
      m.paint(wood).between(0, 0, -0.55, 0, 0, RAMMER_HEAD - 0.06, 0.04, 0.04);
      m.paint(col('#cdb88f')).cyl(0.075, 0.075, 0.18, lo ? 6 : 8, 0, 0, RAMMER_HEAD, { rx: Math.PI / 2, flatFront: false });
      break;
    case 'ball':
      m.paint(col('#26272c')).ball(0.11, lo ? 0 : 1, 0, 0, 0);
      break;
    case 'ledger': {
      // Held by its near (bottom) edge: the book starts LEDGER_EDGE past the grip and extends 0.22 along +Z.
      const z = LEDGER_EDGE + 0.11;
      m.paint(col('#5a2f1e')).box(0.3, 0.025, 0.22, 0, -0.012, z);
      m.paint(col('#f3ead2')).box(0.135, 0.02, 0.2, -0.07, 0.008, z, 0, 0, -0.12);
      m.paint(col('#f3ead2')).box(0.135, 0.02, 0.2, 0.07, 0.008, z, 0, 0, 0.12);
      if (!lo) m.paint(col(PALETTE.gold)).box(0.012, 0.03, 0.22, 0, 0.0, z);
      break;
    }
    case 'cutlass':
      if (st === 'captain') { blade = captainCutlass(m, lo, segs); break; }
      // Horn-leather grip with cord ridges, brass pommel, crossguard with ball quillons and a knuckle bow; broad lightly curved blade ~0.92 m.
      m.paint(leather).between(0, 0, -0.085, 0, 0, 0.065, 0.034, 0.036);
      if (!lo) for (let i = 0; i < 6; i++) m.paint(woodDark).between(0, 0, -0.075 + i * 0.022, 0, 0, -0.067 + i * 0.022, 0.039, 0.041);
      m.paint(brass).between(0, 0, -0.105, 0, 0, -0.082, 0.042, 0.044);
      if (!lo) m.paint(brass).ball(0.02, 0, 0, 0, -0.112, 1, 1, 0.8);
      m.paint(brass).box(0.15, 0.02, 0.018, 0, 0, 0.076);
      if (!lo) { m.paint(brass).ball(0.014, 0, 0.078, 0, 0.076); m.paint(brass).ball(0.014, 0, -0.078, 0, 0.076); }
      m.paint(brass).between(0, 0.012, -0.098, 0, 0.056, -0.05, 0.013, 0.013);
      m.paint(brass).between(0, 0.056, -0.05, 0, 0.058, 0.02, 0.013, 0.013);
      m.paint(brass).between(0, 0.058, 0.02, 0, 0.012, 0.072, 0.013, 0.013);
      blade = makeBlade({ z0: 0.085, len: 0.8, width: 0.072, thick: 0.012, taper: 0.3, point: 0.06, curve: 0.07, fuller: !lo, color: steel, surface: STEEL_SURFACE }, segs);
      break;
    case 'rustySword':
      blade = rustySword(m, lo, segs); break;
    case 'rifle':
      oldRifle(m, lo); break;
    case 'dagger':
      m.paint(leather).between(0, 0, -0.065, 0, 0, 0.05, 0.03, 0.03);
      if (!lo) for (let i = 0; i < 4; i++) m.paint(woodDark).between(0, 0, -0.056 + i * 0.026, 0, 0, -0.05 + i * 0.026, 0.034, 0.034);
      m.paint(brass).ball(0.019, 0, 0, 0, -0.075, 1, 1, 0.9);
      m.paint(brass).box(0.1, 0.022, 0.02, 0, 0, 0.06);
      blade = makeBlade({ z0: 0.07, len: 0.34, width: 0.05, thick: 0.01, taper: 0.55, point: 0.07, curve: 0, fuller: !lo, color: steel, surface: STEEL_SURFACE }, lo ? 3 : 6);
      break;
    case 'pistol':
      if (st === 'captain') { flintlock(m, lo); break; }
      // Desert Eagle silhouette: raked grip, heavy slide, brass band, short barrel. Origin at the grip, barrel toward +Z.
      m.paint(leather).box(0.045, 0.14, 0.055, 0, -0.005, -0.005, -0.12, 0, 0);
      m.paint(metal).box(0.05, 0.05, 0.2, 0, 0.085, 0.07);
      m.paint(steel).box(0.056, 0.05, 0.27, 0, 0.125, 0.12);
      m.paint(metal).between(0, 0.125, 0.25, 0, 0.125, 0.36, 0.02, 0.02);
      m.paint(metal).box(0.022, 0.014, 0.075, 0, 0.045, 0.085);
      if (!lo) {
        m.paint(brass).box(0.06, 0.02, 0.07, 0, 0.125, 0.04);
        m.paint(metal).box(0.014, 0.02, 0.016, 0, 0.16, 0.26);
        m.paint(metal).box(0.03, 0.03, 0.03, 0, 0.14, -0.02);
      }
      break;
    case 'rapier':
      rapier(m, lo);
      break;
    case 'cane':
      cane(m, lo);
      break;
    case 'staff':
      staff(m, lo);
      break;
    case 'harpoon':
      m.paint(col('#6b4a2a')).between(0, 0, -0.95, 0, 0, 1.25, 0.04, 0.04);
      if (!lo) m.paint(rope).between(0, 0, 0.95, 0, 0, 1.15, 0.055, 0.055);
      m.paint(steel).between(0, 0, 1.25, 0, 0, 1.55, 0.015, 0.05);
      m.paint(steel).between(0, 0.0, 1.3, 0, 0.09, 1.2, 0.012, 0.02);
      m.paint(steel).between(0, 0.0, 1.3, 0, -0.09, 1.2, 0.012, 0.02);
      break;
    case 'tankard': {
      // Mug TANKARD_OFFSET beyond the grip; the handle is a D loop (grip bar + two arms) the fingers pass through.
      const z = TANKARD_OFFSET;
      m.paint(col('#8a6a3a')).cyl(0.075, 0.08, 0.17, lo ? 6 : 8, 0, 0.02, z, { flatFront: false });
      if (!lo) for (const y of [-0.04, 0.08]) m.paint(brass).cyl(0.083, 0.083, 0.02, 8, 0, y, z, { open: true, flatFront: false });
      m.paint(col('#f2ead8')).cyl(0.07, 0.07, 0.02, lo ? 6 : 8, 0, 0.11, z, { flatFront: false });
      m.paint(brass).box(0.022, 0.15, 0.022, 0, 0.015, -0.005);
      for (const y of [-0.055, 0.085]) m.paint(brass).box(0.022, 0.022, z - 0.07, 0, y, (z - 0.07) / 2 - 0.005);
      break;
    }
    case 'line':
      m.paint(col('#efe9d8')).box(0.012, 1, 0.012, 0, -0.5, 0);
      break;
    case 'rope':
      // Hauling line through the grip (+Z = up toward the yard): long enough that sliding it along its axis
      // (the pose hands it from hand to hand) never shows an end.
      m.paint(rope).between(0, 0, -1.6, 0, 0, 2.6, 0.032, 0.032);
      break;
  }
  g = m.build(false);
  if (blade) g = appendBlade(g, blade);
  // Where the shot leaves (prop-local metres), read by the muzzle flash (muzzle-fx.ts); +Z is the barrel direction.
  if (id === 'rifle') g.userData.muzzle = [0, 0.115, 1.03];
  else if (id === 'pistol') g.userData.muzzle = st === 'captain' ? [0, 0.108, 0.33] : [0, 0.125, 0.375];
  cache.set(key, g);
  return g;
}


// ───────── the sea captain's weapons (grip at the origin, blade / barrel along +Z, spine / lock side +Y) ─────────

/** Broad curved cutlass: a worn horn grip wrapped in cord, brass shell guard and knuckle bow, a blade that curves up toward
 *  the tip with a fuller and a polished false edge on the spine's last third. Overall ~0.9 m. */
function captainCutlass(m: MeshBuilder, lo: boolean, segs: number): Blade {
  const steel = col('#aeb4ba'), brass = col('#a9863c'), horn = col('#3a2c22'), cord = col('#6b5a44');
  for (const c of [steel, brass]) surfaceColor(c, 'metal');
  surfaceColor(horn, 'leather'); surfaceColor(cord, 'leather');
  // Grip with cord wrapping, pommel cap.
  m.paint(horn).between(0, 0, -0.085, 0, 0, 0.065, 0.034, 0.036);
  if (!lo) for (let i = 0; i < 6; i++) m.paint(cord).between(0, 0, -0.075 + i * 0.022, 0, 0, -0.066 + i * 0.022, 0.039, 0.041);
  m.paint(brass).between(0, 0, -0.108, 0, 0, -0.082, 0.042, 0.044);
  if (!lo) m.paint(brass).ball(0.021, 0, 0, 0, -0.112, 1, 1, 0.8);
  // Shell guard (disc across the blade root), quillon and knuckle bow on the spine side.
  m.paint(brass).cyl(0.052, 0.046, 0.012, lo ? 6 : 10, 0, 0, 0.074, { rx: Math.PI / 2, flatFront: false, sx: 1, sz: 0.85 });
  m.paint(brass).box(0.15, 0.016, 0.016, 0, 0, 0.08);
  if (!lo) { m.paint(brass).between(0, 0.012, -0.098, 0, 0.062, -0.05, 0.014, 0.014); m.paint(brass).between(0, 0.062, -0.05, 0, 0.064, 0.02, 0.014, 0.014); m.paint(brass).between(0, 0.064, 0.02, 0, 0.012, 0.074, 0.014, 0.014); }
  // Blade (~1.3x the old one): curves up (+Y) toward the tip; bevelled edge on the convex underside, a fuller, a clipped point.
  return makeBlade({ z0: 0.085, len: 0.92, width: 0.082, thick: 0.013, taper: 0.28, point: 0.07, curve: 0.11, fuller: !lo, color: steel, surface: STEEL_SURFACE }, segs);
}

/** Old Rusty Sword: a straight, pitted, orange-brown blade with a notch and an eroded tip, a bent-wire guard and a worn cord grip. ~1.0 m. */
function rustySword(m: MeshBuilder, lo: boolean, segs: number): Blade {
  const rust = col('#8a4a24'), rustDark = col('#5e3219'), rustLight = col('#a8643a'), wire = col('#4a3a2e'), grip = col('#3a2a1c'), cord = col('#6a5a40');
  for (const c of [rust, rustDark, rustLight, wire]) surfaceColor(c, 'metal');
  surfaceColor(grip, 'leather'); surfaceColor(cord, 'leather');
  m.paint(grip).between(0, 0, -0.085, 0, 0, 0.06, 0.032, 0.032);
  if (!lo) for (let i = 0; i < 4; i++) m.paint(cord).between(0, 0, -0.07 + i * 0.03, 0, 0, -0.058 + i * 0.03, 0.036, 0.036);
  m.paint(wire).ball(0.024, 0, 0, 0, -0.095);
  // Bent-wire guard: one arm drooping, one sticking up.
  m.paint(wire).between(-0.07, -0.025, 0.07, 0, 0, 0.074, 0.012, 0.012);
  m.paint(wire).between(0, 0, 0.074, 0.075, 0.02, 0.07, 0.012, 0.012);
  // Blade (~1.3x the old one): straight, tapering, dull rust with darker pitting, a nick in the edge and an eroded tip.
  return makeBlade({
    z0: 0.08, len: 0.86, width: 0.062, thick: 0.012, taper: 0.32, point: 0.03, curve: 0, fuller: !lo, color: rust, surface: RUST_SURFACE,
    widthMod: (t) => (t > 0.48 && t < 0.54 ? 0.82 : 1) * (t > 0.93 ? 0.85 : 1),
    tint: (t, r) => (((Math.floor(t * 23) * 7 + r * 3) % 5 === 0) ? 0.62 : ((Math.floor(t * 11) + r) % 4 === 0 ? 1.18 : 1)),
  }, segs);
}

/** Old Rifle: a long flintlock musket. Grip at the origin (hand round the wrist of the stock, along Y), barrel along +Z (~1.1 m),
 *  butt behind the hand along -Z. Walnut stock, dark barrel, brass bands and trigger guard, flint hammer and pan. */
function oldRifle(m: MeshBuilder, lo: boolean): void {
  const wood = col('#4a2c1a'), woodLight = col('#6a4328'), iron = col('#3c3f43'), steel = col('#9aa0a6'), brass = col('#a9863c');
  for (const c of [iron, steel, brass]) surfaceColor(c, 'metal');
  for (const c of [wood, woodLight]) surfaceColor(c, 'wood');
  m.paint(wood).between(0, -0.05, -0.34, 0, 0.0, -0.1, 0.03, 0.09);
  m.paint(wood).between(0, 0.0, -0.1, 0, 0.07, 0.02, 0.034, 0.05);
  m.paint(brass).box(0.04, 0.1, 0.014, 0, -0.05, -0.345);
  m.paint(woodLight).between(0, 0.075, 0.02, 0, 0.082, 0.7, 0.034, 0.03);
  m.paint(iron).cyl(0.017, 0.015, 1.0, lo ? 6 : 8, 0, 0.115, 0.5, { rx: Math.PI / 2, flatFront: false });
  m.paint(brass).cyl(0.019, 0.019, 0.016, lo ? 6 : 8, 0, 0.115, 1.0, { rx: Math.PI / 2, flatFront: false });
  m.paint(steel).box(0.008, 0.04, 0.13, 0.024, 0.095, -0.01);
  m.paint(iron).between(0.03, 0.115, -0.04, 0.03, 0.16, -0.055, 0.01, 0.012);
  m.paint(iron).between(0.03, 0.16, -0.055, 0.03, 0.168, -0.01, 0.008, 0.014);
  if (!lo) {
    m.paint(iron).box(0.01, 0.05, 0.012, 0.03, 0.145, 0.03, -0.3, 0, 0);
    m.paint(brass).box(0.016, 0.01, 0.03, 0.026, 0.12, 0.025);
    for (const z of [0.3, 0.55, 0.8]) m.paint(brass).box(0.04, 0.05, 0.012, 0, 0.098, z);          // barrel bands
    m.paint(iron).cyl(0.006, 0.006, 0.7, 6, 0, 0.06, 0.4, { rx: Math.PI / 2, flatFront: false });  // ramrod
    m.paint(brass).between(0, 0.025, -0.07, 0, -0.01, -0.02, 0.008, 0.01);                          // trigger guard
    m.paint(brass).between(0, -0.01, -0.02, 0, -0.01, 0.03, 0.008, 0.01);
    m.paint(brass).between(0, -0.01, 0.03, 0, 0.03, 0.02, 0.008, 0.01);
    m.paint(iron).between(0, 0.03, -0.045, 0, 0.0, -0.04, 0.006, 0.008);
  }
}

/** Straight rapier: wire-bound grip, ring-and-quillon swept hilt, long thin diamond blade (~1.05 m). */
function rapier(m: MeshBuilder, lo: boolean): void {
  const steel = col('#c0c6cc'), brass = col('#a9863c'), wire = col('#8a7a52'), leather = col('#2f241d');
  for (const c of [steel, brass, wire]) surfaceColor(c, 'metal');
  surfaceColor(leather, 'leather');
  m.paint(leather).between(0, 0, -0.075, 0, 0, 0.06, 0.026, 0.026);
  if (!lo) for (let i = 0; i < 6; i++) m.paint(wire).between(0, 0, -0.07 + i * 0.021, 0, 0, -0.064 + i * 0.021, 0.03, 0.03);
  m.paint(brass).ball(0.02, lo ? 0 : 1, 0, 0, -0.095);
  // Quillons and side rings, a ring guard in front of the fingers.
  m.paint(brass).between(-0.095, 0, 0.074, 0.095, 0, 0.074, 0.011, 0.011);
  m.paint(brass).cyl(0.026, 0.026, 0.008, lo ? 6 : 10, -0.05, 0.0, 0.06, { rx: 0, flatFront: false });
  m.paint(brass).cyl(0.026, 0.026, 0.008, lo ? 6 : 10, 0.05, 0.0, 0.06, { rx: 0, flatFront: false });
  m.paint(brass).between(0, 0.055, -0.07, 0, 0.055, 0.074, 0.011, 0.011);
  m.paint(brass).between(0, 0.055, 0.074, 0, 0, 0.082, 0.011, 0.011);
  m.paint(steel).between(0, 0, 0.082, 0, 0, 0.12, 0.02, 0.03);      // ricasso
  m.paint(steel).between(0, 0, 0.12, 0, 0, 1.0, 0.012, 0.026);
  m.paint(steel).between(0, 0, 1.0, 0, 0, 1.12, 0.007, 0.012);
}

/** Flintlock pistol: curved walnut grip with a brass butt cap, octagonal barrel, lock plate with cock, frizzen and pan, a
 *  trigger guard and a ramrod pipe. Grip along Y (origin at the grip), barrel along +Z. */
function flintlock(m: MeshBuilder, lo: boolean): void {
  const wood = col('#4a2c1a'), woodLight = col('#6a4328'), iron = col('#3c3f43'), steel = col('#9aa0a6'), brass = col('#a9863c');
  for (const c of [iron, steel, brass]) surfaceColor(c, 'metal');
  for (const c of [wood, woodLight]) surfaceColor(c, 'wood');
  // Raked grip with a swelling butt, brass cap and a small side plate.
  m.paint(wood).between(0, -0.07, -0.05, 0, 0.065, -0.005, 0.034, 0.05);
  m.paint(wood).box(0.036, 0.05, 0.06, 0, -0.075, -0.052, -0.35, 0, 0);
  m.paint(brass).box(0.04, 0.012, 0.062, 0, -0.103, -0.062, -0.35, 0, 0);
  // Fore-end and barrel.
  m.paint(woodLight).between(0, 0.082, -0.005, 0, 0.086, 0.2, 0.038, 0.034);
  m.paint(iron).cyl(0.017, 0.014, 0.29, lo ? 6 : 8, 0, 0.108, 0.17, { rx: Math.PI / 2, flatFront: false });
  m.paint(brass).cyl(0.019, 0.019, 0.012, lo ? 6 : 8, 0, 0.108, 0.3, { rx: Math.PI / 2, flatFront: false });
  m.paint(iron).cyl(0.019, 0.019, 0.03, lo ? 6 : 8, 0, 0.108, 0.04, { rx: Math.PI / 2, flatFront: false });
  // Lock plate on the right side with cock (hammer), frizzen and pan.
  m.paint(steel).box(0.008, 0.038, 0.11, 0.024, 0.098, 0.018);
  if (!lo) {
    m.paint(iron).between(0.03, 0.115, 0.0, 0.03, 0.15, -0.012, 0.01, 0.012);
    m.paint(iron).between(0.03, 0.15, -0.012, 0.03, 0.158, 0.03, 0.008, 0.014);
    m.paint(iron).box(0.01, 0.05, 0.012, 0.03, 0.14, 0.06, -0.3, 0, 0);
    m.paint(brass).box(0.016, 0.01, 0.03, 0.026, 0.118, 0.052);
    m.paint(iron).cyl(0.007, 0.007, 0.2, 6, 0, 0.073, 0.12, { rx: Math.PI / 2, flatFront: false });         // ramrod pipe
    // Trigger guard (brass bow) and trigger.
    m.paint(brass).between(0, 0.052, 0.012, 0, 0.026, 0.05, 0.008, 0.01);
    m.paint(brass).between(0, 0.026, 0.05, 0, 0.026, 0.1, 0.008, 0.01);
    m.paint(brass).between(0, 0.026, 0.1, 0, 0.06, 0.088, 0.008, 0.01);
    m.paint(iron).between(0, 0.05, 0.035, 0, 0.034, 0.03, 0.006, 0.008);
  }
}

/**
 * Walking stick: a straight wooden shaft with a J-shaped crook handle, a brass collar under the crook and an iron ferrule.
 * Grip at the origin; the shaft runs toward +Z (the ground when held planted), the crook is at the -Z end and hooks toward +Y
 * (forward when the figure holds it). Overall ~1.0 m: crook top at z = -0.17, ferrule tip at z = CANE_TIP.
 */
export const CANE_TIP = 0.84;
function cane(m: MeshBuilder, lo: boolean): void {
  const wood = col('#7a5530'), woodDark = col('#5a3c22'), brass = col('#b08a3a'), iron = col('#3c3f43');
  surfaceColor(wood, 'wood'); surfaceColor(woodDark, 'wood'); surfaceColor(brass, 'metal'); surfaceColor(iron, 'metal');
  const top = -0.115, R = 0.05, n = lo ? 4 : 7;
  // Shaft, slightly thicker toward the grip.
  m.paint(wood).between(0, 0, top, 0, 0, 0.5, 0.027, 0.027);
  m.paint(wood).between(0, 0, 0.5, 0, 0, CANE_TIP - 0.03, 0.022, 0.022);
  if (!lo) m.paint(woodDark).between(0, 0, 0.18, 0, 0, 0.3, 0.0295, 0.0295);          // a darker, hand-worn band
  // Crook: a half circle in the Y-Z plane, rising from the shaft top and hooking back down toward +Z.
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI, a1 = ((i + 1) / n) * Math.PI;
    const p = (a: number): [number, number] => [R * (1 - Math.cos(a)), top - R * Math.sin(a)];
    const [y0, z0] = p(a0), [y1, z1] = p(a1);
    m.paint(wood).between(0, y0, z0, 0, y1, z1, 0.027 - 0.003 * (i / n), 0.027 - 0.003 * (i / n));
  }
  m.paint(woodDark).ball(0.016, lo ? 0 : 1, 0, 2 * R - 0.004, top + 0.004);                 // knob at the hooked end
  m.paint(brass).between(0, 0, top + 0.012, 0, 0, top + 0.03, 0.036, 0.036);                // collar under the crook
  m.paint(iron).between(0, 0, CANE_TIP - 0.05, 0, 0, CANE_TIP, 0.03, 0.03);                 // ferrule
}

/** Castaway's staff: a tall rough driftwood pole with a forked, lashed top and a worn foot (grip at the origin). */
export const STAFF_TIP = 0.95;
function staff(m: MeshBuilder, lo: boolean): void {
  const wood = col('#8a7050'), woodDark = col('#5e4a32'), cord = col('#c2a26a');
  surfaceColor(wood, 'wood'); surfaceColor(woodDark, 'wood'); surfaceColor(cord, 'leather');
  m.paint(wood).between(0, 0, -0.62, 0, 0.004, 0.45, 0.04, 0.04);
  m.paint(wood).between(0, 0.004, 0.45, 0, 0, STAFF_TIP, 0.034, 0.034);
  // Fork at the top: two short branches.
  m.paint(woodDark).between(0, 0, -0.6, 0.045, 0.035, -0.72, 0.026, 0.026);
  m.paint(woodDark).between(0, 0, -0.6, -0.035, -0.02, -0.74, 0.024, 0.024);
  if (!lo) {
    m.paint(cord).between(0, 0, -0.56, 0, 0, -0.5, 0.05, 0.05);                              // lashing
    m.paint(cord).between(0, 0, -0.5, 0, 0, -0.46, 0.048, 0.048);
    m.paint(woodDark).ball(0.026, 0, 0.012, 0.01, 0.2);                                       // a knot
  }
}

/** The muzzle recorded on a gun prop geometry (prop-local metres), or null for props that do not shoot. */
export const muzzleAnchor = (g: THREE.BufferGeometry): [number, number, number] | null => (g.userData.muzzle as [number, number, number] | undefined) ?? null;
