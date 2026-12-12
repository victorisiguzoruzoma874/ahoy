// AHOY island points of interest (spec §2). Each island has its own set of coves, ruins, wreckage, camps, lookouts, caves,
// cliffs and resource areas in the interior and on the coast that the island expansion (ISLAND_SCALE) opened up. Pure and
// deterministic like settlements.ts: the sites are SEARCHED on the generated ground (flat / high / coastal as each needs),
// away from settlements, the pier and the biome zones, so nothing is hard-coded to a coordinate that terrain tuning could
// invalidate. The server uses `solids` to keep walkers out of the stonework; the client draws `parts` (world/poi-props.ts);
// missions look places up with poiById() (id + x/z), so they point at real locations.

import { groundY, hash, shoreRadius, type IslandDef } from './islands.js';
import { ZONE_OFFSETS } from './islands-mod/biomes.js';
import type { Settlement } from './settlements.js';

export type PoiKind = 'ruin' | 'graves' | 'wreckage' | 'camp' | 'lookout' | 'cave' | 'cliff' | 'cove' | 'resource' | 'ridge';

/** One piece of scenery, in WORLD coordinates (y is the height of its base above the sea). */
export interface PoiPart {
  shape: 'box' | 'cyl' | 'cone' | 'rock';
  x: number; y: number; z: number;
  /** Size: box = width/height/depth; cyl & cone = diameter (x,z) and height (y); rock = a lumpy ellipsoid. */
  sx: number; sy: number; sz: number;
  yaw: number;
  /** Lean (radians) about the part's own X axis: wreck ribs, fallen pillars. */
  tilt?: number;
  color: string;
  /** Walkers cannot pass through it (also listed in Poi.solids). */
  solid?: boolean;
}

export interface Poi {
  id: string;
  islandId: string;
  kind: PoiKind;
  name: string;
  /** Shown in the journal / map and read by missions for flavour. */
  blurb: string;
  x: number; z: number; y: number;
  /** Cleared radius (m): no trees grow here and missions can use it as an objective radius. */
  radius: number;
  /** Direction the site faces (radians, (sin yaw, cos yaw)). */
  yaw: number;
  parts: PoiPart[];
  /** Collision circles for the solid parts. */
  solids: { x: number; z: number; r: number }[];
}

interface Spec {
  key: string; kind: PoiKind; name: string; blurb: string;
  /** A variant of the kind's scenery (the haunted island's gallows, stone ring and bare wreck). */
  look?: 'gallows' | 'ring' | 'skeleton';
  /** Distance from the island centre as a fraction of the shoreline. */
  rel: [number, number];
  /** Acceptable ground height (m above the sea). Defaults to dry land away from the beach. */
  y?: [number, number];
  /** What the site wants of the ground. */
  prefer: 'high' | 'flat' | 'coast' | 'steep';
  radius: number;
  /** Optional compass window (radians from +X). */
  angle?: [number, number];
}

