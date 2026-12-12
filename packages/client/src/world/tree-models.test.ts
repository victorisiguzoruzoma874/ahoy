import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { TreeKind } from '@ahoy/shared';
import { FRUIT_CHANCE, TREE_VARIANTS, buildTreeModel, isRealistic, realisticTreeModels } from './tree-models';
import { LOD_RADII, buildForest, forestPlan } from './forest';
import { ISLANDS } from '@ahoy/shared';

const KINDS: TreeKind[] = ['palm', 'broadleaf', 'pine', 'bush'];
const TIERS = ['full', 'mid', 'low'] as const;

function allFinite(g: THREE.BufferGeometry): boolean {
  for (const name of ['position', 'normal', 'color']) if (!Array.from(g.getAttribute(name).array).every(Number.isFinite)) return false;
  return true;
}
const tris = (g: THREE.BufferGeometry): number => (g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count) / 3;

describe('realistic tree models', () => {
  const models = realisticTreeModels();

  it('are flagged, shared and complete: every kind, tier and variant', () => {
    expect(isRealistic(models)).toBe(true);
    expect(realisticTreeModels()).toBe(models);
    for (const t of TIERS) for (const k of KINDS) expect(models[t][k]).toHaveLength(TREE_VARIANTS);
  });

  it('are finite, 1 unit tall at most about, grounded at the origin and sit within a believable footprint', () => {
    for (const t of TIERS) for (const k of KINDS) for (const m of models[t][k]) {
      for (const g of [m.trunk, m.leaves, ...(m.fruit ? [m.fruit] : [])]) {
        expect(allFinite(g), `${t} ${k}`).toBe(true);
        g.computeBoundingBox();
        expect(g.boundingBox!.min.y, `${t} ${k} base`).toBeGreaterThan(-0.12);
        expect(g.boundingBox!.max.y, `${t} ${k} top`).toBeLessThan(1.25);
        expect(Math.max(Math.abs(g.boundingBox!.min.x), Math.abs(g.boundingBox!.max.x), Math.abs(g.boundingBox!.min.z), Math.abs(g.boundingBox!.max.z)), `${t} ${k} spread`).toBeLessThan(k === 'bush' ? 0.9 : 0.75);
      }
    }
  });

  it('reach about unit height (the forest scales each tree to its height)', () => {
    for (const k of KINDS) for (const m of models.full[k]) {
      const box = new THREE.Box3().setFromBufferAttribute(m.trunk.getAttribute('position') as THREE.BufferAttribute);
      box.expandByObject(new THREE.Mesh(m.leaves));
      expect(box.max.y, k).toBeGreaterThan(k === 'bush' ? 0.75 : k === 'broadleaf' ? 0.78 : 0.85);
    }
  });

  it('lose detail from full to mid to low, and stay inside the triangle budget', () => {
    const budget: Record<TreeKind, number> = { palm: 3500, broadleaf: 10500, pine: 6000, bush: 3000 };
    const budgetMid: Record<TreeKind, number> = { palm: 1200, broadleaf: 2800, pine: 2000, bush: 1200 }, budgetLow: Record<TreeKind, number> = { palm: 400, broadleaf: 500, pine: 300, bush: 350 };
    for (const k of KINDS) for (let v = 0; v < TREE_VARIANTS; v++) {
      const [f, m, l] = TIERS.map(t => models[t][k][v]!.triangles) as [number, number, number];
      expect(l, `${k}${v} low<mid`).toBeLessThan(m);
      expect(m, `${k}${v} mid<full`).toBeLessThan(f);
      expect(f, `${k}${v} budget`).toBeLessThan(budget[k]);
      expect(m, `${k}${v} mid budget`).toBeLessThan(budgetMid[k]);
      expect(l, `${k}${v} low is light`).toBeLessThan(budgetLow[k]);
    }
  });

  it('give leaves picture coordinates, and fruit to the full tier', () => {
    for (const k of KINDS) for (const m of models.full[k]) {
      expect(m.leaves.getAttribute('uv')).toBeDefined();
      expect(m.leaves.getAttribute('position').count).toBeGreaterThan(40);
    }
    for (const k of KINDS) {
      const bears = models.full[k].filter(m => m.fruit).length;
      expect(bears, `${k} fruit`).toBeGreaterThan(0);
      if (k !== 'bush') expect(bears).toBe(TREE_VARIANTS);   // every palm, broadleaf and pine variant bears something
      for (const m of models.low[k]) expect(m.fruit).toBeUndefined();
    }
    expect(Object.values(FRUIT_CHANCE).every(c => c > 0 && c <= 1)).toBe(true);
  });

  it('differ between variants and are deterministic', () => {
    for (const k of KINDS) {
      const sig = (v: number): string => { const g = models.full[k][v]!.leaves.getAttribute('position'); return `${g.count}|${g.getX(7).toFixed(4)}|${g.getY(31).toFixed(4)}`; };
      expect(new Set([0, 1, 2].map(sig)).size, k).toBe(3);
      const again = buildTreeModel(k, 1, 'full');
      expect(again.triangles).toBe(models.full[k][1]!.triangles);
      expect(again.trunk.getAttribute('position').getX(50)).toBeCloseTo(models.full[k][1]!.trunk.getAttribute('position').getX(50), 6);
    }
  });

  it('have broadleaf crowns wider than the trunk, with real branching (many trunk triangles)', () => {
    for (const m of models.full.broadleaf) {
      expect(tris(m.trunk)).toBeGreaterThan(900);
      m.leaves.computeBoundingBox();
      expect(m.leaves.boundingBox!.max.x - m.leaves.boundingBox!.min.x).toBeGreaterThan(0.5);
    }
  });
});

