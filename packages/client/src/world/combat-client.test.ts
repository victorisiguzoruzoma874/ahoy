import { describe, expect, it } from 'vitest';
import type { CombatEvent, CombatIntent, EnemyView } from '@ahoy/shared';
import { createCharacter } from './characters';
import { CombatClient } from './combat-client';
import { hudItems } from './combat-hud';
import { newFx, addHitFeedback } from './combat-anim';

const view = (id: string, o: Partial<EnemyView> = {}): EnemyView => ({ id, archetype: 'raider', x: 0, z: 2, heading: Math.PI, hp: 30, maxHp: 60, state: 'approach', ...o });
const hit = (o: Partial<Extract<CombatEvent, { t: 'combat_hit' }>> = {}): CombatEvent => ({ t: 'combat_hit', attackerId: 'me', targetId: 'e1', targetKind: 'enemy', damage: 14, crit: false, blocked: false, parried: false, guardBroken: false, staggered: false, knockback: 0, killed: false, ...o });

function client(active = true) {
  const sent: CombatIntent[] = []; const ch = createCharacter({ look: 3, role: 'crew', owner: 'npc', quality: 'low' });
  const c = new CombatClient({ quality: 'low', localId: 'me', send: (i) => sent.push(i), local: () => ch, walker: () => ({ x: 0, z: 0, facing: 0.5 }), active: () => active, tiers: () => ({ cutlass: 1 }) });
  return { c, sent, ch };
}

describe('CombatClient', () => {
  it('equips, attacks with the walker facing, and animates the local figure', () => {
    const { c, sent, ch } = client();
    expect(sent[0]).toMatchObject({ t: 'combat_switch', weapon: 'cutlass_t1' });
    c.controller.attackDown();
    expect(sent.at(-1)).toMatchObject({ t: 'combat_attack', aim: 0.5 }); expect(ch.playing()).toBe('slash');
    c.dispose(); ch.dispose();
  });
  it('a denied attack cancels the predicted clip and reports why', () => {
    const { c, sent, ch } = client(); let why = '';
    (c as unknown as { o: { onDenied: (r: string) => void } }).o.onDenied = (r) => { why = r; };
    c.controller.attackDown(); const seq = (sent.at(-1) as { seq: number }).seq;
    c.onResult({ t: 'combat_result', seq, ok: false, reason: 'stamina' });
    expect(why).toBe('stamina'); expect(ch.playing()).toBeNull(); c.dispose(); ch.dispose();
  });
  it('enemy hits create feedback, flash and reactions; hits on me shake the camera and stagger the local figure', () => {
    const { c, ch } = client(); c.onEnemies([view('e1')]);
    c.onEvents([hit({ damage: 14, staggered: true })]);
    expect(c.fx.texts.map((t) => t.text)).toEqual(['14']); expect(c.enemies.flash('e1')).toBeGreaterThan(0); expect(c.enemies.playingOf('e1')).toBe('stagger');
    c.onEvents([hit({ attackerId: 'e1', targetId: 'me', targetKind: 'player', damage: 6, staggered: true })]);
    expect(c.shake).toBeGreaterThan(0.2); expect(ch.playing()).toBe('stagger'); c.dispose(); ch.dispose();
  });
  it('hit-stop slows enemy animation briefly and everything decays', () => {
    const { c, ch } = client(); c.onEnemies([view('e1')]); c.onEvents([hit({ damage: 40, crit: true, killed: true })]);
    expect(c.fx.hitStop).toBeGreaterThan(0); for (let i = 0; i < 60; i++) c.update(0.016, i * 0.016);
    expect(c.fx.hitStop).toBe(0); expect(c.fx.texts).toHaveLength(0); c.dispose(); ch.dispose();
  });
  it('stops reacting to input when not on foot', () => {
    const { c, sent, ch } = client(false); const n = sent.length; c.controller.attackDown(); c.controller.step(0.1);
    expect(sent.length).toBe(n + 1); // controller itself still queues; the on-foot owner gates key/pointer routing via active()
    expect(c.controller.key('Space', true)).toBe(false); c.dispose(); ch.dispose();
  });
});

