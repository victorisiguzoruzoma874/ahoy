// The castaways: one stranded soul at the landing of each island without a village (Hushwater, Whisper Steps, Turtle Cove).
// They sit by their fire and, asked, point you at what there is to do on the island: the next thing to look for, where it is
// and what it needs. They have nothing to sell and nothing to give but hints, so they never touch quest state, only the
// player's own progress (the Gullet's chart quest and the island gates they read).
import type { DialogueChoice, DialogueDef, NpcDef } from '../quests/types.js';
import { ISLANDS, groundY } from '../islands.js';
import { islandLayout, pushOutOfStructures } from '../settlements.js';
import { VOYAGE_QUEST } from '../voyage/ids.js';

export const CASTAWAY = { hushwater: 'npc_castaway_hushwater', whisper: 'npc_castaway_whisper', cove: 'npc_castaway_cove' } as const;

const NPC = (id: string, island: string, name: string, look: string, dialogue: string): NpcDef =>
  ({ id, name, title: 'Castaway', island, services: ['dialogue', 'rumors'], range: 3.4, look, anchor: { by: 'building', settlement: 'village', building: 'campfire' }, dialogue });

export const CASTAWAY_NPCS: NpcDef[] = [
  NPC(CASTAWAY.hushwater, 'sleepers_isle', 'Marlow Dray', 'salt-stiff coat, a shipwright\'s rope belt, tired eyes', 'dlg_castaway_hushwater'),
  NPC(CASTAWAY.whisper, 'rumour_rock', 'Old Hesper', 'grey rags, sleeplessness, listening with his whole face', 'dlg_castaway_whisper'),
  NPC(CASTAWAY.cove, 'crescent_bay', 'Tamsin Reed', 'patched sailcloth, a diver\'s knife, a turtle-shell charm', 'dlg_castaway_cove'),
];
export const castawayOf = (npcId: string): NpcDef | undefined => CASTAWAY_NPCS.find(n => n.id === npcId);

const back: DialogueChoice = { text: 'Anything else?', next: 'hub' };
const bye: DialogueChoice = { text: 'Thanks. I will look.' };

/** A hub with one node per topic: every topic ends by offering the others. */
function dialogue(id: string, npc: string, greeting: string, first: string, topics: { key: string; ask: string; text: string }[], fallback: string): DialogueDef {
  const talk = { t: 'event' as const, event: { kind: 'talk' as const, target: npc } };
  return {
    id, npc, start: 'hub', nodes: [
      { id: 'hub', variants: [
        { when: [{ met: false }], text: first, choices: [...topics.map(t => ({ text: t.ask, next: t.key, actions: [talk] })), bye] },
        { text: greeting || fallback, choices: [...topics.map(t => ({ text: t.ask, next: t.key })), bye] },
      ] },
      ...topics.map(t => ({ id: t.key, variants: [{ text: t.text, choices: [back, bye] }] })),
    ],
  };
}

