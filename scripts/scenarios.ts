import assert from 'node:assert/strict';
import { Game } from '../packages/server/src/game.ts';
import { HARBOR_POSITIONS, HARBOR_RADIUS, TICK_RATE, MERCHANT, LOBBY, NPC_CREW, PROTOCOL_VERSION, DECK, deckLayoutFor, spotsFor, claimTolFor, SINK } from '../packages/shared/src/index.ts';

let fakeNow = 1_800_000_000_000;
let seed = 42;
const rng = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const game = new Game({ now: () => fakeNow, rng, log: () => {} });
const steps = (sec: number) => { for (let i = 0; i < sec * TICK_RATE; i++) { fakeNow += 1000 / TICK_RATE; game.step(); } };

function client(name: string) {
  const msgs: any[] = [];
  const conn = game.connect(m => msgs.push(m), () => {});
  const c = {
    msgs, conn,
    send: (m: any) => game.handle(conn, m),
    last: (t: string) => [...msgs].reverse().find(m => m.t === t),
    all: (t: string) => msgs.filter(m => m.t === t),
    events: () => msgs.filter(m => m.t === 'snapshot').flatMap(m => m.events),
  };
  c.send({ t: 'hello', v: PROTOCOL_VERSION, name });
  return c;
}
const ok = (label: string) => console.log('PASS', label);

// ── Setup: two enemies + one ally
const a = client('Alice'); a.send({ t: 'choose_faction', faction: 'tide_reavers' });
const b = client('Bob'); b.send({ t: 'choose_faction', faction: 'ember_fleet' });
const c = client('Cara'); c.send({ t: 'choose_faction', faction: 'tide_reavers' });
assert.equal(a.last('welcome').profile.gold, LOBBY.startingGold);
assert(a.last('lobby'), 'lobby sent right after welcome');
a.send({ t: 'choose_faction', faction: 'saltborn' });
assert.match(a.last('error').message, /already/i); ok('faction once per war');

a.send({ t: 'launch', shipClass: 'coastal_cutter' });
assert.match(a.last('error').message, /own/); ok('cannot launch unowned ship');
a.send({ t: 'launch', shipClass: 'light_skiff' });
b.send({ t: 'launch', shipClass: 'light_skiff' });
const aShipId = a.last('voyage_start').shipId, bShipId = b.last('voyage_start').shipId;
steps(1.1);
c.send({ t: 'join_crew', shipId: bShipId });
assert.match(c.last('error').message, /own faction/); ok('cannot join enemy ship');
assert.equal(c.last('lobby').joinableShips.length, 1);
c.send({ t: 'join_crew', shipId: aShipId });
assert.deepEqual(c.last('voyage_start'), { t: 'voyage_start', shipId: aShipId, station: 'cannons' }); ok('join_crew -> cannons');

const W = game.world;
const A = W.ships.get(aShipId)!, B = W.ships.get(bShipId)!;
// crew helm input ignored
c.send({ t: 'input', seq: 5, steer: 1, sail: 3 });
assert.equal(A.sail, 0); ok('non-helm input ignored');

// ── Combat: put B 30 m off A's starboard side, both stopped, open water
for (const npc of [...W.ships.values()].filter(s => s.isNpc)) { npc.x = 1000; npc.z = 0; npc.sail = 0; npc.speed = 0; npc.npc!.targetId = null; }
A.x = 0; A.z = 0; A.heading = 0; A.speed = 0;
B.x = -30; B.z = 0; B.heading = 0; B.speed = 0; // starboard of heading 0 is (-1, 0)
B.purse = 200;
const hull0 = B.hull;
a.send({ t: 'fire', side: 'starboard', aimPitch: 0.02 });
steps(1.5);
assert(B.hull < hull0, `B hull should drop (${B.hull})`);
assert(a.events().some(e => e.e === 'hit' && e.shipId === bShipId)); ok(`broadside hit (hull ${hull0} -> ${B.hull})`);
assert.equal(A.ammo, A.maxAmmo - 1); ok('1 ammo per ball');
c.send({ t: 'set_station', station: 'repair' });
c.send({ t: 'fire', side: 'bow' });
assert.match(c.last('error').message, /helm or the cannons/); ok('cannot fire from repair');
c.send({ t: 'set_station', station: 'cannons' });

