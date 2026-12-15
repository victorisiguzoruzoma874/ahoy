import { describe, expect, it } from 'vitest';
import { FACTION_IDS } from '@ahoy/shared';
import { VILLAGER_MODELS } from '../folk';
import { WORLD_MODELS } from '../model-library';
import { CharacterFigure } from './figure';
import { createCrewCharacter, crewModel, poseStandIn } from './model-character';
import type { Pose } from './index';

describe('ship characters from the world models', () => {
  it('casts every captain and hand from a rigged model, the same one every time', () => {
    for (const owner of [...FACTION_IDS, 'npc', 'merchant'] as const) {
      const cap = crewModel('captain', owner, 5);
      expect(WORLD_MODELS[cap]).toHaveProperty('rigged', true);
      for (let look = 0; look < 200; look += 7) {
        for (const role of ['crew', 'npc_sailor', 'smuggler', 'merchant'] as const) {
          const m = crewModel(role, owner, look);
          expect(VILLAGER_MODELS).toContain(m);
          expect(crewModel(role, owner, look)).toBe(m);
          // The captain stands out: no hand wears the captain's model.
          if (role !== 'merchant') expect(m).not.toBe(cap);
        }
      }
    }
  });
  it('gives each faction its own captain and a varied crew', () => {
    expect(new Set(FACTION_IDS.map(f => crewModel('captain', f, 0))).size).toBe(FACTION_IDS.length);
    const hands = new Set<string>();
    for (let look = 0; look < 400; look++) hands.add(crewModel('crew', 'saltborn', look * 2654435 + 17));
    expect(hands.size).toBeGreaterThanOrEqual(4);
  });
  it('stands upright on deck and lies low in the water', () => {
    const h = 2.1;
    for (const p of ['idle', 'helm', 'cannons', 'walk', 'run', 'slash', 'repair', 'guard'] as Pose[]) {
      const s = poseStandIn(p, h);
      expect([s.pitch, s.y, s.z], p).toEqual([0, 0, 0]);
    }
    expect(poseStandIn('walk', h).act).toBe('walk');
    expect(poseStandIn('run', h).act).toBe('run');
    expect(poseStandIn('slash', h).act).toBe('attack');
    expect(poseStandIn('shoot', h).act).toBe('attack');
    // Treading: the head (top of the model) is above the surface, the chest below it.
    const tread = poseStandIn('tread', h);
    expect(tread.y + h).toBeGreaterThan(0.3);
    expect(tread.y + h * 0.6).toBeLessThan(0);
    // Swimming: lying forward, nothing more than half a metre out of the water.
    const swim = poseStandIn('swim', h);
    expect(swim.pitch).toBeGreaterThan(1);
    expect(swim.y + h * Math.cos(swim.pitch)).toBeLessThan(0.5);
    expect(Math.abs(poseStandIn('defeated', h).pitch)).toBeCloseTo(Math.PI / 2);
  });
  it('is the code-built figure where models cannot load', () => {
    const c = createCrewCharacter({ look: 0, role: 'captain', owner: 'npc', quality: 'low' });   // an NPC captain (the player's captain is the Axe Captain)
    expect(c).toBeInstanceOf(CharacterFigure);
    c.dispose();
  });
});
