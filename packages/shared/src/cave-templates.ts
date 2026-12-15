// Cave interior layouts (pure data). Every cave is a graph of chambers (nodes) and passages (edges, capsules): one signed
// distance function in caves.ts gives collision, floor, roof and the mesh from it.
//
// The caves are SPACIOUS and read as a sequence of PARTS you can follow: an entrance hall (daylight), a winding main tunnel with
// gentle bends, side alcoves (dead ends), a loop, an underground pool chamber, a high gallery reached by a long ramp, a narrow
// squeeze, a crystal grotto and a final chamber. `main` lists the nodes of the way on (the lit torches, the worn trail and the
// painted markers lead along it). Units are metres: u across, v deeper into the rock, r the radius of the passage / chamber,
// y the floor level above the cave's base (ramps keep a grade well under the walking slope limit of 0.75).
//
// Every template stays within |u| <= 90 so neighbouring interiors (slots 220 m apart) never touch.

/** What a node is, so the dressing can give each part its own look and landmarks. */
export type PartKind =
  | 'mouth' | 'hall' | 'tunnel' | 'junction' | 'pool' | 'squeeze' | 'ledge' | 'alcove' | 'grotto' | 'camp' | 'collapse' | 'fungus' | 'falls' | 'nook' | 'approach' | 'arena';

export interface TNode { u: number; v: number; r: number; y?: number; part: PartKind }
export interface Template {
  nodes: TNode[];
  edges: [number, number][];
  /** The way on, from the mouth to the deepest chamber (node indexes in order). */
  main: number[];
  /** Index of the node with a pool (floor dips, water surface). */
  pool?: number;
  /** Node indexes with a treasure spot, shallowest first, and the deepest/hidden nook last. */
  treasure: number[];
  /** Nodes where animals live. */
  wild: number[];
  /** Index of the boss-arena node (Hushwater, The Hollow Altar). */
  arena?: number;
  /** What the arena is dressed as: 'throne' (default) or 'altar'. */
  arenaStyle?: 'throne' | 'altar';
}

const N = (u: number, v: number, r: number, part: PartKind, y = 0): TNode => ({ u, v, r, part, ...(y ? { y } : {}) });