// ── Sink B with holes
B.holes.push({ id: 99, severity: 5, side: 'port', along: 0, height: 0.3 });
B.lastAttackerId = aShipId; B.lastAttackedAt = fakeNow;
const bGold0 = b.last('profile')?.profile.gold ?? 100;
steps(15);
const bEnd = b.last('voyage_end');
assert(bEnd && bEnd.result.outcome === 'sunk', 'B gets sunk voyage_end');
assert.equal(bEnd.result.goldBanked, 30); // floor(200 * 0.15) + cargo 0
assert.equal(bEnd.profile.gold, bGold0 + 30);
assert(B.sinking); ok(`sunk: crew banked ${bEnd.result.goldBanked}, lost ${bEnd.result.cargoLostValue}`);
assert.equal(A.purse, SINK.bountyPlayerShip); ok(`bounty ${SINK.bountyPlayerShip} to shooter purse`);
assert.equal(a.last('profile').profile.stats.shipsSunk, 1);
assert.equal(c.last('profile').profile.stats.shipsSunk, 1); ok('shooter crew stats');
const chest = W.chests[0];
assert(chest && chest.value === Math.floor(170 * 0.85)); ok(`chest spawned value ${chest.value}`);
assert(a.events().some(e => e.e === 'ship_sunk' && e.shipId === bShipId && e.byShipId === aShipId));
steps(7);
assert(!W.ships.has(bShipId)); ok('sunk ship removed after delay');
assert(b.last('lobby')); // back in lobby

// ── Chest pickup
A.x = chest.x; A.z = chest.z;
steps(0.1);
assert.equal(A.purse, SINK.bountyPlayerShip + chest.value);
assert(a.events().some(e => e.e === 'chest_collected')); ok('chest pickup -> purse');

// ── Trade
const m = W.merchants[0];
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'ammo', qty: 5 });
assert.equal(a.last('trade_result').ok, false); ok('trade out of range rejected: ' + a.last('trade_result').message);
A.x = m.x + 20; A.z = m.z; A.speed = 0;
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'ammo', qty: 5 });
let tr = a.last('trade_result'); assert(tr.ok, tr.message); ok(tr.message);
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'ammo', qty: 5 });
assert.equal(a.last('trade_result').ok, false); ok(a.last('trade_result').message);
A.purse = 0;
const goldBefore = a.last('profile').profile.gold;
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'materials', qty: 3 });
tr = a.last('trade_result'); assert(tr.ok, tr.message);
assert.equal(a.last('profile').profile.gold, goldBefore - 42); ok(tr.message);
a.send({ t: 'trade', merchantId: m.id, op: 'sell', item: 'materials', qty: 2 });
tr = a.last('trade_result'); assert(tr.ok); assert.equal(A.purse, 25); ok(tr.message);
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'repair_kit', qty: 1 });
tr = a.last('trade_result'); assert(tr.ok, tr.message); assert.equal(A.repairKits, 1); ok('spec §2 repair kit stored aboard: ' + tr.message);
a.send({ t: 'trade', merchantId: m.id, op: 'sell', item: 'gold_bars', qty: 1 });
assert.match(a.last('error').message, /item/); ok('bad sell item rejected');
a.send({ t: 'trade', merchantId: m.id, op: 'buy', item: 'ammo', qty: NaN });
assert.match(a.last('error').message, /qty/); ok('NaN qty rejected');
steps(0.2); const snap = a.last('snapshot');
assert.equal(snap.you.nearMerchantId, m.id); ok('nearMerchantId in snapshot');