// Each island gets its own set, so no two feel alike.
const SPECS: Record<string, Spec[]> = {
  saltborn_cay: [
    { key: 'saltpans', kind: 'resource', name: 'Brine Pans', blurb: 'Shallow clay pans where the Saltborn rake white salt in the dry months.', rel: [0.55, 0.92], y: [0.9, 4.5], prefer: 'flat', radius: 12 },
    { key: 'gull_overlook', kind: 'lookout', name: 'Gull Rock Overlook', blurb: 'A stilted lookout on the cay\'s high dunes. You can see every sail from here.', rel: [0.05, 0.4], prefer: 'high', radius: 8 },
    { key: 'driftline', kind: 'wreckage', name: 'Driftline Wreckage', blurb: 'A merchantman\'s ribs, half buried in the tideline. Someone has stripped her already.', rel: [0.78, 0.94], y: [0.8, 2.4], prefer: 'coast', radius: 11 },
    { key: 'forager_hollow', kind: 'camp', name: 'Forager\'s Hollow', blurb: 'A windbreak camp the Saltborn use between voyages. The fire is still warm.', rel: [0.3, 0.65], prefer: 'flat', radius: 9 },
    { key: 'dune_cave', kind: 'cave', name: 'Tidewatch Hollow', blurb: 'A low cave in the dune rock. Bootprints go in; fewer come out.', rel: [0.15, 0.85], prefer: 'steep', radius: 8 },
  ],
  sleepers_isle: [
    { key: 'barrow', kind: 'graves', name: 'Bearers\' Barrow', blurb: 'Rows of weathered markers for the earlier bearers. None of the names are finished.', rel: [0.2, 0.55], prefer: 'flat', radius: 13 },
    { key: 'chapel', kind: 'ruin', name: 'Drowned Chapel', blurb: 'A chapel the tide never quite reached, and never quite left alone.', rel: [0.4, 0.7], prefer: 'flat', radius: 12 },
    { key: 'hushfall_crags', kind: 'cliff', name: 'Hushfall Crags', blurb: 'Grey rock faces above the plain. Somewhere behind them the water never stops falling.', rel: [0.3, 0.7], prefer: 'steep', radius: 12 },
    { key: 'mourners_cairn', kind: 'lookout', name: 'Mourner\'s Cairn', blurb: 'A cairn of grey stones on the highest ground, built one stone per lost bearer.', rel: [0.05, 0.4], prefer: 'high', radius: 8 },
    { key: 'still_cove', kind: 'cove', name: 'Still Cove', blurb: 'A cove of glassy water. Nothing washes up here that was not left.', rel: [0.82, 0.96], y: [0.8, 2.4], prefer: 'coast', radius: 11 },
    { key: 'lantern_wreck', kind: 'wreckage', name: 'Wreck of the Lantern', blurb: 'A small brig that ran aground in the calm. Her lantern was lit when they found her.', rel: [0.78, 0.94], y: [0.8, 2.4], prefer: 'coast', radius: 11 },
  ],
  lone_palm: [
    { key: 'coral_cove', kind: 'cove', name: 'Coral Cove', blurb: 'A pocket of pale sand behind the reef, with a rowboat pulled up on it.', rel: [0.82, 0.96], y: [0.8, 2.4], prefer: 'coast', radius: 10 },
    { key: 'shell_midden', kind: 'resource', name: 'Shell Midden', blurb: 'Generations of shellers have piled their leavings here. Pearls turn up now and then.', rel: [0.5, 0.82], y: [1.0, 3.5], prefer: 'flat', radius: 9 },
    { key: 'castaway_camp', kind: 'camp', name: 'Castaway Camp', blurb: 'A lean-to, a fire ring and a tally of days scratched on a post. The last mark is recent.', rel: [0.3, 0.65], prefer: 'flat', radius: 8 },
    { key: 'palm_lookout', kind: 'lookout', name: 'Crown Lookout', blurb: 'A platform lashed around the island\'s tallest palm.', rel: [0.0, 0.35], prefer: 'high', radius: 7 },
  ],
  rumour_rock: [
    { key: 'goat_ridge', kind: 'ridge', name: 'Goat Ridge', blurb: 'A line of standing stones along the spine of the rock, set by someone who wanted to be heard.', rel: [0.25, 0.55], prefer: 'high', radius: 11 },
    { key: 'whisper_cave', kind: 'cave', name: 'Whisper Cave', blurb: 'The Gullet swear the voices start here.', rel: [0.35, 0.75], prefer: 'steep', radius: 8 },
    { key: 'summit_perch', kind: 'lookout', name: 'Summit Perch', blurb: 'A windblown ledge on the summit, where the key can be heard.', rel: [0.0, 0.2], prefer: 'high', radius: 7 },
    { key: 'windcut_cliffs', kind: 'cliff', name: 'Windcut Cliffs', blurb: 'Sheer faces of dark rock. Gulls nest on every ledge.', rel: [0.5, 0.8], prefer: 'steep', radius: 12 },
    { key: 'old_beacon', kind: 'ruin', name: 'Old Beacon Ruins', blurb: 'The footings of a signal beacon, long dark.', rel: [0.3, 0.6], prefer: 'flat', radius: 10 },
    { key: 'hermit_camp', kind: 'camp', name: 'Hermit\'s Camp', blurb: 'A tidy camp under an overhang. Whoever lives here listens more than they talk.', rel: [0.4, 0.75], prefer: 'flat', radius: 8 },
    // The haunting: the dead of Whisper Steps, and the things that were done to them.
    { key: 'unnamed_field', kind: 'graves', name: 'The Unnamed Field', blurb: 'Rows of weathered markers on the hillside, every name worn smooth. There are more markers than there were ever crews.', rel: [0.3, 0.62], prefer: 'flat', radius: 12 },
    { key: 'hangmans_rise', kind: 'ruin', look: 'gallows', name: 'Hangman\'s Rise', blurb: 'A gallows on the open hill, its rope still turning though there is no wind to turn it.', rel: [0.45, 0.8], prefer: 'high', radius: 8 },
    { key: 'listening_ring', kind: 'ruin', look: 'ring', name: 'The Listening Ring', blurb: 'Standing stones leaning inward as if to hear something in the middle. Nothing grows inside the circle.', rel: [0.2, 0.55], prefer: 'flat', radius: 10 },
    { key: 'bone_hull', kind: 'wreckage', look: 'skeleton', name: 'The Bone Hull', blurb: 'The ribs of a ship picked clean, still pointing at the harbour she never reached.', rel: [0.7, 1.0], y: [0.7, 3.0], prefer: 'coast', radius: 11 },
  ],
  crescent_bay: [
    { key: 'turtle_beach', kind: 'resource', name: 'Turtle Nesting Beach', blurb: 'Scooped nests above the tideline. Give them room.', rel: [0.8, 0.95], y: [0.8, 2.2], prefer: 'coast', radius: 12 },
    { key: 'smugglers_wreck', kind: 'wreckage', name: 'Smugglers\' Wreck', blurb: 'A lugger run onto the rocks to dodge the Ember Fleet. Her hold was emptied in a hurry.', rel: [0.78, 0.94], y: [0.8, 2.4], prefer: 'coast', radius: 11 },
    { key: 'divers_camp', kind: 'camp', name: 'Pearl Divers\' Camp', blurb: 'Drying lines, net floats and a rack of oyster knives.', rel: [0.3, 0.65], prefer: 'flat', radius: 9 },
    { key: 'hidden_lagoon', kind: 'cove', name: 'Hidden Lagoon', blurb: 'A cove screened by palms. Easy to sail past.', rel: [0.82, 0.96], y: [0.8, 2.4], prefer: 'coast', radius: 10 },
    { key: 'sentry_point', kind: 'lookout', name: 'Sentry Point', blurb: 'A lookout platform with a good view of the reef and the open sea.', rel: [0.05, 0.4], prefer: 'high', radius: 8 },
    { key: 'salt_works', kind: 'ruin', name: 'Ruined Salt Works', blurb: 'Brick evaporation beds, long abandoned.', rel: [0.4, 0.7], prefer: 'flat', radius: 11 },
  ],
};

