// AHOY island animals. Pure and deterministic, like sea life in islands.ts: every animal's home is derived from the island
// layout and its position at time `t` from a lazy loop around that home, so the server (which counts which animals a walker
// has spotted) and the client (which draws them) always agree.
//
// Land: chickens, pigs, dogs and goats live in the villages; boars, monkeys and parrots in the forest; crabs and tortoises on
// the beaches; goats on the high ground. Gulls wheel over the coast and the villages. Later arrivals: iguanas bask on the dry
// ground behind the beach, flamingos stand in small flocks at the water's edge, hermit crabs share the sand, pelicans glide
// along the coast and fruit bats leave the trees at dusk.

import { ISLANDS, groundY, hash, islandRel, shoreRadius, type IslandDef } from './islands.js';
import { islandLayout, pushOutOfStructures } from './settlements.js';
import type { AtmosphereState } from './atmosphere.js';

export type AnimalId = 'chicken' | 'pig' | 'dog' | 'goat' | 'boar' | 'monkey' | 'parrot' | 'crab' | 'tortoise' | 'seagull'
  | 'iguana' | 'flamingo' | 'hermit_crab' | 'pelican' | 'fruit_bat'
  | 'deer' | 'chital' | 'wolf' | 'donkey' | 'highland_cattle' | 'elephant'
  | 'goblin' | 'orc_brute' | 'orc_warchief' | 'minotaur' | 'houndfolk' | 'huntress' | 'oathbreaker' | 'guardian';

export interface AnimalSpecies {
  id: AnimalId;
  name: string;
  /** Shown in the field guide. */
  blurb: string;
  color: string;
  /** Where it lives. */
  habitat: 'village' | 'forest' | 'beach' | 'highland' | 'coast_air' | 'wilds';
  /** Not an animal: one of the folk that are not human (goblins, orcs, the minotaur …). They camp on certain islands only. */
  creature?: boolean;
  /** Flies (its height above the ground is well above 1 m). */
  flies: boolean;
  /** Typical wander speed (m/s) and how far from home it roams (m). */
  speed: number;
  roam: number;
}