// ── Fishing
A.speed = 0; A.sail = 0; A.food = 20;
a.send({ t: 'set_station', station: 'fishing' });
c.send({ t: 'set_station', station: 'fishing' });
steps(0.2);
assert(c.events().some(e => e.e === 'station_full' && e.station === 'fishing')); ok('fishersAllowed enforced (station_full)');
const cargo0 = { ...A.cargo };
steps(40);
assert(a.events().some(e => e.e === 'fish_caught' && e.shipId === aShipId)); ok(`fishing: cargo ${JSON.stringify(cargo0)} -> ${JSON.stringify(A.cargo)}`);
assert.equal(A.steer, 0);

// ── Wreck salvage
const w = W.wrecks[0];
A.x = w.x; A.z = w.z; A.speed = 0;
const used0 = Object.values(A.cargo).reduce((x, y) => x + y, 0);
steps(10);
const used1 = Object.values(A.cargo).reduce((x, y) => x + y, 0);
assert(used1 > used0 && w.remaining < 1); ok(`salvage: cargo ${used0} -> ${used1}, wreck remaining ${w.remaining.toFixed(2)}`);

// ── Hunger
assert(A.hunger > 0); ok(`hunger ${A.hunger.toFixed(1)}, food ${A.food}`);

// ── Enemy harbor damage
const eh = HARBOR_POSITIONS.ember_fleet;
const hullBefore = A.hull;
A.x = eh.x; A.z = eh.z;
steps(1);
assert(A.hull <= hullBefore - 24); ok(`enemy harbor dps: ${hullBefore} -> ${A.hull}`);
A.hull = A.maxHull;

// ── Extraction in own harbor, split between Alice & Cara
a.send({ t: 'set_station', station: 'helm' });
const h = HARBOR_POSITIONS.tide_reavers;
A.x = h.x + 10; A.z = h.z + 10; A.speed = 5;
steps(0.1);
assert(a.last('snapshot').you.inExtractZone);
a.send({ t: 'extract' });
assert.match(a.last('error').message, /Slow/); ok('extract requires low speed');
A.speed = 0; A.sail = 0;
c.send({ t: 'extract' });
assert.match(c.last('error').message, /captain/); ok('only captain extracts');
const purse = Math.floor(A.purse);
a.send({ t: 'extract' });
const ae = a.last('voyage_end'), ce = c.last('voyage_end');
assert.equal(ae.result.outcome, 'extracted'); assert.equal(ce.result.outcome, 'extracted');
ok(`extracted: purse ${purse}, cargo ${JSON.stringify(A.cargo)}; Alice +${ae.result.goldBanked}g/${ae.result.materialsBanked}m, Cara +${ce.result.goldBanked}g/${ce.result.materialsBanked}m`);
assert(!W.ships.has(aShipId));
const war = a.last('lobby').war;
assert(war.scores.find((s: any) => s.faction === 'tide_reavers').score >= purse); ok('faction score ' + JSON.stringify(war.scores));

// ── Disconnect protection & reconnect
a.send({ t: 'launch', shipClass: 'light_skiff' });
const s2 = a.last('voyage_start').shipId;
a.send({ t: 'set_station', station: 'bail' });
const token = a.last('welcome').token;
game.disconnect(a.conn);
steps(5);
assert(W.ships.has(s2)); ok('captain ship kept at sea after disconnect');
const a2 = client('Alice');
const msgs2 = a2.msgs; void msgs2;
// hello sent by client() without token -> new profile; redo with token
const a3msgs: any[] = [];
const a3conn = game.connect(m => a3msgs.push(m));
game.handle(a3conn, { t: 'hello', v: PROTOCOL_VERSION, name: 'Alice', token });
const vs = a3msgs.find(m => m.t === 'voyage_start');
assert(vs && vs.shipId === s2 && vs.station === 'bail'); ok('reconnect puts captain back aboard at current station');
game.disconnect(a3conn);
steps(61);
const ship2 = W.ships.get(s2);
assert(!ship2 || ship2.sinking); ok('captain away > 60s -> ship scuttled');
const a4msgs: any[] = [];
const a4conn = game.connect(m => a4msgs.push(m));
game.handle(a4conn, { t: 'hello', v: PROTOCOL_VERSION, name: 'Alice', token });
assert.equal(a4msgs.find(m => m.t === 'voyage_end')?.result.outcome, 'abandoned'); ok('pending voyage_end delivered on reconnect');

