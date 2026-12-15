// Ship crews, captains, swimmers and boarding parties drawn from the rigged world models (world/model-library.ts).
//
// createCrewCharacter returns a Character like createCharacter does. Behind it sits the code-built figure (on screen until
// the model has loaded, and for good where models cannot load: tests, the server, a failed download) and, once loaded, the
// model that plays the part. The models have six clips (Idle, Walk, Run, Attack, LookAround, WalkLook) against the
// figure's thirty-odd poses, so poses are mapped: moving poses walk or run, fighting poses attack, station work stands
// and looks about, and the water / knocked-down poses tilt and sink the whole model.
// What a model does NOT carry over from the figure: the player's chosen look, faction outfit colours and held props
// (each model wears its own gear). Captains are cast per faction so allegiance still reads.
import * as THREE from 'three';
import type { CharacterRole, FactionId } from '@ahoy/shared';
import { createFolk, type FolkAct, type FolkFigure } from '../folk';
import { canLoadWorldModels, loadWorldModel, worldModelReady, type WorldModelId } from '../model-library';
import { AxeCaptain } from './axe-captain';
import { createCharacter, type Character, type CharacterOptions, type CombatProp, type Pose } from './index';

/** Each faction's captain (and the sea's own NPC captains and merchants). */
const CAPTAINS: Record<FactionId | 'npc' | 'merchant', WorldModelId> = {
  tide_reavers: 'crimson_pirate', ember_fleet: 'crimson_warlord', saltborn: 'mercenary_captain', stormcallers: 'bounty_hunter',
  npc: 'crimson_warlord', merchant: 'mercenary_captain',
};
/** The hands: every crew member, NPC sailor and smuggler is one of these (stable per look). */
const HANDS: readonly WorldModelId[] = ['sellsword', 'harbour_cutthroat', 'bounty_hunter', 'dwarf_runesmith', 'mercenary_captain', 'crimson_pirate'];

/** The model that plays a ship character. Pure and stable: the same person is the same model on deck, in the water and in a boarding fight. */
export function crewModel(role: CharacterRole, owner: FactionId | 'npc' | 'merchant', look: number): WorldModelId {
  if (role === 'captain') return CAPTAINS[owner];
  if (role === 'merchant') return 'mercenary_captain';
  // Never the captain's own model, so the captain stands out among the crew.
  const pool = HANDS.filter(m => m !== CAPTAINS[owner]);
  return pool[(Math.imul(look ^ (look >>> 15), 2654435761) >>> 0) % pool.length];
}

/** How a model stands in for a pose: what it plays, and how the whole body is tilted / sunk (metres, radians). */
export interface PoseStandIn { act: FolkAct; pitch: number; y: number; z: number }
const UP: Omit<PoseStandIn, 'act'> = { pitch: 0, y: 0, z: 0 };

/** Pure. `h` is the model's standing height. */
export function poseStandIn(pose: Pose, h: number): PoseStandIn {
  switch (pose) {
    case 'walk': case 'board': return { act: 'walk', ...UP };
    case 'run': return { act: 'run', ...UP };
    case 'attack': case 'slash': case 'stab': case 'lunge': case 'shoot': return { act: 'attack', ...UP };
    case 'repair': case 'bail': case 'haul': case 'work': case 'trade': case 'wave': case 'cheer': case 'hurt': case 'stagger': case 'fishing':
      return { act: 'look', ...UP };
    // Water: y = 0 is the surface. Treading keeps head and shoulders out; swimming lies forward along the surface.
    case 'tread': return { act: 'idle', pitch: 0.12, y: -h * 0.74, z: 0 };
    case 'swim': return { act: 'walk', pitch: 1.15, y: -0.62, z: -h * 0.45 };
    case 'climb': return { act: 'walk', pitch: -0.15, y: -h * 0.3, z: 0 };
    // Knocked out: on the back, floating at the surface (defeated) or lying on the deck (fall).
    case 'defeated': return { act: 'idle', pitch: -Math.PI / 2, y: -0.12, z: h * 0.5 };
    case 'fall': return { act: 'idle', pitch: -Math.PI / 2, y: 0.22, z: h * 0.5 };
    default: return { act: 'idle', ...UP };   // idle, helm, cannons, guard, parry, aim, reload
  }
}

class ModelCharacter implements Character {
  readonly root = new THREE.Group();
  readonly height: number;
  private fig: FolkFigure | null = null;
  private pose: Pose = 'idle';
  private clip: { pose: Pose; t: number; dur: number; hold: boolean } | null = null;
  private own = false;
  private fade = 1;
  private disposed = false;
  private shown: Pose | null = null;
  /** This figure's own copies of the shared model materials, made only while it is faded or highlighted. */
  private mine = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  private shared = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();