export const ANIMALS: Record<AnimalId, AnimalSpecies> = {
  chicken: { id: 'chicken', name: 'Chicken', color: '#c8553d', habitat: 'village', flies: false, speed: 0.5, roam: 5, blurb: 'Scratching about the village squares as if they owned them.' },
  pig: { id: 'pig', name: 'Village Pig', color: '#e8a8a0', habitat: 'village', flies: false, speed: 0.6, roam: 6, blurb: 'Rooting in the mud behind the storehouses. Always hungry.' },
  dog: { id: 'dog', name: 'Harbor Dog', color: '#a9794a', habitat: 'village', flies: false, speed: 1.6, roam: 12, blurb: 'Meets every boat at the pier and every stranger at the gate.' },
  goat: { id: 'goat', name: 'Hill Goat', color: '#e6dccb', habitat: 'highland', flies: false, speed: 0.9, roam: 14, blurb: 'Sure-footed on the steepest slope, and unimpressed by you.' },
  boar: { id: 'boar', name: 'Wild Boar', color: '#4b3a30', habitat: 'forest', flies: false, speed: 0.9, roam: 10, blurb: 'Shy of people, but not to be cornered in the undergrowth.' },
  monkey: { id: 'monkey', name: 'Island Monkey', color: '#8a6a45', habitat: 'forest', flies: false, speed: 1.2, roam: 8, blurb: 'Chattering from the palms, and stealing anything shiny.' },
  parrot: { id: 'parrot', name: 'Scarlet Parrot', color: '#e03a3a', habitat: 'forest', flies: true, speed: 2.2, roam: 16, blurb: 'Flashes of red between the trees. They repeat what they overhear.' },
  crab: { id: 'crab', name: 'Sand Crab', color: '#e07a4a', habitat: 'beach', flies: false, speed: 0.8, roam: 6, blurb: 'Scuttles sideways into its burrow when you get close.' },
  tortoise: { id: 'tortoise', name: 'Giant Tortoise', color: '#6a7a4a', habitat: 'beach', flies: false, speed: 0.15, roam: 4, blurb: 'Older than the war. It will outlive it too.' },
  seagull: { id: 'seagull', name: 'Seagull', color: '#f2f2ee', habitat: 'coast_air', flies: true, speed: 4, roam: 30, blurb: 'Wheeling over the shore, the first sign of land from the sea.' },
  iguana: { id: 'iguana', name: 'Green Iguana', color: '#6f9a3c', habitat: 'beach', flies: false, speed: 0.4, roam: 5, blurb: 'Basking on the warm ground behind the beach. It bobs its head at rivals, and at you.' },
  flamingo: { id: 'flamingo', name: 'Flamingo', color: '#f08a9c', habitat: 'beach', flies: false, speed: 0.3, roam: 3, blurb: 'Standing in a small flock at the edge of the water, sieving the shallows.' },
  hermit_crab: { id: 'hermit_crab', name: 'Hermit Crab', color: '#d9764a', habitat: 'beach', flies: false, speed: 0.3, roam: 3, blurb: 'Carries a borrowed shell along the tideline and trades up when it finds a better one.' },
  pelican: { id: 'pelican', name: 'Brown Pelican', color: '#8a7a68', habitat: 'coast_air', flies: true, speed: 3.5, roam: 30, blurb: 'Glides low along the shore on wide wings, watching for fish.' },
  fruit_bat: { id: 'fruit_bat', name: 'Fruit Bat', color: '#5a4032', habitat: 'forest', flies: true, speed: 3, roam: 14, blurb: 'Hangs in the trees all day and comes out over the forest at dusk.' },
  // The big game: drawn from the sculpted models in the client's models/world/animals/.
  deer: { id: 'deer', name: 'Red Stag', color: '#9a6a3c', habitat: 'forest', flies: false, speed: 1.1, roam: 16, blurb: 'Lifts its antlers at the snap of a twig, and is gone before the second.' },
  chital: { id: 'chital', name: 'Spotted Deer', color: '#b8834e', habitat: 'forest', flies: false, speed: 1.0, roam: 12, blurb: 'Grazes the forest edge in a small herd, white spots like dappled light.' },
  wolf: { id: 'wolf', name: 'Grey Wolf', color: '#6f6a5c', habitat: 'forest', flies: false, speed: 1.5, roam: 20, blurb: 'Keeps to the deep wood by day. At dusk the pack comes down to hunt.' },
  donkey: { id: 'donkey', name: 'Pack Donkey', color: '#8a8078', habitat: 'village', flies: false, speed: 0.5, roam: 7, blurb: 'Carries the catch up from the pier and has opinions about it.' },
  highland_cattle: { id: 'highland_cattle', name: 'Highland Cattle', color: '#a8582a', habitat: 'highland', flies: false, speed: 0.4, roam: 9, blurb: 'Shaggy, long-horned and placid. They keep the meadows short.' },
  elephant: { id: 'elephant', name: 'Island Elephant', color: '#8a6a52', habitat: 'forest', flies: false, speed: 0.6, roam: 22, blurb: 'Nobody knows which ship left them here. The forest paths are theirs now.' },
  // Folk that are not human. Each kind keeps to its own island (CREATURE_ISLANDS below).
  goblin: { id: 'goblin', name: 'Goblin Scavenger', color: '#7c8a3e', habitat: 'wilds', creature: true, flies: false, speed: 1.2, roam: 12, blurb: 'Picks the tideline clean of anything a wreck gives up. Wears a cooking pot and is proud of it.' },
  orc_brute: { id: 'orc_brute', name: 'Orc Brute', color: '#5e7a44', habitat: 'wilds', creature: true, flies: false, speed: 0.7, roam: 9, blurb: 'Skull-belted, slow to anger and slower to calm down. Guards the war camp.' },
  orc_warchief: { id: 'orc_warchief', name: 'Orc Warchief', color: '#4f6a3a', habitat: 'wilds', creature: true, flies: false, speed: 0.4, roam: 4, blurb: 'Iron crown, a cleaver the size of an oar. The camp fire is his, and so is everything it lights.' },
  minotaur: { id: 'minotaur', name: 'Minotaur', color: '#6a4a36', habitat: 'wilds', creature: true, flies: false, speed: 0.9, roam: 14, blurb: 'Paces the high ground with a labrys on its shoulder. Nobody has asked what it is guarding.' },
  houndfolk: { id: 'houndfolk', name: 'Houndfolk Warrior', color: '#a9a39a', habitat: 'wilds', creature: true, flies: false, speed: 1.0, roam: 10, blurb: 'Spotted, sharp-eared and upright. They trade dried meat for news and smell a lie at ten paces.' },
  huntress: { id: 'huntress', name: 'Dusk Huntress', color: '#c98a5a', habitat: 'wilds', creature: true, flies: false, speed: 0.8, roam: 12, blurb: 'A spirit of the old wood in a hunter\'s shape. She walks from dusk to first light and is gone by day.' },
  oathbreaker: { id: 'oathbreaker', name: 'Varkhen the Oathbreaker', color: '#2a2630', habitat: 'wilds', creature: true, flies: false, speed: 0.3, roam: 5, blurb: 'Obsidian armour and a broken vow. He keeps the summit and listens for the key.' },
  guardian: { id: 'guardian', name: 'Rhythm Guardian', color: '#d8a15a', habitat: 'wilds', creature: true, flies: false, speed: 0.2, roam: 2, blurb: 'Dances a slow watch over the graves in the shallows. The still water is her doing.' },
};