// ── NPC aggro & fire
const d = client('Dan'); d.send({ t: 'choose_faction', faction: 'saltborn' }); d.send({ t: 'launch', shipClass: 'light_skiff' });
const D = W.ships.get(d.last('voyage_start').shipId)!;
const npc = [...W.ships.values()].find(s => s.isNpc && !s.sinking)!;
D.x = 0; D.z = 0; D.heading = 0; npc.x = 100; npc.z = 0; npc.heading = Math.PI / 2;
// Placed at rest: a cruising NPC teleported in can sail out of detection range before its lookouts notice (world/npc.ts).
npc.speed = 0;
const hd = D.hull;
steps(40);
assert(D.hull < hd, 'NPC should land hits on a stationary player');
assert(d.events().some(e => e.e === 'cannon_fired' && e.shipId === npc.id)); ok(`NPC fired at player (player hull ${hd} -> ${D.hull.toFixed(1)})`);

// ── Malformed
const before = d.msgs.length;
game.receive(d.conn, '{"t":"input","seq":1,"steer":null,"sail":3}');
game.receive(d.conn, '[1,2]');
game.receive(d.conn, '{"t":"chat","channel":"all","text":42}');
game.receive(d.conn, '{"t":"set_station","station":"crow_nest"}');
assert.equal(d.msgs.slice(before).filter(m => m.t === 'error').length, 4); ok('malformed -> errors');
for (let i = 0; i < 8; i++) d.send({ t: 'chat', channel: 'all', text: 'spam ' + i });
assert(d.msgs.some(m => m.t === 'error' && /too fast/.test(m.message))); ok('chat rate-limited');
d.send({ t: 'chat', channel: 'all', text: 'x'.repeat(999) });

// ── Crafting
const prof = game.store.get(d.last('welcome').playerId)!;
prof.gold = 500; prof.materials = 40;
d.send({ t: 'abandon' });
d.send({ t: 'craft_ship', shipClass: 'storm_brig' });
assert.match(d.last('error').message, /Coastal Cutter first/);
d.send({ t: 'craft_ship', shipClass: 'coastal_cutter' });
assert(d.last('profile').profile.ownedShips.includes('coastal_cutter')); ok(`crafted cutter, gold ${d.last('profile').profile.gold}, mats ${d.last('profile').profile.materials}`);

