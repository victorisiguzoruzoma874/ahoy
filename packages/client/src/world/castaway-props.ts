// The castaways (shared/npcs-extra/castaways.ts): one stranded figure by the fire at the landing of every island that has no
// village. Built lazily when the camera first nears an island and hidden when far, so open sea pays nothing. The figures are
// the same skinned characters as every other NPC; the interaction prompts live in quest-world.ts.
import * as THREE from 'three';
import { CASTAWAY_NPCS, castawayPosition, groundY, islandById, islandLayout, npcLook } from '@ahoy/shared';
import type { Quality } from '../state/store';
import { createCharacter, type Character } from './characters';

const SHOW_DIST = 240;     // m beyond an island's shore before its castaway is built / shown
const NPC_DIST = 110;      // a figure animates only when the focus is this close

interface Figure { npc: (typeof CASTAWAY_NPCS)[number]; ch: Character | null; x: number; z: number; r: number; cx: number; cz: number }

export class CastawayLayer {
  readonly group = new THREE.Group();
  private readonly figs: Figure[] = [];

  constructor(scene: THREE.Scene) {
    this.group.name = 'castaways';
    scene.add(this.group);
    for (const npc of CASTAWAY_NPCS) {
      const isl = islandById(npc.island);
      if (!isl) continue;
      const p = castawayPosition(npc.id);
      this.figs.push({ npc, ch: null, x: p.x, z: p.z, r: isl.radius, cx: isl.x, cz: isl.z });
    }
  }

  update(dt: number, t: number, focus: { x: number; z: number }, quality: Quality): void {
    for (const f of this.figs) {
      const near = Math.hypot(focus.x - f.cx, focus.z - f.cz) < f.r + SHOW_DIST;
      if (near && !f.ch) {
        const ch = createCharacter({ look: npcLook(f.npc.id, 'npc_sailor'), role: 'npc_sailor', owner: 'npc', quality });
        const fire = islandLayout(islandById(f.npc.island)!).settlements[0]!;
        ch.root.position.set(f.x, groundY(f.x, f.z), f.z);
        ch.root.rotation.y = Math.atan2(fire.x - f.x, fire.z - f.z);   // facing the fire
        ch.setPose('idle');
        this.group.add(ch.root);
        f.ch = ch;
      }
      if (f.ch) {
        f.ch.root.visible = near;
        if (near && Math.hypot(focus.x - f.x, focus.z - f.z) < NPC_DIST) f.ch.update(dt, t);
      }
    }
  }

  dispose(): void {
    for (const f of this.figs) { f.ch?.dispose?.(); f.ch = null; }
    this.group.removeFromParent();
  }
}
