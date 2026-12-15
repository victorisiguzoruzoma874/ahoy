// Incremental shader warm-up (performance phase 3). three.js builds each shader program the first time a material is drawn, and the first
// draw then waits for the driver to link it: ~215 programs over a play session, each a visible hitch when a new island, animal or effect
// comes into view. This module compiles the scene's materials ahead of use, a few objects per frame, while the player is still in the lobby
// or sailing in quiet water: it never blocks (a per-frame time budget, a cap on programs in flight) and a failed compile is only counted.
//
// It runs inside the scene render (post.ts calls `tick()` right before the scene is drawn), because three's program key depends on the
// render target in use (the HDR stack draws the scene into a float target without tone mapping): compiling there builds the programs the
// next draw will actually ask for. Units are the scene's children, and for container groups their children (an island's forest, grass,
// village, rocks…), so one slice of work stays small. `renderer.compileAsync` (KHR_parallel_shader_compile) lets the driver link in parallel.
import * as THREE from 'three';

export interface WarmupStats {
  /** Units (sub-trees) compiled so far / known now. */
  done: number; total: number;
  /** Compiles still linking in the driver. */
  inFlight: number;
  failed: number;
  /** Programs three holds (renderer.info.programs). */
  programs: number;
  /** Main-thread ms spent submitting compiles. */
  ms: number;
}

const BUDGET_MS = 3;       // submit work for at most this long per frame (at least one unit)
const MAX_IN_FLIGHT = 6;   // compiles waiting on the driver at once
const SCAN_EVERY = 20;     // frames between looks for new or changed units
const CONTAINER_MIN = 3;   // a group with more children than this is split into its children

export class ShaderWarmup {
  private seen = new Map<THREE.Object3D, string>();
  private queue: THREE.Object3D[] = [];
  private frame = 0;
  private context = '';
  private inFlight = 0;
  readonly stats: WarmupStats = { done: 0, total: 0, inFlight: 0, failed: 0, programs: 0, ms: 0 };
  enabled = true;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: () => THREE.Camera) {}

  /** The units of work: scene children, with big containers split into their own children. */
  private units(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const c of this.scene.children) {
      if (c.userData.noWarmup) continue;
      if (!(c as THREE.Mesh).isMesh && c.children.length > CONTAINER_MIN) {
        for (const g of c.children) if (!g.userData.noWarmup) out.push(g);
      } else out.push(c);
    }
    return out;
  }

  private signature(o: THREE.Object3D): string { return `${o.children.length}:${(o as THREE.Mesh).material ? 1 : 0}`; }

  /** Call right before the scene is rendered (so the render target and tone mapping are the ones the draw will use). */
  tick(): void {
    if (!this.enabled) return;
    this.frame++;
    // What the programs depend on besides the materials: when it changes (quality switch, post mode) everything is rebuilt once.
    const ctx = `${this.renderer.toneMapping}:${this.renderer.getRenderTarget() ? 'rt' : 'screen'}`;
    if (ctx !== this.context) { this.context = ctx; this.seen.clear(); this.queue.length = 0; this.frame = SCAN_EVERY; }
    if (this.frame % SCAN_EVERY === 0 && this.queue.length === 0) {
      const all = this.units();
      this.stats.total = all.length;
      for (const u of all) if (this.seen.get(u) !== this.signature(u)) this.queue.push(u);
      // Near-first is not needed here (compile is cheap per unit): keep the scene's own order, which puts the sea, sky and islands first.
    }
    if (!this.queue.length || this.inFlight >= MAX_IN_FLIGHT) { this.stats.programs = this.renderer.info.programs?.length ?? 0; return; }
    const t0 = performance.now();
    const cam = this.camera();
    while (this.queue.length && this.inFlight < MAX_IN_FLIGHT && (performance.now() - t0 < BUDGET_MS || this.inFlight === 0)) {
      const u = this.queue.shift()!;
      this.seen.set(u, this.signature(u));
      this.compile(u, cam);
      if (performance.now() - t0 >= BUDGET_MS) break;
    }
    this.stats.ms += performance.now() - t0;
    this.stats.programs = this.renderer.info.programs?.length ?? 0;
  }

  private compile(u: THREE.Object3D, cam: THREE.Camera): void {
    const r = this.renderer;
    try {
      if (typeof r.compileAsync === 'function') {
        this.inFlight++; this.stats.inFlight = this.inFlight;
        r.compileAsync(u, cam, this.scene).then(() => { this.stats.done++; }, () => { this.stats.failed++; }).finally(() => { this.inFlight--; this.stats.inFlight = this.inFlight; });
      } else { r.compile(u, cam, this.scene); this.stats.done++; }
    } catch { this.stats.failed++; }   // a unit that cannot be compiled ahead is simply compiled on first use, as before
  }
}
