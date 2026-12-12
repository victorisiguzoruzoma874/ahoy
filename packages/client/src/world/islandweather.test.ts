import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ISLANDS, composeAtmosphere, hasVillage, islandLayout, severityOf, type Weather } from '@ahoy/shared';
import { IslandWeatherFx, SWAY_PROJECT, applyWetness, applyWindSway, makeWindUniforms, wetTarget } from './islandweather';
import { buildForest } from './forest';

const sky = (tod: number, w: Weather) => composeAtmosphere(tod, severityOf(w), 0);
const QUALITIES = ['low', 'medium', 'high'] as const;

describe('wind sway shader', () => {
  it('replaces project_vertex for instanced foliage and wires the island wind uniforms', () => {
    const u = makeWindUniforms();
    const mat = new THREE.MeshStandardMaterial();
    applyWindSway(mat, u);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: 'void main() {\n#include <project_vertex>\n}' };
    mat.onBeforeCompile(shader as never, null as never);
    expect(shader.vertexShader).toContain('uniform vec3 uWind');
    expect(shader.vertexShader).toContain('instanceMatrix');
    expect(shader.vertexShader).not.toContain('#include <project_vertex>');
    expect(shader.vertexShader).toContain(SWAY_PROJECT.trim().split('\n')[0]);
    expect(shader.uniforms.uWind).toBe(u.uWind);
    expect(shader.uniforms.uWindTime).toBe(u.uTime);
    expect(shader.uniforms.uFlutter).toBe(u.uFlutter);
    expect(mat.customProgramCacheKey()).toBe('islandsway');
  });
  it('leaves a shader alone when three\'s chunk is not there', () => {
    const mat = new THREE.MeshStandardMaterial();
    applyWindSway(mat, makeWindUniforms());
    const shader = { uniforms: {}, vertexShader: 'void main() { gl_Position = vec4(0.0); }' };
    mat.onBeforeCompile(shader as never, null as never);
    expect(shader.vertexShader).toBe('void main() { gl_Position = vec4(0.0); }');
  });
  it('is applied to every forest material when the forest is given the wind', () => {
    const wind = makeWindUniforms();
    const f = buildForest(ISLANDS[0], 'medium', wind);
    expect(f.materials.length).toBeGreaterThanOrEqual(3);
    // (the leaf and bark materials add their own suffix after the sway's key: the cache key still starts with it)
    for (const m of f.materials) expect(m.customProgramCacheKey().startsWith('islandsway')).toBe(true);
    f.dispose();
    const plain = buildForest(ISLANDS[0], 'medium');
    for (const m of plain.materials) expect(m.customProgramCacheKey().startsWith('islandsway')).toBe(false);
    plain.dispose();
  });
});

describe('wet look', () => {
  it('darkens, shines and flashes the registered materials, and restores them dry', () => {
    const mat = new THREE.MeshStandardMaterial({ color: '#c0a060', roughness: 0.9 });
    const t = wetTarget(mat);
    applyWetness([t], 1, 0);
    expect(mat.color.r).toBeLessThan(0xc0 / 255);
    expect(mat.roughness).toBeLessThan(0.9);
    applyWetness([t], 0, 0.5);
    expect(mat.color.getHex()).toBe(new THREE.Color('#c0a060').getHex());
    expect(mat.roughness).toBeCloseTo(0.9, 9);
    expect(mat.emissive.r).toBeGreaterThan(0.1);
    applyWetness([t], 0, 0);
    expect(mat.emissive.r).toBe(0);
  });
});

