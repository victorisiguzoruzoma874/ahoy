# Realistic trees (Update 06)

Every tree of the island layout (`islandLayout().trees`: palm, broadleaf, pine, bush) is drawn from procedurally grown models. Code:
`packages/client/src/world/tree-models.ts` (geometry), `tree-textures.ts` (leaf pictures), `forest.ts` (instancing, detail by distance,
materials), the `bark` / `ringbark` variants in `surface-detail.ts`. Tests: `tree-models.test.ts`. The server is untouched: trunks are the same
solid circles as before, so the trees you walk between are the trees you see.

## What a tree is made of

* **Branches** (`growBroadleaf`, `growPine`, `growPalm`, `growBush`): recursive branching with the pipe-model rule (child thickness follows
  the parent's), limbs that rise then arch, twigs that droop, wandering curved paths, a root flare with buttress lobes at the foot. Pines have a
  leader and whorls of boughs that droop low and turn up high; palms a leaning, swollen-footed trunk and pinnate fronds (a rachis with paired
  leaflets); bushes a clump of arching stems.
* **Leaves**: clusters on the twigs as alpha-tested cards. The leaf pictures are painted on a canvas at run time (a spray of veined leaves for
  broadleaf and bush, needle sprigs for pines), so there is nothing to download. Cards carry normals that point away from the crown's middle,
  and the leaf material keeps that normal on the back of a card, so a canopy shades as one soft volume (light on top, dark inside, never black
  underneath). Leaves inside the crown are darker (baked occlusion). Fill cards, half of them clumped round limb ends, make a full silhouette
  with gaps between lobes.
* **Bark**: vertex colour per tube plus a fragment-shader pass (`bark`: furrows and ridges that wander and split, with a matching bump; `ringbark`
  for palms: a narrow dark groove under each leaf scar over fibrous grain).
* **Fruit**: red apples, oranges or yellow pears on the three broadleaf variants, coconuts under the palm crown, cones on the pines, red or dark
  blue berries on bushes (one bush variant is plain). Fruit is its own geometry; the forest gives it to a stable 60-90 % of the trees
  (`FRUIT_CHANCE`), so not every tree bears.

Three variants per kind (different branching, spread, height and fruit) are spread over the trees by a hash of their position, and a tree's tint
and size still vary as before.

## Detail by distance

The budget (`docs/GRAPHICS-BUDGET.md`) is 250 k / 600 k / 1.2 M triangles per frame, so a forest of ~1,600 trees cannot all be rich. Each tree
exists in three tiers and is drawn in the one that matches its distance to the camera (`populateLod`, `LOD_RADII`; `ForestView.setViewer` is
called every frame by `IslandLayer.update`, instances are reassigned only after the camera has moved 3 m):

| Tier | Approx. triangles (broadleaf / pine / palm / bush) | Used within (high / medium / low quality) |
| --- | --- | --- |
| full | 9.4 k / 4.6 k / 2.8 k / 2.3 k | 24 m / 12 m / never |
| mid | 2.2 k / 1.5 k / 0.9 k / 0.9 k | 75 m / 48 m / 24 m |
| light | 0.36 k / 0.13 k / 0.28 k / 0.19 k | everywhere else, and islands seen from afar (`setFar`) |

In Node (tests, the server) and when the model set is not supplied, the old code-built shapes are used, so the forest tests stay deterministic.

## Looking at them

`?treelab=1` shows the models on a meadow without an island (`kind=all|palm|broadleaf|pine|bush`, `v=0..2`, `tier=full|mid|low`, `d=` camera
distance in tree heights, `side=`, `up=`). `?island=<id>&view=tree&kind=pine&n=0` stands next to a real tree on a real island.

## Known limits

* The first island built in a browser pays ~100 ms to create the 36 models (they are cached and shared by every island).
* Leaf pictures use mipmapped alpha testing, so very thin foliage can thin out slightly at long range (the light tier uses big cards to hold its mass).
* The old Blender `trees.glb` is no longer loaded by the forest (the loader and its tests remain in `env-models.ts`).
