import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { COAT_FROCK, coatButtonSpots, coatShape, necklaceCurve, tricornBrim, coatFold } from './garments';
import { BONE_COUNT, B, BUILD_DIMS, BUILD_COUNT } from './rig';
import { REFERENCE_CAST, referenceDims } from './reference-cast';
import { sculptReferenceBody } from './reference-body';
import { AxeCaptain } from './axe-captain';
import { createCharacter, type Character, type Pose } from './index';
import { SwimmerFigure } from '../swimmers';

const d = BUILD_DIMS[7];

describe('garment helpers are pure', () => {
  it('nine buttons per coat edge, descending and mirrored', () => {
    const a = coatButtonSpots(d, COAT_FROCK, 1), b = coatButtonSpots(d, COAT_FROCK, -1);
    expect(a).toHaveLength(9);
    for (let i = 1; i < a.length; i++) expect(a[i].y).toBeLessThan(a[i - 1].y);
    a.forEach((p, i) => { expect(p.x).toBeCloseTo(-b[i].x, 9); expect(p.y).toBe(b[i].y); });
    expect(JSON.stringify(coatButtonSpots(d, COAT_FROCK, 1))).toBe(JSON.stringify(a));
    expect(coatShape(d, COAT_FROCK, 1.2).rx).toBeGreaterThan(0);
    expect(coatFold(COAT_FROCK, 1, 1)).toBe(coatFold(COAT_FROCK, 1, 1));
  });
  it('the tricorn brim has three raised corners and is deterministic', () => {
    const o = { crown: .1, reach: .22, fold: .12, lift: .05, droop: .01 };
    const r: number[] = []; for (let i = 0; i < 360; i++) r.push(tricornBrim(i / 360 * Math.PI * 2, o).radius);
    let peaks = 0; for (let i = 0; i < 360; i++) if (r[i] > r[(i + 359) % 360] && r[i] >= r[(i + 1) % 360] && r[i] > .2) peaks++;
    expect(peaks).toBe(3);
    expect(tricornBrim(.7, o)).toEqual(tricornBrim(.7, o));
  });
  it('necklace curves stay near the chest and below the neck', () => {
    for (const low of [1.3, 1.4, 1.5]) {
      const pts = necklaceCurve(d, { low, neck: .06, off: .02 }, 20);
      expect(pts).toHaveLength(20);
      for (const p of pts) { expect(p.every(Number.isFinite)).toBe(true); expect(p[1]).toBeGreaterThanOrEqual(low - 1e-6); expect(p[1]).toBeLessThan(1.7); expect(Math.abs(p[0])).toBeLessThan(.3); }
    }
  });
});

describe('the sea captain model', () => {
  it('is a male, broad-shouldered build 7 appended after the old builds', () => {
    const c = REFERENCE_CAST.find(x => x.id === 'player-captain')!;
    expect(c.female).toBe(false); expect(c.build).toBe(7); expect(BUILD_COUNT).toBe(8);
    expect(referenceDims('player-captain').sh).toBeGreaterThan(BUILD_DIMS[0].sh);
  });
  it.each(['low', 'medium', 'high'] as const)('builds finite, skinned geometry at %s quality', (q) => {
    const s = sculptReferenceBody('player-captain', q);
    for (const g of s.parts) {
      const p = g.getAttribute('position'), si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
      expect(p.count).toBeGreaterThan(0);
      for (let i = 0; i < p.array.length; i++) if (!Number.isFinite(p.array[i])) throw new Error('non-finite position');
      for (let i = 0; i < si.count; i++) { expect(si.getComponent(i, 0)).toBeLessThan(BONE_COUNT); expect(sw.getX(i) + sw.getY(i) + sw.getZ(i) + sw.getW(i)).toBeCloseTo(1, 3); }
      g.dispose();
    }
  });
  it('uses the new secondary bones', () => {
    const s = sculptReferenceBody('player-captain', 'medium'), used = new Set<number>();
    for (const g of s.parts) { const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight'); for (let i = 0; i < si.count; i++) for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) > 0) used.add(si.getComponent(i, k)); g.dispose(); }
    // The scanned tricorn (captain-scan.ts) has no feather and the recording's outfit no necklaces: those two secondary bones stay unused.
    for (const b of [B.skL, B.skR, B.tailL, B.tailR, B.pouch]) expect(used.has(b), `bone ${b}`).toBe(true);
    for (const b of [B.feather, B.beads]) expect(used.has(b), `bone ${b}`).toBe(false);
  });
});

const visibleProps = (c: Character) => c.root.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh && !(o as THREE.SkinnedMesh).isSkinnedMesh && o.visible);
const run = (c: Character, pose: Pose, sec = 1) => { c.setPose(pose); let t = 0; for (let i = 0; i < sec * 60; i++) { t += 1 / 60; c.update(1 / 60, t); } };

describe('the own swimmer', () => {
  it('wears the captain, remote swimmers keep their faction model', () => {
    const own = new SwimmerFigure('tide_reavers', 5, 'low', true), other = new SwimmerFigure('tide_reavers', 5, 'low', false);
    expect(own.character()).toBeInstanceOf(AxeCaptain);   // the player is the Axe Captain; the code-built captain stands in under him
    expect(other.character()).not.toBeInstanceOf(AxeCaptain);
    expect(other.character().root.name).not.toContain('player-captain');
    own.character().dispose?.(); other.character().dispose?.();
  });
  it('shows no weapon standing unarmed, with the secondary motion running', () => {
    // the code-built player captain (what stands in under the Axe Captain until his model loads)
    const c = createCharacter({ look: 5, role: 'crew', owner: 'tide_reavers', quality: 'low', unarmedIdle: true, mocap: true, referenceId: 'player-captain', own: true }, true);
    for (const p of ['idle', 'walk', 'run', 'idle'] as Pose[]) { run(c, p); expect(visibleProps(c), p).toHaveLength(0); }
    c.setCarry('cutlass'); run(c, 'idle'); expect(visibleProps(c)).toHaveLength(1); expect(c.isDrawn()).toBe(false);
    c.setDrawn(true); run(c, 'idle', 1); expect(c.isDrawn()).toBe(true);
    c.dispose?.();
  });
  it('dispose frees the geometry and is idempotent', () => {
    const c = createCharacter({ look: 3, role: 'crew', owner: 'tide_reavers', quality: 'low', referenceId: 'player-captain', unarmedIdle: true });
    run(c, 'walk'); c.dispose?.(); expect(() => c.dispose?.()).not.toThrow();
  });
});