describe('forest with realistic models', () => {
  it('draws trunks, leaves and fruit for every kind, with bark and leaf materials set up', () => {
    const def = ISLANDS[0]!;
    const f = buildForest(def, 'high', undefined, realisticTreeModels());
    expect(f.usesModels).toBe(true);
    const near = f.group.getObjectByName('forest:near')!;
    const names = near.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
    expect(names.length).toBeGreaterThan(4 * 2);
    const fruitMeshes = names.filter(m => (m.material as THREE.MeshStandardMaterial).roughness === 0.42);
    expect(fruitMeshes.length).toBeGreaterThan(0);
    expect(f.triangles).toBeGreaterThan(100000);
    f.dispose();
  });

  it('draws trees near the viewer in more detail than far ones, inside the triangle budget', () => {
    const def = ISLANDS[0]!, plan = forestPlan(def, 'high');
    const f = buildForest(def, 'high', undefined, realisticTreeModels());
    const far = f.triangles;                                   // nobody near: everything light
    expect(far).toBeGreaterThan(0);
    f.setViewer(plan[0]!.x, plan[0]!.z);
    const near = f.triangles;
    expect(near).toBeGreaterThan(far);                          // the trees round the viewer got richer
    // ...but not unboundedly: full detail only within its radius.
    const inside = plan.filter(t => Math.hypot(t.x - plan[0]!.x, t.z - plan[0]!.z) < LOD_RADII.high[1]).length;
    expect(inside).toBeLessThan(plan.length);
    expect(near).toBeLessThan(1_200_000);                       // the high-quality ceiling (docs/GRAPHICS-BUDGET.md) for the whole frame
    // Moving a short way does not rebuild; moving far does.
    f.setViewer(plan[0]!.x + 1, plan[0]!.z); expect(f.triangles).toBe(near);
    f.setViewer(plan[0]!.x + 4000, plan[0]!.z + 4000); expect(f.triangles).toBe(far);
    f.dispose();
  });

  it('keeps the shapes when no models are given (tests, server)', () => {
    const f = buildForest(ISLANDS[0]!, 'medium');
    expect(f.usesModels).toBe(false);
    f.dispose();
  });
});