/** Which creatures camp where: every island has its own strangers (see islandHomes). */
export const CREATURE_ISLANDS: Record<string, readonly AnimalId[]> = {
  saltborn_cay: ['goblin'],
  sleepers_isle: ['minotaur', 'guardian', 'huntress'],
  lone_palm: ['houndfolk'],
  rumour_rock: ['oathbreaker', 'huntress'],
  crescent_bay: ['orc_warchief', 'orc_brute', 'goblin'],
};

/** A creature camp: a fire and a curing rack the client draws, at the middle of the creatures' homes. */
export interface CreatureCamp { id: string; islandId: string; kind: 'orc' | 'houndfolk' | 'goblin'; x: number; z: number }

export const ANIMAL_IDS = Object.keys(ANIMALS) as AnimalId[];

/** The fixed home of one animal. */
export interface AnimalHome { id: string; species: AnimalId; islandId: string; x: number; z: number; radius: number; speed: number; phase: number }

export interface Animal {
  id: string;
  species: AnimalId;
  islandId: string;
  x: number;
  /** Height above the sea (m): ground height for walkers, well above it for flyers. */
  y: number;
  z: number;
  heading: number;
  /** What it is doing right now (for the client's animation). */
  state: 'idle' | 'walk' | 'fly';
  /** Asleep (roosting, curled up, burrowed): it stays put. Only set when an atmosphere is given. */
  asleep?: boolean;
  /** Sheltering from rain or a storm. Only set when an atmosphere is given. */
  sheltering?: boolean;
  /** Not out at all (gulls leave the island at night and in storms). Filtered out by animalsNear. */
  hidden?: boolean;
}