export const TEMPLATES: Record<string, Template> = {
  // Tidewatch Hollow & friends: hall, winding tunnel, junction with a camp alcove, a pool chamber with a high gallery over it,
  // a loop through a collapsed-timber section, a long squeeze, a crystal grotto and the deepest nook.
  winding: {
    nodes: [
      N(0, 0, 5.6, 'mouth'), N(0, 17, 9.5, 'hall'), N(-7, 38, 4.6, 'tunnel'), N(-19, 56, 5, 'junction'),          // 0-3
      N(-8, 84, 12.5, 'pool'), N(6, 106, 3, 'squeeze'), N(10, 119, 2.9, 'squeeze'), N(20, 142, 13.5, 'grotto'),    // 4-7
      N(34, 168, 5.8, 'nook'),                                                                                      // 8
      N(-43, 50, 5.4, 'alcove'),                                                                                    // 9 camp alcove (dead end)
      N(21, 38, 4.6, 'tunnel'), N(27, 62, 4.4, 'collapse'), N(12, 82, 4.1, 'tunnel'),                              // 10-12 the loop
      N(-34, 72, 4.2, 'ledge', 1.8), N(-22, 92, 5.6, 'ledge', 4.2),                                                 // 13-14 ramp and high gallery
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [3, 9], [1, 10], [10, 11], [11, 12], [12, 4], [3, 13], [13, 14]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8], pool: 4, treasure: [14, 8], wild: [2, 4, 7],
  },
  // Turtle Grotto: hall, a fork chamber with a pool, a west branch through collapsed timbers to a glowing fungus cave, an east
  // branch through a squeeze to a crystal grotto and the nook, the two ends joined by a low loop, a gallery over the fork.
  fork: {
    nodes: [
      N(0, 0, 5.4, 'mouth'), N(0, 18, 9, 'hall'), N(2, 40, 5, 'tunnel'), N(0, 63, 14, 'pool'),                       // 0-3
      N(22, 84, 4.6, 'tunnel'), N(34, 103, 2.9, 'squeeze'), N(30, 121, 2.9, 'squeeze'), N(36, 146, 13, 'grotto'),   // 4-7 (east, main)
      N(22, 171, 6, 'nook'),                                                                                         // 8
      N(-22, 84, 4.8, 'tunnel'), N(-38, 104, 6, 'collapse'), N(-36, 129, 9, 'fungus'),                              // 9-11 (west)
      N(29, 8, 5, 'alcove'), N(52, 88, 5.2, 'alcove'),                                                              // 12-13
      N(2, 151, 4.4, 'tunnel'),                                                                                      // 14 the low loop joins 7 and 11
      N(-27, 42, 4.2, 'ledge', 1.8), N(-19, 65, 6.2, 'ledge', 4),                                                    // 15-16 gallery over the fork
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [3, 9], [9, 10], [10, 11], [1, 12], [4, 13], [7, 14], [14, 11], [2, 15], [15, 16]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8], pool: 3, treasure: [11, 8], wild: [3, 11, 7],
  },
  // Smugglers' Grotto / Goat Den: hall, a great pool hall, a camp hall with the smugglers' crates, a squeeze, the crystal stash
  // chamber; a west branch to a fungus dead end; a gallery over the pool reached by a ramp.
  grotto: {
    nodes: [
      N(0, 0, 5.4, 'mouth'), N(3, 17, 8.5, 'hall'), N(0, 42, 16, 'pool'), N(22, 68, 5, 'tunnel'),                    // 0-3
      N(36, 92, 10, 'camp'), N(20, 117, 3, 'squeeze'), N(6, 139, 3, 'squeeze'), N(-8, 165, 14, 'grotto'),         // 4-7
      N(-24, 190, 6, 'nook'),                                                                                        // 8
      N(-30, 66, 5.4, 'tunnel'), N(-46, 90, 6.4, 'fungus'),                                                         // 9-10 west branch
      N(-26, 8, 4.6, 'ledge', 1.8), N(-24, 38, 6.4, 'ledge', 4.2),                                                  // 11-12 ramp and gallery over the pool hall
      N(58, 70, 5.2, 'alcove'),                                                                                      // 13
      N(-36, 124, 4.4, 'tunnel'),                                                                                    // 14 the loop: the fungus branch rejoins the squeeze
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [2, 9], [9, 10], [1, 11], [11, 12], [3, 13], [10, 14], [14, 6]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8], pool: 2, treasure: [10, 8], wild: [2, 4, 7],
  },
  // Drowned Vault / Whisper Cave: a tighter fissure cave: still 7 to 9 m passages, with two squeezes, a pool, a crystal chamber and
  // a fungus nook at the end.
  crevice: {
    nodes: [
      N(0, 0, 5.2, 'mouth'), N(4, 16, 4.2, 'tunnel'), N(-2, 33, 4.4, 'hall'), N(-14, 52, 7.5, 'pool'),              // 0-3
      N(-8, 74, 4.2, 'junction'), N(6, 92, 3, 'squeeze'), N(10, 106, 3, 'squeeze'), N(24, 128, 11.5, 'grotto'),     // 4-7
      N(16, 154, 4.4, 'tunnel'), N(2, 174, 10, 'fungus'),                                                             // 8-9
      N(-34, 30, 4.8, 'alcove'), N(32, 78, 4.6, 'alcove'),                                                          // 10-11
      N(-30, 76, 4, 'tunnel'), N(-24, 100, 3.8, 'collapse'), N(-4, 110, 3.6, 'tunnel'),                            // 12-14 the loop
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [2, 10], [5, 11], [3, 12], [12, 13], [13, 14], [14, 6]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], pool: 3, treasure: [10, 9], wild: [3, 7, 9],
  },
  // The boss caves of Hollow of Echoes (behind Hushfall) and Moonfang's Den, about 290 m deep: ONE wide opening and ONE way down. The great
  // entrance hall, the pool hall with its cascade, then a broad passage (never under 14 m across) that slopes gently down through a crystal
  // grotto, a camp hall, a glow cave and the approach, to the huge circular boss arena at the very bottom (last node, r 34, see
  // `CaveDef.arena`). No side branches, squeezes, loops or galleries to get lost in: the floor falls a steady ~12 m, grades under 0.1.
  cavern: {
    nodes: [
      N(0, 0, 9.6, 'mouth'), N(0, 15, 12, 'hall'), N(-4, 38, 17, 'falls'),                                         // 0-2 mouth, antechamber, pool hall
      N(2, 66, 9, 'tunnel', -1.5), N(14, 92, 14, 'grotto', -3), N(20, 118, 9, 'tunnel', -4.5),                      // 3-5 the way down begins; crystal grotto
      N(12, 146, 10, 'camp', -6), N(4, 172, 9, 'tunnel', -7.5), N(-4, 198, 11, 'fungus', -9),                       // 6-8 camp hall, glow cave
      N(0, 224, 9, 'approach', -10.5), N(0, 256, 34, 'arena', -12),                                                 // 9-10 approach, boss arena (arena = last node)
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], pool: 2, treasure: [6, 8], wild: [2, 4, 7], arena: 10,
  },
  // The Hollow Altar under the summit of Whisper Steps (about 275 m deep): ONE way down. A colossal hall behind the mouth, then a broad
  // pillared processional (never under 16 m across) that slopes gently down past an ossuary camp and a collapsed gallery to the approach
  // and the altar chamber (node 9, r 34). No side crypts, squeezes or branches: the floor falls a steady ~11 m, grades under 0.1.
  sanctum: {
    nodes: [
      N(0, 0, 12, 'mouth'), N(0, 20, 15, 'hall'), N(-12, 48, 10, 'tunnel', -1.5), N(-26, 76, 10, 'tunnel', -3),    // 0-3
      N(-24, 104, 13, 'camp', -4.5), N(-8, 132, 9, 'tunnel', -6), N(8, 158, 9, 'tunnel', -7.5),                   // 4-6
      N(10, 184, 10, 'collapse', -9), N(0, 210, 9, 'approach', -10), N(0, 244, 34, 'arena', -11),                  // 7-9 (arena = the deepest, fought in)
      N(0, 244, 34, 'arena', -11),                                                                                  // 10 the arena again: a zero-length edge makes its whole rim a full circle (a lone cone would pinch in toward the gate)
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10]],
    main: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], treasure: [4, 7], wild: [2, 4, 7], arena: 9, arenaStyle: 'altar',
  },
};
