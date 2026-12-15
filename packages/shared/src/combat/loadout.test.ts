import { describe, expect, it } from 'vitest';
import { FOUND_WEAPONS, emptyLandProgress, type LandProgress } from '../mod/contract.js';
import { WEAPONS } from './weapons.js';
import { WEAPON_ECONOMY } from '../balance.js';
import { MERCHANTS, buyItem, merchantById, validateMerchantData } from '../islands-mod/merchants.js';
import { ITEM_BY_ID } from '../islands-mod/items.js';
import { applyEvent, claimQuest, refresh, questStatus } from '../quests/engine.js';
import { SALTBORN_QUEST_DEFS as D } from '../saltborn/quests.js';
import { ITEM, NPC, QUEST } from '../saltborn/ids.js';
import { STARTER_GEAR_KEY, loadoutSlots, normalizeWeapons, withStarterGear, ownedTier, ownsWeapon, startingWeapon, weaponSources } from './loadout.js';

const land = (o: Partial<LandProgress> = {}): LandProgress => ({ ...emptyLandProgress(), ...o });

describe('normalizeWeapons', () => {
  it('is a no-op (same object) for consistent state', () => {
    const p = land({ items: { dagger_t1: 1 }, weaponTiers: { dagger: 1 }, equipped: 'dagger_t1' });
    expect(normalizeWeapons(p)).toBe(p);
  });
  it('clamps duplicate weapon items to one and raises tiers to the items held', () => {
    const n = normalizeWeapons(land({ items: { dagger_t1: 2, ration: 5 } }));
    expect(n.items.dagger_t1).toBe(1);
    expect(n.items.ration).toBe(5);
    expect(n.weaponTiers.dagger).toBe(1);
  });
  it('drops an equipped weapon the player does not own', () => {
    expect(normalizeWeapons(land({ equipped: 'deagle_t1' })).equipped).toBeUndefined();
    expect(normalizeWeapons(land({ equipped: 'cutlass_t2', weaponTiers: { cutlass: 1 }, items: { cutlass_t1: 1 } })).equipped).toBeUndefined();
    expect(normalizeWeapons(land({ equipped: 'cutlass_t1', items: { cutlass_t1: 1 } })).equipped).toBe('cutlass_t1');
  });
});

describe('loadoutSlots', () => {
  it('shows every family even with nothing owned, never inventing a weapon', () => {
    const s = loadoutSlots(land(), { level: 1 });
    expect(s.map(x => x.family)).toEqual(['dagger', 'cutlass', 'deagle', ...FOUND_WEAPONS.map(id => WEAPONS[id].family)]);
    for (const x of s.slice(0, 3)) { expect(x.weapon).toBeNull(); expect(x.state).toBe('empty'); expect(x.sources.length).toBeGreaterThan(0); }
    expect(s.find(x => x.family === 'sword')).toMatchObject({ weapon: null, state: 'locked' });
    expect(s.find(x => x.family === 'rifle')).toMatchObject({ weapon: null, state: 'locked' });
    expect(startingWeapon(land())).toBeNull();
  });
  it('marks owned vs equipped, and the best tier per family', () => {
    const p = land({ items: { dagger_t1: 1, cutlass_t1: 1 }, weaponTiers: { dagger: 1, cutlass: 3 }, equipped: 'cutlass_t3' });
    const s = loadoutSlots(p, { level: 1 });
    expect(s.map(x => x.state)).toEqual(['owned', 'equipped', 'empty', ...FOUND_WEAPONS.map(() => 'locked')]);
    expect(s[1].weapon).toBe('cutlass_t3');
    expect(ownedTier(p, 'cutlass')).toBe(3);
  });
  it('lists only sources that really exist: merchants selling it and missions granting it', () => {
    const dag = weaponSources('dagger', land(), { level: 1 });
    expect(dag.filter(x => x.kind === 'merchant').length).toBe(MERCHANTS.filter(m => m.stock.some(l => l.item === 'dagger_t1')).length);
    expect(dag.some(x => x.kind === 'mission')).toBe(true);
    // the pistol is level-gated: shown but not yet available at level 1
    const gun = weaponSources('deagle', land(), { level: 1 });
    expect(gun.every(x => x.kind === 'merchant')).toBe(true);
    expect(gun[0].available).toBe(false);
    expect(weaponSources('deagle', land(), { level: WEAPON_ECONOMY.deagleMinLevel })[0].available).toBe(true);
  });
  it('a claimed mission is no longer offered', () => {
    const p = land({ quests: { [QUEST.blade]: 'claimed' } });
    expect(weaponSources('dagger', p, { level: 1 }).some(x => x.kind === 'mission')).toBe(false);
  });
});