describe('CombatClient guns', () => {
  const gunClient = () => {
    const sent: CombatIntent[] = []; const ch = createCharacter({ look: 3, role: 'crew', owner: 'player', quality: 'low', mocap: true } as never);
    const c = new CombatClient({ quality: 'low', localId: 'me', send: (i: CombatIntent) => sent.push(i), local: () => ch, walker: () => ({ x: 0, z: 0, facing: 0.5 }), aim: () => 0.9, active: () => true, tiers: () => ({}), found: () => ['old_rifle'], equipped: () => 'old_rifle' } as never);
    return { c, sent, ch };
  };
  it('a rifle shot plays the shot clip, fires the muzzle hook and kicks the camera; a sword swing does not', () => {
    const { c, sent, ch } = gunClient(); const shots: string[] = []; c.onShot = (_ch, w) => shots.push(w.id);
    c.controller.switchTo('old_rifle'); c.controller.sync();
    c.controller.attackDown(); c.controller.attackUp();
    expect(sent.at(-1)).toMatchObject({ t: 'combat_attack', weapon: 'old_rifle' });
    expect(ch.playing()).toBe('shoot'); expect(shots).toEqual(['old_rifle']); expect(c.shake).toBeGreaterThan(0.3);
    c.dispose(); ch.dispose();
  });
  it('a remote player\'s validated shot fires the hook too', () => {
    const { c, ch } = gunClient(); const remote = createCharacter({ look: 4, role: 'crew', owner: 'player', quality: 'low', mocap: true } as never);
    (c as unknown as { remoteChar: (id: string) => unknown }).remoteChar = () => remote;
    const shots: string[] = []; c.onShot = (_ch, w) => shots.push(w.id);
    c.onEvents([{ t: 'combat_swing', playerId: 'other', weapon: 'old_rifle', comboIndex: 0 } as never]);
    expect(shots).toEqual(['old_rifle']); expect(remote.playing()).toBe('shoot');
    c.dispose(); ch.dispose(); remote.dispose?.();
  });
  it('asks the body to face the aim only while a gun is out', () => {
    const { c, ch } = gunClient();
    expect(c.aimFacing()).toBeNull();                                  // sheathed
    c.controller.switchTo('old_rifle'); c.controller.attackDown(); c.controller.attackUp();
    expect(c.aimFacing()).toBeCloseTo(0.9);
    c.dispose(); ch.dispose();
  });
});

describe('hudItems', () => {
  const project = (x: number, y: number, z: number) => ({ x: 100 + x * 10, y: 300 - y * 10, visible: z < 50 });
  it('bars for hurt/engaged enemies only; floating text fades; offscreen is skipped', () => {
    const fx = newFx(); addHitFeedback(fx, { t: 'combat_hit', attackerId: 'a', targetId: 'b', targetKind: 'enemy', damage: 9, crit: false, blocked: false, parried: false, guardBroken: false, staggered: false, knockback: 0, killed: false }, { x: 1, z: 1 }, true, false);
    const views = [view('e1'), view('e2', { hp: 60, state: 'idle' }), view('e3', { z: 99 })];
    const head = (id: string) => ({ x: 0, y: 2, z: id === 'e3' ? 99 : 2 });
    const items = hudItems(fx, views, head, project);
    expect(items.filter((i) => i.kind === 'bar').map((i) => i.id)).toEqual(['bar:e1']);
    expect(items.find((i) => i.kind === 'bar')).toMatchObject({ frac: 0.5 });
    const text = items.find((i) => i.kind === 'text') as { text: string; alpha: number };
    expect(text.text).toBe('9'); expect(text.alpha).toBe(1);
    fx.texts[0].age = fx.texts[0].ttl * 0.9; expect((hudItems(fx, [], head, project)[0] as { alpha: number }).alpha).toBeLessThan(0.3);
    expect(hudItems(fx, [], head, () => null)).toEqual([]);
  });
});