// ── Extra coverage
const resetHull = (s: any) => { s.hull = s.maxHull; s.holes = []; s.waterLevel = 0; s.breached = false; };
const e = client('Eve'); e.send({ t: 'choose_faction', faction: 'stormcallers' }); e.send({ t: 'launch', shipClass: 'light_skiff' });
const E = W.ships.get(e.last('voyage_start').shipId)!;
E.x = 0; E.z = -500; E.sail = 0; E.speed = 0;
const npcs = [...W.ships.values()].filter(s => s.isNpc && !s.sinking);
assert.equal(npcs.length, 5);
// NPC harbor avoidance: 150 m east of saltborn harbor, heading straight at it.
const n1 = npcs[0]; const hp = HARBOR_POSITIONS.saltborn;
n1.x = hp.x + 150; n1.z = hp.z; n1.heading = -Math.PI / 2; n1.speed = 8; resetHull(n1); n1.npc!.targetId = null; n1.npc!.escaping = false;
let minD = Infinity;
for (let i = 0; i < 30 * TICK_RATE; i++) { fakeNow += 1000 / TICK_RATE; game.step(); minD = Math.min(minD, Math.hypot(n1.x - hp.x, n1.z - hp.z)); }
assert(minD > HARBOR_RADIUS, 'NPC entered harbor: ' + minD); assert.equal(n1.hull, n1.maxHull); ok('NPC avoids harbor (closest ' + minD.toFixed(1) + ' m)');
// NPC sinking: chest, bounty, respawn
resetHull(E); E.x = 400; E.z = 300; E.speed = 0; E.sail = 0;
const n2 = npcs[1]; n2.x = 300; n2.z = 300; n2.speed = 0; resetHull(n2);
n2.lastAttackerId = E.id; n2.lastAttackedAt = fakeNow; n2.holes.push({ id: 77, severity: 30, side: 'starboard', along: 0.1, height: 0.4 });
const ep0 = E.purse;
steps(4);
assert(n2.sinking, 'NPC should sink');
assert(e.events().some(ev => ev.e === 'ship_sunk' && ev.shipId === n2.id && ev.byShipId === E.id));
const npcChest = W.chests.find(ch => e.events().some(ev => ev.e === 'chest_spawned' && ev.chestId === ch.id));
assert(npcChest && npcChest.value === 144, 'NPC chest value ' + npcChest?.value);
assert.equal(E.purse, ep0 + SINK.bountyNpcShip); ok(`NPC sunk: ship_sunk byShipId, chest 144, bounty +${SINK.bountyNpcShip}`);
// Merchant relocation & restock
const mm = W.merchants[1]; mm.stock.ammo = 3; const old = { x: mm.x, z: mm.z }; mm.relocatesIn = 0.1;
steps(0.3);
assert(mm.x !== old.x || mm.z !== old.z); assert.equal(mm.stock.ammo, 60);
// v2: distant relocation events are interest-culled. Sailing into range must refresh the static list.
E.x = mm.x + 30; E.z = mm.z; E.sail = 0; E.speed = 0; steps(0.1);
assert(e.last('snapshot').merchants?.some((m: any) => m.id === mm.id && Math.abs(m.x - mm.x) < 0.1)); ok('merchant relocated + restocked; visible on entering interest range');
// Temporary-zone extraction
resetHull(E); const zn = W.zones[0]; E.x = zn.x; E.z = zn.z; E.speed = 0; E.sail = 0; E.purse = 10;
for (const k of Object.keys(E.cargo)) (E.cargo as any)[k] = 0;
steps(0.2);
assert(e.last('snapshot').you.inExtractZone, 'inExtractZone in temp zone');
e.send({ t: 'extract' });
const ee = e.last('voyage_end'); assert.equal(ee.result.outcome, 'extracted'); assert.equal(ee.result.goldBanked, 10); ok('extracted from temporary zone');
// Zone expiry respawns elsewhere
const zOld = { x: zn.x, z: zn.z }; zn.expiresIn = 0.05; steps(0.2); assert(zn.x !== zOld.x || zn.z !== zOld.z); assert(zn.expiresIn > 200); ok('extraction zone respawned');
steps(40);
assert.equal([...W.ships.values()].filter(s => s.isNpc && !s.sinking).length, 5); ok('NPC respawned (5 live)');
console.log('ALL HEADLESS CHECKS PASSED. merchants:', W.merchants.length, 'radius', MERCHANT.tradeRadius);