describe('buying weapons from merchants', () => {
  const m = merchantById('merch_saltborn')!;
  const ctx = (gold: number, l = land(), level = 1) => ({ gold, materials: 0, level, reputation: 0, land: l });
  it('data is valid and weapon items are single-stack, persistent, unsellable', () => {
    expect(validateMerchantData()).toEqual([]);
    for (const id of ['dagger_t1', 'cutlass_t1', 'deagle_t1']) { const d = ITEM_BY_ID.get(id)!; expect(d.category).toBe('weapon'); expect(d.stack).toBe(1); expect(d.persistent).toBe(true); expect(d.sell).toBe(0); }
  });
  it('charges the balance price once, grants the item, and refuses a second purchase', () => {
    const r = buyItem(m, 'dagger_t1', 1, 1, ctx(100));
    expect(r.ok && r.value.gold).toBe(100 - WEAPON_ECONOMY.price.dagger);
    if (!r.ok) throw new Error('unreachable');
    expect(r.value.land.items.dagger_t1).toBe(1);
    expect(buyItem(m, 'dagger_t1', 1, 1, ctx(100, r.value.land))).toMatchObject({ ok: false, reason: 'already owned' });
    expect(buyItem(m, 'dagger_t1', 2, 1, ctx(1000))).toMatchObject({ ok: false });   // qty 2 of a single-stack item
  });
  it('refuses when broke, and when the player already holds that weapon upgraded', () => {
    expect(buyItem(m, 'cutlass_t1', 1, 1, ctx(WEAPON_ECONOMY.price.cutlass - 1))).toMatchObject({ ok: false, reason: 'not enough gold' });
    expect(buyItem(m, 'cutlass_t1', 1, 1, ctx(500, land({ weaponTiers: { cutlass: 2 } })))).toMatchObject({ ok: false, reason: 'already owned' });
  });
  it('the pistol needs the level and is not sold at merchants that do not stock it', () => {
    const bay = merchantById('merch_crescent')!;
    expect(buyItem(bay, 'deagle_t1', 1, 1, ctx(1000, land(), 1))).toMatchObject({ ok: false, reason: 'not for sale' });
    expect(buyItem(bay, 'deagle_t1', 1, 1, ctx(1000, land(), WEAPON_ECONOMY.deagleMinLevel)).ok).toBe(true);
    expect(buyItem(m, 'deagle_t1', 1, 1, ctx(1000, land(), 9))).toMatchObject({ ok: false, reason: 'not for sale' });
  });
});

describe('the Blade-Hand mission', () => {
  const start = () => refresh(D, land({ quests: { [QUEST.landing]: 'claimed' } })).state;
  it('grants the dirk only after both objectives, and only once', () => {
    let p = applyEvent(D, start(), { kind: 'talk', target: NPC.bladeHand }).state;
    expect(questStatus(D, p, QUEST.blade)).toBe('available');
    expect(claimQuest(D, p, QUEST.blade).state.items[ITEM.dagger]).toBeUndefined();   // not started / not done: no reward
    p = { ...p, quests: { ...p.quests, [QUEST.blade]: 'active' }, objectives: { ...p.objectives } };
    p = applyEvent(D, p, { kind: 'kill', target: 'scavenger', qty: 2 }).state;
    expect(claimQuest(D, p, QUEST.blade).state.items[ITEM.dagger]).toBeUndefined();   // return objective still open
    p = applyEvent(D, p, { kind: 'return', target: NPC.bladeHand }).state;
    expect(questStatus(D, p, QUEST.blade)).toBe('completed');
    const once = claimQuest(D, p, QUEST.blade).state;
    expect(once.items[ITEM.dagger]).toBe(1);
    const twice = claimQuest(D, once, QUEST.blade).state;
    expect(twice.items[ITEM.dagger]).toBe(1);
    expect(twice.claimedRewards.filter(k => k.startsWith('quest:' + QUEST.blade))).toHaveLength(1);
    expect(normalizeWeapons(twice).weaponTiers.dagger).toBe(1);
  });
  it('a reward claimed after buying the same weapon never duplicates it', () => {
    const owned = land({ items: { [ITEM.dagger]: 1 }, weaponTiers: { dagger: 1 } });
    const done = { ...owned, quests: { [QUEST.blade]: 'completed' as const } };
    const claimed = claimQuest(D, done, QUEST.blade).state;
    expect(claimed.items[ITEM.dagger]).toBe(2);              // the engine adds it...
    expect(normalizeWeapons(claimed).items[ITEM.dagger]).toBe(1);   // ...the server's normalisation clamps it
  });
});