describe('IslandWeatherFx', () => {
  const focusOn = (i: number) => new THREE.Vector3(ISLANDS[i].x, 0, ISLANDS[i].z);

  it('builds, updates and disposes at every quality on every island', () => {
    for (const def of ISLANDS) for (const q of QUALITIES) {
      const fx = new IslandWeatherFx(def, q);
      for (let k = 0; k < 5; k++) fx.update(k, 0.1, new THREE.Vector3(def.x, 0, def.z), sky(0.5, 'storm'), 0, true);
      fx.dispose();
    }
  });
  it('soaks the island in rain and dries it again, darkening registered materials', () => {
    const def = ISLANDS[0];
    const fx = new IslandWeatherFx(def, 'high');
    const mat = new THREE.MeshStandardMaterial({ color: '#808080' });
    fx.addWet(mat);
    const f = focusOn(0);
    for (let k = 0; k < 200; k++) fx.update(k * 0.1, 0.1, f, sky(0.5, 'rain'), 0, true);
    expect(fx.wet).toBeGreaterThan(0.8);
    expect(mat.color.r).toBeLessThan(0.5);
    for (let k = 0; k < 4000; k++) fx.update(k * 0.1, 0.1, f, sky(0.5, 'clear'), 0, true);
    expect(fx.wet).toBeLessThan(0.1);
    expect(mat.color.r).toBeCloseTo(new THREE.Color('#808080').r, 1);
    fx.dispose();
  });
  it('drives the wind uniforms from the island weather, stronger in a storm', () => {
    const fx = new IslandWeatherFx(ISLANDS[0], 'medium');
    fx.update(1, 0.1, focusOn(0), sky(0.5, 'clear'), 0, false);
    const calm = fx.wind.uWind.value.z;
    fx.update(2, 0.1, focusOn(0), sky(0.5, 'storm'), 0, false);
    expect(fx.wind.uWind.value.z).toBeGreaterThan(calm * 3);
    expect(Math.hypot(fx.wind.uWind.value.x, fx.wind.uWind.value.y)).toBeCloseTo(1, 6);
    expect(fx.wind.uTime.value).toBe(2);
    expect(fx.wind.uFlutter.value).toBeGreaterThan(0.1);
    fx.dispose();
  });
  it('splashes rain on land near the camera only when it rains, the same on every quality (fairness)', () => {
    const def = ISLANDS[0];
    const high = new IslandWeatherFx(def, 'high'), low = new IslandWeatherFx(def, 'low');
    for (let k = 0; k < 20; k++) { high.update(k * 0.1, 0.1, focusOn(0), sky(0.5, 'rain'), 0, true); low.update(k * 0.1, 0.1, focusOn(0), sky(0.5, 'rain'), 0, true); }
    expect(high.stats.splashes).toBeGreaterThan(100);
    expect(low.stats.splashes).toBe(high.stats.splashes);
    high.update(5, 0.1, focusOn(0), sky(0.5, 'clear'), 0, true);
    expect(high.stats.splashes).toBe(0);
    // Camera far out at sea: none.
    high.update(6, 0.1, new THREE.Vector3(def.x + 900, 0, def.z), sky(0.5, 'storm'), 0, true);
    expect(high.stats.splashes).toBe(0); // the sea has its own rain
    high.dispose(); low.dispose();
  });
  it('lies mist over Sleeper\'s Isle at dusk and wraps Rumour Rock\'s peak in cloud', () => {
    const sleepers = ISLANDS.findIndex(i => i.id === 'sleepers_isle'), rock = ISLANDS.findIndex(i => i.id === 'rumour_rock');
    const mist = new IslandWeatherFx(ISLANDS[sleepers], 'high');
    mist.update(1, 0.1, focusOn(sleepers), sky(0.81, 'clear'), 0, true);
    expect(mist.stats.mist).toBeGreaterThan(5);
    const day = new IslandWeatherFx(ISLANDS[sleepers], 'high');
    day.update(1, 0.1, focusOn(sleepers), composeAtmosphere(0.5, 0, 0), 0, true);
    expect(day.stats.mist).toBeLessThanOrEqual(mist.stats.mist);
    const cap = new IslandWeatherFx(ISLANDS[rock], 'high');
    for (let k = 0; k < 120; k++) cap.update(k * 0.1, 0.1, focusOn(rock), sky(0.5, 'overcast'), 0, true);
    const sprites = cap.group.children.filter((c): c is THREE.Sprite => c instanceof THREE.Sprite && c.visible && c.position.y > ISLANDS[rock].peak * 0.2);
    expect(sprites.length).toBeGreaterThanOrEqual(5);
    mist.dispose(); day.dispose(); cap.dispose();
  });
  it('puts a banner on every watchtower and lighthouse, streaming downwind', () => {
    for (const def of ISLANDS) {
      const towers = islandLayout(def).settlements.flatMap(s => s.buildings).filter(b => b.kind === 'watchtower' || b.kind === 'lighthouse').length;
      const fx = new IslandWeatherFx(def, 'medium');
      expect(fx.stats.flags).toBe(towers);
      expect(towers).toBeGreaterThanOrEqual(hasVillage(def.id) ? 2 : 0);   // only the villages have towers
      fx.update(1, 0.1, focusOn(ISLANDS.indexOf(def)), sky(0.5, 'rain'), 0, true);
      const w = fx.weather!;
      const pole = fx.group.children.find(c => c instanceof THREE.Group && c.children.length === 1 && c.children[0] instanceof THREE.Mesh) as THREE.Group;
      if (towers) expect(pole.rotation.y).toBeCloseTo(Math.atan2(-Math.sin(w.windDirection), Math.cos(w.windDirection)), 6);
      fx.dispose();
    }
  });
});