// v2 integration: fixture positions and cargo, but all boarding actions go through validation/routing.
// No gameplay-owned code is patched. Enemy humans provide deterministic, stationary hulls.
for (const ship of [...W.ships.values()]) W.removeShip(ship);
const raider = client('V2Raider'), defender = client('V2Defender');
raider.send({ t: 'choose_faction', faction: 'stormcallers' });
defender.send({ t: 'choose_faction', faction: 'tide_reavers' });
raider.send({ t: 'launch', shipClass: 'light_skiff', npcCrew: 1 });
defender.send({ t: 'launch', shipClass: 'light_skiff', npcCrew: 0 });
const R = W.ships.get(raider.last('voyage_start').shipId)!;
const V = W.ships.get(defender.last('voyage_start').shipId)!;
R.x = 0; R.z = 0; R.heading = 0; R.sail = 0; R.autoFire = false; // assignment checks below: keep crew gunnery from borrowing the bailer
V.x = 9; V.z = 0; V.heading = 0; V.sail = 0; V.cargo.trade_goods = 5;
assert.equal(R.npcCrew, 1); assert.equal(raider.last('profile').profile.gold, LOBBY.startingGold - NPC_CREW.hireCost);
for (const station of ['cannons', 'repair', 'bail', 'fishing']) raider.send({ t: 'assign_npc', station, count: 0 });
raider.send({ t: 'assign_npc', station: 'bail', count: 1 }); steps(0.2);
assert.equal(raider.last('snapshot').you.ship.npcAssignments.bail, 1); ok('v2 NPC hire/charge/assignment');
raider.send({ t: 'jump_overboard' }); steps(0.2);
const rid = raider.last('welcome').playerId;
assert.equal(raider.last('snapshot').you.swimmer.phase, 'swimming');
const swimX = W.swimmers.get(rid)!.state.x;
raider.send({ t: 'swim', dx: 1, dz: 0 }); steps(0.7);
assert(W.swimmers.get(rid)!.state.x > swimX);
raider.send({ t: 'swim', dx: 0, dz: 0 });
assert(raider.last('snapshot').you.swimmer.canClimb);
raider.send({ t: 'climb' }); steps(3.5);
assert.equal(raider.last('snapshot').you.swimmer.phase, 'boarding'); ok('v2 jump/swim/climb/board');
raider.send({ t: 'board_action', action: { kind: 'steal', cargo: 'trade_goods' } }); steps(2.2);
raider.send({ t: 'board_action', action: null });
assert(W.swimmers.get(rid)!.state.carried.trade_goods >= 2);
assert(raider.events().some(e => e.e === 'cargo_stolen' && e.byPlayerId === rid)); ok('v2 timed steal transfers cargo');
raider.send({ t: 'board_action', action: { kind: 'plant', effect: 'slow' } }); steps(5.3);
raider.send({ t: 'board_action', action: null });
assert.equal(V.sabotage.length, 1); assert(V.sabotage[0].remainingSec > 20);
assert(raider.events().some(e => e.e === 'sabotage_planted')); ok('v2 Stormcaller sabotage planted');
// Seed the profile just below a threshold, then earn XP through a real timed inspection.
const rp = game.store.get(rid)!; rp.xp = 59;
raider.send({ t: 'board_action', action: { kind: 'inspect' } }); steps(3.3);
raider.send({ t: 'board_action', action: null });
assert(rp.xp >= 60); assert(raider.events().some(e => e.e === 'level_up' && e.playerId === rid && e.skill === null));
assert(raider.last('snapshot').you.inspected?.shipId === V.id); ok('v2 real boarding XP emits player level_up and inspection');
defender.send({ t: 'set_station', station: 'repair' }); steps(DECK.travelCapSec + 3.3); // v4 Phase C: walk helm → repair first
assert.equal(V.sabotage.length, 0);
assert(defender.events().some(e => e.e === 'sabotage_cleared')); ok('v2 defender repair clears sabotage');
raider.send({ t: 'return_to_ship' }); steps(5);
assert(!W.swimmers.has(rid)); assert(R.cargo.trade_goods >= 2); ok('v2 return deposits stolen cargo');
console.log('ALL V2 SCENARIOS PASSED');