/** Whether a species is awake, sheltering, or away for the given sky. */
export function animalMood(species: AnimalId, a: AtmosphereState): { awake: boolean; shelter: boolean; present: boolean } {
  const day = a.daylight > 0.35, dark = a.daylight < 0.25;
  const wet = a.rain > 0.45 || a.storm > 0.3;
  let awake = true, present = true;
  switch (species) {
    case 'chicken': case 'pig': case 'goat': case 'monkey': case 'parrot': awake = day; break;
    case 'tortoise': awake = !dark; break;
    case 'dog': awake = true; break; // the harbor dog keeps watch all night
    case 'boar': awake = a.daylight < 0.7; break; // crepuscular
    case 'crab': awake = a.daylight < 0.55; break; // out at dusk and after dark, burrowed by day
    case 'seagull': awake = true; present = a.daylight > 0.2 && a.storm < 0.6 && a.windStrength < 0.9; break;
    case 'flamingo': awake = day; break;
    case 'iguana': awake = a.daylight > 0.45; break; // needs the sun to warm up
    case 'hermit_crab': awake = a.daylight > 0.3; break; // out by day, when the sand crabs are burrowed
    case 'pelican': awake = true; present = a.daylight > 0.2 && a.storm < 0.6 && a.windStrength < 0.9; break;
    case 'fruit_bat': awake = a.daylight < 0.3; break; // roosts by day
    case 'deer': case 'chital': awake = a.daylight > 0.15; break; // up before the sun
    case 'wolf': awake = a.daylight < 0.62; break; // hunts from dusk to dawn, lies up through the bright hours
    case 'donkey': case 'highland_cattle': case 'elephant': awake = day; break;
    case 'goblin': awake = a.daylight < 0.85; break; // dozes through the noon heat
    case 'orc_brute': case 'orc_warchief': case 'houndfolk': awake = a.daylight > 0.1; break; // asleep by the fire in the dead of night
    case 'huntress': awake = true; present = a.daylight < 0.4; break; // a dusk spirit: not there at all by day
    case 'minotaur': case 'oathbreaker': case 'guardian': awake = true; break; // they do not sleep
  }
  return { awake, shelter: wet && present, present };
}

const TAU = Math.PI * 2;
const homesCache = new Map<string, AnimalHome[]>();
const campsCache = new Map<string, CreatureCamp[]>();

/** The creature camps of an island (cached; filled by islandHomes). */
export function creatureCamps(def: IslandDef): CreatureCamp[] {
  islandHomes(def);
  return campsCache.get(def.id) ?? [];
}

function polar(def: IslandDef, angle: number, rel: number): { x: number; z: number } {
  const r = shoreRadius(def, angle) * rel;
  return { x: def.x + Math.cos(angle) * r, z: def.z + Math.sin(angle) * r };
}

