# Island terrain, rocks and vegetation (Development Update 02)

All of it is deterministic shared code, so the server's collision and the client's picture agree.

| What | Where | Notes |
|---|---|---|
| Uneven ground | `shared/src/islands.ts` `landDetail()` (added inside `groundNear`) | Rolling ground, low ridges, rocky mounds (up to ~1.9 m) and shallow dips (down to ~0.7 m). Land only: fades to 0 between 0.82 and 0.96 of the shoreline, so the waterline, beach slope, wade rules and island shapes are unchanged. Steepest added slope ~0.4 (tested). |
| Rocks | `shared/src/island-scatter.ts` `scatterRocks()` | Four classes: pebble, stone, rock, boulder. Rocky and open stretches of coast, formations on steep/high ground and on mounds, stones in drifts on open ground, a ring of buttress rocks round every cave and cliff with the front left open. Rocks are partly sunk into the ground. Only rock/boulder (r >= 0.85) are solid. |
| Rock collision | `settlements.ts` `pushOutOfStructures()` | Solid rocks are circles (`rockSolidR` = 0.78 r), pushed out of like tree trunks. Pebbles and stones never block. |
| Vegetation | `settlements.ts` `growForest()` | Jungle stands (ragged edge, dense), groves, short rows of shore palms, solitary trees in open ground, bush thickets, and understory bushes at tree roots, rock feet and cave mouths. Open meadow is left between. Trees have a height and a girth/canopy scale (`Tree.w`). |
| Ground colour | `client/world/islands.ts` `terrainColor(..., ex)`; `tools/blender/make_island.py` `colour()` | Dry-grass and lush patches, bare soil, mud in hollows (`landDetail < 0`), bare stone on mounds, gravel round rocks (`gravelField`). Smooth masks, no hard boundaries. |
| Drawing | `client/world/islands.ts` `rockInstances()` | Every rock is an instance of one of three shared lumpy shapes: 3 draw calls per island, over the procedural terrain and over a Blender model alike. |
| Blender islands | `tools/blender/export_world_data.ts`, `make_island.py` | The GLB terrain carries the new heights and colours. The model has no boulders of its own any more (the game draws the layout's rocks); outcrops and shore stones remain as decoration. |

## Development Update 04: larger islands and the landscape layer

| What | Where | Notes |
|---|---|---|
| Island size | `shared/src/islands.ts` `ISLANDS`, `ISLAND_SCALE` (2.0) | Twice the land of Update 02, re-spaced (≥ 149 m of sea between any two). Reefs keep their width in metres (`SEA_SCALE`); sea sites (chests, campaign places) keep their distance from shore and their depth. |
| Hills and coves | `landHills()` (inside `groundNear`), second octave in `shoreRadius()` | Rolling hills, a rounded ridge and basins up to ~20 % of the peak inland (fades out from 0.62 to 0.9 of the shoreline); coves and headlands on the coast. Slopes stay walkable (< 0.3, tested). |
| Ground cover masks | `client/world/islands.ts` `terrainColor(..., masks)`, `TerrainGrid` (`geometry.userData.grid`) | The colouring reports how much sand, dry grass, lush grass, soil, mud, stone and gravel it painted; the grid keeps them per vertex. `gridHeight()` is the height of the DRAWN triangle, so everything planted on the ground sits on what you see. |
| Grass | `client/world/grass.ts` `GrassField` | Instanced alpha-cut blade clumps (2-3 crossed cards, 4 tris each) in 32 m cells built round the camera, a couple per frame. Grows where the masks say grass, in clusters with gaps (two noise scales), thick and thin stretches, mostly short with tall tufts in dry/open ground; colour from fresh to dark, yellow and dry green, blended with the ground beneath. Kept off paths, buildings, sites and plazas. Each clump has a random rank: the CPU draws the share its cell's distance needs and the vertex shader shrinks clumps whose rank is above the share at their own distance (no popping). Wind sway; parts round the walker. Quality: `GRASS_QUALITY` (low 30 m, medium 50 m, high 72 m). |
| Ground litter | `client/world/litter.ts` `LitterView` | Ferns, shrubs, fallen branches and logs, part-buried stones, leaf litter under broadleaves, driftwood on the dry beach. Chosen from the ground (woods, open grass, rocky ground, sand) and kept off paths, buildings, sites, rocks and trunks. One InstancedMesh per kind (7 draw calls per island), faded out past `LITTER_FAR` in the vertex shader. Visual only. |
| Tree detail | `client/world/forest.ts` `ForestView.setFar()`, `islands.ts` `FOREST_FAR` | Islands seen from more than 320 m off their shore draw the low-detail tree models; every kind/variant mesh has bounds, so forests off screen are culled. |
| Mountains | `client/world/backdrop.ts` | Six large ridged mountain ranges (260-520 m high) beyond the horizon islands, forest-to-cliff colouring, atmospheric perspective (bases sink into the haze, distant slopes cool). |
| Crags | `shared/src/island-scatter.ts` `scatterRocks()` pass 0, class `crag` | Small rocky mountains: 2-4 tors per island (6-13 m high, 1.3-2.1x as tall as wide) on the high, gently sloping ground, ≥ 55 m apart and well clear of villages, trails and sites, each with a skirt of fallen boulders. Solid (walkers go round). |
| Rock shapes | `client/world/rock-geometry.ts` `realisticRock()` | Subdivided icosphere, sliced by random fracture planes (flat broken faces, sharp edges), roughened with 3D noise, bedded strata on the sides, vertical joints on crags. Vertex colours carry the shape's own crevice darkening, veins and lichen/moss on the faces that look up. Four size tiers × three variants (pebbles 80 tris, rocks 320, boulders 1280, crags 5120). Boulders and crags cast shadows; every rock mesh is frustum culled. |
| Surface texture | `client/world/surface-detail.ts` `applySurfaceDetail()` | Procedural detail in the fragment shader from the world position (no texture, no tiling, no stretching on slopes). Ground: grain and clods, round pebble specks, layered bands on steep faces, a gentle large-scale tonal drift. Rock: mineral grain, pitting, fine anti-aliased cracks. Both add a matching bump, so the light sees the unevenness. Fades out by `DETAIL_FAR` (low 45 m, medium 90 m, high 140 m); low quality uses 2 noise octaves. |
| Sunset | `client/world/atmosphere-look.ts` | Golden-hour key (0.73) and a warmer sunset key (0.764): orange horizon, pink and violet sky, orange key light, violet shade. |

The Blender island GLBs were retired with the expansion: the terrain is code-built (`buildTerrain`).

### Checking it in the game

`npx tsx scripts/landscape-e2e.ts [outDir] [--islands=id,id] [--quality=low|medium|high] [--times=0.5,0.764]` starts the real
server, Vite and headless Chrome, takes deck views at each time of day, then walks a player across every island (server
movement and collision) with a screenshot and the frame's triangles / draw calls per leg, and checks every sea creature is
over water. `CHROME_PATH` points it at a Chromium binary if Playwright's default is not installed.

## Regenerating the island models (retired)

Needed whenever `groundY` changes (the game refuses a model whose ground is not within 5 cm of `groundY`):

```
npx tsx tools/blender/export_world_data.ts
blender -b -P tools/blender/make_island.py -- --island all        # or: pip install bpy==5.3.1 and run the script with python
```

## Tests

`client/world/grass.test.ts` covers the grass (density, short-grass share, clustering, colour range, keep-outs,
distance falloff), the litter (every kind, beach-only driftwood, keep-outs, lighter on low) and sea life staying in water.
`shared/src/island-scatter.test.ts` covers the terrain (shore untouched, gentle slopes, real bumps and dips), the rocks
(on land, off buildings and trails, all sizes, only big ones solid, cave fronts open, collision) and the vegetation
(clumped, open ground between, size variety, clear of rocks). `scripts/env-models.test.ts` checks every GLB still sits on `groundY`.