// v4 (Ship spec §6.1): a cannon hit opens a PUBLIC, positioned hole; sails can tear. Fresh, stationary ships:
// the gunner sits 30 m off the target's port side (target heading 0 → port is +x), so every hole must be on 'port'.
for (const ship of [...W.ships.values()]) W.removeShip(ship);
const gunner = client('V4Gunner'), target = client('V4Target');
gunner.send({ t: 'choose_faction', faction: 'ember_fleet' });
target.send({ t: 'choose_faction', faction: 'saltborn' });
gunner.send({ t: 'launch', shipClass: 'light_skiff' });
target.send({ t: 'launch', shipClass: 'light_skiff' });
const G = W.ships.get(gunner.last('voyage_start').shipId)!, T = W.ships.get(target.last('voyage_start').shipId)!;
G.x = 30; G.z = 0; G.heading = 0; G.sail = 0; G.speed = 0;
T.x = 0; T.z = 0; T.heading = 0; T.sail = 0; T.speed = 0;
let holeHit: any = null, tornHit: any = null;
for (let i = 0; i < 30 && !(holeHit && tornHit); i++) {
  T.hull = T.maxHull; T.waterLevel = 0;
  gunner.send({ t: 'fire', side: 'starboard', aimPitch: 0.02 }); steps(4.5);
  const hits = gunner.events().filter(ev => ev.e === 'hit' && ev.shipId === T.id);
  holeHit ??= hits.find(ev => ev.holeId !== undefined) ?? null;
  tornHit ??= hits.find(ev => ev.sailTorn === true) ?? null;
}
assert(holeHit, 'a hit should open a hole within 30 volleys');
const tPub = gunner.last('snapshot').ships.find((s: any) => s.id === T.id);
const pubHole = tPub.holes.find((h: any) => h.id === holeHit.holeId);
assert(pubHole, 'hole from the hit event is listed in the public ShipPublic.holes');
assert.equal(pubHole.side, 'port');
assert(pubHole.along >= -0.5 && pubHole.along <= 0.5 && pubHole.height >= 0 && pubHole.height <= 1, JSON.stringify(pubHole));
ok(`v4 hit opens public hole ${JSON.stringify(pubHole)}`);
assert(tornHit, 'a hit should tear the sails within 30 volleys');
assert(T.sailDamage > 0 && tPub.sailDamage > 0); ok(`v4 sail torn: sailDamage ${tPub.sailDamage}`);
console.log('ALL V4 SCENARIOS PASSED');