const TAU = Math.PI * 2;
const dist = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);

/** How much higher the inland ground is since the landscape overhaul (peaks ×1.6 and rolling hills). */
const POI_HEIGHT_GROWTH = 1.6;

function roughness(x: number, z: number, r: number): { dev: number; min: number } {
  const y0 = groundY(x, z);
  let dev = 0, min = y0;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU, g = groundY(x + Math.cos(a) * r, z + Math.sin(a) * r);
    dev = Math.max(dev, Math.abs(g - y0)); min = Math.min(min, g);
  }
  return { dev, min };
}

const COL = {
  stone: '#8b857a', stoneDark: '#615b52', moss: '#5f7a4a', wood: '#7a5a3a', woodDark: '#4e3a26', sand: '#e6d3a1', white: '#efece0',
  canvas: '#c9b98f', red: '#9c3b2e', teal: '#4f8f8a', black: '#15130f', coal: '#3a352f', salt: '#f3f1e8', clay: '#b7855a',
};

/** The scenery of one site: pure, deterministic, local layout rotated by the site's yaw. */
function buildParts(p: { kind: PoiKind; x: number; z: number; yaw: number; radius: number; seed: number; look?: Spec['look'] }): PoiPart[] {
  const out: PoiPart[] = [];
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const h = (i: number, salt: number): number => hash(i, salt, p.seed);
  /** local (u across, v forward) -> world */
  const at = (u: number, v: number) => ({ x: p.x + u * c + v * s, z: p.z - u * s + v * c });
  const add = (shape: PoiPart['shape'], u: number, v: number, sx: number, sy: number, sz: number, color: string, extra: { yaw?: number; tilt?: number; solid?: boolean; lift?: number } = {}) => {
    const w = at(u, v);
    const part: PoiPart = { shape, x: w.x, z: w.z, y: groundY(w.x, w.z) - 0.15 + (extra.lift ?? 0), sx, sy, sz, yaw: p.yaw + (extra.yaw ?? 0), color };
    if (extra.tilt !== undefined) part.tilt = extra.tilt;
    if (extra.solid) part.solid = true;
    out.push(part);
  };
  const R = p.radius;
  switch (p.kind) {
    case 'ruin': {
      if (p.look === 'gallows') {
        // Two posts and a crossbeam on a plank platform, a noose and a toppled stool.
        add('box', 0, 0, 3.4, 0.5, 2.6, COL.woodDark);
        for (const sx of [-1, 1]) add('cyl', sx * 1.3, 0, 0.32, 4.6, 0.32, COL.woodDark, { solid: true, lift: 0.4 });
        add('box', 0, 0, 3.2, 0.3, 0.3, COL.woodDark, { lift: 4.7 });
        add('cyl', 0.2, 0, 0.07, 1.7, 0.07, COL.canvas, { lift: 3.0 });
        add('cyl', 0.2, 0, 0.5, 0.12, 0.5, COL.canvas, { lift: 2.9 });
        add('box', 2.2, 1.6, 0.6, 0.5, 0.6, COL.wood, { tilt: 1.3, yaw: 0.7 });
        add('box', 0, -2.4, 1.2, 0.7, 0.3, COL.stoneDark, { yaw: 0.2 });
        break;
      }
      if (p.look === 'ring') {
        // Stones leaning inward round a bare circle, one fallen, a flat slab in the middle.
        const n = 9;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + (h(i, 1) - 0.5) * 0.2, rr = R * 0.42;
          const fallen = i === 3;
          add('box', Math.cos(a) * rr, Math.sin(a) * rr, 0.9 + h(i, 2) * 0.5, fallen ? 0.7 : 2.0 + h(i, 3) * 1.6, 0.6, i % 2 ? COL.stone : COL.stoneDark, { yaw: -a, tilt: fallen ? 1.35 : 0.14 + h(i, 4) * 0.12, solid: !fallen });
        }
        add('box', 0, 0, 1.8, 0.35, 1.1, COL.stoneDark, {});
        break;
      }
      // Broken walls round a square with a pillar at each corner, and rubble inside.
      const half = R * 0.45;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU, u = Math.cos(a) * half, v = Math.sin(a) * half;
        const alongU = i % 2 === 0;
        add('box', u, v, alongU ? 0.9 : half * 1.5, 1.2 + h(i, 1) * 2.2, alongU ? half * 1.5 : 0.9, i % 2 ? COL.stone : COL.stoneDark, { solid: true });
        add('cyl', u + (alongU ? 0 : half * 0.75), v + (alongU ? half * 0.75 : 0), 1.1, 2.6 + h(i, 2) * 2, 1.1, COL.stone, { solid: true });
      }
      for (let i = 0; i < 7; i++) add('rock', (h(i, 3) - 0.5) * R * 0.8, (h(i, 4) - 0.5) * R * 0.8, 0.8 + h(i, 5), 0.5 + h(i, 6) * 0.4, 0.8 + h(i, 7), i % 2 ? COL.stone : COL.moss);
      break;
    }
    case 'graves': {
      for (let row = 0; row < 3; row++) for (let i = 0; i < 5; i++) {
        const u = (i - 2) * 2.4 + (h(row * 5 + i, 1) - 0.5) * 0.5, v = (row - 1) * 3 + (h(row * 5 + i, 2) - 0.5) * 0.4;
        add('box', u, v, 0.7, 0.9 + h(row * 5 + i, 3) * 0.7, 0.18, COL.stone, { yaw: (h(row * 5 + i, 4) - 0.5) * 0.3, tilt: (h(row * 5 + i, 5) - 0.5) * 0.25 });
      }
      add('box', 0, R * 0.55, 1.6, 2.4, 0.5, COL.stoneDark, { solid: true });
      add('cyl', R * 0.55, R * 0.3, 0.9, 3, 0.9, COL.stoneDark, { solid: true });
      break;
    }
    case 'wreckage': {
      if (p.look === 'skeleton') {
        // Bare ribs and a long keel, a snapped mast and nothing else: the ship has been picked clean.
        add('box', 0, 0, 0.6, 0.5, R * 1.7, COL.woodDark, { tilt: 0.05 });
        for (let i = 0; i < 11; i++) {
          const v = (i - 5) * (R * 0.15), side = i % 2 ? 1 : -1, hh = 3.8 - Math.abs(i - 5) * 0.5 - h(i, 1) * 0.6;
          add('box', side * 1.5, v, 0.3, Math.max(1, hh), 0.4, i % 3 ? COL.wood : COL.woodDark, { yaw: side * 0.1, tilt: side * (0.45 + h(i, 2) * 0.2) });
          if (i % 2 === 0) add('box', -side * 1.5, v + 0.7, 0.3, Math.max(0.8, hh * 0.6), 0.4, COL.woodDark, { yaw: -side * 0.1, tilt: -side * 0.55 });
        }
        add('cyl', 0.4, R * 0.35, 0.5, 5.2, 0.5, COL.woodDark, { tilt: 0.25 });
        add('cyl', 2.6, -R * 0.2, 0.4, R * 0.7, 0.4, COL.wood, { tilt: 1.45, yaw: 0.4 });
        break;
      }
      // A beached hull: keel, ribs fanning out, a mast lying across, barrels and crates.
      add('box', 0, 0, 0.7, 0.6, R * 1.3, COL.woodDark, { tilt: 0.08 });
      for (let i = 0; i < 7; i++) {
        const v = (i - 3) * (R * 0.17), side = i % 2 ? 1 : -1;
        add('box', side * 1.6, v, 0.35, 3.2 - Math.abs(i - 3) * 0.35, 0.5, COL.wood, { yaw: side * 0.15, tilt: side * 0.5 });
      }
      add('cyl', 3.2, 1, 0.5, R * 0.9, 0.5, COL.wood, { tilt: 1.4, yaw: 0.5 });
      add('cyl', -3.4, -R * 0.4, 0.9, 1.1, 0.9, COL.woodDark, { solid: true });
      add('box', 2.6, -R * 0.5, 1.2, 1, 1.2, COL.wood, { solid: true });
      add('box', -2.2, R * 0.55, 1.0, 0.8, 1.0, COL.clay, { yaw: 0.6 });
      break;
    }
    case 'camp': {
      add('cone', -R * 0.35, 0, 3.6, 2.3, 3.6, COL.canvas, { solid: true });
      add('cyl', R * 0.15, R * 0.25, 1.2, 0.2, 1.2, COL.coal);
      for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU; add('cyl', R * 0.15 + Math.cos(a) * 1.6, R * 0.25 + Math.sin(a) * 1.6, 0.5, 1.6, 0.5, COL.wood, { tilt: 1.35, yaw: a }); }
      add('box', R * 0.5, -R * 0.2, 1.1, 0.8, 0.8, COL.clay, { solid: true });
      add('box', R * 0.45, R * 0.55, 3, 1.6, 0.18, COL.woodDark, { solid: true });
      break;
    }
    case 'lookout': {
      // A raised platform on four posts with a rail and a pennant; a ladder on the front.
      const hw = 2.2;
      for (const [u, v] of [[-hw, -hw], [hw, -hw], [-hw, hw], [hw, hw]]) add('cyl', u, v, 0.45, 4.2, 0.45, COL.woodDark, { solid: true });
      add('box', 0, 0, hw * 2.4, 0.25, hw * 2.4, COL.wood, { lift: 4 });
      add('box', hw + 0.2, 0, 0.2, 4.4, 1.2, COL.wood);
      add('cyl', -hw, -hw, 0.15, 3, 0.15, COL.woodDark, { lift: 4.2 });
      add('box', -hw, -hw + 0.7, 0.05, 0.9, 1.3, COL.red, { lift: 6.2 });
      break;
    }
    case 'cave': {
      // Two buttress rocks, a lintel and a dark mouth.
      const w = 2.6;
      add('rock', -w, 0, 3.6, 4.2, 3.4, COL.stoneDark, { solid: true });
      add('rock', w, 0, 3.6, 4.2, 3.4, COL.stone, { solid: true });
      add('rock', 0, -0.4, 7.2, 2.4, 3.8, COL.stoneDark, { solid: false });
      out[out.length - 1].y += 3.2;
      add('box', 0, 0.5, 3.4, 3, 0.3, COL.black);
      add('rock', 0, -3.2, 9, 5.5, 5, COL.stone, { solid: true });
      for (let i = 0; i < 4; i++) add('rock', (h(i, 1) - 0.5) * 9, 2 + h(i, 2) * 3, 0.7 + h(i, 3) * 0.6, 0.5, 0.7 + h(i, 4) * 0.6, COL.stone);
      break;
    }
    case 'cliff': {
      for (let i = 0; i < 6; i++) {
        const u = (i - 2.5) * (R * 0.32), v = 5 + (h(i, 1) - 0.5) * 3;
        add('rock', u, v, 5 + h(i, 2) * 3, 4 + h(i, 3) * 6, 4 + h(i, 4) * 2, i % 2 ? COL.stone : COL.stoneDark, { solid: true });
      }
      break;
    }
    case 'cove': {
      // A beached rowboat, driftwood, tide rocks.
      add('box', 2.4, 1.2, 1.5, 0.6, 4.4, COL.wood, { solid: true, yaw: 0.3 });
      add('box', 2.4, 1.2, 0.9, 0.3, 3.6, COL.woodDark, { yaw: 0.3 });
      for (let i = 0; i < 4; i++) add('cyl', (h(i, 1) - 0.5) * R, (h(i, 2) - 0.5) * R, 0.35, 2 + h(i, 3) * 2, 0.35, COL.wood, { tilt: 1.45, yaw: h(i, 4) * TAU });
      for (let i = 0; i < 5; i++) add('rock', (h(i, 5) - 0.5) * R * 1.1, (h(i, 6) - 0.5) * R * 1.1, 1 + h(i, 7) * 1.4, 0.8, 1 + h(i, 8) * 1.2, COL.stoneDark, { solid: i < 2 });
      break;
    }
    case 'resource': {
      // Pale beds / nests / shell heaps with a few crates and tools.
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU, r = R * 0.45;
        add('cyl', Math.cos(a) * r, Math.sin(a) * r, 3.2, 0.12, 3.2, i % 2 ? COL.salt : COL.sand);
      }
      for (let i = 0; i < 5; i++) add('cone', (h(i, 1) - 0.5) * R, (h(i, 2) - 0.5) * R, 1.2 + h(i, 3), 0.7, 1.2 + h(i, 4), COL.white);
      add('box', R * 0.35, -R * 0.3, 1.2, 0.9, 0.9, COL.wood, { solid: true });
      add('box', R * 0.35 + 1.4, -R * 0.3, 0.9, 0.7, 0.9, COL.clay, { solid: true, yaw: 0.4 });
      break;
    }
    case 'ridge': {
      for (let i = 0; i < 7; i++) {
        const u = (i - 3) * (R * 0.3), v = 3 + (h(i, 1) - 0.5) * 2;
        add('cyl', u, v, 0.9 + h(i, 2) * 0.5, 2.2 + h(i, 3) * 2.2, 0.9 + h(i, 4) * 0.4, i % 3 === 0 ? COL.stoneDark : COL.stone, { solid: true, tilt: (h(i, 5) - 0.5) * 0.2 });
      }
      break;
    }
  }
  return out;
}