/** All animal homes on one island (cached). */
export function islandHomes(def: IslandDef): AnimalHome[] {
  const hit = homesCache.get(def.id);
  if (hit) return hit;
  const lay = islandLayout(def);
  const village = lay.settlements[0];
  const out: AnimalHome[] = [];
  let n = 0;
  const put = (species: AnimalId, x: number, z: number, roam = ANIMALS[species].roam) => {
    const sp = ANIMALS[species];
    const h = hash(n, 7, def.seed);
    out.push({ id: `${def.id}.${species}${n++}`, species, islandId: def.id, x, z, radius: Math.min(roam, sp.roam) * (0.6 + 0.4 * h), speed: sp.speed * (0.7 + 0.6 * hash(n, 8, def.seed)), phase: hash(n, 9, def.seed) * TAU });
  };
  // Village: farm animals (no goats) about the houses, the square and the pier.
  const spot = (settle: { x: number; z: number; radius: number }, k: number, rr: number) => {
    const a = hash(k, 11, def.seed) * TAU, r = settle.radius * rr * (0.4 + 0.6 * hash(k, 12, def.seed));
    return { x: settle.x + Math.cos(a) * r, z: settle.z + Math.sin(a) * r };
  };
  for (let i = 0; i < 6; i++) { const p = spot(village, i, 0.9); put('chicken', p.x, p.z); }
  for (let i = 0; i < 3; i++) { const p = spot(village, 20 + i, 1.0); put('pig', p.x, p.z); }
  for (let i = 0; i < 2; i++) { const p = spot(village, 30 + i, 0.8); put('dog', p.x, p.z, 16); }
  // Hamlets: a chicken or two and a dog.
  lay.settlements.slice(1).forEach((h, j) => { const p = spot(h, 50 + j, 0.8); put('chicken', p.x, p.z, 4); put('dog', h.x, h.z, 8); });
  // Beaches: crabs and tortoises on the sand just above the waterline.
  for (let k = 0, placed = 0; k < 120 && placed < 12; k++) {
    const p = polar(def, hash(k, 61, def.seed) * TAU, 0.9 + 0.08 * hash(k, 62, def.seed));
    const g = groundY(p.x, p.z);
    if (g < 0.5 || g > 2.2) continue;
    put(placed < 9 ? 'crab' : 'tortoise', p.x, p.z); placed++;
  }
  // Forest: monkeys and parrots among the trees (homes on tree positions).
  // Inland trees only, so a roaming animal never wanders off the beach into the sea.
  const trees = lay.trees.filter(t => t.y > 2.5).length >= 8 ? lay.trees.filter(t => t.y > 2.5) : lay.trees;
  if (trees.length) {
    // Stand a couple of metres off the trunk so a home is never inside a tree.
    const beside = (t: { x: number; z: number }, k: number) => { const a = hash(k, 74, def.seed) * TAU; return { x: t.x + Math.cos(a) * 2.2, z: t.z + Math.sin(a) * 2.2 }; };
    for (let i = 0; i < 3; i++) { const p = beside(trees[Math.floor(hash(i, 72, def.seed) * trees.length)], 10 + i); put('monkey', p.x, p.z); }
    for (let i = 0; i < 5; i++) { const p = beside(trees[Math.floor(hash(i, 73, def.seed) * trees.length)], 20 + i); put('parrot', p.x, p.z); }
  }
  // Gulls circle the coast and the village.
  for (let i = 0; i < 7; i++) {
    const p = i < 2 ? { x: village.x, z: village.z } : polar(def, hash(i, 91, def.seed) * TAU, 0.95);
    put('seagull', p.x, p.z);
  }
  // Later arrivals. Keep these AFTER the original ten: every home's id and wander come from its place in this list.
  // Iguanas bask on the dry ground behind the beach.
  for (let k = 0, placed = 0; k < 200 && placed < 3; k++) {
    const p = polar(def, hash(k, 101, def.seed) * TAU, 0.6 + 0.24 * hash(k, 102, def.seed));
    const g = groundY(p.x, p.z);
    if (g < 1.5 || g > 9 || pushOutOfStructures(p.x, p.z, 0.8).blocked) continue;
    put('iguana', p.x, p.z); placed++;
  }
  // Flamingos stand in two small flocks at the water's edge.
  for (let k = 0, flocks = 0; k < 160 && flocks < 2; k++) {
    const p = polar(def, hash(k, 111, def.seed) * TAU, 0.93 + 0.05 * hash(k, 112, def.seed));
    const g = groundY(p.x, p.z);
    if (g < 0.45 || g > 1.4 || pushOutOfStructures(p.x, p.z, 2.5).blocked) continue;
    for (let j = 0; j < 3; j++) {
      const a = hash(k, 113 + j, def.seed) * TAU, q = { x: p.x + Math.cos(a) * 1.8, z: p.z + Math.sin(a) * 1.8 };
      if (groundY(q.x, q.z) >= 0.45) put('flamingo', q.x, q.z);
    }
    flocks++;
  }
  // Hermit crabs on the sand.
  for (let k = 0, placed = 0; k < 160 && placed < 5; k++) {
    const p = polar(def, hash(k, 121, def.seed) * TAU, 0.9 + 0.08 * hash(k, 122, def.seed));
    const g = groundY(p.x, p.z);
    if (g < 0.5 || g > 2.2) continue;
    put('hermit_crab', p.x, p.z); placed++;
  }
  // Fruit bats roost in the trees.
  if (trees.length) for (let i = 0; i < 4; i++) { const t = trees[Math.floor(hash(i, 131, def.seed) * trees.length)]; put('fruit_bat', t.x, t.z); }
  // Pelicans patrol the shore.
  for (let i = 0; i < 2; i++) { const p = polar(def, hash(i, 141, def.seed) * TAU, 0.98); put('pelican', p.x, p.z); }
  // The big game (after everything above, for the same reason). Open ground only: these are large animals.
  const open = (x: number, z: number, r: number) => groundY(x, z) >= 1.2 && !pushOutOfStructures(x, z, r).blocked;
  // A pack donkey or two by the storehouses of the village.
  for (let i = 0, placed = 0; i < 12 && placed < 2; i++) { const p = spot(village, 150 + i, 1.05); if (open(p.x, p.z, 1.2)) { put('donkey', p.x, p.z); placed++; } }
  if (trees.length) {
    // Homes a few metres clear of a trunk, on open ground.
    const glade = (k: number, salt: number, off: number): { x: number; z: number } | null => {
      for (let j = 0; j < 8; j++) {
        const t = trees[Math.floor(hash(k * 8 + j, salt, def.seed) * trees.length)], a = hash(k * 8 + j, salt + 1, def.seed) * TAU;
        const p = { x: t.x + Math.cos(a) * off, z: t.z + Math.sin(a) * off };
        if (open(p.x, p.z, 1.2)) return p;
      }
      return null;
    };
    // Spotted deer keep together; the wolves den far from the village. (No stags, goats, boars, cattle or elephants: removed.)
    const herd = glade(0, 181, 5);
    if (herd) for (let j = 0; j < 4; j++) {
      const a = hash(j, 183, def.seed) * TAU, q = { x: herd.x + Math.cos(a) * 3.2, z: herd.z + Math.sin(a) * 3.2 };
      if (open(q.x, q.z, 0.8)) put('chital', q.x, q.z, 10);
    }
    let den: { x: number; z: number } | null = null, far = 0;
    for (let i = 0; i < 10; i++) { const p = glade(i, 191, 4); if (!p) continue; const d = Math.hypot(p.x - village.x, p.z - village.z); if (d > far) { far = d; den = p; } }
    if (den) for (let j = 0; j < 3; j++) {
      const a = (j / 3) * TAU + hash(j, 193, def.seed), q = { x: den.x + Math.cos(a) * 3, z: den.z + Math.sin(a) * 3 };
      if (open(q.x, q.z, 0.8)) put('wolf', q.x, q.z);
    }
  }
  // Folk that are not human (last of all, like every later arrival). A site is open ground well clear of the settlements,
  // inside a band of the island (rel = share of the shoreline radius) and of heights.
  const camps: CreatureCamp[] = [];
  const site = (salt: number, rel0: number, rel1: number, g0: number, g1: number): { x: number; z: number } | null => {
    for (const relax of [1, 0.5, 0]) for (let k = 0; k < 240; k++) {
      const p = polar(def, hash(k, salt, def.seed) * TAU, rel0 + (rel1 - rel0) * hash(k, salt + 1, def.seed));
      const g = groundY(p.x, p.z);
      if (g < g0 || g > g1 || !open(p.x, p.z, 2)) continue;
      if (lay.settlements.some(st => Math.hypot(st.x - p.x, st.z - p.z) < st.radius + 30 * relax)) continue;
      return p;
    }
    return null;
  };
  const band = (species: AnimalId, c: { x: number; z: number }, count: number, ring: number, salt: number) => {
    for (let j = 0, placed = 0; j < count * 6 && placed < count; j++) {
      const a = (j / count) * TAU + hash(j, salt, def.seed) * 1.5, r = ring * (0.7 + 0.6 * hash(j, salt + 1, def.seed));
      const q = { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r };
      if (open(q.x, q.z, 0.8)) { put(species, q.x, q.z); placed++; }
    }
  };
  const mine = CREATURE_ISLANDS[def.id] ?? [];
  if (mine.includes('orc_warchief')) {
    const c = site(211, 0.35, 0.7, 2.5, def.peak * 0.8);
    if (c) { camps.push({ id: `${def.id}.orc_camp`, islandId: def.id, kind: 'orc', x: c.x, z: c.z }); band('orc_warchief', c, 1, 3, 213); band('orc_brute', c, 3, 6, 215); if (mine.includes('goblin')) band('goblin', c, 2, 9, 217); }
  } else if (mine.includes('goblin')) {
    // A goblin crew working the beach.
    const c = site(221, 0.8, 0.93, 1.2, 4);
    if (c) { camps.push({ id: `${def.id}.goblin_camp`, islandId: def.id, kind: 'goblin', x: c.x, z: c.z }); band('goblin', c, 4, 6, 223); }
  }
  if (mine.includes('houndfolk')) {
    const c = site(231, 0.45, 0.8, 2, def.peak * 0.9);
    if (c) { camps.push({ id: `${def.id}.hound_camp`, islandId: def.id, kind: 'houndfolk', x: c.x, z: c.z }); band('houndfolk', c, 3, 5, 233); }
  }
  if (mine.includes('minotaur')) { const c = site(241, 0.15, 0.5, def.peak * 0.45, def.peak * 1.3) ?? site(241, 0.2, 0.7, 3, def.peak * 1.3); if (c) put('minotaur', c.x, c.z); }
  if (mine.includes('oathbreaker')) { const c = site(251, 0.05, 0.4, def.peak * 0.5, def.peak * 1.3) ?? site(251, 0.2, 0.7, 3, def.peak * 1.3); if (c) put('oathbreaker', c.x, c.z); }
  if (mine.includes('guardian')) { const c = site(261, 0.82, 0.94, 1.2, 5) ?? site(261, 0.5, 0.9, 1.2, 12); if (c) put('guardian', c.x, c.z); }
  if (mine.includes('huntress') && trees.length) for (let i = 0; i < 2; i++) { const t = trees[Math.floor(hash(i, 271, def.seed) * trees.length)], a = hash(i, 272, def.seed) * TAU, q = { x: t.x + Math.cos(a) * 3, z: t.z + Math.sin(a) * 3 }; if (open(q.x, q.z, 0.8)) put('huntress', q.x, q.z); }
  campsCache.set(def.id, camps);
  homesCache.set(def.id, out);
  return out;
}

