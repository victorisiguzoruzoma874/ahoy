# Island caves (Development Update 01)

Every island has at least one cave you can walk into; larger islands have two. Code: `packages/shared/src/caves.ts` (rules, geometry,
placement, treasure, wildlife), `packages/client/src/world/caves.ts` (rendering), the `stepCaveWalker` call in
`packages/server/src/world/swimmers.ts`, tests in `packages/server/src/caves.test.ts` and `packages/shared/src/caves.test.ts` (mouth size, variety, walk-in) and `client/src/world/cave-geometry.test.ts`, in-game check in `scripts/cave-e2e.ts`.

| Island | Caves |
|---|---|
| Saltborn Cay | Tidewatch Hollow (holds the Old Rusty Sword), Smugglers' Grotto |
| Sleeper's Isle | Hollow of Echoes, Drowned Vault |
| Lone Palm | Coral Hollow |
| Rumour Rock | Whisper Cave, Goat Den |
| Crescent Bay | Turtle Grotto, Pearl Divers' Cave |

## How it works

The island ground is a single-height surface (`groundY`), so a tunnel cannot be carved into a hillside. Each cave is two parts:

* **Entrance** — a large opening in a rock outcrop (a flat pad to stand on, a recess you walk along, a darkened back).
  Entrances are *searched* on the generated ground (dry, flat step, hill rising behind, clear of villages, POIs and each other),
  never hard-coded, and vary in how hidden they are (boulders, a leaning slab, ferns). Collision circles keep you out of the rock.
  **Every cave has its own mouth** (`CaveDef.mouth`, from `mouthFor` in shared `caves.ts`, deterministic from the cave's seed):
  one of four styles (round `arch`, tall narrow `fissure`, wide low `overhang`, leaning `aframe`), 4-12 m wide and 4-11 m tall, 8-12.5 m
  deep, with a skewed apex, its own rock thickness and its own face of fractured rocks (jamb buttresses, lintel, the mass behind, flank
  outcrops, boulders that hide it more or less, rubble). The pad, the walls' collision circles, the enter circle and the first two
  interior chambers all follow the mouth's size.
* **Interior** — a detached space in a row along the south edge of the sea (z ≈ -1128). Walking to the end of the recess crosses
  into it (screen fades); walking back to the interior's mouth returns you to the island. There is no new player state:
  `caveAt(x, z)` says which interior you are in, because interiors have their own strip of the map.

An interior is a graph of chambers and passages. One depth function (`caveDepth`) gives server collision, the floor height
(`caveFloorY`), the roof (`caveRoofY`) and the client mesh, so the picture and the rules cannot disagree. Four layouts (winding, fork,
grotto, crevice) with uneven floors, varied roof height, pools, glowing moss and lanterns.
The cave stays readable: ambient light, a torch that follows you, a daylight glow at the mouth, lanterns. The camera is kept inside the open space.

## Look (Update 05)

Outside (`client/src/world/cave-geometry.ts`, `caves.ts`): the tunnel is a swept, noise-displaced arch (superellipse profile, wandering,
lowering into the hill, dark with depth) wrapped in a thick lumpy skin that sinks into the ground, closed behind. The face is the island's own
fractured rocks (`rock-geometry.ts`: crag / boulder / rock / pebble, three variants each, instanced) under the procedural rock texture
(`surface-detail.ts`: grain, pits, cracks, bump). Moss and lichen sit on up-facing faces, soil and damp at the foot. At the lip: stalactite fangs,
hanging roots, ferns. Everything is vertex-coloured (occlusion, depth darkness), so there are no textures to download.

Inside: the shell is a fine displaced grid (0.75 / 0.55 / 0.45 m by quality) with lumps and ledges where the floor climbs the walls (the floor
under your feet stays within 5 cm of the walk height), a stepped roof, strata bands, mineral veins, pale flowstone streaks, silt, algae and
darkness by the water, occlusion in the corners, the same rock shader. Formations are real speleothems (ribbed, tapering, banded, three shapes
each), wall-hugging columns where floor and roof are close, fractured boulders swelling out of the walls, rubble, and a ring of stones round
each pool. Roofs are 3.6-9 m high (taller over wide chambers).

## Treasure and the sword

Chests, crates and barrels are ordinary `Container`s searched through the existing `search_container` message (`quests.ts`), so gold goes to
the profile and items to `LandProgress`, once per player. Nothing sits at the mouth; the rich chests are in the deepest chambers.
The **Old Rusty Sword** (`old_rusty_sword`, the found weapon from the combat work) lies in the deepest nook of Tidewatch Hollow
(`SWORD_CAVE_ID`), on a slab ringed with stones, with a dropped lantern and bones as clues. It is the only copy.

## Trainer hint

Kest Ironhand (`dlg_blade_hand`) has a choice "Any spare blade lying about?" that leads to a hint about an old cave on the island. It
disappears once you own the sword. It uses the normal dialogue engine; no new system.

## Wildlife

Bats (fly, scatter when you come close) and crabs (scuttle, flee) are client-side ambience from deterministic poses (`creaturePose`).
Snakes are real `snake` combat enemies spawned at `caveSnakes()` homes by `armWildlife()` in `server/island-mod.ts`.

## Known limits

* The first entry into a cave builds its mesh (a short hitch on slow machines).
* Interiors share a strip of open sea; a ship sailing exactly through it would overlap a cave-walker's coordinates (nothing happens, they do not interact).
* The older kind `'cave'` POIs in `island-pois.ts` still exist until the terrain work removes them; cave placement keeps clear of them.