/** Collision radius of a solid part (a round bound a little inside the box so doors and gaps stay passable). */
function solidOf(pt: PoiPart): { x: number; z: number; r: number } {
  return { x: pt.x, z: pt.z, r: Math.max(0.35, Math.min(2.6, Math.max(pt.sx, pt.sz) * 0.4)) };
}

/** True when (x, z) is inside a structure of one of the given settlements (plus a margin). */
function inSettlement(x: number, z: number, settlements: Settlement[], pad: number): boolean {
  return settlements.some(s => dist(s, { x, z }) < s.radius + pad);
}

/**
 * Place every site of one island. `settlements` are the village and hamlets already laid out; sites keep clear of them, of
 * the pier and of the biome zones, and of each other. Returns [] for an island with no spec.
 */
export function placePois(def: IslandDef, settlements: Settlement[]): Poi[] {
  const specs = SPECS[def.id] ?? [];
  const pier = settlements[0]?.buildings.find(b => b.kind === 'dock');
  const avoid: { x: number; z: number; r: number }[] = [];
  for (const o of Object.values(ZONE_OFFSETS)) avoid.push({ x: def.x + o.dx, z: def.z + o.dz, r: o.r });
  const out: Poi[] = [];
  specs.forEach((sp, si) => {
    const salt = 700 + si * 13;
    let best: { x: number; z: number; score: number } | null = null;
    for (let k = 0; k < 420; k++) {
      const a = sp.angle ? sp.angle[0] + hash(k, salt, def.seed) * (sp.angle[1] - sp.angle[0]) : hash(k, salt, def.seed) * TAU;
      const rel = sp.rel[0] + hash(k, salt + 1, def.seed) * (sp.rel[1] - sp.rel[0]);
      const sr = shoreRadius(def, a) * rel;
      const x = def.x + Math.cos(a) * sr, z = def.z + Math.sin(a) * sr;
      const g = groundY(x, z);
      // Height bands were tuned on the 1.4× islands; the overhaul raised peaks ~1.6× and added hills, so the upper
      // bound grows with them (the lower bound is about the beach, which did not change).
      const [ymin, ymax] = sp.y ? [sp.y[0], sp.y[1] * POI_HEIGHT_GROWTH] : [1.6, def.peak];
      if (g < ymin || g > ymax) continue;
      if (inSettlement(x, z, settlements, sp.radius + 8)) continue;
      if (pier && dist(pier, { x, z }) < sp.radius + 18) continue;
      if (avoid.some(c => dist(c, { x, z }) < c.r + sp.radius + 6)) continue;
      if (out.some(o => dist(o, { x, z }) < o.radius + sp.radius + 14)) continue;
      const rg = roughness(x, z, sp.radius * 0.6);
      if (rg.min < (sp.prefer === 'coast' ? 0.5 : 0.8)) continue; // every part of the site is dry
      let score: number;
      switch (sp.prefer) {
        case 'flat': score = -rg.dev; if (rg.dev > 1.8) continue; break;
        case 'high': score = g; break;
        case 'steep': score = rg.dev - Math.abs(g - def.peak * 0.35) * 0.1; if (rg.dev < 0.9) continue; break;
        default: score = -Math.abs(rel - (sp.rel[0] + sp.rel[1]) / 2) - rg.dev * 0.3; if (rg.dev > 1.6) continue;
      }
      score += hash(k, salt + 2, def.seed) * 0.05;
      if (!best || score > best.score) best = { x, z, score };
    }
    if (!best) return;
    // Face the sea for coastal sites, the centre otherwise (cave mouths and lookouts look outward).
    const toCentre = Math.atan2(def.x - best.x, def.z - best.z);
    const yaw = sp.prefer === 'coast' || sp.kind === 'cave' || sp.kind === 'cliff' ? toCentre + Math.PI : toCentre;
    const seed = def.seed * 31 + si;
    const parts = buildParts({ kind: sp.kind, x: best.x, z: best.z, yaw, radius: sp.radius, seed, look: sp.look });
    out.push({
      id: `${def.id}.${sp.key}`, islandId: def.id, kind: sp.kind, name: sp.name, blurb: sp.blurb,
      x: best.x, z: best.z, y: groundY(best.x, best.z), radius: sp.radius, yaw, parts,
      solids: parts.filter(p => p.solid).map(solidOf),
    });
  });
  return out;
}