export const CASTAWAY_DIALOGUE: DialogueDef[] = [
  { ...dialogue('dlg_castaway_hushwater', CASTAWAY.hushwater, 'Still here. Still listening to the water. What do you need?',
    'Another soul! Sit. I am Marlow, I mended hulls before the sea mended me. Hushwater keeps its secrets, but I can point.',
    [
      { key: 'trail', ask: 'What is there to see?', text: 'Follow the dirt trail inland: it winds round Hushpeak, up to an overlook. From there you can see every sail. Mind the loose scree.' },
      { key: 'falls', ask: 'Tell me about the waterfall.', text: 'Hushfall. A cave hides behind it, the Hollow of Echoes: wide as a cathedral, and it answers late. Wade the pool and walk through the water. Bats, crabs, and a chest in the far hall.' },
      { key: 'wreck', ask: 'Any wrecks or graves?', text: 'The Broken Galleon lies on the plain, and the bearers\' barrow beyond it. A captain still walks her deck. Dive the still water south for what the wreck dropped.' },
      { key: 'chart', ask: 'I am chasing a torn chart.', text: 'The Sunken Anchorage? Beside the Broken Galleon, past the tide pools. Bring every fragment, and a charm against the current.' },
    ], 'The water is still.'),
    // The Gullet's final chart quest: once it is under way he says so first.
    nodes: [
      { id: 'hub', variants: [
        { when: [{ met: false }], text: 'Another soul! Sit. I am Marlow, I mended hulls before the sea mended me. Hushwater keeps its secrets, but I can point.', choices: [
          { text: 'What is there to see?', next: 'trail', actions: [{ t: 'event', event: { kind: 'talk', target: CASTAWAY.hushwater } }] },
          { text: 'Tell me about the waterfall.', next: 'falls', actions: [{ t: 'event', event: { kind: 'talk', target: CASTAWAY.hushwater } }] },
          { text: 'Any wrecks or graves?', next: 'wreck' }, { text: 'I am chasing a torn chart.', next: 'chart' }, bye] },
        { when: [{ quest: VOYAGE_QUEST.final, status: 'active' }], text: 'That chart of yours points here. The Anchorage is by the Broken Galleon, past the tide pools. Go while the water is still.', choices: [
          { text: 'What else is there?', next: 'more' }, bye] },
        { text: 'Still here. Still listening to the water. What do you need?', choices: [
          { text: 'What is there to see?', next: 'trail' }, { text: 'Tell me about the waterfall.', next: 'falls' }, { text: 'Any wrecks or graves?', next: 'wreck' }, { text: 'I am chasing a torn chart.', next: 'chart' }, bye] },
      ] },
      { id: 'more', variants: [{ text: 'The trail up Hushpeak, and Hushfall with its cave behind the water. Ask me about either.', choices: [{ text: 'The trail.', next: 'trail' }, { text: 'The waterfall.', next: 'falls' }, bye] }] },
      { id: 'trail', variants: [{ text: 'Follow the dirt trail inland: it winds round Hushpeak, up to an overlook. From there you can see every sail. Mind the loose scree.', choices: [back, bye] }] },
      { id: 'falls', variants: [{ text: 'Hushfall. A cave hides behind it, the Hollow of Echoes: wide as a cathedral, and it answers late. Wade the pool and walk through the water. Bats, crabs, and a chest in the far hall.', choices: [back, bye] }] },
      { id: 'wreck', variants: [{ text: 'The Broken Galleon lies on the plain, and the bearers\' barrow beyond it. A captain still walks her deck. Dive the still water south for what the wreck dropped.', choices: [back, bye] }] },
      { id: 'chart', variants: [{ text: 'The Sunken Anchorage? Beside the Broken Galleon, past the tide pools. Bring every fragment, and a charm against the current.', choices: [back, bye] }] },
    ] },
  dialogue('dlg_castaway_whisper', CASTAWAY.whisper, 'Shh. Do you hear it? No? Good. Ask, quietly.',
    'You can see me? Good. Good. Most do not. I am Hesper. I came for the voices and I stayed for the quiet between them. Ask. Quietly.',
    [
      { key: 'voices', ask: 'Where do the voices come from?', text: 'Whisper Cave, in the rock above the dead wood. They are loudest at night. Take light, and do not answer them.' },
      { key: 'forge', ask: 'What about the forge ridge?', text: 'Sealed. The gate wants the wreck captain\'s seal, from Hushwater. And a rockfall stops the road: only fire shifts it, an ember cannon.' },
      { key: 'summit', ask: 'The summit?', text: 'Up the steps, past the standing stones on the spine. From the summit perch you can hear the key. Go in daylight, if you must.' },
      { key: 'dead', ask: 'Why is everything dead here?', text: 'It was not always. The beacon went dark and the island listened, and now it only listens. Salvage what you can. Leave the rest.' },
    ], 'Quiet. Ask quietly.'),
  dialogue('dlg_castaway_cove', CASTAWAY.cove, 'The tide is kind today. What can I help you find?',
    'Visitors! I am Tamsin. The Ember Fleet drove me ashore and the turtles adopted me. The cove has plenty for anyone who looks.',
    [
      { key: 'cache', ask: 'Any treasure?', text: 'The smugglers\' wreck on the rocks: they emptied it in a hurry, but not well. Dive off the reef, too: there is a sunken cache.' },
      { key: 'caves', ask: 'Any caves?', text: 'Turtle Grotto, where the turtles shelter in storms, and the Pearl Divers\' Cave, tucked away, with a dry chest the divers never came back for.' },
      { key: 'turtles', ask: 'What about the turtles?', text: 'They nest on the beach above the tideline. Give them room, and wait on the reef for the rays to come in at dusk.' },
      { key: 'trade', ask: 'Where can I trade?', text: 'The Bay Chandler keeps a shed by the pier: fish, forage and drops. For hulls and weapons, Saltwick and Palmrest have the real markets.' },
    ], 'The tide is kind today.'),
];

/** The castaway's post: a few steps from the landing fire, on open ground. Same on client and server. */
const memo = new Map<string, { x: number; z: number }>();
export function castawayPosition(npcId: string): { x: number; z: number } {
  const hit = memo.get(npcId);
  if (hit) return hit;
  const n = castawayOf(npcId), def = n && ISLANDS.find(i => i.id === n.island);
  if (!n || !def) return { x: 0, z: 0 };
  const lay = islandLayout(def), landing = lay.settlements[0]!;
  const fire = landing.buildings.find(b => b.kind === 'campfire') ?? landing;
  let p = { x: fire.x + 2, z: fire.z + 1.4 };
  for (let k = 0; k < 14; k++) {
    const a = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.7 + 0.6;
    const q = { x: fire.x + Math.cos(a) * 2.4, z: fire.z + Math.sin(a) * 2.4 };
    if (groundY(q.x, q.z) > 1.2 && !pushOutOfStructures(q.x, q.z, 0.6).blocked) { p = q; break; }
  }
  memo.set(npcId, p);
  return p;
}