import { beginTalk, choose, endTalk, showNode } from '../quests/dialogue.js';
import { SALTBORN_DIALOGUE } from '../saltborn/dialogue.js';
import { SALTBORN_NPCS } from '../saltborn/npcs.js';
describe('the Blade-Hand dialogue drives the mission', () => {
  const n = SALTBORN_NPCS.find(x => x.id === NPC.bladeHand)!, d = SALTBORN_DIALOGUE.find(x => x.id === n.dialogue)!;
  const view = (p: LandProgress) => showNode(D, beginTalk(D, p, n).state, d, d.start)!;
  const base = refresh(D, land({ quests: { [QUEST.landing]: 'claimed' } })).state;
  it('offers the errand only while the dirk is not owned', () => {
    expect(view(base).choices.some(c => c.choice.text === 'I will do it.')).toBe(true);
    expect(view({ ...base, items: { [ITEM.dagger]: 1 } }).choices.some(c => c.choice.text === 'I will do it.')).toBe(false);
  });
  it('accept -> kill -> report -> claim through dialogue grants the dirk once', () => {
    const pick = (p: LandProgress, text: string) => {
      const s = beginTalk(D, p, n).state, v = showNode(D, s, d, d.start)!;
      const c = v.choices.find(x => x.choice.text === text)!;
      return endTalk(choose(D, s, d, d.start, c.index).state, n);
    };
    let p = pick(base, 'I will do it.');
    expect(p.quests[QUEST.blade]).toBe('active');
    p = applyEvent(D, p, { kind: 'kill', target: 'scavenger', qty: 2 }).state;
    p = pick(p, 'That is done.');
    expect(questStatus(D, p, QUEST.blade)).toBe('completed');
    p = pick(p, 'Thanks.');
    expect(p.items[ITEM.dagger]).toBe(1);
    expect(p.quests[QUEST.blade]).toBe('claimed');
  });
});

describe('found weapons (Old Rusty Sword)', () => {
  const base = { ...emptyLandProgress() };
  it('is owned only by holding the item, and can be equipped then', () => {
    expect(ownsWeapon(base, 'old_rusty_sword')).toBe(false);
    const p = { ...base, items: { old_rusty_sword: 1 } };
    expect(ownsWeapon(p, 'old_rusty_sword')).toBe(true);
    expect(normalizeWeapons({ ...p, equipped: 'old_rusty_sword' }).equipped).toBe('old_rusty_sword');
    expect(startingWeapon(p)).toBe('old_rusty_sword');
  });
  it('clears an equipped sword that is not owned and never duplicates it', () => {
    expect(normalizeWeapons({ ...base, equipped: 'old_rusty_sword' }).equipped).toBeUndefined();
    expect(normalizeWeapons({ ...base, items: { old_rusty_sword: 3 } }).items.old_rusty_sword).toBe(1);
  });
});

describe('default gear', () => {
  it('grants the Old Rusty Sword, the Old Rifle and some rounds, sword equipped, to a new player', () => {
    const p = withStarterGear(land());
    expect(p.items).toMatchObject({ old_rusty_sword: 1, old_rifle: 1 });
    expect(p.items.ammo_pistol).toBeGreaterThan(0);
    expect(p.equipped).toBe('old_rusty_sword');
    expect(p.claimedRewards).toContain(STARTER_GEAR_KEY);
    const slots = loadoutSlots(p, { level: 1 });
    expect(slots.find(x => x.family === 'sword')).toMatchObject({ state: 'equipped', weapon: 'old_rusty_sword' });
    expect(slots.find(x => x.family === 'rifle')).toMatchObject({ state: 'owned', weapon: 'old_rifle', name: 'Old Rifle' });
    expect(ownsWeapon(p, 'old_rifle')).toBe(true);
  });
  it('is idempotent and never re-grants once marked', () => {
    const p = withStarterGear(land());
    expect(withStarterGear(p)).toBe(p);
    const lost = { ...p, items: { ...p.items } }; delete lost.items.old_rifle;
    expect(withStarterGear(lost).items.old_rifle).toBeUndefined();
  });
  it('migrates an old save without duplicating, downgrading or re-equipping', () => {
    const old = land({ items: { old_rusty_sword: 1, dagger_t1: 1, ammo_pistol: 3 }, weaponTiers: { dagger: 1 }, equipped: 'dagger_t1' });
    const p = withStarterGear(old);
    expect(p.items).toMatchObject({ old_rusty_sword: 1, old_rifle: 1, dagger_t1: 1, ammo_pistol: 3 });
    expect(p.equipped).toBe('dagger_t1');
    expect(normalizeWeapons(land({ items: { old_rifle: 3 } })).items.old_rifle).toBe(1);
  });
});
