import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WEAPONS } from '@ahoy/shared';
import { createCharacter, type Character } from './characters';
import { MuzzleFx, findGun } from './muzzle-fx';

const armed = (w: 'rifle' | 'pistol'): Character => {
  const c = createCharacter({ look: 7, role: 'crew', owner: 'player', quality: 'low', unarmedIdle: true, mocap: true } as never);
  c.setCarry(w); c.setWeapon(w); c.setDrawn(true);
  let t = 0; for (let i = 0; i < 150; i++) { t += 1 / 60; c.update(1 / 60, t); }
  return c;
};
const rifle = WEAPONS.old_rifle!, pistol = WEAPONS.deagle_t1!, sword = WEAPONS.old_rusty_sword!;
const visibleCount = (fx: MuzzleFx) => fx.group.children.filter(o => o.visible).length;

describe('muzzle flash', () => {
  it('finds the muzzle on the carried gun and nowhere on a sword', () => {
    const c = armed('rifle'); expect(findGun(c)).toBeTruthy();
    const s = createCharacter({ look: 7, role: 'crew', owner: 'player', quality: 'low', unarmedIdle: true, mocap: true } as never); s.setCarry('rustySword'); s.setDrawn(true);
    expect(findGun(s)).toBeNull();
  });
  it('flashes at the muzzle for a moment, throws sparks and smoke, then is gone', () => {
    const c = armed('rifle'), fx = new MuzzleFx('high'); const parent = new THREE.Group(); parent.add(c.root, fx.group);
    fx.fire(c, rifle); expect(fx.active()).toBe(1);
    fx.update(1 / 60); c.update(1 / 60, 3);
    fx.update(1 / 60);
    // The flame cone starts on the muzzle (in front of the shooter, at shoulder height) and the sparks / smoke / glow / tracer are all up.
    const flame = fx.group.children.find(o => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.type === 'ConeGeometry') as THREE.Mesh;
    expect(flame.visible).toBe(true);
    expect(flame.position.z).toBeGreaterThan(0.5); expect(flame.position.y).toBeGreaterThan(1);
    expect(fx.group.children.filter(o => (o as THREE.Points).isPoints && o.visible).length).toBe(2);
    expect(visibleCount(fx)).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < 120; i++) fx.update(1 / 60);
    expect(fx.active()).toBe(0); expect(visibleCount(fx)).toBe(0);
    fx.dispose(); c.dispose?.();
  });
  it('is for guns only, recycles when busy and survives a figure that is gone', () => {
    const c = armed('pistol'), fx = new MuzzleFx('low');
    fx.fire(c, sword); expect(fx.active()).toBe(0);
    for (let i = 0; i < 6; i++) fx.fire(c, pistol);
    expect(fx.active()).toBeLessThanOrEqual(2);
    c.root.removeFromParent();
    expect(() => { for (let i = 0; i < 30; i++) fx.update(1 / 60); }).not.toThrow();
    expect(fx.active()).toBe(0);
    fx.dispose(); c.dispose?.();
  });
});