// v4 Phase C (docs/v4-onboard-design.md §5.3): on board — quick-travel timing, leave_station, walking via deck_pos,
// a far claim refused, a claim at the fishing spot accepted, a teleport rejected with a `corr` bump.
for (const ship of [...W.ships.values()]) W.removeShip(ship);
const walker = client('V4Walker'), deckmate = client('V4Deckmate');
walker.send({ t: 'choose_faction', faction: 'saltborn' }); deckmate.send({ t: 'choose_faction', faction: 'saltborn' });
const wid = walker.last('welcome').playerId;
game.store.get(wid)!.ownedShips.push('storm_brig');
walker.send({ t: 'launch', shipClass: 'storm_brig' });
const WS = W.ships.get(walker.last('voyage_start').shipId)!;
WS.x = 0; WS.z = 0; WS.heading = 0; WS.sail = 0; WS.speed = 0;
deckmate.send({ t: 'join_crew', shipId: WS.id });
steps(0.2);
const deckOf = () => walker.last('snapshot').you.deck;
const layout = deckLayoutFor('storm_brig');
assert.equal(deckOf().atPost, true); assert.equal(deckOf().spot, 0); assert.equal(deckOf().arriveIn, 0);
assert.equal(deckmate.last('snapshot').you.deck.atPost, true); ok('captain at post at helm spot 0; joiner at post at once (no travel)');
// Quick-travel (keys 1–5): helm → nearest free cannon spot costs walking time; no fire until arrival.
const helmAt = spotsFor(layout, 'helm')[0];
walker.send({ t: 'set_station', station: 'cannons' }); steps(0.1);
const qt = deckOf();
const gun = spotsFor(layout, 'cannons')[qt.spot];
const expectSec = Math.min(DECK.travelCapSec, Math.hypot(gun.x - helmAt.x, gun.z - helmAt.z) / DECK.walkSpeed);
assert.equal(qt.atPost, false); assert(Math.abs(qt.arriveIn - (expectSec - 0.1)) <= 0.11, `arriveIn ${qt.arriveIn} vs ${expectSec}`);
walker.send({ t: 'fire', side: 'port' });
assert.match(walker.last('error').message, /Man a gun or the helm/);
const ammoBefore = WS.ammo;
steps(expectSec);
assert.equal(deckOf().atPost, true); assert.equal(deckOf().arriveIn, 0);
walker.send({ t: 'fire', side: 'port' }); assert(WS.ammo < ammoBefore);
ok(`quick-travel helm -> cannon spot ${qt.spot}: ${expectSec.toFixed(2)} s, fire refused en route, allowed on arrival`);
// Step off and walk via deck_pos to fishing spot 0.
walker.send({ t: 'leave_station' }); steps(0.1);
assert.equal(deckOf().atPost, false); assert.equal(deckOf().spot, null);
assert.equal(walker.last('snapshot').ships.find((s: any) => s.id === WS.id).crew.find((c: any) => c.id === wid).station, 'idle');
const fishAt = spotsFor(layout, 'fishing')[0];
walker.send({ t: 'set_station', station: 'fishing', spot: 0 });
assert.match(walker.last('error').message, /Too far/); assert.equal(deckOf().atPost, false);
ok('leave_station: walking (public station idle); a far claim is refused with an error');
const corr0 = deckOf().corr;
walker.send({ t: 'deck_pos', x: fishAt.x, z: fishAt.z, yaw: 0 }); steps(0.2); // teleport across the deck
assert.equal(deckOf().corr, corr0 + 1); ok('teleporting deck_pos rejected: corr bumped, server pos kept');
let [px, pz] = deckOf().pos;
for (let i = 0; i < 60; i++) {
  const dx = fishAt.x - px, dz = fishAt.z - pz, d = Math.hypot(dx, dz);
  if (d < 0.05) break;
  const stepLen = Math.min(d, DECK.walkSpeed * 0.2);
  px += (dx / d) * stepLen; pz += (dz / d) * stepLen;
  walker.send({ t: 'deck_pos', x: Math.round(px * 100) / 100, z: Math.round(pz * 100) / 100, yaw: Math.atan2(dx, dz) });
  steps(0.2);
}
assert.equal(deckOf().corr, corr0 + 1, 'walking at walk speed is never rejected');
const pub = walker.last('snapshot').ships.find((s: any) => s.id === WS.id).crew.find((c: any) => c.id === wid);
assert(Math.hypot(pub.pos[0] - fishAt.x, pub.pos[1] - fishAt.z) < 0.1, 'crewmates see the walker at the spot: ' + JSON.stringify(pub.pos));
assert(Math.hypot(deckOf().pos[0] - fishAt.x, deckOf().pos[1] - fishAt.z) <= claimTolFor('storm_brig'));
walker.send({ t: 'set_station', station: 'fishing', spot: 0 }); steps(0.1);
assert.equal(walker.last('snapshot').you.station, 'fishing'); assert.equal(deckOf().atPost, true); assert.equal(deckOf().spot, 0); assert.equal(deckOf().arriveIn, 0);
ok('walked via deck_pos to fishing spot 0 and claimed it (at post at once)');
deckmate.send({ t: 'leave_station' }); steps(0.1);
deckmate.send({ t: 'set_station', station: 'fishing', spot: 0 });
const mateId = deckmate.last('welcome').playerId;
assert(W.events.some(e => e.e === 'station_full' && e.playerId === mateId && e.station === 'fishing'), 'a taken spot is refused with station_full');
assert.equal(deckmate.last('snapshot').you.deck.atPost, false);
ok('a taken spot is refused with station_full');
console.log('ALL V4 ON-BOARD SCENARIOS PASSED');