  constructor(private readonly inner: Character, private readonly modelId: WorldModelId) {
    this.height = inner.height;
    this.root.add(inner.root);
    if (worldModelReady(modelId)) this.adopt();
    else void loadWorldModel(modelId).then(ok => { if (ok && !this.disposed) this.adopt(); });
  }

  /** The model has loaded: it takes over from the code-built figure. */
  private adopt(): void {
    const fig = createFolk(this.modelId, Math.random());
    if (!fig) return;
    fig.root.traverse(o => { o.userData.skipAutoShadow = true; if (o instanceof THREE.Mesh) this.shared.set(o, o.material); });
    this.inner.root.visible = false;
    this.root.add(fig.root);
    this.fig = fig;
    this.shown = null;
    this.restyle();
  }

  setPose(pose: Pose): void { this.pose = pose; this.inner.setPose(pose); }
  setWeapon(weapon: CombatProp): void { this.inner.setWeapon(weapon); }
  setCarry(weapon: CombatProp | null): void { this.inner.setCarry(weapon); }
  setDrawn(drawn: boolean): void { this.inner.setDrawn(drawn); }
  isDrawn(): boolean { return this.inner.isDrawn(); }
  play(pose: Pose, durationSec: number, hold = false): void {
    this.inner.play(pose, durationSec, hold);
    this.clip = { pose, t: 0, dur: Math.max(0.05, durationSec), hold };
  }
  stopPlay(): void { this.inner.stopPlay(); this.clip = null; }
  playing(): Pose | null { return this.fig ? this.clip?.pose ?? null : this.inner.playing(); }

  update(dt: number, t: number): void {
    if (this.clip) { this.clip.t += dt; if (!this.clip.hold && this.clip.t >= this.clip.dur) this.clip = null; }
    const fig = this.fig;
    if (!fig) { this.inner.update(dt, t); return; }
    const pose = this.clip?.pose ?? this.pose;
    if (pose !== this.shown) {
      this.shown = pose;
      const s = poseStandIn(pose, fig.height);
      fig.setAct(s.act);
      fig.root.rotation.x = s.pitch;
      fig.root.position.set(0, s.y, s.z);
    }
    // Treading water bobs; everything else is the clip's own motion.
    if (pose === 'tread' || pose === 'swim') fig.root.position.y = poseStandIn(pose, fig.height).y + 0.05 * Math.sin(t * 2.4);
    fig.update(dt, t);
  }

  setOwn(own: boolean): void { this.inner.setOwn(own); if (own !== this.own) { this.own = own; this.restyle(); } }
  setFade(alpha: number): void {
    this.inner.setFade(alpha);
    const a = Math.max(0, Math.min(1, alpha));
    if (a !== this.fade) { this.fade = a; this.restyle(); }
  }

  /** Gold rim for the local player's own figure, and opacity while fading. Models share materials: a styled figure gets its own. */
  private restyle(): void {
    if (!this.fig) return;
    const styled = this.own || this.fade < 1;
    this.fig.root.visible = this.fade > 0.01;
    for (const [mesh, orig] of this.shared) {
      if (!styled) { mesh.material = orig; continue; }
      const one = (m: THREE.Material): THREE.Material => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        let c = this.mine.get(m);
        if (!c) { c = m.clone(); this.mine.set(m, c); }
        c.transparent = this.fade < 1; c.opacity = this.fade; c.depthWrite = this.fade > 0.5;
        c.emissive.set(this.own ? '#20160a' : '#000000'); c.emissiveIntensity = 1;
        return c;
      };
      mesh.material = Array.isArray(orig) ? orig.map(one) : one(orig);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.fig?.dispose(); this.fig = null;
    for (const m of this.mine.values()) m.dispose();
    this.mine.clear(); this.shared.clear();
    this.inner.dispose();
    this.root.removeFromParent();
  }
}

/**
 * A ship character (deck crew, captain, swimmer, boarder) or harbor hand: the code-built figure where models cannot load,
 * otherwise the same figure with its world model taking over as soon as that has loaded. `model` casts a specific model
 * (the harbor folk); without it the model follows crewModel.
 */
export function createCrewCharacter(opts: CharacterOptions, model?: WorldModelId): Character {
  const inner = createCharacter(opts);
  if (inner instanceof AxeCaptain || !canLoadWorldModels()) return inner;   // the Axe Captain is a finished model of his own
  return new ModelCharacter(inner, model ?? crewModel(opts.role, opts.owner, opts.look));
}