/** Where one animal is at time `t` (seconds). */
/** Where a village animal waits out the weather: beside the nearest building's door; others stay under the trees. */
function shelterSpot(home: AnimalHome): { x: number; z: number } {
  const def = ISLANDS.find(i => i.id === home.islandId)!;
  if (ANIMALS[home.species].habitat !== 'village') return { x: home.x, z: home.z };
  let best: { x: number; z: number } | null = null, bd = Infinity;
  for (const s of islandLayout(def).settlements) for (const b of s.buildings) {
    if (!['house', 'longhouse', 'tavern', 'storehouse', 'boat_shed', 'hut'].includes(b.kind)) continue;
    const d = Math.hypot(b.x - home.x, b.z - home.z);
    if (d < bd) { bd = d; best = { x: b.x + Math.sin(b.yaw) * (b.d / 2 + 1.5) + Math.cos(b.yaw) * (b.w / 4), z: b.z + Math.cos(b.yaw) * (b.d / 2 + 1.5) - Math.sin(b.yaw) * (b.w / 4) }; }
  }
  if (best && groundY(best.x, best.z) >= 0.35 && !pushOutOfStructures(best.x, best.z, 0.4).blocked) return best;
  return { x: home.x, z: home.z };
}

export function animalAt(home: AnimalHome, t: number, atmo?: AtmosphereState): Animal {
  if (atmo) {
    const mood = animalMood(home.species, atmo);
    const sp0 = ANIMALS[home.species];
    if (!mood.present) { const a = animalAt(home, t); return { ...a, hidden: true }; }
    if (!sp0.flies && (!mood.awake || mood.shelter)) {
      // Asleep at home, or tucked in out of the weather: stands still.
      const at = mood.shelter ? shelterSpot(home) : { x: home.x, z: home.z };
      let x = at.x, z = at.z;
      if (groundY(x, z) < 0.35 || pushOutOfStructures(x, z, 0.4).blocked) { const q = pushOutOfStructures(home.x, home.z, 0.6); x = q.x; z = q.z; }
      return { id: home.id, species: home.species, islandId: home.islandId, x, y: groundY(x, z), z, heading: home.phase, state: 'idle', asleep: !mood.awake, sheltering: mood.shelter };
    }
    if (sp0.flies && (!mood.awake || mood.shelter)) {
      // A parrot or a bat roosts (perched, low), or a storm drives it into the trees.
      const x = home.x, z = home.z;
      return { id: home.id, species: home.species, islandId: home.islandId, x, y: groundY(x, z) + 3, z, heading: home.phase, state: 'idle', asleep: !mood.awake, sheltering: mood.shelter };
    }
  }
  const sp = ANIMALS[home.species];
  const def = ISLANDS.find(i => i.id === home.islandId)!;
  const a = home.phase + t * (home.speed / Math.max(2, home.radius));
  if (sp.flies) {
    // Wheel in a wide circle (gulls, pelicans) or flit between trees (parrots, bats), well above the ground.
    const soars = home.species === 'seagull' || home.species === 'pelican';
    const rad = soars ? home.radius * 1.4 + 20 : home.radius;
    const x = home.x + Math.cos(a) * rad, z = home.z + Math.sin(a * (soars ? 1 : 0.7)) * rad * (soars ? 1 : 0.6);
    const base = home.species === 'seagull' ? 14 : home.species === 'pelican' ? 8 : home.species === 'fruit_bat' ? 7 : 5;
    const y = Math.max(groundY(x, z), 0) + base + (home.species === 'pelican' ? 1.5 : 3) * Math.sin(a * 3 + home.phase);
    const vx = -Math.sin(a), vz = Math.cos(a * (soars ? 1 : 0.7)) * (soars ? 1 : 0.42);
    return { id: home.id, species: home.species, islandId: home.islandId, x, y, z, heading: Math.atan2(vx, vz), state: 'fly' };
  }
  // Walkers: a lazy figure-eight, stopping now and then (idle ~ a third of the time).
  const cycle = 18 + 10 * hash(1, 3, def.seed + Math.floor(home.phase * 100));
  const tt = ((t + home.phase * 7) % cycle) / cycle;
  const idle = tt < 0.33;
  const k = idle ? Math.floor((t + home.phase * 7) / cycle) * 0.9 : a;
  let x = home.x + Math.cos(k) * home.radius * 0.8, z = home.z + Math.sin(k * 1.3) * home.radius * 0.6;
  // Never in the water, never on a building or tree: fall back to the home point.
  const clear = (px: number, pz: number) => groundY(px, pz) >= 0.35 && !pushOutOfStructures(px, pz, 0.4).blocked;
  if (!clear(x, z)) {
    // Stay near home instead; if even that is hemmed in (a tree, a wall), step out of it.
    x = home.x; z = home.z;
    if (!clear(x, z)) { const q = pushOutOfStructures(x, z, 0.6); x = q.x; z = q.z; }
  }
  const vx = -Math.sin(k) * home.radius * 0.8, vz = Math.cos(k * 1.3) * 1.3 * home.radius * 0.6;
  const monkeyUp = home.species === 'monkey' ? 0 : 0;
  return { id: home.id, species: home.species, islandId: home.islandId, x, y: groundY(x, z) + monkeyUp, z, heading: Math.atan2(vx, vz), state: idle ? 'idle' : 'walk' };
}

/** Animals within `radius` metres of (x, z) at time `t` (seconds). */
export function animalsNear(x: number, z: number, t: number, radius = 80, atmo?: AtmosphereState): Animal[] {
  const out: Animal[] = [];
  for (const def of ISLANDS) {
    if (islandRel(def, x, z) > 2.8) continue;
    for (const home of islandHomes(def)) {
      if (Math.abs(home.x - x) > radius + home.radius * 2 + 40 || Math.abs(home.z - z) > radius + home.radius * 2 + 40) continue;
      const a = animalAt(home, t, atmo);
      if (!a.hidden && Math.hypot(a.x - x, a.z - z) <= radius) out.push(a);
    }
  }
  return out;
}

/** How close a walker must be to count an animal as spotted (m), flat distance. */
export const SPOT_RANGE = 14;

/** Species a walker at (x, z) can currently see within SPOT_RANGE. */
export function spottableAnimals(x: number, z: number, t: number, atmo?: AtmosphereState): AnimalId[] {
  const seen = new Set<AnimalId>();
  for (const a of animalsNear(x, z, t, SPOT_RANGE, atmo)) seen.add(a.species);
  return [...seen];
}
